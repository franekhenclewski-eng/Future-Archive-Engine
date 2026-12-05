/**
 * Cinematic identity model in the Three.js runtime: the skinned GLB the Blender builder exports for an identity
 * (src/engines/cycles/blender/identity_asset.py), driven by the procedural rig of character.ts.
 *
 * Why: a cinematic identity is defined once (characters.ts → identities.json → builder). Cycles draws the
 * builder's model; without this module Three.js drew a different, procedural stand-in (biosuit + generic helmet),
 * so the same character looked like two characters (docs/character-visual/07 §7.4.6). Here both backends draw the
 * same geometry with materials from one specification (materials._flat → glTF → MeshPhysicalMaterial).
 *
 * How: the procedural rig still computes every pose (clips, locomotion, look-at, IK). Each frame its joint
 * rotations are transferred to the model's MakeHuman skeleton by world-space delta retargeting:
 *   R_j = rel(joint, now) · rel(joint, rest)⁻¹,  rel(bone, now) = R_j · rel(bone, P0)
 * where rel() is the rotation relative to the character root and P0 is the model's reference pose (the rig's rest
 * pose, exported as the joint nodes' transforms). Unmapped bones (twist, clavicle, face) keep their P0 rotation.
 * Proportions differ between the two skeletons, so end effectors are corrected with two-bone IK: ankles go where
 * the procedural ankles are (feet stay planted), and hands with an active contact action put the index fingertip on
 * the target. Held props are carried by the model's hand.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { JointName } from './clips.js';
import type { HandRig } from './hand.js';

/** Procedural joint → MakeHuman bone (the bone takes the joint's world-space rotation delta). */
export const BONE_MAP: Array<[JointName, string]> = [
  ['pelvis', 'root'],
  ['spine', 'spine04'],
  ['chest', 'spine02'],
  ['neck', 'neck01'],
  ['head', 'head'],
  ['shoulderL', 'upperarm01.L'],
  ['shoulderR', 'upperarm01.R'],
  ['elbowL', 'lowerarm01.L'],
  ['elbowR', 'lowerarm01.R'],
  ['wristL', 'wrist.L'],
  ['wristR', 'wrist.R'],
  ['hipL', 'upperleg01.L'],
  ['hipR', 'upperleg01.R'],
  ['kneeL', 'lowerleg01.L'],
  ['kneeR', 'lowerleg01.R'],
  ['ankleL', 'foot.L'],
  ['ankleR', 'foot.R'],
];
/** Procedural finger i (0 index … 3 little), phalanx j → MakeHuman finger{i+2}-{j+1}; thumb → finger1-{j+1}. */
export const fingerBone = (side: 'L' | 'R', finger: number, phalanx: number) => `finger${finger + 2}-${phalanx + 1}.${side}`;
export const thumbBone = (side: 'L' | 'R', phalanx: number) => `finger1-${phalanx + 1}.${side}`;

export interface IkRequest {
  side: 'L' | 'R';
  /** fingertip goal (reachTip) or wrist goal, world */
  point: THREE.Vector3;
  w: number;
  reachTip: boolean;
}

export interface PoseSnapshot {
  /** the model root's world matrix */
  model: number[];
  bones: Record<string, { world: number[]; ref: number[] }>;
}

export interface DriverRig {
  root: THREE.Group;
  joints: Record<JointName, THREE.Group>;
  hands: { L: HandRig; R: HandRig };
}

const buffers = new Map<string, Promise<ArrayBuffer>>();

/** Fetch (once per page) and parse an identity model. Each call returns a fresh scene graph. */
export async function loadIdentityModel(url: string): Promise<THREE.Group> {
  let p = buffers.get(url);
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`identity model ${url}: HTTP ${r.status}`);
      return r.arrayBuffer();
    });
    buffers.set(url, p);
  }
  const buf = await p;
  const gltf = await new GLTFLoader().parseAsync(buf.slice(0), '');
  return gltf.scene;
}

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();

function relQuat(o: THREE.Object3D, rootInv: THREE.Quaternion, out = new THREE.Quaternion()) {
  return out.copy(rootInv).multiply(o.getWorldQuaternion(_q));
}

interface Drive {
  bone: THREE.Bone;
  src: THREE.Object3D;
  restSrc: THREE.Quaternion; // rel(src) at the driver's rest
  refBone: THREE.Quaternion; // rel(bone) in P0
}

