/**
 * Inverse kinematics of the motion engine (Stage III Part IV §8, global stage 4): an analytic two-bone solver for legs
 * and arms with a pole direction, reach clamping, hinge limits and an optional end orientation; a spine reach solver
 * that bends and turns the trunk within its limits when the arm alone cannot reach; and FK/IK blending.
 *
 * Every solver reports what it could not do (reach shortfall, joints outside their limits, an orientation it had to
 * clamp) instead of pretending: a caller that needs the target reached must check `reached`.
 */
import { DEG, add, clamp, cross, dist, dot, length, lerp3, normalize, qAxisAngle, qConj, qFromTo, qMul, qNormalize, qRotate, qSlerp, scale, sub, type Q, type V3, type Xform } from './math.js';
import { LIMIT_TOLERANCE_DEG, addJoint, jointAxes, limitsFor, measureJoint, setJoint, unwrapInto, type JointAxes } from './anatomy.js';
import { jointBone, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';

export type Limb = 'leg' | 'arm';

export interface LimbJoints {
  upper: CanonicalJoint;
  middle: CanonicalJoint;
  end: CanonicalJoint;
}

export const limbJoints = (limb: Limb, s: Side): LimbJoints =>
  limb === 'leg' ? { upper: `thigh.${s}`, middle: `shin.${s}`, end: `foot.${s}` } : { upper: `upperarm.${s}`, middle: `forearm.${s}`, end: `hand.${s}` };

export interface TwoBoneTarget {
  /** world position the end joint's head (ankle, wrist) should reach */
  position: V3;
  /** world direction the middle joint (knee, elbow) should point toward, off the line from the upper joint to the target */
  pole: V3;
  /** world rotation of the end bone (foot, hand), if it is constrained */
  orientation?: Q;
  /** the end may stop short of full extension: fraction of the full reach used at most (default 0.999) */
  maxExtension?: number;
  /**
   * soft reach (metres): within this distance of the full reach the distance used for the hinge is eased toward the
   * full reach (d' = r − s + s·(1 − e^{−(d − r + s)/s})), so the hinge straightens smoothly instead of snapping onto
   * its stop as the target passes out of reach; the end stops short of the target by the difference (reported)
   */
  soft?: number;
}

export interface TwoBoneResult {
  reached: boolean;
  /** distance left between the end joint and the target, metres */
  shortfall: number;
  /** hinge flexion set, degrees */
  hingeFlex: number;
  /** the end orientation was clamped to the end joint's limits (degrees of difference left) */
  orientationError: number;
  /** joints outside their limits after solving (measured, before any clamp of a ball joint) */
  limitIssues: string[];
}

/** Rotate a bone (and everything under it) by a world rotation R about its own head. */
export function rotateBoneWorld(skel: Skeleton, pose: MotionPose, world: readonly Xform[], b: number, R: Q): void {
  const p = skel.parents[b];
  const frame = p < 0 ? qMul(pose.root.q, skel.restWorld[b].q) : qMul(world[p].q, skel.restLocal[b].q);
  const q = qNormalize(qMul(qConj(frame), qMul(R, world[b].q)));
  pose.local[b] = q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

/** Set a bone's world rotation exactly (its children follow). */
export function setBoneWorldRotation(skel: Skeleton, pose: MotionPose, world: readonly Xform[], b: number, target: Q): void {
  const p = skel.parents[b];
  const frame = p < 0 ? qMul(pose.root.q, skel.restWorld[b].q) : qMul(world[p].q, skel.restLocal[b].q);
  const q = qNormalize(qMul(qConj(frame), target));
  pose.local[b] = q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

const head = (world: readonly Xform[], b: number): V3 => world[b].t;

/** Signed angle (radians) from a to b about the unit axis n, both projected onto the plane normal to n. */
function signedAngleAbout(a: V3, b: V3, n: V3): number {
  const pa = sub(a, scale(n, dot(a, n))),
    pb = sub(b, scale(n, dot(b, n)));
  if (length(pa) < 1e-9 || length(pb) < 1e-9) return 0;
  return Math.atan2(dot(cross(pa, pb), n), dot(pa, pb));
}

/**
 * Direction a hinge (knee, elbow) faces: perpendicular to its flexion axis, carried by the bone the hinge's lower
 * segment hangs from (`upper`: the middle bone's parent, so a twist helper in between is included), and to the limb
 * line `A → C`, signed to point where the middle joint goes when the hinge flexes (the kneecap's side). Undefined when
 * the axis lies along the limb line.
 */
function hingeFacing(skel: Skeleton, world: readonly Xform[], upper: number, hinge: JointAxes, A: V3, C: V3): V3 | null {
  if (!hinge.flexDir) return null;
  const delta = qMul(world[upper].q, qConj(skel.restWorld[upper].q));
  const n = qRotate(delta, hinge.flex);
  const line = normalize(sub(C, A));
  const f = cross(line, n);
  if (length(f) < 1e-6) return null;
  // flexing moves the lower segment along flexDir, so the hinge itself points the other way
  const away = qRotate(delta, scale(hinge.flexDir, -1));
  return dot(f, away) >= 0 ? normalize(f) : scale(normalize(f), -1);
}

/**
 * Analytic two-bone IK for a leg or an arm: sets the hinge (knee, elbow) by the law of cosines (refined against the
 * measured distance, since the hinge axis is the rig's, not an ideal one), swings the upper joint so the end joint
 * lies on the target, turns the limb about the upper-joint–target line so the middle joint points toward the pole,
 * and sets the end bone's orientation if one is given (clamped to the end joint's limits, the difference reported).
 * The pose is changed in place; the upper joint's twist follows the pole.
 */
export function solveTwoBone(skel: Skeleton, pose: MotionPose, limb: Limb, side: Side, target: TwoBoneTarget, axesMap = jointAxes(skel)): TwoBoneResult {
  const J = limbJoints(limb, side);
  const ua = axesMap.get(J.upper)!,
    ma = axesMap.get(J.middle)!,
    ea = axesMap.get(J.end)!;
  const bu = jointBone(skel, J.upper),
    bm = jointBone(skel, J.middle),
    be = jointBone(skel, J.end);
  let world = worldTransforms(skel, pose);
  const A = head(world, bu);
  const la = dist(A, head(world, bm)),
    lb = dist(head(world, bm), head(world, be));
  const want = dist(A, target.position);
  const maxExt = (target.maxExtension ?? 0.999) * (la + lb);
  const minExt = Math.abs(la - lb) + 1e-3;
  const s = target.soft ?? 0;
  const eased = s > 0 && want > maxExt - s ? maxExt - s + s * (1 - Math.exp(-(want - (maxExt - s)) / s)) : want;
  const d = clamp(eased, minExt, maxExt);
  // hinge: the interior angle at the middle joint for distance d, refined by a secant on the measured distance
  const lim = limitsFor(ma).flex;
  const flexFor = (dd: number): number => 180 - Math.acos(clamp((la * la + lb * lb - dd * dd) / (2 * la * lb), -1, 1)) / DEG;
  let flex = clamp(flexFor(d), lim[0], lim[1]);
  const twistM = measureJoint(skel, world, ma).twist;
  const distAt = (f: number): number => {
    setJoint(skel, pose, ma, { flex: f, abd: 0, twist: twistM });
    const w = worldTransforms(skel, pose);
    return dist(head(w, bu), head(w, be));
  };
  let f0 = flex,
    d0 = distAt(f0);
  for (let it = 0; it < 4 && Math.abs(d0 - d) > 1e-5; it++) {
    const f1 = clamp(f0 + (d0 > d ? 2 : -2), lim[0], lim[1]);
    const d1 = distAt(f1);
    if (Math.abs(d1 - d0) < 1e-9) break;
    const next = clamp(f0 + ((d - d0) * (f1 - f0)) / (d1 - d0), lim[0], lim[1]);
    f0 = next;
    d0 = distAt(f0);
  }
  flex = f0;
  world = worldTransforms(skel, pose);
  // swing the upper joint so the end joint points at the target
  const C = head(world, be);
  rotateBoneWorld(skel, pose, world, bu, qFromTo(sub(C, A), sub(target.position, A)));
  world = worldTransforms(skel, pose);
  // pole: turn the limb about the line A → target so the hinge faces the pole. The hinge's facing is taken from its
  // anatomical axis carried by the upper bone, not from where the middle joint sits off the A–target line: a rest
  // pose with knock knees or an elbow carrying angle would otherwise turn the whole limb (and the end joint's twist)
  // by that offset.
  const axis = normalize(sub(target.position, A));
  const facing = hingeFacing(skel, world, skel.parents[bm], ma, A, head(world, be));
  const turn = signedAngleAbout(facing ?? sub(head(world, bm), A), target.pole, axis);
  if (Math.abs(turn) > 1e-9) {
    rotateBoneWorld(skel, pose, world, bu, qAxisAngle(axis, turn));
    world = worldTransforms(skel, pose);
  }
  // end orientation, clamped to the end joint's limits
  let orientationError = 0;
  if (target.orientation) {
    setBoneWorldRotation(skel, pose, world, be, target.orientation);
    world = worldTransforms(skel, pose);
    let m = measureJoint(skel, world, ea);
    // an arm turns the hand about its own axis in the forearm (pronation, supination), not at the wrist: the hand's
    // twist goes to the forearm within its limits, then the hand is set again
    const et = limitsFor(ea).twist;
    if (limb === 'arm' && (m.twist < et[0] || m.twist > et[1])) {
      const ft = limitsFor(ma).twist;
      const cur = measureJoint(skel, world, ma).twist;
      const add = clamp(cur + m.twist, ft[0], ft[1]) - cur;
      addJoint(skel, pose, ma, { twist: add }, world);
      world = worldTransforms(skel, pose);
      setBoneWorldRotation(skel, pose, world, be, target.orientation);
      world = worldTransforms(skel, pose);
      m = measureJoint(skel, world, ea);
    }
    const el = limitsFor(ea);
    const c = { flex: clamp(m.flex, el.flex[0], el.flex[1]), abd: clamp(m.abd, el.abd[0], el.abd[1]), twist: clamp(m.twist, el.twist[0], el.twist[1]) };
    if (c.flex !== m.flex || c.abd !== m.abd || c.twist !== m.twist) {
      setJoint(skel, pose, ea, c);
      world = worldTransforms(skel, pose);
      const got = world[be].q;
      const dq = qMul(got, qConj(target.orientation));
      orientationError = (2 * Math.acos(Math.min(1, Math.abs(dq[0])))) / DEG;
    }
  }
  const shortfall = dist(head(world, be), target.position);
  const limitIssues: string[] = [];
  for (const ax of [ua, ma]) {
    const l = limitsFor(ax);
    const f = unwrapInto(measureJoint(skel, world, ax).flex, l.flex);
    if (f < l.flex[0] - LIMIT_TOLERANCE_DEG || f > l.flex[1] + LIMIT_TOLERANCE_DEG) limitIssues.push(`${ax.joint} flexion ${f.toFixed(1)}° outside ${l.flex[0]}–${l.flex[1]}°`);
  }
  return { reached: shortfall < 0.005, shortfall, hingeFlex: flex, orientationError, limitIssues };
}

export interface SpineReachResult {
  /** spine angles applied, degrees */
  flex: number;
  twist: number;
  abd: number;
  /** distance from the shoulder to the target after bending, against the arm's usable reach */
  shoulderToTarget: number;
  armReach: number;
}

/**
 * Multi-joint reach: bend (flexion), turn (twist) and lean (lateral bend) the spine within its limits, in a few
 * damped Gauss–Newton steps on the three spine angles, until the shoulder of `side` is within `fraction` of the arm's
 * reach from the target, then leave the arm to {@link solveTwoBone}. The spine angles are added to the pose's current
 * spine (an idle sway stays). Returns what it set and how far the shoulder still is.
 */
export function reachWithSpine(skel: Skeleton, pose: MotionPose, side: Side, target: V3, fraction = 0.9, axesMap = jointAxes(skel)): SpineReachResult {
  const spine = axesMap.get('spine')!;
  const J = limbJoints('arm', side);
  const bu = jointBone(skel, J.upper),
    bm = jointBone(skel, J.middle),
    be = jointBone(skel, J.end);
  const w0 = worldTransforms(skel, pose);
  const armReach = dist(head(w0, bu), head(w0, bm)) + dist(head(w0, bm), head(w0, be));
  const base = measureJoint(skel, w0, spine);
  const lim = limitsFor(spine);
  const goal = fraction * armReach;
  // signed residual: shoulder-to-target distance beyond the comfortable arm reach (negative = already within reach)
  const residual = (q: [number, number, number]): number => {
    setJoint(skel, pose, spine, { flex: base.flex + q[0], twist: base.twist + q[1], abd: base.abd + q[2] });
    return dist(head(worldTransforms(skel, pose), bu), target) - goal;
  };
  let p: [number, number, number] = [0, 0, 0];
  const clampP = (q: [number, number, number]): [number, number, number] => [
    clamp(q[0], lim.flex[0] - base.flex, lim.flex[1] - base.flex) * 0.999,
    clamp(q[1], lim.twist[0] - base.twist, lim.twist[1] - base.twist) * 0.999,
    clamp(q[2], lim.abd[0] - base.abd, lim.abd[1] - base.abd) * 0.999,
  ];
  // prefer bending over turning over leaning
  const wgt = [1, 0.6, 0.3];
  let r = residual(p);
  // damped Gauss-Newton on the signed residual: the smallest weighted spine motion that brings the shoulder just within reach
  for (let it = 0; it < 24 && r > 1e-4; it++) {
    const g: number[] = [];
    for (let k = 0; k < 3; k++) {
      const q = [...p] as [number, number, number];
      q[k] += 0.25;
      g.push((residual(q) - r) / 0.25);
    }
    const gWg = wgt[0] * g[0] * g[0] + wgt[1] * g[1] * g[1] + wgt[2] * g[2] * g[2];
    if (gWg < 1e-12) break;
    const d = [0, 1, 2].map((k) => (-r * wgt[k] * g[k]) / gWg);
    let accepted = false;
    for (let t = 1, h = 0; h < 8; h++, t /= 2) {
      const next = clampP([p[0] + t * d[0], p[1] + t * d[1], p[2] + t * d[2]]);
      const rn = residual(next);
      if (Math.abs(rn) < Math.abs(r)) {
        p = next;
        r = rn;
        accepted = true;
        break;
      }
    }
    if (!accepted) break;
  }
  setJoint(skel, pose, spine, { flex: base.flex + p[0], twist: base.twist + p[1], abd: base.abd + p[2] });
  return { flex: p[0], twist: p[1], abd: p[2], shoulderToTarget: dist(head(worldTransforms(skel, pose), bu), target), armReach };
}

export interface BodyReachOptions {
  /** fraction of the arm's reach the shoulder is brought within (default 0.9) */
  fraction?: number;
  /** world transforms the feet keep (ankle head position and foot rotation); default: where they are now */
  anchors?: Partial<Record<Side, Xform>>;
  /** largest forward hip hinge, degrees (default 60) */
  maxHinge?: number;
  /** weights of hip hinge, spine flexion, spine twist and spine lateral bend in the solve (default 1, 0.7, 0.5, 0.25) */
  weights?: readonly [number, number, number, number];
}

export interface BodyReachResult {
  /** forward hip hinge (whole upper body about the hip axis), degrees */
  hinge: number;
  spine: { flex: number; twist: number; abd: number };
  shoulderToTarget: number;
  armReach: number;
  /** distance between each foot and its anchor after the legs were re-solved, metres */
  footError: Record<Side, number>;
}

/** Rotate the whole character about a world point (the root transform), e.g. a hip hinge about the hip axis. */
export function rotateRootAbout(pose: MotionPose, pivot: V3, R: Q): void {
  pose.root = { q: qNormalize(qMul(R, pose.root.q)), t: add(qRotate(R, sub(pose.root.t, pivot)), pivot) };
}

/** Hip-joint centre (midpoint of the two thigh heads) and the pelvis's lateral axis (right hip → left hip). */
export function hipAxis(skel: Skeleton, world: readonly Xform[]): { centre: V3; lateral: V3 } {
  const l = head(world, jointBone(skel, 'thigh.L')),
    r = head(world, jointBone(skel, 'thigh.R'));
  return { centre: lerp3(l, r, 0.5), lateral: normalize(sub(l, r)) };
}

/**
 * Knee pole for a foot transform: the direction the knee points in the rest pose, carried with the foot (so the knee
 * tracks over the foot the way it does at rest) and laid flat. A body whose rest knees and toes do not point the same
 * way (turned-out feet) keeps that relation instead of having it forced into the ankle's twist.
 */
export function kneePole(skel: Skeleton, side: Side, foot: Xform, axesMap = jointAxes(skel)): V3 {
  const shin = axesMap.get(`shin.${side}`)!;
  const fb = jointBone(skel, `foot.${side}`);
  const rest = shin.flexDir ? scale(shin.flexDir, -1) : ([0, -1, 0] as V3);
  const local = qRotate(qConj(skel.restWorld[fb].q), [rest[0], rest[1], 0]);
  const p = qRotate(foot.q, local);
  const h = Math.hypot(p[0], p[1]);
  return h > 1e-6 ? [p[0] / h, p[1] / h, 0] : [0, -1, 0];
}

/** Put both feet back on their anchors (two-bone IK with the foot rotation), knees over the feet ({@link kneePole}). */
export function plantFeet(skel: Skeleton, pose: MotionPose, anchors: Record<Side, Xform>, axesMap = jointAxes(skel)): Record<Side, number> {
  const out = { L: 0, R: 0 } as Record<Side, number>;
  for (const s of ['L', 'R'] as const) {
    const a = anchors[s];
    out[s] = solveTwoBone(skel, pose, 'leg', s, { position: a.t, orientation: a.q, pole: kneePole(skel, s, a, axesMap) }, axesMap).shortfall;
  }
  return out;
}

/**
 * Whole-body reach: hinge forward at the hips (the upper body turns about the hip axis while the legs are re-solved so
 * the feet stay on their anchors), and bend, turn and lean the spine, in damped Gauss–Newton steps on the signed
 * shoulder-to-target excess, weighted so the hips take most of a low reach and the spine turns toward a reach to the
 * side. Stops when the shoulder of `side` is within `fraction` of the arm's reach, or at the joint limits (then the
 * arm IK reports the shortfall). Balance is not handled here: shift the pelvis afterwards (balance.ts) and call again.
 */
export function reachWithBody(skel: Skeleton, pose: MotionPose, side: Side, target: V3, opts: BodyReachOptions = {}, axesMap = jointAxes(skel)): BodyReachResult {
  const spine = axesMap.get('spine')!;
  const J = limbJoints('arm', side);
  const bu = jointBone(skel, J.upper),
    bm = jointBone(skel, J.middle),
    be = jointBone(skel, J.end);
  const start = { root: { q: [...pose.root.q] as Q, t: [...pose.root.t] as V3 }, local: pose.local.map((q) => [...q] as Q) };
  const w0 = worldTransforms(skel, pose);
  const armReach = dist(head(w0, bu), head(w0, bm)) + dist(head(w0, bm), head(w0, be));
  const goal = (opts.fraction ?? 0.9) * armReach;
  const anchors = {
    L: opts.anchors?.L ?? { q: w0[jointBone(skel, 'foot.L')].q, t: head(w0, jointBone(skel, 'foot.L')) },
    R: opts.anchors?.R ?? { q: w0[jointBone(skel, 'foot.R')].q, t: head(w0, jointBone(skel, 'foot.R')) },
  };
  const { centre, lateral } = hipAxis(skel, w0);
  const base = measureJoint(skel, w0, spine);
  const lim = limitsFor(spine);
  const maxHinge = opts.maxHinge ?? 60;
  const wgt = opts.weights ?? [1, 0.7, 0.5, 0.25];
  // p = [hinge, spine flex, spine twist, spine lateral bend] added to the start pose
  const lo = [0, lim.flex[0] - base.flex, lim.twist[0] - base.twist, lim.abd[0] - base.abd];
  const hi = [maxHinge, lim.flex[1] - base.flex, lim.twist[1] - base.twist, lim.abd[1] - base.abd];
  const clampP = (q: number[]): number[] => q.map((x, k) => clamp(x, lo[k], hi[k]) * 0.999);
  let footError: Record<Side, number> = { L: 0, R: 0 };
  const apply = (q: number[], feet: boolean): void => {
    pose.root = { q: [...start.root.q] as Q, t: [...start.root.t] as V3 };
    for (let b = 0; b < pose.local.length; b++) pose.local[b] = [...start.local[b]] as Q;
    // positive hinge tilts the trunk forward: about the lateral axis, the head moves toward the front
    if (q[0] !== 0) rotateRootAbout(pose, centre, qAxisAngle(lateral, q[0] * DEG));
    setJoint(skel, pose, spine, { flex: base.flex + q[1], twist: base.twist + q[2], abd: base.abd + q[3] });
    if (feet) footError = plantFeet(skel, pose, anchors, axesMap);
  };
  // the shoulder does not depend on the legs, so the search skips the leg IK
  const residual = (q: number[]): number => {
    apply(q, false);
    return dist(head(worldTransforms(skel, pose), bu), target) - goal;
  };
  let p = [0, 0, 0, 0];
  let r = residual(p);
  for (let it = 0; it < 24 && r > 1e-4; it++) {
    const g = [0, 1, 2, 3].map((k) => {
      const q = [...p];
      q[k] += 0.25;
      return (residual(q) - r) / 0.25;
    });
    const gWg = g.reduce((s, gk, k) => s + wgt[k] * gk * gk, 0);
    if (gWg < 1e-12) break;
    const d = g.map((gk, k) => (-r * wgt[k] * gk) / gWg);
    let accepted = false;
    for (let t = 1, h = 0; h < 8; h++, t /= 2) {
      const next = clampP(p.map((x, k) => x + t * d[k]));
      const rn = residual(next);
      if (Math.abs(rn) < Math.abs(r)) {
        p = next;
        r = rn;
        accepted = true;
        break;
      }
    }
    if (!accepted) break;
  }
  apply(p, true);
  return { hinge: p[0], spine: { flex: p[1], twist: p[2], abd: p[3] }, shoulderToTarget: dist(head(worldTransforms(skel, pose), bu), target), armReach, footError };
}

/** FK/IK blend: per bone, slerp the bases of the bones listed from `fk` toward `ik` by weight w (0 = FK, 1 = IK). */
export function blendBases(fk: MotionPose, ik: MotionPose, bones: readonly number[], w: number, out: MotionPose = { root: fk.root, local: fk.local.map((q) => [...q] as Q) }): MotionPose {
  for (const b of bones) out.local[b] = qSlerp(fk.local[b], ik.local[b], clamp(w, 0, 1));
  return out;
}

/** Bones of a limb (upper joint, middle joint and end joint, with their twist segments). */
export function limbBones(skel: Skeleton, limb: Limb, side: Side): number[] {
  const J = limbJoints(limb, side);
  return [J.upper, J.middle, J.end].flatMap((j) => [...(skel.joints.get(j) ?? [])]);
}

/** A pole direction for a limb in the character's frame: knees forward, elbows backward and out. */
export function defaultPole(limb: Limb, side: Side, heading: Q): V3 {
  const k = side === 'L' ? 1 : -1;
  const local: V3 = limb === 'leg' ? [0, -1, 0] : normalize([0.5 * k, 1, -0.3]);
  // heading rotates the character frame about +Z
  const [w, , , z] = heading;
  const c = w * w - z * z,
    s = 2 * w * z;
  return [c * local[0] - s * local[1], s * local[0] + c * local[1], local[2]];
}
