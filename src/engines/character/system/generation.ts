/**
 * Body generation requests (Stage 2 Part II, docs/character-system/BLENDER_GENERATION_PIPELINE.md): a resolved
 * character specification → the exact instructions a geometry provider executes, plus the tolerances its measured
 * result is judged by (gate C1, C4).
 *
 * The FAE character system owns every decision here; a provider only executes. The request holds:
 *  - shape-target weights (MakeHuman CC0 targets, by file name): sex blend, the muscle × weight macro grid, soft-tissue
 *    shape (chest, waist, hips, V shape), face structure, hands;
 *  - the stature and the joint-centre proportions the skeleton must reach (fae-anthro, per side for asymmetry);
 *  - the presentation settings of the views.
 * Its hash (`requestHash`) is the cache key of the geometry: equal requests build equal bodies.
 *
 * Providers are adapters (`BODY_PROVIDERS`). One exists: `mh-skeletal@1.1.1`, executed in Blender (role
 * `generation`, config/blender.json) by src/engines/character/generation/blender/body_gen.py.
 */
import crypto from 'node:crypto';
import { foundationFor, plausibleFor, proportions, proportionMeasures, type FoundationVersion, type PLAUSIBLE, type Proportions } from './anthropometry.js';
import { rng } from './representation.js';
import type { CharacterSpec } from './spec.js';
import { stableJson } from '../identity.js';

export const GENERATION_REQUEST_SCHEMA = '1.0.0';

export interface BodyProvider {
  id: string;
  version: string;
  /** execution environment (config/blender.json role) */
  blenderRole: 'generation';
  script: string;
  /** what the provider can vary (anything else in a request is refused) */
  capabilities: Array<'macro' | 'skeleton' | 'shape' | 'face' | 'hands' | 'asymmetry'>;
  licence: string;
}

export const BODY_PROVIDERS: Record<string, BodyProvider> = {
  'mh-skeletal': {
    id: 'mh-skeletal',
    version: '1.1.1',
    blenderRole: 'generation',
    script: 'src/engines/character/generation/blender/body_gen.py',
    capabilities: ['macro', 'skeleton', 'shape', 'face', 'hands', 'asymmetry'],
    licence: 'FAE code; MakeHuman CC0-1.0 assets (mesh, targets, skeleton, weights), no MakeHuman code',
  },
};

export const DEFAULT_PROVIDER = 'mh-skeletal';

/** Per-side targets of the skeleton solve (metres). */
export interface SideTargets {
  upperArm: number;
  forearm: number;
  hand: number;
  thigh: number;
  shin: number;
  foot: number;
  shoulderHalfWidth: number;
  hipHalfWidth: number;
}

export interface BodyRequest {
  schema: typeof GENERATION_REQUEST_SCHEMA;
  id: string;
  provider: string;
  providerVersion: string;
  seed: number;
  height: number;
  macro: { gender: number; muscle: number; weight: number; proportions: number };
  targetWeights: Record<string, number>;
  proportions: { foundation: string; heights: Proportions['heights']; segments: Proportions['segments']; widths: Proportions['widths']; sides: { L: SideTargets; R: SideTargets } };
  asymmetry: { amount: number; factors: { L: Record<string, number>; R: Record<string, number> } };
  views: { enabled: boolean; samples: number };
  requestHash?: string;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

/**
 * MakeHuman macro targets for a young adult: sex blend × the full muscle × weight grid (min / average / max at 0,
 * 0.5, 1, linear in between, as MakeHuman's own macro modifier), the ideal-proportions target, and an equal
 * ethnic-base blend. The average-muscle average-weight target is the base (zero) and is left out.
 */
export function macroTargets(gender: number, muscle: number, weight: number, proportionsW = 0.5): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (k: string, w: number) => {
    if (w > 1e-6) out[k] = r6((out[k] ?? 0) + w);
  };
  const sexes: Array<[string, number]> = [
    ['female', 1 - gender],
    ['male', gender],
  ];
  const levels = (x: number, names: [string, string, string]): Array<[string, number]> =>
    x < 0.5
      ? [
          [names[0], (0.5 - x) * 2],
          [names[1], 1 - (0.5 - x) * 2],
        ]
      : [
          [names[1], 1 - (x - 0.5) * 2],
          [names[2], (x - 0.5) * 2],
        ];
  for (const e of ['african', 'asian', 'caucasian']) for (const [s, sw] of sexes) add(`${e}-${s}-young`, sw / 3);
  for (const [s, sw] of sexes) {
    for (const [m, mw] of levels(muscle, ['minmuscle', 'averagemuscle', 'maxmuscle']))
      for (const [w, ww] of levels(weight, ['minweight', 'averageweight', 'maxweight'])) {
        if (m === 'averagemuscle' && w === 'averageweight') continue;
        add(`universal-${s}-young-${m}-${w}`, sw * mw * ww);
      }
    add(`${s}-young-averagemuscle-averageweight-idealproportions`, sw * proportionsW);
  }
  return out;
}

