import { usdToCredits } from '../../../src/shared/aiPrices';
import { ANIME_FRAME, ANIME_MOTION, REAL_PHOTO } from '../../../src/shared/videoLook';
import { KLING45_DRAFT_TO_VIDEO, nearestSeconds, pickModel, SHOT_MODEL_IDS, usdPerSecond, videoModel, type ShotModelId, type VideoAspect, type VideoLook, type VideoMode, type VideoModelId } from '../../../src/shared/videoModels';

/**
 * Create on the phone: pictures and AI video through Keo Cloud — the same account, allowance and
 * Studio credits as the PC. Quick pictures come out of the plan's picture allowance; best-quality
 * pictures and AI video cost Studio credits, priced here exactly as Keo Cloud prices them (Keo Cloud
 * checks again and charges; nothing is charged if the AI service fails). Pure; tested.
 */

export type Aspect = '9:16' | '1:1' | '16:9' | '4:5';
export type { ShotModelId, VideoLook, VideoMode };

/** A picture to start a video from, made from words (Nano Banana). */
export const FRAME_CREDITS = usdToCredits(0.039);
/** A best-quality picture (Nano Banana Pro, 2K). */
export const BEST_PICTURE_CREDITS = usdToCredits(0.15);

/** The most photos a video is made from on the phone (people, products, places to keep the same). */
export const MAX_PHOTOS = 6;

/** The user's choice of model: Auto (the best one for this clip), or one of the PC's list. */
export type ModelChoice = 'auto' | ShotModelId;
export interface VideoChoice {
  mode: VideoMode;
  model: ModelChoice;
  look: VideoLook;
  seconds: number;
  audio: boolean;
  /** A cheap 480p draft first, which can then be made 1080p with the very same motion (Kling 4.5). */
  draft: boolean;
  prompt: string;
}

/** The models that can film from this (words, a first picture, photos), Auto first. */
export function modelsFor(mode: VideoMode): ModelChoice[] {
  return ['auto', ...SHOT_MODEL_IDS.filter((id) => videoModel(id).modes[mode])];
}

/** Drafts that become the real clip exist for words and a first picture. */
export const canDraft = (mode: VideoMode) => !!videoModel('kling-4.5-draft').modes[mode];

/** What will really be filmed for a choice: the model (and why), its true length, its sound and its price. */
export function filmPlan(c: VideoChoice): { id: VideoModelId; label: string; why: string | null; seconds: number; audio: boolean; alwaysSound: boolean; credits: number; finishCredits: number | null } {
  const draft = c.draft && canDraft(c.mode);
  let id: VideoModelId;
  let why: string | null = null;
  if (draft) id = 'kling-4.5-draft';
  else if (c.model === 'auto' || !videoModel(c.model).modes[c.mode]) {
    const p = pickModel(c);
    id = p.model;
    why = p.why;
  } else id = c.model;
  const m = videoModel(id);
  const seconds = nearestSeconds(id, c.seconds);
  const audio = !!m.alwaysSound || c.audio;
  return { id, label: m.label, why, seconds, audio, alwaysSound: !!m.alwaysSound, credits: usdToCredits(seconds * usdPerSecond(id, audio, c.mode)), finishCredits: draft ? finishCredits(seconds) : null };
}

/** The lengths to offer: the model's own; for Auto, everyday ones and one long take (Kling 4.5). */
export function lengthsFor(c: Pick<VideoChoice, 'mode' | 'model' | 'draft'>): number[] {
  if (c.draft && canDraft(c.mode)) return videoModel('kling-4.5-draft').seconds;
  if (c.model !== 'auto' && videoModel(c.model).modes[c.mode]) return videoModel(c.model).seconds;
  return c.mode === 'refs' ? videoModel('muse-video-2').seconds : [4, 5, 6, 8, 10, 15, 20, 30, 45];
}

/** What making a draft the full 1080p clip costs. */
export const finishCredits = (seconds: number) => usdToCredits(seconds * usdPerSecond('kling-4.5', true));

