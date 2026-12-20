/**
 * Dynamic grasp on a motion skeleton (Stage III Part IV §7, global stage 4). It extends the character engine's static
 * grasp solver (characterSystem.grasp: an idealised hand model placed on an object, digits closed by an adaptive rule,
 * internal Stage 2 Part III, global stage 3) to the rig and to time; the solver itself is unchanged.
 *
 * - rigHand(): the rig's hand measured from its rest pose (wrist, middle knuckle, digit bone lengths, knuckle span) as
 *   a character-engine HandModel. The palm thickness and the digit radii stay GRASP_ESTIMATES: a skeleton has no
 *   surface. The hand frame (palm-skin centre, finger axis, palm normal) is fixed in the wrist bone.
 * - wristTargetFor(): the world wrist transform that puts the rig's hand frame on a solved placement.
 * - shapeHand(): the solution's digit shape on the rig, blended from open: fingers by hinge flexion per joint; the
 *   thumb by aiming its three bones along the solution's thumb (in the hand frame), since its CMC abduction and tilt
 *   are not a hinge. An approximation of the thumb's 2-DOF carpometacarpal joint, reported as such.
 * - closeOnObject(): adaptive closing on the rig itself, joint by joint (proximal first): a joint flexes until a bone
 *   it moves touches the object (a capsule of the digit's radius against the object's signed distance); a digit that
 *   starts inside opens first. The rig's palm and knuckles are not where the model's are, so the solution's angles
 *   are a start, not the answer.
 * - measureHand(): gap and penetration of each digit and the palm on the rig, and what contact that supports.
 * - adductOutOfSupport() (1.1.0): an open hand whose spread fingers would enter the surface under the object brings
 *   those fingers toward the middle finger, as a hand does over a table; a hand that stays clear is not changed.
 * - physicalEstimate(): a static estimate of whether the contacts can hold the object (support from below, or
 *   opposition with friction). Estimated coefficients; nothing is simulated.
 * - graspWindows(): the lifecycle (approach, pre-grasp, contact, closure, hold, manipulate, release, recover).
 *
 * Contact claims are kept apart (track.ts ContactKind): a digit near the surface is visual proximity, a digit within
 * the touch tolerance is geometric contact, a carried object is a constrained attachment; nothing here is a
 * physically simulated contact.
 */
