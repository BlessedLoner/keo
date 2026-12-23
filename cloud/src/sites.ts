/**
 * Published sites: a user publishes a build from Keo and it is served at https://<name>.heykeo.com.
 *
 * - Each site has its own address (subdomain), never a path on Keo Cloud's own address: a page there
 *   could read Keo Cloud's sign-ins. Sites are static (pages, styles, scripts, pictures); a build with
 *   a backend is not published here.
 * - Files live in a private Supabase Storage bucket ("sites"), under <name>/<version>/: the whole site in
 *   one bundle (_site.pack) and where each file sits in it (_site.json). Two uploads per publish, however
 *   many files (Cloudflare allows a Worker only so many outside requests per visit). A new publish
 *   writes a new version, then the old one is removed, so visitors never see half a site.
 * - Limits: a few sites per plan, 15 MB and 300 files per site. Every page carries a small
 *   "Made with Keo · Report" badge, and the owner can take a site down (taken_down in the table).
 */
import { fail, json, type Env, type Supabase } from './gateway';
import { handleSiteForm, siteMessages } from './siteForms';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export const SITE_LIMITS: Record<string, number> = { free: 1, pro: 3, creator: 10, max: 10 };
export const MAX_SITE_BYTES = 15 * 1024 * 1024;
export const MAX_SITE_FILES = 300;
/** Names that are Keo's own (or could pass for it). */
export const RESERVED = new Set(
  'www cloud api admin app apps mail email smtp support alerts status docs doc blog help sites site keo heykeo dashboard auth login signin signup account accounts billing pay payments cdn static assets dev staging test beta download downloads upgrade terms privacy legal security report abuse messages forms'.split(' '),
);
const NAME = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
const PATH = /^(?!.*\.\.)(?:[A-Za-z0-9_-][A-Za-z0-9_.-]{0,80}\/){0,6}[A-Za-z0-9_-][A-Za-z0-9_.-]{0,80}\.(html?|css|js|mjs|json|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|mp3|wav|ogg|mp4|webm|glb|gltf|txt|xml|webmanifest|wasm)$/i;
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', ico: 'image/x-icon',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', txt: 'text/plain; charset=utf-8', xml: 'application/xml', webmanifest: 'application/manifest+json', wasm: 'application/wasm',
};
const typeOf = (p: string) => TYPES[p.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream';

interface SiteRow {
  slug: string;
  user_id: string;
  title: string;
  version: number;
  files: string[];
  bytes: number;
  taken_down: boolean;
  updated_at?: string;
}

/** The site name for a request's host ("bean-and-bloom.heykeo.com" → "bean-and-bloom"), or null. */
export function siteOf(host: string, domain: string | undefined): string | null {
  if (!domain) return null;
  const h = host.toLowerCase().replace(/:\d+$/, '');
  if (!h.endsWith(`.${domain}`)) return null;
  const name = h.slice(0, -(domain.length + 1));
  return NAME.test(name) && !RESERVED.has(name) ? name : null;
}

/** A name for a site from its title ("Bean & Bloom" → "bean-and-bloom"). */
export function nameFor(title: string): string {
  const n = title.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return n.length >= 3 ? n : `site-${n || 'keo'}`;
}

const storage = (env: Env, key: string) => `${env.SUPABASE_URL}/storage/v1/object/sites/${key.split('/').map(encodeURIComponent).join('/')}`;
const auth = (env: Env) => ({ apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` });
const PACK = '_site.pack';
const INDEX = '_site.json';
/** Where each file sits in a site's bundle: [start, length]. */
type PackIndex = Record<string, [number, number]>;

/** One bundle of all the files, and where each one sits in it. */
export function packFiles(files: Array<{ path: string; bytes: Uint8Array }>): { pack: Uint8Array; index: PackIndex } {
  const pack = new Uint8Array(files.reduce((n, f) => n + f.bytes.length, 0));
  const index: PackIndex = {};
  let at = 0;
  for (const f of files) {
    pack.set(f.bytes, at);
    index[f.path] = [at, f.bytes.length];
    at += f.bytes.length;
  }
  return { pack, index };
}

/** Bundles' indexes already read (a version never changes, so they stay right). */
const indexes = new Map<string, PackIndex>();

/** One file of a published site: from its bundle, or (a site published before bundles) its own object. */
async function readFile(env: Env, fetch: Fetch, slug: string, version: number, p: string): Promise<Uint8Array | null> {
  const key = `${slug}/${version}`;
  let index = indexes.get(key);
  if (!index) {
    const r = await fetch(storage(env, `${key}/${INDEX}`), { headers: auth(env) });
    if (r.ok) {
      index = (await r.json()) as PackIndex;
      if (indexes.size > 500) indexes.clear();
      indexes.set(key, index);
    }
  }
  if (!index) {
    const r = await fetch(storage(env, `${key}/${p}`), { headers: auth(env) });
    return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
  }
  const spot = index[p];
  if (!spot) return null;
  const [start, length] = spot;
  if (!length) return new Uint8Array(0);
  const r = await fetch(storage(env, `${key}/${PACK}`), { headers: { ...auth(env), range: `bytes=${start}-${start + length - 1}` } });
  if (!r.ok) return null;
  const bytes = new Uint8Array(await r.arrayBuffer());
  // Storage that ignores the range sends the whole bundle: take the file's part of it.
  return r.status === 206 ? bytes : bytes.slice(start, start + length);
}

/** The small badge every published page carries: who made it, and how to report it. */
export function withBadge(html: string, slug: string, support: string): string {
  const badge = `<a href="mailto:${support}?subject=${encodeURIComponent(`Report site ${slug}`)}" style="position:fixed;right:10px;bottom:10px;z-index:2147483647;font:12px/1 system-ui,sans-serif;background:#0b0b0d;color:#f4f4f2;padding:7px 10px;border-radius:999px;text-decoration:none;opacity:.85" rel="nofollow">Made with Keo · Report</a>`;
  return /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${badge}</body>`) : `${html}${badge}`;
}

const page = (status: number, title: string, words: string) =>
  new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px/1.5 system-ui,sans-serif;background:#0b0b0d;color:#f4f4f2;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center"><div><h1 style="font-weight:600">${title}</h1><p style="color:#9a9ca4">${words}</p><p><a style="color:#e8b04b" href="https://heykeo.com">Made with Keo</a></p></div>`, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });

/** Serves a published site (GET on <name>.<SITES_DOMAIN>); null when the host is not a site. */
export async function serveSite(req: Request, env: Env, db: Supabase, fetch: Fetch): Promise<Response | null> {
  const url = new URL(req.url);
  const slug = siteOf(url.hostname, env.SITES_DOMAIN);
  if (!slug) {
    // Another address of the domain the *.<domain> route brought here (www, mail…): it goes on to where
    // it normally goes, untouched. Keo Cloud's own address and workers.dev are answered by Keo Cloud.
    const host = url.hostname.toLowerCase();
    const domain = env.SITES_DOMAIN?.toLowerCase();
    if (domain && host.endsWith(`.${domain}`) && host !== `cloud.${domain}`) return passOn(req);
    return null;
  }
  // The site's forms: Keo Cloud keeps each message and emails it to the site's owner.
  if (url.pathname === '/_keo/form') return handleSiteForm(req, env, db, fetch, slug);
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  const rows = await db.rest<SiteRow[]>(`published_sites?slug=eq.${slug}&select=slug,version,files,taken_down`).catch(() => [] as SiteRow[]);
  const site = rows[0];
  if (!site) return page(404, 'No site here', 'Nothing has been published at this address.');
  if (site.taken_down) return page(451, 'This site was taken down', 'It broke the rules for sites made with Keo.');
  let p = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  if (p === '' || p.endsWith('/')) p += 'index.html';
  if (!site.files.includes(p) && site.files.includes(`${p}/index.html`)) p = `${p}/index.html`;
  if (!site.files.includes(p) && site.files.includes(`${p}.html`)) p = `${p}.html`;
  if (!site.files.includes(p)) {
    if (site.files.includes('404.html')) p = '404.html';
    else return page(404, 'Page not found', 'This page is not part of the site.');
  }
  const bytes = await readFile(env, fetch, slug, site.version, p).catch(() => null);
  if (!bytes) return page(502, 'The site could not load', 'Try again in a moment.');
  const headers: Record<string, string> = {
    'content-type': typeOf(p),
    'cache-control': 'public, max-age=120',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
  };
  const status = p === '404.html' && !url.pathname.endsWith('404.html') ? 404 : 200;
  if (/\.html?$/i.test(p)) return new Response(req.method === 'HEAD' ? null : withBadge(new TextDecoder().decode(bytes), slug, env.KEO_SUPPORT_EMAIL ?? 'support@heykeo.com'), { status, headers });
  return new Response(req.method === 'HEAD' ? null : (bytes as Uint8Array<ArrayBuffer>), { status, headers });
}

/** /v1/sites: publish, list and remove the signed-in user's sites. Null for other paths. */
export async function handleSites(
  req: Request,
  route: string,
  env: Env,
  deps: { fetch: Fetch; db: Supabase; account: () => Promise<{ user: { id: string }; plan: { id: string } } | Response> },
): Promise<Response | null> {
  if (route !== '/v1/sites' && !route.startsWith('/v1/sites/')) return null;
  if (!env.SITES_DOMAIN) return fail(503, 'Publishing sites is not switched on yet.', 'sites_off', 'api_error');
  const a = await deps.account();
  if (a instanceof Response) return a;
  const db = deps.db;
  const address = (slug: string) => `https://${slug}.${env.SITES_DOMAIN}`;

  if (req.method === 'GET' && route === '/v1/sites') {
    const rows = await db.rest<SiteRow[]>(`published_sites?user_id=eq.${encodeURIComponent(a.user.id)}&select=slug,title,files,bytes,taken_down,updated_at&order=updated_at.desc`);
    return json(200, { sites: rows.map((r) => ({ name: r.slug, title: r.title, url: address(r.slug), files: r.files.length, bytes: r.bytes, takenDown: r.taken_down, updatedAt: r.updated_at ?? null })), limit: SITE_LIMITS[a.plan.id] ?? 1 });
  }

  // GET /v1/sites/messages?name=<site>&limit=50: the messages visitors sent with the site's forms.
  if (req.method === 'GET' && route === '/v1/sites/messages') {
    const q = new URL(req.url).searchParams;
    const slug = (q.get('name') ?? '').toLowerCase();
    const mine = await db.rest<Array<{ slug: string; title: string }>>(`published_sites?user_id=eq.${encodeURIComponent(a.user.id)}&select=slug,title`);
    const pick = slug ? mine.filter((x) => x.slug === slug) : mine;
    if (slug && !pick.length) return fail(404, 'You have no site with that name.', 'not_found', 'invalid_request_error');
    const limit = Number(q.get('limit') ?? 50) || 50;
    const sites = [];
    for (const x of pick.slice(0, 10)) sites.push({ name: x.slug, title: x.title, url: address(x.slug), messages: (await siteMessages(db, x.slug, limit)).map((m) => ({ id: m.id, form: m.form, fields: m.fields, at: m.created_at })) });
    return json(200, { sites });
  }

  const del = /^\/v1\/sites\/([a-z0-9-]{3,40})$/.exec(route);
  if (req.method === 'DELETE' && del) {
    const rows = await db.rest<SiteRow[]>(`published_sites?slug=eq.${del[1]}&select=slug,user_id,version,files`);
    if (!rows[0] || rows[0].user_id !== a.user.id) return fail(404, 'You have no site with that name.', 'not_found', 'invalid_request_error');
    await removeVersion(env, deps.fetch, rows[0].slug, rows[0].version, rows[0].files);
    await db.rest(`published_sites?slug=eq.${rows[0].slug}`, { method: 'DELETE' });
    return json(200, { removed: rows[0].slug });
  }

  if (req.method !== 'POST' || route !== '/v1/sites') return fail(405, 'Method not allowed.', 'method', 'invalid_request_error');
  const body = (await req.json().catch(() => null)) as { name?: unknown; title?: unknown; files?: unknown } | null;
  const title = String(body?.title ?? '').trim().slice(0, 120) || 'My site';
  const slug = typeof body?.name === 'string' && body.name.trim() ? body.name.trim().toLowerCase() : nameFor(title);
  if (!NAME.test(slug)) return fail(400, 'A site name is 3–40 letters, numbers and dashes, like "bean-and-bloom".', 'bad_name', 'invalid_request_error');
  if (RESERVED.has(slug)) return fail(400, `“${slug}” is kept for Keo. Choose another name.`, 'reserved_name', 'invalid_request_error');
  const files = Array.isArray(body?.files) ? (body!.files as Array<{ path?: unknown; base64?: unknown }>) : [];
  if (!files.length) return fail(400, 'There are no files to publish.', 'no_files', 'invalid_request_error');
  if (files.length > MAX_SITE_FILES) return fail(413, `A site can have up to ${MAX_SITE_FILES} files.`, 'too_many_files', 'invalid_request_error');
  const decoded: Array<{ path: string; bytes: Uint8Array }> = [];
  let total = 0;
  for (const f of files) {
    const p = String(f.path ?? '').replace(/^\/+/, '');
    if (!PATH.test(p) || /^(api|data)\//.test(p)) return fail(400, `“${p.slice(0, 80)}” cannot be published (only pages, styles, scripts, pictures, fonts and media).`, 'bad_file', 'invalid_request_error');
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(atob(String(f.base64 ?? '')), (c) => c.charCodeAt(0));
    } catch {
      return fail(400, `“${p}” is not readable.`, 'bad_file', 'invalid_request_error');
    }
    total += bytes.length;
    if (total > MAX_SITE_BYTES) return fail(413, `A site can be up to ${MAX_SITE_BYTES / 1024 / 1024} MB.`, 'too_large', 'invalid_request_error');
    decoded.push({ path: p, bytes });
  }
  if (!decoded.some((f) => f.path === 'index.html')) return fail(400, 'A site needs an index.html (its home page).', 'no_home', 'invalid_request_error');

  const existing = (await db.rest<SiteRow[]>(`published_sites?slug=eq.${slug}&select=slug,user_id,version,files,taken_down`))[0];
  if (existing && existing.user_id !== a.user.id) return fail(409, `The name “${slug}” is taken. Choose another.`, 'name_taken', 'invalid_request_error');
  if (existing?.taken_down) return fail(403, 'This site was taken down and cannot be published again.', 'taken_down', 'permission_error');
  if (!existing) {
    const mine = await db.rest<Array<{ slug: string }>>(`published_sites?user_id=eq.${encodeURIComponent(a.user.id)}&select=slug`);
    const limit = SITE_LIMITS[a.plan.id] ?? 1;
    if (mine.length >= limit) return fail(402, `Your plan can publish ${limit} site${limit === 1 ? '' : 's'}. Remove one, or upgrade for more.`, 'site_limit', 'invalid_request_error');
  }
  const version = (existing?.version ?? 0) + 1;
  const { pack, index } = packFiles(decoded);
  const uploads: Array<[string, BodyInit, string]> = [
    [PACK, pack.buffer as ArrayBuffer, 'application/octet-stream'],
    [INDEX, JSON.stringify(index), 'application/json'],
  ];
  for (const [name, body, type] of uploads) {
    const r = await deps.fetch(storage(env, `${slug}/${version}/${name}`), { method: 'POST', headers: { ...auth(env), 'content-type': type, 'x-upsert': 'true' }, body }).catch(() => null);
    if (!r?.ok) {
      await removeVersion(env, deps.fetch, slug, version, []);
      return fail(502, 'The site could not be saved. Nothing was changed; try again.', 'storage_failed', 'api_error');
    }
  }
  const row = { slug, user_id: a.user.id, title, version, files: decoded.map((f) => f.path), bytes: total, taken_down: false, updated_at: new Date().toISOString() };
  await db.rest('published_sites?on_conflict=slug', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(row) });
  if (existing) await removeVersion(env, deps.fetch, slug, existing.version, existing.files);
  return json(200, { name: slug, url: address(slug), files: decoded.length, bytes: total, updated: !!existing });
}

