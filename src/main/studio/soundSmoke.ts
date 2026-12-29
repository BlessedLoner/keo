import fs from 'node:fs';
import path from 'node:path';
import { isKeoSoundTrack, KEO_MUSIC_TRACK } from '../../shared/studioSoundPlan';
import { wavOf } from './captions';
import type { StudioService } from './studioService';

/**
 * Smoke only: Keo's own sound effects in the real app. Each kind plays in the real window (muted),
 * one is dropped on the timeline from the Audio tab as a user would, and a video using them is
 * exported to check that they are heard in it, at their moments and in stereo.
 */
export async function soundsSmoke(studio: StudioService, js: (code: string) => Promise<unknown>, shot: () => Promise<string>, dir: string, pic: string): Promise<Record<string, unknown>> {
  const p = studio.create('Sound effects smoke', 'landscape');
  try {
    const [image] = (await studio.importFiles(p.id, [pic])).added;
    studio.edit(p.id, [
      { op: 'set_project', width: 640, height: 360 },
      { op: 'add_media', assetId: image!.id, start: 0, duration: 6 },
    ]);
    // One effect of each kind, played to its end by the real window.
    const some = [...new Map(studio.sounds.list({ kind: 'effect' }).filter((s) => s.builtIn).map((s) => [s.genre, s])).values()].filter((s) => s.duration < 4);
    const played = (await js(`Promise.all(${JSON.stringify(some.map((s) => s.id))}.map((id) => new Promise((done) => {
      const a = new Audio('app://keo/sound/' + id);
      a.volume = 0;
      const end = (ok) => done({ id, ok, seconds: a.duration });
      a.onended = () => end(true);
      a.onerror = () => end(false);
      setTimeout(() => end(false), 15000);
      a.play().catch(() => end(false));
    })))`)) as Array<{ id: string; ok: boolean; seconds: number }>;
    const wrong = played.filter((x) => !x.ok || Math.abs(x.seconds - studio.sounds.get(x.id)!.duration) > 0.05);

    // The Audio tab: find a sound by what people call it, and drop it on the timeline.
    let tab: unknown;
    let look = '';
    try {
      await js(`(async () => {
        const call = async (ch, i) => { const r = await window.keo.invoke(ch, i); if (!r.ok) throw new Error(r.error.message); return r.value; };
        await call('settings:update', { patch: { activeProvider: 'test', ui: { onboarded: true } } });
        await new Promise((r) => setTimeout(r, 1500));
        await call('studio:open', { id: ${JSON.stringify(p.id)} });
      })()`);
      tab = await js(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const until = async (what, f) => { for (let i = 0; i < 100; i++) { const x = f(); if (x) return x; await wait(100); } throw new Error('no ' + what + ' in: ' + document.body.innerText.slice(0, 200)); };
        const button = (sel, text) => () => [...document.querySelectorAll(sel)].find((b) => b.textContent.trim() === text);
        (await until('Studio in the menu', () => [...document.querySelectorAll('nav button, aside button, button')].find((b) => b.textContent.trim().startsWith('Studio')))).click();
        await wait(1500);
        await window.keo.invoke('studio:open', { id: ${JSON.stringify(p.id)} });
        (await until('Audio tab', button('.lib-tabs button', 'Audio'))).click();
        (await until('Sound effects', button('.lib-chiprow button', 'Sound effects'))).click();
        await until('sounds', () => document.querySelectorAll('.sound-row').length > 200);
        const shown = document.querySelectorAll('.sound-row').length;
        const box = document.querySelector('.lib-search input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, 'ka-ching');
        box.dispatchEvent(new Event('input', { bubbles: true }));
        const row = await until('cash register', () => document.querySelectorAll('.sound-row').length === 1 && document.querySelector('.sound-row'));
        const name = row.querySelector('.sound-name').textContent;
        const data = new DataTransfer();
        row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: data }));
        const lane = await until('timeline', () => document.querySelector('.tl-row.video'));
        const r = lane.getBoundingClientRect();
        lane.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientX: r.left + 260, clientY: r.top + 10 }));
        await wait(1200);
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, '');
        box.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(700);
        return { shown, name };
      })()`);
      look = await shot();
    } catch (e) {
      tab = { error: e instanceof Error ? e.message : String(e) };
    }
    const dropped = studio
      .get(p.id)
      .tracks.filter((t) => t.name === 'Effects')
      .flatMap((t) => t.clips.map((c) => ({ start: c.start, seconds: c.duration })));

    // A finished video: a coin at 1 s, and a whoosh going from the left ear to the right at 3 s.
    const earlier = studio.get(p.id).tracks.filter((t) => t.name === 'Effects').flatMap((t) => t.clips.map((c) => ({ op: 'delete' as const, clip: c.id })));
    if (earlier.length) studio.edit(p.id, earlier);
    await studio.useSound(p.id, 'sfx_gameCoin', { at: 1 });
    await studio.useSound(p.id, 'sfx_whooshLeftRight', { at: 3 });
    const made = await studio.exportVideo(p.id);
    const kept = path.join(dir, 'sounds.mp4');
    fs.copyFileSync(made.file, kept);
    fs.rmSync(made.file, { force: true });
    const heard = (await js(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(kept).toString('base64'))}), (c) => c.charCodeAt(0));
      const b = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.buffer);
      const loud = (ch, from, to) => { const x = b.getChannelData(Math.min(ch, b.numberOfChannels - 1)); let s = 0; for (let i = Math.round(from * b.sampleRate); i < to * b.sampleRate; i++) s += (x[i] ?? 0) ** 2; return Math.sqrt(s / ((to - from) * b.sampleRate)); };
      const x = b.getChannelData(0); let first = 0; while (first < x.length && Math.abs(x[first]) < 0.02) first++;
      return { channels: b.numberOfChannels, firstAt: first / b.sampleRate, quiet: loud(0, 0.2, 0.8), coin: loud(0, 1, 1.4), early: [loud(0, 3.05, 3.25), loud(1, 3.05, 3.25)], late: [loud(0, 3.35, 3.55), loud(1, 3.35, 3.55)] };
    })()`)) as Record<string, unknown>;
    return { kinds: some.length, wrong, tab, dropped, heard, look };
  } finally {
    studio.delete(p.id);
  }
}

