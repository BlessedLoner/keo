/**
 * When the app fails: a short report the user can choose to send. It holds the error and where in
 * Keo's code it happened, never chats, files or sign-ins. Pure; tested.
 */

export interface Crash {
  message: string;
  stack: string;
  at: string;
  version: string;
  platform: string;
}

/** Takes out anything personal an error text can carry: emails, tokens, links' values, file names. */
export function scrub(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[token]')
    .replace(/\b(Bearer|ExponentPushToken\[|ExpoPushToken\[)\s*[^\s\]]+\]?/gi, '[token]')
    .replace(/(\w+:\/\/[^\s?#"')]+)[?#][^\s"')]*/g, '$1')
    .replace(/file:\/\/[^\s"')]+/g, '[file]')
    .replace(/content:\/\/[^\s"')]+/g, '[file]')
    .replace(/\+?\d[\d\s-]{8,}\d/g, '[number]');
}

/** Small enough for the phone's secure storage (2 KB), which is where a crash waits for the next start. */
export function toCrash(e: unknown, o: { now?: number; version: string; platform: string; where?: string | null }): Crash {
  const err = e instanceof Error ? e : new Error(typeof e === 'string' ? e : 'Unknown error');
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  return {
    message: cut(scrub(`${err.name}: ${err.message}`), 300),
    stack: cut(scrub([o.where, err.stack].filter(Boolean).join('\n')), 1100),
    at: new Date(o.now ?? Date.now()).toISOString(),
    version: o.version,
    platform: o.platform,
  };
}

/** Sends it to Keo's problem reports (the user pressed Send). Returns the report's number. */
export async function sendCrash(c: Crash, d: { fetch: (url: string, init?: RequestInit) => Promise<Response>; gatewayUrl: string; token: () => Promise<string | null> }): Promise<string> {
  const token = await d.token().catch(() => null);
  if (!token) throw new Error('Sign in to send the report.');
  const r = await d
    .fetch(`${d.gatewayUrl}/report`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ message: `Keo Mobile stopped: ${c.message}`, report: `${c.at}\nKeo Mobile ${c.version} on ${c.platform}\n\n${c.stack}`, version: `mobile ${c.version}` }) })
    .catch(() => null);
  if (!r) throw new Error('Keo could not reach Keo Cloud. Check your internet connection.');
  const j = (await r.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
  if (!r.ok || !j.id) throw new Error(j.error?.message ?? `The report could not be sent (${r.status}).`);
  return j.id;
}
