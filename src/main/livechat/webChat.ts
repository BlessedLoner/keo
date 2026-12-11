import fs from 'node:fs';
import { headerMatches, holdsText, normName, sameChat, similarNames, type WaMessage } from '../desktop/whatsapp';
import { KeoError } from '../util/errors';

/**
 * A chat app in the background (WhatsApp, Telegram): its web version in Keo's own browser, signed
 * in once on the user's phone, then running without a window. Tests use a fake.
 */
export interface ChatBackground {
  /** "WhatsApp" or "Telegram", for messages to the user. */
  readonly appName: string;
  status(): Promise<WebChatStatus>;
  /** Opens the web app in a window so the user can scan the QR code with their phone. */
  link(): Promise<WebChatStatus>;
  /** Opens a chat by the name the app shows; returns the header name. */
  openChat(contact: string, signal?: AbortSignal): Promise<{ opened: boolean; header: string | null; candidates: string[] }>;
  /** The open chat: its name and the latest messages (oldest first); `group` when the app says it is a group. */
  read(): Promise<{ header: string | null; messages: WaMessage[]; group?: boolean }>;
  /** Sends a message in the open chat (which must be `contact`) and checks it appears. */
  /** `draftKept`: unsent text that was already in the box — moved aside, the message sent, then put back. */
  send(contact: string, text: string, signal?: AbortSignal): Promise<{ appears: boolean; draftKept?: string }>;
  /** Private chats with unread messages, from the chat list (for answer-everyone). */
  unread(): Promise<Array<{ title: string; count: number }>>;
  /**
   * Each private chat's latest message as the chat list shows it: a signature that changes with every
   * new message, and whether that message came from the other person. New messages are found this way
   * even in a chat that is open (it never gets an unread badge) or that the user already read.
   */
  latest?(): Promise<Array<{ title: string; sig: string; incoming: boolean; at?: number }>>;
  /** Every chat in the list (people and groups), newest first, when the app can say. */
  list?(): Promise<ChatListEntry[]>;
  /** Sends files (pictures and videos as media, anything else as documents) in the open chat, with an optional caption. */
  sendFiles?(contact: string, files: string[], caption: string, signal?: AbortSignal): Promise<{ appears: boolean }>;
  /** Posts a status (text, or pictures/videos with a caption) that the user's contacts can see for 24 hours. */
  postStatus?(p: { text?: string; files?: string[]; caption?: string }): Promise<{ posted: boolean }>;
  /** The linked account (number and/or name), as remembered when it was linked; null when not linked. */
  account(): WebChatAccount | null;
  /** Signs Keo's copy out on this PC (its own data is removed). */
  unlink(): Promise<void>;
  close(): Promise<void>;
}

export interface WebChatAccount {
  phone: string | null;
  name: string | null;
  linkedAt: string;
}

export type WebChatStatus = 'not_linked' | 'linking' | 'loading' | 'ready';

/** One chat in the app's list. */
export interface ChatListEntry {
  title: string;
  id: string;
  group: boolean;
  archived?: boolean;
  unread: number;
  last: { id: string; fromMe: boolean; at: number; text: string } | null;
}

/** The account remembered when an app was linked (null when it is not linked). */
export function readLinkedAccount(linkedFile: string): WebChatAccount | null {
  if (!fs.existsSync(linkedFile)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(linkedFile, 'utf8')) as Partial<WebChatAccount>;
    return { phone: j.phone ?? null, name: j.name ?? null, linkedAt: j.linkedAt ?? '' };
  } catch {
    return { phone: null, name: null, linkedAt: '' };
  }
}

/** The browser features this needs (KeoBrowser has them). */
export interface WebChatBrowser {
  running(): boolean;
  tabs(): Promise<Array<{ tab: string; url: string }>>;
  open(url: string, newTab: boolean): Promise<unknown>;
  evaluate<T>(expression: string): Promise<T>;
  /** Runs a script in the page itself (where the app keeps its own data); optional. */
  evaluatePage?<T>(expression: string): Promise<T>;
  /** Clicks a point that opens a file picker and fills it with these files (the picker never shows); optional. */
  chooseFiles?(x: number, y: number, files: string[]): Promise<string[]>;
  clickPoint(x: number, y: number): Promise<void>;
  insertText(text: string): Promise<void>;
  press(combo: string): Promise<unknown>;
  close(): Promise<void>;
}

/**
 * How one web app is laid out. Each script is Keo's own text, run in Keo's isolated world of the
 * page; they return plain data.
 */
export interface WebChatSite {
  appName: string;
  url: string;
  /** { ready: chats are showing, qr: the sign-in code is showing } */
  state: string;
  /** { header, messages: [{ from: 'me'|'them'|'unknown', text, status }] } of the open chat. */
  read: string;
  /** Center (and text) of the search box, or null. */
  search: string;
  /** Center (and text) of the message box, or null. */
  compose: string;
  /** (want: normalised name) → chat entries whose title contains it: [{ title, x, y }]. */
  chats: (want: string) => string;
  /** Private chats with unread messages: [{ title, count }]. */
  unread: string;
  /** Private chats' latest message: [{ title, sig, incoming }] (optional: apps without it use unread badges). */
  latest?: string;
  /** The signed-in account: { phone, name } (either may be null). */
  account: string;
  /**
   * The app's own data, read in the page (exact: who sent what, which chats are groups, message ids
   * and times) — used before the page's look, which changes. Each script returns null when the
   * data is not there (then the page is read instead).
   */
  store?: { chats: string; open: (id: string) => string; read: string; openNumber?: (digits: string) => string; contacts?: string };
  /** Where things are for files and status (WhatsApp): (label) → the centre of a visible button/item with that label or text, or null. */
  find?: (label: string) => string;
  /** The caption box of the picture/document preview. */
  caption?: string;
  /** The send button of the picture/document preview (or of a status). */
  previewSend?: string;
  /** The text box of a new text status. */
  statusBox?: string;
  /** What the "My status" row says now (its latest update time), or null when not showing. */
  myStatus?: string;
}

