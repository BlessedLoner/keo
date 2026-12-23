/**
 * Keo Remote's relay: one per Keo account (a Cloudflare Durable Object holds it; see relay.ts).
 * It knows the account's devices, keeps the authoritative state the phone sees (tasks the PC
 * reports, approvals waiting for the user, instructions from the phone and what became of them)
 * and passes messages between the account's PC(s) and phone(s). Everything is checked here, never
 * in the phone's screens: device secrets, the approval PIN, single-use decisions bound to one step
 * and its exact input, who may update what.
 *
 * Written against small interfaces (storage, sockets, clock) so tests run it without Cloudflare.
 */

import {
  APPROVAL_TTL_MS,
  COMMAND_TTL_MS,
  FILE_CHUNK_BYTES,
  FILE_MAX_BYTES,
  FILE_MAX_BYTES_PIECES,
  FILE_TTL_MS,
  FILES_PENDING_MAX_BYTES,
  MAX_DEVICES,
  parseClientMessage,
  pieceDigestsJoined,
  TERMINAL_REMOTE_TASK,
  validPin,
  type ClientMessage,
  type PushCategory,
  type PushPrefs,
  type RemoteActivity,
  type RemoteApproval,
  type RemoteCommand,
  type RemoteDevice,
  type RemoteEvent,
  type RemoteFile,
  type RemoteSnapshot,
  type RemoteTask,
  type ServerMessage,
} from '../../../src/shared/remoteProtocol';

export interface RelayStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(prefix: string): Promise<Map<string, T>>;
}

/** A device's open connection. */
export interface RelaySocket {
  deviceId: string;
  send(data: string): void;
  close(code: number, reason: string): void;
}

/** One push notification for one phone (Expo's push service delivers it). */
export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data: { link: string };
  sound: 'default';
  priority: 'high' | 'default';
  channelId: PushCategory;
}
/** Sends pushes; for each, whether it went and whether the phone's token is gone for good. */
export type SendPush = (messages: PushMessage[]) => Promise<Array<{ ok: boolean; unregistered?: boolean }>>;

interface StoredDevice extends Omit<RemoteDevice, 'online' | 'activity' | 'busy' | 'push'> {
  secretHash: string | null;
  push?: { token: string; prefs: PushPrefs } | null;
}

/** What the lock screen says when the phone did not ask to see details. */
const GENERIC: Record<PushCategory, string> = {
  approvals: 'Open Keo to see what it wants to do.',
  finished: 'Your PC finished a task.',
  failed: 'Something on your PC needs a look.',
  answers: 'Your PC answered.',
  devices: 'A device was added to or removed from your Keo account.',
};
interface PinRecord {
  hash: string;
  salt: string;
  failures: number;
  lockedUntil: number;
}

const KEEP_TASKS = 100;
const KEEP_APPROVALS = 100;
const KEEP_COMMANDS = 200;
const KEEP_ACTIVITY = 200;
const PIN_TRIES = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;
const COMMANDS_PER_MINUTE = 30;
const PBKDF2_ROUNDS = 100_000;

export class RelayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class RelayCore {
  private live = new Map<string, { busy: boolean; activity: string | null }>();
  private recentCommands = new Map<string, number[]>();

  constructor(
    private readonly store: RelayStorage,
    private readonly d: { now: () => number; sockets: () => RelaySocket[]; sendPush?: SendPush },
  ) {}

  private iso(ms = this.d.now()): string {
    return new Date(ms).toISOString();
  }

  // -- devices --------------------------------------------------------------

  private async devices(): Promise<StoredDevice[]> {
    return [...(await this.store.list<StoredDevice>('device:')).values()];
  }

  private view(s: StoredDevice): RemoteDevice {
    const { secretHash: _s, push, ...rest } = s;
    const live = this.live.get(s.id);
    const online = !s.revokedAt && this.d.sockets().some((x) => x.deviceId === s.id);
    return { ...rest, online, busy: online ? (live?.busy ?? false) : false, activity: online ? (live?.activity ?? null) : null, push: !s.revokedAt && !!push };
  }

  /** Tells the account's phones (those that want this kind of news); details only where the phone asked for them. */
  private async notify(category: PushCategory, title: string, detail: string, link: string): Promise<void> {
    if (!this.d.sendPush) return;
    const phones = (await this.devices()).filter((x) => x.kind === 'phone' && !x.revokedAt && x.push && x.push.prefs[category]);
    if (!phones.length) return;
    const messages: PushMessage[] = phones.map((p) => ({
      to: p.push!.token,
      title,
      body: p.push!.prefs.showContent && detail ? detail.slice(0, 180) : GENERIC[category],
      data: { link },
      sound: 'default',
      priority: category === 'approvals' ? 'high' : 'default',
      channelId: category,
    }));
    let results: Array<{ ok: boolean; unregistered?: boolean }>;
    try {
      results = await this.d.sendPush(messages);
    } catch {
      return; // a missed push never breaks the work itself; the app shows the truth when opened
    }
    // A phone that uninstalled Keo (or turned notifications off) stops getting pushes.
    for (const [i, r] of results.entries()) {
      const p = phones[i];
      if (p && r.unregistered) await this.store.put(`device:${p.id}`, { ...p, push: null } satisfies StoredDevice);
    }
  }

