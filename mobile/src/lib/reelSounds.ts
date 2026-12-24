/**
 * Keo's own songs and sound effects for the quick video editor. They are made by Keo
 * (mobile/scripts/make_music.py and the PC's src/main/studio/sfx.ts): free to use anywhere, and each
 * song starts on a beat at an exact tempo, so cuts can land on its beats.
 */
export interface Song {
  name: string;
  mood: string;
  bpm: number;
  /** 16 bars of four beats. */
  seconds: number;
}
const song = (name: string, mood: string, bpm: number): Song => ({ name, mood, bpm, seconds: (16 * 4 * 60) / bpm });

export const SONGS = {
  sunrise: song('Sunrise', 'Bright, happy', 120),
  lagos: song('Lagos Nights', 'Afrobeats', 104),
  logs: song('Log Drum', 'Amapiano', 113),
  stage: song('Big Stage', 'Hype, sport', 128),
  street: song('Street Code', 'Trap, dark', 140),
  neon: song('Neon Run', 'Synthwave', 112),
  morning: song('Slow Morning', 'Lo-fi, calm', 80),
  golden: song('Golden Hour', 'Cinematic, warm', 76),
} as const satisfies Record<string, Song>;
export type SongId = keyof typeof SONGS;

export const EFFECTS = {
  whoosh: { label: 'Whoosh', seconds: 0.55 },
  swipe: { label: 'Swipe', seconds: 0.25 },
  pop: { label: 'Pop', seconds: 0.14 },
  click: { label: 'Click', seconds: 0.05 },
  ding: { label: 'Ding', seconds: 0.9 },
  sparkle: { label: 'Sparkle', seconds: 1.3 },
  riser: { label: 'Riser', seconds: 1.8 },
  boom: { label: 'Boom', seconds: 1.1 },
  shutter: { label: 'Camera', seconds: 0.22 },
  glitch: { label: 'Glitch', seconds: 0.42 },
  typing: { label: 'Typing', seconds: 1.2 },
  heartbeat: { label: 'Heartbeat', seconds: 0.8 },
} as const;
export type EffectId = keyof typeof EFFECTS;

/** Every beat of a Keo song, from its start to its end (it plays again from there without a break). */
export const songBeats = (id: SongId): number[] => Array.from({ length: 64 }, (_, i) => (i * 60) / SONGS[id].bpm);
