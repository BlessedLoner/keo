import { requireOptionalNativeModule, type NativeModule } from 'expo';
import type { ExportSpec } from '../../src/lib/reel';
import type { Glance } from '../../src/lib/reelEdit';

/** Keo's own video maker (Android, Media3). See android/src/main/java/com/heykeo/video. */
declare class KeoVideo extends NativeModule<{ progress: (e: { percent: number }) => void }> {
  probe(uri: string): Promise<{ seconds: number; width: number; height: number; hasVideo: boolean; hasSound: boolean }>;
  thumb(uri: string, atMs: number, out: string): Promise<string>;
  photo(uri: string, maxSide: number, out: string): Promise<{ width: number; height: number }>;
  sound(uri: string, fromMs: number, toMs: number, out: string): Promise<boolean>;
  lane(sounds: ExportSpec['sounds'], seconds: number, out: string): Promise<void>;
  look(moments: Array<{ uri: string; photo: boolean; atMs: number }>, first: number, sheet: string): Promise<Glance[]>;
  make(spec: ExportSpec & { lane: string | null }): Promise<{ uri: string; seconds: number; bytes: number; width: number; height: number }>;
  cancel(): Promise<void>;
}

/** Null where it is not built in (iPhone for now, or an older Keo). */
export default requireOptionalNativeModule<KeoVideo>('KeoVideo');
