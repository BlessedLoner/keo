// Car models: a detailed procedural car (styles: super, hyper, gt, coupe, sports, muscle, luxury, suv,
// police), or a 3D model file (.glb, e.g. one Keo made with build__model) with the kit's wheels and lights.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { carbonTexture } from './textures.js';

/** Paint finishes for the garage's "sprays". */
export function paintMaterial(color = '#b0121b', finish = 'gloss') {
  const base = { color, envMapIntensity: 1.3 };
  if (finish === 'matte') return new THREE.MeshPhysicalMaterial({ ...base, metalness: 0.1, roughness: 0.62, clearcoat: 0.1, clearcoatRoughness: 0.6 });
  if (finish === 'metallic') return new THREE.MeshPhysicalMaterial({ ...base, metalness: 0.85, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.04 });
  if (finish === 'pearl') return new THREE.MeshPhysicalMaterial({ ...base, metalness: 0.5, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.03, iridescence: 0.9, iridescenceIOR: 1.6, sheen: 0.4, sheenColor: '#ffffff' });
  if (finish === 'chrome') return new THREE.MeshPhysicalMaterial({ ...base, metalness: 1, roughness: 0.06, clearcoat: 1 });
  // Solid paint: a coloured base under a clear lacquer (metal flakes are the 'metallic' finish).
  return new THREE.MeshPhysicalMaterial({ ...base, metalness: 0.05, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.05 });
}

/** Proportions per style: length, width, sill, beltline, roof, cabin start/end, hood drop, wheel radius. */
const STYLES = {
  super: { L: 4.55, W: 2.0, sill: 0.28, belt: 0.82, roof: 1.12, cab: [-0.55, 0.95], nose: 0.5, tail: 0.86, r: 0.36, wing: true, wb: 1.38 },
  sports: { L: 4.45, W: 1.9, sill: 0.3, belt: 0.92, roof: 1.3, cab: [-0.85, 0.75], nose: 0.6, tail: 0.92, r: 0.35, wing: false, wb: 1.36 },
  muscle: { L: 4.75, W: 1.95, sill: 0.33, belt: 1.0, roof: 1.36, cab: [-1.0, 0.45], nose: 0.82, tail: 0.98, r: 0.37, wing: true, wb: 1.45 },
  suv: { L: 4.8, W: 2.0, sill: 0.48, belt: 1.18, roof: 1.78, cab: [-1.85, 1.0], nose: 1.02, tail: 1.12, r: 0.42, wing: false, wb: 1.5 },
  // A low wedge with side intakes and engine louvres (mid-engine V12 hypercar shape).
  hyper: { L: 4.72, W: 2.06, sill: 0.25, belt: 0.78, roof: 1.1, cab: [-0.62, 1.08], nose: 0.44, tail: 0.84, r: 0.37, wing: false, wb: 1.38, fender: 0.03, taper: 0.3, wedge: true, intakes: true, louvres: true, lip: true },
  // Front-engine grand tourer: long bonnet, cabin set back, fender vents, round tail lamps.
  gt: { L: 4.7, W: 1.98, sill: 0.3, belt: 0.88, roof: 1.27, cab: [-1.3, 0.2], nose: 0.6, tail: 0.9, r: 0.36, wing: false, wb: 1.42, fender: 0.06, vents: true, roundTail: true },
  // Rear-engine coupé: rounded, a roof that slopes all the way to the tail, oval headlamps.
  coupe: { L: 4.5, W: 1.88, sill: 0.3, belt: 0.9, roof: 1.29, cab: [-1.5, 0.7], nose: 0.6, tail: 0.94, r: 0.35, wing: false, wb: 1.24, fastback: true, ovalLamps: true, lip: true },
  // Long, tall luxury saloon: upright chrome grille, chrome trim, no race parts.
  luxury: { L: 5.55, W: 2.0, sill: 0.42, belt: 1.12, roof: 1.58, cab: [-1.6, 0.55], nose: 1.0, tail: 1.04, r: 0.43, wing: false, wb: 1.68, luxury: true },
  police: { L: 4.95, W: 1.92, sill: 0.34, belt: 0.98, roof: 1.48, cab: [-1.35, 0.85], nose: 0.78, tail: 0.98, r: 0.36, wing: false, wb: 1.48 },
};

const clamp01 = (t) => Math.max(0, Math.min(1, t));

/** y at z along a polyline [[z, y], …] sorted by z (straight between points). */
function lineAt(pts, z) {
  if (z <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (z > pts[i][0]) continue;
    const [z0, y0] = pts[i - 1];
    const [z1, y1] = pts[i];
    return y0 + (y1 - y0) * ((z - z0) / Math.max(1e-6, z1 - z0));
  }
  return pts[pts.length - 1][1];
}

/** Points along a quadratic curve a → b bent towards c (a itself left out). */
function quadPts(out, [ax, ay], [cx, cy], [bx, by], n = 8) {
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    out.push([(1 - t) * (1 - t) * ax + 2 * (1 - t) * t * cx + t * t * bx, (1 - t) * (1 - t) * ay + 2 * (1 - t) * t * cy + t * t * by]);
  }
  return out;
}

/**
 * A smooth shell through cross-sections along the car: ring(z) gives the same number of [x, y]
 * points for every z, counter-clockwise seen from the front. A closed ring gets end caps; an open
 * one (a strip such as the roof skin) does not.
 */
