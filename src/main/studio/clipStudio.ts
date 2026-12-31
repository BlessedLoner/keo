import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { projectDuration, SAFE_ZONE, type Asset, type Crop, type EditOp, type MediaClip, type Project, type TextStyle } from '../../shared/studio';
import { CAPTION_LOOKS, type CaptionLook } from '../../shared/studioCaptionLooks';
import { placeFor, planFraming, type FrameShot, type PartBox, type PeopleSample } from '../../shared/studioClipFrame';
import { ACTION_SECONDS, actionPicks, actionWindows, captionScale, CLIP_LENGTHS, CLIP_SHAPES, clipLink, findHits, clipPrompt, ClipOptions, clock, firstWords, joinRanges, livelyParts, livelySentences, loudness, loudPicks, missingRanges, NAMING_PROMPT, pageVideo, phraseIn, readCaptionFile, readJson, readPicks, rulePicks, settlePicks, snapRange, standoutHits, teaserIn, toSentences, transcriptParts, wantedClips, type ClipJob, type ClipWord, type FoundClip, type Hit, type MadeClip, type Pick, type Sentence } from '../../shared/studioClips';
import type { Beat, ScenePart } from '../../shared/studioFeelings';
import { glowingCaptions, joinScenes, lineColours, lookPrompt, MONO, offWords, partsOf, placeBeat, planScene, quietOn, readLook, SCENE_GRADE, sceneLines, scenePrompt, twoRows, zoomsOn, type ScenePlan } from '../../shared/studioMovieScenes';
import { outOfAllowance } from './hearing';
import { respell } from '../../shared/studioBrand';
import type { WordFix } from '../../shared/studioProofread';
import { bothStrips, type OldCaptions } from '../../shared/studioOldCaptions';
import type { CaptionCheck } from './burnedCaptions';
import { captionLines, dropLoops, pieces, spreadWords, voicedSpans, wavOf, type Span } from './captions';
import { SOUND_STRETCH, StudioError, type ExportPlace, type StudioService, type Transcriber } from './studioService';

/**
 * Clipping: a long video (a podcast, a talk, a stream) turned into short, edited clips. Keo listens
 * to it once and keeps the words, chooses the moments (or takes the user's), and makes each into its
 * own Studio project: framed on the person, pauses cut, captions, an opening line. Every step is saved
 * as it goes, so a stop, a closed app or a used-up allowance never loses what was done.
 */

export interface ClipStudioDeps {
  dir: string;
  studio: StudioService;
  log: { info: (event: string, data?: Record<string, unknown>) => void; warn: (event: string, data?: Record<string, unknown>) => void };
  /** The speech-to-text service (null: none set up). `rough`: following the talk is enough (a whole video, to find its moments). */
  transcriber: (need?: { rough?: boolean; seconds?: number; /** How far a first-time download is. */ say?: (message: string) => void }) => ({ destination: string } & Transcriber) | null;
  /** How much of a video this long to hear for its moments (Infinity: all of it). `oneThing`: the user looks for something special. */
  hearingBudget?: (seconds: number, oneThing: boolean) => number;
  /** Seconds of speech this PC hears per second, for "about … left" (null: not known). */
  hearingSpeed?: (rough: boolean) => number | null;
  /** Misheard names and words found by the user's AI model. */
  proofread?: (transcript: string, names: string[], signal: AbortSignal) => Promise<WordFix[]>;
  /** One plain question to the user's AI model. */
  ask: (system: string, user: string, maxTokens: number, signal: AbortSignal) => Promise<string>;
  /** Whether captions are burned into the video's picture (null: cannot tell). */
  /** A question about pictures of the video at these times, to the user's AI model (null: it may not or cannot look). */
  lookAt?: (projectId: string, assetId: string, times: number[], prompt: string, signal: AbortSignal) => Promise<string | null>;
  captionsInPicture?: (projectId: string, assetId: string, times: number[], signal: AbortSignal) => Promise<CaptionCheck | null>;
  changed?: (job: ClipJob) => void;
  /** Where videos from links are kept. */
  downloadsDir: () => string;
  fetch?: typeof fetch;
  now?: () => Date;
  retryDelayMs?: number;
}

interface Heard {
  /** The parts already listened to. */
  ranges: Array<{ from: number; to: number }>;
  words: ClipWord[];
  exact: boolean;
  speech: Span[];
  /** How loud each second is (-90: not heard). */
  loud: number[];
  /** The parts whose loudness is known (listened to, or only measured on this PC). */
  measured?: Array<{ from: number; to: number }>;
  /** The parts only heard well enough to follow (on this PC): heard again exactly before they become clips. */
  rough?: Array<{ from: number; to: number }>;
}

/** Work that stops for now and can carry on later (an allowance used up, no speech service). */
class ClipPause extends Error {}

const MAX_DOWNLOAD = 12e9;
const rid = (p: string) => `${p}_${crypto.randomBytes(8).toString('base64url').replace(/[-_]/g, 'x').slice(0, 10)}`;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r4 = (v: number) => Math.round(v * 10_000) / 10_000;
const messageOf = (e: unknown) => (e instanceof Error ? e.message.slice(0, 240) : String(e));
/** "about 12 min left", in steps that do not jump about. */
function left(seconds: number): string {
  if (!Number.isFinite(seconds)) return '';
  const m = Math.round(seconds / 60);
  return m < 1 ? 'less than a minute left' : m < 90 ? `about ${m} min left` : `about ${Math.round(m / 6) / 10} hours left`;
}
export class ClipStudio {
  private readonly running = new Map<string, { stop: AbortController; job: ClipJob }>();
  private readonly downloads = new Map<string, AbortController>();

  constructor(private readonly d: ClipStudioDeps) {
    for (const j of this.list()) {
      let changed = false;
      if (['listening', 'choosing', 'making'].includes(j.state)) {
        Object.assign(j, { state: 'paused', message: 'Keo was closed while it worked. Carry on from where it stopped.' });
        changed = true;
      }
      for (const c of j.clips)
        if (c.state === 'making' || c.exporting) {
          if (c.state === 'making') c.state = 'waiting';
          delete c.exporting;
          changed = true;
        }
      if (changed) this.save(j);
    }
  }

  private now(): string {
    return (this.d.now?.() ?? new Date()).toISOString();
  }
  private folder(): string {
    fs.mkdirSync(this.d.dir, { recursive: true });
    return this.d.dir;
  }
  private file(id: string, ext: 'json' | 'words' = 'json'): string {
    if (!/^cj_[A-Za-z0-9]{4,24}$/.test(id)) throw new StudioError('That is not a clipping job.');
    return path.join(this.folder(), ext === 'json' ? `${id}.json` : `${id}.words`);
  }
  private write(file: string, data: unknown): void {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
    fs.renameSync(`${file}.tmp`, file);
  }
  private save(j: ClipJob): ClipJob {
    j.updatedAt = this.now();
    this.write(this.file(j.id), j);
    this.d.changed?.(structuredClone(j));
    return j;
  }

