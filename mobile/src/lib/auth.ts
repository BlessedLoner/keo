/**
 * The Keo account on the phone: the same Supabase sign-in as the desktop app (no SDK, straight
 * against Supabase Auth's REST API). The session lives in the phone's secure storage (Android
 * Keystore / iOS Keychain), never in plain storage; the password is never stored.
 */

export interface Session {
  access: string;
  refresh: string;
  expiresAt: number;
  email: string;
  userId: string;
}

export interface AuthDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  storage: { get(): Promise<string | null>; set(v: string): Promise<void>; delete(): Promise<void> };
  supabaseUrl: string;
  anonKey: string;
  now?: () => number;
  changed?: (s: Session | null) => void;
  /** Where the links in Keo's emails open (Keo Cloud's account page). */
  accountPageUrl?: string;
  /** Keo Cloud, for deleting the account. */
  gatewayUrl?: string;
  /** "Continue with Google": opens the phone's browser; the secret of the sign-in under way is kept safe. */
  google?: {
    open: (url: string) => Promise<unknown>;
    pending: { get(): Promise<string | null>; set(v: string): Promise<void>; delete(): Promise<void> };
    randomBytes: (n: number) => Uint8Array;
    sha256: (text: string) => Promise<Uint8Array>;
  };
}

/** Where Google's sign-in comes back to (must be in Supabase → URL Configuration → Redirect URLs). */
export const SIGNED_IN_LINK = 'keo://signed-in';
/** How long a Google sign-in may take before it must be started again. */
const GOOGLE_WAIT_MS = 10 * 60_000;

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export function base64url(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    const chars = Math.min(4, Math.ceil(((b.length - i) * 8) / 6));
    for (let c = 0; c < chars; c++) out += B64URL[(n >> (18 - 6 * c)) & 63];
  }
  return out;
}

/** The values after ? and # in a link that came back to the app. */
function linkValues(url: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of url.split(/[?#]/).slice(1).join('&').split('&')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    try {
      out.set(part.slice(0, i), decodeURIComponent(part.slice(i + 1).replace(/\+/g, ' ')));
    } catch {
      /* a broken value counts as missing */
    }
  }
  return out;
}

export class KeoAuth {
  private session: Session | null = null;
  private refreshing: Promise<void> | null = null;
  private finishing = false;
  private readonly now: () => number;

  constructor(private readonly d: AuthDeps) {
    this.now = d.now ?? Date.now;
  }

  /** Reads the saved session (call once at start). */
  async load(): Promise<Session | null> {
    try {
      const s = JSON.parse((await this.d.storage.get()) ?? 'null') as Session | null;
      this.session = s && s.access && s.refresh ? s : null;
    } catch {
      this.session = null;
    }
    return this.session;
  }

  current(): Session | null {
    return this.session;
  }

  async signIn(email: string, password: string): Promise<Session> {
    const e = email.trim().toLowerCase();
    const j = await this.auth('token?grant_type=password', { email: e, password });
    return this.save(j, e);
  }

  /**
   * Creates an account. Usually the email must be confirmed first: then `needsConfirmation` is true
   * and signIn works once the link in the email was opened.
   */
  async signUp(email: string, password: string): Promise<{ needsConfirmation: boolean }> {
    const e = email.trim().toLowerCase();
    const j = await this.auth(`signup${this.emailLink()}`, { email: e, password });
    if (j.access_token) {
      await this.save(j, e);
      return { needsConfirmation: false };
    }
    // Supabase answers like this, without saying so, when the email already has an account.
    const user = (j.user ?? j) as { identities?: unknown };
    if (Array.isArray(user.identities) && !user.identities.length) throw new AuthError('There is already a Keo account with this email. Sign in instead, or use “Forgot password?”.', 422, 'exists');
    return { needsConfirmation: true };
  }

  /** Emails a link to choose a new password. */
  async resetPassword(email: string): Promise<void> {
    await this.auth(`recover${this.emailLink()}`, { email: email.trim().toLowerCase() });
  }