  /** A new PC or phone for this account; its secret is returned once and kept only as a hash. */
  async register(input: { kind: unknown; name: unknown; platform: unknown; appVersion: unknown }): Promise<{ device: RemoteDevice; secret: string }> {
    const kind = input.kind === 'desktop' || input.kind === 'phone' ? input.kind : null;
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : '';
    if (!kind || !name) throw new RelayError(400, 'bad_request', 'Say what kind of device this is and give it a name.');
    const active = (await this.devices()).filter((x) => !x.revokedAt);
    if (active.length >= MAX_DEVICES) throw new RelayError(409, 'too_many_devices', `This account already has ${MAX_DEVICES} devices. Remove one you no longer use first.`);
    const secret = randomToken();
    const device: StoredDevice = {
      id: crypto.randomUUID(),
      kind,
      name,
      platform: typeof input.platform === 'string' ? input.platform.slice(0, 40) : '',
      appVersion: typeof input.appVersion === 'string' ? input.appVersion.slice(0, 40) : '',
      createdAt: this.iso(),
      lastSeenAt: null,
      revokedAt: null,
      secretHash: await sha256(secret),
    };
    await this.store.put(`device:${device.id}`, device);
    const view = this.view(device);
    // Every new device is announced on the others (a phone added by someone else is noticed).
    await this.activity({ kind: 'device', title: `${kind === 'phone' ? 'Phone' : 'PC'} added: ${name}`, detail: null, deviceId: device.id, taskId: null });
    await this.broadcast({ kind: 'device', device: view });
    await this.notify('devices', 'New device on your Keo account', `${kind === 'phone' ? 'Phone' : 'PC'} added: ${name}`, 'keo://devices');
    return { device: view, secret };
  }

  /** The device for a connection, if its secret is right and it was not removed. */
  async authenticate(deviceId: string, secret: string): Promise<RemoteDevice> {
    const s = await this.store.get<StoredDevice>(`device:${deviceId}`);
    if (!s || s.revokedAt || !s.secretHash || !timingSafeEqual(s.secretHash, await sha256(secret))) throw new RelayError(401, 'device_not_allowed', 'This device is not connected to your Keo account any more. Connect it again.');
    return this.view(s);
  }

  async rename(deviceId: string, name: unknown): Promise<RemoteDevice> {
    const s = await this.store.get<StoredDevice>(`device:${deviceId}`);
    const n = typeof name === 'string' ? name.trim().slice(0, 60) : '';
    if (!s || s.revokedAt) throw new RelayError(404, 'not_found', 'That device is not on your account.');
    if (!n) throw new RelayError(400, 'bad_request', 'Give the device a name.');
    s.name = n;
    await this.store.put(`device:${s.id}`, s);
    const view = this.view(s);
    await this.broadcast({ kind: 'device', device: view });
    return view;
  }

  /** Removes a device: its secret stops working at once and any open connection closes. */
  async revoke(deviceId: string): Promise<RemoteDevice> {
    const s = await this.store.get<StoredDevice>(`device:${deviceId}`);
    if (!s) throw new RelayError(404, 'not_found', 'That device is not on your account.');
    if (!s.revokedAt) {
      s.revokedAt = this.iso();
      s.secretHash = null;
      s.push = null;
      await this.store.put(`device:${s.id}`, s);
      for (const sock of this.d.sockets().filter((x) => x.deviceId === s.id)) {
        try {
          sock.send(JSON.stringify({ type: 'revoked' } satisfies ServerMessage));
          sock.close(4001, 'device removed');
        } catch {
          /* already gone */
        }
      }
      this.live.delete(s.id);
      // Files to or from a removed device are deleted.
      for (const f of await this.fileList()) {
        if ((f.toDeviceId === s.id || f.fromDeviceId === s.id) && (f.status === 'uploading' || f.status === 'ready')) await this.dropFile(f, 'expired', 'The device was removed from your account.');
      }
      // Instructions waiting for a removed PC never run.
      for (const c of await this.commandList()) {
        if (c.targetDeviceId === s.id && (c.status === 'queued' || c.status === 'delivered')) await this.setCommand({ ...c, status: 'rejected', result: 'The PC was removed from your account.', updatedAt: this.iso() });
      }
      await this.activity({ kind: 'device', title: `${s.kind === 'phone' ? 'Phone' : 'PC'} removed: ${s.name}`, detail: null, deviceId: s.id, taskId: null });
    }
    const view = this.view(s);
    await this.broadcast({ kind: 'device', device: view });
    return view;
  }

