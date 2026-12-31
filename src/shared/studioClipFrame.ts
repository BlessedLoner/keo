/**
 * Framing for clips cut from a long video: a wide video in a tall frame shows about a third of the
 * picture, so Keo chooses which third. It finds the people in the frames (on this PC), keeps the
 * camera still while they stay in the middle, glides when they move away, and jumps (a clean cut)
 * when the shot changes or another person starts talking. Pure rules, no pictures here.
 */

export interface Person {
  /** The box around them, as fractions of the picture. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** The middle of their head, across. */
  head: number;
  /** The share of the picture they cover. */
  size: number;
  /** How much their head moves between two close frames (0–255); set when there are several people. */
  move?: number;
}

export interface PeopleSample {
  t: number;
  /** Colour fingerprint of the frame (see placedColours; only the colours when nobody is looked for). */
  sig: number[];
  /** The people in it; null: not looked at. */
  people: Person[] | null;
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const r3 = (v: number) => Math.round(v * 1e3) / 1e3;

/** The separate people in a person mask (confidence 0–1 per pixel). */
export function peopleFromMask(conf: ArrayLike<number>, w: number, h: number): Person[] {
  const label = new Int32Array(w * h);
  const out: Person[] = [];
  const stack: number[] = [];
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    if (label[i] || !(conf[i]! > 0.5)) continue;
    n++;
    label[i] = n;
    stack.push(i);
    const cells: number[] = [];
    while (stack.length) {
      const c = stack.pop()!;
      cells.push(c);
      const x = c % w;
      for (const d of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, c - w, c + w])
        if (d >= 0 && d < w * h && !label[d] && conf[d]! > 0.5) {
          label[d] = n;
          stack.push(d);
        }
    }
    // Specks are not people.
    if (cells.length < w * h * 0.012) continue;
    for (const part of apart(cells, w, h)) if (part.length >= w * h * 0.01) out.push(boxOf(part, w, h));
  }
  return out.sort((a, b) => b.size - a.size).slice(0, 6);
}

/** Two people whose shoulders touch are one patch: parted at the dip between their heads. */
function apart(cells: number[], w: number, h: number): number[][] {
  const top = new Array<number>(w).fill(h);
  let bottom = 0;
  for (const c of cells) {
    const x = c % w;
    const y = (c - x) / w;
    if (y < top[x]!) top[x] = y;
    if (y > bottom) bottom = y;
  }
  const xs = top.map((y, x) => (y < h ? x : -1)).filter((x) => x >= 0);
  const left = xs[0]!;
  const right = xs.at(-1)!;
  if (right - left < w * 0.35) return [cells];
  const tall = (x: number) => bottom - top[x]!;
  let best: { at: number; depth: number } | null = null;
  // The highest point on each side of every column, against the column itself.
  const L = new Array<number>(w).fill(0);
  const R = new Array<number>(w).fill(0);
  for (let x = left; x <= right; x++) L[x] = Math.max(L[x - 1] ?? 0, top[x]! < h ? tall(x) : 0);
  for (let x = right; x >= left; x--) R[x] = Math.max(R[x + 1] ?? 0, top[x]! < h ? tall(x) : 0);
  for (let x = left + Math.round(w * 0.12); x <= right - Math.round(w * 0.12); x++) {
    const here = top[x]! < h ? tall(x) : 0;
    const depth = Math.min(L[x]!, R[x]!) - here;
    if (depth > Math.max(L[x]!, R[x]!) * 0.22 && (!best || depth > best.depth)) best = { at: x, depth };
  }
  if (!best) return [cells];
  const at = best.at;
  return [cells.filter((c) => c % w < at), cells.filter((c) => c % w >= at)].filter((x) => x.length);
}