  /** Every long video the user clipped, newest first. */
  list(): ClipJob[] {
    const out: ClipJob[] = [];
    for (const f of fs.readdirSync(this.folder())) {
      if (!/^cj_[A-Za-z0-9]+\.json$/.test(f)) continue;
      try {
        out.push(this.get(f.slice(0, -5)));
      } catch {
        /* a damaged file is left alone */
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(id: string): ClipJob {
    const f = this.file(id);
    if (!fs.existsSync(f)) throw new StudioError('That video is not in your clips any more.');
    const j = JSON.parse(fs.readFileSync(f, 'utf8')) as ClipJob;
    for (const c of j.clips)
      if (c.state === 'ready' && c.projectId && !this.running.has(id) && !this.d.studio.has(c.projectId)) {
        // Its project was deleted on its own: said, and one click makes it again.
        delete c.projectId;
        Object.assign(c, { state: 'failed', error: 'This clip was deleted in the editor.' });
      }
    return { ...j, options: ClipOptions.parse(j.options ?? {}) };
  }

  /** A clip's project was deleted by the user: the clip goes too. */
  projectGone(jobId: string, projectId: string): void {
    if (!fs.existsSync(this.file(jobId))) return;
    // As it is on disk: get() already lets go of projects that are gone.
    const j = this.running.get(jobId)?.job ?? (JSON.parse(fs.readFileSync(this.file(jobId), 'utf8')) as ClipJob);
    const c = j.clips.find((x) => x.projectId === projectId);
    if (!c || c.state === 'making') return;
    fs.rmSync(this.coverFile(jobId, c.id), { force: true });
    j.clips = j.clips.filter((x) => x !== c);
    this.save(j);
  }

  busy(): string | null {
    return [...this.running.keys()][0] ?? null;
  }

  private heardOf(id: string): Heard {
    try {
      return JSON.parse(fs.readFileSync(this.file(id, 'words'), 'utf8')) as Heard;
    } catch {
      return { ranges: [], words: [], exact: true, speech: [], loud: [] };
    }
  }
  private saveHeard(j: ClipJob, h: Heard): void {
    h.ranges = joinRanges(h.ranges);
    h.words.sort((a, b) => a.start - b.start);
    h.speech.sort((a, b) => a.start - b.start);
    this.write(this.file(j.id, 'words'), h);
    j.heard = Math.round(h.ranges.reduce((n, r) => n + (r.to - r.from), 0));
    j.words = h.words.length;
  }

  // ---------------------------------------------------------------- adding a video

  /** A long video from this PC, ready to clip (nothing is sent or made yet). */
  async add(file: string): Promise<ClipJob> {
    const full = path.resolve(file);
    const p = this.d.studio.createForClips({ name: path.basename(full).replace(/\.[^.]+$/, '') || 'Long video', width: 1920, height: 1080, clipSource: true });
    try {
      const r = await this.d.studio.importFiles(p.id, [full]);
      const a = r.added[0];
      if (!a || a.kind !== 'video') throw new StudioError(r.skipped[0] ? `Keo cannot use that file: ${r.skipped[0]}` : 'Choose a video (MP4 or MOV works best).');
      if (a.duration < 10) throw new StudioError('That video is shorter than 10 seconds: open it in Studio instead.');
      const at = this.now();
      const j: ClipJob = { id: rid('cj'), name: p.name, createdAt: at, updatedAt: at, sourceProject: p.id, assetId: a.id, file: full, seconds: a.duration, width: a.width, height: a.height, hasAudio: a.hasAudio, options: ClipOptions.parse({}), state: 'new', progress: 0, message: '', heard: 0, words: 0, clips: [] };
      this.d.log.info('clips.added', { seconds: Math.round(a.duration) });
      return this.save(j);
    } catch (e) {
      this.d.studio.delete(p.id);
      throw e;
    }
  }

  /** A long video from a link: a video file, or a Google Drive or Dropbox share anyone with the link may open. */
  async addLink(link: string, progress: (p: { name: string; bytes: number; total: number | null }) => void): Promise<ClipJob> {
    const what = clipLink(link);
    if (what.kind === 'bad') throw new StudioError('That is not a link Keo can use. Paste a link that starts with https://');
    if (what.kind === 'site') throw new StudioError(`${what.name} does not let apps download its videos. Any video file on this PC works, whoever made it.`);
    const stop = new AbortController();
    this.downloads.set('link', stop);
    try {
      return await this.add(await this.download(what.kind === 'archive' ? await this.archiveFile(what.id, stop.signal) : what.url, stop.signal, progress));
    } finally {
      this.downloads.delete('link');
    }
  }

  /** The best video file of an Internet Archive page: an MP4 that is not huge. */
  private async archiveFile(id: string, signal: AbortSignal): Promise<string> {
    let files: Array<{ name?: unknown; size?: unknown; format?: unknown; private?: unknown }> = [];
    try {
      const r = await (this.d.fetch ?? fetch)(`https://archive.org/metadata/${encodeURIComponent(id)}`, { signal });
      files = ((await r.json()) as { files?: typeof files }).files ?? [];
    } catch (e) {
      if (signal.aborted) throw new StudioError('Stopped.');
      throw new StudioError('Keo could not reach the Internet Archive. Check your internet connection.', { cause: e });
    }
    const videos = files.flatMap((f) => (typeof f.name === 'string' && /\.(mp4|m4v|mov)$/i.test(f.name) && String(f.private) !== 'true' ? [{ name: f.name, size: Number(f.size) || 0 }] : []));
    const fair = videos.filter((v) => v.size < 4e9);
    // The biggest that is still reasonable looks best.
    const best = (fair.length ? fair : videos).sort((a, b) => (fair.length ? b.size - a.size : a.size - b.size))[0];
    if (!best) throw new StudioError('There is no video Keo can use on that Internet Archive page.');
    return `https://archive.org/download/${encodeURIComponent(id)}/${best.name.split('/').map(encodeURIComponent).join('/')}`;
  }

  private async download(url: string, signal: AbortSignal, progress: (p: { name: string; bytes: number; total: number | null }) => void, title?: string): Promise<string> {
    const publicHost = (h: string) => {
      const host = h.toLowerCase().replace(/^\[|\]$/g, '');
      if (host === 'localhost' || /\.(local|internal|localhost)$/.test(host) || /^(127|10|0)\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host) || host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) throw new StudioError('Links to this PC or a private network cannot be used.');
    };
    publicHost(new URL(url).hostname);
    let r: Response;
    try {
      r = await (this.d.fetch ?? fetch)(url, { redirect: 'follow', signal });
    } catch (e) {
      if (signal.aborted) throw new StudioError('Stopped.');
      throw new StudioError('Keo could not reach that link. Check your internet connection.', { cause: e });
    }
    if (r.url) publicHost(new URL(r.url).hostname);
    if (!r.ok || !r.body) throw new StudioError(r.status === 404 ? 'There is nothing at that link any more.' : `The link answered ${r.status}: it may be private. Share it so anyone with the link can open it, then try again.`);
    const type = (r.headers.get('content-type') ?? '').toLowerCase();
    if (type.startsWith('text/html')) {
      const at = r.url || url;
      const where = clipLink(at);
      if (title === undefined && where.kind !== 'site') {
        const seen = pageVideo(await this.pageText(r), at);
        const other = seen ? clipLink(seen.url) : null;
        if (seen && other?.kind !== 'site') return await this.download(seen.url, signal, progress, seen.title);
      } else await r.body.cancel().catch(() => undefined);
      if (where.kind === 'site') throw new StudioError(`That link leads to ${where.name}, which does not let apps download its videos. Any video file on this PC works.`);
      if ([at, url].some((x) => /(^|\.)(google|googleusercontent|dropbox)\.com$/i.test(new URL(x).hostname))) throw new StudioError('That file is not open to you by link. In Google Drive or Dropbox, set the sharing to “Anyone with the link”, then paste it again.');
      throw new StudioError('Keo found no video file on that page (many sites stream their videos in a way that cannot be saved). Any video file on this PC works.');
    }
    const named = /filename\*=(?:UTF-8'')?["']?([^"';]+)/i.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? /filename="?([^";]+)/i.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? '';
    const plain = (s: string) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    };
    const own = path.basename(plain(named) || plain(new URL(r.url || url).pathname));
    const name = title ? `${title}${/\.[a-z0-9]{3,4}$/i.exec(own)?.[0] ?? ''}` : own;
    const ext = /\.(mp4|mov|m4v|webm|mkv)$/i.exec(name)?.[0]?.toLowerCase() ?? (/mp4/.test(type) ? '.mp4' : /quicktime/.test(type) ? '.mov' : /webm/.test(type) ? '.webm' : /matroska/.test(type) ? '.mkv' : '');
    if (!ext) {
      await r.body.cancel().catch(() => undefined);
      throw new StudioError('That link is not a video file. Use an MP4 or MOV.');
    }
    const total = Number(r.headers.get('content-length') ?? 0) || null;
    const dir = this.d.downloadsDir();
    fs.mkdirSync(dir, { recursive: true });
    if (total) {
      const free = fs.statfsSync(dir);
      if (total > MAX_DOWNLOAD) throw new StudioError(`That video is ${(total / 1e9).toFixed(1)} GB, more than Keo downloads (12 GB).`);
      if (total + 500e6 > free.bavail * free.bsize) throw new StudioError(`That video is ${(total / 1e9).toFixed(1)} GB and this PC does not have enough free space for it.`);
    }
    // eslint-disable-next-line no-control-regex
    const base = name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\u0000-\u001f\s]+/g, ' ').replace(/^\.+/, '').trim().slice(0, 80) || 'Long video';
    let file = path.join(dir, `${base}${ext}`);
    for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${base} (${n})${ext}`);
    const out = fs.createWriteStream(`${file}.part`);
    let failed: Error | null = null;
    out.on('error', (e) => (failed = e));
    let bytes = 0;
    let told = 0;
    try {
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (failed) throw failed;
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_DOWNLOAD) throw new StudioError('That video is bigger than 12 GB.');
        if (!out.write(value)) await new Promise<void>((res, rej) => { out.once('drain', res); out.once('error', rej); });
        if (bytes - told > 2e6) {
          told = bytes;
          progress({ name: base, bytes, total });
        }
      }
      await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
      if (total && bytes < total) throw new StudioError('The download stopped part way. Try again.');
      fs.renameSync(`${file}.part`, file);
      return file;
    } catch (e) {
      out.destroy();
      fs.rmSync(`${file}.part`, { force: true });
      if (signal.aborted) throw new StudioError('Stopped.');
      throw e;
    }
  }

  /** A web page's text, as far as its first 3 MB. */
  private async pageText(r: Response): Promise<string> {
    const reader = r.body!.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    while (size < 3e6) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      size += value.byteLength;
    }
    await reader.cancel().catch(() => undefined);
    return Buffer.concat(parts).toString('utf8');
  }

  stopDownload(): void {
    this.downloads.get('link')?.abort();
  }

  /** The user's own caption file for the video: nothing has to be listened to. */
  useCaptions(id: string, text: string): ClipJob {
    const j = this.idle(id);
    const words = readCaptionFile(text).filter((w) => w.start < j.seconds);
    if (words.length < 5) throw new StudioError('Keo found no captions in that file. Use an .srt or .vtt file.');
    const h: Heard = { ranges: [{ from: 0, to: j.seconds }], words, exact: false, speech: [], loud: [] };
    this.saveHeard(j, h);
    j.ownCaptions = true;
    return this.save(j);
  }

  private idle(id: string): ClipJob {
    if (this.running.has(id)) throw new StudioError('Keo is still working on this video. Stop it first.');
    return this.get(id);
  }

  delete(id: string): void {
    const j = this.get(id);
    this.stop(id);
    for (const c of j.clips) if (c.projectId) this.d.studio.delete(c.projectId);
    this.d.studio.delete(j.sourceProject);
    for (const c of j.clips) fs.rmSync(this.coverFile(j.id, c.id), { force: true });
    fs.rmSync(this.file(id, 'words'), { force: true });
    fs.rmSync(this.file(id), { force: true });
  }

  stop(id: string): void {
    this.running.get(id)?.stop.abort();
  }

  // ---------------------------------------------------------------- the whole run

  /**
   * Listens (what is not heard yet), chooses and makes the clips. Returns at once: progress comes as
   * job changes. Clips made before stay; new ones are other moments.
   */
  run(id: string, options: ClipOptions): ClipJob {
    const j = this.idle(id);
    const other = this.busy();
    if (other) throw new StudioError('Keo is clipping another video. Wait for it, or stop it first.');
    const o = ClipOptions.parse(options);
    if (!fs.existsSync(j.file)) throw new StudioError(`The video is not where it was (${path.basename(j.file)}). Put it back, or add it again.`);
    if (o.mode === 'describe' && !o.describe) throw new StudioError('Say what Keo should look for.');
    if (o.mode === 'ranges' && !o.ranges?.some((r) => r.to - r.from >= 1)) throw new StudioError('Add at least one part, with a start and an end.');
    if (o.within && o.within.to - o.within.from < 5) throw new StudioError('That part of the video is too short to look in.');
    // Clips waiting from an interrupted run are part of what the user asked for then.
    j.options = o;
    j.message = '';
    return this.start(j, (signal) => this.work(j, signal));
  }

  /** Carries on where a paused run stopped. */
  resume(id: string): ClipJob {
    const j = this.idle(id);
    if (this.busy()) throw new StudioError('Keo is clipping another video. Wait for it, or stop it first.');
    if (!j.clips.some((c) => c.state === 'waiting')) return this.run(id, j.options);
    return this.start(j, (signal) => this.make(j, signal));
  }

  /** The clips of the parts heard so far (a run that paused while listening). */
  useHeard(id: string): ClipJob {
    const j = this.idle(id);
    if (this.busy()) throw new StudioError('Keo is clipping another video. Wait for it, or stop it first.');
    if (!j.words) throw new StudioError('Keo has not heard any of it yet.');
    return this.start(j, async (signal) => {
      await this.choose(j, signal);
      await this.make(j, signal);
    });
  }

  private start(j: ClipJob, f: (signal: AbortSignal) => Promise<void>): ClipJob {
    const stop = new AbortController();
    this.running.set(j.id, { stop, job: j });
    j.state = 'choosing';
    j.progress = 0;
    this.save(j);
    void f(stop.signal)
      .catch((e: unknown) => {
        for (const c of j.clips) if (c.state === 'making') c.state = 'waiting';
        if (stop.signal.aborted) Object.assign(j, { state: 'paused', message: 'Stopped. What Keo did so far is kept.' });
        else if (e instanceof ClipPause) Object.assign(j, { state: 'paused', message: e.message });
        else {
          Object.assign(j, { state: 'failed', message: messageOf(e) });
          this.d.log.warn('clips.failed', { reason: messageOf(e) });
        }
      })
      .finally(() => {
        this.running.delete(j.id);
        // Deleted while it ran: it stays deleted.
        if (fs.existsSync(this.file(j.id))) this.save(j);
      });
    return structuredClone(j);
  }

  private step(j: ClipJob, state: ClipJob['state'], progress: number, message: string): void {
    Object.assign(j, { state, progress: Math.max(0, Math.min(1, progress)), message });
    this.save(j);
  }

  private async work(j: ClipJob, signal: AbortSignal): Promise<void> {
    // Action is found by sound and movement on this PC: only the chosen parts are listened to, for their captions.
    if (j.hasAudio && j.options.mode !== 'action') {
      this.setQuick(j);
      const some = await this.quickParts(j, signal);
      try {
        await this.listen(j, signal, some ?? this.wanted(j));
      } catch (e) {
        // A quick look is made of what could be heard today.
        if (!some || !(e instanceof ClipPause) || !this.heardOf(j.id).words.length) throw e;
      }
    }
    await this.choose(j, signal);
    await this.make(j, signal);
  }

  // ---------------------------------------------------------------- listening

  /** The parts of the video this run needs the words of. */
  private wanted(j: ClipJob): Array<{ from: number; to: number }> {
    const o = j.options;
    if (o.mode === 'ranges') return joinRanges((o.ranges ?? []).map((r) => ({ from: Math.max(0, Math.min(r.from, r.to) - 5), to: Math.min(j.seconds, Math.max(r.from, r.to) + 5) })));
    if (o.within) return [{ from: Math.max(0, o.within.from), to: Math.min(j.seconds, o.within.to) }];
    return [{ from: 0, to: j.seconds }];
  }

  /** Too long to hear all of it in good time: only its liveliest parts are. */
  private setQuick(j: ClipJob): void {
    const o = j.options;
    if (o.quick || !['best', 'describe', 'scenes'].includes(o.mode) || j.ownCaptions) return;
    const missing = this.toHear(j.id, o);
    const budget = this.d.hearingBudget?.(missing, o.mode === 'describe') ?? Infinity;
    if (missing > budget * 1.15 && budget >= 60) o.quick = Math.min(4 * 3600, Math.round(budget));
  }

  /** A quick look: the liveliest parts not heard yet, found on this PC. Null: all of it is listened to. */
  private async quickParts(j: ClipJob, signal: AbortSignal): Promise<Array<{ from: number; to: number }> | null> {
    const o = j.options;
    const all = this.wanted(j);
    if (!o.quick || o.mode === 'ranges' || j.ownCaptions) return null;
    const missing = missingRanges(all, this.heardOf(j.id).ranges).reduce((n, r) => n + (r.to - r.from), 0);
    if (missing <= o.quick) return null;
    await this.measureAll(j, all, signal, (done, total) => this.step(j, 'listening', (0.3 * done) / total, `Finding the liveliest parts: ${clock(done)} of ${clock(total)}`));
    const h = this.heardOf(j.id);
    const parts = livelyParts(h.loud, { budget: o.quick, seconds: j.seconds, inside: all[0]!, heard: h.ranges });
    return parts.length ? parts : null;
  }

  /** How loud every second of these parts is (all on this PC; what is known already is not read again). */
  private async measureAll(j: ClipJob, parts: Array<{ from: number; to: number }>, signal: AbortSignal, say: (done: number, total: number) => void): Promise<void> {
    const h = this.heardOf(j.id);
    const todo = missingRanges(parts, h.measured ?? (h.loud.length ? h.ranges : []));
    const total = todo.reduce((n, r) => n + (r.to - r.from), 0);
    let done = 0;
    for (const r of todo)
      for (let from = r.from; from < r.to - 0.05; from += SOUND_STRETCH) {
        const to = Math.min(r.to, from + SOUND_STRETCH);
        say(done, total);
        const sound = await this.d.studio.assetSound(j.sourceProject, j.assetId, { from, to });
        if (signal.aborted) throw new StudioError('Stopped.');
        if (sound) this.measure(h, sound, from, to);
        else h.measured = joinRanges([...(h.measured ?? []), { from, to }]);
        done += to - from;
        this.saveHeard(j, h);
      }
  }

  /** Seconds of the video that still have to be listened to for these options. */
  toHear(id: string, options: ClipOptions): number {
    const j = this.get(id);
    if (!j.hasAudio) return 0;
    if (options.mode === 'action') {
      if (options.captions === 'none') return 0;
      const each = options.length === 'auto' ? ACTION_SECONDS : CLIP_LENGTHS[options.length].ideal;
      return Math.round(Math.min(options.within ? options.within.to - options.within.from : j.seconds, wantedClips(options, j.seconds) * each));
    }
    return Math.round(missingRanges(this.wanted({ ...j, options }), this.heardOf(id).ranges).reduce((n, r) => n + (r.to - r.from), 0));
  }

  private async listen(j: ClipJob, signal: AbortSignal, parts = this.wanted(j)): Promise<void> {
    const h = this.heardOf(j.id);
    const todo = missingRanges(parts, h.ranges);
    const total = todo.reduce((n, r) => n + (r.to - r.from), 0);
    if (total < 1) return;
    // Finding moments in a long talk needs only the drift of it; the user's own parts are heard exactly at once.
    const t = this.d.transcriber({ rough: ['best', 'describe', 'scenes'].includes(j.options.mode), seconds: total, say: (m) => this.step(j, 'listening', 0, m) });
    if (!t) {
      // The user's own parts can be cut without words (no captions then).
      if (j.options.mode === 'ranges') return;
      throw new ClipPause('Sign in to your free Keo account, and Keo can listen to this video.');
    }
    let done = 0;
    const begun = Date.now();
    const say = () => {
      const pace = done > 60 ? (Date.now() - begun) / 1000 / done : 1 / (this.d.hearingSpeed?.(!!t.rough) ?? Infinity);
      this.step(j, 'listening', done / total, `Listening: ${clock(done)} of ${clock(total)}${t.local && pace > 0 ? `, ${left((total - done) * pace)}` : ''}`);
    };
    say();
    for (const r of todo)
      for (let from = r.from; from < r.to - 0.05; from += SOUND_STRETCH) {
        const to = Math.min(r.to, from + SOUND_STRETCH);
        const sound = await this.d.studio.assetSound(j.sourceProject, j.assetId, { from, to });
        if (signal.aborted) throw new StudioError('Stopped.');
        if (!sound) {
          h.ranges.push({ from, to });
          done += to - from;
          continue;
        }
        this.measure(h, sound, from, to);
        const spans = voicedSpans(sound.samples, sound.rate);
        const groups = pieces(spans, t.local ? 40 : t.words ? 600 : t.timed ? 120 : 14);
        if (!t.words && !t.timed) h.exact = false;
        // Each piece covers the time up to the next one, so quiet parts count as heard too.
        const covers = groups.map((g, i) => ({ from: i ? from + groups[i - 1]!.at(-1)!.end : from, to: i === groups.length - 1 ? to : from + g.at(-1)!.end }));
        if (!groups.length) {
          h.ranges.push({ from, to });
          done += to - from;
        }
        let next = 0;
        let broken: unknown = null;
        const worker = async () => {
          while (next < groups.length && !broken && !signal.aborted) {
            const i = next++;
            const g = groups[i]!;
            try {
              const got = await this.hear(t, sound, g, signal);
              if (!got.exact) h.exact = false;
              h.words.push(...got.words.map((w) => ({ text: w.text, start: r3(from + w.start), end: r3(from + w.end) })));
              h.speech.push(...g.map((s) => ({ start: r3(from + s.start), end: r3(from + s.end) })));
              h.ranges.push(covers[i]!);
              if (t.rough && !got.exact) h.rough = joinRanges([...(h.rough ?? []), covers[i]!]);
              done += covers[i]!.to - covers[i]!.from;
              this.saveHeard(j, h);
              say();
            } catch (e) {
              broken ??= e;
            }
          }
        };
        await Promise.all(Array.from({ length: t.words || t.local ? 1 : 3 }, worker));
        this.saveHeard(j, h);
        if (signal.aborted) throw new StudioError('Stopped.');
        if (broken) {
          const left = clock(Math.max(0, total - done));
          throw new ClipPause(`${messageOf(broken)}${/[.!?]$/.test(messageOf(broken)) ? '' : '.'} ${left} of the video is still to be heard; what Keo heard is kept.`);
        }
      }
    this.saveHeard(j, h);
    this.d.log.info('clips.heard', { seconds: Math.round(total), words: h.words.length, destination: t.destination });
  }

  /** Keeps how loud each second of a stretch is. */
  private measure(h: Heard, sound: { rate: number; samples: Int16Array }, from: number, to: number): void {
    h.measured = joinRanges([...(h.measured ?? (h.loud.length ? h.ranges : [])), { from, to }]);
    loudness(sound.samples, sound.rate).forEach((v, i) => {
      const at = Math.floor(from) + i;
      while (h.loud.length < at) h.loud.push(-90);
      h.loud[at] = v;
    });
  }

  /** The most intense moments: how loud it gets, and how fast the picture changes. All of it on this PC. */
  private async action(j: ClipJob, count: number, signal: AbortSignal): Promise<FoundClip[]> {
    const o = j.options;
    if (!j.hasAudio) throw new StudioError('This video has no sound, and Keo finds action by its sound first. Choose the parts yourself with their start and end.');
    const inside = o.within ?? { from: 0, to: j.seconds };
    await this.measureAll(j, [{ from: inside.from, to: Math.min(j.seconds, inside.to) }], signal, (done, total) => this.step(j, 'choosing', (0.6 * done) / total, `Looking for action in the sound: ${clock(done)} of ${clock(total)}`));
    const h = this.heardOf(j.id);
    const windows = actionWindows(h.loud, { length: o.length, count: Math.min(24, count * 2 + 2), seconds: j.seconds, ...(o.within ? { inside: o.within } : {}) });
    if (!windows.length) throw new StudioError('Keo found no part of this video that stands out. Choose the parts yourself with their start and end.');
    const looked: Array<{ from: number; to: number; sound: number; picture: number }> = [];
    for (const [i, w] of windows.entries()) {
      this.step(j, 'choosing', 0.6 + (0.4 * i) / windows.length, `Watching the strongest parts: ${i + 1} of ${windows.length}`);
      const picture = await this.d.studio.pictureChange(j.sourceProject, j.assetId, w.from, w.to).catch((e: unknown) => {
        this.d.log.warn('clips.watch_failed', { reason: messageOf(e) });
        return 0;
      });
      if (signal.aborted) throw new StudioError('Stopped.');
      looked.push({ ...w, picture });
    }
    return actionPicks(looked, count);
  }

  /** What is said in action clips (for captions and names). Not being able to listen leaves them without. */
  private async saidIn(j: ClipJob, found: FoundClip[], signal: AbortSignal): Promise<{ found: FoundClip[]; note: string }> {
    let note = '';
    if (j.options.captions !== 'none')
      try {
        await this.listen(j, signal, joinRanges(found.map((f) => ({ from: f.from, to: f.to }))));
      } catch (e) {
        if (signal.aborted) throw e;
        note = `No captions for some of these: ${messageOf(e)}`;
      }
    const sentences = toSentences(this.heardOf(j.id).words);
    const names = await this.named(found, sentences, signal);
    return { note, found: found.map((f, i) => ({ ...f, title: names[i]!.title.startsWith('Part at') ? f.title : names[i]!.title, hook: names[i]!.hook })) };
  }

  /** One piece of speech as words (seconds into the stretch), tried up to three times. */
  private async hear(t: Transcriber, sound: { rate: number; samples: Int16Array }, g: Span[], signal: AbortSignal): Promise<{ words: ClipWord[]; exact: boolean }> {
    const from = g[0]!.start;
    const wav = wavOf(sound.samples, sound.rate, from, g.at(-1)!.end);
    const voiced = g.reduce((n, s) => n + (s.end - s.start), 0);
    const timed = (list: Array<{ text: string; start: number; end: number }>) =>
      dropLoops(list.filter((w) => w.text.trim()), (w) => w.text, voiced).map((w) => ({ text: w.text.trim().slice(0, 80), start: from + w.start, end: from + Math.max(w.start, w.end) }));
    const spread = (text: string) => {
      const said = dropLoops(text.trim().split(/\s+/).filter(Boolean), (x) => x, voiced).join(' ');
      return said ? spreadWords(said, g).map((w) => ({ ...w, text: w.text.slice(0, 80) })) : [];
    };
    for (let attempt = 1; ; attempt++) {
      try {
        if (t.words) return { words: timed(await t.words(wav, signal)), exact: true };
        if (t.timed) {
          const got = await t.timed(wav, signal);
          return got.words?.length ? { words: timed(got.words), exact: got.exact !== false } : { words: spread(got.text), exact: !got.text.trim() };
        }
        return { words: spread((await t.text?.(wav, signal)) ?? ''), exact: false };
      } catch (e) {
        if (signal.aborted || outOfAllowance(e) || attempt >= 3) throw e;
        await new Promise((r) => setTimeout(r, this.d.retryDelayMs ?? 1500 * attempt * attempt));
      }
    }
  }

  // ---------------------------------------------------------------- choosing

  private async choose(j: ClipJob, signal: AbortSignal): Promise<void> {
    const o = j.options;
    const h = this.heardOf(j.id);
    const sentences = toSentences(h.words);
    this.step(j, 'choosing', 0, o.mode === 'ranges' ? 'Reading your parts' : o.mode === 'action' ? 'Looking for action' : o.mode === 'scenes' ? 'Looking for the strongest scenes' : 'Looking for the best moments');
    let found: FoundClip[];
    let note = '';
    if (o.mode === 'ranges') {
      j.chosenBy = 'you';
      found = await this.named((o.ranges ?? []).filter((r) => Math.abs(r.to - r.from) >= 1).map((r) => snapRange(r, sentences, j.seconds)), sentences, signal);
    } else if (o.mode === 'scenes') {
      const have = o.joined ? [] : j.clips.filter((c) => c.state !== 'failed' && !c.parts);
      const want = o.count !== 'auto' ? o.count : o.joined ? 6 : Math.max(3, Math.min(10, wantedClips(o, j.seconds)));
      const chosen = await this.scenes(j, want, have, signal);
      note = chosen.note;
      found = chosen.found;
      found = found.filter((f) => !have.some((c) => Math.min(c.to, f.to) - Math.max(c.from, f.from) > 0.4 * Math.min(c.to - c.from, f.to - f.from))).slice(0, want);
      if (!found.length) throw new StudioError('Those scenes are already among your clips. Ask for other kinds, or another length.');
      await this.lookAtScenes(j, found, signal);
      for (const f of found) if (f.title.startsWith('(no talking')) f.title = `Scene at ${clock(f.from)}`;
      if (o.joined) found = [joinScenes(found, 175)!];
      j.chosenBy = chosen.by;
    } else {
      const inside = o.within ? { from: o.within.from, to: o.within.to } : undefined;
      // A quick look hears separate parts, each worth about a clip.
      const blocks = joinRanges(h.ranges);
      const want = o.quick && o.count === 'auto' ? Math.max(2, Math.min(15, Math.round(o.quick / 100))) : wantedClips(o, j.heard && !o.within ? Math.min(j.seconds, j.heard) : j.seconds);
      // Room for moments that overlap clips the user already has.
      const have = j.clips.filter((c) => c.state !== 'failed');
      const settle = (picks: Pick[]) => settlePicks(picks, sentences, { length: o.length, count: want + have.length, seconds: j.seconds, heard: blocks, ...(inside ? { inside } : {}) });
      const heard = Math.max(1, inside ? blocks.reduce((n, r) => n + Math.max(0, Math.min(r.to, inside.to) - Math.max(r.from, inside.from)), 0) : j.heard);
      const inPart = inside ? h.words.filter((w) => w.start >= inside.from && w.end <= inside.to).length : h.words.length;
      if (o.mode === 'action') {
        found = await this.action(j, want + have.length, signal);
        j.chosenBy = 'sound';
      } else if (inPart / heard < 0.2) {
        if (o.mode === 'describe') throw new StudioError('There is hardly any talking in this video, so Keo has nothing to search. Choose the part yourself with its start and end.');
        found = loudPicks(h.loud, { length: o.length, count: want + have.length, seconds: j.seconds, ...(inside ? { inside } : {}) });
        j.chosenBy = 'sound';
        if (!found.length) throw new StudioError('There is hardly any talking or sound to go by in this video. Choose the parts yourself with their start and end.');
      } else {
        const lively = livelySentences(sentences, h.loud);
        const usable = inside ? sentences.map((s, i) => (s.start >= inside.from - 0.05 && s.end <= inside.to + 0.05 ? i : -1)).filter((i) => i >= 0) : null;
        const parts = transcriptParts(sentences, { lively }).filter((p) => !usable || usable.some((i) => i >= p.first && i <= p.last));
        const { picks, failure } = await this.askAll(j, sentences, parts, want, have, 'Looking for the best moments', signal);
        found = settle(picks);
        j.chosenBy = 'ai';
        if (failure) {
          this.d.log.warn('clips.choose_failed', { reason: messageOf(failure), found: found.length });
          if (o.mode === 'describe' && !found.length) throw new ClipPause(`Keo could not search the talk: ${messageOf(failure)}`);
          if (!found.length) {
            found = settle(rulePicks(sentences, o.length, lively, want));
            j.chosenBy = 'rules';
            note = `The AI could not choose (${messageOf(failure)}), so these were picked by simple signs. Run it again later for better ones.`;
          } else note = 'One part of the video could not be read by the AI. Run it again to look there too.';
        }
        if (!found.length) throw new StudioError(o.mode === 'describe' ? `Keo found nothing in this video that matches “${o.describe}”. Try other words, or choose the part with its start and end.` : 'Keo found no moment that stands on its own. Try another length, or choose the parts yourself.');
      }
      // Other moments than the clips the user already has.
      found = found.filter((f) => !have.some((c) => Math.min(c.to, f.to) - Math.max(c.from, f.from) > 0.4 * Math.min(c.to - c.from, f.to - f.from))).slice(0, want);
      if (!found.length) throw new StudioError('Those moments are already among your clips. Ask for something else, or another length.');
      if (o.mode === 'action') ({ found, note } = await this.saidIn(j, found, signal));
    }
    j.clips.push(...found.map((f): MadeClip => ({ ...f, id: rid('cp'), state: 'waiting' })));
    j.message = note;
    this.save(j);
    this.d.log.info('clips.chosen', { clips: found.length, by: j.chosenBy, mode: o.mode });
  }

  /** Every part of the talk put to the AI (two at a time). What it could not read is said, and the rest is kept. */
  private async askAll(j: ClipJob, lines: Sentence[], parts: Array<{ first: number; last: number; text: string }>, want: number, have: MadeClip[], say: string, signal: AbortSignal): Promise<{ picks: Pick[]; failure: unknown }> {
    const each = parts.length === 1 ? want + Math.min(4, have.length + 2) : Math.min(12, Math.ceil((want * 1.6) / parts.length) + 1);
    // Clips the user already has: the model is told, so it looks elsewhere.
    const taken = (part: { first: number; last: number }) =>
      have.flatMap((c) => {
        const inside = lines.map((s, i) => (s.start >= c.from - 0.3 && s.end <= c.to + 0.3 ? i : -1)).filter((i) => i >= part.first && i <= part.last);
        return inside.length ? [`${inside[0]}–${inside.at(-1)}`] : [];
      });
    const picks: Pick[] = [];
    let failure: unknown = null;
    let read = 0;
    let next = 0;
    const worker = async () => {
      while (next < parts.length && !failure && !signal.aborted) {
        const part = parts[next++]!;
        try {
          picks.push(...(await this.askPart(j.options, each, j.name, part, taken(part), signal)));
        } catch (e) {
          failure ??= e;
        }
        read++;
        this.step(j, 'choosing', read / parts.length, parts.length > 1 ? `${say}: part ${Math.min(read + 1, parts.length)} of ${parts.length}` : say);
      }
    };
    await Promise.all([worker(), worker()]);
    if (signal.aborted) throw new StudioError('Stopped.');
    return { picks, failure };
  }

  /**
   * Whole scenes of a film by what they make you feel: from what is said and what happens in between
   * (the AI), and from sound and movement (this PC). Then each chosen scene is looked at in a few
   * pictures, for what words cannot say.
   */
  private async scenes(j: ClipJob, want: number, have: MadeClip[], signal: AbortSignal): Promise<{ found: FoundClip[]; note: string; by: 'ai' | 'rules' | 'sound' }> {
    const o = j.options;
    const inside = o.within ? { from: o.within.from, to: Math.min(j.seconds, o.within.to) } : undefined;
    if (j.hasAudio) await this.measureAll(j, [inside ?? { from: 0, to: j.seconds }], signal, (done, total) => this.step(j, 'choosing', (0.2 * done) / total, `Listening for action: ${clock(done)} of ${clock(total)}`));
    const h = this.heardOf(j.id);
    const talk = toSentences(h.words);
    const heard = joinRanges(h.ranges);
    const lines = sceneLines(talk, h.loud, { seconds: j.seconds, ...(o.quick && heard.length ? { heard } : {}) });
    const kinds = o.feelings.length ? o.feelings : null;
    const length = o.length === 'auto' && o.joined ? ('short' as const) : o.length;
    let note = '';
    let found: FoundClip[] = [];
    let by: 'ai' | 'rules' | 'sound' = 'sound';
    if (talk.length >= 3) {
      const parts = transcriptParts(lines, { lively: livelySentences(lines, h.loud) }).filter((p) => !inside || lines.some((s, i) => i >= p.first && i <= p.last && s.start >= inside.from && s.end <= inside.to));
      const asked = await this.askAll(j, lines, parts, want, have, 'Looking for the strongest scenes', signal);
      const failure = asked.failure;
      by = 'ai';
      if (failure) this.d.log.warn('clips.choose_failed', { reason: messageOf(failure), found: asked.picks.length });
      const settle = (picks: Pick[]) => settlePicks(picks, lines, { length, count: want + have.length, seconds: j.seconds, ...(o.quick ? { heard } : {}), ...(inside ? { inside } : {}) });
      found = settle(asked.picks.map((p) => ({ ...p, feeling: p.feeling ?? kinds?.[0] ?? 'tense' }))).filter((f) => !kinds || kinds.includes(f.feeling!) || f.beats?.some((b) => kinds.includes(b.kind)));
      if (failure && found.length) note = 'One part of the film could not be read by the AI. Run it again to look there too.';
      if (failure && !found.length) {
        if (o.describe) throw new ClipPause(`Keo could not search the film: ${messageOf(failure)}`);
        found = settle(rulePicks(talk, length, livelySentences(talk, h.loud), want).flatMap((p) => {
          const line = (s: Sentence | undefined) => lines.findIndex((x) => x === s);
          return [{ ...p, first: line(talk[p.first]), last: line(talk[p.last]), feeling: 'tense' as const }];
        }));
        note = `The AI could not choose (${messageOf(failure)}), so these were picked by simple signs. Run it again later for better ones.`;
        by = 'rules';
      }
    }
    // Fights and chases have few words: found by ear and eye, next to what the AI chose.
    if (j.hasAudio && !o.describe && (!kinds || kinds.includes('action'))) {
      const most = kinds?.length === 1 ? want + have.length : Math.max(1, Math.round(want / 3), want - found.length);
      const seen = await this.action(j, most, signal).catch((e: unknown) => {
        if (signal.aborted) throw e;
        return [] as FoundClip[];
      });
      const clear = (f: FoundClip) => !found.some((x) => Math.min(x.to, f.to) - Math.max(x.from, f.from) > 0.25 * (f.to - f.from));
      const more = seen.map(({ action: _a, ...f }): FoundClip => ({ ...f, ...offWords(f, talk, inside?.to ?? j.seconds), scene: true, feeling: 'action', beats: [] })).filter((f) => f.to - f.from >= 6 && clear(f));
      // Their places are kept, however strong the talking scenes are.
      const talking = found.filter((f) => f.feeling !== 'action').slice(0, Math.max(1, want + have.length - Math.min(more.length, most)));
      found = [...(more.length ? talking : found), ...found.filter((f) => more.length && f.feeling === 'action'), ...more];
    }
    if (!found.length) throw new StudioError(o.describe ? `Keo found no scene in this film that fits “${o.describe}”. Try other words, or give the start and end yourself.` : 'Keo found no scene of that kind. Try other kinds, or give the start and end yourself.');
    return { found: found.sort((a, b) => b.score - a.score), note, by };
  }

  /** Chosen scenes looked at in eight small pictures each. Not being able to look changes nothing. */
  private async lookAtScenes(j: ClipJob, found: FoundClip[], signal: AbortSignal): Promise<void> {
    if (!this.d.lookAt) return;
    const words = this.heardOf(j.id).words;
    let failed = 0;
    for (const [i, f] of found.slice(0, 15).entries()) {
      if (failed >= 2) return;
      this.step(j, 'choosing', i / found.length, `Watching scene ${i + 1} of ${found.length}`);
      const times = Array.from({ length: 8 }, (_, k) => r3(f.from + ((f.to - f.from) * (k + 0.5)) / 8));
      try {
        const answer = await this.d.lookAt(j.sourceProject, j.assetId, times, lookPrompt({ times, from: f.from, talk: words.filter((w) => w.end > f.from && w.start < f.to).map((w) => w.text).join(' ') }), signal);
        if (answer === null) return;
        const seen = readLook(answer, times);
        if (!seen) continue;
        // What is said names a scene better than what is seen, when there is talk.
        const nameless = f.title.startsWith('Action at') || f.title.startsWith('(no talking');
        if (nameless && seen.title) f.title = seen.title;
        if (!f.hook && seen.pov) f.hook = seen.pov;
        if (nameless && seen.feeling) f.feeling = seen.feeling;
        f.beats = [...(f.beats ?? []), ...seen.beats.filter((b) => !(f.beats ?? []).some((x) => x.kind === b.kind && x.to > b.from && x.from < b.to))].sort((a, b) => a.from - b.from);
      } catch (e) {
        if (signal.aborted) throw e;
        failed++;
        this.d.log.warn('clips.look_failed', { reason: messageOf(e) });
      }
    }
    if (signal.aborted) throw new StudioError('Stopped.');
  }

  private async askPart(o: ClipOptions, want: number, videoName: string, part: { first: number; last: number; text: string }, taken: string[], signal: AbortSignal): Promise<Pick[]> {
    const system = o.mode === 'scenes' ? scenePrompt({ options: o, want, videoName, joined: o.joined }) : clipPrompt({ options: o, want, videoName });
    for (let attempt = 1; ; attempt++) {
      let answer: string;
      try {
        answer = await this.d.ask(system, `${taken.length ? `Already made into clips, choose other moments than sentences: ${taken.join(', ')}.\n\n` : ''}Transcript:\n${part.text}`, 6000, signal);
      } catch (e) {
        if (signal.aborted || outOfAllowance(e) || attempt >= 3) throw e;
        await new Promise((r) => setTimeout(r, this.d.retryDelayMs ?? 1500 * attempt));
        continue;
      }
      const picks = readPicks(answer, part);
      if (picks) return picks;
      if (attempt >= 2) throw new Error('the AI’s answer could not be read');
    }
  }

  /** Titles and opening lines for the parts the user marked (their first words when the AI cannot say). */
  private async named(ranges: Array<{ from: number; to: number }>, sentences: Sentence[], signal: AbortSignal): Promise<FoundClip[]> {
    const said = ranges.map((r) => sentences.filter((s) => s.end > r.from + 0.2 && s.start < r.to - 0.2).map((s) => s.text).join(' '));
    const names = new Map<number, { title: string; hook: string; openWith: string }>();
    if (said.some((s) => s.length > 20))
      try {
        const answer = await this.d.ask(NAMING_PROMPT, said.map((s, i) => `Clip ${i + 1}: ${s ? s.slice(0, Math.floor(24_000 / said.length)) : '(nobody speaks)'}`).join('\n\n'), 2500, signal);
        for (const raw of readJson(answer)?.clips ?? []) {
          const c = raw as { n?: unknown; title?: unknown; hook?: unknown; open_with?: unknown };
          const n = Math.round(Number(c?.n)) - 1;
          if (ranges[n]) names.set(n, { title: typeof c.title === 'string' ? c.title.trim().slice(0, 80) : '', hook: typeof c.hook === 'string' ? c.hook.trim().slice(0, 80) : '', openWith: typeof c.open_with === 'string' ? c.open_with.trim().slice(0, 160) : '' });
        }
      } catch (e) {
        if (signal.aborted) throw e;
        this.d.log.warn('clips.naming_failed', { reason: messageOf(e) });
      }
    return ranges.map((r, i) => ({ ...r, title: names.get(i)?.title || (said[i] ? firstWords(said[i]!, 8) : `Part at ${clock(r.from)}`), hook: names.get(i)?.hook ?? '', why: 'The part you chose.', score: 0, ...(names.get(i)?.openWith ? { openWith: names.get(i)!.openWith } : {}) }));
  }

  // ---------------------------------------------------------------- making

  private async make(j: ClipJob, signal: AbortSignal): Promise<void> {
    const todo = j.clips.filter((c) => c.state === 'waiting');
    let note = j.message;
    if (todo.length) note = [note, await this.hearExactly(j, todo, signal)].filter(Boolean).join(' ');
    if (todo.length && j.burned === undefined) await this.lookForCaptions(j, todo, signal);
    for (const [i, c] of todo.entries()) {
      if (signal.aborted) throw new StudioError('Stopped.');
      c.state = 'making';
      this.step(j, 'making', i / todo.length, `Making clip ${i + 1} of ${todo.length}`);
      await this.makeOne(j, c, signal);
    }
    const failed = todo.filter((c) => c.state === 'failed');
    if (todo.length && failed.length === todo.length) throw new StudioError(`Keo could not make the clips: ${failed[0]!.error ?? 'unknown problem'}`);
    this.step(j, 'ready', 1, /^(Making|Looking|Reading|Getting|Listening)/.test(note) ? '' : note);
    this.d.log.info('clips.made', { clips: todo.length - failed.length, failed: failed.length });
  }

  /**
   * The chosen clips heard again, word for word, when the whole video was only heard well enough to
   * find them (on this PC): exact times for the captions, starts and ends on real sentences, names put
   * right. What cannot be heard again keeps the first words, and the note says so.
   */
  private async hearExactly(j: ClipJob, clips: MadeClip[], signal: AbortSignal): Promise<string> {
    const h = this.heardOf(j.id);
    const roughIn = (r: { from: number; to: number }) => (h.rough ?? []).map((x) => ({ from: Math.max(x.from, r.from), to: Math.min(x.to, r.to) })).filter((x) => x.to - x.from > 0.25);
    const spans = (c: MadeClip) => (c.parts?.length ? c.parts : [c]);
    const around = (r: { from: number; to: number }) => ({ from: Math.max(0, r.from - 5), to: Math.min(j.seconds, r.to + 5) });
    const todo = clips.filter((c) => spans(c).some((r) => roughIn(r).length));
    if (!todo.length) return '';
    const parts = joinRanges(todo.flatMap((c) => spans(c).flatMap((r) => roughIn(around(r)))));
    const total = parts.reduce((n, r) => n + (r.to - r.from), 0);
    const t = this.d.transcriber({ seconds: total, say: (m) => this.step(j, 'listening', 0, m) });
    if (!t) return 'The captions may be slightly out of time with the voice.';
    // Names that are only the first words said (no AI chose them) follow what was really said.
    const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, '').trim();
    const saidIn = (c: MadeClip) => h.words.filter((w) => w.end > c.from && w.start < c.to).map((w) => w.text).join(' ');
    const byWords = todo.filter((c) => plain(c.title).split(' ').length > 2 && plain(saidIn(c)).includes(plain(c.title)));
    const begun = Date.now();
    let done = 0;
    const say = () => {
      const pace = done > 20 ? (Date.now() - begun) / 1000 / done : t.local ? 1 / (this.d.hearingSpeed?.(!!t.rough) ?? Infinity) : 0;
      this.step(j, 'listening', done / total, `Getting the exact words of your clips: ${clock(done)} of ${clock(total)}${pace > 0 ? `, ${left((total - done) * pace)}` : ''}`);
    };
    let problem = '';
    if (!t.rough)
      try {
        for (const r of parts)
          for (let from = r.from; from < r.to - 0.05; from += SOUND_STRETCH) {
            const to = Math.min(r.to, from + SOUND_STRETCH);
            say();
            const sound = await this.d.studio.assetSound(j.sourceProject, j.assetId, { from, to });
            if (signal.aborted) throw new StudioError('Stopped.');
            const said: ClipWord[] = [];
            let exact = true;
            if (sound)
              for (const g of pieces(voicedSpans(sound.samples, sound.rate), t.words ? 600 : t.timed ? 40 : 14)) {
                const got = await this.hear(t, sound, g, signal);
                if (signal.aborted) throw new StudioError('Stopped.');
                if (!got.exact) exact = false;
                said.push(...got.words.map((w) => ({ text: w.text, start: r3(from + w.start), end: r3(from + w.end) })));
                done = Math.min(total, done + (g.at(-1)!.end - g[0]!.start));
                say();
              }
            h.words = [...h.words.filter((w) => (w.start + w.end) / 2 < from || (w.start + w.end) / 2 >= to), ...said];
            if (exact) h.rough = missingRanges(h.rough ?? [], [{ from, to }]);
            this.saveHeard(j, h);
          }
        h.exact = !todo.some((c) => spans(c).some((r) => roughIn(r).length));
      } catch (e) {
        if (signal.aborted) throw e;
        this.d.log.warn('clips.exact_failed', { reason: messageOf(e) });
        problem = 'Some captions may be slightly out of time with the voice.';
      }
    else problem = 'The captions may be slightly out of time with the voice.';
    this.saveHeard(j, h);

    // Starts, ends and openings on what was really said.
    const sentences = toSentences(h.words);
    const near = (list: number[], v: number, reach: number) => list.reduce((best, x) => (Math.abs(x - v) < Math.abs(best - v) ? x : best), v + reach + 1);
    for (const c of todo) {
      if (c.scene) {
        for (const r of spans(c)) if (!roughIn(r).length) Object.assign(r, snapRange(r, sentences, j.seconds, 1.2));
        if (c.parts) Object.assign(c, { from: c.parts[0]!.from, to: Math.max(...c.parts.map((r) => r.to)) });
        continue;
      }
      if (roughIn(c).length) continue;
      if (!c.action) Object.assign(c, snapRange(c, sentences, j.seconds, j.options.mode === 'ranges' ? 1 : 3.5));
      const inside = h.words.filter((w) => w.start >= c.from - 0.3 && w.end <= c.to + 0.4);
      for (const part of [c.teaser, c.bestLine]) {
        if (!part) continue;
        const from = near(inside.map((w) => w.start), part.from, 1.5);
        const to = near(inside.map((w) => w.end), part.to, 1.5);
        if (Math.abs(from - part.from) <= 1.5) part.from = r3(from);
        if (Math.abs(to - part.to) <= 1.5 && to > part.from + 0.5) part.to = r3(to);
      }
      if (byWords.includes(c) && saidIn(c)) c.title = firstWords(saidIn(c), 8);
    }
    await this.nameRight(j, h, todo, signal);
    this.save(j);
    return problem;
  }

  /** Names and words the PC misheard, put right in the clips' words and titles (known spellings first, then the user's AI model). */
  private async nameRight(j: ClipJob, h: Heard, clips: MadeClip[], signal: AbortSignal): Promise<void> {
    const mine = (w: ClipWord) => clips.some((c) => (c.parts?.length ? c.parts : [c]).some((r) => w.start >= r.from - 5 && w.end <= r.to + 5));
    const put = (list: Array<{ heard: string; say: string }>) => {
      if (!list.length) return;
      h.words = respell(h.words, list);
      const right = (s: string) => respell(s.split(/\s+/).map((text) => ({ text, start: 0, end: 0 })), list).map((w) => w.text).join(' ');
      for (const c of clips) {
        c.title = right(c.title);
        if (c.hook) c.hook = right(c.hook);
        if (c.openWith) c.openWith = right(c.openWith);
        for (const b of [...(c.beats ?? []), ...(c.parts ?? []).flatMap((x) => x.beats)]) if (b.words) b.words = right(b.words);
      }
    };
    put(this.d.studio.brand().spellings ?? []);
    if (this.d.proofread && h.words.some(mine))
      try {
        const talk = [...clips.map((c) => [c.title, c.hook].filter(Boolean).join('. ')), h.words.filter(mine).map((w) => w.text).join(' ')].join('\n');
        put((await this.d.proofread(talk, this.d.studio.names(this.d.studio.get(j.sourceProject)), signal)).map((f) => ({ heard: f.heard, say: f.meant })));
      } catch (e) {
        if (signal.aborted) throw e;
        this.d.log.warn('clips.proofread_failed', { reason: messageOf(e) });
      }
    this.saveHeard(j, h);
  }

  private async lookForCaptions(j: ClipJob, clips: MadeClip[], signal: AbortSignal): Promise<void> {
    if (!this.d.captionsInPicture) return;
    // Looked at while someone talks, in up to three of the clips.
    const times = [clips[0]!, clips[Math.floor(clips.length / 2)]!, clips.at(-1)!].map((c, i) => r3(c.from + (c.to - c.from) * [0.3, 0.5, 0.7][i]!));
    j.burned = await this.d
      .captionsInPicture(j.sourceProject, j.assetId, times, signal)
      .then((r) => (r && !r.unclear ? r.found : null))
      .catch((e: unknown) => {
        if (signal.aborted) throw e;
        this.d.log.warn('clips.caption_check_failed', { reason: messageOf(e) });
        return null;
      });
    this.save(j);
  }

  /**
   * The captions burned into the picture of these parts, when Keo's own can take their place: a tall clip
   * cuts their words in half, and two sets at once cannot be read. Null: there are none, or nobody was
   * heard here (then they stay: they are all there is to read).
   */
  private async oldCaptions(j: ClipJob, parts: Array<{ from: number; to: number }>, words: ClipWord[], reshaped: boolean, signal: AbortSignal): Promise<OldCaptions | null> {
    if (j.burned === false || (j.options.captions === 'none' && !reshaped)) return null;
    if (words.filter((w) => parts.some((x) => w.start >= x.from && w.end <= x.to)).length < 3) return null;
    try {
      const here = await this.d.studio.oldCaptions(j.sourceProject, j.assetId, parts);
      if (!here || signal.aborted) return here;
      // They are in the same place all through a video: the other clips show how far they reach (two rows, long lines).
      const others = j.clips.flatMap((c) => (c.parts ?? [c]).map((x) => ({ from: x.from, to: x.to })));
      const key = JSON.stringify([j.id, others]);
      if (this.strip?.key !== key) this.strip = { key, all: others.length > 1 ? await this.d.studio.oldCaptions(j.sourceProject, j.assetId, others) : null };
      return bothStrips(here, this.strip.all);
    } catch (e) {
      if (signal.aborted) throw e;
      this.d.log.warn('clips.old_captions_failed', { reason: messageOf(e) });
      return null;
    }
  }

  /** The strip of a video's captions as all of its clips show it (kept while they are made). */
  private strip: { key: string; all: OldCaptions | null } | null = null;

  private async makeOne(j: ClipJob, c: MadeClip, signal: AbortSignal): Promise<void> {
    let projectId: string | null = null;
    try {
      const made = await (c.scene ? this.buildScenes(j, c, signal, (id) => (projectId = id)) : this.build(j, c, signal, (id) => (projectId = id)));
      if (c.projectId && c.projectId !== made.project.id) this.d.studio.delete(c.projectId);
      Object.assign(c, { state: 'ready', projectId: made.project.id, seconds: Math.round(projectDuration(made.project) * 10) / 10, madeAt: this.d.studio.get(made.project.id).updatedAt });
      delete c.error;
      delete c.file;
      if (made.note) c.note = made.note;
      else delete c.note;
      await this.cover(j, c);
    } catch (e) {
      if (projectId) this.d.studio.delete(projectId);
      if (signal.aborted) throw e;
      Object.assign(c, { state: c.projectId ? 'ready' : 'failed', error: messageOf(e) });
      this.d.log.warn('clips.make_failed', { reason: messageOf(e) });
    }
    this.save(j);
  }

  /** One moment as an edited project of its own. */
  private async build(j: ClipJob, c: MadeClip, signal: AbortSignal, made: (id: string) => void): Promise<{ project: Project; note: string }> {
    const s = this.d.studio;
    const o = j.options;
    const source = s.get(j.sourceProject).assets.find((a) => a.id === j.assetId);
    if (!source || !fs.existsSync(source.path)) throw new StudioError('The long video is not where it was.');
    const h = this.heardOf(j.id);
    const shape = CLIP_SHAPES[o.shape];
    const notes: string[] = [];
    // The words around the clip come along, so it can be made longer in the editor and keep its captions.
    const near = (x: { start: number; end: number }) => x.end > c.from - 90 && x.start < c.to + 90;
    const asset: Asset = { ...source, id: `as_${crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').slice(0, 10)}`, words: h.words.filter(near), wordsExact: h.exact, speech: h.speech.filter(near) };
    if (!asset.words!.length) delete asset.words;
    if (!asset.speech!.length) delete asset.speech;
    const k = Math.max(shape.width / source.width, shape.height / source.height);
    const viewX = Math.min(1, shape.width / (source.width * k));
    const viewY = Math.min(1, shape.height / (source.height * k));
    const reshaped = viewX < 0.97 || viewY < 0.97;
    const old = await this.oldCaptions(j, [c], h.words, reshaped, signal);
    if (old) asset.oldCaptions = old;
    let p = s.createForClips({ name: c.title || j.name, width: shape.width, height: shape.height, assets: [asset], clipOf: j.id });
    made(p.id);
    const id = p.id;
    p = s.edit(id, [
      { op: 'add_media', assetId: asset.id, start: 0, in: c.from, duration: r3(c.to - c.from), fit: 'cover' },
      { op: 'set_project', loudness: 'social' },
    ]).project;

    // ---- framing
    let shots: FrameShot[] = [{ from: c.from, to: c.to, mode: 'whole', path: [{ t: c.from, x: 0.5 }] }];
    let samples: PeopleSample[] = [];
    if (reshaped && o.framing === 'follow') {
      try {
        const seen = await s.peopleBetween(j.sourceProject, j.assetId, c.from, c.to, signal);
        samples = seen.samples;
        shots = joinShots(planFraming(samples, seen.cuts, c.from, c.to, viewX, shape.height > shape.width * 1.5 && !c.action ? { duo: (shape.width / (shape.height / 2)) / (source.width / source.height) } : {}));
        if (!samples.some((x) => x.people?.length)) notes.push('Nobody is in this part, so the whole picture is shown.');
      } catch (e) {
        if (signal.aborted) throw e;
        this.d.log.warn('clips.framing_failed', { reason: messageOf(e) });
        notes.push('This part shows the whole picture.');
      }
    }
    // Action fills the frame all the way through: no jumping to a small picture between shots.
    if (c.action && o.framing === 'follow') shots = joinShots(shots.map((x) => (x.mode === 'whole' ? { ...x, mode: 'follow' as const, path: [{ t: x.from, x: 0.5 }] } : x)));
    if (reshaped) p = this.frame(id, shots, samples, c, viewX, viewY);
    if (signal.aborted) throw new StudioError('Stopped.');

    // ---- pauses, zooms, speed
    if (o.tighten && asset.speech && !c.action) p = (await s.cleanup(id, { silences: true, fillers: true, minSilence: 0.55, keep: 0.12, signal })).project;
    const follows = (x: Project) => mainClips(x).filter((m) => m.fit === 'cover');
    const head = median(samples.flatMap((x) => (x.people?.[0] ? [x.people[0].y0 + (x.people[0].y1 - x.people[0].y0) * 0.15] : [])));
    // The AI's exact words first, then its sentence, then a line that is strong by plain signs.
    let teaser = (c.openWith ? phraseIn(h.words, c.openWith, c) : null) ?? (c.teaser && c.teaser.from >= c.from + 3 && c.teaser.to <= c.to + 0.01 ? c.teaser : (teaserIn(h.words, h.loud, c, c.bestLine) ?? undefined));
    if (c.action) {
      const sound = j.hasAudio ? await s.assetSound(j.sourceProject, j.assetId, { from: c.from, to: c.to }).catch(() => null) : null;
      if (signal.aborted) throw new StudioError('Stopped.');
      const hits = sound ? findHits(sound.samples, sound.rate) : [];
      if (o.zooms && hits.length) p = this.kicks(id, hits.map((x) => ({ at: c.from + x.at, jump: x.jump })), head ?? 0.45);
      const big = hits.filter((x) => x.at > 6).sort((a, b) => b.jump - a.jump)[0];
      if (big) teaser = { from: r3(c.from + big.at - 0.7), to: r3(Math.min(c.to, c.from + big.at + 1.1)) };
    } else if (o.zooms && asset.speech && follows(p).length) {
      const zoomed = await s.punchIn(id, { scale: 1.12, minGap: 4, y: Math.max(0.2, Math.min(0.6, head ?? 0.4)), signal }).catch(() => null);
      if (zoomed) {
        const still = mainClips(zoomed.project).filter((m) => m.fit !== 'cover' && m.zooms?.length);
        p = still.length ? s.edit(id, still.map((m) => ({ op: 'set' as const, clip: m.id, zooms: null }))).project : zoomed.project;
      }
    }
    if (o.speed > 1.001) {
      const ops: EditOp[] = [];
      for (const m of mainClips(p)) ops.push({ op: 'set', clip: m.id, speed: o.speed });
      s.edit(id, ops);
      p = this.pack(id);
    }

    // ---- the strongest seconds first
    const opens = o.opening && teaser && teaser.from >= c.from && teaser.to <= c.to + 0.01 ? this.openOn(id, teaser, head ?? 0.4) : 0;
    if (opens) p = s.get(id);

    // ---- captions
    const tall = shape.height > shape.width * 1.15;
    const look = CAPTION_LOOKS.find((l) => l.id === o.captions);
    if (look) {
      if (j.burned && !old && !o.captionsAnyway) notes.push('The video has captions of its own here, so Keo left them and added none.');
      else {
        const said = s.wordsOf(id);
        // The last line ends with the video: a caption that outlasts it would leave a black frame.
        const end = mainClips(p).reduce((m, x) => Math.max(m, x.start + x.duration), 0);
        const inTime = (lines: ReturnType<typeof captionLines>) => lines.filter((l) => l.start < end - 0.05).map((l) => ({ ...l, end: Math.min(l.end, r3(end)) }));
        if (!said.length) notes.push(j.hasAudio ? 'Nobody speaks here, so there are no captions.' : 'The video has no sound, so there are no captions.');
        else
          p = s.edit(id, captionEdits(look, inTime([said.filter((w) => w.start < opens - 0.05), said.filter((w) => w.start >= opens - 0.05)].flatMap((part) => (part.length ? captionLines(part, lineSize(look, o.captionSize, tall, shape)) : []))).map((l) => (l.start < opens && l.end > opens ? { ...l, end: r3(opens) } : l)), o.captionSize, tall, { at: old ? inTheirPlace(old, viewY) : null })).project;
      }
    }

    // Two people one above the other: the words go on the line between them, not over a face.
    const duos = shots.filter((x) => x.mode === 'duo');
    const isDuo = (m: MediaClip) => m.fit === 'contain' && !m.backdrop && duos.some((x) => m.in + (m.duration * m.speed) / 2 >= x.from && m.in + (m.duration * m.speed) / 2 < x.to);
    const halves = duos.length ? mainClips(p).filter(isDuo) : [];
    if (halves.length) {
      const ops = (p.tracks.find((t) => t.name === 'Captions')?.clips ?? []).filter((x) => halves.some((m) => x.start + x.duration / 2 >= m.start && x.start + x.duration / 2 < m.start + m.duration)).map((x): EditOp => ({ op: 'set', clip: x.id, transform: { y: 0.5 } }));
      if (ops.length) p = s.edit(id, ops).project;
    }

    // ---- the opening line
    if (o.hook && c.hook) {
      // Over the picture's top, unless a face is there: then below it.
      const early = samples.filter((x) => x.t < c.from + 4 && x.people?.length).map((x) => x.people![0]!);
      const top = median(early.map((x) => x.y0));
      const bottom = median(early.map((x) => x.y0 + (x.y1 - x.y0) * 0.34));
      const onFace = reshaped && shots[0]?.mode === 'follow' && top !== null && bottom !== null && top < 0.25 && bottom > 0.12;
      const y = halves.some((m) => m.start < 1) ? 0.42 : onFace ? Math.min(0.52, Math.max(0.44, bottom! + 0.09)) : tall ? 0.15 : 0.12;
      const length = Math.min(projectDuration(p), Math.max(2.5, opens));
      p = s.edit(id, [{ op: 'add_text', text: c.hook, start: 0, duration: r3(length), trackName: 'Hook', animIn: 'pop', animOut: 'fade', style: { sizePct: tall ? 3.4 : 4.6, weight: 'black', color: '#FFFFFF', box: false, outline: 4, outlineColor: '#000000', shadow: 14, maxWidth: 0.8, font: 'Montserrat' }, transform: { x: 0.5, y } }]).project;
    }

    // ---- sound
    if (o.sounds || o.music) {
      try {
        const r = await s.addSounds(id, { cuts: o.sounds, titles: o.sounds, captions: o.sounds, hits: o.sounds, music: o.music ? 'auto' : 'none' }, { signal, heard: true, onlyUnderTalk: true });
        p = r.project;
        if (r.music.state === 'failed') notes.push(`The music (“${r.music.name}”) did not work, so there is none.`);
      } catch (e) {
        if (signal.aborted) throw e;
        this.d.log.warn('clips.sound_failed', { reason: messageOf(e) });
        notes.push('Keo could not add sound to this clip.');
        p = s.get(id);
      }
    }
    // ---- the second person of each split, last: nothing after this moves the parts
    if (halves.length) {
      const ops = mainClips(p).filter(isDuo).flatMap((m): EditOp[] => {
        const shot = duos.find((x) => m.in + (m.duration * m.speed) / 2 >= x.from && m.in + (m.duration * m.speed) / 2 < x.to)!;
        const { crop, transform } = halfOf(shot.pair![1], 'below', source, shape);
        return [{ op: 'add_media', assetId: asset.id, trackName: 'Second person', start: m.start, in: m.in, duration: m.duration, fit: 'contain', volume: 0, crop, transform }];
      });
      s.edit(id, ops);
      const second = s.get(id).tracks.find((t) => t.name === 'Second person')?.clips.filter((x): x is MediaClip => x.type === 'media') ?? [];
      if (o.speed > 1.001) s.edit(id, second.map((m) => ({ op: 'set' as const, clip: m.id, speed: o.speed })));
      p = s.get(id);
    }
    this.coverAt.set(c.id, bestCover(p, samples));
    s.freshStart(id);
    return { project: p, note: notes.join(' ') };
  }

  /** The moment that shows each new clip best, until its picture is drawn. */
  private readonly coverAt = new Map<string, number | null>();

  /** Each part starts where the one before it ends (after their lengths changed). */
  private pack(id: string): Project {
    const p = this.d.studio.get(id);
    let at = 0;
    const moves: EditOp[] = [];
    for (const m of mainClips(p)) {
      if (Math.abs(m.start - at) > 0.0005) moves.push({ op: 'move', clip: m.id, start: r3(at) });
      at += m.duration;
    }
    return moves.length ? this.d.studio.edit(id, moves).project : p;
  }

  /** One film scene, or several joined, edited by what they make you feel. */
  private async buildScenes(j: ClipJob, c: MadeClip, signal: AbortSignal, made: (id: string) => void): Promise<{ project: Project; note: string }> {
    const s = this.d.studio;
    const o = j.options;
    const source = s.get(j.sourceProject).assets.find((a) => a.id === j.assetId);
    if (!source || !fs.existsSync(source.path)) throw new StudioError('The long video is not where it was.');
    const h = this.heardOf(j.id);
    const shape = CLIP_SHAPES[o.shape];
    const tall = shape.height > shape.width * 1.15;
    const notes: string[] = [];
    const parts = partsOf(c).map((x) => ({ ...x, from: r3(Math.max(0, x.from)), to: r3(Math.min(j.seconds, x.to)) })).filter((x) => x.to - x.from >= 1);
    if (!parts.length) throw new StudioError('This scene is too short.');
    const near = (x: { start: number; end: number }) => parts.some((r) => x.end > r.from - 90 && x.start < r.to + 90);
    const asset: Asset = { ...source, id: `as_${crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').slice(0, 10)}`, words: h.words.filter(near), wordsExact: h.exact, speech: h.speech.filter(near) };
    if (!asset.words!.length) delete asset.words;
    if (!asset.speech!.length) delete asset.speech;
    const k = Math.max(shape.width / source.width, shape.height / source.height);
    const viewX = Math.min(1, shape.width / (source.width * k));
    const viewY = Math.min(1, shape.height / (source.height * k));
    const reshaped = viewX < 0.97 || viewY < 0.97;
    const old = await this.oldCaptions(j, parts, h.words, reshaped, signal);
    if (old) asset.oldCaptions = old;
    const id = s.createForClips({ name: c.title || j.name, width: shape.width, height: shape.height, assets: [asset], clipOf: j.id }).id;
    made(id);
    let start = 0;
    s.edit(id, [
      ...parts.map((r): EditOp => {
        const op: EditOp = { op: 'add_media', assetId: asset.id, start: r3(start), in: r.from, duration: r3(r.to - r.from), fit: 'cover' };
        start += r3(r.to - r.from);
        return op;
      }),
      { op: 'set_project', loudness: 'social' },
    ]);

    const plans: Array<{ part: ScenePart; plan: ScenePlan; head: number; beats: Beat[] }> = [];
    let blind = false;
    for (const part of parts) {
      // ---- framing: the film fills the frame and stays on whoever matters
      let samples: PeopleSample[] = [];
      let shots: FrameShot[] = [{ from: part.from, to: part.to, mode: o.framing === 'follow' ? 'follow' : 'whole', path: [{ t: part.from, x: 0.5 }] }];
      if (reshaped && o.framing === 'follow')
        try {
          const seen = await s.peopleBetween(j.sourceProject, j.assetId, part.from, part.to, signal);
          samples = seen.samples;
          shots = joinShots(planFraming(samples, seen.cuts, part.from, part.to, viewX).map((x) => (x.mode === 'whole' ? { ...x, mode: 'follow' as const, path: [{ t: x.from, x: 0.5 }] } : x)));
        } catch (e) {
          if (signal.aborted) throw e;
          blind = true;
          this.d.log.warn('clips.framing_failed', { reason: messageOf(e) });
        }
      if (reshaped) this.frame(id, shots, samples, part, viewX, viewY);
      if (signal.aborted) throw new StudioError('Stopped.');

      // ---- what happens in it, and the edit that fits
      const words = h.words.filter((w) => w.end > part.from && w.start < part.to);
      const sound = j.hasAudio ? await s.assetSound(j.sourceProject, j.assetId, { from: part.from, to: part.to }).catch(() => null) : null;
      if (signal.aborted) throw new StudioError('Stopped.');
      const spoken = words.map((w) => ({ start: w.start - part.from, end: w.end - part.from }));
      let hits: Hit[] = sound ? standoutHits(sound.samples, sound.rate, { spoken }) : [];
      if (sound && hits.length < 2 && part.feeling === 'action') hits = findHits(sound.samples, sound.rate);
      const beats = part.beats.map((b) => placeBeat(b, words));
      plans.push({ part, beats, head: median(samples.flatMap((x) => (x.people?.[0] ? [x.people[0].y0 + (x.people[0].y1 - x.people[0].y0) * 0.15] : []))) ?? 0.42, plan: planScene({ from: part.from, to: part.to, feeling: part.feeling, beats, hits: hits.map((x) => ({ at: r3(part.from + x.at), jump: x.jump })), words }) });
    }
    if (blind) notes.push('Keo could not follow the people in some of it, so the middle of the picture is shown there.');

    // ---- slow motion on the hardest hits
    if (o.zooms)
      for (const slow of plans.flatMap((x) => x.plan.slow)) {
        for (const t of [slow.to, slow.from]) {
          const m = mainClips(s.get(id)).find((x) => t > x.in + 0.06 && t < x.in + x.duration * x.speed - 0.06);
          if (m) s.edit(id, [{ op: 'split', clip: m.id, at: r3(m.start + (t - m.in) / m.speed) }]);
        }
        const m = mainClips(s.get(id)).find((x) => Math.abs(x.in - slow.from) < 0.08 && x.duration < 1.2);
        if (m) s.edit(id, [{ op: 'set', clip: m.id, speed: slow.speed }]);
        this.pack(id);
      }
    let p = s.get(id);

    // ---- colour, zooms, the quiet before a hit, black and white on it
    const shown = mainClips(p);
    /** When a moment of the film is on screen. */
    const on = (t: number): number | null => {
      const m = shown.find((x) => t >= x.in - 0.001 && t < x.in + x.duration * x.speed + 0.001);
      return m ? r3(m.start + (t - m.in) / m.speed) : null;
    };
    const ops: EditOp[] = [];
    for (const m of shown) {
      const mine = plans.find((x) => m.in >= x.part.from - 0.01 && m.in < x.part.to);
      if (!mine) continue;
      const zooms = o.zooms && m.fit === 'cover' ? zoomsOn(m, mine.plan.moves, mine.head) : undefined;
      const quiet = o.sounds ? quietOn(m, mine.plan.quiet, m.volume) : undefined;
      const opens = mine.part !== parts[0] && Math.abs(m.in - mine.part.from) < 0.01;
      ops.push({ op: 'set', clip: m.id, color: SCENE_GRADE[mine.part.feeling], ...(zooms ? { zooms } : {}), ...(quiet ? { volumeKeys: quiet } : {}), ...(opens ? { transition: { kind: 'dip', seconds: 0.5 } } : {}) });
    }
    if (o.zooms)
      for (const { plan } of plans) {
        for (const x of plan.mono) {
          const a = on(x.from);
          const b = on(x.to);
          if (a !== null && b !== null && b > a) ops.push({ op: 'add_adjust', start: a, duration: r3(Math.min(1.2, b - a)), color: MONO });
        }
        for (const t of plan.split) {
          const a = on(t);
          if (a !== null) ops.push({ op: 'add_adjust', start: a, duration: 0.18, effects: { rgbSplit: 0.55, glow: 0.3 } });
        }
      }
    p = s.edit(id, ops).project;

    // ---- captions
    const look = CAPTION_LOOKS.find((l) => l.id === o.captions);
    if (look) {
      const said = s.wordsOf(id);
      if (j.burned && !old && !o.captionsAnyway) notes.push('The video has captions of its own here, so Keo left them and added none.');
      else if (!said.length) notes.push(j.hasAudio ? 'Nobody speaks here, so there are no captions.' : 'The video has no sound, so there are no captions.');
      else {
        // A line never runs from one scene into the next.
        const starts = plans.map((x) => on(x.part.from) ?? 0);
        const end = projectDuration(p);
        const lines = starts.flatMap((from, i) => {
          const to = starts[i + 1] ?? end;
          const mine = said.filter((w) => w.start >= from - 0.02 && w.start < to - 0.05);
          return mine.length ? captionLines(mine, lineSize(look, o.captionSize, tall, shape)).filter((l) => l.start < to - 0.05).map((l) => ({ ...l, end: Math.min(l.end, r3(to)) })) : [];
        });
        const beats = plans.flatMap((x) => x.beats).flatMap((b) => {
          const from = on(b.from);
          return from === null ? [] : [{ ...b, from, to: on(b.to) ?? r3(from + b.to - b.from) }];
        });
        if (lines.length) p = s.edit(id, captionEdits(look, lines, o.captionSize, tall, { beats, at: old ? inTheirPlace(old, viewY) : null })).project;
      }
    }

    // ---- who this is, on a white bar for the first seconds
    if (o.hook && c.hook)
      p = s.edit(id, [{ op: 'add_text', text: c.hook, start: 0, duration: r3(Math.min(projectDuration(p), 6)), trackName: 'Hook', animIn: 'none', animOut: 'fade', style: { sizePct: tall ? 2.3 : 3.7, weight: 'black', color: '#0B0B0B', box: true, boxColor: '#FFFFFF', outline: 0, shadow: 0, uppercase: true, maxWidth: 0.86, lineHeight: 1.12, font: 'Montserrat' }, transform: { x: 0.5, y: tall ? 0.13 : 0.085 } }]).project;

    // ---- sound
    if (o.sounds || o.music)
      try {
        const r = await s.addSounds(id, { cuts: o.sounds, titles: false, captions: false, hits: o.sounds, music: o.music ? 'auto' : 'none', style: plans.every((x) => x.part.feeling === 'funny') ? 'playful' : 'cinematic' }, { signal, heard: true, onlyUnderTalk: true });
        p = r.project;
        if (r.music.state === 'failed') notes.push(`The music (“${r.music.name}”) did not work, so there is none.`);
        if (o.sounds)
          for (const x of plans.flatMap((y) => y.plan.sounds)) {
            const at = on(x.at);
            if (at === null) continue;
            const { asset: effect } = s.soundEffect(id, x.effect);
            s.edit(id, [{ op: 'add_audio', assetId: effect.id, trackName: 'Effects', start: at, volume: x.volume }]);
          }
        // The silence before a hit is kept by the added sounds too: a riser ends where it begins, and the music drops away.
        const still = plans.flatMap((y) => y.plan.quiet).flatMap((q) => {
          const from = on(q.from);
          const to = on(q.to);
          return o.sounds && from !== null && to !== null && to > from ? [{ from, to }] : [];
        });
        p = s.get(id);
        const hush = p.tracks.filter((t) => t.kind === 'audio').flatMap((t) =>
          t.clips.flatMap((x): EditOp[] => {
            if (x.type !== 'audio') return [];
            const end = x.start + x.duration;
            const q = still.find((y) => x.start < y.from - 0.3 && end > y.from && end < y.to + 0.3);
            if (q) return [{ op: 'move', clip: x.id, start: r3(Math.max(0, q.from - x.duration)) }];
            const keys = quietOn({ in: x.start, duration: x.duration, speed: 1 }, still.filter((y) => x.start < y.from - 0.3), x.volume);
            return keys ? [{ op: 'set', clip: x.id, volumeKeys: keys }] : [];
          }),
        );
        if (hush.length) p = s.edit(id, hush).project;
      } catch (e) {
        if (signal.aborted) throw e;
        this.d.log.warn('clips.sound_failed', { reason: messageOf(e) });
        notes.push('Keo could not add sound to this clip.');
        p = s.get(id);
      }
    s.freshStart(id);
    return { project: p, note: notes.join(' ') };
  }

  /** Action: the picture kicks in on each hit and falls back, with a colour split on the three biggest. */
  private kicks(id: string, hits: Array<{ at: number; jump: number }>, y: number): Project {
    const s = this.d.studio;
    const p = s.get(id);
    const ops: EditOp[] = [];
    const most = Math.max(...hits.map((h) => h.jump));
    for (const m of mainClips(p)) {
      const zooms = hits
        .map((h) => ({ at: r3(h.at - m.in), k: h.jump / most }))
        .filter((h) => h.at >= 0 && h.at < m.duration - 0.45)
        .flatMap((h) => [
          { at: h.at, scale: r3(1.07 + 0.1 * h.k), x: 0.5, y: Math.max(0.2, Math.min(0.6, y)), ease: 'cut' as const },
          { at: r3(h.at + 0.32), scale: 1, x: 0.5, y: 0.5, ease: 'ramp' as const },
        ]);
      ops.push({ op: 'set', clip: m.id, color: { contrast: 0.14, saturation: 0.14, vignette: 0.12 }, ...(zooms.length ? { zooms } : {}) });
    }
    const first = mainClips(p)[0]!;
    for (const h of [...hits].sort((a, b) => b.jump - a.jump).slice(0, 3)) ops.push({ op: 'add_adjust', start: r3(Math.max(0, h.at - first.in)), duration: 0.2, effects: { rgbSplit: 0.55, glow: 0.35 } });
    return s.edit(id, ops).project;
  }

  /**
   * The clip opens on its strongest seconds (a slow push in), then a flash and a whoosh, and it starts
   * from the beginning. Everything on the timeline moves later. Returns how long the opening is.
   */
  private openOn(id: string, t: { from: number; to: number }, y: number): number {
    const s = this.d.studio;
    const far = 20_000;
    const parts = mainClips(s.get(id));
    const pieces = parts.flatMap((m) => {
      const from = Math.max(t.from, m.in);
      const to = Math.min(t.to, m.in + m.duration * m.speed);
      return to - from > 0.12 ? [{ m, skip: r3((from - m.in) / m.speed), long: r3((to - from) / m.speed) }] : [];
    });
    const total = r3(pieces.reduce((n, x) => n + x.long, 0));
    if (total < 0.8 || !parts.length) return 0;
    // Copies of those seconds, put aside and cut to length…
    const had = new Set(parts.map((m) => m.id));
    let p = s.edit(id, pieces.map((x, i) => ({ op: 'duplicate' as const, clip: x.m.id, start: far + i * 1000 }))).project;
    const copies = mainClips(p).filter((m) => !had.has(m.id));
    p = s.edit(id, copies.map((m, i) => ({ op: 'trim' as const, clip: m.id, ...(pieces[i]!.skip > 0.001 ? { trimStart: pieces[i]!.skip } : {}), duration: pieces[i]!.long }))).project;
    // …then everything else moves later, and they go first.
    const ops: EditOp[] = [];
    for (const track of p.tracks) for (const c of [...track.clips].sort((a, b) => b.start - a.start)) if (c.start < far) ops.push({ op: 'move', clip: c.id, start: r3(c.start + total) });
    let at = 0;
    copies.forEach((m, i) => {
      ops.push({ op: 'move', clip: m.id, start: r3(at) });
      const scale = (x: number) => r3(1.02 + 0.13 * (x / total));
      ops.push({ op: 'set', clip: m.id, zooms: m.fit === 'cover' ? [{ at: 0, scale: scale(at), x: 0.5, y: Math.max(0.2, Math.min(0.6, y)), ease: 'cut' }, { at: pieces[i]!.long, scale: scale(at + pieces[i]!.long), x: 0.5, y: Math.max(0.2, Math.min(0.6, y)), ease: 'ramp' }] : null });
      at += pieces[i]!.long;
    });
    ops.push({ op: 'set', clip: parts[0]!.id, transition: { kind: 'flash', seconds: 0.3 } });
    s.edit(id, ops);
    const whoosh = s.soundEffect(id, 'whoosh').asset;
    s.edit(id, [{ op: 'add_audio', assetId: whoosh.id, trackName: 'Effects', start: r3(Math.max(0, total - 0.3)), volume: 0.4 }]);
    return total;
  }

  /** The planned framing put on the clip: a part for each shot, placed or moving. */
  private frame(id: string, shots: FrameShot[], samples: PeopleSample[], range: { from: number; to: number }, viewX: number, viewY: number): Project {
    const s = this.d.studio;
    const mine = (x: Project) => mainClips(x).filter((m) => m.in >= range.from - 0.01 && m.in < range.to - 0.01);
    const first = mine(s.get(id))[0]!;
    const splits = shots.slice(1).map((x) => r3(x.from - range.from)).filter((t) => t > 0.1 && t < first.duration - 0.1);
    // From the end backwards, so the clip being split keeps its id.
    let p = splits.length ? s.edit(id, [...splits].reverse().map((at) => ({ op: 'split' as const, clip: first.id, at: r3(first.start + at) }))).project : s.get(id);
    const ops: EditOp[] = [];
    for (const m of mine(p)) {
      const middle = m.in + m.duration / 2;
      const shot = shots.find((x) => middle >= x.from && middle < x.to) ?? shots.at(-1)!;
      if (shot.mode === 'whole') {
        // As close to a group as they allow, without showing past the picture's edge.
        const zoom = shot.near?.zoom ?? 1;
        const reach = (zoom - 1) / 2;
        ops.push({ op: 'set', clip: m.id, fit: 'contain', backdrop: 'blur', ...(zoom > 1.02 ? { transform: { scale: zoom, x: r3(0.5 + Math.max(-reach, Math.min(reach, (0.5 - shot.near!.x) * zoom))) } } : {}) });
        continue;
      }
      if (shot.mode === 'duo') {
        const now = s.get(id);
        const a = now.assets.find((x) => x.id === m.assetId)!;
        ops.push({ op: 'set', clip: m.id, fit: 'contain', ...halfOf(shot.pair![0], 'above', a, now) });
        continue;
      }
      // Up and down: the head a third of the way down (a tall video in a wide or square frame).
      const heads = samples.filter((x) => x.people?.length && x.t >= shot.from && x.t < shot.to).map((x) => x.people![0]!.y0 + (x.people![0]!.y1 - x.people![0]!.y0) * 0.15);
      const y = viewY < 0.97 ? placeFor((median(heads) ?? 0.4) + viewY * 0.12, viewY) : 0.5;
      const x = shot.path.length === 1 ? placeFor(shot.path[0]!.x, viewX) : null;
      ops.push({
        op: 'set',
        clip: m.id,
        fit: 'cover',
        transform: { x: x ?? placeFor(shot.path[0]!.x, viewX), y },
        ...(x === null ? { keys: { x: shot.path.map((q) => ({ at: r3(Math.max(0, Math.min(m.duration, q.t - m.in))), value: placeFor(q.x, viewX), ease: 'in-out' as const })).filter((q, i, all) => !i || q.at > all[i - 1]!.at) } } : {}),
      });
    }
    p = s.edit(id, ops).project;
    return p;
  }

  private coverFile(jobId: string, clipId: string): string {
    this.file(jobId);
    return path.join(this.folder(), 'covers', `${jobId}-${clipId.replace(/[^A-Za-z0-9_]/g, '')}.png`);
  }
  private async cover(j: ClipJob, c: MadeClip): Promise<void> {
    if (!c.projectId) return;
    try {
      const at = this.coverAt.get(c.id) ?? Math.min(1.2, (c.seconds ?? 2) / 2);
      this.coverAt.delete(c.id);
      const [f] = await this.d.studio.frames(c.projectId, [at], 360);
      if (!f) return;
      const file = this.coverFile(j.id, c.id);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, f.png);
    } catch (e) {
      this.d.log.warn('clips.cover_failed', { reason: messageOf(e) });
    }
  }
  /** A clip's picture (PNG, base64), or null while there is none. */
  coverOf(id: string, clipId: string): string | null {
    const f = this.coverFile(id, clipId);
    return fs.existsSync(f) ? fs.readFileSync(f).toString('base64') : null;
  }

