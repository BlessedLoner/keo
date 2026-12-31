import fs from 'node:fs';
import { ClipOptions } from '../../shared/studioClips';
import { signatureDistance } from '../../shared/studioScenes';
import path from 'node:path';
import type { ClipStudio, ClipStudioDeps } from './clipStudio';
import type { StudioService } from './studioService';

/**
 * Smoke only (KEO_SMOKE_ONLY=frames): the parts of a real video in KEO_SMOKE_PARTS ("698-739,595-616",
 * seconds) made into clips in the real app, and looked at frame by frame. KEO_SMOKE_EXPORT=1 exports
 * them as well; KEO_SMOKE_CAPTIONS=<look> adds captions (made-up words where someone talks). The video (KEO_SMOKE_VIDEO) is only read, and nothing is sent anywhere.
 */
export async function framesSmoke(d: { studio: StudioService; clips: ClipStudio }, video: string): Promise<Record<string, unknown>> {
  const { studio, clips } = d;
  const ranges = (process.env.KEO_SMOKE_PARTS ?? '10-30').split(',').map((r) => ({ from: Number(r.split('-')[0]), to: Number(r.split('-')[1]) }));
  const settle = async (id: string) => {
    for (;;) {
      const j = clips.get(id);
      if (!['listening', 'choosing', 'making'].includes(j.state) && !j.clips.some((c) => c.exporting)) return j;
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  // What is known so far, in the folder for pictures: a run that is cut short still tells something.
  const began = Date.now();
  const folder = process.env.KEO_SMOKE_LOOK;
  const note = (text: string) => folder && fs.appendFileSync(path.join(folder, 'frames.log'), `${Math.round((Date.now() - began) / 1000)}s ${text}\n`);
  const people = studio.peopleBetween.bind(studio);
  studio.peopleBetween = async (...a) => {
    const t0 = Date.now();
    const r = await people(...a);
    const seen = r.samples.filter((x) => x.people);
    note(`people ${a[2]}-${a[3]}: ${Date.now() - t0} ms, cuts ${r.cuts.map((x) => x.toFixed(1)).join(' ')}, people ${seen.map((x) => x.people!.length).join('')}`);
    note(`change ${r.samples.map((x, i) => (i ? Math.round(100 * signatureDistance(r.samples[i - 1]!.sig, x.sig)) : 0)).join(' ')}`);
    note(`heads ${seen.map((x) => `${(x.t - a[2]).toFixed(1)}:${x.people!.map((p) => `${Math.round(p.head * 100)}/${Math.round(p.size * 100)}`).join('+')}`).join(' ')}`);
    return r;
  };
  const old = studio.oldCaptions.bind(studio);
  studio.oldCaptions = async (...a) => {
    const t0 = Date.now();
    const r = await old(...a);
    note(`captions in the picture: ${JSON.stringify(r)} in ${Date.now() - t0} ms`);
    return r;
  };
  // Only the picture matters here: nothing is listened to (and no speech model is fetched).
  const look = process.env.KEO_SMOKE_CAPTIONS;
  const SAID = 'and I kind of just live as normal a life as possible because I really love making movies but honestly it scares me sometimes'.split(' ');
  (clips as unknown as { d: ClipStudioDeps }).d.transcriber = () =>
    look
      ? {
          destination: 'this PC',
          timed: async (wav) => {
            const words = Array.from({ length: Math.floor((wav.length - 44) / 32_000 / 0.34) }, (_, i) => ({ text: SAID[i % SAID.length]!, start: i * 0.34, end: i * 0.34 + 0.3 }));
            return { text: words.map((w) => w.text).join(' '), words, exact: true };
          },
        }
      : null;
  const j = await clips.add(video);
  clips.run(j.id, ClipOptions.parse({ mode: 'ranges', ranges, captions: (look ?? 'none') as 'none', hook: false, sounds: false }));
  const done = await settle(j.id);
  note(`made: ${done.state} ${done.message}`);
  const madeSeconds = Math.round((Date.now() - began) / 1000);
  const looks: string[] = [];
  const made: unknown[] = [];
  for (const c of done.clips) {
    if (!c.projectId) {
      made.push({ from: c.from, error: c.error });
      continue;
    }
    const p = studio.get(c.projectId);
    const parts = p.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips.flatMap((x) => (x.type === 'media' ? [{ track: t.name, x }] : [])));
    const seconds = c.seconds ?? 10;
    const at = Array.from({ length: 8 }, (_, i) => Math.round((seconds * (i + 0.5)) / 8 * 100) / 100);
    for (const [i, f] of (await studio.frames(c.projectId, at, Number(process.env.KEO_SMOKE_WIDTH) || 240)).entries())
      if (folder) fs.writeFileSync(path.join(folder, `part-${Math.round(c.from)}-${i + 1}.png`), f.png);
      else looks.push(f.png.toString('base64'));
    note(`looked at ${c.from}: ${c.note ?? 'fine'}`);
    made.push({ from: c.from, to: c.to, note: c.note ?? null, at, parts: parts.map(({ track, x }) => `${track} ${x.start.toFixed(1)}+${x.duration.toFixed(1)} ${x.fit} x${x.transform.x.toFixed(2)} y${x.transform.y.toFixed(2)} s${x.transform.scale}${x.crop ? ' cropped' : ''}${x.keys?.x ? ' moves' : ''}`) });
  }
  let exported: unknown = null;
  if (process.env.KEO_SMOKE_EXPORT) {
    const t0 = Date.now();
    clips.exportClips(j.id, done.clips.map((c) => c.id));
    const out = await settle(j.id);
    for (const c of out.clips) if (c.file) fs.rmSync(c.file, { force: true });
    note(`exported: ${out.clips.map((c) => c.error ?? 'fine').join(', ')}`);
    exported = { seconds: Math.round((Date.now() - t0) / 1000), clips: out.clips.map((c) => ({ from: c.from, file: c.file ? 'saved' : null, error: c.error ?? null })) };
  }
  return { madeSeconds, message: done.message, made, exported, looks };
}
