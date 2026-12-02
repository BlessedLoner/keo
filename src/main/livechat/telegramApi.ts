import { sameChat, type WaMessage } from '../desktop/whatsapp';
import { KeoError } from '../util/errors';
import type { ChatBackground, WebChatAccount, WebChatStatus } from './webChat';

/** A chat as Telegram lists it. */
export interface TgDialog {
  id: string;
  title: string;
  /** A private chat with a real person (not a group, channel, bot or Saved Messages). */
  person: boolean;
  unread: number;
  top: { id: number; out: boolean } | null;
  /** The other person has read the user's messages up to this one. */
  readOutboxMaxId: number;
}

export interface TgMessage {
  id: number;
  out: boolean;
  text: string;
}

/** The few things Keo needs from Telegram's official client (GramJS in the app; tests use a fake). */
export interface TgClient {
  connect(): Promise<void>;
  authorized(): Promise<boolean>;
  sendCode(phone: string): Promise<{ phoneCodeHash: string }>;
  /** 'password' when the account has two-step verification. */
  signIn(phone: string, phoneCodeHash: string, code: string): Promise<'ok' | 'password'>;
  signInPassword(password: string): Promise<void>;
  me(): Promise<{ phone: string | null; name: string | null }>;
  dialogs(limit: number): Promise<TgDialog[]>;
  messages(dialogId: string, limit: number): Promise<TgMessage[]>;
  send(dialogId: string, text: string): Promise<void>;
  markRead(dialogId: string): Promise<void>;
  onNewMessage(fn: () => void): void;
  session(): string;
  logOut(): Promise<void>;
  disconnect(): Promise<void>;
}

/** What is kept (encrypted, in Keo's secrets): the user's own app id and hash, the session, who it is. */
export interface TgSaved {
  apiId: number;
  apiHash: string;
  session: string;
  account: WebChatAccount;
}

export type TgLoginStep = { next: 'code' } | { next: 'password' } | { next: 'done'; account: WebChatAccount };

/**
 * The user's own Telegram through Telegram's official login (a code sent to their Telegram once):
 * no browser page at all, so it is fast and nothing on a page can break it. It is used for
 * Telegram in the background whenever it is signed in; otherwise Telegram Web is used.
 */
export class TelegramApiChat implements ChatBackground {
  readonly appName = 'Telegram';
  private client: TgClient | null = null;
  private connecting: Promise<TgClient> | null = null;
  private current: TgDialog | null = null;
  private cache: { at: number; list: TgDialog[] } | null = null;
  private dirty = true;
  private login: { client: TgClient; apiId: number; apiHash: string; phone: string; hash: string | null } | null = null;

  constructor(
    private readonly d: {
      load: () => TgSaved | null;
      save: (v: TgSaved | null) => void;
      makeClient: (apiId: number, apiHash: string, session: string) => TgClient;
      changed?: () => void;
      log?: (event: string, detail: Record<string, unknown>) => void;
      now?: () => number;
      /** How long the chat list is reused when no new message came in. */
      listMs?: number;
    },
  ) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** Signed in through the official login. */
  signedIn(): boolean {
    return !!this.saved();
  }

  private saved(): TgSaved | null {
    try {
      return this.d.load();
    } catch {
      return null;
    }
  }

  account(): WebChatAccount | null {
    return this.saved()?.account ?? null;
  }

  private ensure(): Promise<TgClient> {
    if (this.client) return Promise.resolve(this.client);
    if (this.connecting) return this.connecting;
    const s = this.saved();
    if (!s) return Promise.reject(new KeoError('not_linked', 'Telegram is not signed in yet: sign in under Settings → Connected apps → Your WhatsApp and Telegram.'));
    this.connecting = (async () => {
      const c = this.d.makeClient(s.apiId, s.apiHash, s.session);
      await c.connect();
      if (!(await c.authorized())) {
        await c.disconnect().catch(() => undefined);
        this.d.save(null);
        this.d.changed?.();
        throw new KeoError('not_linked', 'Telegram signed Keo out (the session was ended from another device). Sign in again under Settings → Connected apps.');
      }
      c.onNewMessage(() => (this.dirty = true));
      this.client = c;
      this.d.log?.('telegram_api.connected', {});
      return c;
    })().finally(() => (this.connecting = null));
    return this.connecting;
  }

  /** The chat list: asked again only when a message came in (or now and then), never in a tight loop. */
  private async dialogs(fresh = false): Promise<TgDialog[]> {
    const c = await this.ensure();
    if (!fresh && !this.dirty && this.cache && this.now() - this.cache.at < (this.d.listMs ?? 30_000)) return this.cache.list;
    this.dirty = false;
    const list = await c.dialogs(50);
    this.cache = { at: this.now(), list };
    return list;
  }

