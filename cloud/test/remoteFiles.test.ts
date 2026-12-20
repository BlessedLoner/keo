import { describe, expect, it } from 'vitest';
import { RelayCore, type RelayStorage } from '../src/remote/relayCore';
import { FILE_CHUNK_BYTES, pieceDigestsJoined } from '../../src/shared/remoteProtocol';

const sha = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>))].map((x) => x.toString(16).padStart(2, '0')).join('');

function world() {
  const data = new Map<string, unknown>();
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const store: RelayStorage = {
    get: async <T>(k: string) => structuredClone(data.get(k)) as T | undefined,
    put: async (k, v) => void data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
    list: async <T>(p: string) => new Map([...data.entries()].filter(([k]) => k.startsWith(p)).map(([k, v]) => [k, structuredClone(v) as T])),
  };
  const core = new RelayCore(store, { now: () => clock, sockets: () => [] });
  return { core, data, tick: (ms: number) => (clock += ms) };
}

async function setup() {
  const w = world();
  const pc = await w.core.register({ kind: 'desktop', name: 'Home PC', platform: 'win32', appVersion: '1' });
  const phone = await w.core.register({ kind: 'phone', name: 'Pixel', platform: 'android', appVersion: '1' });
  return { ...w, pc, phone };
}

describe('Files between the phone and the PC (Keo Cloud)', () => {
  it('takes a file in pieces, checks it whole, gives it only to the device it is for, then deletes its copy', async () => {
    const { core, data, pc, phone } = await setup();
    const bytes = new Uint8Array(FILE_CHUNK_BYTES + 1000).map((_, i) => i % 251);
    const f = await core.createFile(phone.device.id, phone.secret, { to: pc.device.id, name: 'bakery photo.jpg', mime: 'image/jpeg', size: bytes.length, sha256: await sha(bytes) });
    expect(f).toMatchObject({ chunks: 2, status: 'uploading', fromDeviceId: phone.device.id, toDeviceId: pc.device.id });
    // A piece of the wrong size, or from another device, is refused.
    await expect(core.putChunk(phone.device.id, phone.secret, f.transferId, 0, bytes.slice(0, 10))).rejects.toThrow(/should be/);
    await expect(core.putChunk(pc.device.id, pc.secret, f.transferId, 0, bytes.slice(0, FILE_CHUNK_BYTES))).rejects.toThrow(/No such file from this device/);
    await core.putChunk(phone.device.id, phone.secret, f.transferId, 0, bytes.slice(0, FILE_CHUNK_BYTES));
    await expect(core.finishFile(phone.device.id, phone.secret, f.transferId)).rejects.toThrow(/Piece 2 of 2 has not arrived/);
    await core.putChunk(phone.device.id, phone.secret, f.transferId, 1, bytes.slice(FILE_CHUNK_BYTES));
    expect((await core.finishFile(phone.device.id, phone.secret, f.transferId)).status).toBe('ready');
    // Only the PC may read it.
    await expect(core.getChunk(phone.device.id, phone.secret, f.transferId, 0)).rejects.toThrow(/No such file for this device/);
    const got = new Uint8Array([...(await core.getChunk(pc.device.id, pc.secret, f.transferId, 0)), ...(await core.getChunk(pc.device.id, pc.secret, f.transferId, 1))]);
    expect(await sha(got)).toBe(await sha(bytes));
    const done = await core.receivedFile(pc.device.id, pc.secret, f.transferId, 'Saved on the PC in C:\\Users\\ana\\Downloads\\Keo\\bakery photo.jpg');
    expect(done).toMatchObject({ status: 'delivered', note: expect.stringContaining('Downloads') });
    expect([...data.keys()].some((k) => k.startsWith('fc:'))).toBe(false);
    expect((await core.snapshot()).activity[0]!.title).toBe('Phone sent “bakery photo.jpg”');
  });

  it('refuses a damaged file, cleans names, and keeps to the size limits', async () => {
    const { core, pc, phone } = await setup();
    const bytes = new Uint8Array(100).fill(7);
    const f = await core.createFile(phone.device.id, phone.secret, { to: pc.device.id, name: '..\\..\\Windows\\evil<>.exe', size: 100, sha256: 'a'.repeat(64) });
    expect(f.name).not.toMatch(/[\\<>]/);
    await core.putChunk(phone.device.id, phone.secret, f.transferId, 0, bytes);
    await expect(core.finishFile(phone.device.id, phone.secret, f.transferId)).rejects.toThrow(/damaged/);
    expect((await core.snapshot()).files[0]!.status).toBe('failed');
    await expect(core.createFile(phone.device.id, phone.secret, { to: pc.device.id, name: 'big.mp4', size: 26 * 1024 * 1024, sha256: 'b'.repeat(64) })).rejects.toThrow(/over 25 MB need the latest Keo/);
    await expect(core.createFile(phone.device.id, phone.secret, { to: pc.device.id, name: 'huge.mp4', size: 201 * 1024 * 1024, sha256: 'b'.repeat(64), check: 'pieces' })).rejects.toThrow(/up to 200 MB/);
    await expect(core.createFile(phone.device.id, phone.secret, { to: phone.device.id, name: 'x', size: 1, sha256: 'c'.repeat(64) })).rejects.toThrow(/not on your account/);
    await expect(core.createFile(phone.device.id, 'wrong-secret', { to: pc.device.id, name: 'x', size: 1, sha256: 'c'.repeat(64) })).rejects.toThrow(/not connected/);
    for (let i = 0; i < 2; i++) await core.createFile(phone.device.id, phone.secret, { to: pc.device.id, name: `v${i}.mp4`, size: 200 * 1024 * 1024, sha256: 'd'.repeat(64), check: 'pieces' });
    await core.createFile(phone.device.id, phone.secret, { to: pc.device.id, name: 'v2.mp4', size: 95 * 1024 * 1024, sha256: 'd'.repeat(64), check: 'pieces' });
    await expect(core.createFile(phone.device.id, phone.secret, { to: pc.device.id, name: 'one more.mp4', size: 10 * 1024 * 1024, sha256: 'e'.repeat(64) })).rejects.toThrow(/Too many files are waiting/);
  });

  it('deletes a file nobody picked up after 24 hours, and files of a removed device', async () => {
    const { core, data, tick, pc, phone } = await setup();
    const bytes = new Uint8Array(10).fill(1);
    const f = await core.createFile(pc.device.id, pc.secret, { to: phone.device.id, name: 'cut.mp4', mime: 'video/mp4', size: 10, sha256: await sha(bytes) });
    await core.putChunk(pc.device.id, pc.secret, f.transferId, 0, bytes);
    await core.finishFile(pc.device.id, pc.secret, f.transferId);
    tick(24 * 60 * 60 * 1000 + 1);
    await core.sweep();
    expect((await core.snapshot()).files[0]).toMatchObject({ status: 'expired', note: 'Not picked up within 24 hours.' });
    expect([...data.keys()].some((k) => k.startsWith('fc:'))).toBe(false);

    const g = await core.createFile(pc.device.id, pc.secret, { to: phone.device.id, name: 'doc.pdf', size: 10, sha256: await sha(bytes) });
    await core.putChunk(pc.device.id, pc.secret, g.transferId, 0, bytes);
    await core.revoke(phone.device.id);
    expect((await core.snapshot()).files.find((x) => x.transferId === g.transferId)).toMatchObject({ status: 'expired', note: 'The device was removed from your account.' });
  });

  describe('big files, checked piece by piece', () => {
    const big = (pieces: number, extra = 777) => new Uint8Array(pieces * FILE_CHUNK_BYTES + extra).map((_, i) => (i * 7 + (i >> 13)) % 253);
    const piecesSha = async (b: Uint8Array) => {
      const hs: string[] = [];
      for (let o = 0; o < b.length; o += FILE_CHUNK_BYTES) hs.push(await sha(b.slice(o, o + FILE_CHUNK_BYTES)));
      return sha(pieceDigestsJoined(hs));
    };

    it('takes a big file without joining it, gives every piece back, then deletes pieces and fingerprints', async () => {
      const { core, data, pc, phone } = await setup();
      const bytes = big(3);
      const f = await core.createFile(pc.device.id, pc.secret, { to: phone.device.id, name: 'export.mp4', mime: 'video/mp4', size: bytes.length, sha256: await piecesSha(bytes), check: 'pieces' });
      expect(f).toMatchObject({ check: 'pieces', chunks: 4 });
      for (let n = 0; n < 3; n++) await core.putChunk(pc.device.id, pc.secret, f.transferId, n, bytes.slice(n * FILE_CHUNK_BYTES, (n + 1) * FILE_CHUNK_BYTES));
      await expect(core.finishFile(pc.device.id, pc.secret, f.transferId)).rejects.toThrow(/Piece 4 of 4 has not arrived/);
      await core.putChunk(pc.device.id, pc.secret, f.transferId, 3, bytes.slice(3 * FILE_CHUNK_BYTES));
      expect((await core.finishFile(pc.device.id, pc.secret, f.transferId)).status).toBe('ready');
      const back = new Uint8Array(bytes.length);
      for (let n = 0; n < 4; n++) back.set(await core.getChunk(phone.device.id, phone.secret, f.transferId, n), n * FILE_CHUNK_BYTES);
      expect(await piecesSha(back)).toBe(f.sha256);
      await core.receivedFile(phone.device.id, phone.secret, f.transferId, 'Saved on the phone.');
      expect([...data.keys()].some((k) => k.startsWith('fc:') || k.startsWith('fh:'))).toBe(false);
    });

    it('refuses a big file when one piece was changed on the way', async () => {
      const { core, data, pc, phone } = await setup();
      const bytes = big(1);
      const f = await core.createFile(pc.device.id, pc.secret, { to: phone.device.id, name: 'cut.mp4', size: bytes.length, sha256: await piecesSha(bytes), check: 'pieces' });
      const bad = bytes.slice(FILE_CHUNK_BYTES);
      bad[5] = bad[5]! ^ 1;
      await core.putChunk(pc.device.id, pc.secret, f.transferId, 0, bytes.slice(0, FILE_CHUNK_BYTES));
      await core.putChunk(pc.device.id, pc.secret, f.transferId, 1, bad);
      await expect(core.finishFile(pc.device.id, pc.secret, f.transferId)).rejects.toThrow(/damaged/);
      expect((await core.snapshot()).files[0]!.status).toBe('failed');
      expect([...data.keys()].some((k) => k.startsWith('fc:') || k.startsWith('fh:'))).toBe(false);
    });

    it('keeps the version a device reports when it connects', async () => {
      const { core, pc } = await setup();
      await core.connected(pc.device.id, '1.27.1');
      expect((await core.snapshot()).devices.find((d) => d.id === pc.device.id)!.appVersion).toBe('1.27.1');
      await core.connected(pc.device.id, 'not a version!');
      expect((await core.snapshot()).devices.find((d) => d.id === pc.device.id)!.appVersion).toBe('1.27.1');
    });
  });
});
