/**
 * The floor under the whole foot. A footprint is a sole, not a point: every part of it needs the floor at the
 * footprint's own height, and a swinging foot must clear the highest floor under it (F_max). What cannot be placed is a
 * `stairs`, `off-floor` or `uneven-floor` issue of the plan, which the validator turns into an error.
 *
 * The floor is asked while the plan is built only: footprints and swing clearances are stored in the plan.
 */
import { worldOf } from './frame.js';
import { footOutline, footOutlineOf, footPoseAt, type FootOutline } from './foot.js';
import { PLAN_WALK } from './params.js';
import { issue, type Builder } from './steps.js';
import type { Drawer, DrawerGeometry, FloorSampler, PitchCurve, Side, Stance, V3 } from './types.js';

/** Height differences up to this are one level (m). */
export const LEVEL_EPS = 1e-3;
/** Free height of a swinging foot over a raised floor in mid swing (m); it fades to 0 at lift and landing. */
const SWING_MARGIN = 5e-3;
/** Spacing of the floor samples under a sole and along a swing (m): anything raised that is wider than this is found. */
const SOLE_STEP = 0.015;

const DRAWER_LIST = ['procedural', 'identity'] as const satisfies readonly Drawer[];

/** The underside of the resting foot, both drawers together: [z, lowest y] every SOLE_STEP, and the half width. */
interface SoleShape {
  points: Array<[number, number]>;
  half: number;
}

function soleShape(outlines: readonly FootOutline[], half: number): SoleShape {
  const cells = new Map<number, [number, number]>();
  let rear: [number, number] = [Infinity, 0];
  let front: [number, number] = [-Infinity, 0];
  for (const o of outlines)
    for (const p of [...o.foot, ...o.toe]) {
      const k = Math.round(p[0] / SOLE_STEP);
      const c = cells.get(k);
      if (!c || p[1] < c[1]) cells.set(k, p);
      if (p[0] < rear[0]) rear = p;
      if (p[0] > front[0]) front = p;
    }
  return { points: [...cells.values(), rear, front], half };
}

interface SoleFloor {
  /** part of the foot has no floor under it */
  off: boolean;
  /** part of the foot is over stairs or a slope */
  slope: boolean;
  /** how far the floor rises into the resting foot, and how far it lies below the sole (m) */
  into: number;
  below: number;
}

/** The floor under a whole sole standing at `origin` with yaw `yaw`. */
function soleFloor(floor: FloorSampler, sole: SoleShape, origin: V3, yaw: number): SoleFloor {
  const out: SoleFloor = { off: false, slope: false, into: 0, below: 0 };
  const n = Math.max(1, Math.ceil((2 * sole.half) / SOLE_STEP));
  for (const [z, y] of sole.points)
    for (let i = 0; i <= n; i++) {
      const p = worldOf(origin, yaw, z, y, -sole.half + (2 * sole.half * i) / n);
      const f = floor(p[0], p[2]);
      if (f.y === null) {
        out.off = true;
        continue;
      }
      if (!f.single) out.slope = true;
      out.into = Math.max(out.into, f.y - p[1]);
      if (y <= LEVEL_EPS) out.below = Math.max(out.below, p[1] - f.y);
    }
  return out;
}

/** The clearance bump of a swing (foot.ts footPoseAt). */
const bumpOf = (u: number): number => 16 * u * u * (1 - u) * (1 - u);

/** The highest floor under a posed foot, how deep the foot is in floor raised above `base` (m), and floor missing under it. */
function floorUnder(points: readonly V3[], floor: FloorSampler, base: number, margin = 0): { top: number; depth: number; off: boolean } {
  let top = -Infinity;
  let depth = 0;
  let off = false;
  for (const p of points) {
    const f = floor(p[0], p[2]);
    if (f.y === null) {
      off = true;
      continue;
    }
    top = Math.max(top, f.y);
    if (f.y > base + LEVEL_EPS) depth = Math.max(depth, f.y + margin - p[1]);
  }
  return { top, depth, off };
}

const mm = (m: number): string => `${(m * 1000).toFixed(0)} mm`;

/** Every footprint of the plan stands on one level under its whole sole (issues where it does not). */
function checkSoles(b: Builder, sole: SoleShape): boolean[] {
  return b.stances.map((st) => {
    const { origin, yaw } = st.footprint;
    const t = Math.max(0, st.hs);
    const name = `footprint ${st.side} at (${origin[0].toFixed(2)}, ${origin[2].toFixed(2)})`;
    const f = soleFloor(b.floor, sole, origin, yaw);
    if (f.off) issue(b, { code: 'off-floor', t, detail: `${name} is outside the set's floor`, value: 0 });
    else if (f.slope) issue(b, { code: 'stairs', t, detail: `${name} is on stairs or a slope`, value: 0 });
    else if (f.into > LEVEL_EPS) issue(b, { code: 'uneven-floor', t, detail: `${name} is partly inside a floor ${mm(f.into)} higher (a level edge under the foot)`, value: f.into });
    else if (f.below > LEVEL_EPS) issue(b, { code: 'uneven-floor', t, detail: `${name} hangs over an edge: the floor under part of the foot is ${mm(f.below)} lower`, value: f.below });
    else return true;
    return false;
  });
}

