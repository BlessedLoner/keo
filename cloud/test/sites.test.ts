import { describe, expect, it } from 'vitest';
import { clearCache, Supabase, type Env } from '../src/gateway';
import { handleSites, nameFor, serveSite, setPassOn, siteOf, withBadge } from '../src/sites';

const env: Env = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service-secret', OPENROUTER_API_KEY: 'or', SITES_DOMAIN: 'heykeo.com' };
const b64 = (s: string) => btoa(s);

/** A fake Supabase: the published_sites table and the storage bucket. */
function world() {
  const rows: Array<Record<string, unknown>> = [];
  const objects = new Map<string, Uint8Array>();
  const calls = { n: 0 };
  const fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    calls.n++;
    const url = new URL(input);
    if (url.pathname.startsWith('/storage/v1/object/sites')) {
      const key = decodeURIComponent(url.pathname.replace('/storage/v1/object/sites/', ''));
      if (init.method === 'POST') {
        objects.set(key, typeof init.body === 'string' ? new TextEncoder().encode(init.body) : new Uint8Array(init.body as ArrayBuffer));
        return new Response('{}', { status: 200 });
      }
      if (init.method === 'DELETE') {
        for (const p of (JSON.parse(String(init.body)) as { prefixes: string[] }).prefixes) objects.delete(p);
        return new Response('[]', { status: 200 });
      }
      const o = objects.get(key);
      if (!o) return new Response('nope', { status: 404 });
      // Like Supabase Storage: a range asks for part of the object.
      const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init.headers).get('range') ?? '');
      return range ? new Response(o.slice(Number(range[1]), Number(range[2]) + 1) as Uint8Array<ArrayBuffer>, { status: 206 }) : new Response(o as Uint8Array<ArrayBuffer>, { status: 200 });
    }
    if (url.pathname === '/rest/v1/published_sites') {
      const eq = (k: string) => url.searchParams.get(k)?.replace(/^eq\./, '');
      const match = (r: Record<string, unknown>) => (!eq('slug') || r.slug === eq('slug')) && (!eq('user_id') || r.user_id === eq('user_id'));
      if (init.method === 'POST') {
        const b = JSON.parse(String(init.body)) as Record<string, unknown>;
        const i = rows.findIndex((r) => r.slug === b.slug);
        if (i >= 0) rows[i] = { ...rows[i], ...b };
        else rows.push(b);
        return new Response(null, { status: 201 });
      }
      if (init.method === 'DELETE') {
        for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i]!)) rows.splice(i, 1);
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify(rows.filter(match)), { status: 200 });
    }
    return new Response('[]', { status: 404 });
  };
  const db = new Supabase(env, fetch);
  const as = (user: string, plan = 'free') => async () => ({ user: { id: user }, plan: { id: plan } });
  const publish = (user: string, body: unknown, plan = 'free') =>
    handleSites(new Request('https://cloud.heykeo.com/v1/sites', { method: 'POST', body: JSON.stringify(body) }), '/v1/sites', env, { fetch, db, account: as(user, plan) });
  const visit = (url: string) => serveSite(new Request(url), env, db, fetch);
  return { rows, objects, publish, visit, fetch, db, as, calls };
}

const site = (home = '<html><body><h1>Bean &amp; Bloom</h1></body></html>') => ({
  title: 'Bean & Bloom',
  files: [
    { path: 'index.html', base64: b64(home) },
    { path: 'css/site.css', base64: b64('h1{color:#6b3}') },
  ],
});

