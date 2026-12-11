import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

/**
 * How the PC is doing, read straight from Windows (no screen, nothing changed): memory and what uses
 * it most, how busy the processor is, free disk space, the Wi-Fi network and whether the internet
 * answers. For "my PC is slow", "which Wi-Fi am I on", "how much space is left".
 */
export interface PcStatus {
  memory: { totalGb: number; usedGb: number; usedPercent: number };
  /** Programs using the most memory (all of a program's processes added up). */
  topApps: Array<{ name: string; memoryMb: number; processes: number }>;
  cpuPercent: number | null;
  disks: Array<{ drive: string; freeGb: number; totalGb: number }>;
  wifi: { connected: boolean; network: string | null; signalPercent: number | null } | null;
  internet: { working: boolean; ms: number | null };
  uptimeHours: number;
}

const run = (file: string, args: string[], ms = 8000): Promise<string> =>
  new Promise((ok) => execFile(file, args, { timeout: ms, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (_e, out) => ok(String(out ?? ''))));

/** `tasklist /fo csv /nh` → memory per program (KB figures like "123,456 K"). */
export function topAppsFromTasklist(csv: string, max = 8): PcStatus['topApps'] {
  const by = new Map<string, { kb: number; n: number }>();
  for (const line of csv.split(/\r?\n/)) {
    const cells = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]!);
    if (cells.length < 5) continue;
    const name = cells[0]!.replace(/\.exe$/i, '');
    const kb = Number(cells[4]!.replace(/[^\d]/g, '')) || 0;
    if (!name || /^(system idle process|system|registry|memory compression|secure system)$/i.test(name)) continue;
    const cur = by.get(name.toLowerCase()) ?? { kb: 0, n: 0 };
    by.set(name.toLowerCase(), { kb: cur.kb + kb, n: cur.n + 1 });
  }
  const pretty = new Map<string, string>();
  for (const line of csv.split(/\r?\n/)) {
    const n = /^"([^"]+?)(?:\.exe)?"/i.exec(line)?.[1];
    if (n && !pretty.has(n.toLowerCase())) pretty.set(n.toLowerCase(), n);
  }
  return [...by.entries()]
    .sort((a, b) => b[1].kb - a[1].kb)
    .slice(0, max)
    .map(([k, v]) => ({ name: pretty.get(k) ?? k, memoryMb: Math.round(v.kb / 1024), processes: v.n }));
}

/** `netsh wlan show interfaces` → the connected network (English and most languages keep "SSID"). */
export function wifiFromNetsh(text: string): PcStatus['wifi'] {
  if (!text.trim() || /there is no wireless interface|wlansvc.*not running/i.test(text)) return null;
  const ssid = /^\s*SSID\s*:\s*(.+)$/im.exec(text)?.[1]?.trim() ?? null;
  const signal = /^\s*Signal\s*:\s*(\d+)\s*%/im.exec(text)?.[1];
  const state = /^\s*State\s*:\s*(.+)$/im.exec(text)?.[1]?.trim().toLowerCase() ?? '';
  return { connected: !!ssid && (state === '' || state.startsWith('connected')), network: ssid, signalPercent: signal ? Number(signal) : null };
}

async function cpuPercent(): Promise<number | null> {
  const snap = () => os.cpus().reduce((t, c) => ({ idle: t.idle + c.times.idle, all: t.all + c.times.idle + c.times.user + c.times.sys + c.times.irq + c.times.nice }), { idle: 0, all: 0 });
  const a = snap();
  await new Promise((r) => setTimeout(r, 600));
  const b = snap();
  const all = b.all - a.all;
  return all > 0 ? Math.round(100 * (1 - (b.idle - a.idle) / all)) : null;
}

async function internet(fetcher: typeof fetch): Promise<PcStatus['internet']> {
  const t0 = Date.now();
  try {
    const r = await fetcher('http://www.msftconnecttest.com/connecttest.txt', { signal: AbortSignal.timeout(5000) });
    const ok = r.ok && /Microsoft Connect Test/i.test(await r.text());
    return { working: ok, ms: ok ? Date.now() - t0 : null };
  } catch {
    return { working: false, ms: null };
  }
}

export async function readPcStatus(fetcher: typeof fetch = fetch): Promise<PcStatus> {
  const gb = (n: number) => Math.round((n / 1024 ** 3) * 10) / 10;
  const total = os.totalmem();
  const used = total - os.freemem();
  const drives = ['C:\\', 'D:\\', 'E:\\'].filter((d) => fs.existsSync(d));
  const [tasks, net, cpu, web, disks] = await Promise.all([
    run('tasklist', ['/fo', 'csv', '/nh']),
    run('netsh', ['wlan', 'show', 'interfaces']),
    cpuPercent(),
    internet(fetcher),
    Promise.all(
      drives.map(async (d) => {
        try {
          const s = await fs.promises.statfs(d);
          return { drive: d.slice(0, 2), freeGb: gb(s.bavail * s.bsize), totalGb: gb(s.blocks * s.bsize) };
        } catch {
          return null;
        }
      }),
    ),
  ]);
  return {
    memory: { totalGb: gb(total), usedGb: gb(used), usedPercent: Math.round((used / total) * 100) },
    topApps: topAppsFromTasklist(tasks),
    cpuPercent: cpu,
    disks: disks.filter((x): x is NonNullable<typeof x> => !!x && x.totalGb > 0),
    wifi: wifiFromNetsh(net),
    internet: web,
    uptimeHours: Math.round((os.uptime() / 3600) * 10) / 10,
  };
}
