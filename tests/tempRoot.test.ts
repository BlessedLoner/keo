import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from './helpers';
import setup, { sweepOldRuns } from './tempRoot';

describe('the tests’ own temp folder', () => {
  it.skipIf(Object.keys(process.env).some((k) => k.startsWith('KEO_LIVE_')))('every test folder is made inside this run’s folder', () => {
    expect(path.dirname(tempDir())).toBe(os.tmpdir());
    expect(path.basename(os.tmpdir())).toMatch(/^keo-vitest-[A-Za-z0-9]{6}$/);
  });

  it('removes the run’s folder at the end and puts the temp folder back', () => {
    const outer = os.tmpdir();
    const live = Object.keys(process.env).filter((k) => k.startsWith('KEO_LIVE_'));
    if (live.length) return;
    const done = setup()!;
    const root = os.tmpdir();
    expect(root).not.toBe(outer);
    fs.writeFileSync(path.join(tempDir(), 'a.txt'), 'x');
    done();
    expect(fs.existsSync(root)).toBe(false);
    expect(os.tmpdir()).toBe(outer);
  });

  it('sweeps only run folders over a day old', () => {
    const t = tempDir();
    const make = (name: string, hours: number) => {
      const d = path.join(t, name);
      fs.mkdirSync(d);
      const at = new Date(Date.now() - hours * 3600_000);
      fs.utimesSync(d, at, at);
    };
    make('keo-vitest-abc123', 30);
    make('keo-vitest-def456', 2);
    make('keo-live-images', 30);
    make('my-things', 30);
    expect(sweepOldRuns(t)).toEqual(['keo-vitest-abc123']);
    expect(fs.readdirSync(t).sort()).toEqual(['keo-live-images', 'keo-vitest-def456', 'my-things']);
  });
});
