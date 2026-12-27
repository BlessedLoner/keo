/**
 * A small, safe Markdown reader for Keo's replies, for the phone and the PC (no HTML; links open only
 * http(s) and mailto): blocks and inline styles — line breaks kept, tables, and email and message
 * drafts in their own card.
 */

export interface Inline {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  /** A link to open: https://…, http://… or mailto:… only. */
  link?: string;
}

export type Block =
  | { kind: 'para' | 'heading' | 'quote'; spans: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][]; /** The first number, when it is not 1. */ start?: number; /** How far in a list inside a list is. */ depth?: number }
  | { kind: 'code'; text: string; lang?: string }
  | { kind: 'table'; head: Inline[][]; rows: Inline[][][] }
  /** A message or email the user will send: shown on its own, ready to copy. */
  | { kind: 'draft'; subject: string | null; text: string };

const SAFE = /^(https?:\/\/[^\s<>"]+|mailto:[^\s<>"]+)$/i;

/** Plain text with links found in it: [text](url), bare web addresses and email addresses. */
function withLinks(s: string, style: Omit<Inline, 'text' | 'link'>): Inline[] {
  const out: Inline[] = [];
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index! > last) out.push({ text: s.slice(last, m.index), ...style });
    if (m[1] !== undefined) {
      const url = m[2]!;
      out.push(SAFE.test(url) ? { text: m[1], link: url, ...style } : { text: m[1], ...style });
    } else if (m[3] !== undefined) out.push({ text: m[3].replace(/^https?:\/\//, '').replace(/\/$/, ''), link: m[3], ...style });
    else out.push({ text: m[4]!, link: `mailto:${m[4]}`, ...style });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last), ...style });
  return out;
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  const re = /(\*\*(?!\s)(?:[^*]|\*(?!\*))+\*\*|`[^`]+`|(?<![\w*])\*[^*\s][^*]*\*(?![\w*])|(?<![\w])_[^_\s][^_]*_(?![\w]))/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index! > last) out.push(...withLinks(s.slice(last, m.index), {}));
    const t = m[0];
    if (t.startsWith('**')) out.push(...withLinks(t.slice(2, -2), { bold: true }));
    else if (t.startsWith('`')) out.push({ text: t.slice(1, -1), code: true });
    else out.push(...withLinks(t.slice(1, -1), { italic: true }));
    last = m.index! + t.length;
  }
  if (last < s.length) out.push(...withLinks(s.slice(last), {}));
  return out.length ? out : [{ text: '' }];
}

const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|').replace(/<br\s*\/?>/gi, '\n'));
const isTableLine = (line: string) => /^\s*\|.*\|\s*$/.test(line);

/**
 * Words in a ``` block that are a message or a text to read, not code: shown as a text that fits the
 * screen (a code box would cut every line).
 */
function isProse(lang: string, body: string): boolean {
  if (lang && !/^(text|txt|plaintext|plain|markdown|md)$/.test(lang)) return false;
  const lines = body.split('\n').filter((l) => l.trim());
  const codeLike = lines.filter((l) => /[{};]\s*$|=>|^\s*(import|const|let|var|def|class|function|return|npm|npx|git|cd|sudo|pip)\b|^\s*[$#>]\s|^\s*<\/?\w|\w\(\)|^\s*[\w.-]+\s*=\s*\S/.test(l)).length;
  return !codeLike && lines.some((l) => l.trim().split(/\s+/).length >= 8);
}
const isSeparator = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const SIGN_OFF = /^(thank you|thanks|best|best regards|regards|kind regards|warm regards|sincerely|yours (sincerely|faithfully)|cheers|many thanks)\b/i;
const stripMarks = (s: string) => s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(?<![\w*])\*([^*\s][^*]*)\*(?![\w*])/g, '$1');

export function parseRich(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let para: string[] = [];
  let quote: string[] = [];
  const flush = () => {
    // Line breaks the reply chose stay (an address, a list of details, a signature).
    if (para.length) blocks.push({ kind: 'para', spans: parseInline(para.join('\n')) });
    if (quote.length) blocks.push({ kind: 'quote', spans: parseInline(quote.join('\n')) });
    para = [];
    quote = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*```\s*(\w*)/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith('```'); i++) body.push(lines[i]!);
      const kind = fence[1]!.toLowerCase();
      if (kind === 'draft' || kind === 'email' || kind === 'message') blocks.push(draftOf(body.join('\n').trim()));
      else if (isProse(kind, body.join('\n'))) blocks.push(draftOf(body.join('\n').trim()));
      else blocks.push({ kind: 'code', text: body.join('\n'), ...(kind ? { lang: kind } : {}) });
      continue;
    }
    if (isTableLine(line) && i + 1 < lines.length && isSeparator(lines[i + 1]!)) {
      flush();
      const head = cellsOf(line).map(parseInline);
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && isTableLine(lines[i]!); i++) rows.push(cellsOf(lines[i]!).map(parseInline));
      i--;
      blocks.push({ kind: 'table', head, rows });
      continue;
    }
    const heading = /^#{1,4}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', spans: parseInline(heading[1]!) });
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flush();
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      if (para.length) {
        blocks.push({ kind: 'para', spans: parseInline(para.join('\n')) });
        para = [];
      }
      quote.push(q[1]!);
      continue;
    }
    const item = /^\s*(?:([-*+•])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = !!item[2];
      const depth = Math.min(3, Math.floor(/^\s*/.exec(line.replace(/\t/g, '    '))![0].length / 2));
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === 'list' && prev.ordered === ordered && (prev.depth ?? 0) === depth) prev.items.push(parseInline(item[3]!));
      else blocks.push({ kind: 'list', ordered, items: [parseInline(item[3]!)], ...(ordered && Number(item[2]) > 1 ? { start: Number(item[2]) } : {}), ...(depth ? { depth } : {}) });
      continue;
    }
    // A list item's own next line (indented under it).
    const list = blocks[blocks.length - 1];
    if (/^\s{2,}\S/.test(line) && !para.length && !quote.length && list?.kind === 'list') {
      list.items[list.items.length - 1]!.push({ text: '\n' }, ...parseInline(line.trim()));
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (quote.length) flush();
    para.push(line.trim());
  }
  flush();
  return findDrafts(blocks);
}

