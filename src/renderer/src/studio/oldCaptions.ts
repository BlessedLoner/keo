import { clearLetters, LETTERS, strokeRadius, type OldCaptions } from '@shared/studioOldCaptions';

/**
 * A video's own captions filled in from the picture around them, for every frame that is shown. On the
 * graphics card (a few passes over a small copy of the strip they are in); where that does not work,
 * the same is done with clearLetters.
 */

type Picture = CanvasImageSource;

/** The strip is worked on small: the filling is soft anyway. */
const WIDTH = 480;
let whole: OffscreenCanvas | null = null;
let strip: OffscreenCanvas | null = null;

const VERT = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D full;
uniform vec4 part;
uniform sampler2D img;
uniform sampler2D work;
uniform int stage;
uniform int radius;
uniform int grown;
uniform ivec2 size;
uniform int colours;
uniform vec3 letters[3];
out vec4 o;
vec4 at(sampler2D t, ivec2 q) { return texelFetch(t, clamp(q, ivec2(0), size - 1), 0); }
vec2 light(ivec2 q) { vec3 c = at(img, q).rgb; return vec2(dot(c, vec3(0.301, 0.586, 0.113)), min(c.r, min(c.g, c.b))); }
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy);
  // -1: the strip, small (each pixel the average of the ones it stands for).
  if (stage < 0) {
    vec3 sum = vec3(0.0);
    for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) sum += texture(full, part.xy + part.zw * (vec2(q) + (vec2(x, y) + 0.5) / 4.0) / vec2(size)).rgb;
    o = vec4(sum / 16.0, 1.0);
    return;
  }
  // 0-3: the picture without its thin bright strokes (the least, then the most, of each neighbourhood).
  if (stage < 4) {
    ivec2 d = stage == 0 || stage == 2 ? ivec2(1, 0) : ivec2(0, 1);
    vec2 v = stage < 2 ? vec2(1.0) : vec2(0.0);
    for (int i = -radius; i <= radius; i++) {
      vec2 s = stage == 0 ? light(q + d * i) : at(work, q + d * i).rg;
      v = stage < 2 ? min(v, s) : max(v, s);
    }
    o = vec4(v, 0.0, 1.0);
    return;
  }
  // 4: the letters: strokes that stand out, in one of their colours.
  if (stage == 4) {
    vec2 up = light(q) - at(work, q).rg;
    vec3 c = at(img, q).rgb;
    float on = 0.0;
    for (int i = 0; i < colours; i++) {
      vec3 f = abs(c - letters[i]);
      if (max(f.r, max(f.g, f.b)) < ${(LETTERS.colour / 255).toFixed(4)}) on = 1.0;
    }
    o = vec4(max(up.x, up.y) >= ${(LETTERS.crisp / 255).toFixed(4)} ? on : 0.0, 0.0, 0.0, 1.0);
    return;
  }
  // 5-6: a little more than the letters (their soft edge and shadow).
  if (stage < 7) {
    ivec2 d = stage == 5 ? ivec2(1, 0) : ivec2(0, 1);
    float v = 0.0;
    for (int i = -grown; i <= grown; i++) v = max(v, at(work, q + d * i).r);
    o = vec4(v, 0.0, 0.0, 1.0);
    return;
  }
  // 7: each of those pixels from the nearest picture in every direction.
  if (stage == 7) {
    if (at(work, q).r < 0.5) { o = vec4(at(img, q).rgb, 0.0); return; }
    vec3 sum = vec3(0.0);
    float n = 0.0;
    for (int k = 0; k < 20; k++) {
      float a = float(k) * 0.314159265;
      vec2 d = vec2(cos(a), sin(a));
      for (int i = 1; i < 48; i++) {
        ivec2 s = q + ivec2(round(d * float(i)));
        if (any(lessThan(s, ivec2(0))) || any(greaterThanEqual(s, size))) break;
        if (texelFetch(work, s, 0).r > 0.5) continue;
        float w = 1.0 / float(i * i);
        sum += w * texelFetch(img, s, 0).rgb;
        n += w;
        break;
      }
    }
    o = vec4(n > 0.0 ? sum / n : at(img, q).rgb, 1.0);
    return;
  }
  // 8-9: smoothed into the picture around it; the last one goes on the canvas (its first row is the lowest).
  if (stage == 9) q.y = size.y - 1 - q.y;
  vec4 me = at(work, q);
  if (me.a < 0.5) { o = stage == 9 ? vec4(0.0) : me; return; }
  vec3 sum = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) sum += at(work, q + ivec2(x, y)).rgb;
  o = vec4(sum / 9.0, 1.0);
}`;

interface Clearer {
  canvas: OffscreenCanvas;
  gl: WebGL2RenderingContext;
  full: WebGLTexture;
  /** The small copy of the strip. */
  img: { tex: WebGLTexture; into: WebGLFramebuffer };
  /** Two pictures drawn into in turn. */
  steps: Array<{ tex: WebGLTexture; into: WebGLFramebuffer }>;
  loc: Record<string, WebGLUniformLocation | null>;
  w: number;
  h: number;
}
let clearer: Clearer | null | undefined;

function make(): Clearer | null {
  try {
    const canvas = new OffscreenCanvas(16, 16);
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) return null;
    const prog = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, code);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(prog, s);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(p);
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    const texture = (soft = false) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, soft ? gl.LINEAR : gl.NEAREST);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      return t;
    };
    const loc = Object.fromEntries(['full', 'part', 'img', 'work', 'stage', 'radius', 'grown', 'size', 'colours', 'letters'].map((n) => [n, gl.getUniformLocation(prog, n)]));
    return { canvas, gl, full: texture(true), img: { tex: texture(), into: gl.createFramebuffer() }, steps: [0, 1].map(() => ({ tex: texture(), into: gl.createFramebuffer() })), loc, w: 0, h: 0 };
  } catch (e) {
    console.warn(`old captions: no graphics card (${e instanceof Error ? e.message.slice(0, 200) : 'unknown'})`);
    return null;
  }
}

/** The strip's letters filled in, as a patch that is see-through everywhere else. Null: the graphics card cannot. */
function patchFast(src: Picture, part: [number, number, number, number], w: number, h: number, tall: number, old: OldCaptions): OffscreenCanvas | null {
  if (clearer === undefined || clearer?.gl.isContextLost()) clearer = make();
  if (!clearer) return null;
  const { canvas, gl, loc, steps } = clearer;
  gl.activeTexture(gl.TEXTURE0);
  if (clearer.w !== w || clearer.h !== h) {
    [canvas.width, canvas.height, clearer.w, clearer.h] = [w, h, w, h];
    for (const s of [clearer.img, ...steps]) {
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, s.into);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.tex, 0);
    }
  }
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, clearer.full);
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src as TexImageSource);
  } catch {
    return null;
  }
  gl.uniform1i(loc.full!, 2);
  gl.uniform4f(loc.part!, ...part);
  gl.uniform1i(loc.img!, 0);
  gl.uniform1i(loc.work!, 1);
  gl.uniform2i(loc.size!, w, h);
  gl.uniform1i(loc.radius!, strokeRadius(tall));
  gl.uniform1i(loc.grown!, LETTERS.grown(tall));
  gl.uniform1i(loc.colours!, old.colours.length);
  gl.uniform3fv(loc.letters!, [0, 1, 2].flatMap((i) => (old.colours[i] ?? [0, 0, 0]).map((v) => v / 255)));
  // The strip itself (nothing it is drawn into is read while it is drawn).
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, clearer.img.into);
  gl.uniform1i(loc.stage!, -1);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, clearer.img.tex);
  gl.activeTexture(gl.TEXTURE1);
  for (let stage = 0; stage < 10; stage++) {
    gl.bindTexture(gl.TEXTURE_2D, steps[(stage + 1) % 2]!.tex);
    gl.bindFramebuffer(gl.FRAMEBUFFER, stage === 9 ? null : steps[stage % 2]!.into);
    gl.uniform1i(loc.stage!, stage);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  return canvas;
}

const sized = (c: OffscreenCanvas | null, w: number, h: number): OffscreenCanvas => {
  if (!c) return new OffscreenCanvas(w, h);
  if (c.width !== w || c.height !== h) [c.width, c.height] = [w, h];
  return c;
};

/** A video's picture with the captions burned into it filled in (drawn right away by the caller: the canvas is used again). */
export function withoutOldCaptions<T extends Picture>(src: T, size: { w: number; h: number }, old: OldCaptions): T | OffscreenCanvas {
  const k = Math.min(1, WIDTH / size.w);
  const W = Math.round(size.w * k);
  const H = Math.round(size.h * k);
  const x = Math.floor(old.x0 * W);
  const y = Math.floor(old.y0 * H);
  const w = Math.min(W, Math.ceil(old.x1 * W)) - x;
  const h = Math.min(H, Math.ceil(old.y1 * H)) - y;
  if (w < 8 || h < 4) return src;
  const at = [(x / W) * size.w, (y / H) * size.h, (w / W) * size.w, (h / H) * size.h] as const;
  whole = sized(whole, size.w, size.h);
  const wc = whole.getContext('2d', { alpha: false })!;
  wc.imageSmoothingQuality = 'high';
  wc.drawImage(src, 0, 0, size.w, size.h);
  let patch = patchFast(whole, [x / W, y / H, w / W, h / H], w, h, H, old);
  if (!patch) {
    strip = sized(strip, w, h);
    const slow = strip.getContext('2d', { willReadFrequently: true })!;
    slow.imageSmoothingQuality = 'high';
    slow.drawImage(src, ...at, 0, 0, w, h);
    const made = clearLetters(slow.getImageData(0, 0, w, h).data, w, h, H, old);
    if (!made) return src;
    slow.putImageData(new ImageData(made, w, h), 0, 0);
    patch = strip;
  }
  wc.drawImage(patch, 0, 0, w, h, ...at);
  return whole;
}
