/**
 * Character rig + controller (browser runtime).
 *
 * Rig: profiled body (src/engines/character/runtime/body.ts), articulated hands with real finger joints (hand.ts),
 * toe joints for foot roll, a head with lids/brows/jaw for restrained expressions, and a modular outfit
 * (outfits.ts) — all derived from CharacterDef so a character is identical in every shot.
 *
 * Animation is a deterministic function of shot time, layered per frame (docs/FOOT_CONTACT.md):
 *   idle (breath, weight shift) → actions (blended in/out) → walk cycle → seated layer → reach lean → held-prop grip
 *   → look-at → root, pelvis and legs → arm IK to targets (press/operate/reach/point) → face.
 *
 * Locomotion 2.0.0 (every production not pinned in src/core/locomotion-pin.ts): the contact-space plan built node-side
 * (character/gait, `payload.locomotion.plans`) owns the root, the pelvis and the feet; the walk cycle drives the upper
 * body only and the legs are solved to the plan's ankle targets (legs.ts). Legacy 1.0.0 (pinned productions): the
 * frozen root, facing and walk-cycle layer of legacy-controller.ts with the clip's own legs.
 */
import * as THREE from 'three';
import type { CharacterPlacement } from '../../../core/schema.js';
import type { CharacterDef } from '../characters.js';
import type { BuildContext } from '../../render/runtime/context.js';
import { clamp, fbm1, hashString, smoothstep } from '../../../core/math.js';
import { glowSprite, lightCone, setConeOpacity } from '../../render/runtime/atmosphere.js';
import { labelTexture } from '../../render/runtime/textures.js';
import { buildHand, GRIPS, type HandRig, type HandPose } from './hand.js';
import { tabletGrip, type TabletGrip } from '../interaction.js';
import { layArm, solveArm, type ArmChain } from './ik.js';
import { SkinnedIdentity, hideProcedural } from './skinned.js';
import { applyFit, fitTabletGrip, gripProbe, proceduralSurface, skinnedSurface, type HandFit } from './grip-fit.js';
import { REACH_LEAN, reachLeanFactor, seatedLegs } from '../posture.js';
import { gazeOver, gazeTurn } from '../gaze.js';
import { CastStage, type CastReads } from './cast-stage.js';
import { buildHair, buildHead, type Face } from './body.js';
import { dress, gear, headgear, shoe, type Tailor } from './outfits.js';
import * as C from './clips.js';
import { PROPORTIONS, girth, hipShare } from '../body-geometry.js';
import { JOINTS, type JointName, type Pose } from './clips.js';
import { LEGACY_LOCOMOTION_VERSION, LOCOMOTION_VERSION, proceduralGeometry, rootAt, sampleAt, type LegGeometry, type PlanSample, type V3 } from '../gait/index.js';
import { legacyContact, legacyGait, legacyWeightOf, type LegacyGait } from './legacy-controller.js';
import { solveLeg, type LegSolve } from './legs.js';

/** Proportions as fractions of height H (docs/VISUAL_BIBLE.md §7): character/body-geometry.ts, shared with the planner. */
export { PROPORTIONS };

interface Held {
  kind: string;
  group: THREE.Group;
  hand: 'L' | 'R';
  grip: HandPose;
  flashlight?: { light: THREE.SpotLight; cone: THREE.Mesh; lens: THREE.Mesh };
  screen?: THREE.MeshStandardMaterial;
  /** tablet / clipboard carried at the side (grip "carry") instead of read */
  carry?: boolean;
  /** the board of a tablet / clipboard (grip measurement and fit) */
  board?: THREE.Mesh;
  /** fitted finger and thumb rotations, shown whenever the hand shows `grip` (only when the spec names a grip) */
  fit?: HandFit;
}

export interface Rig {
  root: THREE.Group;
  joints: Record<JointName, THREE.Group>;
  hands: { L: HandRig; R: HandRig };
  arms: { L: ArmChain; R: ArmChain };
  face?: Face;
  held?: Held;
  H: number;
  pelvisY: number;
  headWorld(): THREE.Vector3;
  eyesWorld(): THREE.Vector3;
}

function makeTailorMat(ctx: BuildContext, def: CharacterDef) {
  return (key: string, color: string, kind: Parameters<Tailor['mat']>[2] = 'fabric'): THREE.Material => {
    const k = `${def.id}:${key}:${color}:${kind}`;
    switch (kind) {
      case 'fabric':
        return ctx.materials.surface('fabric', { color, key: `${def.id}-${key}`, repeat: [3, 3] });
      case 'coated':
        return ctx.materials.plain(k, { color, roughness: 0.6, metalness: 0.0 });
      case 'leather':
        return ctx.materials.plain(k, { color, roughness: 0.52, metalness: 0.0 });
      case 'rubber':
        return ctx.materials.plain(k, { color, roughness: 0.88, metalness: 0.0 });
      case 'metal':
        return ctx.materials.plain(k, { color, roughness: 0.32, metalness: 0.85 });
      case 'plastic':
        return ctx.materials.plain(k, { color, roughness: 0.38, metalness: 0.02 });
      case 'glass':
        return ctx.materials.plain(k, { color, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.28, depthWrite: false });
      case 'visor':
        return ctx.materials.plain(k, { color, roughness: 0.06, metalness: 0.92, envMapIntensity: 1.4 });
    }
  };
}

