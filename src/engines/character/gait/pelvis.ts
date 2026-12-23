/**
 * Pelvis of the plan, per drawer, on the fixed 240 Hz grid.
 *
 * Target hip-centre height = standing height + gait bob − acting drop + acting bob; horizontal = acting back/side in
 * the heading frame + gait sway. Reach: for every foot, the hip joint (hip centre ± hipHalfWidth, rotated by the
 * pelvis yaw, raised/lowered by the list) must stay within LEG_REACH·(thigh + shin) of its ankle target. The excess
 * height over that bound is dilated (running maximum over ±PELVIS_DROP_WINDOW) and Hann-averaged over the same window
 * (≥ the excess everywhere), then subtracted: the pelvis drops just enough, smoothly. The acting envelope is part of
 * the contract pelvis, so no consumer adds the clip pelvis offsets again.
 *
 * Sitting (sitting.ts), the pelvis rests level on the seat, the hip centre at its seated height (posture.ts
 * HIP_ABOVE_SEAT), without gait, acting or reach drop; on the way there and back it is a blend of the two by the seat
 * weight. A seat from which a leg cannot reach its footprint is unreachable.
 *
 * In a run (run.ts) the bob is the flight and the spring of the stances, and the drop is planned over a whole step on both
 * sides, so that it is the same through a flight: the pelvis falls as a free body.
 */
import { DEG, GRID_DT, dist3, fwd, gridCount, leftOf, onPrint, originAboutPivot, pitchPoint, r6, smoother } from './frame.js';
import { footPoseAt, type FootContext } from './foot.js';
import { LEG_REACH, PELVIS_DROP_WINDOW, PLAN_RUN, PLAN_WALK } from './params.js';
import { runCadence, runLimits } from './run.js';
import { highestHeel } from './standing.js';
import type { Builder } from './steps.js';
import type { DrawerGeometry, PelvisCurve, PelvisEnvelope, PlannedSit, Side, V3 } from './types.js';

/** Walk-cycle state at t: phase in steps, double support, and the phases of a right heel strike and a left mid-stance. */
export interface CycleState {
  phi: number;
  ds: number;
  phiRightHS: number;
  phiLeftMid: number;
}

export interface PelvisInputs {
  horizon: number;
  L: number;
  stanceHalfWidth: number;
  heading: (t: number) => number;
  root: (t: number) => V3;
  speed: (t: number) => number;
  cycle: (t: number) => CycleState | null;
  /** with a run in a walk: how far the character runs (0 a walk, 1 a run), and the height of the pelvis in a run (run.ts runBob) */
  run?: { pace: (t: number) => number; bob: (t: number) => number };
  acting: PelvisEnvelope;
  kneels?: Kneel[];
  sits?: readonly PlannedSit[];
  /** height of open ground; null on a built floor, whose level is that of the root */
  ground?: (x: number, z: number) => number | null;
}

/**
 * A sitting character at t: `weight` 0 (standing) to 1 (on the seat), the place of its hips from the root (world axes,
 * without gait and acting) and their height on the seat (world). Null before its first sit.
 */
export function seatAt(sits: readonly PlannedSit[], t: number): { weight: number; x: number; z: number; hipY: number } | null {
  let s: PlannedSit | null = null;
  for (const x of sits) if (x.step[0] <= t) s = x;
  if (!s) return null;
  const part = ([t0, t1]: [number, number]) => (t1 > t0 ? smoother((t - t0) / (t1 - t0)) : t < t0 ? 0 : 1);
  const [step, down, up, home] = [part(s.step), part(s.down), part(s.up), part(s.home)];
  const weight = down * (1 - up);
  const at = (i: 0 | 1) => s.from[i] + (s.front[i] - s.from[i]) * step + (s.seat[i] - s.front[i]) * weight + (s.to[i] - s.front[i]) * home;
  return { weight, x: at(0), z: at(1), hipY: s.hipY };
}

