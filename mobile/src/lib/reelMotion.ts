/**
 * How things move in the quick video editor: the camera moves inside a clip, the change from one clip
 * to the next, the looks (colours), and words coming in and going out.
 *
 * All of it becomes plain lists of numbers over time ("keys"). The preview and the phone's video maker
 * (modules/keo-video) only draw straight lines between those numbers, so both show the same thing.
 */

// -- the picture --------------------------------------------------------------------------------------

export const MOVES = {
  none: 'Still',
  in: 'Slow zoom in',
  out: 'Slow zoom out',
  left: 'Glide left',
  right: 'Glide right',
  punch: 'Punch in',
  pulse: 'Pulse on the beat',
  handheld: 'Handheld',
} as const;
export type Move = keyof typeof MOVES;

/** The change into the next clip. It uses the end of one and the start of the next: no clip gets shorter. */
export const JOINS = {
  cut: 'Cut',
  zoom: 'Zoom',
  whip: 'Whip',
  whipup: 'Whip up',
  spin: 'Spin',
  flash: 'Flash',
  fade: 'Fade to black',
  blur: 'Blur',
  glitch: 'Glitch',
} as const;
export type Join = keyof typeof JOINS;

/** Half of the change is in each clip (seconds). */
export const JOIN_HALF: Record<Join, number> = { cut: 0, zoom: 0.2, whip: 0.16, whipup: 0.16, spin: 0.22, flash: 0.16, fade: 0.3, blur: 0.24, glitch: 0.15 };

/** The sound that goes with a change (the user can turn these off). */
export const JOIN_SOUND: Record<Join, string | null> = { cut: null, zoom: 'whoosh', whip: 'swipe', whipup: 'swipe', spin: 'whoosh', flash: 'shutter', fade: null, blur: null, glitch: 'glitch' };

/**
 * What the picture does at a moment. Sizes are parts of the frame: x 0.5 is half a frame to the right.
 * light: 1 is normal, 0 black, 2 white. blur: 0–1. split: colours pulled apart, 0–1.
 */
export interface Pose {
  zoom: number;
  x: number;
  y: number;
  turn: number;
  blur: number;
  light: number;
  split: number;
}
export const POSE_KEYS = ['zoom', 'x', 'y', 'turn', 'blur', 'light', 'split'] as const;
/** One key is its time (seconds into the clip as it plays) and these numbers. */
export const POSE_SIZE = 1 + POSE_KEYS.length;
export const REST: Pose = { zoom: 1, x: 0, y: 0, turn: 0, blur: 0, light: 1, split: 0 };

const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));
const smooth = (k: number) => k * k * (3 - 2 * k);
const easeOut = (k: number) => 1 - (1 - k) ** 3;

export interface ClipMotion {
  /** How long the clip lasts in the finished video. */
  seconds: number;
  move: Move;
  /** The change into this clip, and out of it. */
  before: Join;
  after: Join;
  /** The beats inside the clip, from its start. */
  beats?: number[] | undefined;
}

/** Half of a change: `k` goes from 0 (nothing yet) to 1 (the very moment of the cut); `side` −1 before it, 1 after. */
function joinPose(join: Join, k: number, side: -1 | 1): Partial<Pose> {
  const fast = k ** 3;
  switch (join) {
    case 'zoom':
      // Rushes in, and the next clip lands from a little too close.
      return side < 0 ? { zoom: 1 + 1.4 * fast, blur: 0.7 * k * k } : { zoom: 1 + 0.55 * fast, blur: 0.5 * k * k };
    case 'whip':
      return { x: side * 0.95 * fast, blur: 0.9 * k * k };
    case 'whipup':
      return { y: side * 0.95 * fast, blur: 0.9 * k * k };
    case 'spin':
      return { turn: -side * 70 * fast, zoom: 1 + 0.45 * k * k, blur: 0.7 * k * k };
    case 'flash':
      return { light: 1 + 0.95 * k * k, zoom: 1 + 0.06 * k };
    case 'fade':
      return { light: 1 - smooth(k) };
    case 'blur':
      return { blur: smooth(k), zoom: 1 + 0.05 * k };
    case 'glitch': {
      // Jumps, not a glide: a new place every few frames.
      const step = Math.floor(k * 5);
      const s = [0, 0.5, -0.8, 0.9, -1, 1][step]!;
      return { x: s * 0.05 * k, split: step ? 0.4 + 0.6 * k : 0, light: step % 2 ? 1.12 : 1 };
    }
    default:
      return {};
  }
}

