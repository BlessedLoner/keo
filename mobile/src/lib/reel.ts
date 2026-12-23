import { newId } from './chatStore';

/**
 * The quick video editor's project (a "reel"): clips one after another, words on top, captions and
 * music. Everything here is plain data and maths, so the preview on the screen and the video the
 * phone makes (modules/keo-video) show the same thing at the same moment.
 *
 * Times are seconds. A clip's `from`/`to` and its words are in the clip's own file; texts are on
 * the finished video's timeline.
 */
export type Shape = '9:16' | '1:1' | '16:9';
export type CaptionStyle = 'bold' | 'clean' | 'box';

export interface Word {
  t: string;
  s: number;
  e: number;
}

export interface Clip {
  id: string;
  kind: 'video' | 'photo';
  uri: string;
  name: string;
  /** The file's own length (0 for photos). */
  length: number;
  /** The part that is used (a photo shows for `to` seconds). */
  from: number;
  to: number;
  speed: number;
  /** 0 to 1. */
  volume: number;
  fit: 'fill' | 'fit';
  hasSound: boolean;
  /** What is said in it, and which part was listened to. */
  heard: { from: number; to: number; words: Word[] } | null;
}

export interface ReelText {
  id: string;
  text: string;
  start: number;
  end: number;
  /** The middle of the words, from the top (0) to the bottom (1). */
  y: number;
  /** Letter size, in percent of the video's shorter side. */
  size: number;
  color: string;
  box: boolean;
}

export interface Reel {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  shape: Shape;
  clips: Clip[];
  texts: ReelText[];
  captions: { style: CaptionStyle; y: number } | null;
  music: { uri: string; name: string; length: number; from: number; volume: number } | null;
}

/** Words on the picture for a moment: what the preview shows and what is drawn into the video. */
export interface TextCard {
  start: number;
  end: number;
  text: string;
  y: number;
  size: number;
  color: string;
  box: boolean;
  outline: boolean;
  /** The word being said (characters from–to of `text`), in its own colour. */
  hlFrom: number;
  hlTo: number;
  hlColor: string;
}

export const MIN_CLIP = 0.3;
export const MAX_PHOTO = 30;
export const PHOTO_SECONDS = 3;
/** Longest video the phone makes: long exports are the PC's job. */
export const MAX_REEL = 10 * 60;
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export const TEXT_COLORS = ['#ffffff', '#ffd84d', '#3ecf8e', '#6cb8ff', '#ff6b6b', '#050506'] as const;
const HIGHLIGHT = '#ffd84d';

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function newReel(now = new Date()): Reel {
  const at = now.toISOString();
  return { id: newId(), title: 'New video', createdAt: at, updatedAt: at, shape: '9:16', clips: [], texts: [], captions: null, music: null };
}

/** What the phone read about a file. */
export interface FileFacts {
  kind: 'video' | 'photo';
  uri: string;
  name: string;
  seconds: number;
  hasSound: boolean;
}

export function clipOf(f: FileFacts): Clip {
  const length = f.kind === 'video' ? r3(f.seconds) : 0;
  if (f.kind === 'video' && length < MIN_CLIP) throw new Error(`${f.name} could not be read as a video.`);
  return { id: newId(), kind: f.kind, uri: f.uri, name: f.name, length, from: 0, to: f.kind === 'video' ? length : PHOTO_SECONDS, speed: 1, volume: 1, fit: 'fill', hasSound: f.kind === 'video' && f.hasSound, heard: null };
}

/** How long a clip lasts in the finished video. */
export const clipSeconds = (c: Clip): number => (c.to - c.from) / c.speed;
export const totalSeconds = (r: Pick<Reel, 'clips'>): number => r3(r.clips.reduce((n, c) => n + clipSeconds(c), 0));

/** When each clip starts in the finished video. */
export function starts(r: Pick<Reel, 'clips'>): number[] {
  let at = 0;
  return r.clips.map((c) => {
    const s = at;
    at += clipSeconds(c);
    return s;
  });
}

