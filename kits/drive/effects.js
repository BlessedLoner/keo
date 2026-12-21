// Visual effects: skid marks, sparks, nitro flames and rain.
import * as THREE from 'three';
import { glowTexture } from './textures.js';

export class Effects {
  constructor(scene) {
    this.scene = scene;
    // Skid marks: a ring buffer of dark quads on the road.
    this.maxSkid = 1200;
    this.skids = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.28, 0.9).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#050505', transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }), this.maxSkid);
    this.skids.count = 0;
    this.skidI = 0;
    this.skids.frustumCulled = false;
    scene.add(this.skids);
    // Sparks.
    this.sparks = [];
    const n = 300;
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkPos = new Float32Array(n * 3);
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    this.sparkPts = new THREE.Points(this.sparkGeo, new THREE.PointsMaterial({ color: '#ffc06a', map: glowTexture('255,200,120'), size: 0.11, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
    this.sparkPts.frustumCulled = false;
    scene.add(this.sparkPts);
    // Nitro flame sprites (two exhausts).
    const flameMat = new THREE.SpriteMaterial({ map: glowTexture('120,170,255'), color: '#7fb2ff', blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
    this.flames = [new THREE.Sprite(flameMat), new THREE.Sprite(flameMat.clone())];
    for (const f of this.flames) {
      f.scale.set(0.9, 0.9, 1);
      f.visible = false;
      scene.add(f);
    }
    this.rain = null;
    // Puffs: road spray in the rain and smoke from a badly damaged engine (soft sprites that grow and fade).
    this.puffs = [];
    this.puffMats = {
      spray: new THREE.SpriteMaterial({ map: glowTexture('220,228,240'), color: '#c8d2de', transparent: true, depthWrite: false, opacity: 0.35 }),
      splash: new THREE.SpriteMaterial({ map: glowTexture('245,250,255'), color: '#f2f7ff', transparent: true, depthWrite: false, opacity: 0.85 }),
      smoke: new THREE.SpriteMaterial({ map: glowTexture('170,170,175'), color: '#9a9ba0', transparent: true, depthWrite: false, opacity: 0.75 }),
    };
    this.puffPool = [];
  }

  puff(kind, at, vel, size, life) {
    if (this.puffs.length > (kind === 'splash' ? 320 : 220)) return;
    const s = this.puffPool.pop() ?? new THREE.Sprite();
    s.material = this.puffMats[kind].clone();
    s.position.copy(at);
    s.scale.set(size, size, 1);
    s.visible = true;
    if (!s.parent) this.scene.add(s);
    this.puffs.push({ s, v: vel, life, max: life, grow: size * 2.2, base: this.puffMats[kind].opacity });
  }

  /** A big splash where a car went into the water. */
  splash(at) {
    for (let i = 0; i < 70; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.random() * 2.5;
      const v = 1.5 + Math.random() * 4;
      const p = new THREE.Vector3(at.x + Math.cos(a) * d, 0.2 + Math.random() * 1.2, at.z + Math.sin(a) * d);
      this.puff('splash', p, new THREE.Vector3(Math.cos(a) * v, 4 + Math.random() * 7, Math.sin(a) * v), 1.2 + Math.random() * 1.6, 1.1 + Math.random() * 0.8);
    }
  }

  /** Spray thrown up behind the wheels on a wet road. */
  spray(vehicle, wet) {
    const sp = Math.abs(vehicle.speed);
    if (!wet || sp < 9 || Math.random() > Math.min(1, sp / 40)) return;
    for (const i of [2, 3]) {
      const w = vehicle.model.wheels[i];
      if (!w) continue;
      const p = w.getWorldPosition(new THREE.Vector3());
      p.y = 0.35;
      const back = new THREE.Vector3(-Math.sin(vehicle.heading), 0, -Math.cos(vehicle.heading)).multiplyScalar(sp * 0.12);
      this.puff('spray', p, back.add(new THREE.Vector3((Math.random() - 0.5) * 1.5, 0.8 + Math.random(), (Math.random() - 0.5) * 1.5)), 0.6, 0.6);
    }
  }

  /** Smoke from under the bonnet when the car is badly hurt (health below 0.4). */
  smoke(vehicle) {
    const h = vehicle.health ?? 1;
    if (h >= 0.4 || Math.random() > (0.4 - h) * 2.5) return;
    const front = vehicle.model.size.length * 0.32;
    const p = vehicle.model.group.localToWorld(new THREE.Vector3((Math.random() - 0.5) * 0.6, 1.0, front));
    this.puff('smoke', p, new THREE.Vector3((Math.random() - 0.5) * 0.4, 1.4 + Math.random(), (Math.random() - 0.5) * 0.4), 0.8, 1.8);
  }

  /** Skid marks under the rear wheels while sliding. */
  skid(vehicle) {
    if (vehicle.slip < 0.28 || Math.abs(vehicle.speed) < 6) return;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), vehicle.heading);
    for (const i of [2, 3]) {
      const w = vehicle.model.wheels[i];
      const p = w.getWorldPosition(new THREE.Vector3());
      m.compose(new THREE.Vector3(p.x, 0.1, p.z), q, new THREE.Vector3(1, 1, 1));
      this.skids.setMatrixAt(this.skidI, m);
      this.skidI = (this.skidI + 1) % this.maxSkid;
      this.skids.count = Math.min(this.maxSkid, this.skids.count + 1);
    }
    this.skids.instanceMatrix.needsUpdate = true;
  }

  spark(at, count = 24) {
    for (let i = 0; i < count; i++) this.sparks.push({ p: at.clone(), v: new THREE.Vector3((Math.random() - 0.5) * 9, Math.random() * 6, (Math.random() - 0.5) * 9), life: 0.5 + Math.random() * 0.4 });
    if (this.sparks.length > 300) this.sparks.splice(0, this.sparks.length - 300);
  }

  nitro(vehicle, on) {
    const back = vehicle.model.size.length / 2 + 0.25;
    this.flames.forEach((f, i) => {
      f.visible = on;
      if (!on) return;
      const local = new THREE.Vector3(i ? 0.32 : -0.32, 0.38, -back);
      f.position.copy(vehicle.model.group.localToWorld(local));
      const s = 1.0 + Math.random() * 0.9;
      f.scale.set(s * 0.8, s * 0.8, 1);
    });
  }

  /** Rain on/off (wet roads come from the world's time-of-day roughness). */
  setRain(on, camera) {
    if (on && !this.rain) {
      const n = 6000;
      const pos = new Float32Array(n * 6);
      for (let i = 0; i < n; i++) {
        const x = (Math.random() - 0.5) * 120;
        const y = Math.random() * 40;
        const z = (Math.random() - 0.5) * 120;
        pos.set([x, y, z, x, y - 0.7, z], i * 6);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      this.rain = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#9fb4d0', transparent: true, opacity: 0.35 }));
      this.rain.frustumCulled = false;
      this.rain.userData.camera = camera;
      this.scene.add(this.rain);
    } else if (!on && this.rain) {
      this.scene.remove(this.rain);
      this.rain = null;
    }
  }

  update(dt) {
    let k = 0;
    for (const s of this.sparks) {
      s.life -= dt;
      s.v.y -= 18 * dt;
      s.p.addScaledVector(s.v, dt);
      if (s.life > 0 && k < 300) this.sparkPos.set([s.p.x, Math.max(0.05, s.p.y), s.p.z], k++ * 3);
    }
    this.sparks = this.sparks.filter((s) => s.life > 0);
    this.sparkGeo.setDrawRange(0, k);
    this.sparkGeo.attributes.position.needsUpdate = true;
    for (const p of this.puffs) {
      p.life -= dt;
      p.s.position.addScaledVector(p.v, dt);
      p.v.multiplyScalar(1 - dt * 1.5);
      const k = 1 - p.life / p.max;
      const sz = p.s.scale.x + p.grow * dt;
      p.s.scale.set(sz, sz, 1);
      p.s.material.opacity = p.base * (1 - k);
      if (p.life <= 0) {
        p.s.visible = false;
        p.s.material.dispose();
        this.puffPool.push(p.s);
      }
    }
    this.puffs = this.puffs.filter((p) => p.life > 0);
    if (this.rain) {
      const cam = this.rain.userData.camera;
      this.rain.position.set(cam.position.x, cam.position.y - 15 - ((performance.now() / 25) % 20), cam.position.z);
    }
  }
}
