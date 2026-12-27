import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { addClips, addSound, addText, beatsOf, cardsAt, cardsOf, clipOf, clipSeconds, exportSpec, motionOf, musicKeys, newReel, onBeat, parseReels, setAll, setClip, setHeard, soundsOf, starts, studioProject, totalSeconds, type Clip, type Reel, type Word } from '../mobile/src/lib/reel';
import { autoEdit, cutToBeat, dress, EditAi, momentsOf, readPick, scores, sentences, songMusic, sourceClips, STYLES, talkClips, type AutoDeps, type Glance } from '../mobile/src/lib/reelEdit';
import { cardKeys, cardPose, JOINS, LOOKS, MOVES, poseAt, poseKeys, POSE_KEYS, POSE_SIZE, readKeys, reveal, TEXT_MOVES, type Join, type Move, type TextMove } from '../mobile/src/lib/reelMotion';
import { EFFECTS, SONGS, type EffectId, type SongId } from '../mobile/src/lib/reelSounds';
import { missingFiles, openReel, readReel } from '../src/main/studio/phoneReel';
import { StudioService } from '../src/main/studio/studioService';
import { trackBeats } from '../src/shared/beats';
import { takesReels } from '../src/shared/remoteProtocol';
import { makeHarness, waitFor } from './helpers';

const video = (name: string, seconds: number, hasSound = true) => clipOf({ kind: 'video', uri: `file:///${name}.mp4`, name, seconds, hasSound });
const photo = (name = 'p') => clipOf({ kind: 'photo', uri: `file:///${name}.jpg`, name, seconds: 0, hasSound: false });
const reelOf = (...clips: Clip[]): Reel => addClips(newReel(), clips);
const said = (text: string, from = 0, each = 0.4): Word[] => text.split(' ').map((t, i) => ({ t, s: from + i * each, e: from + i * each + each - 0.05 }));
const style = (id: string) => STYLES.find((s) => s.id === id)!;
const song = async (id: SongId, volume: number) => songMusic(id, `file:///song-${id}.m4a`, volume);

describe('Movement, changes and words', () => {
  it('the straight lines the phone draws stay close to the real movement', () => {
    for (const move of Object.keys(MOVES) as Move[])
      for (const join of Object.keys(JOINS) as Join[]) {
        const m = { seconds: 2.4, move, before: join, after: join, beats: [0, 0.5, 1, 1.5, 2] };
        const keys = poseKeys(m);
        expect(keys.length % POSE_SIZE).toBe(0);
        if (!keys.length) continue;
        for (let f = 0; f <= 72; f++) {
          const t = f / 30;
          const want = poseAt(m, t);
          readKeys(keys, POSE_SIZE, t)!.forEach((v, i) => expect(Math.abs(v - want[POSE_KEYS[i]!]) / (POSE_KEYS[i] === 'turn' ? 60 : 1), `${move} ${join} ${POSE_KEYS[i]} at ${t}`).toBeLessThan(0.004));
        }
      }
    expect(poseKeys({ seconds: 3, move: 'none', before: 'cut', after: 'cut' })).toEqual([]);
  });

  it('a very short clip still fits both of its changes, and rests in between when there is room', () => {
    expect(poseAt({ seconds: 0.3, move: 'none', before: 'fade', after: 'fade' }, 0.15).light).toBeGreaterThan(0.9);
    expect(poseAt({ seconds: 2, move: 'none', before: 'whip', after: 'spin' }, 1)).toMatchObject({ zoom: 1, x: 0, turn: 0, light: 1 });
    // The picture never shows its own edge while it glides.
    for (const move of ['left', 'right', 'handheld'] as const)
      for (let t = 0; t <= 4; t += 0.1) {
        const p = poseAt({ seconds: 4, move, before: 'cut', after: 'cut' }, t);
        expect((p.zoom - 1) / 2 + 1e-9).toBeGreaterThanOrEqual(Math.max(Math.abs(p.x), Math.abs(p.y)));
      }
  });

  it('words come in and are fully there in the middle, whatever the movement', () => {
    for (const move of Object.keys(TEXT_MOVES) as TextMove[]) {
      expect(cardPose(move, 3, 1.5).alpha).toBe(1);
      expect(cardPose(move, 3, 1.5).scale).toBeCloseTo(1);
      if (move !== 'none') expect(readKeys(cardKeys(move, 3), 6, 3)![0]).toBeCloseTo(0);
    }
    expect(reveal('type', 'Hi 👋🏽', 3)!.at(-1)!.chars).toBe('Hi 👋🏽'.length);
    expect(reveal('words', 'one two', 3)!.map((x) => x.chars)).toEqual([3, 7]);
    const r = addText(reelOf(video('a', 5)), 'one two three', 1, { move: 'words' });
    const cards = cardsOf(r);
    for (let t = 1; t < 3.9; t += 0.05) expect(cardsAt(cards, t)).toHaveLength(1);
    expect(cardsAt(cards, 1.01)[0]).toMatchObject({ text: 'one two three', chars: 3, zero: 1 });
    expect(cardsAt(cards, 3)[0]!.chars).toBe(13);
  });
});

