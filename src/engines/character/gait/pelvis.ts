/**
 * Pelvis of the plan, per drawer, on the fixed 240 Hz grid.
 *
 * Wanted hip-centre height = height over a straight leg (standing: STAND_REACH) − acting drop + acting bob; horizontal =
 * acting back/side in the heading frame + gait sway. Reach: for every foot, the hip joint (hip centre ± hipHalfWidth, rotated
 * by the pelvis yaw, raised/lowered by the list) must stay within the length of its leg (`legAt`: PLAN_REACH·(thigh + shin),
 * less by the recorded bend while a walker's knee takes the load) of its ankle target. What a leg cannot reach is subtracted:
 * the least curve over the whole plan that covers it and turns the pelvis upward no faster than recorded (`leastDrop`). So a
 * walker's hips go over his nearly straight supporting leg and come down only as far as both feet need. The acting envelope
 * is part of the contract pelvis, so no consumer adds the clip pelvis offsets again.
 *
 * Sitting (sitting.ts), the pelvis rests level on the seat, the hip centre at its seated height (posture.ts
 * HIP_ABOVE_SEAT), without gait, acting or reach drop; on the way there and back it is a blend of the two by the seat
 * weight. A seat from which a leg cannot reach its footprint is unreachable.
 *
 * In a run (run.ts) the bob is the flight and the spring of the stances, and the drop is planned over a whole step on both
 * sides, so that it is the same through a flight: the pelvis falls as a free body.
 */
import { DEG, GRID_DT, clamp, dist3, fwd, gridCount, leftOf, onPrint, originAboutPivot, pitchPoint, r6, smoother } from './frame.js';
import { footPoseAt, ownSwing, stanceIndexAt, type FootContext } from './foot.js';
import { FOREFOOT, HEEL_HALF, LEG_REACH, LOADING, PELVIS_LIST, PELVIS_ROUND, PELVIS_YAW, PLAN_REACH, PLAN_RUN, PLAN_WALK, STAND_REACH, loadingBend, pelvisRise, walkFroude } from './params.js';
import { runCadence, runLimits } from './run.js';
import { heelHalfInPlace, highestHeel } from './standing.js';
import type { Builder } from './steps.js';
import type { DrawerGeometry, PelvisCurve, PelvisEnvelope, PitchCurve, PlannedSit, Side, Stance, V3 } from './types.js';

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
  /** how far the hips are ahead of the root (m; over steps down, flight.ts leadAt) */
  lead?: (t: number) => number;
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

/** Leg reach used to build the pelvis (a hair inside PLAN_REACH so that interpolation between grid points stays inside). */
export const buildReach = (leg: DrawerGeometry['leg']): number => PLAN_REACH * (leg.thigh + leg.shin) * (1 - 2e-4);

/** How far a leg may reach in a run, as a share of a walk's reach. */
const reachScale = (pace: number): number => 1 + pace * (PLAN_RUN.reach / PLAN_REACH - 1);

export function envAt(e: PelvisEnvelope, ch: 'drop' | 'back' | 'side' | 'bob', t: number): number {
  const a = e[ch];
  if (!a.length) return 0;
  const x = Math.min(Math.max((t - e.t0) / e.dt, 0), a.length - 1);
  const i = Math.min(Math.floor(x), a.length - 2);
  if (i < 0) return a[0];
  return a[i] + (a[i + 1] - a[i]) * (x - i);
}

