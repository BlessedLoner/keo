import fs from 'node:fs';
import type { MadeMusic } from '../../shared/studioSoundPlan';
import { carry, drive, filter, hit, make, mix, noise, pan, RATE, rng, room, shape, size, slide, struck, swell, tone, wavBytes, wide, type Audio, type Mono, type Stereo, isStereo } from './synth';

/**
 * Keo's own background music: composed and played in code for one video, so it costs nothing, needs
 * no licence, opens when the video's hook is over and really ends when the video ends. Everything is
 * seeded: the same video and seed give the same piece.
 *
 * It is written to sit under a voice: little melody, nothing busy between 1.5 and 4 kHz.
 */

export interface ScoreOptions {
  kind: MadeMusic;
  /** How long the piece is, to the last sound. */
  seconds: number;
  seed?: number;
  /** When it should open up (the end of the hook, a big reveal), in seconds. */
  drop?: number | null;
}
export interface Score {
  sound: Stereo;
  bpm: number;
  /** When the full music comes in, and when the last chord is struck. */
  drop: number;
  end: number;
}

const hz = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);

// ---------------------------------------------------------------- instruments

/** Lets go of a note at its end instead of stopping dead. */
const release = (x: Mono, seconds: number, fall: number): Mono => shape(x, (t) => (t < seconds - fall ? 1 : Math.max(0, (seconds - t) / fall)));

const DRUMS = {
  kickSoft: () => mix([shape(tone(0.34, (t) => 46 + 62 * Math.exp(-t / 0.03)), hit(0.003, 0.11))], [shape(filter(noise(0.02, 3), 'low', 1800), hit(0.0005, 0.004)), 0, 0.16]),
  kick: () => drive(mix([shape(tone(0.36, (t) => 48 + 120 * Math.exp(-t / 0.022)), hit(0.0015, 0.12))], [shape(filter(noise(0.02, 4), 'band', 3200), hit(0.0003, 0.003)), 0, 0.22]), 1.5),
  snare: () => mix([shape(filter(noise(0.24, 5), 'band', 1900, 0.6), hit(0.001, 0.055)), 0, 0.9], [shape(filter(noise(0.2, 6), 'high', 5200), hit(0.001, 0.04)), 0, 0.28], [shape(tone(0.14, slide(230, 178, 0.05)), hit(0.001, 0.04)), 0, 0.55]),
  clap: () => mix(...[0, 0.011, 0.023].map((at, i): [Mono, number, number] => [shape(filter(noise(i === 2 ? 0.22 : 0.012, 7 + i), 'band', 1350, 1), hit(0.0006, i === 2 ? 0.05 : 0.005)), at, i === 2 ? 1 : 0.7])),
  rim: () => mix([struck(0.09, [[1720, 0.012, 0.7], [2460, 0.008, 0.4], [510, 0.018, 0.6]], 0.0004)], [shape(filter(noise(0.02, 11), 'band', 3600), hit(0.0003, 0.003)), 0, 0.3]),
  snap: () => mix([shape(filter(noise(0.09, 12), 'band', 2300, 2.4), hit(0.0006, 0.013))], [struck(0.07, [[1480, 0.012, 0.5]], 0.0004), 0, 0.6]),
  hat: () => shape(filter(noise(0.08, 13), 'high', 7800, 0.9), hit(0.0006, 0.016)),
  hatOpen: () => shape(filter(noise(0.32, 14), 'high', 7200, 0.9), hit(0.001, 0.085)),
  shaker: () => shape(filter(filter(noise(0.1, 15), 'band', 6200, 0.8), 'high', 3600), swell(0.1, 0.34, 1.3, 2)),
  congaLow: () => mix([struck(0.34, [[196, 0.09, 1], [312, 0.045, 0.35], [548, 0.02, 0.18]], 0.0012)], [shape(filter(noise(0.02, 16), 'band', 1300), hit(0.0004, 0.004)), 0, 0.3]),
  congaHigh: () => mix([struck(0.26, [[294, 0.065, 1], [468, 0.03, 0.35], [822, 0.014, 0.18]], 0.001)], [shape(filter(noise(0.02, 17), 'band', 1900), hit(0.0004, 0.004)), 0, 0.35]),
  taiko: () => drive(mix([shape(tone(1.1, (t) => 52 + 46 * Math.exp(-t / 0.05)), hit(0.003, 0.32))], [shape(filter(noise(0.4, 18, 'pink'), 'low', 420), hit(0.002, 0.07)), 0, 0.7]), 1.3),
  tick: () => shape(filter(noise(0.03, 19), 'band', 5200, 2), hit(0.0004, 0.006)),
  crash: () => shape(filter(noise(2.2, 20), 'high', 4600, 0.6), hit(0.003, 0.55)),
  /** Rises into the next part. */
  lift: () => shape(filter(noise(1.6, 21), 'band', slide(700, 6500, 1.6, 1.5), 0.9), (t) => Math.pow(Math.min(1, t / 1.6), 2.2)),
} as const;
type Drum = keyof typeof DRUMS;

