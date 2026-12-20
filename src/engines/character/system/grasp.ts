/**
 * Adaptive static grasp engine (docs/character-system/GRASP_ADAPTATION_ENGINE.md).
 *
 * The prop library (props.ts) says where an object may be held and by which grasp. This module turns that into a
 * hand configuration for one particular character's hand, and measures it:
 *
 *   HandModel            a hand from a generated body's measurements (or the reference hand): palm, five digits
 *                        with three segments each, digit radii, joint limits
 *   InteractionObject    an object with a collision shape (primitives or a compound), affordances (where and how it
 *                        may be taken), forbidden zones (screens, lenses, blades) and controls (buttons, triggers)
 *   GraspStrategy        how a grasp closes: palm placement, which digits close, what the thumb does; an open set
 *                        (registerStrategy) — the nine built in cover wrap, cylindrical, handle, hook, flat support,
 *                        edge pinch, precision pinch, lateral pinch and the large-diameter wrap (versioned, used only
 *                        where an affordance lists it), and two-handed holds combine any two
 *   solveGrasp           chooses a feasible strategy for the hand and the intent, places the hand on the
 *                        affordance and closes each digit until it touches the surface (adaptive closing: a joint
 *                        stops when its segment, or any segment beyond it, makes contact), then measures contact,
 *                        penetration, gaps, opposition, forbidden-zone contact and control reach
 *   grip registry        solved grips keyed by object, intent and hand, with the fingerprints they were solved
 *                        from; a changed hand, object or engine makes an entry stale
 *
 * Static only: no reach, no wrist or arm solve, no motion, no physics. Global stage 4 drives the arm to the hand
 * placement this module returns. Values marked "estimate" are engineering estimates, not measurements
 * (GRASP_ESTIMATES).
 */
import { DIGITS, type Digit, type Vec3 } from '../grip-measure.js';
import { GRASP_LIMITS, REFERENCE_HAND, shapeSdf, type GraspType, type PropShape } from './props.js';
import { hash16 } from './fingerprint.js';

export const GRASP_ENGINE_VERSION = '1.0.0';

// ---------------------------------------------------------------------------------------------------------------------
// vectors

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 1e-12 ? mul(a, 1 / l) : [0, 0, 0];
};
/** Rodrigues rotation of v about the unit axis k by angle a (radians). */
function rotate(v: Vec3, k: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return add(add(mul(v, c), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - c)));
}
const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------------------------------------------------
// hand

export type Finger = Exclude<Digit, 'palm'>;
export const FINGERS: Finger[] = ['thumb', 'index', 'middle', 'ring', 'little'];

export interface DigitModel {
  /** segment lengths, proximal to distal (thumb: metacarpal, proximal, distal), metres */
  segments: [number, number, number];
  /** radius of the digit's capsule (half its thickness), metres */
  radius: number;
}

export interface HandModel {
  side: 'L' | 'R';
  /** wrist crease to the middle fingertip */
  length: number;
  /** distance between the index and little knuckle centres */
  palmWidth: number;
  /** wrist crease to the knuckle line */
  palmLength: number;
  palmThickness: number;
  digits: Record<Finger, DigitModel>;
  source: 'generated-body' | 'reference';
  /** which values are estimates, and from what */
  estimates: string[];
}

/**
 * Working values that are not measured on the body. Ratios of typical adult hands, rounded; joint limits are
 * typical active ranges of motion, rounded. They are engineering estimates and are reported as such.
 */
export const GRASP_ESTIMATES = {
  /** proximal : middle : distal phalanx, fingers (share of the knuckle-to-tip length) */
  phalanxRatio: [0.5, 0.29, 0.21] as [number, number, number],
  /** thumb: metacarpal : proximal : distal (share of the thumb chain length) */
  thumbRatio: [0.4, 0.34, 0.26] as [number, number, number],
  /** digit radius as a share of the palm width (thumb, index, middle, ring, little) */
  radiusPerPalmWidth: { thumb: 0.13, index: 0.115, middle: 0.118, ring: 0.11, little: 0.095 } as Record<Finger, number>,
  /** palm length as a share of the hand length */
  palmPerHand: 0.53,
  /** palm thickness as a share of the hand length */
  thicknessPerHand: 0.15,
  /** flexion limits per joint, degrees (fingers: MCP, PIP, DIP; thumb: CMC opposition, MCP, IP) */
  jointLimits: { finger: [90, 100, 80], thumb: [60, 55, 80] } as Record<'finger' | 'thumb', [number, number, number]>,
};

/** The reference hand (REFERENCE_HAND long), the one the prop library's grip sites were authored with. */
export function referenceHand(side: 'L' | 'R' = 'R', length = REFERENCE_HAND): HandModel {
  const palmWidth = 0.0658 * (length / 0.19);
  const digitLen: Record<Finger, number> = { thumb: 0.115, index: 0.081, middle: 0.0893, ring: 0.0834, little: 0.0657 };
  return buildHand(side, length, palmWidth, (f) => digitLen[f] * (length / 0.19), 'reference', ['all digit lengths: reference proportions scaled to the hand length']);
}

function buildHand(side: 'L' | 'R', length: number, palmWidth: number, chain: (f: Finger) => number, source: HandModel['source'], estimates: string[]): HandModel {
  const E = GRASP_ESTIMATES;
  const digits = {} as Record<Finger, DigitModel>;
  for (const f of FINGERS) {
    const r = f === 'thumb' ? E.thumbRatio : E.phalanxRatio;
    const L = chain(f);
    digits[f] = { segments: [L * r[0], L * r[1], L * r[2]], radius: palmWidth * E.radiusPerPalmWidth[f] };
  }
  return {
    side,
    length,
    palmWidth,
    palmLength: length * E.palmPerHand,
    palmThickness: length * E.thicknessPerHand,
    digits,
    source,
    estimates: [...estimates, 'segment split, digit radii, palm length and thickness, joint limits: GRASP_ESTIMATES (engineering estimates)'],
  };
}

