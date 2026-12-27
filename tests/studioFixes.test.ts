import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AiVideoPending, FalVideo } from '../src/main/studio/aiVideo';
import { EditDnaService } from '../src/main/studio/editDna';
import { openReel } from '../src/main/studio/phoneReel';
import { projectFingerprint, StudioService } from '../src/main/studio/studioService';
import { ReelProject } from '../src/shared/reelProject';
import { stretch } from '../src/shared/stretch';
import { tempDir } from './helpers';

/** One test per Studio bug found before 1.31.0. */

const log = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };

function studioIn(dir: string, o: { length?: number; probe?: (f: string) => Promise<void> } = {}) {
  return new StudioService({
    dir: path.join(dir, 'studio'),
    log: log as never,
    exportsDir: () => path.join(dir, 'Videos'),
    changed: () => undefined,
    probe: async (f: string) => {
      await o.probe?.(f);
      const kind = /\.jpg$/.test(f) ? 'image' : /\.(wav|m4a)$/.test(f) ? 'audio' : 'video';
      return { kind, duration: kind === 'image' ? 0 : (o.length ?? 10), width: kind === 'audio' ? 0 : 1080, height: kind === 'audio' ? 0 : 1920, hasAudio: kind !== 'image' };
    },
  } as never);
}
const put = (dir: string, name: string) => {
  const f = path.join(dir, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, name);
  return f;
};

describe('Edits from the phone', () => {
  const reel = (dir: string, clips: Array<{ seconds: number; speed: number; from?: number }>) => {
    put(dir, 'a.mp4');
    return ReelProject.parse({ v: 1, name: 'Mine', shape: '9:16', files: [{ name: 'a.mp4', bytes: 5 }], clips: clips.map((c) => ({ file: 'a.mp4', photo: false, from: c.from ?? 0, seconds: c.seconds, speed: c.speed, start: 0, volume: 1, fill: true, keys: [], join: 'cut', look: 'none' })), texts: [], captions: null, music: null, sounds: [] });
  };

  it('thirty clips open', async () => {
    const dir = tempDir('keo-reel-');
    const s = studioIn(dir);
    const r = reel(dir, Array.from({ length: 30 }, () => ({ seconds: 2, speed: 1 })));
    const p = await openReel(s, { ...r, clips: r.clips.map((c, i) => ({ ...c, start: i * 2 })) }, dir);
    expect(p.tracks.find((t) => t.name === 'Phone clips')!.clips).toHaveLength(30);
  });

  it('a whole clip at 1.5×, and a file the PC measures a hair shorter, open and leave no black gap', async () => {
    for (const length of [10, 9.998]) {
      const dir = tempDir('keo-reel-');
      const p = await openReel(studioIn(dir, { length }), reel(dir, [{ seconds: 10 / 1.5, speed: 1.5 }]), dir);
      const c = p.tracks.find((t) => t.name === 'Phone clips')!.clips[0] as { duration: number; speed: number; in: number };
      expect(c.duration).toBeCloseTo(6.667, 3);
      expect(c.in + c.duration * c.speed).toBeLessThanOrEqual(length + 0.0011);
      expect(c.speed).toBeGreaterThan(1.49);
    }
  });

  it('nothing half-made stays when it cannot open', async () => {
    const dir = tempDir('keo-reel-');
    const s = studioIn(dir);
    const before = s.list().length;
    vi.spyOn(s, 'edit').mockImplementation(() => {
      throw new Error('no');
    });
    await expect(openReel(s, reel(dir, [{ seconds: 2, speed: 1 }]), dir)).rejects.toThrow();
    expect(s.list().length).toBe(before);
  });
});

describe('Editing goes on while files are added', () => {
  it('what was edited during the import stays, and undo takes only the import back', async () => {
    const dir = tempDir('keo-import-');
    let during: (() => void) | null = null;
    const s = studioIn(dir, { probe: async () => during?.() });
    const p = s.create('Mine', 'vertical');
    const first = (await s.importFiles(p.id, [put(dir, 'one.mp4')])).added[0]!;
    during = () => void s.edit(p.id, [{ op: 'add_media', assetId: first.id, start: 0, duration: 3 }]);
    const r = await s.importFiles(p.id, [put(dir, 'two.mp4')]);
    expect(r.project.assets).toHaveLength(2);
    expect(r.project.tracks.flatMap((t) => t.clips)).toHaveLength(1);
    s.undoEdit(p.id);
    expect(s.get(p.id).assets).toHaveLength(1);
    expect(s.get(p.id).tracks.flatMap((t) => t.clips)).toHaveLength(1);
  });
});

