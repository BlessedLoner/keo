import fs from 'node:fs';
import path from 'node:path';
import { REEL_EXT, ReelProject } from '../../shared/reelProject';
import { LOOKS, type EditOp, type FormatId, type LookId, type Project, type TRANSITIONS } from '../../shared/studio';
import type { StudioService } from './studioService';

/**
 * An edit made in the phone's quick video editor, opened as a Keo Studio project: the same clips,
 * cuts, words, captions, music and sounds, each on its own track and free to change.
 */
const FORMAT: Record<ReelProject['shape'], FormatId> = { '9:16': 'vertical', '1:1': 'square', '16:9': 'landscape' };
const LOOK: Record<string, LookId> = { vivid: 'punchy', warm: 'golden-hour', cool: 'cool', film: 'film', moody: 'moody', dream: 'clean-bright', night: 'neon', mono: 'crisp-bw' };
const JOIN: Record<string, (typeof TRANSITIONS)[number]> = { zoom: 'zoom', whip: 'whip', whipup: 'push-up', spin: 'spin', flash: 'flash', fade: 'dip', blur: 'blur', glitch: 'glitch' };
type AddText = Extract<EditOp, { op: 'add_text' }>;
const WORDS: Record<string, NonNullable<AddText['animIn']>> = { none: 'none', fade: 'fade', pop: 'pop', rise: 'slide-up', drop: 'drop', slide: 'slide-right', zoom: 'zoom', bounce: 'bounce', type: 'typewriter', words: 'words', shake: 'glitch', float: 'fade' };
const FONT: Record<string, string> = { Outfit: 'Outfit', Anton: 'Anton', Bebas: 'Bebas Neue', Poppins: 'Poppins', Archivo: 'Archivo Black', Serif: 'Instrument Serif' };
/** The phone's captions (mobile/src/lib/reel.ts CAPTION): letter size in percent of the shorter side. */
const CAPTION: Record<string, { size: number; font: string; upper: boolean; box: boolean; outline: number; color: string; highlight: string | null }> = {
  bold: { size: 8.5, font: 'Outfit', upper: true, box: false, outline: 5, color: '#FFFFFF', highlight: '#FFD84D' },
  clean: { size: 5.5, font: 'Outfit', upper: false, box: false, outline: 3, color: '#FFFFFF', highlight: null },
  box: { size: 5.5, font: 'Poppins', upper: false, box: true, outline: 0, color: '#FFFFFF', highlight: null },
  one: { size: 14, font: 'Anton', upper: true, box: false, outline: 5, color: '#FFFFFF', highlight: null },
  serif: { size: 8, font: 'Instrument Serif', upper: false, box: false, outline: 0, color: '#FFF4DC', highlight: null },
};
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function readReel(file: string): ReelProject {
  if (!file.toLowerCase().endsWith(REEL_EXT) || fs.statSync(file).size > 8_000_000) throw new Error('This is not an edit from the phone.');
  const r = ReelProject.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (!r.success) throw new Error('Keo could not read this edit. Update Keo on the phone and on the PC, then send it again.');
  return r.data;
}

/** The files of an edit that are not (completely) in `dir` yet. */
export const missingFiles = (r: ReelProject, dir: string): string[] => r.files.filter((f) => fs.statSync(path.join(dir, f.name), { throwIfNoEntry: false })?.size !== f.bytes).map((f) => f.name);

type Studio = Pick<StudioService, 'create' | 'delete' | 'importFiles' | 'edit' | 'get'>;

export async function openReel(studio: Studio, r: ReelProject, dir: string): Promise<Project> {
  const project = studio.create(r.name || 'Phone edit', FORMAT[r.shape]);
  try {
    return await fill(studio, r, dir, project);
  } catch (e) {
    // Never half an edit left behind.
    studio.delete(project.id);
    throw e;
  }
}

