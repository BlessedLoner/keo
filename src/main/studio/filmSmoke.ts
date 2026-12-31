import fs from 'node:fs';
import path from 'node:path';
import type { TextClip } from '../../shared/studio';
import { ClipOptions } from '../../shared/studioClips';
import type { ClipStudio, ClipStudioDeps } from './clipStudio';
import type { StudioService } from './studioService';

/**
 * Smoke only (KEO_SMOKE_ONLY=film): film scenes in the real app. A small "film" is made on the spot
 * from a talking video (KEO_SMOKE_VIDEO, only read): talk, ten seconds without a word with one shot in
 * them, talk again. The real models listen, a stand-in for the AI marks the scenes, and what comes out
 * is looked at frame by frame and exported.
 */
export async function filmSmoke(d: { studio: StudioService; clips: ClipStudio }, js: (code: string) => Promise<unknown>, shot: () => Promise<string>, dir: string, video: string): Promise<Record<string, unknown>> {
  const { studio, clips } = d;
  const times: Record<string, number> = {};
  let since = Date.now();
  const lap = (name: string) => {
    times[name] = Math.round((Date.now() - since) / 1000);
    since = Date.now();
  };
  const BANG = 27;
  const src = studio.create('Film smoke', 'landscape');
  const v = (await studio.importFiles(src.id, [video])).added[0]!;
  const bang = studio.soundEffect(src.id, 'impactGun').asset;
  studio.edit(src.id, [
    { op: 'set_project', width: 1280, height: 720 },
    { op: 'add_media', assetId: v.id, start: 0, in: 0, duration: 20, fit: 'cover' },
    { op: 'add_media', assetId: v.id, start: 20, in: 60, duration: 10, fit: 'cover', volume: 0 },
    { op: 'add_media', assetId: v.id, start: 30, in: 40, duration: 16, fit: 'cover' },
    { op: 'add_audio', assetId: bang.id, start: BANG, volume: 1 },
  ]);
  const film = path.join(dir, 'Film.mp4');
  const made = await studio.exportVideo(src.id);
  fs.copyFileSync(made.file, film);
  fs.rmSync(made.file, { force: true });
  studio.delete(src.id);
  lap('film');

  let asked = '';
  const deps = (clips as unknown as { d: ClipStudioDeps }).d;
  deps.ask = async (_system, user) => {
    asked = user;
    const lines = [...user.matchAll(/(?:^|\n)(\d+) \[([\d:]+)\](?: \(loud\))? ([^\n]+)/g)].map((m) => ({ n: Number(m[1]), at: m[2]!.split(':').reduce((a, x) => a * 60 + Number(x), 0), text: m[3]! }));
    const said = lines.filter((l) => !l.text.startsWith('(no talking') && l.at < 20 && l.text.split(' ').length >= 5);
    const key = said[1] ?? said[0]!;
    return JSON.stringify({
      clips: [{ from: lines[0]!.n, to: lines.at(-1)!.n, title: 'The founder', pov: 'POV: he built it on his own', why: 'A smoke scene', feeling: 'tense', moments: [{ line: key.n, kind: 'bigline', words: key.text.replace(/[^\p{L}\p{N}' ]/gu, '').split(' ').slice(-3).join(' ') }, { line: said.at(-1)!.n, kind: 'funny' }], hook_score: 9, value: 9, feeling_score: 9, whole: 9 }],
    });
  };
  deps.lookAt = async (project, asset, times) => {
    const frames = await studio.assetFrames(project, asset, times, 384);
    return JSON.stringify({ feeling: 'tense', moments: [{ picture: 5, kind: 'action' }], seen: frames.length });
  };

  const settle = async (id: string) => {
    for (;;) {
      const j = clips.get(id);
      if (!['listening', 'choosing', 'making'].includes(j.state) && !j.clips.some((c) => c.exporting)) return j;
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  const j = await clips.add(film);
  const looks: string[] = [];
  let page: unknown;
  try {
    await js(`window.keo.invoke('settings:update', { patch: { activeProvider: 'test', ui: { onboarded: true } } })`);
    page = await js(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (what, f) => { for (let i = 0; i < 100; i++) { const x = f(); if (x) return x; await wait(100); } throw new Error('no ' + what + ' in: ' + document.body.innerText.slice(0, 300)); };
      const button = (text) => () => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text));
      await wait(1500);
      (await until('Studio in the menu', button('Studio'))).click();
      await wait(1200);
      (await until('clips', () => [...document.querySelectorAll('button')].find((b) => /long video/i.test(b.textContent)))).click();
      await wait(800);
      if (!document.querySelector('.clips-modes')) (await until('the video', () => [...document.querySelectorAll('button')].find((b) => b.textContent.includes(${JSON.stringify(j.name)})))).click();
      (await until('Movie scenes', button('Movie scenes'))).click();
      await wait(300);
      (await until('Funny', button('Funny'))).click();
      await wait(900);
      document.querySelector('.clips-modes').scrollIntoView({ block: 'start' });
      return { kinds: [...document.querySelectorAll('.clips-feelings button')].map((b) => b.textContent.trim() + (b.className ? '*' : '')).join(', '), shape: document.querySelector('[aria-label=Shape] .on')?.textContent, captions: document.querySelector('[aria-label=Captions] .on')?.getAttribute('aria-label'), headline: [...document.querySelectorAll('.toggle')].find((t) => /Headline/.test(t.textContent))?.querySelector('input').checked, go: document.querySelector('.clips-go .primary')?.textContent.trim(), cost: document.querySelector('.clips-cost')?.textContent, wide: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    })()`);
    looks.push(await shot());
  } catch (e) {
    page = { error: String(e) };
  }

  lap('page');
  const began = Date.now();
  clips.run(j.id, ClipOptions.parse({ mode: 'scenes', count: 1, shape: 'square', captions: 'movie-glow', hook: true, length: 'medium' }));
  const done = await settle(j.id);
  const c = done.clips[0];
  if (!c?.projectId || c.state !== 'ready') return { page, looks, asked: asked.slice(0, 1200), error: `no scene: ${done.state} ${done.message} ${c?.error ?? ''}` };
  lap('scene');
  const p = studio.get(c.projectId);
  const parts = p.tracks.find((t) => t.kind === 'video')!.clips.flatMap((x) => (x.type === 'media' ? [x] : []));
  const caps = p.tracks.find((t) => t.name === 'Captions')?.clips.filter((x): x is TextClip => x.type === 'text') ?? [];
  const slow = parts.find((m) => m.speed < 1);
  const mono = p.tracks.flatMap((t) => t.clips).find((x) => x.type === 'adjust' && x.color?.saturation === -1);
  const key = caps.find((x) => x.marks?.some((m) => m.scale === 1.2));
  const two = caps.find((x) => x.start > 6.2 && x.text.includes('\n') && x.duration > 1) ?? caps[1]!;
  const at = [1.2, two.start + 0.25, two.start + two.duration * 0.55, two.start + two.duration - 0.16, key ? key.start + key.duration * 0.6 : 2, mono ? mono.start + 0.2 : 3, mono ? mono.start - 0.8 : 3, slow ? slow.start + slow.duration - 0.1 : 3];
  const frames = await studio.frames(c.projectId, at, 720);
  lap('frames');
  const t0 = Date.now();
  clips.exportClips(j.id, [c.id]);
  const out = (await settle(j.id)).clips[0]!;
  const exportSeconds = Math.round((Date.now() - t0) / 1000);
  let sound: number[] = [];
  let length = 0;
  if (out.file) {
    const check = studio.create('Film check', 'square');
    const back = (await studio.importFiles(check.id, [out.file])).added[0]!;
    length = back.duration;
    const s = await studio.assetSound(check.id, back.id);
    if (s && slow) {
      // How loud it is in tenths of a second around the shot.
      const hop = s.rate / 10;
      sound = Array.from({ length: 24 }, (_, i) => {
        const from = Math.round((slow.start - 1.2 + i / 10) * s.rate);
        let sum = 0;
        for (let k = from; k < from + hop; k++) sum += (s.samples[k] ?? 0) ** 2;
        return Math.round(10 * Math.log10(sum / hop / 32768 ** 2 + 1e-9));
      });
    }
    fs.rmSync(out.file, { force: true });
  }
  lap('exported');
  clips.delete(j.id);
  return {
    page,
    times,
    message: done.message,
    scene: { from: c.from, to: c.to, feeling: c.feeling, beats: c.beats, note: c.note ?? null, tookSeconds: Math.round((t0 - began) / 1000) },
    asked: asked.slice(0, 900),
    slow: slow ? { in: slow.in, start: slow.start, duration: slow.duration } : null,
    bang: BANG,
    mono: mono?.start ?? null,
    zooms: parts.reduce((n, m) => n + (m.zooms?.length ?? 0), 0),
    captions: caps.slice(0, 12).map((x) => `${x.start.toFixed(2)} ${x.style.glowColor} ${x.text.replace('\n', ' / ')}`),
    sounds: p.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips.map((x) => `${t.name} ${x.start} ${p.assets.find((a) => x.type === 'audio' && a.id === x.assetId)?.name}`)),
    exported: length,
    expected: parts.reduce((n, m) => Math.max(n, m.start + m.duration), 0),
    exportSeconds,
    sound,
    looks: [...looks, ...frames.map((f) => f.png.toString('base64'))],
  };
}
