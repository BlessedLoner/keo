import { execFile } from 'node:child_process';

/**
 * Closes a leftover browser of Keo's own that still uses `dir` as its profile (one that outlived a
 * restart or an account switch), so Keo can start it again. It only ever matches Keo's own profile
 * folder on the browser's command line — never the user's own Chrome or Edge.
 */
export function freeKeoProfile(dir: string): Promise<boolean> {
  if (process.platform !== 'win32' || !/[\\/]Keo[\\/]/i.test(dir)) return Promise.resolve(false);
  const needle = dir.replace(/'/g, "''");
  const script = `$n='${needle}'; $hit = Get-CimInstance Win32_Process -Filter "Name='chrome.exe' or Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($n) -and $_.CommandLine -notmatch '--type=' }; foreach ($p in $hit) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }; [Console]::Out.Write(@($hit).Count)`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20_000, windowsHide: true }, (err, stdout) => {
      resolve(!err && Number(String(stdout).trim()) > 0);
    });
  });
}
