import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { projectDuration, timelineWords, type MediaClip, type Project, type RenderJob } from '../src/shared/studio';
import type { PeopleSample } from '../src/shared/studioClipFrame';
import { ClipOptions, type ClipJob } from '../src/shared/studioClips';
import { aacRange } from '../src/main/studio/audioTrack';
import { wavOf } from '../src/main/studio/captions';
import { recentVideos, watchDownloads } from '../src/main/studio/downloadWatch';
import { ClipStudio, type ClipStudioDeps } from '../src/main/studio/clipStudio';
import { Mp4Reader, Mp4Writer } from '../src/main/studio/mp4';
import { StudioService } from '../src/main/studio/studioService';
import { speechLike } from './fakeSpeechSound';
import { tempDir } from './helpers';

const log = { info: () => undefined, warn: () => undefined };
const AVCC = Buffer.from([1, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xc0, 0x1e, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80]);
const PNG = Buffer.from('iVBORw0KGgo=', 'base64');
const RATE = 1000; // a low rate keeps the made-up sound small

interface World {
  seconds?: number;
  talk?: boolean;
  hear?: (n: number) => void;
  ask?: ClipStudioDeps['ask'];
  burned?: boolean;
  people?: (t: number) => PeopleSample['people'];
  noTranscriber?: boolean;
  dir?: string;
}

