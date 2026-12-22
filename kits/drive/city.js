// A real city from OpenStreetMap data (made by Keo's build__city): roads, buildings, lights, parks,
// physics colliders and a road network for traffic and police.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createCarModel } from './car.js';
import { buildBuildings, NO_SHOPS, placeLandmark } from './buildings.js';
import { chunkMeshes } from './chunks.js';
import { crossingTexture, glowTexture, groundTexture, rng, roadTexture, shopTextures, sidewalkTexture } from './textures.js';

const ROAD_Y = { motorway: 0.07, trunk: 0.066, primary: 0.062, secondary: 0.058, tertiary: 0.054, residential: 0.05, service: 0.046 };
const TILE_W = 12;

/** The road network: junctions and the road pieces between them. Traffic, police and races use it. */
export class RoadGraph {
  constructor() {
    this.nodes = new Map();
    this.edges = [];
  }
  key(x, z) {
    return `${Math.round(x * 2)},${Math.round(z * 2)}`;
  }
  node(x, z) {
    const k = this.key(x, z);
    let n = this.nodes.get(k);
    if (!n) {
      n = { id: k, x, z, edges: [] };
      this.nodes.set(k, n);
    }
    return n;
  }
  add(a, b, road) {
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 0.5) return;
    const e = { a, b, len, road, id: this.edges.length };
    this.edges.push(e);
    a.edges.push(e);
    if (!road.oneway) b.edges.push(e);
  }
  /** The junction closest to a point. */
  nearest(x, z) {
    let best = null;
    let d = Infinity;
    for (const n of this.nodes.values()) {
      const dd = (n.x - x) ** 2 + (n.z - z) ** 2;
      if (dd < d && n.edges.length) {
        d = dd;
        best = n;
      }
    }
    return best;
  }
  other(e, n) {
    return e.a === n ? e.b : e.a;
  }
  /** Shortest way between two junctions (A*), as a list of junctions; null when there is none. */
  path(from, to, maxNodes = 4000) {
    if (!from || !to) return null;
    const open = new Map([[from.id, { n: from, g: 0, f: 0, prev: null }]]);
    const done = new Map();
    let steps = 0;
    while (open.size && steps++ < maxNodes) {
      let cur = null;
      for (const o of open.values()) if (!cur || o.f < cur.f) cur = o;
      open.delete(cur.n.id);
      done.set(cur.n.id, cur);
      if (cur.n === to) {
        const out = [];
        for (let c = cur; c; c = c.prev) out.unshift(c.n);
        return out;
      }
      for (const e of cur.n.edges) {
        const m = this.other(e, cur.n);
        if (done.has(m.id)) continue;
        const g = cur.g + e.len * (e.road.kind === 'service' ? 1.6 : 1);
        const o = open.get(m.id);
        if (!o || g < o.g) open.set(m.id, { n: m, g, f: g + Math.hypot(to.x - m.x, to.z - m.z), prev: cur });
      }
    }
    return null;
  }
}

