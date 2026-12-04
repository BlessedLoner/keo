import fs from 'node:fs';
import { z } from 'zod';
import { lineArtStrokes, type Gray } from '../desktop/lineArt';
import { allowCheck, bringToFront, FRESH_TARGET_NOTE, Target, targetLabel, type CapabilityDeps } from './builtins';
import { CapabilityError, defineCapability, type AnyCapability } from './types';

const DRAWING_APPS = /^(mspaint|paint|paintdotnet|paint\.net|krita|gimp.*|inkscape|clipstudiopaint|artrage|sketchbook|fresh ?paint|whiteboard|ms-whiteboard.*)$/i;

export type DrawStyle = 'realistic' | 'illustration' | 'simple';

/** The drawing to trace, made fresh for the subject (or from the user's reference picture). */
export function lineArtPrompt(subject: string, style: DrawStyle, fromReference = false): string {
  const what = fromReference ? `this picture${subject ? ` (${subject})` : ''}` : subject;
  const look =
    style === 'realistic'
      ? `${fromReference ? 'Redraw' : 'Draw'} ${what} as a realistic, detailed pencil drawing by a master artist: true-to-life anatomy and proportions, confident contour lines, fine texture strokes (fur, hair, fabric, wood, skin creases as the subject needs), and line hatching and cross-hatching for shadows and form so it looks three-dimensional and alive.`
      : style === 'illustration'
        ? `${fromReference ? 'Redraw' : 'Draw'} ${what} as a polished ink illustration by a professional illustrator: clean confident lines, accurate proportions, expressive details, some hatching for depth.`
        : `${fromReference ? 'Redraw' : 'Draw'} ${what} as a clean, simple line drawing: bold outlines and only the important inner lines.`;
  return [
    look,
    fromReference ? 'Keep it faithful to the picture: the same subject, pose, proportions and details.' : '',
    'Drawn ONLY with thin black ink or pencil lines on plain white paper: no grey wash, no solid black areas, no colour, no smudging, no text, no signature, no border.',
    'The whole subject is visible and centred, with white space around it.',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Draws a real picture of anything in a drawing app (Paint and the like): Keo first makes a clean
 * line drawing of the subject, turns its lines into pen strokes, then draws them with the mouse —
 * like tracing — so it looks like the thing, not like a guess drawn point by point.
 */
export function drawPictureCapabilities(d: CapabilityDeps & { lineArt?: { make: (prompt: string, signal: AbortSignal, reference?: string) => Promise<Gray>; unavailable: () => string | null } }): AnyCapability[] {
  const draw = defineCapability({
    id: 'desktop.draw_picture',
    version: '1.0.0',
    title: 'Draw a picture in a drawing app',
    description:
      'Draw a real, lifelike picture of anything (an animal, a person, a car, a house, a scene, the user’s own idea) in a drawing app such as Paint, like a master artist: Keo makes an artist’s drawing of `subject` (or of the user’s own picture, `reference`), turns its lines into smooth pen strokes and draws them on the canvas with the mouse. Style "realistic" (default: lifelike pencil drawing with texture and shading), "illustration" (polished ink illustration) or "simple" (clean outlines, fastest). Put every detail the user wants into `subject` (pose, view, breed, mood, setting). Prefer this over desktop__draw for any picture of a thing — desktop__draw is for simple shapes and lines. Give `area`, the canvas box [x, y, w, h] from desktop__inspect_window (window coordinates), and pick the pencil (thin lines look best) and black first with desktop__invoke_element. Uses a picture from the user’s picture allowance; a realistic drawing takes a few minutes to draw. One call draws the whole picture: never call it again on the same canvas (that draws a second picture over the first); for a different picture, start a new canvas first.' +
      FRESH_TARGET_NOTE,
    input: z
      .object({
        target: Target,
        area: z.object({ x: z.number().int().min(0).max(10000), y: z.number().int().min(0).max(10000), w: z.number().int().min(40).max(10000), h: z.number().int().min(40).max(10000) }).strict(),
        subject: z.string().trim().min(2).max(500).describe('What to draw, with every detail the user asked for, e.g. "a golden retriever sitting on grass, three-quarter view, happy"'),
        style: z.enum(['realistic', 'illustration', 'simple']).default('realistic'),
        reference: z.string().min(3).max(1000).optional().describe('A picture file on this PC to draw from (the user’s photo, sketch or reference)'),
      })
      .strict(),
    output: z.object({ strokes: z.number(), points: z.number(), method: z.enum(['mouse', 'direct']) }),
    risk: 'high',
    autonomy: (i) => (DRAWING_APPS.test(i.target.processName.replace(/\.exe$/i, '')) ? { tier: 'important' } : { tier: 'always_ask', reason: 'Dragging in an app that is not a drawing app can move or select things.' }),
    approval: 'always',
    permissions: ['desktop.control'],
    consequential: true,
    idempotent: false,
    timeoutMs: 10 * 60_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Every point is checked to be inside the window and not covered by another window; look at the canvas to check the picture.',
    unavailableReason: () => (d.lineArt ? d.lineArt.unavailable() : 'Drawing pictures is not available here.'),
    precheck: (i, s) => {
      if (i.reference && !fs.existsSync(i.reference)) return `${i.reference} does not exist.`;
      return allowCheck(i.target, s);
    },
    preview: (i) => ({
      summary: `Draw ${i.subject} in ${i.target.processName}`,
      target: targetLabel(i.target),
      consequences: [i.reference ? `Keo redraws ${i.reference} as an artist’s drawing (uses one picture from your allowance; the picture is sent to the picture service), then traces it on the canvas with the mouse.` : 'Keo makes an artist’s drawing of it (uses one picture from your allowance), then traces it on the canvas with the mouse.'],
      dataExport: null,
    }),
    auditView: (i) => ({ target: i.target, area: i.area, style: i.style, chars: i.subject.length }),
    async execute(i, ctx) {
      if (!d.desktop.backend.draw) throw new CapabilityError('unsupported', 'Drawing is not available on this computer.', { dispatched: 'no' });
      if (!d.lineArt) throw new CapabilityError('unavailable', 'Drawing pictures is not available here.', { dispatched: 'no' });
      let art: Gray;
      try {
        art = await d.lineArt.make(lineArtPrompt(i.subject, i.style, !!i.reference), ctx.signal, i.reference);
      } catch (e) {
        // Nothing was drawn: say why plainly (do not fall back to a crude drawing point by point).
        throw new CapabilityError('picture_failed', `Keo could not make the line drawing to trace (${e instanceof Error ? e.message.slice(0, 160) : String(e)}). Nothing was drawn. Tell the user; don't draw it by hand instead.`, { dispatched: 'no' });
      }
      const strokes = lineArtStrokes(art, { aspect: i.area.w / i.area.h, maxPoints: i.style === 'simple' ? 4000 : 16000 });
      if (!strokes.length) throw new CapabilityError('empty_drawing', 'The line drawing came out empty. Try again, maybe with a simpler subject.', { dispatched: 'no' });
      await bringToFront(d, i.target, ctx.settings);
      const w = await d.desktop.backend.info(i.target.hwnd);
      if (!w) throw new CapabilityError('target_gone', 'The window is gone.', { dispatched: 'no' });
      if (i.area.x + i.area.w > w.width || i.area.y + i.area.h > w.height) throw new CapabilityError('outside_client_area', `The area does not fit in the window (${w.width}×${w.height}). Inspect the window again.`, { dispatched: 'no' });
      const toScreen = (px: number, py: number): [number, number] => [w.x + i.area.x + (px / 1000) * (i.area.w - 1), w.y + i.area.y + (py / 1000) * (i.area.h - 1)];
      let points = 0;
      let method: 'mouse' | 'direct' = 'mouse';
      // A few hundred points at a time, so Stop works between them.
      for (let k = 0; k < strokes.length; ) {
        if (ctx.signal.aborted) throw new CapabilityError('cancelled', 'Stopped while drawing.', { dispatched: 'yes' });
        const batch: Array<Array<[number, number]>> = [];
        let n = 0;
        while (k < strokes.length && (n < 400 || !batch.length)) {
          const st = strokes[k++]!;
          const pts: Array<[number, number]> = [];
          for (let j = 0; j + 1 < st.length; j += 2) pts.push(toScreen(st[j]!, st[j + 1]!));
          batch.push(pts);
          n += pts.length;
        }
        const r = await d.desktop.backend.draw(i.target.hwnd, batch);
        points += r.points;
        method = r.method;
      }
      return { strokes: strokes.length, points, method };
    },
    async verify(_i, o) {
      return { verified: null, detail: `${o.strokes} strokes traced. Look at the canvas to check the picture.` };
    },
  });
  return [draw] as AnyCapability[];
}
