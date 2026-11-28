/**
 * Chat sync between the user's devices (PC, phone) through Keo Cloud: the same conversations and
 * messages, with the same ids, everywhere. Devices push what changed and pull everything newer than
 * the last change they have (`rev`, given by the cloud in one order for the whole account). Keo Cloud
 * stores it encrypted; a newer edit of the same item wins (by `updatedAt`).
 */

export interface SyncConversation {
  kind: 'conv';
  id: string;
  updatedAt: string;
  deleted?: boolean;
  title?: string;
  projectId?: string | null;
  createdAt?: string;
}

export interface SyncMessage {
  kind: 'msg';
  id: string;
  conversationId: string;
  updatedAt: string;
  deleted?: boolean;
  role?: 'user' | 'assistant' | 'note';
  content?: string;
  status?: 'complete' | 'interrupted' | 'error' | 'cancelled';
  createdAt?: string;
  /** A small, safe part of the message's details (model, tools used, attachment names); never picture bytes. */
  meta?: Record<string, unknown>;
}

export type SyncChange = SyncConversation | SyncMessage;

/** Chat sync on the PC, as Settings shows it. */
export interface ChatSyncStatus {
  enabled: boolean;
  signedIn: boolean;
  /** Changes on this PC not sent yet. */
  pending: number;
  lastSyncAt: string | null;
  error: string | null;
}
export type PulledChange = SyncChange & { rev: number };

export const SYNC_PUSH_MAX = 100;
export const SYNC_PULL_MAX = 200;
/** Longest message text that syncs (longer is cut, and says so). */
export const SYNC_TEXT_MAX = 60_000;

const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(v);
const iso = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));
const ROLES = new Set(['user', 'assistant', 'note']);
const STATUSES = new Set(['complete', 'interrupted', 'error', 'cancelled']);

/** A pushed change if its shape is right (the cloud never trusts a device's data), else null. */
export function checkSyncChange(c: unknown): SyncChange | null {
  if (!c || typeof c !== 'object') return null;
  const m = c as Record<string, unknown>;
  if (!id(m.id) || !iso(m.updatedAt)) return null;
  const deleted = m.deleted === true;
  if (m.kind === 'conv') {
    if (deleted) return { kind: 'conv', id: m.id, updatedAt: m.updatedAt, deleted: true };
    if (typeof m.title !== 'string' || m.title.length > 300 || !iso(m.createdAt)) return null;
    if (m.projectId !== undefined && m.projectId !== null && !id(m.projectId)) return null;
    return { kind: 'conv', id: m.id, updatedAt: m.updatedAt, title: m.title, projectId: (m.projectId as string | null | undefined) ?? null, createdAt: m.createdAt };
  }
  if (m.kind === 'msg') {
    if (!id(m.conversationId)) return null;
    if (deleted) return { kind: 'msg', id: m.id, conversationId: m.conversationId, updatedAt: m.updatedAt, deleted: true };
    if (!ROLES.has(String(m.role)) || !STATUSES.has(String(m.status)) || typeof m.content !== 'string' || m.content.length > SYNC_TEXT_MAX + 200 || !iso(m.createdAt)) return null;
    const meta = m.meta && typeof m.meta === 'object' && !Array.isArray(m.meta) ? (m.meta as Record<string, unknown>) : {};
    if (JSON.stringify(meta).length > 16_000) return null;
    return { kind: 'msg', id: m.id, conversationId: m.conversationId, updatedAt: m.updatedAt, role: m.role as SyncMessage['role'], content: m.content, status: m.status as SyncMessage['status'], createdAt: m.createdAt, meta };
  }
  return null;
}