/** Which clip shows at a moment, and the moment in its own file (null for an empty video). */
export function at(r: Pick<Reel, 'clips'>, time: number): { index: number; clip: Clip; source: number } | null {
  if (!r.clips.length) return null;
  const s = starts(r);
  const t = clamp(time, 0, totalSeconds(r));
  let i = s.length - 1;
  while (i > 0 && s[i]! > t + 1e-6) i--;
  const clip = r.clips[i]!;
  return { index: i, clip, source: clamp(clip.from + (t - s[i]!) * clip.speed, clip.from, clip.to) };
}

// -- edits (each gives a new reel; the old one is kept for Undo) -------------------------------------

/** After the clips change: words on top never run past the end, and never get lost behind it. */
function settle(r: Reel): Reel {
  const total = totalSeconds(r);
  const texts = r.texts.map((t) => {
    if (t.end <= total + 1e-6 || !total) return t;
    const start = Math.min(t.start, Math.max(0, total - Math.min(MIN_CLIP, total)));
    return { ...t, start: r3(start), end: r3(total) };
  });
  return { ...r, texts };
}

const withClips = (r: Reel, clips: Clip[]): Reel => settle({ ...r, clips });
const change = (r: Reel, id: string, f: (c: Clip) => Clip): Reel => withClips(r, r.clips.map((c) => (c.id === id ? f(c) : c)));

export function addClips(r: Reel, clips: Clip[], after?: string | null): Reel {
  const i = after ? r.clips.findIndex((c) => c.id === after) + 1 : r.clips.length;
  const next = withClips(r, [...r.clips.slice(0, i), ...clips, ...r.clips.slice(i)]);
  const total = totalSeconds(next);
  if (total > MAX_REEL) throw new Error(`That makes the video ${clock(total)} long. The phone makes videos up to ${MAX_REEL / 60} minutes; use Keo Studio on your PC for longer ones.`);
  return next;
}

/** Trims one end of a clip (seconds in its own file; for a photo, how long it shows). */
export function trim(r: Reel, id: string, end: 'from' | 'to', value: number): Reel {
  return change(r, id, (c) => {
    if (c.kind === 'photo') return end === 'to' ? { ...c, to: r3(clamp(value, MIN_CLIP, MAX_PHOTO)) } : c;
    const least = Math.min(MIN_CLIP * c.speed, c.length);
    return end === 'from' ? { ...c, from: r3(clamp(value, 0, c.to - least)) } : { ...c, to: r3(clamp(value, c.from + least, c.length)) };
  });
}

/** Cuts the clip showing at `time` in two. Null when it is too close to an end to cut. */
export function split(r: Reel, time: number): Reel | null {
  const here = at(r, time);
  if (!here) return null;
  const c = here.clip;
  const inside = time - starts(r)[here.index]!;
  if (inside < MIN_CLIP - 1e-6 || clipSeconds(c) - inside < MIN_CLIP - 1e-6) return null;
  const two: [Clip, Clip] =
    c.kind === 'photo' ? [{ ...c, to: r3(inside) }, { ...c, id: newId(), to: r3(c.to - inside) }] : [{ ...c, to: r3(here.source) }, { ...c, id: newId(), from: r3(here.source) }];
  return withClips(r, r.clips.flatMap((x) => (x.id === c.id ? two : [x])));
}

export const removeClip = (r: Reel, id: string): Reel => withClips(r, r.clips.filter((c) => c.id !== id));

/** Moves a clip one place earlier (-1) or later (1). */
export function moveClip(r: Reel, id: string, by: -1 | 1): Reel {
  const i = r.clips.findIndex((c) => c.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= r.clips.length) return r;
  const clips = [...r.clips];
  [clips[i], clips[j]] = [clips[j]!, clips[i]!];
  return withClips(r, clips);
}

