import { sceneSeconds, VisualScene } from './scene';
import { Design } from './studioDesign';
import { z } from 'zod';
import { SHOT_MODEL_IDS } from './videoModels';

/**
 * Keo Studio: a video project as layers on a timeline. The same project and the same edit
 * operations are used by the Studio page (the user dragging things) and by Keo (its tools), so
 * every change is checked the same way and can be undone.
 *
 * Times are in seconds on the project's timeline. Positions are fractions of the frame (0..1, the
 * centre of the layer); sizes of text are a percentage of the frame's height. Tracks are drawn
 * bottom first: tracks[0] is the lowest layer.
 */

export const STUDIO_VERSION = 1;

const Id = z.string().regex(/^[a-z0-9]{2,8}_[A-Za-z0-9]{4,24}$/);
const Sec = z.number().min(0).max(24 * 3600);
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/);

const SourceWord = z.object({ text: z.string().min(1).max(80), start: Sec, end: Sec }).strict();
export type SourceWord = z.infer<typeof SourceWord>;

/** The colour ranges of the HSL panel, by the hue at their middle. */
export const HSL_RANGES = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const;
const HslBand = z.object({ hue: z.number().min(-1).max(1).default(0), sat: z.number().min(-1).max(1).default(0), lum: z.number().min(-1).max(1).default(0) }).strict();

/** A colour grade (0 = unchanged for all of them). */
export const ColorGrade = z
  .object({
    exposure: z.number().min(-1).max(1).default(0),
    contrast: z.number().min(-1).max(1).default(0),
    saturation: z.number().min(-1).max(1).default(0),
    /** Warmer (+) or cooler (-). */
    temperature: z.number().min(-1).max(1).default(0),
    /** Darker corners. */
    vignette: z.number().min(0).max(1).default(0),
    // Pro grading (drawn on the graphics card; absent = unchanged). -1 to 1 unless said.
    /** Green (-) or magenta (+). */
    tint: z.number().min(-1).max(1).optional(),
    /** Brighter or darker bright parts, dark parts, the brightest and the darkest. */
    highlights: z.number().min(-1).max(1).optional(),
    shadows: z.number().min(-1).max(1).optional(),
    whites: z.number().min(-1).max(1).optional(),
    blacks: z.number().min(-1).max(1).optional(),
    /** Crisper edges (0–1). */
    sharpen: z.number().min(0).max(1).optional(),
    /** A faded, film-like lift of the blacks (0–1). */
    fade: z.number().min(0).max(1).optional(),
    /** Each colour range on its own: its hue shifted, its saturation and its lightness. */
    hsl: z.object(Object.fromEntries(HSL_RANGES.map((r) => [r, HslBand.optional()])) as Record<(typeof HSL_RANGES)[number], z.ZodOptional<typeof HslBand>>).strict().optional(),
    /** A tone curve: [input, output] points from 0 to 1 (a gentle S adds contrast). */
    curve: z.array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)])).min(2).max(12).optional(),
    /** A LUT the user imported (.cube), by its name, and how strongly it is applied. */
    lut: z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9 _-]{0,47}$/), amount: z.number().min(0).max(1).default(1) }).strict().optional(),
  })
  .strict();
export type ColorGrade = z.infer<typeof ColorGrade>;

/** The fields of a grade that need the graphics card (the others are plain picture filters). */
export function proGrade(g: ColorGrade | undefined | null): boolean {
  return !!g && !!(g.tint || g.highlights || g.shadows || g.whites || g.blacks || g.sharpen || g.fade || (g.hsl && Object.values(g.hsl).some((b) => b && (b.hue || b.sat || b.lum))) || g.curve || (g.lut && g.lut.amount > 0));
}

/**
 * A zoom keyframe of a clip: from `at` seconds into the clip, this scale centred on x, y (fractions
 * of the frame). cut: jumps there; smooth: eases there in under half a second; ramp: moves there
 * steadily from the keyframe before (a slow push or pull).
 */
export const Zoom = z
  .object({ at: Sec, scale: z.number().min(0.5).max(4), x: z.number().min(0).max(1).default(0.5), y: z.number().min(0).max(1).default(0.5), ease: z.enum(['cut', 'smooth', 'ramp']).default('cut') })
  .strict();
export type Zoom = z.infer<typeof Zoom>;

/** Voice changer effects (the same in the preview and the export). */
export const VOICE_FX = ['chipmunk', 'deep', 'robot', 'radio', 'megaphone', 'echo', 'hall', 'underwater'] as const;
export const VoiceFx = z.enum(VOICE_FX);
export const VOICE_FX_LABEL: Record<(typeof VOICE_FX)[number], string> = { chipmunk: 'Chipmunk (higher)', deep: 'Deep (lower)', robot: 'Robot', radio: 'Radio', megaphone: 'Megaphone', echo: 'Echo', hall: 'Big hall', underwater: 'Underwater' };
export type VoiceFx = z.infer<typeof VoiceFx>;
/** A three-band equalizer, in dB. */
export const Eq = z.object({ low: z.number().min(-12).max(12).default(0), mid: z.number().min(-12).max(12).default(0), high: z.number().min(-12).max(12).default(0) }).strict();
export type Eq = z.infer<typeof Eq>;
/** Equalizer presets for one click. */
export const EQ_PRESETS: Record<'voice' | 'warm' | 'bass' | 'bright' | 'phone', Eq> = {
  voice: { low: -4, mid: 3, high: 2 },
  warm: { low: 3, mid: 0, high: -2 },
  bass: { low: 6, mid: 0, high: 0 },
  bright: { low: -1, mid: 1, high: 5 },
  phone: { low: -12, mid: 6, high: -10 },
};

/** How a layer mixes with what is under it. */
export const BLENDS = ['normal', 'screen', 'multiply', 'overlay', 'lighten', 'darken', 'add', 'difference'] as const;
export const Blend = z.enum(BLENDS);
export type Blend = z.infer<typeof Blend>;

export const Transform = z
  .object({
    /** Centre of the layer, as a fraction of the frame (0.5, 0.5 = middle). */
    x: z.number().min(-2).max(3).default(0.5),
    y: z.number().min(-2).max(3).default(0.5),
    /** 1 = the layer's natural fit in the frame. */
    scale: z.number().min(0.01).max(20).default(1),
    rotation: z.number().min(-3600).max(3600).default(0),
    opacity: z.number().min(0).max(1).default(1),
  })
  .strict();
export type Transform = z.infer<typeof Transform>;

export const AssetKind = z.enum(['video', 'image', 'audio']);
export type AssetKind = z.infer<typeof AssetKind>;

export const Asset = z
  .object({
    id: Id,
    kind: AssetKind,
    /** Full path on this PC. */
    path: z.string().min(3).max(1000),
    name: z.string().min(1).max(260),
    /** Seconds (0 for pictures). */
    duration: Sec,
    width: z.number().int().min(0).max(16384),
    height: z.number().int().min(0).max(16384),
    hasAudio: z.boolean(),
    /** Where there is speech (or other sound) in the source, in source seconds (Keo's own analysis, on this PC). */
    speech: z.array(z.object({ start: Sec, end: Sec }).strict()).max(20000).optional(),
    /** The spoken words with their source times (speech-to-text); exact: word times from the service. */
    words: z.array(SourceWord).max(80000).optional(),
    wordsExact: z.boolean().optional(),
    /** Music: the beat (source seconds) and tempo, from Keo's own analysis on this PC. */
    beats: z.array(Sec).max(20000).optional(),
    bpm: z.number().min(20).max(400).nullable().optional(),
    /** What Keo saw in it, in a sentence (so it can pick the right clip for a moment). */
    about: z.string().trim().min(1).max(300).optional(),
    /** Made by an AI video model (Keo reminds the user to label the video as AI when they post it). */
    aiMade: z.boolean().optional(),
    /** How an AI shot was made (its start picture, words, model and length), so it can be made again or made longer. */
    aiRecipe: z
      .object({
        model: z.string().min(1).max(40),
        prompt: z.string().max(4000),
        /** The start picture (a file Keo keeps); "words" for a shot made from words alone. */
        frame: z.string().min(3).max(1000),
        /** Reference pictures (files Keo keeps) the shot was made from, for models that take them. */
        references: z.array(z.string().min(3).max(1000)).max(20).optional(),
        seconds: z.number().min(1).max(30),
        audio: z.boolean(),
        aspect: z.enum(['9:16', '16:9', '1:1']),
        /** Which take this is (0: the first). */
        take: z.number().int().min(0).max(999).default(0),
        /** A draft (Kling 4.5's 480p): it can be made the full shot with the same motion. */
        draft: z.boolean().optional(),
        /** Anime motion wording was added (redo and extend keep it). */
        look: z.enum(['real', 'anime']).optional(),
      })
      .strict()
      .optional(),
    /**
     * A first frame of a planned AI shot, waiting to be checked and filmed: what it shows, what moves,
     * how it is filmed, and how far it got (no film yet, a short motion test, or the full shot).
     */
    aiPlan: z
      .object({
        frame: z.string().max(3800),
        motion: z.string().max(2400),
        model: z.enum(SHOT_MODEL_IDS),
        seconds: z.number().int().min(3).max(15),
        audio: z.boolean(),
        aspect: z.enum(['9:16', '16:9', '1:1']),
        cast: z.array(z.string().max(40)).max(3).default([]),
        realism: z.enum(['real', 'draft']).default('real'),
        /** Real footage or anime (its motion wording follows it). */
        look: z.enum(['real', 'anime']).optional(),
        /** The shot's place in the video (0: the first). */
        index: z.number().int().min(0).max(99),
        take: z.number().int().min(0).max(999).default(0),
        filmed: z.enum(['no', 'test', 'final']).default('no'),
      })
      .strict()
      .optional(),
    /** Degrees clockwise the video's frames are turned to stand upright (phone videos); width and height are upright. */
    rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
    /** A light copy (540p) the preview plays instead of a big video; the export always uses the original. */
    proxy: z.string().min(1).max(1000).optional(),
    /** A copy with the background noise taken out, which Keo made of this file. */
    cleanOf: Id.optional(),
    /** A reversed copy Keo made: of which video, from where in it. */
    reverseOf: z.object({ assetId: Id, in: Sec }).strict().optional(),
    /** Where the video changes shot (seconds into it), found on this PC once. */
    scenes: z.array(Sec).max(5000).optional(),
    /** Captions burned into the picture that are filled in wherever it is shown (see studioOldCaptions.ts): their strip, as fractions of the picture, and the colours of their letters. */
    oldCaptions: z
      .object({ x0: z.number().min(0).max(1), y0: z.number().min(0).max(1), x1: z.number().min(0).max(1), y1: z.number().min(0).max(1), colours: z.array(z.tuple([z.number().min(0).max(255), z.number().min(0).max(255), z.number().min(0).max(255)])).min(1).max(3) })
      .strict()
      .optional(),
  })
  .strict();
export type Asset = z.infer<typeof Asset>;

/** How text comes in and goes out (Phase 1 set; more styles come with motion design). */
export const TextAnimIn = z.enum(['none', 'fade', 'pop', 'slide-up', 'typewriter', 'blur-in', 'words', 'letters', 'drop', 'zoom', 'wipe', 'glitch', 'wave', 'slide-left', 'slide-right', 'slide-down', 'spin', 'bounce', 'words-left', 'words-right', 'words-up', 'words-pop', 'spoken']);
/** spoken (in): letters light up as their word is said; crumble (out): they go one by one, first to last. */
export const TextAnimOut = z.enum(['none', 'crumble', 'fade', 'pop', 'slide-down', 'blur-out', 'zoom', 'wipe', 'slide-left', 'slide-right', 'slide-up']);

// ---------------------------------------------------------------- motion (any visible layer)

/** How a keyframe's value is reached from the keyframe before (hold: jumps at the keyframe). */
export const Ease = z.enum(['linear', 'in', 'out', 'in-out', 'back', 'elastic', 'bounce', 'hold']);
export type Ease = z.infer<typeof Ease>;
/** A keyframe: at `at` seconds into the clip the property is `value`. */
export const Key = z
  .object({
    at: Sec,
    value: z.number().min(-10000).max(10000),
    ease: Ease.default('in-out'),
    /** A custom ease into this keyframe, like CSS cubic-bezier(x1, y1, x2, y2); used instead of `ease`. */
    curve: z.tuple([z.number().min(0).max(1), z.number().min(-1).max(2), z.number().min(0).max(1), z.number().min(-1).max(2)]).optional(),
  })
  .strict();
export type Key = z.infer<typeof Key>;
/**
 * The properties keyframes animate: x, y (fractions of the frame, like the position), scale,
 * scaleX, scaleY (1 = normal), rotation (degrees), opacity (0..1), blur (percent of the frame
 * height). A keyframed property replaces the clip's own value.
 */
/** tiltX, tiltY: a turn in 3D, in degrees (videos and pictures: the top or the right side going away). */
export const KEY_PROPS = ['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation', 'opacity', 'blur', 'tiltX', 'tiltY'] as const;
export type KeyProp = (typeof KEY_PROPS)[number];
export const Keys = z.object(Object.fromEntries(KEY_PROPS.map((k) => [k, z.array(Key).max(300).optional()])) as Record<KeyProp, z.ZodOptional<z.ZodArray<typeof Key>>>).strict();
export type Keys = z.infer<typeof Keys>;

/** How a layer comes in or goes out (wipes and iris reveal it through a moving edge). */
export const MOTIONS = ['fade', 'slide-left', 'slide-right', 'slide-up', 'slide-down', 'zoom-in', 'zoom-out', 'pop', 'spin', 'blur', 'whip', 'flash', 'wipe-left', 'wipe-right', 'wipe-up', 'wipe-down', 'iris'] as const;
export const Entrance = z.object({ kind: z.enum(MOTIONS), seconds: z.number().min(0.05).max(5).default(0.45) }).strict();
export type Entrance = z.infer<typeof Entrance>;
/** A movement that repeats while the layer is on screen. */
export const Loop = z.object({ kind: z.enum(['float', 'pulse', 'shake', 'spin', 'sway', 'flicker']), amount: z.number().min(0).max(1).default(0.3), period: z.number().min(0.1).max(30).default(2) }).strict();
export type Loop = z.infer<typeof Loop>;
const Motion = { keys: Keys.optional(), enter: Entrance.optional(), exit: Entrance.optional(), loop: Loop.optional() };

/** A number that counts up (or down) while the text is in (like "0 → 10,000 followers"). */
export const Counter = z
  .object({ from: z.number().min(-1e12).max(1e12), to: z.number().min(-1e12).max(1e12), decimals: z.number().int().min(0).max(4).default(0), prefix: z.string().max(20).default(''), suffix: z.string().max(40).default(''), separator: z.boolean().default(true), seconds: z.number().min(0.1).max(60).optional() })
  .strict();
export type Counter = z.infer<typeof Counter>;

/** A video or picture shown in a shape (rounded corners, a circle for avatars). */
export const Mask = z.object({ shape: z.enum(['rounded', 'circle']), radius: z.number().min(0).max(0.5).default(0.08) }).strict();
export type Mask = z.infer<typeof Mask>;
/**
 * A cut-out mask over a layer (like CapCut's masks): only the part inside the shape shows (or only
 * the part outside, inverted). x, y: its middle from the layer's middle, as fractions of the layer;
 * w, h: its size as fractions of the layer; angle in degrees; feather 0–1 softens its edge.
 * linear: everything on one side of a line; mirror: a band across.
 */
export const CUT_SHAPES = ['linear', 'mirror', 'circle', 'rect', 'star', 'heart'] as const;
export const Cut = z
  .object({
    shape: z.enum(CUT_SHAPES),
    x: z.number().min(-1).max(1).default(0),
    y: z.number().min(-1).max(1).default(0),
    w: z.number().min(0.02).max(3).default(0.6),
    h: z.number().min(0.02).max(3).default(0.6),
    angle: z.number().min(-360).max(360).default(0),
    feather: z.number().min(0).max(1).default(0),
    invert: z.boolean().default(false),
  })
  .strict();
export type Cut = z.infer<typeof Cut>;
/** Shown inside a device: a phone, a browser window or a floating card. */
export const DeviceFrame = z.enum(['phone', 'browser', 'card']);

export const TextStyle = z
  .object({
    font: z.string().trim().min(1).max(80).default('Segoe UI'),
    /** Height of a line as a percentage of the frame's height. */
    sizePct: z.number().min(1).max(40).default(6),
    weight: z.enum(['normal', 'bold', 'black']).default('bold'),
    color: Hex.default('#FFFFFF'),
    /** A second colour for a left-to-right gradient fill (none: solid). */
    color2: Hex.nullable().default(null),
    align: z.enum(['left', 'center', 'right']).default('center'),
    /** Widest a line may get, as a fraction of the frame's width (it wraps after that). */
    maxWidth: z.number().min(0.1).max(6).default(0.86),
    outline: z.number().min(0).max(20).default(0),
    outlineColor: Hex.default('#000000'),
    /** A soft shadow (0: none). */
    shadow: z.number().min(0).max(60).default(8),
    /** A glow around the letters in this colour (0: none). */
    glow: z.number().min(0).max(80).default(0),
    glowColor: Hex.default('#FFFFFF'),
    /** A box behind the text. */
    box: z.boolean().default(false),
    boxColor: Hex.default('#000000B3'),
    uppercase: z.boolean().default(false),
    letterSpacing: z.number().min(-5).max(40).default(0),
    /** Text along an arc: 100 bends it into a half circle like a rainbow, 200 a full circle, negative the other way (0: straight). */
    curve: z.number().min(-200).max(200).default(0),
    lineHeight: z.number().min(0.6).max(3).default(1.15),
    italic: z.boolean().default(false),
  })
  .strict();
export type TextStyle = z.infer<typeof TextStyle>;

/** A saved version of an edit (to compare and go back to). */
export interface StudioVersion {
  id: string;
  name: string;
  at: string;
  seconds: number;
}

/** A creative direction Keo offers for a whole edit: a card the user picks (like a director's strategy board). */
export interface StudioDirection {
  name: string;
  about: string;
  /** 1–5 each: how much moves, how fast it is cut, how hard it hits. */
  motion: number;
  pace: number;
  impact: number;
  /** A few words each, shown on the card. */
  look?: string;
  music?: string;
  /** A colour that sets the card's mood. */
  accent?: string;
}

/** Keo asks the user in Studio: a question, answers to click, and maybe the edit it plans (moments with times). */
export interface StudioAsk {
  projectId: string;
  question: string;
  options: string[];
  /** The edit as a storyboard: each moment, and (when known) the media and second it shows. */
  plan?: Array<{ at: string; what: string; asset?: string; from?: number }>;
  /** Directions to choose between (the first is Keo's pick); choosing one sends its name back. */
  directions?: StudioDirection[];
}

/** Fonts that ship with Keo (free licences): the same on every PC and in every export. */
export const KEO_FONTS = [
  'Inter', 'Montserrat', 'Poppins', 'Manrope', 'DM Sans', 'Plus Jakarta Sans', 'Outfit', 'Sora', 'Space Grotesk', 'Bricolage Grotesque', 'Syne', 'Raleway',
  'Bebas Neue', 'Anton', 'Archivo Black', 'Oswald', 'Big Shoulders Display', 'Teko', 'Unbounded', 'Bungee', 'Rubik Mono One', 'Righteous', 'Black Ops One', 'Orbitron', 'Monoton', 'Bangers', 'Luckiest Guy', 'Shrikhand', 'Abril Fatface',
  'Instrument Serif', 'Playfair Display', 'DM Serif Display', 'Fraunces', 'Lora', 'Cormorant Garamond',
  'Pacifico', 'Lobster', 'Dancing Script', 'Great Vibes', 'Kaushan Script', 'Caveat', 'Permanent Marker',
  'JetBrains Mono', 'Space Mono', 'Press Start 2P',
] as const;
/** What kind of lettering each Keo font is (for the font gallery). */
export const FONT_KIND: Record<(typeof KEO_FONTS)[number], 'Sans' | 'Display' | 'Serif' | 'Script' | 'Mono'> = {
  Inter: 'Sans', Montserrat: 'Sans', Poppins: 'Sans', Manrope: 'Sans', 'DM Sans': 'Sans', 'Plus Jakarta Sans': 'Sans', Outfit: 'Sans', Sora: 'Sans', 'Space Grotesk': 'Sans', 'Bricolage Grotesque': 'Sans', Syne: 'Sans', Raleway: 'Sans',
  'Bebas Neue': 'Display', Anton: 'Display', 'Archivo Black': 'Display', Oswald: 'Display', 'Big Shoulders Display': 'Display', Teko: 'Display', Unbounded: 'Display', Bungee: 'Display', 'Rubik Mono One': 'Display', Righteous: 'Display', 'Black Ops One': 'Display', Orbitron: 'Display', Monoton: 'Display', Bangers: 'Display', 'Luckiest Guy': 'Display', Shrikhand: 'Display', 'Abril Fatface': 'Display',
  'Instrument Serif': 'Serif', 'Playfair Display': 'Serif', 'DM Serif Display': 'Serif', Fraunces: 'Serif', Lora: 'Serif', 'Cormorant Garamond': 'Serif',
  Pacifico: 'Script', Lobster: 'Script', 'Dancing Script': 'Script', 'Great Vibes': 'Script', 'Kaushan Script': 'Script', Caveat: 'Script', 'Permanent Marker': 'Script',
  'JetBrains Mono': 'Mono', 'Space Mono': 'Mono', 'Press Start 2P': 'Mono',
};
/** Fonts of Windows itself (on every Windows PC). */
export const SYSTEM_FONTS = ['Segoe UI', 'Segoe UI Black', 'Arial', 'Arial Black', 'Impact', 'Georgia', 'Times New Roman', 'Trebuchet MS', 'Verdana', 'Consolas', 'Comic Sans MS', 'Bahnschrift'] as const;

