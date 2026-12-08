/**
 * Turns a line drawing (dark lines on light paper) into pen strokes Keo can draw with the mouse:
 * the lines are thinned to one pixel, followed end to end, and smoothed, so each line of the
 * picture becomes one stroke (not a double outline around it).
 */

export interface Gray {
  width: number;
  height: number;
  /** Brightness per pixel, row by row: 0 dark … 255 light. */
  data: Uint8Array;
}

/** A stroke as points in the picture's pixels. */
export type Stroke = Array<[number, number]>;

const N8: Array<[number, number]> = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

/** Dark pixels (the lines). Threshold: halfway between the darkest ink and white paper. */
export function inkMask(g: Gray, threshold?: number): Uint8Array {
  let darkest = 255;
  for (const v of g.data) if (v < darkest) darkest = v;
  const t = threshold ?? Math.max(60, Math.min(170, (darkest + 255) / 2));
  const m = new Uint8Array(g.width * g.height);
  for (let k = 0; k < m.length; k++) m[k] = g.data[k]! < t ? 1 : 0;
  return m;
}

/**
 * The inside of solid areas in `m`: pixels whose whole square of radius `r` is set. A line thinner
 * than 2r+1 has no inside; a big dark patch (black hair, a dark coat) does.
 */
export function solidInside(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const sum = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++)
    for (let x = 0, row = 0; x < w; x++) {
      row += m[y * w + x] ? 1 : 0;
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1]! + row;
    }
  const out = new Uint8Array(w * h);
  const full = (2 * r + 1) * (2 * r + 1);
  for (let y = r; y < h - r; y++)
    for (let x = r; x < w - r; x++) {
      const [a, b, c, d] = [y - r, y + r + 1, x - r, x + r + 1];
      if (sum[b * (w + 1) + d]! - sum[a * (w + 1) + d]! - sum[b * (w + 1) + c]! + sum[a * (w + 1) + c]! === full) out[y * w + x] = 1;
    }
  return out;
}

/** Zhang–Suen thinning: every line becomes one pixel wide (in place). */
export function thin(m: Uint8Array, w: number, h: number): Uint8Array {
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : m[y * w + x]!);
  let changed = true;
  const del: number[] = [];
  for (let iter = 0; changed && iter < 100; iter++) {
    changed = false;
    for (const pass of [0, 1]) {
      del.length = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (!m[y * w + x]) continue;
          const p = N8.map(([dx, dy]) => at(x + dx, y + dy)); // p2..p9 clockwise from north
          const b = p.reduce((s, v) => s + v, 0);
          if (b < 2 || b > 6) continue;
          let a = 0;
          for (let k = 0; k < 8; k++) if (!p[k] && p[(k + 1) % 8]) a++;
          if (a !== 1) continue;
          const [p2, , p4, , p6, , p8] = p;
          if (pass === 0 ? p2! * p4! * p6! || p4! * p6! * p8! : p2! * p4! * p8! || p2! * p6! * p8!) continue;
          del.push(y * w + x);
        }
      }
      for (const k of del) m[k] = 0;
      if (del.length) changed = true;
    }
  }
  return m;
}

/** Follows the one-pixel lines into strokes (from line ends first, then closed loops). */
export function traceStrokes(m: Uint8Array, w: number, h: number): Stroke[] {
  const seen = new Uint8Array(w * h);
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && !!m[y * w + x];
  const nbrs = (x: number, y: number): Array<[number, number]> => N8.map(([dx, dy]) => [x + dx, y + dy] as [number, number]).filter(([a, b]) => on(a, b));
  const walk = (sx: number, sy: number): Stroke => {
    const out: Stroke = [[sx, sy]];
    seen[sy * w + sx] = 1;
    let [x, y] = [sx, sy];
    for (;;) {
      // Prefer straight-on neighbours (4-connected) so corners are not cut.
      const next = nbrs(x, y)
        .filter(([a, b]) => !seen[b * w + a])
        .sort((p, q) => Math.abs(p[0] - x) + Math.abs(p[1] - y) - (Math.abs(q[0] - x) + Math.abs(q[1] - y)))[0];
      if (!next) break;
      [x, y] = next;
      seen[y * w + x] = 1;
      out.push([x, y]);
    }
    return out;
  };
  const strokes: Stroke[] = [];
  // Line ends (one neighbour) start open strokes; then whatever is left (loops, junction leftovers).
  for (const ends of [true, false]) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!m[y * w + x] || seen[y * w + x]) continue;
        if (ends && nbrs(x, y).length !== 1) continue;
        const s = walk(x, y);
        // Close a loop when it ends next to where it began.
        const [fx, fy] = s[0]!;
        const [lx, ly] = s[s.length - 1]!;
        if (!ends && s.length > 3 && Math.abs(fx - lx) <= 1 && Math.abs(fy - ly) <= 1) s.push([fx, fy]);
        strokes.push(s);
      }
    }
  }
  return strokes;
}

