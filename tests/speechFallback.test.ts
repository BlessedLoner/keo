import { afterEach, describe, expect, it } from 'vitest';
import { ProviderError } from '../src/main/providers/types';
import { spreadEvenly, wavSeconds } from '../src/main/services';
import { wavOf } from '../src/main/studio/captions';
import { makeHarness, type Harness } from './helpers';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

describe('captions when the user’s OpenAI key is out of credit', () => {
  it('a WAV clip’s length comes from its header, and a plain transcript is spread over it', () => {
    const wav = wavOf(new Int16Array(16000 * 3), 16000, 0, 3);
    expect(wavSeconds(wav)).toBeCloseTo(3, 1);
    expect(spreadEvenly('one two three', 3)).toEqual([
      { text: 'one', start: 0, end: 1 },
      { text: 'two', start: 1, end: 2 },
      { text: 'three', start: 2, end: 3 },
    ]);
    expect(spreadEvenly('   ', 3)).toEqual([]);
  });

  it('carries on with the Keo account instead of failing, and leaves the dead key alone afterwards', async () => {
    h = makeHarness({});
    const s = h.services as unknown as {
      videoTranscribe: unknown;
      secrets: { set(k: string, v: string): void };
      account: { signedIn(): boolean; transcribeTimed(wav: Buffer, lang: string, signal: AbortSignal): Promise<{ text: string; words?: unknown[] }> };
      providers: { openai: { transcribeWords(...a: unknown[]): Promise<unknown> } };
      studioTranscriber(): { destination: string; words?: (wav: Buffer, s: AbortSignal) => Promise<Array<{ text: string }>>; timed?: (wav: Buffer, s: AbortSignal) => Promise<{ words?: Array<{ text: string }> }> } | null;
    };
    s.videoTranscribe = null;
    s.secrets.set('openai', 'sk-test');
    s.account.signedIn = () => true;
    let keoCalls = 0;
    // Keo Cloud's word times did not come this time: the text is spread over the sound.
    s.account.transcribeTimed = async () => (keoCalls++, { text: 'hello there friend' });
    s.providers.openai.transcribeWords = async () => {
      throw new ProviderError('quota', 'OpenAI reports the account quota is exhausted.');
    };
    const first = s.studioTranscriber()!;
    const got = await first.timed!(wavOf(new Int16Array(16000 * 3), 16000, 0, 3), new AbortController().signal);
    expect(got.words!.map((w) => w.text)).toEqual(['hello', 'there', 'friend']);
    expect(keoCalls).toBe(1);
    // Next time the dead key is skipped.
    expect(s.studioTranscriber()!.destination).toBe('Keo Cloud');
  });

});

type Way = { destination: string; local?: boolean; rough?: boolean; timed(wav: Buffer, s: AbortSignal): Promise<{ text: string }> };
type Inside = {
  videoTranscribe: unknown;
  account: { signedIn(): boolean; status(): unknown; transcribeTimed(): Promise<unknown> };
  studioTranscriber(need?: { rough?: boolean; seconds?: number; say?: (m: string) => void }): Way | null;
  hearingBudget(seconds: number, oneThing: boolean): number;
};
const second = wavOf(new Int16Array(16000), 16000, 0, 1);
const never = new AbortController().signal;

