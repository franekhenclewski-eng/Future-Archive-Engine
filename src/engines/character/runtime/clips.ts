/**
 * Procedural animation clips. Every clip is a pure function of time → Pose, so any frame can be rendered
 * in isolation (determinism, stills, parallel workers). Clips are layered by the character controller:
 *   idle (breathing, weight shift, micro-motion) → actions (blended in/out) → locomotion → holds → IK → look-at.
 * Angles in radians, Euler order YXZ per joint (Y = twist, X = flex/swing forward, Z = side).
 * Wrist twist: palm up = L +π/2 / R −π/2, palm down = L −π/2 / R +π/2 (neutral: palms face the body).
 */
import { clamp, fbm1, smoothstep } from '../../../core/math.js';
import { GRIPS, blendHand, type HandPose } from './hand-poses.js';

export type JointName =
  'pelvis' | 'spine' | 'chest' | 'neck' | 'head' | 'shoulderL' | 'shoulderR' | 'elbowL' | 'elbowR' | 'wristL' | 'wristR' | 'hipL' | 'hipR' | 'kneeL' | 'kneeR' | 'ankleL' | 'ankleR' | 'toeL' | 'toeR';

export const JOINTS: JointName[] = [
  'pelvis',
  'spine',
  'chest',
  'neck',
  'head',
  'shoulderL',
  'shoulderR',
  'elbowL',
  'elbowR',
  'wristL',
  'wristR',
  'hipL',
  'hipR',
  'kneeL',
  'kneeR',
  'ankleL',
  'ankleR',
  'toeL',
  'toeR',
];

export interface Pose {
  r: Record<JointName, [number, number, number]>;
  drop: number; // pelvis lowering (m, as fraction of height)
  back: number; // root displacement backwards (fraction of height)
  side: number; // lateral pelvis shift (fraction of height, + = character's left)
  bob: number; // vertical bob (fraction of height)
  handL: HandPose;
  handR: HandPose;
}

export function restPose(): Pose {
  const r = {} as Pose['r'];
  for (const j of JOINTS) r[j] = [0, 0, 0];
  r.shoulderL = [0.06, 0, 0.1];
  r.shoulderR = [0.06, 0, -0.1];
  r.elbowL = [-0.22, 0, 0];
  r.elbowR = [-0.22, 0, 0];
  r.wristL = [0.05, 0, 0];
  r.wristR = [0.05, 0, 0];
  return { r, drop: 0, back: 0, side: 0, bob: 0, handL: [...GRIPS.relaxed], handR: [...GRIPS.relaxed] };
}

/** What a clip does to the pelvis, in body heights. */
export type PelvisOffsets = Pick<Pose, 'drop' | 'back' | 'side' | 'bob'>;

export const blendOffsets = (a: PelvisOffsets, b: PelvisOffsets, w: number): PelvisOffsets =>
  w <= 0 ? a : { drop: a.drop + (b.drop - a.drop) * w, back: a.back + (b.back - a.back) * w, side: a.side + (b.side - a.side) * w, bob: a.bob + (b.bob - a.bob) * w };

export function blendPose(a: Pose, b: Pose, w: number): Pose {
  if (w <= 0) return a;
  const out = Object.assign(restPose(), blendOffsets(a, b, w));
  for (const j of JOINTS) {
    const x = a.r[j];
    const y = b.r[j];
    out.r[j] = [x[0] + (y[0] - x[0]) * w, x[1] + (y[1] - x[1]) * w, x[2] + (y[2] - x[2]) * w];
  }
  out.handL = blendHand(a.handL, b.handL, w);
  out.handR = blendHand(a.handR, b.handR, w);
  return out;
}

export const clonePose = (p: Pose) => blendPose(p, p, 1);

