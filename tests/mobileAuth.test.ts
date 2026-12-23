import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base64url, KeoAuth, SIGNED_IN_LINK, type Session } from '../mobile/src/lib/auth';
import { scrub, sendCrash, toCrash } from '../mobile/src/lib/crash';

/** The phone's sign-in against a fake Supabase and a fake Keo Cloud (no network, no browser). */
function phone(answer: (path: string, body: Record<string, unknown>, init?: RequestInit) => [number, unknown] | 'offline', o: { googleOn?: boolean } = {}) {
  const w = { clock: 1_000_000, saved: null as string | null, pending: null as string | null, opened: [] as string[], calls: [] as Array<{ url: string; body: Record<string, unknown> }>, changes: [] as Array<Session | null> };
  const box = (k: 'saved' | 'pending') => ({ get: async () => w[k], set: async (v: string) => void (w[k] = v), delete: async () => void (w[k] = null) });
  const make = () =>
    new KeoAuth({
      supabaseUrl: 'https://db.test',
      anonKey: 'anon',
      gatewayUrl: 'https://cloud.test/v1',
      accountPageUrl: 'https://cloud.test/account',
      now: () => w.clock,
      storage: box('saved'),
      changed: (s) => w.changes.push(s),
      google: { open: async (u) => void w.opened.push(u), pending: box('pending'), randomBytes: (n) => new Uint8Array(crypto.randomBytes(n)), sha256: async (t) => new Uint8Array(crypto.createHash('sha256').update(t).digest()) },
      fetch: async (url, init) => {
        if (url.endsWith('/auth/v1/settings')) return new Response(JSON.stringify({ external: { google: o.googleOn !== false } }));
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        w.calls.push({ url, body });
        const a = answer(url.replace(/^https:\/\/(db\.test\/auth\/v1|cloud\.test\/v1)\//, ''), body, init);
        if (a === 'offline') throw new TypeError('Network request failed');
        return new Response(JSON.stringify(a[1]), { status: a[0] });
      },
    });
  return { w, make, auth: make() };
}
const tokens = { access_token: 'a1', refresh_token: 'r1', expires_in: 3600, user: { id: 'u-ana', email: 'ana@example.test' } };

describe('Keo Mobile: creating an account and a new password', () => {
  it('asks for the email to be confirmed, then signs in once it is', async () => {
    let confirmed = false;
    const { w, auth } = phone((p) => (p.startsWith('signup') ? [200, { id: 'u-ana', identities: [{}] }] : confirmed ? [200, tokens] : [400, { error_code: 'email_not_confirmed', msg: 'Email not confirmed' }]));
    expect(await auth.signUp(' Ana@Example.test ', 'long-password')).toEqual({ needsConfirmation: true });
    expect(w.calls[0]).toEqual({ url: `https://db.test/auth/v1/signup?redirect_to=${encodeURIComponent('https://cloud.test/account')}`, body: { email: 'ana@example.test', password: 'long-password' } });
    expect(w.saved).toBeNull();
    await expect(auth.signIn('ana@example.test', 'long-password')).rejects.toMatchObject({ kind: 'unconfirmed' });
    confirmed = true;
    expect((await auth.signIn('ana@example.test', 'long-password')).userId).toBe('u-ana');
    expect(w.saved).not.toContain('long-password');
  });

  it('signs in at once when no confirmation is needed, and says when the email already has an account', async () => {
    const a = phone(() => [200, tokens]);
    expect(await a.auth.signUp('ana@example.test', 'long-password')).toEqual({ needsConfirmation: false });
    expect(a.auth.current()?.userId).toBe('u-ana');
    await expect(phone(() => [200, { id: 'x', identities: [] }]).auth.signUp('ana@example.test', 'long-password')).rejects.toMatchObject({ kind: 'exists' });
    await expect(phone(() => [422, { error_code: 'weak_password', msg: 'x' }]).auth.signUp('ana@example.test', 'short')).rejects.toThrow('longer password');
  });

  it('emails a link for a new password that opens Keo’s account page', async () => {
    const { w, auth } = phone(() => [200, {}]);
    await auth.resetPassword('ana@example.test');
    expect(w.calls[0]!.url).toBe(`https://db.test/auth/v1/recover?redirect_to=${encodeURIComponent('https://cloud.test/account')}`);
    await expect(phone(() => 'offline').auth.resetPassword('ana@example.test')).rejects.toThrow('internet connection');
  });
});

describe('Keo Mobile: Continue with Google', () => {
  it('encodes like the standard', () => {
    for (let n = 0; n < 40; n++) {
      const b = new Uint8Array(crypto.randomBytes(n));
      expect(base64url(b)).toBe(Buffer.from(b).toString('base64url'));
    }
  });

  it('goes out with a challenge, comes back with a code, and trades it with the secret (once), even after a restart', async () => {
    const { w, auth, make } = phone(() => [200, tokens]);
    await auth.startGoogle();
    const q = new URL(w.opened[0]!).searchParams;
    expect([q.get('provider'), q.get('redirect_to'), q.get('code_challenge_method')]).toEqual(['google', SIGNED_IN_LINK, 's256']);
    const { verifier } = JSON.parse(w.pending!) as { verifier: string };
    expect(q.get('code_challenge')).toBe(crypto.createHash('sha256').update(verifier).digest('base64url'));
    expect(w.opened[0]).not.toContain(verifier);
    // Android closed Keo while the browser was open.
    const again = make();
    const s = await again.finishGoogle(`${SIGNED_IN_LINK}?code=one-time`);
    expect(s).toMatchObject({ userId: 'u-ana', email: 'ana@example.test' });
    expect(w.calls.at(-1)).toEqual({ url: 'https://db.test/auth/v1/token?grant_type=pkce', body: { auth_code: 'one-time', code_verifier: verifier } });
    expect(w.pending).toBeNull();
    const n = w.calls.length;
    expect(await again.finishGoogle(`${SIGNED_IN_LINK}?code=one-time`)).toBeNull();
    expect(w.calls.length).toBe(n);
  });

  it('ignores links nobody asked for, and links for something else', async () => {
    const { w, auth } = phone(() => [200, tokens]);
    expect(await auth.finishGoogle(`${SIGNED_IN_LINK}?code=planted`)).toBeNull();
    await auth.startGoogle();
    for (const url of ['keo://chat?code=x', 'keo://signed-in-evil?code=x', 'https://heykeo.com/signed-in?code=x']) expect(await auth.finishGoogle(url)).toBeNull();
    expect(w.pending).not.toBeNull();
    expect(w.calls).toEqual([]);
  });

  it('says plainly when it was cancelled, took too long, or is switched off', async () => {
    const a = phone(() => [200, tokens]);
    await a.auth.startGoogle();
    await expect(a.auth.finishGoogle(`${SIGNED_IN_LINK}?error=access_denied&error_description=The+user+said+no`)).rejects.toThrow('cancelled');
    await a.auth.startGoogle();
    a.w.clock += 11 * 60_000;
    await expect(a.auth.finishGoogle(`${SIGNED_IN_LINK}?code=late`)).rejects.toThrow('too long');
    const off = phone(() => [200, tokens], { googleOn: false });
    await expect(off.auth.startGoogle()).rejects.toThrow('not switched on');
    expect(off.w.opened).toEqual([]);
  });
});

describe('Keo Mobile: deleting the account', () => {
  it('signs out only when Keo Cloud says it is deleted', async () => {
    let answer: [number, unknown] | 'offline' = 'offline';
    const { w, auth } = phone((p) => (p === 'account/delete' ? answer : [200, tokens]));
    await auth.signIn('ana@example.test', 'pw');
    await expect(auth.deleteAccount()).rejects.toThrow('internet connection');
    answer = [502, { error: { message: 'Your paid plan could not be stopped, so your account was not deleted.' } }];
    await expect(auth.deleteAccount()).rejects.toThrow('was not deleted');
    answer = [200, {}];
    await expect(auth.deleteAccount()).rejects.toThrow('not deleted');
    expect(auth.current()).not.toBeNull();
    answer = [200, { deleted: true }];
    await auth.deleteAccount();
    expect(w.calls.at(-1)!.body).toEqual({ confirm: 'DELETE', email: 'ana@example.test' });
    expect([auth.current(), w.saved, w.changes.at(-1)]).toEqual([null, null, null]);
  });
});

describe('Keo Mobile: crash reports', () => {
  it('carry the error and the place, and nothing personal, in under 2 KB', () => {
    const t = scrub('ana@example.test Bearer abc.def eyJhbGciOi.eyJzdWIi.sig keo://signed-in?code=secret file:///data/user/0/keo/Ana%20passport.jpg +234 803 123 4567');
    for (const s of ['ana@', 'abc.def', 'eyJ', 'secret', 'passport', '803']) expect(t).not.toContain(s);
    const e = new Error('x'.repeat(5000));
    e.stack = 'at Chat (index.android.bundle:1:2)\n'.repeat(500);
    const c = toCrash(e, { now: 0, version: '0.3.0', platform: 'android 35', where: 'in CallSession' });
    expect(JSON.stringify(c).length).toBeLessThan(2000);
    expect(c.stack).toMatch(/^in CallSession\nat Chat/);
  });

  it('are sent signed in, and never claimed as sent when they were not', async () => {
    const c = toCrash(new Error('boom'), { now: 0, version: '0.3.0', platform: 'android 35' });
    const d = (r: Response, token: string | null = 't') => ({ gatewayUrl: 'https://cloud.test/v1', token: async () => token, fetch: async () => r });
    expect(await sendCrash(c, d(new Response('{"id":"ab12"}')))).toBe('ab12');
    await expect(sendCrash(c, d(new Response('{}')))).rejects.toThrow('could not be sent');
    await expect(sendCrash(c, d(new Response('{}'), null))).rejects.toThrow('Sign in');
  });
});