/** Hip-centre height of a character standing on footprints at ± `halfWidth`: the rest height, as far as the legs reach. */
export function standingHeight(geo: DrawerGeometry, halfWidth: number, share = STAND_REACH): number {
  const lateral = Math.abs(geo.leg.hipHalfWidth - halfWidth);
  const reach = share * (geo.leg.thigh + geo.leg.shin);
  return geo.foot.ankle + Math.sqrt(Math.max(0, reach * reach - lateral * lateral));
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
function hipPlace(inp: PelvisInputs, hipHalfWidth: number, t: number, h: number, sway = 0): { x: number; z: number; sit: ReturnType<typeof seatAt> } {
  const sit = inp.sits?.length ? seatAt(inp.sits, t) : null;
  const stands = 1 - (sit?.weight ?? 0);
  const place = actingPlace(inp, t, h, stands, sway);
  let x = (sit?.x ?? 0) + place.x;
  let z = (sit?.z ?? 0) + place.z;
  // a body that turns to its target on the floor turns about the hip of the knee it rests on: about the root, it pulled the
  // knee 15 mm over the floor
  for (const k of inp.kneels ?? []) {
    const w = k.weight(t) * stands;
    if (w <= 0) continue;
    const from = inp.heading(k.full);
    const down = actingPlace(inp, k.full, from, stands);
    const [a, b] = [leftOf(from), leftOf(h)];
    const arm = k.side === 'L' ? hipHalfWidth : -hipHalfWidth;
    x += w * (down.x + arm * (a[0] - b[0]) - x);
    z += w * (down.z + arm * (a[2] - b[2]) - z);
  }
  return { x, z, sit };
}

/** Where the acting and the steps down have the hips off the root at t and heading h (world axes), `stands` of it. */
function actingPlace(inp: PelvisInputs, t: number, h: number, stands: number, sway = 0): { x: number; z: number } {
  let back = envAt(inp.acting, 'back', t) - (inp.lead?.(t) ?? 0);
  for (const k of inp.kneels ?? []) back += k.back * k.weight(t);
  back *= stands;
  const side = (envAt(inp.acting, 'side', t) + sway) * stands;
  const F = fwd(h);
  const l = leftOf(h);
  return { x: -F[0] * back + l[0] * side, z: -F[2] * back + l[2] * side };
}

/** World ankle of a foot that stands on footprint `st`, turned by `theta` about the sole-frame point `pivot`. */
function ankleOn(st: Stance, foot: DrawerGeometry['foot'], pivot: [number, number], theta: number): V3 {
  const [oz, oy] = originAboutPivot(pivot, theta);
  const [az, ay] = pitchPoint(0, foot.ankle, theta);
  return onPrint(st.footprint, oz + az, oy + ay);
}

/** The least pitch in [lo, hi] at which `fits` (which grows true with the pitch); hi when none does. */
function leastPitch(lo: number, hi: number, fits: (theta: number) => boolean): number {
  if (fits(lo)) return lo;
  if (!fits(hi)) return hi;
  for (let k = 0; k < 30; k++) {
    const m = (lo + hi) / 2;
    if (fits(m)) hi = m;
    else lo = m;
  }
  return hi;
}

/**
 * Pitch of the feet per drawer. The heel rises about the MTP line to the recorded push-off, less where the forefoot is longer
 * than a walker's (the ankle rises as far), and further, up to the foot's toeLimit, where this leg would else hold the hips
 * (where the seat and the acting have them) lower than the leg that takes over; in a step in place as far as its heel has time
 * to (standing.ts HEEL_RATE). The pelvis drop takes the rest. A foot in front of the hips is lifted at the gait's own pitch: a
 * body that steps back does not leave over the toes. As the other foot lands the heel of a walker is, by the same rule, just high
 * enough, and not lower than recorded: `rise`, the share in which it doubles, takes it through. The push-offs of a run and from a
 * level to another one are fitted with their own swings and with the quintic (`rise` 0), whatever the forefoot.
 */
export function pushOffOf(b: Builder, geo: DrawerGeometry, inp: PelvisInputs): PitchCurve {
  const reach = buildReach(geo.leg);
  const h0 = standingHeight(geo, b.hw);
  const k = Math.min(1, (FOREFOOT * b.L) / geo.foot.mtp[0]);
  const { mtp, heelPivot, toeLimit } = geo.foot;
  const hipsAt = (t: number) => {
    const root = inp.root(t);
    const heading = inp.heading(t);
    const place = hipPlace(inp, geo.leg.hipHalfWidth, t, heading);
    return hipJoints([root[0] + place.x, root[1] + h0, root[2] + place.z], heading, 0, 0, geo.leg.hipHalfWidth);
  };
  /** how high a leg lets its hip be */
  const height = (hip: V3, ankle: V3) => ankle[1] + Math.sqrt(Math.max(0, reach * reach - (hip[0] - ankle[0]) ** 2 - (hip[2] - ankle[2]) ** 2));
  const own = b.stances.map((st) => st.next !== null && ownSwing(st, b.stances[st.next]));
  const toeOff = b.toeOff.map((pitch, i) => {
    const st = b.stances[i];
    // (a foot on its toes leaves at the pitch it stands with)
    if (pitch <= 0 || st.next === null || st.contact === 'toes') return pitch;
    // (from one turn step to the next the foot is lifted flat; the last one pushes off into the walk like any other)
    const base = own[i] ? pitch : pitch * k;
    if (st.kind === 'turn' && b.stances[st.next].kind === 'turn') return base;
    const hips = hipsAt(st.to);
    const hip = hips[st.side];
    const ahead = fwd(st.footprint.yaw);
    if ((hip[0] - st.footprint.origin[0]) * ahead[0] + (hip[2] - st.footprint.origin[2]) * ahead[2] <= 0) return base;
    const front = b.stances[stanceIndexAt(b.stances, st.side === 'L' ? 'R' : 'L', st.to)];
    // (in a flight no foot carries the hips)
    const wanted = front.to < st.to ? hip[1] : Math.min(hip[1], height(hips[front.side], ankleOn(front, geo.foot, heelPivot, 0)));
    const most = Math.max(base, Math.min(toeLimit, highestHeel(b, i)));
    return leastPitch(Math.min(base, toeLimit), most, (theta) => height(hip, ankleOn(st, geo.foot, mtp, -theta)) >= wanted);
  });
  const rise = b.heel.map((h, i) => {
    const st = b.stances[i];
    if (own[i]) return 0;
    const front = h && b.stances.findIndex((s) => s.side !== st.side && s.hs === h.t);
    const at = h ? (h.t - st.ho) / (st.to - st.ho) : 0;
    // the foot turns no faster at its lift than a walker's
    const usual = st.next === null || st.to <= st.ho ? HEEL_HALF.usual : Math.max(HEEL_HALF.usual, (Math.LN2 * (b.stances[st.next].hs - st.to)) / (HEEL_HALF.turn * (st.to - st.ho)));
    const inPlace = heelHalfInPlace(b, i, toeOff[i]);
    if (inPlace !== null) return inPlace && Math.max(usual, inPlace);
    if (!h || front === null || front < 0 || at < 0.05 || at > 0.95 || !(toeOff[i] > 0)) return usual;
    const hips = hipsAt(h.t);
    const wanted = height(hips[b.stances[front].side], ankleOn(b.stances[front], geo.foot, heelPivot, b.heelStrike[front]));
    const pitch = leastPitch(h.least, toeOff[i], (theta) => height(hips[st.side], ankleOn(st, geo.foot, mtp, -theta)) >= wanted);
    return clamp((1 - at) / Math.log2(toeOff[i] / pitch), HEEL_HALF.least, HEEL_HALF.most);
  });
  return { toeOff, heelStrike: b.heelStrike, rise };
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

/** How long a leg may be at t: nearly straight, and with the recorded bend while a walker's knee takes the load (LOADING). */
function legAt(leg: DrawerGeometry['leg'], feet: FootContext, side: Side, t: number, bend: number): number {
  const last = feet.stances[stanceIndexAt(feet.stances, side, t)];
  const st = t > last.to && last.next !== null ? feet.stances[last.next] : last;
  // (nobody recorded the first step on another level: it lands on its ball, with a bent knee already)
  if ((st.kind !== 'walk' && st.kind !== 'start') || st.next === null || st.raise) return buildReach(leg);
  const x = (t - st.hs) / (st.to - st.hs);
  const { start, peak, end } = LOADING;
  const s = x <= start || x >= end ? 0 : (1 - Math.cos(Math.PI * (x < peak ? (x - start) / (peak - start) : (end - x) / (end - peak)))) / 2;
  const least = 2 * Math.acos(PLAN_REACH);
  return (buildReach(leg) / PLAN_REACH) * Math.cos((least + Math.max(0, bend - least) * s) / 2);
}

/** The hips at time t (heading h): where the gait and the acting want them and how high the legs let them be. */
function hipStateAt(inp: PelvisInputs, geo: DrawerGeometry, feet: FootContext, t: number, h: number, falls: readonly number[] = []): HipState {
  const pace = inp.run?.pace(t) ?? 0;
  /** of the walk, and of the run (PLAN_RUN) */
  const mixed = (walk: number, run: number) => (pace > 0 ? (1 - pace) * walk + pace * run : walk);
  const root = inp.root(t);
  const w = smoother(inp.speed(t) / 0.5);
  const cy = inp.cycle(t);
  const fr = walkFroude(inp.speed(t), inp.L);
  const step = cy ? Math.PI * (cy.phi - cy.phiRightHS) : 0;
  const left = cy ? Math.PI * (cy.phi - cy.phiLeftMid) : 0;
  const la = step - Math.PI * (1 + 2 * PELVIS_LIST.at);
  const sway = cy ? ((mixed(PLAN_WALK.sway, PLAN_RUN.sway) * inp.L) / 2) * w * Math.cos(left) : 0;
  const yaw = cy ? DEG * mixed(PELVIS_YAW.deg * Math.pow(fr / 0.2, PELVIS_YAW.exp) * Math.cos(step - 2 * Math.PI * PELVIS_YAW.at), (PLAN_RUN.pelvisRotation / 2) * w * Math.cos(step)) : 0;
  const list = cy ? DEG * mixed(PELVIS_LIST.deg * Math.pow(fr / 0.2, PELVIS_LIST.exp) * (Math.cos(la) + PELVIS_LIST.third * Math.cos(3 * la)), (PLAN_RUN.pelvisList / 2) * w * Math.cos(left)) : 0;
  const { x: ox, z: oz, sit } = hipPlace(inp, geo.leg.hipHalfWidth, t, h, sway);
  const seat = sit?.weight ?? 0;
  const fall = (inp.kneels ?? []).reduce((sum, k, i) => sum + (falls[i] ?? 0) * k.weight(t), 0);
  const h0 = mixed(
    standingHeight(geo, inp.stanceHalfWidth, STAND_REACH + (PLAN_REACH - STAND_REACH) * w),
    pace > 0 ? standingHeight(geo, inp.stanceHalfWidth, LEG_REACH) + PLAN_RUN.rise * inp.L + inp.run!.bob(t) : 0,
  );
  const upright = h0 - envAt(inp.acting, 'drop', t) + envAt(inp.acting, 'bob', t) - fall;
  const want = sit ? upright + (sit.hipY - root[1] - upright) * seat : upright;
  const ankles: Record<Side, V3> = { L: footPoseAt(feet, 'L', t).ankleTarget, R: footPoseAt(feet, 'R', t).ankleTarget };
  const bend = loadingBend(fr) * DEG;
  const hips = hipJoints([root[0] + ox, 0, root[2] + oz], h, yaw, list, geo.leg.hipHalfWidth);
  let reachable = Infinity;
  let beyond = false;
  for (const s of ['L', 'R'] as const) {
    const a = ankles[s];
    const reach = legAt(geo.leg, feet, s, t, bend) * reachScale(pace);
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

/** Half the width (m) of the soft maximum with which the legs take over from the clip. Out of it the drop is exactly 0: a body that kneels does not creep. */
const CLIP_ROUND = 0.002;

/**
 * The least smooth drop (m) that is never below `excess` (what the legs cannot reach; < 0: spare height). Its upper envelope by
 * parabolas, max over s of excess(s) - rise(s)/2 * (t - s)^2, is the least curve above it whose pelvis is accelerated upward by
 * at most `rise` (m/s^2); how fast it falls is left to the average. A Hann average of half width PELVIS_ROUND then rounds the
 * places where two legs meet, and those where the legs take over from the clip (soft maximum with 0, before the average, so
 * that a pelvis which rises fast into its reach is rounded too). The average is lower than what it averages by at most rise/2
 * times the variance of its window, which is added first: a soft maximum bends upward only, so the proof holds through it.
 */
export function leastDrop(excess: readonly number[], rise: readonly number[]): number[] {
  const n = excess.length;
  let low = 0;
  for (const e of excess) low = Math.min(low, e);
  const env = [...excess];
  excess.forEach((e, s) => {
    // beyond the lowest value of the plan a parabola matters no more
    const R = Math.min(n, Math.ceil(Math.sqrt((2 * (e - low)) / rise[s]) / GRID_DT));
    for (let k = 1; k <= R; k++) {
      const y = e - (rise[s] / 2) * (k * GRID_DT) ** 2;
      if (s >= k && env[s - k] < y) env[s - k] = y;
      if (s + k < n && env[s + k] < y) env[s + k] = y;
    }
  });
  const W = Math.round(PELVIS_ROUND / GRID_DT);
  const hann = Array.from({ length: 2 * W + 1 }, (_, k) => 1 + Math.cos((Math.PI * (k - W)) / (W + 1)));
  const sum = hann.reduce((a, b) => a + b, 0);
  const spread = hann.reduce((a, w, k) => a + (w / sum) * ((k - W) * GRID_DT) ** 2, 0);
  const lifted = env.map((e, i) => {
    let r = 0;
    for (let j = Math.max(0, i - W); j <= Math.min(n - 1, i + W); j++) r = Math.max(r, rise[j]);
    const x = e + (r / 2) * spread;
    return x < CLIP_ROUND ? Math.max(0, x + CLIP_ROUND) ** 2 / (4 * CLIP_ROUND) : x;
  });
  return env.map((_, i) => {
    let s = 0;
    for (let k = -W; k <= W; k++) s += hann[k + W] * lifted[Math.min(n - 1, Math.max(0, i + k))];
    return s / sum;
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
  const rise: number[] = [];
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
    excess.push(s.seat === 1 ? -1 : s.want - s.reachable);
    rise.push(pelvisRise(walkFroude(inp.speed(t), inp.L)));
    ankles.push(s.ankles);
  }
  // the least drop over the whole plan that takes every leg to its foot and turns the pelvis upward no faster than recorded;
  // through a run: over the longest running step on both sides, so that it is the same through a flight
  const drops = leastDrop(excess, rise);
  const slow =
    inp.run &&
    smoothDrop(
      excess.map((e) => Math.max(0, e)),
      1 / runCadence(runLimits(inp.L).min, inp.L),
    );
  for (let i = 0; i < n; i++) {
    const pace = slow ? inp.run!.pace(i * GRID_DT) : 0;
    y.push(target[i] - (pace > 0 ? (1 - pace) * drops[i] + pace * slow![i] : drops[i]));
  }
  const maxDrop = Math.max(
    0,
    excess.reduce((a, b) => Math.max(a, b)),
  );
  // reach margin with the final pelvis
  let minMargin = Infinity;
  for (let i = 0; i < n; i++) {
    const t = i * GRID_DT;
    const fullReach = PLAN_REACH * (geo.leg.thigh + geo.leg.shin) * reachScale(inp.run?.pace(t) ?? 0);
    const root = inp.root(t);
    const hips = hipJoints([root[0] + x[i], root[1] + y[i], root[2] + z[i]], inp.heading(t), yaw[i], list[i], geo.leg.hipHalfWidth);
    for (const s of ['L', 'R'] as const) {
      const a = ankles[i][s];
      minMargin = Math.min(minMargin, fullReach - Math.hypot(hips[s][0] - a[0], hips[s][1] - a[1], hips[s][2] - a[2]));
    }
  }
  return { curve: { t0: 0, dt: GRID_DT, x: x.map(r6), y: y.map(r6), z: z.map(r6), yaw: yaw.map(r6), list: list.map(r6) }, maxDrop, minMargin, unreachable };
}
