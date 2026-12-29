import { z } from 'zod';
import { CAPTIONS_TRACK, clipEnd, projectDuration, timelineSpeech, timelineWords, type MediaClip, type MotionClip, type Project, type Span, type TextClip, type Track, type Transition } from './studio';
import type { MusicGenre, Sound } from './studioSounds';

/**
 * "Add sound for me": which of Keo's sound effects goes where in a video, from what happens in it
 * (transitions, cuts, titles, graphics, captions, zooms, hits and words said), and which of the
 * user's songs suits it. Worked out on this PC with rules; nothing is sent anywhere.
 */

/** Keo's own tracks: made again each time, so the user's sounds are never touched. */
export const KEO_FX_TRACKS = ['Effects by Keo', 'Effects by Keo 2'] as const;
export const KEO_MUSIC_TRACK = 'Music by Keo';
export const isKeoSoundTrack = (t: Track): boolean => t.kind === 'audio' && ((KEO_FX_TRACKS as readonly string[]).includes(t.name) || t.name === KEO_MUSIC_TRACK);

export const SOUND_STYLES = ['clean', 'hype', 'cinematic', 'playful'] as const;
export type SoundStyle = (typeof SOUND_STYLES)[number];

/** Music Keo composes itself for a video, by style. */
export const MADE_MUSIC = ['afrobeats', 'amapiano', 'trap', 'tech', 'uplift', 'lofi', 'cinematic', 'playful', 'calm'] as const;
export type MadeMusic = (typeof MADE_MUSIC)[number];
export const MADE_LABEL: Record<MadeMusic, string> = { afrobeats: 'Afrobeats', amapiano: 'Amapiano', trap: 'Trap', tech: 'Modern tech', uplift: 'Uplifting', lofi: 'Lo-fi', cinematic: 'Cinematic', playful: 'Playful', calm: 'Calm' };

export const SoundPlanOptions = z
  .object({
    style: z.enum(['auto', ...SOUND_STYLES]).default('auto'),
    amount: z.enum(['subtle', 'normal', 'lots']).default('normal'),
    /** Whooshes on transitions, cuts and zooms. */
    cuts: z.boolean().default(true),
    /** Titles, stickers and graphics as they come in. */
    titles: z.boolean().default(true),
    /** Pops on captions, and sounds for some words said (money, photo, message…). */
    captions: z.boolean().default(true),
    /** Weight under the loud moments of the video, and a rise into the biggest one. */
    hits: z.boolean().default(true),
    /** auto: a song of the user's that clearly suits the video, else music Keo composes for it; none; made_<style>: composed in that style; or that song. */
    music: z.union([z.enum(['auto', 'none', ...MADE_MUSIC.map((k) => `made_${k}` as const)]), z.string().regex(/^sn_[A-Za-z0-9]{3,24}$/)]).default('auto'),
    musicLevel: z.enum(['quiet', 'normal', 'loud']).default('normal'),
    /** Another number gives another tune in the same style. */
    tune: z.number().int().min(1).max(9999).default(1),
  })
  .strict();
export type SoundPlanOptions = z.infer<typeof SoundPlanOptions>;

export interface SoundCue {
  /** An effect of Keo's (without sfx_). */
  effect: string;
  /** What it is for, at this moment of the timeline. */
  moment: number;
  why: string;
  /** Where the sound itself starts, how far into it, and for how long. */
  start: number;
  in: number;
  duration: number;
  /** It stops before its own end (so it needs a short fade). */
  cut: boolean;
  volume: number;
  /** Which of Keo's two tracks it is on. */
  lane: 0 | 1;
}

/** An effect's length, and when it is loudest. */
export type EffectFacts = (id: string) => { seconds: number; peak: number } | null;

/** When a sound is loudest, from its outline (one letter a step). */
export function peakOf(shape: string, seconds: number): number {
  let top = 0;
  for (let i = 1; i < shape.length; i++) if (parseInt(shape[i]!, 36) > parseInt(shape[top]!, 36)) top = i;
  // A sound that starts at its loudest is a hit: it goes right on its moment.
  return top < 3 ? 0 : (top / shape.length) * seconds;
}