/** GLTFLoader's node-name sanitising (THREE.PropertyBinding.sanitizeNodeName): 'wrist.L' is loaded as 'wristL'. */
export const boneKey = (name: string) => THREE.PropertyBinding.sanitizeNodeName(name);

class BoneMap {
  private m = new Map<string, THREE.Bone>();
  set(name: string, b: THREE.Bone) {
    this.m.set(boneKey(name), b);
  }
  get(name: string) {
    return this.m.get(boneKey(name));
  }
  has(name: string) {
    return this.m.has(boneKey(name));
  }
}

export class SkinnedIdentity {
  readonly model: THREE.Group;
  private bones: THREE.Bone[] = [];
  /** bones by Blender name; GLTFLoader strips '.' and other path characters, so keys go through boneKey */
  private byName = new BoneMap();
  private refLocal = new Map<THREE.Bone, THREE.Quaternion>();
  private refPos = new Map<THREE.Bone, THREE.Vector3>();
  private drives = new Map<THREE.Bone, Drive>();
  private desiredRel = new Map<THREE.Bone, THREE.Quaternion>();
  private pelvisRest = new THREE.Vector3();
  private ankleOffset: Record<'L' | 'R', THREE.Vector3> = { L: new THREE.Vector3(), R: new THREE.Vector3() };
  private propK?: { group: THREE.Object3D; side: 'L' | 'R'; k: THREE.Matrix4 };
  /** every bone's matrix relative to the model in P0, for exporting the pose to another backend (snapshot) */
  private refModel = new Map<THREE.Bone, THREE.Matrix4>();
  /** last frame's fingertip contact error per side (m), for diagnostics */
  readonly contactError: Record<'L' | 'R', number> = { L: 0, R: 0 };