/** Electric piano: soft bells over a warm tone. */
const keys = (n: number, s: number, v: number): Mono => {
  const f = hz(n);
  const w = 2 * Math.PI * f;
  return release(make(s, (t) => (Math.sin(w * t + (0.5 + 1.1 * v) * Math.exp(-t / 0.35) * Math.sin(w * t)) + 0.16 * v * Math.sin(w * 7 * t) * Math.exp(-t / 0.06)) * Math.min(1, t / 0.004) * Math.exp(-t / 1.5)), s, 0.09);
};
const piano = (n: number, s: number, v: number): Mono => {
  const f = hz(n);
  const long = 1.5 * Math.pow(2, (60 - n) / 24);
  const modes = Array.from({ length: 9 }, (_, i): [number, number, number] => {
    const k = i + 1;
    return [f * k * Math.sqrt(1 + 0.0004 * k * k), long / (1 + 0.42 * i), Math.pow(k, -1.25 - (1 - v) * 0.9)];
  });
  return release(mix([struck(s, modes, 0.002)], [shape(filter(noise(0.03, 31 + n), 'low', 900), hit(0.001, 0.007)), 0, 0.16]), s, 0.1);
};
/** A muted guitar. */
const muted = (n: number, s: number): Mono => {
  const f = hz(n);
  return struck(s, Array.from({ length: 7 }, (_, i): [number, number, number] => [f * (i + 1), 0.16 / (1 + 0.5 * i), (Math.sin((i + 1) * 0.85) + 0.25) / Math.pow(i + 1, 0.75)]), 0.0015);
};
const marimba = (n: number, s: number): Mono => struck(s, [[hz(n), 0.24, 1], [hz(n) * 3.93, 0.05, 0.28], [hz(n) * 9.5, 0.018, 0.09]], 0.001);
const pizzicato = (n: number, s: number): Mono => {
  const f = hz(n);
  return filter(struck(s, [1, 2, 3, 4, 5].map((k): [number, number, number] => [f * k, 0.13 / Math.sqrt(k), 1 / Math.pow(k, 1.1)]), 0.0025), 'low', 2600);
};
const bell = (n: number, s: number): Mono => {
  const w = 2 * Math.PI * hz(n);
  return release(make(s, (t) => Math.sin(w * t + 1.5 * Math.exp(-t / 0.4) * Math.sin(w * 3.01 * t)) * Math.min(1, t / 0.002) * Math.exp(-t / 0.75)), s, 0.12);
};
const arp = (n: number, s: number): Mono => shape(filter(mix([tone(s, hz(n), 'saw'), 0, 0.6], [tone(s, hz(n) * 1.004, 'square', 0.3), 0, 0.35]), 'low', (t) => 420 + 2100 * Math.exp(-t / 0.07), 1.3), hit(0.003, 0.13));
const bass = (n: number, s: number): Mono => release(shape(drive(filter(mix([tone(s, hz(n)), 0, 1], [tone(s, hz(n), 'saw', 0.25), 0, 0.35]), 'low', (t) => 260 + 520 * Math.exp(-t / 0.09), 0.9), 1.4), hit(0.005, 0.8)), s, 0.04);
const sub = (n: number, s: number): Mono => release(shape(drive(tone(s, (t) => hz(n) * (1 + 1.1 * Math.exp(-t / 0.018))), 2), hit(0.002, 0.75)), s, 0.06);
/** The log drum of amapiano: a wooden knock that turns into a deep, bending bass. */
const log = (n: number, s: number): Mono => release(shape(filter(drive(mix([tone(s, (t) => hz(n) * (1 + 0.55 * Math.exp(-t / 0.028)))], [tone(s, (t) => hz(n) * 2 * (1 + 0.4 * Math.exp(-t / 0.02)), 'tri'), 0, 0.3]), 2.4), 'low', 1150, 0.8), hit(0.002, 0.3)), s, 0.05);
const strings = (n: number, s: number): Mono => shape(filter(mix([tone(s, hz(n), 'saw'), 0, 0.5], [tone(s, hz(n) * 1.006, 'saw', 0.4), 0, 0.5]), 'low', 1500, 0.7), (t) => Math.min(1, t / 0.025) * Math.exp(-t / 0.17));
function pad(notes: number[], s: number, bright: number): Stereo {
  const side = (seed: number): Mono => {
    const r = rng(seed);
    const all = mix(...notes.flatMap((n) => [-1, 0, 1].map((d): [Mono, number, number] => [tone(s, hz(n) * (1 + d * 0.0035 + r() * 0.0012), 'saw', Math.abs(r())), 0, 1 / (3 * Math.sqrt(notes.length))])));
    return filter(all, 'low', (t) => bright * (0.75 + 0.35 * Math.sin((Math.PI * t) / s)), 0.6);
  };
  const env = (t: number) => Math.min(1, t / Math.min(0.7, s * 0.3)) * Math.min(1, Math.max(0, (s - t) / Math.min(0.7, s * 0.3)));
  const [l, r] = wide(side, notes[0]! + 71);
  return [shape(l, env), shape(r, env)];
}

// ---------------------------------------------------------------- the piece

