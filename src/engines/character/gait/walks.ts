/**
 * The walks of a plan: each leg gets its cruise speed, path, heading, steps and footprints, and is checked before it is
 * kept. A leg is accepted when its cadence scale κ is inside PLAN_WALK.cadenceScale and no foot needs a pelvis drop of
 * more than maxDropFrac·H, for both drawers and with the acting envelope. If the first solution (the arrival solve R1
 * with the number of steps nearest to κ = 1) fails, the plan repairs it with, in this order: one more or one fewer step;
 * a lower cruise, down to arrivalScale[0] of the authored speed; and for a walk shorter than templateBelow a two- or
 * three-step template with longer ramps. The repair moves the arrival, which is published (arrivalShift). A leg that
 * cannot be repaired keeps its least bad solution and is a `reach` issue, which the validator turns into an error.
 *
 * The heading of a walk is the path tangent, eased into and out of the arcs (path.ts bodyTurn). It is blended in from the heading at the start, and turns toward facing
 * targets over the last FACING_LEAD seconds, both only as fast as the planted feet allow (hipTwistMax): the start blend
 * is lengthened, and the part of the final turn that the two closing steps cannot take is left to turn steps after them.
 *
 * A walk over steps (flight.ts) goes over each flight at the speed of its treads, one print on each, and the stretches
 * before, between and after them are stepped like walks of their own: their worst cadence scale is the walk's κ.
 */
import { DEG, clamp, headingTo, smoother, wrap } from './frame.js';
import { FLIGHT_PACES, climbAt, climbsOf, flightFits, flightZones, flightsOn, reachOf, type FlightFit, type PlacedFlight, type StepsAhead } from './flight.js';
import { placeSwings } from './floor.js';
import type { FootContext } from './foot.js';
import { groundCurve } from './ground.js';
import { CARRY, FOLLOW_TIMES, HIP_TWIST_PLAN, carriedTo, follow, headingAt, headingRate, hipTwist, release, type HeadingPiece } from './heading.js';
import { PLAN_WALK, doubleSupport, froudeSpeedLimit, stepLength } from './params.js';
import { bodyTurn, cleanPolyline, cornerAngles, cornerStops, filletPath, polylineLength, rootOn, type PathPlan } from './path.js';
import { raisePushOff, reachDrop, type CycleState, type PelvisInputs } from './pelvis.js';
import { levelAt, makeProfile, meanCruise, sAt, solveArrival, vAt, type SpeedLevel, type SpeedProfile, type SpeedZone } from './profile.js';
import { reportUnplanned, standSitting, type Sit } from './sitting.js';
import { FACING_LEAD, facing, meanFootYaw, turnInPlace, turnIntoWalk, turningActions } from './standing.js';
import { fitSteps, issue, restore, scheduleWalk, snapshot, standsBehind, type Builder, type StepFit, type WalkPhase } from './steps.js';
import { DRAWERS, pointKey, type Climb, type Drawer, type GridCurve, type PitchCurve, type PlanInput, type PlannedPathPiece, type PlannedWalk, type Side, type V3 } from './types.js';

/** Authored walk speed when a walk has none (m/s): the legacy DEFAULT_WALK_SPEED (character/locomotion.ts). */
export const PLAN_DEFAULT_WALK_SPEED = 1.0;

export interface WalkState {
  start: number;
  profile: SpeedProfile;
  pieces: PlannedPathPiece[];
  /** root height along the path on open ground */
  ground?: GridCurve;
  from: V3;
  to: V3;
  phase: WalkPhase;
  /** the changes of the root's height on the way over steps */
  climb?: Climb[];
  ds: number;
  firstSide: Side;
  /** the closing feet are flat */
  settle: number;
  /** the authored heading after the walk (facing targets) */
  demand: (t: number) => number;
}

/** A plan while it is built: the feet (b), the root (origin and walks) and the heading (pieces). */
export interface Draft {
  input: PlanInput;
  b: Builder;
  turning: ReturnType<typeof turningActions>;
  sits: Sit[];
  origin: V3;
  walks: WalkState[];
  heading: HeadingPiece[];
  planned: PlannedWalk[];
}

export function rootOf(d: Draft, t: number): V3 {
  let p = d.origin;
  for (const w of d.walks) {
    if (t < w.start) break;
    if (t <= w.profile.tGo) return w.from;
    if (t < w.profile.tRest) return climbAt(rootOn(w.pieces, w.ground, sAt(w.profile, t)), w.climb, t);
    p = w.to;
  }
  return p;
}

