import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';

/** One entry of Windows' own list of startable apps (Start menu, incl. Microsoft Store apps). */
export interface StartApp {
  name: string;
  /** Windows app id: an AUMID for packaged/Store apps ("Pkg_hash!App"), a path-like id for desktop apps. */
  appId: string;
  /** Publisher shown by Windows for Store apps (from the package manifest), when known. */
  publisher?: string | null;
}

export interface DiscoveredApp extends StartApp {
  kind: 'store' | 'desktop';
}

export interface AppMatch {
  app: DiscoveredApp;
  exact: boolean;
}

/** App ids are passed to explorer.exe as one argument; anything outside this shape is never launched. */
const APP_ID = /^[\w.{}\\:~ !-]{1,300}$/u;
export const validAppId = (id: string) => APP_ID.test(id) && !id.includes('..') && !/["'`&|<>^%]/.test(id);

export const normApp = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[™®©]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * Discovers startable Windows apps from Windows itself (Get-StartApps: Start
 * menu shortcuts and registered/packaged apps, each with its app id) instead
 * of a hand-kept list of executable paths. Discovery only lists candidates:
 * launching is a separate, approved capability, and acting inside an app
 * still needs that app in the allowed list.
 */
export class AppDiscovery {
  private cache: { at: number; apps: DiscoveredApp[] } | null = null;

  constructor(
    private readonly source: () => Promise<StartApp[]> = listStartApps,
    private readonly now: () => number = Date.now,
    /** How long a search waits for Windows' list before going on with the built-in apps. */
    private readonly waitMs = 20_000,
    private readonly builtIns: Array<Omit<DiscoveredApp, 'publisher'>> = builtInApps(),
    /** Where the list is remembered between runs (Windows can take half a minute to give it). */
    private readonly memoryFile: string | null = null,
    /** Shortcuts on the user's desktop (apps and games that are not in the Start menu); the app passes desktopShortcuts. */
    private readonly shortcuts: () => StartApp[] = () => [],
  ) {
    if (!memoryFile) return;
    try {
      const apps = JSON.parse(fs.readFileSync(memoryFile, 'utf8')) as DiscoveredApp[];
      // Remembered from last time: used at once, and read again from Windows in the background.
      if (Array.isArray(apps) && apps.length >= 5 && apps.every((a) => typeof a?.name === 'string' && typeof a?.appId === 'string')) this.cache = { at: 0, apps };
    } catch {
      /* nothing remembered yet */
    }
  }

  /**
   * The list when Windows gives it within the wait; otherwise Windows' built-in apps for now, so
   * Paint or Notepad still open on a slow, busy computer (the full list keeps loading for next time).
   */
  private async listWithin(): Promise<DiscoveredApp[]> {
    // A list Keo already has answers at once, even an old one (a fresh one is read in the background).
    if (this.cache) return this.list();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((r) => {
      timer = setTimeout(() => r(null), this.waitMs);
      timer.unref?.();
    });
    const got = await Promise.race([this.list().catch(() => null), late]);
    clearTimeout(timer);
    return got ?? this.builtIns.map((b) => ({ ...b, publisher: 'Microsoft' }));
  }

  async list(force = false): Promise<DiscoveredApp[]> {
    if (!force && this.cache && this.now() - this.cache.at < 10 * 60_000) return this.cache.apps;
    // Older than 10 minutes: the list Keo has is used now, and Windows is asked again in the background
    // (reading it can take 20 s on a busy computer, and installed apps rarely change).
    if (!force && this.cache) {
      this.loading ??= this.read().finally(() => (this.loading = null));
      this.loading.catch(() => undefined);
      return this.cache.apps;
    }
    // One read at a time (a second request waits for the first instead of starting another).
    this.loading ??= this.read().finally(() => (this.loading = null));
    return this.loading;
  }

  private loading: Promise<DiscoveredApp[]> | null = null;

  private async read(): Promise<DiscoveredApp[]> {
    // When Windows does not answer, the built-in apps still open (and the next request asks again).
    const raw = await this.source().catch(() => [] as StartApp[]);
    const seen = new Set<string>();
    const apps: DiscoveredApp[] = [];
    for (const a of raw) {
      const name = String(a.name ?? '').trim().slice(0, 120);
      const appId = String(a.appId ?? '').trim();
      if (!name || !validAppId(appId) || seen.has(appId.toLowerCase())) continue;
      // Uninstallers, help files and web links are not apps to open.
      if (/^(uninstall|remove)\b|\buninstall(er)?\b/i.test(name) || /^https?:/i.test(appId) || /\.(chm|txt|pdf|url|html?)$/i.test(appId)) continue;
      seen.add(appId.toLowerCase());
      const publisher = typeof a.publisher === 'string' && a.publisher.trim() && !/^ms-resource:/i.test(a.publisher) ? a.publisher.trim().slice(0, 80) : null;
      apps.push({ name, appId, kind: appId.includes('!') ? 'store' : 'desktop', publisher });
    }
    // Shortcuts on the desktop: what the user sees there opens by its name too.
    let shortcuts: StartApp[] = [];
    try {
      shortcuts = this.shortcuts();
    } catch {
      /* the desktop could not be read */
    }
    const listed = new Set(apps.map((a) => normApp(a.name)));
    for (const s of shortcuts) {
      if (!s.name || listed.has(normApp(s.name)) || !validAppId(s.appId) || /^(uninstall|remove)\b|\buninstall(er)?\b/i.test(s.name)) continue;
      listed.add(normApp(s.name));
      apps.push({ name: s.name.slice(0, 120), appId: s.appId, kind: 'desktop', publisher: null });
    }
    // Windows' own built-in apps are always there, even when the Start list leaves them out.
    const names = new Set(apps.map((a) => normApp(a.name)));
    for (const b of this.builtIns) if (!names.has(normApp(b.name))) apps.push({ ...b, publisher: 'Microsoft' });
    apps.sort((x, y) => x.name.localeCompare(y.name));
    // An empty or tiny list means Windows did not answer properly: not remembered, so the next request asks again.
    if (raw.length >= 5) {
      this.cache = { at: this.now(), apps };
      if (this.memoryFile) void fs.promises.writeFile(this.memoryFile, JSON.stringify(apps)).catch(() => undefined);
    }
    return apps;
  }

  /** Apps whose name matches the request; exact names first. */
  async find(query: string, limit = 8): Promise<AppMatch[]> {
    const n0 = normApp(query);
    if (!n0) return [];
    const q = APP_ALIASES[n0] ?? n0;
    const words = q.split(' ');
    // Windows' own apps (Notepad, Paint…) open at once when Windows is slow to give its list the first
    // time (it can take half a minute); the list keeps loading for next time.
    let apps: DiscoveredApp[] | null = null;
    const own = this.cache ? undefined : this.builtIns.find((b) => normApp(b.name) === q);
    if (own) {
      let timer: NodeJS.Timeout | undefined;
      apps = await Promise.race([this.listWithin(), new Promise<null>((r) => (timer = setTimeout(() => r(null), 400)))]);
      clearTimeout(timer);
      if (!apps) return [{ app: { ...own, publisher: 'Microsoft' }, exact: true }];
    }
    apps ??= await this.listWithin();
    const scored = apps
      .map((app) => {
        const n = normApp(app.name);
        const exact = n === q;
        const score = exact ? 100 : n.startsWith(q) ? 80 : words.every((w) => n.split(' ').some((x) => x.startsWith(w))) ? 60 : n.includes(q) ? 40 : 0;
        return { app, exact, score };
      })
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score || a.app.name.length - b.app.name.length);
    if (scored.length) return scored.slice(0, limit).map(({ app, exact }) => ({ app, exact }));
    // Nothing by spelling: the name may have been misheard or mistyped ("microsoft adge", "spotfy"),
    // so the closest names that sound alike, best first.
    return apps
      .map((app) => ({ app, near: nearName(q, normApp(app.name)) }))
      .filter((m) => m.near > 0)
      .sort((a, b) => b.near - a.near || a.app.name.length - b.app.name.length)
      .slice(0, Math.min(limit, 3))
      .map(({ app }) => ({ app, exact: false }));
  }

  private details: { at: number; apps: InstalledApp[] } | null = null;

  /** All startable apps with process name, executable and icon (for the app pickers). */
  async installed(source: () => Promise<Array<{ name: string; appId: string; exe: string | null; icon: string | null }>> = listInstalledDetails): Promise<InstalledApp[]> {
    if (this.details && this.now() - this.details.at < 30 * 60_000) return this.details.apps;
    const [apps, rows] = await Promise.all([this.list(), source()]);
    const byId = new Map(rows.map((r) => [r.appId.toLowerCase(), r]));
    const out = apps.map((a): InstalledApp => {
      const r = byId.get(a.appId.toLowerCase());
      const exe = r?.exe && /\.exe$/i.test(r.exe) ? r.exe : null;
      const proc = exe ? path.basename(exe).replace(/\.exe$/i, '') : null;
      return {
        name: a.name,
        appId: a.appId,
        kind: a.kind,
        publisher: a.publisher ?? null,
        processName: proc && /^[A-Za-z0-9 ._-]{1,120}$/.test(proc) ? proc : null,
        exePath: a.kind === 'desktop' ? exe : null,
        icon: r?.icon && r.icon.length < 120_000 ? `data:image/png;base64,${r.icon}` : null,
      };
    });
    this.details = { at: this.now(), apps: out };
    return out;
  }

  async get(appId: string): Promise<DiscoveredApp | null> {
    return (await this.listWithin()).find((a) => a.appId.toLowerCase() === appId.toLowerCase()) ?? null;
  }
}

