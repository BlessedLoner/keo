import { describe, expect, it } from 'vitest';

describe('Finding apps by a misheard or desktop name', () => {
  it('a near name or a sound-alike finds the app; short words must match closely', async () => {
    const { nearName } = await import('../src/main/desktop/appDiscovery');
    expect(nearName('microsoft adge', 'microsoft edge')).toBeGreaterThan(0);
    expect(nearName('spotfy', 'spotify')).toBeGreaterThan(0);
    expect(nearName('whatsap', 'whatsapp')).toBeGreaterThan(0);
    expect(nearName('word', 'wordpad')).toBe(0);
    expect(nearName('gta', 'git')).toBe(0);
  });

  it('shortcuts on the desktop are in the list and open by name; the store opens by "store"', async () => {
    const { AppDiscovery } = await import('../src/main/desktop/appDiscovery');
    const start = [
      { name: 'Microsoft Edge', appId: 'MSEdge' },
      { name: 'Microsoft Store', appId: 'Microsoft.WindowsStore_8wekyb3d8bbwe!App' },
      { name: 'Spotify', appId: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify' },
      { name: 'Notepad', appId: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
      { name: 'Paint', appId: 'Microsoft.Paint_8wekyb3d8bbwe!App' },
    ];
    const d = new AppDiscovery(async () => start, Date.now, 1000, [], null, () => [{ name: 'Grand Theft Auto V', appId: 'C:\\Users\\me\\Desktop\\Grand Theft Auto V.lnk' }, { name: 'Spotify', appId: 'C:\\Users\\me\\Desktop\\Spotify.lnk' }]);
    expect((await d.find('grand theft auto'))[0]!.app.appId).toMatch(/Grand Theft Auto V\.lnk$/);
    // The Start entry wins over a desktop shortcut with the same name.
    expect((await d.find('spotify'))[0]!.app.appId).toMatch(/!Spotify$/);
    expect((await d.find('store'))[0]!.app.name).toBe('Microsoft Store');
    expect((await d.find('microsoft adge'))[0]!.app.name).toBe('Microsoft Edge');
  });
});
