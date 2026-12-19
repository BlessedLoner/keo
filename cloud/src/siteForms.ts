/**
 * Forms on published sites: a contact, booking or sign-up form on <name>.heykeo.com sends to
 * /_keo/form on its own address. Keo Cloud keeps the message and emails it to the site's owner, so a
 * site needs no backend of its own for that. Spam is held back by a hidden field the page leaves
 * empty, a per-visitor limit and a per-site daily limit.
 */
import type { Env, Fetch, Supabase } from './gateway';

/** At most this many messages from one visitor to one site in 10 minutes, and per site per day. */
export const FORM_LIMITS = { perVisitor10Min: 5, perSiteDay: 200 };
const MAX_FIELDS = 30;
const MAX_VALUE = 5000;
const MAX_TOTAL = 20_000;
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[a-z]{2,24}$/i;
const RESEND = 'https://api.resend.com/emails';

export interface SiteMessage {
  id: number;
  slug: string;
  form: string;
  fields: Record<string, string>;
  created_at: string;
}

const auth = (env: Env) => ({ apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` });

/** The fields a visitor sent, cleaned: text only, named, short; Keo's own fields (_hp, _next, _form) apart. */
export function cleanFields(raw: Record<string, unknown>): { fields: Record<string, string>; trap: boolean; next: string | null; form: string } | { error: string } {
  const fields: Record<string, string> = {};
  let total = 0;
  for (const [k0, v0] of Object.entries(raw)) {
    const k = k0.trim().slice(0, 60);
    if (!k || k.startsWith('_')) continue;
    if (typeof v0 !== 'string' && typeof v0 !== 'number' && typeof v0 !== 'boolean') continue;
    const v = String(v0).trim();
    if (!v) continue;
    if (v.length > MAX_VALUE) return { error: `“${k}” is too long (at most ${MAX_VALUE} characters).` };
    total += v.length;
    if (total > MAX_TOTAL) return { error: 'The message is too long.' };
    fields[k] = v;
    if (Object.keys(fields).length > MAX_FIELDS) return { error: 'The form has too many fields.' };
  }
  const next = typeof raw._next === 'string' && /^\/(?!\/)[^\s]{0,200}$/.test(raw._next) ? raw._next : null;
  const form = typeof raw._form === 'string' ? raw._form.trim().slice(0, 60) : '';
  return { fields, trap: typeof raw._hp === 'string' && raw._hp.trim() !== '', next, form: form || 'Contact form' };
}

async function bodyOf(req: Request): Promise<Record<string, unknown> | null> {
  const type = req.headers.get('content-type') ?? '';
  if (Number(req.headers.get('content-length') ?? 0) > 64 * 1024) return null;
  try {
    if (type.includes('application/json')) {
      const j = (await req.json()) as unknown;
      return j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
    }
    if (type.includes('application/x-www-form-urlencoded') || type.includes('multipart/form-data')) {
      const f = await req.formData();
      const out: Record<string, unknown> = {};
      f.forEach((v, k) => {
        // Files are not taken; several values of one name are joined.
        if (typeof v !== 'string') return;
        out[k] = k in out ? `${String(out[k])}, ${v}` : v;
      });
      return out;
    }
  } catch {
    return null;
  }
  return null;
}

async function hash(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function thanks(status: number, title: string, words: string, back: string): Response {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><body style="font:16px/1.5 system-ui,sans-serif;background:#faf8f5;color:#1b1b1f;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center"><div style="max-width:28rem;padding:2rem"><h1 style="font-weight:600">${escape(title)}</h1><p style="color:#55565c">${escape(words)}</p><p><a style="color:#1b1b1f" href="${escape(back)}">Back to the site</a></p></div>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );
}

/** POST /_keo/form on a published site: keeps the message and emails it to the site's owner. */
export async function handleSiteForm(req: Request, env: Env, db: Supabase, fetch: Fetch, slug: string, now = Date.now()): Promise<Response> {
  const wantsJson = (req.headers.get('accept') ?? '').includes('application/json') || (req.headers.get('content-type') ?? '').includes('application/json');
  const answer = (status: number, ok: boolean, message: string, next: string | null = null) => {
    if (wantsJson) return new Response(JSON.stringify(ok ? { ok: true, message } : { ok: false, error: message }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    if (ok && next) return new Response(null, { status: 303, headers: { location: next } });
    return thanks(status, ok ? 'Thank you!' : 'Not sent', message, next ?? '/');
  };
  if (req.method !== 'POST') return answer(405, false, 'Forms are sent with POST.');
  const site = (await db.rest<Array<{ slug: string; user_id: string; title: string; taken_down: boolean }>>(`published_sites?slug=eq.${slug}&select=slug,user_id,title,taken_down`).catch(() => []))[0];
  if (!site || site.taken_down) return answer(404, false, 'This site does not take messages.');
  const raw = await bodyOf(req);
  if (!raw) return answer(400, false, 'The form could not be read.');
  const c = cleanFields(raw);
  if ('error' in c) return answer(400, false, c.error);
  // A filled hidden field: a robot. It is told "thank you" and nothing is kept.
  if (c.trap) return answer(200, true, 'Your message was sent.', c.next);
  if (!Object.keys(c.fields).length) return answer(400, false, 'The form is empty.');

  const ip = req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const visitor = await hash(`${ip}|${slug}|${new Date(now).toISOString().slice(0, 10)}`);
  const since = (ms: number) => encodeURIComponent(new Date(now - ms).toISOString());
  const mine = await db.rest<Array<{ id: number }>>(`site_messages?slug=eq.${slug}&visitor=eq.${visitor}&created_at=gte.${since(10 * 60_000)}&select=id`).catch(() => []);
  if (mine.length >= FORM_LIMITS.perVisitor10Min) return answer(429, false, 'Too many messages in a short time. Please try again a little later.');
  const today = await db.rest<Array<{ id: number }>>(`site_messages?slug=eq.${slug}&created_at=gte.${since(24 * 3_600_000)}&select=id`).catch(() => []);
  if (today.length >= FORM_LIMITS.perSiteDay) return answer(429, false, 'This site has had too many messages today. Please try again tomorrow.');

  const rows = await db
    .rest<SiteMessage[]>('site_messages', { method: 'POST', headers: { prefer: 'return=representation' }, body: JSON.stringify({ slug, user_id: site.user_id, form: c.form, fields: c.fields, visitor }) })
    .catch(() => null);
  if (!rows?.[0]) return answer(502, false, 'The message could not be saved. Please try again.');
  await emailOwner(env, db, fetch, site, rows[0]).catch(() => undefined);
  return answer(200, true, 'Your message was sent. Thank you!', c.next);
}

/** Emails a message to the site's owner (their Keo account's address); marks it emailed. */
async function emailOwner(env: Env, db: Supabase, fetch: Fetch, site: { slug: string; user_id: string; title: string }, m: SiteMessage): Promise<void> {
  if (!env.RESEND_API_KEY) return;
  const u = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(site.user_id)}`, { headers: auth(env) });
  const to = u.ok ? ((await u.json()) as { email?: string }).email : undefined;
  if (!to || !EMAIL.test(to)) return;
  const address = `https://${site.slug}.${env.SITES_DOMAIN}`;
  const lines = Object.entries(m.fields).map(([k, v]) => `${k}: ${v}`);
  const replyTo = Object.entries(m.fields).find(([k, v]) => /e-?mail/i.test(k) && EMAIL.test(v))?.[1];
  const name = site.title.replace(/[^\p{L}\p{N} .,'&-]/gu, '').slice(0, 60) || site.slug;
  const r = await fetch(RESEND, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: `${name} (via Keo) <forms@${env.SITES_DOMAIN ?? 'heykeo.com'}>`,
      to: [to],
      ...(replyTo ? { reply_to: replyTo } : {}),
      subject: `New message from ${site.title || site.slug}: ${m.form}`.slice(0, 150),
      text: `${lines.join('\n')}\n\n—\nSent with the form on ${address}.${replyTo ? ' Reply to this email to answer them.' : ''}\nYou can also ask Keo: “any messages from my site?”`,
    }),
  });
  if (r.ok) await db.rest(`site_messages?id=eq.${m.id}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ emailed: true }) }).catch(() => undefined);
}

/** The newest messages of the owner's site (for the app). */
export async function siteMessages(db: Supabase, slug: string, limit: number): Promise<SiteMessage[]> {
  return db.rest<SiteMessage[]>(`site_messages?slug=eq.${slug}&select=id,slug,form,fields,created_at&order=created_at.desc&limit=${Math.max(1, Math.min(100, limit))}`);
}