describe('Paid AI clips', () => {
  const req = { image: Buffer.from('jpeg'), prompt: 'She smiles', seconds: 5, aspect: '9:16' as const, audio: false, model: 'kling-3-pro' as const };
  const base = 'https://queue.fal.run/fal-ai/kling-video/requests/r1';
  /** A fake fal.ai: what each address answers next (a number: that error), then all well. */
  const service = (o: { status?: number[]; result?: number[]; file?: number[]; submit?: Error }) => {
    let submits = 0;
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
    const next = (list: number[] | undefined, fine: ReturnType<typeof json>) => (list?.length ? json(list.shift()!, {}) : fine);
    const fetch = async (url: string, init?: { method?: string }) => {
      if (url.startsWith('https://rest.fal.ai/storage/upload/initiate')) return json(200, { upload_url: 'https://upload.fal.media/1', file_url: 'https://v3.fal.media/files/1' });
      if (url === 'https://upload.fal.media/1') return json(200, {});
      if (url === `${base}/status`) return next(o.status, json(200, { status: 'COMPLETED' }));
      if (url === base) return next(o.result, json(200, { video: { url: 'https://v3.fal.media/files/v.mp4' } }));
      if (url === 'https://v3.fal.media/files/v.mp4') return next(o.file, { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => new Uint8Array(6000).buffer });
      if (init?.method === 'POST') {
        submits++;
        if (o.submit) throw o.submit;
        return json(200, { request_id: 'r1', status_url: `${base}/status`, response_url: base });
      }
      return json(404, {});
    };
    return { fetch: fetch as never, submits: () => submits };
  };
  const make = (fetch: never, dir = tempDir('keo-ai-')) => new FalVideo({ key: () => 'k-123456789', dir, fetch, log: log as never, sleep: async () => undefined });
  const signal = () => new AbortController().signal;

  it('a busy or broken moment does not lose the clip', async () => {
    const f = service({ status: [503, 429], result: Array(12).fill(502) as number[], file: [503] });
    // Busy for a good while: kept, then fetched by a later check.
    const fal = make(f.fetch);
    const r = await fal.generate(req, signal()).catch((e: unknown) => e);
    expect(r).toBeInstanceOf(AiVideoPending);
    const ready: string[] = [];
    for (let i = 0; i < 3 && !ready.length; i++) await fal.checkPending((_j, file) => ready.push(file), () => expect.unreachable());
    expect(ready).toHaveLength(1);
    expect(fal.pending()).toEqual([]);
    expect(f.submits()).toBe(1);
  });

  it('a request that has only trouble for a long time is given up and said', async () => {
    const fal = make(service({ status: Array(200).fill(500) as number[] }).fetch);
    await expect(fal.generate(req, signal())).rejects.toThrow(AiVideoPending);
    const failed: string[] = [];
    await fal.checkPending(() => undefined, (_j, why) => failed.push(why));
    expect(failed).toEqual([]);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60 * 60_000);
    await fal.checkPending(() => undefined, (_j, why) => failed.push(why));
    clock.mockRestore();
    expect(failed).toHaveLength(1);
    expect(fal.pending()).toEqual([]);
  });

  it('a request that may have arrived is never sent twice', async () => {
    const f = service({ submit: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }) });
    await expect(make(f.fetch).generate(req, signal())).rejects.toThrow(/may have started/);
    expect(f.submits()).toBe(1);
    const offline = service({ submit: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }) });
    await expect(make(offline.fetch).generate(req, signal())).rejects.toThrow();
    expect(offline.submits()).toBe(3);
  });

  it('a clip that arrives late is not placed a second time', async () => {
    const dir = tempDir('keo-once-');
    const s = studioIn(dir, { length: 5 });
    const p = s.create('AI', 'vertical');
    const file = put(dir, 'ai.mp4');
    const place = { at: 0, seconds: 5, about: 'x' };
    const [a, b] = await Promise.all([s.addAiClip(p.id, file, place), s.addAiClip(p.id, file, { ...place, once: true })]);
    expect(b.clip).toBe(a.clip);
    expect(s.get(p.id).tracks.flatMap((t) => t.clips)).toHaveLength(1);
  });
});

describe('Sound at another speed', () => {
  const rate = 16_000;
  const tone = (seconds: number) => Float32Array.from({ length: rate * seconds }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / rate));
  /** The pitch, by counting upward zero crossings in the middle. */
  const pitch = (x: Float32Array) => {
    const [a, b] = [Math.floor(x.length * 0.2), Math.floor(x.length * 0.8)];
    let n = 0;
    for (let i = a + 1; i < b; i++) if (x[i - 1]! < 0 && x[i]! >= 0) n++;
    return n / ((b - a) / rate);
  };

  it('keeps its pitch, loudness and length, faster and slower', () => {
    for (const speed of [0.5, 1, 1.5, 2, 3]) {
      const [out] = stretch([tone(6)], { rate, seconds: 6 / speed, at: (t) => t * speed });
      expect(out!.length).toBe(Math.ceil((6 / speed) * rate));
      expect(Math.abs(pitch(out!) - 220)).toBeLessThan(6);
      const mid = out!.subarray(Math.floor(out!.length * 0.2), Math.floor(out!.length * 0.8));
      const rms = Math.sqrt(mid.reduce((s, v) => s + v * v, 0) / mid.length);
      expect(rms).toBeGreaterThan(0.31);
      expect(rms).toBeLessThan(0.38);
    }
  });

  it('stays in time with the picture', () => {
    // A drum hit each second; at double speed they come each half second.
    const x = new Float32Array(rate * 6);
    for (let s = 1; s < 6; s++) for (let i = 0; i < 800; i++) x[s * rate + i] = Math.sin(i / 8) * (1 - i / 800);
    const [out] = stretch([x], { rate, seconds: 3, at: (t) => t * 2 });
    for (let s = 1; s < 6; s++) {
      const at = (s / 2) * rate;
      let peak = 0;
      for (let i = Math.floor(at - rate * 0.03); i < at + rate * 0.03; i++) peak = Math.max(peak, Math.abs(out![i] ?? 0));
      expect(peak).toBeGreaterThan(0.2);
    }
  });
});

