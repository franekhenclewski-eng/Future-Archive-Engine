/**
 * Foot poses of the plan: stance sub-phases of the two-segment foot with fixed pivots, and the swing.
 *
 * | window | foot segment                                      | toe                   | active points  |
 * | HS→FF  | footprint · R(heel line through heelPivot, θ_HS·(1 − u)²(1 + u)) | β = 0  | heel           |
 * | FF→HO  | footprint                                         | β = 0                 | heel, ball (+ tip standing) |
 * | HO→TO  | footprint · R(MTP line, −θ_TO·heelRise)           | β = θ_TO·heelRise (planted) | ball, tip |
 * The active points do not move within their window. The heel rises as recorded heels do: it doubles its pitch in every
 * equal share of the time (`PitchCurve.rise`), so it is barely up through mid-stance and fast at the lift.
 * A stance with a raised heel (`raise`: a crouch, a kneel on the toes) is posed like HO→TO at the pitch of raiseAt, with
 * the ball and the tip active; a foot can also land raised and leave from there.
 *
 * Swing (u ∈ [0, 1] from toe off to the next heel strike): the toe joint is carried from its place on the floor to its place at
 * the landing with the recorded speed (`swingShare`); the foot turns about it, on from the rate of its lift to the pitch of its
 * landing, which it has at `PITCH_READY`; the toe is released over the first third. Vertically the joint is lerped, and a C1
 * soft-max correction (zero width at both ends) raises the path until every envelope point (foot and toe segments) is at least
 * `swingHeight` over the floor: the clearance is the height of the lowest point of the drawn foot, whatever its pitch. (A bump
 * of the origin alone is used up by a raised heel, and the toe drags.)
 */
import { add3, originAboutPivot, pitchPoint, qMulXyzw, qPitch, qRotate, smoother, soleQuat, softMax, unwrapNear, worldOf, lerp } from './frame.js';
import { CLEARANCE_POWER, FOOT_ROUND, LIP, PITCH_READY, STEP_OVER_POWER, SWING_SPEED, TOE_BACK } from './params.js';
import { LEVEL_EPS } from './sweep.js';
import type { ContactPoint, FootGeometry, FootPose, PitchCurve, Side, Stance, V3 } from './types.js';

export interface FootContext {
  stances: readonly Stance[];
  foot: FootGeometry;
  pitch: PitchCurve;
}

/** Index of the stance of `side` in effect at t (the last one with hs ≤ t; the first one before it). */
export function stanceIndexAt(stances: readonly Stance[], side: Side, t: number): number {
  let found = -1;
  for (let i = 0; i < stances.length; i++) {
    const s = stances[i];
    if (s.side !== side) continue;
    if (found < 0 || s.hs <= t) found = i;
    if (s.hs > t) break;
  }
  return found;
}

const STAND_KINDS: ReadonlySet<Stance['kind']> = new Set(['stand', 'closing', 'turn', 'balance', 'kneel', 'crouch', 'seated']);

/** Whether the flat window of a stance is a whole-sole standing window (heel, ball and tip) rather than a walking FF. */
export const isStandKind = (k: Stance['kind']): boolean => STAND_KINDS.has(k);

/** Heel raise (rad, ≥ 0) of a planted stance at t (types.ts HeelRaise). */
export function raiseAt(st: Stance, t: number): number {
  let up = 0;
  for (const r of st.raise ?? []) {
    if (t < r.t0 || t > r.t3) continue;
    const rise = r.t1 > r.t0 ? smoother((t - r.t0) / (r.t1 - r.t0)) : 1;
    const fall = r.t3 > r.t2 ? smoother((t - r.t2) / (r.t3 - r.t2)) : 0;
    up = Math.max(up, r.pitch * rise * (1 - fall));
  }
  return up;
}

/** Planned world positions of the contact points of a footprint. */
export function plannedPoints(st: Stance, g: FootGeometry): Record<ContactPoint, V3> {
  const fp = st.footprint;
  return {
    heel: worldOf(fp.origin, fp.yaw, g.heelPivot[0], g.heelPivot[1]),
    ball: worldOf(fp.origin, fp.yaw, g.ball[0], g.ball[1]),
    tip: worldOf(fp.origin, fp.yaw, g.tip[0], g.tip[1]),
  };
}

interface Posed {
  origin: V3;
  yaw: number;
  theta: number;
  toe: number;
}

function poseFrom(p: Posed, g: FootGeometry): Pick<FootPose, 'sole' | 'toe' | 'ankleTarget'> {
  const [az, ay] = pitchPoint(0, g.ankle, p.theta);
  return { sole: { origin: p.origin, quat: soleQuat(p.yaw, p.theta) }, toe: p.toe, ankleTarget: worldOf(p.origin, p.yaw, az, ay) };
}