type Bus = 'drums' | 'bass' | 'chords' | 'tune' | 'air';
interface Bed {
  bpm: number;
  /** Where the key can sit (MIDI). */
  keys: number[];
  /** Four chords: the bass note, then the others, from the key. */
  chords: number[][];
  /** The notes a tune may use, from the key. */
  scale: number[];
  /** How late the second of each pair of sixteenths comes (0–0.6). */
  swing: number;
  /** How loud each group of instruments is against the others, in dB. */
  level: Record<Bus, number>;
  /** How much the kick pushes the rest down, 0–1. */
  pump: number;
  hall: number;
  /** Plays one bar. */
  bar: (b: Bar) => void;
}
interface Bar {
  /** The bar's number, and how far into its part it is. */
  n: number;
  part: 'intro' | 'main' | 'break';
  /** The last bar before a new part (a fill belongs here). */
  turn: boolean;
  /** Full: with the tune and every layer. */
  full: boolean;
  root: number;
  chord: number[];
  beat: number;
  drum: (d: Drum, step: number, gain?: number, place?: number) => void;
  note: (bus: Bus, name: string, make: () => Audio, step: number, gain?: number, place?: number) => void;
  tune: Array<{ step: number; long: number; note: number }>;
  rand: () => number;
}

const each = (steps: string, f: (step: number, loud: number) => void): void => [...steps].forEach((c, i) => c !== '.' && f(i, c === 'X' ? 1 : c === 'x' ? 0.62 : 0.34));
const MINOR = [0, 3, 5, 7, 10];
const MAJOR = [0, 2, 4, 7, 9];

