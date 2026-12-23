import { beforeEach, describe, expect, it } from 'vitest';
import { clearCache, handle, type Env } from '../src/gateway';
import { KeoRelay, wipeRelay, type RemoteEnv } from '../src/remote/relay';

/** A fake Supabase, Paystack and relay for one account ("ana"); nothing real is reached. */
function world(o: { subscription?: string | null; paystack?: 'ok' | 'down' | 'cancelled'; storage?: 'ok' | 'down'; relay?: 'ok' | 'down'; authStatus?: number } = {}) {
  const log: string[] = [];
  const env = {
    SUPABASE_URL: 'https://db.test',
    SUPABASE_ANON_KEY: 'anon',
    SUPABASE_SERVICE_ROLE_KEY: 'service-secret',
    OPENROUTER_API_KEY: 'or',
    PAYSTACK_SECRET_KEY: 'sk_test_x',
    RELAY: { idFromName: (n: string) => n, get: (id: unknown) => ({ fetch: async (r: Request) => (log.push(`relay ${String(id)} ${r.headers.get('x-keo-op')}`), new Response('{}', { status: o.relay === 'down' ? 500 : 200 })) }) },
  } as unknown as Env;
  const fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const j = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    if (url.pathname === '/auth/v1/user') return new Headers(init.headers).get('authorization') === 'Bearer ana-token' ? j({ id: 'ana', email: 'Ana@example.com' }) : j({}, 401);
    if (url.pathname === '/auth/v1/admin/users/ana' && method === 'DELETE') {
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer service-secret');
      log.push('account');
      return j({}, o.authStatus ?? 200);
    }
    if (url.host === 'api.paystack.co') {
      if (o.paystack === 'down') return j({ status: false, message: 'down' }, 500);
      if (url.pathname === '/subscription/SUB_1') return j({ status: true, data: { status: o.paystack === 'cancelled' ? 'cancelled' : 'active', email_token: 'tok' } });
      expect(JSON.parse(String(init.body))).toEqual({ code: 'SUB_1', token: 'tok' });
      log.push('plan stopped');
      return j({ status: true });
    }
    if (url.pathname === '/storage/v1/object/sites') return log.push(`files ${(JSON.parse(String(init.body)) as { prefixes: string[] }).prefixes.at(-1)}`), j([], o.storage === 'down' ? 500 : 200);
    if (url.pathname === '/rest/v1/profiles') return j([{ id: 'ana', plan: 'pro', paystack_subscription: o.subscription ?? null, paystack_email_token: null }]);
    if (url.pathname === '/rest/v1/published_sites') {
      expect(url.searchParams.get('user_id')).toBe('eq.ana');
      if (method === 'DELETE') log.push('site row');
      return j(method === 'DELETE' ? null : [{ slug: 'bean', user_id: 'ana', version: 3, files: ['index.html'] }]);
    }
    if (url.pathname === '/rest/v1/waitlist') return log.push(`waitlist ${url.searchParams.get('email')}`), j(null);
    return j([], 404);
  };
  const del = async (body: unknown = { confirm: 'DELETE', email: 'ana@example.com' }, token = 'ana-token') => {
    const r = await handle(new Request('https://cloud.heykeo.com/v1/account/delete', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), env, { fetch, waitUntil: () => undefined });
    return { status: r.status, body: (await r.json()) as { deleted?: boolean; error?: { code: string; message: string } } };
  };
  return { log, del, env, fetch };
}

beforeEach(() => clearCache());

