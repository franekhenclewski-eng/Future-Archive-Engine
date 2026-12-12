/**
 * Standing stance of the motion engine: the neutral pose every motion starts from and returns to (arms hanging, feet
 * under the hips, knees soft, hands relaxed), the body's ground frame, and the foot placement transforms locomotion
 * and foot locking work with.
 *
 * Ground frame: the body stands on z = `ground`; a foot "placement" is the point under its ankle on the ground and a
 * heading (the character's heading; the rig's own toe-out is kept as an offset). Foot transforms are derived from the
 * rest skeleton, so they scale with the body.
 */
import { DEG, add, lerp3, normalize, qHeading, qMul, qRotate, sub, xInverse, xMul, type Q, type V3, type Xform } from './math.js';
import { hasJoint, jointBone, restPose, worldTransforms, type CanonicalJoint, type MotionPose, type Side, type Skeleton } from './skeleton.js';
import { jointAxes, setJoint, type JointAxes } from './anatomy.js';
import { plantFeet, rotateRootAbout } from './ik.js';

export interface StanceParams {
  /** height of the floor the rest skeleton stands on (the rest mesh's lowest point) */
  ground: number;
  /** half the distance between the hip joints, metres */
  hipHalfWidth: number;
  /** hip joint height above the floor at rest, metres (the body's leg length for gait scaling) */
  legLength: number;
  /** foot placement half width of the neutral stance (feet under the hips) */
  stanceHalfWidth: number;
  /** ankle → toe-base distance, metres */
  footLength: number;
}

export function stanceParams(skel: Skeleton, ground: number): StanceParams {
  const w = worldTransforms(skel, restPose(skel));
  const l = w[jointBone(skel, 'thigh.L')].t,
    r = w[jointBone(skel, 'thigh.R')].t;
  const hipHalfWidth = Math.abs(l[0] - r[0]) / 2;
  const ankle = w[jointBone(skel, 'foot.L')].t;
  const toe = hasJoint(skel, 'toes.L') ? w[jointBone(skel, 'toes.L')].t : ankle;
  return { ground, hipHalfWidth, legLength: (l[2] + r[2]) / 2 - ground, stanceHalfWidth: hipHalfWidth * 1.05, footLength: Math.hypot(toe[0] - ankle[0], toe[1] - ankle[1]) };
}

/** A foot on the ground: the point under the ankle and the character's heading (radians, 0 = facing −Y). */
export interface FootPlacement {
  x: number;
  y: number;
  heading: number;
}

/**
 * The transform from a foot placement's ground frame (the point under the ankle, heading 0) to the foot bone, per
 * side, from the rest skeleton: the foot keeps its rest ankle height above the floor, its rest toe-out and pitch.
 */
export function footOffsets(skel: Skeleton, ground: number): Record<Side, Xform> {
  const out = {} as Record<Side, Xform>;
  for (const s of ['L', 'R'] as const) {
    const F = skel.restWorld[jointBone(skel, `foot.${s}`)];
    out[s] = xMul(xInverse({ q: [1, 0, 0, 0], t: [F.t[0], F.t[1], ground] }), F);
  }
  return out;
}

/** World transform of a foot bone for a placement on the floor (z = floor). */
export function footTransform(offset: Xform, p: FootPlacement, floor: number): Xform {
  return xMul({ q: qHeading(p.heading), t: [p.x, p.y, floor] }, offset);
}

/** Rotate a transform about a world point and axis (a foot rolling about its heel or ball). */
export function rotateAbout(x: Xform, pivot: V3, axis: V3, angle: number): Xform {
  const R: Q = [Math.cos(angle / 2), ...(normalize(axis).map((v) => v * Math.sin(angle / 2)) as V3)] as Q;
  return { q: qMul(R, x.q), t: add(qRotate(R, sub(x.t, pivot)), pivot) };
}

/** Character's left for a heading (the axis a foot pitches about). */
export const leftOf = (h: number): V3 => [Math.cos(h), Math.sin(h), 0];

export interface NeutralOptions {
  /** arm abduction from hanging, degrees */
  armAbduction?: number;
  elbowFlex?: number;
  kneeFlex?: number;
  /** relaxed finger curl per joint, degrees */
  fingerCurl?: number;
}

