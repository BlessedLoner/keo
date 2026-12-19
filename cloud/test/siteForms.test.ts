import { describe, expect, it } from 'vitest';
import { clearCache, Supabase, type Env } from '../src/gateway';
import { handleSites, serveSite } from '../src/sites';
import { cleanFields, FORM_LIMITS } from '../src/siteForms';

const env: Env = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service-secret', OPENROUTER_API_KEY: 'or', SITES_DOMAIN: 'heykeo.com', RESEND_API_KEY: 'resend-test' };

/** A pretend Supabase (a published site, its messages, the owner's account) and a pretend Resend. */
function world(opts: { takenDown?: boolean } = {}) {
  const sites = [{ slug: 'sweet-crumbs', user_id: 'ana', title: 'Sweet Crumbs', version: 1, files: ['index.html'], taken_down: !!opts.takenDown }];
  const messages: Array<Record<string, unknown>> = [];
  const emails: Array<Record<string, unknown>> = [];
  let next = 1;
  const fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const eq = (k: string) => url.searchParams.get(k)?.replace(/^eq\./, '');
    if (url.hostname === 'api.resend.com') {
      emails.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response('{"id":"e1"}', { status: 200 });
    }
    if (url.pathname === '/auth/v1/admin/users/ana') return new Response(JSON.stringify({ id: 'ana', email: 'ana@example.test' }), { status: 200 });
    if (url.pathname === '/rest/v1/published_sites') return new Response(JSON.stringify(sites.filter((s) => (!eq('slug') || s.slug === eq('slug')) && (!eq('user_id') || s.user_id === eq('user_id')))), { status: 200 });
    if (url.pathname === '/rest/v1/site_messages') {
      if (init.method === 'POST') {
        const row = { id: next++, created_at: new Date().toISOString(), emailed: false, ...(JSON.parse(String(init.body)) as Record<string, unknown>) };
        messages.push(row);
        return new Response(JSON.stringify([row]), { status: 201 });
      }
      if (init.method === 'PATCH') {
        const m = messages.find((x) => String(x.id) === eq('id'));
        if (m) Object.assign(m, JSON.parse(String(init.body)));
        return new Response(null, { status: 204 });
      }
      let rows = messages.filter((m) => m.slug === eq('slug') && (!eq('visitor') || m.visitor === eq('visitor')));
      const since = url.searchParams.get('created_at')?.replace(/^gte\./, '');
      if (since) rows = rows.filter((m) => String(m.created_at) >= since);
      return new Response(JSON.stringify(rows.slice().reverse()), { status: 200 });
    }
    return new Response('[]', { status: 404 });
  };
  const db = new Supabase(env, fetch);
  const send = (body: string | Record<string, string>, headers: Record<string, string> = {}, ip = '203.0.113.5') => {
    const json = typeof body !== 'string';
    return serveSite(
      new Request('https://sweet-crumbs.heykeo.com/_keo/form', {
        method: 'POST',
        headers: { 'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded', 'cf-connecting-ip': ip, ...headers },
        body: json ? JSON.stringify(body) : body,
      }),
      env,
      db,
      fetch,
    );
  };
  return { sites, messages, emails, send, db, fetch };
}

