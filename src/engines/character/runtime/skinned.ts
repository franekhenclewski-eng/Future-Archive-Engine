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
 * Proportions differ between the two skeletons, so end effectors are corrected with two-bone IK, and hands with an
 * active contact action put the index fingertip on the target. Held props are carried by the model's hand.
 *
 * Legs: under locomotion 2.0.0 (`apply(ik, sample, geometry)`) the model's legs follow the plan's `identity` drawer:
 * the hip centre on the identity pelvis, the ankles on the identity ankle targets (two-bone IK with the model's own bone
 * lengths), the foot at the sole orientation and the toes bent by the plan's β. The rest of the foot and toe bones comes
 * from the bind matrices, not from P0: the sole is level in the bind pose and the plan's foot is measured there, while P0
 * tilts it by one to seven degrees. The toes turn as one about the plan's MTP line, as in Blender (cycles/blender/legs.py),
 * not each about its own head. Under legacy 1.0.0 (`applyLegacy`, the frozen path) the ankles go where the procedural
 * ankles are, and the foot and toes keep their reference pose.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { JointName } from './clips.js';
import type { HandRig } from './hand.js';
import { rotateTo, solveTwoBone } from './ik.js';
import { kneeOf } from '../gait/pelvis.js';
import type { DrawerGeometry, PlanSample, V3 } from '../gait/types.js';

export { solveTwoBone };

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
/** Toe bones of the model (MakeHuman: the proximal phalanx of each toe), bent by the plan's toe angle β in plan mode. */
export const TOE_BONES = (side: 'L' | 'R') => [1, 2, 3, 4, 5].map((i) => `toe${i}-1.${side}`);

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

/** A bone in the bind pose, relative to the character root (rotation) and to the ankle, in the sole frame (position). */
interface BindRest {
  bone: THREE.Bone;
  rel: THREE.Quaternion;
  at: THREE.Vector3;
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
  /** every bone's rotation relative to the character root in P0 */
  private refRelQ = new Map<THREE.Bone, THREE.Quaternion>();
  /** plan mode: the foot and the toes of each side in the bind pose */
  private readonly bindFoot: Record<'L' | 'R', { foot: BindRest; toes: BindRest[] }>;
  /**
   * Plan mode: the lower bones of the thigh and the shin as the bind pose holds them in their parents. P0 stretches the
   * thigh (each of its two bones hangs straight down), by 3 to 6 mm on the library's identities; the plan and the Cycles
   * adapter (legs.py) use the thigh of the bind pose, so a leg left in P0 bends its knee up to 9 mm too low in a kneel.
   */
  private readonly bindLimb = new Map<THREE.Bone, THREE.Quaternion>();
  private pelvisRest = new THREE.Vector3();
  private ankleOffset: Record<'L' | 'R', THREE.Vector3> = { L: new THREE.Vector3(), R: new THREE.Vector3() };
  private propK?: { group: THREE.Object3D; side: 'L' | 'R'; k: THREE.Matrix4 };
  /** every bone's matrix relative to the model in P0, for exporting the pose to another backend (snapshot) */
  private refModel = new Map<THREE.Bone, THREE.Matrix4>();
  /** last frame's fingertip contact error per side (m), for diagnostics */
  readonly contactError: Record<'L' | 'R', number> = { L: 0, R: 0 };
  /** the last plan-mode leg solve per side (world ankle target, achieved ankle, miss in m); null under legacy */
  legs: Record<'L' | 'R', { target: THREE.Vector3; achieved: THREE.Vector3; miss: number }> | null = null;
  /** skinned vertices by their dominant bone (built on first use), for the lowest point of a foot region */
  private byDominant?: Map<string, { mesh: THREE.SkinnedMesh; idx: number[] }[]>;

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
    for (const b of this.bones) this.refRelQ.set(b, relQuat(b, rootInv));
    this.bindFoot = { L: this.bindOf('L', rootInv), R: this.bindOf('R', rootInv) };
    for (const name of ['upperleg02.L', 'upperleg02.R', 'lowerleg02.L', 'lowerleg02.R']) {
      const bone = this.byName.get(name);
      const [m, parent] = [bone && this.bindMatrix(bone), bone && this.bindMatrix(bone.parent as THREE.Bone)];
      if (m && parent) this.bindLimb.set(bone!, new THREE.Quaternion().setFromRotationMatrix(parent.invert().multiply(m)));
    }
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