type Role = 'soft' | 'move' | 'fast' | 'slide' | 'big' | 'pop' | 'title' | 'hit' | 'zoom' | 'glitch';
/** The sounds for each job, by style; used in turn so the same one is not heard over and over. */
const KIT: Record<Role, Record<SoundStyle, string[]>> = {
  soft: { clean: ['whooshSoft', 'whooshAiry'], hype: ['whooshSoft', 'whooshAiry'], cinematic: ['whooshAiry', 'whooshDeep'], playful: ['whooshSoft', 'swipeCloth'] },
  move: { clean: ['whooshSoft', 'whoosh'], hype: ['whoosh', 'whooshHeavy', 'whooshFast'], cinematic: ['whooshDeep', 'whooshHeavy'], playful: ['whoosh', 'swipeUp', 'whooshFast'] },
  fast: { clean: ['whooshFast'], hype: ['swipeWhip', 'whooshFast', 'whooshTight'], cinematic: ['whooshHeavy', 'whooshFast'], playful: ['swipeWhip', 'whooshFast'] },
  slide: { clean: ['swipeSoft', 'swipeScreen'], hype: ['swipe', 'swipeSoft', 'whooshTight'], cinematic: ['swipeCloth', 'swipeSoft'], playful: ['swipeUp', 'swipeCard', 'swipeDown'] },
  big: { clean: ['impactThud'], hype: ['impactSlam', 'impact808'], cinematic: ['impactCinematic', 'impactDeep'], playful: ['funnyBoing', 'impactDrum'] },
  pop: { clean: ['popSoft'], hype: ['pop', 'popHigh', 'popSoft'], cinematic: ['popSoft', 'popDeep'], playful: ['popBubble', 'popMouth', 'popCork'] },
  title: { clean: ['whooshAiry', 'swipeSoft'], hype: ['whooshTight', 'swipe'], cinematic: ['whooshAiry', 'whooshDeep'], playful: ['swipeUp', 'popInflate'] },
  hit: { clean: ['impactSub'], hype: ['impactSub', 'impact808', 'impactStomp'], cinematic: ['impactDeep', 'impactSub'], playful: ['impactDrum', 'impactStomp'] },
  zoom: { clean: ['swipeSoft'], hype: ['whooshTight', 'swipeScreen'], cinematic: ['swipeCloth'], playful: ['swipeUp', 'swipeScreen'] },
  glitch: { clean: ['glitchShort'], hype: ['glitchShort', 'glitchDigital', 'glitchZap'], cinematic: ['glitchShort'], playful: ['glitchShort', 'glitchRobot'] },
};

/** How each transition sounds: a job from the kit, or one sound of its own. */
const TRANSITION_SOUND: Record<Transition['kind'], { role?: Role; effect?: string; name: string; level: number }> = {
  crossfade: { role: 'soft', name: 'crossfade', level: 0.26 },
  dip: { effect: 'whooshDeep', name: 'dip to black', level: 0.34 },
  blur: { role: 'soft', name: 'blur', level: 0.34 },
  slide: { role: 'move', name: 'slide', level: 0.42 },
  push: { role: 'move', name: 'push', level: 0.42 },
  'slide-up': { role: 'move', name: 'slide', level: 0.42 },
  'slide-down': { role: 'move', name: 'slide', level: 0.42 },
  'push-up': { role: 'move', name: 'push', level: 0.42 },
  zoom: { role: 'move', name: 'zoom', level: 0.45 },
  'zoom-out': { effect: 'whooshReverse', name: 'zoom out', level: 0.42 },
  shrink: { effect: 'whooshReverse', name: 'shrink', level: 0.38 },
  whip: { role: 'fast', name: 'whip', level: 0.45 },
  stretch: { role: 'fast', name: 'stretch', level: 0.42 },
  spin: { effect: 'whooshSpin', name: 'spin', level: 0.45 },
  flip: { effect: 'swipeCard', name: 'flip', level: 0.5 },
  wipe: { role: 'slide', name: 'wipe', level: 0.42 },
  'wipe-down': { role: 'slide', name: 'wipe', level: 0.42 },
  'wipe-left': { role: 'slide', name: 'wipe', level: 0.42 },
  'wipe-up': { role: 'slide', name: 'wipe', level: 0.42 },
  iris: { role: 'slide', name: 'iris', level: 0.4 },
  flash: { role: 'fast', name: 'flash', level: 0.42 },
  glitch: { role: 'glitch', name: 'glitch', level: 0.4 },
};

