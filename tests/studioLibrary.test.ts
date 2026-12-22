import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Blueprint, fingerprintOf, honestQuality, lookAndEffectsOps, mainTransition, snapCutsToBeats, type DnaShot } from '../src/shared/editDna';
import { applyEdits, emojiFor, newProject, type EditOp, type TextClip } from '../src/shared/studio';
import { parseSharedRecipe, type Recipe } from '../src/shared/studioRecipe';
import { StudioService } from '../src/main/studio/studioService';
import { EditDnaService, forLibrary } from '../src/main/studio/editDna';
import { tempDir } from './helpers';

const log = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };
const signal = new AbortController().signal;

function sample(o: Partial<Blueprint> = {}, cutIns: Array<DnaShot['cutIn']> = []): Blueprint {
  const edges = [0, 2, 4, 6, 8];
  const shots: DnaShot[] = edges.slice(0, -1).map((s, i) => ({ id: `s${i + 1}`, start: s, end: edges[i + 1]!, role: 'main', kind: 'camera', cutIn: cutIns[i] ?? { kind: 'cut', seconds: 0 }, camera: { zoomFrom: 1, zoomTo: 1, panX: 0, panY: 0 }, speed: 1, onBeat: false, about: 'my client Jane at her shop', energy: 0.2, confidence: 0.8 }));
  const base = { schema: 1 as const, id: 'dna_testab12', version: 1, name: 'Glide', description: '', category: 'Luxury', tags: [], source: { fileName: 'C:/secret/client.mp4', seconds: 8, width: 1080, height: 1920, hasAudio: false }, aspect: 'vertical' as const, seconds: 8, shots, texts: [{ id: 't1', at: 0.2, duration: 2, text: 'CALL JANE 0800', role: 'title' as const, x: 0.5, y: 0.3, sizePct: 9, lettering: 'display' as const, weight: 'black' as const, color: '#FFFFFF', uppercase: true, box: false, outline: false, glow: false, letterSpacing: 0, animIn: 'fade' as const, animOut: 'fade' as const, confidence: 0.6 }], graphics: [], effects: [], audio: { voice: false, music: false, bpm: null, beats: [], whooshOnCuts: false }, capabilities: [], report: [], status: 'ready' as const, favorite: false, sharing: { state: 'private' as const, rights: null }, history: [], related: [], origin: 'reference' as const, createdAt: '2026-12-22T00:00:00Z', updatedAt: '2026-12-22T00:00:00Z', ...o };
  return Blueprint.parse({ ...base, fingerprint: fingerprintOf(base) });
}

