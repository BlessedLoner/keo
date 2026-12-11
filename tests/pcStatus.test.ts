import { describe, expect, it } from 'vitest';
import { readPcStatus, topAppsFromTasklist, wifiFromNetsh } from '../src/main/system/pcStatus';

describe('How the PC is doing', () => {
  it('adds up each program’s processes and lists the biggest memory users first', () => {
    const csv = [
      '"System Idle Process","0","Services","0","8 K"',
      '"chrome.exe","100","Console","1","400,000 K"',
      '"chrome.exe","101","Console","1","300,000 K"',
      '"Code.exe","200","Console","1","512,000 K"',
      '"Memory Compression","3","Services","0","900,000 K"',
      '"notepad.exe","300","Console","1","20,480 K"',
    ].join('\r\n');
    expect(topAppsFromTasklist(csv, 3)).toEqual([
      { name: 'chrome', memoryMb: 684, processes: 2 },
      { name: 'Code', memoryMb: 500, processes: 1 },
      { name: 'notepad', memoryMb: 20, processes: 1 },
    ]);
  });

  it('reads the Wi-Fi network and signal, and says when there is no Wi-Fi', () => {
    const text = `
    Name                   : Wi-Fi 3
    State                  : connected
    SSID                   : Airtel 5G CPE_15C671
    BSSID                  : aa:bb:cc:dd:ee:ff
    Signal                 : 86%
`;
    expect(wifiFromNetsh(text)).toEqual({ connected: true, network: 'Airtel 5G CPE_15C671', signalPercent: 86 });
    expect(wifiFromNetsh('There is no wireless interface on the system.')).toBeNull();
  });

  it('reads this PC for real (read-only) and checks the internet with the given fetcher', async () => {
    const fake = (async () => new Response('Microsoft Connect Test')) as unknown as typeof fetch;
    const s = await readPcStatus(fake);
    expect(s.memory.totalGb).toBeGreaterThan(0);
    expect(s.memory.usedPercent).toBeGreaterThan(0);
    expect(s.internet.working).toBe(true);
    if (process.platform === 'win32') {
      expect(s.topApps.length).toBeGreaterThan(0);
      expect(s.disks.find((d) => d.drive === 'C:')?.totalGb).toBeGreaterThan(0);
    }
  }, 30_000);
});
