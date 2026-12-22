/**
 * Synthetic locomotion plan inputs for the plan unit tests (no spec, no catalog): a flat floor (or a floor function),
 * a procedural body and an identity drawer, and a placement built from short action lists.
 */
import type { CharacterPlacement } from '../../src/core/schema.js';
import {
  GRID_DT,
  gaitBody,
  identityGeometry,
  planCharacter,
  pointKey,
  proceduralGeometry,
  type CharacterPlan,
  type FloorSampler,
  type PelvisEnvelope,
  type PlanInput,
  type ResolvedTarget,
  type V3,
} from '../../src/engines/character/gait/index.js';

export const flatFloor: FloorSampler = () => ({ y: 0, level: 'floor', single: true });
export const noActing: PelvisEnvelope = { t0: 0, dt: GRID_DT, drop: [], back: [], side: [], bob: [] };

export interface SyntheticOpts {
  height?: number;
  gait?: number;
  at?: V3;
  rotationY?: number;
  actions: CharacterPlacement['actions'];
  /** fixed targets (ref → position) */
  targets?: Record<string, V3 | ResolvedTarget>;
  floor?: FloorSampler;
  horizon?: number;
  initialHeading?: number;
  acting?: PelvisEnvelope;
  /** measured identity leg (else the identity drawer is the procedural fallback) */
  identity?: { hipHeight: number; thigh: number; shin: number; ankleHeight: number; hipHalfWidth: number };
}

/** PlanInput for one synthetic character. */
export function syntheticInput(o: SyntheticOpts): PlanInput {
  const H = o.height ?? 1.75;
  const gait = o.gait ?? 1;
  const at = o.at ?? [0, 0, 0];
  const procedural = proceduralGeometry({ height: H, frame: 0.5, build: 0.3, outfitBase: 'tech-uniform' });
  const identity = identityGeometry(procedural, o.identity ?? null);
  const placement = { cast: 'c', at, rotationY: o.rotationY ?? 0, holding: 'none', expression: 'neutral', actions: o.actions } as CharacterPlacement;
  const points: Record<string, V3> = { [pointKey(at)]: at };
  for (const a of o.actions) for (const p of a.path ?? []) points[pointKey(p)] = p as V3;
  const targets: Record<string, ResolvedTarget> = {};
  for (const a of o.actions) {
    if (a.target === undefined) continue;
    const given = o.targets?.[pointKey(a.target)];
    if (given && !Array.isArray(given)) targets[pointKey(a.target)] = given;
    else targets[pointKey(a.target)] = { kind: 'static', position: (given as V3 | undefined) ?? (a.target as V3) };
  }
  // initial heading: the path heading for a walk at 0, else rotationY (no facing at 0 in these fixtures)
  const walk0 = o.actions.find((a) => a.clip === 'walk' && a.start === 0 && a.path?.length);
  const first = walk0?.path?.[0] as V3 | undefined;
  const initialHeading = o.initialHeading ?? (walk0 && first ? Math.atan2(first[0] - at[0], first[2] - at[2]) : (o.rotationY ?? 0));
  const lastEnd = Math.max(0, ...o.actions.map((a) => (a.end ?? a.start) + 0));
  return {
    envId: 'synthetic',
    placement,
    castDef: { id: 'synthetic', height: H, gait },
    body: gaitBody(H, gait, procedural.leg),
    drawers: { procedural, identity },
    floor: o.floor ?? flatFloor,
    points,
    targets,
    others: {},
    acting: o.acting ?? noActing,
    initialHeading,
    horizon: o.horizon ?? lastEnd + 8,
  };
}

export function synthetic(o: SyntheticOpts): CharacterPlan {
  return planCharacter(syntheticInput(o));
}

/** A straight walk of `length` m at `speed` (m/s) starting at `start` along +z. */
export function straight(length: number, speed: number, start = 0, extra: Partial<SyntheticOpts> = {}): CharacterPlan {
  return synthetic({ actions: [{ clip: 'walk', start, speed, path: [[0, 0, length]] }], ...extra });
}

// ---------------------------------------------------------------------------------------------------------------------
// plan samples as metric input (the plan's own foot: achieved = planned, legs by analytic two-bone IK)

import type { FootContactSample } from '../../src/engines/character/contact-metrics.js';
import { contactSchedule, footPointsOf, fwd, hipJoints, sampleAt, type Drawer } from '../../src/engines/character/gait/index.js';

function kneeOf(hip: V3, ankle: V3, thigh: number, shin: number, heading: number): V3 {
  const v: V3 = [ankle[0] - hip[0], ankle[1] - hip[1], ankle[2] - hip[2]];
  const d = Math.max(1e-9, Math.hypot(...v));
  const u: V3 = [v[0] / d, v[1] / d, v[2] / d];
  const f = fwd(heading);
  const k = f[0] * u[0] + f[2] * u[2];
  let n: V3 = [f[0] - k * u[0], -k * u[1], f[2] - k * u[2]];
  const nl = Math.max(1e-9, Math.hypot(...n));
  n = [n[0] / nl, n[1] / nl, n[2] / nl];
  const a = (thigh * thigh - shin * shin + d * d) / (2 * d);
  const b = Math.sqrt(Math.max(0, thigh * thigh - a * a));
  return [hip[0] + u[0] * a + n[0] * b, hip[1] + u[1] * a + n[1] * b, hip[2] + u[2] * a + n[2] * b];
}

/** One metric sample of the plan at time t (frame index `frame`). */
export function planSample(plan: CharacterPlan, t: number, frame: number, drawer: Drawer): FootContactSample {
  const s = sampleAt(plan, t, drawer);
  const geo = plan.drawers[drawer];
  const centre: V3 = [s.root[0] + s.pelvis.offset[0], s.root[1] + s.pelvis.offset[1], s.root[2] + s.pelvis.offset[2]];
  const hips = hipJoints(centre, s.heading, s.pelvis.yaw, s.pelvis.list, geo.leg.hipHalfWidth);
  const feet = {} as FootContactSample['feet'];
  for (const side of ['L', 'R'] as const) {
    const f = s.feet[side];
    const p = footPointsOf(f, geo.foot);
    const knee = kneeOf(hips[side], f.ankleTarget, geo.leg.thigh, geo.leg.shin, s.heading);
    const low = p.footLow[1] < p.toeLow[1] ? p.footLow : p.toeLow;
    feet[side] = {
      heel: p.heel,
      ball: p.ball,
      tip: p.tip,
      ankle: f.ankleTarget,
      ankleTarget: f.ankleTarget,
      miss: 0,
      regionMin: { heel: p.footLow, ball: p.toeLow, toe: p.toeLow },
      meshMin: low,
      joints: { hip: hips[side], knee, ankle: f.ankleTarget, toe: p.mtp },
      plan: { phase: f.phase, contact: f.contact, ...(f.reason ? { reason: f.reason } : {}), ...f.planned },
    };
  }
  return { frame, t, cast: plan.cast, drawer, backend: 'threejs', locomotion: '2.0.0', root: s.root, heading: s.heading, feet };
}

/** Every frame of [0, until] at `fps`. */
export function planSamples(plan: CharacterPlan, fps: number, drawer: Drawer, until = plan.horizon - 1): FootContactSample[] {
  const out: FootContactSample[] = [];
  for (let f = 0; f <= Math.floor(until * fps + 1e-9); f++) out.push(planSample(plan, f / fps, f, drawer));
  return out;
}

export { contactSchedule };
