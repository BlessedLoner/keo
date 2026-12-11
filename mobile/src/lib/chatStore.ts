/**
 * The phone's chats: the same conversations as the PC (same ids), kept on the phone and synced
 * through Keo Cloud. This file is the shape and an in-memory version (tests); the app keeps them in
 * SQLite (src/sqliteStore.ts). Every change made on the phone is noted as "dirty" until it has been
 * sent; changes that came from sync are not noted (they are never sent back).
 */

export interface PhoneConversation {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PhoneMessageStatus = 'complete' | 'streaming' | 'interrupted' | 'error' | 'cancelled';

export interface PhoneMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'note';
  content: string;
  status: PhoneMessageStatus;
  createdAt: string;
  meta: Record<string, unknown>;
}

export interface DirtyRow {
  kind: 'conv' | 'msg';
  id: string;
  conversationId: string | null;
  deleted: boolean;
  /** Bumped on every change, so a change made while sending stays queued. */
  version: number;
}

export interface SaveOptions {
  /** It came from another device: not sent back. */
  fromSync?: boolean;
}

/** A conversation in a list: where it was started (phone or PC) and its latest words. */
export interface ConversationSummary extends PhoneConversation {
  origin: 'phone' | 'pc';
  preview: string;
}

/**
 * Where a chat was started: the phone marks every message it writes (`from: 'phone'`), so a chat whose
 * first message has that mark is a phone chat; one with no messages yet is too (it was just made here).
 * A chat the phone asked the PC to start is the PC's: its messages are written on the PC.
 */
export function originOf(firstMeta: Record<string, unknown> | null): 'phone' | 'pc' {
  return !firstMeta || firstMeta.from === 'phone' ? 'phone' : 'pc';
}

export function previewOf(text: string | null | undefined): string {
  return (text ?? '').replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

export interface ChatStore {
  conversations(): Promise<PhoneConversation[]>;
  /** Conversations, newest first, with where each was started and its latest words. */
  summaries(): Promise<ConversationSummary[]>;
  conversation(id: string): Promise<PhoneConversation | null>;
  messages(conversationId: string): Promise<PhoneMessage[]>;
  message(id: string): Promise<PhoneMessage | null>;
  saveConversation(c: PhoneConversation, o?: SaveOptions): Promise<void>;
  saveMessage(m: PhoneMessage, o?: SaveOptions): Promise<void>;
  deleteConversation(id: string, o?: SaveOptions): Promise<void>;
  deleteMessage(id: string, o?: SaveOptions): Promise<void>;
  dirty(limit: number): Promise<DirtyRow[]>;
  clearDirty(rows: DirtyRow[]): Promise<void>;
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;
}

/** Ids like the PC's (time + random), unique across devices. */
export function newId(): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  let r = '';
  for (let i = 0; i < 12; i++) r += alphabet[Math.floor(Math.random() * alphabet.length)];
  return `${Date.now().toString(36)}${r}`;
}

export class MemoryChatStore implements ChatStore {
  private convs = new Map<string, PhoneConversation>();
  private msgs = new Map<string, PhoneMessage>();
  private dirt = new Map<string, DirtyRow>();
  private meta = new Map<string, string>();
  private v = 0;

  private mark(kind: 'conv' | 'msg', id: string, conversationId: string | null, deleted: boolean, o?: SaveOptions) {
    if (o?.fromSync) return;
    this.dirt.set(`${kind}:${id}`, { kind, id, conversationId, deleted, version: ++this.v });
  }
  async conversations() {
    return [...this.convs.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async summaries() {
    return (await this.conversations()).map((c) => {
      const ms = [...this.msgs.values()].filter((m) => m.conversationId === c.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const last = [...ms].reverse().find((m) => m.role !== 'note');
      return { ...c, origin: originOf(ms[0]?.meta ?? null), preview: previewOf(last?.content) };
    });
  }
  async conversation(id: string) {
    return this.convs.get(id) ?? null;
  }
  async messages(conversationId: string) {
    return [...this.msgs.values()].filter((m) => m.conversationId === conversationId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async message(id: string) {
    return this.msgs.get(id) ?? null;
  }
  async saveConversation(c: PhoneConversation, o?: SaveOptions) {
    this.convs.set(c.id, { ...c });
    this.mark('conv', c.id, null, false, o);
  }
  async saveMessage(m: PhoneMessage, o?: SaveOptions) {
    this.msgs.set(m.id, { ...m });
    this.mark('msg', m.id, m.conversationId, false, o);
  }
  async deleteConversation(id: string, o?: SaveOptions) {
    this.convs.delete(id);
    for (const m of [...this.msgs.values()]) if (m.conversationId === id) this.msgs.delete(m.id);
    this.mark('conv', id, null, true, o);
  }
  async deleteMessage(id: string, o?: SaveOptions) {
    const m = this.msgs.get(id);
    this.msgs.delete(id);
    if (m) this.mark('msg', id, m.conversationId, true, o);
  }
  async dirty(limit: number) {
    return [...this.dirt.values()].sort((a, b) => Number(b.kind === 'conv') - Number(a.kind === 'conv') || a.version - b.version).slice(0, limit);
  }
  async clearDirty(rows: DirtyRow[]) {
    for (const r of rows) {
      const cur = this.dirt.get(`${r.kind}:${r.id}`);
      if (cur && cur.version === r.version) this.dirt.delete(`${r.kind}:${r.id}`);
    }
  }
  async getMeta(key: string) {
    return this.meta.get(key) ?? null;
  }
  async setMeta(key: string, value: string) {
    this.meta.set(key, value);
  }
}
