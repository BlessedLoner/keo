import { describe, expect, it } from 'vitest';
import { CallEar, LINE_LOST, MIC_LOST } from '../src/main/voice/callEar';
import type { BrainAction, BrainScene } from '../src/main/voice/liveBrain';
import { LiveMode, pickOf, type HandResult, type LiveRunResult } from '../src/main/voice/liveMode';
import { LiveReflexes } from '../src/main/voice/liveReflexes';
import { LiveSpeech, type LiveHandlers, type LiveSocket } from '../src/main/voice/liveSpeech';
import { SteadySpeech, type SteadyHandlers } from '../src/main/voice/steadySpeech';
import { parseLive } from '../src/shared/liveCommands';
import { answerOf, bareAnswer, isGoodbye } from '../src/shared/spokenAnswer';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = { info: () => undefined, warn: () => undefined };

describe('What a spoken answer means', () => {
  it('only a whole, clear yes is a yes', () => {
    for (const s of ['Yes.', 'yes please', 'Sure', 'okay', 'OK, go ahead', 'yes, do it', 'Yeah, send it.', 'go ahead keo', 'yes send it to Ada', 'That’s right', 'no problem']) expect([s, answerOf(s)]).toEqual([s, 'yes']);
    for (const s of ["I'm not sure", 'Is that correct?', 'okay what does that do', 'are you sure', 'yes but change the title first', 'yes?', 'what', 'the one I approved yesterday', 'let me think', '']) expect([s, answerOf(s)]).toEqual([s, null]);
    for (const s of ['No.', 'no thanks', "don't do it", 'No, don’t send that', 'cancel', 'not now', 'wait', "don't"]) expect([s, answerOf(s)]).toEqual([s, 'no']);
    expect(bareAnswer('yes send it to Ada')).toBeNull();
  });

  it('only a goodbye ends a call', () => {
    for (const s of ['Stop.', "that's all", 'Okay, that’s all for now, thank you.', 'bye bye', 'Goodbye Keo, talk to you later', 'thank you Keo', 'never mind', 'hang up', 'end the call', 'good night']) expect([s, isGoodbye(s)]).toEqual([s, true]);
    for (const s of ['Stop the music', "Cancel my 3 o'clock meeting", "I'm done with the report, send it to Ada", 'stop reminding me about that', 'never mind the weather, what about traffic', 'good night message for my mum', 'thank you, what about Friday', 'okay', '']) expect([s, isGoodbye(s)]).toEqual([s, false]);
  });
});

describe('Quick commands: apps, and Live’s own words', () => {
  it('a game’s "start the race" is not an app', () => {
    for (const s of ['start the race', 'run faster', 'run forward', 'start over', 'start the engine', 'run to the door']) expect([s, parseLive(s)]).toEqual([s, null]);
    expect(parseLive('start Chrome')).toEqual({ kind: 'open', app: 'Chrome' });
    expect(parseLive('open the Store')).toEqual({ kind: 'open', app: 'Store' });
  });
  it('"stop the car" stops; "stop the music" is a request', () => {
    for (const s of ['stop', 'Stop it!', 'stop the car', 'stop stop stop', 'freeze']) expect(parseLive(s)).toEqual({ kind: 'control', what: 'stop' });
    expect(parseLive('stop the music')).toBeNull();
    expect(parseLive('wait a second')).toEqual({ kind: 'control', what: 'pause' });
    expect(parseLive('hold on')).toEqual({ kind: 'control', what: 'pause' });
  });
});

/** A speech service whose line can be cut. */
function lines(o: { fail?: () => boolean } = {}) {
  const open: Array<LiveHandlers & { sent: number }> = [];
  return {
    open,
    speech: {
      start: async (h: LiveHandlers) => {
        if (o.fail?.()) throw new Error('Keo could not reach Keo Cloud for live listening.');
        const line = Object.assign({ sent: 0 }, h);
        open.push(line);
        return { provider: 'deepgram', send: () => void line.sent++, stop: async () => (h.onClosed?.(0), 0) };
      },
    },
  };
}