/**
 * Smoke only: "Add sound for me" in the real app, with its own button: three pictures with two
 * transitions and a title, and a song that starts quietly. The sounds are watched landing, and an
 * exported video is listened to for them.
 */
export async function addSoundSmoke(studio: StudioService, js: (code: string) => Promise<unknown>, shot: () => Promise<string>, dir: string, pic: string): Promise<Record<string, unknown>> {
  const p = studio.create('Add sound smoke', 'landscape');
  let song = '';
  try {
    // A made-up song: 12 quiet seconds, then a loud beat twice a second.
    const rate = 16000;
    const x = new Int16Array(rate * 30);
    for (let i = 0; i < x.length; i++) {
      const t = i / rate;
      const beat = Math.exp(-(t % 0.5) * 14);
      x[i] = Math.round(Math.sin(2 * Math.PI * 110 * t) * (t < 12 ? 500 : 2500) + Math.sin(2 * Math.PI * 70 * t) * beat * (t < 12 ? 800 : 15000));
    }
    const wav = path.join(dir, 'Smoke afrobeat groove.wav');
    fs.writeFileSync(wav, wavOf(x, rate));
    const [image] = (await studio.importFiles(p.id, [pic])).added;
    studio.edit(p.id, [{ op: 'set_project', width: 640, height: 360 }, ...[0, 3, 6].map((start) => ({ op: 'add_media' as const, assetId: image!.id, start, duration: 3 }))]);
    const media = studio.get(p.id).tracks.flatMap((t) => t.clips).filter((c) => c.type === 'media');
    studio.edit(p.id, [
      { op: 'set', clip: media[1]!.id, transition: { kind: 'spin', seconds: 0.6 } },
      { op: 'set', clip: media[2]!.id, transition: { kind: 'whip', seconds: 0.4 } },
      { op: 'add_text', text: 'Hello there', start: 1.2, duration: 1.6, animIn: 'pop' },
    ]);
    const before = JSON.stringify(studio.get(p.id).tracks);
    song = (await studio.sounds.add([wav])).added[0]!.id;
    // On screen, the way Keo brings a project there.
    await studio.asKeo(() => undefined, p.id);
    const page = (await js(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (what, f) => { for (let i = 0; i < 200; i++) { const x = f(); if (x) return x; await wait(100); } throw new Error('no ' + what + ' in: ' + (document.querySelector('.lib-body')?.innerText ?? '').slice(-300)); };
      const button = (sel, text) => () => [...document.querySelectorAll(sel)].find((b) => b.textContent.trim() === text);
      (await until('Audio tab', button('.lib-tabs button', 'Audio'))).click();
      (await until('Add sound for me', button('.lib-chiprow button', 'Add sound for me'))).click();
      const go = await until('the button', button('.add-sound-go', 'Add sound for me'));
      await wait(600);
      go.click();
      const seen = new Set();
      for (let i = 0; i < 220 && !document.querySelector('.add-sound-cue'); i++) { const m = /Step \\d+ of \\d+/.exec(document.body.innerText); if (m) seen.add(m[0]); await wait(200); }
      await until('the list of what was added', () => document.querySelector('.add-sound-cue'));
      return { steps: seen.size, said: document.querySelector('.add-sound-head strong').textContent, list: [...document.querySelectorAll('.add-sound-cue')].map((b) => b.innerText.replace(/\\s+/g, ' ')), wide: document.querySelector('.add-sound').scrollWidth - document.querySelector('.add-sound').clientWidth };
    })()`)) as Record<string, unknown>;
    const look = await shot();
    const now = studio.get(p.id);
    const composed = now.assets.filter((a) => a.path.includes(`${path.sep}made${path.sep}music-`)).map((a) => ({ name: a.name, bytes: fs.statSync(a.path).size }));
    const placed = now.tracks.filter(isKeoSoundTrack).map((t) => ({ track: t.name, clips: t.clips.map((c) => ({ start: c.start, seconds: c.duration, in: c.type === 'audio' ? c.in : 0 })) }));

    // Heard in the finished video: with the effects alone, then with the song too.
    const hear = async (name: string) => {
      const made = await studio.exportVideo(p.id);
      const kept = path.join(dir, name);
      fs.copyFileSync(made.file, kept);
      fs.rmSync(made.file, { force: true });
      return js(`(async () => {
        const bytes = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(kept).toString('base64'))}), (c) => c.charCodeAt(0));
        const b = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.buffer);
        const x = b.getChannelData(0);
        const loud = (from, to) => { let s = 0; for (let i = Math.round(from * b.sampleRate); i < to * b.sampleRate; i++) s += (x[i] ?? 0) ** 2; return Math.sqrt(s / ((to - from) * b.sampleRate)); };
        let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
        return { seconds: b.duration, peak, title: loud(1.2, 1.35), spin: loud(2.85, 3.15), whip: loud(5.9, 6.1), silent: loud(4.4, 5.2), end: loud(7.5, 8), last: loud(8.9, 9) };
      })()`);
    };
    const both = await hear('added-both.mp4');
    // The user's own song instead: from its strong part.
    const own = (await studio.addSounds(p.id, { music: song })).project.tracks.find((t) => t.name === KEO_MUSIC_TRACK)?.clips.map((c) => ({ seconds: c.duration, in: c.type === 'audio' ? c.in : 0 }));
    studio.undoEdit(p.id);
    const alone = await studio.addSounds(p.id, { music: 'none' });
    const effects = await hear('added-effects.mp4');
    studio.undoEdit(p.id);
    studio.undoEdit(p.id);
    return { page, look, placed, composed, own, both, effects, cues: alone.cues.map((c) => [c.moment, c.effect]), undone: JSON.stringify(studio.get(p.id).tracks) === before };
  } finally {
    studio.delete(p.id);
    if (song) studio.sounds.remove(song);
  }
}
