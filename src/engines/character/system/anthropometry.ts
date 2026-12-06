/**
 * Human foundation, proportions (docs/character-system/GENERATION_MODEL.md §Human foundation): body parameters →
 * joint-centre skeleton proportions in metres, and the plausibility check every generated body must pass.
 *
 * Foundation table `fae-anthro@1.0.0`: joint-centre heights and segment lengths as fractions of stature, at both ends
 * of the skeletal-form axis. The values are measured, not invented: they are the CC0 MakeHuman base mesh as this
 * repository builds it (identity assets in the reference pose P0, src/engines/character/measurements.json), at
 * skeletal form 0 (researcher-hb04, MakeHuman gender 0) and 1 (operator-ops11, gender 1), proportions 0.5.
 * Intermediate forms interpolate linearly. Joint-centre lengths are shorter than the bone or surface lengths of
 * anthropometric tables (the shoulder joint lies inside the acromion), so they are compared with ranges, below.
 *
 * Variation is in standard deviations. The coefficients of variation (CV) are engineering estimates of adult spread
 * (2–4.5 % per segment), not a dataset. The plausibility ranges are engineering bounds for joint-centre ratios, not
 * population percentiles: they contain the MakeHuman calibration bodies and ±2.5 SD on any one axis at either
 * skeletal form and frame (both tested), and they catch gross errors (a forearm half again too long). Fitting them to
 * an anthropometric survey is a later step (docs/character-system/KNOWN_LIMITATIONS.md).
 *
 * Stature is held fixed: longer legs mean a shorter trunk, a longer neck lowers the shoulders, a larger head lowers
 * the chin into the neck. Build and muscularity change girth, never these lengths.
 */
import type { BodySpec, BodyVariation } from './spec.js';

export const FOUNDATION_ID = 'fae-anthro';
export const FOUNDATION_VERSION = '1.0.0';

/** Joint-centre ratios of stature, P0, at skeletal form 0 and 1 (MakeHuman CC0, measured in this repository). */
export const FOUNDATION = {
  eyeHeight: [0.9599, 0.9628],
  shoulderHeight: [0.8162, 0.8227],
  shoulderHalfWidth: [0.0973, 0.1176],
  upperArm: [0.1463, 0.144],
  forearm: [0.134, 0.1546],
  hand: [0.1048, 0.1206],
  hipHeight: [0.5423, 0.5607],
  hipHalfWidth: [0.0577, 0.0627],
  kneeHeight: [0.3112, 0.3156],
  ankleHeight: [0.0619, 0.0605],
  /** vertex to chin; MakeHuman does not report it: anthropometric head height (~0.13 of stature) */
  headHeight: [0.128, 0.13],
  /** heel to toe tip (surface); anthropometric (~0.15 of stature) */
  footLength: [0.148, 0.152],
} as const satisfies Record<string, readonly [number, number]>;

/** Coefficient of variation per SD of each variation parameter. */
export const VARIATION_CV: Required<Record<keyof BodyVariation, number>> = {
  legLength: 0.02,
  neckLength: 0.006,
  armLength: 0.035,
  shoulderWidth: 0.045,
  hipWidth: 0.05,
  headSize: 0.035,
  handSize: 0.04,
  footSize: 0.04,
};

/** Frame 0 → 1 widens the shoulders and narrows the pelvis by these fractions at the extremes (0.5 neutral). */
const FRAME_SHOULDER = 0.08;
const FRAME_HIP = 0.06;

export interface Proportions {
  foundation: string;
  height: number;
  skeletalForm: number;
  /** joint-centre heights above the floor (m) */
  heights: { eye: number; chin: number; shoulder: number; hip: number; knee: number; ankle: number };
  /** segment lengths (m) */
  segments: { upperArm: number; forearm: number; hand: number; thigh: number; shin: number; neck: number; head: number; foot: number };
  /** half widths between joint centres (m) */
  widths: { shoulder: number; hip: number };
  /** girth indices 0..1 for the geometry layer (from build and muscularity; not anthropometric lengths) */
  girth: { torso: number; limbs: number };
}

const lerp = (a: readonly [number, number], t: number) => a[0] + (a[1] - a[0]) * t;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