  // -- the approval PIN -------------------------------------------------------

  /** Set or change the PIN that approvals from a phone need. Only a PC of this account may (it is where the user sits). */
  async setPin(byDeviceId: string, bySecret: string, pin: unknown): Promise<void> {
    const by = await this.authenticate(byDeviceId, bySecret);
    if (by.kind !== 'desktop') throw new RelayError(403, 'pc_only', 'Set the approval PIN in Keo on your PC.');
    if (!validPin(pin)) throw new RelayError(400, 'bad_pin', 'The PIN must be 4 to 8 digits.');
    const salt = randomToken(16);
    await this.store.put('pin', { hash: await pbkdf2(pin, salt), salt, failures: 0, lockedUntil: 0 } satisfies PinRecord);
    await this.activity({ kind: 'device', title: 'Approval PIN changed', detail: `On ${by.name}`, deviceId: by.id, taskId: null });
  }

  private async checkPin(pin: string): Promise<void> {
    const rec = await this.store.get<PinRecord>('pin');
    if (!rec) throw new RelayError(409, 'no_pin', 'Set an approval PIN in Keo on your PC first (Settings → Phone).');
    const now = this.d.now();
    if (rec.lockedUntil > now) throw new RelayError(429, 'pin_locked', `Too many wrong PINs. Try again in ${Math.ceil((rec.lockedUntil - now) / 60_000)} minutes.`);
    if (validPin(pin) && timingSafeEqual(rec.hash, await pbkdf2(pin, rec.salt))) {
      if (rec.failures) await this.store.put('pin', { ...rec, failures: 0, lockedUntil: 0 });
      return;
    }
    const failures = rec.failures + 1;
    const locked = failures >= PIN_TRIES;
    await this.store.put('pin', { ...rec, failures: locked ? 0 : failures, lockedUntil: locked ? now + PIN_LOCK_MS : 0 });
    throw new RelayError(403, 'wrong_pin', locked ? 'Wrong PIN. Approvals from the phone are locked for 15 minutes.' : `Wrong PIN. ${PIN_TRIES - failures} tries left.`);
  }

  // -- connections ------------------------------------------------------------

  /** A device connected: it gets the whole current state (never assumes it saw every event). */
  async connected(deviceId: string, appVersion?: string): Promise<ServerMessage[]> {
    await this.sweep();
    const s = await this.store.get<StoredDevice>(`device:${deviceId}`);
    if (!s || s.revokedAt) return [{ type: 'revoked' }];
    s.lastSeenAt = this.iso();
    // The version it runs now (it is only told once at sign-in otherwise, and apps update).
    if (appVersion && /^[0-9][0-9A-Za-z.+-]{0,39}$/.test(appVersion)) s.appVersion = appVersion;
    await this.store.put(`device:${s.id}`, s);
    const out: ServerMessage[] = [{ type: 'welcome', device: this.view(s), seq: await this.seq(), snapshot: await this.snapshot() }];
    if (s.kind === 'desktop') {
      // Instructions that waited for this PC, and decisions it has not applied yet.
      for (const c of await this.commandList()) {
        if (c.targetDeviceId !== s.id || (c.status !== 'queued' && c.status !== 'delivered')) continue;
        const delivered = c.status === 'queued' ? await this.setCommand({ ...c, status: 'delivered', updatedAt: this.iso() }) : c;
        out.push({ type: 'command', command: delivered });
      }
      for (const a of await this.approvalList()) {
        if (a.deviceId === s.id && (a.status === 'approved' || a.status === 'denied') && a.outcome === null) out.push(this.decision(a));
      }
    }
    await this.broadcast({ kind: 'device', device: this.view(s) }, deviceId);
    return out;
  }

  async disconnected(deviceId: string): Promise<void> {
    const s = await this.store.get<StoredDevice>(`device:${deviceId}`);
    if (!s) return;
    s.lastSeenAt = this.iso();
    await this.store.put(`device:${s.id}`, s);
    if (!this.d.sockets().some((x) => x.deviceId === deviceId)) this.live.delete(deviceId);
    await this.broadcast({ kind: 'device', device: this.view(s) });
  }

  /** One message from a device; returns what goes back to that device. */
  async message(deviceId: string, raw: string): Promise<ServerMessage[]> {
    const s = await this.store.get<StoredDevice>(`device:${deviceId}`);
    if (!s || s.revokedAt) return [{ type: 'revoked' }];
    const m = parseClientMessage(raw, s.kind);
    if (!m) return [{ type: 'error', code: 'bad_message', message: 'Keo Cloud did not understand that message.' }];
    try {
      return await this.handle(s, m);
    } catch (e) {
      if (e instanceof RelayError) return [{ type: 'error', code: e.code, message: e.message, ...(ref(m) ? { ref: ref(m)! } : {}) }];
      throw e;
    }
  }