function loft(zs, ring, closed = true) {
  const rings = zs.map((z) => ring(z));
  const M = rings[0].length;
  const pos = [];
  const idx = [];
  rings.forEach((r, i) => r.forEach(([x, y]) => pos.push(x, y, zs[i])));
  const span = closed ? M : M - 1;
  for (let i = 0; i < zs.length - 1; i++)
    for (let j = 0; j < span; j++) {
      const a = i * M + j;
      const b = i * M + ((j + 1) % M);
      const c = (i + 1) * M + j;
      const d = (i + 1) * M + ((j + 1) % M);
      idx.push(a, b, c, b, d, c);
    }
  if (closed)
    for (const i of [0, zs.length - 1]) {
      const r = rings[i];
      const k = pos.length / 3;
      pos.push(r.reduce((s, p) => s + p[0], 0) / M, r.reduce((s, p) => s + p[1], 0) / M, zs[i]);
      for (let j = 0; j < M; j++) {
        const a = i * M + j;
        const b = i * M + ((j + 1) % M);
        if (i === 0) idx.push(k, b, a);
        else idx.push(k, a, b);
      }
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Evenly spaced z values from a to b (about `step` apart, at least 2). */
function steps(a, b, step) {
  const n = Math.max(1, Math.ceil((b - a) / step));
  return Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);
}

function wheel(r, width, rimMat, tireMat) {
  const w = new THREE.Group();
  // Tyre: a rounded sidewall with a low profile, like a performance tyre.
  const tireProfile = [];
  for (let i = 0; i <= 14; i++) {
    const a = (i / 14) * Math.PI;
    tireProfile.push(new THREE.Vector2(r * 0.74 + Math.sin(a) * r * 0.26, -width / 2 + (1 - Math.cos(a)) * (width / 2)));
  }
  const tire = new THREE.Mesh(new THREE.LatheGeometry(tireProfile, 32).rotateZ(Math.PI / 2), tireMat);
  tire.castShadow = true;
  w.add(tire);
  // Dark barrel, then the brake disc seen through the spokes.
  w.add(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.72, r * 0.72, width * 0.8, 28, 1, true).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#0c0c0d', metalness: 0.3, roughness: 0.6, side: THREE.DoubleSide })));
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.6, r * 0.6, 0.03, 28).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#6d6f73', metalness: 0.9, roughness: 0.35 }));
  disc.position.x = width * 0.05;
  w.add(disc);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.15, r * 0.17, width * 0.2, 12).rotateZ(Math.PI / 2), rimMat);
  hub.position.x = width * 0.36;
  w.add(hub);
  // Ten thin spokes in five pairs, slightly dished.
  const spokeG = new THREE.BoxGeometry(width * 0.1, r * 0.56, r * 0.07);
  for (let k = 0; k < 10; k++) {
    const spoke = new THREE.Mesh(spokeG, rimMat);
    spoke.position.y = r * 0.42;
    spoke.rotation.x = 0.1;
    const holder = new THREE.Group();
    holder.add(spoke);
    holder.rotation.x = (Math.floor(k / 2) / 5) * Math.PI * 2 + (k % 2 ? 0.16 : -0.16);
    holder.position.x = width * 0.38;
    w.add(holder);
  }
  const lip = new THREE.Mesh(new THREE.TorusGeometry(r * 0.71, r * 0.03, 6, 40).rotateY(Math.PI / 2).translate(width * 0.41, 0, 0), rimMat);
  w.add(lip);
  return w;
}

/**
 * A procedural car with a smooth, curved body: it narrows towards the nose and tail, the sides
 * tuck in, the fenders rise over the wheels, and the glass cabin leans in towards the roof.
 * opts: { style, color, finish, rimColor, caliper, roofColor (a two-tone roof), police }.
 * Returns { group, wheels[4] (FL, FR, RL, RR), size, setBraking(on), setHeadlights(on),
 * setPaint(color, finish), dent(localPoint, amount), setDamage(health), update(time) }.
 */
