import fs from 'node:fs';
import path from 'node:path';
import { ClipOptions } from '../../shared/studioClips';
import { isKeoSoundTrack } from '../../shared/studioSoundPlan';
import type { ClipStudio } from './clipStudio';
import { Mp4Reader, Mp4Writer } from './mp4';
import type { StudioService } from './studioService';

/**
 * Smoke only: clipping on a real 17-minute video, with the real decoder, person finder and encoder
 * (nothing is listened to and no AI is asked beyond the test provider). The long video is a
 * five-second one repeated without encoding it again, with one red part at 16:40 whose tone starts
 * two seconds in — so a clip cut a moment too early or late shows.
 */
export async function clipsSmoke(studio: StudioService, clips: ClipStudio, dir: string, media: { pic: string; tone: string }): Promise<Record<string, unknown>> {
  const RED = 1000;
  const src = studio.create('Clips smoke source', 'landscape');
  const [pic, tone] = (await studio.importFiles(src.id, [media.pic, media.tone])).added;
  studio.edit(src.id, [
    { op: 'set_project', width: 640, height: 360 },
    { op: 'add_media', assetId: pic!.id, start: 0, duration: 10 },
    { op: 'add_audio', assetId: tone!.id, start: 0, duration: 2 },
    { op: 'add_audio', assetId: tone!.id, start: 7, duration: 2 },
    { op: 'add_shape', shape: 'rect', start: 5, duration: 5, style: { width: 1.3, height: 1.3, radius: 0, fill: '#FF0000' } },
  ]);
  const short = await studio.exportVideo(src.id);
  const r = Mp4Reader.open(short.file)!;
  const v = r.video()!;
  const a = r.audio()!;
  const long = path.join(dir, 'Long talk.mp4');
  const w = new Mp4Writer(long, { width: v.width, height: v.height, avcC: v.description! }, { codec: 'aac', sampleRate: a.sampleRate, channels: a.channels, config: a.description! });
  const key = v.samples.filter((s) => s.key).find((s) => Math.abs(s.time - 5) < 0.02);
  if (!key) throw new Error('the sample video has no key frame at 5 s');
  const part = (from: number, at: number) => {
    // Sound first by time, as a real file has them side by side.
    for (const s of v.samples) if (s.time >= from - 0.001 && s.time < from + 4.999) w.writeVideo(r.sample(s), Math.round((s.time - from + at) * 1e6), Math.round(s.duration * 1e6), s.key);
    for (const s of a.samples) if (s.time >= from && s.time < from + 5) w.writeAudio(r.sample(s), Math.round((s.time - from + at) * 1e6), Math.round(s.duration * 1e6));
  };
  for (let t = 0; t < 1020; t += 5) part(t === RED ? 5 : 0, t);
  w.finish();
  r.close();
  fs.rmSync(short.file, { force: true });
  studio.delete(src.id);

  /** When the tone starts and stops (seconds; −1: never). */
  const loudFrom = (s: { rate: number; samples: Int16Array } | null, after = 0) => {
    if (!s) return -1;
    const hop = Math.round(s.rate / 100);
    for (let i = Math.round(after * s.rate); i + hop < s.samples.length; i += hop) {
      let peak = 0;
      for (let k = i; k < i + hop; k++) peak = Math.max(peak, Math.abs(s.samples[k]!));
      if (peak > 2000) return Math.round((i / s.rate) * 100) / 100;
    }
    return -1;
  };
  const wait = async (id: string, done: () => boolean) => {
    for (let k = 0; k < 1800 && !done(); k++) await new Promise((x) => setTimeout(x, 100));
    if (!done()) throw new Error(`clipping took too long: ${JSON.stringify(clips.get(id)).slice(0, 400)}`);
  };

  const job = await clips.add(long);
  const sound = await studio.assetSound(job.sourceProject, job.assetId, { from: RED, to: RED + 5 });
  const began = Date.now();
  await studio.assetSound(job.sourceProject, job.assetId, { from: 0, to: 600 });
  const tenMinutesMs = Date.now() - began;
  const people = await studio.peopleBetween(job.sourceProject, job.assetId, RED - 2, RED + 2);
  const stamp = (s: number) => new Date(s * 1000).toISOString().slice(11, 23).replace('.', ',');
  clips.useCaptions(job.id, `1\n${stamp(RED - 1.5)} --> ${stamp(RED + 1)}\nThis is the red part.\n\n2\n${stamp(RED + 2)} --> ${stamp(RED + 4)}\nAnd here is its sound.\n`);
  // Without Keo's own sounds: this one is about the video's sound being at the right moment.
  clips.run(job.id, ClipOptions.parse({ mode: 'ranges', ranges: [{ from: RED - 2, to: RED + 5 }], hook: false, zooms: false, tighten: false, sounds: false, music: false }));
  await wait(job.id, () => !['listening', 'choosing', 'making'].includes(clips.get(job.id).state));
  const made = clips.get(job.id);
  const clip = made.clips[0];
  if (!clip?.projectId || clip.state !== 'ready') throw new Error(`no clip: ${made.state} ${made.message} ${clip?.error ?? ''}`);
  clips.exportClips(job.id, [clip.id]);
  await wait(job.id, () => !clips.get(job.id).clips[0]!.exporting);
  const out = clips.get(job.id).clips[0]!;
  if (!out.file) throw new Error(`not exported: ${out.error ?? clips.get(job.id).message}`);
  const check = studio.create('Clips smoke check', 'vertical');
  const back = (await studio.importFiles(check.id, [out.file])).added[0]!;
  const red = RED - clip.from;
  const heard = await studio.assetSound(check.id, back.id);
  const frames = await studio.assetFrames(check.id, back.id, [red - 0.3, red + 0.3], 180);
  const captions = studio.get(clip.projectId).tracks.find((t) => t.name === 'Captions')?.clips.length ?? 0;
  const cover = !!clips.coverOf(job.id, clip.id);
  // An action scene out of the last minute: the red part is the only place where the picture changes. (Its first clip
  // goes first: a moment that is a clip already is never chosen again.)
  clips.drop(job.id, clip.id);
  clips.run(job.id, ClipOptions.parse({ mode: 'action', count: 1, within: { from: 960, to: 1020 }, hook: true }));
  await wait(job.id, () => !['listening', 'choosing', 'making'].includes(clips.get(job.id).state));
  if (clips.get(job.id).clips[0]?.state === 'ready') {
    clips.remake(job.id, clips.get(job.id).clips[0]!.id, { hook: 'Nobody saw this coming' });
    await wait(job.id, () => !['listening', 'choosing', 'making'].includes(clips.get(job.id).state));
  }
  const after = clips.get(job.id);
  const scene = after.clips[0];
  if (!scene?.projectId || scene.state !== 'ready') throw new Error(`no action scene: ${after.state} ${after.message} ${scene?.error ?? ''}`);
  const plan = studio.get(scene.projectId);
  const parts = plan.tracks.find((t) => t.kind === 'video')!.clips.flatMap((c) => (c.type === 'media' ? [c] : []));
  const opening = parts.find((c) => c.transition?.kind === 'flash')?.start ?? 0;
  clips.exportClips(job.id, [scene.id]);
  await wait(job.id, () => !clips.get(job.id).clips.find((c) => c.id === scene.id)!.exporting);
  const sceneFile = clips.get(job.id).clips.find((c) => c.id === scene.id)!.file;
  if (!sceneFile) throw new Error(`the action scene was not exported: ${clips.get(job.id).clips.find((c) => c.id === scene.id)!.error ?? ''}`);
  const sceneBack = (await studio.importFiles(check.id, [sceneFile])).added[0]!;
  const redAt = opening + RED - scene.from;
  const sceneFrames = await studio.assetFrames(check.id, sceneBack.id, [0.5, opening + 0.6, redAt + 0.4, redAt + 2.6], 720);
  const result = {
    action: {
      from: scene.from,
      to: scene.to,
      opening,
      exported: sceneBack.duration,
      expected: opening + scene.to - scene.from,
      kicks: parts.reduce((n, c) => n + (c.zooms?.filter((z) => z.ease === 'cut' && z.scale > 1.05).length ?? 0), 0),
      captions: plan.tracks.find((t) => t.name === 'Captions')?.clips.length ?? 0,
      sounds: plan.tracks.filter(isKeoSoundTrack).flatMap((t) => t.clips.map((c) => `${c.start} ${plan.assets.find((a) => c.type === 'audio' && a.id === c.assetId)?.name.replace(' (Keo sound effect)', '')}`)),
    },
    look: sceneFrames.map((f) => f.png.toString('base64')),
    tenMinutesMs,
    seconds: made.seconds,
    toneAt: loudFrom(sound),
    soundSeconds: sound ? sound.samples.length / sound.rate : 0,
    samples: people.samples.length,
    looked: people.samples.filter((s) => s.people !== null).length,
    people: people.samples.reduce((n, s) => n + (s.people?.length ?? 0), 0),
    cuts: people.cuts,
    size: `${back.width}x${back.height}`,
    exported: back.duration,
    expected: clip.to - clip.from,
    captions,
    cover,
    // The tone of the red part, after the one before it has stopped.
    clipToneAt: heard ? Math.round((loudFrom(heard, red + 0.5) - red) * 100) / 100 : -1,
    frames: frames.map((f) => f.png.toString('base64')),
    note: clip.note ?? null,
  };
  studio.delete(check.id);
  clips.delete(job.id);
  fs.rmSync(out.file, { force: true });
  fs.rmSync(sceneFile, { force: true });
  return result;
}
