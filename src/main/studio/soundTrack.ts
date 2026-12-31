import fs from 'node:fs';
import path from 'node:path';
import { adtsHeader } from './audioTrack';
import { Mp4Reader } from './mp4';

/**
 * The sound of files that are not a plain MP4 with AAC: MKV, WebM, MP3, WAV, and MP4 with Opus or MP3
 * inside. Any stretch is copied out without decoding the rest, in a form the render window can decode,
 * so a two-hour film is heard piece by piece whatever it was saved as.
 */
export interface SoundRange {
  data: Buffer;
  /** When its first packet plays (seconds into the file). */
  start: number;
  type: string;
}
type Kind = 'aac' | 'mp3' | 'opus' | 'vorbis' | 'flac';
interface Packet {
  offset: number;
  size: number;
  time: number;
}
interface Track {
  kind: Kind;
  description: Buffer | null;
  channels: number;
  rate: number;
  /** Bytes every packet starts with, kept once in the file's header (some MKV files). */
  prefix: Buffer | null;
  packets: Packet[];
}

const TYPES: Record<Kind, string> = { aac: 'audio/aac', mp3: 'audio/mpeg', opus: 'audio/ogg', vorbis: 'audio/ogg', flac: 'audio/flac' };

export class SoundTrack {
  private constructor(
    private readonly fd: number,
    /** Null: there is sound, but in a form only Windows can turn into something else (Dolby, DTS). */
    private readonly track: Track | null,
    private readonly wav: { data: number; end: number; header: Buffer; bytes: number; align: number } | null = null,
  ) {}

  get readable(): boolean {
    return !!(this.track?.packets.length || this.wav);
  }

  /** Null: no sound found, or not a file Keo knows from the inside. */
  static async open(file: string): Promise<SoundTrack | null> {
    const ext = path.extname(file).toLowerCase();
    const fd = fs.openSync(file, 'r');
    try {
      if (/^\.(mkv|webm|mka)$/.test(ext)) {
        const t = await matroska(fd);
        if (t !== undefined) return new SoundTrack(fd, t);
      } else if (ext === '.mp3') return new SoundTrack(fd, await mp3(fd));
      else if (ext === '.wav') {
        const w = wave(fd);
        if (w) return new SoundTrack(fd, null, w);
      } else {
        const r = Mp4Reader.open(file);
        try {
          const a = r?.audio();
          if (a) {
            const kind: Kind | null = a.format === 'mp4a' && a.description ? 'aac' : a.format === 'mp4a' || a.format === '.mp3' ? 'mp3' : a.codec === 'opus' && a.description ? 'opus' : null;
            const ok = kind === 'mp3' ? isMp3(r!.sample(a.samples[0]!)) : kind === 'aac' ? !!adtsHeader(a.description!, 1) : !!kind;
            return new SoundTrack(fd, ok ? { kind: kind!, description: a.description, channels: a.channels, rate: a.sampleRate, prefix: null, packets: a.samples } : null);
          }
        } finally {
          r?.close();
        }
      }
    } catch {
      /* not one Keo can read */
    }
    fs.closeSync(fd);
    return null;
  }