/** Breathing, slow contrapposto weight shifts, micro head motion, relaxed fingers. */
export function idleClip(t: number, seed: number, energy = 1): Pose {
  const p = restPose();
  const breath = Math.sin(t * 1.65 + seed) * 0.016 * energy;
  p.r.chest[0] = -breath;
  p.r.shoulderL[0] += breath * 0.4;
  p.r.shoulderR[0] += breath * 0.4;
  p.r.shoulderL[2] += breath * 0.3;
  p.r.shoulderR[2] -= breath * 0.3;
  // weight shift: irregular, slow (people re-balance every few seconds)
  const shift = clamp(fbm1(t * 0.11, seed + 2) * 2.2, -1, 1);
  p.side = 0.012 * shift;
  p.r.pelvis[2] = -0.045 * shift;
  p.r.spine[2] = 0.03 * shift;
  p.r.chest[2] = 0.02 * shift;
  // the unloaded leg softens
  p.r.kneeL[0] = 0.04 + 0.12 * Math.max(0, -shift);
  p.r.kneeR[0] = 0.04 + 0.12 * Math.max(0, shift);
  p.r.hipL[0] = -0.06 * Math.max(0, -shift);
  p.r.hipR[0] = -0.06 * Math.max(0, shift);
  p.r.ankleL[0] = -0.02 * Math.max(0, -shift);
  p.r.ankleR[0] = -0.02 * Math.max(0, shift);
  p.r.hipL[2] = 0.03 * shift;
  p.r.hipR[2] = 0.03 * shift;
  p.r.head[1] = fbm1(t * 0.3, seed + 4) * 0.12;
  p.r.head[0] = fbm1(t * 0.25, seed + 9) * 0.05;
  p.r.neck[2] = fbm1(t * 0.2, seed + 11) * 0.03;
  // fingers never freeze completely
  const f = fbm1(t * 0.4, seed + 13) * 0.08;
  p.handL = [GRIPS.relaxed[0] + f, GRIPS.relaxed[1] + f, GRIPS.relaxed[2], GRIPS.relaxed[3]];
  p.handR = [GRIPS.relaxed[0] - f, GRIPS.relaxed[1] - f, GRIPS.relaxed[2], GRIPS.relaxed[3]];
  return p;
}

/**
 * Walk cycle. phase in cycles (1 = two steps). Heel strike at phase 0 (left) / 0.5 (right), toe-off ~0.62
 * of each leg's cycle. Pelvis rotates and lists, the chest counter-rotates, arms swing opposite to legs with
 * the elbows lagging, the head stays stabilised.
 */
