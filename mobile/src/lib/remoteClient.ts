import {
  DEFAULT_PUSH_PREFS,
  FILE_CHUNK_BYTES,
  FILE_MAX_BYTES,
  FILE_MAX_BYTES_PIECES,
  fileCheckFor,
  pieceDigestsJoined,
  takesBigFiles,
  type DeviceKind,
  type RemoteFile,
  REMOTE_PROTOCOL,
  type PhoneMessage,
  type PushPrefs,
  type RemoteCommand,
  type RemoteSnapshot,
  type ServerMessage,
} from '../../../src/shared/remoteProtocol';
import { applyEvent, EMPTY_SNAPSHOT } from './remoteState';

/**
 * Keo Remote on the phone: connects OUT to Keo Cloud (like the PC), keeps the account's live state
 * (the PC, its tasks, approvals, instructions, activity) and sends the user's instructions and
 * decisions. Nothing here touches the PC directly; the PC's own Keo decides and acts. Pure (no React
 * Native imports): the app passes in fetch, WebSocket and secure storage.
 */

export interface WsLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface RemoteView {
  connected: boolean;
  snapshot: RemoteSnapshot;
  error: string | null;
}

interface Credential {
  userId: string;
  deviceId: string;
  secret: string;
}

export interface RemoteClientDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  WebSocket: new (url: string, protocols: string[]) => WsLike;
  /** Keo Cloud's gateway (https://…/v1). */
  gatewayUrl: string;
  auth: { token(): Promise<string | null>; userId(): string | null };
  secret: { get(): Promise<string | null>; set(v: string): Promise<void>; delete(): Promise<void> };
  device: { name: string; platform: string; appVersion: string };
  onView?: (v: RemoteView) => void;
  /** Synced chats changed on another device. */
  onSync?: () => void;
  newId?: () => string;
  /** SHA-256 of bytes, as hex (the phone's native hashing). */
  sha256?: (bytes: Uint8Array) => Promise<string>;
}

const OPEN = 1;
const FINAL: ReadonlySet<string> = new Set(['done', 'failed', 'rejected', 'expired']);

export class RemoteClient {
  private ws: WsLike | null = null;
  private view: RemoteView = { connected: false, snapshot: EMPTY_SNAPSHOT, error: null };
  private wanted = false;
  private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private ping: ReturnType<typeof setInterval> | null = null;
  private lastSeq = 0;
  private readonly waiting = new Map<string, { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private seenAt = 0;
  /** Questions to the PC waiting for its final answer (by the phone's own id). */
  private readonly finals = new Map<string, (c: RemoteCommand) => void>();

  constructor(private readonly d: RemoteClientDeps) {}

  current(): RemoteView {
    return this.view;
  }

  private set(v: Partial<RemoteView>): void {
    this.view = { ...this.view, ...v };
    this.d.onView?.(this.view);
  }

  // -- connection ---------------------------------------------------------------

  async start(): Promise<void> {
    this.wanted = true;
    await this.open();
  }

  stop(): void {
    this.wanted = false;
    if (this.retry) clearTimeout(this.retry);
    if (this.ping) clearInterval(this.ping);
    this.retry = null;
    this.ping = null;
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close(1000, 'bye');
    } catch {
      /* already closed */
    }
    this.set({ connected: false });
  }

  /** The phone came back to the foreground: reconnect now instead of waiting for the next try. */
  wake(): void {
    if (!this.wanted) return;
    if (this.ws?.readyState === OPEN) return void this.raw({ type: 'snapshot' });
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.attempt = 0;
    void this.open();
  }

  private async credential(): Promise<Credential> {
    const userId = this.d.auth.userId();
    try {
      const c = JSON.parse((await this.d.secret.get()) ?? 'null') as Credential | null;
      if (c && c.userId === userId) return c;
    } catch {
      /* register again */
    }
    const r = await this.http<{ device: { id: string }; secret: string }>('remote/devices', { kind: 'phone', ...this.d.device });
    const c: Credential = { userId: userId ?? '', deviceId: r.device.id, secret: r.secret };
    await this.d.secret.set(JSON.stringify(c));
    return c;
  }

