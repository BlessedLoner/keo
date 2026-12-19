/**
 * A long task's reply is written round by round: "I'm reading the agent files now…", then "The publish
 * keeps failing… I'll trim those out and try again.", then the real answer, sometimes with a short
 * closing line after a last step. The user saw the progress lines live while Keo worked; the answer
 * they keep starts at the real answer — the last part that is substantial next to the longest one —
 * and keeps everything after it. The progress lines before it are kept apart (meta.narration).
 */
const ANSWER_CHARS = 150;

export function tidyReply(text: string, roundStarts: number[]): { answer: string; narration: string | null } {
  const starts = [...new Set(roundStarts.filter((s) => s > 0 && s < text.length))].sort((a, b) => a - b);
  if (!starts.length) return { answer: text, narration: null };
  const bounds = [0, ...starts, text.length];
  // Keo's own notes ("_Keo stopped here…_") are not an answer.
  const size = (s: string) => s.replace(/^_.*_$/gm, '').trim().length;
  const sizes = bounds.slice(0, -1).map((b, i) => size(text.slice(b, bounds[i + 1])));
  const longest = Math.max(...sizes);
  if (longest < ANSWER_CHARS) return { answer: text, narration: null };
  let at = -1;
  for (let i = sizes.length - 1; i >= 0; i--) {
    if (sizes[i]! >= Math.max(ANSWER_CHARS, longest * 0.5)) {
      at = i;
      break;
    }
  }
  if (at <= 0) return { answer: text, narration: null };
  const narration = text.slice(0, bounds[at]).trim();
  if (!narration) return { answer: text, narration: null };
  return { answer: text.slice(bounds[at]).trim(), narration };
}
