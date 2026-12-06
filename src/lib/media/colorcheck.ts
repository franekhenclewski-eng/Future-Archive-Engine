/**
 * Delivery colour check (docs/COLOR_MANAGEMENT.md): push an RGB image through the real encode path of a film —
 * intermediate (INTERMEDIATE_ARGS, as every shot), composition tail (format=yuv420p + the delivery colour filter) and
 * the delivery encode (DELIVERY_VIDEO_ARGS) — then decode it the way a player that honours the stream's colour tags
 * does (swscale `in_color_matrix=auto` reads the tag), and compare with the source.
 *
 * Used by src/cli/colorcheck.ts (patch chart and reference frames, with a comparison sheet) and by
 * tests/delivery-color.test.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { deltaE, srgbToLinear, type Rgb } from '../../core/look/color.js';
import type { DeliveryColor } from '../../core/delivery.js';
import { DELIVERY_VIDEO_ARGS, INTERMEDIATE_ARGS, deliveryColorFilter } from './encoding.js';
import { ffmpeg, run } from './ffmpeg.js';

export interface RgbImage {
  width: number;
  height: number;
  /** rgb24, row-major */
  data: Uint8Array;
}

export interface Patch {
  name: string;
  kind: 'saturated' | 'skin' | 'grey' | 'highlight' | 'shadow';
  rgb: [number, number, number];
}

/** The patches of the chart: saturated primaries and secondaries, skin-like tones, greys, highlights, deep shadows. */
export const PATCHES: Patch[] = [
  { name: 'red', kind: 'saturated', rgb: [220, 30, 30] },
  { name: 'green', kind: 'saturated', rgb: [48, 160, 80] },
  { name: 'blue', kind: 'saturated', rgb: [30, 60, 210] },
  { name: 'cyan', kind: 'saturated', rgb: [30, 190, 210] },
  { name: 'magenta', kind: 'saturated', rgb: [200, 40, 180] },
  { name: 'yellow', kind: 'saturated', rgb: [230, 210, 40] },
  { name: 'emergency red', kind: 'saturated', rgb: [255, 0, 0] },
  { name: 'pure green', kind: 'saturated', rgb: [0, 255, 0] },
  { name: 'pure blue', kind: 'saturated', rgb: [0, 0, 255] },
  { name: 'teal (look)', kind: 'saturated', rgb: [20, 120, 130] },
  { name: 'amber (look)', kind: 'saturated', rgb: [230, 140, 40] },
  { name: 'ice (rim)', kind: 'saturated', rgb: [150, 200, 255] },
  { name: 'skin light', kind: 'skin', rgb: [235, 195, 170] },
  { name: 'skin medium', kind: 'skin', rgb: [198, 140, 105] },
  { name: 'skin tan', kind: 'skin', rgb: [160, 105, 75] },
  { name: 'skin deep', kind: 'skin', rgb: [95, 60, 45] },
  { name: 'grey 18', kind: 'grey', rgb: [118, 118, 118] },
  { name: 'grey 50', kind: 'grey', rgb: [188, 188, 188] },
  { name: 'grey dark', kind: 'grey', rgb: [50, 50, 50] },
  { name: 'white', kind: 'highlight', rgb: [255, 255, 255] },
  { name: 'near white', kind: 'highlight', rgb: [245, 240, 230] },
  { name: 'warm highlight', kind: 'highlight', rgb: [255, 230, 200] },
  { name: 'shadow', kind: 'shadow', rgb: [12, 14, 18] },
  { name: 'black', kind: 'shadow', rgb: [0, 0, 0] },
];

export const PATCH_SIZE = 64;
const COLS = 6;

/** The chart: one PATCH_SIZE square per patch, COLS per row, then four horizontal ramps (grey, red, green, skin). */
export function chartImage(): { image: RgbImage; ramps: { name: string; y: number; from: Rgb; to: Rgb }[] } {
  const rows = Math.ceil(PATCHES.length / COLS);
  const width = COLS * PATCH_SIZE;
  const rampH = 32;
  const rampDefs: { name: string; from: Rgb; to: Rgb }[] = [
    { name: 'grey ramp', from: [0, 0, 0], to: [255, 255, 255] },
    { name: 'red ramp', from: [0, 0, 0], to: [255, 0, 0] },
    { name: 'green ramp', from: [0, 0, 0], to: [0, 255, 0] },
    { name: 'skin ramp', from: [40, 25, 18], to: [250, 215, 190] },
  ];
  const height = rows * PATCH_SIZE + rampDefs.length * rampH;
  const data = new Uint8Array(width * height * 3);
  const put = (x: number, y: number, c: ArrayLike<number>) => data.set([c[0], c[1], c[2]], (y * width + x) * 3);
  PATCHES.forEach((p, i) => {
    const x0 = (i % COLS) * PATCH_SIZE;
    const y0 = Math.floor(i / COLS) * PATCH_SIZE;
    for (let y = 0; y < PATCH_SIZE; y++) for (let x = 0; x < PATCH_SIZE; x++) put(x0 + x, y0 + y, p.rgb);
  });
  const ramps = rampDefs.map((r, k) => {
    const y0 = rows * PATCH_SIZE + k * rampH;
    for (let x = 0; x < width; x++) {
      const t = x / (width - 1);
      const c = r.from.map((a, j) => Math.round(a + (r.to[j] - a) * t));
      for (let y = 0; y < rampH; y++) put(x, y0 + y, c);
    }
    return { ...r, y: y0 + rampH / 2 };
  });
  return { image: { width, height, data }, ramps };
}

