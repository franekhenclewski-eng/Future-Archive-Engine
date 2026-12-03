/**
 * Character rig + procedural animation (browser runtime).
 *
 * Proportions are derived from CharacterDef.height with fixed ratios
 * (VISUAL_BIBLE.md §Characters) so the same character is identical in every
 * shot. Animation is a layered, deterministic function of shot time:
 *   base (idle) → actions (walk/type/reach/recoil/stare/crouch) → prop hold → look-at
 * Each action fades in/out over BLEND seconds to avoid pops.
 */
import * as THREE from 'three';
import type { CharacterPlacement } from '../../core/schema.js';
import type { CharacterDef } from '../characters.js';
import type { BuildContext } from '../../3d/runtime/context.js';
import { evaluateLocomotion, angleLerp, headingTo } from '../locomotion.js';
import { clamp, fbm1, smoothstep } from '../../core/math.js';
import { palette } from '../../core/style.js';
import { glowSprite, lightCone, setConeOpacity } from '../../3d/runtime/atmosphere.js';
import { labelTexture } from '../../3d/runtime/textures.js';

const BLEND = 0.4;

type JointName =
  | 'pelvis'
  | 'spine'
  | 'chest'
  | 'neck'
  | 'head'
  | 'shoulderL'
  | 'shoulderR'
  | 'elbowL'
  | 'elbowR'
  | 'wristL'
  | 'wristR'
  | 'hipL'
  | 'hipR'
  | 'kneeL'
  | 'kneeR'
  | 'ankleL'
  | 'ankleR';

const JOINTS: JointName[] = ['pelvis', 'spine', 'chest', 'neck', 'head', 'shoulderL', 'shoulderR', 'elbowL', 'elbowR', 'wristL', 'wristR', 'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR'];

interface Pose {
  r: Record<JointName, [number, number, number]>;
  drop: number; // pelvis lowering (m)
  back: number; // root displacement backwards (m, local)
  bob: number; // vertical bob (m)
}

function restPose(): Pose {
  const r = {} as Pose['r'];
  for (const j of JOINTS) r[j] = [0, 0, 0];
  r.shoulderL = [0.05, 0, 0.12];
  r.shoulderR = [0.05, 0, -0.12];
  r.elbowL = [-0.18, 0, 0];
  r.elbowR = [-0.18, 0, 0];
  return { r, drop: 0, back: 0, bob: 0 };
}

function blendPose(a: Pose, b: Pose, w: number): Pose {
  if (w <= 0) return a;
  const out = restPose();
  for (const j of JOINTS) {
    const x = a.r[j];
    const y = b.r[j];
    out.r[j] = [x[0] + (y[0] - x[0]) * w, x[1] + (y[1] - x[1]) * w, x[2] + (y[2] - x[2]) * w];
  }
  out.drop = a.drop + (b.drop - a.drop) * w;
  out.back = a.back + (b.back - a.back) * w;
  out.bob = a.bob + (b.bob - a.bob) * w;
  return out;
}

function clonePose(p: Pose): Pose {
  return blendPose(p, p, 1);
}

// ------------------------------------------------------------------ clips
function idleClip(t: number, seed: number): Pose {
  const p = restPose();
  const breath = Math.sin(t * 1.7 + seed) * 0.018;
  p.r.chest[0] = -breath;
  p.r.spine[2] = Math.sin(t * 0.45 + seed) * 0.012;
  p.r.pelvis[2] = -Math.sin(t * 0.45 + seed) * 0.012;
  p.r.head[1] = fbm1(t * 0.3, seed + 4) * 0.12;
  p.r.head[0] = fbm1(t * 0.25, seed + 9) * 0.05;
  p.r.shoulderL[0] += breath * 0.5;
  p.r.shoulderR[0] += breath * 0.5;
  return p;
}

