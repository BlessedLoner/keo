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