/** The measurements of a generated body this module reads (body_gen.py result.json `measurements`). */
export interface HandMeasurements {
  handMiddle: number;
  palmWidth: Record<'L' | 'R', number>;
  /** finger1 = thumb … finger5 = little: joint-to-tip distance in P0 (the relaxed hand, so a chord, not the chain) */
  fingers: Record<'L' | 'R', Record<string, number>>;
  /** rest-pose bone lengths per digit (generator ≥ 1.3.0) */
  fingerSegments?: Record<'L' | 'R', Record<string, [number, number, number]>>;
}

/**
 * A hand from a generated body. With `fingerSegments` (rest bone lengths) the segments are measured; otherwise the
 * P0 chord lengths are split by GRASP_ESTIMATES and lengthened by 6 % for the relaxed curl (estimate).
 */
export function handFromMeasurements(m: HandMeasurements, side: 'L' | 'R'): HandModel {
  const names: Record<Finger, string> = { thumb: 'finger1', index: 'finger2', middle: 'finger3', ring: 'finger4', little: 'finger5' };
  const seg = m.fingerSegments?.[side];
  if (seg) {
    const h = buildHand(side, m.handMiddle, m.palmWidth[side], (f) => seg[names[f]].reduce((a, b) => a + b, 0), 'generated-body', []);
    for (const f of FINGERS) h.digits[f].segments = [...seg[names[f]]] as [number, number, number];
    h.estimates = h.estimates.map((e) => e.replace('segment split, ', ''));
    return h;
  }
  return buildHand(side, m.handMiddle, m.palmWidth[side], (f) => m.fingers[side][names[f]] * 1.06, 'generated-body', ['digit chain length: P0 chord × 1.06 for the relaxed curl']);
}

export const handFingerprint = (h: HandModel) => hash16({ side: h.side, length: h.length, palmWidth: h.palmWidth, digits: h.digits, palmLength: h.palmLength, palmThickness: h.palmThickness });

// ---------------------------------------------------------------------------------------------------------------------
// objects

export interface ShapePart {
  id: string;
  shape: PropShape;
  /** centre of the part in the object frame */
  at: Vec3;
}

export type ObjectShape = PropShape | { kind: 'compound'; parts: ShapePart[] };

export function objectSdf(p: Vec3, s: ObjectShape): number {
  if (s.kind !== 'compound') return shapeSdf(p, s);
  let best = Infinity;
  for (const part of s.parts) best = Math.min(best, shapeSdf(sub(p, part.at), part.shape));
  return best;
}

function sdfNormal(p: Vec3, s: ObjectShape): Vec3 {
  const e = 1e-5;
  return unit([
    objectSdf([p[0] + e, p[1], p[2]], s) - objectSdf([p[0] - e, p[1], p[2]], s),
    objectSdf([p[0], p[1] + e, p[2]], s) - objectSdf([p[0], p[1] - e, p[2]], s),
    objectSdf([p[0], p[1], p[2] + e], s) - objectSdf([p[0], p[1], p[2] - e], s),
  ]);
}

/** A place on the object where a hand may take it, and how. */
export interface Affordance {
  id: string;
  /** strategy ids allowed here (GRASP_STRATEGIES or registered ones) */
  strategies: string[];
  /** palm contact point on the surface, palm normal into the object, finger direction (object frame) */
  frame: { position: Vec3; palmNormal: Vec3; fingerAxis: Vec3 };
  /** the span the hand closes over here (diameter, thickness, pinched width), metres */
  aperture: number;
  hands: 'L' | 'R' | 'either';
}

/** A region no digit or palm may touch (a screen, a lens, a blade, a hot surface). */
export interface ForbiddenZone {
  id: string;
  reason: string;
  shape: PropShape;
  at: Vec3;
}

/** A control a digit operates: the digit's tip must reach it. */
export interface ControlSpec {
  id: string;
  digit: Finger;
  at: Vec3;
  /** how far from `at` the digit tip may be and still operate it, metres */
  reach: number;
  action: 'press' | 'trigger' | 'slide';
}

/** What a character does with the object. `hands: 'auto'` lets the engine use two hands when one cannot hold it. */
export interface InteractionIntent {
  id: string;
  hands: 1 | 2 | 'auto';
  /** affordances in order of preference; for two hands, pairs are formed from this list */
  affordances: string[];
  control?: string;
  /** the object's up direction in this hold (object frame; default +Y): supporting grasps carry it from below */
  up?: Vec3;
}

export interface InteractionObject {
  id: string;
  version: string;
  description: string;
  shape: ObjectShape;
  /** kg */
  mass: number;
  /** where the mass comes from: a design value, an estimate, or a measurement of a real object */
  massSource: 'design value' | 'estimate' | 'measured';
  affordances: Affordance[];
  forbidden: ForbiddenZone[];
  controls: ControlSpec[];
  intents: InteractionIntent[];
  /** the prop library entry it extends, if any (props.ts) */
  prop?: string;
}

export const objectRef = (o: InteractionObject) => `${o.id}@${o.version}`;
export const objectFingerprint = (o: InteractionObject) => hash16(o);

// ---------------------------------------------------------------------------------------------------------------------
// strategies

