/**
 * What another app shared to Keo, and what Keo can do with it. Only what really works for that kind
 * of thing is offered.
 */
export interface SharedFile {
  uri: string;
  name: string;
  mime: string;
  kind: 'picture' | 'video' | 'sound' | 'file';
}

export interface Shared {
  text: string;
  files: SharedFile[];
}

/** The parts of expo-sharing's payloads Keo reads. */
export interface RawShare {
  value: string;
  shareType: string;
  mimeType?: string | undefined;
}
export interface RawFile extends RawShare {
  contentUri?: string | null;
  contentMimeType?: string | null;
  originalName?: string | null;
}

export const MAX_SHARED = 20;
const isWords = (p: RawShare) => p.shareType === 'text' || p.shareType === 'url';
const ENDING: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'application/pdf': 'pdf' };

/** Files are shared (they must be read before they can be used). */
export const hasFiles = (raw: RawShare[]): boolean => raw.some((p) => !isWords(p));

export function sharedOf(raw: RawShare[], files: RawFile[] = []): Shared {
  // Many apps share a page as its title and its link: both are kept, once.
  const words = [...new Set(raw.filter(isWords).map((p) => p.value.trim()).filter(Boolean))];
  return {
    text: words.filter((w) => !words.some((o) => o !== w && o.includes(w))).join('\n'),
    files: files.flatMap((p, i) => {
      if (isWords(p) || !p.contentUri) return [];
      const mime = [p.contentMimeType, p.mimeType].find((m) => m && !m.endsWith('/*')) ?? p.mimeType ?? 'application/octet-stream';
      const kind = mime.startsWith('image/') ? 'picture' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'sound' : 'file';
      let name = decodeURIComponentSafe(p.originalName || p.contentUri.split('/').pop() || '') || `Shared ${i + 1}`;
      if (!/\.[a-z0-9]{2,5}$/i.test(name) && ENDING[mime]) name += `.${ENDING[mime]}`;
      return [{ uri: p.contentUri, name, mime, kind }] as SharedFile[];
    }),
  };
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export type ShareAction = 'chat' | 'pc-ask' | 'pc-send' | 'video' | 'reel';

export function actionsFor(s: Shared, can: { edit: boolean; pc: boolean }): ShareAction[] {
  const pictures = s.files.filter((f) => f.kind === 'picture').length;
  const videos = s.files.filter((f) => f.kind === 'video').length;
  const all = s.files.length;
  const out: ShareAction[] = [];
  if (!all) {
    if (!s.text) return [];
    return can.pc ? ['chat', 'pc-ask'] : ['chat'];
  }
  // Pictures from other apps are made ready (size, format) by the phone's own maker.
  const chat = can.edit && pictures > 0 && pictures === all && all <= 4;
  if (videos && can.edit && videos + pictures === all) out.push('reel');
  if (chat) out.push('chat');
  if (chat && all === 1) out.push('video');
  if (!videos && pictures === all && can.edit) out.push('reel');
  if (can.pc) out.push('pc-send');
  return out;
}

/** "2 photos and a video", for the top of the sheet. */
export function describe(s: Shared): string {
  const n = (kind: SharedFile['kind'], one: string, many: string) => {
    const c = s.files.filter((f) => f.kind === kind).length;
    return c === 0 ? [] : [c === 1 ? one : `${c} ${many}`];
  };
  const parts = [...n('picture', 'a photo', 'photos'), ...n('video', 'a video', 'videos'), ...n('sound', 'a sound', 'sounds'), ...n('file', 'a file', 'files')];
  if (!parts.length) return /^https?:\/\/\S+$/.test(s.text) ? 'a link' : 'some text';
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!;
}
