/**
 * Captions that are already burned into a video's picture. A wide video's captions run across all of
 * it, so a tall clip cuts their words in half. Keo finds the strip they sit in (letters that are crisp,
 * brighter than what is around them, all of one colour, and different from moment to moment: a logo or a
 * watermark stays the same and is left alone), and fills the letters in from the picture around them
 * so its own captions can stand there. Pure rules on small copies of the frames; nothing is sent anywhere.
 */

/** Where the old captions are, as fractions of the picture, and what their letters look like. */
export interface OldCaptions {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** The colours of the letters. */
  colours: Array<[number, number, number]>;
}

type Pixels = ArrayLike<number>;
const r3 = (v: number) => Math.round(v * 1e3) / 1e3;
const far = (px: Pixels, i: number, c: readonly number[]) => Math.max(Math.abs(px[i]! - c[0]!), Math.abs(px[i + 1]! - c[1]!), Math.abs(px[i + 2]! - c[2]!));

/** The least (or most) of every pixel's neighbourhood along one direction: 2r+1 wide. */
function sweep(a: Uint8Array, w: number, h: number, r: number, across: boolean, most: boolean): Uint8Array {
  const out = new Uint8Array(a.length);
  const n = across ? w : h;
  const lines = across ? h : w;
  const step = across ? 1 : w;
  const queue = new Int32Array(n);
  for (let l = 0; l < lines; l++) {
    const base = across ? l * w : l;
    let head = 0;
    let tail = 0;
    for (let i = 0; i < n + r; i++) {
      if (i < n) {
        const v = a[base + i * step]!;
        while (tail > head && (most ? a[base + queue[tail - 1]! * step]! <= v : a[base + queue[tail - 1]! * step]! >= v)) tail--;
        queue[tail++] = i;
      }
      const at = i - r;
      if (at < 0) continue;
      while (queue[head]! < at - r) head++;
      out[base + at * step] = a[base + queue[head]! * step]!;
    }
  }
  return out;
}

const widest = (a: Uint8Array, w: number, h: number, r: number) => sweep(sweep(a, w, h, r, true, true), w, h, r, false, true);
const least = (a: Uint8Array, w: number, h: number, r: number) => sweep(sweep(a, w, h, r, true, false), w, h, r, false, false);

/** One strip for both, when they are the same captions (another moment had two rows, or a longer line). */
export function bothStrips(a: OldCaptions, b: OldCaptions | null): OldCaptions {
  if (!b || b.y0 > a.y1 || b.y1 < a.y0) return a;
  const colours = [...a.colours, ...b.colours.filter((c) => a.colours.every((k) => far(k, 0, c) >= 30))].slice(0, 3);
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), colours };
}

/** How much each pixel stands out as a thin bright stroke (0–255): nothing wider than 2r counts. */
export function strokes(px: Pixels, w: number, h: number, r: number): Uint8Array {
  const light = new Uint8Array(w * h);
  const white = new Uint8Array(w * h);
  for (let i = 0, k = 0; i < light.length; i++, k += 4) {
    light[i] = (px[k]! * 77 + px[k + 1]! * 150 + px[k + 2]! * 29) >> 8;
    white[i] = Math.min(px[k]!, px[k + 1]!, px[k + 2]!);
  }
  const a = widest(least(light, w, h, r), w, h, r);
  const b = widest(least(white, w, h, r), w, h, r);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(light[i]! - a[i]!, white[i]! - b[i]!);
  return out;
}

/** Half the widest stroke of a caption's letters, for a picture h pixels high. */
export const strokeRadius = (h: number) => Math.max(3, Math.round(h * 0.016));
/** What counts as a letter once the strip is known: how much it stands out, how near its colour is, and how far around it is filled in too. */
export const LETTERS = { crisp: 40, colour: 70, grown: (tall: number) => Math.max(2, Math.round(tall * 0.011)) };
/** Captions are never more of the picture's height than this. */
const TALLEST = 0.22;
/** A stroke stands out at least this much. */
const CRISP = 60;

/**
 * The strip where the captions of these frames are (small copies of moments spread over the video,
 * all w×h). Null: there are none.
 */
