/**
 * Frames for the kept-frame tests (tests/frames.test.ts, tests/encode-equivalence.test.ts,
 * tests/shot-render-frames.test.ts, tests/frame-seek-determinism.test.ts): PNG-shaped bytes for the structure checks,
 * real PNGs (zlib) for encodes, a fake runtime session that draws them, whether a Chromium is installed, and a heap fill
 * for the encoders a test starts.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { chromium } from 'playwright';
import type { RuntimeSession } from '../src/engines/render/host/index.js';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer, crc = true): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const sum = Buffer.alloc(4);
  if (crc) sum.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, sum]);
}

function ihdr(w: number, h: number, depth: number, colourType: number): Buffer {
  const b = Buffer.alloc(13);
  b.writeUInt32BE(w, 0);
  b.writeUInt32BE(h, 4);
  b[8] = depth;
  b[9] = colourType;
  return b;
}

/**
 * PNG-shaped bytes (signature, IHDR with size, bit depth and colour type, an IDAT with the payload, IEND): the chunk
 * structure pngComplete walks (src/lib/media/frames.ts), without real image data or CRCs.
 */
export function pngShape(w: number, h: number, payload = 'x', depth = 8, colourType = 6): Buffer {
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr(w, h, depth, colourType), false), chunk('IDAT', Buffer.from(payload), false), chunk('IEND', Buffer.alloc(0), false)]);
}

/** A deterministic pseudo-random sequence (xorshift32) for frame content. */
export function noise(seed: number): () => number {
  let s = seed >>> 0 || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s & 0xff;
  };
}

/**
 * A real 8-bit PNG (RGBA or RGB) of frame `f`: a gradient that moves with the frame and a noisy block, so an encode is
 * neither trivial nor tiny. Same `f`, same bytes.
 */
export function framePng(w: number, h: number, f: number, channels: 'rgba' | 'rgb' = 'rgba'): Buffer {
  const bpp = channels === 'rgba' ? 4 : 3;
  const stride = w * bpp + 1;
  const raw = Buffer.alloc(stride * h);
  const rnd = noise(f * 2654435761 + 1);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * stride + 1 + x * bpp;
      const inBlock = x > w / 4 && x < (3 * w) / 4 && y > h / 3 && y < (2 * h) / 3;
      raw[o] = inBlock ? rnd() : (x * 255) / w;
      raw[o + 1] = inBlock ? rnd() : ((y + f * 7) * 255) / h;
      raw[o + 2] = inBlock ? rnd() : (f * 13) & 0xff;
      if (bpp === 4) raw[o + 3] = 255;
    }
  }
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr(w, h, 8, channels === 'rgba' ? 6 : 2)), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** `png` with a text chunk after its header, as Blender writes the render date and times into every frame it saves. */
export function withText(png: Buffer, keyword: string, text: string): Buffer {
  const at = 8 + 12 + png.readUInt32BE(8); // after IHDR
  return Buffer.concat([png.subarray(0, at), chunk('tEXt', Buffer.from(`${keyword}\0${text}`, 'latin1')), png.subarray(at)]);
}

/** `png` with its image data split over two IDAT chunks: the same picture, stored in other chunks. */
export function splitImageData(png: Buffer): Buffer {
  const parts: Buffer[] = [png.subarray(0, 8)];
  const data: Buffer[] = [];
  let dataAt = -1;
  for (let i = 8; i + 12 <= png.length;) {
    const n = png.readUInt32BE(i);
    const type = png.toString('latin1', i + 4, i + 8);
    if (type === 'IDAT') {
      if (dataAt < 0) dataAt = parts.length;
      data.push(png.subarray(i + 8, i + 8 + n));
    } else parts.push(png.subarray(i, i + 12 + n));
    i += 12 + n;
  }
  const all = Buffer.concat(data);
  const half = Math.floor(all.length / 2);
  parts.splice(dataAt, 0, chunk('IDAT', all.subarray(0, half)), chunk('IDAT', all.subarray(half)));
  return Buffer.concat(parts);
}

/** Whether Playwright's Chromium is installed here (the Chromium-gated tests skip without it, as in CI). */
export const HAS_CHROMIUM = (() => {
  try {
    return fs.existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

/**
 * A stand-in for a RuntimeSession that draws framePng(f) (or what `draw` returns) without a browser: enough for the
 * frame pipeline (load, renderPng, inspect, fingerprint). `loads` counts the loads; `rendered` lists the frames drawn.
 */
export function fakeSession(w: number, h: number, draw: (f: number, call: number) => Buffer = (f) => framePng(w, h, f)) {
  const stats = { loads: 0, rendered: [] as number[] };
  let calls = 0;
  const session = {
    load: async () => {
      stats.loads++;
      return { ok: true, controls: [], unknownTracks: [], drawCalls: 1, triangles: 2, lights: 1, errors: [] };
    },
    renderPng: async (f: number) => {
      stats.rendered.push(f);
      return draw(f, calls++);
    },
    inspect: async () => [],
    fingerprint: async () => ({ chromium: 'fake 1.0', gl: 'fake renderer' }),
    close: async () => undefined,
  };
  return { session: session as unknown as RuntimeSession, stats };
}

/**
 * Runs `f` with every process it starts (ffmpeg) filling the memory it allocates with `pattern` (glibc's MALLOC_PERTURB_):
 * an encode that reads memory it never wrote (x264's AVX-512 macroblock tree, ADR-037) gives other bytes under another
 * fill, so two encodes under two fills show whether the bytes depend on the heap.
 */
export async function withHeapPattern<T>(pattern: number, f: () => Promise<T>): Promise<T> {
  const before = process.env.MALLOC_PERTURB_;
  process.env.MALLOC_PERTURB_ = String(pattern);
  try {
    return await f();
  } finally {
    if (before === undefined) delete process.env.MALLOC_PERTURB_;
    else process.env.MALLOC_PERTURB_ = before;
  }
}