  private async handle(s: StoredDevice, m: ClientMessage): Promise<ServerMessage[]> {
    switch (m.type) {
      case 'ping':
        return [{ type: 'pong' }];
      case 'snapshot':
        await this.sweep();
        return [{ type: 'welcome', device: this.view(s), seq: await this.seq(), snapshot: await this.snapshot() }];
      case 'pc.status':
        this.live.set(s.id, { busy: m.busy, activity: m.activity });
        await this.broadcast({ kind: 'device', device: this.view(s) });
        return [];
      case 'task.update': {
        const key = `task:${m.task.taskId}`;
        const before = await this.store.get<RemoteTask>(key);
        if (before && before.deviceId !== s.id) throw new RelayError(403, 'not_yours', 'That task belongs to another PC.');
        const task: RemoteTask = { ...m.task, deviceId: s.id };
        await this.store.put(key, task);
        await this.broadcast({ kind: 'task', task });
        const finished = TERMINAL_REMOTE_TASK.has(task.state) && (!before || !TERMINAL_REMOTE_TASK.has(before.state));
        if (finished && task.state !== 'cancelled') {
          const ok = task.state === 'completed';
          await this.activity({ kind: ok ? 'task_done' : 'task_failed', title: ok ? `Done: ${task.title}` : `Didn’t finish: ${task.title}`, detail: ok ? task.latest : task.error, deviceId: s.id, taskId: task.taskId });
          if (!task.quiet) await this.notify(ok ? 'finished' : 'failed', ok ? 'Keo finished' : 'Keo couldn’t finish', task.title, `keo://task/${task.taskId}`);
        }
        await this.prune('task:', KEEP_TASKS, (t: RemoteTask) => (TERMINAL_REMOTE_TASK.has(t.state) ? 0 : 1) * 1e15 + Date.parse(t.updatedAt));
        return [];
      }
      case 'approval.request': {
        const key = `approval:${m.approval.approvalId}`;
        const before = await this.store.get<RemoteApproval>(key);
        if (before && before.deviceId !== s.id) throw new RelayError(403, 'not_yours', 'That approval belongs to another PC.');
        // The same step asked again with a different action is a new question: the old answer never applies.
        if (before && before.status === 'pending' && before.inputHash === m.approval.inputHash) return [];
        const now = this.d.now();
        const asked = m.approval.expiresAt ? Date.parse(m.approval.expiresAt) : NaN;
        const expires = Math.min(Number.isFinite(asked) ? asked : Infinity, now + APPROVAL_TTL_MS);
        const { expiresAt: _asked, ...asks } = m.approval;
        const approval: RemoteApproval = { ...asks, deviceId: s.id, createdAt: this.iso(now), expiresAt: this.iso(expires), status: 'pending', decidedAt: null, decidedBy: null, outcome: null };
        await this.store.put(key, approval);
        await this.broadcast({ kind: 'approval', approval });
        await this.notify('approvals', 'Keo needs your approval', approval.action, `keo://approval/${approval.approvalId}`);
        await this.prune('approval:', KEEP_APPROVALS, (a: RemoteApproval) => (a.status === 'pending' ? 1 : 0) * 1e15 + Date.parse(a.createdAt));
        return [];
      }
      case 'approval.withdraw': {
        const a = await this.store.get<RemoteApproval>(`approval:${m.approvalId}`);
        if (!a || a.deviceId !== s.id || a.status !== 'pending') return [];
        await this.setApproval({ ...a, status: 'withdrawn', outcome: m.reason });
        return [];
      }
      case 'approval.outcome': {
        const a = await this.store.get<RemoteApproval>(`approval:${m.approvalId}`);
        if (!a || a.deviceId !== s.id || a.outcome !== null) return [];
        await this.setApproval({ ...a, outcome: m.message });
        await this.activity({ kind: 'approval', title: `${a.status === 'approved' ? 'Approved' : 'Declined'}: ${a.action}`, detail: m.message, deviceId: s.id, taskId: a.taskId });
        return [];
      }
      case 'command.update': {
        const c = await this.store.get<RemoteCommand>(`cmd:${m.commandId}`);
        if (!c || c.targetDeviceId !== s.id) throw new RelayError(404, 'not_found', 'No such instruction for this PC.');
        if (['done', 'failed', 'rejected', 'expired'].includes(c.status)) return [];
        const updated = await this.setCommand({ ...c, status: m.status, result: m.result ?? c.result, updatedAt: this.iso() });
        if (m.status !== 'accepted') {
          await this.activity({ kind: 'command', title: m.status === 'done' ? `Done: ${label(updated)}` : `Couldn’t do: ${label(updated)}`, detail: updated.result, deviceId: s.id, taskId: updated.taskId });
          // Answered while the user is still on the call: they heard it.
          if (!(updated.spoken && this.d.now() - Date.parse(updated.createdAt) < 20_000))
            await this.notify(m.status === 'done' ? 'answers' : 'failed', m.status === 'done' ? 'Your PC answered' : 'Your PC couldn’t do it', updated.result ?? label(updated), `keo://command/${updated.commandId}`);
        }
        return [];
      }
      case 'command.send':
        return this.send(s, m);
      case 'push.register':
        await this.store.put(`device:${s.id}`, { ...s, push: { token: m.token, prefs: m.prefs } } satisfies StoredDevice);
        await this.broadcast({ kind: 'device', device: this.view({ ...s, push: { token: m.token, prefs: m.prefs } }) });
        return [];
      case 'push.unregister':
        await this.store.put(`device:${s.id}`, { ...s, push: null } satisfies StoredDevice);
        await this.broadcast({ kind: 'device', device: this.view({ ...s, push: null }) });
        return [];
      case 'approval.decide':
        return this.decide(s, m);
    }
  }