function buildRig(ctx: BuildContext, def: CharacterDef, holding: CharacterPlacement['holding'], grip: TabletGrip = 'read'): Rig {
  const H = def.height;
  const g = girth(def.build);
  const P = PROPORTIONS;
  const J = {} as Record<JointName, THREE.Group>;
  const mk = (name: JointName, parent: THREE.Object3D, pos: [number, number, number]) => {
    const j = new THREE.Group();
    j.name = name;
    j.position.set(pos[0] * H, pos[1] * H, pos[2] * H);
    parent.add(j);
    J[name] = j;
    return j;
  };
  const root = new THREE.Group();
  root.name = `character:${def.id}`;
  const pelvis = mk('pelvis', root, [0, P.pelvis, 0]);
  const spine = mk('spine', pelvis, [0, P.spine, 0]);
  const chest = mk('chest', spine, [0, P.chest, 0]);
  const neck = mk('neck', chest, [0, P.neck, 0]);
  const head = mk('head', neck, [0, P.head, 0]);
  const shoulderX = (0.1 + 0.022 * def.frame) * Math.sqrt(g);
  const hipX = hipShare(def.frame, def.build);
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const sh = mk(`shoulder${side}`, chest, [sx * shoulderX, P.shoulderY, -0.005]);
    const el = mk(`elbow${side}`, sh, [0, -P.upperArm, 0]);
    mk(`wrist${side}`, el, [0, -P.forearm, 0]);
    const hip = mk(`hip${side}`, pelvis, [sx * hipX, P.hipY, 0]);
    const kn = mk(`knee${side}`, hip, [0, -P.thigh, 0]);
    const an = mk(`ankle${side}`, kn, [0, -P.shin, 0]);
    mk(`toe${side}`, an, [0, -P.ankle + 0.01, 0.1]);
  }
  const tailor: Tailor = {
    ctx,
    def,
    H,
    g,
    J,
    upper: P.upperArm * H,
    fore: P.forearm * H,
    thigh: P.thigh * H,
    shin: P.shin * H,
    headR: 0.059 * H,
    mat: makeTailorMat(ctx, def),
  };
  const M = ctx.materials;
  const skin = M.plain(`skin-${def.id}`, { color: def.skin, roughness: 0.58 });
  const hairMat = M.plain(`hair-${def.id}`, { color: def.hair.color, roughness: 0.78 });
  const cover = headgear(tailor, head);
  let face: Face | undefined;
  let skullMesh: THREE.Mesh | undefined;
  if (!cover.coversFace) {
    const built = buildHead(
      head,
      H,
      skin,
      hairMat,
      M.plain('iris', { color: '#2a1d14', roughness: 0.2 }),
      M.plain('sclera', { color: '#b9ae9f', roughness: 0.35 }),
      M.plain(`lip-${def.id}`, { color: new THREE.Color(def.skin).multiplyScalar(0.78).getStyle(), roughness: 0.55 }),
    );
    face = built.face;
    skullMesh = built.skull;
    if (!cover.coversHair) buildHair(head, built.R, def.hair.style, hairMat);
  } else {
    // a dark silhouette of the head inside the tinted helmet, so the visor has depth
    const inner = new THREE.Mesh(new THREE.SphereGeometry(0.06 * H, 16, 12), M.plain('helmetInner', { color: '#0c0f11', roughness: 0.9 }));
    inner.position.y = 0.065 * H;
    head.add(inner);
    skullMesh = inner;
  }
  dress(tailor);
  for (const side of ['L', 'R'] as const) shoe(tailor, side, P.ankle * H);
  gear(tailor, head);

  // hands
  const gloveMat = def.outfit.gloves ? tailor.mat('gloves', def.outfit.gloves, def.outfit.base === 'biosuit' ? 'rubber' : 'leather') : skin;
  const nail = M.plain(`nail-${def.id}`, { color: new THREE.Color(def.skin).lerp(new THREE.Color('#e8d8cc'), 0.45).getStyle(), roughness: 0.35 });
  const hands = {} as Rig['hands'];
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const mount = new THREE.Group();
    mount.rotation.y = -sx * (Math.PI / 2);
    J[`wrist${side}`].add(mount);
    const hand = buildHand(H, sx as 1 | -1, gloveMat, !!def.outfit.gloves, nail);
    mount.add(hand.root);
    hands[side] = hand;
  }
  const held = buildHeld(ctx, tailor, hands, holding, grip);
  ctx.shadows(root);
  if (held?.flashlight) {
    held.flashlight.cone.castShadow = false;
    held.flashlight.lens.castShadow = false;
  }
  const arm = (side: 'L' | 'R'): ArmChain => ({ chest: J.chest, shoulder: J[`shoulder${side}`], elbow: J[`elbow${side}`], upper: tailor.upper, fore: tailor.fore, side: side === 'L' ? 1 : -1 });
  const v = new THREE.Vector3();
  return {
    root,
    joints: J,
    hands,
    arms: { L: arm('L'), R: arm('R') },
    face,
    held,
    H,
    pelvisY: P.pelvis * H,
    headWorld: () => (skullMesh ?? head).getWorldPosition(v.clone()),
    eyesWorld: () => head.localToWorld(new THREE.Vector3(0, 0.068 * H, 0.05 * H)),
  };
}

