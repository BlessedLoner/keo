import { describe, expect, it } from 'vitest';
import { CallEar } from '../src/main/voice/callEar';
import type { LiveHandlers } from '../src/main/voice/liveSpeech';
import { VoiceMode } from '../src/main/voice/voiceMode';
import type { Message } from '../src/shared/domain';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = { info: () => undefined, warn: () => undefined };

function ear(o: { busy?: () => 'speaking' | 'thinking' | null; saying?: () => string | null; idleMs?: number } = {}) {
  let h: LiveHandlers = {};
  let sent = 0;
  const cuts: number[] = [];
  const captions: string[] = [];
  const e = new CallEar({
    speech: { start: async (x) => ((h = x), { provider: 'deepgram', send: () => void sent++, stop: async () => 0 }) },
    busy: o.busy ?? (() => null),
    saying: o.saying ?? (() => null),
    interrupt: () => cuts.push(Date.now()),
    hearing: (t) => captions.push(t),
    log,
    graceMs: 20,
    flushMs: 200,
    ...(o.idleMs ? { idleMs: o.idleMs } : {}),
  });
  return { e, h: () => h, cuts, captions, sent: () => sent };
}

describe('A real-time call: Keo hears when you stop, and you can talk over it', () => {
  it('a sentence is handed over when you stop talking — no button', async () => {
    const t = ear();
    await t.e.start();
    const next = t.e.listen();
    t.h().onPartial?.('what is the');
    t.h().onFinal?.('What is the weather');
    t.h().onEnd?.();
    expect(await next).toEqual({ text: 'What is the weather', reason: 'ok' });
    expect(t.captions).toContain('What is the weather');
  });

  it('a short pause mid-sentence does not cut it in two', async () => {
    const t = ear();
    await t.e.start();
    const next = t.e.listen();
    t.h().onFinal?.('Open the');
    t.h().onEnd?.();
    await wait(5);
    t.h().onPartial?.('store');
    t.h().onFinal?.('store please');
    t.h().onEnd?.();
    expect((await next).text).toBe('Open the store please');
  });

  it('talking over Keo interrupts it, and what you said is the next turn', async () => {
    let busy: 'speaking' | null = 'speaking';
    const t = ear({ busy: () => busy, saying: () => 'The weather in Accra is sunny and warm today.' });
    await t.e.start();
    t.h().onPartial?.('no wait');
    expect(t.cuts).toHaveLength(1);
    busy = null;
    t.h().onFinal?.('No wait, what about tomorrow?');
    t.h().onEnd?.();
    await wait(40);
    expect(await t.e.listen()).toEqual({ text: 'No wait, what about tomorrow?', reason: 'ok' });
  });

  it('"mm", "okay" or "yeah" while Keo talks do not interrupt it', async () => {
    const t = ear({ busy: () => 'speaking', saying: () => 'Here is the plan for today.' });
    await t.e.start();
    for (const w of ['mm', 'okay', 'yeah', 'uh huh']) {
      t.h().onPartial?.(w);
      t.h().onFinal?.(w);
      t.h().onEnd?.();
      await wait(30);
    }
    expect(t.cuts).toHaveLength(0);
  });

  it('Keo’s own voice coming back through the microphone is not you', async () => {
    const t = ear({ busy: () => 'speaking', saying: () => 'The weather in Accra is sunny and warm today.' });
    await t.e.start();
    t.h().onPartial?.('the weather in Accra is sunny');
    t.h().onFinal?.('The weather in Accra is sunny');
    t.h().onEnd?.();
    await wait(40);
    expect(t.cuts).toHaveLength(0);
    const r = await Promise.race([t.e.listen(), wait(60).then(() => 'nothing')]);
    expect(r).toBe('nothing');
  });

  it('"stop" said over Keo only stops it talking — the call goes on', async () => {
    let busy: 'speaking' | null = 'speaking';
    const t = ear({ busy: () => busy, saying: () => 'Let me read you the whole list.' });
    await t.e.start();
    t.h().onPartial?.('stop');
    expect(t.cuts).toHaveLength(1);
    busy = null;
    t.h().onFinal?.('Stop.');
    t.h().onEnd?.();
    await wait(40);
    const r = await Promise.race([t.e.listen(), wait(60).then(() => 'nothing')]);
    expect(r).toBe('nothing');
  });

  it('muted: nothing is sent or heard', async () => {
    const t = ear();
    await t.e.start();
    t.e.setMuted(true);
    t.e.audio(new Uint8Array(3200));
    expect(t.sent()).toBe(0);
    t.e.setMuted(false);
    t.e.audio(new Uint8Array(3200));
    expect(t.sent()).toBe(1);
  });

  it('typed words count as said', async () => {
    const t = ear();
    await t.e.start();
    t.e.typed('open notepad');
    expect(await t.e.listen()).toEqual({ text: 'open notepad', reason: 'typed' });
  });

  it('a long silence ends the wait (the call then hangs up politely)', async () => {
    const t = ear({ idleMs: 30 });
    await t.e.start();
    expect(await t.e.listen()).toEqual({ text: null, reason: 'idle' });
  });
});

