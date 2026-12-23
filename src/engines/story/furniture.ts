/**
 * Feet and furniture: a warning for every character whose planned feet stand in, or go through, what stands on the floor
 * of its set (render/library/floors.ts `objects`: desks, stools, racks, crates, stilts …). Both drawers' feet are looked
 * at, in every stance and through every swing below the height of a shoe.
 *
 * Only the foot is judged, on the outlines of the table: legs against a desk top, and the props of a shot, are looked at
 * on the drawn set by tests/cast-clear-of-set.test.ts for every committed production.
 *
 * Scope: the productions drawn by locomotion 2.0.0 (src/core/locomotion-pin.ts). Regression: the guard of
 * testbed-hybrid-control S01 stood in the star of an operator's stool.
 */
import type { ProductionSpec } from '../../core/schema.js';
import { shotSeed } from '../../core/math.js';
import { shotEndSeconds } from '../../core/timeline.js';
import { locomotionModeFor, LEGACY_LOCOMOTION_PRODUCTIONS } from '../../core/locomotion-pin.js';
import { footOutline, planShot, sampleAt, type CharacterPlan } from '../character/index.js';
import { floorAt, inShape, objectsIn, resolveTarget, type SetObject } from '../render/index.js';
import type { Issue } from './text.js';

/** Height of a shoe over the floor (m): a foot that swings higher passes over a crate's edge, not through it. */
const SHOE = 0.08;
/** Time between two looks at the feet (s). */
const STEP = 0.1;
/** No point of a shoe is further than this from its sole's origin (m). */
const REACH = 0.4;

/** Can a shoe with its sole's origin at (x, z) touch the object? Distance to the object's bounding circle. */
function near({ shape: s }: SetObject, x: number, z: number): boolean {
  const [cx, cz, r] =
    'box' in s
      ? [(s.box[0] + s.box[2]) / 2, (s.box[1] + s.box[3]) / 2, Math.hypot(s.box[2] - s.box[0], s.box[3] - s.box[1]) / 2]
      : 'turned' in s
        ? [s.turned[0], s.turned[1], Math.hypot(s.turned[2], s.turned[3]) / 2]
        : 'ring' in s
          ? [s.ring[0], s.ring[1], s.ring[3]]
          : s.disc;
  return Math.hypot(x - cx, z - cz) < r + REACH;
}

export interface FurnitureIssueOptions {
  /** the pinned productions (default: LEGACY_LOCOMOTION_PRODUCTIONS) */
  pins?: readonly string[];
  /** shots not to look at (they have errors that make them unrenderable) */
  skip?: ReadonlySet<string>;
  /** plans that `locomotionIssues` made of this spec, by shot index; a shot without one is planned here */
  plans?: ReadonlyMap<number, Record<string, CharacterPlan>>;
}

export function furnitureIssues(spec: ProductionSpec, opts: FurnitureIssueOptions = {}): Issue[] {
  const pins = opts.pins ?? LEGACY_LOCOMOTION_PRODUCTIONS;
  if (locomotionModeFor(spec.id, pins) === 'legacy') return [];
  const out: Issue[] = [];
  spec.shots.forEach((shot, i) => {
    const envId = shot.environment.template;
    if (opts.skip?.has(shot.id) || !shot.characters.length) return;
    const seed = shotSeed(spec.seed, i);
    const objects = objectsIn(envId, shot.characters, (ref) => {
      if (typeof ref !== 'string') return ref;
      const target = resolveTarget(envId, ref, { props: shot.props, cast: shot.characters, seed });
      return target.kind === 'static' ? target.position : null;
    });
    if (!objects.length) return;
    let plans: Record<string, CharacterPlan>;
    try {
      plans = opts.plans?.get(i) ?? planShot(spec, i, { pins }).plans;
    } catch {
      return; // reported by the locomotion rules
    }
    for (const [cast, plan] of Object.entries(plans)) {
      const drawers = Object.keys(plan.drawers) as Array<keyof CharacterPlan['drawers']>;
      const found = new Set<string>();
      const planted = new Set<string>();
      for (let t = 0; t <= shotEndSeconds(spec, i) + 1e-9; t += STEP)
        for (const drawer of drawers) {
          const { feet } = sampleAt(plan, t, drawer);
          for (const side of ['L', 'R'] as const) {
            const pose = JSON.stringify([drawer, side, feet[side].sole, feet[side].toe]);
            if (planted.has(pose)) continue; // a planted foot is looked at once
            planted.add(pose);
            const [ox, , oz] = feet[side].sole.origin;
            const around = objects.filter((o) => !found.has(o.name) && near(o, ox, oz));
            if (!around.length) continue;
            for (const [x, y, z] of footOutline(feet[side], plan.drawers[drawer].foot)) {
              const object = around.find((o) => inShape(o.shape, x, z))?.name;
              if (!object || found.has(object)) continue;
              const floor = floorAt(envId, x, z, seed).range;
              if (!floor || y > floor[1] + SHOE) continue;
              found.add(object);
              out.push({ severity: 'warning', shot: shot.id, message: `character ${cast} has a foot in the ${object} of the set at (${x.toFixed(2)}, ${z.toFixed(2)}), ${t.toFixed(1)}s` });
            }
          }
        }
    }
  });
  return out;
}