/** Keo with a signed-in account (minutes of listening a day) and ears of its own on this PC. */
function setUp(o: { minutes?: number; strong?: boolean; have?: Array<'quick' | 'exact'>; signedIn?: boolean; engine?: boolean } = {}) {
  h = makeHarness({});
  const s = h.services as unknown as Inside;
  s.videoTranscribe = null;
  const heard: string[] = [];
  const have = new Set(o.have ?? []);
  const used = { voiceSeconds: 0 };
  const status = s.account.status.bind(s.account);
  s.account.signedIn = () => o.signedIn !== false;
  s.account.status = () => ({ ...(status() as object), plan: { features: { voice_minutes: o.minutes ?? 5 } }, usage: used });
  s.account.transcribeTimed = async () => {
    if (used.voiceSeconds >= (o.minutes ?? 5) * 60) throw Object.assign(new Error('You’ve used today’s voice allowance in the Free plan.'), { code: 'feature_limit', status: 429 });
    used.voiceSeconds += 60;
    heard.push('cloud');
    return { text: 'hi', words: [{ text: 'hi', start: 0, end: 1 }] };
  };
  const ears = {
    strong: o.strong ?? true,
    broken: '',
    installed: (m: 'quick' | 'exact') => have.has(m),
    state: () => ({ available: o.engine !== false }),
    speeds: () => ({ quick: 2, exact: 0.8 }),
    close: () => undefined,
    ensure: async (m: 'quick' | 'exact', _signal: AbortSignal, say: (t: string) => void) => {
      if (have.has(m)) return;
      say('Getting Keo ready to listen');
      heard.push(`get ${m}`);
      have.add(m);
    },
    hear: async (_wav: Buffer, m: string) => {
      if (ears.broken === m) throw new Error('too little free memory');
      heard.push(m);
      return { text: 'hi', words: [], exact: m === 'exact' };
    },
  };
  Object.defineProperty(s, 'ears', { value: ears });
  return { s, heard, used, ears };
}

describe('Keo decides itself where it listens', () => {
  it('a short talk goes to the speech service; a long one is heard on this PC, which gets ready by itself', async () => {
    const { s, heard } = setUp();
    await s.studioTranscriber({ rough: true, seconds: 120 })!.timed(second, never);
    const said: string[] = [];
    const long = s.studioTranscriber({ rough: true, seconds: 2880, say: (m) => said.push(m) })!;
    expect(long).toMatchObject({ destination: 'this PC', local: true, rough: true });
    await long.timed(second, never);
    await long.timed(second, never);
    // Only the small model was fetched, once: the exact words come from the day's allowance.
    await s.studioTranscriber({ seconds: 150 })!.timed(second, never);
    expect(heard).toEqual(['cloud', 'get quick', 'quick', 'quick', 'cloud']);
    expect(said).toEqual(['Getting Keo ready to listen']);
    expect(s.hearingBudget(2880, false)).toBeGreaterThan(2880);
    expect(s.hearingBudget(9000, false)).toBeLessThan(9000);
  });

  it('when the day’s allowance ends half way, this PC carries on with the same piece', async () => {
    const { s, heard, used } = setUp({ minutes: 3 });
    const t = s.studioTranscriber({ seconds: 170 })!;
    for (let i = 0; i < 5; i++) expect((await t.timed(second, never)).text).toBe('hi');
    expect(heard).toEqual(['cloud', 'cloud', 'cloud', 'get exact', 'exact', 'exact']);
    expect(t).toMatchObject({ destination: 'Keo Cloud, then this PC', local: true });
    expect(used.voiceSeconds).toBe(180);
  });

  it('too little memory for exact words: the quick model still gives them, and says they are rough', async () => {
    const w = setUp({ signedIn: false, have: ['quick', 'exact'] });
    w.ears.broken = 'exact';
    const t = w.s.studioTranscriber({ seconds: 60 })!;
    expect(t.rough).toBe(false);
    await t.timed(second, never);
    expect(w.heard).toEqual(['quick']);
    expect(t.rough).toBe(true);
  }, 20_000);

  it('without the engine it uses the service, and says plainly when the day is used up', async () => {
    const { s } = setUp({ engine: false, minutes: 1 });
    expect(s.hearingBudget(2880, false)).toBe(57);
    const t = s.studioTranscriber({ rough: true, seconds: 2880 })!;
    await t.timed(second, never);
    await expect(t.timed(second, never)).rejects.toMatchObject({ message: expect.stringMatching(/as your plan allows for today/), code: 'feature_limit' });
    expect(setUp({ engine: false, signedIn: false }).s.studioTranscriber()).toBeNull();
  });
});