/** A Studio with a made-up render window: a 25-minute talk (a sentence every 5 s), one person at the left. */
function world(w: World = {}) {
  const dir = w.dir ?? tempDir('keo-clips-');
  const seconds = w.seconds ?? 1500;
  const jobs: RenderJob[] = [];
  const heardPieces: number[] = [];
  const asks: string[] = [];
  const downloads = path.join(dir, 'Long videos');
  let pieces = 0;
  let fact = 0;
  const studio: StudioService = new StudioService({
    dir: path.join(dir, 'studio'),
    log: log as never,
    exportsDir: () => path.join(dir, 'Videos'),
    changed: () => undefined,
    composeMusic: async (f) => fs.writeFileSync(f, 'music'),
    probe: async () => ({ kind: 'video', duration: seconds, width: 1920, height: 1080, hasAudio: true }),
    sendJob: (jobId, job) =>
      setTimeout(() => {
        jobs.push(job);
        if (job.kind === 'asset_audio') {
          const from = job.from ?? 0;
          const to = job.to ?? seconds;
          const voiced: Array<[number, number]> = [];
          if (w.talk !== false) for (let t = Math.floor(from / 5) * 5; t < to; t += 5) voiced.push([t - from + 0.2, t - from + 4.2]);
          const s = speechLike(to - from, voiced, RATE);
          return studio.jobDone(jobId, { wavBase64: wavOf(s, RATE).toString('base64'), seconds: to - from }, null);
        }
        if (job.kind === 'people') return studio.jobDone(jobId, job.times.map((t, i): PeopleSample => ({ t, sig: Array.from({ length: 64 }, (_, k) => (k === 3 ? 1 : 0)), people: i % 2 ? null : w.people ? w.people(t) : [{ x0: 0.2, x1: 0.4, y0: 0.2, y1: 1, head: 0.3, size: 0.15 }] })), null);
        if (job.kind === 'frames') return studio.jobDone(jobId, job.times.map((time) => ({ time, pngBase64: PNG.toString('base64') })), null);
        if (job.kind === 'export') {
          studio.beginExport(job.exportId, job.projectId, { width: 1080, height: 1920, codec: 'h264', avcC: AVCC }, null);
          for (let i = 0; i < 5; i++) studio.exportChunk(job.exportId, 'video', Buffer.alloc(40, i), (i * 1e6) / 30, 1e6 / 30, i === 0);
          return studio.jobDone(jobId, studio.endExport(job.exportId), null);
        }
        studio.jobDone(jobId, null, null);
      }, 0),
  });
  const changes: ClipJob[] = [];
  const clips = new ClipStudio({
    dir: path.join(dir, 'studio', 'clips'),
    studio,
    log,
    retryDelayMs: 1,
    downloadsDir: () => downloads,
    changed: (j) => changes.push(j),
    transcriber: () =>
      w.noTranscriber
        ? null
        : {
            destination: 'the test listener',
            timed: async (wav) => {
              w.hear?.(++pieces);
              const s = (wav.length - 44) / 2 / RATE;
              heardPieces.push(s);
              const words: Array<{ text: string; start: number; end: number }> = [];
              for (let t = 0; t + 3.9 < s + 0.5; t += 5) {
                const n = ++fact;
                ['Fact', `f${n}`, 'really', 'changed', `everything${n}.`].forEach((text, i) => words.push({ text, start: t + i * 0.75, end: t + i * 0.75 + 0.7 }));
              }
              return { text: words.map((x) => x.text).join(' '), words };
            },
          },
    ask: async (system, user, max, signal) => {
      asks.push(user);
      if (w.ask) return w.ask(system, user, max, signal);
      // Asked again, it looks past the moments already taken, like a model that reads the note.
      const first = Number(/\n(\d+) \[/.exec(user)![1]) + (user.startsWith('Already') ? 12 : 0);
      return JSON.stringify({ clips: [0, 30, 60].map((k, i) => ({ from: first + k, to: first + k + 8, title: `Moment ${first + k}`, hook: 'Nobody told me this', why: 'A surprise', hook_score: 9 - i, value: 8, feeling: 7, whole: 9 })) });
    },
    captionsInPicture: async () => ({ found: !!w.burned, where: null, sample: null }),
  });
  const file = path.join(dir, 'My podcast.webm');
  if (!fs.existsSync(file)) fs.writeFileSync(file, 'x');
  const settled = async (id: string) => {
    for (let k = 0; k < 1500; k++) {
      const j = clips.get(id);
      if (!['listening', 'choosing', 'making'].includes(j.state) && clips.busy() !== id && !j.clips.some((c) => c.exporting)) return j;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('still running');
  };
  return { dir, studio, clips, jobs, heardPieces, asks, changes, file, settled };
}
const media = (p: Project) => p.tracks.find((t) => t.kind === 'video')!.clips as MediaClip[];

describe('clips from a long video', () => {
  it('listens in stretches, chooses, and makes edited vertical clips of their own', async () => {
    const w = world();
    const j = await w.clips.add(w.file);
    expect(j).toMatchObject({ name: 'My podcast', seconds: 1500, state: 'new' });
    // The long video itself is never listed as a project.
    expect(w.studio.list()).toEqual([]);
    w.clips.run(j.id, ClipOptions.parse({ count: 3, hook: true, opening: false }));
    const done = await w.settled(j.id);
    expect(done.state).toBe('ready');
    expect(done.heard).toBe(1500);
    // Never the whole sound at once, and never more than two minutes sent in one go.
    const sound = w.jobs.filter((x): x is Extract<RenderJob, { kind: 'asset_audio' }> => x.kind === 'asset_audio');
    expect(sound.every((x) => x.to! - x.from! <= 600)).toBe(true);
    expect(Math.max(...w.heardPieces)).toBeLessThanOrEqual(121);
    expect(done.clips).toHaveLength(3);
    const c = done.clips[0]!;
    expect(c).toMatchObject({ state: 'ready', hook: 'Nobody told me this' });
    const p = w.studio.get(c.projectId!);
    expect([p.width, p.height, p.loudness, p.clipOf]).toEqual([1080, 1920, 'social', j.id]);
    // Pauses are cut: shorter than the moment, in several parts, with no gaps between them.
    expect(projectDuration(p)).toBeLessThan(c.to - c.from - 3);
    const parts = media(p);
    // Nothing outlasts the picture (no black frame at the end).
    expect(projectDuration(p)).toBeCloseTo(parts.at(-1)!.start + parts.at(-1)!.duration, 2);
    expect(parts.length).toBeGreaterThan(3);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.start).toBeCloseTo(parts[i - 1]!.start + parts[i - 1]!.duration, 2);
    // Framed on the person at the left: the picture sits to the right of the middle.
    expect(parts.every((m) => m.fit === 'cover' && m.transform.x > 0.9)).toBe(true);
    expect(parts.some((m) => m.zooms?.length)).toBe(true);
    // Captions of what is said, and the opening line.
    const texts = p.tracks.filter((t) => t.kind === 'text').flatMap((t) => t.clips.map((x) => (x.type === 'text' ? x.text : '')));
    expect(texts).toContain('Nobody told me this');
    expect(texts.length).toBeGreaterThan(5);
    // Only the words around it travel with the clip.
    expect(p.assets[0]!.words!.length).toBeLessThan(400);
    expect(w.clips.coverOf(j.id, c.id)).toBe(PNG.toString('base64'));
    expect(w.studio.canUndo(p.id).undo).toBe(false);
    // Clips are listed with their video, so the page can keep them out of the projects.
    expect(w.studio.list().every((x) => x.clipOf === j.id)).toBe(true);
    // Running again finds other moments without listening again.
    const heard = w.heardPieces.length;
    w.clips.run(j.id, ClipOptions.parse({ count: 2 }));
    const more = await w.settled(j.id);
    expect(w.heardPieces.length).toBe(heard);
    expect(more.clips.length).toBeGreaterThan(3);
    // Deleting takes the clips and the hidden project with it, never the user's video.
    w.clips.delete(j.id);
    expect(w.clips.list()).toEqual([]);
    expect(fs.readdirSync(path.join(w.dir, 'studio')).filter((f) => f.startsWith('pr_'))).toEqual([]);
    expect(fs.existsSync(w.file)).toBe(true);
  }, 60_000);

  it('cuts the parts the user marks, and listens only there', async () => {
    const w = world({ ask: async () => '{"clips":[{"n":1,"title":"The price","hook":"What it really costs"}]}' });
    const j = await w.clips.add(w.file);
    const o = ClipOptions.parse({ mode: 'ranges', opening: false, ranges: [{ from: 600, to: 640 }, { from: 900, to: 930 }], tighten: false, zooms: false });
    expect(w.clips.toHear(j.id, o)).toBe(90);
    w.clips.run(j.id, o);
    const done = await w.settled(j.id);
    expect(done.heard).toBeLessThanOrEqual(91);
    // As marked, moved only to the sentence edges beside them.
    expect(done.clips.every((c, i) => Math.abs(c.from - [600, 900][i]!) <= 2 && Math.abs(c.to - [640, 930][i]!) <= 2)).toBe(true);
    expect(done.clips[0]).toMatchObject({ title: 'The price', hook: 'What it really costs' });
    expect(done.clips[1]!.title).toMatch(/^Fact/);
    const p = w.studio.get(done.clips[0]!.projectId!);
    expect(media(p)).toHaveLength(1);
    expect(projectDuration(p)).toBeCloseTo(done.clips[0]!.to - done.clips[0]!.from, 1);
  }, 60_000);

  it('a used-up allowance pauses it, keeps what was heard, and it carries on later', async () => {
    let limited = true;
    const w = world({
      hear: (n) => {
        if (limited && n > 5) throw Object.assign(new Error('You’ve used today’s Keo’s voice allowance in the Free plan. It resets at midnight UTC — or upgrade for more.'), { status: 429, code: 'feature_limit' });
      },
    });
    const j = await w.clips.add(w.file);
    w.clips.run(j.id, ClipOptions.parse({ count: 2 }));
    const paused = await w.settled(j.id);
    expect(paused.state).toBe('paused');
    expect(paused.message).toMatch(/allowance.*still to be heard/);
    expect(paused.heard).toBeGreaterThan(300);
    expect(paused.heard).toBeLessThan(900);
    // Clips from what was heard, right away.
    w.clips.useHeard(j.id);
    const some = await w.settled(j.id);
    expect(some.state).toBe('ready');
    expect(some.clips.length).toBeGreaterThan(0);
    // The next day only the rest is listened to.
    limited = false;
    const before = w.heardPieces.reduce((a, b) => a + b, 0);
    w.clips.run(j.id, ClipOptions.parse({ count: 2 }));
    const done = await w.settled(j.id);
    expect(done.heard).toBe(1500);
    expect(w.heardPieces.reduce((a, b) => a + b, 0) - before).toBeLessThan(1500 - paused.heard + 30);
  }, 60_000);

  it('says so when nothing matches, and picks by simple signs when the AI cannot answer', async () => {
    const none = world({ ask: async () => '{"clips":[]}' });
    const a = await none.clips.add(none.file);
    none.clips.run(a.id, ClipOptions.parse({ mode: 'describe', describe: 'the part about whales' }));
    const r = await none.settled(a.id);
    expect(r.state).toBe('failed');
    expect(r.message).toContain('the part about whales');
    const down = world({ ask: async () => Promise.reject(new Error('the service is down')) });
    const b = await down.clips.add(down.file);
    down.clips.run(b.id, ClipOptions.parse({ count: 2 }));
    const s = await down.settled(b.id);
    expect(s).toMatchObject({ state: 'ready', chosenBy: 'rules' });
    expect(s.message).toMatch(/AI could not choose/);
  }, 60_000);

  it('no second set of captions over ones already in the picture, unless asked', async () => {
    const w = world({ burned: true });
    const j = await w.clips.add(w.file);
    w.clips.run(j.id, ClipOptions.parse({ count: 1, hook: false }));
    const done = await w.settled(j.id);
    const c = done.clips[0]!;
    expect(c.note).toMatch(/already has captions/);
    expect(w.studio.get(c.projectId!).tracks.some((t) => t.name === 'Captions')).toBe(false);
    w.clips.remake(j.id, c.id, { options: { captionsAnyway: true } });
    const again = await w.settled(j.id);
    expect(w.studio.get(again.clips[0]!.projectId!).tracks.some((t) => t.name === 'Captions')).toBe(true);
    // The clip's earlier project is gone, and the job keeps its own options.
    expect(fs.existsSync(path.join(w.dir, 'studio', `${c.projectId}.json`))).toBe(false);
    expect(again.options.captionsAnyway).toBe(false);
  }, 60_000);

  it('speeds a clip up with its captions still in time, and shows everything where no one is', async () => {
    const w = world({ people: () => [] });
    const j = await w.clips.add(w.file);
    w.clips.run(j.id, ClipOptions.parse({ mode: 'ranges', ranges: [{ from: 100, to: 140 }], speed: 1.25, tighten: true }));
    const done = await w.settled(j.id);
    const p = w.studio.get(done.clips[0]!.projectId!);
    const parts = media(p);
    expect(parts.every((m) => Math.abs(m.speed - 1.25) < 0.001 && m.fit === 'contain' && m.backdrop === 'blur' && !m.zooms?.length)).toBe(true);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.start).toBeCloseTo(parts[i - 1]!.start + parts[i - 1]!.duration, 2);
    const caps = p.tracks.find((t) => t.name === 'Captions')!.clips;
    const said = timelineWords(p);
    expect(caps[0]!.start).toBeCloseTo(said[0]!.start, 1);
    expect(caps.at(-1)!.start + caps.at(-1)!.duration).toBeLessThanOrEqual(projectDuration(p) + 0.05);
  }, 60_000);

  it('the user’s caption file means nothing is listened to', async () => {
    const w = world({ noTranscriber: true });
    const j = await w.clips.add(w.file);
    const o = ClipOptions.parse({ count: 1 });
    w.clips.run(j.id, o);
    expect((await w.settled(j.id)).message).toMatch(/Sign in to your Keo account/);
    const t = (s: number) => new Date(s * 1000).toISOString().slice(11, 23).replace('.', ',');
    w.clips.useCaptions(j.id, Array.from({ length: 200 }, (_, i) => `${i + 1}\n${t(i * 5)} --> ${t(i * 5 + 4)}\nThis is spoken line number ${i}.`).join('\n\n'));
    expect(w.clips.toHear(j.id, o)).toBe(0);
    w.clips.run(j.id, o);
    const done = await w.settled(j.id);
    expect(done).toMatchObject({ state: 'ready', ownCaptions: true });
    expect(w.heardPieces).toEqual([]);
  }, 60_000);

  it('exports all of them, and stopping or restarting never loses a clip', async () => {
    const w = world();
    const j = await w.clips.add(w.file);
    w.clips.run(j.id, ClipOptions.parse({ count: 2 }));
    const done = await w.settled(j.id);
    w.clips.exportClips(j.id, done.clips.map((c) => c.id));
    const out = await w.settled(j.id);
    expect(out.clips.every((c) => c.file && fs.existsSync(c.file))).toBe(true);
    // Stopped while making: what is there stays, the rest waits.
    w.clips.run(j.id, ClipOptions.parse({ count: 3 }));
    for (let k = 0; k < 500 && w.clips.get(j.id).state !== 'making'; k++) await new Promise((r) => setTimeout(r, 2));
    w.clips.stop(j.id);
    const stopped = await w.settled(j.id);
    expect(stopped.state).toBe('paused');
    expect(stopped.clips.slice(0, 2).every((c) => c.state === 'ready')).toBe(true);
    expect(stopped.clips.some((c) => c.state === 'making')).toBe(false);
    // As if Keo was closed in the middle.
    const f = path.join(w.dir, 'studio', 'clips', `${j.id}.json`);
    fs.writeFileSync(f, JSON.stringify({ ...stopped, state: 'making', clips: stopped.clips.map((c) => (c.state === 'waiting' ? { ...c, state: 'making' } : c)) }));
    const again = world({ dir: w.dir });
    expect(again.clips.get(j.id)).toMatchObject({ state: 'paused', message: expect.stringContaining('closed') });
    if (stopped.clips.some((c) => c.state === 'waiting')) {
      again.clips.resume(j.id);
      expect((await again.settled(j.id)).clips.every((c) => c.state === 'ready')).toBe(true);
    }
  }, 60_000);
});