function walkClip(phase: number, speed: number, t: number): Pose {
  const p = restPose();
  const s = clamp(speed / 1.0, 0, 1.3);
  const a = Math.PI * 2 * phase;
  const flexL = 0.42 * s * Math.sin(a);
  const flexR = -flexL;
  p.r.hipL[0] = -flexL;
  p.r.hipR[0] = -flexR;
  p.r.kneeL[0] = 0.08 + 0.7 * s * Math.pow(Math.max(0, Math.cos(a)), 1.5);
  p.r.kneeR[0] = 0.08 + 0.7 * s * Math.pow(Math.max(0, -Math.cos(a)), 1.5);
  p.r.ankleL[0] = -p.r.kneeL[0] * 0.35 + flexL * 0.25;
  p.r.ankleR[0] = -p.r.kneeR[0] * 0.35 + flexR * 0.25;
  p.bob = 0.018 * s * Math.cos(2 * a);
  p.r.shoulderL[0] = 0.32 * s * Math.sin(a);
  p.r.shoulderR[0] = -0.32 * s * Math.sin(a);
  p.r.elbowL[0] = -0.25 - 0.2 * s * Math.max(0, -Math.sin(a));
  p.r.elbowR[0] = -0.25 - 0.2 * s * Math.max(0, Math.sin(a));
  p.r.spine[0] = 0.05 * s;
  p.r.spine[1] = 0.06 * s * Math.sin(a);
  p.r.pelvis[1] = -0.08 * s * Math.sin(a);
  p.r.pelvis[2] = 0.03 * s * Math.cos(a);
  p.r.head[1] = -0.04 * s * Math.sin(a) + fbm1(t * 0.4, 3) * 0.05;
  return p;
}

function typeClip(t: number): Pose {
  const p = restPose();
  p.r.spine[0] = 0.14;
  p.r.shoulderL = [-0.72, 0, -0.1];
  p.r.shoulderR = [-0.72, 0, 0.1];
  p.r.elbowL = [-1.15 + fbm1(t * 7, 1) * 0.06, 0, 0];
  p.r.elbowR = [-1.15 + fbm1(t * 7.6, 2) * 0.06, 0, 0];
  p.r.wristL = [0.25 + Math.max(0, fbm1(t * 11, 5)) * 0.2, 0, 0];
  p.r.wristR = [0.25 + Math.max(0, fbm1(t * 12, 6)) * 0.2, 0, 0];
  p.r.head[0] = 0.22;
  return p;
}

function reachClip(): Pose {
  const p = restPose();
  p.r.spine[0] = 0.12;
  p.r.shoulderR = [-1.25, 0, 0.05];
  p.r.elbowR = [-0.25, 0, 0];
  p.r.wristR = [0.15, 0, 0];
  p.r.shoulderL = [0.1, 0, 0.15];
  return p;
}

function recoilClip(u: number, t: number): Pose {
  // u = seconds since action start
  const k = smoothstep(0, 0.35, u);
  const p = restPose();
  const tremble = fbm1(t * 14, 21) * 0.04;
  p.back = 0.35 * k;
  p.drop = 0.12 * k;
  p.r.kneeL[0] = 0.5 * k;
  p.r.kneeR[0] = 0.5 * k;
  p.r.hipL[0] = -0.35 * k;
  p.r.hipR[0] = -0.25 * k;
  p.r.spine[0] = -0.12 * k;
  p.r.shoulderL = [-2.0 * k, 0, -0.35 * k];
  p.r.shoulderR = [-2.1 * k, 0, 0.35 * k];
  p.r.elbowL = [-1.9 * k + tremble, 0, 0];
  p.r.elbowR = [-1.8 * k - tremble, 0, 0];
  p.r.head = [0.25 * k, 0.45 * k, 0];
  return p;
}

function stareClip(t: number): Pose {
  const p = restPose();
  p.r.chest[0] = -Math.sin(t * 2.4) * 0.025; // heavier breathing
  p.r.shoulderL = [-0.12, 0, 0.08];
  p.r.shoulderR = [-0.12, 0, -0.08];
  p.r.elbowL = [-0.35, 0, 0];
  p.r.elbowR = [-0.35, 0, 0];
  p.r.spine[0] = -0.04;
  return p;
}

function crouchClip(t: number): Pose {
  const p = restPose();
  p.drop = 0.42;
  p.r.hipL[0] = -1.35;
  p.r.hipR[0] = -1.05;
  p.r.kneeL[0] = 2.1;
  p.r.kneeR[0] = 1.7;
  p.r.ankleL[0] = -0.7;
  p.r.ankleR[0] = -0.55;
  p.r.spine[0] = 0.4;
  p.r.shoulderR = [-0.95 + fbm1(t * 0.7, 8) * 0.08, 0, 0.1];
  p.r.elbowR = [-0.5, 0, 0];
  p.r.shoulderL = [-0.4, 0, 0.2];
  p.r.elbowL = [-1.2, 0, 0];
  return p;
}