/** Windows' built-in programs (System32), by the app ids the Start menu itself uses. */
const SYSTEM32 = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}';
const BUILT_IN_APPS: Array<Omit<DiscoveredApp, 'publisher'> & { store?: string }> = [
  { name: 'Notepad', appId: `${SYSTEM32}\\notepad.exe`, kind: 'desktop', store: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
  { name: 'Calculator', appId: `${SYSTEM32}\\calc.exe`, kind: 'desktop' },
  { name: 'Paint', appId: `${SYSTEM32}\\mspaint.exe`, kind: 'desktop', store: 'Microsoft.Paint_8wekyb3d8bbwe!App' },
  { name: 'Command Prompt', appId: `${SYSTEM32}\\cmd.exe`, kind: 'desktop' },
  { name: 'Control Panel', appId: `${SYSTEM32}\\control.exe`, kind: 'desktop' },
  { name: 'Snipping Tool', appId: `${SYSTEM32}\\SnippingTool.exe`, kind: 'desktop', store: 'Microsoft.ScreenSketch_8wekyb3d8bbwe!App' },
  { name: 'Task Manager', appId: `${SYSTEM32}\\Taskmgr.exe`, kind: 'desktop' },
  { name: 'File Explorer', appId: 'Microsoft.Windows.Explorer', kind: 'desktop' },
];

/**
 * The built-in apps as they are on this computer. On Windows 11 some are Microsoft Store apps and
 * the old System32 program is gone (no mspaint.exe): those open by their Store app id instead, so
 * opening Paint never starts a program that is not there.
 */
export function builtInApps(exists: (file: string) => boolean = fs.existsSync): Array<Omit<DiscoveredApp, 'publisher'>> {
  const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  return BUILT_IN_APPS.map(({ store, ...b }) => {
    if (!store || !b.appId.startsWith(SYSTEM32)) return b;
    return exists(path.join(system32, b.appId.slice(SYSTEM32.length + 1))) ? b : { ...b, appId: store, kind: 'store' as const };
  });
}

/** Other names people (and models) use for the built-in apps. */
const APP_ALIASES: Record<string, string> = {
  mspaint: 'paint',
  'ms paint': 'paint',
  'microsoft paint': 'paint',
  'windows paint': 'paint',
  calc: 'calculator',
  'windows calculator': 'calculator',
  'microsoft notepad': 'notepad',
  'windows notepad': 'notepad',
  cmd: 'command prompt',
  explorer: 'file explorer',
  'windows explorer': 'file explorer',
  taskmgr: 'task manager',
  store: 'microsoft store',
  'the store': 'microsoft store',
  'app store': 'microsoft store',
  'windows store': 'microsoft store',
  edge: 'microsoft edge',
  'ms edge': 'microsoft edge',
  'google chrome': 'google chrome',
  settings: 'settings',
};

/** Letters apart (edit distance), stopping early past max. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]!);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/** Roughly how a word sounds: vowels and doubled letters matter little ("adge" ≈ "edge", "spotfy" ≈ "spotify"). */
const sound = (w: string) => w.replace(/ph/g, 'f').replace(/ck|q/g, 'k').replace(/[aeiouy]+/g, 'a').replace(/(.)\1+/g, '$1');

/**
 * How close a spoken or typed name is to an app's name when the spelling does not match: 0 = not close.
 * Every word said must be near a word of the name (one or two letters off, or the same sound), and
 * short words must match closely, so "word" never opens "WordPad" by accident here.
 */
export function nearName(said: string, name: string): number {
  const words = said.split(' ').filter(Boolean);
  const nameWords = name.split(' ').filter(Boolean);
  if (!words.length || !nameWords.length) return 0;
  let total = 0;
  for (const w of words) {
    let best = 0;
    for (const n of nameWords) {
      const max = w.length <= 3 ? 0 : w.length <= 6 ? 1 : 2;
      const d = distance(w, n, max);
      const close = d <= max ? 1 - d / (w.length + 1) : 0;
      const alike = w.length >= 3 && sound(w) === sound(n) ? 0.8 : 0;
      best = Math.max(best, close, alike);
    }
    if (best === 0) return 0;
    total += best;
  }
  return total / words.length;
}

/** Shortcuts (.lnk) on the user's own desktop and the shared Public desktop, by their names. */
export function desktopShortcuts(): StartApp[] {
  if (process.platform !== 'win32') return [];
  const home = os.homedir();
  const dirs = [path.join(home, 'Desktop'), path.join(process.env.PUBLIC ?? 'C:\\Users\\Public', 'Desktop')];
  try {
    for (const d of fs.readdirSync(home)) if (/^OneDrive/i.test(d)) dirs.push(path.join(home, d, 'Desktop'));
  } catch {
    /* no OneDrive folders */
  }
  const out: StartApp[] = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of names) if (/\.lnk$/i.test(f)) out.push({ name: f.replace(/\.lnk$/i, ''), appId: path.join(dir, f) });
  }
  return out.slice(0, 200);
}