/** World sole origin of a footprint pivoted by θ about the sole-frame point `pivot`. */
function pivoted(st: Stance, pivot: [number, number], theta: number): V3 {
  const [oz, oy] = originAboutPivot(pivot, theta);
  return worldOf(st.footprint.origin, st.footprint.yaw, oz, oy);
}

/** Lowest world height of the foot's envelope (foot and toe segments) at a pose. */
export function envelopeLow(g: FootGeometry, origin: V3, theta: number, toe: number, round = 0): number {
  let low = Infinity;
  let rear = Infinity;
  for (const p of g.envelope.foot) {
    const y = origin[1] + pitchPoint(p[0], p[1], theta)[1];
    if (p[0] < 0) rear = Math.min(rear, y);
    else low = Math.min(low, y);
  }
  const mtpY = origin[1] + pitchPoint(g.mtp[0], g.mtp[1], theta)[1];
  for (const p of g.envelope.toe) low = Math.min(low, mtpY + pitchPoint(p[0] - g.mtp[0], p[1] - g.mtp[1], theta + toe)[1]);
  return -softMax(-low, -rear, round);
}

/** Cubic from (0, a) with slope m0 to (1, b) with slope m1. */
const hermite = (a: number, m0: number, b: number, m1: number, u: number): number => {
  const v = 1 - u;
  return a * (1 + 2 * u) * v * v + m0 * u * v * v + b * u * u * (3 - 2 * u) - m1 * u * u * v;
};

/**
 * Share of its way that the toe joint of a swinging foot has made at u. Its speed is the recorded one (Froude 0.07 to 0.32 alike): up along
 * a sine over the first part, steady, and down along a cosine to `end` of the largest speed, which is about the speed of the
 * walk: the foot is carried by the body when it lands, it does not wait in the air for it.
 */
export function swingShare(u: number): number {
  const { up, down, end } = SWING_SPEED;
  const phi = Math.acos(end);
  const way = (y: number): number => {
    const rise = ((2 * up) / Math.PI) * (1 - Math.cos((Math.PI / 2) * Math.min(1, y / up)));
    const steady = Math.max(0, Math.min(y, down) - up);
    const fall = y > down ? ((1 - down) / phi) * Math.sin((phi * (y - down)) / (1 - down)) : 0;
    return rise + steady + fall;
  };
  return way(Math.min(1, Math.max(0, u))) / way(1);
}

/**
 * Share of its push-off that a heel has made at u of its rise: recorded heels double their pitch every `half` of it, from the
 * first unloading to the lift (Froude 0.03 to 0.45 alike).
 */
export function heelRise(u: number, half: number): number {
  const start = Math.pow(2, -1 / half);
  return (Math.pow(2, (u - 1) / half) - start) / (1 - start);
}

/** The clearance bump of a swing: high early, so that a foot is over a raised floor soon after it leaves its own, and down again in time for the knee to straighten. */
export function swingBump(u: number, over: boolean): number {
  const { up, down } = over ? STEP_OVER_POWER : CLEARANCE_POWER;
  return 1 - Math.pow(1 - 16 * u * u * (1 - u) * (1 - u), u < 0.5 ? up : down);
}

/** A swing that meets a floor higher than both its footprints. */
export const stepsOver = (st: Stance, nx: Stance): boolean => (nx.swing?.floorMax ?? -Infinity) > Math.max(st.footprint.origin[1], nx.footprint.origin[1]) + LEVEL_EPS;

/** Height of the lowest point of a swinging foot over the floor (m), after `made` and before `left` metres of its way. */
export function swingHeight(u: number, made: number, left: number, clearance: number, over: boolean): number {
  const lip = (1 - Math.exp(-made / LIP.up)) * (1 - Math.exp(-left / LIP.down));
  return clearance * swingBump(u, over) + LIP.height * lip;
}

