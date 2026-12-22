/**
 * Character rig + controller (browser runtime).
 *
 * Rig: profiled body (src/engines/character/runtime/body.ts), articulated hands with real finger joints (hand.ts),
 * toe joints for foot roll, a head with lids/brows/jaw for restrained expressions, and a modular outfit
 * (outfits.ts) — all derived from CharacterDef so a character is identical in every shot.
 *
 * Animation is a deterministic function of shot time, layered per frame:
 *   idle (breath, weight shift) → actions (blended in/out over BLEND s) → locomotion (walk, turn-in-place
 *   stepping) → held-prop grip → arm IK to targets (press/operate/reach/point) → look-at → face.
 */
import * as THREE from 'three';
import type { CharacterAction, CharacterPlacement } from '../../../core/schema.js';
import type { CharacterDef } from '../characters.js';
import type { BuildContext } from '../../render/runtime/context.js';
import { evaluateLocomotion, angleLerp, headingTo } from '../locomotion.js';
import { clamp, fbm1, hashString, smoothstep } from '../../../core/math.js';
import { glowSprite, lightCone, setConeOpacity } from '../../render/runtime/atmosphere.js';
import { labelTexture } from '../../render/runtime/textures.js';
import { buildHand, GRIPS, type HandRig, type HandPose } from './hand.js';
import { tabletGrip, type TabletGrip } from '../interaction.js';
import { solveArm, type ArmChain } from './ik.js';
import { captureFeet, legsChanged, pinFeet, stanceLockWeight, steppingSegmentStart, type Captured, type Plants } from './contact.js';
import { SkinnedIdentity, hideProcedural } from './skinned.js';
import { applyFit, fitTabletGrip, gripProbe, proceduralSurface, skinnedSurface, type HandFit } from './grip-fit.js';
import { REACH_LEAN, reachLeanFactor, seatedLegs } from '../posture.js';
import { buildHair, buildHead, type Face } from './body.js';
import { dress, gear, headgear, shoe, type Tailor } from './outfits.js';
import * as C from './clips.js';
import { PROPORTIONS, girth, hipShare } from '../body-geometry.js';
import { JOINTS, type JointName, type Pose } from './clips.js';

