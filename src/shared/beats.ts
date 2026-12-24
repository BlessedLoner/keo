/** Finding the beat of a song: used by Keo Studio on the PC and by the quick editor on the phone. */
export const BEAT_RATE = 11025;

/**
 * Onsets (sudden rises in loudness) and, when the sound has a steady pulse, the beat grid and
 * tempo. A simple energy-flux method: good enough to put cuts on the beat of pop music.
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
  let bestLag = 0;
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
      bestLag = lag;
    }
  }
  mean /= Math.max(1, count);
  let zero = 0;
  for (let f = 0; f < frames; f++) zero += flux[f]! * flux[f]!;
  zero /= frames;
  const periodic = bestLag > 0 && best > mean * 1.15 && zero > 0;
  if (!periodic) return { onsets, beats: onsets, bpm: null };
  // Phase: the grid offset that lands on the most flux.
  let bestPhase = 0;
  let phaseScore = -1;
  for (let p = 0; p < bestLag; p++) {
    let s = 0;
    for (let f = p; f < frames; f += bestLag) s += flux[f]!;
    if (s > phaseScore) {
      phaseScore = s;
      bestPhase = p;
    }
  }
  // The lag is a whole number of frames (about 23 ms), so the tempo and phase are refined on the
  // onsets themselves (least squares), and each beat then moves onto an onset within 60 ms: a grid
  // that drifted 20 ms a beat would be off the music within a few seconds.
  const ms = (t: number) => Math.round(t * 1000) / 1000;
  let period = (bestLag * hop) / rate;
  let phase = (bestPhase * hop + shift) / rate;
  for (let pass = 0; pass < 2; pass++) {
    const pts = onsets.map((o) => ({ k: Math.round((o - phase) / period), o })).filter((p) => Math.abs(p.o - (phase + p.k * period)) < period * 0.25);
    if (pts.length < 4) break;
    const n = pts.length;
    const mk = pts.reduce((a, p) => a + p.k, 0) / n;
    const mo = pts.reduce((a, p) => a + p.o, 0) / n;
    const vk = pts.reduce((a, p) => a + (p.k - mk) ** 2, 0);
    if (vk <= 0) break;
    const fit = pts.reduce((a, p) => a + (p.k - mk) * (p.o - mo), 0) / vk;
    if (fit < period * 0.8 || fit > period * 1.2) break;
    period = fit;
    phase = mo - fit * mk;
  }
  phase = ((phase % period) + period) % period;
  const end = (frames * hop + win) / rate;
  const beats: number[] = [];
  for (let t = phase; t < end; t += period) {
    const close = onsets.reduce<number | null>((b, o) => (Math.abs(o - t) <= 0.06 && (b === null || Math.abs(o - t) < Math.abs(b - t)) ? o : b), null);
    beats.push(ms(close ?? t));
  }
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