export interface GraspStrategy {
  id: string;
  /** the grasp class whose working limits apply (props.ts GRASP_LIMITS) */
  grasp: GraspType;
  /** palm: on the surface, or held off it and searched for (pinches) */
  palm: 'contact' | 'search';
  /** fingers that close; the others stay extended */
  close: Finger[];
  thumb: 'oppose' | 'clear' | 'free';
  /** digits that must touch for the grasp to hold */
  required: Digit[];
  /** pinch strategies: the segment that must make the contact (2 = distal pad) */
  padSegment?: number;
  /** the fingers must carry the object from below (their contact normals face down, against the intent's `up`) */
  support?: boolean;
  /** finger pre-shapes tried before closing (degrees per joint): a hand shapes itself before it reaches the object */
  preshapes?: Array<[number, number, number]>;
  /** squeezing grasps: some contact of the first group must push against some contact of the second (normals more
   * than OPPOSED apart), or the object slips out */
  oppose?: [Digit[], Digit[]];
  description: string;
  /**
   * Version of the strategy's definition. Strategies added after engine 1.0.0 carry one (the original eight do not,
   * so their solutions keep their fingerprints); a plan that uses a versioned strategy hashes the version into its
   * solution fingerprint and grip record, and a grip solved with another version of it is stale.
   */
  version?: string;
}

export const GRASP_STRATEGIES: Record<string, GraspStrategy> = {
  wrap: {
    id: 'wrap',
    oppose: [
      ['palm', 'thumb'],
      ['index', 'middle', 'ring', 'little'],
    ],

    grasp: 'power-cylindrical',
    palm: 'contact',
    close: ['index', 'middle', 'ring', 'little'],
    thumb: 'oppose',
    required: ['palm', 'thumb', 'index', 'middle', 'ring'],
    description: 'power grasp: the palm on the object, all fingers and the thumb wrapped round it (also irregular objects)',
  },
  cylindrical: {
    id: 'cylindrical',
    oppose: [
      ['palm', 'thumb'],
      ['index', 'middle', 'ring', 'little'],
    ],

    grasp: 'power-cylindrical',
    palm: 'contact',
    close: ['index', 'middle', 'ring', 'little'],
    thumb: 'oppose',
    required: ['palm', 'thumb', 'index', 'middle', 'ring', 'little'],
    description: 'a cylinder in the fist, the thumb over the fingers',
  },
  handle: {
    id: 'handle',
    oppose: [
      ['palm', 'thumb'],
      ['index', 'middle', 'ring', 'little'],
    ],

    grasp: 'power-cylindrical',
    palm: 'contact',
    close: ['index', 'middle', 'ring', 'little'],
    thumb: 'oppose',
    required: ['palm', 'index', 'middle', 'ring'],
    description: 'a handle bar in the fist',
  },
  hook: {
    id: 'hook',
    grasp: 'hook',
    palm: 'search',
    close: ['index', 'middle', 'ring', 'little'],
    thumb: 'free',
    required: ['index', 'middle', 'ring'],
    support: true,
    preshapes: [
      [0, 80, 40],
      [0, 95, 60],
      [0, 65, 30],
    ],
    description: 'flexed fingers under a handle, the palm off it, the thumb free',
  },
  flat: {
    id: 'flat',
    grasp: 'palm-support',
    palm: 'contact',
    close: ['index', 'middle', 'ring', 'little'],
    thumb: 'clear',
    required: ['palm', 'index', 'middle', 'ring'],
    description: 'the object rests on the palm and the flat fingers',
  },
  'edge-pinch': {
    id: 'edge-pinch',
    oppose: [['thumb'], ['index', 'middle', 'ring']],
    grasp: 'edge-pinch',
    palm: 'search',
    close: ['index', 'middle', 'ring'],
    thumb: 'oppose',
    required: ['thumb', 'index', 'middle'],
    description: 'an edge between the fingers and the thumb',
  },
  precision: {
    id: 'precision',
    oppose: [['thumb'], ['index', 'middle']],
    grasp: 'precision-pinch',
    palm: 'search',
    close: ['index', 'middle'],
    thumb: 'oppose',
    required: ['thumb', 'index'],
    padSegment: 2,
    description: 'fingertip pads: thumb against index (and middle)',
  },
  lateral: {
    id: 'lateral',
    oppose: [['thumb'], ['index']],
    grasp: 'lateral-pinch',
    palm: 'search',
    close: ['index', 'middle', 'ring', 'little'],
    thumb: 'oppose',
    required: ['thumb', 'index'],
    description: 'thumb pad against the side of the curled index (cards, keys)',
  },
  'large-diameter': {
    id: 'large-diameter',
    version: '1.0.0',
    oppose: [
      ['palm', 'thumb'],
      ['index', 'middle', 'ring', 'little'],
    ],
    grasp: 'power-large-diameter',
    palm: 'contact',
    close: ['index', 'middle', 'ring', 'little'],
    thumb: 'oppose',
    required: ['palm', 'thumb', 'index', 'middle', 'ring'],
    description: 'large-diameter wrap: the palm on an object too wide for the fist (0.4–0.5 hand lengths), the fingers spread round it and the thumb opposed',
  },
};

/** Versions of the versioned strategies a plan uses (empty for plans of unversioned strategies only). */
export function planStrategyVersions(plan: GraspPlan): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of plan.hands) {
    const v = GRASP_STRATEGIES[h.strategy]?.version;
    if (v) out[h.strategy] = v;
  }
  return out;
}

/** Add a strategy (the set is open). Ids are unique; an existing id is refused. */
export function registerStrategy(s: GraspStrategy) {
  if (GRASP_STRATEGIES[s.id]) throw new Error(`grasp strategy ${s.id} exists`);
  GRASP_STRATEGIES[s.id] = s;
}

// ---------------------------------------------------------------------------------------------------------------------
// solving one hand

/** The hand's frame on the object: origin on the palm skin, f along the fingers, n out of the palm, t to the thumb. */
interface Frame {
  o: Vec3;
  f: Vec3;
  n: Vec3;
  t: Vec3;
}

interface Chain {
  base: Vec3;
  dir: Vec3;
  axis: Vec3;
  segments: [number, number, number];
  radius: number;
  limits: [number, number, number];
}

const SAMPLES = 6;