const TEXT_OF = `const textOf = (el) => { let t = ''; for (const n of el.childNodes) t += n.nodeType === 3 ? n.textContent : n.tagName === 'IMG' ? (n.alt || '') : (n.classList && (n.classList.contains('time') || n.classList.contains('reactions'))) ? '' : textOf(n); return t; };`;
const NORM = `const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/[^\\p{L}\\p{N}+ ]+/gu, ' ').replace(/\\s+/g, ' ').trim();`;
const center = (selector: string) => `(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => { const b = e.getBoundingClientRect(); return b.width && b.height; });
  if (!el) return null;
  const b = el.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2, text: ((el.value !== undefined ? el.value : el.innerText) || '').trim() };
})()`;
const entries = (titleSel: string, rowSel: string) => (want: string) => `(() => {
  ${NORM}
  const out = [];
  for (const s of document.querySelectorAll(${JSON.stringify(titleSel)})) {
    const title = (s.getAttribute('title') || s.textContent || '').trim();
    if (!title || !norm(title).includes(${JSON.stringify(want)})) continue;
    const row = s.closest(${JSON.stringify(rowSel)}) || s;
    const b = row.getBoundingClientRect();
    if (b.width && b.height) out.push({ title, x: b.left + b.width / 2, y: b.top + b.height / 2 });
  }
  return out.slice(0, 10);
})()`;

/** Message types that are not someone writing (security notices, calls, group changes…). */
const WA_SKIP = `/^(e2e_notification|notification_template|notification|gp2|protocol|ciphertext|call_log|broadcast_notification|pinned_message|reaction|keep_in_chat|newsletter_notification)$/`;
const WA_TEXT = `const textOfMsg = (m) => {
  const t = String(m.body && m.type === 'chat' ? m.body : (m.caption || '')).trim();
  const kind = { image: 'a picture', video: 'a video', ptt: 'a voice note', audio: 'an audio', document: 'a document' + (m.filename ? ' (' + m.filename + ')' : ''), sticker: 'a sticker', location: 'a location', vcard: 'a contact card', multi_vcard: 'contact cards', revoked: 'a deleted message', poll_creation: 'a poll', ptv: 'a video note', gif: 'a GIF' }[m.type];
  if (m.type === 'chat') return t;
  return kind ? ('[' + kind + ']' + (t ? ' ' + t : '')) : t;
};`;
const WA_CHATS = `(() => {
  let Chat;
  try { Chat = window.require('WAWebChatCollection').ChatCollection; } catch (e) { return null; }
  if (!Chat || !document.querySelector('#pane-side')) return null;
  ${WA_TEXT}
  const skip = ${WA_SKIP};
  let me = [];
  try { const M = window.require('WAWebUserPrefsMeUser'); me = [M.getMaybeMePnUser && M.getMaybeMePnUser(), M.getMaybeMeLidUser && M.getMaybeMeLidUser()].filter(Boolean).map((w) => w._serialized); } catch (e) { me = []; }
  const out = [];
  for (const c of Chat.getModelsArray()) {
    const server = c.id && c.id.server;
    if (me.includes(c.id._serialized)) continue; // the user's own chat with themself
    const group = server === 'g.us';
    if (!group && server !== 'c.us' && server !== 'lid') continue; // channels, broadcasts, bots
    const title = String(c.formattedTitle || c.name || '').trim();
    if (!title || /\\(you\\)$/i.test(title)) continue;
    const msgs = c.msgs ? c.msgs.getModelsArray() : [];
    let last = null;
    for (let i = msgs.length - 1; i >= 0; i--) { const m = msgs[i]; if (!m || m.isNotification || skip.test(m.type)) continue; last = m; break; }
    out.push({ title, id: c.id._serialized, group, archived: !!c.archive, unread: c.unreadCount > 0 ? c.unreadCount : 0, last: last ? { id: last.id._serialized, fromMe: !!last.id.fromMe, at: (last.t || 0) * 1000, text: textOfMsg(last).slice(0, 200) } : null });
  }
  return out;
})()`;
const WA_OPEN = (id: string) => `(async () => {
  let Chat, Cmd;
  try { Chat = window.require('WAWebChatCollection').ChatCollection; Cmd = window.require('WAWebCmd').Cmd; } catch (e) { return null; }
  const c = Chat.getModelsArray().find((x) => x.id && x.id._serialized === ${JSON.stringify(id)});
  if (!c) return false;
  await Cmd.openChatBottom({ chat: c });
  return true;
})()`;
/** Opens a chat with a phone number (digits with country code), even one not in the list yet. */
const WA_OPEN_NUMBER = (digits: string) => `(async () => {
  let F, W, Cmd;
  try { F = window.require('WAWebFindChatAction'); W = window.require('WAWebWidFactory'); Cmd = window.require('WAWebCmd').Cmd; } catch (e) { return null; }
  const r = await F.findOrCreateLatestChat(W.createWid(${JSON.stringify(digits)} + '@c.us'));
  const chat = r && (r.chat || r);
  if (!chat) return false;
  await Cmd.openChatBottom({ chat });
  return true;
})()`;
/** The account's saved contacts (people only), including ones with no chat yet: the saved name, their own WhatsApp name, and the number. */
const WA_CONTACTS = `(() => {
  let C;
  try { C = window.require('WAWebContactCollection').ContactCollection; } catch (e) { return null; }
  if (!C) return null;
  const out = [];
  for (const c of C.getModelsArray()) {
    const id = c.id && c.id._serialized;
    if (!id || !/@c\\.us$/.test(id)) continue;
    const names = [c.name, c.formattedName, c.pushname, c.verifiedName, c.shortName].map((x) => String(x || '').trim()).filter(Boolean);
    if (!names.length) continue;
    out.push({ names: [...new Set(names)], number: id.split('@')[0], saved: !!c.isMyContact });
  }
  return out.slice(0, 5000);
})()`;
const WA_READ = `(() => {
  let Chat;
  try { Chat = window.require('WAWebChatCollection').ChatCollection; } catch (e) { return null; }
  if (!Chat || !Chat.getActive) return null;
  ${WA_TEXT}
  const skip = ${WA_SKIP};
  const c = Chat.getActive();
  if (!c) return { header: null, messages: [], group: false };
  const group = !!(c.id && c.id.server === 'g.us');
  const ACK = { '-1': 'failed', 0: 'pending', 1: 'sent', 2: 'delivered', 3: 'read', 4: 'played' };
  const messages = c.msgs.getModelsArray().filter((m) => m && !m.isNotification && !skip.test(m.type)).slice(-40).map((m) => {
    const mine = !!m.id.fromMe;
    let text = textOfMsg(m);
    if (group && !mine && text) text = (m.notifyName || (m.author && m.author.user) || 'Someone') + ': ' + text;
    return { id: m.id._serialized, from: mine ? 'me' : 'them', text, status: mine ? (ACK[m.ack] || null) : null, at: (m.t || 0) * 1000 };
  }).filter((m) => m.text);
  let mine = false;
  try { const M = window.require('WAWebUserPrefsMeUser'); mine = [M.getMaybeMePnUser && M.getMaybeMePnUser(), M.getMaybeMeLidUser && M.getMaybeMeLidUser()].filter(Boolean).some((w) => w._serialized === c.id._serialized); } catch (e) { mine = false; }
  const title = String(c.formattedTitle || c.name || '').trim();
  return { header: title ? (mine && !/\\(you\\)$/i.test(title) ? title + ' (You)' : title) : null, messages, group };
})()`;

