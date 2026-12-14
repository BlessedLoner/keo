import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { accountCipher, ChatStore as CloudChatStore, type ChatStorage } from '../cloud/src/remote/chatStore';
import { openDatabase } from '../src/main/db/database';
import { ConversationRepo } from '../src/main/repos/conversations';
import { ChatSync } from '../src/main/sync/chatSync';
import { Logger } from '../src/main/logging/logger';
import { ChatEngine, SseReader, describePc, pickModel, readNextStep, systemPrompt, titleFrom, type StreamPost } from '../mobile/src/lib/chatEngine';
import { ChatController } from '../mobile/src/lib/chatController';
import { MemoryChatStore } from '../mobile/src/lib/chatStore';
import { PhoneSync } from '../mobile/src/lib/phoneSync';
import { parseRich, plainText } from '../mobile/src/lib/rich';
import { EMPTY_SNAPSHOT } from '../mobile/src/lib/remoteState';

const GATEWAY = 'https://cloud.test/v1';
const until = async (ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 5));
};

const sse = (...events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
const text = (t: string) => ({ choices: [{ delta: { content: t } }] });

/** A fake Keo Cloud AI: answers each round from a script, in small pieces (split mid-line on purpose). */
function fakeAi(rounds: Array<string | { status: number; body: string }>) {
  const bodies: Array<Record<string, unknown>> = [];
  const stream: StreamPost = async (url, init, onText, signal) => {
    expect(url).toBe(`${GATEWAY}/chat/completions`);
    expect(init.headers.authorization).toBe('Bearer tok');
    bodies.push(JSON.parse(init.body) as Record<string, unknown>);
    const next = rounds.shift()!;
    if (typeof next !== 'string') return next;
    for (let i = 0; i < next.length; i += 7) {
      if (signal.aborted) throw new Error('Stopped.');
      onText(next.slice(i, i + 7));
      await new Promise((r) => setTimeout(r, 5)); // a real stream takes time (Stop must be able to land mid-answer)
    }
    return { status: 200, body: next };
  };
  return { stream, bodies };
}

describe('Chat on the phone', () => {
  it('streams Keo’s reply and asks the PC for real when the user asks about it', async () => {
    const asked: string[] = [];
    const ai = fakeAi([
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'ask_my_pc', arguments: '{"request":' } }] } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"How is the website going?"}' } }] } }] }),
      sse(text('Your PC says the homepage '), text('and pricing are done.')),
    ]);
    const engine = new ChatEngine({ gatewayUrl: GATEWAY, token: async () => 'tok', stream: ai.stream, model: () => 'keo-fast', pcContext: () => '- Home PC: online, busy', askPc: async (r) => (asked.push(r), 'Homepage and pricing done; sign-in next.') });
    const seen: string[] = [];
    const r = await engine.reply([{ id: 'm1', conversationId: 'c', role: 'user', content: 'How is my website?', status: 'complete', createdAt: '', meta: {} }], (t) => seen.push(t), new AbortController().signal);
    expect(asked).toEqual(['How is the website going?']);
    expect(r.text).toBe('Your PC says the homepage and pricing are done.');
    expect(r.steps).toEqual([{ kind: 'ask_pc', request: 'How is the website going?', answer: 'Homepage and pricing done; sign-in next.' }]);
    expect(seen.some((t) => t.includes('Asking your PC'))).toBe(true);
    // The PC's answer went back to the AI as the tool's result; the system prompt carries the PC's real state.
    const second = ai.bodies[1]!.messages as Array<{ role: string; content: string }>;
    expect(second.find((m) => m.role === 'tool')?.content).toBe('Homepage and pricing done; sign-in next.');
    expect(second[0]!.content).toContain('- Home PC: online, busy');
    expect(ai.bodies[0]!.tools).toBeTruthy();
  });

  it('shows Keo Cloud’s own reason when it refuses (an allowance used up)', async () => {
    const ai = fakeAi([{ status: 429, body: JSON.stringify({ error: { message: 'Today’s AI allowance is used up. It comes back at midnight UTC.' } }) }]);
    const engine = new ChatEngine({ gatewayUrl: GATEWAY, token: async () => 'tok', stream: ai.stream, model: () => 'keo-fast', pcContext: () => null, askPc: null });
    await expect(engine.reply([], () => undefined, new AbortController().signal)).rejects.toThrow('Today’s AI allowance is used up.');
    // No PC and no search: only the next-step buttons are offered.
    expect((ai.bodies[0]!.tools as Array<{ function: { name: string } }>).map((t) => t.function.name)).toEqual(['suggest_next']);
  });

  it('saves the conversation, the reply as it really ended, and a stopped reply as stopped', async () => {
    const store = new MemoryChatStore();
    const ai = fakeAi([sse(text('Here is a caption idea: '), text('“Built different.”')), sse(text('A very long answer that will be stopped part way through…'))]);
    const engine = new ChatEngine({ gatewayUrl: GATEWAY, token: async () => 'tok', stream: ai.stream, model: () => 'keo-fast', pcContext: () => null, askPc: null });
    let synced = 0;
    const ctl = new ChatController({ store, engine, changed: () => undefined, synced: () => void synced++ });
    const id = await ctl.send(null, 'Give me a caption for my podcast clip about Keo Studio');
    await until(() => !ctl.busy(id));
    const conv = await store.conversation(id);
    expect(conv?.title).toBe('Give me a caption for my podcast clip about…');
    const msgs = await store.messages(id);
    expect(msgs.map((m) => [m.role, m.status, m.content])).toEqual([
      ['user', 'complete', 'Give me a caption for my podcast clip about Keo Studio'],
      ['assistant', 'complete', 'Here is a caption idea: “Built different.”'],
    ]);
    expect(synced).toBe(1);

    await ctl.send(id, 'Another one, longer');
    await until(() => (ctl.live(id)?.text.length ?? 0) > 0);
    ctl.stop(id);
    await until(() => !ctl.busy(id));
    const last = (await store.messages(id)).at(-1)!;
    expect(last.status).toBe('cancelled');
    expect(last.content.length).toBeGreaterThan(0);
  });

  it('keeps the phone and the PC on the same conversation, both ways, through Keo Cloud', async () => {
    // Keo Cloud's chat store in memory.
    const data = new Map<string, unknown>();
    const sorted = (p: string) => [...data.entries()].filter(([k]) => k.startsWith(p)).sort((a, b) => a[0].localeCompare(b[0]));
    const storage: ChatStorage = {
      get: async <T>(k: string) => structuredClone(data.get(k)) as T | undefined,
      put: async (k, v) => void data.set(k, structuredClone(v)),
      delete: async (k) => data.delete(k),
      list: async <T>(p: string) => new Map(sorted(p).map(([k, v]) => [k, v as T])),
      listAfter: async <T>(p: string, after: string, limit: number) => new Map(sorted(p).filter(([k]) => k > after).slice(0, limit).map(([k, v]) => [k, v as T])),
    };
    const cloud = new CloudChatStore(storage, await accountCipher('k', 'u-ana'));
    const fetch = async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname === '/v1/sync/push') return new Response(JSON.stringify(await cloud.push(JSON.parse(String(init!.body)))));
      return new Response(JSON.stringify(await cloud.pull(Number(u.searchParams.get('since')))));
    };
    // The PC.
    const db = openDatabase(':memory:');
    const repo = new ConversationRepo(db);
    const pc = new ChatSync({ db, log: new Logger(null), account: { signedIn: () => true, fresh: async () => undefined, token: () => 'tok' }, fetch, gatewayUrl: GATEWAY, stateFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'keo-ms-')), 's.json'), enabled: () => true });
    // The phone.
    const store = new MemoryChatStore();
    const phone = new PhoneSync({ store, fetch, gatewayUrl: GATEWAY, token: async () => 'tok' });

    const conv = repo.create('Bakery website');
    repo.addMessage({ conversationId: conv.id, role: 'user', content: 'Build a bakery site', status: 'complete' });
    await pc.sync();
    await phone.sync();
    expect((await store.conversation(conv.id))?.title).toBe('Bakery website');

    const ai = fakeAi([sse(text('Sure — I’ll ask your PC to add a menu page.'))]);
    const ctl = new ChatController({ store, engine: new ChatEngine({ gatewayUrl: GATEWAY, token: async () => 'tok', stream: ai.stream, model: () => 'keo-fast', pcContext: () => null, askPc: null }), changed: () => undefined });
    await ctl.send(conv.id, 'Add a menu page');
    await until(() => !ctl.busy(conv.id));
    await phone.sync();
    // Sent once, not again.
    expect((await store.dirty(10)).length).toBe(0);
    await pc.sync();
    expect(repo.messages(conv.id).map((m) => m.content)).toEqual(['Build a bakery site', 'Add a menu page', 'Sure — I’ll ask your PC to add a menu page.']);
    // What came from the cloud is not noted to be sent back.
    expect(pc.status().pending).toBe(0);
  });

  it('reads Keo’s light formatting, and server events split across pieces', () => {
    expect(parseRich('**Done.** Here is what changed:\n- the hero\n- the `menu`\n\n```\nnpm run dev\n```')).toEqual([
      { kind: 'para', spans: [{ text: 'Done.', bold: true }, { text: ' Here is what changed:' }] },
      { kind: 'list', ordered: false, items: [[{ text: 'the hero' }], [{ text: 'the ' }, { text: 'menu', code: true }]] },
      { kind: 'code', text: 'npm run dev' },
    ]);
    const r = new SseReader();
    expect(r.push('data: {"choices":[{"delta":{"content":"Hel')).toEqual([]);
    expect(r.push('lo"}}]}\n\ndata: [DONE]\n')).toEqual([{ choices: [{ delta: { content: 'Hello' } }] }]);
    expect(titleFrom('  Make me a logo  ')).toBe('Make me a logo');
    expect(describePc(EMPTY_SNAPSHOT, null)).toBeNull();
  });
});

