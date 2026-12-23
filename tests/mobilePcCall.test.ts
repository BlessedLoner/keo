import { describe, expect, it } from 'vitest';
import { CallTurns } from '../mobile/src/lib/call';
import { ChatEngine } from '../mobile/src/lib/chatEngine';
import { PcOnCall, SAYS_NO, SAYS_YES, STOP_WORK } from '../mobile/src/lib/pcCall';
import { EMPTY_SNAPSHOT } from '../mobile/src/lib/remoteState';
import { phoneSteps, whileBusy } from '../src/main/voice/phoneSteps';
import { straightToPc } from '../src/shared/liveCommands';
import type { RemoteSnapshot } from '../src/shared/remoteProtocol';

/** A call with a fake PC and a fake clock: nothing is sent, said or done for real. */
function call(o: { online?: boolean } = {}) {
  const w = { now: Date.parse('2026-12-23T10:00:00Z'), n: 0, sent: [] as string[], cancelled: [] as string[], news: 0, snap: structuredClone(EMPTY_SNAPSHOT) as RemoteSnapshot };
  w.snap.devices = [{ id: 'pc', kind: 'desktop', name: 'Home PC', platform: 'win32', appVersion: '1.31.0', createdAt: '', lastSeenAt: '', online: o.online !== false, revokedAt: null, activity: null, busy: false, push: false }];
  const pc = new PcOnCall({
    snapshot: () => w.snap,
    say: async (_pc, text) => {
      w.sent.push(text);
      const clientId = `c${++w.n}`;
      w.snap.commands = [{ commandId: clientId, clientId, fromDeviceId: 'p', targetDeviceId: 'pc', kind: 'ask', text, conversationId: 'call-1', projectId: null, taskId: null, createdAt: '', expiresAt: '', status: w.snap.devices[0]!.online ? 'accepted' : 'queued', result: null, updatedAt: '' }, ...w.snap.commands];
      return clientId;
    },
    cancelTask: async (_pc, id) => void w.cancelled.push(id),
    conversationId: 'call-1',
    onNews: () => void w.news++,
    now: () => w.now,
  });
  const finish = (id: string, status: 'done' | 'failed' | 'rejected', result: string) => {
    w.snap.commands = w.snap.commands.map((c) => (c.clientId === id ? { ...c, status, result } : c));
    pc.view();
  };
  const doing = (latest: string, title = 'x', conversationId = 'call-1') => (w.snap.tasks = [{ taskId: 't1', deviceId: 'pc', kind: 'chat', title, state: 'running', stage: null, latest, progress: null, conversationId, projectId: null, startedAt: '', updatedAt: '', outputs: [], error: null }]);
  const after = (s: number) => ((w.now += s * 1000), pc.view());
  return { w, pc, finish, doing, after };
}
const approval = (w: { now: number }, id = 'a1', ago = 0) => ({ approvalId: id, deviceId: 'pc', taskId: 't', stepId: id, inputHash: 'h', action: 'Send an email to Ada', target: null, details: '', consequences: [], reason: null, createdAt: new Date(w.now - ago).toISOString(), expiresAt: new Date(w.now + 600_000).toISOString(), status: 'pending' as const, decidedAt: null, decidedBy: null, outcome: null });

describe('On a call: which words go straight to the PC', () => {
  it('plain steps for the PC do; talk, questions and bigger work go to Keo’s AI', () => {
    expect(straightToPc('Open Chrome on my PC.', false)).toBe('Open Chrome.');
    expect(straightToPc('Hey Keo, can you open Spotify', false)).toBe('open Spotify');
    expect(straightToPc('open Chrome and search for running shoes', false)).toBe('open Chrome and search for running shoes');
    for (const t of ['scroll down', 'go back', 'click the first video', 'search for running shoes']) {
      expect(straightToPc(t, true)).toBe(t);
      expect(straightToPc(t, false)).toBeNull();
    }
    for (const t of ['search for cheap flights', 'What is on my PC?', 'open an account for me at the bank', 'write a cover letter for the designer job on my PC', 'pick one for me', 'stop', 'yes', 'how do I open Chrome', 'open Chrome and email Ada the report']) expect(straightToPc(t, false), t).toBeNull();
    expect(straightToPc('pick the best one', true)).toBeNull();
    expect(straightToPc('write me an email to Ada', true)).toBeNull();
  });

  it('knows yes, no and stop', () => {
    for (const t of ['No.', "don't send it", 'no, cancel it', 'Cancel']) expect(SAYS_NO.test(t), t).toBe(true);
    for (const t of ['Yes', 'send it', 'yes, go ahead']) expect(SAYS_YES.test(t), t).toBe(true);
    for (const t of ['no idea what you mean', 'yes but change the title first', 'send it to Ben instead']) expect(SAYS_NO.test(t) || SAYS_YES.test(t), t).toBe(false);
    for (const t of ['Stop.', 'cancel that', 'stop what you are doing on my PC']) expect(STOP_WORK.test(t), t).toBe(true);
    for (const t of ['stop the music', 'cancel my flight']) expect(STOP_WORK.test(t), t).toBe(false);
  });
});