  range(from: number, to: number): SoundRange | null {
    if (this.wav) return this.waveRange(from, to);
    const t = this.track;
    if (!t?.packets.length || !(to > from)) return null;
    let lo = 0;
    let hi = t.packets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (t.packets[mid]!.time <= from) lo = mid;
      else hi = mid - 1;
    }
    const mine: Packet[] = [];
    for (let i = lo; i < t.packets.length && t.packets[i]!.time < to; i++) mine.push(t.packets[i]!);
    if (!mine.length) return null;
    const data = mine.map((p) => {
      const b = Buffer.alloc(p.size);
      fs.readSync(this.fd, b, 0, p.size, p.offset);
      return t.prefix ? Buffer.concat([t.prefix, b]) : b;
    });
    const start = mine[0]!.time;
    const out = (d: Buffer): SoundRange => ({ data: d, start, type: TYPES[t.kind] });
    if (t.kind === 'aac') return out(Buffer.concat(data.flatMap((b) => [adtsHeader(t.description!, b.length)!, b])));
    if (t.kind === 'mp3') return out(Buffer.concat(data));
    if (t.kind === 'flac') return out(Buffer.concat([t.description!, ...data]));
    if (t.kind === 'opus') {
      const head = Buffer.from(t.description!);
      // Nothing is skipped at the start: the stretch begins in the middle of the sound.
      head.writeUInt16LE(0, 10);
      return out(ogg([head, OPUS_TAGS], data, (b) => opusSamples(b)));
    }
    const heads = vorbisHeads(t.description!);
    if (!heads) return null;
    // A packet's length in Vorbis hangs on its neighbour: the times of the file say it as well.
    const each = mine.map((p, i) => Math.max(0, Math.round(((mine[i + 1]?.time ?? p.time + 0.03) - p.time) * t.rate)));
    return out(ogg(heads, data, (_b, i) => each[i]!));
  }

  private waveRange(from: number, to: number): SoundRange | null {
    const w = this.wav!;
    const at = (s: number) => Math.min(w.end, w.data + Math.floor((s * w.bytes) / w.align) * w.align);
    const [a, b] = [at(from), at(to)];
    if (b <= a) return null;
    const data = Buffer.alloc(b - a);
    fs.readSync(this.fd, data, 0, data.length, a);
    const head = Buffer.from(w.header);
    head.writeUInt32LE(head.length - 8 + data.length, 4);
    head.writeUInt32LE(data.length, head.length - 4);
    return { data: Buffer.concat([head, data]), start: (a - w.data) / w.bytes, type: 'audio/wav' };
  }

  close(): void {
    try {
      fs.closeSync(this.fd);
    } catch {
      /* closed already */
    }
  }
}

/** Reads a file in windows, giving the app room to answer in between (a film has hundreds of thousands of blocks). */
class Windowed {
  private buf = Buffer.alloc(0);
  private from = 0;
  private reads = 0;
  readonly size: number;
  constructor(
    private readonly fd: number,
    private readonly window: number,
  ) {
    this.size = fs.fstatSync(fd).size;
  }
  async at(offset: number, n: number): Promise<Buffer | null> {
    if (offset < 0 || offset + n > this.size) return null;
    if (offset < this.from || offset + n > this.from + this.buf.length) {
      if (++this.reads % 500 === 0) await new Promise((r) => setImmediate(r));
      const b = Buffer.alloc(Math.min(Math.max(n, this.window), this.size - offset));
      fs.readSync(this.fd, b, 0, b.length, offset);
      this.buf = b;
      this.from = offset;
    }
    return this.buf.subarray(offset - this.from, offset - this.from + n);
  }
}

// ---------------------------------------------------------------- Matroska (MKV, WebM)

/** A length number: how many bytes it takes, and its value (−1: not said, as in live recordings). */
function vint(b: Buffer, at: number): { value: number; bytes: number } | null {
  const first = b[at];
  if (!first) return null;
  const bytes = Math.clz32(first) - 23;
  if (at + bytes > b.length) return null;
  let value = first & (0xff >> bytes);
  let ones = value === 0xff >> bytes;
  for (let i = 1; i < bytes; i++) {
    value = value * 256 + b[at + i]!;
    ones &&= b[at + i] === 0xff;
  }
  return { value: ones ? -1 : value, bytes };
}
const uint = (b: Buffer) => b.reduce((n, x) => n * 256 + x, 0);
const float = (b: Buffer) => (b.length === 8 ? b.readDoubleBE(0) : b.length === 4 ? b.readFloatBE(0) : 0);

function elements(b: Buffer): Array<{ id: number; data: Buffer }> {
  const out: Array<{ id: number; data: Buffer }> = [];
  for (let at = 0; at < b.length; ) {
    const idBytes = b[at] ? Math.clz32(b[at]!) - 23 : 0;
    const size = idBytes ? vint(b, at + idBytes) : null;
    if (!size || size.value < 0) break;
    const data = at + idBytes + size.bytes;
    out.push({ id: uint(b.subarray(at, at + idBytes)), data: b.subarray(data, data + size.value) });
    at = data + size.value;
  }
  return out;
}