export function findOldCaptions(frames: Pixels[], w: number, h: number): OldCaptions | null {
  if (frames.length < 4) return null;
  const r = strokeRadius(h);
  const marks = frames.map((px) => {
    const s = strokes(px, w, h, r);
    const m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = s[i]! >= CRISP ? 1 : 0;
    return m;
  });
  // What is there most of the time is part of the picture: a logo, a name, a watermark (also one that
  // only stands out now and then, when something dark is behind it).
  for (let i = 0; i < w * h; i++) {
    const f = marks.findIndex((m) => m[i]);
    if (f < 0) continue;
    const c = [frames[f]![i * 4]!, frames[f]![i * 4 + 1]!, frames[f]![i * 4 + 2]!];
    let n = 0;
    let same = 0;
    for (const [g, m] of marks.entries()) {
      n += m[i]!;
      if (far(frames[g]!, i * 4, c) < 28) same++;
    }
    if (Math.max(n, same) > frames.length * 0.6) for (const m of marks) m[i] = 0;
  }
  interface Row {
    frame: number;
    y0: number;
    y1: number;
    x0: number;
    x1: number;
    colour: [number, number, number];
  }
  const rows: Row[] = [];
  for (const [f, m] of marks.entries()) {
    const px = frames[f]!;
    // Lines of pixels with several strokes close beside each other, as in words…
    const apart = w * 0.05;
    const busy = new Array<boolean>(h).fill(false);
    for (let y = 0; y < h; y++) {
      let n = 0;
      let last = -w;
      for (let x = 1; x < w && !busy[y]; x++) {
        if (!m[y * w + x]) continue;
        if (!m[y * w + x - 1]) n = x - last > apart ? 1 : n + 1;
        last = x;
        if (n >= 4) busy[y] = true;
      }
    }
    for (let y = 0; y < h; y++) {
      if (!busy[y]) continue;
      let end = y;
      while (end + 1 < h && (busy[end + 1] || busy[end + 2])) end++;
      const [y0, y1] = [y, end];
      y = end;
      if (y1 - y0 + 1 < h * 0.018 || y1 - y0 + 1 > TALLEST * h) continue;
      // …whose brightest strokes are all of one colour.
      const bins = new Map<number, { n: number; c: [number, number, number] }>();
      let all = 0;
      for (let i = y0 * w; i < (y1 + 1) * w; i++) {
        // The middle of a stroke, not its soft edge.
        if (!m[i] || !m[i - 1] || !m[i + 1]) continue;
        const k = i * 4;
        all++;
        const key = ((px[k]! >> 5) << 6) | ((px[k + 1]! >> 5) << 3) | (px[k + 2]! >> 5);
        const b = bins.get(key) ?? { n: 0, c: [0, 0, 0] };
        b.n++;
        for (let j = 0; j < 3; j++) b.c[j]! += px[k + j]!;
        bins.set(key, b);
      }
      const top = [...bins.values()].sort((a, b) => b.n - a.n)[0];
      if (!top || all < h * 0.1) continue;
      const colour = top.c.map((v) => Math.round(v / top.n)) as Row['colour'];
      if (Math.max(...colour) < 190) continue;
      let same = 0;
      let x0 = w;
      let x1 = 0;
      for (let i = y0 * w; i < (y1 + 1) * w; i++) {
        if (!m[i] || !m[i - 1] || !m[i + 1] || far(px, i * 4, colour) > 30) continue;
        same++;
        x0 = Math.min(x0, i % w);
        x1 = Math.max(x1, i % w);
      }
      if (same < all * 0.6) continue;
      rows.push({ frame: f, y0, y1, x0, x1, colour });
    }
  }
  // The height most frames have words at.
  const count = new Array<number>(h).fill(0);
  for (let y = 0; y < h; y++) count[y] = new Set(rows.filter((x) => y >= x.y0 && y <= x.y1).map((x) => x.frame)).size;
  const peak = count.indexOf(Math.max(...count));
  if (count[peak]! < Math.max(3, frames.length * 0.25)) return null;
  const enough = Math.max(1, frames.length * 0.04);
  const gap = Math.round(h * 0.02);
  const reach = (from: number, dir: 1 | -1) => {
    let last = from;
    for (let y = from; y >= 0 && y < h && Math.abs(y - last) <= gap; y += dir) if (count[y]! >= enough) last = y;
    return last;
  };
  const top = reach(peak, -1);
  const bottom = reach(peak, 1);
  if (bottom - top > TALLEST * h) return null;
  const mine = rows.filter((x) => (x.y0 + x.y1) / 2 >= top && (x.y0 + x.y1) / 2 <= bottom);
  // The colours of the letters: the usual one, and one for a word that stands out.
  const colours: Array<{ c: Row['colour']; n: number }> = [];
  for (const x of mine) {
    const known = colours.find((k) => far(k.c, 0, x.colour) < 30);
    if (known) known.n++;
    else colours.push({ c: x.colour, n: 1 });
  }
  colours.sort((a, b) => b.n - a.n);
  const kept = colours.filter((k) => k.n >= Math.max(2, mine.length * 0.12)).slice(0, 3);
  // Captions are in one colour or two: anything else is just a busy part of the picture.
  if (!kept.length || kept.reduce((n, k) => n + k.n, 0) < mine.length * 0.7) return null;
  const pad = 0.012;
  const across = 0.03;
  return {
    x0: r3(Math.max(0, Math.min(...mine.map((x) => x.x0)) / w - across)),
    x1: r3(Math.min(1, Math.max(...mine.map((x) => x.x1)) / w + across)),
    y0: r3(Math.max(0, top / h - pad)),
    y1: r3(Math.min(1, (bottom + 1) / h + pad)),
    colours: kept.map((k) => k.c),
  };
}

