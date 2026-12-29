import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { projectDuration, SAFE_ZONE, type Asset, type EditOp, type MediaClip, type Project, type TextStyle } from '../../shared/studio';
import { CAPTION_LOOKS } from '../../shared/studioCaptionLooks';
import { placeFor, planFraming, type FrameShot, type PeopleSample } from '../../shared/studioClipFrame';
import { ACTION_SECONDS, actionPicks, actionWindows, captionScale, CLIP_LENGTHS, CLIP_SHAPES, clipLink, findHits, clipPrompt, ClipOptions, clock, firstWords, joinRanges, livelyParts, livelySentences, loudness, loudPicks, missingRanges, NAMING_PROMPT, pageVideo, phraseIn, readCaptionFile, readJson, readPicks, rulePicks, settlePicks, snapRange, teaserIn, toSentences, transcriptParts, wantedClips, type ClipJob, type ClipWord, type FoundClip, type MadeClip, type Pick, type Sentence } from '../../shared/studioClips';
import type { CaptionCheck } from './burnedCaptions';
import { captionLines, dropLoops, pieces, spreadWords, voicedSpans, wavOf, type Span } from './captions';
import { SOUND_STRETCH, StudioError, type StudioService, type Transcriber } from './studioService';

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
  /** The speech-to-text service (null: none set up). */
  transcriber: () => ({ destination: string } & Transcriber) | null;
  /** One plain question to the user's AI model. */
  ask: (system: string, user: string, maxTokens: number, signal: AbortSignal) => Promise<string>;
  /** Whether captions are burned into the video's picture (null: cannot tell). */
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
}

/** Work that stops for now and can carry on later (an allowance used up, no speech service). */
class ClipPause extends Error {}

