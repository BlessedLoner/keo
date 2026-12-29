/**
 * Building blocks for making sounds in code: noise, tones, filters, struck objects, rooms and
 * echoes. Everything is seeded, so the same sound comes out every time. 48 kHz, mono or stereo.
 */

export const RATE = 48000;
export type Mono = Float32Array;
export type Stereo = [Mono, Mono];
export type Audio = Mono | Stereo;
/** A value that stays, or changes with time (seconds). */
export type Curve = number | ((t: number) => number);

const at = (c: Curve, t: number): number => (typeof c === 'number' ? c : c(t));
export const isStereo = (x: Audio): x is Stereo => Array.isArray(x);
export const size = (seconds: number): number => Math.max(1, Math.round(seconds * RATE));

/** Random numbers -1…1, the same for the same seed. */
export function rng(seed: number): () => number {
  let s = (seed * 2654435761 + 1) >>> 0;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

/** A sound from a formula of time. */
export function make(seconds: number, f: (t: number, i: number) => number): Mono {
  const out = new Float32Array(size(seconds));
  for (let i = 0; i < out.length; i++) out[i] = f(i / RATE, i);
  return out;
}

/** Hiss: white (bright), pink (even) or brown (dark). */
export function noise(seconds: number, seed: number, colour: 'white' | 'pink' | 'brown' = 'white'): Mono {
  const r = rng(seed);
  if (colour === 'white') return make(seconds, () => r());
  if (colour === 'brown') {
    let v = 0;
    return make(seconds, () => (v = v * 0.996 + r() * 0.09));
  }
  let a = 0;
  let b = 0;
  let c = 0;
  return make(seconds, () => {
    const w = r();
    a = 0.99765 * a + w * 0.099046;
    b = 0.963 * b + w * 0.2965164;
    c = 0.57 * c + w * 1.0526913;
    return (a + b + c + w * 0.1848) * 0.28;
  });
}

type Shape = 'sin' | 'tri' | 'saw' | 'square';

/** A tone whose pitch may move. Saw and square are smoothed at their edges (no harsh aliasing). */
export function tone(seconds: number, freq: Curve, shape: Shape = 'sin', phase = 0): Mono {
  let p = phase % 1;
  const blep = (x: number, d: number): number => {
    if (x < d) {
      const v = x / d;
      return v + v - v * v - 1;
    }
    if (x > 1 - d) {
      const v = (x - 1) / d;
      return v * v + v + v + 1;
    }
    return 0;
  };
  return make(seconds, (t) => {
    const d = Math.min(0.45, Math.max(0, at(freq, t)) / RATE);
    p += d;
    if (p >= 1) p -= 1;
    if (shape === 'sin') return Math.sin(2 * Math.PI * p);
    if (shape === 'tri') return 1 - 4 * Math.abs(p - 0.5);
    const dt = Math.max(d, 1e-6);
    if (shape === 'saw') return 2 * p - 1 - blep(p, dt);
    return (p < 0.5 ? 1 : -1) + blep(p, dt) - blep((p + 0.5) % 1, dt);
  });
}

/** A filter that may move: lets lows, highs or one band through. Higher q rings more. */
export function filter(x: Mono, mode: 'low' | 'high' | 'band', cutoff: Curve, q: Curve = 0.7): Mono {
  const y = new Float32Array(x.length);
  let a = 0;
  let b = 0;
  let g = 0;
  let k = 1;
  let h = 1;
  for (let i = 0; i < x.length; i++) {
    if (i % 16 === 0) {
      const t = i / RATE;
      g = Math.tan((Math.PI * Math.min(RATE * 0.45, Math.max(10, at(cutoff, t)))) / RATE);
      k = 1 / Math.max(0.3, at(q, t));
      h = 1 / (1 + g * (g + k));
    }
    const v3 = x[i]! - b;
    const v1 = h * (a + g * v3);
    const v2 = b + g * v1;
    a = 2 * v1 - a;
    b = 2 * v2 - b;
    y[i] = mode === 'low' ? v2 : mode === 'band' ? v1 * k : x[i]! - k * v1 - v2;
  }
  return y;
}

/** Louder and quieter over time. */
export function shape(x: Mono, gain: Curve): Mono {
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) y[i] = x[i]! * at(gain, i / RATE);
  return y;
}

/** A quick start, then dying away (`decay`: seconds to fall to about a third). */
export const hit =
  (attack: number, decay: number) =>
  (t: number): number =>
    t < attack ? t / attack : Math.exp(-(t - attack) / decay);

/** Swells to its peak (0–1 of the length), then falls. */
export const swell =
  (seconds: number, peak = 0.5, up = 1.6, down = 2) =>
  (t: number): number => {
    const p = Math.min(1, Math.max(0, t / seconds));
    return p < peak ? Math.pow(p / peak, up) : Math.pow((1 - p) / (1 - peak), down);
  };

