import type { TgClient, TgDialog, TgMessage } from './telegramApi';

/**
 * Telegram's official client (GramJS, MTProto) behind the small TgClient surface Keo uses. Loaded
 * only when Telegram's official login is used. The session string stays in Keo's encrypted secrets.
 */
export function gramClient(apiId: number, apiHash: string, session: string): TgClient {
  type Gram = typeof import('telegram');
  let mod: Gram | null = null;
  let client: InstanceType<Gram['TelegramClient']> | null = null;
  let sessionObj: InstanceType<Gram['sessions']['StringSession']> | null = null;
  const entities = new Map<string, unknown>();

  const get = async () => {
    if (client && mod) return { c: client, Api: mod.Api };
    mod = await import('telegram');
    sessionObj = new mod.sessions.StringSession(session);
    client = new mod.TelegramClient(sessionObj, apiId, apiHash, { connectionRetries: 5, deviceModel: 'Keo (Windows)', appVersion: 'Keo', autoReconnect: true });
    client.setLogLevel('error' as never);
    return { c: client, Api: mod.Api };
  };

  const entity = (id: string): unknown => {
    const e = entities.get(id);
    if (!e) throw new Error(`CHAT_NOT_LOADED (${id})`);
    return e;
  };

  return {
    async connect() {
      const { c } = await get();
      await c.connect();
    },
    async authorized() {
      const { c } = await get();
      return c.isUserAuthorized();
    },
    async sendCode(phone) {
      const { c } = await get();
      const r = await c.sendCode({ apiId, apiHash }, phone);
      return { phoneCodeHash: r.phoneCodeHash };
    },
    async signIn(phone, phoneCodeHash, code) {
      const { c, Api } = await get();
      try {
        const r = await c.invoke(new Api.auth.SignIn({ phoneNumber: phone, phoneCodeHash, phoneCode: code }));
        if (r instanceof Api.auth.AuthorizationSignUpRequired) throw new Error('This number has no Telegram account yet: sign up in the Telegram app first.');
        return 'ok';
      } catch (e) {
        if (/SESSION_PASSWORD_NEEDED/.test(String((e as Error)?.message ?? e))) return 'password';
        throw e;
      }
    },
    async signInPassword(password) {
      const { c, Api } = await get();
      const { computeCheck } = await import('telegram/Password');
      const srp = await c.invoke(new Api.account.GetPassword());
      await c.invoke(new Api.auth.CheckPassword({ password: await computeCheck(srp, password) }));
    },
    async me() {
      const { c } = await get();
      const u = (await c.getMe()) as { phone?: string | null; firstName?: string | null; lastName?: string | null };
      const name = [u.firstName, u.lastName].filter(Boolean).join(' ') || null;
      return { phone: u.phone ? `+${String(u.phone).replace(/^\+/, '')}` : null, name };
    },
    async dialogs(limit) {
      const { c } = await get();
      const list = await c.getDialogs({ limit });
      const out: TgDialog[] = [];
      for (const d of list) {
        const id = String(d.id);
        if (d.entity) entities.set(id, d.entity);
        const u = d.entity as { bot?: boolean; self?: boolean; deleted?: boolean } | undefined;
        const m = d.message as { id?: number; out?: boolean } | undefined;
        out.push({
          id,
          title: d.title ?? d.name ?? '',
          person: !!d.isUser && !u?.bot && !u?.self && !u?.deleted,
          unread: d.unreadCount ?? 0,
          top: m && typeof m.id === 'number' ? { id: m.id, out: !!m.out } : null,
          readOutboxMaxId: (d.dialog as { readOutboxMaxId?: number } | undefined)?.readOutboxMaxId ?? 0,
        });
      }
      return out;
    },
    async messages(dialogId, limit) {
      const { c } = await get();
      const list = await c.getMessages(entity(dialogId) as never, { limit });
      const out: TgMessage[] = [];
      for (const m of list) {
        const text = (m.message ?? '').trim() || (m.media ? '[a picture, voice note or file]' : '');
        if (!text) continue;
        out.push({ id: m.id, out: !!m.out, text });
      }
      return out;
    },
    async send(dialogId, text) {
      const { c } = await get();
      await c.sendMessage(entity(dialogId) as never, { message: text });
    },
    async markRead(dialogId) {
      const { c } = await get();
      await c.markAsRead(entity(dialogId) as never);
    },
    onNewMessage(fn) {
      void get().then(async ({ c }) => {
        const { NewMessage } = await import('telegram/events');
        c.addEventHandler(() => fn(), new NewMessage({}));
      });
    },
    session() {
      return (sessionObj?.save() as unknown as string) ?? session;
    },
    async logOut() {
      const { c, Api } = await get();
      await c.invoke(new Api.auth.LogOut());
    },
    async disconnect() {
      if (!client) return;
      await client.destroy().catch(() => undefined);
      client = null;
    },
  };
}
