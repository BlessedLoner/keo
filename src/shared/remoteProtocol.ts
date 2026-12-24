/**
 * Keo Remote: how the phone, the PC and Keo Cloud talk (one file for all three, no dependencies).
 *
 * The PC and the phone each connect OUT to Keo Cloud over a WebSocket (nothing on the PC listens).
 * The cloud keeps the authoritative state per account — devices, tasks the PC reports, approvals
 * waiting for the user, commands from the phone — and sends everyone a full snapshot on connect,
 * then live events. Commands are structured (never screen streaming or remote mouse/keyboard); the
 * PC's own Keo decides and acts under its normal permission rules.
 */

export const REMOTE_PROTOCOL = 'keo.remote.v1';

/** How long an instruction waits for an offline PC before it expires. */
export const COMMAND_TTL_MS = 24 * 60 * 60 * 1000;
/** How long an approval waits for a decision from the phone (at most). */
export const APPROVAL_TTL_MS = 10 * 60 * 1000;
/** Most devices (PCs + phones) one account may have. */
export const MAX_DEVICES = 10;

/** Largest approval picture (a JPEG data URL), in characters: about 180 KB. */
export const PICTURE_MAX_CHARS = 250_000;

/** Files between the phone and the PC: sent in pieces of this size, kept this long. */
export const FILE_CHUNK_BYTES = 512 * 1024;
export const FILE_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * Largest file checked as a whole (`check` absent): every Keo version understands these. Bigger files
 * use `check: 'pieces'`, so no device and no Keo Cloud request ever holds the whole file in memory.
 */
export const FILE_MAX_BYTES = 25 * 1024 * 1024;
/** Largest file of all (checked piece by piece). */
export const FILE_MAX_BYTES_PIECES = 200 * 1024 * 1024;
/** Most bytes of files waiting for a device, per account. */
export const FILES_PENDING_MAX_BYTES = 500 * 1024 * 1024;

/** Whether a device's Keo takes files checked piece by piece (PC 1.27.1+, Keo Mobile 0.2.0+). */
export function takesBigFiles(d: { kind: DeviceKind; appVersion: string }): boolean {
  return since(d.appVersion, d.kind === 'phone' ? [0, 2, 0] : [1, 27, 1]);
}

/** Whether a PC's Keo opens the phone's video edits in Studio (1.31.0+). */
export const takesReels = (d: { kind: DeviceKind; appVersion: string }): boolean => d.kind === 'desktop' && since(d.appVersion, [1, 31, 0]);

function since(version: string, [x, y, z]: [number, number, number]): boolean {
  const [a = 0, b = 0, c = 0] = version.split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0);
  return a !== x ? a > x : b !== y ? b > y : c >= z;
}

/** How a file of this size is checked: whole (every Keo version) or piece by piece (big files). */
export function fileCheckFor(size: number): 'whole' | 'pieces' {
  return size > FILE_MAX_BYTES ? 'pieces' : 'whole';
}

/**
 * For `check: 'pieces'`: the bytes whose SHA-256 is the file's `sha256` — every piece's own SHA-256
 * (32 bytes each, in order) joined together. Each side hashes the result with its own SHA-256.
 */
export function pieceDigestsJoined(pieceHex: string[]): Uint8Array {
  const out = new Uint8Array(pieceHex.length * 32);
  pieceHex.forEach((h, i) => {
    if (!/^[0-9a-f]{64}$/.test(h)) throw new Error('Not a SHA-256.');
    for (let b = 0; b < 32; b++) out[i * 32 + b] = parseInt(h.slice(b * 2, b * 2 + 2), 16);
  });
  return out;
}

/** A file picked in Settings → Phone to send to the phone, checked before anything leaves the PC. */
export interface SendItem {
  path: string;
  name: string;
  size: number;
  /** Why it cannot be sent (too big, empty, missing); absent when it can. */
  problem?: string;
}

/** What happened to a batch sent to the phone. */
export interface SendOutcome {
  sent: { name: string; size: number }[];
  failed: { name: string; error: string }[];
  phone: string | null;
}

