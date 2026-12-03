/**
 * Render quality profiles. "final" is the delivery spec (1080x1920);
 * the lower profiles exist for fast iteration in CPU-only cloud sessions.
 */
import type { QualityProfile } from '../3d/runtime/context.js';

export type QualityName = 'final' | 'preview' | 'draft';

export const QUALITY: Record<QualityName, QualityProfile> = {
  final: { width: 1080, height: 1920, samples: 4, shadowMapSize: 2048, textureSize: 1024, particles: 1, ao: true, dof: true, envMap: true },
  preview: { width: 540, height: 960, samples: 2, shadowMapSize: 1024, textureSize: 512, particles: 0.7, ao: false, dof: true, envMap: true },
  draft: { width: 360, height: 640, samples: 0, shadowMapSize: 512, textureSize: 256, particles: 0.5, ao: false, dof: false, envMap: true },
};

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
export const DELIVERY_AUDIO_ARGS = ['-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2'];

/**
 * Memory one render worker needs (headless Chromium + SwiftShader + its x264 encoder), in MB.
 * Measured: Chromium peaks at ~1160 MB (final) and ~750 MB (draft) on the control-centre set; the encoder adds
 * ~150–250 MB at 1080x1920. Used by the pipeline to cap parallel workers so a run never swaps or gets OOM-killed.
 */
export const WORKER_MEMORY_MB: Record<QualityName, number> = { final: 1450, preview: 1100, draft: 900 };
