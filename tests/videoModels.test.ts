import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { estimateCost, FalVideo, type AiVideoRequest } from '../src/main/studio/aiVideo';
import { SHOT_MODELS, TEST_SECONDS } from '../src/shared/studioAiVideo';
import { byEndpoint, historyLabel, modeFor, SHOT_MODEL_IDS, usdPerSecond, VIDEO_MODELS } from '../src/shared/videoModels';
import { tempDir } from './helpers';

const log = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };
const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });

/** A fake fal.ai for any model: uploads, the queue and the clip. Records every call; nothing is paid. */
function fakeFal(clip: () => Uint8Array = () => new Uint8Array(5000).fill(7)) {
  const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
  let n = 0;
  const fetch = async (url: string, init?: { method?: string; body?: string | Uint8Array }) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ url, ...(body ? { body } : {}) });
    if (url.startsWith('https://rest.fal.ai/storage/upload/initiate')) return json(200, { upload_url: `https://upload.fal.media/${++n}`, file_url: `https://v3.fal.media/files/up-${n}.jpg` });
    if (url.startsWith('https://upload.fal.media/')) return json(200, {});
    if (url.endsWith('/status')) return json(200, { status: 'COMPLETED' });
    if (url.includes('/requests/')) return json(200, { video: { url: `https://v3.fal.media/files/clip-${n}.mp4` } });
    if (url.startsWith('https://v3.fal.media/files/clip-')) return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => clip().buffer as ArrayBuffer };
    if (url.startsWith('https://queue.fal.run/')) return json(200, { status_url: `https://queue.fal.run/x/requests/r${++n}/status`, response_url: `https://queue.fal.run/x/requests/r${n}` });
    return json(404, {});
  };
  return { fetch, calls, submits: () => calls.filter((c) => c.url.startsWith('https://queue.fal.run/') && !c.url.includes('/requests/')) };
}

describe('One list of AI video models (app, Studio panels and Keo Cloud)', () => {
  it('keeps the endpoints clips were made with, and adds Seedance 2.6 Flash and Muse Video 2', () => {
    expect(VIDEO_MODELS['kling-3-pro'].modes.image.endpoint).toBe('fal-ai/kling-video/v3/pro/image-to-video');
    expect(VIDEO_MODELS['veo-3.1-fast'].modes.image.endpoint).toBe('fal-ai/veo3.1/fast/image-to-video');
    expect(Object.keys(VIDEO_MODELS['seedance-2.6-flash'].modes)).toEqual(['image', 'text', 'refs']);
    expect(Object.keys(VIDEO_MODELS['muse-video-2'].modes)).toEqual(['image', 'text', 'refs']);
    expect(SHOT_MODEL_IDS).not.toContain('ltx-draft');
    // The planner's panel and the tests' shortest lengths come from the same list.
    expect(Object.keys(SHOT_MODELS)).toEqual(SHOT_MODEL_IDS);
    expect(SHOT_MODELS['kling-3-pro'].seconds).toEqual([5, 10]);
    expect(TEST_SECONDS['kling-3-pro']).toBe(3);
    expect(TEST_SECONDS['muse-video-2']).toBe(4);
  });

  it('chooses how a shot is made from what it has', () => {
    expect(modeFor('seedance-2.6-flash', {})).toBe('text');
    expect(modeFor('seedance-2.6-flash', { image: 'a' })).toBe('image');
    expect(modeFor('muse-video-2', { images: ['a', 'b'] })).toBe('refs');
    // Kling needs a picture: words alone are refused before anything is sent.
    expect(modeFor('kling-3-pro', {})).toBeNull();
    expect(modeFor('kling-3-pro', { images: ['a', 'b'] })).toBe('image');
  });

  it('prices: Seedance costs less from reference pictures; Muse always has sound at one price', () => {
    expect(usdPerSecond('seedance-2.6-flash', true, 'refs')).toBeLessThan(usdPerSecond('seedance-2.6-flash', true, 'image'));
    expect(usdPerSecond('muse-video-2', false)).toBe(0.08);
    expect(estimateCost('muse-video-2', 5, false)).toBe(0.4);
    expect(estimateCost('kling-3-pro', 5, false)).toBe(0.56);
  });

  it('names each clip in the history by its model (an LTX draft is not called Kling)', () => {
    expect(historyLabel(VIDEO_MODELS['ltx-draft'].modes.image.endpoint)).toBe('Rough draft (LTX)');
    expect(historyLabel('meta/muse-video-2/text-to-video')).toBe('AI shot (Muse)');
    expect(byEndpoint('bytedance/seedance-2.6/flash/reference-to-video')).toMatchObject({ id: 'seedance-2.6-flash', mode: 'refs' });
    expect(historyLabel('fal-ai/nano-banana/edit')).toBeNull();
  });

  it('a reference prompt read back and sent again names the pictures once', () => {
    const spec = VIDEO_MODELS['seedance-2.6-flash'].modes.refs;
    const first = spec.input({ prompt: 'they toast at the bar', images: ['u1', 'u2'], seconds: 5, audio: true, aspect: '9:16' });
    const back = spec.read(first);
    if (typeof back === 'string') throw new Error(back);
    const again = spec.input(back);
    expect(again.prompt).toBe(first.prompt);
    expect(String(again.prompt).match(/@Image1/g)).toHaveLength(1);
  });
});

