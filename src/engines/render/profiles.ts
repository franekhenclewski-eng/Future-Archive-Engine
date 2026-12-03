/**
 * Render quality profiles. "final" is the delivery spec (1080x1920);
 * the lower profiles exist for fast iteration in CPU-only cloud sessions.
 */
import type { QualityProfile } from './runtime/context.js';

export type QualityName = 'final' | 'preview' | 'draft';

export const QUALITY: Record<QualityName, QualityProfile> = {
  final: { width: 1080, height: 1920, samples: 4, shadowMapSize: 2048, textureSize: 1024, particles: 1, ao: true, dof: true, envMap: true },
  preview: { width: 540, height: 960, samples: 2, shadowMapSize: 1024, textureSize: 512, particles: 0.7, ao: false, dof: true, envMap: true },
  draft: { width: 360, height: 640, samples: 0, shadowMapSize: 512, textureSize: 256, particles: 0.5, ao: false, dof: false, envMap: true },
};

// Encoding arguments live in src/lib/media/encoding.ts (shared by the render and editing engines).
export { INTERMEDIATE_ARGS, DELIVERY_VIDEO_ARGS, DELIVERY_AUDIO_ARGS } from '../../lib/media/encoding.js';

/**
 * Memory one render worker needs (headless Chromium + SwiftShader + its x264 encoder), in MB.
 * Measured: Chromium peaks at ~1160 MB (final) and ~750 MB (draft) on the control-centre set; the encoder adds
 * ~150–250 MB at 1080x1920. Used by the pipeline to cap parallel workers so a run never swaps or gets OOM-killed.
 */
export const WORKER_MEMORY_MB: Record<QualityName, number> = { final: 1450, preview: 1100, draft: 900 };
