/**
 * Interaction primitives of the motion engine (Stage III Part IV §9, global stage 4): pick, place, carry, pass, push,
 * pull and support, and foundations for doors, drawers, buttons and leaning. A primitive produces hand targets over
 * normalised time and says what kind of contact each phase claims (track.ts ContactKind); the scenario layer turns them
 * into frames.
 *
 * Kinematic only. An object moves because a constraint ties it to a hand (constrained attachment) or because a hand
 * pushes it along a declared axis; nothing is simulated, and no primitive reports a physically simulated contact.
 * The foundations (door, drawer, button, lean) generate and validate the hand path against the mechanism's geometry;
 * no full-body scenario exercises them in Part IV.
 */
import { characterSystem } from '../character/index.js';
import { JOINT_LIMITS, jointAxes, measureJoint, setJoint, type JointAxes } from './anatomy.js';
import { affordanceVariant } from './objects.js';
import { hipAxis, plantFeet, reachWithBody, rotateRootAbout } from './ik.js';
import { supportState, type FootSole } from './balance.js';
import { add, clamp, DEG, dot, headingOf, lerp3, normalize, qAxisAngle, qRotate, qSlerp, scale, smootherstep, sub, xInverse, xMul, type V3, type Xform } from './math.js';
import { clonePose, jointBone, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';
import {
  FINGERS,
  adductOutOfSupport,
  blendHand,
  clearOfObject,
  closeOnObject,
  measureHand,
  openHandLocals,
  physicalEstimate,
  placeHand,
  solutionLocals,
  wristTargetFor,
  type CloseResult,
  type Finger,
  type GraspSolution,
  type HandGrasp,
  type HandPlacementResult,
  type InteractionObject,
  type PhysicalEstimate,
  type RigHand,
} from './grasp.js';
import type { ContactKind } from './track.js';

export const MOTION_INTERACTION_VERSION = '1.1.0';

// ---------------------------------------------------------------------------------------------------------------------
// grasp choice by reachability

export interface GraspCandidate {
  object: InteractionObject;
  yawDeg: number;
  tiltDeg: number;
  /** affordance moved along the object's up axis, metres */
  lift: number;
  /** elbow direction used (character frame, left arm; see placeHand) */
  poleLocal: V3;
  solution: GraspSolution;
  hand: HandGrasp;
  wrist: Xform;
  placement: HandPlacementResult;
  /** the rig hand closed on the object at this placement (adaptive closing) and its contacts */
  closed: CloseResult;
  /** deepest penetration of the closed hand into an obstacle (the supporting surface), metres */
  obstaclePenetration: number;
  physical: PhysicalEstimate;
  /** the arm realises the placement within ORIENTATION_TOLERANCE_DEG and 2 mm, nothing enters an obstacle, the contacts hold */
  acceptable: boolean;
  /** acceptable: |tilt| + |yaw| (the most natural grip wins); otherwise orientation error + mm of position error + 1000 */
  score: number;
  /** the whole-body posture the placement needs (null: the arm alone), knee bend included; blend it with applyBodyReach */
  body: BodyReachParams | null;
  /** 1.1.0 checks, present when chooseGrasp was asked for them (`preGrasp`, `balance`) */
  checks?: GraspChecks;
}

/** What the 1.1.0 acceptance measured on a variant the 1.0.0 rules accept (absent: not measured). */
export interface GraspChecks {
  /** the open hand along its pre-grasp slide (pre-grasp → grasp), with fingers brought out of the support */
  preGrasp?: {
    /** deepest penetration of the open hand into an obstacle over the slide, mm */
    obstacleMm: number;
    /** deepest penetration of the open hand into the object over the slide, mm */
    objectMm: number;
    /** largest wrist orientation and position error over the slide */
    wristErrorDeg: number;
    wristErrorMm: number;
    /** degrees each finger was brought toward the middle finger (adductOutOfSupport) */
    adductedDeg: Record<Finger, number>;
  };
  /** signed distance of the centre of mass's ground projection inside the support polygon at the grip, mm */
  comMarginMm?: number;
  ok: boolean;
  reasons: string[];
}

/** Bending the knees to lower the shoulder (MOTION_INTERACTION 1.1.0): the pelvis drops and moves back. */
export interface KneeBend {
  /** pelvis drop, metres */
  drop: number;
  /** pelvis move backward (against the facing direction), metres: the least, in KNEE_BEND.backStep steps, that keeps
   * both ankles within KNEE_BEND.ankleMaxDeg of dorsiflexion with the feet flat on their anchors */
  back: number;
  /** the pelvis translation, world, metres */
  shift: V3;
  /** the larger ankle dorsiflexion of the bent pose, degrees */
  ankleDeg: number;
}

/**
 * Knee-bend constants (1.1.0). A knee bend with the feet flat needs ankle dorsiflexion; past the ankle's limit
 * (anatomy.ts JOINT_LIMITS, 20°) the foot would have to tip on its heel, so the pelvis moves back until both ankles
 * stay `ankleMarginDeg` inside it, and the hip hinge of the reach brings the trunk forward over the feet.
 */
export const KNEE_BEND = { ankleMarginDeg: 2, backStep: 0.005, maxBack: 0.4 } as const;

/** Samples of the pre-grasp slide the 1.1.0 acceptance checks (the scenario's contact stage checks every frame). */
export const PRE_GRASP_SAMPLES = 8;

/** The rule set a grasp choice's result comes from: '1.0.0' when the 1.0.0 rules choose the same grip. */
export type GraspRules = '1.0.0' | '1.1.0';

/**
 * Elbow directions a grasp choice tries (character frame, left arm: x out, y back, z up), most natural first: the
 * default (back and slightly out), out, and out and raised (the elbow lifts so the forearm meets a low object level).
 */
export const GRASP_POLES: readonly V3[] = [
  [0.5, 1, -0.3],
  [1, 0.6, 0],
  [1, 0.2, 0.5],
];

/** Wrist orientation error a grasp choice accepts (degrees): about the wrist limits' tolerance. */
export const ORIENTATION_TOLERANCE_DEG = 5;

export interface GraspChoice {
  best: GraspCandidate | null;
  tried: Array<{
    yawDeg: number;
    tiltDeg: number;
    lift: number;
    poleLocal: V3;
    verdict: string;
    orientationErrorDeg: number | null;
    positionErrorMm: number | null;
    obstacleMm: number | null;
    holds: boolean | null;
    acceptable: boolean;
    reasons: string[];
    /** pelvis drop of the knee-bend level tried, metres (1.1.0; absent for the standing level) */
    kneeBendM?: number;
  }>;
  /** '1.0.0' when `best` is the grip the 1.0.0 rules choose (standing, 1.0.0 acceptance); '1.1.0' otherwise */
  rules: GraspRules;
  /** the knee bend of `best` (null: standing) */
  kneeBend: KneeBend | null;
  /** why the knee-bend levels were not tried although no standing variant was acceptable (1.1.0) */
  kneeBendsSkipped?: string;
}

/**
 * The static solver places a hand on an object without knowing the arm. Here each variant of the affordance (turned
 * about an axially symmetric object's axis by `yawsDeg` around the direction from the shoulder, tilted by `tiltsDeg`)
 * is solved, the arm is solved to it on a copy of the pose and the rig hand closed on the object. A variant is
 * acceptable when the arm realises it (wrist orientation within ORIENTATION_TOLERANCE_DEG after the wrist's limits,
 * position within 2 mm), the closed hand stays out of the obstacles (the surface the object stands on: fingers cannot
 * wrap under a cup on a table) and the static estimate says the contacts hold. Among acceptable variants the least
 * turned and tilted wins; if none is acceptable the best-realised one is returned with acceptable = false. Every
 * variant tried is reported.
 *
 * 1.1.0 (opt-in, each by its option; without them the choice is the 1.0.0 one):
 * - `preGrasp`: a variant is acceptable only if the open hand can also slide along the palm normal from the
 *   pre-grasp (`backOff` back) onto the grip as the scenario moves it: out of the obstacles (≤ 1 mm, fingers brought
 *   out of the support by adductOutOfSupport), at most 3 mm into the object, the wrist within 5° and 2 mm.
 * - `balance`: and only if the centre of mass stays over the support polygon at the grip.
 * - `kneeBends`: pelvis drops (metres, least first) tried when no variant of the standing level is acceptable: the
 *   pelvis drops and moves back (kneeBendFor), the feet stay on their anchors, the reach and arm are solved from there
 *   and the first level with an acceptable variant wins. A tall body lowers its shoulder to reach a low object level.
 *   The levels are not tried when they cannot help: when the solver places no standing variant (that is the hand and
 *   the object, which a bend does not change) or when the object is not below the working shoulder (a bend lowers the
 *   shoulder away from it); `kneeBendsSkipped` says which.
 * `rules` says whether the result is the one the 1.0.0 rules give.
 */
export function chooseGrasp(
  skel: Skeleton,
  pose: MotionPose,
  hand: RigHand,
  obj: InteractionObject,
  objectPose: Xform,
  intent: string,
  affordance: string,
  opts: {
    heading: number;
    anchors?: Partial<Record<Side, Xform>>;
    yawsDeg?: readonly number[];
    tiltsDeg?: readonly number[];
    polesLocal?: readonly V3[];
    lifts?: readonly number[];
    axesMap?: Map<CanonicalJoint, JointAxes>;
    obstacles?: ReadonlyArray<(p: V3) => number>;
    /** 1.1.0: also check the open hand's pre-grasp slide (`backOff` metres back along the palm normal) */
    preGrasp?: { backOff: number };
    /** 1.1.0: also require the centre of mass over the support polygon at the grip (soles, world floor height) */
    balance?: { soles: Record<Side, FootSole>; floor: number };
    /** 1.1.0: pelvis drops (metres, least first) tried when no standing variant is acceptable; needs `anchors` */
    kneeBends?: readonly number[];
  },
): GraspChoice {
  const axesMap = opts.axesMap ?? jointAxes(skel);
  const world = worldTransforms(skel, pose);
  const sh = world[jointBone(skel, `upperarm.${hand.side}`)].t;
  // the affordance's finger axis (object +Z when untouched) turned to point along the shoulder→object direction
  const d = sub(objectPose.t, sh);
  const objectYaw = headingOf(qRotate(objectPose.q, [0, 0, 1]));
  const base = headingOf([d[0], d[1], 0]) - objectYaw;
  const tried: GraspChoice['tried'] = [];
  let best: GraspCandidate | null = null;
  // the 1.0.0 choice (standing, 1.0.0 acceptance and score), kept to report whether the result differs from it
  let legacy: GraspCandidate | null = null;
  let legacyScore = Infinity;
  let legacyAccepted = false;
  const anchors = opts.anchors && opts.anchors.L && opts.anchors.R ? (opts.anchors as Record<Side, Xform>) : null;
  const levels = [0, ...(anchors ? (opts.kneeBends ?? []) : [])];
  let bendOfBest: KneeBend | null = null;
  let kneeBendsSkipped: string | undefined;
  for (const drop of levels) {
    if (best?.acceptable) break;
    if (drop > 0 && !tried.some((t) => t.verdict === 'plausible')) {
      kneeBendsSkipped = 'the solver places no variant on this hand, which a knee bend does not change';
      break;
    }
    if (drop > 0 && objectPose.t[2] >= sh[2]) {
      kneeBendsSkipped = 'the object is not below the working shoulder, and a knee bend lowers the shoulder away from it';
      break;
    }
    const bend = drop > 0 ? kneeBendFor(skel, pose, anchors!, opts.heading, drop, axesMap) : null;
    const start = bend ? kneeBentPose(skel, pose, bend, anchors!, axesMap) : pose;
    let bestHere: GraspCandidate | null = null;
    for (const poleLocal of opts.polesLocal ?? GRASP_POLES)
      for (const lift of opts.lifts ?? [0])
        for (const yawDeg of opts.yawsDeg ?? [0, -20, 20]) {
          for (const tiltDeg of opts.tiltsDeg ?? [0, 15, 30, 45]) {
            const variant = affordanceVariant(obj, affordance, base + yawDeg * DEG, tiltDeg * DEG, lift);
            const solution = characterSystem.grasp.solveGrasp(variant, intent, { hands: { [hand.side]: hand.model } });
            const g = solution.hands.find((h) => h.side === hand.side);
            if (solution.verdict !== 'plausible' || !g) {
              tried.push({
                yawDeg,
                tiltDeg,
                lift,
                poleLocal,
                verdict: solution.verdict,
                orientationErrorDeg: null,
                positionErrorMm: null,
                obstacleMm: null,
                holds: null,
                acceptable: false,
                reasons: [...solution.issues, ...solution.rejected.flatMap((r) => r.reasons)].slice(0, 4),
                ...(bend ? { kneeBendM: bend.drop } : {}),
              });
              continue;
            }
            const wrist = wristTargetFor(hand, g.placement, objectPose);
            const trial = clonePose(start);
            const placement = placeHand(skel, trial, hand, wrist, { heading: opts.heading, anchors: opts.anchors, axesMap, poleLocal });
            blendHand(trial, openHandLocals(skel, hand), solutionLocals(skel, trial, hand, g, 'open'), 1);
            const closed = closeOnObject(skel, trial, hand, variant.shape, objectPose);
            const obstaclePenetration = handObstaclePenetration(skel, worldTransforms(skel, trial), hand, opts.obstacles ?? []);
            const physical = physicalEstimate(closed.contacts, obj.mass, [0, 0, 1]);
            const realised = placement.orientationErrorDeg <= ORIENTATION_TOLERANCE_DEG && placement.positionError <= 0.002 && placement.arm.limitIssues.length === 0;
            const accepted100 = realised && obstaclePenetration <= 0.001 && physical.holds;
            const score100 = accepted100
              ? Math.abs(tiltDeg) + Math.abs(yawDeg) + 10 * GRASP_POLES.findIndex((q) => q === poleLocal) + Math.abs(lift) * 200
              : 1000 + placement.orientationErrorDeg + placement.positionError * 1000 + obstaclePenetration * 1000;
            const reasons = [
              ...placement.arm.limitIssues,
              ...(obstaclePenetration > 0.001 ? [`hand ${(obstaclePenetration * 1000).toFixed(1)} mm into an obstacle`] : []),
              ...(physical.holds ? [] : [physical.reason]),
            ];
            const body: BodyReachParams | null = bend
              ? {
                  side: hand.side,
                  hinge: placement.body?.hinge ?? 0,
                  spine: placement.body ? placement.body.spine : { flex: 0, twist: 0, abd: 0 },
                  kneeBend: bend,
                }
              : placement.body
                ? { side: hand.side, hinge: placement.body.hinge, spine: placement.body.spine }
                : null;
            const cand: GraspCandidate = {
              object: variant,
              yawDeg,
              tiltDeg,
              lift,
              poleLocal,
              solution,
              hand: g,
              wrist,
              placement,
              closed,
              obstaclePenetration,
              physical,
              acceptable: accepted100,
              score: score100,
              body,
            };
            if (!bend && (!legacy || score100 < legacyScore - 1e-9)) [legacy, legacyScore, legacyAccepted] = [cand, score100, accepted100];
            // the 1.1.0 checks, only on what the 1.0.0 rules accept (the rest is rejected already)
            if (accepted100 && (opts.preGrasp || opts.balance)) {
              const checks = graspChecks(skel, pose, hand, cand, objectPose, opts, axesMap, trial);
              if (!checks.ok) reasons.push(...checks.reasons);
              cand.checks = checks;
              cand.acceptable = checks.ok;
              if (!checks.ok) cand.score = 1000 + placement.orientationErrorDeg + placement.positionError * 1000 + obstaclePenetration * 1000;
            }
            tried.push({
              yawDeg,
              tiltDeg,
              lift,
              poleLocal,
              verdict: solution.verdict,
              orientationErrorDeg: placement.orientationErrorDeg,
              positionErrorMm: placement.positionError * 1000,
              obstacleMm: obstaclePenetration * 1000,
              holds: physical.holds,
              acceptable: cand.acceptable,
              reasons,
              ...(bend ? { kneeBendM: bend.drop } : {}),
            });
            if (!bestHere || cand.score < bestHere.score - 1e-9) bestHere = cand;
          }
        }
    // a level with an acceptable variant wins outright; otherwise keep the best realised over all levels
    if (bestHere && (!best || bestHere.acceptable || bestHere.score < best.score - 1e-9)) {
      best = bestHere;
      bendOfBest = bend;
    }
  }
  // the 1.0.0 rules give `legacy` with acceptable = legacyAccepted; anything else is a 1.1.0 result
  const rules: GraspRules = best === legacy && (best === null || best.acceptable === legacyAccepted) ? '1.0.0' : '1.1.0';
  return { best, tried, rules, kneeBend: bendOfBest, ...(kneeBendsSkipped ? { kneeBendsSkipped } : {}) };
}

/** The 1.1.0 checks of a variant the 1.0.0 rules accept (see chooseGrasp). `atGrip` is its placed pose. */
function graspChecks(
  skel: Skeleton,
  pose: MotionPose,
  hand: RigHand,
  cand: GraspCandidate,
  objectPose: Xform,
  opts: Parameters<typeof chooseGrasp>[7],
  axesMap: Map<CanonicalJoint, JointAxes>,
  atGrip: MotionPose,
): GraspChecks {
  const reasons: string[] = [];
  const out: GraspChecks = { ok: true, reasons };
  if (opts.preGrasp) {
    const anchors = opts.anchors as Record<Side, Xform> | undefined;
    const slide = preGraspSlide(skel, pose, hand, cand.body, anchors ?? null, cand.wrist, {
      heading: opts.heading,
      poleLocal: cand.poleLocal,
      axesMap,
      backOff: opts.preGrasp.backOff,
      samples: PRE_GRASP_SAMPLES,
    });
    // the open shape as the scenario makes it: open fingers, the solution's thumb, digits opened out of the object
    const last = slide.poses[slide.poses.length - 1];
    blendHand(last, openHandLocals(skel, hand), solutionLocals(skel, last, hand, cand.hand, 'open'), 1);
    clearOfObject(skel, last, hand, cand.object.shape, objectPose, 0.005);
    const digitBones = FINGERS.flatMap((f) => hand.digits[f]);
    for (const p of slide.poses) for (const b of digitBones) p.local[b] = [...last.local[b]] as (typeof p.local)[number];
    const adducted = adductOutOfSupport(skel, slide.poses, hand, opts.obstacles ?? []);
    let obstacle = 0,
      object = 0;
    for (const p of slide.poses) {
      const w = worldTransforms(skel, p);
      obstacle = Math.max(obstacle, handObstaclePenetration(skel, w, hand, opts.obstacles ?? []));
      object = Math.max(object, ...Object.values(measureHand(skel, w, hand, cand.object.shape, objectPose)).map((c) => c.penetration));
    }
    out.preGrasp = {
      obstacleMm: obstacle * 1000,
      objectMm: object * 1000,
      wristErrorDeg: slide.wristErrorDeg,
      wristErrorMm: slide.wristErrorMm,
      adductedDeg: Object.fromEntries(FINGERS.map((f) => [f, adducted[f].adducted])) as Record<Finger, number>,
    };
    if (obstacle > 0.001) reasons.push(`the open hand enters an obstacle by ${(obstacle * 1000).toFixed(1)} mm on its pre-grasp slide`);
    if (object > 0.003) reasons.push(`the open hand enters the object by ${(object * 1000).toFixed(1)} mm on its pre-grasp slide`);
    if (slide.wristErrorDeg > ORIENTATION_TOLERANCE_DEG || slide.wristErrorMm > 2)
      reasons.push(`the wrist misses the pre-grasp slide by ${slide.wristErrorDeg.toFixed(1)}° / ${slide.wristErrorMm.toFixed(1)} mm`);
  }
  if (opts.balance) {
    const st = supportState(skel, worldTransforms(skel, atGrip), opts.balance.soles, opts.balance.floor);
    out.comMarginMm = st.margin * 1000;
    if (!(st.margin >= 0)) reasons.push(`the centre of mass is ${(-st.margin * 1000).toFixed(0)} mm outside the feet at the grip`);
  }
  out.ok = reasons.length === 0;
  return out;
}

/**
 * The knee bend that drops the pelvis by `drop` (1.1.0): the pelvis also moves back, in KNEE_BEND.backStep steps up
 * to KNEE_BEND.maxBack, until both ankles are within the ankle's dorsiflexion limit less KNEE_BEND.ankleMarginDeg
 * with the feet flat on their anchors (the leg IK clamps an ankle at its limit, which would tip the foot onto its
 * heel). The bend is measured on a copy of the pose.
 */
export function kneeBendFor(skel: Skeleton, pose: MotionPose, anchors: Record<Side, Xform>, heading: number, drop: number, axesMap = jointAxes(skel)): KneeBend {
  const fwd: V3 = [Math.sin(heading), -Math.cos(heading), 0];
  const ankleMax = JOINT_LIMITS.ankle.flex[1] - KNEE_BEND.ankleMarginDeg;
  const ankles = (b: KneeBend): number => {
    const w = worldTransforms(skel, kneeBentPose(skel, pose, b, anchors, axesMap));
    return Math.max(...(['L', 'R'] as const).map((s) => measureJoint(skel, w, axesMap.get(`foot.${s}`)!).flex));
  };
  const make = (back: number): KneeBend => ({ drop, back, shift: [-fwd[0] * back, -fwd[1] * back, -drop], ankleDeg: 0 });
  let k = 0;
  let b = make(0);
  let a = ankles(b);
  while (a > ankleMax && (k + 1) * KNEE_BEND.backStep <= KNEE_BEND.maxBack + 1e-9) {
    k++;
    b = make(k * KNEE_BEND.backStep);
    a = ankles(b);
  }
  return { ...b, ankleDeg: a };
}

/** A copy of a pose with a knee bend applied: the pelvis moved by its shift, the feet re-planted on their anchors. */
export function kneeBentPose(skel: Skeleton, pose: MotionPose, b: KneeBend, anchors: Record<Side, Xform>, axesMap: Map<CanonicalJoint, JointAxes>): MotionPose {
  const p = clonePose(pose);
  p.root = { q: p.root.q, t: add(p.root.t, b.shift) };
  plantFeet(skel, p, anchors, axesMap);
  return p;
}

/** The arm poses of an open hand's pre-grasp slide: the wrist from `backOff` back along the palm normal to the grip. */
export interface PreGraspSlide {
  /** samples + 1 poses, pre-grasp first, the grip last (body posture applied, arm solved; digits as in `base`) */
  poses: MotionPose[];
  wristErrorDeg: number;
  wristErrorMm: number;
}

/**
 * The pre-grasp slide as the cup scenario moves the hand (1.1.0): the body posture blended in fully, then the arm
 * solved to each wrist on the straight line from the backed-off wrist to the grip (no further body reach).
 */
export function preGraspSlide(
  skel: Skeleton,
  base: MotionPose,
  hand: RigHand,
  body: BodyReachParams | null,
  anchors: Record<Side, Xform> | null,
  graspWrist: Xform,
  opts: { heading: number; poleLocal: V3; axesMap?: Map<CanonicalJoint, JointAxes>; backOff: number; samples?: number },
): PreGraspSlide {
  const axesMap = opts.axesMap ?? jointAxes(skel);
  const pre = backedOff(graspWrist, hand, opts.backOff);
  const n = opts.samples ?? PRE_GRASP_SAMPLES;
  const poses: MotionPose[] = [];
  let wristErrorDeg = 0,
    wristErrorMm = 0;
  for (let k = 0; k <= n; k++) {
    const u = k / n;
    const p = clonePose(base);
    if (body && anchors) applyBodyReach(skel, p, body, 1, anchors, axesMap);
    const r = placeHand(skel, p, hand, { q: qSlerp(pre.q, graspWrist.q, u), t: lerp3(pre.t, graspWrist.t, u) }, { heading: opts.heading, axesMap, poleLocal: opts.poleLocal, reachFraction: 99 });
    wristErrorDeg = Math.max(wristErrorDeg, r.orientationErrorDeg);
    wristErrorMm = Math.max(wristErrorMm, r.positionError * 1000);
    poses.push(p);
  }
  return { poses, wristErrorDeg, wristErrorMm };
}

/**
 * Deepest penetration of the hand's digits (capsules of their model radius) into any obstacle (signed distance functions,
 * world), metres. The palm, the wrist and the rest of the arm are not in it: clearance.ts measures them.
 */
export function handObstaclePenetration(skel: Skeleton, world: readonly Xform[], hand: RigHand, obstacles: ReadonlyArray<(p: V3) => number>): number {
  if (!obstacles.length) return 0;
  let deepest = 0;
  for (const d of Object.keys(hand.digits) as Array<keyof RigHand['digits']>) {
    const r = hand.model.digits[d].radius;
    for (const b of hand.digits[d]) {
      const h = world[b].t,
        t = add(h, qRotate(world[b].q, [0, skel.lengths[b], 0]));
      for (let k = 0; k <= 4; k++) for (const sdf of obstacles) deepest = Math.max(deepest, r - sdf(lerp3(h, t, k / 4)));
    }
  }
  return deepest;
}

// ---------------------------------------------------------------------------------------------------------------------
// whole-body reach as a blendable posture

export interface BodyReachParams {
  side: Side;
  /** forward hip hinge, degrees, and spine flexion, twist and lateral bend added to the base posture */
  hinge: number;
  spine: { flex: number; twist: number; abd: number };
  /** 1.1.0: a knee bend under the reach (the pelvis moved first; absent: standing) */
  kneeBend?: KneeBend;
}

/** Solve the whole-body reach for a target once (on a copy) and return it as parameters to blend in over time. */
export function solveBodyReach(skel: Skeleton, pose: MotionPose, side: Side, target: V3, anchors: Record<Side, Xform>, fraction = 0.9, axesMap = jointAxes(skel)): BodyReachParams {
  const trial = clonePose(pose);
  const r = reachWithBody(skel, trial, side, target, { fraction, anchors }, axesMap);
  return { side, hinge: r.hinge, spine: r.spine };
}

/**
 * Apply a fraction w of a body reach to a pose (a knee bend's pelvis shift, hip hinge about the hip axis, spine angles
 * added), then re-plant the feet on their anchors. Linear in w, so a reach blended in by a smooth weight moves the
 * trunk smoothly.
 */
export function applyBodyReach(skel: Skeleton, pose: MotionPose, p: BodyReachParams, w: number, anchors: Record<Side, Xform>, axesMap = jointAxes(skel)): Record<Side, number> {
  // 1.1.0: a knee bend moves the pelvis first (a fraction w of its shift); the hinge then turns about the lowered hips
  if (p.kneeBend && w !== 0) pose.root = { q: pose.root.q, t: add(pose.root.t, scale(p.kneeBend.shift, w)) };
  const world = worldTransforms(skel, pose);
  const spine = axesMap.get('spine')!;
  const base = measureJoint(skel, world, spine);
  if (p.hinge !== 0 && w !== 0) {
    const { centre, lateral } = hipAxis(skel, world);
    rotateRootAbout(pose, centre, qAxisAngle(lateral, p.hinge * w * DEG));
  }
  setJoint(skel, pose, spine, { flex: base.flex + p.spine.flex * w, twist: base.twist + p.spine.twist * w, abd: base.abd + p.spine.abd * w });
  return plantFeet(skel, pose, anchors, axesMap);
}

// ---------------------------------------------------------------------------------------------------------------------
// hand paths

/** A hand target over normalised time u ∈ [0, 1], with the contact the phase claims. */
export interface HandPath {
  side: Side;
  label: string;
  wrist: (u: number) => Xform;
  contact: ContactKind | 'none';
}

/** Smooth path between two wrist transforms (position by smootherstep, rotation by slerp on the same weight). */
export function blendPath(side: Side, label: string, a: Xform, b: Xform, contact: HandPath['contact'] = 'none'): HandPath {
  return { side, label, contact, wrist: (u) => ({ q: qSlerp(a.q, b.q, smootherstep(clamp(u, 0, 1))), t: lerp3(a.t, b.t, smootherstep(clamp(u, 0, 1))) }) };
}

/** A wrist backed off from its grasp target along the palm normal (pre-grasp, recover). */
export function backedOff(wrist: Xform, hand: RigHand, distance: number): Xform {
  const F = xMul(wrist, hand.handInBone);
  const n = qRotate(F.q, [0, 0, 1]);
  return { q: wrist.q, t: sub(wrist.t, scale(n, distance)) };
}

/** Object pose carried by a wrist through a constrained attachment fixed at the grip. */
export const carried = (wrist: Xform, offset: Xform): Xform => xMul(wrist, offset);

/** The attachment offset: the object's pose in the wrist bone's frame at the moment of the grip. */
export const attachmentOffset = (wristAtGrip: Xform, objectAtGrip: Xform): Xform => xMul(xInverse(wristAtGrip), objectAtGrip);

/**
 * Pick: the wrist from where it is to a pre-grasp target backed off along the palm normal, then onto the grasp; the
 * phase contact goes from none to geometric contact (the closing itself is closeOnObject's).
 */
export function pickPaths(side: Side, hand: RigHand, start: Xform, grasp: Xform, backOff = 0.08): { approach: HandPath; contact: HandPath } {
  const pre = backedOff(grasp, hand, backOff);
  return { approach: blendPath(side, 'approach', start, pre), contact: blendPath(side, 'contact', pre, grasp, 'geometric-contact') };
}

/** Lift: the wrist (and through the attachment the object) straight up by `height`, then toward a carry pose. */
export function liftPath(side: Side, grip: Xform, height: number, carry: Xform): HandPath {
  const up: Xform = { q: grip.q, t: add(grip.t, [0, 0, height]) };
  return {
    side,
    label: 'lift',
    contact: 'constrained-attachment',
    wrist: (u) => (u < 0.5 ? blendPath(side, 'lift', grip, up).wrist(u / 0.5) : blendPath(side, 'lift', up, carry).wrist((u - 0.5) / 0.5)),
  };
}

/** Carry: the wrist fixed in a moving frame (the character's root): the hand rides along while the body walks. */
export function carryPath(side: Side, rootAt: (u: number) => Xform, wristInRoot: Xform): HandPath {
  return { side, label: 'carry', contact: 'constrained-attachment', wrist: (u) => xMul(rootAt(u), wristInRoot) };
}

/**
 * Place: from the carry pose to a hover above the target, then straight down until the attached object rests on it.
 * `restWrist` is the wrist that puts the object exactly at its resting pose (from the attachment offset).
 */
export function placePath(side: Side, from: Xform, restWrist: Xform, hover = 0.04): { transfer: HandPath; lower: HandPath } {
  const above: Xform = { q: restWrist.q, t: add(restWrist.t, [0, 0, hover]) };
  return { transfer: blendPath(side, 'transfer', from, above, 'constrained-attachment'), lower: blendPath(side, 'lower', above, restWrist, 'constrained-attachment') };
}

/**
 * Push or pull: the palm (push) or a grip (pull) moves `distance` along the axis `direction` from a contact; the object
 * follows the hand along that axis only (a kinematic constraint: friction and mass are not simulated). `direction` is the
 * push direction (from the hand into the object): a push moves along it, a pull the opposite way. Returns the hand path
 * and the object's pose over u.
 */
export function pushPullPaths(side: Side, kind: 'push' | 'pull', wristAtContact: Xform, objectAtContact: Xform, direction: V3, distance: number): { hand: HandPath; object: (u: number) => Xform } {
  const d = normalize([direction[0], direction[1], direction[2]]);
  const sgn = kind === 'push' ? 1 : -1;
  const s = (u: number) => sgn * distance * smootherstep(clamp(u, 0, 1));
  return {
    hand: { side, label: kind, contact: kind === 'push' ? 'geometric-contact' : 'constrained-attachment', wrist: (u) => ({ q: wristAtContact.q, t: add(wristAtContact.t, scale(d, s(u))) }) },
    object: (u) => ({ q: objectAtContact.q, t: add(objectAtContact.t, scale(d, s(u))) }),
  };
}

/** Support (and lean): the palm stays planted on a surface point while the body moves; a hand plant like a foot plant. */
export function supportPath(side: Side, plantedWrist: Xform): HandPath {
  return { side, label: 'support', contact: 'geometric-contact', wrist: () => plantedWrist };
}

export interface PassCheck {
  ok: boolean;
  /** frames where both hands hold (must be ≥ 1) and where neither does while the object is off its support (must be 0) */
  overlapFrames: number;
  unheldFrames: number;
  reason: string;
}

/**
 * Pass (hand to hand): the giving hand's attachment must overlap the receiving hand's by at least one frame and the
 * object must never be unheld in between. Validates the attachment schedule; the hand paths are the scenario's.
 */
export function checkPass(give: [number, number], take: [number, number]): PassCheck {
  const overlapFrames = Math.max(0, Math.min(give[1], take[1]) - Math.max(give[0], take[0]) + 1);
  const unheldFrames = take[0] > give[1] + 1 ? take[0] - give[1] - 1 : 0;
  const ok = overlapFrames >= 1 && unheldFrames === 0;
  return {
    ok,
    overlapFrames,
    unheldFrames,
    reason: ok ? `both hands hold for ${overlapFrames} frames` : unheldFrames ? `the object is unheld for ${unheldFrames} frames` : 'the attachments do not overlap',
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// mechanism foundations

/** A hinged door: hinge axis (vertical line through `hinge`), handle at `handle` (world, closed), opening angle. */
export interface DoorSpec {
  hinge: [number, number];
  handle: V3;
  /** opening angle, degrees; positive turns counter-clockwise seen from above */
  open: number;
}

/** Handle path of a door: an arc about the hinge axis at constant radius and height. */
export function doorHandlePath(d: DoorSpec): (u: number) => { position: V3; tangent: V3 } {
  const r = [d.handle[0] - d.hinge[0], d.handle[1] - d.hinge[1]];
  return (u) => {
    const a = d.open * DEG * smootherstep(clamp(u, 0, 1));
    const c = Math.cos(a),
      s = Math.sin(a);
    const p: V3 = [d.hinge[0] + c * r[0] - s * r[1], d.hinge[1] + s * r[0] + c * r[1], d.handle[2]];
    const t = normalize([-(p[1] - d.hinge[1]) * Math.sign(d.open || 1), (p[0] - d.hinge[0]) * Math.sign(d.open || 1), 0]);
    return { position: p, tangent: t };
  };
}

/** A drawer: handle at `handle` (world, closed), pulled along `axis` by `travel` metres. */
export interface DrawerSpec {
  handle: V3;
  axis: V3;
  travel: number;
}

export function drawerHandlePath(d: DrawerSpec): (u: number) => V3 {
  const a = normalize(d.axis);
  return (u) => add(d.handle, scale(a, d.travel * smootherstep(clamp(u, 0, 1))));
}

/** A push button: its face centre, outward normal and travel; the index fingertip goes in by `travel` and back out. */
export interface ButtonSpec {
  at: V3;
  normal: V3;
  travel: number;
}

/** Fingertip target of a press: approach to 5 mm off the face, press by the travel, hold, release (u in 0…1). */
export function buttonPressPath(b: ButtonSpec): (u: number) => { tip: V3; depth: number } {
  const n = normalize(b.normal);
  return (u) => {
    const x = clamp(u, 0, 1);
    // 0–0.3 approach (5 mm → 0), 0.3–0.5 press, 0.5–0.7 hold, 0.7–1 release back to 5 mm
    const depth =
      x < 0.3 ? -0.005 * (1 - smootherstep(x / 0.3)) : x < 0.5 ? b.travel * smootherstep((x - 0.3) / 0.2) : x < 0.7 ? b.travel : b.travel - (b.travel + 0.005) * smootherstep((x - 0.7) / 0.3);
    return { tip: sub(b.at, scale(n, depth)), depth };
  };
}

/** Lean: the palm planted on a surface point (outward normal `normal`) with a share of body weight (estimate). */
export interface LeanSpec {
  palm: V3;
  normal: V3;
  /** share of body weight the hand takes, 0…1 (an estimate; nothing is simulated) */
  weightShare: number;
}

/** Check a lean: the palm must face into the surface and the share must be in a range a straight arm can bear (≤ 0.3). */
export function checkLean(l: LeanSpec, palmNormalWorld: V3): { ok: boolean; reason: string } {
  const facing = -dot(normalize(palmNormalWorld), normalize(l.normal));
  if (facing < 0.7) return { ok: false, reason: `palm turned ${(Math.acos(clamp(facing, -1, 1)) / DEG).toFixed(0)}° from the surface` };
  if (l.weightShare < 0 || l.weightShare > 0.3) return { ok: false, reason: `weight share ${l.weightShare} outside 0–0.3 (estimate)` };
  return { ok: true, reason: `palm on the surface, ${(l.weightShare * 100).toFixed(0)} % of the weight (estimate)` };
}

/** Index fingertip of a hand in the world (the distal index bone's tail): the point a press drives. */
export function indexTip(skel: Skeleton, world: readonly Xform[], hand: RigHand): V3 {
  const b = hand.digits.index[2];
  return add(world[b].t, qRotate(world[b].q, [0, skel.lengths[b], 0]));
}

/** The primitives, what they claim and how far Part IV takes them. */
export const PRIMITIVES = {
  pick: { contact: 'geometric-contact', status: 'implemented', note: 'grasp choice by reachability, approach, pre-grasp, contact, adaptive closing on the rig' },
  place: { contact: 'constrained-attachment', status: 'implemented', note: 'transfer, hover, lower until the attached object rests; support check before release' },
  carry: {
    contact: 'constrained-attachment',
    status: 'implemented',
    note: 'hand position fixed in the chest frame, orientation upright turning with the walking heading; object follows the attachment',
  },
  pass: { contact: 'constrained-attachment', status: 'foundation', note: 'attachment schedule check (overlap, never unheld); no two-hand scenario' },
  push: { contact: 'geometric-contact', status: 'foundation', note: 'palm path and object path along an axis (kinematic)' },
  pull: { contact: 'constrained-attachment', status: 'foundation', note: 'grip path and object path along an axis (kinematic)' },
  support: { contact: 'geometric-contact', status: 'foundation', note: 'palm planted while the body moves' },
  door: { contact: 'constrained-attachment', status: 'foundation', note: 'handle arc about the hinge axis' },
  drawer: { contact: 'constrained-attachment', status: 'foundation', note: 'handle line along the slide axis' },
  button: { contact: 'geometric-contact', status: 'foundation', note: 'fingertip approach, press by the travel, hold, release' },
  lean: { contact: 'geometric-contact', status: 'foundation', note: 'palm facing check and weight share range (estimate)' },
} as const satisfies Record<string, { contact: ContactKind; status: 'implemented' | 'foundation'; note: string }>;
