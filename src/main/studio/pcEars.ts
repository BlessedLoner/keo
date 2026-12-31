import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { PcEarsState } from '../../shared/domain';
import { dropLoops, pieces, readWav, spreadWords, voicedSpans, type Span, type Word } from './captions';

/**
 * Listening on this PC: speech turned into words without the internet or a daily limit. Two free
 * English models work together: a quick one that hears a whole long video (good enough to find the
 * moments, no word times), and an exact one for captions (every word with its time). Both are
 * downloaded once, by themselves when they are first needed, checked against the fingerprints written here, and run in a
 * process of their own (earsWorker.ts), so Keo never stops answering and the memory is given back.
 */

export type EarModel = 'quick' | 'exact';

interface EarFile {
  model: EarModel;
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}

const MOONSHINE = 'https://huggingface.co/csukuangfj2/sherpa-onnx-moonshine-base-en-quantized-2026-02-27/resolve/8f4d6c58c03d40bcea40043bb7120a878f2bbef6';
const PARAKEET = 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/c71fb9dd741f3f98f5149db796c59affd29341f3';

/** Fixed copies (a commit each, never "the latest"): to move to newer ones, change address, size and fingerprint together. */
export const EAR_FILES: EarFile[] = [
  { model: 'quick', name: 'encoder_model.ort', url: `${MOONSHINE}/encoder_model.ort`, bytes: 31_326_816, sha256: '7c66495948d0d08ec1af454cd4b5514862ae6511e94712a60e6d83eaec8dc8cf' },
  { model: 'quick', name: 'decoder_model_merged.ort', url: `${MOONSHINE}/decoder_model_merged.ort`, bytes: 109_424_400, sha256: 'd9d7b333af34bc552580576ddcf248a1c6c839e0d3b43b09afb9376ed009899d' },
  { model: 'quick', name: 'tokens.txt', url: `${MOONSHINE}/tokens.txt`, bytes: 549_350, sha256: '2870d843e14c1e187bf1913a521562a63b53933814bd7f2145120468f494a049' },
  { model: 'exact', name: 'decoder.int8.onnx', url: `${PARAKEET}/decoder.int8.onnx`, bytes: 7_257_753, sha256: '4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41' },
  { model: 'exact', name: 'joiner.int8.onnx', url: `${PARAKEET}/joiner.int8.onnx`, bytes: 1_739_080, sha256: '77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428' },
  { model: 'exact', name: 'tokens.txt', url: `${PARAKEET}/tokens.txt`, bytes: 9_384, sha256: 'ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d' },
  { model: 'exact', name: 'encoder.int8.onnx', url: `${PARAKEET}/encoder.int8.onnx`, bytes: 652_282_309, sha256: '928beda4b0aeebed5f577a60d7047a798228073fc3d32782ed3e7526f5760353' },
];

/** What the licences ask to be kept with the models. */
const NOTICE = [
  'Speech models Keo uses to listen on this PC (downloaded by Keo from huggingface.co).',
  '',
  'quick: Moonshine base (English), by Useful Sensors, Inc. (dba Moonshine AI), MIT License.',
  'Copyright (c) 2025 Useful Sensors, Inc. (dba Moonshine AI). https://github.com/moonshine-ai/moonshine',
  '',
  'exact: Parakeet TDT 0.6B V2 (English), by NVIDIA, licensed under CC BY 4.0',
  '(https://creativecommons.org/licenses/by/4.0/). https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2',
  'Converted to ONNX and made smaller (int8) by the sherpa-onnx project; not changed by Keo.',
  '',
  'They run on sherpa-onnx (Apache License 2.0). https://github.com/k2-fsa/sherpa-onnx',
  '',
].join('\r\n');

/** The exact model needs about 1 GB for itself: on a PC with less than this it is not used. */
const EXACT_MEMORY = 5.5e9;

export type EarsToWorker = { type: 'load'; model: EarModel; dir: string } | { type: 'hear'; id: number; rate: number; pcm: Uint8Array };
export type EarsFromWorker = { type: 'ready' } | { type: 'heard'; id: number; text: string; tokens: string[]; times: number[]; lasts: number[]; ms: number } | { type: 'failed'; id: number | null; error: string };

