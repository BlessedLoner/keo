// Car models: a detailed procedural car (styles: super, sports, muscle, suv, police), or a 3D model
// file (.glb, e.g. one Keo made with build__model) with the kit's wheels and lights.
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
 * opts: { style, color, finish, rimColor, caliper, police }.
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
  quadPts(topLine, [half, st.nose], [c1 + 0.95, belt + 0.06], [c1 + 0.3, belt], 10);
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
  const halfW = (z) => (W / 2) * (1 - 0.2 * end(z) ** 2.2);
  const botAt = (z) => Math.max(sill + 0.1 * end(z) ** 3, archTop(z));
  const topAt = (z) => lineAt(topLine, z) - 0.05 * end(z) ** 4;

  // Body cross-section: sides that tuck in at the bottom and round over at the shoulder; the top
  // dips between the fenders, which rise over the wheels.
  const SIDE = 8;
  const TOP = 8;
  const bodyRing = (z) => {
    const hw = halfW(z);
    const bot = botAt(z);
    const shoulder = Math.max(topAt(z), archTop(z) + 0.1, bot + 0.12);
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
  quadPts(cabTop, [c0 - 0.2, belt - 0.02], [c0 - 0.05, roof - 0.18], [c0 + 0.3, roof - 0.1], 8);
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
  const roofPanel = new THREE.Mesh(loft(steps(c0 + 0.32, c1 - 0.3, 0.05), roofRing, false), paint);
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
    const lamp = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.3, 4, 10).rotateZ(Math.PI / 2), headMat);
    lamp.position.set(s * (hw - 0.3), noseY, half - 0.02);
    lamp.rotation.y = s * -0.42;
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
    const unit = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.11, 0.05), tailMat);
    unit.position.set(s * (halfW(-half) * 0.72), tailY - 0.02, -half + 0.02);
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
  const splitter = new THREE.Mesh(new THREE.BoxGeometry(halfW(half) * 2 - 0.1, 0.04, 0.3), carbon);
  splitter.position.set(0, botAt(half) - 0.02, half - 0.1);
  group.add(splitter);
  const diffuser = new THREE.Mesh(new THREE.BoxGeometry(halfW(-half) * 2 - 0.3, 0.12, 0.3), carbon);
  diffuser.position.set(0, botAt(-half) - 0.02, -half + 0.12);
  group.add(diffuser);
  for (const s of [-1, 1]) {
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.08, wb * 2 - arch * 2 - 0.1), carbon);
    skirt.position.set(s * (W / 2 - 0.06), sill + 0.02, 0);
    group.add(skirt);
    const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.18, 14, 1, true).rotateX(Math.PI / 2), chrome);
    ex.position.set(s * 0.42, botAt(-half) + 0.02, -half);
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
  const grille = new THREE.Mesh(new THREE.BoxGeometry(halfW(half) * 1.0, 0.13, 0.04), dark);
  grille.position.set(0, botAt(half) + 0.14, half - 0.005);
  group.add(grille);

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
  const caliperMat = new THREE.MeshStandardMaterial({ color: opts.caliper ?? (police ? '#222' : '#c4161c'), roughness: 0.4, metalness: 0.3 });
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

/**
 * A car from a 3D model file (.glb), scaled to a real car's length and set on the ground, facing
 * forward (+z). The kit's own wheels go on unless the model has its own (opts.ownWheels).
 * opts: { length (m, default 4.6), turn (radians, if the model faces another way), style, wheelRadius }
 */
export async function loadCarModel(url, opts = {}) {
  const gltf = await loader.loadAsync(url);
  const model = gltf.scene;
  model.rotation.y = opts.turn ?? 0;
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  // The longer side of the model is its length.
  if (size.x > size.z && opts.turn === undefined) {
    model.rotation.y = Math.PI / 2;
    model.updateMatrixWorld(true);
    box.setFromObject(model);
    box.getSize(size);
  }
  const scale = (opts.length ?? 4.6) / Math.max(size.z, 0.01);
  model.scale.setScalar(scale);
  model.updateMatrixWorld(true);
  box.setFromObject(model);
  const c = box.getCenter(new THREE.Vector3());
  model.position.sub(new THREE.Vector3(c.x, box.min.y, c.z));
  model.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.material) o.material.envMapIntensity = 1.3;
    }
  });
  const base = createCarModel({ style: opts.style ?? 'sports' });
  const group = new THREE.Group();
  group.add(model);
  const sized = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
  const r = opts.wheelRadius ?? Math.max(0.3, Math.min(0.45, sized.y * 0.27));
  const wb = sized.z * 0.31;
  const track = sized.x / 2 - 0.18;
  const wheels = [];
  for (const [z, s] of [
    [wb, -1],
    [wb, 1],
    [-wb, -1],
    [-wb, 1],
  ]) {
    const holder = new THREE.Group();
    holder.position.set(s * track, r, z);
    if (!opts.ownWheels) {
      const w = base.wheels[0].userData.spin.clone();
      if (s < 0) w.rotation.y = Math.PI;
      holder.add(w);
      holder.userData.spin = w;
    }
    holder.userData.side = s;
    group.add(holder);
    wheels.push(holder);
  }
  return {
    group,
    wheels,
    size: { length: sized.z, width: sized.x, height: sized.y, wheelRadius: r, wheelBase: wb, track },
    setBraking() {},
    setHeadlights() {},
    setPaint() {},
    update() {},
  };
}
