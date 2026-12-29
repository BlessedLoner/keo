import { useEffect, useState } from 'react';
import { isKeoSoundTrack, KEO_MUSIC_TRACK, MADE_LABEL, MADE_MUSIC, SOUND_STYLES, SoundPlanOptions, type MusicResult, type SoundCue, type SoundStyle } from '@shared/studioSoundPlan';
import type { Sound } from '@shared/studioSounds';
import type { Project } from '@shared/studio';
import { Icon } from '../components/Icon';
import { useUi } from '../components/ui';
import { errText, invoke } from '../lib/api';

/**
 * "Add sound for me": one click puts Keo's sound effects on what happens in the video and music under
 * it: a song of the user's, or a piece Keo composes to the video's length. Everything lands on Keo's own tracks, to move, change or delete.
 */

const STYLE_LABEL: Record<SoundStyle | 'auto', [string, string]> = {
  auto: ['Keo decides', 'By how the video is made'],
  clean: ['Clean', 'Soft and quiet, for talks and business'],
  hype: ['Hype', 'Fast and punchy, for TikTok, Reels and Shorts'],
  cinematic: ['Cinematic', 'Deep and slow, for stories and films'],
  playful: ['Playful', 'Pops and boings, for fun videos'],
};
const PARTS = [
  ['cuts', 'Cuts and transitions'],
  ['titles', 'Titles and graphics'],
  ['captions', 'Captions and words'],
  ['hits', 'Big moments'],
] as const;

type Result = { style: SoundStyle; cues: SoundCue[]; music: MusicResult };
/** What was chosen, and what Keo added to each video, while Keo is open. */
let chosen: SoundPlanOptions = SoundPlanOptions.parse({});
const results = new Map<string, Result>();

const clock = (s: number): string => `${Math.floor(s / 60)}:${(Math.floor((s % 60) * 10) / 10).toFixed(1).padStart(4, '0')}`;
const upper = (s: string): string => s[0]!.toUpperCase() + s.slice(1);

