import fs from 'node:fs';
import path from 'node:path';

/**
 * A form sent in the preview (to /_keo/form, as on a published site, where Keo Cloud emails it to the
 * owner): kept in the build's data/form-messages.json, so Keo and the user can see it arrived. Answers
 * like Keo Cloud does: JSON for fetch(), a thank-you page or the site's own page (_next) for a form.
 */
export async function previewForm(req: Request, dir: string): Promise<Response> {
  const json = (req.headers.get('accept') ?? '').includes('application/json') || (req.headers.get('content-type') ?? '').includes('application/json');
  const answer = (status: number, ok: boolean, message: string, next: string | null = null): Response => {
    if (json) return new Response(JSON.stringify(ok ? { ok: true, message } : { ok: false, error: message }), { status, headers: { 'content-type': 'application/json' } });
    if (ok && next) return new Response(null, { status: 303, headers: { location: next } });
    return new Response(`<!doctype html><meta charset="utf-8"><title>${ok ? 'Thank you!' : 'Not sent'}</title><body style="font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center"><div><h1>${ok ? 'Thank you!' : 'Not sent'}</h1><p>${message}</p><p><a href="/">Back to the site</a></p></div>`, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
  };
  if (req.method !== 'POST') return answer(405, false, 'Forms are sent with POST.');
  let raw: Record<string, unknown> = {};
  try {
    if (json) raw = (await req.json()) as Record<string, unknown>;
    else (await req.formData()).forEach((v, k) => typeof v === 'string' && (raw[k] = k in raw ? `${String(raw[k])}, ${v}` : v));
  } catch {
    return answer(400, false, 'The form could not be read.');
  }
  const fields = Object.fromEntries(
    Object.entries(raw)
      .filter(([k, v]) => !k.startsWith('_') && ['string', 'number', 'boolean'].includes(typeof v) && String(v).trim())
      .map(([k, v]) => [k.slice(0, 60), String(v).trim().slice(0, 5000)]),
  );
  const next = typeof raw._next === 'string' && /^\/(?!\/)\S{0,200}$/.test(raw._next) ? raw._next : null;
  if (typeof raw._hp === 'string' && raw._hp.trim()) return answer(200, true, 'Your message was sent.', next);
  if (!Object.keys(fields).length) return answer(400, false, 'The form is empty.');
  const file = path.join(dir, 'data', 'form-messages.json');
  const list: unknown[] = (() => {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return Array.isArray(j) ? j : [];
    } catch {
      return [];
    }
  })();
  list.unshift({ at: new Date().toISOString(), form: typeof raw._form === 'string' ? raw._form.slice(0, 60) : 'Contact form', fields });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list.slice(0, 200), null, 2));
  return answer(200, true, 'Your message was sent. Thank you!', next);
}
