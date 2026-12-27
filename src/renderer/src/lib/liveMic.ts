/**
 * Live mode in the window: the microphone streamed to Keo (16 kHz, 16-bit mono, 100 ms at a time) while
 * Live mode is on, and Keo's short spoken replies played here (with echo cancellation on, Keo does not
 * hear its own voice, so the user can talk over it). The mic follows Live mode's state, however it was
 * started: the Live button, Ctrl+Shift+L or "Hey Keo, go live".
 */
import type { LiveView } from '@shared/ipc';
import { invoke, subscribe } from './api';
import { micProblem, openPcmMic } from './pcmMic';
import { voice } from './voice';

type Listener = (v: LiveView) => void;

class LiveMic {
  private view: LiveView = { active: false, state: 'off', heard: '', last: null, queue: [], error: null };
  private listeners = new Set<Listener>();
  private closeStream: (() => void) | null = null;
  private opening = false;
  /** Replies being said now (one may start before the one before it has ended). */
  private talking = 0;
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
    if (v.active && !this.closeStream && !this.opening) void this.openMic();
    if (!v.active && this.closeStream) this.closeMic();
  }

  private async openMic(again = false): Promise<void> {
    if (this.closeStream) return;
    this.opening = true;
    try {
      const close = await openPcmMic((pcm) => void invoke('live:audio', { pcm }).catch(() => undefined), undefined, () => {
        // The microphone went away: the one Windows uses now is tried before giving up.
        this.closeMic();
        if (this.view.active) void this.openMic(true);
      });
      // Live was turned off while the microphone was opening.
      if (!this.view.active) close();
      else this.closeStream = close;
    } catch (e) {
      void invoke('live:stop', { problem: again ? 'lost' : micProblem(e) }).catch(() => undefined);
    } finally {
      this.opening = false;
    }
  }

  private closeMic(): void {
    this.closeStream?.();
    this.closeStream = null;
  }

  private async say(text: string): Promise<void> {
    const s = await invoke('settings:get', {}).catch(() => null);
    const engine = s?.voice.ttsEngine ?? 'system';
    this.talking++;
    void invoke('live:speaking', { on: true }).catch(() => undefined);
    try {
      await voice.speak(text, engine, s?.voice.systemVoice ?? '');
    } finally {
      if (--this.talking === 0) void invoke('live:speaking', { on: false }).catch(() => undefined);
    }
  }
}

export const liveMic = new LiveMic();
