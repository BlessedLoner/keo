import { describe, expect, it } from 'vitest';
import type { UiaSnapshotRaw } from '../src/main/desktop/backend';
import { colourItems, colourName, describeItems, resolveTarget, screenMap, type ScreenItem } from '../src/main/desktop/fastHands';

/** A page: a green section with a heading, a box under it, two paragraphs, a red and a blue button, Save at the top right. */
function page(): ScreenItem[] {
  const node = (i: number, role: string, name: string, x: number, y: number, w: number, h: number) => ({ i, rid: `r${i}`, role, name, x, y, w, h, depth: 2, parent: 0 });
  const snap: UiaSnapshotRaw = {
    truncated: false,
    ms: 40,
    window: { x: 100, y: 50, w: 1000, h: 800 },
    nodes: [
      node(1, 'button', 'Save', 900, 10, 80, 30),
      node(2, 'group', 'Offers', 50, 100, 600, 120),
      node(3, 'edit', 'Your name', 50, 240, 400, 32),
      node(4, 'text', 'Welcome to our shop.', 50, 300, 600, 24),
      node(5, 'text', 'We bake fresh bread daily.', 50, 330, 600, 24),
      node(6, 'button', 'Buy now', 50, 400, 120, 40),
      node(7, 'button', 'Learn more', 200, 400, 120, 40),
      node(8, 'edit', 'Search', 50, 700, 300, 30),
    ],
  };
  const items = screenMap(snap);
  // Colours as the screen picture shows them: the section green, one button red, the other blue.
  const pic = { width: 1000, height: 800, data: new Uint8Array(1000 * 800 * 4).fill(255) };
  const paint = (x: number, y: number, w: number, h: number, rgb: [number, number, number]) => {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) pic.data.set([...rgb, 255], (yy * 1000 + xx) * 4);
  };
  paint(50, 100, 600, 120, [40, 170, 70]);
  paint(50, 400, 120, 40, [220, 40, 40]);
  paint(200, 400, 120, 40, [40, 90, 220]);
  colourItems(items, pic, { x: 100, y: 50, w: 1000, h: 800 });
  return items;
}
const named = (r: ReturnType<typeof resolveTarget>) => (r && 'item' in r ? r.item.name : r && 'choices' in r ? `choices:${r.choices.length}` : null);

describe('Fast hands: finding what the user means without a big model', () => {
  it('names colours as people do', () => {
    expect(colourName(220, 40, 40)).toBe('red');
    expect(colourName(40, 170, 70)).toBe('green');
    expect(colourName(40, 90, 220)).toBe('blue');
    expect(colourName(250, 250, 250)).toBe('white');
    expect(colourName(128, 128, 128)).toBe('grey');
    expect(colourName(255, 150, 0)).toBe('orange');
  });

  it('by name, colour and kind, order, place and relation', () => {
    const items = page();
    expect(named(resolveTarget(items, 'Save'))).toBe('Save');
    expect(named(resolveTarget(items, 'click the red button'))).toBe('Buy now');
    expect(named(resolveTarget(items, 'the blue button'))).toBe('Learn more');
    expect(named(resolveTarget(items, 'the box below the green section', { forTyping: true }))).toBe('Your name');
    expect(named(resolveTarget(items, 'the second paragraph'))).toBe('We bake fresh bread daily.');
    expect(named(resolveTarget(items, 'the button at the top right'))).toBe('Save');
    expect(named(resolveTarget(items, 'the search box'))).toBe('Search');
    expect(named(resolveTarget(items, 'learn more'))).toBe('Learn more');
  });

  it('asks when several fit, and says nothing fits rather than guessing', () => {
    const items = page();
    expect(named(resolveTarget(items, 'the button'))).toMatch(/^choices:/);
    expect(resolveTarget(items, 'the purple button')).toBeNull();
  });

  it('lists the screen as short numbered lines for a small model', () => {
    const lines = describeItems(page()).split('\n');
    expect(lines.find((l) => l.includes('Buy now'))).toMatch(/^\d+ button “Buy now” red, /);
  });
});