/**
 * Rich text: a run of words (word `from` up to, not including, word `to`, counting the words of
 * the text) in its own font, colour, size (`scale` × the text's size), italic, weight or capitals:
 * "Do / what you love / AND" with a big word over small ones, or one word in red serif italic.
 */
export const TextMark = z
  .object({
    from: z.number().int().min(0).max(2000),
    to: z.number().int().min(1).max(2000),
    font: z.string().trim().min(1).max(80).optional(),
    color: Hex.optional(),
    scale: z.number().min(0.2).max(5).optional(),
    italic: z.boolean().optional(),
    weight: z.enum(['normal', 'bold', 'black']).optional(),
    uppercase: z.boolean().optional(),
  })
  .strict();
export type TextMark = z.infer<typeof TextMark>;
/** A mark as Keo writes it: by word numbers, or by the words themselves (the first match after the marks before it). */
export const TextMarkInput = TextMark.extend({ from: z.number().int().min(0).max(2000).optional(), to: z.number().int().min(1).max(2000).optional(), words: z.string().trim().min(1).max(300).optional() }).strict();
export type TextMarkInput = z.infer<typeof TextMarkInput>;

/** Marks with words given as text turned into word numbers (marks that match nothing are left out). */
export function resolveMarks(text: string, marks: TextMarkInput[]): TextMark[] {
  const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '');
  const words = text.split(/\s+/).filter(Boolean).map(norm);
  const out: TextMark[] = [];
  let after = 0;
  for (const m of marks) {
    let from = m.from;
    let to = m.to;
    if (m.words) {
      const want = m.words.split(/\s+/).filter(Boolean).map(norm);
      const find = (start: number) => {
        for (let i = start; i + want.length <= words.length; i++) if (want.every((w, k) => words[i + k] === w)) return i;
        return -1;
      };
      let at = find(after);
      if (at < 0) at = find(0);
      if (at < 0) continue;
      from = at;
      to = at + want.length;
      after = to;
    }
    if (from === undefined || to === undefined || to <= from || from >= words.length) continue;
    const { words: _w, ...rest } = m;
    out.push({ ...rest, from, to: Math.min(to, words.length) });
  }
  return out;
}

const Fades = { fadeIn: z.number().min(0).max(30).default(0), fadeOut: z.number().min(0).max(30).default(0) };

/** Green screen (chroma key) settings. */
export const Chroma = z
  .object({ color: Hex.default('#00FF00'), similarity: z.number().min(0).max(1).default(0.4), smoothness: z.number().min(0).max(1).default(0.25), spill: z.number().min(0).max(1).default(0.5) })
  .strict();
export type Chroma = z.infer<typeof Chroma>;

/** Effects on a video or picture, each with its strength (0..1). */
export const Effects = z
  .object({
    grain: z.number().min(0).max(1).optional(),
    vhs: z.number().min(0).max(1).optional(),
    glow: z.number().min(0).max(1).optional(),
    rgbSplit: z.number().min(0).max(1).optional(),
    lightLeak: z.number().min(0).max(1).optional(),
    /** Cinema bars top and bottom (strength: how wide; 1 is a 2.39:1 frame on 16:9). */
    letterbox: z.number().min(0).max(1).optional(),
    /** Film burn: warm flares flickering in from the edges. */
    filmBurn: z.number().min(0).max(1).optional(),
    /** Dreamy: a soft, pastel bloom. */
    dream: z.number().min(0).max(1).optional(),
    /** Digital glitch: slices of the picture jump sideways now and then. */
    glitch: z.number().min(0).max(1).optional(),
    /** Old TV: scanlines, a curved dark edge and a faint flicker. */
    crt: z.number().min(0).max(1).optional(),
    /** Twinkling sparkles over the picture. */
    sparkle: z.number().min(0).max(1).optional(),
    /** Soft out-of-focus circles of light drifting by. */
    bokeh: z.number().min(0).max(1).optional(),
    /** A rainbow lens flare sweeping across. */
    prism: z.number().min(0).max(1).optional(),
    /** Fast white flashes, like a club light. */
    strobe: z.number().min(0).max(1).optional(),
  })
  .strict();
export type Effects = z.infer<typeof Effects>;
/** Every effect's name (for the edit operations). */
export const EFFECT_KEYS = Object.keys(Effects.shape) as [keyof Effects, ...Array<keyof Effects>];

/** A point of a speed curve: at fraction x of the clip, this speed (1 = normal). */
export const SpeedPoint = z.object({ x: z.number().min(0).max(1), speed: z.number().min(0.1).max(10) }).strict();
export type SpeedPoint = z.infer<typeof SpeedPoint>;

/** Ready-made speed curves (like the ones short-form editors use). */
export const SPEED_PRESETS: Record<'montage' | 'hero' | 'bullet' | 'flash-in' | 'flash-out' | 'jump-cut', SpeedPoint[]> = {
  montage: [
    { x: 0, speed: 1 },
    { x: 0.25, speed: 3 },
    { x: 0.5, speed: 0.4 },
    { x: 0.75, speed: 3 },
    { x: 1, speed: 1 },
  ],
  hero: [
    { x: 0, speed: 1.4 },
    { x: 0.35, speed: 1.4 },
    { x: 0.45, speed: 0.2 },
    { x: 0.65, speed: 0.2 },
    { x: 0.75, speed: 1.4 },
    { x: 1, speed: 1.4 },
  ],
  bullet: [
    { x: 0, speed: 3 },
    { x: 0.4, speed: 3 },
    { x: 0.5, speed: 0.15 },
    { x: 0.6, speed: 3 },
    { x: 1, speed: 3 },
  ],
  'flash-in': [
    { x: 0, speed: 6 },
    { x: 0.3, speed: 1 },
    { x: 1, speed: 1 },
  ],
  'flash-out': [
    { x: 0, speed: 1 },
    { x: 0.7, speed: 1 },
    { x: 1, speed: 6 },
  ],
  'jump-cut': [
    { x: 0, speed: 1 },
    { x: 0.45, speed: 1 },
    { x: 0.5, speed: 5 },
    { x: 0.55, speed: 1 },
    { x: 1, speed: 1 },
  ],
};

/** The speed at fraction x of a curve (straight lines between its points). */
export function curveAt(points: SpeedPoint[], x: number): number {
  if (x <= points[0]!.x) return points[0]!.speed;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (x <= b.x) return a.speed + ((b.speed - a.speed) * (x - a.x)) / Math.max(1e-9, b.x - a.x);
  }
  return points.at(-1)!.speed;
}

/** The area under a curve from x0 to x1 (exact for straight segments). */
export function curveArea(points: SpeedPoint[], x0: number, x1: number): number {
  if (x1 <= x0) return 0;
  const xs = [x0, ...points.map((p) => p.x).filter((x) => x > x0 && x < x1), x1];
  let area = 0;
  for (let i = 1; i < xs.length; i++) area += ((curveAt(points, xs[i - 1]!) + curveAt(points, xs[i]!)) / 2) * (xs[i]! - xs[i - 1]!);
  return area;
}

/** The part of a curve from x0 to x1, stretched to 0..1. */
export function subCurve(points: SpeedPoint[], x0: number, x1: number): SpeedPoint[] {
  const span = Math.max(1e-6, x1 - x0);
  const inner = points.filter((p) => p.x > x0 + 1e-6 && p.x < x1 - 1e-6).map((p) => ({ x: (p.x - x0) / span, speed: p.speed }));
  return [{ x: 0, speed: curveAt(points, x0) }, ...inner, { x: 1, speed: curveAt(points, x1) }].map((p) => ({ x: Math.round(p.x * 10000) / 10000, speed: Math.round(p.speed * 1000) / 1000 }));
}

/** Seconds of the source a video clip shows in its first rt seconds (its speed, or its speed curve). */
export function sourceSpan(c: { duration: number; speed: number; speedCurve?: SpeedPoint[] | undefined }, rt: number): number {
  if (!c.speedCurve?.length) return rt * c.speed;
  return c.duration * curveArea(c.speedCurve, 0, Math.max(0, Math.min(1, rt / Math.max(1e-6, c.duration))));
}

/** Edges cut off a video or picture: fractions of its width (left, right) and height (top, bottom). */
export const Crop = z
  .object({ left: z.number().min(0).max(0.45).default(0), top: z.number().min(0).max(0.45).default(0), right: z.number().min(0).max(0.45).default(0), bottom: z.number().min(0).max(0.45).default(0) })
  .strict();
export type Crop = z.infer<typeof Crop>;

/** Transitions between two clips that touch on a track: the change is centred on the cut. */
export const TRANSITIONS = ['crossfade', 'slide', 'push', 'zoom', 'whip', 'wipe', 'blur', 'flash', 'dip', 'iris', 'slide-up', 'wipe-down', 'spin', 'zoom-out', 'flip', 'glitch', 'stretch', 'push-up', 'shrink', 'slide-down', 'wipe-left', 'wipe-up'] as const;
export const Transition = z.object({ kind: z.enum(TRANSITIONS), seconds: z.number().min(0.1).max(3).default(0.5) }).strict();
export type Transition = z.infer<typeof Transition>;

export const MediaClip = z
  .object({
    id: Id,
    type: z.literal('media'),
    /** Clips in one group move and are deleted together (gr_…). */
    group: Id.optional(),
    assetId: Id,
    start: Sec,
    duration: z.number().min(0.04).max(24 * 3600),
    /** Where in the source the clip starts (seconds; ignored for pictures). */
    in: Sec.default(0),
    speed: z.number().min(0.1).max(8).default(1),
    volume: z.number().min(0).max(4).default(1),
    /** Volume over the clip: keyframes (at: seconds into the clip, value 0..4) that replace `volume` while set. */
    volumeKeys: z.array(Key).max(300).optional(),
    ...Fades,
    /** cover: fill the frame (cropping); contain: show all of it. */
    fit: z.enum(['cover', 'contain']).default('cover'),
    transform: Transform.prefault({}),
    color: ColorGrade.optional(),
    /** Punch-ins and slow pushes: zoom keyframes (sorted by at). */
    zooms: z.array(Zoom).max(400).optional(),
    /** Voice clean-up on this clip's sound (low rumble cut, clearer voice, even loudness). */
    voice: z.boolean().default(false),
    /** Noise gate: this many dB quieter between the clip's own sentences (null: off). */
    gate: z.number().min(-40).max(0).nullable().optional(),
    /** A still: the frame at `in` held for the whole clip (no sound). */
    freeze: z.boolean().optional(),
    /** How this clip takes over from the clip just before it on its track (both show during the change). */
    transition: Transition.optional(),
    /** Edges cut off the picture (fractions of its width and height). */
    crop: Crop.optional(),
    /** Green screen: this colour made transparent (similarity, edge smoothness, spill removal 0..1). */
    chroma: Chroma.optional(),
    /** Behind a picture that does not fill the frame: a blurred, darker copy of it fills the rest. */
    backdrop: z.enum(['blur']).optional(),
    /** AI background removal: only the people in the picture show (found on this PC, no green screen needed). */
    cutout: z.boolean().optional(),
    /** Played backwards. Keo uses it only to make a reversed copy of a video (a clip is reversed by using that copy). */
    reversed: z.boolean().optional(),
    /** Mirrored left-right and/or upside down. */
    flipX: z.boolean().optional(),
    flipY: z.boolean().optional(),
    /** How the picture mixes with the layers under it (screen for light leaks and smoke, multiply for paper…). */
    blend: Blend.optional(),
    /** Voice changer on the clip's sound. */
    voiceFx: VoiceFx.optional(),
    /** Equalizer: bass (around 120 Hz), mids (1.5 kHz) and treble (above 6 kHz), each -12..12 dB. */
    eq: Eq.optional(),
    /** Looks laid over the picture (film grain, VHS, glow, RGB split, light leak), each 0..1. */
    effects: Effects.optional(),
    /** A speed curve over the clip (x: fraction of the clip); replaces `speed` while set. */
    speedCurve: z.array(SpeedPoint).min(2).max(16).optional(),
    mask: Mask.optional(),
    /** A cut-out mask (linear, mirror, circle, rectangle, star, heart). */
    cut: Cut.optional(),
    frame: DeviceFrame.optional(),
    /** A drop shadow under the layer (0: none). */
    shadow: z.number().min(0).max(60).default(0),
    /** A glass finish: a sheen across it, a bright edge and a reflection below (a screen floating in space). */
    glass: z.boolean().optional(),
    ...Motion,
  })
  .strict();
export type MediaClip = z.infer<typeof MediaClip>;

// ---------------------------------------------------------------- elements (shapes)

/**
 * Elements: plain shapes, and hand-drawn graphics creators use to point things out (they draw
 * themselves on when their style says draw): a circle scribble, an underline, a curved arrow, a
 * marker swipe, a tick, a cross, a zigzag; and filled ones: sparkle, comic burst, speech bubble,
 * heart and badge.
 */
export const ShapeKind = z.enum(['rect', 'circle', 'ring', 'line', 'arrow', 'star', 'triangle', 'scribble', 'underline', 'curved-arrow', 'marker', 'check', 'cross', 'zigzag', 'sparkle', 'burst', 'bubble', 'heart', 'badge']);
/** The hand-drawn graphics (outlines that draw themselves on) and the filled ones, with their names. */
export const GRAPHICS: Array<{ kind: z.infer<typeof ShapeKind>; name: string; outline: boolean }> = [
  { kind: 'scribble', name: 'Circle scribble', outline: true },
  { kind: 'underline', name: 'Underline', outline: true },
  { kind: 'curved-arrow', name: 'Curved arrow', outline: true },
  { kind: 'marker', name: 'Marker swipe', outline: true },
  { kind: 'check', name: 'Tick', outline: true },
  { kind: 'cross', name: 'Cross', outline: true },
  { kind: 'zigzag', name: 'Zigzag', outline: true },
  { kind: 'sparkle', name: 'Sparkle', outline: false },
  { kind: 'burst', name: 'Comic burst', outline: false },
  { kind: 'bubble', name: 'Speech bubble', outline: false },
  { kind: 'heart', name: 'Heart', outline: false },
  { kind: 'badge', name: 'Badge', outline: false },
];
export type ShapeKind = z.infer<typeof ShapeKind>;
export const ShapeStyle = z
  .object({
    /** Size as fractions of the frame's width and height. */
    width: z.number().min(0.001).max(4).default(0.5),
    height: z.number().min(0.001).max(4).default(0.1),
    /** Corner rounding of rectangles (0..0.5 of the shorter side). */
    radius: z.number().min(0).max(0.5).default(0.12),
    fill: Hex.nullable().default('#FFFFFF'),
    /** A second colour: a gradient at `angle` degrees. */
    fill2: Hex.nullable().default(null),
    angle: z.number().min(-360).max(360).default(90),
    stroke: Hex.nullable().default(null),
    /** Outline thickness in thousandths of the frame height. */
    strokeWidth: z.number().min(0).max(100).default(8),
    glow: z.number().min(0).max(80).default(0),
    glowColor: Hex.default('#FFFFFF'),
    shadow: z.number().min(0).max(60).default(0),
    /** Lines, rings and outlines draw themselves on while the layer comes in. */
    draw: z.boolean().default(false),
  })
  .strict();
export type ShapeStyle = z.infer<typeof ShapeStyle>;

export const ShapeClip = z
  .object({
    id: Id,
    type: z.literal('shape'),
    /** Clips in one group move and are deleted together (gr_…). */
    group: Id.optional(),
    start: Sec,
    duration: z.number().min(0.04).max(24 * 3600),
    shape: ShapeKind,
    style: ShapeStyle.prefault({}),
    transform: Transform.prefault({}),
    ...Motion,
  })
  .strict();
export type ShapeClip = z.infer<typeof ShapeClip>;

export const TextClip = z
  .object({
    id: Id,
    type: z.literal('text'),
    /** Clips in one group move and are deleted together (gr_…). */
    group: Id.optional(),
    start: Sec,
    duration: z.number().min(0.04).max(24 * 3600),
    text: z.string().min(1).max(2000),
    style: TextStyle.prefault({}),
    transform: Transform.prefault({}),
    animIn: TextAnimIn.default('fade'),
    animOut: TextAnimOut.default('fade'),
    /** Seconds the in/out animations take. */
    animSeconds: z.number().min(0).max(5).default(0.3),
    /** Word timings for captions (seconds from the clip's start), for word-by-word highlighting. */
    words: z.array(z.object({ text: z.string().min(1).max(80), start: Sec, end: Sec }).strict()).max(400).optional(),
    /** Captions: the word being spoken is drawn in this colour. */
    highlight: Hex.nullable().default(null),
    /**
     * Captions: how the word being spoken stands out — in the highlight colour (color), a little bigger
     * (grow), on a box of the highlight colour (box), with a hop (bounce) or a quick shake (shake).
     */
    active: z.enum(['color', 'grow', 'box', 'bounce', 'shake']).optional(),
    /** Captions: an emoji that pops in above the line when a word it stands for is said (seconds from the clip's start). */
    emoji: z.object({ at: Sec, char: z.string().min(1).max(8) }).strict().optional(),
    counter: Counter.optional(),
    /** Rich text: runs of words in their own font, colour, size or italic. */
    marks: z.array(TextMark).max(100).optional(),
    keys: Keys.optional(),
    loop: Loop.optional(),
  })
  .strict();
export type TextClip = z.infer<typeof TextClip>;

export const AudioClip = z
  .object({
    id: Id,
    type: z.literal('audio'),
    /** Clips in one group move and are deleted together (gr_…). */
    group: Id.optional(),
    assetId: Id,
    start: Sec,
    duration: z.number().min(0.04).max(24 * 3600),
    in: Sec.default(0),
    volume: z.number().min(0).max(4).default(1),
    /** Volume over the clip: keyframes (at: seconds into the clip, value 0..4) that replace `volume` while set. */
    volumeKeys: z.array(Key).max(300).optional(),
    ...Fades,
    voice: z.boolean().default(false),
    /** Noise gate: this many dB quieter between the clip's own sentences (null: off). */
    gate: z.number().min(-40).max(0).nullable().optional(),
    /** Music: this many dB quieter while someone speaks (null: never ducked). */
    duck: z.number().min(-40).max(0).nullable().default(null),
    /** Voice changer on this sound. */
    voiceFx: VoiceFx.optional(),
    /** Equalizer: bass (around 120 Hz), mids (1.5 kHz) and treble (above 6 kHz), each -12..12 dB. */
    eq: Eq.optional(),
  })
  .strict();
export type AudioClip = z.infer<typeof AudioClip>;

/**
 * An adjustment layer: a colour grade, effects and blur laid over everything under it (videos,
 * pictures, elements) while it is on the timeline. Lives on the Adjustments track.
 */
export const AdjustClip = z
  .object({
    id: Id,
    type: z.literal('adjust'),
    /** Clips in one group move and are deleted together (gr_…). */
    group: Id.optional(),
    start: Sec,
    duration: z.number().min(0.04).max(24 * 3600),
    ...Fades,
    /** How much of the adjustment shows (0..1). */
    strength: z.number().min(0).max(1).default(1),
    color: ColorGrade.optional(),
    effects: Effects.optional(),
    /** Blur of everything under it (percent of the frame height). */
    blur: z.number().min(0).max(20).default(0),
  })
  .strict();
