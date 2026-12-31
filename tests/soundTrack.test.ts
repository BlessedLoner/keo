import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { aacRange } from '../src/main/studio/audioTrack';
import { Mp4Reader } from '../src/main/studio/mp4';
import { SoundTrack } from '../src/main/studio/soundTrack';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const save = (name: string, data: Buffer) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'keo-sound-'));
  dirs.push(d);
  fs.writeFileSync(path.join(d, name), data);
  return path.join(d, name);
};
const u32 = (...n: number[]) => Buffer.from(n.flatMap((x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]));
const box = (type: string, ...parts: Buffer[]) => {
  const data = Buffer.concat(parts);
  return Buffer.concat([u32(data.length + 8), Buffer.from(type, 'latin1'), data]);
};
const zeros = (n: number) => Buffer.alloc(n);

/** A video saved in pieces the way YouTube does it: an empty main table, then moof + mdat for each piece. */
function pieces(o: { cut?: number } = {}): { file: Buffer; sound: (i: number) => Buffer } {
  const ASC = Buffer.from([0x12, 0x10]);
  const esds = box('esds', u32(0), Buffer.from([3, 25, 0, 2, 0, 4, 17, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, ASC.length]), ASC, Buffer.from([6, 1, 2]));
  const empty = [box('stts', u32(0, 0)), box('stsc', u32(0, 0)), box('stsz', u32(0, 0, 0)), box('stco', u32(0, 0))];
  const trak = (id: number, scale: number, handler: string, entry: Buffer) =>
    box('trak', box('tkhd', u32(0, 0, 0, id), zeros(64)), box('mdia', box('mdhd', u32(0, 0, 0, scale, 0, 0)), box('hdlr', u32(0, 0), Buffer.from(handler, 'latin1'), zeros(13)), box('minf', box('stbl', box('stsd', u32(0, 1), entry), ...empty))));
  const video = box('avc1', zeros(24), Buffer.from([2, 0x80, 1, 0x68]), zeros(50), box('avcC', Buffer.from([1, 0x64, 0, 0x1f, 0xff])));
  const audio = box('mp4a', zeros(16), Buffer.from([0, 2, 0, 16, 0, 0, 0, 0]), u32(44100 * 65536), esds);
  const moov = box('moov', trak(1, 1000, 'vide', video), trak(2, 44100, 'soun', audio), box('mvex', box('trex', u32(0, 1, 1, 0, 0, 0)), box('trex', u32(0, 2, 1, 1024, 0, 0))));
  const out: Buffer[] = [box('ftyp', Buffer.from('isom', 'latin1'), u32(0)), moov];
  const sound = (i: number) => Buffer.alloc(20 + (i % 7), i);
  for (let k = 0; k < 10; k++) {
    // Five pictures (40 ms each, the second shown later), then their sound: the lengths are in the piece.
    const pics = [0, 1, 2, 3, 4].map((i) => Buffer.alloc(30 + i, 200));
    const heard = Array.from({ length: 9 }, (_, i) => sound(k * 9 + i));
    const moof = (at: number) =>
      box(
        'moof',
        box('mfhd', u32(0, k + 1)),
        box('traf', box('tfhd', u32(0x20028, 1, 40, 0x10000)), box('tfdt', u32(0, k * 200)), box('trun', u32(0xa05, 5, at, 0x2000000), ...pics.flatMap((p, i) => [u32(p.length, i === 1 ? 80 : 0)]))),
        box('traf', box('tfhd', u32(0x20000, 2)), box('tfdt', u32(0x1000000, 0, k * 9 * 1024)), box('trun', u32(0x201, 9, at + 160), ...heard.map((h) => u32(h.length)))),
      );
    const size = moof(0).length;
    out.push(moof(size + 8), box('mdat', ...pics, ...heard));
  }
  const file = Buffer.concat(out);
  return { file: o.cut ? file.subarray(0, file.length - o.cut) : file, sound };
}

describe('an MP4 saved in many small pieces', () => {
  it('is read like any other: pictures, their order and key frames, and every packet of sound', () => {
    const { file, sound } = pieces();
    const r = Mp4Reader.open(save('youtube.mp4', file))!;
    const v = r.video()!;
    const a = r.audio()!;
    expect([v.samples.length, a.samples.length]).toEqual([50, 90]);
    expect(v.duration).toBeCloseTo(2, 3);
    expect(v.samples.filter((s) => s.key).map((s) => s.time)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6, 1.8]);
    expect(v.samples[1]!.time).toBeCloseTo(0.12, 5);
    a.samples.forEach((s, i) => {
      expect(s.time).toBeCloseTo((i * 1024) / 44100, 5);
      expect(r.sample(s).equals(sound(i))).toBe(true);
    });
    // A stretch in the middle, as Keo listens to it.
    const got = aacRange(r, 1, 1.5)!;
    expect(got.start).toBeCloseTo((43 * 1024) / 44100, 3);
    expect(got.data.length).toBeGreaterThan(200);
    r.close();
  });

  it('a download that stopped early gives what is there', () => {
    const r = Mp4Reader.open(save('half.mp4', pieces({ cut: 700 }).file))!;
    expect(r.audio()!.samples.length).toBeGreaterThan(60);
    expect(r.audio()!.samples.length).toBeLessThan(90);
    r.close();
  });
});

