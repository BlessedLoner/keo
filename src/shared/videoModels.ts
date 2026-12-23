import { DRAFT_ENDPOINT, DRAFT_USD_PER_SECOND, draftFrames } from './aiPrices';

/**
 * Every AI video model Keo can film with, in one place: the app (its prices, tool choices and
 * requests), Studio's panels and Keo Cloud (what it accepts and charges) all read this list.
 *
 * A shot is made one of three ways: from a picture (its first frame), from words alone, or from
 * reference pictures (people, products, places that must look the same in the clip). Prices are
 * fal.ai's list prices in US dollars a second, read from fal.ai on the date beside each model.
 */

export type VideoMode = 'image' | 'text' | 'refs';
export type VideoAspect = '9:16' | '16:9' | '1:1';

/** What a shot asks for, the same for every model. */
export interface VideoRequest {
  prompt: string;
  /** The first frame (image mode). */
  image?: string;
  /** Reference pictures (refs mode), in order: @Image1, @Image2… in the prompt. */
  images?: string[];
  seconds: number;
  audio: boolean;
  aspect: VideoAspect;
}

export interface VideoEndpoint {
  endpoint: string;
  /** fal.ai's input for the request. */
  input(o: VideoRequest): Record<string, unknown>;
  /** The request read back from such an input (Keo Cloud checks every field this way), or why it cannot run. */
  read(i: Record<string, unknown>): VideoRequest | string;
}

export interface VideoModel {
  label: string;
  /** What it is best at, in a few words (for choosing). */
  good: string;
  /** Seconds the model can make. */
  seconds: number[];
  /** US dollars a second (silent, with sound); refs: when made from reference pictures, if that differs. */
  perSecond: { silent: number; audio: number };
  refsPerSecond?: { silent: number; audio: number };
  /** The model makes no sound. */
  silentOnly?: true;
  /** The model always makes sound (it cannot be turned off; the price is the same). */
  alwaysSound?: true;
  /** The most reference pictures it takes. */
  maxRefs?: number;
  /** How it can be made: image (the first frame), text (words alone), refs (reference pictures). */
  modes: Partial<Record<VideoMode, VideoEndpoint>>;
  /** What the user's history calls a clip of it. */
  history: string;
  /** Keo Cloud's price in US dollars, when it is not seconds × the price a second. */
  cloudUsd?: (r: VideoRequest) => number;
  /** A cheap rough draft, not a finished shot (never picked for a plan or by Auto). */
  draft?: true;
  /** Its draft can be turned into the full shot with the same motion (Kling 4.5's draft). */
  finishes?: string;
  /** A preview model (fal.ai may still change it). */
  preview?: true;
}

const text = (v: unknown, max = 2500) => String(v ?? '').slice(0, max);
const ASPECTS: VideoAspect[] = ['9:16', '16:9', '1:1'];
const aspectOf = (v: unknown): VideoAspect => (ASPECTS.includes(v as VideoAspect) ? (v as VideoAspect) : '9:16');
const inList = (n: number, list: number[]) => Number.isInteger(n) && list.includes(n);
const lengths = (list: number[]) => (list.length > 6 ? `${list[0]} to ${list.at(-1)} seconds` : `${list.slice(0, -1).join(', ')} or ${list.at(-1)} seconds`);
/** Reference pictures named in the prompt, so the model knows what each one is for (added once: Keo Cloud reads the prompt back and builds the request again). */
const REFS_NOTE = /\n\nKeep the people, products and places of (@Image\d+(, )?)+ exactly as they look in those pictures\.$/;
const withRefs = (prompt: string, n: number) => `${prompt.replace(REFS_NOTE, '').trim()}\n\nKeep the people, products and places of ${Array.from({ length: n }, (_, k) => `@Image${k + 1}`).join(', ')} exactly as they look in those pictures.`;
const refsOf = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max) : []);

const KLING_SECONDS = [3, 4, 5, 6, 7, 8, 9, 10];
const VEO_SECONDS = [4, 6, 8];
const DRAFT_LENGTHS = [3, 4, 5, 6, 8, 10];
const LONG = [4, 5, 6, 8, 10, 12, 15];
/** Kling 4.5 makes one continuous take of 3 to 45 seconds. */
const KLING45_SECONDS = [3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 45];
/** Kling 4.5's 480p draft becomes the 1080p shot with the same motion (within 14 days). */
export const KLING45_DRAFT_TO_VIDEO = 'kling/v4.5-preview/draft-to-video';

