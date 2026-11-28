/**
 * Chat sync in Keo Cloud: the account's conversations and messages, encrypted at rest with a key
 * only Keo Cloud has (KEO_SYNC_KEY, a Worker secret; each account gets its own key derived from it).
 * Lives in the account's relay (same Durable Object), so a change pushed by one device reaches the
 * others at once. Every change gets the account's next `rev`; devices pull everything after the last
 * rev they have. A newer edit of the same item wins (by updatedAt); an older one is ignored.
 */

import { checkSyncChange, SYNC_PULL_MAX, SYNC_PUSH_MAX, type PulledChange, type SyncChange } from '../../../src/shared/chatSync';
import { RelayError } from './relayCore';

export interface ChatStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(prefix: string): Promise<Map<string, T>>;
  /** Keys after `startAfter` (sorted), at most `limit`. */
  listAfter<T>(prefix: string, startAfter: string, limit: number): Promise<Map<string, T>>;
}

export interface Cipher {
  encrypt(plain: string): Promise<string>;
  decrypt(sealed: string): Promise<string>;
}

interface Stored {
  kind: 'conv' | 'msg';
  id: string;
  conversationId?: string;
  updatedAt: string;
  rev: number;
  deleted: boolean;
  /** The item (title, text, details), encrypted. */
  sealed: string | null;
  bytes: number;
}

/** Most an account may keep in chat sync (bytes of encrypted text). */
export const SYNC_QUOTA_BYTES = 500 * 1024 * 1024;

const pad = (n: number) => String(n).padStart(12, '0');

export class ChatStore {
  constructor(
    private readonly store: ChatStorage,
    private readonly cipher: Cipher,
  ) {}

  private rev: Promise<{ value: number }> | null = null;
  /** The next change number (kept in memory once read, so overlapping pushes never share one). */
  private async nextRev(): Promise<number> {
    this.rev ??= this.store.get<number>('syncrev').then((v) => ({ value: v ?? 0 }));
    const c = await this.rev;
    const n = ++c.value;
    await this.store.put('syncrev', n);
    return n;
  }

  /** Saves what a device changed; returns the latest rev (or null when nothing was new). */
  async push(body: unknown): Promise<{ rev: number; applied: number; skipped: number }> {
    const list = (body as { changes?: unknown } | null)?.changes;
    if (!Array.isArray(list) || list.length > SYNC_PUSH_MAX) throw new RelayError(400, 'bad_request', `Send 1 to ${SYNC_PUSH_MAX} changes at a time.`);
    const changes = list.map(checkSyncChange);
    if (changes.some((c) => c === null)) throw new RelayError(400, 'bad_change', 'One of the changes was not in the right shape.');
    let applied = 0;
    let skipped = 0;
    let used = (await this.store.get<number>('syncbytes')) ?? 0;
    for (const c of changes as SyncChange[]) {
      const key = c.kind === 'conv' ? `sc:${c.id}` : `sm:${c.id}`;
      const before = await this.store.get<Stored>(key);
      // An older edit than the one kept (a device that was offline) does not overwrite it.
      if (before && Date.parse(before.updatedAt) > Date.parse(c.updatedAt)) {
        skipped++;
        continue;
      }
      if (before && before.updatedAt === c.updatedAt && before.deleted === !!c.deleted) {
        skipped++;
        continue;
      }
      const { kind: _k, id: _i, updatedAt: _u, deleted: _d, ...item } = c as SyncChange & { conversationId?: string };
      const sealed = c.deleted ? null : await this.cipher.encrypt(JSON.stringify(item));
      const bytes = sealed?.length ?? 0;
      if (used - (before?.bytes ?? 0) + bytes > SYNC_QUOTA_BYTES) throw new RelayError(507, 'sync_full', 'Your synced chats are full (500 MB). Delete old conversations to make room.');
      used += bytes - (before?.bytes ?? 0);
      const rev = await this.nextRev();
      if (before) await this.store.delete(`sr:${pad(before.rev)}`);
      const stored: Stored = { kind: c.kind, id: c.id, ...(c.kind === 'msg' ? { conversationId: c.conversationId } : {}), updatedAt: c.updatedAt, rev, deleted: !!c.deleted, sealed, bytes };
      await this.store.put(key, stored);
      await this.store.put(`sr:${pad(rev)}`, key);
      if (c.kind === 'msg') await this.store.put(`scm:${c.conversationId}:${c.id}`, 1);
      applied++;
      // A deleted conversation takes its messages with it, on every device.
      if (c.kind === 'conv' && c.deleted) {
        for (const k of (await this.store.list<number>(`scm:${c.id}:`)).keys()) {
          const msgKey = `sm:${k.slice(`scm:${c.id}:`.length)}`;
          const m = await this.store.get<Stored>(msgKey);
          if (!m || m.deleted) continue;
          used -= m.bytes;
          const r = await this.nextRev();
          await this.store.delete(`sr:${pad(m.rev)}`);
          await this.store.put(msgKey, { ...m, rev: r, deleted: true, sealed: null, bytes: 0, updatedAt: c.updatedAt } satisfies Stored);
          await this.store.put(`sr:${pad(r)}`, msgKey);
        }
      }
    }
    await this.store.put('syncbytes', Math.max(0, used));
    return { rev: (await this.store.get<number>('syncrev')) ?? 0, applied, skipped };
  }

  /** Everything changed after `since`, oldest first. */
  async pull(since: number, limit = SYNC_PULL_MAX): Promise<{ changes: PulledChange[]; rev: number; more: boolean }> {
    const n = Math.max(1, Math.min(SYNC_PULL_MAX, Math.floor(limit) || SYNC_PULL_MAX));
    const refs = await this.store.listAfter<string>('sr:', `sr:${pad(Math.max(0, Math.floor(since) || 0))}`, n + 1);
    const keys = [...refs.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const out: PulledChange[] = [];
    for (const [, key] of keys.slice(0, n)) {
      const s = await this.store.get<Stored>(key);
      if (!s) continue;
      const base = { id: s.id, updatedAt: s.updatedAt, rev: s.rev };
      if (s.deleted || !s.sealed) {
        out.push(s.kind === 'conv' ? { kind: 'conv', ...base, deleted: true } : { kind: 'msg', ...base, conversationId: s.conversationId ?? '', deleted: true });
        continue;
      }
      const item = JSON.parse(await this.cipher.decrypt(s.sealed)) as Record<string, unknown>;
      out.push({ ...item, kind: s.kind, ...base, ...(s.kind === 'msg' ? { conversationId: s.conversationId ?? '' } : {}) } as PulledChange);
    }
    return { changes: out, rev: (await this.store.get<number>('syncrev')) ?? 0, more: keys.length > n };
  }
}

/** AES-GCM with this account's own key, derived (HKDF) from Keo Cloud's KEO_SYNC_KEY. */
export async function accountCipher(secret: string, userId: string): Promise<Cipher> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(userId), info: new TextEncoder().encode('keo-chat-sync-v1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return {
    async encrypt(plain) {
      const iv = new Uint8Array(12);
      crypto.getRandomValues(iv);
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain)));
      return `v1.${b64(iv)}.${b64(ct)}`;
    },
    async decrypt(sealed) {
      const [v, iv, ct] = sealed.split('.');
      if (v !== 'v1' || !iv || !ct) throw new Error('unknown sealed format');
      return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct)));
    },
  };
}

function b64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
