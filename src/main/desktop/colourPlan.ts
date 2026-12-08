/**
 * Colouring a traced drawing like a painter with a palette: Keo works out exactly which closed
 * areas the drawn lines make on the canvas (its own copy of the lines, pixel for pixel), the colour
 * each area has in the coloured picture, a small palette for them, and a point well inside each
 * area to fill. Areas that are not closed (they would flood the background) are never filled.
 */

import { solidInside } from './lineArt';

export type Rgb = [number, number, number];

/** The drawn lines on the canvas, pixel for pixel (strokes on Keo's 0–1000 scale; Bresenham lines). */
export function rasterize(strokes: number[][], cw: number, ch: number): Uint8Array {
  const ink = new Uint8Array(cw * ch);
  const px = (u: number, size: number) => Math.round((u / 1000) * (size - 1));
  const plot = (x: number, y: number) => {
    if (x >= 0 && y >= 0 && x < cw && y < ch) ink[y * cw + x] = 1;
  };
  for (const s of strokes) {
    let [x0, y0] = [px(s[0]!, cw), px(s[1]!, ch)];
    plot(x0, y0);
    for (let k = 2; k + 1 < s.length; k += 2) {
      const [x1, y1] = [px(s[k]!, cw), px(s[k + 1]!, ch)];
      // Bresenham, as a line between two mouse positions is drawn.
      const dx = Math.abs(x1 - x0);
      const dy = -Math.abs(y1 - y0);
      const sx = x0 < x1 ? 1 : -1;
      const sy = y0 < y1 ? 1 : -1;
      let err = dx + dy;
      let [x, y] = [x0, y0];
      for (;;) {
        plot(x, y);
        if (x === x1 && y === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) {
          err += dy;
          x += sx;
        }
        if (e2 <= dx) {
          err += dx;
          y += sy;
        }
      }
      [x0, y0] = [x1, y1];
    }
  }
  return ink;
}

export interface Region {
  /** A point well inside the area (canvas pixels), where the fill is clicked. */
  seed: [number, number];
  colour: Rgb;
  /** Pixels. */
  area: number;
  /** Index into the palette. */
  paint: number;
}

/**
 * The closed areas between the lines (4-connected, like a paint bucket) with their colour from the
 * picture (`sample` gives the picture's colour at a canvas pixel, or null outside it). The paper
 * around the drawing (any area touching the canvas edge) and near-white areas are left as they are.
 */
