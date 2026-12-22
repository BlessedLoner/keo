// Real-looking buildings from the map: their real colours and materials, roof shapes (pitched,
// hipped, domes, spires, mansards), building parts stacked at their real heights (a tower on its
// base, a spire on its tower), courtyards; and where the map says little, the look of the country
// (Paris stone and grey roofs, London brick, Italian plaster and clay tiles…).
// Famous buildings can be swapped for realistic models (placeLandmark).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { facadeTextures, roofTexture, rng } from './textures.js';

const TILE_W = 12;
const TILE_H = 26.4;

/**
 * How a country's buildings look where the map gives no colour or material:
 * walls: [style, weight, colours], roofs: roof colours, pitched: share of small buildings with a
 * pitched roof, mansard: share of mid-rise stone buildings with a mansard (Paris), tiles: clay roofs.
 */
export const LOOKS = {
  paris: { glassAt: 95, walls: [['classic', 7, ['#e8dec8', '#ddd2b8', '#efe7d4', '#d9ccb0']], ['plaster', 2, ['#e9e1d0', '#ddd3bf']], ['stone', 1, ['#cfc3a6']]], roofs: ['#5f666e', '#6b737b', '#535a62'], pitched: 0.45, mansard: 0.7 },
  london: { glassAt: 60, walls: [['brick', 6, ['#9c5b44', '#8b4c39', '#b27352', '#c9a27a', '#7d4a3a']], ['classic', 3, ['#e6dfcf', '#d9d0bd']], ['plaster', 1, ['#efebe2']]], roofs: ['#4b5058', '#585f68', '#5c4a42'], pitched: 0.8 },
  usa: { walls: [['brick', 4, ['#8f4f3b', '#a9694d', '#c5a585', '#7a4636']], ['concrete', 3, ['#b6b1a7', '#9d988e', '#c9c3b6']], ['classic', 2, ['#d8cdb6', '#cdbf9f']], ['plaster', 1, ['#e7ddcb']]], roofs: ['#3f4247', '#59473d', '#4c4f55'], pitched: 0.75, glass: 1 },
  japan: { walls: [['concrete', 6, ['#cbc6ba', '#b9b5ac', '#d9d5cd', '#a9a59c']], ['plaster', 2, ['#e9e5db', '#d8d3c6']], ['brick', 1, ['#a96b51']]], roofs: ['#3d4147', '#5b6067', '#2f3338'], pitched: 0.5, glass: 1 },
  italy: { glassAt: 70, walls: [['plaster', 6, ['#d9a56b', '#e1ba8b', '#c98b5b', '#e9d09d', '#d27b53', '#c66a48']], ['classic', 3, ['#e1d3b5', '#d6c6a3']], ['brick', 1, ['#a95d3d']]], roofs: ['#b1593b', '#a35034', '#be6b47'], pitched: 0.85, tiles: true },
  spain: { glassAt: 70, walls: [['plaster', 6, ['#f0eadd', '#e9ddc1', '#e3c89b', '#efe4cc']], ['classic', 3, ['#ddcfb1']]], roofs: ['#b35e3d', '#a75536'], pitched: 0.6, tiles: true },
  germany: { glassAt: 60, walls: [['plaster', 5, ['#eae5d7', '#dfd7c1', '#d0c9b5', '#e8d9b8']], ['brick', 3, ['#9b513d', '#8d4535']], ['classic', 2, ['#d9cfb9']]], roofs: ['#8b4031', '#4c5056', '#9a4a36'], pitched: 0.85 },
  dutch: { glassAt: 60, walls: [['brick', 7, ['#8e4636', '#7a3c2f', '#a2563f', '#5c3a30']], ['plaster', 2, ['#efebe3']]], roofs: ['#3f4349', '#7f3c2f'], pitched: 0.9 },
  plain: { walls: [['concrete', 3, ['#bab5ab', '#a8a398']], ['brick', 2, ['#95563f', '#b18169']], ['plaster', 2, ['#e5decf', '#d7ceba']], ['classic', 1, ['#d7cdb7']]], roofs: ['#46494e', '#5c5047'], pitched: 0.6, glass: 1 },
};
const COUNTRY_LOOK = {
  fr: 'paris', be: 'paris', lu: 'paris', mc: 'paris',
  gb: 'london', ie: 'london',
  us: 'usa', ca: 'usa', au: 'usa', nz: 'usa',
  jp: 'japan', kr: 'japan', cn: 'japan', tw: 'japan', hk: 'japan', sg: 'japan',
  it: 'italy', gr: 'italy', hr: 'italy', mt: 'italy',
  es: 'spain', pt: 'spain', mx: 'spain', ar: 'spain', co: 'spain', pe: 'spain', cl: 'spain', ma: 'spain',
  de: 'germany', at: 'germany', ch: 'germany', cz: 'germany', pl: 'germany', hu: 'germany', se: 'germany', no: 'germany', fi: 'germany',
  nl: 'dutch', dk: 'dutch',
};
/** The look for a city: opts.look (a LOOKS name) wins, then its country, else a plain mix. */
export function lookFor(city, look) {
  return LOOKS[look] ?? LOOKS[COUNTRY_LOOK[city.country ?? '']] ?? LOOKS.plain;
}

