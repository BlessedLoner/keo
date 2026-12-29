import { mediaUrl } from './media';

/** Files bigger than this give their sound track on its own first (a long phone video fills the memory). */
const BIG = 150 * 1024 * 1024;

/** A file's size, from its first byte (0: not known). */
async function sizeOf(url: string): Promise<number> {
  try {
    const r = await fetch(url, { headers: { range: 'bytes=0-0' } });
    const total = Number(/\/(\d+)$/.exec(r.headers.get('content-range') ?? '')?.[1] ?? 0);
    await r.body?.cancel();
    return total;
  } catch {
    return 0;
  }
}

/** Files longer than this (seconds) are decoded a stretch at a time (two hours whole is gigabytes). */
export const LONG_SOUND = 15 * 60;
/** Without a way to read a stretch, a file up to this long is still decoded whole. */
const WHOLE_LIMIT = 45 * 60;

/** A stretch of a file's sound (seconds into the file) and when the decoded part starts. */
export async function decodeSoundRange(ctx: BaseAudioContext, projectId: string, asset: { id: string; name: string; duration: number }, from: number, to: number): Promise<{ buffer: AudioBuffer; start: number } | null> {
  // A little before: the first packet of a stretch is not whole on its own.
  const lead = Math.max(0, from - 0.1);
  const res = await fetch(`${mediaUrl(projectId, asset.id)}?audio=1&from=${lead}&to=${to}`).catch(() => null);
  if (res?.ok) {
    const start = Number(res.headers.get('x-sound-start') ?? NaN);
    const data = await res.arrayBuffer();
    if (Number.isFinite(start) && data.byteLength) {
      try {
        return { buffer: await ctx.decodeAudioData(data), start };
      } catch {
        /* the whole file, when it is not too long */
      }
    }
  }
  if (asset.duration > WHOLE_LIMIT) throw new Error(`“${asset.name}” is too long for Keo to read its sound in this format. Save it as an MP4 (H.264 video, AAC sound) and add it again.`);
  const whole = await decodeSound(ctx, projectId, asset.id);
  return whole ? { buffer: whole, start: 0 } : null;
}

/**
 * A file's sound, decoded: the whole file, or (a big video, or when the whole does not decode) its
 * sound track on its own, copied out by Keo (a few MB).
 */
export async function decodeSound(ctx: BaseAudioContext, projectId: string, assetId: string): Promise<AudioBuffer | null> {
  const whole = mediaUrl(projectId, assetId);
  const alone = `${whole}?audio=1`;
  for (const url of (await sizeOf(whole)) > BIG ? [alone, whole] : [whole, alone]) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      return await ctx.decodeAudioData(await res.arrayBuffer());
    } catch {
      /* try the sound on its own */
    }
  }
  return null;
}
