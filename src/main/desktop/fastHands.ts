/**
 * Keo's fast hands: what is on the screen as a short numbered list (every control with its role,
 * name, colour and place), and finding the one the user means from their own words — "the red
 * button", "the box under the green section", "the second paragraph", "Save" — without sending a
 * screenshot to a big model. Most steps are settled here in milliseconds; only what the words cannot
 * settle goes to a small model, as text.
 */
import type { UiaSnapshotRaw } from './backend';

export interface ScreenItem {
  /** The number shown to the model ("14"). */
  n: number;
  rid: string;
  role: string;
  name: string;
  /** On the screen (pixels). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Its main colour in plain words (from the screen picture), when looked at. */
  colour?: string;
  /** Where it sits in the window: "top left", "middle", "bottom right"… */
  place: string;
  /** Can be clicked or typed into (not only a landmark like a section or a heading). */
  control: boolean;
  editable: boolean;
  /** The text in a box or document, as the app reports it. */
  value?: string;
  /** The control the keyboard is in now. */
  focused?: boolean;
}

/** Roles a person clicks or types into. */
const CONTROL_ROLES = new Set(['button', 'splitbutton', 'hyperlink', 'link', 'edit', 'combobox', 'checkbox', 'radiobutton', 'tabitem', 'menuitem', 'listitem', 'treeitem', 'dataitem', 'slider', 'spinner', 'document', 'image']);
/** Roles that mark out an area ("the green section", "the second paragraph"). */
const LANDMARK_ROLES = new Set(['group', 'pane', 'custom', 'text', 'header', 'headeritem', 'statusbar', 'toolbar', 'list', 'table', 'tab', 'menubar', 'titlebar']);

const placeOf = (cx: number, cy: number, win: { x: number; y: number; w: number; h: number }) => {
  const fx = (cx - win.x) / Math.max(1, win.w);
  const fy = (cy - win.y) / Math.max(1, win.h);
  const v = fy < 0.34 ? 'top' : fy > 0.66 ? 'bottom' : 'middle';
  const hz = fx < 0.34 ? 'left' : fx > 0.66 ? 'right' : '';
  return v === 'middle' && !hz ? 'middle' : `${v}${hz ? ` ${hz}` : ''}`;
};

