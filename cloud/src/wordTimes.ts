import { keyTerms } from './listen';

/**
 * Every word with its exact time, for captions: a recording sent once to Deepgram (the same service
 * as Live listening), so caption words light up exactly as they are said instead of being spread
 * evenly over a stretch of speech.
 */
export type TimedWord = { text: string; start: number; end: number };

const TYPES = { wav: 'audio/wav', mp3: 'audio/mpeg', aac: 'audio/aac' } as const;

export async function deepgramWords(o: {
  audio: Uint8Array;
  format: keyof typeof TYPES;
  language: string;
  hint: string;
  key: string;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
}): Promise<{ text: string; words: TimedWord[] } | null> {
  // Names the app expects (the user's brand, "Keo"): the service listens for them by name.
  const terms = keyTerms(o.hint.split(/[,.;\n]+/)).slice(0, 30);
  const url = `https://api.deepgram.com/v1/listen?model=nova-3&language=${encodeURIComponent(o.language)}&smart_format=true&punctuate=true${terms.map((t) => `&keyterm=${encodeURIComponent(t)}`).join('')}`;
  const r = await o.fetch(url, { method: 'POST', headers: { Authorization: `Token ${o.key}`, 'content-type': TYPES[o.format] }, body: o.audio as unknown as BodyInit }).catch(() => null);
  if (!r?.ok) return null;
  const j = (await r.json().catch(() => null)) as { results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string; words?: Array<{ word?: string; punctuated_word?: string; start?: number; end?: number }> }> }> } } | null;
  const alt = j?.results?.channels?.[0]?.alternatives?.[0];
  if (!alt) return null;
  const words: TimedWord[] = [];
  for (const w of alt.words ?? []) {
    const text = (w.punctuated_word ?? w.word ?? '').trim();
    if (!text || typeof w.start !== 'number' || typeof w.end !== 'number') continue;
    words.push({ text: text.slice(0, 80), start: round3(w.start), end: round3(Math.max(w.start, w.end)) });
  }
  return { text: (alt.transcript ?? words.map((w) => w.text).join(' ')).trim(), words };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