/**
 * Windows' list of startable apps (Get-StartApps), with Store publishers. Reading the publishers
 * can be slow; when that read fails or runs long, the plain list (a second or two) is used.
 */
export async function listStartApps(): Promise<StartApp[]> {
  try {
    const full = await readStartApps(true, 30_000);
    if (full.length >= 5) return full;
  } catch {
    /* fall back to the plain list */
  }
  return readStartApps(false, 30_000);
}

function readStartApps(withPublishers: boolean, timeoutMs: number): Promise<StartApp[]> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return resolve([]);
    const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // Publisher for Store apps: the package manifest's display name, else the O= part of the package identity.
    const script = [
      '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
      '$pub = @{}',
      withPublishers ? "Get-AppxPackage | ForEach-Object { $d = $null; try { $m = [xml](Get-Content -LiteralPath (Join-Path $_.InstallLocation 'AppxManifest.xml') -ErrorAction Stop); $d = [string]$m.Package.Properties.PublisherDisplayName } catch {}; if ((-not $d -or $d -like 'ms-resource:*') -and $_.Publisher -match 'O=([^,]+)') { $d = $Matches[1] }; $pub[$_.PackageFamilyName] = $d }" : '',
      "Get-StartApps | ForEach-Object { $pfn = ($_.AppID -split '!')[0]; [pscustomobject]@{ Name = $_.Name; AppID = $_.AppID; Publisher = $pub[$pfn] } } | ConvertTo-Json -Compress",
    ]
      .filter(Boolean)
      .join('; ');
    const p = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill();
    }, timeoutMs);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      if (out.length < 4_000_000) out += d;
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', () => {
      clearTimeout(timer);
      // Cut off, or nothing at all: that is not “no apps installed”.
      if (timedOut || !out.trim()) {
        reject(new Error(timedOut ? 'Windows took too long to list the apps.' : 'Windows did not return the list of apps.'));
        return;
      }
      try {
        type Row = { Name?: string; AppID?: string; Publisher?: string | null };
        const j = JSON.parse(out.replace(/^\ufeff/, '') || '[]') as Row[] | Row;
        resolve((Array.isArray(j) ? j : [j]).map((x) => ({ name: x.Name ?? '', appId: x.AppID ?? '', publisher: x.Publisher ?? null })));
      } catch {
        reject(new Error('Windows did not return the list of apps.'));
      }
    });
  });
}

