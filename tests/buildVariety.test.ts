import { describe, expect, it } from 'vitest';
import { ART_DIRECTIONS, directionBrief, pickDirections } from '../src/main/build/directions';
import { HEROES, VARIANTS, variantFor } from '../src/main/build/directionVariants';

describe('Builds that do not all look alike', () => {
  it('every art direction has several palettes and type pairings', () => {
    for (const d of ART_DIRECTIONS) {
      expect(VARIANTS[d.id], d.id).toBeDefined();
      expect(VARIANTS[d.id]!.palettes.length).toBeGreaterThanOrEqual(3);
      expect(VARIANTS[d.id]!.types.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('one build always reads the same look; different builds in the same direction get different looks', () => {
    const d = ART_DIRECTIONS[0]!;
    expect(directionBrief(d, 'bd_coffee01')).toBe(directionBrief(d, 'bd_coffee01'));
    const looks = new Set(Array.from({ length: 40 }, (_, i) => JSON.stringify(variantFor(d.id, `bd_site${i}x`))));
    expect(looks.size).toBeGreaterThan(10);
    const heroes = new Set(Array.from({ length: 40 }, (_, i) => variantFor(d.id, `bd_site${i}x`)!.hero));
    expect(heroes.size).toBeGreaterThanOrEqual(HEROES.length - 2);
    expect(directionBrief(d, 'bd_coffee01')).toMatch(/Opening: /);
    expect(directionBrief(d, 'bd_coffee01')).toMatch(/never the template pattern/);
  });

  it('matches whole words ("car" is not in "care"), and plain briefs do not always get the same looks', () => {
    const carLooks = ['cinematic-dark', 'immersive-3d'];
    for (const seed of ['a', 'b', 'c', 'd']) {
      expect(carLooks).not.toContain(pickDirections('a website for a home care agency', 'website', [], 1, seed)[0]!.id);
      expect(carLooks).toContain(pickDirections('a site for my car dealership', 'website', [], 1, seed)[0]!.id);
    }
    const firsts = new Set(Array.from({ length: 20 }, (_, i) => pickDirections('a simple website', 'website', [], 1, `seed${i}`)[0]!.id));
    expect(firsts.size).toBeGreaterThan(3);
  });
});