const BEDS: Record<MadeMusic, Bed> = {
  lofi: {
    bpm: 80, keys: [53, 55, 51], scale: MAJOR, swing: 0.32, pump: 0.25, hall: 0.9,
    chords: [[-10, 9, 12, 16, 19 - 7], [-5, 5, 11, 14, 16], [-12, 4, 7, 11, 14], [-3, 7, 12, 16, 19 - 12]],
    level: { drums: -1, bass: -3, chords: -2, tune: -9, air: -17 },
    bar(b) {
      b.chord.slice(1).forEach((n, i) => b.note('chords', `k${n}`, () => pan(keys(n, b.beat * 3.4, 0.5), -0.3 + i * 0.2), 0, 0.9, 0));
      if (b.n % 2 === 1) b.chord.slice(2).forEach((n) => b.note('chords', `kk${n}`, () => keys(n, b.beat * 0.9, 0.4), 10, 0.5));
      b.note('bass', `b${b.chord[0]}`, () => bass(b.chord[0]!, b.beat * 1.6), 0);
      b.note('bass', `bs${b.chord[0]}`, () => bass(b.chord[0]!, b.beat * 0.8), 10, 0.75);
      if (b.part !== 'main') return;
      each(b.turn ? 'X.....x...X.x...' : 'X......x..X.....', (s, v) => b.drum('kickSoft', s, v));
      each('....X.......X...', (s, v) => { b.drum('rim', s, v * 0.7); b.drum('snare', s, v * 0.4); });
      each('x.o.x.o.x.o.x.oo', (s, v) => b.drum('hat', s, v * 0.5, 0.25));
      if (b.full) b.tune.forEach((t) => b.note('tune', `t${t.note}`, () => keys(t.note + 12, b.beat * 1.4, 0.8), t.step, 0.8, 0.2));
    },
  },
  afrobeats: {
    bpm: 104, keys: [57, 54, 55], scale: MINOR, swing: 0.12, pump: 0.3, hall: 0.8,
    chords: [[-12, 0, 3, 7, 10], [-16, -4, 0, 3, 7], [-9, -2, 3, 7, 10], [-14, -2, 2, 5, 10]],
    level: { drums: 0, bass: -2, chords: -6, tune: -8, air: -18 },
    bar(b) {
      const stab = b.part === 'main' ? '...X..x...X..x..' : '...X......x.....';
      each(stab, (s, v) => b.chord.slice(1).forEach((n, i) => b.note('chords', `m${n + 12}`, () => pan(mix([muted(n + 12, 0.5)], [keys(n + 12, 0.28, 0.3), 0, 0.35]), -0.35 + i * 0.22), s, v)));
      if (b.part === 'intro') { each('x.o.x.o.x.o.x.o.', (s, v) => b.drum('shaker', s, v * 0.7, -0.3)); return; }
      each(b.part === 'break' ? 'X...............' : 'X.....X.x..X....', (s, v) => b.note('bass', `b${b.chord[0]}`, () => bass(b.chord[0]!, b.beat * 0.85), s, v));
      if (b.part === 'main') {
        each('X...X...X...X...', (s, v) => b.drum('kick', s, v * 0.95));
        each('...X..X....X..x.', (s, v) => b.drum('rim', s, v * 0.7, 0.2));
        each(b.turn ? '....x..x..x.xxxx' : '.......x......xo', (s, v) => b.drum(s % 3 ? 'congaHigh' : 'congaLow', s, v * 0.7, -0.35));
        each('..........x.....', (s, v) => b.drum('hatOpen', s, v * 0.35, 0.3));
      }
      each('xoXoxoXoxoXoxoXo', (s, v) => b.drum('shaker', s, v * 0.75, -0.3));
      if (b.full || b.part === 'break') b.tune.forEach((t) => b.note('tune', `t${t.note}`, () => marimba(t.note + 12, 0.7), t.step, 0.9, 0.25));
    },
  },
  amapiano: {
    bpm: 112, keys: [57, 53, 55], scale: MINOR, swing: 0.16, pump: 0.25, hall: 1,
    chords: [[-12, 3, 7, 10, 14], [-7, 0, 5, 8, 15 - 0], [-14, 2, 5, 10, 12], [-9, 3, 7, 10, 12]],
    level: { drums: -2, bass: 0, chords: -5, tune: -10, air: -16 },
    bar(b) {
      each(b.n % 2 ? '..X...x...X.....' : 'X.....x.....X...', (s, v) => b.chord.slice(1).forEach((n, i) => b.note('chords', `p${n}`, () => pan(piano(n, b.beat * 1.7, 0.45), -0.3 + i * 0.2), s, v * 0.9)));
      if (b.n % 2 === 0) b.note('air', `pad${b.chord[0]}`, () => pad(b.chord.slice(1, 4), b.beat * 8, 900), 0);
      each('xoXoxoXoxoXoxoXo', (s, v) => b.drum('shaker', s, v * 0.9, 0.25));
      if (b.part === 'intro') return;
      each('X...X...X...X...', (s, v) => b.drum('kickSoft', s, v * (b.part === 'main' ? 0.75 : 0.45)));
      if (b.part === 'main') {
        const line = b.turn ? '..X..X..X.X.XxXx' : b.n % 2 ? '..X..x.X..X..X..' : '...X..X...X.x...';
        each(line, (s, v) => { const n = b.chord[0]! + (s === 13 || s === 5 ? 7 : 0) + 12; b.note('bass', `l${n}`, () => log(n - 12, b.beat * 0.95), s, v); });
        each('....x..x....x..x', (s, v) => b.drum('rim', s, v * 0.6, -0.25));
        each('..x...x...x...x.', (s, v) => b.drum('hatOpen', s, v * 0.28, 0.3));
      }
      if (b.full || b.part === 'break') b.tune.forEach((t) => b.note('tune', `t${t.note}`, () => keys(t.note + 12, b.beat * 0.9, 0.9), t.step, 0.8, 0.3));
    },
  },
  trap: {
    bpm: 142, keys: [54, 52, 57], scale: MINOR, swing: 0, pump: 0.35, hall: 1.4,
    chords: [[-24, 0, 3, 7], [-24, 0, 3, 7], [-28, -4, 0, 3], [-17, -5, 2, 5]],
    level: { drums: -1, bass: 0, chords: -8, tune: -6, air: -14 },
    bar(b) {
      if (b.n % 2 === 0) b.note('air', `pad${b.chord[0]}${b.chord[2]}`, () => pad(b.chord.slice(1), b.beat * 8, 700), 0);
      b.tune.forEach((t) => b.note('tune', `t${t.note}`, () => bell(t.note + 12, b.beat * 2), t.step, 0.8, t.step % 4 ? 0.25 : -0.2));
      if (b.part === 'intro') return;
      each(b.n % 2 ? 'X.....X...X.....' : 'X..........X..x.', (s, v) => b.note('bass', `s${b.chord[0]}`, () => sub(b.chord[0]!, b.beat * 1.9), s, v));
      if (b.part === 'break') return;
      each(b.n % 2 ? 'X.....X.........' : 'X..........X....', (s, v) => b.drum('kick', s, v * 0.8));
      each('........X.......', (s, v) => { b.drum('clap', s, v); b.drum('snare', s, v * 0.4); });
      each('X.x.X.x.X.x.X.x.', (s, v) => b.drum('hat', s, v * 0.6, 0.2));
      // Quick rolls on the hats at the turn of a phrase.
      if (b.n % 2 || b.turn) for (let i = 0; i < 6; i++) b.drum('hat', 12 + (i * 4) / 6, 0.22 + i * 0.05, -0.2 + i * 0.08);
    },
  },
  uplift: {
    bpm: 116, keys: [60, 58, 62], scale: MAJOR, swing: 0, pump: 0.4, hall: 1,
    chords: [[-24, -12, 0, 4, 7], [-17, -5, -1, 2, 7], [-15, -3, 0, 4, 7], [-19, -7, 0, 5, 9]],
    level: { drums: -2, bass: -3, chords: -3, tune: -9, air: -14 },
    bar(b) {
      const up = b.chord.slice(2);
      each('XxxXxxXxXxxXxxXx', (s, v) => { const n = up[s % up.length]! + 12; b.note('chords', `m${n}`, () => pan(muted(n, 0.5), s % 2 ? 0.35 : -0.35), s, v * 0.7); });
      b.chord.slice(1).forEach((n) => b.note('chords', `p${n}`, () => piano(n, b.beat * 3.6, 0.4), 0, 0.7));
      if (b.n % 2 === 0) b.note('air', `pad${b.chord[0]}`, () => pad(up, b.beat * 4.4, 1200), 0);
      if (b.part === 'intro') return;
      each(b.part === 'main' ? 'X.x.X.x.X.x.X.x.' : 'X...............', (s, v) => b.note('bass', `b${b.chord[0]! + 12}`, () => bass(b.chord[0]! + 12, b.beat * 0.45), s, v));
      if (b.part === 'main') {
        each('X...X...X...X...', (s, v) => b.drum('kick', s, v * 0.85));
        each('....X.......X...', (s, v) => { b.drum('clap', s, v * 0.7); b.drum('snap', s, v * 0.5, 0.2); });
        each('..x...x...x...x.', (s, v) => b.drum('hatOpen', s, v * 0.4, 0.2));
        if (b.turn) each('............xxXX', (s, v) => b.drum('snare', s, v * 0.5));
      }
      if (b.full || b.part === 'break') b.tune.forEach((t) => b.note('tune', `t${t.note}`, () => bell(t.note + 12, b.beat * 1.5), t.step, 0.7, 0.2));
    },
  },
  tech: {
    bpm: 118, keys: [57, 55, 53], scale: MINOR, swing: 0, pump: 0.45, hall: 1.1,
    chords: [[-24, 0, 3, 7, 10], [-21, -2, 3, 7, 10], [-26, -2, 2, 5, 10], [-19, 0, 5, 9, 12]],
    level: { drums: -1, bass: -2, chords: -5, tune: -10, air: -11 },
    bar(b) {
      const up = b.chord.slice(1);
      each(b.part === 'intro' ? 'X..x..x...x..x..' : 'X.xX.x.xX.xX.x.x', (s, v) => { const n = up[[0, 2, 1, 3, 2, 0, 3, 1][s % 8]!]! + 12; b.note('chords', `a${n}`, () => arp(n, b.beat * 0.7), s, v, s % 4 < 2 ? -0.35 : 0.35); });
      b.note('air', `pad${b.chord[0]}`, () => pad(up.slice(0, 3), b.beat * 4.3, 850), 0);
      if (b.part === 'intro') { each('....o.......o...', (s, v) => b.drum('tick', s, v)); return; }
      each(b.part === 'main' ? '..X...X...X.x.X.' : 'X...............', (s, v) => b.note('bass', `b${b.chord[0]! + 12}`, () => bass(b.chord[0]! + 12, b.beat * 0.5), s, v));
      if (b.part === 'main') {
        each('X...X...X...X...', (s, v) => b.drum('kick', s, v * 0.9));
        each('....X.......X...', (s, v) => b.drum('clap', s, v * 0.55));
        each('o.x.o.x.o.x.o.xo', (s, v) => b.drum('hat', s, v * 0.55, 0.25));
        if (b.turn) each('..........x.xxXX', (s, v) => b.drum('snap', s, v * 0.5, -0.2));
      }
      if (b.full || b.part === 'break') b.tune.forEach((t) => b.note('tune', `t${t.note}`, () => bell(t.note + 12, b.beat * 1.2), t.step, 0.7, -0.15));
    },
  },
  cinematic: {
    bpm: 84, keys: [50, 52, 48], scale: MINOR, swing: 0, pump: 0.1, hall: 2.6,
    chords: [[-12, 0, 7, 12, 15], [-16, -4, 3, 12, 15], [-9, 3, 7, 10, 15], [-14, -2, 5, 10, 14]],
    level: { drums: -4, bass: -5, chords: -5, tune: -6, air: 0 },
    bar(b) {
      b.note('air', `pad${b.chord[0]}`, () => pad(b.chord.slice(1), b.beat * 4.7, b.part === 'main' ? 1100 : 650), 0);
      b.note('bass', `b${b.chord[0]}`, () => release(shape(mix([tone(b.beat * 4.1, hz(b.chord[0]!))], [tone(b.beat * 4.1, hz(b.chord[0]!) * 2), 0, 0.4]), (t) => Math.min(1, t / 0.4)), b.beat * 4.1, 0.6), 0, 0.8);
      b.tune.forEach((t) => b.note('tune', `t${t.note}`, () => piano(t.note + 12, b.beat * 3, 0.35), t.step, 0.85, 0.15));
      if (b.part !== 'main') return;
      each('X.x.x.X.x.x.X.x.', (s, v) => { const n = b.chord[1 + ([0, 1, 2, 1][(s / 2) % 4] ?? 0)]! + 12; b.note('chords', `s${n}`, () => strings(n, b.beat * 0.8), s, v, -0.3); });
      each(b.turn ? 'X.......X...X.XX' : 'X.........x.....', (s, v) => b.drum('taiko', s, v));
    },
  },
  playful: {
    bpm: 112, keys: [60, 58, 55], scale: MAJOR, swing: 0.28, pump: 0.1, hall: 0.6,
    chords: [[-12, 0, 4, 7], [-15, -3, 0, 4], [-10, -3, 2, 5], [-17, -5, -1, 5]],
    level: { drums: -4, bass: -2, chords: -3, tune: -2, air: -20 },
    bar(b) {
      each('....X.......X...', (s, v) => b.chord.slice(1).forEach((n, i) => b.note('chords', `z${n + 12}`, () => pan(pizzicato(n + 12, 0.45), -0.25 + i * 0.25), s, v * 0.8)));
      b.note('bass', `z${b.chord[0]}`, () => mix([pizzicato(b.chord[0]!, 0.6)], [bass(b.chord[0]!, 0.3), 0, 0.5]), 0);
      b.note('bass', `z${b.chord[0]! + 7}`, () => mix([pizzicato(b.chord[0]! + 7, 0.6)], [bass(b.chord[0]! + 7, 0.3), 0, 0.5]), 8, 0.85);
      if (b.part === 'intro') return;
      b.tune.forEach((t) => b.note('tune', `t${t.note}`, () => marimba(t.note + 12, 0.6), t.step, 0.9, 0.15));
      if (b.part !== 'main') return;
      each('....X.......X...', (s, v) => b.drum('snap', s, v, 0.1));
      each('X.......X.......', (s, v) => b.drum('kickSoft', s, v * 0.7));
      each('..x...x...x...x.', (s, v) => b.drum('shaker', s, v * 0.7, -0.3));
      if (b.turn) each('.............xxX', (s, v) => b.drum('rim', s, v * 0.7, 0.2));
    },
  },
  calm: {
    bpm: 72, keys: [53, 55, 50], scale: MAJOR, swing: 0, pump: 0, hall: 2.8,
    chords: [[-12, 0, 4, 7, 11], [-7, 0, 5, 9, 16 - 12], [-3, 0, 4, 9, 16 - 12], [-5, -1, 2, 7, 9]],
    level: { drums: -14, bass: -7, chords: -3, tune: -6, air: 0 },
    bar(b) {
      b.note('air', `pad${b.chord[0]}`, () => pad(b.chord.slice(1), b.beat * 4.8, 800), 0);
      b.note('bass', `b${b.chord[0]}`, () => release(shape(tone(b.beat * 4, hz(b.chord[0]!)), (t) => Math.min(1, t / 0.3)), b.beat * 4, 0.7), 0, 0.8);
      each('X...x...x...x...', (s, v) => { const n = b.chord[1 + (s / 4)]! + 12; b.note('chords', `k${n}`, () => keys(n, b.beat * 2.6, 0.35), s, v, s % 8 ? 0.3 : -0.3); });
      if (b.part === 'main' && b.full) b.tune.forEach((t) => b.note('tune', `t${t.note}`, () => piano(t.note + 12, b.beat * 3, 0.3), t.step, 0.7, 0.1));
    },
  },
};