describe('On a call: work on the PC', () => {
  it('a quick answer is said at once; longer work reports by itself, once', async () => {
    const { w, pc, finish } = call();
    const quick = pc.ask('open Chrome', 1000);
    await Promise.resolve();
    finish('c1', 'done', 'Opened Chrome.');
    expect(await quick).toEqual({ state: 'done', text: 'Opened Chrome.' });
    expect(pc.hasNews()).toBe(false);

    expect(await pc.ask('make a poster', 5)).toMatchObject({ state: 'working', text: expect.stringContaining('On it') });
    expect(pc.working()).toBe(true);
    expect(pc.context()).toContain('“make a poster”: still working');
    finish('c2', 'done', '**The poster is ready.** See https://x.test/p');
    pc.view();
    expect(w.news).toBe(1);
    expect(pc.takeNews()).toEqual({ kind: 'result', text: 'The poster is ready. See the link in the chat' });
    expect(pc.takeNews()).toBeNull();
    expect(pc.context()).toContain('done — The poster is ready');
  });

  it('says where it is now and then, only what the PC reported, and less and less', async () => {
    const { w, pc, doing, after, finish } = call();
    await pc.ask('make a poster', 1);
    after(10);
    expect(pc.hasNews()).toBe(false);
    doing('Opened the design page');
    after(6);
    expect(pc.takeNews()).toEqual({ kind: 'progress', text: 'Opened the design page' });
    expect(pc.status()).toBe('Home PC: Opened the design page');
    // An export the PC counts is said with its real percentage.
    w.snap.tasks = [...w.snap.tasks, { ...w.snap.tasks[0]!, taskId: 'e', kind: 'studio', title: 'Exporting “Ad”', progress: 0.42 }];
    expect(pc.status()).toBe('Home PC: Exporting “Ad”: 42 percent done');
    w.snap.tasks = w.snap.tasks.slice(0, 1);
    after(20);
    expect(pc.hasNews()).toBe(false);
    after(25);
    expect(pc.takeNews()?.text).toBe('Still working on it.');
    let said = 0;
    for (let i = 0; i < 3600; i++) {
      after(1);
      if (pc.takeNews()) said++;
    }
    expect(said).toBe(4);
    // Old "where it is" is dropped when the result comes.
    const again = call();
    await again.pc.ask('a', 1);
    again.after(16);
    again.finish('c1', 'failed', 'The page did not open.');
    expect(again.pc.takeNews()).toEqual({ kind: 'result', text: 'The page did not open.' });
    finish('c1', 'rejected', 'Stopped.');
    expect(pc.hasNews()).toBe(false);
  });

  it('talked over while waiting: the work goes on and its result is told later', async () => {
    const { pc, finish } = call();
    const ctl = new AbortController();
    const a = pc.ask('make a poster', 60_000, ctl.signal);
    await Promise.resolve();
    ctl.abort();
    expect((await a).state).toBe('working');
    finish('c1', 'done', 'Ready.');
    expect(pc.takeNews()?.text).toBe('Ready.');
  });

  it('an offline PC, one that drops, and none at all are said plainly', async () => {
    const off = call({ online: false });
    expect(await off.pc.ask('open Chrome', 1000)).toEqual({ state: 'queued', text: 'Home PC is offline. It will do it when it comes back, within a day.' });
    const drops = call();
    await drops.pc.ask('make a poster', 1);
    drops.w.snap.devices[0]!.online = false;
    drops.after(1);
    drops.after(1);
    expect(drops.pc.takeNews()).toMatchObject({ kind: 'offline' });
    const none = call();
    none.w.snap.devices = [];
    expect((await none.pc.ask('open Chrome', 1)).state).toBe('failed');
    expect(none.w.sent).toEqual([]);
  });

  it('asks for the user’s OK once, after a moment; ones from before the call and ones settled at once stay quiet', () => {
    const { w, pc, after } = call();
    w.snap.pinSet = true;
    w.snap.approvals = [approval(w, 'old', 60_000), approval(w)];
    pc.view();
    expect(pc.waitingApproval()).toBeNull();
    after(2);
    after(2);
    expect(w.news).toBe(1);
    expect(pc.takeNews()).toEqual({ kind: 'approval', text: 'I need your OK: Send an email to Ada. Check it on your screen and enter your PIN, or say no.' });
    expect(pc.waitingApproval()?.approvalId).toBe('a1');
    w.snap.approvals = [];
    after(1);
    expect(pc.waitingApproval()).toBeNull();
    w.snap.approvals = [approval(w, 'a2')];
    pc.view();
    w.snap.approvals = [];
    after(2);
    expect(pc.hasNews()).toBe(false);
  });

  it('stops only what this call started', async () => {
    const { w, pc, doing } = call();
    expect(await pc.stopWork()).toBe(false);
    await pc.ask('make a poster', 1);
    doing('…', 'Someone else’s work', 'other');
    expect(await pc.stopWork()).toBe(false);
    doing('…', 'make a poster', 'own-chat');
    expect(await pc.stopWork()).toBe(true);
    expect(w.cancelled).toEqual(['t1']);
  });
});

