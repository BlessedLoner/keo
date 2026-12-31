import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CAPTION_LOOKS } from '@shared/studioCaptionLooks';
import { CLIP_LENGTHS, CLIP_SHAPES, clipLink, ClipOptions, clock, readClock, type ClipJob, type ClipLength, type ClipShape, type MadeClip } from '@shared/studioClips';
import { projectDuration, type Project } from '@shared/studio';
import { FEELING_IDS, FEELINGS } from '@shared/studioFeelings';
import { Icon } from '../components/Icon';
import { useUi } from '../components/ui';
import { errText, invoke, subscribe } from '../lib/api';
import { CAPTION_CSS } from './Library';
import { mediaUrl } from './media';
import { Preview } from './Preview';
import '../styles/clips.css';

type Job = ClipJob & { edited?: string[] };
type Listening = { toHear: number; can: boolean; takesSeconds: number | null };
/** "about 25 min" for a length of time. */
const about = (seconds: number) => {
  const m = Math.max(1, Math.round(seconds / 60));
  return m < 90 ? `about ${m} min` : `about ${Math.round(m / 6) / 10} hours`;
};

const WORKING = ['listening', 'choosing', 'making'];
const spell = (s: number) => {
  const m = Math.round(s / 60);
  return s < 90 ? `${Math.round(s)} s` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
};

/**
 * Clips from a long video: add it (a file, or a Drive, Dropbox or direct link), say what to find, and
 * Keo makes finished short clips, best first. Each opens in the editor like any other project.
 */