/** The pose of one foot at time t. */
export function footPoseAt(ctx: FootContext, side: Side, t: number): FootPose {
  const { stances, foot: g, pitch } = ctx;
  const i = stanceIndexAt(stances, side, t);
  const st = stances[i];
  const planned = plannedPoints(st, g);
  const inStance = t <= st.to || st.next === null || t < st.hs;
  if (inStance) {
    const fp = st.footprint;
    if (t < st.ff && st.ff > st.hs) {
      const u = (t - st.hs) / (st.ff - st.hs);
      const theta = pitch.heelStrike[i] * (1 - u) * (1 - u) * (1 + u);
      return { ...poseFrom({ origin: pivoted(st, g.heelPivot, theta), yaw: fp.yaw, theta, toe: 0 }, g), phase: 'HS', stance: i, contact: ['heel'], reason: st.reason, planned: { heel: planned.heel } };
    }
    const up = raiseAt(st, t);
    if (up > 0 && (t < st.ho || st.to <= st.ho))
      return {
        ...poseFrom({ origin: pivoted(st, g.mtp, -up), yaw: fp.yaw, theta: -up, toe: up }, g),
        phase: 'stand',
        stance: i,
        contact: ['ball', 'tip'],
        planned: { ball: planned.ball, tip: planned.tip },
      };
    if (t < st.ho || st.to <= st.ho) {
      const stand = isStandKind(st.kind);
      const contact: ContactPoint[] = stand ? ['heel', 'ball', 'tip'] : ['heel', 'ball'];
      const pl: FootPose['planned'] = stand ? planned : { heel: planned.heel, ball: planned.ball };
      return { ...poseFrom({ origin: [...fp.origin] as V3, yaw: fp.yaw, theta: 0, toe: 0 }, g), phase: stand ? 'stand' : 'FF', stance: i, contact, planned: pl };
    }
    const u = Math.min(1, (t - st.ho) / (st.to - st.ho));
    const theta = -pitch.toeOff[i] * heelRise(u, pitch.rise[i]);
    return {
      ...poseFrom({ origin: pivoted(st, g.mtp, theta), yaw: fp.yaw, theta, toe: -theta }, g),
      phase: 'HO',
      stance: i,
      contact: ['ball', 'tip'],
      planned: { ball: planned.ball, tip: planned.tip },
    };
  }
  // swing from st (toe off) to its next stance (heel strike)
  const j = st.next!;
  const nx = stances[j];
  const u = Math.min(1, Math.max(0, (t - st.to) / (nx.hs - st.to)));
  const over = stepsOver(st, nx);
  const q = swingShare(u);
  const thTO = pitch.toeOff[i];
  // a foot that lands on its toes lands with the heel up
  const up = raiseAt(nx, nx.hs);
  const thHS = up > 0 ? -up : pitch.heelStrike[j];
  // the toe joint is carried from its place on the floor to its place at the landing; the foot turns about it as it did before the lift
  const joint = (o: V3, yaw: number, th: number): V3 => worldOf(o, yaw, ...pitchPoint(g.mtp[0], g.mtp[1], th));
  const mTO = joint(st.footprint.origin, st.footprint.yaw, 0);
  const mHS = joint(pivoted(nx, up > 0 ? g.mtp : g.heelPivot, thHS), nx.footprint.yaw, thHS);
  const yaw = lerp(st.footprint.yaw, unwrapNear(nx.footprint.yaw, st.footprint.yaw), q);
  const rate = st.to > st.ho ? (-thTO * Math.LN2 * (nx.hs - st.to)) / (pitch.rise[i] * (1 - Math.pow(2, -1 / pitch.rise[i])) * (st.to - st.ho)) : 0;
  const theta = u < PITCH_READY ? hermite(-thTO, rate * PITCH_READY, thHS, 0, u / PITCH_READY) : thHS;
  // (the toe stays level at first, as it stood)
  const toe = Math.max(0, -theta) * (1 - smoother(Math.min(1, u / TOE_BACK))) + (up > 0 ? up * smoother((u - 1 + TOE_BACK) / TOE_BACK) : 0);
  const bump = swingBump(u, over);
  const way = Math.hypot(mHS[0] - mTO[0], mHS[2] - mTO[2]);
  const height = swingHeight(u, q * way, (1 - q) * way, nx.swing?.clearance ?? 0, over);
  const [jz, jy] = pitchPoint(g.mtp[0], g.mtp[1], theta);
  const origin = worldOf([lerp(mTO[0], mHS[0], q), lerp(mTO[1], nx.footprint.origin[1] + g.mtp[1], q) + height, lerp(mTO[2], mHS[2], q)], yaw, -jz, -jy);
  const floor = lerp(st.footprint.origin[1], nx.footprint.origin[1], q);
  const corr = softMax(0, floor + height - envelopeLow(g, origin, theta, toe, FOOT_ROUND * bump), 0.004 * bump);
  return { ...poseFrom({ origin: add3(origin, [0, corr, 0]), yaw, theta, toe }, g), phase: 'swing', stance: null, contact: [], reason: nx.reason, planned: {} };
}

/**
 * World positions of a posed foot's reference points: heel (= heelPivot, foot segment), ball and tip (toe segment),
 * the ankle joint, and the lowest points of the foot and toe segments' envelopes.
 */