export function walkClip(phase: number, speed: number, t: number, seed = 0): Pose {
  const p = restPose();
  const s = clamp(speed / 1.0, 0, 1.4);
  const leg = (ph: number) => {
    // ph: 0 heel strike … 0.6 toe-off … 1 next heel strike
    const x = ((ph % 1) + 1) % 1;
    const swing = x > 0.6 ? (x - 0.6) / 0.4 : 0;
    const stance = x <= 0.6 ? x / 0.6 : 0;
    // hip: forward at heel strike, back at toe-off, forward through swing
    const hip = x <= 0.6 ? 0.42 - 0.75 * stance : -0.33 + 0.75 * smoothstep(0, 1, swing);
    // knee: small flexion after heel strike (loading), big flexion in early swing
    const knee = x <= 0.6 ? 0.12 * Math.sin(Math.PI * clamp(stance / 0.4)) + (stance > 0.8 ? (stance - 0.8) * 2.0 : 0) : 1.05 * Math.sin(Math.PI * Math.min(1, swing * 1.35)) * (1 - swing * 0.2);
    // ankle: heel strike dorsiflexed, flat in mid-stance, push-off plantarflexion
    const ankle = x <= 0.6 ? (stance < 0.15 ? -0.18 * (1 - stance / 0.15) : stance > 0.7 ? 0.32 * ((stance - 0.7) / 0.3) : 0) : 0.15 * (1 - swing) - 0.1 * swing;
    // toe: bends at the ball during push-off
    const toe = x <= 0.6 && stance > 0.7 ? -0.5 * ((stance - 0.7) / 0.3) : 0;
    return { hip: hip * s, knee: knee * s + 0.06, ankle: ankle * s, toe: toe * s };
  };
  const L = leg(phase);
  const R = leg(phase + 0.5);
  p.r.hipL[0] = -L.hip;
  p.r.hipR[0] = -R.hip;
  p.r.kneeL[0] = L.knee;
  p.r.kneeR[0] = R.knee;
  p.r.ankleL[0] = L.ankle;
  p.r.ankleR[0] = R.ankle;
  p.r.toeL[0] = L.toe;
  p.r.toeR[0] = R.toe;
  const a = Math.PI * 2 * phase;
  // body: double-frequency bob (lowest at heel strike), lateral shift over the stance leg
  p.bob = -0.009 * s * Math.cos(2 * a);
  p.side = 0.008 * s * Math.cos(a);
  p.r.pelvis[1] = -0.1 * s * Math.sin(a); // pelvis rotates with the swinging leg
  p.r.pelvis[2] = 0.035 * s * Math.sin(2 * a + 0.4); // hip drop of the swing side
  p.r.spine[0] = 0.04 * s; // slight forward lean
  p.r.chest[1] = 0.16 * s * Math.sin(a); // shoulders counter-rotate
  p.r.chest[2] = -0.02 * s * Math.sin(2 * a);
  // arms: opposite to legs, elbow lag
  const arm = Math.sin(a - 0.25);
  p.r.shoulderL = [0.3 * s * arm + 0.04, 0, 0.11];
  p.r.shoulderR = [-0.3 * s * arm + 0.04, 0, -0.11];
  p.r.elbowL = [-0.25 - 0.28 * s * Math.max(0, -Math.sin(a - 0.6)), 0, 0];
  p.r.elbowR = [-0.25 - 0.28 * s * Math.max(0, Math.sin(a - 0.6)), 0, 0];
  p.r.wristL = [0.08 + 0.1 * s * Math.max(0, -arm), 0, 0];
  p.r.wristR = [0.08 + 0.1 * s * Math.max(0, arm), 0, 0];
  // head stabilises against the chest counter-rotation and scans gently
  p.r.neck[1] = -p.r.chest[1] * 0.6;
  p.r.head[1] = -p.r.chest[1] * 0.3 + fbm1(t * 0.4, seed + 3) * 0.06;
  p.r.head[0] = -p.r.spine[0] * 0.5;
  return p;
}

/**
 * The arms of a walk (degrees), in both renderers: locomotion.py WALK_UPPER has the same numbers
 * (tests/cycles-locomotion-contract.test.ts). `arm`: swing of the upper arm to each side of the vertical, opposite to the leg, and
 * `elbow`: its bend with the arm at the back and at the front, both at `speed` (m/s) and less below it: a quarter of the swing
 * and the elbow of `still` at a standstill. `chest`: turn of the chest to each side of the way it walks, with the arm in front, at `speed`
 * and above, and in proportion to a lower speed. It follows the arms and not the pelvis, whose turn comes an eighth of a cycle later (PELVIS_YAW).
 */
export const WALK_UPPER = { speed: 1.25, arm: 17, still: 16, elbow: [28, 44], chest: 11.5 } as const;

/**
 * The walk of a planned character at cycle phase `phase` of the plan (0 = left heel strike). The clip's own chest sine passes zero
 * at its phase 0 and peaks a quarter cycle later; at a left heel strike the arm opposite the landing foot is furthest ahead and
 * the chest turned against the pelvis. The pelvis and legs are the plan's (applyPlanPose).
 */
