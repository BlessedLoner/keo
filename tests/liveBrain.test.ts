import { describe, expect, it } from 'vitest';
import { comboKeys, keyName } from '../src/main/desktop/inputLane';
import { brainPrompt, lineReader, parseAction, type BrainAction, type BrainScene } from '../src/main/voice/liveBrain';
import { LiveMode, type HandResult } from '../src/main/voice/liveMode';
import { LiveReflexes, words } from '../src/main/voice/liveReflexes';
import type { LiveHandlers } from '../src/main/voice/liveSpeech';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Live brain: actions streamed one line at a time', () => {
  it('hands on each action the moment its line is complete, before the answer ends', () => {
    const got: BrainAction[] = [];
    const r = lineReader((a) => got.push(a));
    let text = '{"do":"down","key":"w"}\n{"do":"key","ke';
    r.push(text);
    expect(got).toEqual([{ do: 'down', key: 'w' }]);
    text += 'y":"d","hold_ms":400}\n{"do":"type","text":"Dear Ms Lee,\\n"}';
    r.push(text);
    expect(got).toHaveLength(2);
    r.end(text);
    expect(got).toEqual([
      { do: 'down', key: 'w' },
      { do: 'key', key: 'd', hold_ms: 400 },
      { do: 'type', text: 'Dear Ms Lee,\n' },
    ]);
  });

  it('skips what is not an action (talk, code fences, unknown or broken lines)', () => {
    const got: BrainAction[] = [];
    const r = lineReader((a) => got.push(a));
    r.end('Sure!\n```json\n{"do":"fly"}\n{"do":"key"\n{"do":"scroll","dir":"up"}\n```');
    expect(got).toEqual([{ do: 'scroll', dir: 'up', amount: 5 }]);
  });

  it('keeps numbers in range and learns only quick input', () => {
    expect(parseAction({ do: 'key', key: 'w', hold_ms: 999999 })).toEqual({ do: 'key', key: 'w', hold_ms: 60000 });
    expect(parseAction({ do: 'move', dx: 0, dy: 0 })).toBeNull();
    expect(parseAction({ do: 'learn', phrase: 'Shoot', actions: [{ do: 'mouse', button: 'left' }, { do: 'type', text: 'x' }, { do: 'agent', task: 'y' }] })).toEqual({ do: 'learn', phrase: 'shoot', actions: [{ do: 'mouse', button: 'left' }] });
    expect(parseAction({ do: 'learn', phrase: 'x', actions: [{ do: 'learn', phrase: 'y', actions: [] }] })).toBeNull();
  });

  it('tells the model the app, the screen, what is held and what was already done', () => {
    const s: BrainScene = { app: { process: 'racer', title: 'Night Race' }, items: ['Start'], said: 'go faster', done: ['holding w'], holding: ['w'], learned: ['turn right'] };
    const p = brainPrompt(s);
    expect(p).toContain('racer — “Night Race”');
    expect(p).toContain('Held down now: w');
    expect(p).toContain('Done already for these words: holding w');
    expect(p).toContain('Already learned here: turn right');
    expect(p).toContain('“go faster”');
  });
});

describe('Live keys: names people say', () => {
  it('knows keys by their spoken names and combinations', () => {
    expect(keyName('Space bar')).toBe('space');
    expect(keyName('left arrow')).toBe('left');
    expect(keyName('the W key')).toBe('w');
    expect(keyName('Esc')).toBe('escape');
    expect(keyName('hyperdrive')).toBeNull();
    expect(comboKeys('ctrl+shift+s')).toEqual(['ctrl', 'shift', 's']);
    expect(comboKeys('ctrl+banana')).toBeNull();
  });
});

describe('Live reflexes: learned phrases act at once', () => {
  it('matches the newest words, longest phrase first, per app', () => {
    const r = new LiveReflexes(null);
    r.learn('Racer', 'Turn right', [{ do: 'key', key: 'd', hold_ms: 350 }]);
    r.learn('racer', 'hard right', [{ do: 'key', key: 'd', hold_ms: 700 }]);
    r.learn('racer', 'right', [{ do: 'key', key: 'd', hold_ms: 200 }]);
    expect(r.match('racer', words('and now turn right'))?.phrase).toBe('turn right');
    expect(r.match('racer', words('hard right'))?.actions).toEqual([{ do: 'key', key: 'd', hold_ms: 700 }]);
    expect(r.match('racer', words('turn right now'))).toBeNull();
    expect(r.match('notepad', words('turn right'))).toBeNull();
    expect(r.phrases('RACER').sort()).toEqual(['hard right', 'right', 'turn right']);
  });
});