export const headingOf = (d: Draft, t: number): number => headingAt(d.heading, t);

export function speedOf(d: Draft, t: number): number {
  for (const w of d.walks) if (t > w.profile.tGo && t < w.profile.tRest) return vAt(w.profile, t);
  return 0;
}

export function cycleOf(d: Draft, t: number): CycleState | null {
  for (const w of d.walks)
    if (t >= w.profile.tGo && t <= w.profile.tRest) {
      const phi = w.phase.phi(t);
      const lhs = (w.firstSide === 'L' ? 1 : 2) - w.ds;
      return { phi, ds: w.ds, phiRightHS: (w.firstSide === 'L' ? 2 : 1) - w.ds, phiLeftMid: lhs + (1 + w.ds) / 2 };
    }
  return null;
}

export function pelvisInputs(d: Draft): PelvisInputs {
  return {
    horizon: d.input.horizon,
    L: d.b.L,
    stanceHalfWidth: d.input.body.stanceHalfWidth,
    heading: (t) => headingOf(d, t),
    root: (t) => rootOf(d, t),
    speed: (t) => speedOf(d, t),
    cycle: (t) => cycleOf(d, t),
    acting: d.input.acting,
    kneels: d.b.kneels,
    sits: d.b.sits,
    ground: (x, z) => {
      const f = d.b.floor(x, z);
      return f.slope ? f.y : null;
    },
  };
}

/** The push-off and heel-strike pitches of the draft for one drawer. */
const pitchOf = (d: Draft, w: Drawer): PitchCurve => ({
  toeOff: raisePushOff(
    d.b,
    d.input.drawers[w],
    (t) => headingOf(d, t),
    (t) => rootOf(d, t),
  ),
  heelStrike: d.b.heelStrike,
});

/** Largest pelvis drop for reach over [t0, t1], both drawers, as a share of the height; every `stride`-th grid instant. */
function dropOver(d: Draft, t0: number, t1: number, stride: number): number {
  const inp = pelvisInputs(d);
  let drop = 0;
  for (const w of DRAWERS) {
    const g = d.input.drawers[w];
    const feet: FootContext = { stances: d.b.stances, foot: g.foot, pitch: pitchOf(d, w) };
    drop = Math.max(drop, reachDrop(inp, g, feet, t0, t1, stride));
  }
  return drop / d.input.body.height;
}

/** Split a polyline at its corner stops; `room`: the length beside each corner that its fillet may use (flight.ts). */
function splitAtStops(pts: V3[], L: number, room: readonly number[]): V3[][] {
  const stops = cornerStops(pts, L, room);
  const legs: V3[][] = [];
  let cur: V3[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    cur.push(pts[i]);
    if (i < pts.length - 1 && stops[i - 1]) {
      legs.push(cur);
      cur = [pts[i]];
    }
  }
  legs.push(cur);
  return legs.filter((l) => l.length >= 2);
}

/** One solution of a leg: a cruise speed with its path and profile, and a number of steps. */
interface Candidate {
  cruise: number;
  path: PathPlan;
  profile: SpeedProfile;
  /** the further speeds of the leg on this path */
  levels: SpeedLevel[];
  steps: number;
  kappa: number;
  /** a walk over steps: its flights on the path, and the phase and the footprints that they give */
  placed?: PlacedFlight[];
  over?: FlightFit;
}
type Course = Omit<Candidate, 'steps' | 'kappa' | 'over'>;

/** Double support of a leg: that of its cruise speed; with several speeds, that of their mean. */
const supportOf = (c: Pick<Candidate, 'cruise' | 'profile'>, L: number): number => doubleSupport(meanCruise(c.profile, c.cruise), L);

/** Cruise reduction and ramp stretch per repair step, and the longest ramps of a short template. */
const CRUISE_STEP = 0.02;
const STRETCH_STEP = 0.04;
const MAX_STRETCH = 2.4;

/** The phase of a leg's walk: from the speeds it is given (a corner or a flight slows the root, not the cadence floor). */
function phaseOf(c: Course, L: number): StepFit {
  const given = c.path.slow.length || c.placed ? [c.cruise, ...c.levels.map((l) => l.v)] : [c.cruise, ...(c.profile.ramps ?? []).map((r) => r.to)];
  return fitSteps(c.profile, given, supportOf(c, L), L);
}