/** Props held in a hand. Mounted in the hand frame (fingers −Y, palm +Z, thumb on the side·X). */
function buildHeld(ctx: BuildContext, T: Tailor, hands: Rig['hands'], kind: CharacterPlacement['holding'], grip: TabletGrip = 'read'): Held | undefined {
  if (!kind || kind === 'none') return undefined;
  const M = ctx.materials;
  const H = T.H;
  const group = new THREE.Group();
  const palmZ = 0.03 * H;
  switch (kind) {
    case 'flashlight': {
      // barrel across the palm, lens on the thumb side (right hand: −X)
      group.position.set(0, -0.035 * H, palmZ);
      hands.R.root.add(group);
      // barrel held diagonally in the fist: lens out of the thumb side, angled toward the fingers, so with a
      // forward forearm and slight ulnar deviation the beam goes forward (right hand: thumb on −X)
      const axis = new THREE.Group();
      axis.rotation.z = 2.56;
      group.add(axis);
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.021, 0.24, 14), M.plain('flBody', { color: '#1c1c1c', metalness: 0.6, roughness: 0.35 }));
      axis.add(body);
      const head = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.021, 0.05, 16), M.plain('flBody', { color: '#1c1c1c', metalness: 0.6, roughness: 0.35 }));
      head.position.y = 0.135;
      axis.add(head);
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.025, 16), M.emissive('flLens', '#fff1d6', 6));
      lens.rotation.x = -Math.PI / 2;
      lens.position.y = 0.162;
      axis.add(lens);
      const light = new THREE.SpotLight('#fff0d8', 0, 18, 0.38, 0.55, 1.4);
      light.position.y = 0.165;
      light.target.position.set(0, 3, 0);
      light.castShadow = true;
      light.shadow.mapSize.setScalar(ctx.payload.quality.shadowMapSize / 2);
      light.shadow.bias = -0.0005;
      light.shadow.camera.near = 0.15;
      axis.add(light, light.target);
      const cone = lightCone(6, 1.2, '#fff0d8', 0.06);
      cone.rotation.x = Math.PI;
      cone.position.y = 0.165;
      axis.add(cone);
      const glow = glowSprite('#fff0d8', 0.25, 0.6);
      glow.position.y = 0.17;
      axis.add(glow);
      return { kind, group, hand: 'R', grip: GRIPS.hold, flashlight: { light, cone, lens } };
    }
    case 'clipboard':
    case 'tablet': {
      const w = kind === 'tablet' ? 0.25 : 0.23;
      const h = kind === 'tablet' ? 0.18 : 0.31;
      // read (legacy): flat on the palm; carry: hanging below the hand, the top edge pinched in the fingers, the
      // screen towards the thigh (the Blender adapter's carry, interaction.ts)
      if (grip === 'carry') group.position.set(0, -0.072 * H - h / 2, palmZ * 0.62);
      else group.position.set(0.04 * H, -0.07 * H, palmZ * 0.75);
      hands.L.root.add(group);
      const board = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.012), M.plain(kind, { color: kind === 'tablet' ? '#1e2124' : '#6b4a2e', roughness: kind === 'tablet' ? 0.35 : 0.7 }));
      board.position.z = 0.008;
      group.add(board);
      let screen: THREE.MeshStandardMaterial | undefined;
      if (kind === 'tablet') {
        const tex = labelTexture(256, 184, (c, W, Hh) => {
          c.fillStyle = '#04100a';
          c.fillRect(0, 0, W, Hh);
          c.strokeStyle = '#9dffb0';
          c.lineWidth = 2;
          c.beginPath();
          for (let x = 0; x < W; x += 4) c.lineTo(x, Hh * 0.55 + Math.sin(x * 0.09) * 18 * Math.sin(x * 0.013));
          c.stroke();
          c.fillStyle = '#9dffb0';
          c.font = '14px "JetBrains Mono", monospace';
          c.fillText('CH-2  14.2 kHz', 10, 22);
          c.fillText('LOG 03:12:44', 10, Hh - 12);
        });
        screen = new THREE.MeshStandardMaterial({ map: tex, emissive: new THREE.Color('#ffffff'), emissiveMap: tex, emissiveIntensity: 0.9, roughness: 0.2 });
        const s = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.88, h * 0.84), screen);
        s.position.z = 0.0145;
        group.add(s);
      } else {
        const paper = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.9, h * 0.85), M.plain('paper', { color: '#d9d2c3', roughness: 0.9 }));
        paper.position.set(0, -0.01, 0.0145);
        group.add(paper);
        const clip = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.025, 0.012), M.plain('clipMetal', { color: '#8d9093', metalness: 0.8, roughness: 0.3 }));
        clip.position.set(0, h / 2 - 0.02, 0.018);
        group.add(clip);
      }
      group.rotation.set(0, 0, 0);
      return { kind, group, hand: 'L', grip: grip === 'carry' ? GRIPS.edge : GRIPS.flat, screen, carry: grip === 'carry', board };
    }
    case 'sample-vial': {
      group.position.set(-0.018 * H, -0.085 * H, palmZ * 1.1);
      hands.R.root.add(group);
      const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.085, 12), M.plain('vialGlass', { color: '#d8e4e6', roughness: 0.05, transparent: true, opacity: 0.35 }));
      group.add(glass);
      const liquid = new THREE.Mesh(new THREE.CylinderGeometry(0.0078, 0.0078, 0.05, 12), M.emissive('vialLiquid', '#9dffb0', 0.35, '#3c6b4a'));
      liquid.position.y = -0.015;
      group.add(liquid);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.0105, 0.0105, 0.016, 12), M.plain('vialCap', { color: '#7a1f18', roughness: 0.5 }));
      cap.position.y = 0.05;
      group.add(cap);
      group.rotation.z = Math.PI / 2 - 0.3;
      return { kind, group, hand: 'R', grip: GRIPS.pinch };
    }
    case 'scanner':
    case 'wrench': {
      group.position.set(0, -0.035 * H, palmZ);
      hands.R.root.add(group);
      if (kind === 'scanner') {
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.035, 0.06), M.plain('scanner', { color: '#c8c2b0', roughness: 0.45 }));
        body.position.x = -0.02;
        group.add(body);
        const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 0.035), M.emissive('scannerScreen', '#9dffb0', 1.2, '#0b1a10'));
        scr.rotation.x = -Math.PI / 2;
        scr.position.set(-0.05, 0.018, 0);
        group.add(scr);
        const probe = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.08, 6), M.plain('probe', { color: '#2b2b2b', metalness: 0.6, roughness: 0.4 }));
        probe.rotation.z = Math.PI / 2;
        probe.position.x = -0.14;
        group.add(probe);
      } else {
        const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.012, 0.022), M.plain('wrench', { color: '#8d9093', metalness: 0.85, roughness: 0.32 }));
        shaft.position.x = -0.05;
        group.add(shaft);
        const jaw = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.009, 6, 12, Math.PI * 1.4), M.plain('wrench', { color: '#8d9093', metalness: 0.85, roughness: 0.32 }));
        jaw.position.x = -0.17;
        group.add(jaw);
      }
      return { kind, group, hand: 'R', grip: GRIPS.hold };
    }
  }
  return undefined;
}

/** Zero every joint and finger rotation: the rig's rest pose, the retargeting reference of a shared model. */
function restPose(rig: Rig) {
  for (const j of JOINTS) rig.joints[j].rotation.set(0, 0, 0);
  for (const side of ['L', 'R'] as const) {
    const h = rig.hands[side];
    for (const f of h.fingers) for (const o of [f.base, ...f.joints]) o.rotation.set(0, 0, 0);
    for (const t of h.thumb) t.rotation.set(0, 0, 0);
  }
  rig.root.updateMatrixWorld(true);
}

