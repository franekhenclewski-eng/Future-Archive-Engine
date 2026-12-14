/**
 * Foot contact (spec `animation.contact: 2`). The character controller layers its pose (character.ts): idle →
 * actions → locomotion → seated, which own the legs and put the feet on the ground, then upper-body layers (the reach
 * lean) that also move the pelvis and rotate the hips. In contact model 1 the action clips replace the idle's legs
 * as they blend in and the lean swings the legs with the hips, so planted feet slide (docs/FOOT_CONTACT.md).
 * Contact model 2:
 *
 *   1. the base stance: idle + locomotion + seat, the layers whose job is to put the feet on the floor
 *   2. captureFeet: the world position and orientation of each ankle in the base stance (the plant)
 *   3. the full pose (actions, lean, held prop, look) is applied as before
 *   4. pinFeet: if it moved the pelvis or the legs, each leg is solved with two-bone IK (hip, knee) so the ankle
 *      returns to its plant, the knee bending the way it already bends, and the foot gets its planted orientation
 *      back. Weighted by how planted the feet are (not while walking or stepping through a turn) and per foot by
 *      the clips that deliberately move them (kneel's lunge, crouch-inspect's squat on the toes).
 *
 * Contact model 3 (`animation.contact: 3`) adds, in character.ts: the stance-phase lock (stanceLockWeight) for
 * walking and turning in place, the first stance from standing and the settle step after stopping, kneel as a
 * root-compensated lunge with a lifted step and crouch with both feet held (plants without orientation: the feet
 * keep the clip's height and orientation, on the toes).
 *
 * The shared identity model follows the procedural ankles (skinned.ts), so both character paths and the pose sent to
 * Cycles (parity shared pose) keep the feet planted.
 */
import * as THREE from 'three';
import type { JointName, Pose } from './clips.js';
import { rotateTo, solveTwoBone } from './ik.js';

export type ContactModel = 1 | 2 | 3;
export type Side = 'L' | 'R';
export interface FootPlant {
  ankle: THREE.Vector3;
  /** planted orientation; absent = the foot keeps the orientation the pose gave it (contact model 3: a foot held in
   *  place on its toes, a lifted step) */
  quat?: THREE.Quaternion;
}
export type Plants = Record<Side, FootPlant>;
/** A captured foot always has its orientation. */
export type Captured = Record<Side, FootPlant & { quat: THREE.Quaternion }>;
type Joints = Record<JointName, THREE.Object3D>;

const LEG_JOINTS: JointName[] = ['pelvis', 'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR'];

/**
 * Contact model 3: how firmly a foot is locked at walk-cycle position x (0..1 of the foot's own cycle). The walk clip
 * has the foot flat between 0.09 and 0.42; the lock ramps in from 0.06 (heel strike) and is released, blended, by
 * 0.48 (toe-off) so the foot does not pop.
 */
export function stanceLockWeight(x: number): number {
  const ss = (a: number, b: number, v: number) => {
    const u = Math.min(1, Math.max(0, (v - a) / (b - a)));
    return u * u * (3 - 2 * u);
  };
  return ss(0.06, 0.09, x) * (1 - ss(0.42, 0.48, x));
}

/**
 * Contact model 3: the start of the stepping segment that contains time t (stepping at t), at most `window` s back.
 * Stepping is not monotonic over a shot (walk, stop, turn in place, walk again), so the segment is found by walking
 * back on a fixed grid of `dt` to the last time that is not stepping and bisecting between it and the next grid
 * point. The grid is global (multiples of dt), so successive frames evaluate the same times (`stepsAt` may cache).
 * Returns t - window (clamped at 0) if stepping lasts the whole window.
 *
 * Regression (Part 3): a single bisection over [t - 3 s, t] assumed one segment; after a walk followed by a turn in
 * place it could land inside the walk, and the turn locked its feet to plants of the walk, 0.7 m away.
 */
