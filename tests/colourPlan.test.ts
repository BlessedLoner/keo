import { describe, expect, it } from 'vitest';
import { smoothPhoto, paintMismatch, troubleSpots, markSpots, blendPlan, brushPlan, patchPlan, pencilPaths, colourLayers, colourMap, paintOrder, smoothLabels, strokeWidth, palette, paletteImage, rasterize, regions, swatchBoxes, type Rgb } from '../src/main/desktop/colourPlan';
import { fitWhole, lineArtPrompt } from '../src/main/capabilities/drawPicture';

/** A square outline (0–1000 units) on a 100×100 canvas, split in two by a middle line. */
const box = (gap = false): number[][] => [
  // left, top, right, bottom of a box from 200 to 800 (a gap in the bottom side when asked)
  [200, 200, 800, 200, 800, 800, ...(gap ? [400, 800] : [200, 800]), ...(gap ? [] : [200, 200])],
  ...(gap ? [[300, 800, 200, 800, 200, 200]] : []),
  [500, 200, 500, 800],
];

describe('colouring in a traced drawing', () => {
  it('finds each closed area with its colour from the picture, leaving the paper around it', () => {
    const ink = rasterize(box(), 100, 100);
    // The picture: red on the left half, blue on the right.
    const sample = (x: number): Rgb => (x < 50 ? [220, 30, 30] : [30, 60, 220]);
    const found = regions(ink, 100, 100, sample, { minArea: 10 });
    expect(found).toHaveLength(2);
    const red = found.find((r) => r.colour[0] > 200)!;
    const blue = found.find((r) => r.colour[2] > 200)!;
    expect(red.seed[0]).toBeLessThan(50);
    expect(blue.seed[0]).toBeGreaterThan(50);
    // Seeds are well inside, never on a line.
    for (const r of found) expect(ink[r.seed[1] * 100 + r.seed[0]]).toBe(0);
  });

  it('never fills an area whose outline has a gap (the paint would flood the paper)', () => {
    const ink = rasterize(box(true), 100, 100);
    const found = regions(ink, 100, 100, () => [200, 40, 40], { minArea: 10 });
    // The left half leaks out through the gap: not filled. The right half is closed.
    expect(found).toHaveLength(1);
    expect(found[0]!.seed[0]).toBeGreaterThan(50);
  });

  it('leaves white areas white, and skips specks', () => {
    const ink = rasterize(box(), 100, 100);
    expect(regions(ink, 100, 100, () => [250, 250, 248], { minArea: 10 })).toEqual([]);
    expect(regions(ink, 100, 100, () => [200, 0, 0], { minArea: 5000 })).toEqual([]);
  });

  it('makes a small palette: close colours share a paint, different ones do not', () => {
    const area = (c: Rgb, n: number) => ({ seed: [1, 1] as [number, number], colour: c, area: n });
    const p = palette([area([200, 40, 40], 500), area([205, 45, 38], 300), area([30, 60, 220], 400), area([250, 200, 30], 100)], 12);
    expect(p.colours).toHaveLength(3);
    expect(p.regions[0]!.paint).toBe(p.regions[1]!.paint);
    expect(new Set(p.regions.map((r) => r.paint)).size).toBe(3);
  });

  it('puts the palette strip in the top-left corner, one swatch per colour', () => {
    const img = paletteImage([
      [255, 0, 0],
      [0, 0, 255],
    ]);
    expect(img).toMatchObject({ width: 29, height: 12 });
    expect([...img.data.slice(0, 3)]).toEqual([255, 0, 0]);
    const k = (5 * 29 + 20) * 4; // inside the second swatch
    expect([...img.data.slice(k, k + 3)]).toEqual([0, 0, 255]);
    const gap = (5 * 29 + 14) * 4; // between them: white paper
    expect([...img.data.slice(gap, gap + 3)]).toEqual([255, 255, 255]);
    expect(swatchBoxes(2)[1]).toEqual({ x: 21, y: 4, w: 12, h: 12 });
  });

  it('blocks colour in row by row like a painter: one run per stretch of a colour, paper and outlines left out', () => {
    // A red disc with a black outline ring, on white paper, 60×40.
    const sample = (x: number, y: number): Rgb => {
      const d = Math.hypot(x - 30, y - 20);
      return d < 12 ? [210, 40, 40] : d < 14 ? [10, 10, 10] : [255, 255, 255];
    };
    const { colours, runs } = colourLayers(60, 40, sample);
    expect(colours).toHaveLength(1);
    expect(colours[0]![0]).toBeGreaterThan(180);
    const rows = runs[0]!;
    expect(rows.length).toBeGreaterThan(20);
    // Every run is a horizontal stroke inside the disc (and its outline), never on the paper.
    for (const [x1, y1, x2, y2] of rows) {
      expect(y1).toBe(y2);
      expect(Math.hypot(x1! - 30, y1! - 20)).toBeLessThan(15);
      expect(Math.hypot(x2! - 30, y2! - 20)).toBeLessThan(15);
    }
    // The middle row is one stroke across the whole disc.
    expect(rows.filter((r) => r[1] === 20)).toHaveLength(1);
  });

  it('paints a big dark patch (black hair, a dark coat) as a colour, while thin dark lines stay ink', () => {
    // A black square (a dark coat) and a thin black line, beside a skin-coloured patch, on white paper.
    const sample = (x: number, y: number): Rgb => {
      if (x >= 10 && x < 40 && y >= 10 && y < 40) return [18, 18, 20];
      if (x >= 50 && x < 90 && y >= 10 && y < 40) return x === 70 ? [10, 10, 10] : [200, 130, 80];
      return [255, 255, 255];
    };
    const { colours, label } = colourMap(100, 50, sample);
    const dark = colours.findIndex((c) => c[0] < 60);
    expect(dark).toBeGreaterThanOrEqual(0);
    // The whole coat is painted dark (not left white, not the colour beside it).
    for (let y = 12; y < 38; y++) for (let x = 12; x < 38; x++) expect(label[y * 100 + x]).toBe(dark);
    // The thin line is ink: it keeps the skin colour around it (the outline goes on top).
    expect(label[25 * 100 + 70]).toBe(label[25 * 100 + 69]);
    expect(colours[label[25 * 100 + 70]!]![0]).toBeGreaterThan(150);
  });

  it('a real area of colour (green plants) gets its own paint before a few stray pixels (screen text)', () => {
    const area = (colour: Rgb, n: number) => ({ seed: [0, 0] as [number, number], colour, area: n });
    // Mostly skin and black, a green area, and a few stray bright pixels of many colours.
    const rs = [area([150, 90, 50], 3000), area([20, 20, 22], 3000), area([60, 140, 50], 300), area([250, 250, 120], 2), area([120, 200, 255], 2), area([255, 120, 200], 2)];
    const { colours } = palette(rs, 3);
    expect(colours.some((c) => c[1] > c[0] + 40 && c[1] > c[2] + 40)).toBe(true);
  });

  it('never paints over the lines already drawn on the canvas', () => {
    // A red square with a black line drawn across it (already on the canvas).
    const blocked = new Uint8Array(60 * 40);
    for (let y = 0; y < 40; y++) blocked[y * 60 + 30] = 1;
    const sample = (x: number, y: number): Rgb => (x >= 10 && x < 50 && y >= 5 && y < 35 ? [210, 40, 40] : [255, 255, 255]);
    const { label } = colourMap(60, 40, sample, 10, blocked);
    for (let y = 0; y < 40; y++) expect(label[y * 60 + 30]).toBe(-1);
    expect(label[20 * 60 + 29]).toBe(0);
    expect(label[20 * 60 + 31]).toBe(0);
  });

  it('from a photo, a thin dark detail (an eye, a lash) keeps its own dark colour instead of the one on its left', () => {
    // A light-blue band with a thin dark-brown iris strip (4 px) across the middle; white paper on the left.
    const sample = (x: number, y: number): Rgb => (x < 5 ? [255, 255, 255] : y >= 18 && y < 22 && x >= 10 && x < 50 ? [40, 25, 15] : [150, 180, 210]);
    const drawn = colourMap(60, 40, sample, 10);
    const photo = colourMap(60, 40, sample, 10, undefined, undefined, false);
    const dark = (c: Rgb | undefined) => !!c && c[0] < 80 && c[1] < 80 && c[2] < 80;
    // Line art: the strip is ink (drawn later), so it takes the colour beside it.
    expect(dark(drawn.colours[drawn.label[20 * 60 + 30]!])).toBe(false);
    // A photo: the strip is painted dark, with no streak of the colour beside it.
    for (let x = 12; x < 48; x++) expect(dark(photo.colours[photo.label[20 * 60 + x]!])).toBe(true);
  });

  it('evens out photo noise: a lone speck takes the colour around it, paper and lines stay', () => {
    const label = new Int16Array(10 * 10).fill(0);
    label[5 * 10 + 5] = 1; // a speck of another colour
    label[2 * 10 + 2] = -1; // a line pixel
    smoothLabels(label, 10, 10, 2);
    expect(label[5 * 10 + 5]).toBe(0);
    expect(label[2 * 10 + 2]).toBe(-1);
  });

  it('paints the biggest colour first, its brush running over the later colours beside it (no paper left between colours)', () => {
    // Left 30 columns colour 0 (big), right 10 columns colour 1, on 40×20.
    const label = new Int16Array(40 * 20);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 40; x++) label[y * 40 + x] = x < 30 ? 0 : 1;
    const rank = paintOrder(label, 2);
    expect(rank).toEqual([0, 1]);
    const size = 5;
    const paint = (st: Array<Array<[number, number]>>, into: Uint8Array) => {
      for (const s of st)
        for (let k = 0; k + 1 < s.length; k++) {
          const [[ax, ay], [bx, by]] = [s[k]!, s[k + 1]!];
          const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
          for (let t = 0; t <= n; t++)
            for (let dy = -2; dy <= 2; dy++)
              for (let dx = -2; dx <= 2; dx++) {
                const x = Math.round(ax + ((bx - ax) * t) / n) + dx;
                const y = Math.round(ay + ((by - ay) * t) / n) + dy;
                if (x >= 0 && y >= 0 && x < 40 && y < 20) into[y * 40 + x] = 1;
              }
        }
    };
    const first = brushPlan(label, 40, 20, 0, size, rank);
    const covered = new Uint8Array(40 * 20);
    paint(first.fill, covered);
    // Its brush reaches its own edge next to the later colour (no pencil needed there) ...
    for (let y = 3; y < 17; y++) expect(covered[y * 40 + 29]).toBe(1);
    // ... and the later colour's brush never touches the first colour.
    const later = brushPlan(label, 40, 20, 1, size, rank);
    const second = new Uint8Array(40 * 20);
    paint(later.fill, second);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 30; x++) expect(second[y * 40 + x]).toBe(0);
  });

  it('paints a patch like a painter: few long brush strokes inside, a fine pencil only at the edges, never outside', () => {
    // A red disc (radius 30) on a 100×80 canvas.
    const sample = (x: number, y: number): Rgb => (Math.hypot(x - 50, y - 40) < 30 ? [210, 40, 40] : [255, 255, 255]);
    const { colours, label } = colourMap(100, 80, sample);
    expect(colours).toHaveLength(1);
    const size = 7;
    const { fill, edges } = brushPlan(label, 100, 80, 0, size);
    // A brush 7 px wide fills a disc of radius 30 in a handful of strokes (not 60 rows).
    expect(fill.length).toBeLessThan(6);
    const covered = new Uint8Array(100 * 80);
    const h = (size - 1) / 2;
    for (const st of fill)
      for (let k = 0; k + 1 < st.length; k++) {
        const [[ax, ay], [bx, by]] = [st[k]!, st[k + 1]!];
        const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
        for (let t = 0; t <= n; t++) {
          const cx = Math.round(ax + ((bx - ax) * t) / n);
          const cy = Math.round(ay + ((by - ay) * t) / n);
          // The whole brush stays on the patch.
          for (let y = cy - h; y <= cy + h; y++)
            for (let x = cx - h; x <= cx + h; x++) {
              expect(label[y * 100 + x]).toBe(0);
              covered[y * 100 + x] = 1;
            }
        }
      }
    for (const st of edges)
      for (let k = 0; k < st.length; k++) {
        const [ax, ay] = st[k]!;
        const [bx, by] = st[k + 1] ?? st[k]!;
        const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
        for (let t = 0; t <= n; t++) {
          const x = Math.round(ax + ((bx - ax) * t) / n);
          const y = Math.round(ay + ((by - ay) * t) / n);
          expect(label[y * 100 + x]).toBe(0); // the pencil stays on the patch too
          covered[y * 100 + x] = 1;
        }
      }
    // Brush + pencil together cover every pixel of the patch.
    for (let k = 0; k < label.length; k++) if (label[k] === 0) expect(covered[k]).toBe(1);
    // Far fewer separate strokes than painting row by row.
    expect(fill.length + edges.length).toBeLessThan(colourLayers(100, 80, sample).runs[0]!.length);
  });

  it('plans for a round brush (like Paint’s): where a stroke ends or turns, the pencil fills the corners, so no paper shows', () => {
    // An L-shaped patch with a notch: plenty of stroke ends and turns.
    const sample = (x: number, y: number): Rgb => ((x > 10 && x < 90 && y > 10 && y < 30) || (x > 10 && x < 35 && y > 10 && y < 70) ? [40, 90, 200] : [255, 255, 255]);
    const { label } = colourMap(100, 80, sample);
    const size = 11;
    const { fill, edges } = brushPlan(label, 100, 80, 0, size);
    const covered = new Uint8Array(100 * 80);
    const r = (size - 1) / 2;
    const stamp = (cx: number, cy: number, rr: number) => {
      for (let y = cy - rr; y <= cy + rr; y++) for (let x = cx - rr; x <= cx + rr; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= rr * rr && x >= 0 && y >= 0 && x < 100 && y < 80) covered[y * 100 + x] = 1;
    };
    const walk = (list: Array<Array<[number, number]>>, rr: number) => {
      for (const st of list)
        for (let k = 0; k < st.length; k++) {
          const [ax, ay] = st[k]!;
          const [bx, by] = st[k + 1] ?? st[k]!;
          const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
          for (let t = 0; t <= n; t++) stamp(Math.round(ax + ((bx - ax) * t) / n), Math.round(ay + ((by - ay) * t) / n), rr);
        }
    };
    walk(fill, r);
    walk(edges, 0);
    let missed = 0;
    for (let k = 0; k < label.length; k++) if (label[k] === 0 && !covered[k]) missed++;
    expect(missed).toBe(0);
  });

  it('measures a test stroke’s real width from a picture of it', () => {
    const w = 40;
    const hgt = 20;
    const data = new Uint8Array(w * hgt).fill(255);
    for (let y = 8; y < 13; y++) for (let x = 5; x < 35; x++) data[y * w + x] = 20;
    expect(strokeWidth({ width: w, height: hgt, data })).toBe(5);
  });

  it('asks for a full-colour illustration with closed black outlines when colouring', () => {
    const p = lineArtPrompt('a parrot on a branch', 'realistic', false, true);
    expect(p).toMatch(/full-colour illustration/);
    expect(p).toMatch(/closed BLACK outline/);
    expect(p).toMatch(/one flat colour/);
  });
});

