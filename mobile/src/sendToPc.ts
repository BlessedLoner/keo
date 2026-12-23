import type { RemoteDevice } from '../../src/shared/remoteProtocol';
import type { RemoteClient } from './lib/remoteClient';
import { piecesOfFile } from './media';

/** A file on the phone sent to the PC, read one piece at a time (a long video does not fill the memory). */
export async function sendToPc(client: RemoteClient, pc: RemoteDevice, file: { uri: string; name: string; mime: string }, progress: (done: number) => void): Promise<void> {
  const src = piecesOfFile(file.uri);
  try {
    await client.sendFile(pc.id, { name: file.name, mime: file.mime, size: src.size, read: src.read }, progress, pc);
  } finally {
    src.close();
  }
}
