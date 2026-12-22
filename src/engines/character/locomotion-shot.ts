/**
 * The locomotion plans of one shot (Node side, the code the validator and rendering use): resolves the spec into the
 * plan's injected inputs (floor sampler, points, targets, bodies, acting envelopes, horizon) and builds every
 * character's plan, other cast members' roots first (cast targets). A pinned production (src/core/locomotion-pin.ts)
 * keeps legacy locomotion 1.0.0 and gets no plans.
 */
import type { CharacterPlacement, ProductionSpec, Vec3 } from '../../core/schema.js';
import { shotEndSeconds } from '../../core/timeline.js';
import { hashString } from '../../core/math.js';
import { LEGACY_LOCOMOTION_PRODUCTIONS, locomotionModeFor, locomotionVersionFor } from '../../core/locomotion-pin.js';
import { floorAt } from '../render/library/floors.js';
import { resolveAnchor, resolveTarget, type TargetContext, type TargetResolution } from '../render/library/catalog.js';
import { characters } from './characters.js';
import { actingEnvelope, castSeed } from './runtime/acting-pelvis.js';
import {
  gaitBody,
  identityGeometry,
  planShotCharacters,
  pointKey,
  proceduralGeometry,
  type CharacterPlan,
  type FloorSampler,
  type MeasuredLeg,
  type PlanInput,
  type ResolvedTarget,
  type V3,
} from './gait/index.js';

export interface ShotPlans {
  version: '2.0.0' | '1.0.0';
  mode: 'plan' | 'legacy';
  /** by cast id; empty for a pinned production */
  plans: Record<string, CharacterPlan>;
  /** `@` targets that could not be resolved, with the reason (the validator reports them; the plan skips them) */
  unresolved: Array<{ cast: string; ref: string; reason: string }>;
}

export interface PlanShotOptions {
  /** measured identity legs by cast id (else the identity drawer is the procedural fallback) */
  measurements?: Record<string, MeasuredLeg>;
  /** the pinned productions (default: LEGACY_LOCOMOTION_PRODUCTIONS) */
  pins?: readonly string[];
}

/** The floor of a set as the plan reads it: height, level name, and false on stairs (a range of heights). */
export function floorSampler(envId: string): FloorSampler {
  return (x, z) => {
    const f = floorAt(envId, x, z);
    return { y: f.y, level: f.surface, single: !f.range || f.range[0] === f.range[1] };
  };
}

/** A place a character stands or walks to: an anchor, a literal point, or a fixed `@` target (not a moving one). */
function placeOf(envId: string, ref: Vec3 | string, ctx: TargetContext): V3 {
  if (typeof ref !== 'string' || !ref.startsWith('@')) return resolveAnchor(envId, ref) as V3;
  const t = resolveTarget(envId, ref, ctx);
  if (t.kind !== 'static') throw new Error(`a character cannot stand at or walk to "${ref}": it ${t.kind === 'cast' ? 'is another character' : 'moves'}`);
  return t.position as V3;
}

type ShotInputs = { inputs: Array<Omit<PlanInput, 'others'>>; unresolved: ShotPlans['unresolved'] };

/** The plan goes on for this long after the shot's end and its last arrival (s): the frames that round past the end. */
const HORIZON_MARGIN = 1;

/** Inputs and plans of one shot: the horizon is max(shot end, last planned arrival) + HORIZON_MARGIN, in spec seconds. */
function planUntilArrival(spec: ProductionSpec, shotIndex: number, opts: PlanShotOptions): ShotInputs & { plans: Record<string, CharacterPlan> } {
  let horizon = shotEndSeconds(spec, shotIndex) + HORIZON_MARGIN;
  for (let pass = 0; ; pass++) {
    const shot = inputsUntil(spec, shotIndex, opts, horizon);
    const plans = planShotCharacters(shot.inputs);
    const arrival = Math.max(0, ...Object.values(plans).flatMap((p) => p.walks.map((w) => w.tArrive)));
    // (a longer horizon brings the acting of the last seconds into a late walk, which can move its arrival once more)
    if (arrival + HORIZON_MARGIN <= horizon || pass === 3) return { ...shot, plans };
    horizon = arrival + HORIZON_MARGIN;
  }
}