export function ClipsPage({ initial, onOpen, onBack }: { initial?: string | null; onOpen: (projectId: string) => void; onBack: () => void }) {
  const ui = useUi();
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [current, setCurrent] = useState<string | null>(initial ?? null);
  const [adding, setAdding] = useState(false);
  const [download, setDownload] = useState<{ name: string; bytes: number; total: number | null } | null>(null);
  /** Videos already on this PC, newest first (a finished download shows up by itself). */
  const [recent, setRecent] = useState<Array<{ path: string; name: string; bytes: number; at: number; fresh?: boolean }>>([]);
  const load = useCallback(() => invoke('clips:list', {}).then(setJobs, (e) => ui.error(errText(e))), [ui]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(
    () =>
      subscribe('studio:clips', (m) => {
        if (m.download) setDownload(m.download);
        const f = m.found;
        if (f) setRecent((l) => [{ ...f, fresh: true }, ...l.filter((x) => x.path !== f.path)].slice(0, 8));
        if (m.removed) setJobs((l) => l?.filter((j) => j.id !== m.removed) ?? l);
        const job = m.job;
        if (job) setJobs((l) => (l ? [{ ...l.find((x) => x.id === job.id), ...job }, ...l.filter((x) => x.id !== job.id)] : l));
      }),
    [],
  );
  useEffect(() => {
    void invoke('clips:recent', {}).then(setRecent, () => undefined);
    // Leaving the page ends the watch on the Downloads folder.
    return () => void invoke('clips:stopWaiting', {}).catch(() => undefined);
  }, []);
  const put = (j: ClipJob) => {
    setJobs((l) => [{ ...l?.find((x) => x.id === j.id), ...j }, ...(l ?? []).filter((x) => x.id !== j.id)]);
    setCurrent(j.id);
  };
  const add = async (f: () => Promise<ClipJob | null>) => {
    setAdding(true);
    setDownload(null);
    try {
      const j = await f();
      if (j) put(j);
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setAdding(false);
      setDownload(null);
    }
  };
  const job = jobs?.find((j) => j.id === current) ?? null;
  return (
    <div className="clips-page">
      <header className="clips-head">
        <button className="btn sm" onClick={() => (job ? setCurrent(null) : onBack())}>
          ← {job ? 'All videos' : 'Studio'}
        </button>
        <div>
          <h2>{job ? job.name : 'Clip a long video'}</h2>
          <p className="muted small">{job ? `${spell(job.seconds)} · ${job.width}×${job.height}${job.heard ? ` · ${job.ownCaptions ? 'your caption file' : `${spell(job.heard)} heard`}` : ''}` : 'A podcast, film, anime, game or talk becomes short clips, cut, framed and captioned.'}</p>
        </div>
      </header>
      {jobs === null ? (
        <div className="clips-wait">
          <span className="spinner" />
        </div>
      ) : job ? (
        <JobView key={job.id} job={job} onOpen={onOpen} onChanged={put} onReload={load} onDeleted={() => setCurrent(null)} />
      ) : (
        <>
          <AddVideo
            busy={adding}
            download={download}
            onPick={() => void add(() => invoke('clips:add', {}))}
            onFile={(path) => void add(() => invoke('clips:add', { path }))}
            onLink={(url) => void add(() => invoke('clips:addLink', { url }))}
          />
          {recent.length > 0 && (
            <section className="clips-videos">
              <h3>On this PC</h3>
              <div className="clips-recent">
                {recent.map((f) => (
                  <button key={f.path} className={`clips-recent-one ${f.fresh ? 'fresh' : ''}`} disabled={adding} title={f.path} onClick={() => void add(() => invoke('clips:add', { path: f.path }))}>
                    <Icon name="film" size={16} />
                    <span>
                      <strong>{f.name}</strong>
                      <span className="small muted">
                        {f.fresh ? 'Just arrived · ' : ''}
                        {f.bytes >= 1e9 ? `${(f.bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(f.bytes / 1e6))} MB`} · {new Date(f.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                      </span>
                    </span>
                    <span className="clips-recent-go small">Clip it</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {jobs.length > 0 && (
            <section className="clips-videos">
              <h3>Your long videos</h3>
              <div className="clips-video-grid">
                {jobs.map((j) => (
                  <button key={j.id} className="clips-video" onClick={() => setCurrent(j.id)}>
                    <Cover job={j} clip={j.clips.find((c) => c.state === 'ready')} />
                    <span className="clips-video-name">{j.name}</span>
                    <span className="small muted">
                      {spell(j.seconds)} · {WORKING.includes(j.state) ? 'working…' : j.clips.length ? `${j.clips.length} clip${j.clips.length === 1 ? '' : 's'}` : 'no clips yet'}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** A clip's picture (made with the clip). */
function Cover({ job, clip }: { job: Job; clip?: MadeClip | undefined }) {
  const [png, setPng] = useState<string | null>(null);
  const key = clip ? `${clip.id}/${clip.madeAt ?? ''}` : null;
  useEffect(() => {
    if (!clip) return setPng(null);
    let live = true;
    void invoke('clips:cover', { id: job.id, clip: clip.id }).then((r) => live && setPng(r.png), () => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, key]);
  return <span className="clips-cover">{png ? <img src={`data:image/png;base64,${png}`} alt="" /> : <Icon name={clip?.state === 'making' ? 'clock' : 'film'} size={22} />}</span>;
}

// ---------------------------------------------------------------- adding a video

function AddVideo({ busy, download, onPick, onFile, onLink }: { busy: boolean; download: { name: string; bytes: number; total: number | null } | null; onPick: () => void; onFile: (path: string) => void; onLink: (url: string) => void }) {
  const ui = useUi();
  const [over, setOver] = useState(false);
  const [link, setLink] = useState('');
  const what = link.trim() ? clipLink(link) : null;
  return (
    <section
      className={`clips-add ${over ? 'over' : ''}`}
      onDragOver={(e) => {
        if (busy || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const file = e.dataTransfer.files[0];
        const path = file ? window.keo.pathForFile(file) : null;
        if (path && !busy) onFile(path);
      }}
    >
      {busy ? (
        <div className="clips-adding">
          <span className="spinner" />
          <strong>{download ? `Downloading “${download.name}”` : 'Opening your video…'}</strong>
          {download && (
            <>
              <span className="small muted">
                {(download.bytes / 1e6).toFixed(0)} MB{download.total ? ` of ${(download.total / 1e6).toFixed(0)} MB` : ''}
              </span>
              {download.total && <Bar value={download.bytes / download.total} />}
              <button className="btn sm" onClick={() => void invoke('clips:stopLink', {})}>
                Stop
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          <span className="clips-add-icon">
            <Icon name="scissors" size={26} />
          </span>
          <strong>Drop your video here</strong>
          <span className="small muted">MP4 or MOV works best. One or two hours is fine.</span>
          <button className="btn primary" onClick={onPick}>
            Choose a video
          </button>
          <div className="clips-or small muted">or paste a link</div>
          <form
            className="clips-link"
            onSubmit={(e) => {
              e.preventDefault();
              if (what?.kind === 'file' || what?.kind === 'archive') onLink(link.trim());
            }}
          >
            <input className="input" aria-label="Link to a video" placeholder="Drive, Dropbox, archive.org, or a page with a video" value={link} onChange={(e) => setLink(e.target.value)} />
            <button className="btn" disabled={what?.kind !== 'file' && what?.kind !== 'archive'}>
              Get it
            </button>
          </form>
          {what?.kind === 'bad' && <p className="small clips-hint">That does not look like a full link yet. It starts with https://</p>}
          {what?.kind === 'site' && (
            <div className="clips-hint small">
              <p>
                <strong>{what.name} does not let apps download its videos</strong>, so Keo cannot fetch this one from the link.{' '}
                {what.site === 'tiktok' ? 'If its maker allows saving, TikTok’s own Save video button gives you the file. ' : ''}
                Any video file on this PC works, whoever made it: once it is in your Downloads folder it shows up here, ready to clip.
              </p>
              <p>
                <button type="button" className="btn sm" onClick={() => void invoke('clips:openPage', { url: link.trim() }).catch((e) => ui.error(errText(e)))}>
                  {what.site === 'youtube' ? 'It is on my channel: open its download page' : `Open it in ${what.name}`}
                </button>
              </p>
            </div>
          )}
          {!what && <p className="small muted">Want films to cut scenes from? The Internet Archive (archive.org) has old films that are free to use: paste a film’s page link here.</p>}
          {what?.kind === 'archive' && <p className="small muted">From the Internet Archive. Check the rights on its page before you post it.</p>}
          {what?.kind === 'file' && <p className="small muted">Only use videos you made or have the right to use. A Drive or Dropbox file must be shared with “Anyone with the link”.</p>}
        </>
      )}
    </section>
  );
}

const Bar = ({ value }: { value: number }) => (
  <span className="clips-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
    <span style={{ width: `${Math.max(2, Math.min(100, value * 100))}%` }} />
  </span>
);

// ---------------------------------------------------------------- one video

function JobView({ job, onOpen, onChanged, onReload, onDeleted }: { job: Job; onOpen: (projectId: string) => void; onChanged: (j: ClipJob) => void; onReload: () => Promise<void>; onDeleted: () => void }) {
  const ui = useUi();
  const working = WORKING.includes(job.state);
  const [setup, setSetup] = useState(!job.clips.length);
  const [playing, setPlaying] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // How far the clip being exported is.
  const [saving, setSaving] = useState<{ project: string; percent: number } | null>(null);
  useEffect(() => subscribe('studio:progress', (m) => setSaving(m.stage === 'sound' || m.stage === 'video' || m.stage === 'saving' ? { project: m.projectId, percent: m.stage === 'sound' ? 0 : Math.round((100 * (m.done ?? 0)) / Math.max(1, m.total ?? 1)) } : null)), []);
  const act = async (f: () => Promise<ClipJob>) => {
    setStarting(true);
    try {
      onChanged(await f());
      return true;
    } catch (e) {
      ui.error(errText(e));
      return false;
    } finally {
      setStarting(false);
    }
  };
  // Which clips the user changed in the editor is asked again when the work ends.
  const before = useRef(working);
  useEffect(() => {
    if (before.current && !working) void onReload();
    before.current = working;
  }, [working, onReload]);
  const ready = job.clips.filter((c) => c.state === 'ready');
  const oldWords = ready.filter((c) => OLD_WORDS.test(c.note ?? ''));
  const exporting = job.clips.some((c) => c.exporting);
  const shown = [...job.clips].sort((a, b) => (a.state === 'ready' || b.state !== 'ready' ? 0 : 1) || b.score - a.score || a.from - b.from);
  const open = job.clips.find((c) => c.id === playing) ?? null;
  return (
    <div className="clips-job">
      {working && (
        <div className="clips-progress">
          <span className="spinner" />
          <div>
            <strong>{job.message || 'Working…'}</strong>
            <Bar value={job.progress} />
            <span className="small muted">{job.state === 'listening' ? 'This happens once for this video. You can use the rest of Keo meanwhile, or stop and carry on later.' : job.state === 'making' ? 'Finished clips show up below as they are made.' : 'Reading everything that was said.'}</span>
          </div>
          <button className="btn sm" onClick={() => void invoke('clips:stop', { id: job.id })}>
            <Icon name="stop" size={12} /> Stop
          </button>
        </div>
      )}
      {!working && job.message && (
        <div className={`clips-message ${job.state}`}>
          <Icon name={job.state === 'ready' ? 'info' : 'warn'} size={16} />
          <span>{job.message}</span>
          {job.state === 'paused' && (
            <button className="btn sm primary" disabled={starting} onClick={() => void act(() => invoke('clips:resume', { id: job.id }))}>
              Carry on
            </button>
          )}
          {job.state === 'paused' && job.words > 0 && !job.clips.some((c) => c.state === 'waiting') && job.heard < job.seconds - 2 && (
            <button className="btn sm" disabled={starting} onClick={() => void act(() => invoke('clips:useHeard', { id: job.id }))}>
              Clips from what it heard ({spell(job.heard)})
            </button>
          )}
        </div>
      )}
      {!working && setup && (
        <Setup
          job={job}
          busy={starting}
          onClose={job.clips.length ? () => setSetup(false) : undefined}
          onChanged={onChanged}
          onRun={async (options) => {
            if (await act(() => invoke('clips:run', { id: job.id, options }))) setSetup(false);
          }}
        />
      )}
      {job.clips.length > 0 && (
        <>
          <div className="clips-tools">
            <h3>
              {ready.length} clip{ready.length === 1 ? '' : 's'}
            </h3>
            <span className="grow" />
            {!setup && !working && (
              <button className="btn sm" onClick={() => setSetup(true)}>
                <Icon name="plus" size={12} /> More clips
              </button>
            )}
            {!setup && !working && !exporting && oldWords.length > 0 && (
              <button
                className="btn sm"
                disabled={starting}
                title="Makes these clips again: the video’s own captions are taken out, and Keo’s stand in their place"
                onClick={() =>
                  void (async () => {
                    const mine = oldWords.filter((c) => job.edited?.includes(c.id)).length;
                    if (mine && !(await ui.confirm({ title: 'Fix the captions?', body: `You changed ${mine === 1 ? 'one of these clips' : `${mine} of these clips`} in the editor. Making ${mine === 1 ? 'it' : 'them'} again replaces those changes.`, confirmLabel: 'Fix the captions', danger: true }))) return;
                    await act(() => invoke('clips:remakeAll', { id: job.id, clips: oldWords.map((c) => c.id) }));
                  })()
                }
              >
                <Icon name="retry" size={12} /> Fix the captions{oldWords.length > 1 ? ` (${oldWords.length})` : ''}
              </button>
            )}
            {exporting ? (
              <button className="btn sm" onClick={() => void invoke('clips:stopExport', {})}>
                <span className="spinner tiny" /> Stop exporting ({job.clips.filter((c) => c.exporting).length} left)
              </button>
            ) : (
              ready.length > 0 && (
                <button className="btn sm primary" disabled={working} onClick={() => void act(() => invoke('clips:export', { id: job.id, clips: ready.map((c) => c.id) }))}>
                  <Icon name="download" size={12} /> Export all
                </button>
              )
            )}
          </div>
          <div className={`clips-grid ${job.options.shape}`}>
            {shown.map((c) => (
              <ClipCard key={c.id} job={job} clip={c} busy={working || starting} percent={c.projectId && saving?.project === c.projectId ? saving.percent : undefined} onPlay={() => setPlaying(c.id)} onEdit={() => c.projectId && onOpen(c.projectId)} onExport={() => void act(() => invoke('clips:export', { id: job.id, clips: [c.id] }))} onRetry={() => void act(() => invoke('clips:remake', { id: job.id, clip: c.id }))} onDrop={() => void act(() => invoke('clips:drop', { id: job.id, clip: c.id }))} />
            ))}
          </div>
        </>
      )}
      {!working && (
        <button
          className="btn sm ghost clips-delete"
          onClick={() =>
            void (async () => {
              const n = job.clips.length;
              const ok = await ui.confirm({ title: 'Remove this video from Clips?', body: `${n ? `Its ${n} clip${n === 1 ? '' : 's'}, also ones you edited, and` : 'Keo’s notes on it, with'} the words Keo heard are deleted. Your video file and the clips you exported stay where they are.`, confirmLabel: 'Remove', danger: true });
              if (!ok) return;
              try {
                await invoke('clips:delete', { id: job.id });
                onDeleted();
              } catch (e) {
                ui.error(errText(e));
              }
            })()
          }
        >
          <Icon name="trash" size={12} /> Remove this video
        </button>
      )}
      {open?.projectId && <ClipPlayer job={job} clip={open} working={working} onClose={() => setPlaying(null)} onEdit={() => onOpen(open.projectId!)} onRemake={(change) => act(() => invoke('clips:remake', { id: job.id, clip: open.id, ...change }))} />}
    </div>
  );
}

/** A clip made before Keo could take a video’s own captions out of the picture. */
const OLD_WORDS = /already has captions/;

function ClipCard({ job, clip: c, busy, percent, onPlay, onEdit, onExport, onRetry, onDrop }: { job: Job; clip: MadeClip; busy: boolean; percent?: number; onPlay: () => void; onEdit: () => void; onExport: () => void; onRetry: () => void; onDrop: () => void }) {
  const ui = useUi();
  const ready = c.state === 'ready';
  return (
    <article className={`clip-card ${c.state}`}>
      <button className="clip-pic" onClick={onPlay} disabled={!ready} aria-label={`Play “${c.title}”`}>
        <Cover job={job} clip={c} />
        {c.state === 'making' && <span className="spinner" />}
        {ready && (
          <span className="clip-play">
            <Icon name="play" size={18} />
          </span>
        )}
        {c.score > 0 && (
          <span className="clip-score" title="How strong Keo thinks it is, against the other moments in this video. Not a promise of views.">
            {c.score}
          </span>
        )}
        <span className="clip-time">{clock(c.seconds ?? c.to - c.from)}</span>
      </button>
      <strong className="clip-title">{c.title}</strong>
      <span className="small muted">
        {c.parts ? `${c.parts.length} scenes` : `${clock(c.from)}–${clock(c.to)}`}
        {c.scene && !c.parts && c.feeling ? ` · ${FEELINGS[c.feeling].label}` : ''}
        {job.edited?.includes(c.id) ? ' · edited' : ''}
      </span>
      {c.why && <p className="small">{c.why}</p>}
      {c.note && <p className="small clip-note">{c.note}</p>}
      {ready && /could not follow|shows the whole picture/.test(c.note ?? '') && (
        <button className="btn sm" disabled={busy} title="Makes this clip again, with the camera on the people" onClick={onRetry}>
          <Icon name="retry" size={12} /> Try to follow them again
        </button>
      )}
      {c.error && <p className="small clip-error">{c.error}</p>}
      <div className="clip-actions">
        {c.state === 'failed' ? (
          <button className="btn sm" disabled={busy} onClick={onRetry}>
            <Icon name="retry" size={12} /> Try again
          </button>
        ) : (
          <button className="btn sm" disabled={!ready} onClick={onEdit}>
            <Icon name="edit" size={12} /> Edit
          </button>
        )}
        {c.exporting ? (
          <span className="small muted">
            <span className="spinner tiny" /> {percent === undefined ? 'Waiting' : `Exporting ${percent}%`}
          </span>
        ) : c.state === 'failed' ? null : c.file ? (
          <button className="btn sm" onClick={() => void invoke('clips:reveal', { id: job.id, clip: c.id }).catch((e) => ui.error(errText(e)))}>
            <Icon name="folder" size={12} /> Show file
          </button>
        ) : (
          <button className="btn sm" disabled={!ready || busy} onClick={onExport}>
            <Icon name="download" size={12} /> Export
          </button>
        )}
        <button
          className="btn icon sm ghost"
          title="Remove this clip"
          disabled={busy}
          onClick={() =>
            void (async () => {
              const edited = job.edited?.includes(c.id);
              if (await ui.confirm({ title: 'Remove this clip?', body: `“${c.title}”${edited ? ', with the changes you made to it,' : ''} is deleted. The long video stays.`, confirmLabel: 'Remove', danger: true })) onDrop();
            })()
          }
        >
          <Icon name="trash" size={12} />
        </button>
      </div>
    </article>
  );
}

// ---------------------------------------------------------------- what to make

interface Part {
  from: string;
  to: string;
}

function Setup({ job, busy, onRun, onClose, onChanged }: { job: Job; busy: boolean; onRun: (o: ClipOptions) => Promise<void>; onClose?: (() => void) | undefined; onChanged: (j: ClipJob) => void }) {
  const ui = useUi();
  const [o, setO] = useState<ClipOptions>(() => {
    const { quick: _quick, ...rest } = job.options;
    return { ...rest, captionsAnyway: false };
  });
  const set = (x: Partial<ClipOptions>) => setO((v) => ({ ...v, ...x }));
  // Film scenes have their own style to start from; what the user had comes back with the other kinds.
  const talkStyle = useRef<Partial<ClipOptions>>({ shape: 'vertical', captions: 'box-pop', hook: false });
  const setMode = (mode: ClipOptions['mode']) => {
    if (mode === o.mode) return;
    if (mode === 'scenes') {
      talkStyle.current = { shape: o.shape, captions: o.captions, hook: o.hook };
      set({ mode, shape: 'square', captions: 'movie-glow', hook: true });
    } else set({ mode, ...(o.mode === 'scenes' ? talkStyle.current : {}) });
  };
  const [parts, setParts] = useState<Part[]>(() => (job.options.mode === 'ranges' && job.options.ranges?.length && !job.clips.length ? job.options.ranges.map((r) => ({ from: clock(r.from), to: clock(r.to) })) : [{ from: '', to: '' }]));
  const [only, setOnly] = useState<Part | null>(null);
  const [active, setActive] = useState(0);
  const video = useRef<HTMLVideoElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const read = (p: Part) => ({ from: readClock(p.from), to: readClock(p.to) });
  const bad = (p: Part) => {
    const r = read(p);
    if (!p.from.trim() && !p.to.trim()) return null;
    if ((p.from.trim() && r.from === null) || (p.to.trim() && r.to === null)) return 'Write a time like 12:30 or 1:05:20.';
    if (r.from === null || r.to === null) return 'It needs a start and an end.';
    if (r.to <= r.from) return 'The end comes before the start.';
    if (r.from >= job.seconds) return `The video ends at ${clock(job.seconds)}.`;
    return null;
  };
  const whole = parts.flatMap((p) => {
    const r = read(p);
    return !bad(p) && r.from !== null && r.to !== null ? [{ from: r.from, to: Math.min(job.seconds, r.to) }] : [];
  });
  const inside = only && !bad(only) ? read(only) : null;
  const options = useMemo<ClipOptions | null>(() => {
    const { ranges: _r, within: _w, ...rest } = o;
    const r = ClipOptions.safeParse({ ...rest, ...(o.mode === 'ranges' ? { ranges: whole } : inside && inside.from !== null && inside.to !== null ? { within: { from: inside.from, to: Math.min(job.seconds, inside.to) } } : {}) });
    return r.success ? r.data : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o, JSON.stringify(whole), JSON.stringify(inside)]);
  const [listening, setListening] = useState<Listening | null>(null);
  const asked = JSON.stringify([options?.mode, options?.ranges, options?.within, job.heard]);
  useEffect(() => {
    if (!options) return;
    let live = true;
    void invoke('clips:listening', { id: job.id, options }).then((r) => live && setListening(r), () => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, job.id]);

  const target = o.mode === 'ranges' ? parts[active] : only;
  const mark = (side: 'from' | 'to') => {
    const t = clock(video.current?.currentTime ?? 0);
    if (o.mode === 'ranges') setParts((l) => l.map((p, i) => (i === active ? { ...p, [side]: t } : p)));
    else setOnly((p) => ({ from: '', to: '', ...p, [side]: t }));
  };
  const problem = o.mode === 'describe' && !o.describe?.trim() ? 'Say what Keo should look for.' : o.mode === 'ranges' && (!whole.length || parts.some(bad)) ? (parts.map(bad).find(Boolean) ?? 'Add at least one part.') : o.mode !== 'ranges' && only && bad(only) ? bad(only) : !options ? 'Something is missing.' : null;
  const cannot = !!listening && listening.toHear > 0 && !listening.can && o.mode !== 'ranges' && o.mode !== 'action';
  return (
    <section className="clips-setup">
      <div className="clips-left">
        <video ref={video} src={mediaUrl(job.sourceProject, job.assetId)} controls preload="metadata" />
        <div className="clips-mark">
          <button className="btn sm" disabled={!target && o.mode === 'ranges'} onClick={() => mark('from')}>
            Start here
          </button>
          <button className="btn sm" disabled={!target && o.mode === 'ranges'} onClick={() => mark('to')}>
            End here
          </button>
          <span className="small muted">{o.mode === 'ranges' ? 'Play to the moment, then mark it.' : 'Optional: only look inside a part.'}</span>
        </div>
        {o.mode !== 'ranges' && only && (
          <div className="clips-part">
            <TimeBox label="From" value={only.from} onChange={(v) => setOnly({ ...only, from: v })} />
            <TimeBox label="To" value={only.to} onChange={(v) => setOnly({ ...only, to: v })} />
            <button className="btn icon sm ghost" title="Look in the whole video again" onClick={() => setOnly(null)}>
              <Icon name="x" size={12} />
            </button>
          </div>
        )}
      </div>
      <div className="clips-right">
        <div className="clips-modes" role="radiogroup" aria-label="What to find">
          {(
            [
              ['best', 'sparkle', 'Best moments', 'Keo finds them'],
              ['scenes', 'film', 'Movie scenes', 'Action, funny, emotional, big lines'],
              ['action', 'flag', 'Action only', 'Films, anime, games, sport'],
              ['describe', 'search', 'Describe it', 'Say what you want'],
              ['ranges', 'clock', 'I know the times', 'Give start and end'],
            ] as const
          ).map(([id, icon, name, sub]) => (
            <button key={id} role="radio" aria-checked={o.mode === id} className={o.mode === id ? 'on' : ''} onClick={() => setMode(id)}>
              <Icon name={icon} size={17} />
              <span>
                <strong>{name}</strong>
                <span className="small muted">{sub}</span>
              </span>
            </button>
          ))}
        </div>
        {o.mode === 'scenes' && (
          <>
            <Field label="Kinds of scene (none chosen: Keo takes the strongest of any kind)">
              <div className="clips-feelings" role="group" aria-label="Kinds of scene">
                {FEELING_IDS.map((f) => {
                  const on = o.feelings.includes(f);
                  return (
                    <button key={f} aria-pressed={on} className={on ? 'on' : ''} title={FEELINGS[f].for} onClick={() => set({ feelings: on ? o.feelings.filter((x) => x !== f) : [...o.feelings, f] })}>
                      {FEELINGS[f].label}
                    </button>
                  );
                })}
              </div>
            </Field>
            <Field label="Make">
              <div className="clips-shapes" role="radiogroup" aria-label="Make">
                <button role="radio" aria-checked={!o.joined} className={o.joined ? '' : 'on'} onClick={() => set({ joined: false })}>
                  <strong>Each scene on its own</strong>
                </button>
                <button role="radio" aria-checked={o.joined} className={o.joined ? 'on' : ''} onClick={() => set({ joined: true })}>
                  <strong>One video of the best</strong> <span className="small muted">under 3 min</span>
                </button>
              </div>
            </Field>
            <input className="input" maxLength={600} aria-label="Anything special to look for" placeholder="Anything special? For example: only scenes with Agent 47 (optional)" value={o.describe ?? ''} onChange={(e) => set({ describe: e.target.value || undefined })} />
          </>
        )}
        {o.mode === 'describe' && <textarea className="input" rows={2} maxLength={600} autoFocus placeholder="For example: when she explains how she lost everything, or every joke about his brother" value={o.describe ?? ''} onChange={(e) => set({ describe: e.target.value })} />}
        {o.mode === 'ranges' && (
          <div className="clips-parts">
            {parts.map((p, i) => (
              <div key={i} className={`clips-part ${i === active ? 'on' : ''}`} onFocus={() => setActive(i)}>
                <span className="small muted">Clip {i + 1}</span>
                <TimeBox label="Start" value={p.from} onChange={(v) => setParts((l) => l.map((x, k) => (k === i ? { ...x, from: v } : x)))} />
                <TimeBox label="End" value={p.to} onChange={(v) => setParts((l) => l.map((x, k) => (k === i ? { ...x, to: v } : x)))} />
                {parts.length > 1 && (
                  <button
                    className="btn icon sm ghost"
                    title="Take this part out"
                    onClick={() => {
                      setParts((l) => l.filter((_, k) => k !== i));
                      setActive(0);
                    }}
                  >
                    <Icon name="x" size={12} />
                  </button>
                )}
                {bad(p) && <span className="small clip-error">{bad(p)}</span>}
              </div>
            ))}
            {parts.length < 20 && (
              <button
                className="btn sm"
                onClick={() => {
                  setParts((l) => [...l, { from: '', to: '' }]);
                  setActive(parts.length);
                }}
              >
                <Icon name="plus" size={12} /> Another part
              </button>
            )}
          </div>
        )}
        {o.mode !== 'ranges' && (
          <div className="clips-row">
            <Field label="Length">
              <select className="select" value={o.length} onChange={(e) => set({ length: e.target.value as ClipLength })}>
                {(Object.keys(CLIP_LENGTHS) as ClipLength[]).map((l) => (
                  <option key={l} value={l}>
                    {CLIP_LENGTHS[l].label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="How many">
              <select className="select" value={String(o.count)} onChange={(e) => set({ count: e.target.value === 'auto' ? 'auto' : Number(e.target.value) })}>
                <option value="auto">Keo decides</option>
                {[1, 3, 5, 8, 10, 15, 20, 30].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        <Field label="Shape">
          <div className="clips-shapes" role="radiogroup" aria-label="Shape">
            {(Object.keys(CLIP_SHAPES) as ClipShape[]).map((s) => (
              <button key={s} role="radio" aria-checked={o.shape === s} className={o.shape === s ? 'on' : ''} onClick={() => set({ shape: s })} title={CLIP_SHAPES[s].for}>
                <span style={{ aspectRatio: `${CLIP_SHAPES[s].width} / ${CLIP_SHAPES[s].height}` }} />
                <span className="small">{CLIP_SHAPES[s].label}</span>
              </button>
            ))}
          </div>
        </Field>
        <Field label="Captions">
          <div className="clips-looks" role="radiogroup" aria-label="Captions">
            {CAPTION_LOOKS.map((l) => (
              <button key={l.id} role="radio" aria-checked={o.captions === l.id} aria-label={l.label} title={l.label} className={o.captions === l.id ? 'on' : ''} onClick={() => set({ captions: l.id })}>
                <span style={CAPTION_CSS[l.id]?.css}>
                  Say <span style={CAPTION_CSS[l.id]?.word}>it</span>
                </span>
              </button>
            ))}
            <button role="radio" aria-checked={o.captions === 'none'} className={o.captions === 'none' ? 'on' : ''} onClick={() => set({ captions: 'none' })}>
              None
            </button>
          </div>
          {job.burned && o.captions !== 'none' && job.clips.some((c) => /captions of its own/.test(c.note ?? '')) && (
            <label className="small clips-check">
              <input type="checkbox" checked={o.captionsAnyway} onChange={(e) => set({ captionsAnyway: e.target.checked })} /> This video already has captions in its picture. Add Keo’s too.
            </label>
          )}
        </Field>
        <details className="clips-more">
          <summary>
            <Icon name="settings" size={14} /> Fine-tune <span className="small muted">Keo has set these for you</span>
          </summary>
        <div className="clips-switches">
          {o.captions !== 'none' && (
            <label className="clips-speed small">
              Caption size
              <select className="select" value={o.captionSize} onChange={(e) => set({ captionSize: e.target.value as ClipOptions['captionSize'] })}>
                <option value="small">Small</option>
                <option value="medium">Medium</option>
                <option value="large">Large</option>
              </select>
            </label>
          )}
          {(
            [
              ['framing', 'Follow the person', 'Fills the frame and stays on whoever is talking'],
              ['opening', 'Strong opening', 'Starts with its most gripping seconds, then plays from the beginning'],
              ['tighten', 'Cut pauses and “um”s', 'Keeps it moving'],
              ['zooms', o.mode === 'scenes' ? 'Zooms and effects' : 'Zooms', o.mode === 'scenes' ? 'Slow pushes on big lines, slow motion and black and white on the hardest hits' : 'On new sentences, or on the hits in action scenes'],
              ['sounds', 'Sound effects', 'Keo’s sounds on the cuts, captions, zooms and hits'],
              ['music', 'Music', 'Music Keo makes for the clip (or a song of yours that suits), quieter while someone speaks. Left out where the video has music of its own'],
              ['hook', 'Headline', 'A few words at the top for the first seconds, for people who watch without sound'],
            ] as const
          ).filter(([k]) => o.mode !== 'scenes' || (k !== 'opening' && k !== 'tighten')).map(([k, name, sub]) => (
            <label key={k} className="toggle" title={sub}>
              <input type="checkbox" checked={k === 'framing' ? o.framing === 'follow' : o[k]} onChange={(e) => set(k === 'framing' ? { framing: e.target.checked ? 'follow' : 'whole' } : { [k]: e.target.checked })} />
              <span>{name}</span>
            </label>
          ))}
          {o.mode !== 'scenes' && (
            <label className="clips-speed small">
              Speed
              <select className="select" value={o.speed} onChange={(e) => set({ speed: Number(e.target.value) })}>
                {[1, 1.1, 1.2, 1.35, 1.5].map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
          {!job.ownCaptions && o.mode !== 'action' && (
            <div className="clips-own small">
              <button className="btn sm ghost" onClick={() => fileInput.current?.click()}>
                <Icon name="captions" size={13} /> Use a subtitle file I have
              </button>
              <input
                ref={fileInput}
                type="file"
                accept=".srt,.vtt"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  void f
                    .text()
                    .then((text) => invoke('clips:captions', { id: job.id, text }))
                    .then((j) => {
                      onChanged(j);
                      ui.toast('Keo has the words from your subtitle file.', 'success');
                    })
                    .catch((err) => ui.error(errText(err)));
                }}
              />
              <span className="muted">Optional. Keo writes the captions itself.</span>
            </div>
          )}
          <p className="small muted clips-reads">To pick the moments, Keo’s AI reads what is said and may look at a few small pictures from the video.</p>
        </details>
        <div className="clips-go">
          {onClose && (
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
          )}
          <button className="btn primary" disabled={busy || !!problem || cannot} onClick={() => options && void onRun(options)}>
            {busy ? <span className="spinner tiny" /> : <Icon name="scissors" size={14} />} {o.mode === 'ranges' ? `Make ${whole.length || ''} clip${whole.length === 1 ? '' : 's'}` : o.mode === 'scenes' ? 'Find and edit scenes' : 'Find and make clips'}
          </button>
          {problem ? (
            <span className="small muted">{problem}</span>
          ) : cannot ? (
            <span className="small">Sign in to your free Keo account, and Keo can listen to this video.</span>
          ) : (
            listening && listening.toHear > 0 && <span className="small muted">{listening.takesSeconds && listening.takesSeconds > 240 ? `Takes ${about(listening.takesSeconds)}` : 'Takes a few minutes'}. You can keep using Keo meanwhile.</span>
          )}
        </div>
      </div>
    </section>
  );
}

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="clips-field">
    <span className="small muted">{label}</span>
    {children}
  </div>
);
const TimeBox = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => <input className="input clips-timebox" aria-label={label} placeholder={`${label} 12:30`} value={value} onChange={(e) => onChange(e.target.value)} />;

// ---------------------------------------------------------------- watching and changing one clip

function ClipPlayer({ job, clip, working, onClose, onEdit, onRemake }: { job: Job; clip: MadeClip; working: boolean; onClose: () => void; onEdit: () => void; onRemake: (c: { from: number; to: number; hook: string; title: string }) => Promise<boolean> }) {
  const ui = useUi();
  const [project, setProject] = useState<Project | null>(null);
  const [time, setTime] = useState(0);
  const [play, setPlay] = useState(false);
  const [from, setFrom] = useState(clip.from);
  const [to, setTo] = useState(clip.to);
  const [title, setTitle] = useState(clip.title);
  const [hook, setHook] = useState(clip.hook);
  useEffect(() => {
    let live = true;
    setPlay(false);
    setTime(0);
    void invoke('studio:get', { id: clip.projectId! }).then((p) => {
      if (!live) return;
      setProject(p as Project);
      setPlay(true);
    }, (e) => live && ui.error(errText(e)));
    return () => {
      live = false;
    };
  }, [clip.projectId, ui]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === ' ' && !(e.target instanceof HTMLElement && /INPUT|TEXTAREA|BUTTON/.test(e.target.tagName))) {
        e.preventDefault();
        setPlay((p) => !p);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const changed = Math.abs(from - clip.from) > 0.05 || Math.abs(to - clip.to) > 0.05 || hook !== clip.hook || title !== clip.title;
  const edited = job.edited?.includes(clip.id);
  const remake = async () => {
    if (edited && !(await ui.confirm({ title: 'Make it again?', body: 'You changed this clip in the editor. Making it again replaces those changes.', confirmLabel: 'Make it again', danger: true }))) return;
    setPlay(false);
    if (await onRemake({ from, to, hook: hook.trim(), title: title.trim() || clip.title })) onClose();
  };
  const nudge = (label: string, value: number, move: (v: number) => void) => (
    <div className="clips-nudge">
      <span className="small muted">{label}</span>
      {[-5, -1].map((d) => (
        <button key={d} className="btn sm" onClick={() => move(value + d)}>
          {d} s
        </button>
      ))}
      <strong>{clock(value)}</strong>
      {[1, 5].map((d) => (
        <button key={d} className="btn sm" onClick={() => move(value + d)}>
          +{d} s
        </button>
      ))}
    </div>
  );
  const length = project ? projectDuration(project) : 0;
  return (
    <div className="clips-modal" role="dialog" aria-modal="true" aria-label={clip.title} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="clips-watch">
        <div className="clips-screen">
          {project ? <Preview project={project} time={time} playing={play} onTime={setTime} onEnd={() => setPlay(false)} /> : <span className="spinner" />}
          <div className="clips-controls">
            <button className="btn icon sm" title={play ? 'Pause' : 'Play'} onClick={() => (!play && time >= length - 0.1 ? (setTime(0), setPlay(true)) : setPlay(!play))}>
              <Icon name={play ? 'pause' : 'play'} size={14} />
            </button>
            <input
              type="range"
              min={0}
              max={length || 1}
              step={0.05}
              value={Math.min(time, length)}
              aria-label="Time"
              onChange={(e) => {
                setPlay(false);
                setTime(Number(e.target.value));
              }}
            />
            <span className="small muted">
              {clock(time)} / {clock(length)}
            </span>
          </div>
        </div>
        <div className="clips-side">
          <div className="clips-side-head">
            <strong>{clip.score > 0 ? `Score ${clip.score}` : 'Your part'}</strong>
            <button className="btn icon sm ghost" title="Close" onClick={onClose}>
              <Icon name="x" size={14} />
            </button>
          </div>
          {clip.why && <p className="small muted">{clip.why}</p>}
          <Field label="Name">
            <input className="input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Headline">
            <input className="input" value={hook} maxLength={120} placeholder="None" onChange={(e) => setHook(e.target.value)} />
          </Field>
          {!clip.parts && nudge('Starts', from, (v) => setFrom(Math.max(0, Math.min(v, to - 1))))}
          {!clip.parts && nudge('Ends', to, (v) => setTo(Math.min(job.seconds, Math.max(v, from + 1))))}
          <button className="btn" disabled={!changed || working} onClick={() => void remake()}>
            <Icon name="retry" size={13} /> Make it again with these
          </button>
          <span className="grow" />
          <button className="btn primary" onClick={onEdit}>
            <Icon name="edit" size={13} /> Open in the editor
          </button>
        </div>
      </div>
    </div>
  );
}
