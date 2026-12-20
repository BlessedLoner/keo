/**
 * Words the speech service should listen for (names it would otherwise mishear): the user's name,
 * their apps, and the names in what was just said. Plain words only, never sentences.
 */

/** Capitalised words at the start of a sentence are usually not names. */
const COMMON = new Set(
  'I I’m I\'m I’ll I\'ll I’ve I\'ve I’d I\'d A An The This That These Those It It’s It\'s Its He She We They You Your My Our Their His Her Here There What When Where Which Who Why How Yes No Ok Okay Sure Please Thanks Thank Hi Hello Hey Done Now Then And But Or So If Also Just Let Can Could Would Should Will Do Does Did Is Are Was Were Be Been Have Has Had Not All Some Any Every Each One Two Three First Next Last Today Tomorrow Yesterday Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October November December Note Step Sent Opened Open Click Type Search Saved Made Found'.split(
    ' ',
  ),
);

/** Names in a piece of text: capitalised words (and pairs like "Tunde Bakare") that are not ordinary sentence words. */
export function namesIn(text: string, max = 15): string[] {
  const out = new Set<string>();
  const found = [...text.matchAll(/\b(\p{Lu}[\p{L}'’-]{1,30}(?:\s\p{Lu}[\p{L}'’-]{1,30})?)\b/gu)];
  // At the start of a sentence any word is capitalised: one word there counts only when it is
  // capitalised mid-sentence somewhere too.
  const atStart = (i: number) => /(^|[.!?:\n]["”’)]?\s*)$/.test(text.slice(Math.max(0, i - 4), i));
  const midSentence = new Set(found.filter((m) => !atStart(m.index!)).flatMap((m) => m[1]!.split(/\s/)));
  for (const m of found) {
    let words = m[1]!.split(/\s/).filter((w) => !COMMON.has(w));
    if (atStart(m.index!) && words.length === 1 && m[1]!.split(/\s/).length === 1 && !midSentence.has(words[0]!)) words = [];
    if (!words.length) continue;
    const name = words.join(' ');
    if (name.length >= 3 && name.length <= 40) out.add(name);
    if (out.size >= max) break;
  }
  return [...out];
}

/** Lists of hint words joined: duplicates (any case) dropped, earlier lists first, at most `max`. */
export function mergeHints(lists: Array<Array<string | null | undefined>>, max = 50): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists)
    for (const raw of list) {
      const w = (raw ?? '').replace(/\s+/g, ' ').trim();
      if (w.length < 2 || w.length > 40 || seen.has(w.toLowerCase())) continue;
      seen.add(w.toLowerCase());
      out.push(w);
      if (out.length >= max) return out;
    }
  return out;
}
