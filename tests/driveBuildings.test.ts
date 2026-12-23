import { describe, expect, it, vi } from 'vitest';
import { joinRings, mapColour, toCity } from '../src/main/build/city';

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Real-looking buildings: what the map download keeps (colours, materials, roof shapes, building
 * parts, courtyards, rivers with islands, famous places, the country) and how the drive kit draws
 * it (roofs, parts in place of their outline, the country's look, landmarks set apart for a model).
 * Pretend map data only: nothing is downloaded.
 */
const LAT = 48.853;
const LON = 2.35;
const g = (dx: number, dz: number) => ({ lat: LAT - dz / 110_540, lon: LON + dx / (111_320 * Math.cos((LAT * Math.PI) / 180)) });
const square = (x: number, z: number, w: number, d = w) => [g(x, z), g(x + w, z), g(x + w, z + d), g(x, z + d), g(x, z)];

const ROAD = { type: 'way', id: 1, tags: { highway: 'primary', name: 'Quai' }, geometry: [g(-200, -60), g(200, -60)] };
const WAYS = [
  ROAD,
  // A cathedral mapped in parts: its outline, a nave and a tower with a spire on top of it.
  { type: 'way', id: 10, tags: { building: 'cathedral', name: 'Notre-Dame', wikidata: 'Q2981', height: '33', 'building:material': 'stone', 'building:colour': 'beige' }, geometry: square(0, 0, 40, 120) },
  { type: 'way', id: 11, tags: { 'building:part': 'yes', height: '33', 'roof:shape': 'gabled', 'roof:colour': 'grey' }, geometry: square(0, 20, 40, 100) },
  { type: 'way', id: 12, tags: { 'building:part': 'yes', height: '69' }, geometry: square(0, 0, 40, 20) },
  { type: 'way', id: 13, tags: { 'building:part': 'yes', min_height: '69', height: '96', 'roof:shape': 'pyramidal' }, geometry: square(15, 5, 10, 10) },
  // A house with a hipped roof, a dome on a drum, and a red brick block.
  { type: 'way', id: 20, tags: { building: 'house', 'roof:shape': 'hipped', 'roof:height': '3', height: '9' }, geometry: square(100, 0, 12, 8) },
  { type: 'way', id: 21, tags: { building: 'yes', 'roof:shape': 'dome', height: '40', 'roof:colour': '#6f9c88' }, geometry: square(-100, 0, 20, 20) },
  { type: 'way', id: 22, tags: { building: 'apartments', 'building:material': 'brick', 'building:colour': 'red', 'building:levels': '6' }, geometry: square(60, 60, 30, 20) },
];
// A block round a courtyard, mapped as a relation whose outer ring comes in two ways.
const COURT = {
  type: 'relation',
  id: 30,
  tags: { type: 'multipolygon', building: 'yes', height: '24', 'roof:shape': 'mansard' },
  members: [
    { type: 'way', role: 'outer', geometry: [g(-60, 60), g(-20, 60), g(-20, 100)] },
    { type: 'way', role: 'outer', geometry: [g(-60, 60), g(-60, 100), g(-20, 100)] },
    { type: 'way', role: 'inner', geometry: square(-50, 70, 20, 20) },
  ],
};
// The river round an island.
const RIVER = {
  type: 'relation',
  id: 40,
  tags: { type: 'multipolygon', natural: 'water' },
  members: [
    { type: 'way', role: 'outer', geometry: square(-300, 150, 600, 120) },
    { type: 'way', role: 'inner', geometry: square(-50, 180, 100, 40) },
  ],
};
const city = () => toCity([...WAYS, COURT, RIVER] as never, { lat: LAT, lon: LON }, 500, 'Île de la Cité', 'fr');

describe('the map download keeps what makes buildings look real', () => {
  it('reads colours, materials, roof shapes and heights, and joins rings split across ways', () => {
    expect(mapColour('Red')).toBe('#9a3f31');
    expect(mapColour('#c33')).toBe('#cc3333');
    expect(mapColour('light grey')).toBe('#c6c5c0');
    expect(mapColour('sparkly')).toBeUndefined();
    const two = joinRings([[g(0, 0), g(10, 0), g(10, 10)], [g(0, 0), g(0, 10), g(10, 10)]]);
    expect(two).toHaveLength(1);
    expect(two[0]).toHaveLength(5);

    const c = city();
    expect(c.country).toBe('fr');
    const house = c.buildings.find((b) => b.kind === 'house')!;
    expect(house).toMatchObject({ roof: 'hipped', roofH: 3, h: 9 });
    const dome = c.buildings.find((b) => b.roof === 'dome')!;
    expect(dome.roofColor).toBe('#6f9c88');
    expect(c.buildings.find((b) => b.kind === 'apartments')).toMatchObject({ material: 'brick', color: '#9a3f31' });
    const court = c.buildings.find((b) => b.roof === 'mansard')!;
    expect(court.holes).toHaveLength(1);
    expect(court.h).toBe(24);
  });

  it('draws a building from its parts (the outline stays for collisions); parts take its kind, stone and colour', () => {
    const c = city();
    const outline = c.buildings.find((b) => b.name === 'Notre-Dame')!;
    expect(outline.hidden).toBe(true);
    const parts = c.buildings.filter((b) => b.part);
    expect(parts).toHaveLength(3);
    for (const p of parts) expect(p).toMatchObject({ kind: 'cathedral', material: 'stone', color: '#d9cba8' });
    const spire = parts.find((p) => p.min)!;
    expect(spire).toMatchObject({ min: 69, h: 96, roof: 'pyramidal' });
    expect(parts.find((p) => p.roof === 'gabled')!.roofColor).toBe('#8f8f8c');
  });

  it('lists famous places, and keeps rivers with their islands', () => {
    const c = city();
    expect(c.landmarks?.[0]).toMatchObject({ name: 'Notre-Dame', kind: 'cathedral' });
    expect(c.water).toHaveLength(1);
    expect(c.islands).toHaveLength(1);
    // Old saved cities without the new fields still work (everything new is optional).
    const plain = toCity([ROAD, { type: 'way', id: 9, tags: { building: 'yes' }, geometry: square(0, 0, 20) }] as never, { lat: LAT, lon: LON }, 300, 'Plain');
    expect(plain.buildings[0]).toEqual({ h: expect.any(Number), kind: 'yes', pts: expect.any(Array) });
    expect(plain.country).toBeUndefined();
  });
});

// The kit draws on canvases for its textures: a pretend canvas is enough here (no screen).
const ctx2d: any = new Proxy({}, { get: (t: any, k) => (k in t ? t[k] : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => undefined), set: () => true });
(globalThis as any).document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }) };
(globalThis as any).Path2D ??= class {
  moveTo() {}
  lineTo() {}
  quadraticCurveTo() {}
  closePath() {}
};
const THREE: any = await import('three' as string);
const kit: any = await import('../kits/drive/buildings.js' as string);

