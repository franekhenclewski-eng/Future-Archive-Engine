/**
 * The one way the tools read and write still images as 8-bit RGB (docs/COLOR_MANAGEMENT.md, "Reading images").
 *
 * What `readRgb` returns, explicitly:
 *  - **channels**: R, G, B interleaved, row-major, 8 bits each, no alpha (`RgbImage`).
 *  - **values as stored, no transfer function applied**: an sRGB-encoded PNG gives its sRGB code values; nothing is
 *    linearised, graded or tone-mapped. Callers that need linear light convert (`core/look/color.ts srgbToLinear`).
 *  - **alpha**: by default an image with alpha is refused (`alpha: 'reject'`), because what the colour of a
 *    transparent pixel means is the caller's decision. `'drop'` keeps the stored colour and ignores alpha (ffmpeg's
 *    rgba→rgb24 conversion: no premultiplication); `'over-black'` composites onto black (colour × alpha).
 *  - **grey images** are expanded to R = G = B; **16-bit** images are reduced to 8 bits (ffmpeg's conversion).
 *  - **YUV sources** (video files) are converted with the matrix and range the stream is tagged with (BT.601 when
 *    untagged) using accurate rounding and full chroma interpolation, as a tag-honouring player does.
 *  - **scaling** only when a size is given, with the named filter (default `area`, box averaging).
 *  - **errors**: a missing file, a decode failure or a byte count that does not match the size reject the promise.
 *
 * Every consumer that used its own ffmpeg reader (lookref, parity, cycles-sampling, colorcheck) goes through this
 * module with the options that reproduce its earlier command line (tests/image-io.test.ts compares the bytes).
 */
import fs from 'node:fs';
import { ffmpeg, run } from './ffmpeg.js';

export interface RgbImage {
  width: number;
  height: number;
  /** rgb24: 8-bit code values as stored (sRGB-encoded for our PNGs), RGB interleaved, row-major */
  data: Uint8Array;
}

export type AlphaPolicy = 'reject' | 'drop' | 'over-black';

export interface ReadRgbOptions {
  /** output size; both or neither. Without them the image's own size. */
  width?: number;
  height?: number;
  /** scaling filter when a size is given (default area) */
  filter?: 'area' | 'lanczos' | 'bilinear' | 'neighbor';
  /** what to do with an alpha channel (default reject) */
  alpha?: AlphaPolicy;
  /**
   * accurate conversion of YUV sources (swscale accurate_rnd + full_chroma_int), as a tag-honouring player decodes;
   * default true for video files, irrelevant for RGB PNGs
   */
  accurate?: boolean;
}

export interface ImageInfo {
  width: number;
  height: number;
  pixFmt: string;
  /** the pixel format carries an alpha channel */
  alpha: boolean;
  /** one channel (grey) */
  grey: boolean;
  /** YUV (a video frame or a YUV still) */
  yuv: boolean;
  /** bits of the deepest component (rgb565: 6); names without le/be (rgb8, rgb4, monow) and the Bayer formats give 8 or 16 */
  bitsPerComponent: number;
}

/**
 * Pixel formats whose name ends in a number that is not the depth of a component: the bits of a whole pixel (rgb48,
 * ayuv64, xv36, nv20) or one digit for each component (rgb565: 5, 6 and 5 bits). The value is the depth of their deepest
 * component, as `ffmpeg -pix_fmts` lists it.
 */
const NAMED_DEPTH: Record<string, number> = {
  rgb48: 16,
  bgr48: 16,
  rgba64: 16,
  bgra64: 16,
  ayuv64: 16,
  xv36: 12,
  xv30: 10,
  nv20: 10,
  rgb565: 6,
  bgr565: 6,
  rgb555: 5,
  bgr555: 5,
  rgb444: 4,
  bgr444: 4,
};

/** Pixel format facts from ffprobe's pix_fmt name. */
export function pixFmtInfo(pixFmt: string): Pick<ImageInfo, 'alpha' | 'grey' | 'yuv' | 'bitsPerComponent'> {
  const f = pixFmt.toLowerCase();
  // pal8 is not counted: ffmpeg reports a PNG palette as pal8 with or without transparency
  const alpha = /^(rgba|bgra|argb|abgr|ya\d|yuva|gbrap)/.test(f);
  const grey = /^(gray|ya\d)/.test(f);
  const yuv = /^(yuv|yuva|yuvj|nv\d|yuyv|uyvy)/.test(f);
  const deep = /(\d+)(le|be)$/.exec(f);
  const bits = NAMED_DEPTH[f.replace(/(le|be)$/, '')] ?? (deep ? Number(deep[1].slice(-2)) : 8);
  return { alpha, grey, yuv, bitsPerComponent: bits };
}

export async function probeImage(file: string): Promise<ImageInfo> {
  if (!fs.existsSync(file)) throw new Error(`image not found: ${file}`);
  const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,pix_fmt', '-of', 'json', file]);
  const s = (JSON.parse(r.stdout) as { streams: { width?: number; height?: number; pix_fmt?: string }[] }).streams[0];
  if (!s?.width || !s.height || !s.pix_fmt) throw new Error(`not an image: ${file}`);
  return { width: s.width, height: s.height, pixFmt: s.pix_fmt, ...pixFmtInfo(s.pix_fmt) };
}

