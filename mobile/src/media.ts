import { Directory, File, Paths } from 'expo-file-system';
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
