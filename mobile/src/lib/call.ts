/**
 * A call with Keo on the phone, the parts that are not the screen: the microphone streamed to Keo
 * Cloud's live listening (the same as Live mode and calls on the PC), hearing when the user has
 * finished a sentence, and talking over Keo to interrupt it. Pure; tested.
 */

export interface ListenSocket {
  readonly readyState: number;
  binaryType?: string;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface ListenHandlers {
  onPartial(text: string): void;
  onFinal(text: string): void;
  /** The person paused. */
  onEnd(): void;
  /** Listening stopped (the connection dropped or was refused). */
  onClosed(reason: string | null): void;
}

export interface ListenLine {
  /** 16 kHz, 16-bit little-endian mono PCM. */
  send(pcm: Uint8Array): void;
  stop(): void;
}

/**
 * Opens Keo Cloud's live listening. The sign-in is the first message on the socket, never in the
 * address, so it stays out of logs.
 */
export function openListen(o: { gatewayUrl: string; token: string; language?: string; WebSocket: new (url: string, protocols: string[]) => ListenSocket } & ListenHandlers): Promise<ListenLine> {
  const ws = new o.WebSocket(`${o.gatewayUrl.replace(/^http/, 'ws')}/listen`, ['keo-listen']);
  ws.binaryType = 'arraybuffer';
  let ready = false;
  let closed = false;
  const pending: Uint8Array[] = [];
  const close = (reason: string | null) => {
    if (closed) return;
    closed = true;
    o.onClosed(reason);
  };
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      reject(new Error('Keo Cloud did not answer. Check your internet connection.'));
      try {
        ws.close();
      } catch {
        /* closed */
      }
    }, 15_000);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: o.token, language: o.language ?? 'en' }));
    ws.onerror = () => {
      if (!ready) {
        clearTimeout(t);
        reject(new Error('Keo could not reach Keo Cloud. Check your internet connection.'));
      }
    };
    ws.onclose = (e) => {
      if (!ready) {
        clearTimeout(t);
        reject(new Error(e.reason || 'Keo Cloud refused live listening. Sign in again, or check your plan.'));
      } else close(e.reason || null);
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      let m: { type?: string; text?: string; end?: boolean; message?: string };
      try {
        m = JSON.parse(e.data) as typeof m;
      } catch {
        return;
      }
      if (m.type === 'ready') {
        ready = true;
        clearTimeout(t);
        for (const p of pending.splice(0)) ws.send(p);
        resolve({
          send: (pcm) => {
            if (closed) return;
            if (ws.readyState === 1) ws.send(pcm);
            else pending.push(pcm);
          },
          stop: () => {
            closed = true;
            try {
              ws.send(JSON.stringify({ type: 'stop' }));
              ws.close(1000, 'done');
            } catch {
              /* closed */
            }
          },
        });
      } else if (m.type === 'partial' && m.text) o.onPartial(m.text);
      else if (m.type === 'final') {
        if (m.text) o.onFinal(m.text);
        if (m.end) o.onEnd();
      } else if (m.type === 'error') {
        if (!ready) {
          clearTimeout(t);
          reject(new Error(m.message ?? 'Live listening was refused.'));
        } else close(m.message ?? 'Listening stopped.');
      } else if (m.type === 'closed') close(null);
    };
  });
}

/**
 * The phone's microphone as Keo Cloud wants it: 16 kHz mono 16-bit PCM in 100 ms frames, whatever
 * rate and channels the phone delivers.
 */
export class PcmFramer {
  private buf: number[] = [];
  /** Where the next output sample falls in the input (for resampling across buffers). */
  private pos = 0;
  private last = 0;

  constructor(private readonly out: (frame: Uint8Array) => void) {}

  /** One buffer from the microphone (int16 little-endian, interleaved channels). */
  push(data: ArrayBuffer, sampleRate: number, channels: number): void {
    const s = new Int16Array(data);
    const ch = Math.max(1, channels);
    const n = Math.floor(s.length / ch);
    const step = sampleRate / 16000;
    const mono = (i: number) => {
      if (i < 0) return this.last;
      let v = 0;
      for (let c = 0; c < ch; c++) v += s[i * ch + c]!;
      return v / ch;
    };
    while (this.pos < n - 1 || (step === 1 && this.pos < n)) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      const a = mono(i);
      const b = i + 1 < n ? mono(i + 1) : a;
      this.buf.push(Math.round(a + (b - a) * f));
      this.pos += step;
    }
    this.pos -= n;
    this.last = n ? mono(n - 1) : this.last;
    while (this.buf.length >= 1600) {
      const frame = Int16Array.from(this.buf.splice(0, 1600));
      this.out(new Uint8Array(frame.buffer));
    }
  }

  /** How loud the last buffer was, 0..1 (for the screen). */
  static level(data: ArrayBuffer): number {
    const s = new Int16Array(data);
    if (!s.length) return 0;
    let sum = 0;
    for (let i = 0; i < s.length; i++) sum += (s[i]! / 32768) ** 2;
    return Math.min(1, Math.sqrt(sum / s.length) * 6);
  }
}

export type Heard = { text: string | null; reason: string };