function draftOf(text: string): Block {
  const m = /^\s*\**subject\**\s*:\**\s*(.+)$/im.exec(text.split('\n')[0] ?? '');
  return m ? { kind: 'draft', subject: stripMarks(m[1]!).trim(), text: text.split('\n').slice(1).join('\n').trim() } : { kind: 'draft', subject: null, text };
}

/**
 * An email written out in a reply ("Subject: …", a greeting, the body, a sign-off with a name) becomes
 * one draft card instead of loose paragraphs, so it is easy to read and copy whole.
 */
function findDrafts(blocks: Block[]): Block[] {
  const out: Block[] = [];
  const textOf = (b: Block) => (b.kind === 'para' ? b.spans.map((s) => s.text).join('') : null);
  for (let i = 0; i < blocks.length; i++) {
    const t = textOf(blocks[i]!);
    const subject = t ? /^subject\s*:\s*(.+)$/i.exec(t.split('\n')[0]!) : null;
    if (subject) {
      // The sign-off ends it (within a dozen paragraphs); without one it stays as it was.
      let end = -1;
      for (let j = i + 1; j < Math.min(blocks.length, i + 14); j++) {
        const u = textOf(blocks[j]!);
        if (u === null && blocks[j]!.kind !== 'list') break;
        if (u && SIGN_OFF.test(u.trim())) {
          end = j;
          break;
        }
      }
      if (end > 0) {
        const rest = t!.split('\n').slice(1).join('\n');
        const body = [rest, ...blocks.slice(i + 1, end + 1).map((b) => (b.kind === 'list' ? b.items.map((it) => `• ${it.map((s) => s.text).join('')}`).join('\n') : textOf(b)!))].filter((x) => x.trim()).join('\n\n');
        out.push({ kind: 'draft', subject: subject[1]!.trim(), text: body });
        i = end;
        continue;
      }
    }
    out.push(blocks[i]!);
  }
  return out;
}

/** A reply as plain text for copying: the words, lists, tables and code, without the ** and # marks. */
export function plainText(text: string): string {
  const line = (spans: Inline[]) => spans.map((s) => (s.link && !s.link.startsWith('mailto:') && s.text !== s.link.replace(/^https?:\/\//, '').replace(/\/$/, '') ? `${s.text} (${s.link})` : s.text)).join('');
  return parseRich(text)
    .map((b) =>
      b.kind === 'code'
        ? b.text
        : b.kind === 'draft'
          ? draftText(b)
          : b.kind === 'list'
            ? b.items.map((it, i) => `${b.ordered ? `${i + (b.start ?? 1)}.` : '•'} ${line(it)}`).join('\n')
            : b.kind === 'table'
              ? b.rows.map((r) => r.map((c, k) => (k === 0 ? line(c) : `${line(b.head[k] ?? [])}: ${line(c)}`)).join('\n')).join('\n\n')
              : line(b.spans),
    )
    .join('\n\n')
    .trim();
}

/** A draft as the text to paste into an email or chat. */
export function draftText(b: Extract<Block, { kind: 'draft' }>): string {
  return `${b.subject ? `Subject: ${b.subject}\n\n` : ''}${stripMarks(b.text)}`.trim();
}

/** One paragraph of a draft, its own lines kept (a list stays as written), without heading marks. */
export const draftSpans = (paragraph: string): Inline[] => parseInline(paragraph.replace(/^#{1,4}\s+/gm, ''));