function chainPoints(c: Chain, ang: number[]): Vec3[][] {
  const out: Vec3[][] = [];
  let p = c.base;
  let d = c.dir;
  let acc = 0;
  for (let j = 0; j < 3; j++) {
    acc += ang[j];
    d = rotate(c.dir, c.axis, acc);
    const q = add(p, mul(d, c.segments[j]));
    const pts: Vec3[] = [];
    for (let i = 0; i <= SAMPLES; i++) pts.push(add(p, mul(sub(q, p), i / SAMPLES)));
    out.push(pts);
    p = q;
  }
  return out;
}

/** Smallest (signed distance − radius) of the segments from `from` on: < 0 penetrates, 0 touches. */
function clearance(c: Chain, ang: number[], s: ObjectShape, from = 0): { d: number; seg: number } {
  const segs = chainPoints(c, ang);
  let best = Infinity;
  let seg = -1;
  for (let j = from; j < 3; j++)
    for (const p of segs[j]) {
      const d = objectSdf(p, s) - c.radius;
      if (d < best) {
        best = d;
        seg = j;
      }
    }
  return { d: best, seg };
}

const TOUCH = 0.002;
const PEN_LIMIT = 0.001;
/** cos of the smallest angle between two contact normals that push against each other (~107°) */
const OPPOSED = -0.3;

function opposed(digits: Record<Digit, DigitResult>, groups: [Digit[], Digit[]]): boolean {
  for (const a of groups[0])
    for (const b of groups[1]) {
      const x = digits[a];
      const y = digits[b];
      if (x?.touching && y?.touching && dot(x.normal, y.normal) < OPPOSED) return true;
    }
  return false;
}

/**
 * Adaptive closing: each joint in turn flexes until a segment it moves touches the surface; the joints up to the
 * touching segment then stay, and the next free joint continues. A joint that reaches its limit without contact
 * leaves the digit short of the surface (a gap).
 */
function closeChain(c: Chain, s: ObjectShape, start: number[] = [0, 0, 0]): number[] {
  const ang = [...start];
  let j = 0;
  // a digit that starts inside the object (a thumb across a thick handle) first opens at its base joint
  while (clearance(c, ang, s).d < -1e-6 && ang[0] > -40 * DEG) ang[0] -= DEG;
  if (clearance(c, ang, s).d <= TOUCH) return ang; // resting on the surface (flat support) or opened against it
  while (j < 3) {
    const lim = c.limits[j] * DEG;
    let lo = ang[j];
    let hit = -1;
    for (let a = ang[j] + DEG; a <= lim + 1e-9; a += DEG) {
      const trial = [...ang];
      trial[j] = a;
      const cl = clearance(c, trial, s, j);
      if (cl.d <= 0) {
        // bisect between lo (free) and a (touching or inside)
        let hi = a;
        for (let k = 0; k < 20; k++) {
          const mid = (lo + hi) / 2;
          const t2 = [...ang];
          t2[j] = mid;
          if (clearance(c, t2, s, j).d <= 0) hi = mid;
          else lo = mid;
        }
        ang[j] = lo;
        hit = clearance(c, ang, s, j).seg;
        break;
      }
      lo = a;
    }
    if (hit < 0) {
      ang[j] = lim;
      j++;
    } else {
      if (hit >= 2) break;
      j = Math.max(j + 1, hit + 1);
    }
  }
  return ang;
}

function fingerChains(h: HandModel, F: Frame): Record<Exclude<Finger, 'thumb'>, Chain> {
  const out = {} as Record<Exclude<Finger, 'thumb'>, Chain>;
  (['index', 'middle', 'ring', 'little'] as const).forEach((f, i) => {
    const d = h.digits[f];
    const across = h.palmWidth / 2 - (i * h.palmWidth) / 3;
    const base = add(add(F.o, mul(F.f, h.palmLength / 2)), add(mul(F.t, across), mul(F.n, -d.radius)));
    out[f] = { base, dir: F.f, axis: cross(F.f, F.n), segments: d.segments, radius: d.radius, limits: GRASP_ESTIMATES.jointLimits.finger };
  });
  return out;
}

/** Thumb postures at the CMC joint: abduction from the finger axis towards the thumb side, and tilt to the palm. */
const THUMB_FIXED: Record<'clear' | 'free' | 'lateral', [number, number]> = { clear: [55, -20], free: [65, 0], lateral: [0, 10] };
const THUMB_SEARCH = { abduction: [0, 15, 30, 45, 60, 75], tilt: [-15, 0, 15, 30, 45] };

/**
 * The thumb chain: the CMC base at the radial heel of the palm, its first segment set by abduction and tilt
 * (degrees), curling about the axis that takes it towards the opposition point. An opposing thumb's abduction and
 * tilt are searched (solveHand); the others are fixed.
 */
function thumbChain(h: HandModel, F: Frame, abduction: number, tilt: number, opposeTo: Vec3, lateral = false): Chain {
  const th = h.digits.thumb;
  // (lateral: the thenar eminence sets the thumb further out to the side, along the curled index)
  const side = lateral ? h.palmWidth / 2 + th.radius * 2.5 : h.palmWidth / 2 + th.radius * 0.5;
  const base = add(add(F.o, mul(F.f, -h.palmLength * 0.3)), add(mul(F.t, side), mul(F.n, -h.palmThickness * 0.5)));
  const a = abduction * DEG;
  const b = tilt * DEG;
  const dir = unit(add(mul(add(mul(F.f, Math.cos(a)), mul(F.t, Math.sin(a))), Math.cos(b)), mul(F.n, Math.sin(b))));
  let axis = unit(cross(dir, sub(opposeTo, base)));
  if (len(axis) < 0.5) axis = cross(F.f, F.n);
  return { base, dir, axis, segments: th.segments, radius: th.radius, limits: GRASP_ESTIMATES.jointLimits.thumb };
}

