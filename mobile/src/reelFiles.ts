import { Directory, File, Paths } from 'expo-file-system';
import KeoVideo from '../modules/keo-video';
import { trackBeats } from '../../src/shared/beats';
import { exportSpec, FONTS, type FileFacts, type FontId, type Reel, type ReelMusic } from './lib/reel';
import { SHEET, songMusic, type Glance, type Moment } from './lib/reelEdit';
import { EFFECTS, type EffectId, type SongId } from './lib/reelSounds';
import { EFFECT_FILES, fileOf, FONT_FILES, SONG_FILES } from './reelAssets';
import { newId } from './lib/chatStore';

/**
 * The quick editor's files on the phone: every clip of a video is kept in that video's own folder
 * (what a picker or another app hands over is temporary), and goes when the video is deleted.
 */

/** The video maker is built in (Android). */
export const canEdit = !!KeoVideo;

const maker = () => {
  if (!KeoVideo) throw new Error('Editing videos is not in this version of Keo yet.');
  return KeoVideo;
};

function dir(...parts: string[]): Directory {
  const d = new Directory(Paths.document, 'keo-edits', ...parts);
  if (!d.exists) d.create({ intermediates: true });
  return d;
}

const temp = (name: string) => {
  const d = new Directory(Paths.cache, 'keo-edit-temp');
  if (!d.exists) d.create({ intermediates: true });
  return new File(d, name);
};

export interface Given {
  uri: string;
  name: string;
  mime?: string | null | undefined;
}

const ext = (g: Given): string => (/\.([a-z0-9]{2,5})$/i.exec(g.name)?.[1] ?? /\.([a-z0-9]{2,5})(?:\?|$)/i.exec(g.uri)?.[1] ?? '').toLowerCase();
export const isPhoto = (g: Given): boolean => (g.mime && !g.mime.endsWith('/*') ? g.mime.startsWith('image/') : /^(jpe?g|png|webp|heic|heif|gif|bmp)$/.test(ext(g)));

/** Puts a file in the video's folder. The app's own temporary copy is moved, anything else is copied. */
async function bring(reelId: string, g: Given): Promise<string> {
  const to = new File(dir(reelId), `${newId()}.${ext(g) || (isPhoto(g) ? 'jpg' : 'mp4')}`);
  const from = new File(g.uri);
  if (g.uri.startsWith(Paths.cache.uri)) await from.move(to);
  else await from.copy(to);
  return to.uri;
}

