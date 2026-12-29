import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyEdits, newProject, projectDuration, type AudioClip, type EditOp, type Project, type RenderJob } from '../src/shared/studio';
import { bestStart, guessMusic, isKeoSoundTrack, MADE_MUSIC, musicDrop, musicMix, peakOf, pickMusic, planSounds, SOUND_STYLES, SoundPlanOptions } from '../src/shared/studioSoundPlan';
import { standoutHits, voiceLevels } from '../src/shared/studioClips';
import type { Sound } from '../src/shared/studioSounds';
import { wavOf } from '../src/main/studio/captions';
import { effectInfo } from '../src/main/studio/sfx';
import { SFX_SHAPES } from '../src/main/studio/sfxShapes';
import { compose, type ScoreOptions } from '../src/main/studio/score';
import { StudioService } from '../src/main/studio/studioService';
import { tempDir } from './helpers';

/** "Add sound for me": which sound goes where, and how it lands on the timeline. */

let n = 0;
const rand = () => `t${String(++n).padStart(6, '0')}`;
const facts = (id: string) => {
  const f = effectInfo(id);
  return f && { seconds: f.seconds, peak: peakOf(SFX_SHAPES[id] ?? '', f.seconds) };
};
const asset = (id: string, more: object = {}) => ({ id, kind: 'video' as const, path: `C:\\v\\${id}.mp4`, name: `${id}.mp4`, duration: 60, width: 1920, height: 1080, hasAudio: true, ...more });
function make(ops: EditOp[], assets = [asset('as_aaaaaa'), asset('as_bbbbbb'), asset('as_cccccc')]): Project {
  return applyEdits({ ...newProject({ name: 'S', rand }), assets } as Project, ops, { rand }).project;
}
const clipsOf = (p: Project) => p.tracks.find((t) => t.kind === 'video')!.clips;
const three = () =>
  make([
    { op: 'add_media', assetId: 'as_aaaaaa', start: 0, duration: 5 },
    { op: 'add_media', assetId: 'as_bbbbbb', start: 5, duration: 5 },
    { op: 'add_media', assetId: 'as_cccccc', start: 10, duration: 5 },
  ]);