describe('Published sites (<name>.heykeo.com)', () => {
  it('publishes a build and serves it on its own address, with the Keo badge on pages', async () => {
    clearCache();
    const w = world();
    const r = await w.publish('ana', site());
    expect(r!.status).toBe(200);
    expect(await r!.json()).toMatchObject({ name: 'bean-and-bloom', url: 'https://bean-and-bloom.heykeo.com', files: 2 });
    const home = await w.visit('https://bean-and-bloom.heykeo.com/');
    expect(home!.status).toBe(200);
    expect(home!.headers.get('content-type')).toMatch(/text\/html/);
    const html = await home!.text();
    expect(html).toContain('Bean &amp; Bloom');
    expect(html).toMatch(/Made with Keo · Report<\/a><\/body>/);
    const css = await w.visit('https://bean-and-bloom.heykeo.com/css/site.css');
    expect(css!.headers.get('content-type')).toMatch(/text\/css/);
    expect(await css!.text()).toBe('h1{color:#6b3}');
    expect((await w.visit('https://bean-and-bloom.heykeo.com/nothing.html'))!.status).toBe(404);
  });

  it('publishes a site of many files with two uploads, and serves each file whole (pictures too)', async () => {
    clearCache();
    const w = world();
    const png = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) % 256);
    const files = [
      { path: 'index.html', base64: b64('<html><body>Home</body></html>') },
      { path: 'img/photo.png', base64: btoa(String.fromCharCode(...png)) },
      { path: 'empty.txt', base64: '' },
      ...Array.from({ length: 120 }, (_, i) => ({ path: `fonts/f${i}.woff2`, base64: b64(`font ${i}`) })),
    ];
    w.calls.n = 0;
    const r = await w.publish('ana', { title: 'Big site', files });
    expect(r!.status).toBe(200);
    // Far below Cloudflare's 50 outside requests per visit, however many files.
    expect(w.calls.n).toBeLessThan(10);
    expect([...w.objects.keys()].sort()).toEqual(['big-site/1/_site.json', 'big-site/1/_site.pack']);
    expect(new Uint8Array(await (await w.visit('https://big-site.heykeo.com/img/photo.png'))!.arrayBuffer())).toEqual(png);
    expect(await (await w.visit('https://big-site.heykeo.com/fonts/f119.woff2'))!.text()).toBe('font 119');
    expect(await (await w.visit('https://big-site.heykeo.com/empty.txt'))!.text()).toBe('');
    expect(await (await w.visit('https://big-site.heykeo.com/'))!.text()).toContain('Home');
  });

  it('still serves a site published before bundles (a file per object)', async () => {
    clearCache();
    const w = world();
    w.rows.push({ slug: 'old-site', user_id: 'ana', title: 'Old', version: 1, files: ['index.html'], taken_down: false });
    w.objects.set('old-site/1/index.html', new TextEncoder().encode('<body>Old home</body>'));
    expect(await (await w.visit('https://old-site.heykeo.com/'))!.text()).toContain('Old home');
  });

  it('never serves a site on Keo Cloud’s own addresses, and keeps Keo’s names', async () => {
    expect(siteOf('cloud.heykeo.com', 'heykeo.com')).toBeNull();
    expect(siteOf('www.heykeo.com', 'heykeo.com')).toBeNull();
    expect(siteOf('heykeo.com', 'heykeo.com')).toBeNull();
    expect(siteOf('evil.example.com', 'heykeo.com')).toBeNull();
    expect(siteOf('my-shop.heykeo.com', 'heykeo.com')).toBe('my-shop');
    const w = world();
    expect((await w.publish('ana', { ...site(), name: 'admin' }))!.status).toBe(400);
  });

  it('a republish replaces the site whole; someone else cannot take the name', async () => {
    const w = world();
    await w.publish('ana', site());
    await w.publish('ana', site('<html><body>New menu</body></html>'));
    expect(await (await w.visit('https://bean-and-bloom.heykeo.com/'))!.text()).toContain('New menu');
    expect([...w.objects.keys()].every((k) => k.startsWith('bean-and-bloom/2/'))).toBe(true);
    const thief = await w.publish('ben', site());
    expect(thief!.status).toBe(409);
  });

  it('refuses a backend, a site with no home page, and more sites than the plan allows', async () => {
    const w = world();
    expect((await w.publish('ana', { title: 'Shop', files: [{ path: 'index.html', base64: b64('x') }, { path: 'api/index.js', base64: b64('x') }] }))!.status).toBe(400);
    expect((await w.publish('ana', { title: 'Shop', files: [{ path: 'about.html', base64: b64('x') }] }))!.status).toBe(400);
    expect((await w.publish('ana', { title: 'First', files: [{ path: 'index.html', base64: b64('x') }] }))!.status).toBe(200);
    const second = await w.publish('ana', { title: 'Second', files: [{ path: 'index.html', base64: b64('x') }] });
    expect(second!.status).toBe(402);
    expect((await w.publish('ana', { title: 'Second', files: [{ path: 'index.html', base64: b64('x') }] }, 'pro'))!.status).toBe(200);
  });

  it('a taken-down site shows a notice instead of its pages', async () => {
    const w = world();
    await w.publish('ana', site());
    w.rows[0]!.taken_down = true;
    const r = await w.visit('https://bean-and-bloom.heykeo.com/');
    expect(r!.status).toBe(451);
    expect(await r!.text()).not.toContain('Bean &amp; Bloom</h1>');
  });

  it('makes a name from the title, and puts the badge before the last </body>', () => {
    expect(nameFor('Bean & Bloom Café')).toBe('bean-and-bloom-caf');
    expect(nameFor('A')).toBe('site-a');
    expect(withBadge('<body>x</body>', 's', 'help@x.test')).toMatch(/x<a [^>]+>Made with Keo · Report<\/a><\/body>$/);
  });

  it('lets other addresses of the domain (www…) go on untouched, and answers Keo Cloud’s own address itself', async () => {
    const w = world();
    const passed: string[] = [];
    setPassOn(async (req) => (passed.push(new URL(req.url).hostname), new Response('the website')));
    const www = await w.visit('https://www.heykeo.com/');
    expect(await www!.text()).toBe('the website');
    expect(passed).toEqual(['www.heykeo.com']);
    expect(await w.visit('https://cloud.heykeo.com/health')).toBeNull();
    expect(await w.visit('https://keo-cloud.someone.workers.dev/health')).toBeNull();
  });
});
