// Police tactics on top of the pursuit, as the heat rises: spike strips across the road ahead from
// heat 2, roadblocks of police cars from heat 3, and a helicopter with a searchlight from heat 4.
// Everything is placed on the road the player is heading down (from the city's road graph).
// Events: 'spikes' (tyres burst), 'roadblock', 'spike_strip', 'helicopter'.
import * as THREE from 'three';
import { createCarModel } from './car.js';

export class PoliceTactics {
  /**
   * opts: { spikes: true, roadblocks: true, helicopter: true } (false turns one off)
   */
  constructor(ctx, city, police, opts = {}) {
    this.ctx = ctx;
    this.city = city;
    this.police = police;
    this.opts = { spikes: true, roadblocks: true, helicopter: true, ...opts };
    this.blocks = [];
    this.strips = [];
    this.heli = null;
    this.events = [];
    this.nextStrip = 6;
    this.nextBlock = 10;
  }

  /** A point on the road the player is driving down, about `dist` metres ahead (or null). */
  ahead(player, dist) {
    const g = this.city.graph;
    const p = player.body.translation();
    let fx = Math.sin(player.heading);
    let fz = Math.cos(player.heading);
    let at = g.nearest(p.x, p.z);
    if (!at) return null;
    let prev = null;
    let edge = null;
    let went = 0;
    for (let k = 0; k < 40 && went < dist; k++) {
      let best = null;
      let bs = 0.35;
      for (const e of at.edges) {
        const o = g.other(e, at);
        if (o === prev || e.road.kind === 'service') continue;
        const s = ((o.x - at.x) * fx + (o.z - at.z) * fz) / e.len;
        if (s > bs) {
          bs = s;
          best = e;
        }
      }
      if (!best) break;
      prev = at;
      at = g.other(best, at);
      edge = best;
      fx = (at.x - prev.x) / best.len;
      fz = (at.z - prev.z) / best.len;
      went = Math.hypot(at.x - p.x, at.z - p.z);
    }
    if (!edge || went < dist * 0.6) return null;
    const back = Math.min(edge.len * 0.5, 14);
    return { x: at.x - fx * back, z: at.z - fz * back, heading: Math.atan2(fx, fz), width: edge.road.width };
  }

  /** Things traffic should stop for (roadblock cars), shaped like vehicles ({ body.translation() }). */
  obstacles() {
    return this.blocks.flatMap((b) => b.cars.map((c) => ({ body: { translation: () => c.group.position } })));
  }

  /** Is this collider part of a roadblock? */
  isBlock(handle) {
    return this.blocks.some((b) => b.colliders.some((c) => c.handle === handle));
  }

