import { describe, expect, it } from 'vitest';
import { CallTurns } from '../mobile/src/lib/call';
import { ChatController } from '../mobile/src/lib/chatController';
import { MemoryChatStore } from '../mobile/src/lib/chatStore';
import { VoiceMode } from '../src/main/voice/voiceMode';
import { EchoGuard, withoutSaid } from '../src/shared/echo';
import type { Message } from '../src/shared/domain';
import { KEO_VOICES, keoVoice, voiceChosen } from '../src/shared/voices';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// What Keo said and what came back as "the user", from a real call on 2026-12-24.
const SAID =
  'Since tomorrow is Christmas, today’s a nice day to do some light prep, like picking your outfit for mass and helping with the cooking or tidying. After that, you could call family or friends and watch a good movie tonight. If you want something creative, you could sketch something by hand while you wait for your PC to come back and finish those drawings.';
const BACK = 'Since tomorrow is Christmas, today is a nice day to do some light prep. Like picking your outfit for mass and helping with the cooking or tidying.';

describe('Keo’s own voice on a call is never taken for the user’s', () => {
  it('a whole reply coming back, also slightly misheard, is nothing', () => {
    let now = 1000;
    const g = new EchoGuard(() => now);
    g.saying(SAID);
    now = 9000;
    expect(g.clean(BACK, 2500)).toBe('');
    g.saying(null);
    now = 10_500;
    // Heard while it spoke, finished a moment later.
    expect(g.clean(BACK, 2500)).toBe('');
  });

  it('the user’s own words said over Keo are kept, Keo’s are taken out', () => {
    const g = new EchoGuard(() => 5000);
    g.saying(SAID);
    expect(g.clean('After that, you could call family or friends and watch a good movie tonight. Alright, thank you.', 5000)).toBe('Alright, thank you.');
    expect(g.clean('No wait, what about Tuesday?', 5000)).toBe('No wait, what about Tuesday?');
  });

  it('an answer that repeats some of Keo’s words after it stopped is the user’s', () => {
    let now = 0;
    const g = new EchoGuard(() => now);
    g.saying('Should I play the movie tonight or tomorrow?');
    now = 3000;
    g.saying(null);
    now = 3800;
    expect(g.clean('Play the movie tonight.', 3800)).toBe('Play the movie tonight.');
    now = 20_000;
    expect(g.clean('Should I play the movie tonight or tomorrow?', 20_000)).toBe('Should I play the movie tonight or tomorrow?');
  });

  it('keeps punctuation of what is left', () => {
    expect(withoutSaid('I can help with that, but stop it now!', 'I can help with that').text).toBe('but stop it now!');
  });

  it('on the phone: an echo neither interrupts Keo nor becomes the next turn', async () => {
    let cuts = 0;
    const t = new CallTurns({ busy: () => 'speaking', saying: () => SAID, interrupt: () => cuts++, hearing: () => undefined, graceMs: 10, flushMs: 30 });
    t.partialHeard('Since tomorrow is Christmas today');
    t.finalHeard(BACK);
    t.paused();
    expect(cuts).toBe(0);
    expect(await Promise.race([t.listen(), wait(80).then(() => 'nothing')])).toBe('nothing');
  });
});

describe('An interrupted reply never comes back', () => {
  it('on the PC: what is still being written after an interruption is stopped and not said in the next answer', async () => {
    const said: string[] = [];
    let cancelled = 0;
    let write: ((d: string) => void) | null = null;
    let endFirst!: (m: Message) => void;
    const heard = ['tell me a story', 'what time is it'];
    const msg = (content: string) => ({ content, status: 'complete', meta: {} }) as unknown as Message;
    let sends = 0;
    const vm: VoiceMode = new VoiceMode({
      listen: async () => (heard.length ? { text: heard.shift()!, reason: 'ok' } : new Promise(() => undefined)),
      speak: async (text) => {
        said.push(text);
        await wait(40);
      },
      send: () => {
        sends++;
        if (sends === 1) return { done: new Promise<Message>((r) => (endFirst = r)) };
        return { done: wait(10).then(() => msg('It is noon.')) };
      },
      conversationId: () => 'c',
      onReplyText: (fn) => {
        write = fn;
        return () => {
          if (write === fn) write = null;
        };
      },
      tasks: { list: () => [] } as never,
      audit: { record: () => undefined } as never,
      log: { info: () => undefined, warn: () => undefined } as never,
      pauseWake: () => undefined,
      showApprovals: () => undefined,
      changed: () => undefined,
      hush: () => undefined,
      cancelTurn: () => {
        cancelled++;
        endFirst(msg('Once upon a time there was a king. He had a horse.'));
      },
    });
    vm.start();
    await wait(20);
    write!('Once upon a time there was a king. ');
    await wait(10);
    expect(vm.get().state).toBe('speaking');
    expect(vm.saying()).toContain('Once upon a time');
    vm.interrupt();
    expect(cancelled).toBe(1);
    await wait(700);
    vm.stop();
    expect(said).toEqual(['Once upon a time there was a king.', 'It is noon.']);
  });

  it('on the phone: a sentence finished after a pause is one message, and no "Stopped." is kept as Keo’s reply', async () => {
    const store = new MemoryChatStore();
    const c = new ChatController({
      store,
      engine: {
        reply: (h: Array<{ content: string }>, onText: (t: string) => void, signal: AbortSignal) =>
          h[h.length - 1]!.content.endsWith('going?')
            ? Promise.resolve({ text: 'Very well.', steps: [] })
            : new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('stopped')))),
      } as never,
      changed: () => undefined,
    });
    const first = await new Promise<string>((r) => void c.send(null, 'How’s your day', { voice: true, onDone: () => undefined }).then(r));
    c.stop(first);
    await wait(20);
    await new Promise<void>((r) => void c.send(first, 'How’s your day going?', { voice: true, onDone: () => r() }));
    expect((await store.messages(first)).map((m) => m.content)).toEqual(['How’s your day going?', 'Very well.']);
  });
});

describe('Keo’s voices', () => {
  it('older choices still have a voice, and only a real choice counts as chosen', () => {
    expect([keoVoice('female').id, keoVoice('male').id, keoVoice('gone').id]).toEqual(['willow', 'rowan', 'willow']);
    expect([voiceChosen('female'), voiceChosen(null), voiceChosen('atlas')]).toEqual([false, false, true]);
    expect(new Set(KEO_VOICES.map((v) => v.name)).size).toBe(KEO_VOICES.length);
  });
});