async function fill(studio: Studio, r: ReelProject, dir: string, project: Project): Promise<Project> {
  const { width, height } = project;
  const { project: ready, skipped } = await studio.importFiles(project.id, r.files.map((f) => path.join(dir, f.name)));
  const asset = (name: string) => ready.assets.find((a) => path.basename(a.path) === name);
  if (!r.clips.some((c) => asset(c.file))) throw new Error(`Keo Studio could not read the clips: ${skipped.join(', ')}`);

  // Clips first, on one track: what is set on them next needs their ids.
  const placed = r.clips.filter((c) => asset(c.file) && c.seconds >= 0.04);
  // What a clip shows of its file, never past the file's end: the phone and the PC measure a file a
  // hair differently, and thousandths are rounded. The clip keeps its length on the timeline (so no
  // black frame before the next one); its speed takes up the difference.
  const shows = placed.map((c) => {
    const a = asset(c.file)!;
    const from = c.photo ? 0 : Math.min(r3(c.from), Math.max(0, r3(a.duration - 0.05)));
    const want = c.seconds * c.speed;
    const left = c.photo || !(a.duration > 0) ? Infinity : a.duration - from;
    const source = Math.max(0.04, Math.min(r3(want), Math.floor(left * 1000) / 1000));
    const speed = c.photo ? 1 : Math.min(c.speed, Math.floor((left / r3(c.seconds)) * 1e5) / 1e5);
    return { from, source, speed: Math.max(0.1, speed) };
  });
  // At normal speed a fast clip is longer than its place: put apart now, set right below.
  let park = 0;
  const parked = placed.map((c, i) => {
    const at = park;
    park += Math.ceil(Math.max(c.seconds, shows[i]!.source)) + 1;
    return at;
  });
  const added = studio.edit(
    project.id,
    placed.map((c, i) => ({ op: 'add_media' as const, assetId: asset(c.file)!.id, trackName: 'Phone clips', start: parked[i]!, ...(c.photo ? {} : { in: shows[i]!.from }), duration: shows[i]!.source, fit: c.fill ? ('cover' as const) : ('contain' as const), volume: c.volume })),
  ).project;
  const track = added.tracks.find((t) => t.name === 'Phone clips')!;
  const ids = [...track.clips].sort((a, b) => a.start - b.start).map((c) => c.id);
  const ops: EditOp[] = [];
  placed.forEach((c, i) => {
    if (shows[i]!.speed !== 1 && !c.photo) ops.push({ op: 'set', clip: ids[i]!, speed: shows[i]!.speed });
    ops.push({ op: 'trim', clip: ids[i]!, duration: r3(c.seconds) });
  });
  placed.forEach((c, i) => ops.push({ op: 'move', clip: ids[i]!, start: r3(c.start) }));
  placed.forEach((c, i) => {
    const before = i > 0 ? JOIN[placed[i - 1]!.join] : undefined;
    const look = LOOK[c.look];
    const keys = moves(c.keys);
    if (before || look || keys) ops.push({ op: 'set', clip: ids[i]!, ...(before ? { transition: { kind: before, seconds: 0.4 } } : {}), ...(look ? { color: { ...LOOKS[look] } } : {}), ...(keys ? { keys } : {}) } as EditOp);
  });

  // The phone measures letters against the shorter side, Studio against the height.
  const size = (n: number) => Math.min(40, Math.max(1, r3((n * Math.min(width, height)) / height)));
  for (const t of r.texts)
    if (t.seconds >= 0.04)
      ops.push({
        op: 'add_text',
        text: t.text,
        start: r3(t.start),
        duration: r3(t.seconds),
        animIn: WORDS[t.move] ?? 'fade',
        animOut: t.move === 'none' ? 'none' : 'fade',
        transform: { y: t.y },
        style: { font: FONT[t.font] ?? 'Outfit', sizePct: size(t.size), weight: ['Anton', 'Bebas', 'Serif'].includes(t.font) ? 'normal' : 'bold', color: t.color.toUpperCase(), box: t.box, ...(t.box && t.color.toLowerCase() === '#050506' ? { boxColor: '#FFFFFFEB' } : {}) },
      });
  const lines = (r.captions?.lines ?? []).flatMap((l) => {
    const words = l.words.filter((w) => w.end > w.start).map((w) => ({ text: w.text, start: r3(w.start), end: r3(w.end) }));
    return words.length ? [{ text: words.map((w) => w.text).join(' ').slice(0, 300), start: words[0]!.start, end: words.at(-1)!.end, words }] : [];
  });
  if (r.captions && lines.length) {
    const s = CAPTION[r.captions.style] ?? CAPTION.clean!;
    ops.push({ op: 'add_captions', lines, replace: true, highlight: s.highlight, transform: { y: r.captions.y }, animIn: r.captions.style === 'one' ? 'pop' : 'none', style: { font: s.font, sizePct: size(s.size), weight: ['Anton', 'Instrument Serif'].includes(s.font) ? 'normal' : 'bold', color: s.color, uppercase: s.upper, box: s.box, outline: s.outline } });
  }
  const total = Math.max(...placed.map((c) => c.start + c.seconds));
  const song = r.music && asset(r.music.file);
  if (r.music && song) {
    const part = Math.max(0.5, r.music.length - r.music.from);
    // The song again from its start when the video is longer, as on the phone.
    for (let at = 0; at < total - 0.05; at += part) ops.push({ op: 'add_audio', assetId: song.id, trackName: 'Music', start: r3(at), in: r3(r.music.from), duration: r3(Math.min(part, total - at)), volume: r.music.volume, duck: r.music.duck ? -10 : null });
  }
  for (const s of r.sounds) {
    const a = asset(s.file);
    if (a) ops.push({ op: 'add_audio', assetId: a.id, trackName: 'Effects', start: r3(s.at), volume: s.volume });
  }
  const done = studio.edit(project.id, ops).project;
  // It fades out at the end, as on the phone.
  const last = done.tracks.find((t) => t.name === 'Music')?.clips.at(-1);
  return last ? studio.edit(project.id, [{ op: 'set', clip: last.id, fadeOut: Math.min(1.5, total / 4) }]).project : done;
}

/** The phone's movement (seconds, zoom, x, y, turn, …) as Studio's keyframes. */
function moves(flat: number[]): Partial<Record<'scale' | 'x' | 'y' | 'rotation', Array<{ at: number; value: number; ease: 'linear' }>>> | null {
  const n = Math.floor(flat.length / 8);
  if (n < 2) return null;
  // At most 300 keyframes a property in Studio.
  const step = Math.ceil(n / 290);
  const rows = Array.from({ length: n }, (_, i) => flat.slice(i * 8, i * 8 + 8)).filter((_, i) => i % step === 0 || i === n - 1);
  const list = (col: number, add = 0) => (rows.some((k) => Math.abs(k[col]! - (col === 1 ? 1 : 0)) > 0.001) ? rows.map((k) => ({ at: Math.max(0, r3(k[0]!)), value: k[col]! + add, ease: 'linear' as const })) : null);
  const [scale, x, y, rotation] = [list(1), list(2, 0.5), list(3, 0.5), list(4)];
  return { ...(scale ? { scale } : {}), ...(x ? { x } : {}), ...(y ? { y } : {}), ...(rotation ? { rotation } : {}) };
}