/** WhatsApp Web (web.whatsapp.com). */
const WA_FIND = (label: string) => `(() => {
  const want = ${JSON.stringify(label)};
  const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  const el = [...document.querySelectorAll('[aria-label], [role="button"], [role="menuitem"], li, button')].filter(vis).find((e) => e.getAttribute('aria-label') === want || (e.innerText || '').trim() === want);
  if (!el) return null;
  const b = el.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
})()`;

export const WHATSAPP_SITE: WebChatSite = {
  store: { chats: WA_CHATS, open: WA_OPEN, read: WA_READ, openNumber: WA_OPEN_NUMBER, contacts: WA_CONTACTS },
  find: WA_FIND,
  caption: center('div[contenteditable="true"][aria-label="Add a caption"]'),
  previewSend: `(() => {
  const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  const el = [...document.querySelectorAll('[role="button"][aria-label^="Send"], [aria-label="Send"]')].filter(vis).find((e) => !e.closest('#main footer'));
  if (!el) return null;
  const b = el.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
})()`,
  myStatus: `(() => {
  const s = [...document.querySelectorAll('span')].find((e) => (e.textContent || '').trim() === 'My status');
  if (!s) return null;
  let row = s;
  for (let k = 0; k < 6 && row.parentElement && (row.innerText || '').trim() === 'My status'; k++) row = row.parentElement;
  return (row.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
})()`,
  statusBox: `(() => {
  const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
  const el = [...document.querySelectorAll('div[contenteditable="true"]')].filter(vis).find((e) => !e.closest('#main') && !e.closest('#side'));
  if (!el) return null;
  const b = el.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2, text: (el.innerText || '').trim() };
})()`,
  appName: 'WhatsApp',
  url: 'https://web.whatsapp.com/',
  state: `(() => ({ ready: !!document.querySelector('#pane-side'), qr: !!document.querySelector('canvas[aria-label], [data-ref] canvas') }))()`,
  read: `(() => {
  ${TEXT_OF}
  const main = document.querySelector('#main');
  if (!main) return { header: null, messages: [] };
  const h = main.querySelector('header span[dir="auto"][title]') || main.querySelector('header span[dir="auto"]');
  // The name as shown, emoji and flags included (WhatsApp draws them as pictures).
  const header = h ? (h.getAttribute('title') || textOf(h) || '').trim() : null;
  const rows = [...main.querySelectorAll('div[role="row"]')].slice(-40);
  const box = main.getBoundingClientRect();
  // WhatsApp changes its page: the user's own messages have been .message-out, then a "You:" label
  // and a status ("Delivered", "Read"); a bubble's tail points its way; and they sit on the right.
  const STATUS = /^\\s*(pending|sent|delivered|read|played)\\s*$/i;
  const messages = rows.map((r) => {
    const labels = [...r.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label') || '');
    const statusLabel = labels.find((l) => STATUS.test(l));
    const bubble = r.querySelector('.copyable-text') || r.querySelector('span.selectable-text');
    const b = bubble ? bubble.getBoundingClientRect() : null;
    const side = b && b.width ? (b.left + b.width / 2 > box.left + box.width / 2 ? 'me' : 'them') : 'unknown';
    const from = r.querySelector('.message-out') || labels.includes('You:') || statusLabel || r.querySelector('[data-icon="tail-out"]') ? 'me'
      : r.querySelector('.message-in') || r.querySelector('[data-icon="tail-in"]') ? 'them'
      : side;
    const el = r.querySelector('.copyable-text .selectable-text') || r.querySelector('span.selectable-text');
    const text = el ? textOf(el).replace(/\\s+/g, ' ').trim() : '';
    const icon = r.querySelector('[data-icon^="msg-"]');
    const status = statusLabel ? statusLabel.trim().toLowerCase() : icon ? icon.getAttribute('data-icon').replace('msg-', '') : null;
    return { from, text, status };
  }).filter((m) => m.text);
  return { header, messages };
})()`,
  // WhatsApp changes its page now and then: the search box has been a contenteditable div and an input.
  search: center('#side div[contenteditable="true"], #side input[type="text"], #side [role="textbox"], [aria-label="Search input textbox"], input[aria-label*="Search" i], div[contenteditable="true"][data-tab="3"]'),
  compose: center('#main footer div[contenteditable="true"], #main footer [role="textbox"], #main div[contenteditable="true"][data-tab="10"]'),
  chats: entries('#pane-side span[title]', '[role="listitem"], [role="row"]'),
  unread: `(() => {
  const out = [];
  for (const row of document.querySelectorAll('#pane-side [role="listitem"], #pane-side [role="row"]')) {
    const badge = row.querySelector('[aria-label*="unread message"]');
    const t = row.querySelector('span[title]');
    if (!badge || !t) continue;
    if (row.querySelector('[data-icon="default-group"], [data-icon="group"]')) continue;
    const n = parseInt((badge.getAttribute('aria-label') || '').replace(/\\D+/g, ' '), 10);
    out.push({ title: (t.getAttribute('title') || '').trim(), count: n > 0 ? n : 1 });
  }
  return out;
})()`,
  latest: `(() => {
  const MINE = /^\\s*(pending|sent|delivered|read|played)\\s*$/i;
  const out = [];
  for (const row of document.querySelectorAll('#pane-side [role="row"], #pane-side [role="listitem"]')) {
    const t = row.querySelector('span[title]');
    if (!t || row.querySelector('[data-icon="default-group"], [data-icon="group"]')) continue;
    const labels = [...row.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label') || '');
    const svgs = [...row.querySelectorAll('svg title')].map((e) => e.textContent || '');
    const icons = [...row.querySelectorAll('[data-icon]')].map((e) => e.getAttribute('data-icon') || '');
    // The user's own last message shows its ticks (Sent, Delivered, Read) or "You:".
    const mine = labels.some((l) => MINE.test(l) || l === 'You:') || svgs.some((x) => /ic-(read|check|dblcheck|double-check|sent|delivered|pending|clock|time)/i.test(x)) || icons.some((x) => /^(msg|status)-(check|dblcheck|time)/.test(x));
    const badge = row.querySelector('[aria-label*="unread message"]');
    let sig = (row.innerText || '').replace(/\\s+/g, ' ').trim();
    if (badge) sig = sig.replace((badge.textContent || '').trim(), '').trim();
    out.push({ title: (t.getAttribute('title') || '').trim(), sig: sig.slice(0, 400), incoming: !mine });
  }
  return out;
})()`,
  account: `(() => {
  const raw = localStorage.getItem('last-wid-md') || localStorage.getItem('last-wid') || '';
  const num = (raw.replace(/"/g, '').split(/[:@]/)[0] || '').replace(/\\D/g, '');
  return { phone: num ? '+' + num : null, name: null };
})()`,
};

