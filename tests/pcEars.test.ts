import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PcEarsState } from '../src/shared/domain';
import { wavOf } from '../src/main/studio/captions';
import { EAR_FILES, isStuck, PcEars, toWords, type EarsFromWorker, type EarsProc, type EarsToWorker, type PcEarsDeps } from '../src/main/studio/pcEars';
import { speechLike } from './fakeSpeechSound';
import { tempDir } from './helpers';

const RATE = 8000;
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const BIG = crypto.randomBytes(50_000);
const SMALL = Buffer.from('tokens');
const FILES: PcEarsDeps['files'] = [
  { model: 'quick', name: 'small.txt', url: 'https://models.test/small.txt', bytes: SMALL.length, sha256: sha(SMALL) },
  { model: 'exact', name: 'big.onnx', url: 'https://models.test/big.onnx', bytes: BIG.length, sha256: sha(BIG) },
];
const body = (b: Buffer) => new Response(new Uint8Array(b));

/** The speech process, made up: what it answers for each piece is decided by the test. */
function world(o: Partial<PcEarsDeps> & { hear?: (m: Extract<EarsToWorker, { type: 'hear' }>, model: string) => EarsFromWorker | null; here?: boolean } = {}) {
  const dir = tempDir('keo-ears-');
  const started: string[] = [];
  const killed: string[] = [];
  const heard: number[] = [];
  const states: PcEarsState[] = [];
  const asked: Array<{ url: string; range: string | null }> = [];
  const spawn = (): EarsProc => {
    let model = '';
    let say: (m: EarsFromWorker) => void = () => undefined;
    let exit: (code: number) => void = () => undefined;
    return {
      postMessage: (m) =>
        setTimeout(() => {
          if (m.type === 'load') {
            model = m.model;
            started.push(model);
            return say({ type: 'ready' });
          }
          heard.push(m.pcm.length / 2 / m.rate);
          const r = o.hear ? o.hear(m, model) : ({ type: 'heard', id: m.id, text: 'Hello there.', tokens: [' Hel', 'lo', ' there', '.'], times: [0.1, 0.3, 0.6, 0.9], lasts: [0.1, 0.1, 0.2, 0], ms: 500 } as const);
          if (r) say(r as EarsFromWorker);
          else exit(1);
        }, 0),
      onMessage: (f) => (say = f),
      onExit: (f) => (exit = f),
      kill: () => void killed.push(model),
    };
  };
  const make = () =>
    new PcEars({
      modelsDir: path.join(dir, 'models'),
      cacheDir: path.join(dir, 'heard'),
      spawn,
      changed: (s) => states.push(s),
      audit: () => undefined,
      log: { info: () => undefined, warn: () => undefined },
      files: FILES,
      ...o,
      ...(o.fetch ? { fetch: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => (asked.push({ url, range: init.headers.Range ?? null }), o.fetch!(url, init)) } : {}),
    });
  if (o.here !== false)
    for (const f of FILES!) {
      fs.mkdirSync(path.join(dir, 'models', f.model), { recursive: true });
      fs.writeFileSync(path.join(dir, 'models', f.model, f.name), f.model === 'exact' ? BIG : SMALL);
    }
  return { dir, ears: make(), make, started, killed, heard, states, asked };
}
const talk = (voiced: Array<[number, number]>, seconds: number) => wavOf(speechLike(seconds, voiced, RATE), RATE);
const never = new AbortController().signal;

