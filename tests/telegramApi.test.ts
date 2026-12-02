import { describe, expect, it } from 'vitest';
import { TelegramApiChat, TelegramSwitch, type TgClient, type TgDialog, type TgMessage, type TgSaved } from '../src/main/livechat/telegramApi';
import type { ChatBackground } from '../src/main/livechat/webChat';

const HASH = '0123456789abcdef0123456789abcdef';

/** Telegram as a test sees it: never reaches Telegram. */
class FakeTg implements TgClient {
  dialogsList: TgDialog[] = [];
  msgs: Record<string, TgMessage[]> = {};
  sent: Array<{ id: string; text: string }> = [];
  marked: string[] = [];
  calls = { dialogs: 0 };
  twoStep = false;
  auth = false;
  loggedOut = false;
  private onNew: Array<() => void> = [];
  constructor(readonly sessionIn: string) {
    this.auth = !!sessionIn;
  }
  async connect() {}
  async authorized() {
    return this.auth;
  }
  async sendCode() {
    return { phoneCodeHash: 'h1' };
  }
  async signIn(_p: string, hash: string, code: string): Promise<'ok' | 'password'> {
    if (hash !== 'h1' || code !== '12345') throw new Error('400: PHONE_CODE_INVALID (caused by auth.SignIn)');
    if (this.twoStep) return 'password';
    this.auth = true;
    return 'ok';
  }
  async signInPassword(pw: string) {
    if (pw !== 'secret pw') throw new Error('400: PASSWORD_HASH_INVALID');
    this.auth = true;
  }
  async me() {
    return { phone: '+2348000000000', name: 'Blessed' };
  }
  async dialogs() {
    this.calls.dialogs++;
    return this.dialogsList.map((d) => ({ ...d }));
  }
  async messages(id: string) {
    return [...(this.msgs[id] ?? [])].reverse(); // newest first, as Telegram gives them
  }
  async send(id: string, text: string) {
    this.sent.push({ id, text });
  }
  async markRead(id: string) {
    this.marked.push(id);
  }
  onNewMessage(fn: () => void) {
    this.onNew.push(fn);
  }
  newMessage() {
    for (const f of this.onNew) f();
  }
  session() {
    return 'SESSION-1';
  }
  async logOut() {
    this.loggedOut = true;
  }
  async disconnect() {}
}

function make(saved: TgSaved | null = null) {
  let store = saved;
  const clients: FakeTg[] = [];
  let t = 1_000_000;
  const api = new TelegramApiChat({
    load: () => store,
    save: (v) => (store = v),
    makeClient: (_id, _hash, session) => {
      const c = new FakeTg(session);
      clients.push(c);
      return c;
    },
    now: () => t,
  });
  return { api, clients, store: () => store, tick: (ms: number) => (t += ms) };
}

const signedIn: TgSaved = { apiId: 123, apiHash: HASH, session: 'S', account: { phone: '+234', name: 'Me', linkedAt: '2026-12-01T00:00:00Z' } };

