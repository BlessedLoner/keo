/**
 * Live mode: Keo works WHILE the user talks. Their words stream in (live listening); each finished
 * instruction becomes one fast step ("click the red button" → computer.quick in about a second) or,
 * when it is more than a step, goes to Keo's full agent. Instructions queue up in order while the user
 * keeps talking; when they speak over Keo, Keo stops talking and listens; "wait" pauses the queue,
 * "carry on" resumes it, "stop live" ends it. Anything that sends, posts, pays, deletes or submits
 * waits for a spoken "yes" to that exact action.
 */
import { effectOf, parseLive, type LiveCommand } from './liveCommands';
import type { LiveSession, LiveSpeech } from './liveSpeech';

export type LiveState = 'off' | 'starting' | 'listening' | 'working' | 'waiting_yes' | 'paused';

export interface LiveView {
  active: boolean;
  state: LiveState;
  /** What the user is saying right now (partial) or said last. */
  heard: string;
  /** What Keo did last, in a few words. */
  last: string | null;
  /** Instructions waiting their turn. */
  queue: string[];
  error: string | null;
}

export interface LiveRunResult {
  ok: boolean;
  result: unknown;
  error: string | null;
  /** The error's code (e.g. needs_approval). */
  code?: string | null;
}

export interface LiveModeDeps {
  speech: Pick<LiveSpeech, 'start'>;
  /** Words on the screen and the user's apps, for the speech service. */
  hints(): Promise<string[]>;
  /** Runs one tool as the user's own spoken instruction (approved: the user said yes to this action). */
  run(capabilityId: string, input: unknown, o: { approved: boolean }): Promise<LiveRunResult>;
  /**
   * A sentence the reader did not recognise, mapped onto one step by a small fast model that knows the
   * user's apps and the words on the screen ("opening the pad" → open Notepad); null: more than a step.
   */
  interpret?(text: string, hints: string[]): Promise<LiveCommand | null>;
  /** More than one step: Keo's full agent; resolves with a short reply to say. */
  ask(text: string): Promise<string>;
  /** Says something short (Keo's voice). */
  say(text: string): void;
  /** Stops Keo talking at once (the user is speaking). */
  hush(): void;
  changed(v: LiveView): void;
  log: { info(event: string, data?: Record<string, unknown>): void; warn(event: string, data?: Record<string, unknown>): void };
  /** How long a newly opened page is given before typing (tests: 0). */
  settleMs?: number;
  /** Minutes of silence before Live mode turns itself off (default 3). */
  idleMinutes?: number;
}

interface Item {
  text: string;
  cmd: LiveCommand | null;
}

/** Apps whose window shows one document: a new page when they were already open. */
const DOC_APPS = /^(notepad|wordpad|winword|code|notepad\+\+|sublime_text|obsidian)$/i;

const KEY_SCROLL = (dir: 'up' | 'down', amount: number) => ({ combo: dir === 'down' ? 'pagedown' : 'pageup', repeat: Math.max(1, Math.min(10, Math.round(amount / 3))) });

export class LiveMode {
  private session: LiveSession | null = null;
  private v: LiveView = { active: false, state: 'off', heard: '', last: null, queue: [], error: null };
  private buffer = '';
  private queue: Item[] = [];
  private draining = false;
  private paused = false;
  private speaking = false;
  private pendingYes: { item: Item; capabilityId: string; input: unknown; what: string } | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private hints: string[] = [];

  constructor(private readonly d: LiveModeDeps) {}

  view(): LiveView {
    return { ...this.v, queue: this.queue.map((q) => q.text) };
  }

  isActive(): boolean {
    return this.v.active;
  }

  private set(p: Partial<LiveView>): void {
    this.v = { ...this.v, ...p };
    this.d.changed(this.view());
  }

  async start(language = 'en'): Promise<void> {
    if (this.v.active) return;
    this.set({ active: true, state: 'starting', heard: '', last: null, error: null });
    try {
      const hints = await this.d.hints().catch(() => []);
      this.hints = hints;
      this.session = await this.d.speech.start({
        language,
        hints,
        onPartial: (t) => this.partial(t),
        onFinal: (t) => this.final(t),
        onEnd: () => this.utteranceEnd(),
        onError: (m) => this.stop(m),
        onClosed: () => {
          if (this.v.active) this.stop();
        },
      });
      // Turned off while it was connecting (the microphone failed, or the user said stop): the line
      // that just opened is closed at once, so nothing keeps listening (or counting minutes) unseen.
      if (!this.v.active) {
        const late = this.session;
        this.session = null;
        void late?.stop().catch(() => undefined);
        return;
      }
      this.set({ state: 'listening' });
      this.armIdle();
      this.say('Live. Go ahead.');
      this.d.log.info('live.started', { provider: this.session.provider });
    } catch (e) {
      this.session = null;
      this.set({ active: false, state: 'off', error: e instanceof Error ? e.message : String(e) });
    }
  }