/** A kneel (acting.ts): while it holds, the pelvis is `back` behind the root and as high as the kneeling knee needs. */
export interface Kneel {
  /** the side whose knee is on the floor, and the time from which and until which the pose is complete */
  side: Side;
  full: number;
  until: number;
  back: number;
  /** share of the pose at time t */
  weight: (t: number) => number;
}

export interface PelvisResult {
  curve: PelvisCurve;
  maxDrop: number;
  minMargin: number;
  unreachable: number[];
}

/** Leg reach used to build the pelvis (a hair inside LEG_REACH so that interpolation between grid points stays inside). */
export const buildReach = (leg: DrawerGeometry['leg']): number => LEG_REACH * (leg.thigh + leg.shin) * (1 - 2e-4);

/** How much further a leg may reach in a run than in a walk. */
const reachScale = (pace: number): number => 1 + pace * (PLAN_RUN.reach / LEG_REACH - 1);

export function envAt(e: PelvisEnvelope, ch: 'drop' | 'back' | 'side' | 'bob', t: number): number {
  const a = e[ch];
  if (!a.length) return 0;
  const x = Math.min(Math.max((t - e.t0) / e.dt, 0), a.length - 1);
  const i = Math.min(Math.floor(x), a.length - 2);
  if (i < 0) return a[0];
  return a[i] + (a[i + 1] - a[i]) * (x - i);
}

/** Hip-centre height of a character standing on footprints at ± `halfWidth`: the rest height, as far as the legs reach. */
export function standingHeight(geo: DrawerGeometry, halfWidth: number, reach = buildReach(geo.leg)): number {
  const lateral = Math.abs(geo.leg.hipHalfWidth - halfWidth);
  return Math.min(geo.leg.hipHeight, geo.foot.ankle + Math.sqrt(Math.max(0, reach * reach - lateral * lateral))) - 0.003;
}

/** The knee joint of a leg from `hip` to `ankle`, bent toward the foot's forward direction, as both renderers solve it (runtime/legs.ts, legs.py). */
export function kneeOf(hip: V3, ankle: V3, footYaw: number, thigh: number, shin: number): V3 {
  const D = dist3(hip, ankle);
  const d = Math.min(Math.max(D, Math.abs(thigh - shin) + 1e-9), thigh + shin);
  const w: V3 = [(ankle[0] - hip[0]) / D, (ankle[1] - hip[1]) / D, (ankle[2] - hip[2]) / D];
  const f = fwd(footYaw);
  const along = f[0] * w[0] + f[2] * w[2];
  const n: V3 = [f[0] - along * w[0], -along * w[1], f[2] - along * w[2]];
  const len = Math.hypot(...n);
  const cos = Math.min(1, Math.max(-1, (thigh * thigh + d * d - shin * shin) / (2 * thigh * d)));
  const sin = Math.sqrt(1 - cos * cos);
  return [0, 1, 2].map((i) => hip[i] + thigh * (cos * w[i] + (sin * n[i]) / len)) as V3;
}

/** World positions of the two hip joints for a hip centre, heading, pelvis yaw and list. */
export function hipJoints(centre: V3, heading: number, yaw: number, list: number, hipHalfWidth: number): Record<Side, V3> {
  const l = leftOf(heading + yaw);
  const dy = hipHalfWidth * Math.sin(list);
  const c = hipHalfWidth * Math.cos(list);
  return {
    L: [centre[0] + l[0] * c, centre[1] + dy, centre[2] + l[2] * c],
    R: [centre[0] - l[0] * c, centre[1] - dy, centre[2] - l[2] * c],
  };
}

/** Where the hips are off the root (world axes) at t and heading h, `sway` beside where the acting has them, and the sit of that moment. */
function hipPlace(inp: PelvisInputs, t: number, h: number, sway = 0): { x: number; z: number; sit: ReturnType<typeof seatAt> } {
  const sit = inp.sits?.length ? seatAt(inp.sits, t) : null;
  const stands = 1 - (sit?.weight ?? 0);
  let back = envAt(inp.acting, 'back', t);
  for (const k of inp.kneels ?? []) back += k.back * k.weight(t);
  back *= stands;
  const side = (envAt(inp.acting, 'side', t) + sway) * stands;
  const F = fwd(h);
  const l = leftOf(h);
  return { x: (sit?.x ?? 0) - F[0] * back + l[0] * side, z: (sit?.z ?? 0) - F[2] * back + l[2] * side, sit };
}