export function steppingSegmentStart(t: number, stepsAt: (t: number) => boolean, window = 3, dt = 1 / 30): number {
  const lo = Math.max(0, t - window);
  let k = Math.floor(t / dt + 1e-9);
  // [g, hi]: g = the latest grid time ≤ t (or lo) that is not stepping; hi = the stepping time after it
  let hi = t;
  while (k * dt > lo) {
    const g = k * dt;
    if (g < hi && !stepsAt(g)) {
      let a = g;
      let b = hi;
      for (let i = 0; i < 24; i++) {
        const mid = (a + b) / 2;
        if (stepsAt(mid)) b = mid;
        else a = mid;
      }
      return b;
    }
    if (g < hi) hi = g;
    k--;
  }
  if (!stepsAt(lo)) {
    let a = lo;
    let b = hi;
    for (let i = 0; i < 24; i++) {
      const mid = (a + b) / 2;
      if (stepsAt(mid)) b = mid;
      else a = mid;
    }
    return b;
  }
  return lo;
}

/** World ankle positions and orientations of the current (applied) pose. */
export function captureFeet(root: THREE.Object3D, J: Joints): Captured {
  root.updateMatrixWorld(true);
  const plant = (s: Side) => ({
    ankle: J[`ankle${s}`].getWorldPosition(new THREE.Vector3()),
    quat: J[`ankle${s}`].getWorldQuaternion(new THREE.Quaternion()),
  });
  return { L: plant('L'), R: plant('R') };
}

/** Did the layers between `stance` and `pose` move the pelvis or rotate a leg joint? */
export function legsChanged(stance: Pose, pose: Pose, eps = 1e-6): boolean {
  if (Math.abs(stance.back - pose.back) > eps || Math.abs(stance.side - pose.side) > eps) return true;
  if (Math.abs(stance.drop - pose.drop) > eps || Math.abs(stance.bob - pose.bob) > eps) return true;
  return LEG_JOINTS.some((j) => stance.r[j].some((v, i) => Math.abs(v - pose.r[j][i]) > eps));
}

/**
 * Put each ankle back on its plant (weight in 0..1, one for both feet or one per foot). Returns the remaining
 * distance per foot (m): 0 unless the plant is out of the leg's reach.
 */
export function pinFeet(root: THREE.Object3D, J: Joints, plants: Plants, weight: number | Record<Side, number>): Record<Side, number> {
  const miss = { L: 0, R: 0 };
  const ws = typeof weight === 'number' ? { L: weight, R: weight } : weight;
  if (ws.L <= 0 && ws.R <= 0) return miss;
  root.updateMatrixWorld(true);
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
  for (const s of ['L', 'R'] as const) {
    const w = ws[s];
    if (w <= 0) continue;
    const hip = J[`hip${s}`];
    const knee = J[`knee${s}`];
    const ankle = J[`ankle${s}`];
    const A = hip.getWorldPosition(new THREE.Vector3());
    const B = knee.getWorldPosition(new THREE.Vector3());
    const C = ankle.getWorldPosition(new THREE.Vector3());
    const posed = ankle.getWorldQuaternion(new THREE.Quaternion());
    const target = C.clone().lerp(plants[s].ankle, w);
    const { knee: K, end: T } = solveTwoBone(A, B, C, target, forward);
    rotateTo(hip, B.clone().sub(A), K.clone().sub(A), 1);
    const B2 = knee.getWorldPosition(new THREE.Vector3());
    const C2 = ankle.getWorldPosition(new THREE.Vector3());
    rotateTo(knee, C2.clone().sub(B2), T.sub(B2), 1);
    // the foot keeps its planted orientation (flat on the floor, same toe-out)
    const q = plants[s].quat;
    const want = q ? ankle.getWorldQuaternion(new THREE.Quaternion()).slerp(q, w) : posed;
    ankle.quaternion.copy(ankle.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(want));
    ankle.updateMatrixWorld(true);
    miss[s] = ankle.getWorldPosition(new THREE.Vector3()).distanceTo(plants[s].ankle) * (w >= 1 ? 1 : 0);
  }
  return miss;
}
