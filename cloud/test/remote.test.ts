import { describe, expect, it } from 'vitest';
import { RelayCore, type PushMessage, type RelaySocket, type RelayStorage } from '../src/remote/relayCore';
import { expoPush, handleRemote, type RemoteEnv } from '../src/remote/relay';
import { Supabase } from '../src/gateway';
import type { RemoteSnapshot, ServerMessage } from '../../src/shared/remoteProtocol';

/** One account's relay in memory, with a fake clock, a fake PC and a fake phone (no Cloudflare, no network). */
class World {
  data = new Map<string, unknown>();
  clock = Date.parse('2026-12-01T10:00:00Z');
  open = new Map<string, Array<{ msgs: ServerMessage[]; closed: boolean }>>();
  notes: Array<{ title: string; body: string; to: string; channelId: string }> = [];
  gone = new Set<string>();
  store: RelayStorage = {
    get: async <T>(k: string) => structuredClone(this.data.get(k)) as T | undefined,
    put: async (k, v) => void this.data.set(k, structuredClone(v)),
    delete: async (k) => this.data.delete(k),
    list: async <T>(prefix: string) => new Map([...this.data.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T])),
  };
  core = new RelayCore(this.store, {
    now: () => this.clock,
    sockets: () =>
      [...this.open.entries()].flatMap(([deviceId, conns]) =>
        conns
          .filter((c) => !c.closed)
          .map(
            (c): RelaySocket => ({
              deviceId,
              send: (d) => void c.msgs.push(JSON.parse(d) as ServerMessage),
              close: () => void (c.closed = true),
            }),
          ),
      ),
    sendPush: async (ms: PushMessage[]) => {
      for (const m of ms) this.notes.push({ title: m.title, body: m.body, to: m.to, channelId: m.channelId });
      return ms.map((m) => (this.gone.has(m.to) ? { ok: false, unregistered: true } : { ok: true }));
    },
  });

  async connect(deviceId: string) {
    const conn = { msgs: [] as ServerMessage[], closed: false };
    this.open.set(deviceId, [...(this.open.get(deviceId) ?? []), conn]);
    conn.msgs.push(...(await this.core.connected(deviceId)));
    return conn;
  }
  async drop(deviceId: string) {
    for (const c of this.open.get(deviceId) ?? []) c.closed = true;
    await this.core.disconnected(deviceId);
  }
  async say(deviceId: string, m: unknown) {
    return this.core.message(deviceId, JSON.stringify(m));
  }
  snapshot(): Promise<RemoteSnapshot> {
    return this.core.snapshot();
  }
}

async function setup() {
  const w = new World();
  const pc = await w.core.register({ kind: 'desktop', name: 'Home PC', platform: 'win32', appVersion: '1.24.0' });
  const phone = await w.core.register({ kind: 'phone', name: 'Pixel', platform: 'android', appVersion: '1.0.0' });
  await w.say(phone.device.id, { type: 'push.register', token: 'ExponentPushToken[pixel-token-123]', prefs: {} });
  return { w, pc, phone };
}

const task = (over: Record<string, unknown> = {}) => ({
  taskId: 'turn_1',
  kind: 'chat',
  title: 'Build my bakery website',
  state: 'running',
  stage: 'Writing code',
  latest: 'Made the pricing section',
  progress: null,
  conversationId: 'conv_1',
  projectId: null,
  startedAt: '2026-12-01T09:50:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  outputs: [],
  error: null,
  ...over,
});
const approval = (over: Record<string, unknown> = {}) => ({
  approvalId: 'step_1',
  taskId: 'task_1',
  stepId: 'step_1',
  inputHash: 'hash-a',
  action: 'Send an email to Ada',
  target: 'ada@example.test',
  details: 'Subject: Final cut\nHere is the final cut of the video.',
  consequences: ['An email is sent from your account.'],
  reason: 'Sending always asks.',
  ...over,
});

