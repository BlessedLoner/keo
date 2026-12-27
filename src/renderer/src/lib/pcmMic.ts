import type { MicProblem } from '@shared/ipc';

/** Why the microphone did not open, in Keo's terms. */
export function micProblem(e: unknown): MicProblem {
  const name = (e as { name?: string } | null)?.name ?? '';
  return name === 'NotAllowedError' || name === 'SecurityError' ? 'blocked' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : 'failed';
}

/**
 * The microphone as a stream of 100 ms frames (16 kHz, 16-bit mono PCM), with echo cancellation on
 * so Keo does not hear its own voice. Used by Live mode and by real-time calls.
 */
export async function openPcmMic(onFrame: (pcm: Uint8Array<ArrayBuffer>) => void, onLevel?: (level: number) => void, onGone?: () => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
  // Unplugged, switched off or taken away by Windows: whoever listens is told, once.
  let closed = false;
  for (const t of stream.getTracks())
    t.addEventListener('ended', () => {
      if (closed) return;
      closed = true;
      onGone?.();
    });
  const ctx = new AudioContext({ sampleRate: 16000 });
  const src = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(1024, 1, 1);
  let pending: Int16Array[] = [];
  let pendingLen = 0;
  node.onaudioprocess = (e) => {
    const f = e.inputBuffer.getChannelData(0);
    const pcm = new Int16Array(f.length);
    let sum = 0;
    for (let i = 0; i < f.length; i++) {
      const v = f[i]!;
      sum += v * v;
      pcm[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    }
    onLevel?.(Math.min(1, Math.sqrt(sum / f.length) * 6));
    pending.push(pcm);
    pendingLen += pcm.length;
    // 100 ms frames (1600 samples at 16 kHz).
    if (pendingLen >= 1600) {
      const out = new Int16Array(pendingLen);
      let at = 0;
      for (const p of pending) {
        out.set(p, at);
        at += p.length;
      }
      pending = [];
      pendingLen = 0;
      onFrame(new Uint8Array(out.buffer));
    }
  };
  src.connect(node);
  // A silent output keeps the processor running (nothing is played).
  const mute = ctx.createGain();
  mute.gain.value = 0;
  node.connect(mute).connect(ctx.destination);
  return () => {
    closed = true;
    node.onaudioprocess = null;
    node.disconnect();
    void ctx.close().catch(() => undefined);
    stream.getTracks().forEach((t) => t.stop());
  };
}