  private emailLink(): string {
    return this.d.accountPageUrl ? `?redirect_to=${encodeURIComponent(this.d.accountPageUrl)}` : '';
  }

  /**
   * "Continue with Google", for new and returning users: opens Google's sign-in in the phone's own
   * browser. It comes back to the app as a link (finishGoogle) carrying a one-time code, which is
   * worth nothing without the secret made here (PKCE); that stays in the phone's secure storage, so
   * it also works when Android closed the app in the meantime.
   */
  async startGoogle(): Promise<void> {
    const g = this.d.google;
    if (!g) throw new AuthError('Signing in with Google is not available here.', 0);
    let on: boolean;
    try {
      const r = await this.d.fetch(`${this.d.supabaseUrl}/auth/v1/settings`, { headers: { apikey: this.d.anonKey } });
      on = !!((await r.json().catch(() => ({}))) as { external?: { google?: boolean } }).external?.google;
    } catch {
      throw new AuthError(OFFLINE, 0);
    }
    if (!on) throw new AuthError('Signing in with Google is not switched on yet. Use your email for now.', 0);
    const verifier = base64url(g.randomBytes(48));
    const challenge = base64url(await g.sha256(verifier));
    await g.pending.set(JSON.stringify({ verifier, at: this.now() }));
    const q = Object.entries({ provider: 'google', redirect_to: SIGNED_IN_LINK, code_challenge: challenge, code_challenge_method: 's256', scopes: 'email profile' });
    await g.open(`${this.d.supabaseUrl}/auth/v1/authorize?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`);
  }

  /** A link opened the app: finishes a Google sign-in. Null when the link is something else, or was already used. */
  async finishGoogle(url: string): Promise<Session | null> {
    const g = this.d.google;
    if (!g || !(url === SIGNED_IN_LINK || /^keo:\/\/signed-in\/?[?#]/.test(url))) return null;
    const p = JSON.parse((await g.pending.get()) ?? 'null') as { verifier: string; at: number } | null;
    // No sign-in under way (the same link seen again, or one this phone never asked for).
    if (!p?.verifier || this.finishing) return null;
    this.finishing = true;
    await g.pending.delete().finally(() => (this.finishing = false));
    if (this.now() - p.at > GOOGLE_WAIT_MS) throw new AuthError('Google sign-in took too long. Try again.', 0);
    const v = linkValues(url);
    const error = v.get('error_description') ?? v.get('error');
    if (error) throw new AuthError(/access_denied|denied|cancel/i.test(`${v.get('error')} ${error}`) ? 'Google sign-in was cancelled.' : `Google did not complete the sign-in: ${error.slice(0, 160)}`, 0);
    const code = v.get('code');
    if (!code) throw new AuthError('Google did not complete the sign-in. Try again.', 0);
    return this.save(await this.auth('token?grant_type=pkce', { auth_code: code, code_verifier: p.verifier }), '');
  }

  /** Deletes the account everywhere in Keo Cloud, then signs this phone out. Nothing changes here if Keo Cloud refuses. */
  async deleteAccount(): Promise<void> {
    const s = this.session;
    const token = await this.token();
    if (!s || !token) throw new AuthError('Sign in to your Keo account first.', 401);
    let r: Response;
    try {
      r = await this.d.fetch(`${this.d.gatewayUrl}/account/delete`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'DELETE', email: s.email }) });
    } catch {
      throw new AuthError(OFFLINE, 0);
    }
    const j = (await r.json().catch(() => ({}))) as { deleted?: boolean; error?: { message?: string } };
    if (!r.ok || j.deleted !== true) throw new AuthError(j.error?.message ?? `Keo Cloud answered ${r.status}. Your account was not deleted.`, r.status);
    await this.store(null);
  }

  async signOut(): Promise<void> {
    const s = this.session;
    await this.store(null);
    if (s) await this.d.fetch(`${this.d.supabaseUrl}/auth/v1/logout`, { method: 'POST', headers: { apikey: this.d.anonKey, authorization: `Bearer ${s.access}` } }).catch(() => undefined);
  }

