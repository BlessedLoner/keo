import type { LoadedImage } from './docx';
import type { DocSpec } from './specs';

/**
 * A document spec as one self-contained, printable HTML page (inline styles, pictures as data: URLs,
 * no scripts), for turning into a PDF. Same content and order as the Word version.
 */
export function docToHtml(s: DocSpec, images: Map<string, LoadedImage>): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const inline = (t: string) =>
    esc(t)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/\n/g, '<br>');
  const mime = (p: string) => (/\.png$/i.test(p) ? 'image/png' : /\.gif$/i.test(p) ? 'image/gif' : 'image/jpeg');
  const body: string[] = [];
  for (const b of s.blocks) {
    if (b.type === 'heading') body.push(`<h${b.level + 1}>${esc(b.text)}</h${b.level + 1}>`);
    else if (b.type === 'paragraph') body.push(`<p${b.align ? ` style="text-align:${b.align}"` : ''}>${inline(b.text)}</p>`);
    else if (b.type === 'bullets') {
      const tag = b.ordered ? 'ol' : 'ul';
      body.push(`<${tag}>${b.items.map((x) => `<li>${inline(x)}</li>`).join('')}</${tag}>`);
    } else if (b.type === 'table') {
      const head = b.header?.length ? `<thead><tr>${b.header.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>` : '';
      body.push(`<table>${head}<tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    } else if (b.type === 'page_break') body.push('<div style="page-break-after:always"></div>');
    else if (b.type === 'image') {
      const img = images.get(b.path);
      if (!img) continue;
      const width = b.widthCm ? `${b.widthCm}cm` : '100%';
      body.push(`<figure><img src="data:${mime(b.path)};base64,${img.data.toString('base64')}" style="max-width:100%;width:${width}">${b.caption ? `<figcaption>${esc(b.caption)}</figcaption>` : ''}</figure>`);
    }
  }
  const font = `'${s.font}', 'Segoe UI', Arial, sans-serif`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(s.title)}</title><style>
@page { size: A4; margin: 2cm; }
body { font-family: ${font}; font-size: 11pt; line-height: 1.5; color: #1a1a1a; }
h1 { font-size: 22pt; margin: 0 0 4pt; } .sub { color: #555; font-size: 13pt; margin: 0 0 18pt; }
h2 { font-size: 16pt; margin: 18pt 0 6pt; } h3 { font-size: 13pt; margin: 14pt 0 4pt; } h4 { font-size: 11.5pt; margin: 12pt 0 4pt; }
p { margin: 0 0 8pt; } ul, ol { margin: 0 0 8pt 18pt; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 6pt 0 12pt; } th, td { border: 1px solid #bbb; padding: 4pt 6pt; text-align: left; vertical-align: top; } th { background: #f0f0f0; }
figure { margin: 8pt 0 12pt; } figcaption { color: #555; font-size: 9.5pt; margin-top: 3pt; }
</style></head><body><h1>${esc(s.title)}</h1>${s.subtitle ? `<p class="sub">${esc(s.subtitle)}</p>` : ''}${body.join('\n')}</body></html>`;
}
