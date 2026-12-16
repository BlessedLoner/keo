import { describe, expect, it } from 'vitest';
import { AppDiscovery, builtInApps } from '../src/main/desktop/appDiscovery';

/** A Windows 10-style computer (every old System32 program there), the same on any test machine. */
const withSystem32 = builtInApps(() => true);

describe('finding apps when Windows answers slowly or not at all', () => {
  it('Notepad and other built-in apps are always findable, and a failed read is not remembered', async () => {
    let calls = 0;
    const d = new AppDiscovery(async () => {
      calls++;
      if (calls === 1) throw new Error('Windows took too long to list the apps.');
      return [
        { name: 'WhatsApp', appId: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App' },
        { name: 'Spotify', appId: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify' },
        { name: 'Google Chrome', appId: 'Chrome' },
        { name: 'Visual Studio Code', appId: 'Microsoft.VisualStudioCode' },
        { name: 'Notepad', appId: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
      ];
    }, Date.now, 20_000, withSystem32);
    const first = await d.find('notepad');
    expect(first[0]?.app.appId).toBe('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\notepad.exe');
    expect((await d.find('calculator'))[0]?.app.name).toBe('Calculator');
    // The next request asks Windows again; the real Notepad entry wins over the built-in one.
    const second = await d.find('notepad');
    expect(calls).toBe(2);
    expect(second[0]?.app.appId).toBe('Microsoft.WindowsNotepad_8wekyb3d8bbwe!App');
    expect(second.filter((m) => m.app.name === 'Notepad')).toHaveLength(1);
    await d.find('spotify');
    expect(calls).toBe(2); // a good list is remembered
  });

  it('on a slow, busy computer Paint still opens: the search goes on with the built-in apps instead of waiting', async () => {
    let release: (v: Array<{ name: string; appId: string }>) => void = () => undefined;
    const slow = new Promise<Array<{ name: string; appId: string }>>((r) => (release = r));
    const d = new AppDiscovery(() => slow, Date.now, 30, withSystem32);
    const t0 = Date.now();
    const m = await d.find('Microsoft Paint');
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(m[0]?.app.appId).toBe('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\mspaint.exe');
    // The full list arrives later and is used from then on.
    release(['WhatsApp', 'Spotify', 'Chrome', 'Code', 'Paint'].map((name) => ({ name, appId: name === 'Paint' ? 'Microsoft.Paint_8wekyb3d8bbwe!App' : name })));
    await new Promise((r) => setTimeout(r, 10));
    expect((await d.find('mspaint'))[0]?.app.appId).toBe('Microsoft.Paint_8wekyb3d8bbwe!App');
  });

  it('on Windows 11, where the old Paint program is gone, Paint opens as the Store app it is', async () => {
    const win11 = builtInApps((file) => !/mspaint\.exe$/i.test(file));
    expect(win11.find((a) => a.name === 'Paint')).toEqual({ name: 'Paint', appId: 'Microsoft.Paint_8wekyb3d8bbwe!App', kind: 'store' });
    // Apps whose old program is still there keep it.
    expect(win11.find((a) => a.name === 'Calculator')?.appId).toMatch(/calc\.exe$/);
    const d = new AppDiscovery(async () => [], Date.now, 30, win11);
    expect((await d.find('paint'))[0]?.app.appId).toBe('Microsoft.Paint_8wekyb3d8bbwe!App');
  });
});

describe('opening apps without waiting for Windows', () => {
  it('Notepad opens at once while Windows is still listing the apps; the list is remembered for next time', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'keo-apps-')), 'apps-list.json');
    let release: (v: Array<{ name: string; appId: string }>) => void = () => undefined;
    const slow = new Promise<Array<{ name: string; appId: string }>>((r) => (release = r));
    const d = new AppDiscovery(() => slow, Date.now, 20_000, withSystem32, file);
    const t0 = Date.now();
    expect((await d.find('notepad'))[0]?.app.name).toBe('Notepad');
    expect(Date.now() - t0).toBeLessThan(2_000);
    release([
      { name: 'WhatsApp', appId: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App' },
      { name: 'Spotify', appId: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify' },
      { name: 'Google Chrome', appId: 'Chrome' },
      { name: 'Visual Studio Code', appId: 'Microsoft.VisualStudioCode' },
      { name: 'Notepad', appId: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
    ]);
    await d.list();
    await new Promise((r) => setTimeout(r, 100));
    // Next run of Keo: the remembered list answers at once, even while Windows never answers.
    const next = new AppDiscovery(() => new Promise(() => undefined), Date.now, 20_000, withSystem32, file);
    const t1 = Date.now();
    expect((await next.find('whatsapp'))[0]?.app.appId).toBe('5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App');
    expect(Date.now() - t1).toBeLessThan(500);
  });
});
