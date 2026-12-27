/**
 * A real-time call's microphone: open for the whole call (like a phone call), streamed to Keo, which
 * hears when the user stops talking and when they talk over it. Opened and closed by Keo's main
 * process; this window only holds the microphone.
 */
import { invoke } from './api';
import { levelBus } from './levelBus';
import { micProblem, openPcmMic } from './pcmMic';
import { voice } from './voice';

let close: (() => void) | null = null;
let wanted = false;

/** Whether a real-time call's microphone is open in this window. */
export const callMicOpen = (): boolean => close !== null;

export async function callMic(on: boolean, again = false): Promise<void> {
  wanted = on;
  if (!on) {
    close?.();
    close = null;
    if (!voice.get().speaking) levelBus.reset();
    return;
  }
  if (close) return;
  try {
    const c = await openPcmMic(
      (pcm) => void invoke('call:audio', { pcm }).catch(() => undefined),
      // The call's wave follows the user's voice while Keo is not talking.
      (level) => {
        if (!voice.get().speaking) levelBus.set(level, 'mic');
      },
      () => {
        // The microphone went away mid-call: the one Windows uses now is tried before giving up.
        close?.();
        close = null;
        if (wanted) void callMic(true, true);
      },
    );
    if (!wanted) return c();
    close = c;
  } catch (e) {
    // No microphone: the call cannot hear the user, so it ends with a clear reason on screen.
    void invoke('voice:modeStop', { problem: again ? 'lost' : micProblem(e) }).catch(() => undefined);
  }
}
