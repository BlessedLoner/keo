import { KeoError } from '../util/errors';
import type { WaMessage } from '../desktop/whatsapp';
import { readLinkedAccount, type ChatBackground, type WebChatAccount, type WebChatStatus } from './webChat';
import type { BgApp } from './webChats';

/** Messages between Keo and its chat process (see chatWorkerMain.ts). */
export type ToWorker = { t: 'call'; id: number; app: BgApp; method: string; args: unknown[] } | { t: 'abort'; id: number } | { t: 'ping'; id: number } | { t: 'shutdown' };
export type FromWorker =
  | { t: 'result'; id: number; ok: true; value: unknown }
  | { t: 'result'; id: number; ok: false; error: { code: string; message: string } }
  | { t: 'pong'; id: number }
  | { t: 'changed' }
  | { t: 'log'; event: string; detail: Record<string, unknown> };

/** The chat process as Keo sees it (Electron's utilityProcess; tests use a fake). */
export interface WorkerProc {
  postMessage(m: ToWorker): void;
  onMessage(fn: (m: FromWorker) => void): void;
  onExit(fn: (code: number) => void): void;
  kill(): void;
}

/** The longest each call may take before the chat process counts as stuck (loading the app waits up to 3 minutes). */
const CALL_MS: Record<string, number> = { status: 15_000, link: 60_000, unlink: 60_000, close: 30_000, sendFiles: 600_000, postStatus: 600_000 };
const LONG_CALL_MS = 300_000;
/** Quick questions: slow ones are answered "busy", never a reason to restart (only real work is). */
const SOFT = new Set(['status']);

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer: NodeJS.Timeout;
  app: BgApp;
  method: string;
  off?: () => void;
}

/**
 * Runs WhatsApp and Telegram in the background in their own process: if a page ever gets stuck,
 * only that process is restarted — Keo itself keeps working. Calls made while it restarts start it
 * again; calls that were under way fail with a clear message (the live chats try again).
 */
export class ChatWorkerHost {
  private proc: WorkerProc | null = null;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private heartbeat: NodeJS.Timeout | null = null;
  private lastPong = 0;
  private closed = false;
  restarts = 0;

  constructor(
    private readonly d: {
      spawn: () => WorkerProc;
      changed: () => void;
      log: (level: 'info' | 'warn', event: string, detail: Record<string, unknown>) => void;
      callMs?: (method: string) => number;
      /** How often the process is checked for being stuck, and how long it may stay silent. */
      pingMs?: number;
      stuckMs?: number;
      now?: () => number;
    },
  ) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private start(): WorkerProc {
    if (this.proc) return this.proc;
    const p = this.d.spawn();
    this.proc = p;
    this.lastPong = this.now();
    p.onMessage((m) => {
      if (this.proc !== p) return;
      if (m.t === 'result') {
        const w = this.pending.get(m.id);
        if (!w) return;
        this.settle(m.id);
        if (m.ok) w.resolve(m.value);
        else w.reject(new KeoError(m.error.code, m.error.message));
      } else if (m.t === 'pong') this.lastPong = this.now();
      else if (m.t === 'changed') this.d.changed();
      else if (m.t === 'log') this.d.log('info', m.event, m.detail);
    });
    p.onExit((code) => {
      if (this.proc !== p) return;
      this.proc = null;
      this.stopHeartbeat();
      if (!this.closed) this.d.log('warn', 'chat_worker.exited', { code });
      this.failAll('chat_worker_stopped', 'WhatsApp and Telegram in the background stopped unexpectedly. Keo starts them again on the next try.');
    });
    this.startHeartbeat();
    this.d.log('info', 'chat_worker.started', {});
    return p;
  }