import { characterSystem } from '../character/index.js';
import { jointAxes, palmFrame, type JointAxes } from './anatomy.js';
import { defaultPole, reachWithBody, solveTwoBone, type BodyReachResult, type TwoBoneResult } from './ik.js';
import {
  add,
  clamp,
  cross,
  DEG,
  dist,
  dot,
  length,
  lerp3,
  normalize,
  qAxisAngle,
  qConj,
  qFromMat3,
  qMul,
  qNormalize,
  qRotate,
  qSlerp,
  scale,
  sub,
  xApply,
  xInverse,
  xMul,
  type Q,
  type V3,
  type Xform,
} from './math.js';
import { jointBone, tailPos, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';
import type { ContactKind } from './track.js';

type G = typeof characterSystem.grasp;
export type HandModel = ReturnType<G['referenceHand']>;
export type GraspSolution = ReturnType<G['solveGrasp']>;
export type HandGrasp = GraspSolution['hands'][number];
export type InteractionObject = Parameters<G['solveGrasp']>[0];
export type ObjectShape = InteractionObject['shape'];
export type Finger = 'thumb' | 'index' | 'middle' | 'ring' | 'little';
export type HandPart = Finger | 'palm';

export const MOTION_GRASP_VERSION = '1.1.0';
export const FINGERS: readonly Finger[] = ['thumb', 'index', 'middle', 'ring', 'little'];
const CANONICAL: Record<Finger, string> = { thumb: 'thumb', index: 'index', middle: 'middle', ring: 'ring', little: 'pinky' };

/** Contact tolerances, metres: a digit touches within `touch`, is near within `near`, may sink `penetration`. */
export const GRASP_TOLERANCES = { touch: 0.002, near: 0.01, penetration: 0.003 } as const;

/** The hand frame: palm-skin centre, finger axis (wrist to knuckles), palm normal (into the object), thumb side. */
export interface HandFrame {
  o: V3;
  f: V3;
  n: V3;
  t: V3;
}

export interface RigHand {
  side: Side;
  model: HandModel;
  wrist: number;
  /** rig bones of each digit, proximal to distal */
  digits: Record<Finger, readonly number[]>;
  axes: Record<Finger, JointAxes>;
  /** the hand frame (+Y finger axis, +Z palm normal, origin the palm-skin centre) in the wrist bone's frame */
  handInBone: Xform;
  /** what the hand model takes from the rig and what it estimates */
  measured: string[];
  estimates: string[];
}

/** Rotation whose columns are f × n, f, n (local +Y = finger axis, +Z = palm normal). */
function frameRotation(f: V3, n: V3): Q {
  const x = cross(f, n);
  return qFromMat3([x[0], f[0], n[0], x[1], f[1], n[1], x[2], f[2], n[2]]);
}

/** Orthonormal (f, n) with n made perpendicular to f. */
function orthoFN(f: readonly number[], n: readonly number[]): [V3, V3] {
  const fu = normalize(f);
  return [fu, normalize(sub(n, scale(fu, dot(n, fu))))];
}

/** The rig's hand, measured from its rest pose. Throws when a digit chain is missing (the rig validation names it). */
export function rigHand(skel: Skeleton, side: Side, axesMap: Map<CanonicalJoint, JointAxes> = jointAxes(skel)): RigHand {
  const wrist = jointBone(skel, `hand.${side}`);
  const digits = {} as Record<Finger, readonly number[]>;
  const axes = {} as Record<Finger, JointAxes>;
  for (const f of FINGERS) {
    const j = `${CANONICAL[f]}.${side}` as CanonicalJoint;
    const bones = skel.joints.get(j) ?? [];
    const a = axesMap.get(j);
    if (bones.length !== 3 || !a) throw new Error(`rig hand ${side}: ${j} has ${bones.length} mapped bones (3 needed)`);
    digits[f] = bones;
    axes[f] = a;
  }
  const W = skel.restWorld[wrist].t;
  const knuckle = (f: Finger): V3 => skel.restWorld[digits[f][0]].t;
  const [f, n] = orthoFN(sub(knuckle('middle'), W), palmFrame(skel, side).normal);
  const palmLength = dist(knuckle('middle'), W);
  const palmWidth = dist(knuckle('index'), knuckle('little'));
  const segs = (d: Finger): [number, number, number] => digits[d].map((b) => skel.lengths[b]) as [number, number, number];
  const handLength = palmLength + segs('middle').reduce((s, x) => s + x, 0);
  const names: Record<Finger, string> = { thumb: 'finger1', index: 'finger2', middle: 'finger3', ring: 'finger4', little: 'finger5' };
  const fingerSegments = { [side]: Object.fromEntries(FINGERS.map((d) => [names[d], segs(d)])) } as Record<Side, Record<string, [number, number, number]>>;
  const model = characterSystem.grasp.handFromMeasurements({ handMiddle: handLength, palmWidth: { L: palmWidth, R: palmWidth }, fingers: { L: {}, R: {} }, fingerSegments }, side);
  model.palmLength = palmLength;
  const o = add(add(W, scale(f, palmLength / 2)), scale(n, model.palmThickness / 2));
  const handInBone = xMul(xInverse(skel.restWorld[wrist]), { q: frameRotation(f, n), t: o });
  return {
    side,
    model,
    wrist,
    digits,
    axes,
    handInBone,
    measured: ['hand length (wrist to middle knuckle + middle finger bones)', 'palm length (wrist to middle knuckle)', 'palm width (index to little knuckle)', 'digit segments (bone lengths)'],
    estimates: [
      'palm thickness and digit radii: GRASP_ESTIMATES ratios (the skeleton has no surface)',
      'palm surface: half the palm thickness off the wrist-knuckle line, on the curl side',
      ...model.estimates,
    ],
  };
}

/** The hand frame in the world for a pose's world transforms. */
export function handFrame(hand: RigHand, world: readonly Xform[]): HandFrame {
  const X = xMul(world[hand.wrist], hand.handInBone);
  const f = qRotate(X.q, [0, 1, 0]),
    n = qRotate(X.q, [0, 0, 1]);
  return { o: X.t, f, n, t: hand.side === 'R' ? cross(f, n) : cross(n, f) };
}

/** A placement of the grasp solver (object frame) in the world. */
export function placementWorld(placement: HandGrasp['placement'], objectPose: Xform): HandFrame & { standoff: number } {
  const [f, n] = orthoFN(qRotate(objectPose.q, placement.fingerAxis), qRotate(objectPose.q, placement.palmNormal));
  return { o: xApply(objectPose, placement.origin), f, n, t: cross(f, n), standoff: placement.standoff };
}

/** The world wrist transform that puts the rig's hand frame on a placement (optionally backed off along −n). */
export function wristTargetFor(hand: RigHand, placement: HandGrasp['placement'], objectPose: Xform, backOff = 0): Xform {
  const P = placementWorld(placement, objectPose);
  const T: Xform = { q: frameRotation(P.f, P.n), t: sub(P.o, scale(P.n, backOff)) };
  return xMul(T, xInverse(hand.handInBone));
}

// ---------------------------------------------------------------------------------------------------------------------
// digits

/** Local rotation of a digit bone flexed by `deg` about its chain's hinge axis (as stance.ts setFingerCurl). */
function flexLocal(skel: Skeleton, b: number, a: JointAxes, deg: number): Q {
  const r = skel.restWorld[b].q;
  const ax = qRotate(qConj(r), a.flex);
  const h = (deg * DEG) / 2;
  return [Math.cos(h), ax[0] * Math.sin(h), ax[1] * Math.sin(h), ax[2] * Math.sin(h)];
}

/** Digit shape of an open, slightly relaxed hand (degrees per joint; the pre-grasp shape before closing). */
export const OPEN_HAND = { finger: [8, 10, 6], thumb: [0, 5, 5] } as const;

/** Local rotations of an open hand (fingers and thumb flexed by OPEN_HAND). */
export function openHandLocals(skel: Skeleton, hand: RigHand): Map<number, Q> {
  const out = new Map<number, Q>();
  for (const d of FINGERS) {
    const ang = d === 'thumb' ? OPEN_HAND.thumb : OPEN_HAND.finger;
    hand.digits[d].forEach((b, i) => out.set(b, flexLocal(skel, b, hand.axes[d], ang[i])));
  }
  return out;
}

/**
 * The solution's digit shape on the rig as local rotations, with the wrist where the pose has it: fingers flexed by
 * the solution's joint angles (or left open, `fingers: 'open'`, the start of closeOnObject on the rig, whose knuckles
 * are not where the model's are); the thumb's bones aimed along the solution's thumb segments, expressed in the hand
 * frame (so the shape stays relative to the hand if the wrist misses its target).
 */
export function solutionLocals(skel: Skeleton, pose: MotionPose, hand: RigHand, grasp: HandGrasp, fingers: 'solution' | 'open' = 'solution'): Map<number, Q> {
  const out = new Map<number, Q>();
  for (const d of ['index', 'middle', 'ring', 'little'] as const)
    hand.digits[d].forEach((b, i) => out.set(b, flexLocal(skel, b, hand.axes[d], fingers === 'open' ? OPEN_HAND.finger[i] : (grasp.digits[d].joints[i] ?? 0))));
  const th = grasp.digits.thumb.bones;
  const work: MotionPose = { root: pose.root, local: pose.local.map((q) => [...q] as Q) };
  for (const [b, q] of out) work.local[b] = q;
  if (th && th.length >= 4) {
    // the solution's thumb directions in its placement basis (fingerAxis, palmNormal, f × n) …
    const [pf, pn] = orthoFN(grasp.placement.fingerAxis, grasp.placement.palmNormal);
    const px = cross(pf, pn);
    for (let j = 0; j < 3; j++) {
      const b = hand.digits.thumb[j];
      const d = normalize(sub(th[j + 1], th[j]));
      const c: V3 = [dot(d, px), dot(d, pf), dot(d, pn)];
      // … carried into the rig's hand frame
      const world = worldTransforms(skel, work);
      const F = handFrame(hand, world);
      const want = normalize(add(add(scale(cross(F.f, F.n), c[0]), scale(F.f, c[1])), scale(F.n, c[2])));
      const cur = normalize(qRotate(world[b].q, [0, 1, 0]));
      const R = swing(cur, want);
      const p = skel.parents[b];
      const frame = qMul(world[p].q, skel.restLocal[b].q);
      const q = qNormalize(qMul(qConj(frame), qMul(R, world[b].q)));
      work.local[b] = q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
      out.set(b, work.local[b]);
    }
  } else hand.digits.thumb.forEach((b, i) => out.set(b, flexLocal(skel, b, hand.axes.thumb, grasp.digits.thumb.joints[i] ?? 0)));
  return out;
}

/** Shortest rotation from a to b (unit vectors). */
function swing(a: V3, b: V3): Q {
  const c = cross(a, b);
  const s = length(c),
    co = dot(a, b);
  if (s < 1e-9) return co > 0 ? [1, 0, 0, 0] : qAxisAngle(Math.abs(a[0]) < 0.9 ? normalize(cross(a, [1, 0, 0])) : normalize(cross(a, [0, 1, 0])), Math.PI);
  return qAxisAngle(scale(c, 1 / s), Math.atan2(s, co));
}

/** Set the digit bones of a pose to a blend of two shapes (w = 0: a, 1: b). */
export function blendHand(pose: MotionPose, a: ReadonlyMap<number, Q>, b: ReadonlyMap<number, Q>, w: number): void {
  for (const [bone, qa] of a) {
    const qb = b.get(bone);
    pose.local[bone] = qb ? qSlerp(qa, qb, clamp(w, 0, 1)) : [...qa];
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// measurement

export interface PartContact {
  part: HandPart;
  /** distance from the surface (≥ 0), metres */
  gap: number;
  /** depth inside the surface (≥ 0), metres */
  penetration: number;
  /** the contact this supports (no claim beyond geometry: attachment and simulation are decided elsewhere) */
  kind: Extract<ContactKind, 'visual-proximity' | 'geometric-contact'> | 'none';
  /** bone of the digit nearest the surface (0 proximal … 2 distal), -1 = palm */
  segment: number;
  /** surface point nearest the part and the outward surface normal there, world */
  point: V3;
  normal: V3;
}

const SAMPLES = 8;

function sdfWorld(shape: ObjectShape, objectPose: Xform): (p: V3) => number {
  const inv = xInverse(objectPose);
  return (p) => characterSystem.grasp.objectSdf(xApply(inv, p), shape);
}

function gradient(sdf: (p: V3) => number, p: V3): V3 {
  const e = 1e-5;
  return normalize([sdf([p[0] + e, p[1], p[2]]) - sdf([p[0] - e, p[1], p[2]]), sdf([p[0], p[1] + e, p[2]]) - sdf([p[0], p[1] - e, p[2]]), sdf([p[0], p[1], p[2] + e]) - sdf([p[0], p[1], p[2] - e])]);
}

/** Sample points of a digit's bones from bone `from` on (capsule axis, head to tail). */
function digitSamples(skel: Skeleton, world: readonly Xform[], bones: readonly number[], from = 0): Array<{ p: V3; seg: number }> {
  const out: Array<{ p: V3; seg: number }> = [];
  for (let k = from; k < bones.length; k++) {
    const h = world[bones[k]].t,
      t = tailPos(skel, world, bones[k]);
    for (let s = 0; s <= SAMPLES; s++) out.push({ p: lerp3(h, t, s / SAMPLES), seg: k });
  }
  return out;
}

/** Palm samples: a grid over the palm's mid-plane (half the thickness behind the palm skin), radius half the thickness. */
function palmSamples(hand: RigHand, world: readonly Xform[]): V3[] {
  const F = handFrame(hand, world);
  const m = hand.model;
  const out: V3[] = [];
  for (let i = 0; i <= 10; i++)
    for (let k = 0; k <= 4; k++) {
      const y = (-m.palmLength / 2 + (m.palmLength * i) / 10) * 0.9;
      const x = -m.palmWidth / 2 + (m.palmWidth * k) / 4;
      out.push(add(F.o, add(add(scale(F.f, y), scale(F.t, x)), scale(F.n, -m.palmThickness / 2))));
    }
  return out;
}

function classify(gap: number, pen: number): PartContact['kind'] {
  if (pen > GRASP_TOLERANCES.penetration) return 'none';
  if (gap <= GRASP_TOLERANCES.touch) return 'geometric-contact';
  if (gap <= GRASP_TOLERANCES.near) return 'visual-proximity';
  return 'none';
}

/** Gap, penetration and contact kind of each digit and the palm of the rig hand against an object. */
export function measureHand(skel: Skeleton, world: readonly Xform[], hand: RigHand, shape: ObjectShape, objectPose: Xform): Record<HandPart, PartContact> {
  const sdf = sdfWorld(shape, objectPose);
  const out = {} as Record<HandPart, PartContact>;
  const finish = (part: HandPart, best: number, deepest: number, seg: number, at: V3): PartContact => {
    const normal = gradient(sdf, at);
    const point = sub(at, scale(normal, sdf(at)));
    const gap = Math.max(best, 0);
    return { part, gap, penetration: deepest, kind: classify(gap, deepest), segment: seg, point, normal };
  };
  for (const d of FINGERS) {
    const r = hand.model.digits[d].radius;
    let best = Infinity,
      deepest = 0,
      seg = 0,
      at: V3 = [0, 0, 0];
    for (const s of digitSamples(skel, world, hand.digits[d])) {
      const v = sdf(s.p) - r;
      if (v < best) [best, seg, at] = [v, s.seg, s.p];
      deepest = Math.max(deepest, -v);
    }
    out[d] = finish(d, best, deepest, seg, at);
  }
  const pr = hand.model.palmThickness / 2;
  let best = Infinity,
    deepest = 0,
    at: V3 = [0, 0, 0];
  for (const p of palmSamples(hand, world)) {
    const v = sdf(p) - pr;
    if (v < best) [best, at] = [v, p];
    deepest = Math.max(deepest, -v);
  }
  out.palm = finish('palm', best, deepest, -1, at);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// adaptive closing on the rig

export interface CloseResult {
  /** flexion added to each joint by the closing, degrees (negative: opened out of the object first) */
  added: Record<Finger, [number, number, number]>;
  /** digits that ended touching the surface */
  touching: Finger[];
  contacts: Record<HandPart, PartContact>;
}

/** Joint limits of the closing (degrees of flexion added on top of the start shape). */
const CLOSE_LIMITS: Record<'finger' | 'thumb', [number, number, number]> = { finger: [90, 100, 80], thumb: [45, 55, 80] };

/**
 * Close digits on the object, joint by joint from the proximal one, about each chain's hinge axis carried by the bone
 * (so an aimed thumb curls about its own axis): a joint flexes in 1° steps, then by bisection, until a bone it moves
 * touches; the next free joint continues after the touching bone. A digit that starts inside the object opens at its
 * base joint first (up to 40°). The pose is changed in place.
 */
export function closeOnObject(skel: Skeleton, pose: MotionPose, hand: RigHand, shape: ObjectShape, objectPose: Xform, digits: readonly Finger[] = FINGERS): CloseResult {
  const sdf = sdfWorld(shape, objectPose);
  const added = {} as Record<Finger, [number, number, number]>;
  for (const d of FINGERS) added[d] = [0, 0, 0];
  for (const d of digits) {
    const bones = hand.digits[d];
    const a = hand.axes[d];
    const base = bones.map((b) => [...pose.local[b]] as Q);
    const r = hand.model.digits[d].radius;
    const lim = d === 'thumb' ? CLOSE_LIMITS.thumb : CLOSE_LIMITS.finger;
    const ang = [0, 0, 0];
    const set = () =>
      bones.forEach((b, i) => {
        const ax = qRotate(qConj(skel.restWorld[b].q), a.flex);
        const h = (ang[i] * DEG) / 2;
        pose.local[b] = qNormalize(qMul(base[i], [Math.cos(h), ax[0] * Math.sin(h), ax[1] * Math.sin(h), ax[2] * Math.sin(h)]));
      });
    const clearance = (from: number): { d: number; seg: number } => {
      set();
      const w = worldTransforms(skel, pose);
      let best = Infinity,
        seg = -1;
      for (const s of digitSamples(skel, w, bones, from)) {
        const v = sdf(s.p) - r;
        if (v < best) [best, seg] = [v, s.seg];
      }
      return { d: best, seg };
    };
    while (clearance(0).d < -1e-6 && ang[0] > -40) ang[0] -= 1;
    if (clearance(0).d > GRASP_TOLERANCES.touch) {
      let j = 0;
      while (j < 3) {
        let lo = ang[j],
          hit = -1;
        for (let x = ang[j] + 1; x <= lim[j] + 1e-9; x += 1) {
          ang[j] = x;
          if (clearance(j).d <= 0) {
            let hi = x;
            for (let k = 0; k < 20; k++) {
              const mid = (lo + hi) / 2;
              ang[j] = mid;
              if (clearance(j).d <= 0) hi = mid;
              else lo = mid;
            }
            ang[j] = lo;
            hit = clearance(j).seg;
            break;
          }
          lo = x;
        }
        if (hit < 0) {
          ang[j] = lim[j];
          j++;
        } else {
          if (hit >= 2) break;
          j = Math.max(j + 1, hit + 1);
        }
      }
    }
    set();
    added[d] = [ang[0], ang[1], ang[2]];
  }
  const contacts = measureHand(skel, worldTransforms(skel, pose), hand, shape, objectPose);
  return { added, touching: FINGERS.filter((d) => contacts[d].kind === 'geometric-contact'), contacts };
}

/**
 * Open digits out of an object: every digit closer to the surface than `margin` (or inside it) at the pose is extended
 * at its base joint about the chain hinge in 1° steps (at most `maxDeg`) until it is `margin` clear. The pose is changed
 * in place; returns the degrees each digit was opened (0: already clear) and its clearance afterwards (metres). Used
 * for the pre-grasp and release shapes, which must slide along the palm normal without passing through the object.
 */
export function clearOfObject(
  skel: Skeleton,
  pose: MotionPose,
  hand: RigHand,
  shape: ObjectShape,
  objectPose: Xform,
  margin: number = GRASP_TOLERANCES.touch,
  maxDeg = 40,
): Record<Finger, { opened: number; clearance: number }> {
  const sdf = sdfWorld(shape, objectPose);
  const out = {} as Record<Finger, { opened: number; clearance: number }>;
  for (const d of FINGERS) {
    const bones = hand.digits[d];
    const a = hand.axes[d];
    const r = hand.model.digits[d].radius;
    const base = [...pose.local[bones[0]]] as Q;
    const ax = qRotate(qConj(skel.restWorld[bones[0]].q), a.flex);
    const clearance = (): number => {
      const w = worldTransforms(skel, pose);
      let best = Infinity;
      for (const smp of digitSamples(skel, w, bones, 0)) best = Math.min(best, sdf(smp.p) - r);
      return best;
    };
    let ang = 0;
    let c = clearance();
    while (c < margin && ang > -maxDeg) {
      ang -= 1;
      const h = (ang * DEG) / 2;
      pose.local[bones[0]] = qNormalize(qMul(base, [Math.cos(h), ax[0] * Math.sin(h), ax[1] * Math.sin(h), ax[2] * Math.sin(h)]));
      c = clearance();
    }
    out[d] = { opened: -ang, clearance: c };
  }
  return out;
}

/** Most a finger is brought toward the middle finger at its knuckle (degrees): the knuckle's abduction range. */
export const SUPPORT_ADDUCTION_MAX_DEG = 20;

/** Deepest penetration of one digit's bones (capsules) into any obstacle, metres (0 when clear). */
function digitObstaclePenetration(skel: Skeleton, world: readonly Xform[], hand: RigHand, d: Finger, obstacles: ReadonlyArray<(p: V3) => number>): number {
  const r = hand.model.digits[d].radius;
  let deepest = 0;
  for (const s of digitSamples(skel, world, hand.digits[d])) for (const o of obstacles) deepest = Math.max(deepest, r - o(s.p));
  return deepest;
}

/** Angle of a digit's first bone in the palm plane (degrees, about the palm normal from the finger axis). */
function spreadAngle(hand: RigHand, world: readonly Xform[], d: Finger): number {
  const F = handFrame(hand, world);
  const v = qRotate(world[hand.digits[d][0]].q, [0, 1, 0]);
  return Math.atan2(dot(v, F.t), dot(v, F.f)) / DEG;
}

/**
 * Bring fingers that enter an obstacle (the surface under the object) toward the middle finger, as an open hand does
 * over a table (MOTION_GRASP 1.1.0). `poses` are the same open hand at several wrist placements (the pre-grasp slide);
 * a finger is checked over all of them. A finger whose bones (capsules of its radius) reach into an obstacle anywhere
 * turns at its knuckle about the chain's abduction axis toward the middle finger, in 1° steps, until it is clear in
 * every pose. Fingers do not cross: a finger stops at its neighbour on the middle finger's side, and when the little
 * finger still needs room the ring finger moves with it (the fingers close up toward the middle finger, at most
 * SUPPORT_ADDUCTION_MAX_DEG each). The thumb keeps the solution's shape and the middle finger is the reference;
 * neither moves. Fingers that are clear are not touched, so a hand that stays out of the obstacles is unchanged bit
 * for bit. The finger locals change in every pose alike. Returns, per digit, the degrees moved and the deepest
 * penetration left over the poses (metres).
 */
export function adductOutOfSupport(
  skel: Skeleton,
  poses: readonly MotionPose[],
  hand: RigHand,
  obstacles: ReadonlyArray<(p: V3) => number>,
  maxDeg = SUPPORT_ADDUCTION_MAX_DEG,
): Record<Finger, { adducted: number; penetration: number }> {
  const pen = (d: Finger): number => Math.max(0, ...poses.map((p) => digitObstaclePenetration(skel, worldTransforms(skel, p), hand, d, obstacles)));
  const out = {} as Record<Finger, { adducted: number; penetration: number }>;
  for (const d of FINGERS) out[d] = { adducted: 0, penetration: pen(d) };
  if (!obstacles.length || !poses.length) return out;
  // one finger's knuckle turn toward the middle finger, in every pose; the sign is found once, on the first pose
  const w0 = worldTransforms(skel, poses[0]);
  const mid = spreadAngle(hand, w0, 'middle');
  const turn = (['index', 'ring', 'little'] as const).reduce(
    (acc, d) => {
      const b0 = hand.digits[d][0];
      const ax = qRotate(qConj(skel.restWorld[b0].q), hand.axes[d].abd);
      const base = poses.map((p) => [...p.local[b0]] as Q);
      // at 0° the finger gets its own rotation back exactly (a renormalised copy would differ in the last bits)
      const set = (deg: number) =>
        poses.forEach((p, i) => {
          const h = (deg * DEG) / 2;
          p.local[b0] = deg === 0 ? ([...base[i]] as Q) : qNormalize(qMul(base[i], [Math.cos(h), ax[0] * Math.sin(h), ax[1] * Math.sin(h), ax[2] * Math.sin(h)]));
        });
      const a0 = spreadAngle(hand, w0, d);
      set(1);
      const sign = Math.abs(spreadAngle(hand, worldTransforms(skel, poses[0]), d) - mid) < Math.abs(a0 - mid) ? 1 : -1;
      set(0);
      acc[d] = { deg: 0, sign, set, side: Math.sign(a0 - mid) };
      return acc;
    },
    {} as Record<'index' | 'ring' | 'little', { deg: number; sign: number; set: (deg: number) => void; side: number }>,
  );
  const angle = (d: Finger): number => spreadAngle(hand, worldTransforms(skel, poses[0]), d);
  // one more degree for finger d, unless it would pass its inner neighbour (or the middle finger) or its range
  const step = (d: 'index' | 'ring' | 'little', inner: Finger): boolean => {
    const t = turn[d];
    if (Math.abs(t.deg) + 1 > maxDeg) return false;
    t.set(t.deg + t.sign);
    if (Math.sign(angle(d) - angle(inner)) !== Math.sign(t.side) && Math.abs(angle(d) - angle(inner)) > 1e-9) {
      t.set(t.deg);
      return false;
    }
    t.deg += t.sign;
    return true;
  };
  // ulnar side: the little finger closes up on the ring finger, which closes up on the middle finger
  for (let guard = 0; guard < 4 * maxDeg; guard++) {
    const pr = pen('ring'),
      pl = pen('little');
    if (pr <= 0 && pl <= 0) break;
    if (pr > 0) {
      if (!step('ring', 'middle')) {
        if (pl <= 0 || !step('little', 'ring')) break;
      }
      continue;
    }
    if (!step('little', 'ring') && !(step('ring', 'middle') && step('little', 'ring'))) break;
  }
  // radial side: the index finger closes up on the middle finger
  while (pen('index') > 0 && step('index', 'middle'));
  for (const d of FINGERS) out[d] = { adducted: d === 'index' || d === 'ring' || d === 'little' ? Math.abs(turn[d].deg) : 0, penetration: pen(d) };
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// physical estimate (not a simulation)

export const GRIP_ESTIMATES = {
  /** skin on a dry smooth surface (ceramic, plastic): a working value, not measured */
  friction: 0.5,
  /** factor on the weight a grip is sized for */
  safety: 1.5,
  /** grip force held comfortably for seconds, N (power grasp; a precision pinch is about a quarter) */
  comfortablePower: 40,
  comfortablePrecision: 10,
} as const;

export interface PhysicalEstimate {
  simulated: false;
  method: string;
  weightN: number;
  /** some contact pushes up on the object from below (its outward normal faces down) */
  supportFromBelow: boolean;
  /** two contacts push against each other (outward normals more than 120° apart) */
  opposed: boolean;
  /** normal force each opposing contact needs to carry the weight by friction, N (0 when supported from below) */
  requiredGripN: number;
  comfortableGripN: number;
  holds: boolean;
  reason: string;
}

/** Can these contacts hold an object of this mass against gravity? Static estimate with GRIP_ESTIMATES. */
export function physicalEstimate(contacts: Record<HandPart, PartContact>, mass: number, up: V3 = [0, 0, 1], grasp: 'power' | 'precision' = 'power'): PhysicalEstimate {
  const touching = Object.values(contacts).filter((c) => c.kind === 'geometric-contact');
  const weightN = mass * 9.81;
  const supportFromBelow = touching.some((c) => dot(c.normal, up) < -0.3);
  let opposed = false;
  for (let i = 0; i < touching.length && !opposed; i++) for (let j = i + 1; j < touching.length; j++) if (dot(touching[i].normal, touching[j].normal) < -0.5) opposed = true;
  const E = GRIP_ESTIMATES;
  const requiredGripN = supportFromBelow ? 0 : opposed ? (weightN * E.safety) / (2 * E.friction) : Infinity;
  const comfortableGripN = grasp === 'power' ? E.comfortablePower : E.comfortablePrecision;
  const holds = supportFromBelow || (opposed && requiredGripN <= comfortableGripN);
  const reason = supportFromBelow
    ? 'a contact carries the object from below'
    : opposed
      ? `opposing contacts need ${requiredGripN.toFixed(1)} N each by friction (μ ${E.friction}, safety ${E.safety}); comfortable ${comfortableGripN} N`
      : `${touching.length} contacts, none opposed and none from below: nothing holds the object`;
  return {
    simulated: false,
    method: `static friction-cone estimate (μ ${E.friction} estimated, safety ${E.safety}); no solver`,
    weightN,
    supportFromBelow,
    opposed,
    requiredGripN: Number.isFinite(requiredGripN) ? requiredGripN : -1,
    comfortableGripN,
    holds,
    reason,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// arm placement

export interface HandPlacementResult {
  body: BodyReachResult | null;
  arm: TwoBoneResult;
  /** distance and angle between the rig's hand frame and the wanted one after solving */
  positionError: number;
  orientationErrorDeg: number;
}

/**
 * Bring the wrist to a world transform: a whole-body reach first when the shoulder is beyond `reachFraction` of the
 * arm (hip hinge and spine, feet kept on their anchors), then two-bone arm IK with the wrist orientation (clamped to
 * the wrist's limits; the difference is reported, not hidden). `poleLocal` is the elbow direction in the character's
 * frame for the left arm (x out, y back, z up; mirrored for the right); default ik.ts defaultPole.
 */
export function placeHand(
  skel: Skeleton,
  pose: MotionPose,
  hand: RigHand,
  wrist: Xform,
  opts: { heading: number; anchors?: Partial<Record<Side, Xform>>; reachFraction?: number; axesMap?: Map<CanonicalJoint, JointAxes>; poleLocal?: V3 } = { heading: 0 },
): HandPlacementResult {
  const axesMap = opts.axesMap ?? jointAxes(skel);
  const side = hand.side;
  let world = worldTransforms(skel, pose);
  const sh = world[jointBone(skel, `upperarm.${side}`)].t;
  const el = world[jointBone(skel, `forearm.${side}`)].t;
  const armReach = dist(sh, el) + dist(el, world[hand.wrist].t);
  let body: BodyReachResult | null = null;
  const fraction = opts.reachFraction ?? 0.92;
  if (dist(sh, wrist.t) > fraction * armReach) body = reachWithBody(skel, pose, side, wrist.t, { fraction: fraction - 0.02, anchors: opts.anchors }, axesMap);
  const hq: Q = [Math.cos(opts.heading / 2), 0, 0, Math.sin(opts.heading / 2)];
  const pole = opts.poleLocal ? qRotate(hq, normalize([opts.poleLocal[0] * (side === 'L' ? 1 : -1), opts.poleLocal[1], opts.poleLocal[2]])) : defaultPole('arm', side, hq);
  const arm = solveTwoBone(skel, pose, 'arm', side, { position: wrist.t, pole, orientation: wrist.q }, axesMap);
  world = worldTransforms(skel, pose);
  const got = world[hand.wrist];
  const dq = qMul(got.q, qConj(wrist.q));
  return { body, arm, positionError: dist(got.t, wrist.t), orientationErrorDeg: (2 * Math.acos(Math.min(1, Math.abs(dq[0])))) / DEG };
}

// ---------------------------------------------------------------------------------------------------------------------
// lifecycle

export const GRASP_PHASES = ['approach', 'pre-grasp', 'contact', 'closure', 'hold', 'manipulate', 'release', 'recover'] as const;
export type GraspPhase = (typeof GRASP_PHASES)[number];

export interface PhaseWindow {
  phase: GraspPhase;
  frames: [number, number];
}

/**
 * Frame windows of a grasp lifecycle from durations in seconds (consecutive, inclusive ranges; a zero duration gives
 * an empty window that is still listed, so a missing phase is visible rather than silently absent).
 */
export function graspWindows(start: number, fps: number, seconds: Partial<Record<GraspPhase, number>>): PhaseWindow[] {
  const out: PhaseWindow[] = [];
  let f = start;
  for (const phase of GRASP_PHASES) {
    const n = Math.max(0, Math.round((seconds[phase] ?? 0) * fps));
    out.push({ phase, frames: [f, f + n - 1] });
    f += n;
  }
  return out;
}

/** Phase of a frame (null outside every window) and the progress through it, 0…1. */
export function phaseAt(windows: readonly PhaseWindow[], frame: number): { phase: GraspPhase; u: number } | null {
  for (const w of windows) if (frame >= w.frames[0] && frame <= w.frames[1]) return { phase: w.phase, u: w.frames[1] > w.frames[0] ? (frame - w.frames[0]) / (w.frames[1] - w.frames[0]) : 1 };
  return null;
}