describe('Add sound for me: the plan', () => {
  it('puts the loudest part of a whoosh on the middle of the transition', () => {
    let p = three();
    p = applyEdits(p, [{ op: 'set', clip: clipsOf(p)[1]!.id, transition: { kind: 'spin', seconds: 0.6 } }], { rand }).project;
    const { cues } = planSounds(p, { style: 'hype' }, facts);
    const spin = cues.find((c) => c.effect === 'whooshSpin')!;
    expect(spin.moment).toBe(5);
    expect(spin.start + facts('whooshSpin')!.peak).toBeCloseTo(5, 2);
    expect(spin.why).toMatch(/spin/);
    // The other cut, to a different video, has a quieter one.
    const cut = cues.find((c) => c.moment === 10)!;
    expect(cut.volume).toBeLessThan(spin.volume);
  });

  it('pauses cut out of someone talking stay silent', () => {
    const p = make([
      { op: 'add_media', assetId: 'as_aaaaaa', start: 0, duration: 5, in: 0 },
      { op: 'add_media', assetId: 'as_aaaaaa', start: 5, duration: 5, in: 5.8 },
      { op: 'add_media', assetId: 'as_aaaaaa', start: 10, duration: 5, in: 12 },
    ]);
    for (const amount of ['subtle', 'normal', 'lots'] as const) expect(planSounds(p, { amount, style: 'hype' }, facts).cues).toEqual([]);
  });

  it('titles, stickers, lists and words said get their own sounds, and each part can be switched off', () => {
    const p = make([
      { op: 'add_media', assetId: 'as_aaaaaa', start: 0, duration: 30 },
      { op: 'add_text', text: 'Big news', start: 2, duration: 3, animIn: 'pop' },
      { op: 'add_text', text: '🔥', start: 6, duration: 2, animIn: 'pop' },
      { op: 'add_text', text: 'typed out', start: 9, duration: 4, animIn: 'typewriter', animSeconds: 1.2 },
      { op: 'add_motion', piece: 'chips', text: 'Points', items: ['one', 'two', 'three'], beats: [0.2, 1, 1.8], start: 14, duration: 4 },
      { op: 'add_captions', replace: true, lines: [{ text: 'it made me money today', start: 22, end: 24, words: ['it', 'made', 'me', 'money', 'today'].map((text, i) => ({ text, start: 22 + i * 0.4, end: 22.3 + i * 0.4 })) }] },
    ] as EditOp[]);
    const { cues } = planSounds(p, { style: 'clean' }, facts);
    const at = (t: number) => cues.find((c) => Math.abs(c.moment - t) < 0.02);
    expect(at(2)!.effect).toBe('popSoft');
    expect(at(6)!.why).toContain('🔥');
    // Typing lasts as long as the typing on screen, and is faded where it is cut.
    expect(at(9)).toMatchObject({ effect: 'typingFast', duration: 1.2, cut: true });
    // Three points: three pops, though they are close together.
    expect([14.2, 15, 15.8].every((t) => at(t))).toBe(true);
    expect(at(23.2)).toMatchObject({ effect: 'lifeCash' });
    expect(planSounds(p, { style: 'clean', titles: false, captions: false }, facts).cues).toEqual([]);
    expect(planSounds(p, { style: 'clean', titles: false }, facts).cues.every((c) => c.moment >= 22)).toBe(true);
  });

  it('never makes the video longer, never leaves its edges, and keeps each track free of overlaps', () => {
    let p = make(Array.from({ length: 30 }, (_, i) => ({ op: 'add_media' as const, assetId: ['as_aaaaaa', 'as_bbbbbb', 'as_cccccc'][i % 3]!, start: i * 0.9, duration: 0.9 })));
    const kinds = ['whip', 'spin', 'dip', 'flash', 'zoom-out', 'glitch'] as const;
    p = applyEdits(p, clipsOf(p).slice(1).map((c, i) => ({ op: 'set' as const, clip: c.id, transition: { kind: kinds[i % kinds.length]!, seconds: 0.4 } })), { rand }).project;
    const total = projectDuration(p);
    const hits = [{ at: 0.05, strength: 1 }, { at: 8.5, strength: 1 }, { at: total - 0.1, strength: 0.4 }];
    for (const style of SOUND_STYLES)
      for (const amount of ['subtle', 'normal', 'lots'] as const) {
        const { cues } = planSounds(p, { style, amount }, facts, hits);
        expect(cues.length).toBeGreaterThan(3);
        for (const c of cues) {
          expect(facts(c.effect), c.effect).not.toBeNull();
          expect(c.start).toBeGreaterThanOrEqual(0);
          expect(c.start + c.duration).toBeLessThanOrEqual(total + 0.001);
          expect(c.in + c.duration).toBeLessThanOrEqual(facts(c.effect)!.seconds + 0.001);
          expect(c.volume).toBeLessThan(0.9);
        }
        for (const lane of [0, 1]) {
          const on = cues.filter((c) => c.lane === lane).sort((a, b) => a.start - b.start);
          for (let i = 1; i < on.length; i++) expect(on[i - 1]!.start + on[i - 1]!.duration).toBeLessThanOrEqual(on[i]!.start + 0.041);
        }
      }
    const count = (amount: 'subtle' | 'normal' | 'lots') => planSounds(p, { style: 'hype', amount }, facts, hits).cues.length;
    expect(count('subtle')).toBeLessThan(count('normal'));
    expect(count('normal')).toBeLessThan(count('lots'));
  });

  it('someone talking: the words get sounds that fit, more with Lots than Normal than Subtle, louder beside a loud voice', () => {
    const text = 'Say you have been building an application or website. You can tell it the file and it will research the file. It can create new folders, and it works inside your computer.'.split(' ');
    const words = text.map((w, i) => ({ text: w, start: 72 + i * 0.6, end: 72.5 + i * 0.6 }));
    const talk = asset('as_talk01', { duration: 160, words });
    const p = make([{ op: 'add_media', assetId: 'as_talk01', start: 0, duration: text.length * 0.6, in: 72 }], [talk]);
    const plan = (amount: 'subtle' | 'normal' | 'lots', voice: number | null = null) => planSounds(p, { style: 'hype', amount }, facts, [], voice).cues;
    const said = (cues: ReturnType<typeof plan>) => cues.map((c) => c.effect);
    expect(said(plan('normal'))).toEqual(expect.arrayContaining(['popRow', 'swipePage', 'clickOn']));
    expect(plan('subtle').length).toBeGreaterThan(0);
    expect(plan('subtle').length).toBeLessThan(plan('normal').length);
    expect(plan('normal').length).toBeLessThan(plan('lots').length);
    // “file” twice is one page, not two.
    expect(said(plan('lots')).filter((e) => e === 'swipePage')).toHaveLength(1);
    expect(plan('normal', -15)[0]!.volume).toBeGreaterThan(plan('normal', -30)[0]!.volume * 1.5);
    // It is about computers, so that is the music; it opens after the first sentence.
    expect(guessMusic(p, 'hype')).toBe('tech');
    expect(guessMusic(p, 'cinematic')).toBe('cinematic');
    expect(musicDrop(p)).toBeCloseTo(5.4, 1);
    expect(musicDrop(three())).toBeNull();
  });

  it('music sits under the voice, further while someone speaks', () => {
    const soft = musicMix(-19, -28);
    const loud = musicMix(-19, -18);
    expect(loud.volume).toBeGreaterThan(soft.volume);
    expect(-19 + 20 * Math.log10(loud.volume)).toBeCloseTo(-27, 0);
    expect(loud.duck).toBeLessThan(0);
    expect(musicMix(-19, -18, 'quiet').volume).toBeLessThan(musicMix(-19, -18, 'loud').volume);
    expect(voiceLevels(new Int16Array(4000).fill(3277), 4000, [{ start: 0.2, end: 0.5 }]).map(Math.round)).toEqual([-20, -20, -20, -20, -20, -20]);
  });

  it('every sound it can choose exists', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/shared/studioSoundPlan.ts'), 'utf8');
    const ids = [...src.matchAll(/'((?:whoosh|swipe|pop|click|ding|riser|impact|glitch|typing|applause|game|funny|action|nature|tension|camera|life|magic)[A-Z0-9]\w*)'/g)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThan(60);
    expect(ids.filter((id) => !effectInfo(id))).toEqual([]);
  });

  it('leaves a sound the user put there alone, with nothing on top of it', () => {
    let p = three();
    p = { ...p, assets: [...p.assets, asset('as_mysnd1', { kind: 'audio', duration: 1 })] } as Project;
    p = applyEdits(p, [{ op: 'add_audio', assetId: 'as_mysnd1', trackName: 'Effects', start: 4.9 }], { rand }).project;
    expect(planSounds(p, { style: 'hype' }, facts).cues.map((c) => c.moment)).toEqual([10]);
  });

  it('songs: the style that fits, favourites first; a short video starts on the strong part, on a beat', () => {
    const song = (id: string, genre: string, more: object = {}) => ({ id, name: id, kind: 'music', genre, tags: [], duration: 180, addedAt: '2026-01-01', ...more }) as Sound;
    const list = [song('sn_calm1', 'ambient'), song('sn_afro1', 'afrobeats'), song('sn_hip1', 'hip-hop'), song('sn_film1', 'cinematic')];
    expect(pickMusic(list, 'hype', 30)!.id).toBe('sn_afro1');
    expect(pickMusic(list, 'cinematic', 30)!.id).toBe('sn_film1');
    expect(pickMusic([...list, song('sn_hip2', 'hip-hop', { fav: true })], 'hype', 30)!.id).toBe('sn_hip2');
    expect(pickMusic([], 'hype', 30)).toBeNull();
    // Quiet for 40 s, then full.
    const loud = Array.from({ length: 180 }, (_, i) => (i < 40 ? -30 : -12));
    const beats = Array.from({ length: 360 }, (_, i) => i * 0.5 + 0.13);
    const from = bestStart(loud, beats, 20, 180);
    expect(from).toBeGreaterThan(34);
    expect(from).toBeLessThan(42);
    expect(((from - 0.13) / 0.5) % 1).toBeCloseTo(0, 5);
    expect(bestStart(loud, beats, 170, 180)).toBe(0);
    expect(bestStart([], [], 20, 180)).toBe(0);
  });
});