export function footPointsOf(pose: Pick<FootPose, 'sole' | 'toe'>, g: FootGeometry): { heel: V3; ball: V3; tip: V3; ankle: V3; mtp: V3; footLow: V3; toeLow: V3 } {
  const q = pose.sole.quat;
  const o = pose.sole.origin;
  const onFoot = (z: number, y: number): V3 => add3(o, qRotate(q, [0, y, z]));
  const mtp = onFoot(g.mtp[0], g.mtp[1]);
  const qt = qMulXyzw(q, qPitch(pose.toe));
  const onToe = (z: number, y: number): V3 => add3(mtp, qRotate(qt, [0, y - g.mtp[1], z - g.mtp[0]]));
  let footLow = onFoot(g.envelope.foot[0][0], g.envelope.foot[0][1]);
  for (const p of g.envelope.foot) {
    const w = onFoot(p[0], p[1]);
    if (w[1] < footLow[1]) footLow = w;
  }
  let toeLow = onToe(g.envelope.toe[0][0], g.envelope.toe[0][1]);
  for (const p of g.envelope.toe) {
    const w = onToe(p[0], p[1]);
    if (w[1] < toeLow[1]) toeLow = w;
  }
  return { heel: onFoot(g.heelPivot[0], g.heelPivot[1]), ball: onToe(g.ball[0], g.ball[1]), tip: onToe(g.tip[0], g.tip[1]), ankle: onFoot(0, g.ankle), mtp, footLow, toeLow };
}

/** The convex outline of a segment below `top`: the vertices of a closed [z, y] polygon. */
function underside(points: ReadonlyArray<[number, number]>, top: number): Array<[number, number]> {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // lower hull (monotone chain), and the rear and front edges up to `top`
  const hull: Array<[number, number]> = [];
  const chain = (list: ReadonlyArray<[number, number]>) => {
    const h: Array<[number, number]> = [];
    for (const q of list) {
      while (h.length >= 2) {
        const [a, b] = [h[h.length - 2], h[h.length - 1]];
        if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) <= 0) h.pop();
        else break;
      }
      h.push(q);
    }
    return h;
  };
  const lower = chain(p);
  const upper = chain([...p].reverse());
  hull.push(...lower, ...upper.slice(1));
  const out: Array<[number, number]> = [];
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    if (a[1] <= top) out.push(a);
    if (a[1] <= top !== b[1] <= top) out.push([a[0] + ((b[0] - a[0]) * (top - a[1])) / (b[1] - a[1]), top]);
  }
  return out;
}

export interface FootOutline {
  foot: Array<[number, number]>;
  toe: Array<[number, number]>;
}

/** The outline (sole frame, closed polygons) of a drawn foot below its ankle joint: what can touch or enter a raised floor. */
export function footOutlineOf(g: FootGeometry): FootOutline {
  return { foot: underside(g.envelope.foot, g.ankle), toe: underside(g.envelope.toe, g.ankle) };
}

/** Largest distance between two points of footOutline along the side edges of a foot, and between its inner points (m). */
const OUTLINE_STEP = { edge: 0.0075, inner: 0.015 } as const;

/**
 * World points of the drawn foot's outline at a pose: both segments, along both side edges and across the sole. Every
 * point is tested against the floor under itself (floors have levels), so this is not only the lowest point.
 */
export function footOutline(pose: Pick<FootPose, 'sole' | 'toe'>, g: FootGeometry): V3[] {
  const q = pose.sole.quat;
  const o = pose.sole.origin;
  const qt = qMulXyzw(q, qPitch(pose.toe));
  const mtp = add3(o, qRotate(q, [0, g.mtp[1], g.mtp[0]]));
  const whole = footOutlineOf(g);
  const rows = Math.ceil((2 * g.halfWidth) / OUTLINE_STEP.inner);
  const inner = Array.from({ length: rows - 1 }, (_, i) => g.halfWidth * (-1 + (2 * (i + 1)) / rows));
  const out: V3[] = [];
  for (const { polygon, from, quat, at } of [
    { polygon: whole.foot, from: [0, 0], quat: q, at: o },
    { polygon: whole.toe, from: g.mtp, quat: qt, at: mtp },
  ]) {
    const [left, up, ahead] = [qRotate(quat, [1, 0, 0]), qRotate(quat, [0, 1, 0]), qRotate(quat, [0, 0, 1])];
    for (const edge of [true, false])
      for (const [z, y] of along(polygon, edge ? OUTLINE_STEP.edge : OUTLINE_STEP.inner)) {
        const [dy, dz] = [y - from[1], z - from[0]];
        const p: V3 = [at[0] + up[0] * dy + ahead[0] * dz, at[1] + up[1] * dy + ahead[1] * dz, at[2] + up[2] * dy + ahead[2] * dz];
        for (const x of edge ? [-g.halfWidth, g.halfWidth] : inner) out.push([p[0] + left[0] * x, p[1] + left[1] * x, p[2] + left[2] * x]);
      }
  }
  return out;
}

/** Points along a closed polygon, its vertices included, no further apart than `step`. */
function along(polygon: ReadonlyArray<[number, number]>, step: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  });
  return out;
}
