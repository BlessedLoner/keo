import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseRich } from '../src/shared/rich';

// Loaded by name: this side's type check does not read the window's own files.
const view: string = '../src/renderer/src/components/Markdown';
const { Markdown } = (await import(view)) as { Markdown: FunctionComponent<{ text: string }> };
const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text })).replace(/<\/?span>/g, '');

describe('Keo’s answers on the PC', () => {
  it('a table is a table, also with an empty first heading and | inside a cell', () => {
    const h = html('| | Content Rewards (Whop) | Vyro |\n|---|---|---|\n| Typical rate | About **$0.50** to $2 | $0.70 a\\|b |\n| Payout | Every 10 days | |');
    expect(h).toContain('<table>');
    expect(h).toContain('>Content Rewards (Whop)</th>');
    expect(h).toContain('About <strong>$0.50</strong> to $2</td>');
    expect(h).toContain('$0.70 a|b</td>');
    expect(h.match(/<tr>/g)).toHaveLength(3);
    expect(h).not.toContain('---');
  });

  it('a message in a code block is a text that fits the screen; real code stays code', () => {
    const say = '```\nHi Ada, this is Keo, the AI I use. I heard you asked about me and it did not know who I am.\n\nWhat I do:\n- Give clear plans for real goals, like scholarships and visas\n```';
    expect(parseRich(say).map((b) => b.kind)).toEqual(['draft']);
    expect(html(say)).not.toContain('<pre>');
    for (const code of ['npm run build', 'const a = 1;\nconst longer = "some words that go on for a good while here";', 'curl -s https://heykeo.com | grep title']) expect(parseRich(`\`\`\`\n${code}\n\`\`\``)[0]).toMatchObject({ kind: 'code', text: code });
    expect(html('```js\nlet x\n```')).toContain('<pre>');
  });

  it('numbered steps keep their numbers around notes and lists inside them', () => {
    const h = html('1. Open Settings\n   It is in the menu.\n   - Account\n   - Phone\n2. Press Save\n\nThen:\n\n3. Close it');
    expect(h).toContain('<ol start="1"><li>Open Settings\nIt is in the menu.</li></ol>');
    expect(h).toContain('<ul style="margin-left:18px"><li>Account</li><li>Phone</li></ul>');
    expect(h).toContain('<ol start="2"><li>Press Save</li></ol>');
    expect(h).toContain('<ol start="3"><li>Close it</li></ol>');
  });

  it('web addresses are links; nothing else can run or open', () => {
    const h = html('Sources:\n- https://vyro.com/creators\n- [Terms](https://contentrewards.com/terms)\n- [bad](javascript:alert(1)) <img src=x onerror=alert(1)>\n\nWrite to a@b.co');
    expect(h).toContain('href="https://vyro.com/creators"');
    expect(h).toContain('>vyro.com/creators</a>');
    expect(h).toContain('>Terms</a>');
    expect(h).not.toContain('javascript:');
    expect(h).toContain('&lt;img');
    expect(h).toContain('href="mailto:a@b.co"');
  });
});