  private async open(): Promise<void> {
    if (!this.wanted || this.ws) return;
    try {
      const token = await this.d.auth.token();
      if (!token) throw new Error('Sign in to your Keo account first.');
      const c = await this.credential();
      const ws = new this.d.WebSocket(`${this.d.gatewayUrl.replace(/^http/, 'ws')}/remote/connect`, [REMOTE_PROTOCOL, `keo-auth.${token}`, `keo-device.${c.deviceId}.${c.secret}`, ...(/^[0-9][0-9A-Za-z.+-]{0,39}$/.test(this.d.device.appVersion) ? [`keo-version.${this.d.device.appVersion}`] : [])]);
      this.ws = ws;
      ws.onopen = () => {
        this.seenAt = Date.now();
        if (this.ping) clearInterval(this.ping);
        this.ping = setInterval(() => {
          if (Date.now() - this.seenAt > 70_000) return ws.close(4000, 'quiet');
          this.raw({ type: 'ping' });
        }, 25_000);
      };
      ws.onmessage = (ev) => {
        this.seenAt = Date.now();
        if (typeof ev.data === 'string') this.receive(ev.data);
      };
      ws.onerror = () => undefined;
      ws.onclose = (ev) => this.closed(ws, ev.code);
    } catch (e) {
      this.set({ connected: false, error: e instanceof Error ? e.message : String(e) });
      this.later();
    }
  }

  private closed(ws: WsLike, code: number): void {
    if (this.ws !== ws) return;
    this.ws = null;
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
    this.set({ connected: false });
    for (const [, w] of this.waiting) w.reject(new Error('The connection to Keo Cloud dropped. Try again.'));
    this.waiting.clear();
    if (code === 4001) {
      void this.d.secret.delete();
      this.set({ error: 'This phone was removed from your Keo account. Sign in again to reconnect.' });
      return;
    }
    this.later();
  }

