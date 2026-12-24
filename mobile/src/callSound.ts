import { createAudioPlayer, setAudioModeAsync, useAudioStream, type AudioPlayer, type AudioStreamBuffer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { useRef } from 'react';
import KeoCall from '../modules/keo-call';
import { PcmFramer } from './lib/call';

/**
 * A call's microphone and voice. On Android it is Keo's own (modules/keo-call): the phone's call path,
 * so its echo canceller takes Keo's voice out of the microphone. Elsewhere it is the ordinary recorder
 * and player. Either way there is one player: `play` waits its turn, `hush` drops everything.
 */
export interface CallSound {
  start(): Promise<void>;
  /** Plays a WAV; true when it was heard to its end, false when it was hushed. */
  play(wav: Uint8Array): Promise<boolean>;
  hush(): void;
  setMuted(muted: boolean): void;
  stop(): void;
}

interface Handlers {
  /** 100 ms of the microphone, 16 kHz 16-bit mono. */
  frame: (pcm: Uint8Array) => void;
  /** Something the user should know (null: it is fine again). */
  trouble: (message: string | null) => void;
  /** Loudness 0..1, only where the wave cannot read it by itself. */
  level: (v: number) => void;
}

export function bytesOf(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function useCallSound(h: Handlers): CallSound {
  const on = useRef(h);
  on.current = h;
  const muted = useRef(false);
  const framer = useRef(new PcmFramer((f) => on.current.frame(f))).current;
  const { stream } = useAudioStream({
    sampleRate: 16000,
    channels: 1,
    encoding: 'int16',
    onBuffer: (b: AudioStreamBuffer) => {
      if (muted.current) return;
      framer.push(b.data, b.sampleRate, b.channels);
      on.current.level(PcmFramer.level(b.data));
    },
  });
  const made = useRef<CallSound | null>(null);
  if (!made.current) made.current = KeoCall ? native(KeoCall, on) : ordinary(stream, muted);
  return made.current;
}

function native(call: NonNullable<typeof KeoCall>, on: { current: Handlers }): CallSound {
  let subs: Array<{ remove(): void }> = [];
  return {
    async start() {
      subs = [
        call.addListener('audio', (e) => on.current.frame(bytesOf(e.pcm))),
        call.addListener('hold', (e) => on.current.trouble(e.lost ? 'The microphone stopped. End the call and call again.' : e.on ? 'Another app is using the sound.' : null)),
      ];
      await call.start();
    },
    play: (wav) => call.play(wav),
    hush: () => call.hush(),
    setMuted: (m) => call.setMuted(m),
    stop() {
      for (const s of subs) s.remove();
      subs = [];
      void call.stop().catch(() => undefined);
    },
  };
}

function ordinary(stream: { start(): Promise<void>; stop(): void }, muted: { current: boolean }): CallSound {
  let turn = 0;
  let line: Promise<unknown> = Promise.resolve();
  let now: { player: AudioPlayer; over: (heard: boolean) => void } | null = null;
  const playNow = async (wav: Uint8Array, mine: number): Promise<boolean> => {
    if (mine !== turn) return false;
    const file = new File(Paths.cache, `keo-call-${Date.now()}.wav`);
    await file.write(wav);
    if (mine !== turn) return false;
    return new Promise<boolean>((resolve) => {
      const player = createAudioPlayer({ uri: file.uri });
      const over = (heard: boolean) => {
        if (now?.player !== player) return;
        now = null;
        player.remove();
        try {
          file.delete();
        } catch {
          /* the cache is cleared anyway */
        }
        resolve(heard);
      };
      now = { player, over };
      player.addListener('playbackStatusUpdate', (st) => st.didJustFinish && over(true));
      player.play();
    });
  };
  const hush = () => {
    turn++;
    now?.over(false);
  };
  return {
    async start() {
      // Recording stays on while Keo speaks (so you can talk over it), through the loudspeaker.
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: 'doNotMix', shouldRouteThroughEarpiece: false });
      await stream.start();
    },
    play(wav) {
      const mine = turn;
      const p = line.then(() => playNow(wav, mine));
      line = p.catch(() => undefined);
      return p;
    },
    hush,
    setMuted: (m) => void (muted.current = m),
    stop() {
      hush();
      try {
        stream.stop();
      } catch {
        /* stopped */
      }
      void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
    },
  };
}