export function regions(ink: Uint8Array, cw: number, ch: number, sample: (x: number, y: number) => Rgb | null, opts: { minArea?: number } = {}): Array<Omit<Region, 'paint'>> {
  const minArea = opts.minArea ?? 30;
  const comp = new Int32Array(cw * ch).fill(-1);
  // Distance to the nearest line or edge (city-block), for seeds well inside each area.
  const dist = new Uint16Array(cw * ch);
  const queue = new Int32Array(cw * ch);
  let qh = 0;
  let qt = 0;
  for (let k = 0; k < ink.length; k++) {
    const x = k % cw;
    const y = (k / cw) | 0;
    if (ink[k] || x === 0 || y === 0 || x === cw - 1 || y === ch - 1) {
      dist[k] = ink[k] ? 0 : 1;
      queue[qt++] = k;
    } else dist[k] = 65535;
  }
  while (qh < qt) {
    const k = queue[qh++]!;
    const x = k % cw;
    const y = (k / cw) | 0;
    for (const [nx, ny] of [
      [x + 1, y],
      [x - 1, y],
      [x, y + 1],
      [x, y - 1],
    ] as const) {
      if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
      const n = ny * cw + nx;
      if (dist[n]! > dist[k]! + 1) {
        dist[n] = dist[k]! + 1;
        queue[qt++] = n;
      }
    }
  }
  const out: Array<Omit<Region, 'paint'>> = [];
  let id = 0;
  for (let start = 0; start < ink.length; start++) {
    if (ink[start] || comp[start] !== -1) continue;
    // Flood the area (4-connected).
    let touchesEdge = false;
    let sum: Rgb = [0, 0, 0];
    let seen = 0;
    let best = start;
    qh = 0;
    qt = 0;
    queue[qt++] = start;
    comp[start] = id;
    while (qh < qt) {
      const k = queue[qh++]!;
      const x = k % cw;
      const y = (k / cw) | 0;
      if (x === 0 || y === 0 || x === cw - 1 || y === ch - 1) touchesEdge = true;
      const c = sample(x, y);
      if (c) {
        sum = [sum[0] + c[0], sum[1] + c[1], sum[2] + c[2]];
        seen++;
      }
      if (dist[k]! > dist[best]!) best = k;
      for (const n of [k + 1, k - 1, k + cw, k - cw]) {
        if (n < 0 || n >= ink.length) continue;
        if ((n === k + 1 && x === cw - 1) || (n === k - 1 && x === 0)) continue;
        if (ink[n] || comp[n] !== -1) continue;
        comp[n] = id;
        queue[qt++] = n;
      }
    }
    id++;
    const area = qt;
    if (touchesEdge || area < minArea || !seen || dist[best]! < 2) continue;
    const colour: Rgb = [Math.round(sum[0] / seen), Math.round(sum[1] / seen), Math.round(sum[2] / seen)];
    if (colour[0] > 236 && colour[1] > 236 && colour[2] > 236) continue; // paper white: leave it
    out.push({ seed: [best % cw, (best / cw) | 0], colour, area });
  }
  return out;
}

const d2 = (a: Rgb, b: Rgb) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** A small palette for the areas (k-means, weighted by area), and each area's paint from it. */
export function palette(rs: Array<Omit<Region, 'paint'>>, max = 12): { colours: Rgb[]; regions: Region[] } {
  if (!rs.length) return { colours: [], regions: [] };
  // Start from the biggest area's colour, then the colours farthest from those chosen — weighed by
  // how much of the picture has a colour like it, so a real area (green plants) wins over a few
  // stray pixels (a highlight, screen text).
  const sorted = [...rs].sort((a, b) => b.area - a.area);
  const bin = (c: Rgb) => ((c[0] >> 5) << 6) | ((c[1] >> 5) << 3) | (c[2] >> 5);
  const binArea = new Map<number, number>();
  for (const r of rs) binArea.set(bin(r.colour), (binArea.get(bin(r.colour)) ?? 0) + r.area);
  const centres: Rgb[] = [sorted[0]!.colour];
  while (centres.length < Math.min(max, rs.length)) {
    let far = sorted[0]!;
    let fs = -1;
    for (const r of sorted) {
      let d = Infinity;
      for (const c of centres) d = Math.min(d, d2(c, r.colour));
      if (d < 18 * 18) continue; // close enough to a chosen colour already
      const score = Math.sqrt(d) * Math.sqrt(binArea.get(bin(r.colour))!);
      if (score > fs) [fs, far] = [score, r];
    }
    if (fs < 0) break; // every colour is close to a chosen one
    centres.push(far.colour);
  }
  let assign = rs.map(() => 0);
  for (let iter = 0; iter < 8; iter++) {
    assign = rs.map((r) => centres.reduce((bi, c, i) => (d2(c, r.colour) < d2(centres[bi]!, r.colour) ? i : bi), 0));
    centres.forEach((_, i) => {
      let w = 0;
      let [r0, g0, b0] = [0, 0, 0];
      rs.forEach((r, k) => {
        if (assign[k] !== i) return;
        w += r.area;
        r0 += r.colour[0] * r.area;
        g0 += r.colour[1] * r.area;
        b0 += r.colour[2] * r.area;
      });
      if (w) centres[i] = [Math.round(r0 / w), Math.round(g0 / w), Math.round(b0 / w)];
    });
  }
  return { colours: centres, regions: rs.map((r, k) => ({ ...r, paint: assign[k]! })) };
}

