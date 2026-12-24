import { requireNativeView, requireOptionalNativeModule, type NativeModule } from 'expo';
import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';

/**
 * Keo's own call sound (Android). The microphone and Keo's voice go through the phone's call path
 * together, so the phone's echo canceller takes Keo's voice out of the microphone; and there is one
 * player, so two voices cannot play at once. See android/src/main/java/com/heykeo/call.
 */
declare class KeoCall extends NativeModule<{
  /** 100 ms of the microphone: 16 kHz, 16-bit mono PCM, base64. */
  audio: (e: { pcm: string }) => void;
  /** Another call or app took the sound (true), or gave it back (false). `lost`: the microphone stopped. */
  hold: (e: { on: boolean; lost?: boolean }) => void;
}> {
  /** Opens the microphone and the loudspeaker (or the headset). `echoCanceller`: the phone has one. */
  start(): Promise<{ echoCanceller: boolean }>;
  /** Plays a WAV after what is playing; true when all of it was heard, false when it was hushed. */
  play(wav: Uint8Array): Promise<boolean>;
  /** Stops Keo's voice now and drops what waits. */
  hush(): void;
  setMuted(muted: boolean): void;
  stop(): Promise<void>;
}

export type WaveMood = 'idle' | 'listening' | 'thinking' | 'speaking' | 'muted';
export interface WaveProps extends ViewProps {
  mood: WaveMood;
  /** Four colours, 0xRRGGBB. */
  colors: number[];
  /** Loudness 0..1 of sound played outside a call. */
  level?: number;
}

/** Null where it is not built in (iPhone for now, or an older Keo). */
const KeoCallModule = requireOptionalNativeModule<KeoCall>('KeoCall');
export default KeoCallModule;

/** The call's wave; it moves with the real sound, drawn by the phone itself. */
export const NativeWave: ComponentType<WaveProps> | null = KeoCallModule ? requireNativeView<WaveProps>('KeoCall') : null;