describe('Add sound for me: loud moments', () => {
  /** Sentences of about 3 s with pauses, their syllables going up and down, and crashes where asked. */
  function talk(crashes: number[]): Int16Array {
    const rate = 4000;
    const x = new Int16Array(rate * 40);
    for (let i = 0; i < x.length; i++) {
      const t = i / rate;
      const says = t % 4 < 3 ? 0.35 + 0.65 * Math.abs(Math.sin(t * 9)) : 0;
      const c = crashes.find((at) => t >= at && t < at + 0.8);
      const noise = (((i * 7919) % 2001) - 1000) / 1000;
      x[i] = Math.round(Math.sin(2 * Math.PI * 180 * t) * says * 3500 + noise * 12 + (c === undefined ? 0 : noise * 26000 * Math.exp(-(t - c) * 5)));
    }
    return x;
  }
  it('a sentence after a pause is not a loud moment; a crash is, even just after someone starts talking', () => {
    expect(standoutHits(talk([]), 4000, { gap: 2.5 })).toEqual([]);
    const hits = standoutHits(talk([7.5, 20.4]), 4000, { gap: 2.5 });
    expect(hits).toHaveLength(2);
    expect(Math.abs(hits[0]!.at - 7.5)).toBeLessThan(0.15);
    expect(Math.abs(hits[1]!.at - 20.4)).toBeLessThan(0.15);
    expect(standoutHits(new Int16Array(10), 4000)).toEqual([]);
  });
});