// ------------------------------------------------------------------ rig construction
interface Rig {
  root: THREE.Group;
  joints: Record<JointName, THREE.Group>;
  flashlight?: { group: THREE.Group; light: THREE.SpotLight; cone: THREE.Mesh; lens: THREE.Mesh };
  headWorld(): THREE.Vector3;
  eyesWorld(): THREE.Vector3;
  pelvisY: number;
}

function fabric(ctx: BuildContext, color: string, key: string) {
  return ctx.materials.surface('fabric', { color, key, repeat: [3, 3] });
}

function buildRig(ctx: BuildContext, def: CharacterDef, holding: CharacterPlacement['holding']): Rig {
  const H = def.height;
  const g = 1 + def.build * 0.18; // girth multiplier
  const M = ctx.materials;
  const coat = fabric(ctx, def.outfit.coat, `coat-${def.id}`);
  const trim = M.plain(`trim-${def.id}`, { color: def.outfit.coatTrim, roughness: 0.55, metalness: 0.0 });
  const trousers = fabric(ctx, def.outfit.trousers, `trousers-${def.id}`);
  const boots = M.plain(`boots-${def.id}`, { color: def.outfit.boots, roughness: 0.55 });
  const gloves = M.plain(`gloves-${def.id}`, { color: def.outfit.gloves, roughness: 0.7 });
  const skin = M.plain(`skin-${def.id}`, { color: def.skin, roughness: 0.62 });
  const hairMat = M.plain(`hair-${def.id}`, { color: def.hair.color, roughness: 0.75 });
  const dark = M.plain('eye', { color: '#24170f', roughness: 0.25 });

  const J = {} as Record<JointName, THREE.Group>;
  const mk = (name: JointName, parent: THREE.Object3D, pos: [number, number, number]) => {
    const j = new THREE.Group();
    j.name = name;
    j.position.set(...pos);
    parent.add(j);
    J[name] = j;
    return j;
  };
  const capsule = (r: number, len: number, mat: THREE.Material, parent: THREE.Object3D, dir = -1) => {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.001, len - 2 * r), 6, 14), mat);
    m.position.y = (dir * len) / 2;
    parent.add(m);
    return m;
  };

  const root = new THREE.Group();
  const pelvisY = 0.52 * H;
  const pelvis = mk('pelvis', root, [0, pelvisY, 0]);
  const spine = mk('spine', pelvis, [0, 0.02 * H, 0]);
  const chest = mk('chest', spine, [0, 0.15 * H, 0]);
  const neck = mk('neck', chest, [0, 0.145 * H, 0]);
  const head = mk('head', neck, [0, 0.04 * H, 0]);

  // torso: parka shell (lathe), flattened front-to-back
  // Parka silhouette: slight hip flare, cinched waist, full chest, sloped shoulders.
  const prof: Array<[number, number]> = [
    [0.0, -0.1],
    [0.112, -0.1],
    [0.116, -0.05],
    [0.104, 0.04],
    [0.108, 0.12],
    [0.116, 0.2],
    [0.112, 0.255],
    [0.088, 0.29],
    [0.05, 0.308],
    [0.0, 0.312],
  ];
  const torsoGeo = new THREE.LatheGeometry(
    prof.map(([r, y]) => new THREE.Vector2(r * H * (y < 0.27 ? g : 1), y * H)),
    28,
  );
  const torso = new THREE.Mesh(torsoGeo, coat);
  torso.scale.z = 0.72;
  spine.add(torso);
  // coat skirt from pelvis down
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.114 * H * g, 0.12 * H * g, 0.085 * H, 28, 1, true), coat);
  skirt.scale.z = 0.76;
  skirt.position.y = -0.06 * H;
  (skirt.material as THREE.Material).side = THREE.DoubleSide;
  pelvis.add(skirt);
  // reflective trim band & zip
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.113 * H * g, 0.0035 * H, 6, 40), trim);
  band.rotation.x = Math.PI / 2;
  band.scale.y = 0.72;
  band.position.y = 0.17 * H;
  spine.add(band);
  const zip = new THREE.Mesh(new THREE.BoxGeometry(0.008 * H, 0.33 * H, 0.004 * H), M.plain('zip', { color: '#1d1d1d', metalness: 0.6, roughness: 0.4 }));
  zip.position.set(0, 0.09 * H, 0.087 * H * g);
  spine.add(zip);
  // hood collar
  // pockets and shoulder yoke break up the silhouette (no toy-like smooth tubes)
  const seam = M.plain(`seam-${def.id}`, { color: new THREE.Color(def.outfit.coat).multiplyScalar(0.62).getStyle(), roughness: 0.9 });
  for (const s of [-1, 1]) {
    const lower = new THREE.Mesh(new THREE.BoxGeometry(0.075 * H, 0.07 * H, 0.012 * H), coat);
    lower.position.set(s * 0.06 * H * g, 0.005 * H, 0.08 * H * g);
    lower.rotation.y = s * 0.35;
    spine.add(lower);
    const flap = new THREE.Mesh(new THREE.BoxGeometry(0.077 * H, 0.016 * H, 0.016 * H), seam);
    flap.position.set(s * 0.06 * H * g, 0.04 * H, 0.081 * H * g);
    flap.rotation.y = s * 0.35;
    spine.add(flap);
  }
  const yoke = new THREE.Mesh(new THREE.TorusGeometry(0.1 * H * g, 0.005 * H, 6, 36, Math.PI), seam);
  yoke.rotation.set(Math.PI / 2, 0, 0);
  yoke.scale.y = 0.72;
  yoke.position.y = 0.255 * H;
  spine.add(yoke);
  // hood folded down behind the neck: thick, open at the front
  const hood = new THREE.Mesh(new THREE.TorusGeometry(0.056 * H, 0.03 * H, 12, 28, Math.PI * 1.35), coat);
  hood.rotation.set(Math.PI / 2, 0, Math.PI / 2 + Math.PI * 0.175 + Math.PI);
  hood.scale.set(1.0, 1.15, 0.8);
  hood.position.set(0, 0.14 * H, -0.022 * H);
  chest.add(hood);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.04 * H, 0.05 * H, 0.04 * H, 20, 1, true), coat);
  collar.position.set(0, 0.15 * H, 0.004 * H);
  chest.add(collar);
  if (def.accessories.includes('scarf')) {
    const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.045 * H, 0.016 * H, 8, 20), M.plain(`scarf-${def.id}`, { color: '#6d2a20', roughness: 0.9 }));
    scarf.rotation.x = Math.PI / 2;
    scarf.position.set(0, 0.15 * H, 0.005 * H);
    chest.add(scarf);
  }
  if (def.accessories.includes('badge')) {
    const badgeTex = labelTexture(128, 160, (c, w, h) => {
      c.fillStyle = '#e8e4d8';
      c.fillRect(0, 0, w, h);
      c.fillStyle = '#7a1f18';
      c.fillRect(0, 0, w, 34);
      c.fillStyle = '#e8e4d8';
      c.font = 'bold 20px "JetBrains Mono", monospace';
      c.fillText('MERIDIAN', 12, 24);
      c.fillStyle = '#555';
      c.fillRect(20, 50, 88, 70);
      c.fillStyle = '#222';
      c.font = '16px "JetBrains Mono", monospace';
      c.fillText('RECOVERY', 22, 146);
    });
    const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.035 * H, 0.044 * H), new THREE.MeshStandardMaterial({ map: badgeTex, roughness: 0.4 }));
    badge.position.set(0.05 * H, 0.17 * H, 0.083 * H * g + 0.003);
    chest.add(badge);
  }

  // head
  const headR = 0.059 * H;
  const skull = new THREE.Mesh(new THREE.SphereGeometry(headR, 32, 24), skin);
  skull.scale.set(0.9, 1.12, 1.0);
  skull.position.y = headR * 1.05;
  head.add(skull);
  const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.022 * H, 0.026 * H, 0.06 * H, 14), skin);
  neckMesh.position.y = -0.005 * H;
  head.add(neckMesh);
  const face = new THREE.Group();
  face.position.set(0, headR * 1.0, headR * 0.86);
  head.add(face);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(headR * 0.13, headR * 0.32, 10), skin);
  nose.rotation.x = Math.PI / 2 + 0.25;
  nose.position.set(0, -headR * 0.05, headR * 0.12);
  face.add(nose);
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(headR * 0.07, 10, 8), dark);
    eye.position.set(s * headR * 0.33, headR * 0.16, -headR * 0.03);
    face.add(eye);
    const brow = new THREE.Mesh(new THREE.BoxGeometry(headR * 0.26, headR * 0.035, headR * 0.04), hairMat);
    brow.position.set(s * headR * 0.33, headR * 0.33, 0);
    brow.rotation.z = -s * 0.08;
    face.add(brow);
    const ear = new THREE.Mesh(new THREE.SphereGeometry(headR * 0.2, 10, 8), skin);
    ear.scale.set(0.45, 1, 0.8);
    ear.position.set(s * headR * 0.9, headR * 1.0, 0);
    head.add(ear);
  }
  // hair
  const cap = new THREE.Mesh(new THREE.SphereGeometry(headR * 1.035, 28, 16, 0, Math.PI * 2, 0, Math.PI * 0.46), hairMat);
  cap.scale.set(0.93, 1.13, 1.02);
  cap.position.set(0, headR * 1.08, -headR * 0.04);
  cap.rotation.x = -0.5;
  head.add(cap);
  if (def.hair.style === 'bun') {
    const bun = new THREE.Mesh(new THREE.SphereGeometry(headR * 0.38, 14, 10), hairMat);
    bun.position.set(0, headR * 1.65, -headR * 0.75);
    head.add(bun);
  }
  if (def.accessories.includes('goggles')) {
    const strap = new THREE.Mesh(new THREE.TorusGeometry(headR * 0.98, headR * 0.06, 6, 30), M.plain('strap', { color: '#1a1a1a', roughness: 0.6 }));
    strap.rotation.x = Math.PI / 2 - 0.35;
    strap.scale.set(0.93, 1.03, 1);
    strap.position.y = headR * 1.55;
    head.add(strap);
    for (const s of [-1, 1]) {
      // goggles pushed up on the forehead (not over the eyes): smaller, rimmed, smoky lens
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(headR * 0.2, headR * 0.22, headR * 0.12, 16), M.plain('goggleLens', { color: '#6b6250', roughness: 0.12, metalness: 0.35 }));
      lens.rotation.x = Math.PI / 2 - 0.95;
      lens.position.set(s * headR * 0.29, headR * 1.9, headR * 0.6);
      head.add(lens);
    }
  }
  if (def.accessories.includes('headlamp')) {
    const strap = new THREE.Mesh(new THREE.TorusGeometry(headR * 0.98, headR * 0.05, 6, 30), M.plain('strap', { color: '#1a1a1a', roughness: 0.6 }));
    strap.rotation.x = Math.PI / 2;
    strap.scale.set(0.93, 1.03, 1);
    strap.position.y = headR * 1.35;
    head.add(strap);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(headR * 0.4, headR * 0.28, headR * 0.2), M.plain('lampBody', { color: '#2b2b2b' }));
    lamp.position.set(0, headR * 1.38, headR * 0.92);
    head.add(lamp);
  }

  // arms
  const shoulderW = 0.112 * H * g;
  const upperLen = 0.175 * H;
  const foreLen = 0.155 * H;
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const sh = mk(`shoulder${side}`, chest, [sx * shoulderW, 0.125 * H, 0]);
    const puff = new THREE.Mesh(new THREE.SphereGeometry(0.034 * H * g, 14, 10), coat);
    puff.position.y = -0.012 * H;
    sh.add(puff);
    capsule(0.03 * H * g, upperLen, coat, sh);
    const el = mk(`elbow${side}`, sh, [0, -upperLen, 0]);
    capsule(0.026 * H * g, foreLen, coat, el);
    const cuff = new THREE.Mesh(new THREE.TorusGeometry(0.024 * H * g, 0.0045 * H, 6, 16), M.plain(`cuff-${def.id}`, { color: '#1e1f20', roughness: 0.8 }));
    cuff.rotation.x = Math.PI / 2;
    cuff.position.y = -foreLen * 0.88;
    el.add(cuff);
    const wr = mk(`wrist${side}`, el, [0, -foreLen, 0]);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.03 * H, 12, 10), gloves);
    hand.scale.set(0.8, 1.25, 0.6);
    hand.position.y = -0.03 * H;
    wr.add(hand);
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.009 * H, 0.02 * H, 4, 8), gloves);
    thumb.position.set(-sx * 0.018 * H, -0.02 * H, 0.012 * H);
    thumb.rotation.z = sx * 0.5;
    wr.add(thumb);
  }
  // legs
  const thighLen = 0.245 * H;
  const shinLen = 0.245 * H;
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const hip = mk(`hip${side}`, pelvis, [sx * 0.055 * H * g, -0.02 * H, 0]);
    capsule(0.047 * H * g, thighLen + 0.02 * H, trousers, hip);
    const kn = mk(`knee${side}`, hip, [0, -thighLen, 0]);
    capsule(0.037 * H * g, shinLen, trousers, kn);
    const an = mk(`ankle${side}`, kn, [0, -shinLen + 0.01 * H, 0]);
    const boot = new THREE.Mesh(new THREE.CapsuleGeometry(0.036 * H, 0.08 * H, 6, 12), boots);
    boot.rotation.x = Math.PI / 2;
    boot.scale.set(1.15, 1, 0.85);
    boot.position.set(0, -0.01 * H, 0.03 * H);
    an.add(boot);
    const sole = new THREE.Mesh(new THREE.BoxGeometry(0.075 * H, 0.012 * H, 0.15 * H), M.plain('sole', { color: '#0d0d0d', roughness: 0.9 }));
    sole.position.set(0, -0.04 * H, 0.03 * H);
    an.add(sole);
  }

  let flashlight: Rig['flashlight'];
  if (holding === 'flashlight') {
    const fl = new THREE.Group();
    fl.position.y = -0.04 * H;
    J.wristR.add(fl);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.26, 14), M.plain('flBody', { color: '#1c1c1c', metalness: 0.6, roughness: 0.35 }));
    body.position.y = -0.02;
    fl.add(body);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.024, 16), M.emissive('flLens', '#fff1d6', 6));
    lens.rotation.x = Math.PI / 2;
    lens.position.y = -0.152;
    fl.add(lens);
    const light = new THREE.SpotLight('#fff0d8', 0, 18, 0.38, 0.55, 1.4);
    light.position.y = -0.16;
    light.target.position.set(0, -3, 0);
    light.castShadow = true;
    light.shadow.mapSize.setScalar(ctx.payload.quality.shadowMapSize / 2);
    light.shadow.bias = -0.0005;
    light.shadow.camera.near = 0.15;
    fl.add(light, light.target);
    const cone = lightCone(6, 1.2, '#fff0d8', 0.06);
    cone.position.y = -0.16;
    fl.add(cone);
    const glow = glowSprite('#fff0d8', 0.25, 0.6);
    glow.position.y = -0.17;
    fl.add(glow);
    flashlight = { group: fl, light, cone, lens };
  } else if (holding === 'clipboard') {
    const cb = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.31, 0.01), M.plain('clipboard', { color: '#6b4a2e', roughness: 0.7 }));
    cb.position.set(0, -0.12, 0.05);
    cb.rotation.x = -0.4;
    J.wristL.add(cb);
  }

  ctx.shadows(root);
  if (flashlight) {
    flashlight.cone.castShadow = false;
    flashlight.lens.castShadow = false;
  }
  const v = new THREE.Vector3();
  return {
    root,
    joints: J,
    flashlight,
    pelvisY,
    headWorld: () => skull.getWorldPosition(v.clone()),
    eyesWorld: () => face.localToWorld(new THREE.Vector3(0, headR * 0.15, 0)),
  };
}