/**
 * Push-off per drawer: at toe off the hip (where the seat and the acting have it, at its standing height without reach drop)
 * must still reach the ankle of a foot that it has left behind; the heel rises about the MTP line as far as needed, from the
 * gait's toeOff up to the foot's toeLimit, and in a step in place as far as its heel has time to (standing.ts HEEL_RATE). The
 * pelvis drop takes the rest. A foot in front of the hips is lifted at the gait's toeOff: a body that steps back does not
 * leave over the toes.
 */
export function raisePushOff(b: Builder, geo: DrawerGeometry, inp: PelvisInputs): number[] {
  const reach = buildReach(geo.leg) * 0.999;
  const h0 = standingHeight(geo, b.hw, reach);
  return b.toeOff.map((base, i) => {
    const st = b.stances[i];
    // (from one turn step to the next the foot is lifted flat; the last one pushes off into the walk like any other)
    if (base <= 0 || st.next === null || st.contact === 'toes' || (st.kind === 'turn' && b.stances[st.next].kind === 'turn')) return base;
    const root = inp.root(st.to);
    const heading = inp.heading(st.to);
    const place = hipPlace(inp, st.to, heading);
    const hip = hipJoints([root[0] + place.x, root[1] + h0, root[2] + place.z], heading, 0, 0, geo.leg.hipHalfWidth)[st.side];
    const ahead = fwd(st.footprint.yaw);
    if ((hip[0] - st.footprint.origin[0]) * ahead[0] + (hip[2] - st.footprint.origin[2]) * ahead[2] <= 0) return base;
    const ankleAt = (theta: number): V3 => {
      const [oz, oy] = originAboutPivot(geo.foot.mtp, -theta);
      const [az, ay] = pitchPoint(0, geo.foot.ankle, -theta);
      return onPrint(st.footprint, oz + az, oy + ay);
    };
    const fits = (theta: number) => dist3(hip, ankleAt(theta)) <= reach;
    const most = Math.max(base, Math.min(geo.foot.toeLimit, highestHeel(b, i)));
    if (fits(base)) return base;
    if (!fits(most)) return most;
    let lo = base;
    let hi = most;
    for (let k = 0; k < 30; k++) {
      const m = (lo + hi) / 2;
      if (fits(m)) hi = m;
      else lo = m;
    }
    return hi;
  });
}

interface HipState {
  /** the seat weight (seatAt); at 1 the pelvis rests on the seat: `want` is where it is, whatever the legs reach */
  seat: number;
  /** horizontal pelvis offset (world), pelvis yaw and list */
  ox: number;
  oz: number;
  yaw: number;
  list: number;
  /** wanted hip-centre height above the root, and the largest one that keeps both ankles within reach */
  want: number;
  reachable: number;
  /** a foot is beyond reach at any hip height */
  beyond: boolean;
  ankles: Record<Side, V3>;
}