  /** A bone's matrix in the bind pose, relative to the model (its glTF inverse bind matrix; undefined: no skin has it). */
  private bindMatrix(b: THREE.Bone): THREE.Matrix4 | undefined {
    let m: THREE.Matrix4 | undefined;
    this.model.traverse((o) => {
      const { skeleton } = o as THREE.SkinnedMesh;
      const i = m || !skeleton ? -1 : skeleton.bones.indexOf(b);
      if (i >= 0) m = skeleton.boneInverses[i].clone().invert();
    });
    return m;
  }

  /** The foot and toe bones of one side in the bind pose. */
  private bindOf(side: 'L' | 'R', rootInv: THREE.Quaternion) {
    const model = relQuat(this.model, rootInv);
    const foot = this.byName.get(`foot.${side}`)!;
    const footM = this.bindMatrix(foot);
    if (!footM) throw new Error(`identity model: no skin is bound to foot.${side}`);
    const ankle = new THREE.Vector3().setFromMatrixPosition(footM);
    const rest = (bone: THREE.Bone, m: THREE.Matrix4): BindRest => ({
      bone,
      rel: model.clone().multiply(new THREE.Quaternion().setFromRotationMatrix(m)),
      at: new THREE.Vector3().setFromMatrixPosition(m).sub(ankle).applyQuaternion(model),
    });
    const toes: BindRest[] = [];
    for (const name of TOE_BONES(side)) {
      const toe = this.byName.get(name);
      const m = toe && this.bindMatrix(toe);
      if (m) toes.push(rest(toe, m));
    }
    return { foot: rest(foot, footM), toes };
  }

  private relPos(o: THREE.Object3D) {
    return this.rig.root.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
  }