const HOUSE = /^(house|detached|semidetached_house|terrace|bungalow|cabin|farm|hut|residential|garage|garages|shed)$/;
const SACRED = /^(church|cathedral|chapel|mosque|temple|synagogue|shrine|monastery)$/;
/** Buildings that never get shop fronts at street level. */
export const NO_SHOPS = /^(house|detached|semidetached_house|bungalow|cabin|church|cathedral|chapel|mosque|temple|synagogue|shrine|museum|castle|palace|government|civic|train_station|tower|stadium|garage|garages|shed|hut)$/;
const MATERIAL_STYLE = { brick: 'brick', stone: 'classic', glass: 'glass', concrete: 'concrete', plaster: 'plaster', wood: 'plaster', metal: 'concrete' };
const MATERIAL_COLOUR = { brick: '#9a5a44', stone: '#ddd3bd', concrete: '#bdb8ae', plaster: '#e6dece', wood: '#8a6a4a', metal: '#9ea3a8' };

function area(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
  return Math.abs(a / 2);
}
function centroid(pts) {
  let x = 0;
  let z = 0;
  for (const p of pts) {
    x += p[0];
    z += p[1];
  }
  return [x / pts.length, z / pts.length];
}
/** The smallest rectangle round a footprint: { cx, cz, ux, uz (long axis), L, W, fill (footprint share) }. */
const boxes = new WeakMap();
export function orientedBox(pts) {
  // Worked out once per footprint (roofs, parts and the default roof all ask).
  if (boxes.has(pts)) return boxes.get(pts);
  const box = findBox(pts);
  boxes.set(pts, box);
  return box;
}
function findBox(pts) {
  let best = null;
  for (let i = 0; i < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[(i + 1) % pts.length];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.01) continue;
    const ux = (bx - ax) / len;
    const uz = (bz - az) / len;
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (const [x, z] of pts) {
      const u = x * ux + z * uz;
      const v = -x * uz + z * ux;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    const a = (u1 - u0) * (v1 - v0);
    if (!best || a < best.a) best = { a, ux, uz, u0, u1, v0, v1 };
  }
  if (!best) return null;
  let { ux, uz, u0, u1, v0, v1 } = best;
  // The long side is the ridge direction.
  if (v1 - v0 > u1 - u0) {
    [ux, uz] = [-uz, ux];
    [u0, u1, v0, v1] = [v0, v1, -u1, -u0];
  }
  const cu = (u0 + u1) / 2;
  const cv = (v0 + v1) / 2;
  return { cx: cu * ux - cv * uz, cz: cu * uz + cv * ux, ux, uz, L: u1 - u0, W: v1 - v0, fill: area(pts) / Math.max(1e-6, best.a) };
}

/** Triangles (with a colour) → geometry with position, normal, uv and color. */
class Tris {
  constructor() {
    this.pos = [];
    this.uv = [];
    this.col = [];
  }
  /** A triangle; uv from the position (sloped faces run their rows along the slope). */
  tri(a, b, c, color, mode = 'slope') {
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      if (mode === 'flat') this.uv.push(p[0] / 4, p[2] / 4);
      else if (mode === 'wall') this.uv.push((p[0] + p[2]) / TILE_W, p[1] / TILE_H);
      else this.uv.push((p[0] - p[2]) / 3, (p[1] * 2.2 + (p[0] + p[2]) * 0.15) / 3);
      this.col.push(color.r, color.g, color.b);
    }
  }
  quad(a, b, c, d, color, mode) {
    this.tri(a, b, c, color, mode);
    this.tri(a, c, d, color, mode);
  }
  geometry() {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    return g;
  }
}