/** Ramer–Douglas–Peucker: fewer points, same shape (within `eps` pixels). */
export function simplify(s: Stroke, eps: number): Stroke {
  if (s.length < 3) return s;
  // A closed loop (it ends where it began): simplify its two halves, split at the farthest point.
  const [fx, fy] = s[0]!;
  const [lx, ly] = s[s.length - 1]!;
  if (s.length > 4 && Math.abs(fx - lx) <= 1 && Math.abs(fy - ly) <= 1) {
    let far = 1;
    for (let k = 1; k < s.length - 1; k++) if (Math.hypot(s[k]![0] - fx, s[k]![1] - fy) > Math.hypot(s[far]![0] - fx, s[far]![1] - fy)) far = k;
    return [...simplifyOpen(s.slice(0, far + 1), eps), ...simplifyOpen(s.slice(far), eps).slice(1)];
  }
  return simplifyOpen(s, eps);
}

function simplifyOpen(s: Stroke, eps: number): Stroke {
  if (s.length < 3) return s;
  const keep = new Uint8Array(s.length);
  keep[0] = 1;
  keep[s.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, s.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = s[a]!;
    const [bx, by] = s[b]!;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let far = -1;
    let dist = eps;
    for (let k = a + 1; k < b; k++) {
      const [px, py] = s[k]!;
      const d = Math.abs((by - ay) * px - (bx - ax) * py + bx * ay - by * ax) / len;
      if (d > dist) {
        dist = d;
        far = k;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return s.filter((_, k) => keep[k]);
}

/** Chaikin smoothing: rounds the pixel steps of a traced line into a smooth curve (ends kept). */
export function smooth(s: Stroke, rounds = 2): Stroke {
  let pts = s.map(([x, y]) => [x, y] as [number, number]);
  for (let r = 0; r < rounds && pts.length > 2; r++) {
    const closed = pts.length > 3 && pts[0]![0] === pts[pts.length - 1]![0] && pts[0]![1] === pts[pts.length - 1]![1];
    const out: Stroke = closed ? [] : [pts[0]!];
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, ay] = pts[k]!;
      const [bx, by] = pts[k + 1]!;
      out.push([0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by], [0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by]);
    }
    if (closed) out.push(out[0]!);
    else out.push(pts[pts.length - 1]!);
    pts = out;
  }
  return pts;
}

const strokeLength = (s: Stroke) => s.reduce((n, p, k) => (k ? n + Math.hypot(p[0] - s[k - 1]![0], p[1] - s[k - 1]![1]) : 0), 0);

/**
 * A line drawing → strokes on Keo's 0–1000 drawing scale, fitted (keeping its shape) and centred
 * in the drawing area of `aspect` = width / height. Tiny specks are dropped; strokes are ordered
 * so the pen travels little between them.
 */
export function lineArtStrokes(g: Gray, opts: { aspect: number; margin?: number; maxPoints?: number; threshold?: number; outlineSolids?: boolean }): number[][] {
  return lineArtPlan(g, opts).strokes;
}

/** The strokes, and where a point on Keo's 0–1000 scale came from in the picture (pixels). */
export function lineArtPlan(g: Gray, opts: { aspect: number; margin?: number; maxPoints?: number; threshold?: number; outlineSolids?: boolean }): { strokes: number[][]; toPicture: (ux: number, uy: number) => [number, number] } {
  const none = { strokes: [] as number[][], toPicture: (): [number, number] => [-1, -1] };
  const ink = inkMask(g, opts.threshold);
  // The picture's box: all its ink, including dark patches that will not be lines.
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let y = 0; y < g.height; y++)
    for (let x = 0; x < g.width; x++)
      if (ink[y * g.width + x]) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
  if (opts.outlineSolids) {
    // A painted picture: big dark patches (black hair, a dark coat) are painted as a colour, so
    // they are no line at all — not even a rim around them; only the thin lines stay.
    const r = Math.max(3, Math.round(Math.max(g.width, g.height) / 150));
    const inside = solidInside(ink, g.width, g.height, r);
    const W = g.width;
    for (let y = 0; y < g.height; y++)
      for (let x = 0; x < W; x++) {
        if (!inside[y * W + x]) continue;
        for (let yy = Math.max(0, y - r - 1); yy <= Math.min(g.height - 1, y + r + 1); yy++) ink.fill(0, yy * W + Math.max(0, x - r - 1), yy * W + Math.min(W - 1, x + r + 1) + 1);
      }
  }
  const m = thin(ink, g.width, g.height);
  let strokes = traceStrokes(m, g.width, g.height).filter((s) => strokeLength(s) >= Math.max(3, Math.max(g.width, g.height) / 90));
  if (!strokes.length) return none;
  if (!opts.outlineSolids) {
    // Shape box of the lines (specks left out).
    [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const s of strokes)
      for (const [x, y] of s) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
  }
  const bw = Math.max(1, x1 - x0);
  const bh = Math.max(1, y1 - y0);
  // Fit inside the area (0–1000 each way, but the area may not be square).
  const margin = opts.margin ?? 0.08;
  const areaW = 1000 * (1 - 2 * margin);
  const areaH = 1000 * (1 - 2 * margin);
  // One picture pixel in area units, keeping the picture's proportions on screen.
  // A wide canvas (aspect > 1) has longer x units on screen, so x is scaled less than y.
  const sx = Math.min(areaW / bw, areaH / (bh * opts.aspect));
  const sy = sx * opts.aspect;
  const ox = 500 - (bw * sx) / 2;
  const oy = 500 - (bh * sy) / 2;
  // Simplify more if there would be too many points.
  // Smooth first (pixel steps become curves), then drop only points the eye cannot miss.
  const maxPoints = opts.maxPoints ?? 5000;
  const smoothed = strokes.map((s) => smooth(s));
  let eps = 0.35;
  let simple = smoothed.map((s) => simplify(s, eps));
  while (simple.reduce((n, s) => n + s.length, 0) > maxPoints && eps < 6) {
    eps *= 1.4;
    simple = smoothed.map((s) => simplify(s, eps));
  }
  strokes = simple;
  // Nearest stroke next (either way round), starting top-left.
  const left = [...strokes];
  const ordered: Stroke[] = [];
  let pos: [number, number] = [x0, y0];
  while (left.length) {
    let best = 0;
    let flip = false;
    let bd = Infinity;
    left.forEach((s, k) => {
      const a = Math.hypot(s[0]![0] - pos[0], s[0]![1] - pos[1]);
      const b = Math.hypot(s[s.length - 1]![0] - pos[0], s[s.length - 1]![1] - pos[1]);
      if (a < bd) [bd, best, flip] = [a, k, false];
      if (b < bd) [bd, best, flip] = [b, k, true];
    });
    const s = left.splice(best, 1)[0]!;
    const st = flip ? [...s].reverse() : s;
    ordered.push(st);
    pos = st[st.length - 1]!;
  }
  const clamp = (v: number) => Math.max(0, Math.min(1000, Math.round(v)));
  return {
    strokes: ordered.map((s) => (s.length === 1 ? [s[0]!, s[0]!] : s).flatMap(([x, y]) => [clamp(ox + (x - x0) * sx), clamp(oy + (y - y0) * sy)])),
    toPicture: (ux, uy) => [x0 + (ux - ox) / sx, y0 + (uy - oy) / sy],
  };
}
