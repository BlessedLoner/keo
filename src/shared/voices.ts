/**
 * Keo's voices, for calls and spoken replies on the PC and the phone. Which speech service says each
 * one is decided in Keo Cloud (cloud/src/voices.ts), so it can change without a new app.
 */
export interface KeoVoice {
  id: string;
  name: string;
  /** What it sounds like, in a few words. */
  line: string;
  /** The colours of its wave (red, green, blue 0–255). */
  colors: readonly [Rgb, Rgb, Rgb, Rgb];
}
export type Rgb = readonly [number, number, number];

export const KEO_VOICE_IDS = ['willow', 'rowan', 'poppy', 'atlas', 'pearl', 'dash', 'reef', 'sage', 'hazel', 'flint'] as const;
export type KeoVoiceId = (typeof KEO_VOICE_IDS)[number];

export const KEO_VOICES: ReadonlyArray<KeoVoice & { id: KeoVoiceId }> = [
  { id: 'willow', name: 'Willow', line: 'Calm and reassuring', colors: [[64, 224, 208], [72, 149, 255], [150, 120, 255], [120, 255, 214]] },
  { id: 'rowan', name: 'Rowan', line: 'Warm, British storyteller', colors: [[255, 150, 70], [255, 92, 122], [255, 205, 96], [190, 92, 255]] },
  { id: 'poppy', name: 'Poppy', line: 'Bright and playful', colors: [[255, 82, 152], [255, 154, 84], [196, 92, 255], [255, 214, 102]] },
  { id: 'atlas', name: 'Atlas', line: 'Deep and comforting', colors: [[70, 110, 255], [124, 77, 255], [40, 200, 255], [214, 96, 255]] },
  { id: 'pearl', name: 'Pearl', line: 'Soft, British and velvety', colors: [[220, 190, 255], [255, 160, 210], [140, 190, 255], [255, 230, 220]] },
  { id: 'dash', name: 'Dash', line: 'Quick and energetic', colors: [[190, 255, 70], [40, 230, 160], [255, 224, 60], [40, 200, 255]] },
  { id: 'reef', name: 'Reef', line: 'Easygoing, Australian', colors: [[30, 210, 220], [40, 140, 255], [255, 190, 90], [80, 255, 190]] },
  { id: 'sage', name: 'Sage', line: 'Relaxed and even', colors: [[120, 230, 150], [64, 196, 180], [200, 240, 130], [90, 160, 255]] },
  { id: 'hazel', name: 'Hazel', line: 'Caring and friendly', colors: [[255, 178, 102], [255, 120, 110], [255, 220, 150], [220, 110, 200]] },
  { id: 'flint', name: 'Flint', line: 'Low, British and trustworthy', colors: [[110, 150, 255], [90, 220, 255], [170, 130, 255], [230, 240, 255]] },
];

/** The voice for a stored choice; “female” and “male” are what older versions stored. */
export function keoVoice(id: string | null | undefined): KeoVoice & { id: KeoVoiceId } {
  const want = id === 'male' ? 'rowan' : id === 'female' || !id ? 'willow' : id;
  return KEO_VOICES.find((v) => v.id === want) ?? KEO_VOICES[0]!;
}

/** Whether the user picked a voice themselves (until then a first call asks). */
export const voiceChosen = (id: string | null | undefined): boolean => (KEO_VOICE_IDS as readonly string[]).includes(id ?? '');

/** What a voice says so the user can hear it. The same words each time, so it is made once per device. */
export const voiceSample = (v: KeoVoice): string => `Hi, I’m ${v.name}. Tell me about your day, or ask me to get something done.`;