describe('A dropped line is opened again', () => {
  it('by itself, with what was said meanwhile', async () => {
    let down = false;
    const l = lines({ fail: () => down });
    const seen: string[] = [];
    const s = await new SteadySpeech(l.speech, { delaysMs: [0, 20, 20], shortMs: 0 }).start({ onReconnecting: (on) => seen.push(on ? 'down' : 'back'), onLost: () => seen.push('lost'), onFinal: (t) => seen.push(t) });
    down = true;
    l.open[0]!.onClosed?.(0);
    s.send(new Uint8Array(3200));
    s.send(new Uint8Array(3200));
    await wait(5);
    down = false;
    await wait(40);
    expect(seen).toEqual(['down', 'back']);
    expect(l.open).toHaveLength(2);
    expect(l.open[1]!.sent).toBe(2);
    l.open[1]!.onFinal?.('hello');
    expect(seen.at(-1)).toBe('hello');
  });

  it('the 15-minute end of one line does not end Live', async () => {
    const l = lines();
    let error = '';
    await new SteadySpeech(l.speech, { delaysMs: [0], shortMs: 0 }).start({ onError: (m) => (error = m) });
    l.open[0]!.onError?.('Live listening stops after 15 minutes; start it again to carry on.');
    l.open[0]!.onClosed?.(900);
    await wait(10);
    expect(l.open).toHaveLength(2);
    expect(error).toBe('');
  });

  it('says so when it cannot come back, and never loops on a line that closes at once', async () => {
    const l = lines();
    let lost = 0;
    await new SteadySpeech(l.speech, { delaysMs: [0, 1, 1] }).start({ onLost: () => lost++ });
    for (let i = 0; i < 8; i++) {
      l.open.at(-1)!.onClosed?.(0);
      await wait(8);
    }
    expect(lost).toBe(1);
    expect(l.open.length).toBeLessThanOrEqual(3);
  });

  it('stopped by the user: not opened again', async () => {
    const l = lines();
    const s = await new SteadySpeech(l.speech, { delaysMs: [0], shortMs: 0 }).start({});
    await s.stop();
    await wait(10);
    expect(l.open).toHaveLength(1);
  });

  it('the socket itself tells when it goes, or when sound no longer leaves the PC', async () => {
    const made: FakeSocket[] = [];
    class FakeSocket implements LiveSocket {
      readyState = 1;
      bufferedAmount = 0;
      onopen: LiveSocket['onopen'] = null;
      onmessage: LiveSocket['onmessage'] = null;
      onclose: LiveSocket['onclose'] = null;
      onerror: LiveSocket['onerror'] = null;
      constructor() {
        made.push(this);
        setTimeout(() => (this.onopen?.({}), this.onmessage?.({ data: '{"type":"ready","provider":"deepgram"}' })), 0);
      }
      send() {}
      close() {}
    }
    const sp = new LiveSpeech({ gatewayUrl: 'https://x.test/v1', token: async () => 't', WebSocket: FakeSocket });
    let closed = 0;
    await sp.start({ onClosed: () => closed++ });
    made[0]!.onclose?.({ code: 1006 });
    expect(closed).toBe(1);
    const s = await sp.start({ onClosed: () => closed++ });
    made[1]!.bufferedAmount = 500_000;
    s.send(new Uint8Array(3200));
    made[1]!.onclose?.({ code: 1006 });
    expect(closed).toBe(2);
  });
});

