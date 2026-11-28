import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { accountCipher, ChatStore, type ChatStorage } from '../cloud/src/remote/chatStore';
import { openDatabase } from '../src/main/db/database';
import { ConversationRepo } from '../src/main/repos/conversations';
import { ChatSync, syncMeta } from '../src/main/sync/chatSync';
import { Logger } from '../src/main/logging/logger';

const GATEWAY = 'https://cloud.test/v1';

/** Keo Cloud's chat store in memory, behind a fake gateway (no network). */
async function cloud() {
  const data = new Map<string, unknown>();
  const sorted = (p: string) => [...data.entries()].filter(([k]) => k.startsWith(p)).sort((a, b) => a[0].localeCompare(b[0]));
  const storage: ChatStorage = {
    get: async <T>(k: string) => structuredClone(data.get(k)) as T | undefined,
    put: async (k, v) => void data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
    list: async <T>(p: string) => new Map(sorted(p).map(([k, v]) => [k, v as T])),
    listAfter: async <T>(p: string, after: string, limit: number) => new Map(sorted(p).filter(([k]) => k > after).slice(0, limit).map(([k, v]) => [k, v as T])),
  };
  const store = new ChatStore(storage, await accountCipher('server-secret', 'u-ana'));
  const pushes: unknown[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer tok-ana');
    const u = new URL(url);
    if (u.pathname === '/v1/sync/push') {
      const body = JSON.parse(String(init!.body));
      pushes.push(body);
      return new Response(JSON.stringify(await store.push(body)));
    }
    if (u.pathname === '/v1/sync/pull') return new Response(JSON.stringify(await store.pull(Number(u.searchParams.get('since')))));
    return new Response('{}', { status: 404 });
  };
  return { store, fetch, pushes, data };
}

function pc(fetch: (url: string, init?: RequestInit) => Promise<Response>, opts: { enabled?: () => boolean } = {}) {
  const db = openDatabase(':memory:');
  const repo = new ConversationRepo(db);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keo-sync-'));
  const pulled: string[][] = [];
  const sync = new ChatSync({
    db,
    log: new Logger(null),
    account: { signedIn: () => true, fresh: async () => undefined, token: () => 'tok-ana' },
    fetch,
    gatewayUrl: GATEWAY,
    stateFile: path.join(dir, 'chat-sync.json'),
    enabled: opts.enabled ?? (() => true),
    pulled: (ids) => void pulled.push(ids),
  });
  return { db, repo, sync, pulled };
}

describe('Chat sync on the PC', () => {
  it('gives the other PC the same conversation with the same ids, and changes flow both ways', async () => {
    const c = await cloud();
    const a = pc(c.fetch);
    const b = pc(c.fetch);
    const conv = a.repo.create('Bakery website');
    const ask = a.repo.addMessage({ conversationId: conv.id, role: 'user', content: 'Make the hero darker', status: 'complete' });
    const reply = a.repo.addMessage({ conversationId: conv.id, role: 'assistant', content: 'Done — darker now.', status: 'complete', meta: { model: 'keo-fast', tools: [{ callId: 'x', capabilityId: 'build.edit', summary: 'Edited the hero', outcome: 'executed', detail: 'secret raw result' }] as never } });
    await a.sync.sync();
    expect(a.sync.status().pending).toBe(0);

    await b.sync.sync();
    expect(b.repo.get(conv.id)?.title).toBe('Bakery website');
    const got = b.repo.messages(conv.id);
    expect(got.map((m) => [m.id, m.role, m.content])).toEqual([
      [ask.id, 'user', 'Make the hero darker'],
      [reply.id, 'assistant', 'Done — darker now.'],
    ]);
    // Only the safe details travel (no raw tool results).
    expect(got[1]!.meta).toMatchObject({ model: 'keo-fast', tools: [{ capabilityId: 'build.edit', summary: 'Edited the hero', outcome: 'executed' }] });
    expect(JSON.stringify(got[1]!.meta)).not.toContain('secret raw result');
    expect(b.pulled.flat()).toContain(conv.id);
    // What came from the cloud is not sent back.
    expect(b.sync.status().pending).toBe(0);

    b.repo.addMessage({ conversationId: conv.id, role: 'user', content: 'Now add a menu page', status: 'complete' });
    b.repo.rename(conv.id, 'Bakery site');
    await b.sync.sync();
    await a.sync.sync();
    expect(a.repo.get(conv.id)?.title).toBe('Bakery site');
    expect(a.repo.messages(conv.id).map((m) => m.content)).toEqual(['Make the hero darker', 'Done — darker now.', 'Now add a menu page']);
    // A's own messages came back from the cloud, but A keeps its full details.
    expect(a.repo.getMessage(reply.id)!.meta.tools?.[0]?.detail).toBe('secret raw result');
  });

  it('sends a reply only once it is finished, and a deleted chat disappears on the other PC', async () => {
    const c = await cloud();
    const a = pc(c.fetch);
    const b = pc(c.fetch);
    const conv = a.repo.create('Podcast edit');
    const m = a.repo.addMessage({ conversationId: conv.id, role: 'assistant', content: 'Cutting the pau', status: 'streaming' });
    await a.sync.sync();
    expect(a.sync.status().pending).toBe(1);
    expect(JSON.stringify(c.pushes)).not.toContain('Cutting the pau');
    a.repo.updateMessage(m.id, { content: 'Cut the pauses and added captions.', status: 'complete' });
    await a.sync.sync();
    await b.sync.sync();
    expect(b.repo.messages(conv.id).map((x) => x.content)).toEqual(['Cut the pauses and added captions.']);

    a.repo.delete(conv.id);
    await a.sync.sync();
    await b.sync.sync();
    expect(b.repo.get(conv.id)).toBeNull();
    expect(b.repo.getMessage(m.id)).toBeNull();
  });

  it('uploads the history that was already on the PC, newest work included, in batches', async () => {
    const c = await cloud();
    const a = pc(c.fetch);
    // The history existed before sync: the migration queued it all.
    const conv = a.repo.create('Old chat');
    for (let i = 0; i < 230; i++) a.repo.addMessage({ conversationId: conv.id, role: i % 2 ? 'assistant' : 'user', content: `line ${i}`, status: 'complete' });
    await a.sync.sync();
    expect(a.sync.status().pending).toBe(0);
    expect(c.pushes.length).toBeGreaterThanOrEqual(3);
    // The chat itself went first.
    expect((c.pushes[0] as { changes: Array<{ kind: string }> }).changes[0]!.kind).toBe('conv');
    const b = pc(c.fetch);
    await b.sync.sync();
    expect(b.repo.messages(conv.id)).toHaveLength(230);
  });

  it('does nothing while the switch is off, and catches up when it is turned on', async () => {
    const c = await cloud();
    let on = false;
    const a = pc(c.fetch, { enabled: () => on });
    a.repo.create('Private chat');
    await a.sync.sync();
    expect(c.pushes).toEqual([]);
    on = true;
    await a.sync.sync();
    expect(c.pushes).toHaveLength(1);
  });

  it('keeps file locations and picture bytes on the PC', () => {
    const meta = syncMeta(JSON.stringify({ model: 'keo-strong', attachments: [{ id: 'a', name: 'studio.png', kind: 'image', size: 1200, path: 'C:\\Users\\ana\\Desktop\\studio.png', thumb: 'data:image/jpeg;base64,AAAA' }], usage: { inputTokens: 5 } }));
    expect(meta).toEqual({ model: 'keo-strong', attachments: [{ name: 'studio.png', kind: 'image', size: 1200 }] });
  });
});