  // ---------------------------------------------------------------- changing and exporting clips

  /** Whether the user changed a clip in the editor after Keo made it. */
  edited(c: MadeClip): boolean {
    try {
      return !!c.projectId && !!c.madeAt && this.d.studio.get(c.projectId).updatedAt > c.madeAt;
    } catch {
      return false;
    }
  }

  /** Makes a clip again with another start, end, opening line or options (its earlier version is replaced). */
  remake(id: string, clipId: string, change: { from?: number; to?: number; title?: string; hook?: string; options?: Partial<ClipOptions> }): ClipJob {
    const j = this.idle(id);
    if (this.busy()) throw new StudioError('Keo is clipping another video. Wait for it, or stop it first.');
    const c = this.clip(j, clipId);
    const from = Math.max(0, change.from ?? c.from);
    const to = Math.min(j.seconds, change.to ?? c.to);
    if (to - from < 1) throw new StudioError('A clip is at least a second long.');
    const before = { ...c };
    Object.assign(c, { from: r3(from), to: r3(to), ...(change.title !== undefined ? { title: change.title } : {}), ...(change.hook !== undefined ? { hook: change.hook } : {}) });
    const options = j.options;
    j.options = ClipOptions.parse({ ...options, ...change.options, mode: 'ranges', ranges: c.parts && Math.abs(c.from - before.from) < 0.01 && Math.abs(c.to - before.to) < 0.01 ? c.parts.map((r) => ({ from: r.from, to: r.to })) : [{ from: c.from, to: c.to }] });
    return this.start(j, async (signal) => {
      try {
        if (j.hasAudio) await this.listen(j, signal);
        c.state = 'making';
        this.step(j, 'making', 0, 'Making the clip again');
        await this.makeOne(j, c, signal);
        if (c.error) Object.assign(c, { from: before.from, to: before.to, title: before.title, hook: before.hook });
        this.step(j, 'ready', 1, '');
      } catch (e) {
        // The clip as it was is still there: nothing is lost by a remake that did not work.
        Object.assign(c, before);
        this.step(j, 'ready', 1, signal.aborted ? 'Stopped. The clip is as it was.' : messageOf(e));
      } finally {
        j.options = options;
      }
    });
  }

