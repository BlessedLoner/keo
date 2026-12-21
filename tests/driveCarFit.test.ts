import { describe, expect, it } from 'vitest';

// three.js has no type declarations in this project, so it is loaded untyped (as the kit is).
/* eslint-disable @typescript-eslint/no-explicit-any */
type V3 = { x: number; y: number; z: number };
const THREE: any = await import('three' as string);
const { mergeGeometries } = (await import('three/addons/utils/BufferGeometryUtils.js' as string)) as { mergeGeometries: (g: unknown[]) => any };

/**
 * AI-made cars (a picture turned into a 3D model) come as one mesh with the wheels baked in, at any
 * scale and facing any way. These pretend AI models check that the kit fits them: nose forward,
 * real size, on its wheels, the wheels cut out so they turn, the physics wheels on its axles.
 */
type Fitted = {
  group: any;
  wheels: any[];
  size: { length: number; width: number; height: number; wheelRadius: number; wheelBase: number; track: number };
  fit: { facing: string; wheels: string };
  lamps: { position: V3 }[];
  dent(p: V3, a: number): void;
  repair(): void;
};
const kit = async () => (await import('../kits/drive/car.js' as string)) as { fitCarModel: (scene: unknown, opts?: Record<string, unknown>) => Fitted };

/** A pretend AI car, 4.5 m long facing +z before it is turned: low nose, cabin at the back, 4 tyres. */
function fakeAiCar(o: { turn: number; scale: number; wheels?: boolean; frontAxle?: number; rearAxle?: number; r?: number }) {
  const r = o.r ?? 0.34;
  const fa = o.frontAxle ?? 1.42;
  const ra = o.rearAxle ?? -1.33;
  const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d, 2, 2, 4).translate(x, y, z);
  const parts = [
    box(1.86, 0.42, 4.5, 0, 0.3 + 0.21, 0), // body sides, 0.3 m off the ground
    box(1.8, 0.22, 1.3, 0, 0.72 + 0.11, 1.55), // a low bonnet
    box(1.8, 0.4, 1.1, 0, 0.72 + 0.2, -1.65), // a higher boot
    box(1.5, 0.48, 1.9, 0, 0.72 + 0.24, -0.35), // the cabin, behind the middle
  ];
  if (o.wheels !== false)
    for (const z of [fa, ra])
      for (const x of [-0.8, 0.8]) parts.push(new THREE.CylinderGeometry(r, r, 0.25, 40, 1).rotateZ(Math.PI / 2).translate(x, r, z));
  const merged = mergeGeometries(parts)!;
  const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ color: '#888888' }));
  mesh.rotation.y = o.turn;
  mesh.scale.setScalar(o.scale);
  const scene = new THREE.Group(); // what a .glb gives: a scene with the mesh somewhere in it
  scene.add(mesh);
  return scene;
}

describe('fitting an AI-made car model', () => {
  for (const turn of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    it(`facing ${Math.round((turn * 180) / Math.PI)}° at 37× size: nose forward, real size, own wheels on the axles`, async () => {
      const { fitCarModel } = await kit();
      const car = fitCarModel(fakeAiCar({ turn, scale: 37 }), { style: 'sports' });
      expect(car.size.length).toBeCloseTo(4.5, 2);
      // The nose (low bonnet) points forward: the headlights are at +z, the tail lights at −z.
      expect(car.fit.facing).toBe('nose');
      expect(car.lamps[0]!.position.z).toBeGreaterThan(1.8);
      expect(car.lamps[2]!.position.z).toBeLessThan(-1.8);
      // Wheels found where they are: radius, track and wheelbase (2.75 m), centred between the axles.
      expect(car.fit.wheels).toBe('own');
      expect(Math.abs(car.size.wheelRadius - 0.34)).toBeLessThan(0.02);
      expect(car.size.track).toBeGreaterThan(0.72);
      expect(car.size.track).toBeLessThan(0.88);
      expect(Math.abs(car.size.wheelBase * 2 - 2.75)).toBeLessThan(0.03);
      // The model's own tyres were cut out into four turning pieces, each round its own centre.
      for (const w of car.wheels) {
        const spin = w.userData.spin;
        expect(spin.geometry.attributes.position.count).toBeGreaterThan(100);
        spin.geometry.computeBoundingBox();
        const c = spin.geometry.boundingBox.getCenter(new THREE.Vector3());
        expect(Math.hypot(c.y, c.z)).toBeLessThan(0.05);
        expect(w.position.y).toBeCloseTo(car.size.wheelRadius, 2);
      }
      // On the ground: the lowest point of the tyres is at 0.
      const box = new THREE.Box3().setFromObject(car.group);
      expect(box.min.y).toBeGreaterThan(-0.02);
      expect(box.min.y).toBeLessThan(0.02);
    });
  }

  it('a model whose wheels it cannot find still drives on the kit wheel layout', async () => {
    const { fitCarModel } = await kit();
    const car = fitCarModel(fakeAiCar({ turn: 0.0, scale: 1, wheels: false }), { style: 'suv', ownWheels: true });
    expect(car.fit.wheels).toBe('kit (none found)');
    expect(car.size.length).toBeCloseTo(4.8, 2);
    expect(car.size.wheelBase).toBeGreaterThan(1);
  });

  it('crashes dent the body and a repair puts it back', async () => {
    const { fitCarModel } = await kit();
    const car = fitCarModel(fakeAiCar({ turn: Math.PI, scale: 10 }), { style: 'sports' });
    const body = car.group.children[0].children[0];
    const before = (body.geometry.attributes.position.array as Float32Array).slice();
    car.dent(new THREE.Vector3(0, 0.7, 2.2), 1);
    const after = body.geometry.attributes.position.array as Float32Array;
    let moved = 0;
    for (let i = 0; i < after.length; i++) moved = Math.max(moved, Math.abs(after[i]! - before[i]!));
    expect(moved).toBeGreaterThan(0.02);
    expect(moved).toBeLessThanOrEqual(0.25 + 1e-6);
    car.repair();
    expect(Array.from(body.geometry.attributes.position.array as Float32Array)).toEqual(Array.from(before));
  });
});
