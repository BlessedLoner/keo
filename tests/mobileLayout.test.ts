import { describe, expect, it } from 'vitest';
import { draftText, parseRich, plainText, type Block } from '../mobile/src/lib/rich';

const kinds = (t: string) => parseRich(t).map((b) => b.kind);

describe('Keo Mobile: replies laid out to be read on a phone', () => {
  it('the Flutterwave reply: the email becomes one draft card with its subject, details kept on their own lines', () => {
    const reply = [
      'I found Flutterwave’s support email: **hi@flutterwavego.com**. Their Help Center says to contact them by email.',
      '',
      '**Subject:** Follow-up: Request to correct business name — Merchant ID 100881758',
      '',
      'Hello Flutterwave Support,',
      '',
      'I’m following up on my request to correct the business name on my account.',
      '',
      '**Merchant ID:** 100881758',
      '**Current business name on my Flutterwave account:** [enter current name]',
      '**Correct CAC-registered business name:** [enter exact name]',
      '',
      'Thank you,',
      '[Your full name]',
      '[Email address or phone number linked to your Flutterwave account]',
      '',
      'Send it to **hi@flutterwavego.com**. See the [Help Center article](https://flutterwave.com/us/support/my-account).',
    ].join('\n');
    const blocks = parseRich(reply);
    expect(blocks.map((b) => b.kind)).toEqual(['para', 'draft', 'para']);
    const draft = blocks[1] as Extract<Block, { kind: 'draft' }>;
    expect(draft.subject).toBe('Follow-up: Request to correct business name — Merchant ID 100881758');
    expect(draft.text).toContain('Merchant ID: 100881758\nCurrent business name');
    expect(draftText(draft)).toContain('Merchant ID: 100881758\nCurrent business name on my Flutterwave account: [enter current name]');
    expect(draftText(draft)).toMatch(/Thank you,\n\[Your full name\]\n\[Email address/);
    // The email address and the article are links, not raw Markdown.
    const first = blocks[0] as Extract<Block, { spans: unknown }>;
    expect(first.spans.find((s) => s.link)?.link).toBe('mailto:hi@flutterwavego.com');
    const last = blocks[2] as Extract<Block, { spans: unknown }>;
    expect(last.spans.find((s) => s.text === 'Help Center article')?.link).toBe('https://flutterwave.com/us/support/my-account');
    expect(plainText(reply)).not.toContain('](');
  });

  it('the scholarship table becomes one card per row, never raw | --- | text', () => {
    const reply = [
      '## Options and deadlines',
      '| Scholarship | Covers | Deadline | Days left |',
      '|---|---|---|---|',
      '| **Erasmus Mundus** | About €1,400/month | GrEnFIn: **7 Jan** | 27 to 79 |',
      '| **Swedish Institute** | Master’s | **15 Jan** | 35 |',
      'Sources: the Erasmus+ site.',
    ].join('\n');
    expect(kinds(reply)).toEqual(['heading', 'table', 'para']);
    const t = parseRich(reply)[1] as Extract<Block, { kind: 'table' }>;
    expect(t.head.map((c) => c.map((s) => s.text).join(''))).toEqual(['Scholarship', 'Covers', 'Deadline', 'Days left']);
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0]![0]![0]).toMatchObject({ text: 'Erasmus Mundus', bold: true });
    expect(plainText(reply)).toContain('Erasmus Mundus\nCovers: About €1,400/month\nDeadline: GrEnFIn: 7 Jan');
    expect(plainText(reply)).not.toContain('|');
  });

  it('a ```draft block is a draft; only http(s) and mailto links open; a reply without a sign-off stays as it is', () => {
    expect(kinds('Here it is:\n```draft\nSubject: Hi\nHello Ada,\nSee you Friday.\n```')).toEqual(['para', 'draft']);
    const spans = (parseRich('[x](javascript:alert(1)) and https://heykeo.com/')[0] as Extract<Block, { spans: unknown }>).spans;
    expect(spans.find((s) => s.text === 'x')?.link).toBeUndefined();
    expect(spans.find((s) => s.link)?.link).toBe('https://heykeo.com/');
    expect(kinds('Subject: notes on the meeting\n\nWe talked about the plan.')).toEqual(['para', 'para']);
  });
});
