import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RelayCore, type RelaySocket } from '../cloud/src/remote/relayCore';
import { RemoteLink, type WsLike } from '../src/main/remote/remoteLink';
import { Logger } from '../src/main/logging/logger';
import type { WorkTask } from '../src/main/remote/liveWork';
import type { AgentEvent, Message, Task, TaskStep } from '../src/shared/domain';
import type { RemoteSnapshot } from '../src/shared/remoteProtocol';

const GATEWAY = 'https://cloud.test/v1';
const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

/**
 * Keo Remote end to end with nothing real: the PC's RemoteLink talks through a fake WebSocket to the
 * real relay logic (in memory), and a fake phone talks to the same relay. Keo's agent and task engine
 * are fakes that record what was asked of them. No network, no real messages, no real actions.
 */
class World {
  data = new Map<string, unknown>();
  sockets: Array<RelaySocket & { ws: WsLike }> = [];
  phone = { id: '', secret: '', inbox: [] as unknown[] };
  core = new RelayCore(
    {
      get: async <T>(k: string) => structuredClone(this.data.get(k)) as T | undefined,
      put: async (k, v) => void this.data.set(k, structuredClone(v)),
      delete: async (k) => this.data.delete(k),
      list: async <T>(p: string) => new Map([...this.data.entries()].filter(([k]) => k.startsWith(p)).map(([k, v]) => [k, structuredClone(v) as T])),
    },
    {
      now: () => Date.now(),
      sockets: () => [...this.sockets, ...(this.phone.id ? [{ deviceId: this.phone.id, send: (d: string) => void this.phone.inbox.push(JSON.parse(d)), close: () => undefined }] : [])],
    },
  );
  secret: string | null = null;
  /** The page picture the PC sends with approvals (none by default). */
  picture: ((t: Task) => Promise<string | null>) | null = null;
  enabledSetting = false;
  // Keo's own systems, as fakes.
  sent: Array<{ conversationId: string; text: string; voice?: boolean }> = [];
  /** Work outside chats (jobs, exports). */
  work = { tasks: [] as WorkTask[], job: null as string | null, stopped: [] as string[] };
  /** Spoken steps the PC did at once (none, unless a test says otherwise). */
  quick: ((text: string) => { done: true; say: string } | { done: false; already: string[] }) | null = null;
  cancelled: string[] = [];
  active: string[] = [];
  tasks: Task[] = [];
  approved: Array<{ stepId: string; inputHash: string }> = [];
  denied: string[] = [];
  replyStatus: Message['status'] = 'complete';
  link: RemoteLink;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keo-remote-'));