describe('Sharing to the Keo library', () => {
  it('a technique-only share never carries the file name or the reference’s own words', () => {
    const sent = JSON.stringify(forLibrary(sample(), 'technique-only'));
    for (const secret of ['secret', 'client', 'JANE', 'Jane']) expect(sent).not.toContain(secret);
    expect(sent).toContain('Your text 1');
    expect(JSON.stringify(forLibrary(sample(), 'own'))).toContain('CALL JANE');
  });

  const world = () => {
    const dir = tempDir();
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    let rights: 'own' | 'technique-only' | null = null;
    const shared: Array<{ id: string; name: string }> = [];
    const cloud = {
      call: async (p: string, body: unknown) => {
        calls.push({ path: p, body: body as Record<string, unknown> });
        return p.endsWith('/publish') ? { id: 'shAuto123' } : {};
      },
    };
    const studio = new StudioService({ dir: path.join(dir, 'studio'), log: log as never, exportsDir: () => path.join(dir, 'Videos'), changed: () => undefined, sendJob: () => undefined, library: { ...cloud, shareDefault: () => rights, shared: (r) => shared.push(r) } });
    const dna = new EditDnaService({ dir: path.join(dir, 'studio'), studio, log, cloud, shareDefault: () => rights, changed: (e) => e.shared && shared.push(e.shared) });
    const put = (b: Blueprint) => {
      fs.mkdirSync(path.join(dir, 'studio', 'dna'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'studio', 'dna', `${b.id}.json`), JSON.stringify(b));
    };
    return { dir, calls, studio, dna, put, shared, setRights: (r: typeof rights) => (rights = r) };
  };

  it('shares a new Edit DNA by itself only after the user chose to, and Undo keeps it private for good', async () => {
    const w = world();
    w.put(sample());
    expect(await w.dna.autoShare('dna_testab12')).toBeNull();
    expect(w.calls).toHaveLength(0);
    w.setRights('technique-only');
    const out = await w.dna.autoShare('dna_testab12');
    expect(out?.sharing).toMatchObject({ state: 'shareable', rights: 'technique-only', published: { id: 'shAuto123' } });
    expect(w.shared).toEqual([{ id: 'dna_testab12', name: 'Glide' }]);
    expect(JSON.stringify(w.calls[0]!.body)).not.toContain('JANE');
    // Undo: out of the library, and never shared again by itself.
    const undone = await w.dna.unpublish('dna_testab12', signal);
    expect(undone.sharing).toMatchObject({ published: null, declined: true });
    expect(w.calls.at(-1)).toMatchObject({ path: '/dna/unpublish', body: { id: 'shAuto123' } });
    expect(await w.dna.autoShare('dna_testab12')).toBeNull();
    // Publishing by hand again is the user's choice.
    expect((await w.dna.publish('dna_testab12', signal)).sharing.declined).toBeUndefined();
  });

  it('never shares by itself what came from someone else (imported or from the library)', async () => {
    const w = world();
    w.setRights('own');
    w.put(sample({ origin: 'imported' }));
    expect(await w.dna.autoShare('dna_testab12')).toBeNull();
    expect(w.calls).toHaveLength(0);
  });

  const recipe: Recipe = { id: 'rc_test01', name: 'Fast talk', source: 'C:/secret/client.mp4', seconds: 20, aspect: 'vertical', shots: [{ start: 0, end: 10, kind: 'camera' }, { start: 10, end: 20, kind: 'screen' }], captions: { on: true, style: 'word', wordsPerLine: 2, position: 'center', uppercase: true }, look: null, transition: 'cut', endCard: { on: true, seconds: 2, text: 'janes-shop.com' }, audio: { voice: true, music: false, bpm: null, whooshOnCuts: false, musicGenre: null }, notes: 'Jane talks about her shop', learnedAt: '2026-12-22' };

  it('templates share without the file, notes or (technique only) end card words; Undo and saving shared ones work', async () => {
    const w = world();
    fs.mkdirSync(path.join(w.dir, 'studio', 'library'), { recursive: true });
    fs.writeFileSync(path.join(w.dir, 'studio', 'library', 'recipes.json'), JSON.stringify([recipe]));
    expect(w.studio.recipes()).toHaveLength(1);
    expect(await w.studio.autoShareTemplate('rc_test01')).toBeNull();
    w.setRights('technique-only');
    const out = await w.studio.autoShareTemplate('rc_test01');
    expect(out?.sharing?.published?.id).toBe('shAuto123');
    expect(w.shared).toEqual([{ id: 'rc_test01', name: 'Fast talk' }]);
    const sent = JSON.stringify(w.calls[0]!.body);
    for (const secret of ['secret', 'Jane', 'janes-shop']) expect(sent).not.toContain(secret);
    await w.studio.unpublishTemplate('rc_test01', signal);
    expect(await w.studio.autoShareTemplate('rc_test01')).toBeNull();
    expect(w.studio.recipes()[0]!.sharing).toMatchObject({ published: null, declined: true });
  });

  it('a shared template is checked fully before Keo keeps it', () => {
    const { id: _i, source: _s, notes: _n, ...body } = recipe;
    expect(parseSharedRecipe(body, 'rc_new001', 'now')).toMatchObject({ id: 'rc_new001', name: 'Fast talk', notes: '', fromLibrary: true, source: 'Keo library' });
    expect(parseSharedRecipe({ ...body, shots: [] }, 'rc_x', 'now')).toBeNull();
    expect(parseSharedRecipe({ ...body, captions: { on: 'yes' } }, 'rc_x', 'now')).toBeNull();
    expect(parseSharedRecipe({ ...body, look: 'not-a-look' }, 'rc_x', 'now')?.look).toBeNull();
  });
});

