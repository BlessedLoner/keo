import type { LiveHandlers, LiveSession } from './liveSpeech';
import { turnGraceMs } from './turnEnd';

/**
 * The ear of a call with Keo: the microphone streams the whole call (like a phone call), words come
 * back as the person talks, and a sentence is handed over as soon as they stop — no button to start
 * or stop recording. Talking while Keo speaks or works interrupts it (a short "mm" or "okay" does not,
 * and neither does Keo's own voice coming back through the microphone).
 */
export interface CallEarDeps {
  speech: { start(o: { language?: string; hints?: string[] } & LiveHandlers): Promise<LiveSession> };
  /** Names to listen for (the user's name, apps, names just said): read each time the line opens. */
  hints?: () => string[];
  /** What Keo is doing now: talking over it interrupts it. */
  busy(): 'speaking' | 'thinking' | null;
  /** What Keo is saying now (its voice may come back through the microphone). */
  saying(): string | null;
  /** The person started talking over Keo. */
  interrupt(): void;
  /** Their words so far, while they talk (a live caption). */
  hearing(text: string): void;
  log: { info(e: string, d?: Record<string, unknown>): void; warn(e: string, d?: Record<string, unknown>): void };
  /** Wait after the speech service reports a pause before the sentence counts as finished. */
  graceMs?: number;
  /** When words came but no pause was reported, they count as finished after this long. */
  flushMs?: number;
  /** A silent call ends after this long. */
  idleMs?: number;
}

export type Heard = { text: string | null; reason: string };

/** Sounds that mean "I am listening", not "stop". */
const FILLER = /^(mm+|hmm+|uh+|um+|ah+|oh|ok(ay)?|yeah|yes|yep|right|sure|alright|uh[- ]?huh|mhm|i see|got it|cool|nice|great)$/i;
/** Said over Keo: stop talking, nothing more. */
const HUSH = /^(stop|wait|hold on|hang on|pause|shush|quiet|enough|ok(ay)? stop|stop (it|talking)|be quiet|keo stop|keo wait)$/i;

const words = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').split(/\s+/).filter(Boolean);
const bare = (t: string) => words(t).join(' ');

export class CallEar {
  private session: LiveSession | null = null;
  private language = 'en';
  private finals: string[] = [];
  private partial = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waiter: ((h: Heard) => void) | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private ready: Heard[] = [];
  private muted = false;
  /** The person talked over Keo during this sentence (and what Keo was doing then). */
  private cutIn = false;
  private cutWhile: 'speaking' | 'thinking' | null = null;
  /** The last sentence handed over, and when (more words right after it while Keo thinks belong to it). */
  private lastTurn: { text: string; at: number } | null = null;
  /** Keo's last words, with when it stopped saying them (its echo can arrive a moment later). */
  private lastSaid: { words: Set<string>; until: number } | null = null;
  private restarting: Promise<boolean> | null = null;

  constructor(private readonly d: CallEarDeps) {}

  get active(): boolean {
    return !!this.session;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  async start(language = 'en'): Promise<void> {
    if (this.session) return;
    this.language = language;
    this.finals = [];
    this.partial = '';
    this.ready = [];
    this.muted = false;
    this.cutIn = false;
    this.session = await this.open();
  }

  private open(): Promise<LiveSession> {
    let hints: string[];
    try {
      hints = this.d.hints?.() ?? [];
    } catch {
      hints = [];
    }
    return this.d.speech.start({
      language: this.language,
      ...(hints.length ? { hints } : {}),
      onPartial: (t) => this.onPartial(t),
      onFinal: (t) => this.onFinal(t),
      // A sentence that sounds finished is answered at once; one that stops on "and…" waits longer.
      onEnd: () => this.schedule(turnGraceMs([...this.finals, this.partial].join(' '), this.d.graceMs ?? 700)),
      onError: (m) => this.d.log.warn('call.ear_error', { message: m.slice(0, 120) }),
      onClosed: () => {
        // The speech service closed mid-call: open it again at the next listen.
        if (this.session) this.session = null;
        this.restarting = null;
      },
    });
  }

  async stop(): Promise<void> {
    const s = this.session;
    this.session = null;
    this.clear();
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.waiter?.({ text: null, reason: 'cancelled' });
    this.waiter = null;
    this.ready = [];
    this.finals = [];
    this.partial = '';
    await s?.stop().catch(() => 0);
  }

  /** 16 kHz, 16-bit mono PCM from the window that holds the microphone. */
  audio(pcm: Uint8Array): void {
    if (this.muted) return;
    this.session?.send(pcm);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      // Half a sentence is dropped, never sent later out of context.
      this.clear();
      this.finals = [];
      this.partial = '';
      this.d.hearing('');
    }
  }