/** The skeletal form used when a spec leaves it open (the resolver draws one from the seed; see resolve.ts). */
export function proportions(body: BodySpec & { skeletalForm: number }): Proportions {
  const H = body.height;
  const t = body.skeletalForm;
  const v = (k: keyof BodyVariation) => 1 + (body.variation?.[k] ?? 0) * VARIATION_CV[k];
  const f = (k: keyof typeof FOUNDATION) => lerp(FOUNDATION[k], t);

  const head = f('headHeight') * v('headSize');
  const eyeFromTop = (1 - f('eyeHeight')) / f('headHeight'); // the eye's place inside the head, kept as the head scales
  const eye = 1 - eyeFromTop * head;
  const chin = 1 - head;
  // a longer neck lowers the shoulders (by the neck's own CV of stature)
  const shoulder = f('shoulderHeight') - (v('neckLength') - 1);
  const hip = f('hipHeight') * v('legLength');
  const legScale = hip / f('hipHeight');
  const knee = f('kneeHeight') * legScale;
  const ankle = f('ankleHeight');
  const arm = v('armLength');
  const frame = body.frame - 0.5;

  return {
    foundation: `${FOUNDATION_ID}@${FOUNDATION_VERSION}`,
    height: H,
    skeletalForm: t,
    heights: { eye: r4(eye * H), chin: r4(chin * H), shoulder: r4(shoulder * H), hip: r4(hip * H), knee: r4(knee * H), ankle: r4(ankle * H) },
    segments: {
      upperArm: r4(f('upperArm') * arm * H),
      forearm: r4(f('forearm') * arm * H),
      hand: r4(f('hand') * v('handSize') * H),
      thigh: r4((hip - knee) * H),
      shin: r4((knee - ankle) * H),
      neck: r4((chin - shoulder) * H),
      head: r4(head * H),
      foot: r4(f('footLength') * v('footSize') * H),
    },
    widths: {
      shoulder: r4(f('shoulderHalfWidth') * v('shoulderWidth') * (1 + 2 * frame * FRAME_SHOULDER) * H),
      hip: r4(f('hipHalfWidth') * v('hipWidth') * (1 - 2 * frame * FRAME_HIP) * H),
    },
    girth: { torso: r4(0.6 * body.build + 0.4 * body.muscularity), limbs: r4(0.5 * body.build + 0.5 * body.muscularity) },
  };
}

/** Plausible adult ranges, as fractions of stature (joint centres) or as indices. */
export const PLAUSIBLE = {
  eye: [0.925, 0.975],
  chin: [0.84, 0.89],
  shoulder: [0.79, 0.85],
  hip: [0.48, 0.6],
  knee: [0.26, 0.345],
  ankle: [0.035, 0.07],
  upperArm: [0.13, 0.2],
  forearm: [0.12, 0.17],
  hand: [0.09, 0.135],
  thigh: [0.2, 0.27],
  shin: [0.21, 0.28],
  neck: [0.025, 0.09],
  head: [0.115, 0.15],
  foot: [0.13, 0.17],
  shoulderHalfWidth: [0.075, 0.145],
  hipHalfWidth: [0.045, 0.08],
  /** shoulder to fingertip, of stature */
  reach: [0.36, 0.46],
  /** shin ÷ thigh */
  cruralIndex: [0.9, 1.2],
  /** forearm ÷ upper arm */
  brachialIndex: [0.8, 1.15],
  /** (upper arm + forearm) ÷ (thigh + shin), joint centres */
  intermembralIndex: [0.52, 0.78],
  /** shoulder half width ÷ hip half width */
  shoulderHipRatio: [1.2, 2.6],
} as const satisfies Record<string, readonly [number, number]>;

export interface ProportionIssue {
  measure: keyof typeof PLAUSIBLE | 'variation';
  value: number;
  range?: readonly [number, number];
  severity: 'error' | 'warning';
  message: string;
}

/** Measures of a proportion set, as ratios of stature or as indices (the keys of PLAUSIBLE). */
export function proportionMeasures(p: Pick<Proportions, 'height' | 'heights' | 'segments' | 'widths'>): Record<keyof typeof PLAUSIBLE, number> {
  const H = p.height;
  const s = p.segments;
  return {
    eye: p.heights.eye / H,
    chin: p.heights.chin / H,
    shoulder: p.heights.shoulder / H,
    hip: p.heights.hip / H,
    knee: p.heights.knee / H,
    ankle: p.heights.ankle / H,
    upperArm: s.upperArm / H,
    forearm: s.forearm / H,
    hand: s.hand / H,
    thigh: s.thigh / H,
    shin: s.shin / H,
    neck: s.neck / H,
    head: s.head / H,
    foot: s.foot / H,
    shoulderHalfWidth: p.widths.shoulder / H,
    hipHalfWidth: p.widths.hip / H,
    reach: (s.upperArm + s.forearm + s.hand) / H,
    cruralIndex: s.shin / s.thigh,
    brachialIndex: s.forearm / s.upperArm,
    intermembralIndex: (s.upperArm + s.forearm) / (s.thigh + s.shin),
    shoulderHipRatio: p.widths.shoulder / p.widths.hip,
  };
}

/** Anatomical plausibility of a body: every measure inside its adult range; extreme variation is flagged. */
export function proportionIssues(p: Proportions, variation?: BodyVariation): ProportionIssue[] {
  const out: ProportionIssue[] = [];
  const m = proportionMeasures(p);
  for (const k of Object.keys(PLAUSIBLE) as Array<keyof typeof PLAUSIBLE>) {
    const [lo, hi] = PLAUSIBLE[k];
    const x = m[k];
    if (x < lo || x > hi) out.push({ measure: k, value: r4(x), range: PLAUSIBLE[k], severity: 'error', message: `${k} ${r4(x)} is outside the plausible adult range ${lo}–${hi}` });
  }
  for (const [k, sd] of Object.entries(variation ?? {}))
    if (Math.abs(sd as number) > 2) out.push({ measure: 'variation', value: sd as number, severity: 'warning', message: `${k} is ${sd} SD from the mean: rare in adults, check it is intended` });
  return out;
}
