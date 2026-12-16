import { describe, expect, it } from 'vitest';
import { LiveMode, type LiveRunResult } from '../src/main/voice/liveMode';
import type { LiveHandlers } from '../src/main/voice/liveSpeech';

const flush = () => new Promise((r) => setTimeout(r, 20));

function setup(results: (id: string, input: Record<string, unknown>, approved: boolean) => LiveRunResult = () => ({ ok: true, result: { target: 'button “x”' }, error: null })) {
  let h: LiveHandlers = {};
  const ran: Array<{ id: string; input: Record<string, unknown>; approved: boolean }> = [];
  const said: string[] = [];
  let hushed = 0;
  const asked: string[] = [];
  const live = new LiveMode({
    speech: {
      start: async (o) => {
        h = o;
        return { provider: 'deepgram', send: () => undefined, stop: async () => 0 };
      },
    },
    hints: async () => ['Order'],
    run: async (id, input, o) => {
      ran.push({ id, input: input as Record<string, unknown>, approved: o.approved });
      return results(id, input as Record<string, unknown>, o.approved);
    },
    ask: async (t) => (asked.push(t), 'Done: I found three flights.'),
    say: (t) => said.push(t),
    hush: () => hushed++,
    changed: () => undefined,
    log: { info: () => undefined, warn: () => undefined },
  });
  const talk = async (text: string) => {
    h.onFinal?.(text);
    h.onEnd?.();
    await flush();
  };
  return { live, ran, said, asked, talk, hushed: () => hushed, h: () => h };
}

describe('Live mode: Keo works while the user talks', () => {
  it('each instruction runs as soon as it is said, in order, with the fast tools', async () => {
    const t = setup();
    await t.live.start();
    await t.talk('Open Chrome.');
    await t.talk('Click the red button, then type hello world in the box under the green section.');
    await t.talk('press enter');
    expect(t.ran.map((r) => [r.id, r.input])).toEqual([
      ['apps.open', { query: 'Chrome', glance: false }],
      ['computer.quick', { do: 'click', target: 'the red button' }],
      ['computer.quick', { do: 'type', target: 'the box under the green section', text: 'hello world' }],
      ['computer.keys', { combo: 'enter' }],
    ]);
    expect(t.ran.every((r) => !r.approved)).toBe(true);
  });

  it('stops talking the moment the user speaks over Keo', async () => {
    const t = setup();
    await t.live.start(); // Keo says "Live. Go ahead."
    t.h().onPartial?.('wait');
    expect(t.hushed()).toBe(1);
  });

  it('"wait" holds the queue, "carry on" runs it', async () => {
    const t = setup();
    await t.live.start();
    await t.talk('wait');
    await t.talk('click Save');
    expect(t.ran).toHaveLength(0);
    await t.talk('carry on');
    expect(t.ran.map((r) => r.input.target)).toEqual(['Save']);
  });

  it('a button that sends waits for a spoken yes to that action; no means not done', async () => {
    const t = setup((id, input, approved) => (input.effect || approved ? { ok: true, result: {}, error: null } : { ok: false, result: null, error: '“Send” looks like it sends.', code: 'needs_approval' }));
    await t.live.start();
    await t.talk('click Send');
    expect(t.said.at(-1)).toMatch(/sends\. Say yes/);
    expect(t.ran).toHaveLength(1);
    await t.talk('yes');
    expect(t.ran.at(-1)).toEqual({ id: 'computer.quick', input: { do: 'click', target: 'Send', effect: 'sends' }, approved: true });
    await t.talk('click Send');
    await t.talk('no');
    expect(t.ran.filter((r) => r.approved)).toHaveLength(1);
  });

  it('a bigger request goes to Keo’s full agent, and the short answer is said', async () => {
    const t = setup();
    await t.live.start();
    await t.talk('find the cheapest flight to Accra next Friday');
    expect(t.asked).toEqual(['find the cheapest flight to Accra next Friday']);
    expect(t.said.at(-1)).toBe('Done: I found three flights.');
  });

  it('"stop live" ends it', async () => {
    const t = setup();
    await t.live.start();
    await t.talk('stop live mode');
    expect(t.live.isActive()).toBe(false);
  });
});

describe('Live mode turned off while it connects', () => {
  it('closes the speech line that opens afterwards, so nothing keeps listening unseen', async () => {
    let release: () => void = () => undefined;
    let stopped = 0;
    const live = new LiveMode({
      speech: {
        start: async () => {
          await new Promise<void>((r) => (release = r));
          return { provider: 'deepgram', send: () => undefined, stop: async () => (stopped++, 0) };
        },
      },
      hints: async () => [],
      run: async () => ({ ok: true, result: null, error: null }),
      ask: async () => '',
      say: () => undefined,
      hush: () => undefined,
      changed: () => undefined,
      log: { info: () => undefined, warn: () => undefined },
    });
    const starting = live.start();
    await new Promise((r) => setTimeout(r, 10));
    live.stop(); // e.g. the microphone could not start
    release();
    await starting;
    expect(stopped).toBe(1);
    expect(live.view().active).toBe(false);
    expect(live.view().state).toBe('off');
  });
});