describe('the drive kit draws them', () => {
  it('finds the rectangle a roof ridge runs along', () => {
    const box = kit.orientedBox([
      [0, 0],
      [12, 0],
      [12, 8],
      [0, 8],
    ]);
    expect(box).toMatchObject({ L: 12, W: 8, cx: 6, cz: 4 });
    expect(Math.abs(box.ux)).toBeCloseTo(1);
    expect(box.fill).toBeCloseTo(1);
  });

  it('uses the country’s look, pitched and round roofs, parts instead of outlines, and colliders for outlines only', () => {
    const c = city();
    expect(kit.lookFor(c)).toBe(kit.LOOKS.paris);
    expect(kit.lookFor({ country: 'zz' })).toBe(kit.LOOKS.plain);
    expect(kit.lookFor(c, 'london')).toBe(kit.LOOKS.london);
    const group = new THREE.Group();
    const colliders: unknown[] = [];
    const wallSets: Array<{ v: Float32Array; i: Uint32Array }> = [];
    const desc = (v: Float32Array, i: Uint32Array) => (wallSets.push({ v, i }), { setFriction: () => ({ setRestitution: () => ({}) }) });
    const physics = { world: { createCollider: (d: unknown) => colliders.push(d) }, RAPIER: { ColliderDesc: { trimesh: desc } } };
    const built = kit.buildBuildings(group, c, { physics, landmarks: ['Notre-Dame'] });
    const shapes = Object.fromEntries(c.buildings.map((b: any) => [b.kind + (b.part ? `:${b.h}` : ''), built.roofOf(b)]));
    expect(shapes).toMatchObject({ house: 'hipped', 'cathedral:96': 'pyramidal', 'cathedral:33': 'gabled' });
    // Walls of the outlines only (not the parts), a few wall meshes for the whole place, not one per building.
    expect(colliders.length).toBeGreaterThan(0);
    expect(colliders.length).toBeLessThan(5);
    const wallCount = wallSets.reduce((n, m) => n + m.i.length / 6, 0);
    const outlineEdges = c.buildings.filter((b: any) => !b.part).reduce((n: number, b: any) => n + b.pts.length + (b.holes ?? []).reduce((k: number, h: any) => k + h.length, 0), 0);
    expect(wallCount).toBeLessThanOrEqual(outlineEdges);
    expect(wallCount).toBeGreaterThan(outlineEdges * 0.7);
    // Walls stand up to 40 m, whatever the building's height.
    expect(Math.max(...wallSets.flatMap((m) => [...m.v].filter((_, k) => k % 3 === 1)))).toBeLessThanOrEqual(40);
    // The cathedral (its parts) is drawn apart, so a realistic model can replace it.
    const lm = built.landmarkGroups.get('notre-dame');
    expect(lm).toBeTruthy();
    const box = new THREE.Box3().setFromObject(lm);
    expect(box.max.y).toBeCloseTo(96, 0);
    // The rest is merged: a few meshes for the whole city, coloured per building.
    const meshes: any[] = [];
    group.traverse((o: any) => o.isMesh && !o.parent?.name?.startsWith('landmark') && meshes.push(o));
    expect(meshes.length).toBeLessThan(10);
    for (const m of meshes) expect(m.geometry.getAttribute('color')).toBeTruthy();
    // A dome rises above its drum: geometry over 40 m minus the roof, up to 40 m.
    const all = new THREE.Box3();
    for (const m of meshes) all.expandByObject(m);
    expect(all.max.y).toBeGreaterThan(30);
  });
});

