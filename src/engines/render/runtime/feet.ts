/**
 * Foot-contact samples of the drawn characters (FAE.feet v2, design §2.7): what the measurement of
 * src/engines/character/contact-metrics.ts reads, taken from the body as drawn in this frame.
 *
 * - Procedural rig: the heel, ball and tip are bone-attached points of the drawn ankle and toe joints (the joints' frames
 *   are the plan's sole frame, so the foot geometry's points apply directly); the region minima are the lowest boot
 *   vertices attached to the ankle (foot segment) and to the toe joint (toe segment).
 * - Identity model (skinned GLB): the same points from the model's foot and toe bones (their rest offset to the sole
 *   frame removed) and the lowest CPU-skinned vertices of the foot and toe bones.
 * - Plan fields (phase, active points, planned positions): the plan sample of the frame (locomotion 2.0.0), or the
 *   legacy published contact (1.0.0: a planted foot is flat on heel and ball; no leg IK, so no target and no miss).
 */
import * as THREE from 'three';
import type { ContactPoint, FootGeometry, FootPose, Side, V3 } from '../../character/gait/types.js';
import type { FootContactSample, FootSampleSide } from '../../character/contact-metrics.js';

/** What the controller publishes on the rig root (runtime/character.ts). */
interface Published {
  cast: string;
  locomotion: '2.0.0' | '1.0.0';
  footGeometry: FootGeometry;
  identityFoot?: FootGeometry;
  footPlan: Record<Side, FootPose> | null;
  identityPlan?: Record<Side, FootPose> | null;
  legs: Record<Side, { target: THREE.Vector3; achieved: THREE.Vector3; miss: number }> | null;
  identityLegs?: Record<Side, { target: THREE.Vector3; achieved: THREE.Vector3; miss: number }> | null;
  contact: Record<Side, boolean>;
}

interface RigLike {
  root: THREE.Object3D;
  joints: Record<string, THREE.Object3D>;
}

const v3 = (v: THREE.Vector3): V3 => [v.x, v.y, v.z];
const lower = (a: V3, b: V3) => (b[1] < a[1] ? b : a);

/** Lowest world vertex of the meshes directly attached to `joint` (null: none). */
function lowestOf(joint: THREE.Object3D): V3 | null {
  let low: V3 | null = null;
  const p = new THREE.Vector3();
  for (const c of joint.children) {
    const m = c as THREE.Mesh;
    if (!m.isMesh || !m.geometry?.attributes?.position) continue;
    m.updateWorldMatrix(true, false);
    const pos = m.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      if (!low || p.y < low[1]) low = [p.x, p.y, p.z];
    }
  }
  return low;
}

/** Points of a foot from its ankle position, sole-frame rotation and toe rotation (both world). */
function pointsOf(ankle: THREE.Vector3, sole: THREE.Quaternion, toeQ: THREE.Quaternion, g: FootGeometry) {
  const onFoot = (z: number, y: number) => new THREE.Vector3(0, y - g.ankle, z).applyQuaternion(sole).add(ankle);
  const mtp = onFoot(g.mtp[0], g.mtp[1]);
  const onToe = (z: number, y: number) => new THREE.Vector3(0, y - g.mtp[1], z - g.mtp[0]).applyQuaternion(toeQ).add(mtp);
  return { heel: onFoot(g.heelPivot[0], g.heelPivot[1]), ball: onToe(g.ball[0], g.ball[1]), tip: onToe(g.tip[0], g.tip[1]), mtp };
}

function planFields(pose: FootPose | null | undefined, legacyContact: boolean): FootSampleSide['plan'] {
  if (pose) return { phase: pose.phase, contact: [...pose.contact], ...(pose.reason ? { reason: pose.reason } : {}), ...pose.planned };
  const contact: ContactPoint[] = legacyContact ? ['heel', 'ball'] : [];
  return { phase: legacyContact ? 'FF' : 'swing', contact };
}

/** Samples of the procedural rig (drawer `procedural`). */
function proceduralSamples(rig: RigLike, u: Published, frame: number, t: number): FootContactSample {
  const g = u.footGeometry;
  const feet = {} as FootContactSample['feet'];
  for (const side of ['L', 'R'] as const) {
    const ankleJ = rig.joints[`ankle${side}`];
    const toeJ = rig.joints[`toe${side}`];
    const ankle = ankleJ.getWorldPosition(new THREE.Vector3());
    const p = pointsOf(ankle, ankleJ.getWorldQuaternion(new THREE.Quaternion()), toeJ.getWorldQuaternion(new THREE.Quaternion()), g);
    const footLow = lowestOf(ankleJ) ?? v3(p.heel);
    const toeLow = lowestOf(toeJ) ?? v3(p.tip);
    const leg = u.legs?.[side];
    feet[side] = {
      heel: v3(p.heel),
      ball: v3(p.ball),
      tip: v3(p.tip),
      ankle: v3(ankle),
      ankleTarget: leg ? v3(leg.target) : null,
      miss: leg ? leg.miss : null,
      regionMin: { heel: footLow, ball: toeLow, toe: toeLow },
      meshMin: lower(footLow, toeLow),
      joints: {
        hip: v3(rig.joints[`hip${side}`].getWorldPosition(new THREE.Vector3())),
        knee: v3(rig.joints[`knee${side}`].getWorldPosition(new THREE.Vector3())),
        ankle: v3(ankle),
        toe: v3(toeJ.getWorldPosition(new THREE.Vector3())),
      },
      plan: planFields(u.footPlan?.[side], u.contact?.[side] ?? false),
    };
  }
  const r = rig.root.getWorldPosition(new THREE.Vector3());
  return { frame, t, cast: u.cast, drawer: 'procedural', backend: 'threejs', locomotion: u.locomotion, root: v3(r), heading: rig.root.rotation.y, feet };
}

