/**
 * Foot poses of the plan: stance sub-phases of the two-segment foot with fixed pivots, and the swing.
 *
 * | window | foot segment                                      | toe                   | active points  |
 * | HS→FF  | footprint · R(heel line through heelPivot, θ_HS·(1 − u)²(1 + u)) | β = 0  | heel           |
 * | FF→HO  | footprint                                         | β = 0                 | heel, ball (+ tip standing) |
 * | HO→TO  | footprint · R(MTP line, −θ_TO·heelRise)           | β = θ_TO·heelRise (planted) | ball, tip |
 * The active points do not move within their window. The heel of a walk rises as recorded heels do: it doubles its pitch in
 * every equal share of the time (`PitchCurve.rise`), so it is barely up through mid-stance and fast at the lift, and so does
 * that before a step in place. Before a swing of a run, one to another level and a step in place that comes too soon for it
 * (`heelHalfInPlace`, standing.ts), it rises with the quintic smootherstep and is at rest at the lift.
 * A stance with a raised heel (`raise`: a crouch, a kneel on the toes) is posed like HO→TO at the pitch of raiseAt, with
 * the ball and the tip active; a foot can also land raised and leave from there. On a tread that is shorter than the sole
 * (`support`) only the points that the tread holds are active.
 *
 * Swing of a walk on one level or on open ground, and of a step in place (u ∈ [0, 1] from toe off to the next heel strike):
 * the toe joint is carried from its place on the floor to its place at the landing with the recorded speed (`swingShare`); the
 * foot turns about it, on from the rate of its lift to the pitch of its landing, which it has at `PITCH_READY`; the toe is
 * released over the first third. Vertically the joint is lerped, and a C1 soft-max correction (zero width at both ends) raises
 * the path until every envelope point (foot and toe segments) is the clearance and `swingLip` over the floor: the clearance is
 * the height of the lowest point of the drawn foot, whatever its pitch. (A bump of the origin alone is used up by a raised heel,
 * and the toe drags.)
 *
 * Swing of a run, and to another level (`ownSwing`): nobody's recorded walk has them, so they are made of quintics (q), and the
 * heel before them rises with one (`PitchCurve.rise` 0). The sole origin, pitch and yaw are lerped, the toe is released over the
 * first half, and the correction and the clearance bump 16u²(1−u)² are as above. To another level the horizontal lerp has its
 * own time (`xzFrom` to `xzTo` of the swing, floor.ts), and the foot has turned to its landing early (`turnedBy`): the ankle of a
 * foot that still points down would be carried high over the step, and the knee with it. Up, the toe joint is carried, as in a walk
 * on one level: it rises faster than it goes forward (`raisedBy`), and the toes hang down on the way as far as the step asks for
 * (`tuck`), because the shin leans over the foot there. Down, the foot is over its place before it comes down to it. In a run the
 * bump pulls the heel up behind the body (PLAN_RUN.tuck): the shin is then near level, and the foot follows it. A running foot sets
 * off and stops within short shares of its swing (PLAN_RUN.swingEase) and is steady between: with the quintic it would lie behind
 * and then wait in front of a body that covers a metre meanwhile.
 */
import { FIT } from './ground.js';
import { DEG, add3, glide, lerp, onPrint, originAboutPivot, pitchPoint, printHeight, printQuat, qMulXyzw, qPitch, qRotate, smoother, softMax, unwrapNear, type Print } from './frame.js';
import { CLEARANCE_POWER, FOOT_ROUND, LIP, PITCH_READY, PLAN_RUN, PLAN_STEPS, STEP_OVER_POWER, SWING_PITCH, SWING_SPEED, TOE_BACK, TOE_RELEASE } from './params.js';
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

/**
 * Share of its way that the toe joint of a swinging foot has made at u. Its speed has the recorded shape (Froude 0.07 to 0.32 alike): up along
 * a sine over the first part, steady, and down along a cosine to `end` of the largest speed, which is a little under the speed of the
 * walk: the foot is carried by the body when it lands, it does not wait in the air for it.
 */
export function swingShare(u: number, end: number = SWING_SPEED.end): number {
  const { up, down } = SWING_SPEED;
  const phi = Math.acos(end);
  const way = (y: number): number => {
    const rise = ((2 * up) / Math.PI) * (1 - Math.cos((Math.PI / 2) * Math.min(1, y / up)));
    const steady = Math.max(0, Math.min(y, down) - up);
    const fall = y > down ? ((1 - down) / phi) * Math.sin((phi * (y - down)) / (1 - down)) : 0;
    return rise + steady + fall;
  };
  return way(Math.min(1, Math.max(0, u))) / way(1);
}

