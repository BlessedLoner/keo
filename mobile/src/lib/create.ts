/**
 * Create on the phone: pictures and AI video through Keo Cloud — the same account, allowance and
 * Studio credits as the PC. Quick pictures come out of the plan's picture allowance; best-quality
 * pictures and AI video cost Studio credits, priced here exactly as Keo Cloud prices them (Keo Cloud
 * checks again and charges; nothing is charged if the AI service fails). Pure; tested.
 */

/** 1 credit = 1 US cent to the user (Keo Cloud: CREDITS_PER_USD). */
export const CREDITS_PER_USD = 200;
export const credits = (usd: number) => Math.max(1, Math.ceil(usd * CREDITS_PER_USD - 1e-6));

export type Aspect = '9:16' | '1:1' | '16:9' | '4:5';

/** AI video models and their prices (US dollars a second, fal.ai's; the same table as the PC's Studio). */
export const VIDEO_MODELS = {
  'veo-3.1-fast': { label: 'Veo 3.1 Fast', note: 'Natural sound and speech', endpoint: 'fal-ai/veo3.1/fast/image-to-video', seconds: [4, 6, 8], perSecond: { silent: 0.1, audio: 0.15 } },
  'kling-3-pro': { label: 'Kling 3 Pro', note: 'The most lifelike people', endpoint: 'fal-ai/kling-video/v3/pro/image-to-video', seconds: [5, 10], perSecond: { silent: 0.112, audio: 0.168 } },
} as const;
export type VideoModel = keyof typeof VIDEO_MODELS;

/** A picture to start a video from, made from words (Nano Banana). */
export const FRAME_CREDITS = credits(0.039);
/** A best-quality picture (Nano Banana Pro, 2K). */
export const BEST_PICTURE_CREDITS = credits(0.15);

export function videoCredits(model: VideoModel, seconds: number, audio: boolean): number {
  const m = VIDEO_MODELS[model];
  return credits(seconds * (audio ? m.perSecond.audio : m.perSecond.silent));
}

/** What a request to Keo Studio's AI looks like for each thing the phone makes. */
export function frameRequest(prompt: string, aspect: Aspect) {
  return { endpoint: 'fal-ai/nano-banana', input: { prompt, aspect_ratio: aspect } };
}
export function bestPictureRequest(prompt: string, aspect: Aspect, reference: string | null) {
  return reference ? { endpoint: 'fal-ai/nano-banana-pro/edit', input: { prompt, image_urls: [reference], aspect_ratio: aspect, resolution: '2K' } } : { endpoint: 'fal-ai/nano-banana-pro', input: { prompt, aspect_ratio: aspect, resolution: '2K' } };
}
export function videoRequest(model: VideoModel, frameUrl: string, motion: string, seconds: number, audio: boolean, aspect: Aspect) {
  const m = VIDEO_MODELS[model];
  if (!(m.seconds as readonly number[]).includes(seconds)) throw new Error(`${m.label} makes ${m.seconds.join(', ')}-second clips.`);
  return model === 'veo-3.1-fast'
    ? { endpoint: m.endpoint, input: { prompt: motion, image_url: frameUrl, duration: `${seconds}s`, aspect_ratio: aspect === '16:9' ? '16:9' : aspect === '9:16' ? '9:16' : 'auto', generate_audio: audio } }
    : { endpoint: m.endpoint, input: { prompt: motion, start_image_url: frameUrl, duration: seconds, generate_audio: audio } };
}

export interface CreateDeps {
  gatewayUrl: string;
  token: () => Promise<string | null>;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
}

export interface Credits {
  total: number;
  monthlyLeft: number;
  bought: number;
  ready: boolean;
}

export type JobState = { phase: 'queued' | 'working'; position?: number } | { phase: 'done'; url: string } | { phase: 'failed'; reason: string };