describe('rivers and big cities', () => {
  it('knows where the river is: not on its island, not on a bridge', async () => {
    const { buildCity } = await import('../kits/drive/city.js' as string);
    const c = city();
    // A bridge across the river.
    c.roads.push({ kind: 'primary', name: 'Pont', width: 12, lanes: 2, oneway: false, bridge: true, pts: [[0, 140], [0, 280]] });
    const world: any = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), quality: 'low', onTime: () => undefined, renderer: { capabilities: { getMaxAnisotropy: () => 1 } } };
    const built = buildCity(world, c, {});
    // The river (x -300…300, z 150…270), its island (x -50…50, z 180…220) and the bridge on x = 0.
    expect(built.inWater(-200, 200)).toBe(true);
    expect(built.inWater(-20, 200)).toBe(false);
    expect(built.inWater(0.5, 160)).toBe(false);
    expect(built.inWater(-200, 100)).toBe(false);
  });

  it('cuts a big merged mesh into squares, every triangle kept once', async () => {
    const { splitByCells } = await import('../kits/drive/chunks.js' as string);
    const g = new THREE.PlaneGeometry(1600, 1600, 16, 16).rotateX(-Math.PI / 2);
    const tris = g.index.count / 3;
    const parts = splitByCells(g, 400);
    expect(parts).toHaveLength(16);
    expect(parts.reduce((n: number, p: any) => n + p.geometry.getAttribute('position').count / 3, 0)).toBe(tris);
    for (const p of parts) expect(p.geometry.getAttribute('uv')).toBeTruthy();
  });

  it('draws a big city near the start first and the rest a square at a time, the same as drawn at once', () => {
    // 60 blocks in a row, 100 m apart, from x = 0 to 5900.
    const blocks = Array.from({ length: 60 }, (_, k) => ({ kind: 'apartments', h: 18, pts: [[k * 100, 0], [k * 100 + 40, 0], [k * 100 + 40, 30], [k * 100, 30]] }));
    const base = { name: 'Row', country: 'France', center: { lat: 48.85, lon: 2.35 }, roads: [], buildings: blocks };
    const physicsFor = (walls: number[]) => ({ world: { createCollider: () => undefined }, RAPIER: { ColliderDesc: { trimesh: (_v: Float32Array, i: Uint32Array) => (walls.push(i.length / 6), { setFriction: () => ({ setRestitution: () => ({}) }) }) } } });
    const tris = (g: any) => g.children.reduce((n: number, m: any) => n + (m.geometry.index ? m.geometry.index.count : m.geometry.getAttribute('position').count) / 3, 0);

    const whole = new THREE.Group();
    const wallsWhole: number[] = [];
    const once = kit.buildBuildings(whole, structuredClone(base), { physics: physicsFor(wallsWhole) });
    expect(once.waiting()).toBe(0);

    const split = new THREE.Group();
    const wallsSplit: number[] = [];
    const squares: number[] = [];
    const later = kit.buildBuildings(split, structuredClone(base), { physics: physicsFor(wallsSplit), area: 600, near: 700, from: { x: 0, z: 0 }, onSquare: (ms: unknown[]) => squares.push(ms.length) });
    // Only the squares within 700 m of the start are drawn now (x 0…1200); the other 8 wait.
    expect(squares.length).toBe(2);
    expect(later.waiting()).toBe(8);
    // Drawing the rest, nearest first, a little at a time.
    // A clock that moves 0.25 ms each time it is read, so the count does not depend on how fast the PC is.
    let rounds = 0;
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.25));
    try {
      while (later.more(0, 0, 1, 1) > 0 && rounds < 10000) rounds++;
    } finally {
      now.mockRestore();
    }
    expect(rounds).toBeGreaterThan(8);
    expect(squares.length).toBe(10);
    // Every wall and roof is there, and every building has its walls for the physics.
    expect(tris(split)).toBe(tris(whole));
    expect(wallsSplit.reduce((a, b) => a + b, 0)).toBe(wallsWhole.reduce((a, b) => a + b, 0));
  });
});