describe('On a call: turns', () => {
  it('news waits while the user is talking, and words after a request to the PC are not joined to it', async () => {
    let busy: 'thinking' | null = null;
    let acted = false;
    const t = new CallTurns({ busy: () => busy, saying: () => null, interrupt: () => (busy = null), hearing: () => undefined, acted: () => acted, graceMs: 5 });
    const first = t.listen();
    t.partialHeard('open');
    t.nudge();
    t.finalHeard('open the report');
    t.paused();
    expect((await first).text).toBe('open the report');
    busy = 'thinking';
    acted = true;
    t.finalHeard('and what is the weather');
    t.paused();
    expect((await t.listen()).text).toBe('and what is the weather');
    const quiet = t.listen();
    t.nudge();
    expect(await quiet).toEqual({ text: null, reason: 'news' });
  });

  it('the PC’s answer is the reply: one AI call, not two', async () => {
    let models = 0;
    let system = '';
    const e = new ChatEngine({
      gatewayUrl: 'https://cloud.test/v1',
      token: async () => 't',
      model: () => 'keo-fast',
      pcContext: () => '- Home PC: online, idle',
      askPc: async () => 'not used on a call',
      stream: async (_u, init, onText) => {
        models++;
        system = (JSON.parse(init.body) as { messages: Array<{ content: string }> }).messages[0]!.content;
        onText(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'ask_my_pc', arguments: '{"request":"How is the export?"}' } }] } }] })}\n\n`);
        return { status: 200, body: '' };
      },
    });
    const asked: string[] = [];
    const r = await e.reply([{ id: 'm', conversationId: 'c', role: 'user', content: 'how is my export', status: 'complete', createdAt: '', meta: {} }], () => undefined, new AbortController().signal, {
      voice: true,
      pc: { context: () => 'Already asked of the PC on this call', ask: async (q) => (asked.push(q), { answer: 'Half done.', reply: 'Half done.' }) },
    });
    expect([r.text, models, asked]).toEqual(['Half done.', 1, ['How is the export?']]);
    expect(system).toContain('Already asked of the PC on this call');
  });
});

describe('On the PC: spoken steps from the phone', () => {
  const pc = (fail: string[] = [], result: Record<string, unknown> = {}) => {
    const ran: Array<[string, unknown]> = [];
    const run = async (id: string, input: unknown) => {
      ran.push([id, input]);
      const bad = fail.includes(id);
      return { ok: !bad, result: result[id] ?? null, error: bad ? 'no' : null, code: bad ? 'needs_approval' : null };
    };
    return { ran, run };
  };

  it('does plain steps in order', async () => {
    const p = pc();
    expect(await phoneSteps('open Chrome and search for running shoes', p.run, 0)).toEqual({ done: true, say: 'Done. Searched for running shoes.' });
    expect(p.ran.map((r) => r[0])).toEqual(['apps.open', 'computer.quick', 'computer.keys']);
    expect(await phoneSteps('open Spotify', p.run, 0)).toEqual({ done: true, say: 'Opened Spotify.' });
  });

  it('leaves the rest to the agent: anything bigger untouched, and what did not work (a Send button too) with what was done', async () => {
    const p = pc();
    for (const t of ['book me a flight to Lagos', 'open Chrome and email Ada the report', 'write a cover letter', 'stop']) expect(await phoneSteps(t, p.run, 0), t).toEqual({ done: false, already: [] });
    expect(p.ran).toEqual([]);
    expect(await phoneSteps('open Gmail and click Send', pc(['computer.quick']).run, 0)).toEqual({ done: false, already: ['Opened Gmail.'] });
  });

  it('never types into a document that was already open', async () => {
    const p = pc([], { 'apps.open': { action: 'switched', window: { processName: 'notepad' } } });
    await phoneSteps('open Notepad and type hello', p.run, 0);
    expect(p.ran.map((r) => (r[1] as { combo?: string }).combo ?? r[0])).toEqual(['apps.open', 'ctrl+n', 'computer.quick']);
  });

  it('while Keo is busy: a change, something for afterwards, or something new', () => {
    expect(['No, make it blue', 'actually use the other photo', 'make it shorter'].map(whileBusy)).toEqual(['change', 'change', 'change']);
    expect(["when that's done email it to Ada", 'then open the folder', 'send it to Ada'].map(whileBusy)).toEqual(['after', 'after', 'after']);
    expect(whileBusy('find me a cheap flight to Lagos')).toBe('new');
  });
});
