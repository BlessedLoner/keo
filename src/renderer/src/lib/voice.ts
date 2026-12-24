import { invoke } from './api';
import { speechParts } from '@shared/speech';
import { levelBus } from './levelBus';

export interface VoiceState {
  recording: boolean;
  transcribing: boolean;
  speaking: boolean;
  /** How the speaking animation is driven, so the UI never overstates sync. */
  speakingSync: 'amplitude' | 'word-boundaries' | null;
  micPermission: 'unknown' | 'granted' | 'denied';
  error: string | null;
}

type Listener = (s: VoiceState) => void;

const MAX_RECORDING_MS = 120_000;

/**
 * Voice controller. Recording only happens between an explicit start and
 * stop (push-to-talk); the microphone stream is released immediately after.
 * Audio is kept in memory and sent only to the configured STT provider.
 */
class VoiceController {
  private state: VoiceState = { recording: false, transcribing: false, speaking: false, speakingSync: null, micPermission: 'unknown', error: null };
  private listeners = new Set<Listener>();
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private ctx: AudioContext | null = null;
  private raf = 0;
  private stopTimer = 0;
  private audio: HTMLAudioElement | null = null;
  /** Bumped by every new utterance and by stopSpeaking: speech fetched for an older one is dropped. */
  private speechSeq = 0;
  /** Ends the clip that is playing now (stopSpeaking), so a waiting speak() returns at once. */
  private endClip: (() => void) | null = null;
  /** Continuous speech: parts said back to back; a cloud part's audio is fetched as soon as it is queued. */
  private queue: Array<{ text: string; engine: 'system' | 'openai'; systemVoice: string; audio?: Promise<{ audio: Uint8Array; mimeType: string }>; seq: number; resolve: (r: 'spoken' | 'no_start' | 'skipped') => void }> = [];
  /** The voice this conversation is in, from the first thing said to its end: a call never changes voice. */
  private conversationVoice: 'cloud' | 'system' | null = null;
  private draining = false;
  private audioUrl: string | null = null;
  private resolveRecording: ((text: string | null) => void) | null = null;

  get(): VoiceState {
    return this.state;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(p: Partial<VoiceState>): void {
    this.state = { ...this.state, ...p };
    for (const l of this.listeners) l(this.state);
  }

  private audioCtx(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') this.ctx = new AudioContext();
    return this.ctx;
  }

  private vad: { speechAt: number; quietSince: number; startedAt: number; floor?: number } | null = null;

  private meter(analyser: AnalyserNode, from: 'mic' | 'playback'): void {
    const buf = new Uint8Array(analyser.fftSize);
    const loop = () => {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) {
        const x = (v - 128) / 128;
        sum += x * x;
      }
      const level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
      levelBus.set(level, from);
      // Voice-activity detection for hands-free commands: stop after ~1.3 s of
      // silence following speech, or give up after 7 s without speech.
      if (from === 'mic' && this.vad) {
        const now = performance.now();
        // The room's own noise (first moments, and whenever it is quieter): speech is clearly above it.
        // A soft voice in a quiet room still counts; a fan or street noise does not.
        this.vad.floor = this.vad.floor === undefined ? level : Math.min(level, this.vad.floor * 0.995 + level * 0.005);
        const threshold = Math.min(0.2, Math.max(0.06, this.vad.floor * 2.5 + 0.03));
        if (level > threshold) {
          this.vad.speechAt = now;
          this.vad.quietSince = 0;
        } else if (this.vad.speechAt && !this.vad.quietSince) this.vad.quietSince = now;
        // A natural pause to think is not the end: 1.6 s of quiet is.
        if (this.vad.speechAt && this.vad.quietSince && now - this.vad.quietSince > 1600) {
          this.vad = null;
          this.stop();
          return;
        }
        if (!this.vad.speechAt && now - this.vad.startedAt > 7000) {
          this.vad = null;
          this.abort();
          return;
        }
      }
      this.raf = this.next(loop, from);
    };
    this.cancelTick();
    this.raf = this.next(loop, from);
  }