/** The window's controls and landmarks as a numbered list, on screen coordinates, smallest first per spot. */
export function screenMap(snap: UiaSnapshotRaw, max = 220): ScreenItem[] {
  const win = { x: snap.window.x, y: snap.window.y, w: snap.window.w, h: snap.window.h };
  const items: ScreenItem[] = [];
  const seen = new Set<string>();
  for (const n of snap.nodes) {
    if (n.offscreen || n.disabled || n.w === undefined || n.h === undefined || n.x === undefined || n.y === undefined) continue;
    if (n.w < 4 || n.h < 4) continue;
    const role = n.role.toLowerCase();
    const control = CONTROL_ROLES.has(role) || !!n.patterns?.includes('invoke');
    const name = (n.name ?? '').replace(/\s+/g, ' ').trim();
    if (!control && !(LANDMARK_ROLES.has(role) && (name || n.w * n.h > 4000))) continue;
    const x = win.x + n.x;
    const y = win.y + n.y;
    const key = `${role}|${name}|${x}|${y}|${n.w}|${n.h}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ n: 0, rid: n.rid, role, name: name.slice(0, 80), x, y, w: n.w, h: n.h, place: placeOf(x + n.w / 2, y + n.h / 2, win), control, editable: role === 'edit' || role === 'document' || role === 'combobox' || !!n.patterns?.includes('value'), ...(n.value !== undefined ? { value: n.value } : {}), ...(n.focused ? { focused: true } : {}) });
    if (items.length >= max) break;
  }
  // Reading order: top to bottom, then left to right.
  items.sort((a, b) => (Math.abs(a.y - b.y) < 8 ? a.x - b.x : a.y - b.y));
  items.forEach((it, i) => (it.n = i + 1));
  return items;
}

// ----------------------------------------------------------------------------- colours

const COLOURS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'brown', 'grey', 'white', 'black'] as const;
export type ColourName = (typeof COLOURS)[number];

/** A colour's name as a person would say it. */
export function colourName(r: number, g: number, b: number): ColourName {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 510;
  const s = max === min ? 0 : (max - min) / (255 - Math.abs(max + min - 255));
  if (l > 0.92) return 'white';
  if (l < 0.1) return 'black';
  if (s < 0.18) return l > 0.75 ? 'white' : l < 0.18 ? 'black' : 'grey';
  let h: number;
  if (max === r) h = ((g - b) / (max - min)) % 6;
  else if (max === g) h = (b - r) / (max - min) + 2;
  else h = (r - g) / (max - min) + 4;
  h = (h * 60 + 360) % 360;
  if (h < 15 || h >= 340) return l < 0.32 && s < 0.6 ? 'brown' : l > 0.7 ? 'pink' : 'red';
  if (h < 40) return l < 0.4 ? 'brown' : 'orange';
  if (h < 68) return l < 0.35 ? 'brown' : 'yellow';
  if (h < 160) return 'green';
  if (h < 195) return 'teal';
  if (h < 255) return 'blue';
  if (h < 295) return 'purple';
  return 'pink';
}

/**
 * Each item's main colour from a picture of the screen area `area` (RGBA, `width` × `height`):
 * the most common colour inside its box, ignoring white, black and grey unless nothing else is there.
 */
export function colourItems(items: ScreenItem[], pic: { width: number; height: number; data: Uint8Array | Buffer }, area: { x: number; y: number; w: number; h: number }): void {
  const sx = pic.width / Math.max(1, area.w);
  const sy = pic.height / Math.max(1, area.h);
  for (const it of items) {
    const counts = new Map<ColourName, number>();
    const steps = 9;
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < steps; j++) {
        const px = Math.floor((it.x - area.x + ((i + 0.5) / steps) * it.w) * sx);
        const py = Math.floor((it.y - area.y + ((j + 0.5) / steps) * it.h) * sy);
        if (px < 0 || py < 0 || px >= pic.width || py >= pic.height) continue;
        const o = (py * pic.width + px) * 4;
        const c = colourName(pic.data[o]!, pic.data[o + 1]!, pic.data[o + 2]!);
        counts.set(c, (counts.get(c) ?? 0) + 1);
      }
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const vivid = ranked.find(([c, k]) => !['white', 'black', 'grey'].includes(c) && k >= steps * steps * 0.15);
    const top = vivid ?? ranked[0];
    if (top) it.colour = top[0];
  }
}

// ----------------------------------------------------------------------------- finding what the user means

const ROLE_WORDS: Array<[RegExp, (it: ScreenItem) => boolean]> = [
  [/\bbuttons?\b/, (it) => it.role === 'button' || it.role === 'splitbutton'],
  [/\blinks?\b/, (it) => it.role === 'hyperlink' || it.role === 'link'],
  [/\b(box|boxes|field|fields|input|inputs|text ?box|search ?bar|bar)\b/, (it) => it.editable],
  [/\b(check ?box|tick ?box)\b/, (it) => it.role === 'checkbox'],
  [/\btabs?\b/, (it) => it.role === 'tabitem'],
  [/\b(menu item|option)\b/, (it) => it.role === 'menuitem' || it.role === 'listitem'],
  [/\b(picture|image|photo|icon)s?\b/, (it) => it.role === 'image'],
  [/\b(paragraph|line|text)s?\b/, (it) => it.role === 'text'],
  [/\b(section|area|panel|part|block)s?\b/, (it) => !it.control || it.role === 'group' || it.role === 'pane'],
];
const ORDINALS: Record<string, number> = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, fifth: 5, '5th': 5, last: -1 };
const RELATIONS: Array<[RegExp, 'below' | 'above' | 'left' | 'right' | 'inside' | 'near']> = [
  [/\b(under|below|beneath|underneath)\b/, 'below'],
  [/\b(above|over|on top of)\b/, 'above'],
  [/\b(left of|to the left of)\b/, 'left'],
  [/\b(right of|to the right of)\b/, 'right'],
  [/\b(in|inside|within)\b/, 'inside'],
  [/\b(next to|beside|by)\b/, 'near'],
];

const norm = (s: string) => s.toLowerCase().replace(/[“”"'’.,!?:;()]/g, ' ').replace(/\s+/g, ' ').trim();

/** How well an item's name matches the words (0 = not at all). */
function nameScore(it: ScreenItem, words: string): number {
  const name = norm(it.name);
  if (!name) return 0;
  if (name === words) return 100;
  if (words.length >= 3 && name.includes(words)) return 70 - Math.min(30, name.length - words.length);
  if (name.length >= 3 && words.includes(name)) return 60;
  const ws = words.split(' ').filter((w) => w.length > 2);
  const hit = ws.filter((w) => name.includes(w)).length;
  return ws.length && hit ? (40 * hit) / ws.length : 0;
}

interface Want {
  colour?: ColourName;
  role?: (it: ScreenItem) => boolean;
  ordinal?: number;
  name?: string;
  place?: string;
}

/** One description ("the second red button", "Save") into what it asks for. */
function wantOf(text: string): Want {
  const t = ` ${norm(text)} `;
  const w: Want = {};
  for (const c of COLOURS) if (new RegExp(`\\b${c}\\b`).test(t)) w.colour = c;
  if (/\bgr[ae]y\b/.test(t)) w.colour = 'grey';
  for (const [re, f] of ROLE_WORDS) if (re.test(t)) {
    w.role = f;
    break;
  }
  for (const [word, k] of Object.entries(ORDINALS)) if (new RegExp(`\\b${word}\\b`).test(t)) w.ordinal = k;
  const place = /\b(top|bottom|middle)( (left|right))?\b|\b(left|right) side\b/.exec(t);
  if (place) w.place = place[0].replace(' side', '');
  // What is left once colour, kind, order and place words are out: a name to match ("Save", "New chat").
  const rest = t
    .replace(/\b(the|a|an|on|at|of|that|this|one|click|press|tap|open|type|in|into|box|button|link|field|input|section|area|panel|part|paragraph|line|text|tab|icon|picture|image)\b/g, ' ')
    .replace(new RegExp(`\\b(${[...COLOURS, 'gray'].join('|')}|${Object.keys(ORDINALS).join('|')}|top|bottom|middle|left|right|side)\\b`, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (rest) w.name = rest;
  return w;
}

function matches(items: ScreenItem[], w: Want): ScreenItem[] {
  let out = items;
  if (w.role) out = out.filter(w.role);
  if (w.colour) out = out.filter((it) => it.colour === w.colour);
  if (w.place) out = out.filter((it) => it.place.includes(w.place!));
  if (w.name) {
    const scored = out.map((it) => ({ it, s: nameScore(it, w.name!) })).filter((x) => x.s > 0);
    if (scored.length) {
      const best = Math.max(...scored.map((x) => x.s));
      out = scored.filter((x) => x.s >= best - 5).map((x) => x.it);
    } else if (!w.role && !w.colour) out = [];
  }
  if (w.ordinal !== undefined && out.length) {
    const k = w.ordinal === -1 ? out.length - 1 : w.ordinal - 1;
    out = out[k] ? [out[k]!] : [];
  }
  return out;
}

const centre = (it: ScreenItem) => ({ x: it.x + it.w / 2, y: it.y + it.h / 2 });

/** The candidates in the right direction from the anchor, nearest first. */
function related(cands: ScreenItem[], anchor: ScreenItem, rel: 'below' | 'above' | 'left' | 'right' | 'inside' | 'near'): ScreenItem[] {
  const a = centre(anchor);
  const ok = (it: ScreenItem) => {
    const c = centre(it);
    if (it === anchor) return false;
    if (rel === 'inside') return c.x >= anchor.x && c.x <= anchor.x + anchor.w && c.y >= anchor.y && c.y <= anchor.y + anchor.h;
    if (rel === 'below') return c.y > anchor.y + anchor.h - 2;
    if (rel === 'above') return c.y < anchor.y + 2;
    if (rel === 'left') return c.x < anchor.x + 2;
    if (rel === 'right') return c.x > anchor.x + anchor.w - 2;
    return true;
  };
  const dist = (it: ScreenItem) => {
    const c = centre(it);
    // Directly below/above counts closer than far to the side.
    const dx = c.x - a.x;
    const dy = c.y - a.y;
    return rel === 'below' || rel === 'above' ? Math.abs(dy) + Math.abs(dx) * 2 : rel === 'left' || rel === 'right' ? Math.abs(dx) + Math.abs(dy) * 2 : Math.hypot(dx, dy);
  };
  return cands.filter(ok).sort((p, q) => dist(p) - dist(q));
}

export type Resolution = { item: ScreenItem; how: string } | { choices: ScreenItem[] } | null;

/**
 * The item the words mean, when the words settle it: a name ("Save"), a colour and kind ("the red
 * button"), an order ("the second box"), a place ("the button at the top right") or a relation ("the
 * box under the green section"). { choices } when several fit equally; null when nothing does.
 */
export function resolveTarget(items: ScreenItem[], words: string, o: { forTyping?: boolean } = {}): Resolution {
  const t = ` ${norm(words)} `;
  for (const [re, rel] of RELATIONS) {
    const m = re.exec(t);
    if (!m || m.index < 2) continue;
    const target = t.slice(0, m.index).trim();
    const anchorWords = t.slice(m.index + m[0].length).trim();
    if (!target || !anchorWords) continue;
    const anchors = matches(items, wantOf(anchorWords));
    if (!anchors.length) continue;
    let want = wantOf(target);
    if (o.forTyping && !want.role) want = { ...want, role: (it) => it.editable };
    const cands = matches(
      items.filter((it) => it.control),
      { ...want, ordinal: undefined },
    );
    const near = related(cands, anchors[0]!, rel);
    const pick = want.ordinal ? near[want.ordinal === -1 ? near.length - 1 : want.ordinal - 1] : near[0];
    if (pick) return { item: pick, how: `${target} ${m[0].trim()} ${anchors[0]!.name || anchors[0]!.colour || 'it'}` };
  }
  let want = wantOf(words);
  if (o.forTyping && !want.role && !want.name) want = { ...want, role: (it) => it.editable };
  const pool = items.filter((it) => it.control || want.role?.(it));
  const found = matches(pool, want);
  if (found.length === 1) return { item: found[0]!, how: 'by its words' };
  if (found.length > 1) {
    // The same name twice (a toolbar and a menu): the bigger, plainer one first is still a guess — ask.
    return { choices: found.slice(0, 8) };
  }
  return null;
}

/** The list as short lines for a small model ("14 button “Submit” red, bottom right"). */
export function describeItems(items: ScreenItem[], max = 160): string {
  return items
    .slice(0, max)
    .map((it) => `${it.n} ${it.role}${it.name ? ` “${it.name}”` : ''}${it.colour ? ` ${it.colour}` : ''}, ${it.place}`)
    .join('\n');
}

/** An item's centre on the screen, where a click lands. */
export function clickPoint(it: ScreenItem): { x: number; y: number } {
  const c = centre(it);
  return { x: Math.round(c.x), y: Math.round(c.y) };
}

