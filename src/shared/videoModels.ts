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
/** The models for a finished shot (not the rough draft). */
export const SHOT_MODEL_IDS = VIDEO_MODEL_IDS.filter((id) => id !== 'ltx-draft') as [Exclude<VideoModelId, 'ltx-draft'>, ...Array<Exclude<VideoModelId, 'ltx-draft'>>];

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
  const m = byEndpoint(endpoint);
  return m ? videoModel(m.id).history : null;
}
