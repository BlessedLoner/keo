/**
 * Keo's own voice coming back through the microphone, on a call. The microphone's echo canceller
 * removes most of it; this removes what gets through, by its words. It knows everything Keo said while
 * the user's words were being heard, not only the last sentence, so a sentence of Keo's is never taken
 * for the user's, and the user's own words said over Keo are kept.
 */
const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const tokens = (t: string) => t.split(/\s+/).map((raw) => ({ raw, w: norm(raw) })).filter((x) => x.w);

/** `heard` without the runs of words Keo said, and how much of it was Keo's (0..1). */
export function withoutSaid(heard: string, said: string): { text: string; echo: number } {
  const h = tokens(heard);
  const s = tokens(said).map((x) => x.w);
  const mine = new Array<boolean>(h.length).fill(false);
  for (let i = 0; i < h.length; ) {
    let best = 0;
    for (let j = 0; j < s.length; j++) {
      let n = 0;
      while (i + n < h.length && j + n < s.length && h[i + n]!.w === s[j + n]) n++;
      if (n > best) best = n;
    }
    if (best >= 3) for (let k = 0; k < best; k++) mine[i + k] = true;
    i += best >= 3 ? best : 1;
  }
  // A misheard word or two inside Keo's sentence is Keo's too.
  let last = -1;
  for (let i = 0; i < h.length; i++) {
    if (!mine[i]) continue;
    if (last >= 0 && i - last > 1 && i - last <= 3) for (let k = last + 1; k < i; k++) mine[k] = true;
    last = i;
  }
  const echo = h.length ? mine.filter(Boolean).length / h.length : 0;
  return { text: h.filter((_, i) => !mine[i]).map((x) => x.raw).join(' '), echo };
}

interface Said {
  text: string;
  from: number;
  /** Null while it is being said. */
  to: number | null;
}

export class EchoGuard {
  private said: Said[] = [];

  /** `tailMs`: how long after Keo stops its voice may still arrive as words. */
  constructor(private readonly now: () => number = Date.now, private readonly tailMs = 1500) {}

  /** What Keo is saying now (null: nothing). The same text, or it grown longer, is one piece. */
  saying(text: string | null): void {
    const cur = this.said[this.said.length - 1];
    const open = cur && cur.to === null ? cur : null;
    if (open && text && text.startsWith(open.text)) {
      open.text = text;
      return;
    }
    const at = this.now();
    if (open) open.to = at;
    if (text) this.said.push({ text, from: at, to: null });
    while (this.said.length > 1 && this.said[0]!.to !== null && at - this.said[0]!.to! > 60_000) this.said.shift();
  }

  /** The user's own words in what was heard since `from`; empty when it was only Keo. */
  clean(text: string, from: number): string {
    const near = this.said.filter((s) => s.to === null || s.to > from - 4000);
    const during = near.some((s) => s.to === null || s.to > from);
    const justAfter = near.some((s) => s.to !== null && s.to <= from && from - s.to <= this.tailMs);
    if (!during && !justAfter) return text;
    const said = near.map((s) => s.text).join(' ');
    const n = tokens(text).length;
    if (n < 3) {
      const set = new Set(tokens(said).map((x) => x.w));
      return during && n === 2 && tokens(text).every((x) => set.has(x.w)) ? '' : text;
    }
    const r = withoutSaid(text, said);
    // Right after Keo stopped, the user may repeat a few of its words ("play the movie tonight"): only a
    // long, whole sentence of Keo's counts then.
    if (!during) return r.echo >= 0.8 && n >= 6 ? '' : text;
    if (!r.echo) return this.mostly(text, said) ? '' : text;
    return tokens(r.text).length < 2 && r.echo >= 0.6 ? '' : r.text;
  }

  /** Badly heard echo: no run of words matches, yet nearly every word is Keo's, in a long piece. */
  private mostly(text: string, said: string): boolean {
    const set = new Set(tokens(said).map((x) => x.w));
    const h = tokens(text);
    return h.length >= 4 && h.filter((x) => set.has(x.w)).length / h.length >= 0.8;
  }
}