describe('Smarter replies on the phone', () => {
  it('follows the plan: Keo Strong only when the plan includes it, and not for small talk', () => {
    const free = ['keo-fast'];
    const pro = ['keo-fast', 'keo-strong'];
    const q = { text: 'How do I apply for a scholarship in China?', voice: false, images: false };
    expect(pickModel(free, q)).toBe('keo-fast');
    expect(pickModel(pro, q)).toBe('keo-strong');
    expect(pickModel(pro, { text: 'thanks!', voice: false, images: false })).toBe('keo-fast');
    expect(pickModel(pro, { text: 'ok', voice: true, images: false })).toBe('keo-fast');
    expect(pickModel(pro, { text: 'look', voice: false, images: true })).toBe('keo-strong');
    expect(pickModel([], q)).toBe('keo-fast'); // not read yet: Keo Cloud's default
  });

  it('searches the web, answers from it, keeps the sources and offers next steps', async () => {
    const queries: string[] = [];
    const ai = fakeAi([
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 's1', function: { name: 'web_search', arguments: '{"query":"Chinese Government Scholarship deadline"}' } }] } }] }),
      sse(text('**Chinese Government Scholarship (CSC)**: apply by early April.'), { choices: [{ delta: { tool_calls: [{ index: 0, id: 'n1', function: { name: 'suggest_next', arguments: '{"question":"What next?","options":["List the documents","Find universities","x","y"]}' } }] } }] }),
    ]);
    const engine = new ChatEngine({
      gatewayUrl: GATEWAY,
      token: async () => 'tok',
      stream: ai.stream,
      model: (t) => pickModel(['keo-fast', 'keo-strong'], t),
      pcContext: () => null,
      askPc: null,
      search: async (q) => (queries.push(q), [{ title: 'CSC Scholarship', url: 'https://www.campuschina.org/', description: 'Applications open...' }]),
    });
    const seen: string[] = [];
    const r = await engine.reply([{ id: 'm1', conversationId: 'c', role: 'user', content: 'I want to apply for a scholarship in China, where do I start?', status: 'complete', createdAt: '', meta: {} }], (t) => seen.push(t), new AbortController().signal);
    expect(queries).toEqual(['Chinese Government Scholarship deadline']);
    expect(seen.some((t) => t.includes('Searching'))).toBe(true);
    expect(r.text).toContain('Chinese Government Scholarship');
    expect(r.sources).toEqual([{ title: 'CSC Scholarship', url: 'https://www.campuschina.org/' }]);
    expect(r.nextStep).toEqual({ question: 'What next?', options: ['List the documents', 'Find universities', 'x'] });
    expect(ai.bodies[0]!.model).toBe('keo-strong');
    const second = ai.bodies[1]!.messages as Array<{ role: string; content: string }>;
    expect(second.find((m) => m.role === 'tool')?.content).toContain('https://www.campuschina.org/');
    expect(second[0]!.content).toContain('web_search');
  });

  it('answers anyway when search is refused (Free plan used its searches)', async () => {
    const ai = fakeAi([
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 's1', function: { name: 'web_search', arguments: '{"query":"visa fees"}' } }] } }] }),
      sse(text('Check the embassy site for the current fee.')),
    ]);
    const engine = new ChatEngine({ gatewayUrl: GATEWAY, token: async () => 'tok', stream: ai.stream, model: () => 'keo-fast', pcContext: () => null, askPc: null, search: async () => { throw new Error('You’ve used today’s web search allowance in the Free plan.'); } });
    const r = await engine.reply([{ id: 'm1', conversationId: 'c', role: 'user', content: 'visa fee?', status: 'complete', createdAt: '', meta: {} }], () => undefined, new AbortController().signal);
    expect(r.text).toBe('Check the embassy site for the current fee.');
    expect(r.sources).toBeUndefined();
    const tool = (ai.bodies[1]!.messages as Array<{ role: string; content: string }>).find((m) => m.role === 'tool')!.content;
    expect(tool).toContain('web search allowance');
  });

  it('spoken replies stay short but get no buttons; the guide asks for real steps', () => {
    const now = new Date('2026-12-11T10:00:00Z');
    expect(systemPrompt(null, now, true)).toContain('Short is not shallow');
    expect(systemPrompt(null, now, false, { search: true })).toContain('numbered steps');
    expect(systemPrompt(null, now, false)).toContain('Today is 2026-12-11');
    expect(readNextStep('{"options":[]}')).toBeNull();
    expect(readNextStep('not json')).toBeNull();
  });
});

