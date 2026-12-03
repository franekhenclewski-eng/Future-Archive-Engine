/** x264/AAC argument sets for the per-shot intermediates and the delivery file. Pure data, no imports. */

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
