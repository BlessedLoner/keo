/**
 * Variety inside an art direction: each one has several palettes and type pairings, and every build
 * also gets one of several hero compositions. A build's own id picks them (the same build always reads
 * the same look; two builds in the same direction look different), so no two Keo sites share one
 * fixed colour, font pair and "hero + three cards" opening.
 */
export interface DirectionVariants {
  palettes: string[];
  types: string[];
}

export const VARIANTS: Record<string, DirectionVariants> = {
  'kinetic-swiss': {
    palettes: [
      'Off-white #f4f4f0 and true black, ONE loud accent signal red #ff3b00 used sparingly.',
      'Cool paper #eef1f4, graphite #121417, electric blue #2337ff as the only accent.',
      'Warm concrete #e7e3dc, espresso black #1a1612, international orange #ff5a1f.',
      'Black #0c0c0c page with off-white #f2f2ee type and a single acid lime #c6ff3d detail.',
    ],
    types: [
      'Headings "Unbounded" at 12–20vw, tracking -0.04em; body "Inter"; labels "JetBrains Mono" caps.',
      'Headings "Bricolage Grotesque" 800 at 14–22vw; body "Geist" or "Inter"; numbers "IBM Plex Mono".',
      'Headings "Archivo" expanded 800 caps; body "Inter Tight"; labels "Space Mono".',
    ],
  },
  'neo-brutalist': {
    palettes: [
      'Acid yellow #e8ff00, hot pink #ff4fd8, cobalt #2b44ff on white, 3px black borders, hard offset shadows (6px 6px 0 #000).',
      'Tomato #ff5a36, sky #7ad7ff, cream #fff6e0 blocks, black 3px borders and offset shadows.',
      'Mint #3dffb0, violet #8b5cff, off-black #111 blocks on bone #f4efe6, 4px borders.',
    ],
    types: [
      '"Archivo Black" caps headings, huge; body "Space Grotesk".',
      '"Rubik Mono One" headings; body "Space Mono".',
      '"Darker Grotesque" 900 headings; body "Work Sans".',
    ],
  },
  'cinematic-dark': {
    palettes: [
      'Near-black #07070a with a warm amber #ffb547 highlight and film grain (fx.grain).',
      'Ink blue-black #060a12 with an ice #9be7ff rim light and grain.',
      'Charcoal #0d0b0a with blood red #c8102e accents and gold #d4af37 details.',
      'Deep green-black #050b08 with sodium-light orange #ff8a1f, like a night street.',
    ],
    types: [
      '"Big Shoulders Display" tall caps titles; "Instrument Serif" italic taglines; body "Manrope".',
      '"Bebas Neue" titles; "Cormorant Garamond" italic taglines; body "Inter".',
      '"Anton" titles; "Playfair Display" italic lines; body "DM Sans".',
    ],
  },
  'liquid-aurora': {
    palettes: [
      'Deep indigo #0b0820 with a moving aurora (violet #7b5cff, cyan #00e0ff, pink #ff5ca8); frosted glass panels.',
      'Midnight teal #031417 with an aurora of jade #00ffa3, aqua #00c2ff and lilac #b18cff; glass panels.',
      'Plum #160717 with a sunset aurora (coral #ff6b6b, peach #ffb38a, magenta #e040fb); glass panels.',
    ],
    types: [
      '"Sora" headings with a light-to-bold weight contrast; body "Inter".',
      '"Outfit" headings 200 and 700 mixed in one line; body "Manrope".',
      '"Clash Display"-like "Syne" headings; body "DM Sans".',
    ],
  },
  'editorial-luxe': {
    palettes: [
      'Bone #efeae2, ink #151311, oxblood #5a1a1a.',
      'Ivory #f5f1e8, ink #121212, forest #1f3a2e.',
      'Stone #e6e1d8, espresso #2a1d14, brass #a27b3c.',
      'Blush paper #f3e9e4, charcoal #1d1b1a, deep navy #1b2a4a.',
    ],
    types: [
      '"Instrument Serif" at enormous sizes with italic words; tiny caps labels in "Manrope".',
      '"DM Serif Display" headings; body "Newsreader"; labels "Inter" caps with wide tracking.',
      '"Fraunces" (soft, high optical size) headings; body "Source Serif 4"; labels "Manrope" caps.',
    ],
  },
  'retro-future': {
    palettes: [
      'Night purple #12002b, neon magenta #ff2bd6, cyan #00f0ff, chrome title gradients, a sunset sun.',
      'Deep navy #050a2a, laser orange #ff7a00, electric teal #00ffd5, grid floor.',
      'Black #000 with VHS red #ff1f4b, phosphor blue #4d7cff and scanlines.',
    ],
    types: [
      '"Monoton" logo and titles; "Press Start 2P" small labels; body "Space Mono".',
      '"Orbitron" titles; body "Rajdhani"; labels "VT323".',
      '"Audiowide" titles; body "Exo 2".',
    ],
  },
  'organic-soft': {
    palettes: [
      'Butter #ffe9a8, peach #ffb4a2, mint #b8f2d0, lilac #cdb4ff on a warm base; text #2a1a3a.',
      'Sage #cfe3c7, clay #e9b9a0, oat #f4ead8, plum text #3b2340.',
      'Sky #c9e6ff, apricot #ffcf9e, pistachio #d9f2b4, navy text #1d2a4a.',
    ],
    types: [
      '"Bricolage Grotesque" heavy, rounded; body "DM Sans".',
      '"Fredoka" headings; body "Nunito".',
      '"Outfit" 800 headings; body "Plus Jakarta Sans".',
    ],
  },
  'immersive-3d': {
    palettes: [
      'A dark studio #0d0d10 with one rim-light colour taken from the product.',
      'A bright void #f2f2f2 with soft shadows and one saturated product colour.',
      'A gradient sky (dawn blue #a7c7ff to warm white #fff4e6) behind the object.',
    ],
    types: [
      '"Syne" headings; body "Manrope".',
      '"Unbounded" headings; body "Inter".',
      '"Space Grotesk" headings; body "Inter Tight".',
    ],
  },
  'collage-maximal': {
    palettes: [
      'Paper #f3ecdc with risograph inks: fluorescent pink #ff48b0, blue #0078bf, yellow #ffe800 (multiply).',
      'Newsprint #ece6d6 with riso green #00a95c, red #ff665e and violet #765ba7 overprinted.',
      'Kraft #d9c3a0 with black ink, white tape strips and one teal #0aa3a3.',
    ],
    types: [
      '"Shrikhand" display, "Caveat" handwritten notes, "Space Mono" body.',
      '"Abril Fatface" display, "Permanent Marker" notes, "IBM Plex Mono" body.',
      '"Bagel Fat One" display, "Gloria Hallelujah" notes, "DM Mono" body.',
    ],
  },
  'terminal-hacker': {
    palettes: [
      'Black #050505, phosphor green #39ff88, dim grey comments #5a5a5a.',
      'Black #070707, amber #ffb000, dim brown-grey #6b5a45.',
      'Deep blue #0a0f1f, cyan #5ef1ff, magenta #ff5ef7 for errors.',
    ],
    types: [
      '"JetBrains Mono" for everything, "Space Grotesk" for one big title.',
      '"IBM Plex Mono" for everything, "Archivo Black" for one big title.',
      '"Fira Code" for everything, "Major Mono Display" for one big title.',
    ],
  },
  'japanese-minimal': {
    palettes: [
      'Washi white #f6f3ec, sumi ink #1b1b1b, one vermilion seal #d23a2a.',
      'Rice paper #f2efe6, indigo ink #22305a, one moss #5e7d4b accent.',
      'Ash #e9e6df, charcoal #262626, one persimmon #ec6a2c accent.',
    ],
    types: [
      '"Cormorant Garamond" light titles, some words vertical (writing-mode: vertical-rl); body "Manrope" light.',
      '"Fraunces" light titles; body "Zen Kaku Gothic New"; vertical labels.',
      '"Shippori Mincho" titles; body "Noto Sans" light.',
    ],
  },
  'sport-energy': {
    palettes: [
      'Black and white with one volt #d7ff00, motion-blur streaks.',
      'Black and white with one racing red #ff2d2d.',
      'Deep navy #0a1230 and white with one electric cyan #00e5ff.',
    ],
    types: [
      '"Teko" heavy italic caps (skewX(-8deg)), huge numbers; body "Inter".',
      '"Oswald" 700 italic caps; body "Barlow".',
      '"Saira Condensed" 900 italic; body "Archivo".',
    ],
  },
};