  /**
   * `rig` must be in its rest pose (all joint rotations zero, fingers straight) when this is constructed: the rest
   * pose is the retargeting reference. The caller re-applies its pose afterwards.
   */
  constructor(
    model: THREE.Group,
    private readonly rig: DriverRig,
    held?: { group: THREE.Object3D; side: 'L' | 'R' },
  ) {
    this.model = model;
    rig.root.add(model);
    model.traverse((o) => {
      if ((o as THREE.Bone).isBone) {
        const b = o as THREE.Bone;
        this.bones.push(b);
        this.byName.set(b.name, b);
        this.refLocal.set(b, b.quaternion.clone());
        this.refPos.set(b, b.position.clone());
      }
      if ((o as THREE.SkinnedMesh).isSkinnedMesh || (o as THREE.Mesh).isMesh) {
        o.frustumCulled = false; // bounds are the bind pose; the rig moves the skin far from it
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    for (const name of ['root', 'wrist.L', 'wrist.R', 'foot.L', 'foot.R', 'upperarm01.L', 'lowerarm01.L', 'upperleg01.L', 'lowerleg01.L'])
      if (!this.byName.has(name)) throw new Error(`identity model has no bone ${name}`);
    rig.root.updateMatrixWorld(true);
    const modelInv = model.matrixWorld.clone().invert();
    for (const b of this.bones) this.refModel.set(b, modelInv.clone().multiply(b.matrixWorld));
    const rootInv = rig.root.getWorldQuaternion(new THREE.Quaternion()).invert();
    const link = (src: THREE.Object3D, boneName: string) => {
      const bone = this.byName.get(boneName);
      if (!bone) return;
      this.drives.set(bone, { bone, src, restSrc: relQuat(src, rootInv), refBone: relQuat(bone, rootInv) });
    };
    for (const [j, b] of BONE_MAP) link(rig.joints[j], b);
    for (const side of ['L', 'R'] as const) {
      const h = rig.hands[side];
      h.fingers.forEach((f, i) => {
        link(f.base, fingerBone(side, i, 0));
        link(f.joints[1], fingerBone(side, i, 1));
        link(f.joints[2], fingerBone(side, i, 2));
      });
      h.thumb.forEach((t, i) => link(t, thumbBone(side, i)));
    }
    this.pelvisRest.copy(this.relPos(rig.joints.pelvis));
    for (const side of ['L', 'R'] as const) this.ankleOffset[side].copy(this.relPos(this.byName.get(`foot.${side}`)!)).sub(this.relPos(rig.joints[`ankle${side}`]));
    if (held) {
      // the prop keeps its offset from the procedural hand, re-based on the model's wrist (position) with the
      // procedural hand's orientation: K = wristRef⁻¹ · [wristRef.position, handRef.rotation] · handRef⁻¹ · prop
      const wrist = this.byName.get(`wrist.${held.side}`)!;
      const hand = rig.hands[held.side].root;
      const wristM = wrist.matrixWorld.clone();
      const handM = hand.matrixWorld.clone();
      const rebased = new THREE.Matrix4().compose(new THREE.Vector3().setFromMatrixPosition(wristM), new THREE.Quaternion().setFromRotationMatrix(handM), new THREE.Vector3(1, 1, 1));
      const k = wristM.clone().invert().multiply(rebased).multiply(handM.clone().invert()).multiply(held.group.matrixWorld);
      this.propK = { group: held.group, side: held.side, k };
    }
  }

  private relPos(o: THREE.Object3D) {
    return this.rig.root.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
  }

  /** Pose the model from the driver rig's current pose. Call after the rig has been posed for the frame. */
  apply(ik: IkRequest[] = []) {
    const rig = this.rig;
    rig.root.updateMatrixWorld(true);
    const rootQ = rig.root.getWorldQuaternion(new THREE.Quaternion());
    const rootInv = rootQ.clone().invert();
    // 1. rotations, parents first
    for (const b of this.bones) {
      const d = this.drives.get(b);
      if (!d) {
        b.quaternion.copy(this.refLocal.get(b)!);
        continue;
      }
      const delta = relQuat(d.src, rootInv, new THREE.Quaternion()).multiply(_q2.copy(d.restSrc).invert());
      const want = delta.multiply(d.refBone); // rel(bone) wanted
      this.desiredRel.set(b, want);
      const parentRel = relQuat(b.parent!, rootInv, new THREE.Quaternion());
      b.quaternion.copy(parentRel.invert().multiply(want));
      b.updateMatrixWorld(true);
    }
    // 2. pelvis translation (the root bone follows the procedural pelvis: drop, bob, sway)
    const root = this.byName.get('root')!;
    const dPelvis = this.relPos(rig.joints.pelvis).sub(this.pelvisRest);
    const parentInv = root.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(rootQ);
    const s = root.parent!.getWorldScale(new THREE.Vector3());
    root.position.copy(this.refPos.get(root)!).add(dPelvis.applyQuaternion(parentInv).divide(s));
    this.model.updateMatrixWorld(true);
    // 3. legs: ankles where the procedural ankles are (feet planted), foot orientation restored
    for (const side of ['L', 'R'] as const) {
      const target = rig.joints[`ankle${side}`].getWorldPosition(new THREE.Vector3());
      const off = this.ankleOffset[side]
        .clone()
        .applyQuaternion(relQuat(rig.joints[`ankle${side}`], rootInv))
        .applyQuaternion(rootQ);
      target.add(off);
      this.twoBone(`upperleg01.${side}`, `lowerleg01.${side}`, `foot.${side}`, target, 1, new THREE.Vector3(0, 0, 1).applyQuaternion(rootQ));
      this.restore(`foot.${side}`, rootQ);
    }
    // 4. arms with an active contact: index fingertip (or wrist) to the goal, hand orientation restored
    for (const r of ik) {
      if (r.w <= 0) continue;
      const wrist = this.byName.get(`wrist.${r.side}`)!;
      const wNow = wrist.getWorldPosition(new THREE.Vector3());
      let goal = r.point.clone();
      if (r.reachTip) goal = goal.sub(this.indexTip(r.side).sub(wNow));
      goal = wNow.clone().lerp(goal, Math.min(1, r.w));
      this.twoBone(`upperarm01.${r.side}`, `lowerarm01.${r.side}`, `wrist.${r.side}`, goal, 1, new THREE.Vector3(0, -0.3, -1).applyQuaternion(rootQ));
      this.restore(`wrist.${r.side}`, rootQ);
      if (r.reachTip && r.w > 0.99) this.contactError[r.side] = this.indexTip(r.side).distanceTo(r.point);
    }
    // 5. held prop rides on the model's hand
    if (this.propK) {
      const wrist = this.byName.get(`wrist.${this.propK.side}`)!;
      const world = wrist.matrixWorld.clone().multiply(this.propK.k);
      const g = this.propK.group;
      g.matrixAutoUpdate = false;
      g.matrix.copy(g.parent!.matrixWorld.clone().invert().multiply(world));
      g.matrixWorldNeedsUpdate = true;
    }
  }

  /** Index fingertip, world: the distal phalanx extended by 0.8 of the middle one (glTF stores no bone tails). */
  indexTip(side: 'L' | 'R') {
    const d = this.byName.get(fingerBone(side, 0, 2))!;
    const m = this.byName.get(fingerBone(side, 0, 1))!;
    const pd = d.getWorldPosition(new THREE.Vector3());
    const pm = m.getWorldPosition(new THREE.Vector3());
    const len = pd.distanceTo(pm) * 0.8;
    const dir = new THREE.Vector3(0, 1, 0).applyQuaternion(d.getWorldQuaternion(new THREE.Quaternion())).normalize(); // glTF bones point +Y
    return pd.addScaledVector(dir, len);
  }

  bone(name: string) {
    return this.byName.get(name);
  }

  /**
   * The model's current pose as plain data, so another backend can draw exactly this pose (src/cli/parity.ts →
   * render_contract.py FAE_POSE_FILE): every bone's world matrix now and its matrix relative to the model in P0
   * (column-major, Y-up, names as loaded — GLTFLoader strips '.' from 'wrist.L'). Call after apply().
   */
  snapshot(): PoseSnapshot {
    this.model.updateMatrixWorld(true);
    const bones: PoseSnapshot['bones'] = {};
    for (const b of this.bones) bones[b.name] = { world: b.matrixWorld.toArray(), ref: this.refModel.get(b)!.toArray() };
    return { model: this.model.matrixWorld.toArray(), bones };
  }

  private restore(name: string, rootQ: THREE.Quaternion) {
    const b = this.byName.get(name)!;
    const want = this.desiredRel.get(b);
    if (!want) return;
    const world = rootQ.clone().multiply(want);
    b.quaternion.copy(b.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
    b.updateMatrixWorld(true);
  }

  /**
   * Two-bone IK on world positions: rotates `upper` and `mid` so `end` reaches `target`, the middle joint bending
   * to the side it already bends to (or towards `hint`, a world direction, when the chain is straight).
   */
  private twoBone(upperName: string, midName: string, endName: string, target: THREE.Vector3, w: number, hint?: THREE.Vector3) {
    const upper = this.byName.get(upperName)!;
    const mid = this.byName.get(midName)!;
    const end = this.byName.get(endName)!;
    const A = upper.getWorldPosition(new THREE.Vector3());
    const B = mid.getWorldPosition(new THREE.Vector3());
    const C = end.getWorldPosition(new THREE.Vector3());
    const { knee, end: T } = solveTwoBone(A, B, C, target, hint);
    rotateTo(upper, B.clone().sub(A), knee.clone().sub(A), w);
    const B2 = mid.getWorldPosition(new THREE.Vector3());
    const C2 = end.getWorldPosition(new THREE.Vector3());
    rotateTo(mid, C2.clone().sub(B2), T.sub(B2), w);
  }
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
function rotateTo(o: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, w: number) {
  if (from.lengthSq() < 1e-12 || to.lengthSq() < 1e-12) return;
  const dq = new THREE.Quaternion().setFromUnitVectors(from.normalize(), to.normalize());
  if (w < 1) dq.slerp(new THREE.Quaternion(), 1 - w);
  const world = o.getWorldQuaternion(new THREE.Quaternion());
  const parentInv = o.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
  o.quaternion.copy(parentInv.multiply(dq.multiply(world)));
  o.updateMatrixWorld(true);
}

/** Hide the procedural body (keep joints, lights and the held prop): the model draws the character. */
export function hideProcedural(root: THREE.Object3D, keep: THREE.Object3D[]) {
  const kept = new Set<THREE.Object3D>();
  for (const k of keep) k.traverse((o) => kept.add(o));
  root.traverse((o) => {
    if (kept.has(o)) return;
    if ((o as THREE.Mesh).isMesh || (o as THREE.Sprite).isSprite || (o as THREE.Line).isLine) o.visible = false;
  });
}
