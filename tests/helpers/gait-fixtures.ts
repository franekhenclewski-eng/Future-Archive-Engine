/**
 * Synthetic locomotion plan inputs for the plan unit tests (no spec, no catalog): a flat floor (or a floor function),
 * a procedural body and an identity drawer, and a placement built from short action lists.
 */
import type { CharacterPlacement } from '../../src/core/schema.js';
import type { CharacterDef } from '../../src/engines/character/characters.js';
import { measuredLegFor } from '../../src/engines/character/measurements.js';
import {
  GRID_DT,
  footPointsOf,
  gaitBody,
  identityGeometry,
  planCharacter,
  pointKey,
  proceduralGeometry,
  sampleAt,
  type CharacterPlan,
  type Drawer,
  type FloorSampler,
  type MeasuredLeg,
  type PelvisEnvelope,
  type PlanInput,
  type ResolvedTarget,
  type V3,
} from '../../src/engines/character/gait/index.js';

export const flatFloor: FloorSampler = () => ({ y: 0, level: 'floor', single: true });
export const noActing: PelvisEnvelope = { t0: 0, dt: GRID_DT, drop: [], back: [], side: [], bob: [] };

export interface SyntheticOpts {
  /** a figure of the library in place of the synthetic body: its height, gait, procedural geometry and measured leg */
  figure?: CharacterDef;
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
  /** measured identity leg (else the identity drawer has the geometry of the procedural one) */
  identity?: MeasuredLeg;
}

/** PlanInput for one synthetic character. */
export function syntheticInput(o: SyntheticOpts): PlanInput {
  const who = o.figure;
  const H = who?.height ?? o.height ?? 1.75;
  const gait = who?.gait ?? o.gait ?? 1;
  const at = o.at ?? [0, 0, 0];
  const procedural = proceduralGeometry(
    who
      ? { height: H, frame: who.frame, build: who.build, outfitBase: who.outfit.base, kneePads: who.outfit.gear?.includes('knee-pads') }
      : { height: H, frame: 0.5, build: 0.3, outfitBase: 'tech-uniform' },
  );
  const measured = who ? measuredLegFor(who) : o.identity;
  // the identity body of these fixtures is measured: without an own leg it is the procedural figure, its sole and knees too
  const identity = measured ? identityGeometry(procedural, measured) : { ...procedural, foot: { ...procedural.foot, source: 'procedural-fallback' as const } };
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
  return synthetic({ actions: [{ clip: 'walk', start, speed: speed / (extra.figure?.gait ?? 1), path: [[0, 0, length]] }], ...extra });
}

/** Fastest rise (m/s) of the heel over the planted toes before a step of each kind, on the feet that `drawer` draws. */
export function heelRiseSpeeds(plan: CharacterPlan, drawer: Drawer): Array<{ step: string; at: number; speed: number }> {
  const foot = plan.drawers[drawer].foot;
  return plan.stances
    .filter((s) => s.next !== null && s.to > s.ho && s.to < plan.horizon)
    .map((s) => {
      const y = (t: number) => footPointsOf(sampleAt(plan, t, drawer).feet[s.side], foot).heel[1];
      const n = Math.ceil((s.to - s.ho) * 480);
      const h = (s.to - s.ho) / n;
      let speed = 0;
      for (let k = 0; k < n; k++) speed = Math.max(speed, (y(s.ho + (k + 1) * h) - y(s.ho + k * h)) / h);
      return { step: `${s.kind}->${plan.stances[s.next!].kind}.${s.side}`, at: s.to, speed };
    });
}

/** No heel rises faster than that (m/s) before a step in place: a turn step of the largest foot lifts it at 1.08. */
export const STEP_HEEL_SPEED = 1.15;

// ---------------------------------------------------------------------------------------------------------------------
// plan samples as metric input (the plan's own foot: achieved = planned, legs by analytic two-bone IK)

import { plannedSample, type FootContactSample } from '../../src/engines/character/contact-metrics.js';
import { contactSchedule } from '../../src/engines/character/gait/index.js';

/** One metric sample of the plan at time t (frame index `frame`). */
export function planSample(plan: CharacterPlan, t: number, frame: number, drawer: Drawer): FootContactSample {
  return plannedSample(plan, t, frame, drawer);
}

/** Every frame of [0, until] at `fps`. */
export function planSamples(plan: CharacterPlan, fps: number, drawer: Drawer, until = plan.horizon - 1): FootContactSample[] {
  const out: FootContactSample[] = [];
  for (let f = 0; f <= Math.floor(until * fps + 1e-9); f++) out.push(planSample(plan, f / fps, f, drawer));
  return out;
}

/** What the metrics cannot measure of a plan's own samples: the drawn boot of a body whose sole nobody measured. */
export const unmeasuredBody = (plan: CharacterPlan, d: Drawer): string[] =>
  plan.drawers[d].foot.sole ? [] : [`${plan.cast}: the ${d} body was measured without its sole (npm run fae -- characters measure)`];

export { contactSchedule };