/** A file on its way between two of the account's devices (kept in Keo Cloud until it arrives, at most 24 hours). */
export interface RemoteFile {
  transferId: string;
  fromDeviceId: string;
  toDeviceId: string;
  name: string;
  mime: string;
  size: number;
  /**
   * SHA-256 (hex), checked when it is complete and again by the receiver: of the whole file, or with
   * `check: 'pieces'`, of its pieces' own SHA-256s joined (see pieceDigestsJoined).
   */
  sha256: string;
  /** 'pieces' for big files (Keo 1.27.1 and later); absent: the whole file. */
  check?: 'pieces';
  chunks: number;
  status: 'uploading' | 'ready' | 'delivered' | 'expired' | 'failed';
  createdAt: string;
  expiresAt: string;
  /** Where it was saved, or why it failed (from the receiver). */
  note: string | null;
}

export type DeviceKind = 'desktop' | 'phone';

export interface RemoteDevice {
  id: string;
  kind: DeviceKind;
  name: string;
  platform: string;
  appVersion: string;
  createdAt: string;
  lastSeenAt: string | null;
  online: boolean;
  revokedAt: string | null;
  /** A PC's own report of what it is doing (null when idle or offline). */
  activity: string | null;
  busy: boolean;
  /** A phone that gets push notifications. */
  push: boolean;
}

/** What a phone wants to be told about. Lock-screen text stays generic unless showContent is on. */
export interface PushPrefs {
  approvals: boolean;
  finished: boolean;
  failed: boolean;
  answers: boolean;
  devices: boolean;
  showContent: boolean;
}
export const DEFAULT_PUSH_PREFS: PushPrefs = { approvals: true, finished: true, failed: true, answers: true, devices: true, showContent: false };
export type PushCategory = Exclude<keyof PushPrefs, 'showContent'>;

/**
 * A piece of work on a PC, as the PC's execution engine reports it. `progress` is set only when the
 * engine really measures it (an export's frames, a download's bytes); otherwise the stage and the
 * latest step say where it is.
 */
export type RemoteTaskState = 'queued' | 'running' | 'waiting_approval' | 'waiting_input' | 'cancelling' | 'completed' | 'failed' | 'cancelled';
export const TERMINAL_REMOTE_TASK: ReadonlySet<RemoteTaskState> = new Set(['completed', 'failed', 'cancelled']);

export interface RemoteTask {
  taskId: string;
  deviceId: string;
  kind: 'chat' | 'action' | 'studio' | 'build' | 'job';
  title: string;
  state: RemoteTaskState;
  stage: string | null;
  latest: string | null;
  /** 0..1, only when measured. */
  progress: number | null;
  conversationId: string | null;
  projectId: string | null;
  startedAt: string;
  updatedAt: string;
  outputs: Array<{ name: string; kind: string }>;
  error: string | null;
  /** False: it can only be stopped on the PC. */
  canStop?: boolean;
  /** Its end is told by something else (the chat that asked for it): no notification of its own. */
  quiet?: boolean;
}

/** What the PC wants the user to approve; bound to one step and its exact input (inputHash). */
export interface RemoteApproval {
  approvalId: string;
  deviceId: string;
  taskId: string;
  stepId: string;
  inputHash: string;
  /** "Send an email to Ada". */
  action: string;
  target: string | null;
  /** The exact content (message text, file names, amount), as the PC's approval card shows it. */
  details: string;
  consequences: string[];
  /** Why it always asks (payments, deleting…), when it does. */
  reason: string | null;
  /** A small picture of the page the action is on (a JPEG data URL), e.g. a helper's filled-in form.
   *  Kept only while the approval waits. */
  picture?: string | null;
  createdAt: string;
  expiresAt: string;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'withdrawn';
  decidedAt: string | null;
  /** The phone that decided. */
  decidedBy: string | null;
  /** What happened on the PC after the decision. */
  outcome: string | null;
}

