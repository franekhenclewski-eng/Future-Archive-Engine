/**
 * Analytic two-bone arm IK (shoulder → elbow → wrist), solved in the chest frame.
 *
 * The elbow hinge bends the forearm toward the upper arm's local +Z (see the rig), so the solver aims the
 * upper arm *below* the target by the triangle angle and lets the forearm rise to it — elbows point down
 * and slightly outward (swivel), like a real reach. The result is slerped over the FK pose by `weight`.
 */
import * as THREE from 'three';

const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();
const qs = new THREE.Quaternion();
const v = new THREE.Vector3();
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);

export interface ArmChain {
  chest: THREE.Object3D;
  shoulder: THREE.Object3D;
  elbow: THREE.Object3D;
  upper: number;
  fore: number;
  side: 1 | -1;
}

/** Solve for the wrist reaching `wristTarget` (world). Returns how far the target was out of reach (m). */
export function solveArm(chain: ArmChain, wristTarget: THREE.Vector3, weight: number, swivel = 0.35): number {
  if (weight <= 0) return 0;
  const { chest, shoulder, elbow, upper: u, fore: f, side } = chain;
  chest.updateWorldMatrix(true, false);
  const sw = shoulder.getWorldPosition(new THREE.Vector3());
  chest.getWorldQuaternion(qa).invert();
  const d = v.copy(wristTarget).sub(sw).applyQuaternion(qa);
  const rawD = d.length();
  const D = THREE.MathUtils.clamp(rawD, 0.3 * (u + f), 0.995 * (u + f));
  const dn = d.clone().normalize();
  const elbowFlex = Math.PI - Math.acos(THREE.MathUtils.clamp((u * u + f * f - D * D) / (2 * u * f), -1, 1));
  const alpha = Math.acos(THREE.MathUtils.clamp((u * u + D * D - f * f) / (2 * u * D), -1, 1));
  const a = Math.atan2(dn.x, dn.z);
  const b = -Math.acos(THREE.MathUtils.clamp(-dn.y, -1, 1)) + alpha;
  // Ry(a)·Rx(b), then swivel the whole chain about the shoulder→target axis (elbow out)
  qb.setFromAxisAngle(Y, a).multiply(qs.setFromAxisAngle(X, b));
  qs.setFromAxisAngle(dn, side * swivel);
  qb.premultiply(qs);
  shoulder.quaternion.slerp(qb, weight);
  const ex = new THREE.Euler().setFromQuaternion(elbow.quaternion, 'YXZ');
  ex.x = ex.x + (-elbowFlex - ex.x) * weight;
  elbow.quaternion.setFromEuler(ex);
  return Math.max(0, rawD - 0.995 * (u + f));
}

/**
 * Two-bone IK, pure: joints A (root), B (middle), C (end) and a target. Returns where the middle joint and the end
 * go. The bend plane and direction of the current pose are kept (the middle joint bends the way it bends now); a
 * straight chain bends towards `hint`. Lengths are kept; an unreachable target is approached along A→target.
 *
 * Regression (2026-12-04): the bend axis was (B−A)×(C−A), which rotates the line *away* from B: knees bent
 * backwards on the shared identity model (a seated character knelt).
 */
export function solveTwoBone(A: THREE.Vector3, B: THREE.Vector3, C: THREE.Vector3, target: THREE.Vector3, hint?: THREE.Vector3) {
  const a = B.distanceTo(A);
  const b = C.distanceTo(B);
  const AT = target.clone().sub(A);
  const d = THREE.MathUtils.clamp(AT.length(), Math.abs(a - b) + 1e-4, (a + b) * 0.9995);
  const u = C.clone().sub(A);
  const dirT = AT.lengthSq() > 1e-12 ? AT.normalize() : u.clone().normalize();
  // bend-plane normal oriented so that rotating A→C about it by a positive angle moves it towards B
  let n = u.clone().cross(B.clone().sub(A));
  if (n.lengthSq() < 1e-10 * a * a * a * a) n = u.clone().cross(hint ?? new THREE.Vector3(1, 0, 0));
  if (n.lengthSq() < 1e-12) n = u.clone().cross(new THREE.Vector3(0, 0, 1));
  n.normalize();
  const angA = Math.acos(THREE.MathUtils.clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
  const knee = A.clone().add(dirT.clone().applyAxisAngle(n, angA).multiplyScalar(a));
  return { knee, end: A.clone().add(dirT.multiplyScalar(d)) };
}

/** Rotate bone `o` (in world space, about its own position) so world vector `from` turns into `to`. */
export function rotateTo(o: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, w: number) {
  if (from.lengthSq() < 1e-12 || to.lengthSq() < 1e-12) return;
  const dq = new THREE.Quaternion().setFromUnitVectors(from.normalize(), to.normalize());
  if (w < 1) dq.slerp(new THREE.Quaternion(), 1 - w);
  const world = o.getWorldQuaternion(new THREE.Quaternion());
  const parentInv = o.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
  o.quaternion.copy(parentInv.multiply(dq.multiply(world)));
  o.updateMatrixWorld(true);
}