/** The solutions of a leg in the order they are tried; κ is not checked here. */
function* solutions(first: Course, lowest: number, L: number, build: (cruise: number, stretch: number, pace?: number) => Course): Generator<Candidate> {
  const withSteps = function* (c: Course, counts: (natural: number) => number[]): Generator<Candidate> {
    const fit = phaseOf(c, L);
    if (c.placed) for (const over of flightFits(c.profile, fit, supportOf(c, L), L, c.path.pieces, c.placed)) yield { ...c, steps: over.steps, kappa: over.kappa, over };
    else for (const steps of counts(fit.natural)) if (steps >= 2) yield { ...c, steps, kappa: fit.kappa(steps) };
  };
  yield* withSteps(first, (n) => [n, n + 1, n - 1]);
  for (let cruise = first.cruise * (1 - CRUISE_STEP); cruise >= lowest - 1e-9; cruise -= CRUISE_STEP * first.cruise) yield* withSteps(build(cruise, 1), (n) => [n, n + 1, n - 1]);
  if (first.placed)
    for (const pace of FLIGHT_PACES) for (let cruise = first.cruise; cruise >= lowest - 1e-9; cruise -= 3 * CRUISE_STEP * first.cruise) yield* withSteps(build(cruise, 1, pace), () => []);
  if (first.path.length < PLAN_WALK.templateBelow || first.placed)
    for (let stretch = 1 + STRETCH_STEP; stretch <= MAX_STRETCH; stretch += STRETCH_STEP) yield* withSteps(build(first.cruise, stretch), () => [2, 3]);
}

interface Leg {
  points: V3[];
  /** the authored walk: its start, length, effective speed and arrival target (null: a walk over steps without an `end` takes the time it takes) */
  walkStart: number;
  legacyLength: number;
  authoredSpeed: number;
  /** further speeds of the leg (m/s), each from one of its points on, in order */
  pace: Array<{ at: number; speed: number }>;
  /** the flights of steps on the way, and the length beside each corner that its fillet may use */
  steps: StepsAhead[];
  room: number[];
  arrival: number | null;
  last: boolean;
  /** when the feet are free for this leg, and the start of the next authored walk */
  start: number;
  next: number;
  /** the start turn in place ends turning: the start blend goes on with it */
  turning?: boolean;
}

/** A leg laid into the draft: the solution it took, its largest pelvis drop for reach, and how far it breaks the rules. */
interface Fit {
  c: Candidate;
  drop: number;
  /** 0: the cadence scale and the reach hold; Infinity: no start blend is slow enough for the trailing foot */
  cost: number;
  /** when the leg is to arrive: the authored target, or when it gets there at its authored speed */
  due: number;
}

/**
 * Lay the leg from tGo on into the draft: the first solution that holds, else the least bad one. With `giveUp` it stops at
 * a solution whose start blend cannot be slow enough for the trailing foot (cost Infinity).
 */