export type CommandKind = 'ask' | 'cancel_task' | 'stop_all';
export type CommandStatus = 'queued' | 'delivered' | 'accepted' | 'done' | 'failed' | 'rejected' | 'expired';

export interface RemoteCommand {
  commandId: string;
  /** The phone's own id for this command (sending twice never runs it twice). */
  clientId: string;
  fromDeviceId: string;
  targetDeviceId: string;
  kind: CommandKind;
  text: string | null;
  conversationId: string | null;
  projectId: string | null;
  taskId: string | null;
  /** Said on a call: the PC does plain steps at once and answers in words to be heard. */
  spoken?: boolean;
  createdAt: string;
  expiresAt: string;
  status: CommandStatus;
  /** The PC's answer (Keo's reply to an ask, or what stopped and what could not). */
  result: string | null;
  updatedAt: string;
}

export interface RemoteActivity {
  id: string;
  at: string;
  kind: 'task_done' | 'task_failed' | 'approval' | 'command' | 'device';
  title: string;
  detail: string | null;
  deviceId: string | null;
  taskId: string | null;
}

/** Keo Remote on the PC, as Settings → Phone shows it. */
export interface RemoteStatus {
  enabled: boolean;
  signedIn: boolean;
  connected: boolean;
  deviceId: string | null;
  deviceName: string;
  error: string | null;
  lastConnectedAt: string | null;
}

export interface RemoteSnapshot {
  devices: RemoteDevice[];
  tasks: RemoteTask[];
  approvals: RemoteApproval[];
  commands: RemoteCommand[];
  activity: RemoteActivity[];
  files: RemoteFile[];
  pinSet: boolean;
}

// ---------------------------------------------------------------------------
// Messages

/** From a PC. */
export type DesktopMessage =
  | { type: 'pc.status'; busy: boolean; activity: string | null }
  | { type: 'task.update'; task: Omit<RemoteTask, 'deviceId'> }
  | { type: 'approval.request'; approval: Pick<RemoteApproval, 'approvalId' | 'taskId' | 'stepId' | 'inputHash' | 'action' | 'target' | 'details' | 'consequences' | 'reason' | 'picture'> & { expiresAt?: string } }
  /** Decided on the PC itself, or the step is gone: the phone's card closes. */
  | { type: 'approval.withdraw'; approvalId: string; reason: string }
  /** What happened after the phone's decision reached the PC. */
  | { type: 'approval.outcome'; approvalId: string; ok: boolean; message: string }
  | { type: 'command.update'; commandId: string; status: 'accepted' | 'done' | 'failed' | 'rejected'; result?: string | null };

/** From a phone. */
export type PhoneMessage =
  | { type: 'command.send'; clientId: string; targetDeviceId: string; kind: CommandKind; text?: string | null; conversationId?: string | null; projectId?: string | null; taskId?: string | null; spoken?: boolean }
  /** inputHash: the exact action the phone showed; a changed action needs a new approval. */
  | { type: 'approval.decide'; approvalId: string; inputHash: string; decision: 'approve' | 'deny'; pin: string }
  /** This phone's Expo push token and what it wants to hear about. */
  | { type: 'push.register'; token: string; prefs: PushPrefs }
  | { type: 'push.unregister' };

export type ClientMessage = DesktopMessage | PhoneMessage | { type: 'ping' } | { type: 'snapshot' };

export type RemoteEvent =
  | { kind: 'device'; device: RemoteDevice }
  | { kind: 'task'; task: RemoteTask }
  | { kind: 'approval'; approval: RemoteApproval }
  | { kind: 'command'; command: RemoteCommand }
  | { kind: 'activity'; activity: RemoteActivity }
  | { kind: 'file'; file: RemoteFile }
  /** Synced chats changed (up to `rev`): devices pull what is new. */
  | { kind: 'sync'; rev: number };

