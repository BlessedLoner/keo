// Procedural textures, drawn once on canvases: no image files needed and nothing downloaded.
import * as THREE from 'three';

const cache = new Map();

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

/** A small seeded random, so the same city always looks the same. */
export function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

function tex(c, repeat = true, color = true) {
  const t = new THREE.CanvasTexture(c);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

function noise(ctx, w, h, base, spread, count, size, rand) {
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < count; i++) {
    const v = Math.floor(spread * (rand() - 0.5));
    ctx.fillStyle = `rgba(${128 + v},${128 + v},${128 + v},${0.05 + rand() * 0.08})`;
    ctx.fillRect(rand() * w, rand() * h, size * (0.5 + rand()), size * (0.5 + rand()));
  }
}

/**
 * Asphalt with the road's markings. u runs across the road (0 = left edge), v along it (one tile = 12 m).
 * Two-way roads get a double yellow centre line, lanes are split with dashed white lines, edges are solid.
 */
export function roadTexture(lanes, oneway) {
  const key = `road:${lanes}:${oneway}`;
  if (cache.has(key)) return cache.get(key);
  const W = 512;
  const H = 512;
  const [c, x] = canvas(W, H);
  const r = rng(lanes * 31 + (oneway ? 7 : 3));
  noise(x, W, H, '#2a2b2e', 70, 9000, 3, r);
  // Tyre wear in each lane.
  for (let l = 0; l < lanes; l++) {
    const cx = ((l + 0.5) / lanes) * W;
    const g = x.createLinearGradient(cx - W / lanes / 2, 0, cx + W / lanes / 2, 0);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.3, 'rgba(10,10,12,0.25)');
    g.addColorStop(0.7, 'rgba(10,10,12,0.25)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g;
    x.fillRect(cx - W / lanes / 2, 0, W / lanes, H);
  }
  const line = (u, color, dash, width = 6) => {
    x.fillStyle = color;
    if (!dash) x.fillRect(u - width / 2, 0, width, H);
    else for (let y = 0; y < H; y += H / 2) x.fillRect(u - width / 2, y + 20, width, H / 4);
  };
  line(10, '#d9d9d2', false);
  line(W - 10, '#d9d9d2', false);
  for (let l = 1; l < lanes; l++) {
    const u = (l / lanes) * W;
    const centre = !oneway && l === lanes / 2;
    if (centre) {
      line(u - 6, '#d8b23a', false, 5);
      line(u + 6, '#d8b23a', false, 5);
    } else line(u, '#cfcfc8', true, 5);
  }
  const t = tex(c);
  cache.set(key, t);
  return t;
}

/** Concrete sidewalk with slab joints (tile = 4 m). */
export function sidewalkTexture() {
  if (cache.has('sidewalk')) return cache.get('sidewalk');
  const [c, x] = canvas(256, 256);
  noise(x, 256, 256, '#77756f', 60, 3000, 3, rng(9));
  x.strokeStyle = 'rgba(30,30,30,0.45)';
  x.lineWidth = 3;
  for (let i = 0; i <= 256; i += 128) {
    x.beginPath();
    x.moveTo(i, 0);
    x.lineTo(i, 256);
    x.moveTo(0, i);
    x.lineTo(256, i);
    x.stroke();
  }
  const t = tex(c);
  cache.set('sidewalk', t);
  return t;
}

export function groundTexture(kind = 'ground') {
  if (cache.has(kind)) return cache.get(kind);
  const [c, x] = canvas(256, 256);
  if (kind === 'grass') noise(x, 256, 256, '#24361f', 90, 6000, 2, rng(4));
  else noise(x, 256, 256, '#3a3936', 50, 5000, 3, rng(5));
  const t = tex(c);
  cache.set(kind, t);
  return t;
}

/**
 * Building facades: a colour map and a glow map with lit windows. One tile = 12 m wide × 26.4 m
 * (8 floors of 3.3 m). Styles: glass tower, office bands, brick, concrete, stone.
 */
export const FACADES = ['glass', 'bands', 'brick', 'concrete', 'stone', 'darkglass'];

