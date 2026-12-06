/**
 * Image fidelity against a reference render (sampling and denoising benchmark, src/cli/cycles-sampling.ts):
 * PSNR on the display-referred Rec. 709 luma and a mean-luminance ratio, so a setting that only darkens or brightens
 * (bias) is told apart from one that adds noise (variance).
 */
import type { ImageLike } from './color-metrics.js';

const luma = (d: Uint8Array, i: number) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

export interface Fidelity {
  /** peak signal-to-noise ratio of the luma against the reference (dB; Infinity when identical) */
  psnr: number;
  /** root mean square luma error (8-bit code values) */
  rmse: number;
  /** mean luma of the image / mean luma of the reference */
  meanRatio: number;
}

export function fidelity(img: ImageLike, ref: ImageLike): Fidelity {
  if (img.width !== ref.width || img.height !== ref.height) throw new Error(`size ${img.width}x${img.height} vs reference ${ref.width}x${ref.height}`);
  let se = 0;
  let sa = 0;
  let sb = 0;
  const n = img.width * img.height;
  for (let i = 0; i < n * 3; i += 3) {
    const a = luma(img.data, i);
    const b = luma(ref.data, i);
    se += (a - b) ** 2;
    sa += a;
    sb += b;
  }
  const mse = se / n;
  const r = (x: number, k = 100) => Math.round(x * k) / k;
  return { psnr: mse === 0 ? Infinity : r(10 * Math.log10((255 * 255) / mse)), rmse: r(Math.sqrt(mse)), meanRatio: sb === 0 ? 1 : r(sa / sb, 1000) };
}