/** A tune of four bars that says something twice: a, b, a, c. Strong beats sit on the chord. */
function tuneOf(bed: Bed, key: number, chords: number[][], rand: () => number): Array<Array<{ step: number; long: number; note: number }>> {
  const RHYTHMS = [[0, 6, 10], [0, 4, 7, 12], [2, 6, 12], [0, 3, 6, 10], [4, 8, 14], [0, 8, 11]];
  const pick = <T,>(list: T[]): T => list[Math.floor(Math.abs(rand()) * list.length) % list.length]!;
  const notes = [-1, 0, 1].flatMap((o) => bed.scale.map((n) => key + n + o * 12)).filter((n) => n >= key - 5 && n <= key + 14);
  const near = (from: number, chord: number[] | null) => {
    const ok = chord ? notes.filter((n) => chord.slice(1).some((c) => (((c - n) % 12) + 12) % 12 === 0)) : notes;
    const list = (ok.length ? ok : notes).filter((n) => n !== from).sort((a, b) => Math.abs(a - from) - Math.abs(b - from)).slice(0, 3);
    return pick(list);
  };
  const [first, second, last] = [pick(RHYTHMS), pick(RHYTHMS), [0, 4]];
  let from = key + bed.scale[2]!;
  return [first, second, first, last].map((steps, i) => steps.map((step, j) => {
    from = near(from, step % 8 === 0 || j === steps.length - 1 ? chords[i]! : null);
    return { step, long: 3, note: from };
  }));
}