/** Walls: the footprint (with courtyards) extruded from y0 to y1, one texture tile per 12 m × 8 floors. */
function walls(b, y0, y1, color) {
  const shape = new THREE.Shape(b.pts.map((p) => new THREE.Vector2(p[0], -p[1])));
  for (const h of b.holes ?? []) shape.holes.push(new THREE.Path(h.map((p) => new THREE.Vector2(p[0], -p[1]))));
  let g;
  try {
    g = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(0.5, y1 - y0),
      bevelEnabled: false,
      UVGenerator: {
        generateTopUV: (geo, v, a, c, d) => [a, c, d].map((i) => new THREE.Vector2(v[i * 3] / 20, v[i * 3 + 1] / 20)),
        generateSideWallUV(geo, v, a, c, d, e) {
          const ax = v[a * 3];
          const ay = v[a * 3 + 1];
          const len = Math.hypot(v[c * 3] - ax, v[c * 3 + 1] - ay);
          const u0 = (Math.abs(ax) + Math.abs(ay)) / TILE_W;
          const u1 = u0 + len / TILE_W;
          const z = (i) => v[i * 3 + 2] / TILE_H;
          return [new THREE.Vector2(u0, z(a)), new THREE.Vector2(u1, z(c)), new THREE.Vector2(u1, z(d)), new THREE.Vector2(u0, z(e))];
        },
      },
    });
  } catch {
    return null;
  }
  g.rotateX(-Math.PI / 2);
  g.translate(0, y0, 0);
  // Keep the side walls only (group 1); roofs are made separately.
  // (Already a plain triangle list when made by ExtrudeGeometry: asking again only prints a warning.)
  const src = g.index ? g.toNonIndexed() : g;
  const pos = src.getAttribute('position');
  const uv = src.getAttribute('uv');
  const P = [];
  const U = [];
  for (const gr of src.groups) {
    if (gr.materialIndex !== 1) continue;
    for (let i = gr.start; i < gr.start + gr.count; i++) {
      P.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      U.push(uv.getX(i), uv.getY(i));
    }
  }
  if (!P.length) return null;
  const o = new THREE.BufferGeometry();
  o.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  o.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  const C = new Float32Array(P.length);
  for (let i = 0; i < C.length; i += 3) C.set([color.r, color.g, color.b], i);
  o.setAttribute('color', new THREE.BufferAttribute(C, 3));
  o.computeVertexNormals();
  return o;
}

/** A flat top over the footprint (and its courtyards) at height y. */
function flatTop(t, b, y, color) {
  const contour = b.pts.map((p) => new THREE.Vector2(p[0], p[1]));
  const holes = (b.holes ?? []).map((h) => h.map((p) => new THREE.Vector2(p[0], p[1])));
  const all = [...b.pts, ...(b.holes ?? []).flat()];
  for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(contour, holes)) {
    const A = [all[i][0], y, all[i][1]];
    const B = [all[j][0], y, all[j][1]];
    const C = [all[k][0], y, all[k][1]];
    // Facing up whichever way the footprint winds.
    const up = (B[0] - A[0]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[0] - A[0]) < 0;
    if (up) t.tri(A, B, C, color, 'flat');
    else t.tri(A, C, B, color, 'flat');
  }
}

/** Outward-facing triangle helper: flips it if its normal points into the building. */
function outward(t, a, b, c, centre, color, mode) {
  const n = new THREE.Vector3().crossVectors(new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]));
  const m = [(a[0] + b[0] + c[0]) / 3 - centre[0], (a[1] + b[1] + c[1]) / 3 - centre[1], (a[2] + b[2] + c[2]) / 3 - centre[2]];
  if (n.x * m[0] + n.y * m[1] + n.z * m[2] < 0) t.tri(a, c, b, color, mode);
  else t.tri(a, b, c, color, mode);
}

/**
 * The roof of one building, from `top` (where the walls stop) up `rh` metres.
 * roof: flat | gabled | hipped | pyramidal | cone | dome | onion | skillion | mansard.
 * Gable ends and skillion sides are wall (wallTris, wall colour); the rest is roof (roofTris).
 */