  async status(): Promise<WebChatStatus> {
    if (this.login) return 'linking';
    return this.saved() ? 'ready' : 'not_linked';
  }

  link(): Promise<WebChatStatus> {
    return Promise.reject(new KeoError('use_login', 'Telegram signs in with a code: enter your number under Settings → Connected apps.'));
  }

  async openChat(contact: string): Promise<{ opened: boolean; header: string | null; candidates: string[] }> {
    const list = (await this.dialogs(true)).filter((x) => x.person);
    const hit = list.find((x) => sameChat(x.title, contact)) ?? null;
    if (hit) this.current = hit;
    return { opened: !!hit, header: hit?.title ?? null, candidates: list.slice(0, 12).map((x) => x.title) };
  }

  async read(): Promise<{ header: string | null; messages: WaMessage[] }> {
    const c = await this.ensure();
    const cur = this.current;
    if (!cur) return { header: null, messages: [] };
    const fresh = (await this.dialogs()).find((x) => x.id === cur.id) ?? cur;
    const msgs = (await c.messages(cur.id, 20)).slice().sort((a, b) => a.id - b.id);
    if (fresh.unread > 0) {
      await c.markRead(cur.id).catch(() => undefined);
      this.dirty = true;
    }
    return {
      header: cur.title,
      messages: msgs.map((m) => ({ from: m.out ? 'me' : 'them', text: m.text, status: m.out ? (m.id <= fresh.readOutboxMaxId ? 'Read' : 'Delivered') : null })),
    };
  }

  async send(contact: string, text: string): Promise<{ appears: boolean }> {
    const c = await this.ensure();
    if (!this.current || !sameChat(this.current.title, contact)) {
      const o = await this.openChat(contact);
      if (!o.opened) throw new KeoError('chat_not_found', `Could not find the chat with “${contact}” on Telegram.`);
    }
    await c.send(this.current!.id, text);
    this.dirty = true;
    return { appears: true };
  }

  async unread(): Promise<Array<{ title: string; count: number }>> {
    return (await this.dialogs()).filter((x) => x.person && x.unread > 0).map((x) => ({ title: x.title, count: x.unread }));
  }

  async latest(): Promise<Array<{ title: string; sig: string; incoming: boolean }>> {
    return (await this.dialogs()).filter((x) => x.person && x.top).map((x) => ({ title: x.title, sig: String(x.top!.id), incoming: !x.top!.out }));
  }

  // -- signing in ------------------------------------------------------------

  /** Step 1: the user's app id and hash (from my.telegram.org) and their number; Telegram sends a code. */
  async loginStart(p: { apiId: number; apiHash: string; phone: string }): Promise<TgLoginStep> {
    await this.loginCancel();
    const phone = p.phone.replace(/[\s()-]/g, '');
    if (!/^\+?\d{6,16}$/.test(phone)) throw new KeoError('invalid_input', 'Enter your phone number with the country code, like +234 812 345 6789.');
    if (!Number.isInteger(p.apiId) || p.apiId <= 0 || !/^[0-9a-f]{32}$/i.test(p.apiHash.trim())) throw new KeoError('invalid_input', 'The App api_id is a number and the App api_hash is 32 letters and digits — copy both from my.telegram.org.');
    const client = this.d.makeClient(p.apiId, p.apiHash.trim(), '');
    try {
      await client.connect();
      const { phoneCodeHash } = await client.sendCode(phone);
      this.login = { client, apiId: p.apiId, apiHash: p.apiHash.trim(), phone, hash: phoneCodeHash };
    } catch (e) {
      await client.disconnect().catch(() => undefined);
      throw friendly(e);
    }
    this.d.changed?.();
    return { next: 'code' };
  }

  /** Step 2: the code Telegram sent (in the Telegram app). */
  async loginCode(code: string): Promise<TgLoginStep> {
    const l = this.login;
    if (!l?.hash) throw new KeoError('no_login', 'Start again: enter your number first.');
    try {
      const r = await l.client.signIn(l.phone, l.hash, code.replace(/\D/g, ''));
      if (r === 'password') return { next: 'password' };
    } catch (e) {
      throw friendly(e);
    }
    return this.finish();
  }

  /** Step 3 (only with two-step verification): the user's Telegram password, typed by them in Keo. */
  async loginPassword(password: string): Promise<TgLoginStep> {
    const l = this.login;
    if (!l) throw new KeoError('no_login', 'Start again: enter your number first.');
    try {
      await l.client.signInPassword(password);
    } catch (e) {
      throw friendly(e);
    }
    return this.finish();
  }