  private async send(from: StoredDevice, m: Extract<ClientMessage, { type: 'command.send' }>): Promise<ServerMessage[]> {
    const now = this.d.now();
    const recent = (this.recentCommands.get(from.id) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= COMMANDS_PER_MINUTE) throw new RelayError(429, 'slow_down', 'Too many instructions in a minute. Wait a moment.');
    this.recentCommands.set(from.id, [...recent, now]);
    const all = await this.commandList();
    // Sending again (a retry after a dropped connection) never runs it twice.
    const same = all.find((c) => c.fromDeviceId === from.id && c.clientId === m.clientId);
    if (same) return [];
    const target = await this.store.get<StoredDevice>(`device:${m.targetDeviceId}`);
    if (!target || target.revokedAt || target.kind !== 'desktop') throw new RelayError(404, 'no_such_pc', 'That PC is not connected to your Keo account.');
    const online = this.d.sockets().some((x) => x.deviceId === target.id);
    const command: RemoteCommand = {
      commandId: crypto.randomUUID(),
      clientId: m.clientId,
      fromDeviceId: from.id,
      targetDeviceId: target.id,
      kind: m.kind,
      text: m.text ?? null,
      conversationId: m.conversationId ?? null,
      projectId: m.projectId ?? null,
      taskId: m.taskId ?? null,
      ...(m.spoken ? { spoken: true } : {}),
      createdAt: this.iso(now),
      expiresAt: this.iso(now + COMMAND_TTL_MS),
      status: online ? 'delivered' : 'queued',
      result: null,
      updatedAt: this.iso(now),
    };
    await this.setCommand(command);
    if (online) this.sendTo(target.id, { type: 'command', command });
    await this.prune('cmd:', KEEP_COMMANDS, (c: RemoteCommand) => (c.status === 'queued' || c.status === 'delivered' ? 1 : 0) * 1e15 + Date.parse(c.createdAt));
    return [];
  }

  private async decide(by: StoredDevice, m: Extract<ClientMessage, { type: 'approval.decide' }>): Promise<ServerMessage[]> {
    await this.sweep();
    const a = await this.store.get<RemoteApproval>(`approval:${m.approvalId}`);
    if (!a) throw new RelayError(404, 'not_found', 'That approval is no longer there.');
    if (a.status === 'expired') throw new RelayError(410, 'expired', 'This approval expired. Ask Keo again, or approve it on your PC.');
    if (a.status !== 'pending') throw new RelayError(409, 'already_decided', a.status === 'withdrawn' ? 'This was already decided on your PC.' : 'This approval was already decided.');
    // What the phone showed must be exactly what waits on the PC.
    if (a.inputHash !== m.inputHash) throw new RelayError(409, 'changed', 'The action changed since your phone showed it. Look at it again.');
    // Saying no is always safe; saying yes needs the PIN.
    if (m.decision === 'approve') await this.checkPin(m.pin);
    const decided = await this.setApproval({ ...a, status: m.decision === 'approve' ? 'approved' : 'denied', decidedAt: this.iso(), decidedBy: by.id });
    this.sendTo(a.deviceId, this.decision(decided));
    return [];
  }

  private decision(a: RemoteApproval): ServerMessage {
    return { type: 'approval.decision', approvalId: a.approvalId, stepId: a.stepId, inputHash: a.inputHash, decision: a.status === 'approved' ? 'approve' : 'deny', by: a.decidedBy ?? '' };
  }

  // -- files between the phone and the PC ---------------------------------------------------

  private async fileList(): Promise<RemoteFile[]> {
    return [...(await this.store.list<RemoteFile>('file:')).values()];
  }

  private async setFile(f: RemoteFile): Promise<RemoteFile> {
    await this.store.put(`file:${f.transferId}`, f);
    await this.broadcast({ kind: 'file', file: f });
    return f;
  }