function applyPose(rig: Rig, pose: Pose) {
  for (const j of JOINTS) {
    const r = pose.r[j];
    rig.joints[j].rotation.set(r[0], r[1], r[2], 'YXZ');
  }
  rig.joints.pelvis.position.set(pose.side * rig.H, rig.pelvisY + (-pose.drop + pose.bob) * rig.H, -pose.back * rig.H);
  rig.hands.L.apply(pose.handL);
  rig.hands.R.apply(pose.handR);
  // a fitted grip replaces the preset wherever the hand shows the held prop's grip (the same array, not a blend)
  const held = rig.held;
  if (held?.fit && (held.hand === 'L' ? pose.handL : pose.handR) === held.grip) applyFit(rig.hands[held.hand], held.fit);
}

/** smootherstep(0, 1, x): the C1 walk weight of the plan controller */
function smoother(x: number) {
  const u = clamp(x);
  return u * u * u * (u * (u * 6 - 15) + 10);
}

const qPelvisClip = new THREE.Quaternion();
const qPelvisPlan = new THREE.Quaternion();
const qSpine = new THREE.Quaternion();
const ePlan = new THREE.Euler();
const vOffset = new THREE.Vector3();
const vHip = new THREE.Vector3();

/**
 * One frame's pose of the plan controller (locomotion 2.0.0): the clip pose for the upper body, the plan's pelvis
 * (hip centre, yaw and list relative to the heading; the clip's pelvis rotation moves to the spine so the upper body
 * keeps its world orientation) and the legs solved to the plan's ankle targets. The root must be set.
 */
function applyPlanPose(rig: Rig, pose: Pose, s: PlanSample, leg: LegGeometry): { L: LegSolve; R: LegSolve } {
  applyPose(rig, pose);
  const pelvis = rig.joints.pelvis;
  const spine = rig.joints.spine;
  qPelvisClip.copy(pelvis.quaternion);
  qPelvisPlan.setFromEuler(ePlan.set(0, s.pelvis.yaw, s.pelvis.list, 'YXZ'));
  qSpine.copy(qPelvisPlan).invert().multiply(qPelvisClip).multiply(spine.quaternion);
  spine.quaternion.copy(qSpine);
  pelvis.quaternion.copy(qPelvisPlan);
  // pelvis position: the hip centre (pelvis-local (0, hipY·H, 0)) lands on root + offset
  vOffset.set(s.pelvis.offset[0], s.pelvis.offset[1], s.pelvis.offset[2]).applyAxisAngle(THREE.Object3D.DEFAULT_UP, -s.heading);
  vHip.set(0, PROPORTIONS.hipY * rig.H, 0).applyQuaternion(qPelvisPlan);
  pelvis.position.copy(vOffset).sub(vHip);
  rig.root.updateMatrixWorld(true);
  const legs = {} as { L: LegSolve; R: LegSolve };
  for (const side of ['L', 'R'] as const) {
    const f = s.feet[side];
    legs[side] = solveLeg({ hip: rig.joints[`hip${side}`], knee: rig.joints[`knee${side}`], ankle: rig.joints[`ankle${side}`], toe: rig.joints[`toe${side}`] }, leg.thigh, leg.shin, {
      ankleTarget: f.ankleTarget,
      quat: f.sole.quat,
      toe: f.toe,
    });
  }
  return legs;
}

/** How far the chest, the neck and the head turn together towards a target, to either side (rad). */
const LOOK_YAW = 1.4;

const IK_CLIPS = new Set(['operate', 'press', 'reach', 'point', 'type']);

