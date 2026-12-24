/**
 * A video from the phone's quick editor on its way to Keo Studio: the phone sends the files it is made
 * of, then this description (`.keoreel`). Plain data, checked strictly, so the PC can open it whatever
 * the phone's version is.
 */
import { z } from 'zod';

export const REEL_EXT = '.keoreel';
const Name = z.string().min(1).max(200).regex(/^[^\\/:*?"<>|]+$/);
const Sec = z.number().min(0).max(3600);
const Unit = z.number().min(0).max(1);

export const ReelProject = z.object({
  v: z.literal(1),
  name: z.string().max(120),
  shape: z.enum(['9:16', '1:1', '16:9']),
  /** Every file it is made of, with its exact size: how the PC knows all of them have arrived. */
  files: z.array(z.object({ name: Name, bytes: z.number().int().min(1) })).min(1).max(400),
  /** `keys`: how the picture moves, as lists of (seconds, zoom, x, y, turn, blur, light, split). */
  clips: z.array(z.object({ file: Name, photo: z.boolean(), start: Sec, from: Sec, seconds: Sec, speed: z.number().min(0.1).max(8), volume: Unit, fill: z.boolean(), keys: z.array(z.number().min(-1000).max(4000)).max(20_000), look: z.string().max(20), join: z.string().max(20) })).min(1).max(400),
  texts: z.array(z.object({ text: z.string().min(1).max(400), start: Sec, seconds: Sec, y: Unit, size: z.number().min(1).max(40), color: z.string().regex(/^#[0-9a-fA-F]{6}$/), box: z.boolean(), font: z.string().max(20), move: z.string().max(20) })).max(200),
  captions: z.object({ style: z.string().max(20), y: Unit, lines: z.array(z.object({ words: z.array(z.object({ text: z.string().min(1).max(80), start: Sec, end: Sec })).min(1).max(60) })).max(2000) }).nullable(),
  music: z.object({ file: Name, from: Sec, length: Sec, volume: Unit, duck: z.boolean() }).nullable(),
  sounds: z.array(z.object({ file: Name, at: Sec, volume: Unit })).max(400),
});
export type ReelProject = z.infer<typeof ReelProject>;