// ---------------------------------------------------------------- Matroska

const el = (id: number[], data: Buffer, unknown = false) => {
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(data.length) | (1n << 56n));
  return Buffer.concat([Buffer.from(id), unknown ? Buffer.from([1, 255, 255, 255, 255, 255, 255, 255]) : size, data]);
};
const n = (x: number) => Buffer.from([(x >> 16) & 255, (x >> 8) & 255, x & 255]);
function mkv(o: { codec: string; own?: Buffer; live?: boolean; lace?: boolean; strip?: Buffer; packet: (i: number) => Buffer; count: number; each: number }): Buffer {
  const track = (num: number, type: number, codec: string, more: Buffer[] = []) => el([0xae], Buffer.concat([el([0xd7], n(num)), el([0x83], n(type)), el([0x86], Buffer.from(codec, 'latin1')), ...more]));
  const packing = o.strip ? [el([0x6d, 0x80], el([0x62, 0x40], el([0x50, 0x34], Buffer.concat([el([0x42, 0x54], n(3)), el([0x42, 0x55], o.strip)]))))] : [];
  const tracks = el([0x16, 0x54, 0xae, 0x6b], Buffer.concat([track(1, 1, 'V_VP9'), track(2, 2, o.codec, [...(o.own ? [el([0x63, 0xa2], o.own)] : []), el([0x23, 0xe3, 0x83], u32(o.each * 1e6)), ...packing])]));
  const clusters: Buffer[] = [];
  const block = (num: number, at: number, flags: number, data: Buffer) => el([0xa3], Buffer.concat([Buffer.from([0x80 | num, at >> 8, at & 255, flags]), data]));
  const step = o.lace ? 3 : 1;
  for (let i = 0; i < o.count; i += 30) {
    const blocks: Buffer[] = [block(1, 0, 0x80, Buffer.alloc(9000, 1))];
    for (let k = i; k < Math.min(o.count, i + 30); k += step) {
      const at = (k - i) * o.each;
      if (o.lace) {
        const three = [0, 1, 2].map((x) => o.packet(k + x));
        // The first length, then the difference to the next one.
        blocks.push(block(2, at, 0x06, Buffer.concat([Buffer.from([2, 0x80 | three[0]!.length, 0x80 | (three[1]!.length - three[0]!.length + 63)]), ...three])));
      } else blocks.push(block(2, at, 0x80, o.packet(k)));
    }
    clusters.push(el([0x1f, 0x43, 0xb6, 0x75], Buffer.concat([el([0xe7], n(i * o.each)), ...blocks]), o.live));
  }
  return Buffer.concat([el([0x1a, 0x45, 0xdf, 0xa3], n(1)), el([0x18, 0x53, 0x80, 0x67], Buffer.concat([el([0x15, 0x49, 0xa9, 0x66], el([0x2a, 0xd7, 0xb1], n(1_000_000))), tracks, ...clusters]), o.live)]);
}
const opusHead = Buffer.concat([Buffer.from('OpusHead', 'latin1'), Buffer.from([1, 2, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0])]);
/** The packets inside an Ogg file. */
function unogg(b: Buffer): { packets: Buffer[]; granules: number[]; flags: number[] } {
  const packets: Buffer[] = [];
  const granules: number[] = [];
  const flags: number[] = [];
  let open = Buffer.alloc(0);
  for (let at = 0; at < b.length; ) {
    expect(b.toString('latin1', at, at + 4)).toBe('OggS');
    flags.push(b[at + 5]!);
    granules.push(Number(b.readBigInt64LE(at + 6)));
    const table = b.subarray(at + 27, at + 27 + b[at + 26]!);
    at += 27 + table.length;
    for (const x of table) {
      open = Buffer.concat([open, b.subarray(at, at + x)]);
      at += x;
      if (x < 255) {
        packets.push(open);
        open = Buffer.alloc(0);
      }
    }
  }
  return { packets, granules, flags };
}