export interface DigitResult {
  /** flexion per joint, degrees */
  joints: [number, number, number];
  /** distance from the surface (≥ 0), metres */
  gap: number;
  /** depth inside the surface (≥ 0), metres */
  penetration: number;
  touching: boolean;
  /** the segment nearest the surface (0 proximal … 2 distal), -1 = palm */
  segment: number;
  /** the surface point nearest the digit and the surface normal there (object frame) */
  point: Vec3;
  normal: Vec3;
  tip: Vec3;
  /**
   * Drawing only (grasp visualization, docs/character-system/GRASP_VISUALIZATION.md; not in any fingerprint): a
   * digit's axis from its base through each joint to the tip, or the palm's four corners on its skin side; and the
   * radius (half thickness for the palm) the solver measured with.
   */
  bones?: Vec3[];
  radius?: number;
}

export interface HandGrasp {
  side: 'L' | 'R';
  affordance: string;
  strategy: string;
  /** the hand frame on the object (object frame): palm contact origin, finger axis, palm normal */
  placement: { origin: Vec3; fingerAxis: Vec3; palmNormal: Vec3; standoff: number };
  digits: Record<Digit, DigitResult>;
  issues: string[];
}

function measureDigit(c: Chain | null, ang: number[], s: ObjectShape, palmPts?: { pts: Vec3[]; r: number }): DigitResult {
  let best = Infinity;
  let seg = -1;
  let point: Vec3 = [0, 0, 0];
  let deepest = 0;
  let tip: Vec3 = [0, 0, 0];
  let bones: Vec3[] = [];
  let radius = 0;
  if (c) {
    const segs = chainPoints(c, ang);
    tip = segs[2][SAMPLES];
    bones = [c.base, ...segs.map((x) => x[SAMPLES])];
    radius = c.radius;
    segs.forEach((pts, j) =>
      pts.forEach((p) => {
        const d = objectSdf(p, s) - c.radius;
        if (d < best) {
          best = d;
          seg = j;
          point = p;
        }
        deepest = Math.max(deepest, -d);
      }),
    );
  } else if (palmPts) {
    // corners of the 11 × 5 sample grid (palmPoints): along the fingers i = 0…10, across k = 0…4
    bones = [0, 4, 54, 50].map((i) => palmPts.pts[i]!);
    radius = palmPts.r;
    for (const p of palmPts.pts) {
      const d = objectSdf(p, s) - palmPts.r;
      if (d < best) {
        best = d;
        point = p;
      }
      deepest = Math.max(deepest, -d);
    }
    tip = point;
  }
  const r2 = (x: number) => Math.round(x * 1e5) / 1e5;
  // the contact point on the object's surface (the digit's nearest axis point projected onto the surface)
  const normal = sdfNormal(point, s);
  const surface = sub(point, mul(normal, objectSdf(point, s)));
  return {
    joints: (c ? [ang[0] / DEG, ang[1] / DEG, ang[2] / DEG] : [0, 0, 0]).map((x) => Math.round(x * 10) / 10) as [number, number, number],
    gap: r2(Math.max(best, 0)),
    penetration: r2(deepest),
    touching: best <= TOUCH,
    segment: seg,
    point: surface.map(r2) as Vec3,
    normal: normal.map(r2) as Vec3,
    tip: tip.map(r2) as Vec3,
    bones: bones.map((b) => b.map(r2) as Vec3),
    radius: r2(radius),
  };
}

function palmPoints(h: HandModel, F: Frame): { pts: Vec3[]; r: number } {
  const r = h.palmThickness / 2;
  const pts: Vec3[] = [];
  for (let i = 0; i <= 10; i++)
    for (let k = 0; k <= 4; k++) {
      const y = -h.palmLength / 2 + (h.palmLength * i) / 10;
      const x = -h.palmWidth / 2 + (h.palmWidth * k) / 4;
      pts.push(add(F.o, add(add(mul(F.f, y * 0.9), mul(F.t, x)), mul(F.n, -r))));
    }
  return { pts, r };
}

/** The hand frame for an affordance: the palm `standoff` off the surface, moved by `offset` (object frame). */
function frameFor(a: Affordance, side: 'L' | 'R', standoff: number, offset: Vec3 = [0, 0, 0]): Frame {
  const n = unit(a.frame.palmNormal);
  const f = unit(sub(a.frame.fingerAxis, mul(n, dot(a.frame.fingerAxis, n))));
  const t = side === 'R' ? cross(f, n) : cross(n, f);
  return { o: add(add(a.frame.position, mul(n, -standoff)), offset), f, n, t };
}

const LATERAL_CURL = [45 * DEG, 60 * DEG, 30 * DEG];