  async loginCancel(): Promise<void> {
    const l = this.login;
    this.login = null;
    if (l) await l.client.disconnect().catch(() => undefined);
  }

  private async finish(): Promise<TgLoginStep> {
    const l = this.login!;
    const me = await l.client.me().catch(() => ({ phone: null, name: null }));
    const account: WebChatAccount = { phone: me.phone ?? l.phone, name: me.name, linkedAt: new Date(this.now()).toISOString() };
    this.d.save({ apiId: l.apiId, apiHash: l.apiHash, session: l.client.session(), account });
    if (this.client) await this.client.disconnect().catch(() => undefined);
    this.client = l.client;
    this.client.onNewMessage(() => (this.dirty = true));
    this.login = null;
    this.cache = null;
    this.dirty = true;
    this.d.log?.('telegram_api.signed_in', {});
    this.d.changed?.();
    return { next: 'done', account };
  }

  /** Signs Keo out of Telegram (the session ends on Telegram's side too) and forgets it. */
  async unlink(): Promise<void> {
    const s = this.saved();
    try {
      const c = this.client ?? (s ? this.d.makeClient(s.apiId, s.apiHash, s.session) : null);
      if (c) {
        if (!this.client) await c.connect();
        await c.logOut().catch(() => undefined);
        await c.disconnect().catch(() => undefined);
      }
    } catch {
      /* forgotten here anyway */
    }
    this.client = null;
    this.current = null;
    this.cache = null;
    this.d.save(null);
    this.d.log?.('telegram_api.signed_out', {});
    this.d.changed?.();
  }

  async close(): Promise<void> {
    await this.loginCancel();
    const c = this.client;
    this.client = null;
    if (c) await c.disconnect().catch(() => undefined);
  }
}

/** Telegram's error codes in words the user can act on. */
function friendly(e: unknown): Error {
  if (e instanceof KeoError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  const m = /([A-Z_]{4,}(?:_\d+)?)/.exec(msg)?.[1] ?? '';
  if (/PHONE_CODE_INVALID|PHONE_CODE_EMPTY/.test(m)) return new KeoError('invalid_code', 'That code is not right. Check the newest message from Telegram and try again.');
  if (/PHONE_CODE_EXPIRED/.test(m)) return new KeoError('code_expired', 'That code expired. Start again to get a new one.');
  if (/PASSWORD_HASH_INVALID/.test(m)) return new KeoError('invalid_password', 'That password is not right (it is your Telegram two-step verification password).');
  if (/PHONE_NUMBER_INVALID/.test(m)) return new KeoError('invalid_input', 'Telegram does not recognise that number. Include the country code, like +234.');
  if (/API_ID_INVALID|API_ID_PUBLISHED_FLOOD/.test(m)) return new KeoError('invalid_input', 'Telegram did not accept the App api_id and api_hash. Copy both again from my.telegram.org → API development tools.');
  if (/FLOOD_WAIT_(\d+)/.test(msg)) return new KeoError('rate_limited', `Telegram asks to wait ${/FLOOD_WAIT_(\d+)/.exec(msg)![1]} seconds before trying again.`);
  return new KeoError('telegram_failed', `Telegram said: ${msg.slice(0, 200)}`);
}

/** Telegram in the background: the official login when signed in, otherwise Telegram Web. */
export class TelegramSwitch implements ChatBackground {
  readonly appName = 'Telegram';
  constructor(
    readonly api: TelegramApiChat,
    private readonly web: ChatBackground,
  ) {}
  private use(): ChatBackground {
    return this.api.signedIn() ? this.api : this.web;
  }
  status = () => this.use().status();
  link = () => this.web.link();
  openChat = (contact: string, signal?: AbortSignal) => this.use().openChat(contact, signal);
  read = () => this.use().read();
  send = (contact: string, text: string, signal?: AbortSignal) => this.use().send(contact, text, signal);
  unread = () => this.use().unread();
  list = async () => {
    const b = this.use();
    return b.list ? b.list() : [];
  };
  latest = async () => {
    const b = this.use();
    return b.latest ? b.latest() : [];
  };
  account = () => this.api.account() ?? this.web.account();
  /** Signs out whichever is in use (the official login first). */
  unlink = () => (this.api.signedIn() ? this.api.unlink() : this.web.unlink());
  close = async () => {
    await Promise.all([this.api.close(), this.web.close()]);
  };
}