export interface EarsProc {
  postMessage(m: EarsToWorker): void;
  onMessage(fn: (m: EarsFromWorker) => void): void;
  onExit(fn: (code: number) => void): void;
  kill(): void;
}

export interface PcEarsDeps {
  /** The models' folder: shared by every account on this PC (they are the same for all). */
  modelsDir: string;
  /** Words already heard (this account's own), so a stopped job never listens to the same sound twice. */
  cacheDir: string;
  spawn: (() => EarsProc) | null;
  changed: (s: PcEarsState) => void;
  audit: (decision: string, detail: Record<string, unknown>) => void;
  log: { info: (event: string, data?: Record<string, unknown>) => void; warn: (event: string, data?: Record<string, unknown>) => void };
  fetch?: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
  files?: EarFile[];
  totalMemory?: () => number;
  freeBytes?: (dir: string) => number | null;
  stallMs?: number;
  /** The process ends after this long without work (its memory is given back). */
  restMs?: number;
}

export interface Heard {
  text: string;
  words: Word[];
  /** Whether the words' times are the model's own (not spread over the speech). */
  exact: boolean;
}

const MB = (b: number) => `${Math.round(b / 1e6)} MB`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class PcEars {
  private readonly files: EarFile[];
  private st: Pick<PcEarsState, 'phase' | 'receivedBytes' | 'message'> = { phase: 'idle', receivedBytes: 0, message: '' };
  private job: Promise<void> | null = null;
  private stopDownload: AbortController | null = null;
  private lastPush = 0;

  private proc: { model: EarModel; p: EarsProc; ready: Promise<void>; waiting: Map<number, { resolve: (m: Extract<EarsFromWorker, { type: 'heard' }>) => void; reject: (e: Error) => void }>; rest?: NodeJS.Timeout } | null = null;
  private next = 1;
  /** One piece at a time: the model uses the whole processor as it is. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly d: PcEarsDeps) {
    this.files = d.files ?? EAR_FILES;
    this.st.receivedBytes = this.have();
  }

  // ---------------------------------------------------------------- the download

  private file(f: EarFile): string {
    return path.join(this.d.modelsDir, f.model, f.name);
  }

  /** What is being fetched now: only what is needed (the exact model is a big download). */
  private aim: EarModel[] = ['quick', 'exact'];
  private get wanted(): EarFile[] {
    return this.files.filter((f) => this.aim.includes(f.model));
  }

  private get total(): number {
    return this.wanted.reduce((n, f) => n + f.bytes, 0);
  }

  /** Every file is there, whole (each was checked against its fingerprint before it got its name). */
  installed(...models: EarModel[]): boolean {
    const there = (f: EarFile) => {
      try {
        return fs.statSync(this.file(f)).size === f.bytes;
      } catch {
        return false;
      }
    };
    return this.files.filter((f) => !models.length || models.includes(f.model)).every(there);
  }

  /**
   * One model, downloaded first when it is not here yet. A broken connection is tried again.
   */
  async ensure(model: EarModel, signal: AbortSignal, say: (message: string) => void): Promise<void> {
    if (this.installed(model)) return;
    if (!this.d.spawn) throw new Error('Listening on this PC is not available here.');
    if (model === 'exact' && !this.strong) throw new Error('This PC has too little memory for that.');
    const wait = this.d.stallMs ?? 45_000;
    for (let tries = 0; ; ) {
      this.start(model);
      while (!this.installed(model) && this.st.phase === 'downloading') {
        say(`Getting Keo ready to listen (only this once): ${Math.min(99, Math.floor((100 * this.st.receivedBytes) / this.total))}%`);
        await new Promise((r) => setTimeout(r, Math.min(500, wait)));
        if (signal.aborted) {
          this.pause();
          throw new Error('Stopped.');
        }
      }
      if (this.installed(model)) return;
      await this.job;
      if (++tries >= 4) throw new Error(this.st.message || 'Keo could not get ready to listen. Check the internet connection and try again.');
      await new Promise((r) => setTimeout(r, Math.min(5000 * tries, wait)));
      if (signal.aborted) throw new Error('Stopped.');
    }
  }

  private have(): number {
    let n = 0;
    for (const f of this.wanted)
      for (const name of [this.file(f), `${this.file(f)}.part`])
        try {
          n += Math.min(f.bytes, fs.statSync(name).size);
          break;
        } catch {
          /* not there */
        }
    return n;
  }

  /** This PC can run the exact model. */
  get strong(): boolean {
    return (this.d.totalMemory?.() ?? Infinity) >= EXACT_MEMORY;
  }

  state(): PcEarsState {
    return { ...this.st, available: !!this.d.spawn, installed: this.installed(), totalBytes: this.total, strong: this.strong, speed: this.speeds() };
  }

  private set(p: Partial<PcEarsState>, force = false): void {
    Object.assign(this.st, p);
    if (!force && Date.now() - this.lastPush < 300) return;
    this.lastPush = Date.now();
    this.d.changed(this.state());
  }

  /** Starts (or carries on) the download. Returns at once. */
  start(...models: EarModel[]): PcEarsState {
    if (this.job || !this.d.spawn || this.installed(...models)) return this.state();
    this.aim = models.length ? models : ['quick', 'exact'];
    this.stopDownload = new AbortController();
    this.set({ phase: 'downloading', receivedBytes: this.have(), message: '' }, true);
    this.job = this.download(this.stopDownload.signal).finally(() => {
      this.job = null;
      this.stopDownload = null;
    });
    return this.state();
  }

  /** Resolves when the current download has ended (tests). */
  async wait(): Promise<PcEarsState> {
    await this.job;
    return this.state();
  }

  /** Pauses the download: what is there stays, and Start carries on from it. */
  pause(): PcEarsState {
    this.stopDownload?.abort();
    return this.state();
  }

  /** Deletes the models from this PC. */
  remove(): PcEarsState {
    if (this.job) return this.state();
    this.end('The models were removed.');
    this.aim = ['quick', 'exact'];
    // Only the files Keo put there itself.
    for (const f of this.files) for (const name of [this.file(f), `${this.file(f)}.part`]) fs.rmSync(name, { force: true });
    fs.rmSync(path.join(this.d.modelsDir, 'NOTICE.txt'), { force: true });
    this.d.audit('removed', {});
    this.set({ phase: 'idle', receivedBytes: 0, message: '' }, true);
    return this.state();
  }

  private async download(signal: AbortSignal): Promise<void> {
    this.d.audit('started', { host: new URL(this.files[0]!.url).host, sizeBytes: this.total });
    try {
      const free = this.d.freeBytes?.(this.d.modelsDir) ?? null;
      const need = this.total - this.have() + 300e6;
      if (free !== null && free < need) throw new Error(`There is not enough free space: about ${MB(need)} is needed and ${MB(free)} is free.`);
      for (const f of this.wanted) {
        fs.mkdirSync(path.dirname(this.file(f)), { recursive: true });
        await this.fetchFile(f, signal);
      }
      fs.writeFileSync(path.join(this.d.modelsDir, 'NOTICE.txt'), NOTICE, 'utf8');
      if (!this.installed(...this.aim)) throw new Error('Some of the files are missing. Try again.');
      this.d.audit('installed', { sizeBytes: this.total });
      this.set({ phase: 'done', receivedBytes: this.total, message: '' }, true);
    } catch (e) {
      const got = this.have();
      if (signal.aborted) return this.set({ phase: 'paused', receivedBytes: got, message: '' }, true);
      this.d.audit('failed', { reason: message(e), receivedBytes: got });
      this.d.log.warn('ears.download_failed', { reason: message(e) });
      this.set({ phase: 'failed', receivedBytes: got, message: message(e) }, true);
    }
  }

  private async fetchFile(f: EarFile, signal: AbortSignal, again = false): Promise<void> {
    const file = this.file(f);
    const size = (name: string) => (fs.existsSync(name) ? fs.statSync(name).size : 0);
    if (size(file) === f.bytes) return;
    const part = `${file}.part`;
    if (size(part) > f.bytes) fs.rmSync(part, { force: true });
    let got = size(part);
    const before = this.have() - got;
    if (got < f.bytes) {
      const inner = new AbortController();
      const stop = () => inner.abort();
      signal.addEventListener('abort', stop, { once: true });
      const stallMs = this.d.stallMs ?? 45_000;
      let stalled = false;
      let timer: NodeJS.Timeout | undefined;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stalled = true;
          inner.abort();
        }, stallMs);
      };
      let out: fs.WriteStream | null = null;
      try {
        arm();
        const res = await (this.d.fetch ?? fetch)(f.url, { headers: { 'User-Agent': 'Keo-Desktop', ...(got ? { Range: `bytes=${got}-` } : {}) }, signal: inner.signal });
        if (res.status !== 200 && res.status !== 206) throw new Error(`The download server answered ${res.status}. Try again later.`);
        if (!res.body) throw new Error('The download server sent nothing. Try again later.');
        // A server that sends the whole file again starts it over.
        if (res.status === 200) got = 0;
        out = fs.createWriteStream(part, { flags: got ? 'a' : 'w' });
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          arm();
          got += chunk.length;
          if (got > f.bytes) break;
          if (!out.write(chunk)) await once(out, 'drain');
          this.set({ receivedBytes: before + got });
        }
        await closed(out);
        out = null;
      } catch (e) {
        if (out) await closed(out).catch(() => undefined);
        if (signal.aborted) throw e;
        if (stalled) throw new Error('No data came for a while (a slow or broken connection). What is downloaded is kept.', { cause: e });
        if (/^The download server/.test(message(e))) throw e;
        throw new Error(`The connection broke (${message(e)}). What is downloaded is kept.`, { cause: e });
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
      }
      if (got < f.bytes) throw new Error('The connection ended early. What is downloaded is kept.');
    }
    const hash = crypto.createHash('sha256');
    if (f.bytes > 50e6) this.set({ message: 'Checking the files…' }, true);
    for await (const chunk of fs.createReadStream(part, { signal })) hash.update(chunk as Buffer);
    this.set({ message: '' }, true);
    if (got !== f.bytes || hash.digest('hex') !== f.sha256) {
      fs.rmSync(part, { force: true });
      // A part mixed up by a broken connection: once more from the start.
      if (!again) return this.fetchFile(f, signal, true);
      throw new Error('A downloaded file was not the published one, so Keo deleted it. Try again later.');
    }
    fs.renameSync(part, file);
  }

  // ---------------------------------------------------------------- listening

  /** Seconds of speech heard per second, measured on this PC (null: not known yet). */
  speeds(): Record<EarModel, number | null> {
    this.measured ??= readJsonFile<Partial<Record<EarModel, number>>>(this.speedFile) ?? {};
    return { quick: this.measured.quick ?? null, exact: this.measured.exact ?? null };
  }
  private measured: Partial<Record<EarModel, number>> | null = null;
  private get speedFile(): string {
    return path.join(this.d.modelsDir, 'speed.json');
  }
  private noteSpeed(model: EarModel, audio: number, took: number): void {
    // Short pieces say little about the speed.
    if (audio < 3 || took <= 0) return;
    const was = this.speeds()[model];
    const now = audio / took;
    this.measured = { ...this.measured, [model]: Math.round((was ? was * 0.8 + now * 0.2 : now) * 100) / 100 };
    try {
      fs.writeFileSync(this.speedFile, JSON.stringify(this.measured));
    } catch {
      /* only an estimate */
    }
  }

  /** The words in a stretch of sound (16-bit mono WAV), with their times in it. */
  async hear(wav: Buffer, model: EarModel, signal: AbortSignal): Promise<Heard> {
    if (!this.installed(model)) throw new Error('What Keo needs to listen on this PC is not here.');
    const { rate, samples } = readWav(wav);
    const text: string[] = [];
    const words: Word[] = [];
    let exact = true;
    for (const g of pieces(voicedSpans(samples, rate), model === 'exact' ? 20 : 12)) {
      const got = await this.piece(samples, rate, g, model, signal);
      if (!got.exact) exact = false;
      if (got.text) text.push(got.text);
      words.push(...got.words);
    }
    return { text: text.join(' '), words, exact };
  }

  private async piece(samples: Int16Array, rate: number, g: Span[], model: EarModel, signal: AbortSignal, halved = false): Promise<Heard> {
    if (signal.aborted) throw new Error('Stopped.');
    const from = Math.max(0, g[0]!.start - 0.1);
    const to = Math.min(samples.length / rate, g.at(-1)!.end + 0.15);
    const pcm = samples.slice(Math.round(from * rate), Math.round(to * rate));
    if (pcm.length < rate * 0.15) return { text: '', words: [], exact: model === 'exact' };
    const said = await this.ask(pcm, rate, model, signal);
    const voiced = g.reduce((n, s) => n + (s.end - s.start), 0);
    const stuck = isStuck(said.text);
    // The model sometimes gets stuck on one sound and loses the rest: heard again in two halves.
    if (stuck && !halved && to - from > 3) {
      const [a, b] = halves(g);
      const one = await this.piece(samples, rate, a, model, signal, true);
      const two = await this.piece(samples, rate, b, model, signal, true);
      return { text: [one.text, two.text].filter(Boolean).join(' '), words: [...one.words, ...two.words], exact: one.exact && two.exact };
    }
    if (model === 'exact' && said.tokens.length && said.times.length === said.tokens.length) {
      const words = dropLoops(
        toWords(said.tokens, said.times, said.lasts, to - from).filter((w) => !BABBLE.test(w.text)),
        (w) => w.text,
        voiced,
      ).map((w) => ({ text: w.text, start: from + w.start, end: from + w.end }));
      return { text: words.map((w) => w.text).join(' '), words, exact: true };
    }
    const kept = dropLoops(said.text.split(/\s+/).filter((w) => w && !BABBLE.test(w)), (w) => w, voiced).join(' ');
    return { text: kept, words: kept ? spreadWords(kept, g) : [], exact: false };
  }

  private async ask(pcm: Int16Array, rate: number, model: EarModel, signal: AbortSignal): Promise<{ text: string; tokens: string[]; times: number[]; lasts: number[] }> {
    const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const key = crypto.createHash('sha256').update(`${model}:${rate}:`).update(bytes).digest('hex').slice(0, 32);
    const kept = path.join(this.d.cacheDir, `${key}.json`);
    const known = readJsonFile<{ text: string; tokens: string[]; times: number[]; lasts: number[] }>(kept);
    if (known && typeof known.text === 'string' && Array.isArray(known.tokens)) return known;
    const mine = this.queue.then(() => this.askWorker(bytes, rate, model, signal));
    this.queue = mine.catch(() => undefined);
    const m = await mine;
    this.noteSpeed(model, pcm.length / rate, m.ms / 1000);
    const said = { text: m.text.trim(), tokens: m.tokens, times: m.times, lasts: m.lasts };
    try {
      fs.mkdirSync(this.d.cacheDir, { recursive: true });
      fs.writeFileSync(kept, JSON.stringify(said));
    } catch {
      /* heard again next time */
    }
    return said;
  }

  private async askWorker(pcm: Uint8Array, rate: number, model: EarModel, signal: AbortSignal): Promise<Extract<EarsFromWorker, { type: 'heard' }>> {
    if (signal.aborted) throw new Error('Stopped.');
    const w = this.worker(model);
    clearTimeout(w.rest);
    // Stopping ends the process: the model cannot be interrupted in the middle of a piece.
    const stop = () => this.end('Stopped.');
    signal.addEventListener('abort', stop, { once: true });
    try {
      await w.ready;
      const id = this.next++;
      return await new Promise((resolve, reject) => {
        // A minute of patience for each second of sound would be a stuck process.
        const late = setTimeout(() => this.end('Listening on this PC got stuck.'), 90_000 + (pcm.length / 2 / rate) * 20_000);
        const done = <T>(f: (v: T) => void) => (v: T) => {
          clearTimeout(late);
          w.waiting.delete(id);
          f(v);
        };
        w.waiting.set(id, { resolve: done(resolve), reject: done(reject) });
        w.p.postMessage({ type: 'hear', id, rate, pcm });
      });
    } finally {
      signal.removeEventListener('abort', stop);
      if (this.proc === w) {
        w.rest = setTimeout(() => this.end('Resting.'), this.d.restMs ?? 45_000);
        w.rest.unref?.();
      }
    }
  }

  private worker(model: EarModel): NonNullable<PcEars['proc']> {
    if (this.proc?.model === model) return this.proc;
    // One model in memory at a time.
    this.end('Another model is needed.');
    if (!this.d.spawn) throw new Error('Listening on this PC is not available here.');
    const p = this.d.spawn();
    const waiting: NonNullable<PcEars['proc']>['waiting'] = new Map();
    let up: () => void = () => undefined;
    let down: (e: Error) => void = () => undefined;
    const ready = new Promise<void>((resolve, reject) => {
      up = resolve;
      down = reject;
    });
    ready.catch(() => undefined);
    const mine = { model, p, ready, waiting } as NonNullable<PcEars['proc']>;
    this.proc = mine;
    const late = setTimeout(() => fail('The model took too long to start.'), 4 * 60_000);
    const fail = (why: string) => {
      clearTimeout(late);
      down(new Error(why));
      for (const w of [...waiting.values()]) w.reject(new Error(why));
      if (this.proc === mine) this.proc = null;
      p.kill();
    };
    p.onMessage((m) => {
      if (m.type === 'ready') {
        clearTimeout(late);
        up();
      } else if (m.type === 'heard') waiting.get(m.id)?.resolve(m);
      else if (m.id === null) fail(m.error);
      else waiting.get(m.id)?.reject(new Error(m.error));
    });
    p.onExit((code) => {
      if (this.proc === mine) this.d.log.warn('ears.process_ended', { model, code });
      fail('Listening on this PC stopped unexpectedly (often too little free memory). Close other programs and try again.');
    });
    p.postMessage({ type: 'load', model, dir: path.join(this.d.modelsDir, model) });
    return mine;
  }

  /** Ends the process (stopped by the user, or nothing left to hear). */
  private end(why: string): void {
    const w = this.proc;
    if (!w) return;
    this.proc = null;
    clearTimeout(w.rest);
    for (const x of [...w.waiting.values()]) x.reject(new Error(why));
    w.p.kill();
  }

  close(): void {
    this.stopDownload?.abort();
    this.end('Keo is closing.');
  }
}

