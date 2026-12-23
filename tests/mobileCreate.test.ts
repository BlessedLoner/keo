import { describe, expect, it } from 'vitest';
import { BEST_PICTURE_CREDITS, bestPictureRequest, canDraft, CreateApi, draftOf, filmPlan, finishedClip, finishRequest, FRAME_CREDITS, frameRequest, lengthsFor, modelsFor, shapeOf, startedClip, StillGoing, StoppedWatching, videoRequest, type VideoChoice } from '../mobile/src/lib/create';
import { filmCost } from '../src/shared/studioAiVideo';
import { usdToCredits } from '../src/shared/aiPrices';
import { byEndpoint, SHOT_MODEL_IDS, usdPerSecond, videoModel, type VideoMode } from '../src/shared/videoModels';

const choice = (o: Partial<VideoChoice> = {}): VideoChoice => ({ mode: 'image', model: 'auto', look: 'real', seconds: 5, audio: true, draft: false, prompt: 'slow push-in', ...o });

const GATEWAY = 'https://cloud.test/v1';

describe('Create on the phone', () => {
  it('every model, length and way of filming: the price said is the price Keo Cloud works out from the request sent', () => {
    let n = 0;
    for (const mode of ['image', 'text', 'refs'] as VideoMode[])
      for (const model of modelsFor(mode))
        for (const draft of [false, true])
          for (const audio of [false, true])
            for (const seconds of lengthsFor({ mode, model, draft })) {
              const c = choice({ mode, model, draft, audio, seconds });
              const plan = filmPlan(c);
              const req = videoRequest(c, mode === 'refs' ? ['https://v3.fal.media/a.jpg', 'https://v3.fal.media/b.jpg'] : ['https://v3.fal.media/a.jpg'], '9:16');
              const at = byEndpoint(req.endpoint)!;
              expect(at.mode).toBe(mode);
              // Keo Cloud reads the request back this way (a draft shares its full shot's address).
              const read = videoModel(plan.id).modes[mode]!.read(req.input);
              expect(typeof read, `${plan.id} ${mode} ${seconds}: ${String(read)}`).toBe('object');
              if (typeof read === 'string') continue;
              expect(usdToCredits(read.seconds * usdPerSecond(plan.id, read.audio, mode))).toBe(plan.credits);
              expect(read.seconds).toBe(plan.seconds);
              n++;
            }
    expect(n).toBeGreaterThan(300);
    // The same as the PC's Studio says.
    for (const id of SHOT_MODEL_IDS) expect(filmPlan(choice({ model: id, seconds: 8 })).credits).toBe(usdToCredits(filmCost(id, 8, true)));
    expect([FRAME_CREDITS, BEST_PICTURE_CREDITS]).toEqual([8, 30]);
  });

  it('Auto picks the best model and says why; a model that cannot film from this start is not offered', () => {
    const auto = (o: Partial<VideoChoice>) => filmPlan(choice(o));
    expect(auto({})).toMatchObject({ id: 'kling-3-pro', why: expect.stringContaining('lifelike') });
    expect(auto({ prompt: 'she says hello', seconds: 8 }).id).toBe('veo-3.1-fast');
    expect(auto({ look: 'anime' })).toMatchObject({ id: 'kling-4.5', alwaysSound: true, audio: true });
    expect(auto({ seconds: 30 })).toMatchObject({ id: 'kling-4.5', seconds: 30 });
    expect(auto({ mode: 'text' }).id).toBe('muse-video-2');
    expect(auto({ mode: 'refs' }).id).toBe('muse-video-2');
    expect(auto({ mode: 'text', model: 'veo-3.1-fast' }).id).toBe('muse-video-2');
    expect(modelsFor('image')).toEqual(['auto', ...SHOT_MODEL_IDS]);
    expect(modelsFor('refs')).toEqual(['auto', 'seedance-2.6-flash', 'muse-video-2']);
    // The user's own choice carries no reason.
    expect(auto({ model: 'kling-3-pro' }).why).toBeNull();
  });

  it('asks in the exact shape, with the anime look, and refuses to film without a picture', () => {
    expect(videoRequest(choice({ model: 'veo-3.1-fast', seconds: 8 }), ['https://v3.fal.media/f.png'], '9:16')).toEqual({
      endpoint: 'fal-ai/veo3.1/fast/image-to-video',
      input: { prompt: 'slow push-in', image_url: 'https://v3.fal.media/f.png', duration: '8s', aspect_ratio: '9:16', resolution: '720p', generate_audio: true },
    });
    expect(String(videoRequest(choice({ look: 'anime' }), ['x'], '9:16').input.prompt)).toMatch(/^slow push-in Animated like a modern anime/);
    expect(String(videoRequest(choice({ look: 'anime', mode: 'text' }), [], '16:9').input.prompt)).toMatch(/^slow push-in Modern anime key visual.*Animated like/s);
    expect(() => videoRequest(choice(), [], '9:16')).toThrow('Add a picture first.');
    expect(frameRequest('a bakery at dawn', '16:9')).toEqual({ endpoint: 'fal-ai/nano-banana', input: { prompt: 'a bakery at dawn', aspect_ratio: '16:9' } });
    expect(frameRequest('a duel', '9:16', { look: 'anime', best: true })).toMatchObject({ endpoint: 'fal-ai/nano-banana-pro', input: { prompt: expect.stringContaining('anime key visual'), resolution: '2K' } });
    expect(bestPictureRequest('poster', '4:5', 'data:image/png;base64,QQ==').endpoint).toBe('fal-ai/nano-banana-pro/edit');
    expect([shapeOf(1080, 1920), shapeOf(4000, 3000), shapeOf(1000, 1000), shapeOf(0, 0)]).toEqual(['9:16', '16:9', '1:1', '1:1']);
  });

  it('a cheap draft first, then the same clip in 1080p: only a real draft, only for 14 days', () => {
    const plan = filmPlan(choice({ draft: true, model: 'veo-3.1-fast', seconds: 10 }));
    expect(plan).toMatchObject({ id: 'kling-4.5-draft', credits: 132, finishCredits: 492 });
    expect(videoRequest(choice({ draft: true, seconds: 10 }), ['https://v3.fal.media/f.png'], '9:16').input).toMatchObject({ resolution: '480p', duration: 10 });
    expect([canDraft('text'), canDraft('refs')]).toEqual([true, false]);
    // From photos there is no such draft: the normal price, no promise of 1080p.
    expect(filmPlan(choice({ mode: 'refs', draft: true })).finishCredits).toBeNull();

    const job = { id: 'req-1', statusUrl: 's', resultUrl: 'r', credits: 132 };
    const c = startedClip('c1', job, { prompt: 'a duel', draftSeconds: 10 });
    expect(draftOf(c)).toBeNull();
    const day = 86_400_000;
    const now = Date.parse(c.createdAt);
    const done = finishedClip(c, { phase: 'done', url: 'u', draft: { expiresAt: now + 14 * day } }, 'file:c1.mp4');
    expect(draftOf(done, now + day)).toEqual({ request: 'req-1', credits: 492, daysLeft: 12 });
    expect(draftOf(done, now + 14 * day)).toBeNull();
    expect(finishRequest('req-1')).toEqual({ endpoint: 'kling/v4.5-preview/draft-to-video', input: {}, draftJob: 'req-1' });
    expect(draftOf(finishedClip(c, { phase: 'done', url: 'u' }, 'file:c1.mp4'), now)).toBeNull();
    expect(finishedClip(c, { phase: 'failed', reason: 'No.' }, '')).toMatchObject({ pending: null, uri: '', draft: null, prompt: 'a duel — No.' });
  });

  it('puts pictures in the AI service’s storage without the account’s token there, and sends them inline when it is down', async () => {
    const puts: RequestInit[] = [];
    let down = false;
    const api = new CreateApi({
      gatewayUrl: GATEWAY,
      token: async () => 'tok',
      fetch: async (url, init) => {
        if (url === 'https://store.test/put') return (puts.push(init!), new Response('', { status: down ? 500 : 200 }));
        return new Response(JSON.stringify({ upload_url: 'https://store.test/put', file_url: 'https://v3.fal.media/files/p.png' }));
      },
    });
    expect(await api.link('https://v3.fal.media/files/f.png')).toBe('https://v3.fal.media/files/f.png');
    expect(puts).toHaveLength(0);
    expect(await api.link('data:image/png;base64,QUI=')).toBe('https://v3.fal.media/files/p.png');
    expect(puts[0]).toMatchObject({ method: 'PUT', body: new Uint8Array([65, 66]) });
    expect(JSON.stringify(puts[0]!.headers)).not.toContain('tok');
    down = true;
    expect(await api.link('data:image/png;base64,QUI=')).toBe('data:image/png;base64,QUI=');
  });

  it('no internet for a moment is not a failed clip, and a long one is never called failed', async () => {
    let n = 0;
    let always = false;
    const api = new CreateApi({
      gatewayUrl: GATEWAY,
      token: async () => 'tok',
      sleep: async () => undefined,
      fetch: async (url) => {
        n++;
        if (always || n === 1 || n === 3) throw new Error('offline');
        return new Response(JSON.stringify(url.endsWith('/status') ? { status: 'COMPLETED' } : { video: { url: 'https://v3.fal.media/o.mp4' }, draft_id: 'dr_1', draft_expires_at: 5 }));
      },
    });
    const job = { statusUrl: `${GATEWAY}/r/status`, resultUrl: `${GATEWAY}/r` };
    const live = new AbortController();
    expect(await api.wait(job, () => undefined, live.signal)).toEqual({ phase: 'done', url: 'https://v3.fal.media/o.mp4', draft: { expiresAt: 5 } });
    always = true;
    await expect(api.wait(job, () => undefined, live.signal)).rejects.toBeInstanceOf(StillGoing);
    live.abort();
    await expect(api.wait(job, () => undefined, live.signal)).rejects.toBeInstanceOf(StoppedWatching);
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
    const job = await api.run(videoRequest(choice({ model: 'veo-3.1-fast', seconds: 8 }), ['https://v3.fal.media/files/f.png'], '9:16'));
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
