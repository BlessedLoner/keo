import fs from 'node:fs';
import { Mp4Reader } from './mp4';

/**
 * A video's sound on its own, as a plain .aac file (ADTS): the AAC packets copied out of the MP4/MOV,
 * no re-encoding. A 2–4 GB phone or 4K video becomes a few MB of sound, which the export, captions and
 * waveform can decode even where the whole video file would not fit in memory.
 */
export function adtsHeader(asc: Buffer, frameBytes: number): Buffer | null {
  if (asc.length < 2) return null;
  const aot = asc[0]! >> 3;
  const freq = ((asc[0]! & 0x07) << 1) | (asc[1]! >> 7);
  const channels = (asc[1]! >> 3) & 0x0f;
  // ADTS can carry AAC Main/LC/SSR/LTP with a table sample rate and up to 7 channels.
  if (aot < 1 || aot > 4 || freq > 12 || channels < 1 || channels > 7) return null;
  const len = frameBytes + 7;
  return Buffer.from([0xff, 0xf1, ((aot - 1) << 6) | (freq << 2) | (channels >> 2), ((channels & 3) << 6) | (len >> 11), (len >> 3) & 0xff, ((len & 7) << 5) | 0x1f, 0xfc]);
}

/**
 * A stretch of a video's sound as ADTS bytes (seconds into the video), with the time its first packet
 * plays at. A long video is listened to and exported a stretch at a time: two hours decoded whole is
 * more memory than most PCs have. Null when the video has no AAC sound Keo can copy.
 */
export function aacRange(r: Mp4Reader, from: number, to: number): { data: Buffer; start: number } | null {
  const t = r.audio();
  if (!t || t.format !== 'mp4a' || !t.description || !adtsHeader(t.description, 1)) return null;
  // The packet playing at `from` (sound packets are in time order).
  let lo = 0;
  let hi = t.samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (t.samples[mid]!.time <= from) lo = mid;
    else hi = mid - 1;
  }
  const parts: Buffer[] = [];
  for (let i = lo; i < t.samples.length && t.samples[i]!.time < to; i++) {
    const data = r.sample(t.samples[i]!);
    parts.push(adtsHeader(t.description, data.length)!, data);
  }
  return parts.length ? { data: Buffer.concat(parts), start: t.samples[lo]!.time } : null;
}

/** Writes the sound of `video` to `out` (.aac). False when it has no AAC sound Keo can copy. */
export function extractAac(video: string, out: string): boolean {
  const r = Mp4Reader.open(video);
  if (!r) return false;
  const tmp = `${out}.part`;
  try {
    const t = r.audio();
    if (!t || t.format !== 'mp4a' || !t.description) return false;
    if (!adtsHeader(t.description, 1)) return false;
    const fd = fs.openSync(tmp, 'w');
    try {
      for (const s of t.samples) {
        const data = r.sample(s);
        fs.writeSync(fd, Buffer.concat([adtsHeader(t.description, data.length)!, data]));
      }
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, out);
    return true;
  } catch {
    fs.rmSync(tmp, { force: true });
    return false;
  } finally {
    r.close();
  }
}
