import { describe, expect, it } from 'vitest';
import { colourLayers, palette, paletteImage, rasterize, regions, swatchBoxes, type Rgb } from '../src/main/desktop/colourPlan';
import { lineArtPrompt } from '../src/main/capabilities/drawPicture';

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

  it('asks for a full-colour illustration with closed black outlines when colouring', () => {
    const p = lineArtPrompt('a parrot on a branch', 'realistic', false, true);
    expect(p).toMatch(/full-colour illustration/);
    expect(p).toMatch(/closed BLACK outline/);
    expect(p).toMatch(/one flat colour/);
  });
});
