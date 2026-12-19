import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { previewForm } from '../src/main/build/previewForm';
import { chooseGroups, groupScores } from '../src/main/agent/toolGroups';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'keo-forms-'));
const post = (body: string | Record<string, string>, accept = '') =>
  new Request('keobuild://bd_test/_keo/form', {
    method: 'POST',
    headers: { 'content-type': typeof body === 'string' ? 'application/x-www-form-urlencoded' : 'application/json', ...(accept ? { accept } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const kept = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'data', 'form-messages.json'), 'utf8')) as Array<{ form: string; fields: Record<string, string> }>;

describe('Forms in the builder’s preview (/_keo/form, as on a published site)', () => {
  it('keeps a message sent with fetch and answers { ok: true }', async () => {
    const dir = tmp();
    const r = await previewForm(post({ _form: 'Booking request', name: 'Ada', email: 'ada@example.test', message: 'A cake for Saturday' }, 'application/json'), dir);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true });
    expect(kept(dir)[0]).toMatchObject({ form: 'Booking request', fields: { name: 'Ada', email: 'ada@example.test', message: 'A cake for Saturday' } });
  });

  it('a plain form gets a thank-you page, or the site’s own page; never another address', async () => {
    const dir = tmp();
    const page = await previewForm(post('name=Ada&message=Hello'), dir);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Thank you!');
    const own = await previewForm(post('name=Ben&message=Hi&_next=%2Fthanks.html'), dir);
    expect(own.status).toBe(303);
    expect(own.headers.get('location')).toBe('/thanks.html');
    const away = await previewForm(post('name=Cy&message=Hi&_next=%2F%2Fevil.test'), dir);
    expect(away.status).toBe(200);
    expect(kept(dir)).toHaveLength(3);
  });

  it('the spam trap and empty forms keep nothing', async () => {
    const dir = tmp();
    expect((await previewForm(post({ message: 'buy now', _hp: 'x' }, 'application/json'), dir)).status).toBe(200);
    expect((await previewForm(post({ name: '  ' }, 'application/json'), dir)).status).toBe(400);
    expect(fs.existsSync(path.join(dir, 'data', 'form-messages.json'))).toBe(false);
  });
});

describe('Asking about a site’s messages loads the builder tools', () => {
  it('“any messages from my site?” brings the tool that reads them', () => {
    for (const text of ['Any messages from my site?', 'Did anyone send bookings through my website?', 'check sweet-crumbs.heykeo.com for new forms']) {
      expect(chooseGroups({ texts: [text], recent: [] } as never).has('create')).toBe(true);
    }
    expect(groupScores(['what is the weather']).get('create') ?? 0).toBe(0);
  });
});
