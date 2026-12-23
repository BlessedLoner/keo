import { File } from 'expo-file-system';
import * as SQLite from 'expo-sqlite';
import { originOf, previewOf, type ChatStore, type DirtyRow, type PhoneConversation, type PhoneMessage, type SaveOptions } from './lib/chatStore';

/**
 * The phone's chats in SQLite (one database per Keo account, so signing in with another account
 * never mixes chats). Same behaviour as MemoryChatStore, which the tests use.
 */
const fileOf = (userId: string) => `keo-${userId.replace(/[^A-Za-z0-9-]/g, '')}.db`;

/** Deletes an account's chats from this phone, with the pictures and videos they hold (its Keo account was deleted). */
export async function deleteChatStore(userId: string): Promise<void> {
  const db = await SQLite.openDatabaseAsync(fileOf(userId));
  const kept = [...(await db.getAllAsync<{ t: string }>('SELECT value AS t FROM meta')), ...(await db.getAllAsync<{ t: string }>('SELECT meta AS t FROM messages'))];
  for (const uri of new Set(kept.flatMap((r) => r.t.match(/file:\/\/[^"\\]*\/keo-creations\/[^"\\]+/g) ?? []))) {
    try {
      new File(uri).delete();
    } catch {
      /* already gone */
    }
  }
  // Emptied first: the app may still hold the file open, and then it can only be removed later.
  await db.execAsync('DELETE FROM messages; DELETE FROM conversations; DELETE FROM dirty; DELETE FROM meta; VACUUM;');
  await db.closeAsync();
  await SQLite.deleteDatabaseAsync(fileOf(userId)).catch(() => undefined);
}

export async function openChatStore(userId: string): Promise<ChatStore> {
  const db = await SQLite.openDatabaseAsync(fileOf(userId));
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}');
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);
    CREATE TABLE IF NOT EXISTS dirty (kind TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT, deleted INTEGER NOT NULL, version INTEGER NOT NULL, PRIMARY KEY (kind, id));
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Replies being written when the app closed are kept, labelled honestly.
  await db.runAsync("UPDATE messages SET status = 'interrupted' WHERE status = 'streaming'");
  let version = (await db.getFirstAsync<{ v: number | null }>('SELECT MAX(version) AS v FROM dirty'))?.v ?? 0;

  type ConvRow = { id: string; title: string; project_id: string | null; created_at: string; updated_at: string };
  type MsgRow = { id: string; conversation_id: string; role: PhoneMessage['role']; content: string; status: PhoneMessage['status']; created_at: string; meta: string };
  const conv = (r: ConvRow): PhoneConversation => ({ id: r.id, title: r.title, projectId: r.project_id, createdAt: r.created_at, updatedAt: r.updated_at });
  const msg = (r: MsgRow): PhoneMessage => {
    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(r.meta) as Record<string, unknown>;
    } catch {
      /* keep empty */
    }
    return { id: r.id, conversationId: r.conversation_id, role: r.role, content: r.content, status: r.status, createdAt: r.created_at, meta };
  };
  const mark = async (kind: 'conv' | 'msg', id: string, conversationId: string | null, deleted: boolean, o?: SaveOptions) => {
    if (o?.fromSync) return;
    await db.runAsync('INSERT OR REPLACE INTO dirty (kind, id, conversation_id, deleted, version) VALUES (?, ?, ?, ?, ?)', [kind, id, conversationId, deleted ? 1 : 0, ++version]);
  };

  return {
    conversations: async () => (await db.getAllAsync<ConvRow>('SELECT * FROM conversations ORDER BY updated_at DESC LIMIT 500')).map(conv),
    summaries: async () =>
      (
        await db.getAllAsync<ConvRow & { first_meta: string | null; last_text: string | null }>(
          `SELECT c.*,
             (SELECT meta FROM messages m WHERE m.conversation_id = c.id ORDER BY created_at ASC, rowid ASC LIMIT 1) AS first_meta,
             (SELECT content FROM messages m WHERE m.conversation_id = c.id AND m.role != 'note' ORDER BY created_at DESC, rowid DESC LIMIT 1) AS last_text
           FROM conversations c ORDER BY updated_at DESC LIMIT 500`,
        )
      ).map((r) => {
        let first: Record<string, unknown> | null = null;
        try {
          first = r.first_meta ? (JSON.parse(r.first_meta) as Record<string, unknown>) : null;
        } catch {
          first = {};
        }
        return { ...conv(r), origin: originOf(first), preview: previewOf(r.last_text) };
      }),
    conversation: async (id) => {
      const r = await db.getFirstAsync<ConvRow>('SELECT * FROM conversations WHERE id = ?', [id]);
      return r ? conv(r) : null;
    },
    messages: async (id) => (await db.getAllAsync<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', [id])).map(msg),
    message: async (id) => {
      const r = await db.getFirstAsync<MsgRow>('SELECT * FROM messages WHERE id = ?', [id]);
      return r ? msg(r) : null;
    },
    saveConversation: async (c, o) => {
      await db.runAsync('INSERT OR REPLACE INTO conversations (id, title, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [c.id, c.title, c.projectId, c.createdAt, c.updatedAt]);
      await mark('conv', c.id, null, false, o);
    },
    saveMessage: async (m, o) => {
      await db.runAsync('INSERT OR REPLACE INTO messages (id, conversation_id, role, content, status, created_at, meta) VALUES (?, ?, ?, ?, ?, ?, ?)', [m.id, m.conversationId, m.role, m.content, m.status, m.createdAt, JSON.stringify(m.meta ?? {})]);
      await mark('msg', m.id, m.conversationId, false, o);
    },
    deleteConversation: async (id, o) => {
      await db.runAsync('DELETE FROM messages WHERE conversation_id = ?', [id]);
      await db.runAsync('DELETE FROM conversations WHERE id = ?', [id]);
      await mark('conv', id, null, true, o);
    },
    deleteMessage: async (id, o) => {
      const r = await db.getFirstAsync<{ conversation_id: string }>('SELECT conversation_id FROM messages WHERE id = ?', [id]);
      await db.runAsync('DELETE FROM messages WHERE id = ?', [id]);
      if (r) await mark('msg', id, r.conversation_id, true, o);
    },
    dirty: async (limit) =>
      (await db.getAllAsync<{ kind: 'conv' | 'msg'; id: string; conversation_id: string | null; deleted: number; version: number }>("SELECT * FROM dirty ORDER BY CASE kind WHEN 'conv' THEN 0 ELSE 1 END, version LIMIT ?", [limit])).map(
        (r): DirtyRow => ({ kind: r.kind, id: r.id, conversationId: r.conversation_id, deleted: !!r.deleted, version: r.version }),
      ),
    clearDirty: async (rows) => {
      for (const r of rows) await db.runAsync('DELETE FROM dirty WHERE kind = ? AND id = ? AND version = ?', [r.kind, r.id, r.version]);
    },
    getMeta: async (key) => (await db.getFirstAsync<{ value: string }>('SELECT value FROM meta WHERE key = ?', [key]))?.value ?? null,
    setMeta: async (key, value) => {
      await db.runAsync('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [key, value]);
    },
  };
}