function fitLeg(d: Draft, leg: Leg, tGo: number, repair: boolean, giveUp: boolean): Fit {
  const { b } = d;
  const L = b.L;
  const vTop = froudeSpeedLimit(L);
  const v = clamp(leg.authoredSpeed, PLAN_WALK.minSpeed, vTop);
  // the speeds of the leg as multiples of its cruise, and the one it has at a corner (the faster of the two sides)
  const levels = leg.pace.map((p) => ({ at: p.at, ratio: clamp(p.speed, PLAN_WALK.minSpeed, vTop) / v }));
  const ratioAfter = (i: number) => levels.reduce((r, l) => (l.at <= i ? l.ratio : r), 1);
  const ratioAt = (i: number) => Math.max(ratioAfter(i - 1), ratioAfter(i));
  const radius = (cruise: number) => stepLength(cruise, L) / (PLAN_WALK.maxTurnWalking * DEG);
  const pathOf = (cruise: number) => filletPath(leg.points, levels.length ? (i) => radius(cruise * ratioAt(i)) : radius(cruise), leg.points[0][1], L, leg.room);
  const levelsOf = (cruise: number, path: PathPlan): SpeedLevel[] => levels.map((l) => ({ s: path.at[l.at], v: cruise * l.ratio }));
  const placedOn = (path: PathPlan): PlacedFlight[] => leg.steps.map((x) => ({ flight: x.flight, offset: path.offset[x.at], a: x.a, heading: x.heading }));
  const zonesOf = (path: PathPlan, pace = 1): SpeedZone[] => [...path.slow, ...flightZones(placedOn(path), pace)];
  const course = (cruise: number, path: PathPlan, profile: SpeedProfile): Course => ({
    cruise,
    path,
    profile,
    levels: levelsOf(cruise, path),
    ...(leg.steps.length ? { placed: placedOn(path) } : {}),
  });
  const build = (cruise: number, stretch: number, pace?: number) => {
    const path = pathOf(cruise);
    return course(cruise, path, makeProfile(tGo, path.length, cruise, PLAN_WALK, stretch, levelsOf(cruise, path), zonesOf(path, pace)));
  };
  const hi = Math.min(PLAN_WALK.arrivalScale[1] * v, vTop / Math.max(1, ...levels.map((l) => l.ratio)));
  const lo = Math.min(PLAN_WALK.arrivalScale[0] * v, hi);
  const solve = (arrival: number) =>
    solveArrival(tGo, arrival, lo, hi, (cruise) => {
      const path = pathOf(cruise);
      return { D: path.length, levels: levelsOf(cruise, path), zones: zonesOf(path), extra: path };
    });
  const r1 = leg.last && leg.arrival !== null ? solve(leg.arrival) : null;
  const first = r1 ? course(r1.cruise, r1.extra, r1.profile) : build(leg.arrival === null ? v : hi, 1);
  const due = leg.arrival ?? first.profile.tRest;

  // the first solution that holds; else the least bad one
  const before = snapshot(b);
  const pieces = d.heading.length;
  const undo = () => {
    restore(b, before);
    d.heading.length = pieces;
    d.walks.pop();
  };
  const [kMin, kMax] = PLAN_WALK.cadenceScale;
  let best: { c: Candidate; cost: number } | null = null;
  for (const c of solutions(first, Math.min(lo, first.cruise), L, build)) {
    if (!repair) {
      walkLeg(d, leg, c);
      return { c, drop: dropOver(d, leg.start, d.walks[d.walks.length - 1].settle, 1), cost: 0, due };
    }
    const kappaOut = Math.max(0, kMin - c.kappa, c.kappa - kMax);
    if (kappaOut > 1e-9 && best) continue;
    if (!walkLeg(d, leg, c) && giveUp) return { c, drop: Infinity, cost: Infinity, due };
    const settle = d.walks[d.walks.length - 1].settle;
    let drop = dropOver(d, leg.start, settle, 4);
    // (over steps: with the swings that clear them)
    const over = kappaOut > 1e-9 || !c.over || placeSwings(b, d.input.drawers, { procedural: pitchOf(d, 'procedural'), identity: pitchOf(d, 'identity') }, tGo);
    if (kappaOut <= 1e-9 && drop <= PLAN_WALK.maxDropFrac) drop = dropOver(d, leg.start, settle, 1);
    const cost = Math.max(0, drop - PLAN_WALK.maxDropFrac) / PLAN_WALK.maxDropFrac + 10 * kappaOut + (over ? 0 : 1);
    if (cost <= 1e-9) return { c, drop, cost, due };
    if (!best || cost < best.cost) best = { c, cost };
    undo();
  }
  const { c, cost } = best!;
  walkLeg(d, leg, c);
  if (c.over) placeSwings(b, d.input.drawers, { procedural: pitchOf(d, 'procedural'), identity: pitchOf(d, 'identity') }, tGo);
  return { c, drop: dropOver(d, leg.start, d.walks[d.walks.length - 1].settle, 1), cost, due };
}

/** A start of a walk off its heading: pairs of turn steps in place, and whether the walk goes on with their turn (`open`). */
interface Start {
  pairs: number;
  open: boolean;
}

/** The starts to try for a turn of `turn` rad, the quickest first: the walk's first steps take what the turn steps leave. */
function startsOf(turn: number): Start[] {
  const share = PLAN_WALK.maxTurnInPlace * DEG;
  const most = PLAN_WALK.maxTurnStart * DEG;
  const counts = [...new Set([most, most / 2, 0].map((rest) => Math.max(0, Math.ceil((turn - rest) / share - 1e-9))))];
  return counts.flatMap((pairs) => (pairs > 0 && turn > pairs * share + 1e-9 ? [true, false] : [false]).map((open) => ({ pairs, open })));
}

