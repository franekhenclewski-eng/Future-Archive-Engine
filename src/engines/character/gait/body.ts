/**
 * Body and foot geometry of the locomotion plan, from injected numbers (no catalog, no file reads).
 *
 * The procedural drawer reads the runtime builder's own numbers (body-geometry.ts PROPORTIONS and BOOT), so the plan
 * knows the drawn boot exactly: its sole plane, heel pivot, MTP joint, ball and tip, and its sagittal outline (the
 * envelope that must never go below the floor). The identity drawer uses the leg and the foot that were measured on the
 * identity asset; its foot is 'estimated' when they are of another build, or when the record has no foot.
 */
import { BOOT, PROPORTIONS, TOE_JOINT, bootWidth, hipShare, kneeOutline, kneelingKnee } from '../body-geometry.js';
import { DEG, originAboutPivot, pitchPoint } from './frame.js';
import { PLAN_WALK } from './params.js';
import type { DrawerGeometry, FootGeometry, GaitBody, LegGeometry, Side, SolePoints, V3 } from './types.js';

/** Lowest envelope point (sole frame) of a foot outline pitched by θ: the heel pivot at heel strike. */
export function lowestAt(points: ReadonlyArray<[number, number]>, theta: number): [number, number] {
  let best = points[0];
  let bestY = Infinity;
  for (const p of points) {
    const y = pitchPoint(p[0], p[1], theta)[1];
    if (y < bestY - 1e-12 || (Math.abs(y - bestY) <= 1e-12 && p[0] < best[0])) {
      bestY = y;
      best = p;
    }
  }
  return [best[0], best[1]];
}