/** Words worth a sound. Only the clear ones, so what is heard always fits what is said. */
const SAID: Array<{ re: RegExp; effect: string; what: string; seconds?: number; level?: number }> = [
  // money and winning
  { re: /^(money|cash|dollars?|naira|pounds?|euros?|profits?|paid|salary|income|revenue|millions?|billions?)$/i, effect: 'lifeCash', what: 'money' },
  { re: /^(coins?|crypto|bitcoin|savings?)$/i, effect: 'lifeCoins', what: 'coins' },
  { re: /^(success|successful|winners?|winning|congratulations|congrats|achieved?)$/i, effect: 'dingSuccess', what: 'a win' },
  { re: /^(correct|exactly|perfect|approved)$/i, effect: 'dingCorrect', what: 'being right' },
  { re: /^(grow|growth|growing|upgrade[sd]?|boost(ed|s)?|improved?|level)$/i, effect: 'gamePowerUp', what: 'growing' },
  // going wrong
  { re: /^(wrong|mistakes?|incorrect)$/i, effect: 'dingWrong', what: 'a mistake' },
  { re: /^(errors?|bugs?|broken|crash(ed|es)?|hacked|virus)$/i, effect: 'glitchDigital', what: 'something breaking' },
  { re: /^(fail(ed|s|ure)?|lost|losing|quit|bankrupt)$/i, effect: 'riserPowerDown', what: 'failing', seconds: 1.2 },
  { re: /^(shock(ed|ing)?|unbelievable|insane|scary|terrifying|terrified|horror)$/i, effect: 'tensionStinger', what: 'a shock', seconds: 1.4 },
  { re: /^(explode[sd]?|explosions?|exploding|boom|bombs?)$/i, effect: 'impactExplosion', what: 'an explosion', seconds: 1.6 },
  // computers and work
  { re: /^(click(s|ed|ing)?|tap(ped)?|button|subscribe)$/i, effect: 'clickMouse', what: 'a click', level: 0.5 },
  { re: /^(typ(e|es|ed|ing)|cod(e|es|ed|ing)|program(s|ming)?|keyboard|writ(e|es|ing|ten)|script)$/i, effect: 'typingFast', what: 'typing', seconds: 0.9 },
  { re: /^(search(es|ed|ing)?|research(es|ed|ing)?|scan(s|ned|ning)?|analy[sz](e|es|ed|ing))$/i, effect: 'glitchScan', what: 'searching', seconds: 0.9, level: 0.26 },
  { re: /^(files?|documents?|pages?|papers?|books?|reports?|contracts?|letters?|pdf)$/i, effect: 'swipePage', what: 'a page' },
  { re: /^(folders?|apps?|tools?|features?)$/i, effect: 'popDouble', what: 'something opening' },
  { re: /^(websites?|applications?|screens?|swipe|scroll(ing)?|online)$/i, effect: 'swipeScreen', what: 'a screen' },
  { re: /^(computers?|laptops?|pc|activated?|enabled?)$/i, effect: 'clickOn', what: 'switching on', level: 0.42 },
  { re: /^(build(s|ing)?|built|construct(ed|ion)?)$/i, effect: 'popRow', what: 'something being built', seconds: 0.9, level: 0.3 },
  { re: /^(robots?|cyborg)$/i, effect: 'glitchRobot', what: 'a robot', level: 0.28 },
  { re: /^(creat(e|es|ed|ing)|launch(ed|es|ing)?|introducing|reveal(ed|s|ing)?|unveil(ed)?)$/i, effect: 'magicReveal', what: 'something new', seconds: 1.1, level: 0.28 },
  { re: /^(ideas?|imagine|discover(ed|y)?)$/i, effect: 'dingIdea', what: 'an idea' },
  { re: /^(messages?|emails?|notifications?|dms?|texted|whatsapp)$/i, effect: 'dingMessage', what: 'a message' },
  { re: /^(phones?|calling|called)$/i, effect: 'lifeVibrate', what: 'a phone', seconds: 0.8 },
  { re: /^(photos?|camera|selfies?|snapshot|pictures?)$/i, effect: 'cameraShutter', what: 'a photo' },
  { re: /^(record(s|ed|ing)?)$/i, effect: 'cameraRecord', what: 'recording' },
  { re: /^(films?|movies?|cinema)$/i, effect: 'cameraClapper', what: 'a film' },
  // speed and time
  { re: /^(fast(er)?|quick(ly|er)?|instant(ly)?|speed|push(es|ed)?|boosting)$/i, effect: 'whooshFast', what: 'speed', level: 0.3 },
  { re: /^(deadlines?|countdown|hurry)$/i, effect: 'tensionClockFast', what: 'time running out', seconds: 1.5 },
  { re: /^(clock|minutes?|hours?|waiting)$/i, effect: 'tensionClock', what: 'time passing', seconds: 1.2 },
  { re: /^(alarm|wake|woke)$/i, effect: 'lifeAlarm', what: 'waking up', seconds: 0.8, level: 0.24 },
  // life
  { re: /^(magic|magical|beautiful|amazing)$/i, effect: 'magicTwinkle', what: 'magic' },
  { re: /^(heaven|angels?|miracles?|amen|hallelujah)$/i, effect: 'magicChoir', what: 'heaven', seconds: 1.8, level: 0.26 },
  { re: /^(heartbeat|nervous|heart)$/i, effect: 'tensionHeart', what: 'a heartbeat', seconds: 1.6 },
  { re: /^(knock|knocked|knocking|doors?)$/i, effect: 'lifeKnock', what: 'a knock' },
  { re: /^(applause|clapped|clapping)$/i, effect: 'applauseSmall', what: 'applause', seconds: 2 },
  { re: /^(police|ambulance)$/i, effect: 'lifeSiren', what: 'a siren', seconds: 1.4, level: 0.22 },
  { re: /^(cars?|engine|drove|driving)$/i, effect: 'lifeEngine', what: 'an engine', seconds: 1.3, level: 0.26 },
  { re: /^(thunder|storm|lightning)$/i, effect: 'natureThunder', what: 'a storm', seconds: 2 },
  { re: /^(coffee|tea|drinks?|juice)$/i, effect: 'lifePour', what: 'a drink', seconds: 1.2 },
  { re: /^(school|class|students?)$/i, effect: 'lifeSchool', what: 'school', seconds: 1, level: 0.24 },
  { re: /^(punch(ed)?|knockout|fight(ing)?|fought)$/i, effect: 'actionPunch', what: 'a fight' },
  { re: /^(gam(e|es|ing|er))$/i, effect: 'gameCoin', what: 'a game' },
];