  /** Makes clips again as they are now meant to be (each stays as it was until its new version is there). */
  remakeAll(id: string, clipIds: string[]): ClipJob {
    const j = this.idle(id);
    if (this.busy()) throw new StudioError('Keo is clipping another video. Wait for it, or stop it first.');
    const list = clipIds.map((x) => this.clip(j, x));
    if (!list.length) throw new StudioError('There is no clip to make again.');
    return this.start(j, async (signal) => {
      let on: { c: MadeClip; before: MadeClip } | null = null;
      try {
        for (const [i, c] of list.entries()) {
          on = { c, before: { ...c } };
          c.state = 'making';
          this.step(j, 'making', i / list.length, `Making clip ${i + 1} of ${list.length} again`);
          await this.makeOne(j, c, signal);
          on = null;
        }
        this.step(j, 'ready', 1, '');
      } catch (e) {
        if (on) Object.assign(on.c, on.before);
        this.step(j, 'ready', 1, signal.aborted ? 'Stopped. The clips it had not come to are as they were.' : messageOf(e));
      }
    });
  }

  private clip(j: ClipJob, clipId: string): MadeClip {
    const c = j.clips.find((x) => x.id === clipId);
    if (!c) throw new StudioError('That clip is not there any more.');
    return c;
  }

  /** Takes a clip away (its project too). */
  drop(id: string, clipId: string): ClipJob {
    const j = this.idle(id);
    const c = this.clip(j, clipId);
    if (c.projectId) this.d.studio.delete(c.projectId);
    fs.rmSync(this.coverFile(id, clipId), { force: true });
    j.clips = j.clips.filter((x) => x !== c);
    return this.save(j);
  }

