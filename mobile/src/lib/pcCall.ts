import type { RemoteApproval, RemoteCommand, RemoteDevice, RemoteSnapshot } from '../../../src/shared/remoteProtocol';
import { pendingApprovals, primaryPc } from './remoteState';
import { spokenText } from './voice';

/**
 * The user's PC, on a phone call: what they ask for is sent at once and the call goes on while the PC
 * works. Keo speaks up by itself with what really happened: the result, now and then where it is, and
 * when something waits for the user's OK. Nothing is said that the PC did not report. Pure; tested.
 */
export interface PcOnCallDeps {
  snapshot(): RemoteSnapshot;
  /** Sends the words to the PC; gives the id its answer comes back under. */
  say(pcId: string, text: string, conversationId: string): Promise<string>;
  cancelTask(pcId: string, taskId: string): Promise<void>;
  /** The chat on the PC this call's requests go to. */
  conversationId: string;
  /** Keo has something to say (the call says it when nobody is talking). */
  onNews(): void;
  now?(): number;
}

export type PcAnswer =
  | { state: 'done' | 'failed' | 'stopped'; text: string }
  /** Still at it: the result comes later, by itself. */
  | { state: 'working'; text: string }
  | { state: 'queued'; text: string };

export interface News {
  text: string;
  kind: 'result' | 'progress' | 'approval' | 'offline';
}

interface Job {
  id: string;
  pcId: string;
  text: string;
  at: number;
  over: PcAnswer | null;
  waiter: ((a: PcAnswer) => void) | null;
  updates: number;
  saidAt: number;
  saidWhat: string | null;
}

const FINAL: ReadonlySet<string> = new Set(['done', 'failed', 'rejected', 'expired']);
/** Seconds of quiet before each "where it is" (then no more: a call is not a running commentary). */
const GAPS_S = [15, 40, 90, 180, 300, 300];
/** An approval is told once it has stood a moment (some are settled by the PC at once). */
const APPROVAL_SETTLE_MS = 1200;

