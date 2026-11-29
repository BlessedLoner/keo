import { SYNC_PUSH_MAX, SYNC_TEXT_MAX, type PulledChange, type SyncChange } from '../../../src/shared/chatSync';
import type { ChatStore } from './chatStore';

/**
 * Chat sync on the phone (the same rules as the PC's): send what changed here, then pull what
 * changed elsewhere. A reply still being written waits; this phone's own changes coming back are
 * skipped; a newer edit wins.
 */
export interface PhoneSyncDeps {
  store: ChatStore;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  gatewayUrl: string;
  token: () => Promise<string | null>;
  /** Conversations changed by a pull. */
  pulled?: (ids: string[]) => void;
  now?: () => number;
}

export class PhoneSync {
  private running: Promise<void> | null = null;
  private again = false;
  lastError: string | null = null;

  constructor(private readonly d: PhoneSyncDeps) {}

  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      await Promise.resolve();
      try {
        do {
          this.again = false;
          await this.push();
          await this.pull();
          this.lastError = null;
        } while (this.again);
      } catch (e) {
        this.lastError = e instanceof Error ? e.message : String(e);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async push(): Promise<void> {
    const s = this.d.store;
    for (let round = 0; round < 100; round++) {
      const rows = await s.dirty(SYNC_PUSH_MAX * 2);
      if (!rows.length) return;
      const changes: SyncChange[] = [];
      const sent: typeof rows = [];
      for (const r of rows) {
        if (changes.length >= SYNC_PUSH_MAX) break;
        const now = new Date(this.d.now?.() ?? Date.now()).toISOString();
        if (r.kind === 'conv') {
          const c = await s.conversation(r.id);
          changes.push(c && !r.deleted ? { kind: 'conv', id: c.id, updatedAt: c.updatedAt, title: c.title.slice(0, 300), projectId: c.projectId, createdAt: c.createdAt } : { kind: 'conv', id: r.id, updatedAt: now, deleted: true });
          sent.push(r);
          continue;
        }
        const m = await s.message(r.id);
        if (!m || r.deleted) {
          if (r.conversationId) changes.push({ kind: 'msg', id: r.id, conversationId: r.conversationId, updatedAt: now, deleted: true });
          sent.push(r);
          continue;
        }
        if (m.status === 'streaming') continue;
        const content = m.content.length > SYNC_TEXT_MAX ? `${m.content.slice(0, SYNC_TEXT_MAX)}\n\n[The rest of this message is on the phone.]` : m.content;
        changes.push({ kind: 'msg', id: m.id, conversationId: m.conversationId, updatedAt: now, role: m.role, content, status: m.status as 'complete', createdAt: m.createdAt, meta: syncMeta(m.meta) });
        sent.push(r);
      }
      if (!changes.length) return;
      await this.request('sync/push', { method: 'POST', body: JSON.stringify({ changes }) });
      await s.clearDirty(sent);
    }
  }

  private async pull(): Promise<void> {
    const s = this.d.store;
    const touched = new Set<string>();
    let since = Number((await s.getMeta('sync.since')) ?? 0) || 0;
    for (let round = 0; round < 500; round++) {
      const r = (await this.request(`sync/pull?since=${since}`)) as { changes: PulledChange[]; more: boolean };
      for (const c of r.changes) await this.apply(c, touched);
      if (r.changes.length) since = Math.max(since, r.changes[r.changes.length - 1]!.rev);
      await s.setMeta('sync.since', String(since));
      if (!r.more) break;
    }
    if (touched.size) this.d.pulled?.([...touched]);
  }

  private async apply(c: PulledChange, touched: Set<string>): Promise<void> {
    const s = this.d.store;
    const o = { fromSync: true };
    if (c.kind === 'conv') {
      touched.add(c.id);
      if (c.deleted) return s.deleteConversation(c.id, o);
      const local = await s.conversation(c.id);
      if (local && local.updatedAt >= c.updatedAt) return;
      return s.saveConversation({ id: c.id, title: c.title ?? 'Conversation', projectId: c.projectId ?? local?.projectId ?? null, createdAt: c.createdAt ?? local?.createdAt ?? c.updatedAt, updatedAt: c.updatedAt }, o);
    }
    touched.add(c.conversationId);
    if (c.deleted) return s.deleteMessage(c.id, o);
    const local = await s.message(c.id);
    if (local && (local.status === 'streaming' || (local.content === c.content && local.status === c.status))) return;
    if (!(await s.conversation(c.conversationId))) {
      await s.saveConversation({ id: c.conversationId, title: 'Synced conversation', projectId: null, createdAt: c.createdAt ?? c.updatedAt, updatedAt: c.updatedAt }, o);
    }
    await s.saveMessage({ id: c.id, conversationId: c.conversationId, role: c.role ?? 'note', content: c.content ?? '', status: c.status ?? 'complete', createdAt: c.createdAt ?? local?.createdAt ?? c.updatedAt, meta: local?.meta ?? c.meta ?? {} }, o);
    const conv = await s.conversation(c.conversationId);
    const at = c.createdAt ?? c.updatedAt;
    if (conv && conv.updatedAt < at) await s.saveConversation({ ...conv, updatedAt: at }, o);
  }

  private async request(op: string, init: RequestInit = {}): Promise<unknown> {
    const token = await this.d.token();
    if (!token) throw new Error('Sign in to your Keo account first.');
    let r: Response;
    try {
      r = await this.d.fetch(`${this.d.gatewayUrl}/${op}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    } catch {
      throw new Error('Keo could not reach Keo Cloud. Check your internet connection.');
    }
    const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
    if (!r.ok) throw new Error(j.error?.message ?? `Keo Cloud answered ${r.status}.`);
    return j;
  }
}

/** The part of a message's details other devices may see: never this phone's file locations. */
export function syncMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ['from', 'spoken', 'model', 'error'] as const) if (meta[k] !== undefined) out[k] = meta[k];
  if (Array.isArray(meta.askedPc)) out.askedPc = meta.askedPc;
  if (Array.isArray(meta.attachments)) out.attachments = (meta.attachments as Array<{ name?: unknown; kind?: unknown; size?: unknown }>).slice(0, 20).map((a) => ({ name: String(a.name ?? 'file').slice(0, 200), kind: a.kind === 'image' ? 'image' : 'file', ...(typeof a.size === 'number' ? { size: a.size } : {}) }));
  return out;
}