/** Kling 4.5 (fal.ai, read 2026-12-23, preview): from words or a picture (and an end picture), always with sound. */
function kling45(resolution: '1080p' | '480p'): VideoModel['modes'] {
  const read = (i: Record<string, unknown>) => {
    const seconds = Number(i.duration);
    if (!inList(seconds, KLING45_SECONDS)) return `The clip length must be ${lengths(KLING45_SECONDS)}.`;
    if ((i.resolution ?? '1080p') !== resolution) return resolution === '480p' ? 'A Kling 4.5 draft is 480p.' : 'A full Kling 4.5 shot is 1080p.';
    return seconds;
  };
  return {
    image: {
      endpoint: 'kling/v4.5-preview/image-to-video',
      input: (o) => ({ prompt: o.prompt, start_image_url: o.image, duration: o.seconds, resolution }),
      read: (i) => {
        const seconds = read(i);
        if (typeof seconds === 'string') return seconds;
        return { prompt: text(i.prompt), image: i.start_image_url as string, seconds, audio: true, aspect: '9:16' };
      },
    },
    text: {
      endpoint: 'kling/v4.5-preview/text-to-video',
      input: (o) => ({ prompt: o.prompt, duration: o.seconds, resolution, aspect_ratio: o.aspect }),
      read: (i) => {
        const seconds = read(i);
        if (typeof seconds === 'string') return seconds;
        if (!text(i.prompt).trim()) return 'Describe the shot.';
        return { prompt: text(i.prompt), seconds, audio: true, aspect: aspectOf(i.aspect_ratio) };
      },
    },
  };
}

/** Seedance 2.6 Flash: fal.ai bills tokens ((width × height × seconds × 24) / 1024): at 720p, about this a second. */
const SEEDANCE_720P = (1280 * 720 * 24) / 1024 / 1000;
const SEEDANCE = {
  image: Math.round(SEEDANCE_720P * 0.0094 * 10_000) / 10_000,
  refs: Math.round(SEEDANCE_720P * 0.0056 * 10_000) / 10_000,
};