export function planWalkClip(phase: number, speed: number, t: number, seed = 0): Pose {
  const p = walkClip(phase + 0.25, speed, t, seed);
  const W = WALK_UPPER;
  const deg = Math.PI / 180;
  const share = clamp(speed / W.speed, 0, 1.5);
  const arm = (side: 1 | -1) => {
    /** 1: in front, -1: at the back */
    const front = -side * Math.cos(Math.PI * 2 * phase);
    const bend = W.still + share * ((W.elbow[0] + W.elbow[1]) / 2 - W.still + ((W.elbow[1] - W.elbow[0]) / 2) * front);
    return { shoulder: [0.02 - W.arm * deg * (0.25 + 0.75 * share) * front, 0, 0.11 * side] as [number, number, number], elbow: [-bend * deg, 0, 0] as [number, number, number] };
  };
  const [L, R] = [arm(1), arm(-1)];
  p.r.shoulderL = L.shoulder;
  p.r.shoulderR = R.shoulder;
  p.r.elbowL = L.elbow;
  p.r.elbowR = R.elbow;
  // the head keeps the share of the clip against the chest
  const chest = W.chest * deg * Math.min(1, share) * Math.cos(Math.PI * 2 * phase);
  p.r.neck[1] -= 0.6 * (chest - p.r.chest[1]);
  p.r.head[1] -= 0.3 * (chest - p.r.chest[1]);
  p.r.chest[1] = chest;
  return p;
}

/**
 * The upper body of a run (degrees), in both renderers: locomotion.py RUN_UPPER has the same numbers
 * (tests/cycles-locomotion-contract.test.ts). `arm`: swing of the upper arm to each side of the line of the trunk, opposite to
 * the leg; `elbow`: its bend with the arm at the back and at the front; `inward`: the arms swing towards the middle in front;
 * `chest`: its turn to each side of the way it runs, with the arm in front.
 * The hands stay as they hang in a walk: closed fingers beside a thumb that cannot lie down on them (hand.ts) are a thumbs-up
 * on an arm that is held up.
 */
export const RUN_UPPER = { lean: 8, arm: 30, elbow: [70, 95], inward: 12, chest: 12.8 } as const;

/**
 * The upper body of a run at cycle phase `phase` of the plan (0 = left heel strike, where the right arm is in front). The
 * pelvis and legs are the plan's (applyPlanPose), so the clip leaves them alone. Blended with planWalkClip by the plan's `pace`.
 */
export function runClip(phase: number, t: number, seed = 0): Pose {
  const p = restPose();
  const R = RUN_UPPER;
  const deg = Math.PI / 180;
  const a = Math.PI * 2 * phase;
  p.r.spine[0] = R.lean * deg;
  p.r.chest[1] = R.chest * deg * Math.cos(a);
  const arm = (side: 1 | -1) => {
    /** 1: in front, -1: at the back */
    const front = -side * Math.cos(a);
    const bend = (R.elbow[0] + R.elbow[1]) / 2 + ((R.elbow[1] - R.elbow[0]) / 2) * front;
    return { shoulder: [-R.arm * deg * front, -side * R.inward * deg, 0.11 * side] as [number, number, number], elbow: [-bend * deg, 0, 0] as [number, number, number] };
  };
  const [L, Rt] = [arm(1), arm(-1)];
  p.r.shoulderL = L.shoulder;
  p.r.shoulderR = Rt.shoulder;
  p.r.elbowL = L.elbow;
  p.r.elbowR = Rt.elbow;
  // the head keeps its direction against the chest, and looks ahead over the lean
  p.r.neck[1] = -p.r.chest[1] * 0.6;
  p.r.head[1] = -p.r.chest[1] * 0.3 + fbm1(t * 0.4, seed + 3) * 0.03;
  p.r.head[0] = -p.r.spine[0] * 0.8;
  return p;
}

/** Two-handed keyboard work (IK places the hands; this clip sets posture and finger activity). */
export function typeClip(t: number): Pose {
  const p = restPose();
  p.r.spine[0] = 0.12;
  p.r.shoulderL = [-0.72, 0, -0.1];
  p.r.shoulderR = [-0.72, 0, 0.1];
  p.r.elbowL = [-1.15 + fbm1(t * 7, 1) * 0.06, 0, 0];
  p.r.elbowR = [-1.15 + fbm1(t * 7.6, 2) * 0.06, 0, 0];
  p.r.wristL = [0.15, -1.35, 0];
  p.r.wristR = [0.15, 1.35, 0];
  p.r.head[0] = 0.22;
  p.handL = [0.38, 0.25 + Math.max(0, fbm1(t * 9, 5)) * 0.6, 0.4, 0.25];
  p.handR = [0.38, 0.25 + Math.max(0, fbm1(t * 9.6, 6)) * 0.6, 0.4, 0.25];
  return p;
}

