import { describe, expect, it } from 'vitest';
import { lineArtStrokes, simplify, thin, traceStrokes, type Gray } from '../src/main/desktop/lineArt';
import { drawPictureCapabilities, lineArtPrompt, timeForColour } from '../src/main/capabilities/drawPicture';
import type { CapabilityDeps } from '../src/main/capabilities/builtins';

/** White paper with black ink drawn by `ink(x, y)`. */
function paper(w: number, h: number, ink: (x: number, y: number) => boolean): Gray {
  const data = new Uint8Array(w * h).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ink(x, y)) data[y * w + x] = 10;
  return { width: w, height: h, data };
}

describe('tracing a line drawing into pen strokes', () => {
  it('a thick line becomes ONE stroke along its middle (not an outline around it)', () => {
    const g = paper(120, 60, (x, y) => x >= 10 && x <= 110 && y >= 27 && y <= 33);
    const m = new Uint8Array(g.data.map((v) => (v < 128 ? 1 : 0)));
    const strokes = traceStrokes(thin(m, 120, 60), 120, 60).filter((s) => s.length > 3);
    expect(strokes).toHaveLength(1);
    const ys = strokes[0]!.map(([, y]) => y);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(27);
    expect(Math.max(...ys)).toBeLessThanOrEqual(33);
  });

  it('in a painted picture, a big dark patch is outlined (its inside gets painted), not drawn as lines through it', () => {
    // A solid black square, 60 px, on white.
    const g = paper(100, 100, (x, y) => x >= 20 && x < 80 && y >= 20 && y < 80);
    const pts = lineArtStrokes(g, { aspect: 1, margin: 0, threshold: 70, outlineSolids: true }).flatMap((s) => s.map((v, k) => [k, v] as const));
    const xs = pts.filter(([k]) => k % 2 === 0).map(([, v]) => v);
    const ys = pts.filter(([k]) => k % 2 === 1).map(([, v]) => v);
    expect(xs.length).toBeGreaterThanOrEqual(4); // a square loop: its corners
    // Every point is on the rim of the square (0–1000 scale: near 0 or 1000 on one axis), none through the middle.
    for (let k = 0; k < xs.length; k++) expect(Math.min(xs[k]!, 1000 - xs[k]!, ys[k]!, 1000 - ys[k]!)).toBeLessThan(120);
  });

  it('a ring becomes a closed loop', () => {
    const g = paper(100, 100, (x, y) => Math.abs(Math.hypot(x - 50, y - 50) - 35) < 2.5);
    const strokes = lineArtStrokes(g, { aspect: 1 });
    expect(strokes).toHaveLength(1);
    const s = strokes[0]!;
    expect(Math.hypot(s[0]! - s[s.length - 2]!, s[1]! - s[s.length - 1]!)).toBeLessThan(40); // ends where it began
    expect(s.length / 2).toBeGreaterThan(16); // round, not a polygon of a few points
  });

  it('fits the drawing inside the canvas keeping its shape, centred, with a margin', () => {
    // A wide drawing (a 2:1 box outline) on a square canvas.
    const g = paper(200, 100, (x, y) => (x >= 20 && x <= 180 && (Math.abs(y - 20) < 2 || Math.abs(y - 80) < 2)) || (y >= 20 && y <= 80 && (Math.abs(x - 20) < 2 || Math.abs(x - 180) < 2)));
    const strokes = lineArtStrokes(g, { aspect: 1 });
    const xs = strokes.flatMap((s) => s.filter((_, k) => k % 2 === 0));
    const ys = strokes.flatMap((s) => s.filter((_, k) => k % 2 === 1));
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(70);
    expect(Math.max(...xs)).toBeLessThanOrEqual(930);
    expect(w / h).toBeGreaterThan(2.4); // 160×60 lines keep their proportions
    expect(w / h).toBeLessThan(2.95);
    expect(Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - 500)).toBeLessThan(15);
  });

  it('keeps proportions on a wide canvas too (no stretching)', () => {
    const g = paper(100, 100, (x, y) => Math.abs(Math.hypot(x - 50, y - 50) - 35) < 2.5);
    const s = lineArtStrokes(g, { aspect: 2 })[0]!; // canvas twice as wide as tall
    const xs = s.filter((_, k) => k % 2 === 0);
    const ys = s.filter((_, k) => k % 2 === 1);
    // On screen: x units are twice as long, so a circle spans half as many x units as y units.
    expect((Math.max(...xs) - Math.min(...xs)) / (Math.max(...ys) - Math.min(...ys))).toBeCloseTo(0.5, 1);
  });

  it('drops specks and stays within the point budget', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const specks = new Set<number>();
    for (let k = 0; k < 40; k++) specks.add(Math.floor(rnd() * 300) * 300 + Math.floor(rnd() * 300));
    const g = paper(300, 300, (x, y) => specks.has(y * 300 + x) || Math.abs(Math.hypot(x - 150, y - 150) - 100) < 2);
    const strokes = lineArtStrokes(g, { aspect: 1, maxPoints: 60 });
    expect(strokes).toHaveLength(1);
    expect(strokes[0]!.length / 2).toBeLessThanOrEqual(60);
  });

  it('simplifies straight runs to their ends', () => {
    const line = Array.from({ length: 50 }, (_, k) => [k, 2 * k] as [number, number]);
    expect(simplify(line, 0.5)).toEqual([
      [0, 0],
      [49, 98],
    ]);
  });

  it('is offered when pictures can be made, and says why not otherwise', () => {
    const make = async () => ({ width: 1, height: 1, data: new Uint8Array(1) });
    const on = drawPictureCapabilities({ lineArt: { make, unavailable: () => null } } as unknown as CapabilityDeps)[0]!;
    expect(on.unavailableReason?.({} as never)).toBeNull();
    const off = drawPictureCapabilities({ lineArt: { make, unavailable: () => 'Sign in first.' } } as unknown as CapabilityDeps)[0]!;
    expect(off.unavailableReason?.({} as never)).toBe('Sign in first.');
  });

  it('asks for an artist’s drawing of exactly the subject, or of the user’s own picture', () => {
    const real = lineArtPrompt('a happy dog sitting', 'realistic');
    expect(real).toMatch(/Draw a happy dog sitting as a realistic, detailed pencil drawing/);
    expect(real).toMatch(/hatching/);
    expect(real).toMatch(/ONLY with thin black ink or pencil lines/);
    const ref = lineArtPrompt('my cat', 'illustration', true);
    expect(ref).toMatch(/Redraw this picture \(my cat\)/);
    expect(ref).toMatch(/faithful to the picture/);
  });
});

describe('painting within the time limit', () => {
  const min = 60_000;
  it('keeps colouring while there is plenty of time for the ink afterwards', () => {
    expect(timeForColour({ elapsedMs: 2 * min, drawnPoints: 20_000, drawMs: 40_000, outlinePoints: 16_000 })).toBe(true);
  });
  it('on a slow computer, stops the colour early enough to ink and clean up in time', () => {
    // 40 ms a point: 16,000 outline points take about 14 minutes, so colour must stop well before 20.
    const slow = { drawnPoints: 20_000, drawMs: 800_000, outlinePoints: 16_000 };
    expect(timeForColour({ ...slow, elapsedMs: 1 * min })).toBe(true);
    expect(timeForColour({ ...slow, elapsedMs: 5 * min })).toBe(false);
  });
  it('before it has measured its speed, assumes a normal pace', () => {
    expect(timeForColour({ elapsedMs: 0, drawnPoints: 0, drawMs: 0, outlinePoints: 16_000 })).toBe(true);
  });
});