export function solveHand(h: HandModel, obj: InteractionObject, a: Affordance, st: GraspStrategy, intentUp?: Vec3): HandGrasp {
  const s = obj.shape;
  const n = unit(a.frame.palmNormal);
  // the opposition point: the middle of the span the hand closes over; an opposing thumb curls towards it
  const across = add(a.frame.position, mul(n, a.aperture / 2));
  const up = unit(intentUp ?? [0, 1, 0]);
  const supports = (d: DigitResult) => d.touching && dot(d.normal, up) < -0.3;
  const lateral = st.id === 'lateral';
  // fingers and palm for one placement (the thumb is added by thumbFor)
  const attempt = (standoff: number, offset: Vec3, pre: number[] = [0, 0, 0]) => {
    const F = frameFor(a, h.side, standoff, offset);
    const chains = fingerChains(h, F);
    const digits = {} as Record<Digit, DigitResult>;
    for (const f of ['index', 'middle', 'ring', 'little'] as const) {
      const ang = lateral ? LATERAL_CURL : st.close.includes(f) ? closeChain(chains[f], s, pre) : [0, 0, 0];
      digits[f] = measureDigit(chains[f], ang, s);
    }
    digits.palm = measureDigit(null, [], s, palmPoints(h, F));
    return { F, digits };
  };
  const thumbFor = (F: Frame, abduction: number, tilt: number): DigitResult => {
    const target = st.thumb === 'clear' ? add(F.o, mul(F.n, -0.05)) : across;
    const c = thumbChain(h, F, abduction, tilt, target, lateral);
    return measureDigit(c, st.thumb === 'oppose' ? closeChain(c, s) : [0, 0, 0], s);
  };
  const score = (digits: Record<Digit, DigitResult>, withThumb: boolean) => {
    let x = 0;
    for (const d of st.required) {
      if (d === 'thumb' && !withThumb) continue;
      const r = digits[d];
      x += r.gap * 10 + r.penetration * 50 + (st.padSegment !== undefined && d !== 'palm' && r.segment !== st.padSegment ? 0.01 : 0);
      if (st.support && d !== 'palm' && d !== 'thumb' && !supports(r)) x += 0.02;
    }
    if (withThumb) x += digits.thumb.penetration * 50;
    for (const d of DIGITS) if ((d !== 'thumb' || withThumb) && obj.forbidden.some((z) => digits[d].touching && inZone(digits[d].point, z))) x += 0.05;
    // the palm must not rest on the object in a pinch or hook; squeezing grasps must oppose
    if (st.palm === 'search' && digits.palm.touching) x += 0.05;
    if (st.oppose) {
      const groups: [Digit[], Digit[]] = withThumb ? st.oppose : [st.oppose[0].filter((d) => d !== 'thumb'), st.oppose[1]];
      if (groups[0].length && !opposed(digits, groups)) x += 0.03;
    }
    return x;
  };
  // 1. placement (fingers and palm). Flat support: the palm centre on the affordance. Lateral pinch: the object
  //    laid against the thumb side of the curled index's middle segment. Otherwise searched: power grasps keep the
  //    palm on the surface and slide along the fingers (a bar sits under the distal palm, not its centre); pinches
  //    and hooks also hold the palm off the surface.
  let cands: Array<{ F: Frame; digits: Record<Digit, DigitResult>; standoff: number; score: number }> = [];
  if (st.id === 'flat') {
    const r = attempt(0, [0, 0, 0]);
    cands = [{ ...r, standoff: 0, score: 0 }];
  } else if (lateral) {
    const F0 = frameFor(a, h.side, 0);
    const idx = fingerChains(h, F0).index;
    const mid = chainPoints(idx, LATERAL_CURL)[1][SAMPLES / 2];
    const r = attempt(0, sub(a.frame.position, add(mid, mul(F0.t, idx.radius))));
    cands = [{ ...r, standoff: 0, score: 0 }];
  } else {
    const span = h.digits.middle.segments.reduce((x, y) => x + y, 0);
    const F0 = frameFor(a, h.side, 0);
    // pad pinches line the object up with the index rather than the palm centre
    const lateralShift = st.id === 'precision' ? mul(F0.t, -h.palmWidth / 2) : ([0, 0, 0] as Vec3);
    for (let i = 0; i <= (st.palm === 'search' ? 10 : 0); i++)
      for (let k = -8; k <= 6; k++) {
        const standoff = st.palm === 'search' ? 0.004 + (span * 0.9 * i) / 10 : 0;
        for (const pre of st.preshapes ?? [[0, 0, 0]]) {
          const r = attempt(
            standoff,
            add(mul(F0.f, (h.palmLength * k) / 12), lateralShift),
            pre.map((x) => x * DEG),
          );
          cands.push({ ...r, standoff, score: score(r.digits, false) });
        }
      }
    cands.sort((x, y) => x.score - y.score);
    cands = cands.slice(0, 3);
  }
  // 2. thumb: an opposing thumb's CMC posture is searched on the best placements; the others are fixed
  let best = { ...cands[0], score: Infinity };
  for (const c of cands) {
    const postures: Array<[number, number]> =
      st.thumb === 'oppose' && !lateral
        ? THUMB_SEARCH.abduction.flatMap((ab) => THUMB_SEARCH.tilt.map((t) => [ab, t] as [number, number]))
        : [THUMB_FIXED[lateral ? 'lateral' : st.thumb === 'oppose' ? 'lateral' : st.thumb]];
    for (const [ab, t] of postures) {
      const digits = { ...c.digits, thumb: thumbFor(c.F, ab, t) };
      const sc = score(digits, true);
      if (sc < best.score - 1e-9) best = { ...c, digits, score: sc };
    }
  }
  const issues: string[] = [];
  for (const d of st.required) {
    const x = best.digits[d];
    if (!x.touching) issues.push(`${d} does not reach the surface (gap ${(x.gap * 1000).toFixed(1)} mm)`);
  }
  for (const d of DIGITS) if (best.digits[d].penetration > PEN_LIMIT) issues.push(`${d} penetrates ${(best.digits[d].penetration * 1000).toFixed(1)} mm`);
  if (st.thumb === 'clear' && best.digits.thumb.touching) issues.push('thumb should stay clear but touches');
  if (st.palm === 'search' && best.digits.palm.touching) issues.push('the palm rests on the object in a pinch or hook');
  if (st.support) {
    const under = st.required.filter((d) => d !== 'palm' && d !== 'thumb' && supports(best.digits[d]));
    if (under.length < 2) issues.push(`a ${st.id} must carry the object from below: ${under.length} finger(s) under it`);
  }
  return {
    side: h.side,
    affordance: a.id,
    strategy: st.id,
    placement: { origin: best.F.o, fingerAxis: best.F.f, palmNormal: best.F.n, standoff: Math.round(best.standoff * 1e5) / 1e5 },
    digits: best.digits,
    issues,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// plausibility

function inZone(p: Vec3, z: ForbiddenZone) {
  return shapeSdf(sub(p, z.at), z.shape) <= TOUCH;
}

function handChecks(obj: InteractionObject, g: HandGrasp, st: GraspStrategy): string[] {
  const out = [...g.issues];
  // opposition: a squeezing grasp needs contacts that push against each other
  if (st.oppose && !opposed(g.digits, st.oppose)) out.push(`no ${st.oppose[0].join('/')} contact opposes a ${st.oppose[1].join('/')} contact (normals less than ~107° apart)`);
  for (const z of obj.forbidden)
    for (const d of DIGITS) {
      const x = g.digits[d];
      if (x.touching && inZone(x.point, z)) out.push(`${d} touches the forbidden zone ${z.id} (${z.reason})`);
    }
  return out;
}

export interface GraspPlan {
  hands: Array<{ side: 'L' | 'R'; affordance: string; strategy: string }>;
}

export interface GraspSolution {
  engine: string;
  object: string;
  intent: string;
  plan: GraspPlan;
  hands: HandGrasp[];
  /** why each rejected plan was rejected (feasibility before solving, or the measured result) */
  rejected: Array<{ plan: GraspPlan; reasons: string[] }>;
  issues: string[];
  verdict: 'plausible' | 'implausible' | 'infeasible';
  metrics: { contacts: number; required: number; maxPenetrationMm: number; maxRequiredGapMm: number };
  fingerprints: { object: string; hands: string[]; solution: string };
}

/** Before solving: can this hand take this affordance with this strategy at all (span, mass, side)? */
export function feasibility(h: HandModel, obj: InteractionObject, a: Affordance, st: GraspStrategy, handsSharing: number): string[] {
  const out: string[] = [];
  if (a.hands !== 'either' && a.hands !== h.side) out.push(`${a.id} is for the ${a.hands} hand`);
  const lim = GRASP_LIMITS[st.grasp];
  const rel = a.aperture / h.length;
  if (rel < lim.aperture[0] || rel > lim.aperture[1]) out.push(`${st.id} over ${(a.aperture * 1000).toFixed(0)} mm is ${rel.toFixed(2)} hand lengths, outside ${lim.aperture[0]}–${lim.aperture[1]}`);
  const share = obj.mass / handsSharing;
  if (share > lim.maxOneHandMass) out.push(`${share.toFixed(2)} kg on one ${st.grasp} exceeds ${lim.maxOneHandMass} kg (estimate)`);
  return out;
}

export interface SolveOptions {
  /** the character's hands; one is enough for a one-handed intent */
  hands: Partial<Record<'L' | 'R', HandModel>>;
  /** shoulder half-width and arm reach of the body (two-handed holds: the grip points must be reachable together) */
  body?: { shoulderHalfWidth: number; reach: number };
}

function plans(obj: InteractionObject, intent: InteractionIntent, two: boolean): GraspPlan[] {
  const affs = intent.affordances.map((id) => obj.affordances.find((a) => a.id === id)).filter((a): a is Affordance => !!a);
  const out: GraspPlan[] = [];
  if (!two) {
    for (const a of affs) for (const s of a.strategies) for (const side of a.hands === 'either' ? (['R', 'L'] as const) : [a.hands]) out.push({ hands: [{ side, affordance: a.id, strategy: s }] });
  } else {
    // two hands: the left hand takes the earlier affordance of the intent's list, the right the later (an intent lists
    // two-handed affordances from the character's left to right, so the arms do not cross)
    for (const [i, a] of affs.entries())
      for (const b of affs.slice(i + 1)) {
        if (a.hands === 'R' || b.hands === 'L') continue;
        for (const sa of a.strategies)
          for (const sb of b.strategies)
            out.push({
              hands: [
                { side: 'L', affordance: a.id, strategy: sa },
                { side: 'R', affordance: b.id, strategy: sb },
              ],
            });
      }
  }
  return out;
}

/**
 * Choose and solve a grasp for an intent. Plans are tried in the intent's order of preference: one hand first
 * (unless the intent asks for two), then two hands if the intent allows it. The first plan that is feasible and
 * measures as plausible wins; every rejected plan is reported with its reasons.
 */
export function solveGrasp(obj: InteractionObject, intentId: string, opts: SolveOptions): GraspSolution {
  const intent = obj.intents.find((i) => i.id === intentId);
  if (!intent) throw new Error(`${obj.id} has no intent "${intentId}" (has ${obj.intents.map((i) => i.id).join(', ')})`);
  const rejected: GraspSolution['rejected'] = [];
  const order = intent.hands === 1 ? [false] : intent.hands === 2 ? [true] : [false, true];
  for (const two of order) {
    for (const plan of plans(obj, intent, two)) {
      const reasons: string[] = [];
      const parts: Array<{ h: HandModel; a: Affordance; st: GraspStrategy }> = [];
      for (const p of plan.hands) {
        const h = opts.hands[p.side];
        const a = obj.affordances.find((x) => x.id === p.affordance)!;
        const st = GRASP_STRATEGIES[p.strategy];
        if (!h) reasons.push(`no ${p.side} hand`);
        else if (!st) reasons.push(`unknown strategy ${p.strategy}`);
        else {
          reasons.push(...feasibility(h, obj, a, st, plan.hands.length).map((r) => `${p.side}: ${r}`));
          parts.push({ h, a, st });
        }
      }
      if (two && opts.body && parts.length === 2) {
        const sep = len(sub(parts[0].a.frame.position, parts[1].a.frame.position));
        const max = 2 * opts.body.shoulderHalfWidth + 1.4 * opts.body.reach;
        if (sep > max) reasons.push(`the grip points are ${sep.toFixed(2)} m apart, more than both arms reach together (${max.toFixed(2)} m, estimate)`);
      }
      if (reasons.length) {
        rejected.push({ plan, reasons });
        continue;
      }
      const hands = parts.map(({ h, a, st }) => solveHand(h, obj, a, st, intent.up));
      const issues = hands.flatMap((g, i) => handChecks(obj, g, parts[i].st).map((x) => `${g.side}: ${x}`));
      if (intent.control) {
        const c = obj.controls.find((x) => x.id === intent.control);
        if (!c) issues.push(`unknown control ${intent.control}`);
        else {
          const d = Math.min(...hands.map((g) => len(sub(g.digits[c.digit].tip, c.at))));
          if (d > c.reach) issues.push(`control ${c.id}: the ${c.digit} tip is ${(d * 1000).toFixed(0)} mm from it (reach ${(c.reach * 1000).toFixed(0)} mm)`);
        }
      }
      if (issues.length) {
        rejected.push({ plan, reasons: issues });
        continue;
      }
      return finish(
        obj,
        intent,
        plan,
        hands,
        rejected,
        [],
        'plausible',
        parts.map((p) => p.st),
        opts,
      );
    }
  }
  // nothing plausible: report the best measured attempt if there is one, otherwise infeasible
  const last = rejected.length ? rejected[rejected.length - 1] : undefined;
  return {
    engine: GRASP_ENGINE_VERSION,
    object: objectRef(obj),
    intent: intent.id,
    plan: last?.plan ?? { hands: [] },
    hands: [],
    rejected,
    issues: ['no feasible and plausible grasp for this hand and intent'],
    verdict: 'infeasible',
    metrics: { contacts: 0, required: 0, maxPenetrationMm: 0, maxRequiredGapMm: 0 },
    fingerprints: { object: objectFingerprint(obj), hands: Object.values(opts.hands).map((h) => handFingerprint(h!)), solution: hash16({ infeasible: objectFingerprint(obj), intent: intent.id }) },
  };
}

function finish(
  obj: InteractionObject,
  intent: InteractionIntent,
  plan: GraspPlan,
  hands: HandGrasp[],
  rejected: GraspSolution['rejected'],
  issues: string[],
  verdict: GraspSolution['verdict'],
  sts: GraspStrategy[],
  opts: SolveOptions,
): GraspSolution {
  let contacts = 0;
  let required = 0;
  let pen = 0;
  let gap = 0;
  hands.forEach((g, i) => {
    for (const d of DIGITS) {
      if (g.digits[d].touching) contacts++;
      pen = Math.max(pen, g.digits[d].penetration);
    }
    for (const d of sts[i].required) {
      required++;
      gap = Math.max(gap, g.digits[d].gap);
    }
  });
  const handFps = hands.map((g) => handFingerprint(opts.hands[g.side]!));
  const sol: GraspSolution = {
    engine: GRASP_ENGINE_VERSION,
    object: objectRef(obj),
    intent: intent.id,
    plan,
    hands,
    rejected,
    issues,
    verdict,
    metrics: { contacts, required, maxPenetrationMm: Math.round(pen * 1e4) / 10, maxRequiredGapMm: Math.round(gap * 1e4) / 10 },
    fingerprints: { object: objectFingerprint(obj), hands: handFps, solution: '' },
  };
  // versioned strategies (added after engine 1.0.0) hash their version in; plans of the original eight hash as before
  const strategies = planStrategyVersions(plan);
  sol.fingerprints.solution = hash16({
    engine: GRASP_ENGINE_VERSION,
    object: sol.fingerprints.object,
    hands: handFps,
    intent: intent.id,
    plan,
    ...(Object.keys(strategies).length ? { strategies } : {}),
  });
  return sol;
}

// ---------------------------------------------------------------------------------------------------------------------
// registry

export interface GripRecord {
  key: string;
  object: string;
  intent: string;
  hands: string[];
  engine: string;
  objectFingerprint: string;
  solution: string;
  verdict: GraspSolution['verdict'];
  plan: GraspPlan;
  /** versions of the versioned strategies the plan uses (absent when it uses none) */
  strategies?: Record<string, string>;
}

export const gripKey = (object: string, intent: string, hands: string[]) => `${object}/${intent}/${[...hands].sort().join('+')}`;

export function gripRecord(s: GraspSolution): GripRecord {
  return {
    key: gripKey(s.object, s.intent, s.fingerprints.hands),
    object: s.object,
    intent: s.intent,
    hands: s.fingerprints.hands,
    engine: s.engine,
    objectFingerprint: s.fingerprints.object,
    solution: s.fingerprints.solution,
    verdict: s.verdict,
    plan: s.plan,
    ...(Object.keys(planStrategyVersions(s.plan)).length ? { strategies: planStrategyVersions(s.plan) } : {}),
  };
}

/**
 * Which recorded grips are stale: the object changed (same id and version but other content, or a new version),
 * the hand changed (a body regenerated with other hands has other hand fingerprints), the engine changed, or a
 * versioned strategy the grip used changed version. A stale grip must be solved again; nothing is reused silently.
 */
export function staleGrips(records: GripRecord[], current: { objects: InteractionObject[]; hands: string[] }): Array<{ key: string; reasons: string[] }> {
  const out: Array<{ key: string; reasons: string[] }> = [];
  for (const r of records) {
    const reasons: string[] = [];
    const [id] = r.object.split('@');
    const o = current.objects.find((x) => x.id === id);
    if (!o) reasons.push(`object ${id} no longer exists`);
    else if (objectRef(o) !== r.object) reasons.push(`object ${r.object} → ${objectRef(o)}`);
    else if (objectFingerprint(o) !== r.objectFingerprint) reasons.push(`object ${r.object} changed without a new version`);
    for (const h of r.hands) if (!current.hands.includes(h)) reasons.push(`hand ${h} is not a current hand`);
    if (r.engine !== GRASP_ENGINE_VERSION) reasons.push(`engine ${r.engine} → ${GRASP_ENGINE_VERSION}`);
    for (const [id, v] of Object.entries(r.strategies ?? {})) {
      const now = GRASP_STRATEGIES[id]?.version;
      if (now !== v) reasons.push(now ? `strategy ${id} ${v} → ${now}` : `strategy ${id} ${v} no longer exists`);
    }
    if (reasons.length) out.push({ key: r.key, reasons });
  }
  return out;
}