/** Opening compositions, so a site does not start with a centred title, two buttons and three cards. */
export const HEROES = [
  'Type-only manifesto hero: one huge statement filling the first screen, the brand name small, no picture.',
  'Split-screen hero: a full-height picture on one half, giant type and one call to action on the other.',
  'Full-bleed picture or video hero with the headline cut out of a solid band (text as a window).',
  'Bento hero: an asymmetric grid of 5–7 tiles of different sizes (picture, stat, quote, call to action).',
  'Sticky product hero: the product or object stays pinned while the story scrolls past it.',
  'Horizontal-scroll hero: the first section scrolls sideways through 3–5 panels.',
  'Magazine-cover hero: a masthead, a cover picture and cover lines placed around it.',
  'Big-number hero: one giant figure or year as the visual, the headline set beside it.',
];

/** A small stable hash of a string (FNV-1a), for picking a variant by build id. */
export function seedOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** This build's palette, type pairing and hero, from its id. */
export function variantFor(directionId: string, seed: string): { palette: string; type: string; hero: string } | null {
  const v = VARIANTS[directionId];
  if (!v) return null;
  const h = seedOf(seed);
  return {
    palette: v.palettes.at(h % v.palettes.length)!,
    type: v.types.at(Math.floor(h / 7) % v.types.length)!,
    hero: HEROES.at(Math.floor(h / 131) % HEROES.length)!,
  };
}