/** From one value to another along the length (`bend` above 1: most of the change comes late). */
export const slide =
  (from: number, to: number, seconds: number, bend = 1) =>
  (t: number): number =>
    from * Math.pow(to / from, Math.pow(Math.min(1, Math.max(0, t / seconds)), bend));

/** Sounds together, each from its own moment and at its own level. */
export function mix(...parts: Array<[Mono, number?, number?]>): Mono {
  const n = Math.max(1, ...parts.map(([x, start = 0]) => size(start) - 1 + x.length));
  const out = new Float32Array(n);
  for (const [x, start = 0, gain = 1] of parts) {
    const o = start > 0 ? size(start) - 1 : 0;
    for (let i = 0; i < x.length && o + i < n; i++) out[o + i]! += x[i]! * gain;
  }
  return out;
}

/** The same for stereo sounds (a mono one sits in the middle, or at its own place -1…1). */
export function mixWide(...parts: Array<[Audio, number?, number?, number?]>): Stereo {
  const left: Array<[Mono, number?, number?]> = [];
  const right: Array<[Mono, number?, number?]> = [];
  for (const [x, start = 0, gain = 1, place = 0] of parts) {
    const a = ((place + 1) * Math.PI) / 4;
    const [l, r] = isStereo(x) ? x : [x, x];
    left.push([l, start, gain * Math.cos(a) * Math.SQRT2]);
    right.push([r, start, gain * Math.sin(a) * Math.SQRT2]);
  }
  return [mix(...left), mix(...right)];
}

/** Moves a sound between the left (-1) and right (1) ear. */
export function pan(x: Mono, place: Curve): Stereo {
  const l = new Float32Array(x.length);
  const r = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const a = ((Math.min(1, Math.max(-1, at(place, i / RATE))) + 1) * Math.PI) / 4;
    l[i] = x[i]! * Math.cos(a) * Math.SQRT2;
    r[i] = x[i]! * Math.sin(a) * Math.SQRT2;
  }
  return [l, r];
}

/** Two different takes of the same sound, one for each ear: wide. */
export const wide = (take: (seed: number) => Mono, seed: number): Stereo => [take(seed), take(seed + 101)];

/** Warm to rough distortion. */
export function drive(x: Mono, amount: number): Mono {
  const y = new Float32Array(x.length);
  const n = Math.tanh(amount);
  for (let i = 0; i < x.length; i++) y[i] = Math.tanh(x[i]! * amount) / n;
  return y;
}

export const reverse = (x: Mono): Mono => Float32Array.from(x).reverse();

/** Cheap-digital sound: fewer steps of loudness, and each value held. */
export function crush(x: Mono, bits: number, hold: number): Mono {
  const y = new Float32Array(x.length);
  const n = 2 ** (bits - 1);
  for (let i = 0; i < x.length; i++) y[i] = Math.round(x[i - (i % hold)]! * n) / n;
  return y;
}

/** Played faster or slower, the pitch moving with it (`speed` may change: a tape stopping). */
export function play(x: Mono, speed: Curve, seconds: number): Mono {
  let p = 0;
  return make(seconds, (t) => {
    const i = Math.floor(p);
    const f = p - i;
    const v = i + 1 < x.length ? x[i]! * (1 - f) + x[i + 1]! * f : 0;
    p += Math.max(0, at(speed, t));
    return v;
  });
}

/** Something struck: each of its ringing pitches [Hz, decay seconds, level]. */
export function struck(seconds: number, modes: Array<[number, number, number]>, attack = 0.001): Mono {
  const out = new Float32Array(size(seconds));
  modes.forEach(([f, d, g], m) => {
    if (f > RATE * 0.45) return;
    const w = (2 * Math.PI * f) / RATE;
    const fall = Math.exp(-1 / (d * RATE));
    const rise = attack * RATE;
    // Each next moment of a dying sine follows from the two before it: far quicker than a sine each time.
    const k = 2 * fall * Math.cos(w);
    const kk = fall * fall;
    let a = g * Math.sin(m * 1.3 - w) / fall;
    let b = g * Math.sin(m * 1.3);
    const n = Math.min(out.length, Math.ceil(d * RATE * 14));
    for (let i = 0; i < n; i++) {
      out[i]! += i < rise ? b * (i / rise) : b;
      const next = k * b - kk * a;
      a = b;
      b = next;
    }
  });
  return out;
}

const COMBS = [1557, 1617, 1491, 1422, 1277, 1356, 1188, 1116];
const PASSES = [556, 441, 341, 225];

