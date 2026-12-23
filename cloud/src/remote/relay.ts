/**
 * Keo Remote on Cloudflare: the Worker routes (/v1/remote/...) and the Durable Object that holds one
 * account's relay (RelayCore). The PC and phones connect OUT to /v1/remote/connect over a WebSocket;
 * the Worker checks the Keo sign-in, then hands the connection to that account's relay, which checks
 * the device's own secret. Connections hibernate while quiet (no cost while nobody talks).
 *
 * Sign-in and device secret travel as WebSocket sub-protocols (never in the URL, which gets logged):
 *   keo.remote.v1, keo-auth.<access token>, keo-device.<device id>.<device secret>
 *   and, from Keo 1.27.1, keo-version.<app version> (so the other device knows what it understands).
 */

import { REMOTE_PROTOCOL, type ServerMessage } from '../../../src/shared/remoteProtocol';
import { fail, json, type Env, type Supabase } from '../gateway';
import { RelayCore, RelayError, type PushMessage, type RelaySocket, type RelayStorage, type SendPush } from './relayCore';
import { accountCipher, ChatStore, type ChatStorage } from './chatStore';

// -- the small part of the Workers runtime used here --------------------------------------------

interface DOWebSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(v: unknown): void;
  deserializeAttachment(): unknown;
}
interface DOState {
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<boolean>;
    list<T>(o: { prefix: string; startAfter?: string; limit?: number }): Promise<Map<string, T>>;
    setAlarm(at: number): Promise<void>;
    deleteAlarm(): Promise<void>;
    deleteAll(): Promise<void>;
  };
  acceptWebSocket(ws: DOWebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): DOWebSocket[];
}
interface DONamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(req: Request): Promise<Response> };
}
declare const WebSocketPair: { new (): { 0: DOWebSocket; 1: DOWebSocket } };

export interface RemoteEnv extends Env {
  /** wrangler.toml [[durable_objects.bindings]]: one relay per account. Without it, Keo Remote is off. */
  RELAY?: DONamespace;
  /** Secret (wrangler secret put KEO_SYNC_KEY): encrypts synced chats. Without it, chat sync is off. */
  KEO_SYNC_KEY?: string;
  /** Optional secret: Expo's access token, when "enhanced push security" is on in the Expo account. */
  EXPO_ACCESS_TOKEN?: string;
  EXPO_PUSH_URL?: string;
}

// -- Worker routes ---------------------------------------------------------------------------------

/** /v1/remote/... (Keo Remote) and /v1/sync/... (chat sync). Null when the route is neither. */
export async function handleRemote(req: Request, route: string, env: RemoteEnv, db: Supabase): Promise<Response | null> {
  const sync = route === '/v1/sync/push' || route === '/v1/sync/pull';
  if (!route.startsWith('/v1/remote/') && !sync) return null;
  if (!env.RELAY) return fail(503, 'Keo Remote is not switched on in Keo Cloud yet.', 'remote_off');
  if (sync && !env.KEO_SYNC_KEY) return fail(503, 'Chat sync is not switched on in Keo Cloud yet.', 'sync_off');
  const upgrade = req.headers.get('upgrade')?.toLowerCase() === 'websocket';
  const protocols = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map((p) => p.trim());
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1]?.trim();
  const token = bearer ?? protocols.find((p) => p.startsWith('keo-auth.'))?.slice('keo-auth.'.length);
  if (!token) return fail(401, 'Sign in to Keo first.', 'not_signed_in', 'authentication_error');
  const user = await db.user(token);
  if (!user) return fail(401, 'Your Keo sign-in has expired. Sign in again.', 'sign_in_expired', 'authentication_error');
  const op = sync ? route.slice('/v1/'.length) : route.slice('/v1/remote/'.length);
  if (op === 'connect' && !upgrade) return fail(426, 'Connect with a WebSocket.', 'upgrade_required');
  const ok = sync || op === 'connect' || op === 'state' || op === 'devices' || op === 'pin' || /^devices\/[0-9a-f-]{36}\/(revoke|rename)$/.test(op) || op === 'files' || /^files\/[0-9a-f-]{36}\/(\d{1,4}|done|received)$/.test(op);
  if (!ok) return fail(404, 'No such Keo Remote route.', 'not_found');
  // The relay is reached only through here, with who it is for set by the Worker.
  const headers = new Headers(req.headers);
  headers.set('x-keo-user', user.id);
  headers.set('x-keo-op', op);
  headers.delete('authorization');
  const relay = env.RELAY.get(env.RELAY.idFromName(user.id));
  return relay.fetch(new Request(req.url, { method: req.method, headers, body: req.method === 'GET' || req.method === 'HEAD' ? null : req.body }));
}