export function createCarModel(opts = {}) {
  const st = STYLES[opts.style ?? 'sports'] ?? STYLES.sports;
  const police = opts.police || opts.style === 'police';
  const { L, W, sill, belt, roof, r } = st;
  const half = L / 2;
  const wb = st.wb;
  const group = new THREE.Group();
  const paint = paintMaterial(police ? '#f4f4f2' : (opts.color ?? '#a3101b'), opts.finish ?? 'gloss');
  const dark = new THREE.MeshStandardMaterial({ color: '#0d0e10', roughness: 0.55, metalness: 0.2 });
  const carbon = new THREE.MeshStandardMaterial({ map: carbonTexture(), roughness: 0.35, metalness: 0.3 });
  const glass = new THREE.MeshPhysicalMaterial({ color: '#0a0e14', metalness: 0.2, roughness: 0.04, opacity: 0.94, transparent: true, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 2.2 });
  const chrome = new THREE.MeshStandardMaterial({ color: opts.rimColor ?? '#c9ccd1', metalness: 1, roughness: 0.18 });
  // Wheels: brushed alloy that still reads at night (pure chrome only mirrors a dark sky).
  const alloy = new THREE.MeshStandardMaterial({ color: opts.rimColor ?? '#d6d9de', metalness: 0.75, roughness: 0.32 });
  const tireMat = new THREE.MeshStandardMaterial({ color: '#141414', roughness: 0.92 });
  const [c0, c1] = st.cab;

  // Side view: the top line (nose, bonnet, windscreen base … rear deck, tail) and the bottom line,
  // which rises round each wheel arch.
  const topLine = [[half, st.nose]];
  const bonnetBend = st.wedge ? [(half + c1 + 0.3) / 2, (st.nose + belt) / 2 + 0.03] : [c1 + 0.95, belt + 0.06];
  quadPts(topLine, [half, st.nose], bonnetBend, [c1 + 0.3, belt], 10);
  topLine.push([c0 - 0.1, belt + 0.02]);
  quadPts(topLine, [c0 - 0.1, belt + 0.02], [-half + 0.3, belt + 0.03], [-half, st.tail], 10);
  topLine.reverse();
  const arch = r + 0.07;
  const archTop = (z) => {
    let y = 0;
    for (const zc of [-wb, wb]) {
      const d = Math.abs(z - zc);
      if (d < arch) y = Math.max(y, r + Math.sqrt(arch * arch - d * d));
    }
    return y;
  };
  // Plan view: full width between the wheels, narrowing towards both ends.
  const end = (z) => clamp01((Math.abs(z) - (wb + 0.12)) / (half - wb - 0.12));
  const halfW = (z) => (W / 2) * (1 - (st.taper ?? 0.2) * end(z) ** 2.2);
  const botAt = (z) => Math.max(sill + 0.1 * end(z) ** 3, archTop(z));
  const topAt = (z) => lineAt(topLine, z) - 0.05 * end(z) ** 4;

  // Body cross-section: sides that tuck in at the bottom and round over at the shoulder; the top
  // dips between the fenders, which rise over the wheels.
  const SIDE = 8;
  const TOP = 8;
  const bodyRing = (z) => {
    const hw = halfW(z);
    const bot = botAt(z);
    const shoulder = Math.max(topAt(z), archTop(z) + (st.fender ?? 0.1), bot + 0.12);
    const mid = Math.max(topAt(z), bot + 0.12);
    const side = [];
    for (let k = 0; k <= SIDE; k++) {
      const v = k / SIDE;
      side.push([hw * (1 - 0.1 * (1 - v) ** 3 - 0.13 * v ** 3), bot + (shoulder - bot) * v]);
    }
    const pts = [...side];
    for (let k = 1; k < TOP; k++) {
      const u = 1 - (2 * k) / TOP;
      pts.push([hw * 0.87 * u, mid + (shoulder - mid) * Math.abs(u) ** 3 + 0.035 * (1 - u * u)]);
    }
    for (let k = SIDE; k >= 0; k--) pts.push([-side[k][0], side[k][1]]);
    pts.push([0, bot]);
    return pts;
  };
  const bodyG = loft(steps(-half, half, 0.05), bodyRing);
  const body = new THREE.Mesh(bodyG, paint);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // Dark wheel wells, so the arches show a cavity and not the far side of the car.
  for (const zc of [-wb, wb]) {
    const well = new THREE.Mesh(new THREE.CylinderGeometry(arch - 0.01, arch - 0.01, W * 0.82, 20, 1, true, -Math.PI / 2, Math.PI).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#060606', roughness: 1, side: THREE.BackSide }));
    well.position.set(0, r, zc);
    group.add(well);
  }

  // Cabin: tinted glass that leans in towards the roof, a raked windscreen and a curved rear window.
  const cabTop = [[c0 - 0.2, belt - 0.02]];
  quadPts(cabTop, [c0 - 0.2, belt - 0.02], st.fastback ? [c0 + 0.55, roof - 0.32] : [c0 - 0.05, roof - 0.18], [c0 + (st.fastback ? 0.9 : 0.3), roof - 0.1], 8);
  quadPts(cabTop, [c0 + 0.3, roof - 0.1], [(c0 + c1) / 2, roof - 0.02], [c1 - 0.25, roof - 0.08], 8);
  quadPts(cabTop, [c1 - 0.25, roof - 0.08], [c1 + 0.05, roof - 0.12], [c1 + 0.38, belt - 0.02], 8);
  const cabBase = belt - 0.03;
  const cabRing = (z, grow = 0) => {
    const top = Math.max(cabBase + 0.01, lineAt(cabTop, z)) + grow;
    const hb = halfW(z) * 0.84 + grow;
    const ht = hb * 0.78;
    const h = top - cabBase;
    const pts = [];
    for (let k = 0; k <= 4; k++) pts.push([hb + (ht - hb) * (k / 4), cabBase + h * 0.85 * (k / 4)]);
    for (let k = 1; k < 8; k++) {
      const u = 1 - (2 * k) / 8;
      pts.push([ht * u * (1 - 0.08 * Math.abs(u)), cabBase + h * (0.85 + 0.15 * (1 - u * u))]);
    }
    for (let k = 4; k >= 0; k--) pts.push([-pts[k][0], pts[k][1]]);
    pts.push([0, cabBase]);
    return pts;
  };
  const cabin = new THREE.Mesh(loft(steps(c0 - 0.2, c1 + 0.38, 0.05), (z) => cabRing(z)), glass);
  cabin.castShadow = true;
  group.add(cabin);
  // Painted roof skin over the middle of the glass, with pillars down to the body.
  const roofRing = (z) => cabRing(z, 0.012).slice(3, 14);
  const roofPaint = opts.roofColor ? paintMaterial(opts.roofColor, opts.finish ?? 'gloss') : paint;
  const roofPanel = new THREE.Mesh(loft(steps(c0 + (st.fastback ? 0.9 : 0.32), c1 - 0.3, 0.05), roofRing, false), roofPaint);
  group.add(roofPanel);
  const pillar = (zs) => {
    for (const s of [-1, 1]) {
      const pts = zs.map((z) => {
        const ring = cabRing(z, 0.015);
        const p = ring[s > 0 ? 3 : ring.length - 5];
        return new THREE.Vector3(p[0], p[1], z);
      });
      group.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.045, 6), paint));
    }
  };
  pillar(steps(c1 - 0.3, c1 + 0.38, 0.05)); // A pillars along the windscreen
  pillar(steps(c0 - 0.2, c0 + 0.32, 0.05)); // C pillars
  // B pillars: dark strips between the front and rear side windows.
  for (const s of [-1, 1]) {
    const zb = (c0 + c1) / 2 - 0.15;
    const ring = cabRing(zb, 0.006);
    const lo = ring[s > 0 ? 0 : 16];
    const hi = ring[s > 0 ? 4 : 12];
    const pts = [new THREE.Vector3(lo[0], lo[1], zb), new THREE.Vector3(hi[0], hi[1], zb)];
    group.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 2, 0.035, 5), dark));
  }
  // Chrome trim along the bottom of the side windows.
  for (const s of [-1, 1]) {
    const pts = steps(c0 - 0.05, c1 + 0.2, 0.25).map((z) => new THREE.Vector3(s * (halfW(z) * 0.845 + 0.01), cabBase + 0.01, z));
    group.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.012, 4), chrome));
  }

  // Lights on the nose and tail, following the shape.
  const headMat = new THREE.MeshStandardMaterial({ color: '#dfe8f2', emissive: '#e6f0ff', emissiveIntensity: 2.4, roughness: 0.1 });
  const drlMat = new THREE.MeshStandardMaterial({ color: '#e8f0ff', emissive: '#f2f7ff', emissiveIntensity: 3, roughness: 0.2 });
  const tailMat = new THREE.MeshStandardMaterial({ color: '#3a0306', emissive: '#ff1428', emissiveIntensity: 1.6, roughness: 0.2 });
  const zf = half - 0.1;
  const noseY = topAt(zf) - 0.09;
  for (const s of [-1, 1]) {
    const hw = halfW(zf);
    const lampG = st.ovalLamps ? new THREE.SphereGeometry(0.11, 16, 10).scale(1, 0.75, 0.5) : st.luxury ? new THREE.BoxGeometry(0.34, 0.09, 0.06) : new THREE.CapsuleGeometry(0.06, 0.3, 4, 10).rotateZ(Math.PI / 2);
    const lamp = new THREE.Mesh(lampG, headMat);
    lamp.position.set(s * (hw - (st.luxury ? 0.36 : 0.3)), st.ovalLamps ? topAt(half - 0.35) - 0.02 : noseY, st.ovalLamps ? half - 0.33 : half - 0.02);
    lamp.rotation.y = st.ovalLamps ? 0 : s * -0.42;
    if (st.ovalLamps) lamp.rotation.x = -0.5;
    group.add(lamp);
    // Daytime running light: a thin bright line under the lamp.
    const drl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.018, 0.02), drlMat);
    drl.position.set(s * (hw - 0.28), noseY - 0.08, half + 0.0);
    drl.rotation.y = s * -0.42;
    group.add(drl);
    // Door mirror on a short arm, glass facing back.
    const mx = s * (halfW(c1) * 0.84 + 0.16);
    const mirror = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 8).scale(1.15, 0.7, 0.8), paint);
    mirror.position.set(mx, belt + 0.11, c1 + 0.02);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.025, 0.04), dark);
    arm.position.set(mx - s * 0.09, belt + 0.07, c1 + 0.05);
    const face = new THREE.Mesh(new THREE.CircleGeometry(0.055, 12).scale(1.1, 0.65, 1), chrome);
    face.position.set(mx, belt + 0.11, c1 - 0.035);
    face.rotation.y = Math.PI;
    group.add(mirror, arm, face);
  }
  const zr = -half + 0.06;
  const tailY = topAt(zr) - 0.1;
  const tailPts = [];
  for (let k = 0; k <= 12; k++) {
    const u = -1 + (2 * k) / 12;
    tailPts.push(new THREE.Vector3(u * halfW(-half) * 0.95, tailY, -half - 0.015 + 0.05 * u * u));
  }
  group.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(tailPts), 40, 0.03, 6), tailMat));
  for (const s of [-1, 1]) {
    if (st.roundTail) {
      for (const k of [0, 1]) {
        const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.05, 18).rotateX(Math.PI / 2), tailMat);
        ring.position.set(s * (halfW(-half) * (0.5 + 0.24 * k)), tailY - 0.04, -half + 0.02 - 0.03 * k);
        group.add(ring);
      }
      continue;
    }
    const unit = new THREE.Mesh(new THREE.BoxGeometry(st.luxury ? 0.16 : 0.42, st.luxury ? 0.3 : 0.11, 0.05), tailMat);
    unit.position.set(s * (halfW(-half) * (st.luxury ? 0.86 : 0.72)), tailY - (st.luxury ? 0.12 : 0.02), -half + 0.02);
    unit.rotation.y = s * 0.3;
    group.add(unit);
  }
  const third = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.035, 0.04), tailMat);
  third.position.set(0, lineAt(cabTop, c0 + 0.3) + 0.01, c0 + 0.3);
  group.add(third);
  const plate = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.12, 0.02), new THREE.MeshStandardMaterial({ color: '#e8e8e2', roughness: 0.5 }));
  plate.position.set(0, botAt(-half) + 0.14, -half - 0.01);
  group.add(plate);

  // Splitter, diffuser, side skirts, exhausts, spoiler, grille.
  const trimMat = st.luxury ? chrome : carbon;
  const splitter = new THREE.Mesh(new THREE.BoxGeometry(halfW(half) * 2 - 0.1, 0.04, 0.3), st.luxury ? dark : carbon);
  splitter.position.set(0, botAt(half) - 0.02, half - 0.1);
  group.add(splitter);
  const diffuser = new THREE.Mesh(new THREE.BoxGeometry(halfW(-half) * 2 - 0.3, st.luxury ? 0.05 : 0.12, 0.3), st.luxury ? dark : carbon);
  diffuser.position.set(0, botAt(-half) - 0.02, -half + 0.12);
  group.add(diffuser);
  for (const s of [-1, 1]) {
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.06, st.luxury ? 0.03 : 0.08, wb * 2 - arch * 2 - 0.1), trimMat);
    skirt.position.set(s * (W / 2 - 0.06), sill + 0.02, 0);
    group.add(skirt);
    if (st.luxury) continue;
    const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.18, 14, 1, true).rotateX(Math.PI / 2), chrome);
    ex.position.set(s * (st.wedge ? 0.12 : 0.42), botAt(-half) + 0.02, -half);
    group.add(ex);
  }
  if (st.wing && !police) {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(halfW(-half + 0.3) * 2 - 0.1, 0.04, 0.32), carbon);
    wing.position.set(0, st.tail + 0.26, -half + 0.28);
    group.add(wing);
    for (const s of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.24, 0.12), carbon);
      post.position.set(s * 0.55, st.tail + 0.13, -half + 0.3);
      group.add(post);
    }
  }
  if (st.luxury) {
    // An upright chrome grille with vertical bars, and chrome along the whole beltline.
    const gw = 0.62;
    const gy0 = botAt(half) + 0.2;
    const gy1 = st.nose - 0.02;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(gw + 0.08, gy1 - gy0 + 0.08, 0.06), chrome);
    frame.position.set(0, (gy0 + gy1) / 2, half + 0.02);
    group.add(frame);
    const back = new THREE.Mesh(new THREE.BoxGeometry(gw, gy1 - gy0, 0.02), dark);
    back.position.set(0, (gy0 + gy1) / 2, half + 0.052);
    group.add(back);
    for (let k = 0; k < 11; k++) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.016, gy1 - gy0, 0.03), chrome);
      bar.position.set(-gw / 2 + 0.03 + (k * (gw - 0.06)) / 10, (gy0 + gy1) / 2, half + 0.06);
      group.add(bar);
    }
    for (const s of [-1, 1]) {
      const pts = steps(-half + 0.35, half - 0.4, 0.25).map((z) => new THREE.Vector3(s * (halfW(z) * 0.985), belt - 0.12, z));
      group.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.012, 4), chrome));
    }
  } else {
    // A wedge nose has only a thin, low intake; other cars a grille.
    const grille = new THREE.Mesh(new THREE.BoxGeometry(halfW(half) * (st.wedge ? 1.25 : 1.0), st.wedge ? 0.06 : 0.13, 0.04), dark);
    grille.position.set(0, botAt(half) + (st.wedge ? 0.06 : 0.14), half - (st.wedge ? 0.03 : 0.005));
    group.add(grille);
  }
  // Side intakes in front of the rear wheels, louvres over the engine, a lip spoiler on the tail.
  if (st.intakes) {
    for (const s of [-1, 1]) {
      const z = -wb + arch + 0.38;
      const intake = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.24, 0.62), dark);
      intake.position.set(s * (halfW(z) - 0.005), sill + 0.34, z);
      intake.rotation.x = 0.25;
      group.add(intake);
    }
  }
  if (st.louvres) {
    for (let k = 0; k < 5; k++) {
      const z = c0 - 0.35 - k * 0.17;
      const slat = new THREE.Mesh(new THREE.BoxGeometry(halfW(z) * 1.1, 0.02, 0.07), dark);
      slat.position.set(0, topAt(z) + 0.045, z);
      group.add(slat);
    }
  }
  if (st.lip) {
    const lip = new THREE.Mesh(new THREE.BoxGeometry(halfW(-half + 0.15) * 1.7, 0.03, 0.12), st.wedge ? carbon : paint);
    lip.position.set(0, topAt(-half + 0.12) + 0.03, -half + 0.12);
    lip.rotation.x = 0.2;
    group.add(lip);
  }
  if (st.vents) {
    for (const s of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const z = wb - arch - 0.12 - k * 0.07;
        const v = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.15, 0.025), dark);
        v.position.set(s * (halfW(z) - 0.01), sill + 0.42, z);
        group.add(v);
      }
    }
  }

  // Police: black doors (a skin over the body sides) and a light bar.
  let bar = null;
  if (police) {
    paint.color.set('#f4f4f2');
    const black = paintMaterial('#0b0b0c', 'gloss');
    for (const s of [-1, 1]) {
      const strip = (z) => {
        const ring = bodyRing(z);
        const side = ring.slice(1, SIDE - 1).map(([x, y]) => [x * 1.006, y]);
        return s > 0 ? side : side.map(([x, y]) => [-x, y]).reverse();
      };
      group.add(new THREE.Mesh(loft(steps(c0 - 0.4, c1 + 0.1, 0.05), strip, false), black));
    }
    const red = new THREE.MeshStandardMaterial({ color: '#300', emissive: '#ff1010', emissiveIntensity: 0 });
    const blue = new THREE.MeshStandardMaterial({ color: '#003', emissive: '#1a3cff', emissiveIntensity: 0 });
    bar = new THREE.Group();
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.08, 0.28), dark);
    const lr = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.1, 0.24), red);
    lr.position.x = -0.3;
    const lb = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.1, 0.24), blue);
    lb.position.x = 0.3;
    lr.position.y = lb.position.y = 0.08;
    bar.add(base, lr, lb);
    bar.position.set(0, lineAt(cabTop, (c0 + c1) / 2) + 0.05, (c0 + c1) / 2);
    bar.userData = { red, blue };
    group.add(bar);
  }

  // Wheels: FL, FR, RL, RR (positions used by the physics too), each with a brake caliper.
  const caliperMat = new THREE.MeshStandardMaterial({ color: opts.caliper ?? (police || st.luxury ? '#222' : '#c4161c'), roughness: 0.4, metalness: 0.3 });
  const wheels = [];
  for (const [z, s] of [
    [wb, -1],
    [wb, 1],
    [-wb, -1],
    [-wb, 1],
  ]) {
    const w = wheel(r, 0.26, alloy, tireMat);
    if (s < 0) w.rotation.y = Math.PI;
    const holder = new THREE.Group();
    holder.position.set(s * (W / 2 - 0.16), r, z);
    holder.add(w);
    const caliper = new THREE.Mesh(new THREE.BoxGeometry(0.06, r * 0.42, r * 0.22), caliperMat);
    caliper.position.set(s * -0.03, r * 0.3, -0.1);
    holder.add(caliper);
    holder.userData.spin = w;
    holder.userData.side = s;
    group.add(holder);
    wheels.push(holder);
  }

  // Crash damage: dents pushed into the body skin, and lights that break.
  const rest = Float32Array.from(bodyG.getAttribute('position').array);
  let dentTotal = 0;
  let health = 1;
  let paintNow = paint;

  return {
    group,
    wheels,
    paint,
    size: { length: L, width: W, height: roof, wheelRadius: r, wheelBase: wb, track: W / 2 - 0.16 },
    setBraking(on) {
      tailMat.emissiveIntensity = on ? 5 : 1.6;
    },
    setHeadlights(on) {
      const broken = health < 0.3;
      headMat.emissiveIntensity = on && !broken ? 2.4 : 0.3;
      drlMat.emissiveIntensity = broken ? 0.2 : 3;
    },
    setPaint(color, finish) {
      const m = paintMaterial(color, finish);
      group.traverse((o) => {
        if (o.isMesh && o.material === paint) o.material = m;
      });
      this.paint = m;
      paintNow = m;
    },
    /** A dent where the car was hit (point in the car's own space), sized by the crash (0–1). */
    dent(point, amount) {
      if (dentTotal > 1.6) return;
      const a = Math.min(0.12, 0.04 + amount * 0.1);
      dentTotal += a;
      const pos = bodyG.getAttribute('position');
      const p = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i);
        const d = p.distanceTo(point);
        if (d > 0.7) continue;
        const k = a * (1 - d / 0.7) ** 2;
        // Pushed in towards the middle of the car, never further than 0.25 m from where it was made.
        const inward = new THREE.Vector3(-p.x, (0.6 - p.y) * 0.3, -p.z * 0.6).normalize();
        p.addScaledVector(inward, k);
        const ox = rest[i * 3];
        const oy = rest[i * 3 + 1];
        const oz = rest[i * 3 + 2];
        const off = new THREE.Vector3(p.x - ox, p.y - oy, p.z - oz);
        if (off.length() > 0.25) off.setLength(0.25);
        pos.setXYZ(i, ox + off.x, oy + off.y, oz + off.z);
      }
      pos.needsUpdate = true;
      bodyG.computeVertexNormals();
    },
    /** Repairs every dent. */
    repair() {
      bodyG.getAttribute('position').array.set(rest);
      bodyG.getAttribute('position').needsUpdate = true;
      bodyG.computeVertexNormals();
      dentTotal = 0;
      this.setDamage(1);
    },
    /** Lights break and the paint dulls as the car takes damage (1 = new, 0 = wrecked). */
    setDamage(h) {
      health = h;
      const m = paintNow;
      m.userData.rough ??= m.roughness;
      m.roughness = h > 0.5 ? m.userData.rough : Math.min(0.7, m.userData.rough + (0.5 - h) * 0.6);
      if (h < 0.3) {
        headMat.emissiveIntensity = Math.min(headMat.emissiveIntensity, 0.3);
        drlMat.emissiveIntensity = 0.2;
      }
    },
    get health() {
      return health;
    },
    update(time, sirenOn = true) {
      if (!bar) return;
      const phase = Math.floor(time * 8) % 4;
      bar.userData.red.emissiveIntensity = sirenOn && phase < 2 ? 9 : 0;
      bar.userData.blue.emissiveIntensity = sirenOn && phase >= 2 ? 9 : 0;
    },
  };
}

