/**
 * How long to wait, after the speech service hears a pause, before a call turn counts as finished.
 * A sentence that sounds complete ("What time is it in Lagos?") is answered at once; one that stops on
 * "and", "the" or "um" gets longer, because the person is still thinking. (The same rule is in the
 * phone app's call.ts.)
 */
const GOES_ON = /\b(and|but|so|or|because|cause|cos|the|a|an|to|of|with|for|in|on|at|from|if|that|which|who|um+|uh+|er+|erm|like|my|your|his|her|their|our|is|are|was|were|i|we|you|then|also|maybe|about|into|than|when|while|what|how|can|could|would|should|will)$/i;

export function turnGraceMs(text: string, base: number): number {
  const t = text.trim();
  if (!t || !base) return base;
  const words = t.split(/\s+/);
  const last = words[words.length - 1]!.replace(/[^\p{L}\p{N}']+/gu, '');
  if (/,$|…$|-$/.test(t) || GOES_ON.test(last)) return base + 400;
  if (/\?$/.test(t)) return Math.min(base, 150);
  if (/[.!]$/.test(t) && words.length >= 2) return Math.min(base, 250);
  // A one-word answer ("Yes.", "Thanks!") is complete too.
  if (/[.!]$/.test(t)) return Math.min(base, 350);
  return base;
}
