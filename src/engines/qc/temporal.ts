/**
 * Temporal stability of frame sequences (docs/TEMPORAL_QUALITY.md).
 *
 * Two kinds of measurement, both on Rec. 709 luma of 8-bit display-referred frames:
 *
 * **Against a reference sequence** (`temporalAgainstReference`; the denoiser benchmark, src/cli/cycles-temporal.ts):
 * the reference is the same frames rendered at a high sample count, so it carries the true motion.
 *  - per-frame PSNR: still-image quality, frame by frame;
 *  - temporal error: RMS over all consecutive pairs of (Iₜ₊₁ − Iₜ) − (Rₜ₊₁ − Rₜ). Real motion is in both terms and
 *    cancels; what remains is change the reference does not have: flicker, crawl, popping. A constant bias (a frame
 *    uniformly darker than the reference) cancels too, because it is in the still PSNR already;
 *  - static flicker: in the pixels where the reference does not change by more than one code value over the whole
 *    window, the RMS frame-to-frame change of the test sequence. This is denoiser flicker and crawl where nothing
 *    moves, the most visible kind;
 *  - mean-luma drift: the standard deviation of the per-frame mean-luma ratio test / reference (exposure pumping).
 *
 * **Without a reference** (`flickerIndex`; sequence QC of any render): the RMS of the second temporal difference
 * Iₜ₊₁ − 2Iₜ + Iₜ₋₁ over the frame, and the largest frame-to-frame jump of the mean luma. Smooth, steady motion has
 * a small second difference; a value that alternates frame to frame (flicker) has a large one. Fast or accelerating
 * motion also raises it, so the index is compared between renders of the same shot, not used as an absolute limit.
 */
import type { ImageLike } from './color-metrics.js';

/** Rec. 709 luma of each pixel (0–255). */
export const lumaPlane = (img: ImageLike): Float32Array => {
  const n = img.width * img.height;
  const out = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 3) out[i] = 0.2126 * img.data[j] + 0.7152 * img.data[j + 1] + 0.0722 * img.data[j + 2];
  return out;
};

const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

function sameSize(seq: ImageLike[], what: string) {
  if (!seq.length) throw new Error(`${what}: empty sequence`);
  for (const f of seq) if (f.width !== seq[0].width || f.height !== seq[0].height) throw new Error(`${what}: frames differ in size`);
}

export interface TemporalReferenceMetrics {
  frames: number;
  /** per-frame PSNR of the luma against the reference frame (dB) */
  psnr: number[];
  psnrMean: number;
  psnrMin: number;
  /** RMS of (ΔI − ΔR) over consecutive pairs, 8-bit code values */
  temporalError: number;
  /** RMS frame-to-frame change of the test in the reference's static pixels, code values */
  staticFlicker: number;
  /** the same for the reference itself (its own residual noise) */
  staticFlickerReference: number;
  /** share of pixels that are static in the reference */
  staticFraction: number;
  /** standard deviation of the per-frame mean-luma ratio test / reference */
  meanDrift: number;
}

/** Temporal metrics of `seq` against a reference sequence of the same frames (see the module comment). */
export function temporalAgainstReference(seq: ImageLike[], ref: ImageLike[], staticThreshold = 1): TemporalReferenceMetrics {
  sameSize(seq, 'sequence');
  sameSize(ref, 'reference');
  if (seq.length !== ref.length) throw new Error(`sequence has ${seq.length} frames, reference ${ref.length}`);
  if (seq[0].width !== ref[0].width || seq[0].height !== ref[0].height) throw new Error('sequence and reference differ in size');
  const I = seq.map(lumaPlane);
  const R = ref.map(lumaPlane);
  const n = I[0].length;
  const T = I.length;
  const psnr = I.map((a, t) => {
    let se = 0;
    for (let i = 0; i < n; i++) se += (a[i] - R[t][i]) ** 2;
    const mse = se / n;
    return mse === 0 ? Infinity : r2(10 * Math.log10((255 * 255) / mse));
  });
  // reference-static pixels: no frame-to-frame change above the threshold anywhere in the window
  const isStatic = new Uint8Array(n).fill(1);
  for (let t = 1; t < T; t++) for (let i = 0; i < n; i++) if (Math.abs(R[t][i] - R[t - 1][i]) > staticThreshold) isStatic[i] = 0;
  let staticCount = 0;
  for (let i = 0; i < n; i++) staticCount += isStatic[i];
  let te = 0;
  let sf = 0;
  let sfr = 0;
  for (let t = 1; t < T; t++)
    for (let i = 0; i < n; i++) {
      const di = I[t][i] - I[t - 1][i];
      const dr = R[t][i] - R[t - 1][i];
      te += (di - dr) ** 2;
      if (isStatic[i]) {
        sf += di * di;
        sfr += dr * dr;
      }
    }
  const pairs = Math.max(1, T - 1);
  const ratios = I.map((a, t) => {
    let sa = 0;
    let sb = 0;
    for (let i = 0; i < n; i++) {
      sa += a[i];
      sb += R[t][i];
    }
    return sb === 0 ? 1 : sa / sb;
  });
  const meanRatio = ratios.reduce((a, b) => a + b, 0) / T;
  const finite = psnr.filter(Number.isFinite);
  return {
    frames: T,
    psnr,
    psnrMean: finite.length ? r2(finite.reduce((a, b) => a + b, 0) / finite.length) : Infinity,
    psnrMin: finite.length ? Math.min(...finite) : Infinity,
    temporalError: T > 1 ? r2(Math.sqrt(te / (pairs * n))) : 0,
    staticFlicker: T > 1 && staticCount ? r2(Math.sqrt(sf / (pairs * staticCount))) : 0,
    staticFlickerReference: T > 1 && staticCount ? r2(Math.sqrt(sfr / (pairs * staticCount))) : 0,
    staticFraction: r4(staticCount / n),
    meanDrift: r4(Math.sqrt(ratios.reduce((a, b) => a + (b - meanRatio) ** 2, 0) / T)),
  };
}

export interface FlickerIndex {
  frames: number;
  /** RMS of the second temporal difference of the luma (code values); 0 for a still or a steady linear change */
  secondDifference: number;
  /** largest |mean luma(t+1) − mean luma(t)| (code values) */
  maxMeanJump: number;
  /** the frame after which that jump happens */
  maxMeanJumpAt: number;
}

/** No-reference flicker index of a sequence (see the module comment). */
export function flickerIndex(seq: ImageLike[]): FlickerIndex {
  sameSize(seq, 'sequence');
  const L = seq.map(lumaPlane);
  const n = L[0].length;
  let s2 = 0;
  let count = 0;
  for (let t = 1; t + 1 < L.length; t++) {
    for (let i = 0; i < n; i++) s2 += (L[t + 1][i] - 2 * L[t][i] + L[t - 1][i]) ** 2;
    count++;
  }
  const means = L.map((a) => a.reduce((x, y) => x + y, 0) / n);
  let jump = 0;
  let at = 0;
  for (let t = 1; t < means.length; t++)
    if (Math.abs(means[t] - means[t - 1]) > jump) {
      jump = Math.abs(means[t] - means[t - 1]);
      at = t - 1;
    }
  return { frames: L.length, secondDifference: count ? r2(Math.sqrt(s2 / (count * n))) : 0, maxMeanJump: r2(jump), maxMeanJumpAt: at };
}