/** A wiped relay stays shut this long: a PC still syncing must not put chats back while the account goes. */
const SHUT_MS = 60 * 60_000;

/**
 * Deletes everything the account's relay keeps: devices, synced chats, waiting files, history. Only
 * Keo Cloud itself calls this (account deletion); no route from outside reaches it.
 */
export async function wipeRelay(env: RemoteEnv, userId: string): Promise<boolean> {
  if (!env.RELAY) return true;
  const relay = env.RELAY.get(env.RELAY.idFromName(userId));
  const r = await relay.fetch(new Request('https://relay/wipe', { method: 'POST', headers: { 'x-keo-user': userId, 'x-keo-op': 'account/wipe' } })).catch(() => null);
  return !!r?.ok;
}

// -- the Durable Object -------------------------------------------------------------------------------

interface Attachment {
  deviceId: string;
}

export class KeoRelay {
  private readonly core: RelayCore;
  private chats: ChatStore | null = null;
  /** Sockets being closed (still listed by the runtime while their close is handled). */
  private readonly closing = new Set<DOWebSocket>();

  constructor(
    private readonly state: DOState,
    private readonly env: RemoteEnv,
  ) {
    const storage: RelayStorage = {
      get: (k) => state.storage.get(k),
      put: (k, v) => state.storage.put(k, v),
      delete: (k) => state.storage.delete(k),
      list: (prefix) => state.storage.list({ prefix }),
    };
    this.core = new RelayCore(storage, { now: () => Date.now(), sockets: () => this.sockets(), sendPush: expoPush(env, (u, i) => fetch(u, i)) });
  }

  private sockets(): RelaySocket[] {
    return this.state.getWebSockets().flatMap((ws) => {
      if (this.closing.has(ws)) return [];
      const a = ws.deserializeAttachment() as Attachment | null;
      return a?.deviceId ? [{ deviceId: a.deviceId, send: (d: string) => ws.send(d), close: (c: number, r: string) => ws.close(c, r) }] : [];
    });
  }