  constructor() {
    const world = ((w: World) => w)(this);
    class FakeWs implements WsLike {
      readyState = 0;
      onopen: WsLike['onopen'] = null;
      onmessage: WsLike['onmessage'] = null;
      onclose: WsLike['onclose'] = null;
      onerror: WsLike['onerror'] = null;
      deviceId = '';
      constructor(url: string, protocols: string[]) {
        expect(url).toBe('wss://cloud.test/v1/remote/connect');
        expect(protocols.some((p) => p.startsWith('keo-auth.tok-'))).toBe(true);
        const dev = protocols.find((p) => p.startsWith('keo-device.'))!.slice('keo-device.'.length);
        const [id, secret] = [dev.slice(0, dev.indexOf('.')), dev.slice(dev.indexOf('.') + 1)];
        void (async () => {
          try {
            await world.core.authenticate(id, secret);
          } catch {
            this.readyState = 3;
            this.onclose?.({ code: 1008 });
            return;
          }
          this.deviceId = id;
          this.readyState = 1;
          world.sockets.push({ deviceId: id, ws: this, send: (d) => this.onmessage?.({ data: d }), close: (code) => this.drop(code) });
          this.onopen?.({});
          for (const m of await world.core.connected(id)) this.onmessage?.({ data: JSON.stringify(m) });
        })();
      }
      send(data: string) {
        void world.core.message(this.deviceId, data).then((out) => out.forEach((m) => this.onmessage?.({ data: JSON.stringify(m) })));
      }
      close(code = 1000) {
        this.drop(code);
      }
      drop(code: number) {
        if (this.readyState === 3) return;
        this.readyState = 3;
        world.sockets = world.sockets.filter((s) => s.ws !== this);
        void world.core.disconnected(this.deviceId);
        this.onclose?.({ code });
      }
    }
    this.link = new RemoteLink({
      log: new Logger(null),
      account: { signedIn: () => true, userId: () => 'u-ana', fresh: async () => undefined, token: () => 'tok-ana' },
      secret: { get: () => this.secret, set: (v) => void (this.secret = v), delete: () => void (this.secret = null) },
      fetch: async (url, init) => {
        const op = url.slice(`${GATEWAY}/remote/`.length);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        const ok = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
        try {
          if (op === 'devices') return ok(await this.core.register(body as never), 201);
          if (op === 'state') return ok(await this.core.snapshot());
          if (op === 'pin') return (await this.core.setPin(String(body.deviceId), String(body.deviceSecret), body.pin), ok({ ok: true }));
          const m = /^devices\/(.+)\/revoke$/.exec(op);
          if (m) return ok(await this.core.revoke(m[1]!));
        } catch (e) {
          return ok({ error: { message: (e as Error).message } }, 400);
        }
        return ok({ error: { message: 'no' } }, 404);
      },
      WebSocket: FakeWs as unknown as new (url: string, protocols: string[]) => WsLike,
      gatewayUrl: GATEWAY,
      device: { name: 'Home PC', platform: 'win32', appVersion: '1.24.0' },
      handledFile: path.join(this.dir, 'handled.json'),
      picture: (t) => (this.picture ? this.picture(t) : Promise.resolve(null)),
      filesDir: path.join(this.dir, 'Downloads', 'Keo'),
      work: {
        list: () => this.work.tasks,
        jobOf: (c) => (c === 'hidden-1' ? this.work.job : null),
        stop: (id) => (this.work.tasks.some((t) => t.taskId === id) ? (this.work.stopped.push(id), 'Stopping it.') : null),
        stopAll: () => ({ stopped: this.work.tasks.map((t) => t.title), notStopped: [] }),
      },
      quick: async (text) => this.quick?.(text) ?? { done: false, already: [] },
      agent: {
        send: (conversationId, text, opts) => {
          this.sent.push({ conversationId, text, ...(opts?.voice ? { voice: true } : {}) });
          return { userMessageId: 'm-user', done: Promise.resolve({ id: 'm-reply', conversationId, role: 'assistant', content: 'The homepage and pricing are done. I am on sign-in now.', status: this.replyStatus, createdAt: '', meta: {} } as Message) };
        },
        cancel: (c) => (this.active.includes(c) ? (this.cancelled.push(c), (this.active = this.active.filter((x) => x !== c)), true) : false),
        activeConversations: () => this.active,
      },
      conversations: {
        get: (id) => (id === 'conv-site' ? { id, title: 'Bakery website', projectId: 'proj-1', createdAt: '', updatedAt: '', messageCount: 3 } : null),
        create: (title, _project, withId) => ({ id: withId ?? 'conv-phone', title, projectId: null, createdAt: '', updatedAt: '', messageCount: 0 }),
      },
      tasks: {
        list: () => this.tasks,
        get: (id) => this.tasks.find((t) => t.id === id) ?? null,
        approveStep: (stepId, inputHash) => {
          const s = this.tasks.flatMap((t) => t.steps).find((x) => x.id === stepId)!;
          if (s.inputHash !== inputHash) throw new Error('The approved action no longer matches what was displayed. Review it again.');
          this.approved.push({ stepId, inputHash });
          return this.tasks[0]!;
        },
        denyStep: (stepId) => (this.denied.push(stepId), this.tasks[0]!),
        cancel: (id) => {
          const t = this.tasks.find((x) => x.id === id)!;
          t.state = 'cancelled';
          return t;
        },
      },
      setEnabled: (on) => void (this.enabledSetting = on),
    });
  }

  async addPhone() {
    const r = await this.core.register({ kind: 'phone', name: 'Pixel', platform: 'android', appVersion: '1.0.0' });
    this.phone.id = r.device.id;
    this.phone.secret = r.secret;
  }
  phoneSays(m: unknown) {
    return this.core.message(this.phone.id, JSON.stringify(m));
  }
  snap(): Promise<RemoteSnapshot> {
    return this.core.snapshot();
  }
  pcId(): string {
    return (JSON.parse(this.secret!) as { deviceId: string }).deviceId;
  }
}