describe('A call that can no longer hear', () => {
  function ear(speech: { start(o: SteadyHandlers): Promise<{ provider: string; send(): void; stop(): Promise<number> }> }, micMs?: number) {
    return new CallEar({ speech: speech as never, busy: () => null, saying: () => null, interrupt: () => undefined, hearing: () => undefined, log, graceMs: 5, ...(micMs ? { micMs } : {}) });
  }
  it('a line lost for good ends the wait with the reason; words before a short drop still count', async () => {
    let h: SteadyHandlers = {};
    const e = ear({ start: async (o) => ((h = o), { provider: 'x', send: () => undefined, stop: async () => 0 }) });
    await e.start();
    const first = e.listen();
    h.onPartial?.('what about friday');
    h.onReconnecting?.(true);
    expect((await first).text).toBe('what about friday');
    const next = e.listen();
    h.onLost?.('offline');
    expect(await next).toEqual({ text: null, reason: LINE_LOST });
    expect((await e.listen()).reason).toBe(LINE_LOST);
  });
  it('no sound from the microphone ends the wait too; a muted call is not "no sound"', async () => {
    const speech = { start: async () => ({ provider: 'x', send: () => undefined, stop: async () => 0 }) };
    const e = ear(speech, 40);
    await e.start();
    expect(await e.listen()).toEqual({ text: null, reason: MIC_LOST });
    const m = ear(speech, 60);
    await m.start();
    m.setMuted(true);
    const t = setInterval(() => m.audio(new Uint8Array(3200)), 10);
    const r = await Promise.race([m.listen(), wait(200).then(() => 'still on')]);
    clearInterval(t);
    await m.stop();
    expect(r).toBe('still on');
  });
});

function rig(o: { brain?: (s: BrainScene, on: (a: BrainAction) => void, signal: AbortSignal) => Promise<void>; noBrain?: boolean; act?: (a: BrainAction) => Promise<HandResult>; run?: (id: string, input: Record<string, unknown>) => Promise<LiveRunResult> | LiveRunResult; micMs?: number; hints?: string[]; graceMs?: number } = {}) {
  let h: SteadyHandlers = {};
  const acted: BrainAction[] = [];
  const scenes: BrainScene[] = [];
  const said: string[] = [];
  const ran: Array<{ id: string; input: Record<string, unknown>; approved: boolean }> = [];
  const held = new Set<string>();
  const reflexes = new LiveReflexes(null);
  const live = new LiveMode({
    speech: { start: async (x) => ((h = x), { provider: 'deepgram', send: () => undefined, stop: async () => 0 }) },
    hints: async () => o.hints ?? [],
    run: async (id, input, x) => (ran.push({ id, input: input as Record<string, unknown>, approved: x.approved }), o.run ? o.run(id, input as Record<string, unknown>) : { ok: true, result: {}, error: null }),
    ask: async () => 'Done.',
    say: (t) => said.push(t),
    hush: () => undefined,
    changed: () => undefined,
    log,
    graceMs: o.graceMs ?? 0,
    settleMs: 0,
    ...(o.micMs ? { micMs: o.micMs } : {}),
    ...(o.noBrain
      ? {}
      : {
          brain: async (s: BrainScene, on: (a: BrainAction) => void, signal: AbortSignal) => {
            scenes.push(structuredClone(s));
            await (o.brain ?? (async () => undefined))(s, on, signal);
          },
        }),
    hands: {
      front: async () => ({ process: 'racer', title: 'Night Race' }),
      act: async (a) => {
        acted.push(a);
        if (a.do === 'down') held.add(a.key);
        return o.act ? o.act(a) : { ok: true };
      },
      releaseAll: () => held.clear(),
      holding: () => [...held],
    },
    reflexes,
  });
  const talk = async (text: string) => {
    h.onFinal?.(text);
    h.onEnd?.();
    await wait(25);
  };
  const on = async () => {
    await live.start();
    await wait(10);
  };
  return { live, acted, scenes, said, ran, reflexes, talk, on, held, h: () => h };
}