  /**
   * The microphone meter (and its silence detection) runs on a timer, not on
   * animation frames: those stop while the window is minimized or hidden, and
   * hands-free listening must keep working then.
   */
  private tickIsTimer = false;
  private next(fn: () => void, from: 'mic' | 'playback'): number {
    this.tickIsTimer = from === 'mic' || document.hidden;
    return this.tickIsTimer ? window.setTimeout(fn, 40) : requestAnimationFrame(fn);
  }

  private cancelTick(): void {
    if (this.tickIsTimer) window.clearTimeout(this.raf);
    else cancelAnimationFrame(this.raf);
  }

  private stopMeter(): void {
    this.cancelTick();
    levelBus.reset();
  }

  /** Starts recording. Resolves with the transcript when stop() is called. */
  async start(opts: { autoStop?: boolean } = {}): Promise<string | null> {
    if (this.state.recording || this.state.transcribing) return null;
    this.set({ error: null });
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
      this.set({ micPermission: 'granted' });
    } catch (e) {
      const denied = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      this.set({ micPermission: denied ? 'denied' : this.state.micPermission, error: denied ? 'Microphone access was denied.' : 'No microphone is available.' });
      return null;
    }
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    this.recorder = new MediaRecorder(this.stream, { mimeType: mime });
    this.chunks = [];
    this.recorder.ondataavailable = (ev) => {
      if (ev.data.size) this.chunks.push(ev.data);
    };
    const ctx = this.audioCtx();
    const src = ctx.createMediaStreamSource(this.stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    this.vad = opts.autoStop ? { speechAt: 0, quietSince: 0, startedAt: performance.now() } : null;
    this.meter(analyser, 'mic');
    this.recorder.start(250);
    this.set({ recording: true });
    this.stopTimer = window.setTimeout(() => this.stop(), MAX_RECORDING_MS);
    return new Promise((resolve) => {
      this.resolveRecording = resolve;
    });
  }

  /** Stops recording and transcribes. */
  stop(): void {
    const rec = this.recorder;
    if (!rec || rec.state === 'inactive') return;
    window.clearTimeout(this.stopTimer);
    rec.onstop = async () => {
      this.release();
      this.set({ recording: false, transcribing: true });
      const blob = new Blob(this.chunks, { type: 'audio/webm' });
      this.chunks = [];
      let text: string | null = null;
      try {
        if (blob.size < 2000) throw new Error('The recording was too short.');
        // Sent as WAV (16 kHz mono), which every speech service understands; the raw recording if it cannot be decoded.
        const wav = await toWav(blob).catch(() => null);
        const audio = wav ?? new Uint8Array(await blob.arrayBuffer());
        text = (await invoke('voice:transcribe', { audio, mimeType: wav ? 'audio/wav' : 'audio/webm' })).text;
        if (!text) this.set({ error: 'No speech was recognised.' });
      } catch (e) {
        this.set({ error: e instanceof Error ? e.message : String(e) });
      } finally {
        this.set({ transcribing: false });
        this.resolveRecording?.(text);
        this.resolveRecording = null;
      }
    };
    rec.stop();
  }