describe('painting from a photo, softly', () => {
  it('blends where two similar colours meet, with the colour halfway between, on both sides of the border', () => {
    // Left half one brown, right half a slightly lighter brown.
    const label = new Int16Array(40 * 30);
    for (let y = 0; y < 30; y++) for (let x = 0; x < 40; x++) label[y * 40 + x] = x < 20 ? 0 : 1;
    const { mids, lines } = blendPlan(label, 40, 30, [[120, 80, 50], [150, 100, 64]]);
    expect(mids).toEqual([[135, 90, 57]]);
    // Two lines down the border (x = 19 and x = 20), the length of it.
    const xs = new Set(lines[0]!.flatMap((st) => st.map(([x]) => x)));
    expect([...xs].sort()).toEqual([19, 20]);
    const ys = lines[0]!.flatMap((st) => st.map(([, y]) => y));
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBe(29);
  });

  it('never blends a strong contrast (letters, the rim of glasses stay sharp)', () => {
    const label = new Int16Array(40 * 30);
    for (let y = 0; y < 30; y++) for (let x = 0; x < 40; x++) label[y * 40 + x] = x < 20 ? 0 : 1;
    expect(blendPlan(label, 40, 30, [[20, 20, 30], [230, 230, 220]]).mids).toEqual([]);
  });

  it('keeps small sharp detail when evening out noise: a thin light line (2 px) on dark stays', () => {
    // A big canvas (smoothed over a wider area).
    const cw = 700;
    const ch = 20;
    const sample = (x: number, y: number): Rgb => (y === 9 || y === 10 ? [235, 225, 200] : x % 7 === 3 && y % 5 === 2 ? [70, 70, 80] : [60, 60, 70]);
    const { label, colours } = colourMap(cw, ch, sample, 4);
    const light = colours.findIndex((c) => c[0] > 200);
    expect(light).toBeGreaterThanOrEqual(0);
    let kept = 0;
    for (let x = 3; x < cw - 3; x++) if (label[9 * cw + x] === light && label[10 * cw + x] === light) kept++;
    expect(kept).toBe(cw - 6);
  });

  it('a second row of swatches, and a palette picture that holds them', () => {
    const boxes = swatchBoxes(5, 12, 5, [0, 0], 3);
    expect(boxes.map((b) => [b.x, b.y])).toEqual([[0, 0], [17, 0], [34, 0], [0, 17], [17, 17]]);
    const img = paletteImage([[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12], [13, 14, 15]], 12, 5, 3);
    expect([img.width, img.height]).toEqual([46, 29]);
    // The fifth swatch's colour at its place on the second row.
    const k = (20 * img.width + 20) * 4;
    expect([img.data[k], img.data[k + 1], img.data[k + 2]]).toEqual([13, 14, 15]);
  });

  it('fits the whole photo on the canvas, none of it cut off', () => {
    // A portrait photo on a portrait canvas of the same shape fills it.
    const to = fitWhole(600, 800, 600 / 800);
    const [x0, y0] = to(10, 10);
    const [x1, y1] = to(990, 990);
    expect(x0).toBeCloseTo(0, 0);
    expect(y0).toBeCloseTo(0, 0);
    expect(x1).toBeCloseTo(600, 0);
    expect(y1).toBeCloseTo(800, 0);
    // On a square canvas: all of its height, centred across.
    const sq = fitWhole(600, 800, 1);
    expect(sq(500, 10)[1]).toBeCloseTo(0, 0);
    expect(sq(500, 990)[1]).toBeCloseTo(800, 0);
    expect(sq(500, 500)[0]).toBeCloseTo(300, 0);
  });
});

