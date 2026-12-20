/**
 * Bloom input clamp — a ceiling on the brightness that may enter the bloom (internal Stage 1 decision D3,
 * global stage 1; docs/engine-evaluation/STAGE1_REVIEW.md §3).
 *
 * Why: a sub-pixel specular glint on a moving glossy surface (testbed-temporal-reference S02, the helmet) is aliased
 * in Three.js: its single pixel jumps between ~17 and ~140 in linear radiance from one frame to the next. The bloom
 * spreads that pixel over hundreds of pixels, so the aliasing of one pixel becomes a flicker of the whole frame.
 * Limiting the luminance a pixel may feed into the bloom bounds the energy any one pixel can spread; the pixel
 * itself is not changed, and a pixel below the ceiling feeds the bloom exactly as before.
 *
 * Opt-in only (look.bloomClamp, `id@version`); absent = no clamp (every existing production). Three.js only: the
 * Cycles Glare is fed by a path-traced, anti-aliased image and does not flicker this way, so Cycles is unchanged.
 * Experimental, so the validator refuses it in ARCHIVE productions.
 */
import type { ComponentMeta } from './manifest.js';

export interface BloomClamp extends ComponentMeta {
  kind: 'bloom-clamp';
  /** linear scene-referred luminance (Rec.709 weights) above which a pixel's bloom input is scaled down to it */
  ceiling: number;
}

const clamp = (id: string, ceiling: number, description: string): BloomClamp => ({
  id,
  version: '1.0.0',
  kind: 'bloom-clamp',
  description,
  dependencies: [],
  renderers: { threejs: 'native', cycles: 'none' },
  notes: 'Cycles is unchanged: its Glare reads a path-traced, anti-aliased image (no single-pixel glint aliasing).',
  status: 'experimental',
  ceiling,
});

export const BLOOM_CLAMPS: BloomClamp[] = [
  // ceiling measured on S02 (docs/engine-evaluation/STAGE1_REVIEW.md §3, "D3 result"): 4 removes the frame flicker
  // ceiling chosen on S02 of testbed-temporal-reference (docs/TEMPORAL_QUALITY.md "Bloom input clamp"): the highest
  // ceiling tried whose residual flicker is negligible (alternating energy 493 → 2.4, no luminance reversals); other
  // bright surfaces change by at most 2/255. 32 removes the glint's halo entirely; 512 keeps more halo but pulses.
  clamp('glint-clamp', 128, 'Bloom input limited to luminance 128: an aliased sub-pixel glint can no longer flicker the whole frame through the bloom.'),
];

/** The GLSL that limits a high-pass input texel to the ceiling (hue kept). `uCeiling` <= 0 disables it. */
export const BLOOM_CLAMP_GLSL = /* glsl */ `
uniform float uCeiling;
vec4 faeClamp( vec4 texel ) {
  if ( uCeiling <= 0.0 ) return texel;
  float l = dot( texel.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  return l > uCeiling ? vec4( texel.rgb * ( uCeiling / l ), texel.a ) : texel;
}`;

/** The same limit in TypeScript (unit tests and docs). */
export function clampBloomInput(rgb: [number, number, number], ceiling: number): [number, number, number] {
  if (ceiling <= 0) return rgb;
  const l = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  return l > ceiling ? (rgb.map((c) => c * (ceiling / l)) as [number, number, number]) : rgb;
}

export { clamp as bloomClampComponent };
