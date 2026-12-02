/**
 * Keo's chat process: WhatsApp and Telegram in the background run here, apart from Keo itself, so a
 * stuck page can never freeze Keo. Keo starts it with Electron's utilityProcess and restarts it if
 * it stops answering. Arguments: one JSON object (userData, browser, freeProfile).
 */
import type { BrowserChoice } from './web/keoBrowser';
import { freeKeoProfile } from './web/freeProfile';
import { makeWebChats } from './livechat/webChats';
import { serveChatWorker } from './livechat/chatWorkerServe';
import type { FromWorker, ToWorker } from './livechat/chatWorkerHost';

interface ParentPort {
  on(event: 'message', fn: (e: { data: ToWorker }) => void): void;
  postMessage(m: FromWorker): void;
}

const port = (process as unknown as { parentPort?: ParentPort }).parentPort;
if (!port) throw new Error('Keo chat process must be started by Keo.');

const cfg = JSON.parse(process.argv[process.argv.length - 1] ?? '{}') as { userData: string; browser: BrowserChoice | null; freeProfile: boolean };
const post = (m: FromWorker) => port.postMessage(m);
const chats = makeWebChats({
  userData: cfg.userData,
  pick: () => cfg.browser,
  freeProfile: cfg.freeProfile ? freeKeoProfile : undefined,
  changed: () => post({ t: 'changed' }),
  log: (event, detail) => post({ t: 'log', event, detail }),
});
const handle = serveChatWorker(chats, post);
port.on('message', (e) => {
  if (e.data.t === 'shutdown') {
    void Promise.all(Object.values(chats).map((c) => c.close().catch(() => undefined))).finally(() => process.exit(0));
    return;
  }
  handle(e.data);
});
process.on('uncaughtException', (e) => post({ t: 'log', event: 'chat_worker.error', detail: { error: String(e?.message ?? e).slice(0, 300) } }));
process.on('unhandledRejection', (e) => post({ t: 'log', event: 'chat_worker.error', detail: { error: String((e as Error)?.message ?? e).slice(0, 300) } }));