export const setClip = (r: Reel, id: string, o: Partial<Pick<Clip, 'volume' | 'fit' | 'speed'>>): Reel =>
  change(r, id, (c) => ({
    ...c,
    ...(o.fit ? { fit: o.fit } : {}),
    ...(o.volume !== undefined ? { volume: clamp(o.volume, 0, 1) } : {}),
    ...(o.speed !== undefined && c.kind === 'video' ? { speed: clamp(o.speed, 0.25, 4) } : {}),
  }));

/** New words on the picture from `time`, for 3 seconds (or to the end). */
export function addText(r: Reel, text: string, time: number): Reel {
  const total = totalSeconds(r);
  const start = clamp(time, 0, Math.max(0, total - 1));
  return { ...r, texts: [...r.texts, { id: newId(), text: text.trim(), start: r3(start), end: r3(Math.min(total, start + 3)), y: 0.2, size: 9, color: '#ffffff', box: false }] };
}

export function setText(r: Reel, id: string, o: Partial<Omit<ReelText, 'id'>>): Reel {
  const total = totalSeconds(r);
  return {
    ...r,
    texts: r.texts.map((t) => {
      if (t.id !== id) return t;
      const n = { ...t, ...o };
      const start = clamp(n.start, 0, Math.max(0, total - MIN_CLIP));
      return { ...n, start: r3(start), end: r3(clamp(n.end, start + MIN_CLIP, Math.max(start + MIN_CLIP, total))), y: clamp(n.y, 0.05, 0.95), size: clamp(n.size, 4, 20) };
    }),
  };
}

export const removeText = (r: Reel, id: string): Reel => ({ ...r, texts: r.texts.filter((t) => t.id !== id) });

// -- captions ---------------------------------------------------------------------------------------

/** One recording Keo listens to at most (Keo Cloud takes about 4.5 minutes of sound at once). */
export const LISTEN_SECONDS = 180;

/** The clips whose words are not known yet (new ones, or ones made longer since). */
export function unheard(r: Reel): Clip[] {
  return r.clips.filter((c) => c.kind === 'video' && c.hasSound && c.volume > 0 && (!c.heard || c.from < c.heard.from - 0.3 || c.to > c.heard.to + 0.3));
}

/** The pieces of a clip Keo listens to, one after another. */
export function pieces(c: Pick<Clip, 'from' | 'to'>): Array<{ from: number; to: number }> {
  const n = Math.max(1, Math.ceil((c.to - c.from) / LISTEN_SECONDS));
  const each = (c.to - c.from) / n;
  return Array.from({ length: n }, (_, i) => ({ from: r3(c.from + i * each), to: r3(i === n - 1 ? c.to : c.from + (i + 1) * each) }));
}

/** What was heard in a clip, kept with every clip cut from the same part of the same file. */
export function setHeard(r: Reel, clip: Pick<Clip, 'id' | 'uri'>, heard: { from: number; to: number; words: Word[] }): Reel {
  return { ...r, clips: r.clips.map((c) => (c.id === clip.id || (c.uri === clip.uri && !c.heard && c.from >= heard.from && c.to <= heard.to) ? { ...c, heard } : c)) };
}

/** Words without times (the exact service did not answer): spread over the speech by their length. */
export function spread(text: string, seconds: number): Word[] {
  const words = text.split(/\s+/).filter(Boolean);
  const all = words.reduce((n, w) => n + w.length + 1, 0);
  let t = 0;
  return words.map((w) => {
    const s = t;
    t += ((w.length + 1) / all) * seconds;
    return { t: w, s: r3(s), e: r3(t) };
  });
}

export interface ListenDeps {
  /** The sound of a part of a file as a WAV (base64), or null when there is none in it. */
  sound: (uri: string, from: number, to: number) => Promise<string | null>;
  words: (wav: string) => Promise<{ text: string; words: Array<{ text: string; start: number; end: number }> | null }>;
  /** A clip's words are known now. */
  heard: (clip: Clip, heard: NonNullable<Clip['heard']>) => void;
  progress?: (done: number, of: number) => void;
  stopped?: () => boolean;
}