  private later(): void {
    if (!this.wanted || this.retry) return;
    const wait = Math.min(60_000, 1000 * 2 ** this.attempt) * (0.7 + Math.random() * 0.6);
    this.attempt = Math.min(this.attempt + 1, 6);
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.open();
    }, wait);
  }

  private receive(raw: string): void {
    let m: ServerMessage;
    try {
      m = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }
    if (m.type === 'welcome') {
      this.attempt = 0;
      this.lastSeq = m.seq;
      this.set({ connected: true, error: null, snapshot: m.snapshot });
      return;
    }
    if (m.type === 'event') {
      // Events arrive in order; an old one (already in the snapshot) is skipped.
      if (m.seq <= this.lastSeq) return;
      this.lastSeq = m.seq;
      if (m.event.kind === 'sync') this.d.onSync?.();
      this.set({ snapshot: applyEvent(this.view.snapshot, m.event) });
      if (m.event.kind === 'approval') this.settle(m.event.approval.approvalId, m.event.approval.status !== 'pending');
      if (m.event.kind === 'command') {
        this.settle(m.event.command.clientId, true);
        if (FINAL.has(m.event.command.status)) this.finals.get(m.event.command.clientId)?.(m.event.command);
      }
      return;
    }
    if (m.type === 'error') {
      const w = m.ref ? this.waiting.get(m.ref) : undefined;
      if (w) {
        clearTimeout(w.timer);
        this.waiting.delete(m.ref!);
        w.reject(new Error(m.message));
      } else this.set({ error: m.message });
      return;
    }
    if (m.type === 'revoked') this.closed(this.ws as WsLike, 4001);
  }

  private settle(ref: string, done: boolean): void {
    const w = this.waiting.get(ref);
    if (!w || !done) return;
    clearTimeout(w.timer);
    this.waiting.delete(ref);
    w.resolve();
  }

  private raw(m: PhoneMessage | { type: 'ping' } | { type: 'snapshot' }): boolean {
    if (this.ws?.readyState !== OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  /** Sends and waits until Keo Cloud confirms it (or says why not). */
  private request(ref: string, m: PhoneMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.raw(m)) return reject(new Error('Not connected to Keo Cloud. Check your internet connection.'));
      const timer = setTimeout(() => {
        this.waiting.delete(ref);
        reject(new Error('Keo Cloud did not answer. Try again.'));
      }, 15_000);
      this.waiting.set(ref, { resolve, reject, timer });
    });
  }

  // -- what the user does ---------------------------------------------------------

  private id(): string {
    return this.d.newId?.() ?? `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }

  /** Asks the PC's Keo something (it answers with real task state, and may act under its own rules). */
  ask(pcId: string, text: string, o: { conversationId?: string | null; projectId?: string | null } = {}): Promise<void> {
    const clientId = this.id();
    return this.request(clientId, { type: 'command.send', clientId, targetDeviceId: pcId, kind: 'ask', text, conversationId: o.conversationId ?? null, projectId: o.projectId ?? null });
  }

  /**
   * Asks the PC's Keo and waits for its real answer. When the PC is offline the question stays queued
   * (up to 24 hours) and this says so at once instead of waiting.
   */
  async askAndWait(pcId: string, text: string, o: { conversationId?: string | null; projectId?: string | null; timeoutMs?: number } = {}): Promise<{ status: RemoteCommand['status']; result: string | null }> {
    const clientId = this.id();
    const final = new Promise<RemoteCommand>((resolve) => this.finals.set(clientId, resolve));
    try {
      await this.request(clientId, { type: 'command.send', clientId, targetDeviceId: pcId, kind: 'ask', text, conversationId: o.conversationId ?? null, projectId: o.projectId ?? null });
      const now = this.view.snapshot.commands.find((c) => c.clientId === clientId);
      if (now && FINAL.has(now.status)) return { status: now.status, result: now.result };
      if (now?.status === 'queued') return { status: 'queued', result: null };
      const timeout = new Promise<null>((r) => setTimeout(() => r(null), o.timeoutMs ?? 180_000));
      const c = await Promise.race([final, timeout]);
      return c ? { status: c.status, result: c.result } : { status: 'accepted', result: null };
    } finally {
      this.finals.delete(clientId);
    }
  }

  /** Said on a call: sent to the PC at once; its answer comes back in the snapshot's commands, under this id. */
  async say(pcId: string, text: string, conversationId: string): Promise<string> {
    const clientId = this.id();
    await this.request(clientId, { type: 'command.send', clientId, targetDeviceId: pcId, kind: 'ask', text, conversationId, projectId: null, spoken: true });
    return clientId;
  }

  cancelTask(pcId: string, taskId: string): Promise<void> {
    const clientId = this.id();
    return this.request(clientId, { type: 'command.send', clientId, targetDeviceId: pcId, kind: 'cancel_task', taskId });
  }

  stopAll(pcId: string): Promise<void> {
    const clientId = this.id();
    return this.request(clientId, { type: 'command.send', clientId, targetDeviceId: pcId, kind: 'stop_all' });
  }

  /** Approves (with the PIN) or declines exactly the action that was shown (its input hash). */
  decide(approvalId: string, inputHash: string, decision: 'approve' | 'deny', pin = ''): Promise<void> {
    return this.request(approvalId, { type: 'approval.decide', approvalId, inputHash, decision, pin: decision === 'approve' ? pin : '' });
  }

  registerPush(token: string, prefs: PushPrefs = DEFAULT_PUSH_PREFS): boolean {
    return this.raw({ type: 'push.register', token, prefs });
  }

  // -- files between the phone and the PC ----------------------------------------------------

  private async deviceHttp(op: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.d.auth.token();
    if (!token) throw new Error('Sign in to your Keo account first.');
    const c = await this.credential();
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

  /**
   * Sends a file to the PC through Keo Cloud (it waits there until the PC takes it, at most 24 hours).
   * `read` gives one piece at a time, so a big video never sits whole in the phone's memory; small
   * files may pass `bytes`. Files over 25 MB are checked piece by piece and need Keo 1.27.1 on the PC.
   */
  async sendFile(
    pcId: string,
    file: { name: string; mime: string; bytes?: Uint8Array; size?: number; read?: (offset: number, length: number) => Promise<Uint8Array<ArrayBuffer>> },
    progress?: (done: number) => void,
    receiver?: { kind: DeviceKind; appVersion: string; name?: string },
  ): Promise<RemoteFile> {
    const sha = this.d.sha256;
    if (!sha) throw new Error('This phone cannot check files.');
    const bytes = file.bytes;
    const size = bytes ? bytes.byteLength : (file.size ?? 0);
    const read = bytes ? async (o: number, l: number) => bytes.slice(o, o + l) : file.read;
    if (!read) throw new Error('Nothing to send.');
    if (!size) throw new Error('That file is empty.');
    if (size > FILE_MAX_BYTES_PIECES) throw new Error(`Files up to ${FILE_MAX_BYTES_PIECES / 1024 / 1024} MB can be sent to the PC.`);
    const check = fileCheckFor(size);
    if (check === 'pieces' && receiver && !takesBigFiles(receiver)) throw new Error(`Files over ${FILE_MAX_BYTES / 1024 / 1024} MB need the latest Keo on ${receiver.name ?? 'your PC'}. Update it, then send again.`);
    const chunks = Math.ceil(size / FILE_CHUNK_BYTES);
    const piece = async (n: number) => {
      const len = Math.min(FILE_CHUNK_BYTES, size - n * FILE_CHUNK_BYTES);
      const p = await read(n * FILE_CHUNK_BYTES, len);
      if (p.byteLength !== len) throw new Error('The file changed while it was being sent. Send it again.');
      return p;
    };
    let sha256: string;
    if (check === 'pieces') {
      const pieces: string[] = [];
      for (let n = 0; n < chunks; n++) pieces.push(await sha(await piece(n)));
      sha256 = await sha(pieceDigestsJoined(pieces));
    } else {
      // Up to 25 MB: checked as a whole, as every Keo version expects.
      const all = new Uint8Array(size);
      for (let n = 0; n < chunks; n++) all.set(await piece(n), n * FILE_CHUNK_BYTES);
      sha256 = await sha(all);
    }
    const created = (await (
      await this.deviceHttp('files', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: pcId, name: file.name, mime: file.mime, size, sha256, ...(check === 'pieces' ? { check } : {}) }) })
    ).json()) as RemoteFile;
    for (let n = 0; n < created.chunks; n++) {
      await this.deviceHttp(`files/${created.transferId}/${n}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: await piece(n) });
      progress?.((n + 1) / created.chunks);
    }
    return (await (await this.deviceHttp(`files/${created.transferId}/done`, { method: 'POST' })).json()) as RemoteFile;
  }

  /**
   * Downloads a file the PC sent, one piece at a time into `write` (so big files never sit whole in
   * memory), checked against its SHA-256 at the end. The caller deletes what it wrote if this throws.
   */
  async downloadTo(f: RemoteFile, write: (piece: Uint8Array) => Promise<void>, progress?: (done: number) => void): Promise<void> {
    const sha = this.d.sha256;
    const pieces: string[] = [];
    // Files checked as a whole are at most 25 MB: kept to hash at the end.
    const whole = f.check === 'pieces' ? null : new Uint8Array(f.size);
    let at = 0;
    for (let n = 0; n < f.chunks; n++) {
      const piece = new Uint8Array(await (await this.deviceHttp(`files/${f.transferId}/${n}`)).arrayBuffer());
      if (at + piece.byteLength > f.size) throw new Error('The file arrived damaged. Try again.');
      if (whole) whole.set(piece, at);
      else if (sha) pieces.push(await sha(piece));
      await write(piece);
      at += piece.byteLength;
      progress?.((n + 1) / f.chunks);
    }
    const got = !sha ? f.sha256 : whole ? await sha(whole) : await sha(pieceDigestsJoined(pieces));
    if (at !== f.size || got !== f.sha256) throw new Error('The file arrived damaged. Try again.');
  }

  /** Downloads a file the PC sent (checked against its SHA-256), for the app to keep. */
  async downloadFile(f: RemoteFile, progress?: (done: number) => void): Promise<Uint8Array> {
    const all = new Uint8Array(f.size);
    let at = 0;
    await this.downloadTo(
      f,
      async (p) => {
        all.set(p, at);
        at += p.byteLength;
      },
      progress,
    );
    return all;
  }

  /** Tells Keo Cloud the phone has the file (its copy there is deleted). */
  async fileReceived(transferId: string, note: string): Promise<void> {
    await this.deviceHttp(`files/${transferId}/received`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note }) });
  }

  private async http<T>(op: string, body?: unknown): Promise<T> {
    const token = await this.d.auth.token();
    if (!token) throw new Error('Sign in to your Keo account first.');
    let r: Response;
    try {
      r = await this.d.fetch(`${this.d.gatewayUrl}/${op}`, body === undefined ? { headers: { authorization: `Bearer ${token}` } } : { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new Error('Keo could not reach Keo Cloud. Check your internet connection.');
    }
    const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!r.ok) throw new Error(j.error?.message ?? `Keo Cloud answered ${r.status}.`);
    return j;
  }
}
