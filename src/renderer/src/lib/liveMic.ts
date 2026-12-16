/**
 * Live mode in the window: the microphone streamed to Keo (16 kHz, 16-bit mono, 100 ms at a time) while
 * Live mode is on, and Keo's short spoken replies played here (with echo cancellation on, Keo does not
 * hear its own voice, so the user can talk over it). The mic follows Live mode's state, however it was
 * started: the Live button, Ctrl+Shift+L or "Hey Keo, go live".
 */
import type { LiveView } from '@shared/ipc';
import { invoke, subscribe } from './api';
import { voice } from './voice';

type Listener = (v: LiveView) => void;

class LiveMic {
  private view: LiveView = { active: false, state: 'off', heard: '', last: null, queue: [], error: null };
  private listeners = new Set<Listener>();
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private node: ScriptProcessorNode | null = null;
  private pending: Int16Array[] = [];
  private pendingLen = 0;
  private started = false;

  /** Starts following Live mode (once, from the main window). */
  init(): void {
    if (this.started) return;
    this.started = true;
    subscribe('live:state', (v) => this.update(v));
    subscribe('live:say', ({ text }) => void this.say(text));
    void invoke('live:get', {}).then((v) => this.update(v)).catch(() => undefined);
  }

  get(): LiveView {
    return this.view;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async toggle(): Promise<void> {
    if (this.view.active) this.update(await invoke('live:stop', {}));
    else this.update(await invoke('live:start', { language: (navigator.language || 'en').slice(0, 2) }));
  }

  private update(v: LiveView): void {
    this.view = v;
    for (const fn of this.listeners) fn(v);
    if (v.active && !this.stream) void this.openMic();
    if (!v.active && this.stream) this.closeMic();
  }

  private async openMic(): Promise<void> {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
      this.ctx = new AudioContext({ sampleRate: 16000 });
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.node = this.ctx.createScriptProcessor(1024, 1, 1);
      this.node.onaudioprocess = (e) => {
        const f = e.inputBuffer.getChannelData(0);
        const pcm = new Int16Array(f.length);
        for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(f[i]! * 32767)));
        this.pending.push(pcm);
        this.pendingLen += pcm.length;
        // 100 ms frames (1600 samples at 16 kHz).
        if (this.pendingLen >= 1600) {
          const out = new Int16Array(this.pendingLen);
          let at = 0;
          for (const p of this.pending) {
            out.set(p, at);
            at += p.length;
          }
          this.pending = [];
          this.pendingLen = 0;
          void invoke('live:audio', { pcm: new Uint8Array(out.buffer) }).catch(() => undefined);
        }
      };
      src.connect(this.node);
      // A silent output keeps the processor running (nothing is played).
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      this.node.connect(mute).connect(this.ctx.destination);
    } catch {
      this.closeMic();
      void invoke('live:stop', {}).catch(() => undefined);
    }
  }

  private closeMic(): void {
    this.node?.disconnect();
    this.node = null;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.pending = [];
    this.pendingLen = 0;
  }

  private async say(text: string): Promise<void> {
    const s = await invoke('settings:get', {}).catch(() => null);
    const engine = s?.voice.ttsEngine ?? 'system';
    void invoke('live:speaking', { on: true }).catch(() => undefined);
    try {
      await voice.speak(text, engine, s?.voice.systemVoice ?? '');
    } finally {
      void invoke('live:speaking', { on: false }).catch(() => undefined);
    }
  }
}

export const liveMic = new LiveMic();