describe('the speech models', () => {
  it('are fixed copies with a fingerprint each, about 800 MB together', () => {
    expect(EAR_FILES.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//.test(f.url))).toBe(true);
    expect(EAR_FILES.reduce((n, f) => n + f.bytes, 0)).toBe(802_589_092);
  });

  it('download on request, carry on after a break, and are used only when whole', async () => {
    let cut = true;
    const w = world({
      here: false,
      fetch: async (url, init) => {
        if (url.endsWith('small.txt')) return body(SMALL);
        const from = Number(/bytes=(\d+)-/.exec(init.headers.Range ?? '')?.[1] ?? 0);
        if (cut) {
          cut = false;
          return body(BIG.subarray(0, 20_000));
        }
        return new Response(new Uint8Array(BIG.subarray(from)), { status: from ? 206 : 200 });
      },
    });
    expect(w.ears.state()).toMatchObject({ installed: false, phase: 'idle', receivedBytes: 0 });
    await expect(w.ears.hear(talk([[0.2, 1]], 1.5), 'quick', never)).rejects.toThrow(/not here/);
    w.ears.start();
    expect(await w.ears.wait()).toMatchObject({ phase: 'failed', installed: false, receivedBytes: 20_000 + SMALL.length });
    expect(w.ears.state().message).toMatch(/kept/);
    // Keo restarted: the part is still there.
    const again = w.make();
    expect(again.state().receivedBytes).toBe(20_000 + SMALL.length);
    again.start();
    expect(await again.wait()).toMatchObject({ phase: 'done', installed: true });
    expect(w.asked.at(-1)).toEqual({ url: 'https://models.test/big.onnx', range: 'bytes=20000-' });
    expect(fs.readFileSync(path.join(w.dir, 'models', 'exact', 'big.onnx')).equals(BIG)).toBe(true);
    expect(fs.readFileSync(path.join(w.dir, 'models', 'NOTICE.txt'), 'utf8')).toMatch(/Moonshine[\s\S]*NVIDIA[\s\S]*CC BY 4\.0/);
    expect(again.remove()).toMatchObject({ installed: false, receivedBytes: 0 });
    expect(fs.existsSync(path.join(w.dir, 'models', 'exact', 'big.onnx'))).toBe(false);
  });

  it('a file that is not the published one is never used', async () => {
    const w = world({ here: false, fetch: async (url) => body(url.endsWith('small.txt') ? SMALL : crypto.randomBytes(BIG.length)) });
    w.ears.start();
    const s = await w.ears.wait();
    expect(s).toMatchObject({ phase: 'failed', installed: false });
    expect(s.message).toMatch(/not the published one/);
    expect(w.asked.filter((a) => a.url.endsWith('big.onnx'))).toHaveLength(2);
    expect(fs.readdirSync(path.join(w.dir, 'models', 'exact'))).toEqual([]);
  });

  it('pausing keeps what is there; too little space downloads nothing', async () => {
    const w = world({
      here: false,
      fetch: async (url, init) =>
        url.endsWith('small.txt')
          ? body(SMALL)
          : new Response(
              new ReadableStream({
                start(c) {
                  c.enqueue(new Uint8Array(BIG.subarray(0, 9000)));
                  init.signal.addEventListener('abort', () => c.error(new Error('aborted')));
                },
              }),
            ),
    });
    w.ears.start();
    for (let i = 0; i < 200 && w.ears.state().receivedBytes < 9000; i++) await new Promise((r) => setTimeout(r, 5));
    w.ears.pause();
    expect(await w.ears.wait()).toMatchObject({ phase: 'paused', receivedBytes: 9000 + SMALL.length });
    const full = world({ here: false, freeBytes: () => 1e6, fetch: async () => body(SMALL) });
    full.ears.start();
    expect((await full.ears.wait()).message).toMatch(/not enough free space/);
    expect(full.asked).toEqual([]);
  });
});

describe('getting ready by itself', () => {
  it('fetches only the model that is needed, and carries on by itself after a break', async () => {
    let breaks = 2;
    const w = world({
      here: false,
      stallMs: 40,
      fetch: async (url) => {
        if (breaks-- > 0) throw new Error('offline');
        return body(url.endsWith('small.txt') ? SMALL : BIG);
      },
    });
    const said: string[] = [];
    await w.ears.ensure('quick', never, (m) => said.push(m));
    expect(w.ears.installed('quick')).toBe(true);
    expect(w.asked.some((a) => a.url.endsWith('big.onnx'))).toBe(false);
    expect(said.every((m) => /^Getting Keo ready to listen \(only this once\): \d+%$/.test(m))).toBe(true);
    await w.ears.ensure('exact', never, () => undefined);
    expect(w.ears.state().installed).toBe(true);
    await expect(world({ here: false, totalMemory: () => 4e9, fetch: async () => body(SMALL) }).ears.ensure('exact', never, () => undefined)).rejects.toThrow(/too little memory/);
  });

  it('gives up after a few tries, and at once when stopped', async () => {
    const w = world({ here: false, stallMs: 5, fetch: async () => Promise.reject(new Error('offline')) });
    await expect(w.ears.ensure('quick', never, () => undefined)).rejects.toThrow(/connection broke/);
    const stop = new AbortController();
    const slow = world({ here: false, stallMs: 60_000, fetch: async (_url, init) => new Promise((_, no) => init.signal.addEventListener('abort', () => no(new Error('aborted')))) });
    const wait = slow.ears.ensure('quick', stop.signal, () => stop.abort());
    await expect(wait).rejects.toThrow('Stopped.');
    expect((await slow.ears.wait()).phase).toBe('paused');
  });
});

describe('hearing', () => {
  it('gives exact words with their times, and never hears the same sound twice', async () => {
    const w = world();
    const wav = talk([[1, 2.5]], 4);
    const r = await w.ears.hear(wav, 'exact', never);
    expect(r.exact).toBe(true);
    expect(r.words.map((x) => x.text)).toEqual(['Hello', 'there.']);
    // The piece starts a moment before the voice does.
    expect(r.words[0]!.start).toBeGreaterThan(0.8);
    expect(r.words[0]!.start).toBeLessThan(1.3);
    expect(r.words[0]!.end).toBeLessThanOrEqual(r.words[1]!.start);
    expect(await w.make().hear(wav, 'exact', never)).toEqual(r);
    expect(w.heard).toHaveLength(1);
  });

  it('the quick model’s words are spread over the speech, and said to be so', async () => {
    const w = world({ hear: (m) => ({ type: 'heard', id: m.id, text: 'one two three four', tokens: [], times: [], lasts: [], ms: 1000 }) });
    const r = await w.ears.hear(talk([[1, 5]], 6), 'quick', never);
    expect(r).toMatchObject({ exact: false, text: 'one two three four' });
    expect(r.words[0]!.start).toBeGreaterThan(0.8);
    expect(r.words.at(-1)!.end).toBeLessThan(5.3);
    // How fast this PC is, for "about … left".
    expect(w.ears.speeds().quick).toBeGreaterThan(3);
    expect(w.make().speeds().quick).toBe(w.ears.speeds().quick);
  });

  it('a model stuck on one sound hears that part again in two halves', async () => {
    const w = world({ hear: (m) => ({ type: 'heard', id: m.id, text: m.pcm.length / 2 / m.rate > 6 ? `so for the website q${'q'.repeat(60)}` : 'keo can do it', tokens: [], times: [], lasts: [], ms: 100 }) });
    const r = await w.ears.hear(talk([[0.5, 9.5]], 10), 'quick', never);
    expect(w.heard).toHaveLength(3);
    expect(r.text).toBe('keo can do it keo can do it');
    expect([isStuck('no, no, no'), isStuck('ha ha ha'), isStuck('we can build it in 1000000 ways'), isStuck('qqqqqqqqqqqq'), isStuck('the um the um the um the um the um the um the um')]).toEqual([false, false, false, true, true]);
  });

  it('keeps one model in memory, gives it back when it rests, and says why when it dies', async () => {
    const w = world({ restMs: 20 });
    await w.ears.hear(talk([[0.2, 1.4]], 2), 'quick', never);
    await w.ears.hear(talk([[0.3, 1.5]], 2), 'exact', never);
    expect([w.started, w.killed]).toEqual([['quick', 'exact'], ['quick']]);
    await new Promise((r) => setTimeout(r, 80));
    expect(w.killed).toEqual(['quick', 'exact']);
    const dead = world({ hear: () => null });
    await expect(dead.ears.hear(talk([[0.2, 1.4]], 2), 'exact', never)).rejects.toThrow(/too little free memory/);
  });

  it('stopping ends it at once, in the middle of a piece too', async () => {
    const stop = new AbortController();
    const w = world({ hear: (m) => (setTimeout(() => stop.abort(), 5), { type: 'failed', id: -m.id, error: '' }) });
    await expect(w.ears.hear(talk([[0.2, 1.4]], 2), 'exact', stop.signal)).rejects.toThrow('Stopped.');
    expect(w.killed).toEqual(['exact']);
  });

  it('puts word parts together, with ends that never run into the next word', () => {
    const words = toWords([' H', 'i', ',', ' I', "'", 'm', ' Em', 'manuel', '.'], [0.24, 0.4, 0.56, 0.72, 0.8, 0.96, 1.04, 1.2, 1.9], [0.1, 0.1, 0.1, 0.08, 0.08, 0.08, 0.1, 0.3, 0.1], 3);
    expect(words.map((w) => w.text)).toEqual(['Hi,', "I'm", 'Emmanuel.']);
    for (let i = 1; i < words.length; i++) expect(words[i - 1]!.end).toBeLessThanOrEqual(words[i]!.start);
    expect(words[2]!.end).toBeLessThan(2);
    // A space that comes on its own still parts two words.
    expect(toWords([' of', ' ', 'Q', 'EI', '.'], [0.1, 0.3, 0.3, 0.5, 0.7], [], 1).map((w) => w.text)).toEqual(['of', 'QEI.']);
  });
});