  /** Discards the current recording without transcribing. */
  abort(): void {
    window.clearTimeout(this.stopTimer);
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = null;
      this.recorder.stop();
    }
    this.chunks = [];
    this.release();
    this.set({ recording: false });
    this.resolveRecording?.(null);
    this.resolveRecording = null;
  }

  private release(): void {
    this.stopMeter();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.recorder = null;
  }

  // -- speech output ----------------------------------------------------------

  /** 'keo' and 'openai' are both cloud voices: the audio comes from the main process (voice:speak). */
  async speak(text: string, engine: 'system' | 'openai' | 'keo' | 'none', systemVoice: string): Promise<void> {
    this.stopSpeaking();
    const clean = speakable(text);
    if (!clean || engine === 'none') return;
    this.set({ error: null });
    if (engine === 'system') {
      if (!('speechSynthesis' in window)) {
        this.set({ error: 'System speech is not available.' });
        return;
      }
      const u = new SpeechSynthesisUtterance(clean);
      // The chosen voice; otherwise an English one (Windows' default voice can be another language).
      const voices = speechSynthesis.getVoices();
      const v = voices.find((x) => x.name === systemVoice) ?? voices.find((x) => /^en[-_]/i.test(x.lang) && x.localService) ?? voices.find((x) => /^en[-_]/i.test(x.lang));
      if (v) u.voice = v;
      u.lang = v?.lang ?? 'en-US';
      let env = 0;
      const decay = () => {
        env *= 0.88;
        levelBus.set(env, 'playback');
        this.raf = this.next(decay, 'playback');
      };
      u.onstart = () => {
        this.set({ speaking: true, speakingSync: 'word-boundaries' });
        this.raf = this.next(decay, 'playback');
      };
      u.onboundary = () => {
        env = 0.85;
      };
      // Resolves when the voice has finished (or was stopped), so callers know when Keo is talking —
      // Live mode lets the user talk over it only while it is.
      await new Promise<void>((resolve) => {
        const safety = setTimeout(() => end(), 8000 + clean.length * 120);
        function end(this: void) {
          clearTimeout(safety);
          resolve();
        }
        const finish = () => {
          this.stopMeter();
          this.set({ speaking: false, speakingSync: null });
          end();
        };
        u.onend = finish;
        u.onerror = finish;
        speechSynthesis.speak(u);
      });
      return;
    }
    // Cloud voice: the reply is fetched and played sentence by sentence (the next part downloads
    // while one plays), so speech starts after the first short sentence, not the whole text.
    const seq = this.speechSeq;
    const parts = speechParts(clean.slice(0, 4000));
    this.set({ speaking: true, speakingSync: null });
    let played = false;
    try {
      let next: Promise<{ audio: Uint8Array; mimeType: string }> | null = invoke('voice:speak', { text: parts[0]! });
      for (let i = 0; i < parts.length && next; i++) {
        const clip = await next;
        if (seq !== this.speechSeq) return; // stopped or replaced meanwhile: never play late
        next = i + 1 < parts.length ? invoke('voice:speak', { text: parts[i + 1]! }) : null;
        next?.catch(() => undefined);
        await this.playClip(clip, seq);
        played = true;
        if (seq !== this.speechSeq) return;
      }
    } catch (e) {
      if (seq === this.speechSeq) this.set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (seq === this.speechSeq) {
        this.lastPlayed = played;
        this.stopSpeaking();
      }
    }
  }

  /** Whether the last cloud utterance played at least one part (read by speakAndWait). */
  private lastPlayed = false;

  /** Plays one fetched clip; resolves when it ends, fails or is stopped. */
  private playClip(clip: { audio: Uint8Array; mimeType: string }, seq: number): Promise<void> {
    return new Promise<void>((resolve) => {
      if (seq !== this.speechSeq) return resolve();
      const url = URL.createObjectURL(new Blob([clip.audio as BlobPart], { type: clip.mimeType }));
      const el = new Audio(url);
      this.audio = el;
      this.audioUrl = url;
      const done = () => {
        if (this.endClip === done) this.endClip = null;
        this.stopMeter();
        if (this.audio === el) this.audio = null;
        URL.revokeObjectURL(url);
        if (this.audioUrl === url) this.audioUrl = null;
        resolve();
      };
      this.endClip = done;
      try {
        const ctx = this.audioCtx();
        const src = ctx.createMediaElementSource(el);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        src.connect(analyser);
        analyser.connect(ctx.destination);
        el.onplay = () => {
          this.set({ speaking: true, speakingSync: 'amplitude' });
          this.meter(analyser, 'playback');
        };
        void ctx.resume().catch(() => undefined);
      } catch {
        /* no level meter: plain playback */
      }
      el.onended = done;
      el.onerror = () => {
        this.set({ error: 'Audio playback failed.' });
        done();
      };
      el.play().catch(() => done());
    });
  }

  /**
   * Speaks and resolves once playback has finished: 'spoken', or 'no_start' when the voice never
   * began (it is then cancelled, so it cannot start late — while Keo listens, or after voice mode).
   * A Windows voice can take several seconds to start the first time.
   */
  async speakAndWait(text: string, engine: 'system' | 'openai' | 'keo' | 'none', systemVoice: string): Promise<'spoken' | 'no_start'> {
    if (engine === 'openai' || engine === 'keo') {
      // The cloud voice resolves when it has finished (or was stopped).
      this.lastPlayed = false;
      await this.speak(text, engine, systemVoice);
      return this.lastPlayed ? 'spoken' : 'no_start';
    }
    await this.speak(text, engine === 'none' ? 'system' : engine, systemVoice);
    const started = performance.now();
    while (!this.state.speaking && performance.now() - started < 15_000) await new Promise((r) => setTimeout(r, 50));
    if (!this.state.speaking) {
      this.stopSpeaking();
      return 'no_start';
    }
    while (this.state.speaking && performance.now() - started < 120_000) await new Promise((r) => setTimeout(r, 100));
    return 'spoken';
  }

  /** Loads the system voice ahead of time (silently), so the first spoken reply starts promptly. */
  prime(): void {
    if (!('speechSynthesis' in window) || speechSynthesis.speaking) return;
    const u = new SpeechSynthesisUtterance('.');
    u.volume = 0;
    speechSynthesis.speak(u);
  }

  /**
   * Queues one part of a reply and resolves when it has been said ('spoken'), or 'no_start' when the
   * voice could not say it. Parts play one after another without a gap (the next part's audio is
   * already downloading while one plays), so a reply sounds like one continuous answer.
   */
  enqueue(text: string, engine: 'system' | 'openai' | 'keo' | 'none', systemVoice: string): Promise<'spoken' | 'no_start' | 'skipped'> {
    const clean = speakable(text);
    if (!clean) return Promise.resolve('spoken');
    const eng = engine === 'openai' || engine === 'keo' ? 'openai' : 'system';
    return new Promise((resolve) => {
      const item: (typeof this.queue)[number] = { text: clean, engine: eng, systemVoice, seq: this.speechSeq, resolve };
      if (eng === 'openai') {
        item.audio = invoke('voice:speak', { text: clean.slice(0, 4000) });
        item.audio.catch(() => undefined);
      }
      this.queue.push(item);
      void this.drain();
    });
  }

  /** A voice conversation or call began or ended: the next one starts in Keo's voice again. */
  newConversation(): void {
    this.conversationVoice = null;
  }

  /** Plays a voice's sample (choosing Keo's voice). */
  async playSample(clip: { audio: Uint8Array; mimeType: string }): Promise<void> {
    this.stopSpeaking();
    const seq = this.speechSeq;
    this.set({ error: null });
    await this.playClip(clip, seq);
    if (seq === this.speechSeq) this.stopSpeaking();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length) {
        const item = this.queue.shift()!;
        if (item.seq !== this.speechSeq) {
          item.resolve('spoken'); // stopped meanwhile: dropped, never said late
          continue;
        }
        this.set({ speaking: true, speakingSync: null, error: null });
        let ok = false;
        if (item.engine === 'openai' && this.conversationVoice !== 'system') {
          try {
            // A failed download is tried once more before anything else says it.
            const clip = await item.audio!.catch(() => invoke('voice:speak', { text: item.text.slice(0, 4000) }));
            if (item.seq === this.speechSeq) {
              await this.playClip(clip, item.seq);
              ok = true;
              this.conversationVoice = 'cloud';
            }
          } catch (e) {
            if (item.seq === this.speechSeq) this.set({ error: e instanceof Error ? e.message : String(e) });
          }
          if (!ok && item.seq === this.speechSeq) {
            // Once Keo's voice has spoken in this conversation, a part it could not say is skipped (the
            // reason is on screen) rather than said in another voice; before that, the system voice
            // takes the whole conversation.
            if (this.conversationVoice === 'cloud') {
              item.resolve('skipped');
              continue;
            }
            this.conversationVoice = 'system';
            ok = await this.utter(item.text, item.systemVoice, item.seq);
          }
        } else ok = await this.utter(item.text, item.systemVoice, item.seq);
        item.resolve(ok || item.seq !== this.speechSeq ? 'spoken' : 'no_start');
      }
    } finally {
      this.draining = false;
      this.stopMeter();
      if (!this.queue.length && this.state.speaking) this.set({ speaking: false, speakingSync: null });
    }
  }

  /** One system-voice utterance, without cancelling what is queued; false when it never started. */
  private utter(text: string, systemVoice: string, seq: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window)) return resolve(false);
      const u = new SpeechSynthesisUtterance(text);
      const voices = speechSynthesis.getVoices();
      const v = voices.find((x) => x.name === systemVoice) ?? voices.find((x) => /^en[-_]/i.test(x.lang) && x.localService) ?? voices.find((x) => /^en[-_]/i.test(x.lang));
      if (v) u.voice = v;
      u.lang = v?.lang ?? 'en-US';
      let started = false;
      let env = 0;
      const decay = () => {
        env *= 0.88;
        levelBus.set(env, 'playback');
        this.raf = this.next(decay, 'playback');
      };
      u.onstart = () => {
        started = true;
        this.set({ speaking: true, speakingSync: 'word-boundaries' });
        this.raf = this.next(decay, 'playback');
      };
      u.onboundary = () => {
        env = 0.85;
      };
      const done = (ok: boolean) => {
        clearTimeout(t);
        if (this.endClip === end) this.endClip = null;
        resolve(ok);
      };
      const end = () => done(started);
      u.onend = end;
      u.onerror = end;
      this.endClip = end;
      // A cold Windows voice can take seconds to start; give up (and cancel it) after 15 s.
      const t = setTimeout(() => {
        if (!started && seq === this.speechSeq) {
          speechSynthesis.cancel();
          done(false);
        }
      }, 15_000);
      speechSynthesis.speak(u);
    });
  }

  stopSpeaking(): void {
    for (const item of this.queue.splice(0)) item.resolve('spoken');
    this.speechSeq++;
    const end = this.endClip;
    this.endClip = null;
    end?.();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    if (this.audio) {
      this.audio.pause();
      this.audio = null;
    }
    if (this.audioUrl) {
      URL.revokeObjectURL(this.audioUrl);
      this.audioUrl = null;
    }
    this.stopMeter();
    if (this.state.speaking) this.set({ speaking: false, speakingSync: null });
  }
}

/** Removes code blocks and Markdown syntax so speech stays natural. */
export function speakable(md: string): string {
  return md
    // Keo's own notes about a reply are for the screen, never read aloud.
    .replace(/^>\s*⚠.*$/gm, '')
    .replace(/```[\s\S]*?```/g, ' (code omitted) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_#>]+/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export const voice = new VoiceController();

/** A recording as a 16 kHz mono 16-bit WAV file (what speech-to-text services read best). */
async function toWav(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  const ctx = new AudioContext();
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer()).finally(() => void ctx.close());
  const rate = 16000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const tag = (at: number, t: string) => [...t].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  out.setUint32(4, 36 + pcm.length * 2, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  tag(36, 'data');
  out.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i]!)) * 0x7fff, true);
  return new Uint8Array(out.buffer);
}
