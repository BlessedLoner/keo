import { CAPTION_LOOKS } from '@shared/studioCaptionLooks';
import { GLOW_COLOURS, lineColours } from '@shared/studioMovieScenes';
import { EditDnaPanel } from './EditDna';
import { EffectGallery, FontGallery, GALLERY_GROUPS, LookGallery, GraphicGallery, ShapeGallery, TemplateGallery, TextStyleGallery, TransitionGallery } from './LiveGallery';
import { useCallback, useEffect, useState } from 'react';
import { CAPTIONS_TRACK, emojiFor, findClip, LOOKS, SAFE_ZONE, TRANSITIONS, type Asset, type Clip, type EditOp, type Project, type TextClip } from '@shared/studio';
import { Icon } from '../components/Icon';
import { useUi } from '../components/ui';
import { errText, invoke } from '../lib/api';
import { AddSound } from './AddSound';
import { Autopilot } from './Autopilot';
import { MotionEdit } from './MotionEdit';
import { ViralTemplates } from './ViralTemplates';
import { CharacterPictures } from './CharacterPictures';
import { Templates } from './Templates';
import { Looks } from './Looks';
import { EMOJI_GROUPS, Tile } from './Bin';
import { VoiceRecorder } from './VoiceTools';
import { AiAudio } from './AiAudio';
import { SoundShelf } from './SoundShelf';

/**
 * The Studio's library on the left, laid out like CapCut: a row of tabs (Media, Audio, Text,
 * Stickers, Effects, Transitions, Captions, Filters, Smart tools), each with its categories on the
 * left and its items beside them. Imported media waits here until it is dragged onto the
 * timeline or added with +.
 */

type Tab = 'media' | 'dna' | 'templates' | 'audio' | 'text' | 'stickers' | 'effects' | 'transitions' | 'captions' | 'filters' | 'smart';
const TABS: Array<[Tab, string, string]> = [
  ['media', 'Media', 'film'],
  ['dna', 'Edit DNA', 'pulse'],
  ['templates', 'Templates', 'sparkle'],
  ['audio', 'Audio', 'music'],
  ['text', 'Text', 'text'],
  ['stickers', 'Stickers', 'sticker'],
  ['effects', 'Effects', 'effects'],
  ['transitions', 'Transitions', 'transition'],
  ['captions', 'Captions', 'captions'],
  ['filters', 'Filters', 'filter'],
  ['smart', 'Smart tools', 'magic'],
];
const CATEGORIES: Record<Tab, Array<[string, string]>> = {
  media: [
    ['all', 'All'],
    ['video', 'Videos'],
    ['image', 'Pictures'],
  ],
  dna: [['all', 'Library']],
  templates: [['all', 'All'], ...GALLERY_GROUPS.map((c) => [c, c] as [string, string])],
  audio: [
    ['auto', 'Add sound for me'],
    ['music', 'Music'],
    ['effect', 'Sound effects'],
    ['ai', 'Make with AI'],
    ['project', 'In project'],
    ['record', 'Record voice'],
  ],
  text: [
    ['add', 'Add text'],
    ['styles', 'Styles'],
    ['fonts', 'Fonts'],
  ],
  stickers: [
    ['emoji', 'Emoji'],
    ['graphics', 'Graphics'],
    ['shapes', 'Shapes'],
  ],
  effects: [['video', 'Video effects']],
  transitions: [['all', 'Transitions']],
  captions: [
    ['auto', 'Auto captions'],
    ['styles', 'Caption styles'],
  ],
  filters: [['looks', 'Looks']],
  smart: [
    ['viral', 'Viral templates'],
    ['looks', 'Keo looks'],
    ['templates', 'Templates'],
    ['tools', 'One-click tools'],
  ],
};