describe('Add sound for me: the music Keo composes', () => {
  const level = (x: Float32Array, from: number, to: number) => {
    let sum = 0;
    for (let i = Math.round(from * 48000); i < to * 48000; i++) sum += x[i]! ** 2;
    return Math.sqrt(sum / ((to - from) * 48000));
  };
  it.each(MADE_MUSIC.map((k) => [k]))('%s: as long as asked, opens and ends when told, never distorts', async (kind) => {
    const s = await compose({ kind, seconds: 12, seed: 3, drop: 2.6 });
    for (const x of s.sound) {
      expect(x).toHaveLength(12 * 48000);
      expect(x.every((v) => Number.isFinite(v) && Math.abs(v) < 0.97)).toBe(true);
      expect(Math.abs(x[x.length - 1]!)).toBeLessThan(0.001);
    }
    expect(s.drop).toBeCloseTo(2.6, 3);
    expect(s.end).toBeGreaterThan(9.5);
    expect(s.end).toBeLessThan(11.6);
    // Heard from the start, fuller once it opens, and nothing is silent on the way.
    expect(level(s.sound[0], 0.2, 2)).toBeGreaterThan(0.003);
    if (kind !== 'calm') expect(level(s.sound[0], 2.6, 6)).toBeGreaterThan(level(s.sound[0], 0.2, 2) * 1.2);
    for (let t = 0; t < s.end - 1; t++) expect(level(s.sound[1], t, t + 1)).toBeGreaterThan(0.003);
  }, 60_000);

  it('the same request gives the same piece; another number gives another; it can be stopped', async () => {
    const o: ScoreOptions = { kind: 'playful', seconds: 6 };
    const [a, b, c] = [await compose(o), await compose(o), await compose({ ...o, seed: 2 })];
    expect(Buffer.compare(Buffer.from(a.sound[0].buffer), Buffer.from(b.sound[0].buffer))).toBe(0);
    expect(Buffer.compare(Buffer.from(a.sound[0].buffer), Buffer.from(c.sound[0].buffer))).not.toBe(0);
    await expect(compose({ kind: 'tech', seconds: 30 }, AbortSignal.abort())).rejects.toThrow(/Stopped/);
  }, 60_000);
});

