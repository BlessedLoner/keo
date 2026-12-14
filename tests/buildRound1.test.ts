import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyOverrides } from '../src/main/build/libraries';
import { actionSeconds, readPart } from '../src/main/capabilities/build';
import { checkState, recordCheck } from '../src/main/build/history';
import { tempDir } from './helpers';

describe('Builder: proving, reading and fixing', () => {
  it('reads a big file in parts by lines, and finds the lines that mention a name', () => {
    const text = Array.from({ length: 3000 }, (_, n) => `line ${n + 1} ${n === 2041 ? 'function crashCar() {}' : 'x'.repeat(20)}`).join('\n');
    type Part = { content: string; truncated: boolean; next?: string; lines: { from: number; to: number; total: number } };
    const first = readPart('lib/drive/game.js', text) as Part;
    expect(first.lines).toMatchObject({ from: 1, total: 3000 });
    expect(first.truncated).toBe(true);
    expect(first.content.length).toBeLessThanOrEqual(14_000);
    expect(first.next).toMatch(/fromLine: \d+/);
    const second = readPart('lib/drive/game.js', text, first.lines.to + 1) as Part;
    expect(second.content.startsWith(`line ${first.lines.to + 1} `)).toBe(true);
    expect(readPart('lib/drive/game.js', text, 1, 'crashcar').matches).toEqual(['2042: line 2042 function crashCar() {}']);
  });

  it('adds up the seconds a play test takes (holds and waits)', () => {
    expect(actionSeconds([{ do: 'keys', holdSeconds: 60 }, { do: 'wait', seconds: 30 }, { do: 'click' }])).toBe(90);
  });

  it('lays the build’s own fixed kit files over the fresh kit', () => {
    const dir = tempDir('keo-build-');
    fs.mkdirSync(path.join(dir, 'lib', 'drive'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'lib', 'drive', 'vehicle.js'), 'kit version');
    fs.mkdirSync(path.join(dir, 'overrides', 'lib', 'drive'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'overrides', 'lib', 'drive', 'vehicle.js'), 'fixed by the build');
    expect(applyOverrides(dir, 'drive')).toEqual(['drive/vehicle.js']);
    expect(fs.readFileSync(path.join(dir, 'lib', 'drive', 'vehicle.js'), 'utf8')).toBe('fixed by the build');
    expect(applyOverrides(dir, 'three')).toEqual([]);
  });

  it('a check that only loaded a game is not "good"; one that played it is', () => {
    const dir = tempDir('keo-build-');
    recordCheck(dir, { ok: true, good: false, problems: [] });
    expect(checkState(dir).good).toBeNull();
    recordCheck(dir, { ok: true, good: true, problems: [] });
    expect(checkState(dir).good).not.toBeNull();
    expect(checkState(dir).changedSinceGood).toBe(false);
  });
});