/** Caption looks applied to every line on the Captions track. */
/** How each caption look is shown on its card. */
export const CAPTION_CSS: Record<string, { css: React.CSSProperties; word?: React.CSSProperties }> = {
  'box-pop': { css: { fontWeight: 900, textTransform: 'uppercase', color: '#fff', WebkitTextStroke: '1px #000' }, word: { background: '#7C5CFF', borderRadius: 4, padding: '0 3px' } },
  'grow-green': { css: { fontWeight: 900, textTransform: 'uppercase', color: '#fff', WebkitTextStroke: '1px #000' }, word: { color: '#3DFF8A', fontSize: '1.15em' } },
  'hop': { css: { fontWeight: 900, color: '#fff', WebkitTextStroke: '1px #1a1033' }, word: { color: '#FF5FA2', position: 'relative', top: -3 } },
  'shake': { css: { fontWeight: 900, textTransform: 'uppercase', color: '#fff', WebkitTextStroke: '1.5px #000' }, word: { color: '#FF3B3B' } },
  'movie-glow': { css: { fontWeight: 900, textTransform: 'uppercase', letterSpacing: 1, color: '#8CFF7A', textShadow: '0 0 7px #1BFF3C, 0 0 14px #1BFF3C' }, word: { color: '#F58BFF', textShadow: '0 0 7px #D61BFF, 0 0 14px #D61BFF' } },
  'bold': { css: { fontWeight: 900, textTransform: 'uppercase', WebkitTextStroke: '1px #000', color: '#fff' } },
  'clean': { css: { fontWeight: 900, color: '#fff', textShadow: '0 2px 6px #000' } },
  'boxed': { css: { fontWeight: 700, background: 'rgba(0,0,0,.75)', color: '#fff', padding: '0 6px', borderRadius: 3 } },
  'yellow': { css: { fontWeight: 900, color: '#ffd400', WebkitTextStroke: '1px #000' } },
  'subtitle': { css: { color: '#fff', textShadow: '0 1px 3px #000' } },
};

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function Library({
  project,
  time,
  selected,
  onImport,
  onAddAsset,
  onEdit,
  onCaptions,
  captioning,
  hearing,
  onAskKeo,
  onDnaApplied,
  onSeek,
}: {
  project: Project;
  time: number;
  selected: string | null;
  onImport: () => void;
  onAddAsset: (a: Asset) => void;
  onEdit: (ops: EditOp[]) => Promise<void>;
  onCaptions: () => void;
  captioning: boolean;
  /** How far listening for the captions is. */
  hearing: { done: number; total: number; message?: string } | null;
  onAskKeo: (text: string) => void;
  /** An Edit DNA was applied: its new clips (selected) and where they start (the playhead goes there). */
  /** Moves the playhead. */
  onSeek: (time: number) => void;
  onDnaApplied?: (r: { clipIds: string[]; start: number }) => void;
}) {
  const ui = useUi();
  const [tab, setTab] = useState<Tab>('media');
  const [cat, setCat] = useState<Record<Tab, string>>({ media: 'all', dna: 'all', templates: 'all', audio: 'auto', text: 'add', stickers: 'emoji', effects: 'video', transitions: 'all', captions: 'auto', filters: 'looks', smart: 'viral' });
  const sel = selected ? (findClip(project, selected)?.clip ?? null) : null;
  const now = cat[tab];
  const run = (ops: EditOp[]) => void onEdit(ops).catch((e: unknown) => ui.error(errText(e)));
  return (
    <aside className="studio-bin lib">
      <div className="lib-tabs" role="tablist" aria-label="Library">
        {TABS.map(([id, label, icon]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)} title={label}>
            <Icon name={icon} size={17} />
            <span>{label}</span>
          </button>
        ))}
      </div>
      <div className="lib-body">
        {CATEGORIES[tab].length > 1 && (
          <nav className="lib-chiprow" aria-label="Categories">
            {CATEGORIES[tab].map(([id, label]) => (
              <button key={id} className={now === id ? 'on' : ''} onClick={() => setCat((c) => ({ ...c, [tab]: id }))}>
                {label}
              </button>
            ))}
          </nav>
        )}
        <div className="lib-items">
          {tab === 'media' && <MediaItems project={project} time={time} kind={now as 'all' | 'video' | 'image'} onImport={onImport} onAddAsset={onAddAsset} onEdit={onEdit} />}
          {tab === 'dna' && <EditDnaPanel project={project} onAskKeo={onAskKeo} onImport={onImport} {...(onDnaApplied ? { onApplied: onDnaApplied } : {})} />}
          {tab === 'templates' && <TemplateGallery project={project} time={time} group={now} onEdit={onEdit} />}
          {tab === 'audio' && now === 'auto' && <AddSound project={project} onSeek={onSeek} />}
          {tab === 'audio' && (now === 'music' || now === 'effect') && <SoundShelf key={now} project={project} kind={now} time={time} onMake={() => setCat((c) => ({ ...c, audio: 'ai' }))} />}
          {tab === 'audio' && now === 'project' && <ProjectSounds project={project} onAddAsset={onAddAsset} sel={sel} onEdit={run} />}
          {tab === 'audio' && now === 'ai' && <AiAudio project={project} time={time} />}
          {tab === 'audio' && now === 'record' && (
            <div className="lib-pad">
              <p className="small muted">Record a voice-over straight onto the Voice track at the playhead.</p>
              <VoiceRecorder projectId={project.id} time={time} />
            </div>
          )}
          {tab === 'text' && now === 'add' && (
            <div className="text-add">
              <button className="text-add-main" onClick={() => run([{ op: 'add_text', text: 'Your text', start: time, duration: 3 }])} title="Add text at the playhead">
                <span>+</span> Add text
              </button>
              <div className="text-add-kinds">
                <button className="text-kind h" onClick={() => run([{ op: 'add_text', text: 'Heading', start: time, duration: 3, style: { sizePct: 8, weight: 'black' }, animIn: 'pop' }])}>
                  Heading
                </button>
                <button className="text-kind s" onClick={() => run([{ op: 'add_text', text: 'Subheading', start: time, duration: 3, style: { sizePct: 5, weight: 'bold' }, animIn: 'fade' }])}>
                  Subheading
                </button>
                <button className="text-kind b" onClick={() => run([{ op: 'add_text', text: 'Body text', start: time, duration: 3, style: { sizePct: 3.6, weight: 'normal', shadow: 6 }, animIn: 'fade' }])}>
                  Body text
                </button>
              </div>
              <p className="lib-note small muted">Styles: ready-made looks, drawn live. Fonts: every font in its own lettering.</p>
              <TextStyleGallery project={project} time={time} onEdit={onEdit} />
            </div>
          )}
          {tab === 'text' && now === 'styles' && <TextStyleGallery project={project} time={time} onEdit={onEdit} />}
          {tab === 'text' && now === 'fonts' && <FontGallery selected={sel} time={time} onEdit={onEdit} />}
          {tab === 'stickers' && now === 'emoji' && (
            <div className="emoji-grid">
              {EMOJI_GROUPS.flatMap(([group, list]) => [<span key={group} className="emoji-group small muted">{group}</span>, ...list.map((e) => (
                <button
                  key={e}
                  className="emoji"
                  title="Add this sticker at the playhead"
                  onClick={() =>
                    run([
                      {
                        op: 'add_text',
                        text: e,
                        start: time,
                        duration: 2.5,
                        animIn: 'pop',
                        animOut: 'pop',
                        animSeconds: 0.35,
                        style: { font: 'Segoe UI Emoji', sizePct: 14, weight: 'normal', shadow: 14 },
                        transform: { x: 0.72, y: 0.3, rotation: -8 },
                        loop: { kind: 'float', amount: 0.4, period: 2.4 },
                      },
                    ])
                  }
                >
                  {e}
                </button>
              ))])}
            </div>
          )}
          {tab === 'stickers' && now === 'graphics' && <GraphicGallery project={project} time={time} onEdit={onEdit} />}
          {tab === 'stickers' && now === 'shapes' && <ShapeGallery project={project} time={time} onEdit={onEdit} />}
          {tab === 'effects' && (
            <EffectGallery
              note={sel?.type === 'media' || sel?.type === 'adjust' ? 'Click to put it on the selected clip (click again to take it off).' : 'Click to add it over everything at the playhead, or select a clip first.'}
              active={(k) => (sel?.type === 'media' || sel?.type === 'adjust') && !!sel.effects?.[k]}
              onPick={(k) => {
                const on = (sel?.type === 'media' || sel?.type === 'adjust') && !!sel.effects?.[k];
                if (sel?.type === 'media' || sel?.type === 'adjust') run([{ op: 'set', clip: sel.id, effects: { [k]: on ? null : 0.6 } }]);
                else run([{ op: 'add_adjust', start: time, duration: 3, effects: { [k]: 0.6 } }]);
              }}
            />
          )}
          {tab === 'transitions' && <TransitionItems project={project} sel={sel} time={time} onEdit={run} />}
          {tab === 'captions' && now === 'auto' && (
            <div className="lib-pad">
              <p className="small muted">Keo writes captions from the speech, word by word, on the Captions track.</p>
              <button className="btn sm primary" disabled={captioning || !project.assets.some((a) => a.hasAudio)} onClick={onCaptions}>
                {captioning ? <span className="spinner tiny" /> : <Icon name="captions" size={13} />} {captioning ? (hearing?.message ? hearing.message : hearing && hearing.total > 1 ? `Listening: ${Math.round((hearing.done / hearing.total) * 100)}%` : 'Writing captions…') : 'Auto captions'}
              </button>
              {captioning && (
                <button className="btn sm ghost" onClick={() => void invoke('studio:captionsStop', {}).catch(() => undefined)}>
                  Stop
                </button>
              )}
              <button className="btn sm" style={{ marginTop: 8 }} onClick={() => onAskKeo('Translate all the captions on screen into another language. Ask me which language first, then keep the same timing and style.')}>
                Translate captions (ask Keo)
              </button>
            </div>
          )}
          {tab === 'captions' && now === 'styles' && <CaptionLooks project={project} onEdit={run} />}
          {tab === 'filters' && (
            <LookGallery
              note={sel?.type === 'media' ? 'Click to colour the selected clip.' : 'Click to colour every video and picture (or select one clip first).'}
              onPick={(k) => {
                const clips = sel?.type === 'media' ? [sel] : project.tracks.flatMap((t) => t.clips).filter((c): c is Extract<Clip, { type: 'media' }> => c.type === 'media');
                if (!clips.length) return ui.error('Add a video or picture first.');
                run(clips.map((c) => ({ op: 'set', clip: c.id, color: { ...LOOKS[k] } })));
              }}
            />
          )}
          {tab === 'smart' && now === 'viral' && <ViralTemplates project={project} />}
          {tab === 'smart' && now === 'viral' && (
            <div className="studio-card">
              <div className="studio-pane-head">
                <span>Screen showcase</span>
              </div>
              <p className="small muted">Got screenshots of your app? Keo turns them into a launch-style promo: each screen flies in as a 3D glass panel, a headline names the feature, your clips float beside their screens, and Keo’s voice explains it.</p>
              <button className="btn primary sm" disabled={!project.assets.some((a) => a.kind === 'image')} title={project.assets.some((a) => a.kind === 'image') ? 'Keo looks at your screenshots, writes the script and builds it in a new project' : 'Import your screenshots first'} onClick={() => onAskKeo('Make a screen showcase from the screenshots in this project: look at each one, write a short punchy headline and one or two spoken sentences for it, float my AI video and clone clips beside their matching screens, and use your voice.')}>
                <Icon name="sparkle" size={13} /> Make a screen showcase
              </button>
            </div>
          )}
          {tab === 'smart' && now === 'viral' && (
            <div className="studio-card">
              <div className="studio-pane-head">
                <span>My character in my pictures</span>
              </div>
              <p className="small muted">Swap the person in your saved pictures for your character: same pose, background and light, as real photos. Keep the clothes or give a new outfit per picture.</p>
              <CharacterPictures project={project} onAskKeo={onAskKeo} />
            </div>
          )}
          {tab === 'smart' && now === 'looks' && <Looks onAskKeo={onAskKeo} />}
          {tab === 'smart' && now === 'templates' && <Templates project={project} onAskKeo={onAskKeo} />}
          {tab === 'smart' && now === 'tools' && <MotionEdit project={project} />}
          {tab === 'smart' && now === 'tools' && <Autopilot project={project} time={time} onEdit={onEdit} onBusy={() => undefined} />}
        </div>
      </div>
    </aside>
  );
}

