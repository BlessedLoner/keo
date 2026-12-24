import { File, Paths } from 'expo-file-system';
import { FILES_PENDING_MAX_BYTES, takesReels, type RemoteDevice } from '../../src/shared/remoteProtocol';
import type { ReelProject } from '../../src/shared/reelProject';
import type { RemoteClient } from './lib/remoteClient';
import { studioProject, type Reel } from './lib/reel';
import { EFFECTS, type EffectId } from './lib/reelSounds';
import { newId } from './lib/chatStore';
import { EFFECT_FILES, fileOf } from './reelAssets';
import { sendToPc } from './sendToPc';

const MIME: Record<string, string> = { mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', jpg: 'image/jpeg', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4' };

/** A video edit sent to the PC, to carry on in Keo Studio: its files first, then what to do with them. */
export async function sendReelToPc(client: RemoteClient, pc: RemoteDevice, reel: Reel, progress: (done: number) => void, stopped: () => boolean): Promise<void> {
  if (!takesReels(pc)) throw new Error(`This needs Keo 1.31 or later on ${pc.name}. Update Keo there, then send it again.`);
  const effects: Partial<Record<EffectId, string>> = {};
  for (const id of Object.keys(EFFECTS) as EffectId[]) effects[id] = await fileOf(EFFECT_FILES[id]);
  const { files, project } = studioProject(reel, effects);
  const sized = files.map((f) => {
    const file = new File(f.uri);
    if (!file.exists || !file.size) throw new Error('One of the clips is no longer on the phone. Remove it and add it again.');
    return { ...f, bytes: file.size };
  });
  const total = sized.reduce((a, f) => a + f.bytes, 0);
  if (total > FILES_PENDING_MAX_BYTES * 0.95) throw new Error('These clips are too big to send together (475 MB at most). Copy them to the PC with a cable instead.');
  let sent = 0;
  for (const f of sized) {
    if (stopped()) return;
    const ext = f.name.split('.').pop()!.toLowerCase();
    await sendToPc(client, pc, { uri: f.uri, name: f.name, mime: MIME[ext] ?? 'application/octet-stream' }, (done) => progress((sent + f.bytes * done) / total));
    sent += f.bytes;
  }
  if (stopped()) return;
  const note = new File(Paths.cache, `${newId()}.keoreel`);
  try {
    const full: ReelProject = { ...project, files: sized.map(({ name, bytes }) => ({ name, bytes })) };
    note.write(JSON.stringify(full));
    await sendToPc(client, pc, { uri: note.uri, name: `Phone edit ${reel.id.slice(0, 8)}.keoreel`, mime: 'application/json' }, () => undefined);
  } finally {
    if (note.exists) note.delete();
  }
}