export type AdjustClip = z.infer<typeof AdjustClip>;
export const ADJUST_TRACK = 'Adjustments';

// ---------------------------------------------------------------- motion clips

/**
 * Motion clips: ready-made motion graphics (After Effects style) drawn frame by frame by Studio's
 * engine, laid over the video on the Motion track: kinetic headlines, a word that pops, floating
 * icon bursts, pills, counters, lists, lower thirds, quotes, 3D cards, highlights, callouts and light
 * sweeps. Each piece animates in, lives (floats) and animates out on its own; `beats` (seconds into
 * the clip) make its words or items appear on the spoken words.
 */
export const MOTION_PIECES = ['headline', 'word_pop', 'icon_burst', 'chips', 'stat', 'list', 'lower_third', 'quote', 'card3d', 'highlight', 'callout', 'light_sweep', 'scene', 'backdrop', 'scene3d', 'ticker', 'countdown', 'location', 'subscribe', 'progress', 'split_title', 'price_tag', 'social_card', 'viewfinder', 'glitch_title', 'design'] as const;
export const MotionPiece = z.enum(MOTION_PIECES);
export type MotionPiece = z.infer<typeof MotionPiece>;
/** What each piece is for (shown to Keo and in the Studio). */
export const MOTION_PIECE_INFO: Record<MotionPiece, { label: string; use: string }> = {
  headline: { label: 'Headline', use: 'a topic or key line: text = the headline (its last word glows), sub = a small kicker above; beats = when each word rises' },
  word_pop: { label: 'Word pop', use: 'one strong word or short phrase slammed in with rings and sparkles (text); icon optional' },
  icon_burst: { label: 'Icon burst', use: 'floating icons around a label: items = icon names (or emoji), text = the label; beats = when each icon pops' },
  chips: { label: 'Pills', use: 'a few short points as floating pills: items = the points, text = a small heading, icon = the dot icon; beats = when each pill comes' },
  stat: { label: 'Counter', use: 'a number that counts up: value, unit ("%", "$", "k", "x"…), text = what it is; sub = a kicker' },
  list: { label: 'List', use: 'steps or tips ticked off one by one: text = the title, items = the rows; beats = when each row comes' },
  lower_third: { label: 'Lower third', use: 'a name tag: text = the name, sub = their role or handle' },
  quote: { label: 'Quote card', use: 'a quote typed word by word on a glass card: text = the quote, sub = who said it' },
  card3d: { label: '3D card', use: 'a card that swings in in 3D and floats: icon, text = the title, sub = a line under it' },
  highlight: { label: 'Highlight', use: 'a line with its key words marked by a sweeping marker: text = the line, items = the words to mark (default its last word)' },
  callout: { label: 'Callout', use: 'a note with a hand-drawn arrow pointing at something: text = the note; rotate the layer to aim the arrow' },
  light_sweep: { label: 'Light sweep', use: 'a full-frame flash of light between topics, with an optional word (text) — about 1 second' },
  scene: { label: 'Keyword scene', use: 'FULL SCREEN: the video cuts away to a clean animated background and the key words slam in as they are said (text = 1–5 words, items = the word(s) in the accent serif italic, default the last; sub = a small kicker; icon optional; value + unit make it a big counter). background = its colour (light #F4F1EA, dark #0D0C12 or a brand colour), color = the words. The voice keeps playing; 1.2–3 s' },
  scene3d: { label: '3D scene', use: 'FULL SCREEN 3D explanation that plays step by step with labels and captions: visual = the scene (the same data as visual__explain), text = its title; the scene is fitted to the clip\'s length; sub: "-" hides the captions' },
  ticker: { label: 'News ticker', use: 'a breaking-news band with a label block (sub, default LIVE) and the text (plus items) scrolling past; for news, updates, announcements' },
  countdown: { label: 'Countdown', use: 'a big number counting down from value (default 3) in a ring that empties; text = what is coming ("Launch", "Drop")' },
  location: { label: 'Location pin', use: 'a map pin drops in and the place name (text) slides out, sub = a smaller line (city, country, date); for travel and real estate' },
  subscribe: { label: 'Subscribe button', use: 'a pill button (text, default Subscribe) a pointer taps; it turns into sub (default Subscribed) with a bell ring' },
  progress: { label: 'Chapters', use: 'the parts of the video as a row (items), the current one (value, from 1) lit while its bar fills; for tutorials and long videos' },
  split_title: { label: 'Split title', use: 'a two-line title: text (bold caps) slides in from the left, sub (elegant serif) from the right, an accent bar between' },
  price_tag: { label: 'Price tag', use: 'a rotating starburst badge: value + unit ("$", "€") as the price, sub = the old price (struck through), text = a small line under it ("today only")' },
  social_card: { label: 'Social post', use: 'a glass post card: avatar, sub = the @handle, text = the post, value = likes counting up; for testimonials and reactions' },
  viewfinder: { label: 'Camera viewfinder', use: 'FULL FRAME camera overlay: corner brackets, a blinking REC dot with text (default REC), a running timecode, sub = a line at the bottom; for vlogs and behind the scenes' },
  glitch_title: { label: 'Glitch title', use: 'big caps words that arrive in digital slices with red and cyan fringes and glitch again now and then; sub = a kicker; for tech, gaming, music' },
  design: { label: 'Keo design', use: 'A motion graphic Keo designed for this video (its own layers, type, shapes, particles and timing). Ask Keo to change it.' },
  backdrop: { label: 'Backdrop', use: 'FULL SCREEN animated background (soft glows, a moving dot grid, text as a giant faint word drifting behind) to put under a framed video or a graphic; background = its colour' },
};
/** Icons motion clips draw (line icons); anything else in an icon field is drawn as an emoji. */
export const MOTION_ICONS = ['chat', 'phone', 'memory', 'folder', 'film', 'rocket', 'sparkle', 'mic', 'check', 'clock', 'scissors', 'music', 'window', 'image', 'play', 'pin', 'speaker', 'captions', 'magic', 'send', 'search', 'heart', 'star', 'fire', 'bolt', 'money', 'chart', 'trend', 'users', 'user', 'mail', 'globe', 'camera', 'code', 'lock', 'bulb', 'target', 'gift', 'cart', 'calendar', 'book', 'home', 'like', 'eye', 'warning', 'cross', 'arrow', 'trophy', 'brain', 'coffee'] as const;

const MotionFields = {
  piece: MotionPiece,
  /** The main words (headline, word, label, name, quote…). */
  text: z.string().trim().min(1).max(200),
  /** A second line (kicker, role, attribution…). */
  sub: z.string().trim().min(1).max(160).optional(),
  /** Icons, points, rows or words to mark (by piece). */
  items: z.array(z.string().trim().min(1).max(60)).min(1).max(8).optional(),
  /** An icon name (MOTION_ICONS) or an emoji. */
  icon: z.string().trim().min(1).max(24).optional(),
  /** Counters: the number reached, and its unit. */
  value: z.number().min(-1e12).max(1e12).optional(),
  unit: z.string().max(12).optional(),
  /** Colours: two accents (glows, gradients) and the text colour. */
  accent: Hex.default('#8B6BFF'),
  accent2: Hex.default('#5FD4FF'),
  color: Hex.default('#FFFFFF'),
  font: z.string().trim().min(1).max(60).default('Poppins'),
  /** Full-screen pieces (scene, backdrop): the background colour. */
  background: Hex.optional(),
  /** The 3D scene piece: the explanation it plays (objects, labels and steps, as data). */
  visual: VisualScene.optional(),
  /** The design piece: Keo's own motion graphic (layers with keyframes, as data). */
  design: Design.optional(),
  /** Seconds into the clip when each word or item appears (on the spoken words); evenly spread when missing. */
  beats: z.array(Sec).max(16).optional(),
};

export const MotionClip = z
  .object({
    id: Id,
    type: z.literal('motion'),
    /** Clips in one group move and are deleted together (gr_…). */
    group: Id.optional(),
    start: Sec,
    duration: z.number().min(0.2).max(600),
    ...MotionFields,
    transform: Transform.prefault({}),
    ...Motion,
  })
  .strict();
export type MotionClip = z.infer<typeof MotionClip>;
/** The track motion clips go on (made above the videos and graphics, under titles and captions). */
export const MOTION_TRACK = 'Motion';
/** Where Keo puts a motion clip when it does not say: away from the middle, where a speaker's face usually is. */
export const MOTION_PLACES = ['auto', 'top', 'upper', 'center', 'lower', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export function motionPlace(place: (typeof MOTION_PLACES)[number], piece: MotionPiece, frame: { width: number; height: number }): { x: number; y: number } {
  const tall = frame.height > frame.width * 1.1;
  const at: Record<Exclude<(typeof MOTION_PLACES)[number], 'auto'>, { x: number; y: number }> = {
    top: { x: 0.5, y: tall ? 0.17 : 0.2 },
    upper: { x: 0.5, y: tall ? 0.27 : 0.3 },
    center: { x: 0.5, y: 0.5 },
    lower: { x: 0.5, y: tall ? 0.66 : 0.7 },
    bottom: { x: 0.5, y: tall ? 0.78 : 0.82 },
    left: { x: tall ? 0.5 : 0.27, y: tall ? 0.62 : 0.5 },
    right: { x: tall ? 0.5 : 0.73, y: tall ? 0.62 : 0.5 },
    'top-left': { x: tall ? 0.34 : 0.24, y: tall ? 0.16 : 0.22 },
    'top-right': { x: tall ? 0.66 : 0.76, y: tall ? 0.16 : 0.22 },
    'bottom-left': { x: tall ? 0.36 : 0.25, y: tall ? 0.8 : 0.8 },
    'bottom-right': { x: tall ? 0.64 : 0.75, y: tall ? 0.8 : 0.8 },
  };
  if (place !== 'auto') return at[place];
  if (piece === 'light_sweep' || piece === 'scene' || piece === 'backdrop' || piece === 'scene3d') return at.center;
  if (piece === 'lower_third') return at['bottom-left'];
  // A talking head fills the middle: tall videos get graphics above the head, wide ones beside it.
  return tall ? at.top : at.right;
}

const spokenKey = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Where a phrase is said: the timeline words that match it (in order, a word or two may be missed or
 * misheard), nearest to `near` when it is said more than once. Null when it is not found.
 */
export function findSpoken(words: Array<{ text: string; start: number; end: number }>, phrase: string, near?: number, after = -1): Array<{ text: string; start: number; end: number }> | null {
  const want = phrase.split(/\s+/).map(spokenKey).filter(Boolean);
  if (!want.length) return null;
  const keys = words.map((w) => spokenKey(w.text));
  let best: { hits: Array<{ text: string; start: number; end: number }>; score: number; at: number } | null = null;
  for (let i = 0; i < words.length; i++) {
    if (words[i]!.start < after) continue;
    // A match starts on one of the first two words of the phrase.
    const first = want.indexOf(keys[i]!);
    if (first < 0 || first > 1) continue;
    const hits = [words[i]!];
    let j = i + 1;
    for (let k = first + 1; k < want.length && j < words.length && j <= i + want.length + 3; k++) {
      // The next word, or the one after it (one word misheard or added).
      if (keys[j] === want[k]) hits.push(words[j++]!);
      else if (keys[j + 1] === want[k]) {
        hits.push(words[j + 1]!);
        j += 2;
      }
    }
    const score = hits.length / want.length;
    if (score < (want.length <= 2 ? 1 : 0.6)) continue;
    const dist = near === undefined ? 0 : Math.abs(words[i]!.start - near);
    if (!best || score > best.score + 0.15 || (Math.abs(score - best.score) <= 0.15 && near !== undefined && dist < Math.abs(best.at - near))) best = { hits, score, at: words[i]!.start };
  }
  return best?.hits ?? null;
}

/** Start, length and beats of a motion clip synced to its spoken words (say, and sayItems for items). */
function syncMotion(words: Array<{ text: string; start: number; end: number }>, op: { piece: MotionPiece; text: string; items?: string[] | undefined; say?: string | undefined; sayItems?: string[] | undefined; start?: number | undefined }): { start: number; duration: number; beats: number[] | undefined; heard: string } | null {
  const hits = op.say ? findSpoken(words, op.say, op.start) : null;
  if (!hits?.length) return null;
  const lead = op.piece === 'light_sweep' ? 0.35 : 0.2;
  const start = Math.max(0, hits[0]!.start - lead);
  let lastEnd = hits.at(-1)!.end;
  let beats: number[] | undefined;
  const at = (t: number) => Math.max(0, t - start);
  const n = op.items?.length ?? 0;
  if (op.piece === 'headline' || op.piece === 'quote' || op.piece === 'word_pop' || op.piece === 'scene') {
    // Each word of the text comes in when its spoken word is said (or spread over the phrase).
    const tw = op.text.split(/\s+/).filter(Boolean);
    beats = tw.map((w, i) => {
      const same = hits.find((h) => spokenKey(h.text) === spokenKey(w));
      return at(same ? same.start : hits[Math.min(hits.length - 1, Math.floor((i * hits.length) / tw.length))]!.start);
    });
    for (let i = 1; i < beats.length; i++) beats[i] = Math.max(beats[i]!, beats[i - 1]!);
    if (op.piece === 'word_pop') beats = [beats[0]!];
  } else if (op.piece === 'highlight') {
    const marks = op.items?.length ? op.items : [op.text.split(/\s+/).at(-1)!];
    beats = marks.map((m, i) => at((hits.find((h) => spokenKey(h.text) === spokenKey(m)) ?? hits[Math.min(hits.length - 1, Math.floor(((i + 1) * hits.length) / (marks.length + 1)))]!).start));
  } else if (n && (op.piece === 'chips' || op.piece === 'list' || op.piece === 'icon_burst')) {
    if (op.sayItems?.length) {
      let after = hits[0]!.start - 0.01;
      beats = [];
      for (let i = 0; i < n; i++) {
        const said = op.sayItems[i] ? findSpoken(words, op.sayItems[i]!, undefined, after) : null;
        const t = said?.[0]?.start ?? (beats.length ? start + beats.at(-1)! + 0.6 : hits[0]!.start);
        beats.push(at(t));
        if (said) {
          after = said[0]!.start;
          lastEnd = Math.max(lastEnd, said.at(-1)!.end);
        }
      }
    } else {
      const span = Math.max(0.6, lastEnd - hits[0]!.start);
      beats = Array.from({ length: n }, (_, i) => at(hits[0]!.start + (i * span) / n));
    }
  } else if (op.piece === 'stat') {
    const num = hits.find((h) => /\d/.test(h.text)) ?? hits[0]!;
    beats = [at(num.start)];
  }
  const hold = op.piece === 'light_sweep' ? 0.7 : op.piece === 'scene' ? 0.6 : 1.6;
  return { start: round(start), duration: round(Math.max(op.piece === 'light_sweep' ? 1 : op.piece === 'scene' ? 1.3 : 2.2, lastEnd - start + hold)), beats: beats?.map(round), heard: hits.map((h) => h.text).join(' ') };
}

export const Clip = z.discriminatedUnion('type', [MediaClip, TextClip, AudioClip, ShapeClip, AdjustClip, MotionClip]);
export type Clip = z.infer<typeof Clip>;
/** Clips with media behind them (video, picture or sound). */
export const isAV = (c: Clip): c is MediaClip | AudioClip => c.type === 'media' || c.type === 'audio';

export const TrackKind = z.enum(['video', 'text', 'audio']);
export type TrackKind = z.infer<typeof TrackKind>;

export const Track = z
  .object({
    id: Id,
    kind: TrackKind,
    name: z.string().min(1).max(60),
    hidden: z.boolean().default(false),
    muted: z.boolean().default(false),
    /** Locked: its clips cannot be changed, moved or deleted one by one (cuts of the whole timeline still apply). */
    locked: z.boolean().optional(),
    clips: z.array(Clip).max(5000).default([]),
  })
  .strict();
export type Track = z.infer<typeof Track>;

export const Project = z
  .object({
    version: z.literal(STUDIO_VERSION),
    id: Id,
    name: z.string().trim().min(1).max(120),
    createdAt: z.string(),
    updatedAt: z.string(),
    width: z.number().int().min(16).max(7680),
    height: z.number().int().min(16).max(7680),
    fps: z.number().int().min(1).max(120),
    background: Hex.default('#000000'),
    /** social: the export's loudness is evened out for phones and social apps (about -14 LUFS). */
    loudness: z.enum(['off', 'social']).default('off'),
    /** Markers on the timeline: moments the user (or Keo) wants to find again. */
    markers: z.array(z.object({ t: Sec, label: z.string().trim().min(1).max(60) }).strict()).max(300).default([]),
    assets: z.array(Asset).max(2000).default([]),
    tracks: z.array(Track).max(60).default([]),
    /** The chat Keo worked on it from (kept across restarts, so the project and its conversation stay linked). */
    conversationId: z.string().max(80).optional(),
    /** The conversation of Studio's own Ask Keo panel for this project. */
    panelConversationId: z.string().max(80).optional(),
    /** The video's art direction (an id from studioDirections.ts): its fonts, colours, grade and motion. */
    direction: z.string().max(40).optional(),
    /** A clip Keo cut from a long video: the clipping job it belongs to (shown with that video, not among the projects). */
    clipOf: z.string().max(40).optional(),
    /** Only holds the long video of a clipping job: never listed. */
    clipSource: z.boolean().optional(),
  })
  .strict();
export type Project = z.infer<typeof Project>;

/** A project in the Studio list. */
export interface ProjectSummary {
  id: string;
  name: string;
  /** The chat it was worked on from, and Studio's own panel chat for it. */
  conversationId?: string;
  panelConversationId?: string;
  updatedAt: string;
  width: number;
  height: number;
  duration: number;
  clips: number;
  /** The first video or picture (for a thumbnail), null when there is none. */
  cover: Asset | null;
  /** The series it is an episode of (its number counts from 1). */
  series?: { id: string; name: string; episode: number };
  /** The clipping job it was cut by. */
  clipOf?: string;
}

/** A job for Keo's render window: an export, frames for Keo to look at, or measuring a file. */
export type RenderJob =
  | { kind: 'export'; projectId: string; exportId: string; size?: { width: number; height: number; fps: number; quality: ExportQuality; video?: ExportVideoCodec; /** Carrying on a stopped export: the frame to start at (the ones before are in the file). */ from?: number; /** A background job on a possibly slow PC (a preview copy): wait minutes, not seconds, for the encoder. */ patient?: boolean } }
  | { kind: 'frames'; projectId: string; times: number[]; width: number }
  | { kind: 'probe'; url: string }
  | { kind: 'audio'; projectId: string; sampleRate: number }
  | { kind: 'cancel'; exportId: string }
  /** A media file's sound: all of it, or from–to (seconds into the file). */
  | { kind: 'asset_audio'; projectId: string; assetId: string; sampleRate: number; from?: number; to?: number }
  /** Where people are in a video at these times (seconds into the file), and how its picture changes. */
  | { kind: 'people'; projectId: string; assetId: string; times: number[]; /** Only the colours of each moment, nobody looked for. */ colours?: boolean }
  | { kind: 'signatures'; projectId: string; assetId: string; times: number[]; /** Where the colours are counts too. */ placed?: boolean }
  /** Edit DNA: the camera move between pairs of frames of a video (zoom, pan, how much changes). */
  | { kind: 'motion'; projectId: string; assetId: string; pairs: Array<[number, number]> }
  /** Edit DNA's quality pass: the project's timeline at each time against a video of it at `source` times (how alike, 0–1). */
  | { kind: 'compare'; projectId: string; assetId: string; times: number[]; source: number[] }
  /** Where the captions burned into a video's picture are, from moments of it (seconds into the file). */
  | { kind: 'old_captions'; projectId: string; assetId: string; times: number[] }
  /** Black bars baked into a video's picture (letterbox or pillarbox): the share of each edge that is always black. */
  | { kind: 'bars'; projectId: string; assetId: string; times: number[] }
  /** The camera move between pairs of times of the project's own timeline (as drawn). */
  | { kind: 'timeline_motion'; projectId: string; pairs: Array<[number, number]> }
  | { kind: 'review'; projectId: string; times: number[] }
  | { kind: 'asset_sheet'; projectId: string; assetId: string }
  | { kind: 'export_file'; projectId: string; exportId: string; format: 'gif' | 'wav' }
  | { kind: 'denoise'; projectId: string; assetId: string; strength: number }
  | { kind: 'track'; projectId: string; assetId: string; times: number[]; box: { x: number; y: number; w: number; h: number } | null };

/** Export choices: the shorter side in pixels (or the project's own size), frame rate, quality, file name. */
export const ExportQuality = z.enum(['standard', 'high', 'best']);
export type ExportQuality = z.infer<typeof ExportQuality>;
export const ExportOptions = z
  .object({
    resolution: z.enum(['project', '720', '1080', '1440', '2160']).default('project'),
    fps: z.union([z.literal('project'), z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]).default('project'),
    quality: ExportQuality.default('high'),
    /** mp4: the video; mov: the same video as a QuickTime .mov (for Final Cut, Premiere, Macs); webm: VP9 + Opus (for websites); gif: an animated GIF (up to 480 px wide, 15 fps); wav: the sound alone. */
    format: z.enum(['mp4', 'mov', 'webm', 'gif', 'wav']).default('mp4'),
    /** MP4 and MOV: H.264 (plays everywhere) or H.265 (about 40% smaller, newer players only). */
    codec: z.enum(['h264', 'h265']).default('h264'),
    name: z.string().trim().min(1).max(80).optional(),
  })
  .strict();
export type ExportOptions = z.infer<typeof ExportOptions>;
/** The video codec an export is encoded with: H.264 or H.265 in MP4 / MOV, VP9 in WebM. */
export type ExportVideoCodec = 'h264' | 'h265' | 'vp9';
export function exportVideoCodec(o: Pick<ExportOptions, 'format' | 'codec'>): ExportVideoCodec {
  return o.format === 'webm' ? 'vp9' : o.codec;
}

/** The pixel size and frame rate an export with these options has (even numbers, the project's shape). */
export function exportSize(p: { width: number; height: number; fps: number }, o: Pick<ExportOptions, 'resolution' | 'fps'>): { width: number; height: number; fps: number } {
  const even = (n: number) => Math.max(16, Math.round(n / 2) * 2);
  const fps = o.fps === 'project' ? p.fps : o.fps;
  if (o.resolution === 'project') return { width: even(p.width), height: even(p.height), fps };
  const short = Number(o.resolution);
  const k = short / Math.min(p.width, p.height);
  return { width: even(p.width * k), height: even(p.height * k), fps };
}

/** One-click export settings for where the video goes (the shape stays the project's own). */
export const EXPORT_PRESETS: Array<{ id: string; label: string; for: string; shape: 'tall' | 'wide' | 'square' | 'portrait' | 'any'; options: Pick<ExportOptions, 'resolution' | 'fps' | 'quality' | 'format'> }> = [
  { id: 'tiktok', label: 'TikTok / Reels / Shorts', for: '1080p · 30 fps · tall 9:16', shape: 'tall', options: { resolution: '1080', fps: 30, quality: 'high', format: 'mp4' } },
  { id: 'youtube', label: 'YouTube HD', for: '1080p · 30 fps · wide 16:9', shape: 'wide', options: { resolution: '1080', fps: 30, quality: 'high', format: 'mp4' } },
  { id: 'youtube-4k', label: 'YouTube 4K', for: '2160p · 30 fps · best quality', shape: 'wide', options: { resolution: '2160', fps: 30, quality: 'best', format: 'mp4' } },
  { id: 'instagram', label: 'Instagram feed', for: '1080p · 30 fps · 4:5 or square', shape: 'portrait', options: { resolution: '1080', fps: 30, quality: 'high', format: 'mp4' } },
  { id: 'smooth', label: 'Smooth 60 fps', for: '1080p · 60 fps · sport, gaming', shape: 'any', options: { resolution: '1080', fps: 60, quality: 'high', format: 'mp4' } },
  { id: 'master', label: 'Master (for editors)', for: 'project size · best · .mov', shape: 'any', options: { resolution: 'project', fps: 'project', quality: 'best', format: 'mov' } },
  { id: 'small', label: 'Small (WhatsApp, email)', for: '720p · 30 fps · small file', shape: 'any', options: { resolution: '720', fps: 30, quality: 'standard', format: 'mp4' } },
];

/** Bits per pixel per frame for each quality (H.264). */
export const QUALITY_BPP: Record<ExportQuality, number> = { standard: 0.09, high: 0.16, best: 0.26 };
/** The newer codecs look the same with fewer bits. */
export const CODEC_BITS: Record<ExportVideoCodec, number> = { h264: 1, h265: 0.62, vp9: 0.68 };

export const FORMATS = {
  vertical: { width: 1080, height: 1920, label: 'Vertical 9:16 (TikTok, Reels, Shorts)' },
  landscape: { width: 1920, height: 1080, label: 'Landscape 16:9 (YouTube)' },
  square: { width: 1080, height: 1080, label: 'Square 1:1' },
  portrait: { width: 1080, height: 1350, label: 'Portrait 4:5 (Instagram)' },
} as const;
export type FormatId = keyof typeof FORMATS;

/** Ready-made colour looks (a starting point; every value can be changed after). */
export const LOOKS = {
  natural: { exposure: 0.05, contrast: 0.1, saturation: 0.08, temperature: 0.03, vignette: 0 },
  warm: { exposure: 0.04, contrast: 0.12, saturation: 0.12, temperature: 0.35, vignette: 0.15 },
  cool: { exposure: 0.02, contrast: 0.14, saturation: -0.05, temperature: -0.3, vignette: 0.15 },
  punchy: { exposure: 0.06, contrast: 0.3, saturation: 0.3, temperature: 0.05, vignette: 0.1 },
  cinematic: { exposure: -0.04, contrast: 0.25, saturation: -0.15, temperature: 0.12, vignette: 0.4 },
  'black-white': { exposure: 0.02, contrast: 0.3, saturation: -1, temperature: 0, vignette: 0.2 },
  'teal-orange': { exposure: 0, contrast: 0.2, saturation: 0.1, temperature: 0.08, vignette: 0.2, shadows: 0.1, hsl: { orange: { hue: 0, sat: 0.25, lum: 0.05 }, blue: { hue: -0.15, sat: 0.2, lum: -0.1 }, aqua: { hue: 0.2, sat: 0.15, lum: -0.05 }, green: { hue: 0.3, sat: -0.3, lum: 0 } }, curve: [[0, 0.02], [0.25, 0.2], [0.75, 0.82], [1, 1]] },
  film: { exposure: 0.02, contrast: 0.08, saturation: -0.12, temperature: 0.1, vignette: 0.25, fade: 0.45, highlights: -0.2, curve: [[0, 0.06], [0.3, 0.27], [0.7, 0.74], [1, 0.95]] },
  moody: { exposure: -0.08, contrast: 0.18, saturation: -0.25, temperature: -0.08, vignette: 0.45, shadows: -0.2, highlights: -0.15, tint: 0.05, hsl: { green: { hue: 0.2, sat: -0.4, lum: -0.2 }, blue: { hue: 0, sat: -0.2, lum: -0.15 } } },
  'golden-hour': { exposure: 0.06, contrast: 0.12, saturation: 0.15, temperature: 0.45, vignette: 0.2, highlights: 0.1, hsl: { orange: { hue: 0, sat: 0.2, lum: 0.1 }, yellow: { hue: -0.1, sat: 0.2, lum: 0.05 } } },
  'clean-bright': { exposure: 0.1, contrast: 0.05, saturation: 0.05, temperature: 0, vignette: 0, shadows: 0.25, whites: 0.15, sharpen: 0.25 },
  neon: { exposure: 0, contrast: 0.3, saturation: 0.35, temperature: -0.2, vignette: 0.35, tint: 0.2, hsl: { purple: { hue: 0, sat: 0.4, lum: 0.1 }, magenta: { hue: 0, sat: 0.4, lum: 0.1 }, blue: { hue: 0.1, sat: 0.3, lum: 0 } } },
  vintage: { exposure: 0.04, contrast: -0.05, saturation: -0.3, temperature: 0.25, vignette: 0.35, fade: 0.6, tint: -0.08, curve: [[0, 0.1], [0.5, 0.52], [1, 0.9]] },
  'crisp-bw': { exposure: 0.04, contrast: 0.45, saturation: -1, temperature: 0, vignette: 0.25, sharpen: 0.35, blacks: 0.2, whites: 0.15 },
} as const satisfies Record<string, ColorGrade>;
export type LookId = keyof typeof LOOKS;
export const LOOK_LABEL: Record<LookId, string> = {
  natural: 'Natural',
  warm: 'Warm',
  cool: 'Cool',
  punchy: 'Punchy',
  cinematic: 'Cinematic',
  'black-white': 'Black & white',
  'teal-orange': 'Teal & orange',
  film: 'Film',
  moody: 'Moody',
  'golden-hour': 'Golden hour',
  'clean-bright': 'Clean & bright',
  neon: 'Neon night',
  vintage: 'Vintage',
  'crisp-bw': 'Crisp B&W',
};

/** The overlay track elements go on by default. */
export const GRAPHICS_TRACK = 'Graphics';

/** The text track auto-captions go on (made on top of the others when missing). */
export const CAPTIONS_TRACK = 'Captions';
/** Short-form caption look: bold white words with an outline; the spoken word lights up. */
export const CAPTION_STYLE: Partial<TextStyle> = { sizePct: 5.6, weight: 'black', color: '#FFFFFF', outline: 6, outlineColor: '#000000', shadow: 10, uppercase: true, maxWidth: 0.84 };

// ---------------------------------------------------------------- edit operations

const ClipRef = z.string().regex(/^cl_[A-Za-z0-9]{4,24}$/);
const TrackRef = z.string().regex(/^tr_[A-Za-z0-9]{4,24}$/);
const AssetRef = z.string().regex(/^as_[A-Za-z0-9]{4,24}$/);
/** Where a new clip goes in time: a number, or "end" (after the last clip of its track). */
const At = z.union([Sec, z.literal('end')]);

/**
 * A patch of an object schema: every field optional and *without* its default, so a field that is
 * not given stays as it is. (A plain .partial() keeps the defaults: changing only the scale would
 * also put the position back in the middle, changing one colour of a grade would reset the rest.)
 */
function patchOf<S extends z.ZodRawShape>(o: z.ZodObject<S>): ReturnType<z.ZodObject<S>['partial']> {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(o.shape) as Array<[string, z.ZodType]>) shape[k] = (v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : v).optional();
  return z.object(shape).strict() as unknown as ReturnType<z.ZodObject<S>['partial']>;
}