/** A road as a flat ribbon: miter joints, u across the road, v along it in tiles; `shift` moves it sideways (kerbs). */
function ribbon(pts, width, y, tile = TILE_W, shift = 0) {
  const n = pts.length;
  if (n < 2) return null;
  const pos = [];
  const uv = [];
  const idx = [];
  let dist = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(n - 1, i + 1)];
    let dx = next[0] - prev[0];
    let dz = next[1] - prev[1];
    const l = Math.hypot(dx, dz) || 1;
    dx /= l;
    dz /= l;
    // Miter: keep the road its full width round bends, but not absurdly at hairpins.
    let scale = 1;
    if (i > 0 && i < n - 1) {
      const ax = p[0] - prev[0];
      const az = p[1] - prev[1];
      const al = Math.hypot(ax, az) || 1;
      const cos = (ax / al) * dx + (az / al) * dz;
      scale = Math.min(2.2, 1 / Math.max(0.45, Math.sqrt((1 + cos) / 2)));
    }
    const nx = -dz * (width / 2) * scale;
    const nz = dx * (width / 2) * scale;
    const cx = p[0] - dz * shift * scale;
    const cz = p[1] + dx * shift * scale;
    if (i > 0) dist += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
    pos.push(cx + nx, y, cz + nz, cx - nx, y, cz - nz);
    uv.push(0, dist / tile, 1, dist / tile);
    if (i < n - 1) {
      const k = i * 2;
      idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Builds the city into the scene (and the physics world when given).
 * opts: { physics: { world, RAPIER }, lampSpacing: 34, trees: true }
 * Returns { graph, bounds, spawn, group, roadAt(x,z), update(time) }.
 */
export function buildCity(world, city, opts = {}) {
  const { scene } = world;
  const group = new THREE.Group();
  group.name = 'city';
  scene.add(group);
  const graph = new RoadGraph();
  const radius = city.radius ?? 800;
  // A bigger city has more trees and parked cars (up to 4 times; far ones are hidden while driving).
  const grow = Math.min(4, Math.max(1, (radius / 1500) ** 2));
  const rand = rng(Math.round((city.center?.lat ?? 1) * 1000));
  const shadows = world.quality !== 'low';

  // Ground.
  const groundTex = groundTexture('ground');
  groundTex.repeat.set(radius / 6, radius / 6);
  const ground = new THREE.Mesh(new THREE.CircleGeometry(radius * 3, 64).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: groundTex, roughness: 0.95, color: '#8a8780' }));
  ground.receiveShadow = shadows;
  group.add(ground);

  // Sidewalks under every road, then the roads (by lane layout, merged for speed).
  const walks = [];
  const roadsByLook = new Map();
  for (const r of city.roads) {
    const y = ROAD_Y[r.kind] ?? 0.05;
    const walk = r.kind === 'motorway' || r.kind === 'service' ? 0 : 3.2;
    if (walk) {
      const g = ribbon(r.pts, r.width + walk * 2, y - 0.03, 4);
      if (g) walks.push(g);
    }
    const g = ribbon(r.pts, r.width, y);
    if (!g) continue;
    const look = `${r.kind === 'service' ? 1 : Math.min(6, r.lanes)}:${r.oneway || r.kind === 'service'}`;
    if (!roadsByLook.has(look)) roadsByLook.set(look, []);
    roadsByLook.get(look).push(g);
    for (let i = 0; i < r.pts.length - 1; i++) graph.add(graph.node(r.pts[i][0], r.pts[i][1]), graph.node(r.pts[i + 1][0], r.pts[i + 1][1]), r);
  }
  const roadMats = [];
  for (const [look, list] of roadsByLook) {
    const [lanes, oneway] = look.split(':');
    const m = new THREE.MeshStandardMaterial({ map: roadTexture(Number(lanes), oneway === 'true'), roughness: 0.82, metalness: 0.0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    roadMats.push(m);
    const mesh = new THREE.Mesh(mergeGeometries(list), m);
    mesh.receiveShadow = shadows;
    group.add(mesh);
  }
  if (walks.length) {
    const sw = sidewalkTexture();
    const mesh = new THREE.Mesh(mergeGeometries(walks), new THREE.MeshStandardMaterial({ map: sw, roughness: 0.9, color: '#b8b4aa', polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
    mesh.receiveShadow = shadows;
    group.add(mesh);
  }

  // Parks and water.
  const flat = (rings, y) =>
    rings
      .filter((r) => r.length >= 3)
      .map((r) => new THREE.ShapeGeometry(new THREE.Shape(r.map((p) => new THREE.Vector2(p[0], -p[1])))).rotateX(-Math.PI / 2).translate(0, y, 0));
  const parkGeos = flat(city.parks ?? [], 0.02);
  if (parkGeos.length) {
    const t = groundTexture('grass');
    t.repeat.set(0.15, 0.15);
    const park = new THREE.Mesh(mergeGeometries(parkGeos), new THREE.MeshStandardMaterial({ map: t, roughness: 1, color: '#9fb08f' }));
    park.receiveShadow = shadows;
    group.add(park);
  }
  const waterGeos = flat(city.water ?? [], 0.03);
  if (waterGeos.length) group.add(new THREE.Mesh(mergeGeometries(waterGeos), new THREE.MeshStandardMaterial({ color: '#0d1f2a', roughness: 0.08, metalness: 0.2 })));
  // Where the water is, for cars that drive off the bank.
  const boxOf = (ring) => ({ ring, x0: Math.min(...ring.map((p) => p[0])), x1: Math.max(...ring.map((p) => p[0])), z0: Math.min(...ring.map((p) => p[1])), z1: Math.max(...ring.map((p) => p[1])) });
  const waterBoxes = (city.water ?? []).filter((w) => w.length > 2).map(boxOf);
  const islandBoxes = (city.islands ?? []).filter((w) => w.length > 2).map(boxOf);
  // Islands in the river: land again, over the water.
  const islandGeos = flat(city.islands ?? [], 0.045);
  const islandTex = groundTex.clone();
  islandTex.repeat.set(1 / 6, 1 / 6);
  if (islandGeos.length) group.add(new THREE.Mesh(mergeGeometries(islandGeos), new THREE.MeshStandardMaterial({ map: islandTex, roughness: 0.95, color: '#8a8780' })));

  // Buildings (buildings.js): real colours, materials, roofs and parts from the map; the city's look
  // where the map says little; listed landmarks drawn apart so a model can replace them.
  // A big city (over 3 km across) is drawn in 600 m squares: those near the start now, the rest a
  // little each frame while you play (nearest first), so the game starts quickly.
  const big = (city.radius ?? 0) > 1600;
  const chunks = []; // parts hidden when far away (see update)
  const squareMeshes = new Set();
  const addSquare = (meshes) => {
    const cam = world.camera.position;
    for (const mesh of meshes) {
      mesh.geometry.computeBoundingBox();
      const bb = mesh.geometry.boundingBox;
      chunks.push({ mesh, box: [bb.min.x, bb.min.z, bb.max.x, bb.max.z] });
      squareMeshes.add(mesh);
      mesh.visible = Math.hypot(Math.max(0, bb.min.x - cam.x, cam.x - bb.max.x), Math.max(0, bb.min.z - cam.z, cam.z - bb.max.z)) < 1500;
    }
  };
  const areas = big ? { area: 600, near: opts.near ?? 800, from: city.spawn ?? { x: 0, z: 0 }, onSquare: addSquare } : {};
  const built = buildBuildings(group, city, { look: opts.look, landmarks: opts.landmarks, physics: opts.physics, shadows, ...areas });
  const facadeMats = built.facadeMats;
  const beacons = built.beacons;
  // Red aviation lights on the skyscrapers.
  if (beacons.length) {
    const g = new THREE.SphereGeometry(0.9, 8, 6);
    const m = new THREE.MeshBasicMaterial({ color: '#ff2a1a' });
    const inst = new THREE.InstancedMesh(g, m, beacons.length);
    beacons.forEach((b, i) => inst.setMatrixAt(i, new THREE.Matrix4().makeTranslation(b[0], b[1], b[2])));
    group.add(inst);
  }

  // Street lights along the bigger roads (both sides), with warm pools of light on the road.
  const lamps = [];
  const spacing = opts.lampSpacing ?? 34;
  for (const r of city.roads) {
    if (!['trunk', 'primary', 'secondary', 'tertiary'].includes(r.kind)) continue;
    let carry = rand() * spacing;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const [ax, az] = r.pts[i];
      const [bx, bz] = r.pts[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      const dx = (bx - ax) / len;
      const dz = (bz - az) / len;
      for (let s = carry; s < len; s += spacing) {
        const side = lamps.length % 2 ? 1 : -1;
        const off = r.width / 2 + 1.2;
        lamps.push({ x: ax + dx * s - dz * off * side, z: az + dz * s + dx * off * side, toward: [dz * side, -dx * side] });
      }
      carry = (carry - len) % spacing;
      if (carry < 0) carry += spacing;
    }
  }
  const lampsMax = Math.min(lamps.length, 2500);
  const poleG = new THREE.CylinderGeometry(0.09, 0.14, 8, 6).translate(0, 4, 0);
  const armG = new THREE.BoxGeometry(0.12, 0.12, 2.2).translate(0, 8, 1.0);
  const headG = new THREE.BoxGeometry(0.5, 0.18, 0.9).translate(0, 7.9, 2.0);
  const poleMat = new THREE.MeshStandardMaterial({ color: '#2b2d30', roughness: 0.6, metalness: 0.7 });
  const headMat = new THREE.MeshStandardMaterial({ color: '#222', emissive: '#ffcf8a', emissiveIntensity: 6 });
  const pole = new THREE.InstancedMesh(mergeGeometries([poleG, armG]), poleMat, lampsMax);
  const head = new THREE.InstancedMesh(headG, headMat, lampsMax);
  const pool = new THREE.InstancedMesh(new THREE.PlaneGeometry(11, 11).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: glowTexture('255,190,120'), transparent: true, opacity: 0.26, depthWrite: false, blending: THREE.AdditiveBlending, fog: true }), lampsMax);
  const mtx = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  for (let i = 0; i < lampsMax; i++) {
    const l = lamps[i];
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(l.toward[0], l.toward[1]));
    mtx.compose(new THREE.Vector3(l.x, 0, l.z), q, new THREE.Vector3(1, 1, 1));
    pole.setMatrixAt(i, mtx);
    head.setMatrixAt(i, mtx);
    pool.setMatrixAt(i, new THREE.Matrix4().makeTranslation(l.x + l.toward[0] * 2.4, 0.09, l.z + l.toward[1] * 2.4));
  }
  pole.castShadow = shadows;
  group.add(pole, head, pool);

  // Small things (trees, parked cars) are drawn in 200 m squares: squares out of view are skipped
  // and squares far from the camera are hidden (in update), so a big city stays fast.
  const inCells = (list, xzOf) => {
    const cells = new Map();
    for (const it of list) {
      const [x, z] = xzOf(it);
      const k = `${Math.floor(x / 200)},${Math.floor(z / 200)}`;
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(it);
    }
    return [...cells.values()];
  };
  const addChunk = (inst, list, xzOf, far) => {
    inst.computeBoundingSphere();
    let x = 0;
    let z = 0;
    for (const it of list) {
      const p = xzOf(it);
      x += p[0] / list.length;
      z += p[1] / list.length;
    }
    chunks.push({ mesh: inst, x, z, far: far + 145 });
    group.add(inst);
  };
  // Trees in the parks.
  if (opts.trees !== false && city.parks?.length) {
    const spots = [];
    for (const ring of city.parks) {
      const xs = ring.map((p) => p[0]);
      const zs = ring.map((p) => p[1]);
      const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
      const area = (x1 - x0) * (z1 - z0);
      for (let k = 0; k < Math.min(60, area / 90); k++) {
        const x = x0 + rand() * (x1 - x0);
        const z = z0 + rand() * (z1 - z0);
        if (inside(ring, x, z)) spots.push([x, z, 0.8 + rand() * 0.7]);
      }
    }
    if (spots.length) {
      // In 200 m squares like the street trees, so far-off parks are not drawn.
      const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 3, 6).translate(0, 1.5, 0);
      const crownGeo = new THREE.IcosahedronGeometry(2.4, 1).translate(0, 4.6, 0);
      const trunkMat = new THREE.MeshStandardMaterial({ color: '#3a2a1e', roughness: 1 });
      const crownMat = new THREE.MeshStandardMaterial({ color: '#2d4a26', roughness: 1, flatShading: true });
      for (const cell of inCells(spots, (t) => t)) {
        const trunk = new THREE.InstancedMesh(trunkGeo, trunkMat, cell.length);
        const crown = new THREE.InstancedMesh(crownGeo, crownMat, cell.length);
        cell.forEach(([x, z, s], i) => {
          const m = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * 6), new THREE.Vector3(s, s, s));
          trunk.setMatrixAt(i, m);
          crown.setMatrixAt(i, m);
        });
        trunk.castShadow = crown.castShadow = shadows;
        addChunk(trunk, cell, (t) => t, 420);
        addChunk(crown, cell, (t) => t, 420);
      }
    }
  }

  // ---- Street level: shop fronts, roof edges, rooftop units ------------------------------------
  // A ring of wall quads round a footprint, pushed `offset` metres outwards (shop fronts sit just
  // proud of the wall). u runs along the walls in tiles of `tile` metres, v from y0 to y1.
  const wallRing = (pts, y0, y1, offset, tile, out) => {
    let run = 0;
    // Which way is out: found once for the footprint (every wall of a simple outline turns the same way).
    let flip = null;
    for (let i = 0; i < pts.length; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[(i + 1) % pts.length];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 2.5) {
        run += len;
        continue;
      }
      let nx = -(bz - az) / len;
      let nz = (bx - ax) / len;
      flip ??= inside(pts, (ax + bx) / 2 + nx * 0.3, (az + bz) / 2 + nz * 0.3);
      if (flip) {
        nx = -nx;
        nz = -nz;
      }
      const A = [ax + nx * offset, y0, az + nz * offset];
      const B = [bx + nx * offset, y0, bz + nz * offset];
      const C = [bx + nx * offset, y1, bz + nz * offset];
      const D = [ax + nx * offset, y1, az + nz * offset];
      const u0 = run / tile;
      const u1 = (run + len) / tile;
      const tri = flip ? [A, C, B, A, D, C] : [A, B, C, A, C, D];
      const uvs = flip ? [[u0, 0], [u1, 1], [u1, 0], [u0, 0], [u0, 1], [u1, 1]] : [[u0, 0], [u1, 0], [u1, 1], [u0, 0], [u1, 1], [u0, 1]];
      for (const p of tri) out.pos.push(...p);
      for (const uv of uvs) out.uv.push(...uv);
      run += len;
    }
  };
  const asGeometry = ({ pos, uv }) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    return g;
  };
  const shopsBySeed = [
    { pos: [], uv: [] },
    { pos: [], uv: [] },
    { pos: [], uv: [] },
  ];
  const parapets = { pos: [], uv: [] };
  const roofUnits = [];
  const tanks = [];
  for (const b of city.buildings) {
    if (b.pts.length < 3 || b.hidden || b.part) continue;
    const flatRoof = built.roofOf(b) === 'flat';
    const area = Math.abs(b.pts.reduce((s, p, i) => s + p[0] * b.pts[(i + 1) % b.pts.length][1] - b.pts[(i + 1) % b.pts.length][0] * p[1], 0) / 2);
    if (b.h >= 7 && !NO_SHOPS.test(b.kind) && !b.name && area > 60) wallRing(b.pts, 0, 4.4, 0.08, 24, shopsBySeed[Math.floor(rand() * 3)]);
    if (!flatRoof) continue;
    if (b.h >= 10) wallRing(b.pts, b.h, b.h + 0.9, 0, 6, parapets);
    if (b.h >= 8 && area > 150 && !b.holes?.length) {
      const xs = b.pts.map((p) => p[0]);
      const zs = b.pts.map((p) => p[1]);
      const n = Math.min(5, Math.floor(area / 260) + 1);
      for (let k = 0, tries = 0; k < n && tries < 30; tries++) {
        const x = Math.min(...xs) + rand() * (Math.max(...xs) - Math.min(...xs));
        const z = Math.min(...zs) + rand() * (Math.max(...zs) - Math.min(...zs));
        if (!inside(b.pts, x, z)) continue;
        k++;
        if (b.h < 60 && built.look.glass && rand() < 0.25) tanks.push([x, b.h, z, 0.8 + rand() * 0.5]);
        else roofUnits.push([x, b.h, z, rand() * Math.PI, 0.7 + rand() * 0.9]);
      }
    }
  }
  const shopMats = [];
  shopsBySeed.forEach((list, i) => {
    if (!list.pos.length) return;
    const { map, emissive } = shopTextures(i + 1);
    const m = new THREE.MeshStandardMaterial({ map, emissiveMap: emissive, emissive: '#ffffff', emissiveIntensity: 1, roughness: 0.45, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -1 });
    shopMats.push(m);
    const mesh = new THREE.Mesh(asGeometry(list), m);
    mesh.receiveShadow = shadows;
    group.add(mesh);
  });
  if (parapets.pos.length) {
    const mesh = new THREE.Mesh(asGeometry(parapets), new THREE.MeshStandardMaterial({ color: '#56585c', roughness: 0.9, side: THREE.DoubleSide }));
    mesh.castShadow = shadows;
    group.add(mesh);
  }
  const placeAll = (geo, mat, list, matrixOf) => {
    if (!list.length) return null;
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((it, i) => inst.setMatrixAt(i, matrixOf(it)));
    inst.castShadow = shadows;
    inst.receiveShadow = shadows;
    group.add(inst);
    return inst;
  };
  const up = new THREE.Vector3(0, 1, 0);
  placeAll(new THREE.BoxGeometry(2.2, 1.4, 2.8).translate(0, 0.7, 0), new THREE.MeshStandardMaterial({ color: '#8d9095', roughness: 0.6, metalness: 0.4 }), roofUnits, ([x, y, z, a, s]) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(up, a), new THREE.Vector3(s, s, s)));
  placeAll(mergeGeometries([new THREE.CylinderGeometry(1.6, 1.6, 2.6, 14).translate(0, 4.3, 0), new THREE.ConeGeometry(1.7, 0.9, 14).translate(0, 6.05, 0), new THREE.CylinderGeometry(0.08, 0.08, 3, 5).translate(1.2, 1.5, 1.2), new THREE.CylinderGeometry(0.08, 0.08, 3, 5).translate(-1.2, 1.5, -1.2), new THREE.CylinderGeometry(0.08, 0.08, 3, 5).translate(1.2, 1.5, -1.2), new THREE.CylinderGeometry(0.08, 0.08, 3, 5).translate(-1.2, 1.5, 1.2)]), new THREE.MeshStandardMaterial({ color: '#6b5444', roughness: 0.95 }), tanks, ([x, y, z, s]) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(s, s, s)));

  // ---- Kerbs along the roads ----------------------------------------------------------------
  const kerbs = [];
  for (const r of city.roads) {
    if (r.kind === 'motorway' || r.kind === 'service') continue;
    const y = (ROAD_Y[r.kind] ?? 0.05) + 0.1;
    for (const s of [-1, 1]) {
      const g = ribbon(r.pts, 0.3, y, 4, s * (r.width / 2 + 0.15));
      if (g) kerbs.push(g);
    }
  }
  if (kerbs.length) {
    const mesh = new THREE.Mesh(mergeGeometries(kerbs), new THREE.MeshStandardMaterial({ color: '#a19e96', roughness: 0.85 }));
    mesh.receiveShadow = shadows;
    group.add(mesh);
  }

  // ---- Junctions: zebra crossings and working traffic lights ---------------------------------
  const byNode = new Map();
  for (const e of graph.edges)
    for (const n of [e.a, e.b]) {
      if (!byNode.has(n)) byNode.set(n, []);
      byNode.get(n).push(e);
    }
  const junctions = [...byNode.entries()].filter(([, es]) => es.length >= 3 && es.some((e) => e.road.kind !== 'service'));
  const crossings = [];
  const signals = new Map(); // `${node.id}:${edge.id}` → { j, group }
  const signalPoles = [];
  const junctionTimers = [];
  const BIG = ['trunk', 'primary', 'secondary', 'tertiary'];
  for (const [n, es] of junctions) {
    const clear = Math.max(...es.map((e) => e.road.width / 2)) + 1;
    const lit = es.some((e) => BIG.includes(e.road.kind)) && es.length <= 6;
    const j = junctionTimers.length;
    if (lit) junctionTimers.push(rand() * 20);
    let axis0 = null;
    for (const e of es) {
      if (e.road.kind === 'service' || e.road.kind === 'motorway') continue;
      const o = e.a === n ? e.b : e.a;
      const len = Math.hypot(o.x - n.x, o.z - n.z);
      if (len < clear + 6) continue;
      const dx = (o.x - n.x) / len;
      const dz = (o.z - n.z) / len;
      const w = e.road.width;
      // A crossing just outside the junction box: corners across the road, 3 m deep.
      const cx = n.x + dx * (clear + 1.5);
      const cz = n.z + dz * (clear + 1.5);
      const y = (ROAD_Y[e.road.kind] ?? 0.05) + 0.012;
      const ax = -dz * (w / 2);
      const az = dx * (w / 2);
      const P = [
        [cx + ax - dx * 1.5, y, cz + az - dz * 1.5],
        [cx - ax - dx * 1.5, y, cz - az - dz * 1.5],
        [cx - ax + dx * 1.5, y, cz - az + dz * 1.5],
        [cx + ax + dx * 1.5, y, cz + az + dz * 1.5],
      ];
      // Facing up whichever way round the corners came out.
      const upward = (P[1][0] - P[0][0]) * (P[2][2] - P[0][2]) - (P[1][2] - P[0][2]) * (P[2][0] - P[0][0]) < 0;
      const order = upward ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
      const u = w / 3;
      const UV = [[0, 0], [u, 0], [u, 1], [0, 1]];
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(order.flatMap((i) => P[i]), 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(order.flatMap((i) => UV[i]), 2));
      g.computeVertexNormals();
      crossings.push(g);
      if (!lit) continue;
      // Cars coming in along this road stop for red: a pole on their right, facing them.
      const a = Math.atan2(dx, dz);
      if (axis0 === null) axis0 = a;
      const groupOf = Math.abs(Math.sin(a - axis0)) < 0.5 ? 0 : 1;
      signals.set(`${n.id}:${e.id}`, { j, group: groupOf });
      signalPoles.push({ x: cx + dx * 1.8 + dz * (w / 2 + 0.7), z: cz + dz * 1.8 - dx * (w / 2 + 0.7), face: a, j, group: groupOf });
    }
  }
  if (crossings.length) {
    const m = new THREE.MeshStandardMaterial({ map: crossingTexture(), transparent: true, roughness: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    group.add(new THREE.Mesh(mergeGeometries(crossings), m));
  }
  const PHASE = 20;
  /** red / amber / green for a junction's group at a time. */
  const lightOf = (j, grp, time) => {
    const t = (time + junctionTimers[j]) % PHASE;
    const local = grp === 0 ? t : (t + PHASE / 2) % PHASE;
    return local < 7.5 ? 'green' : local < 9.5 ? 'amber' : 'red';
  };
  const lightsMax = Math.min(signalPoles.length, 1200);
  let lampInst = null;
  if (lightsMax) {
    const poleGeo = mergeGeometries([new THREE.CylinderGeometry(0.08, 0.1, 4.2, 6).translate(0, 2.1, 0), new THREE.BoxGeometry(0.34, 1.05, 0.28).translate(0, 3.75, 0)]);
    const poles = new THREE.InstancedMesh(poleGeo, new THREE.MeshStandardMaterial({ color: '#1d1f22', roughness: 0.5, metalness: 0.6 }), lightsMax);
    lampInst = new THREE.InstancedMesh(new THREE.SphereGeometry(0.11, 6, 4), new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }), lightsMax * 3);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < lightsMax; i++) {
      const s = signalPoles[i];
      const q = new THREE.Quaternion().setFromAxisAngle(up, s.face);
      poles.setMatrixAt(i, m4.compose(new THREE.Vector3(s.x, 0, s.z), q, new THREE.Vector3(1, 1, 1)));
      for (let k = 0; k < 3; k++) {
        const local = new THREE.Vector3(0, 4.1 - k * 0.32, 0.15).applyQuaternion(q);
        lampInst.setMatrixAt(i * 3 + k, new THREE.Matrix4().makeTranslation(s.x + local.x, local.y, s.z + local.z));
        lampInst.setColorAt(i * 3 + k, new THREE.Color('#111'));
      }
    }
    poles.castShadow = shadows;
    group.add(poles, lampInst);
  }
  const LAMP_ON = [new THREE.Color('#ff2a1f').multiplyScalar(3), new THREE.Color('#ffb020').multiplyScalar(3), new THREE.Color('#2bff7a').multiplyScalar(3)];
  const LAMP_OFF = [new THREE.Color('#2a0605'), new THREE.Color('#2a1d05'), new THREE.Color('#05230f')];
  let clockNow = 0;
  let shownStates = '';

  // ---- Street trees and parked cars ----------------------------------------------------------
  const near = new Map(); // 20 m grid of junction points and lamps: no tree or parked car on them
  const cell = (x, z) => `${Math.floor(x / 20)},${Math.floor(z / 20)}`;
  const mark = (x, z, r, kind) => {
    const k = cell(x, z);
    if (!near.has(k)) near.set(k, []);
    near.get(k).push([x, z, r, kind]);
  };
  const blocked = (x, z, kinds) => {
    const cx = Math.floor(x / 20);
    const cz = Math.floor(z / 20);
    for (let i = -1; i <= 1; i++)
      for (let k = -1; k <= 1; k++)
        for (const [px, pz, r, kind] of near.get(`${cx + i},${cz + k}`) ?? []) if (kinds.includes(kind) && (px - x) ** 2 + (pz - z) ** 2 < r * r) return true;
    return false;
  };
  for (const [n, es] of junctions) mark(n.x, n.z, Math.max(...es.map((e) => e.road.width / 2)) + 9, 'junction');
  for (const l of lamps.slice(0, lampsMax)) mark(l.x, l.z, 4, 'lamp');
  const treeSpots = [];
  const parked = [];
  const along = (r, spacing, fn) => {
    let carry = spacing / 2;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const [ax, az] = r.pts[i];
      const [bx, bz] = r.pts[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.01) continue;
      const dx = (bx - ax) / len;
      const dz = (bz - az) / len;
      for (let s = carry; s < len; s += spacing) fn(ax + dx * s, az + dz * s, dx, dz);
      carry = (carry - len) % spacing;
      if (carry < 0) carry += spacing;
    }
  };
  for (const r of city.roads) {
    if (['tertiary', 'secondary', 'residential', 'primary', 'unclassified'].includes(r.kind) && opts.trees !== false)
      along(r, 15, (x, z, dx, dz) => {
        for (const s of [-1, 1]) {
          const tx = x - dz * s * (r.width / 2 + 2.3);
          const tz = z + dx * s * (r.width / 2 + 2.3);
          if (rand() < 0.3 || blocked(tx, tz, ['junction', 'lamp', 'tree'])) continue;
          mark(tx, tz, 6, 'tree');
          treeSpots.push([tx, tz, 0.75 + rand() * 0.5]);
        }
      });
    if (r.width >= 13 && !['motorway', 'trunk', 'service'].includes(r.kind) && opts.parked !== false)
      along(r, 7.5, (x, z, dx, dz) => {
        for (const s of [-1, 1]) {
          if (rand() < 0.45) continue;
          const px = x - dz * s * (r.width / 2 - 1.15);
          const pz = z + dx * s * (r.width / 2 - 1.15);
          if (blocked(px, pz, ['junction'])) continue;
          // Parked facing the way traffic goes on that side.
          parked.push([px, pz, Math.atan2(dx, dz) + (s > 0 ? 0 : Math.PI)]);
        }
      });
  }
  if (treeSpots.length) {
    const spots = treeSpots.slice(0, Math.round(2500 * grow));
    // A leafy crown: many soft clumps, each lumpy, so it reads as foliage and not as a ball.
    const tr = rng(77);
    const clumps = [];
    for (let k = 0; k < 9; k++) {
      const a = (k / 9) * Math.PI * 2;
      const ring = k === 0 ? 0 : 1.1 + tr() * 0.5;
      const g = new THREE.IcosahedronGeometry(1.05 + tr() * 0.55, 1);
      const p = g.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const f = 0.82 + tr() * 0.3;
        p.setXYZ(i, p.getX(i) * f, p.getY(i) * f * 0.85, p.getZ(i) * f);
      }
      g.translate(Math.cos(a) * ring, 4.6 + (k === 0 ? 1.4 : tr() * 1.4), Math.sin(a) * ring);
      g.deleteAttribute('uv');
      clumps.push(g);
    }
    const crownGeo = mergeGeometries(clumps);
    crownGeo.computeVertexNormals();
    const trunkGeo = new THREE.CylinderGeometry(0.13, 0.22, 4.2, 6).translate(0, 2.1, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#3b2c20', roughness: 1 });
    const crownMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 });
    const greens = ['#2f5a2a', '#3b6b2f', '#2a4f2c', '#46732f', '#355e36'];
    for (const cell of inCells(spots, (t) => t)) {
      const trunk = new THREE.InstancedMesh(trunkGeo, trunkMat, cell.length);
      const crown = new THREE.InstancedMesh(crownGeo, crownMat, cell.length);
      cell.forEach(([x, z, s], i) => {
        const m = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(up, rand() * 6), new THREE.Vector3(s, s * (0.9 + rand() * 0.25), s));
        trunk.setMatrixAt(i, m);
        crown.setMatrixAt(i, m);
        crown.setColorAt(i, new THREE.Color(greens[Math.floor(rand() * greens.length)]));
      });
      trunk.castShadow = crown.castShadow = shadows;
      crown.receiveShadow = shadows;
      addChunk(trunk, cell, (t) => t, 300);
      addChunk(crown, cell, (t) => t, 300);
    }
  }
  if (parked.length) {
    const cars = parked.slice(0, Math.round(400 * grow));
    const kinds = ['sports', 'suv', 'muscle', 'luxury', 'coupe'];
    const colours = ['#1b1c1f', '#e9e9e6', '#8a8d92', '#5b0f14', '#13294b', '#3d4a3a', '#c9c3b5', '#2e2f33'];
    for (const [ki, kind] of kinds.entries()) {
      const mine = cars.filter((_, i) => i % kinds.length === ki);
      if (!mine.length) continue;
      const parts = parkedCarParts(kind);
      for (const cell of inCells(mine, (c) => c)) {
        const mtx = cell.map(([x, z, h]) => new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(up, h), new THREE.Vector3(1, 1, 1)));
        const paints = cell.map(() => new THREE.Color(colours[Math.floor(rand() * colours.length)]));
        for (const { geometry, material, paint } of parts) {
          const inst = new THREE.InstancedMesh(geometry, material, cell.length);
          mtx.forEach((m, i) => {
            inst.setMatrixAt(i, m);
            if (paint) inst.setColorAt(i, paints[i]);
          });
          inst.castShadow = shadows;
          addChunk(inst, cell, (c) => c, 140);
        }
      }
    }
    if (opts.physics) {
      const { world: pw, RAPIER } = opts.physics;
      for (const [x, z, h] of cars) pw.createCollider(RAPIER.ColliderDesc.cuboid(0.95, 0.65, 2.25).setTranslation(x, 0.7, z).setRotation(quatY(h)).setFriction(0.4));
    }
  }

  // Physics: the ground, and walls at the edge of the map so cars stay in the city.
  if (opts.physics) {
    const { world: pw, RAPIER } = opts.physics;
    pw.createCollider(RAPIER.ColliderDesc.cuboid(radius * 3, 0.5, radius * 3).setTranslation(0, -0.5, 0).setFriction(1.0));
    const edge = radius * 1.08;
    for (let a = 0; a < 48; a++) {
      const ang = (a / 48) * Math.PI * 2;
      const seg = ((Math.PI * 2 * edge) / 48) * 0.55;
      pw.createCollider(RAPIER.ColliderDesc.cuboid(seg, 6, 1).setTranslation(Math.cos(ang) * edge, 5, Math.sin(ang) * edge).setRotation(quatY(-ang + Math.PI / 2)));
    }
  }

  // A big city (over 3 km across): its merged roads, walls and roofs are cut into 600 m squares,
  // and squares lost in the haze are not drawn. Smaller cities are drawn whole, as before.
  if (big) chunks.push(...chunkMeshes(group, 600, new Set([ground, ...squareMeshes])));

  let lastCull = -1;
  // Roads: a little glossy at night; in rain they turn into dark mirrors that catch every light.
  let timeName = 'night';
  let wet = false;
  const roadLook = () => {
    for (const m of roadMats) {
      m.roughness = wet ? 0.14 : timeName === 'night' ? 0.42 : timeName === 'dusk' ? 0.6 : 0.82;
      m.color.set(wet ? '#8d8f94' : '#ffffff');
      m.envMapIntensity = wet ? 1.6 : 1;
    }
    // Wet tarmac throws the street lights back much brighter.
    pool.material.opacity = wet ? 0.5 : 0.26;
  };
  // Night: windows and lamps glow; day: they are off.
  world.onTime?.((t) => {
    for (const m of facadeMats) m.emissiveIntensity = t.windows;
    for (const m of shopMats) m.emissiveIntensity = t.name === 'day' ? 0.12 : t.name === 'dusk' ? 0.8 : 1;
    headMat.emissiveIntensity = t.lamps ? 6 : 0.2;
    pool.visible = !!t.lamps;
    timeName = t.name;
    roadLook();
  });

  return {
    group,
    graph,
    bounds: radius,
    spawn: city.spawn ?? { x: 0, z: 0, heading: 0 },
    attribution: city.attribution ?? '© OpenStreetMap contributors',
    /** The best-known buildings on the map, biggest first: { name, kind, x, z, h, size }. */
    landmarks: city.landmarks ?? [],
    /** The look used where the map gives no colours (a LOOKS entry from buildings.js). */
    look: built.look,
    /** How many 600 m squares of a big city are still to be drawn (0 when it is all there). */
    squaresLeft: () => built.waiting(),
    /** Puts a realistic model in place of a famous building: { name, model: '/assets/…glb', turn?, scale?, height? }. */
    placeLandmark: (o) => placeLandmark(group, city, built.landmarkGroups, o),
    /** Moves the traffic lights on (call once a frame with the game time in seconds). */
    update(time) {
      clockNow = time;
      // A big city: draw a little more of the squares still waiting (a few ms a frame; more when
      // the next one is in sight).
      if (built.waiting()) built.more(world.camera.position.x, world.camera.position.z);
      // Hide far squares of trees and parked cars (checked four times a second).
      if (Math.abs(time - lastCull) > 0.25) {
        lastCull = time;
        const cam = world.camera.position;
        // How far the haze lets you see (with a margin for tall buildings and the square's size).
        // (At 1.7 / density the haze already hides 95%.) A square of a big city counts from its
        // nearest edge; trees and parked cars from their middle.
        const haze = world.scene.fog?.density ? 1.7 / world.scene.fog.density : 1500;
        for (const c of chunks) {
          if (c.box) {
            const dx = Math.max(0, c.box[0] - cam.x, cam.x - c.box[2]);
            const dz = Math.max(0, c.box[1] - cam.z, cam.z - c.box[3]);
            c.mesh.visible = dx * dx + dz * dz < haze * haze;
          } else c.mesh.visible = (c.x - cam.x) ** 2 + (c.z - cam.z) ** 2 < c.far * c.far;
        }
      }
      if (!lampInst) return;
      let states = '';
      for (let i = 0; i < lightsMax; i++) states += lightOf(signalPoles[i].j, signalPoles[i].group, time)[0];
      if (states === shownStates) return;
      shownStates = states;
      for (let i = 0; i < lightsMax; i++) {
        const on = states[i] === 'r' ? 0 : states[i] === 'a' ? 1 : 2;
        for (let k = 0; k < 3; k++) lampInst.setColorAt(i * 3 + k, k === on ? LAMP_ON[k] : LAMP_OFF[k]);
      }
      lampInst.instanceColor.needsUpdate = true;
    },
    /** The light for cars arriving at `node` along `edge`: 'green' | 'amber' | 'red', or null (no lights there). */
    signalAt(node, edge) {
      const s = signals.get(`${node.id}:${edge.id}`);
      return s ? lightOf(s.j, s.group, clockNow) : null;
    },
    /** Wet roads (rain on) or dry. */
    setWet(on) {
      wet = !!on;
      roadLook();
    },
    get wet() {
      return wet;
    },
    /** Junctions with traffic lights (for the minimap or missions). */
    get trafficLights() {
      return signalPoles.length;
    },
    /**
     * True when (x, z) is on a river, lake or the sea: inside the water, not on an island and not on a
     * road (a road over water is a bridge).
     */
    inWater(x, z) {
      if (!waterBoxes.some((w) => x >= w.x0 && x <= w.x1 && z >= w.z0 && z <= w.z1 && inside(w.ring, x, z))) return false;
      if (islandBoxes.some((w) => x >= w.x0 && x <= w.x1 && z >= w.z0 && z <= w.z1 && inside(w.ring, x, z))) return false;
      const road = this.roadAt(x, z);
      return !road || Math.hypot(road.x - x, road.z - z) > (road.edge.road.width ?? 8) / 2 + 1.5;
    },
    /** The nearest point on a road (for respawning a car that left the road). */
    roadAt(x, z) {
      let best = null;
      let d = Infinity;
      for (const e of graph.edges) {
        const t = Math.max(0, Math.min(1, ((x - e.a.x) * (e.b.x - e.a.x) + (z - e.a.z) * (e.b.z - e.a.z)) / (e.len * e.len)));
        const px = e.a.x + (e.b.x - e.a.x) * t;
        const pz = e.a.z + (e.b.z - e.a.z) * t;
        const dd = (px - x) ** 2 + (pz - z) ** 2;
        if (dd < d) {
          d = dd;
          best = { x: px, z: pz, heading: Math.atan2(e.b.x - e.a.x, e.b.z - e.a.z), edge: e };
        }
      }
      return best;
    },
  };
}