describe('Music and sounds', () => {
  it('cuts land on the beat of the song, with no drift over many clips', () => {
    let r = reelOf(...Array.from({ length: 24 }, (_, i) => video(`v${i}`, 20)));
    r = { ...r, clips: r.clips.map((c, i) => ({ ...c, to: 1.1 + (i % 5) * 0.37 })), music: songMusic('lagos', 'file:///s.m4a', 0.5) };
    const on = onBeat(r)!;
    const beat = 60 / SONGS.lagos.bpm;
    for (const s of starts(on)) expect(Math.abs(s / beat - Math.round(s / beat)) * beat).toBeLessThan(0.02);
    on.clips.forEach((c, i) => expect(Math.abs(clipSeconds(c) - clipSeconds(r.clips[i]!))).toBeLessThan(beat * 1.01));
    expect(onBeat({ ...r, music: null })).toBeNull();
    expect(onBeat({ ...r, music: { ...r.music!, song: undefined, beats: [] } as Reel['music'] })).toBeNull();
    // A photo can get longer; a video never past its end.
    const short = onBeat({ ...reelOf(video('x', 0.9), photo()), music: r.music })!;
    expect(short.clips[0]!.to).toBeLessThanOrEqual(0.9);
  });

  it('the song plays again when the video is longer, still on its beats', () => {
    const r = { ...reelOf(video('a', 80)), music: songMusic('sunrise', 's', 0.5) };
    const beats = beatsOf(r);
    expect(beats).toHaveLength(160);
    expect(beats.every((b, i) => i === 0 || Math.abs(b - beats[i - 1]! - 0.5) < 0.002)).toBe(true);
  });

  it('finds the beat of a song it does not know, and none in noise', () => {
    const rate = 8000;
    for (const bpm of [76, 97, 128, 163]) {
      const pcm = new Int16Array(rate * 40);
      const hit = (at: number, hz: number, loud: number) => {
        const o = Math.round(at * rate);
        for (let i = 0; i < 1200 && o + i < pcm.length; i++) pcm[o + i] = Math.max(-32768, Math.min(32767, pcm[o + i]! + loud * 32767 * Math.exp(-i / 300) * Math.sin((2 * Math.PI * hz * i) / rate)));
      };
      const beat = 60 / bpm;
      for (let n = 0; 0.2 + n * beat < 40; n++) {
        hit(0.2 + n * beat, 70, 0.7);
        hit(0.2 + (n + 0.5) * beat, 2100, 0.15);
      }
      const beats = trackBeats(pcm, rate).filter((b) => b > 1 && b < 39);
      expect(beats.length, `${bpm}`).toBeGreaterThan((38 / beat) * 0.9);
      // On a hit: a slow song may be followed at double time, on its half beats.
      const half = beat / 2;
      for (const b of beats) expect(Math.abs((b - 0.2) / half - Math.round((b - 0.2) / half)) * half, `${bpm} at ${b}`).toBeLessThan(0.03);
    }
    let seed = 1;
    const noise = new Int16Array(rate * 20).map(() => (seed = (seed * 48271) % 2147483647) % 8000);
    expect(trackBeats(noise, rate)).toEqual([]);
    expect(trackBeats(new Int16Array(rate * 20), rate)).toEqual([]);
  });

  it('music goes down under speech and is gone at the end', () => {
    let r: Reel = { ...reelOf(video('a', 10)), music: songMusic('morning', 's', 0.5) };
    r = setHeard(r, r.clips[0]!, { from: 0, to: 10, words: said('hello there my friend', 3) });
    const at = (t: number) => readKeys(musicKeys(r), 2, t)![0]!;
    expect(at(1)).toBeCloseTo(0.5);
    expect(at(3.5)).toBeCloseTo(0.16);
    expect(at(6)).toBeCloseTo(0.5);
    expect(at(10)).toBe(0);
    r = { ...r, music: { ...r.music!, duck: false } };
    expect(at(3.5)).toBeCloseTo(0.5);
  });

  it('every change has its own sound on the cut; the user can turn them off', () => {
    let r = setAll(reelOf(video('a', 3), video('b', 3), video('c', 3)), { join: 'whip' });
    expect(soundsOf(r).map((s) => [s.effect, s.at])).toEqual([['swipe', 2.91], ['swipe', 5.91]]);
    r = addSound({ ...r, joinSounds: false }, 'ding', 99);
    expect(soundsOf(r)).toMatchObject([{ effect: 'ding', at: 8.95 }]);
    const effects = Object.fromEntries(Object.keys(EFFECTS).map((k) => [k, `file:///${k}.wav`])) as Record<EffectId, string>;
    const spec = exportSpec(setAll(r, { look: 'warm' }), { out: 'o', effects, fonts: { outfit: 'file:///f.ttf' } });
    expect(spec.sounds).toEqual([{ uri: 'file:///ding.wav', atMs: 8950, volume: 0.8 }]);
    expect(spec.clips[0]!.look).toHaveLength(7);
    expect(spec.clips[1]!.keys.length).toBeGreaterThan(POSE_SIZE);
    // An edit saved before all this opens and is made as it was.
    const old = parseReels(JSON.stringify([reelOf(video('a', 3))]))[0]!;
    expect(exportSpec(old, { out: 'o' })).toMatchObject({ sounds: [], music: null, clips: [{ keys: [], look: [] }] });
  });
});

