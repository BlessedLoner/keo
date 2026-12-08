import { describe, expect, it } from 'vitest';
import { clipStrokes, tileGrid } from '../src/main/desktop/canvasTiles';

describe('drawing on a canvas bigger than the screen', () => {
  it('splits the canvas into even sections that cover it, row by row back and forth', () => {
    const t = tileGrid(900, 900, 1200, 430);
    expect(t).toHaveLength(3);
    expect(t.map((r) => r.y)).toEqual([0, 300, 600]);
    expect(t.every((r) => r.w === 900 && r.h === 300)).toBe(true);
    const g = tileGrid(1000, 600, 400, 400);
    // 3 columns × 2 rows; the second row runs right to left.
    expect(g.map((r) => [r.x, r.y])).toEqual([
      [0, 0],
      [334, 0],
      [668, 0],
      [668, 300],
      [334, 300],
      [0, 300],
    ]);
    const area = g.reduce((n, r) => n + r.w * r.h, 0);
    expect(area).toBe(1000 * 600);
  });

  it('a canvas that fits is one section', () => {
    expect(tileGrid(459, 460, 1200, 470)).toEqual([{ x: 0, y: 0, w: 459, h: 460 }]);
  });

  it('cuts strokes at the section edge, keeping only what is inside', () => {
    const r = { x: 0, y: 0, w: 100, h: 100 };
    // A row from x=50 to x=150 at y=10: only 50→99 is in this section.
    expect(clipStrokes([[[50, 10], [150, 10]]], r)).toEqual([[[50, 10], [99, 10]]]);
    // Entirely outside: nothing.
    expect(clipStrokes([[[150, 10], [180, 10]]], r)).toEqual([]);
  });

  it('a stroke that leaves the section and comes back becomes two strokes (no drag across the gap)', () => {
    const r = { x: 0, y: 0, w: 100, h: 100 };
    const parts = clipStrokes([[[10, 10], [150, 10], [150, 50], [10, 50]]], r);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual([[10, 10], [99, 10]]);
    expect(parts[1]).toEqual([[99, 50], [10, 50]]);
  });

  it('the parts in all sections together make up the whole stroke', () => {
    const tiles = tileGrid(300, 300, 100, 100);
    const st: Array<[number, number]> = [[5, 5], [295, 140], [20, 290]];
    const len = (s: Array<[number, number]>) => s.slice(1).reduce((n, p, k) => n + Math.hypot(p[0] - s[k]![0], p[1] - s[k]![1]), 0);
    const total = tiles.reduce((n, t) => n + clipStrokes([st], t).reduce((m, s) => m + len(s), 0), 0);
    // Section edges are one pixel apart (edges included), so a little is lost at each crossing.
    expect(total).toBeGreaterThan(len(st) * 0.97);
    expect(total).toBeLessThanOrEqual(len(st) + 1e-6);
  });
});