describe('Deleting a Keo account', () => {
  it('stops the plan first, then removes sites, synced chats and the account, in that order', async () => {
    const w = world({ subscription: 'SUB_1' });
    expect(await w.del()).toEqual({ status: 200, body: { deleted: true } });
    expect(w.log).toEqual(['plan stopped', 'files bean/3/index.html', 'site row', 'relay ana account/wipe', 'waitlist eq.ana@example.com', 'account']);
  });

  it('works without a paid plan, with one already cancelled, and when tried twice', async () => {
    expect((await world().del()).status).toBe(200);
    clearCache();
    const w = world({ subscription: 'SUB_1', paystack: 'cancelled' });
    expect((await w.del()).status).toBe(200);
    expect(w.log).not.toContain('plan stopped');
    clearCache();
    expect((await world({ authStatus: 404 }).del()).body.deleted).toBe(true);
  });

  it('deletes nothing when the paid plan cannot be stopped', async () => {
    const w = world({ subscription: 'SUB_1', paystack: 'down' });
    const r = await w.del();
    expect(r.status).toBe(502);
    expect(r.body.error?.code).toBe('plan_not_stopped');
    expect(w.log).toEqual([]);
  });

  it('keeps the account when a step before it fails, and never says it was deleted', async () => {
    for (const [o, code] of [[{ storage: 'down' }, 'sites_not_removed'], [{ relay: 'down' }, 'chats_not_removed']] as const) {
      clearCache();
      const w = world(o);
      const r = await w.del();
      expect([r.status, r.body.error?.code]).toEqual([502, code]);
      expect(w.log).not.toContain('account');
    }
    clearCache();
    expect((await world({ authStatus: 500 }).del()).body).toMatchObject({ error: { code: 'not_deleted' } });
  });

  it('needs the sign-in, the word DELETE and the same email', async () => {
    const w = world();
    expect((await w.del(undefined, 'someone-else')).status).toBe(401);
    expect((await w.del({ email: 'ana@example.com' })).body.error?.code).toBe('not_confirmed');
    expect((await w.del({ confirm: 'DELETE', email: 'bob@example.com' })).body.error?.code).toBe('other_account');
    expect(w.log).toEqual([]);
  });

  it('has a public page that says how, for Google Play', async () => {
    const w = world();
    const r = await handle(new Request('https://cloud.heykeo.com/delete-account'), { ...w.env, KEO_SUPPORT_EMAIL: 'support@heykeo.com' } as Env, { fetch: w.fetch, waitUntil: () => undefined });
    expect(await r.text()).toMatch(/Delete my account[\s\S]*support@heykeo\.com[\s\S]*What is deleted/);
  });
});

describe('The relay of a deleted account', () => {
  function relay() {
    const data = new Map<string, unknown>();
    const storage = {
      get: async (k: string) => data.get(k),
      put: async (k: string, v: unknown) => void data.set(k, v),
      delete: async (k: string) => data.delete(k),
      list: async (q: { prefix: string }) => new Map([...data].filter(([k]) => k.startsWith(q.prefix))),
      setAlarm: async () => undefined,
      deleteAlarm: async () => undefined,
      deleteAll: async () => data.clear(),
    };
    const sent: string[] = [];
    const ws = { send: (d: string) => sent.push(d), close: (c: number) => sent.push(`closed ${c}`), serializeAttachment: () => undefined, deserializeAttachment: () => ({ deviceId: 'pc' }) };
    const env = { KEO_SYNC_KEY: btoa('k'.repeat(32)) } as unknown as RemoteEnv;
    const r = new KeoRelay({ storage, acceptWebSocket: () => undefined, getWebSockets: () => [ws] } as never, env);
    return { data, sent, r, ws, env: { ...env, RELAY: { idFromName: (n: string) => n, get: () => r } } as unknown as RemoteEnv };
  }
  const register = (r: KeoRelay) => r.fetch(new Request('https://x/devices', { method: 'POST', headers: { 'x-keo-op': 'devices', 'x-keo-user': 'ana' }, body: JSON.stringify({ kind: 'desktop', name: 'PC', platform: 'win32', appVersion: '1.30.0' }) }));

  it('forgets everything, signs the devices out, and lets nothing be put back', async () => {
    const w = relay();
    expect((await register(w.r)).status).toBe(201);
    w.data.set('chat:1', 'encrypted');
    expect(await wipeRelay(w.env, 'ana')).toBe(true);
    expect([...w.data.keys()]).toEqual(['wiped']);
    expect(w.sent.slice(-2)).toEqual([JSON.stringify({ type: 'revoked' }), 'closed 4001']);
    // A PC that was still syncing, and its connection closing afterwards.
    expect((await register(w.r)).status).toBe(410);
    await w.r.webSocketMessage(w.ws as never, JSON.stringify({ type: 'pc.status', busy: true }));
    await w.r.webSocketClose(w.ws as never);
    expect([...w.data.keys()]).toEqual(['wiped']);
  });

  it('is not reachable from outside', async () => {
    const w = world();
    const r = await handle(new Request('https://cloud.heykeo.com/v1/remote/account/wipe', { method: 'POST', headers: { authorization: 'Bearer ana-token', 'x-keo-op': 'account/wipe' } }), w.env, { fetch: w.fetch, waitUntil: () => undefined });
    expect(r.status).toBe(404);
    expect(w.log).toEqual([]);
  });
});
