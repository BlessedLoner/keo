import type { Transcriber } from './studioService';

/**
 * Keo decides itself how speech is heard: the best way first, and when that one stops working half
 * way (the day's allowance is used up, no internet, too little memory) the next one carries on from
 * the same piece. The user is never asked, and never sees which one it was.
 */
export interface HearingWay extends Transcriber {
  destination: string;
  /** Gets it ready (a first-time download); `say` tells the user how far it is. */
  ready?: (signal: AbortSignal, say: (message: string) => void) => Promise<void>;
}

/** The service says the plan's allowance is used up, or not there. */
export const outOfAllowance = (e: unknown): boolean => ['feature_limit', 'feature_not_in_plan', 'plan_limit', 'budget'].includes((e as { code?: string })?.code ?? '') || (e as { status?: number })?.status === 402 || /allowance|not in the .* plan|resets at|out of credit|insufficient|quota/i.test(e instanceof Error ? e.message : String(e));
/** Trying the same again cannot help. */
const hopeless = (e: unknown) => outOfAllowance(e) || [401, 403].includes((e as { status?: number })?.status ?? 0) || ['quota', 'auth'].includes((e as { kind?: string })?.kind ?? '');

/** What went wrong in words for the user (the reason itself is in the log). */
const plainly = (e: unknown): Error => {
  if (outOfAllowance(e)) return Object.assign(new Error('Keo has listened as much as your plan allows for today. It can carry on tomorrow.', { cause: e }), { code: 'feature_limit' });
  if (hopeless(e)) return Object.assign(new Error('Keo could not listen: sign in to your Keo account again, then carry on.', { cause: e }), { status: 401 });
  // Something on this PC the user can put right.
  if (e instanceof Error && /free space/.test(e.message)) return e;
  return new Error('Keo could not listen just now. Check the internet connection, then carry on.', { cause: e });
};

export function firstThatWorks(ways: HearingWay[], o: { say?: ((message: string) => void) | undefined; switched?: (from: string, to: string, why: unknown) => void; retryDelayMs?: number | undefined }): (Transcriber & { destination: string }) | null {
  if (!ways.length) return null;
  let at = 0;
  const fails = ways.map(() => 0);
  let spent: unknown = null;
  const used = new Set<string>();
  const prepared = new Map<number, Promise<void>>();
  const now = () => ways[at]!;
  return {
    get destination() {
      return used.size ? [...used].join(', then ') : now().destination;
    },
    get local() {
      return !!now().local;
    },
    get rough() {
      return !!now().rough;
    },
    timed: async (wav, signal) => {
      for (;;) {
        const k = at;
        const way = ways[k]!;
        let ready = false;
        try {
          if (way.ready) {
            if (!prepared.has(k)) prepared.set(k, way.ready(signal, o.say ?? (() => undefined)));
            await prepared.get(k);
          }
          ready = true;
          const got = way.words ? { text: '', words: await way.words(wav, signal) } : way.timed ? await way.timed(wav, signal) : { text: (await way.text?.(wav, signal)) ?? '' };
          fails[k] = 0;
          used.add(way.destination);
          return got;
        } catch (e) {
          if (signal.aborted) throw e;
          fails[k]!++;
          if (outOfAllowance(e)) spent ??= e;
          if (ready && !hopeless(e) && fails[k]! < 3) {
            await new Promise((r) => setTimeout(r, o.retryDelayMs ?? 1500 * fails[k]! * fails[k]!));
            continue;
          }
          prepared.delete(k);
          if (at !== k) continue;
          // Nothing left: a used-up day is what the user can do something about, so that is said.
          if (k + 1 >= ways.length) throw plainly(spent ?? e);
          at = k + 1;
          o.switched?.(way.destination, ways[at]!.destination, e);
        }
      }
    },
  };
}