describe('Keo Remote relay', () => {
  it('lets in only devices with their own secret, and a removed device is shut out at once', async () => {
    const { w, pc, phone } = await setup();
    expect((await w.core.authenticate(pc.device.id, pc.secret)).kind).toBe('desktop');
    await expect(w.core.authenticate(pc.device.id, 'wrong')).rejects.toThrow(/not connected/);
    // The secret is kept only as a hash.
    expect(JSON.stringify([...w.data.values()])).not.toContain(phone.secret);

    const conn = await w.connect(phone.device.id);
    expect(conn.msgs[0]!.type).toBe('welcome');
    await w.core.revoke(phone.device.id);
    expect(conn.msgs.some((m) => m.type === 'revoked')).toBe(true);
    expect(conn.closed).toBe(true);
    await expect(w.core.authenticate(phone.device.id, phone.secret)).rejects.toThrow(/not connected/);
    expect(await w.say(phone.device.id, { type: 'ping' })).toEqual([{ type: 'revoked' }]);
    expect((await w.snapshot()).devices.map((d) => d.name)).toEqual(['Home PC']);
  });

  it('holds an instruction for an offline PC, delivers it once the PC connects, and never runs a retry twice', async () => {
    const { w, pc, phone } = await setup();
    const phoneConn = await w.connect(phone.device.id);
    const ask = { type: 'command.send', clientId: 'c-1', targetDeviceId: pc.device.id, kind: 'ask', text: 'How is the website going?', conversationId: 'conv_1' };
    expect(await w.say(phone.device.id, ask)).toEqual([]);
    expect(await w.say(phone.device.id, ask)).toEqual([]);
    let snap = await w.snapshot();
    expect(snap.commands).toHaveLength(1);
    expect(snap.commands[0]!.status).toBe('queued');

    const pcConn = await w.connect(pc.device.id);
    const delivered = pcConn.msgs.filter((m) => m.type === 'command');
    expect(delivered).toHaveLength(1);
    const cmd = (delivered[0] as Extract<ServerMessage, { type: 'command' }>).command;
    expect(cmd).toMatchObject({ kind: 'ask', text: 'How is the website going?', conversationId: 'conv_1', status: 'delivered' });

    await w.say(pc.device.id, { type: 'command.update', commandId: cmd.commandId, status: 'done', result: 'The homepage and pricing are done; I am on sign-in now.' });
    snap = await w.snapshot();
    expect(snap.commands[0]).toMatchObject({ status: 'done', result: expect.stringContaining('pricing') });
    expect(snap.activity[0]!.title).toMatch(/^Done: How is the website going\?/);
    // The phone saw it live.
    expect(phoneConn.msgs.some((m) => m.type === 'event' && m.event.kind === 'command' && m.event.command.status === 'done')).toBe(true);
    expect(w.notes.some((n) => n.title === 'Your PC answered')).toBe(true);
    // A late duplicate update changes nothing.
    await w.say(pc.device.id, { type: 'command.update', commandId: cmd.commandId, status: 'failed', result: 'x' });
    expect((await w.snapshot()).commands[0]!.status).toBe('done');
  });

  it('expires an instruction the PC never picked up after 24 hours, and says so', async () => {
    const { w, pc, phone } = await setup();
    await w.say(phone.device.id, { type: 'command.send', clientId: 'c-2', targetDeviceId: pc.device.id, kind: 'stop_all' });
    w.clock += 24 * 60 * 60 * 1000 + 1;
    await w.core.sweep();
    const snap = await w.snapshot();
    expect(snap.commands[0]).toMatchObject({ status: 'expired', result: expect.stringMatching(/offline for 24 hours/) });
    // The PC connecting later does not get it.
    const pcConn = await w.connect(pc.device.id);
    expect(pcConn.msgs.some((m) => m.type === 'command')).toBe(false);
  });

  it('approves only with the PIN, only once, and only the exact action the phone showed', async () => {
    const { w, pc, phone } = await setup();
    const pcConn = await w.connect(pc.device.id);
    const phoneConn = await w.connect(phone.device.id);
    await w.say(pc.device.id, { type: 'approval.request', approval: approval() });
    expect(phoneConn.msgs.some((m) => m.type === 'event' && m.event.kind === 'approval' && m.event.approval.status === 'pending')).toBe(true);
    expect(w.notes.some((n) => n.title === 'Keo needs your approval' && !n.body.includes('Ada'))).toBe(true);

    const decide = (pin: string, inputHash = 'hash-a', decision = 'approve') => w.say(phone.device.id, { type: 'approval.decide', approvalId: 'step_1', inputHash, decision, pin });
    // No PIN set yet: nothing is approved.
    expect((await decide('1234'))[0]).toMatchObject({ type: 'error', code: 'no_pin' });
    // Only a PC sets the PIN.
    await expect(w.core.setPin(phone.device.id, phone.secret, '1234')).rejects.toThrow(/on your PC/);
    await w.core.setPin(pc.device.id, pc.secret, '1234');
    expect((await w.snapshot()).pinSet).toBe(true);

    expect((await decide('9999'))[0]).toMatchObject({ code: 'wrong_pin', message: expect.stringMatching(/4 tries left/) });
    expect((await decide('1234', 'hash-b'))[0]).toMatchObject({ code: 'changed' });
    expect(pcConn.msgs.some((m) => m.type === 'approval.decision')).toBe(false);

    expect(await decide('1234')).toEqual([]);
    const decision = pcConn.msgs.find((m) => m.type === 'approval.decision');
    expect(decision).toMatchObject({ approvalId: 'step_1', stepId: 'step_1', inputHash: 'hash-a', decision: 'approve', by: phone.device.id });
    expect((await decide('1234'))[0]).toMatchObject({ code: 'already_decided' });

    await w.say(pc.device.id, { type: 'approval.outcome', approvalId: 'step_1', ok: true, message: 'Email sent.' });
    const snap = await w.snapshot();
    expect(snap.approvals[0]).toMatchObject({ status: 'approved', outcome: 'Email sent.' });
    expect(snap.activity[0]!.title).toBe('Approved: Send an email to Ada');
  });

  it('locks phone approvals for 15 minutes after five wrong PINs; declining never needs the PIN', async () => {
    const { w, pc, phone } = await setup();
    await w.core.setPin(pc.device.id, pc.secret, '2468');
    await w.say(pc.device.id, { type: 'approval.request', approval: approval() });
    for (let i = 0; i < 4; i++) await w.say(phone.device.id, { type: 'approval.decide', approvalId: 'step_1', inputHash: 'hash-a', decision: 'approve', pin: '0000' });
    expect((await w.say(phone.device.id, { type: 'approval.decide', approvalId: 'step_1', inputHash: 'hash-a', decision: 'approve', pin: '0000' }))[0]).toMatchObject({ message: expect.stringMatching(/locked for 15 minutes/) });
    expect((await w.say(phone.device.id, { type: 'approval.decide', approvalId: 'step_1', inputHash: 'hash-a', decision: 'approve', pin: '2468' }))[0]).toMatchObject({ code: 'pin_locked' });
    expect(await w.say(phone.device.id, { type: 'approval.decide', approvalId: 'step_1', inputHash: 'hash-a', decision: 'deny', pin: '' })).toEqual([]);
    expect((await w.snapshot()).approvals[0]!.status).toBe('denied');
  });

  it('gives a PC that was offline the decision it missed, and lets approvals expire after 10 minutes', async () => {
    const { w, pc, phone } = await setup();
    await w.core.setPin(pc.device.id, pc.secret, '1234');
    await w.say(pc.device.id, { type: 'approval.request', approval: approval() });
    await w.say(pc.device.id, { type: 'approval.request', approval: approval({ approvalId: 'step_2', stepId: 'step_2', inputHash: 'h2' }) });
    await w.say(phone.device.id, { type: 'approval.decide', approvalId: 'step_1', inputHash: 'hash-a', decision: 'approve', pin: '1234' });
    const pcConn = await w.connect(pc.device.id);
    expect(pcConn.msgs.filter((m) => m.type === 'approval.decision').map((m) => (m as { approvalId: string }).approvalId)).toEqual(['step_1']);
    w.clock += 10 * 60 * 1000 + 1;
    expect((await w.say(phone.device.id, { type: 'approval.decide', approvalId: 'step_2', inputHash: 'h2', decision: 'approve', pin: '1234' }))[0]).toMatchObject({ code: 'expired' });
  });

  it('keeps the PC’s real task state, tells the phone when work finishes, and checks who may send what', async () => {
    const { w, pc, phone } = await setup();
    const other = await w.core.register({ kind: 'desktop', name: 'Office PC', platform: 'win32', appVersion: '1.24.0' });
    await w.say(pc.device.id, { type: 'task.update', task: task() });
    expect((await w.say(other.device.id, { type: 'task.update', task: task({ state: 'failed' }) }))[0]).toMatchObject({ code: 'not_yours' });
    // A phone may not report tasks or approvals, and a PC may not send instructions.
    expect((await w.say(phone.device.id, { type: 'task.update', task: task() }))[0]).toMatchObject({ code: 'bad_message' });
    expect((await w.say(pc.device.id, { type: 'command.send', clientId: 'x', targetDeviceId: other.device.id, kind: 'stop_all' }))[0]).toMatchObject({ code: 'bad_message' });
    // An instruction for a phone is refused.
    expect((await w.say(phone.device.id, { type: 'command.send', clientId: 'y', targetDeviceId: phone.device.id, kind: 'stop_all' }))[0]).toMatchObject({ code: 'no_such_pc' });

    await w.say(pc.device.id, { type: 'task.update', task: task({ state: 'completed', latest: 'The site is ready to preview.', updatedAt: '2026-12-01T10:05:00Z' }) });
    const snap = await w.snapshot();
    expect(snap.tasks[0]).toMatchObject({ deviceId: pc.device.id, state: 'completed', progress: null });
    expect(snap.activity[0]).toMatchObject({ kind: 'task_done', title: 'Done: Build my bakery website', detail: 'The site is ready to preview.' });
    expect(w.notes.filter((n) => n.title === 'Keo finished')).toHaveLength(1);
    // Reporting the same finish again does not notify twice.
    await w.say(pc.device.id, { type: 'task.update', task: task({ state: 'completed' }) });
    expect(w.notes.filter((n) => n.title === 'Keo finished')).toHaveLength(1);
  });

  it('shows the phone whether the PC is online and what it is doing', async () => {
    const { w, pc, phone } = await setup();
    const phoneConn = await w.connect(phone.device.id);
    await w.connect(pc.device.id);
    await w.say(pc.device.id, { type: 'pc.status', busy: true, activity: 'Exporting “Podcast ep 4”' });
    expect((await w.snapshot()).devices.find((d) => d.id === pc.device.id)).toMatchObject({ online: true, busy: true, activity: 'Exporting “Podcast ep 4”' });
    await w.drop(pc.device.id);
    expect((await w.snapshot()).devices.find((d) => d.id === pc.device.id)).toMatchObject({ online: false, busy: false, activity: null });
    const seqs = phoneConn.msgs.filter((m) => m.type === 'event').map((m) => (m as { seq: number }).seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it('refuses an 11th device', async () => {
    const { w } = await setup();
    for (let i = 0; i < 8; i++) await w.core.register({ kind: 'phone', name: `Phone ${i}`, platform: 'android', appVersion: '1' });
    await expect(w.core.register({ kind: 'phone', name: 'One more', platform: 'android', appVersion: '1' })).rejects.toThrow(/already has 10 devices/);
  });
});

describe('Keo Remote push notifications', () => {
  it('says nothing private on the lock screen unless the phone asked to see details, and respects what it wants to hear', async () => {
    const { w, pc, phone } = await setup();
    await w.say(pc.device.id, { type: 'approval.request', approval: approval() });
    expect(w.notes.at(-1)).toMatchObject({ title: 'Keo needs your approval', body: 'Open Keo to see what it wants to do.', to: 'ExponentPushToken[pixel-token-123]', channelId: 'approvals' });
    expect(JSON.stringify(w.notes)).not.toContain('Ada');

    await w.say(phone.device.id, { type: 'push.register', token: 'ExponentPushToken[pixel-token-123]', prefs: { showContent: true, finished: false } });
    await w.say(pc.device.id, { type: 'approval.request', approval: approval({ approvalId: 'step_9', stepId: 'step_9', inputHash: 'h9' }) });
    expect(w.notes.at(-1)!.body).toBe('Send an email to Ada');
    const before = w.notes.length;
    await w.say(pc.device.id, { type: 'task.update', task: task({ state: 'completed' }) });
    expect(w.notes.length).toBe(before);
    expect((await w.snapshot()).devices.find((d) => d.id === phone.device.id)!.push).toBe(true);
    // Work a chat asked for ends quietly: the chat's own reply is the notification.
    await w.say(phone.device.id, { type: 'push.register', token: 'ExponentPushToken[pixel-token-123]', prefs: {} });
    for (const quiet of [true, false]) {
      await w.say(pc.device.id, { type: 'task.update', task: task({ taskId: `q_${quiet}`, state: 'running', canStop: false }) });
      await w.say(pc.device.id, { type: 'task.update', task: task({ taskId: `q_${quiet}`, state: 'completed', ...(quiet ? { quiet } : {}) }) });
      expect(w.notes.length).toBe(before + (quiet ? 0 : 1));
    }
  });

  it('stops pushing to a phone that uninstalled Keo or was removed, and warns the phones when a device is added', async () => {
    const { w, pc, phone } = await setup();
    await w.core.register({ kind: 'desktop', name: 'Office PC', platform: 'win32', appVersion: '1' });
    expect(w.notes.at(-1)).toMatchObject({ title: 'New device on your Keo account', body: 'A device was added to or removed from your Keo account.' });

    w.gone.add('ExponentPushToken[pixel-token-123]');
    await w.say(pc.device.id, { type: 'approval.request', approval: approval() });
    expect((await w.snapshot()).devices.find((d) => d.id === phone.device.id)!.push).toBe(false);
    const n = w.notes.length;
    await w.say(pc.device.id, { type: 'approval.request', approval: approval({ approvalId: 'step_2', stepId: 'step_2', inputHash: 'h2' }) });
    expect(w.notes.length).toBe(n);

    const p2 = await w.core.register({ kind: 'phone', name: 'Tablet', platform: 'android', appVersion: '1' });
    await w.say(p2.device.id, { type: 'push.register', token: 'ExponentPushToken[tablet-token-456]', prefs: {} });
    await w.core.revoke(p2.device.id);
    const m = w.notes.length;
    await w.say(pc.device.id, { type: 'approval.request', approval: approval({ approvalId: 'step_3', stepId: 'step_3', inputHash: 'h3' }) });
    expect(w.notes.slice(m).some((x) => x.to.includes('tablet'))).toBe(false);
  });

  it('refuses a token that is not an Expo push token, and a PC cannot register for pushes', async () => {
    const { w, pc, phone } = await setup();
    expect((await w.say(phone.device.id, { type: 'push.register', token: 'https://evil.test/hook', prefs: {} }))[0]).toMatchObject({ code: 'bad_message' });
    expect((await w.say(pc.device.id, { type: 'push.register', token: 'ExponentPushToken[pc-token-12345]', prefs: {} }))[0]).toMatchObject({ code: 'bad_message' });
  });

  it('hands pushes to Expo and reads which phones are gone', async () => {
    const calls: Array<{ url: string; body: unknown; auth: string | undefined }> = [];
    const send = expoPush({ EXPO_ACCESS_TOKEN: 'expo-secret' } as RemoteEnv, async (url, init) => {
      calls.push({ url, body: JSON.parse(String(init!.body)), auth: (init!.headers as Record<string, string>).authorization });
      return new Response(JSON.stringify({ data: [{ status: 'ok', id: '1' }, { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }] }));
    });
    const msg = (to: string): PushMessage => ({ to, title: 'Keo finished', body: 'Your PC finished a task.', data: { link: 'keo://task/1' }, sound: 'default', priority: 'default', channelId: 'finished' });
    expect(await send([msg('ExponentPushToken[a-token-0001]'), msg('ExponentPushToken[b-token-0002]')])).toEqual([{ ok: true }, { ok: false, unregistered: true }]);
    expect(calls[0]).toMatchObject({ url: 'https://exp.host/--/api/v2/push/send', auth: 'Bearer expo-secret' });
    const down = expoPush({} as RemoteEnv, async () => {
      throw new Error('offline');
    });
    expect(await down([msg('ExponentPushToken[a-token-0001]')])).toEqual([{ ok: false }]);
  });
});

describe('Keo Remote routes', () => {
  const env = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 's', OPENROUTER_API_KEY: 'o' } as RemoteEnv;
  const db = new Supabase(env, async (url, init) => {
    const auth = (init?.headers as Record<string, string>)?.authorization;
    if (url.endsWith('/auth/v1/user') && auth === 'Bearer tok-ana-remote') return new Response(JSON.stringify({ id: 'u-ana', email: 'a@x.test' }));
    return new Response('{}', { status: 401 });
  });

  it('is off without the relay, needs a sign-in, and hands the relay only who the account is', async () => {
    expect((await handleRemote(new Request('https://c.test/v1/remote/state'), '/v1/remote/state', env, db))!.status).toBe(503);
    const seen: Request[] = [];
    const relayEnv: RemoteEnv = { ...env, RELAY: { idFromName: (n) => `id:${n}`, get: () => ({ fetch: async (r: Request) => (seen.push(r), new Response('{}')) }) } };
    expect((await handleRemote(new Request('https://c.test/v1/remote/state'), '/v1/remote/state', relayEnv, db))!.status).toBe(401);
    expect((await handleRemote(new Request('https://c.test/v1/remote/state', { headers: { authorization: 'Bearer nope' } }), '/v1/remote/state', relayEnv, db))!.status).toBe(401);
    expect((await handleRemote(new Request('https://c.test/v1/remote/nothing', { headers: { authorization: 'Bearer tok-ana-remote' } }), '/v1/remote/nothing', relayEnv, db))!.status).toBe(404);
    expect((await handleRemote(new Request('https://c.test/v1/remote/connect', { headers: { authorization: 'Bearer tok-ana-remote' } }), '/v1/remote/connect', relayEnv, db))!.status).toBe(426);
    const r = await handleRemote(new Request('https://c.test/v1/remote/state', { headers: { authorization: 'Bearer tok-ana-remote', 'x-keo-user': 'u-evil' } }), '/v1/remote/state', relayEnv, db);
    expect(r!.status).toBe(200);
    expect(seen[0]!.headers.get('x-keo-user')).toBe('u-ana');
    expect(seen[0]!.headers.get('authorization')).toBeNull();
    expect(await handleRemote(new Request('https://c.test/v1/chat'), '/v1/chat', relayEnv, db)).toBeNull();
  });
});