/** Where each palette swatch goes on the canvas (top-left corner, outside the drawing), as boxes. */
export function swatchBoxes(count: number, size = 12, gap = 5, at: [number, number] = [4, 4]): Array<{ x: number; y: number; w: number; h: number }> {
  return Array.from({ length: count }, (_, i) => ({ x: at[0] + i * (size + gap), y: at[1], w: size, h: size }));
}

/** The palette strip as RGBA pixels (white around the swatches), to paste into the canvas. */
export function paletteImage(colours: Rgb[], size = 12, gap = 5): { width: number; height: number; data: Uint8Array } {
  const boxes = swatchBoxes(colours.length, size, gap, [0, 0]);
  const width = Math.max(1, colours.length * (size + gap) - gap);
  const height = size;
  const data = new Uint8Array(width * height * 4).fill(255);
  boxes.forEach((b, i) => {
    const [r, g, bl] = colours[i]!;
    for (let y = b.y; y < b.y + b.h; y++)
      for (let x = b.x; x < b.x + b.w; x++) {
        const k = (y * width + x) * 4;
        data[k] = r;
        data[k + 1] = g;
        data[k + 2] = bl;
        data[k + 3] = 255;
      }
  });
  return { width, height, data };
}

/**
 * Colour as a painter blocks it in, before the ink: the picture's colours (a small palette, without
 * paper white and without the black outlines) and, per colour, the rows of canvas pixels that have
 * it — each run is one short pencil stroke [x1, y, x2, y] in canvas pixels. No closed shapes are
 * needed, so nothing can flood; the outlines are drawn over the colour afterwards.
 */
export function colourLayers(cw: number, ch: number, sample: (x: number, y: number) => Rgb | null, opts: { max?: number; minRun?: number } = {}): { colours: Rgb[]; runs: number[][][] } {
  const isPaper = (c: Rgb) => c[0] > 232 && c[1] > 232 && c[2] > 232;
  const isInk = (c: Rgb) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] < 55;
  // The palette, from a sample of the picture's colours (weighted equally).
  const seen: Array<Omit<Region, 'paint'>> = [];
  for (let y = 0; y < ch; y += 3)
    for (let x = 0; x < cw; x += 3) {
      const c = sample(x, y);
      if (c && !isPaper(c) && !isInk(c)) seen.push({ seed: [x, y], colour: c, area: 1 });
    }
  if (!seen.length) return { colours: [], runs: [] };
  const { colours } = palette(seen, opts.max ?? 10);
  const nearest = (c: Rgb) => colours.reduce((bi, p, i) => (d2(p, c) < d2(colours[bi]!, c) ? i : bi), 0);
  const runs: number[][][] = colours.map(() => []);
  const minRun = opts.minRun ?? 2;
  for (let y = 0; y < ch; y++) {
    let cur = -1;
    let start = 0;
    const close = (end: number) => {
      if (cur >= 0 && end - start + 1 >= minRun) runs[cur]!.push([start, y, end, y]);
    };
    for (let x = 0; x <= cw; x++) {
      const c = x < cw ? sample(x, y) : null;
      // Outlines take the colour around them (the ink goes on top later).
      const k = !c || isPaper(c) ? -1 : isInk(c) ? cur : nearest(c);
      if (k !== cur) {
        close(x - 1);
        cur = k;
        start = x;
      }
    }
  }
  return { colours, runs };
}