  /** Deletes a file's bytes (its record stays, for the history). */
  private async dropFile(f: RemoteFile, status: RemoteFile['status'], note: string | null): Promise<void> {
    for (let n = 0; n < f.chunks; n++) {
      await this.store.delete(`fc:${f.transferId}:${n}`);
      if (f.check === 'pieces') await this.store.delete(`fh:${f.transferId}:${n}`);
    }
    await this.setFile({ ...f, status, note: note ?? f.note });
  }

  /** A device starts sending a file to another of the account's devices. */
  async createFile(byId: string, bySecret: string, body: Record<string, unknown>): Promise<RemoteFile> {
    const by = await this.authenticate(byId, bySecret);
    const to = await this.store.get<StoredDevice>(`device:${String(body.to ?? '')}`);
    if (!to || to.revokedAt || to.id === by.id) throw new RelayError(404, 'no_such_device', 'That device is not on your account.');
    // Control characters are removed from file names on purpose.
    // eslint-disable-next-line no-control-regex
    const name = String(body.name ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 120);
    const size = Number(body.size);
    const sha256 = String(body.sha256 ?? '').toLowerCase();
    const mime = /^[\w.+-]+\/[\w.+-]+$/.test(String(body.mime ?? '')) ? String(body.mime) : 'application/octet-stream';
    if (!name || !Number.isInteger(size) || size <= 0 || !/^[0-9a-f]{64}$/.test(sha256)) throw new RelayError(400, 'bad_request', 'Say the file’s name, size and SHA-256.');
    // Big files are checked piece by piece (Keo 1.27.1 and later); older Keo checks the whole file.
    const check = body.check === 'pieces' ? ('pieces' as const) : undefined;
    const max = check ? FILE_MAX_BYTES_PIECES : FILE_MAX_BYTES;
    if (size > max) throw new RelayError(413, 'too_big', check ? `Files can be up to ${max / 1024 / 1024} MB.` : `Files over ${max / 1024 / 1024} MB need the latest Keo on both devices.`);
    const waiting = (await this.fileList()).filter((f) => f.status === 'uploading' || f.status === 'ready').reduce((t, f) => t + f.size, 0);
    if (waiting + size > FILES_PENDING_MAX_BYTES) throw new RelayError(507, 'files_full', 'Too many files are waiting to be picked up. Open Keo on the other device first.');
    const now = this.d.now();
    return this.setFile({ transferId: crypto.randomUUID(), fromDeviceId: by.id, toDeviceId: to.id, name, mime, size, sha256, ...(check ? { check } : {}), chunks: Math.ceil(size / FILE_CHUNK_BYTES), status: 'uploading', createdAt: this.iso(now), expiresAt: this.iso(now + FILE_TTL_MS), note: null });
  }

  async putChunk(byId: string, bySecret: string, transferId: string, n: number, bytes: Uint8Array): Promise<void> {
    const by = await this.authenticate(byId, bySecret);
    const f = await this.store.get<RemoteFile>(`file:${transferId}`);
    if (!f || f.fromDeviceId !== by.id) throw new RelayError(404, 'not_found', 'No such file from this device.');
    if (f.status !== 'uploading') throw new RelayError(409, 'not_uploading', 'This file is not being sent any more.');
    if (!Number.isInteger(n) || n < 0 || n >= f.chunks) throw new RelayError(400, 'bad_chunk', 'No such piece of the file.');
    const want = n === f.chunks - 1 ? f.size - n * FILE_CHUNK_BYTES : FILE_CHUNK_BYTES;
    if (bytes.byteLength !== want) throw new RelayError(400, 'bad_chunk', `This piece should be ${want} bytes.`);
    await this.store.put(`fc:${transferId}:${n}`, bytes);
    // Each piece's own SHA-256, so the finished file is checked without joining it in memory.
    if (f.check === 'pieces') await this.store.put(`fh:${transferId}:${n}`, await hex(new Uint8Array(bytes)));
  }

