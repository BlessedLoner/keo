/** Every art-director score (sites and videos) must reach this before the work counts as finished. */
export const CRITIQUE_PASS = 8;

/**
 * The art director's scores, from its "SCORES originality 6, typography 7, …" line (or, failing that,
 * "Typography: 7/10" lines). Null when it gave none.
 */
export function critiqueScores(text: string | null): { scores: Record<string, number>; lowest: number } | null {
  if (!text) return null;
  const scores: Record<string, number> = {};
  // The JSON form: {"scores":{"originality":6,…}}.
  const json = /"scores"\s*:\s*(\{[^{}]*\})/i.exec(text)?.[1];
  if (json)
    try {
      for (const [k, v] of Object.entries(JSON.parse(json) as Record<string, unknown>)) if (typeof v === 'number') scores[k.toLowerCase()] = v;
    } catch {
      /* not JSON after all */
    }
  const line = Object.keys(scores).length ? undefined : /^[\s*#_]*scores?\b[\s*:_-]*(.+)$/im.exec(text)?.[1];
  if (line) for (const m of line.matchAll(/([a-z][a-z /&-]{1,40}?)\s*[=:]?\s*\**\s*(\d{1,2})(?:\s*\/\s*10)?\b/gi)) scores[m[1]!.trim().toLowerCase()] = Number(m[2]);
  if (!Object.keys(scores).length) for (const m of text.matchAll(/([a-z][a-z /&-]{2,40}?)\**\s*[:\-–—]\s*\**\s*(\d{1,2})\s*\/\s*10\b/gi)) scores[m[1]!.trim().toLowerCase()] = Number(m[2]);
  const vals = Object.values(scores).filter((v) => v >= 0 && v <= 10);
  return vals.length ? { scores, lowest: Math.min(...vals) } : null;
}

/** The latest review beat neither of the two before it: small tweaks have stopped helping. */
export function critiqueStalled(lows: number[]): boolean {
  return lows.length >= 3 && lows.at(-1)! <= Math.max(lows.at(-2)!, lows.at(-3)!);
}
