import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebChat, WHATSAPP_SITE, type WebChatBrowser } from '../src/main/livechat/webChat';
import { normName, similarNames } from '../src/main/desktop/whatsapp';

type Msg = { id: string; from: 'me' | 'them'; text: string; status: string | null; at: number };
type Chat = { title: string; id: string; group: boolean; archived?: boolean; unread: number; msgs: Msg[] };

/**
 * WhatsApp Web as a test sees it: the app's own data (chats, the open chat) and the few buttons Keo
 * presses. Nothing real is opened or sent.
 */
class FakeWhatsApp implements WebChatBrowser {
  chats: Chat[] = [
    { title: 'Mum', id: 'mum@lid', group: false, unread: 0, msgs: [{ id: 'm1', from: 'them', text: 'Call me later', status: null, at: 1000 }] },
    { title: 'Family group', id: 'fam@g.us', group: true, unread: 4, msgs: [{ id: 'g1', from: 'them', text: 'Ada: hello all', status: null, at: 3000 }] },
    { title: 'Old friend', id: 'old@lid', group: false, archived: true, unread: 1, msgs: [{ id: 'o1', from: 'them', text: 'hey', status: null, at: 2000 }] },
    { title: 'Läñ-Zô🇰🇼Pabs🤑', id: 'lan@lid', group: false, unread: 2, msgs: [{ id: 'l1', from: 'them', text: 'Are you there?', status: null, at: 4000 }] },
  ];
  /** Saved contacts (some with no chat yet). */
  contacts: Array<{ names: string[]; number: string; saved: boolean }> = [];
  active: string | null = null;
  compose = '';
  searchText = '';
  /** The picture/document preview (after files are chosen), or the status editor. */
  preview: { files: string[]; caption: string; kind: 'chat' | 'status' } | null = null;
  statusEditor: { text: string } | null = null;
  view: 'chats' | 'status' = 'chats';
  myStatus = 'My status Click to add status update';
  /** Things that go wrong on purpose. */
  failTyping = false;
  sendIgnored = false;
  clicks: string[] = [];
  chosen: string[][] = [];
  private seq = 0;
  private focus: 'compose' | 'caption' | 'status' | 'search' | null = null;
  private menu = false;