/** A signed SD value → the decr/incr pair of a target (|sd| = 2.5 → full target). */
function pair(out: Record<string, number>, base: string, sd: number | undefined, neg = 'decr', pos = 'incr', scale = 1) {
  if (!sd) return;
  const w = clamp(Math.abs(sd) / 2.5, 0, 1) * scale;
  const k = `${base}-${sd < 0 ? neg : pos}`;
  out[k] = r6((out[k] ?? 0) + w);
}

/** Soft-tissue, face and hand targets of a spec (asymmetry: per-side offsets of the paired face targets). */
export function surfaceTargets(spec: CharacterSpec, asym: { L: Record<string, number>; R: Record<string, number> }): Record<string, number> {
  const out: Record<string, number> = {};
  const sh = spec.body.shape ?? {};
  pair(out, 'measure-bust-circ', sh.chest);
  pair(out, 'measure-waist-circ', sh.waist);
  pair(out, 'measure-hips-circ', sh.hips);
  pair(out, 'torso-vshape', sh.vShape);
  const f = spec.head.structure ?? {};
  pair(out, 'head-scale-vert', f.faceLength);
  pair(out, 'head-scale-horiz', f.headWidth);
  pair(out, 'chin-bones', f.jawWidth);
  pair(out, 'chin-prominent', f.chin);
  pair(out, 'chin-height', f.chinHeight);
  pair(out, 'nose-scale-vert', f.noseLength);
  pair(out, 'nose-scale-horiz', f.noseWidth);
  pair(out, 'mouth-scale-horiz', f.mouthWidth);
  pair(out, 'mouth-lowerlip-volume', f.lipFullness);
  pair(out, 'mouth-upperlip-volume', f.lipFullness);
  pair(out, 'forehead-trans', f.browRidge, 'backward', 'forward');
  for (const s of ['l', 'r'] as const) {
    const S = s === 'l' ? 'L' : 'R';
    const a = asym[S];
    pair(out, `${s}-cheek-bones`, (f.cheekbones ?? 0) + (a.cheek ?? 0));
    pair(out, `${s}-eye-trans`, (f.eyeSpacing ?? 0) + (a.eyeSpacing ?? 0), 'in', 'out');
    pair(out, `${s}-eye-scale`, (f.eyeSize ?? 0) + (a.eyeSize ?? 0));
    pair(out, `${s}-ear-scale`, (f.earSize ?? 0) + (a.earSize ?? 0));
    pair(out, `${s}-hand-fingers-length`, spec.body.variation?.fingerLength);
    pair(out, `${s}-hand-fingers-diameter`, spec.body.variation?.fingerThickness);
  }
  return out;
}

/** Seeded left/right factors: which side is longer or higher, scaled by `amount` (0 … 1). */
export function asymmetryFactors(seed: number, amount: number) {
  const r = rng((seed ^ 0x5a17) >>> 0);
  const signed = () => (r() * 2 - 1) * amount;
  const L: Record<string, number> = {};
  const R: Record<string, number> = {};
  // skeletal: relative length factors (max ±1.2 % arm, ±0.6 % leg, ±2 % shoulder span, ±1 % hand and foot)
  for (const [k, max] of [
    ['arm', 0.012],
    ['leg', 0.006],
    ['shoulder', 0.02],
    ['hand', 0.01],
    ['foot', 0.01],
  ] as const) {
    const d = signed() * max;
    L[k] = r6(1 + d / 2);
    R[k] = r6(1 - d / 2);
  }
  // surface (SD offsets of paired face targets, max ±0.6 SD)
  for (const k of ['cheek', 'eyeSpacing', 'eyeSize', 'earSize']) {
    const d = signed() * 0.6;
    L[k] = r6(d / 2);
    R[k] = r6(-d / 2);
  }
  return { L, R };
}