const MAX_DOWNLOAD = 12e9;
const rid = (p: string) => `${p}_${crypto.randomBytes(8).toString('base64url').replace(/[-_]/g, 'x').slice(0, 10)}`;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const messageOf = (e: unknown) => (e instanceof Error ? e.message.slice(0, 240) : String(e));
/** The service says the plan's allowance is used up, or not there. */
const outOfAllowance = (e: unknown) => ['feature_limit', 'feature_not_in_plan', 'plan_limit', 'budget'].includes((e as { code?: string })?.code ?? '') || (e as { status?: number })?.status === 402 || /allowance|not in the .* plan|resets at|out of credit|insufficient|quota/i.test(messageOf(e));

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

  /** A quick look: the liveliest parts not heard yet, found on this PC. Null: all of it is listened to. */
  private async quickParts(j: ClipJob, signal: AbortSignal): Promise<Array<{ from: number; to: number }> | null> {
    const o = j.options;
    const all = this.wanted(j);
    if (!o.quick || o.mode === 'ranges' || j.ownCaptions) return null;
    const missing = missingRanges(all, this.heardOf(j.id).ranges).reduce((n, r) => n + (r.to - r.from), 0);
    if (missing <= o.quick) return null;
    await this.measureAll(j, all, signal, (done, total) => this.step(j, 'listening', (0.3 * done) / total, `Finding the liveliest parts on this PC: ${clock(done)} of ${clock(total)}`));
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
    const t = this.d.transcriber();
    if (!t) {
      // The user's own parts can be cut without words (no captions then).
      if (j.options.mode === 'ranges') return;
      throw new ClipPause('To find moments, Keo has to hear what is said. Sign in to your Keo account, add an OpenAI API key in Settings → Providers, or add the video’s caption file (.srt).');
    }
    let done = 0;
    const say = () => this.step(j, 'listening', done / total, `Listening: ${clock(done)} of ${clock(total)}`);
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
        const groups = pieces(spans, t.words ? 600 : t.timed ? 120 : 14);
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
              done += covers[i]!.to - covers[i]!.from;
              this.saveHeard(j, h);
              say();
            } catch (e) {
              broken ??= e;
            }
          }
        };
        await Promise.all(Array.from({ length: t.words ? 1 : 3 }, worker));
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
          return got.words?.length ? { words: timed(got.words), exact: true } : { words: spread(got.text), exact: !got.text.trim() };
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
    this.step(j, 'choosing', 0, o.mode === 'ranges' ? 'Reading your parts' : o.mode === 'action' ? 'Looking for action' : 'Looking for the best moments');
    let found: FoundClip[];
    let note = '';
    if (o.mode === 'ranges') {
      j.chosenBy = 'you';
      found = await this.named((o.ranges ?? []).filter((r) => Math.abs(r.to - r.from) >= 1).map((r) => snapRange(r, sentences, j.seconds)), sentences, signal);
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
        const each = parts.length === 1 ? want + Math.min(4, have.length + 2) : Math.min(12, Math.ceil((want * 1.6) / parts.length) + 1);
        // Clips the user already has: the model is told, so it looks elsewhere.
        const taken = (part: { first: number; last: number }) =>
          have.flatMap((c) => {
            const inside = sentences.map((s, i) => (s.start >= c.from - 0.3 && s.end <= c.to + 0.3 ? i : -1)).filter((i) => i >= part.first && i <= part.last);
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
              picks.push(...(await this.askPart(o, each, j.name, part, taken(part), signal)));
            } catch (e) {
              failure ??= e;
            }
            read++;
            this.step(j, 'choosing', read / parts.length, parts.length > 1 ? `Looking for the best moments: part ${Math.min(read + 1, parts.length)} of ${parts.length}` : 'Looking for the best moments');
          }
        };
        await Promise.all([worker(), worker()]);
        if (signal.aborted) throw new StudioError('Stopped.');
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

  private async askPart(o: ClipOptions, want: number, videoName: string, part: { first: number; last: number; text: string }, taken: string[], signal: AbortSignal): Promise<Pick[]> {
    const system = clipPrompt({ options: o, want, videoName });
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
    const note = j.message;
    if (todo.length && j.burned === undefined && j.options.captions !== 'none') await this.lookForCaptions(j, todo, signal);
    for (const [i, c] of todo.entries()) {
      if (signal.aborted) throw new StudioError('Stopped.');
      c.state = 'making';
      this.step(j, 'making', i / todo.length, `Making clip ${i + 1} of ${todo.length}`);
      await this.makeOne(j, c, signal);
    }
    const failed = todo.filter((c) => c.state === 'failed');
    if (todo.length && failed.length === todo.length) throw new StudioError(`Keo could not make the clips: ${failed[0]!.error ?? 'unknown problem'}`);
    this.step(j, 'ready', 1, /^(Making|Looking|Reading)/.test(note) ? '' : note);
    this.d.log.info('clips.made', { clips: todo.length - failed.length, failed: failed.length });
  }

  private async lookForCaptions(j: ClipJob, clips: MadeClip[], signal: AbortSignal): Promise<void> {
    if (!this.d.captionsInPicture) return;
    // Looked at while someone talks, in up to three of the clips.
    const times = [clips[0]!, clips[Math.floor(clips.length / 2)]!, clips.at(-1)!].map((c, i) => r3(c.from + (c.to - c.from) * [0.3, 0.5, 0.7][i]!));
    j.burned = await this.d
      .captionsInPicture(j.sourceProject, j.assetId, times, signal)
      .then((r) => (r ? r.found : null))
      .catch((e: unknown) => {
        if (signal.aborted) throw e;
        this.d.log.warn('clips.caption_check_failed', { reason: messageOf(e) });
        return null;
      });
    this.save(j);
  }

  private async makeOne(j: ClipJob, c: MadeClip, signal: AbortSignal): Promise<void> {
    let projectId: string | null = null;
    try {
      const made = await this.build(j, c, signal, (id) => (projectId = id));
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
    let p = s.createForClips({ name: c.title || j.name, width: shape.width, height: shape.height, assets: [asset], clipOf: j.id });
    made(p.id);
    const id = p.id;
    p = s.edit(id, [
      { op: 'add_media', assetId: asset.id, start: 0, in: c.from, duration: r3(c.to - c.from), fit: 'cover' },
      { op: 'set_project', loudness: 'social' },
    ]).project;

    // ---- framing
    const k = Math.max(shape.width / source.width, shape.height / source.height);
    const viewX = Math.min(1, shape.width / (source.width * k));
    const viewY = Math.min(1, shape.height / (source.height * k));
    let shots: FrameShot[] = [{ from: c.from, to: c.to, mode: 'whole', path: [{ t: c.from, x: 0.5 }] }];
    let samples: PeopleSample[] = [];
    const reshaped = viewX < 0.97 || viewY < 0.97;
    if (reshaped && o.framing === 'follow') {
      try {
        const seen = await s.peopleBetween(j.sourceProject, j.assetId, c.from, c.to, signal);
        samples = seen.samples;
        shots = joinShots(planFraming(samples, seen.cuts, c.from, c.to, viewX));
        if (!samples.some((x) => x.people)) notes.push('Keo could not look for people on this PC, so the whole picture is shown.');
      } catch (e) {
        if (signal.aborted) throw e;
        this.d.log.warn('clips.framing_failed', { reason: messageOf(e) });
        notes.push('Keo could not follow the person in this part, so the whole picture is shown.');
      }
    }
    // Action fills the frame all the way through: no jumping to a small picture between shots.
    if (c.action && o.framing === 'follow') shots = joinShots(shots.map((x) => (x.mode === 'whole' ? { ...x, mode: 'follow' as const, path: [{ t: x.from, x: 0.5 }] } : x)));
    if (reshaped) p = this.frame(id, shots, samples, c.from, viewX, viewY);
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
      p = s.edit(id, ops).project;
      // Each part now ends sooner: the next one starts where it ends.
      let at = 0;
      const moves: EditOp[] = [];
      for (const m of mainClips(p)) {
        if (Math.abs(m.start - at) > 0.0005) moves.push({ op: 'move', clip: m.id, start: r3(at) });
        at += m.duration;
      }
      if (moves.length) p = s.edit(id, moves).project;
    }

    // ---- the strongest seconds first
    const opens = o.opening && teaser && teaser.from >= c.from && teaser.to <= c.to + 0.01 ? this.openOn(id, teaser, head ?? 0.4) : 0;
    if (opens) p = s.get(id);

    // ---- captions
    const tall = shape.height > shape.width * 1.15;
    const look = CAPTION_LOOKS.find((l) => l.id === o.captions);
    if (look) {
      if (j.burned && !o.captionsAnyway) notes.push('The video already has captions in its picture, so Keo did not add a second set.');
      else {
        const said = s.wordsOf(id);
        // The last line ends with the video: a caption that outlasts it would leave a black frame.
        const end = mainClips(p).reduce((m, x) => Math.max(m, x.start + x.duration), 0);
        const inTime = (lines: ReturnType<typeof captionLines>) => lines.filter((l) => l.start < end - 0.05).map((l) => ({ ...l, end: Math.min(l.end, r3(end)) }));
        if (!said.length) notes.push(j.hasAudio ? 'Nobody speaks here, so there are no captions.' : 'The video has no sound, so there are no captions.');
        else
          p = s.edit(id, [
            { op: 'add_captions', lines: inTime([said.filter((w) => w.start < opens - 0.05), said.filter((w) => w.start >= opens - 0.05)].flatMap((part) => (part.length ? captionLines(part, { maxWords: look.active || look.highlight ? 3 : 6, maxChars: look.active || look.highlight ? 20 : 34 }) : []))).map((l) => (l.start < opens && l.end > opens ? { ...l, end: r3(opens) } : l)), replace: true, style: { ...look.style, ...resized(look.style, o.captionSize, tall) }, highlight: look.highlight ?? null, ...(look.active ? { active: look.active } : {}), ...(look.emoji ? { emoji: true } : {}), ...(look.animIn ? { animIn: look.animIn } : {}), ...(look.y !== undefined ? { transform: { y: tall ? Math.min(0.86, look.y + 0.04) : Math.max(look.y, 0.78), ...(look.active && tall ? { x: SAFE_ZONE.x } : {}) } } : {}), ...(tall ? { safe: true } : {}) },
          ]).project;
      }
    }

    // ---- the opening line
    if (o.hook && c.hook) {
      // Over the picture's top, unless a face is there: then below it.
      const early = samples.filter((x) => x.t < c.from + 4 && x.people?.length).map((x) => x.people![0]!);
      const top = median(early.map((x) => x.y0));
      const bottom = median(early.map((x) => x.y0 + (x.y1 - x.y0) * 0.34));
      const onFace = reshaped && shots[0]?.mode === 'follow' && top !== null && bottom !== null && top < 0.25 && bottom > 0.12;
      const y = onFace ? Math.min(0.52, Math.max(0.44, bottom! + 0.09)) : tall ? 0.15 : 0.12;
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
  private frame(id: string, shots: FrameShot[], samples: PeopleSample[], from: number, viewX: number, viewY: number): Project {
    const s = this.d.studio;
    const first = mainClips(s.get(id))[0]!;
    const splits = shots.slice(1).map((x) => r3(x.from - from)).filter((t) => t > 0.1 && t < first.duration - 0.1);
    // From the end backwards, so the clip being split keeps its id.
    let p = splits.length ? s.edit(id, [...splits].reverse().map((at) => ({ op: 'split' as const, clip: first.id, at }))).project : s.get(id);
    const ops: EditOp[] = [];
    for (const m of mainClips(p)) {
      const middle = m.in + m.duration / 2;
      const shot = shots.find((x) => middle >= x.from && middle < x.to) ?? shots.at(-1)!;
      if (shot.mode === 'whole') {
        ops.push({ op: 'set', clip: m.id, fit: 'contain', backdrop: 'blur' });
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
      const [f] = await this.d.studio.frames(c.projectId, [Math.min(1.2, (c.seconds ?? 2) / 2)], 360);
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
    j.options = ClipOptions.parse({ ...options, ...change.options, mode: 'ranges', ranges: [{ from: c.from, to: c.to }] });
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
  exportClips(id: string, clipIds: string[]): ClipJob {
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
    for (const c of list) c.exporting = true;
    this.save(j);
    void (async () => {
      for (const c of list) {
        if (run.stopped) {
          update(c.id, {}, ['exporting']);
          continue;
        }
        run.project = c.projectId!;
        try {
          const r = await this.d.studio.exportVideo(c.projectId!, { name: (c.title || 'Clip').slice(0, 80) });
          update(c.id, { file: r.file }, ['exporting', 'error']);
        } catch (e) {
          update(c.id, run.stopped ? {} : { error: `Not exported: ${messageOf(e)}` }, ['exporting']);
        }
      }
    })().finally(() => {
      this.exporting = null;
    });
    return structuredClone(j);
  }

  stopExport(): void {
    if (!this.exporting) return;
    this.exporting.stopped = true;
    if (this.exporting.project) this.d.studio.cancelExport(this.exporting.project);
  }
}

const median = (list: number[]): number | null => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]! : null);

/** A caption look at the size the user chose for clips. */
function resized(style: Partial<TextStyle>, size: ClipOptions['captionSize'], tall: boolean): Partial<TextStyle> {
  const look = style.sizePct ?? 6;
  // A wide or square frame is lower, so the same share of it is smaller to read.
  const k = captionScale(size, look) * (tall ? 1 : 1.2);
  return { sizePct: Math.round(look * k * 100) / 100, ...(style.outline ? { outline: Math.max(2, Math.round(style.outline * Math.max(0.6, k))) } : {}) };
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
    if (last && last.mode === s.mode && (s.mode === 'whole' || (last.path.length === 1 && s.path.length === 1 && Math.abs(last.path[0]!.x - s.path[0]!.x) < 0.025))) last.to = s.to;
    else out.push({ ...s, path: [...s.path] });
  }
  return out;
}