  stop(error?: string): void {
    if (!this.v.active) return;
    const s = this.session;
    this.session = null;
    if (this.idle) clearTimeout(this.idle);
    if (this.endTimer) clearTimeout(this.endTimer);
    this.queue = [];
    this.pendingYes = null;
    this.buffer = '';
    void s?.stop().catch(() => undefined);
    this.set({ active: false, state: 'off', error: error ?? null });
    this.d.log.info('live.stopped', { error: !!error, ...(error ? { why: error.slice(0, 160) } : {}) });
  }

  /** Microphone audio (16 kHz, 16-bit mono PCM). */
  audio(pcm: Uint8Array): void {
    this.session?.send(pcm);
  }

  /** Keo started or stopped talking (to stop it when the user speaks over it). */
  speakingNow(on: boolean): void {
    this.speaking = on;
  }

  private armIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop('Live mode turned off after a few quiet minutes.'), (this.d.idleMinutes ?? 3) * 60_000);
  }

  private partial(text: string): void {
    this.armIdle();
    // The user is speaking: Keo stops talking at once and listens.
    if (this.speaking) {
      this.speaking = false;
      this.d.hush();
    }
    this.set({ heard: `${this.buffer} ${text}`.trim() });
  }

  private final(text: string): void {
    this.buffer = `${this.buffer} ${text}`.trim();
    this.set({ heard: this.buffer });
    // The instruction is complete when the speech service says the speaker paused (onEnd), never on a
    // full stop alone: speech-to-text puts full stops mid-phrase ("Open Note." … "pad").
  }

  private utteranceEnd(): void {
    if (this.endTimer) clearTimeout(this.endTimer);
    const said = this.buffer.trim();
    this.buffer = '';
    if (said) this.heard(said);
  }

  /** One finished instruction (the user's own words). */
  heard(said: string): void {
    this.d.log.info('live.heard', { words: said.split(/\s+/).length });
    // A long sentence may hold several instructions: "open Chrome then click new tab".
    const parts = said.split(/\s*(?:,?\s*\b(?:and then|then|after that|and)\b\s+|[.;]\s+)(?=(?:open|click|double|right|type|write|press|scroll|go|save|copy|paste|select|undo|tap)\b)/i).filter((p) => p.trim());
    for (const p of parts) {
      const cmd = parseLive(p);
      if (cmd?.kind === 'control') {
        this.control(cmd.what);
        continue;
      }
      if (this.pendingYes && !cmd) {
        // Anything other than yes or no while Keo waits: the question is dropped, the new words go on.
        this.pendingYes = null;
      }
      this.queue.push({ text: p.trim(), cmd });
    }
    this.set({});
    void this.drain();
  }

  private control(what: 'stop_live' | 'pause' | 'resume' | 'yes' | 'no' | 'undo_last'): void {
    if (what === 'stop_live') {
      this.say('Live off.');
      return this.stop();
    }
    if (what === 'pause') {
      this.paused = true;
      this.set({ state: 'paused' });
      return;
    }
    if (what === 'resume') {
      this.paused = false;
      this.set({ state: 'listening' });
      void this.drain();
      return;
    }
    if (what === 'yes' && this.pendingYes) {
      const p = this.pendingYes;
      this.pendingYes = null;
      void this.runApproved(p);
      return;
    }
    if (what === 'no' && this.pendingYes) {
      this.pendingYes = null;
      this.set({ state: 'listening', last: 'Not done.' });
      this.say('Okay, not done.');
      return;
    }
    if (what === 'no') {
      this.queue = [];
      this.set({ state: 'listening' });
    }
  }

  private async runApproved(p: { item: Item; capabilityId: string; input: unknown; what: string }): Promise<void> {
    this.set({ state: 'working' });
    const r = await this.d.run(p.capabilityId, p.input, { approved: true });
    this.set({ state: 'listening', last: r.ok ? `${p.what} — done` : (r.error ?? 'It did not work.') });
    if (!r.ok) this.say(short(r.error ?? 'That did not work.'));
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.v.active && !this.paused && !this.pendingYes && this.queue.length) {
        const item = this.queue.shift()!;
        this.d.log.info('live.next', { waiting: this.queue.length });
        this.set({ state: 'working' });
        await this.step(item);
        if (this.v.active && !this.pendingYes) this.set({ state: this.paused ? 'paused' : 'listening' });
      }
    } finally {
      this.draining = false;
    }
  }

  /** One instruction: a fast step, or Keo's full agent for anything bigger. */
  private async step(item: Item): Promise<void> {
    const c = item.cmd;
    const t0 = Date.now();
    let capabilityId: string;
    let input: Record<string, unknown>;
    if (!c && this.d.interpret) {
      const guess = await this.d.interpret(item.text, this.hints).catch(() => null);
      if (guess && guess.kind !== 'control') return this.step({ text: item.text, cmd: guess });
    }
    if (!c) {
      const reply = await this.d.ask(item.text).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
      this.set({ last: short(reply, 140) });
      if (reply) this.say(short(reply));
      return;
    }
    switch (c.kind) {
      case 'open': {
        const r = await this.d.run('apps.open', { query: c.app, glance: false }, { approved: false });
        const res = r.result as { action?: string; window?: { processName?: string } | null } | null;
        // Already open with a document showing: a new blank page, so Keo never types into a file the
        // user did not name.
        let note = '';
        if (r.ok && res?.action === 'switched' && DOC_APPS.test(res.window?.processName ?? '')) {
          const n = await this.d.run('computer.keys', { combo: 'ctrl+n' }, { approved: false });
          if (n.ok) note = ' — a new blank page';
          // A brand-new page takes a moment to be ready: keys sent straight away can be lost (a paste
          // then arrives as a plain "v").
          if (n.ok) await new Promise((res) => setTimeout(res, this.d.settleMs ?? 900));
        }
        this.d.log.info('live.step', { kind: 'open', ok: r.ok, ms: Date.now() - t0, ...((r.result as { took?: Record<string, number> } | null)?.took ? { took: (r.result as { took: Record<string, number> }).took } : {}) });
        this.set({ last: r.ok ? `${item.text} — done${note}` : short(r.error ?? 'It did not open.', 140) });
        if (!r.ok) this.say(short(r.error ?? 'It did not open.'));
        return;
      }
      case 'click':
        capabilityId = 'computer.quick';
        input = { do: c.how, target: c.target };
        break;
      case 'type':
        // Always through the fast tool: it looks at what is there first (replace a box, a new line in
        // a document, never glued onto words) and reads the result back.
        capabilityId = 'computer.quick';
        input = { do: 'type', text: c.text, ...(c.target ? { target: c.target } : {}), ...(c.add ? { mode: 'add' } : {}) };
        break;
      case 'keys':
        capabilityId = 'computer.keys';
        input = { combo: c.combo };
        break;
      case 'scroll':
        capabilityId = 'computer.keys';
        input = KEY_SCROLL(c.direction, c.amount);
        break;
      default:
        return;
    }
    const r = await this.d.run(capabilityId, input, { approved: false });
    const ms = Date.now() - t0;
    this.d.log.info('live.step', { kind: c.kind, ok: r.ok, ms });
    if (r.ok) {
      const res = r.result as { choices?: string[]; target?: string } | null;
      if (res?.choices?.length) {
        this.set({ last: `Which one? ${res.choices.slice(0, 3).join(' · ')}` });
        this.say(`I see ${res.choices.length}. Which one — ${res.choices.slice(0, 2).map((x) => x.replace(/^\w+ /, '').replace(/,.*$/, '')).join(', or ')}?`);
        return;
      }
      const where = (r.result as { done?: string } | null)?.done;
      this.set({ last: c.kind === 'type' && where ? `“${short(c.text, 50)}” — ${where}` : `${item.text} — done${res?.target ? ` (${res.target})` : ''}` });
      return;
    }
    if (r.code === 'needs_approval' && c.kind === 'click') {
      const effect = effectOf(c.target) ?? effectOf(r.error ?? '') ?? 'submits';
      this.pendingYes = { item, capabilityId, input: { ...input, effect }, what: item.text };
      this.set({ state: 'waiting_yes', last: `Waiting for your yes: ${item.text}` });
      this.say(`That ${effect === 'pays' ? 'pays' : effect}. Say yes to do it.`);
      return;
    }
    this.set({ last: short(r.error ?? 'That did not work.', 140) });
    this.say(short(r.error ?? 'That did not work.'));
  }

  private say(text: string): void {
    this.speaking = true;
    this.d.say(text);
  }
}

/** The first sentence, cut short: Live mode talks in a few words. */
function short(s: string, max = 110): string {
  const first = s.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0] ?? s;
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}