describe('the palette corner, painted from a photo', () => {
  it('picks each colour from deep inside the painting and fills the corner row by row', () => {
    const cw = 200;
    const ch = 100;
    const red: Rgb = [200, 30, 30];
    const blue: Rgb = [30, 30, 200];
    // Left half red, right half blue; the corner is 60×10 at the top left (red and blue in it).
    const colourAt = (x: number): Rgb => (x < 40 ? red : blue);
    const label = new Int16Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) label[y * cw + x] = x < 100 ? 0 : 1;
    const plan = patchPlan(label, cw, ch, { x: 0, y: 0, w: 60, h: 10 }, (x) => colourAt(x), [red, blue], { x: 0, y: 0, w: cw, h: ch });
    expect(plan.map((p) => p.colour).sort()).toEqual([0, 1]);
    for (const p of plan) {
      const [x, y] = p.at;
      // Deep inside its own colour and away from the corner.
      expect(label[y * cw + x]).toBe(p.colour);
      expect(y >= 10 || x >= 60).toBe(true);
      for (let yy = y - 4; yy <= y + 4; yy++) for (let xx = x - 4; xx <= x + 4; xx++) expect(label[yy * cw + xx]).toBe(p.colour);
    }
    // Every corner pixel is covered once, by the right colour.
    const got = new Int16Array(60 * 10).fill(-1);
    for (const p of plan)
      for (const [[x1, y], [x2]] of p.strokes as Array<[[number, number], [number, number]]>)
        for (let x = x1; x <= x2; x++) {
          expect(got[y * 60 + x]).toBe(-1);
          got[y * 60 + x] = p.colour;
        }
    for (let y = 0; y < 10; y++) for (let x = 0; x < 60; x++) expect(got[y * 60 + x]).toBe(x < 40 ? 0 : 1);
  });

  it('uses only colours it can pick, and leaves paper where the photo is not', () => {
    const cw = 100;
    const ch = 60;
    const label = new Int16Array(cw * ch).fill(0);
    // Green is in the photo's corner but nowhere in the painting to pick it from.
    const plan = patchPlan(label, cw, ch, { x: 0, y: 0, w: 30, h: 8 }, (x) => (x < 5 ? null : x < 15 ? [20, 200, 20] : [210, 40, 40]), [[210, 40, 40], [20, 200, 20]], { x: 0, y: 0, w: cw, h: ch });
    expect(plan.map((p) => p.colour)).toEqual([0]);
    for (const st of plan[0]!.strokes) expect(st[0]![0]).toBeGreaterThanOrEqual(5);
  });
});