/** A clip or photo for a video: brought in and read. */
export async function bringClip(reelId: string, g: Given): Promise<FileFacts> {
  if (isPhoto(g)) {
    // Upright and no bigger than the video needs: a 50-megapixel photo would fill the phone's memory.
    const to = new File(dir(reelId), `${newId()}.jpg`);
    await maker()
      .photo(g.uri, 2560, to.uri)
      .catch(() => {
        throw new Error(`${g.name} could not be read as a photo.`);
      });
    return { kind: 'photo', uri: to.uri, name: g.name, seconds: 0, hasSound: false };
  }
  const uri = await bring(reelId, g);
  try {
    const p = await maker().probe(uri);
    if (!p.hasVideo) throw new Error('there is no video in it');
    return { kind: 'video', uri, name: g.name, seconds: p.seconds, hasSound: p.hasSound };
  } catch (e) {
    new File(uri).delete();
    throw new Error(`${g.name} could not be used: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export async function bringMusic(reelId: string, g: Given): Promise<NonNullable<Reel['music']>> {
  const uri = await bring(reelId, { ...g, name: ext(g) ? g.name : `${g.name}.mp3` });
  const p = await maker().probe(uri).catch(() => null);
  if (!p?.hasSound || p.seconds < 1) {
    new File(uri).delete();
    throw new Error(`${g.name} could not be read as music.`);
  }
  return { uri, name: g.name.replace(/\.[^.]+$/, ''), length: p.seconds, from: 0, volume: 0.35, beats: await beatsIn(uri, p.seconds).catch(() => []) };
}

/** One of Keo's songs, put in the video's folder. */
export async function bringSong(reelId: string, song: SongId, volume: number): Promise<ReelMusic> {
  const to = new File(dir(reelId), `song-${song}.m4a`);
  if (!to.exists) await new File(await fileOf(SONG_FILES[song])).copy(to);
  return songMusic(song, to.uri, volume);
}

/** Where the beats of the user's own song are (the first four minutes; empty when there is no steady beat). */
async function beatsIn(uri: string, seconds: number): Promise<number[]> {
  const f = temp(`${newId()}.wav`);
  try {
    if (!(await maker().sound(uri, 0, Math.min(seconds, 240) * 1000, f.uri))) return [];
    const bytes = await f.bytes();
    // After the 44-byte head: 16 kHz, one channel. Half of that is plenty for a beat, and twice as quick.
    const all = new DataView(bytes.buffer, bytes.byteOffset + 44);
    const pcm = new Int16Array(Math.floor(all.byteLength / 4));
    for (let i = 0; i < pcm.length; i++) pcm[i] = (all.getInt16(i * 4, true) + all.getInt16(i * 4 + 2, true)) >> 1;
    return trackBeats(pcm, 8000);
  } finally {
    if (f.exists) f.delete();
  }
}

/** Looks at moments of the clips: how each one looks, and numbered sheets of them for Keo's AI (JPEG data URLs). */
export async function lookAt(moments: Moment[]): Promise<{ glances: Glance[]; sheets: string[] }> {
  const glances: Glance[] = [];
  const sheets: string[] = [];
  for (let i = 0; i < moments.length; i += SHEET) {
    const f = temp(`${newId()}.jpg`);
    try {
      glances.push(...(await maker().look(moments.slice(i, i + SHEET).map((m) => ({ uri: m.uri, photo: m.photo, atMs: m.at * 1000 })), i + 1, f.uri)));
      sheets.push(`data:image/jpeg;base64,${await f.base64()}`);
    } finally {
      if (f.exists) f.delete();
    }
  }
  return { glances, sheets };
}

/** Files another app shared, held in Keo's own temporary folder (theirs is emptied right after). */
export async function hold(files: Given[]): Promise<Given[]> {
  const out: Given[] = [];
  for (const f of files) {
    const to = temp(`${newId()}.${ext(f) || (isPhoto(f) ? 'jpg' : 'mp4')}`);
    await new File(f.uri).move(to);
    out.push({ ...f, uri: to.uri });
  }
  return out;
}

/** After editing: files the video no longer uses go (removed clips, replaced songs). */
export function tidyReel(r: Reel): void {
  if (!r.clips.length) return dropReel(r.id);
  const used = new Set([...r.clips, ...(r.source ?? [])].map((c) => c.uri).concat(r.music?.uri ?? []).map((u) => u.split('/').pop()));
  const d = new Directory(Paths.document, 'keo-edits', r.id);
  if (d.exists) for (const f of d.list()) if (f instanceof File && !used.has(f.uri.split('/').pop())) f.delete();
}

/** Deletes a video's clips from the phone (the exported videos stay). */
export function dropReel(id: string): void {
  const d = new Directory(Paths.document, 'keo-edits', id);
  if (d.exists) d.delete();
}

/** A small picture of a clip at a moment. */
export async function thumbOf(uri: string, seconds: number): Promise<string> {
  const f = temp(`${uri.split('/').pop()!.replace(/\W/g, '_')}-${Math.round(seconds * 2)}.jpg`);
  if (f.exists && f.size) return f.uri;
  return maker().thumb(uri, seconds * 1000, f.uri);
}

/** The sound of a part of a clip as a WAV (base64), or null when there is none. */
export async function soundOf(uri: string, from: number, to: number): Promise<string | null> {
  const f = temp(`${newId()}.wav`);
  try {
    if (!(await maker().sound(uri, from * 1000, to * 1000, f.uri))) return null;
    return await f.base64();
  } finally {
    if (f.exists) f.delete();
  }
}

/** A photo from another app as Keo's AI takes it: an upright JPEG of a sensible size. */
export async function readyPhoto(uri: string): Promise<{ uri: string; b64: string; width: number; height: number }> {
  const f = temp(`${newId()}.jpg`);
  const { width, height } = await maker().photo(uri, 2048, f.uri);
  return { uri: f.uri, b64: await f.base64(), width, height };
}

const codeOf = (e: unknown) => (e as { code?: string } | null)?.code;

export class Stopped extends Error {}

/**
 * Makes the finished video on the phone; `percent` is how much is really done. A phone whose
 * hardware cannot make 1080p gets 720p instead (said in the result).
 */
export async function makeVideo(reel: Reel, percent: (n: number) => void): Promise<{ uri: string; id: string; seconds: number; smaller: boolean }> {
  const m = maker();
  const files = async <K extends string>(all: Record<K, number>, keys: K[]) => {
    const out: Partial<Record<K, string>> = {};
    for (const k of keys) out[k] = await fileOf(all[k]);
    return out;
  };
  const fonts = await files(FONT_FILES, Object.keys(FONTS) as FontId[]);
  const effects = await files(EFFECT_FILES, Object.keys(EFFECTS) as EffectId[]);
  let lane: File | null = null;
  const id = newId();
  const tmp = temp(`${id}.mp4`);
  const sub = m.addListener('progress', (e) => percent(e.percent));
  try {
    const spec = exportSpec(reel, { out: tmp.uri, fonts, effects });
    if (spec.sounds.length) {
      lane = temp(`${id}.wav`);
      await m.lane(spec.sounds, spec.seconds, lane.uri);
    }
    let smaller = false;
    let r: { seconds: number };
    try {
      r = await m.make({ ...spec, lane: lane?.uri ?? null });
    } catch (e) {
      if (codeOf(e) !== 'ENCODER') throw e;
      smaller = true;
      percent(0);
      r = await m.make({ ...exportSpec(reel, { out: tmp.uri, fonts, effects, smaller: true }), lane: lane?.uri ?? null });
    }
    const made = new Directory(Paths.document, 'keo-creations');
    if (!made.exists) made.create({ intermediates: true });
    const to = new File(made, `${id}.mp4`);
    await tmp.move(to);
    return { uri: to.uri, id, seconds: r.seconds, smaller };
  } catch (e) {
    const code = codeOf(e);
    if (code === 'CANCELLED') throw new Stopped('Stopped.');
    if (code === 'DECODER') throw new Error('One of the clips is in a format this phone cannot edit. Remove it, or edit in Keo Studio on your PC.');
    if (code === 'ENCODER') throw new Error('This phone could not make the video. Try a shorter one, or edit in Keo Studio on your PC.');
    if (code === 'MISSING') throw new Error('One of the clips is no longer on the phone. Remove it and add it again.');
    throw e;
  } finally {
    sub.remove();
    if (lane?.exists) lane.delete();
  }
}

export const stopMaking = (): void => void KeoVideo?.cancel().catch(() => undefined);