/** Relaxed-hand finger curl (degrees per joint) and thumb, the hand's neutral shape. */
export function relaxHand(skel: Skeleton, pose: MotionPose, s: Side, curl: number, axes: Map<CanonicalJoint, JointAxes> = jointAxes(skel)): void {
  for (const f of ['index', 'middle', 'ring', 'pinky'] as const) {
    const a = axes.get(`${f}.${s}`);
    if (!a) continue;
    // a finger chain's joints are its bones; flex each bone about the hinge axis
    setFingerCurl(skel, pose, a, [curl, curl * 1.1, curl * 0.7]);
  }
  const t = axes.get(`thumb.${s}`);
  if (t) setFingerCurl(skel, pose, t, [curl * 0.3, curl * 0.5, curl * 0.4]);
}

/** Flex a finger chain's three bones by per-joint angles (degrees) about its hinge axis, relative to rest. */
export function setFingerCurl(skel: Skeleton, pose: MotionPose, a: JointAxes, angles: readonly number[]): void {
  a.bones.forEach((b, i) => {
    const ang = (angles[i] ?? 0) * DEG;
    // the hinge axis is in the armature rest frame; the bone's local basis is relative to its rest orientation
    const ax = qRotate([skel.restWorld[b].q[0], -skel.restWorld[b].q[1], -skel.restWorld[b].q[2], -skel.restWorld[b].q[3]], a.flex);
    pose.local[b] = [Math.cos(ang / 2), ax[0] * Math.sin(ang / 2), ax[1] * Math.sin(ang / 2), ax[2] * Math.sin(ang / 2)];
  });
}

/**
 * The neutral standing pose for a heading at a floor position: pelvis at its rest height (lowered by the knee bend),
 * feet under the hips at `stanceHalfWidth`, arms hanging slightly out, elbows and knees soft, hands relaxed.
 * Returns the pose and the foot placements it stands on.
 */
export function neutralStance(
  skel: Skeleton,
  sp: StanceParams,
  at: { x: number; y: number; heading: number },
  floor = 0,
  o: NeutralOptions = {},
): { pose: MotionPose; feet: Record<Side, FootPlacement> } {
  const axes = jointAxes(skel);
  const pose = restPose(skel);
  // put the character on the floor at the requested place and heading: the rest skeleton's ground point under the hip
  // centre goes to (x, y, floor)
  const w0 = worldTransforms(skel, pose);
  const hipC = lerp3(w0[jointBone(skel, 'thigh.L')].t, w0[jointBone(skel, 'thigh.R')].t, 0.5);
  const kneeDrop = sp.legLength * (1 - Math.cos((o.kneeFlex ?? 6) * DEG)) * 0.5;
  pose.root = { q: pose.root.q, t: sub(pose.root.t, [hipC[0], hipC[1], sp.ground - floor + kneeDrop]) };
  rotateRootAbout(pose, [0, 0, floor], qHeading(at.heading));
  pose.root = { q: pose.root.q, t: add(pose.root.t, [at.x, at.y, 0]) };
  // arms
  for (const s of ['L', 'R'] as const) {
    setJoint(skel, pose, axes.get(`upperarm.${s}`)!, { flex: 4, abd: o.armAbduction ?? 9, twist: 0 });
    setJoint(skel, pose, axes.get(`forearm.${s}`)!, { flex: o.elbowFlex ?? 12, abd: 0, twist: 0 });
    relaxHand(skel, pose, s, o.fingerCurl ?? 14, axes);
  }
  // feet under the hips
  const off = footOffsets(skel, sp.ground);
  const left = leftOf(at.heading);
  const feet = {
    L: { x: at.x + left[0] * sp.stanceHalfWidth, y: at.y + left[1] * sp.stanceHalfWidth, heading: at.heading },
    R: { x: at.x - left[0] * sp.stanceHalfWidth, y: at.y - left[1] * sp.stanceHalfWidth, heading: at.heading },
  } as Record<Side, FootPlacement>;
  const anchors = { L: footTransform(off.L, feet.L, floor), R: footTransform(off.R, feet.R, floor) };
  plantFeet(skel, pose, anchors, axes);
  return { pose, feet };
}
