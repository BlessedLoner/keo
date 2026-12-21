// Big cities: one merged mesh for a whole 6 km city is drawn in full every frame, even the parts far
// behind the haze. These split such meshes into squares, so the far ones can be hidden.
import * as THREE from 'three';

/**
 * Splits a geometry into squares of `cell` metres (each triangle goes to the square its middle is
 * in). Returns [{ geometry, x, z }] (the square's centre), or null when it cannot be split
 * (several materials, or interleaved data).
 */
export function splitByCells(geometry, cell) {
  if (geometry.groups.length > 1) return null;
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const names = Object.keys(g.attributes);
  if (names.some((n) => g.attributes[n].isInterleavedBufferAttribute)) return null;
  const pos = g.getAttribute('position');
  const tris = Math.floor(pos.count / 3);
  const cellOf = new Int32Array(tris);
  const ids = new Map();
  const counts = [];
  for (let t = 0; t < tris; t++) {
    const i = t * 3;
    const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
    const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    const key = `${Math.floor(cx / cell)},${Math.floor(cz / cell)}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = counts.length;
      ids.set(key, id);
      counts.push(0);
    }
    cellOf[t] = id;
    counts[id]++;
  }
  const out = [...ids.entries()].map(([key, id]) => {
    const [ix, iz] = key.split(',').map(Number);
    const geo = new THREE.BufferGeometry();
    const arrays = {};
    for (const n of names) {
      const a = g.attributes[n];
      arrays[n] = new a.array.constructor(counts[id] * 3 * a.itemSize);
      geo.setAttribute(n, new THREE.BufferAttribute(arrays[n], a.itemSize, a.normalized));
    }
    return { geometry: geo, arrays, x: (ix + 0.5) * cell, z: (iz + 0.5) * cell, id };
  });
  const byId = [];
  for (const o of out) byId[o.id] = o;
  // Copy each triangle's values straight across (no per-triangle views: a big city has millions).
  for (const n of names) {
    const src = g.attributes[n].array;
    const size = g.attributes[n].itemSize * 3;
    const at = new Int32Array(out.length);
    for (let t = 0; t < tris; t++) {
      const id = cellOf[t];
      const dst = byId[id].arrays[n];
      let d = at[id] * size;
      const end = t * size + size;
      for (let k = t * size; k < end; k++) dst[d++] = src[k];
      at[id]++;
    }
  }
  return out.map(({ geometry: geo, x, z }) => {
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    return { geometry: geo, x, z };
  });
}

/**
 * Splits every large merged mesh directly under `group` (not instanced ones: those are placed and
 * updated on their own) into squares, in place. Returns [{ mesh, x, z, box }] for the distance cull
 * (box: [minX, minZ, maxX, maxZ] of what the square holds).
 */
export function chunkMeshes(group, cell = 400, skip = new Set()) {
  const parts = [];
  for (const o of [...group.children]) {
    if (!o.isMesh || o.isInstancedMesh || skip.has(o) || !o.geometry?.attributes?.position) continue;
    const pos = o.geometry.getAttribute('position');
    const tris = (o.geometry.index ? o.geometry.index.count : pos.count) / 3;
    if (tris < 64) continue;
    o.geometry.computeBoundingBox();
    const b = o.geometry.boundingBox;
    if (Math.max(b.max.x - b.min.x, b.max.z - b.min.z) < cell * 2) continue;
    // Only meshes drawn where they were made (no move, turn or scale): the squares keep their places.
    const placed = o.position.lengthSq() === 0 && o.rotation.x === 0 && o.rotation.y === 0 && o.rotation.z === 0 && o.scale.x === 1 && o.scale.y === 1 && o.scale.z === 1;
    const pieces = placed ? splitByCells(o.geometry, cell) : null;
    if (!pieces || pieces.length < 2) continue;
    for (const p of pieces) {
      const m = new THREE.Mesh(p.geometry, o.material);
      m.castShadow = o.castShadow;
      m.receiveShadow = o.receiveShadow;
      m.renderOrder = o.renderOrder;
      m.name = o.name;
      group.add(m);
      const bb = p.geometry.boundingBox;
      parts.push({ mesh: m, x: p.x, z: p.z, box: [bb.min.x, bb.min.z, bb.max.x, bb.max.z] });
    }
    group.remove(o);
    o.geometry.dispose();
  }
  return parts;
}
