/**
 * Light falloff models — how the sets' own point and spot lights lose intensity with distance, as one explicit,
 * versioned contract that both renderers follow (docs/LIGHTING.md "Light falloff contract").
 *
 * Background (Part 3, measured): the sets were lit by eye in Three.js with a non-physical falloff, `decay` 1.3–1.8
 * and a range (`distance`) after which a light stops. Cycles' lamps always fall off as 1/d² and have no range, so the
 * same light was about half as bright on the set in Cycles (S03, S06) and the gap depended on the distance.
 *
 *   authored@1.0.0  the set lights as drawn (Three.js: their own decay and range; Cycles: 1/d², no range — the
 *                   documented gap). The same as no falloff model at all: every existing production.
 *   physical@1.0.0  every set point/spot light falls off as 1/d² with no range in Three.js too, so both renderers
 *                   compute the same thing. To keep the exposure where the shot looks, each changed light's intensity
 *                   is scaled so that it delivers the same light as authored at a reference distance: the distance
 *                   to the subject's chest (look subject, else the first character, else the camera target; 1.35 m
 *                   above the ground point) — or half the light's range when the subject is beyond the first half of
 *                   it, so a lamp that only lights its own corner keeps its pool. Clamped to at least 0.5 m.
 *                   1/d² is steeper than the authored decay: nearer the lamp than the reference distance the
 *                   light is now stronger than authored, farther it is weaker, and it no longer stops at the range. The scaled intensity is what the scene contract exports, so Cycles gets it too.
 *
 * Look rig lights (lighting.ts) are already physical (decay 2, no range) and are never changed.
 */
import type { ComponentMeta } from './manifest.js';

export interface FalloffModel extends ComponentMeta {
  kind: 'falloff';
  /** decay exponent of every set point/spot light; null = as authored */
  decay: number | null;
  /** keep the authored range cut-off (`distance`); false = no range */
  range: boolean;
  /** 'reference': scale each changed light to its authored light at the reference distance (module comment) */
  normalize: 'none' | 'reference';
  /** height of the reference point above the subject's ground point, metres */
  referenceHeight: number;
  /** lower limit of the reference distance, metres */
  minReference: number;
}

export const FALLOFF_MODELS: FalloffModel[] = [
  {
    id: 'authored',
    version: '1.0.0',
    kind: 'falloff',
    description: 'Set lights as drawn: Three.js decay and range per light; Cycles 1/d² without range (the legacy behaviour).',
    dependencies: [],
    renderers: { threejs: 'native', cycles: 'approximate' },
    notes: 'Cycles cannot reproduce a decay other than 2 or a range; its set light differs with distance (docs/LIGHTING.md).',
    status: 'stable',
    decay: null,
    range: true,
    normalize: 'none',
    referenceHeight: 1.35,
    minReference: 0.5,
  },
  {
    id: 'physical',
    version: '1.0.0',
    kind: 'falloff',
    description: 'Inverse-square falloff without range for every set point/spot light, intensity matched to the authored light at the subject.',
    dependencies: [],
    renderers: { threejs: 'native', cycles: 'native' },
    notes: 'Both renderers compute the same falloff; the set light away from the reference distance changes (by design).',
    status: 'experimental',
    decay: 2,
    range: false,
    normalize: 'reference',
    referenceHeight: 1.35,
    minReference: 0.5,
  },
];

/**
 * Three.js' distance attenuation of a punctual light (three r155+, lights_pars_begin getDistanceAttenuation):
 * 1 / max(d^decay, 0.01), times the range window (1 − (d / range)⁴)² clamped to [0, 1] when range > 0.
 */
export function threeAttenuation(d: number, decay: number, range: number): number {
  let a = 1 / Math.max(d ** decay, 0.01);
  if (range > 0) {
    const w = Math.min(1, Math.max(0, 1 - (d / range) ** 4));
    a *= w * w;
  }
  return a;
}

/** Reference distance of one light under a model (module comment). */
export function referenceDistance(model: FalloffModel, distanceToSubject: number, range: number): number {
  let d = distanceToSubject;
  if (range > 0 && d > range / 2) d = range / 2;
  return Math.max(model.minReference, d);
}

/**
 * How one set light changes under a model: its new decay and range, and the factor on its intensity (1 = none).
 * Pure; the runtime applies it (runtime/look.ts) and tests check it.
 */
export function falloffAdjustment(model: FalloffModel, light: { decay: number; distance: number }, distanceToSubject: number): { decay: number; distance: number; intensityScale: number } {
  const decay = model.decay ?? light.decay;
  const distance = model.range ? light.distance : 0;
  if (decay === light.decay && distance === light.distance) return { decay, distance, intensityScale: 1 };
  if (model.normalize === 'none') return { decay, distance, intensityScale: 1 };
  const d = referenceDistance(model, distanceToSubject, light.distance);
  const authored = threeAttenuation(d, light.decay, light.distance);
  const now = threeAttenuation(d, decay, distance);
  return { decay, distance, intensityScale: now > 0 ? authored / now : 1 };
}