describe('Live: "stop" stops everything', () => {
  it('steps still waiting are not done with the next instruction', async () => {
    let free: () => void = () => undefined;
    const t = rig({ run: (_id, i) => (i.target === 'One' ? new Promise((r) => (free = () => r({ ok: true, result: {}, error: null }))) : { ok: true, result: {}, error: null }) });
    await t.on();
    await t.talk('click One, then click Two, then click Three');
    await t.talk('stop');
    free();
    await wait(10);
    await t.talk('click Four');
    expect(t.ran.map((r) => r.input.target)).toEqual(['One', 'Four']);
  });

  it('a learned chain of moves ends where it is', async () => {
    const t = rig();
    t.reflexes.learn('racer', 'drift', [{ do: 'key', key: 'a' }, { do: 'wait', ms: 40 }, { do: 'down', key: 'd' }]);
    await t.on();
    t.h().onPartial?.('drift');
    await wait(5);
    t.h().onFinal?.('drift');
    await t.talk('stop');
    await wait(60);
    expect(t.acted).toEqual([{ do: 'key', key: 'a' }]);
    expect(t.held.size).toBe(0);
  });

  it('held keys are let go as soon as "stop" is heard, before the sentence ends', async () => {
    const t = rig({ brain: async (_s, on) => on({ do: 'down', key: 'w' }) });
    await t.on();
    await t.talk('keep driving');
    expect(t.held.has('w')).toBe(true);
    t.h().onPartial?.('stop');
    expect(t.held.size).toBe(0);
  });

  it('"wait" then "carry on" picks the work up again, knowing what was done', async () => {
    const t = rig({
      brain: async (s, on, signal) => {
        if (s.done.length) return on({ do: 'type', text: 'Two' });
        on({ do: 'type', text: 'One' });
        await new Promise<void>((r) => signal.addEventListener('abort', () => r()));
      },
    });
    await t.on();
    await t.talk('write a letter to the bank');
    await t.talk('wait');
    expect(t.live.view().state).toBe('paused');
    await t.talk('carry on');
    expect(t.acted.map((a) => (a as { text: string }).text)).toEqual(['One', 'Two']);
    expect(t.scenes[1]!.done).toEqual(['typed “One”']);
  });

  it('"no" while Keo works stops it', async () => {
    let stopped = false;
    const t = rig({ brain: async (_s, _on, signal) => new Promise<void>((r) => signal.addEventListener('abort', () => ((stopped = true), r()))) });
    await t.on();
    await t.talk('tidy up this page');
    await t.talk('no');
    expect(stopped).toBe(true);
    expect(t.live.view().state).toBe('listening');
  });
});

describe('Live: nothing is done twice or lost', () => {
  it('the step the user talked over is known to be done', async () => {
    const t = rig({
      act: async () => (await wait(60), { ok: true }),
      brain: async (s, on, signal) => {
        if (s.said.includes('formal')) return;
        on({ do: 'type', text: 'Hi there,' });
        await new Promise<void>((r) => signal.addEventListener('abort', () => r()));
      },
    });
    await t.on();
    await t.talk('write a letter to the bank');
    await t.talk('make it formal');
    await wait(80);
    expect(t.scenes[1]!.done).toEqual(['typed “Hi there,”']);
  });

  it('"turn right then open the map": turned once, and the map is asked for whole', async () => {
    const t = rig();
    t.reflexes.learn('racer', 'turn right', [{ do: 'key', key: 'd', hold_ms: 1 }]);
    await t.on();
    t.h().onPartial?.('turn right');
    t.h().onPartial?.('turn right then find');
    await t.talk('Turn right, then find the map of the city');
    expect(t.acted).toHaveLength(1);
    expect(t.scenes.at(-1)).toMatchObject({ said: 'find the map of the city', done: ['did “turn right”'] });
  });

  it('"don’t turn right" does not turn right', async () => {
    const t = rig();
    t.reflexes.learn('racer', 'turn right', [{ do: 'key', key: 'd', hold_ms: 1 }]);
    await t.on();
    t.h().onPartial?.("don't turn right");
    await t.talk("Don't turn right");
    expect(t.acted).toHaveLength(0);
    expect(t.scenes.at(-1)!.said).toBe("Don't turn right");
  });

  it('"start the race" and "open the map" go to the brain, never the Start menu', async () => {
    const t = rig({ run: (id) => (id === 'apps.open' ? { ok: false, result: null, error: 'none', code: 'not_found' } : { ok: true, result: {}, error: null }) });
    await t.on();
    await t.talk('start the race');
    await t.talk('open the map');
    await wait(60);
    expect(t.scenes.map((s) => s.said)).toEqual(['start the race', 'open the map']);
    expect(t.ran.map((r) => r.id)).toEqual(['apps.open']);
  });
});