const StylePatch = patchOf(TextStyle);
const TransformPatch = patchOf(Transform);

const SetOp = z
  .object({
    op: z.literal('set'),
    clip: ClipRef,
    text: z.string().min(1).max(2000).optional(),
    style: StylePatch.optional(),
    transform: TransformPatch.optional(),
    volume: z.number().min(0).max(4).optional(),
    /** Volume keyframes (values 0..4); null or [] removes them. */
    volumeKeys: z.array(Key).max(300).nullable().optional(),
    speed: z.number().min(0.1).max(8).optional(),
    fadeIn: z.number().min(0).max(30).optional(),
    fadeOut: z.number().min(0).max(30).optional(),
    fit: z.enum(['cover', 'contain']).optional(),
    animIn: TextAnimIn.optional(),
    animOut: TextAnimOut.optional(),
    animSeconds: z.number().min(0).max(5).optional(),
    highlight: Hex.nullable().optional(),
    /** Captions: how the spoken word stands out (null: only its colour). */
    active: z.enum(['color', 'grow', 'box', 'bounce', 'shake']).nullable().optional(),
    /** Captions: the emoji above the line (null: none). */
    emoji: z.object({ at: Sec, char: z.string().min(1).max(8) }).strict().nullable().optional(),
    /** A caption's word timings (seconds from the clip's start), for the word-by-word highlight. */
    words: z.array(z.object({ text: z.string().min(1).max(80), start: Sec, end: Sec }).strict()).max(400).optional(),
    color: patchOf(ColorGrade).nullable().optional(),
    zooms: z.array(Zoom).max(400).nullable().optional(),
    voice: z.boolean().optional(),
    gate: z.number().min(-40).max(0).nullable().optional(),
    duck: z.number().min(-40).max(0).nullable().optional(),
    /** Keyframes per property (each list replaces that property's keyframes; null or [] removes them). */
    keys: z.partialRecord(z.enum(KEY_PROPS), z.array(Key).max(300).nullable()).optional(),
    enter: Entrance.nullable().optional(),
    exit: Entrance.nullable().optional(),
    loop: Loop.nullable().optional(),
    mask: Mask.nullable().optional(),
    cut: Cut.nullable().optional(),
    frame: DeviceFrame.nullable().optional(),
    shadow: z.number().min(0).max(60).optional(),
    glass: z.boolean().optional(),
    counter: Counter.nullable().optional(),
    shapeStyle: patchOf(ShapeStyle).optional(),
    shape: ShapeKind.optional(),
    /** Motion clips: the piece and its words, items, icon, number, colours and beats (null removes a field that can be left out). */
    motion: z
      .object({
        piece: MotionPiece.optional(),
        sub: z.string().trim().min(1).max(160).nullable().optional(),
        items: z.array(z.string().trim().min(1).max(60)).min(1).max(8).nullable().optional(),
        icon: z.string().trim().min(1).max(24).nullable().optional(),
        value: z.number().min(-1e12).max(1e12).nullable().optional(),
        unit: z.string().max(12).nullable().optional(),
        accent: Hex.optional(),
        accent2: Hex.optional(),
        color: Hex.optional(),
        font: z.string().trim().min(1).max(60).optional(),
        background: Hex.nullable().optional(),
        beats: z.array(Sec).max(16).nullable().optional(),
        /** The 3D scene piece: the whole scene, changed (colours, materials, camera, steps, setting). */
        visual: VisualScene.optional(),
        /** The design piece: the whole design, changed (send every layer). */
        design: Design.optional(),
      })
      .strict()
      .optional(),
    transition: Transition.nullable().optional(),
    crop: patchOf(Crop).nullable().optional(),
    backdrop: z.enum(['blur']).nullable().optional(),
    cutout: z.boolean().optional(),
    flipX: z.boolean().optional(),
    flipY: z.boolean().optional(),
    blend: Blend.optional(),
    voiceFx: VoiceFx.nullable().optional(),
    /** Rich text marks (replace the text's marks; null or [] removes them). */
    marks: z.array(TextMarkInput).max(100).nullable().optional(),
    /** Equalizer bands to change (dB), or a preset's name; null: flat again. */
    eq: z.union([patchOf(Eq), z.enum(['voice', 'warm', 'bass', 'bright', 'phone'])]).nullable().optional(),
    chroma: patchOf(Chroma).nullable().optional(),
    /** Effects: each strength replaces that effect's (0 or null removes it); null removes them all. */
    effects: z.partialRecord(z.enum(EFFECT_KEYS), z.number().min(0).max(1).nullable()).nullable().optional(),
    /** Adjustment layers: blur of everything under it, and how much of it shows. */
    blur: z.number().min(0).max(20).optional(),
    strength: z.number().min(0).max(1).optional(),
    /** A speed curve: points, a preset's name, or null for steady speed again. */
    speedCurve: z.union([z.array(SpeedPoint).min(2).max(16), z.enum(['montage', 'hero', 'bullet', 'flash-in', 'flash-out', 'jump-cut'])]).nullable().optional(),
  })
  .strict();
/** The same change to every clip on a track (or several tracks): all captions bigger, every headline another colour, every screen without glass. */
const SetAllOp = SetOp.omit({ op: true, clip: true, text: true, words: true, zooms: true, volumeKeys: true, speedCurve: true })
  .extend({
    op: z.literal('set_all'),
    track: TrackRef.optional(),
    /** Tracks by name, e.g. "Captions" (several: one name each). */
    trackName: z.union([z.string().trim().min(1).max(60), z.array(z.string().trim().min(1).max(60)).min(1).max(12)]).optional(),
    /** Only the clips of this kind on those tracks. */
    only: z.enum(['text', 'motion', 'media', 'audio', 'shape']).optional(),
  })
  .strict();