describe('Phone chats and PC chats', () => {
  it('splits chats by where they were started: the phone marks its own messages', async () => {
    const store = new MemoryChatStore();
    const at = '2026-12-11T10:00:00.000Z';
    await store.saveConversation({ id: 'p1', title: 'Scholarship', projectId: null, createdAt: at, updatedAt: at });
    await store.saveMessage({ id: 'a', conversationId: 'p1', role: 'user', content: 'Help me apply', status: 'complete', createdAt: at, meta: { from: 'phone' } });
    await store.saveMessage({ id: 'b', conversationId: 'p1', role: 'assistant', content: '**Start** with CSC', status: 'complete', createdAt: '2026-12-11T10:00:01.000Z', meta: { from: 'phone' } });
    await store.saveConversation({ id: 'c1', title: 'Portfolio website', projectId: null, createdAt: at, updatedAt: '2026-12-11T09:00:00.000Z' }, { fromSync: true });
    await store.saveMessage({ id: 'c', conversationId: 'c1', role: 'user', content: 'Build my site', status: 'complete', createdAt: at, meta: { synced: true } }, { fromSync: true });
    await store.saveConversation({ id: 'n1', title: 'New', projectId: null, createdAt: at, updatedAt: '2026-12-11T08:00:00.000Z' });
    const s = await store.summaries();
    expect(s.map((x) => [x.id, x.origin, x.preview])).toEqual([
      ['p1', 'phone', 'Start with CSC'],
      ['c1', 'pc', 'Build my site'],
      ['n1', 'phone', ''],
    ]);
  });

  it('the PC keeps a chat id another device chose, but never reuses one or takes a strange one', () => {
    const db = openDatabase(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'keo-conv-')), 'k.db'));
    const repo = new ConversationRepo(db);
    expect(repo.create('Poster', null, 'phonechosen123').id).toBe('phonechosen123');
    expect(repo.create('Again', null, 'phonechosen123').id).not.toBe('phonechosen123');
    expect(repo.create('Odd', null, '../../x').id).not.toBe('../../x');
  });
});

describe('Copying a reply on the phone', () => {
  it('gives the words without the formatting marks, lists and code kept', () => {
    const reply = '## Plan\n\nSend the **link** to *Kidbro*.\n\n- Open WhatsApp\n- Paste it\n\n```\nnpm run check\n```';
    expect(plainText(reply)).toBe('Plan\n\nSend the link to Kidbro.\n\n• Open WhatsApp\n• Paste it\n\nnpm run check');
  });
});