function movePose(m: ClipMotion, t: number): Partial<Pose> {
  const k = m.seconds > 0 ? clamp(t / m.seconds) : 0;
  // A longer clip moves further, never so far that it looks wrong.
  const far = clamp(0.05 + m.seconds * 0.022, 0.06, 0.2);
  switch (m.move) {
    case 'in':
      return { zoom: 1 + far * k };
    case 'out':
      return { zoom: 1 + far * (1 - k) };
    case 'left':
      return { zoom: 1 + far, x: (far / 2) * (1 - 2 * k) * 0.92 };
    case 'right':
      return { zoom: 1 + far, x: -(far / 2) * (1 - 2 * k) * 0.92 };
    case 'punch': {
      // Steady, then suddenly closer at the middle (on the nearest beat when there is one).
      const mid = m.beats?.length ? m.beats.reduce((a, b) => (Math.abs(b - m.seconds / 2) < Math.abs(a - m.seconds / 2) ? b : a)) : m.seconds / 2;
      return { zoom: t < mid ? 1 : 1 + 0.16 * easeOut(clamp((t - mid) / 0.16)) };
    }
    case 'pulse': {
      const beats = m.beats?.length ? m.beats : Array.from({ length: Math.ceil(m.seconds / 0.5) }, (_, i) => i * 0.5);
      const last = beats.filter((b) => b <= t + 1e-6).at(-1);
      const since = last === undefined ? Infinity : t - last;
      return { zoom: 1.01 + (since < 0.4 ? 0.075 * Math.min(1, since / 0.04) * Math.exp(-since * 9) : 0) };
    }
    case 'handheld':
      return { zoom: 1.06, x: 0.009 * Math.sin(t * 2.1) + 0.005 * Math.sin(t * 4.7 + 1), y: 0.008 * Math.sin(t * 1.7 + 2) + 0.005 * Math.sin(t * 5.3), turn: 0.5 * Math.sin(t * 1.3 + 0.5) };
    default:
      return {};
  }
}

/** What a clip's picture does `t` seconds after it starts. */
export function poseAt(m: ClipMotion, t: number): Pose {
  const p: Pose = { ...REST, ...movePose(m, t) };
  const put = (o: Partial<Pose>) => {
    p.zoom *= o.zoom ?? 1;
    p.light *= o.light ?? 1;
    p.x += o.x ?? 0;
    p.y += o.y ?? 0;
    p.turn += o.turn ?? 0;
    p.blur = Math.max(p.blur, o.blur ?? 0);
    p.split = Math.max(p.split, o.split ?? 0);
  };
  // In a clip shorter than its two halves, each gets its share.
  const room = JOIN_HALF[m.before] + JOIN_HALF[m.after];
  const share = room > m.seconds ? m.seconds / room : 1;
  const into = JOIN_HALF[m.before] * share;
  const out = JOIN_HALF[m.after] * share;
  if (into && t < into) put(joinPose(m.before, clamp(1 - t / into), 1));
  if (out && t > m.seconds - out) put(joinPose(m.after, clamp(1 - (m.seconds - t) / out), -1));
  return p;
}

export const FPS = 30;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** Takes out the keys a straight line between their neighbours already gives. */
function thin(keys: number[][], close: number): number[][] {
  if (keys.length < 3) return keys;
  const keep = new Array<boolean>(keys.length).fill(false);
  keep[0] = keep[keys.length - 1] = true;
  const parts: Array<[number, number]> = [[0, keys.length - 1]];
  while (parts.length) {
    const [a, b] = parts.pop()!;
    let worst = close;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const k = (keys[i]![0]! - keys[a]![0]!) / (keys[b]![0]! - keys[a]![0]!);
      for (let j = 1; j < keys[i]!.length; j++) {
        // Turns are in degrees: a tenth of one is nothing.
        const off = Math.abs(keys[a]![j]! + (keys[b]![j]! - keys[a]![j]!) * k - keys[i]![j]!) / (j === 4 && keys[i]!.length === POSE_SIZE ? 60 : 1);
        if (off > worst) {
          worst = off;
          at = i;
        }
      }
    }
    if (at > 0) {
      keep[at] = true;
      parts.push([a, at], [at, b]);
    }
  }
  return keys.filter((_, i) => keep[i]);
}

