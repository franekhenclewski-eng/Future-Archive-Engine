/**
 * Body generation requests (internal Stage 2 Part II, global stage 3;
 * docs/character-system/BLENDER_GENERATION_PIPELINE.md): a resolved character specification → the exact instructions a
 * geometry provider executes, plus the tolerances its measured result is judged by (gate C1, C4).
 *
 * The FAE character system owns every decision here; a provider only executes. The request holds:
 *  - shape-target weights (MakeHuman CC0 targets, by file name): sex blend, the muscle × weight macro grid, soft-tissue
 *    shape (chest, waist, hips, V shape), face structure, hands;
 *  - the stature and the joint-centre proportions the skeleton must reach (fae-anthro, per side for asymmetry);
 *  - the presentation settings of the views.
 * Its hash (`requestHash`) is the cache key of the geometry: equal requests build equal bodies.
 *
 * Providers are adapters (`BODY_PROVIDERS`), executed in Blender (role `generation`, config/blender.json). Two exist:
 * `mh-skeletal@1.5.0`, the default (`DEFAULT_PROVIDER`), by src/engines/character/generation/blender/body_gen.py, and
 * `mpfb@1.0.0`, a comparison adapter (mpfb_gen.py, which drives the MPFB add-on installed outside the repository by
 * scripts/setup-mpfb.sh), not a production one.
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
  /** environment for the Blender process (`~` = the home directory) */
  env?: Record<string, string>;
  /** the Blender add-on the script runs: the `env` variable naming the extensions directory, and its manifest in there */
  addonManifest?: readonly [variable: string, file: string];
}

export const BODY_PROVIDERS: Record<string, BodyProvider> = {
  'mh-skeletal': {
    id: 'mh-skeletal',
    version: '1.5.0',
    blenderRole: 'generation',
    script: 'src/engines/character/generation/blender/body_gen.py',
    capabilities: ['macro', 'skeleton', 'shape', 'face', 'hands', 'asymmetry'],
    licence: 'FAE code; MakeHuman CC0-1.0 assets (mesh, targets, skeleton, weights), no MakeHuman code',
  },
  /**
   * Comparison adapter (not a production provider): MPFB, the MakeHuman Plugin For Blender (GPL-3.0-or-later),
   * installed outside the repository by scripts/setup-mpfb.sh. Macro sliders and a uniform stature scale only, so it
   * cannot meet fae-anthro's segment targets; C1 then measures by how much (docs/character-system/MPFB_ADAPTER.md).
   */
  mpfb: {
    id: 'mpfb',
    version: '1.0.0',
    blenderRole: 'generation',
    script: 'src/engines/character/generation/blender/mpfb_gen.py',
    capabilities: ['macro'],
    licence: 'FAE adapter code; MPFB 2.0.18 add-on GPL-3.0-or-later, installed outside the repository (scripts/setup-mpfb.sh), never committed',
    env: { BLENDER_USER_EXTENSIONS: '~/.cache/fae/blender-extensions' },
    addonManifest: ['BLENDER_USER_EXTENSIONS', 'user_default/mpfb/blender_manifest.toml'],
  },
};

export const DEFAULT_PROVIDER = 'mh-skeletal';

/** MakeHuman CC0 head proxies fitted by `mh-skeletal` ≥ 1.2.0 (scripts/fetch-makehuman.sh, PROXYPINS). */
export const HEAD_PROXIES = ['eyes', 'eyebrows', 'eyelashes', 'teeth', 'tongue'] as const;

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
  macro: { gender: number; muscle: number; weight: number; proportions: number; age?: number };
  targetWeights: Record<string, number>;
  proportions: { foundation: string; heights: Proportions['heights']; segments: Proportions['segments']; widths: Proportions['widths']; sides: { L: SideTargets; R: SideTargets } };
  asymmetry: { amount: number; factors: { L: Record<string, number>; R: Record<string, number> } };
  /** head proxies fitted to the generated head (generator ≥ 1.2.0) */
  proxies: string[];
  views: { enabled: boolean; samples: number };
  requestHash?: string;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