/** The hips at time t (heading h): where the gait and the acting want them and how high the legs let them be. */
function hipStateAt(inp: PelvisInputs, geo: DrawerGeometry, feet: FootContext, t: number, h: number, falls: readonly number[] = []): HipState {
  const pace = inp.run?.pace(t) ?? 0;
  const reach = buildReach(geo.leg) * reachScale(pace);
  const h0 = standingHeight(geo, inp.stanceHalfWidth);
  const root = inp.root(t);
  const w = smoother(inp.speed(t) / 0.5);
  const cy = inp.cycle(t);
  const of = (k: 'sway' | 'pelvisRotation' | 'pelvisList') => (pace > 0 ? (1 - pace) * PLAN_WALK[k] + pace * PLAN_RUN[k] : PLAN_WALK[k]);
  const walkBob = cy ? ((-PLAN_WALK.bob * inp.L) / 2) * w * Math.cos(2 * Math.PI * (cy.phi + cy.ds / 2)) : 0;
  const bob = pace > 0 ? (1 - pace) * walkBob + pace * (PLAN_RUN.rise * inp.L + inp.run!.bob(t)) : walkBob;
  const sway = cy ? ((of('sway') * inp.L) / 2) * w * Math.cos(Math.PI * (cy.phi - cy.phiLeftMid)) : 0;
  const yaw = cy ? (of('pelvisRotation') / 2) * DEG * w * Math.cos(Math.PI * (cy.phi - cy.phiRightHS)) : 0;
  const list = cy ? (of('pelvisList') / 2) * DEG * w * Math.cos(Math.PI * (cy.phi - cy.phiLeftMid)) : 0;
  const { x: ox, z: oz, sit } = hipPlace(inp, t, h, sway);
  const seat = sit?.weight ?? 0;
  const fall = (inp.kneels ?? []).reduce((sum, k, i) => sum + (falls[i] ?? 0) * k.weight(t), 0);
  const upright = h0 + bob - envAt(inp.acting, 'drop', t) + envAt(inp.acting, 'bob', t) - fall;
  const want = sit ? upright + (sit.hipY - root[1] - upright) * seat : upright;
  const ankles: Record<Side, V3> = { L: footPoseAt(feet, 'L', t).ankleTarget, R: footPoseAt(feet, 'R', t).ankleTarget };
  const hips = hipJoints([root[0] + ox, 0, root[2] + oz], h, yaw, list, geo.leg.hipHalfWidth);
  let reachable = Infinity;
  let beyond = false;
  for (const s of ['L', 'R'] as const) {
    const a = ankles[s];
    const horiz = Math.hypot(hips[s][0] - a[0], hips[s][2] - a[2]);
    if (horiz >= reach) beyond = true;
    reachable = Math.min(reachable, a[1] - root[1] + (horiz >= reach ? 0 : Math.sqrt(reach * reach - horiz * horiz)) - hips[s][1]);
  }
  if (seat === 1 && want > reachable) beyond = true;
  return { seat, ox, oz, yaw, list, want, reachable, beyond, ankles };
}

/**
 * How much lower than its clip the pelvis of this drawer must be at time t of the complete pose for its kneeling knee to
 * rest on the floor (m; < 0: higher). It changes while the body turns to a target over the foot that holds.
 */
function kneelFall(k: Kneel, inp: PelvisInputs, geo: DrawerGeometry, feet: FootContext, t: number): number {
  const heading = inp.heading(t);
  const s = hipStateAt(inp, geo, feet, t, heading);
  const root = inp.root(t);
  const foot = footPoseAt(feet, k.side, t);
  const footYaw = feet.stances[foot.stance!].footprint.yaw;
  const over = (y: number): number => {
    const hip = hipJoints([root[0] + s.ox, root[1] + y, root[2] + s.oz], heading, s.yaw, s.list, geo.leg.hipHalfWidth)[k.side];
    const knee = kneeOf(hip, foot.ankleTarget, footYaw, geo.leg.thigh, geo.leg.shin);
    return knee[1] - (inp.ground?.(knee[0], knee[2]) ?? root[1]) - geo.leg.knee;
  };
  let hi = s.want + 0.2;
  while (hi > 0.05 && over(hi - 0.01) > 0) hi -= 0.01;
  let lo = hi - 0.01;
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    if (over(m) > 0) hi = m;
    else lo = m;
  }
  return s.want - hi;
}

/**
 * Largest pelvis drop for leg reach over [t0, t1] (m), every `stride`-th grid instant: the largest height that the legs
 * cannot give. The smoothed drop of the curve has the same maximum (its window is inside the dilation).
 */
export function reachDrop(inp: PelvisInputs, geo: DrawerGeometry, feet: FootContext, t0: number, t1: number, stride = 1): number {
  let drop = 0;
  for (let i = Math.max(0, Math.floor(t0 / GRID_DT)); i * GRID_DT <= t1; i += stride) {
    const s = hipStateAt(inp, geo, feet, i * GRID_DT, inp.heading(i * GRID_DT));
    drop = Math.max(drop, s.want - s.reachable);
  }
  return drop;
}