/** A room around the sound (`seconds`: how long it rings; `wet`: how much of it; `dark`: 0–1). */
export function room(x: Audio, seconds: number, wet = 0.3, dark = 0.4): Stereo {
  const [l, r] = isStereo(x) ? x : [x, x];
  const n = Math.max(l.length, r.length) + size(seconds);
  const feed = new Float32Array(n);
  for (let i = 0; i < n; i++) feed[i] = ((l[i] ?? 0) + (r[i] ?? 0)) * 0.5;
  const side = (dry: Mono, spread: number): Mono => {
    let y = new Float32Array(n);
    for (const c of COMBS) {
      const len = Math.round(((c + spread) * RATE) / 44100);
      const keep = Math.pow(10, (-3 * len) / RATE / seconds);
      const buf = new Float32Array(len);
      let low = 0;
      for (let i = 0, p = 0; i < n; i++) {
        const o = buf[p]!;
        low = o * (1 - dark) + low * dark;
        buf[p] = feed[i]! + low * keep;
        y[i]! += o * 0.125;
        if (++p === len) p = 0;
      }
    }
    for (const c of PASSES) {
      const len = Math.round(((c + spread) * RATE) / 44100);
      const buf = new Float32Array(len);
      const z = new Float32Array(n);
      for (let i = 0, p = 0; i < n; i++) {
        const o = buf[p]!;
        buf[p] = y[i]! + o * 0.5;
        z[i] = o - y[i]! * 0.5;
        if (++p === len) p = 0;
      }
      y = z;
    }
    for (let i = 0; i < n; i++) y[i] = y[i]! * wet * 3 + (dry[i] ?? 0) * (1 - wet * 0.5);
    return y;
  };
  return [side(l, 0), side(r, 23)];
}

/** Adds the overtones of a very low sound, so small speakers (phones) can play it as well. */
export function carry(x: Audio, amount: number): Audio {
  const one = (c: Mono): Mono => {
    let m = 0;
    for (const v of c) m = Math.max(m, Math.abs(v));
    if (!m) return c;
    const even = drive(c.map((v) => v / m + 0.25), 6);
    return mix([c], [filter(filter(even, 'high', 170, 0.7), 'low', 1100, 0.7), 0, amount * m]);
  };
  return isStereo(x) ? [one(x[0]), one(x[1])] : one(x);
}

/** The loudest 0.4 s of what small speakers play (about how loud it seems), 0–1. */
function loudest(x: Mono): number {
  const h = filter(x, 'high', 200, 0.7);
  const w = Math.min(h.length, size(0.4));
  let sum = 0;
  let top = 0;
  for (let i = 0; i < h.length; i++) {
    sum += h[i]! ** 2 - (i >= w ? h[i - w]! ** 2 : 0);
    if (i >= w - 1) top = Math.max(top, sum);
  }
  return Math.sqrt(top / w);
}

/**
 * Ready to use: exactly as long as asked, no rumble below hearing, no clicks at either end, and its
 * loudest moment at `peak` (steady tones lower: they seem louder than a hit of the same height). Very spiky sounds are rounded a little so they are not lost in a mix.
 */
export function finish(x: Audio, seconds: number, peak = 0.7, soft = 0): Stereo | Mono {
  const n = size(seconds);
  const one = (c: Mono): Mono => {
    const y = new Float32Array(n);
    y.set(c.subarray(0, n));
    return filter(y, 'high', 22, 0.7);
  };
  let sides = isStereo(x) ? [one(x[0]), one(x[1])] : [one(x)];
  const top = (): number => {
    let m = 0;
    for (const s of sides) for (const v of s) m = Math.max(m, Math.abs(v));
    return m || 1;
  };
  if (soft > 0) {
    const m = top();
    sides = sides.map((s) => drive(s.map((v) => v / m), 1 + soft));
  }
  const end = Math.min(size(0.06), Math.floor(n * 0.15));
  for (const s of sides) {
    for (let i = 0; i < Math.min(24, n); i++) s[i]! *= i / 24;
    for (let i = 0; i < end; i++) s[n - 1 - i]! *= i / end;
  }
  let g = peak / top();
  const seems = loudest(sides[0]!) * g;
  if (seems > 0.2) g *= 0.2 / seems;
  for (const s of sides) for (let i = 0; i < n; i++) s[i]! *= g;
  return isStereo(x) ? [sides[0]!, sides[1]!] : sides[0]!;
}

/** 16-bit WAV file bytes, mono or stereo. */
export function wavBytes(x: Audio): Buffer {
  const sides = isStereo(x) ? x : [x];
  const n = sides[0]!.length;
  const ch = sides.length;
  const out = Buffer.alloc(44 + n * ch * 2);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + n * ch * 2, 4);
  out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(ch, 22);
  out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * ch * 2, 28);
  out.writeUInt16LE(ch * 2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(n * ch * 2, 40);
  for (let i = 0, o = 44; i < n; i++) for (const s of sides) o = out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s[i]! * 32767))), o);
  return out;
}
