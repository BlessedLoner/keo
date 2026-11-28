import { describe, expect, it } from 'vitest';
import { accountCipher, ChatStore, type ChatStorage } from '../src/remote/chatStore';

function memory(): { data: Map<string, unknown>; storage: ChatStorage } {
  const data = new Map<string, unknown>();
  const sorted = (prefix: string) => [...data.entries()].filter(([k]) => k.startsWith(prefix)).sort((a, b) => a[0].localeCompare(b[0]));
  return {
    data,
    storage: {
      get: async <T>(k: string) => structuredClone(data.get(k)) as T | undefined,
      put: async (k, v) => void data.set(k, structuredClone(v)),
      delete: async (k) => data.delete(k),
      list: async <T>(p: string) => new Map(sorted(p).map(([k, v]) => [k, v as T])),
      listAfter: async <T>(p: string, after: string, limit: number) => new Map(sorted(p).filter(([k]) => k > after).slice(0, limit).map(([k, v]) => [k, v as T])),
    },
  };
}

const conv = (over: Record<string, unknown> = {}) => ({ kind: 'conv', id: 'c1', updatedAt: '2026-12-01T10:00:00.000Z', title: 'Bakery website', projectId: null, createdAt: '2026-12-01T09:00:00.000Z', ...over });
const msg = (over: Record<string, unknown> = {}) => ({ kind: 'msg', id: 'm1', conversationId: 'c1', updatedAt: '2026-12-01T10:00:00.000Z', role: 'user', content: 'Make the hero darker please', status: 'complete', createdAt: '2026-12-01T10:00:00.000Z', meta: { model: 'keo-fast' }, ...over });

describe('Chat sync in Keo Cloud', () => {
  it('keeps chats encrypted at rest and gives them back in order to every device', async () => {
    const m = memory();
    const store = new ChatStore(m.storage, await accountCipher('server-secret', 'u-ana'));
    expect(await store.push({ changes: [conv(), msg(), msg({ id: 'm2', role: 'assistant', content: 'Done — the hero is darker now.', createdAt: '2026-12-01T10:00:05.000Z' })] })).toMatchObject({ rev: 3, applied: 3 });
    // Nothing readable is stored.
    const raw = JSON.stringify([...m.data.values()]);
    expect(raw).not.toContain('Bakery');
    expect(raw).not.toContain('hero');

    const all = await store.pull(0);
    expect(all.changes.map((c) => [c.kind, c.id, c.rev])).toEqual([['conv', 'c1', 1], ['msg', 'm1', 2], ['msg', 'm2', 3]]);
    expect(all.changes[1]).toMatchObject({ conversationId: 'c1', role: 'user', content: 'Make the hero darker please', meta: { model: 'keo-fast' } });
    expect((await store.pull(2)).changes.map((c) => c.id)).toEqual(['m2']);
    expect((await store.pull(3)).changes).toEqual([]);

    // Another account's key cannot read it.
    const other = new ChatStore(m.storage, await accountCipher('server-secret', 'u-ben'));
    await expect(other.pull(0)).rejects.toThrow();
  });

  it('lets the newer edit win and ignores an older one from a device that was offline', async () => {
    const store = new ChatStore(memory().storage, await accountCipher('k', 'u'));
    await store.push({ changes: [conv()] });
    await store.push({ changes: [conv({ title: 'Bakery site v2', updatedAt: '2026-12-01T11:00:00.000Z' })] });
    expect(await store.push({ changes: [conv({ title: 'old name', updatedAt: '2026-12-01T10:30:00.000Z' })] })).toMatchObject({ applied: 0, skipped: 1 });
    // The same change twice is not stored twice.
    expect(await store.push({ changes: [conv({ title: 'Bakery site v2', updatedAt: '2026-12-01T11:00:00.000Z' })] })).toMatchObject({ applied: 0 });
    const r = await store.pull(0);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]).toMatchObject({ title: 'Bakery site v2', rev: 2 });
  });

  it('deletes a conversation’s messages with it, everywhere', async () => {
    const m = memory();
    const store = new ChatStore(m.storage, await accountCipher('k', 'u'));
    await store.push({ changes: [conv(), msg(), msg({ id: 'm2' })] });
    await store.push({ changes: [{ kind: 'conv', id: 'c1', updatedAt: '2026-12-01T12:00:00.000Z', deleted: true }] });
    const r = await store.pull(3);
    expect(r.changes.map((c) => [c.kind, c.id, c.deleted])).toEqual([
      ['conv', 'c1', true],
      ['msg', 'm1', true],
      ['msg', 'm2', true],
    ]);
    expect(JSON.stringify([...m.data.values()])).not.toContain('v1.');
    expect(m.data.get('syncbytes')).toBe(0);
  });

  it('pages a long history, and refuses changes in the wrong shape', async () => {
    const store = new ChatStore(memory().storage, await accountCipher('k', 'u'));
    await store.push({ changes: [conv(), ...Array.from({ length: 99 }, (_, i) => msg({ id: `m${i}` }))] });
    await store.push({ changes: Array.from({ length: 100 }, (_, i) => msg({ id: `n${i}` })) });
    await store.push({ changes: Array.from({ length: 50 }, (_, i) => msg({ id: `o${i}` })) });
    const first = await store.pull(0);
    expect(first).toMatchObject({ more: true, rev: 250 });
    expect(first.changes).toHaveLength(200);
    const second = await store.pull(first.changes.at(-1)!.rev);
    expect(second.changes).toHaveLength(50);
    expect(second.more).toBe(false);

    await expect(store.push({ changes: [msg({ role: 'system' })] })).rejects.toThrow(/right shape/);
    await expect(store.push({ changes: [msg({ id: 'bad id with spaces' })] })).rejects.toThrow(/right shape/);
    await expect(store.push({ changes: Array.from({ length: 101 }, (_, i) => msg({ id: `x${i}` })) })).rejects.toThrow(/1 to 100/);
    await expect(store.push({})).rejects.toThrow();
  });
});