/** A request to Keo Studio's AI. */
export interface StudioRequest {
  endpoint: string;
  input: Record<string, unknown>;
  /** The user's own draft to finish (Keo Cloud reads the draft itself). */
  draftJob?: string;
}

const words = (...parts: string[]) => parts.filter(Boolean).join(' ');

/** What a request to Keo Studio's AI looks like for each thing the phone makes. */
export function frameRequest(prompt: string, aspect: Aspect, o: { look?: VideoLook; best?: boolean } = {}): StudioRequest {
  const p = o.look === 'anime' ? words(prompt, ANIME_FRAME) : o.best ? words(prompt, REAL_PHOTO) : prompt;
  return o.best ? bestPictureRequest(p, aspect, null) : { endpoint: 'fal-ai/nano-banana', input: { prompt: p, aspect_ratio: aspect } };
}
export function bestPictureRequest(prompt: string, aspect: Aspect, reference: string | null): StudioRequest {
  return reference ? { endpoint: 'fal-ai/nano-banana-pro/edit', input: { prompt, image_urls: [reference], aspect_ratio: aspect, resolution: '2K' } } : { endpoint: 'fal-ai/nano-banana-pro', input: { prompt, aspect_ratio: aspect, resolution: '2K' } };
}
/** The clip itself, in the shape the PC sends it: `pictures` is the first picture, or the photos. */
export function videoRequest(c: VideoChoice, pictures: string[], aspect: Aspect): StudioRequest {
  const plan = filmPlan(c);
  const spec = videoModel(plan.id).modes[c.mode];
  if (!spec) throw new Error(`${plan.label} cannot film from this.`);
  if (c.mode !== 'text' && !pictures.length) throw new Error('Add a picture first.');
  // Without a picture to follow, the anime look is said in full.
  const look = c.look !== 'anime' ? '' : c.mode === 'image' ? ANIME_MOTION : words(ANIME_FRAME, ANIME_MOTION);
  const shape: VideoAspect = aspect === '4:5' ? '1:1' : aspect;
  return {
    endpoint: spec.endpoint,
    input: spec.input({ prompt: words(c.prompt.trim(), look), seconds: plan.seconds, audio: plan.audio, aspect: shape, ...(c.mode === 'image' ? { image: pictures[0]! } : c.mode === 'refs' ? { images: pictures.slice(0, videoModel(plan.id).maxRefs ?? 1) } : {}) }),
  };
}
/** A draft the user likes, made 1080p: the very same motion and sound. */
export const finishRequest = (request: string): StudioRequest => ({ endpoint: KLING45_DRAFT_TO_VIDEO, input: {}, draftJob: request });

/** The shape nearest to a photo's own. */
export function shapeOf(width: number, height: number): Aspect {
  const r = width > 0 && height > 0 ? width / height : 1;
  return r > 1.3 ? '16:9' : r < 0.77 ? '9:16' : '1:1';
}

