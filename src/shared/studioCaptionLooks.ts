import { CAPTION_STYLE, type TextClip, type TextStyle } from './studio';

/** Keo's caption looks: how auto-captions are styled (used by the Captions tab and by clips). */
export interface CaptionLook {
  id: string;
  label: string;
  style: Partial<TextStyle>;
  /** The colour of the word being said (null: none). */
  highlight?: string | null;
  /** How far down the frame (0–1). */
  y?: number;
  /** How the word being said stands out. */
  active?: 'grow' | 'box' | 'bounce' | 'shake';
  /** An emoji above a line whose words have one. */
  emoji?: boolean;
  animIn?: TextClip['animIn'];
  animOut?: TextClip['animOut'];
  /** Two rows, and a glowing colour of its own for each line (studioMovieScenes.ts). */
  glowing?: boolean;
}

export const CAPTION_LOOKS: CaptionLook[] = [
  // Modern looks: the word being said stands out on its own (a box, growing, a hop), placed clear of TikTok, Reels and Shorts buttons.
  { id: 'box-pop', label: 'Word box', style: { sizePct: 6.2, weight: 'black', color: '#FFFFFF', outline: 6, outlineColor: '#000000', shadow: 6, uppercase: true, maxWidth: 0.76, box: false, font: 'Montserrat' }, highlight: '#7C5CFF', y: 0.64, active: 'box', animIn: 'words-pop' },
  { id: 'grow-green', label: 'Grow + emoji', style: { sizePct: 6.6, weight: 'black', color: '#FFFFFF', outline: 7, outlineColor: '#000000', shadow: 10, uppercase: true, maxWidth: 0.76, box: false, font: 'Montserrat' }, highlight: '#3DFF8A', y: 0.62, active: 'grow', emoji: true, animIn: 'words-pop' },
  { id: 'hop', label: 'Bounce', style: { sizePct: 6, weight: 'black', color: '#FFFFFF', color2: '#FFE29A', outline: 5, outlineColor: '#1A1033', shadow: 14, uppercase: false, maxWidth: 0.76, box: false, font: 'Montserrat' }, highlight: '#FF5FA2', y: 0.64, active: 'bounce', animIn: 'words-up' },
  { id: 'shake', label: 'Punch', style: { sizePct: 7, weight: 'black', color: '#FFFFFF', outline: 8, outlineColor: '#000000', shadow: 0, uppercase: true, maxWidth: 0.72, box: false, font: 'Montserrat' }, highlight: '#FF3B3B', y: 0.6, active: 'shake', emoji: true, animIn: 'pop' },
  // Film edits: letters light up as they are said and crumble away, every line in another colour.
  { id: 'movie-glow', label: 'Movie glow', style: { sizePct: 6.4, weight: 'black', color: '#8CFF7A', outline: 0, shadow: 12, glow: 30, glowColor: '#1BFF3C', letterSpacing: 5, lineHeight: 1.08, uppercase: true, maxWidth: 0.86, box: false, font: 'Montserrat' }, highlight: null, y: 0.62, glowing: true, animIn: 'spoken', animOut: 'crumble' },
  { id: 'bold', label: 'Bold pop', style: { ...CAPTION_STYLE }, highlight: '#FFD400' },
  { id: 'clean', label: 'Clean phrase', style: { sizePct: 6.5, weight: 'black', color: '#FFFFFF', outline: 0, shadow: 16, uppercase: false, maxWidth: 0.8, box: false }, highlight: null, y: 0.5 },
  { id: 'boxed', label: 'Boxed', style: { sizePct: 4.6, weight: 'bold', color: '#FFFFFF', outline: 0, shadow: 0, uppercase: false, box: true, boxColor: '#000000C0' }, highlight: null, y: 0.78 },
  { id: 'yellow', label: 'Yellow words', style: { ...CAPTION_STYLE, uppercase: false }, highlight: '#FFD400' },
  { id: 'subtitle', label: 'Subtitle', style: { sizePct: 3.8, weight: 'normal', color: '#FFFFFF', outline: 0, shadow: 14, uppercase: false, box: false }, highlight: null, y: 0.86 },
];