  running() {
    return true;
  }
  async tabs() {
    return [{ tab: 't1', url: 'https://web.whatsapp.com/' }];
  }
  async open() {}
  async close() {}
  private chatById(id: string | null) {
    return this.chats.find((c) => c.id === id) ?? null;
  }
  private readNow() {
    const c = this.chatById(this.active);
    return c ? { header: c.title, messages: c.msgs.map((m) => ({ ...m })), group: c.group } : { header: null, messages: [], group: false };
  }
  /** Where each labelled thing is on the page (made up, distinct points). */
  private readonly places: Record<string, { x: number; y: number }> = {
    Attach: { x: 10, y: 10 },
    'Photos & videos': { x: 20, y: 20 },
    Document: { x: 30, y: 30 },
    Status: { x: 40, y: 40 },
    'Text status': { x: 50, y: 50 },
    'Photo and video': { x: 60, y: 60 },
    Chats: { x: 70, y: 70 },
    send: { x: 80, y: 80 },
    caption: { x: 90, y: 90 },
    statusBox: { x: 100, y: 100 },
    compose: { x: 110, y: 110 },
    'Add status': { x: 120, y: 120 },
    Text: { x: 130, y: 130 },
    search: { x: 140, y: 140 },
  };
  /** The "+" menu of the status screen is open. */
  private statusMenu = false;
  /** The big buttons on the right only show before the user has a status (as in WhatsApp). */
  bigButtons = true;
  private visible(label: string): boolean {
    if (label === 'Attach') return this.view === 'chats' && !!this.active;
    if (label === 'Photos & videos' || label === 'Document') return this.menu;
    if (label === 'Text status' || label === 'Photo and video') return this.bigButtons && this.view === 'status' && !this.statusEditor && !this.preview;
    if (label === 'Add status') return this.view === 'status' && !this.statusEditor && !this.preview;
    if (label === 'Text') return this.statusMenu;
    if (label === 'Photos & videos' && this.statusMenu) return true;
    return label === 'Status' || label === 'Chats';
  }
  async evaluate<T>(script: string): Promise<T> {
    const s = WHATSAPP_SITE;
    if (script === s.state) return { ready: true, qr: false } as T;
    if (script === s.compose) return (this.active ? { ...this.places.compose!, text: this.compose } : null) as T;
    if (script === s.caption) return (this.preview ? this.places.caption : null) as T;
    if (script === s.previewSend) return (this.preview || this.statusEditor ? this.places.send : null) as T;
    if (script === s.statusBox) return (this.statusEditor ? { ...this.places.statusBox!, text: this.statusEditor.text } : null) as T;
    if (script === s.myStatus) return (this.view === 'status' ? this.myStatus : null) as T;
    for (const label of Object.keys(this.places)) if (script === s.find!(label)) return (this.visible(label) ? this.places[label] : null) as T;
    if (script === s.read) return this.readNow() as T;
    if (script === s.search) return this.places.search as T;
    if (this.searchText && script === s.chats(normName(this.searchText))) {
      const q = normName(this.searchText);
      return this.chats.filter((c) => normName(c.title).includes(q)).map((c, k) => ({ title: c.title, x: 500, y: 500 + k })) as T;
    }
    if (script.includes('#pane-side span[title]')) return [] as T;
    return null as T;
  }
  async evaluatePage<T>(script: string): Promise<T> {
    const s = WHATSAPP_SITE.store!;
    if (script === s.chats) {
      return this.chats.map((c) => {
        const last = c.msgs.at(-1);
        return { title: c.title, id: c.id, group: c.group, archived: !!c.archived, unread: c.unread, last: last ? { id: last.id, fromMe: last.from === 'me', at: last.at, text: last.text } : null };
      }) as T;
    }
    if (script === s.read) return this.readNow() as T;
    if (script === s.contacts) return this.contacts as T;
    for (const p of this.contacts) {
      if (script === s.openNumber!(p.number)) {
        let c = this.chats.find((x) => x.id === `${p.number}@c.us`);
        if (!c) this.chats.push((c = { title: p.saved ? p.names[0]! : `+${p.number}`, id: `${p.number}@c.us`, group: false, unread: 0, msgs: [] }));
        this.active = c.id;
        return true as T;
      }
    }
    for (const c of this.chats) {
      if (script === s.open(c.id)) {
        this.active = c.id;
        c.unread = 0;
        return true as T;
      }
    }
    return null as T;
  }
  async clickPoint(x: number, y: number) {
    const label = Object.entries(this.places).find(([, p]) => p.x === x && p.y === y)?.[0] ?? `${x},${y}`;
    this.clicks.push(label);
    if (label === 'Attach') this.menu = true;
    else if (label === 'Status') this.view = 'status';
    else if (label === 'Chats') this.view = 'chats';
    else if (label === 'Text status' || label === 'Text') {
      this.statusMenu = false;
      this.statusEditor = { text: '' };
    } else if (label === 'Add status') this.statusMenu = true;
    else if (label === 'compose') this.focus = 'compose';
    else if (label === 'caption') this.focus = 'caption';
    else if (label === 'statusBox') this.focus = 'status';
    else if (label === 'search') this.focus = 'search';
    else if (label.startsWith('500,')) {
      const hit = this.chats.filter((c) => normName(c.title).includes(normName(this.searchText)))[y - 500];
      if (hit) this.active = hit.id;
    }
    else if (label === 'send') this.pressSend();
  }
  async chooseFiles(x: number, y: number, files: string[]) {
    const label = Object.entries(this.places).find(([, p]) => p.x === x && p.y === y)?.[0];
    this.chosen.push(files);
    if (label) this.clicks.push(label);
    this.menu = false;
    this.preview = { files, caption: '', kind: label === 'Photo and video' || this.statusMenu ? 'status' : 'chat' };
    this.statusMenu = false;
    return files.map((f) => path.basename(f));
  }
  async insertText(text: string) {
    if (this.failTyping) return;
    if (this.focus === 'search') this.searchText += text;
    else if (this.focus === 'compose') this.compose += text;
    else if (this.focus === 'caption' && this.preview) this.preview.caption += text;
    else if (this.focus === 'status' && this.statusEditor) this.statusEditor.text += text;
  }
  async press(combo: string) {
    if (combo === 'enter' && this.focus === 'compose' && this.compose) {
      this.addMine(this.compose);
      this.compose = '';
    } else if (combo === 'escape') {
      this.preview = null;
      this.statusEditor = null;
      this.menu = false;
    } else if (combo === 'ctrl+a') {
      /* selects */
    } else if (combo === 'delete') {
      if (this.focus === 'search') this.searchText = '';
      else this.compose = '';
    }
  }
  private addMine(text: string) {
    const c = this.chatById(this.active);
    if (c) c.msgs.push({ id: `me${++this.seq}`, from: 'me', text, status: 'sent', at: Date.now() });
  }
  private pressSend() {
    if (this.sendIgnored) return;
    if (this.statusEditor) {
      if (this.statusEditor.text) this.myStatus = 'My status Today at 14:25';
      this.statusEditor = null;
    } else if (this.preview) {
      if (this.preview.kind === 'status') this.myStatus = 'My status Today at 14:30';
      else for (const f of this.preview.files) this.addMine(`[${/\.(png|jpe?g|mp4)$/i.test(f) ? 'a picture' : `a document (${path.basename(f)})`}]${this.preview.caption ? ` ${this.preview.caption}` : ''}`);
      this.preview = null;
    }
  }
}

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function make() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keo-wa-'));
  dirs.push(dir);
  const linkedFile = path.join(dir, 'whatsapp-web.linked');
  fs.writeFileSync(linkedFile, JSON.stringify({ phone: '+2348000000000', name: null, linkedAt: '2026-12-02T00:00:00Z' }));
  const page = new FakeWhatsApp();
  const wa = new WebChat(WHATSAPP_SITE, { browser: page, linkedFile, setVisible: () => undefined, waitMs: 2000, confirmMs: 4000, settleMs: 0 });
  return { wa, page };
}