// ------------------------------------------------------------------ public: add character to scene
export function addCharacter(ctx: BuildContext, placement: CharacterPlacement) {
  const castDef = ctx.payload.cast[placement.cast];
  if (!castDef) throw new Error(`Cast member "${placement.cast}" not provided`);
  const rig = buildRig(ctx, castDef, placement.holding, tabletGrip('threejs', placement.grip));
  rig.root.userData.cast = placement.cast;
  ctx.scene.add(rig.root);
  // cinematic identity: the shared model draws the character, the procedural rig drives it (skinned.ts)
  let skinned: SkinnedIdentity | undefined;
  const model = ctx.models.get(placement.cast);
  if (model) {
    restPose(rig);
    skinned = new SkinnedIdentity(model, rig, rig.held ? { group: rig.held.group, side: rig.held.hand } : undefined);
    hideProcedural(rig.root, [model, ...(rig.held ? [rig.held.group] : [])]);
    rig.root.userData.model = 'cinematic';
    rig.root.userData.skinned = skinned;
  }
  // tablet / clipboard: fitted to the drawn hand when the spec names a grip (grip-fit.ts); measured in every case
  const held = rig.held;
  if (held?.board) {
    const board = held.board;
    const hand = rig.hands[held.hand];
    const grip = tabletGrip('threejs', placement.grip);
    const surface = skinned ? skinnedSurface(skinned.model, held.hand) : proceduralSurface(hand);
    if (placement.grip) {
      const res = fitTabletGrip({
        grip,
        hand,
        // read starts from the support preset; carry from nearly straight fingers (the board lies along them)
        start: grip === 'carry' ? [0.12, 0.1, 0.95, 0] : held.grip,
        surface,
        board,
        pose: () => {
          rig.root.updateMatrixWorld(true);
          skinned?.apply();
        },
        moveBoard: (dz) => {
          if (skinned) skinned.offsetProp(new THREE.Vector3(0, 0, dz));
          else held.group.position.z += dz;
        },
      });
      held.fit = res.fit;
      rig.root.userData.gripFit = { boardDz: res.boardDz, contacts: res.contacts, evaluations: res.evaluations };
    }
    const s = held.hand;
    rig.root.userData.gripProbe = gripProbe({
      grip,
      fitted: !!placement.grip,
      surface,
      board,
      arm: () =>
        (skinned ? [`upperarm01.${s}`, `lowerarm01.${s}`, `wrist.${s}`].map((n) => skinned!.bone(n)!) : [rig.joints[`shoulder${s}`], rig.joints[`elbow${s}`], rig.joints[`wrist${s}`]]).map((o) =>
          o.getWorldPosition(new THREE.Vector3()),
        ) as [THREE.Vector3, THREE.Vector3, THREE.Vector3],
      root: () => rig.root.getWorldPosition(new THREE.Vector3()),
    });
  }
  const H = rig.H;
  const seed = (hashString(placement.cast) % 997) / 7;
  const id = placement.cast;
  ctx.targets.set(id, () => rig.joints.chest.getWorldPosition(new THREE.Vector3()));
  ctx.targets.set(`${id}.head`, () => rig.headWorld());
  ctx.targets.set(`${id}.eyes`, () => rig.eyesWorld());
  ctx.targets.set(`${id}.hand`, () => rig.hands.R.root.localToWorld(new THREE.Vector3(0, -0.06 * H, 0.02 * H)));
  ctx.targets.set(`${id}.handL`, () => rig.hands.L.root.localToWorld(new THREE.Vector3(0, -0.06 * H, 0.02 * H)));
  ctx.targets.set(`${id}.feet`, () => rig.root.getWorldPosition(new THREE.Vector3()));
  if (rig.held) ctx.targets.set(`${id}.prop`, () => rig.held!.group.getWorldPosition(new THREE.Vector3()));
  const envId = ctx.envId;
  const actions = [...placement.actions].sort((a, b) => a.start - b.start);
  const targetOf = (ref: unknown): THREE.Vector3 | undefined => (ref === undefined ? undefined : ctx.anchor(ref as never));
  // locomotion: the contact-space plan 2.0.0 (one plan per character and shot, built node-side by planShot) or, for a
  // production pinned to legacy 1.0.0 (src/core/locomotion-pin.ts), the frozen legacy controller
  const loco = ctx.payload.locomotion;
  if (!loco) throw new Error('payload.locomotion missing (render/host buildPayload builds it)');
  const plan = loco.mode === 'plan' ? loco.plans[placement.cast] : undefined;
  if (loco.mode === 'plan' && !plan) throw new Error(`locomotion plan missing for cast "${placement.cast}"`);
  // legacy seated posture: leg angles from the shared geometry (posture.ts), for this rig's proportions (the plan has
  // the seat itself: the pelvis on it and a footprint for each foot)
  const sitAction = plan ? undefined : actions.find((a) => a.clip === 'sit' && a.target !== undefined);
  const seated = (() => {
    if (!sitAction) return null;
    const P = PROPORTIONS;
    const seat = targetOf(sitAction.target)!.y;
    const legs = seatedLegs({ hipHeight: (P.pelvis + P.hipY) * H, thigh: P.thigh * H, shin: P.shin * H, ankleHeight: P.ankle * H }, seat, H);
    return { ...legs, drop: P.pelvis + P.hipY - legs.hipY / H };
  })();
  const weightOf = legacyWeightOf;
  const legacyAt = plan ? null : legacyGait(envId, placement, castDef, actions, targetOf, seed);
  const footGeometry = plan ? plan.drawers.procedural.foot : proceduralGeometry({ height: H, frame: castDef.frame, build: castDef.build, outfitBase: castDef.outfit.base }).foot;
  rig.root.userData.locomotion = plan ? LOCOMOTION_VERSION : LEGACY_LOCOMOTION_VERSION;
  rig.root.userData.footGeometry = footGeometry;
  // the identity model's foot (what the foot-contact sampling measures on it, with userData.skinned)
  if (skinned) rig.root.userData.identityFoot = plan ? plan.drawers.identity.foot : footGeometry;
  // the plan rolls the foot it was given: with any other foot than the model's own, the drawn boot hovers and slides
  if (skinned && plan && plan.drawers.identity.foot.source !== 'measured')
    throw new Error(
      `${id}: the locomotion plan has no measured foot of the identity model that draws it (${plan.drawers.identity.foot.source}); measure the identity again (npm run fae -- characters measure)`,
    );

  // the shoulder over which each action looks behind (gaze.ts): from the plan and the target as the set was built, so it is
  // the same at any time of the shot
  const lookOver = new Map<CharacterPlacement['actions'][number], 1 | -1>();
  for (const a of plan ? actions : []) {
    if (a.target === undefined) continue;
    const other = typeof a.target === 'string' && a.target.startsWith('@') ? loco.plans[a.target.slice(1).split('.')[0]] : undefined;
    const fixed = other ? undefined : targetOf(a.target)!;
    lookOver.set(
      a,
      gazeOver(plan!, a, (t) => {
        if (fixed) return [fixed.x, fixed.z];
        const at = rootAt(other!, t).position;
        return [at[0], at[2]];
      }),
    );
  }

  /** Pose the character at t. `reads`: its targets on other characters (plan mode, cast-stage.ts). */
  const poseAt = (t: number, reads: CastReads) => {
    // the gait of this frame: root, heading, the walk cycle of the upper body (plan) or of the whole body (legacy)
    let rootPos: V3;
    let heading: number;
    let walk: { pose: C.Pose; phase: number } | null = null;
    let stepping = 0;
    let sample: PlanSample | null = null;
    let legacy: LegacyGait | null = null;
    if (plan) {
      sample = sampleAt(plan, t, 'procedural');
      rootPos = sample.root;
      heading = sample.heading;
      if (sample.speed > 0) {
        // C1 walk weight (the legacy clamp(speed / 0.5) has a kink): the clip drives the upper body only
        stepping = smoother(sample.speed / 0.5);
        // (its arm and chest sines pass zero at phase 0 and peak a quarter cycle later; the plan's phase is 0 at a left
        // heel strike, where the arm opposite the landing foot is furthest ahead and the chest turned against the pelvis)
        walk = { pose: C.walkClip(sample.cyclePhase + 0.25, sample.speed, t, seed), phase: sample.cyclePhase };
      }
    } else {
      legacy = legacyAt!(t);
      rootPos = legacy.loco.position;
      heading = legacy.heading;
      walk = legacy.walk;
      stepping = legacy.stepping;
    }

    let pose = C.idleClip(t, seed, 1);
    // what the head turns to, in the order the actions start
    const looks: Array<{ at: THREE.Vector3; w: number; over: 1 | -1 }> = [];
    let expr = C.EXPRESSIONS[placement.expression ?? 'neutral'];
    const ik: Array<{ side: 'L' | 'R'; point: THREE.Vector3; w: number; reachTip: boolean }> = [];
    // world reads of the posed body (shoulder, eyes): run after a pose probe of this frame, never on the previous
    // frame's rig (the M5 rule: the controller is a pure function of t; tests/character-purity.test.ts)
    const late: Array<() => void> = [];
    let lean = 0;
    // feet that a clip deliberately takes off their plant (0..1 per foot): the kneeling leg, a squat on the toes
    // (legacy published contact only; the plan schedules every foot)
    const freed = { L: 0, R: 0 };
    // how far the character sits: the plan's weight, which fades while it sits down and gets up; legacy: a state, fully
    // seated inside [start, end)
    const sitW = sample ? (sample.seat ?? 0) : seated && t >= sitAction!.start && (sitAction!.end === undefined || t < sitAction!.end) ? 1 : 0;

    for (const a of actions) {
      const w = weightOf(a, t);
      if (w <= 0) continue;
      const u = t - a.start;
      const target = reads.get(a.target as string) ?? targetOf(a.target);
      if (a.expression) expr = blendExpr(expr, C.EXPRESSIONS[a.expression], w);
      const want = (tg: THREE.Vector3 | undefined) => {
        if (tg) looks.push({ at: tg, w, over: lookOver.get(a) ?? 1 });
      };
      switch (a.clip) {
        case 'type':
          pose = C.blendPose(pose, C.typeClip(t), w);
          want(target);
          if (target) {
            ik.push({ side: 'L', point: target.clone().add(sideOffset(heading, 0.12)), w, reachTip: false });
            ik.push({ side: 'R', point: target.clone().add(sideOffset(heading, -0.12)), w, reachTip: false });
          }
          break;
        case 'operate':
          pose = C.blendPose(pose, C.operateClip(t, seed), w);
          want(target);
          if (target) {
            const jitter = (k: number) => new THREE.Vector3(fbm1(t * 0.6, k) * 0.05, Math.max(0, Math.sin(t * 2.3 + k)) ** 8 * -0.015, fbm1(t * 0.5, k + 1) * 0.03);
            ik.push({ side: 'L', point: target.clone().add(sideOffset(heading, 0.16)).add(jitter(seed)), w, reachTip: true });
            ik.push({
              side: 'R',
              point: target
                .clone()
                .add(sideOffset(heading, -0.14))
                .add(jitter(seed + 2.1)),
              w,
              reachTip: true,
            });
          }
          break;
        case 'press': {
          pose = C.blendPose(pose, C.pressClip(u), w);
          want(target);
          if (target) {
            // approach, press 1.5 cm in, hold, release
            const push = smoothstep(0.45, 0.65, u) * (1 - smoothstep(0.95, 1.2, u));
            const dir = facingVec(heading);
            ik.push({ side: 'R', point: target.clone().addScaledVector(dir, -0.05 + 0.065 * push), w, reachTip: true });
          }
          break;
        }
        case 'reach':
          pose = C.blendPose(pose, C.reachClip(), w * (a.intensity ?? 1));
          want(target);
          if (target) ik.push({ side: 'R', point: target, w: w * (a.intensity ?? 1), reachTip: true });
          break;
        case 'point':
          pose = C.blendPose(pose, C.pointClip(), w);
          want(target);
          if (target) {
            // aim along the line from the shoulder to the target, arm nearly straight (the shoulder of this frame's pose)
            const entry = { side: 'R' as const, point: new THREE.Vector3(), w, reachTip: false };
            ik.push(entry);
            late.push(() => {
              const sh = rig.joints.shoulderR.getWorldPosition(new THREE.Vector3());
              const dir = target.clone().sub(sh).normalize();
              entry.point.copy(sh.addScaledVector(dir, 0.62 * H * 0.98));
            });
          }
          break;
        case 'recoil':
          pose = C.blendPose(pose, C.recoilClip(u, t), w);
          expr = blendExpr(expr, C.EXPRESSIONS.fear, w);
          break;
        case 'startle':
          pose = C.blendPose(pose, C.startleClip(u, t), w);
          expr = blendExpr(expr, C.EXPRESSIONS.fear, w * 0.7);
          want(target);
          break;
        case 'stare':
          pose = C.blendPose(pose, C.stareClip(t), w);
          want(target);
          break;
        case 'crouch-inspect':
          pose = C.blendPose(pose, C.crouchClip(t), w);
          freed.L = Math.max(freed.L, w);
          freed.R = Math.max(freed.R, w);
          want(target);
          break;
        case 'kneel':
          // a lunge: the left foot steps forward and the right knee goes down. Legacy: both feet leave their plants
          // (the clip slides them there, it has no lifted step — docs/FOOT_CONTACT.md); the plan keeps the feet on
          // their footprints and the legs follow the plan pelvis (which carries the clip's drop)
          pose = C.blendPose(pose, C.kneelClip(t), w);
          freed.L = Math.max(freed.L, w);
          freed.R = Math.max(freed.R, w);
          want(target);
          break;
        case 'examine':
          pose = C.blendPose(pose, C.examineClip(t), w);
          expr = blendExpr(expr, C.EXPRESSIONS.focus, w);
          {
            // hold the object ~32 cm in front of the eyes (of this frame's pose), slightly low
            const right = { side: 'R' as const, point: new THREE.Vector3(), w, reachTip: false };
            const left = { side: 'L' as const, point: new THREE.Vector3(), w: w * 0.8, reachTip: false };
            const look = new THREE.Vector3();
            ik.push(right, left);
            late.push(() => {
              const p = rig
                .eyesWorld()
                .addScaledVector(facingVec(heading), 0.3)
                .add(new THREE.Vector3(0, -0.17, 0))
                .add(sideOffset(heading, -0.04));
              right.point.copy(p);
              left.point
                .copy(p)
                .add(new THREE.Vector3(0, -0.05, 0))
                .add(sideOffset(heading, 0.1));
              look.copy(p).add(new THREE.Vector3(0, 0.1, 0));
            });
            looks.push({ at: look, w, over: 1 });
          }
          break;
        case 'write':
          pose = C.blendPose(pose, C.writeClip(t), w);
          break;
        case 'listen':
          pose = C.blendPose(pose, C.listenClip(t), w);
          expr = blendExpr(expr, C.EXPRESSIONS.focus, w * 0.6);
          break;
        case 'shield-eyes':
          pose = C.blendPose(pose, C.shieldClip(t), w);
          want(target);
          break;
        case 'look-around':
          pose = C.blendPose(pose, C.lookAroundClip(u, seed), w);
          break;
        case 'look':
        case 'turn':
          want(target);
          break;
        default:
          break;
      }
      if (target && IK_CLIPS.has(a.clip)) {
        // lean in when the target is beyond comfortable reach
        // (from where the plan has the hips when it seats them behind the root)
        const [hx, hz] = sample ? [sample.pelvis.offset[0] * sitW, sample.pelvis.offset[2] * sitW] : [0, 0];
        const d = Math.hypot(target.x - rootPos[0] - hx, target.z - rootPos[2] - hz);
        lean = Math.max(lean, w * reachLeanFactor(d, H) * REACH_LEAN.max); // posture.ts: shared with Blender and staging
      }
    }
    // locomotion: the walk cycle (legacy: walking, or stepping while turning in place; plan: the upper body only)
    if (walk) pose = C.blendPose(pose, walk.pose, stepping);
    if (seated) pose = C.seatedLayer(pose, seated, sitW);
    else if (sitW) {
      // the seat holds the pelvis level: a clip's pelvis rotation (the idle's weight shift from foot to foot) belongs to
      // a body on its feet, and applyPlanPose would put it into the spine
      pose = C.clonePose(pose);
      const [px, py, pz] = pose.r.pelvis;
      pose.r.pelvis = [px * (1 - sitW), py * (1 - sitW), pz * (1 - sitW)];
    }
    // (sitting down and getting up, the trunk leans over the feet)
    lean += sample?.lean ?? 0;
    // where the feet are expected on the floor (published for the foot-contact measurement): the plan's schedule, or
    // the legacy clip phase
    rig.root.userData.contact = sample ? { L: sample.feet.L.phase !== 'swing', R: sample.feet.R.phase !== 'swing' } : legacyContact(legacy!, freed);
    if (lean > 0) {
      // seated, the lean comes from the spine alone (the thighs rest on the seat)
      pose.r.spine[0] += lean * (0.6 + 0.35 * sitW);
      pose.r.chest[0] += lean * 0.25;
      pose.r.hipL[0] -= lean * 0.35 * (1 - sitW);
      pose.r.hipR[0] -= lean * 0.35 * (1 - sitW);
      pose.back -= lean * 0.04 * (1 - sitW);
    }
    // held prop: grip and carrying posture unless a full-body clip owns the arm
    const held = rig.held;
    if (held) {
      const most = (clips: string[]) => Math.max(0, ...actions.filter((a) => clips.includes(a.clip)).map((a) => weightOf(a, t)));
      const [body, hands] = [most(['recoil', 'shield-eyes', 'listen', 'point', 'press', 'operate']), most(['examine', 'write'])];
      // how much of the arm is the prop's: the clip takes it over, and gives it back, by its weight (legacy 1.0.0: at once,
      // which moved the hand by up to 0.63 m in one frame)
      const carry = plan ? (1 - body) * (1 - hands) : body <= 0.5 && hands <= 0.01 ? 1 : 0;
      if (held.hand === 'R') pose.handR = held.grip;
      else pose.handL = held.grip;
      const lay = (joints: Partial<Record<JointName, V3>>) => {
        for (const [j, v] of Object.entries(joints) as Array<[JointName, V3]>) pose.r[j] = carry >= 1 ? v : (pose.r[j].map((x, i) => x + (v[i] - x) * carry) as V3);
      };
      if (carry > 0) {
        pose = C.clonePose(pose);
        if (held.kind === 'flashlight') {
          lay({
            shoulderR: [-0.75 + fbm1(t * 0.9, 31) * 0.05, fbm1(t * 0.7, 32) * 0.06, -0.08],
            elbowR: [-0.45, 0, 0],
            wristR: [0.35 + fbm1(t * 0.8, 33) * 0.05, 0, 0],
          });
        } else if ((held.kind === 'clipboard' || held.kind === 'tablet') && held.carry) {
          // carried at the side: the arm hangs nearly straight, slightly out, and barely swings
          lay({ shoulderL: [pose.r.shoulderL[0] * 0.3, pose.r.shoulderL[1], 0.1], elbowL: [-0.22, 0, 0], wristL: [0, 0, 0] });
        } else if (held.kind === 'clipboard' || held.kind === 'tablet') {
          lay({ shoulderL: [-0.25, 0.1, 0.12], elbowL: [-1.25, 0, 0], wristL: [0.1, 1.3, 0] }); // palm up
        } else if (held.kind === 'scanner' || held.kind === 'sample-vial' || held.kind === 'wrench') {
          lay({ elbowR: [-0.75, 0, 0], shoulderR: [-0.2, 0, -0.08] });
        }
      }
    }
    // one frame's full pose: root, joints and (plan) the pelvis and legs of the plan
    const pose3 = (p: C.Pose) => {
      rig.root.position.set(rootPos[0], rootPos[1], rootPos[2]);
      rig.root.rotation.y = heading;
      if (sample) return applyPlanPose(rig, p, sample, plan!.drawers.procedural.leg);
      applyPose(rig, p);
      return null;
    };
    // pose probe for the late world reads: this frame's root and pose, before the look-at layer
    if (late.length) {
      pose3(pose);
      rig.root.updateMatrixWorld(true);
      for (const read of late) read();
    }
    // look-at layer (chest, neck and head share the turn)
    if (looks.length) {
      pose3(pose);
      rig.root.updateMatrixWorld(true);
      const headPos = rig.headWorld();
      const from = (at: THREE.Vector3) => ({ yaw: Math.atan2(at.x - headPos.x, at.z - headPos.z) - heading, up: at.y - headPos.y, away: Math.hypot(at.x - headPos.x, at.z - headPos.z) });
      const turnHead = (yaw: number, pitch: number, w: number) => {
        pose.r.chest[1] += yaw * 0.15 * w;
        pose.r.neck[1] += yaw * 0.35 * w;
        pose.r.head[1] = pose.r.head[1] * (1 - w) + yaw * 0.5 * w;
        pose.r.head[0] = pose.r.head[0] * (1 - w) - pitch * 0.7 * w;
        pose.r.neck[0] -= pitch * 0.25 * w;
      };
      const pitchTo = (d: { up: number; away: number }) => clamp(Math.atan2(d.up, d.away), -0.9, 0.7);
      if (plan) {
        // of targets whose actions overlap, the later one takes the head over by its weight, as in Cycles (render_contract.py
        // intent); a target behind is looked at over one shoulder
        let [yaw, pitch, held] = [0, 0, 0];
        for (const l of looks) {
          const d = from(l.at);
          yaw += (gazeTurn(d.yaw, l.over, LOOK_YAW, d.away) - yaw) * l.w;
          pitch += (pitchTo(d) - pitch) * l.w;
          held += (1 - held) * l.w;
        }
        turnHead(yaw / held, pitch / held, held);
      } else {
        // legacy 1.0.0 (frozen): the last target, by the largest weight
        const d = from(looks[looks.length - 1].at);
        let yaw = d.yaw;
        while (yaw > Math.PI) yaw -= Math.PI * 2;
        while (yaw < -Math.PI) yaw += Math.PI * 2;
        turnHead(clamp(yaw, -LOOK_YAW, LOOK_YAW), pitchTo(d), Math.max(...looks.map((l) => l.w)));
      }
    }
    const legs = pose3(pose);
    rig.root.userData.legs = legs;
    rig.root.userData.footPlan = sample ? sample.feet : null;
    // arm IK post-pass (wrist targets derived from fingertip targets)
    if (ik.length) {
      rig.root.updateMatrixWorld(true);
      for (const r of ik) {
        const chain = rig.arms[r.side];
        let wrist = r.point;
        if (r.reachTip) {
          const sh = chain.shoulder.getWorldPosition(new THREE.Vector3());
          const dir = r.point.clone().sub(sh).normalize();
          wrist = r.point.clone().addScaledVector(dir, -rig.hands[r.side].reach * 0.92);
        }
        (plan ? layArm : solveArm)(chain, wrist, clamp(r.w));
      }
    }
    const ikReq = ik.map((r) => ({ side: r.side, point: r.point, w: clamp(r.w), reachTip: r.reachTip }));
    if (skinned) {
      const idSample = plan ? sampleAt(plan, t, 'identity') : null;
      if (plan && idSample) skinned.apply(ikReq, idSample, plan.drawers.identity);
      else skinned.applyLegacy(ikReq);
      // what the foot-contact sampling reads from the drawn (identity) body (render/runtime/feet.ts)
      rig.root.userData.identityPlan = idSample ? idSample.feet : null;
      rig.root.userData.identityLegs = skinned.legs;
    }
    // face: expression + blinks (deterministic, ~every 3–5 s)
    if (rig.face) {
      const blinkPhase = (t + fbm1(Math.floor(t / 4) + seed, 7) * 1.5) % 4;
      const blink = blinkPhase < 0.14 ? Math.sin((blinkPhase / 0.14) * Math.PI) : 0;
      applyFace(rig.face, expr, blink, rig.H);
    }
    if (held?.flashlight) {
      const on = ctx.controls.get(`${id}.flashlight`, 1);
      held.flashlight.light.intensity = on * 30;
      setConeOpacity(held.flashlight.cone, on * 0.05);
    }
    if (held?.screen) held.screen.emissiveIntensity = 0.9 * ctx.controls.get(`${id}.screen`, 1);
  };
  if (!plan)
    ctx.onUpdate((t) => poseAt(t, new Map())); // (legacy: a target on another character is read as it stands)
  else
    CastStage.of(ctx).add({
      cast: id,
      refs: (t) => actions.filter((a) => typeof a.target === 'string' && a.target.startsWith('@') && weightOf(a, t) > 0).map((a) => a.target as string),
      pose: poseAt,
      standing: (ref, t) => {
        const s = sampleAt(plan, t, 'procedural');
        rig.root.position.set(...s.root);
        rig.root.rotation.y = s.heading;
        applyPlanPose(rig, C.restPose(), s, plan.drawers.procedural.leg);
        return ctx.anchor(ref);
      },
    });
  return rig;
}