export const EditOp = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('add_media'),
      assetId: AssetRef,
      track: TrackRef.optional(),
      /** A video track by name (made on top if there is none): e.g. B-roll. */
      trackName: z.string().trim().min(1).max(60).optional(),
      start: At.optional(),
      in: Sec.optional(),
      duration: z.number().min(0.04).optional(),
      fit: z.enum(['cover', 'contain']).optional(),
      /** Its sound (0: silent, e.g. a copy of a video already playing below). */
      volume: z.number().min(0).max(4).optional(),
      transform: TransformPatch.optional(),
      zooms: z.array(Zoom).max(400).optional(),
      mask: Mask.optional(),
      frame: DeviceFrame.optional(),
      shadow: z.number().min(0).max(60).optional(),
      glass: z.boolean().optional(),
      keys: Keys.optional(),
      enter: Entrance.optional(),
      exit: Entrance.optional(),
      loop: Loop.optional(),
      /** Edges cut off the picture. */
      crop: Crop.optional(),
      /** Only the people in the picture (AI background removal), mirrored, colour graded. */
      cutout: z.boolean().optional(),
      flipX: z.boolean().optional(),
      color: patchOf(ColorGrade).optional(),
      /** A new track named trackName goes above everything, text too (a person in front of text behind them). */
      top: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('add_text'),
      text: z.string().min(1).max(2000),
      start: Sec,
      duration: z.number().min(0.04).max(3600),
      track: TrackRef.optional(),
      /** A text track by name (made on top if there is none). */
      trackName: z.string().trim().min(1).max(60).optional(),
      style: StylePatch.optional(),
      transform: TransformPatch.optional(),
      animIn: TextAnimIn.optional(),
      animOut: TextAnimOut.optional(),
      animSeconds: z.number().min(0).max(5).optional(),
      counter: Counter.optional(),
      /** Rich text: words in their own font, colour, size or italic. */
      marks: z.array(TextMarkInput).max(100).optional(),
      keys: Keys.optional(),
      loop: Loop.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('add_audio'),
      assetId: AssetRef,
      track: TrackRef.optional(),
      /** An audio track by name (made if there is none): e.g. Music, Effects. */
      trackName: z.string().trim().min(1).max(60).optional(),
      start: At.optional(),
      in: Sec.optional(),
      duration: z.number().min(0.04).optional(),
      volume: z.number().min(0).max(4).optional(),
      duck: z.number().min(-40).max(0).nullable().optional(),
      fadeIn: z.number().min(0).max(30).optional(),
      fadeOut: z.number().min(0).max(30).optional(),
    })
    .strict(),
  /** newTrack: onto a new track of the clip's kind, made above the others (instead of track). */
  z.object({ op: z.literal('move'), clip: ClipRef, start: Sec, track: TrackRef.optional(), newTrack: z.boolean().optional() }).strict(),
  /** Trim a clip's start (keeps its end where it is) and/or its length. */
  z.object({ op: z.literal('trim'), clip: ClipRef, trimStart: z.number().min(-3600).max(3600).optional(), duration: z.number().min(0.04).optional() }).strict(),
  z.object({ op: z.literal('split'), clip: ClipRef, at: Sec }).strict(),
  /** A video's sound as its own clip on an audio track (the video itself goes quiet), to move or edit apart. */
  z.object({ op: z.literal('detach_audio'), clip: ClipRef }).strict(),
  /** Holds a video's frame at `at` for `duration` seconds; what comes after on its track moves later. */
  z.object({ op: z.literal('freeze'), clip: ClipRef, at: Sec, duration: z.number().min(0.1).max(60).default(2) }).strict(),
  /** Another video, picture or sound in a clip's place: its timing, motion, look and effects stay. */
  z.object({ op: z.literal('replace_media'), clip: ClipRef, assetId: AssetRef, in: Sec.optional() }).strict(),
  /** A marker at a moment (default label: "Marker n"); remove: the marker nearest `at` goes instead. */
  z.object({ op: z.literal('marker'), at: Sec, label: z.string().trim().min(1).max(60).optional(), remove: z.boolean().optional() }).strict(),
  /** Group clips: they move and are deleted together (ungroup: the clip's group comes apart). */
  z.object({ op: z.literal('group'), clips: z.array(ClipRef).min(2).max(200) }).strict(),
  z.object({ op: z.literal('ungroup'), clip: ClipRef }).strict(),
  /** A copy of a clip (default: right after it, on the same track). */
  z.object({ op: z.literal('duplicate'), clip: ClipRef, start: At.optional(), track: TrackRef.optional() }).strict(),
  /** Delete a clip; ripple: later clips on its track move left to close the gap. */
  z.object({ op: z.literal('delete'), clip: ClipRef, ripple: z.boolean().optional() }).strict(),
  /** Cut a time range out of the whole timeline (every track), closing the gap. */
  z.object({ op: z.literal('cut_range'), from: Sec, to: Sec }).strict(),
  /** Cut several time ranges out of the whole timeline at once (times as they are before any of them is cut). */
  z.object({
    op: z.literal('cut_ranges'),
    ranges: z.array(z.object({ from: Sec, to: Sec }).strict()).min(1).max(5000),
    /** keep: music and background sound play on unbroken (only their end gets shorter) — for removing pauses and small bits. */
    music: z.enum(['cut', 'keep']).optional(),
  }).strict(),
  SetOp,
  SetAllOp,
  /** An adjustment layer (colour, effects, blur over everything under it) on the Adjustments track (made above the videos and graphics, under text). */
  z
    .object({
      op: z.literal('add_adjust'),
      start: Sec,
      duration: z.number().min(0.04).max(24 * 3600),
      color: patchOf(ColorGrade).optional(),
      effects: z.partialRecord(z.enum(EFFECT_KEYS), z.number().min(0).max(1)).optional(),
      blur: z.number().min(0).max(20).optional(),
      strength: z.number().min(0).max(1).optional(),
    })
    .strict(),
  /** An element (shape) on an overlay track: by default the Graphics track, made above the videos when missing. */
  z
    .object({
      op: z.literal('add_shape'),
      shape: ShapeKind,
      start: Sec,
      duration: z.number().min(0.04).max(3600),
      track: TrackRef.optional(),
      trackName: z.string().trim().min(1).max(60).optional(),
      style: patchOf(ShapeStyle).optional(),
      transform: TransformPatch.optional(),
      keys: Keys.optional(),
      enter: Entrance.optional(),
      exit: Entrance.optional(),
      loop: Loop.optional(),
    })
    .strict(),
  /** A motion clip (motion graphics) on the Motion track (made above the videos and graphics when missing). */
  z
    .object({
      op: z.literal('add_motion'),
      ...MotionFields,
      accent: Hex.optional(),
      accent2: Hex.optional(),
      color: Hex.optional(),
      font: z.string().trim().min(1).max(60).optional(),
      /** When it starts (timeline seconds); with `say`, the spoken words set it (start then only picks the nearest place they are said). */
      start: Sec.optional(),
      /** How long it stays; with `say`, until a moment after the words are said. */
      duration: z.number().min(0.2).max(600).optional(),
      /** Sync to the speech: the words as they are said in the video (found in the transcript); the clip starts on them and its words or items come in on them. */
      say: z.string().trim().min(1).max(300).optional(),
      /** Items pieces (pills, lists, icons): the words said for each item, so each comes in on its own words. */
      sayItems: z.array(z.string().trim().min(1).max(120)).max(8).optional(),
      track: TrackRef.optional(),
      trackName: z.string().trim().min(1).max(60).optional(),
      /** Where on the frame (ignored when transform gives x and y). */
      place: z.enum(MOTION_PLACES).default('auto'),
      transform: TransformPatch.optional(),
      loop: Loop.optional(),
    })
    .strict(),
  /** Captions: one text clip per line with its words' times, on the Captions track (made if missing; replace: its old captions go). */
  z
    .object({
      op: z.literal('add_captions'),
      lines: z
        .array(z.object({ text: z.string().min(1).max(300), start: Sec, end: Sec, words: z.array(z.object({ text: z.string().min(1).max(80), start: Sec, end: Sec }).strict()).max(60).optional(), marks: z.array(TextMarkInput).max(20).optional() }).strict())
        .min(1)
        .max(3000),
      style: StylePatch.optional(),
      transform: TransformPatch.optional(),
      highlight: Hex.nullable().optional(),
      animIn: TextAnimIn.optional(),
      animOut: TextAnimOut.optional(),
      /** Seconds the in/out animations take. */
      animSeconds: z.number().min(0).max(5).optional(),
      /** How the spoken word stands out (see TextClip.active). */
      active: z.enum(['color', 'grow', 'box', 'bounce', 'shake']).optional(),
      /** An emoji above a line when a word it stands for is said (money 💰, idea 💡, fire 🔥…). */
      emoji: z.boolean().optional(),
      /** Kept clear of TikTok, Reels and Shorts buttons and descriptions on a tall video. */
      safe: z.boolean().optional(),
      replace: z.boolean().default(true),
    })
    .strict(),
  z.object({ op: z.literal('add_track'), kind: TrackKind, name: z.string().trim().min(1).max(60).optional() }).strict(),
  /** position: the track drawn under all others (bottom) or over them (top). trackName: the track by its name instead of track. */
  z.object({ op: z.literal('set_track'), track: TrackRef.optional(), trackName: z.string().trim().min(1).max(60).optional(), hidden: z.boolean().optional(), muted: z.boolean().optional(), locked: z.boolean().optional(), name: z.string().trim().min(1).max(60).optional(), position: z.enum(['bottom', 'top', 'up', 'down']).optional() }).strict(),
  z.object({ op: z.literal('delete_track'), track: TrackRef }).strict(),
  /** Every whole-word match of a word or phrase, in all text and captions, replaced (e.g. a name speech-to-text misheard). */
  z.object({ op: z.literal('replace_words'), find: z.string().trim().min(1).max(80), replace: z.string().trim().min(1).max(80) }).strict(),
  z.object({ op: z.literal('set_project'), name: z.string().trim().min(1).max(120).optional(), width: z.number().int().min(16).max(7680).optional(), height: z.number().int().min(16).max(7680).optional(), fps: z.number().int().min(1).max(120).optional(), background: Hex.optional(), loudness: z.enum(['off', 'social']).optional() }).strict(),
]);
export type EditOp = z.infer<typeof EditOp>;

export class EditError extends Error {}

/**
 * Where captions stay readable on a tall video posted to TikTok, Reels or Shorts: above the
 * description and the music line (the bottom fifth), below the top bar, and clear of the column of
 * buttons on the right (x: the centre moves a little left, maxWidth: the widest line).
 */
export const SAFE_ZONE = { top: 0.14, bottom: 0.7, x: 0.47, maxWidth: 0.76 } as const;

/** Words and the emoji they stand for (whole words; the first one said in a line is used). */
const EMOJI: Array<[RegExp, string]> = [
  [/^(money|cash|paid|pay|rich|dollars?|pounds?|profit|income|salary|budget)$/, '💰'],
  [/^(fire|hot|lit|insane|crazy)$/, '🔥'],
  [/^(idea|ideas|tip|tips|hack|hacks|trick|secret|secrets)$/, '💡'],
  [/^(love|loved|heart|lovely)$/, '❤️'],
  [/^(time|hours?|minutes?|today|tomorrow|deadline|fast|quick|quickly)$/, '⏰'],
  [/^(grow|growth|growing|more|increase|scale|up)$/, '📈'],
  [/^(win|won|winner|best|top|champion|success)$/, '🏆'],
  [/^(funny|laugh|lol|joke|hilarious)$/, '😂'],
  [/^(wow|mind|shocked|unbelievable|wild)$/, '🤯'],
  [/^(launch|start|started|rocket|boost)$/, '🚀'],
  [/^(phone|app|apps|iphone|android)$/, '📱'],
  [/^(food|eat|eating|dinner|lunch|breakfast|recipe)$/, '🍔'],
  [/^(travel|trip|flight|holiday|vacation)$/, '✈️'],
  [/^(music|song|songs|beat|sing)$/, '🎵'],
  [/^(warning|careful|danger|mistake|mistakes|never|stop)$/, '⚠️'],
  [/^(yes|right|correct|done|easy)$/, '✅'],
  [/^(no|wrong|fail|failed)$/, '❌'],
  [/^(think|thinking|why|question|wonder)$/, '🤔'],
  [/^(look|see|watch|eyes)$/, '👀'],
  [/^(star|amazing|perfect|incredible)$/, '⭐'],
  [/^(world|global|everyone|people)$/, '🌍'],
  [/^(work|working|job|business|career)$/, '💼'],
  [/^(learn|learning|study|school|book|books)$/, '📚'],
  [/^(gym|workout|strong|fitness|health|healthy)$/, '💪'],
];
/** The emoji for a caption line: the first word said that stands for one, and when it is said. */
export function emojiFor(words: Array<{ text: string; start: number }>): { at: number; char: string } | null {
  for (const w of words)
    for (const part of w.text.toLowerCase().split(/\s+/)) {
      const plainWord = part.replace(/[^\p{L}\p{N}]+/gu, '');
      const hit = EMOJI.find(([re]) => re.test(plainWord));
      if (hit) return { at: w.start, char: hit[1] };
    }
  return null;
}

const rid = (prefix: string, rand: () => string) => `${prefix}_${rand()}`;
const defaultRand = () => Math.random().toString(36).slice(2, 12).padEnd(8, '0');

export function clipEnd(c: { start: number; duration: number }): number {
  return c.start + c.duration;
}

/** The project's length: where its last clip ends. */
export function projectDuration(p: Project): number {
  let end = 0;
  for (const t of p.tracks) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return Math.round(end * 1000) / 1000;
}

/** A stretch of time (seconds). */
export interface Span {
  start: number;
  end: number;
}

/**
 * Where a source time of a clip's media lands on the timeline (null: that part of the source is
 * not in the clip).
 */
function sourceToTimeline(c: MediaClip | AudioClip, sourceSec: number): number | null {
  const rate = c.type === 'media' ? c.speed : 1;
  const t = c.start + (sourceSec - c.in) / rate;
  return t < c.start - 1e-6 || t > clipEnd(c) + 1e-6 ? null : t;
}

/**
 * The clips that carry someone's voice: sound clips on tracks that are heard, not music (ducked, or
 * on a Music track), not sound effects (an Effects track, or under a second long).
 */
function voiceClips(p: Project): Array<{ clip: MediaClip | AudioClip; asset: Asset }> {
  const out: Array<{ clip: MediaClip | AudioClip; asset: Asset }> = [];
  for (const t of p.tracks) {
    if (t.muted || (t.kind === 'audio' && /music|effect|sfx|sound effect/i.test(t.name))) continue;
    for (const c of t.clips) {
      if (!isAV(c) || c.volume <= 0 || (c.type === 'audio' && c.duck !== null)) continue;
      const a = p.assets.find((x) => x.id === c.assetId);
      if (a && a.hasAudio && a.kind !== 'image' && a.duration >= 1) out.push({ clip: c, asset: a });
    }
  }
  return out;
}

/** Where people speak on the timeline (from the media's speech analysis), joined and sorted. */
export function timelineSpeech(p: Project): Span[] {
  const spans: Span[] = [];
  for (const { clip, asset } of voiceClips(p)) {
    if (!asset.speech) continue;
    const rate = clip.type === 'media' ? clip.speed : 1;
    const srcEnd = clip.in + clip.duration * rate;
    for (const s of asset.speech) {
      const a = Math.max(s.start, clip.in);
      const b = Math.min(s.end, srcEnd);
      if (b <= a) continue;
      spans.push({ start: clip.start + (a - clip.in) / rate, end: clip.start + (b - clip.in) / rate });
    }
  }
  return mergeRanges(spans.map((s) => ({ from: s.start, to: s.end }))).map((r) => ({ start: round(r.from), end: round(r.to) }));
}

/** Every transcribed word on the timeline, in order, with timeline times. */
export function timelineWords(p: Project): Array<{ text: string; start: number; end: number; exact: boolean }> {
  const out: Array<{ text: string; start: number; end: number; exact: boolean }> = [];
  for (const { clip, asset } of voiceClips(p)) {
    if (!asset.words) continue;
    for (const w of asset.words) {
      const a = sourceToTimeline(clip, w.start);
      const b = sourceToTimeline(clip, w.end);
      if (a === null || b === null) continue;
      out.push({ text: w.text, start: round(a), end: round(b), exact: !!asset.wordsExact });
    }
  }
  return out.sort((x, y) => x.start - y.start);
}

/** Media with sound in the timeline that has no speech analysis (or transcript) yet. */
export function needsAnalysis(p: Project, what: 'speech' | 'words'): Asset[] {
  const ids = new Set(voiceClips(p).map((v) => v.asset.id));
  return p.assets.filter((a) => ids.has(a.id) && !a[what]);
}

/**
 * How loud a ducked clip is at t (1 = full): `db` quieter while someone speaks, easing down just
 * before and back up after, with short pauses bridged so the music does not pump.
 */
export function duckGain(speech: Span[], t: number, db: number): number {
  const low = Math.pow(10, db / 20);
  let g = 1;
  for (const s of speech) {
    if (t < s.start - 0.25) break;
    if (t <= s.end + 0.45) {
      const down = t < s.start ? (s.start - t) / 0.25 : 0;
      const up = t > s.end ? (t - s.end) / 0.45 : 0;
      g = Math.min(g, low + (1 - low) * Math.max(down, up));
    }
  }
  return g;
}

/** Where one clip's own sound has speech, on the timeline (from its media's speech analysis). */
export function clipSpeech(p: Project, clip: MediaClip | AudioClip): Span[] {
  const a = p.assets.find((x) => x.id === clip.assetId);
  if (!a?.speech) return [];
  const rate = clip.type === 'media' ? clip.speed : 1;
  const srcEnd = clip.in + clip.duration * rate;
  const out: Span[] = [];
  for (const s of a.speech) {
    const from = Math.max(s.start, clip.in);
    const to = Math.min(s.end, srcEnd);
    if (to > from) out.push({ start: clip.start + (from - clip.in) / rate, end: clip.start + (to - clip.in) / rate });
  }
  return out;
}

/**
 * How loud a gated clip is at t (1 = full): full while its speech goes on (opening just before a
 * sentence and closing a moment after it), `db` quieter in the gaps.
 */
export function gateGain(speech: Span[], t: number, db: number): number {
  const low = Math.pow(10, db / 20);
  let g = low;
  for (const s of speech) {
    if (t < s.start - 0.08) break;
    if (t <= s.end + 0.25) {
      const open = t < s.start ? 1 - (s.start - t) / 0.08 : t > s.end ? 1 - (t - s.end) / 0.25 : 1;
      g = Math.max(g, low + (1 - low) * open);
    }
  }
  return g;
}

/** Speech spans with pauses shorter than `gap` bridged (for ducking). */
export function bridged(speech: Span[], gap = 0.7): Span[] {
  const out: Span[] = [];
  for (const s of speech) {
    const last = out.at(-1);
    if (last && s.start - last.end < gap) last.end = s.end;
    else out.push({ ...s });
  }
  return out;
}

export function findClip(p: Project, id: string): { track: Track; clip: Clip; index: number } | null {
  for (const track of p.tracks) {
    const index = track.clips.findIndex((c) => c.id === id);
    if (index >= 0) return { track, clip: track.clips[index]!, index };
  }
  return null;
}

export function newProject(o: { name: string; format?: FormatId; fps?: number; now?: Date; rand?: () => string }): Project {
  const rand = o.rand ?? defaultRand;
  const f = FORMATS[o.format ?? 'vertical'];
  const at = (o.now ?? new Date()).toISOString();
  return Project.parse({
    version: STUDIO_VERSION,
    id: rid('pr', rand),
    name: o.name,
    createdAt: at,
    updatedAt: at,
    width: f.width,
    height: f.height,
    fps: o.fps ?? 30,
    tracks: [
      { id: rid('tr', rand), kind: 'video', name: 'Video', clips: [] },
      { id: rid('tr', rand), kind: 'text', name: 'Text', clips: [] },
      { id: rid('tr', rand), kind: 'audio', name: 'Audio', clips: [] },
    ],
  });
}

const sortClips = (t: Track) => t.clips.sort((a, b) => a.start - b.start);
const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * A clip's own timed things (caption words, zoom keyframes) after its start moves `by` seconds
 * into it (split, trim, cut): earlier ones go (a keyframe still in effect stays, at 0); length limits
 * what is kept.
 */
function shiftInto(c: Clip, by: number, length: number): void {
  if (isAV(c) && c.volumeKeys?.length) c.volumeKeys = shiftKeys(c.volumeKeys, by, length);
  if (c.type !== 'audio' && c.type !== 'adjust' && c.keys) {
    // Each keyframed property: its value at the new start, then the keyframes after it.
    const keys: Keys = {};
    for (const k of KEY_PROPS) {
      const list = c.keys[k];
      if (!list?.length) continue;
      keys[k] = shiftKeys(list, by, length);
    }
    c.keys = keys;
  }
  if (c.type === 'text' && c.words) {
    c.words = c.words.filter((w) => w.end > by + 1e-6 && w.start < by + length).map((w) => ({ ...w, start: round(Math.max(0, w.start - by)), end: round(Math.max(0, w.end - by)) }));
    if (!c.words.length) delete c.words;
  }
  if (c.type === 'media' && c.zooms?.length) {
    // Where the zoom is at the new start, then what comes after (a ramp still under way keeps its target).
    const now = zoomAt(c.zooms, by);
    const later = c.zooms.filter((z) => z.at > by + 1e-6);
    const inside = later.filter((z) => z.at <= by + length + 1e-6);
    const target = later.find((z) => z.at > by + length + 1e-6 && z.ease === 'ramp');
    const after = [...inside, ...(inside.length || !target ? [] : [target])].map((z) => ({ ...z, at: round(z.at - by) }));
    const moved = now.scale !== 1 || now.x !== 0.5 || now.y !== 0.5;
    c.zooms = moved || after[0]?.ease === 'ramp' ? [{ at: 0, scale: round(now.scale), x: round(now.x), y: round(now.y), ease: 'cut' as const }, ...after] : after;
    if (!c.zooms.length) delete c.zooms;
  }
}

/** Keyframes of a clip that now starts `by` seconds later in its old self and lasts `length`. */
function shiftKeys(list: Key[], by: number, length: number): Key[] {
  const later = list.filter((x) => x.at > by + 1e-6 && x.at <= by + length + 1e-6).map((x) => ({ ...x, at: round(x.at - by) }));
  const next = list.find((x) => x.at > by + length + 1e-6);
  return [{ at: 0, value: round(keyValue(list, by)), ease: 'hold' as const }, ...later, ...(next ? [{ ...next, at: round(next.at - by) }] : [])];
}

/** A sound clip's volume `rt` seconds into it (its keyframes, else its volume). */
export function volumeAt(c: { volume: number; volumeKeys?: Key[] | undefined }, rt: number): number {
  return c.volumeKeys?.length ? Math.max(0, Math.min(4, keyValue(c.volumeKeys, rt))) : c.volume;
}

const easeInOut = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

/** Easing curves: progress 0..1 to 0..1 (back and elastic overshoot a little). */
/** CSS-style cubic-bezier(x1, y1, x2, y2) at progress p (0..1): the curve's height where its x is p. */
export function cubicBezier([x1, y1, x2, y2]: [number, number, number, number], p: number): number {
  const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t;
  // The t whose x is p (x rises steadily because x1 and x2 are 0..1), by halving.
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (at(x1, x2, mid) < p) lo = mid;
    else hi = mid;
  }
  return at(y1, y2, (lo + hi) / 2);
}

export const EASES: Record<Ease, (p: number) => number> = {
  linear: (p) => p,
  in: (p) => p * p * p,
  out: (p) => 1 - Math.pow(1 - p, 3),
  'in-out': easeInOut,
  back: (p) => {
    const c = 1.70158;
    return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2);
  },
  elastic: (p) => (p === 0 || p === 1 ? p : Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
  bounce: (x) => {
    const n = 7.5625;
    const d = 2.75;
    if (x < 1 / d) return n * x * x;
    if (x < 2 / d) {
      const y = x - 1.5 / d;
      return n * y * y + 0.75;
    }
    if (x < 2.5 / d) {
      const y = x - 2.25 / d;
      return n * y * y + 0.9375;
    }
    const y = x - 2.625 / d;
    return n * y * y + 0.984375;
  },
  hold: (p) => (p >= 1 ? 1 : 0),
};