describe('Live: understands a natural answer and what was just said', () => {
  const sends = (_id: string, i: Record<string, unknown>): LiveRunResult => (i.effect ? { ok: true, result: {}, error: null } : { ok: false, result: null, error: 'sends', code: 'needs_approval' });
  it('"sure" and "yes, do it" are a yes; "I’m not sure" does nothing', async () => {
    for (const [words, done] of [['Sure.', 1], ['yes, do it', 1], ['okay', 1], ["I'm not sure", 0]] as const) {
      const t = rig({ run: sends });
      await t.on();
      await t.talk('click Send');
      await t.talk(words);
      expect([words, t.ran.filter((r) => r.approved).length]).toEqual([words, done]);
      t.live.stop();
    }
  });

  it('"which one?" takes "the second one"', async () => {
    expect(pickOf('the second one', { target: 'the Save button', choices: [] })).toBe('the second Save button');
    expect(pickOf('Um, the blue one.', { target: 'the Save button', choices: [] })).toBe('the blue Save button');
    expect(pickOf('the one at the top', { target: 'Save', choices: [] })).toBe('the Save at the top');
    expect(pickOf('the other one', { target: 'Save', choices: [] })).toBeNull();
    expect(pickOf('scroll down', { target: 'Save', choices: [] })).toBeNull();
    let n = 0;
    const t = rig({ run: () => ({ ok: true, result: n++ ? {} : { choices: ['button “Save”, top', 'button “Save”, bottom'] }, error: null }) });
    await t.on();
    await t.talk('click Save');
    expect(t.said.at(-1)).toMatch(/Which one/);
    await t.talk('the second one');
    expect(t.ran.at(-1)!.input).toEqual({ do: 'click', target: 'the second Save' });
  });

  it('the brain is told what was just said and done ("the other one")', async () => {
    const t = rig();
    await t.on();
    await t.talk('click the red car');
    await t.talk('no the other one');
    expect(t.scenes.at(-1)!.recent!.join()).toContain('click the red car');
  });

  it('a complete command starts sooner than one that may go on', async () => {
    const t = rig({ graceMs: 600, hints: ['Spotify'] });
    await t.on();
    for (const [s, soon] of [['open Spotify', true], ['click Save', true], ['click the', false], ['open Microsoft', false]] as const) {
      t.ran.length = 0;
      t.h().onFinal?.(s);
      t.h().onEnd?.();
      await wait(280);
      expect([s, t.ran.length > 0]).toEqual([s, soon]);
      await wait(400);
    }
  });
});

describe('Live: never "Listening" while it cannot hear', () => {
  it('a silent microphone turns it off and says why', async () => {
    const t = rig({ micMs: 40 });
    await t.on();
    await wait(120);
    expect(t.live.view()).toMatchObject({ active: false, error: expect.stringContaining('microphone') });
    expect(t.said.at(-1)).toMatch(/microphone/);
  });
  it('a dropped line shows, then carries on; a lost one is said', async () => {
    const t = rig();
    await t.on();
    t.h().onReconnecting?.(true);
    expect(t.live.view()).toMatchObject({ active: true, last: expect.stringMatching(/Reconnecting/) });
    t.h().onReconnecting?.(false);
    await t.talk('press space');
    expect(t.acted).toHaveLength(1);
    t.h().onLost?.('offline');
    expect(t.live.isActive()).toBe(false);
    expect(t.said.at(-1)).toMatch(/lost the connection/);
  });
  it('a late close from the line before does not end the new one', async () => {
    const t = rig();
    await t.on();
    const old = t.h();
    t.live.stop();
    await t.on();
    old.onClosed?.(0);
    expect(t.live.isActive()).toBe(true);
    t.live.stop();
  });
});