const db = (x: number): number => Math.pow(10, x / 20);

/** How loud it seems over its louder half, 0–1 (lows count less, as they do to the ear and to phones). */
function seems(x: Stereo): number {
  const h = x.map((s) => filter(s, 'high', 160, 0.6));
  const w = size(0.4);
  const parts: number[] = [];
  for (let i = 0; i + w <= h[0]!.length; i += w) {
    let sum = 0;
    for (let k = i; k < i + w; k += 2) sum += h[0]![k]! ** 2 + h[1]![k]! ** 2;
    parts.push(Math.sqrt(sum / w));
  }
  parts.sort((a, b) => b - a);
  const top = parts.slice(0, Math.max(1, Math.ceil(parts.length / 2)));
  return Math.sqrt(top.reduce((n, v) => n + v * v, 0) / top.length);
}

/** What a finished piece is like (its sound is in the file). */
export type ScoreFacts = Omit<Score, 'sound'>;

/** Composes a piece into a WAV file. The file appears only when it is whole. */
export async function composeTo(file: string, o: ScoreOptions, signal?: AbortSignal): Promise<ScoreFacts> {
  const { sound, ...facts } = await compose(o, signal);
  fs.writeFileSync(`${file}.part`, wavBytes(sound));
  fs.renameSync(`${file}.part`, file);
  return facts;
}

