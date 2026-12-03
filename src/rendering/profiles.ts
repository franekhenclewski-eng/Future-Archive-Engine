/**
 * Render quality profiles. "final" is the delivery spec (1080x1920);
 * the lower profiles exist for fast iteration in CPU-only cloud sessions.
 */
import type { QualityProfile } from '../3d/runtime/context.js';

export type QualityName = 'final' | 'preview' | 'draft';

export const QUALITY: Record<QualityName, QualityProfile> = {
  final: { width: 1080, height: 1920, samples: 4, shadowMapSize: 2048, textureSize: 1024, particles: 1 },
  preview: { width: 540, height: 960, samples: 2, shadowMapSize: 1024, textureSize: 512, particles: 0.7 },
  draft: { width: 360, height: 640, samples: 0, shadowMapSize: 512, textureSize: 256, particles: 0.5 },
};

/** Intermediate (per-shot) encode: visually lossless, fast to decode for the editor. */
export const INTERMEDIATE_ARGS = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '12', '-pix_fmt', 'yuv420p', '-tune', 'grain'];

/** Delivery encode for Shorts / Reels. */
export const DELIVERY_VIDEO_ARGS = [
  '-c:v',
  'libx264',
  '-preset',
  'slow',
  '-crf',
  '18',
  // film grain is expensive to encode; cap the rate so a 45 s short stays ~70 MB (platforms re-encode anyway)
  '-maxrate',
  '12M',
  '-bufsize',
  '24M',
  '-profile:v',
  'high',
  '-level:v',
  '4.2',
  '-pix_fmt',
  'yuv420p',
  '-tune',
  'grain',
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