function MediaItems({ project, time, kind, onImport, onAddAsset, onEdit }: { project: Project; time: number; kind: 'all' | 'video' | 'image'; onImport: () => void; onAddAsset: (a: Asset) => void; onEdit: (ops: EditOp[]) => Promise<void> }) {
  const visual = project.assets.filter((a) => a.kind !== 'audio' && (kind === 'all' || a.kind === kind));
  return (
    <>
      <MissingFiles project={project} />
      {visual.length === 0 ? (
        <button className="lib-import" onClick={onImport}>
          <span className="lib-import-plus">
            <Icon name="plus" size={16} />
          </span>
          <strong>Import</strong>
          <span className="small muted">Drag and drop videos, photos and audio files here</span>
        </button>
      ) : (
        <>
          <div className="lib-bar">
            <button className="btn sm primary" onClick={onImport}>
              <Icon name="plus" size={13} /> Import
            </button>
            <span className="small muted">Drag to the timeline, + to add, or the overlay button for picture-in-picture</span>
          </div>
          <div className="bin-grid">
            {visual.map((a) => (
              <Tile
                key={a.id}
                projectId={project.id}
                asset={a}
                onAdd={() => onAddAsset(a)}
                onOverlay={() => void onEdit([{ op: 'add_media', assetId: a.id, start: time, trackName: 'Overlay', ...(a.kind === 'image' ? { duration: 3 } : {}), transform: { scale: 0.42, x: 0.72, y: 0.24 } }])}
              />
            ))}
          </div>
        </>
      )}
      <div className="bin-tools">
        <button className="btn sm" onClick={() => void onEdit([{ op: 'add_track', kind: 'video' }])}>
          <Icon name="film" size={13} /> Video track
        </button>
      </div>
    </>
  );
}