function blendExpr(a: C.Expression, b: C.Expression, w: number): C.Expression {
  return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w, a[3] + (b[3] - a[3]) * w];
}

function applyFace(f: Face, e: C.Expression, blink: number, H: number) {
  const R = 0.059 * H;
  const [raise, knit, lid, jaw] = e;
  for (const [b, s] of [
    [f.browL, 1],
    [f.browR, -1],
  ] as const) {
    b.position.y = R * (1.3 + 0.07 * raise - 0.03 * knit);
    b.position.x = s * R * (0.31 - 0.04 * knit);
    b.rotation.z = s * (-0.25 * raise + 0.22 * knit);
  }
  const close = clamp(lid + blink * (1 - lid));
  // lids hinge over the eye: −0.2 rad open … 1.45 rad closed
  f.lidL.rotation.x = -0.2 + close * 1.65;
  f.lidR.rotation.x = -0.2 + close * 1.65;
  f.jaw.rotation.x = jaw * 0.22;
}

function facingVec(h: number) {
  return new THREE.Vector3(Math.sin(h), 0, Math.cos(h));
}

/** Offset to the character's left (+) / right (−) for a heading. */
function sideOffset(h: number, d: number) {
  return new THREE.Vector3(Math.cos(h) * d, 0, -Math.sin(h) * d);
}