describe('The call stops talking when interrupted', () => {
  function call(listen: () => Promise<{ text: string | null; reason: string }>) {
    const spoken: string[] = [];
    let hushed = 0;
    let cancelled = 0;
    let reply!: (m: Message) => void;
    let onText: ((d: string) => void) | null = null;
    const vm = new VoiceMode({
      listen,
      speak: async (t) => {
        spoken.push(t);
        await wait(40);
      },
      send: () => ({ done: new Promise<Message>((r) => (reply = r)) }),
      conversationId: () => 'c1',
      onReplyText: (fn) => ((onText = fn), () => (onText = null)),
      tasks: { list: () => [], get: () => undefined } as never,
      audit: { record: () => undefined } as never,
      log: log as never,
      pauseWake: () => undefined,
      showApprovals: () => undefined,
      changed: () => undefined,
      hush: () => void hushed++,
      cancelTurn: () => {
        cancelled++;
        reply({ id: 'm', conversationId: 'c1', role: 'assistant', content: '', status: 'cancelled', meta: {} } as unknown as Message);
      },
    });
    return { vm, spoken, hushed: () => hushed, cancelled: () => cancelled, reply: (m: string) => reply({ id: 'm', conversationId: 'c1', role: 'assistant', content: m, status: 'complete', meta: {} } as unknown as Message), text: (d: string) => onText?.(d) };
  }

  it('talked over while speaking: the rest of the reply is not said', async () => {
    const heard = ['tell me about the planets', 'what about Mars?'];
    let n = 0;
    const c = call(async () => (n < heard.length ? { text: heard[n++]!, reason: 'ok' } : new Promise(() => undefined)));
    c.vm.start();
    await wait(20);
    c.text('Mercury is the closest planet to the Sun. ');
    c.text('Venus is the hottest planet of them all. ');
    await wait(5);
    c.vm.interrupt();
    c.reply('Mercury is the closest planet to the Sun. Venus is the hottest planet of them all. Earth has life.');
    await wait(150);
    expect(c.hushed()).toBe(1);
    expect(c.spoken.join(' ')).not.toContain('Earth has life');
    c.vm.stop();
  });

  it('talked over while thinking: that reply is stopped, the new words are the next turn', async () => {
    let n = 0;
    const c = call(async () => (n++ === 0 ? { text: 'book a table for two', reason: 'ok' } : new Promise(() => undefined)));
    c.vm.start();
    await wait(20);
    expect(c.vm.get().state).toBe('thinking');
    c.vm.interrupt();
    await wait(40);
    expect(c.cancelled()).toBe(1);
    expect(c.vm.get().state).toBe('listening');
    expect(c.spoken).toEqual([]);
    c.vm.stop();
  });

  it('a quiet real-time call hangs up politely', async () => {
    const c = call(async () => ({ text: null, reason: 'idle' }));
    c.vm.start();
    await wait(80);
    expect(c.vm.isActive()).toBe(false);
    expect(c.spoken[0]).toMatch(/hang up/);
  });
});

describe('Names the call listens for', () => {
  it('the line opens with the user’s names and apps as hints (read again when it reopens)', async () => {
    const opened: Array<string[] | undefined> = [];
    let names = ['Keo', 'Ada'];
    const e = new CallEar({
      speech: { start: async (x) => (opened.push(x.hints), { provider: 'deepgram', send: () => undefined, stop: async () => 0 }) },
      busy: () => null,
      saying: () => null,
      interrupt: () => undefined,
      hearing: () => undefined,
      hints: () => names,
      log,
    });
    await e.start();
    expect(opened[0]).toEqual(['Keo', 'Ada']);
    e.stop();
    names = ['Keo', 'Tunde'];
    await e.start();
    expect(opened[1]).toEqual(['Keo', 'Tunde']);
    e.stop();
  });

  it('finds names in what was said, not ordinary sentence words', async () => {
    const { namesIn, mergeHints } = await import('../src/main/voice/hintWords');
    expect(namesIn('Send it to Tunde Bakare on WhatsApp. Then open Canva. I think Monday works.')).toEqual(['Tunde Bakare', 'WhatsApp', 'Canva']);
    expect(namesIn('The file is ready. Here it is.')).toEqual([]);
    expect(mergeHints([['Keo', 'WhatsApp'], ['whatsapp', ' Ada  Obi ', '', null, 'x'], ['Canva']], 3)).toEqual(['Keo', 'WhatsApp', 'Ada Obi']);
  });
});