export function AddSound({ project, onSeek }: { project: Project; onSeek: (time: number) => void }) {
  const ui = useUi();
  const [o, setO] = useState(chosen);
  const [songs, setSongs] = useState<Sound[] | null>(null);
  const [sounds, setSounds] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [, again] = useState(0);
  const set = (patch: Partial<SoundPlanOptions>) => {
    chosen = { ...o, ...patch };
    setO(chosen);
  };
  useEffect(() => {
    let on = true;
    void invoke('studio:sounds', {}).then((all) => {
      if (!on) return;
      const music = all.filter((s) => s.kind === 'music');
      setSongs(music);
      setSounds(new Map(all.map((s) => [s.id, s.name])));
      // A song taken out of the library since.
      if (chosen.music.startsWith('sn_') && !music.some((s) => s.id === chosen.music)) {
        chosen = { ...chosen, music: 'auto' };
        setO(chosen);
      }
    }).catch(() => on && setSongs([]));
    return () => {
      on = false;
    };
  }, []);

  const mine = project.tracks.filter(isKeoSoundTrack);
  const count = mine.filter((t) => t.name !== KEO_MUSIC_TRACK).reduce((n, t) => n + t.clips.length, 0);
  const done = mine.some((t) => t.clips.length > 0);
  const theirs = project.tracks.some((t) => t.kind === 'audio' && !t.muted && !isKeoSoundTrack(t) && t.clips.some((c) => c.type === 'audio' && (/music/i.test(t.name) || c.duck !== null)));
  const empty = !project.tracks.some((t) => t.clips.length > 0);
  const result = done ? results.get(project.id) : undefined;
  const nothing = !o.cuts && !o.titles && !o.captions && !o.hits && o.music === 'none';

  const go = async (options: SoundPlanOptions = o) => {
    setBusy(true);
    try {
      const r = await invoke('studio:addSounds', { id: project.id, options });
      results.set(project.id, r);
      const song = r.music.state === 'added' ? ` and “${r.music.name}”` : '';
      if (!r.cues.length && !song) ui.toast('Keo found nothing in this video that needs a sound. Add transitions, titles or captions first, or choose “Lots”.');
      else ui.toast(`Added ${r.cues.length} sound${r.cues.length === 1 ? '' : 's'}${song}.`, 'success');
      if (r.music.state === 'failed') ui.error(`The music (“${r.music.name}”) did not work. Try again, or choose other music.`);
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(false);
      again((n) => n + 1);
    }
  };
  /** The same style of music, another tune (the effects come out the same). */
  const another = (made: NonNullable<MusicResult['made']>) => {
    const next: SoundPlanOptions = { ...o, music: `made_${made}`, tune: (o.tune % 9999) + 1 };
    set(next);
    void go(next);
  };
  const takeOut = () =>
    void invoke('studio:removeSounds', { id: project.id })
      .then(() => results.delete(project.id))
      .catch((e) => ui.error(errText(e)));

  return (
    <div className="lib-pad add-sound">
      <p className="small muted">Sound effects on what happens and what is said, and music made for your video that goes quiet when someone speaks. Free, and yours to use anywhere.</p>
      <button className="btn primary add-sound-go" disabled={busy || empty || nothing} onClick={() => void go()}>
        {busy ? <span className="spinner tiny" /> : <Icon name="sparkle" size={14} />} {busy ? 'Listening and composing…' : done ? 'Do it again' : 'Add sound for me'}
      </button>
      {empty && <p className="small muted">Put a video or pictures on the timeline first.</p>}
      {done && !busy && (
        <div className="add-sound-done">
          <div className="add-sound-head">
            <strong>
              {count} sound{count === 1 ? '' : 's'} added{result ? `, ${STYLE_LABEL[result.style][0].toLowerCase()}` : ''}
            </strong>
            <button className="btn sm ghost" onClick={takeOut} title="Takes out Keo’s sounds and music; yours stay">
              <Icon name="trash" size={12} /> Take them out
            </button>
          </div>
          <p className="small muted">They are on the “Effects by Keo” tracks: move, change or delete any of them. “Do it again” replaces them.</p>
          {result?.music.state === 'added' && (
            <div className="add-sound-music">
              <Icon name="music" size={13} />
              <span>{result.music.name}</span>
              {result.music.made && (
                <button className="btn sm" onClick={() => another(result.music.made!)} title="Keo composes another one in the same style">
                  Another tune
                </button>
              )}
            </div>
          )}
          {result?.cues.map((c, i) => (
            <button key={i} className="add-sound-cue" onClick={() => onSeek(Math.max(0, c.start - 0.4))} title="Go there">
              <span className="at">{clock(c.moment)}</span>
              <span className="what">
                {sounds.get(`sfx_${c.effect}`) ?? 'Sound'} <em>{upper(c.why)}</em>
              </span>
            </button>
          ))}
        </div>
      )}
      {/* Out of the way once the sounds are in, so what was added is what is seen. */}
      <details className="add-sound-more" key={done ? 'done' : 'new'} open={!done}>
        <summary>Style, amount and music</summary>
        <label className="add-sound-row">
          <span>Style</span>
          <select className="select" value={o.style} disabled={busy} onChange={(e) => set({ style: e.target.value as SoundPlanOptions['style'] })} title={STYLE_LABEL[o.style][1]}>
            {(['auto', ...SOUND_STYLES] as const).map((s) => (
              <option key={s} value={s}>
                {STYLE_LABEL[s][0]}
              </option>
            ))}
          </select>
        </label>
        <p className="small muted add-sound-hint">{STYLE_LABEL[o.style][1]}</p>
        <div className="add-sound-row">
          <span>How much</span>
          <div className="add-sound-seg" role="radiogroup" aria-label="How much sound">
            {(['subtle', 'normal', 'lots'] as const).map((a) => (
              <button key={a} role="radio" aria-checked={o.amount === a} className={o.amount === a ? 'on' : ''} disabled={busy} onClick={() => set({ amount: a })}>
                {upper(a)}
              </button>
            ))}
          </div>
        </div>
        <div className="add-sound-parts">
          {PARTS.map(([k, label]) => (
            <label key={k} className="small">
              <input type="checkbox" checked={o[k]} disabled={busy} onChange={(e) => set({ [k]: e.target.checked })} /> {label}
            </label>
          ))}
        </div>
        <label className="add-sound-row">
          <span>Music</span>
          <select className="select" value={o.music} disabled={busy} onChange={(e) => set({ music: e.target.value })}>
            <option value="auto">{theirs ? 'Keep the music that is there' : 'Keo decides'}</option>
            <option value="none">{theirs ? 'Leave the music alone' : 'No music'}</option>
            {!theirs && (
              <optgroup label="Composed by Keo for this video">
                {MADE_MUSIC.map((k) => (
                  <option key={k} value={`made_${k}`}>
                    {MADE_LABEL[k]}
                  </option>
                ))}
              </optgroup>
            )}
            {!theirs && !!songs?.length && (
              <optgroup label="My songs">
                {songs.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        {o.music !== 'none' && !theirs && (
          <div className="add-sound-row">
            <span>Music is</span>
            <div className="add-sound-seg" role="radiogroup" aria-label="How loud the music is">
              {(['quiet', 'normal', 'loud'] as const).map((a) => (
                <button key={a} role="radio" aria-checked={o.musicLevel === a} className={o.musicLevel === a ? 'on' : ''} disabled={busy} onClick={() => set({ musicLevel: a })}>
                  {upper(a)}
                </button>
              ))}
            </div>
          </div>
        )}
      </details>
    </div>
  );
}