/** Share of its turn from the push-off to the landing that a swinging foot has still to make at u of the time it takes: most of it early, the end slowly. */
export const pitchLeft = (u: number): number => Math.pow(1 - u, SWING_PITCH) * (1 + SWING_PITCH * u);

/**
 * Share of its push-off that a heel has made at u of its rise: recorded heels double their pitch every `half` of it, from the
 * first unloading to the lift (Froude 0.03 to 0.45 alike).
 */
export function heelRise(u: number, half: number): number {
  const start = Math.pow(2, -1 / half);
  return (Math.pow(2, (u - 1) / half) - start) / (1 - start);
}

/** A swing that is no recorded walk's: of a run, and to another level (on open ground every print has its own height, and a level of its own none). */
export const ownSwing = (st: Stance, nx: Stance): boolean =>
  (nx.swing?.run ?? 0) > 0 || (!st.footprint.tilt && !nx.footprint.tilt && Math.abs(nx.footprint.origin[1] - st.footprint.origin[1]) > LEVEL_EPS);

/** A swing that meets a floor higher than both its footprints. */
export const stepsOver = (st: Stance, nx: Stance): boolean =>
  !st.footprint.tilt && !nx.footprint.tilt && (nx.swing?.floorMax ?? -Infinity) > Math.max(st.footprint.origin[1], nx.footprint.origin[1]) + LEVEL_EPS;

/**
 * The clearance bump of the swing from `st` to `nx` at u: high early, so that a foot is over a raised floor soon after it leaves
 * its own, and down again in time for the knee to straighten.
 */
export function swingBump(st: Stance, nx: Stance, u: number): number {
  const bump = 16 * u * u * (1 - u) * (1 - u);
  if (ownSwing(st, nx)) return bump;
  const { up, down } = stepsOver(st, nx) ? STEP_OVER_POWER : CLEARANCE_POWER;
  return 1 - Math.pow(1 - bump, u < 0.5 ? up : down);
}

/**
 * What a swinging foot is lifted over the floor besides its clearance (m), after `made` and before `left` metres of its way.
 * `into`: how far the ground may rise into the prints it goes between (open ground, ground.ts FIT).
 */
