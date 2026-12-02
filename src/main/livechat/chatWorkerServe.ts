import type { FromWorker, ToWorker } from './chatWorkerHost';
import type { ChatBackground } from './webChat';
import type { BgApp } from './webChats';

const METHODS = new Set(['status', 'link', 'openChat', 'read', 'send', 'unread', 'latest', 'list', 'sendFiles', 'postStatus', 'unlink', 'close']);
const TAKES_SIGNAL = new Set(['openChat', 'send', 'sendFiles']);

/** Inside the chat process: answers Keo's calls on the two background apps. */
export function serveChatWorker(chats: Record<BgApp, ChatBackground>, post: (m: FromWorker) => void): (m: ToWorker) => void {
  const aborts = new Map<number, AbortController>();
  return (m) => {
    if (m.t === 'ping') return post({ t: 'pong', id: m.id });
    if (m.t === 'abort') return aborts.get(m.id)?.abort();
    if (m.t !== 'call') return;
    const bg = chats[m.app];
    if (!bg || !METHODS.has(m.method)) return post({ t: 'result', id: m.id, ok: false, error: { code: 'bad_call', message: `Unknown call ${m.app}.${m.method}.` } });
    const ctl = new AbortController();
    aborts.set(m.id, ctl);
    const args = TAKES_SIGNAL.has(m.method) ? [...m.args, ctl.signal] : m.args;
    const fn = (bg as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[m.method]!;
    Promise.resolve()
      .then(() => fn.apply(bg, args))
      .then(
        (value) => post({ t: 'result', id: m.id, ok: true, value: value ?? null }),
        (e: unknown) => {
          const code = e && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'string' ? (e as { code: string }).code : 'background_failed';
          post({ t: 'result', id: m.id, ok: false, error: { code, message: e instanceof Error ? e.message : String(e) } });
        },
      )
      .finally(() => aborts.delete(m.id));
  };
}