/** Plan inputs of one shot's characters (exported for the tests and the exporter). */
export function planInputs(spec: ProductionSpec, shotIndex: number, opts: PlanShotOptions = {}): ShotInputs {
  const { inputs, unresolved } = planUntilArrival(spec, shotIndex, opts);
  return { inputs, unresolved };
}

function inputsUntil(spec: ProductionSpec, shotIndex: number, opts: PlanShotOptions, horizon: number): ShotInputs {
  const shot = spec.shots[shotIndex];
  const envId = shot.environment.template;
  const floor = floorSampler(envId);
  const unresolved: ShotPlans['unresolved'] = [];
  const ctx: TargetContext = { props: shot.props, cast: shot.characters.map((c) => ({ cast: c.cast, holding: c.holding })) };
  const inputs = shot.characters.map((c) => {
    const placement = c as CharacterPlacement;
    const member = spec.cast.find((m) => m.id === c.cast);
    const def = characters[member?.character ?? ''];
    if (!def) throw new Error(`planShot: cast "${c.cast}" has no known character`);
    const points: Record<string, V3> = {};
    const point = (ref: Vec3 | string) => (points[pointKey(ref as V3 | string)] = placeOf(envId, ref, ctx));
    point(placement.at);
    for (const a of placement.actions) for (const p of a.path ?? []) point(p);
    const targets: Record<string, ResolvedTarget> = {};
    for (const a of placement.actions) {
      if (a.target === undefined) continue;
      const key = pointKey(a.target as V3 | string);
      if (Array.isArray(a.target)) targets[key] = { kind: 'static', position: a.target as V3 };
      else
        try {
          targets[key] = resolveTarget(envId, a.target, ctx) as TargetResolution as ResolvedTarget;
        } catch (e) {
          unresolved.push({ cast: c.cast, ref: a.target, reason: (e as Error).message });
        }
    }
    const procedural = proceduralGeometry({ height: def.height, frame: def.frame, build: def.build, outfitBase: def.outfit.base, kneePads: def.outfit.gear?.includes('knee-pads') });
    const identity = identityGeometry(procedural, opts.measurements?.[c.cast] ?? null);
    const walk0 = placement.actions.filter((a) => a.clip === 'walk' && a.path?.length).sort((a, b) => a.start - b.start)[0];
    const at = points[pointKey(placement.at as V3 | string)];
    let initialHeading = placement.rotationY;
    if (walk0 && walk0.start <= 0) {
      const first = points[pointKey(walk0.path![0] as V3 | string)];
      initialHeading = Math.atan2(first[0] - at[0], first[2] - at[2]);
    }
    return {
      envId,
      placement,
      castDef: { id: member!.character, height: def.height, gait: def.gait },
      body: gaitBody(def.height, def.gait, procedural.leg),
      drawers: { procedural, identity },
      floor,
      points,
      targets,
      shotDuration: shot.duration,
      acting: actingEnvelope(placement.actions, horizon, def.height, castSeed(hashString(c.cast))),
      initialHeading,
      horizon,
    };
  });
  return { inputs, unresolved };
}

/** The locomotion plans of shot `shotIndex` (none for a pinned production). */
export function planShot(spec: ProductionSpec, shotIndex: number, opts: PlanShotOptions = {}): ShotPlans {
  const pins = opts.pins ?? LEGACY_LOCOMOTION_PRODUCTIONS;
  const version = locomotionVersionFor(spec.id, pins);
  const mode = locomotionModeFor(spec.id, pins);
  if (mode === 'legacy') return { version, mode, plans: {}, unresolved: [] };
  const { plans, unresolved } = planUntilArrival(spec, shotIndex, opts);
  return { version, mode, plans, unresolved };
}
