/**
 * Listening that stays on: when the line to Keo Cloud drops (the internet, the speech service, or the
 * 15 minutes one line may last), it is opened again by itself and the words said meanwhile are sent
 * once it is back. Only when it cannot be opened again is it over — and then it says so.
 */
import type { LiveHandlers, LiveSession, LiveSpeech } from './liveSpeech';

type StartOptions = Parameters<LiveSpeech['start']>[0];

export interface SteadyHandlers extends LiveHandlers {
  /** The line dropped and is being opened again (true), or is back (false). */
  onReconnecting?(on: boolean): void;
  /** It could not be opened again: nothing is heard from now on. */
  onLost?(message: string): void;
}

/** Sound kept while the line is down (16 kHz, 16-bit): about 8 seconds. */
const KEEP_BYTES = 8 * 32_000;

export class SteadySpeech {
  constructor(
    private readonly speech: Pick<LiveSpeech, 'start'>,
    private readonly o: { delaysMs?: number[]; shortMs?: number } = {},
  ) {}

  /** The first line opens or fails as usual; only a line that was open is opened again. */
  async start(o: Omit<StartOptions, keyof LiveHandlers> & SteadyHandlers): Promise<LiveSession> {
    const delays = this.o.delaysMs ?? [0, 800, 2500, 6000];
    let line: LiveSession | null = null;
    let over = false;
    let failures = 0;
    let openedAt = 0;
    let why = '';
    let kept: Uint8Array[] = [];
    let keptBytes = 0;

    const open = async (): Promise<LiveSession> => {
      let mine: LiveSession | null = null;
      let closed = false;
      const s = await this.speech.start({
        ...o,
        onPartial: (t) => !closed && o.onPartial?.(t),
        // The last words still count while the line is being closed.
        onFinal: (t) => o.onFinal?.(t),
        onEnd: () => o.onEnd?.(),
        // Every problem is followed by the line closing: what to do is decided there.
        onError: (m) => (why = m),
        onClosed: (sec) => {
          if (closed) return;
          closed = true;
          if (over) return o.onClosed?.(sec);
          if (mine && line === mine) void reopen();
        },
      });
      mine = s;
      openedAt = Date.now();
      if (closed) throw new Error(why || 'Live listening closed at once.');
      return s;
    };

    const reopen = async (): Promise<void> => {
      line = null;
      // A line that closes again and again right after opening is not a hiccup.
      failures = Date.now() - openedAt < (this.o.shortMs ?? 5000) ? failures + 1 : 0;
      o.onReconnecting?.(true);
      while (!over && failures < delays.length) {
        const ms = delays[failures]!;
        if (ms) await new Promise((r) => setTimeout(r, ms));
        if (over) return;
        try {
          const s = await open();
          if (over) return void s.stop().catch(() => 0);
          line = s;
          for (const p of kept) s.send(p);
          kept = [];
          keptBytes = 0;
          why = '';
          o.onReconnecting?.(false);
          return;
        } catch (e) {
          why = e instanceof Error ? e.message : String(e);
          failures++;
        }
      }
      if (over) return;
      over = true;
      o.onLost?.(why);
      o.onClosed?.(0);
    };

    line = await open();
    const provider = line.provider;
    return {
      get provider() {
        return line?.provider ?? provider;
      },
      send(pcm) {
        if (over) return;
        if (line) return line.send(pcm);
        kept.push(pcm);
        keptBytes += pcm.length;
        while (keptBytes > KEEP_BYTES) keptBytes -= kept.shift()!.length;
      },
      async stop() {
        over = true;
        const s = line;
        line = null;
        return s ? s.stop() : 0;
      },
    };
  }
}