describe('WhatsApp read from its own data', () => {
  it('lists people only: no groups, no archived chats; each with when the latest message was sent', async () => {
    const { wa } = make();
    expect(await wa.unread()).toEqual([{ title: 'Läñ-Zô🇰🇼Pabs🤑', count: 2 }]);
    expect(await wa.latest()).toEqual([
      { title: 'Mum', sig: 'm1', incoming: true, at: 1000 },
      { title: 'Läñ-Zô🇰🇼Pabs🤑', sig: 'l1', incoming: true, at: 4000 },
    ]);
    const all = await wa.list();
    expect(all.find((c) => c.title === 'Family group')).toMatchObject({ group: true });
  });

  it('opens a chat by its exact id (a name with emoji and flags, typed without them) and reads who said what', async () => {
    const { wa } = make();
    expect(await wa.openChat('Läñ-ZôPabs')).toMatchObject({ opened: true, header: 'Läñ-Zô🇰🇼Pabs🤑' });
    const r = await wa.read();
    expect(r.messages).toEqual([{ id: 'l1', from: 'them', text: 'Are you there?', status: null, at: 4000 }]);
    expect(r.group).toBe(false);
  });

  it('sends in the right chat even when another chat was opened in between, and sees it arrive', async () => {
    const { wa, page } = make();
    await wa.openChat('Mum');
    page.active = 'lan@lid'; // a live chat looked at someone else meanwhile
    expect(await wa.send('Mum', 'On my way!')).toEqual({ appears: true });
    expect(page.chats[0]!.msgs.at(-1)).toMatchObject({ from: 'me', text: 'On my way!' });
    expect(page.chats[3]!.msgs.some((m) => m.text === 'On my way!')).toBe(false);
  });
});

