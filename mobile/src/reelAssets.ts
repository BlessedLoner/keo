import { Asset } from 'expo-asset';
import { Outfit_700Bold } from '@expo-google-fonts/outfit/700Bold';
import type { FontId } from './lib/reel';
import type { EffectId, SongId } from './lib/reelSounds';

/** The files behind the quick editor's letters, songs and sound effects (all inside the app). */
export const FONT_FILES: Record<FontId, number> = {
  outfit: Outfit_700Bold,
  anton: require('../assets/fonts/Anton-Regular.ttf'),
  bebas: require('../assets/fonts/BebasNeue-Regular.ttf'),
  poppins: require('../assets/fonts/Poppins-ExtraBold.ttf'),
  archivo: require('../assets/fonts/ArchivoBlack-Regular.ttf'),
  serif: require('../assets/fonts/InstrumentSerif-Italic.ttf'),
};
/** Their names in the preview. */
export const FONT_FAMILY: Record<FontId, string> = { outfit: 'keo-outfit', anton: 'keo-anton', bebas: 'keo-bebas', poppins: 'keo-poppins', archivo: 'keo-archivo', serif: 'keo-serif' };

export const SONG_FILES: Record<SongId, number> = {
  sunrise: require('../assets/music/sunrise.m4a'),
  lagos: require('../assets/music/lagos.m4a'),
  logs: require('../assets/music/logs.m4a'),
  stage: require('../assets/music/stage.m4a'),
  street: require('../assets/music/street.m4a'),
  neon: require('../assets/music/neon.m4a'),
  morning: require('../assets/music/morning.m4a'),
  golden: require('../assets/music/golden.m4a'),
};

export const EFFECT_FILES: Record<EffectId, number> = {
  whoosh: require('../assets/sfx/whoosh.wav'),
  swipe: require('../assets/sfx/swipe.wav'),
  pop: require('../assets/sfx/pop.wav'),
  click: require('../assets/sfx/click.wav'),
  ding: require('../assets/sfx/ding.wav'),
  sparkle: require('../assets/sfx/sparkle.wav'),
  riser: require('../assets/sfx/riser.wav'),
  boom: require('../assets/sfx/boom.wav'),
  shutter: require('../assets/sfx/shutter.wav'),
  glitch: require('../assets/sfx/glitch.wav'),
  typing: require('../assets/sfx/typing.wav'),
  heartbeat: require('../assets/sfx/heartbeat.wav'),
};

/** A file of the app as an address the phone's players and the video maker can read. */
export async function fileOf(asset: number): Promise<string> {
  const a = await Asset.fromModule(asset).downloadAsync();
  if (!a.localUri) throw new Error('A file of the app could not be read.');
  return a.localUri;
}