  async fetch(req: Request): Promise<Response> {
    const op = req.headers.get('x-keo-op') ?? '';
    if (op === 'account/wipe') return this.wipe();
    if (await this.shut()) return fail(410, 'This Keo account was deleted.', 'account_deleted', 'authentication_error');
    try {
      if (op === 'connect') return await this.connect(req);
      if (op === 'state' && req.method === 'GET') return json(200, await this.core.snapshot());
      if (op === 'sync/pull' && req.method === 'GET') {
        const u = new URL(req.url);
        return json(200, await (await this.chatStore(req)).pull(Number(u.searchParams.get('since') ?? 0), Number(u.searchParams.get('limit') ?? 0)));
      }
      if (op === 'sync/push' && req.method === 'POST') {
        if (Number(req.headers.get('content-length') ?? 0) > 2_000_000) return fail(413, 'Too much at once: send fewer changes.', 'too_large');
        const r = await (await this.chatStore(req)).push(await req.json().catch(() => null));
        if (r.applied) await this.core.syncChanged(r.rev);
        return json(200, r);
      }
      // Files: the device sending or receiving proves which one it is (x-keo-device: id.secret).
      const f = /^files(?:\/([0-9a-f-]{36})\/(\d{1,4}|done|received))?$/.exec(op);
      if (f) {
        const dev = req.headers.get('x-keo-device') ?? '';
        const dot = dev.indexOf('.');
        const [id, secret] = dot > 0 ? [dev.slice(0, dot), dev.slice(dot + 1)] : ['', ''];
        if (!f[1] && req.method === 'POST') return json(201, await this.core.createFile(id, secret, (await req.json().catch(() => ({}))) as Record<string, unknown>));
        if (f[2] === 'done' && req.method === 'POST') return json(200, await this.core.finishFile(id, secret, f[1]!));
        if (f[2] === 'received' && req.method === 'POST') return json(200, await this.core.receivedFile(id, secret, f[1]!, ((await req.json().catch(() => ({}))) as { note?: unknown }).note));
        if (f[1] && /^\d+$/.test(f[2]!) && req.method === 'PUT') {
          if (Number(req.headers.get('content-length') ?? 0) > 600 * 1024) return fail(413, 'That piece is too big.', 'too_large');
          await this.core.putChunk(id, secret, f[1], Number(f[2]), new Uint8Array(await req.arrayBuffer()));
          return json(200, { ok: true });
        }
        if (f[1] && /^\d+$/.test(f[2]!) && req.method === 'GET') return new Response(await this.core.getChunk(id, secret, f[1], Number(f[2])), { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
        return fail(405, 'That is not allowed here.', 'method_not_allowed');
      }
      const body = req.method === 'POST' ? ((await req.json().catch(() => ({}))) as Record<string, unknown>) : {};
      if (op === 'devices' && req.method === 'POST') return json(201, await this.core.register(body as never));
      if (op === 'devices' && req.method === 'GET') return json(200, { devices: (await this.core.snapshot()).devices });
      if (op === 'pin' && req.method === 'POST') {
        await this.core.setPin(String(body.deviceId ?? ''), String(body.deviceSecret ?? ''), body.pin);
        return json(200, { ok: true });
      }
      const m = /^devices\/([0-9a-f-]{36})\/(revoke|rename)$/.exec(op);
      if (m && req.method === 'POST') return json(200, m[2] === 'revoke' ? await this.core.revoke(m[1]!) : await this.core.rename(m[1]!, body.name));
      return fail(405, 'That is not allowed here.', 'method_not_allowed');
    } catch (e) {
      if (e instanceof RelayError) return fail(e.status, e.message, e.code);
      throw e;
    } finally {
      await this.schedule();
    }
  }

  private async shut(): Promise<boolean> {
    return Number((await this.state.storage.get<number>('wiped')) ?? 0) > Date.now() - SHUT_MS;
  }

  private async wipe(): Promise<Response> {
    // Shut first, so nothing is written back between the two.
    await this.state.storage.put('wiped', Date.now());
    for (const ws of this.state.getWebSockets()) {
      this.closing.add(ws);
      try {
        ws.send(JSON.stringify({ type: 'revoked' } satisfies ServerMessage));
        ws.close(4001, 'account deleted');
      } catch {
        /* already gone */
      }
    }
    await this.state.storage.deleteAlarm();
    await this.state.storage.deleteAll();
    await this.state.storage.put('wiped', Date.now());
    this.chats = null;
    return json(200, { ok: true });
  }

  /** The account's synced chats (the key is derived from the account id the Worker set). */
  private async chatStore(req: Request): Promise<ChatStore> {
    if (this.chats) return this.chats;
    const userId = req.headers.get('x-keo-user');
    if (!userId || !this.env.KEO_SYNC_KEY) throw new RelayError(503, 'sync_off', 'Chat sync is not switched on in Keo Cloud yet.');
    const s = this.state.storage;
    const storage: ChatStorage = {
      get: (k) => s.get(k),
      put: (k, v) => s.put(k, v),
      delete: (k) => s.delete(k),
      list: (prefix) => s.list({ prefix }),
      listAfter: (prefix, startAfter, limit) => s.list({ prefix, startAfter, limit }),
    };
    this.chats = new ChatStore(storage, await accountCipher(this.env.KEO_SYNC_KEY, userId));
    return this.chats;
  }

  private async connect(req: Request): Promise<Response> {
    const protocols = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map((p) => p.trim());
    if (!protocols.includes(REMOTE_PROTOCOL)) return fail(400, `Use the ${REMOTE_PROTOCOL} protocol.`, 'bad_protocol');
    const dev = protocols.find((p) => p.startsWith('keo-device.'))?.slice('keo-device.'.length) ?? '';
    const dot = dev.indexOf('.');
    const device = await this.core.authenticate(dot > 0 ? dev.slice(0, dot) : '', dot > 0 ? dev.slice(dot + 1) : '');
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.state.acceptWebSocket(server, [device.id]);
    server.serializeAttachment({ deviceId: device.id } satisfies Attachment);
    const version = protocols.find((p) => p.startsWith('keo-version.'))?.slice('keo-version.'.length);
    for (const m of await this.core.connected(device.id, version)) server.send(JSON.stringify(m));
    return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': REMOTE_PROTOCOL } } as ResponseInit);
  }

  async webSocketMessage(ws: DOWebSocket, message: string | ArrayBuffer): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a?.deviceId || typeof message !== 'string' || (await this.shut())) return;
    const out: ServerMessage[] = await this.core.message(a.deviceId, message);
    for (const m of out) ws.send(JSON.stringify(m));
    if (out.some((m) => m.type === 'revoked')) ws.close(4001, 'device removed');
    await this.schedule();
  }

