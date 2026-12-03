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