/** The skinned identity model's foot (FootSamples of drawer `identity`), when the rig draws one. */
export interface IdentityFeet {
  /** a bone by its Blender name (its world position is the bone's head) */
  bone(name: string): THREE.Object3D | undefined;
  /** a bone's rotation relative to the root in P0 */
  restRel(name: string): THREE.Quaternion | undefined;
  /** lowest CPU-skinned vertex of the vertices bound mostly to these bones */
  lowest(bones: string[]): V3 | null;
}

function identitySamples(rig: RigLike, u: Published, idf: IdentityFeet, frame: number, t: number): FootContactSample | null {
  const g = u.identityFoot;
  if (!g) return null;
  const feet = {} as FootContactSample['feet'];
  for (const side of ['L', 'R'] as const) {
    const foot = idf.bone(`foot.${side}`);
    const toe = idf.bone(`toe1-1.${side}`);
    const up = idf.bone(`upperleg01.${side}`);
    const knee = idf.bone(`lowerleg01.${side}`);
    if (!foot || !up || !knee) return null;
    const ankle = foot.getWorldPosition(new THREE.Vector3());
    const relFoot = idf.restRel(`foot.${side}`) ?? new THREE.Quaternion();
    const sole = foot.getWorldQuaternion(new THREE.Quaternion()).multiply(relFoot.clone().invert());
    let toeQ = sole.clone();
    if (toe) toeQ = toe.getWorldQuaternion(new THREE.Quaternion()).multiply((idf.restRel(`toe1-1.${side}`) ?? new THREE.Quaternion()).clone().invert());
    const p = pointsOf(ankle, sole, toeQ, g);
    const toes = [1, 2, 3, 4, 5].flatMap((i) => [`toe${i}-1.${side}`, `toe${i}-2.${side}`, `toe${i}-3.${side}`]);
    const footLow = idf.lowest([`foot.${side}`]) ?? v3(p.heel);
    const toeLow = idf.lowest(toes) ?? v3(p.tip);
    const leg = u.identityLegs?.[side];
    feet[side] = {
      heel: v3(p.heel),
      ball: v3(p.ball),
      tip: v3(p.tip),
      ankle: v3(ankle),
      ankleTarget: leg ? v3(leg.target) : null,
      miss: leg ? leg.miss : null,
      regionMin: { heel: footLow, ball: toeLow, toe: toeLow },
      meshMin: lower(footLow, toeLow),
      joints: {
        hip: v3(up.getWorldPosition(new THREE.Vector3())),
        knee: v3(knee.getWorldPosition(new THREE.Vector3())),
        ankle: v3(ankle),
        toe: v3(toe ? toe.getWorldPosition(new THREE.Vector3()) : p.mtp),
      },
      plan: planFields(u.identityPlan?.[side], u.contact?.[side] ?? false),
    };
  }
  const r = rig.root.getWorldPosition(new THREE.Vector3());
  return { frame, t, cast: u.cast, drawer: 'identity', backend: 'threejs', locomotion: u.locomotion, root: v3(r), heading: rig.root.rotation.y, feet };
}

/**
 * The samples of every character of the scene in its current (posed) state: the drawn body (the identity model when
 * the character has one, else the procedural rig). `geometry`: foot geometry by cast for a rig that publishes none.
 */
export function footSamplesOf(rigs: RigLike[], frame: number, t: number, geometry: Record<string, FootGeometry> = {}): FootContactSample[] {
  const out: FootContactSample[] = [];
  for (const rig of rigs) {
    rig.root.updateMatrixWorld(true);
    const u = rig.root.userData as Published & { skinned?: IdentityFeet };
    // a rig that publishes no foot geometry (a controller older than locomotion 2.0.0): the caller's
    u.footGeometry ??= geometry[u.cast];
    u.locomotion ??= '1.0.0';
    u.footPlan ??= null;
    u.legs ??= null;
    const s = u.skinned ? identitySamples(rig, u, u.skinned, frame, t) : proceduralSamples(rig, u, frame, t);
    if (s) out.push(s);
  }
  return out;
}
