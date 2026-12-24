/** Finding the beat of a song: used by Keo Studio on the PC and by the quick editor on the phone. */
export const BEAT_RATE = 11025;

/**
 * Onsets (sudden rises in loudness) and, when the sound has a steady pulse, the beat grid and
 * tempo (trackBeats finds the beats; here it is only decided whether there is a pulse at all).
 */
export function detectBeats(pcm: Int16Array, rate = BEAT_RATE): { onsets: number[]; beats: number[]; bpm: number | null } {
  const hop = 256;
  const win = 1024;
  // A rise in frame f's energy means the sound started near the end of its window, not its start.
  const shift = win - hop / 2;
  const frames = Math.floor((pcm.length - win) / hop);
  if (frames < 20) return { onsets: [], beats: [], bpm: null };
  const energy = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    const o = f * hop;
    for (let i = 0; i < win; i++) {
      const v = pcm[o + i]! / 32768;
      s += v * v;
    }
    energy[f] = Math.log(1e-6 + s / win);
  }
  const flux = new Float64Array(frames);
  for (let f = 1; f < frames; f++) flux[f] = Math.max(0, energy[f]! - energy[f - 1]!);
  const fps = rate / hop;
  // Adaptive threshold: a peak well above the local average.
  const half = Math.round(fps * 0.4);
  const onsets: number[] = [];
  let last = -Infinity;
  for (let f = 1; f < frames - 1; f++) {
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, f - half); k < Math.min(frames, f + half); k++) {
      sum += flux[k]!;
      n++;
    }
    const thr = (sum / n) * 1.6 + 0.08;
    if (flux[f]! > thr && flux[f]! >= flux[f - 1]! && flux[f]! >= flux[f + 1]! && f - last > fps * 0.1) {
      onsets.push(Math.round(((f * hop + shift) / rate) * 1000) / 1000);
      last = f;
    }
  }
  // Tempo: autocorrelation of the flux over 60–180 BPM, gently preferring ~120.
  const minLag = Math.round((fps * 60) / 180);
  const maxLag = Math.round((fps * 60) / 60);
  let pulse = false;
  let best = 0;
  let mean = 0;
  let count = 0;
  for (let lag = minLag; lag <= maxLag && lag < frames / 2; lag++) {
    let s = 0;
    for (let f = 0; f + lag < frames; f++) s += flux[f]! * flux[f + lag]!;
    s /= frames - lag;
    const bpm = (60 * fps) / lag;
    const w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    mean += s;
    count++;
    if (s * w > best) {
      best = s * w;
      pulse = true;
    }
  }
  mean /= Math.max(1, count);
  let zero = 0;
  for (let f = 0; f < frames; f++) zero += flux[f]! * flux[f]!;
  zero /= frames;
  const periodic = pulse && best > mean * 1.15 && zero > 0;
  if (!periodic) return { onsets, beats: onsets, bpm: null };
  // The beats themselves, followed through the song. A sound too short or too loose for that keeps its hits.
  const beats = trackBeats(pcm, rate);
  if (beats.length < 4) return { onsets, beats: onsets, bpm: null };
  // The tempo over the whole song, not from one rounded step.
  const n = beats.length;
  const mk = (n - 1) / 2;
  const mb = beats.reduce((a, b) => a + b, 0) / n;
  const period = beats.reduce((a, b, k) => a + (k - mk) * (b - mb), 0) / beats.reduce((a, _, k) => a + (k - mk) ** 2, 0);
  return { onsets, beats, bpm: Math.round(60 / period) };
}

/**
 * Every beat of a song, followed from one to the next (dynamic programming, after Ellis 2007), so it
 * stays on the beat through a whole song and through small changes of tempo. Empty when there is no
 * steady beat. Meant for low rates: 8 kHz is enough.
 */