/** Operating a panel: forward lean, both hands working, alternating presses and small adjustments. */
export function operateClip(t: number, seed: number): Pose {
  const p = typeClip(t);
  p.r.spine[0] = 0.18;
  p.r.chest[1] = fbm1(t * 0.5, seed + 7) * 0.08;
  const press = (k: number) => Math.max(0, Math.sin(t * 2.3 + k)) ** 8;
  p.handL = blendHand(GRIPS.hover, GRIPS.point, press(seed));
  p.handR = blendHand(GRIPS.hover, GRIPS.point, press(seed + 2.1));
  return p;
}

/** Single deliberate button press with the index finger (u = seconds since start). */
export function pressClip(u: number): Pose {
  const p = restPose();
  p.r.spine[0] = 0.08;
  p.r.wristR = [-0.1, 1.2, 0];
  p.handR = blendHand(GRIPS.relaxed, GRIPS.point, smoothstep(0.1, 0.45, u));
  p.r.head[0] = 0.12;
  return p;
}

/** Reach toward a target (IK does the arm); posture and an opening hand. */
export function reachClip(): Pose {
  const p = restPose();
  p.r.spine[0] = 0.1;
  p.r.shoulderR = [-1.25, 0, 0.05];
  p.r.elbowR = [-0.25, 0, 0];
  p.r.wristR = [0.1, 0.6, 0];
  p.handR = [0.25, 0.2, 0.2, 0.35];
  return p;
}

export function pointClip(): Pose {
  const p = restPose();
  p.r.wristR = [0.05, 0.2, 0];
  p.handR = [...GRIPS.point];
  p.r.chest[1] = -0.08;
  return p;
}

export function recoilClip(u: number, t: number): Pose {
  const k = smoothstep(0, 0.35, u);
  const p = restPose();
  const tremble = fbm1(t * 14, 21) * 0.04;
  p.back = 0.2 * k;
  p.drop = 0.07 * k;
  p.r.kneeL[0] = 0.5 * k;
  p.r.kneeR[0] = 0.5 * k;
  p.r.hipL[0] = -0.35 * k;
  p.r.hipR[0] = -0.25 * k;
  p.r.ankleL[0] = -0.15 * k;
  p.r.ankleR[0] = -0.15 * k;
  p.r.spine[0] = -0.12 * k;
  p.r.shoulderL = [-2.0 * k, 0, -0.35 * k];
  p.r.shoulderR = [-2.1 * k, 0, 0.35 * k];
  p.r.elbowL = [-1.9 * k + tremble, 0, 0];
  p.r.elbowR = [-1.8 * k - tremble, 0, 0];
  p.r.wristL = [0.3 * k, -0.9 * k, 0];
  p.r.wristR = [0.3 * k, 0.9 * k, 0];
  p.r.head = [0.25 * k, 0.45 * k, 0];
  p.handL = blendHand(GRIPS.relaxed, GRIPS.spread, k);
  p.handR = blendHand(GRIPS.relaxed, GRIPS.spread, k);
  return p;
}

/** Small involuntary flinch: shoulders up, head back, half step back, then settles (u = seconds since start). */
export function startleClip(u: number, t: number): Pose {
  const hit = smoothstep(0, 0.12, u) * (1 - 0.55 * smoothstep(0.35, 1.4, u));
  const p = restPose();
  p.back = 0.035 * hit;
  p.r.spine[0] = -0.07 * hit;
  p.r.chest[0] = -0.05 * hit;
  p.r.head[0] = -0.12 * hit;
  p.r.shoulderL = [-0.25 * hit, 0, 0.2 + 0.1 * hit];
  p.r.shoulderR = [-0.25 * hit, 0, -0.2 - 0.1 * hit];
  p.r.elbowL = [-0.7 * hit, 0, 0];
  p.r.elbowR = [-0.7 * hit, 0, 0];
  p.r.kneeL[0] = 0.12 * hit;
  p.r.kneeR[0] = 0.12 * hit;
  p.r.chest[0] += Math.sin(t * 2.9) * 0.02 * smoothstep(0.3, 1, u); // breathing quickens
  p.handL = blendHand(GRIPS.relaxed, GRIPS.spread, hit * 0.7);
  p.handR = blendHand(GRIPS.relaxed, GRIPS.spread, hit * 0.7);
  return p;
}