/** Plan one leg from standing at leg.points[0]. */
function planLeg(d: Draft, leg: Leg, repair: boolean): void {
  const { b } = d;
  const pos = leg.points[0];
  const standing = snapshot(b);
  const pieces = d.heading.length;
  // the start turn: as few turn steps in place as the walk's first steps can finish, one pair more where they cannot
  const feetYaw = meanFootYaw(b, headingOf(d, leg.start));
  const off = wrap(headingTo(pos, leg.points[1]) - feetYaw);
  const turnFirst = (s: Start): number | null => {
    const to = feetYaw + Math.sign(off) * Math.min(Math.abs(off), s.pairs * PLAN_WALK.maxTurnInPlace * DEG);
    leg.turning = s.open;
    if (s.pairs === 0) return leg.start;
    return s.open ? turnIntoWalk(b, d.heading, pos, leg.start, to, s.pairs) : turnInPlace(b, d.heading, pos, leg.start, to);
  };
  const starts = startsOf(Math.abs(off));
  const tried: Array<{ start: Start; fit: Fit }> = [];
  let tGo = leg.start;
  let fit: Fit | null = null;
  for (const s of starts) {
    const go = turnFirst(s);
    if (go === null) continue;
    tGo = go;
    const f = fitLeg(d, leg, tGo, repair, s !== starts[starts.length - 1]);
    if (!repair || f.cost <= 1e-9) {
      fit = f;
      break;
    }
    tried.push({ start: s, fit: f });
    restore(b, standing);
    d.heading.length = pieces;
    d.walks.pop();
  }
  if (!fit) {
    // no start holds: the least bad one
    const least = tried.reduce((x, y) => (y.fit.cost < x.fit.cost ? y : x));
    tGo = turnFirst(least.start)!;
    fit = least.fit;
    walkLeg(d, leg, fit.c);
  }
  const { drop, c: kept, due } = fit;
  const { path, profile, cruise } = kept;
  const [kMin, kMax] = PLAN_WALK.cadenceScale;
  const shift = leg.last ? profile.tRest - due : 0;
  if (profile.levelShift === null)
    issue(b, { code: 'pace-room', t: leg.walkStart, detail: `walk at ${leg.walkStart}s (${path.length.toFixed(2)} m) has no room for its changes of speed: they are left out`, value: path.length });
  else if (profile.levelShift !== undefined && profile.levelShift > 1e-3)
    issue(b, {
      code: 'pace-shift',
      t: leg.walkStart,
      detail: `walk at ${leg.walkStart}s changes its speed up to ${profile.levelShift.toFixed(2)} m away from the path point it is given at`,
      value: profile.levelShift,
    });
  if (path.cornerCutMax > 0.25) issue(b, { code: 'corner-cut', t: leg.start, detail: `walk at ${leg.walkStart}s cuts a corner by ${path.cornerCutMax.toFixed(2)} m`, value: path.cornerCutMax });
  if (Math.abs(shift) > 1e-3)
    issue(b, {
      code: 'arrival-shift',
      t: leg.walkStart,
      detail: `walk at ${leg.walkStart}s arrives at ${profile.tRest.toFixed(3)}s, ${shift >= 0 ? '+' : ''}${shift.toFixed(3)}s from ${due.toFixed(3)}s`,
      value: shift,
    });
  if (repair && (kept.kappa < kMin - 1e-9 || kept.kappa > kMax + 1e-9))
    issue(b, {
      code: 'reach',
      t: leg.walkStart,
      detail: `walk at ${leg.walkStart}s (${path.length.toFixed(2)} m) cannot be stepped: its best fit needs ${(kept.kappa * 100).toFixed(0)} % of the cadence of its speed`,
      value: kept.kappa,
    });
  if (repair && drop > PLAN_WALK.maxDropFrac + 1e-9)
    issue(b, {
      code: 'reach',
      t: leg.walkStart,
      detail: `walk at ${leg.walkStart}s needs a pelvis drop of ${(drop * 100).toFixed(1)} % of the height to reach its footprints (limit ${(PLAN_WALK.maxDropFrac * 100).toFixed(0)} %)`,
      value: drop,
    });
  // a level change is a change of height: two named levels at one height (a landing level with a tier) are one floor
  const prints = b.stances.filter((s) => s.hs >= tGo && s.hs <= profile.tRest + 1e-9).map((s) => s.footprint);
  const heights = prints.map((f) => f.origin[1]);
  const rise = heights.length ? Math.max(...heights) - Math.min(...heights) : 0;
  const ws = d.walks[d.walks.length - 1];
  if (rise > 1e-3 && !leg.steps.length && !ws.ground && !prints.some((f) => f.tilt) && !b.issues.some((x) => x.code === 'stairs' && x.t === leg.walkStart))
    issue(b, {
      code: 'stairs',
      t: leg.walkStart,
      detail: `walk at ${leg.walkStart}s changes floor height by ${(rise * 1000).toFixed(0)} mm (${[...new Set(prints.map((f) => f.level))].join(', ')})`,
      value: rise,
    });
  d.planned.push({
    start: leg.start,
    tGo,
    tArrive: profile.tRest,
    arrivalTarget: leg.last ? due : profile.tRest,
    arrivalShift: shift,
    cruise,
    cruiseRatio: cruise / leg.authoredSpeed,
    startTurn: tGo - leg.start,
    path: path.pieces,
    cornerCutMax: path.cornerCutMax,
    accel: profile.Ta,
    decel: profile.Td,
    peak: profile.vp,
    length: profile.D,
    ...(profile.ramps ? { ramps: profile.ramps } : {}),
    legacyLength: leg.legacyLength,
    speed: leg.authoredSpeed,
    y: pos[1],
    ...(ws.climb ? { climb: ws.climb } : {}),
    ...(ws.ground ? { ground: ws.ground } : {}),
    tLift: ws.phase.tLift,
    cadenceScale: kept.kappa,
    steps: ws.phase.steps,
    reachDrop: drop,
  });
  b.windows.push({ t0: leg.start, t1: profile.tRest, kind: 'walk' });
}