/** A keyframed value at rt seconds into the clip (before the first keyframe: its value). */
export function keyValue(keys: Key[], rt: number): number {
  if (!keys.length) return 0;
  if (rt <= keys[0]!.at) return keys[0]!.value;
  for (let i = 1; i < keys.length; i++) {
    const b = keys[i]!;
    if (rt < b.at) {
      const a = keys[i - 1]!;
      const p = (rt - a.at) / Math.max(1e-6, b.at - a.at);
      const q = Math.min(1, Math.max(0, p));
      return a.value + (b.value - a.value) * (b.curve && b.ease !== 'hold' ? cubicBezier(b.curve, q) : EASES[b.ease](q));
    }
  }
  return keys.at(-1)!.value;
}
/** Seconds a smooth zoom takes to reach its keyframe. */
const ZOOM_EASE = 0.45;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** A clip's zoom (scale and its centre) at rt seconds into the clip. */
export function zoomAt(zooms: Zoom[] | undefined, rt: number): { scale: number; x: number; y: number } {
  const none = { scale: 1, x: 0.5, y: 0.5 };
  if (!zooms?.length) return none;
  let i = -1;
  for (let k = 0; k < zooms.length; k++) if (zooms[k]!.at <= rt + 1e-6) i = k;
  const next = zooms[i + 1];
  if (next?.ease === 'ramp') {
    // Moving steadily towards the next keyframe.
    const from = i >= 0 ? zooms[i]! : { ...none, at: 0 };
    const p = easeInOut(clamp01((rt - from.at) / Math.max(0.01, next.at - from.at)));
    return { scale: from.scale + (next.scale - from.scale) * p, x: from.x + (next.x - from.x) * p, y: from.y + (next.y - from.y) * p };
  }
  if (i < 0) return none;
  const z = zooms[i]!;
  const prev = i > 0 ? zooms[i - 1]! : none;
  if (z.ease !== 'smooth') return { scale: z.scale, x: z.x, y: z.y };
  const p = easeInOut(clamp01((rt - z.at) / ZOOM_EASE));
  return { scale: prev.scale + (z.scale - prev.scale) * p, x: prev.x + (z.x - prev.x) * p, y: prev.y + (z.y - prev.y) * p };
}

/** Keyframe lists sorted by time. */
function sortKeys(keys: Keys): Keys {
  const out: Keys = {};
  for (const k of KEY_PROPS) if (keys[k]?.length) out[k] = [...keys[k]!].sort((a, b) => a.at - b.at).map((x) => ({ ...x, at: round(x.at) }));
  return out;
}

/** Overlapping or touching ranges joined, sorted. */
export function mergeRanges(ranges: Array<{ from: number; to: number }>): Array<{ from: number; to: number }> {
  const sorted = ranges.filter((r) => r.to > r.from).sort((a, b) => a.from - b.from);
  const out: Array<{ from: number; to: number }> = [];
  for (const r of sorted) {
    const last = out.at(-1);
    if (last && r.from <= last.to + 1e-6) last.to = Math.max(last.to, r.to);
    else out.push({ ...r });
  }
  return out;
}

/**
 * Applies edits to a copy of the project (all of them, or none: any problem throws EditError and
 * the project is unchanged). Returns the new project and a short line per change.
 */