export function stareClip(t: number): Pose {
  const p = restPose();
  p.r.chest[0] = -Math.sin(t * 2.4) * 0.025;
  p.r.shoulderL = [-0.12, 0, 0.08];
  p.r.shoulderR = [-0.12, 0, -0.08];
  p.r.elbowL = [-0.35, 0, 0];
  p.r.elbowR = [-0.35, 0, 0];
  p.r.spine[0] = -0.04;
  p.handL = [0.5, 0.45, 0.4, 0];
  p.handR = [0.5, 0.45, 0.4, 0];
  return p;
}

export function crouchClip(t: number): Pose {
  const p = restPose();
  p.drop = 0.245;
  p.r.hipL[0] = -1.35;
  p.r.hipR[0] = -1.05;
  p.r.kneeL[0] = 2.1;
  p.r.kneeR[0] = 1.7;
  p.r.ankleL[0] = -0.7;
  p.r.ankleR[0] = -0.55;
  p.r.toeL[0] = -0.35;
  p.r.toeR[0] = -0.3;
  p.r.spine[0] = 0.4;
  p.r.shoulderR = [-0.95 + fbm1(t * 0.7, 8) * 0.08, 0, 0.1];
  p.r.elbowR = [-0.5, 0, 0];
  p.r.shoulderL = [-0.4, 0, 0.2];
  p.r.elbowL = [-1.2, 0, 0];
  p.r.wristR = [0.1, 1.0, 0];
  p.handR = [0.3, 0.1, 0.3, 0.2];
  return p;
}

/**
 * Seated posture as a leg layer (posture.ts seatedLegs): thighs forward, shins to the floor, pelvis lowered to the
 * seated hip height; arms, spine and head keep what the actions blended. `w` fades it in and out.
 */
export function seatedLayer(p: Pose, legs: { hipFlex: number; kneeFlex: number; shinTilt: number; drop: number }, w: number): Pose {
  if (w <= 0) return p;
  const q = clonePose(p);
  const mix = (a: number, b: number) => a + (b - a) * w;
  for (const s of ['L', 'R'] as const) {
    const hip = q.r[`hip${s}`];
    const knee = q.r[`knee${s}`];
    const ankle = q.r[`ankle${s}`];
    const toe = q.r[`toe${s}`];
    q.r[`hip${s}`] = [mix(hip[0], -legs.hipFlex), mix(hip[1], 0), mix(hip[2], 0)];
    q.r[`knee${s}`] = [mix(knee[0], legs.kneeFlex), mix(knee[1], 0), mix(knee[2], 0)];
    q.r[`ankle${s}`] = [mix(ankle[0], legs.shinTilt), mix(ankle[1], 0), mix(ankle[2], 0)];
    q.r[`toe${s}`] = [mix(toe[0], 0), toe[1], toe[2]];
  }
  q.drop = mix(q.drop, legs.drop);
  q.back = mix(q.back, 0);
  q.side = mix(q.side, 0);
  q.bob = mix(q.bob, 0);
  return q;
}

/** Kneel on the right knee, left foot planted — inspecting something low. */
export function kneelClip(t: number): Pose {
  const p = restPose();
  p.drop = 0.25;
  p.r.hipL[0] = -1.45;
  p.r.kneeL[0] = 1.55;
  p.r.ankleL[0] = -0.1;
  p.r.hipR[0] = 0.1;
  p.r.kneeR[0] = 1.65;
  p.r.ankleR[0] = 0.55;
  p.r.toeR[0] = -0.9;
  p.r.spine[0] = 0.3;
  p.r.chest[0] = 0.1;
  p.r.shoulderL = [-0.7, 0, 0.1];
  p.r.elbowL = [-1.1, 0, 0];
  p.r.wristL = [0.2, -0.4, 0];
  p.r.shoulderR = [-0.8 + fbm1(t * 0.6, 4) * 0.06, 0, -0.05];
  p.r.elbowR = [-0.4, 0, 0];
  p.r.wristR = [0.1, 1.0, 0];
  p.handR = [0.35, 0.15, 0.35, 0.2];
  return p;
}