export function trackBeats(pcm: Int16Array, rate: number): number[] {
  const hop = Math.round(rate * 0.012);
  const win = hop * 2;
  const frames = Math.floor((pcm.length - win) / hop);
  const fps = rate / hop;
  if (frames < fps * 4) return [];
  // How much louder it gets at each moment, in all of the sound and in the bass (drums live there).
  const rise = new Float64Array(frames);
  const soft = 1 - Math.exp((-2 * Math.PI * 140) / rate);
  let low = 0;
  const all = new Float64Array(Math.floor(pcm.length / hop));
  const bass = new Float64Array(all.length);
  for (let h = 0; h < all.length; h++) {
    let a = 0;
    let b = 0;
    for (let i = h * hop; i < (h + 1) * hop; i++) {
      const v = pcm[i]! / 32768;
      low += (v - low) * soft;
      a += v * v;
      b += low * low;
    }
    all[h] = a;
    bass[h] = b;
  }
  // Against the song's own level: a tick in a quiet moment is not a drum.
  const usual = (e: Float64Array) => e.reduce((x, y) => x + y, 0) / e.length || 1;
  const levelAll = usual(all);
  const levelBass = usual(bass);
  let beforeAll = 0;
  let beforeBass = 0;
  for (let f = 0; f < frames; f++) {
    const a = Math.log(0.05 + (all[f]! + all[f + 1]!) / 2 / levelAll);
    const b = Math.log(0.05 + (bass[f]! + bass[f + 1]!) / 2 / levelBass);
    if (f) rise[f] = Math.max(0, a - beforeAll) + Math.max(0, b - beforeBass);
    beforeAll = a;
    beforeBass = b;
  }
  let mean = 0;
  for (const v of rise) mean += v / frames;
  let spread = 0;
  for (const v of rise) spread += (v - mean) ** 2 / frames;
  spread = Math.sqrt(spread);
  if (spread < 1e-6) return [];
  for (let f = 0; f < frames; f++) rise[f] = rise[f]! / spread;

  // The tempo: how well the song fits itself moved by one beat, two and four (60–180 a minute, rather near 115).
  const level = mean / spread;
  const fits = (lag: number) => {
    const n = Math.floor(lag);
    const k = lag - n;
    let s = 0;
    for (let f = 0; f + n + 1 < frames; f++) s += (rise[f]! - level) * (rise[f + n]! * (1 - k) + rise[f + n + 1]! * k - level);
    return s / (frames - n);
  };
  const own = fits(0);
  let period = 0;
  let best = 0;
  let clear = 0;
  for (let bpm = 60; bpm <= 180; bpm *= 1.01) {
    const lag = (60 * fps) / bpm;
    if (lag * 4 > frames / 2) continue;
    const fit = (2 * fits(lag) + fits(lag * 2) + fits(lag * 4)) / 4;
    const score = fit * Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.9) ** 2);
    if (score > best) {
      best = score;
      period = lag;
      clear = fit / own;
    }
  }
  if (!period || clear < 0.08) return [];

  // The best way through the song: strong moments, about one beat apart.
  const total = new Float64Array(frames);
  const from = new Int32Array(frames).fill(-1);
  const near = Math.round(period * 0.6);
  const far = Math.round(period * 1.6);
  const cost = Array.from({ length: far + 1 }, (_, d) => (d ? -60 * Math.log(d / period) ** 2 : 0));
  for (let f = 0; f < frames; f++) {
    let top = 0;
    for (let d = near; d <= far && d <= f; d++) {
      const s = total[f - d]! + cost[d]!;
      if (s > top) {
        top = s;
        from[f] = f - d;
      }
    }
    total[f] = rise[f]! + top;
  }
  let f = frames - 1;
  for (let i = Math.max(0, frames - Math.round(period)); i < frames; i++) if (total[i]! > total[f]!) f = i;
  const beats: number[] = [];
  for (; f >= 0; f = from[f]!) beats.unshift(Math.round(((f * hop + win * 0.6) / rate) * 1000) / 1000);
  return beats;
}
