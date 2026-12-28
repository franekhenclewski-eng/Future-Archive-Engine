/**
 * Legs of the locomotion plan (locomotion 2.0.0) on the procedural rig: analytic two-bone IK from the hip joint to the
 * plan's ankle target, the ankle set to the plan's sole orientation and the toe to the plan's toe bend β.
 *
 * The rig's joint frames are axis-aligned with the character root at rest (+x left, +y up, +z forward), which is the
 * plan's sole frame (gait/types.ts), so the ankle's world rotation is the sole quaternion itself and the toe's local
 * rotation is the plan's pitch qPitch(β) (a rotation of −β about +x).
 *
 * The solve is exact (no clamp hidden from the caller): it returns the target, the ankle the leg reached and the miss
 * (> 0 only when the target is beyond the leg's length, which the plan's reach limit prevents). The knee bends toward
 * the foot's forward direction, so a yawed foot (a turn step, a hip twist) turns the knee with it.
 */
import * as THREE from 'three';
import { soleYaw } from '../gait/frame.js';
import type { Quat, V3 } from '../gait/types.js';

export interface LegJoints {
  hip: THREE.Object3D;
  knee: THREE.Object3D;
  ankle: THREE.Object3D;
  toe: THREE.Object3D;
}

export interface LegGoal {
  /** world position of the ankle joint */
  ankleTarget: V3;
  /** world orientation of the sole frame ([x, y, z, w]) */
  quat: Quat;
  /** toe bend β (rad, ≥ 0 = toes up relative to the foot) */
  toe: number;
}

export interface LegSolve {
  target: THREE.Vector3;
  achieved: THREE.Vector3;
  /** how far the ankle stays from its target (m) */
  miss: number;
}

const X = new THREE.Vector3(1, 0, 0);

/**
 * Pose one leg. The hip's parent (the pelvis) must have its world matrix up to date; the hip, knee, ankle and toe
 * local rotations are overwritten and their world matrices updated.
 */
export function solveLeg(j: LegJoints, thigh: number, shin: number, goal: LegGoal): LegSolve {
  const parent = j.hip.parent!;
  parent.updateWorldMatrix(true, false);
  j.hip.updateMatrix();
  const hip = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().multiplyMatrices(parent.matrixWorld, j.hip.matrix));
  const target = new THREE.Vector3(goal.ankleTarget[0], goal.ankleTarget[1], goal.ankleTarget[2]);
  const sole = new THREE.Quaternion(goal.quat[0], goal.quat[1], goal.quat[2], goal.quat[3]);
  const toHip = target.clone().sub(hip);
  const reach = thigh + shin;
  const dRaw = toHip.length();
  const d = Math.min(Math.max(dRaw, Math.abs(thigh - shin) + 1e-9), reach);
  const w = dRaw > 1e-12 ? toHip.clone().divideScalar(dRaw) : new THREE.Vector3(0, -1, 0);
  // the bend direction: the foot's forward, perpendicular to the hip → ankle line
  const yaw = soleYaw(goal.quat);
  const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  const n = fwd.addScaledVector(w, -fwd.dot(w));
  if (n.lengthSq() < 1e-12) n.set(0, 0, 1).addScaledVector(w, -w.z);
  n.normalize();
  const cosA = Math.min(1, Math.max(-1, (thigh * thigh + d * d - shin * shin) / (2 * thigh * d)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  // thigh direction u (hip → knee), the leg plane's normal (left) and the hip's world basis: local −y along the thigh
  const u = w.clone().multiplyScalar(cosA).addScaledVector(n, sinA);
  const left = new THREE.Vector3().crossVectors(n, w).normalize();
  const yAxis = u.clone().negate();
  const zAxis = new THREE.Vector3().crossVectors(left, yAxis);
  const hipWorld = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(left, yAxis, zAxis));
  const parentQ = parent.getWorldQuaternion(new THREE.Quaternion());
  j.hip.quaternion.copy(parentQ.clone().invert().multiply(hipWorld));
  // knee flexion about the thigh's x axis: the shin points from the knee to the ankle
  const knee = hip.clone().addScaledVector(u, thigh);
  const ankleAt = hip.clone().addScaledVector(w, d);
  const s = ankleAt.clone().sub(knee).normalize().applyQuaternion(hipWorld.clone().invert());
  const kappa = Math.atan2(-s.z, -s.y);
  const kneeLocal = new THREE.Quaternion().setFromAxisAngle(X, kappa);
  j.knee.quaternion.copy(kneeLocal);
  // ankle: the sole's world orientation; toe: the plan's toe bend
  const kneeWorld = hipWorld.clone().multiply(kneeLocal);
  j.ankle.quaternion.copy(kneeWorld.invert().multiply(sole));
  j.toe.quaternion.setFromAxisAngle(X, -goal.toe);
  j.hip.updateMatrixWorld(true);
  const achieved = j.ankle.getWorldPosition(new THREE.Vector3());
  return { target, achieved, miss: achieved.distanceTo(target) };
}
