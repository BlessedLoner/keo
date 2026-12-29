import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EFFECT_KINDS, GENRE_LABEL, MUSIC_GENRES, type Sound } from '@shared/studioSounds';
import type { Project } from '@shared/studio';
import { Icon } from '../components/Icon';
import { useUi } from '../components/ui';
import { errText, invoke } from '../lib/api';

/**
 * The Audio tab's music and sound effects: listen to any of them before using it (click its wave to
 * start from there), search, star, see what was used last, and add at the playhead or by dragging
 * onto the timeline.
 */

/** What a dragged sound carries: `music:sn_…` or `effect:sfx_…`. */
export const SOUND_DRAG = 'application/x-keo-sound';

const STEPS = 44;
const fmt = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
/** The wave as one path of thin bars, from its outline letters. */
function wavePath(shape: string): string {
  return [...shape].map((c, i) => {
    const h = Math.max(1, (parseInt(c, 36) / 35) * 18);
    return `M${i * 3 + 1.5} ${(10 - h / 2).toFixed(1)}v${h.toFixed(1)}`;
  }).join('');
}

/** The outlines of the user's own short sounds, worked out once and kept while Keo is open. */
const outlines = new Map<string, Promise<string>>();
let queue: Promise<unknown> = Promise.resolve();
function outlineOf(s: Sound): Promise<string> {
  let p = outlines.get(s.id);
  if (!p) {
    // One at a time, so a long list never slows the editor down.
    p = queue.then(async () => {
      const ctx = new OfflineAudioContext(1, 1, 8000);
      const buf = await ctx.decodeAudioData(await (await fetch(`app://keo/sound/${s.id}`)).arrayBuffer());
      const x = buf.getChannelData(0);
      const v = new Array<number>(STEPS).fill(0);
      for (let i = 0; i < x.length; i++) {
        const at = Math.min(STEPS - 1, Math.floor((i / x.length) * STEPS));
        v[at] = Math.max(v[at]!, Math.abs(x[i]!));
      }
      const top = Math.max(...v) || 1;
      return v.map((n) => Math.round(Math.sqrt(n / top) * 35).toString(36)).join('');
    }).catch(() => '');
    queue = p;
    outlines.set(s.id, p);
  }
  return p;
}

const FLAT = '3'.repeat(STEPS);
function Wave({ sound, playing, audio, onSeek }: { sound: Sound; playing: boolean; audio: HTMLAudioElement | null; onSeek: (part: number) => void }) {
  const [shape, setShape] = useState(sound.shape ?? '');
  const box = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (sound.shape || sound.duration > 60) return;
    let on = true;
    void outlineOf(sound).then((x) => on && setShape(x));
    return () => {
      on = false;
    };
  }, [sound]);
  // The played part fills in smoothly while it plays.
  useEffect(() => {
    if (!playing || !audio) return;
    let id = 0;
    const step = () => {
      box.current?.style.setProperty('--done', `${Math.min(100, (audio.currentTime / Math.max(0.01, sound.duration)) * 100)}%`);
      id = requestAnimationFrame(step);
    };
    step();
    const el = box.current;
    return () => {
      cancelAnimationFrame(id);
      el?.style.setProperty('--done', '0%');
    };
  }, [playing, audio, sound.duration]);
  const d = useMemo(() => wavePath(shape || FLAT), [shape]);
  const svg = (cls: string) => (
    <svg className={cls} viewBox={`0 0 ${STEPS * 3} 20`} preserveAspectRatio="none" aria-hidden="true">
      <path d={d} />
    </svg>
  );
  return (
    <button
      ref={box}
      className="sound-wave"
      tabIndex={-1}
      aria-label={`Listen to ${sound.name} from here`}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onSeek(Math.min(0.98, Math.max(0, (e.clientX - r.left) / r.width)));
      }}
    >
      {svg('base')}
      <span className="done">{svg('')}</span>
    </button>
  );
}

type Pick = '' | 'fav' | 'recent' | Sound['genre'];

