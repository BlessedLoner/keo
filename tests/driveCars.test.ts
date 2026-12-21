import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The driving kit's luxury and supercar shapes, and the made-up cars that use them. No screen needed. */
const ctx2d: any = new Proxy({}, { get: (t: any, k) => (k in t ? t[k] : k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern' ? () => ({ addColorStop() {} }) : () => undefined), set: () => true });
(globalThis as any).document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }) };
const THREE: any = await import('three' as string);
const car: any = await import('../kits/drive/car.js' as string);
const garage: any = await import('../kits/drive/garage.js' as string);

const size = (m: any) => {
  const b = new THREE.Box3().setFromObject(m.group);
  return { L: b.max.z - b.min.z, H: b.max.y - b.min.y };
};

describe('luxury and supercar shapes', () => {
  it('each new shape is a whole car with four wheels, at its real size', () => {
    const made = Object.fromEntries(['hyper', 'gt', 'coupe', 'luxury', 'sports'].map((s) => [s, car.createCarModel({ style: s })]));
    for (const m of Object.values(made) as any[]) {
      expect(m.wheels).toHaveLength(4);
      expect(m.group.children.length).toBeGreaterThan(30);
    }
    // The hypercar is the lowest, the luxury saloon the longest and tallest.
    expect(made.hyper.size.height).toBeLessThan(made.sports.size.height);
    expect(size(made.hyper).H).toBeLessThan(size(made.sports).H);
    expect(made.luxury.size.length).toBeGreaterThan(5.3);
    expect(size(made.luxury).H).toBeGreaterThan(size(made.gt).H);
    // The saloon has no race parts (no exhaust pipes, no carbon wing) but a chrome grille.
    const chromeBars = made.luxury.group.children.filter((o: any) => o.isMesh && o.geometry.type === 'BoxGeometry' && o.material.metalness === 1);
    expect(chromeBars.length).toBeGreaterThan(10);
    // A two-tone roof is possible.
    const two = car.createCarModel({ style: 'luxury', color: '#1d1f24', roofColor: '#e9e4d8' });
    expect(two.group.children.some((o: any) => o.material?.color?.getHexString?.() === new THREE.Color('#e9e4d8').getHexString())).toBe(true);
  });

  it('the garage sells made-up luxury and supercars (no real brand names), all with sensible specs', () => {
    const ids = garage.CARS.map((c: any) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['kestrel-9', 'corsa-gt', 'sovereign', 'furia-v12']));
    expect(new Set(ids).size).toBe(ids.length);
    expect(garage.CARS[0].price).toBe(0);
    for (const c of garage.CARS) {
      expect(c.name).not.toMatch(/lambo|ferrari|porsche|rolls|royce|bugatti|mclaren|bentley|aston/i);
      expect(c.spec.topSpeed).toBeGreaterThan(55);
      expect(c.spec.topSpeed).toBeLessThanOrEqual(100);
    }
    // The Specter stays the fastest car in the city, as its blurb says.
    const fastest = [...garage.CARS].sort((a: any, b: any) => b.spec.topSpeed - a.spec.topSpeed)[0];
    expect(fastest.id).toBe('specter');
  });
});