describe('Edit DNA cuts on the beat of music that is an audio clip', () => {
  it('finds the music on its sound track', async () => {
    const dir = tempDir('keo-dna-');
    const s = studioIn(dir);
    const p = s.create('Mine', 'vertical');
    const { added } = await s.importFiles(p.id, [put(dir, 'song.wav')]);
    s.edit(p.id, [{ op: 'add_audio', assetId: added[0]!.id, start: 0 }]);
    const beats = vi.spyOn(s, 'analyzeBeats').mockResolvedValue({ beats: [0.5, 1, 1.5, 2, 2.5, 3], bpm: 120 } as never);
    const dna = new EditDnaService({ dir: path.join(dir, 'studio'), studio: s, log: log as never });
    const ask = (dna as unknown as { onTheBeat(...a: unknown[]): Promise<{ note: string | null }> }).onTheBeat.bind(dna);
    const r = await ask(p.id, { audio: { music: true }, fingerprint: { onBeat: 1 } }, 'montage', [], 'Edit DNA');
    expect(beats).toHaveBeenCalledWith(p.id, added[0]!.id);
    expect(r.note).toBeNull();
  });
});

describe('Exports', () => {
  it('a stopped export still carries on after Keo noted something about a file; not after an edit', async () => {
    const dir = tempDir('keo-print-');
    const s = studioIn(dir);
    const p = s.create('Mine', 'vertical');
    const { added } = await s.importFiles(p.id, [put(dir, 'one.mp4')]);
    const now = s.edit(p.id, [{ op: 'add_media', assetId: added[0]!.id, start: 0, duration: 3 }]).project;
    const was = projectFingerprint(now);
    expect(projectFingerprint({ ...now, assets: now.assets.map((a) => ({ ...a, about: 'a beach', beats: [1, 2], bpm: 120, words: [] })) })).toBe(was);
    expect(projectFingerprint({ ...now, assets: now.assets.map((a) => ({ ...a, path: 'C:/other.mp4' })) })).not.toBe(was);
    expect(projectFingerprint(s.edit(p.id, [{ op: 'add_text', text: 'Hi', start: 0, duration: 2 }]).project)).not.toBe(was);
  });

  it('missing files are named before the export, and found again where they were moved to', async () => {
    const dir = tempDir('keo-missing-');
    const s = studioIn(dir);
    const p = s.create('Mine', 'vertical');
    const files = ['one.mp4', 'two.mp4'].map((n) => put(dir, `old/${n}`));
    const { added } = await s.importFiles(p.id, files);
    s.edit(p.id, added.map((a, i) => ({ op: 'add_media' as const, assetId: a.id, start: i * 3, duration: 3 })));
    expect(s.missingMedia(p.id)).toEqual([]);
    fs.renameSync(path.join(dir, 'old'), path.join(dir, 'new'));
    expect(s.missingMedia(p.id)).toHaveLength(2);
    await expect(s.exportVideo(p.id)).rejects.toThrow(/cannot find “one.mp4”, “two.mp4”/);
    await expect(s.relink(p.id, added[0]!.id, put(dir, 'new/song.wav'))).rejects.toThrow(/is not a video/);
    // One shown, the other found beside it; the edit is as it was, and undo keeps the new place.
    const r = await s.relink(p.id, added[0]!.id, path.join(dir, 'new', 'one.mp4'));
    expect(r.found).toBe(2);
    expect(s.missingMedia(p.id)).toEqual([]);
    s.undoEdit(p.id);
    expect(s.missingMedia(p.id)).toEqual([]);
  });

  it('a shorter file is not taken for the missing one', async () => {
    const dir = tempDir('keo-missing-');
    let length = 10;
    const s = new StudioService({ dir: path.join(dir, 'studio'), log: log as never, exportsDir: () => dir, changed: () => undefined, probe: async () => ({ kind: 'video', duration: length, width: 1080, height: 1920, hasAudio: true }) } as never);
    const p = s.create('Mine', 'vertical');
    const { added } = await s.importFiles(p.id, [put(dir, 'one.mp4')]);
    length = 4;
    await expect(s.relink(p.id, added[0]!.id, put(dir, 'other.mp4'))).rejects.toThrow(/not the same file/);
  });
});