/**
 * The floor under every foot of the plan, both drawers: whole soles on one level; the heel-strike and push-off rolls
 * out of raised floor; and every swing over the highest floor under it, raising its clearance as far as needed (at most
 * the push-off pitch and leg allow: PLAN_WALK.maxClearance). The highest floor of each swing is stored (floorMax).
 */
export function placeFeet(b: Builder, drawers: Record<Drawer, DrawerGeometry>, pitch: Record<Drawer, PitchCurve>): void {
  const outlines = Object.fromEntries(DRAWER_LIST.map((d) => [d, footOutlineOf(drawers[d].foot)])) as Record<Drawer, FootOutline>;
  const flat = checkSoles(
    b,
    soleShape(
      DRAWER_LIST.map((d) => outlines[d]),
      Math.max(...DRAWER_LIST.map((d) => drawers[d].foot.halfWidth)),
    ),
  );
  const outlineAt = (d: Drawer, side: Side, t: number): V3[] => footOutline(footPoseAt({ stances: b.stances, foot: drawers[d].foot, pitch: pitch[d] }, side, t), drawers[d].foot, outlines[d]);
  b.stances.forEach((st, i) => {
    if (flat[i]) rolls(b, st, outlineAt);
    if (st.next !== null) swing(b, st, b.stances[st.next], outlineAt);
  });
}

type OutlineAt = (d: Drawer, side: Side, t: number) => V3[];

/** The heel-strike and push-off rolls of a stance: the outline must not turn into a raised floor next to the footprint. */
function rolls(b: Builder, st: Stance, outlineAt: OutlineAt): void {
  let depth = 0;
  for (const [t0, t1] of [
    [st.hs, st.ff],
    [st.ho, st.to],
  ])
    if (t0 >= 0 && t1 > t0 && t1 <= b.horizon)
      for (const d of DRAWER_LIST) for (let k = 0; k <= 4; k++) depth = Math.max(depth, floorUnder(outlineAt(d, st.side, t0 + ((t1 - t0) * k) / 4), b.floor, st.footprint.origin[1]).depth);
  if (depth > LEVEL_EPS)
    issue(b, {
      code: 'uneven-floor',
      t: Math.max(0, st.hs),
      detail: `footprint ${st.side} at (${st.footprint.origin[0].toFixed(2)}, ${st.footprint.origin[2].toFixed(2)}) rolls ${mm(depth)} into a raised floor beside it`,
      value: depth,
    });
}

/** The swing from `st` to `nx`: over floor all the way, and above the highest floor under it. */
function swing(b: Builder, st: Stance, nx: Stance, outlineAt: OutlineAt): void {
  if (!nx.swing) return;
  const T = nx.hs - st.to;
  const low = Math.min(st.footprint.origin[1], nx.footprint.origin[1]);
  const N = 48;
  const under = (d: Drawer, k: number, margin = 0) => floorUnder(outlineAt(d, st.side, st.to + (T * k) / N), b.floor, low, margin);
  let top = Math.max(st.footprint.origin[1], nx.footprint.origin[1]);
  let off = false;
  // the corridor first (one drawer, every fourth instant): almost every swing is over one flat level
  for (let k = 0; k <= N; k += 4) {
    const f = under('procedural', k);
    top = Math.max(top, f.top);
    off ||= f.off;
  }
  const at = `the ${st.side} foot at ${st.to.toFixed(2)}s swings`;
  if (off) issue(b, { code: 'off-floor', t: Math.max(0, st.to), detail: `${at} over a place outside the set's floor`, value: 0 });
  nx.swing.floorMax = top;
  if (top <= low + LEVEL_EPS) return;
  const max = PLAN_WALK.maxClearance * b.L;
  for (let round = 0; ; round++) {
    let need = 0;
    for (const d of DRAWER_LIST)
      for (let k = 1; k < N; k++) {
        const bump = bumpOf(k / N);
        const f = under(d, k, SWING_MARGIN * bump);
        top = Math.max(top, f.top);
        // near lift and landing the bump gives no height: only a real depth (not a hair) counts there
        if (f.depth > LEVEL_EPS || bump > 0.1) need = Math.max(need, f.depth / bump);
      }
    nx.swing.floorMax = top;
    if (need <= 1e-6) return;
    if (nx.swing.clearance + need > max || round === 8) {
      issue(b, { code: 'uneven-floor', t: Math.max(0, st.to), detail: `${at} into a floor ${mm(top - low)} higher that it cannot clear`, value: top - low });
      return;
    }
    nx.swing.clearance += need + 1e-6;
  }
}
