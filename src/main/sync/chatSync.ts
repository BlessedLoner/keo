import fs from 'node:fs';
import type { MessageMeta } from '../../shared/domain';
import { SYNC_PUSH_MAX, SYNC_TEXT_MAX, type ChatSyncStatus, type PulledChange, type SyncChange } from '../../shared/chatSync';
import type { Database } from '../db/database';
import type { Logger } from '../logging/logger';

/**
 * Chat sync on the PC: the same conversations on the user's phone and other PCs. What changed here
 * (noted by database triggers, see migration 6) is sent to Keo Cloud; what changed elsewhere is pulled
 * and saved here with the same ids. Keo Cloud keeps it encrypted. On by default for signed-in users,
 * with a switch in Settings → Phone. Picture bytes and file paths never leave the PC (only names).
 */


export interface ChatSyncDeps {
  db: Database;
  log: Logger;
  account: { signedIn(): boolean; fresh(): Promise<void>; token(): string | null };
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  gatewayUrl: string;
  /** Where the last pulled change number is kept (this account's data folder). */
  stateFile: string;
  enabled: () => boolean;
  /** Conversations changed by a pull (the app refreshes them). */
  pulled?: (conversationIds: string[]) => void;
  changed?: () => void;
  now?: () => number;
}

interface DirtyRow {
  kind: 'conv' | 'msg';
  id: string;
  conversation_id: string | null;
  deleted: number;
  at: string;
}

const POLL_MS = 30_000;
const NUDGE_MS = 1_500;

export class ChatSync {
  private timer: NodeJS.Timeout | null = null;
  private nudgeTimer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private lastSyncAt: string | null = null;
  private error: string | null = null;
  private readonly now: () => number;

  constructor(private readonly d: ChatSyncDeps) {
    this.now = d.now ?? Date.now;
  }