  /** A valid access token (refreshed when it has less than two minutes left), or null when signed out. */
  async token(): Promise<string | null> {
    const s = this.session;
    if (!s) return null;
    if (s.expiresAt - this.now() > 120_000) return s.access;
    this.refreshing ??= (async () => {
      try {
        const j = await this.auth('token?grant_type=refresh_token', { refresh_token: s.refresh });
        await this.save(j, s.email);
      } catch (e) {
        // A refresh token Supabase no longer accepts (signed out elsewhere, password changed).
        if (e instanceof AuthError && e.status >= 400 && e.status < 500) await this.store(null);
        throw e;
      } finally {
        this.refreshing = null;
      }
    })();
    await this.refreshing;
    return this.session?.access ?? null;
  }

  private async auth(path: string, body: unknown): Promise<Record<string, unknown>> {
    let r: Response;
    try {
      r = await this.d.fetch(`${this.d.supabaseUrl}/auth/v1/${path}`, { method: 'POST', headers: { apikey: this.d.anonKey, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new AuthError(OFFLINE, 0);
    }
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) {
      const [message, kind] = friendly(j, r.status);
      throw new AuthError(message, r.status, kind);
    }
    return j;
  }

  private async save(j: Record<string, unknown>, email: string): Promise<Session> {
    const user = (j.user ?? {}) as { id?: string; email?: string };
    const s: Session = {
      access: String(j.access_token ?? ''),
      refresh: String(j.refresh_token ?? ''),
      expiresAt: this.now() + Number(j.expires_in ?? 3600) * 1000,
      email: user.email ?? email,
      userId: user.id ?? this.session?.userId ?? '',
    };
    if (!s.access || !s.refresh || !s.userId) throw new AuthError('Sign-in failed. Try again.', 0);
    await this.store(s);
    return s;
  }

  private async store(s: Session | null): Promise<void> {
    const before = this.session?.userId ?? null;
    this.session = s;
    if (s) await this.d.storage.set(JSON.stringify(s));
    else await this.d.storage.delete();
    if ((s?.userId ?? null) !== before || !s) this.d.changed?.(s);
  }
}

const OFFLINE = 'Keo could not reach its servers. Check your internet connection.';

export type AuthErrorKind = 'other' | 'unconfirmed' | 'exists' | 'slow_down';

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly kind: AuthErrorKind = 'other',
  ) {
    super(message);
  }
}

/** Supabase's reasons in plain words (the same cases as on the PC). */
function friendly(j: Record<string, unknown>, status: number): [string, AuthErrorKind] {
  const all = `${String(j.error_code ?? j.code ?? j.error ?? '')} ${String(j.msg ?? j.error_description ?? j.message ?? '')}`;
  if (/invalid_credentials|invalid login/i.test(all)) return ['That email and password don’t match a Keo account. If you joined with Google, use “Continue with Google”.', 'other'];
  if (/not[ _]confirmed/i.test(all)) return ['Confirm your email first (check your inbox).', 'unconfirmed'];
  if (/user_already_exists|already registered/i.test(all)) return ['There is already a Keo account with this email. Sign in instead, or use “Forgot password?”.', 'exists'];
  if (/weak_password|password should be/i.test(all)) return ['Choose a longer password (at least 8 characters, with letters and numbers).', 'other'];
  if (/rate[ _]limit/i.test(all) || status === 429) return ['Too many tries just now. Wait a minute and try again.', 'slow_down'];
  if (/invalid.*refresh|refresh_token_not_found|session_not_found/i.test(all)) return ['Your Keo sign-in has ended. Sign in again.', 'other'];
  if (/flow_state|code verifier/i.test(all)) return ['This Google sign-in is no longer valid. Try again.', 'other'];
  if (/email.*invalid|validation_failed/i.test(all)) return ['That email address does not look right.', 'other'];
  const msg = String(j.msg ?? j.error_description ?? j.message ?? '');
  return [msg ? `Keo’s servers said: ${msg.slice(0, 160)}` : `Sign-in failed (${status}).`, 'other'];
}
