import { whileBusy, type PhoneSteps } from '../voice/phoneSteps';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentEvent, Conversation, Message, Task } from '../../shared/domain';
import {
  FILE_CHUNK_BYTES,
  FILE_MAX_BYTES,
  FILE_MAX_BYTES_PIECES,
  fileCheckFor,
  pieceDigestsJoined,
  takesBigFiles,
  PICTURE_MAX_CHARS,
  REMOTE_PROTOCOL,
  type RemoteDevice,
  type RemoteFile,
  type DesktopMessage,
  type RemoteCommand,
  type RemoteStatus,
  type RemoteSnapshot,
  type RemoteTask,
  type ServerMessage,
} from '../../shared/remoteProtocol';
import type { Logger } from '../logging/logger';

/**
 * Keo Remote on the PC: this PC connects OUT to Keo Cloud (nothing here listens), reports what its
 * Keo is really doing (chat turns, actions, their stage and latest step), puts approvals on the
 * phone, and carries out the phone's instructions through Keo's own agent and task engine — the
 * same permission rules as typing them here. A phone approval reaches the task engine only as
 * "approve step X with input hash Y", which the engine re-checks; nothing from the phone bypasses it.
 */

export interface WsLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

interface Credential {
  userId: string;
  deviceId: string;
  secret: string;
}


export interface RemoteLinkDeps {
  log: Logger;
  account: { signedIn(): boolean; userId(): string | null; fresh(): Promise<void>; token(): string | null };
  /** Encrypted storage for this PC's device secret. */
  secret: { get(): string | null; set(v: string): void; delete(): void };
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  WebSocket: new (url: string, protocols: string[]) => WsLike;
  /** Keo Cloud's gateway (https://…/v1). */
  gatewayUrl: string;
  device: { name: string; platform: string; appVersion: string };
  /** Remembers which phone instructions already ran (a reconnect never runs one twice). */
  handledFile: string;
  now?: () => number;
  agent: {
    send(conversationId: string, text: string, opts?: { voice?: boolean }): { userMessageId: string; done: Promise<Message> };
    cancel(conversationId: string): boolean;
    activeConversations(): string[];
  };
  conversations: { get(id: string): Conversation | null; create(title: string, projectId?: string | null, withId?: string): Conversation };
  /** Plain spoken steps done at once, without AI (see voice/phoneSteps). */
  quick?(text: string): Promise<PhoneSteps>;
  /** A small picture of the page a waiting step acts on (a JPEG data URL), when there is one. */
  picture?(task: Task): Promise<string | null>;
  tasks: {
    list(): Task[];
    get(id: string): Task | null;
    approveStep(stepId: string, inputHash: string): Task;
    denyStep(stepId: string): Task;
    cancel(taskId: string): Task;
  };
  /** Exports, videos being made, Edit DNA and background jobs (see liveWork). */
  work?: {
    list(): Array<Omit<RemoteTask, 'deviceId'>>;
    jobOf(conversationId: string): string | null;
    stop(taskId: string): string | null;
    stopAll(): { stopped: string[]; notStopped: string[] };
  };
  /** The user's setting turned on or off from here (the PC was removed on another device). */
  setEnabled(on: boolean): void;
  changed?: () => void;
  /** Synced chats changed on another device: pull them now. */
  synced?: () => void;
  /** Where files from the phone are saved (the user's Downloads\Keo). */
  filesDir: string;
  /** A file from the phone was saved here (Keo tells the user in a chat). */
  fileReceived?: (file: { name: string; path: string; from: string }) => void;
}

const OPEN = 1;
const PING_MS = 25_000;
const QUIET_MS = 70_000;
const MAX_BACKOFF_MS = 60_000;
const UPDATE_EVERY_MS = 1_000;
/** Keo's builder at work (not only looking at the user's sites). */
const BUILDS = /^build\.(start|write|edit|append|add_files|update|check|picture|model|city)$/;
const TASK_TERMINAL: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

