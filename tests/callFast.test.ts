import { describe, expect, it } from 'vitest';
import { CallTurns, ReplySpeaker, turnGraceMs as phoneGrace } from '../mobile/src/lib/call';
import { spokenText } from '../mobile/src/lib/voice';
import { CallEar } from '../src/main/voice/callEar';
import type { LiveHandlers } from '../src/main/voice/liveSpeech';
import { turnGraceMs } from '../src/main/voice/turnEnd';
import { lastSentenceEnd } from '../src/main/voice/voiceMode';

const log = { info: () => undefined, warn: () => undefined };

describe('Calls answer the moment you stop talking', () => {
  it('a finished-sounding sentence is answered at once; one that trails off waits longer (PC and phone alike)', () => {
    for (const g of [turnGraceMs, phoneGrace]) {
      expect(g('What time is it in Lagos?', 700)).toBe(150);
      expect(g('Book a table for two.', 700)).toBe(250);
      expect(g('I want to go to Paris and', 700)).toBe(1100);
      expect(g('Send it to um', 700)).toBe(1100);
      expect(g('Well,', 700)).toBe(1100);
      expect(g('Paris', 700)).toBe(700);
      expect(g('Yes.', 700)).toBe(350);
      expect(g('anything', 0)).toBe(0);
    }
  });

  it('PC: words said right after, while Keo is still thinking, join the sentence it stopped', async () => {
    let h: LiveHandlers = {};
    let busy: 'thinking' | null = null;
    const e = new CallEar({ speech: { start: async (x) => ((h = x), { provider: 'deepgram', send: () => undefined, stop: async () => 0 }) }, busy: () => busy, saying: () => null, interrupt: () => undefined, hearing: () => undefined, log, graceMs: 20, flushMs: 200 });
    await e.start();
    const first = e.listen();
    h.onFinal?.('Book a table.');
    h.onEnd?.();
    expect((await first).text).toBe('Book a table.');
    busy = 'thinking';
    const next = e.listen();
    h.onPartial?.('for four');
    busy = null;
    h.onFinal?.('For four at eight.');
    h.onEnd?.();
    expect((await next).text).toBe('Book a table. For four at eight.');
  });

  it('phone: the same', async () => {
    let busy: 'thinking' | null = null;
    const t = new CallTurns({ busy: () => busy, saying: () => null, interrupt: () => undefined, hearing: () => undefined, graceMs: 20, flushMs: 200 });
    const first = t.listen();
    t.finalHeard('Book a table.');
    t.paused();
    expect((await first).text).toBe('Book a table.');
    busy = 'thinking';
    const next = t.listen();
    t.partialHeard('for four');
    busy = null;
    t.finalHeard('For four at eight.');
    t.paused();
    expect((await next).text).toBe('Book a table. For four at eight.');
  });

  it('a new question long after the last answer is its own turn', async () => {
    let busy: 'thinking' | null = null;
    const t = new CallTurns({ busy: () => busy, saying: () => null, interrupt: () => undefined, hearing: () => undefined, graceMs: 20, flushMs: 200 });
    const first = t.listen();
    t.finalHeard('Hello there.');
    t.paused();
    await first;
    busy = null;
    const next = t.listen();
    t.finalHeard('What is the weather?');
    t.paused();
    expect((await next).text).toBe('What is the weather?');
  });
});

describe('Keo starts talking on its first sentence', () => {
  it('PC: a short first sentence is said on its own', () => {
    expect(lastSentenceEnd('Sure thing. Lagos is one hour ahead', 8)).toBe(11);
    expect(lastSentenceEnd('Sure thing. Lagos is one hour ahead')).toBe(0);
  });

  it('phone: parts are handed over as the reply streams, status lines are never said', () => {
    const s = new ReplySpeaker((md) => spokenText(md, 100_000));
    expect(s.next('Sure')).toEqual([]);
    expect(s.next('Sure thing. Let me')).toEqual(['Sure thing.']);
    expect(s.next('Sure thing. Let me check.\n\n_Searching: weather Lagos…_')).toEqual([]);
    expect(s.next('Sure thing. Let me check.\n\nIt is thirty degrees and sunny in Lagos today. Take water')).toEqual(['Let me check. It is thirty degrees and sunny in Lagos today.']);
    expect(s.end('Sure thing. Let me check.\n\nIt is thirty degrees and sunny in Lagos today. Take water.')).toEqual(['Take water.']);
  });

  it('phone: a very long reply stops with a pointer to the chat', () => {
    const s = new ReplySpeaker((md) => spokenText(md, 100_000), 60);
    const long = 'This is the first sentence here. This is the second one, longer than the room left. And a third.';
    const said = [...s.next(long), ...s.end(long)];
    expect(said.join(' ')).toBe('This is the first sentence here. The rest is in the chat.');
  });
});
