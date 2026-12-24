import { useEffect, useRef } from 'react';
import type { Rgb } from '@shared/voices';
import { levelBus } from '../lib/levelBus';
import { startWave, type WaveMood } from '../presence/voiceWave';

/** The call's wave (see presence/voiceWave.ts). It reads the sound every frame without re-rendering. */
export function Wave({ mood, colors, level = levelBus.get, className }: { mood: WaveMood; colors: readonly Rgb[]; level?: () => number; className: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ mood, colors, level });
  live.current = { mood, colors, level };
  useEffect(() => startWave(canvas.current!, { mood: () => live.current.mood, colors: () => live.current.colors, level: () => live.current.level() }), []);
  return <canvas ref={canvas} className={className} aria-hidden="true" />;
}