describe('Forms on published sites (/_keo/form)', () => {
  it('keeps a message and emails it to the site’s owner, with Reply going to the visitor', async () => {
    clearCache();
    const w = world();
    const r = await w.send({ name: 'Ada', email: 'ada@example.test', message: 'Do you bake birthday cakes?', _form: 'Contact form' });
    expect(r!.status).toBe(200);
    expect(await r!.json()).toMatchObject({ ok: true });
    expect(w.messages).toHaveLength(1);
    expect(w.messages[0]).toMatchObject({ slug: 'sweet-crumbs', user_id: 'ana', fields: { name: 'Ada', email: 'ada@example.test', message: 'Do you bake birthday cakes?' }, emailed: true });
    // The visitor's address is not kept: only a one-day code for the limit.
    expect(JSON.stringify(w.messages[0])).not.toContain('203.0.113.5');
    expect(w.emails).toHaveLength(1);
    expect(w.emails[0]).toMatchObject({ to: ['ana@example.test'], reply_to: 'ada@example.test', from: 'Sweet Crumbs (via Keo) <forms@heykeo.com>' });
    expect(String(w.emails[0]!.text)).toContain('message: Do you bake birthday cakes?');
    expect(String(w.emails[0]!.subject)).toContain('Sweet Crumbs');
  });

  it('works for a plain HTML form: a thank-you page, or the page the site names', async () => {
    clearCache();
    const w = world();
    const page = await w.send('name=Ada&message=Hello%20there');
    expect(page!.status).toBe(200);
    expect(page!.headers.get('content-type')).toMatch(/text\/html/);
    expect(await page!.text()).toContain('Thank you!');
    const moved = await w.send('name=Ben&message=Hi&_next=%2Fthanks.html');
    expect(moved!.status).toBe(303);
    expect(moved!.headers.get('location')).toBe('/thanks.html');
    // Only a page of the same site: never another address.
    const away = await w.send('name=Cy&message=Hi&_next=https%3A%2F%2Fevil.test');
    expect(away!.status).toBe(200);
    expect(w.messages).toHaveLength(3);
  });

  it('holds back robots (the hidden field), floods from one visitor, empty and oversized forms', async () => {
    clearCache();
    const w = world();
    const bot = await w.send({ name: 'Bot', message: 'buy now', _hp: 'http://spam.test' });
    expect((await bot!.json()) as unknown).toMatchObject({ ok: true });
    expect(w.messages).toHaveLength(0);
    expect(w.emails).toHaveLength(0);

    for (let i = 0; i < FORM_LIMITS.perVisitor10Min; i++) expect((await w.send({ message: `Hi ${i}` }))!.status).toBe(200);
    expect((await w.send({ message: 'one more' }))!.status).toBe(429);
    // Another visitor is not held back.
    expect((await w.send({ message: 'Hello' }, {}, '198.51.100.7'))!.status).toBe(200);

    expect((await w.send({ name: '   ' }, {}, '198.51.100.8'))!.status).toBe(400);
    expect((await w.send({ message: 'x'.repeat(5001) }, {}, '198.51.100.9'))!.status).toBe(400);
  });

  it('a taken-down or unknown site takes no messages', async () => {
    clearCache();
    const w = world({ takenDown: true });
    expect((await w.send({ message: 'Hi' }))!.status).toBe(404);
    expect(w.messages).toHaveLength(0);
  });

  it('the owner reads their site’s messages; nobody else can', async () => {
    clearCache();
    const w = world();
    await w.send({ name: 'Ada', message: 'Hello' });
    const read = (user: string, q = '?name=sweet-crumbs') =>
      handleSites(new Request(`https://cloud.heykeo.com/v1/sites/messages${q}`), '/v1/sites/messages', env, { fetch: w.fetch, db: w.db, account: async () => ({ user: { id: user }, plan: { id: 'free' } }) });
    const mine = await read('ana');
    expect(mine!.status).toBe(200);
    const j = (await mine!.json()) as { sites: Array<{ name: string; url: string; messages: Array<{ fields: Record<string, string> }> }> };
    expect(j.sites[0]).toMatchObject({ name: 'sweet-crumbs', url: 'https://sweet-crumbs.heykeo.com' });
    expect(j.sites[0]!.messages[0]!.fields).toEqual({ name: 'Ada', message: 'Hello' });
    expect((await read('ben'))!.status).toBe(404);
  });

  it('cleans fields: text only, Keo’s own fields apart', () => {
    const c = cleanFields({ name: ' Ada ', age: 30, _hp: '', _next: '//evil.test', _form: 'Booking', nested: { a: 1 } as unknown as string });
    expect(c).toEqual({ fields: { name: 'Ada', age: '30' }, trap: false, next: null, form: 'Booking' });
  });
});