function roof(b, shape, top, rh, roofTris, wallTris, roofCol, wallCol) {
  if (shape === 'flat' || rh < 0.3) return flatTop(roofTris, b, top, roofCol);
  const box = orientedBox(b.pts);
  const [cx, cz] = centroid(b.pts);
  const centre = [cx, top, cz];
  const rect = box && box.fill > 0.82 && b.pts.length <= 10 && !b.holes?.length;
  // A building round a courtyard keeps a flat top (a sloped one would roof the courtyard over).
  if (shape === 'flat' || rh < 0.3 || !box || (b.holes?.length && shape !== 'dome' && shape !== 'onion' && shape !== 'cone')) return flatTop(roofTris, b, top, roofCol);
  if ((shape === 'gabled' || shape === 'hipped' || shape === 'skillion') && rect) {
    // On the footprint's rectangle, with a small overhang.
    const o = 0.35;
    const hl = box.L / 2 + o;
    const hw = box.W / 2 + o;
    const at = (u, v, y) => [box.cx + u * box.ux - v * box.uz, y, box.cz + u * box.uz + v * box.ux];
    const e = [at(-hl, -hw, top), at(hl, -hw, top), at(hl, hw, top), at(-hl, hw, top)];
    flatTop(roofTris, b, top, wallCol); // the ceiling under the overhang (unseen from the street)
    if (shape === 'skillion') {
      const hi = [at(-hl, hw, top + rh), at(hl, hw, top + rh)];
      outward(roofTris, e[0], e[1], hi[1], centre, roofCol);
      outward(roofTris, e[0], hi[1], hi[0], centre, roofCol);
      outward(wallTris, e[3], e[2], hi[1], centre, wallCol, 'wall');
      outward(wallTris, e[3], hi[1], hi[0], centre, wallCol, 'wall');
      outward(wallTris, e[0], e[3], hi[0], centre, wallCol, 'wall');
      outward(wallTris, e[1], e[2], hi[1], centre, wallCol, 'wall');
      return;
    }
    const inset = shape === 'hipped' ? Math.min(hl * 0.9, hw) : 0;
    const r0 = at(-hl + inset, 0, top + rh);
    const r1 = at(hl - inset, 0, top + rh);
    outward(roofTris, e[0], e[1], r1, centre, roofCol);
    outward(roofTris, e[0], r1, r0, centre, roofCol);
    outward(roofTris, e[3], e[2], r1, centre, roofCol);
    outward(roofTris, e[3], r1, r0, centre, roofCol);
    if (shape === 'hipped') {
      outward(roofTris, e[0], e[3], r0, centre, roofCol);
      outward(roofTris, e[1], e[2], r1, centre, roofCol);
    } else {
      // Gable ends: wall up to the ridge.
      outward(wallTris, e[0], e[3], r0, centre, wallCol, 'wall');
      outward(wallTris, e[1], e[2], r1, centre, wallCol, 'wall');
    }
    return;
  }
  if (shape === 'mansard' || ((shape === 'gabled' || shape === 'hipped') && !rect)) {
    // A steep lower slope all round, then a flat or gently sloped top (Paris roofs; also any
    // pitched roof on a shape too complicated for a ridge).
    const steep = shape === 'mansard' ? 0.82 : 1;
    const inset = Math.min(shape === 'mansard' ? 1.6 : rh * 1.2, Math.min(box.L, box.W) * 0.3);
    const s = Math.max(0.2, 1 - inset / Math.max(1, Math.min(box.L, box.W) / 2));
    const lift = rh * steep;
    const q = b.pts.map((p) => [cx + (p[0] - cx) * s, cz + (p[1] - cz) * s]);
    for (let i = 0; i < b.pts.length; i++) {
      const j = (i + 1) % b.pts.length;
      const A = [b.pts[i][0], top, b.pts[i][1]];
      const B = [b.pts[j][0], top, b.pts[j][1]];
      outward(roofTris, A, B, [q[j][0], top + lift, q[j][1]], centre, roofCol);
      outward(roofTris, A, [q[j][0], top + lift, q[j][1]], [q[i][0], top + lift, q[i][1]], centre, roofCol);
    }
    flatTop(roofTris, { pts: q, holes: [] }, top + lift, roofCol);
    return;
  }
  if (shape === 'pyramidal') {
    const apex = [cx, top + rh, cz];
    for (let i = 0; i < b.pts.length; i++) {
      const j = (i + 1) % b.pts.length;
      outward(roofTris, [b.pts[i][0], top, b.pts[i][1]], [b.pts[j][0], top, b.pts[j][1]], apex, centre, roofCol);
    }
    return;
  }
  // Round roofs (cone, dome, onion) stand on a flat top inside the footprint.
  flatTop(roofTris, b, top, roofCol);
  const r = Math.max(0.5, Math.min(box.L, box.W) / 2) * 0.96;
  let g;
  if (shape === 'cone') g = new THREE.ConeGeometry(r, rh, 28, 1, true).translate(0, rh / 2, 0);
  else if (shape === 'dome') g = new THREE.SphereGeometry(1, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(r, rh, r);
  else {
    // Onion: bulges out past the drum, then draws up to a point.
    const prof = [];
    for (let i = 0; i <= 16; i++) {
      const k = i / 16;
      const w = k < 0.55 ? 1 + 0.25 * Math.sin((k / 0.55) * Math.PI * 0.9) : Math.max(0.02, (1 - k) / 0.45) * 1.2 * Math.sin(((1 - k) / 0.45) * Math.PI * 0.5);
      prof.push(new THREE.Vector2(r * Math.max(0.02, w), rh * k));
    }
    g = new THREE.LatheGeometry(prof, 28);
  }
  if (g.index) g = g.toNonIndexed();
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i += 3) {
    const p = (k) => [pos.getX(i + k) + cx, pos.getY(i + k) + top, pos.getZ(i + k) + cz];
    roofTris.tri(p(0), p(1), p(2), roofCol);
  }
}