/** The sound of an MKV or WebM (null: sound Keo cannot copy, undefined: none). */
async function matroska(fd: number): Promise<Track | null | undefined> {
  const r = new Windowed(fd, 4096);
  let scale = 1e6;
  let number = -1;
  let lasts = 0;
  let track: Track | null | undefined;
  let cluster = 0;
  for (let at = 0; at < r.size; ) {
    const head = await r.at(at, Math.min(12, r.size - at));
    if (!head?.[0]) break;
    const idBytes = Math.clz32(head[0]) - 23;
    const size = vint(head, idBytes);
    if (idBytes > 4 || !size) break;
    const id = uint(head.subarray(0, idBytes));
    const data = at + idBytes + size.bytes;
    // The film itself, a cluster and a block group are stepped into; everything else is read or passed.
    if (id === 0x18538067 || id === 0x1f43b675 || id === 0xa0) {
      at = data;
      continue;
    }
    if (size.value < 0) break;
    const next = data + size.value;
    if (id === 0x1549a966) {
      for (const e of elements(Buffer.from((await r.at(data, size.value)) ?? []))) if (e.id === 0x2ad7b1) scale = uint(e.data);
    } else if (id === 0x1654ae6b) {
      const all = elements(Buffer.from((await r.at(data, size.value)) ?? []))
        .filter((e) => e.id === 0xae)
        .map((e) => elements(e.data));
      const get = (t: ReturnType<typeof elements>, k: number) => t.find((e) => e.id === k)?.data;
      const sounds = all.filter((t) => uint(get(t, 0x83) ?? Buffer.alloc(0)) === 2);
      const mine = sounds.find((t) => uint(get(t, 0x88) ?? Buffer.from([1])) === 1) ?? sounds[0];
      if (!mine) return undefined;
      number = uint(get(mine, 0xd7) ?? Buffer.alloc(0));
      lasts = uint(get(mine, 0x23e383) ?? Buffer.alloc(0)) / 1e9;
      const codec = (get(mine, 0x86) ?? Buffer.alloc(0)).toString('latin1');
      const own = get(mine, 0x63a2);
      const audio = elements(get(mine, 0xe1) ?? Buffer.alloc(0));
      const packing = get(mine, 0x6d80);
      let prefix: Buffer | null = null;
      let packed = false;
      if (packing)
        for (const one of elements(packing).filter((e) => e.id === 0x6240)) {
          const how = elements(elements(one.data).find((e) => e.id === 0x5034)?.data ?? Buffer.alloc(0));
          if (uint(how.find((e) => e.id === 0x4254)?.data ?? Buffer.alloc(0)) === 3) prefix = Buffer.from(how.find((e) => e.id === 0x4255)?.data ?? []);
          else packed = true;
        }
      const kind: Kind | null = /^A_AAC/.test(codec) ? 'aac' : codec === 'A_OPUS' ? 'opus' : codec === 'A_VORBIS' ? 'vorbis' : codec === 'A_MPEG/L3' ? 'mp3' : codec === 'A_FLAC' ? 'flac' : null;
      const description = own ? Buffer.from(own) : null;
      const ready = kind && !packed && (kind === 'mp3' || (!!description && (kind !== 'aac' || !!adtsHeader(description, 1))));
      if (!ready) return null;
      track = { kind, description, prefix, rate: float(audio.find((e) => e.id === 0xb5)?.data ?? Buffer.alloc(0)) || 48000, channels: uint(audio.find((e) => e.id === 0x9f)?.data ?? Buffer.from([1])), packets: [] };
    } else if (id === 0xe7) cluster = uint(Buffer.from((await r.at(data, size.value)) ?? []));
    else if ((id === 0xa3 || id === 0xa1) && track) {
      const b = await r.at(data, Math.min(size.value, 16));
      const n = b ? vint(b, 0) : null;
      if (b && n && n.value === number) {
        const time = ((cluster + b.readInt16BE(n.bytes)) * scale) / 1e9;
        const lacing = (b[n.bytes + 2]! >> 1) & 3;
        const body = data + n.bytes + 3;
        if (!lacing) track.packets.push({ offset: body, size: next - body, time });
        else {
          const inside = await r.at(body, next - body);
          if (inside) laced(inside, lacing).forEach((p, i, all) => track!.packets.push({ offset: body + p.offset, size: p.size, time: time + i * (lasts || 0.026 / Math.max(1, all.length)) }));
        }
      }
    }
    at = next;
  }
  return track;
}