const BLEND = 0.4;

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
  const contact = ctx.payload.contact ?? 1; // foot contact model (contact.ts)
  const actions = [...placement.actions].sort((a, b) => a.start - b.start);
  const targetOf = (ref: unknown): THREE.Vector3 | undefined => (ref === undefined ? undefined : ctx.anchor(ref as never));
  // seated posture: leg angles from the shared geometry (posture.ts), for this rig's proportions
  const sitAction = actions.find((a) => a.clip === 'sit' && a.target !== undefined);
  const seated = (() => {
    if (!sitAction) return null;
    const P = PROPORTIONS;
    const seat = targetOf(sitAction.target)!.y;
    const legs = seatedLegs({ hipHeight: (P.pelvis + P.hipY) * H, thigh: P.thigh * H, shin: P.shin * H, ankleHeight: P.ankle * H }, seat, H);
    return { ...legs, drop: P.pelvis + P.hipY - legs.hipY / H };
  })();
  const weightOf = (a: CharacterAction, t: number) => {
    if (t < a.start) return 0;
    const inW = smoothstep(a.start, a.start + BLEND, t);
    const outW = a.end !== undefined ? 1 - smoothstep(a.end - BLEND, a.end, t) : 1;
    return inW * outW;
  };

  /** Facing at time t: locomotion heading, turned toward action targets; smoothed over corners. */
  const facing = (t: number) => {
    const loco = evaluateLocomotion(envId, placement, t, castDef.gait);
    let heading = loco.heading;
    if (loco.walking) {
      // round path corners: average the travel direction over ±0.2 s
      let sx = 0;
      let sz = 0;
      for (const dt of [-0.2, -0.1, 0, 0.1, 0.2]) {
        const l = evaluateLocomotion(envId, placement, Math.max(0, t + dt), castDef.gait);
        sx += Math.sin(l.heading);
        sz += Math.cos(l.heading);
      }
      heading = Math.atan2(sx, sz);
    }
    for (const a of actions) {
      const w = weightOf(a, t);
      if (w <= 0 || a.clip === 'look' || a.clip === 'look-around' || a.clip === 'walk' || a.clip === 'sit') continue;
      const target = targetOf(a.target);
      if (target && !loco.walking) {
        const u = t - a.start;
        const turnTime = a.clip === 'turn' ? 1.1 : 0.8;
        heading = angleLerp(heading, headingTo([loco.position[0], 0, loco.position[2]], [target.x, 0, target.z]), w * smoothstep(0, turnTime, u));
      }
    }
    return { loco, heading };
  };

  /** Root motion and the locomotion layer at time t: walking, or stepping while turning in place. */
  const gaitAt = (t: number) => {
    const { loco, heading } = facing(t);
    const prev = facing(Math.max(0, t - 1 / 30)).heading;
    let dHeading = heading - prev;
    while (dHeading > Math.PI) dHeading -= Math.PI * 2;
    while (dHeading < -Math.PI) dHeading += Math.PI * 2;
    const turnRate = Math.abs(dHeading) * 30; // rad/s
    let stepping = 0; // how much the walk cycle owns the feet (0 = planted)
    let walk: { pose: C.Pose; phase: number } | null = null;
    if (loco.walking || loco.speed > 0) {
      stepping = clamp(loco.speed / 0.5);
      walk = { pose: C.walkClip(loco.phase, loco.speed, t, seed), phase: loco.phase };
    } else if (turnRate > 0.35) {
      stepping = clamp((turnRate - 0.35) / 1.5);
      walk = { pose: C.walkClip(Math.abs(heading) / 1.1, 0.35, t, seed), phase: Math.abs(heading) / 1.1 };
    }
    return { loco, heading, stepping, walk };
  };

  // contact model 3: stance-phase foot lock. A foot is locked to where the base stance put it when its flat-foot
  // phase began (walk cycle 0.09), ramping in from 0.06 and released, blended, from 0.42 to 0.48 (toe-off). The
  // foot already on the floor when stepping starts stays on its standing plant through its first stance. When
  // stepping stops, both feet settle from where they were to the standing pose in 0.5 s (a foot that has to move
  // more than 3 cm makes a lifted step). Plants are found by evaluating the stance at the moment they were made
  // (the animation is a pure function of time), so any frame renders the same without state; they are cached.
  const SETTLE = 0.5;
  const feetCache = new Map<string, Captured>();
  /** ankles of the base stance (idle + locomotion) at time t0 (poses the rig: call before the frame's own pose) */
  const stanceFeet = (t0: number): Captured => {
    const key = t0.toFixed(5);
    let f = feetCache.get(key);
    if (!f) {
      const g0 = gaitAt(t0);
      let stance0 = C.idleClip(t0, seed, 1);
      if (g0.walk) stance0 = C.blendPose(stance0, g0.walk.pose, g0.stepping);
      rig.root.position.set(g0.loco.position[0], g0.loco.position[1], g0.loco.position[2]);
      rig.root.rotation.y = g0.heading;
      applyPose(rig, stance0);
      f = captureFeet(rig.root, rig.joints);
      feetCache.set(key, f);
    }
    return f;
  };
  /** first time in [lo, hi] at which `pred` holds, given it holds at hi and not at lo (bisection) */
  const firstTime = (lo: number, hi: number, pred: (t: number) => boolean) => {
    for (let i = 0; i < 26; i++) {
      const mid = (lo + hi) / 2;
      if (pred(mid)) hi = mid;
      else lo = mid;
    }
    return hi;
  };
  const stepsCache = new Map<string, boolean>();
  const stepsAt = (t: number) => {
    const key = t.toFixed(6);
    let v = stepsCache.get(key);
    if (v === undefined) stepsCache.set(key, (v = !!gaitAt(t).walk));
    return v;
  };
  /** start of the stepping segment that contains t (within 3 s; a walk, a stop and a turn are separate segments) */
  const segmentStart = (t: number) => steppingSegmentStart(t, stepsAt);
  const footLock = (t: number, side: 'L' | 'R', phase: number): { plant: Captured['L']; w: number } | null => {
    const off = side === 'R' ? 0.5 : 0;
    const p = phase + off;
    const n = Math.floor(p);
    const x = p - n;
    // phase direction (turning back towards heading 0 runs the turn-step phase backwards)
    const before = gaitAt(Math.max(0, t - 1 / 60)).walk?.phase;
    const dir = before === undefined || phase >= before ? 1 : -1;
    const t0 = segmentStart(t);
    const pS = (gaitAt(t0).walk?.phase ?? phase) + off;
    const xS = pS - Math.floor(pS);
    if (Math.floor(pS) === n && (dir > 0 ? xS >= 0.09 && xS <= 0.6 : xS >= 0.09)) {
      // the first stance of this foot since stepping began: it stays on its standing plant until toe-off (a foot
      // starting late in its stance, the trailing foot of the first step, keeps it until 0.62)
      const w = dir < 0 ? smoothstep(0.06, 0.09, x) : xS > 0.42 ? 1 - smoothstep(0.55, 0.62, x) : 1 - smoothstep(0.42, 0.48, x);
      return w > 0 ? { plant: stanceFeet(t0)[side], w } : null;
    }
    const w = stanceLockWeight(x);
    if (w <= 0) return null;
    const entry = n + (dir > 0 ? 0.09 : 0.42) - off;
    const reached = (tt: number) => {
      const ph = gaitAt(tt).walk?.phase;
      return ph !== undefined && dir * ph >= dir * entry;
    };
    // the time the phase reached its entry value (before t, or just after it while ramping in)
    const te = reached(t) ? firstTime(Math.max(t0, t - 2), t, reached) : firstTime(t, t + 1, reached);
    return { plant: stanceFeet(te)[side], w };
  };
  /** the leading foot's first step from standing (stepping began before its flat phase): lift (m) */
  const firstStepLift = (t: number, side: 'L' | 'R', phase: number) => {
    const off = side === 'R' ? 0.5 : 0;
    const p = phase + off;
    const x = p - Math.floor(p);
    if (x >= 0.09) return 0;
    const pS = (gaitAt(segmentStart(t)).walk?.phase ?? phase) + off;
    if (Math.floor(pS) !== Math.floor(p) || pS - Math.floor(pS) > x) return 0;
    return 0.05 * Math.sin((Math.PI * x) / 0.09);
  };
  /** after stepping stops: where each foot was, and how far through the settle we are */
  const settleOf = (t: number): { u: number; from: Record<'L' | 'R', Captured['L']> } | null => {
    if (contact !== 3 || stepsAt(t)) return null;
    const lo = Math.max(0, t - SETTLE - 0.05);
    if (!stepsAt(lo)) return null;
    const tEnd = firstTime(lo, t, (tt) => !stepsAt(tt));
    const u = (t - tEnd) / SETTLE;
    if (u >= 1) return null;
    const last = tEnd - 1e-4;
    const g = gaitAt(last);
    const base = stanceFeet(last);
    const from = { L: base.L, R: base.R };
    for (const s of ['L', 'R'] as const) {
      const l = g.walk ? footLock(last, s, g.walk.phase) : null;
      if (l) from[s] = { ankle: base[s].ankle.clone().lerp(l.plant.ankle, l.w), quat: base[s].quat.clone().slerp(l.plant.quat, l.w) };
    }
    return { u, from };
  };

  ctx.onUpdate((t) => {
    const { loco, heading, stepping, walk } = gaitAt(t);

    let pose = C.idleClip(t, seed, 1);
    let lookTarget: THREE.Vector3 | undefined;
    let lookWeight = 0;
    let expr = C.EXPRESSIONS[placement.expression ?? 'neutral'];
    const ik: Array<{ side: 'L' | 'R'; point: THREE.Vector3; w: number; reachTip: boolean }> = [];
    // world reads of the posed body (shoulder, eyes): run after a pose probe of this frame, never on the previous
    // frame's rig (the M5 rule: the controller is a pure function of t; tests/character-purity.test.ts)
    const late: Array<() => void> = [];
    let lean = 0;
    // contact model 2 and 3: the base stance is the idle, under the actions (see the locomotion layer below)
    const idle = contact >= 2 ? C.clonePose(pose) : null;
    // contact model 3: kneel and crouch weights (root-compensated, feet held; see the contact pass)
    let kneelW = 0;
    let crouchW = 0;
    // feet that a clip deliberately takes off their plant (0..1 per foot): the kneeling leg, a squat on the toes
    const freed = { L: 0, R: 0 };

    for (const a of actions) {
      const w = weightOf(a, t);
      if (w <= 0) continue;
      const u = t - a.start;
      const target = targetOf(a.target);
      if (a.expression) expr = blendExpr(expr, C.EXPRESSIONS[a.expression], w);
      const want = (tg: THREE.Vector3 | undefined) => {
        if (tg) ((lookTarget = tg), (lookWeight = Math.max(lookWeight, w)));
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
          if (contact === 3) crouchW = Math.max(crouchW, w);
          else {
            freed.L = Math.max(freed.L, w);
            freed.R = Math.max(freed.R, w);
          }
          want(target);
          break;
        case 'kneel':
          pose = C.blendPose(pose, C.kneelClip(t), w);
          // a lunge: the left foot steps forward and the right knee goes down (both feet leave their plants; the
          // clip slides them there, it has no lifted step — docs/FOOT_CONTACT.md); contact model 3 keeps the
          // kneeling foot and moves the body (root motion), and the left foot makes a lifted step
          if (contact === 3) kneelW = Math.max(kneelW, w);
          else {
            freed.L = Math.max(freed.L, w);
            freed.R = Math.max(freed.R, w);
          }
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
            lookTarget = look;
            lookWeight = Math.max(lookWeight, w);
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
        const d = Math.hypot(target.x - loco.position[0], target.z - loco.position[2]);
        lean = Math.max(lean, w * reachLeanFactor(d, H) * REACH_LEAN.max); // posture.ts: shared with Blender and staging
      }
    }
    // locomotion: walking, or stepping while turning in place (gaitAt)
    if (walk) pose = C.blendPose(pose, walk.pose, stepping);
    // sitting is a state, not a transition: fully seated inside [start, end) (sitting down / standing up are not
    // animated; the validator says so when a sit starts or ends inside a shot)
    const sitW = seated && t >= sitAction!.start && (sitAction!.end === undefined || t < sitAction!.end) ? 1 : 0;
    if (seated) pose = C.seatedLayer(pose, seated, sitW);
    // contact model 2: the base stance (idle, locomotion, seat) puts the feet on the floor; no layer above it
    // (actions, reach lean) may move a planted foot (contact.ts)
    let stance: C.Pose | null = null;
    if (idle) {
      stance = walk ? C.blendPose(idle, walk.pose, stepping) : idle;
      if (seated) stance = C.seatedLayer(stance, seated, sitW);
    }
    // where the feet are expected on the floor (published for the foot-contact measurement): planted while not
    // stepping, unless a clip frees the foot; while stepping, the flat-foot part of each leg's stance phase
    const flatFoot = (ph: number) => {
      const x = ((ph % 1) + 1) % 1;
      return x >= 0.09 && x <= 0.42; // walkClip: foot flat between 0.15 and 0.7 of the stance (0–0.6 of the cycle)
    };
    // (contact model 3: the kneel's stepping foot is in the air between the plant and the kneel)
    const stepL = kneelW > 0.01 && kneelW < 0.99 ? 1 : 0;
    rig.root.userData.contact = {
      L: stepping < 0.5 ? freed.L < 0.5 && !stepL : !!walk && flatFoot(walk.phase),
      R: stepping < 0.5 ? freed.R < 0.5 : !!walk && flatFoot(walk.phase + 0.5),
    };
    if (lean > 0) {
      // seated, the lean comes from the spine alone (the thighs rest on the seat)
      pose.r.spine[0] += lean * (0.6 + 0.35 * sitW);
      pose.r.chest[0] += lean * 0.25;
      pose.r.hipL[0] -= lean * 0.35 * (1 - sitW);
      pose.r.hipR[0] -= lean * 0.35 * (1 - sitW);
      pose.back -= lean * 0.04 * (1 - sitW);
    }
    // held prop: grip and carrying posture unless a full-body clip owns the arm
    const fullBody = actions.some((a) => ['recoil', 'shield-eyes', 'listen', 'point', 'press', 'operate'].includes(a.clip) && weightOf(a, t) > 0.5);
    const held = rig.held;
    if (held) {
      const busy = actions.some((a) => ['examine', 'write'].includes(a.clip) && weightOf(a, t) > 0.01);
      if (held.hand === 'R') pose.handR = held.grip;
      else pose.handL = held.grip;
      if (held.kind === 'flashlight' && !fullBody && !busy) {
        const hold = C.clonePose(pose);
        hold.r.shoulderR = [-0.75 + fbm1(t * 0.9, 31) * 0.05, fbm1(t * 0.7, 32) * 0.06, -0.08];
        hold.r.elbowR = [-0.45, 0, 0];
        hold.r.wristR = [0.35 + fbm1(t * 0.8, 33) * 0.05, 0, 0];
        pose = hold;
      } else if ((held.kind === 'clipboard' || held.kind === 'tablet') && held.carry && !busy && !fullBody) {
        // carried at the side: the arm hangs nearly straight, slightly out, and barely swings
        pose.r.shoulderL = [pose.r.shoulderL[0] * 0.3, pose.r.shoulderL[1], 0.1];
        pose.r.elbowL = [-0.22, 0, 0];
        pose.r.wristL = [0, 0, 0];
      } else if ((held.kind === 'clipboard' || held.kind === 'tablet') && !busy && !fullBody) {
        pose.r.shoulderL = [-0.25, 0.1, 0.12];
        pose.r.elbowL = [-1.25, 0, 0];
        pose.r.wristL = [0.1, 1.3, 0]; // palm up
      } else if (!busy && !fullBody && (held.kind === 'scanner' || held.kind === 'sample-vial' || held.kind === 'wrench')) {
        pose.r.elbowR = [-0.75, 0, 0];
        pose.r.shoulderR = [-0.2, 0, -0.08];
      }
    }
    // pose probe for the late world reads: this frame's root and pose, before the look-at layer
    if (late.length) {
      rig.root.position.set(loco.position[0], loco.position[1], loco.position[2]);
      rig.root.rotation.y = heading;
      applyPose(rig, pose);
      rig.root.updateMatrixWorld(true);
      for (const read of late) read();
    }
    // look-at layer (chest, neck and head share the turn)
    if (lookTarget && lookWeight > 0) {
      rig.root.position.set(loco.position[0], loco.position[1], loco.position[2]);
      rig.root.rotation.y = heading;
      applyPose(rig, pose);
      rig.root.updateMatrixWorld(true);
      const headPos = rig.headWorld();
      const dx = lookTarget.x - headPos.x;
      const dz = lookTarget.z - headPos.z;
      const dy = lookTarget.y - headPos.y;
      let yaw = Math.atan2(dx, dz) - heading;
      while (yaw > Math.PI) yaw -= Math.PI * 2;
      while (yaw < -Math.PI) yaw += Math.PI * 2;
      yaw = clamp(yaw, -1.4, 1.4);
      const pitch = clamp(Math.atan2(dy, Math.hypot(dx, dz)), -0.9, 0.7);
      pose.r.chest[1] += yaw * 0.15 * lookWeight;
      pose.r.neck[1] += yaw * 0.35 * lookWeight;
      pose.r.head[1] = pose.r.head[1] * (1 - lookWeight) + yaw * 0.5 * lookWeight;
      pose.r.head[0] = pose.r.head[0] * (1 - lookWeight) - pitch * 0.7 * lookWeight;
      pose.r.neck[0] -= pitch * 0.25 * lookWeight;
    }
    rig.root.position.set(loco.position[0], loco.position[1], loco.position[2]);
    rig.root.rotation.y = heading;
    const planted = (1 - stepping) * (1 - sitW);
    if (contact === 3 && stance) {
      // locks and the settle are computed first: they pose the rig at their plant time
      const locks = walk && sitW === 0 ? { L: footLock(t, 'L', walk.phase), R: footLock(t, 'R', walk.phase) } : { L: null, R: null };
      const settle = sitW === 0 ? settleOf(t) : null;
      rig.root.position.set(loco.position[0], loco.position[1], loco.position[2]);
      rig.root.rotation.y = heading;
      applyPose(rig, stance);
      const now = captureFeet(rig.root, rig.joints);
      applyPose(rig, pose);
      if (kneelW > 0 || crouchW > 0) {
        // root motion: the body moves so the kneeling foot (kneel) or both feet on average (crouch) stay where they
        // were; the clip's own foot travel becomes the other foot's step
        const cur = captureFeet(rig.root, rig.joints);
        const d = (s: 'L' | 'R') => now[s].ankle.clone().sub(cur[s].ankle);
        const off = kneelW > 0 ? d('R') : d('L').add(d('R')).multiplyScalar(0.5);
        rig.root.position.x += off.x;
        rig.root.position.z += off.z;
        rig.root.updateMatrixWorld(true);
      }
      const posed = captureFeet(rig.root, rig.joints);
      const targets = {} as Plants;
      // model 3 publishes its own contact schedule: locked feet while stepping, the settle after it
      const contactNow = { ...(rig.root.userData.contact as { L: boolean; R: boolean }) };
      if (walk) contactNow.L = contactNow.R = false;
      const w = { L: 0, R: 0 };
      for (const s of ['L', 'R'] as const) {
        const lock = locks[s];
        if (settle) {
          const k = smoothstep(0, 1, settle.u);
          const from = settle.from[s];
          const lift = from.ankle.distanceTo(now[s].ankle) > 0.03 ? 0.06 * Math.sin(Math.PI * settle.u) : 0;
          targets[s] = {
            ankle: from.ankle
              .clone()
              .lerp(now[s].ankle, k)
              .setY(from.ankle.y + (now[s].ankle.y - from.ankle.y) * k + lift),
            quat: from.quat.clone().slerp(now[s].quat, k),
          };
          w[s] = 1;
          contactNow[s] = lift === 0;
        } else if (lock) {
          contactNow[s] = lock.w >= 0.999;
          const q = now[s].quat.clone().slerp(lock.plant.quat, lock.w);
          targets[s] = { ankle: now[s].ankle.clone().lerp(lock.plant.ankle, lock.w), quat: q };
          w[s] = Math.max(planted, lock.w);
        } else if (walk && sitW === 0 && firstStepLift(t, s, walk.phase) > 0) {
          const a = posed[s].ankle;
          targets[s] = { ankle: a.clone().setY(a.y + firstStepLift(t, s, walk.phase)) };
          w[s] = 1;
        } else if (kneelW > 0 || crouchW > 0) {
          // held horizontally, height and orientation from the clip (on the toes); the kneel's left foot steps
          const a = posed[s].ankle;
          const stepFoot = kneelW > 0 && s === 'L';
          const lift = stepFoot ? 0.08 * Math.sin(Math.PI * kneelW) : 0;
          targets[s] = { ankle: stepFoot ? a.clone().setY(a.y + lift) : new THREE.Vector3(now[s].ankle.x, a.y, now[s].ankle.z) };
          w[s] = 1;
        } else {
          targets[s] = now[s];
          w[s] = planted * (1 - freed[s]);
        }
      }
      pinFeet(rig.root, rig.joints, targets, w);
      rig.root.userData.contact = contactNow;
    } else if (stance && planted > 0 && legsChanged(stance, pose)) {
      applyPose(rig, stance);
      const plants = captureFeet(rig.root, rig.joints);
      applyPose(rig, pose);
      pinFeet(rig.root, rig.joints, plants, { L: planted * (1 - freed.L), R: planted * (1 - freed.R) });
    } else applyPose(rig, pose);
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
        solveArm(chain, wrist, clamp(r.w));
      }
    }
    skinned?.apply(ik.map((r) => ({ side: r.side, point: r.point, w: clamp(r.w), reachTip: r.reachTip })));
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