  /** A sentence typed during the call: it counts as said. */
  typed(text: string): void {
    const t = text.trim();
    if (!t) return;
    if (this.d.busy()) this.d.interrupt();
    this.deliver({ text: t, reason: 'typed' });
  }

  /** The next thing the person says. A silent call ends after a long while ("idle"). */
  async listen(): Promise<Heard> {
    const next = this.ready.shift();
    if (next) return next;
    if (!this.session) {
      const ok = await (this.restarting ??= this.open().then(
        (s) => ((this.session = s), true),
        (e: Error) => (this.d.log.warn('call.ear_reopen_failed', { error: e.message.slice(0, 120) }), false),
      ));
      this.restarting = null;
      if (!ok) return { text: null, reason: 'error' };
    }
    return new Promise<Heard>((resolve) => {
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

  private onPartial(text: string): void {
    if (this.muted) return;
    this.partial = text;
    // Still talking: the sentence is not finished yet.
    this.clear();
    this.d.hearing([...this.finals, text].join(' '));
    this.maybeCutIn([...this.finals, text].join(' '), false);
  }

  private onFinal(text: string): void {
    if (this.muted) return;
    this.finals.push(text);
    this.partial = '';
    this.d.hearing(this.finals.join(' '));
    this.maybeCutIn(this.finals.join(' '), true);
    this.schedule(this.d.flushMs ?? 2500);
  }

  /** Talking over Keo: two real words (or a clear "stop") interrupt it; "mm" or "okay" do not. */
  private maybeCutIn(text: string, final: boolean): void {
    const busy = this.d.busy();
    if (busy === 'speaking') this.noteSaying();
    if (!busy || this.cutIn) return;
    const b = bare(text);
    const n = words(text).length;
    if (!b || FILLER.test(b)) return;
    if (!HUSH.test(b) && n < 2 && !(final && n >= 1)) return;
    if (this.isEcho(text)) return;
    this.cutIn = true;
    this.cutWhile = busy;
    this.d.log.info('call.interrupted', { while: busy, words: n });
    this.d.interrupt();
  }

  private noteSaying(): void {
    const s = this.d.saying();
    if (s) this.lastSaid = { words: new Set(words(s)), until: Date.now() + 1500 + s.length * 80 };
  }

  /** Keo's own words coming back through the speakers. */
  private isEcho(text: string): boolean {
    if (this.d.busy() === 'speaking') this.noteSaying();
    const e = this.lastSaid;
    if (!e || Date.now() > e.until) return false;
    const w = words(text);
    if (w.length < 3) return false;
    return w.filter((x) => e.words.has(x)).length / w.length >= 0.7;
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
    const cutWhile = this.cutWhile;
    this.cutIn = false;
    this.cutWhile = null;
    this.d.hearing('');
    if (!text) return;
    if (this.isEcho(text)) {
      this.d.log.info('call.echo_ignored', { words: words(text).length });
      return;
    }
    const b = bare(text);
    // "Stop" said over Keo only stops it talking; a bare "mm" is not a turn.
    if ((cut && HUSH.test(b)) || FILLER.test(b) && this.d.busy()) return;
    // Keo started on a sentence and the person went on talking before it answered ("Book a table." …
    // "for four at eight"): the answer that was stopped is asked again with all their words.
    const prev = this.lastTurn;
    const whole = cut && cutWhile === 'thinking' && prev && Date.now() - prev.at < 8000 ? `${prev.text} ${text}` : text;
    this.deliver({ text: whole, reason: 'ok' });
  }

  private deliver(h: Heard): void {
    if (h.text) this.lastTurn = { text: h.text, at: Date.now() };
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const w = this.waiter;
    this.waiter = null;
    if (w) return w(h);
    // Said while Keo was busy: it is the next turn (the latest few only).
    this.ready.push(h);
    if (this.ready.length > 3) this.ready.shift();
  }
}
