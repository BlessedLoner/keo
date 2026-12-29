import type { EffectKind } from '../../shared/studioSounds';
import { carry, crush, drive, filter, finish, hit, make, mix, mixWide, noise, pan, play, reverse, rng, room, shape, slide, struck, swell, tone, wide, type Audio, type Curve, type Mono, type Stereo } from './synth';

/**
 * Keo's catalogue of sound effects, every one made in code on this PC: nothing to download and
 * nothing to license. Each is its own recipe (not one sound at other pitches), always the same.
 */

export interface EffectDef {
  /** `sfx_` + this is its id in the library: never change one, projects and favourites point at it. */
  id: string;
  label: string;
  kind: EffectKind;
  seconds: number;
  /** Other words people search with. */
  tags: string;
  /** How loud its loudest moment is (0.7: like the rest; less for backgrounds). */
  peak?: number;
  /** Rounds off very spiky sounds (0: not at all). */
  soft?: number;
  /** Very low sounds: how much higher grit is added, so a phone's small speaker plays them too. */
  carry?: number;
  make: () => Audio;
}

const PI2 = Math.PI * 2;
const sine = (f: number, t: number): number => Math.sin(PI2 * f * t);
const midi = (n: number): number => 440 * 2 ** ((n - 69) / 12);

// ------------------------------------------------------------------ shared makings

/** Moving air: a band of hiss sweeping up to its peak and back. */
function air(T: number, seed: number, o: { from: number; to: number; back?: number; peak?: number; q?: number; up?: number; down?: number; colour?: 'white' | 'pink' | 'brown' }): Mono {
  const peak = o.peak ?? 0.45;
  const back = o.back ?? o.from;
  const c: Curve = (t) => {
    const p = t / T;
    return p < peak ? o.from * (o.to / o.from) ** (p / peak) : o.to * (back / o.to) ** ((p - peak) / (1 - peak));
  };
  return shape(filter(noise(T, seed, o.colour ?? 'pink'), 'band', c, o.q ?? 1.1), swell(T, peak, o.up ?? 1.8, o.down ?? 2.2));
}

/** A low body falling in pitch: kicks, booms, punches. */
const thump = (T: number, from: number, to: number, drop: number, decay: number): Mono => shape(tone(T, (t) => to + (from - to) * Math.exp(-t / drop)), hit(0.002, decay));

/** A short burst of filtered hiss: the attack of a hit, a key, a step. */
const burst = (T: number, seed: number, cutoff: number, decay: number, mode: 'low' | 'high' | 'band' = 'band', q = 0.9): Mono => shape(filter(noise(T, seed), mode, cutoff, q), hit(0.0008, decay));

/** Struck metal or glass: many ringing pitches that do not belong together. */
function clang(T: number, seed: number, base: number, o: { n?: number; spread?: number; decay?: number; bright?: number } = {}): Mono {
  const r = rng(seed);
  const n = o.n ?? 14;
  return struck(
    T,
    Array.from({ length: n }, (_, i): [number, number, number] => {
      const f = base * (1 + i * (o.spread ?? 0.72) + r() * 0.28);
      return [f, ((o.decay ?? 0.5) / (1 + i * 0.22)) * (0.75 + 0.25 * r()), (o.bright ?? 0.86) ** i * (0.75 + 0.25 * r())];
    }),
  );
}

/** A bell with its proper partials. */
const bell = (T: number, f: number, decay: number, warm = 1): Mono =>
  struck(T, [
    [f * 0.5, decay * 1.1, 0.25 * warm],
    [f, decay, 0.6],
    [f * 1.183, decay * 0.7, 0.2],
    [f * 1.506, decay * 0.55, 0.16],
    [f * 2, decay * 0.5, 0.32],
    [f * 2.514, decay * 0.32, 0.12],
    [f * 3.011, decay * 0.22, 0.12],
    [f * 4.166, decay * 0.14, 0.07],
  ]);

/** A wooden bar (marimba, xylophone). */
const bar = (T: number, f: number, decay: number, hard = 0.25): Mono =>
  mix(
    [struck(T, [[f, decay, 0.7], [f * 3.93, decay * 0.28, hard], [f * 9.2, decay * 0.1, hard * 0.4]])],
    [burst(0.02, Math.round(f), 2500, 0.004), 0, 0.12],
  );

/** A clean glassy note. */
const chime = (T: number, f: number, decay: number): Mono => struck(T, [[f, decay, 0.6], [f * 2.76, decay * 0.45, 0.22], [f * 5.4, decay * 0.2, 0.1], [f * 1.003, decay * 0.9, 0.3]]);

/** A plucked string (Karplus-Strong). */
function pluck(T: number, f: number, seed: number, bright = 0.5, hold = 0.996): Mono {
  const len = Math.max(2, Math.round(48000 / f));
  const r = rng(seed);
  const buf = Float32Array.from({ length: len }, () => r());
  let p = 0;
  let last = 0;
  return make(T, () => {
    const v = buf[p]!;
    last = v * bright + last * (1 - bright);
    buf[p] = (last * 0.5 + buf[(p + 1) % len]! * 0.5) * hold;
    p = (p + 1) % len;
    return v;
  });
}

/** Many small sounds thrown over a stretch of time (drops, crackles, claps, sparkles). */
function scatter(T: number, seed: number, count: number, one: (i: number, r: () => number) => [Mono, number], when: (p: number) => number = (p) => p): Stereo {
  const r = rng(seed);
  const parts: Array<[Audio, number, number, number]> = [];
  for (let i = 0; i < count; i++) {
    const start = when((r() + 1) / 2) * T;
    const place = r() * 0.85;
    const [x, g] = one(i, r);
    parts.push([x, start, g, place]);
  }
  // Each rings out in full (the effect's own length ends it, softly).
  return mixWide(...parts);
}

/** Notes one after another. */
const tune = (notes: number[], gap: number, note: (f: number, i: number) => Mono, fall = 1): Mono => mix(...notes.map((n, i): [Mono, number, number] => [note(midi(n), i), i * gap, fall ** i]));

/** Several slightly detuned saws: a wide synth note. */
const saws = (T: number, f: Curve, seed: number, detune = 0.006): Mono => {
  const r = rng(seed);
  return mix(...Array.from({ length: 5 }, (_, i): [Mono, number, number] => [tone(T, typeof f === 'number' ? f * (1 + (i - 2) * detune) : (t) => f(t) * (1 + (i - 2) * detune), 'saw', (r() + 1) / 2), 0, 0.22]));
};

/** Old game console tones. */
const chip = (T: number, f: Curve, vol: Curve, duty: 'square' | 'tri' = 'square'): Mono => filter(shape(tone(T, f, duty), vol), 'low', 9000);

const key = (seed: number, body: number, click: number, decay: number): Mono => mix([burst(0.06, seed, click, 0.006, 'band', 1.6)], [struck(0.09, [[body, decay, 0.55], [body * 2.31, decay * 0.6, 0.25]])], [burst(0.05, seed + 7, click * 0.7, 0.005, 'band', 1.4), 0.055, 0.35]);

/** Keys pressed at a human, uneven pace. */
function keys(T: number, seed: number, perSecond: number, one: (i: number) => Mono): Stereo {
  const r = rng(seed);
  const parts: Array<[Audio, number, number, number]> = [];
  for (let t = 0.02, i = 0; t < T - 0.12; i++) {
    parts.push([one(i), t, 0.7 + r() * 0.3, r() * 0.35]);
    t += (1 / perSecond) * (1 + r() * 0.45) + (r() > 0.82 ? 0.12 : 0);
  }
  return mixWide(...parts);
}

const clap = (seed: number, bright = 1500): Mono => {
  const r = rng(seed);
  const f = bright * (1 + r() * 0.35);
  return mix([burst(0.09, seed, f, 0.012, 'band', 1.3)], [burst(0.05, seed + 3, f * 1.9, 0.004, 'band', 0.8), 0.0015, 0.5]);
};

const crackle = (T: number, seed: number, count: number, lo = 1200, hi = 6000): Stereo =>
  scatter(T, seed, count, (i, r) => [burst(0.02 + 0.02 * Math.abs(r()), seed + i * 13, lo + (hi - lo) * Math.abs(r()), 0.0015 + 0.004 * Math.abs(r()), 'band', 2.2), 0.15 + 0.85 * r() ** 4]);

/** Rain or rushing water: soft hiss with countless small drops in it. */
const rain = (T: number, seed: number, drops: number, body: number, tint: number): Stereo =>
  mixWide([wide((s) => filter(filter(noise(T, s, 'pink'), 'high', 500), 'low', tint), seed), 0, body], [scatter(T, seed + 5, drops, (i, r) => [burst(0.012, seed + i, 2500 + 4500 * Math.abs(r()), 0.0016, 'band', 2.5), 0.1 + 0.5 * r() ** 2])]);

const bubble = (f: number, rise: number, T = 0.09): Mono => shape(tone(T, (t) => f * (1 + rise * t)), hit(0.003, T * 0.32));

/** Cymbal-like metal hiss. */
const cymbal = (T: number, seed: number, decay: number): Mono => mix([shape(filter(noise(T, seed), 'high', 5200, 0.8), hit(0.002, decay))], [shape(filter(clang(T, seed + 1, 3100, { n: 18, spread: 0.19, decay: decay * 1.2, bright: 0.98 }), 'high', 3000), hit(0.001, decay)), 0, 0.18]);

const snare = (seed: number, decay = 0.09): Mono => mix([burst(0.25, seed, 1800, decay, 'high', 0.7), 0, 0.6], [thump(0.2, 260, 175, 0.02, 0.05), 0, 0.7]);
const kick = (deep = 46): Mono => mix([thump(0.45, 190, deep, 0.022, 0.13)], [burst(0.02, 5, 3000, 0.003), 0, 0.25]);
const tom = (f: number, seed: number): Mono => mix([thump(0.6, f * 1.6, f, 0.03, 0.16)], [burst(0.05, seed, 900, 0.012, 'low'), 0, 0.4]);

/** A blow landing: dull body, slap of the surface, low weight. */
const blow = (seed: number, weight: number, slap: number): Mono => drive(mix([thump(0.35, weight * 2.6, weight, 0.018, 0.075), 0, 1], [burst(0.09, seed, slap, 0.016, 'band', 0.8), 0.001, 0.9], [burst(0.12, seed + 1, 420, 0.03, 'low'), 0, 0.8]), 1.8);

/** A brass-like stab or groan. */
const brass = (T: number, notes: number[], seed: number, open: Curve, vol: Curve): Mono =>
  shape(filter(drive(mix(...notes.map((n, i): [Mono, number, number] => [saws(T, midi(n), seed + i, 0.004), 0, 1 / notes.length])), 2.4), 'low', open, 0.8), vol);

const explosion = (T: number, seed: number, dark: number, decay: number): Stereo =>
  mixWide(
    [drive(thump(T, 130, 30, 0.09, decay * 0.7), 1.6), 0, 0.9],
    [wide((s) => shape(drive(filter(noise(T, s, 'brown'), 'low', (t) => dark * Math.exp(-t / (decay * 0.7)) + 140), 2.2), hit(0.004, decay)), seed), 0, 1],
    [wide((s) => burst(0.25, s, 2600, 0.03), seed + 3), 0, 0.5],
    [crackle(T, seed + 9, 26, 500, 2400), 0.12, 0.25],
  );

// ------------------------------------------------------------------ the catalogue

const d = (id: string, label: string, kind: EffectKind, seconds: number, tags: string, make: () => Audio, o: { peak?: number; soft?: number; carry?: number } = {}): EffectDef => ({ id, label, kind, seconds, tags, make, ...o });

