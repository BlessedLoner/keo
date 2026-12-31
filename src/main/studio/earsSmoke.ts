import fs from 'node:fs';
import path from 'node:path';
import { ClipOptions } from '../../shared/studioClips';
import { wavOf } from './captions';
import type { ClipStudio } from './clipStudio';
import type { StudioService } from './studioService';

/**
 * Smoke only (KEO_SMOKE_ONLY=ears): listening on this PC in the real app, with the real models
 * (KEO_SMOKE_SPEECH: their folder) and a real talking video (KEO_SMOKE_VIDEO, only read). A clip is
 * made from it with nothing sent anywhere, stopped once on the way, and captions are added to a part.
 */
export async function earsSmoke(
  d: { studio: StudioService; clips: ClipStudio; captions: (id: string) => Promise<{ words: number; exact: boolean; destination: string }> },
  js: (code: string) => Promise<unknown>,
  shot: () => Promise<string>,
  dir: string,
  video: string,
): Promise<Record<string, unknown>> {
  const { studio, clips } = d;
  const looks: string[] = [];
  const settle = async (id: string, until: (state: string, message: string, heard: number) => boolean) => {
    for (;;) {
      const j = clips.get(id);
      if (until(j.state, j.message, j.heard)) return j;
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  const j = await clips.add(video);
  // The page, before anything is chosen.
  let page: unknown;
  try {
    await js(`window.keo.invoke('settings:update', { patch: { activeProvider: 'test', ui: { onboarded: true } } })`);
    page = await js(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (what, f) => { for (let i = 0; i < 100; i++) { const x = f(); if (x) return x; await wait(100); } throw new Error('no ' + what + ' in: ' + document.body.innerText.slice(0, 300)); };
      const button = (text) => () => [...document.querySelectorAll('nav button, aside button, button')].find((b) => b.textContent.trim().startsWith(text));
      await wait(1500);
      (await until('Studio in the menu', button('Studio'))).click();
      await wait(1200);
      (await until('clips', () => [...document.querySelectorAll('button')].find((b) => /long video/i.test(b.textContent)))).click();
      await wait(800);
      if (!document.querySelector('.clips-modes')) (await until('the video', () => [...document.querySelectorAll('button')].find((b) => b.textContent.includes(${JSON.stringify(j.name)})))).click();
      const takes = await until('how long it takes', () => /Takes [^.]+\\. You can keep/.exec(document.querySelector('.clips-go')?.textContent ?? '')?.[0]);
      const all = document.querySelector('.clips-setup').textContent;
      document.querySelector('.clips-go').scrollIntoView({ block: 'end' });
      // Nothing the user would have to be technical for.
      return { takes, technical: /OpenAI|Keo Cloud|API|download|model|allowance|\\bMB\\b|H\\.264|listens? on/i.exec(all)?.[0] ?? null, wide: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    })()`);
    looks.push(await shot());
  } catch (e) {
    page = { error: String(e) };
  }
  try {
    await js(`(async () => { document.querySelector('.clips-more > summary').click(); await new Promise((r) => setTimeout(r, 400)); document.querySelector('.clips-more').scrollIntoView({ block: 'center' }); })()`);
    looks.push(await shot());
  } catch {
    /* only a picture */
  }
  const otherFiles = await recorded(studio, js, dir).catch((e: unknown) => ({ error: String(e) }));
  // The video in the page: it plays, and goes to a moment far into it.
  const plays = await js(`(async () => {
    const v = document.querySelector('.clips-left video'); const t = performance.now();
    const wait = (what, f) => new Promise((r, no) => { const end = setTimeout(() => no(new Error('no ' + what)), 40000); const go = () => (f() ? (clearTimeout(end), r()) : setTimeout(go, 50)); go(); });
    try {
      await wait('length', () => v.readyState >= 1); const length = v.duration; const loaded = Math.round(performance.now() - t);
      v.muted = true; v.currentTime = length * 0.6; await wait('picture far into it', () => !v.seeking && v.readyState >= 2);
      const far = Math.round(performance.now() - t) - loaded; const from = v.currentTime;
      await v.play(); await new Promise((r) => setTimeout(r, 2500)); v.pause();
      return { length, loaded, far, played: v.currentTime - from, size: v.videoWidth + 'x' + v.videoHeight };
    } catch (e) { return { error: String(e), state: v.readyState, code: v.error?.message ?? null }; }
  })()`).catch((e: unknown) => ({ error: String(e) }));
  looks.push(await shot());
  if (process.env.KEO_SMOKE_BRIEF) return { page, otherFiles, plays, looks };
  const started = Date.now();
  clips.run(j.id, ClipOptions.parse({ count: 1 }));
  // Stopped in the middle, like a closed app, then carried on.
  await settle(j.id, (s, _m, heard) => heard > 0 || s === 'failed' || s === 'ready');
  clips.stop(j.id);
  const stopped = await settle(j.id, (s) => s === 'paused' || s === 'failed' || s === 'ready');
  await new Promise((r) => setTimeout(r, 300));
  clips.run(j.id, ClipOptions.parse({ count: 1 }));
  const messages = new Set<string>();
  const done = await settle(j.id, (s, m) => (messages.add(m.replace(/[\d:]+/g, '#')), !['listening', 'choosing', 'making'].includes(s)));
  const c = done.clips[0];
  const asset = c?.projectId ? studio.get(c.projectId).assets[0] : null;
  const said = (asset?.words ?? []).filter((w) => w.start >= c!.from && w.end <= c!.to);
  const clip = { state: done.state, message: done.message, heard: done.heard, tookSeconds: Math.round((Date.now() - started) / 1000), exact: asset?.wordsExact ?? null, from: c?.from, to: c?.to, words: said.length, text: said.map((w) => w.text).join(' ').slice(0, 400), captions: c?.projectId ? (studio.get(c.projectId).tracks.find((t) => t.name === 'Captions')?.clips.length ?? 0) : 0 };

  // Captions on a normal project: twenty seconds of the talk.
  const sound = await studio.assetSound(j.sourceProject, j.assetId, { from: 0, to: 20 });
  const talk = path.join(dir, 'talk.wav');
  fs.writeFileSync(talk, wavOf(sound!.samples, sound!.rate));
  const p = studio.create('Ears smoke', 'landscape');
  const [a] = (await studio.importFiles(p.id, [talk])).added;
  studio.edit(p.id, [{ op: 'add_audio', assetId: a!.id, start: 0 }]);
  const t0 = Date.now();
  const r = await d.captions(p.id);
  const captions = { words: r.words, exact: r.exact, destination: r.destination, tookSeconds: Math.round((Date.now() - t0) / 1000), text: (studio.get(p.id).assets[0]!.words ?? []).map((w) => w.text).join(' ') };
  try {
    await js(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      [...document.querySelectorAll('button')].find((b) => /All videos/.test(b.textContent))?.click(); await wait(700);
      [...document.querySelectorAll('.studio button')].find((b) => /^\\W*(Studio|Back|All projects|Projects)/.test(b.textContent.trim()))?.click(); await wait(900);
      await window.keo.invoke('studio:open', { id: ${JSON.stringify(p.id)} });
      await wait(2500);
      const find = (t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(t));
      find('Text')?.click(); await wait(500);
      find('Captions')?.click(); await wait(500);
      [...document.querySelectorAll('button.primary')].find((b) => b.textContent.trim() === 'Auto captions')?.click(); await wait(1500);
    })()`);
    looks.push(await shot());
  } catch {
    /* only a picture */
  }
  return { page, otherFiles, plays, stopped: { state: stopped.state, heard: stopped.heard }, messages: [...messages].slice(0, 12), clip, captions, looks };
}

/** The same recording under both names (WebM is a kind of MKV, and this window records only MKV) (three seconds of a tone, then quiet), and their sound read back in parts. */
async function recorded(studio: StudioService, js: (code: string) => Promise<unknown>, dir: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const p = studio.create('Recorded files', 'landscape');
  for (const [ext, type] of [['webm', 'video/x-matroska;codecs=avc1,opus'], ['mkv', 'video/x-matroska;codecs=avc1,opus']] as const) {
    const data = (await js(`(async () => {
      if (!MediaRecorder.isTypeSupported(${JSON.stringify(type)})) return null;
      const c = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
      const g = c.getContext('2d');
      const draw = setInterval(() => { g.fillStyle = 'hsl(' + (Date.now() / 10) % 360 + ' 80% 50%)'; g.fillRect(0, 0, 320, 180); }, 60);
      const a = new AudioContext(); await a.resume();
      const to = a.createMediaStreamDestination(); const o = a.createOscillator(); const v = a.createGain();
      o.connect(v).connect(to); v.gain.setValueAtTime(0.5, a.currentTime); v.gain.setValueAtTime(0, a.currentTime + 3); o.start();
      const r = new MediaRecorder(new MediaStream([...c.captureStream(15).getTracks(), ...to.stream.getTracks()]), { mimeType: ${JSON.stringify(type)} });
      const parts = []; r.ondataavailable = (e) => parts.push(e.data);
      r.start(500); await new Promise((z) => setTimeout(z, 6000));
      await new Promise((z) => { r.onstop = z; r.stop(); });
      clearInterval(draw); void a.close();
      const b = new Uint8Array(await new Blob(parts).arrayBuffer()); let t = '';
      for (let i = 0; i < b.length; i += 8192) t += String.fromCharCode(...b.subarray(i, i + 8192));
      return btoa(t);
    })()`)) as string | null;
    if (!data) {
      out[ext] = 'cannot be recorded here';
      continue;
    }
    const file = path.join(dir, `recorded.${ext}`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    try {
      const a = (await studio.importFiles(p.id, [file])).added[0]!;
      const level = async (from: number, to: number) => {
        const x = await studio.assetSound(p.id, a.id, { from, to });
        return x ? Math.round(Math.sqrt(x.samples.reduce((n, v) => n + v * v, 0) / x.samples.length)) : null;
      };
      out[ext] = { seconds: a.duration, tone: await level(1, 2), quiet: await level(4, 5) };
    } catch (e) {
      out[ext] = String(e);
    }
  }
  return out;
}