  private exporting: { job: string; stopped: boolean; project: string | null } | null = null;

  /** Exports clips one after another (returns at once; each clip says when it is done). */
  exportClips(id: string, clipIds: string[], where: ExportPlace = {}): ClipJob {
    if (this.exporting) throw new StudioError('Clips are being exported already.');
    const j = this.idle(id);
    const list = clipIds.map((x) => this.clip(j, x)).filter((c) => c.projectId && c.state === 'ready');
    if (!list.length) throw new StudioError('There is no finished clip to export.');
    const run = (this.exporting = { job: id, stopped: false, project: null as string | null });
    const update = (clipId: string, change: Partial<MadeClip>, drop: Array<keyof MadeClip> = []) => {
      if (!fs.existsSync(this.file(id))) return;
      // While Keo works on this video again, its own copy of the job is the one that counts.
      const now = this.running.get(id)?.job ?? this.get(id);
      const c = now.clips.find((x) => x.id === clipId);
      if (!c) return;
      Object.assign(c, change);
      for (const k of drop) delete c[k];
      this.save(now);
    };
    for (const c of list) {
      c.exporting = true;
      delete c.error;
    }
    this.save(j);
    void (async () => {
      for (const c of list) {
        if (run.stopped) {
          update(c.id, {}, ['exporting']);
          continue;
        }
        run.project = c.projectId!;
        try {
          const r = await this.exportOne(c, where, () => run.stopped);
          update(c.id, { file: r.file }, ['exporting', 'error']);
        } catch (e) {
          update(c.id, run.stopped ? {} : { error: `This clip was not exported: ${messageOf(e)}` }, ['exporting']);
        }
      }
    })().finally(() => {
      this.exporting = null;
    });
    return structuredClone(j);
  }