describe('openings, action and clips deleted in the editor', () => {
  it('opens on the strongest line, then starts from the beginning with everything in time', async () => {
    const w = world({
      ask: async (_s, user) => {
        const first = Number(/\n(\d+) \[/.exec(user)![1]);
        return JSON.stringify({ clips: [{ from: first, to: first + 7, best_line: first + 5, title: 'T', hook: 'H', why: 'W' }] });
      },
    });
    const j = await w.clips.add(w.file);
    w.clips.run(j.id, ClipOptions.parse({ count: 1 }));
    const c = (await w.settled(j.id)).clips[0]!;
    expect(c.teaser).toBeDefined();
    const p = w.studio.get(c.projectId!);
    const parts = media(p);
    // The first seconds are the best line's; the clip's own start follows, with a flash and a whoosh.
    expect(parts[0]!.start).toBe(0);
    expect(parts[0]!.in).toBeGreaterThanOrEqual(c.teaser!.from - 0.01);
    expect(parts[0]!.zooms!.at(-1)!.scale).toBeGreaterThan(1.1);
    const opening = parts.findIndex((m) => m.transition?.kind === 'flash');
    expect(opening).toBeGreaterThan(0);
    expect(parts[opening]!.in).toBeCloseTo(c.from, 1);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.start).toBeCloseTo(parts[i - 1]!.start + parts[i - 1]!.duration, 2);
    expect(p.tracks.find((t) => t.name === 'Effects')!.clips).toHaveLength(1);
    // No headline unless asked for; captions at the clip size, none running over the cut.
    expect(p.tracks.some((t) => t.name === 'Hook')).toBe(false);
    const at = parts[opening]!.start;
    const caps = p.tracks.find((t) => t.name === 'Captions')!.clips;
    expect(caps.every((x) => x.type === 'text' && x.style.sizePct < 4.4)).toBe(true);
    expect(caps.some((x) => x.start < at - 0.01 && x.start + x.duration > at + 0.01)).toBe(false);
    expect(caps[0]!.start).toBeLessThan(1);
    // Without it, the clip starts at its start.
    w.clips.remake(j.id, c.id, { options: { opening: false } });
    const plain = w.studio.get((await w.settled(j.id)).clips[0]!.projectId!);
    expect(media(plain)[0]!.in).toBeCloseTo(c.from, 1);
  }, 60_000);

  it('gets Keo’s sound effects, on tracks of their own, unless they are switched off', async () => {
    const w = world();
    const j = await w.clips.add(w.file);
    const o = ClipOptions.parse({ mode: 'ranges', ranges: [{ from: 60, to: 90 }], music: true });
    w.clips.run(j.id, o);
    const c = (await w.settled(j.id)).clips[0]!;
    const p = w.studio.get(c.projectId!);
    const fx = p.tracks.filter((t) => /^Effects by Keo/.test(t.name)).flatMap((t) => t.clips);
    expect(fx.length).toBeGreaterThan(0);
    expect(Math.max(...fx.map((x) => x.start + x.duration))).toBeLessThanOrEqual(Math.max(...media(p).map((x) => x.start + x.duration)) + 0.01);
    // Music composed for it, as long as the clip.
    const music = p.tracks.find((t) => t.name === 'Music by Keo')!.clips;
    expect(music).toHaveLength(1);
    expect(music[0]!.start).toBe(0);
    expect(p.assets.some((a) => / by Keo$/.test(a.name))).toBe(true);
    expect(w.studio.canUndo(p.id).undo).toBe(false);
    w.clips.remake(j.id, c.id, { options: { sounds: false, music: false } });
    const plain = w.studio.get((await w.settled(j.id)).clips[0]!.projectId!);
    expect(plain.tracks.some((t) => /by Keo/.test(t.name))).toBe(false);
  }, 60_000);

  it('opens on the AI’s exact words, cut out of a longer sentence', async () => {
    const w = world({
      ask: async (_s, user) => {
        const first = Number(/\n(\d+) \[/.exec(user)![1]);
        const said = new RegExp(`\\n${first + 4} \\[[^\\]]*\\](?: \\(loud\\))? (.*)`).exec(user)![1]!.split(' ');
        return JSON.stringify({ clips: [{ from: first, to: first + 7, open_with: said.slice(1, 4).join(' '), title: 'T', hook: 'H', why: 'W' }] });
      },
    });
    const j = await w.clips.add(w.file);
    w.clips.run(j.id, ClipOptions.parse({ count: 1 }));
    const c = (await w.settled(j.id)).clips[0]!;
    expect(c.teaser).toBeUndefined();
    const parts = media(w.studio.get(c.projectId!));
    expect(parts.some((m) => m.transition?.kind === 'flash')).toBe(true);
    expect(parts[0]!.in).toBeGreaterThan(c.from + 15);
    expect(parts[0]!.duration).toBeLessThan(2.6);
  }, 60_000);

  it('a quick look listens only to the liveliest parts, and to others the next time', async () => {
    const w = world({ seconds: 3600 });
    const j = await w.clips.add(w.file);
    const o = ClipOptions.parse({ quick: 288 });
    w.clips.run(j.id, o);
    const done = await w.settled(j.id);
    expect(done.state).toBe('ready');
    expect(done.heard).toBeGreaterThan(200);
    expect(done.heard).toBeLessThanOrEqual(290);
    expect(done.clips.length).toBeGreaterThanOrEqual(2);
    expect(w.heardPieces.reduce((a, b) => a + b, 0)).toBeLessThan(300);
    w.clips.run(j.id, o);
    const again = await w.settled(j.id);
    expect(again.heard).toBeGreaterThan(done.heard + 200);
    expect(again.clips.length).toBeGreaterThan(done.clips.length);
  }, 60_000);

  it('a quick look that meets the end of the allowance still makes clips of what it heard', async () => {
    const w = world({
      seconds: 3600,
      hear: (n) => {
        if (n > 2) throw Object.assign(new Error('You’ve used today’s listening allowance.'), { code: 'feature_limit' });
      },
    });
    const j = await w.clips.add(w.file);
    w.clips.run(j.id, ClipOptions.parse({ quick: 288 }));
    const done = await w.settled(j.id);
    expect(done.state).toBe('ready');
    expect(done.clips.length).toBeGreaterThan(0);
  }, 60_000);

  it('action scenes: found without listening, then only those parts are heard; no pauses cut', async () => {
    const w = world({ seconds: 900, ask: async () => '{"clips":[]}' });
    const j = await w.clips.add(w.file);
    const o = ClipOptions.parse({ mode: 'action', count: 2 });
    expect(w.clips.toHear(j.id, o)).toBe(48);
    w.clips.run(j.id, o);
    const done = await w.settled(j.id);
    expect(done).toMatchObject({ state: 'ready', chosenBy: 'sound' });
    expect(done.clips).toHaveLength(2);
    expect(done.heard).toBeLessThan(80);
    const p = w.studio.get(done.clips[0]!.projectId!);
    expect(media(p).every((m) => m.fit === 'cover' && m.color)).toBe(true);
    expect(projectDuration(p)).toBeGreaterThanOrEqual(done.clips[0]!.to - done.clips[0]!.from - 0.1);
    // Nobody to listen: the scenes are made all the same, without captions, and it says so.
    const deaf = world({ seconds: 900, noTranscriber: true });
    const k = await deaf.clips.add(deaf.file);
    deaf.clips.run(k.id, o);
    const quiet = await deaf.settled(k.id);
    expect(quiet.state).toBe('ready');
    expect(quiet.message).toMatch(/No captions/);
  }, 60_000);

  it('a clip whose project is gone can be made again', async () => {
    const w = world();
    const j = await w.clips.add(w.file);
    w.clips.run(j.id, ClipOptions.parse({ mode: 'ranges', ranges: [{ from: 60, to: 90 }, { from: 200, to: 230 }] }));
    const [a, b] = (await w.settled(j.id)).clips;
    w.studio.delete(a!.projectId!);
    const lost = w.clips.get(j.id).clips[0]!;
    expect(lost).toMatchObject({ state: 'failed', error: expect.stringContaining('deleted') });
    w.clips.remake(j.id, lost.id, {});
    expect((await w.settled(j.id)).clips[0]).toMatchObject({ state: 'ready' });
    // Deleted by the user in Studio: it leaves the list.
    w.studio.delete(b!.projectId!);
    w.clips.projectGone(j.id, b!.projectId!);
    expect(w.clips.get(j.id).clips).toHaveLength(1);
  }, 60_000);

  it('sees a finished download, not files that were there or are still coming', async () => {
    const dir = tempDir('keo-downloads-');
    fs.writeFileSync(path.join(dir, 'old.mp4'), Buffer.alloc(80_000));
    const got: string[] = [];
    const stop = watchDownloads(dir, (f) => got.push(f.name), { everyMs: 15 });
    fs.writeFileSync(path.join(dir, 'new.mp4'), Buffer.alloc(80_000));
    fs.writeFileSync(path.join(dir, 'new.mp4.part'), 'x');
    fs.writeFileSync(path.join(dir, 'notes.txt'), Buffer.alloc(80_000));
    await new Promise((r) => setTimeout(r, 120));
    expect(got).toEqual([]);
    fs.rmSync(path.join(dir, 'new.mp4.part'));
    await vi.waitFor(() => expect(got).toHaveLength(1), 8000);
    expect(got).toEqual(['new.mp4']);
    // The next one is seen too, and each only once.
    fs.writeFileSync(path.join(dir, 'next.mov'), Buffer.alloc(90_000));
    await vi.waitFor(() => expect(got).toHaveLength(2), 8000);
    expect(got).toEqual(['new.mp4', 'next.mov']);
    stop();
    fs.mkdirSync(path.join(dir, 'inside.mp4'));
    fs.utimesSync(path.join(dir, 'old.mp4'), new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
    expect(recentVideos([dir, dir, path.join(dir, 'gone')]).map((f) => f.name)[0]).toBe('old.mp4');
    expect(recentVideos([dir])).toHaveLength(3);
  });
});

describe('videos from links', () => {
  const answer = (body: Buffer | string, headers: Record<string, string>, url = 'https://files.example.com/a') => {
    const r = new Response(typeof body === 'string' ? body : new Uint8Array(body), { status: 200, headers });
    Object.defineProperty(r, 'url', { value: url });
    return r;
  };
  it('downloads a shared file with its own name, and explains what does not work', async () => {
    const w = world();
    const asked: string[] = [];
    let give = answer(Buffer.alloc(3000), { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="Sunday: talk.webm"', 'content-length': '3000' });
    (w.clips as unknown as { d: ClipStudioDeps }).d.fetch = (async (u: string) => {
      asked.push(String(u));
      return give;
    }) as never;
    const j = await w.clips.addLink('https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view', () => undefined);
    expect(asked[0]).toContain('1AbCdEfGhIjKlMn');
    expect(path.basename(j.file)).toBe('Sunday talk.webm');
    expect(fs.statSync(j.file).size).toBe(3000);
    give = answer('<html>sign in</html>', { 'content-type': 'text/html' });
    await expect(w.clips.addLink('https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view', () => undefined)).rejects.toThrow(/Anyone with the link/);
    give = answer(Buffer.alloc(10), { 'content-type': 'video/mp4' }, 'https://192.168.1.4/a.mp4');
    await expect(w.clips.addLink('https://files.example.com/a.mp4', () => undefined)).rejects.toThrow(/private network/);
    // The Internet Archive: its page is asked which files it has, the best fair one is taken.
    const metadata = new Response(JSON.stringify({ files: [{ name: 'film.ogv', size: '9' }, { name: 'film_512kb.mp4', size: '200' }, { name: 'film best.mp4', size: '900' }, { name: 'huge.mp4', size: '9000000000' }] }));
    (w.clips as unknown as { d: ClipStudioDeps }).d.fetch = (async (u: string) => {
      asked.push(String(u));
      return String(u).includes('/metadata/') ? metadata : answer(Buffer.alloc(2000), { 'content-type': 'video/mp4' }, 'https://ia800.us.archive.org/film%20best.webm');
    }) as never;
    await w.clips.addLink('https://archive.org/details/old_film', () => undefined);
    expect(asked.at(-1)).toBe('https://archive.org/download/old_film/film%20best.mp4');
    await expect(w.clips.addLink('https://www.youtube.com/watch?v=abc', () => undefined)).rejects.toThrow(/does not let apps download/);
    // An ordinary page with a video in it: that file is fetched, named after the page. Never another site's, never twice.
    const pages: Record<string, () => Response> = {
      'https://news.example.com/story': () => answer('<title>Big match</title><video src="/v/77.webm"></video>', { 'content-type': 'text/html; charset=utf-8' }, 'https://news.example.com/story'),
      'https://news.example.com/v/77.webm': () => answer(Buffer.alloc(900), { 'content-type': 'video/webm' }, 'https://news.example.com/v/77.webm'),
      'https://news.example.com/empty': () => answer('<p>hello</p>', { 'content-type': 'text/html' }, 'https://news.example.com/empty'),
      'https://sho.rt/x': () => answer('<video src="https://a.com/a.mp4"></video>', { 'content-type': 'text/html' }, 'https://www.youtube.com/watch?v=abc'),
      'https://news.example.com/loop': () => answer('<video src="/loop.mp4"></video>', { 'content-type': 'text/html' }, 'https://news.example.com/loop'),
      'https://news.example.com/loop.mp4': () => answer('<video src="/loop.mp4"></video>', { 'content-type': 'text/html' }, 'https://news.example.com/loop.mp4'),
    };
    (w.clips as unknown as { d: ClipStudioDeps }).d.fetch = (async (u: string) => pages[String(u)]!()) as never;
    expect(path.basename((await w.clips.addLink('https://news.example.com/story', () => undefined)).file)).toBe('Big match.webm');
    await expect(w.clips.addLink('https://news.example.com/empty', () => undefined)).rejects.toThrow(/no video file on that page/);
    await expect(w.clips.addLink('https://news.example.com/loop', () => undefined)).rejects.toThrow(/no video file/);
    await expect(w.clips.addLink('https://sho.rt/x', () => undefined)).rejects.toThrow(/YouTube/);
    await expect(w.clips.addLink('https://localhost/a.mp4', () => undefined)).rejects.toThrow(/private network/);
  });
});

describe('a long video’s sound, a stretch at a time', () => {
  it('gives only the packets of that stretch and when they start', () => {
    const file = path.join(tempDir('keo-range-'), 'long.mp4');
    const v = new Mp4Writer(file, { width: 64, height: 64, avcC: AVCC }, { codec: 'aac', sampleRate: 44100, channels: 2, config: Buffer.from([0x12, 0x10]) });
    for (let i = 0; i < 100; i++) {
      v.writeVideo(Buffer.alloc(50, i), i * 1e6, 1e6, true);
      v.writeAudio(Buffer.alloc(30, i), i * 1e6, 1e6);
    }
    v.finish();
    const r = Mp4Reader.open(file)!;
    const part = aacRange(r, 40.5, 43)!;
    expect(part.start).toBeCloseTo(40, 2);
    expect(part.data.length).toBe(3 * 37);
    expect(part.data[7]).toBe(40);
    expect(aacRange(r, 500, 501)?.data.length ?? 0).toBeLessThanOrEqual(37);
    r.close();
  });
});