/** Longest start blend (× the acceleration ramp), its step, and the walk-end turn the two closing steps can take (rad). */
const MAX_BLEND = 2.5;
const BLEND_STEP = 1.15;
const CLOSING_TURN = 2 * PLAN_WALK.maxTurnWalking * DEG;
/** The body eases into and out of a corner over this long before and after each end of its arc (s). */
const TURN_EASE = 0.2;
/** The closing feet open toward a target when its action starts at most this long after the root rests (s). */
const CLOSING_AHEAD = 0.5;
/** The closing feet are flat about this long after the root rests (s). */
const CLOSING_TIME = 0.2;

/**
 * Add one solution of a leg to the draft: its root, heading, footprints and stances. The start blend and the walk-end
 * turn are slowed until every planted leg stays within hipTwistMax; false when the start blend cannot be slow enough.
 */
function walkLeg(d: Draft, leg: Leg, c: Candidate): boolean {
  const { b } = d;
  const { tGo, tRest, Ta } = c.profile;
  const before = snapshot(b);
  const pieces = d.heading.length;
  const gate = tRest - FACING_LEAD;
  const hGo = headingOf(d, tGo);
  const near = twistFrom(b, hGo);
  // a heading that still turns near the limit stops sooner
  const carry = Math.abs(headingRate(d.heading, tGo)) * CARRY;
  const tau = FOLLOW_TIMES.find((x) => near + carry * x <= HIP_TWIST_PLAN) ?? FOLLOW_TIMES[FOLLOW_TIMES.length - 1];
  let blend = Ta;
  let closing = CLOSING_TURN;
  for (;;) {
    layLeg(d, leg, c, blend, tau, closing);
    const ws = d.walks[d.walks.length - 1];
    // at the end also where the heading comes to rest if it does not go on turning
    const rest = carriedTo((t) => headingOf(d, t), ws.settle);
    const late = hipTwist(b.stances, (t) => headingOf(d, t), Math.max(tGo, gate), ws.settle).angle > HIP_TWIST_PLAN || twistFrom(b, rest) > HIP_TWIST_PLAN;
    const early = hipTwist(b.stances, (t) => headingOf(d, t), tGo, Math.max(tGo, gate)).angle > HIP_TWIST_PLAN;
    const slower = Math.min(blend * BLEND_STEP, Ta * MAX_BLEND, tRest - tGo);
    if (late && closing > 10 * DEG) closing *= 0.8;
    else if ((early || late) && slower > blend + 1e-6) blend = slower;
    else return !early && !late;
    restore(b, before);
    d.heading.length = pieces;
    d.walks.pop();
  }
}

/** The larger angle (rad) between a heading and the two latest footprints. */
function twistFrom(b: Builder, heading: number): number {
  return Math.max(...(['L', 'R'] as const).map((s) => Math.abs(wrap(heading - b.stances[b.last[s]].footprint.yaw))));
}

