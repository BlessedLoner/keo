import fs from 'node:fs';
import path from 'node:path';

export interface FoundFile {
  path: string;
  name: string;
  bytes: number;
  /** When it was put there (ms). */
  at: number;
}

const VIDEO = /\.(mp4|mov|m4v|webm|mkv)$/i;

const look = (folder: string, name: string): FoundFile | null => {
  const file = path.join(folder, name);
  try {
    const s = fs.statSync(file);
    // A browser's file that is still coming has its unfinished twin beside it.
    if (!s.isFile() || s.size < 50_000 || ['.part', '.crdownload'].some((x) => fs.existsSync(file + x))) return null;
    return { path: file, name, bytes: s.size, at: Math.max(s.mtimeMs, s.birthtimeMs || 0) };
  } catch {
    return null;
  }
};
const names = (folder: string): string[] => {
  try {
    return fs.readdirSync(folder).filter((n) => VIDEO.test(n));
  } catch {
    return [];
  }
};

/** The newest videos in these folders (not in folders inside them). */
export function recentVideos(folders: string[], most = 8): FoundFile[] {
  return [...new Set(folders)]
    .flatMap((f) => names(f).flatMap((n) => look(f, n) ?? []))
    .sort((a, b) => b.at - a.at)
    .slice(0, most);
}

/**
 * Tells of each new video in a folder once it has stopped growing (a download that finished). Files
 * that were there before are not told of. It watches until it is stopped. Returns how to stop.
 */
export function watchDownloads(folder: string, found: (f: FoundFile) => void, o: { everyMs?: number } = {}): () => void {
  const known = new Set(names(folder));
  const sizes = new Map<string, number>();
  const timer = setInterval(() => {
    for (const n of names(folder)) {
      if (known.has(n)) continue;
      const f = look(folder, n);
      if (!f) continue;
      if (sizes.get(n) === f.bytes) {
        known.add(n);
        found(f);
      } else sizes.set(n, f.bytes);
    }
  }, o.everyMs ?? 2500);
  timer.unref?.();
  return () => clearInterval(timer);
}