describe('sound of MKV and WebM', () => {
  // 20 ms packets.
  const packet = (i: number) => Buffer.concat([Buffer.from([0x78]), Buffer.alloc(300 + (i % 5), i)]);
  it.each([['WebM', false], ['a live recording that never says its lengths', true]])('%s: any stretch of Opus, as an Ogg file', async (_name, live) => {
    const t = (await SoundTrack.open(save('a.webm', mkv({ codec: 'A_OPUS', own: opusHead, live, packet, count: 600, each: 20 }))))!;
    expect(t.readable).toBe(true);
    const r = t.range(5, 7)!;
    expect(r.type).toBe('audio/ogg');
    expect(r.start).toBeCloseTo(5, 3);
    const o = unogg(r.data);
    expect(o.packets).toHaveLength(2 + 100);
    expect(o.packets[2]!.equals(packet(250))).toBe(true);
    // Nothing is skipped at the start of a stretch, and its length is right.
    expect(o.packets[0]!.readUInt16LE(10)).toBe(0);
    expect(o.granules.at(-1)).toBe(100 * 960);
    expect([o.flags[0], o.flags.at(-1)]).toEqual([2, 4]);
    expect(t.range(11.9, 60)!.start).toBeCloseTo(11.9, 1);
    t.close();
  });

  it('MKV: AAC, with packets kept three to a block', async () => {
    const small = (i: number) => Buffer.alloc(40 + (i % 3), i);
    const t = (await SoundTrack.open(save('a.mkv', mkv({ codec: 'A_AAC', own: Buffer.from([0x12, 0x10]), lace: true, packet: small, count: 90, each: 23 }))))!;
    const r = t.range(0.69, 1.38)!;
    expect(r.type).toBe('audio/aac');
    expect(r.start).toBeCloseTo(0.69, 2);
    expect(r.data.readUInt16BE(0)).toBe(0xfff1);
    expect(r.data.subarray(7, 7 + 40).equals(small(30))).toBe(true);
    t.close();
  });

  it('MKV: bytes kept once in the header are put back, and Dolby is known to be there but not copied', async () => {
    const frame = (i: number) => Buffer.concat([Buffer.from([0x90, 0x64]), Buffer.alloc(413, i)]);
    const t = (await SoundTrack.open(save('b.mkv', mkv({ codec: 'A_MPEG/L3', strip: Buffer.from([0xff, 0xfb]), packet: frame, count: 60, each: 26 }))))!;
    expect(t.range(0, 0.02)!.data.readUInt32BE(0)).toBe(0xfffb9064);
    t.close();
    const dolby = (await SoundTrack.open(save('film.mkv', mkv({ codec: 'A_AC3', packet: frame, count: 60, each: 32 }))))!;
    expect(dolby.readable).toBe(false);
    dolby.close();
  });

  it('a file that is something else, or broken, is not guessed at', async () => {
    expect(await SoundTrack.open(save('c.mkv', Buffer.from('not a film at all')))).toBeNull();
    expect(await SoundTrack.open(save('c.mp4', Buffer.alloc(500, 7)))).toBeNull();
  });
});

describe('sound files', () => {
  it('MP3: the frames of a stretch, past its tags', async () => {
    const tag = Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([3, 0, 0, 0, 0, 1, 0]), zeros(128)]);
    const frame = (i: number) => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(413, i % 200)]);
    const t = (await SoundTrack.open(save('a.mp3', Buffer.concat([tag, ...Array.from({ length: 400 }, (_, i) => frame(i))]))))!;
    const r = t.range(5, 6)!;
    expect(r.start).toBeCloseTo(4.99, 1);
    expect(r.data.length % 417).toBe(0);
    expect(r.data.length / 417).toBeCloseTo(39, -0.5);
    t.close();
  });

  it('WAV: a stretch with a header of its own', async () => {
    const pcm = Buffer.alloc(8000 * 2 * 10);
    for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(i % 30000, i * 2);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0, 'latin1');
    h.writeUInt32LE(36 + pcm.length, 4);
    h.write('WAVEfmt ', 8, 'latin1');
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20);
    h.writeUInt16LE(1, 22);
    h.writeUInt32LE(8000, 24);
    h.writeUInt32LE(16000, 28);
    h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34);
    h.write('data', 36, 'latin1');
    h.writeUInt32LE(pcm.length, 40);
    const t = (await SoundTrack.open(save('a.wav', Buffer.concat([h, pcm]))))!;
    const r = t.range(2, 3)!;
    expect([r.start, r.data.length, r.data.readUInt32LE(40), r.data.readInt16LE(44)]).toEqual([2, 44 + 16000, 16000, 16000]);
    expect(t.range(9.5, 99)!.data.length).toBe(44 + 8000);
    t.close();
  });
});
