import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { adtsHeader, extractAac } from '../src/main/studio/audioTrack';
import { Mp4Writer } from '../src/main/studio/mp4';
import { tempDir } from './helpers';

const AVCC = Buffer.from([1, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xc0, 0x1e, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80]);
const LC_44K_STEREO = Buffer.from([0x12, 0x10]);

describe('A big video’s sound on its own', () => {
  it('writes the standard ADTS header for each AAC packet', () => {
    expect([...adtsHeader(LC_44K_STEREO, 100)!]).toEqual([0xff, 0xf1, 0x50, 0x80, 0x0d, 0x7f, 0xfc]);
    expect(adtsHeader(Buffer.from([0xf8, 0x00]), 100)).toBeNull(); // not AAC that ADTS can carry
  });

  it('copies the sound packets out of an MP4 without the picture', () => {
    const dir = tempDir('keo-sound-');
    const video = path.join(dir, 'phone.mp4');
    const w = new Mp4Writer(video, { width: 64, height: 64, avcC: AVCC }, { codec: 'aac', sampleRate: 44100, channels: 2, config: LC_44K_STEREO });
    for (let i = 0; i < 20; i++) {
      w.writeVideo(Buffer.alloc(5000, i), i * 100_000, 100_000, i % 10 === 0);
      w.writeAudio(Buffer.alloc(30, i), i * 23_220, 23_220);
    }
    w.finish();
    const out = path.join(dir, 'sound.aac');
    expect(extractAac(video, out)).toBe(true);
    const aac = fs.readFileSync(out);
    expect(aac.length).toBe(20 * (7 + 30)); // only the sound: 20 packets with their headers
    expect([...aac.subarray(0, 2)]).toEqual([0xff, 0xf1]);
    expect(fs.statSync(out).size).toBeLessThan(fs.statSync(video).size / 50);
  });
});
