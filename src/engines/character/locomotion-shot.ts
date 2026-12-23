/**
 * The locomotion plans of one shot (Node side, the code the validator and rendering use): resolves the spec into the
 * plan's injected inputs (floor sampler, points, targets, bodies, acting envelopes, horizon) and builds every
 * character's plan, other cast members' roots first (cast targets). A pinned production (src/core/locomotion-pin.ts)
 * keeps legacy locomotion 1.0.0 and gets no plans.
 *
 * The plan's steps depend on the legs and the foot of the drawn body, so they are read here, from the measurements of
 * the character each cast member is drawn as (measurements.ts), and no caller passes them: the sound, the validator, the
 * shot key, the Three.js host and the Cycles contract of every tool plan the same feet.
 *
 * A film asks for the same plan many times (validation, keys, both renderers' payloads, sound, quality control), so the
 * plan of a shot is kept by the hash of its inputs: see `plansOf`.
 */
import crypto from 'node:crypto';
import type { CharacterPlacement, ProductionSpec, Vec3 } from '../../core/schema.js';
import { shotEndSeconds } from '../../core/timeline.js';
import { hashString, shotSeed } from '../../core/math.js';
import { LEGACY_LOCOMOTION_PRODUCTIONS, locomotionModeFor, locomotionVersionFor } from '../../core/locomotion-pin.js';
import { FLOORS, floorAt } from '../render/library/floors.js';
import { resolveAnchor, resolveTarget, type TargetContext, type TargetResolution } from '../render/library/catalog.js';
import { castCharacter } from './cast.js';
import { measuredLegFor } from './measurements.js';
import { actingEnvelope, castSeed } from './runtime/acting-pelvis.js';
import { gaitBody, identityGeometry, planShotCharacters, pointKey, proceduralGeometry, type CharacterPlan, type FloorSampler, type PlanInput, type ResolvedTarget, type V3 } from './gait/index.js';

export interface ShotPlans {
  version: '2.0.0' | '1.0.0';
  mode: 'plan' | 'legacy';
  /** by cast id; empty for a pinned production */
  plans: Record<string, CharacterPlan>;
  /** `@` targets that could not be resolved, with the reason (the validator reports them; the plan skips them) */
  unresolved: Array<{ cast: string; ref: string; reason: string }>;
}

export interface PlanShotOptions {
  /** the pinned productions (default: LEGACY_LOCOMOTION_PRODUCTIONS) */
  pins?: readonly string[];
}

/**
 * The floor of a set as the plan reads it: height, level name, false at the edge between two levels (a range of heights), and the
 * slope of open ground. `seed` of the shot (core/math.ts shotSeed): open ground is drawn from it; without one a set has only what is
 * the same in every shot.
 */
export function floorSampler(envId: string, seed?: number): FloorSampler {
  return (x, z) => {
    const f = floorAt(envId, x, z, seed);
    return { y: f.y, level: f.surface, single: !f.range || f.range[0] === f.range[1], ...(f.slope ? { slope: f.slope } : {}), ...(f.steps ? { steps: f.steps } : {}) };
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
type PlannedShot = ShotInputs & { plans: Record<string, CharacterPlan> };

/** The plan goes on for this long after the shot's end and its last arrival (s): the frames that round past the end. */
const HORIZON_MARGIN = 1;

/** Inputs and plans of one shot: the horizon is max(shot end, last planned arrival) + HORIZON_MARGIN, in spec seconds. */
function planUntilArrival(spec: ProductionSpec, shotIndex: number, first: ShotInputs, start: number): PlannedShot {
  let horizon = start;
  let shot = first;
  for (let pass = 0; ; pass++) {
    const plans = planShotCharacters(shot.inputs);
    const arrival = Math.max(0, ...Object.values(plans).flatMap((p) => p.walks.map((w) => w.tArrive)));
    // (a longer horizon brings the acting of the last seconds into a late walk, which can move its arrival once more)
    if (arrival + HORIZON_MARGIN <= horizon || pass === 3) return { ...shot, plans };
    horizon = arrival + HORIZON_MARGIN;
    shot = inputsUntil(spec, shotIndex, horizon);
  }
}

/** Shots whose plans are kept (the least recently asked for goes first): more than one film has, about 0.1 MB each. */
export const PLANS_KEPT = 64;
const kept = new Map<string, PlannedShot>();
let built = 0;

/** How many shots this process has planned, and how many plans it keeps (tests and the cost bench). */
export const planCacheStats = (): { built: number; kept: number } => ({ built, kept: kept.size });

/**
 * The plans of one shot, built once per different input. The key is the hash of everything the first pass of the plan
 * reads: the inputs of every character (placement, body, drawers with the measured foot, points, targets, acting,
 * heading, horizon) and the set, whose floor is a function of its name and, where it has open ground, of the shot's seed. Later passes only extend the horizon, from the
 * same values. The plan is shared by every caller, so its inputs are copies (inputsUntil: a spec edited afterwards does
 * not reach it) and it is frozen (a caller that writes to it throws instead of changing another's feet).
 */
function plansOf(spec: ProductionSpec, shotIndex: number): PlannedShot {
  const horizon = shotEndSeconds(spec, shotIndex) + HORIZON_MARGIN;
  const first = inputsUntil(spec, shotIndex, horizon);
  const set = spec.shots[shotIndex].environment.template;
  const ground = FLOORS[set]?.ground ? [shotSeed(spec.seed, shotIndex)] : [];
  const text = JSON.stringify([set, ...ground, first]); // (a function has no JSON: the floor is left out)
  const key = crypto.createHash('sha256').update(text).digest('hex');
  let found = kept.get(key);
  if (found) kept.delete(key);
  else {
    found = freezeDeep(planUntilArrival(spec, shotIndex, first, horizon));
    built++;
    if (kept.size >= PLANS_KEPT) kept.delete(kept.keys().next().value!);
  }
  kept.set(key, found);
  return found;
}

function freezeDeep<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v) && !ArrayBuffer.isView(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) freezeDeep(x);
  }
  return v;
}