  /** While calls are under way, the process must answer a quick check: one that stays silent is stuck. */
  private startHeartbeat(): void {
    this.stopHeartbeat();
    const every = this.d.pingMs ?? 10_000;
    this.heartbeat = setInterval(() => {
      const p = this.proc;
      if (!p) return;
      if (this.now() - this.lastPong > (this.d.stuckMs ?? 45_000) && this.pending.size) {
        this.restart('stuck', 'WhatsApp and Telegram in the background stopped responding, so Keo restarted them. They carry on in a moment.');
        return;
      }
      try {
        p.postMessage({ t: 'ping', id: ++this.seq });
      } catch {
        /* exiting */
      }
    }, every);
    this.heartbeat.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private settle(id: number): void {
    const w = this.pending.get(id);
    if (!w) return;
    clearTimeout(w.timer);
    w.off?.();
    this.pending.delete(id);
  }

  private failAll(code: string, message: string): void {
    for (const [id, w] of [...this.pending]) {
      this.settle(id);
      w.reject(new KeoError(code, message));
    }
  }

  /** Ends a stuck process (its browsers close with it); the next call starts a fresh one. */
  private restart(why: string, message: string): void {
    const p = this.proc;
    this.proc = null;
    this.stopHeartbeat();
    this.restarts++;
    this.d.log('warn', 'chat_worker.restarted', { why });
    this.failAll('chat_worker_restarted', message);
    try {
      p?.kill();
    } catch {
      /* already gone */
    }
  }

  call<T>(app: BgApp, method: string, args: unknown[] = [], signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new KeoError('closed', 'WhatsApp and Telegram in the background were closed.'));
    if (signal?.aborted) return Promise.reject(new KeoError('aborted', 'Stopped.'));
    const p = this.start();
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const ms = this.d.callMs?.(method) ?? CALL_MS[method] ?? LONG_CALL_MS;
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        // Slow is not stuck: the page may still be loading (WhatsApp syncs its chats after linking).
        // Restarting then would start the loading all over again, so the call just gives up; only a
        // process that stops answering the heartbeat is restarted.
        this.settle(id);
        reject(new KeoError('busy', SOFT.has(method) ? `${app === 'whatsapp_bg' ? 'WhatsApp' : 'Telegram'} in the background is busy. Try again in a moment.` : `${app === 'whatsapp_bg' ? 'WhatsApp' : 'Telegram'} in the background is still loading. Keo tries again shortly.`));
      }, ms);
      const w: Pending = { resolve: resolve as (v: unknown) => void, reject, timer, app, method };
      if (signal) {
        const onAbort = () => {
          this.proc?.postMessage({ t: 'abort', id });
          if (!this.pending.has(id)) return;
          this.settle(id);
          reject(new KeoError('aborted', 'Stopped.'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        w.off = () => signal.removeEventListener('abort', onAbort);
      }
      this.pending.set(id, w);
      try {
        p.postMessage({ t: 'call', id, app, method, args });
      } catch (e) {
        this.settle(id);
        reject(e);
      }
    });
  }

  /** The two background apps, as Keo's live chats use them. */
  backgrounds(linkedFile: (app: BgApp) => string): Record<BgApp, ChatBackground> {
    const make = (app: BgApp, appName: string): ChatBackground => ({
      appName,
      status: () => this.call<WebChatStatus>(app, 'status'),
      link: () => this.call<WebChatStatus>(app, 'link'),
      openChat: (contact, signal) => this.call(app, 'openChat', [contact], signal),
      read: () => this.call<{ header: string | null; messages: WaMessage[] }>(app, 'read'),
      send: (contact, text, signal) => this.call(app, 'send', [contact, text], signal),
      unread: () => this.call(app, 'unread'),
      latest: () => this.call(app, 'latest'),
      list: () => this.call(app, 'list'),
      sendFiles: (contact: string, files: string[], caption: string, signal?: AbortSignal) => this.call(app, 'sendFiles', [contact, files, caption], signal),
      postStatus: (p: { text?: string; files?: string[]; caption?: string }) => this.call(app, 'postStatus', [p]),
      account: (): WebChatAccount | null => readLinkedAccount(linkedFile(app)),
      unlink: async () => {
        await this.call(app, 'unlink');
        this.d.changed();
      },
      close: async () => {
        if (this.proc) await this.call(app, 'close').catch(() => undefined);
      },
    });
    return { whatsapp_bg: make('whatsapp_bg', 'WhatsApp'), telegram_bg: make('telegram_bg', 'Telegram') };
  }

  /** Keo is closing: the browsers close, then the process ends. */
  async shutdown(): Promise<void> {
    const p = this.proc;
    if (p) {
      await Promise.all([this.call('whatsapp_bg', 'close').catch(() => undefined), this.call('telegram_bg', 'close').catch(() => undefined)]);
    }
    this.closed = true;
    this.stopHeartbeat();
    this.failAll('closed', 'WhatsApp and Telegram in the background were closed.');
    this.proc = null;
    try {
      p?.postMessage({ t: 'shutdown' });
    } catch {
      /* gone */
    }
    setTimeout(() => {
      try {
        p?.kill();
      } catch {
        /* gone */
      }
    }, 2000).unref?.();
  }
}
