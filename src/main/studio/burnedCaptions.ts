import type { Asset, Project } from '../../shared/studio';

/**
 * Captions already in the picture: many clips come with subtitles burned in (an edit from a phone
 * app, a reposted video). Adding Keo's captions on top doubles them, so before captions Keo looks at
 * a few frames of the footage itself (never Keo's own text) and says so instead.
 */

/** The talking footage to look at: video on the timeline with speech, longest speech first. */
export function footageToCheck(p: Project): Asset | null {
  const used = new Set(p.tracks.flatMap((t) => t.clips.flatMap((c) => (c.type === 'media' ? [c.assetId] : []))));
  const talk = (a: Asset) => (a.speech ?? []).reduce((n, s) => n + (s.end - s.start), 0);
  const videos = p.assets.filter((a) => a.kind === 'video' && used.has(a.id));
  return videos.sort((a, b) => talk(b) - talk(a))[0] ?? null;
}

/** Three moments while someone talks (or spread over the clip when speech is not known yet). */
export function checkTimes(a: Asset): number[] {
  const spans = (a.speech ?? []).filter((s) => s.end - s.start >= 0.6);
  if (spans.length >= 3) {
    const pick = [spans[0]!, spans[Math.floor(spans.length / 2)]!, spans.at(-1)!];
    return pick.map((s) => round2((s.start + s.end) / 2));
  }
  const d = Math.max(0.1, a.duration);
  return [0.2, 0.5, 0.8].map((f) => round2(d * f));
}

export const CHECK_PROMPT =
  'These are three frames of the user’s own video footage, before any editing. Is there text burned into the picture that is CAPTIONS or SUBTITLES of the speech — lines of spoken words, usually near the bottom or the middle, different in each frame? Logos, titles, watermarks, signs, a username or an app’s buttons are NOT captions. Reply with JSON only: {"captions": true or false, "where": "bottom" | "middle" | "top" | null, "sample": "a few of the words you read, or null"}.';

export type CaptionCheck = { found: boolean; where: 'bottom' | 'middle' | 'top' | null; sample: string | null; /** The answer could not be read: it may be either. */ unclear?: true };

/** The vision model's answer read safely (anything unclear counts as no captions). */
export function readCheck(text: string): CaptionCheck {
  const none: CaptionCheck = { found: false, where: null, sample: null };
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return { ...none, unclear: true };
  try {
    const j = JSON.parse(m[0]) as { captions?: unknown; where?: unknown; sample?: unknown };
    if (j.captions !== true) return j.captions === false ? none : { ...none, unclear: true };
    const where = j.where === 'bottom' || j.where === 'middle' || j.where === 'top' ? j.where : null;
    const sample = typeof j.sample === 'string' && j.sample.trim() ? j.sample.trim().slice(0, 80) : null;
    return { found: true, where, sample };
  } catch {
    return { ...none, unclear: true };
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;
