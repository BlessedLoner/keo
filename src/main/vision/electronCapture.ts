import { desktopCapturer, nativeImage } from 'electron';
import { isBlank } from './blank';
import type { CaptureOutcome, ImageTools, WindowCaptureSource } from './visionService';

/**
 * Captures one window through Electron's desktopCapturer (Windows Graphics
 * Capture / DWM). Only a source whose id matches the requested HWND is used;
 * if it is absent, empty or blank the capture fails — there is no full-screen
 * fallback.
 */
export class ElectronWindowCapture implements WindowCaptureSource {
  async capture(hwnd: string, size?: { width: number; height: number }): Promise<CaptureOutcome> {
    if (process.platform !== 'win32') return { ok: false, code: 'unsupported', message: 'Window capture is implemented for Windows only.' };
    // Thumbnails are scaled to fit this box (up as well as down); asking for the
    // window's own size keeps image pixels equal to window pixels.
    const box = size && size.width >= 8 && size.height >= 8 ? { width: Math.min(size.width, 3840), height: Math.min(size.height, 3840) } : { width: 2560, height: 2560 };
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: box, fetchWindowIcons: false });
    const src = sources.find((s) => s.id.startsWith(`window:${hwnd}:`));
    if (!src) return { ok: false, code: 'source_not_found', message: 'Windows did not offer a capture source for this window (it may be protected, cloaked or closed).' };
    const img = src.thumbnail;
    if (img.isEmpty()) return { ok: false, code: 'empty_capture', message: 'The capture returned no image data.' };
    const { width, height } = img.getSize();
    if (width < 8 || height < 8) return { ok: false, code: 'empty_capture', message: 'The captured image is too small to be meaningful.' };
    if (isBlank(img.toBitmap(), width, height)) {
      return { ok: false, code: 'blank_capture', message: 'The capture is a single flat colour, which usually means the window content is protected or not rendered.' };
    }
    return { ok: true, png: img.toPNG(), width, height };
  }
}

export const electronImageTools: ImageTools = {
  fit(png, maxSide) {
    const img = nativeImage.createFromBuffer(png);
    const { width, height } = img.getSize();
    const scale = Math.min(1, maxSide / Math.max(width, height));
    if (scale >= 1) return png;
    return img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'good' }).toPNG();
  },
  jpeg(file, maxSide) {
    const img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const out = scale < 1 ? img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'good' }) : img;
    return out.toJPEG(85);
  },
  gray(file, maxSide) {
    const img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const out = scale < 1 ? img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' }) : img;
    const size = out.getSize();
    const bmp = out.toBitmap(); // BGRA
    const data = new Uint8Array(size.width * size.height);
    for (let k = 0; k < data.length; k++) {
      const a = bmp[k * 4 + 3]! / 255;
      // Transparent counts as white paper.
      data[k] = Math.round((0.114 * bmp[k * 4]! + 0.587 * bmp[k * 4 + 1]! + 0.299 * bmp[k * 4 + 2]!) * a + 255 * (1 - a));
    }
    return { width: size.width, height: size.height, data };
  },
  rgbaFromPng(png, maxSide) {
    return toRgba(nativeImage.createFromBuffer(png), maxSide);
  },
  rgba(file, maxSide) {
    const img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const out = scale < 1 ? img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' }) : img;
    const size = out.getSize();
    const bmp = out.toBitmap(); // BGRA
    const data = new Uint8Array(size.width * size.height * 4);
    for (let k = 0; k < size.width * size.height; k++) {
      data[k * 4] = bmp[k * 4 + 2]!;
      data[k * 4 + 1] = bmp[k * 4 + 1]!;
      data[k * 4 + 2] = bmp[k * 4]!;
      data[k * 4 + 3] = bmp[k * 4 + 3]!;
    }
    return { width: size.width, height: size.height, data };
  },
  png(p) {
    const bgra = Buffer.alloc(p.width * p.height * 4);
    for (let k = 0; k < p.width * p.height; k++) {
      bgra[k * 4] = p.data[k * 4 + 2]!;
      bgra[k * 4 + 1] = p.data[k * 4 + 1]!;
      bgra[k * 4 + 2] = p.data[k * 4]!;
      bgra[k * 4 + 3] = p.data[k * 4 + 3]!;
    }
    return nativeImage.createFromBitmap(bgra, { width: p.width, height: p.height }).toPNG();
  },
};

/** A picture as RGBA pixels, at most maxSide on its longest side (null: empty). */
function toRgba(img: Electron.NativeImage, maxSide: number): { width: number; height: number; data: Uint8Array } | null {
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const out = scale < 1 ? img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'good' }) : img;
  const size = out.getSize();
  const bmp = out.toBitmap(); // BGRA
  const data = new Uint8Array(size.width * size.height * 4);
  for (let k = 0; k < size.width * size.height; k++) {
    data[k * 4] = bmp[k * 4 + 2]!;
    data[k * 4 + 1] = bmp[k * 4 + 1]!;
    data[k * 4 + 2] = bmp[k * 4]!;
    data[k * 4 + 3] = bmp[k * 4 + 3]!;
  }
  return { width: size.width, height: size.height, data };
}