function quatY(a) {
  return { x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) };
}

function inside(ring, x, z) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

/**
 * A parked car as a few merged meshes (paint, glass, dark parts, metal): drawn hundreds of times at
 * almost no cost. The paint takes each car's own colour.
 */
const parkedCache = new Map();
function parkedCarParts(style) {
  if (parkedCache.has(style)) return parkedCache.get(style);
  const m = createCarModel({ style, color: '#ffffff', finish: 'gloss' });
  m.setHeadlights(false);
  m.group.updateMatrixWorld(true);
  const parts = { paint: [], glass: [], dark: [], metal: [], lamp: [] };
  m.group.traverse((o) => {
    if (!o.isMesh || o.material.side === THREE.BackSide) return;
    // Parked cars are lighter: no small trims, and tyres are plain cylinders (a fraction of the triangles).
    if (o.geometry.type === 'TubeGeometry' || o.geometry.type === 'TorusGeometry') return;
    if (o.geometry.type === 'LatheGeometry') {
      const bb = new THREE.Box3().setFromObject(o);
      const c = bb.getCenter(new THREE.Vector3());
      const sz = bb.getSize(new THREE.Vector3());
      const side = sz.x < sz.z; // the wheel's axle runs across the car (x)
      const r = Math.max(sz.y, side ? sz.z : sz.x) / 2;
      const cyl = new THREE.CylinderGeometry(r, r, side ? sz.x : sz.z, 16, 1).rotateZ(side ? Math.PI / 2 : 0).rotateX(side ? 0 : Math.PI / 2).translate(c.x, c.y, c.z);
      parts.dark.push(cyl.toNonIndexed().deleteAttribute('uv'));
      return;
    }
    let g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    if (g.index) g = g.toNonIndexed();
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const mat = o.material;
    const glow = mat.emissive && mat.emissive.r + mat.emissive.g + mat.emissive.b > 0.6;
    const key = mat === m.paint ? 'paint' : mat.transparent ? 'glass' : glow ? 'lamp' : mat.metalness >= 0.7 ? 'metal' : 'dark';
    parts[key].push(g);
  });
  const mats = {
    paint: new THREE.MeshPhysicalMaterial({ color: '#ffffff', metalness: 0.05, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.06 }),
    glass: new THREE.MeshPhysicalMaterial({ color: '#0a0e14', metalness: 0.2, roughness: 0.05, clearcoat: 1, envMapIntensity: 2 }),
    dark: new THREE.MeshStandardMaterial({ color: '#111214', roughness: 0.7 }),
    metal: new THREE.MeshStandardMaterial({ color: '#c9ccd1', metalness: 0.75, roughness: 0.32 }),
    lamp: new THREE.MeshStandardMaterial({ color: '#8a8580', roughness: 0.3 }),
  };
  const out = Object.entries(parts)
    .filter(([, list]) => list.length)
    .map(([k, list]) => ({ geometry: mergeGeometries(list), material: mats[k], paint: k === 'paint' }));
  parkedCache.set(style, out);
  return out;
}