/** Sounds that mean "I am listening", not "stop". */
const FILLER = /^(mm+|hmm+|uh+|um+|ah+|oh|ok(ay)?|yeah|yes|yep|right|sure|alright|uh[- ]?huh|mhm|i see|got it|cool|nice|great)$/i;
/** Said over Keo: stop talking, nothing more. */
const HUSH = /^(stop|wait|hold on|hang on|pause|shush|quiet|enough|ok(ay)? stop|stop (it|talking)|be quiet|keo stop|keo wait)$/i;
/** Saying one of these on a call ends it. */
export const HANG_UP = /^\W*(hang up|end (the )?call|stop the call|bye( bye)?( keo)?|goodbye( keo)?|that'?s all( for now)?)\W*$/i;

const words = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').split(/\s+/).filter(Boolean);
const bare = (t: string) => words(t).join(' ');

export interface CallTurnsDeps {
  /** What Keo is doing: talking over it interrupts it. */
  busy(): 'speaking' | 'thinking' | null;
  /** What Keo is saying now (its own voice comes back through the phone's microphone). */
  saying(): string | null;
  interrupt(): void;
  /** The user's words while they talk (a live caption). */
  hearing(text: string): void;
  graceMs?: number;
  flushMs?: number;
  idleMs?: number;
}

/**
 * Turn-taking on a call: words come in as the user talks; a sentence is handed over when they stop
 * (a short pause mid-sentence does not cut it). Two real words while Keo talks or works interrupt it;
 * "mm" or "okay" do not, and Keo's own voice coming back is ignored.
 */
export class CallTurns {
  private finals: string[] = [];
  private partial = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private waiter: ((h: Heard) => void) | null = null;
  private ready: Heard[] = [];
  private muted = false;
  private cutIn = false;
  private lastSaid: { words: Set<string>; until: number } | null = null;

  constructor(private readonly d: CallTurnsDeps) {}

  partialHeard(text: string): void {
    if (this.muted) return;
    this.partial = text;
    this.clear();
    this.d.hearing([...this.finals, text].join(' '));
    this.maybeCutIn([...this.finals, text].join(' '));
  }

  finalHeard(text: string): void {
    if (this.muted) return;
    this.finals.push(text);
    this.partial = '';
    this.d.hearing(this.finals.join(' '));
    this.maybeCutIn(this.finals.join(' '));
    this.schedule(this.d.flushMs ?? 2500);
  }

  paused(): void {
    if (this.finals.length || this.partial) this.schedule(this.d.graceMs ?? 700);
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (m) {
      this.clear();
      this.finals = [];
      this.partial = '';
      this.d.hearing('');
    }
  }

  typed(text: string): void {
    const t = text.trim();
    if (!t) return;
    if (this.d.busy()) this.d.interrupt();
    this.deliver({ text: t, reason: 'typed' });
  }

  /** Listening stopped for good (the call ended, or the connection could not be opened again). */
  close(reason: string): void {
    this.clear();
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const w = this.waiter;
    this.waiter = null;
    w?.({ text: null, reason });
  }

  listen(): Promise<Heard> {
    const next = this.ready.shift();
    if (next) return Promise.resolve(next);
    return new Promise((resolve) => {
      this.waiter?.({ text: null, reason: 'cancelled' });
      this.waiter = resolve;
      if (this.idle) clearTimeout(this.idle);
      this.idle = setTimeout(() => {
        if (this.waiter !== resolve) return;
        this.waiter = null;
        resolve({ text: null, reason: 'idle' });
      }, this.d.idleMs ?? 10 * 60_000);
    });
  }

  private maybeCutIn(text: string): void {
    const busy = this.d.busy();
    if (busy === 'speaking') this.noteSaying();
    if (!busy || this.cutIn) return;
    const b = bare(text);
    const n = words(text).length;
    if (!b || FILLER.test(b)) return;
    // No echo cancelling on the phone: one word could be Keo's own voice, so it takes two (or a clear "stop").
    if (!HUSH.test(b) && n < 2) return;
    if (this.isEcho(text)) return;
    this.cutIn = true;
    this.d.interrupt();
  }

  private noteSaying(): void {
    const s = this.d.saying();
    if (s) this.lastSaid = { words: new Set(words(s)), until: Date.now() + 1500 + s.length * 80 };
  }

  /**
   * Keo's own words coming back through the phone's speaker. The phone does not cancel its echo, so
   * while Keo talks this is stricter than on the PC: two words are enough to tell.
   */
  private isEcho(text: string): boolean {
    if (this.d.busy() === 'speaking') this.noteSaying();
    const e = this.lastSaid;
    if (!e || Date.now() > e.until) return false;
    const w = words(text);
    if (w.length < 2) return false;
    return w.filter((x) => e.words.has(x)).length / w.length >= 0.6;
  }

  private schedule(ms: number): void {
    this.clear();
    this.timer = setTimeout(() => this.flush(), ms);
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private flush(): void {
    this.clear();
    const text = [...this.finals, this.partial].join(' ').replace(/\s+/g, ' ').trim();
    this.finals = [];
    this.partial = '';
    const cut = this.cutIn;
    this.cutIn = false;
    this.d.hearing('');
    if (!text || this.isEcho(text)) return;
    const b = bare(text);
    if ((cut && HUSH.test(b)) || (FILLER.test(b) && this.d.busy())) return;
    this.deliver({ text, reason: 'ok' });
  }

  private deliver(h: Heard): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const w = this.waiter;
    this.waiter = null;
    if (w) return w(h);
    this.ready.push(h);
    if (this.ready.length > 3) this.ready.shift();
  }
}

/** A reply split so the first sentence can be said while the rest is still being made into speech. */
export function firstAndRest(text: string): [string, string] {
  const m = /^(.{8,220}?[.!?])\s+(\S[\s\S]*)$/.exec(text.trim());
  return m ? [m[1]!, m[2]!] : [text.trim(), ''];
}
