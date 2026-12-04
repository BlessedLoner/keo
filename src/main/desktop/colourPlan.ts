/**
 * Colouring a traced drawing like a painter with a palette: Keo works out exactly which closed
 * areas the drawn lines make on the canvas (its own copy of the lines, pixel for pixel), the colour
 * each area has in the coloured picture, a small palette for them, and a point well inside each
 * area to fill. Areas that are not closed (they would flood the background) are never filled.
 */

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
  // Start from the biggest area's colour, then the colours farthest from those chosen.
  const sorted = [...rs].sort((a, b) => b.area - a.area);
  const centres: Rgb[] = [sorted[0]!.colour];
  while (centres.length < Math.min(max, rs.length)) {
    let far = sorted[0]!;
    let fd = -1;
    for (const r of sorted) {
      const d = Math.min(...centres.map((c) => d2(c, r.colour)));
      if (d > fd) [fd, far] = [d, r];
    }
    if (fd < 18 * 18) break; // the rest are close enough to a chosen colour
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
