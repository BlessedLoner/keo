/**
 * Drawing on a canvas bigger than the screen: the canvas is split into sections that each fit in
 * the view, and every stroke is cut at the section edges, so each part is drawn while its section
 * is scrolled into view.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Pt = [number, number];

/**
 * Sections of at most `tw`×`th` covering a `cw`×`ch` canvas, in a back-and-forth order (row by
 * row, alternating direction) so the view moves as little as possible between them.
 */
export function tileGrid(cw: number, ch: number, tw: number, th: number): Rect[] {
  const cols = Math.max(1, Math.ceil(cw / Math.max(1, tw)));
  const rows = Math.max(1, Math.ceil(ch / Math.max(1, th)));
  // Even sizes: no thin sliver of a section at the end.
  const w = Math.ceil(cw / cols);
  const h = Math.ceil(ch / rows);
  const out: Rect[] = [];
  for (let r = 0; r < rows; r++)
    for (let k = 0; k < cols; k++) {
      const c = r % 2 ? cols - 1 - k : k;
      const x = c * w;
      const y = r * h;
      out.push({ x, y, w: Math.min(w, cw - x), h: Math.min(h, ch - y) });
    }
  return out;
}

/** The part of segment a→b inside `r` (edges included), or null (Liang–Barsky). */
function clipSegment(a: Pt, b: Pt, r: Rect): [Pt, Pt] | null {
  const [x0, y0] = a;
  const dx = b[0] - x0;
  const dy = b[1] - y0;
  let t0 = 0;
  let t1 = 1;
  const edges: Array<[number, number]> = [
    [-dx, x0 - r.x],
    [dx, r.x + r.w - 1 - x0],
    [-dy, y0 - r.y],
    [dy, r.y + r.h - 1 - y0],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return null;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return null;
      if (t < t1) t1 = t;
    }
  }
  return [
    [x0 + dx * t0, y0 + dy * t0],
    [x0 + dx * t1, y0 + dy * t1],
  ];
}

/**
 * The parts of each stroke inside `r`: a stroke that leaves the section and comes back becomes
 * two strokes, so the pen is never dragged across the part that is not in view.
 */
export function clipStrokes(list: Pt[][], r: Rect): Pt[][] {
  const out: Pt[][] = [];
  const near = (p: Pt, q: Pt) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
  for (const st of list) {
    if (st.length === 1) {
      const [x, y] = st[0]!;
      if (x >= r.x && x <= r.x + r.w - 1 && y >= r.y && y <= r.y + r.h - 1) out.push([st[0]!]);
      continue;
    }
    let cur: Pt[] | null = null;
    for (let k = 0; k + 1 < st.length; k++) {
      const seg = clipSegment(st[k]!, st[k + 1]!, r);
      if (!seg) {
        cur = null;
        continue;
      }
      if (cur && near(cur[cur.length - 1]!, seg[0])) cur.push(seg[1]);
      else {
        cur = [seg[0], seg[1]];
        out.push(cur);
      }
      // Left the section at this segment's end: the next part is a new stroke.
      if (!near(seg[1], st[k + 1]!)) cur = null;
    }
  }
  return out;
}