/** One solution with a start blend of `blend` seconds, the start's rate fading over `tau`, and at most `closing` rad of facing turn in the closing steps. */
function layLeg(d: Draft, leg: Leg, c: Candidate, blend: number, tau: number, closing: number): void {
  const { b, input, turning } = d;
  const { profile, path } = c;
  const { tGo, tRest } = profile;
  const hGo = headingOf(d, tGo);
  const rate = headingRate(d.heading, tGo);
  const tan = bodyTurn(path.pieces, hGo, (s) => TURN_EASE * levelAt(profile, s));
  const off0 = hGo - tan(0);
  const gate = tRest - FACING_LEAD;
  const base = (t: number) => {
    const u = (t - tGo) / Math.max(blend, 1e-6);
    const carried = leg.turning ? blend * follow(u) : tau * release((t - tGo) / tau);
    return tan(sAt(profile, t)) + off0 * (1 - smoother(u)) + rate * carried;
  };
  const ds = supportOf(c, b.L);
  // the first swing foot: one that stands behind the other (a balance step), else the side the path first turns toward,
  // else the side of the start offset, else L
  const firstArc = path.pieces.find((p) => p.kind === 'arc');
  const byArc = firstArc && firstArc.kind === 'arc' ? Math.sign(firstArc.sweep) : 0;
  const byOffset = Math.abs(off0) > DEG ? -Math.sign(off0) : 0;
  const rear = standsBehind(b, 'L') ? 1 : standsBehind(b, 'R') ? -1 : 0;
  // (a start turn of more than one step opens toward it, whatever comes later)
  const turnSign = rear || (Math.abs(off0) > PLAN_WALK.maxTurnWalking * DEG ? byOffset : byArc || byOffset);
  const ground = groundCurve(b.floor, path.pieces, path.length);
  const ws: WalkState = {
    start: leg.start,
    profile,
    pieces: path.pieces,
    ...(ground ? { ground } : {}),
    from: leg.points[0],
    to: rootOn(path.pieces, ground, path.length),
    phase: undefined as unknown as WalkPhase,
    ds,
    firstSide: turnSign < 0 ? 'R' : 'L',
    settle: tRest,
    demand: base,
  };
  d.walks.push(ws);
  // the closing feet are for the heading at the end of the standing after them (at least until they are flat, at most 1.2 s)
  const tFree = leg.last ? Math.min(tRest + 1.2, Math.max(tRest + CLOSING_TIME, leg.next)) : tRest;
  let heading = base;
  if (leg.last) {
    // the facing turn of the last FACING_LEAD seconds, scaled to what the closing steps can take
    const root = (t: number) => rootOf(d, t);
    const soon = turning.filter((a) => a.start <= tRest + CLOSING_AHEAD);
    const faced = facing(input, soon, base, gate, root);
    let most = 0;
    for (let t = Math.max(gate, tGo); t <= tFree; t += 1 / 60) most = Math.max(most, Math.abs(faced(t) - base(t)));
    const share = most > closing ? closing / most : 1;
    heading = share === 1 ? faced : (t) => base(t) + (faced(t) - base(t)) * share;
    ws.demand = facing(input, turning, base, gate, root);
  }
  d.heading.push({ t0: tGo, fn: heading });
  const finalYaw = headingOf(d, tFree);
  const flights = c.over && { placed: c.placed!, locks: c.over.locks };
  ws.phase = scheduleWalk(
    b,
    { pieces: path.pieces, profile, ds, firstSide: ws.firstSide, heading: (t) => headingOf(d, t), finalYaw, ...(flights ? { flights } : {}) },
    c.over?.fit ?? phaseOf(c, b.L),
    c.steps,
  );
  if (c.over) {
    ws.climb = climbsOf(c.over.locks, c.steps, c.placed!, ds, ws.phase.tOf, tRest);
    ws.to = climbAt(ws.to, ws.climb, tRest);
  }
  // the walk has settled once the closing feet are flat (they land after the root rests: CLOSING_LEAD < 0)
  ws.settle = Math.max(tRest, ...b.stances.slice(-2).map((s) => s.ff));
}

/** The flights of steps on a walk's path, straight stretch by straight stretch, the room they leave the fillets at its corners, and what cannot be walked. */
function stepsOn(pts: readonly V3[], d: Draft): { steps: StepsAhead[]; room: number[]; refused: Array<{ why: string; value: number }> } {
  const { b, input } = d;
  const foot = reachOf(input.drawers);
  const angles = cornerAngles(pts);
  const room = angles.map(() => Infinity);
  const steps: StepsAhead[] = [];
  const refused: Array<{ why: string; value: number }> = [];
  for (let i = 0; i < pts.length - 1;) {
    let j = i + 1;
    while (j < pts.length - 1 && Math.abs(angles[j - 1]) < 1e-6) j++;
    const found = flightsOn(b.floor, pts[i], pts[j], b.hw, b.L, foot);
    if (found.refused) refused.push(found.refused);
    for (const flight of found.flights) steps.push({ at: i, flight, a: pts[i], heading: headingTo(pts[i], pts[j]) });
    if (found.flights.length) {
      const [first, last] = [found.flights[0], found.flights[found.flights.length - 1]];
      if (i > 0) room[i - 1] = Math.min(room[i - 1], first.root[0]);
      if (j < pts.length - 1) room[j - 1] = polylineLength([pts[i], pts[j]]) - last.root[last.root.length - 1];
    }
    i = j;
  }
  return { steps, room, refused };
}