/** Which palette colour each canvas pixel gets (-1: paper, left white). Outlines take the colour on their left. */
/** `blocked`: pixels never to paint (the lines already drawn on the canvas). `fixed`: the palette to use. */
export function colourMap(cw: number, ch: number, sample: (x: number, y: number) => Rgb | null, max = 10, blocked?: Uint8Array, fixed?: Rgb[]): { colours: Rgb[]; label: Int16Array } {
  const label = new Int16Array(cw * ch).fill(-1);
  const isPaper = (c: Rgb) => c[0] > 232 && c[1] > 232 && c[2] > 232;
  const isDark = (c: Rgb) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] < 55;
  const px: Array<Rgb | null> = new Array(cw * ch);
  const dark = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const c = sample(x, y);
      px[y * cw + x] = c;
      if (c && isDark(c)) dark[y * cw + x] = 1;
    }
  // Thin dark lines are the ink (drawn on top later); a big dark patch (black hair, a dark coat)
  // is a colour like any other and gets painted. A dark pixel belongs to a patch if a solid
  // dark square sits around it.
  const r = Math.max(3, Math.round(Math.max(cw, ch) / 150));
  const inside = solidInside(dark, cw, ch, r);
  const solid = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      if (!inside[y * cw + x]) continue;
      for (let yy = Math.max(0, y - r); yy <= Math.min(ch - 1, y + r); yy++) solid.fill(1, yy * cw + Math.max(0, x - r), yy * cw + Math.min(cw - 1, x + r) + 1);
    }
  const isInk = (k: number) => dark[k] === 1 && solid[k] === 0;
  const seen: Array<Omit<Region, 'paint'>> = [];
  for (let y = 0; y < ch; y += 3)
    for (let x = 0; x < cw; x += 3) {
      const k = y * cw + x;
      const c = px[k];
      if (c && !isPaper(c) && !isInk(k)) seen.push({ seed: [x, y], colour: c, area: 1 });
    }
  if (!seen.length) return { colours: [], label };
  const colours = fixed ?? palette(seen, max).colours;
  const nearest = (c: Rgb) => colours.reduce((bi, p, i) => (d2(p, c) < d2(colours[bi]!, c) ? i : bi), 0);
  for (let y = 0; y < ch; y++) {
    let prev = -1;
    for (let x = 0; x < cw; x++) {
      const k = y * cw + x;
      const c = px[k];
      const l = !c || isPaper(c) ? -1 : isInk(k) ? prev : nearest(c);
      label[k] = blocked?.[k] ? -1 : l;
      prev = l;
    }
  }
  // A big canvas is smoothed a little wider: rounder, cleaner edges between colours.
  smoothLabels(label, cw, ch, colours.length, 2, Math.max(cw, ch) > 600 ? 2 : 1);
  return { colours, label };
}

/**
 * Evens out photo noise like a painter would: a pixel whose neighbours (3×3) are mostly one other
 * colour takes that colour, so no scattered specks of a colour are left to touch up one by one.
 * Paper and lines (-1) are never changed and never spread.
 */
export function smoothLabels(label: Int16Array, cw: number, ch: number, colours: number, passes = 2, radius = 1): void {
  const count = new Int32Array(colours);
  const r = Math.max(1, radius);
  const need = Math.floor(((2 * r + 1) ** 2) / 2) + 1;
  for (let pass = 0; pass < passes; pass++) {
    const src = Int16Array.from(label);
    for (let y = r; y < ch - r; y++)
      for (let x = r; x < cw - r; x++) {
        const k = y * cw + x;
        const me = src[k]!;
        if (me < 0) continue;
        count.fill(0);
        for (let dy = -r; dy <= r; dy++)
          for (let dx = -r; dx <= r; dx++) {
            const l = src[k + dy * cw + dx]!;
            if (l >= 0) count[l]!++;
          }
        let best = me;
        for (let c = 0; c < colours; c++) if (count[c]! > count[best]!) best = c;
        if (best !== me && count[best]! >= need) label[k] = best;
      }
  }
}

/**
 * How a painter lays one colour with a brush `size` pixels wide: the inside of each patch in long
 * back-and-forth strokes (`fill`, point lists in canvas pixels, never closer than half a brush to
 * the patch's edge, so no paint goes over it), then whatever the brush could not reach is touched
 * up with a fine pencil (`edges`, row runs [x1, y, x2, y]).
 *
 * With `rank` (the order the colours are painted in), the brush may also run over the colours
 * painted after this one, next to its patches (they are painted over later anyway), like a painter
 * laying the background first: the patches' edges get the brush too, and a missed speck shows a
 * neighbouring colour, never white paper. It never goes over paper, the lines, or earlier colours.
 */
