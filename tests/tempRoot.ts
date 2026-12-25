import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PREFIX = 'keo-vitest-';
const DAY = 24 * 60 * 60 * 1000;

function remove(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    // A file still open somewhere: the next run's sweep takes the folder.
  }
}

/** Run folders left by a run that was stopped before it could tidy up (over a day old, never a newer one). */
export function sweepOldRuns(temp: string, now = Date.now()): string[] {
  const gone: string[] = [];
  for (const e of fs.readdirSync(temp, { withFileTypes: true })) {
    if (!e.isDirectory() || !/^keo-vitest-[A-Za-z0-9]{6}$/.test(e.name)) continue;
    const dir = path.join(temp, e.name);
    try {
      if (now - fs.statSync(dir).mtimeMs < DAY) continue;
    } catch {
      continue;
    }
    remove(dir);
    gone.push(e.name);
  }
  return gone;
}

/**
 * One temp folder for the whole test run, deleted when it ends. Tests make a folder each and never
 * removed them: 180,000 were left in Windows' temp folder, which made it crawl.
 */
export default function setup(): (() => void) | undefined {
  // Live checks (KEO_LIVE_…) leave their results in the normal temp folder, to be read afterwards.
  if (Object.keys(process.env).some((k) => k.startsWith('KEO_LIVE_'))) return undefined;
  const before = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  // All runs live under one folder, so the sweep never has to list the whole temp folder.
  const base = path.join(os.tmpdir(), 'keo-vitest');
  fs.mkdirSync(base, { recursive: true });
  sweepOldRuns(base);
  const root = fs.mkdtempSync(path.join(base, PREFIX));
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = root;
  return () => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    remove(root);
  };
}
