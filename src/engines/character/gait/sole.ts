/**
 * Which vertices of a boot the foot-contact metrics follow (contact-metrics.ts): one rule for every reader of a drawn foot.
 * The Three.js runtime applies it to the model it draws (render/runtime/feet.ts), the identity build to the finished asset
 * whose sole it records (cycles/identity-sole.ts, FootGeometry.sole), and Blender has it in Python (contact_probe.py
 * `sole_vertices`; tests/sole-rule.test.ts keeps the two in step). Pure.
 */
import type { FootGeometry, Side, V3 } from './types.js';

/** Height above the plane an undeformed foot rests on up to which a vertex of a segment belongs to its tread (m). */
const TREAD = 1e-3;
/** The steepest resting plane looked for (rise over run): a boot that is mounted more tilted than this has no tread. */
const SLOPE = 0.35;
/** Share of a segment's weight from which a skinned vertex moves with that segment alone. */
export const RIGID = 0.98;

/** A vertex of the undeformed foot. */
export interface RestVertex {
  /** position in the sole frame: x to the character's left, y up from the sole plane, z forward from the ankle */
  p: V3;
  segment: 'foot' | 'toe';
  /** it moves with its segment alone (not blended with a neighbour) */
  rigid: boolean;
}

/** The vertices of a foot that are sampled: whole regions for their lowest point, single sole vertices for their path. */
export interface ChosenVertices<V> {
  regions: Record<'heel' | 'ball' | 'toe', V[]>;
  /** each group ordered medial, lateral, the rear pair before the front pair; there as a whole when it has 2, 4 and 4 */
  sole: Record<'heel' | 'foot' | 'toe', V[]>;
}

/**
 * The plane an undeformed foot rests on when it is put down as a rigid body with its weight at (x, z): of the planes
 * below every vertex, the one that is highest there. Returned as the height of a point above it. An arched sole touches
 * it at the heel and the ball only; a boot that is built tilted or raised still lies on it with its whole tread.
 */
function restingPlane(rest: readonly RestVertex[], x: number, z: number): (p: V3) => number {
  const under = (a: number, b: number): number => rest.reduce((m, { p }) => Math.min(m, p[1] - a * (p[0] - x) - b * (p[2] - z)), Infinity);
  /** the maximum of a concave function over the slopes */
  const best = (f: (s: number) => number): number => {
    let [lo, hi] = [-SLOPE, SLOPE];
    for (let i = 0; i < 28; i++) {
      const third = (hi - lo) / 3;
      if (f(lo + third) < f(hi - third)) lo += third;
      else hi -= third;
    }
    return (lo + hi) / 2;
  };
  const along = (a: number) => best((b) => under(a, b));
  const a = best((s) => under(s, along(s)));
  const b = along(a);
  const y = under(a, b);
  return (p) => p[1] - a * (p[0] - x) - b * (p[2] - z) - y;
}

/**
 * Choose what to sample on an undeformed foot: every vertex of its regions (for their lowest point), and the corners of
 * the tread of its two segments. The tread is found from the plane the foot rests on, not from the sole plane of the
 * plan, so a boot that is mounted raised, tilted or pitched is sampled at the same places as a correct one and the
 * metrics see where they are drawn.
 */
export function chooseVertices<V extends RestVertex>(rest: readonly V[], g: Pick<FootGeometry, 'heelPivot' | 'mtp'>, side: Side): ChosenVertices<V> {
  const [pz, py] = g.heelPivot;
  const split = (pz + g.mtp[0]) / 2;
  const foot = rest.filter((v) => v.segment === 'foot');
  const toe = rest.filter((v) => v.segment === 'toe');
  const range = (list: readonly number[]): [number, number] => [list.reduce((m, x) => Math.min(m, x), Infinity), list.reduce((m, x) => Math.max(m, x), -Infinity)];
  const [left, right] = range(rest.map((v) => v.p[0]));
  const above = restingPlane(rest, (left + right) / 2, split);
  // the left foot's medial side is −x (x points to the character's left)
  const outward = { medial: side === 'L' ? -1 : 1, lateral: side === 'L' ? 1 : -1 };
  /** The corners of a segment's tread: medial and lateral of each end; with `cost` the cheapest vertex of each half. */
  const corners = (segment: readonly V[], ends: ReadonlyArray<'rear' | 'front'>, cost?: (v: V) => number): V[] => {
    const own = segment.filter((v) => v.rigid);
    const [x0, x1] = range(own.map((v) => v.p[0]));
    const floor = range(own.map((v) => above(v.p)))[0];
    const tread = own.filter((v) => above(v.p) <= floor + TREAD);
    const [z0, z1] = range(tread.map((v) => v.p[2]));
    const out: V[] = [];
    for (const end of ends)
      for (const edge of ['medial', 'lateral'] as const) {
        const aside = (v: V) => (v.p[0] - (x0 + x1) / 2) * outward[edge];
        const half = tread.filter((v) => aside(v) > 0);
        // the corner: far out and far along, each in shares of the segment's size
        const by = cost ?? ((v: V) => -aside(v) / (x1 - x0) - ((end === 'front' ? v.p[2] - z0 : z1 - v.p[2]) / (z1 - z0 || 1)) * 0.5);
        if (half.length) out.push(half.reduce((a, b) => (by(b) < by(a) ? b : a)));
      }
    return out;
  };
  return {
    regions: { heel: foot.filter((v) => v.p[2] < split), ball: foot.filter((v) => v.p[2] >= split), toe },
    sole: {
      heel: corners(foot, ['rear'], (v) => Math.hypot(v.p[2] - pz, v.p[1] - py)),
      foot: corners(foot, ['rear', 'front']),
      toe: corners(toe, ['rear', 'front']),
    },
  };
}