/**
 * The old letters of one frame filled in: the strip (w×h pixels of it, `tall` the height of the whole
 * picture at that size) as a patch to lay over it — see-through everywhere but where letters were.
 * Null: no letters in this frame.
 */
export function clearLetters(px: Pixels, w: number, h: number, tall: number, old: Pick<OldCaptions, 'colours'>): Uint8ClampedArray<ArrayBuffer> | null {
  const r = strokeRadius(tall);
  const s = strokes(px, w, h, r);
  const m = new Uint8Array(w * h);
  let n = 0;
  for (let i = 0; i < m.length; i++) {
    if (s[i]! < LETTERS.crisp) continue;
    for (const c of old.colours)
      if (far(px, i * 4, c) < LETTERS.colour) {
        m[i] = 1;
        n++;
        break;
      }
  }
  if (n < tall * 0.05) return null;
  return fillIn(px, w, h, widest(m, w, h, LETTERS.grown(tall)));
}

/** The masked pixels made from the ones around them: averages of ever larger neighbourhoods. */
function fillIn(px: Pixels, w: number, h: number, mask: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  interface Level {
    w: number;
    h: number;
    c: Float32Array;
    k: Float32Array;
  }
  const first: Level = { w, h, c: new Float32Array(w * h * 3), k: new Float32Array(w * h) };
  for (let i = 0; i < w * h; i++)
    if (!mask[i]) {
      first.k[i] = 1;
      for (let j = 0; j < 3; j++) first.c[i * 3 + j] = px[i * 4 + j]!;
    }
  const levels = [first];
  while (levels.at(-1)!.w > 2 || levels.at(-1)!.h > 2) {
    const a = levels.at(-1)!;
    const b: Level = { w: Math.max(1, (a.w + 1) >> 1), h: Math.max(1, (a.h + 1) >> 1), c: new Float32Array(0), k: new Float32Array(0) };
    b.c = new Float32Array(b.w * b.h * 3);
    b.k = new Float32Array(b.w * b.h);
    for (let y = 0; y < a.h; y++)
      for (let x = 0; x < a.w; x++) {
        const i = y * a.w + x;
        if (!a.k[i]) continue;
        const o = (y >> 1) * b.w + (x >> 1);
        b.k[o]! += a.k[i]!;
        for (let j = 0; j < 3; j++) b.c[o * 3 + j]! += a.c[i * 3 + j]! * a.k[i]!;
      }
    for (let o = 0; o < b.k.length; o++)
      if (b.k[o]) {
        for (let j = 0; j < 3; j++) b.c[o * 3 + j]! /= b.k[o]!;
        b.k[o] = Math.min(1, b.k[o]!);
      }
    levels.push(b);
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const a = levels[l]!;
    const b = levels[l + 1]!;
    for (let y = 0; y < a.h; y++)
      for (let x = 0; x < a.w; x++) {
        const i = y * a.w + x;
        if (a.k[i]) continue;
        const fx = Math.max(0, Math.min(b.w - 1, x / 2 - 0.25));
        const fy = Math.max(0, Math.min(b.h - 1, y / 2 - 0.25));
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const x1 = Math.min(b.w - 1, x0 + 1);
        const y1 = Math.min(b.h - 1, y0 + 1);
        const u = fx - x0;
        const v = fy - y0;
        const p = (y0 * b.w + x0) * 3;
        const q = (y0 * b.w + x1) * 3;
        const r = (y1 * b.w + x0) * 3;
        const s = (y1 * b.w + x1) * 3;
        for (let j = 0; j < 3; j++) a.c[i * 3 + j] = (b.c[p + j]! * (1 - u) + b.c[q + j]! * u) * (1 - v) + (b.c[r + j]! * (1 - u) + b.c[s + j]! * u) * v;
      }
  }
  // Smoothed into the picture around it.
  const c = first.c;
  const holes: number[] = [];
  for (let i = 0; i < w * h; i++) if (mask[i]) holes.push(i);
  for (let pass = 0; pass < 6; pass++)
    for (const i of holes) {
      const x = i % w;
      const l = (x ? i - 1 : i) * 3;
      const r = (x < w - 1 ? i + 1 : i) * 3;
      const u = (i >= w ? i - w : i) * 3;
      const d = (i < w * (h - 1) ? i + w : i) * 3;
      const k = i * 3;
      c[k] = (c[l]! + c[r]! + c[u]! + c[d]!) / 4;
      c[k + 1] = (c[l + 1]! + c[r + 1]! + c[u + 1]! + c[d + 1]!) / 4;
      c[k + 2] = (c[l + 2]! + c[r + 2]! + c[u + 2]! + c[d + 2]!) / 4;
    }
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    out[i * 4] = c[i * 3]!;
    out[i * 4 + 1] = c[i * 3 + 1]!;
    out[i * 4 + 2] = c[i * 3 + 2]!;
    out[i * 4 + 3] = mask[i] ? 255 : 0;
  }
  return out;
}
