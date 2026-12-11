import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createCapabilities } from '../src/main/capabilities/create';
import { docToHtml } from '../src/main/create/docHtml';
import { CreatedFiles } from '../src/main/create/output';
import { DocSpec } from '../src/main/create/specs';
import { tempDir } from './helpers';

const ctx = { signal: new AbortController().signal, conversationId: null } as never;

describe('Making a PDF', () => {
  it('lays the document out as a printable page: title, headings, bold, lists and tables, nothing executable', () => {
    const spec = DocSpec.parse({
      title: 'Budget <2026>',
      blocks: [
        { type: 'heading', text: 'Monthly costs' },
        { type: 'paragraph', text: 'Rent is **the biggest** cost.' },
        { type: 'bullets', items: ['Food', 'Transport'] },
        { type: 'table', header: ['Item', 'Naira'], rows: [['Rent', '150,000']] },
      ],
    });
    const html = docToHtml(spec, new Map());
    expect(html).toContain('<h1>Budget &lt;2026&gt;</h1>');
    expect(html).toContain('<h2>Monthly costs</h2>');
    expect(html).toContain('<strong>the biggest</strong>');
    expect(html).toContain('<li>Transport</li>');
    expect(html).toContain('<td>150,000</td>');
    expect(html).not.toMatch(/<script/i);
  });

  it('saves a real PDF in Documents\\Keo, and refuses to save anything that is not a PDF', async () => {
    const root = tempDir('keo-pdf-');
    const make = (renderPdf: (html: string) => Promise<Buffer>) =>
      createCapabilities({
        outputRoot: () => path.join(root, 'Keo'),
        allowed: () => true,
        userTexts: () => [],
        openPath: async () => false,
        created: new CreatedFiles(path.join(root, 'created.json')),
        backupRoot: () => path.join(root, 'backups'),
        renderPdf,
      }).find((c) => c.id === 'create.pdf')!;
    const fakePdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(2000, 32)]);
    const pdf = make(async () => fakePdf);
    const input = pdf.input.parse({ title: 'Budget', blocks: [{ type: 'paragraph', text: 'Rent 150000' }] });
    const out = (await pdf.execute(input as never, ctx)) as { path: string };
    expect(out.path).toBe(path.join(root, 'Keo', 'Budget.pdf'));
    expect(fs.readFileSync(out.path).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const broken = make(async () => Buffer.from('<html>oops</html>'));
    await expect(broken.execute(input as never, ctx)).rejects.toMatchObject({ code: 'build_failed' });
  });
});
