/**
 * Analytic two-bone arm IK (shoulder → elbow → wrist), solved in the chest frame.
 *
 * The elbow hinge bends the forearm toward the upper arm's local +Z (see the rig), so the solver aims the
 * upper arm *below* the target by the triangle angle and lets the forearm rise to it — elbows point down
 * and slightly outward (swivel), like a real reach. The result is laid over the FK pose by `weight`.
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

/** The arm whose wrist is on `wristTarget` (world): the shoulder's rotation in the chest frame, how far the elbow is bent
 * (rad) and how far the target is out of reach (m). */
function armTo(chain: ArmChain, wristTarget: THREE.Vector3, swivel: number) {
  const { chest, shoulder, upper: u, fore: f, side } = chain;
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
  return { shoulder: qb, flex: elbowFlex, miss: Math.max(0, rawD - 0.995 * (u + f)) };
}

/** The rotation from `from` to `q` as one turn: axis times angle (rad, at most π). */
function turnFrom(from: THREE.Quaternion, q: THREE.Quaternion): THREE.Vector3 {
  const d = from.clone().invert().multiply(q);
  const s = d.w < 0 ? -1 : 1;
  const im = new THREE.Vector3(d.x, d.y, d.z).multiplyScalar(s);
  const len = im.length();
  return len < 1e-12 ? im.set(0, 0, 0) : im.multiplyScalar((2 * Math.atan2(len, d.w * s)) / len);
}

/** The middle of what an arm reaches, in the chest frame: forward, down and out to its own side. */
const armMiddle = (side: 1 | -1) => new THREE.Quaternion().setFromAxisAngle(Y, side * 1.05).multiply(new THREE.Quaternion().setFromAxisAngle(X, -0.8));

/** An arm turned this far from the middle of its reach (rad) begins to give a target up, and at the second it has let go of
 * it: what lies there is behind the body, which has to turn first. In front (up to 40° across the body and 60° up) an arm turns less. */
const GIVE_UP: [number, number] = [2.3, 3.1];

/**
 * The arm goes from the pose it has to the one that reaches `wristTarget` (world), by `weight`. Between two poses more than
 * half a turn apart, the shorter way changes sides, and an arm on its way jumped to the other side of the body (0.8 m in one
 * frame, for a hand that let go of a target behind it). So both poses are taken as turns from the middle of what the arm
 * reaches (`armMiddle`), and the turn is blended. A target that takes half a turn from there is behind the body, and the
 * shorter way to it changes sides again as the body turns (up to 1.02 m in one frame): the arm lets go of it on the way there
 * (`GIVE_UP`). Returns how far the target was out of reach (m).
 */
export function layArm(chain: ArmChain, wristTarget: THREE.Vector3, weight: number, swivel = 0.35): number {
  if (weight <= 0) return 0;
  const { shoulder, elbow, side } = chain;
  const to = armTo(chain, wristTarget, swivel);
  const mid = armMiddle(side);
  const goal = turnFrom(mid, to.shoulder);
  const w = weight * (1 - THREE.MathUtils.smoothstep(goal.length(), ...GIVE_UP));
  const turn = turnFrom(mid, shoulder.quaternion).lerp(goal, w);
  const angle = turn.length();
  if (w >= 1) shoulder.quaternion.copy(to.shoulder);
  else shoulder.quaternion.copy(mid).multiply(new THREE.Quaternion().setFromAxisAngle(angle < 1e-12 ? X : turn.divideScalar(angle), angle));
  // the bend of the elbow: past a right angle the Euler angles of the same rotation change over to y and z near ±π
  const ex = new THREE.Euler().setFromQuaternion(elbow.quaternion, 'YXZ');
  if (Math.abs(ex.y) > Math.PI / 2) ex.set(Math.sign(ex.x) * Math.PI - ex.x, ex.y - Math.sign(ex.y) * Math.PI, ex.z - Math.sign(ex.z) * Math.PI);
  ex.x += (-to.flex - ex.x) * w;
  elbow.quaternion.setFromEuler(ex);
  return to.miss;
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