  // Roadblock: police cars parked across the road, lights flashing, a gap at one side to thread.
  placeBlock(at) {
    const { world, RAPIER } = this.ctx.physics;
    const w = Math.max(7, at.width);
    // Each car lies across the road (about 5.1 m of it). Wide roads keep a gap to thread; on narrow
    // ones the cars close the road and only the sidewalk is left.
    const n = Math.max(2, Math.min(4, Math.floor((w - 2.8) / 5.1)));
    const fromSide = Math.random() < 0.5 ? 1 : -1;
    const across = { x: Math.cos(at.heading), z: -Math.sin(at.heading) };
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const cars = [];
    const colliders = [];
    for (let i = 0; i < n; i++) {
      // Side by side from one kerb.
      const off = fromSide * (w / 2 - 2.55 - i * 5.1);
      const x = at.x + across.x * off;
      const z = at.z + across.z * off;
      const h = at.heading + Math.PI / 2 + (Math.random() - 0.5) * 0.25;
      const model = createCarModel({ style: 'police', police: true });
      model.setHeadlights(true);
      model.group.position.set(x, 0, z);
      model.group.rotation.y = h;
      this.ctx.scene.add(model.group);
      cars.push(model);
      colliders.push(
        world.createCollider(
          RAPIER.ColliderDesc.cuboid(model.size.width / 2, 0.7, model.size.length / 2)
            .setTranslation(x, 0.75, z)
            .setRotation({ x: 0, y: Math.sin(h / 2), z: 0, w: Math.cos(h / 2) })
            .setFriction(0.5)
            .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS),
          body,
        ),
      );
    }
    this.blocks.push({ x: at.x, z: at.z, heading: at.heading, cars, colliders, body, age: 0 });
    this.events.push({ type: 'roadblock', x: at.x, z: at.z });
  }

  removeBlock(b) {
    for (const m of b.cars) this.ctx.scene.remove(m.group);
    this.ctx.physics.world.removeRigidBody(b.body);
    this.blocks.splice(this.blocks.indexOf(b), 1);
  }

  // Spike strip: a studded band across the road; driving over it bursts the tyres.
  placeStrip(at) {
    const len = Math.max(6, at.width - 1);
    const g = new THREE.Group();
    const band = new THREE.Mesh(new THREE.BoxGeometry(len, 0.05, 0.42), new THREE.MeshStandardMaterial({ color: '#1a1a1c', roughness: 0.7 }));
    band.position.y = 0.1;
    g.add(band);
    const spikes = new THREE.InstancedMesh(new THREE.ConeGeometry(0.035, 0.14, 4), new THREE.MeshStandardMaterial({ color: '#c9ccd1', metalness: 0.8, roughness: 0.3 }), Math.floor(len * 6));
    const m = new THREE.Matrix4();
    for (let i = 0; i < spikes.count; i++) spikes.setMatrixAt(i, m.makeTranslation(-len / 2 + (i + 0.5) * (len / spikes.count), 0.19, (i % 2 ? 0.1 : -0.1)));
    g.add(spikes);
    // Reflective yellow ends, so the player can see it coming at night.
    for (const s of [-1, 1]) {
      const end = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 0.5), new THREE.MeshBasicMaterial({ color: '#ffcc00', toneMapped: false }));
      end.position.set((s * len) / 2, 0.12, 0);
      g.add(end);
    }
    g.position.set(at.x, 0, at.z);
    g.rotation.y = at.heading;
    this.ctx.scene.add(g);
    this.strips.push({ x: at.x, z: at.z, heading: at.heading, len, group: g, age: 0, used: false });
    this.events.push({ type: 'spike_strip', x: at.x, z: at.z });
  }

  removeStrip(s) {
    this.ctx.scene.remove(s.group);
    this.strips.splice(this.strips.indexOf(s), 1);
  }

  // Helicopter: follows from above, slower than a fast car; while it can see the player the
  // police never lose them (the escape timer does not run).
  makeHeli() {
    const g = new THREE.Group();
    const paint = new THREE.MeshStandardMaterial({ color: '#16213a', metalness: 0.5, roughness: 0.4 });
    const white = new THREE.MeshStandardMaterial({ color: '#e8ebf0', roughness: 0.5 });
    const glass = new THREE.MeshStandardMaterial({ color: '#0b1220', metalness: 0.3, roughness: 0.05 });
    const dark = new THREE.MeshStandardMaterial({ color: '#0a0a0c', roughness: 0.6 });
    const body = new THREE.Mesh(new THREE.SphereGeometry(1.25, 20, 14).scale(1, 0.9, 1.8), paint);
    const stripe = new THREE.Mesh(new THREE.SphereGeometry(1.27, 20, 6, 0, Math.PI * 2, Math.PI * 0.55, Math.PI * 0.12).scale(1, 0.9, 1.8), white);
    const nose = new THREE.Mesh(new THREE.SphereGeometry(1.0, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.8, 1.1).rotateX(Math.PI / 2), glass);
    nose.position.set(0, 0.05, 1.45);
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.32, 4.2, 10).rotateX(Math.PI / 2), paint);
    boom.position.set(0, 0.25, -3.6);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.1, 0.7), paint);
    fin.position.set(0, 0.75, -5.6);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.3, 0.16), dark);
    tail.position.set(0.16, 0.75, -5.6);
    const rotor = new THREE.Group();
    for (const a of [0, Math.PI / 2]) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(10.5, 0.05, 0.3), dark);
      blade.rotation.y = a;
      rotor.add(blade);
    }
    rotor.position.y = 1.45;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.5, 8), dark);
    mast.position.y = 1.2;
    for (const s of [-1, 1]) {
      const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.2, 6).rotateX(Math.PI / 2), dark);
      skid.position.set(s * 0.9, -1.35, 0);
      g.add(skid);
    }
    const blink = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), new THREE.MeshBasicMaterial({ color: '#ff2020', toneMapped: false }));
    blink.position.set(0, -0.95, -1.2);
    // The searchlight: a real light on the street, and a soft visible beam.
    const light = new THREE.SpotLight('#f4f7ff', 900, 140, 0.2, 0.55, 1.2);
    light.position.set(0, -1.1, 1.0);
    const target = new THREE.Object3D();
    const beam = new THREE.Mesh(
      new THREE.ConeGeometry(1, 1, 24, 1, true).translate(0, -0.5, 0),
      new THREE.MeshBasicMaterial({ color: '#dfe8ff', transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    g.add(body, stripe, nose, boom, fin, tail, rotor, mast, blink, light);
    g.rotation.order = 'YXZ'; // turn first, then lean the nose down along its own heading
    this.ctx.scene.add(g, target, beam);
    light.target = target;
    return { group: g, rotor, blink, light, target, beam, leaving: false, seen: true };
  }

  dropHeli() {
    if (!this.heli) return;
    this.ctx.scene.remove(this.heli.group, this.heli.target, this.heli.beam);
    this.heli = null;
  }

  /** Burst tyres: player.flat is the seconds left on flat tyres (the game slows the car meanwhile). */
  burst(player) {
    if (player.shield > 0) return false;
    player.flat = 20;
    this.events.push({ type: 'spikes' });
    return true;
  }

  update(dt, player, time) {
    const pp = player.body.translation();
    const heat = this.police.pursuit ? Math.floor(this.police.heat) : 0;
    // New tactics while the heat is high enough (never during the first seconds of a pursuit).
    if (heat >= 2 && this.opts.spikes) {
      this.nextStrip -= dt;
      if (this.nextStrip <= 0 && this.strips.length < 2) {
        this.nextStrip = 26 + Math.random() * 10;
        const at = this.ahead(player, 130 + Math.random() * 60);
        if (at) this.placeStrip(at);
        else this.nextStrip = 3; // no long enough road ahead yet: look again soon
      }
    }
    if (heat >= 3 && this.opts.roadblocks) {
      this.nextBlock -= dt;
      if (this.nextBlock <= 0 && this.blocks.length < 2) {
        this.nextBlock = 30 + Math.random() * 12;
        const at = this.ahead(player, 170 + Math.random() * 70);
        if (at) this.placeBlock(at);
        else this.nextBlock = 3;
      }
    }
    if (!heat) {
      this.nextStrip = 6;
      this.nextBlock = 10;
    }
    // Roadblocks: lights flash; cleared once passed, far away, or the pursuit is over.
    for (const b of [...this.blocks]) {
      b.age += dt;
      for (const m of b.cars) m.update(time, true);
      const d = Math.hypot(b.x - pp.x, b.z - pp.z);
      const behind = (pp.x - b.x) * Math.sin(b.heading) + (pp.z - b.z) * Math.cos(b.heading) > 40;
      if (d > 420 || (behind && d > 60) || (!heat && b.age > 4) || b.age > 120) this.removeBlock(b);
    }
    // Spike strips: driving over one bursts the tyres (once per strip).
    if (player.flat > 0) player.flat = Math.max(0, player.flat - dt);
    for (const s of [...this.strips]) {
      s.age += dt;
      const dx = pp.x - s.x;
      const dz = pp.z - s.z;
      const along = dx * Math.sin(s.heading) + dz * Math.cos(s.heading);
      const side = dx * Math.cos(s.heading) - dz * Math.sin(s.heading);
      if (!s.used && Math.abs(along) < 1.6 && Math.abs(side) < s.len / 2 + 0.6) {
        s.used = true;
        this.burst(player);
      }
      const d = Math.hypot(dx, dz);
      if (d > 420 || (s.used && d > 50) || (!heat && s.age > 4) || s.age > 90) this.removeStrip(s);
    }
    // Helicopter: arrives at heat 4, leaves when the pursuit ends.
    if (heat >= 4 && this.opts.helicopter && !this.heli) {
      this.heli = this.makeHeli();
      const h = player.heading;
      this.heli.group.position.set(pp.x - Math.sin(h) * 220, 70, pp.z - Math.cos(h) * 220);
      this.events.push({ type: 'helicopter' });
    }
    if (this.heli) {
      const hl = this.heli;
      if (!heat) hl.leaving = true;
      const gp = hl.group.position;
      const pv = player.body.linvel();
      // Hover a little behind and above the car, at most 34 m/s (a fast car can get away).
      const tx = hl.leaving ? gp.x + 40 : pp.x - pv.x * 0.6;
      const tz = hl.leaving ? gp.z + 40 : pp.z - pv.z * 0.6;
      const ty = hl.leaving ? 140 : 46;
      const dx = tx - gp.x;
      const dz = tz - gp.z;
      const dist = Math.hypot(dx, dz);
      const step = Math.min(dist, 34 * dt);
      if (dist > 0.01) {
        gp.x += (dx / dist) * step;
        gp.z += (dz / dist) * step;
        if (dist > 3) {
          let dh = Math.atan2(dx, dz) - hl.group.rotation.y;
          while (dh > Math.PI) dh -= Math.PI * 2;
          while (dh < -Math.PI) dh += Math.PI * 2;
          hl.group.rotation.y += dh * Math.min(1, dt * 1.5);
        }
      }
      gp.y += (ty - gp.y) * Math.min(1, dt * 0.8);
      hl.group.rotation.x = (step / Math.max(dt, 1e-3) / 34) * 0.18;
      hl.rotor.rotation.y += dt * 28;
      hl.blink.visible = time % 1 < 0.15;
      // The searchlight follows the car; it can see it within 95 m across the ground.
      const across = Math.hypot(pp.x - gp.x, pp.z - gp.z);
      hl.seen = !hl.leaving && across < 95;
      const aim = hl.seen ? pp : { x: gp.x + Math.sin(time * 0.7) * 30, y: 0, z: gp.z + Math.cos(time * 0.7) * 30 };
      hl.target.position.set(aim.x, 0, aim.z);
      const from = hl.light.getWorldPosition(new THREE.Vector3());
      const to = new THREE.Vector3(aim.x, 0, aim.z);
      const len = from.distanceTo(to);
      hl.beam.position.copy(from);
      hl.beam.scale.set(len * Math.tan(0.2), len, len * Math.tan(0.2));
      hl.beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), to.clone().sub(from).normalize());
      if (hl.seen) this.police.lostFor = 0;
      if (hl.leaving && gp.y > 120) this.dropHeli();
    }
  }

  /** Minimap marks: roadblocks red, spike strips orange, the helicopter blue. */
  marks() {
    return [
      ...this.blocks.map((b) => ({ x: b.x, z: b.z, color: '#ff3030', r: 9 })),
      ...this.strips.map((s) => ({ x: s.x, z: s.z, color: '#ff9a1f', r: 6 })),
      ...(this.heli ? [{ x: this.heli.group.position.x, z: this.heli.group.position.z, color: '#6aa8ff', r: 8 }] : []),
    ];
  }

  /** Clears everything (busted, escaped, travelling). */
  clear() {
    for (const b of [...this.blocks]) this.removeBlock(b);
    for (const s of [...this.strips]) this.removeStrip(s);
    this.dropHeli();
  }
}