describe('Telegram through the official login', () => {
  it('signs in with the code Telegram sends, keeps the session, and is used from then on', async () => {
    const { api, store } = make();
    expect(api.signedIn()).toBe(false);
    expect(await api.status()).toBe('not_linked');
    expect(await api.loginStart({ apiId: 123, apiHash: HASH, phone: '+234 800 000 0000' })).toEqual({ next: 'code' });
    expect(await api.status()).toBe('linking');
    await expect(api.loginCode('11111')).rejects.toMatchObject({ code: 'invalid_code' });
    const r = await api.loginCode('12-345');
    expect(r).toMatchObject({ next: 'done', account: { phone: '+2348000000000', name: 'Blessed' } });
    expect(store()).toMatchObject({ apiId: 123, apiHash: HASH, session: 'SESSION-1' });
    expect(await api.status()).toBe('ready');
  });

  it('asks for the two-step password when the account has one', async () => {
    const { api, clients } = make();
    await api.loginStart({ apiId: 123, apiHash: HASH, phone: '+2348000000000' });
    clients[0]!.twoStep = true;
    expect(await api.loginCode('12345')).toEqual({ next: 'password' });
    await expect(api.loginPassword('wrong')).rejects.toMatchObject({ code: 'invalid_password' });
    expect(await api.loginPassword('secret pw')).toMatchObject({ next: 'done' });
  });

  it('refuses a wrong-looking app id, hash or number before asking Telegram', async () => {
    const { api, clients } = make();
    await expect(api.loginStart({ apiId: 123, apiHash: 'short', phone: '+2348000000000' })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(api.loginStart({ apiId: 123, apiHash: HASH, phone: 'call me' })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(clients).toHaveLength(0);
  });

  it('finds new messages from people only, reads a chat oldest first, marks it read, and replies', async () => {
    const { api, clients } = make(signedIn);
    await api.unread(); // connects
    const c = clients[0]!;
    c.dialogsList = [
      { id: '1', title: 'Läñ-Zô🇰🇼Pabs🤑', person: true, unread: 2, top: { id: 11, out: false }, readOutboxMaxId: 9 },
      { id: '2', title: 'Family group', person: false, unread: 5, top: { id: 20, out: false }, readOutboxMaxId: 0 },
      { id: '3', title: 'Mum', person: true, unread: 0, top: { id: 30, out: true }, readOutboxMaxId: 30 },
    ];
    c.msgs['1'] = [
      { id: 9, out: true, text: 'Hey' },
      { id: 10, out: false, text: 'Hi!' },
      { id: 11, out: false, text: 'Are you there?' },
    ];
    c.newMessage();
    expect(await api.unread()).toEqual([{ title: 'Läñ-Zô🇰🇼Pabs🤑', count: 2 }]);
    expect(await api.latest()).toEqual([
      { title: 'Läñ-Zô🇰🇼Pabs🤑', sig: '11', incoming: true },
      { title: 'Mum', sig: '30', incoming: false },
    ]);
    const o = await api.openChat('Läñ-ZôPabs');
    expect(o).toMatchObject({ opened: true, header: 'Läñ-Zô🇰🇼Pabs🤑' });
    const r = await api.read();
    expect(r.messages).toEqual([
      { from: 'me', text: 'Hey', status: 'Read' },
      { from: 'them', text: 'Hi!', status: null },
      { from: 'them', text: 'Are you there?', status: null },
    ]);
    expect(c.marked).toEqual(['1']);
    expect(await api.send('Läñ-Zô🇰🇼Pabs🤑', 'Yes, here!')).toEqual({ appears: true });
    expect(c.sent).toEqual([{ id: '1', text: 'Yes, here!' }]);
    await expect(api.send('Nobody', 'hi')).rejects.toMatchObject({ code: 'chat_not_found' });
  });

  it('asks Telegram for the chat list only when something new came in (or now and then)', async () => {
    const { api, clients, tick } = make(signedIn);
    await api.unread();
    const c = clients[0]!;
    const before = c.calls.dialogs;
    await api.unread();
    await api.latest();
    expect(c.calls.dialogs).toBe(before);
    c.newMessage();
    await api.unread();
    expect(c.calls.dialogs).toBe(before + 1);
    tick(31_000);
    await api.latest();
    expect(c.calls.dialogs).toBe(before + 2);
  });

  it('a session ended from the phone shows as signed out, and signing out ends it on Telegram', async () => {
    const ended = make({ ...signedIn, session: '' });
    await expect(ended.api.unread()).rejects.toMatchObject({ code: 'not_linked' });
    expect(ended.store()).toBeNull();

    const { api, clients, store } = make(signedIn);
    await api.unread();
    await api.unlink();
    expect(clients[0]!.loggedOut).toBe(true);
    expect(store()).toBeNull();
    expect(api.account()).toBeNull();
  });

  it('Telegram in the background uses the official login when signed in, Telegram Web otherwise', async () => {
    const web = { appName: 'Telegram', unread: async () => [{ title: 'From web', count: 1 }], account: () => ({ phone: null, name: 'Web', linkedAt: '' }) } as unknown as ChatBackground;
    const off = new TelegramSwitch(make().api, web);
    expect(await off.unread()).toEqual([{ title: 'From web', count: 1 }]);
    expect(off.account()).toMatchObject({ name: 'Web' });
    const { api, clients } = make(signedIn);
    const on = new TelegramSwitch(api, web);
    await on.unread();
    clients[0]!.dialogsList = [{ id: '1', title: 'Joy', person: true, unread: 1, top: { id: 2, out: false }, readOutboxMaxId: 0 }];
    clients[0]!.newMessage();
    expect(await on.unread()).toEqual([{ title: 'Joy', count: 1 }]);
    expect(on.account()).toMatchObject({ name: 'Me' });
  });
});
