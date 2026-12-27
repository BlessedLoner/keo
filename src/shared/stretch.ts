/**
 * Sound made faster or slower without changing its pitch (WSOLA: short overlapping pieces, each taken
 * from where it joins the last one best) — what the preview's player does, so a sped-up voice in the
 * exported video sounds as it did in the preview, never like a chipmunk.
 */
export interface StretchOptions {
  rate: number;
  /** Seconds of the result. */
  seconds: number;
  /** Where in the source (seconds) the moment `t` of the result comes from; never goes back. */
  at(t: number): number;
}

export function stretch(channels: Float32Array[], o: StretchOptions): Float32Array<ArrayBuffer>[] {
  const { rate } = o;
  const length = channels[0]?.length ?? 0;
  const total = Math.max(1, Math.ceil(o.seconds * rate));
  const out = channels.map(() => new Float32Array(total));
  if (!length) return out;
  const hop = Math.round(rate * 0.015);
  const size = hop * 2;
  const reach = Math.round(rate * 0.012);
  const fade = new Float32Array(size);
  for (let i = 0; i < size; i++) fade[i] = 0.5 - 0.5 * Math.cos((Math.PI * 2 * (i + 0.5)) / size);

  // The joins are found on one channel, first every 8th sample, then exactly.
  const mono = channels.length === 1 ? channels[0]! : new Float32Array(length);
  if (channels.length > 1) for (const c of channels) for (let i = 0; i < length; i++) mono[i]! += c[i]! / channels.length;
  const like = (a: number, b: number, step: number): number => {
    let dot = 0;
    let ea = 1e-9;
    let eb = 1e-9;
    for (let i = 0; i < hop; i += step) {
      const x = mono[a + i] ?? 0;
      const y = mono[b + i] ?? 0;
      dot += x * y;
      ea += x * x;
      eb += y * y;
    }
    return dot / Math.sqrt(ea * eb);
  };

  // What would follow the last piece if the sound simply went on.
  let follows: number | null = null;
  for (let start = -hop; start < total; start += hop) {
    const want = Math.round(o.at(Math.max(0, start) / rate) * rate) + (start < 0 ? start : 0);
    let from = want;
    if (follows !== null && Math.abs(follows - want) > 2) {
      let best = -Infinity;
      const search = (lo: number, hi: number, step: number, detail: number) => {
        for (let p = lo; p <= hi; p += step) {
          const s = like(follows!, p, detail);
          if (s > best) {
            best = s;
            from = p;
          }
        }
      };
      search(want - reach, want + reach, 8, 4);
      const near = from;
      best = -Infinity;
      search(near - 7, near + 7, 1, 2);
    } else if (follows !== null) from = follows;
    for (let c = 0; c < channels.length; c++) {
      const src = channels[c]!;
      const dst = out[c]!;
      for (let i = Math.max(0, -start); i < size && start + i < total; i++) dst[start + i]! += (src[from + i] ?? 0) * fade[i]!;
    }
    follows = from + hop;
  }
  return out;
}
