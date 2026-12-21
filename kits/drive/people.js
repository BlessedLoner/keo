// People on the sidewalks: walkers who stroll along the streets near the player, turn at corners and
// jump clear of a car coming at them. Drawn as a few instanced meshes (one draw per body part), so a
// hundred walkers cost almost nothing. Nobody is ever run over: they always leap out of the way.
import * as THREE from 'three';

const SKIN = ['#f1c7a5', '#d9a57e', '#b97a52', '#8d5a3b', '#5e3b26', '#3f2a1d'];
const TOPS = ['#c0392b', '#2c3e50', '#ecf0f1', '#16a085', '#f39c12', '#8e44ad', '#2d2d2d', '#3d6fb6', '#b8b2a7', '#6b8e23', '#e67e22', '#7f1d1d'];
const BOTTOMS = ['#1f2937', '#2b3a55', '#3f3f46', '#11151c', '#5b4a3a', '#6b7280', '#283618'];

const PARTS = {
  torso: () => new THREE.CapsuleGeometry(0.17, 0.42, 4, 10).scale(1.2, 1, 0.72).translate(0, 1.2, 0),
  head: () => new THREE.SphereGeometry(0.115, 12, 10).translate(0, 1.64, 0.01),
  hair: () => new THREE.SphereGeometry(0.122, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55).translate(0, 1.66, -0.005),
  leg: () => new THREE.CapsuleGeometry(0.07, 0.7, 3, 8).translate(0, -0.42, 0),
  arm: () => new THREE.CapsuleGeometry(0.05, 0.52, 3, 8).translate(0, -0.3, 0),
};

