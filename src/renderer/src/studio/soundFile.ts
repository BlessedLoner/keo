import { mediaUrl } from './media';

/**
 * A file's sound, decoded: the whole file first; when that fails (a 2–4 GB video does not fit in
 * memory, or the format is odd) its sound track on its own, copied out by Keo (a few MB).
 */
export async function decodeSound(ctx: BaseAudioContext, projectId: string, assetId: string): Promise<AudioBuffer | null> {
  for (const url of [mediaUrl(projectId, assetId), `${mediaUrl(projectId, assetId)}?audio=1`]) {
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