export function bodyRequest(spec: CharacterSpec, opts: { skeletalForm: number; views?: Partial<BodyRequest['views']>; provider?: string } = { skeletalForm: 0.5 }): BodyRequest {
  const provider = BODY_PROVIDERS[opts.provider ?? DEFAULT_PROVIDER];
  if (!provider) throw new Error(`unknown body provider ${opts.provider}`);
  const b = spec.body;
  const foundation = foundationFor(spec.generation.generator);
  if (foundation === '1.0.0')
    throw new Error(`body generation needs generator ≥ 1.1.0 (fae-anthro@1.1.0, barefoot); ${spec.identity.id} pins ${spec.generation.generator}, whose foundation measured booted bodies`);
  const p = proportions({ ...b, skeletalForm: opts.skeletalForm }, foundation);
  const pinned = b.foundation?.params;
  const macro = {
    gender: pinned?.gender ?? opts.skeletalForm,
    muscle: pinned?.muscle ?? b.muscularity,
    weight: pinned?.weight ?? b.build,
    proportions: pinned?.proportions ?? 0.5,
  };
  const amount = b.asymmetry ?? 0;
  const factors = asymmetryFactors(spec.generation.seed, amount);
  const side = (S: 'L' | 'R'): SideTargets => {
    const f = factors[S];
    return {
      upperArm: r6(p.segments.upperArm * f.arm!),
      forearm: r6(p.segments.forearm * f.arm!),
      hand: r6(p.segments.hand * f.hand!),
      thigh: r6(p.segments.thigh * f.leg!),
      shin: r6(p.segments.shin * f.leg!),
      foot: r6(p.segments.foot * f.foot!),
      shoulderHalfWidth: r6(p.widths.shoulder * f.shoulder!),
      hipHalfWidth: r6(p.widths.hip),
    };
  };
  const req: BodyRequest = {
    schema: GENERATION_REQUEST_SCHEMA,
    id: spec.identity.id,
    provider: provider.id,
    providerVersion: provider.version,
    seed: spec.generation.seed,
    height: b.height,
    macro,
    targetWeights: { ...macroTargets(macro.gender, macro.muscle, macro.weight, macro.proportions), ...surfaceTargets(spec, factors) },
    proportions: { foundation: p.foundation, heights: p.heights, segments: p.segments, widths: p.widths, sides: { L: side('L'), R: side('R') } },
    asymmetry: { amount, factors },
    views: { enabled: true, samples: 24, ...opts.views },
  };
  req.requestHash = requestHash(req);
  return req;
}

