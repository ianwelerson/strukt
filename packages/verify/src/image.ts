/**
 * Image work for visual checks and evidence (D14.2, D14.3): pixel diffs, crops to what changed,
 * and GIFs from recorded frames. Pure JavaScript, so nothing native ships for it.
 */
import { createRequire } from 'node:module';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

interface GifEncoder {
  writeFrame(
    index: Uint8Array,
    width: number,
    height: number,
    opts: { palette?: number[][]; delay?: number; repeat?: number },
  ): void;
  finish(): void;
  bytes(): Uint8Array;
}
interface GifEnc {
  GIFEncoder(): GifEncoder;
  quantize(rgba: Uint8Array, maxColors: number): number[][];
  applyPalette(rgba: Uint8Array, palette: number[][]): Uint8Array;
}
// gifenc ships CommonJS with named exports and an ESM build with a different default; require
// gives the same object everywhere.
const gifenc = createRequire(import.meta.url)('gifenc') as GifEnc;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Image {
  width: number;
  height: number;
  data: Buffer;
}

export const readPng = (buf: Buffer): Image => {
  const p = PNG.sync.read(buf);
  return { width: p.width, height: p.height, data: p.data };
};

export const writePng = (img: Image): Buffer => {
  const p = new PNG({ width: img.width, height: img.height });
  img.data.copy(p.data);
  return PNG.sync.write(p);
};

/** Copies `img` into a canvas of `width`×`height`; the rest is transparent. */
function pad(img: Image, width: number, height: number): Image {
  if (img.width === width && img.height === height) return img;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < Math.min(img.height, height); y++)
    img.data.copy(data, y * width * 4, y * img.width * 4, y * img.width * 4 + Math.min(img.width, width) * 4);
  return { width, height, data };
}

export interface DiffResult {
  /** Share of pixels that differ, 0 to 1. Pixels only one image has count as different. */
  ratio: number;
  changed: number;
  width: number;
  height: number;
  /** The smallest box around every difference; null when they match. */
  box: Box | null;
  /** The two images with the differences in red. */
  png: Buffer;
}

/**
 * Compares two screenshots pixel by pixel. Anti-aliasing is ignored, so a font rendered a
 * hair differently isn't a change. Images of different sizes are compared on a canvas that
 * fits both.
 */
export function diffImages(a: Buffer, b: Buffer, opts: { threshold?: number } = {}): DiffResult {
  const ia = readPng(a);
  const ib = readPng(b);
  const width = Math.max(ia.width, ib.width);
  const height = Math.max(ia.height, ib.height);
  const pa = pad(ia, width, height);
  const pb = pad(ib, width, height);
  const out = Buffer.alloc(width * height * 4);
  const changed = pixelmatch(pa.data, pb.data, out, width, height, {
    threshold: opts.threshold ?? 0.1,
    diffMask: false,
  });
  let box: Box | null = null;
  if (changed > 0) {
    let x0 = width;
    let y0 = height;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        // pixelmatch paints differences pure red (255, 0, 0) and keeps the rest faded gray.
        if (out[i] === 255 && out[i + 1] === 0 && out[i + 2] === 0) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    if (x1 >= 0) box = { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  }
  return {
    ratio: changed / (width * height),
    changed,
    width,
    height,
    box,
    png: writePng({ width, height, data: out }),
  };
}

/** Grows a box by `margin` on every side, kept inside `width`×`height`. */
export function grow(box: Box, margin: number, width: number, height: number): Box {
  const x = Math.max(0, box.x - margin);
  const y = Math.max(0, box.y - margin);
  return {
    x,
    y,
    width: Math.min(width, box.x + box.width + margin) - x,
    height: Math.min(height, box.y + box.height + margin) - y,
  };
}

/** Joins boxes into the smallest one around all of them. */
export function union(boxes: readonly (Box | null)[]): Box | null {
  const real = boxes.filter((b): b is Box => Boolean(b));
  if (!real.length) return null;
  const x = Math.min(...real.map((b) => b.x));
  const y = Math.min(...real.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...real.map((b) => b.x + b.width)) - x,
    height: Math.max(...real.map((b) => b.y + b.height)) - y,
  };
}

/** Cuts `box` out of a PNG (clamped to the image). */
export function cropPng(buf: Buffer, box: Box): Buffer {
  const img = readPng(buf);
  const x = Math.max(0, Math.min(box.x, img.width - 1));
  const y = Math.max(0, Math.min(box.y, img.height - 1));
  const width = Math.max(1, Math.min(box.width, img.width - x));
  const height = Math.max(1, Math.min(box.height, img.height - y));
  const data = Buffer.alloc(width * height * 4);
  for (let row = 0; row < height; row++)
    img.data.copy(
      data,
      row * width * 4,
      ((y + row) * img.width + x) * 4,
      ((y + row) * img.width + x + width) * 4,
    );
  return writePng({ width, height, data });
}

/**
 * Encodes PNG frames as a looping GIF. `at` is when each frame was taken (ms); frames past
 * `maxMs` (20 s by default) are dropped, so a GIF never runs longer.
 */
export function encodeGif(frames: readonly { png: Buffer; at: number }[], maxMs = 20_000): Buffer {
  if (!frames.length) throw new Error('No frames to make a GIF from.');
  const start = frames[0]!.at;
  const kept = frames.filter((f) => f.at - start <= maxMs);
  const first = readPng(kept[0]!.png);
  const gif = gifenc.GIFEncoder();
  for (const [i, f] of kept.entries()) {
    const img = pad(readPng(f.png), first.width, first.height);
    const rgba = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
    const palette = gifenc.quantize(rgba, 256);
    const index = gifenc.applyPalette(rgba, palette);
    const next = kept[i + 1];
    const delay = next ? Math.max(20, next.at - f.at) : 800;
    gif.writeFrame(index, img.width, img.height, { palette, delay, repeat: 0 });
  }
  gif.finish();
  return Buffer.from(gif.bytes());
}