/** One sound over and over inside a word ("qqqqqqq"), which no one says. */
const BABBLE = /(.{1,3})\1{7,}/iu;

/** The model repeated itself instead of listening on. */
export function isStuck(text: string): boolean {
  if (BABBLE.test(text)) return true;
  const words = text.split(/\s+/).filter(Boolean);
  return words.length >= 12 && dropLoops(words, (w) => w).length < words.length * 0.6;
}

/** A piece of speech in two, at its longest pause near the middle (or right in the middle). */
function halves(g: Span[]): [Span[], Span[]] {
  if (g.length > 1) {
    const middle = (g[0]!.start + g.at(-1)!.end) / 2;
    let cut = 1;
    for (let i = 1; i < g.length; i++) if (Math.abs(g[i]!.start - middle) < Math.abs(g[cut]!.start - middle)) cut = i;
    return [g.slice(0, cut), g.slice(cut)];
  }
  const s = g[0]!;
  const half = (s.start + s.end) / 2;
  return [[{ start: s.start, end: half }], [{ start: half, end: s.end }]];
}

/** The model's word parts with their times, as whole words (a part that starts with a space starts a word). */
export function toWords(tokens: string[], times: number[], lasts: number[], end: number): Word[] {
  const out: Word[] = [];
  // Before some words the space comes as a part of its own.
  let apart = false;
  tokens.forEach((raw, i) => {
    const t = raw.replace(/\u2581/g, ' ');
    const start = times[i]!;
    const stop = Math.min(end, start + Math.max(0.08, lasts[i] ?? 0.08));
    const last = out.at(-1);
    if (!t.trim()) {
      apart = true;
      return;
    }
    const starts = apart || /^\s/.test(t);
    apart = false;
    if (last && !starts) {
      last.text += t;
      // A full stop or comma does not make the word longer.
      if (/[\p{L}\p{N}]/u.test(t)) last.end = Math.max(last.end, stop);
    } else out.push({ text: t.trim(), start, end: stop });
  });
  // A word lasts until about the next one starts: the model marks where a sound begins, not its end.
  out.forEach((w, i) => {
    const next = out[i + 1]?.start ?? end;
    const natural = w.start + Math.min(0.9, 0.12 + w.text.length * 0.065);
    w.end = Math.max(w.start + 0.06, Math.min(next, Math.max(w.end, natural)));
  });
  return out;
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function closed(s: fs.WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    s.once('error', reject);
    s.end(() => resolve());
  });
}
