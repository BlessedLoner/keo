import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Many phone videos store their first frame a little after 0:00. The export asked for the frame at
 * 0:00 and got nothing (a black first frame); it now shows that first frame.
 */
vi.mock('../src/renderer/src/lib/api', () => ({
  invoke: async (channel: string, input: { from?: number }) => {
    if (channel === 'studio:videoTrack') return { codec: 'avc1.42001f', samples: 6, rotation: 0 };
    if (channel === 'studio:videoSamples') {
      const from = input.from ?? 0;
      // Frames every 1/30 s, the first one at 0.066 s.
      const samples = Array.from({ length: Math.max(0, 6 - from) }, (_, k) => ({ key: from + k === 0, time: 0.066 + (from + k) / 30, duration: 1 / 30, data: new Uint8Array([1]) }));
      return { from, samples };
    }
    throw new Error(`unexpected ${channel}`);
  },
  subscribe: () => () => undefined,
}));

class FakeFrame {
  closed = false;
  constructor(readonly timestamp: number) {}
  close() {
    this.closed = true;
  }
}

/** How many decoders still stop by themselves (as a busy graphics card's does), and how each was set up. */
let stops = 0;
const setups: string[] = [];

class FakeDecoder {
  decodeQueueSize = 0;
  state = 'unconfigured';
  constructor(private readonly o: { output: (f: FakeFrame) => void; error: (e: Error) => void }) {}
  configure(c: { hardwareAcceleration: string }) {
    this.state = 'configured';
    setups.push(c.hardwareAcceleration);
  }
  decode(c: { timestamp: number }) {
    if (this.state === 'closed') throw new Error("Cannot call 'decode' on a closed codec.");
    if (stops > 0 && c.timestamp > 100_000) {
      stops--;
      this.state = 'closed';
      this.o.error(new Error('Decoding error.'));
      return;
    }
    this.o.output(new FakeFrame(c.timestamp));
  }
  async flush() {}
  close() {
    if (this.state === 'closed') throw new Error("Cannot call 'close' on a closed codec.");
    this.state = 'closed';
  }
  static async isConfigSupported() {
    return { supported: true };
  }
}

const g = globalThis as Record<string, unknown>;
beforeEach(() => {
  stops = 0;
  setups.length = 0;
  g.VideoDecoder = FakeDecoder;
  g.EncodedVideoChunk = class {
    constructor(readonly o: { timestamp: number }) {
      Object.assign(this, o);
    }
  };
});
afterEach(() => {
  delete g.VideoDecoder;
  delete g.EncodedVideoChunk;
});

describe('Studio export: the first frame', () => {
  it('a video whose first frame is stored after 0:00 still shows it at 0:00 (never a black frame)', async () => {
    // Window code: loaded by name so the main-process typecheck does not take in browser types.
    const where = '../src/renderer/src/studio/media';
    const { ClipDecoder } = (await import(/* @vite-ignore */ where)) as { ClipDecoder: { open(p: string, a: string): Promise<{ frameAt(t: number): Promise<unknown> } | null> } };
    const d = (await ClipDecoder.open('p1', 'a1'))!;
    const first = (await d.frameAt(0)) as unknown as FakeFrame | null;
    expect(first).not.toBeNull();
    expect(first!.timestamp).toBe(66_000);
    // Later times still get the frame showing then.
    const later = (await d.frameAt(0.066 + 2 / 30 + 0.001)) as unknown as FakeFrame;
    expect(later.timestamp).toBe(Math.round((0.066 + 2 / 30) * 1e6));
  });

  it('a decoder that stops part way is started again, and says why when it never works', async () => {
    const where = '../src/renderer/src/studio/media';
    const { ClipDecoder } = (await import(/* @vite-ignore */ where)) as { ClipDecoder: { open(p: string, a: string): Promise<{ frameAt(t: number): Promise<unknown>; close(): void } | null> } };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const at = 0.066 + 3 / 30 + 0.001;
    stops = 2;
    const d = (await ClipDecoder.open('p1', 'a1'))!;
    expect(((await d.frameAt(at)) as FakeFrame).timestamp).toBe(Math.round((0.066 + 3 / 30) * 1e6));
    // The graphics card first, then the processor.
    expect(setups).toEqual(['no-preference', 'prefer-software', 'prefer-software']);
    d.close();
    // The real reason, not "cannot close a closed codec"; and closing after it is no error.
    stops = 99;
    const bad = (await ClipDecoder.open('p1', 'a1'))!;
    await expect(bad.frameAt(at)).rejects.toThrow('Decoding error.');
    expect(() => bad.close()).not.toThrow();
  });
});
