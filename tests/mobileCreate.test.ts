import { describe, expect, it } from 'vitest';
import { BEST_PICTURE_CREDITS, CreateApi, credits, FRAME_CREDITS, VIDEO_MODELS, videoCredits, videoRequest, bestPictureRequest, frameRequest } from '../mobile/src/lib/create';
import { SHOT_MODELS } from '../src/shared/studioAiVideo';

const GATEWAY = 'https://cloud.test/v1';

describe('Create on the phone', () => {
  it('prices AI video exactly like the PC’s Studio and Keo Cloud (1 credit = 1 US cent, rounded up)', () => {
    for (const id of ['veo-3.1-fast', 'kling-3-pro'] as const) {
      expect(VIDEO_MODELS[id].perSecond).toEqual(SHOT_MODELS[id].perSecond);
    }
    expect(videoCredits('veo-3.1-fast', 8, true)).toBe(240);
    expect(videoCredits('veo-3.1-fast', 4, false)).toBe(80);
    expect(videoCredits('kling-3-pro', 5, true)).toBe(168);
    expect(FRAME_CREDITS).toBe(8);
    expect(BEST_PICTURE_CREDITS).toBe(30);
    expect(credits(0.0001)).toBe(1);
  });

  it('asks Keo Studio’s AI in the exact shape Keo Cloud checks', () => {
    expect(videoRequest('veo-3.1-fast', 'https://v3.fal.media/files/f.png', 'slow push-in', 8, true, '9:16')).toEqual({
      endpoint: 'fal-ai/veo3.1/fast/image-to-video',
      input: { prompt: 'slow push-in', image_url: 'https://v3.fal.media/files/f.png', duration: '8s', aspect_ratio: '9:16', generate_audio: true },
    });
    expect(videoRequest('kling-3-pro', 'data:image/jpeg;base64,AAAA', 'she smiles', 5, false, '1:1')).toEqual({
      endpoint: 'fal-ai/kling-video/v3/pro/image-to-video',
      input: { prompt: 'she smiles', start_image_url: 'data:image/jpeg;base64,AAAA', duration: 5, generate_audio: false },
    });
    expect(() => videoRequest('kling-3-pro', 'x', 'y', 8, false, '1:1')).toThrow(/5, 10-second clips/);
    expect(frameRequest('a bakery at dawn', '16:9')).toEqual({ endpoint: 'fal-ai/nano-banana', input: { prompt: 'a bakery at dawn', aspect_ratio: '16:9' } });
    expect(bestPictureRequest('poster', '4:5', 'data:image/png;base64,QQ==').endpoint).toBe('fal-ai/nano-banana-pro/edit');
    expect(bestPictureRequest('poster', '4:5', null)).toEqual({ endpoint: 'fal-ai/nano-banana-pro', input: { prompt: 'poster', aspect_ratio: '4:5', resolution: '2K' } });
  });

  it('runs a video, follows it while it waits and films, and hands back the finished video', async () => {
    const statuses = [{ status: 'IN_QUEUE', queue_position: 2 }, { status: 'IN_PROGRESS' }, { status: 'COMPLETED' }];
    const calls: string[] = [];
    const api = new CreateApi({
      gatewayUrl: GATEWAY,
      token: async () => 'tok',
      sleep: async () => undefined,
      fetch: async (url, init) => {
        calls.push(`${init?.method ?? 'GET'} ${url}`);
        if (url.endsWith('/studio/run')) return new Response(JSON.stringify({ request_id: 'r1', status_url: `${GATEWAY}/studio/requests/r1/status`, response_url: `${GATEWAY}/studio/requests/r1`, credits: 240, left: 760 }));
        if (url.endsWith('/status')) return new Response(JSON.stringify(statuses.shift()));
        return new Response(JSON.stringify({ video: { url: 'https://v3.fal.media/files/out.mp4' } }));
      },
    });
    const job = await api.run(videoRequest('veo-3.1-fast', 'https://v3.fal.media/files/f.png', 'push in', 8, true, '9:16'));
    expect(job).toMatchObject({ credits: 240, left: 760 });
    const seen: string[] = [];
    const done = await api.wait(job, (s) => void seen.push(s.phase), new AbortController().signal);
    expect(done).toEqual({ phase: 'done', url: 'https://v3.fal.media/files/out.mp4' });
    expect(seen).toEqual(['queued', 'working', 'done']);
    expect(calls[0]).toBe(`POST ${GATEWAY}/studio/run`);
  });

  it('says when the AI service failed and that the credits came back; shows Keo Cloud’s reason for a refusal', async () => {
    const failed = new CreateApi({ gatewayUrl: GATEWAY, token: async () => 'tok', fetch: async () => new Response(JSON.stringify({ status: 'COMPLETED', error: 'Content not allowed' })) });
    expect(await failed.state({ statusUrl: `${GATEWAY}/s`, resultUrl: `${GATEWAY}/r` })).toEqual({ phase: 'failed', reason: 'Content not allowed. Your credits were given back.' });
    const broke = new CreateApi({ gatewayUrl: GATEWAY, token: async () => 'tok', fetch: async () => new Response(JSON.stringify({ error: { message: 'This needs 240 Studio credits and you have 100.' } }), { status: 402 }) });
    await expect(broke.run(frameRequest('x', '1:1'))).rejects.toThrow('This needs 240 Studio credits and you have 100.');
  });

  it('makes a quick picture from the plan’s allowance, with a reference photo', async () => {
    let body: Record<string, unknown> = {};
    const api = new CreateApi({
      gatewayUrl: GATEWAY,
      token: async () => 'tok',
      fetch: async (url, init) => {
        expect(url).toBe(`${GATEWAY}/images`);
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ b64: 'iVBOR', mediaType: 'image/png' }));
      },
    });
    expect(await api.quickPicture('podcast poster', '9:16', { data: 'AAAA', type: 'image/jpeg' })).toEqual({ b64: 'iVBOR', mediaType: 'image/png' });
    expect(body).toEqual({ prompt: 'podcast poster', size: '1024x1536', quality: 'medium', image: { data: 'AAAA', type: 'image/jpeg' } });
    // Only sizes Keo Cloud knows are sent.
    await api.quickPicture('x', '1:1', null);
    expect(body.size).toBe('1024x1024');
    await api.quickPicture('x', '16:9', null);
    expect(body.size).toBe('1536x1024');
  });
});