export async function writeRgbPng(img: RgbImage, file: string): Promise<void> {
  const raw = `${file}.rgb`;
  fs.writeFileSync(raw, img.data);
  try {
    await ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${img.width}x${img.height}`, '-i', raw, file]);
  } finally {
    fs.rmSync(raw, { force: true });
  }
}

/**
 * Decode the first frame of a file to rgb24 as a tag-honouring player does: swscale's input matrix and range come
 * from the stream (BT.601 when untagged), accurate rounding.
 */
export async function decodeRgb(file: string, width: number, height: number): Promise<RgbImage> {
  const r = await run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=flags=accurate_rnd+full_chroma_int,format=rgb24', '-f', 'rawvideo', 'pipe:1'], {
    binary: true,
  });
  const data = new Uint8Array(r.stdoutBuffer!);
  if (data.length !== width * height * 3) throw new Error(`decode ${file}: ${data.length} bytes, expected ${width * height * 3}`);
  return { width, height, data };
}

export interface ColorTags {
  color_space?: string;
  color_primaries?: string;
  color_transfer?: string;
  color_range?: string;
}

export async function colorTags(file: string): Promise<ColorTags> {
  const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_space,color_primaries,color_transfer,color_range', '-of', 'json', file]);
  return (JSON.parse(r.stdout) as { streams: ColorTags[] }).streams[0] ?? {};
}

/**
 * The film's encode path for one still: PNG → intermediate MP4 (as a shot) → composition tail with `color` →
 * delivery MP4. Returns both files. `review` uses the delivery arguments with a fast preset (the colour path is the
 * same).
 */
export async function encodeThroughDelivery(png: string, dir: string, color: DeliveryColor): Promise<{ intermediate: string; delivery: string }> {
  fs.mkdirSync(dir, { recursive: true });
  const intermediate = path.join(dir, 'intermediate.mp4');
  if (!fs.existsSync(intermediate)) await ffmpeg(['-framerate', '30', '-loop', '1', '-t', '0.2', '-i', png, ...INTERMEDIATE_ARGS, '-an', intermediate]);
  const delivery = path.join(dir, `delivery-${color.replace(/[^a-z0-9]+/gi, '_')}.mp4`);
  const conv = deliveryColorFilter(color);
  await ffmpeg(['-i', intermediate, '-vf', `${conv ? conv + ',' : ''}format=yuv420p`, ...DELIVERY_VIDEO_ARGS, '-an', delivery]);
  return { intermediate, delivery };
}

const lin = (c: ArrayLike<number>): Rgb => [srgbToLinear(c[0] / 255), srgbToLinear(c[1] / 255), srgbToLinear(c[2] / 255)];

/** Mean colour of a rectangle (rgb24 values). */
export function meanRgb(img: RgbImage, x0: number, y0: number, w: number, h: number): [number, number, number] {
  const s = [0, 0, 0];
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * img.width + x) * 3;
      s[0] += img.data[i];
      s[1] += img.data[i + 1];
      s[2] += img.data[i + 2];
    }
  const n = w * h;
  return [s[0] / n, s[1] / n, s[2] / n];
}

/** ΔE*ab between two sRGB (0–255) colours. */
export const deltaE8 = (a: ArrayLike<number>, b: ArrayLike<number>) => deltaE(lin(a), lin(b));

export interface PatchResult {
  name: string;
  kind: Patch['kind'];
  source: number[];
  decoded: number[];
  deltaE: number;
}

/** ΔE of every chart patch (its central half, away from chroma-subsampled edges). */
export function measurePatches(decoded: RgbImage): PatchResult[] {
  const m = PATCH_SIZE / 4;
  return PATCHES.map((p, i) => {
    const x0 = (i % COLS) * PATCH_SIZE + m;
    const y0 = Math.floor(i / COLS) * PATCH_SIZE + m;
    const d = meanRgb(decoded, x0, y0, PATCH_SIZE / 2, PATCH_SIZE / 2);
    return { name: p.name, kind: p.kind, source: p.rgb, decoded: d.map((v) => Math.round(v * 10) / 10), deltaE: Math.round(deltaE8(p.rgb, d) * 100) / 100 };
  });
}

/** Per-pixel ΔE statistics of a decoded image against its source (mean, 95th percentile, max). */
export function imageDeltaE(source: RgbImage, decoded: RgbImage, step = 2): { mean: number; p95: number; max: number } {
  const v: number[] = [];
  for (let y = 0; y < source.height; y += step)
    for (let x = 0; x < source.width; x += step) {
      const i = (y * source.width + x) * 3;
      v.push(deltaE8(source.data.subarray(i, i + 3), decoded.data.subarray(i, i + 3)));
    }
  v.sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 100) / 100;
  return { mean: r(v.reduce((a, b) => a + b, 0) / v.length), p95: r(v[Math.floor(v.length * 0.95)]), max: r(v[v.length - 1]) };
}