  /** One clip's file. A stop on the way is not the end of it: Keo carries on from there, up to twice, before it says so. */
  private async exportOne(c: MadeClip, where: ExportPlace, stopped: () => boolean): Promise<{ file: string }> {
    const s = this.d.studio;
    for (let again = 0; ; again++) {
      try {
        return again && s.resumable(c.projectId!) ? await s.resumeExport(c.projectId!) : await s.exportVideo(c.projectId!, { name: (c.title || 'Clip').slice(0, 80) }, where);
      } catch (e) {
        const reason = messageOf(e).replace(/ What was made so far .*$/, '');
        this.d.log.warn('clips.export_failed', { again, reason });
        if (stopped() || again >= 2 || /cannot find|is used in this video/.test(reason)) throw new StudioError(reason);
        await new Promise((r) => setTimeout(r, this.d.retryDelayMs ?? 1500));
      }
    }
  }

  stopExport(): void {
    if (!this.exporting) return;
    this.exporting.stopped = true;
    if (this.exporting.project) this.d.studio.cancelExport(this.exporting.project);
  }
}

const median = (list: number[]): number | null => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]! : null);

/** The middle of the strip the video's own captions were in, down the clip's frame (null: too high or low for captions). */
function inTheirPlace(old: OldCaptions, viewY: number): number | null {
  const y = 0.5 + ((old.y0 + old.y1) / 2 - 0.5) / viewY;
  return y >= 0.5 && y <= 0.9 ? r3(y) : null;
}