export class RemoteLink {
  private ws: WsLike | null = null;
  private enabled = false;
  private connected = false;
  private error: string | null = null;
  private lastConnectedAt: string | null = null;
  private attempt = 0;
  private retry: NodeJS.Timeout | null = null;
  private ping: NodeJS.Timeout | null = null;
  private lastHeard = 0;
  /** Chat turns and actions this PC reports, by task id. */
  private readonly reported = new Map<string, Omit<RemoteTask, 'deviceId'>>();
  private readonly sentAt = new Map<string, number>();
  private readonly flushLater = new Map<string, NodeJS.Timeout>();
  /** Approvals on the phone (step id → input hash). */
  private readonly onPhone = new Map<string, string>();
  /** Approvals decided on the phone (step ids), so the PC does not withdraw them. */
  private readonly decidedOnPhone = new Set<string>();
  private handled: string[] = [];
  /** The account's devices, as last seen (to find the phone to send a file to). */
  private devices: RemoteDevice[] = [];
  /** Files being downloaded now (not twice at once). */
  private readonly fetching = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly d: RemoteLinkDeps) {
    this.now = d.now ?? Date.now;
    try {
      const raw = fs.existsSync(d.handledFile) ? (JSON.parse(fs.readFileSync(d.handledFile, 'utf8')) as unknown) : [];
      this.handled = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(-500) : [];
    } catch {
      this.handled = [];
    }
  }

  status(): RemoteStatus {
    const c = this.credential();
    return { enabled: this.enabled, signedIn: this.d.account.signedIn(), connected: this.connected, deviceId: c?.deviceId ?? null, deviceName: this.d.device.name, error: this.error, lastConnectedAt: this.lastConnectedAt };
  }

  // -- switching on and off ----------------------------------------------------

  /** Connects this PC to Keo Remote (registers it once per Keo account). */
  async enable(): Promise<RemoteStatus> {
    if (!this.d.account.signedIn()) throw new Error('Sign in to your Keo account first.');
    await this.ensureDevice();
    this.enabled = true;
    this.error = null;
    this.connect();
    this.d.changed?.();
    return this.status();
  }

  /** Stops talking to Keo Cloud (the PC stays on the account's device list until removed). */
  disable(): RemoteStatus {
    this.enabled = false;
    this.close();
    this.d.changed?.();
    return this.status();
  }

  /** The signed-in account changed (or signed out): reconnect as the new one, or stop. */
  accountChanged(): void {
    this.close();
    if (this.enabled && this.d.account.signedIn()) void this.enable().catch((e) => this.fail(e));
    this.d.changed?.();
  }

  stop(): void {
    this.enabled = false;
    this.close();
  }

  private credential(): Credential | null {
    try {
      const c = JSON.parse(this.d.secret.get() ?? 'null') as Credential | null;
      return c && c.userId === this.d.account.userId() ? c : null;
    } catch {
      return null;
    }
  }

  private async ensureDevice(): Promise<Credential> {
    const have = this.credential();
    if (have) return have;
    const r = await this.http<{ device: { id: string }; secret: string }>('devices', { kind: 'desktop', ...this.d.device });
    const c: Credential = { userId: this.d.account.userId() ?? '', deviceId: r.device.id, secret: r.secret };
    this.d.secret.set(JSON.stringify(c));
    this.d.log.info('remote.registered', { deviceId: c.deviceId });
    return c;
  }

  // -- account-level calls (Settings → Phone) ------------------------------------

  async state(): Promise<RemoteSnapshot> {
    return this.http<RemoteSnapshot>('state');
  }

  async setPin(pin: string): Promise<void> {
    const c = await this.ensureDevice();
    await this.http('pin', { deviceId: c.deviceId, deviceSecret: c.secret, pin });
  }

  async revoke(deviceId: string): Promise<void> {
    await this.http(`devices/${deviceId}/revoke`, {});
    if (deviceId === this.credential()?.deviceId) this.forgotten();
  }

  async rename(deviceId: string, name: string): Promise<void> {
    await this.http(`devices/${deviceId}/rename`, { name });
  }

  private async http<T>(op: string, body?: unknown): Promise<T> {
    await this.d.account.fresh();
    const token = this.d.account.token();
    if (!token) throw new Error('Sign in to your Keo account first.');
    let r: Response;
    try {
      r = await this.d.fetch(`${this.d.gatewayUrl}/remote/${op}`, body === undefined ? { headers: { authorization: `Bearer ${token}` } } : { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new Error('Keo could not reach Keo Cloud. Check your internet connection.');
    }
    const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!r.ok) throw new Error(j.error?.message ?? `Keo Cloud answered ${r.status}.`);
    return j;
  }

  // -- the connection -------------------------------------------------------------

  private connect(): void {
    if (!this.enabled || this.ws) return;
    void (async () => {
      try {
        await this.d.account.fresh();
        const token = this.d.account.token();
        const c = this.credential();
        if (!token || !c) throw new Error('Sign in to your Keo account first.');
        const url = `${this.d.gatewayUrl.replace(/^http/, 'ws')}/remote/connect`;
        const version = /^[0-9][0-9A-Za-z.+-]{0,39}$/.test(this.d.device.appVersion) ? [`keo-version.${this.d.device.appVersion}`] : [];
        const ws = new this.d.WebSocket(url, [REMOTE_PROTOCOL, `keo-auth.${token}`, `keo-device.${c.deviceId}.${c.secret}`, ...version]);
        this.ws = ws;
        ws.onopen = () => {
          this.lastHeard = this.now();
          this.ping = setInterval(() => this.heartbeat(), PING_MS);
          this.ping.unref?.();
        };
        ws.onmessage = (ev) => {
          this.lastHeard = this.now();
          if (typeof ev.data === 'string') this.receive(ev.data);
        };
        ws.onerror = () => undefined;
        ws.onclose = (ev) => this.closed(ws, ev.code);
      } catch (e) {
        this.fail(e);
        this.later();
      }
    })();
  }

  private heartbeat(): void {
    if (this.now() - this.lastHeard > QUIET_MS) {
      // Nothing heard for too long: the connection is dead even if nobody said so.
      this.ws?.close(4000, 'quiet');
      return;
    }
    this.send({ type: 'ping' } as never);
  }

  private closed(ws: WsLike, code: number): void {
    if (this.ws !== ws) return;
    this.ws = null;
    this.connected = false;
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
    this.d.changed?.();
    if (code === 4001) return this.forgotten();
    this.later();
  }

  /** Reconnects with a growing, jittered wait (1 s, 2 s, 4 s… at most a minute). */
  private later(): void {
    if (!this.enabled || this.retry) return;
    const wait = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.attempt) * (0.7 + Math.random() * 0.6);
    this.attempt = Math.min(this.attempt + 1, 6);
    this.retry = setTimeout(() => {
      this.retry = null;
      this.connect();
    }, wait);
    this.retry.unref?.();
  }

  private close(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    try {
      ws?.close(1000, 'bye');
    } catch {
      /* already closed */
    }
  }

  /** This PC was removed from the account (on the phone or another PC). */
  private forgotten(): void {
    this.d.secret.delete();
    this.enabled = false;
    this.close();
    this.error = 'This PC was removed from Keo Remote. Turn it on again to reconnect.';
    this.d.setEnabled(false);
    this.d.log.info('remote.removed', {});
    this.d.changed?.();
  }

  private fail(e: unknown): void {
    this.error = e instanceof Error ? e.message : String(e);
    this.d.log.warn('remote.connect_failed', { error: this.error });
    this.d.changed?.();
  }

  private send(m: DesktopMessage): void {
    if (this.ws?.readyState === OPEN && this.connected) this.ws.send(JSON.stringify(m));
  }

  private receive(raw: string): void {
    let m: ServerMessage;
    try {
      m = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }
    switch (m.type) {
      case 'welcome':
        this.connected = true;
        this.attempt = 0;
        this.error = null;
        this.lastConnectedAt = new Date(this.now()).toISOString();
        this.d.log.info('remote.connected', {});
        this.resync(m.snapshot);
        this.d.changed?.();
        return;
      case 'command':
        void this.run(m.command);
        return;
      case 'approval.decision':
        this.decided(m);
        return;
      case 'revoked':
        this.forgotten();
        return;
      case 'event':
        if (m.event.kind === 'sync') this.d.synced?.();
        if (m.event.kind === 'device') {
          const dev = m.event.device;
          this.devices = [dev, ...this.devices.filter((x) => x.id !== dev.id)].filter((x) => !x.revokedAt);
        }
        if (m.event.kind === 'file') void this.incoming(m.event.file);
        return;
      case 'error':
        this.d.log.warn('remote.error', { code: m.code, message: m.message });
        return;
      default:
        return;
    }
  }

  /** After (re)connecting: the cloud's picture is brought up to date with what is true here. */
  private resync(snapshot: RemoteSnapshot): void {
    this.devices = snapshot.devices;
    for (const f of snapshot.files ?? []) void this.incoming(f);
    this.onPhone.clear();
    for (const a of snapshot.approvals) if (a.status === 'pending' && a.deviceId === this.credential()?.deviceId) this.onPhone.set(a.stepId, a.inputHash);
    this.sendStatus();
    for (const t of this.d.work?.list() ?? []) if (!this.reported.has(t.taskId)) this.reported.set(t.taskId, t);
    for (const t of this.reported.values()) this.send({ type: 'task.update', task: t });
    this.tasksChanged();
    // Work from before Keo was closed is not running any more: the phone must not show it as if it were.
    const me = this.credential()?.deviceId;
    for (const { deviceId, ...t } of snapshot.tasks)
      if (deviceId === me && !TASK_TERMINAL.has(t.state) && !this.reported.has(t.taskId))
        this.send({ type: 'task.update', task: { ...t, state: 'cancelled', stage: null, progress: null, latest: 'Keo was closed or restarted while this ran.', updatedAt: new Date(this.now()).toISOString() } });
  }

  // -- what this PC is doing --------------------------------------------------------

  /** Work outside a chat turn started, moved on or ended. */
  workChanged(t: Omit<RemoteTask, 'deviceId'>, now: boolean): void {
    if (!this.enabled) return;
    this.report(t, now);
    if (now) this.sendStatus();
  }

  /** Keo's agent events: each chat turn is a task the phone can follow. */
  agentEvent(e: AgentEvent): void {
    if (!this.enabled || e.type === 'text_delta') return;
    // A background job is one piece of work with its own name; how it ends comes from the job itself.
    const job = this.d.work?.jobOf(e.conversationId);
    if (job) {
      const t = this.reported.get(job);
      if (t && !TASK_TERMINAL.has(t.state) && e.type !== 'turn_started' && e.type !== 'turn_finished') this.step(t, e);
      return;
    }
    const at = new Date(this.now()).toISOString();
    if (e.type === 'turn_started') {
      const c = this.d.conversations.get(e.conversationId);
      this.report({ taskId: e.messageId, kind: 'chat', title: (c?.title ?? 'Keo is working').slice(0, 300), state: 'running', stage: 'Thinking', latest: null, progress: null, conversationId: e.conversationId, projectId: c?.projectId ?? null, startedAt: at, updatedAt: at, outputs: [], error: null }, true);
      this.sendStatus();
      return;
    }
    const t = 'messageId' in e ? this.reported.get(e.messageId) : e.type === 'turn_finished' ? this.reported.get(e.message.id) : undefined;
    if (!t) return;
    if (e.type === 'turn_finished') {
      const st = e.message.status;
      const state: RemoteTask['state'] = st === 'complete' ? 'completed' : st === 'cancelled' || st === 'interrupted' ? 'cancelled' : 'failed';
      const text = e.message.content.replace(/\s+/g, ' ').trim();
      this.report({ ...t, state, stage: null, latest: state === 'completed' ? text.slice(0, 500) || t.latest : t.latest, error: state === 'failed' ? text.slice(0, 1000) || 'Keo could not finish.' : null, updatedAt: at }, true);
      this.sendStatus();
    } else this.step(t, e);
  }

  /** Where a turn is: its stage, its latest action, its plan. */
  private step(t: Omit<RemoteTask, 'deviceId'>, e: AgentEvent): void {
    const at = new Date(this.now()).toISOString();
    if (e.type === 'phase') {
      const waiting = e.phase === 'waiting_approval';
      this.report({ ...t, state: waiting ? 'waiting_approval' : 'running', stage: (e.detail ?? phaseWords(e.phase)).slice(0, 200), updatedAt: at }, waiting !== (t.state === 'waiting_approval'));
    } else if (e.type === 'tool_activity') {
      // A chat that makes a site, an app or a game is shown as a build.
      this.report({ ...t, ...(t.kind === 'chat' && BUILDS.test(e.activity.capabilityId) ? { kind: 'build' as const } : {}), latest: e.activity.summary.slice(0, 500), updatedAt: at }, false);
    } else if (e.type === 'plan') {
      const steps = e.plan.steps ?? [];
      const done = steps.filter((s) => s.status === 'done').length;
      this.report({ ...t, stage: steps.length ? `Step ${Math.min(done + 1, steps.length)} of ${steps.length}` : t.stage, updatedAt: at }, false);
    }
  }

  /** Sends one approval to the phone, with a picture of the page when there is one (sent once: the cloud
   *  keeps the first ask of a step and input). */
  private askPhone(task: Task, stepId: string, inputHash: string, approval: Extract<DesktopMessage, { type: 'approval.request' }>['approval']): void {
    const go = (picture: string | null) => {
      if (this.onPhone.get(stepId) !== inputHash) return; // decided meanwhile
      this.send({ type: 'approval.request', approval: picture && picture.length <= PICTURE_MAX_CHARS ? { ...approval, picture } : approval });
    };
    if (!this.d.picture) return go(null);
    const timer = new Promise<null>((res) => setTimeout(() => res(null), 10_000).unref?.());
    void Promise.race([this.d.picture(task).catch(() => null), timer]).then(go);
  }

  /** The task engine changed: approvals go to the phone, actions are reported, closed approvals withdrawn. */
  tasksChanged(): void {
    if (!this.enabled) return;
    const waiting = new Map<string, true>();
    for (const task of this.d.tasks.list()) {
      for (const s of task.steps) {
        if (s.state !== 'awaiting_authorization') continue;
        waiting.set(s.id, true);
        if (this.onPhone.get(s.id) === s.inputHash) continue;
        this.onPhone.set(s.id, s.inputHash);
        this.askPhone(task, s.id, s.inputHash, {
            approvalId: s.id,
            taskId: task.id,
            stepId: s.id,
            inputHash: s.inputHash,
            action: (s.preview?.summary || s.title).slice(0, 300),
            target: s.preview?.target?.slice(0, 300) ?? null,
            details: describeInput(s.input),
            consequences: (s.preview?.consequences ?? []).slice(0, 8).map((c) => c.slice(0, 300)),
            reason: s.preview?.alwaysAskReason?.slice(0, 300) ?? null,
        });
      }
      this.reportAction(task);
    }
    for (const stepId of [...this.onPhone.keys()]) {
      if (waiting.has(stepId)) continue;
      this.onPhone.delete(stepId);
      if (this.decidedOnPhone.delete(stepId)) continue;
      this.send({ type: 'approval.withdraw', approvalId: stepId, reason: 'Decided on the PC.' });
    }
    this.sendStatus();
  }

  private reportAction(task: Task): void {
    const known = this.reported.get(task.id);
    if (!known && TASK_TERMINAL.has(task.state)) return;
    const state: RemoteTask['state'] =
      task.state === 'awaiting_authorization' ? 'waiting_approval' : task.state === 'cancelling' ? 'cancelling' : task.state === 'completed' ? 'completed' : task.state === 'cancelled' ? 'cancelled' : task.state === 'failed' ? 'failed' : task.state === 'running' ? 'running' : 'queued';
    const running = task.steps.find((s) => s.state === 'running');
    const failed = task.steps.find((s) => s.state === 'failed' || s.state === 'denied');
    const next: Omit<RemoteTask, 'deviceId'> = {
      taskId: task.id,
      kind: 'action',
      title: task.title.slice(0, 300),
      state,
      stage: running ? running.title.slice(0, 200) : null,
      latest: known?.latest ?? null,
      progress: null,
      conversationId: task.conversationId,
      projectId: null,
      startedAt: task.createdAt,
      updatedAt: task.updatedAt,
      outputs: [],
      error: state === 'failed' ? (failed?.error ?? 'It did not work.').slice(0, 1000) : null,
    };
    if (known && known.state === next.state && known.stage === next.stage) return;
    this.report(next, true);
  }

  private report(t: Omit<RemoteTask, 'deviceId'>, now: boolean): void {
    this.reported.set(t.taskId, t);
    // Keep the most recent 50 (finished ones go first).
    if (this.reported.size > 50) {
      const old = [...this.reported.values()].filter((x) => TASK_TERMINAL.has(x.state)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];
      if (old) this.reported.delete(old.taskId);
    }
    const last = this.sentAt.get(t.taskId) ?? 0;
    if (now || this.now() - last >= UPDATE_EVERY_MS) {
      clearTimeout(this.flushLater.get(t.taskId));
      this.flushLater.delete(t.taskId);
      this.sentAt.set(t.taskId, this.now());
      this.send({ type: 'task.update', task: t });
      return;
    }
    // Many small updates in a second become one.
    if (!this.flushLater.has(t.taskId)) {
      const timer = setTimeout(() => {
        this.flushLater.delete(t.taskId);
        const cur = this.reported.get(t.taskId);
        if (!cur) return;
        this.sentAt.set(t.taskId, this.now());
        this.send({ type: 'task.update', task: cur });
      }, UPDATE_EVERY_MS);
      timer.unref?.();
      this.flushLater.set(t.taskId, timer);
    }
  }

  private sendStatus(): void {
    const live = [...this.reported.values()].filter((t) => !TASK_TERMINAL.has(t.state)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const busy = live.length > 0 || this.d.agent.activeConversations().length > 0;
    const top = live[0];
    this.send({ type: 'pc.status', busy, activity: top ? `${top.title}${top.stage ? ` — ${top.stage}` : ''}`.slice(0, 300) : null });
  }

  // -- the phone's instructions and decisions ---------------------------------------

  private markHandled(id: string): boolean {
    if (this.handled.includes(id)) return false;
    this.handled = [...this.handled, id].slice(-500);
    try {
      fs.writeFileSync(`${this.d.handledFile}.tmp`, JSON.stringify(this.handled));
      fs.renameSync(`${this.d.handledFile}.tmp`, this.d.handledFile);
    } catch (e) {
      this.d.log.warn('remote.handled_save_failed', { error: String(e) });
    }
    return true;
  }

  private async run(c: RemoteCommand): Promise<void> {
    if (!this.markHandled(c.commandId)) return;
    const update = (status: 'accepted' | 'done' | 'failed' | 'rejected', result: string | null) => this.send({ type: 'command.update', commandId: c.commandId, status, result: result?.slice(0, 8000) ?? null });
    this.d.log.info('remote.command', { kind: c.kind, commandId: c.commandId });
    try {
      if (c.kind === 'ask') {
        // A new chat the phone started on this PC keeps the id the phone chose (the phone opens it straight away).
        const title = (c.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 48) || 'From your phone';
        const conv = (c.conversationId && this.d.conversations.get(c.conversationId)) || this.d.conversations.create(title, c.projectId, c.conversationId ?? undefined);
        if (c.spoken) return await this.runSpoken(c, conv.id, update);
        // Exactly as if typed on this PC: the same agent, tools and approvals.
        const r = this.d.agent.send(conv.id, c.text ?? '');
        update('accepted', null);
        const reply = await r.done;
        if (reply.status === 'complete') update('done', reply.content.trim() || 'Done.');
        else update('failed', reply.content.trim() || 'Keo could not finish this.');
      } else if (c.kind === 'cancel_task') {
        update('done', this.cancelOne(c.taskId ?? ''));
      } else {
        update('done', this.stopAll());
      }
    } catch (e) {
      update('failed', e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Said on a phone call: plain steps ("open Chrome") are done at once; the rest is Keo's agent, with
   * the same approvals as always. New words while it works start something new next to it, or change
   * what it is doing ("no, the blue one").
   */
  private async runSpoken(c: RemoteCommand, conversationId: string, update: (status: 'accepted' | 'done' | 'failed' | 'rejected', result: string | null) => void): Promise<void> {
    const text = c.text ?? '';
    update('accepted', null);
    const quick = (await this.d.quick?.(text).catch(() => null)) ?? { done: false as const, already: [] };
    if (quick.done) return update('done', quick.say);
    let conv = conversationId;
    if (this.d.agent.activeConversations().includes(conv)) {
      const kind = whileBusy(text);
      if (kind === 'new') conv = this.d.conversations.create(text.replace(/\s+/g, ' ').slice(0, 48), c.projectId).id;
      else {
        if (kind === 'change') this.d.agent.cancel(conv);
        // 'after' waits as long as the work takes; a change only until the old work has stopped.
        const until = this.now() + (kind === 'change' ? 10_000 : 2 * 3_600_000);
        while (this.now() < until && this.d.agent.activeConversations().includes(conv)) await new Promise((r) => setTimeout(r, 100));
      }
    }
    const r = this.d.agent.send(conv, quick.already.length ? `${text}\n\n(Already done just now, do not repeat: ${quick.already.join(' ')})` : text, { voice: true });
    const reply = await r.done;
    if (reply.status === 'complete') update('done', reply.content.trim() || 'Done.');
    // Stopped, or changed by the user's next words: nothing went wrong.
    else if (reply.status === 'cancelled' || reply.status === 'interrupted') update('rejected', 'Stopped.');
    else update('failed', reply.content.trim() || 'Keo could not finish this.');
  }

  private cancelOne(taskId: string): string {
    const work = this.d.work?.stop(taskId);
    if (work) return work;
    const chat = this.reported.get(taskId);
    if ((chat?.kind === 'chat' || chat?.kind === 'build') && chat.conversationId) return this.d.agent.cancel(chat.conversationId) ? `Stopped: ${chat.title}.` : `“${chat.title}” had already finished.`;
    const task = this.d.tasks.get(taskId);
    if (!task) return 'That task is not on this PC any more.';
    if (TASK_TERMINAL.has(task.state)) return `“${task.title}” had already ${task.state === 'completed' ? 'finished' : task.state}.`;
    const after = this.d.tasks.cancel(taskId);
    return after.state === 'outcome_uncertain' ? `Asked “${task.title}” to stop, but it was in the middle of an action that may have happened. Check it on the PC.` : `Stopped: ${task.title}.`;
  }

  /** Stop all work: queued and running actions and every chat turn; says what stopped and what could not. */
  private stopAll(): string {
    const stopped: string[] = [];
    const notStopped: string[] = [];
    // Jobs first, as jobs: stopping only their chat would start the next one waiting.
    const work = this.d.work?.stopAll();
    stopped.push(...(work?.stopped ?? []));
    notStopped.push(...(work?.notStopped ?? []));
    for (const conv of this.d.agent.activeConversations()) {
      const title = this.d.conversations.get(conv)?.title ?? 'a chat';
      (this.d.agent.cancel(conv) ? stopped : notStopped).push(title);
    }
    for (const t of this.d.tasks.list()) {
      if (TASK_TERMINAL.has(t.state) || t.state === 'cancelling') continue;
      try {
        const after = this.d.tasks.cancel(t.id);
        if (after.state === 'outcome_uncertain') notStopped.push(`${t.title} (it may already have happened)`);
        else stopped.push(t.title);
      } catch {
        notStopped.push(t.title);
      }
    }
    if (!stopped.length && !notStopped.length) return 'Nothing was running on your PC.';
    return [stopped.length ? `Stopped: ${stopped.join('; ')}.` : '', notStopped.length ? `Could not stop: ${notStopped.join('; ')}.` : ''].filter(Boolean).join(' ');
  }

  private decided(m: Extract<ServerMessage, { type: 'approval.decision' }>): void {
    if (!this.markHandled(`approval:${m.approvalId}:${m.inputHash}`)) return;
    let ok = false;
    let message: string;
    try {
      this.decidedOnPhone.add(m.stepId);
      if (m.decision === 'approve') {
        // The task engine re-checks the step and its exact input; a changed action is refused.
        this.d.tasks.approveStep(m.stepId, m.inputHash);
        message = 'Approved on your phone. Keo is doing it now.';
      } else {
        this.d.tasks.denyStep(m.stepId);
        message = 'Declined on your phone. Keo will not do it.';
      }
      ok = true;
    } catch (e) {
      this.decidedOnPhone.delete(m.stepId);
      message = e instanceof Error ? e.message : String(e);
    }
    this.d.log.info('remote.approval', { decision: m.decision, ok });
    this.send({ type: 'approval.outcome', approvalId: m.approvalId, ok, message });
  }
  // -- files between the phone and this PC ----------------------------------------------------------

  private async deviceHttp(op: string, init: RequestInit = {}): Promise<Response> {
    await this.d.account.fresh();
    const token = this.d.account.token();
    const c = this.credential();
    if (!token || !c) throw new Error('Keo Remote is not connected. Turn it on in Settings → Phone.');
    let r: Response;
    try {
      r = await this.d.fetch(`${this.d.gatewayUrl}/remote/${op}`, { ...init, headers: { authorization: `Bearer ${token}`, 'x-keo-device': `${c.deviceId}.${c.secret}`, ...((init.headers as Record<string, string>) ?? {}) } });
    } catch {
      throw new Error('Keo could not reach Keo Cloud. Check your internet connection.');
    }
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(j.error?.message ?? `Keo Cloud answered ${r.status}.`);
    }
    return r;
  }

  /** A file for this PC is ready: download it, check it, save it in Downloads\Keo, tell Keo Cloud it arrived. */
  private async incoming(f: RemoteFile): Promise<void> {
    const me = this.credential()?.deviceId;
    if (!me || f.toDeviceId !== me || f.status !== 'ready' || this.fetching.has(f.transferId)) return;
    this.fetching.add(f.transferId);
    let file: string | null = null;
    let fd: number | null = null;
    try {
      // Written to disk piece by piece and checked as it comes (big files never sit whole in memory).
      fs.mkdirSync(this.d.filesDir, { recursive: true });
      file = freeName(this.d.filesDir, f.name);
      fd = fs.openSync(file, 'wx');
      const whole = crypto.createHash('sha256');
      const pieces: string[] = [];
      let size = 0;
      for (let n = 0; n < f.chunks; n++) {
        const piece = Buffer.from(await (await this.deviceHttp(`files/${f.transferId}/${n}`)).arrayBuffer());
        if (f.check === 'pieces') pieces.push(crypto.createHash('sha256').update(piece).digest('hex'));
        else whole.update(piece);
        fs.writeSync(fd, piece);
        size += piece.length;
      }
      fs.closeSync(fd);
      fd = null;
      const sha = f.check === 'pieces' ? crypto.createHash('sha256').update(pieceDigestsJoined(pieces)).digest('hex') : whole.digest('hex');
      if (size !== f.size || sha !== f.sha256) throw new Error('The file arrived damaged.');
      const saved = file;
      file = null;
      await this.deviceHttp(`files/${f.transferId}/received`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: `Saved on the PC in ${saved}` }) });
      const from = this.devices.find((x) => x.id === f.fromDeviceId)?.name ?? 'your phone';
      this.d.log.info('remote.file_received', { size: f.size });
      this.d.fileReceived?.({ name: path.basename(saved), path: saved, from });
    } catch (e) {
      this.d.log.warn('remote.file_failed', { error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (fd !== null) fs.closeSync(fd);
      // A half-written or damaged file is not left behind in Downloads\Keo.
      if (file) fs.rmSync(file, { force: true });
      this.fetching.delete(f.transferId);
    }
  }

  /** The phone a file goes to: the one asked for, else the one online (or seen) most recently. */
  phones(): RemoteDevice[] {
    return this.devices.filter((x) => x.kind === 'phone' && !x.revokedAt).sort((a, b) => Number(b.online) - Number(a.online) || (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''));
  }

  /** Sends a file on this PC to the user's phone (through Keo Cloud, kept there until the phone takes it, at most 24 hours). */
  async sendFile(file: string, phoneId?: string, onProgress?: (done: number) => void): Promise<{ name: string; size: number; phone: string }> {
    if (!this.enabled || !this.connected) throw new Error('Keo Remote is not connected. Turn it on in Settings → Phone.');
    const phone = phoneId ? this.phones().find((p) => p.id === phoneId) : this.phones()[0];
    if (!phone) throw new Error('No phone is connected to this Keo account yet. Sign in to the Keo app on the phone first.');
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error('That is not a file.');
    if (stat.size > FILE_MAX_BYTES_PIECES) throw new Error(`Files up to ${FILE_MAX_BYTES_PIECES / 1024 / 1024} MB can be sent to the phone.`);
    if (stat.size === 0) throw new Error('That file is empty.');
    const check = fileCheckFor(stat.size);
    if (check === 'pieces' && !takesBigFiles(phone)) throw new Error(`Files over ${FILE_MAX_BYTES / 1024 / 1024} MB need the latest Keo app on ${phone.name}. Update it, open it once, then send again.`);
    const size = stat.size;
    const chunks = Math.ceil(size / FILE_CHUNK_BYTES);
    // Read from disk one piece at a time: hashed first, then sent (a 200 MB video never sits whole in memory).
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(FILE_CHUNK_BYTES);
      const piece = (n: number) => {
        const len = Math.min(FILE_CHUNK_BYTES, size - n * FILE_CHUNK_BYTES);
        const got = fs.readSync(fd, buf, 0, len, n * FILE_CHUNK_BYTES);
        if (got !== len) throw new Error('The file changed while it was being sent. Send it again.');
        return buf.subarray(0, len);
      };
      const whole = crypto.createHash('sha256');
      const pieces: string[] = [];
      for (let n = 0; n < chunks; n++) {
        const p = piece(n);
        if (check === 'pieces') pieces.push(crypto.createHash('sha256').update(p).digest('hex'));
        else whole.update(p);
      }
      const sha256 = check === 'pieces' ? crypto.createHash('sha256').update(pieceDigestsJoined(pieces)).digest('hex') : whole.digest('hex');
      const name = path.basename(file);
      const created = (await (
        await this.deviceHttp('files', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: phone.id, name, mime: mimeOf(name), size, sha256, ...(check === 'pieces' ? { check } : {}) }) })
      ).json()) as RemoteFile;
      for (let n = 0; n < created.chunks; n++) {
        await this.deviceHttp(`files/${created.transferId}/${n}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(piece(n)) });
        onProgress?.(Math.min(size, (n + 1) * FILE_CHUNK_BYTES));
      }
      await this.deviceHttp(`files/${created.transferId}/done`, { method: 'POST' });
      this.d.log.info('remote.file_sent', { size });
      return { name, size, phone: phone.name };
    } finally {
      fs.closeSync(fd);
    }
  }
}

/** A name in `dir` that does not overwrite anything ("photo.jpg", then "photo (2).jpg"…). */
function freeName(dir: string, name: string): string {
  // Control characters are removed from file names on purpose.
  // eslint-disable-next-line no-control-regex
  const safe = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file';
  const ext = path.extname(safe);
  const base = safe.slice(0, safe.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    const p = path.join(dir, i === 1 ? safe : `${base} (${i})${ext}`);
    if (!fs.existsSync(p)) return p;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

const MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.pdf': 'application/pdf', '.txt': 'text/plain', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation', '.zip': 'application/zip' };
const mimeOf = (name: string) => MIME[path.extname(name).toLowerCase()] ?? 'application/octet-stream';

function phaseWords(phase: string): string {
  return phase.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/** The action's exact input, readable, for the approval card on the phone. */
export function describeInput(input: unknown): string {
  if (input === null || input === undefined) return '';
  if (typeof input === 'string') return input.slice(0, 4000);
  const lines: string[] = [];
  const walk = (v: unknown, key: string, depth: number) => {
    if (lines.length > 60) return;
    if (v === null || v === undefined || v === '') return;
    if (typeof v === 'object' && depth < 2) {
      if (Array.isArray(v)) v.slice(0, 20).forEach((x, i) => walk(x, `${key}[${i + 1}]`, depth + 1));
      else for (const [k, x] of Object.entries(v)) walk(x, key ? `${key}.${k}` : k, depth + 1);
      return;
    }
    lines.push(`${key}: ${typeof v === 'object' ? JSON.stringify(v).slice(0, 400) : String(v).slice(0, 2000)}`);
  };
  walk(input, '', 0);
  return lines.join('\n').slice(0, 4000);
}