export type ServerMessage =
  | { type: 'welcome'; device: RemoteDevice; seq: number; snapshot: RemoteSnapshot }
  | { type: 'event'; seq: number; event: RemoteEvent }
  /** To the target PC: an instruction to carry out. */
  | { type: 'command'; command: RemoteCommand }
  /** To the PC that asked: the user's decision (single use, for exactly this step and input). */
  | { type: 'approval.decision'; approvalId: string; stepId: string; inputHash: string; decision: 'approve' | 'deny'; by: string }
  | { type: 'error'; code: string; message: string; ref?: string }
  | { type: 'pong' }
  /** This device was removed: the connection closes and its secret no longer works. */
  | { type: 'revoked' };

// ---------------------------------------------------------------------------
// Checking what arrives (the cloud never trusts a device's message shape)

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const optStr = (v: unknown, max: number) => v === undefined || v === null || str(v, max);
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(v);
const optId = (v: unknown) => v === undefined || v === null || id(v);
const TASK_STATES: ReadonlySet<string> = new Set(['queued', 'running', 'waiting_approval', 'waiting_input', 'cancelling', 'completed', 'failed', 'cancelled']);
const TASK_KINDS: ReadonlySet<string> = new Set(['chat', 'action', 'studio', 'build', 'job']);
const COMMAND_KINDS: ReadonlySet<string> = new Set(['ask', 'cancel_task', 'stop_all']);