function applyPose(rig: Rig, pose: Pose) {
  for (const j of JOINTS) {
    const r = pose.r[j];
    rig.joints[j].rotation.set(r[0], r[1], r[2], 'YXZ');
  }
  rig.joints.pelvis.position.y = rig.pelvisY - pose.drop + pose.bob;
  rig.joints.pelvis.position.z = -pose.back;
}

// ------------------------------------------------------------------ public: add character to scene
export function addCharacter(ctx: BuildContext, placement: CharacterPlacement) {
  const castDef = ctx.payload.cast[placement.cast];
  if (!castDef) throw new Error(`Cast member "${placement.cast}" not provided`);
  const rig = buildRig(ctx, castDef, placement.holding);
  ctx.scene.add(rig.root);
  const seed = placement.cast.length * 13.7;
  const id = placement.cast;
  ctx.targets.set(id, () => rig.joints.chest.getWorldPosition(new THREE.Vector3()));
  ctx.targets.set(`${id}.head`, () => rig.headWorld());
  ctx.targets.set(`${id}.eyes`, () => rig.eyesWorld());
  ctx.targets.set(`${id}.hand`, () => rig.joints.wristR.getWorldPosition(new THREE.Vector3()));
  ctx.targets.set(`${id}.feet`, () => rig.root.getWorldPosition(new THREE.Vector3()));
  const envId = ctx.envId;
  const actions = [...placement.actions].sort((a, b) => a.start - b.start);
  const targetOf = (ref: unknown): THREE.Vector3 | undefined => (ref === undefined ? undefined : ctx.anchor(ref as never));

  ctx.onUpdate((t) => {
    const loco = evaluateLocomotion(envId, placement, t, castDef.gait);
    let heading = loco.heading;
    let pose = idleClip(t, seed);
    let lookTarget: THREE.Vector3 | undefined;
    let lookWeight = 0;
    const weightOf = (a: (typeof actions)[number]) => {
      if (t < a.start) return 0;
      const inW = smoothstep(a.start, a.start + BLEND, t);
      const outW = a.end !== undefined ? 1 - smoothstep(a.end - BLEND, a.end, t) : 1;
      return inW * outW;
    };
    for (const a of actions) {
      const w = weightOf(a);
      if (w <= 0) continue;
      const u = t - a.start;
      const target = targetOf(a.target);
      if (target && !loco.walking && a.clip !== 'look') {
        heading = angleLerp(heading, headingTo([loco.position[0], 0, loco.position[2]], [target.x, 0, target.z]), w * smoothstep(0, 0.8, u));
      }
      switch (a.clip) {
        case 'type':
          pose = blendPose(pose, typeClip(t), w);
          break;
        case 'reach':
          pose = blendPose(pose, reachClip(), w * (a.intensity ?? 1));
          break;
        case 'recoil':
          pose = blendPose(pose, recoilClip(u, t), w);
          break;
        case 'stare':
          pose = blendPose(pose, stareClip(t), w);
          if (target) ((lookTarget = target), (lookWeight = Math.max(lookWeight, w)));
          break;
        case 'crouch-inspect':
          pose = blendPose(pose, crouchClip(t), w);
          if (target) ((lookTarget = target), (lookWeight = Math.max(lookWeight, w)));
          break;
        case 'look':
          if (target) ((lookTarget = target), (lookWeight = Math.max(lookWeight, w)));
          break;
        default:
          break;
      }
    }
    if (loco.walking || loco.speed > 0) pose = blendPose(pose, walkClip(loco.phase, loco.speed, t), clamp(loco.speed / 0.5));
    // flashlight hold overrides the right arm unless a full-body clip needs it
    const recoiling = actions.some((a) => a.clip === 'recoil' && weightOf(a) > 0.5);
    if (rig.flashlight && !recoiling) {
      const hold = clonePose(pose);
      hold.r.shoulderR = [-1.05 + fbm1(t * 0.9, 31) * 0.06, fbm1(t * 0.7, 32) * 0.08, 0.12];
      hold.r.elbowR = [-0.42, 0, 0];
      hold.r.wristR = [0.05, 0, 0];
      pose = hold;
    }
    // look-at layer (neck + head share the turn)
    if (lookTarget && lookWeight > 0) {
      rig.root.updateMatrixWorld(true);
      const headPos = rig.headWorld();
      const dx = lookTarget.x - headPos.x;
      const dz = lookTarget.z - headPos.z;
      const dy = lookTarget.y - headPos.y;
      let yaw = Math.atan2(dx, dz) - heading;
      while (yaw > Math.PI) yaw -= Math.PI * 2;
      while (yaw < -Math.PI) yaw += Math.PI * 2;
      yaw = clamp(yaw, -1.3, 1.3);
      const pitch = clamp(Math.atan2(dy, Math.hypot(dx, dz)), -0.8, 0.7);
      pose.r.neck[1] += yaw * 0.4 * lookWeight;
      pose.r.head[1] = pose.r.head[1] * (1 - lookWeight) + yaw * 0.6 * lookWeight;
      pose.r.head[0] = pose.r.head[0] * (1 - lookWeight) - pitch * 0.75 * lookWeight;
      pose.r.neck[0] -= pitch * 0.25 * lookWeight;
    }
    rig.root.position.set(loco.position[0], loco.position[1], loco.position[2]);
    rig.root.rotation.y = heading;
    applyPose(rig, pose);
    if (rig.flashlight) {
      const on = ctx.controls.get(`${id}.flashlight`, 1);
      rig.flashlight.light.intensity = on * 30;
      setConeOpacity(rig.flashlight.cone, on * 0.05);
    }
  });
  return rig;
}