const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const isEmoji = (s: string): boolean => /^[\p{Extended_Pictographic}\p{Emoji_Component}\s]+$/u.test(s) && /\p{Extended_Pictographic}/u.test(s);
const speaking = (speech: Span[], t: number): boolean => speech.some((s) => t >= s.start - 0.05 && t <= s.end + 0.05);

/** How the video feels, when the user does not say. */
export function guessStyle(p: Project): SoundStyle {
  const total = Math.max(1, projectDuration(p));
  const clips = p.tracks.filter((t) => !t.hidden).flatMap((t) => t.clips);
  const emoji = clips.filter((c) => c.type === 'text' && (isEmoji(c.text) || c.emoji)).length;
  if (emoji >= 3 && emoji / total > 0.08) return 'playful';
  const media = clips.filter((c) => c.type === 'media');
  const talk = timelineSpeech(p).reduce((n, s) => n + s.end - s.start, 0) / total;
  if (p.height > p.width * 1.1 || media.length / total > 0.4) return 'hype';
  if (clips.some((c) => (c.type === 'adjust' || c.type === 'media') && c.effects?.letterbox)) return 'cinematic';
  return talk > 0.3 ? 'clean' : media.length ? 'cinematic' : 'clean';
}

interface Want {
  at: number;
  effect: string;
  level: number;
  weight: number;
  why: string;
  /** Sounds of one thing (the rows of a list) may be close together. */
  group: string;
  seconds?: number;
  /** ends: the sound ends on the moment (a riser). */
  ends?: boolean;
}

/** When the i-th of n items of a motion clip appears (seconds into it), as the engine draws it. */
const itemAt = (c: MotionClip, i: number, n: number, from: number): number => c.beats?.[i] ?? from + (n <= 1 ? 0 : (Math.min(c.duration * 0.45, 0.22 * n + 0.2) * i) / n);

