/**
 * Transparency in kept frames (docs/production/VISUAL_QC.md). Kept Three.js frames are RGBA PNGs
 * (src/pipeline/render-backends/threejs.ts, `channels: 'rgba'`) and the encode to yuv420p drops their alpha,
 * keeping each pixel's stored colour, so a hole in the picture (a mesh that did not draw, a clear colour with alpha
 * 0, a material that writes alpha) is not seen as a hole in the film: it shows whatever colour the renderer stored
 * there. `alphaStats` measures, per frame, the share of pixels whose alpha is below 255, and names the worst frame.
 *
 * Report-only: it gives numbers, no verdict, and production QC does not call it (VISUAL_QC.md gives the path to
 * activation). Decoding is ffmpeg's (`format=rgba,alphaextract`): an image without an alpha channel reads as opaque.
 */
import { run } from '../../lib/media/ffmpeg.js';
import { probeImage } from '../../lib/media/image.js';

export interface AlphaFrame {
  file: string;
  width: number;
  height: number;
  /** the file's pixel format carries an alpha channel (a palette PNG is decoded, whatever ffprobe says) */
  alphaChannel: boolean;
  /** share of pixels with alpha below 255 (0 = opaque) */
  transparentShare: number;
  /** share of pixels with alpha 0 (fully transparent) */
  clearShare: number;
  /** the lowest alpha in the frame */
  minAlpha: number;
}

export interface AlphaStats {
  frames: AlphaFrame[];
  /** the frame with the largest transparent share (the first of equals); null without frames */
  worst: { index: number; file: string; transparentShare: number } | null;
  /** frames with any pixel below 255 */
  framesWithTransparency: number;
}

/** Shares of an 8-bit alpha plane (pure). */
export function alphaShare(alpha: Uint8Array): { transparentShare: number; clearShare: number; minAlpha: number } {
  if (!alpha.length) return { transparentShare: 0, clearShare: 0, minAlpha: 255 };
  let below = 0;
  let clear = 0;
  let min = 255;
  for (const a of alpha) {
    if (a < 255) below++;
    if (a === 0) clear++;
    if (a < min) min = a;
  }
  return { transparentShare: below / alpha.length, clearShare: clear / alpha.length, minAlpha: min };
}

/** The alpha plane of an image as 8-bit grey, one byte per pixel. */
export async function readAlpha(file: string): Promise<{ width: number; height: number; alphaChannel: boolean; alpha: Uint8Array }> {
  const info = await probeImage(file);
  const r = await run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'format=rgba,alphaextract', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], {
    binary: true,
  });
  const alpha = new Uint8Array(r.stdoutBuffer!);
  if (alpha.length !== info.width * info.height) throw new Error(`alpha of ${file}: ${alpha.length} bytes, expected ${info.width}×${info.height}`);
  return { width: info.width, height: info.height, alphaChannel: info.alpha, alpha };
}

/** Alpha statistics of each frame, in order, and the worst frame. See the module comment. */
export async function alphaStats(pngFiles: readonly string[]): Promise<AlphaStats> {
  const frames: AlphaFrame[] = [];
  for (const file of pngFiles) {
    const { width, height, alphaChannel, alpha } = await readAlpha(file);
    frames.push({ file, width, height, alphaChannel, ...alphaShare(alpha) });
  }
  let worst: AlphaStats['worst'] = null;
  frames.forEach((f, index) => {
    if (!worst || f.transparentShare > worst.transparentShare) worst = { index, file: f.file, transparentShare: f.transparentShare };
  });
  return { frames, worst, framesWithTransparency: frames.filter((f) => f.transparentShare > 0).length };
}