/** Starts an app by its Windows app id (works for Store and desktop apps alike); no shell, one validated argument. */
/** Opens a Windows Settings page (ms-settings:<page>) directly, the way the Run box would. */
export function openSettingsPage(page: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(page)) return reject(new Error('invalid settings page'));
    const explorer = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe');
    const p = spawn(explorer, [`ms-settings:${page}`], { detached: true, stdio: 'ignore', shell: false, windowsHide: false });
    p.once('error', reject);
    p.once('spawn', () => {
      p.unref();
      resolve();
    });
  });
}

export function launchByAppId(appId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!validAppId(appId)) return reject(new Error('invalid app id'));
    const explorer = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe');
    // A shortcut on the desktop opens like a double-click on it (only an existing .lnk file).
    const shortcut = /^[a-z]:\\.+\.lnk$/i.test(appId) && fs.existsSync(appId);
    const p = spawn(explorer, [shortcut ? appId : `shell:AppsFolder\\${appId}`], { detached: true, stdio: 'ignore', shell: false, windowsHide: false });
    p.once('error', reject);
    p.once('spawn', () => {
      p.unref();
      resolve();
    });
  });
}

/** One installed app with what Keo needs to allow/launch it, and its icon (data: URL). */
export interface InstalledApp {
  name: string;
  appId: string;
  kind: 'store' | 'desktop';
  publisher: string | null;
  /** Process name of its main window (e.g. "WhatsApp.Root"), when Windows tells. */
  processName: string | null;
  /** Executable path for desktop apps (launching by path); Store apps launch by app id. */
  exePath: string | null;
  icon: string | null;
}