/** Listens to every clip whose words are not known yet. Each clip is kept as soon as it is done. */
export async function listen(r: Reel, d: ListenDeps): Promise<void> {
  const done: Array<{ uri: string; from: number; to: number }> = [];
  const todo = unheard(r);
  const of = todo.reduce((n, c) => n + pieces(c).length, 0);
  let n = 0;
  for (const c of todo) {
    // Cut from a part that was just listened to: its words are there already.
    const parts = pieces(c);
    if (done.some((x) => x.uri === c.uri && c.from >= x.from && c.to <= x.to)) {
      n += parts.length;
      continue;
    }
    const words: Word[] = [];
    for (const p of parts) {
      if (d.stopped?.()) return;
      d.progress?.(n++, of);
      const wav = await d.sound(c.uri, p.from, p.to);
      if (!wav) continue;
      const got = await d.words(wav);
      const timed = got.words ? got.words.map((w) => ({ t: w.text, s: w.start, e: w.end })) : spread(got.text, p.to - p.from);
      words.push(...timed.map((w) => ({ t: w.t, s: r3(p.from + w.s), e: r3(p.from + w.e) })));
    }
    if (d.stopped?.()) return;
    done.push({ uri: c.uri, from: c.from, to: c.to });
    d.heard(c, { from: c.from, to: c.to, words });
  }
}

export interface CaptionLine {
  clipId: string;
  /** Its words: `first` is the first one's place in the clip's `heard.words`. */
  first: number;
  words: Word[];
  /** On the finished video's timeline. */
  start: number;
  end: number;
  /** When each word starts there. */
  at: number[];
}

const LINE = { bold: { words: 3, chars: 18 }, clean: { words: 8, chars: 34 }, box: { words: 6, chars: 28 } } as const;

/** The spoken words in short lines, each inside its own clip and never over the next one. */
export function captionLines(r: Reel): CaptionLine[] {
  if (!r.captions) return [];
  const limit = LINE[r.captions.style];
  const s = starts(r);
  const lines: CaptionLine[] = [];
  r.clips.forEach((c, i) => {
    if (!c.heard || c.volume <= 0) return;
    const time = (t: number) => s[i]! + (clamp(t, c.from, c.to) - c.from) / c.speed;
    let cur: CaptionLine | null = null;
    c.heard.words.forEach((w, k) => {
      const mid = (w.s + w.e) / 2;
      if (mid < c.from || mid >= c.to) return;
      const prev = cur?.words.at(-1);
      const long = cur && (cur.words.length >= limit.words || cur.words.reduce((n, x) => n + x.t.length + 1, 0) + w.t.length > limit.chars);
      if (!cur || !prev || long || w.s - prev.e > 0.6 || /[.!?]$/.test(prev.t)) {
        cur = { clipId: c.id, first: k, words: [], start: time(w.s), end: 0, at: [] };
        lines.push(cur);
      }
      cur.words.push(w);
      cur.at.push(time(w.s));
      cur.end = time(w.e);
    });
    // A line stays a moment after its last word, but never into the next clip.
    const end = s[i]! + clipSeconds(c);
    for (const l of lines) if (l.clipId === c.id) l.end = Math.min(l.end + 0.35, end);
  });
  lines.forEach((l, i) => {
    const next = lines[i + 1];
    if (next && l.end > next.start) l.end = Math.max(l.start, next.start);
  });
  return lines.filter((l) => l.end > l.start);
}

/** Corrects a line's words. The same number of words keep their times; otherwise they share the line's time. */
export function fixLine(r: Reel, line: CaptionLine, text: string): Reel {
  const said = text.split(/\s+/).filter(Boolean);
  const from = line.words[0]!.s;
  const to = line.words.at(-1)!.e;
  if (!said.length) return r;
  const words = said.length === line.words.length ? line.words.map((w, i) => ({ ...w, t: said[i]! })) : spread(said.join(' '), to - from).map((w) => ({ t: w.t, s: r3(from + w.s), e: r3(from + w.e) }));
  const source = r.clips.find((c) => c.id === line.clipId)?.heard;
  // Clips cut from the same recording share its words: a fix is made in all of them.
  return { ...r, clips: r.clips.map((c) => (source && c.heard === source ? { ...c, heard: { ...source, words: [...source.words.slice(0, line.first), ...words, ...source.words.slice(line.first + line.words.length)] } } : c)) };
}