/** What the user can say about work under way or a waiting approval, without an AI in between. */
export const STOP_WORK = /^\W*(?:keo[,\s]+)?(?:please )?(?:stop|cancel|forget)(?: (?:it|that|this|everything|working|the (?:job|task|work)|what you(?:'re| are) doing))?(?: on (?:my|the) (?:pc|computer))?(?:[,\s]+(?:please|keo))?\W*$/i;
export const SAYS_NO = /^\W*(?:no|nope|don'?t(?: (?:do|send|post|delete|pay|buy|submit) (?:it|that|them))?|do not(?: \w+ (?:it|that))?|decline(?: it)?|cancel(?: it| that)?|no,? (?:don'?t|cancel|thanks?|thank you)(?: (?:\w+ )?(?:it|that))?)\W*$/i;
export const SAYS_YES = /^\W*(?:yes|yeah|yep|sure|ok(?:ay)?|approve(?: it)?|go ahead|do it|send it|yes,? (?:please|send it|do it|go ahead|approve(?: it)?))\W*$/i;

export class PcOnCall {
  private jobs: Job[] = [];
  private news: News[] = [];
  private readonly seenApprovals = new Map<string, { at: number; told: boolean }>();
  private wasOnline = true;
  private lastAt = 0;
  private readonly startedAt: number;

  constructor(private readonly d: PcOnCallDeps) {
    this.startedAt = this.now();
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  pc(): RemoteDevice | null {
    return primaryPc(this.d.snapshot());
  }

  online(): boolean {
    return !!this.pc()?.online;
  }

  /** The user was just telling the PC what to do: "scroll down" is meant for it. */
  onPc(): boolean {
    return this.lastAt > 0 && this.now() - this.lastAt < 90_000;
  }

  working(): boolean {
    return this.jobs.some((j) => !j.over);
  }

  /** Sends `text` to the PC and waits a little for its answer; work that takes longer reports by itself. */
  async ask(text: string, waitMs: number, signal?: AbortSignal): Promise<PcAnswer> {
    const pc = this.pc();
    if (!pc) return { state: 'failed', text: 'No PC is connected to your account. Turn on Keo Remote in Keo on your PC.' };
    this.lastAt = this.now();
    const id = await this.d.say(pc.id, text, this.d.conversationId);
    const job: Job = { id, pcId: pc.id, text, at: this.now(), over: null, waiter: null, updates: 0, saidAt: this.now(), saidWhat: null };
    this.jobs = [...this.jobs, job].slice(-20);
    const answer = new Promise<PcAnswer>((resolve) => (job.waiter = resolve));
    this.view();
    const c = this.command(job);
    if (!job.over && c?.status === 'queued') {
      job.waiter = null;
      return { state: 'queued', text: `${pc.name} is offline. It will do it when it comes back, within a day.` };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = new Promise<PcAnswer>((resolve) => {
      const go = () => resolve({ state: 'working', text: 'On it. I’ll tell you when it’s done.' });
      timer = setTimeout(go, waitMs);
      // Talked over: nobody waits for it any more, so its result is told later.
      if (signal?.aborted) go();
      signal?.addEventListener('abort', go, { once: true });
    });
    const a = await Promise.race([answer, later]);
    clearTimeout(timer);
    if (a.state === 'working') job.waiter = null;
    this.lastAt = this.now();
    return a;
  }

  private command(j: Job): RemoteCommand | null {
    return this.d.snapshot().commands.find((c) => c.clientId === j.id) ?? null;
  }

  /** The PC's state changed, or a second passed. */
  view(): void {
    const s = this.d.snapshot();
    const now = this.now();
    for (const j of this.jobs) {
      if (j.over) continue;
      const c = this.command(j);
      if (c && FINAL.has(c.status)) {
        const words = spokenText(c.result ?? '', 320);
        j.over =
          c.status === 'done'
            ? { state: 'done', text: words || 'Done.' }
            : c.status === 'rejected'
              ? { state: 'stopped', text: 'Stopped.' }
              : { state: 'failed', text: c.status === 'expired' ? 'Your PC did not come back in time, so that was not done.' : words || 'That did not work on your PC.' };
        // Where it was no longer matters.
        this.news = this.news.filter((n) => n.kind !== 'progress');
        if (j.waiter) j.waiter(j.over);
        else if (j.over.state !== 'stopped') this.tell({ kind: 'result', text: j.over.text });
        j.waiter = null;
        continue;
      }
      if (c?.status !== 'accepted' || j.waiter || j.updates >= GAPS_S.length || now - j.saidAt < GAPS_S[j.updates]! * 1000) continue;
      j.updates++;
      j.saidAt = now;
      const where = this.where(j);
      const text = where && where !== j.saidWhat ? where : 'Still working on it.';
      j.saidWhat = where ?? j.saidWhat;
      this.news = this.news.filter((n) => n.kind !== 'progress');
      this.tell({ kind: 'progress', text });
    }
    this.approvals(s, now);
    const online = this.online();
    if (this.wasOnline && !online && this.jobs.some((j) => !j.over && this.command(j)?.status === 'accepted')) this.tell({ kind: 'offline', text: 'Your PC has gone offline, so I can’t see how it’s going.' });
    this.wasOnline = online;
  }

  private approvals(s: RemoteSnapshot, now: number): void {
    const open = pendingApprovals(s, now);
    for (const id of [...this.seenApprovals.keys()]) if (!open.some((a) => a.approvalId === id)) this.seenApprovals.delete(id);
    for (const a of open) {
      const seen = this.seenApprovals.get(a.approvalId);
      if (!seen) {
        // One that was already waiting before the call is in "Needs you", not news.
        this.seenApprovals.set(a.approvalId, { at: now, told: Date.parse(a.createdAt) < this.startedAt - 5000 });
        continue;
      }
      if (seen.told || now - seen.at < APPROVAL_SETTLE_MS) continue;
      seen.told = true;
      const what = a.action.replace(/\.$/, '');
      this.tell({ kind: 'approval', text: `I need your OK: ${what.slice(0, 160)}. ${s.pinSet ? 'Check it on your screen and enter your PIN, or say no.' : 'Approve it on your PC, or say no.'}` });
    }
  }

  /** The approval the user was told about and has not decided. */
  waitingApproval(): RemoteApproval | null {
    return pendingApprovals(this.d.snapshot(), this.now()).find((a) => this.seenApprovals.get(a.approvalId)?.told && Date.parse(a.createdAt) >= this.startedAt - 5000) ?? null;
  }

  private tell(n: News): void {
    this.news.push(n);
    if (this.news.length > 5) this.news.shift();
    this.d.onNews();
  }

  hasNews(): boolean {
    return this.news.length > 0;
  }

  /** What to say now, all of it at once (a decision first). */
  takeNews(): News | null {
    const all = this.news.sort((a, b) => Number(b.kind === 'approval') - Number(a.kind === 'approval'));
    this.news = [];
    if (!all.length) return null;
    return { kind: all[0]!.kind, text: all.map((n) => n.text).join(' ') };
  }

  /** The latest real step of this call's work on the PC, in the PC's own words. */
  private where(j: Job): string | null {
    // An export the PC counts says more than the chat that asked for it.
    const counted = this.d.snapshot().tasks.find((x) => x.deviceId === j.pcId && x.kind === 'studio' && x.state === 'running' && x.progress !== null);
    if (counted) return spokenText(`${counted.title}: ${Math.floor(counted.progress! * 100)} percent done`, 140);
    const t = this.tasks(j.pcId)[0];
    const w = t?.latest ?? t?.stage ?? null;
    return w ? spokenText(w, 140) : null;
  }

  private tasks(pcId: string) {
    // Something new asked while the PC was busy runs in a chat of its own, named after the words.
    const names = new Set(this.jobs.filter((j) => !j.over).map((j) => j.text.replace(/\s+/g, ' ').slice(0, 48)));
    return this.d.snapshot().tasks.filter((t) => t.deviceId === pcId && (t.kind === 'chat' || t.kind === 'build') && (t.conversationId === this.d.conversationId || names.has(t.title)) && !['completed', 'failed', 'cancelled'].includes(t.state));
  }

  /** One line for the screen: what the PC is doing for this call. */
  status(): string | null {
    const j = [...this.jobs].reverse().find((x) => !x.over);
    if (!j) return null;
    const c = this.command(j);
    const name = this.pc()?.name ?? 'Your PC';
    if (c?.status === 'queued') return `${name} is offline: waiting for it`;
    return `${name}: ${this.where(j) ?? j.text}`.slice(0, 140);
  }

  /** Stops what this call started. False: nothing was running. */
  async stopWork(): Promise<boolean> {
    const busy = this.jobs.filter((j) => !j.over);
    const tasks = [...new Set(busy.map((j) => j.pcId))].flatMap((pcId) => this.tasks(pcId).map((t) => ({ pcId, id: t.taskId })));
    if (!tasks.length) return false;
    await Promise.all(tasks.map((t) => this.d.cancelTask(t.pcId, t.id)));
    return true;
  }

  /** For Keo's AI: what this call already asked the PC, so it never asks twice. */
  context(): string | null {
    if (!this.jobs.length) return null;
    return `Already asked of the PC on this call (never ask for the same again; for progress, use this):\n${this.jobs
      .slice(-6)
      .map((j) => `- “${j.text.slice(0, 160)}”: ${j.over ? `${j.over.state} — ${j.over.text.slice(0, 200)}` : `still working${this.where(j) ? ` (${this.where(j)})` : ''}`}`)
      .join('\n')}`;
  }
}