describe('Better style matching', () => {
  it('finds the transition the reference uses on most cuts (none when it mostly hard-cuts)', () => {
    expect(mainTransition(sample())).toBeNull();
    const soft = sample({}, [{ kind: 'cut', seconds: 0 }, { kind: 'whip', seconds: 0.3 }, { kind: 'whip', seconds: 0.3 }, { kind: 'crossfade', seconds: 0.5 }]);
    expect(mainTransition(soft)).toEqual({ kind: 'whip', seconds: 0.3 });
  });
  it('puts the reference’s grade and effects over an edit of another length, at the same points of the story', () => {
    const b = sample({ look: { contrast: 0.2 }, effects: [{ id: 'e1', at: 4, duration: 1, effects: { glow: 0.5 }, confidence: 0.6 } as never] });
    const ops = lookAndEffectsOps(b, 10, 16);
    expect(ops).toEqual([
      expect.objectContaining({ op: 'add_adjust', start: 18, duration: 2 }),
      expect.objectContaining({ op: 'add_adjust', start: 10, duration: 16, color: expect.objectContaining({ contrast: 0.2 }) }),
    ]);
  });
  it('moves cuts onto the music’s beat, never past the footage a clip has', () => {
    const ops: EditOp[] = [
      { op: 'add_media', assetId: 'a', start: 0, in: 0, duration: 2, trackName: 'T' },
      { op: 'add_media', assetId: 'b', start: 2, in: 0, duration: 2, trackName: 'T' },
      { op: 'add_media', assetId: 'c', start: 4, in: 0, duration: 2, trackName: 'T' },
    ];
    const beats = [0.5, 1, 1.5, 2.3, 3.6, 4.4, 5];
    const r = snapCutsToBeats(ops, 'T', beats, new Map([['a', 10], ['b', 2.05], ['c', 10]]));
    // a→b moves to 2.3 (a has footage); b→c cannot move to 4.4 (b has only 2.05 s), so it moves earlier (3.6) only if the beat is close enough.
    const [a, b, c] = r.ops as Array<Extract<EditOp, { op: 'add_media' }>>;
    expect(a!.duration).toBeCloseTo(2.3);
    expect(b!.start).toBeCloseTo(2.3);
    expect((b!.in ?? 0) + b!.duration!).toBeLessThanOrEqual(2.05 + 1e-6);
    expect(Number(c!.start) + c!.duration!).toBeCloseTo(6);
    expect(r.moved).toBeGreaterThanOrEqual(1);
  });
  it('the score counts how well the style was rebuilt, not only the timing', () => {
    const q = { score: 0.95, frames: 0.95, cuts: 1, samples: 20, note: 'Rebuilt with its own footage. Text, graphics and colour are not part of this check.' };
    const good = honestQuality(q, [{ element: 'Captions', status: 'native', note: '' }]);
    const weak = honestQuality(q, [{ element: 'Captions', status: 'unsupported', note: '' }, { element: 'Graphics', status: 'low-confidence', note: '' }]);
    expect(good.score).toBeCloseTo(0.97);
    expect(weak.score).toBeLessThan(0.65);
    expect(weak.note).toContain('weak: captions, graphics');
    expect(weak.note).not.toContain('not part of this check');
  });
});

describe('Modern captions', () => {
  it('finds the emoji for a line from what is said, and when', () => {
    expect(emojiFor([{ text: 'This', start: 0 }, { text: 'saves', start: 0.3 }, { text: 'money!', start: 0.6 }])).toEqual({ at: 0.6, char: '💰' });
    expect(emojiFor([{ text: 'hello there', start: 0 }])).toBeNull();
  });
  it('captions with a stand-out word and emoji stay clear of the app buttons on a tall video', () => {
    const p = { ...newProject({ name: 'Tall' }), width: 1080, height: 1920 };
    const out = applyEdits(p, [{ op: 'add_captions', lines: [{ text: 'Big idea here', start: 1, end: 2.5, words: [{ text: 'Big', start: 1, end: 1.3 }, { text: 'idea', start: 1.3, end: 1.8 }, { text: 'here', start: 1.8, end: 2.5 }] }], active: 'box', emoji: true, safe: true, transform: { y: 0.9 }, replace: true }]).project;
    const c = out.tracks.flatMap((t) => t.clips)[0] as TextClip;
    expect(c.active).toBe('box');
    expect(c.emoji).toEqual({ at: 0.3, char: '💡' });
    expect(c.transform.y).toBeLessThanOrEqual(0.7);
    expect(c.transform.x).toBeLessThan(0.5);
    expect(c.style.maxWidth).toBeLessThanOrEqual(0.76);
    // A caption look can change or take away the stand-out word and the emoji.
    const off = applyEdits(out, [{ op: 'set', clip: c.id, active: null, emoji: null }]).project;
    const c2 = off.tracks.flatMap((t) => t.clips)[0] as TextClip;
    expect(c2.active).toBeUndefined();
    expect(c2.emoji).toBeUndefined();
  });
});