  /** The sender has sent every piece: it is checked (size and SHA-256) and the other device is told. */
  async finishFile(byId: string, bySecret: string, transferId: string): Promise<RemoteFile> {
    const by = await this.authenticate(byId, bySecret);
    const f = await this.store.get<RemoteFile>(`file:${transferId}`);
    if (!f || f.fromDeviceId !== by.id) throw new RelayError(404, 'not_found', 'No such file from this device.');
    if (f.status !== 'uploading') return f;
    if (f.check === 'pieces') {
      const pieces: string[] = [];
      for (let n = 0; n < f.chunks; n++) {
        const h = await this.store.get<string>(`fh:${transferId}:${n}`);
        if (!h) throw new RelayError(409, 'missing_chunk', `Piece ${n + 1} of ${f.chunks} has not arrived. Send it again.`);
        pieces.push(h);
      }
      if ((await hex(pieceDigestsJoined(pieces) as Uint8Array<ArrayBuffer>)) !== f.sha256) {
        await this.dropFile(f, 'failed', 'The file arrived damaged. Send it again.');
        throw new RelayError(422, 'damaged', 'The file arrived damaged. Send it again.');
      }
      return this.fileReady(f);
    }
    const all = new Uint8Array(f.size);
    let at = 0;
    for (let n = 0; n < f.chunks; n++) {
      const p = await this.store.get<Uint8Array>(`fc:${transferId}:${n}`);
      if (!p) throw new RelayError(409, 'missing_chunk', `Piece ${n + 1} of ${f.chunks} has not arrived. Send it again.`);
      all.set(new Uint8Array(p), at);
      at += p.byteLength;
    }
    if ((await hex(all)) !== f.sha256) {
      await this.dropFile(f, 'failed', 'The file arrived damaged. Send it again.');
      throw new RelayError(422, 'damaged', 'The file arrived damaged. Send it again.');
    }
    return this.fileReady(f);
  }

  private async fileReady(f: RemoteFile): Promise<RemoteFile> {
    const ready = await this.setFile({ ...f, status: 'ready' });
    const to = await this.store.get<StoredDevice>(`device:${f.toDeviceId}`);
    if (to?.kind === 'phone') await this.notify('answers', 'Your PC sent you a file', f.name, `keo://file/${f.transferId}`);
    return ready;
  }

  async getChunk(byId: string, bySecret: string, transferId: string, n: number): Promise<Uint8Array<ArrayBuffer>> {
    const by = await this.authenticate(byId, bySecret);
    const f = await this.store.get<RemoteFile>(`file:${transferId}`);
    if (!f || f.toDeviceId !== by.id) throw new RelayError(404, 'not_found', 'No such file for this device.');
    if (f.status !== 'ready') throw new RelayError(409, 'not_ready', f.status === 'uploading' ? 'The file is still being sent.' : 'This file is no longer here.');
    const p = await this.store.get<Uint8Array>(`fc:${transferId}:${n}`);
    if (!p) throw new RelayError(404, 'not_found', 'No such piece of the file.');
    return new Uint8Array(p);
  }

  /** The receiver has the file (checked on its side): Keo Cloud deletes its copy. */
  async receivedFile(byId: string, bySecret: string, transferId: string, note: unknown): Promise<RemoteFile> {
    const by = await this.authenticate(byId, bySecret);
    const f = await this.store.get<RemoteFile>(`file:${transferId}`);
    if (!f || f.toDeviceId !== by.id) throw new RelayError(404, 'not_found', 'No such file for this device.');
    if (f.status !== 'ready') return f;
    const why = typeof note === 'string' ? note.slice(0, 300) : null;
    await this.dropFile(f, 'delivered', why);
    const from = await this.store.get<StoredDevice>(`device:${f.fromDeviceId}`);
    await this.activity({ kind: 'device', title: `${from?.kind === 'phone' ? 'Phone' : 'PC'} sent “${f.name}”`, detail: why, deviceId: f.toDeviceId, taskId: null });
    return (await this.store.get<RemoteFile>(`file:${transferId}`))!;
  }

  /** Synced chats changed: every connected device is told to pull. */
  async syncChanged(rev: number): Promise<void> {
    await this.broadcast({ kind: 'sync', rev });
  }

  // -- state ------------------------------------------------------------------

  async snapshot(): Promise<RemoteSnapshot> {
    const [devices, tasks, approvals, commands, activity, pin, files] = await Promise.all([
      this.devices(),
      this.store.list<RemoteTask>('task:'),
      this.approvalList(),
      this.commandList(),
      this.store.list<RemoteActivity>('act:'),
      this.store.get<PinRecord>('pin'),
      this.fileList(),
    ]);
    return {
      devices: devices.filter((x) => !x.revokedAt).map((x) => this.view(x)),
      tasks: [...tasks.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      approvals: approvals.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      commands: commands.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      activity: [...activity.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([, v]) => v),
      files: files.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50),
      pinSet: !!pin,
    };
  }