describe('WhatsApp files and status', () => {
  it('sends pictures as photos with a caption, and documents as documents', async () => {
    const { wa, page } = make();
    await wa.openChat('Mum');
    expect(await wa.sendFiles('Mum', ['C:\\pics\\cake.png'], 'For you 🎂')).toEqual({ appears: true });
    expect(page.clicks).toContain('Photos & videos');
    expect(page.chats[0]!.msgs.at(-1)!.text).toBe('[a picture] For you 🎂');
    expect(await wa.sendFiles('Mum', ['C:\\docs\\plan.pdf'], '')).toEqual({ appears: true });
    expect(page.clicks).toContain('Document');
    expect(page.chats[0]!.msgs.at(-1)!.text).toBe('[a document (plan.pdf)]');
  });

  it('keeps unsent text in the box out of the caption, and puts it back afterwards', async () => {
    const { wa, page } = make();
    await wa.openChat('Mum');
    page.compose = 'half a message';
    expect(await wa.sendFiles('Mum', ['C:\\pics\\cake.png'], '')).toEqual({ appears: true });
    expect(page.chats[0]!.msgs.at(-1)!.text).toBe('[a picture]');
    expect(page.compose).toBe('half a message');
  });

  it('posts a text status and confirms it from “My status”', async () => {
    const { wa, page } = make();
    expect(await wa.postStatus({ text: 'Testing something new 🚀' })).toEqual({ posted: true });
    expect(page.myStatus).toBe('My status Today at 14:25');
    expect(page.view).toBe('chats');
  });

  it('never says a status was posted when it was not', async () => {
    const { wa, page } = make();
    page.sendIgnored = true;
    const r = await wa.postStatus({ text: 'Hello' });
    expect(r).toEqual({ posted: false });
  }, 30_000);

  it('posts nothing when the words did not land in the status', async () => {
    const { wa, page } = make();
    page.failTyping = true;
    await expect(wa.postStatus({ text: 'Hello' })).rejects.toMatchObject({ code: 'draft_mismatch' });
    expect(page.myStatus).toMatch(/Click to add/);
    expect(page.statusEditor).toBeNull();
  });

  it('posts through the “+” menu when the big buttons are not showing (the user already has a status)', async () => {
    const { wa, page } = make();
    page.bigButtons = false;
    page.myStatus = 'My status Today at 14:25';
    expect(await wa.postStatus({ text: 'Keo can post my status now ✅' })).toEqual({ posted: true });
    expect(page.clicks).toContain('Add status');
    expect(page.clicks).toContain('Text');
  }, 30_000);

  it('posts a picture status with a caption', async () => {
    const { wa, page } = make();
    expect(await wa.postStatus({ files: ['C:\\pics\\sunset.jpg'], caption: 'Evening 🌅' })).toEqual({ posted: true });
    expect(page.chosen).toEqual([['C:\\pics\\sunset.jpg']]);
  });
});

describe('Finding the person and sending like a person would', () => {
  const link = 'https://expo.dev/artifacts/eas/yZppVJmM4d0soSBLQFzHDJvwzQ0NhxSly8cdpJcPXdI.apk';

  it('finds a saved contact who has no chat yet, by any spelling of the name, and sends the link in one message', async () => {
    const { wa, page } = make();
    page.contacts = [{ names: ['Kidbro 2'], number: '2348079697268', saved: true }];
    expect(await wa.openChat('kidbro2')).toMatchObject({ opened: true, header: 'Kidbro 2' });
    expect(await wa.send('Kidbro 2', link)).toEqual({ appears: true });
    const chat = page.chats.find((c) => c.title === 'Kidbro 2')!;
    expect(chat.msgs.map((m) => m.text)).toEqual([link]);
  });

  it('when nobody matches, offers the close names and leaves the search box empty', async () => {
    const { wa, page } = make();
    page.contacts = [{ names: ['Kid Bro'], number: '2348000000001', saved: true }];
    const r = await wa.openChat('Kidbro 2');
    expect(r.opened).toBe(false);
    expect(r.candidates).toContain('Kid Bro');
    expect(page.searchText).toBe('');
  });

  it('sends when the box already holds unsent text: the message goes alone and the text is put back', async () => {
    const { wa, page } = make();
    await wa.openChat('Mum');
    page.compose = 'https://expo.dev/artif';
    expect(await wa.send('Mum', link)).toEqual({ appears: true, draftKept: 'https://expo.dev/artif' });
    expect(page.chats[0]!.msgs.at(-1)).toMatchObject({ from: 'me', text: link });
    expect(page.compose).toBe('https://expo.dev/artif');
  });

  it('matches names the way people write them, and never offers unrelated names', () => {
    const names = ['Kid Bro 2 🔥', 'Kidbro', 'Mum', 'Family group', 'Kidbr0 2'];
    expect(similarNames('kidbro 2', names)[0]).toBe('Kid Bro 2 🔥');
    expect(similarNames('kidbro 2', names)).toEqual(expect.arrayContaining(['Kidbro', 'Kidbr0 2']));
    expect(similarNames('kidbro 2', names)).not.toContain('Mum');
    expect(similarNames('zz', names)).toEqual([]);
  });
});