describe('fine pencil touch-ups', () => {
  it('covers every leftover pixel, joins them into few strokes, and never crosses what it must not', () => {
    const cw = 60;
    const ch = 30;
    const todo = new Uint8Array(cw * ch);
    const pass = new Uint8Array(cw * ch).fill(1);
    // Scattered specks to touch up, and a wall (an earlier colour) the pencil must not cross.
    for (let y = 0; y < ch; y += 2) for (let x = 3; x < cw; x += 7) if (x !== 31) todo[y * cw + x] = 1;
    for (let y = 0; y < ch; y++) pass[y * cw + 30] = 0;
    const strokes = pencilPaths(todo, pass, cw, ch);
    const hit = new Uint8Array(cw * ch);
    for (const st of strokes)
      for (let k = 0; k < st.length; k++) {
        const [ax, ay] = st[k]!;
        const [bx, by] = st[k + 1] ?? st[k]!;
        const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
        for (let t = 0; t <= n; t++) {
          const x = Math.round(ax + ((bx - ax) * t) / n);
          const y = Math.round(ay + ((by - ay) * t) / n);
          expect(pass[y * cw + x]).toBe(1);
          hit[y * cw + x] = 1;
        }
      }
    let specks = 0;
    for (let k = 0; k < todo.length; k++) if (todo[k]) {
      specks++;
      expect(hit[k]).toBe(1);
    }
    expect(strokes.length).toBeLessThan(specks / 10);
  });
});

