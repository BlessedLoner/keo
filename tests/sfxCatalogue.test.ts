import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SFX, sfxWav } from '../src/main/studio/sfx';
import { CATALOGUE } from '../src/main/studio/sfxCatalogue';
import { SFX_SHAPES } from '../src/main/studio/sfxShapes';
import { SoundLibrary } from '../src/main/studio/soundLibrary';
import { EFFECT_KINDS } from '../src/shared/studioSounds';
import { tempDir } from './helpers';

/** Keo's own sound effects: every one is made, measured and drawn. */

const WIDTH = 44;
/** A sound's outline as letters, for the drawing in the Audio tab. */
function outline(wav: Buffer): string {
  const ch = wav.readUInt16LE(22);
  const n = (wav.length - 44) / 2 / ch;
  const v = new Array<number>(WIDTH).fill(0);
  for (let i = 0; i < n; i++) {
    const at = Math.min(WIDTH - 1, Math.floor((i / n) * WIDTH));
    v[at] = Math.max(v[at]!, Math.abs(wav.readInt16LE(44 + i * ch * 2)));
  }
  const top = Math.max(...v);
  return v.map((x) => Math.round(Math.sqrt(x / top) * 35).toString(36)).join('');
}

const wavs = new Map([...Object.keys(SFX), ...CATALOGUE.map((e) => e.id)].map((id) => [id, sfxWav(id)]));

describe('Keo’s sound effects', () => {
  it('are more than two hundred, each with its own name, id and a known kind', () => {
    expect(CATALOGUE.length).toBeGreaterThan(200);
    const ids = [...Object.keys(SFX), ...CATALOGUE.map((e) => e.id)];
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(CATALOGUE.map((e) => e.label.toLowerCase())).size).toBe(CATALOGUE.length);
    for (const e of CATALOGUE) {
      expect(EFFECT_KINDS).toContain(e.kind);
      expect(`sfx_${e.id}`).toMatch(/^sfx_[A-Za-z0-9]{3,24}$/);
    }
  });

  it('are clean: the length they say, loud enough, never clipping, silent at both ends', () => {
    for (const e of CATALOGUE) {
      const w = wavs.get(e.id)!;
      const ch = w.readUInt16LE(22);
      const n = (w.length - 44) / 2 / ch;
      expect(n / 48000, e.id).toBeCloseTo(e.seconds, 2);
      let peak = 0;
      for (let i = 0; i < n * ch; i++) peak = Math.max(peak, Math.abs(w.readInt16LE(44 + i * 2)));
      expect(peak / 32767, e.id).toBeGreaterThan(0.15);
      expect(peak / 32767, e.id).toBeLessThan(0.72);
      expect(Math.abs(w.readInt16LE(44)), e.id).toBeLessThan(400);
      expect(Math.abs(w.readInt16LE(w.length - 2)), e.id).toBeLessThan(400);
    }
  });

  it('have their drawing (KEO_WRITE_SHAPES=1 draws them again after a change)', () => {
    const now = Object.fromEntries([...wavs].map(([id, w]) => [id, outline(w)]));
    if (process.env['KEO_WRITE_SHAPES'] === '1') {
      const lines = Object.entries(now).map(([id, s]) => `  ${id}: '${s}',`);
      fs.writeFileSync(path.join(__dirname, '../src/main/studio/sfxShapes.ts'), `/** The outline of each of Keo's sound effects (made by tests/sfxCatalogue.test.ts with KEO_WRITE_SHAPES=1). */\nexport const SFX_SHAPES: Record<string, string> = {\n${lines.join('\n')}\n};\n`);
      return;
    }
    expect(SFX_SHAPES).toEqual(now);
  });

  it('can be found by what people call them, listened to, starred, and come back under Recent', () => {
    const dir = tempDir('keo-fx-');
    let clock = 0;
    const lib = new SoundLibrary({ dir, measure: async () => 1, now: () => new Date(1_800_000_000_000 + clock++ * 1000) });
    const find = (query: string): string[] => lib.list({ kind: 'effect', query }).map((s) => s.id);
    expect(find('money')).toContain('sfx_lifeCash');
    expect(find('fight anime')).toContain('sfx_actionPunch');
    expect(find('sad trombone')).toEqual(['sfx_funnyTrombone']);
    const punch = lib.get('sfx_actionPunch')!;
    expect([punch.builtIn, punch.shape?.length]).toEqual([true, WIDTH]);
    const file = lib.file('sfx_actionPunch')!;
    expect(fs.readFileSync(file).equals(wavs.get('actionPunch')!)).toBe(true);
    expect(lib.file('sfx_nothingLikeIt')).toBeNull();
    lib.favourite('sfx_lifeCash', true);
    lib.favourite('sfx_actionPunch', true);
    lib.favourite('sfx_lifeCash', false);
    expect(lib.list({ only: 'fav' }).map((s) => s.id)).toEqual(['sfx_actionPunch']);
    lib.used('sfx_gameCoin');
    lib.used('sfx_lifeCash');
    lib.used('sfx_gameCoin');
    expect(lib.list({ only: 'recent' }).map((s) => s.id)).toEqual(['sfx_gameCoin', 'sfx_lifeCash']);
    expect(() => lib.favourite('sfx_nothingLikeIt', true)).toThrow(/not in your library/);
  });
});