const loader = new GLTFLoader();

/** Real lengths by class (metres): an AI model comes at any scale. */
const LENGTHS = { super: 4.6, hyper: 4.75, gt: 4.7, coupe: 4.5, luxury: 5.5, sports: 4.5, muscle: 4.85, suv: 4.8, police: 4.9 };

/**
 * A car from a 3D model file (.glb), for example one Keo made with AI from a picture: fitted by
 * fitCarModel so it faces forward, is a real car's size, sits on its own wheels and drives.
 */
export async function loadCarModel(url, opts = {}) {
  const gltf = await loader.loadAsync(url);
  return fitCarModel(gltf.scene, opts);
}

/**
 * Fits any car model to the kit, so an AI-made car drives like the built-in ones:
 *  1. turns it so its length runs along z and its nose points forward (+z): the nose is the lower
 *     end of the car, the cabin sits towards the back;
 *  2. scales it to a real length for its class and sets its tyres on the ground;
 *  3. finds its wheels (the four patches that touch the ground), measures their size, track and
 *     axles, and centres the car between its axles so the physics wheels sit exactly on them;
 *  4. cuts its own wheels out of the body so they turn and steer (or adds the kit's wheels when
 *     the model has none it can find);
 *  5. adds head and tail lights, and lets crashes dent the body.
 * opts: { style, length (m), turn (radians: skips the facing guess), front: '+z' | '-z' (the model's
 * nose after turning), wheelRadius (m), ownWheels: true | false (default: cut its own when found) }
 * The result has `fit`: what was found ({ facing, wheels: 'own' | 'kit', axles, radius, … }).
 */