/** Files the project uses that were moved, renamed or deleted: found again by the user, one by one. */
function MissingFiles({ project }: { project: Project }) {
  const ui = useUi();
  const [missing, setMissing] = useState<string[]>([]);
  const check = useCallback(() => void invoke('studio:missing', { id: project.id }).then((r) => setMissing(r.missing)).catch(() => undefined), [project.id]);
  const files = project.assets.map((a) => a.path).join('|');
  useEffect(() => {
    check();
    // Moved while Keo was in the background: seen when the user comes back.
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [check, files]);
  const gone = project.assets.filter((a) => missing.includes(a.id));
  if (!gone.length) return null;
  const find = async (a: Asset) => {
    try {
      const r = await invoke('studio:locate', { id: project.id, assetId: a.id });
      if (r.found) ui.toast(r.found > 1 ? `Found ${r.found} files.` : `Found “${a.name}”.`, 'success');
      check();
    } catch (e) {
      ui.error(errText(e));
    }
  };
  return (
    <div className="studio-card bad" role="status">
      <strong className="small">{gone.length === 1 ? 'A file is missing' : `${gone.length} files are missing`}</strong>
      <p className="small muted">Moved, renamed or deleted since. Show Keo where {gone.length === 1 ? 'it is' : 'they are'} now, and the edit stays as it was.</p>
      <div className="bin-list">
        {gone.slice(0, 20).map((a) => (
          <div key={a.id} className="bin-item">
            <div className="bin-info">
              <span className="bin-name" title={a.path}>
                {a.name}
              </span>
            </div>
            <button className="btn sm" onClick={() => void find(a)}>
              <Icon name="folder" size={12} /> Find file
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function ProjectSounds({ project, onAddAsset, sel, onEdit }: { project: Project; onAddAsset: (a: Asset) => void; sel: Clip | null; onEdit: (ops: EditOp[]) => void }) {
  const sounds = project.assets.filter((a) => a.kind === 'audio');
  return (
    <div>
      {sel?.type === 'media' && project.assets.find((a) => a.id === sel.assetId)?.hasAudio && sel.volume > 0 && (
        <div className="lib-pad">
          <button className="btn sm" onClick={() => onEdit([{ op: 'detach_audio', clip: sel.id }])}>
            Extract the sound of the selected video
          </button>
        </div>
      )}
      {sounds.length === 0 && <p className="small muted lib-note">No sounds in this project yet.</p>}
      <div className="bin-list">
        {sounds.map((a) => (
          <div
            key={a.id}
            className="bin-item"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-keo-asset', a.id);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onDoubleClick={() => onAddAsset(a)}
          >
            <span className="bin-thumb audio">
              <Icon name="music" size={16} />
            </span>
            <div className="bin-info">
              <span className="bin-name">{a.name}</span>
              <span className="small muted">{fmt(a.duration)}</span>
            </div>
            <button className="btn icon sm ghost" onClick={() => onAddAsset(a)} title="Add at the playhead">
              <Icon name="plus" size={13} />
            </button>
          </div>
        ))}
      </div>
      <div className="bin-tools">
        <button className="btn sm" onClick={() => onEdit([{ op: 'add_track', kind: 'audio' }])}>
          <Icon name="music" size={13} /> Audio track
        </button>
      </div>
    </div>
  );
}

function TransitionItems({ project, sel, time, onEdit }: { project: Project; sel: Clip | null; time: number; onEdit: (ops: EditOp[]) => void }) {
  const ui = useUi();
  const cutClips = project.tracks.flatMap((t) => (t.kind === 'video' ? t.clips.filter((c) => c.type === 'media' && t.clips.some((o) => o.id !== c.id && o.type === 'media' && Math.abs(o.start + o.duration - c.start) < 0.05)) : []));
  const cuts = cutClips.map((c) => c.id);
  // The selected clip after a cut, else the cut nearest the playhead.
  const target = sel?.type === 'media' && cuts.includes(sel.id) ? sel : ([...cutClips].sort((a, b) => Math.abs(a.start - time) - Math.abs(b.start - time))[0] ?? null);
  const secondsOf = (k: (typeof TRANSITIONS)[number]) => (k === 'whip' || k === 'flash' ? 0.35 : 0.6);
  return (
    <TransitionGallery
      note={!target ? 'Put two clips one after the other, then click a transition.' : sel?.id === target.id ? 'Click to change into the selected clip with it. Double-click: every cut.' : `Click to put it on the cut at ${target.start.toFixed(1)} s (nearest the playhead). Double-click: every cut.`}
      current={target?.type === 'media' ? (target.transition?.kind ?? null) : null}
      onPick={(k) => (target ? onEdit([{ op: 'set', clip: target.id, transition: { kind: k, seconds: secondsOf(k) } }]) : ui.error(cuts.length ? 'Select the clip right after a cut first.' : 'There are no cuts yet.'))}
      onPickAll={(k) => cuts.length && onEdit(cuts.map((clip) => ({ op: 'set', clip, transition: { kind: k, seconds: secondsOf(k) } })))}
    />
  );
}

function CaptionLooks({ project, onEdit }: { project: Project; onEdit: (ops: EditOp[]) => void }) {
  const ui = useUi();
  const lines = project.tracks.filter((t) => t.kind === 'text' && t.name === CAPTIONS_TRACK).flatMap((t) => t.clips);
  const colours = lineColours(lines.map((c) => ({ start: c.start, end: c.start + c.duration })));
  return (
    <>
      <p className="small muted lib-note">{lines.length ? `Click a look to give all ${lines.length} caption lines that style.` : 'Add captions first (Auto captions).'}</p>
      <div className="lib-grid">
        {CAPTION_LOOKS.map((l) => (
          <button
            key={l.id}
            className="lib-card"
            onClick={() =>
              lines.length
                ? onEdit(
                    lines.map((c, i) => {
                      const t = c as TextClip;
                      // A colour of its own for each line.
                      const glow = l.glowing ? GLOW_COLOURS[colours[i]!]! : null;
                      const icon = l.emoji ? emojiFor(t.words?.length ? t.words : [{ text: t.text, start: 0 }]) : null;
                      // A tall video: the modern looks sit clear of the app's buttons (x a little left of centre).
                      const tall = project.height > project.width * 1.15;
                      const transform = l.y !== undefined ? { y: l.y, ...(l.active && tall ? { x: SAFE_ZONE.x } : {}) } : undefined;
                      return { op: 'set' as const, clip: c.id, style: { glow: 0, letterSpacing: 0, ...l.style, ...(glow ? { color: glow.color, glowColor: glow.glow } : {}) }, animOut: l.animOut ?? 'none', animSeconds: l.glowing ? 0.34 : 0.12, highlight: l.highlight ?? null, active: l.active ?? null, emoji: icon, ...(l.animIn ? { animIn: l.animIn } : {}), ...(transform ? { transform } : {}) };
                    }),
                  )
                : ui.error('There are no captions yet.')
            }
          >
            <span className="lib-card-art caption-art">
              <span style={CAPTION_CSS[l.id]?.css}>
                Say <span style={CAPTION_CSS[l.id]?.word}>it</span>
                {l.emoji ? ' 🔥' : ''}
              </span>
            </span>
            <span>{l.label}</span>
          </button>
        ))}
      </div>
    </>
  );
}
