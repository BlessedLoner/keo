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
    graceMs: 0,
    settleMs: 0,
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

  it('"wait" pauses, and a new instruction goes on again (Live never stays frozen)', async () => {
    const t = setup();
    await t.live.start();
    await t.talk('wait');
    expect(t.live.view().state).toBe('paused');
    await t.talk('click Save');
    expect(t.ran.map((r) => r.input.target)).toEqual(['Save']);
    expect(t.live.view().state).toBe('listening');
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

describe('Live mode: faster and smarter (2026-12-19 fixes)', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  function rig(o: { results?: (id: string, input: Record<string, unknown>) => LiveRunResult; ask?: (t: string, signal?: AbortSignal) => Promise<string>; graceMs?: number; flushMs?: number } = {}) {
    let h: LiveHandlers = {};
    const ran: Array<{ id: string; input: Record<string, unknown> }> = [];
    const said: string[] = [];
    const asked: string[] = [];
    const active: boolean[] = [];
    const live = new LiveMode({
      speech: { start: async (x) => ((h = x), { provider: 'deepgram', send: () => undefined, stop: async () => 0 }) },
      hints: async () => [],
      run: async (id, input) => (ran.push({ id, input: input as Record<string, unknown> }), (o.results ?? (() => ({ ok: true, result: {}, error: null })))(id, input as Record<string, unknown>)),
      ask: async (t, signal) => (asked.push(t), (o.ask ?? (async () => 'Done.'))(t, signal)),
      say: (t) => said.push(t),
      hush: () => undefined,
      changed: () => undefined,
      onActive: (on) => active.push(on),
      log: { info: () => undefined, warn: () => undefined },
      graceMs: o.graceMs ?? 0,
      flushMs: o.flushMs ?? 2500,
      settleMs: 0,
    });
    return { live, ran, said, asked, active, h: () => h };
  }

  it('"open the Store, search for GTA, then scroll down" is three steps, in order, in the Store', async () => {
    const t = rig();
    await t.live.start();
    t.h().onFinal?.('Open the Store, search for GTA, then scroll down.');
    t.h().onEnd?.();
    await wait(30);
    expect(t.ran.map((r) => [r.id, r.input])).toEqual([
      ['apps.open', { query: 'Store', glance: false }],
      ['computer.quick', { do: 'type', target: 'the search box', text: 'GTA', mode: 'replace' }],
      ['computer.keys', { combo: 'enter' }],
      ['computer.keys', { combo: 'pagedown', repeat: 2 }],
    ]);
    expect(t.asked).toEqual([]);
  });

  it('"open Microsoft Edge and search for cheap flights" types the search in Edge, not a web search', async () => {
    const t = rig();
    await t.live.start();
    t.h().onFinal?.('Open Microsoft Edge and search for cheap flights');
    t.h().onEnd?.();
    await wait(30);
    expect(t.ran.map((r) => r.id)).toEqual(['apps.open', 'computer.quick', 'computer.keys']);
    expect(t.ran[0]!.input.query).toBe('Microsoft Edge');
    expect(t.ran[1]!.input.text).toBe('cheap flights');
  });

  it('a pause in the middle of a sentence does not cut it in two', async () => {
    const t = rig({ graceMs: 80 });
    await t.live.start();
    t.h().onFinal?.('Open');
    t.h().onEnd?.(); // the speaker paused…
    await wait(20);
    t.h().onPartial?.('Microsoft'); // …and went on
    t.h().onFinal?.('Microsoft Edge');
    t.h().onEnd?.();
    await wait(150);
    expect(t.ran.map((r) => r.input.query)).toEqual(['Microsoft Edge']);
  });

  it('words with no pause reported still act on their own, never glued to the next command', async () => {
    const t = rig({ flushMs: 40 });
    await t.live.start();
    t.h().onFinal?.('scroll down'); // no "end" from the speech service (noise in the room)
    await wait(80);
    expect(t.ran.map((r) => r.id)).toEqual(['computer.keys']);
    t.h().onFinal?.('press enter');
    t.h().onEnd?.();
    await wait(20);
    expect(t.ran.map((r) => r.input.combo)).toEqual(['pagedown', 'enter']);
  });

  it('a new instruction takes over from a slow task still running', async () => {
    let stopped = false;
    const t = rig({ ask: (_t, signal) => new Promise((res) => signal?.addEventListener('abort', () => ((stopped = true), res('cut short')))) });
    await t.live.start();
    t.h().onFinal?.('find the cheapest flight to Accra next Friday and book it');
    t.h().onEnd?.();
    await wait(20);
    expect(t.asked).toHaveLength(1);
    t.h().onFinal?.('scroll down');
    t.h().onEnd?.();
    await wait(30);
    expect(stopped).toBe(true);
    expect(t.ran.map((r) => r.input.combo)).toEqual(['pagedown']);
    expect(t.live.view().last).toMatch(/^(Stopped|scroll down)/);
  });

  it('a waiting "say yes" question never blocks a new instruction', async () => {
    const t = rig({ results: (id, input) => (id === 'computer.quick' && input.target === 'Send' ? { ok: false, result: null, error: 'sends', code: 'needs_approval' } : { ok: true, result: {}, error: null }) });
    await t.live.start();
    t.h().onFinal?.('click Send');
    t.h().onEnd?.();
    await wait(20);
    expect(t.live.view().state).toBe('waiting_yes');
    t.h().onFinal?.('scroll down');
    t.h().onEnd?.();
    await wait(20);
    expect(t.ran.at(-1)!.input.combo).toBe('pagedown');
  });

  it('Keo does not act on its own voice coming back through the microphone', async () => {
    const t = rig({ ask: async () => 'I opened the settings page for your display and turned on night light.' });
    await t.live.start();
    t.h().onFinal?.('turn on night light please');
    t.h().onEnd?.();
    await wait(20);
    const before = t.asked.length;
    t.h().onFinal?.('I opened the settings page for your display'); // the speakers, heard by the mic
    t.h().onEnd?.();
    await wait(20);
    expect(t.asked.length).toBe(before);
  });

  it('an app not in Windows’ list is opened through Start search before anything is said', async () => {
    const t = rig({ results: (id) => (id === 'apps.open' ? { ok: false, result: null, error: 'No installed app matches “GTA launcher”.', code: 'not_found' } : { ok: true, result: {}, error: null }) });
    await t.live.start();
    t.h().onFinal?.('open GTA launcher');
    t.h().onEnd?.();
    await wait(150);
    expect(t.ran.map((r) => [r.id, r.input.combo ?? r.input.text ?? r.input.query])).toEqual([
      ['apps.open', 'GTA launcher'],
      ['computer.keys', 'win'],
      ['computer.quick', 'GTA launcher'],
      ['computer.keys', 'enter'],
    ]);
    expect(t.said.some((s) => /not find|No installed app/i.test(s))).toBe(false);
  });

  it('tells Keo when Live turns on and off (so the wake word and calls step aside)', async () => {
    const t = rig();
    await t.live.start();
    t.live.stop();
    expect(t.active).toEqual([true, false]);
  });
});
