/**
 * Ground height of characters: every character stands on the floor of its set *where it stands* — the set's raised
 * levels, platforms and stairs (render/library/floors.ts) — not on one global floor at y = 0.
 *
 *   inside a surface  placed below the local floor (in a tier, inside a platform): error
 *   floating          placed above the local floor where no level or step is: error
 *   outside the set   no floor at all (beyond the walls, off the deck): error
 *   walk level change a walk segment that changes height, or crosses a level edge at the wrong height (the path's
 *                     own height is interpolated between its points, as locomotion does): error
 *   walk on stairs    a walk point or segment sample on stairs or a slope: error (no stair gait exists)
 *
 * The open ground of a set (floors.ts `ground`: the dunes of station-exterior) is drawn from the shot's seed. Anchors on it keep
 * the nominal height 0, and the plan stands a character on the ground whatever height its point has, so every height from the
 * nominal one to the ground is accepted there; the plan refuses footprints that the ground does not allow (story/locomotion.ts).
 *
 * Seated characters stand on the floor under the seat (their `at`), so they are checked the same way. A point given as
 * a fixed `@` target (a prop's point, resolveTarget) is checked like an anchor; `@cast…` and moving targets are not
 * positions of the character itself and are skipped. Tolerance: GROUND_TOLERANCE.
 *
 * Scope: "walk on stairs" and the check of `@` points belong to locomotion 2.0.0, so they apply to the productions it
 * draws, and so does the open ground. A production pinned to legacy locomotion (src/core/locomotion-pin.ts, ARCHIVE 001–003)
 * validates as it did when it was made: legacy walks on stairs at the interpolated height, its `@` points are not checked
 * here, and it stands at the height of its point, which on open ground is not that of the drawn one.
 *
 * Regression: the reference suite's S02 first placed the operator at y = 0 inside the control centre's +0.35 m tier
 * (docs/RENDER_BASELINE.md); nothing caught it.
 */
import type { PointRef, ProductionSpec } from '../../core/schema.js';
import { locomotionModeFor } from '../../core/locomotion-pin.js';
import { shotSeed } from '../../core/math.js';
import { floorAt, resolveAnchor, resolveTarget } from '../render/index.js';
import type { Issue } from './text.js';

/** Height mismatch accepted between a character's feet and the floor under them (m). */
export const GROUND_TOLERANCE = 0.03;
/** Spacing of the samples along a walk segment (m). */
const STEP = 0.1;

type V3 = [number, number, number];

function check(envId: string, p: V3, seed?: number): string | null {
  const f = floorAt(envId, p[0], p[2], seed);
  const at = `(${p.map((v) => v.toFixed(2)).join(', ')})`;
  if (f.y === null || !f.range) return `stands outside the set's floor at ${at}`;
  // (open ground: anything between the nominal height and the drawn one)
  const [lo, hi] = f.slope ? [Math.min(0, f.y), Math.max(0, f.y)] : f.range;
  if (p[1] < lo - GROUND_TOLERANCE) return `is ${(lo - p[1]).toFixed(2)} m inside the ${f.surface} at ${at} (floor there y = ${f.y})`;
  if (p[1] > hi + GROUND_TOLERANCE) return `floats ${(p[1] - hi).toFixed(2)} m above the ${f.surface} at ${at} (floor there y = ${f.y})`;
  return null;
}

/** Locomotion 2.0.0 has no stair gait: a walk may not touch stairs or a slope (a range of floor heights). */
function stairs(envId: string, p: V3): string | null {
  const f = floorAt(envId, p[0], p[2]);
  if (!f.range || f.range[0] === f.range[1]) return null;
  return `crosses the ${f.surface} at (${p.map((v) => v.toFixed(2)).join(', ')}): stairs and slopes are not walkable (locomotion has no stair gait)`;
}

export function groundIssues(spec: ProductionSpec): Issue[] {
  const out: Issue[] = [];
  const plan = locomotionModeFor(spec.id) === 'plan';
  spec.shots.forEach((shot, index) => {
    const envId = shot.environment.template;
    const seed = plan ? shotSeed(spec.seed, index) : undefined;
    const pos = (ref: PointRef): V3 | null => {
      try {
        if (typeof ref === 'string' && ref.startsWith('@')) {
          if (!plan) return null;
          // a fixed target (a prop's point) is a place like an anchor; another character or a moving target is not
          const t = resolveTarget(envId, ref, { props: shot.props, cast: shot.characters });
          return t.kind === 'static' ? (t.position as V3) : null;
        }
        return resolveAnchor(envId, ref as V3 | string) as V3;
      } catch {
        return null; // unknown anchors are reported by the validator itself
      }
    };
    for (const c of shot.characters) {
      const seen = new Set<string>();
      const report = (msg: string | null) => {
        if (!msg || seen.has(msg)) return;
        seen.add(msg);
        out.push({ severity: 'error', shot: shot.id, message: `character ${c.cast} ${msg}` });
      };
      const at = pos(c.at);
      if (at) report(check(envId, at, seed));
      for (const a of c.actions) {
        if (a.clip !== 'walk' || !a.path?.length) continue;
        const pts = [at, ...a.path.map(pos)].filter((p): p is V3 => p !== null);
        for (let i = 0; i < pts.length; i++) {
          if (i > 0) {
            // the segment in between: interpolated height against the floor at every sample
            const [p, q] = [pts[i - 1], pts[i]];
            const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[2] - p[2]) / STEP));
            for (let k = 1; k < n; k++) {
              const u = k / n;
              const s: V3 = [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
              const m = check(envId, s, seed) ?? (plan ? stairs(envId, s) : null);
              if (m) {
                report(`walks through a level change: ${m.replace(/^is |^floats |^stands /, '')}`);
                break;
              }
            }
          }
          if (i > 0 || !at) report(check(envId, pts[i], seed) ?? (plan && i > 0 ? stairs(envId, pts[i]) : null));
        }
      }
    }
  });
  return out;
}
