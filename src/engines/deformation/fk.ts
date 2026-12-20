/**
 * Forward kinematics in Blender's convention (Stage III Part III, global stage 4), for bones that inherit rotation and
 * scale (the generated rig: no constraints, no connected bones):
 *
 *   pose_b = pose_parent · (rest_parent⁻¹ · rest_b) · basis_b        (root: pose_b = rest_b · basis_b)
 *
 * where rest is `bone.matrix_local` and basis is `pose_bone.matrix_basis` (the bone's local location / rotation / scale).
 * `localBases` inverts this for a posed rig, `poseFromBases` applies it, so procedural poses can be built in the bone's
 * own frame (pose-space corrective training) and checked against Blender's exported pose matrices.
 */
import { invert4, mat4FromQuat, mul4, quatFromMat4, type Mat4, type Quat } from './math.js';
import type { SkinRig } from './skinning.js';

function checkOrder(rig: SkinRig): void {
  for (let b = 0; b < rig.bones.length; b++) if (rig.parents[b] >= b) throw new Error(`fk: bone ${rig.bones[b]} comes before its parent`);
}

const block = (a: ArrayLike<number>, b: number): number[] => Array.prototype.slice.call(a, b * 16, b * 16 + 16);

/** The local basis matrix of every bone (16 per bone) for armature-space pose matrices. */
export function localBases(rig: SkinRig, pose: ArrayLike<number>): Float64Array {
  checkOrder(rig);
  const n = rig.bones.length;
  const out = new Float64Array(n * 16);
  for (let b = 0; b < n; b++) {
    const p = rig.parents[b];
    const rest = block(rig.rest, b);
    const frame: Mat4 = p < 0 ? Float64Array.from(rest) : mul4(mul4(block(pose, p), invert4(block(rig.rest, p))), rest);
    out.set(mul4(invert4(frame), block(pose, b)), b * 16);
  }
  return out;
}

/** Armature-space pose matrices (16 per bone) from local basis matrices. */
export function poseFromBases(rig: SkinRig, bases: ArrayLike<number>): Float64Array {
  checkOrder(rig);
  const n = rig.bones.length;
  const out = new Float64Array(n * 16);
  for (let b = 0; b < n; b++) {
    const p = rig.parents[b];
    const rest = block(rig.rest, b);
    const frame: Mat4 = p < 0 ? Float64Array.from(rest) : mul4(mul4(block(out, p), invert4(block(rig.rest, p))), rest);
    out.set(mul4(frame, block(bases, b)), b * 16);
  }
  return out;
}

/** Identity bases for every bone (the rest pose). */
export function restBases(rig: SkinRig): Float64Array {
  const out = new Float64Array(rig.bones.length * 16);
  for (let b = 0; b < rig.bones.length; b++) out.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], b * 16);
  return out;
}

/** Rotation of a bone's basis as a unit quaternion (w, x, y, z), w ≥ 0. */
export function basisRotation(bases: ArrayLike<number>, bone: number): Quat {
  const q = quatFromMat4(block(bases, bone));
  return q[0] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

/** Rotation vector (axis × angle, radians) of a unit quaternion with w ≥ 0. */
export function quatLog(q: Quat): [number, number, number] {
  const s = Math.hypot(q[1], q[2], q[3]);
  if (s < 1e-12) return [0, 0, 0];
  const angle = 2 * Math.atan2(s, q[0]);
  return [(q[1] / s) * angle, (q[2] / s) * angle, (q[3] / s) * angle];
}

/** Quaternion (w, x, y, z) for a rotation vector (axis × angle, radians). */
export function quatExp(v: readonly number[]): Quat {
  const angle = Math.hypot(v[0], v[1], v[2]);
  if (angle < 1e-12) return [1, 0, 0, 0];
  const s = Math.sin(angle / 2) / angle;
  return [Math.cos(angle / 2), v[0] * s, v[1] * s, v[2] * s];
}

/** Set a bone's basis to a pure rotation (rotation vector in the bone's local frame), keeping nothing else. */
export function setBasisRotation(bases: Float64Array, bone: number, rotationVector: readonly number[]): void {
  bases.set(mat4FromQuat(quatExp(rotationVector)), bone * 16);
}