/** Telegram Web, version K (web.telegram.org/k/). */
export const TELEGRAM_SITE: WebChatSite = {
  appName: 'Telegram',
  url: 'https://web.telegram.org/k/',
  state: `(() => ({ ready: !!document.querySelector('#column-left .chatlist a.chatlist-chat, #column-left .chatlist-container'), qr: !!document.querySelector('.auth-image canvas, .qr-container canvas, canvas.qr-canvas') }))()`,
  read: `(() => {
  ${TEXT_OF}
  const center = document.querySelector('#column-center');
  const t = center && center.querySelector('.chat-info .peer-title, .top .peer-title');
  const header = t ? (t.textContent || '').trim() : null;
  if (!center) return { header: null, messages: [] };
  const bubbles = [...center.querySelectorAll('.bubbles .bubble')].filter((b) => !b.classList.contains('service')).slice(-40);
  const messages = bubbles.map((b) => {
    const from = b.classList.contains('is-out') ? 'me' : b.classList.contains('is-in') ? 'them' : 'unknown';
    const el = b.querySelector('.translatable-message') || b.querySelector('.message');
    const text = el ? textOf(el).replace(/\\s+/g, ' ').trim() : '';
    const status = b.classList.contains('is-read') ? 'read' : b.classList.contains('is-sent') ? 'sent' : null;
    return { from, text, status };
  }).filter((m) => m.text);
  return { header, messages };
})()`,
  search: center('#column-left input.input-search-input, #column-left .input-search input'),
  compose: center('#column-center .input-message-input[contenteditable="true"]:not(.input-field-input-fake)'),
  chats: entries('#column-left a.chatlist-chat .peer-title', 'a.chatlist-chat'),
  latest: `(() => {
  const out = [];
  for (const row of document.querySelectorAll('#column-left .chatlist a.chatlist-chat')) {
    const t = row.querySelector('.peer-title');
    if (!t || Number(row.getAttribute('data-peer-id') || '0') < 0) continue;
    // The user's own last message shows a sent/read status in the row.
    const mine = !!row.querySelector('.message-status, .sending-status, [class*="tgico-check"], [class*="icon-check"]');
    out.push({ title: (t.textContent || '').trim(), sig: (row.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 400), incoming: !mine });
  }
  return out;
})()`,
  unread: `(() => {
  const out = [];
  for (const row of document.querySelectorAll('#column-left .chatlist a.chatlist-chat')) {
    const badge = row.querySelector('.dialog-subtitle-badge-unread, .badge-unread, .unread');
    const t = row.querySelector('.peer-title');
    if (!badge || !t || badge.classList.contains('is-muted')) continue;
    const peer = Number(row.getAttribute('data-peer-id') || '0');
    if (peer < 0) continue; // groups and channels
    const n = parseInt((badge.textContent || '').replace(/\\D+/g, ''), 10);
    out.push({ title: (t.textContent || '').trim(), count: n > 0 ? n : 1 });
  }
  return out;
})()`,
  account: `(async () => {
  const out = { phone: null, name: null };
  let id = null;
  try { const a = JSON.parse(localStorage.getItem('user_auth') || 'null'); id = a && a.id; } catch {}
  if (!id) for (const k of Object.keys(localStorage)) {
    if (!/^account\\d+$/.test(k)) continue;
    try { const a = JSON.parse(localStorage.getItem(k) || 'null'); id = a && (a.userId || (a.user_auth && a.user_auth.id)); } catch {}
    if (id) break;
  }
  if (!id || !indexedDB.databases) return out;
  for (const d of (await indexedDB.databases()).filter((x) => /^tweb/.test(x.name || ''))) {
    const db = await new Promise((res) => { const r = indexedDB.open(d.name); r.onsuccess = () => res(r.result); r.onerror = () => res(null); });
    if (!db) continue;
    let u = null;
    if ([...db.objectStoreNames].includes('users')) {
      u = await new Promise((res) => { try { const q = db.transaction('users').objectStore('users').get(id); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); } catch { res(null); } });
    }
    db.close();
    if (u) {
      out.phone = u.phone ? '+' + String(u.phone).replace(/\\D/g, '') : null;
      out.name = [u.first_name, u.last_name].filter(Boolean).join(' ') || null;
      break;
    }
  }
  return out;
})()`,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mineWith = (ms: WaMessage[], text: string) => ms.filter((m) => m.from === 'me' && holdsText(m.text, text)).length;

/**
 * A chat app in the background: its web version in its own copy of Keo's browser (its own
 * profile), linked once to the user's phone like any linked device, then running without a window.
 * Live chats read and send through the page itself — no mouse, keyboard or screen — so the user
 * keeps using the computer.
 */
export class WebChat implements ChatBackground {
  private queue: Promise<unknown> = Promise.resolve();
  private visible = false;
  /** Closed for good: a check still under way must not start the browser again (it would hold the profile). */
  private closed = false;
  private unlinking = false;
  /** The app has finished its first sync since the browser started (clicks work). */
  private settled = false;
  /** Page actions under way (a status check then answers from what it knows instead of waiting). */
  private busy = 0;
  private lastReady = false;
  readonly appName: string;

  constructor(
    private readonly site: WebChatSite,
    private readonly d: {
      browser: WebChatBrowser;
      /** A file whose presence means the user linked it once. */
      linkedFile: string;
      /** Told when the browser should run with a window (linking) or without (afterwards). */
      setVisible: (visible: boolean) => void;
      /** Keo's own profile folder for this app (removed on unlink). */
      profileDir?: string;
      /** Told when it got linked or unlinked (the settings panel refreshes). */
      changed?: () => void;
      log?: (event: string, detail: Record<string, unknown>) => void;
      waitMs?: number;
      /** How long a status may take to show as posted (tests use less). */
      confirmMs?: number;
      /** A moment to settle after the app first shows its chats (tests use 0). */
      settleMs?: number;
    },
  ) {
    this.appName = site.appName;
  }

  /** One page action at a time (several live chats share the one page). */
  private one<T>(fn: () => Promise<T>): Promise<T> {
    const wrapped = async () => {
      this.busy++;
      try {
        return await fn();
      } finally {
        this.busy--;
      }
    };
    const run = this.queue.then(wrapped, wrapped);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private linked(): boolean {
    return fs.existsSync(this.d.linkedFile);
  }

  account(): WebChatAccount | null {
    return readLinkedAccount(this.d.linkedFile);
  }

  /** Reads which account is signed in and remembers it (best effort: the page may not say). */
  private async rememberAccount(): Promise<void> {
    const a = await this.d.browser.evaluate<{ phone: string | null; name: string | null }>(this.site.account).catch(() => null);
    const was = this.account();
    const next: WebChatAccount = { phone: a?.phone ?? was?.phone ?? null, name: a?.name ?? was?.name ?? null, linkedAt: was?.linkedAt || new Date().toISOString() };
    fs.writeFileSync(this.d.linkedFile, JSON.stringify(next));
  }

  /** Unlinks at once — never waits behind a page that is still loading (that page is closed). */
  async unlink(): Promise<void> {
    this.unlinking = true;
    try {
      this.visible = false;
      fs.rmSync(this.d.linkedFile, { force: true });
      if (this.d.browser.running()) await this.d.browser.close().catch(() => undefined);
      // Whatever was waiting on the page has stopped; the profile folder can go now.
      await this.one(async () => undefined).catch(() => undefined);
      if (this.d.profileDir) {
        for (let k = 0; k < 5; k++) {
          try {
            fs.rmSync(this.d.profileDir, { recursive: true, force: true });
            break;
          } catch {
            await sleep(400);
          }
        }
      }
      this.d.log?.('web_chat.unlinked', { app: this.site.appName });
      this.d.changed?.();
    } finally {
      this.unlinking = false;
    }
  }

  private async state(): Promise<{ ready: boolean; qr: boolean }> {
    return this.d.browser.evaluate<{ ready: boolean; qr: boolean }>(this.site.state).catch(() => ({ ready: false, qr: false }));
  }

  /** Names close to the last one that could not be found exactly (offered back as "did you mean"). */
  private lastNear: string[] = [];

  /** Runs one of the app's own-data scripts; null when it cannot (then the page is read instead). */
  private async fromStore<T>(script: string | undefined): Promise<T | null> {
    if (!script || !this.d.browser.evaluatePage) return null;
    try {
      return (await this.d.browser.evaluatePage<T | null>(script)) ?? null;
    } catch {
      return null;
    }
  }

  private async readPage(): Promise<{ header: string | null; messages: WaMessage[]; group?: boolean }> {
    const own = await this.fromStore<{ header: string | null; messages: WaMessage[]; group: boolean }>(this.site.store?.read);
    if (own) return own;
    return this.d.browser.evaluate<{ header: string | null; messages: WaMessage[] }>(this.site.read);
  }

  private async storeChats(): Promise<ChatListEntry[] | null> {
    return this.fromStore<ChatListEntry[]>(this.site.store?.chats);
  }

  /** Every chat (people and groups), newest first, from the app's own data. */
  async list(): Promise<ChatListEntry[]> {
    return this.one(async () => {
      await this.ensure();
      const all = await this.storeChats();
      if (!all) throw new KeoError('not_recognized', `${this.site.appName}’s chat list could not be read.`);
      return all;
    });
  }

  /** Starts the web app (without a window once linked) and waits until the chats show. */
  private async ensure(): Promise<void> {
    const app = this.site.appName;
    if (this.closed) throw new KeoError('closed', `${app} in the background was closed.`);
    if (this.unlinking) throw new KeoError('not_linked', `${app} in the background is being unlinked.`);
    if (!this.linked()) throw new KeoError('not_linked', `${app} in the background is not linked yet: ask the user to link it (Keo shows the QR code to scan with their phone).`);
    if (!this.d.browser.running()) {
      this.visible = false;
      this.settled = false;
      this.d.setVisible(false);
      await this.d.browser.open(this.site.url, true);
    } else if (!(await this.d.browser.tabs()).some((t) => t.url.startsWith(new URL(this.site.url).origin))) {
      this.settled = false;
      await this.d.browser.open(this.site.url, false);
    }
    const until = Date.now() + (this.d.waitMs ?? 180_000);
    for (;;) {
      const s = await this.state();
      if (s.ready) {
        this.lastReady = true;
        // Just started: the chat list shows before the app has finished syncing, and clicks are
        // ignored until it has. Wait for its own data (when it has some), then a moment more.
        if (!this.settled) {
          const settleUntil = Date.now() + 60_000;
          while (this.site.store && Date.now() < settleUntil && !(await this.storeChats())) await sleep(500);
          await sleep(this.d.settleMs ?? 2500);
          this.settled = true;
        }
        const a = this.account();
        if (a && !a.phone && !a.name) await this.rememberAccount();
        return;
      }
      if (s.qr) {
        // The phone unlinked it: link again.
        fs.rmSync(this.d.linkedFile, { force: true });
        throw new KeoError('not_linked', `${app} in the background was signed out (it shows a QR code again). Ask the user to link it again.`);
      }
      if (Date.now() > until) throw new KeoError('web_chat_loading', `${app} did not finish loading. Try again in a moment.`);
      await sleep(500);
    }
  }

  /** Quick: never waits for the page (while it is busy or loading, it answers from what it knows). */
  async status(): Promise<WebChatStatus> {
    if (this.visible && this.d.browser.running()) return (await this.quickState()).ready ? 'ready' : 'linking';
    if (!this.linked()) return 'not_linked';
    if (!this.d.browser.running()) return 'ready';
    if (this.busy) return this.lastReady ? 'ready' : 'loading';
    return (await this.quickState()).ready ? 'ready' : 'loading';
  }

  private async quickState(): Promise<{ ready: boolean; qr: boolean }> {
    const s = await Promise.race([this.state(), sleep(3000).then(() => ({ ready: this.lastReady, qr: false }))]);
    this.lastReady = s.ready;
    return s;
  }

  async link(): Promise<WebChatStatus> {
    return this.one(async () => {
      if (this.d.browser.running()) await this.d.browser.close();
      this.visible = true;
      this.d.setVisible(true);
      await this.d.browser.open(this.site.url, true);
      this.d.log?.('web_chat.linking', { app: this.site.appName });
      // Watch for the chats to appear (the user scanned the code), then carry on without a window.
      void (async () => {
        const until = Date.now() + 10 * 60_000;
        while (Date.now() < until && this.visible && this.d.browser.running()) {
          if ((await this.state()).ready) {
            fs.writeFileSync(this.d.linkedFile, JSON.stringify({ phone: null, name: null, linkedAt: new Date().toISOString() }));
            this.d.log?.('web_chat.linked', { app: this.site.appName });
            await sleep(4000); // let it finish syncing
            await this.rememberAccount();
            this.visible = false;
            await this.d.browser.close();
            this.d.setVisible(false);
            this.d.changed?.();
            return;
          }
          await sleep(1500);
        }
      })();
      return 'linking' as const;
    });
  }

  async openChat(contact: string, signal?: AbortSignal): Promise<{ opened: boolean; header: string | null; candidates: string[] }> {
    return this.one(async () => {
      await this.ensure();
      return this.openNow(contact, signal);
    });
  }

  /** Opens the chat (the caller holds the page). */
  private async openNow(contact: string, signal?: AbortSignal): Promise<{ opened: boolean; header: string | null; candidates: string[] }> {
    {
      const b = this.d.browser;
      const now = await this.readPage();
      if (headerMatches(now.header, contact)) return { opened: true, header: now.header, candidates: [] };
      // The app's own data: open the chat by its id (exact), like clicking it in the list.
      const all = await this.storeChats();
      if (all) {
        const hit = all.find((c) => sameChat(c.title, contact)) ?? all.find((c) => headerMatches(c.title, contact));
        if (hit && (await this.fromStore<boolean>(this.site.store!.open(hit.id)))) {
          for (let k = 0; k < 20; k++) {
            const r = await this.readPage();
            if (r.header && (headerMatches(r.header, contact) || r.header === hit.title)) return { opened: true, header: r.header, candidates: [hit.title] };
            await sleep(200);
          }
        }
        // A phone number that is not in the list yet: start the chat with it.
        const digits = contact.replace(/[\s()+-]/g, '');
        const openNumber = async (n: string) => {
          if (!this.site.store?.openNumber || !(await this.fromStore<boolean>(this.site.store.openNumber(n)))) return null;
          for (let k = 0; k < 20; k++) {
            const r = await this.readPage();
            if (r.header) return r.header;
            await sleep(200);
          }
          return null;
        };
        if (!hit && /^\d{7,15}$/.test(digits)) {
          const h = await openNumber(digits);
          if (h) return { opened: true, header: h, candidates: [h] };
        }
        // A saved contact with no chat yet (or a chat under another name): find them in the contacts, as the
        // phone's search does, and open the chat by their number.
        if (!hit && this.site.store?.contacts) {
          const people = (await this.fromStore<Array<{ names: string[]; number: string; saved: boolean }>>(this.site.store.contacts)) ?? [];
          const person = people.find((p) => p.names.some((n) => sameChat(n, contact)));
          if (person) {
            const h = await openNumber(person.number);
            if (h) return { opened: true, header: h, candidates: [h] };
          }
          const near = similarNames(contact, [...all.map((c) => c.title), ...people.filter((p) => p.saved).map((p) => p.names[0]!)]);
          if (near.length) this.lastNear = near;
        }
      }
      const want = normName(contact);
      // A chat already in the list (an unread one is at the top): click it, no search needed.
      const listed = (await b.evaluate<Array<{ title: string; x: number; y: number }>>(this.site.chats(want)).catch(() => [])).find((f) => normName(f.title) === want);
      if (listed) {
        await b.clickPoint(listed.x, listed.y);
        for (let k = 0; k < 16; k++) {
          await sleep(250);
          const r = await this.readPage();
          if (headerMatches(r.header, contact) || headerMatches(r.header, listed.title)) return { opened: true, header: r.header, candidates: [listed.title] };
        }
      }
      const box = await b.evaluate<{ x: number; y: number } | null>(this.site.search);
      if (!box) throw new KeoError('not_recognized', `Could not find ${this.site.appName}’s search box.`);
      const near = this.lastNear;
      this.lastNear = [];
      await b.clickPoint(box.x, box.y);
      await b.press('ctrl+a');
      await b.insertText(contact);
      try {
        let found: Array<{ title: string; x: number; y: number }> = [];
        for (let k = 0; k < 20 && !signal?.aborted; k++) {
          await sleep(250);
          found = await b.evaluate<Array<{ title: string; x: number; y: number }>>(this.site.chats(want));
          if (found.some((f) => sameChat(f.title, contact))) break;
        }
        const titles = [...new Set([...found.map((f) => f.title), ...near])].slice(0, 8);
        const exact = found.find((f) => sameChat(f.title, contact)) ?? (found.length && new Set(found.map((f) => f.title)).size === 1 ? found[0] : undefined);
        if (!exact) return { opened: false, header: null, candidates: titles };
        await b.clickPoint(exact.x, exact.y);
        for (let k = 0; k < 16; k++) {
          await sleep(250);
          const r = await this.readPage();
          if (headerMatches(r.header, contact) || headerMatches(r.header, exact.title)) return { opened: true, header: r.header, candidates: titles };
        }
        return { opened: false, header: null, candidates: titles };
      } finally {
        // Never leave the name in the search box: it would get in the way of the next step.
        const still = await b.evaluate<{ x: number; y: number } | null>(this.site.search).catch(() => null);
        if (still) {
          await b.clickPoint(still.x, still.y).catch(() => undefined);
          await b.press('ctrl+a').catch(() => undefined);
          await b.press('delete').catch(() => undefined);
        }
        await b.press('escape').catch(() => undefined);
      }
    }
  }

  /** Makes sure `contact`'s chat is the open one (opening it if needed) — in the same turn as what follows. */
  private async ensureOpen(contact: string, signal?: AbortSignal): Promise<void> {
    const now = await this.readPage();
    if (headerMatches(now.header, contact)) return;
    const o = await this.openNow(contact, signal);
    if (!o.opened) throw new KeoError('chat_not_found', `Could not open the chat with “${contact}”. Nothing was sent.`);
  }

  async read(): Promise<{ header: string | null; messages: WaMessage[]; group?: boolean }> {
    return this.one(async () => {
      await this.ensure();
      return this.readPage();
    });
  }

  /** People's chats only (never groups): each one's latest message, from the app's own data when it can. */
  async latest(): Promise<Array<{ title: string; sig: string; incoming: boolean; at?: number }>> {
    return this.one(async () => {
      await this.ensure();
      const all = await this.storeChats();
      if (all) return all.filter((c) => !c.group && !c.archived && c.last).map((c) => ({ title: c.title, sig: c.last!.id, incoming: !c.last!.fromMe, at: c.last!.at }));
      if (!this.site.latest) return [];
      return this.d.browser.evaluate<Array<{ title: string; sig: string; incoming: boolean }>>(this.site.latest!);
    });
  }

  /** People's chats with unread messages (never groups). */
  async unread(): Promise<Array<{ title: string; count: number }>> {
    return this.one(async () => {
      await this.ensure();
      const all = await this.storeChats();
      if (all) return all.filter((c) => !c.group && !c.archived && c.unread > 0).map((c) => ({ title: c.title, count: c.unread }));
      return this.d.browser.evaluate<Array<{ title: string; count: number }>>(this.site.unread);
    });
  }

  async send(contact: string, text: string, signal?: AbortSignal): Promise<{ appears: boolean; draftKept?: string }> {
    return this.one(async () => {
      await this.ensure();
      const b = this.d.browser;
      await this.ensureOpen(contact, signal);
      const before = await this.readPage();
      if (!headerMatches(before.header, contact)) throw new KeoError('chat_mismatch', `The open chat is “${before.header ?? 'none'}”, not “${contact}”. Nothing was sent.`);
      const box = await b.evaluate<{ x: number; y: number; text: string } | null>(this.site.compose);
      if (!box) throw new KeoError('not_recognized', 'Could not find the message box. Nothing was sent.');
      await b.clickPoint(box.x, box.y);
      // Unsent text already in the box (left from before, or typed on another device): move it aside so it
      // is not sent with the message, and put it back afterwards — nothing of the user's is lost.
      const leftover = box.text.trim();
      if (leftover) {
        await b.press('ctrl+a');
        await b.press('delete');
        const now = await b.evaluate<{ text: string } | null>(this.site.compose);
        if (now?.text.trim()) throw new KeoError('draft_present', 'The message box had text in it that Keo could not clear, so nothing was sent.');
      }
      const lines = text.split(/\r?\n/);
      for (const [k, line] of lines.entries()) {
        if (k) await b.press('shift+enter');
        if (line) await b.insertText(line);
      }
      const clear = async () => {
        await b.press('ctrl+a');
        await b.press('delete');
      };
      if (signal?.aborted) {
        await clear();
        throw new KeoError('cancelled', 'Cancelled before sending. Nothing was sent.');
      }
      const typed = await b.evaluate<{ text: string } | null>(this.site.compose);
      if (!typed || !holdsText(typed.text, text)) {
        await clear();
        throw new KeoError('draft_mismatch', 'The message box did not hold exactly the reply, so Keo cleared it and sent nothing.');
      }
      await b.press('enter');
      for (let k = 0; k < 20; k++) {
        await sleep(250);
        // One more of Keo's own messages holding this text than before (an earlier identical one does not count).
        if (mineWith((await this.readPage()).messages, text) > mineWith(before.messages, text)) {
          if (leftover) await this.typeLines(leftover).catch(() => undefined);
          return { appears: true, ...(leftover ? { draftKept: leftover } : {}) };
        }
      }
      if (leftover) await this.typeLines(leftover).catch(() => undefined);
      return { appears: false, ...(leftover ? { draftKept: leftover } : {}) };
    });
  }

  private async at(script: string | undefined, label: string, tries = 12): Promise<{ x: number; y: number }> {
    if (!script) throw new KeoError('unsupported', `${this.site.appName} in the background cannot do that yet.`);
    for (let k = 0; k < tries; k++) {
      const p = await this.d.browser.evaluate<{ x: number; y: number } | null>(script).catch(() => null);
      if (p) return p;
      await sleep(250);
    }
    throw new KeoError('not_recognized', `Could not find “${label}” in ${this.site.appName}.`);
  }

  /** Types text (several lines too) where the keyboard is. */
  private async typeLines(text: string): Promise<void> {
    for (const [k, line] of text.split(/\r?\n/).entries()) {
      if (k) await this.d.browser.press('shift+enter');
      if (line) await this.d.browser.insertText(line);
    }
  }

  /** Leaves a preview or editor without sending anything. */
  private async backOut(): Promise<void> {
    await this.d.browser.press('escape').catch(() => undefined);
    await sleep(300);
    await this.d.browser.press('escape').catch(() => undefined);
  }

  async sendFiles(contact: string, files: string[], caption: string, signal?: AbortSignal): Promise<{ appears: boolean }> {
    return this.one(async () => {
      await this.ensure();
      const b = this.d.browser;
      if (!b.chooseFiles || !this.site.find) throw new KeoError('unsupported', `${this.site.appName} in the background cannot send files yet.`);
      if (!files.length) throw new KeoError('invalid_input', 'No files to send.');
      await this.ensureOpen(contact, signal);
      const before = await this.readPage();
      if (!headerMatches(before.header, contact)) throw new KeoError('chat_mismatch', `The open chat is “${before.header ?? 'none'}”, not “${contact}”. Nothing was sent.`);
      const box = await b.evaluate<{ x: number; y: number; text: string } | null>(this.site.compose);
      // Unsent text in the box would ride along as the caption: move it aside and put it back afterwards.
      const leftover = box?.text.trim() ?? '';
      if (box && leftover) {
        await b.clickPoint(box.x, box.y);
        await b.press('ctrl+a');
        await b.press('delete');
        if ((await b.evaluate<{ text: string } | null>(this.site.compose))?.text.trim()) throw new KeoError('draft_present', 'The message box had text in it that Keo could not clear, so nothing was sent.');
      }
      const putBack = async () => {
        if (!leftover) return;
        const c = await b.evaluate<{ x: number; y: number } | null>(this.site.compose).catch(() => null);
        if (c) {
          await b.clickPoint(c.x, c.y).catch(() => undefined);
          await this.typeLines(leftover).catch(() => undefined);
        }
      };
      const media = files.every((f) => /\.(jpe?g|png|gif|webp|heic|mp4|mov|m4v|3gp|webm|avi|mkv)$/i.test(f));
      const attach = await this.at(this.site.find('Attach'), 'Attach');
      await b.clickPoint(attach.x, attach.y);
      await sleep(500);
      try {
        const item = await this.at(this.site.find(media ? 'Photos & videos' : 'Document'), media ? 'Photos & videos' : 'Document');
        await b.chooseFiles(item.x, item.y, files);
        // The preview: pictures are prepared first (a big video takes a while).
        const send = await this.at(this.site.previewSend, 'Send', 120);
        if (caption.trim()) {
          const cap = await this.at(this.site.caption, 'Add a caption', 8).catch(() => null);
          if (cap) {
            await b.clickPoint(cap.x, cap.y);
            await this.typeLines(caption.trim());
          }
        }
        if (signal?.aborted) throw new KeoError('cancelled', 'Cancelled before sending. Nothing was sent.');
        await b.clickPoint(send.x, send.y);
      } catch (e) {
        this.d.log?.('web_chat.action_failed', { app: this.site.appName, error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
        await this.backOut();
        throw e;
      }
      const mineMedia = (ms: WaMessage[]) => ms.filter((m) => m.from === 'me' && m.text.startsWith('[')).length;
      for (let k = 0; k < 60; k++) {
        await sleep(500);
        if (mineMedia((await this.readPage()).messages) > mineMedia(before.messages)) {
          await putBack();
          return { appears: true };
        }
      }
      await putBack();
      return { appears: false };
    });
  }

  async postStatus(p: { text?: string; files?: string[]; caption?: string }): Promise<{ posted: boolean }> {
    return this.one(async () => {
      await this.ensure();
      const b = this.d.browser;
      if (!this.site.find || !b.chooseFiles) throw new KeoError('unsupported', `${this.site.appName} in the background cannot post a status yet.`);
      const files = p.files ?? [];
      const text = (p.text ?? '').trim();
      if (!files.length && !text) throw new KeoError('invalid_input', 'A status needs text or a picture/video.');
      const nav = await this.at(this.site.find('Status'), 'Status');
      await b.clickPoint(nav.x, nav.y);
      await sleep(1200);
      // How "My status" reads now: posting is confirmed when it changes (a new update time).
      const mine = () => (this.site.myStatus ? b.evaluate<string | null>(this.site.myStatus).catch(() => null) : Promise.resolve(null));
      const before = await mine();
      try {
        // "Add status" (+) at the top is always there; the big buttons on the right show only sometimes.
        const pick = async (menuItem: string, bigButton: string) => {
          const plus = await this.at(this.site.find!('Add status'), 'Add status', 8).catch(() => null);
          if (plus) {
            await b.clickPoint(plus.x, plus.y);
            await sleep(600);
            const item = await this.at(this.site.find!(menuItem), menuItem, 8).catch(() => null);
            if (item) return item;
            await b.press('escape').catch(() => undefined);
          }
          return this.at(this.site.find!(bigButton), bigButton, 20);
        };
        if (files.length) {
          const add = await pick('Photos & videos', 'Photo and video');
          await b.chooseFiles(add.x, add.y, files);
          const send = await this.at(this.site.previewSend, 'Send', 120);
          const caption = (p.caption ?? text).trim();
          if (caption) {
            const cap = await this.at(this.site.caption, 'Add a caption', 8).catch(() => null);
            if (cap) {
              await b.clickPoint(cap.x, cap.y);
              await this.typeLines(caption);
            }
          }
          await b.clickPoint(send.x, send.y);
        } else {
          const add = await pick('Text', 'Text status');
          await b.clickPoint(add.x, add.y);
          await sleep(1200);
          const box = await this.at(this.site.statusBox, 'Type a status');
          await b.clickPoint(box.x, box.y);
          await this.typeLines(text);
          await sleep(800);
          // The words must really be in the status before Send (never an empty or different status).
          const typed = await b.evaluate<{ text: string } | null>(this.site.statusBox!).catch(() => null);
          if (!typed || !holdsText(typed.text, text)) throw new KeoError('draft_mismatch', 'The status did not hold exactly the approved text, so Keo posted nothing.');
          const send = await this.at(this.site.previewSend, 'Send');
          await b.clickPoint(send.x, send.y);
        }
      } catch (e) {
        this.d.log?.('web_chat.action_failed', { app: this.site.appName, error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
        await this.backOut();
        throw e;
      }
      // Posted only when "My status" shows a new update (a picture or video may take a while to upload).
      let posted = false;
      for (let k = 0; k < Math.ceil((this.d.confirmMs ?? 60_000) / 500) && !posted; k++) {
        await sleep(500);
        const now = await mine();
        // A new time on "My status"; or (two updates in the same minute) the editor closed by itself
        // after Send and "My status" shows an update.
        const closed = !(await b.evaluate<{ x: number } | null>(this.site.previewSend!).catch(() => null));
        posted = !!now && !/click to add/i.test(now) && (now !== before || (closed && k >= 3));
      }
      const chats = await this.at(this.site.find('Chats'), 'Chats', 4).catch(() => null);
      if (chats) await b.clickPoint(chats.x, chats.y);
      return { posted };
    });
  }

  /** Closes it for good (Keo shutting down or switching account): nothing reopens it afterwards. */
  async close(): Promise<void> {
    this.closed = true;
    this.visible = false;
    await this.d.browser.close();
  }
}