  async webSocketClose(ws: DOWebSocket): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment | null;
    // Closed by the wipe: there is no device left to mark as offline.
    if (await this.shut()) return void this.closing.delete(ws);
    this.closing.add(ws);
    try {
      if (a?.deviceId) await this.core.disconnected(a.deviceId);
    } finally {
      this.closing.delete(ws);
    }
  }

  async webSocketError(ws: DOWebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  /** Expiries (instructions waiting 24 h for an offline PC, unanswered approvals) run on an alarm. */
  async alarm(): Promise<void> {
    await this.schedule();
  }

  private async schedule(): Promise<void> {
    const next = await this.core.sweep();
    if (next === null) await this.state.storage.deleteAlarm();
    else await this.state.storage.setAlarm(next + 1000);
  }
}

/**
 * Push notifications through Expo's push service (the phone app is built with Expo; Expo hands the
 * message to Google's or Apple's service). Only the short, generic text the relay chose is sent.
 */
export function expoPush(env: RemoteEnv, f: (url: string, init?: RequestInit) => Promise<Response>): SendPush {
  return async (messages: PushMessage[]) => {
    const out: Array<{ ok: boolean; unregistered?: boolean }> = [];
    for (let i = 0; i < messages.length; i += 100) {
      const batch = messages.slice(i, i + 100);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 5000);
      try {
        const r = await f(env.EXPO_PUSH_URL ?? 'https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json', ...(env.EXPO_ACCESS_TOKEN ? { authorization: `Bearer ${env.EXPO_ACCESS_TOKEN}` } : {}) },
          body: JSON.stringify(batch),
          signal: ctl.signal,
        });
        const j = (await r.json().catch(() => ({}))) as { data?: Array<{ status?: string; details?: { error?: string } }> };
        for (let k = 0; k < batch.length; k++) {
          const t = r.ok ? j.data?.[k] : undefined;
          out.push({ ok: t?.status === 'ok', ...(t?.details?.error === 'DeviceNotRegistered' ? { unregistered: true } : {}) });
        }
      } catch {
        for (let k = 0; k < batch.length; k++) out.push({ ok: false });
      } finally {
        clearTimeout(timer);
      }
    }
    return out;
  };
}