export const CATALOGUE: EffectDef[] = [
  // ------------------------------ whooshes
  d('whooshSoft', 'Soft whoosh', 'whoosh', 0.7, 'gentle air transition calm', () => wide((s) => air(0.7, s, { from: 260, to: 1500, peak: 0.5, up: 1.4, down: 1.8, q: 0.8 }), 11)),
  d('whooshFast', 'Fast whoosh', 'whoosh', 0.32, 'quick cut transition', () => pan(air(0.32, 12, { from: 500, to: 5200, peak: 0.4, q: 1.2 }), (t) => -0.6 + 3.75 * t)),
  d('whooshDeep', 'Deep whoosh', 'whoosh', 0.9, 'low heavy bass transition', () => wide((s) => mix([air(0.9, s, { from: 70, to: 420, peak: 0.45, q: 0.9, colour: 'brown' })], [shape(tone(0.9, slide(95, 48, 0.9)), swell(0.9, 0.45)), 0, 0.35]), 13), { carry: 0.3 }),
  d('whooshLong', 'Long whoosh', 'whoosh', 1.8, 'slow sweep intro', () => wide((s) => air(1.8, s, { from: 180, to: 3200, peak: 0.6, up: 2.2, down: 2 }), 14)),
  d('whooshAiry', 'Airy whoosh', 'whoosh', 0.8, 'breath light high', () => wide((s) => filter(air(0.8, s, { from: 2200, to: 8500, peak: 0.45, q: 0.6, colour: 'white' }), 'high', 1500), 15)),
  d('whooshDouble', 'Double whoosh', 'whoosh', 0.75, 'two passes back and forth', () => mixWide([pan(air(0.36, 16, { from: 400, to: 3600, peak: 0.45 }), (t) => -0.8 + 4 * t)], [pan(air(0.4, 17, { from: 500, to: 4600, peak: 0.45 }), (t) => 0.8 - 4 * t), 0.33, 1.05])),
  d('whooshLeftRight', 'Whoosh left to right', 'whoosh', 0.6, 'pan pass by stereo', () => pan(air(0.6, 18, { from: 350, to: 3000, peak: 0.5, up: 1.5, down: 1.5 }), (t) => -1 + (2 * t) / 0.6)),
  d('whooshRightLeft', 'Whoosh right to left', 'whoosh', 0.6, 'pan pass by stereo', () => pan(air(0.6, 19, { from: 420, to: 2500, peak: 0.5, up: 1.5, down: 1.5, q: 1.5 }), (t) => 1 - (2 * t) / 0.6)),
  d('whooshSpin', 'Spinning whoosh', 'whoosh', 1.1, 'rotate spin around helicopter', () => pan(shape(air(1.1, 20, { from: 300, to: 2600, peak: 0.55, up: 1.3, down: 1.6 }), (t) => 0.35 + 0.65 * Math.abs(Math.sin(PI2 * (2.2 + 2 * t) * t))), (t) => Math.sin(PI2 * (2.2 + 2 * t) * t))),
  d('whooshMetal', 'Metal whoosh', 'whoosh', 0.8, 'blade steel ringing', () => {
    const a = air(0.8, 21, { from: 600, to: 4200, peak: 0.35 });
    return room(mix([a, 0, 0.6], [filter(a, 'band', 2140, 45), 0, 0.9], [filter(a, 'band', 3370, 60), 0, 0.8], [filter(a, 'band', 5030, 60), 0, 0.6]), 0.6, 0.25, 0.2);
  }),
  d('whooshFire', 'Fire whoosh', 'whoosh', 1.1, 'flame burn ignite torch', () => mixWide([wide((s) => shape(drive(air(1.1, s, { from: 120, to: 900, peak: 0.25, up: 1, down: 1.7, q: 0.6, colour: 'brown' }), 2.4), (t) => 0.75 + 0.25 * Math.sin(PI2 * 17 * t + 2 * Math.sin(PI2 * 5.3 * t))), 22)], [crackle(1, 23, 55, 1200, 5000), 0.1, 0.35])),
  d('whooshCinematic', 'Cinematic whoosh', 'whoosh', 2, 'movie trailer title big', () => room(mixWide([wide((s) => air(0.95, s, { from: 120, to: 2800, peak: 0.85, up: 2.6, down: 1.2 }), 24)], [thump(0.9, 110, 34, 0.08, 0.3), 0.78, 0.9]), 1.4, 0.4, 0.5), { carry: 0.6 }),
  d('whooshReverse', 'Whoosh that stops', 'whoosh', 0.7, 'reverse suck in sudden stop', () => wide((s) => shape(filter(noise(0.7, s, 'pink'), 'band', slide(300, 6500, 0.7, 1.6), 1), (t) => (t / 0.7) ** 2.6), 25)),
  d('whooshMagic', 'Magic whoosh', 'whoosh', 1.3, 'fairy sparkle fantasy', () => mixWide([wide((s) => air(0.8, s, { from: 700, to: 5200, peak: 0.5, q: 0.9 }), 26), 0, 0.8], [scatter(1.1, 27, 22, (_, r) => [chime(0.5, 2200 + 2600 * Math.abs(r()), 0.12), 0.16]), 0.15, 1])),
  d('whooshJet', 'Jet pass', 'whoosh', 1.6, 'flanger plane fly by engine', () => {
    const n = noise(1.6, 28, 'pink');
    return pan(shape(filter(make(1.6, (t, i) => n[i]! + (n[Math.max(0, i - Math.round(30 + 190 * (0.5 + 0.5 * Math.cos(Math.PI * (t / 0.8)))))] ?? 0) * 0.9), 'low', (t) => 900 + 6000 * swell(1.6, 0.5)(t)), swell(1.6, 0.5, 2, 2)), (t) => -0.9 + (1.8 * t) / 1.6);
  }),
  d('whooshElectric', 'Electric whoosh', 'whoosh', 0.7, 'synth energy sci-fi tron', () => pan(shape(filter(mix([saws(0.7, (t) => 150 - 60 * (t / 0.7), 29, 0.012)], [air(0.7, 30, { from: 900, to: 4200 }), 0, 0.5]), 'low', (t) => 300 + 4500 * swell(0.7, 0.45, 1.4, 1.6)(t), 1.6), swell(0.7, 0.45, 1.5, 1.7)), (t) => -0.7 + 2 * t)),
  d('whooshHeavy', 'Heavy object whoosh', 'whoosh', 0.6, 'swing hammer club throw', () => wide((s) => drive(mix([air(0.6, s, { from: 110, to: 800, peak: 0.55, q: 1.4 })], [air(0.6, s + 5, { from: 60, to: 190, peak: 0.55, q: 2 }), 0, 0.9]), 1.8), 31)),
  d('whooshTight', 'Tight zip whoosh', 'whoosh', 0.22, 'short snap quick text', () => wide((s) => air(0.22, s, { from: 900, to: 7000, peak: 0.7, up: 2.4, down: 1.2, q: 1.4 }), 32)),

  // ------------------------------ swipes
  d('swipeSoft', 'Soft swipe', 'swipe', 0.3, 'gentle slide', () => wide((s) => air(0.3, s, { from: 900, to: 2600, peak: 0.4, q: 0.7 }), 40)),
  d('swipeUp', 'Swipe up', 'swipe', 0.28, 'slide in rise', () => wide((s) => shape(filter(noise(0.28, s), 'band', slide(700, 7500, 0.28), 1.6), swell(0.28, 0.6, 1.4, 1.4)), 41)),
  d('swipeDown', 'Swipe down', 'swipe', 0.28, 'slide out drop', () => wide((s) => shape(filter(noise(0.28, s), 'band', slide(6500, 600, 0.28), 1.6), swell(0.28, 0.3, 1.2, 1.6)), 42)),
  d('swipeCard', 'Card slide', 'swipe', 0.2, 'paper deal cards', () => mix([shape(filter(noise(0.2, 43), 'band', slide(3200, 5200, 0.2), 1), (t) => swell(0.2, 0.35, 1, 1.5)(t) * (0.7 + 0.3 * Math.sin(PI2 * 190 * t)))], [burst(0.05, 44, 1900, 0.005), 0.14, 0.7])),
  d('swipePage', 'Page turn', 'swipe', 0.7, 'book paper flip', () => {
    const r = rng(45);
    let v = 0;
    const rough = make(0.7, (_, i) => (i % 220 === 0 ? (v = Math.abs(r())) : v));
    return pan(mix([shape(filter(noise(0.7, 46), 'band', (t) => 2200 + 2600 * Math.sin((Math.PI * t) / 0.7), 0.8), (t) => swell(0.7, 0.55, 1.1, 1.8)(t) * (0.35 + 0.65 * rough[Math.min(rough.length - 1, Math.floor(t * 48000))]!))], [burst(0.08, 47, 1300, 0.014), 0.5, 0.5]), (t) => 0.6 - 1.6 * t);
  }),
  d('swipeCloth', 'Cloth swish', 'swipe', 0.45, 'fabric clothes jacket cape', () => wide((s) => shape(filter(noise(0.45, s, 'pink'), 'band', (t) => 900 + 1400 * swell(0.45, 0.4)(t), 0.6), (t) => swell(0.45, 0.35, 1.2, 1.6)(t) * (0.65 + 0.35 * Math.sin(PI2 * 31 * t + 3 * Math.sin(PI2 * 9 * t)))), 48)),
  d('swipeWhip', 'Whip crack', 'swipe', 0.5, 'lash snap fast', () => room(mix([air(0.24, 49, { from: 500, to: 4800, peak: 0.9, up: 2.6, down: 0.8, q: 2 }), 0, 0.5], [burst(0.05, 50, 3800, 0.005, 'high'), 0.225, 1.4], [burst(0.05, 51, 1500, 0.01), 0.227, 0.9]), 0.35, 0.2, 0.3), { soft: 0.8 }),
  d('swipeScreen', 'Phone screen swipe', 'swipe', 0.18, 'app scroll ui touch', () => mix([shape(filter(noise(0.18, 52, 'pink'), 'band', slide(1500, 3400, 0.18), 2.2), swell(0.18, 0.4, 1, 1.6))], [shape(tone(0.18, slide(420, 760, 0.18)), swell(0.18, 0.4, 1.4, 2)), 0, 0.16])),

  // ------------------------------ pops
  d('popSoft', 'Soft pop', 'pop', 0.16, 'gentle bubble text appear', () => shape(tone(0.16, slide(320, 620, 0.06)), hit(0.004, 0.03))),
  d('popBubble', 'Bubble pop', 'pop', 0.17, 'water cute sticker', () => mix([bubble(420, 14, 0.12)], [bubble(880, 9, 0.07), 0.06, 0.6])),
  d('popHigh', 'Bright pop', 'pop', 0.12, 'high small notification', () => mix([shape(tone(0.12, slide(1500, 700, 0.03)), hit(0.0015, 0.02))], [burst(0.02, 60, 5000, 0.002), 0, 0.2])),
  d('popDeep', 'Deep pop', 'pop', 0.22, 'low thump big text', () => thump(0.22, 420, 95, 0.018, 0.05)),
  d('popCork', 'Cork pop', 'pop', 0.3, 'bottle champagne celebrate', () => room(mix([struck(0.18, [[540, 0.028, 0.9], [1120, 0.012, 0.4]])], [burst(0.08, 61, 1700, 0.012), 0, 0.9], [shape(filter(noise(0.25, 62), 'high', 4500), swell(0.25, 0.1, 1, 2.4)), 0.02, 0.1]), 0.25, 0.2)),
  d('popDouble', 'Double pop', 'pop', 0.26, 'two pops', () => mix([shape(tone(0.1, slide(500, 900, 0.03)), hit(0.002, 0.022))], [shape(tone(0.12, slide(760, 1300, 0.03)), hit(0.002, 0.024)), 0.11])),
  d('popRow', 'Row of pops', 'pop', 0.7, 'list items appear one by one rising', () => mixWide(...[0, 1, 2, 3, 4].map((i): [Audio, number, number, number] => [shape(tone(0.1, slide(380 * 1.19 ** i, 640 * 1.19 ** i, 0.03)), hit(0.002, 0.022)), i * 0.125, 1, -0.6 + 0.3 * i]))),
  d('popBalloon', 'Balloon burst', 'pop', 0.34, 'bang party explode', () => room(mix([burst(0.12, 63, 2200, 0.014, 'low'), 0, 1.5], [burst(0.06, 64, 5200, 0.004, 'high')], [thump(0.12, 300, 110, 0.012, 0.025), 0, 0.8]), 0.35, 0.28, 0.3), { soft: 0.6 }),
  d('popMouth', 'Mouth pop', 'pop', 0.14, 'lips plop funny', () => filter(mix([shape(tone(0.14, slide(260, 1150, 0.035, 0.7)), hit(0.003, 0.02))], [burst(0.02, 65, 1400, 0.003), 0, 0.35]), 'band', 900, 1.1)),
  d('popInflate', 'Pop up and out', 'pop', 0.34, 'grow appear scale in', () => mix([shape(tone(0.2, slide(180, 760, 0.2, 1.7)), (t) => (t / 0.2) ** 1.5 * (t < 0.195 ? 1 : 0)), 0, 0.5], [shape(tone(0.14, slide(1250, 620, 0.03)), hit(0.001, 0.028)), 0.19])),

  // ------------------------------ clicks
  d('clickMouse', 'Mouse click', 'click', 0.14, 'computer press cursor', () => mix([burst(0.03, 70, 3300, 0.0022, 'band', 1.8)], [burst(0.03, 71, 4300, 0.0018, 'band', 1.8), 0.085, 0.6]), { soft: 0.8 }),
  d('clickSoft', 'Soft click', 'click', 0.06, 'ui gentle tap', () => struck(0.06, [[1150, 0.006, 0.7], [2380, 0.003, 0.3]]), { soft: 0.8 }),
  d('clickSwitch', 'Light switch', 'click', 0.11, 'toggle lamp on off', () => mix([burst(0.05, 72, 2100, 0.004, 'band', 1.4)], [struck(0.1, [[640, 0.014, 0.6], [1730, 0.007, 0.4]]), 0.002, 0.8], [burst(0.03, 73, 2900, 0.002), 0.045, 0.35])),
  d('clickButton', 'Big button', 'click', 0.22, 'press machine arcade', () => mix([struck(0.1, [[310, 0.018, 0.9], [890, 0.009, 0.4]])], [burst(0.04, 74, 1500, 0.004)], [struck(0.08, [[430, 0.012, 0.5], [1240, 0.006, 0.3]]), 0.13, 0.8])),
  d('clickPen', 'Pen click', 'click', 0.19, 'ballpoint office', () => mix([struck(0.05, [[3900, 0.006, 0.6], [6100, 0.004, 0.4]])], [burst(0.02, 75, 5200, 0.0015), 0, 0.5], [struck(0.05, [[2900, 0.007, 0.6], [5200, 0.004, 0.4]]), 0.11, 0.8]), { soft: 0.8 }),
  d('clickWood', 'Wood tap', 'click', 0.16, 'knock block percussion', () => struck(0.16, [[720, 0.03, 0.8], [1690, 0.014, 0.45], [2930, 0.007, 0.25]])),
  d('clickTap', 'Finger tap', 'click', 0.08, 'phone touch screen', () => mix([struck(0.08, [[230, 0.011, 0.8]])], [burst(0.02, 76, 1200, 0.003, 'low'), 0, 0.8])),
  d('clickLock', 'Lock', 'click', 0.36, 'secure door key safe', () => mix([clang(0.1, 77, 1300, { n: 7, decay: 0.012 }), 0, 0.6], [burst(0.05, 78, 1700, 0.006), 0.13, 0.7], [clang(0.2, 79, 620, { n: 9, decay: 0.035 }), 0.2])),
  d('clickOn', 'Switch on', 'click', 0.18, 'toggle enable ui yes', () => mix([shape(tone(0.07, 620), hit(0.002, 0.018))], [shape(tone(0.1, 980), hit(0.002, 0.026)), 0.06])),
  d('clickOff', 'Switch off', 'click', 0.18, 'toggle disable ui no', () => mix([shape(tone(0.07, 900), hit(0.002, 0.018))], [shape(tone(0.1, 540), hit(0.002, 0.026)), 0.06])),
  d('clickSnap', 'Finger snap', 'click', 0.27, 'snap fingers thanos beat', () => room(mix([burst(0.05, 80, 2300, 0.006, 'band', 2.4), 0, 1.2], [struck(0.05, [[1750, 0.01, 0.7], [2750, 0.006, 0.5]]), 0.001], [burst(0.03, 81, 900, 0.01, 'low'), 0.004, 0.5]), 0.25, 0.25, 0.3)),
  d('clickTick', 'Tick', 'click', 0.05, 'counter number scroll', () => struck(0.05, [[2600, 0.0035, 0.8], [5400, 0.002, 0.4]]), { soft: 0.8 }),

  // ------------------------------ dings and notifications
  d('dingBell', 'Small bell', 'ding', 1.6, 'ring clear', () => bell(1.6, 1245, 0.5, 0.4)),
  d('dingGlass', 'Glass ding', 'ding', 1.1, 'crystal toast cheers', () => struck(1.1, [[2210, 0.32, 0.6], [2216, 0.29, 0.4], [5130, 0.12, 0.35], [8900, 0.05, 0.2]])),
  d('dingMarimba', 'Marimba note', 'ding', 0.7, 'wood warm soft', () => bar(0.7, midi(72), 0.17)),
  d('dingSuccess', 'Success', 'ding', 0.9, 'done complete win yes correct', () => tune([76, 83], 0.12, (f) => chime(0.7, f, 0.24))),
  d('dingCorrect', 'Correct answer', 'ding', 1, 'quiz right yes tick', () => tune([79, 84, 88], 0.085, (f) => chime(0.75, f, 0.22))),
  d('dingWrong', 'Wrong answer', 'ding', 0.7, 'buzzer error fail no quiz', () => filter(mix([shape(tone(0.24, 156, 'square'), (t) => (t < 0.22 ? 1 : 0))], [shape(tone(0.38, 117, 'square'), (t) => (t < 0.36 ? 1 : 0)), 0.29]), 'low', 1900), { peak: 0.4 }),
  d('dingError', 'Soft error', 'ding', 0.5, 'alert problem ui low', () => tune([68, 63], 0.13, (f) => shape(tone(0.3, f, 'tri'), hit(0.004, 0.08)))),
  d('dingMessage', 'Message', 'ding', 0.6, 'notification text chat phone', () => tune([81, 86], 0.09, (f) => mix([shape(tone(0.4, f), hit(0.003, 0.09))], [shape(tone(0.4, f * 2), hit(0.002, 0.04)), 0, 0.3]))),
  d('dingAlert', 'Three-note alert', 'ding', 0.9, 'notification reminder attention', () => tune([84, 80, 87], 0.13, (f) => bar(0.6, f, 0.16, 0.35))),
  d('dingService', 'Desk bell', 'ding', 2, 'service hotel reception shop', () => mix([bell(2, 2093, 0.65, 0.2)], [burst(0.03, 90, 4200, 0.002), 0, 0.3])),
  d('dingChimes', 'Wind chimes', 'ding', 2.6, 'dream soft bells', () => scatter(1.7, 91, 13, (_, r) => [chime(1.6, midi([84, 86, 89, 91, 93, 96, 98][Math.floor(Math.abs(r()) * 6.99)]!), 0.5), 0.4])),
  d('dingHarp', 'Harp run', 'ding', 1.8, 'glissando dream up heaven', () => room(tune([60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84], 0.055, (f, i) => pluck(1.2, f, 92 + i, 0.75, 0.997)), 0.7, 0.3)),
  d('dingHarpDown', 'Harp run down', 'ding', 1.8, 'glissando dream flashback', () => room(tune([84, 81, 79, 76, 74, 72, 69, 67, 64, 62, 60], 0.06, (f, i) => pluck(1.2, f, 110 + i, 0.75, 0.997)), 0.7, 0.3)),
  d('dingGong', 'Gong', 'ding', 4, 'asian temple big metal', () => shape(mix([struck(4, [[98, 1.7, 0.6], [147, 1.3, 0.5], [233, 1.1, 0.45], [311, 0.9, 0.4], [452, 0.7, 0.35], [617, 0.6, 0.3], [811, 0.45, 0.22], [1190, 0.3, 0.16]], 0.02)], [shape(filter(noise(4, 93), 'band', 1400, 0.6), (t) => swell(4, 0.09, 1, 3.2)(t)), 0, 0.22]), (t) => 1 + 0.12 * sine(3.1, t))),
  d('dingTriangle', 'Triangle', 'ding', 1.8, 'orchestra high ring', () => clang(1.8, 94, 3150, { n: 9, spread: 0.55, decay: 0.7, bright: 0.8 })),
  d('dingXylophone', 'Xylophone up', 'ding', 0.9, 'cartoon climb playful kids', () => tune([72, 74, 76, 77, 79, 81, 83, 84], 0.06, (f) => bar(0.35, f, 0.09, 0.45))),
  d('dingIdea', 'Idea', 'ding', 1.1, 'lightbulb think aha', () => mix([burst(0.03, 95, 3000, 0.002), 0, 0.3], [tune([88, 95], 0.07, (f) => bell(0.95, f, 0.26, 0.3)), 0.03])),

  // ------------------------------ risers and falls
  d('riserTension', 'Tension riser', 'riser', 3, 'build up suspense reveal', () => wide((s) => shape(mix([saws(3, slide(82, 247, 3, 1.6), s, 0.009)], [filter(noise(3, s + 1, 'pink'), 'band', slide(300, 6000, 3, 1.6), 1.2), 0, 1.4]), (t) => (t / 3) ** 1.7), 100)),
  d('riserLong', 'Long riser', 'riser', 5, 'build up slow drop edm', () => wide((s) => shape(filter(mix([noise(5, s)], [tone(5, slide(220, 1760, 5, 1.5), 'saw'), 0, 0.35]), 'band', slide(250, 7500, 5, 1.3), 1), (t) => (t / 5) ** 1.8 * (1 - 0.3 * Math.abs(sine(slide(1, 9, 5)(t), t)))), 101)),
  d('riserShort', 'Short riser', 'riser', 0.9, 'quick build cut', () => wide((s) => shape(filter(noise(0.9, s, 'pink'), 'band', slide(350, 7200, 0.9, 1.4), 1.8), (t) => (t / 0.9) ** 2), 102)),
  d('riserSynth', 'Synth riser', 'riser', 2.4, 'edm pitch up electronic', () => wide((s) => shape(filter(saws(2.4, slide(110, 880, 2.4, 1.2), s, 0.011), 'low', slide(400, 9000, 2.4), 1.4), (t) => (t / 2.4) ** 1.2), 103)),
  d('riserCymbal', 'Reverse cymbal', 'riser', 1.8, 'swell crash backwards', () => wide((s) => reverse(cymbal(1.8, s, 0.42)), 104)),
  d('riserSnare', 'Snare build', 'riser', 2.6, 'drum roll edm speed up drop', () => {
    const parts: Array<[Mono, number, number]> = [];
    for (let t = 0, gap = 0.3; t < 2.52; ) {
      parts.push([snare(Math.round(t * 1000), 0.05), t, 0.3 + 0.7 * (t / 2.6) ** 1.3]);
      gap = t < 0.9 ? 0.3 : t < 1.5 ? 0.15 : t < 2.1 ? 0.075 : 0.0375;
      t += gap;
    }
    return filter(mix(...parts), 'high', slide(60, 500, 2.6));
  }),
  d('riserStrings', 'Nervous strings', 'riser', 3, 'violin horror climb', () => room(mix(...[0, 1, 2, 3].map((i): [Mono, number, number] => [shape(filter(tone(3, (t) => slide(196 * (1 + i * 0.26), 466 * (1 + i * 0.26), 3, 1.3)(t) * (1 + 0.012 * sine(6.5 + i, t)), 'saw', i * 0.2), 'low', slide(900, 5000, 3)), (t) => (t / 3) ** 1.4 * (0.7 + 0.3 * sine(13 + i, t))), 0, 0.3])), 0.8, 0.3)),
  d('riserEndless', 'Endless climb', 'riser', 4, 'shepard illusion tension never ends', () => {
    const ph = new Float64Array(6);
    return make(4, (t) => {
      let v = 0;
      for (let k = 0; k < 6; k++) {
        const p = (k + t / 1.6) % 6;
        ph[k]! += (PI2 * 55 * 2 ** p) / 48000;
        v += Math.sin(ph[k]!) * Math.sin((Math.PI * p) / 6) ** 2;
      }
      return v * Math.min(1, t * 2);
    });
  }),
  d('riserEngine', 'Machine powering up', 'riser', 2.2, 'turbine start engine charge', () => wide((s) => shape(filter(mix([tone(2.2, slide(40, 420, 2.2, 0.8), 'saw')], [tone(2.2, slide(61, 634, 2.2, 0.8), 'tri'), 0, 0.8], [noise(2.2, s, 'pink'), 0, 0.5]), 'low', slide(300, 5000, 2.2), 1.2), (t) => Math.min(1, (t / 1.7) ** 1.3)), 107)),
  d('riserFall', 'Down sweep', 'riser', 1.6, 'downlifter fall drop after', () => wide((s) => shape(filter(noise(1.6, s, 'pink'), 'band', slide(7500, 180, 1.6, 0.8), 1.3), (t) => (1 - t / 1.6) ** 1.4), 108)),
  d('riserPowerDown', 'Power down', 'riser', 1.7, 'shut off stop fail machine', () => shape(filter(mix([tone(1.7, slide(520, 28, 1.7, 0.8), 'saw')], [tone(1.7, slide(263, 14, 1.7, 0.8), 'square'), 0, 0.5]), 'low', slide(4500, 160, 1.7)), (t) => (1 - t / 1.7) ** 0.7)),
  d('riserAlarm', 'Rising siren', 'riser', 2, 'warning air raid climb', () => room(shape(filter(tone(2, slide(180, 640, 2, 0.8), 'saw'), 'band', 900, 0.7), (t) => Math.min(1, t * 1.5)), 0.6, 0.3)),

  // ------------------------------ impacts
  d('impactCinematic', 'Cinematic hit', 'impact', 2.8, 'trailer boom title big movie', () => room(mixWide([thump(1.6, 120, 31, 0.07, 0.5)], [wide((s) => burst(0.4, s, 700, 0.07, 'low'), 120), 0, 1.3], [wide((s) => clang(1.6, s, 210, { n: 16, decay: 0.35 }), 121), 0, 0.12]), 1.7, 0.4, 0.55), { soft: 0.8, carry: 0.7 }),
  d('impactDeep', 'Deep boom', 'impact', 2.2, 'sub low rumble', () => drive(mix([thump(2.2, 75, 27, 0.13, 0.65)], [shape(filter(noise(2.2, 122, 'brown'), 'low', 130), hit(0.01, 0.5)), 0, 0.6]), 1.5), { carry: 0.95 }),
  d('impactSub', 'Bass drop', 'impact', 1.8, 'sub drop fall 808 edm', () => shape(drive(tone(1.8, slide(165, 28, 1.8, 0.6)), 1.6), (t) => Math.min(1, t * 80) * (1 - t / 1.8) ** 0.8), { carry: 0.4 }),
  d('impactTrailer', 'Trailer horn', 'impact', 3, 'braam inception epic brass', () => room(brass(2.2, [29, 36, 41], 123, (t) => 260 + 2600 * Math.exp(-t / 0.5), (t) => Math.min(1, t * 30) * Math.exp(-t / 1.1)), 1.2, 0.35, 0.5)),
  d('impactDrum', 'Big drum', 'impact', 1.19, 'taiko war epic', () => room(mix([thump(0.9, 150, 62, 0.03, 0.24)], [struck(0.5, [[118, 0.13, 0.5], [171, 0.09, 0.35], [246, 0.06, 0.25]])], [burst(0.06, 124, 1300, 0.012, 'low'), 0, 0.9]), 0.8, 0.3, 0.5), { soft: 0.5, carry: 0.3 }),
  d('impactMetal', 'Metal hit', 'impact', 1.9, 'clang steel pipe anvil', () => room(mix([clang(1.6, 125, 390, { n: 20, decay: 0.45, bright: 0.93 })], [burst(0.05, 126, 3000, 0.006), 0, 0.8], [thump(0.3, 200, 80, 0.02, 0.06), 0, 0.6]), 0.8, 0.25, 0.25)),
  d('impactThud', 'Thud', 'impact', 0.4, 'dull drop fall body floor', () => mix([thump(0.4, 130, 58, 0.02, 0.07)], [burst(0.12, 127, 320, 0.03, 'low'), 0, 1.6]), { carry: 0.7 }),
  d('impactDouble', 'Double hit', 'impact', 1.5, 'two booms heartbeat trailer', () => room(mix([thump(0.6, 130, 42, 0.04, 0.16)], [burst(0.1, 128, 600, 0.03, 'low'), 0, 1], [thump(0.8, 140, 38, 0.05, 0.24), 0.24, 1.2], [burst(0.1, 129, 700, 0.03, 'low'), 0.24, 1.2]), 0.7, 0.3, 0.55), { soft: 0.5, carry: 0.8 }),
  d('impactDistant', 'Distant boom', 'impact', 2.08, 'far away echo canyon thunder', () => room(filter(mix([thump(1.2, 80, 34, 0.09, 0.35)], [shape(noise(1.2, 130, 'brown'), hit(0.03, 0.3)), 0, 0.7]), 'low', 210), 2, 0.7, 0.7), { carry: 0.5 }),
  d('impactWood', 'Wood slam', 'impact', 0.45, 'door table bang', () => room(mix([struck(0.4, [[138, 0.07, 0.9], [262, 0.05, 0.6], [417, 0.035, 0.45], [688, 0.02, 0.3]])], [burst(0.06, 131, 1500, 0.009), 0, 0.8]), 0.4, 0.28, 0.4), { soft: 0.5 }),
  d('impactStomp', 'Giant footstep', 'impact', 0.92, 'monster stomp robot walk', () => room(mix([thump(0.8, 92, 32, 0.05, 0.22)], [burst(0.25, 132, 260, 0.07, 'low'), 0.005, 1.4], [crackle(0.4, 133, 18, 700, 2500)[0], 0.05, 0.25]), 0.6, 0.25, 0.6), { soft: 0.6, carry: 1 }),
  d('impactStab', 'Orchestra stab', 'impact', 1.02, 'orchestral hit dramatic', () => room(mix([brass(0.7, [48, 55, 60, 63, 72], 134, (t) => 700 + 5200 * Math.exp(-t / 0.12), hit(0.006, 0.2))], [thump(0.5, 130, 58, 0.03, 0.12), 0, 0.7], [cymbal(0.7, 135, 0.12), 0, 0.25]), 0.9, 0.32)),
  d('impactExplosion', 'Explosion', 'impact', 2.33, 'blast bomb fire big', () => room(explosion(2.6, 136, 2400, 0.55), 0.7, 0.2, 0.6), { soft: 0.7 }),
  d('impactReverse', 'Suck and hit', 'impact', 1.7, 'reverse whoosh into boom', () => mixWide([wide((s) => shape(filter(noise(0.7, s, 'pink'), 'band', slide(250, 5000, 0.7, 1.5), 1), (t) => (t / 0.7) ** 3), 137), 0, 0.9], [room(mix([thump(0.7, 140, 36, 0.05, 0.22)], [burst(0.15, 138, 800, 0.035, 'low'), 0, 1.1]), 0.5, 0.3, 0.5), 0.7, 1]), { carry: 0.7 }),
  d('impact808', '808 kick', 'impact', 1.2, 'hip hop trap bass kick', () => drive(thump(1.2, 210, 49, 0.018, 0.38), 1.9), { carry: 0.7 }),
  d('impactSlam', 'Door slam', 'impact', 0.65, 'close shut angry', () => room(mix([thump(0.3, 160, 74, 0.02, 0.06)], [struck(0.3, [[196, 0.05, 0.6], [355, 0.03, 0.4]])], [burst(0.1, 139, 1100, 0.018, 'low'), 0, 1.3], [clang(0.2, 140, 900, { n: 8, decay: 0.03 }), 0.03, 0.35]), 0.7, 0.33, 0.45), { soft: 0.5 }),
  d('impactGlass', 'Glass smash', 'impact', 1.6, 'break window shatter', () => mixWide([wide((s) => burst(0.2, s, 5200, 0.03, 'high'), 141), 0, 0.8], [scatter(1.1, 142, 46, (_, r) => [struck(0.35, [[2400 + 6000 * Math.abs(r()), 0.03 + 0.05 * Math.abs(r()), 0.7], [4200 + 7000 * Math.abs(r()), 0.03, 0.4]]), 0.15 + 0.4 * Math.abs(r())], (p) => p ** 2.4)])),
  d('impactRock', 'Rock crash', 'impact', 1.6, 'stone rubble wall collapse', () => mixWide([wide((s) => burst(0.35, s, 480, 0.08, 'low'), 143), 0, 1.4], [scatter(1.3, 144, 34, (i, r) => [mix([struck(0.12, [[180 + 700 * Math.abs(r()), 0.018, 0.9]])], [burst(0.06, 900 + i, 1200, 0.009), 0, 0.7]), 0.15 + 0.5 * Math.abs(r())], (p) => p ** 1.8), 0, 1])),
  d('impactGun', 'Gunshot', 'impact', 0.61, 'pistol shoot bang fire weapon', () => room(mix([burst(0.12, 145, 2800, 0.011, 'low'), 0, 2], [burst(0.05, 146, 5000, 0.003, 'high')], [thump(0.2, 260, 70, 0.012, 0.045), 0, 1]), 0.7, 0.3, 0.45), { soft: 1.2 }),

  // ------------------------------ glitches
  d('glitchShort', 'Quick glitch', 'glitch', 0.25, 'digital cut fast', () => {
    const r = rng(150);
    let f = 400;
    let g = 1;
    return crush(make(0.25, (t, i) => {
      if (i % 960 === 0) {
        f = 120 + 3800 * Math.abs(r()) ** 2;
        g = r() > -0.3 ? 1 : 0;
      }
      return (sine(f, t) > 0 ? 0.7 : -0.7) * g + r() * 0.25 * g;
    }), 5, 5);
  }),
  d('glitchStutter', 'Stutter', 'glitch', 0.6, 'repeat skip cd broken', () => {
    const grain = crush(mix([saws(0.06, 220, 151)], [noise(0.06, 152), 0, 0.3]), 6, 4);
    return mix(...[0, 0.07, 0.14, 0.21, 0.25, 0.29, 0.33, 0.35, 0.37, 0.39, 0.41, 0.5].map((t, i): [Mono, number, number] => [play(grain, 1 + (i % 3) * 0.5, 0.06), t, 0.9]));
  }),
  d('glitchStatic', 'TV static', 'glitch', 1, 'noise no signal white', () => wide((s) => shape(filter(noise(1, s), 'high', 900), (t) => 0.75 + 0.25 * (sine(50, t) > 0 ? 1 : -1)), 153), { peak: 0.45 }),
  d('glitchDigital', 'Digital burst', 'glitch', 0.8, 'computer data corrupted', () => {
    const r = rng(154);
    let mode = 0;
    let f = 500;
    return make(0.8, (t, i) => {
      if (i % 1440 === 0) {
        mode = Math.floor(Math.abs(r()) * 3.99);
        f = 200 * 2 ** (Math.abs(r()) * 4.5);
      }
      return mode === 0 ? r() * 0.6 : mode === 1 ? Math.sign(sine(f, t)) * 0.6 : mode === 2 ? sine(f * (1 + 2 * ((t * 40) % 1)), t) * 0.8 : 0;
    });
  }),
  d('glitchTape', 'Tape stop', 'glitch', 1.1, 'slow down stop music record', () => play(mix([saws(1.4, midi(57), 155)], [saws(1.4, midi(64), 156)], [saws(1.4, midi(69), 157), 0, 0.8]), (t) => Math.max(0, 1 - t / 1) ** 0.8, 1.1)),
  d('glitchScratch', 'Record scratch', 'glitch', 0.7, 'dj vinyl stop wait rewind', () => {
    const src = mix([saws(1.2, 230, 158)], [filter(noise(1.2, 159), 'band', 1600, 0.8), 0, 1.1]);
    let p = 9000;
    return filter(make(0.7, (t) => {
      const speed = t < 0.14 ? 3.4 * Math.sin((Math.PI * t) / 0.14) : t < 0.3 ? -3.8 * Math.sin((Math.PI * (t - 0.14)) / 0.16) : t < 0.62 ? 4.6 * Math.sin((Math.PI * (t - 0.3)) / 0.32) : 0;
      p = Math.max(1, Math.min(src.length - 2, p + speed));
      return src[Math.floor(p)]! * Math.min(1, Math.abs(speed));
    }), 'band', 1500, 0.5);
  }),
  d('glitchRadio', 'Radio tuning', 'glitch', 2, 'search station old static', () => {
    const f = (t: number): number => 900 + 1500 * Math.sin(PI2 * 0.8 * t) + 500 * Math.sin(PI2 * 2.3 * t);
    return filter(mix([shape(tone(2, f), (t) => 0.35 * Math.abs(Math.sin(PI2 * 0.9 * t)))], [shape(noise(2, 160), (t) => 0.35 + 0.3 * Math.sin(PI2 * 1.7 * t + 1)), 0, 1]), 'band', 1700, 0.6);
  }, { peak: 0.5 }),
  d('glitchVhs', 'Old video tape', 'glitch', 1.3, 'vhs retro rewind tracking', () => mix([filter(tone(1.3, (t) => 60 + 2 * sine(7, t), 'saw'), 'low', 700), 0, 0.3], [shape(filter(noise(1.3, 161), 'band', (t) => 2400 + 1700 * sine(3.1, t), 1.2), (t) => 0.3 + 0.7 * (sine(5.7, t) > 0.55 ? 1 : 0)), 0, 1])),
  d('glitchZap', 'Electric zap', 'glitch', 0.5, 'spark shock lightning electricity', () => {
    const r = rng(162);
    let g = 0;
    return mix([make(0.5, (t, i) => {
      if (i % 130 === 0) g = Math.abs(r()) ** 2.5;
      return (Math.sign(sine(100, t)) * 0.4 + r()) * g * Math.exp(-t * 4);
    })], [shape(tone(0.12, slide(4200, 300, 0.12), 'saw'), hit(0.001, 0.05)), 0, 0.5]);
  }),
  d('glitchHum', 'Electric hum', 'glitch', 2, 'buzz cable neon power', () => mix([tone(2, 100, 'saw'), 0, 0.35], [tone(2, 100.4, 'square'), 0, 0.2], [shape(filter(noise(2, 163), 'band', 3200, 2), (t) => 0.2 * (0.5 + 0.5 * sine(100, t))), 0, 1]), { peak: 0.4 }),
  d('glitchRobot', 'Robot talk', 'glitch', 0.9, 'computer beeps droid', () => {
    const r = rng(164);
    return mix(...Array.from({ length: 9 }, (_, i): [Mono, number, number] => [shape(tone(0.085, slide(500 + 1500 * Math.abs(r()), 500 + 1900 * Math.abs(r()), 0.085), i % 2 ? 'square' : 'tri'), (t) => (t < 0.075 ? 0.8 : 0)), i * 0.095, i % 2 ? 0.45 : 0.9]));
  }),
  d('glitchScan', 'Scanner sweep', 'glitch', 1.2, 'hud analyse sci-fi interface', () => pan(mix([shape(tone(1.2, slide(700, 2600, 1.2)), (t) => 0.5 * swell(1.2, 0.5)(t) * (0.6 + 0.4 * Math.sign(sine(26, t))))], [shape(filter(noise(1.2, 165), 'band', slide(1500, 6000, 1.2), 5), swell(1.2, 0.5)), 0, 1]), (t) => Math.sin(PI2 * 0.8 * t) * 0.7)),

  // ------------------------------ typing and writing
  d('typingKey', 'One key', 'typing', 0.11, 'keyboard press', () => key(170, 260, 2600, 0.012), { soft: 0.8 }),
  d('typingFast', 'Fast typing', 'typing', 2.4, 'keyboard computer hacker code', () => keys(2.4, 171, 11, (i) => key(171 + i, 230 + (i % 5) * 22, 2300 + (i % 4) * 350, 0.011))),
  d('typingSlow', 'Slow typing', 'typing', 2.6, 'keyboard thinking', () => keys(2.6, 172, 4.6, (i) => key(400 + i, 210 + (i % 4) * 25, 2000 + (i % 3) * 300, 0.014))),
  d('typingMechanical', 'Mechanical keyboard', 'typing', 2.4, 'gamer clicky loud', () => keys(2.4, 173, 8.5, (i) => mix([key(500 + i, 340 + (i % 5) * 30, 3600, 0.016)], [struck(0.05, [[4300, 0.004, 0.5], [2750, 0.007, 0.5]]), 0.004, 0.8]))),
  d('typingTypewriter', 'Typewriter', 'typing', 2.6, 'old vintage story letter', () => keys(2.6, 174, 6.5, (i) => mix([burst(0.04, 600 + i, 2600, 0.004, 'band', 1.2)], [clang(0.09, 610 + (i % 6), 900, { n: 8, decay: 0.016 }), 0.003, 0.8], [struck(0.06, [[170, 0.02, 0.8]]), 0.003, 0.7]))),
  d('typingReturn', 'Typewriter bell and return', 'typing', 1.24, 'carriage ding end line', () => mix([bell(1.2, 2350, 0.35, 0.1), 0, 0.7], [mix(...Array.from({ length: 22 }, (_, i): [Mono, number, number] => [burst(0.02, 700 + i, 2300, 0.002, 'band', 1.6), i * 0.026, 0.6])), 0.45, 1], [clang(0.25, 723, 500, { n: 10, decay: 0.04 }), 1.05, 1])),
  d('typingPhone', 'Phone keyboard', 'typing', 1.8, 'text message chat tap', () => keys(1.8, 175, 9, (i) => struck(0.03, [[1250 + (i % 3) * 90, 0.0045, 0.8], [2900, 0.002, 0.3]]))),
  d('typingEnter', 'Enter key', 'typing', 0.13, 'return press send strong', () => mix([key(176, 165, 1900, 0.02), 0, 1], [thump(0.1, 180, 90, 0.01, 0.02), 0, 0.5])),
  d('typingPencil', 'Pencil writing', 'typing', 2, 'draw sketch paper handwriting', () => {
    const r = rng(177);
    let g = 0;
    let want = 0;
    return filter(make(2, (_, i) => {
      if (i % 5200 === 0) want = r() > -0.45 ? 0.4 + 0.6 * Math.abs(r()) : 0;
      g += (want - g) * 0.002;
      return r() * g;
    }), 'band', (t) => 3300 + 900 * sine(4.3, t), 1.1);
  }, { peak: 0.5 }),
  d('typingMarker', 'Marker stroke', 'typing', 0.6, 'highlight underline felt pen squeak', () => mix([shape(filter(noise(0.6, 178, 'pink'), 'band', slide(1300, 2100, 0.6), 1.4), swell(0.6, 0.35, 0.8, 1.3))], [shape(tone(0.6, (t) => 2350 + 160 * sine(21, t)), (t) => 0.06 * swell(0.6, 0.6, 2, 1.5)(t)), 0, 1])),

  // ------------------------------ applause
  d('applauseSmall', 'Small applause', 'applause', 3, 'few people clap room', () => room(scatter(2.7, 180, 62, (i) => [clap(180 + i, 1250 + (i % 7) * 120), 0.5]), 0.5, 0.25)),
  d('applauseBig', 'Big applause', 'applause', 4, 'crowd audience theatre win', () => {
    const hands = Array.from({ length: 44 }, (_, i) => clap(1000 + i, 1100 + (i % 11) * 110));
    return room(mixWide([scatter(3.8, 181, 620, (i) => [hands[i % hands.length]!, 0.35], (p) => 0.02 + p * 0.98)], [wide((s) => shape(filter(noise(3.8, s, 'pink'), 'band', 1500, 0.6), (t) => 0.5 * Math.min(1, t * 1.5)), 182), 0, 0.5]), 0.9, 0.35);
  }, { soft: 0.4 }),
  d('applauseSlow', 'Slow clap', 'applause', 3.2, 'sarcastic one person', () => room(mix(...[0.05, 0.78, 1.5, 2.21].map((t, i): [Mono, number, number] => [clap(1100 + i, 1050), t, 0.9])), 0.8, 0.3)),
  d('applauseClap', 'One clap', 'applause', 0.31, 'hands beat', () => room(mix([clap(1200, 1400)], [clap(1201, 1300), 0.008, 0.6]), 0.35, 0.25)),
  d('applauseRhythm', 'Clapping in time', 'applause', 2.4, 'crowd beat stadium together', () => room(mixWide(...[0, 0.6, 1.2, 1.8].flatMap((t, k) => Array.from({ length: 16 }, (_, i): [Audio, number, number, number] => [clap(1300 + k * 20 + i, 1150 + (i % 5) * 130), t + 0.028 * Math.abs(rng(k * 40 + i)()), 0.4, ((i % 8) - 3.5) / 5]))), 0.7, 0.3), { soft: 0.4 }),

  // ------------------------------ games
  d('gameCoin', 'Coin', 'game', 0.55, 'collect money points arcade', () => mix([chip(0.08, midi(83), 0.6)], [chip(0.45, midi(88), hit(0.001, 0.14)), 0.075])),
  d('gameJump', 'Jump', 'game', 0.28, 'hop platform', () => chip(0.28, slide(190, 720, 0.24, 0.8), (t) => 0.8 * (1 - t / 0.28) ** 0.8)),
  d('gamePowerUp', 'Power up', 'game', 0.75, 'upgrade level mushroom', () => mix(...[60, 64, 67, 72, 64, 67, 72, 76, 67, 72, 76, 79].map((n, i): [Mono, number, number] => [chip(0.07, midi(n + 7), 0.7), i * 0.055, 0.8]))),
  d('gameLevel', 'Level complete', 'game', 1.5, 'win stage fanfare', () => mix(...[[67, 0], [72, 0.13], [76, 0.26], [79, 0.39], [76, 0.56], [84, 0.7]].flatMap(([n, t], i): Array<[Mono, number, number]> => [[chip(i === 5 ? 0.75 : 0.12, midi(n!), i === 5 ? hit(0.002, 0.28) : 0.6), t!, 0.7], [chip(i === 5 ? 0.75 : 0.12, midi(n! - 8), i === 5 ? hit(0.002, 0.28) : 0.6, 'tri'), t!, 0.6]]))),
  d('gameOver', 'Game over', 'game', 1.7, 'lose die fail retro', () => mix(...[[72, 0], [67, 0.22], [64, 0.44], [69, 0.66], [71, 0.8], [69, 0.94], [68, 1.1]].map(([n, t], i): [Mono, number, number] => [chip(i === 6 ? 0.55 : 0.16, midi(n! - 5), i === 6 ? hit(0.002, 0.2) : 0.6, 'square'), t!, 0.8]))),
  d('gameLaser', 'Laser shot', 'game', 0.3, 'pew shoot blaster space', () => mix([chip(0.3, slide(2600, 180, 0.22, 0.7), (t) => (1 - t / 0.3) ** 1.6)], [shape(tone(0.3, slide(3900, 260, 0.2, 0.7)), hit(0.001, 0.07)), 0, 0.5])),
  d('gameHit', 'Hurt', 'game', 0.3, 'damage hit player', () => crush(mix([shape(tone(0.3, slide(420, 90, 0.2), 'square'), hit(0.001, 0.08))], [burst(0.2, 190, 1800, 0.05), 0, 0.8]), 5, 6)),
  d('gameExplosion', 'Retro explosion', 'game', 0.49, '8 bit blast boom', () => crush(shape(filter(noise(0.9, 191), 'low', slide(5000, 180, 0.9)), hit(0.001, 0.25)), 4, 14)),
  d('gameLife', 'Extra life', 'game', 0.59, '1up bonus', () => tune([76, 79, 88, 84, 86, 91], 0.085, (f) => chip(0.12, f, hit(0.001, 0.08)))),
  d('gameSelect', 'Menu select', 'game', 0.2, 'choose option confirm', () => mix([chip(0.05, 740, 0.6)], [chip(0.12, 1110, hit(0.001, 0.05)), 0.05])),
  d('gameMove', 'Menu move', 'game', 0.07, 'cursor blip option', () => chip(0.07, 520, hit(0.001, 0.02))),
  d('gameWarp', 'Warp', 'game', 1.1, 'teleport pipe portal', () => shape(chip(1.1, (t) => 300 + 260 * Math.sin(PI2 * (4 + 14 * t) * t) + 500 * t, 0.7, 'tri'), swell(1.1, 0.5, 0.6, 1))),
  d('gameShield', 'Shield up', 'game', 0.9, 'protect barrier force field', () => wide((s) => shape(filter(saws(0.9, slide(140, 280, 0.25), s, 0.02), 'band', slide(400, 3200, 0.4), 2.5), hit(0.05, 0.28)), 192)),
  d('gameCount', 'Countdown beeps', 'game', 3.7, '3 2 1 go race start', () => mix(...[0, 1, 2].map((t): [Mono, number, number] => [shape(tone(0.2, 440, 'tri'), (x) => (x < 0.16 ? 0.8 : 0)), t, 1]), [shape(tone(0.65, 880, 'tri'), (x) => (x < 0.6 ? 0.9 : 0)), 3, 1])),
  d('gameCombo', 'Combo', 'game', 0.6, 'streak multiplier chain score', () => tune([72, 74, 77, 79, 84], 0.06, (f, i) => chip(i === 4 ? 0.35 : 0.06, f, i === 4 ? hit(0.001, 0.12) : 0.6))),

  // ------------------------------ funny
  d('funnyBoing', 'Boing', 'funny', 0.9, 'spring jump cartoon bounce', () => shape(filter(tone(0.9, (t) => 165 + 95 * Math.exp(-t * 2.5) * Math.sin(PI2 * (13 - 5 * t) * t), 'saw'), 'band', (t) => 700 + 500 * Math.sin(PI2 * 12 * t), 2.4), hit(0.003, 0.28))),
  d('funnyBounce', 'Bouncing away', 'funny', 1.6, 'ball spring cartoon', () => {
    const parts: Array<[Mono, number, number]> = [];
    for (let t = 0, gap = 0.34, g = 1; gap > 0.03; t += gap, gap *= 0.78, g *= 0.86) parts.push([shape(tone(0.12, slide(240, 460, 0.1)), hit(0.002, 0.035)), t, g]);
    return mix(...parts);
  }),
  d('funnySlideUp', 'Slide whistle up', 'funny', 0.7, 'cartoon rise fly', () => mix([shape(tone(0.7, (t) => slide(480, 1650, 0.6, 1.2)(t) * (1 + 0.012 * sine(6, t))), (t) => Math.min(1, t * 30) * (t < 0.62 ? 1 : Math.max(0, (0.7 - t) / 0.08)))], [filter(noise(0.7, 200), 'band', slide(480, 1650, 0.6, 1.2), 8), 0, 0.25])),
  d('funnySlideDown', 'Slide whistle down', 'funny', 0.9, 'cartoon fall drop', () => mix([shape(tone(0.9, (t) => slide(1700, 380, 0.85, 1.2)(t) * (1 + 0.012 * sine(6, t))), (t) => Math.min(1, t * 30) * (t < 0.82 ? 1 : Math.max(0, (0.9 - t) / 0.08)))], [filter(noise(0.9, 201), 'band', slide(1700, 380, 0.85, 1.2), 8), 0, 0.25])),
  d('funnyTrombone', 'Sad trombone', 'funny', 2.6, 'fail lose wah wah disappointed', () => mix(...[[58, 0, 0.42], [57, 0.48, 0.42], [56, 0.96, 0.42], [55, 1.44, 1.1]].map(([n, t, len], i): [Mono, number, number] => [shape(filter(tone(len!, (x) => midi(n!) * (1 + (i === 3 ? 0.022 * sine(5.2, x) - 0.03 * x : 0)), 'saw'), 'low', (x) => 500 + 1300 * Math.min(1, x * 9) * (0.75 + 0.25 * sine(i === 3 ? 5.2 : 3, x)), 1.6), (x) => Math.min(1, x * 25) * Math.min(1, (len! - x) * 14)), t!, 1]))),
  d('funnyHonk', 'Clown horn', 'funny', 0.5, 'honk nose circus', () => filter(mix([shape(tone(0.2, (t) => 330 - 60 * t, 'saw'), (t) => Math.min(1, t * 60) * (t < 0.17 ? 1 : 0))], [shape(tone(0.24, (t) => 262 - 90 * t, 'saw'), (t) => Math.min(1, t * 60) * (t < 0.2 ? 1 : 0)), 0.22]), 'band', 1050, 1.6)),
  d('funnyRimshot', 'Rimshot', 'funny', 1.6, 'joke ba dum tss drum comedy', () => room(mix([tom(130, 210), 0, 0.9], [snare(211), 0.17, 0.9], [kick(), 0.42, 0.9], [cymbal(1, 212, 0.3), 0.42, 0.9]), 0.3, 0.18)),
  d('funnyDrumroll', 'Drum roll', 'funny', 3, 'wait suspense announce winner', () => room(mix(...Array.from({ length: 78 }, (_, i): [Mono, number, number] => [snare(300 + i, 0.045), i * 0.033, 0.35 + 0.35 * (i / 78)]), [snare(299, 0.12), 2.6, 1.3], [cymbal(0.4, 213, 0.2), 2.6, 0.9]), 0.3, 0.2)),
  d('funnySquish', 'Squish', 'funny', 0.45, 'slime wet gross step', () => mix([shape(filter(noise(0.45, 214), 'band', (t) => 500 + 900 * Math.abs(Math.sin(PI2 * 7 * t)), 5), swell(0.45, 0.35, 0.9, 1.4))], [bubble(210, 7, 0.14), 0.1, 0.35], [bubble(330, 9, 0.1), 0.24, 0.3])),
  d('funnyWobble', 'Wobble', 'funny', 1.2, 'jelly saw blade shake', () => shape(tone(1.2, (t) => 260 + 85 * Math.sin(PI2 * 7.5 * t), 'tri'), (t) => Math.exp(-t * 1.9) * Math.min(1, t * 80))),
  d('funnyBonk', 'Bonk', 'funny', 0.27, 'head hit coconut wood', () => mix([struck(0.4, [[395, 0.05, 1], [1010, 0.02, 0.4], [1660, 0.01, 0.2]])], [thump(0.12, 300, 150, 0.01, 0.025), 0, 0.5])),
  d('funnyRun', 'Cartoon run', 'funny', 0.74, 'feet scramble escape bongo', () => mix(...Array.from({ length: 14 }, (_, i): [Mono, number, number] => [struck(0.09, [[(i % 2 ? 430 : 330) * (1 + i * 0.012), 0.02, 0.9], [940, 0.008, 0.3]]), i * 0.055 * (1 - i * 0.012), 0.6 + i * 0.028]))),
  d('funnyBlink', 'Blink', 'funny', 0.24, 'eyes cartoon xylophone cute', () => mix([bar(0.12, midi(91), 0.03, 0.4)], [bar(0.14, midi(88), 0.035, 0.4), 0.09])),
  d('funnyQuestion', 'Huh?', 'funny', 0.6, 'confused question what pluck', () => mix([pluck(0.3, midi(59), 220, 0.6, 0.985)], [play(pluck(0.6, midi(62), 221, 0.6, 0.99), slide(0.94, 1.32, 0.3), 0.4), 0.17])),
  d('funnyDizzy', 'Dizzy stars', 'funny', 1.6, 'birds knocked out head spin', () => pan(mix(...Array.from({ length: 12 }, (_, i): [Mono, number, number] => [chime(0.35, midi([96, 93, 98, 91][i % 4]!), 0.08), i * 0.12, 0.7])), (t) => Math.sin(PI2 * 1.1 * t))),
  d('funnyFart', 'Whoopee cushion', 'funny', 0.9, 'fart toot rude', () => shape(filter(drive(tone(0.9, (t) => 88 + 26 * sine(3.1, t) - 34 * t + 9 * sine(23, t), 'saw'), 3), 'band', (t) => 420 + 160 * sine(5, t), 1.3), (t) => Math.min(1, t * 40) * (1 - t / 0.9) ** 0.6 * (0.75 + 0.25 * sine(29, t)))),

  // ------------------------------ action
  d('actionPunch', 'Punch', 'action', 0.35, 'fight hit face anime', () => blow(230, 78, 1300), { soft: 0.5 }),
  d('actionPunchHeavy', 'Heavy punch', 'action', 0.8, 'fight knockout finishing anime', () => room(mix([air(0.16, 231, { from: 300, to: 1800, peak: 0.85 }), 0, 0.5], [blow(232, 52, 900), 0.13, 1.1], [thump(0.5, 95, 34, 0.05, 0.14), 0.13, 0.9]), 0.4, 0.22, 0.5), { soft: 0.8, carry: 0.6 }),
  d('actionCombo', 'Punch combo', 'action', 0.95, 'fast fight flurry anime', () => mixWide(...[0, 0.11, 0.21, 0.31, 0.42, 0.62].map((t, i): [Audio, number, number, number] => [blow(233 + i, i === 5 ? 54 : 84 + i * 4, i === 5 ? 900 : 1400 + i * 90), t, i === 5 ? 1.35 : 0.75, i === 5 ? 0 : i % 2 ? 0.45 : -0.45])), { soft: 0.6 }),
  d('actionSwing', 'Fast swing', 'action', 0.3, 'arm sword miss dodge', () => wide((s) => air(0.3, s, { from: 350, to: 2100, peak: 0.6, q: 2.6, up: 2.2, down: 1.6 }), 240)),
  d('actionSword', 'Sword clash', 'action', 1.01, 'blade fight steel samurai', () => room(mix([clang(1.1, 241, 1480, { n: 18, spread: 0.43, decay: 0.32, bright: 0.95 })], [burst(0.05, 242, 5500, 0.006, 'high'), 0, 1]), 0.5, 0.22, 0.15)),
  d('actionDraw', 'Draw a sword', 'action', 1.1, 'unsheathe blade shing katana', () => room(mix([shape(filter(noise(0.4, 243), 'band', slide(2600, 6800, 0.4), 3), swell(0.4, 0.8, 1.3, 1))], [shape(clang(0.9, 244, 3300, { n: 12, spread: 0.37, decay: 0.38, bright: 0.93 }), (t) => Math.min(1, t * 14)), 0.18, 0.6]), 0.6, 0.25, 0.1)),
  d('actionSlash', 'Slash', 'action', 0.5, 'cut blade sharp anime', () => pan(mix([air(0.24, 245, { from: 1200, to: 8200, peak: 0.55, q: 1.6 })], [shape(clang(0.4, 246, 4200, { n: 8, spread: 0.3, decay: 0.09 }), 0.5), 0.1, 0.5], [burst(0.12, 247, 1500, 0.02), 0.12, 0.5]), (t) => -0.7 + 4 * t)),
  d('actionArrow', 'Arrow', 'action', 0.58, 'bow shoot fly hit', () => mix([pluck(0.2, 118, 248, 0.5, 0.96), 0, 0.8], [air(0.34, 249, { from: 2400, to: 4200, back: 1800, peak: 0.3, q: 5 }), 0.05, 0.7], [struck(0.2, [[260, 0.03, 0.9], [700, 0.014, 0.4]]), 0.4, 1])),
  d('actionFall', 'Body fall', 'action', 0.4, 'drop floor knocked down', () => mix([blow(250, 60, 420), 0, 1], [mix([thump(0.2, 110, 62, 0.02, 0.04)], [burst(0.1, 251, 380, 0.025, 'low'), 0, 1.2]), 0.17, 0.6], [shape(filter(noise(0.4, 252, 'pink'), 'band', 1100, 0.7), swell(0.4, 0.2, 1, 2)), 0.05, 0.2]), { soft: 0.4, carry: 0.5 }),
  d('actionBlock', 'Block', 'action', 0.39, 'guard defend shield stop', () => mix([clang(0.4, 253, 520, { n: 11, decay: 0.07, bright: 0.8 })], [blow(254, 95, 800), 0, 0.8])),
  d('actionCharge', 'Energy charging', 'action', 2.2, 'anime power aura ki gather', () => wide((s) => shape(mix([filter(saws(2.2, slide(70, 210, 2.2, 1.4), s, 0.016), 'low', slide(400, 5200, 2.2), 1.6)], [filter(noise(2.2, s + 2, 'pink'), 'band', slide(500, 4200, 2.2, 1.4), 1.4), 0, 0.9]), (t) => (0.25 + 0.75 * (t / 2.2) ** 1.6) * (0.72 + 0.28 * sine(slide(9, 24, 2.2)(t), t))), 255)),
  d('actionBlast', 'Energy blast', 'action', 1.55, 'anime beam attack kamehameha', () => mixWide([wide((s) => shape(drive(mix([saws(1.5, (t) => 82 - 14 * t, s, 0.02)], [noise(1.5, s + 1, 'pink'), 0, 1.1]), 2.6), hit(0.02, 0.5)), 256), 0, 0.7], [explosion(1.8, 257, 1900, 0.35), 0, 0.9]), { soft: 0.5 }),
  d('actionTeleport', 'Teleport', 'action', 0.45, 'vanish anime instant dash', () => wide((s) => mix([shape(filter(noise(0.22, s), 'band', slide(900, 7800, 0.2), 3), swell(0.22, 0.85, 1.6, 0.8))], [shape(tone(0.25, slide(1900, 240, 0.12)), hit(0.001, 0.05)), 0.19, 0.6]), 258)),
  d('actionAura', 'Aura burst', 'action', 1.5, 'anime power release transform wind', () => mixWide([thump(0.8, 130, 38, 0.06, 0.2), 0, 0.9], [wide((s) => shape(filter(noise(1.5, s, 'pink'), 'band', (t) => 500 + 2600 * Math.exp(-t * 2), 0.8), (t) => hit(0.03, 0.42)(t) * (0.7 + 0.3 * sine(19, t))), 259), 0, 1.3]), { carry: 0.25 }),
  d('actionReload', 'Reload', 'action', 0.59, 'gun weapon cock magazine', () => mix([clang(0.12, 260, 1100, { n: 9, decay: 0.014 })], [burst(0.05, 261, 2300, 0.006), 0, 0.7], [shape(filter(noise(0.14, 262), 'band', slide(1700, 3000, 0.14), 2), swell(0.14, 0.6, 1, 1)), 0.3, 0.45], [clang(0.2, 263, 760, { n: 12, decay: 0.028 }), 0.45, 1.1], [burst(0.05, 264, 1800, 0.008), 0.45, 0.8]), { soft: 0.8 }),
  d('actionMachineGun', 'Rapid fire', 'action', 1.1, 'machine gun shooting war', () => room(mix(...Array.from({ length: 10 }, (_, i): [Mono, number, number] => [mix([burst(0.09, 270 + i, 2300, 0.012, 'low'), 0, 1.6], [thump(0.09, 230, 80, 0.01, 0.022)]), i * 0.092, 0.85])), 0.4, 0.22, 0.4), { soft: 0.8 }),

  // ------------------------------ nature
  d('natureRain', 'Rain', 'nature', 8, 'weather calm sleep background', () => rain(8, 280, 2100, 0.55, 5200), { peak: 0.4 }),
  d('natureDownpour', 'Heavy rain', 'nature', 8, 'storm weather roof pour', () => mixWide([rain(8, 281, 1800, 1.3, 7500)], [wide((s) => filter(noise(8, s, 'brown'), 'band', 300, 0.6), 282), 0, 0.5]), { peak: 0.5 }),
  d('natureThunder', 'Thunder crack', 'nature', 4.5, 'storm lightning strike', () => room(mixWide([crackle(0.35, 283, 60, 600, 5000), 0, 1.2], [wide((s) => shape(drive(filter(noise(4, s, 'brown'), 'low', (t) => 160 + 1900 * Math.exp(-t * 3)), 1.8), (t) => hit(0.01, 1.05)(t) * (0.7 + 0.3 * Math.sin(PI2 * 2.3 * t + 2 * Math.sin(PI2 * 0.9 * t)))), 284), 0.08, 1.2]), 1.2, 0.25, 0.6), { soft: 0.6 }),
  d('natureRumble', 'Distant thunder', 'nature', 5, 'storm far low roll', () => room(wide((s) => shape(filter(noise(4.6, s, 'brown'), 'low', 170), (t) => swell(4.6, 0.25, 1.2, 1.7)(t) * (0.55 + 0.45 * Math.sin(PI2 * 1.3 * t + 3 * Math.sin(PI2 * 0.6 * t)))), 285), 1.4, 0.4, 0.7), { carry: 0.5 }),
  d('natureWind', 'Wind', 'nature', 7, 'breeze outside field background', () => wide((s) => shape(filter(noise(7, s, 'pink'), 'band', (t) => 380 + 190 * Math.sin(PI2 * 0.21 * t + s) + 90 * Math.sin(PI2 * 0.57 * t), 0.9), (t) => 0.6 + 0.3 * Math.sin(PI2 * 0.19 * t + s * 0.1) + 0.1 * Math.sin(PI2 * 0.83 * t)), 286), { peak: 0.45 }),
  d('natureHowl', 'Howling wind', 'nature', 6, 'cold horror mountain ghost', () => wide((s) => mix([filter(noise(6, s, 'pink'), 'band', (t) => 620 + 240 * Math.sin(PI2 * 0.27 * t + s) + 60 * Math.sin(PI2 * 1.1 * t), 22), 0, 2], [filter(noise(6, s + 1, 'pink'), 'band', 330, 0.7), 0, 0.35]), 287), { peak: 0.5 }),
  d('natureWaves', 'Sea waves', 'nature', 9, 'ocean beach holiday calm', () => wide((s) => {
    const w = (t: number, o: number): number => Math.max(0, Math.sin((PI2 * (t + o)) / 4.5)) ** 1.7;
    return shape(filter(noise(9, s, 'pink'), 'low', (t) => 500 + 4300 * w(t, s % 3 ? 0 : 0.12), 0.6), (t) => 0.16 + 0.84 * w(t, 0.1));
  }, 288), { peak: 0.5 }),
  d('natureStream', 'Stream', 'nature', 7, 'river water brook flowing', () => mixWide([wide((s) => filter(noise(7, s, 'pink'), 'band', 1500, 0.6), 289), 0, 0.35], [scatter(7, 290, 420, (_, r) => [bubble(420 + 1500 * Math.abs(r()), 4 + 8 * Math.abs(r()), 0.05 + 0.05 * Math.abs(r())), 0.12 + 0.3 * Math.abs(r())])]), { peak: 0.45 }),
  d('natureFire', 'Campfire', 'nature', 7, 'fire crackle burn cosy', () => mixWide([wide((s) => shape(filter(noise(7, s, 'brown'), 'low', 420), (t) => 0.7 + 0.3 * Math.sin(PI2 * 1.7 * t + 2 * Math.sin(PI2 * 0.7 * t))), 291), 0, 0.5], [crackle(7, 292, 190, 900, 5200), 0, 0.9]), { peak: 0.5 }),
  d('natureCrickets', 'Crickets', 'nature', 6, 'night summer awkward silence', () => mixWide(...[[4300, 0.62, -0.6, 0], [4720, 0.71, 0.5, 0.23], [3980, 0.83, 0.1, 0.41]].map(([f, gap, place, off]): [Audio, number, number, number] => [make(6, (t) => { const p = (t + off!) % gap!; return p < 0.2 ? sine(f!, t) * Math.max(0, Math.sin(PI2 * 27 * p)) * Math.sin((Math.PI * p) / 0.2) : 0; }), 0, 0.5, place!])), { peak: 0.35 }),
  d('natureBirds', 'Birds', 'nature', 6, 'morning forest chirp garden', () => scatter(5.5, 293, 24, (_, r) => {
    const f = 2600 + 2200 * Math.abs(r());
    const n = 2 + Math.floor(Math.abs(r()) * 4);
    const up = r() > 0 ? 1.35 : 0.72;
    return [mix(...Array.from({ length: n }, (_x, k): [Mono, number, number] => [shape(tone(0.075, (t) => f * (1 + (up - 1) * (t / 0.075)) * (1 + 0.03 * sine(70, t))), swell(0.075, 0.4, 0.8, 1.2)), k * 0.105, 0.8])), 0.15 + 0.4 * Math.abs(r())];
  }), { peak: 0.45 }),
  d('natureDrips', 'Cave drips', 'nature', 5, 'water drop echo dungeon', () => room(scatter(4, 294, 9, (_, r) => [bubble(900 + 900 * Math.abs(r()), 7, 0.08), 0.8]), 1.6, 0.5, 0.35)),
  d('natureUnderwater', 'Underwater', 'nature', 6, 'sea dive bubbles deep', () => mixWide([wide((s) => filter(noise(6, s, 'brown'), 'low', (t) => 260 + 60 * Math.sin(PI2 * 0.4 * t)), 295), 0, 1], [scatter(6, 296, 46, (_, r) => [filter(bubble(180 + 420 * Math.abs(r()), 6, 0.13), 'low', 900), 0.5 * Math.abs(r())]), 0, 1]), { peak: 0.5 }),

  // ------------------------------ tension and horror
  d('tensionHeart', 'Heartbeat', 'tension', 4, 'nervous slow scared pulse', () => filter(mix(...[0, 1, 2, 3].flatMap((k): Array<[Mono, number, number]> => [[thump(0.3, 88, 46, 0.03, 0.06), 0.05 + k * 0.98, 1], [thump(0.3, 98, 52, 0.03, 0.05), 0.33 + k * 0.98, 0.7]])), 'low', 260), { carry: 0.85 }),
  d('tensionHeartFast', 'Fast heartbeat', 'tension', 3, 'panic chase afraid run', () => filter(mix(...[0, 1, 2, 3, 4, 5].flatMap((k): Array<[Mono, number, number]> => [[thump(0.2, 105, 52, 0.025, 0.045), 0.02 + k * 0.48, 1], [thump(0.2, 115, 58, 0.025, 0.04), 0.19 + k * 0.48, 0.7]])), 'low', 340), { carry: 0.65 }),
  d('tensionClock', 'Ticking clock', 'tension', 4, 'time waiting countdown', () => room(mix(...Array.from({ length: 8 }, (_, i): [Mono, number, number] => [struck(0.09, i % 2 ? [[1720, 0.011, 0.7], [3650, 0.006, 0.4]] : [[2150, 0.01, 0.8], [4480, 0.005, 0.5]]), 0.04 + i * 0.5, 1])), 0.3, 0.2)),
  d('tensionClockFast', 'Racing clock', 'tension', 3, 'time running out hurry timer', () => mix(...Array.from({ length: 24 }, (_, i): [Mono, number, number] => [struck(0.06, i % 2 ? [[1900, 0.008, 0.7], [4100, 0.004, 0.4]] : [[2400, 0.008, 0.8], [5100, 0.004, 0.5]]), i * 0.124, 0.5 + i * 0.02]))),
  d('tensionDrone', 'Dark drone', 'tension', 7, 'low scary background suspense', () => wide((s) => shape(filter(mix([saws(7, 41.2, s, 0.008)], [saws(7, 61.9, s + 1, 0.006), 0, 0.6], [noise(7, s + 2, 'brown'), 0, 0.4]), 'low', (t) => 240 + 130 * Math.sin(PI2 * 0.17 * t + s)), (t) => Math.min(1, t / 1.5) * Math.min(1, (7 - t) / 1.5)), 300), { peak: 0.5, carry: 0.4 }),
  d('tensionStinger', 'Scare', 'tension', 1.41, 'jump scare horror sudden scream', () => room(mix(...[74, 75, 80, 81, 86].map((n, i): [Mono, number, number] => [shape(tone(1.2, (t) => midi(n) * (1 + 0.01 * sine(8 + i, t)), 'saw', i * 0.17), hit(0.004, 0.4)), 0, 0.25]), [burst(0.3, 303, 2500, 0.05), 0, 1], [thump(0.8, 120, 36, 0.05, 0.25), 0, 1]), 0.9, 0.33, 0.35)),
  d('tensionShriek', 'Stabbing strings', 'tension', 2, 'psycho violin horror knife', () => mix(...[0, 0.42, 0.84, 1.26].map((t, k): [Mono, number, number] => [mix(...[88, 89, 95].map((n, i): [Mono, number, number] => [shape(filter(tone(0.36, (x) => midi(n) * (1 + 0.05 * Math.exp(-x * 40)), 'saw', i * 0.3), 'high', 900), (x) => Math.min(1, x * 90) * Math.exp(-x * 7)), 0, 0.35]), [burst(0.05, 304 + k, 5200, 0.012), 0, 0.3]), t, 1]))),
  d('tensionPulse', 'Suspense pulse', 'tension', 4, 'thriller low beat waiting', () => mix(...Array.from({ length: 8 }, (_, i): [Mono, number, number] => [shape(filter(tone(0.4, midi(33), 'saw'), 'low', (t) => 130 + 900 * Math.exp(-t * 14), 1.8), hit(0.004, 0.12)), i * 0.5, i % 4 ? 0.75 : 1]))),
  d('tensionToll', 'Church bell', 'tension', 5, 'funeral toll midnight tower', () => room(bell(4.4, 196, 1.6, 1.6), 1.2, 0.35, 0.4)),
  d('tensionWhisper', 'Ghost breath', 'tension', 2.4, 'horror whisper creepy air', () => pan(shape(mix([filter(noise(2.4, 310), 'band', (t) => 1100 + 500 * Math.sin(PI2 * 0.8 * t), 6)], [filter(noise(2.4, 311), 'band', (t) => 2600 + 700 * Math.sin(PI2 * 1.1 * t), 7), 0, 0.7]), swell(2.4, 0.45, 1.3, 1.6)), (t) => Math.sin(PI2 * 0.4 * t) * 0.9)),
  d('tensionCreak', 'Creaking door', 'tension', 1.9, 'old haunted hinge horror', () => {
    const r = rng(312);
    let p = 0;
    let v = 0;
    return room(filter(make(1.9, (t) => {
      p += (38 + 60 * swell(1.9, 0.55, 1, 1)(t) + 9 * r()) / 48000;
      if (p >= 1) {
        p -= 1;
        v = 1;
      } else v *= 0.985;
      return v * swell(1.9, 0.5, 0.5, 0.7)(t);
    }), 'band', (t) => 820 + 640 * Math.sin((Math.PI * t) / 1.9), 7), 0.5, 0.3, 0.4);
  }),
  d('tensionLow', 'Doom notes', 'tension', 2.6, 'dun dun dun dramatic reveal', () => room(mix(...[[43, 0, 0.35], [43, 0.4, 0.35], [38, 0.8, 1.3]].map(([n, t, len], i): [Mono, number, number] => [brass(len!, [n!, n! + 12, n! + 6], 313 + i, (x) => 500 + 2300 * Math.exp(-x * 3), (x) => Math.min(1, x * 50) * Math.exp(-x * (i === 2 ? 1.8 : 3.5))), t!, 1])), 0.6, 0.3)),

  // ------------------------------ camera and film
  d('cameraShutter', 'Camera shutter', 'camera', 0.18, 'photo picture snap click', () => mix([burst(0.05, 320, 2400, 0.006)], [clang(0.08, 321, 1500, { n: 8, decay: 0.01 }), 0, 0.5], [burst(0.06, 322, 1800, 0.008), 0.095, 0.9], [clang(0.08, 323, 1150, { n: 8, decay: 0.012 }), 0.095, 0.5]), { soft: 0.8 }),
  d('cameraBurst', 'Photo burst', 'camera', 1.1, 'paparazzi many photos fast', () => mix(...Array.from({ length: 9 }, (_, i): [Mono, number, number] => [mix([burst(0.04, 330 + i, 2500, 0.005)], [burst(0.04, 340 + i, 1700, 0.006), 0.045, 0.8]), i * 0.112, 0.9]))),
  d('cameraPhone', 'Phone camera', 'camera', 0.2, 'selfie screenshot capture', () => mix([shape(filter(noise(0.06, 350), 'band', slide(2500, 5500, 0.06), 1.6), hit(0.002, 0.014))], [struck(0.06, [[1850, 0.009, 0.5]]), 0.075, 0.9], [shape(filter(noise(0.08, 351), 'band', slide(5000, 2200, 0.08), 1.6), hit(0.002, 0.018)), 0.08, 0.8])),
  d('cameraFocus', 'Focus beep', 'camera', 0.23, 'autofocus lock camera', () => mix([shape(tone(0.07, 2050), (t) => (t < 0.06 ? 0.7 : 0))], [shape(tone(0.07, 2050), (t) => (t < 0.06 ? 0.7 : 0)), 0.12])),
  d('cameraFlash', 'Flash charging', 'camera', 1.6, 'old photo flash whine pop', () => mix([burst(0.08, 352, 2600, 0.012), 0, 1.6], [shape(tone(1.5, slide(2400, 9500, 1.5, 0.6)), (t) => 0.22 * Math.min(1, t * 6) * (1 - t / 1.5) ** 0.4), 0.06])),
  d('cameraFilm', 'Film projector', 'camera', 4, 'old cinema reel movie rattle', () => mix(...Array.from({ length: 63 }, (_, i): [Mono, number, number] => [mix([burst(0.03, 360 + (i % 5), 1500 + (i % 3) * 250, 0.005)], [struck(0.05, [[190, 0.012, 0.5]])]), i * 0.0625, i % 4 ? 0.6 : 0.85]), [filter(noise(4, 366, 'pink'), 'band', 700, 0.6), 0, 0.12]), { peak: 0.5 }),
  d('cameraRewind', 'Tape rewind', 'camera', 1.6, 'go back fast vhs flashback', () => shape(mix([filter(tone(1.6, (t) => 700 + 900 * (t / 1.6) + 260 * Math.sign(sine(17, t)), 'saw'), 'band', 2300, 1), 0, 0.6], [filter(noise(1.6, 367), 'band', 3600, 0.9), 0, 0.6]), (t) => Math.min(1, t * 8) * (0.7 + 0.3 * sine(31, t)) * (t < 1.5 ? 1 : Math.max(0, (1.6 - t) * 10)))),
  d('cameraRecord', 'Recording starts', 'camera', 0.46, 'rec beep video start', () => mix([shape(tone(0.12, 1320), (t) => (t < 0.11 ? 0.7 : 0))], [shape(tone(0.26, 1760), (t) => (t < 0.24 ? 0.7 : 0)), 0.17])),
  d('cameraClapper', 'Clapperboard', 'camera', 0.32, 'action take scene movie slate', () => room(mix([struck(0.12, [[980, 0.014, 0.9], [2240, 0.008, 0.6], [3700, 0.004, 0.4]])], [burst(0.04, 368, 2700, 0.004), 0, 1]), 0.35, 0.28, 0.3)),
  d('cameraZoom', 'Lens zoom', 'camera', 0.9, 'motor zoom in camera', () => shape(filter(mix([tone(0.9, (t) => 310 + 40 * Math.min(1, t * 6), 'saw')], [tone(0.9, (t) => 623 + 80 * Math.min(1, t * 6), 'tri'), 0, 0.5], [noise(0.9, 369, 'pink'), 0, 0.3]), 'band', 1300, 0.9), (t) => Math.min(1, t * 14) * Math.min(1, (0.9 - t) * 14)), { peak: 0.5 }),

  // ------------------------------ everyday
  d('lifeKnock', 'Knock on the door', 'life', 0.78, 'door someone there wood', () => room(mix(...[0.02, 0.24, 0.45].map((t, i): [Mono, number, number] => [mix([struck(0.2, [[165, 0.03, 0.9], [330, 0.022, 0.6], [610, 0.012, 0.4]])], [burst(0.04, 380 + i, 1300, 0.006), 0, 0.5]), t, 1])), 0.35, 0.22, 0.4)),
  d('lifeDoorbell', 'Doorbell', 'life', 2, 'ding dong visitor home', () => mix([bell(1.6, 659, 0.42, 0.4)], [bell(1.5, 523, 0.5, 0.4), 0.5])),
  d('lifePhone', 'Old phone ringing', 'life', 2.6, 'telephone call ring', () => shape(mix([clang(2.6, 385, 1180, { n: 8, spread: 0.6, decay: 6, bright: 0.8 })], [clang(2.6, 386, 1420, { n: 8, spread: 0.6, decay: 6, bright: 0.8 }), 0, 0.8]), (t) => ((t < 0.9 || (t > 1.2 && t < 2.1)) ? 0.35 + 0.65 * Math.abs(sine(11, t)) : Math.exp(-(t <= 1.2 ? t - 0.9 : t - 2.1) * 12) * 0.5))),
  d('lifeRingtone', 'Phone ringtone', 'life', 2.4, 'mobile call incoming', () => tune([76, 79, 83, 79, 84, 83, 79, 76, 79, 83, 79, 84], 0.17, (f) => bar(0.4, f, 0.11, 0.3))),
  d('lifeVibrate', 'Phone vibrating', 'life', 1.5, 'buzz silent mode', () => shape(filter(drive(tone(1.5, 168, 'saw'), 2), 'band', 380, 0.9), (t) => (t % 0.85 < 0.5 ? Math.min(1, (t % 0.85) * 50) * (0.8 + 0.2 * sine(38, t)) : 0))),
  d('lifeAlarm', 'Alarm clock', 'life', 2, 'wake up morning beep', () => shape(tone(2, 1950, 'square'), (t) => (t % 0.5 < 0.36 && (t % 0.5) % 0.12 < 0.075 ? 0.6 : 0)), { peak: 0.5 }),
  d('lifeCash', 'Cash register', 'life', 1.4, 'money sale ka-ching sold buy', () => mix([burst(0.05, 390, 1700, 0.009)], [clang(0.15, 391, 700, { n: 9, decay: 0.02 }), 0, 0.7], [mix([bell(1.15, 2637, 0.38, 0.1)], [bell(1.15, 3136, 0.32, 0.1), 0, 0.6]), 0.14, 0.9], [clang(0.3, 392, 520, { n: 12, decay: 0.045 }), 0.2, 0.5])),
  d('lifeCoins', 'Coins dropping', 'life', 1.3, 'money pay change', () => scatter(0.95, 393, 13, (i, r) => [clang(0.35, 394 + i, 3100 + 1500 * Math.abs(r()), { n: 7, spread: 0.42, decay: 0.09 }), 0.3 + 0.5 * Math.abs(r())], (p) => p ** 1.3)),
  d('lifeSteps', 'Footsteps', 'life', 2.6, 'walk shoes floor', () => room(mixWide(...[0.05, 0.6, 1.14, 1.69, 2.22].map((t, i): [Audio, number, number, number] => [mix([struck(0.1, [[210 + (i % 2) * 25, 0.016, 0.9], [560, 0.008, 0.4]])], [burst(0.05, 400 + i, 1600, 0.007), 0, 0.6], [burst(0.08, 410 + i, 900, 0.014, 'low'), 0.07, 0.5]), t, 1, i % 2 ? 0.2 : -0.2])), 0.4, 0.25)),
  d('lifeSiren', 'Police siren', 'life', 4, 'emergency cop ambulance chase', () => room(filter(tone(4, (t) => 640 + 330 * Math.sin(PI2 * 0.42 * t - 1.4) + 0 * t, 'saw'), 'band', 1150, 0.8), 0.6, 0.25), { peak: 0.5 }),
  d('lifeHorn', 'Car horn', 'life', 0.9, 'beep traffic angry', () => filter(shape(mix([tone(0.9, 415, 'saw')], [tone(0.9, 523, 'saw'), 0, 0.9]), (t) => ((t < 0.2 || (t > 0.32 && t < 0.82)) ? 1 : 0)), 'band', 1300, 0.7)),
  d('lifeEngine', 'Engine start', 'life', 3, 'car ignition drive', () => {
    const rpm = (t: number): number => (t < 1 ? 9 : t < 1.5 ? 9 + 120 * (t - 1) : 69 - 34 * Math.min(1, (t - 1.5) / 0.6));
    let p = 0;
    const r = rng(420);
    return filter(drive(make(3, (t) => {
      p += rpm(t) / 48000;
      const q = p % 1;
      return (Math.exp(-q * (t < 1 ? 5 : 9)) * (0.7 + 0.3 * r()) + r() * 0.08) * (t < 1 ? 0.45 : 1);
    }), 2), 'low', (t) => (t < 1 ? 900 : 480 + 900 * Math.exp(-(t - 1) * 2)), 1);
  }),
  d('lifePour', 'Pouring a drink', 'life', 2.6, 'water glass fill', () => mixWide([wide((s) => shape(filter(noise(2.6, s, 'pink'), 'band', slide(900, 2300, 2.6), 2.2), swell(2.6, 0.4, 0.4, 0.6)), 421), 0, 0.5], [scatter(2.3, 422, 130, (i, r) => [bubble((420 + i * 5) * (1 + 0.5 * Math.abs(r())), 6, 0.06), 0.3 + 0.3 * Math.abs(r())]), 0, 0.9])),
  d('lifeZip', 'Zipper', 'life', 0.5, 'zip bag jacket close', () => {
    const n = noise(0.5, 423);
    let p = 0;
    return filter(make(0.5, (t, i) => {
      p += slide(110, 260, 0.5)(t) / 48000;
      return n[i]! * Math.exp(-(p % 1) * 6) * swell(0.5, 0.7, 0.5, 0.6)(t);
    }), 'band', slide(2400, 5200, 0.5), 1.3);
  }),
  d('lifeMicrowave', 'Microwave done', 'life', 2.3, 'kitchen beep ready food', () => mix(...[0, 0.75, 1.5].map((t): [Mono, number, number] => [shape(tone(0.5, 2000, 'tri'), (x) => (x < 0.45 ? 0.7 : 0)), t, 1])), { peak: 0.5 }),
  d('lifeSchool', 'School bell', 'life', 2.6, 'class break ring', () => shape(clang(2.6, 424, 880, { n: 12, spread: 0.55, decay: 5, bright: 0.88 }), (t) => (t < 1.9 ? 0.4 + 0.6 * Math.abs(sine(13.5, t)) : 0.7 * Math.exp(-(t - 1.9) * 7)))),
  d('lifePaper', 'Crumpled paper', 'life', 0.9, 'throw away crush bad idea', () => crackle(0.8, 425, 150, 1500, 6500)),
  d('lifeTrain', 'Train horn', 'life', 2.4, 'railway loud travel', () => room(shape(filter(mix(...[311, 370, 415, 494].map((f, i): [Mono, number, number] => [saws(1.9, f, 426 + i, 0.003), 0, 0.5])), 'low', 2200), (t) => Math.min(1, t * 9) * Math.min(1, (1.9 - t) * 6)), 0.8, 0.3)),

  // ------------------------------ magic
  d('magicSparkle', 'Sparkle', 'magic', 1.4, 'shine glitter star clean', () => scatter(0.9, 440, 26, (_, r) => [chime(0.5, 2600 + 4200 * Math.abs(r()), 0.12), 0.35])),
  d('magicWand', 'Magic wand', 'magic', 1.5, 'spell fairy wish', () => mixWide(...[84, 86, 88, 91, 93, 96, 98, 100, 103].map((n, i): [Audio, number, number, number] => [chime(0.8, midi(n), 0.2), i * 0.055, 0.7, -0.8 + i * 0.2]))),
  d('magicReveal', 'Magic reveal', 'magic', 2.4, 'ta da appear wow surprise', () => room(mixWide([wide((s) => shape(filter(noise(0.5, s), 'band', slide(900, 7500, 0.5), 1.6), (t) => (t / 0.5) ** 2), 441), 0, 0.5], [mix(...[72, 76, 79, 84, 88].map((n): [Mono, number, number] => [chime(1.5, midi(n), 0.5), 0.5, 0.45]))]), 0.9, 0.35)),
  d('magicHeal', 'Healing', 'magic', 1.8, 'restore health soft glow', () => room(mix(...[72, 79, 84, 91].map((n, i): [Mono, number, number] => [shape(tone(1.2, (t) => midi(n) * (1 + 0.006 * sine(6, t))), swell(1.2, 0.3, 1, 1.8)), i * 0.13, 0.5])), 0.7, 0.4)),
  d('magicSpell', 'Spell cast', 'magic', 1.2, 'wizard fantasy shoot', () => mixWide([wide((s) => shape(filter(noise(0.8, s, 'pink'), 'band', (t) => 600 + 4200 * Math.exp(-t * 5), 3), hit(0.02, 0.2)), 442), 0, 1], [shape(tone(0.9, (t) => 380 + 900 * Math.exp(-t * 4) + 70 * sine(18, t)), hit(0.01, 0.2)), 0, 0.5], [scatter(0.9, 443, 14, (_, r) => [chime(0.4, 2500 + 2800 * Math.abs(r()), 0.09), 0.2]), 0.1])),
  d('magicPortal', 'Portal', 'magic', 3, 'open dimension swirl sci-fi', () => pan(shape(mix([filter(saws(3, (t) => 65 + 8 * sine(0.7, t), 444, 0.02), 'band', (t) => 500 + 380 * Math.sin(PI2 * 2.1 * t), 3)], [filter(noise(3, 445, 'pink'), 'band', (t) => 1300 + 800 * Math.sin(PI2 * 2.1 * t), 3), 0, 0.9]), swell(3, 0.4, 1, 1.4)), (t) => Math.sin(PI2 * 1.05 * t))),
  d('magicTwinkle', 'Twinkle', 'magic', 0.8, 'star small cute shine', () => tune([96, 103, 100, 108], 0.07, (f) => chime(0.5, f, 0.11))),
  d('magicChoir', 'Heavenly light', 'magic', 3, 'angel choir holy ahh glory', () => room(mix(...[60, 64, 67, 72, 76].map((n, i): [Mono, number, number] => {
    const v = tone(2.6, (t) => midi(n) * (1 + 0.007 * sine(5 + i * 0.3, t)), 'saw', i * 0.21);
    return [shape(mix([filter(v, 'band', 800, 7)], [filter(v, 'band', 1150, 8), 0, 0.7], [filter(v, 'band', 2900, 8), 0, 0.2]), swell(2.6, 0.35, 0.8, 1.2)), 0, 0.4];
  })), 1.3, 0.5, 0.35)),
  d('magicVanish', 'Vanish', 'magic', 0.9, 'disappear poof smoke gone', () => mixWide([wide((s) => shape(filter(noise(0.7, s, 'pink'), 'low', slide(3800, 400, 0.6)), hit(0.012, 0.13)), 446), 0, 1], [scatter(0.7, 447, 10, (_, r) => [chime(0.3, 3000 + 2500 * Math.abs(r()), 0.07), 0.12]), 0.08])),
];

const BY_ID = new Map(CATALOGUE.map((e) => [e.id, e]));
export const catalogued = (id: string): EffectDef | null => BY_ID.get(id) ?? null;

/** An effect ready to use, at its proper length and loudness. */
export const makeEffect = (e: EffectDef): Audio => finish(e.carry ? carry(e.make(), e.carry) : e.make(), e.seconds, e.peak ?? 0.7, e.soft ?? 0);