function boxOf(cells: number[], w: number, h: number): Person {
  let x0 = w;
  let x1 = 0;
  let y0 = h;
  let y1 = 0;
  for (const c of cells) {
    const x = c % w;
    const y = (c - x) / w;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  // The head: the middle of the top quarter.
  const limit = y0 + (y1 - y0) * 0.25;
  let sum = 0;
  let count = 0;
  for (const c of cells) {
    const x = c % w;
    if ((c - x) / w <= limit) {
      sum += x;
      count++;
    }
  }
  return { x0: r4(x0 / w), y0: r4(y0 / h), x1: r4((x1 + 1) / w), y1: r4((y1 + 1) / h), head: r4((count ? sum / count + 0.5 : (x0 + x1 + 1) / 2) / w), size: r4(cells.length / (w * h)) };
}

/** How much the head of a person changes between two grey frames (the mean difference, 0–255). */
export function headMotion(a: ArrayLike<number>, b: ArrayLike<number>, w: number, h: number, p: Person): number {
  const half = Math.max(0.02, (p.x1 - p.x0) * 0.25);
  const xa = Math.max(0, Math.floor((p.head - half) * w));
  const xb = Math.min(w, Math.ceil((p.head + half) * w));
  const ya = Math.max(0, Math.floor(p.y0 * h));
  const yb = Math.min(h, Math.ceil((p.y0 + (p.y1 - p.y0) * 0.35) * h));
  let sum = 0;
  let n = 0;
  for (let y = ya; y < yb; y++)
    for (let x = xa; x < xb; x++) {
      sum += Math.abs(a[y * w + x]! - b[y * w + x]!);
      n++;
    }
  return n ? r3(sum / n) : 0;
}

/** A stretch of the clip with one framing (seconds into the file). */
export interface FrameShot {
  from: number;
  to: number;
  /**
   * follow: the frame is filled and the camera is on the subject; whole: the whole picture over a blurred
   * copy; duo: two people too far apart for one frame, one above the other.
   */
  mode: 'follow' | 'whole' | 'duo';
  /** Where the subject's middle is across the picture, over time (one point: the camera stays still). */
  path: Array<{ t: number; x: number }>;
  /** whole: how much closer the camera goes to the group, and the group's middle across the picture. */
  near?: { zoom: number; x: number };
  /** duo: the part of the picture around each of them (left, right), in fractions of it. */
  pair?: [PartBox, PartBox];
}

export interface PartBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** How far the subject may drift from the middle before the camera moves (share of the picture's width). */
const DEAD_ZONE = 0.055;
/** Someone else must be the busier one for this long before the camera cuts to them. */
const SPEAKER_SECONDS = 1.6;

/**
 * The framing of from–to: one entry per shot (or per speaker, when two people are too far apart to
 * both be in the frame). `view` is the share of the picture's width the frame shows. `duo`: two people
 * may be shown one above the other; its number is a half's width over its height, both as shares of
 * the picture (so 0.63 for a wide video in a tall frame).
 */
export function planFraming(samples: PeopleSample[], cuts: number[], from: number, to: number, view: number, o: { duo?: number } = {}): FrameShot[] {
  const edges = [from, ...cuts.filter((c) => c > from + 0.25 && c < to - 0.25).sort((a, b) => a - b), to];
  const out: FrameShot[] = [];
  for (let i = 1; i < edges.length; i++) {
    const a = edges[i - 1]!;
    const b = edges[i]!;
    if (b - a < 0.2) {
      if (out.length) out.at(-1)!.to = b;
      continue;
    }
    // A speck far away (a bag, a piece of furniture) is not someone to follow; a row of small people is.
    const looked = samples.filter((s) => s.people && s.t >= a - 0.01 && s.t < b - 0.01);
    const seen = looked.map((s) => (s.people!.length < 3 ? { ...s, people: s.people!.filter((p) => p.size >= SPECK) } : s));
    const withPeople = seen.filter((s) => s.people!.length);
    // Mostly no one in the shot (a screen, a game, a view): all of it stays visible.
    if (!seen.length || withPeople.length < seen.length * 0.45) {
      out.push(whole(looked, a, b));
      continue;
    }
    const group = asGroup(withPeople, view);
    if (group) {
      out.push(whole(looked, a, b));
      continue;
    }
    const pair = o.duo && b - a >= DUO_SECONDS ? asPair(withPeople, view, o.duo) : null;
    if (pair) {
      out.push({ from: a, to: b, mode: 'duo', path: [{ t: a, x: 0.5 }], pair });
      continue;
    }
    // Where the camera went on to someone else, the part before may have had no one to follow after all.
    for (const shot of onSubject(withPeople, a, b, view)) {
      const mine = seen.filter((s) => s.t >= shot.from - 0.01 && s.t < shot.to - 0.01);
      out.push(mine.length > 2 && mine.filter((s) => s.people!.length).length < mine.length * 0.45 ? whole(looked, shot.from, shot.to) : shot);
    }
  }
  return out;
}

/** The whole picture, as close as the people in it allow (a small strip in a tall frame shows little). */
function whole(samples: PeopleSample[], from: number, to: number): FrameShot {
  const near = closer(samples.filter((s) => s.t >= from - 0.01 && s.t < to - 0.01));
  return { from, to, mode: 'whole', path: [{ t: from, x: 0.5 }], ...(near ? { near } : {}) };
}

/** How close the camera can go with everyone who counts still in the picture. Null: no one is there. */
function closer(samples: PeopleSample[]): { zoom: number; x: number } | null {
  const rows = samples.flatMap((s) => {
    const most = Math.max(0, ...s.people!.map((p) => p.size));
    const list = s.people!.filter((p) => p.size >= most * 0.4);
    return list.length ? [{ left: Math.min(...list.map((p) => p.x0)), right: Math.max(...list.map((p) => p.x1)) }] : [];
  });
  if (rows.length < Math.max(1, samples.length * 0.3)) return null;
  const left = Math.max(0, middle(rows.map((r) => r.left)) - 0.03);
  const right = Math.min(1, middle(rows.map((r) => r.right)) + 0.03);
  const zoom = Math.max(1, Math.min(CLOSEST, 1 / (right - left)));
  return zoom > 1.02 ? { zoom: r3(zoom), x: r4((left + right) / 2) } : null;
}
/** A picture shown whole is never brought closer than this. */
const CLOSEST = 1.7;

/** Smaller than this share of the picture is not someone to follow. */
const SPECK = 0.02;
/** A shot shorter than this is not worth splitting the frame for. */
const DUO_SECONDS = 1.8;

const middle = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;

/** The people who count in a moment: not the small ones far behind. */
function mainPeople(s: PeopleSample): Person[] {
  const most = Math.max(...s.people!.map((p) => p.size));
  return s.people!.filter((p) => p.size >= most * 0.3);
}

/** A row of small people wider than the frame (three or more): nobody is picked out. */
function asGroup(samples: PeopleSample[], view: number): boolean {
  const rows = samples.filter((s) => {
    const heads = s.people!.map((p) => p.head);
    return heads.length >= 3 && Math.max(...s.people!.map((p) => p.x1 - p.x0)) < 0.24 && Math.max(...heads) - Math.min(...heads) > view * 1.1;
  });
  return rows.length >= samples.length * 0.6;
}

/** Two people who stay where they are, too far apart for one frame: the part of the picture around each. */
function asPair(samples: PeopleSample[], view: number, ratio: number): [PartBox, PartBox] | null {
  const twos = samples.flatMap((s) => {
    const p = mainPeople(s);
    if (p.length !== 2 || Math.min(p[0]!.size, p[1]!.size) < Math.max(p[0]!.size, p[1]!.size) * 0.4) return [];
    const [l, r] = p[0]!.head < p[1]!.head ? [p[0]!, p[1]!] : [p[1]!, p[0]!];
    return r.head - l.head > view * 0.75 ? [[l, r] as const] : [];
  });
  if (twos.length < Math.max(2, samples.length * 0.7)) return null;
  const spots = [0, 1].map((i) => {
    const all = twos.map((t) => t[i]!);
    const x = middle(all.map((p) => p.head));
    return {
      x,
      // Someone walking about is followed, not boxed in.
      calm: all.filter((p) => Math.abs(p.head - x) < 0.08).length >= all.length * 0.8,
      y: middle(all.map((p) => p.y0 + (p.y1 - p.y0) * 0.15)),
    };
  });
  const [l, r] = [spots[0]!, spots[1]!];
  if (!l.calm || !r.calm) return null;
  // Neither half shows the other person: each stays on its side of the line between them.
  const between = (l.x + r.x) / 2;
  // A video that is split down the middle itself has a line there: neither half comes near it.
  const centred = Math.abs(between - 0.5) < 0.12;
  const [left, right] = centred ? [0.488, 0.512] : [between, between];
  // The same size for both, as much of the height as their side of the picture allows.
  const wide = Math.min(left, 1 - right, ratio);
  const high = wide / ratio;
  const box = (p: { x: number; y: number }, from: number, to: number): PartBox => {
    const x0 = Math.max(from, Math.min(to - wide, p.x - wide / 2));
    const y0 = Math.max(0, Math.min(1 - high, p.y - high * 0.42));
    return { x0: r4(x0), y0: r4(y0), x1: r4(x0 + wide), y1: r4(y0 + high) };
  };
  // Someone near the edge leaves too narrow a strip: closer than this it goes soft.
  return high >= 0.56 ? [box(l, 0, left), box(r, right, 1)] : null;
}

/** The camera on the people of one shot. */
function onSubject(samples: PeopleSample[], from: number, to: number, view: number): FrameShot[] {
  type Point = { t: number; x: number };
  const points: Point[] = [];
  const jumps: number[] = [];
  let on = -1;
  let other: { x: number; since: number } | null = null;
  for (const s of samples) {
    const big = mainPeople(s);
    const xs = big.map((p) => p.head);
    // Everyone fits in the frame together: keep them all.
    if (Math.max(...xs) - Math.min(...xs) <= view * 0.62) {
      const x = (Math.max(...xs) + Math.min(...xs)) / 2;
      if (on >= 0 && Math.abs(x - on) > view * 0.75) jumps.push(s.t);
      on = x;
      other = null;
      points.push({ t: s.t, x });
      continue;
    }
    const near = on >= 0 ? big.reduce((m, p) => (Math.abs(p.head - on) < Math.abs(m.head - on) ? p : m)) : null;
    const busy = big.reduce((m, p) => ((p.move ?? 0) > (m.move ?? 0) ? p : m));
    if (!near || Math.abs(near.head - on) > view * 0.75) {
      if (on >= 0) jumps.push(s.t);
      on = near && !(busy.move ?? 0) ? near.head : busy.head;
      other = null;
    } else if (busy !== near && (busy.move ?? 0) > (near.move ?? 0) * 1.35 + 0.4) {
      // Someone else moves more: the camera goes to them once it lasts (they are the one talking).
      if (!other || Math.abs(other.x - busy.head) > 0.15) other = { x: busy.head, since: s.t };
      other.x = busy.head;
      if (s.t - other.since >= SPEAKER_SECONDS) {
        jumps.push(other.since);
        for (let k = points.length - 1; k >= 0 && points[k]!.t >= other.since; k--) points[k]!.x = busy.head;
        on = busy.head;
        other = null;
      } else on = near.head;
    } else {
      other = null;
      on = near.head;
    }
    points.push({ t: s.t, x: on });
  }
  const edges = [from, ...jumps.filter((j) => j > from + 0.4 && j < to - 0.4), to];
  const out: FrameShot[] = [];
  for (let i = 1; i < edges.length; i++) {
    const a = edges[i - 1]!;
    const b = edges[i]!;
    if (b - a < 0.3) {
      if (out.length) out.at(-1)!.to = b;
      continue;
    }
    const mine = points.filter((p) => p.t >= a - 0.01 && p.t < b - 0.01);
    out.push({ from: a, to: b, mode: 'follow', path: steady(mine.length ? mine : [{ t: a, x: points.at(-1)?.x ?? 0.5 }], a) });
  }
  return out;
}

/** The camera's moves: still inside the dead zone, then one glide to where the subject went. */
function steady(points: Array<{ t: number; x: number }>, start: number): Array<{ t: number; x: number }> {
  // One odd frame (a hand, a passer-by) does not move the camera: the median of three.
  const smooth = points.map((p, i) => {
    const three = [points[i - 1]?.x ?? p.x, p.x, points[i + 1]?.x ?? p.x].sort((a, b) => a - b);
    return { t: p.t, x: three[1]! };
  });
  const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;
  // A short shot of someone on the move: the camera goes with them from its first frame to its last.
  const [first, last] = [points[0]!, points.at(-1)!];
  if (points.length > 1 && points.length <= 4 && Math.abs(last.x - first.x) > DEAD_ZONE && points.every((p, i) => !i || (p.x - points[i - 1]!.x) * (last.x - first.x) >= 0))
    return [{ t: start, x: r4(first.x) }, { t: r3(Math.max(start + 0.2, last.t)), x: r4(last.x) }];
  let at = median(smooth.filter((p) => p.t <= smooth[0]!.t + 1.5).map((p) => p.x));
  const path = [{ t: start, x: r4(at) }];
  for (let i = 0; i < smooth.length; i++) {
    if (Math.abs(smooth[i]!.x - at) <= DEAD_ZONE) continue;
    // Away from the middle for a second: glide there, over about 0.7 s, starting a moment before.
    const ahead = smooth.filter((p) => p.t >= smooth[i]!.t && p.t <= smooth[i]!.t + 1);
    if (ahead.length < 2 || !ahead.every((p) => Math.abs(p.x - at) > DEAD_ZONE)) continue;
    const next = median(ahead.map((p) => p.x));
    const t0 = Math.max(path.at(-1)!.t + 0.05, smooth[i]!.t - 0.3);
    path.push({ t: r3(t0), x: r4(at) }, { t: r3(t0 + 0.7), x: r4(next) });
    at = next;
    while (i + 1 < smooth.length && smooth[i + 1]!.t < t0 + 0.7) i++;
  }
  return path;
}

/**
 * The clip's place across the frame that puts the subject (0–1 across the picture) in the middle,
 * as far as the picture reaches: `view` is the share of the picture's width the frame shows.
 */
export function placeFor(subject: number, view: number): number {
  const spare = Math.max(0, (1 / view - 1) / 2);
  return r4(0.5 + Math.max(-spare, Math.min(spare, (0.5 - subject) / view)));
}