export class CreateApi {
  constructor(private readonly d: CreateDeps) {}

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.d.token();
    if (!token) throw new Error('Sign in to your Keo account first.');
    let r: Response;
    try {
      r = await this.d.fetch(path.startsWith('http') ? path : `${this.d.gatewayUrl}/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    } catch {
      throw new Error('Keo could not reach Keo Cloud. Check your internet connection.');
    }
    const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string }; detail?: unknown };
    if (!r.ok && r.status !== 202) throw new Error(j.error?.message ?? (typeof j.detail === 'string' ? j.detail : `Keo Cloud answered ${r.status}.`));
    return j;
  }

  credits(): Promise<Credits> {
    return this.call<Credits>('studio/credits');
  }

  /** A quick picture from the plan's picture allowance (no Studio credits). Returns base64 PNG/JPEG. */
  async quickPicture(prompt: string, aspect: Aspect, reference: { data: string; type: string } | null): Promise<{ b64: string; mediaType: string }> {
    // The sizes Keo Cloud's picture service knows (it turns them into the picture's shape).
    const size = aspect === '1:1' ? '1024x1024' : aspect === '16:9' ? '1536x1024' : '1024x1536';
    return this.call('images', { method: 'POST', body: JSON.stringify({ prompt, size, quality: 'medium', ...(reference ? { image: reference } : {}) }) });
  }

  /** Starts a Keo Studio AI request (paid in credits); returns its id and what it cost. */
  async run(req: { endpoint: string; input: Record<string, unknown> }): Promise<{ id: string; statusUrl: string; resultUrl: string; credits: number; left: number }> {
    const r = await this.call<{ request_id: string; status_url: string; response_url: string; credits: number; left: number }>('studio/run', { method: 'POST', body: JSON.stringify(req) });
    return { id: r.request_id, statusUrl: r.status_url, resultUrl: r.response_url, credits: r.credits, left: r.left };
  }

  /** Where a request is; when done, the picture's or video's address. */
  async state(job: { statusUrl: string; resultUrl: string }): Promise<JobState> {
    const st = await this.call<{ status?: string; queue_position?: number; error?: unknown }>(job.statusUrl);
    if (st.status === 'IN_QUEUE') return { phase: 'queued', ...(typeof st.queue_position === 'number' ? { position: st.queue_position } : {}) };
    if (st.status === 'IN_PROGRESS') return { phase: 'working' };
    if (st.status !== 'COMPLETED') return { phase: 'working' };
    if (st.error) return { phase: 'failed', reason: `${typeof st.error === 'string' ? st.error : 'The AI service could not make it'}. Your credits were given back.` };
    let out: { video?: { url?: string }; images?: Array<{ url?: string }>; image?: { url?: string } };
    try {
      out = await this.call(job.resultUrl);
    } catch (e) {
      return { phase: 'failed', reason: `${e instanceof Error ? e.message : String(e)} Your credits were given back.` };
    }
    const url = out.video?.url ?? out.images?.[0]?.url ?? out.image?.url;
    return url ? { phase: 'done', url } : { phase: 'failed', reason: 'The AI service finished without a result. Your credits were given back.' };
  }

  /** Waits for a request to finish (checks every few seconds), telling `progress` how it goes. */
  async wait(job: { statusUrl: string; resultUrl: string }, progress: (s: JobState) => void, signal: AbortSignal, everyMs = 4000): Promise<JobState> {
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let i = 0; i < 450; i++) {
      if (signal.aborted) throw new Error('Stopped watching. It keeps going; you will find it in Recent when it is done.');
      const s = await this.state(job);
      progress(s);
      if (s.phase === 'done' || s.phase === 'failed') return s;
      await sleep(everyMs);
    }
    return { phase: 'failed', reason: 'It is taking very long. Look in Recent later.' };
  }
}

/** What the phone keeps about things it made (Recent). */
export interface Creation {
  id: string;
  kind: 'picture' | 'video';
  prompt: string;
  /** A file on the phone (pictures) or the AI service's address (videos, until saved). */
  uri: string;
  createdAt: string;
  credits: number;
  /** A video still being made: its request, so it can be checked again later. */
  pending?: { statusUrl: string; resultUrl: string } | null;
}