const DAY = 86_400_000;
/** What making this draft 1080p needs (null: not a draft, or the AI service no longer keeps it: 14 days). */
export function draftOf(c: Creation, now = Date.now()): { request: string; credits: number; daysLeft: number } | null {
  if (!c.draft || c.pending || !c.uri) return null;
  // An hour's margin.
  const left = (c.draft.expiresAt ?? Date.parse(c.createdAt) + 14 * DAY) - 3_600_000 - now;
  return left > 0 ? { request: c.draft.request, credits: finishCredits(c.draft.seconds), daysLeft: Math.max(1, Math.floor(left / DAY)) } : null;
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

export type JobState = { phase: 'queued' | 'working'; position?: number } | { phase: 'done'; url: string; draft?: { expiresAt: number | null } } | { phase: 'failed'; reason: string };

/** The user left the screen: the work goes on, and Recent shows it when it is done. */
export class StoppedWatching extends Error {}
/** Keo Cloud cannot be reached now: says nothing about the work itself. */
export class Unreachable extends Error {}
/** The work goes on, but the phone stopped following it: Recent looks again. */
export class StillGoing extends Error {}

export class CreateApi {
  constructor(private readonly d: CreateDeps) {}

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.d.token();
    if (!token) throw new Error('Sign in to your Keo account first.');
    let r: Response;
    try {
      r = await this.d.fetch(path.startsWith('http') ? path : `${this.d.gatewayUrl}/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    } catch {
      throw new Unreachable('Keo could not reach Keo Cloud. Check your internet connection.');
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

  /** A picture made or changed in the chat, from the plan's pictures. `pictures`: data URLs, in the order the words name them. */
  async chatPicture(o: { prompt: string; pictures: string[]; shape: Aspect | null; cutout: boolean }, signal: AbortSignal): Promise<{ b64: string; mediaType: string }> {
    const images = o.pictures.map((u) => {
      const m = /^data:([^;,]+);base64,(.+)$/s.exec(u);
      if (!m) throw new Error('One of the pictures could not be read.');
      return { type: m[1]!, data: m[2]! };
    });
    if (images.reduce((n, p) => n + p.data.length, 0) > 28_000_000) throw new Error('Those pictures are too big together. Use fewer or smaller ones.');
    const r = await this.call<{ b64: string; mediaType: string; references?: number }>('images', {
      method: 'POST',
      signal,
      body: JSON.stringify({ prompt: o.prompt, quality: 'medium', ...(o.shape ? { aspect: o.shape } : {}), ...(o.cutout ? { background: 'transparent' } : {}), ...(images.length > 1 ? { images } : images.length ? { image: images[0] } : {}) }),
    });
    if (images.length > 1 && r.references !== images.length) throw new Error('Keo Cloud did not use all of your pictures, so this one was not kept.');
    return r;
  }

  /** Starts a Keo Studio AI request (paid in credits); returns its id and what it cost. */
  async run(req: StudioRequest): Promise<{ id: string; statusUrl: string; resultUrl: string; credits: number; left: number }> {
    const r = await this.call<{ request_id: string; status_url: string; response_url: string; credits: number; left: number }>('studio/run', { method: 'POST', body: JSON.stringify(req) });
    return { id: r.request_id, statusUrl: r.status_url, resultUrl: r.response_url, credits: r.credits, left: r.left };
  }

  /**
   * A picture for a request: put in the AI service's storage (as the PC does), or, when that cannot
   * take it, sent inside the request.
   */
  async link(url: string): Promise<string> {
    const cut = url.indexOf(';base64,');
    if (!url.startsWith('data:') || cut < 0) return url;
    const p = { type: url.slice(5, cut), data: url.slice(cut + 8) };
    try {
      const to = await this.call<{ upload_url: string; file_url: string }>('studio/upload', { method: 'POST', body: JSON.stringify({ content_type: p.type, file_name: `keo-phone.${p.type === 'image/png' ? 'png' : p.type === 'image/webp' ? 'webp' : 'jpg'}` }) });
      const bin = atob(p.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      // The storage's own signed address: the account's token is never sent there.
      const put = await this.d.fetch(to.upload_url, { method: 'PUT', headers: { 'content-type': p.type }, body: bytes });
      if (put.ok) return to.file_url;
    } catch (e) {
      if (/credits/i.test(e instanceof Error ? e.message : '')) throw e;
    }
    return url;
  }

  /** Where a request is; when done, the picture's or video's address. */
  async state(job: { statusUrl: string; resultUrl: string }): Promise<JobState> {
    const st = await this.call<{ status?: string; queue_position?: number; error?: unknown }>(job.statusUrl);
    if (st.status === 'IN_QUEUE') return { phase: 'queued', ...(typeof st.queue_position === 'number' ? { position: st.queue_position } : {}) };
    if (st.status === 'IN_PROGRESS') return { phase: 'working' };
    if (st.status !== 'COMPLETED') return { phase: 'working' };
    if (st.error) return { phase: 'failed', reason: `${typeof st.error === 'string' ? st.error : 'The AI service could not make it'}. Your credits were given back.` };
    let out: { draft_id?: unknown; draft_expires_at?: unknown; video?: { url?: string }; images?: Array<{ url?: string }>; image?: { url?: string } };
    try {
      out = await this.call(job.resultUrl);
    } catch (e) {
      // No internet for a moment is not a failed clip.
      if (e instanceof Unreachable) throw e;
      return { phase: 'failed', reason: `${e instanceof Error ? e.message : String(e)} Your credits were given back.` };
    }
    const url = out.video?.url ?? out.images?.[0]?.url ?? out.image?.url;
    return url ? { phase: 'done', url, ...(typeof out.draft_id === 'string' && out.draft_id ? { draft: { expiresAt: typeof out.draft_expires_at === 'number' ? out.draft_expires_at : null } } : {}) } : { phase: 'failed', reason: 'The AI service finished without a result. Your credits were given back.' };
  }

  /** Waits for a request to finish (checks every few seconds), telling `progress` how it goes. */
  async wait(job: { statusUrl: string; resultUrl: string }, progress: (s: JobState) => void, signal: AbortSignal, everyMs = 4000): Promise<JobState> {
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let lost = 0;
    for (let i = 0; i < 450; i++) {
      if (signal.aborted) throw new StoppedWatching();
      try {
        const s = await this.state(job);
        lost = 0;
        progress(s);
        if (s.phase === 'done' || s.phase === 'failed') return s;
      } catch (e) {
        if (!(e instanceof Unreachable)) throw e;
        if (++lost >= 8) throw new StillGoing('The internet connection was lost. It keeps going; look in Recent when you are back online.');
      }
      await sleep(everyMs);
    }
    throw new StillGoing('It is taking very long. It keeps going; look in Recent later.');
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
  /** What filmed it, for Recent (“Kling 4.5 draft (480p), 8 s”). */
  made?: string;
  /** A 480p draft that can be made 1080p: its request at Keo Cloud and its length. */
  draft?: { request: string; seconds: number; expiresAt: number | null } | null;
}

/** Puts a creation at the top of Recent (the newest sixty). */
export async function keepCreation(store: { getMeta(k: string): Promise<string | null>; setMeta(k: string, v: string): Promise<void> }, c: Creation): Promise<Creation[]> {
  const all = JSON.parse((await store.getMeta('creations')) ?? '[]') as Creation[];
  const next = [c, ...all.filter((x) => x.id !== c.id)].slice(0, 60);
  await store.setMeta('creations', JSON.stringify(next));
  return next;
}

/** A clip just paid for, as Recent keeps it while it is made. */
export function startedClip(id: string, job: { id: string; statusUrl: string; resultUrl: string; credits: number }, about: { prompt: string; made?: string | undefined; draftSeconds?: number | null }): Creation {
  return {
    id,
    kind: 'video',
    prompt: about.prompt,
    uri: '',
    createdAt: new Date().toISOString(),
    credits: job.credits,
    pending: { statusUrl: job.statusUrl, resultUrl: job.resultUrl },
    ...(about.made ? { made: about.made } : {}),
    ...(about.draftSeconds ? { draft: { request: job.id, seconds: about.draftSeconds, expiresAt: null } } : {}),
  };
}

/** The clip when it ended: kept at `uri`, or why it could not be made. */
export function finishedClip(c: Creation, s: JobState, uri: string): Creation {
  if (s.phase === 'failed') return { ...c, pending: null, uri: '', draft: null, prompt: `${c.prompt} — ${s.reason}` };
  if (s.phase !== 'done') return c;
  // Only a draft the AI service gave an id for can be made 1080p.
  return { ...c, pending: null, uri, draft: c.draft && s.draft ? { ...c.draft, expiresAt: s.draft.expiresAt } : null };
}
