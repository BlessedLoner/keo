/**
 * Which speech service says each of Keo's voices (src/shared/voices.ts has their names). Real reading
 * voices only: they say the text and nothing else. A chat model told to "read this aloud" sometimes
 * answers the text instead, so none is ever used here.
 *
 * KEO_VOICES (wrangler.toml or Cloudflare → Variables) can replace any of them, as JSON:
 * {"willow":{"model":"provider/model","voice":"name"}}.
 */
export interface Speaker {
  model: string;
  voice: string;
}

const ELEVEN = 'elevenlabs/eleven-v4-turbo';
const AURA = 'deepgram/aura-2';

const SPEAKERS: Record<string, Speaker> = {
  willow: { model: ELEVEN, voice: 'sarah' },
  rowan: { model: ELEVEN, voice: 'george' },
  poppy: { model: ELEVEN, voice: 'jessica' },
  atlas: { model: ELEVEN, voice: 'brian' },
  pearl: { model: ELEVEN, voice: 'lily' },
  dash: { model: ELEVEN, voice: 'liam' },
  reef: { model: ELEVEN, voice: 'charlie' },
  sage: { model: ELEVEN, voice: 'river' },
  hazel: { model: AURA, voice: 'aura-2-helena-en' },
  flint: { model: AURA, voice: 'aura-2-draco-en' },
};

/** When a voice's service is down or retired: the nearest voice of the other one. */
const HIGH = new Set(['willow', 'poppy', 'pearl', 'sage', 'hazel']);

/** US dollars a character (openrouter.ai/models, 2026-12-24). An unknown model is counted at the dearest. */
const PRICE: Record<string, number> = { [ELEVEN]: 0.00004, 'elevenlabs/eleven-v3-conversational': 0.00004, 'elevenlabs/eleven-flash-v2.5': 0.00004, 'elevenlabs/eleven-v4': 0.00008, 'elevenlabs/eleven-v3': 0.00008, [AURA]: 0.00003, 'deepgram/flux-tts': 0.000045 };
export const speechCost = (model: string, characters: number): number => characters * (PRICE[model] ?? 0.00008);

/** The voice asked for, then its stand-in. “female” and “male” are what older apps send. */
export function speakersFor(asked: unknown, custom?: string): Speaker[] {
  const id = asked === 'male' ? 'rowan' : typeof asked === 'string' && Object.hasOwn(SPEAKERS, asked) ? asked : 'willow';
  let own: Partial<Record<string, Speaker>> = {};
  try {
    own = custom ? (JSON.parse(custom) as typeof own) : {};
  } catch {
    /* a typing mistake in the setting must not take Keo's voice away */
  }
  const o = own[id];
  const first = o && typeof o.model === 'string' && typeof o.voice === 'string' ? o : SPEAKERS[id]!;
  const eleven = first.model.startsWith('elevenlabs/');
  const other = HIGH.has(id) ? SPEAKERS[eleven ? 'hazel' : 'willow']! : SPEAKERS[eleven ? 'flint' : 'rowan']!;
  return [first, other];
}
