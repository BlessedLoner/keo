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
}

export class KeoAuth {
  private session: Session | null = null;
  private refreshing: Promise<void> | null = null;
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
    const j = await this.auth('token?grant_type=password', { email: email.trim(), password });
    return this.save(j, email.trim());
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
      throw new AuthError('Keo could not reach its servers. Check your internet connection.', 0);
    }
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) {
      const msg = String(j.error_description ?? j.msg ?? j.message ?? '');
      throw new AuthError(/invalid login/i.test(msg) ? 'That email and password don’t match a Keo account.' : /not confirmed/i.test(msg) ? 'Confirm your email first (check your inbox).' : msg || `Sign-in failed (${r.status}).`, r.status);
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
    if (!s.access || !s.refresh) throw new AuthError('Sign-in failed. Try again.', 0);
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

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