export const VIDEO_MODELS = {
  // The everyday choice: good value, keeps a face and a look steady.
  'kling-3-pro': {
    label: 'Kling 3 Pro',
    good: 'the most lifelike people and faces',
    seconds: KLING_SECONDS,
    perSecond: { silent: 0.112, audio: 0.168 },
    history: 'AI shot (Kling)',
    modes: {
      image: {
        endpoint: 'fal-ai/kling-video/v3/pro/image-to-video',
        input: (o) => ({ prompt: o.prompt, start_image_url: o.image, duration: String(o.seconds), generate_audio: o.audio }),
        read: (i) => {
          const seconds = Number(i.duration);
          if (!inList(seconds, KLING_SECONDS)) return 'The clip length must be 3 to 10 seconds.';
          return { prompt: text(i.prompt), image: i.start_image_url as string, seconds, audio: i.generate_audio === true, aspect: '9:16' };
        },
      },
    },
  },
  // Clips with their own natural sound and speech.
  'veo-3.1-fast': {
    label: 'Veo 3.1 Fast',
    good: 'natural sound and speech',
    seconds: VEO_SECONDS,
    perSecond: { silent: 0.1, audio: 0.15 },
    history: 'AI shot (Veo)',
    modes: {
      image: {
        endpoint: 'fal-ai/veo3.1/fast/image-to-video',
        input: (o) => ({ prompt: o.prompt, image_url: o.image, duration: `${o.seconds}s`, aspect_ratio: o.aspect === '1:1' ? 'auto' : o.aspect, resolution: '720p', generate_audio: o.audio }),
        read: (i) => {
          const seconds = { '4s': 4, '6s': 6, '8s': 8 }[String(i.duration)];
          if (!seconds) return 'The clip length must be 4, 6 or 8 seconds.';
          return { prompt: text(i.prompt), image: i.image_url as string, seconds, audio: i.generate_audio === true, aspect: i.aspect_ratio === '9:16' || i.aspect_ratio === '16:9' ? i.aspect_ratio : '1:1' };
        },
      },
    },
  },
  // A rough draft for a few cents: 480p, no sound, to see the movement before paying for the real shot.
  // fal.ai bills $0.02 a second at 24 frames a second (frames / 24, so 5 s is 121 frames: a hair over 5 s).
  'ltx-draft': {
    label: 'LTX Video draft (480p, rough, no sound)',
    good: 'a cheap rough draft of the movement',
    seconds: DRAFT_LENGTHS,
    perSecond: { silent: 0.021, audio: 0.021 },
    silentOnly: true,
    draft: true,
    history: 'Rough draft (LTX)',
    cloudUsd: (r) => (draftFrames(r.seconds) / 24) * DRAFT_USD_PER_SECOND,
    modes: {
      image: {
        endpoint: DRAFT_ENDPOINT,
        input: (o) => ({ prompt: o.prompt, image_url: o.image, num_frames: draftFrames(o.seconds), frame_rate: 24, resolution: '480p', aspect_ratio: o.aspect, enable_detail_pass: false }),
        read: (i) => {
          const frames = Number(i.num_frames);
          if (!Number.isInteger(frames) || frames < 73 || frames > 241 || (frames - 1) % 8) return 'A draft is 3 to 10 seconds.';
          const seconds = (frames - 1) / 24;
          return { prompt: text(i.prompt), image: i.image_url as string, seconds, audio: false, aspect: i.aspect_ratio === '16:9' || i.aspect_ratio === '1:1' ? i.aspect_ratio : '9:16' };
        },
      },
    },
  },
  // Kling 4.5 (preview on fal.ai since 2026-12-14): one take of up to 45 s at 1080p, with sound;
  // $0.246 a second. Best for long, continuous shots and anime. No reference pictures yet.
  'kling-4.5': {
    label: 'Kling 4.5 (preview)',
    good: 'long continuous shots up to 45 s and anime, 1080p with sound',
    seconds: KLING45_SECONDS,
    perSecond: { silent: 0.246, audio: 0.246 },
    alwaysSound: true,
    preview: true,
    history: 'AI shot (Kling 4.5)',
    modes: kling45('1080p'),
  },
  // Kling 4.5's own draft: 480p at $0.066 a second; a draft the user likes becomes the 1080p shot
  // with exactly the same motion (paid at the 1080p price then).
  'kling-4.5-draft': {
    label: 'Kling 4.5 draft (480p)',
    good: 'see the real motion cheaply, then make that same clip 1080p',
    seconds: KLING45_SECONDS,
    perSecond: { silent: 0.066, audio: 0.066 },
    alwaysSound: true,
    preview: true,
    draft: true,
    finishes: 'kling-4.5',
    history: 'Draft (Kling 4.5, 480p)',
    modes: kling45('480p'),
  },
  // ByteDance Seedance 2.6 Flash (fal.ai, read 2026-12-22): words, a picture or up to 10 reference
  // pictures, 720p with sound. Priced by tokens; from reference pictures only it costs less.
  'seedance-2.6-flash': {
    label: 'Seedance 2.6 Flash',
    good: 'fast, from words alone or reference pictures',
    seconds: LONG,
    perSecond: { silent: SEEDANCE.image, audio: SEEDANCE.image },
    refsPerSecond: { silent: SEEDANCE.refs, audio: SEEDANCE.refs },
    maxRefs: 10,
    history: 'AI shot (Seedance)',
    modes: {
      image: {
        endpoint: 'bytedance/seedance-2.6/flash/image-to-video',
        input: (o) => ({ prompt: o.prompt, image_url: o.image, duration: String(o.seconds), resolution: '720p', generate_audio: o.audio }),
        read: (i) => {
          const seconds = Number(i.duration);
          if (!inList(seconds, LONG)) return `The clip length must be ${lengths(LONG)}.`;
          return { prompt: text(i.prompt), image: i.image_url as string, seconds, audio: i.generate_audio === true, aspect: '9:16' };
        },
      },
      text: {
        endpoint: 'bytedance/seedance-2.6/flash/text-to-video',
        input: (o) => ({ prompt: o.prompt, duration: String(o.seconds), resolution: '720p', aspect_ratio: o.aspect, generate_audio: o.audio }),
        read: (i) => {
          const seconds = Number(i.duration);
          if (!inList(seconds, LONG)) return `The clip length must be ${lengths(LONG)}.`;
          if (!text(i.prompt).trim()) return 'Describe the shot.';
          return { prompt: text(i.prompt), seconds, audio: i.generate_audio === true, aspect: aspectOf(i.aspect_ratio) };
        },
      },
      refs: {
        endpoint: 'bytedance/seedance-2.6/flash/reference-to-video',
        input: (o) => ({ prompt: withRefs(o.prompt, o.images?.length ?? 0), image_urls: o.images, duration: String(o.seconds), resolution: '720p', aspect_ratio: o.aspect, generate_audio: o.audio }),
        read: (i) => {
          const seconds = Number(i.duration);
          if (!inList(seconds, LONG)) return `The clip length must be ${lengths(LONG)}.`;
          const images = refsOf(i.image_urls, 10);
          if (!images.length) return 'Upload the reference pictures first.';
          return { prompt: text(i.prompt, 3000), images, seconds, audio: i.generate_audio === true, aspect: aspectOf(i.aspect_ratio) };
        },
      },
    },
  },
  // Meta Muse Video 2 (fal.ai, read 2026-12-22): words, a picture or up to 20 reference pictures of
  // characters, products or places, 720p, always with sound, $0.08 a second.
  'muse-video-2': {
    label: 'Muse Video 2',
    good: 'the same characters and products across shots, cheapest',
    seconds: LONG,
    perSecond: { silent: 0.08, audio: 0.08 },
    alwaysSound: true,
    maxRefs: 20,
    history: 'AI shot (Muse)',
    modes: {
      image: {
        endpoint: 'meta/muse-video-2/image-to-video',
        input: (o) => ({ prompt: o.prompt, image_url: o.image, duration: o.seconds, resolution: '720p', aspect_ratio: o.aspect }),
        read: (i) => {
          const seconds = Number(i.duration);
          if (!inList(seconds, LONG)) return `The clip length must be ${lengths(LONG)}.`;
          if (!text(i.prompt).trim()) return 'Describe the shot.';
          return { prompt: text(i.prompt), image: i.image_url as string, seconds, audio: true, aspect: aspectOf(i.aspect_ratio) };
        },
      },
      text: {
        endpoint: 'meta/muse-video-2/text-to-video',
        input: (o) => ({ prompt: o.prompt, duration: o.seconds, resolution: '720p', aspect_ratio: o.aspect }),
        read: (i) => {
          const seconds = Number(i.duration);
          if (!inList(seconds, LONG)) return `The clip length must be ${lengths(LONG)}.`;
          if (!text(i.prompt).trim()) return 'Describe the shot.';
          return { prompt: text(i.prompt), seconds, audio: true, aspect: aspectOf(i.aspect_ratio) };
        },
      },
      refs: {
        endpoint: 'meta/muse-video-2/reference-to-video',
        input: (o) => ({ prompt: withRefs(o.prompt, o.images?.length ?? 0), reference_image_urls: o.images, duration: o.seconds, resolution: '720p', aspect_ratio: o.aspect }),
        read: (i) => {
          const seconds = Number(i.duration);
          if (!inList(seconds, LONG)) return `The clip length must be ${lengths(LONG)}.`;
          const images = refsOf(i.reference_image_urls, 20);
          if (!images.length) return 'Upload the reference pictures first.';
          return { prompt: text(i.prompt, 3000), images, seconds, audio: true, aspect: aspectOf(i.aspect_ratio) };
        },
      },
    },
  },
} satisfies Record<string, VideoModel>;