/**
 * MakeHuman macro targets: sex blend × the full muscle × weight grid (min / average / max at 0, 0.5, 1, linear in
 * between, as MakeHuman's own macro modifier), the ideal-proportions target, and an equal ethnic-base blend. The
 * average-muscle average-weight targets are the base (empty files, young and old) and are left out.
 *
 * Age (generator 1.2.0): MakeHuman's age model blends every young target with its old counterpart, old weight
 * (age − 25) ÷ 65 (25 years = young, 90 = old). Age < 25 or no age = young (the adult range starts at 18; the child
 * targets are not used). Age shapes the surface only: the skeleton still follows fae-anthro, which has no age term.
 */
export function macroTargets(gender: number, muscle: number, weight: number, proportionsW = 0.5, age?: number): Record<string, number> {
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
  const old = ageOldWeight(age);
  const ages: Array<[string, number]> = [
    ['young', 1 - old],
    ['old', old],
  ];
  for (const [a, aw] of ages) {
    for (const e of ['african', 'asian', 'caucasian']) for (const [s, sw] of sexes) add(`${e}-${s}-${a}`, (aw * sw) / 3);
    for (const [s, sw] of sexes) {
      for (const [m, mw] of levels(muscle, ['minmuscle', 'averagemuscle', 'maxmuscle']))
        for (const [w, ww] of levels(weight, ['minweight', 'averageweight', 'maxweight'])) {
          if (m === 'averagemuscle' && w === 'averageweight') continue;
          add(`universal-${s}-${a}-${m}-${w}`, aw * sw * mw * ww);
        }
      add(`${s}-${a}-averagemuscle-averageweight-idealproportions`, aw * sw * proportionsW);
    }
  }
  return out;
}

