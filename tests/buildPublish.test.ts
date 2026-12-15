import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BuildProjects } from '../src/main/build/projects';
import { buildCapabilities, publishable } from '../src/main/capabilities/build';
import { tempDir } from './helpers';

const log = { info: () => undefined };
const ctx = { signal: new AbortController().signal } as never;
const make = () => {
  const root = tempDir('keo-builds-');
  return new BuildProjects({ root: () => root, modules: () => path.join(__dirname, '..', 'node_modules'), log });
};

describe('Putting a site online, and the user’s own pictures in it', () => {
  it('sends the site’s pages, styles, pictures and libraries — never Keo’s records, history or data', async () => {
    const p = make();
    const m = p.create({ title: 'Bean & Bloom', kind: 'website', brief: 'A café', libraries: ['gsap'] });
    p.write(m.id, [
      { path: 'index.html', content: '<h1>Bean</h1>' },
      { path: 'css/site.css', content: 'h1{}' },
    ]);
    p.writeBinary(m.id, 'assets/hero.png', Buffer.from([137, 80, 78, 71]));
    let sent: { title: string; files: Array<{ path: string; base64: string }> } | null = null;
    const caps = buildCapabilities({
      projects: p,
      host: null,
      publish: async (site) => {
        sent = site;
        return { name: 'bean-and-bloom', url: 'https://bean-and-bloom.heykeo.com', files: site.files.length, bytes: 1, updated: false };
      },
    });
    const pub = caps.find((c) => c.id === 'build.publish')!;
    expect(pub.approval).toBe('always');
    const r = (await pub.execute(pub.input.parse({ build: m.id }) as never, ctx)) as { url: string };
    expect(r.url).toBe('https://bean-and-bloom.heykeo.com');
    const paths = sent!.files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(['index.html', 'css/site.css', 'assets/hero.png']));
    expect(paths.some((x) => x.startsWith('lib/gsap/'))).toBe(true);
    expect(paths).not.toContain('keo-build.json');
    expect(paths.some((x) => x.startsWith('.keo-history'))).toBe(false);
    expect(Buffer.from(sent!.files.find((f) => f.path === 'assets/hero.png')!.base64, 'base64')).toEqual(Buffer.from([137, 80, 78, 71]));
    expect(publishable(['index.html', 'api/index.js', 'data/preview.sqlite', 'wrangler.toml', 'PUT-IT-ONLINE.md', 'js/app.js'])).toEqual(['index.html', 'js/app.js']);
  });

  it('a build with a backend is not published (Keo Cloud hosts static sites)', async () => {
    const p = make();
    const m = p.create({ title: 'Shop', kind: 'app' });
    p.write(m.id, [{ path: 'index.html', content: 'x' }, { path: 'api/index.js', content: 'export default {}' }]);
    let called = false;
    const pub = buildCapabilities({ projects: p, host: null, publish: async () => ((called = true), { name: 'x', url: 'x', files: 0, bytes: 0, updated: false }) }).find((c) => c.id === 'build.publish')!;
    await expect(pub.execute(pub.input.parse({ build: m.id }) as never, ctx)).rejects.toMatchObject({ code: 'has_backend' });
    expect(called).toBe(false);
  });

  it('copies the user’s logo and photos from their folders into the build, and nothing from elsewhere', async () => {
    const p = make();
    const m = p.create({ title: 'Salon', kind: 'website' });
    const mine = tempDir('keo-pics-');
    fs.writeFileSync(path.join(mine, 'My Logo.PNG'), Buffer.from([1, 2, 3]));
    fs.writeFileSync(path.join(mine, 'mark.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.writeFileSync(path.join(mine, 'notes.txt'), 'x');
    const add = buildCapabilities({ projects: p, host: null, allowedFile: (f) => f.startsWith(mine) }).find((c) => c.id === 'build.add_files')!;
    const r = (await add.execute(
      add.input.parse({ build: m.id, files: [{ from: path.join(mine, 'My Logo.PNG') }, { from: path.join(mine, 'mark.svg'), to: 'assets/brand/mark.svg' }, { from: path.join(mine, 'notes.txt') }, { from: 'C:\\Windows\\win.ini' }] }) as never,
      ctx,
    )) as { added: Array<{ path: string }>; skipped: string[] };
    expect(r.added.map((a) => a.path)).toEqual(['assets/my-logo.png', 'assets/brand/mark.svg']);
    expect(r.skipped).toHaveLength(2);
    expect(fs.readFileSync(path.join(p.dir(m.id), 'assets', 'my-logo.png'))).toEqual(Buffer.from([1, 2, 3]));
    expect(fs.existsSync(path.join(mine, 'My Logo.PNG'))).toBe(true);
  });
});
