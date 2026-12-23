import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import * as Sharing from 'expo-sharing';

/** Keeping what Keo made on the phone: in Keo's own folder, in the phone's gallery, or shared. */

function bytesOf(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const folder = () => {
  const d = new Directory(Paths.document, 'keo-creations');
  if (!d.exists) d.create({ intermediates: true });
  return d;
};

/** A picture (base64) kept in Keo's own folder; returns its address on the phone. */
export async function keepPicture(id: string, b64: string, mediaType: string): Promise<string> {
  const f = new File(folder(), `${id}.${mediaType === 'image/jpeg' ? 'jpg' : mediaType === 'image/webp' ? 'webp' : 'png'}`);
  await f.write(bytesOf(b64));
  return f.uri;
}

/** A file from the AI service (a video or picture) downloaded into Keo's own folder. */
export async function keepFromUrl(id: string, url: string, ext: 'mp4' | 'png'): Promise<string> {
  const f = new File(folder(), `${id}.${ext}`);
  if (f.exists) f.delete();
  const got = await File.downloadFileAsync(url, f);
  return got.uri;
}

/** Saves a file on the phone into the phone's gallery (asks once for permission). */
export async function saveToGallery(uri: string): Promise<void> {
  const p = await requestPermissionsAsync(true);
  if (!p.granted) throw new Error('Keo needs permission to save to your gallery. Allow it in your phone’s settings.');
  await Asset.create(uri);
}

export async function share(uri: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this phone.');
  await Sharing.shareAsync(uri);
}

/** A picture from the phone (picker result) as Keo Cloud takes it. */
export function asReference(b64: string, mime: string | undefined): { data: string; type: string; dataUrl: string } {
  const type = mime === 'image/png' || mime === 'image/webp' ? mime : 'image/jpeg';
  return { data: b64, type, dataUrl: `data:${type};base64,${b64}` };
}

/** A picture the user attached to a chat, copied into Keo's own folder (the picker's copy is temporary). */
export async function keepAttachment(id: string, uri: string, mime: string | undefined): Promise<string> {
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const to = new File(folder(), `chat-${id}.${ext}`);
  await new File(uri).copy(to);
  return to.uri;
}

/** A picture on the phone as a data URL for Keo's AI (null when it was deleted). */
export async function imageDataUrl(uri: string): Promise<string | null> {
  const f = new File(uri);
  if (!f.exists) return null;
  const type = uri.endsWith('.png') ? 'image/png' : uri.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
  return `data:${type};base64,${await f.base64()}`;
}

/** A file the PC sent, kept in Keo's own folder on the phone; returns its address. */
export async function keepBytes(name: string, bytes: Uint8Array): Promise<string> {
  const safe = name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'file';
  let f = new File(folder(), safe);
  for (let i = 2; f.exists && i < 1000; i++) f = new File(folder(), safe.replace(/(\.[^.]*)?$/, ` (${i})$1`));
  await f.write(bytes);
  return f.uri;
}

/**
 * A file the PC sent, written into Keo's own folder one piece at a time (big videos never sit whole
 * in memory). `done` closes it and gives its address; `discard` removes a half-written file.
 */
export function keepPieces(name: string): { write: (piece: Uint8Array) => Promise<void>; done: () => string; discard: () => void } {
  const safe = name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'file';
  let f = new File(folder(), safe);
  for (let i = 2; f.exists && i < 1000; i++) f = new File(folder(), safe.replace(/(\.[^.]*)?$/, ` (${i})$1`));
  f.create();
  const h = f.open(FileMode.WriteOnly);
  let open = true;
  const close = () => {
    if (open) h.close();
    open = false;
  };
  return {
    write: (piece) => h.writeBytes(piece),
    done: () => (close(), f.uri),
    discard: () => {
      close();
      if (f.exists) f.delete();
    },
  };
}

/** A file picked on the phone, read one piece at a time (for sending big videos). */
export function piecesOfFile(uri: string): { size: number; read: (offset: number, length: number) => Promise<Uint8Array<ArrayBuffer>>; close: () => void } {
  const h = new File(uri).open(FileMode.ReadOnly);
  const size = h.size ?? 0;
  return {
    size,
    read: async (offset, length) => {
      h.offset = offset;
      return h.readBytes(length);
    },
    close: () => h.close(),
  };
}

/** The bytes of a file picked on the phone. */
export async function bytesOfFile(uri: string): Promise<Uint8Array> {
  return new File(uri).bytes();
}
