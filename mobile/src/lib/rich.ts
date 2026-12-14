/** A small, safe Markdown reader for Keo's replies (no HTML, no links run): blocks and inline styles. */

export interface Inline {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

export type Block = { kind: 'para' | 'heading'; spans: Inline[] } | { kind: 'list'; ordered: boolean; items: Inline[][] } | { kind: 'code'; text: string };

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|(?<![\w*])\*[^*\s][^*]*\*(?![\w*])|_[^_\s][^_]*_)/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index! > last) out.push({ text: s.slice(last, m.index) });
    const t = m[0];
    if (t.startsWith('**')) out.push({ text: t.slice(2, -2), bold: true });
    else if (t.startsWith('`')) out.push({ text: t.slice(1, -1), code: true });
    else out.push({ text: t.slice(1, -1), italic: true });
    last = m.index! + t.length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out.length ? out : [{ text: '' }];
}

/** A reply as plain text for copying: the words, lists and code, without the ** and # marks. */
export function plainText(text: string): string {
  const line = (spans: Inline[]) => spans.map((s) => s.text).join('');
  return parseRich(text)
    .map((b) => (b.kind === 'code' ? b.text : b.kind === 'list' ? b.items.map((it, i) => `${b.ordered ? `${i + 1}.` : '•'} ${line(it)}`).join('\n') : line(b.spans)))
    .join('\n\n')
    .trim();
}

export function parseRich(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'para', spans: parseInline(para.join(' ')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith('```')) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith('```'); i++) code.push(lines[i]!);
      blocks.push({ kind: 'code', text: code.join('\n') });
      continue;
    }
    const heading = /^#{1,4}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', spans: parseInline(heading[1]!) });
      continue;
    }
    const item = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = !!item[2];
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === 'list' && prev.ordered === ordered) prev.items.push(parseInline(item[3]!));
      else blocks.push({ kind: 'list', ordered, items: [parseInline(item[3]!)] });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return blocks;
}