export class People {
  /**
   * @param scene  the three.js scene
   * @param city   the city from buildCity (its road graph gives the sidewalks)
   * @param opts   { count = 80, radius = 150 }
   */
  constructor(scene, city, opts = {}) {
    this.count = opts.count ?? 80;
    this.radius = opts.radius ?? 150;
    this.edges = city.graph.edges.filter((e) => !['motorway', 'service', 'trunk'].includes(e.road.kind) && e.len > 6);
    this.walkers = [];
    const n = this.count;
    const mat = () => new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85 });
    this.mesh = {
      torso: new THREE.InstancedMesh(PARTS.torso(), mat(), n),
      head: new THREE.InstancedMesh(PARTS.head(), mat(), n),
      hair: new THREE.InstancedMesh(PARTS.hair(), new THREE.MeshStandardMaterial({ color: '#1b1410', roughness: 0.9 }), n),
      legs: new THREE.InstancedMesh(PARTS.leg(), mat(), n * 2),
      arms: new THREE.InstancedMesh(PARTS.arm(), mat(), n * 2),
    };
    for (const m of Object.values(this.mesh)) {
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = true;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(m);
    }
    this.tmp = { m: new THREE.Matrix4(), base: new THREE.Matrix4(), q: new THREE.Quaternion(), v: new THREE.Vector3(), s: new THREE.Vector3(1, 1, 1), limb: new THREE.Matrix4(), rot: new THREE.Matrix4() };
    this.dodges = 0;
  }

  spawn(near, index) {
    const options = this.edges.filter((e) => {
      const d = Math.hypot((e.a.x + e.b.x) / 2 - near.x, (e.a.z + e.b.z) / 2 - near.z);
      return d > 25 && d < this.radius;
    });
    if (!options.length) return null;
    const e = options[Math.floor(Math.random() * options.length)];
    const pick = (list) => new THREE.Color(list[Math.floor(Math.random() * list.length)]);
    const w = {
      e,
      t: Math.random(),
      dir: Math.random() < 0.5 ? 1 : -1,
      side: Math.random() < 0.5 ? 1 : -1,
      off: 0.9 + Math.random() * 0.7,
      speed: 1.1 + Math.random() * 0.6,
      phase: Math.random() * 10,
      height: 0.9 + Math.random() * 0.17,
      dodge: new THREE.Vector3(),
      dodgeT: 0,
      pos: null,
      heading: 0,
    };
    const top = pick(TOPS);
    this.mesh.torso.setColorAt(index, top);
    this.mesh.head.setColorAt(index, pick(SKIN));
    const bottom = pick(BOTTOMS);
    this.mesh.legs.setColorAt(index * 2, bottom);
    this.mesh.legs.setColorAt(index * 2 + 1, bottom);
    this.mesh.arms.setColorAt(index * 2, top);
    this.mesh.arms.setColorAt(index * 2 + 1, top);
    for (const m of Object.values(this.mesh)) if (m.instanceColor) m.instanceColor.needsUpdate = true;
    return w;
  }

  /** Where a walker should be: along its street, on the sidewalk on its side. */
  target(w) {
    const { a, b, len, road } = w.e;
    const dx = (b.x - a.x) / len;
    const dz = (b.z - a.z) / len;
    const o = road.width / 2 + w.off;
    return { x: a.x + (b.x - a.x) * w.t - dz * o * w.side, z: a.z + (b.z - a.z) * w.t + dx * o * w.side, dx: dx * w.dir, dz: dz * w.dir };
  }

  /**
   * @param dt      seconds
   * @param cars    vehicles to keep clear of: [{ position: Vector3, velocity?: {x,z} }]
   * @param center  where the player is (walkers live around it)
   */
  update(dt, cars, center) {
    while (this.walkers.length < this.count) {
      const w = this.spawn(center, this.walkers.length);
      if (!w) break;
      this.walkers.push(w);
    }
    const { m, base, q, v, s, limb, rot } = this.tmp;
    this.walkers.forEach((w, i) => {
      // Walk on; at a corner carry on into another street (or turn back at a dead end).
      w.t += (w.dir * w.speed * dt) / w.e.len;
      if (w.t > 1 || w.t < 0) {
        const node = w.t > 1 ? w.e.b : w.e.a;
        const next = node.edges.filter((x) => x !== w.e && this.edges.includes(x));
        if (next.length) {
          const e = next[Math.floor(Math.random() * next.length)];
          w.e = e;
          w.dir = e.a === node ? 1 : -1;
          w.t = w.dir > 0 ? 0 : 1;
        } else {
          w.dir = -w.dir;
          w.t = Math.min(1, Math.max(0, w.t));
        }
      }
      const tg = this.target(w);
      if (!w.pos) w.pos = new THREE.Vector3(tg.x, 0, tg.z);
      // A car coming at me fast: leap sideways out of its path.
      for (const c of cars) {
        const vel = c.velocity;
        if (!vel) continue;
        const sp = Math.hypot(vel.x, vel.z);
        if (sp < 3) continue;
        const rx = w.pos.x - c.position.x;
        const rz = w.pos.z - c.position.z;
        const fx = vel.x / sp;
        const fz = vel.z / sp;
        const ahead = rx * fx + rz * fz;
        const side = rx * fz - rz * fx;
        if (ahead > -1 && ahead < sp * 0.9 + 4 && Math.abs(side) < 2.6 && w.dodgeT <= 0) {
          const away = side >= 0 ? 1 : -1;
          w.dodge.set(fz * away, 0, -fx * away).multiplyScalar(3.2 - Math.abs(side) * 0.6);
          w.dodgeT = 2.2;
          this.dodges++;
        }
      }
      w.dodgeT = Math.max(0, w.dodgeT - dt);
      const leap = w.dodgeT > 1.6 ? 1 : w.dodgeT / 1.6; // out fast, back slowly
      const want = v.set(tg.x + w.dodge.x * leap, 0, tg.z + w.dodge.z * leap);
      const k = Math.min(1, dt * (w.dodgeT > 1.6 ? 12 : 3));
      const mx = want.x - w.pos.x;
      const mz = want.z - w.pos.z;
      w.pos.x += mx * k;
      w.pos.z += mz * k;
      const moving = Math.hypot(mx, mz) > 0.3 ? Math.atan2(mx, mz) : Math.atan2(tg.dx, tg.dz);
      let dh = moving - w.heading;
      while (dh > Math.PI) dh -= Math.PI * 2;
      while (dh < -Math.PI) dh += Math.PI * 2;
      w.heading += dh * Math.min(1, dt * 8);
      // Too far from the player: start again somewhere nearer.
      if (Math.hypot(w.pos.x - center.x, w.pos.z - center.z) > this.radius + 40) {
        const fresh = this.spawn(center, i);
        if (fresh) this.walkers[i] = fresh;
        return;
      }
      // Pose: a walk cycle (legs and arms swing opposite), a little bob, a hop while leaping.
      w.phase += dt * w.speed * 5.2 * (w.dodgeT > 1.6 ? 1.8 : 1);
      const swing = Math.sin(w.phase) * 0.5;
      const hop = w.dodgeT > 1.6 ? Math.sin(((2.2 - w.dodgeT) / 0.6) * Math.PI) * 0.35 : 0;
      const bob = Math.abs(Math.cos(w.phase)) * 0.035 + hop;
      q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, w.heading);
      base.compose(v.set(w.pos.x, bob, w.pos.z), q, s.set(w.height, w.height, w.height));
      this.mesh.torso.setMatrixAt(i, base);
      this.mesh.head.setMatrixAt(i, base);
      this.mesh.hair.setMatrixAt(i, base);
      for (const [j, sx] of [[0, -1], [1, 1]]) {
        const a = sx < 0 ? swing : -swing;
        m.copy(base).multiply(limb.makeTranslation(sx * 0.1, 0.88, 0)).multiply(rot.makeRotationX(a));
        this.mesh.legs.setMatrixAt(i * 2 + j, m);
        m.copy(base).multiply(limb.makeTranslation(sx * 0.27, 1.44, 0)).multiply(rot.makeRotationX(-a * 0.8)).multiply(limb.makeRotationZ(sx * 0.08));
        this.mesh.arms.setMatrixAt(i * 2 + j, m);
      }
    });
    const n = this.walkers.length;
    for (const [k, mesh] of Object.entries(this.mesh)) {
      mesh.count = k === 'legs' || k === 'arms' ? n * 2 : n;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Removes everyone (for example before a race). */
  clear() {
    this.walkers = [];
    for (const m of Object.values(this.mesh)) m.count = 0;
  }
}
