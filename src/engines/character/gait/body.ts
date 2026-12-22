/**
 * Body and foot geometry of the locomotion plan, from injected numbers (no catalog, no file reads).
 *
 * The procedural drawer reads the runtime builder's own numbers (body-geometry.ts PROPORTIONS and BOOT), so the plan
 * knows the drawn boot exactly: its sole plane, heel pivot, MTP joint, ball and tip, and its sagittal outline (the
 * envelope that must never go below the floor). The identity drawer uses measured leg numbers; its foot is the
 * procedural boot scaled to the measured ankle height ('estimated') until the identity asset records its own foot.
 */
import { BOOT, PROPORTIONS, TOE_JOINT, bootWidth, hipShare, kneeFront } from '../body-geometry.js';
import { DEG, pitchPoint } from './frame.js';
import { PLAN_WALK } from './params.js';
import type { DrawerGeometry, FootGeometry, GaitBody, LegGeometry } from './types.js';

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
 * Front of an identity's bent knee, share of its height: the trousers stand 92 to 97 mm in front of the knee joint on the
 * five exported identities (0.049 to 0.057 of the height, the skin 57 to 65 mm). Not measured per identity.
 */
const IDENTITY_KNEE = 0.052;

/** The procedural rig's leg and boot (runtime/character.ts buildRig, runtime/outfits.ts shoe), metres. */
export function proceduralGeometry(b: ProceduralBody): DrawerGeometry {
  const H = b.height;
  const P = PROPORTIONS;
  const ankle = P.ankle * H;
  const w = bootWidth(H, b.outfitBase);
  const leg: LegGeometry = {
    hipHeight: (P.pelvis + P.hipY) * H,
    hipHalfWidth: hipShare(b.frame, b.build) * H,
    thigh: P.thigh * H,
    shin: P.shin * H,
    knee: kneeFront(H, b.build, b.outfitBase, b.kneePads),
  };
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
  const g: FootGeometry = {
    ankle,
    heelPivot: lowestAt(footPts, PLAN_WALK.heelStrike * DEG),
    mtp: snap(mtp),
    ball: snap([mtp[0], 0]),
    tip: snap([tFront, tBottom]),
    halfWidth: (w * sole.wScale) / 2,
    toeLimit: PLAN_WALK.toeLimit * DEG,
    envelope: { foot: footPts, toe: toePts },
    source: 'procedural',
  };
  return { leg, foot: g };
}

/** A foot scaled uniformly so that its ankle height is `ankle` (identity drawers without a measured foot). */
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
  /** the identity's own foot (identity asset, rest pose, sole frame): used as it is, 'measured' */
  foot?: Omit<FootGeometry, 'source'>;
}

/**
 * The identity drawer: measured leg (identity asset); its measured foot when the record has one, else the procedural
 * boot scaled to the measured ankle height ('estimated'). Without a measurement it is the procedural geometry, marked
 * 'procedural-fallback'.
 */
export function identityGeometry(procedural: DrawerGeometry, measured: MeasuredLeg | null): DrawerGeometry {
  if (!measured) return { leg: { ...procedural.leg }, foot: { ...procedural.foot, source: 'procedural-fallback' } };
  return {
    leg: { hipHeight: measured.hipHeight, hipHalfWidth: measured.hipHalfWidth, thigh: measured.thigh, shin: measured.shin, knee: (IDENTITY_KNEE * procedural.leg.thigh) / PROPORTIONS.thigh },
    foot: measured.foot
      ? { ...measured.foot, envelope: { foot: [...measured.foot.envelope.foot], toe: [...measured.foot.envelope.toe] }, source: 'measured' }
      : scaleFoot(procedural.foot, measured.ankleHeight, 'estimated'),
  };
}

/** The gait body (one footprint plan for both drawers): leg length from the leg chain the stager uses. */
export function gaitBody(height: number, gait: number, leg: { hipHeight: number; hipHalfWidth: number }): GaitBody {
  return { height, legLength: leg.hipHeight, hipHalfWidth: leg.hipHalfWidth, stanceHalfWidth: leg.hipHalfWidth, gait };
}