describe('Add sound for me: on the timeline', () => {
  const RATE = 1000;
  function studio() {
    const dir = tempDir('keo-addsound-');
    const file = (name: string) => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, name);
      return f;
    };
    const jobs: RenderJob[] = [];
    const pieces: ScoreOptions[] = [];
    let broken = false;
    const s: StudioService = new StudioService({
      dir: path.join(dir, 'studio'),
      log: { info: () => undefined, warn: () => undefined } as never,
      exportsDir: () => path.join(dir, 'Videos'),
      changed: () => undefined,
      composeMusic: async (f, o) => {
        if (broken) throw new Error('no');
        pieces.push(o);
        fs.writeFileSync(f, 'music');
      },
      probe: async (f: string) => (f.endsWith('.mp3') ? { kind: 'audio', duration: 40, width: 0, height: 0, hasAudio: true } : { kind: 'video', duration: 60, width: 1920, height: 1080, hasAudio: true }),
      sendJob: (jobId, job) =>
        setTimeout(() => {
          jobs.push(job);
          if (job.kind !== 'asset_audio') return s.jobDone(jobId, null, null);
          // Quiet, with a crash at 20 s of the file.
          const from = job.from ?? 0;
          const x = new Int16Array(Math.round(((job.to ?? 60) - from) * RATE));
          for (let i = 0; i < x.length; i++) {
            const t = from + i / RATE;
            x[i] = Math.round(((i * 7919) % 201) - 100) * (t >= 20 && t < 20.4 ? 200 : 1);
          }
          s.jobDone(jobId, { wavBase64: wavOf(x, RATE).toString('base64'), seconds: x.length / RATE }, null);
        }, 0),
    });
    return { s, file, jobs, pieces, break: () => (broken = true) };
  }
  const keo = (p: Project) => p.tracks.filter(isKeoSoundTrack);

  it('adds effects and the user’s song in one step, again replaces only its own, and undo takes it all back', async () => {
    const { s, file, pieces, break: fail } = studio();
    const p = s.create('T');
    const vids = (await s.importFiles(p.id, [file('a.mp4'), file('b.mp4')])).added;
    s.edit(p.id, [
      { op: 'add_media', assetId: vids[0]!.id, start: 0, duration: 30 },
      { op: 'add_media', assetId: vids[1]!.id, start: 30, duration: 30, in: 25 },
    ]);
    s.edit(p.id, [{ op: 'set', clip: clipsOf(s.get(p.id))[1]!.id, transition: { kind: 'whip', seconds: 0.4 } }]);
    const before = s.get(p.id);

    // Without a song that suits, Keo composes one as long as the video.
    const first = await s.addSounds(p.id);
    expect(first.music).toMatchObject({ state: 'added', made: expect.any(String) });
    expect(first.music.name).toMatch(/ by Keo$/);
    expect(pieces).toEqual([expect.objectContaining({ seconds: 60, seed: 1 })]);
    expect(keo(first.project).find((t) => t.name === 'Music by Keo')!.clips.map((c) => [c.start, c.duration])).toEqual([[0, 60]]);
    // Another tune takes the place of the first, in the media list too; the same one is not made twice.
    const second = await s.addSounds(p.id, { music: 'made_tech', tune: 2 });
    expect(second.project.assets.filter((a) => / by Keo$/.test(a.name)).map((a) => a.name)).toEqual(['Modern tech by Keo']);
    expect(keo(second.project).find((t) => t.name === 'Music by Keo')!.clips).toHaveLength(1);
    s.undoEdit(p.id);
    await s.addSounds(p.id, { music: 'made_tech', tune: 2 });
    s.undoEdit(p.id);
    expect(pieces).toHaveLength(2);
    fail();
    expect((await s.addSounds(p.id, { music: 'made_calm' })).music.state).toBe('failed');
    s.undoEdit(p.id);
    expect(first.cues.map((c) => c.moment)).toContain(30);
    // The crash in the first video.
    expect(first.cues.some((c) => /loud/.test(c.why) && Math.abs(c.moment - 20) < 0.2)).toBe(true);
    expect(s.undoEdit(p.id)).toMatchObject({ tracks: before.tracks, assets: before.assets });

    const song = (await s.sounds.add([file('afrobeat groove.mp3')])).added[0];
    if (!song) throw new Error('song not added');
    const done = await s.addSounds(p.id, { music: song.id });
    expect(done.music).toEqual({ state: 'added', name: 'afrobeat groove' });
    const music = keo(done.project).find((t) => t.name === 'Music by Keo')!.clips as AudioClip[];
    // 40 s of song under a 60 s video: it plays again, to the end and no further, stepping back for voices.
    expect(music.map((c) => [c.start, c.duration, c.duck])).toEqual([[0, 40, -14], [40, 20, -14]]);
    expect(music[1]!.fadeOut).toBe(1.5);
    expect(projectDuration(done.project)).toBe(60);
    const count = keo(done.project).flatMap((t) => t.clips).length;

    // The user's own sound stays when it is done again; Keo's are not doubled.
    const mine = await s.useSound(p.id, 'sfx_gameCoin', { at: 10 });
    const again = await s.addSounds(p.id, { music: song.id });
    expect(keo(again.project).flatMap((t) => t.clips)).toHaveLength(count);
    expect(again.project.tracks.flatMap((t) => t.clips).some((c) => c.id === mine.clip)).toBe(true);
    const out = s.removeSounds(p.id);
    expect(keo(out)).toEqual([]);
    expect(out.tracks.flatMap((t) => t.clips).some((c) => c.id === mine.clip)).toBe(true);

    // One step each: take out, do again, coin, first time.
    for (let i = 0; i < 2; i++) s.undoEdit(p.id);
    expect(keo(s.get(p.id)).flatMap((t) => t.clips)).toHaveLength(count);
  }, 40_000);

  it('music already there stays; a locked Keo track is left alone; an empty timeline is refused', async () => {
    const { s, file } = studio();
    const p = s.create('T');
    await expect(s.addSounds(p.id)).rejects.toThrow(/empty/);
    const [v, m] = (await s.importFiles(p.id, [file('a.mp4'), file('song.mp3')])).added;
    s.edit(p.id, [
      { op: 'add_media', assetId: v!.id, start: 0, duration: 30 },
      { op: 'add_text', text: 'Hello', start: 3, duration: 2, animIn: 'pop' },
      { op: 'add_audio', assetId: m!.id, trackName: 'Music', start: 0, duration: 30 },
    ]);
    await s.sounds.add([file('other song pop.mp3')]);
    const r = await s.addSounds(p.id);
    expect(r.music.state).toBe('kept');
    expect(keo(r.project).map((t) => t.name)).toEqual(['Effects by Keo']);
    s.edit(p.id, [{ op: 'set_track', track: keo(r.project)[0]!.id, locked: true }]);
    await expect(s.addSounds(p.id)).rejects.toThrow(/locked/);
    expect(SoundPlanOptions.safeParse({ music: '../x' }).success).toBe(false);
  }, 40_000);
});
