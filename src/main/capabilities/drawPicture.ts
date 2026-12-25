import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { lineArtPlan, type Gray } from '../desktop/lineArt';
import { blendPlan, brushPlan, patchPlan, colourMap, markSpots, paintMismatch, pencilPaths, troubleSpots, paintOrder, paletteImage, smoothPhoto, strokeWidth, swatchBoxes, type Rgb } from '../desktop/colourPlan';
import { clipStrokes, tileGrid, type Rect } from '../desktop/canvasTiles';
import type { UiaNodeRaw } from '../desktop/backend';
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

/** Keo's look at its own finished painting: how much differed from its plan, what it repainted, what is left. */
const PaintCheckSchema = z.object({
  /** Share of the canvas (%) that was not the colour planned there, before and after the touch-up (-1: not seen). */
  wrongBefore: z.number(),
  wrongAfter: z.number(),
  /** Pixels painted again. */
  fixed: z.number(),
  /** Places where it still differs (canvas pixels). */
  spots: z.array(z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() })),
  /** A copy of the painting with those places marked (Documents\\Keo\\Paintings). */
  markup: z.string().optional(),
  /** Why it could not check or repaint everything. */
  note: z.string().optional(),
});
type PaintCheck = z.infer<typeof PaintCheckSchema>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The whole picture (`w`×`h` pixels) fitted in the drawing area (0–1000 each way, on a canvas
 * area `aspect` wide per high), centred: canvas units → picture pixels.
 */
export function fitWhole(w: number, h: number, aspect: number, margin = 0.01): (ux: number, uy: number) => [number, number] {
  const area = 1000 * (1 - 2 * margin);
  const sx = Math.min(area / w, area / (h * aspect));
  const sy = sx * aspect;
  const ox = 500 - (w * sx) / 2;
  const oy = 500 - (h * sy) / 2;
  return (ux, uy) => [(ux - ox) / sx, (uy - oy) / sy];
}
/**
 * Strokes keep this far inside the canvas edge: Paint has resize handles on the edges and corners,
 * and a stroke that starts on one drags it instead (the canvas shrinks and the picture is cut off).
 */
const EDGE = 12;
/** The longest a drawing may take; the colour detail fits itself into it. */
const DRAW_LIMIT_MS = 120 * 60_000;
/** A fresh canvas is made this big (long side, pixels) for a painting: room for detail. */
const BIG = 800;
/** Strokes keep this far inside the view's edges, and clear of its scroll bars. */
const VIEW_MARGIN = 16;
const SCROLLBAR = 14;

/** The canvas being painted: its size, its sections, and how to bring a section into view. */
interface PaintView {
  cw: number;
  ch: number;
  tiles: Rect[];
  /** Scrolls so the section is in view; the screen position of the canvas's top-left pixel. */
  show(t: Rect): Promise<[number, number]>;
  /** Whether Keo made the canvas bigger. */
  resized: boolean;
  /** Anything the user should know about how the canvas was used. */
  note?: string;
}

/**
 * Draws a real picture of anything in a drawing app (Paint and the like): Keo first makes an
 * artist's drawing of the subject, turns its lines into pen strokes and draws them with the mouse —
 * like tracing — then, in colour, fills each closed area like a painter with a palette.
 */
/**
 * Whether there is still time to paint colour detail: the ink still to come (at the speed this
 * computer has been drawing) plus the clean-up must fit in what is left of the time limit.
 */
export function timeForColour(o: { elapsedMs: number; drawnPoints: number; drawMs: number; outlinePoints: number; limitMs?: number; reserveMs?: number }): boolean {
  const msPerPoint = o.drawnPoints > 300 ? o.drawMs / o.drawnPoints : 8;
  return o.elapsedMs + msPerPoint * o.outlinePoints * 1.3 + 60_000 + (o.reserveMs ?? 0) < (o.limitMs ?? DRAW_LIMIT_MS) - 60_000;
}