const step = (over: Partial<TaskStep> = {}): TaskStep =>
  ({
    id: 'step-email',
    taskId: 'task-email',
    index: 0,
    capabilityId: 'email.send',
    capabilityVersion: '1',
    title: 'Send an email',
    input: { to: 'ada@example.test', subject: 'Final cut', body: 'Here is the final cut.' },
    inputHash: 'hash-1',
    dependsOn: [],
    state: 'awaiting_authorization',
    requiresApproval: true,
    approval: null,
    preview: { summary: 'Send an email to ada@example.test', target: 'ada@example.test', consequences: ['An email is sent from your account.'], dataExport: 'ada@example.test', alwaysAskReason: 'Sending always asks.' },
    attempts: 0,
    maxAttempts: 1,
    idempotencyKey: 'k',
    result: null,
    error: null,
    errorCode: null,
    verification: 'none',
    verificationDetail: null,
    startedAt: null,
    finishedAt: null,
    ...over,
  }) as TaskStep;
const emailTask = (s = step()): Task => ({ id: 'task-email', title: 'Send the final cut to Ada', rationale: '', origin: 'model', conversationId: 'conv-site', state: 'awaiting_authorization', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', finishedAt: null, steps: [s], note: null, correlationId: 'c' });

describe('Keo Remote on the PC', () => {
  it('registers this PC once, connects out, and answers a question from the phone through Keo’s own agent', async () => {
    const w = new World();
    const st = await w.link.enable();
    await flush();
    expect(st.deviceId).toBeTruthy();
    expect(w.link.status().connected).toBe(true);
    await w.addPhone();
    expect((await w.snap()).devices.find((d) => d.kind === 'desktop')).toMatchObject({ name: 'Home PC', online: true });

    await w.phoneSays({ type: 'command.send', clientId: 'ask-1', targetDeviceId: w.pcId(), kind: 'ask', text: 'How is the website going?', conversationId: 'conv-site' });
    await flush();
    expect(w.sent).toEqual([{ conversationId: 'conv-site', text: 'How is the website going?' }]);
    const cmd = (await w.snap()).commands[0]!;
    expect(cmd).toMatchObject({ status: 'done', result: 'The homepage and pricing are done. I am on sign-in now.' });

    // A question without a chat goes to a "From your phone" chat on the PC.
    await w.phoneSays({ type: 'command.send', clientId: 'ask-2', targetDeviceId: w.pcId(), kind: 'ask', text: 'Export the podcast' });
    await flush();
    expect(w.sent[1]).toEqual({ conversationId: 'conv-phone', text: 'Export the podcast' });

    // A new chat the phone started on the PC keeps the id the phone chose, so the phone can open it at once.
    await w.phoneSays({ type: 'command.send', clientId: 'ask-3', targetDeviceId: w.pcId(), kind: 'ask', text: 'Make a poster', conversationId: 'phonechosen123' });
    await flush();
    expect(w.sent[2]).toEqual({ conversationId: 'phonechosen123', text: 'Make a poster' });
  });

  it('said on a call: plain steps are done at once, the rest goes to the agent as spoken words, without a notification for what was heard', async () => {
    const w = new World();
    await w.link.enable();
    await flush();
    await w.addPhone();
    const say = async (clientId: string, text: string, over: Record<string, unknown> = {}) => {
      await w.phoneSays({ type: 'command.send', clientId, targetDeviceId: w.pcId(), kind: 'ask', text, conversationId: 'call-1', spoken: true, ...over });
      await flush();
      return (await w.snap()).commands.find((c) => c.clientId === clientId)!;
    };
    w.quick = (t) => (t === 'open Chrome' ? { done: true, say: 'Opened Chrome.' } : t.startsWith('open Gmail') ? { done: false, already: ['Opened Gmail.'] } : { done: false, already: [] });
    expect(await say('s1', 'open Chrome')).toMatchObject({ status: 'done', result: 'Opened Chrome.', spoken: true });
    expect(w.sent).toEqual([]);
    expect(await say('s2', 'open Gmail and click Send')).toMatchObject({ status: 'done' });
    expect(w.sent).toEqual([{ conversationId: 'call-1', text: 'open Gmail and click Send\n\n(Already done just now, do not repeat: Opened Gmail.)', voice: true }]);
    // Typed on the phone: never the quick path.
    expect((await say('s3', 'open Chrome', { spoken: undefined })).result).toContain('The homepage');
    // Busy: a change stops the old work and goes to the same chat; something new gets its own.
    w.active = ['call-1'];
    await say('s4', 'no, make it blue');
    expect([w.cancelled, w.sent.at(-1)!.conversationId]).toEqual([['call-1'], 'call-1']);
    w.active = ['call-1'];
    await say('s5', 'find me a cheap flight');
    expect([w.cancelled, w.sent.at(-1)!.conversationId]).toEqual([['call-1'], 'conv-phone']);
    // Stopped is not a failure.
    w.active = [];
    w.replyStatus = 'cancelled';
    expect(await say('s6', 'make a poster')).toMatchObject({ status: 'rejected', result: 'Stopped.' });
  });

  it('shows the phone each chat turn’s real stage and latest step, and when it finishes', async () => {
    const w = new World();
    await w.link.enable();
    await flush();
    const ev = (e: AgentEvent) => w.link.agentEvent(e);
    ev({ type: 'turn_started', conversationId: 'conv-site', messageId: 'turn-1', correlationId: 'c' });
    ev({ type: 'phase', conversationId: 'conv-site', messageId: 'turn-1', phase: 'tool', detail: 'Writing the pricing page' });
    await flush();
    let t = (await w.snap()).tasks[0]!;
    expect(t).toMatchObject({ taskId: 'turn-1', kind: 'chat', title: 'Bakery website', projectId: 'proj-1', state: 'running', progress: null });
    expect((await w.snap()).devices.find((d) => d.kind === 'desktop')).toMatchObject({ busy: true, activity: expect.stringContaining('Bakery website') });
    ev({ type: 'turn_finished', conversationId: 'conv-site', message: { id: 'turn-1', conversationId: 'conv-site', role: 'assistant', content: 'The site is ready to preview.', status: 'complete', createdAt: '', meta: {} } });
    await flush();
    t = (await w.snap()).tasks[0]!;
    expect(t).toMatchObject({ state: 'completed', latest: 'The site is ready to preview.' });
    expect((await w.snap()).activity[0]).toMatchObject({ kind: 'task_done', title: 'Done: Bakery website' });
  });

  it('exports and background jobs reach the phone with their progress and can be stopped there; old work is not left “running”', async () => {
    const w = new World();
    await w.link.enable();
    await flush();
    await w.addPhone();
    const at = new Date().toISOString();
    const base: WorkTask = { taskId: 'export_ex_1', kind: 'studio', title: 'Exporting “Ad”', state: 'running', stage: 'Making the video', latest: null, progress: 0.4, conversationId: null, projectId: null, startedAt: at, updatedAt: at, outputs: [], error: null, canStop: true };
    w.work.tasks = [base];
    w.link.workChanged(base, true);
    const job: WorkTask = { ...base, taskId: 'job_1', kind: 'job', title: 'Find 20 cafes', stage: 'Working', progress: null };
    w.work.job = 'job_1';
    w.link.workChanged(job, true);
    // The job's hidden chat is not a second entry: its steps are the job's, and its reply does not end the job.
    w.link.agentEvent({ type: 'turn_started', conversationId: 'hidden-1', messageId: 'h1', correlationId: 'c' });
    w.link.agentEvent({ type: 'phase', conversationId: 'hidden-1', messageId: 'h1', phase: 'tool', detail: 'Reading a page' });
    w.link.agentEvent({ type: 'turn_finished', conversationId: 'hidden-1', message: { id: 'h1', status: 'complete', content: 'x' } as never });
    await new Promise((r) => setTimeout(r, 1100));
    await flush();
    let tasks = (await w.snap()).tasks;
    expect(tasks.map((t) => t.taskId).sort()).toEqual(['export_ex_1', 'job_1']);
    expect(tasks.find((t) => t.taskId === 'export_ex_1')).toMatchObject({ progress: 0.4, canStop: true, deviceId: w.pcId() });
    expect(tasks.find((t) => t.taskId === 'job_1')).toMatchObject({ state: 'running', stage: 'Reading a page' });
    await w.phoneSays({ type: 'command.send', clientId: 'x1', targetDeviceId: w.pcId(), kind: 'cancel_task', taskId: 'export_ex_1' });
    await flush();
    expect(w.work.stopped).toEqual(['export_ex_1']);
    expect((await w.snap()).commands.find((c) => c.clientId === 'x1')).toMatchObject({ status: 'done', result: 'Stopping it.' });
    // A chat that makes a site is a build.
    w.link.agentEvent({ type: 'turn_started', conversationId: 'conv-site', messageId: 't1', correlationId: 'c' });
    w.link.agentEvent({ type: 'tool_activity', conversationId: 'conv-site', messageId: 't1', activity: { callId: '1', capabilityId: 'build.write', summary: 'Wrote the menu page', outcome: 'executed' } as never });
    await new Promise((r) => setTimeout(r, 1100));
    await flush();
    expect((await w.snap()).tasks.find((t) => t.taskId === 't1')).toMatchObject({ kind: 'build', latest: 'Wrote the menu page' });

    // Keo is closed and started again: what still goes on is kept, the rest is over.
    await w.core.message(w.pcId(), JSON.stringify({ type: 'task.update', task: { ...base, taskId: 'export_old' } }));
    w.link.stop();
    await flush();
    const again = new World();
    again.data = w.data;
    again.secret = w.secret;
    again.work.tasks = [job];
    await again.link.enable();
    await flush();
    tasks = (await w.snap()).tasks;
    expect(tasks.find((t) => t.taskId === 'job_1')).toMatchObject({ state: 'running' });
    expect(tasks.find((t) => t.taskId === 'export_old')).toMatchObject({ state: 'cancelled', latest: 'Keo was closed or restarted while this ran.' });
  });

  it('sends a picture of the helper’s page with the approval; the cloud drops it once decided, and a bad one never blocks', async () => {
    const pic = `data:image/jpeg;base64,${Buffer.from('a filled-in form').toString('base64')}`;
    const w = new World();
    w.picture = async (t) => (t.id === 'task-email' ? pic : null);
    await w.link.enable();
    await flush();
    await w.addPhone();
    await w.link.setPin('4321');
    w.tasks = [emailTask()];
    w.link.tasksChanged();
    await flush();
    expect((await w.snap()).approvals[0]).toMatchObject({ approvalId: 'step-email', status: 'pending', picture: pic });
    await w.phoneSays({ type: 'approval.decide', approvalId: 'step-email', inputHash: 'hash-1', decision: 'deny', pin: '' });
    await flush();
    const after = (await w.snap()).approvals[0]!;
    expect(after.status).toBe('denied');
    expect(after.picture ?? null).toBeNull();

    // Not a small JPEG: the approval still reaches the phone, without the picture.
    const w2 = new World();
    w2.picture = async () => 'data:text/html;base64,PHNjcmlwdD4=';
    await w2.link.enable();
    await flush();
    await w2.addPhone();
    w2.tasks = [emailTask()];
    w2.link.tasksChanged();
    await flush();
    const a2 = (await w2.snap()).approvals[0]!;
    expect(a2.status).toBe('pending');
    expect(a2.picture ?? null).toBeNull();
  });

  it('puts an approval on the phone and applies the phone’s decision only through the task engine’s own check', async () => {
    const w = new World();
    await w.link.enable();
    await flush();
    await w.addPhone();
    await w.link.setPin('4321');
    w.tasks = [emailTask()];
    w.link.tasksChanged();
    await flush();
    const a = (await w.snap()).approvals[0]!;
    expect(a).toMatchObject({ approvalId: 'step-email', action: 'Send an email to ada@example.test', status: 'pending', reason: 'Sending always asks.' });
    expect(a.details).toContain('body: Here is the final cut.');

    expect((await w.phoneSays({ type: 'approval.decide', approvalId: 'step-email', inputHash: 'hash-1', decision: 'approve', pin: '0000' }))[0]).toMatchObject({ code: 'wrong_pin' });
    expect(w.approved).toEqual([]);
    await w.phoneSays({ type: 'approval.decide', approvalId: 'step-email', inputHash: 'hash-1', decision: 'approve', pin: '4321' });
    await flush();
    expect(w.approved).toEqual([{ stepId: 'step-email', inputHash: 'hash-1' }]);
    expect((await w.snap()).approvals[0]).toMatchObject({ status: 'approved', outcome: 'Approved on your phone. Keo is doing it now.' });
    // The step leaving "awaiting" after a phone decision is not reported as "decided on the PC".
    w.tasks = [emailTask(step({ state: 'running' }))];
    w.link.tasksChanged();
    await flush();
    expect((await w.snap()).approvals[0]!.status).toBe('approved');
  });

  it('withdraws the phone’s card when the user decides on the PC, and the engine refuses an action that changed', async () => {
    const w = new World();
    await w.link.enable();
    await flush();
    await w.addPhone();
    await w.link.setPin('4321');
    w.tasks = [emailTask()];
    w.link.tasksChanged();
    await flush();
    // Approved on the PC itself: the phone's card closes.
    w.tasks = [emailTask(step({ state: 'ready' }))];
    w.link.tasksChanged();
    await flush();
    expect((await w.snap()).approvals[0]).toMatchObject({ status: 'withdrawn', outcome: 'Decided on the PC.' });

    // A new action on another step; the PC changes it after the phone looked (the relay already has the old hash).
    w.tasks = [emailTask(step({ id: 'step-2', inputHash: 'old' }))];
    w.link.tasksChanged();
    await flush();
    w.tasks = [emailTask(step({ id: 'step-2', inputHash: 'old' }))];
    w.tasks[0]!.steps[0]!.inputHash = 'new';
    await w.phoneSays({ type: 'approval.decide', approvalId: 'step-2', inputHash: 'old', decision: 'approve', pin: '4321' });
    await flush();
    expect(w.approved).toEqual([]);
    expect((await w.snap()).approvals.find((x) => x.approvalId === 'step-2')).toMatchObject({ status: 'approved', outcome: expect.stringMatching(/no longer matches/) });
  });

  it('stops all work and says what stopped and what could not', async () => {
    const w = new World();
    await w.link.enable();
    await flush();
    await w.addPhone();
    w.active = ['conv-site'];
    w.tasks = [{ ...emailTask(step({ state: 'running' })), state: 'running' }];
    await w.phoneSays({ type: 'command.send', clientId: 'stop-1', targetDeviceId: w.pcId(), kind: 'stop_all' });
    await flush();
    expect(w.cancelled).toEqual(['conv-site']);
    expect(w.tasks[0]!.state).toBe('cancelled');
    expect((await w.snap()).commands[0]).toMatchObject({ status: 'done', result: 'Stopped: Bakery website; Send the final cut to Ada.' });

    await w.phoneSays({ type: 'command.send', clientId: 'stop-2', targetDeviceId: w.pcId(), kind: 'stop_all' });
    await flush();
    expect((await w.snap()).commands[0]!.result).toBe('Nothing was running on your PC.');
  });

  it('never runs an instruction twice, even when the relay delivers it again after a reconnect', async () => {
    const w = new World();
    await w.link.enable();
    await flush();
    await w.addPhone();
    // The PC drops before it can report back; the relay re-delivers on reconnect.
    w.link.disable();
    await flush();
    await w.phoneSays({ type: 'command.send', clientId: 'ask-x', targetDeviceId: w.pcId(), kind: 'ask', text: 'Run the tests' });
    expect((await w.snap()).commands[0]!.status).toBe('queued');
    await w.link.enable();
    await flush();
    expect(w.sent).toHaveLength(1);
    const handled = JSON.parse(fs.readFileSync(path.join(w.dir, 'handled.json'), 'utf8')) as string[];
    expect(handled).toHaveLength(1);
    // A fresh RemoteLink (Keo restarted) still remembers it.
    w.data.set(`cmd:${handled[0]}`, { ...(w.data.get(`cmd:${handled[0]}`) as object), status: 'delivered' });
    w.link.disable();
    await w.link.enable();
    await flush();
    expect(w.sent).toHaveLength(1);
  });

  it('forgets this PC when it is removed from the account, and turns Keo Remote off', async () => {
    const w = new World();
    await w.link.enable();
    await flush();
    w.enabledSetting = true;
    await w.core.revoke(w.pcId());
    await flush();
    expect(w.secret).toBeNull();
    expect(w.enabledSetting).toBe(false);
    expect(w.link.status()).toMatchObject({ enabled: false, connected: false, error: expect.stringMatching(/removed from Keo Remote/) });
  });
});