/** Several packets kept in one block: their places. */
function laced(b: Buffer, how: number): Array<{ offset: number; size: number }> {
  const count = b[0]! + 1;
  let at = 1;
  const sizes: number[] = [];
  if (how === 2) sizes.push(...new Array<number>(count).fill(Math.floor((b.length - 1) / count)));
  else {
    for (let i = 0; i < count - 1; i++) {
      if (how === 1) {
        let n = 0;
        let x: number;
        do {
          x = b[at++]!;
          n += x;
        } while (x === 255 && at < b.length);
        sizes.push(n);
      } else {
        const v = vint(b, at);
        if (!v) return [];
        at += v.bytes;
        // After the first, each size is the difference from the one before (a signed number).
        sizes.push(i ? sizes[i - 1]! + v.value - (2 ** (7 * v.bytes - 1) - 1) : v.value);
      }
    }
    sizes.push(b.length - at - sizes.reduce((x, y) => x + y, 0));
  }
  return sizes.flatMap((size) => {
    const offset = at;
    at += size;
    return size > 0 && at <= b.length ? [{ offset, size }] : [];
  });
}

// ---------------------------------------------------------------- MP3 and WAV

const RATES = [44100, 48000, 32000];
const BITRATES = { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] } as const;
/** An MP3 frame's length in bytes and seconds, from its first four bytes. */
function mp3Frame(b: Buffer): { bytes: number; seconds: number; rate: number; channels: number } | null {
  if (b.length < 4 || b[0] !== 0xff || (b[1]! & 0xe0) !== 0xe0) return null;
  const version = (b[1]! >> 3) & 3;
  const layer = (b[1]! >> 1) & 3;
  const kbps = BITRATES[version === 3 ? 1 : 2][b[2]! >> 4];
  const base = RATES[(b[2]! >> 2) & 3];
  if (version === 1 || layer !== 1 || !kbps || !base) return null;
  const rate = base / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const samples = version === 3 ? 1152 : 576;
  return { bytes: Math.floor((samples * kbps * 125) / rate) + ((b[2]! >> 1) & 1), seconds: samples / rate, rate, channels: b[3]! >> 6 === 3 ? 1 : 2 };
}
const isMp3 = (b: Buffer) => !!mp3Frame(b);

async function mp3(fd: number): Promise<Track | null> {
  const r = new Windowed(fd, 256 * 1024);
  let at = 0;
  const tag = await r.at(0, 10);
  if (tag?.toString('latin1', 0, 3) === 'ID3') at = 10 + ((tag[6]! & 127) << 21) + ((tag[7]! & 127) << 14) + ((tag[8]! & 127) << 7) + (tag[9]! & 127);
  const packets: Packet[] = [];
  let time = 0;
  let rate = 44100;
  let channels = 2;
  let lost = 0;
  while (at + 4 <= r.size && lost < 200_000) {
    const f = mp3Frame((await r.at(at, 4))!);
    if (!f || at + f.bytes > r.size) {
      at++;
      lost++;
      continue;
    }
    ({ rate, channels } = f);
    packets.push({ offset: at, size: f.bytes, time });
    time += f.seconds;
    at += f.bytes;
  }
  return packets.length > 3 ? { kind: 'mp3', description: null, channels, rate, prefix: null, packets } : null;
}