/** How much of the talk one caption line holds. */
function lineSize(look: CaptionLook, size: ClipOptions['captionSize'], tall: boolean, shape: { width: number; height: number }): { maxWords: number; maxChars: number; even?: boolean } {
  if (look.glowing) return { maxWords: 7, maxChars: tall ? 24 : 32, even: true };
  if (!look.active && !look.highlight) return { maxWords: 6, maxChars: 34 };
  // As much as stands on one row: lines that are one row here and two there jump up and down.
  const high = ((resized(look, size, tall).sizePct ?? 5) / 100) * shape.height;
  const letters = ((look.style.maxWidth ?? 0.76) * shape.width) / (high * (look.style.uppercase ? 0.74 : 0.64));
  return { maxWords: 3, maxChars: Math.max(9, Math.min(20, Math.floor(letters))) };
}

/** Caption lines in a look, at the size and place that suit the clip. */
function captionEdits(look: CaptionLook, lines: Array<ReturnType<typeof captionLines>[number]>, size: ClipOptions['captionSize'], tall: boolean, { beats = [], at = null }: { beats?: Beat[]; /** How far down the frame (where the video's own captions were). */ at?: number | null } = {}): EditOp[] {
  const y = at ?? (look.y === undefined ? null : look.glowing ? look.y : tall ? Math.min(0.86, look.y + 0.04) : Math.max(look.y, 0.78));
  const base = {
    style: { ...look.style, ...resized(look, size, tall) },
    highlight: look.highlight ?? null,
    ...(look.active ? { active: look.active } : {}),
    ...(look.emoji ? { emoji: true } : {}),
    // The whole line at once, the word being said standing out: words that come one by one start off to the left.
    ...(look.active ? { animIn: 'pop' as const } : look.animIn ? { animIn: look.animIn } : {}),
    ...(y !== null ? { transform: { y, ...(look.active && tall ? { x: SAFE_ZONE.x } : {}) } } : {}),
    ...(tall ? { safe: true } : {}),
  };
  if (!look.glowing) return [{ op: 'add_captions', lines, replace: true, ...base }];
  const key = (w: { start: number; end: number }) => beats.some((b) => b.words && w.end > b.from + 0.02 && w.start < b.to - 0.02);
  return glowingCaptions(look, lines.map((l) => twoRows(l, key)), lineColours(lines, beats), base);
}

