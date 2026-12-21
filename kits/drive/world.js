// The renderer, lighting, sky and post-processing: what makes it look like a real game.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { cityLightsEnvironment } from './textures.js';

/** Speed blur: the picture streaks outwards from the middle at high speed (amount 0–1). */
const SpeedBlurShader = {
  uniforms: { tDiffuse: { value: null }, amount: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float amount; varying vec2 vUv;
    void main() {
      vec2 d = vUv - vec2(0.5, 0.56);
      float k = amount * smoothstep(0.12, 0.75, length(d)) * 0.07;
      vec4 col = vec4(0.0);
      for (int i = 0; i < 8; i++) col += texture2D(tDiffuse, vUv - d * k * float(i) / 7.0);
      gl_FragColor = col / 8.0;
    }`,
};

export const TIMES = {
  night: { sky: ['#02040a', '#0b1426', '#2a2236'], fog: '#0b1020', fogDensity: 0.0038, hemi: ['#6f82b8', '#1c1620', 0.55], sun: ['#9fb4ff', 0.45], elevation: 25, bloom: [0.62, 0.45, 0.78], exposure: 1.1, windows: 0.85, lamps: true },
  dusk: { sky: ['#1b2440', '#7a4a6a', '#f2a65a'], fog: '#6d5566', fogDensity: 0.0026, hemi: ['#ffd6b0', '#2a2030', 0.8], sun: ['#ffb070', 1.8], elevation: 6, bloom: [0.5, 0.45, 0.8], exposure: 1.0, windows: 0.55, lamps: true },
  day: { sky: null, fog: '#b9c8d8', fogDensity: 0.0016, hemi: ['#dfeaff', '#4a4038', 0.7], sun: ['#fff4e0', 2.8], elevation: 48, bloom: [0.05, 0.4, 1.0], exposure: 0.6, env: 0.1, windows: 0.0, lamps: false },
};

function gradientSky(colors) {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 512;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, colors[0]);
  g.addColorStop(0.55, colors[1]);
  g.addColorStop(1, colors[2]);
  x.fillStyle = g;
  x.fillRect(0, 0, 4, 512);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.mapping = THREE.EquirectangularReflectionMapping;
  return t;
}

function stars() {
  const n = 2500;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const u = Math.random() * Math.PI * 2;
    const v = Math.random() * 0.45 + 0.08;
    const r = 1800;
    pos[i * 3] = Math.cos(u) * Math.cos(v) * r;
    pos[i * 3 + 1] = Math.sin(v) * r;
    pos[i * 3 + 2] = Math.sin(u) * Math.cos(v) * r;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const p = new THREE.Points(g, new THREE.PointsMaterial({ color: '#dfe8ff', size: 2.2, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.8 }));
  p.name = 'stars';
  return p;
}

/**
 * Creates the 3D world: renderer (filmic tone mapping, soft shadows), a camera, the sky and its
 * reflections, sun or moon light that follows the player, fog, and bloom + anti-aliasing.
 * quality: 'high' | 'medium' | 'low' (low: no shadows or bloom, for weak laptops and phones).
 */
export function createWorld(canvas, opts = {}) {
  // No quality given: start from the device and step down by itself if the frame rate stays low.
  const auto = !opts.quality;
  let quality = opts.quality ?? (matchMedia('(pointer: coarse)').matches ? 'medium' : 'high');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, quality === 'high' ? 1.75 : 1.25));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = quality !== 'low';
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, 1, 0.2, 2600);
  const hemi = new THREE.HemisphereLight();
  scene.add(hemi);
  const sun = new THREE.DirectionalLight();
  sun.castShadow = quality !== 'low';
  sun.shadow.mapSize.set(quality === 'high' ? 2048 : 1024, quality === 'high' ? 2048 : 1024);
  const S = 70;
  Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S, near: 1, far: 600 });
  sun.shadow.camera.updateProjectionMatrix(); // without this the shadows only covered a few metres
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);

  // A soft light that travels with the player's car, as games do: the car always reads at night.
  const carLight = new THREE.PointLight('#c9d6ff', 22, 16, 1.6);
  scene.add(carLight);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const sky = new Sky();
  sky.scale.setScalar(4000);
  const starField = stars();
  let current = null;

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.8, 0.5, 0.6);
  if (quality !== 'low') composer.addPass(bloom);
  const blur = new ShaderPass(SpeedBlurShader);
  blur.enabled = false;
  if (quality !== 'low') composer.addPass(blur);
  composer.addPass(new OutputPass());
  const smaa = quality === 'high' ? new SMAAPass() : null;
  if (smaa) composer.addPass(smaa);

  /** Steps the picture quality down one level (high → medium → low) to keep the game smooth. */
  function stepDown() {
    if (quality === 'high') {
      quality = 'medium';
      renderer.setPixelRatio(Math.min(devicePixelRatio, 1.25));
      composer.setPixelRatio(renderer.getPixelRatio());
      if (smaa) smaa.enabled = false;
      sun.shadow.mapSize.set(1024, 1024);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    } else if (quality === 'medium') {
      quality = 'low';
      renderer.setPixelRatio(1);
      composer.setPixelRatio(1);
      bloom.enabled = false;
      blur.enabled = false;
      sun.castShadow = false;
    } else return;
    resize();
    for (const fn of qualityListeners) fn(quality);
  }
  const qualityListeners = [];
  let last = 0;
  let avg = 1 / 60;
  let watched = 0;
  let quietUntil = 0;

  /** Changes the time of day: 'night', 'dusk' or 'day'. */
  function setTime(name) {
    const t = TIMES[name] ?? TIMES.night;
    current = { name, ...t };
    renderer.toneMappingExposure = t.exposure;
    hemi.color.set(t.hemi[0]);
    hemi.groundColor.set(t.hemi[1]);
    hemi.intensity = t.hemi[2];
    sun.color.set(t.sun[0]);
    sun.intensity = t.sun[1];
    scene.fog = new THREE.FogExp2(t.fog, t.fogDensity);
    scene.remove(sky, starField);
    const el = (t.elevation * Math.PI) / 180;
    const az = 0.8;
    sun.userData.dir = new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
    let envScene;
    if (t.sky) {
      const bg = gradientSky(t.sky);
      scene.background = bg;
      envScene = new THREE.Scene();
      // Reflections show a city at night (lit windows, street lights), not an empty sky.
      envScene.background = cityLightsEnvironment(t.sky);
      if (name === 'night') scene.add(starField);
    } else {
      const u = sky.material.uniforms;
      u.turbidity.value = 6;
      u.rayleigh.value = 1.6;
      u.mieCoefficient.value = 0.004;
      u.mieDirectionalG.value = 0.85;
      u.sunPosition.value.copy(sun.userData.dir).multiplyScalar(1000);
      scene.background = null;
      scene.add(sky);
      envScene = new THREE.Scene();
      const s2 = new Sky();
      s2.scale.setScalar(1000);
      Object.assign(s2.material.uniforms.sunPosition.value, u.sunPosition.value);
      for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG']) s2.material.uniforms[k].value = u[k].value;
      envScene.add(s2);
    }
    const env = pmrem.fromScene(envScene, 0.02).texture;
    scene.environment = env;
    // The daytime sky is very bright (HDR): at full strength its reflections wash every surface out.
    scene.environmentIntensity = t.env ?? 1.0;
    carLight.intensity = name === 'day' ? 0 : name === 'dusk' ? 12 : 22;
    bloom.strength = t.bloom[0];
    bloom.radius = t.bloom[1];
    bloom.threshold = t.bloom[2];
    for (const fn of listeners) fn(current);
  }
  const listeners = [];

  function resize() {
    const w = canvas.clientWidth || innerWidth;
    const h = canvas.clientHeight || innerHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);
  resize();
  setTime(opts.time ?? 'night');

  return {
    renderer,
    scene,
    camera,
    composer,
    sun,
    get quality() {
      return quality;
    },
    /** Called when automatic quality steps down (the game may draw fewer people, for example). */
    onQuality(fn) {
      qualityListeners.push(fn);
    },
    stepDown,
    /** Streaks the picture outwards at speed (0 = off, 1 = strongest). */
    setSpeedBlur(amount) {
      const a = Math.max(0, Math.min(1, amount));
      blur.uniforms.amount.value += (a - blur.uniforms.amount.value) * 0.15;
      blur.enabled = quality !== 'low' && blur.uniforms.amount.value > 0.02;
    },
    get time() {
      return current;
    },
    setTime,
    /** Called when the time of day changes (the city dims or lights its windows). */
    onTime(fn) {
      listeners.push(fn);
      if (current) fn(current);
    },
    /** Keeps the sun's shadows around the player. */
    follow(pos) {
      sun.position.copy(pos).addScaledVector(sun.userData.dir, 180);
      sun.target.position.copy(pos);
      carLight.position.set(pos.x, pos.y + 4.5, pos.z);
      starField.position.set(pos.x, 0, pos.z);
    },
    resize,
    render() {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      // Automatic quality: a slow average for a few seconds (ignoring hidden tabs and hitches) steps down.
      if (auto && !document.hidden && dt > 0 && dt < 0.25) {
        avg += (dt - avg) * 0.05;
        watched += dt;
        if (watched > 4 && now > quietUntil && avg > 1 / 36) {
          stepDown();
          avg = 1 / 60;
          quietUntil = now + 5000;
        }
      }
      composer.render();
    },
  };
}
