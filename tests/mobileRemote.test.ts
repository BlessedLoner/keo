import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RelayCore, type RelaySocket } from '../cloud/src/remote/relayCore';
import { RemoteLink } from '../src/main/remote/remoteLink';
import { Logger } from '../src/main/logging/logger';
import { RemoteClient, type WsLike } from '../mobile/src/lib/remoteClient';
import { KeoAuth } from '../mobile/src/lib/auth';
import { applyEvent, EMPTY_SNAPSHOT, pendingApprovals, primaryPc } from '../mobile/src/lib/remoteState';
import type { Message, Task } from '../src/shared/domain';

const GATEWAY = 'https://cloud.test/v1';
const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
/** Waits until `ok()` is true (many async hops between phone, relay and PC), at most 2 s. */
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
};

/**
 * The phone app's Keo Remote client and the PC's, both real, joined through the real relay logic
 * in memory (fake WebSockets, fake HTTP). Keo's agent and task engine on the PC are fakes.
 */
function world() {
  const data = new Map<string, unknown>();
  let sockets: Array<RelaySocket & { ws: unknown }> = [];
  const core = new RelayCore(
    {
      get: async <T>(k: string) => structuredClone(data.get(k)) as T | undefined,
      put: async (k, v) => void data.set(k, structuredClone(v)),
      delete: async (k) => data.delete(k),
      list: async <T>(p: string) => new Map([...data.entries()].filter(([k]) => k.startsWith(p)).map(([k, v]) => [k, structuredClone(v) as T])),
    },
    { now: () => Date.now(), sockets: () => sockets },
  );
  class FakeWs implements WsLike {
    readyState = 0;
    onopen: WsLike['onopen'] = null;
    onmessage: WsLike['onmessage'] = null;
    onclose: WsLike['onclose'] = null;
    onerror: WsLike['onerror'] = null;
    id = '';
    constructor(_url: string, protocols: string[]) {
      const dev = protocols.find((p) => p.startsWith('keo-device.'))!.slice('keo-device.'.length);
      const [id, secret] = [dev.slice(0, dev.indexOf('.')), dev.slice(dev.indexOf('.') + 1)];
      void (async () => {
        await core.authenticate(id, secret);
        this.id = id;
        this.readyState = 1;
        sockets.push({ deviceId: id, ws: this, send: (d) => this.onmessage?.({ data: d }), close: (c) => this.close(c) });
        this.onopen?.({});
        for (const m of await core.connected(id)) this.onmessage?.({ data: JSON.stringify(m) });
      })();
    }
    send(d: string) {
      void core.message(this.id, d).then((out) => out.forEach((m) => this.onmessage?.({ data: JSON.stringify(m) })));
    }
    close(code = 1000) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      sockets = sockets.filter((s) => s.ws !== this);
      void core.disconnected(this.id);
      this.onclose?.({ code });
    }
  }
  const http = async (url: string, init?: RequestInit) => {
    const op = url.slice(GATEWAY.length + 1);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    try {
      if (op === 'remote/devices') return new Response(JSON.stringify(await core.register(body as never)), { status: 201 });
      if (op === 'remote/pin') return (await core.setPin(String(body.deviceId), String(body.deviceSecret), body.pin), new Response('{"ok":true}'));
    } catch (e) {
      return new Response(JSON.stringify({ error: { message: (e as Error).message } }), { status: 400 });
    }
    return new Response('{}', { status: 404 });
  };
  return { core, FakeWs, http };
}