export function SoundShelf({ project, kind, time, onMake }: { project: Project; kind: 'music' | 'effect'; time: number; onMake: () => void }) {
  const ui = useUi();
  const [query, setQuery] = useState('');
  const [pick, setPick] = useState<Pick>('');
  const [all, setAll] = useState<Sound[] | null>(null);
  /** The kinds there are sounds of (a kind with none gets no button). */
  const [have, setHave] = useState<Set<string> | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const find = query.trim();
  const load = useCallback(() => {
    const only = pick === 'fav' || pick === 'recent' ? { only: pick } : pick ? { genre: pick } : {};
    void invoke('studio:sounds', { kind, ...(find ? { query: find } : {}), ...only }).then((l) => {
      setAll(l);
      if (!find && !pick) setHave(new Set(l.map((s) => s.genre)));
    }).catch(() => setAll([]));
  }, [kind, find, pick]);
  useEffect(load, [load]);
  useEffect(() => () => player.current?.pause(), []);
  const list = all ?? [];
  const kinds: readonly Sound['genre'][] = kind === 'music' ? MUSIC_GENRES : EFFECT_KINDS;

  const add = async () => {
    try {
      const r = await invoke('studio:soundsAdd', { kind });
      if (r.added.length) ui.toast(`Added ${r.added.length} sound${r.added.length === 1 ? '' : 's'} to your library.`, 'success');
      if (r.skipped.length) ui.toast(`Not added: ${r.skipped.slice(0, 3).join('; ')}`, 'error');
      load();
    } catch (e) {
      ui.error(errText(e));
    }
  };
  const stop = () => {
    player.current?.pause();
    player.current = null;
    setPlaying(null);
    setAudio(null);
  };
  const listen = (s: Sound, from = 0) => {
    if (playing === s.id && player.current && from) {
      player.current.currentTime = from * s.duration;
      return;
    }
    const again = playing === s.id;
    stop();
    if (again) return;
    const a = new Audio(`app://keo/sound/${s.id}`);
    const over = () => {
      if (player.current === a) stop();
    };
    a.onended = over;
    if (from) a.onloadedmetadata = () => (a.currentTime = from * (Number.isFinite(a.duration) ? a.duration : s.duration));
    player.current = a;
    setAudio(a);
    setPlaying(s.id);
    void a.play().catch((e: unknown) => {
      // Stopped by the user before it began is not a problem.
      if (e instanceof DOMException && e.name === 'AbortError') return;
      over();
      ui.error(`Keo could not play “${s.name}”.`);
    });
  };
  const use = async (s: Sound) => {
    try {
      await invoke('studio:soundUse', { id: project.id, sound: s.id, at: kind === 'music' ? 0 : time, role: kind });
      ui.toast(kind === 'music' ? `“${s.name}” is on the Music track, quieter under speech.` : `“${s.name}” added at the playhead.`, 'success');
      if (pick === 'recent') load();
    } catch (e) {
      ui.error(errText(e));
    }
  };
  const star = async (s: Sound) => {
    setAll((l) => (l ?? []).map((x) => (x.id === s.id ? { ...x, fav: !s.fav } : x)));
    try {
      await invoke('studio:soundFav', { sound: s.id, on: !s.fav });
    } catch (e) {
      ui.error(errText(e));
    }
    load();
  };

  // Everything at once is shown kind by kind, the user's own sounds first.
  const groups: Array<[string, Sound[], Pick]> = useMemo(() => {
    const l = all ?? [];
    if (kind === 'music' || pick || find) return [['', l, '']];
    const mine = l.filter((s) => !s.builtIn);
    const keo = l.filter((s) => s.builtIn);
    return [
      ...(mine.length ? [['Yours', mine, ''] as [string, Sound[], Pick]] : []),
      ...EFFECT_KINDS.map((k): [string, Sound[], Pick] => [GENRE_LABEL[k], keo.filter((s) => s.genre === k), k]).filter(([, x]) => x.length),
    ];
  }, [all, kind, pick, find]);

  const row = (s: Sound) => (
    <div
      key={s.id}
      className={`sound-row ${playing === s.id ? 'playing' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(SOUND_DRAG, `${kind}:${s.id}`);
        e.dataTransfer.effectAllowed = 'copy';
      }}
    >
      <button className="sound-play" onClick={() => listen(s)} aria-label={`${playing === s.id ? 'Stop' : 'Listen to'} ${s.name}`} title={playing === s.id ? 'Stop' : 'Listen'}>
        <Icon name={playing === s.id ? 'pause' : 'play'} size={13} />
      </button>
      <div className="sound-main">
        <div className="sound-line">
          <span className="sound-name" title={s.name}>
            {s.name}
          </span>
          <span className="sound-secs">{s.duration < 10 ? `${s.duration.toFixed(1)}s` : fmt(s.duration)}</span>
        </div>
        <Wave sound={s} playing={playing === s.id} audio={audio} onSeek={(p) => listen(s, p)} />
        {!s.builtIn && (
          <div className="sound-line">
            <select
              className="select sound-genre"
              value={s.genre}
              aria-label={`Kind of ${s.name}`}
              title="What kind of sound this is (so you and Keo find it)"
              onChange={(e) => void invoke('studio:soundUpdate', { sound: s.id, genre: e.target.value }).then(load).catch((err) => ui.error(errText(err)))}
            >
              {kinds.map((g) => (
                <option key={g} value={g}>
                  {GENRE_LABEL[g]}
                </option>
              ))}
            </select>
            <button className="sound-remove" onClick={() => void invoke('studio:soundDelete', { sound: s.id }).then(load).catch((err) => ui.error(errText(err)))}>
              Remove
            </button>
          </div>
        )}
      </div>
      <button className={`sound-act star ${s.fav ? 'on' : ''}`} onClick={() => void star(s)} aria-pressed={!!s.fav} aria-label={`Favourite ${s.name}`} title={s.fav ? 'Take out of favourites' : 'Add to favourites'}>
        <Icon name="star" size={14} />
      </button>
      <button className="sound-act add" onClick={() => void use(s)} aria-label={`Add ${s.name}`} title={kind === 'music' ? 'Put it under the video' : 'Add at the playhead (or drag it onto the timeline)'}>
        <Icon name="plus" size={14} />
      </button>
    </div>
  );

  return (
    <div className="lib-sounds">
      <div className="lib-bar">
        <div className="lib-search">
          <Icon name="search" size={13} />
          <input className="input" placeholder={kind === 'music' ? 'Search music' : 'Search: door, money, fight…'} aria-label={kind === 'music' ? 'Search music' : 'Search sound effects'} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <button className="btn sm" onClick={() => void add()} title={kind === 'music' ? 'Add songs from this PC to your library (for every project)' : 'Add sound effects from this PC to your library'}>
          <Icon name="plus" size={13} /> Add mine
        </button>
      </div>
      <div className="sound-pick">
        <select className={`select ${pick && pick !== 'fav' && pick !== 'recent' ? 'on' : ''}`} value={pick === 'fav' || pick === 'recent' ? '' : pick} aria-label={kind === 'music' ? 'Style of music' : 'Kind of sound'} onChange={(e) => setPick(e.target.value as Pick)}>
          <option value="">{kind === 'music' ? 'All styles' : 'All kinds'}</option>
          {kinds
            .filter((g) => g === pick || have?.has(g))
            .map((g) => (
              <option key={g} value={g}>
                {GENRE_LABEL[g]}
              </option>
            ))}
        </select>
        <button className={pick === 'fav' ? 'on' : ''} aria-pressed={pick === 'fav'} onClick={() => setPick(pick === 'fav' ? '' : 'fav')}>
          <Icon name="star" size={12} /> Favourites
        </button>
        <button className={pick === 'recent' ? 'on' : ''} aria-pressed={pick === 'recent'} onClick={() => setPick(pick === 'recent' ? '' : 'recent')}>
          <Icon name="clock" size={12} /> Recent
        </button>
      </div>
      {all && list.length === 0 && (
        <div className="sound-empty">
          <p className="small muted">
            {find
              ? `Nothing here is called “${find}”.`
              : pick === 'fav'
                ? 'No favourites yet. Click the star next to a sound to keep it here.'
                : pick === 'recent'
                  ? 'Sounds you put in a video show up here.'
                  : kind === 'music'
                    ? pick
                      ? `No ${GENRE_LABEL[pick]} music yet.`
                      : 'No music yet. Add songs from this PC, and Keo keeps them for every project and can choose from them.'
                    : 'None of these yet. Add your own from this PC.'}
          </p>
          {pick !== 'fav' && pick !== 'recent' && (
            <button className="btn sm" onClick={onMake}>
              <Icon name="sparkle" size={13} /> {find && kind === 'effect' ? 'Make it with AI' : 'Make with AI'}
            </button>
          )}
        </div>
      )}
      {groups.map(([title, items, k]) => (
        <section key={title || 'all'}>
          {title && (
            <h4 className="sound-head">
              {k ? (
                <button onClick={() => setPick(k)} title={`Only ${title}`}>
                  {title} <span>{items.length}</span>
                </button>
              ) : (
                <>
                  {title} <span>{items.length}</span>
                </>
              )}
            </h4>
          )}
          <div className="sound-list">{items.map(row)}</div>
        </section>
      ))}
    </div>
  );
}
