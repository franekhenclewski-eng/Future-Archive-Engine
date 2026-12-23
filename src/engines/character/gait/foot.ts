/**
 * Foot poses of the plan: stance sub-phases of the two-segment foot with fixed pivots, and the swing.
 *
 * | window | foot segment                                      | toe                   | active points  |
 * | HS→FF  | footprint · R(heel line through heelPivot, θ_HS·(1 − e)) | β = 0          | heel           |
 * | FF→HO  | footprint                                         | β = 0                 | heel, ball (+ tip standing) |
 * | HO→TO  | footprint · R(MTP line, −θ_TO·e)                  | β = θ_TO·e (planted)  | ball, tip      |
 * e = quintic smootherstep, so every boundary is C1 and the active points do not move within their window.
 * A stance with a raised heel (`raise`: a crouch, a kneel on the toes) is posed like HO→TO at the pitch of raiseAt, with
 * the ball and the tip active; a foot can also land raised and leave from there. On a tread that is shorter than the sole
 * (`support`) only the points that the tread holds are active.
 *
 * Swing (u ∈ [0, 1] from toe off to the next heel strike, q = quintic): horizontal lerp of the sole origin, pitch and yaw
 * lerp, toe released over the first half. To another level the horizontal lerp has its own time (`xzFrom` to `xzTo` of the
 * swing, floor.ts): up, the foot rises before it goes over the step; down, it is over its place before it comes down to it. Vertically the origin is lerped, a C1 soft-max correction (zero width at both
 * ends) raises the path until every envelope point (foot and toe segments) is at or above the floor, and on top of that
 * the whole foot is lifted by the clearance bump 16u²(1−u)²: the clearance is the height of the lowest point of the
 * drawn foot, whatever its pitch. (A bump of the origin alone is used up by a raised heel, and the toe drags.) In a run
 * the same bump pulls the heel up behind the body (PLAN_RUN.tuck): the shin is then near level, and the foot follows it. Over
 * steps the toes hang down in mid swing (PLAN_STEPS.tuck), because the shin leans far over the foot there. Over the ground a
 * running foot sets off and stops within short shares of its swing (PLAN_RUN.swingEase) and is steady between: with the
 * quintic it would lie behind and then wait in front of a body that covers a metre meanwhile.
 */
import { DEG, add3, glide, lerp, onPrint, originAboutPivot, pitchPoint, printHeight, printQuat, qMulXyzw, qPitch, qRotate, smoother, softMax, unwrapNear, type Print } from './frame.js';
import { PLAN_RUN, TOE_RELEASE } from './params.js';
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

/** The points that hold while the whole sole is down: on a tread that does not hold the heel, the ball and the tip. Of any points, those that `st.support` has. */
export function heldBy(st: Pick<Stance, 'kind' | 'support'>, points?: readonly ContactPoint[]): ContactPoint[] {
  const flat: readonly ContactPoint[] = isStandKind(st.kind) ? ['heel', 'ball', 'tip'] : st.support?.heel === false ? ['ball', 'tip'] : ['heel', 'ball'];
  return (points ?? flat).filter((p) => st.support?.[p] ?? true);
}

const pick = (planned: Record<ContactPoint, V3>, points: readonly ContactPoint[]): FootPose['planned'] => Object.fromEntries(points.map((p) => [p, planned[p]]));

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

/**
 * Whether a stance stands on its ball and tip at t, as contactSchedule (plan.ts) says: from the instant the heel begins to
 * rise, where its pitch is still 0, up to the instant it is down again. A heel that stays up until the foot lifts (a kneel on
 * the toes) is up at that instant too: the swing begins from there.
 */
const isRaised = (st: Stance, t: number): boolean => (st.raise ?? []).some((r) => t >= r.t0 && (t < r.t3 || (t === r.t3 && r.t3 >= st.to)));

/** Planned world positions of the contact points of a footprint. */
export function plannedPoints(st: Stance, g: FootGeometry): Record<ContactPoint, V3> {
  const fp = st.footprint;
  return {
    heel: onPrint(fp, g.heelPivot[0], g.heelPivot[1]),
    ball: onPrint(fp, g.ball[0], g.ball[1]),
    tip: onPrint(fp, g.tip[0], g.tip[1]),
  };
}

interface Posed extends Print {
  theta: number;
  toe: number;
}

function poseFrom(p: Posed, g: FootGeometry): Pick<FootPose, 'sole' | 'toe' | 'ankleTarget'> {
  const [az, ay] = pitchPoint(0, g.ankle, p.theta);
  return { sole: { origin: p.origin, quat: printQuat(p, p.theta) }, toe: p.toe, ankleTarget: onPrint(p, az, ay) };
}

/** World sole origin of a footprint pivoted by θ about the sole-frame point `pivot`. */
function pivoted(st: Stance, pivot: [number, number], theta: number): V3 {
  const [oz, oy] = originAboutPivot(pivot, theta);
  return onPrint(st.footprint, oz, oy);
}

/** Lowest world height of the foot's envelope (foot and toe segments) at a pose. */
export function envelopeLow(g: FootGeometry, origin: V3, theta: number, toe: number): number {
  let low = Infinity;
  for (const p of g.envelope.foot) low = Math.min(low, origin[1] + pitchPoint(p[0], p[1], theta)[1]);
  const mtpY = origin[1] + pitchPoint(g.mtp[0], g.mtp[1], theta)[1];
  for (const p of g.envelope.toe) low = Math.min(low, mtpY + pitchPoint(p[0] - g.mtp[0], p[1] - g.mtp[1], theta + toe)[1]);
  return low;
}

