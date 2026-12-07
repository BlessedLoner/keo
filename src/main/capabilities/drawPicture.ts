import fs from 'node:fs';
import { z } from 'zod';
import { lineArtPlan, type Gray } from '../desktop/lineArt';
import { brushPlan, colourMap, paletteImage, strokeWidth, swatchBoxes, type Rgb } from '../desktop/colourPlan';
import { allowCheck, bringToFront, FRESH_TARGET_NOTE, Target, targetLabel, type CapabilityDeps } from './builtins';
import { CapabilityError, defineCapability, type AnyCapability } from './types';

const DRAWING_APPS = /^(mspaint|paint|paintdotnet|paint\.net|krita|gimp.*|inkscape|clipstudiopaint|artrage|sketchbook|fresh ?paint|whiteboard|ms-whiteboard.*)$/i;

export type DrawStyle = 'realistic' | 'illustration' | 'simple';

/** The drawing to trace, made fresh for the subject (or from the user's reference picture). */
export function lineArtPrompt(subject: string, style: DrawStyle, fromReference = false, colour = false): string {
  const what = fromReference ? `this picture${subject ? ` (${subject})` : ''}` : subject;
  const verb = fromReference ? 'Redraw' : 'Draw';
  if (colour) {
    return [
      `${verb} ${what} as a beautiful full-colour illustration by a master illustrator: ${style === 'simple' ? 'simple, bold shapes' : 'true-to-life proportions and rich, natural colours'}.`,
      fromReference ? 'Keep it faithful to the picture: the same subject, pose, proportions, details and colours.' : '',
      'Every shape has a clean, continuous, closed BLACK outline, and every area between the outlines is one flat colour (light and shadow are separate flat areas of a lighter and a darker tone, each with its own outline).',
      'No gradients, no textures, no fine hatching, no text, no border. Plain white background.',
      'The whole subject is visible and centred, with white space around it.',
    ]
      .filter(Boolean)
      .join(' ');
  }
  const look =
    style === 'realistic'
      ? `${verb} ${what} as a realistic, detailed pencil drawing by a master artist: true-to-life anatomy and proportions, confident contour lines, fine texture strokes (fur, hair, fabric, wood, skin creases as the subject needs), and line hatching and cross-hatching for shadows and form so it looks three-dimensional and alive.`
      : style === 'illustration'
        ? `${verb} ${what} as a polished ink illustration by a professional illustrator: clean confident lines, accurate proportions, expressive details, some hatching for depth.`
        : `${verb} ${what} as a clean, simple line drawing: bold outlines and only the important inner lines.`;
  return [
    look,
    fromReference ? 'Keep it faithful to the picture: the same subject, pose, proportions and details.' : '',
    'Drawn ONLY with thin black ink or pencil lines on plain white paper: no grey wash, no solid black areas, no colour, no smudging, no text, no signature, no border.',
    'The whole subject is visible and centred, with white space around it.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** The picture to trace: its brightness, and its colours when colouring in. */
export interface ArtPicture {
  gray: Gray;
  rgba: { width: number; height: number; data: Uint8Array } | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Strokes keep this far inside the canvas edge: Paint has resize handles on the edges and corners,
 * and a stroke that starts on one drags it instead (the canvas shrinks and the picture is cut off).
 */
const EDGE = 12;
/** The longest a drawing may take; the colour detail fits itself into it. */
const DRAW_LIMIT_MS = 20 * 60_000;

/**
 * Draws a real picture of anything in a drawing app (Paint and the like): Keo first makes an
 * artist's drawing of the subject, turns its lines into pen strokes and draws them with the mouse —
 * like tracing — then, in colour, fills each closed area like a painter with a palette.
 */
/**
 * Whether there is still time to paint colour detail: the ink still to come (at the speed this
 * computer has been drawing) plus the clean-up must fit in what is left of the time limit.
 */
export function timeForColour(o: { elapsedMs: number; drawnPoints: number; drawMs: number; outlinePoints: number; limitMs?: number }): boolean {
  const msPerPoint = o.drawnPoints > 300 ? o.drawMs / o.drawnPoints : 8;
  return o.elapsedMs + msPerPoint * o.outlinePoints * 1.3 + 60_000 < (o.limitMs ?? DRAW_LIMIT_MS) - 60_000;
}

export function drawPictureCapabilities(
  d: CapabilityDeps & {
    lineArt?: {
      make: (prompt: string, signal: AbortSignal, reference?: string) => Promise<ArtPicture>;
      unavailable: () => string | null;
      /** Saves the palette strip as a PNG file (for the clipboard); its path. */
      paletteFile?: (img: { width: number; height: number; data: Uint8Array }) => string;
      /** A screenshot (PNG) as brightness, to measure the brush. */
      grayOf?: (png: Buffer) => Gray | null;
    };
  },
): AnyCapability[] {
  const draw = defineCapability({
    id: 'desktop.draw_picture',
    version: '1.1.0',
    title: 'Draw a picture in a drawing app',
    description:
      'Draw a real, lifelike picture of anything (an animal, a person, a car, a house, a scene, the user’s own idea) in a drawing app such as Paint, like a master artist: Keo makes an artist’s drawing of `subject` (or of the user’s own picture, `reference`), turns its lines into smooth pen strokes and draws them on the canvas with the mouse. With `colour: true` (Paint) it then colours it in like a painter: it puts a small palette in the corner of the canvas, picks each colour with the colour picker and fills each closed area with the fill tool, then removes the palette. Style "realistic" (default: lifelike pencil drawing with texture and shading), "illustration" (polished ink illustration) or "simple" (clean outlines, fastest). Put every detail the user wants into `subject` (pose, view, breed, mood, setting). Prefer this over desktop__draw for any picture of a thing — desktop__draw is for simple shapes and lines. Give `area`, the canvas box [x, y, w, h] from desktop__inspect_window (window coordinates; Paint at 100% zoom with the whole canvas visible), and pick the pencil (thin lines look best) and black first with desktop__invoke_element. Uses a picture from the user’s picture allowance; a drawing takes a few minutes. One call draws the whole picture: never call it again on the same canvas (that draws a second picture over the first); for a different picture, start a new canvas first.' +
      FRESH_TARGET_NOTE,
    input: z
      .object({
        target: Target,
        area: z.object({ x: z.number().int().min(0).max(10000), y: z.number().int().min(0).max(10000), w: z.number().int().min(40).max(10000), h: z.number().int().min(40).max(10000) }).strict(),
        subject: z.string().trim().min(2).max(1500).describe('What to draw, with every detail the user asked for, e.g. "a golden retriever sitting on grass, three-quarter view, happy"'),
        style: z.enum(['realistic', 'illustration', 'simple']).default('realistic'),
        colour: z.boolean().default(false).describe('Colour it in (Paint): when the user asks for colour, or a coloured/painted picture'),
        reference: z.string().min(3).max(1000).optional().describe('A picture file on this PC to draw from (the user’s photo, sketch or reference)'),
      })
      .strict(),
    output: z.object({ strokes: z.number(), points: z.number(), method: z.enum(['mouse', 'direct']), coloured: z.object({ colours: z.number(), areas: z.number(), short: z.boolean().optional(), brush: z.number().optional() }).nullable(), slowBatches: z.number().optional(), note: z.string().nullable() }),
    risk: 'high',
    autonomy: (i) => (DRAWING_APPS.test(i.target.processName.replace(/\.exe$/i, '')) ? { tier: 'important' } : { tier: 'always_ask', reason: 'Dragging in an app that is not a drawing app can move or select things.' }),
    approval: 'always',
    permissions: ['desktop.control'],
    consequential: true,
    idempotent: false,
    timeoutMs: DRAW_LIMIT_MS,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Every point is checked to be inside the window and not covered by another window; areas are filled only where Keo’s own copy of the lines shows them closed. Look at the canvas to check the picture.',
    unavailableReason: () => (d.lineArt ? d.lineArt.unavailable() : 'Drawing pictures is not available here.'),
    precheck: (i, s) => {
      if (i.reference && !fs.existsSync(i.reference)) return `${i.reference} does not exist.`;
      return allowCheck(i.target, s);
    },
    preview: (i) => ({
      summary: `Draw ${i.subject}${i.colour ? ' in colour' : ''} in ${i.target.processName}`,
      target: targetLabel(i.target),
      consequences: [
        i.reference ? `Keo redraws ${i.reference} as an artist’s drawing (uses one picture from your allowance; the picture is sent to the picture service), then traces it on the canvas with the mouse.` : 'Keo makes an artist’s drawing of it (uses one picture from your allowance), then traces it on the canvas with the mouse.',
        ...(i.colour ? ['Then it colours it in: a small palette is pasted in the corner of the canvas (your clipboard is replaced), each area is filled, and the palette is removed.'] : []),
      ],
      dataExport: null,
    }),
    auditView: (i) => ({ target: i.target, area: i.area, style: i.style, colour: i.colour, chars: i.subject.length }),
    async execute(i, ctx) {
      const b = d.desktop.backend;
      if (!b.draw) throw new CapabilityError('unsupported', 'Drawing is not available on this computer.', { dispatched: 'no' });
      if (!d.lineArt) throw new CapabilityError('unavailable', 'Drawing pictures is not available here.', { dispatched: 'no' });
      const started = Date.now();
      let art: ArtPicture;
      try {
        art = await d.lineArt.make(lineArtPrompt(i.subject, i.style, !!i.reference, i.colour), ctx.signal, i.reference);
      } catch (e) {
        // Nothing was drawn: say why plainly (do not fall back to a crude drawing point by point).
        throw new CapabilityError('picture_failed', `Keo could not make the drawing to trace (${e instanceof Error ? e.message.slice(0, 160) : String(e)}). Nothing was drawn. Tell the user; don't draw it by hand instead.`, { dispatched: 'no' });
      }
      // Colour pictures have black outlines and coloured areas: only near-black is a line.
      const plan = lineArtPlan(art.gray, { aspect: (i.area.w - 2 * EDGE) / (i.area.h - 2 * EDGE), maxPoints: i.style === 'simple' ? 4000 : 16000, ...(i.colour ? { threshold: 70, outlineSolids: true } : {}) });
      const strokes = plan.strokes;
      if (!strokes.length) throw new CapabilityError('empty_drawing', 'The drawing came out empty. Try again, maybe with a simpler subject.', { dispatched: 'no' });
      await bringToFront(d, i.target, ctx.settings);
      const w = await b.info(i.target.hwnd);
      if (!w) throw new CapabilityError('target_gone', 'The window is gone.', { dispatched: 'no' });
      if (i.area.x + i.area.w > w.width || i.area.y + i.area.h > w.height) throw new CapabilityError('outside_client_area', `The area does not fit in the window (${w.width}×${w.height}). Inspect the window again.`, { dispatched: 'no' });
      const toScreen = (px: number, py: number): [number, number] => [w.x + i.area.x + EDGE + (px / 1000) * (i.area.w - 2 * EDGE - 1), w.y + i.area.y + EDGE + (py / 1000) * (i.area.h - 2 * EDGE - 1)];
      // Strokes in batches of a few hundred points, so Stop works between them.
      let points = 0;
      let method: 'mouse' | 'direct' = 'mouse';
      // How fast this computer draws (busy computers are much slower), to keep within the time limit.
      let drawnPoints = 0;
      let drawMs = 0;
      // A batch that runs past its wait on a busy computer is still being drawn by the helper: wait for
      // it to finish, then carry on instead of giving up the rest of the picture, a few times.
      let slowBatches = 0;
      /** Draws the strokes; with `keepGoing`, stops early (returning false) once it says no. */
      const drawAll = async (list: Array<Array<[number, number]>>, keepGoing?: () => boolean): Promise<boolean> => {
        for (let k = 0; k < list.length; ) {
          if (ctx.signal.aborted) throw new CapabilityError('cancelled', 'Stopped while drawing.', { dispatched: 'yes' });
          if (keepGoing && !keepGoing()) return false;
          const batch: Array<Array<[number, number]>> = [];
          let n = 0;
          while (k < list.length && (n < 400 || !batch.length)) {
            const st = list[k++]!;
            batch.push(st);
            n += st.length;
          }
          const t0 = Date.now();
          let r: { points: number; method: 'mouse' | 'direct' };
          try {
            r = await b.draw!(i.target.hwnd, batch);
          } catch (e) {
            if (!(e instanceof CapabilityError && e.code === 'timeout') || ++slowBatches > 3) throw e;
            // Wait for it to really finish: picking the next colour while it is still drawing would
            // turn the rest of its strokes into colour-picker clicks (lost strokes, wrong colours).
            await b.inputIdle?.(240_000);
            r = { points: n, method };
          }
          drawMs += Date.now() - t0;
          drawnPoints += n;
          points += r.points;
          method = r.method;
        }
        return true;
      };
      const outlines = strokes.map((st) => {
        const pts: Array<[number, number]> = [];
        for (let j = 0; j + 1 < st.length; j += 2) pts.push(toScreen(st[j]!, st[j + 1]!));
        return pts;
      });
      // Colour detail may run only while there is still time for the ink and the clean-up after it.
      const outlinePoints = outlines.reduce((n, st) => n + st.length, 0);
      const mayColour = () => timeForColour({ elapsedMs: Date.now() - started, drawnPoints, drawMs, outlinePoints });
      if (!i.colour) {
        await drawAll(outlines);
        return { strokes: strokes.length, points, method, coloured: null, note: null };
      }
      // In colour, like a painter: the colour is blocked in first, then the ink goes on top.
      let coloured: { colours: number; areas: number; short?: boolean; brush?: number } | null = null;
      let note: string | null = null;
      try {
        coloured = await paintColour(i, ctx.signal, plan.toPicture, art, w, drawAll, async () => void (await drawAll(outlines)), mayColour);
      } catch (e) {
        if (e instanceof CapabilityError && e.code === 'cancelled') throw e;
        note = `Colouring stopped before it finished (${e instanceof Error ? e.message.slice(0, 200) : String(e)}), so some areas may be left white; the outlines were drawn on top. Tell the user plainly; do not draw again or colour it by hand.`;
        await drawAll(outlines);
      }
      const finished = coloured?.short
        ? 'Finished: inked and coloured, but this computer was drawing slowly, so some colour detail was left out to finish in time. Tell the user that plainly. Do not draw it again or change it unless the user asks.'
        : 'Finished: coloured and inked. Do not draw it again or change it unless the user asks.';
      return { strokes: strokes.length, points, method, coloured, note: note ?? finished, ...(slowBatches ? { slowBatches } : {}) };
    },
    async verify(_i, o) {
      return { verified: null, detail: `${o.strokes} strokes traced${o.coloured ? `, ${o.coloured.areas} colour strokes in ${o.coloured.colours} colours` : ''}. Look at the canvas to check the picture.${o.note ? ` ${o.note}` : ''}` };
    },
  });

  /**
   * Paints the colour in Paint before the ink: a small palette pasted in the corner of the canvas,
   * each colour picked from it with the colour picker and laid down row by row with the pencil
   * (no closed shapes needed, nothing can flood), then black for the outlines (`ink`), then the
   * palette is painted over with paper white.
   */
  async function paintColour(
    i: { target: { hwnd: string; processName: string }; area: { x: number; y: number; w: number; h: number } },
    signal: AbortSignal,
    toPicture: (ux: number, uy: number) => [number, number],
    art: ArtPicture,
    win: { x: number; y: number },
    drawAll: (list: Array<Array<[number, number]>>, keepGoing?: () => boolean) => Promise<boolean>,
    ink: () => Promise<void>,
    mayColour: () => boolean = () => true,
  ): Promise<{ colours: number; areas: number; short?: boolean; brush?: number }> {
    const b = d.desktop.backend;
    if (!art.rgba) throw new Error('the coloured picture could not be read');
    if (!b.setClipboardFiles || !d.lineArt?.paletteFile) throw new Error('pasting a palette is not available here');
    const cw = i.area.w;
    const ch = i.area.h;
    const rgba = art.rgba;
    const sample = (x: number, y: number): Rgb | null => {
      // The palette's corner (and the brush test) stays clear of paint, and so do the canvas edges (see EDGE).
      if (y < 40 && x < 320) return null;
      if (x < EDGE || y < EDGE || x > cw - 1 - EDGE || y > ch - 1 - EDGE) return null;
      const [px, py] = toPicture(((x - EDGE) / (cw - 2 * EDGE - 1)) * 1000, ((y - EDGE) / (ch - 2 * EDGE - 1)) * 1000);
      const ix = Math.round(px);
      const iy = Math.round(py);
      if (ix < 0 || iy < 0 || ix >= rgba.width || iy >= rgba.height) return null;
      const k = (iy * rgba.width + ix) * 4;
      return [rgba.data[k]!, rgba.data[k + 1]!, rgba.data[k + 2]!];
    };
    const { colours: paints, label } = colourMap(cw, ch, sample, 10);
    if (!paints.length) {
      await ink();
      return { colours: 0, areas: 0 };
    }
    // Paint's tools, from its own controls.
    const snap = await b.uiaSnapshot(i.target.hwnd, { maxNodes: 900, maxDepth: 40, budgetMs: 6000 });
    const tool = (re: RegExp, role?: RegExp) => snap.nodes.find((n) => re.test(n.name) && (!role || role.test(n.role)) && (n.w ?? 0) > 0 && !n.offscreen);
    const picker = tool(/^colou?r picker$/i);
    const pencil = tool(/^pencil$/i);
    const sizer = tool(/^size$/i, /slider/i);
    if (!picker || !pencil) throw new Error('Paint’s colour picker or pencil was not found');
    const press = async (n: { rid: string; name: string }) => {
      if (signal.aborted) throw new CapabilityError('cancelled', 'Stopped while colouring.', { dispatched: 'yes' });
      try {
        await b.uiaAct(i.target.hwnd, n.rid, 'invoke');
      } catch {
        await b.uiaAct(i.target.hwnd, n.rid, 'select').catch(() => {
          throw new Error(`Paint’s ${n.name} tool could not be selected`);
        });
      }
      await sleep(250);
    };
    const onCanvas = (x: number, y: number): [number, number] => [win.x + i.area.x + x, win.y + i.area.y + y];
    const click = async ([x, y]: [number, number], pause = 200, what = 'the canvas') => {
      if (signal.aborted) throw new CapabilityError('cancelled', 'Stopped while colouring.', { dispatched: 'yes' });
      try {
        await b.clickScreen(i.target.hwnd, Math.round(x), Math.round(y));
      } catch (e) {
        throw new Error(`clicking ${what} did not work (${e instanceof Error ? e.message.slice(0, 120) : String(e)})`, { cause: e });
      }
      await sleep(pause);
    };
    // 1. The palette strip (the colours, then black for the ink), pasted into the top-left corner.
    const colours: Rgb[] = [...paints, [0, 0, 0]];
    const file = d.lineArt.paletteFile(paletteImage(colours));
    // Once more after a moment if the clipboard was busy or slow the first time.
    await b.setClipboardFiles(file, true).catch(async () => {
      await sleep(1500);
      await b.setClipboardFiles!(file, true);
    });
    await b.keys(i.target.hwnd, [0x11], 0x56); // Ctrl+V
    await sleep(900);
    await click(onCanvas(cw - 3 * EDGE, ch - 4), 400, 'the canvas to place the palette');
    const swatches = swatchBoxes(colours.length, 12, 5, [0, 0]);
    const stripEnd = colours.length * 17;
    const pick = async (k: number) => {
      const s = swatches[k]!;
      await press(picker);
      await click(onCanvas(s.x + s.w / 2, s.y + s.h / 2), 250, 'a palette colour');
      await press(pencil);
    };
    // 2. The brush, like an artist trying it on the corner of the paper: set a size, draw a short
    //    test line in black, look at it, and paint with the width it really has.
    const trial = { x: stripEnd + 12, y: 12 };
    const testLine = async (): Promise<number> => {
      await drawAll([[onCanvas(trial.x, trial.y), onCanvas(trial.x + 30, trial.y)]]);
      if (!d.lineArt?.grayOf || !b.screenshot) return 1;
      const [sx, sy] = onCanvas(trial.x - 2, 0);
      const png = await b.screenshot({ x: Math.round(sx), y: Math.round(sy), width: 36, height: 30 }).catch(() => null);
      const g = png ? d.lineArt.grayOf(png) : null;
      return g ? Math.max(1, strokeWidth(g)) : 1;
    };
    const setSize = async (keys: number[]) => {
      if (!sizer) return;
      await b.uiaAct(i.target.hwnd, sizer.rid, 'focus').catch(() => undefined);
      for (const k of keys) await b.keys(i.target.hwnd, [], k).catch(() => undefined);
      await sleep(200);
    };
    const HOME = 0x24;
    const UP = 0x26;
    await pick(colours.length - 1);
    await setSize([HOME, UP, UP, UP, UP, UP, UP]);
    let brush = await testLine();
    if (brush < 4) {
      await setSize([UP, UP, UP, UP, UP, UP]);
      brush = await testLine();
    }
    brush = Math.max(1, Math.min(brush, 16));
    // 3. Each colour: the inside with the brush, back and forth.
    const plans = paints.map((_, c) => brushPlan(label, cw, ch, c, brush));
    let areas = 0;
    // When time runs short (a slow, busy computer), the rest of the colour is left out so the ink and
    // the clean-up are always done: a finished picture with less detail, never one cut off half-way.
    let short = false;
    for (let c = 0; c < paints.length && !short; c++) {
      if (!plans[c]!.fill.length) continue;
      if (!mayColour()) short = true;
      else {
        await pick(c);
        short = !(await drawAll(plans[c]!.fill.map((st) => st.map(([x, y]) => onCanvas(x, y))), mayColour));
        areas += plans[c]!.fill.length;
      }
    }
    // 4. A fine pencil for the edges the brush could not reach, then the ink on top.
    await setSize([HOME]);
    for (let c = 0; c < paints.length && !short; c++) {
      if (!plans[c]!.edges.length) continue;
      if (!mayColour()) short = true;
      else {
        await pick(c);
        short = !(await drawAll(plans[c]!.edges.map((st) => st.map(([x, y]) => onCanvas(x, y))), mayColour));
        areas += plans[c]!.edges.length;
      }
    }
    await pick(colours.length - 1);
    await ink();
    // 5. The palette and the test lines go: paper white over that corner.
    await press(picker);
    await click(onCanvas(cw - 3 * EDGE, ch - 4), 250, 'the paper');
    await press(pencil);
    const corner: Array<Array<[number, number]>> = [];
    // Each row starts at its right end and goes left, so the press never lands on a resize handle
    // (the corner one at the left, or the one in the middle of the top edge).
    let right = Math.min(cw - 1 - EDGE, trial.x + 48);
    if (Math.abs(right - cw / 2) < 2 * EDGE) right = Math.min(cw - 1 - EDGE, Math.round(cw / 2 + 2 * EDGE));
    for (let y = 0; y <= Math.min(ch - 1, trial.y + 20); y++) corner.push([onCanvas(right, y), onCanvas(0, y)]);
    await drawAll(corner);
    return { colours: paints.length, areas, brush, ...(short ? { short } : {}) };
  }

  return [draw] as AnyCapability[];
}