/** The ffmpeg filter chain readRgb uses for these options (exported for the tests). */
export function readFilter(info: Pick<ImageInfo, 'alpha' | 'yuv'>, opts: ReadRgbOptions): string[] {
  const parts: string[] = [];
  if (info.alpha && opts.alpha === 'over-black') parts.push('premultiply=inplace=1');
  if (opts.width !== undefined) parts.push(`scale=${opts.width}:${opts.height}:flags=${opts.filter ?? 'area'}`);
  if (info.yuv && (opts.accurate ?? true)) parts.push('scale=flags=accurate_rnd+full_chroma_int', 'format=rgb24');
  return parts.length ? ['-vf', parts.join(',')] : [];
}

/** Read the first frame of an image or video file as 8-bit RGB. See the module comment for what the values mean. */
export async function readRgb(file: string, opts: ReadRgbOptions = {}): Promise<RgbImage> {
  if ((opts.width === undefined) !== (opts.height === undefined)) throw new Error('readRgb: give both width and height, or neither');
  const info = await probeImage(file);
  const alpha = opts.alpha ?? 'reject';
  if (info.alpha && alpha === 'reject') throw new Error(`${file} has an alpha channel (${info.pixFmt}): pass alpha 'drop' or 'over-black'`);
  const width = opts.width ?? info.width;
  const height = opts.height ?? info.height;
  const r = await run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-frames:v', '1', ...readFilter(info, opts), '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], {
    binary: true,
  });
  const data = new Uint8Array(r.stdoutBuffer!);
  if (data.length !== width * height * 3) throw new Error(`decode ${file}: ${data.length} bytes, expected ${width}×${height}×3 = ${width * height * 3}`);
  return { width, height, data };
}

export interface RgbaImage {
  width: number;
  height: number;
  /** rgba: 8-bit code values as stored, RGBA interleaved, row-major */
  data: Uint8Array;
}

/** Read the first frame of an image as 8-bit RGBA (straight alpha; an image without alpha reads as opaque). */
export async function readRgba(file: string): Promise<RgbaImage> {
  const info = await probeImage(file);
  const r = await run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { binary: true });
  const data = new Uint8Array(r.stdoutBuffer!);
  if (data.length !== info.width * info.height * 4) throw new Error(`decode ${file}: ${data.length} bytes, expected ${info.width}×${info.height}×4`);
  return { width: info.width, height: info.height, data };
}

/** Write 8-bit RGB as a PNG (rgb24, lossless). */
export async function writeRgbPng(img: RgbImage, file: string): Promise<void> {
  if (img.data.length !== img.width * img.height * 3) throw new Error(`writeRgbPng: ${img.data.length} bytes for ${img.width}×${img.height}`);
  const raw = `${file}.rgb`;
  fs.writeFileSync(raw, img.data);
  try {
    await ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${img.width}x${img.height}`, '-i', raw, file]);
  } finally {
    fs.rmSync(raw, { force: true });
  }
}

export interface ReadFramesOptions extends ReadRgbOptions {
  /** first frame to read (0-based, default 0) */
  from?: number;
  /** how many frames (default: to the end) */
  count?: number;
}

/**
 * Read consecutive frames of a video as 8-bit RGB, with the same conversion as readRgb (tagged matrix, accurate
 * rounding, optional scaling). Every frame is decoded, none dropped or duplicated (passthrough timing).
 */
export async function readFramesRgb(file: string, opts: ReadFramesOptions = {}): Promise<RgbImage[]> {
  if ((opts.width === undefined) !== (opts.height === undefined)) throw new Error('readFramesRgb: give both width and height, or neither');
  const info = await probeImage(file);
  const width = opts.width ?? info.width;
  const height = opts.height ?? info.height;
  const from = opts.from ?? 0;
  const filter = readFilter(info, opts);
  const select = from > 0 ? `select=gte(n\\,${from})` : '';
  const vf = [select, ...(filter.length ? [filter[1]] : [])].filter(Boolean).join(',');
  const r = await run(
    'ffmpeg',
    [
      '-hide_banner',
      '-nostdin',
      '-v',
      'error',
      '-i',
      file,
      ...(vf ? ['-vf', vf] : []),
      '-fps_mode',
      'passthrough',
      ...(opts.count ? ['-frames:v', String(opts.count)] : []),
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    { binary: true },
  );
  const buf = r.stdoutBuffer!;
  const size = width * height * 3;
  if (buf.length % size !== 0) throw new Error(`decode ${file}: ${buf.length} bytes is not a whole number of ${width}×${height} frames`);
  const out: RgbImage[] = [];
  for (let o = 0; o < buf.length; o += size) out.push({ width, height, data: new Uint8Array(buf.subarray(o, o + size)) });
  return out;
}