  status(): ChatSyncStatus {
    const pending = this.d.db.get<{ n: number }>('SELECT count(*) AS n FROM sync_dirty')?.n ?? 0;
    return { enabled: this.d.enabled(), signedIn: this.d.account.signedIn(), pending, lastSyncAt: this.lastSyncAt, error: this.error };
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.nudge(0), POLL_MS);
    this.timer.unref?.();
    this.nudge(0);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
    this.timer = null;
    this.nudgeTimer = null;
  }

  /** Something changed here or elsewhere: sync soon (many nudges in a moment become one sync). */
  nudge(delay = NUDGE_MS): void {
    if (this.nudgeTimer) return;
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null;
      void this.sync().catch(() => undefined);
    }, delay);
    this.nudgeTimer.unref?.();
  }

  /** One full round: send everything waiting, then pull everything new. */
  async sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      // Let `this.running` be set before anything below can finish (and clear it).
      await Promise.resolve();
      try {
        do {
          this.again = false;
          if (!this.d.enabled() || !this.d.account.signedIn()) return;
          await this.pushAll();
          await this.pullAll();
          this.lastSyncAt = new Date(this.now()).toISOString();
          this.error = null;
        } while (this.again);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg !== this.error) this.d.log.warn('sync.failed', { error: msg });
        this.error = msg;
      } finally {
        this.running = null;
        this.d.changed?.();
      }
    })();
    return this.running;
  }

  // -- sending ------------------------------------------------------------------

  private async pushAll(): Promise<void> {
    for (let round = 0; round < 200; round++) {
      // Conversations first, so other devices have the chat before its messages.
      const rows = this.d.db.all<DirtyRow>("SELECT * FROM sync_dirty ORDER BY CASE kind WHEN 'conv' THEN 0 ELSE 1 END, at LIMIT ?", [SYNC_PUSH_MAX * 2]);
      if (!rows.length) return;
      const deletedConvs = new Set(rows.filter((r) => r.kind === 'conv' && r.deleted).map((r) => r.id));
      const changes: SyncChange[] = [];
      const sent: DirtyRow[] = [];
      const done: DirtyRow[] = [];
      for (const r of rows) {
        if (changes.length >= SYNC_PUSH_MAX) break;
        // A deleted chat's messages go with it (Keo Cloud deletes them on every device).
        if (r.kind === 'msg' && r.deleted && r.conversation_id && deletedConvs.has(r.conversation_id)) {
          done.push(r);
          continue;
        }
        const c = this.change(r);
        if (c === 'wait') continue;
        if (c === null) {
          done.push(r);
          continue;
        }
        changes.push(c);
        sent.push(r);
      }
      if (changes.length) await this.post({ changes });
      // Only rows unchanged since they were read are cleared (an edit made meanwhile stays queued).
      this.d.db.tx(() => {
        for (const r of [...sent, ...done]) this.d.db.run('DELETE FROM sync_dirty WHERE kind = ? AND id = ? AND at = ?', [r.kind, r.id, r.at]);
      });
      if (!changes.length && !done.length) return; // only replies still being written are left
    }
  }

  /** The change to send for a queued row; 'wait' for a reply still being written; null when there is nothing to send. */
  private change(r: DirtyRow): SyncChange | 'wait' | null {
    const updatedAt = new Date(this.now()).toISOString();
    if (r.kind === 'conv') {
      const c = this.d.db.get<{ id: string; title: string; project_id: string | null; created_at: string; updated_at: string }>('SELECT * FROM conversations WHERE id = ?', [r.id]);
      if (!c) return { kind: 'conv', id: r.id, updatedAt, deleted: true };
      return { kind: 'conv', id: c.id, updatedAt: c.updated_at, title: c.title.slice(0, 300), projectId: c.project_id, createdAt: c.created_at };
    }
    const m = this.d.db.get<{ id: string; conversation_id: string; role: 'user' | 'assistant' | 'note'; content: string; status: string; created_at: string; meta: string }>('SELECT * FROM messages WHERE id = ?', [r.id]);
    if (!m) return r.conversation_id ? { kind: 'msg', id: r.id, conversationId: r.conversation_id, updatedAt, deleted: true } : null;
    if (m.status === 'streaming') return 'wait';
    const content = m.content.length > SYNC_TEXT_MAX ? `${m.content.slice(0, SYNC_TEXT_MAX)}\n\n[The rest of this message is on the PC.]` : m.content;
    return { kind: 'msg', id: m.id, conversationId: m.conversation_id, updatedAt, role: m.role, content, status: m.status as 'complete', createdAt: m.created_at, meta: syncMeta(m.meta) };
  }

  private async post(body: unknown): Promise<void> {
    await this.request('sync/push', { method: 'POST', body: JSON.stringify(body) });
  }

  // -- receiving -------------------------------------------------------------------

  private since(): number {
    try {
      const j = JSON.parse(fs.readFileSync(this.d.stateFile, 'utf8')) as { since?: unknown };
      return typeof j.since === 'number' && j.since >= 0 ? j.since : 0;
    } catch {
      return 0;
    }
  }

  private saveSince(n: number): void {
    fs.writeFileSync(`${this.d.stateFile}.tmp`, JSON.stringify({ since: n }));
    fs.renameSync(`${this.d.stateFile}.tmp`, this.d.stateFile);
  }

  private async pullAll(): Promise<void> {
    const touched = new Set<string>();
    let since = this.since();
    for (let round = 0; round < 500; round++) {
      const r = (await this.request(`sync/pull?since=${since}`)) as { changes: PulledChange[]; rev: number; more: boolean };
      this.apply(r.changes, touched);
      const last = r.changes.length ? r.changes[r.changes.length - 1]!.rev : since;
      since = Math.max(since, last);
      this.saveSince(since);
      if (!r.more) break;
    }
    if (touched.size) this.d.pulled?.([...touched]);
  }

  /** Saves changes from other devices (not noted for sending back). */
  apply(changes: PulledChange[], touched = new Set<string>()): void {
    if (!changes.length) return;
    const db = this.d.db;
    db.tx(() => {
      db.run('UPDATE sync_flags SET applying = 1');
      try {
        for (const c of changes) {
          if (c.kind === 'conv') {
            touched.add(c.id);
            if (c.deleted) {
              db.run('DELETE FROM conversations WHERE id = ?', [c.id]);
              continue;
            }
            const local = db.get<{ updated_at: string }>('SELECT updated_at FROM conversations WHERE id = ?', [c.id]);
            // This PC's own change coming back, or an older one: nothing to do.
            if (local && local.updated_at >= c.updatedAt) continue;
            const project = c.projectId && db.get('SELECT 1 AS x FROM projects WHERE id = ?', [c.projectId]) ? c.projectId : null;
            if (local) db.run('UPDATE conversations SET title = ?, updated_at = ?, project_id = COALESCE(?, project_id) WHERE id = ?', [c.title ?? 'Conversation', c.updatedAt, project, c.id]);
            else db.run('INSERT INTO conversations (id, title, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [c.id, c.title ?? 'Conversation', project, c.createdAt ?? c.updatedAt, c.updatedAt]);
            continue;
          }
          touched.add(c.conversationId);
          if (c.deleted) {
            db.run('DELETE FROM messages WHERE id = ?', [c.id]);
            continue;
          }
          const local = db.get<{ content: string; status: string }>('SELECT content, status FROM messages WHERE id = ?', [c.id]);
          if (local) {
            // Never overwrite a reply this PC is still writing; this PC's own message coming back is skipped
            // (it keeps its full details here).
            if (local.status === 'streaming' || (local.content === c.content && local.status === c.status)) continue;
            db.run('UPDATE messages SET content = ?, status = ? WHERE id = ?', [c.content ?? '', c.status ?? 'complete', c.id]);
            continue;
          }
          if (!db.get('SELECT 1 AS x FROM conversations WHERE id = ?', [c.conversationId])) {
            db.run('INSERT INTO conversations (id, title, project_id, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)', [c.conversationId, 'Synced conversation', c.createdAt ?? c.updatedAt, c.updatedAt]);
          }
          db.run('INSERT INTO messages (id, conversation_id, role, content, status, created_at, meta) VALUES (?, ?, ?, ?, ?, ?, ?)', [c.id, c.conversationId, c.role ?? 'note', c.content ?? '', c.status ?? 'complete', c.createdAt ?? c.updatedAt, JSON.stringify({ ...(c.meta ?? {}), synced: true })]);
          db.run('UPDATE conversations SET updated_at = MAX(updated_at, ?) WHERE id = ?', [c.createdAt ?? c.updatedAt, c.conversationId]);
        }
      } finally {
        db.run('UPDATE sync_flags SET applying = 0');
      }
    });
  }

  private async request(op: string, init: RequestInit = {}): Promise<unknown> {
    await this.d.account.fresh();
    const token = this.d.account.token();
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

/** The part of a message's details other devices may see: no picture bytes, no file paths, no raw tool results. */
export function syncMeta(raw: string): Record<string, unknown> {
  let m: MessageMeta;
  try {
    m = JSON.parse(raw) as MessageMeta;
  } catch {
    return {};
  }
  const out: Record<string, unknown> = {};
  if (m.model) out.model = m.model;
  if (m.error) out.error = String(m.error).slice(0, 500);
  if (m.tools?.length)
    out.tools = m.tools.slice(0, 30).map((t) => ({
      capabilityId: t.capabilityId,
      summary: String(t.summary ?? '').slice(0, 200),
      outcome: t.outcome,
      // The next-step box (a recap, one question, answer buttons): the phone shows it too.
      ...(t.nextStep
        ? { nextStep: { recap: String(t.nextStep.recap ?? '').slice(0, 400), ...(t.nextStep.question ? { question: String(t.nextStep.question).slice(0, 140) } : {}), options: (t.nextStep.options ?? []).slice(0, 3).map((o) => String(o).slice(0, 40)) } }
        : {}),
    }));
  if (m.plan?.steps?.length) out.plan = { steps: m.plan.steps.slice(0, 20).map((s) => ({ title: s.title.slice(0, 200), status: s.status })) };
  if (m.attachments?.length) out.attachments = m.attachments.slice(0, 20).map((a) => ({ name: a.name.slice(0, 200), kind: a.kind, size: a.size }));
  return out;
}