describe('Keo Mobile ↔ Keo Remote ↔ the PC', () => {
  it('asks the PC from the phone, sees the real answer, and approves an action with the PIN', async () => {
    const w = world();
    // The PC.
    let pcSecret: string | null = null;
    let tasks: Task[] = [];
    const approved: string[] = [];
    const pc = new RemoteLink({
      log: new Logger(null),
      account: { signedIn: () => true, userId: () => 'u-ana', fresh: async () => undefined, token: () => 'tok' },
      secret: { get: () => pcSecret, set: (v) => void (pcSecret = v), delete: () => void (pcSecret = null) },
      fetch: (u, i) => w.http(u.replace('/v1/remote/', '/v1/remote/'), i),
      WebSocket: w.FakeWs,
      gatewayUrl: GATEWAY,
      device: { name: 'Home PC', platform: 'win32', appVersion: '1.24.0' },
      handledFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'keo-m-')), 'h.json'),
      filesDir: path.join(os.tmpdir(), 'keo-m-files'),
      agent: {
        send: (conversationId) => ({ userMessageId: 'u', done: Promise.resolve({ id: 'r', conversationId, role: 'assistant', content: 'Homepage and pricing are done; sign-in is next.', status: 'complete', createdAt: '', meta: {} } as Message) }),
        cancel: () => false,
        activeConversations: () => [],
      },
      conversations: { get: () => null, create: (title) => ({ id: 'conv-phone', title, projectId: null, createdAt: '', updatedAt: '', messageCount: 0 }) },
      tasks: {
        list: () => tasks,
        get: () => null,
        approveStep: (stepId) => (approved.push(stepId), tasks[0]!),
        denyStep: () => tasks[0]!,
        cancel: () => tasks[0]!,
      },
      setEnabled: () => undefined,
    });
    await pc.enable();
    await flush();
    await pc.setPin('2580');

    // The phone, signed in.
    let phoneSecret: string | null = null;
    const views: number[] = [];
    const phone = new RemoteClient({
      fetch: w.http,
      WebSocket: w.FakeWs,
      gatewayUrl: GATEWAY,
      auth: { token: async () => 'tok', userId: () => 'u-ana' },
      secret: { get: async () => phoneSecret, set: async (v) => void (phoneSecret = v), delete: async () => void (phoneSecret = null) },
      device: { name: 'Pixel 8', platform: 'android', appVersion: '1.0.0' },
      onView: (v) => void views.push(v.snapshot.commands.length),
    });
    await phone.start();
    await flush();
    const target = primaryPc(phone.current().snapshot)!;
    expect(target).toMatchObject({ name: 'Home PC', online: true });

    await phone.ask(target.id, 'How is the website going?');
    await until(() => phone.current().snapshot.commands[0]?.status === 'done');
    expect(phone.current().snapshot.commands[0]).toMatchObject({ status: 'done', result: 'Homepage and pricing are done; sign-in is next.' });

    // An approval appears on the phone; a wrong PIN is refused, the right one goes through to the PC's engine.
    tasks = [{ id: 't1', title: 'Send the cut to Ada', rationale: '', origin: 'model', conversationId: null, state: 'awaiting_authorization', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', finishedAt: null, note: null, correlationId: 'c', steps: [{ id: 's1', taskId: 't1', index: 0, capabilityId: 'email.send', capabilityVersion: '1', title: 'Send', input: { to: 'ada@example.test' }, inputHash: 'h1', dependsOn: [], state: 'awaiting_authorization', requiresApproval: true, approval: null, preview: { summary: 'Send an email to ada@example.test', target: null, consequences: [], dataExport: null }, attempts: 0, maxAttempts: 1, idempotencyKey: 'k', result: null, error: null, errorCode: null, verification: 'none', verificationDetail: null, startedAt: null, finishedAt: null } as never] }];
    pc.tasksChanged();
    await flush();
    const waiting = pendingApprovals(phone.current().snapshot);
    expect(waiting.map((a) => a.action)).toEqual(['Send an email to ada@example.test']);
    await expect(phone.decide('s1', 'h1', 'approve', '1111')).rejects.toThrow(/Wrong PIN/);
    await phone.decide('s1', 'h1', 'approve', '2580');
    await until(() => !!phone.current().snapshot.approvals[0]?.outcome);
    expect(approved).toEqual(['s1']);
    expect(phone.current().snapshot.approvals[0]).toMatchObject({ status: 'approved', outcome: expect.stringMatching(/Approved on your phone/) });
    phone.stop();
    pc.stop();
  });

  it('applies live events in order and drops a removed device', () => {
    const s = applyEvent(EMPTY_SNAPSHOT, { kind: 'device', device: { id: 'd1', kind: 'desktop', name: 'PC', platform: 'win32', appVersion: '1', createdAt: '2026-12-01T00:00:00Z', lastSeenAt: null, online: true, revokedAt: null, activity: null, busy: false, push: false } });
    expect(primaryPc(s)?.id).toBe('d1');
    const gone = applyEvent(s, { kind: 'device', device: { ...s.devices[0]!, revokedAt: '2026-12-02T00:00:00Z' } });
    expect(gone.devices).toEqual([]);
    expect(primaryPc(gone)).toBeNull();
  });
});

describe('Keo Mobile sign-in', () => {
  it('signs in against Keo’s Supabase, keeps the session only in secure storage, and refreshes it before it runs out', async () => {
    let saved: string | null = null;
    let clock = 1_000_000;
    const calls: string[] = [];
    const auth = new KeoAuth({
      supabaseUrl: 'https://db.test',
      anonKey: 'anon',
      now: () => clock,
      storage: { get: async () => saved, set: async (v) => void (saved = v), delete: async () => void (saved = null) },
      fetch: async (url, init) => {
        calls.push(url);
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>;
        if (url.endsWith('grant_type=password')) {
          if (body.password !== 'right-password') return new Response(JSON.stringify({ error_description: 'Invalid login credentials' }), { status: 400 });
          return new Response(JSON.stringify({ access_token: 'a1', refresh_token: 'r1', expires_in: 3600, user: { id: 'u-ana', email: 'ana@example.test' } }));
        }
        if (url.endsWith('grant_type=refresh_token')) return new Response(JSON.stringify({ access_token: 'a2', refresh_token: 'r2', expires_in: 3600, user: { id: 'u-ana' } }));
        return new Response('{}');
      },
    });
    await expect(auth.signIn('ana@example.test', 'nope')).rejects.toThrow('That email and password don’t match a Keo account.');
    await auth.signIn('ana@example.test', 'right-password');
    expect(JSON.parse(saved!)).toMatchObject({ access: 'a1', userId: 'u-ana' });
    expect(saved).not.toContain('right-password');
    expect(await auth.token()).toBe('a1');
    clock += 3500 * 1000;
    expect(await auth.token()).toBe('a2');
    // A restart reads the saved session.
    const again = new KeoAuth({ supabaseUrl: 'https://db.test', anonKey: 'anon', now: () => clock, storage: { get: async () => saved, set: async () => undefined, delete: async () => undefined }, fetch: async () => new Response('{}') });
    expect((await again.load())?.email).toBe('ana@example.test');
    await auth.signOut();
    expect(saved).toBeNull();
  });
});