/** A caption look at the size the user chose for clips. */
function resized({ style, glowing }: CaptionLook, size: ClipOptions['captionSize'], tall: boolean): Partial<TextStyle> {
  const look = style.sizePct ?? 6;
  if (glowing) return { sizePct: r3(look * { small: 0.78, medium: 1, large: 1.2 }[size] * (tall ? 0.6 : 0.95)) };
  // A wide or square frame is lower, so the same share of it is smaller to read.
  const k = captionScale(size, look) * (tall ? 1 : 1.2);
  return { sizePct: Math.round(look * k * 100) / 100, ...(style.outline ? { outline: Math.max(2, Math.round(style.outline * Math.max(0.6, k))) } : {}) };
}

/** Where the picture goes so that `part` of it fills the upper or lower half of the frame. */
function halfOf(part: PartBox, half: 'above' | 'below', source: { width: number; height: number }, frame: { width: number; height: number }): { crop: Crop; transform: { x: number; y: number; scale: number } } {
  const scale = 1 / (part.x1 - part.x0);
  /** The whole picture's height at that size, as a share of the frame's. */
  const high = ((frame.width * source.height) / source.width / frame.height) * scale;
  return {
    crop: { left: 0, right: 0, top: r3(Math.min(0.45, part.y0)), bottom: r3(Math.min(0.45, 1 - part.y1)) },
    transform: { scale: r3(scale), x: r4(0.5 + (0.5 - (part.x0 + part.x1) / 2) * scale), y: r4((half === 'above' ? 0.25 : 0.75) + (0.5 - (part.y0 + part.y1) / 2) * high) },
  };
}

/** The moment whose picture stands for the clip: one person, big and well inside the frame, early on. */
function bestCover(p: Project, samples: PeopleSample[]): number | null {
  const parts = mainClips(p);
  const total = projectDuration(p);
  let best: { at: number; score: number } | null = null;
  for (const x of samples) {
    const who = x.people?.[0];
    if (!who) continue;
    // The last time it is shown: after an opening taken from further on, the clip itself.
    const m = parts.findLast((q) => x.t >= q.in + 0.4 && x.t < q.in + q.duration * q.speed - 0.4);
    if (!m) continue;
    const at = m.start + (x.t - m.in) / m.speed;
    const inside = Math.min(1, Math.min(who.head, 1 - who.head) / 0.2);
    const score = Math.min(0.35, who.size) * inside * (m.backdrop ? 0.3 : 1) * (x.people!.length > 1 ? 0.7 : 1) * (1 - (0.5 * at) / Math.max(1, total));
    if (!best || score > best.score) best = { at: r3(at), score };
  }
  return best?.at ?? null;
}

/** The long video's parts on the timeline, in order. */
function mainClips(p: Project): MediaClip[] {
  return (p.tracks.find((t) => t.kind === 'video')?.clips.filter((c): c is MediaClip => c.type === 'media') ?? []).sort((a, b) => a.start - b.start);
}

/** Neighbouring shots framed the same way are one part (no needless cuts on the timeline). */
function joinShots(shots: FrameShot[]): FrameShot[] {
  const out: FrameShot[] = [];
  for (const s of shots) {
    const last = out.at(-1);
    if (last && last.mode === s.mode && ((s.mode === 'whole' && !s.near && !last.near) || (s.mode === 'follow' && last.path.length === 1 && s.path.length === 1 && Math.abs(last.path[0]!.x - s.path[0]!.x) < 0.025))) last.to = s.to;
    else out.push({ ...s, path: [...s.path] });
  }
  return out;
}