/** The drop for `excess` planned over ±`window` s: a running maximum, then a Hann average over the same window: ≥ the excess everywhere, C1 in time. */
function smoothDrop(excess: readonly number[], window: number): number[] {
  const n = excess.length;
  const W = Math.round(window / GRID_DT);
  const dil = excess.map((_, i) => {
    let m = 0;
    for (let k = Math.max(0, i - W); k <= Math.min(n - 1, i + W); k++) m = Math.max(m, excess[k]);
    return m;
  });
  const hann: number[] = [];
  for (let k = -W; k <= W; k++) hann.push(0.5 * (1 + Math.cos((Math.PI * k) / (W + 1))));
  const hs = hann.reduce((a, b) => a + b, 0);
  return excess.map((_, i) => {
    let s = 0;
    for (let k = -W; k <= W; k++) s += hann[k + W] * dil[Math.min(n - 1, Math.max(0, i + k))];
    return s / hs;
  });
}

export function buildPelvis(inp: PelvisInputs, geo: DrawerGeometry, feet: FootContext): PelvisResult {
  const n = gridCount(inp.horizon);
  // (on the way down and up, the pose of the first and of the last complete instant)
  const falls = (inp.kneels ?? []).map((k) => {
    const [down, up] = [k.full, k.until].map((t) => kneelFall(k, inp, geo, feet, t));
    return (t: number) => (t <= k.full ? down : t >= k.until ? up : kneelFall(k, inp, geo, feet, t));
  });
  const x: number[] = [];
  const y: number[] = [];
  const z: number[] = [];
  const yaw: number[] = [];
  const list: number[] = [];
  const target: number[] = [];
  const excess: number[] = [];
  const ankles: Array<Record<Side, V3>> = [];
  const unreachable: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i * GRID_DT;
    const s = hipStateAt(inp, geo, feet, t, inp.heading(t), falls.map((f) => f(t))); // prettier-ignore
    if (s.beyond) unreachable.push(t);
    x.push(s.ox);
    z.push(s.oz);
    yaw.push(s.yaw);
    list.push(s.list);
    target.push(s.want);
    excess.push(s.seat === 1 ? 0 : Math.max(0, s.want - s.reachable));
    ankles.push(s.ankles);
  }
  const drops = smoothDrop(excess, PELVIS_DROP_WINDOW);
  // (through a run: over the longest running step on both sides)
  const slow = inp.run && smoothDrop(excess, 1 / runCadence(runLimits(inp.L).min, inp.L));
  let maxDrop = 0;
  for (let i = 0; i < n; i++) {
    const pace = slow ? inp.run!.pace(i * GRID_DT) : 0;
    const drop = pace > 0 ? (1 - pace) * drops[i] + pace * slow![i] : drops[i];
    maxDrop = Math.max(maxDrop, drop);
    y.push(target[i] - drop);
  }
  // reach margin with the final pelvis
  let minMargin = Infinity;
  for (let i = 0; i < n; i++) {
    const t = i * GRID_DT;
    const fullReach = LEG_REACH * (geo.leg.thigh + geo.leg.shin) * reachScale(inp.run?.pace(t) ?? 0);
    const root = inp.root(t);
    const hips = hipJoints([root[0] + x[i], root[1] + y[i], root[2] + z[i]], inp.heading(t), yaw[i], list[i], geo.leg.hipHalfWidth);
    for (const s of ['L', 'R'] as const) {
      const a = ankles[i][s];
      minMargin = Math.min(minMargin, fullReach - Math.hypot(hips[s][0] - a[0], hips[s][1] - a[1], hips[s][2] - a[2]));
    }
  }
  return { curve: { t0: 0, dt: GRID_DT, x: x.map(r6), y: y.map(r6), z: z.map(r6), yaw: yaw.map(r6), list: list.map(r6) }, maxDrop, minMargin, unreachable };
}