export function brushPlan(label: Int16Array, cw: number, ch: number, colour: number, size: number, rank?: ArrayLike<number>): { fill: Array<Array<[number, number]>>; edges: Array<Array<[number, number]>> } {
  const own = new Uint8Array(cw * ch);
  for (let k = 0; k < own.length; k++) own[k] = label[k] === colour ? 1 : 0;
  let mask = own;
  if (rank && size > 1) {
    // Later colours within a brush width of this one.
    const near = nearby(own, cw, ch, size);
    const mine = rank[colour]!;
    mask = new Uint8Array(cw * ch);
    for (let k = 0; k < mask.length; k++) {
      const l = label[k]!;
      mask[k] = own[k] || (l >= 0 && rank[l]! > mine && near[k]) ? 1 : 0;
    }
  }
  const big = snake(mask, cw, ch, size);
  // What the brush did not reach of this colour: the same back-and-forth, with a fine pencil.
  const rest = new Uint8Array(cw * ch);
  for (let k = 0; k < own.length; k++) rest[k] = own[k] && !big.covered[k] ? 1 : 0;
  return { fill: big.strokes, edges: size > 1 ? snake(rest, cw, ch, 1).strokes : [] };
}

/** Pixels within `r` (a square) of a set pixel of `m`. */
function nearby(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const sum = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++)
    for (let x = 0, row = 0; x < w; x++) {
      row += m[y * w + x]!;
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1]! + row;
    }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [a, b, c, d] = [Math.max(0, y - r), Math.min(h, y + r + 1), Math.max(0, x - r), Math.min(w, x + r + 1)];
      if (sum[b * (w + 1) + d]! - sum[a * (w + 1) + d]! - sum[b * (w + 1) + c]! + sum[a * (w + 1) + c]! > 0) out[y * w + x] = 1;
    }
  return out;
}

/** The order to paint the colours in, biggest area first: rank[colour] (0 = first). */
export function paintOrder(label: Int16Array, colours: number): number[] {
  const area = new Array<number>(colours).fill(0);
  for (const l of label) if (l >= 0) area[l]!++;
  const order = area.map((_, c) => c).sort((a, b) => area[b]! - area[a]!);
  const rank = new Array<number>(colours).fill(0);
  order.forEach((c, k) => (rank[c] = k));
  return rank;
}

/**
 * Back-and-forth strokes of a brush `size` pixels wide over `mask`: the brush never goes outside it
 * (its centre keeps half a brush from the edge), and a stroke turns to the next band while the turn
 * stays inside. `covered`: the pixels the brush paints — Paint's brush is round, so a stroke's ends
 * and turns leave the corners of the band unpainted (those get the fine pencil).
 */