/**
 * PowerShell that lists Start-menu and Store apps with their executable and
 * icon: Store apps from their package manifest (Application/@Executable and
 * the 44 px logo), desktop apps from their Start-menu shortcut (icon of the
 * target .exe). Read-only; nothing is started.
 */
const INSTALLED_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
function IconOf($path) {
  try {
    $ic = [System.Drawing.Icon]::ExtractAssociatedIcon($path); if (-not $ic) { return $null }
    $bmp = $ic.ToBitmap(); $ms = New-Object IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); return [Convert]::ToBase64String($ms.ToArray())
  } catch { return $null }
}
$known = @{ '{6D809377-6AF0-444B-8957-A3773F02200E}' = $env:ProgramW6432; '{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}' = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'); '{F38BF404-1D43-42F2-9305-67DE0B28FC23}' = $env:windir; '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}' = "$env:windir\System32" }
$pk = @{}; Get-AppxPackage | ForEach-Object { $pk[$_.PackageFamilyName] = $_ }
$sh = New-Object -ComObject WScript.Shell
$lnk = @{}
foreach ($dir in @("$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs")) {
  Get-ChildItem -LiteralPath $dir -Recurse -Filter *.lnk | ForEach-Object { try { $t = $sh.CreateShortcut($_.FullName).TargetPath; if ($t -and $t.ToLower().EndsWith('.exe')) { $lnk[$_.BaseName.ToLower()] = $t } } catch {} }
}
Get-StartApps | ForEach-Object {
  $name = $_.Name; $id = $_.AppID; $exe = $null; $icon = $null
  if ($id -like '*!*') {
    $parts = $id -split '!', 2; $p = $pk[$parts[0]]
    if ($p) {
      try {
        $m = [xml](Get-Content -LiteralPath (Join-Path $p.InstallLocation 'AppxManifest.xml'))
        $app = @($m.Package.Applications.Application) | Where-Object { $_.Id -eq $parts[1] } | Select-Object -First 1
        if ($app.Executable) { $exe = Join-Path $p.InstallLocation $app.Executable }
        $logo = $app.VisualElements.Square44x44Logo
        if ($logo) {
          $lp = Join-Path $p.InstallLocation $logo; $base = [IO.Path]::GetFileNameWithoutExtension($lp)
          $cand = Get-ChildItem -LiteralPath (Split-Path $lp) -Filter "$base*.png" | Where-Object { $_.Length -lt 40000 } | Sort-Object { if ($_.Name -match 'targetsize-32') { 0 } elseif ($_.Name -match 'targetsize-48') { 1 } elseif ($_.Name -match 'scale-100') { 2 } else { 3 } } | Select-Object -First 1
          if ($cand) { $icon = [Convert]::ToBase64String([IO.File]::ReadAllBytes($cand.FullName)) }
        }
      } catch {}
    }
  } else {
    $cand = $id
    foreach ($k in $known.Keys) { if ($cand.StartsWith($k)) { $cand = $known[$k] + $cand.Substring($k.Length) } }
    if ($cand -match '\.exe$' -and (Test-Path -LiteralPath $cand)) { $exe = $cand } elseif ($lnk[$name.ToLower()]) { $exe = $lnk[$name.ToLower()] }
    if ($exe) { $icon = IconOf $exe }
  }
  [pscustomobject]@{ Name = $name; AppID = $id; Exe = $exe; Icon = $icon }
} | ConvertTo-Json -Compress
`;

/** Runs INSTALLED_SCRIPT (a few seconds; cached by the caller). */
export function listInstalledDetails(): Promise<Array<{ name: string; appId: string; exe: string | null; icon: string | null }>> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return resolve([]);
    const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // Written fresh from Keo's own copy each time (like the desktop helper), run with -File.
    const file = path.join(os.tmpdir(), `keo-installed-apps-${process.pid}.ps1`);
    fs.writeFileSync(file, `\ufeff${INSTALLED_SCRIPT}`, 'utf8');
    const p = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => p.kill(), 90_000);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      if (out.length < 12_000_000) out += d;
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', () => {
      clearTimeout(timer);
      fs.rm(file, { force: true }, () => undefined);
      try {
        type Row = { Name?: string; AppID?: string; Exe?: string | null; Icon?: string | null };
        const j = JSON.parse(out.replace(/^\ufeff/, '') || '[]') as Row[] | Row;
        resolve((Array.isArray(j) ? j : [j]).map((x) => ({ name: x.Name ?? '', appId: x.AppID ?? '', exe: x.Exe ?? null, icon: x.Icon ?? null })));
      } catch {
        reject(new Error('Windows did not return the list of apps.'));
      }
    });
  });
}