export const swingLip = (made: number, left: number, into = 0): number => (LIP.height + into) * (1 - Math.exp(-made / LIP.up)) * (1 - Math.exp(-left / LIP.down));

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
      const theta = pitch.heelStrike[i] * (1 - u) * (1 - u) * (1 + u);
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
    const theta = -pitch.toeOff[i] * (pitch.rise[i] > 0 ? heelRise(u, pitch.rise[i]) : smoother(u));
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
  const thTO = pitch.toeOff[i];
  // a foot that lands on its toes lands with the heel up
  const up = raiseAt(nx, nx.hs);
  const thHS = up > 0 ? -up : pitch.heelStrike[j];
  const q = ownSwing(st, nx) ? smoother(u) : swingShare(u, nx.kind === 'start' ? SWING_SPEED.first : SWING_SPEED.end);
  const yaw = lerp(st.footprint.yaw, unwrapNear(nx.footprint.yaw, st.footprint.yaw), q);
  // (on open ground the plane under the foot turns from the one print's into the other's)
  const [a, b] = [st.footprint.tilt, nx.footprint.tilt];
  const tilt = a || b ? { tilt: [lerp(a?.[0] ?? 0, b?.[0] ?? 0, q), lerp(a?.[1] ?? 0, b?.[1] ?? 0, q)] as const } : {};
  const swung = (origin: V3, theta: number, toe: number): FootPose => ({
    ...poseFrom({ origin, yaw, ...tilt, theta, toe }, g),
    phase: 'swing',
    stance: null,
    contact: [],
    reason: nx.reason,
    planned: {},
  });
  const clearance = nx.swing?.clearance ?? 0;
  const bump = swingBump(st, nx, u);
  const oHS = pivoted(nx, up > 0 ? g.mtp : g.heelPivot, thHS);

  if (ownSwing(st, nx)) {
    const oTO = pivoted(st, g.mtp, -thTO);
    const run = nx.swing?.run ?? 0;
    const { turnedBy = 1, raisedBy = 1 } = nx.swing ?? {};
    const turn = Math.min(1, u / turnedBy);
    // up a step the toes hang down most at 0.4 of that turn, as the shin leans furthest: less, the higher the heel was as the foot
    // lifted (x²(1−x)³, 1 at its top: at rest at both ends, or the toe would sweep over the floor as the foot lifts)
    const hanging = (turn ** 2 * (1 - turn) ** 3) / (0.4 ** 2 * 0.6 ** 3);
    const hang = Math.max(0, (nx.swing?.tuck ?? 0) - Math.max(0, thTO - PLAN_STEPS.pushOff.up.pitch * DEG)) * hanging;
    const theta = lerp(-thTO, thHS, smoother(turn)) - run * PLAN_RUN.tuck * DEG * bump - hang;
    const toe = thTO * (1 - smoother(Math.min(1, u / TOE_RELEASE))) + (up > 0 ? up * smoother((u - 1 + TOE_RELEASE) / TOE_RELEASE) : 0);
    const { xzFrom = 0, xzTo = 1 } = nx.swing ?? {};
    const over = xzFrom > 0 || xzTo < 1 ? smoother((u - xzFrom) / (xzTo - xzFrom)) : run > 0 ? lerp(q, glide(u, ...PLAN_RUN.swingEase), run) : q;
    const above = run * (nx.hs - st.to) * (PLAN_RUN.liftSpeed * u * (1 - u) ** 3 + PLAN_RUN.landingSpeed * u ** 3 * (1 - u));
    // up a step the toe joint is carried and the foot turns about it, as in a walk on one level; else the sole origin
    const rises = raisedBy < 1;
    const raised = rises ? smoother(Math.min(1, u / raisedBy)) : q;
    const [from, to] = rises ? [st, nx].map((s) => onPrint(s.footprint, g.mtp[0], g.mtp[1])) : [oTO, oHS];
    const at: V3 = [lerp(from[0], to[0], over), lerp(from[1], to[1], raised) + clearance * bump + above, lerp(from[2], to[2], over)];
    const [jz, jy] = pitchPoint(g.mtp[0], g.mtp[1], theta);
    const origin = rises ? onPrint({ origin: at, yaw, ...tilt }, -jz, -jy) : at;
    const floor = lerp(st.footprint.origin[1], nx.footprint.origin[1], raised);
    const way = Math.hypot(oHS[0] - oTO[0], oHS[2] - oTO[2]);
    const height = clearance * bump + (1 - run) * swingLip(over * way, (1 - over) * way);
    const corr = softMax(0, floor + height - envelopeLow(g, origin, theta, toe), 0.004 * bump);
    return swung(add3(origin, [0, corr, 0]), theta, toe);
  }

  // the toe joint is carried from its place on the floor to its place at the landing; the foot turns about it as it did before the lift
  const half = pitch.rise[i];
  const rate = st.to > st.ho && half > 0 ? (-thTO * Math.LN2 * (nx.hs - st.to)) / (half * (1 - Math.pow(2, -1 / half)) * (st.to - st.ho)) : 0;
  const y = Math.min(1, u / PITCH_READY);
  const theta = lerp(thHS, -thTO, pitchLeft(y)) + rate * PITCH_READY * y * (1 - y) ** 2;
  // (the toe stays level at first, as it stood)
  const toe = Math.max(0, -theta) * (1 - smoother(Math.min(1, u / TOE_BACK))) + (up > 0 ? up * smoother((u - 1 + TOE_BACK) / TOE_BACK) : 0);
  const mTO = onPrint(st.footprint, g.mtp[0], g.mtp[1]);
  const mHS = onPrint({ ...nx.footprint, origin: oHS }, ...pitchPoint(g.mtp[0], g.mtp[1], thHS));
  const way = Math.hypot(mHS[0] - mTO[0], mHS[2] - mTO[2]);
  const height = clearance * bump + swingLip(q * way, (1 - q) * way, a || b ? FIT.into : 0);
  /** the ground under a place on the way: the plane of the one print, then that of the other */
  const ground = (x: number, z: number) => lerp(printHeight(st.footprint, x, z), printHeight(nx.footprint, x, z), q);
  const [x, z] = [lerp(mTO[0], mHS[0], q), lerp(mTO[2], mHS[2], q)];
  const flat = onPrint(nx.footprint, g.mtp[0], g.mtp[1]);
  const joint = lerp(mTO[1] - printHeight(st.footprint, mTO[0], mTO[2]), flat[1] - printHeight(nx.footprint, flat[0], flat[2]), q);
  const [jz, jy] = pitchPoint(g.mtp[0], g.mtp[1], theta);
  const origin = onPrint({ origin: [x, ground(x, z) + joint + height, z], yaw, ...tilt }, -jz, -jy);
  const corr = softMax(0, ground(origin[0], origin[2]) + height - envelopeLow(g, origin, theta, toe, FOOT_ROUND * bump), 0.004 * bump);
  return swung(add3(origin, [0, corr, 0]), theta, toe);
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