describe('Shots from words alone or from reference pictures (a fake fal.ai: nothing is paid)', () => {
  const base = { prompt: 'a red bicycle rolls down a rainy street, handheld', seconds: 5, audio: true, aspect: '9:16' as const };

  it('words alone: nothing is uploaded and the text-to-video model gets the words', async () => {
    const f = fakeFal();
    const fal = new FalVideo({ key: () => 'fal-test-key', dir: tempDir('keo-vm-'), fetch: f.fetch, log, sleep: async () => undefined });
    const r = await fal.generate({ model: 'seedance-2.6-flash', ...base }, new AbortController().signal);
    expect(fs.existsSync(r.file)).toBe(true);
    expect(f.calls.some((c) => c.url.includes('storage/upload'))).toBe(false);
    const [submit] = f.submits();
    expect(submit!.url).toBe('https://queue.fal.run/bytedance/seedance-2.6/flash/text-to-video');
    expect(submit!.body).toEqual({ prompt: base.prompt, duration: '5', resolution: '720p', aspect_ratio: '9:16', generate_audio: true });
  });

  it('reference pictures: each one is uploaded and the model is told to keep them the same', async () => {
    const f = fakeFal();
    const fal = new FalVideo({ key: () => 'fal-test-key', dir: tempDir('keo-vm-'), fetch: f.fetch, log, sleep: async () => undefined });
    const req: AiVideoRequest = { model: 'muse-video-2', ...base, references: [Buffer.from('face'), Buffer.from('bike'), Buffer.from('street')] };
    await fal.generate(req, new AbortController().signal);
    expect(f.calls.filter((c) => c.url.includes('storage/upload'))).toHaveLength(3);
    const [submit] = f.submits();
    expect(submit!.url).toBe('https://queue.fal.run/meta/muse-video-2/reference-to-video');
    expect(submit!.body!.reference_image_urls).toHaveLength(3);
    expect(submit!.body!.duration).toBe(5);
    expect(String(submit!.body!.prompt)).toContain('@Image1, @Image2, @Image3');
    // Other pictures are another request (another clip), never the one made before.
    expect(fal.hashOf(req)).not.toBe(fal.hashOf({ ...req, references: [Buffer.from('face'), Buffer.from('bike')] }));
  });

  it('a model that needs a picture says so instead of sending words alone', async () => {
    const f = fakeFal();
    const fal = new FalVideo({ key: () => 'fal-test-key', dir: tempDir('keo-vm-'), fetch: f.fetch, log, sleep: async () => undefined });
    await expect(fal.generate({ model: 'kling-3-pro', ...base }, new AbortController().signal)).rejects.toThrow(/cannot make a shot from words alone/);
    expect(f.calls).toHaveLength(0);
  });
});

