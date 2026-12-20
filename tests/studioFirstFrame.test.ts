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

class FakeDecoder {
  decodeQueueSize = 0;
  constructor(private readonly o: { output: (f: FakeFrame) => void }) {}
  configure() {}
  decode(c: { timestamp: number }) {
    this.o.output(new FakeFrame(c.timestamp));
  }
  async flush() {}
  close() {}
  static async isConfigSupported() {
    return { supported: true };
  }
}

const g = globalThis as Record<string, unknown>;
beforeEach(() => {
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
});