/** A roof height for a shape when the map gives none. */
function defaultRoofHeight(shape, b, wallH) {
  const box = orientedBox(b.pts);
  const short = box ? Math.min(box.L, box.W) : 8;
  const h =
    { gabled: short * 0.36, hipped: short * 0.32, pyramidal: short * 0.4, cone: short * 1.1, dome: short * 0.5, onion: short * 1.0, skillion: short * 0.14, mansard: 3.6 }[shape] ??
    0;
  return Math.min(h, shape === 'cone' || shape === 'onion' || shape === 'dome' ? 60 : 9, Math.max(0, wallH - 2.5));
}

/**
 * Draws the city's buildings into `group`. Returns { facadeMats, beacons, roofOf(b), hidden(b), landmarkGroups }.
 * opts: { look, physics: { world, RAPIER }, landmarks: ['Name', …] (drawn apart, so a model can replace them) }
 */
export function buildBuildings(group, city, opts = {}) {
  const look = lookFor(city, opts.look);
  const rand = rng(Math.round((city.center?.lat ?? 1) * 1000) + 7);
  const shadows = opts.shadows !== false;
  const lm = new Set((opts.landmarks ?? []).map((n) => String(n).toLowerCase()));
  const landmarkParts = new Map(); // name → { walls: Map(style → geos), roof: Tris, gable: Map }
  const plans = []; // what each building looks like; drawn after (all at once, or area by area)
  const roofOf = new Map();
  const beacons = [];
  const total = look.walls.reduce((n, w) => n + w[1], 0);
  const pickWall = () => {
    let k = rand() * total;
    for (const w of look.walls) if ((k -= w[1]) <= 0) return w;
    return look.walls[0];
  };
  const tint = (hex, vary = 0.06) => {
    const c = new THREE.Color(hex);
    const f = 1 + (rand() - 0.5) * 2 * vary;
    return c.multiplyScalar(f);
  };
  const white = new THREE.Color('#ffffff');
  // Parts take the kind, material and colours of the building they stand in (older city files
  // were saved before the map download did this itself).
  const parts = city.buildings.filter((b) => b.part);
  if (parts.length) {
    const cells = new Map();
    for (const p of parts) {
      const [x, z] = centroid(p.pts);
      const k = `${Math.floor(x / 60)},${Math.floor(z / 60)}`;
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push([p, x, z]);
    }
    for (const b of city.buildings) {
      if (b.part) continue;
      const xs = b.pts.map((p) => p[0]);
      const zs = b.pts.map((p) => p[1]);
      for (let gx = Math.floor(Math.min(...xs) / 60); gx <= Math.floor(Math.max(...xs) / 60); gx++)
        for (let gz = Math.floor(Math.min(...zs) / 60); gz <= Math.floor(Math.max(...zs) / 60); gz++)
          for (const [p, x, z] of cells.get(`${gx},${gz}`) ?? []) {
            if (!inside(b.pts, x, z)) continue;
            if (p.kind === 'yes' || p.kind === 'part') p.kind = b.kind;
            p.material ??= b.material;
            p.color ??= b.color;
            p.roofColor ??= b.roofColor;
          }
    }
  }
  // The parts of a listed landmark (often unnamed on the map) go with it: found by standing inside its outline.
  const landmarkOf = new Map();
  if (lm.size) {
    const outlines = city.buildings.filter((b) => !b.part && b.name && lm.has(b.name.toLowerCase()));
    for (const b of city.buildings) {
      if (b.name && lm.has(b.name.toLowerCase())) landmarkOf.set(b, b.name.toLowerCase());
      else if (b.part) {
        const [x, z] = centroid(b.pts);
        const o = outlines.find((ol) => inside(ol.pts, x, z));
        if (o) landmarkOf.set(b, o.name.toLowerCase());
      }
    }
  }

  for (const b of city.buildings) {
    if (b.pts.length < 3) continue;
    const base = b.min ?? 0;
    const a = area(b.pts);
    // Facade: the map's material, else tall towers are glass, else the city's look.
    let style;
    let wallHex = b.color;
    if (SACRED.test(b.kind) && b.material !== 'glass' && b.material !== 'concrete') {
      // Churches, cathedrals, mosques, temples: tall pointed windows, not floors of rooms.
      style = 'church';
      wallHex ??= ['#d9cfb8', '#cfc2a4', '#c6b99c', '#bfb6a6'][Math.floor(rand() * 4)];
    } else if (b.material) {
      style = MATERIAL_STYLE[b.material] ?? 'concrete';
      wallHex ??= MATERIAL_COLOUR[b.material];
    } else if (b.h > (look.glassAt ?? 45) && !SACRED.test(b.kind)) {
      style = rand() < 0.6 ? (rand() < 0.5 ? 'glass' : 'darkglass') : 'bands';
    } else if (/^(castle|palace|museum|government|civic)$/.test(b.kind)) {
      style = 'classic';
      wallHex ??= ['#d9cfb8', '#cfc2a4', '#c6b99c'][Math.floor(rand() * 3)];
    } else {
      const w = pickWall();
      style = w[0];
      wallHex ??= w[2][Math.floor(rand() * w[2].length)];
    }
    const glassy = style === 'glass' || style === 'darkglass' || style === 'bands';
    const wallCol = glassy && !b.color ? white : tint(wallHex ?? '#d0ccc4');

    // Roof: the map's shape, else pitched on small buildings (by the city's look), mansards on
    // Paris stone, pointed roofs on churches.
    const wallH = b.h - base;
    let shape = b.roof;
    if (!shape) {
      const box = orientedBox(b.pts);
      const rectish = box && box.fill > 0.82 && b.pts.length <= 10 && !b.holes?.length;
      if (SACRED.test(b.kind) && rectish) shape = 'gabled';
      else if (look.mansard && style === 'classic' && b.h >= 12 && b.h <= 40 && rand() < look.mansard) shape = 'mansard';
      else if ((HOUSE.test(b.kind) || (b.h <= 16 && a < 450)) && rectish && !glassy && rand() < look.pitched) shape = rand() < 0.5 ? 'gabled' : 'hipped';
      else shape = 'flat';
    }
    let rh = shape === 'flat' ? 0 : (b.roofH ?? defaultRoofHeight(shape, b, wallH));
    // A pitched roof added by the kit sits on top of the map's height; one from the map is part of it.
    const top = b.roof ? Math.max(base + 1, b.h - rh) : b.h;
    if (!b.roof && shape !== 'flat') rh = Math.min(rh, 8);
    roofOf.set(b, shape);

    const plan = { b, base, top, rh, shape, style, wallCol };
    if (!b.hidden) {
      // Roof colour: the map's, else copper-green domes, the city's roof colours, dark flat roofs.
      const round = shape === 'dome' || shape === 'onion' || shape === 'cone';
      const roofHex = b.roofColor ?? (round && rand() < 0.5 ? '#6f9c88' : shape === 'flat' ? (glassy ? '#33363a' : '#4a4c50') : look.roofs[Math.floor(rand() * look.roofs.length)]);
      plan.tiles = look.tiles && shape !== 'flat' && shape !== 'mansard' && !b.roofColor;
      plan.roofCol = tint(roofHex, 0.05);
      if (b.h > 80 && !b.part) {
        const [cx, cz] = centroid(b.pts);
        beacons.push([cx, b.h + 1.5, cz]);
      }
    }
    plans.push(plan);
  }

  // Materials: one per facade style (windows glow at night), shared by the city and the landmarks.
  const facadeMats = new Map();
  let seed = 1;
  const facadeMat = (style) => {
    if (facadeMats.has(style)) return facadeMats.get(style);
    const { map, emissive } = facadeTextures(style, seed++);
    const glass = style === 'glass' || style === 'darkglass';
    const m = new THREE.MeshStandardMaterial({ map, emissiveMap: emissive, emissive: '#ffffff', emissiveIntensity: 1, vertexColors: true, roughness: glass ? 0.18 : 0.85, metalness: glass ? 0.65 : 0.05, envMapIntensity: glass ? 1.4 : 0.6 });
    facadeMats.set(style, m);
    return m;
  };
  const roofMats = {
    tiles: new THREE.MeshStandardMaterial({ map: roofTexture('tiles'), vertexColors: true, roughness: 0.8, side: THREE.DoubleSide }),
    slate: new THREE.MeshStandardMaterial({ map: roofTexture('slate'), vertexColors: true, roughness: 0.75, metalness: 0.1, side: THREE.DoubleSide }),
  };
  const add = (to, geo, mat, cast = true) => {
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = cast && shadows;
    mesh.receiveShadow = shadows;
    to.add(mesh);
    return mesh;
  };
  const drawWalls = (to, wallsByStyle, gables) => {
    const meshes = [];
    for (const style of new Set([...wallsByStyle.keys(), ...gables.keys()])) {
      const list = [...(wallsByStyle.get(style) ?? [])];
      const g = gables.get(style)?.geometry();
      if (g) list.push(g);
      if (list.length) meshes.push(add(to, mergeGeometries(list), facadeMat(style)));
    }
    return meshes;
  };
  const newBatch = () => ({ walls: new Map(), gable: new Map(), roofs: { tiles: new Tris(), slate: new Tris() }, physics: new Map() });
  const drawOne = (p, batch) => {
    const { b } = p;
    if (!b.hidden) {
      const key = landmarkOf.get(b) ?? null;
      const into = key
        ? (landmarkParts.get(key) ?? landmarkParts.set(key, { walls: new Map(), roof: new Tris(), gable: new Map(), tiles: false }).get(key))
        : null;
      const wg = walls(b, p.base, p.top, p.wallCol);
      const list = into ? into.walls : batch.walls;
      if (wg) {
        if (!list.has(p.style)) list.set(p.style, []);
        list.get(p.style).push(wg);
      }
      const gl = into ? into.gable : batch.gable;
      if (!gl.has(p.style)) gl.set(p.style, new Tris());
      const rt = into ? into.roof : p.tiles ? batch.roofs.tiles : batch.roofs.slate;
      roof(b, p.shape, p.top, p.rh, rt, gl.get(p.style), p.roofCol, p.wallCol);
    }
    // Collisions: the outline's walls (not its parts), up to 40 m, gathered per 200 m square into one
    // triangle mesh (a few hundred shapes for a whole city, instead of one or more per building).
    // Courtyards stay open; cars have continuous collision, so thin walls are never driven through.
    if (opts.physics && !b.part) {
      const h = Math.min(b.h, 40);
      const [cx, cz] = centroid(b.pts);
      const key = `${Math.floor(cx / 200)},${Math.floor(cz / 200)}`;
      let mesh = batch.physics.get(key);
      if (!mesh) batch.physics.set(key, (mesh = { v: [], i: [] }));
      for (const ring of [b.pts, ...(b.holes ?? [])]) {
        for (let k = 0; k < ring.length; k++) {
          const [ax, az] = ring[k];
          const [bx, bz] = ring[(k + 1) % ring.length];
          if (ax === bx && az === bz) continue;
          const n = mesh.v.length / 3;
          mesh.v.push(ax, 0, az, bx, 0, bz, bx, h, bz, ax, h, az);
          mesh.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
        }
      }
    }
  };
  /**
   * The steps that draw a finished batch (one merged mesh per facade style, the roofs, its walls for
   * the physics); each returns the meshes it made. Done one at a time, so a frame never waits long.
   */
  const finishSteps = (batch) => {
    const steps = [];
    for (const style of new Set([...batch.walls.keys(), ...batch.gable.keys()])) steps.push(() => drawWalls(group, new Map([[style, batch.walls.get(style) ?? []]]), new Map([[style, batch.gable.get(style) ?? new Tris()]])));
    steps.push(() => [add(group, batch.roofs.slate.geometry(), roofMats.slate)], () => [add(group, batch.roofs.tiles.geometry(), roofMats.tiles)]);
    if (opts.physics) {
      const { world: pw, RAPIER } = opts.physics;
      for (const { v, i } of batch.physics.values()) {
        if (!i.length) continue;
        steps.push(() => (pw.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(v), new Uint32Array(i)).setFriction(0.3).setRestitution(0.05)), []));
      }
    }
    return steps;
  };
  const finish = (batch) => finishSteps(batch).flatMap((step) => step().filter(Boolean));

  // A small city is drawn at once. A big one (opts.area, in metres) is drawn in squares: those
  // within opts.near of opts.from now (landmarks too), the rest later with more(), nearest first.
  const squares = new Map();
  const now = newBatch();
  const from = opts.from ?? { x: 0, z: 0 };
  for (const p of plans) {
    const [cx, cz] = centroid(p.b.pts);
    if (!opts.area || landmarkOf.has(p.b)) {
      drawOne(p, now);
      continue;
    }
    const key = `${Math.floor(cx / opts.area)},${Math.floor(cz / opts.area)}`;
    if (!squares.has(key)) squares.set(key, { x: (Math.floor(cx / opts.area) + 0.5) * opts.area, z: (Math.floor(cz / opts.area) + 0.5) * opts.area, plans: [], done: 0 });
    squares.get(key).plans.push(p);
  }
  const near = opts.near ?? 0;
  const waiting = [];
  for (const sq of squares.values()) {
    // Near: the square's nearest edge is close to the start.
    const dx = Math.max(0, Math.abs(sq.x - from.x) - opts.area / 2);
    const dz = Math.max(0, Math.abs(sq.z - from.z) - opts.area / 2);
    if (dx * dx + dz * dz < near * near) {
      const batch = newBatch();
      for (const p of sq.plans) drawOne(p, batch);
      opts.onSquare?.(finish(batch));
    } else waiting.push(sq);
  }
  finish(now);
  let current = null; // the square being drawn, a few buildings a frame
  const edge = (sq, x, z) => Math.hypot(Math.max(0, Math.abs(sq.x - x) - opts.area / 2), Math.max(0, Math.abs(sq.z - z) - opts.area / 2));
  /**
   * Draws more of the waiting squares (the one nearest x, z first) for about `ms` milliseconds, or
   * `rush` ms while that square is within sight (opts.near + 300 m); each finished square is handed
   * to opts.onSquare(meshes). Returns how many squares still wait.
   */
  const more = (x, z, ms = 6, rush = 22) => {
    const start = performance.now();
    let end = start + ms;
    while (performance.now() < end) {
      if (!current) {
        if (!waiting.length) return 0;
        let best = 0;
        for (let i = 1; i < waiting.length; i++) if ((waiting[i].x - x) ** 2 + (waiting[i].z - z) ** 2 < (waiting[best].x - x) ** 2 + (waiting[best].z - z) ** 2) best = i;
        current = waiting.splice(best, 1)[0];
        current.batch = newBatch();
      }
      if (edge(current, x, z) < near + 300) end = start + rush;
      if (current.done < current.plans.length) drawOne(current.plans[current.done++], current.batch);
      else {
        current.steps ??= finishSteps(current.batch);
        current.meshes ??= [];
        const step = current.steps.shift();
        if (step) current.meshes.push(...step().filter(Boolean));
        if (!current.steps.length) {
          const meshes = current.meshes;
          current = null;
          opts.onSquare?.(meshes);
        }
      }
    }
    return waiting.length + (current ? 1 : 0);
  };
  const landmarkGroups = new Map();
  for (const [name, parts] of landmarkParts) {
    const g = new THREE.Group();
    g.name = `landmark:${name}`;
    drawWalls(g, parts.walls, parts.gable);
    add(g, parts.roof.geometry(), roofMats.slate);
    group.add(g);
    landmarkGroups.set(name, g);
  }
  return { facadeMats: [...facadeMats.values()], beacons, roofOf: (b) => roofOf.get(b) ?? 'flat', landmarkGroups, look, more, waiting: () => waiting.length + (current ? 1 : 0) };
}

