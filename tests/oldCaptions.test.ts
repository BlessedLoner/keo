import { describe, expect, it } from 'vitest';
import { bothStrips, clearLetters, findOldCaptions } from '../src/shared/studioOldCaptions';

const W = 640;
const H = 360;

/** A frame: a soft picture, a watermark that is always there, and (perhaps) a line of blocky letters. */
function frame(n: number, o: { letters?: [number, number, number] | null; y?: number; watermark?: boolean; busy?: boolean } = {}): Uint8ClampedArray {
  const px = new Uint8ClampedArray(W * H * 4);
  const put = (x: number, y: number, c: number[]) => {
    const i = (y * W + x) * 4;
    [px[i], px[i + 1], px[i + 2], px[i + 3]] = [c[0]!, c[1]!, c[2]!, 255];
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(x, y, [60 + 40 * Math.sin((x + n * 9) / 60), 50 + 30 * Math.cos(y / 50), 70]);
  // Bright specks of every colour, somewhere else each time.
  if (o.busy) for (let k = 0; k < 900; k++) for (let d = 0; d < 3; d++) put((k * 97 + n * 31) % (W - 4), ((k * 53 + n * 71) % (H - 4)) + d, [(k * 37) % 256, (k * 91) % 256, (k * 13) % 256]);
  const word = (x0: number, y0: number, chars: number, c: number[], seed: number) => {
    for (let k = 0; k < chars; k++)
      for (let y = 0; y < 14; y++)
        for (let x = 0; x < 9; x++) if (x < 3 || (x >= 6 && (k + seed) % 3) || (y < 3 && (k + seed) % 2) || (y > 5 && y < 9)) put(x0 + k * 13 + x, y0 + y, c);
  };
  if (o.watermark) word(260, 300, 9, [235, 235, 235], 1);
  if (o.letters) word(90 + ((n * 37) % 60), o.y ?? 226, 12 + ((n * 5) % 20), o.letters, n);
  return px;
}

describe('captions already in the picture', () => {
  it('finds their strip and colour, and leaves the watermark out', () => {
    const frames = Array.from({ length: 12 }, (_, n) => frame(n, { letters: n % 4 === 3 ? null : [255, 255, 255], watermark: true }));
    const found = findOldCaptions(frames, W, H)!;
    expect(found.colours).toEqual([[255, 255, 255]]);
    expect(found.y0).toBeGreaterThan(0.58);
    expect(found.y0).toBeLessThan(226 / H);
    expect(found.y1).toBeGreaterThan(240 / H);
    expect(found.y1).toBeLessThan(300 / H);
    expect(found.x0).toBeLessThan(90 / W);
  });

  it('knows a second colour, for words that stand out', () => {
    const frames = Array.from({ length: 12 }, (_, n) => frame(n, { letters: n % 3 ? [255, 255, 255] : [255, 220, 0] }));
    expect(findOldCaptions(frames, W, H)!.colours).toHaveLength(2);
  });

  it('sees none in a picture without them: plain, busy, or with only a watermark', () => {
    for (const o of [{}, { watermark: true }, { busy: true }]) expect(findOldCaptions(Array.from({ length: 12 }, (_, n) => frame(n, o)), W, H)).toBeNull();
    // Words that show only once are a title, not captions.
    expect(findOldCaptions(Array.from({ length: 12 }, (_, n) => frame(n, { letters: n === 4 ? [255, 255, 255] : null })), W, H)).toBeNull();
  });

  it('knows a logo that only stands out when something dark is behind it', () => {
    // Pink on white; every third moment someone dark stands there.
    const frames = Array.from({ length: 12 }, (_, n) => {
      const px = new Uint8ClampedArray(W * H * 4).fill(240);
      const dark = n % 3 === 0;
      for (let y = 0; y < 80; y++)
        for (let x = 440; x < W; x++) {
          const i = (y * W + x) * 4;
          const logo = y >= 20 && y < 40 && x >= 500 && x < 600 && x % 12 < 4;
          for (const [j, v] of (logo ? [226, 133, 160] : dark ? [30, 22, 20] : [240, 240, 240]).entries()) px[i + j] = v;
        }
      return px;
    });
    expect(findOldCaptions(frames, W, H)).toBeNull();
  });

  it('a line in another clip that reaches further makes the strip larger, captions somewhere else do not', () => {
    const one = { x0: 0.1, x1: 0.8, y0: 0.6, y1: 0.68, colours: [[255, 255, 255]] as Array<[number, number, number]> };
    const two = { x0: 0.08, x1: 0.7, y0: 0.59, y1: 0.72, colours: [[250, 252, 251], [255, 220, 0]] as Array<[number, number, number]> };
    expect(bothStrips(one, two)).toEqual({ x0: 0.08, x1: 0.8, y0: 0.59, y1: 0.72, colours: [[255, 255, 255], [255, 220, 0]] });
    expect(bothStrips(one, { ...two, y0: 0.05, y1: 0.12 })).toEqual(one);
    expect(bothStrips(one, null)).toEqual(one);
  });

  it('fills the letters in like the picture around them, and touches nothing else', () => {
    const [with_, without] = [frame(3, { letters: [255, 255, 255] }), frame(3)];
    const [top, high] = [210, 46];
    const cut = (p: Uint8ClampedArray) => p.slice(top * W * 4, (top + high) * W * 4);
    const patch = clearLetters(cut(with_), W, high, H, { colours: [[255, 255, 255]] })!;
    const [a, b] = [cut(with_), cut(without)];
    let worst = 0;
    let touched = 0;
    for (let i = 0; i < W * high; i++) {
      const on = patch[i * 4 + 3]! > 0;
      if (on) touched++;
      for (let j = 0; j < 3; j++) worst = Math.max(worst, Math.abs((on ? patch[i * 4 + j]! : a[i * 4 + j]!) - b[i * 4 + j]!));
    }
    expect(worst).toBeLessThan(14);
    expect(touched).toBeLessThan(W * high * 0.5);
    // Nothing to do in a frame without letters.
    expect(clearLetters(b, W, high, H, { colours: [[255, 255, 255]] })).toBeNull();
  });
});