/** Raised when the music itself changes, so pieces made before are made again. */
export const SCORE_VERSION = 1;

/** How loud every piece seems, in dB (they are all brought to it). */
export const SCORE_LOUDNESS = -19;

/** Composes and plays a piece. It pauses often, so the app stays quick while it works. */
export async function compose(o: ScoreOptions, signal?: AbortSignal): Promise<Score> {
  const bed = BEDS[o.kind];
  const seed = o.seed ?? 1;
  const rand = rng(seed * 7 + 3);
  for (let i = 0; i < 5; i++) rand();
  const total = Math.max(4, o.seconds);
  const ring = Math.min(1.8, total * 0.2);

  // ---- the speed: near the style's own, so that it opens (or ends) exactly where it should
  let bpm = bed.bpm;
  let intro = total > 24 ? 2 : 1;
  // Where the first bar starts: before the beginning when the opening is not whole bars long.
  let offset = 0;
  if (o.drop && o.drop >= 1 && o.drop < total * 0.6) {
    const beats = Math.max(2, Math.round((o.drop * bpm) / 60));
    bpm = (beats * 60) / o.drop;
    intro = Math.ceil(beats / 4);
    offset = o.drop - (intro * 240) / bpm;
  } else {
    const bars = Math.max(1, Math.round(((total - ring) * bpm) / 240));
    bpm = Math.min(bed.bpm * 1.08, Math.max(bed.bpm * 0.92, (bars * 240) / (total - ring)));
    intro = Math.min(intro, Math.max(0, bars - 1));
  }
  const beat = 60 / bpm;
  const long = beat * 4;
  const beatsIn = Math.max(1, Math.floor((total - ring * 0.7 - offset) / beat + 0.02));
  const last = Math.ceil(beatsIn / 4);
  const end = offset + beatsIn * beat;

  // ---- the harmony and the tune
  const key = bed.keys[Math.floor(Math.abs(rand()) * bed.keys.length) % bed.keys.length]!;
  const chords = bed.chords.map((c) => c.map((n) => key + n));
  const tunes = [tuneOf(bed, key, chords, rand), tuneOf(bed, key, chords, rand)];

  const n = size(total);
  const buses = Object.fromEntries((['drums', 'bass', 'chords', 'tune', 'air'] as const).map((b) => [b, [new Float32Array(n), new Float32Array(n)] as Stereo])) as Record<Bus, Stereo>;
  const made = new Map<string, Audio>();
  const kicks: number[] = [];
  const stop = Math.round(end * RATE);
  const put = (bus: Bus, name: string, make: () => Audio, at: number, gain: number, place: number, closing = false) => {
    // Nothing new once the last chord sounds, and what still rings from before makes way for it.
    if (!closing && at > end - 0.03) return;
    let x = made.get(name);
    if (!x) made.set(name, (x = make()));
    const [l, r] = isStereo(x) ? x : [x, x];
    const a = ((place + 1) * Math.PI) / 4;
    const gl = gain * Math.cos(a) * Math.SQRT2;
    const gr = gain * Math.sin(a) * Math.SQRT2;
    const start = Math.round(at * RATE);
    // Begun before the beginning: a long note is joined part way, a short one is left out.
    if (start < 0 && l.length + start < RATE * 0.8) return;
    const from = Math.max(0, -start);
    const until = closing || bus === 'drums' ? n : Math.min(n, stop + RATE * 0.12);
    const [bl, br] = buses[bus];
    for (let i = from; i < l.length && start + i < until; i++) {
      const p = start + i;
      const g = (from ? Math.min(1, (i - from) / 960) : 1) * (until < n && p > stop ? Math.max(0, 1 - (p - stop) / (RATE * 0.12)) : 1);
      bl[p]! += l[i]! * gl * g;
      br[p]! += r[i]! * gr * g;
    }
  };
  const drum = (d: Drum, at: number, gain: number, place = 0, closing = false) => {
    if (at < 0) return;
    if ((d === 'kick' || d === 'kickSoft') && at < end - 0.03) kicks.push(at);
    put('drums', `drum ${d}`, DRUMS[d], at, gain, place, closing);
  };

  // ---- bar by bar
  let rested = Date.now();
  for (let i = 0; i < last; i++) {
    if (Date.now() - rested > 25) {
      await new Promise((r) => setImmediate(r));
      rested = Date.now();
      if (signal?.aborted) throw new Error('Stopped.');
    }
    const at = offset + i * long;
    const k = i - intro;
    // Parts of four bars; every fourth of them steps back so the piece can breathe.
    const block = Math.floor(k / 4);
    const part: Bar['part'] = k < 0 ? 'intro' : block % 4 === 3 && last - i > 4 ? 'break' : 'main';
    const chord = chords[((k % 4) + 4) % 4]!;
    const when = (step: number) => {
      const late = Number.isInteger(step) && step % 2 === 1 ? bed.swing * beat * 0.25 : 0;
      return at + (step * beat) / 4 + late;
    };
    const turn = k >= 0 && (k % 4 === 3 || i === last - 1);
    bed.bar({
      n: ((k % 4) + 4) % 4, part, turn, full: block % 2 === 1 || (block === 0 && last < 14 && k >= 2), root: key, chord, beat, rand,
      tune: tunes[Math.floor(Math.max(0, block) / 2) % 2]![((k % 4) + 4) % 4]!,
      // People are never exactly on time, nor equally loud.
      drum: (d, step, gain = 1, place = 0) => drum(d, when(step) + (step === 0 ? 0 : (rand() + 1) * 0.0025), gain * (1 + rand() * 0.07), place),
      note: (bus, name, make, step, gain = 1, place = 0) => put(bus, `${bus} ${name}`, make, when(step) + (step === 0 ? 0 : (rand() + 1) * 0.004), gain * (1 + rand() * 0.06), place),
    });
    // Into the main part, and out of every break: a rise, then a crash.
    const opens = k + 1 === 0 || (k >= 0 && (k + 1) % 16 === 0 && i + 1 < last);
    if (opens && o.kind !== 'calm' && o.kind !== 'lofi') {
      const lift = 1.6;
      put('drums', 'drum lift', DRUMS.lift, Math.max(0, at + long - lift), o.kind === 'playful' ? 0.08 : 0.16, 0);
      if (o.kind !== 'playful') put('drums', 'drum crash', DRUMS.crash, at + long, 0.16, 0.1);
    }
  }
  // ---- the ending: home, once, and let it ring
  const home = chords[0]!;
  const tail = Math.min(4, total - end);
  if (tail > 0.25) {
    home.slice(1).forEach((x, i) => put('chords', `end ${x}`, () => mix([piano(x, tail, 0.55)], [keys(x, tail, 0.5), 0, 0.5]), end + i * 0.012, 0.9, -0.3 + i * 0.2, true));
    put('bass', 'end bass', () => bass(home[0]! < 36 ? home[0]! + 12 : home[0]!, tail), end, 0.9, 0, true);
    put('air', 'end pad', () => pad(home.slice(1, 4), tail, 900), end, 0.7, 0, true);
    if (o.kind !== 'calm') drum(o.kind === 'cinematic' ? 'taiko' : 'kickSoft', end, 0.9, 0, true);
  }

  // ---- the mix: each group at its level against the others, whatever was played
  const wait = () => new Promise((r) => setImmediate(r));
  const sum: Stereo = [new Float32Array(n), new Float32Array(n)];
  const send: Stereo = [new Float32Array(n), new Float32Array(n)];
  const push = new Float32Array(n).fill(1);
  for (const t of kicks) for (let i = Math.max(0, Math.round(t * RATE)), k = 0; i < n && k < RATE * 0.35; i++, k++) push[i] = Math.min(push[i]!, 1 - bed.pump * Math.exp(-k / (RATE * 0.09)));
  const WET: Record<Bus, number> = { drums: 0.07, bass: 0, chords: 0.24, tune: 0.34, air: 0.22 };
  for (const bus of Object.keys(buses) as Bus[]) {
    await wait();
    if (signal?.aborted) throw new Error('Stopped.');
    let x = buses[bus];
    // Room for the kick and bass below, and for a voice in the middle.
    // Its overtones too, so phones and laptops can play the bass line.
    if (bus === 'bass') x = carry(x, 0.45) as Stereo;
    if (bus !== 'bass' && bus !== 'drums') x = x.map((s) => filter(s, 'high', 150, 0.7)) as Stereo;
    const loud = bus === 'bass' ? Math.sqrt(x[0].reduce((a, v) => a + v * v, 0) / n) * 1.25 : seems(x);
    if (loud < 1e-5) continue;
    const g = (0.1 * db(bed.level[bus])) / loud;
    for (const c of [0, 1] as const) {
      const s = x[c];
      for (let i = 0; i < n; i++) {
        const v = s[i]! * g * (bus === 'drums' ? 1 : push[i]!);
        sum[c][i]! += v;
        send[c][i]! += v * WET[bus];
      }
    }
  }
  await wait();
  const hall = room(send, bed.hall, 1, 0.55);
  await wait();
  const out = sum.map((s, c) => {
    for (let i = 0; i < n; i++) s[i]! += hall[c]![i]! * 0.5;
    const voice = filter(s, 'band', 2500, 0.7);
    const low = filter(s, 'high', 32, 0.7);
    for (let i = 0; i < n; i++) low[i]! -= voice[i]! * 0.28;
    return low;
  }) as Stereo;
  const g = 0.11 / Math.max(1e-6, seems(out));
  const fade = size(Math.min(0.6, total * 0.08));
  for (const s of out)
    for (let i = 0; i < n; i++) {
      const v = s[i]! * g;
      // Peaks are rounded off instead of cut.
      const a = Math.abs(v);
      s[i] = (a < 0.6 ? v : Math.sign(v) * (0.6 + 0.35 * Math.tanh((a - 0.6) / 0.35))) * Math.min(1, (n - 1 - i) / fade) * Math.min(1, i / 96);
    }
  return { sound: out, bpm, drop: offset + intro * long, end };
}