describe('Every new AI clip is looked at; a broken one is made once more (fakes only: nothing is paid)', () => {
  async function setup(problems: Array<string | null>) {
    const { makeHarness } = await import('./helpers');
    const f = fakeFal();
    const seen: string[] = [];
    const studioProbe = async (file: string) => (file.endsWith('.mp4') ? { kind: 'video' as const, duration: 5, width: 720, height: 1280, hasAudio: true } : { kind: 'image' as const, duration: 0, width: 720, height: 1280, hasAudio: false });
    const h = makeHarness({
      deps: {
        aiVideoFetch: f.fetch,
        studioProbe,
        imageTools: { fit: (p: Buffer) => p, jpeg: (file: string) => fs.readFileSync(file) } as never,
        aiClipCheck: async (file) => {
          seen.push(file);
          return problems.shift() ?? null;
        },
      },
    });
    h.services.secrets.set('fal', 'fal-test-key-123');
    const p = h.services.studio.create('Bikes', 'vertical');
    const pic = path.join(h.dir, 'bike.png');
    fs.writeFileSync(pic, fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png')));
    const asset = (await h.services.studio.importFiles(p.id, [pic])).added[0]!;
    return { h, f, p, asset, seen };
  }

  it('a clip that looks right is placed at once (looked at one time)', async () => {
    const { h, p, seen } = await setup([null]);
    try {
      const r = await h.services.studioAiShot(p.id, { prompt: 'a red bicycle rolls down a rainy street', model: 'seedance-2.6-flash', seconds: 5, audio: true, at: 0 }, new AbortController().signal);
      expect(r.clip).not.toBeNull();
      expect(seen).toHaveLength(1);
      const made = h.services.studio.get(p.id).assets.find((a) => a.id === r.asset)!;
      expect(made.aiRecipe).toMatchObject({ model: 'seedance-2.6-flash', frame: 'words', take: 0 });
    } finally {
      await h.close();
    }
  });

  it('a broken clip is set aside (kept, not deleted) and made once more as a new take', async () => {
    const { h, f, p, asset, seen } = await setup(['her face warps in the middle', null]);
    try {
      const r = await h.services.studioAiShot(p.id, { assetId: asset.id, prompt: 'the bike leans on the wall, slow push in', model: 'kling-3-pro', seconds: 5, audio: false, at: 0 }, new AbortController().signal);
      expect(r.clip).not.toBeNull();
      expect(seen).toHaveLength(2);
      expect(fs.existsSync(`${seen[0]}.unusable`)).toBe(true);
      // Two clips were paid for, and the price shown counts both.
      expect(f.submits()).toHaveLength(2);
      expect(r.costUsd).toBeCloseTo(estimateCost('kling-3-pro', 5, false) * 2, 5);
      const made = h.services.studio.get(p.id).assets.find((a) => a.id === r.asset)!;
      expect(made.aiRecipe?.take).toBe(1);
    } finally {
      await h.close();
    }
  });

  it('broken twice: nothing is placed and the user is told why', async () => {
    const { h, f, p, asset } = await setup(['the bike melts into the wall', 'the wheels merge']);
    try {
      await expect(h.services.studioAiShot(p.id, { assetId: asset.id, prompt: 'the bike leans on the wall', model: 'kling-3-pro', seconds: 5, audio: false, at: 0 }, new AbortController().signal)).rejects.toThrow(/came back wrong twice \(the wheels merge\)/);
      expect(f.submits()).toHaveLength(2);
      expect(h.services.studio.get(p.id).tracks.flatMap((t) => t.clips)).toHaveLength(0);
    } finally {
      await h.close();
    }
  });
});