/** All walks of the placement and the standing turns between and after them. */
export function planWalks(d: Draft, repair: boolean): void {
  const { input, b } = d;
  const walksIn = input.placement.actions.filter((a) => a.clip === 'walk' && a.path?.length).sort((p, q) => p.start - q.start);
  const vTop = froudeSpeedLimit(b.L);
  let pos = d.origin;
  let cursor = 0;
  let demand = d.heading[0].fn;
  for (const w of walksIn) {
    const speed = (w.speed ?? PLAN_DEFAULT_WALK_SPEED) * input.castDef.gait;
    if (speed < PLAN_WALK.minSpeed - 1e-9 || speed > vTop + 1e-9)
      issue(b, { code: 'speed-band', t: w.start, detail: `walk at ${w.start}s: ${speed.toFixed(2)} m/s is outside the walking band [${PLAN_WALK.minSpeed}, ${vTop.toFixed(2)}] m/s`, value: speed });
    const raw = [pos, ...w.path!.map((p) => input.points[pointKey(p)])];
    const authored = cleanPolyline(raw);
    if (authored.length < 2) continue;
    // the further speeds by the point of the clean path they start at; one that repeats the speed before it is no change
    const pace: Array<{ at: number; speed: number }> = [];
    for (const p of w.pace ?? []) {
      const v = p.speed * input.castDef.gait;
      if (v < PLAN_WALK.minSpeed - 1e-9 || v > vTop + 1e-9)
        issue(b, {
          code: 'speed-band',
          t: w.start,
          detail: `walk at ${w.start}s: ${v.toFixed(2)} m/s from path point ${p.from} is outside the walking band [${PLAN_WALK.minSpeed}, ${vTop.toFixed(2)}] m/s`,
          value: v,
        });
      const at = cleanPolyline(raw.slice(0, p.from + 2)).length - 1;
      if (at < authored.length - 1 && Math.abs(v - (pace[pace.length - 1]?.speed ?? speed)) > 1e-9) pace.push({ at, speed: v });
    }
    const speedAt = (i: number) => pace.reduce((v, p) => (p.at <= i ? p.speed : v), speed);
    const legacyLength = polylineLength(authored);
    const { steps, room, refused } = stepsOn(authored, d);
    for (const r of refused) issue(b, { code: 'stairs', t: w.start, detail: `walk at ${w.start}s ${r.why}`, value: r.value });
    const travel = pace.length ? authored.slice(1).reduce((t, p, i) => t + polylineLength([authored[i], p]) / speedAt(i), 0) : legacyLength / speed;
    const arrival = w.end ?? (steps.length ? null : w.start + travel + 0.25);
    const next = walksIn.find((x) => x.start > w.start)?.start ?? input.horizon;
    const legs = splitAtStops(authored, b.L, room);
    let first = 0;
    legs.forEach((pts, i) => {
      const from = first;
      first += pts.length - 1;
      const start = i === 0 ? Math.max(w.start, cursor) : cursor;
      const points = pts.map((p) => [p[0], pos[1], p[2]] as V3);
      points[0] = pos;
      standSitting(b, d.heading, input, d.sits, pos, cursor, start, false, demand);
      const legPace = pace.filter((p) => p.at > from && p.at < first).map((p) => ({ at: p.at - from, speed: p.speed }));
      const ahead = steps.filter((x) => x.at >= from && x.at < first).map((x) => ({ ...x, at: x.at - from }));
      const leg: Leg = {
        points,
        walkStart: w.start,
        legacyLength,
        authoredSpeed: speedAt(from),
        pace: legPace,
        steps: ahead,
        room: room.slice(from, first - 1),
        arrival,
        last: i === legs.length - 1,
        start,
        next,
      };
      planLeg(d, leg, repair);
      const ws = d.walks[d.walks.length - 1];
      cursor = ws.settle;
      pos = ws.to;
      demand = ws.demand;
    });
  }
  standSitting(b, d.heading, input, d.sits, pos, cursor, input.horizon, true, demand);
  reportUnplanned(b, d.sits, cursor);
}