function inside(ring, x, z) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi) hit = !hit;
  }
  return hit;
}

const loader = new GLTFLoader();
/**
 * Puts a realistic model (a .glb, e.g. from build__model) in place of a famous building: the same
 * spot, its real height from the map, turned to its footprint. The map's version is hidden once
 * the model has loaded (collisions stay with the footprint).
 * @returns the placed model's group, or null when no building has that name.
 */
export async function placeLandmark(group, city, landmarkGroups, o) {
  const key = String(o.name).toLowerCase();
  const pieces = city.buildings.filter((b) => b.name?.toLowerCase() === key);
  const info = city.landmarks?.find((l) => l.name.toLowerCase() === key);
  if (!pieces.length && !info) return null;
  const pts = pieces.filter((b) => !b.part).flatMap((b) => b.pts);
  const foot = pts.length ? pts : pieces.flatMap((b) => b.pts);
  const box = foot.length ? orientedBox(foot) : null;
  // Its height: the map's drawn version with all its pieces (towers and spires are often separate, unnamed parts).
  const drawn = landmarkGroups.get(key);
  const drawnBox = drawn ? new THREE.Box3().setFromObject(drawn) : null;
  const height = o.height ?? Math.max(info?.h ?? 0, drawnBox && !drawnBox.isEmpty() ? drawnBox.max.y : 0, ...pieces.map((b) => b.h));
  const gltf = await loader.loadAsync(o.model);
  const model = gltf.scene;
  model.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(model);
  const size = bb.getSize(new THREE.Vector3());
  // Lie its longest side along the footprint's long side (or o.turn, radians).
  const out = new THREE.Group();
  const inner = new THREE.Group();
  inner.add(model);
  model.position.set(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
  const modelAlongX = size.x >= size.z;
  const footAngle = box ? Math.atan2(box.uz, box.ux) : 0;
  inner.rotation.y = o.turn ?? -(footAngle - (modelAlongX ? 0 : Math.PI / 2));
  // Its real height; but never much wider than its footprint (heights on the map can be wrong).
  let s = height > 0 ? height / Math.max(1e-6, size.y) : 1;
  if (box) s = Math.min(s, (Math.max(box.L, box.W) * 1.1) / Math.max(1e-6, Math.max(size.x, size.z)));
  inner.scale.setScalar((o.scale ?? 1) * s);
  out.add(inner);
  out.position.set(box?.cx ?? info?.x ?? 0, 0, box?.cz ?? info?.z ?? 0);
  out.name = `landmark-model:${o.name}`;
  model.traverse((m) => {
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
  });
  group.add(out);
  if (drawn) drawn.visible = false;
  return out;
}