/** The message if it is one a `kind` device may send, else null. */
export function parseClientMessage(raw: string, kind: DeviceKind): ClientMessage | null {
  if (raw.length > 64_000) return null;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  switch (m.type) {
    case 'ping':
    case 'snapshot':
      return { type: m.type };
    case 'pc.status':
      if (kind !== 'desktop' || typeof m.busy !== 'boolean' || !optStr(m.activity, 300)) return null;
      return { type: 'pc.status', busy: m.busy, activity: (m.activity as string | null | undefined) ?? null };
    case 'task.update': {
      if (kind !== 'desktop') return null;
      const t = m.task as Record<string, unknown> | undefined;
      if (!t || !id(t.taskId) || !TASK_KINDS.has(String(t.kind)) || !str(t.title, 300) || !TASK_STATES.has(String(t.state))) return null;
      if (!optStr(t.stage, 200) || !optStr(t.latest, 500) || !optStr(t.error, 1000) || !optId(t.conversationId) || !optId(t.projectId)) return null;
      if (t.progress !== null && t.progress !== undefined && !(typeof t.progress === 'number' && t.progress >= 0 && t.progress <= 1)) return null;
      if (!str(t.startedAt, 40) || !str(t.updatedAt, 40)) return null;
      const outputs = Array.isArray(t.outputs) ? t.outputs.slice(0, 20).filter((o): o is { name: string; kind: string } => !!o && str((o as { name?: unknown }).name, 200) && str((o as { kind?: unknown }).kind, 40)) : [];
      return {
        type: 'task.update',
        task: {
          taskId: t.taskId,
          kind: t.kind as RemoteTask['kind'],
          title: t.title,
          state: t.state as RemoteTaskState,
          stage: (t.stage as string | null | undefined) ?? null,
          latest: (t.latest as string | null | undefined) ?? null,
          progress: (t.progress as number | null | undefined) ?? null,
          conversationId: (t.conversationId as string | null | undefined) ?? null,
          projectId: (t.projectId as string | null | undefined) ?? null,
          startedAt: t.startedAt,
          updatedAt: t.updatedAt,
          outputs: outputs.map((o) => ({ name: o.name, kind: o.kind })),
          error: (t.error as string | null | undefined) ?? null,
          ...(typeof t.canStop === 'boolean' ? { canStop: t.canStop } : {}),
          ...(t.quiet === true ? { quiet: true } : {}),
        },
      };
    }
    case 'approval.request': {
      if (kind !== 'desktop') return null;
      const a = m.approval as Record<string, unknown> | undefined;
      if (!a || !id(a.approvalId) || !id(a.taskId) || !id(a.stepId) || !str(a.inputHash, 200) || !str(a.action, 300) || !optStr(a.target, 300) || !str(a.details, 8000) || !optStr(a.reason, 300)) return null;
      if (a.expiresAt !== undefined && !str(a.expiresAt, 40)) return null;
      // A picture that is not a small JPEG is left out; the approval itself still goes through.
      const picture = str(a.picture, PICTURE_MAX_CHARS) && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(a.picture) ? a.picture : null;
      const consequences = Array.isArray(a.consequences) ? a.consequences.filter((c): c is string => str(c, 300)).slice(0, 8) : [];
      return {
        type: 'approval.request',
        approval: { approvalId: a.approvalId, taskId: a.taskId, stepId: a.stepId, inputHash: a.inputHash, action: a.action, target: (a.target as string | null | undefined) ?? null, details: a.details, consequences, reason: (a.reason as string | null | undefined) ?? null, ...(picture ? { picture } : {}), ...(a.expiresAt ? { expiresAt: a.expiresAt as string } : {}) },
      };
    }
    case 'approval.withdraw':
      if (kind !== 'desktop' || !id(m.approvalId) || !str(m.reason, 300)) return null;
      return { type: 'approval.withdraw', approvalId: m.approvalId, reason: m.reason };
    case 'approval.outcome':
      if (kind !== 'desktop' || !id(m.approvalId) || typeof m.ok !== 'boolean' || !str(m.message, 1000)) return null;
      return { type: 'approval.outcome', approvalId: m.approvalId, ok: m.ok, message: m.message };
    case 'command.update':
      if (kind !== 'desktop' || !id(m.commandId) || !['accepted', 'done', 'failed', 'rejected'].includes(String(m.status)) || !optStr(m.result, 8000)) return null;
      return { type: 'command.update', commandId: m.commandId, status: m.status as 'accepted' | 'done' | 'failed' | 'rejected', result: (m.result as string | null | undefined) ?? null };
    case 'command.send': {
      if (kind !== 'phone' || !id(m.clientId) || !id(m.targetDeviceId) || !COMMAND_KINDS.has(String(m.kind))) return null;
      if (!optStr(m.text, 4000) || !optId(m.conversationId) || !optId(m.projectId) || !optId(m.taskId)) return null;
      if (m.kind === 'ask' && !(typeof m.text === 'string' && m.text.trim())) return null;
      if (m.kind === 'cancel_task' && !id(m.taskId)) return null;
      return {
        type: 'command.send',
        clientId: m.clientId,
        targetDeviceId: m.targetDeviceId,
        kind: m.kind as CommandKind,
        text: typeof m.text === 'string' ? m.text.trim() : null,
        conversationId: (m.conversationId as string | null | undefined) ?? null,
        projectId: (m.projectId as string | null | undefined) ?? null,
        taskId: (m.taskId as string | null | undefined) ?? null,
        ...(m.kind === 'ask' && m.spoken === true ? { spoken: true } : {}),
      };
    }
    case 'push.register': {
      if (kind !== 'phone' || typeof m.token !== 'string' || !/^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\]$/.test(m.token)) return null;
      const p = (m.prefs ?? {}) as Record<string, unknown>;
      const prefs = Object.fromEntries(Object.entries(DEFAULT_PUSH_PREFS).map(([k, v]) => [k, typeof p[k] === 'boolean' ? p[k] : v])) as unknown as PushPrefs;
      return { type: 'push.register', token: m.token, prefs };
    }
    case 'push.unregister':
      return kind === 'phone' ? { type: 'push.unregister' } : null;
    case 'approval.decide':
      if (kind !== 'phone' || !id(m.approvalId) || !str(m.inputHash, 200) || (m.decision !== 'approve' && m.decision !== 'deny') || !str(m.pin, 12)) return null;
      return { type: 'approval.decide', approvalId: m.approvalId, inputHash: m.inputHash, decision: m.decision, pin: m.pin };
    default:
      return null;
  }
}

/** An approval PIN: 4 to 8 digits. */
export const validPin = (pin: unknown): pin is string => typeof pin === 'string' && /^\d{4,8}$/.test(pin);
