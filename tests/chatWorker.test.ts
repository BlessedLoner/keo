import { describe, expect, it } from 'vitest';
import { ChatWorkerHost, type FromWorker, type ToWorker, type WorkerProc } from '../src/main/livechat/chatWorkerHost';
import { serveChatWorker } from '../src/main/livechat/chatWorkerServe';
import type { ChatBackground } from '../src/main/livechat/webChat';
import { KeoError } from '../src/main/util/errors';

/** A pretend background app: nothing real is opened. */
function fakeApp(name: string, over: Partial<ChatBackground> = {}): ChatBackground {
  return {
    appName: name,
    status: async () => 'ready',
    link: async () => 'linking',
    openChat: async (contact) => ({ opened: true, header: contact, candidates: [] }),
    read: async () => ({ header: 'Mum', messages: [{ from: 'them', text: 'Hi', status: null }] }),
    send: async () => ({ appears: true }),
    unread: async () => [{ title: 'Mum', count: 2 }],
    latest: async () => [],
    account: () => null,
    unlink: async () => undefined,
    close: async () => undefined,
    ...over,
  };
}

/** The chat process, in this test's own process (messages pass through as they would between processes). */
function fakeProcess(chats: { whatsapp_bg: ChatBackground; telegram_bg: ChatBackground }, opts: { frozen?: () => boolean } = {}) {
  const spawned: Array<{ killed: boolean; exit: (code: number) => void }> = [];
  const spawn = (): WorkerProc => {
    let onMsg: (m: FromWorker) => void = () => undefined;
    let onExit: (code: number) => void = () => undefined;
    const me = { killed: false, exit: (code: number) => onExit(code) };
    spawned.push(me);
    const handle = serveChatWorker(chats, (m) => setTimeout(() => !me.killed && onMsg(m), 0));
    return {
      postMessage: (m: ToWorker) => {
        if (me.killed || opts.frozen?.()) return; // a frozen process answers nothing
        setTimeout(() => handle(m), 0);
      },
      onMessage: (fn) => (onMsg = fn),
      onExit: (fn) => (onExit = fn),
      kill: () => {
        me.killed = true;
        setTimeout(() => onExit(1), 0);
      },
    };
  };
  return { spawn, spawned };
}

const noop = () => undefined;

describe('WhatsApp and Telegram in their own process', () => {
  it('passes calls through and back, errors keep their meaning', async () => {
    const wa = fakeApp('WhatsApp', { send: async () => Promise.reject(new KeoError('chat_not_found', 'Could not find Mum.')) });
    const { spawn, spawned } = fakeProcess({ whatsapp_bg: wa, telegram_bg: fakeApp('Telegram') });
    const host = new ChatWorkerHost({ spawn, changed: noop, log: noop });
    const bg = host.backgrounds(() => 'nowhere.linked');
    expect(await bg.whatsapp_bg.unread()).toEqual([{ title: 'Mum', count: 2 }]);
    expect(await bg.telegram_bg.openChat('Joy')).toEqual({ opened: true, header: 'Joy', candidates: [] });
    await expect(bg.whatsapp_bg.send('Mum', 'hi')).rejects.toMatchObject({ code: 'chat_not_found', message: 'Could not find Mum.' });
    expect(spawned).toHaveLength(1); // one process for both apps
    await host.shutdown();
  });

  it('a stuck process is restarted: the waiting call fails clearly and the next one works', async () => {
    let frozen = true;
    const { spawn, spawned } = fakeProcess({ whatsapp_bg: fakeApp('WhatsApp'), telegram_bg: fakeApp('Telegram') }, { frozen: () => frozen });
    const logs: string[] = [];
    const host = new ChatWorkerHost({ spawn, changed: noop, log: (_l, e) => logs.push(e), pingMs: 20, stuckMs: 80 });
    const bg = host.backgrounds(() => 'nowhere.linked');
    await expect(bg.whatsapp_bg.unread()).rejects.toMatchObject({ code: 'chat_worker_restarted' });
    expect(spawned[0]!.killed).toBe(true);
    expect(logs).toContain('chat_worker.restarted');
    frozen = false;
    expect(await bg.whatsapp_bg.unread()).toEqual([{ title: 'Mum', count: 2 }]);
    expect(spawned).toHaveLength(2);
    await host.shutdown();
  });

  it('a slow call (the page still loading) gives up without restarting — restarting would start the loading again', async () => {
    const wa = fakeApp('WhatsApp', { read: () => new Promise(() => undefined) });
    const { spawn, spawned } = fakeProcess({ whatsapp_bg: wa, telegram_bg: fakeApp('Telegram') });
    const host = new ChatWorkerHost({ spawn, changed: noop, log: noop, callMs: (m) => (m === 'read' ? 60 : 5000) });
    await expect(host.backgrounds(() => 'x').whatsapp_bg.read()).rejects.toMatchObject({ code: 'busy' });
    expect(host.restarts).toBe(0);
    expect(await host.backgrounds(() => 'x').whatsapp_bg.unread()).toEqual([{ title: 'Mum', count: 2 }]);
    expect(spawned).toHaveLength(1);
    await host.shutdown();
  });

  it('a process that crashes fails the calls under way, and starts again on the next call', async () => {
    const { spawn, spawned } = fakeProcess({ whatsapp_bg: fakeApp('WhatsApp', { read: () => new Promise(() => undefined) }), telegram_bg: fakeApp('Telegram') });
    const host = new ChatWorkerHost({ spawn, changed: noop, log: noop });
    const bg = host.backgrounds(() => 'x');
    const waiting = bg.whatsapp_bg.read();
    await new Promise((r) => setTimeout(r, 10));
    spawned[0]!.exit(3);
    await expect(waiting).rejects.toMatchObject({ code: 'chat_worker_stopped' });
    expect(await bg.telegram_bg.status()).toBe('ready');
    expect(spawned).toHaveLength(2);
    await host.shutdown();
  });

  it('stopping a chat stops its call', async () => {
    let seen: AbortSignal | undefined;
    const wa = fakeApp('WhatsApp', {
      openChat: (_c, signal) => {
        seen = signal;
        return new Promise(() => undefined);
      },
    });
    const { spawn } = fakeProcess({ whatsapp_bg: wa, telegram_bg: fakeApp('Telegram') });
    const host = new ChatWorkerHost({ spawn, changed: noop, log: noop });
    const ctl = new AbortController();
    const p = host.backgrounds(() => 'x').whatsapp_bg.openChat('Mum', ctl.signal);
    await new Promise((r) => setTimeout(r, 10));
    ctl.abort();
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
    await new Promise((r) => setTimeout(r, 10));
    expect(seen?.aborted).toBe(true);
    await host.shutdown();
  });
});
