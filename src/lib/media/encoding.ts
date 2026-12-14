/** x264/AAC argument sets for the per-shot intermediates and the delivery file, and the delivery colour filter. */
import type { DeliveryColor } from '../../core/delivery.js';

export type { DeliveryColor };

/** Intermediate (per-shot) encode: visually lossless, fast to decode for the editor. */
export const INTERMEDIATE_ARGS = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '12', '-pix_fmt', 'yuv420p', '-tune', 'grain'];

/** Delivery encode for Shorts / Reels. */
export const DELIVERY_VIDEO_ARGS = [
  '-c:v',
  'libx264',
  '-preset',
  'slow',
  // Rate: the film grain is near-incompressible. Measured on the grainiest shot (S08):
  //   CRF 18 grain 62 Mb/s · VBV-capped 12 Mb/s → SSIM 0.901 · CRF 22 film 12.7 Mb/s → SSIM 0.902.
  // VBV (-maxrate) makes multi-threaded x264 non-deterministic (measured), CRF does not —
  // so we use CRF 22 and get a bit-reproducible delivery file at ~10 Mb/s average.
  '-crf',
  '22',
  '-profile:v',
  'high',
  '-level:v',
  '4.2',
  '-pix_fmt',
  'yuv420p',
  '-tune',
  'film',
  '-movflags',
  '+faststart',
  '-colorspace',
  'bt709',
  '-color_primaries',
  'bt709',
  '-color_trc',
  'bt709',
  '-color_range',
  'tv',
];
/**
 * The frame rates a film may have (spec.format.fps, whole frames per second; the validator refuses any other). 24 is
 * the lowest of the common delivery rates (24, 25, 30, 48, 50, 60); 60 is the highest of them that the delivery
 * encode's H.264 level 4.2 holds at the final size: 1080x1920 is 8160 macroblocks a frame and level 4.2 allows 522,240
 * a second, 64 frames.
 */
export const DELIVERY_FPS = Object.freeze({ min: 24, max: 60 });

/**
 * What the H.264 level the delivery encode declares (`-level:v` in DELIVERY_VIDEO_ARGS) allows, from Table A-1 of the
 * standard: macroblocks (16x16) a frame and a second. libx264 encodes a larger frame or rate anyway, with only a warning
 * ("frame MB size > level limit"), into a stream labelled with the level it breaks, so the validator refuses such a
 * format. 8,704 a frame at DELIVERY_FPS.max is exactly the rate limit, so a frame inside the level is inside it at every
 * frame rate a film may have.
 */
export const DELIVERY_LEVEL = Object.freeze({ level: '4.2', maxFrameMacroblocks: 8704, maxMacroblocksPerSecond: 522_240 });

/** Macroblocks (16x16) in a frame of this size, as H.264 counts them (partial ones whole). */
export const frameMacroblocks = (width: number, height: number): number => Math.ceil(width / 16) * Math.ceil(height / 16);

/**
 * The filter that turns the composed (BT.601) YUV into the delivery matrix (src/core/delivery.ts); '' for legacy
 * (nothing is added). bt709@1.0.0: limited range in and out, matrix only (sRGB and BT.709 share primaries; the
 * transfer tag stays bt709 as in legacy), with accurate rounding and full chroma interpolation: without them the
 * YUV → YUV conversion of swscale (ffmpeg 6.1) costs about 4 code values on a saturated green (measured).
 */
export function deliveryColorFilter(color: DeliveryColor = 'legacy'): string {
  if (color === 'legacy') return '';
  return 'scale=in_color_matrix=bt601:out_color_matrix=bt709:in_range=tv:out_range=tv:flags=accurate_rnd+full_chroma_int';
}

export const DELIVERY_AUDIO_ARGS = ['-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2'];

/**
 * Review encode for draft and preview films: the delivery settings with a fast preset. Measured on 10 s of
 * ARCHIVE 001: 3.5 s instead of 13.8 s (4×), SSIM 0.965 instead of 0.978 against the source. CRF without VBV
 * stays deterministic. Never used for final quality.
 */
export const REVIEW_VIDEO_ARGS = DELIVERY_VIDEO_ARGS.map((a, i, all) => (all[i - 1] === '-preset' ? 'veryfast' : all[i - 1] === '-crf' ? '23' : a));