// -- what is drawn ----------------------------------------------------------------------------------

/** Every moment with words on the picture: titles, and one card per spoken word (it lights up). */
export function cardsOf(r: Reel): TextCard[] {
  const total = totalSeconds(r);
  const plain = { hlFrom: 0, hlTo: 0, hlColor: HIGHLIGHT };
  const cards: TextCard[] = r.texts.filter((t) => t.text.trim() && t.end > t.start).map((t) => ({ start: t.start, end: Math.min(t.end, total), text: t.text.trim(), y: t.y, size: t.size, color: t.color, box: t.box, outline: false, ...plain }));
  const cap = r.captions;
  if (!cap) return cards;
  for (const l of captionLines(r)) {
    const upper = cap.style === 'bold';
    const words = l.words.map((w) => (upper ? w.t.toUpperCase() : w.t));
    const base = { text: words.join(' '), y: cap.y, size: cap.style === 'bold' ? 8.5 : 5.5, color: '#ffffff', box: cap.style === 'box', outline: cap.style !== 'box' };
    if (cap.style !== 'bold') {
      cards.push({ start: r3(l.start), end: r3(l.end), ...base, ...plain });
      continue;
    }
    let char = 0;
    words.forEach((w, i) => {
      const start = i === 0 ? l.start : l.at[i]!;
      const end = i === words.length - 1 ? l.end : l.at[i + 1]!;
      if (end > start) cards.push({ start: r3(start), end: r3(end), ...base, hlFrom: char, hlTo: char + w.length, hlColor: HIGHLIGHT });
      char += w.length + 1;
    });
  }
  return cards.sort((a, b) => a.start - b.start);
}

export const cardsAt = (cards: TextCard[], time: number): TextCard[] => cards.filter((c) => c.start <= time + 1e-6 && time < c.end - 1e-6);

export const SHAPES: Record<Shape, { label: string; w: number; h: number }> = {
  '9:16': { label: 'Reel', w: 1080, h: 1920 },
  '1:1': { label: 'Square', w: 1080, h: 1080 },
  '16:9': { label: 'Wide', w: 1920, h: 1080 },
};

/** The whole video as the phone's video maker takes it. */
export function exportSpec(r: Reel, o: { out: string; font: string | null; smaller?: boolean }) {
  if (!r.clips.length) throw new Error('Add a clip first.');
  const k = o.smaller ? 2 / 3 : 1;
  const { w, h } = SHAPES[r.shape];
  return {
    width: w * k,
    height: h * k,
    clips: r.clips.map((c) => ({ uri: c.uri, photo: c.kind === 'photo', fromMs: Math.round(c.from * 1000), toMs: Math.round(c.to * 1000), speed: c.speed, volume: c.hasSound ? c.volume : 0, fill: c.fit === 'fill' })),
    music: r.music ? { uri: r.music.uri, fromMs: Math.round(r.music.from * 1000), volume: r.music.volume } : null,
    cards: cardsOf(r),
    font: o.font,
    out: o.out,
  };
}
export type ExportSpec = ReturnType<typeof exportSpec>;

/** 75 → "1:15". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A reel kept on the phone, read back (null when it is not one). */
export function parseReels(json: string | null): Reel[] {
  try {
    const all = JSON.parse(json ?? '[]') as Reel[];
    return Array.isArray(all) ? all.filter((r) => r && typeof r.id === 'string' && Array.isArray(r.clips) && Array.isArray(r.texts) && r.shape in SHAPES) : [];
  } catch {
    return [];
  }
}