/** The clip's whole movement as one flat list (time, zoom, x, y, turn, blur, light, split, time, …). Empty: it is still. */
export function poseKeys(m: ClipMotion): number[] {
  if (m.move === 'none' && m.before === 'cut' && m.after === 'cut') return [];
  const n = Math.max(1, Math.ceil(m.seconds * FPS));
  const keys = Array.from({ length: n + 1 }, (_, i) => {
    const t = Math.min(m.seconds, i / FPS);
    const p = poseAt(m, t);
    return [r4(t), ...POSE_KEYS.map((k) => r4(p[k]))];
  });
  return thin(keys, 0.0015).flat();
}

/** The numbers of a flat list of keys at a time (what the video maker does too: modules/keo-video Keys.kt). */
export function readKeys(flat: number[], size: number, t: number): number[] | null {
  const n = Math.floor(flat.length / size);
  if (!n) return null;
  let i = 0;
  while (i < n - 1 && flat[(i + 1) * size]! <= t) i++;
  const a = i * size;
  if (i === n - 1 || t <= flat[a]!) return flat.slice(a + 1, a + size);
  const b = a + size;
  const k = (t - flat[a]!) / (flat[b]! - flat[a]!);
  return Array.from({ length: size - 1 }, (_, j) => flat[a + 1 + j]! + (flat[b + 1 + j]! - flat[a + 1 + j]!) * k);
}

// -- looks --------------------------------------------------------------------------------------------

/**
 * Colours for a clip, made of the same few steps on the screen and in the video (the CSS filter
 * formulas, in this order): brightness, contrast, saturation, then a thin layer of one colour.
 */
export interface Look {
  label: string;
  brightness: number;
  contrast: number;
  saturate: number;
  tint: string;
  /** How much of the tint, 0–1. */
  wash: number;
}
export const LOOKS = {
  none: { label: 'Original', brightness: 1, contrast: 1, saturate: 1, tint: '#000000', wash: 0 },
  vivid: { label: 'Vivid', brightness: 1.03, contrast: 1.12, saturate: 1.35, tint: '#000000', wash: 0 },
  warm: { label: 'Golden', brightness: 1.05, contrast: 1.04, saturate: 1.12, tint: '#ff9a3c', wash: 0.11 },
  cool: { label: 'Cool', brightness: 1.02, contrast: 1.08, saturate: 0.95, tint: '#2f7bff', wash: 0.1 },
  film: { label: 'Film', brightness: 1.06, contrast: 0.9, saturate: 0.85, tint: '#e8c9a0', wash: 0.09 },
  moody: { label: 'Moody', brightness: 0.9, contrast: 1.2, saturate: 0.75, tint: '#0c3b4a', wash: 0.14 },
  dream: { label: 'Dream', brightness: 1.12, contrast: 0.88, saturate: 1.08, tint: '#ffb3e6', wash: 0.11 },
  night: { label: 'Neon', brightness: 0.98, contrast: 1.18, saturate: 1.4, tint: '#7a2bff', wash: 0.12 },
  mono: { label: 'Black & white', brightness: 1.03, contrast: 1.18, saturate: 0, tint: '#000000', wash: 0 },
} as const satisfies Record<string, Look>;
export type LookId = keyof typeof LOOKS;