/** What happens in the video that could be heard, each with its sound. */
function wants(p: Project, o: SoundPlanOptions, style: SoundStyle, hits: Array<{ at: number; strength: number }>): Want[] {
  const out: Want[] = [];
  const turn: Partial<Record<Role, number>> = {};
  const from = (role: Role): string => {
    const list = KIT[role][style];
    const n = turn[role] ?? 0;
    turn[role] = n + 1;
    return list[n % list.length]!;
  };
  const subtle = o.amount === 'subtle';
  const lots = o.amount === 'lots';
  const video = p.tracks.filter((t) => t.kind === 'video' && !t.hidden);
  const base = video.find((t) => t.clips.some((c) => c.type === 'media'));

  // ---- transitions, cuts, pictures coming in, zooms
  for (const t of o.cuts ? video : []) {
    const media = t.clips.filter((c): c is MediaClip => c.type === 'media').sort((a, b) => a.start - b.start);
    media.forEach((c, i) => {
      const prev = media[i - 1] && Math.abs(clipEnd(media[i - 1]!) - c.start) < 0.05 ? media[i - 1]! : null;
      if (prev && c.transition) {
        const s = TRANSITION_SOUND[c.transition.kind];
        out.push({ at: c.start, effect: s.effect ?? from(s.role!), level: s.level, weight: 8, why: `the ${s.name} transition`, group: c.id });
      } else if (prev && !subtle) {
        // Pauses cut out of someone talking are meant to go unnoticed: no sound there.
        const left = prev.in + prev.duration * prev.speed;
        const asset = p.assets.find((a) => a.id === c.assetId);
        const jump = prev.assetId === c.assetId && Math.abs(c.in - left) < 12 && asset?.kind !== 'image' && !(Math.abs(c.in - left) < 0.05 && asset?.scenes?.some((x) => Math.abs(x - c.in) < 0.1));
        if (!jump) out.push({ at: c.start, effect: from(style === 'clean' ? 'soft' : 'move'), level: 0.28, weight: 4, why: 'the cut to a new shot', group: c.id });
      } else if (!prev && c.start > 0.3 && t !== base) out.push({ at: c.start, effect: from('slide'), level: 0.36, weight: 5, why: 'a picture coming in', group: c.id });
      if (!subtle)
        (c.zooms ?? []).forEach((zoom, k) => {
          const before = c.zooms![k - 1]?.scale ?? 1;
          if (zoom.ease !== 'cut' || zoom.at <= 0.2 || zoom.at >= c.duration || Math.abs(zoom.scale - before) < 0.08) return;
          const closer = zoom.scale > before;
          out.push({ at: c.start + zoom.at, effect: closer ? from('zoom') : from('soft'), level: closer ? 0.34 : 0.24, weight: closer ? 3 : 2, why: closer ? 'the zoom in' : 'the zoom out', group: `${c.id}z${k}` });
        });
    });
  }

  // ---- titles, stickers and graphics
  if (o.titles)
    for (const t of p.tracks) {
      if (t.hidden || t.name === CAPTIONS_TRACK) continue;
      for (const c of t.clips) {
        if (c.type === 'text') out.push(...titleSound(c, from, style));
        else if (c.type === 'motion') out.push(...pieceSound(c, from, style));
        else if (c.type === 'shape' && c.enter && c.enter.kind !== 'fade' && !subtle) out.push({ at: c.start, effect: from(c.enter.kind === 'pop' ? 'pop' : 'slide'), level: 0.26, weight: 3, why: 'a shape coming in', group: c.id });
        else if (c.type === 'adjust' && c.effects?.glitch && c.duration < 4) out.push({ at: c.start, effect: from('glitch'), level: 0.34, weight: 5, why: 'the glitch', group: c.id });
      }
    }

  // ---- captions, and words worth a sound
  if (o.captions) {
    const lines = p.tracks.filter((t) => !t.hidden && t.name === CAPTIONS_TRACK).flatMap((t) => t.clips.filter((c): c is TextClip => c.type === 'text')).sort((a, b) => a.start - b.start);
    for (const c of lines) if (c.emoji) out.push({ at: c.start + c.emoji.at, effect: from('pop'), level: 0.32, weight: 5, why: `the ${c.emoji.char} on the captions`, group: c.id });
    // Not on every line, which would tire anyone: on lines that start something new.
    const every = lots ? 1.8 : 3.5;
    let last = -every;
    for (const [i, c] of subtle ? [] : lines.entries()) {
      const before = lines[i - 1];
      const fresh = lots || !before || c.start - clipEnd(before) > 0.25 || /[.!?…]["”’]?$/.test(before.text.trim());
      if (!fresh || c.start - last < every || c.start < 0.2) continue;
      last = c.start;
      out.push({ at: c.start, effect: from('pop'), level: 0.27, weight: 1, why: 'a new caption', group: c.id });
    }
    const words = timelineWords(p);
    const said = words.length ? words : lines.flatMap((c) => (c.words ?? []).map((w) => ({ text: w.text, start: c.start + w.start })));
    const apart = { subtle: 6, normal: 2.2, lots: 0.6 }[o.amount];
    let lastSaid = -99;
    const used = new Map<string, number>();
    for (const w of said) {
      const word = w.text.replace(/[^\p{L}]/gu, '');
      const s = SAID.find((x) => x.re.test(word));
      // The same sound only comes back much later: a word said ten times is not ten sounds.
      if (!s || w.start - (used.get(s.effect) ?? -99) < (lots ? 20 : 40) || w.start - lastSaid < apart) continue;
      used.set(s.effect, w.start);
      lastSaid = w.start;
      out.push({ at: w.start, effect: s.effect, level: s.level ?? 0.34, weight: 6, why: `“${word}” is said (${s.what})`, group: `said${w.start}`, ...(s.seconds ? { seconds: s.seconds } : {}) });
    }
  }

  // ---- the video's own loud moments
  if (o.hits) for (const h of hits) out.push({ at: h.at, effect: from('hit'), level: 0.34 + 0.2 * h.strength, weight: 7 + h.strength, why: 'a loud moment in the video', group: `hit${h.at}` });
  return out;
}

function titleSound(c: TextClip, from: (r: Role) => string, style: SoundStyle): Want[] {
  const w = (effect: string, level: number, why: string, more: Partial<Want> = {}): Want => ({ at: c.start, effect, level, weight: 7, why, group: c.id, ...more });
  if (isEmoji(c.text)) return [w(from('pop'), 0.36, `the ${c.text.trim()} sticker`, { weight: 5 })];
  const name = `the title “${c.text.replace(/\s+/g, ' ').trim().slice(0, 30)}”`;
  const list: Want[] = [];
  if (c.animIn === 'typewriter' && c.animSeconds >= 0.3) list.push(w(style === 'cinematic' ? 'typingTypewriter' : 'typingFast', 0.32, `${name} being typed`, { seconds: c.animSeconds }));
  else if (['pop', 'bounce', 'zoom', 'words-pop', 'drop'].includes(c.animIn)) list.push(w(from('pop'), 0.38, name));
  else if (c.animIn === 'glitch') list.push(w(from('glitch'), 0.36, name));
  else if (/^(slide|spin|wipe|wave|letters|words)/.test(c.animIn)) list.push(w(from('slide'), 0.34, name));
  else if (c.start > 0.3) list.push(w(from('title'), 0.24, name, { weight: 4 }));
  if (c.counter) list.push(w('dingGlass', 0.34, 'the number reaching its end', { at: c.start + Math.min(c.duration - 0.05, c.counter.seconds ?? Math.min(2, c.duration * 0.6)) }));
  return list;
}

/** How Keo's motion graphics sound. */
function pieceSound(c: MotionClip, from: (r: Role) => string, style: SoundStyle): Want[] {
  const w = (at: number, effect: string, level: number, why: string, weight = 7): Want => ({ at: c.start + Math.max(0, Math.min(at, c.duration - 0.05)), effect, level, weight, why, group: c.id });
  const items = c.items ?? [];
  const first = c.beats?.[0];
  switch (c.piece) {
    case 'backdrop':
      return [];
    case 'headline':
    case 'split_title':
    case 'design':
      return [w(first ?? 0.1, from('move'), 0.36, 'the headline')];
    case 'scene':
    case 'scene3d':
      return [w(first ?? 0.12, from('big'), 0.5, 'the full-screen words', 10)];
    case 'word_pop':
      return [w(first ?? 0.05, from('big'), 0.46, `“${c.text.slice(0, 30)}” slamming in`, 9)];
    case 'icon_burst':
    case 'chips':
      return items.slice(0, 6).map((x, i) => w(itemAt(c, i, items.length, c.piece === 'chips' ? 0.2 : 0.15), from('pop'), 0.34, `“${x}” popping up`));
    case 'list':
      return items.slice(0, 8).map((x, i) => w(itemAt(c, i, items.length, 0.45), style === 'playful' ? 'popBubble' : 'clickButton', 0.34, `“${x}” ticked off`));
    case 'stat': {
      const t0 = first ?? 0.1;
      return [w(t0, from('slide'), 0.3, 'the counter'), w(t0 + Math.min(1.6, Math.max(0.6, c.duration * 0.4)) * 0.8, 'dingGlass', 0.34, 'the counter reaching its number')];
    }
    case 'countdown': {
      const n = Math.max(1, Math.round(c.value ?? 3));
      const per = Math.max(0.3, (c.duration - 0.4) / n);
      return Array.from({ length: Math.min(n, 10) }, (_, i) => w(i * per, 'clickWood', 0.44, `the countdown, ${n - i}`));
    }
    case 'quote':
      return [w(0.35, 'typingSlow', 0.26, 'the quote being typed')];
    case 'highlight':
      return [w(first ?? 0.45, 'typingMarker', 0.38, 'the marker')];
    case 'callout':
    case 'location':
    case 'progress':
      return [w(0.1, from('pop'), 0.36, c.piece === 'location' ? 'the map pin' : c.piece === 'callout' ? 'the note' : 'the chapter bar')];
    case 'light_sweep':
      return [w(0.35, 'whooshMagic', 0.38, 'the sweep of light')];
    case 'ticker':
      return [w(0.1, 'dingAlert', 0.32, 'the news band')];
    case 'subscribe':
      return [w(0.05, from('pop'), 0.34, 'the button'), w(1.05, 'clickMouse', 0.5, 'the button being clicked'), w(1.3, 'dingBell', 0.32, 'the bell')];
    case 'price_tag':
      return [w(0.1, 'lifeCash', 0.36, 'the price')];
    case 'social_card':
      return [w(0.1, 'dingMessage', 0.36, 'the post')];
    case 'viewfinder':
      return [w(0.05, 'cameraRecord', 0.34, 'the camera')];
    case 'glitch_title':
      return [w(0.05, from('glitch'), 0.38, 'the glitch title')];
    default:
      return [w(0.1, from('slide'), 0.34, c.piece === 'lower_third' ? 'the name tag' : 'the card')];
  }
}

/** Keo's sound effects for a video: where, which, how loud, and why. `voice`: how loud people speak in it, in dB, so the sounds are heard beside a loud voice and do not cover a soft one. */
export function planSounds(p: Project, opts: Partial<SoundPlanOptions>, facts: EffectFacts, hits: Array<{ at: number; strength: number }> = [], voice: number | null = null): { style: SoundStyle; cues: SoundCue[] } {
  const o = SoundPlanOptions.parse(opts);
  const own = p.tracks.filter(isKeoSoundTrack);
  // Without Keo's earlier sounds, so the length and the choices do not depend on them.
  const q: Project = own.length ? { ...p, tracks: p.tracks.filter((t) => !own.includes(t)) } : p;
  const style = o.style === 'auto' ? guessStyle(q) : o.style;
  const total = projectDuration(q);
  const speech = timelineSpeech(q);
  const gap = { subtle: 3, normal: 1.1, lots: 0.45 }[o.amount];
  const louder = { subtle: 0.8, normal: 1, lots: 1.1 }[o.amount] * (voice === null ? 1 : Math.min(1.5, Math.max(0.55, Math.pow(10, (voice + 21) / 20))));
  // Where the user (or Keo, earlier) put a sound by hand, there is one already.
  const taken = q.tracks.filter((t) => t.kind === 'audio' && !t.muted && /effect|sfx/i.test(t.name)).flatMap((t) => t.clips.map((c) => ({ from: c.start - 0.2, to: c.start + Math.min(c.duration, 1) })));

  const kept: Want[] = [];
  const possible = wants(q, o, style, hits.filter((h) => h.at >= 0 && h.at < total)).filter((w) => w.at < total - 0.05 && !taken.some((x) => w.at >= x.from && w.at <= x.to));
  for (const w of possible.sort((a, b) => b.weight - a.weight || a.at - b.at)) {
    // Two things at the same moment make one sound; the more important one wins.
    if (kept.length < 300 && !kept.some((k) => k.group !== w.group && Math.abs(k.at - w.at) < gap)) kept.push(w);
  }
  // A rise into the biggest moments, where there is room before them.
  if (o.hits && o.amount !== 'subtle' && (style === 'hype' || style === 'cinematic')) {
    const rises: number[] = [];
    for (const w of kept.filter((k) => k.weight >= 7.6 && k.at > 3 && !/transition/.test(k.why)).sort((a, b) => b.weight - a.weight)) {
      if (rises.length >= 1 + Math.floor(total / 30)) break;
      if (rises.some((r) => Math.abs(r - w.at) < 12)) continue;
      const effect = style === 'cinematic' && !kept.some((k) => k !== w && k.at > w.at - 3 && k.at < w.at) ? 'riserTension' : 'riserShort';
      rises.push(w.at);
      kept.push({ at: w.at, effect, level: 0.26, weight: 6, why: 'building up to the big moment', group: w.group, ends: true });
    }
  }

  const cues: SoundCue[] = [];
  for (const w of kept) {
    const f = facts(w.effect);
    if (!f) continue;
    const wanted = Math.min(f.seconds, w.seconds ?? f.seconds);
    let start = w.at - (w.ends ? f.seconds : Math.min(f.peak, wanted));
    let into = 0;
    if (start < 0) {
      into = -start;
      start = 0;
    }
    // Never past the end of the video, which it would make longer.
    const duration = Math.min(wanted - into, total - start);
    if (duration < 0.04) continue;
    cues.push({ effect: w.effect, moment: r3(w.at), why: w.why, start: r3(start), in: r3(into), duration: r3(duration), cut: into + duration < f.seconds - 0.02, volume: r3(Math.min(0.89, w.level * louder * (speaking(speech, w.at) ? 0.85 : 1) * 1.25)), lane: 0 });
  }
  cues.sort((a, b) => a.start - b.start || a.moment - b.moment);
  // Two tracks, so long tails do not lie on top of the next sound.
  const free = [0, 0];
  for (const [i, c] of cues.entries()) {
    const lane = free[0]! <= c.start + 0.001 ? 0 : free[1]! <= c.start + 0.001 ? 1 : free[0]! <= free[1]! ? 0 : 1;
    c.lane = lane;
    if (free[lane]! > c.start + 0.001) {
      const before = cues.slice(0, i).reverse().find((x) => x.lane === lane)!;
      before.duration = r3(Math.max(0.04, c.start - before.start));
      before.cut = true;
    }
    free[lane] = c.start + c.duration;
  }
  return { style, cues };
}

// ---------------------------------------------------------------- music

const STYLE_MUSIC: Record<SoundStyle, MusicGenre[]> = {
  clean: ['lofi', 'acoustic', 'corporate', 'ambient', 'pop', 'rnb', 'gospel'],
  hype: ['afrobeats', 'hip-hop', 'amapiano', 'electronic', 'house', 'pop', 'rock'],
  cinematic: ['cinematic', 'ambient', 'electronic', 'gospel'],
  playful: ['funny', 'pop', 'acoustic', 'afrobeats', 'amapiano'],
};

/** What became of the music. `made`: Keo composed it, in this style. */
export interface MusicResult {
  state: 'added' | 'kept' | 'none' | 'failed';
  name?: string;
  made?: MadeMusic;
}

/** What a video is about, by its words, and the music that goes with it. */
const TOPIC_MUSIC: Array<[MadeMusic, RegExp]> = [
  ['tech', /^(apps?|applications?|websites?|ai|agents?|cod(e|ing)|software|computers?|laptops?|data|online|digital|internet|tech|technology|robots?|tools?|files?|automat(e|ed|ion)|program(ming)?|cloud|gadgets?)$/i],
  ['uplift', /^(business(es)?|success(ful)?|goals?|customers?|brands?|marketing|sales|grow(th)?|dreams?|career|invest(ing|ment|ors?)?|startups?|motivat(ed|ion)|money|entrepreneurs?)$/i],
  ['calm', /^(god|jesus|church|pray(er|ing)?|faith|worship|lord|peace|heal(ing)?|bible|meditat(e|ion)|sleep|gentle)$/i],
  ['cinematic', /^(war|history|death|dead|died|killed|murder|mystery|dark(ness)?|surviv(e|ed|al)|crime|secret|kingdom|empire|legend|ghost)$/i],
  ['playful', /^(funny|jokes?|laugh(ing|ed)?|hilarious|prank|silly|kids?|puppy|cat|dog)$/i],
  ['trap', /^(gym|workout|training|fight(er|ing)?|champions?|football|basketball|match|beast|hustle|street|cars?|gaming)$/i],
  ['afrobeats', /^(party|danc(e|ing)|lagos|naija|nigerian?|africa|african|ghana|afrobeats?|fashion|jollof|vibes?|wedding|birthday)$/i],
];

/** The style of music Keo composes when nobody chose one. */
export function guessMusic(p: Project, style: SoundStyle): MadeMusic {
  if (style === 'cinematic' || style === 'playful') return style;
  const words = timelineWords(p).map((w) => w.text.replace(/[^\p{L}]/gu, ''));
  const best = TOPIC_MUSIC.map(([kind, re]) => ({ kind, n: words.filter((w) => re.test(w)).length })).sort((a, b) => b.n - a.n)[0]!;
  if (best.n >= 2 && best.n / Math.max(1, words.length) > 0.008) return best.kind;
  if (style === 'clean') return 'lofi';
  const talk = timelineSpeech(p).reduce((n, s) => n + s.end - s.start, 0) / Math.max(1, projectDuration(p));
  return talk > 0.25 ? 'afrobeats' : 'trap';
}

/** When composed music should open up: the end of the opening hook, else the end of the first sentence (null: no such moment). */
export function musicDrop(p: Project): number | null {
  const total = projectDuration(p);
  const fits = (t: number) => t >= 1.2 && t <= Math.min(9, total * 0.45);
  const flash = p.tracks.filter((t) => t.kind === 'video' && !t.hidden).flatMap((t) => t.clips).find((c) => c.type === 'media' && c.transition && ['flash', 'dip', 'glitch'].includes(c.transition.kind) && fits(c.start));
  if (flash) return r3(flash.start);
  const words = timelineWords(p);
  const i = words.findIndex((w, k) => k > 0 && fits(w.start) && w.start >= 1.6 && w.start < 7 && /[.!?…]["”’]?$/.test(words[k - 1]!.text.trim()));
  return i > 0 ? r3(words[i]!.start) : null;
}

/**
 * How loud music plays and how far it steps back while someone speaks: about 9 dB under the voice in
 * the gaps and 16 dB under it behind the words. `music`: how loud it seems, `voice`: how loud people
 * speak (null: nobody does), both in dB.
 */
export function musicMix(music: number, voice: number | null, level: SoundPlanOptions['musicLevel'] = 'normal'): { volume: number; duck: number } {
  const more = { quiet: -5, normal: 0, loud: 4 }[level];
  if (voice === null) return { volume: r3(Math.min(1.2, Math.pow(10, (-17 + more - music) / 20))), duck: -8 };
  return { volume: r3(Math.min(1.2, Math.max(0.03, Math.pow(10, (voice - 9 + more - music) / 20)))), duck: -7 };
}

/** Whether a song clearly suits: of a style that goes with the video, or a favourite. */
export const suits = (s: Sound, style: SoundStyle): boolean => !!s.fav || STYLE_MUSIC[style].includes(s.genre as MusicGenre);

/** The user's song that suits the video best (null: they have none). */
export function pickMusic(songs: Sound[], style: SoundStyle, total: number): Sound | null {
  const score = (s: Sound): number => {
    const at = STYLE_MUSIC[style].indexOf(s.genre as MusicGenre);
    // A song without a style could be anything: better than one known not to fit.
    return (at >= 0 ? 10 - at : s.genre === 'other' ? 2.5 : 0) + (s.fav ? 3 : 0) + (s.duration >= total ? 1.5 : 0) + (s.duration < 15 ? -4 : 0);
  };
  return songs.filter((s) => s.kind === 'music').sort((a, b) => score(b) - score(a) || b.addedAt.localeCompare(a.addedAt))[0] ?? null;
}

/**
 * Where in a song a short video should start: the part with the most energy, from a beat. `loud` is
 * how loud each second is, in dB. A video about as long as the song starts at its beginning.
 */
export function bestStart(loud: number[], beats: number[], seconds: number, song: number): number {
  const n = Math.max(1, Math.ceil(seconds));
  if (seconds > song * 0.7 || loud.length <= n + 2) return 0;
  const power = loud.map((d) => Math.pow(10, d / 10));
  const last = Math.min(loud.length - n, Math.floor(song - seconds - 1));
  const means: number[] = [];
  for (let i = 0; i <= last; i++) means.push(power.slice(i, i + n).reduce((a, b) => a + b, 0) / n);
  if (!means.length) return 0;
  const top = Math.max(...means);
  // The first part that is nearly as strong as the strongest (within about 1 dB).
  const at = means.findIndex((m) => m >= top * 0.8);
  if (at <= 0) return 0;
  const beat = beats.find((b) => b >= at && b < at + 1.2);
  return r3(beat ?? at);
}