  /**
   * Pose the model from the driver rig's current pose. Call after the rig has been posed for the frame. With a plan
   * sample of the `identity` drawer (locomotion 2.0.0) the legs follow the plan; without one, the legacy path.
   */
  apply(ik: IkRequest[] = [], sample?: PlanSample, geometry?: DrawerGeometry) {
    if (!sample || !geometry) return this.applyLegacy(ik);
    const rig = this.rig;
    rig.root.updateMatrixWorld(true);
    const rootQ = rig.root.getWorldQuaternion(new THREE.Quaternion());
    const rootInv = rootQ.clone().invert();
    this.rotations(rootInv, this.bindLimb);
    // pelvis: the model's hip centre (the two thigh heads) on the identity pelvis of the plan
    const root = this.byName.get('root')!;
    root.position.copy(this.refPos.get(root)!);
    this.model.updateMatrixWorld(true);
    const hips = ['L', 'R'].map((side) => this.byName.get(`upperleg01.${side}`)!.getWorldPosition(new THREE.Vector3()));
    const centre = new THREE.Vector3(sample.root[0] + sample.pelvis.offset[0], sample.root[1] + sample.pelvis.offset[1], sample.root[2] + sample.pelvis.offset[2]);
    const d = centre.sub(hips[0].add(hips[1]).multiplyScalar(0.5));
    const parentQ = root.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
    root.position.add(d.applyQuaternion(parentQ).divide(root.parent!.getWorldScale(new THREE.Vector3())));
    this.model.updateMatrixWorld(true);
    // legs: ankles on the plan's identity ankle targets, the foot at the sole orientation, the toes bent by β
    const legs = {} as NonNullable<SkinnedIdentity['legs']>;
    for (const side of ['L', 'R'] as const) {
      const f = sample.feet[side];
      const sole = new THREE.Quaternion(f.sole.quat[0], f.sole.quat[1], f.sole.quat[2], f.sole.quat[3]);
      const target = new THREE.Vector3(f.ankleTarget[0], f.ankleTarget[1], f.ankleTarget[2]);
      this.planLeg(side, f.ankleTarget, new THREE.Vector3(0, 0, 1).applyQuaternion(sole), rootQ);
      // in the bind pose the sole frame is the root frame, so the foot's wanted world rotation is sole · rel(foot, bind)
      const { foot, toes } = this.bindFoot[side];
      const achieved = foot.bone.getWorldPosition(new THREE.Vector3());
      legs[side] = { target, achieved, miss: achieved.distanceTo(target) };
      this.setWorld(foot.bone, sole.clone().multiply(foot.rel));
      // the toes: the bind pose turned by β about the MTP line of the plan's foot (ankle-relative, sole frame)
      const bend = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -f.toe);
      const mtp = new THREE.Vector3(0, geometry.foot.mtp[1] - geometry.foot.ankle, geometry.foot.mtp[0]);
      for (const toe of toes) {
        const head = toe.at.clone().sub(mtp).applyQuaternion(bend).add(mtp).applyQuaternion(sole).add(achieved);
        toe.bone.position.copy(toe.bone.parent!.worldToLocal(head));
        this.setWorld(toe.bone, sole.clone().multiply(bend).multiply(toe.rel));
      }
    }
    this.legs = legs;
    this.arms(ik, rootQ);
    this.carryProp();
  }

  /**
   * A bone's rest rotation relative to the root, as the current pose uses it for the sole frame: of the bind pose for the
   * foot and toe bones that follow a plan, of P0 for every other bone and under legacy.
   */
  restRel(name: string): THREE.Quaternion | undefined {
    const b = this.byName.get(name);
    if (!b) return undefined;
    const planned = this.legs && [this.bindFoot.L, this.bindFoot.R].flatMap((s) => [s.foot, ...s.toes]).find((r) => r.bone === b);
    return planned ? planned.rel : this.refRelQ.get(b);
  }

  /** Lowest world vertex (CPU-skinned, current pose) of the vertices bound mostly to one of `bones` (null: none). */
  lowest(bones: string[]): [number, number, number] | null {
    if (!this.byDominant) {
      this.byDominant = new Map();
      this.model.traverse((o) => {
        const m = o as THREE.SkinnedMesh;
        if (!m.isSkinnedMesh) return;
        const si = m.geometry.attributes.skinIndex;
        const sw = m.geometry.attributes.skinWeight;
        const per = new Map<string, number[]>();
        for (let i = 0; i < si.count; i++) {
          let best = -1;
          let w = -1;
          for (let c = 0; c < 4; c++)
            if (sw.getComponent(i, c) > w) {
              w = sw.getComponent(i, c);
              best = si.getComponent(i, c);
            }
          const name = m.skeleton.bones[best]?.name;
          if (name) (per.get(name) ?? per.set(name, []).get(name)!).push(i);
        }
        for (const [name, idx] of per) (this.byDominant!.get(name) ?? this.byDominant!.set(name, []).get(name)!).push({ mesh: m, idx });
      });
    }
    let low: [number, number, number] | null = null;
    const v = new THREE.Vector3();
    for (const name of bones) {
      const b = this.byName.get(name);
      for (const { mesh, idx } of (b && this.byDominant.get(b.name)) || []) {
        mesh.updateWorldMatrix(true, false);
        for (const i of idx) {
          mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld);
          if (!low || v.y < low[1]) low = [v.x, v.y, v.z];
        }
      }
    }
    return low;
  }

  /** Legacy 1.0.0 (frozen): the model's ankles where the procedural ankles are. */
  applyLegacy(ik: IkRequest[] = []) {
    this.legs = null;
    const rig = this.rig;
    rig.root.updateMatrixWorld(true);
    const rootQ = rig.root.getWorldQuaternion(new THREE.Quaternion());
    const rootInv = rootQ.clone().invert();
    // 1. rotations, parents first
    this.rotations(rootInv);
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
    // 4. arms with an active contact; 5. the held prop rides on the model's hand
    this.arms(ik, rootQ);
    this.carryProp();
  }

  /** Every mapped bone takes its driver joint's rotation delta (rel to the root); unmapped bones keep P0, or `rest`. */
  private rotations(rootInv: THREE.Quaternion, rest?: ReadonlyMap<THREE.Bone, THREE.Quaternion>) {
    for (const b of this.bones) {
      const d = this.drives.get(b);
      if (!d) {
        b.quaternion.copy(rest?.get(b) ?? this.refLocal.get(b)!);
        continue;
      }
      const delta = relQuat(d.src, rootInv, new THREE.Quaternion()).multiply(_q2.copy(d.restSrc).invert());
      const want = delta.multiply(d.refBone); // rel(bone) wanted
      this.desiredRel.set(b, want);
      const parentRel = relQuat(b.parent!, rootInv, new THREE.Quaternion());
      b.quaternion.copy(parentRel.invert().multiply(want));
      b.updateMatrixWorld(true);
    }
  }

  /** Arms with an active contact: index fingertip (or wrist) to the goal, hand orientation restored. */
  private arms(ik: IkRequest[], rootQ: THREE.Quaternion) {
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
  }

  /** The held prop rides on the model's hand. */
  private carryProp() {
    if (this.propK) {
      const wrist = this.byName.get(`wrist.${this.propK.side}`)!;
      const world = wrist.matrixWorld.clone().multiply(this.propK.k);
      const g = this.propK.group;
      g.matrixAutoUpdate = false;
      g.matrix.copy(g.parent!.matrixWorld.clone().invert().multiply(world));
      g.matrixWorldNeedsUpdate = true;
    }
  }

  /** Set a bone's world rotation (its parent's world matrix must be current). */
  private setWorld(b: THREE.Bone, world: THREE.Quaternion) {
    b.quaternion.copy(b.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
    b.updateMatrixWorld(true);
  }

  /** Move the held prop in its own frame (m), e.g. a fitted board along its normal (grip-fit.ts). */
  offsetProp(local: THREE.Vector3) {
    if (this.propK) this.propK.k.multiply(new THREE.Matrix4().makeTranslation(local.x, local.y, local.z));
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
   * One leg of the plan: the knee where the plan has it (kneeOf: bent towards `forward`, the way the foot points), the
   * ankle on its target. The shin turns about its own axis with the driver's shin, so the front of the knee faces the
   * way it bends.
   */
  private planLeg(side: 'L' | 'R', ankle: V3, forward: THREE.Vector3, rootQ: THREE.Quaternion) {
    const upper = this.byName.get(`upperleg01.${side}`)!;
    const mid = this.byName.get(`lowerleg01.${side}`)!;
    const end = this.byName.get(`foot.${side}`)!;
    const at = (b: THREE.Bone) => b.getWorldPosition(new THREE.Vector3());
    const [hip, knee] = [at(upper), at(mid)];
    const thigh = knee.sub(hip);
    const to = new THREE.Vector3(...kneeOf([hip.x, hip.y, hip.z], ankle, Math.atan2(forward.x, forward.z), thigh.length(), at(end).distanceTo(at(mid))));
    rotateTo(upper, thigh, to.sub(hip), 1);
    this.restore(`lowerleg01.${side}`, rootQ);
    const from = at(mid);
    rotateTo(mid, at(end).sub(from), new THREE.Vector3(...ankle).sub(from), 1);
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

/** Hide the procedural body (keep joints, lights and the held prop): the model draws the character. */
export function hideProcedural(root: THREE.Object3D, keep: THREE.Object3D[]) {
  const kept = new Set<THREE.Object3D>();
  for (const k of keep) k.traverse((o) => kept.add(o));
  root.traverse((o) => {
    if (kept.has(o)) return;
    if ((o as THREE.Mesh).isMesh || (o as THREE.Sprite).isSprite || (o as THREE.Line).isLine) o.visible = false;
  });
}
