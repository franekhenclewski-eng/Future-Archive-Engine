/**
 * Grasp visualization (internal Stage 2 Part IV, global stage 3; docs/character-system/GRASP_VISUALIZATION.md): a
 * solved grasp as a list of simple primitives in the object frame, drawn the same way by Cycles (grasp_views.py) and
 * Three.js (grasp-view.ts).
 *
 * What is drawn is what the solver measured:
 *  - the object's shape and its forbidden zones (translucent red);
 *  - each digit's axis segments at the solver's radius, with a sphere at every joint (a capsule chain);
 *  - the palm as a slab through its four corners;
 *  - one marker per digit at its nearest surface point: green touching, amber required but not touching, red over the
 *    penetration limit, grey for a digit that is free in this strategy.
 *
 * Static: a resolved hold, not reach, approach, release or arm IK (out of scope in Part IV). Pure: no renderer here.
 */
import { DIGITS, type Vec3 } from '../grip-measure.js';
import type { PropShape } from './props.js';
import { GRASP_STRATEGIES, type GraspSolution, type InteractionObject } from './grasp.js';

export const GRASP_SCENE_VERSION = '1.0.0';

export type GraspPrim =
  | { kind: 'obox'; role: 'object' | 'forbidden' | 'palm'; centre: Vec3; axes: [Vec3, Vec3, Vec3]; half: Vec3; colour: string; opacity: number }
  | { kind: 'cyl'; role: 'object' | 'forbidden' | 'digit'; a: Vec3; b: Vec3; radius: number; colour: string; opacity: number }
  | { kind: 'sphere'; role: 'object' | 'forbidden' | 'digit' | 'contact'; centre: Vec3; radius: number; colour: string; opacity: number };

export interface GraspScene {
  version: string;
  object: string;
  intent: string;
  verdict: GraspSolution['verdict'];
  prims: GraspPrim[];
  /** centre and radius of everything drawn (object frame), for framing */
  bounds: { centre: Vec3; radius: number };
  /** contact markers, in drawing order, for the legend and the tests */
  contacts: Array<{ side: 'L' | 'R'; digit: string; state: 'touching' | 'missing' | 'penetrating' | 'free' }>;
}

export const GRASP_COLOURS = { object: '#8c9299', forbidden: '#c0392b', hand: '#c99a7f', touching: '#27ae60', missing: '#e6a23c', penetrating: '#e01e1e', free: '#9aa0a6' };

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => mul(a, 1 / (len(a) || 1));
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

type Shape = PropShape;

function shapePrims(s: Shape, at: Vec3, role: 'object' | 'forbidden'): GraspPrim[] {
  const colour = role === 'object' ? GRASP_COLOURS.object : GRASP_COLOURS.forbidden;
  const opacity = role === 'object' ? 1 : 0.35;
  if (s.kind === 'box') return [{ kind: 'obox', role, centre: at, axes: [X, Y, Z], half: mul(s.size, 0.5), colour, opacity }];
  if (s.kind === 'sphere') return [{ kind: 'sphere', role, centre: at, radius: s.radius, colour, opacity }];
  const ax = s.axis === 'x' ? X : s.axis === 'y' ? Y : Z;
  return [{ kind: 'cyl', role, a: add(at, mul(ax, -s.length / 2)), b: add(at, mul(ax, s.length / 2)), radius: s.radius, colour, opacity }];
}

export function graspScene(obj: InteractionObject, sol: GraspSolution): GraspScene {
  const prims: GraspPrim[] = [];
  const parts = obj.shape.kind === 'compound' ? obj.shape.parts.map((p) => ({ shape: p.shape, at: p.at })) : [{ shape: obj.shape as Shape, at: [0, 0, 0] as Vec3 }];
  for (const p of parts) prims.push(...shapePrims(p.shape as Shape, p.at, 'object'));
  for (const z of obj.forbidden) prims.push(...shapePrims(z.shape as Shape, z.at, 'forbidden'));
  const contacts: GraspScene['contacts'] = [];
  for (const h of sol.hands) {
    const st = GRASP_STRATEGIES[h.strategy];
    for (const d of DIGITS) {
      const r = h.digits[d];
      if (!r?.bones?.length) continue;
      if (d === 'palm') {
        const [c0, c1, c2, c3] = r.bones as [Vec3, Vec3, Vec3, Vec3];
        const across = sub(c1, c0);
        const along = sub(c3, c0);
        const n = unit(cross(across, along)); // right-handed (across, along, n): a rotation in both renderers
        const centre = mul(add(add(c0, c1), add(c2, c3)), 0.25);
        // the corners lie on the palm's mid-plane (palmPoints): the slab is the palm thickness about it
        prims.push({ kind: 'obox', role: 'palm', centre, axes: [unit(across), unit(along), n], half: [len(across) / 2, len(along) / 2, r.radius ?? 0.01], colour: GRASP_COLOURS.hand, opacity: 1 });
      } else {
        const rad = r.radius ?? 0.008;
        for (let i = 0; i + 1 < r.bones.length; i++) prims.push({ kind: 'cyl', role: 'digit', a: r.bones[i]!, b: r.bones[i + 1]!, radius: rad, colour: GRASP_COLOURS.hand, opacity: 1 });
        for (const b of r.bones) prims.push({ kind: 'sphere', role: 'digit', centre: b, radius: rad, colour: GRASP_COLOURS.hand, opacity: 1 });
      }
      const required = !!st?.required.includes(d);
      const state = r.penetration > 0.001 ? 'penetrating' : r.touching ? 'touching' : required ? 'missing' : 'free';
      contacts.push({ side: h.side, digit: d, state });
      if (state !== 'free') prims.push({ kind: 'sphere', role: 'contact', centre: r.point, radius: 0.0035, colour: GRASP_COLOURS[state], opacity: 1 });
    }
  }
  const pts: Vec3[] = prims.flatMap((p) => (p.kind === 'cyl' ? [p.a, p.b] : p.kind === 'sphere' ? [p.centre] : [add(p.centre, p.half), sub(p.centre, p.half)]));
  const lo = [0, 1, 2].map((i) => Math.min(...pts.map((p) => p[i]!))) as Vec3;
  const hi = [0, 1, 2].map((i) => Math.max(...pts.map((p) => p[i]!))) as Vec3;
  const centre = mul(add(lo, hi), 0.5);
  return { version: GRASP_SCENE_VERSION, object: obj.id, intent: sol.intent, verdict: sol.verdict, prims, bounds: { centre, radius: len(sub(hi, lo)) / 2 }, contacts };
}
