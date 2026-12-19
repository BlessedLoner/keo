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
  /** More than one step: Keo's full agent; resolves with a short reply to say. Aborting stops that task. */
  ask(text: string, signal?: AbortSignal): Promise<string>;
  /** Says something short (Keo's voice). */
  say(text: string): void;
  /** Stops Keo talking at once (the user is speaking). */
  hush(): void;
  changed(v: LiveView): void;
  /** Live turned on or off (the wake word and voice conversations step aside while it is on). */
  onActive?(on: boolean): void;
  log: { info(event: string, data?: Record<string, unknown>): void; warn(event: string, data?: Record<string, unknown>): void };
  /** How long a newly opened page is given before typing (tests: 0). */
  settleMs?: number;
  /** Minutes of silence before Live mode turns itself off (default 3). */
  idleMinutes?: number;
  /** How long after the speaker pauses Keo waits for more words before acting (default 650 ms; tests: 0). */
  graceMs?: number;
  /** Words heard with no pause after them act after this long anyway (default 2500 ms). */
  flushMs?: number;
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
  /** The full task running now (Keo's agent), so a new instruction can take over from it. */
  private asking: AbortController | null = null;
  /** What Keo said last and until when it may still be heard (its own voice coming back through the mic). */
  private echo: { words: Set<string>; until: number } | null = null;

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
    this.paused = false;
    this.d.onActive?.(true);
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
      this.d.onActive?.(false);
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
    this.asking?.abort();
    this.asking = null;
    void s?.stop().catch(() => undefined);
    this.set({ active: false, state: 'off', error: error ?? null });
    this.d.onActive?.(false);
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
    // Still talking: the instruction is not finished yet (a pause in the middle of a sentence).
    if (this.endTimer) {
      clearTimeout(this.endTimer);
      this.endTimer = null;
    }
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
    // full stop alone: speech-to-text puts full stops mid-phrase ("Open Note." … "pad"). Should no pause
    // be reported (noise in the room), the words still act after a moment, never with the next command.
    this.schedule(this.d.flushMs ?? 2500);
  }

  private schedule(ms: number): void {
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = setTimeout(() => this.flush(), ms);
  }

  private utteranceEnd(): void {
    const said = this.buffer.trim();
    if (!said) return;
    // A short complete command ("scroll down", "enter", "yes") acts at once; anything else waits a moment
    // for more words, so "open… Microsoft Edge" said with a pause stays one instruction.
    const cmd = parseLive(said);
    if (cmd && (cmd.kind === 'keys' || cmd.kind === 'scroll' || cmd.kind === 'control')) return this.flush();
    this.schedule(this.d.graceMs ?? 650);
  }

  private flush(): void {
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    const said = this.buffer.trim();
    this.buffer = '';
    if (!said) return;
    if (this.isEcho(said)) {
      this.d.log.info('live.own_voice_ignored', { words: said.split(/\s+/).length });
      this.set({ heard: '' });
      return;
    }
    this.heard(said);
  }

  /** Keo's own words coming back through the microphone (a voice the echo canceller cannot remove). */
  private isEcho(said: string): boolean {
    if (!this.echo || Date.now() > this.echo.until) return false;
    const words = said.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
    // Short answers ("yes", "no", "scroll down") are the user's even when Keo just said those words.
    if (words.length < 3) return false;
    const same = words.filter((w) => this.echo!.words.has(w)).length;
    return same / words.length >= 0.7;
  }

  /** One finished instruction (the user's own words). */
  heard(said: string): void {
    this.d.log.info('live.heard', { words: said.split(/\s+/).length });
    // A long sentence may hold several instructions: "open the Store, search for GTA, then scroll down".
    const parts = said.split(/\s*(?:,?\s*\b(?:and then|then|after that|and)\b\s+|[.;,]\s+)(?=(?:open|launch|start|click|double|right|type|write|press|scroll|go|save|copy|paste|select|undo|tap|search|look up|google|close|switch to|play|zoom)\b)/i).filter((p) => p.trim());
    let fresh = false;
    for (const p of parts) {
      const cmd = parseLive(p);
      if (cmd?.kind === 'control') {
        this.control(cmd.what);
        continue;
      }
      if (this.pendingYes) {
        // Anything other than yes or no while Keo waits: the question is dropped, the new words go on.
        this.pendingYes = null;
        this.set({ state: 'listening', last: 'Not done (you moved on).' });
      }
      this.queue.push({ text: p.trim(), cmd });
      fresh = true;
    }
    if (fresh) {
      // A new instruction after "wait": the user wants to go on.
      if (this.paused) this.paused = false;
      // A longer task still running from before gives way to what the user says now, as a person would.
      if (this.asking) {
        this.d.log.info('live.task_replaced', {});
        this.asking.abort();
        this.asking = null;
      }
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
      const ctl = new AbortController();
      this.asking = ctl;
      const reply = await this.d.ask(item.text, ctl.signal).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
      if (this.asking === ctl) this.asking = null;
      if (ctl.signal.aborted) {
        this.set({ last: `Stopped “${short(item.text, 60)}” for your new instruction.` });
        return;
      }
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
        if (!r.ok && (r.code === 'not_found' || r.code === 'ambiguous')) {
          // Not in Windows' list by that name: Windows' own Start search finds desktop shortcuts and
          // near names — tried before saying anything, so Keo never says "not found" and then opens it.
          const viaStart = await this.openFromStart(c.app);
          this.set({ last: viaStart ? `${item.text} — opened from Start` : short(r.error ?? 'It did not open.', 140) });
          if (!viaStart) this.say(`I could not find ${short(c.app, 40)}.`);
          return;
        }
        this.set({ last: r.ok ? `${item.text} — done${note}` : short(r.error ?? 'It did not open.', 140) });
        if (!r.ok) this.say(short(r.error ?? 'It did not open.'));
        return;
      }
      case 'search': {
        // In the app in front: its search box, then Enter (the Store, Edge, YouTube, File Explorer…).
        const typed = await this.d.run('computer.quick', { do: 'type', target: 'the search box', text: c.query, mode: 'replace' }, { approved: false });
        if (typed.ok) {
          const go = await this.d.run('computer.keys', { combo: 'enter' }, { approved: false });
          this.d.log.info('live.step', { kind: 'search', ok: go.ok, ms: Date.now() - t0 });
          this.set({ last: go.ok ? `Searched for “${short(c.query, 60)}”` : short(go.error ?? 'The search did not start.', 140) });
          if (!go.ok) this.say(short(go.error ?? 'The search did not start.'));
          return;
        }
        // No search box Keo could find by itself: Keo's agent does it in the app in front.
        this.d.log.info('live.step', { kind: 'search', ok: false, via: 'agent', ms: Date.now() - t0 });
        return this.step({ text: `In the app in front, search for ${c.query}`, cmd: null });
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

  /** Opens an app through Windows' Start search (the Windows key, its name, Enter). */
  private async openFromStart(app: string): Promise<boolean> {
    const win = await this.d.run('computer.keys', { combo: 'win' }, { approved: false });
    if (!win.ok) return false;
    await new Promise((r) => setTimeout(r, this.d.settleMs ?? 900));
    const typed = await this.d.run('computer.quick', { do: 'type', text: app, mode: 'replace' }, { approved: false });
    if (!typed.ok) {
      await this.d.run('computer.keys', { combo: 'escape' }, { approved: false });
      return false;
    }
    await new Promise((r) => setTimeout(r, this.d.settleMs ?? 900));
    const go = await this.d.run('computer.keys', { combo: 'enter' }, { approved: false });
    return go.ok;
  }

  private say(text: string): void {
    this.speaking = true;
    // Its own words may come back through the microphone for as long as they take to say, and a moment.
    this.echo = { words: new Set(text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []), until: Date.now() + 1500 + text.length * 80 };
    this.d.say(text);
  }
}

/** The first sentence, cut short: Live mode talks in a few words. */
function short(s: string, max = 110): string {
  const first = s.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0] ?? s;
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}