/** MakeHuman's old-target weight for an adult age in years: 0 up to 25, 1 at 90 and above. */
export function ageOldWeight(age?: number): number {
  return age === undefined ? 0 : clamp((age - 25) / 65, 0, 1);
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

/**
 * What `body.build` produces, measured (decision D6, docs/character-system/BUILD_CALIBRATION.md): BMI and waist-to-height
 * of generated bodies at the reference values below, build 0 … 1 in steps of 0.25
 * (src/engines/character/generation/blender/body_volume.py: closed-mesh volume × 1010 kg/m³ / height², and the waist
 * girth of the generator's own measurement). Both are linear in build. The generator scales a body with its height,
 * so waist-to-height does not depend on height (0.427 at 1.55, 1.75 and 1.93 m, build 0.5) and BMI is proportional to
 * it. Build therefore keeps its meaning: the waist-to-height of an average-muscled body. Lower muscularity, skeletal
 * form towards male and `shape.waist` add to it.
 */
export const BUILD_CALIBRATION = {
  generator: 'mh-skeletal@1.5.0',
  reference: { height: 1.75, muscularity: 0.5, frame: 0.5, skeletalForm: 0.7, age: 34 },
  densityKgM3: 1010,
  points: [
    { build: 0, bmi: 19.17, waistToHeight: 0.396 },
    { build: 0.25, bmi: 20.3, waistToHeight: 0.412 },
    { build: 0.5, bmi: 21.47, waistToHeight: 0.427 },
    { build: 0.75, bmi: 22.54, waistToHeight: 0.453 },
    { build: 1, bmi: 23.64, waistToHeight: 0.474 },
  ],
} as const;

/** Expected BMI and waist-to-height of a build at a height, other parameters at the calibration reference. */
export function buildMeasures(build: number, height: number = BUILD_CALIBRATION.reference.height): { bmi: number; waistToHeight: number } {
  const pts = BUILD_CALIBRATION.points;
  const b = Math.min(1, Math.max(0, build));
  let i = 1;
  while (i < pts.length - 1 && b > pts[i]!.build) i++;
  const p0 = pts[i - 1]!;
  const p1 = pts[i]!;
  const t = (b - p0.build) / (p1.build - p0.build);
  const bmiRef = p0.bmi + t * (p1.bmi - p0.bmi);
  return {
    bmi: Math.round(bmiRef * (height / BUILD_CALIBRATION.reference.height) * 100) / 100,
    waistToHeight: Math.round((p0.waistToHeight + t * (p1.waistToHeight - p0.waistToHeight)) * 1000) / 1000,
  };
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
    ...(b.age !== undefined ? { age: b.age } : {}),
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
    targetWeights: { ...macroTargets(macro.gender, macro.muscle, macro.weight, macro.proportions, b.age), ...surfaceTargets(spec, factors) },
    proxies: [...HEAD_PROXIES],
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
  /** `new`: pairs the unproportioned body does not have (generator ≥ 1.1.1); the net `added` can hide them */
  selfIntersections: { reference: number; generated: number; added: number; new?: number; removed?: number };
  /** head proxies against the skin (generator ≥ 1.2.0): `new` = pairs the unproportioned body's fit does not have */
  proxies?: Record<string, { vertices: number; skinHitsReference: number; skinHitsGenerated: number; new: number; newAt: string[] }>;
}

/** C10 measures of one body in one reference pose (body_gen.py `deformation`). */
export interface PoseDeformation {
  regions: Record<'shoulders' | 'hips' | 'hands' | 'other', { edgeMin: number; edgeMax: number; folded: number; newIntersections: number }>;
  edgeStretch: { min: number; max: number };
  foldedFaces: number;
  maxNormalDeviationDeg: number;
  foldedAt: string[];
  newIntersections: number;
  intersectionsAt: Record<string, number>;
}

/** The generated body and its unproportioned reference (same skin) in the same poses. */
export interface GeneratedDeformation {
  generated: Record<string, PoseDeformation>;
  reference: Record<string, PoseDeformation>;
}

/** Reference poses of C10 (body_gen.py C10_POSES). */
export const C10_POSES = ['P0', 'stand', 'walk', 'sit', 'reach', 'overhead'] as const;

/** C10 tolerance: how much the generated body's edge extremes may exceed the reference's in the same pose. */
export const DEFORMATION_TOLERANCE = { edge: 0.15 } as const;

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
  // the ankle over the sole (generator ≥ 1.4.0 solves it): the planned leg chain the seated and standing poses use
  abs('ankleHeight', req.proportions.heights.ankle, m.ankleHeight, t.height);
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
/**
 * C10 (pose compatibility), judged relative to the base asset: in each reference pose the generated body may not fold
 * more faces, cut through itself in more places, or stretch or compress its edges more (beyond DEFORMATION_TOLERANCE)
 * than the unproportioned body with the same skin. The absolute values are recorded too; where the base asset itself
 * deforms badly (a curled hand's fingers, the crotch in a deep sit) that is a limitation of the base rig, reported as
 * such, not a pass of the pose (docs/character-system/DEFORMATION.md).
 */
export function c10Checks(d: GeneratedDeformation): Check[] {
  const t = DEFORMATION_TOLERANCE.edge;
  const out: Check[] = [];
  for (const pose of C10_POSES) {
    const g = d.generated[pose];
    const r = d.reference[pose];
    if (!g || !r) {
      out.push({ id: `${pose}.measured`, measured: 0, limit: 'pose measured', pass: false });
      continue;
    }
    out.push({ id: `${pose}.foldedFaces`, target: r.foldedFaces, measured: g.foldedFaces, limit: `≤ reference (${r.foldedFaces})`, pass: g.foldedFaces <= r.foldedFaces });
    out.push({
      id: `${pose}.newIntersections`,
      target: r.newIntersections,
      measured: g.newIntersections,
      limit: `≤ reference (${r.newIntersections})`,
      pass: g.newIntersections <= r.newIntersections,
    });
    out.push({
      id: `${pose}.edgeMin`,
      target: r.edgeStretch.min,
      measured: g.edgeStretch.min,
      limit: `≥ reference × ${1 - t}`,
      pass: g.edgeStretch.min >= r.edgeStretch.min * (1 - t),
    });
    out.push({
      id: `${pose}.edgeMax`,
      target: r.edgeStretch.max,
      measured: g.edgeStretch.max,
      limit: `≤ reference × ${1 + t}`,
      pass: g.edgeStretch.max <= r.edgeStretch.max * (1 + t),
    });
  }
  return out;
}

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
    g.selfIntersections.new === undefined
      ? { id: 'selfIntersections.added', measured: g.selfIntersections.added, limit: '≤ 0 (none beyond the unproportioned body)', pass: g.selfIntersections.added <= 0 }
      : { id: 'selfIntersections.new', measured: g.selfIntersections.new, limit: '0 (none the unproportioned body does not have)', pass: g.selfIntersections.new === 0 },
    ...Object.entries(g.proxies ?? {}).map(([name, p]) => ({
      id: `proxy.${name}.skinIntersections.new`,
      measured: p.new,
      limit: '0 (none the unproportioned fit does not have)',
      pass: p.new === 0,
    })),
  ];
}