export function applyEdits(project: Project, ops: EditOp[], o: { rand?: () => string; now?: Date } = {}): { project: Project; changes: string[] } {
  const rand = o.rand ?? defaultRand;
  const p = structuredClone(project);
  const changes: string[] = [];
  const asset = (id: string) => {
    const a = p.assets.find((x) => x.id === id);
    if (!a) throw new EditError(`There is no media ${id} in this project.`);
    return a;
  };
  const track = (id: string | undefined, kind: TrackKind): Track => {
    if (id) {
      const t = p.tracks.find((x) => x.id === id);
      if (!t) throw new EditError(`There is no track ${id}.`);
      if (t.kind !== kind) throw new EditError(`Track ${t.name} holds ${t.kind}, not ${kind}.`);
      if (t.locked) throw new EditError(`The track ${t.name} is locked: unlock it first (set_track locked false).`);
      return t;
    }
    const existing = p.tracks.find((x) => x.kind === kind);
    if (existing) return existing;
    const t: Track = { id: rid('tr', rand), kind, name: kind === 'video' ? 'Video' : kind === 'text' ? 'Text' : 'Audio', hidden: false, muted: false, clips: [] };
    p.tracks.push(t);
    return t;
  };
  /** A new track on top of the others. */
  const addTrack = (kind: TrackKind, name: string): Track => {
    const t: Track = { id: rid('tr', rand), kind, name, hidden: false, muted: false, clips: [] };
    p.tracks.push(t);
    return t;
  };
  const endOf = (t: Track) => t.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  /** Every clip of a group, with its track. */
  const members_ = (gid: string) => p.tracks.flatMap((track) => track.clips.filter((c) => c.group === gid).map((clip) => ({ track, clip })));
  const get = (id: string) => {
    const f = findClip(p, id);
    if (!f) throw new EditError(`There is no clip ${id}.`);
    if (f.track.locked) throw new EditError(`The track ${f.track.name} is locked: unlock it first (set_track locked false).`);
    return f;
  };
  const sourceLeft = (c: Clip) => {
    if (!isAV(c)) return Infinity;
    const a = asset(c.assetId);
    if (a.kind === 'image') return Infinity;
    if (c.type === 'media' && c.speedCurve) return (a.duration - c.in) / Math.max(0.1, curveArea(c.speedCurve, 0, 1));
    return (a.duration - c.in) / (c.type === 'media' ? c.speed : 1);
  };

  // set_all becomes one set per clip, run in its place (quietly: one line says what changed).
  const queue: EditOp[] = [...ops];
  const quiet = new WeakSet<EditOp>();
  while (queue.length) {
    const op = queue.shift()!;
    switch (op.op) {
      case 'set_all': {
        const { op: _o, track, trackName, only, ...fields } = op;
        const names = trackName === undefined ? [] : Array.isArray(trackName) ? trackName : [trackName];
        const lower = (x: string) => x.trim().toLowerCase();
        const tracks = p.tracks.filter((t) => (track ? t.id === track : names.some((n) => lower(n) === lower(t.name))));
        if (!tracks.length) throw new EditError(track || names.length ? `There is no track ${track ?? names.join(', ')}. Tracks: ${p.tracks.map((t) => `${t.name} (${t.id})`).join(', ')}.` : 'set_all needs a track or trackName (e.g. "Captions").');
        const clips = tracks.flatMap((t) => t.clips).filter((c) => !only || c.type === only);
        if (!clips.length) throw new EditError(`There are no ${only ? `${only} ` : ''}clips on ${tracks.map((t) => t.name).join(', ')}.`);
        const sets = clips.map((c) => {
          const s: EditOp = { op: 'set', clip: c.id, ...fields } as EditOp;
          quiet.add(s);
          return s;
        });
        queue.unshift(...sets);
        changes.push(`Changed all ${clips.length} clip${clips.length === 1 ? '' : 's'} on ${tracks.map((t) => t.name).join(', ')}.`);
        break;
      }
      case 'add_media': {
        const a = asset(op.assetId);
        if (a.kind === 'audio') throw new EditError(`${a.name} is audio: use add_audio.`);
        let t = op.trackName && !op.track ? p.tracks.find((x) => x.kind === 'video' && x.name === op.trackName) : undefined;
        if (!t && op.trackName && !op.track) {
          t = { id: rid('tr', rand), kind: 'video', name: op.trackName, hidden: false, muted: false, clips: [] };
          // Above the other videos, below text and captions (or above everything: top).
          const firstText = op.top ? -1 : p.tracks.findIndex((x) => x.kind === 'text');
          p.tracks.splice(firstText < 0 ? p.tracks.length : firstText, 0, t);
        }
        t ??= track(op.track, 'video');
        const start = op.start === undefined || op.start === 'end' ? endOf(t) : op.start;
        const inn = a.kind === 'image' ? 0 : Math.min(op.in ?? 0, Math.max(0, a.duration - 0.04));
        const max = a.kind === 'image' ? Infinity : a.duration - inn;
        const duration = round(Math.min(op.duration ?? (a.kind === 'image' ? 3 : max), max));
        if (duration < 0.04) throw new EditError(`${a.name} has nothing left after ${inn}s.`);
        const c = MediaClip.parse({ id: rid('cl', rand), type: 'media', assetId: a.id, start: round(start), duration, in: round(inn), ...(op.fit ? { fit: op.fit } : {}), transform: op.transform ?? {}, ...(op.zooms?.length ? { zooms: [...op.zooms].sort((x, y) => x.at - y.at) } : {}),
          ...(op.mask ? { mask: op.mask } : {}),
          ...(op.frame ? { frame: op.frame } : {}),
          ...(op.shadow !== undefined ? { shadow: op.shadow } : {}),
          ...(op.glass ? { glass: true } : {}),
          ...(op.keys ? { keys: sortKeys(op.keys) } : {}),
          ...(op.enter ? { enter: op.enter } : {}),
          ...(op.exit ? { exit: op.exit } : {}),
          ...(op.loop ? { loop: op.loop } : {}),
          ...(op.cutout ? { cutout: true } : {}),
          ...(op.crop ? { crop: op.crop } : {}),
          ...(op.flipX ? { flipX: true } : {}),
          ...(op.color ? { color: op.color } : {}),
          ...(op.volume !== undefined ? { volume: op.volume } : {}),
        });
        t.clips.push(c);
        sortClips(t);
        changes.push(`Added ${a.name} at ${round(start)}s for ${duration}s (${c.id}).`);
        break;
      }
      case 'add_text': {
        // Text goes on the Text track by default (not Graphics or Captions).
        const named = op.trackName && !op.track ? (p.tracks.find((x) => x.kind === 'text' && x.name === op.trackName) ?? addTrack('text', op.trackName)) : null;
        const t = named ?? (op.track ? track(op.track, 'text') : null) ?? (p.tracks.find((x) => x.kind === 'text' && x.name === 'Text') ?? p.tracks.find((x) => x.kind === 'text' && x.name !== GRAPHICS_TRACK && x.name !== CAPTIONS_TRACK) ?? addTrack('text', 'Text'));
        const c = TextClip.parse({
          id: rid('cl', rand),
          type: 'text',
          start: round(op.start),
          duration: round(op.duration),
          text: op.text,
          style: op.style ?? {},
          transform: op.transform ?? {},
          ...(op.animIn ? { animIn: op.animIn } : {}),
          ...(op.animOut ? { animOut: op.animOut } : {}),
          ...(op.animSeconds !== undefined ? { animSeconds: op.animSeconds } : {}),
          ...(op.counter ? { counter: op.counter } : {}),
          ...(op.marks?.length ? { marks: resolveMarks(op.text, op.marks) } : {}),
          ...(op.keys ? { keys: sortKeys(op.keys) } : {}),
          ...(op.loop ? { loop: op.loop } : {}),
        });
        t.clips.push(c);
        sortClips(t);
        changes.push(`Added text “${op.text.slice(0, 40)}” at ${c.start}s (${c.id}).`);
        break;
      }
      case 'add_audio': {
        const a = asset(op.assetId);
        if (a.kind === 'image') throw new EditError(`${a.name} is a picture, not sound.`);
        if (!a.hasAudio) throw new EditError(`${a.name} has no sound.`);
        let t = op.trackName && !op.track ? p.tracks.find((x) => x.kind === 'audio' && x.name === op.trackName) : undefined;
        if (!t && op.trackName && !op.track) {
          t = { id: rid('tr', rand), kind: 'audio', name: op.trackName, hidden: false, muted: false, clips: [] };
          p.tracks.push(t);
        }
        t ??= track(op.track, 'audio');
        const start = op.start === undefined || op.start === 'end' ? endOf(t) : op.start;
        const inn = Math.min(op.in ?? 0, Math.max(0, a.duration - 0.04));
        const duration = round(Math.min(op.duration ?? a.duration - inn, a.duration - inn));
        const c = AudioClip.parse({ id: rid('cl', rand), type: 'audio', assetId: a.id, start: round(start), duration, in: round(inn), ...(op.volume !== undefined ? { volume: op.volume } : {}), ...(op.fadeIn !== undefined ? { fadeIn: op.fadeIn } : {}), ...(op.fadeOut !== undefined ? { fadeOut: op.fadeOut } : {}), ...(op.duck !== undefined ? { duck: op.duck } : {}) });
        t.clips.push(c);
        sortClips(t);
        changes.push(`Added the sound of ${a.name} at ${c.start}s (${c.id}).`);
        break;
      }
      case 'move': {
        const f = get(op.clip);
        const kind = f.track.kind;
        let to = op.track ? track(op.track, kind) : f.track;
        if (op.newTrack) {
          // A new track of the clip's kind, named after how many there are, above everything.
          const n = p.tracks.filter((x) => x.kind === kind).length + 1;
          to = { id: rid('tr', rand), kind, name: `${kind === 'video' ? 'Video' : kind === 'text' ? 'Text' : 'Audio'} ${n}`, hidden: false, muted: false, clips: [] };
          p.tracks.push(to);
        }
        if (f.clip.group) {
          // The rest of its group moves by the same amount (never before 0 s).
          const members = members_(f.clip.group).filter((m) => m.clip !== f.clip);
          const earliest = Math.min(f.clip.start, ...members.map((m) => m.clip.start));
          const by = Math.max(op.start - f.clip.start, -earliest);
          for (const m of members) {
            if (m.track.locked) throw new EditError(`The track ${m.track.name} is locked: unlock it first (set_track locked false).`);
            m.clip.start = round(m.clip.start + by);
            sortClips(m.track);
          }
          f.clip.start = round(f.clip.start + by);
        } else f.clip.start = round(op.start);
        if (to !== f.track) {
          f.track.clips.splice(f.index, 1);
          to.clips.push(f.clip);
        }
        sortClips(to);
        changes.push(`Moved ${f.clip.id} to ${f.clip.start}s${to !== f.track ? ` on ${to.name}` : ''}.`);
        break;
      }
      case 'trim': {
        const f = get(op.clip);
        const c = f.clip;
        if (op.trimStart) {
          const d = op.trimStart;
          if (d >= c.duration - 0.04) throw new EditError(`Trimming ${d}s would remove all of ${c.id}.`);
          if (isAV(c)) {
            const nextIn = c.in + (c.type === 'media' ? sourceSpan(c, d) : d);
            if (nextIn < -1e-6) throw new EditError(`${c.id} cannot start earlier than its source does.`);
            c.in = round(Math.max(0, nextIn));
            if (c.type === 'media' && c.speedCurve) {
              if (d < 0) throw new EditError('Remove the speed curve before making this clip start earlier.');
              c.speedCurve = subCurve(c.speedCurve, d / c.duration, 1);
            }
          }
          c.start = round(c.start + d);
          c.duration = round(c.duration - d);
          if (d > 0) shiftInto(c, d, c.duration);
        }
        if (op.duration !== undefined) {
          const max = sourceLeft(c);
          if (op.duration > max + 1e-6) throw new EditError(`${c.id} is only ${round(max)}s long from where it starts.`);
          // Shorter: the curve ends where the clip now ends. Longer: the curve stretches.
          if (c.type === 'media' && c.speedCurve && op.duration < c.duration) c.speedCurve = subCurve(c.speedCurve, 0, op.duration / c.duration);
          c.duration = round(op.duration);
        }
        sortClips(f.track);
        changes.push(`Trimmed ${c.id}: ${c.start}s for ${c.duration}s.`);
        break;
      }
      case 'detach_audio': {
        const f = get(op.clip);
        const c = f.clip;
        if (c.type !== 'media') throw new EditError(`${c.id} is not a video.`);
        const a = asset(c.assetId);
        if (!a.hasAudio || a.kind !== 'video') throw new EditError(`${a.name} has no sound to detach.`);
        if (c.speed !== 1 || c.speedCurve) throw new EditError('Detach the sound before changing the speed (set the speed back to 1× with no speed curve).');
        if (c.volume === 0) throw new EditError(`The sound of ${c.id} is already off or detached.`);
        let t = p.tracks.find((x) => x.kind === 'audio' && x.name === 'Detached audio');
        if (!t) {
          t = { id: rid('tr', rand), kind: 'audio', name: 'Detached audio', hidden: false, muted: false, clips: [] };
          p.tracks.push(t);
        }
        const s = AudioClip.parse({ id: rid('cl', rand), type: 'audio', assetId: a.id, start: c.start, duration: c.duration, in: c.in, volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut, voice: c.voice, ...(c.voiceFx ? { voiceFx: c.voiceFx } : {}), ...(c.eq ? { eq: c.eq } : {}), ...(c.volumeKeys ? { volumeKeys: c.volumeKeys } : {}) });
        t.clips.push(s);
        sortClips(t);
        c.volume = 0;
        changes.push(`Detached the sound of ${c.id} (${s.id}).`);
        break;
      }
      case 'freeze': {
        const f = get(op.clip);
        const c = f.clip;
        if (c.type !== 'media' || asset(c.assetId).kind !== 'video') throw new EditError(`${c.id} is not a video.`);
        if (op.at < c.start - 1e-6 || op.at > clipEnd(c) + 1e-6) throw new EditError(`${op.at}s is not inside ${c.id}.`);
        if (c.speedCurve) throw new EditError('Remove the speed curve before freezing a frame of this clip.');
        const d = round(op.duration);
        const at = round(op.at);
        const frameAt = round(c.in + (at - c.start) * c.speed);
        // Everything on this track after the frame moves later to make room.
        for (const o of f.track.clips) if (o.id !== c.id && o.start >= at - 1e-6) o.start = round(o.start + d);
        let after: Clip | null = null;
        if (at > c.start + 0.04 && at < clipEnd(c) - 0.04) {
          after = structuredClone(c);
          after.id = rid('cl', rand);
          after.start = round(at + d);
          after.duration = round(clipEnd(c) - at);
          (after as MediaClip).in = frameAt;
          (after as MediaClip).fadeIn = 0;
          shiftInto(after, at - c.start, after.duration);
          c.duration = round(at - c.start);
          c.fadeOut = 0;
        } else if (at <= c.start + 0.04) c.start = round(c.start + d);
        const still = MediaClip.parse({ ...structuredClone(c), id: rid('cl', rand), start: at, duration: d, in: frameAt, speed: 1, volume: 0, fadeIn: 0, fadeOut: 0, freeze: true, zooms: undefined, keys: undefined, enter: undefined, exit: undefined });
        f.track.clips.push(still, ...(after ? [after] : []));
        sortClips(f.track);
        changes.push(`Froze the frame at ${at}s for ${d}s (${still.id}).`);
        break;
      }
      case 'replace_media': {
        const f = get(op.clip);
        const c = f.clip;
        if (!isAV(c)) throw new EditError(`${c.id} is not a video, picture or sound.`);
        const a = asset(op.assetId);
        if (c.type === 'media' && a.kind === 'audio') throw new EditError(`${a.name} is a sound: it cannot take a video's or picture's place.`);
        if (c.type === 'audio' && !a.hasAudio) throw new EditError(`${a.name} has no sound.`);
        c.assetId = a.id;
        c.in = round(Math.max(0, Math.min(op.in ?? 0, Math.max(0, a.duration - 0.04))));
        if (c.type === 'media' && a.kind === 'image') {
          delete c.speedCurve;
          delete c.freeze;
        }
        const need = c.type === 'media' ? sourceSpan(c, c.duration) : c.duration;
        const short = a.kind !== 'image' && a.duration - c.in < need - 0.05;
        changes.push(`Put ${a.name} in ${c.id}'s place${short ? ` (it is shorter: its last frame holds for ${round(need - (a.duration - c.in))}s)` : ''}.`);
        break;
      }
      case 'group': {
        const found = [...new Set(op.clips)].map((cid) => get(cid));
        if (found.length < 2) throw new EditError('A group needs at least two clips.');
        const gid = rid('gr', rand);
        for (const f of found) f.clip.group = gid;
        changes.push(`Grouped ${found.length} clips (${gid}).`);
        break;
      }
      case 'ungroup': {
        const f = get(op.clip);
        if (!f.clip.group) throw new EditError(`${f.clip.id} is not in a group.`);
        const all = members_(f.clip.group);
        for (const m of all) delete m.clip.group;
        changes.push(`Ungrouped ${all.length} clips.`);
        break;
      }
      case 'marker': {
        if (op.remove) {
          if (!p.markers.length) throw new EditError('There are no markers to remove.');
          const near = p.markers.reduce((best, m, i) => (Math.abs(m.t - op.at) < Math.abs(p.markers[best]!.t - op.at) ? i : best), 0);
          const [gone] = p.markers.splice(near, 1);
          changes.push(`Removed the marker “${gone!.label}”.`);
        } else {
          const label = op.label ?? `Marker ${p.markers.length + 1}`;
          p.markers.push({ t: round(op.at), label });
          p.markers.sort((a, b) => a.t - b.t);
          changes.push(`Added the marker “${label}” at ${round(op.at)}s.`);
        }
        break;
      }
      case 'duplicate': {
        const f = get(op.clip);
        const to = op.track ? track(op.track, f.track.kind) : f.track;
        const copy = structuredClone(f.clip);
        copy.id = rid('cl', rand);
        delete copy.group;
        copy.start = round(op.start === undefined || op.start === 'end' ? (op.start === 'end' ? endOf(to) : clipEnd(f.clip)) : op.start);
        to.clips.push(copy);
        sortClips(to);
        changes.push(`Copied ${f.clip.id} to ${copy.start}s (${copy.id}).`);
        break;
      }
      case 'split': {
        const f = get(op.clip);
        const c = f.clip;
        if (op.at <= c.start + 0.04 || op.at >= clipEnd(c) - 0.04) throw new EditError(`${op.at}s is not inside ${c.id}.`);
        const first = round(op.at - c.start);
        const second = structuredClone(c);
        second.id = rid('cl', rand);
        second.start = round(op.at);
        second.duration = round(c.duration - first);
        if (isAV(second)) second.in = round(second.in + (c.type === 'media' ? sourceSpan(c, first) : first));
        if (c.type === 'media' && c.speedCurve && second.type === 'media') {
          second.speedCurve = subCurve(c.speedCurve, first / c.duration, 1);
          c.speedCurve = subCurve(c.speedCurve, 0, first / c.duration);
        }
        if (isAV(second)) second.fadeIn = 0;
        if (isAV(c)) c.fadeOut = 0;
        c.duration = first;
        shiftInto(second, first, second.duration);
        if (second.type === 'media') delete second.transition;
        shiftInto(c, 0, first);
        f.track.clips.splice(f.index + 1, 0, second);
        changes.push(`Split ${c.id} at ${op.at}s (new part ${second.id}).`);
        break;
      }
      case 'delete': {
        const f = get(op.clip);
        if (f.clip.group)
          for (const m of members_(f.clip.group).filter((x) => x.clip !== f.clip)) {
            if (m.track.locked) throw new EditError(`The track ${m.track.name} is locked: unlock it first (set_track locked false).`);
            m.track.clips.splice(m.track.clips.indexOf(m.clip), 1);
          }
        f.track.clips.splice(f.track.clips.indexOf(f.clip), 1);
        if (op.ripple) for (const o2 of f.track.clips) if (o2.start >= clipEnd(f.clip) - 1e-6) o2.start = round(o2.start - f.clip.duration);
        changes.push(`Deleted ${f.clip.id}${op.ripple ? ' and closed the gap' : ''}.`);
        break;
      }
      case 'cut_range': {
        if (op.to <= op.from + 0.01) throw new EditError('The range to cut must end after it starts.');
        cut(op.from, op.to);
        changes.push(`Cut ${round(op.to - op.from)}s out (${round(op.from)}s–${round(op.to)}s).`);
        break;
      }
      case 'cut_ranges': {
        const ranges = mergeRanges(op.ranges).filter((r) => r.to - r.from >= 0.02);
        if (!ranges.length) throw new EditError('There is nothing to cut in those ranges.');
        // From the last to the first, so the earlier times stay where they were.
        for (const r of [...ranges].reverse()) cut(r.from, r.to, op.music === 'keep');
        const total = ranges.reduce((t, r) => t + r.to - r.from, 0);
        changes.push(`Cut ${ranges.length} part${ranges.length === 1 ? '' : 's'} out (${round(total)}s in all).`);
        break;
      }
      case 'set': {
        const f = get(op.clip);
        const c = f.clip;
        const only = (field: string, ok: boolean) => {
          if (!ok) throw new EditError(`${c.id} is ${c.type === 'media' ? 'a video or picture' : c.type}: it has no ${field}.`);
        };
        if (op.text !== undefined) {
          only('text', c.type === 'text' || c.type === 'motion');
          if (c.type === 'motion') c.text = op.text;
          else {
            const tc = c as TextClip;
            tc.text = op.text;
            // A caption keeps its word-by-word highlight: the same words keep their times, new words share the line's time.
            if (tc.words?.length && !op.words) {
              const next = op.text.split(/\s+/).filter(Boolean);
              if (next.length === tc.words.length) tc.words = tc.words.map((w, i) => ({ ...w, text: next[i]! }));
              else if (next.length && next.length <= 400) {
                const from = tc.words[0]!.start;
                const to = Math.max(from + 0.1, tc.words.at(-1)!.end);
                const total = next.reduce((n, w) => n + w.length + 1, 0);
                let at = from;
                tc.words = next.map((w) => {
                  const len = ((to - from) * (w.length + 1)) / total;
                  const word = { text: w, start: round(at), end: round(at + len) };
                  at += len;
                  return word;
                });
              } else delete tc.words;
            }
          }
        }
        if (op.motion) {
          only('motion settings (only motion clips)', c.type === 'motion');
          const m = c as MotionClip;
          const { sub, items, icon, value, unit, beats, background, ...rest } = op.motion;
          const next: Record<string, unknown> = { ...m, ...rest };
          for (const [k, v] of Object.entries({ sub, items, icon, value, unit, beats, background })) {
            if (v === null) delete next[k];
            else if (v !== undefined) next[k] = k === 'beats' ? [...(v as number[])].sort((a, b) => a - b).map(round) : v;
          }
          Object.assign(m, MotionClip.parse(next));
          for (const k of ['sub', 'items', 'icon', 'value', 'unit', 'beats', 'background'] as const) if (!(k in next)) delete m[k];
        }
        if (op.style) {
          only('text style', c.type === 'text');
          (c as TextClip).style = TextStyle.parse({ ...(c as TextClip).style, ...op.style });
        }
        if (op.transform) {
          only('position', c.type !== 'audio');
          (c as MediaClip | TextClip).transform = Transform.parse({ ...(c as MediaClip | TextClip).transform, ...op.transform });
        }
        if (op.volume !== undefined) {
          only('volume', isAV(c));
          (c as MediaClip | AudioClip).volume = op.volume;
        }
        if (op.volumeKeys !== undefined) {
          only('volume keyframes', isAV(c));
          const v = c as MediaClip | AudioClip;
          if (!op.volumeKeys?.length) delete v.volumeKeys;
          else {
            if (op.volumeKeys.some((k) => k.value < 0 || k.value > 4)) throw new EditError('Volume keyframes go from 0 (silent) to 4 (four times as loud).');
            v.volumeKeys = [...op.volumeKeys].filter((k) => k.at <= v.duration + 1e-6).sort((a, b) => a.at - b.at).map((k) => ({ ...k, at: round(k.at) }));
            if (!v.volumeKeys.length) delete v.volumeKeys;
          }
        }
        if (op.speed !== undefined) {
          only('speed', c.type === 'media');
          const m = c as MediaClip;
          const a = asset(m.assetId);
          // The clip keeps the same part of its source: its length changes with the speed.
          const sourceSeconds = sourceSpan(m, m.duration);
          m.speed = op.speed;
          delete m.speedCurve;
          m.duration = round(a.kind === 'image' ? m.duration : Math.max(0.04, sourceSeconds / op.speed));
        }
        if (op.chroma !== undefined) {
          only('green screen (videos and pictures)', c.type === 'media');
          const m = c as MediaClip;
          if (op.chroma === null) delete m.chroma;
          else m.chroma = Chroma.parse({ ...(m.chroma ?? {}), ...op.chroma });
        }
        if (op.cutout !== undefined) {
          only('background removal (videos and pictures)', c.type === 'media');
          const m = c as MediaClip;
          if (op.cutout) m.cutout = true;
          else delete m.cutout;
        }
        for (const k of ['flipX', 'flipY'] as const)
          if (op[k] !== undefined) {
            only('flip (videos and pictures)', c.type === 'media');
            const m = c as MediaClip;
            if (op[k]) m[k] = true;
            else delete m[k];
          }
        if (op.blend !== undefined) {
          only('blend mode (videos and pictures)', c.type === 'media');
          const m = c as MediaClip;
          if (op.blend === 'normal') delete m.blend;
          else m.blend = op.blend;
        }
        if (op.eq !== undefined) {
          only('equalizer', isAV(c));
          const v = c as MediaClip | AudioClip;
          const next = op.eq === null ? null : typeof op.eq === 'string' ? EQ_PRESETS[op.eq] : Eq.parse({ ...(v.eq ?? {}), ...op.eq });
          if (!next || (!next.low && !next.mid && !next.high)) delete v.eq;
          else v.eq = { ...next };
        }
        if (op.marks !== undefined) {
          only('text marks', c.type === 'text');
          const tc = c as TextClip;
          const resolved = op.marks?.length ? resolveMarks(op.text ?? tc.text, op.marks) : [];
          if (resolved.length) tc.marks = resolved;
          else delete tc.marks;
        }
        if (op.voiceFx !== undefined) {
          only('voice changer', isAV(c));
          const v = c as MediaClip | AudioClip;
          if (v.type === 'media' && !asset(v.assetId).hasAudio) throw new EditError('That clip has no sound to change.');
          if (op.voiceFx === null) delete v.voiceFx;
          else v.voiceFx = op.voiceFx;
        }
        if (op.backdrop !== undefined) {
          only('backdrop (videos and pictures)', c.type === 'media');
          const m = c as MediaClip;
          if (op.backdrop === null) delete m.backdrop;
          else m.backdrop = op.backdrop;
        }
        if (op.effects !== undefined) {
          only('effects (videos, pictures and adjustment layers)', c.type === 'media' || c.type === 'adjust');
          const m = c as MediaClip | AdjustClip;
          const next: Record<string, number> = op.effects === null ? {} : { ...(m.effects ?? {}) };
          if (op.effects) for (const [k, v] of Object.entries(op.effects)) if (v) next[k] = v;
          else delete next[k];
          if (Object.keys(next).length) m.effects = Effects.parse(next);
          else delete m.effects;
        }
        if (op.speedCurve !== undefined) {
          only('speed curve', c.type === 'media');
          const m = c as MediaClip;
          if (asset(m.assetId).kind !== 'video') throw new EditError('Speed curves are for videos.');
          const sourceSeconds = sourceSpan(m, m.duration);
          if (op.speedCurve === null) {
            delete m.speedCurve;
            m.speed = 1;
            m.duration = round(Math.max(0.04, sourceSeconds));
          } else {
            const pts = (typeof op.speedCurve === 'string' ? SPEED_PRESETS[op.speedCurve] : [...op.speedCurve]).sort((p1, p2) => p1.x - p2.x);
            if (pts[0]!.x !== 0 || pts.at(-1)!.x !== 1) throw new EditError('A speed curve starts at x 0 and ends at x 1.');
            m.speedCurve = pts.map((p) => ({ ...p }));
            m.speed = 1;
            // The same part of the source, now on the curve.
            m.duration = round(Math.max(0.04, sourceSeconds / curveArea(pts, 0, 1)));
          }
        }
        for (const k of ['fadeIn', 'fadeOut'] as const)
          if (op[k] !== undefined) {
            only('fades', isAV(c) || c.type === 'adjust');
            (c as MediaClip | AudioClip | AdjustClip)[k] = op[k]!;
          }
        for (const k of ['blur', 'strength'] as const)
          if (op[k] !== undefined) {
            only(k === 'blur' ? 'blur (adjustment layers; use keys.blur for a clip)' : 'strength (adjustment layers)', c.type === 'adjust');
            (c as AdjustClip)[k] = op[k]!;
          }
        if (op.fit) {
          only('fit', c.type === 'media');
          (c as MediaClip).fit = op.fit;
        }
        if (op.words) {
          only('words', c.type === 'text');
          (c as TextClip).words = op.words.map((w) => ({ text: w.text, start: round(w.start), end: round(Math.max(w.start, w.end)) }));
        }
        for (const k of ['active', 'emoji'] as const)
          if (op[k] !== undefined) {
            only('animation', c.type === 'text');
            if (op[k] === null) delete (c as TextClip)[k];
            else ((c as TextClip)[k] as unknown) = op[k];
          }
        for (const k of ['animIn', 'animOut', 'animSeconds', 'highlight'] as const)
          if (op[k] !== undefined) {
            only('animation', c.type === 'text');
            ((c as TextClip)[k] as unknown) = op[k];
          }
        if (op.color !== undefined) {
          only('colour', c.type === 'media' || c.type === 'adjust');
          const m = c as MediaClip | AdjustClip;
          if (op.color === null) delete m.color;
          else m.color = ColorGrade.parse({ ...(m.color ?? {}), ...op.color });
        }
        if (op.zooms !== undefined) {
          only('zooms', c.type === 'media');
          const m = c as MediaClip;
          if (!op.zooms?.length) delete m.zooms;
          else m.zooms = [...op.zooms].filter((z) => z.at <= m.duration + 1e-6).sort((a, b) => a.at - b.at).map((z) => ({ ...z, at: round(z.at) }));
        }
        if (op.voice !== undefined) {
          only('sound', isAV(c));
          (c as MediaClip | AudioClip).voice = op.voice;
        }
        if (op.gate !== undefined) {
          only('noise gate', isAV(c));
          const v = c as MediaClip | AudioClip;
          if (op.gate === null) delete v.gate;
          else v.gate = op.gate;
        }
        if (op.duck !== undefined) {
          only('music ducking (only sound clips on an audio track)', c.type === 'audio');
          (c as AudioClip).duck = op.duck;
        }
        if (op.keys) {
          only('keyframes', c.type !== 'audio');
          const v = c as MediaClip | TextClip | ShapeClip;
          const keys: Keys = { ...(v.keys ?? {}) };
          for (const [k, list] of Object.entries(op.keys) as Array<[KeyProp, Key[] | null]>) {
            if (!list?.length) delete keys[k];
            else keys[k] = [...list].sort((a, b) => a.at - b.at).map((x) => ({ ...x, at: round(x.at) }));
          }
          if (Object.keys(keys).length) v.keys = keys;
          else delete v.keys;
        }
        for (const k of ['enter', 'exit'] as const)
          if (op[k] !== undefined) {
            only(k === 'enter' ? 'entrance (use animIn for text)' : 'exit (use animOut for text)', c.type === 'media' || c.type === 'shape' || c.type === 'motion');
            const v = c as MediaClip | ShapeClip | MotionClip;
            if (op[k] === null) delete v[k];
            else v[k] = op[k]!;
          }
        if (op.loop !== undefined) {
          only('loop', c.type !== 'audio');
          const v = c as MediaClip | TextClip | ShapeClip;
          if (op.loop === null) delete v.loop;
          else v.loop = op.loop;
        }
        for (const k of ['mask', 'cut', 'frame'] as const)
          if (op[k] !== undefined) {
            only(k === 'mask' ? 'mask' : k === 'cut' ? 'cut-out mask' : 'device frame', c.type === 'media');
            const m = c as MediaClip;
            if (op[k] === null) delete m[k];
            else (m[k] as unknown) = op[k];
          }
        if (op.shadow !== undefined) {
          only('shadow (for shapes use shapeStyle.shadow, for text style.shadow)', c.type === 'media');
          (c as MediaClip).shadow = op.shadow;
        }
        if (op.glass !== undefined) {
          only('glass', c.type === 'media');
          if (op.glass) (c as MediaClip).glass = true;
          else delete (c as MediaClip).glass;
        }
        if (op.counter !== undefined) {
          only('counter', c.type === 'text');
          const tc = c as TextClip;
          if (op.counter === null) delete tc.counter;
          else tc.counter = op.counter;
        }
        if (op.crop !== undefined) {
          only('crop (videos and pictures)', c.type === 'media');
          const m = c as MediaClip;
          const next = op.crop === null ? null : Crop.parse({ ...(m.crop ?? {}), ...op.crop });
          if (!next || (!next.left && !next.top && !next.right && !next.bottom)) delete m.crop;
          else m.crop = next;
        }
        if (op.transition !== undefined) {
          only('transition (videos and pictures)', c.type === 'media');
          const m = c as MediaClip;
          if (op.transition === null) delete m.transition;
          else m.transition = op.transition;
        }
        if (op.shapeStyle || op.shape) {
          only('shape', c.type === 'shape');
          const sc = c as ShapeClip;
          if (op.shape) sc.shape = op.shape;
          if (op.shapeStyle) sc.style = ShapeStyle.parse({ ...sc.style, ...op.shapeStyle });
        }
        sortClips(f.track);
        if (!quiet.has(op)) changes.push(`Changed ${c.id}.`);
        break;
      }
      case 'add_shape': {
        let t = op.trackName && !op.track ? p.tracks.find((x) => x.kind === 'text' && x.name === op.trackName) : op.track ? track(op.track, 'text') : p.tracks.find((x) => x.kind === 'text' && x.name === GRAPHICS_TRACK);
        if (!t) {
          // Graphics sit above the videos, under text and captions.
          t = { id: rid('tr', rand), kind: 'text', name: op.trackName ?? GRAPHICS_TRACK, hidden: false, muted: false, clips: [] };
          const firstText = p.tracks.findIndex((x) => x.kind === 'text');
          p.tracks.splice(firstText < 0 ? p.tracks.length : firstText, 0, t);
        }
        const c = ShapeClip.parse({
          id: rid('cl', rand),
          type: 'shape',
          start: round(op.start),
          duration: round(op.duration),
          shape: op.shape,
          style: op.style ?? {},
          transform: op.transform ?? {},
          ...(op.keys ? { keys: sortKeys(op.keys) } : {}),
          ...(op.enter ? { enter: op.enter } : {}),
          ...(op.exit ? { exit: op.exit } : {}),
          ...(op.loop ? { loop: op.loop } : {}),
        });
        t.clips.push(c);
        sortClips(t);
        changes.push(`Added a ${op.shape} at ${c.start}s on ${t.name} (${c.id}).`);
        break;
      }
      case 'add_motion': {
        let t = op.trackName && !op.track ? p.tracks.find((x) => x.kind === 'text' && x.name === op.trackName) : op.track ? track(op.track, 'text') : p.tracks.find((x) => x.kind === 'text' && x.name === MOTION_TRACK);
        if (!t) {
          t = { id: rid('tr', rand), kind: 'text', name: op.trackName ?? MOTION_TRACK, hidden: false, muted: false, clips: [] };
          // Above the videos, graphics and adjustments; under titles and captions (they stay on top).
          const under = p.tracks.findIndex((x) => x.kind === 'text' && x.name !== GRAPHICS_TRACK && x.name !== ADJUST_TRACK);
          p.tracks.splice(under < 0 ? p.tracks.length : under, 0, t);
        }
        if (t.locked) throw new EditError(`The track ${t.name} is locked: unlock it first (set_track locked false).`);
        const spot = motionPlace(op.place, op.piece, p);
        const synced = op.say ? syncMotion(timelineWords(p), op) : null;
        if (op.say && !synced) throw new EditError(`Could not find “${op.say.slice(0, 60)}” in the transcript${timelineWords(p).length ? '' : ' (there is no transcript yet: run studio__transcript first)'}. Use the words exactly as they are said, or give start instead.`);
        const start = synced?.start ?? op.start;
        if (start === undefined) throw new EditError('A motion clip needs a start (seconds) or say (the spoken words it goes with).');
        if (op.piece === 'scene3d' && !op.visual) throw new EditError('A 3D scene clip needs visual: the scene to show (the same data as visual__explain).');
        if (op.piece === 'design' && !op.design) throw new EditError('A design clip needs design: { layers: [...] } — the motion graphic you designed (text, shape, particles and gradient layers with keys).');
        const duration = op.duration ?? synced?.duration ?? (op.visual ? Math.min(600, sceneSeconds(op.visual)) : 3);
        const beats = op.beats ?? synced?.beats;
        const c = MotionClip.parse({
          id: rid('cl', rand),
          type: 'motion',
          start: round(start),
          duration: round(duration),
          piece: op.piece,
          text: op.text,
          ...(op.sub ? { sub: op.sub } : {}),
          ...(op.items ? { items: op.items } : {}),
          ...(op.icon ? { icon: op.icon } : {}),
          ...(op.value !== undefined ? { value: op.value } : {}),
          ...(op.unit !== undefined ? { unit: op.unit } : {}),
          ...(op.accent ? { accent: op.accent } : {}),
          ...(op.accent2 ? { accent2: op.accent2 } : {}),
          ...(op.color ? { color: op.color } : {}),
          ...(op.font ? { font: op.font } : {}),
          ...(op.background ? { background: op.background } : {}),
          ...(op.visual ? { visual: op.visual } : {}),
          ...(op.design ? { design: op.design } : {}),
          ...(beats?.length ? { beats: [...beats].filter((b) => b >= 0 && b < duration).sort((a, b) => a - b).map(round) } : {}),
          transform: { ...spot, ...(op.transform ?? {}) },
          ...(op.loop ? { loop: op.loop } : {}),
        });
        t.clips.push(c);
        sortClips(t);
        changes.push(`Added a ${MOTION_PIECE_INFO[op.piece].label.toLowerCase()} motion clip “${op.text.slice(0, 40)}” at ${c.start}–${round(c.start + c.duration)}s on ${t.name} (${c.id})${synced ? `, on the words “${synced.heard}”${c.beats ? ` (beats ${c.beats.join(', ')}s into it)` : ''}` : ''}.`);
        break;
      }
      case 'add_adjust': {
        let t = p.tracks.find((x) => x.kind === 'text' && x.name === ADJUST_TRACK);
        if (!t) {
          t = { id: rid('tr', rand), kind: 'text', name: ADJUST_TRACK, hidden: false, muted: false, clips: [] };
          // Above the videos and graphics, under titles and captions (they stay sharp and true).
          const firstText = p.tracks.findIndex((x) => x.kind === 'text' && x.name !== GRAPHICS_TRACK);
          p.tracks.splice(firstText < 0 ? p.tracks.length : firstText, 0, t);
        }
        if (t.locked) throw new EditError(`The track ${t.name} is locked: unlock it first (set_track locked false).`);
        const fx = Object.fromEntries(Object.entries(op.effects ?? {}).filter(([, v]) => v));
        const c = AdjustClip.parse({
          id: rid('cl', rand),
          type: 'adjust',
          start: round(op.start),
          duration: round(op.duration),
          ...(op.color ? { color: ColorGrade.parse(op.color) } : {}),
          ...(Object.keys(fx).length ? { effects: fx } : {}),
          ...(op.blur !== undefined ? { blur: op.blur } : {}),
          ...(op.strength !== undefined ? { strength: op.strength } : {}),
        });
        t.clips.push(c);
        sortClips(t);
        changes.push(`Added an adjustment layer at ${c.start}s for ${c.duration}s (${c.id}).`);
        break;
      }
      case 'add_captions': {
        let t = p.tracks.find((x) => x.kind === 'text' && x.name === CAPTIONS_TRACK);
        if (!t) {
          t = { id: rid('tr', rand), kind: 'text', name: CAPTIONS_TRACK, hidden: false, muted: false, clips: [] };
          p.tracks.push(t);
        } else if (op.replace) t.clips = [];
        const safe = op.safe && p.height > p.width * 1.15 ? SAFE_ZONE : null;
        const style = { ...CAPTION_STYLE, ...(op.style ?? {}), ...(safe ? { maxWidth: Math.min(safe.maxWidth, op.style?.maxWidth ?? CAPTION_STYLE.maxWidth ?? 0.86) } : {}) };
        const at = { y: 0.74, ...(op.transform ?? {}) };
        const transform = safe ? { ...at, x: Math.min(at.x ?? 0.5, safe.x), y: Math.max(safe.top, Math.min(safe.bottom, at.y ?? 0.74)) } : at;
        for (const l of op.lines) {
          const start = round(l.start);
          const duration = round(Math.max(0.1, l.end - l.start));
          const icon = op.emoji ? emojiFor(l.words?.length ? l.words : [{ text: l.text, start: l.start, end: l.end }]) : null;
          t.clips.push(
            TextClip.parse({
              id: rid('cl', rand),
              type: 'text',
              start,
              duration,
              text: l.text,
              style,
              transform,
              animIn: op.animIn ?? 'pop',
              animOut: op.animOut ?? 'none',
              animSeconds: op.animSeconds ?? 0.12,
              ...(l.words?.length ? { words: l.words.map((w) => ({ text: w.text, start: round(Math.max(0, w.start - start)), end: round(Math.max(0, Math.max(w.start, w.end) - start)) })) } : {}),
              ...(l.marks?.length ? { marks: resolveMarks(l.text, l.marks) } : {}),
              highlight: op.highlight === undefined ? '#FFD400' : op.highlight,
              ...(op.active ? { active: op.active } : {}),
              ...(icon ? { emoji: { at: round(Math.max(0, icon.at - start)), char: icon.char } } : {}),
            }),
          );
        }
        sortClips(t);
        changes.push(`Added ${op.lines.length} caption line${op.lines.length === 1 ? '' : 's'} on the ${CAPTIONS_TRACK} track (${t.id}).`);
        break;
      }
      case 'add_track': {
        const t: Track = { id: rid('tr', rand), kind: op.kind, name: op.name ?? (op.kind === 'video' ? 'Video' : op.kind === 'text' ? 'Text' : 'Audio'), hidden: false, muted: false, clips: [] };
        // A new video or text track goes on top of the others of its kind.
        p.tracks.push(t);
        changes.push(`Added the ${op.kind} track ${t.name} (${t.id}).`);
        break;
      }
      case 'set_track': {
        const t = p.tracks.find((x) => (op.track ? x.id === op.track : x.name === op.trackName));
        if (!t) throw new EditError(`There is no track ${op.track ?? op.trackName ?? '(none named)'}.`);
        if (op.position) {
          const at = p.tracks.indexOf(t);
          p.tracks.splice(at, 1);
          // Tracks are kept bottom (first) to top (last): "up" is one layer higher.
          if (op.position === 'bottom') p.tracks.unshift(t);
          else if (op.position === 'top') p.tracks.push(t);
          else p.tracks.splice(Math.max(0, Math.min(p.tracks.length, at + (op.position === 'up' ? 1 : -1))), 0, t);
        }
        if (op.hidden !== undefined) t.hidden = op.hidden;
        if (op.muted !== undefined) t.muted = op.muted;
        if (op.locked !== undefined) {
          if (op.locked) t.locked = true;
          else delete t.locked;
        }
        if (op.name) t.name = op.name;
        changes.push(`Changed the track ${t.name}.`);
        break;
      }
      case 'delete_track': {
        const i = p.tracks.findIndex((x) => x.id === op.track);
        if (i < 0) throw new EditError(`There is no track ${op.track}.`);
        changes.push(`Deleted the track ${p.tracks[i]!.name} and its ${p.tracks[i]!.clips.length} clip(s).`);
        p.tracks.splice(i, 1);
        break;
      }
      case 'replace_words': {
        let count = 0;
        for (const t of p.tracks)
          for (const c of t.clips) {
            if (c.type === 'motion') {
              // Motion graphics show the same words: their text and list items too.
              const r = c.text ? replaceWords(c.text, op.find, op.replace) : null;
              if (r) {
                c.text = r.text;
                count += r.at.length;
              }
              if (c.items?.length)
                c.items = c.items.map((it) => {
                  const ri = replaceWords(it, op.find, op.replace);
                  if (!ri) return it;
                  count += ri.at.length;
                  return ri.text;
                });
              continue;
            }
            if (c.type !== 'text') continue;
            const r = replaceWords(c.text, op.find, op.replace);
            if (!r) continue;
            const find = op.find.split(/\s+/).filter(Boolean);
            const span = find.length;
            const into = op.replace.split(/\s+/).filter(Boolean);
            count += r.at.length;
            c.text = r.text;
            if (c.words?.length) {
              // Timed words: the matched ones become the new ones, sharing their time.
              const words: NonNullable<TextClip['words']> = [];
              for (let i = 0; i < c.words.length; ) {
                const hit = find.every((w, k) => plainWord(c.words![i + k]?.text ?? '') === plainWord(w));
                if (!hit) {
                  words.push(c.words[i++]!);
                  continue;
                }
                const from = c.words[i]!.start;
                const to = c.words[i + span - 1]!.end;
                const each = (to - from) / into.length;
                into.forEach((w, k) => words.push({ text: w.slice(0, 80), start: round(from + k * each), end: round(from + (k + 1) * each) }));
                i += span;
              }
              c.words = words;
            }
            // Styled words keep their place only when the word count stays the same.
            if (c.marks && span !== into.length) delete c.marks;
          }
        if (!count) throw new EditError(`“${op.find}” is not in any text or caption.`);
        changes.push(`Replaced “${op.find}” with “${op.replace}” ${count} time${count === 1 ? '' : 's'}.`);
        break;
      }
      case 'set_project': {
        if (op.name) p.name = op.name;
        if (op.width) p.width = op.width;
        if (op.height) p.height = op.height;
        if (op.fps) p.fps = op.fps;
        if (op.background) p.background = op.background;
        if (op.loudness) p.loudness = op.loudness;
        changes.push('Changed the project settings.');
        break;
      }
    }
  }
  followTalking(p);
  p.updatedAt = (o.now ?? new Date()).toISOString();
  // Whatever happened, the result must still be a valid project.
  const checked = Project.safeParse(p);
  if (!checked.success) throw new EditError(`That edit would make the project invalid: ${checked.error.issues[0]?.message ?? 'unknown problem'}.`);
  return { project: checked.data, changes };

  /**
   * Removes from..to from every track and closes the gap. keepMusic: music and other background
   * sound (not voice) plays on unbroken instead of jumping at every cut, and the speech cuts get a
   * tiny fade so they do not click.
   */
  function cut(from: number, to: number, keepMusic = false): void {
    const len = to - from;
    p.markers = p.markers.filter((m) => m.t < from || m.t >= to).map((m) => (m.t >= to ? { ...m, t: round(m.t - len) } : m));
    const op = { from, to };
    const edge = keepMusic ? 0.012 : 0;
    // Music or ambience from a sound file (never a video's own sound, which must stay with its picture).
    const isBackground = (c: Clip, track: string): boolean =>
      c.type === 'audio' && !c.voice && p.assets.find((x) => x.id === c.assetId)?.kind === 'audio' && (c.duck !== null || /music|song|beat|background|ambien|bed/i.test(track));
    for (const t of p.tracks) {
      const out: Clip[] = [];
      for (const c of t.clips) {
        const end = clipEnd(c);
        if (end <= op.from) out.push(c);
        else if (keepMusic && end > op.to && isBackground(c, t.name)) {
          // Background sound: the same music, just ending sooner (or starting where the cut closed).
          if (c.start >= op.from) c.start = round(Math.max(op.from, c.start - len));
          else c.duration = round(Math.max(0.04, c.duration - len));
          out.push(c);
        }
        else if (c.start >= op.to) {
          c.start = round(c.start - len);
          out.push(c);
        } else {
          // Overlaps the range: keep what is before it and what is after it.
          const before = op.from - c.start;
          const after = end - op.to;
          if (before >= 0.04) {
            const a = structuredClone(c);
            if (c.type === 'media' && c.speedCurve && a.type === 'media') a.speedCurve = subCurve(c.speedCurve, 0, before / c.duration);
            a.duration = round(before);
            if (isAV(a)) a.fadeOut = edge;
            shiftInto(a, 0, a.duration);
            out.push(a);
          }
          if (after >= 0.04) {
            const b = structuredClone(c);
            b.id = before >= 0.04 ? rid('cl', rand) : c.id;
            const skipped = op.to - c.start;
            b.start = round(op.from);
            b.duration = round(after);
            if (isAV(b)) {
              b.in = round(b.in + (c.type === 'media' ? sourceSpan(c, skipped) : skipped));
              b.fadeIn = edge;
              if (c.type === 'media' && c.speedCurve && b.type === 'media') b.speedCurve = subCurve(c.speedCurve, skipped / c.duration, 1);
            }
            shiftInto(b, skipped, b.duration);
            if (b.type === 'media' && before >= 0.04) delete b.transition;
            out.push(b);
          }
        }
      }
      t.clips = out;
      sortClips(t);
    }
  }
}