/** Holding an object up to the face and turning it slowly (right hand, left supports). */
export function examineClip(t: number): Pose {
  const p = restPose();
  p.r.spine[0] = 0.04;
  p.r.head[0] = 0.18;
  p.r.wristR = [0.2 + fbm1(t * 0.6, 3) * 0.25, 0.3 + fbm1(t * 0.45, 4) * 0.6, 0];
  p.r.wristL = [0.2, 0.9, 0];
  p.handR = [...GRIPS.pinch];
  p.handL = [0.4, 0.35, 0.4, 0.2];
  return p;
}

/** Writing on a clipboard / tablet held in the left forearm. */
export function writeClip(t: number): Pose {
  const p = restPose();
  p.r.spine[0] = 0.06;
  p.r.head[0] = 0.32;
  p.r.shoulderL = [-0.55, 0.25, 0.05];
  p.r.elbowL = [-1.45, 0, 0];
  p.r.wristL = [0.1, 1.2, 0]; // palm up under the board
  p.r.shoulderR = [-0.5, -0.3, -0.05];
  p.r.elbowR = [-1.55 + fbm1(t * 3, 8) * 0.06, 0, 0];
  p.r.wristR = [0.25 + fbm1(t * 6, 9) * 0.12, 1.1, fbm1(t * 5, 10) * 0.15];
  p.handL = [...GRIPS.flat];
  p.handR = [...GRIPS.pinch];
  return p;
}

/** Hand to the ear / headset, head tilted: listening to a transmission. */
export function listenClip(t: number): Pose {
  const p = restPose();
  p.r.shoulderL = [-0.55, 0, 0.55];
  p.r.elbowL = [-2.3, 0, 0];
  p.r.wristL = [0.2, -0.8, 0];
  p.handL = [0.3, 0.3, 0.3, 0.1];
  p.r.head = [0.08, 0.05, 0.12];
  p.r.neck[2] = 0.05;
  p.r.chest[0] = -Math.sin(t * 1.2) * 0.01;
  return p;
}

/** Shielding the eyes (or visor) against a bright source. */
export function shieldClip(t: number): Pose {
  const p = restPose();
  p.r.shoulderR = [-1.75, 0.15, -0.2];
  p.r.elbowR = [-1.75, 0, 0];
  p.r.wristR = [-0.2, 1.4, 0];
  p.handR = [0.1, 0.08, 0.3, 0.1];
  p.r.head[0] = -0.05 + fbm1(t * 0.8, 5) * 0.03;
  p.r.spine[0] = -0.04;
  return p;
}

/** Scanning the space: slow head and chest turns left/right (u = seconds since start). */
export function lookAroundClip(u: number, seed: number): Pose {
  const p = restPose();
  const yaw = Math.sin(u * 0.75 + seed) * 0.75 + fbm1(u * 0.5, seed) * 0.2;
  p.r.chest[1] = yaw * 0.25;
  p.r.neck[1] = yaw * 0.3;
  p.r.head[1] = yaw * 0.45;
  p.r.head[0] = -0.05 + fbm1(u * 0.4, seed + 1) * 0.08;
  return p;
}

/** Facial expression channels: inner-brow raise, brow knit, eyelid closure, jaw open. */
export type Expression = [number, number, number, number];
export const EXPRESSIONS: Record<string, Expression> = {
  neutral: [0, 0, 0.12, 0],
  focus: [0, 0.65, 0.32, 0],
  concern: [0.65, 0.5, 0.12, 0.04],
  fear: [1, 0.35, 0, 0.3],
  awe: [0.85, 0, 0.02, 0.22],
  fatigue: [0.2, 0.1, 0.45, 0.03],
};