export function facadeTextures(style, seed = 1) {
  const key = `facade:${style}:${seed}`;
  if (cache.has(key)) return cache.get(key);
  const W = 256;
  const H = 512;
  const [c, x] = canvas(W, H);
  const [e, ex] = canvas(W, H);
  const r = rng(seed * 97 + style.length * 13);
  // Brick, stone, classic, plaster and concrete are drawn light and neutral: each building's own
  // colour (from the map, or the city's look) tints them through vertex colours.
  const wall = { glass: '#4b5a68', bands: '#8c8f93', brick: '#d2d2d2', concrete: '#dedede', stone: '#e4e4e4', classic: '#ededed', plaster: '#f0f0f0', church: '#e2e2e2', darkglass: '#1d2733' }[style] ?? '#888';
  noise(x, W, H, wall, 40, 2500, 3, r);
  if (style === 'church') {
    // Stone blocks, buttresses, and tall pointed windows in two tiers (aisle and clerestory);
    // stained glass glows faintly at night. One tile is 12 m wide and 26.4 m high.
    ex.fillStyle = '#100d0a';
    ex.fillRect(0, 0, W, H);
    for (let y = 0, row = 0; y < H; y += 12, row++) {
      x.fillStyle = 'rgba(0,0,0,0.08)';
      x.fillRect(0, y, W, 1);
      for (let bx = (row % 2) * 18; bx < W; bx += 36) x.fillRect(bx, y, 1, 12);
    }
    for (const bx of [0, W / 2]) {
      const g = x.createLinearGradient(bx - 10, 0, bx + 10, 0);
      g.addColorStop(0, 'rgba(0,0,0,0.25)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.2)');
      g.addColorStop(1, 'rgba(0,0,0,0.25)');
      x.fillStyle = g;
      x.fillRect(bx - 10, 0, 20, H);
    }
    const lancet = (cx, top, bottom, w) => {
      const p = new Path2D();
      p.moveTo(cx - w / 2, bottom);
      p.lineTo(cx - w / 2, top + w * 0.7);
      p.quadraticCurveTo(cx - w / 2, top, cx, top - w * 0.25);
      p.quadraticCurveTo(cx + w / 2, top, cx + w / 2, top + w * 0.7);
      p.lineTo(cx + w / 2, bottom);
      p.closePath();
      return p;
    };
    for (const [top, bottom] of [[H * 0.14, H * 0.42], [H * 0.55, H * 0.86]])
      for (const cx of [W / 4, (W * 3) / 4]) {
        const w = 30;
        x.fillStyle = 'rgba(255,255,255,0.5)';
        x.fill(lancet(cx, top - 6, bottom + 4, w + 12));
        x.fillStyle = '#28313c';
        x.fill(lancet(cx, top, bottom, w));
        x.fillStyle = 'rgba(0,0,0,0.6)';
        x.fillRect(cx - 1, top, 2, bottom - top);
        for (let y = top + 20; y < bottom; y += 22) x.fillRect(cx - w / 2, y, w, 2);
        const glow = ex.createLinearGradient(0, top, 0, bottom);
        glow.addColorStop(0, `rgba(${120 + r() * 80},${60 + r() * 40},${160 + r() * 60},0.32)`);
        glow.addColorStop(0.5, `rgba(${200 + r() * 40},${120 + r() * 50},60,0.3)`);
        glow.addColorStop(1, `rgba(60,${90 + r() * 50},${170 + r() * 50},0.3)`);
        ex.fillStyle = glow;
        ex.fill(lancet(cx, top, bottom, w - 4));
      }
    const out = { map: tex(c), emissive: tex(e) };
    cache.set(key, out);
    return out;
  }
  if (style === 'brick') {
    // Brick courses: mortar lines and staggered joints, each brick a little different.
    for (let y = 0, row = 0; y < H; y += 4, row++) {
      for (let bx = (row % 2) * 5 - 5; bx < W; bx += 10) {
        x.fillStyle = `rgba(0,0,0,${0.04 + r() * 0.14})`;
        x.fillRect(bx, y, 9, 3);
      }
      x.fillStyle = 'rgba(255,255,255,0.22)';
      x.fillRect(0, y + 3, W, 1);
    }
  }
  if (style === 'classic' || style === 'stone') {
    // Dressed stone: faint block joints.
    for (let y = 0, row = 0; y < H; y += 16, row++) {
      x.fillStyle = 'rgba(0,0,0,0.07)';
      x.fillRect(0, y, W, 1);
      for (let bx = (row % 2) * 24; bx < W; bx += 48) x.fillRect(bx, y, 1, 16);
    }
  }
  // A faint glow over the whole wall (the city's light bouncing around), so buildings read at night.
  ex.fillStyle = style === 'brick' ? '#1a0f0b' : style === 'darkglass' ? '#06090d' : style === 'classic' || style === 'plaster' ? '#1a1712' : '#14161a';
  ex.fillRect(0, 0, W, H);
  const cols = style === 'glass' || style === 'darkglass' ? 6 : style === 'bands' ? 1 : style === 'plaster' ? 3 : 4;
  const floors = 8;
  const fh = H / floors;
  const cw = W / cols;
  for (let f = 0; f < floors; f++) {
    if (style === 'bands') {
      // Long ribbon windows between concrete bands.
      x.fillStyle = '#20262e';
      x.fillRect(4, f * fh + fh * 0.32, W - 8, fh * 0.5);
      for (let s = 0; s < 8; s++) {
        if (r() < 0.45) {
          ex.fillStyle = r() < 0.7 ? `rgba(255,${200 + r() * 40},${140 + r() * 60},${0.55 + r() * 0.4})` : `rgba(180,210,255,${0.5 + r() * 0.4})`;
          ex.fillRect(4 + (s * (W - 8)) / 8, f * fh + fh * 0.34, (W - 8) / 8 - 2, fh * 0.46);
        }
      }
      continue;
    }
    for (let k = 0; k < cols; k++) {
      const glassy = style === 'glass' || style === 'darkglass';
      const pad = glassy ? 2 : cw * 0.2;
      const wx = k * cw + pad;
      const tallWin = style === 'classic';
      const wy = f * fh + (glassy ? 2 : tallWin ? fh * 0.16 : fh * 0.22);
      const ww = cw - pad * 2 - (tallWin ? 4 : 0);
      const wh = glassy ? fh - 4 : tallWin ? fh * 0.64 : fh * 0.55;
      if (tallWin) {
        // Carved surrounds, a little cornice over each window, an iron balcony on two floors.
        x.fillStyle = 'rgba(255,255,255,0.6)';
        x.fillRect(wx - 4, wy - 4, ww + 8, wh + 6);
        x.fillStyle = 'rgba(0,0,0,0.16)';
        x.fillRect(wx - 6, wy - 9, ww + 12, 4);
      }
      if (style === 'plaster') {
        // Shutters each side of the window.
        x.fillStyle = 'rgba(40,48,42,0.75)';
        x.fillRect(wx - ww * 0.34, wy, ww * 0.3, wh);
        x.fillRect(wx + ww * 1.04, wy, ww * 0.3, wh);
      }
      if (style === 'brick') {
        // Stone lintel and sill.
        x.fillStyle = 'rgba(255,255,255,0.75)';
        x.fillRect(wx - 3, wy - 5, ww + 6, 5);
        x.fillRect(wx - 2, wy + wh, ww + 4, 3);
      }
      x.fillStyle = glassy ? (style === 'glass' ? '#33475a' : '#121a24') : '#2a333d';
      x.fillRect(wx, wy, ww, wh);
      // Sky reflected in the glass: lighter at the top, a soft diagonal sheen.
      const g = x.createLinearGradient(wx, wy, wx + ww * 0.6, wy + wh);
      g.addColorStop(0, `rgba(205,220,235,${glassy ? 0.12 : 0.34 + r() * 0.12})`);
      g.addColorStop(0.55, `rgba(160,180,200,${glassy ? 0.04 : 0.12})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g;
      x.fillRect(wx, wy, ww, wh);
      // Window frame.
      x.strokeStyle = 'rgba(0,0,0,0.55)';
      x.lineWidth = 2;
      x.strokeRect(wx, wy, ww, wh);
      if (!glassy) {
        x.fillStyle = 'rgba(0,0,0,0.5)';
        x.fillRect(wx + ww / 2 - 1, wy, 2, wh);
      }
      if (tallWin && (f === 1 || f === 5)) {
        x.fillStyle = 'rgba(18,18,20,0.85)';
        x.fillRect(wx - 5, wy + wh - 10, ww + 10, 2);
        for (let bx = wx - 5; bx < wx + ww + 5; bx += 4) x.fillRect(bx, wy + wh - 10, 1, 10);
      }
      if (r() < (glassy ? 0.22 : 0.28)) {
        // A lit room: mostly warm, brighter near the ceiling light, sometimes half-closed blinds.
        const warm = r() < 0.85;
        const a = 0.35 + r() * 0.5;
        const col = warm ? `255,${170 + r() * 50},${90 + r() * 60}` : `${150 + r() * 40},${180 + r() * 30},230`;
        const lg = ex.createLinearGradient(0, wy, 0, wy + wh);
        lg.addColorStop(0, `rgba(${col},${a})`);
        lg.addColorStop(1, `rgba(${col},${a * 0.45})`);
        ex.fillStyle = lg;
        ex.fillRect(wx + 1, wy + 1, ww - 2, wh - 2);
        if (r() < 0.35) {
          ex.fillStyle = 'rgba(0,0,0,0.7)';
          ex.fillRect(wx + 1, wy + 1, ww - 2, (wh - 2) * (0.3 + r() * 0.4));
        }
      }
    }
    if (style === 'brick' || style === 'stone' || style === 'classic') {
      x.fillStyle = 'rgba(0,0,0,0.18)';
      x.fillRect(0, f * fh + fh - 3, W, 3);
    }
    if (style === 'classic' || style === 'plaster') {
      // A band between floors catching the light.
      x.fillStyle = 'rgba(255,255,255,0.35)';
      x.fillRect(0, f * fh + fh - 6, W, 3);
    }
  }
  const out = { map: tex(c), emissive: tex(e) };
  cache.set(key, out);
  return out;
}

/** Roof covering, light and neutral (tinted per building): 'tiles' (clay) or 'slate'. */
export function roofTexture(kind = 'tiles') {
  const key = `roof:${kind}`;
  if (cache.has(key)) return cache.get(key);
  const [c, x] = canvas(256, 256);
  const r = rng(kind.length * 31);
  noise(x, 256, 256, '#e2e2e2', 30, 1500, 3, r);
  const rowH = kind === 'tiles' ? 12 : 10;
  for (let y = 0, row = 0; y < 256; y += rowH, row++) {
    const w = kind === 'tiles' ? 14 : 20;
    for (let bx = (row % 2) * (w / 2) - w; bx < 256; bx += w) {
      x.fillStyle = `rgba(0,0,0,${0.05 + r() * 0.12})`;
      x.fillRect(bx + 1, y + 1, w - 2, rowH - 2);
      if (kind === 'tiles') {
        // The round of each clay tile: light on top, shadow below.
        const g = x.createLinearGradient(bx, 0, bx + w, 0);
        g.addColorStop(0, 'rgba(0,0,0,0.18)');
        g.addColorStop(0.5, 'rgba(255,255,255,0.18)');
        g.addColorStop(1, 'rgba(0,0,0,0.18)');
        x.fillStyle = g;
        x.fillRect(bx, y, w, rowH);
      }
    }
    x.fillStyle = 'rgba(0,0,0,0.3)';
    x.fillRect(0, y + rowH - 1, 256, 1);
  }
  const t = tex(c);
  cache.set(key, t);
  return t;
}

/** A soft round glow (street-light pools on the road, headlight beams, lens flares). */
export function glowTexture(color = '255,200,140') {
  const key = `glow:${color}`;
  if (cache.has(key)) return cache.get(key);
  const [c, x] = canvas(128, 128);
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, `rgba(${color},0.9)`);
  g.addColorStop(0.35, `rgba(${color},0.35)`);
  g.addColorStop(1, `rgba(${color},0)`);
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  const t = tex(c, false);
  cache.set(key, t);
  return t;
}

/** Car body details: a carbon-like dark texture for grilles, diffusers and splitters. */
export function carbonTexture() {
  if (cache.has('carbon')) return cache.get('carbon');
  const [c, x] = canvas(64, 64);
  x.fillStyle = '#111214';
  x.fillRect(0, 0, 64, 64);
  for (let i = 0; i < 64; i += 8)
    for (let j = 0; j < 64; j += 8) {
      x.fillStyle = (i + j) % 16 ? '#1b1c1f' : '#0c0d0e';
      x.fillRect(i, j, 8, 8);
    }
  const t = tex(c);
  cache.set('carbon', t);
  return t;
}

/**
 * A night city seen from street level, as a 360° reflection map: dark sky, a horizon of lit
 * windows, street lights and signs. Glossy paint, glass towers and wet roads reflect it.
 */
export function cityLightsEnvironment(sky = ['#02040a', '#0b1426', '#2a2236'], seed = 3) {
  const W = 1024;
  const H = 512;
  const [c, x] = canvas(W, H);
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, sky[0]);
  g.addColorStop(0.45, sky[1]);
  g.addColorStop(0.5, sky[2]);
  g.addColorStop(0.52, '#07080b');
  g.addColorStop(1, '#030304');
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  const r = rng(seed);
  // Buildings: dark blocks rising above the horizon, full of lit windows.
  for (let i = 0; i < 70; i++) {
    const bw = 12 + r() * 40;
    const bh = 20 + r() * 150;
    const bx = r() * W;
    const by = H * 0.5 - bh;
    x.fillStyle = '#05070b';
    x.fillRect(bx, by, bw, bh);
    for (let wy = by + 3; wy < H * 0.5 - 2; wy += 5)
      for (let wx = bx + 2; wx < bx + bw - 2; wx += 4)
        if (r() < 0.35) {
          x.fillStyle = r() < 0.75 ? `rgba(255,${200 + r() * 40},${130 + r() * 60},0.95)` : 'rgba(170,205,255,0.9)';
          x.fillRect(wx, wy, 2, 2.5);
        }
  }
  // Street lights and signs: bright blurred spots along the horizon.
  for (let i = 0; i < 90; i++) {
    const px = r() * W;
    const py = H * 0.5 - r() * 40;
    const rad = 3 + r() * 9;
    const col = r() < 0.6 ? '255,190,120' : r() < 0.5 ? '120,180,255' : '255,80,120';
    const gr = x.createRadialGradient(px, py, 0, px, py, rad);
    gr.addColorStop(0, `rgba(${col},1)`);
    gr.addColorStop(1, `rgba(${col},0)`);
    x.fillStyle = gr;
    x.fillRect(px - rad, py - rad, rad * 2, rad * 2);
  }
  // A soft glow on the street below (it lights the cars' lower sides in reflections).
  const gl = x.createLinearGradient(0, H * 0.5, 0, H * 0.62);
  gl.addColorStop(0, 'rgba(255,170,100,0.35)');
  gl.addColorStop(1, 'rgba(255,170,100,0)');
  x.fillStyle = gl;
  x.fillRect(0, H * 0.5, W, H * 0.12);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.mapping = THREE.EquirectangularReflectionMapping;
  return t;
}

/**
 * Ground-floor shop fronts: a colour map and a glow map. One tile = four shops, 24 m wide × 4.4 m
 * tall: a lit sign band, big shop windows (bright at night), a door, a dark base.
 */
export function shopTextures(seed = 1) {
  const key = `shops:${seed}`;
  if (cache.has(key)) return cache.get(key);
  const W = 1024;
  const H = 188;
  const [c, x] = canvas(W, H);
  const [e, ex] = canvas(W, H);
  const r = rng(seed * 131 + 7);
  ex.fillStyle = '#000';
  ex.fillRect(0, 0, W, H);
  const SIGNS = ['#ff3b5c', '#ffb400', '#29d3ff', '#7cff6b', '#ff6bd6', '#ffffff', '#ff7a1a'];
  const WALLS = ['#3b3530', '#4a4744', '#2d3034', '#5a4636', '#3e4a52', '#26282b'];
  const unit = W / 4;
  for (let k = 0; k < 4; k++) {
    const x0 = k * unit;
    const lit = r() < 0.8;
    x.fillStyle = WALLS[Math.floor(r() * WALLS.length)];
    x.fillRect(x0, 0, unit, H);
    // Sign band with letters suggested by short blocks.
    const sign = SIGNS[Math.floor(r() * SIGNS.length)];
    x.fillStyle = '#15161a';
    x.fillRect(x0 + 8, 8, unit - 16, 34);
    const letters = 4 + Math.floor(r() * 6);
    const lw = (unit - 60) / letters;
    for (let i = 0; i < letters; i++) {
      x.fillStyle = sign;
      x.fillRect(x0 + 30 + i * lw, 16, lw * 0.7, 18);
      if (lit) {
        ex.fillStyle = sign;
        ex.globalAlpha = 0.95;
        ex.fillRect(x0 + 30 + i * lw, 16, lw * 0.7, 18);
        ex.globalAlpha = 1;
      }
    }
    // Shop window and door.
    const wy = 52;
    const wh = H - wy - 22;
    const door = r() < 0.5 ? x0 + 16 : x0 + unit - 16 - 46;
    x.fillStyle = '#0c1116';
    x.fillRect(x0 + 12, wy, unit - 24, wh);
    const g = x.createLinearGradient(x0, wy, x0 + unit, wy + wh);
    g.addColorStop(0, 'rgba(255,255,255,0.16)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.03)');
    g.addColorStop(1, 'rgba(255,255,255,0.1)');
    x.fillStyle = g;
    x.fillRect(x0 + 12, wy, unit - 24, wh);
    x.strokeStyle = '#1a1a1a';
    x.lineWidth = 4;
    x.strokeRect(x0 + 12, wy, unit - 24, wh);
    x.fillStyle = '#1b1d20';
    x.fillRect(door, wy, 46, wh);
    if (lit) {
      // Warm interior light, brighter at the top, with shelves and people as dark shapes.
      const lg = ex.createLinearGradient(0, wy, 0, wy + wh);
      const col = r() < 0.75 ? `255,${200 + r() * 40},${140 + r() * 60}` : `${190 + r() * 40},${220 + r() * 30},255`;
      lg.addColorStop(0, `rgba(${col},0.95)`);
      lg.addColorStop(1, `rgba(${col},0.55)`);
      ex.fillStyle = lg;
      ex.fillRect(x0 + 14, wy + 2, unit - 28, wh - 4);
      ex.fillStyle = 'rgba(0,0,0,0.55)';
      for (let i = 0; i < 3; i++) ex.fillRect(x0 + 20 + r() * (unit - 60), wy + wh * (0.35 + r() * 0.3), 6 + r() * 30, wh * 0.08);
      for (let i = 0; i < 2; i++) if (r() < 0.6) ex.fillRect(x0 + 30 + r() * (unit - 80), wy + wh * 0.3, 12, wh * 0.7);
      ex.fillStyle = 'rgba(0,0,0,0.8)';
      ex.fillRect(door + 2, wy + 2, 42, wh - 4);
    }
    // Pillars between shops and a dark base.
    x.fillStyle = '#202225';
    x.fillRect(x0, 0, 6, H);
    x.fillRect(x0, H - 22, unit, 22);
  }
  const out = { map: tex(c), emissive: tex(e) };
  cache.set(key, out);
  return out;
}

/** A zebra crossing: white stripes across a road, 3 m deep. u across the road (one tile = 3 m). */
export function crossingTexture() {
  if (cache.has('crossing')) return cache.get('crossing');
  const [c, x] = canvas(128, 64);
  x.clearRect(0, 0, 128, 64);
  x.fillStyle = 'rgba(235,235,228,0.92)';
  x.fillRect(8, 0, 48, 64);
  x.fillRect(72, 0, 48, 64);
  const t = tex(c);
  cache.set('crossing', t);
  return t;
}