function wave(fd: number): { data: number; end: number; header: Buffer; bytes: number; align: number } | null {
  const size = fs.fstatSync(fd).size;
  const head = Buffer.alloc(12);
  fs.readSync(fd, head, 0, 12, 0);
  if (head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WAVE') return null;
  let fmt: Buffer | null = null;
  for (let at = 12; at + 8 <= size; ) {
    const h = Buffer.alloc(8);
    fs.readSync(fd, h, 0, 8, at);
    const n = h.readUInt32LE(4);
    const id = h.toString('latin1', 0, 4);
    if (id === 'fmt ' && n >= 16 && n < 200) {
      fmt = Buffer.alloc(8 + n);
      fs.readSync(fd, fmt, 0, fmt.length, at);
    } else if (id === 'data' && fmt) {
      const bytes = fmt.readUInt32LE(16);
      const align = fmt.readUInt16LE(20);
      return bytes && align ? { data: at + 8, end: Math.min(size, at + 8 + n), header: Buffer.concat([head, fmt, Buffer.from('data\0\0\0\0', 'latin1')]), bytes, align } : null;
    }
    at += 8 + n + (n % 2);
  }
  return null;
}

// ---------------------------------------------------------------- Ogg (how Opus and Vorbis travel on their own)

const OPUS_TAGS = Buffer.concat([Buffer.from('OpusTags', 'latin1'), Buffer.from([3, 0, 0, 0]), Buffer.from('Keo', 'latin1'), Buffer.alloc(4)]);

/** Samples (at 48 kHz) in one Opus packet, from its first byte. */
function opusSamples(b: Buffer): number {
  const toc = b[0] ?? 0;
  const config = toc >> 3;
  const frame = config < 12 ? [480, 960, 1920, 2880][config & 3]! : config < 16 ? [480, 960][config & 1]! : [120, 240, 480, 960][config & 3]!;
  const count = [1, 2, 2, (b[1] ?? 1) & 63][toc & 3]!;
  return frame * count;
}

/** The three headers a Vorbis track keeps together. */
function vorbisHeads(own: Buffer): Buffer[] | null {
  if (own[0] !== 2) return null;
  const parts = laced(own, 1);
  return parts.length === 3 ? parts.map((p) => own.subarray(p.offset, p.offset + p.size)) : null;
}

const CRC = Array.from({ length: 256 }, (_, i) => {
  let c = i << 24;
  for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
  return c >>> 0;
});

function ogg(heads: Buffer[], packets: Buffer[], samples: (b: Buffer, i: number) => number): Buffer {
  const pages: Buffer[] = [];
  let sequence = 0;
  const page = (list: Buffer[], granule: number, flags: number) => {
    const table = list.flatMap((b) => [...new Array<number>(Math.floor(b.length / 255)).fill(255), b.length % 255]);
    const h = Buffer.alloc(27 + table.length);
    h.write('OggS', 0, 'latin1');
    h[5] = flags;
    h.writeBigInt64LE(BigInt(granule), 6);
    h.writeUInt32LE(0x6b656f, 14);
    h.writeUInt32LE(sequence++, 18);
    h[26] = table.length;
    Buffer.from(table).copy(h, 27);
    const whole = Buffer.concat([h, ...list]);
    let crc = 0;
    for (const x of whole) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ x) & 255]!) >>> 0;
    whole.writeUInt32LE(crc, 22);
    pages.push(whole);
  };
  page([heads[0]!], 0, 2);
  // The other headers have a page each: they can be longer than one page's table for Vorbis.
  for (const b of heads.slice(1)) pages.push(...long(b));
  let granule = 0;
  let list: Buffer[] = [];
  let room = 0;
  packets.forEach((b, i) => {
    const need = Math.floor(b.length / 255) + 1;
    if (need > 255) return;
    if (list.length && room + need > 255) {
      page(list, granule, 0);
      list = [];
      room = 0;
    }
    list.push(b);
    room += need;
    granule += samples(b, i);
  });
  if (list.length) page(list, granule, 4);
  return Buffer.concat(pages);

  /** One packet over as many pages as it needs. */
  function long(b: Buffer): Buffer[] {
    const before = pages.length;
    const most = 255 * 255;
    for (let at = 0, first = true; at <= b.length; at += most, first = false) {
      const part = b.subarray(at, at + most);
      if (part.length < most) {
        page([part], 0, first ? 0 : 1);
        break;
      }
      // A full page that goes on: its table holds only 255s.
      const h = Buffer.alloc(27 + 255, 255);
      h.fill(0, 0, 27);
      h.write('OggS', 0, 'latin1');
      h[5] = first ? 0 : 1;
      h.writeBigInt64LE(-1n, 6);
      h.writeUInt32LE(0x6b656f, 14);
      h.writeUInt32LE(sequence++, 18);
      h[26] = 255;
      const whole = Buffer.concat([h, part]);
      let crc = 0;
      for (const x of whole) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ x) & 255]!) >>> 0;
      whole.writeUInt32LE(crc, 22);
      pages.push(whole);
    }
    return pages.splice(before);
  }
}