/** Takes down every site of an account (it is being deleted). False when some files could not be removed. */
export async function removeSites(env: Env, fetch: Fetch, db: Supabase, userId: string): Promise<boolean> {
  const rows = await db.rest<SiteRow[]>(`published_sites?user_id=eq.${encodeURIComponent(userId)}&select=slug,user_id,version,files`).catch(() => null);
  if (!rows) return false;
  for (const r of rows) {
    if (!(await removeVersion(env, fetch, r.slug, r.version, r.files))) return false;
    await db.rest(`published_sites?slug=eq.${encodeURIComponent(r.slug)}&user_id=eq.${encodeURIComponent(userId)}`, { method: 'DELETE' });
  }
  return true;
}

/** Deletes a version's files; false when the storage refused. */
async function removeVersion(env: Env, fetch: Fetch, slug: string, version: number, oldFiles: string[]): Promise<boolean> {
  let ok = true;
  // The bundle, and any files of a site published before bundles.
  const files = [PACK, INDEX, ...oldFiles];
  for (let i = 0; i < files.length; i += 100) {
    const r = await fetch(`${env.SUPABASE_URL}/storage/v1/object/sites`, {
      method: 'DELETE',
      headers: { ...auth(env), 'content-type': 'application/json' },
      body: JSON.stringify({ prefixes: files.slice(i, i + 100).map((f) => `${slug}/${version}/${f}`) }),
    }).catch(() => null);
    if (!r?.ok) ok = false;
  }
  return ok;
}

/** The request as it came, to its usual place (the Worker's own fetch; replaceable in tests). */
export let passOn = (req: Request): Promise<Response> => fetch(req);
export function setPassOn(f: (req: Request) => Promise<Response>): void {
  passOn = f;
}