export function snake(mask: Uint8Array, cw: number, ch: number, size: number): { strokes: Array<Array<[number, number]>>; covered: Uint8Array } {
  const h = Math.max(0, Math.floor((size - 1) / 2));
  const step = Math.max(1, size - 1);
  // Eroded by h both ways: where the brush centre can go.
  let er = Uint8Array.from(mask);
  if (h > 0) {
    const v = new Uint8Array(cw * ch);
    for (let x = 0; x < cw; x++) {
      let run = 0;
      const ok = new Int32Array(ch);
      for (let y = 0; y < ch; y++) {
        run = er[y * cw + x] ? run + 1 : 0;
        ok[y] = run;
      }
      for (let y = h; y < ch - h; y++) v[y * cw + x] = ok[y + h]! >= 2 * h + 1 ? 1 : 0;
    }
    const e2 = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++) {
      let run = 0;
      const ok = new Int32Array(cw);
      for (let x = 0; x < cw; x++) {
        run = v[y * cw + x] ? run + 1 : 0;
        ok[x] = run;
      }
      for (let x = h; x < cw - h; x++) e2[y * cw + x] = ok[x + h]! >= 2 * h + 1 ? 1 : 0;
    }
    er = e2;
  }
  type Run = { y: number; x1: number; x2: number; used: boolean };
  const rows = new Map<number, Run[]>();
  for (let y = h; y < ch - h; y += step) {
    const list: Run[] = [];
    let start = -1;
    for (let x = 0; x <= cw; x++) {
      const on = x < cw && !!er[y * cw + x];
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        list.push({ y, x1: start, x2: x - 1, used: false });
        start = -1;
      }
    }
    if (list.length) rows.set(y, list);
  }
  const clear = (ax: number, ay: number, bx: number, by: number) => {
    const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
    for (let t = 0; t <= n; t++) {
      const x = Math.round(ax + ((bx - ax) * t) / n);
      const y = Math.round(ay + ((by - ay) * t) / n);
      if (!er[y * cw + x]) return false;
    }
    return true;
  };
  const strokes: Array<Array<[number, number]>> = [];
  const covered = new Uint8Array(cw * ch);
  // The round brush's half-width on each row above and below its centre.
  const half = Array.from({ length: h + 1 }, (_, dy) => Math.floor(Math.sqrt(Math.max(0, h * h - dy * dy))));
  const cover = (r: Run) => {
    for (let dy = -h; dy <= h; dy++) {
      const y = r.y + dy;
      if (y < 0 || y >= ch) continue;
      const w = half[Math.abs(dy)]!;
      for (let x = Math.max(0, r.x1 - w); x <= Math.min(cw - 1, r.x2 + w); x++) covered[y * cw + x] = 1;
    }
  };
  const coverMove = (ax: number, ay: number, bx: number, by: number) => {
    const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
    for (let t = 0; t <= n; t++) {
      const cx = Math.round(ax + ((bx - ax) * t) / n);
      const cy = Math.round(ay + ((by - ay) * t) / n);
      for (let dy = -h; dy <= h; dy++) {
        const y = cy + dy;
        if (y < 0 || y >= ch) continue;
        const w = half[Math.abs(dy)]!;
        for (let x = Math.max(0, cx - w); x <= Math.min(cw - 1, cx + w); x++) covered[y * cw + x] = 1;
      }
    }
  };
  const ys = [...rows.keys()].sort((a, b) => a - b);
  for (const y0 of ys) {
    for (const first of rows.get(y0)!) {
      if (first.used) continue;
      const stroke: Array<[number, number]> = [];
      let r: Run | undefined = first;
      let ltr = true;
      while (r) {
        const cur: Run = r;
        cur.used = true;
        cover(cur);
        const a: number = ltr ? cur.x1 : cur.x2;
        const endX: number = ltr ? cur.x2 : cur.x1;
        if (stroke.length) {
          const [px, py] = stroke[stroke.length - 1]!;
          coverMove(px, py, a, cur.y);
        }
        stroke.push([a, cur.y], [endX, cur.y]);
        const next: Run[] = rows.get(cur.y + step) ?? [];
        ltr = !ltr;
        const goLtr = ltr;
        r = next.find((n: Run): boolean => !n.used && clear(endX, cur.y, goLtr ? n.x1 : n.x2, n.y));
      }
      strokes.push(stroke);
    }
  }
  return { strokes, covered };
}

/** A brush stroke's width, from a picture of a horizontal test stroke (darkest column's dark run). */
export function strokeWidth(g: { width: number; height: number; data: Uint8Array }): number {
  let best = 0;
  for (let x = Math.floor(g.width * 0.3); x < Math.ceil(g.width * 0.7); x++) {
    let run = 0;
    let longest = 0;
    for (let y = 0; y < g.height; y++) {
      run = g.data[y * g.width + x]! < 140 ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    best = Math.max(best, longest);
  }
  return best;
}