/** Outline of an ellipse in the sagittal plane (centre z, y; radii rz, ry), n points. */
function ellipse(cz: number, cy: number, rz: number, ry: number, n: number, from = 0, to = 2 * Math.PI): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i <= n; i++) {
    const a = from + ((to - from) * i) / n;
    out.push([cz + rz * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

export interface ProceduralBody {
  height: number;
  /** CharacterDef.frame and build (hip width), outfit base (boot width) */
  frame: number;
  build: number;
  outfitBase: string;
  /** hard knee pads (gear 'knee-pads') */
  kneePads?: boolean;
}

/**
 * Height of the knee joint of a kneeling identity whose record has no `knee`, share of the body's height: what the five
 * exported bodies with their knee guards need is 0.057 to 0.061 (the estimate is 1.9 mm too low to 5.8 mm too high).
 */
const IDENTITY_KNEE = 0.06;

/** Height of the ankle joint over the floor when the foot stands on its toes, the heel as high as they allow (a kneel). */
export function ankleOnToes(foot: FootGeometry, pitch = foot.toeLimit): number {
  return originAboutPivot(foot.mtp, -pitch)[1] + pitchPoint(0, foot.ankle, -pitch)[1];
}

/** The procedural rig's leg and boot (runtime/character.ts buildRig, runtime/outfits.ts shoe), metres. */
export function proceduralGeometry(b: ProceduralBody): DrawerGeometry {
  const H = b.height;
  const P = PROPORTIONS;
  const ankle = P.ankle * H;
  const w = bootWidth(H, b.outfitBase);
  // sole frame: y measured up from the sole plane (the ankle joint is at y = ankle)
  const sole = BOOT.sole;
  const soleRear = (sole.z - sole.d / 2) * H;
  const soleFront = (sole.z + sole.d / 2) * H;
  const soleTop = sole.h * H;
  const heel = BOOT.heel;
  const r = w * heel.radius;
  const hc = { z: heel.z * H, y: ankle * (1 + heel.yOfAnkle), half: (heel.length * H) / 2, ry: r * heel.squash };
  const shaftY = ankle * (1 + BOOT.shaft.yOfAnkle);
  const shaftR = BOOT.shaft.rBottom * H;
  const foot: Array<[number, number]> = [
    [soleRear, 0],
    [soleFront, 0],
    [soleRear, soleTop],
    [soleFront, soleTop],
    // heel capsule: the rear and front caps (ellipses) and the straight sides
    ...ellipse(hc.z - hc.half, hc.y, r, hc.ry, 16, Math.PI / 2, (3 * Math.PI) / 2),
    ...ellipse(hc.z + hc.half, hc.y, r, hc.ry, 16, -Math.PI / 2, Math.PI / 2),
    [-shaftR, shaftY],
    [shaftR, shaftY],
  ];
  // the toe segment hangs on the MTP joint (TOE_JOINT, ankle frame) → sole frame
  const mtp: [number, number] = [TOE_JOINT[2] * H, ankle + TOE_JOINT[1] * H];
  const ts = BOOT.toeSole;
  const tc = BOOT.toeCap;
  const tRear = mtp[0] + (ts.z - ts.d / 2) * H;
  const tFront = mtp[0] + (ts.z + ts.d / 2) * H;
  const tBottom = mtp[1] + (ts.y - ts.h / 2) * H;
  const tTop = mtp[1] + (ts.y + ts.h / 2) * H;
  const capR = w * tc.radius;
  const toe: Array<[number, number]> = [
    [tRear, tBottom],
    [tFront, tBottom],
    [tRear, tTop],
    [tFront, tTop],
    ...ellipse(mtp[0] + tc.z * H, mtp[1] + tc.y * H, capR * tc.scale[2], capR * tc.scale[1], 24),
  ];
  // snap to 1e-9 m: the sums above leave 1e-18 residues on the sole plane
  const snap = (p: [number, number]): [number, number] => [Math.round(p[0] * 1e9) / 1e9 + 0, Math.round(p[1] * 1e9) / 1e9 + 0];
  const footPts = foot.map(snap);
  const toePts = toe.map(snap);
  const half = snap([(w * sole.wScale) / 2, (w * ts.wScale) / 2]);
  /** the corners of the two sole boxes; `medial`: the side of the big toe (x points to the character's left) */
  const treadCorners = (medial: 1 | -1): SolePoints => {
    const pair = (x: number, [z, y]: [number, number]): V3[] => [
      [medial * x, y, z],
      [-medial * x, y, z],
    ];
    const [rear, front] = [pair(half[0], footPts[0]), pair(half[0], footPts[1])];
    return { heel: rear, foot: [...rear, ...front], toe: [...pair(half[1], toePts[0]), ...pair(half[1], toePts[1])] };
  };
  const g: FootGeometry = {
    ankle,
    heelPivot: lowestAt(footPts, PLAN_WALK.heelStrike * DEG),
    mtp: snap(mtp),
    ball: snap([mtp[0], 0]),
    tip: snap([tFront, tBottom]),
    halfWidth: (w * sole.wScale) / 2,
    toeLimit: PLAN_WALK.toeLimit * DEG,
    envelope: { foot: footPts, toe: toePts },
    sole: { L: treadCorners(-1), R: treadCorners(1) },
    source: 'procedural',
  };
  const leg: LegGeometry = {
    hipHeight: (P.pelvis + P.hipY) * H,
    hipHalfWidth: hipShare(b.frame, b.build) * H,
    thigh: P.thigh * H,
    shin: P.shin * H,
    knee: kneelingKnee(kneeOutline(H, b.build, b.outfitBase, b.kneePads), P.shin * H, ankleOnToes(g)),
    kneeOut: { L: 0, R: 0 },
  };
  return { leg, foot: g };
}

/**
 * A foot scaled uniformly so that its ankle height is `ankle` (identity drawers without a measured foot). It has no
 * `sole`: the boot that is drawn is another one, and nobody has measured it.
 */
export function scaleFoot(f: FootGeometry, ankle: number, source: FootGeometry['source']): FootGeometry {
  const k = ankle / f.ankle;
  const s = (p: [number, number]): [number, number] => [p[0] * k, p[1] * k];
  return {
    ankle,
    heelPivot: s(f.heelPivot),
    mtp: s(f.mtp),
    ball: s(f.ball),
    tip: s(f.tip),
    halfWidth: f.halfWidth * k,
    toeLimit: f.toeLimit,
    envelope: { foot: f.envelope.foot.map(s), toe: f.envelope.toe.map(s) },
    source,
  };
}

export interface MeasuredLeg {
  hipHeight: number;
  thigh: number;
  shin: number;
  ankleHeight: number;
  hipHalfWidth: number;
  /** the identity's own foot (identity asset, rest pose, sole frame): used as it is */
  foot?: Omit<FootGeometry, 'source'>;
  /** the values are of another build of the identity than the one that is drawn: the plan's best guess, 'estimated' */
  otherBuild?: true;
  /** the front of the identity's bent knee with its knee guard, [up along the shin, forward] of the knee joint (m) */
  knee?: Array<[number, number]>;
  /** how far each knee points outwards of its foot at rest (rad) */
  kneeOut?: Record<Side, number>;
}

/**
 * The identity drawer: measured leg (identity asset); its measured foot when the record has one ('estimated' when
 * the record is of another build), else the procedural boot scaled to the measured ankle height ('estimated'). Without a
 * measurement it is the procedural geometry, marked 'procedural-fallback'.
 */
export function identityGeometry(procedural: DrawerGeometry, measured: MeasuredLeg | null): DrawerGeometry {
  if (!measured) {
    // (a cinematic body that nobody measured is drawn with its own boot and knee, not with these)
    const { kneeOut: _knee, ...leg } = procedural.leg;
    const { sole: _sole, ...foot } = procedural.foot;
    return { leg, foot: { ...foot, source: 'procedural-fallback' } };
  }
  const { hipHeight, hipHalfWidth, thigh, shin } = measured;
  const foot: FootGeometry = measured.foot
    ? { ...measured.foot, envelope: { foot: [...measured.foot.envelope.foot], toe: [...measured.foot.envelope.toe] }, source: measured.otherBuild ? 'estimated' : 'measured' }
    : scaleFoot(procedural.foot, measured.ankleHeight, 'estimated');
  const knee = measured.knee ? kneelingKnee(measured.knee, shin, ankleOnToes(foot)) : (IDENTITY_KNEE * procedural.leg.thigh) / PROPORTIONS.thigh;
  return { leg: { hipHeight, hipHalfWidth, thigh, shin, knee, ...(measured.kneeOut ? { kneeOut: { ...measured.kneeOut } } : {}) }, foot };
}

/** The gait body (one footprint plan for both drawers): leg length from the leg chain the stager uses. */
export function gaitBody(height: number, gait: number, leg: { hipHeight: number; hipHalfWidth: number }): GaitBody {
  return { height, legLength: leg.hipHeight, hipHalfWidth: leg.hipHalfWidth, stanceHalfWidth: leg.hipHalfWidth, gait };
}