/** Live with a fake brain and fake hands (no real keyboard, mouse or model). */
function rig(o: { brain?: (s: BrainScene, on: (a: BrainAction) => void, signal: AbortSignal) => Promise<void>; front?: { process: string; title: string }; act?: (a: BrainAction) => HandResult } = {}) {
  let h: LiveHandlers = {};
  const acted: BrainAction[] = [];
  const scenes: BrainScene[] = [];
  const said: string[] = [];
  const ran: Array<{ id: string; input: unknown; approved: boolean }> = [];
  let released = 0;
  const held = new Set<string>();
  const reflexes = new LiveReflexes(null);
  const live = new LiveMode({
    speech: { start: async (x) => ((h = x), { provider: 'deepgram', send: () => undefined, stop: async () => 0 }) },
    hints: async () => [],
    run: async (id, input, x) => (ran.push({ id, input, approved: x.approved }), { ok: true, result: {}, error: null }),
    ask: async () => 'Done.',
    say: (t) => said.push(t),
    hush: () => undefined,
    changed: () => undefined,
    log: { info: () => undefined, warn: () => undefined },
    graceMs: 0,
    settleMs: 0,
    brain: async (s, on, signal) => {
      scenes.push(structuredClone(s));
      await (o.brain ?? (async () => undefined))(s, on, signal);
    },
    hands: {
      front: async () => o.front ?? { process: 'racer', title: 'Night Race' },
      act: async (a) => {
        acted.push(a);
        if (a.do === 'down') held.add(a.key);
        if (a.do === 'up') held.delete(a.key);
        return o.act ? o.act(a) : { ok: true };
      },
      releaseAll: () => (released++, held.clear()),
      holding: () => [...held],
    },
    reflexes,
    screen: async () => ['Start race'],
  });
  const talk = async (text: string) => {
    h.onFinal?.(text);
    h.onEnd?.();
    await wait(20);
  };
  return { live, acted, scenes, said, ran, reflexes, talk, h: () => h, released: () => released, held };
}

describe('Live mode with the brain: acts while the user talks', () => {
  it('anything the quick reader does not know goes to the brain, and its actions run as they stream', async () => {
    const t = rig({
      brain: async (_s, on) => {
        on({ do: 'down', key: 'w' });
        await wait(30);
        on({ do: 'key', key: 'a', hold_ms: 1 });
        await wait(30);
      },
    });
    await t.live.start();
    await wait(10);
    await t.talk('go go go and take the next left');
    // The first action ran while the brain was still working.
    expect(t.acted).toEqual([{ do: 'down', key: 'w' }]);
    await wait(60);
    expect(t.acted).toEqual([{ do: 'down', key: 'w' }, { do: 'key', key: 'a', hold_ms: 1 }]);
    expect(t.scenes[0]).toMatchObject({ app: { process: 'racer' }, items: ['Start race'], said: 'go go go and take the next left' });
  });

  it('new words while Keo works change what it does: the run restarts with everything said and done', async () => {
    const t = rig({
      brain: async (s, on, signal) => {
        if (s.said.includes('formal')) return on({ do: 'type', text: 'Dear Hiring Manager,' });
        on({ do: 'type', text: 'Hi there,' });
        await new Promise<void>((res) => signal.addEventListener('abort', () => res()));
      },
      front: { process: 'winword', title: 'Cover letter - Word' },
    });
    await t.live.start();
    await wait(10);
    await t.talk('write a cover letter for the designer job');
    await t.talk('no make it formal');
    await wait(20);
    expect(t.scenes).toHaveLength(2);
    expect(t.scenes[1]!.said).toBe('write a cover letter for the designer job … no make it formal');
    expect(t.scenes[1]!.done).toEqual(['typed “Hi there,”']);
    expect(t.acted.map((a) => (a as { text: string }).text)).toEqual(['Hi there,', 'Dear Hiring Manager,']);
  });

  it('a phrase the brain learned acts from the words as they are heard, and is not done twice', async () => {
    const t = rig({ brain: async (_s, on) => on({ do: 'learn', phrase: 'turn right', actions: [{ do: 'key', key: 'd', hold_ms: 1 }] }) });
    await t.live.start();
    await wait(10);
    await t.talk('learn this one');
    await wait(10);
    t.acted.length = 0;
    const brains = t.scenes.length;
    t.h().onPartial?.('turn right');
    await wait(5);
    expect(t.acted).toEqual([{ do: 'key', key: 'd', hold_ms: 1 }]);
    t.h().onFinal?.('turn right.');
    t.h().onEnd?.();
    await wait(20);
    expect(t.acted).toHaveLength(1);
    expect(t.scenes.length).toBe(brains);
  });

  it('"stop" lets go of every held key and stops the brain at once', async () => {
    let stopped = false;
    const t = rig({
      brain: async (_s, on, signal) => {
        on({ do: 'down', key: 'w' });
        await new Promise<void>((res) => signal.addEventListener('abort', () => ((stopped = true), res())));
      },
    });
    await t.live.start();
    await wait(10);
    await t.talk('keep driving forward');
    expect(t.held.has('w')).toBe(true);
    await t.talk('stop');
    expect(stopped).toBe(true);
    expect(t.held.size).toBe(0);
    expect(t.released()).toBeGreaterThan(0);
  });

  it('Enter that would send a chat message waits for a spoken yes', async () => {
    const t = rig({
      brain: async (_s, on) => on({ do: 'key', key: 'enter' }),
      act: (a) => (a.do === 'key' && a.key === 'enter' ? { ok: false, needsYes: { capabilityId: 'computer.keys', input: { combo: 'enter', effect: 'sends' }, what: 'press Enter in whatsapp', effect: 'sends' } } : { ok: true }),
    });
    await t.live.start();
    await wait(10);
    await t.talk('and send it off now');
    expect(t.said.at(-1)).toBe('That sends. Say yes to do it.');
    expect(t.ran).toHaveLength(0);
    await t.talk('yes');
    expect(t.ran).toEqual([{ id: 'computer.keys', input: { combo: 'enter', effect: 'sends' }, approved: true }]);
  });

  it('a spoken key goes straight to the fast hands', async () => {
    const t = rig();
    await t.live.start();
    await wait(10);
    await t.talk('press space');
    expect(t.acted).toEqual([{ do: 'key', key: 'space' }]);
    expect(t.ran).toHaveLength(0);
  });
});