export function rgbOf(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
/** A look as the video maker takes it: brightness, contrast, saturation, tint red, green, blue, how much. Empty: none. */
export const lookNumbers = (id: LookId): number[] => {
  const l: Look = LOOKS[id];
  return id === 'none' ? [] : [l.brightness, l.contrast, l.saturate, ...rgbOf(l.tint).map(r4), l.wash];
};

// -- words --------------------------------------------------------------------------------------------

export const TEXT_MOVES = {
  none: 'Still',
  fade: 'Fade',
  pop: 'Pop',
  rise: 'Rise',
  drop: 'Drop',
  slide: 'Slide',
  zoom: 'Slam',
  bounce: 'Bounce',
  type: 'Typewriter',
  words: 'Word by word',
  shake: 'Shake',
  float: 'Float',
} as const;
export type TextMove = keyof typeof TEXT_MOVES;

/** What words do at a moment: x and y in parts of the frame's width and height. */
export interface CardPose {
  alpha: number;
  scale: number;
  x: number;
  y: number;
  turn: number;
}
export const CARD_SIZE = 6;
const STILL: CardPose = { alpha: 1, scale: 1, x: 0, y: 0, turn: 0 };

const back = (k: number) => 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2;
function bounceOut(k: number): number {
  const n = 7.5625;
  const d = 2.75;
  if (k < 1 / d) return n * k * k;
  if (k < 2 / d) return n * (k - 1.5 / d) ** 2 + 0.75;
  if (k < 2.5 / d) return n * (k - 2.25 / d) ** 2 + 0.9375;
  return n * (k - 2.625 / d) ** 2 + 0.984375;
}

/** Words that show for `seconds`, at `t` seconds after they came. */
export function cardPose(move: TextMove, seconds: number, t: number): CardPose {
  if (move === 'none') return STILL;
  // Short words come and go faster.
  const into = Math.min(move === 'bounce' ? 0.55 : 0.3, seconds * 0.35);
  const out = Math.min(0.2, seconds * 0.25);
  const i = into > 0 ? clamp(t / into) : 1;
  const o = out > 0 ? clamp((seconds - t) / out) : 1;
  const p: CardPose = { ...STILL };
  switch (move) {
    case 'pop':
      p.scale = Math.max(0.01, back(i));
      p.alpha = clamp(i * 4);
      break;
    case 'rise':
      p.y = 0.05 * (1 - easeOut(i));
      p.alpha = easeOut(i);
      break;
    case 'drop':
      p.y = -0.07 * (1 - back(i));
      p.alpha = clamp(i * 3);
      break;
    case 'slide':
      p.x = -0.35 * (1 - easeOut(i));
      p.alpha = clamp(i * 2);
      break;
    case 'zoom':
      p.scale = 1 + 1.6 * (1 - easeOut(i));
      p.alpha = clamp(i * 2.2);
      break;
    case 'bounce':
      p.y = -0.22 * (1 - bounceOut(i));
      p.alpha = clamp(i * 5);
      break;
    case 'shake':
      p.alpha = clamp(i * 5);
      p.x = 0.006 * Math.sin(t * 41);
      p.y = 0.004 * Math.sin(t * 53 + 1);
      p.turn = 1.4 * Math.sin(t * 37);
      break;
    case 'float':
      p.alpha = easeOut(i);
      p.y = 0.008 * Math.sin(t * 2.2);
      p.turn = 1.1 * Math.sin(t * 1.6);
      break;
    case 'type':
    case 'words':
      break;
    default:
      p.alpha = i;
  }
  p.alpha *= o;
  if (move === 'pop' || move === 'zoom') p.scale *= 0.85 + 0.15 * o;
  return p;
}

/** The words' whole movement as a flat list (time, alpha, scale, x, y, turn, …). Empty: they are still. */
export function cardKeys(move: TextMove, seconds: number): number[] {
  if (move === 'none') return [];
  const n = Math.max(1, Math.ceil(seconds * FPS));
  const keys = Array.from({ length: n + 1 }, (_, i) => {
    const t = Math.min(seconds, i / FPS);
    const p = cardPose(move, seconds, t);
    return [r4(t), r4(p.alpha), r4(p.scale), r4(p.x), r4(p.y), r4(p.turn)];
  });
  return thin(keys, 0.002).flat();
}

/**
 * Words that appear bit by bit: how many characters show, and from when (seconds after the start).
 * Null when all of them show at once.
 */
export function reveal(move: TextMove, text: string, seconds: number): Array<{ at: number; chars: number }> | null {
  if (move !== 'type' && move !== 'words') return null;
  const ends: number[] = [];
  // Whole characters, so an emoji is never cut in half.
  if (move === 'type') {
    let n = 0;
    for (const ch of text) {
      n += ch.length;
      if (ch.trim()) ends.push(n);
    }
  } else for (const m of text.matchAll(/\S+/g)) ends.push(m.index + m[0].length);
  if (ends.length < 2) return null;
  const each = Math.min(move === 'type' ? 0.055 : 0.28, (seconds * 0.6) / ends.length);
  return ends.map((chars, i) => ({ at: r4(i * each), chars }));
}