/** Plan inputs of one shot's characters (exported for the validator, the tests and the exporter). */
export function planInputs(spec: ProductionSpec, shotIndex: number): ShotInputs {
  const { inputs, unresolved } = plansOf(spec, shotIndex);
  return { inputs, unresolved };
}

function inputsUntil(spec: ProductionSpec, shotIndex: number, horizon: number): ShotInputs {
  const shot = spec.shots[shotIndex];
  const envId = shot.environment.template;
  const floor = floorSampler(envId, shotSeed(spec.seed, shotIndex));
  const unresolved: ShotPlans['unresolved'] = [];
  const ctx: TargetContext = { props: shot.props, cast: shot.characters.map((c) => ({ cast: c.cast, holding: c.holding })), seed: shotSeed(spec.seed, shotIndex) };
  const inputs = shot.characters.map((c) => {
    const placement = c as CharacterPlacement;
    // the character as it is drawn: a generated body (cast[].body) has its own legs and foot
    const def = castCharacter(spec, c.cast);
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
    const identity = identityGeometry(procedural, measuredLegFor(def));
    const walk0 = placement.actions.filter((a) => a.clip === 'walk' && a.path?.length).sort((a, b) => a.start - b.start)[0];
    const at = points[pointKey(placement.at as V3 | string)];
    let initialHeading = placement.rotationY;
    if (walk0 && walk0.start <= 0) {
      const first = points[pointKey(walk0.path![0] as V3 | string)];
      initialHeading = Math.atan2(first[0] - at[0], first[2] - at[2]);
    }
    // copies: the plan is kept and frozen (plansOf), and these hold parts of the spec, the catalog and the measurements
    const data = structuredClone({
      envId,
      placement,
      castDef: { id: def.id, height: def.height, gait: def.gait },
      body: gaitBody(def.height, def.gait, procedural.leg),
      drawers: { procedural, identity },
      points,
      targets,
      shotDuration: shot.duration,
      shotEnd: shotEndSeconds(spec, shotIndex),
      acting: actingEnvelope(placement.actions, horizon, def.height, castSeed(hashString(c.cast))),
      initialHeading,
      horizon,
    });
    return { ...data, floor };
  });
  return { inputs, unresolved };
}

/** The locomotion plans of shot `shotIndex` (none for a pinned production). */
export function planShot(spec: ProductionSpec, shotIndex: number, opts: PlanShotOptions = {}): ShotPlans {
  const pins = opts.pins ?? LEGACY_LOCOMOTION_PRODUCTIONS;
  const version = locomotionVersionFor(spec.id, pins);
  const mode = locomotionModeFor(spec.id, pins);
  if (mode === 'legacy') return { version, mode, plans: {}, unresolved: [] };
  const { plans, unresolved } = plansOf(spec, shotIndex);
  return { version, mode, plans, unresolved };
}