export type VideoModelId = keyof typeof VIDEO_MODELS;
export const VIDEO_MODEL_IDS = Object.keys(VIDEO_MODELS) as [VideoModelId, ...VideoModelId[]];
export type DraftModelId = 'ltx-draft' | 'kling-4.5-draft';
export type ShotModelId = Exclude<VideoModelId, DraftModelId>;
/** The models for a finished shot (not the drafts). */
export const SHOT_MODEL_IDS = VIDEO_MODEL_IDS.filter((id) => !('draft' in VIDEO_MODELS[id])) as [ShotModelId, ...ShotModelId[]];
/** The models clips were made with before Keo knew more than three: their ids stay as they were. */
export const FIRST_MODELS: readonly VideoModelId[] = ['kling-3-pro', 'veo-3.1-fast', 'ltx-draft'];

export const videoModel = (id: VideoModelId): VideoModel => VIDEO_MODELS[id];

/** The way a shot is made from what it has: reference pictures, a first frame, or words alone. */
export function modeFor(id: VideoModelId, o: { image?: unknown; images?: unknown[] }): VideoMode | null {
  const m = videoModel(id).modes;
  if (o.images && o.images.length > 1 && m.refs) return 'refs';
  if (o.image || o.images?.length) return m.image ? 'image' : m.refs ? 'refs' : null;
  return m.text ? 'text' : null;
}