/** The pose of one foot at time t. */
export function footPoseAt(ctx: FootContext, side: Side, t: number): FootPose {
  const { stances, foot: g, pitch } = ctx;
  const i = stanceIndexAt(stances, side, t);
  const st = stances[i];
  const planned = plannedPoints(st, g);
  const inStance = t <= st.to || st.next === null || t < st.hs;
  if (inStance) {
    const onToes = heldBy(st, ['ball', 'tip']);
    const fp = st.footprint;
    if (t < st.ff && st.ff > st.hs) {
      const u = (t - st.hs) / (st.ff - st.hs);
      const theta = pitch.heelStrike[i] * (1 - smoother(u));
      return { ...poseFrom({ ...fp, origin: pivoted(st, g.heelPivot, theta), theta, toe: 0 }, g), phase: 'HS', stance: i, contact: ['heel'], reason: st.reason, planned: { heel: planned.heel } };
    }
    if (isRaised(st, t) && (t < st.ho || st.to <= st.ho)) {
      const up = raiseAt(st, t);
      return {
        ...poseFrom({ ...fp, origin: pivoted(st, g.mtp, -up), theta: -up, toe: up }, g),
        phase: 'stand',
        stance: i,
        contact: onToes,
        planned: pick(planned, onToes),
      };
    }
    if (t < st.ho || st.to <= st.ho) {
      const contact = heldBy(st);
      return {
        ...poseFrom({ ...fp, origin: [...fp.origin] as V3, theta: 0, toe: 0 }, g),
        phase: isStandKind(st.kind) ? 'stand' : 'FF',
        stance: i,
        contact,
        planned: pick(planned, contact),
      };
    }
    const u = Math.min(1, (t - st.ho) / (st.to - st.ho));
    const theta = -pitch.toeOff[i] * smoother(u);
    return {
      ...poseFrom({ ...fp, origin: pivoted(st, g.mtp, theta), theta, toe: -theta }, g),
      phase: 'HO',
      stance: i,
      contact: onToes,
      planned: pick(planned, onToes),
    };
  }
  // swing from st (toe off) to its next stance (heel strike)
  const j = st.next!;
  const nx = stances[j];
  const u = Math.min(1, Math.max(0, (t - st.to) / (nx.hs - st.to)));
  const q = smoother(u);
  const thTO = pitch.toeOff[i];
  // a foot that lands on its toes lands with the heel up
  const up = raiseAt(nx, nx.hs);
  const thHS = up > 0 ? -up : pitch.heelStrike[j];
  const oTO = pivoted(st, g.mtp, -thTO);
  const oHS = pivoted(nx, up > 0 ? g.mtp : g.heelPivot, thHS);
  const yaw = lerp(st.footprint.yaw, unwrapNear(nx.footprint.yaw, st.footprint.yaw), q);
  const bump = 16 * u * u * (1 - u) * (1 - u);
  const run = nx.swing?.run ?? 0;
  // (the toes hang down while the foot is well over the floor: turned close to it they would brush it)
  const theta = lerp(-thTO, thHS, q) - run * PLAN_RUN.tuck * DEG * bump - (nx.swing?.tuck ?? 0) * bump * 4 * u * (1 - u);
  const toe = thTO * (1 - smoother(Math.min(1, u / TOE_RELEASE))) + (up > 0 ? up * smoother((u - 1 + TOE_RELEASE) / TOE_RELEASE) : 0);
  const clearance = nx.swing?.clearance ?? 0;
  const { xzFrom = 0, xzTo = 1 } = nx.swing ?? {};
  const over = xzFrom > 0 || xzTo < 1 ? smoother((u - xzFrom) / (xzTo - xzFrom)) : run > 0 ? lerp(q, glide(u, ...PLAN_RUN.swingEase), run) : q;
  const above = run * (nx.hs - st.to) * (PLAN_RUN.liftSpeed * u * (1 - u) ** 3 + PLAN_RUN.landingSpeed * u ** 3 * (1 - u));
  const origin: V3 = [lerp(oTO[0], oHS[0], over), lerp(oTO[1], oHS[1], q) + clearance * bump + above, lerp(oTO[2], oHS[2], over)];
  // (on open ground the plane under the foot turns from the one print's into the other's)
  const floor = lerp(printHeight(st.footprint, oTO[0], oTO[2]), printHeight(nx.footprint, oHS[0], oHS[2]), q);
  const [a, b] = [st.footprint.tilt, nx.footprint.tilt];
  const tilt = a || b ? { tilt: [lerp(a?.[0] ?? 0, b?.[0] ?? 0, q), lerp(a?.[1] ?? 0, b?.[1] ?? 0, q)] as const } : {};
  const corr = softMax(0, floor + clearance * bump - envelopeLow(g, origin, theta, toe), 0.004 * bump);
  return { ...poseFrom({ origin: add3(origin, [0, corr, 0]), yaw, ...tilt, theta, toe }, g), phase: 'swing', stance: null, contact: [], reason: nx.reason, planned: {} };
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