const glance = (o: Partial<Glance> = {}): Glance => ({ bright: 0.5, sharp: 0.05, change: 0.05, ...o });
const deps = (o: Partial<AutoDeps> = {}): AutoDeps => ({
  ai: { bestShots: async () => null, bestWords: async () => null },
  look: async (m) => ({ glances: m.map(() => glance()), sheets: ['x'] }),
  hear: async (r) => r,
  song,
  step: () => undefined,
  signal: new AbortController().signal,
  ...o,
});

describe('Keo’s own edit', () => {
  it('every style cuts on its song’s beat, from every clip, never the same moment twice', () => {
    const clips = [video('a', 30), photo(), video('b', 12), video('c', 40)];
    for (const s of STYLES.filter((x) => !x.talk)) {
      const moments = momentsOf(clips);
      const out = cutToBeat(clips, moments, scores(moments.map(() => glance())), s, 30);
      const beat = 60 / SONGS[s.song].bpm;
      let at = 0;
      for (const c of out) {
        at += clipSeconds(c);
        expect(Math.abs(at / beat - Math.round(at / beat)), `${s.id} at ${at}`).toBeLessThan(0.01);
      }
      expect(at, s.id).toBeGreaterThan(22);
      expect(at).toBeLessThan(31);
      expect(new Set(out.map((c) => c.uri)).size).toBe(4);
      for (const uri of new Set(out.filter((c) => c.kind === 'video').map((c) => c.uri))) {
        const parts = out.filter((c) => c.uri === uri);
        parts.forEach((p, i) => i && expect(p.from).toBeGreaterThanOrEqual(parts[i - 1]!.to - 1e-6));
        expect(parts.at(-1)!.to).toBeLessThanOrEqual(parts[0]!.length + 1e-6);
      }
      // In the order the user brought them.
      expect(out.map((c) => clips.findIndex((x) => x.uri === c.uri))).toEqual(out.map((c) => clips.findIndex((x) => x.uri === c.uri)).sort((a, b) => a - b));
      expect(s.joins.every((j) => j in JOINS) && s.look in LOOKS).toBe(true);
    }
  });

  it('the moments Keo’s AI chose win; dark and blurry ones lose without it', () => {
    const gl = [glance({ bright: 0.02 }), glance({ sharp: 0.001 }), glance(), glance()];
    const local = scores(gl);
    expect(Math.min(local[2]!, local[3]!)).toBeGreaterThan(Math.max(local[0]!, local[1]!));
    const chosen = scores(gl, [2, 4]);
    expect(chosen[1]!).toBeGreaterThan(chosen[3]!);
    expect(chosen[3]!).toBeGreaterThan(chosen[2]!);
  });

  it('the AI’s answer is read strictly', () => {
    expect(readPick('Sure! {"chosen":[3,3,99,"2",1.5],"title":" \\"Beach  day\\" "}', 5)).toEqual({ chosen: [3, 2], title: 'Beach day' });
    expect(readPick('{"chosen":[]}', 5)).toBeNull();
    expect(readPick('no', 5)).toBeNull();
  });

  it('makes the edit with a title, says when it had to choose alone, and starts again from the user’s clips', async () => {
    const r = reelOf(video('a', 30), video('b', 30));
    const one = await autoEdit(r, style('beat'), { seconds: 15, about: '' }, deps({ ai: { bestShots: async () => ({ chosen: [1, 2, 3], title: 'Beach day' }), bestWords: async () => null } }));
    expect(one.note).toBeNull();
    expect(one.reel.texts[0]).toMatchObject({ text: 'Beach day', start: 0, font: 'anton' });
    expect(one.reel.music).toMatchObject({ song: 'sunrise' });
    expect(totalSeconds(one.reel)).toBeCloseTo(15, 0);
    // A second style starts from the same two clips, not from the pieces.
    expect(sourceClips(one.reel).map((c) => c.id)).toEqual(r.clips.map((c) => c.id));
    const two = await autoEdit(one.reel, style('memories'), { seconds: 15, about: 'Grandma turns 80' }, deps({ ai: { bestShots: async () => Promise.reject(new Error('no internet')), bestWords: async () => null } }));
    expect(two.note).toMatch(/no internet.*sharpest/);
    expect(two.reel.texts).toMatchObject([{ text: 'Grandma turns 80', font: 'serif' }]);
    expect(two.reel.clips.every((c) => c.speed === 0.75 && c.look === 'film')).toBe(true);
    expect(sourceClips({ ...two.reel, clips: [...two.reel.clips, video('new', 5)] })).toHaveLength(3);
    const stopped = new AbortController();
    stopped.abort();
    await expect(autoEdit(r, style('beat'), { seconds: 15, about: '' }, deps({ signal: stopped.signal }))).rejects.toThrow('Stopped.');
  });

  it('talking: whole sentences, no "um", no pauses, captions on', async () => {
    let r = reelOf(video('talk', 60));
    const words = [...said('Welcome to my shop.', 1), ...said('Um, we sell shoes.', 4), ...said('Anyway the weather is bad.', 9), ...said('Come on Friday!', 20)];
    r = setHeard(r, r.clips[0]!, { from: 0, to: 60, words });
    const all = sentences(r.clips);
    expect(all.map((s) => s.text)).toEqual(['Welcome to my shop.', 'Um, we sell shoes.', 'Anyway the weather is bad.', 'Come on Friday!']);
    const clips = talkClips(r.clips, all, [2, 4], style('talk'));
    expect(clips).toHaveLength(2);
    expect(clips[0]!.from).toBeCloseTo(4.32);
    const { reel } = await autoEdit(r, style('talk'), { seconds: 15, about: '' }, deps({ ai: { bestShots: async () => null, bestWords: async () => ({ chosen: [1, 2, 4], title: 'My shop' }) } }));
    expect(reel.captions).toMatchObject({ style: 'one' });
    expect(cardsOf(reel).some((c) => c.text === 'FRIDAY!')).toBe(true);
    expect(cardsOf(reel).some((c) => c.text === 'UM,')).toBe(false);
    expect(totalSeconds(reel)).toBeLessThan(6);
    await expect(autoEdit(reelOf(video('quiet', 9)), style('talk'), { seconds: 15, about: '' }, deps())).rejects.toThrow(/did not hear anyone/);
  });

  it('a style on the user’s own cuts keeps every clip and its order', () => {
    const r = reelOf(video('a', 5), video('b', 5), photo());
    const next = dress(r, style('travel'), songMusic('lagos', 's', 0.7), { clips: null });
    expect(next.clips.map((c) => c.id)).toEqual(r.clips.map((c) => c.id));
    expect(next.clips.every((c) => c.look === 'warm')).toBe(true);
  });

  it('asks Keo Cloud with the plan’s own model and passes its message on', async () => {
    let sent: { url: string; body: { model: string; messages: Array<{ content: unknown[] }> } } | null = null;
    const ai = (r: Response) => new EditAi({ gatewayUrl: 'https://x/v1', token: async () => 't', model: (images) => (images ? 'eyes' : 'words'), fetch: async (url, init) => ((sent = { url, body: JSON.parse(String(init!.body)) }), r) });
    const ok = await ai(Response.json({ choices: [{ message: { content: '{"chosen":[1],"title":"Hi"}' } }] })).bestShots(['data:image/jpeg;base64,AA'], 3, 5, style('beat'), '');
    expect(ok).toEqual({ chosen: [1], title: 'Hi' });
    expect(sent!).toMatchObject({ url: 'https://x/v1/chat/completions', body: { model: 'eyes' } });
    expect(sent!.body.messages[0]!.content).toHaveLength(2);
    await expect(ai(Response.json({ error: { message: 'No allowance left.' } }, { status: 429 })).bestWords([], 30, '')).rejects.toThrow('No allowance left.');
  });
});

