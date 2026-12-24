/**
 * The call's wave: ribbons of light that move with the real sound (the user's while Keo listens,
 * Keo's while it talks), in the colours of Keo's voice. The same drawing as the phone's:
 * mobile/modules/keo-call/android/src/main/java/com/heykeo/call/WaveView.kt.
 */
import type { Rgb } from '@shared/voices';

export type WaveMood = 'idle' | 'listening' | 'thinking' | 'speaking' | 'muted';
export interface WaveInputs {
  mood(): WaveMood;
  colors(): readonly Rgb[];
  /** 0..1: how loud it is now. */
  level(): number;
}

const RIBBONS = 4;
const LINES = 7;
const STEPS = 110;

export function startWave(canvas: HTMLCanvasElement, input: WaveInputs): () => void {
  const g = canvas.getContext('2d');
  if (!g) return () => undefined;
  const root = document.documentElement.classList;
  const still = () => !root.contains('motion-full') && (root.contains('motion-reduce') || window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const edge = Array.from({ length: STEPS + 1 }, (_, i) => Math.sin((Math.PI * i) / STEPS) ** 1.6);
  const now = input.colors().map((c) => [...c]);
  let amp = 0.1;
  let phase = 0;
  let last = performance.now();
  let raf = 0;

  const frame = () => {
    raf = requestAnimationFrame(frame);
    const t = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (t - last) / 1000));
    last = t;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const mood = input.mood();
    const calm = still();
    const loud = calm ? 0 : input.level();
    const target = mood === 'speaking' ? 0.22 + loud * 0.95 : mood === 'listening' ? 0.14 + loud * 0.9 : mood === 'thinking' ? 0.2 + (calm ? 0 : 0.06 * Math.sin(phase * 2)) : mood === 'muted' ? 0.03 : 0.1;
    // Up quickly with the voice, down gently.
    amp += (target - amp) * (1 - Math.exp(-dt * (target > amp ? 16 : 6)));
    if (!calm) phase += dt * (mood === 'thinking' ? 1.9 : 1 + amp * 1.1);
    const want = input.colors();
    const dim = mood === 'muted' ? 0.35 : 1;

    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, w, h);
    g.globalCompositeOperation = 'lighter';
    g.lineJoin = 'miter';
    // Never quite flat, and never out of its box (the two sines add up to 1.45).
    const reach = h * 0.33 * Math.min(1, amp + 0.04);
    for (let r = 0; r < RIBBONS; r++) for (let k = 0; k < 3; k++) now[r]![k]! += (want[r]![k]! - now[r]![k]!) * Math.min(1, dt * 3);
    const y = (r: number, k: number, i: number) => {
      const u = i / STEPS;
      const s = Math.sin(u * (5 + r * 1.3) + phase * (1.1 + r * 0.32) + r * 1.9 + k * 0.9) + 0.45 * Math.sin(u * (10 + r) - phase * 1.7 + k * 1.6);
      return h / 2 + edge[i]! * reach * s * (0.35 + 0.65 * k);
    };
    for (let r = 0; r < RIBBONS; r++) {
      // Its own colour, the next one's in the middle, and nothing at the ends.
      const [a, b] = [now[r]!, now[(r + 1) % RIBBONS]!].map((c) => c.map(Math.round).join(','));
      const light = g.createLinearGradient(0, 0, w, 0);
      light.addColorStop(0, `rgba(${a},0)`);
      light.addColorStop(0.22, `rgba(${a},1)`);
      light.addColorStop(0.55, `rgba(${b},1)`);
      light.addColorStop(0.8, `rgba(${a},1)`);
      light.addColorStop(1, `rgba(${a},0)`);
      g.strokeStyle = g.fillStyle = light;
      const stroke = (alpha: number, width: number) => {
        g.globalAlpha = alpha * dim;
        g.lineWidth = width * dpr;
        g.stroke();
      };
      // The body.
      g.beginPath();
      for (let i = 0; i <= STEPS; i++) g.lineTo((i / STEPS) * w, y(r, 1, i));
      for (let i = STEPS; i >= 0; i--) g.lineTo((i / STEPS) * w, y(r, 0, i));
      g.globalAlpha = 0.2 * dim;
      g.fill();
      // Its threads, then the bright crest with its glow.
      for (let l = 0; l < LINES; l++) {
        const k = l / (LINES - 1);
        g.beginPath();
        for (let i = 0; i <= STEPS; i++) g.lineTo((i / STEPS) * w, y(r, k, i));
        if (l < LINES - 1) stroke(0.1 + 0.25 * k, 1);
        else {
          stroke(0.07, 16);
          stroke(0.16, 7);
          stroke(0.95, 2.2);
        }
      }
    }
    g.globalAlpha = 1;
  };
  frame();
  return () => cancelAnimationFrame(raf);
}