/** The nearest length a model can make. */
export function nearestSeconds(id: VideoModelId, want: number): number {
  const options = videoModel(id).seconds;
  return options.reduce((best, s) => (Math.abs(s - want) < Math.abs(best - want) ? s : best), options[0]!);
}

/** US dollars a second for a model, made this way, with or without sound. */
export function usdPerSecond(id: VideoModelId, audio: boolean, mode: VideoMode = 'image'): number {
  const m = videoModel(id);
  const p = mode === 'refs' && m.refsPerSecond ? m.refsPerSecond : m.perSecond;
  return audio || m.alwaysSound ? p.audio : p.silent;
}

/** The model and way of making behind a fal.ai endpoint (null: not a video model). */
export function byEndpoint(endpoint: string): { id: VideoModelId; mode: VideoMode; spec: VideoEndpoint } | null {
  for (const id of VIDEO_MODEL_IDS)
    for (const [mode, spec] of Object.entries(videoModel(id).modes) as Array<[VideoMode, VideoEndpoint]>) if (spec.endpoint === endpoint) return { id, mode, spec };
  return null;
}

/** What the user's history calls a clip from this endpoint (null: not a video model). */
export function historyLabel(endpoint: string): string | null {
  if (endpoint === KLING45_DRAFT_TO_VIDEO) return 'AI shot (Kling 4.5, 1080p from its draft)';
  const m = byEndpoint(endpoint);
  if (!m) return null;
  // A full shot and its draft at one address: both named (the address alone cannot tell them apart).
  const shared = VIDEO_MODEL_IDS.filter((id) => id !== m.id && Object.values(videoModel(id).modes).some((s) => s.endpoint === endpoint));
  return shared.length ? `${videoModel(m.id).history} or its 480p draft` : videoModel(m.id).history;
}

/** The look of a shot: real footage, or anime. */
export type VideoLook = 'real' | 'anime';

/**
 * Auto: the best model for one shot, and why (said to the user before anything is paid).
 * Reference pictures → Muse (keeps them the same, cheapest); anime or a long take → Kling 4.5;
 * people talking with sound → Veo; words alone → Muse; otherwise Kling 3 Pro (the most lifelike faces).
 */
export function pickModel(o: { mode: VideoMode; prompt: string; seconds: number; audio: boolean; look?: VideoLook }): { model: ShotModelId; why: string } {
  const talk = /\b(says?|said|talks?|talking|speaks?|speaking|dialogue|conversation|interview|sings?|singing)\b|["“].{3,}["”]/i.test(o.prompt);
  if (o.mode === 'refs') return { model: 'muse-video-2', why: 'it keeps the people and products of your pictures the same, for the lowest price' };
  if (o.look === 'anime') return { model: 'kling-4.5', why: 'it makes the best anime motion, in 1080p with sound' };
  if (o.seconds > 10) return { model: 'kling-4.5', why: `it films ${o.seconds} seconds in one continuous take, with no cuts` };
  if (talk && o.audio) return o.seconds <= 8 && o.mode === 'image' ? { model: 'veo-3.1-fast', why: 'it makes natural speech and sound' } : { model: 'kling-4.5', why: 'it makes speech and sound in one take' };
  if (o.mode === 'text') return { model: 'muse-video-2', why: 'it films from words alone with sound, for the lowest price' };
  return { model: 'kling-3-pro', why: 'it makes the most lifelike people and faces' };
}