/**
 * A cut-out of the speaker (text behind them, sweeps) is a copy of the talking video laid on top.
 * It must sit exactly on it, so whenever the talking clip under it is flipped, zoomed, moved,
 * masked or coloured later, the copy takes the same look (else the speaker shows twice).
 */
export function followTalking(p: Project): void {
  const talking = p.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips).filter((c): c is MediaClip => c.type === 'media' && !c.cutout && c.volume > 0);
  for (const t of p.tracks) {
    if (t.kind !== 'video') continue;
    for (const c of t.clips) {
      if (c.type !== 'media' || !c.cutout) continue;
      const mid = c.start + Math.min(0.05, c.duration / 2);
      const base = talking.find((x) => x.assetId === c.assetId && mid >= x.start && mid < x.start + x.duration && Math.abs(x.in + (c.start - x.start) * x.speed - c.in) < 0.08);
      if (!base) continue;
      const look = structuredClone(base) as Clip;
      shiftInto(look, Math.max(0, c.start - base.start), c.duration);
      const m = look as MediaClip;
      c.transform = { ...m.transform };
      c.fit = m.fit;
      for (const k of ['flipX', 'flipY', 'mask', 'cut', 'color', 'zooms', 'keys'] as const) {
        const v = m[k];
        const empty = v === undefined || v === false || (Array.isArray(v) && !v.length) || (k === 'keys' && !Object.keys(v as object).length);
        if (empty) delete c[k];
        else (c as Record<string, unknown>)[k] = structuredClone(v);
      }
    }
  }
}

/** Motion and look of a layer, briefly (for describeProject). */
function motionNote(c: MediaClip | TextClip | ShapeClip | MotionClip): string {
  const parts: string[] = [];
  if (c.type !== 'text' && c.enter) parts.push(`in ${c.enter.kind}`);
  if (c.type !== 'text' && c.exit) parts.push(`out ${c.exit.kind}`);
  if (c.loop) parts.push(`loop ${c.loop.kind}`);
  const keyed = c.keys ? KEY_PROPS.filter((k) => c.keys?.[k]?.length) : [];
  if (keyed.length) parts.push(`keyframes ${keyed.join('/')}`);
  if (c.type === 'media' && c.mask) parts.push(`${c.mask.shape} mask`);
  if (c.type === 'media' && c.frame) parts.push(`in a ${c.frame}`);
  if (c.type === 'media' && c.transition) parts.push(`${c.transition.kind} transition in`);
  if (c.type === 'media' && c.crop) parts.push('cropped');
  if (c.type === 'media' && c.freeze) parts.push('freeze frame');
  return parts.length ? ` [${parts.join(', ')}]` : '';
}

/** A short text view of the timeline, for Keo to read. */
export function describeProject(p: Project): string {
  const lines = [`${p.name}: ${p.width}x${p.height}, ${p.fps} fps, ${projectDuration(p)}s.`, `Media: ${p.assets.map((a) => `${a.id} ${a.name} (${a.kind}${a.kind !== 'image' ? `, ${round(a.duration)}s` : ''}${a.hasAudio ? ', sound' : ''}${a.about ? `; shows: ${JSON.stringify(a.about)}` : ''})`).join('; ') || 'none'}.`];
  if (p.markers.length) lines.push(`Markers: ${p.markers.map((m, i) => `${i + 1} “${m.label}” at ${round(m.t)}s`).join('; ')}.`);
  p.tracks.forEach((t, i) => {
    lines.push(`Track ${i + 1} ${t.id} ${t.kind} “${t.name}”${t.hidden ? ' (hidden)' : ''}${t.muted ? ' (muted)' : ''}${t.locked ? ' (locked)' : ''}:`);
    for (const c of t.clips) {
      const before = lines.length;
      const span = `${round(c.start)}–${round(clipEnd(c))}s`;
      if (c.type === 'text') lines.push(`  ${c.id} ${span} text “${c.text.slice(0, 60)}”${c.words ? ` (${c.words.length} timed words)` : ''}${c.counter ? ` counter ${c.counter.from}→${c.counter.to}` : ''}${motionNote(c)}`);
      else if (c.type === 'motion') lines.push(`  ${c.id} ${span} motion ${c.piece} “${c.text.slice(0, 60)}”${c.sub ? ` / “${c.sub.slice(0, 40)}”` : ''}${c.items ? ` items ${c.items.map((x) => JSON.stringify(x)).join(', ')}` : ''}${c.icon ? ` icon ${c.icon}` : ''}${c.value !== undefined ? ` value ${c.value}${c.unit ?? ''}` : ''}${c.beats ? ` beats ${c.beats.join(',')}` : ''} at ${round(c.transform.x)},${round(c.transform.y)}${c.transform.scale !== 1 ? ` scale ${round(c.transform.scale)}` : ''}${motionNote(c)}`);
      else if (c.type === 'shape') lines.push(`  ${c.id} ${span} ${c.shape} ${round(c.style.width)}x${round(c.style.height)} at ${round(c.transform.x)},${round(c.transform.y)}${c.style.fill ? ` ${c.style.fill}` : ''}${motionNote(c)}`);
      else if (c.type === 'adjust') {
        const g = c.color ? Object.entries(c.color).filter(([, v]) => v).map(([k, v]) => `${k} ${typeof v === 'number' ? round(v) : JSON.stringify(v)}`) : [];
        const fx = c.effects ? Object.entries(c.effects).map(([k, v]) => `${k} ${round(v ?? 0)}`) : [];
        lines.push(`  ${c.id} ${span} adjustment layer${g.length ? ` colour ${g.join(', ')}` : ''}${fx.length ? ` effects ${fx.join(', ')}` : ''}${c.blur ? ` blur ${c.blur}` : ''}${c.strength !== 1 ? ` strength ${c.strength}` : ''}`);
      } else {
        const a = p.assets.find((x) => x.id === c.assetId);
        lines.push(`  ${c.id} ${span} ${c.type === 'media' ? 'clip' : 'sound'} ${a?.name ?? c.assetId} from ${round(c.in)}s${c.type === 'media' && c.speed !== 1 ? ` at ${c.speed}x` : ''}${c.volume !== 1 ? ` volume ${c.volume}` : ''}${c.volumeKeys?.length ? ` volume keys ${c.volumeKeys.map((k) => `${round(k.at)}s:${round(k.value)}`).join(' ')}` : ''}${c.voiceFx ? ` voice ${c.voiceFx}` : ''}${c.eq ? ` eq ${c.eq.low}/${c.eq.mid}/${c.eq.high} dB` : ''}${c.type === 'media' && c.blend ? ` blend ${c.blend}` : ''}${c.type === 'media' && (c.flipX || c.flipY) ? ' flipped' : ''}${c.type === 'media' && c.cutout ? ' background removed' : ''}${c.type === 'media' ? motionNote(c) : ''}`);
      }
      if (c.group && lines.length > before) lines[lines.length - 1] += ` [group ${c.group}]`;
    }
  });
  return lines.join('\n');
}

/**
 * The transition under way on a track at t: the clip going out, the clip coming in, and how far
 * along it is (0..1). Both clips show for the transition's length, centred on the cut.
 */
export function trackTransition(tr: Track, t: number): { out: MediaClip; in: MediaClip; p: number; kind: Transition['kind'] } | null {
  for (const c of tr.clips) {
    if (c.type !== 'media' || !c.transition) continue;
    const prev = tr.clips.find((o) => o.type === 'media' && o.id !== c.id && Math.abs(o.start + o.duration - c.start) < 0.05) as MediaClip | undefined;
    if (!prev) continue;
    const d = Math.min(c.transition.seconds, prev.duration, c.duration);
    const from = c.start - d / 2;
    if (t >= from && t < from + d) return { out: prev, in: c, p: (t - from) / d, kind: c.transition.kind };
  }
  return null;
}

const plainWord = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '');

/**
 * A text with every whole-word match of `find` (a word or phrase, any case, punctuation around it
 * kept) replaced; null when nothing matched. Also says, per match, where it was among the words.
 */
export function replaceWords(text: string, find: string, replace: string): { text: string; at: number[] } | null {
  const want = find.split(/\s+/).map(plainWord).filter(Boolean);
  if (!want.length) return null;
  const tokens = text.split(/(\s+)/);
  // The words, and where each one is among the tokens (the spaces and line breaks between them are kept).
  const where = tokens.map((t, i) => (i % 2 === 0 && t.length ? i : -1)).filter((i) => i >= 0);
  const words = where.map((i) => tokens[i]!);
  const out: string[] = [];
  const at: number[] = [];
  for (let i = 0; i < words.length; ) {
    const sep = i === 0 ? '' : (tokens[where[i]! - 1] ?? ' ');
    if (want.every((w, k) => plainWord(words[i + k] ?? '') === w)) {
      // Keep what was around the phrase ("KUI," → "Keo,").
      const lead = /^[^\p{L}\p{N}]*/u.exec(words[i]!)![0];
      const trail = /[^\p{L}\p{N}]*$/u.exec(words[i + want.length - 1]!)![0];
      at.push(i);
      out.push(`${sep}${lead}${replace}${trail}`);
      i += want.length;
    } else out.push(`${sep}${words[i++]!}`);
  }
  return at.length ? { text: out.join(''), at } : null;
}
