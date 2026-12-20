import { describe, expect, it } from 'vitest';
import { CallTurns, firstAndRest, HANG_UP, openListen, PcmFramer, type ListenSocket } from '../mobile/src/lib/call';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function turns(o: { busy?: () => 'speaking' | 'thinking' | null; saying?: () => string | null; idleMs?: number } = {}) {
  const cuts: number[] = [];
  const t = new CallTurns({ busy: o.busy ?? (() => null), saying: o.saying ?? (() => null), interrupt: () => cuts.push(1), hearing: () => undefined, graceMs: 20, flushMs: 200, ...(o.idleMs ? { idleMs: o.idleMs } : {}) });
  return { t, cuts };
}

describe('A call on the phone: real-time, like a phone call', () => {
  it('signs in with the first message (never in the address) and passes words back', async () => {
    let sock!: FakeSocket;
    class FakeSocket implements ListenSocket {
      readyState = 0;
      binaryType?: string;
      sent: unknown[] = [];
      onopen: ((ev: unknown) => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      constructor(
        readonly url: string,
        readonly protocols: string[],
      ) {
        // eslint-disable-next-line @typescript-eslint/no-this-alias -- the test keeps the socket it is given
        sock = this;
        setTimeout(() => {
          this.readyState = 1;
          this.onopen?.({});
        }, 1);
      }
      send(d: unknown) {
        this.sent.push(d);
        if (typeof d === 'string' && JSON.parse(d).type === 'auth') setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: 'ready' }) }), 1);
      }
      close() {}
    }
    const heard: string[] = [];
    const line = await openListen({ gatewayUrl: 'https://cloud.test/v1', token: 'tok', WebSocket: FakeSocket, onPartial: (t) => heard.push(`~${t}`), onFinal: (t) => heard.push(t), onEnd: () => heard.push('|'), onClosed: () => undefined });
    expect(sock.url).toBe('wss://cloud.test/v1/listen');
    expect(sock.url).not.toContain('tok');
    expect(JSON.parse(sock.sent[0] as string)).toEqual({ type: 'auth', token: 'tok', language: 'en' });
    line.send(new Uint8Array(3200));
    expect(sock.sent[1]).toBeInstanceOf(Uint8Array);
    sock.onmessage?.({ data: JSON.stringify({ type: 'partial', text: 'hello' }) });
    sock.onmessage?.({ data: JSON.stringify({ type: 'final', text: 'Hello Keo', end: true }) });
    expect(heard).toEqual(['~hello', 'Hello Keo', '|']);
  });

  it('turns the phone’s microphone into 16 kHz mono 100 ms frames, whatever it delivers', () => {
    const frames: Uint8Array[] = [];
    const f = new PcmFramer((x) => frames.push(x));
    // One second of 48 kHz stereo → 10 frames of 1600 samples (3200 bytes).
    const stereo = new Int16Array(48000 * 2).fill(1000);
    for (let i = 0; i < 10; i++) f.push(stereo.slice((i * stereo.length) / 10, ((i + 1) * stereo.length) / 10).buffer, 48000, 2);
    expect(frames.length).toBeGreaterThanOrEqual(9);
    expect(frames.every((x) => x.byteLength === 3200)).toBe(true);
    expect(new Int16Array(frames[0]!.buffer)[5]).toBe(1000);
    // 16 kHz mono passes straight through.
    const g: Uint8Array[] = [];
    const h = new PcmFramer((x) => g.push(x));
    h.push(new Int16Array(3200).buffer, 16000, 1);
    expect(g).toHaveLength(2);
  });

  it('hands a sentence over when you stop; a short pause does not cut it', async () => {
    const { t } = turns();
    const next = t.listen();
    t.finalHeard('Open the');
    t.paused();
    await wait(5);
    t.partialHeard('store');
    t.finalHeard('store please');
    t.paused();
    expect(await next).toEqual({ text: 'Open the store please', reason: 'ok' });
  });

  it('talking over Keo interrupts it; "mm" and "okay" do not; its own voice does not', async () => {
    const said = 'Your website has three pages and a contact form.';
    const a = turns({ busy: () => 'speaking', saying: () => said });
    a.t.partialHeard('okay');
    a.t.partialHeard('mm');
    a.t.partialHeard('three pages');
    expect(a.cuts).toHaveLength(0);
    a.t.partialHeard('no wait');
    expect(a.cuts).toHaveLength(1);
  });

  it('"stop" over Keo only quiets it; "hang up" ends the call', async () => {
    let busy: 'speaking' | null = 'speaking';
    const { t, cuts } = turns({ busy: () => busy, saying: () => 'Reading the whole list now.' });
    t.partialHeard('stop');
    expect(cuts).toHaveLength(1);
    busy = null;
    t.finalHeard('Stop.');
    t.paused();
    await wait(40);
    expect(await Promise.race([t.listen(), wait(50).then(() => 'nothing')])).toBe('nothing');
    expect(HANG_UP.test('Hang up.')).toBe(true);
    expect(HANG_UP.test('Bye Keo')).toBe(true);
    expect(HANG_UP.test('hang up the picture on the wall')).toBe(false);
  });

  it('muted words are not heard; typed words count as said; a long silence ends the call', async () => {
    const { t } = turns({ idleMs: 30 });
    t.setMuted(true);
    t.finalHeard('secret words');
    t.paused();
    await wait(30);
    t.setMuted(false);
    t.typed('open my notes');
    expect(await t.listen()).toEqual({ text: 'open my notes', reason: 'typed' });
    expect(await t.listen()).toEqual({ text: null, reason: 'idle' });
  });

  it('the first sentence is said while the rest is made into speech', () => {
    expect(firstAndRest('Your site is live. It has three pages and a form.')).toEqual(['Your site is live.', 'It has three pages and a form.']);
    expect(firstAndRest('Done.')).toEqual(['Done.', '']);
  });
});