export function drawPictureCapabilities(
  d: CapabilityDeps & {
    lineArt?: {
      make: (prompt: string, signal: AbortSignal, reference?: string) => Promise<ArtPicture>;
      /** A picture file read as it is (the user's own photo), at most `size` pixels on the long side. */
      load?: (file: string, size: number) => ArtPicture | null;
      unavailable: () => string | null;
      /** Saves the palette strip as a PNG file (for the clipboard); its path. */
      paletteFile?: (img: { width: number; height: number; data: Uint8Array }) => string;
      /** A screenshot (PNG) as brightness, to measure the brush. */
      grayOf?: (png: Buffer) => Gray | null;
      /** A screenshot (PNG) in colour (RGBA), for Keo to check its own painting. */
      rgbaOf?: (png: Buffer) => { width: number; height: number; data: Uint8Array } | null;
      /** Saves Keo's check of its painting (the spots still wrong marked) for the user; its path. */
      saveCheck?: (img: { width: number; height: number; data: Uint8Array }) => string;
    };
  },
): AnyCapability[] {
  const draw = defineCapability({
    id: 'desktop.draw_picture',
    version: '1.1.0',
    title: 'Draw a picture in a drawing app',
    description:
      'Draw a real, lifelike picture of anything (an animal, a person, a car, a house, a scene, the user’s own idea) in a drawing app such as Paint, like a master artist: Keo makes an artist’s drawing of `subject` (or of the user’s own picture: give its path as `reference` — never open the photo itself in the drawing app; with `colour: true` Keo paints straight from the photo, true to its colours, light and details, with soft blending), turns its lines into smooth pen strokes and draws them on the canvas with the mouse. With `colour: true` (Paint) it then colours it in like a painter: it puts a small palette in the corner of the canvas, picks each colour with the colour picker and fills each closed area with the fill tool, then removes the palette. Style "realistic" (default: lifelike pencil drawing with texture and shading), "illustration" (polished ink illustration) or "simple" (clean outlines, fastest). Put every detail the user wants into `subject` (pose, view, breed, mood, setting). Prefer this over desktop__draw for any picture of a thing — desktop__draw is for simple shapes and lines. Give `area`, the canvas box [x, y, w, h] from desktop__inspect_window (window coordinates; Paint at 100% zoom; with `colour: true` the canvas may be bigger than the view — Keo scrolls it itself, so never zoom out or fit it to the window), and pick the pencil (thin lines look best) and black first with desktop__invoke_element. Uses a picture from the user’s picture allowance (not when painting from the user’s photo in colour); a drawing takes a few minutes (a colour painting up to about 40, from a photo up to about 2 hours). One call draws the whole picture: never call it again on the same canvas (that draws a second picture over the first); for a different picture, start a new canvas first.' +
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
    output: z.object({ strokes: z.number(), points: z.number(), method: z.enum(['mouse', 'direct']), coloured: z.object({ colours: z.number(), areas: z.number(), short: z.boolean().optional(), brush: z.number().optional(), blended: z.number().optional(), check: PaintCheckSchema.optional() }).nullable(), slowBatches: z.number().optional(), note: z.string().nullable() }),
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
        i.reference && i.colour && d.lineArt?.load
          ? `Keo paints it straight from ${i.reference}, true to the photo (nothing is sent anywhere, no picture from your allowance is used).`
          : i.reference ? `Keo redraws ${i.reference} as an artist’s drawing (uses one picture from your allowance; the picture is sent to the picture service), then traces it on the canvas with the mouse.` : 'Keo makes an artist’s drawing of it (uses one picture from your allowance), then traces it on the canvas with the mouse.',
        'While Keo draws, your mouse and keyboard are paused so nothing can spoil the picture. Press Esc at any time to take them back (that stops the drawing).',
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
      // A painting of the user's own photo is painted from the photo itself: its real colours, light
      // and details (even writing) — not a redrawing of it, which would invent its own.
      const fromPhoto = !!(i.colour && i.reference && d.lineArt.load);
      try {
        if (fromPhoto) {
          const photo = d.lineArt.load!(i.reference!, 1200);
          if (!photo || !photo.rgba) throw new Error(`${i.reference} could not be read as a picture`);
          art = photo;
        } else art = await d.lineArt.make(lineArtPrompt(i.subject, i.style, !!i.reference, i.colour), ctx.signal, i.reference);
      } catch (e) {
        // Nothing was drawn: say why plainly (do not fall back to a crude drawing point by point).
        throw new CapabilityError('picture_failed', `Keo could not make the drawing to trace (${e instanceof Error ? e.message.slice(0, 160) : String(e)}). Nothing was drawn. Tell the user; don't draw it by hand instead.`, { dispatched: 'no' });
      }
      // Keo holds the mouse and keyboard while it draws: a nudge of the user's mouse can no longer
      // pull a stroke across the picture. Esc gives them back at once (and stops the drawing).
      const held = { escaped: false, setAside: 0 };
      const holdFor = async (ms: number, fresh = false) => {
        try {
          const r = await b.holdInput!(ms, fresh);
          held.escaped ||= r.escaped;
          held.setAside = r.setAside;
        } catch {
          /* the helper is busy or gone: the hold runs out by itself */
        }
      };
      let renewHold: NodeJS.Timeout | null = null;
      if (b.holdInput) {
        await holdFor(30_000, true);
        renewHold = setInterval(() => void holdFor(30_000), 10_000);
      }
      try {
        await bringToFront(d, i.target, ctx.settings);
        const w = await b.info(i.target.hwnd);
        if (!w) throw new CapabilityError('target_gone', 'The window is gone.', { dispatched: 'no' });
        if (i.area.x + i.area.w > w.width || i.area.y + i.area.h > w.height) throw new CapabilityError('outside_client_area', `The area does not fit in the window (${w.width}×${w.height}). Inspect the window again.`, { dispatched: 'no' });
        // In colour, the canvas first: a fresh one is made bigger for detail (painted section by section).
        let view: PaintView | null = null;
        let viewNote = '';
        if (i.colour) {
          try {
            view = await setupView(i, w, ctx.signal, fromPhoto ? art.gray.width / art.gray.height : undefined);
          } catch (e) {
            if (e instanceof CapabilityError && (e.code === 'cancelled' || e.code === 'paint_zoomed')) throw e;
            viewNote = ` (Keo could not use a bigger canvas: ${e instanceof Error ? e.message.slice(0, 120) : String(e)})`;
            view = null;
          }
        }
        if (view?.note) viewNote = view.note;
        const cw = view ? view.cw : i.area.w;
        const ch = view ? view.ch : i.area.h;
        // Colour pictures have black outlines and coloured areas: only near-black is a line.
        // The photo again at the canvas's size: each canvas pixel gets the photo's averaged colour, not grain.
        if (fromPhoto) art = d.lineArt.load!(i.reference!, Math.max(cw, ch)) ?? art;
        const aspect = (cw - 2 * EDGE) / (ch - 2 * EDGE);
        // From a photo: no outlines (a painting of a photo has none), the colour carries every detail.
        const plan = fromPhoto
          ? { strokes: [] as number[][], toPicture: fitWhole(art.gray.width, art.gray.height, aspect) }
          : lineArtPlan(art.gray, { aspect, maxPoints: i.style === 'simple' ? 4000 : view && view.resized ? 24000 : 16000, ...(i.colour ? { threshold: 70, outlineSolids: true } : {}) });
        const strokes = plan.strokes;
        if (!strokes.length && !fromPhoto) throw new CapabilityError('empty_drawing', 'The drawing came out empty. Try again, maybe with a simpler subject.', { dispatched: 'no' });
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
            if (held.escaped) throw new CapabilityError('cancelled', 'The user pressed Esc to take the mouse and keyboard back, so Keo stopped drawing.', { dispatched: 'yes' });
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
        // The same lines in canvas pixels (for painting).
        const onCanvasLines = strokes.map((st) => {
          const pts: Array<[number, number]> = [];
          for (let j = 0; j + 1 < st.length; j += 2) pts.push([EDGE + (st[j]! / 1000) * (cw - 2 * EDGE - 1), EDGE + (st[j + 1]! / 1000) * (ch - 2 * EDGE - 1)]);
          return pts;
        });
        // Colour detail may run only while there is still time for the ink and the clean-up after it.
        const outlinePoints = outlines.reduce((n, st) => n + st.length, 0);
        const mayColour = (inkStillToDraw: boolean, reserveMs = 0) => timeForColour({ elapsedMs: Date.now() - started, drawnPoints, drawMs, outlinePoints: inkStillToDraw ? outlinePoints : 0, reserveMs });
        if (!i.colour) {
          await drawAll(outlines);
          return { strokes: strokes.length, points, method, coloured: null, note: null };
        }
        // In colour, like an artist: the outlines first (each in the darkest colour beside it, so a
        // face gets brown lines, not black scratches), then the colour inside them (never over
        // them), so nothing is drawn twice.
        let coloured: { colours: number; areas: number; short?: boolean; brush?: number; blended?: number; check?: PaintCheck } | null = null;
        let note: string | null = null;
        const state = { inked: false };
        const paintView: PaintView = view ?? { cw, ch, tiles: [{ x: 0, y: 0, w: cw, h: ch }], show: async () => [w.x + i.area.x, w.y + i.area.y], resized: false };
        try {
          coloured = await paintColour(i, ctx.signal, plan.toPicture, art, paintView, drawAll, onCanvasLines, state, mayColour, () => bringToFront(d, i.target, ctx.settings), fromPhoto);
        } catch (e) {
          if (e instanceof CapabilityError && e.code === 'cancelled') throw e;
          if (!state.inked && !paintView.resized) await drawAll(outlines);
          note = `Colouring stopped before it finished (${e instanceof Error ? e.message.slice(0, 200) : String(e)}), so some areas may be left white${state.inked || !paintView.resized ? '; the outlines are all drawn' : ''}. Tell the user plainly; do not draw again or colour it by hand.`;
        }
        const finished = coloured?.short
          ? 'Finished: inked and coloured, but this computer was drawing slowly, so some colour detail was left out to finish in time. Tell the user that plainly. Do not draw it again or change it unless the user asks.'
          : 'Finished: coloured and inked. Do not draw it again or change it unless the user asks.';
        // What Keo saw when it checked its own painting, said plainly.
        const ck = coloured?.check;
        const checked = !ck
          ? ''
          : ck.wrongBefore < 0
            ? ` ${ck.note ?? 'Keo could not check its painting.'}`
            : ` Keo checked its painting against its plan: ${ck.wrongBefore}% of the canvas differed${ck.fixed ? `, and it repainted ${ck.fixed} pixels` : ''}; ${ck.spots.length ? `${ck.spots.length} spot(s) still differ (${ck.wrongAfter}%)${ck.markup ? `, marked in red on a copy (${ck.markup}), shown to the user` : ''}. Tell the user plainly where, and offer to repaint them` : 'now it matches'}.${ck.note ? ` ${ck.note}` : ''}`;
        const sized = paintView.resized ? ` Keo made the canvas bigger (${cw}×${ch} pixels) for more detail; it may need scrolling (or zooming out) to see it all.` : '';
        return { strokes: strokes.length, points, method, coloured, note: (note ?? finished) + checked + sized + viewNote, ...(slowBatches ? { slowBatches } : {}) };
      } finally {
        if (renewHold) clearInterval(renewHold);
        if (b.holdInput) await holdFor(0);
        if (held.setAside) console.warn("[draw] the user's own input set aside while drawing", held.setAside);
      }
    },
    async verify(_i, o) {
      return { verified: null, detail: `${o.strokes} strokes traced${o.coloured ? `, ${o.coloured.areas} colour strokes in ${o.coloured.colours} colours` : ''}. Look at the canvas to check the picture.${o.note ? ` ${o.note}` : ''}` };
    },
  });

  /** The lines already on the canvas (anything not paper), from screenshots of it; null if it cannot be seen. */
  async function readLines(view: PaintView): Promise<Uint8Array | null> {
    const b = d.desktop.backend;
    if (!b.screenshot || !d.lineArt?.grayOf) return null;
    const { cw, ch } = view;
    const m = new Uint8Array(cw * ch);
    let dark = 0;
    for (const t of view.tiles) {
      const [ox, oy] = await view.show(t);
      const png = await b.screenshot({ x: ox + t.x, y: oy + t.y, width: t.w, height: t.h }).catch(() => null);
      const g = png ? d.lineArt.grayOf(png) : null;
      if (!g || g.width !== t.w || g.height !== t.h) return null;
      for (let y = 0; y < t.h; y++)
        for (let x = 0; x < t.w; x++)
          if (g.data[y * t.w + x]! < 225) {
            m[(t.y + y) * cw + t.x + x] = 1;
            dark++;
          }
    }
    // Mostly dark means it was not the paper (another window in front, or the screen was locked).
    return dark < m.length * 0.5 ? m : null;
  }

  /**
   * Gets Paint's canvas ready for a painting: a fresh, blank canvas is made bigger (BIG pixels on
   * its long side) for more detail, and when the canvas is bigger than the view, it is painted in
   * sections, each scrolled into view (Keo reads where the canvas is after every scroll).
   * Without Paint's controls it falls back to the visible canvas area it was given.
   */
  async function setupView(i: { target: { hwnd: string }; area: { x: number; y: number; w: number; h: number } }, win: { x: number; y: number }, signal: AbortSignal, shape?: number): Promise<PaintView> {
    const b = d.desktop.backend;
    const hwnd = i.target.hwnd;
    const visible: PaintView = {
      cw: i.area.w,
      ch: i.area.h,
      tiles: [{ x: 0, y: 0, w: i.area.w, h: i.area.h }],
      show: async () => [win.x + i.area.x, win.y + i.area.y],
      resized: false,
    };
    if (!b.uiaDescribe || !b.screenshot || !d.lineArt?.grayOf) return visible;
    const snapOf = () => b.uiaSnapshot(hwnd, { maxNodes: 900, maxDepth: 40, budgetMs: 6000 });
    const canvasOf = (nodes: UiaNodeRaw[]) => nodes.find((n) => n.aid === 'image' && (n.w ?? 0) > 0) ?? nodes.find((n) => /\bcanvas\b/i.test(n.name) && /group|pane|image|custom/i.test(n.role) && (n.w ?? 0) > 0);
    // The canvas's own size, from Paint's status bar ("798 × 800px"): the canvas element only covers what is in view.
    const sizeOf = (nodes: UiaNodeRaw[]): { w: number; h: number } | null => {
      for (const n of nodes) {
        const m = /^\s*(\d{1,5})\s*[×x]\s*(\d{1,5})\s*px\s*$/i.exec(n.name);
        if (m) return { w: Number(m[1]), h: Number(m[2]) };
      }
      return null;
    };
    // The view the canvas scrolls in (panes don't list their patterns in the snapshot; Paint names it).
    const viewerOf = (nodes: UiaNodeRaw[], c: UiaNodeRaw): UiaNodeRaw | undefined => {
      for (let p = c.parent, hops = 0; p >= 0 && hops < 8; hops++) {
        const q = nodes[p];
        if (!q) break;
        if ((q.patterns?.includes('scroll') || /^scrollviewer$/i.test(q.aid ?? '')) && (q.w ?? 0) > 0 && q.x !== undefined && q.y !== undefined) return q;
        p = q.parent;
      }
      return undefined;
    };
    let snap = await snapOf();
    // Painting needs Paint at 100% zoom (one canvas pixel per screen pixel): put it back if it was changed.
    const zoomOf = (nodes: UiaNodeRaw[]) => nodes.find((n) => n.aid === 'EditableText' && /zoom/i.test(n.name) && /%/.test(n.value ?? ''));
    const zoomed = (z: UiaNodeRaw | undefined) => !!z && Math.abs(parseFloat((z.value ?? '').replace(',', '.')) - 100) > 0.5;
    let zb = zoomOf(snap.nodes);
    if (zoomed(zb)) {
      const was = zb!.value;
      await b.uiaAct(hwnd, zb!.rid, 'focus').catch(() => undefined);
      await b.uiaAct(hwnd, zb!.rid, 'set_value', '100%');
      await sleep(200);
      await b.keys(hwnd, [], 0x0d); // Enter
      await sleep(900);
      snap = await snapOf();
      zb = zoomOf(snap.nodes);
      if (zoomed(zb)) throw new CapabilityError('paint_zoomed', `Paint is zoomed to ${was}; Keo paints at 100% zoom and could not set it. Set Paint's zoom to 100% (View > Zoom > 100%) and try again.`, { dispatched: 'no' });
    }
    let cv = canvasOf(snap.nodes);
    if (!cv || cv.x === undefined || cv.y === undefined || !cv.w || !cv.h) return visible;
    let size = sizeOf(snap.nodes) ?? { w: cv.w, h: cv.h };
    let viewer = viewerOf(snap.nodes, cv);
    let resized = false;
    // A fresh, blank canvas (all of it in view) is made bigger: more room for detail (the face, the hands).
    // Only when Paint's scrolling is there to reach all of it.
    // With `shape` (a photo's width per height), a blank canvas takes the photo's shape: the whole
    // canvas is picture, none of it wasted.
    const want = shape ? (shape >= 1 ? { w: BIG, h: Math.round(BIG / shape) } : { w: Math.round(BIG * shape), h: BIG }) : { w: Math.round((size.w * BIG) / Math.max(size.w, size.h)), h: Math.round((size.h * BIG) / Math.max(size.w, size.h)) };
    const differs = shape ? Math.abs(want.w - size.w) > 8 || Math.abs(want.h - size.h) > 8 : Math.max(size.w, size.h) < BIG - 40;
    const blank = viewer && differs && cv.w === size.w && cv.h === size.h ? await blankCanvas(win, cv) : null;
    if (differs && !blank) console.warn('[draw] canvas kept its size', JSON.stringify({ viewer: !!viewer, size, cv: [cv.w, cv.h], want, blank }));
    if (blank) {
      if (await resizeCanvas(hwnd, want, signal)) {
        resized = true;
        snap = await snapOf();
        cv = canvasOf(snap.nodes) ?? cv;
        size = sizeOf(snap.nodes) ?? want;
        viewer = viewerOf(snap.nodes, cv) ?? viewer;
      }
    }
    const cw = size.w;
    const ch = size.h;
    const vb = viewer ? { x: viewer.x!, y: viewer.y!, w: viewer.w!, h: viewer.h! } : { x: cv.x!, y: cv.y!, w: cv.w!, h: cv.h! };
    // The part of the view strokes may go in: away from its edges and scroll bars.
    const inner = { x: vb.x + VIEW_MARGIN, y: vb.y + VIEW_MARGIN, w: vb.w - 2 * VIEW_MARGIN - SCROLLBAR, h: vb.h - 2 * VIEW_MARGIN - SCROLLBAR };
    const rid = cv.rid;
    const desc = async () => {
      const n = await b.uiaDescribe!(hwnd, rid);
      if (!n || n.x === undefined || n.y === undefined || !n.w || !n.h) throw new Error('Paint’s canvas could not be found after scrolling');
      return { x: n.x, y: n.y, w: n.w, h: n.h };
    };
    const scrollTo = async (h: number, v: number) => {
      if (signal.aborted) throw new CapabilityError('cancelled', 'Stopped while drawing.', { dispatched: 'yes' });
      await b.uiaAct(hwnd, viewer!.rid, 'scroll_to', `${h.toFixed(2)},${v.toFixed(2)}`);
      await sleep(350);
    };
    const build = async (): Promise<PaintView> => {
      if (cw <= inner.w && ch <= inner.h) {
        if (viewer && resized) await scrollTo(0, 0);
        const r = await desc();
        if (r.w < cw - 1 || r.h < ch - 1) throw new Error('the canvas is not all in view');
        return { cw, ch, tiles: [{ x: 0, y: 0, w: cw, h: ch }], show: async () => [win.x + r.x, win.y + r.y], resized };
      }
      if (!viewer) throw new Error('the canvas is bigger than the view and Paint’s scrolling was not found');
      // Where the canvas's top-left pixel is at the start of the scroll and at the end (there, its far
      // edges are in view: the element only covers the part in view).
      await scrollTo(0, 0);
      const a = await desc();
      const p0: [number, number] = [a.x, a.y];
      await scrollTo(100, 100);
      const z = await desc();
      const p1: [number, number] = [z.x + z.w - cw, z.y + z.h - ch];
      const range: [number, number] = [p0[0] - p1[0], p0[1] - p1[1]];
      if (range[0] < 0 || range[1] < 0 || (range[0] === 0 && cw > inner.w) || (range[1] === 0 && ch > inner.h)) throw new Error('Paint’s scrolling did not move the canvas');
      const tiles = tileGrid(cw, ch, inner.w - 2, inner.h - 2);
      let shown: Rect | null = null;
      let at: [number, number] = p1;
      const show = async (t: Rect): Promise<[number, number]> => {
        if (shown !== t) {
          // Scroll so the section's top-left lands at the top-left of the view (as far as it goes).
          const pct = [0, 1].map((k) => {
            if (range[k]! <= 0) return 0;
            const offset = p0[k]! + (k === 0 ? t.x : t.y) - (k === 0 ? inner.x : inner.y);
            return Math.max(0, Math.min(100, (offset / range[k]!) * 100));
          }) as [number, number];
          await scrollTo(range[0] > 0 ? pct[0] : -1, range[1] > 0 ? pct[1] : -1);
          const o: [number, number] = [p0[0] - (range[0] * pct[0]) / 100, p0[1] - (range[1] * pct[1]) / 100];
          // Check against what is in view: an edge of the canvas inside the view must be where expected.
          const r = await desc();
          const near = (u: number, v: number) => Math.abs(u - v) <= 3;
          const fits =
            (o[0] <= vb.x + 1 || near(r.x, o[0])) &&
            (o[1] <= vb.y + 1 || near(r.y, o[1])) &&
            r.x >= o[0] - 3 &&
            r.y >= o[1] - 3 &&
            r.x + r.w <= o[0] + cw + 3 &&
            r.y + r.h <= o[1] + ch + 3;
          if (!fits) throw new Error('Paint’s view did not scroll where expected');
          at = [Math.round(o[0]), Math.round(o[1])];
          const inView = at[0] + t.x >= inner.x - 2 && at[1] + t.y >= inner.y - 2 && at[0] + t.x + t.w <= inner.x + inner.w + 2 && at[1] + t.y + t.h <= inner.y + inner.h + 2;
          if (!inView) throw new Error('a part of the canvas could not be scrolled into view');
          shown = t;
        }
        return [win.x + at[0], win.y + at[1]];
      };
      return { cw, ch, tiles, show, resized };
    };
    try {
      return await build();
    } catch (e) {
      if ((e instanceof CapabilityError && e.code === 'cancelled') || !resized) throw e;
      // The canvas was made bigger but can't be scrolled around: paint the part that is in view, at its real place.
      if (viewer) await scrollTo(0, 0).catch(() => undefined);
      const r = await desc();
      const w = Math.min(r.w, inner.x + inner.w - r.x);
      const h = Math.min(r.h, inner.y + inner.h - r.y);
      if (w < 100 || h < 100) throw e;
      return {
        cw: w,
        ch: h,
        tiles: [{ x: 0, y: 0, w, h }],
        show: async () => [win.x + r.x, win.y + r.y],
        resized: true,
        note: ` (Keo made the canvas bigger but could not scroll it: ${e instanceof Error ? e.message.slice(0, 100) : String(e)}; it painted the part in view, and the rest stays white.)`,
      };
    }
  }

  /** Whether the visible part of the canvas is plain white paper. */
  async function blankCanvas(win: { x: number; y: number }, cv: UiaNodeRaw): Promise<boolean> {
    const b = d.desktop.backend;
    const w = Math.min(cv.w!, 1200);
    const h = Math.min(cv.h!, 700);
    const png = await b.screenshot!({ x: win.x + cv.x!, y: win.y + cv.y!, width: w, height: h }).catch(() => null);
    const g = png ? d.lineArt!.grayOf!(png) : null;
    if (!g) return false;
    let marks = 0;
    for (const v of g.data) if (v < 240) marks++;
    return marks < g.data.length * 0.001;
  }

  /** Paint's Resize and skew dialog, in pixels, without keeping the proportions. True if it took. */
  async function resizeCanvas(hwnd: string, want: { w: number; h: number }, signal: AbortSignal): Promise<boolean> {
    const b = d.desktop.backend;
    if (signal.aborted) throw new CapabilityError('cancelled', 'Stopped while drawing.', { dispatched: 'yes' });
    const snap = () => b.uiaSnapshot(hwnd, { maxNodes: 900, maxDepth: 40, budgetMs: 6000 });
    let s = await snap();
    const open = s.nodes.find((n) => /^resize and skew$/i.test(n.name) && /button/i.test(n.role));
    if (!open) {
      console.warn('[draw] no Resize and skew button');
      return false;
    }
    await b.uiaAct(hwnd, open.rid, 'invoke');
    await sleep(1200);
    s = await snap();
    const byAid = (aid: string) => s.nodes.find((n) => n.aid === aid);
    const pixels = s.nodes.find((n) => /^pixels$/i.test(n.name) && /radio/i.test(n.role));
    const cancel = () => {
      const c = byAid('CloseButton') ?? s.nodes.find((n) => /^cancel$/i.test(n.name) && /button/i.test(n.role));
      return c ? b.uiaAct(hwnd, c.rid, 'invoke').catch(() => undefined) : b.keys(hwnd, [], 0x1b).catch(() => undefined);
    };
    const hBox = byAid('HorizontalResizeTextBox');
    const vBox = byAid('VerticalResizeTextBox');
    const ok = byAid('PrimaryButton');
    if (!pixels || !hBox || !vBox || !ok) {
      console.warn('[draw] resize dialog not as expected', JSON.stringify({ pixels: !!pixels, hBox: !!hBox, vBox: !!vBox, ok: !!ok }));
      await cancel();
      return false;
    }
    await b.uiaAct(hwnd, pixels.rid, 'select').catch(() => b.uiaAct(hwnd, pixels.rid, 'invoke'));
    await sleep(300);
    // Paint keeps the proportions by default: off, so the width and height can each be set.
    const locked = byAid('MaintainAspectRatioButton');
    if (locked?.toggle === 'on') {
      await b.uiaAct(hwnd, locked.rid, 'toggle').catch(() => b.uiaAct(hwnd, locked.rid, 'invoke').catch(() => undefined));
      await sleep(250);
    }
    // Width and height each as wanted: if Paint keeps the proportions, it changes the other box.
    const setBoth = async () => {
      await b.uiaAct(hwnd, hBox.rid, 'set_value', String(want.w));
      await sleep(250);
      await b.uiaAct(hwnd, vBox.rid, 'set_value', String(want.h));
      await sleep(250);
    };
    await setBoth();
    let h = await b.uiaDescribe(hwnd, hBox.rid);
    if (h?.value && Number(h.value) !== want.w && locked?.toggle !== 'on') {
      const keep = byAid('MaintainAspectRatioButton');
      if (keep) await b.uiaAct(hwnd, keep.rid, 'toggle').catch(() => b.uiaAct(hwnd, keep.rid, 'invoke'));
      await sleep(250);
      await setBoth();
      h = await b.uiaDescribe(hwnd, hBox.rid);
    }
    const v = await b.uiaDescribe(hwnd, vBox.rid);
    if (Number(h?.value) !== want.w || Number(v?.value) !== want.h) {
      console.warn('[draw] resize sizes did not take', JSON.stringify({ want, h: h?.value, v: v?.value, locked: locked?.toggle }));
      await cancel();
      return false;
    }
    await b.uiaAct(hwnd, ok.rid, 'invoke');
    await sleep(1200);
    return true;
  }

  /**
   * Paints the picture in Paint like an artist: a small palette pasted in the corner of the canvas,
   * the outlines with a fine pencil (each in the darkest colour beside it), then each colour picked
   * from the palette with the colour picker and laid down with the pencil at brush size (no closed
   * shapes needed, nothing can flood), never over the outlines, then the palette is painted over
   * with paper white. All in canvas pixels; a canvas bigger than the view is done section by section.
   */
  async function paintColour(
    i: { target: { hwnd: string; processName: string } },
    signal: AbortSignal,
    toPicture: (ux: number, uy: number) => [number, number],
    art: ArtPicture,
    view: PaintView,
    drawAll: (list: Array<Array<[number, number]>>, keepGoing?: () => boolean) => Promise<boolean>,
    /** The outlines, in canvas pixels. */
    outlines: Array<Array<[number, number]>>,
    /** Set once the outlines are on the canvas. */
    state: { inked: boolean },
    mayColour: (inkStillToDraw: boolean, reserveMs?: number) => boolean = () => true,
    /** Brings the drawing app to the front again (if keys may have gone to another window). */
    refocus: () => Promise<unknown> = async () => undefined,
    /** Painting from a photo: soft blending between similar colours, and the palette's corner painted too. */
    blend = false,
  ): Promise<{ colours: number; areas: number; short?: boolean; brush?: number; blended?: number; check?: PaintCheck }> {
    const b = d.desktop.backend;
    if (!art.rgba) throw new Error('the coloured picture could not be read');
    if (!b.setClipboardFiles || !d.lineArt?.paletteFile) throw new Error('pasting a palette is not available here');
    const { cw, ch } = view;
    // From a photo, its grain is smoothed first (edges kept): the tones of a face become clean,
    // even bands like a painter's instead of ragged patches ("melted"), with fewer strokes to paint.
    const rgba = blend ? smoothPhoto(art.rgba) : art.rgba;
    // A big canvas gets more colours: smoother shading on skin and cloth. From a photo, many more:
    // with few colours a face turns into flat patches; with 128 it reads as clear as the photo.
    const NCOL = blend ? 128 : Math.max(cw, ch) > 600 ? 20 : 14;
    // In-between colours for soft blending along the borders of similar tones.
    const MIDS = 12;
    // The palette: the colours, the in-between colours for blending, then black. With many colours the
    // swatches are smaller and go in rows across the top.
    const SW = blend ? 8 : 12;
    const GAP = blend ? 2 : 5;
    const pitch = SW + GAP;
    const slots = NCOL + (blend ? MIDS : 0) + 1;
    const perRow = blend ? Math.max(10, Math.floor((cw - 2 * EDGE - 140) / pitch)) : NCOL + 1;
    const stripW = Math.min(slots, perRow) * pitch;
    const stripH = Math.ceil(slots / perRow) * pitch;
    // The corner with the palette strip, the brush test and plain paper.
    const cornerW = stripW + 102;
    const cornerH = Math.max(40, stripH + 12);
    const sample = (x: number, y: number): Rgb | null => {
      // The palette's corner (and the brush test) stays clear of paint, and so do the canvas edges (see EDGE).
      if (y < cornerH && x < cornerW) return null;
      return photoAt(x, y);
    };
    const photoAt = (x: number, y: number): Rgb | null => {
      if (x < EDGE || y < EDGE || x > cw - 1 - EDGE || y > ch - 1 - EDGE) return null;
      const [px, py] = toPicture(((x - EDGE) / (cw - 2 * EDGE - 1)) * 1000, ((y - EDGE) / (ch - 2 * EDGE - 1)) * 1000);
      const ix = Math.round(px);
      const iy = Math.round(py);
      if (ix < 0 || iy < 0 || ix >= rgba.width || iy >= rgba.height) return null;
      const k = (iy * rgba.width + ix) * 4;
      return [rgba.data[k]!, rgba.data[k + 1]!, rgba.data[k + 2]!];
    };
    /** Draws strokes given in canvas pixels, section by section; false if `keepGoing` stopped it. */
    let reverse = false;
    const drawCanvas = async (list: Array<Array<[number, number]>>, keepGoing?: () => boolean): Promise<boolean> => {
      // Each call goes through the sections the other way round, starting where the last one ended.
      const tiles = reverse ? [...view.tiles].reverse() : view.tiles;
      if (view.tiles.length > 1) reverse = !reverse;
      for (const t of tiles) {
        // One pixel more each way, so no gap is left where two sections meet.
        const parts = view.tiles.length > 1 ? clipStrokes(list, { x: t.x, y: t.y, w: t.w + 1, h: t.h + 1 }) : list;
        if (!parts.length) continue;
        const [ox, oy] = await view.show(t);
        if (!(await drawAll(parts.map((st) => st.map(([x, y]) => [ox + x, oy + y] as [number, number])), keepGoing))) return false;
      }
      return true;
    };
    // The colours of the picture (where each one goes is worked out again once the lines are drawn).
    const first = colourMap(cw, ch, sample, NCOL, undefined, undefined, !blend);
    const paints = first.colours;
    if (!paints.length) {
      await drawCanvas(outlines);
      state.inked = true;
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
    // The corner with the palette is in the first section.
    const corner0 = view.tiles.find((t) => t.x === 0 && t.y === 0) ?? view.tiles[0]!;
    const inCorner = async (x: number, y: number): Promise<[number, number]> => {
      const [ox, oy] = await view.show(corner0);
      return [ox + x, oy + y];
    };
    const click = async ([x, y]: [number, number], pause = 200, what = 'the canvas') => {
      if (signal.aborted) throw new CapabilityError('cancelled', 'Stopped while colouring.', { dispatched: 'yes' });
      try {
        await b.clickScreen(i.target.hwnd, Math.round(x), Math.round(y));
      } catch (e) {
        throw new Error(`clicking ${what} did not work (${e instanceof Error ? e.message.slice(0, 120) : String(e)})`, { cause: e });
      }
      await sleep(pause);
    };
    // Plain paper, always: in the corner, right of the palette and the brush test, above the picture.
    const paper: [number, number] = [Math.min(cw - 1 - EDGE, cornerW - 20), 30];
    // 1. The palette strip (the colours, then black for the ink), pasted into the top-left corner.
    // The in-between colours for soft blending go on a second row of the palette, with the black.
    const soft = blend ? blendPlan(first.label, cw, ch, paints, { maxMids: MIDS, minLength: 8 }) : { mids: [] as Rgb[], lines: [] as Array<Array<Array<[number, number]>>> };
    const colours: Rgb[] = [...paints, ...soft.mids, [0, 0, 0]];
    const file = d.lineArt.paletteFile(paletteImage(colours, SW, GAP, perRow));
    const dropPalette = () => fs.rmSync(file, { force: true });
    // Once more after a moment if the clipboard was busy or slow the first time.
    await b
      .setClipboardFiles(file, true)
      .catch(async () => {
        await sleep(1500);
        await b.setClipboardFiles!(file, true);
      })
      .catch((e: unknown) => {
        dropPalette();
        throw e;
      });
    const swatches = swatchBoxes(colours.length, SW, GAP, [0, 0], perRow);
    // Whether the palette is really on the canvas: its last swatch (black) is dark.
    const paletteSeen = async (): Promise<boolean> => {
      if (!d.lineArt?.grayOf || !b.screenshot) return true;
      const sw = swatches[colours.length - 1]!;
      const [x, y] = await inCorner(sw.x + 2, sw.y + 2);
      const png = await b.screenshot({ x: Math.round(x), y: Math.round(y), width: Math.max(2, sw.w - 4), height: Math.max(2, sw.h - 4) }).catch(() => null);
      const g = png ? d.lineArt.grayOf(png) : null;
      if (!g) return true;
      let dark = 0;
      for (const v of g.data) if (v < 80) dark++;
      return dark > g.data.length * 0.6;
    };
    const paste = async () => {
      await inCorner(0, 0);
      await b.keys(i.target.hwnd, [0x11], 0x56); // Ctrl+V
      await sleep(900);
      await click(await inCorner(...paper), 400, 'the canvas to place the palette');
    };
    try {
      await paste();
      // The keys may have gone to another window (something else came to the front): once more,
      // with the drawing app in front. Never paint on without it: every colour would be paper white.
      if (!(await paletteSeen())) {
        await refocus();
        await sleep(500);
        await b.setClipboardFiles(file, true).catch(() => undefined);
        await paste();
        if (!(await paletteSeen())) throw new Error('the colour palette did not appear on the canvas (another window may have been in front)');
      }
    } finally {
      // It is on the canvas now (or never will be): the picture file is not needed any more.
      dropPalette();
    }
    const pick = async (k: number) => {
      const s = swatches[k]!;
      const at = await inCorner(s.x + s.w / 2, s.y + s.h / 2);
      await press(picker);
      await click(at, 250, 'a palette colour');
      await press(pencil);
    };
    // 2. The brush, like an artist trying it on the corner of the paper: set a size, draw a short
    //    test line in black, look at it, and paint with the width it really has.
    const trial = { x: stripW + 12, y: 12 };
    const testLine = async (): Promise<number> => {
      await drawAll([[await inCorner(trial.x, trial.y), await inCorner(trial.x + 30, trial.y)]]);
      if (!d.lineArt?.grayOf || !b.screenshot) return 0;
      const [sx, sy] = await inCorner(trial.x - 2, 0);
      const png = await b.screenshot({ x: Math.round(sx), y: Math.round(sy), width: 36, height: 30 }).catch(() => null);
      const g = png ? d.lineArt.grayOf(png) : null;
      // 0: the test line could not be seen (another window over it, or the view moved).
      const width = g ? strokeWidth(g) : 0;
      if (width < 3) {
        let dark = 0;
        if (g) for (const v of g.data) if (v < 140) dark++;
        console.warn('[draw] brush test', JSON.stringify({ width, at: [sx, sy], trial, png: !!png, size: g ? [g.width, g.height] : null, dark }));
        if (png && process.env.KEO_DEBUG_DRAW) fs.writeFileSync(path.join(os.tmpdir(), `keo-brushtest-${Date.now()}.png`), png);
      }
      return width;
    };
    const setSize = async (keys: number[]) => {
      if (!sizer) return;
      await b.uiaAct(i.target.hwnd, sizer.rid, 'focus').catch(() => undefined);
      for (const k of keys) await b.keys(i.target.hwnd, [], k).catch(() => undefined);
      await sleep(200);
    };
    const HOME = 0x24;
    const UP = 0x26;
    // A bigger canvas gets a broader brush (the same strokes per area).
    const big = Math.max(cw, ch) > 600;
    await pick(colours.length - 1);
    // From a photo, a fine brush (about 5 px): every small shape of the photo keeps its own colour.
    let brushKeys = [HOME, ...new Array<number>(blend ? 4 : big ? 10 : 6).fill(UP)];
    await setSize(brushKeys);
    let brush = await testLine();
    if (brush < (blend ? 3 : big ? 8 : 4)) {
      brushKeys = [HOME, ...new Array<number>(blend ? 7 : big ? 16 : 12).fill(UP)];
      await setSize(brushKeys);
      brush = await testLine();
    }
    // Not seen at all: judge it from the size chosen (Paint's size steps are about a pixel each)
    // rather than painting a broad brush as if it were a fine pencil.
    if (brush === 0) brush = brushKeys.length;
    brush = Math.max(1, Math.min(brush, blend ? 8 : big ? 24 : 16));
    // 3. The outlines with a fine pencil, each in the darkest colour beside it (black on the coat,
    //    dark brown on a face), so they hold the picture together without black scratches.
    const pencilKeys = [HOME];
    await setSize(pencilKeys);
    const lum = (c: Rgb) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    const byTint = new Map<number, Array<Array<[number, number]>>>();
    for (const st of outlines) {
      let tint = colours.length - 1;
      let dark = Infinity;
      for (const [sx, sy] of st) {
        const [x, y] = [Math.round(sx), Math.round(sy)];
        for (let yy = Math.max(0, y - 3); yy <= Math.min(ch - 1, y + 3); yy++)
          for (let xx = Math.max(0, x - 3); xx <= Math.min(cw - 1, x + 3); xx++) {
            const l = first.label[yy * cw + xx]!;
            if (l >= 0 && lum(paints[l]!) < dark) [dark, tint] = [lum(paints[l]!), l];
          }
      }
      byTint.set(tint, [...(byTint.get(tint) ?? []), st]);
    }
    const drawLines = async () => {
      for (const [k, list] of byTint) {
        await pick(k);
        await drawCanvas(list);
      }
    };
    await drawLines();
    state.inked = true;
    // Keo looks at the lines it drew, pixel for pixel, so the colour never goes over one. (If it
    // cannot see them, it draws them again on top at the end.)
    const lines = await readLines(view);
    const { label } = colourMap(cw, ch, sample, NCOL, lines ?? undefined, paints, !blend);
    // From a photo the end takes longer (blending, the clean-up, the palette's corner painted in):
    // time is kept for it, so the painting is always finished, never cut off.
    const mayPaint = () => mayColour(!lines, blend ? 8 * 60_000 : 0);
    // 4. Each colour, biggest first: the inside with the brush, back and forth (running over the
    //    colours that come after it, so no speck of paper is left between colours).
    const rank = paintOrder(label, paints.length);
    const order = paints.map((_, c) => c).sort((a, b) => rank[a]! - rank[b]!);
    const plans = paints.map((_, c) => brushPlan(label, cw, ch, c, brush, rank));
    let areas = 0;
    // When time runs short (a slow, busy computer), the rest of the colour is left out so the
    // clean-up is always done: a finished picture with less detail, never one cut off half-way.
    let short = false;
    // Each colour is finished before the next one: its brush strokes, then a fine pencil for the
    // edges the brush could not reach (no second round over the whole picture at the end).
    let size: number[] = pencilKeys;
    for (const c of order) {
      if (short) break;
      const p = plans[c]!;
      if (!p.fill.length && !p.edges.length) continue;
      if (!mayPaint()) {
        short = true;
        break;
      }
      await pick(c);
      const passes: Array<[Array<Array<[number, number]>>, number[]]> = [
        [p.fill, brushKeys],
        [p.edges, pencilKeys],
      ];
      for (const [strokes, keys] of passes) {
        if (short || !strokes.length) continue;
        if (keys !== size) {
          await setSize(keys);
          size = keys;
        }
        short = !(await drawCanvas(strokes, mayPaint));
        areas += strokes.length;
      }
    }
    // 5. Soft blending: a thin line of the in-between colour along each long border between two
    //    similar colours (left out if time runs short: the picture is finished either way).
    let blended = 0;
    for (let m = 0; m < soft.mids.length && !short; m++) {
      if (!soft.lines[m]!.length) continue;
      if (!mayPaint()) break;
      await pick(paints.length + m);
      if (size !== pencilKeys) {
        await setSize(pencilKeys);
        size = pencilKeys;
      }
      if (!(await drawCanvas(soft.lines[m]!, mayPaint))) break;
      blended++;
    }
    if (!lines) await drawLines();
    // 6. Keo steps back and looks at its painting, like an artist: every pixel that is not the colour
    //    it planned there (a stray line, a missed patch, a streak, a mark on the white border) is
    //    painted again with the fine pencil, and it looks once more. What is still wrong is marked
    //    on a copy for the user. (Before the palette goes: the touch-up needs its colours.)
    let check: PaintCheck | undefined;
    if (blend && !signal.aborted) {
      try {
        check = await selfCheck();
      } catch (e) {
        if (e instanceof CapabilityError && e.code === 'cancelled') throw e;
        check = { wrongBefore: -1, wrongAfter: -1, fixed: 0, spots: [], note: `Keo could not check its painting (${e instanceof Error ? e.message.slice(0, 120) : String(e)}).` };
      }
    }
    // 7. The palette and the test lines go: a few broad strokes of paper white over that corner.
    await press(picker);
    await click(await inCorner(...paper), 250, 'the paper');
    await press(pencil);
    await setSize(brushKeys);
    // Each stroke starts at its right end and goes left, so the press never lands on a resize handle
    // (the corner one at the left, or the one in the middle of the top edge).
    const half = Math.floor((brush - 1) / 2);
    let right = Math.min(cw - 1 - EDGE, trial.x + 48);
    if (Math.abs(right - cw / 2) < 2 * EDGE + half) right = Math.min(cw - 1 - EDGE, Math.round(cw / 2 + 2 * EDGE + half));
    const bottom = Math.min(ch - 1, Math.max(trial.y + 20, stripH + 4));
    const corner: Array<Array<[number, number]>> = [];
    for (let y = half; ; y += Math.max(1, brush - 1)) {
      const row = Math.min(y, Math.max(half, bottom - half));
      corner.push([await inCorner(right, row), await inCorner(0, row)]);
      if (row + half >= bottom) break;
    }
    await drawAll(corner);
    // 7. From a photo, the picture goes right into that corner: its colours are picked from the
    //    painting itself (the palette is gone), then laid down with the fine pencil.
    if (blend) {
      const t = corner0;
      for (const p of patchPlan(label, cw, ch, { x: 0, y: 0, w: cornerW, h: cornerH }, photoAt, paints, { x: t.x, y: t.y, w: t.w, h: t.h })) {
        await press(picker);
        await click(await inCorner(...p.at), 250, 'a colour in the painting');
        await press(pencil);
        await setSize(pencilKeys);
        await drawCanvas(p.strokes);
      }
    }
    await setSize([HOME]);
    return { colours: paints.length, areas, brush, ...(short ? { short } : {}), ...(soft.mids.length ? { blended } : {}), ...(check ? { check } : {}) };

    /** The canvas as it is now (RGBA, cw×ch), from screenshots of each section; null if it cannot be seen. */
    async function canvasNow(): Promise<Uint8Array | null> {
      if (!b.screenshot || !d.lineArt?.rgbaOf) return null;
      const out = new Uint8Array(cw * ch * 4);
      for (const t of view.tiles) {
        const [ox, oy] = await view.show(t);
        const png = await b.screenshot({ x: Math.round(ox + t.x), y: Math.round(oy + t.y), width: t.w, height: t.h }).catch(() => null);
        const img = png ? d.lineArt.rgbaOf(png) : null;
        if (!img || img.width !== t.w || img.height !== t.h) return null;
        for (let y = 0; y < t.h; y++) out.set(img.data.subarray(y * t.w * 4, (y + 1) * t.w * 4), ((t.y + y) * cw + t.x) * 4);
      }
      return out;
    }

    async function selfCheck(): Promise<PaintCheck> {
      const corner = { x: 0, y: 0, w: cornerW, h: cornerH };
      const pct = (m: Uint8Array) => {
        let n = 0;
        for (const v of m) n += v;
        return Math.round((n / (cw * ch)) * 1000) / 10;
      };
      const seen = await canvasNow();
      if (!seen) return { wrongBefore: -1, wrongAfter: -1, fixed: 0, spots: [], note: 'Keo could not see the whole canvas to check it.' };
      const wrong = paintMismatch(seen, label, paints, cw, ch, corner, 60, true);
      const wrongBefore = pct(wrong);
      // Much of it "wrong" means Keo is not seeing its painting (another window over it, the view moved): no guessing.
      if (wrongBefore > 8) return { wrongBefore, wrongAfter: wrongBefore, fixed: 0, spots: [], note: 'Most of the canvas did not look like Keo’s painting (something may be covering it), so nothing was repainted.' };
      let fixed = 0;
      let note: string | undefined;
      // The pixels to paint again in one colour (-1: paper white).
      const todo = (c: number) => {
        const m = new Uint8Array(cw * ch);
        let n = 0;
        for (let k = 0; k < m.length; k++)
          if (wrong[k] && (c < 0 ? label[k]! < 0 : label[k] === c)) {
            m[k] = 1;
            n++;
          }
        return { m, n };
      };
      // Paper first (stray marks on the white border), then each colour in painting order.
      for (const c of [-1, ...order]) {
        const { m, n } = todo(c);
        if (!n) continue;
        if (!mayPaint()) {
          note = 'Time ran short, so not every spot was repainted.';
          break;
        }
        if (c < 0) {
          await press(picker!);
          await click(await inCorner(...paper), 250, 'the paper');
          await press(pencil!);
        } else await pick(c);
        if (size !== pencilKeys) {
          await setSize(pencilKeys);
          size = pencilKeys;
        }
        if (!(await drawCanvas(pencilPaths(m, m, cw, ch), mayPaint))) {
          note = 'Time ran short, so not every spot was repainted.';
          break;
        }
        fixed += n;
      }
      const now = fixed ? await canvasNow() : seen;
      const left = now ? paintMismatch(now, label, paints, cw, ch, corner, 60, true) : wrong;
      const spots = troubleSpots(left, cw, ch).slice(0, 8);
      let markup: string | undefined;
      if (spots.length && now && d.lineArt?.saveCheck) {
        try {
          markup = d.lineArt.saveCheck(markSpots(now, cw, ch, spots));
        } catch {
          /* the copy is a courtesy: the painting itself is done */
        }
      }
      return { wrongBefore, wrongAfter: pct(left), fixed, spots: spots.map(({ x, y, w, h }) => ({ x, y, w, h })), ...(markup ? { markup } : {}), ...(note ? { note } : {}) };
    }

  }

  return [draw] as AnyCapability[];
}