/** Hash of everything that determines the geometry (views excluded: they are presentation, not geometry). */
export function requestHash(req: BodyRequest): string {
  const { requestHash: _h, views: _v, ...rest } = req;
  return crypto.createHash('sha256').update(stableJson(rest)).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------------------------------------------------
// Judging a generated body: C1 (proportions on built geometry) and C4 (mesh integrity)

/** Tolerances of the measured body against its request (metres, or fractions where named). */
export const GEOMETRY_TOLERANCE = {
  /** stature, eye and shoulder height */
  height: 0.005,
  /** joint-centre segment lengths and half widths, as a fraction of the target */
  segment: 0.02,
  /** surface foot length, as a fraction of the target */
  foot: 0.03,
  /** largest local edge stretch or compression against the unproportioned body (ratio) */
  edgeStretch: [0.6, 1.6] as const,
  /** largest change of a face normal against the unproportioned body (degrees) */
  normalTurnDeg: 60,
} as const;

export interface GeneratedMeasurements {
  stature: number;
  eyeHeight: number;
  shoulderHeight: number;
  hipHeight: number;
  kneeHeight: number;
  ankleHeight: number;
  footLength: number;
  headHeight?: number;
  sides: Record<'L' | 'R', { upperArm: number; forearm: number; hand: number; thigh: number; shin: number; shoulderHalfWidth: number; hipHalfWidth: number }>;
  feet: Record<'L' | 'R', { footLength: number }>;
}

export interface GeneratedIntegrity {
  vertices: number;
  faces: number;
  nonManifoldEdges: number;
  looseVertices: number;
  degenerateFaces: number;
  flippedFaces: number;
  maxNormalTurnDeg: number;
  edgeStretch: { min: number; max: number };
  selfIntersections: { reference: number; generated: number; added: number };
}

export interface Check {
  id: string;
  target?: number;
  measured: number;
  deviation?: number;
  limit: string;
  pass: boolean;
}

/** C1 on built geometry: every controlled measure within tolerance of the request, and the measured proportions inside
 * the plausible adult ranges. */
export function c1Checks(req: BodyRequest, m: GeneratedMeasurements): Check[] {
  const t = GEOMETRY_TOLERANCE;
  const out: Check[] = [];
  const abs = (id: string, target: number, measured: number, lim: number) =>
    out.push({ id, target, measured, deviation: r6(measured - target), limit: `±${lim * 1000} mm`, pass: Math.abs(measured - target) <= lim });
  const rel = (id: string, target: number, measured: number, lim: number) =>
    out.push({ id, target, measured, deviation: r6(measured / target - 1), limit: `±${lim * 100} %`, pass: Math.abs(measured / target - 1) <= lim });
  abs('stature', req.height, m.stature, t.height);
  abs('eyeHeight', req.proportions.heights.eye, m.eyeHeight, t.height);
  abs('shoulderHeight', req.proportions.heights.shoulder, m.shoulderHeight, t.height);
  for (const s of ['L', 'R'] as const) {
    const tg = req.proportions.sides[s];
    const ms = m.sides[s];
    for (const k of ['upperArm', 'forearm', 'hand', 'thigh', 'shin', 'shoulderHalfWidth', 'hipHalfWidth'] as const) rel(`${k}.${s}`, tg[k], ms[k], t.segment);
    rel(`foot.${s}`, tg.foot, m.feet[s].footLength, t.foot);
  }
  // plausibility of what was built (not of what was asked)
  const avg = (k: keyof GeneratedMeasurements['sides']['L']) => (m.sides.L[k] + m.sides.R[k]) / 2;
  const built = proportionMeasures({
    height: m.stature,
    heights: { eye: m.eyeHeight, chin: m.stature - (m.headHeight ?? req.proportions.segments.head), shoulder: m.shoulderHeight, hip: m.hipHeight, knee: m.kneeHeight, ankle: m.ankleHeight },
    segments: {
      upperArm: avg('upperArm'),
      forearm: avg('forearm'),
      hand: avg('hand'),
      thigh: avg('thigh'),
      shin: avg('shin'),
      neck: m.stature - (m.headHeight ?? req.proportions.segments.head) - m.shoulderHeight,
      head: m.headHeight ?? req.proportions.segments.head,
      foot: m.footLength,
    },
    widths: { shoulder: avg('shoulderHalfWidth'), hip: avg('hipHalfWidth') },
  });
  const ranges = plausibleFor(req.proportions.foundation.split('@')[1] as FoundationVersion);
  for (const [k, v] of Object.entries(built)) {
    const [lo, hi] = ranges[k as keyof typeof PLAUSIBLE];
    out.push({ id: `plausible.${k}`, measured: r6(v), limit: `${lo}–${hi}`, pass: v >= lo && v <= hi });
  }
  return out;
}

/** C4: mesh integrity of the built body. */
export function c4Checks(g: GeneratedIntegrity): Check[] {
  const t = GEOMETRY_TOLERANCE;
  return [
    { id: 'nonManifoldEdges', measured: g.nonManifoldEdges, limit: '0', pass: g.nonManifoldEdges === 0 },
    { id: 'looseVertices', measured: g.looseVertices, limit: '0', pass: g.looseVertices === 0 },
    { id: 'degenerateFaces', measured: g.degenerateFaces, limit: '0', pass: g.degenerateFaces === 0 },
    { id: 'flippedFaces', measured: g.flippedFaces, limit: '0', pass: g.flippedFaces === 0 },
    { id: 'maxNormalTurnDeg', measured: g.maxNormalTurnDeg, limit: `≤ ${t.normalTurnDeg}°`, pass: g.maxNormalTurnDeg <= t.normalTurnDeg },
    { id: 'edgeStretch.min', measured: g.edgeStretch.min, limit: `≥ ${t.edgeStretch[0]}`, pass: g.edgeStretch.min >= t.edgeStretch[0] },
    { id: 'edgeStretch.max', measured: g.edgeStretch.max, limit: `≤ ${t.edgeStretch[1]}`, pass: g.edgeStretch.max <= t.edgeStretch[1] },
    { id: 'selfIntersections.added', measured: g.selfIntersections.added, limit: '≤ 0 (none beyond the unproportioned body)', pass: g.selfIntersections.added <= 0 },
  ];
}
