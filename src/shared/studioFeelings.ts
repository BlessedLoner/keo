/** What a film scene makes people feel, and the moments inside it. */

export const FEELINGS = {
  action: { label: 'Action', for: 'Fights, chases, shots, crashes' },
  funny: { label: 'Funny', for: 'Jokes, awkward moments, punchlines' },
  emotional: { label: 'Emotional', for: 'Goodbyes, tears, love, confessions' },
  motivation: { label: 'Motivating', for: 'Speeches and words that lift you up' },
  tense: { label: 'Tense', for: 'Threats, stand-offs, secrets coming out' },
  bigline: { label: 'Big lines', for: 'Lines people quote and remember' },
} as const;
export type Feeling = keyof typeof FEELINGS;
export const FEELING_IDS = Object.keys(FEELINGS) as [Feeling, ...Feeling[]];
export const isFeeling = (v: unknown): v is Feeling => typeof v === 'string' && v in FEELINGS;

/** A moment inside a scene (times of the long video). */
export interface Beat {
  from: number;
  to: number;
  kind: Feeling;
  /** The key words of it, as said. */
  words?: string;
}

/** One scene of a video joined from several. */
export interface ScenePart {
  from: number;
  to: number;
  feeling: Feeling;
  beats: Beat[];
}

/** The model's marked moments of a scene, checked (`first`–`last`: its lines). */
export function readMoments(raw: unknown, first: number, last: number): Array<{ line: number; kind: Feeling; words?: string }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .flatMap((x) => {
      const m = (x ?? {}) as Record<string, unknown>;
      const line = Math.round(Number(m.line));
      if (!Number.isFinite(line) || line < first || line > last || !isFeeling(m.kind)) return [];
      const words = typeof m.words === 'string' ? m.words.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      return [{ line, kind: m.kind, ...(words ? { words } : {}) }];
    })
    .slice(0, 8);
}
export const readFeeling = (v: unknown): Feeling | undefined => (isFeeling(v) ? v : undefined);
