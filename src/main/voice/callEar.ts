import { EchoGuard } from '../../shared/echo';
import type { LiveSession } from './liveSpeech';
import type { SteadyHandlers } from './steadySpeech';
import { turnGraceMs } from './turnEnd';

/**
 * The ear of a call with Keo: the microphone streams the whole call (like a phone call), words come
 * back as the person talks, and a sentence is handed over as soon as they stop — no button to start
 * or stop recording. Talking while Keo speaks or works interrupts it (a short "mm" or "okay" does not,
 * and neither does Keo's own voice coming back through the microphone).
 */
export interface CallEarDeps {
  speech: { start(o: { language?: string; hints?: string[] } & SteadyHandlers): Promise<LiveSession> };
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
  /** The line to Keo Cloud dropped and is being opened again (true), or is back (false). */
  reconnecting?(on: boolean): void;
  log: { info(e: string, d?: Record<string, unknown>): void; warn(e: string, d?: Record<string, unknown>): void };
  /** Wait after the speech service reports a pause before the sentence counts as finished. */
  graceMs?: number;
  /** When words came but no pause was reported, they count as finished after this long. */
  flushMs?: number;
  /** A silent call ends after this long. */
  idleMs?: number;
  /** No sound at all from the microphone for this long: it is gone (default 12 s). */
  micMs?: number;
}

export type Heard = { text: string | null; reason: string };

/** Sounds that mean "I am listening", not "stop". */
const FILLER = /^(mm+|hmm+|uh+|um+|ah+|oh|ok(ay)?|yeah|yes|yep|right|sure|alright|uh[- ]?huh|mhm|i see|got it|cool|nice|great)$/i;
/** Said when a call can no longer hear the user. */
export const LINE_LOST = 'I lost the connection and could not get it back, so I will end the call. Check the internet, then call me again.';
export const MIC_LOST = 'I am not getting any sound from your microphone, so I will end the call. Check that it is plugged in and allowed, then call me again.';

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
  /** Why nothing can be heard any more (the call ends with it). */
  private gone: string | null = null;
  /** When the words being heard now began (what Keo said since then may be mixed into them). */
  private from = 0;
  /** Everything Keo says is told to this, as it starts and stops. */
  readonly echo = new EchoGuard();
  private restarting: Promise<boolean> | null = null;
  /** Which line's words count (a late word from an ended call never reaches the next one). */
  private lineNo = 0;
  /** When the microphone last sent anything, and how often in a row it had not. */
  private soundAt = 0;
  private micWatch: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly d: CallEarDeps) {}

  get active(): boolean {
    return !!this.session;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  async start(language = 'en'): Promise<void> {
    if (this.session) return;
    this.gone = null;
    this.language = language;
    this.finals = [];
    this.partial = '';
    this.ready = [];
    this.muted = false;
    this.cutIn = false;
    this.session = await this.open();
    this.soundAt = Date.now();
    const limit = this.d.micMs ?? 12_000;
    let misses = 0;
    if (this.micWatch) clearInterval(this.micWatch);
    this.micWatch = setInterval(() => {
      // Twice in a row: right after the PC wakes from sleep the first look is always late.
      misses = Date.now() - this.soundAt > limit ? misses + 1 : 0;
      if (misses >= 2) this.fail(MIC_LOST);
    }, Math.max(20, limit / 4));
    (this.micWatch as { unref?: () => void }).unref?.();
  }

  /** Nothing more can be heard: whoever waits for the user is told why (the call says it and ends). */
  fail(reason: string): void {
    this.d.log.warn('call.cannot_hear', { why: reason === MIC_LOST ? 'microphone' : 'line' });
    if (this.micWatch) clearInterval(this.micWatch);
    this.micWatch = null;
    const s = this.session;
    this.session = null;
    this.gone = reason;
    void s?.stop().catch(() => 0);
    const w = this.waiter;
    this.waiter = null;
    w?.({ text: null, reason });
  }

  private open(): Promise<LiveSession> {
    let hints: string[];
    try {
      hints = this.d.hints?.() ?? [];
    } catch {
      hints = [];
    }
    const no = ++this.lineNo;
    const mine = () => no === this.lineNo;
    return this.d.speech.start({
      language: this.language,
      ...(hints.length ? { hints } : {}),
      onPartial: (t) => mine() && this.onPartial(t),
      onFinal: (t) => mine() && this.onFinal(t),
      // A sentence that sounds finished is answered at once; one that stops on "and…" waits longer.
      onEnd: () => mine() && this.schedule(turnGraceMs([...this.finals, this.partial].join(' '), this.d.graceMs ?? 700)),
      onError: (m) => this.d.log.warn('call.ear_error', { message: m.slice(0, 120) }),
      onReconnecting: (on) => {
        if (!mine()) return;
        this.d.log.info('call.line', { reconnecting: on });
        this.d.reconnecting?.(on);
        // What was heard before the line dropped still counts: no more of that sentence is coming.
        if (on && (this.finals.length || this.partial)) this.schedule(this.d.graceMs ?? 700);
      },
      onLost: () => mine() && this.fail(LINE_LOST),
      onClosed: () => {
        if (!mine()) return;
        this.session = null;
        this.restarting = null;
      },
    });
  }

  async stop(): Promise<void> {
    const s = this.session;
    this.session = null;
    this.lineNo++;
    if (this.micWatch) clearInterval(this.micWatch);
    this.micWatch = null;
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
    this.soundAt = Date.now();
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
    if (this.gone) return { text: null, reason: this.gone };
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
    this.began();
    this.partial = text;
    // Still talking: the sentence is not finished yet.
    this.clear();
    this.d.hearing([...this.finals, text].join(' '));
    this.maybeCutIn([...this.finals, text].join(' '), false);
  }

  private onFinal(text: string): void {
    if (this.muted) return;
    this.began();
    this.finals.push(text);
    this.partial = '';
    this.d.hearing(this.finals.join(' '));
    this.maybeCutIn(this.finals.join(' '), true);
    this.schedule(this.d.flushMs ?? 2500);
  }

  /** Talking over Keo: two real words (or a clear "stop") interrupt it; "mm" or "okay" do not. */
  private maybeCutIn(text: string, final: boolean): void {
    const busy = this.d.busy();
    this.echo.saying(this.d.saying());
    if (!busy || this.cutIn) return;
    const own = this.echo.clean(text, this.from);
    const b = bare(own);
    const n = words(own).length;
    if (!b || FILLER.test(b)) return;
    if (!HUSH.test(b) && n < 2 && !(final && n >= 1)) return;
    this.cutIn = true;
    this.cutWhile = busy;
    this.d.log.info('call.interrupted', { while: busy, words: n });
    this.d.interrupt();
  }

  private began(): void {
    if (this.finals.length || this.partial) return;
    this.echo.saying(this.d.saying());
    this.from = Date.now();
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
    const heard = [...this.finals, this.partial].join(' ').replace(/\s+/g, ' ').trim();
    this.echo.saying(this.d.saying());
    const text = this.echo.clean(heard, this.from);
    this.finals = [];
    this.partial = '';
    const cut = this.cutIn;
    const cutWhile = this.cutWhile;
    this.cutIn = false;
    this.cutWhile = null;
    this.d.hearing('');
    if (text !== heard) this.d.log.info('call.echo_ignored', { words: words(heard).length - words(text).length });
    if (!text) return;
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
