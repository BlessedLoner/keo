/**
 * Live speech for Live mode: the microphone streamed to Keo Cloud (16 kHz, 16-bit mono PCM) over one
 * WebSocket, and the words coming back as the person talks — partial lines (to show and to start
 * early), final lines, and "end" when they pause. The sign-in is the first message on the socket.
 */
export interface LiveSocket {
  readonly readyState: number;
  /** Bytes waiting to leave this PC (they pile up when the internet is gone). */
  readonly bufferedAmount?: number;
  binaryType?: string;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface LiveSpeechDeps {
  /** https://cloud.heykeo.com/v1 */
  gatewayUrl: string;
  /** The user's fresh Keo sign-in (null: signed out). */
  token(): Promise<string | null>;
  WebSocket: new (url: string, protocols: string[]) => LiveSocket;
}

export interface LiveHandlers {
  onPartial?(text: string): void;
  onFinal?(text: string): void;
  /** The person paused: what they said since the last pause is complete. */
  onEnd?(): void;
  onError?(message: string): void;
  onClosed?(seconds: number): void;
}

export interface LiveSession {
  /** 16 kHz, 16-bit little-endian mono PCM. */
  send(pcm: Uint8Array): void;
  /** Ends the session: the last words come back first. */
  stop(): Promise<number>;
  readonly provider: string;
}

export class LiveSpeech {
  constructor(private readonly d: LiveSpeechDeps) {}

  async start(o: { provider?: 'deepgram' | 'speechmatics'; language?: string; hints?: string[] } & LiveHandlers): Promise<LiveSession> {
    const token = await this.d.token();
    if (!token) throw new Error('Sign in to your Keo account to use Live mode.');
    const base = this.d.gatewayUrl.replace(/^http/, 'ws');
    // The sign-in goes in the first message, never in the address or headers (so it stays out of logs).
    const ws = new this.d.WebSocket(`${base}/listen`, ['keo-listen']);
    ws.binaryType = 'arraybuffer';
    let provider = o.provider ?? '';
    let closedWith: number | null = null;
    let onClosed: ((s: number) => void) | null = null;
    const pending: Uint8Array[] = [];
    let ready = false;

    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Keo Cloud did not answer for live listening.')), 15_000);
      ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token, language: o.language ?? 'en', ...(o.provider ? { provider: o.provider } : {}), ...(o.hints?.length ? { hints: o.hints.slice(0, 50) } : {}) }));
      ws.onerror = () => {
        clearTimeout(t);
        reject(new Error('Keo could not reach Keo Cloud for live listening.'));
      };
      ws.onclose = (e) => {
        clearTimeout(t);
        reject(new Error(e.reason || 'Live listening was refused (sign in again, or check the plan).'));
      };
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        let m: { type?: string; text?: string; end?: boolean; message?: string; seconds?: number; provider?: string };
        try {
          m = JSON.parse(e.data) as typeof m;
        } catch {
          return;
        }
        if (m.type === 'ready') {
          provider = m.provider ?? provider;
          ready = true;
          clearTimeout(t);
          for (const p of pending.splice(0)) ws.send(p);
          resolve();
        } else if (m.type === 'partial' && m.text) o.onPartial?.(m.text);
        else if (m.type === 'final') {
          if (m.text) o.onFinal?.(m.text);
          if (m.end) o.onEnd?.();
        } else if (m.type === 'error') {
          if (!ready) {
            clearTimeout(t);
            reject(new Error(m.message ?? 'Live listening was refused.'));
          } else o.onError?.(m.message ?? 'Live listening stopped.');
        }
        else if (m.type === 'closed') {
          closedWith = m.seconds ?? 0;
          o.onClosed?.(closedWith);
          onClosed?.(closedWith);
        }
      };
    });
    // The line went without a goodbye (the internet dropped, the PC slept): whoever listens is told.
    const dropped = () => {
      if (closedWith !== null) return;
      closedWith = 0;
      o.onClosed?.(0);
      onClosed?.(0);
    };
    ws.onclose = dropped;
    ws.onerror = dropped;

    // The speech service hangs up after about 10 s without sound. When no audio has come for a while
    // (the microphone paused, or the computer was busy), a tenth of a second of silence keeps it open.
    let lastAudio = Date.now();
    const keepOpen = setInterval(() => {
      if (closedWith !== null) return clearInterval(keepOpen);
      if (ready && ws.readyState === 1 && Date.now() - lastAudio > 3000) {
        ws.send(new Uint8Array(3200));
        lastAudio = Date.now();
      }
    }, 1000);
    (keepOpen as { unref?: () => void }).unref?.();

    return {
      get provider() {
        return provider;
      },
      send(pcm: Uint8Array) {
        if (closedWith !== null) return;
        lastAudio = Date.now();
        // Sound piling up here (over 4 seconds of it) means nothing reaches Keo Cloud any more, even
        // when Windows still calls the line open.
        if (ready && (ws.readyState > 1 || (ws.bufferedAmount ?? 0) > 128_000)) {
          dropped();
          try {
            ws.close(1000, 'stalled');
          } catch {
            /* gone */
          }
          return;
        }
        if (ready && ws.readyState === 1) ws.send(pcm);
        else pending.push(pcm);
      },
      stop() {
        clearInterval(keepOpen);
        if (closedWith !== null) return Promise.resolve(closedWith);
        return new Promise<number>((resolve) => {
          const t = setTimeout(() => {
            try {
              ws.close(1000, 'done');
            } catch {
              /* closed */
            }
            resolve(closedWith ?? 0);
          }, 8000);
          onClosed = (s) => {
            clearTimeout(t);
            resolve(s);
          };
          try {
            ws.send(JSON.stringify({ type: 'stop' }));
          } catch {
            clearTimeout(t);
            resolve(0);
          }
        });
      },
    };
  }

  /**
   * A recording (16 kHz mono PCM) streamed at real speed, as if spoken now: the words heard, and how
   * long after the speech the first words and the last words came back (for comparing providers).
   */
  async transcribe(pcm: Uint8Array, o: { provider?: 'deepgram' | 'speechmatics'; language?: string } = {}): Promise<{ text: string; provider: string; firstWordsMs: number | null; lastWordsAfterEndMs: number | null; seconds: number; error?: string }> {
    const finals: string[] = [];
    let error: string | undefined;
    let first: number | null = null;
    let lastAt = 0;
    const t0 = Date.now();
    const s = await this.start({
      ...o,
      onPartial: () => (first ??= Date.now() - t0),
      onError: (m) => (error = m),
      onFinal: (text) => {
        first ??= Date.now() - t0;
        finals.push(text);
        lastAt = Date.now();
      },
    });
    const chunk = 3200; // 100 ms
    const started = Date.now();
    for (let at = 0; at < pcm.length; at += chunk) {
      s.send(pcm.subarray(at, Math.min(pcm.length, at + chunk)));
      const due = started + ((at + chunk) / 32000) * 1000;
      const wait = due - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    const spokenEnd = Date.now();
    const seconds = await s.stop();
    return { text: finals.join(' ').replace(/\s+/g, ' ').trim(), provider: s.provider, firstWordsMs: first, lastWordsAfterEndMs: lastAt ? Math.max(0, lastAt - spokenEnd) : null, seconds, ...(error ? { error } : {}) };
  }
}