describe('smoothPhoto', () => {
  it('evens out grain inside an area but keeps a sharp edge between two different colours', () => {
    const w = 20;
    const h = 10;
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const k = (y * w + x) * 4;
        // Left: skin with grain (±6); right: dark hair.
        const v = x < 10 ? 200 + ((x + y) % 2 ? 6 : -6) : 30;
        data.set([v, v, v, 255], k);
      }
    const out = smoothPhoto({ width: w, height: h, data }).data;
    const at = (x: number, y: number) => out[(y * w + x) * 4]!;
    expect(Math.abs(at(4, 5) - 200)).toBeLessThan(3);
    expect(Math.abs(at(5, 5) - 200)).toBeLessThan(3);
    expect(at(9, 5)).toBeGreaterThan(185);
    expect(at(10, 5)).toBeLessThan(45);
    expect(out[(5 * w + 4) * 4 + 3]).toBe(255);
  });
});

describe('Keo checks its own painting', () => {
  it('finds a stray streak and a missed patch, but not a border a pixel off or a blended tone', () => {
    const cw = 64;
    const ch = 48;
    const colours: Rgb[] = [
      [200, 150, 110],
      [60, 40, 30],
    ];
    const label = new Int16Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) label[y * cw + x] = x < 32 ? 0 : 1;
    const seen = new Uint8Array(cw * ch * 4);
    for (let y = 0; y < ch; y++)
      for (let x = 0; x < cw; x++) {
        // Top half: the border painted a pixel to the right. Bottom half: a blended in-between line along it.
        const c: Rgb = y < 24 ? (x < 33 ? colours[0]! : colours[1]!) : x < 32 ? colours[0]! : x === 32 ? [130, 95, 70] : colours[1]!;
        seen.set([...c, 255], (y * cw + x) * 4);
      }
    // A light streak across the dark side, and a white (missed) patch on the light side.
    for (let x = 40; x < 60; x++) seen.set([210, 210, 230, 255], (10 * cw + x) * 4);
    for (let y = 30; y < 40; y++) for (let x = 5; x < 15; x++) seen.set([255, 255, 255, 255], (y * cw + x) * 4);
    const wrong = paintMismatch(seen, label, colours, cw, ch);
    let n = 0;
    for (const v of wrong) n += v;
    expect(n).toBe(20 + 100);
    expect(wrong[10 * cw + 50]).toBe(1);
    expect(wrong[20 * cw + 32]).toBe(0);
    expect(wrong[30 * cw + 32]).toBe(0);
    const spots = troubleSpots(wrong, cw, ch, 16, 10);
    expect(spots.length).toBe(2);
    expect(spots.some((s) => s.x <= 5 && s.x + s.w >= 15 && s.y <= 30 && s.y + s.h >= 40)).toBe(true);
    const marked = markSpots(seen, cw, ch, spots).data;
    expect([...marked.slice((spots[0]!.y * cw + spots[0]!.x) * 4, (spots[0]!.y * cw + spots[0]!.x) * 4 + 3)]).toEqual([230, 30, 40]);
  });
});

describe('Keo checks the white border too', () => {
  it('finds a stray mark on paper only when paper is checked, and never inside the palette corner', () => {
    const cw = 40;
    const ch = 30;
    const label = new Int16Array(cw * ch).fill(-1);
    const seen = new Uint8Array(cw * ch * 4).fill(255);
    // A brown stray line on the paper, and the palette (dark swatches) in the corner.
    for (let x = 10; x < 30; x++) seen.set([120, 70, 40, 255], (20 * cw + x) * 4);
    for (let x = 0; x < 8; x++) seen.set([0, 0, 0, 255], (2 * cw + x) * 4);
    const count = (m: Uint8Array) => m.reduce((a, v) => a + v, 0);
    expect(count(paintMismatch(seen, label, [], cw, ch))).toBe(0);
    expect(count(paintMismatch(seen, label, [], cw, ch, { x: 0, y: 0, w: 10, h: 6 }, 60, true))).toBe(20);
  });
});