describe('Carried on in Keo Studio on the PC', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

  it('opens as a project with the same clips, times, words, captions, music and sounds', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keo-reel-'));
    dirs.push(dir);
    let r = reelOf(video('a', 10), photo(), video('b', 8));
    r = setClip(r, r.clips[2]!.id, { speed: 2 });
    r = setClip(setClip(r, r.clips[0]!.id, { join: 'whip', move: 'in', look: 'warm' }), r.clips[1]!.id, { join: 'fade' });
    r = setHeard(r, r.clips[0]!, { from: 0, to: 10, words: said('hello from my phone', 1) });
    r = addText({ ...r, captions: { style: 'bold', y: 0.7 }, music: songMusic('sunrise', 'file:///song-sunrise.m4a', 0.5) }, 'My title', 0, { font: 'bebas', move: 'rise' });
    r = addSound(r, 'ding', 5);
    const effects = Object.fromEntries(Object.keys(EFFECTS).map((k) => [k, `file:///${k}.wav`])) as Record<EffectId, string>;
    const { files, project } = studioProject(r, effects);
    expect(new Set(files.map((f) => f.name)).size).toBe(files.length);
    const note = path.join(dir, 'Phone edit.keoreel');
    fs.writeFileSync(note, JSON.stringify({ ...project, files: files.map((f) => ({ name: f.name, bytes: 4 })) }));
    const reel = readReel(note);
    expect(missingFiles(reel, dir)).toHaveLength(files.length);
    files.forEach((f, i) => fs.writeFileSync(path.join(dir, f.name), i ? 'full' : 'ha'));
    expect(missingFiles(reel, dir)).toEqual([files[0]!.name]);
    fs.writeFileSync(path.join(dir, files[0]!.name), 'full');
    expect(missingFiles(reel, dir)).toEqual([]);

    const length: Record<string, number> = { a: 10, b: 8, 'song-sunrise': 32 };
    const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };
    const studio = new StudioService({
      dir: path.join(dir, 'studio'),
      log: quiet as never,
      probe: async (f: string) => {
        const name = path.basename(f).replace('keo-edit-', '').replace(/\.\w+$/, '');
        const kind = /\.jpg$/.test(f) ? 'image' : /\.mp4$/.test(f) ? 'video' : 'audio';
        return { kind, duration: kind === 'image' ? 0 : (length[name] ?? 0.9), width: kind === 'audio' ? 0 : 1080, height: kind === 'audio' ? 0 : 1920, hasAudio: kind !== 'image' };
      },
    } as never);
    const p = await openReel(studio, reel, dir);
    const track = (name: string) => p.tracks.find((t) => t.name === name)!.clips;
    const begin = starts(r);
    const clips = track('Phone clips') as Array<Extract<(typeof p.tracks)[number]['clips'][number], { type: 'media' }>>;
    expect(clips.map((c) => [c.start, c.duration, c.speed])).toEqual(r.clips.map((c, i) => [begin[i], clipSeconds(c), c.speed]));
    expect(clips.map((c) => c.transition?.kind)).toEqual([undefined, 'whip', 'dip']);
    expect(clips[0]!.keys?.scale?.at(-1)?.value).toBeGreaterThan(1.05);
    expect(clips[0]!.color).toBeTruthy();
    expect(track('Captions').length).toBeGreaterThan(0);
    expect(p.tracks.flatMap((t) => t.clips).find((c) => c.type === 'text' && c.text === 'My title')).toMatchObject({ start: 0, animIn: 'slide-up', style: { font: 'Bebas Neue' } });
    expect(track('Music')).toMatchObject([{ start: 0, volume: 0.5 }]);
    expect(track('Effects').length).toBe(soundsOf(r).length);
    // Nothing from outside its own folder can be named.
    fs.writeFileSync(note, JSON.stringify({ ...project, files: [{ name: '..\\secret.txt', bytes: 1 }] }));
    expect(() => readReel(note)).toThrow(/could not read/);
  });

  it('waits for clips still on their way, leaves the open project open, and says where the edit is', async () => {
    const h = makeHarness();
    try {
      const dir = path.join(h.dir, 'from-phone');
      fs.mkdirSync(dir);
      const { studio, conversations } = h.services;
      (studio as unknown as { probeFile: unknown }).probeFile = async () => ({ kind: 'video', duration: 6, width: 1080, height: 1920, hasAudio: true });
      const mine = studio.create('My film').id;
      const { files, project } = studioProject(reelOf(video('a', 6)), {});
      const note = path.join(dir, 'Phone edit.keoreel');
      fs.writeFileSync(note, JSON.stringify({ ...project, files: files.map((f) => ({ name: f.name, bytes: 8 })) }));
      // Half of the clip is here so far.
      fs.writeFileSync(path.join(dir, files[0]!.name), 'half');
      const open = (h.services as unknown as { openPhoneReel: (f: object) => Promise<void> }).openPhoneReel.bind(h.services);
      const done = open({ name: 'Phone edit.keoreel', path: note, from: 'My phone' });
      await new Promise((r) => setTimeout(r, 200));
      expect(studio.list()).toHaveLength(1);
      fs.writeFileSync(path.join(dir, files[0]!.name), 'complete');
      await done;
      expect(studio.list()).toHaveLength(2);
      expect(studio.current).toBe(mine);
      const said = () => conversations.messages(conversations.list().find((c) => c.title === 'From your phone')!.id).map((m) => m.content);
      expect(said().at(-1)).toMatch(/It is open in Keo Studio/);
      // A broken one is said, not hidden.
      fs.writeFileSync(note, '{"v":9}');
      await open({ name: 'Phone edit.keoreel', path: note, from: 'My phone' });
      await waitFor(() => /could not be opened/.test(said().at(-1)!));
      expect(studio.list()).toHaveLength(2);
    } finally {
      await h.close();
    }
  });

  it('only a PC new enough is offered an edit', () => {
    expect(takesReels({ kind: 'desktop', appVersion: '1.30.0' })).toBe(false);
    expect(takesReels({ kind: 'desktop', appVersion: '1.31.0-beta.1' })).toBe(true);
    expect(takesReels({ kind: 'desktop', appVersion: '1.31.0' })).toBe(true);
  });

  it('movement with changes on both sides is only sent as movement', () => {
    const r = setAll(reelOf(video('a', 4), video('b', 4)), { join: 'zoom', move: 'none' });
    expect(motionOf(r, 0).length).toBeGreaterThan(0);
    expect(studioProject(r, {}).project.clips[0]!.keys).toEqual([]);
  });
});