  /** Expires instructions that waited too long for the PC and approvals nobody answered. The next time it should run. */
  async sweep(): Promise<number | null> {
    const now = this.d.now();
    let next: number | null = null;
    const soon = (t: number) => (next = next === null ? t : Math.min(next, t));
    for (const c of await this.commandList()) {
      if (c.status !== 'queued' && c.status !== 'delivered') continue;
      const at = Date.parse(c.expiresAt);
      if (at > now) {
        soon(at);
        continue;
      }
      const expired = await this.setCommand({ ...c, status: 'expired', result: c.status === 'queued' ? 'Your PC was offline for 24 hours, so this was not done.' : 'Your PC did not finish this within 24 hours.', updatedAt: this.iso(now) });
      await this.activity({ kind: 'command', title: `Expired: ${label(expired)}`, detail: expired.result, deviceId: c.targetDeviceId, taskId: c.taskId });
      await this.notify('failed', 'An instruction expired', label(expired), `keo://command/${c.commandId}`);
    }
    for (const f of await this.fileList()) {
      if (f.status !== 'uploading' && f.status !== 'ready') continue;
      const at = Date.parse(f.expiresAt);
      if (at > now) soon(at);
      else await this.dropFile(f, 'expired', f.status === 'ready' ? 'Not picked up within 24 hours.' : 'The upload did not finish.');
    }
    for (const a of await this.approvalList()) {
      if (a.status !== 'pending') continue;
      const at = Date.parse(a.expiresAt);
      if (at > now) soon(at);
      else await this.setApproval({ ...a, status: 'expired' });
    }
    return next;
  }

  private async seq(): Promise<number> {
    return (await this.counter('seq')).value;
  }

  /**
   * Counters kept in memory once read, so two updates handled at the same time (one waiting on a
   * push to Expo, say) never get the same number; each new value is also saved.
   */
  private readonly counters = new Map<string, Promise<{ value: number }>>();
  private counter(key: string): Promise<{ value: number }> {
    let c = this.counters.get(key);
    if (!c) {
      c = this.store.get<number>(key).then((v) => ({ value: v ?? 0 }));
      this.counters.set(key, c);
    }
    return c;
  }
  private async next(key: string): Promise<number> {
    const c = await this.counter(key);
    const n = ++c.value;
    await this.store.put(key, n);
    return n;
  }

  private async approvalList(): Promise<RemoteApproval[]> {
    return [...(await this.store.list<RemoteApproval>('approval:')).values()];
  }

  private async commandList(): Promise<RemoteCommand[]> {
    return [...(await this.store.list<RemoteCommand>('cmd:')).values()];
  }

  private async setCommand(c: RemoteCommand): Promise<RemoteCommand> {
    await this.store.put(`cmd:${c.commandId}`, c);
    await this.broadcast({ kind: 'command', command: c });
    return c;
  }

  private async setApproval(a: RemoteApproval): Promise<RemoteApproval> {
    // The page picture is only for deciding: once decided (or gone) it is not kept.
    if (a.status !== 'pending' && a.picture) a = { ...a, picture: null };
    await this.store.put(`approval:${a.approvalId}`, a);
    await this.broadcast({ kind: 'approval', approval: a });
    return a;
  }

  private async activity(a: Omit<RemoteActivity, 'id' | 'at'>): Promise<void> {
    const item: RemoteActivity = { ...a, id: crypto.randomUUID(), at: this.iso() };
    // Numbered in order, so the newest is first even within the same millisecond.
    const n = await this.next('actn');
    await this.store.put(`act:${String(n).padStart(12, '0')}`, item);
    await this.broadcast({ kind: 'activity', activity: item });
    const all = await this.store.list<RemoteActivity>('act:');
    if (all.size > KEEP_ACTIVITY) for (const key of [...all.keys()].sort().slice(0, all.size - KEEP_ACTIVITY)) await this.store.delete(key);
  }

  /** Keeps the newest `keep` items of a kind (by `rank`, highest kept). */
  private async prune<T>(prefix: string, keep: number, rank: (v: T) => number): Promise<void> {
    const all = await this.store.list<T>(prefix);
    if (all.size <= keep) return;
    const sorted = [...all.entries()].sort((a, b) => rank(b[1]) - rank(a[1]));
    for (const [key] of sorted.slice(keep)) await this.store.delete(key);
  }

  private async broadcast(event: RemoteEvent, except?: string): Promise<void> {
    const seq = await this.next('seq');
    const data = JSON.stringify({ type: 'event', seq, event } satisfies ServerMessage);
    for (const sock of this.d.sockets()) {
      if (sock.deviceId === except) continue;
      try {
        sock.send(data);
      } catch {
        /* a closing socket */
      }
    }
  }

  private sendTo(deviceId: string, m: ServerMessage): void {
    const data = JSON.stringify(m);
    for (const sock of this.d.sockets().filter((x) => x.deviceId === deviceId)) {
      try {
        sock.send(data);
      } catch {
        /* a closing socket */
      }
    }
  }
}

const label = (c: RemoteCommand) => (c.kind === 'ask' ? (c.text ?? '').slice(0, 80) : c.kind === 'stop_all' ? 'Stop all work' : 'Cancel a task');
const ref = (m: ClientMessage): string | null => (m.type === 'command.send' ? m.clientId : m.type === 'approval.decide' ? m.approvalId : null);

async function hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return b64url(b);
}

function b64url(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(s: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
}

async function pbkdf2(pin: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: PBKDF2_ROUNDS }, key, 256);
  return b64url(new Uint8Array(bits));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