export function fitCarModel(scene, opts = {}) {
  scene.updateMatrixWorld(true);
  // Everything baked into one space, so the measurements below are simple.
  const parts = [];
  scene.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    let g = o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
    for (const k of Object.keys(g.morphAttributes ?? {})) delete g.morphAttributes[k];
    parts.push({ g, material: o.material });
  });
  if (!parts.length) throw new Error('The car model has no meshes.');
  const each = (fn) => {
    for (const { g } of parts) {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) fn(p.getX(i), p.getY(i), p.getZ(i), i, p);
    }
  };
  const transform = (m) => {
    for (const { g } of parts) g.applyMatrix4(m);
  };
  const bounds = () => {
    const b = new THREE.Box3();
    for (const { g } of parts) {
      g.computeBoundingBox();
      b.union(g.boundingBox);
    }
    return b;
  };

  // 1. Length along z.
  let b = bounds();
  let size = b.getSize(new THREE.Vector3());
  let facing = 'given';
  if (opts.turn !== undefined) transform(new THREE.Matrix4().makeRotationY(opts.turn));
  else if (size.x > size.z) transform(new THREE.Matrix4().makeRotationY(Math.PI / 2));

  // 2. Real size, on the ground, centred.
  b = bounds();
  size = b.getSize(new THREE.Vector3());
  const length = opts.length ?? LENGTHS[opts.style] ?? 4.6;
  const s = length / Math.max(size.z, 1e-6);
  const c = b.getCenter(new THREE.Vector3());
  transform(new THREE.Matrix4().makeScale(s, s, s).multiply(new THREE.Matrix4().makeTranslation(-c.x, -b.min.y, -c.z)));
  b = bounds();
  size = b.getSize(new THREE.Vector3());
  const H = size.y;

  // Nose forward: the nose is lower than the tail; when that is too close to call, the cabin
  // (the highest part) sits behind the middle.
  if (opts.turn === undefined) {
    if (opts.front) facing = 'given';
    let front = opts.front === '-z' ? -1 : opts.front === '+z' ? 1 : 0;
    if (!front) {
      const end = size.z * 0.12;
      let topPlus = 0;
      let topMinus = 0;
      let roofZ = 0;
      let roofN = 0;
      each((x, y, z) => {
        if (z > b.max.z - end) topPlus = Math.max(topPlus, y);
        if (z < b.min.z + end) topMinus = Math.max(topMinus, y);
        if (y > H * 0.85) {
          roofZ += z;
          roofN++;
        }
      });
      const roof = roofN ? roofZ / roofN : 0;
      if (Math.abs(topPlus - topMinus) > H * 0.04) {
        front = topPlus < topMinus ? 1 : -1;
        facing = 'nose';
      } else {
        front = roof <= 0 ? 1 : -1;
        facing = 'cabin';
      }
    }
    if (front < 0) {
      transform(new THREE.Matrix4().makeRotationY(Math.PI));
      b = bounds();
    }
  }

  // 3. Wheels: what touches the ground. Four patches: left/right, front/back (the biggest gap in z).
  const low = [];
  const reach = Math.max(0.04, H * 0.06);
  each((x, y, z) => {
    if (y < b.min.y + reach && Math.abs(x) > size.x * 0.12) low.push([x, y, z]);
  });
  let fit = null;
  if (low.length >= 16) {
    const zs = low.map((p) => p[2]).sort((a, bb) => a - bb);
    let gap = 0;
    let split = 0;
    for (let i = 1; i < zs.length; i++)
      if (zs[i] - zs[i - 1] > gap) {
        gap = zs[i] - zs[i - 1];
        split = (zs[i] + zs[i - 1]) / 2;
      }
    const groups = { fl: [], fr: [], rl: [], rr: [] };
    for (const p of low) groups[(p[2] > split ? 'f' : 'r') + (p[0] < 0 ? 'l' : 'r')].push(p);
    const enough = Object.values(groups).every((g) => g.length >= 3);
    if (gap > size.z * 0.2 && enough) {
      const mean = (g, k) => g.reduce((a, p) => a + p[k], 0) / g.length;
      const frontZ = (mean(groups.fl, 2) + mean(groups.fr, 2)) / 2;
      const rearZ = (mean(groups.rl, 2) + mean(groups.rr, 2)) / 2;
      const track = (-mean(groups.fl, 0) + mean(groups.fr, 0) - mean(groups.rl, 0) + mean(groups.rr, 0)) / 4;
      // Radius from each contact patch: a circle cut at height h is √(2rh − h²) wide each side,
      // so r = (half² + h²) / 2h. The middle two of the four, so one odd patch does not spoil it.
      const radii = [];
      for (const [g, az] of [
        [groups.fl, frontZ],
        [groups.fr, frontZ],
        [groups.rl, rearZ],
        [groups.rr, rearZ],
      ]) {
        const half = Math.max(...g.map((p) => Math.abs(p[2] - az)));
        const hgt = Math.max(1e-3, Math.max(...g.map((p) => p[1])) - b.min.y);
        radii.push((half * half + hgt * hgt) / (2 * hgt));
      }
      radii.sort((a, bb) => a - bb);
      const r = (radii[1] + radii[2]) / 2;
      // Tyres touch the ground in short, round patches; a flat floor or a skirt does not.
      const compact = Object.values(groups).every((g) => Math.max(...g.map((p) => p[2])) - Math.min(...g.map((p) => p[2])) < 0.9);
      if (compact && r > 0.22 && r < 0.6) {
        // Refine on the tyre itself: at axle height the tyre is the outermost part of the wheel, with
        // the empty wheel arch around it. Its front and back edges there give the radius and the axle
        // (the patch alone reads small on coarse meshes). Repeated, as the axle height is the radius.
        const band = (side, az) => {
          const pts = [];
          each((x, y, z) => {
            if (Math.sign(x) === side && Math.abs(Math.abs(x) - track) < 0.16 && Math.abs(z - az) < r * 1.8) pts.push(y - b.min.y, z);
          });
          return pts;
        };
        const edges = (pts, az, R) => {
          // Points at the axle's height, by distance from the axle on each side; stop at the arch gap.
          const out = [];
          for (const dir of [1, -1]) {
            const ds = [];
            for (let i = 0; i < pts.length; i += 2) if (Math.abs(pts[i] - R) < 0.035 && (pts[i + 1] - az) * dir > 0) ds.push((pts[i + 1] - az) * dir);
            ds.sort((a, bb) => a - bb);
            let last = 0;
            for (const d of ds) {
              if (d - last > 0.045 && last > R * 0.6) break;
              last = d;
            }
            out.push(last);
          }
          return out; // [ahead, behind]
        };
        const wheelsAt = [
          [-1, frontZ],
          [1, frontZ],
          [-1, rearZ],
          [1, rearZ],
        ].map(([side, az]) => ({ side, az, pts: band(side, az) }));
        let R = r;
        const axle = [frontZ, rearZ];
        for (let pass = 0; pass < 3; pass++) {
          const radii2 = [];
          const centres = [[], []];
          wheelsAt.forEach((w, k) => {
            const [ahead, behind] = edges(w.pts, axle[k < 2 ? 0 : 1], R);
            if (ahead > R * 0.6 && behind > R * 0.6 && ahead < R * 1.5 && behind < R * 1.5) {
              radii2.push((ahead + behind) / 2);
              centres[k < 2 ? 0 : 1].push(axle[k < 2 ? 0 : 1] + (ahead - behind) / 2);
            }
          });
          if (radii2.length < 2) break;
          radii2.sort((a, bb) => a - bb);
          R = radii2[Math.floor(radii2.length / 2)];
          for (const k of [0, 1]) if (centres[k].length) axle[k] = centres[k].reduce((a, v) => a + v, 0) / centres[k].length;
        }
        if (!(R > 0.22 && R < 0.6)) R = r;
        fit = { frontZ: axle[0], rearZ: axle[1], track: Math.max(0.55, Math.min(1.1, track)), r: opts.wheelRadius ?? R };
      }
    }
  }
  const found = !!fit;
  if (!fit) {
    const r = opts.wheelRadius ?? Math.max(0.3, Math.min(0.45, H * 0.27));
    fit = { frontZ: size.z * 0.31, rearZ: -size.z * 0.31, track: size.x / 2 - 0.18, r };
  }
  // Centre the car between its axles: the physics puts its wheels at ±wheelBase.
  const mid = (fit.frontZ + fit.rearZ) / 2;
  if (Math.abs(mid) > 1e-4) transform(new THREE.Matrix4().makeTranslation(0, 0, -mid));
  const wb = (fit.frontZ - fit.rearZ) / 2;
  const { r, track } = fit;
  b = bounds();
  size = b.getSize(new THREE.Vector3());

  // 4. Cut the model's own wheels out: every triangle wholly inside a wheel's circle, on its side.
  const centres = [
    [-track, wb],
    [track, wb],
    [-track, -wb],
    [track, -wb],
  ];
  const wheelTris = centres.map(() => []); // per wheel: [partIndex, a, b, c]
  const keep = parts.map(() => []);
  const cut = opts.ownWheels !== false && found;
  parts.forEach(({ g, material }, pi) => {
    const idx = g.index.array;
    const p = g.attributes.position;
    const which = (i) => {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      for (let w = 0; w < 4; w++) {
        const [cx, cz] = centres[w];
        if (Math.sign(x) !== Math.sign(cx) || Math.abs(x) < Math.abs(cx) - 0.22 || Math.abs(x) > Math.abs(cx) + 0.22) continue;
        if (Math.hypot(y - r, z - cz) <= r * 1.02) return w;
      }
      return -1;
    };
    const many = Array.isArray(material);
    for (let t = 0; t < idx.length; t += 3) {
      const w = cut && !many ? which(idx[t]) : -1;
      if (w >= 0 && which(idx[t + 1]) === w && which(idx[t + 2]) === w) wheelTris[w].push([pi, idx[t], idx[t + 1], idx[t + 2]]);
      else keep[pi].push(idx[t], idx[t + 1], idx[t + 2]);
    }
  });
  const own = cut && wheelTris.every((list) => list.length >= 24);
  if (!own)
    // Not a clean cut: leave the model whole.
    parts.forEach(({ g }, pi) => {
      keep[pi] = [...g.index.array];
    });

  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const bodyGeos = [];
  parts.forEach(({ g, material }, pi) => {
    g.setIndex(keep[pi]);
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    for (const m of [material].flat()) if (m && 'envMapIntensity' in m) m.envMapIntensity = 1.3;
    body.add(mesh);
    bodyGeos.push(g);
  });

  // The wheels: the model's own (each in its own piece that spins), or the kit's.
  const base = own || opts.ownWheels === true ? null : createCarModel({ style: opts.style ?? 'sports' });
  const wheels = centres.map(([x, z], w) => {
    const holder = new THREE.Group();
    holder.position.set(x, r, z);
    holder.userData.side = Math.sign(x);
    if (own) {
      const list = wheelTris[w];
      const { material } = parts[list[0][0]];
      const geo = new THREE.BufferGeometry();
      const src = parts[list[0][0]].g.attributes;
      for (const [name, attr] of Object.entries(src)) {
        const arr = new attr.array.constructor(list.length * 3 * attr.itemSize);
        let o = 0;
        for (const [pi, ...tri] of list) {
          const a = parts[pi].g.attributes[name];
          for (const i of tri) for (let k = 0; k < attr.itemSize; k++) arr[o++] = a.array[i * attr.itemSize + k];
        }
        geo.setAttribute(name, new THREE.BufferAttribute(arr, attr.itemSize, attr.normalized));
      }
      geo.translate(-x, -r, -z);
      const spin = new THREE.Mesh(geo, material);
      spin.castShadow = true;
      holder.add(spin);
      holder.userData.spin = spin;
    } else if (opts.ownWheels !== true) {
      const wheelMesh = base.wheels[0].userData.spin.clone();
      if (x < 0) wheelMesh.rotation.y = Math.PI;
      holder.add(wheelMesh);
      holder.userData.spin = wheelMesh;
    }
    group.add(holder);
    return holder;
  });

  // 5. Lights: glowing lamps on the nose and the tail, at the height of the front and back ends.
  const lamp = (color) => new THREE.MeshBasicMaterial({ color, toneMapped: false });
  const headMat = lamp('#ffffff');
  const tailMat = lamp('#ff2a1f');
  const endTop = (sign) => {
    const end = sign > 0 ? b.max.z : -b.min.z;
    let top = 0;
    let far = 0;
    for (const g of bodyGeos) {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const z = p.getZ(i) * sign;
        if (z > end - 0.25) {
          top = Math.max(top, p.getY(i));
          far = Math.max(far, z);
        }
      }
    }
    return { top, far };
  };
  const lamps = [];
  for (const [sign, mat, w, h] of [
    [1, headMat, 0.28, 0.08],
    [-1, tailMat, 0.32, 0.07],
  ]) {
    const { top, far } = endTop(sign);
    const y = Math.max(r * 1.4, top - (sign > 0 ? 0.12 : 0.1));
    for (const side of [-1, 1]) {
      // Pull the lamp back onto the body's surface at that spot.
      let surf = -Infinity;
      for (const g of bodyGeos) {
        const p = g.attributes.position;
        for (let i = 0; i < p.count; i++) if (Math.abs(p.getX(i) - side * size.x * 0.32) < 0.12 && Math.abs(p.getY(i) - y) < 0.1) surf = Math.max(surf, p.getZ(i) * sign);
      }
      const z = (Number.isFinite(surf) ? surf : far - 0.05) + 0.012;
      const m = new THREE.Mesh(new THREE.CircleGeometry(0.5, 20).scale(w, h * 2, 1), mat);
      m.position.set(side * size.x * 0.32, y, z * sign);
      if (sign < 0) m.rotation.y = Math.PI;
      group.add(m);
      lamps.push(m);
    }
  }
  headMat.color.setScalar(1.6);
  tailMat.color.set('#ff2a1f').multiplyScalar(0.9);

  // Dents: body vertices near the hit move in, never more than 0.25 m from where they were.
  const rest = bodyGeos.map((g) => g.attributes.position.array.slice());
  let dentTotal = 0;
  let health = 1;
  let braking = false;
  return {
    group,
    wheels,
    body,
    size: { length: size.z, width: size.x, height: size.y, wheelRadius: r, wheelBase: wb, track },
    fit: { facing, wheels: own ? 'own' : found ? 'kit (own not cut)' : 'kit (none found)', axles: [+(wb * 2).toFixed(2)], radius: +r.toFixed(3), track: +track.toFixed(3), length: +size.z.toFixed(2), width: +size.x.toFixed(2), height: +size.y.toFixed(2) },
    setBraking(on) {
      if (on === braking) return;
      braking = on;
      tailMat.color.set('#ff2a1f').multiplyScalar(on ? 3.2 : 0.9);
    },
    setHeadlights(on) {
      headMat.color.setScalar(on && health >= 0.3 ? 1.6 : 0.35);
    },
    setPaint() {},
    update() {},
    dent(point, amount) {
      if (dentTotal > 1.6) return;
      const a = Math.min(0.12, 0.04 + amount * 0.1);
      dentTotal += a;
      const v = new THREE.Vector3();
      bodyGeos.forEach((g, gi) => {
        const pos = g.attributes.position;
        let moved = false;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i);
          const d = v.distanceTo(point);
          if (d > 0.7) continue;
          const k = a * (1 - d / 0.7) ** 2;
          const inward = new THREE.Vector3(-v.x, (0.6 - v.y) * 0.3, -v.z * 0.6).normalize();
          v.addScaledVector(inward, k);
          const o = rest[gi];
          const off = new THREE.Vector3(v.x - o[i * 3], v.y - o[i * 3 + 1], v.z - o[i * 3 + 2]);
          if (off.length() > 0.25) off.setLength(0.25);
          pos.setXYZ(i, o[i * 3] + off.x, o[i * 3 + 1] + off.y, o[i * 3 + 2] + off.z);
          moved = true;
        }
        if (moved) {
          pos.needsUpdate = true;
          g.computeVertexNormals();
        }
      });
    },
    repair() {
      bodyGeos.forEach((g, gi) => {
        g.attributes.position.array.set(rest[gi]);
        g.attributes.position.needsUpdate = true;
        g.computeVertexNormals();
      });
      dentTotal = 0;
      this.setDamage(1);
    },
    setDamage(h) {
      health = h;
      if (h < 0.3) headMat.color.setScalar(0.35);
    },
    get health() {
      return health;
    },
    lamps,
  };
}
