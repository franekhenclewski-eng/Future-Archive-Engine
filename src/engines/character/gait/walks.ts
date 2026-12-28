/**
 * The walks of a plan: each leg gets its cruise speed, path, heading, steps and footprints, and is checked before it is
 * kept. A leg is accepted when its cadence scale κ is inside PLAN_WALK.cadenceScale and no foot needs a pelvis drop of
 * more than maxDropFrac·H, for both drawers and with the acting envelope. If the first solution (the arrival solve R1
 * with the number of steps nearest to κ = 1) fails, the plan repairs it with, in this order: one more or one fewer step;
 * longer ramps, up to LONGER_RAMPS, with a faster cruise between them, which keep the arrival; a lower cruise, down to
 * arrivalScale[0] of the authored speed; and for a walk shorter than templateBelow a two- or three-step template with
 * longer ramps. The last two move the arrival, which is published (arrivalShift). A leg that cannot be repaired keeps its
 * least bad solution and is a `reach` issue, which the validator turns into an error.
 *
 * The heading of a walk is the path tangent, eased into and out of the arcs (path.ts bodyTurn). It is blended in from the heading at the start, and turns toward facing
 * targets over the last FACING_LEAD seconds, both only as fast as the planted feet allow (hipTwistMax): the start blend
 * is lengthened, and the part of the final turn that the two closing steps cannot take is left to turn steps after them.
 *
 * A walk over steps (flight.ts) goes over each flight at the speed of its treads, one print on each, and the stretches
 * before, between and after them are stepped like walks of their own: their worst cadence scale is the walk's κ.
 *
 * A walk with a run in it (run.ts) is fitted in the same way, with the speeds, corners and cadence of a run where it runs.
 */
import { smoothstep } from '../../../core/math.js';
import { issuePostures } from './acting.js';
import { DEG, clamp, headingTo, leftOf, smoother, wrap } from './frame.js';
import { FLIGHT_PACES, climbAt, climbsOf, flightFits, flightZones, flightsOn, leadAt, reachOf, type FlightFit, type PlacedFlight, type StepsAhead } from './flight.js';
import { placeSwings } from './floor.js';
import type { FootContext } from './foot.js';
import { groundCurve, isLevel } from './ground.js';
import { CARRY, FOLLOW_TIMES, HIP_TWIST_PLAN, carriedTo, follow, headingAt, headingRate, hipTwist, release, type HeadingPiece } from './heading.js';
import { PLAN_RUN, PLAN_STEPS, PLAN_WALK, cadence, cadenceIn, doubleSupport, froudeSpeedLimit, slowWalk, stepLength, walkWithout, type GivenUp, type PlanWalkParams } from './params.js';
import { bodyTurn, cleanPolyline, cornerAngles, cornerStops, filletPath, polylineLength, rootOn, type PathPlan } from './path.js';
import { pushOffOf, reachDrop, type CycleState, type PelvisInputs } from './pelvis.js';
import { givenAt, lastSpeed, levelAt, makeProfile, meanCruise, sAt, solveArrival, vAt, type SpeedLevel, type SpeedProfile, type SpeedZone } from './profile.js';
import { gaitChanges, mixedCadence, paceAt, runLimits, runSpeedOnArc, runStep, runSupport } from './run.js';
import { reportUnplanned, standSitting, type Sit } from './sitting.js';
import { FACING_LEAD, facing, meanFootYaw, turnInPlace, turnIntoWalk, turningActions, type Authored } from './standing.js';
import { fitSteps, issue, restore, scheduleWalk, snapshot, standsBehind, type Builder, type StepFit, type WalkPhase } from './steps.js';
import { DRAWERS, pointKey, type Climb, type Drawer, type GridCurve, type PitchCurve, type PlanInput, type PlannedPathPiece, type PlannedWalk, type Side, type V3 } from './types.js';

/** Authored walk speed when a walk has none (m/s). */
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
  demand: Authored;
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
      const pace = paceOf(d, t);
      const ds = pace > 0 ? (1 - pace) * w.ds + pace * runSupport(Math.max(runLimits(d.b.L).min, vAt(w.profile, t)), d.b.L) : w.ds;
      const lhs = (w.firstSide === 'L' ? 1 : 2) - ds;
      return { phi, ds, phiRightHS: (w.firstSide === 'L' ? 2 : 1) - ds, phiLeftMid: lhs + (1 + ds) / 2 };
    }
  return null;
}

/** How far the character runs at t (0 a walk, 1 a run). */
export function paceOf(d: Draft, t: number): number {
  for (const w of d.walks) if (w.phase?.run && t > w.profile.tGo && t < w.profile.tRest) return paceAt(w.phase.run.changes, t);
  return 0;
}

export function pelvisInputs(d: Draft): PelvisInputs {
  const ran = d.walks.filter((w) => w.phase?.run);
  const down = d.walks.filter((w) => w.climb?.some((c) => c.dy < 0));
  return {
    horizon: d.input.horizon,
    L: d.b.L,
    stanceHalfWidth: d.input.body.stanceHalfWidth,
    heading: (t) => headingOf(d, t),
    root: (t) => rootOf(d, t),
    speed: (t) => speedOf(d, t),
    cycle: (t) => cycleOf(d, t),
    ...(ran.length ? { run: { pace: (t: number) => paceOf(d, t), bob: (t: number) => ran.find((w) => t > w.profile.tGo && t < w.profile.tRest)?.phase.run!.bob(t) ?? 0 } } : {}),
    acting: d.input.acting,
    ...(down.length ? { lead: (t: number) => PLAN_STEPS.lead * d.b.L * down.reduce((sum, w) => sum + leadAt(w.climb!, t, w.profile.tRest), 0) } : {}),
    kneels: d.b.kneels,
    sits: d.b.sits,
    ground: (x, z) => {
      const f = d.b.floor(x, z);
      return f.slope ? f.y : null;
    },
  };
}

/** The push-off and heel-strike pitches of the draft for one drawer. */
const pitchOf = (d: Draft, w: Drawer, inp = pelvisInputs(d)): PitchCurve => pushOffOf(d.b, d.input.drawers[w], inp);

/** Largest pelvis drop for reach over [t0, t1], both drawers, as a share of the height; every `stride`-th grid instant. */
function dropOver(d: Draft, t0: number, t1: number, stride: number): number {
  const inp = pelvisInputs(d);
  let drop = 0;
  for (const w of DRAWERS) {
    const g = d.input.drawers[w];
    const feet: FootContext = { stances: d.b.stances, foot: g.foot, pitch: pitchOf(d, w, inp) };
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
  /** the walk its steps and ramps are of: PLAN_WALK, with the ramps of a run in it, or a plain one */
  gait: PlanWalkParams;
  steps: number;
  kappa: number;
  /** a walk over steps: its flights on the path, and the phase and the footprints that they give */
  placed?: PlacedFlight[];
  over?: FlightFit;
}
type Course = Omit<Candidate, 'steps' | 'kappa' | 'over'>;

/** Double support of a leg: that of its cruise speed; with several speeds, that of their mean; with a run in it, that of the walk after it. */
const supportOf = (c: Pick<Candidate, 'cruise' | 'profile'>, L: number): number =>
  doubleSupport(c.profile.runs ? Math.min(froudeSpeedLimit(L), lastSpeed(c.profile)) : meanCruise(c.profile, c.cruise), L);

/** The ramps of a walk with a run in it (params.ts PLAN_RUN). */
const RUN_RAMPS: PlanWalkParams = { ...PLAN_WALK, rampScale: PLAN_RUN.rampScale, rampMax: PLAN_RUN.rampMax };

/** Cruise reduction and ramp stretch per repair step, and the longest ramps of a short template. */
const CRUISE_STEP = 0.02;
const STRETCH_STEP = 0.04;
const MAX_STRETCH = 2.4;
/** The longest ramps of a walk with a run in it: slower into the run and out of it. */
const RUN_STRETCH = 1.4;
/** The longest ramps of a walk whose steps do not fit into its time with the usual ones. */
const LONGER_RAMPS = 1.4;
/** An arrival nearer than this to its end is on time (s). */
const ON_TIME = 1e-3;
/** A given speed further than this from the one that is walked is lost: as far as the arrival rule may move all of them (share). */
const SPEED_OFF = PLAN_WALK.arrivalScale[1] - 1 + 1e-6;

/** The longer steps of a slow walk are shortened toward a tight arc over this length of the path, and grow again behind it (m). */
const ARC_EASE = 0.5;

/**
 * How much longer than Alexander's law the steps of a leg may be at the path length s: in a tight arc as long as it leaves room for (at most
 * maxTurnWalking of turn in a step). `speed`: the one it is given there.
 */
function longestSteps(c: Course, L: number, speed: number): (s: number) => number {
  const slow = slowWalk(speed, L, c.gait);
  const arcs = c.path.slow.map((z) => ({ ...z, most: Math.min(slow, stepLength(z.v, L, 0) / stepLength(Math.min(speed, z.v), L, 0)) }));
  return (s) => Math.min(...arcs.map((z) => z.most + (slow - z.most) * smoothstep(0, ARC_EASE, Math.max(z.s0 - s, s - z.s1))), Infinity);
}

/** The phase of a leg's walk: from the speeds it is given (a corner or a flight slows the root, not the cadence floor). */
function phaseOf(c: Course, L: number): StepFit {
  const speeds = c.path.slow.length || c.placed ? [c.cruise, ...c.levels.map((l) => l.v)] : [c.cruise, ...(c.profile.ramps ?? []).map((r) => r.to)];
  const p = c.profile;
  const top = p.runs ? froudeSpeedLimit(L) : Infinity;
  const given = givenAt(
    p,
    speeds.map((v) => Math.min(v, top)),
  );
  const longest = c.path.slow.length ? longestSteps(c, L, Math.min(...speeds)) : () => Infinity;
  const walking = (t: number) => cadenceIn(vAt(p, t), L, given(t), c.gait, longest(sAt(p, t)));
  return fitSteps(p, p.runs ? mixedCadence(p, gaitChanges(p, L), walking, L) : walking, (t) => cadence(given(t), L, given(t), c.gait), supportOf(c, L));
}

/** The solutions of a leg in the order they are tried; κ is not checked here. The arrival moves only when no solution that keeps it holds. */
function* solutions({ first, lowest, build, onTime }: Courses, L: number): Generator<Candidate> {
  const withSteps = function* (c: Course, counts: (natural: number) => number[]): Generator<Candidate> {
    const fit = phaseOf(c, L);
    if (c.placed) for (const over of flightFits(c.profile, fit, supportOf(c, L), L, c.path.pieces, c.placed)) yield { ...c, steps: over.steps, kappa: over.kappa, over };
    else for (const steps of counts(fit.natural)) if (steps >= 2) yield { ...c, steps, kappa: fit.kappa(steps) };
  };
  yield* withSteps(first, (n) => [n, n + 1, n - 1]);
  for (let stretch = 1 + STRETCH_STEP, c = onTime(stretch); c; stretch += STRETCH_STEP, c = onTime(stretch)) yield* withSteps(c, (n) => [n, n + 1, n - 1]);
  for (let cruise = first.cruise * (1 - CRUISE_STEP); cruise >= lowest - 1e-9; cruise -= CRUISE_STEP * first.cruise) yield* withSteps(build(cruise, 1), (n) => [n, n + 1, n - 1]);
  if (first.placed)
    for (const pace of FLIGHT_PACES) for (let cruise = first.cruise; cruise >= lowest - 1e-9; cruise -= 3 * CRUISE_STEP * first.cruise) yield* withSteps(build(cruise, 1, pace), () => []);
  if (first.profile.runs) for (let stretch = 1 + STRETCH_STEP; stretch <= RUN_STRETCH; stretch += STRETCH_STEP) yield* withSteps(build(first.cruise, stretch), (n) => [n, n + 1, n - 1]);
  if (first.path.length < PLAN_WALK.templateBelow || first.placed)
    for (let stretch = 1 + STRETCH_STEP; stretch <= MAX_STRETCH; stretch += STRETCH_STEP) yield* withSteps(build(first.cruise, stretch), () => [2, 3]);
}

interface Leg {
  points: V3[];
  /** the authored walk: its start, effective speed and arrival target (null: a walk over steps, with a run in it, or cut on its way, takes the time it takes without an `end`) */
  walkStart: number;
  authoredSpeed: number;
  /** the leg starts with a run */
  run: boolean;
  /** further speeds of the leg (m/s), each from one of its points on, in order */
  pace: Array<{ at: number; speed: number; run: boolean }>;
  /** the flights of steps on the way, and the length beside each corner that its fillet may use */
  steps: StepsAhead[];
  room: number[];
  arrival: number | null;
  /** what it gives up so that it is not refused (params.ts walkWithout) */
  less: GivenUp;
  /** when the walk would be at rest by its speeds alone (s) */
  asked: number;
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

/** The courses of a leg from tGo on. */
interface Courses {
  first: Course;
  /** the slowest cruise */
  lowest: number;
  /** the one for a cruise speed and a stretch of the ramps */
  build: (cruise: number, stretch: number, pace?: number) => Course;
  /** the one that arrives when the first one does, with longer ramps and a faster cruise; null: there is none, or no arrival to keep */
  onTime: (stretch: number) => Course | null;
}

/** The speeds of a walk and of a run on legs of length L (m/s). */
const bandOf = (run: boolean, L: number) => (run ? runLimits(L) : { min: PLAN_WALK.minSpeed, max: froudeSpeedLimit(L) });
const withinBand = (speed: number, run: boolean, L: number) => clamp(speed, bandOf(run, L).min, bandOf(run, L).max);

function coursesOf(leg: Leg, tGo: number, L: number): Courses {
  const vTop = froudeSpeedLimit(L);
  const limits = (run: boolean) => bandOf(run, L);
  const within = (speed: number, run: boolean) => withinBand(speed, run, L);
  const v = within(leg.authoredSpeed, leg.run);
  const running = leg.run || leg.pace.some((p) => p.run);
  const walk = running ? RUN_RAMPS : PLAN_WALK;
  const gait = walkWithout(walk, leg.less);
  // the speeds of the leg as multiples of its cruise, and the one it has at a corner (the faster of the two sides)
  const levels = leg.pace.map((p) => ({ at: p.at, ratio: within(p.speed, p.run) / v, run: p.run }));
  const levelAfter = (i: number) => levels.reduce((r, l) => (l.at <= i ? l : r), { ratio: 1, run: leg.run });
  const radiusOf = (cruise: number, run: boolean) => (run ? runStep(cruise, L) / (PLAN_RUN.maxTurn * DEG) : stepLength(cruise, L, cruise, gait) / (PLAN_WALK.maxTurnWalking * DEG));
  const radius = (cruise: number) => radiusOf(cruise, leg.run);
  const radiusAt = (cruise: number, i: number) => Math.max(...[levelAfter(i - 1), levelAfter(i)].map((l) => radiusOf(cruise * l.ratio, l.run)));
  const pathOf = (cruise: number) => {
    const path = filletPath(leg.points, levels.length ? (i) => radiusAt(cruise, i) : radius(cruise), leg.points[0][1], L, leg.room);
    // a corner that is too tight for the run: run more slowly, or walked
    if (running)
      path.slow = path.slow.map((z) => {
        const arc = path.pieces.find((p) => p.kind === 'arc' && p.s0 === z.s0);
        const fast = arc?.kind === 'arc' ? runSpeedOnArc(arc.radius, L) : 0;
        return { ...z, v: fast >= limits(true).min ? fast : Math.min(z.v, vTop) };
      });
    return path;
  };
  const levelsOf = (cruise: number, path: PathPlan): SpeedLevel[] => levels.map((l) => ({ s: path.at[l.at], v: cruise * l.ratio, ...(l.run ? { run: true } : {}) }));
  const placedOn = (path: PathPlan): PlacedFlight[] => leg.steps.map((x) => ({ flight: x.flight, offset: path.offset[x.at], a: x.a, heading: x.heading }));
  const zonesOf = (path: PathPlan, pace = 1): SpeedZone[] => [...path.slow, ...flightZones(placedOn(path), pace)];
  const course = (cruise: number, path: PathPlan, profile: SpeedProfile): Course => ({
    cruise,
    path,
    profile,
    levels: levelsOf(cruise, path),
    gait,
    ...(leg.steps.length ? { placed: placedOn(path) } : {}),
  });
  const build = (cruise: number, stretch: number, pace?: number) => {
    const path = pathOf(cruise);
    return course(cruise, path, makeProfile(tGo, path.length, cruise, L, gait, stretch, levelsOf(cruise, path), zonesOf(path, pace), leg.run));
  };
  const speeds = [{ ratio: 1, run: leg.run }, ...levels];
  const hi = running
    ? Math.min(PLAN_WALK.arrivalScale[1] * v, ...speeds.map((l) => limits(l.run).max / l.ratio))
    : Math.min(PLAN_WALK.arrivalScale[1] * v, vTop / Math.max(1, ...levels.map((l) => l.ratio)));
  // (a run stays a run when all speeds of its walk are lowered)
  const lo = Math.min(Math.max(PLAN_WALK.arrivalScale[0] * v, ...speeds.filter((l) => l.run).map((l) => limits(true).min / l.ratio)), hi);
  const solve = (arrival: number, stretch = 1) =>
    solveArrival(
      tGo,
      arrival,
      lo,
      hi,
      (cruise) => {
        const path = pathOf(cruise);
        return { D: path.length, levels: levelsOf(cruise, path), zones: zonesOf(path), run: leg.run, extra: path };
      },
      L,
      gait,
      stretch,
    );
  const r1 = leg.last && leg.arrival !== null ? solve(leg.arrival) : null;
  const first = r1 ? course(r1.cruise, r1.extra, r1.profile) : build(leg.arrival === null ? v : hi, 1);
  const onTime = (stretch: number) => {
    if (!r1 || Math.abs(r1.shift) > ON_TIME || stretch > LONGER_RAMPS) return null;
    const r = solve(leg.arrival!, stretch);
    return Math.abs(r.shift) <= ON_TIME && r.profile.levelShift !== null ? course(r.cruise, r.extra, r.profile) : null;
  };
  return { first, lowest: Math.min(lo, first.cruise), build, onTime };
}

/**
 * Lay the leg from tGo on into the draft: the first solution that holds, else the least bad one. With `giveUp` it stops at
 * a solution whose start blend cannot be slow enough for the trailing foot (cost Infinity).
 */
function fitLeg(d: Draft, leg: Leg, tGo: number, repair: boolean, giveUp: boolean): Fit {
  const { b } = d;
  const L = b.L;
  const courses = coursesOf(leg, tGo, L);
  const due = leg.arrival ?? courses.first.profile.tRest;

  // the first solution that holds; else the least bad one
  const before = snapshot(b);
  const pieces = d.heading.length;
  const undo = () => {
    restore(b, before);
    d.heading.length = pieces;
    d.walks.pop();
  };
  const [kMin, kMax] = PLAN_WALK.cadenceScale;
  let best: { c: Candidate; cost: number; drop: number } | null = null;
  for (const c of solutions(courses, L)) {
    // (one whose run begins too early holds, with the hips far down before it: of the numbers of steps that hold on its course, their start blend too, the one
    // with the least drop)
    const held = best && best.cost <= 1e-9 ? best : null;
    if (held && c.profile !== held.c.profile) break;
    if (!repair) {
      walkLeg(d, leg, c);
      return { c, drop: dropOver(d, leg.start, d.walks[d.walks.length - 1].settle, 1), cost: 0, due };
    }
    const kappaOut = Math.max(0, kMin - c.kappa, c.kappa - kMax);
    if (kappaOut > 1e-9 && best) continue;
    if (!walkLeg(d, leg, c)) {
      if (held) {
        undo();
        continue;
      }
      if (giveUp) return { c, drop: Infinity, cost: Infinity, due };
    }
    const settle = d.walks[d.walks.length - 1].settle;
    let drop = dropOver(d, leg.start, settle, 4);
    // (over steps: with the swings that clear them)
    const over = kappaOut > 1e-9 || !c.over || placeSwings(b, d.input.drawers, { procedural: pitchOf(d, 'procedural'), identity: pitchOf(d, 'identity') }, tGo);
    if (kappaOut <= 1e-9 && drop <= PLAN_WALK.maxDropFrac) drop = dropOver(d, leg.start, settle, 1);
    const { room, early } = d.walks[d.walks.length - 1].phase.run ?? { room: true, early: false };
    const cost = Math.max(0, drop - PLAN_WALK.maxDropFrac) / PLAN_WALK.maxDropFrac + 10 * kappaOut + (over ? 0 : 1) + (room ? 0 : 5);
    if (cost <= 1e-9 && !early && !held) return { c, drop, cost, due };
    if (!best || cost < best.cost || (cost <= 1e-9 && drop < best.drop)) best = { c, cost, drop };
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
  const shift = leg.last && leg.arrival !== null ? profile.tRest - due : 0; // (without an arrival to keep there is none to miss)
  if (profile.levelShift === null)
    issue(b, { code: 'pace-room', t: leg.walkStart, detail: `walk at ${leg.walkStart}s (${path.length.toFixed(2)} m) has no room for its changes of speed: they are left out`, value: path.length });
  else if (profile.levelShift !== undefined && profile.levelShift > 1e-3)
    issue(b, {
      code: 'pace-shift',
      t: leg.walkStart,
      detail: `walk at ${leg.walkStart}s changes its speed up to ${profile.levelShift.toFixed(2)} m away from the path point it is given at`,
      value: profile.levelShift,
    });
  const run = d.walks[d.walks.length - 1].phase.run;
  if ((leg.run || leg.pace.some((p) => p.run)) && !(run?.room && run.flights.length))
    issue(b, {
      code: 'run-room',
      t: leg.walkStart,
      detail: `walk at ${leg.walkStart}s (${path.length.toFixed(2)} m) has no room for its run: a run is at least ${PLAN_RUN.minFlights} flights long, with walking steps before and after it`,
      value: path.length,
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
    arrivalTarget: leg.last && leg.arrival !== null ? due : profile.tRest,
    arrivalShift: shift,
    ...(leg.last && leg.arrival === null ? { asked: leg.asked } : {}),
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
    speed: leg.authoredSpeed,
    y: pos[1],
    ...(ws.climb ? { climb: ws.climb } : {}),
    ...(ws.ground ? { ground: ws.ground } : {}),
    ...(run?.flights.length ? { run: { changes: run.changes, flights: run.flights } } : {}),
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
  const root = (t: number) => rootOf(d, t);
  // (the actions before the next walk)
  const here = turning.filter((a) => a.start < leg.next);
  if (leg.last) {
    // the facing turn of the last FACING_LEAD seconds, scaled to what the closing steps can take
    const soon = turning.filter((a) => a.start <= tRest + CLOSING_AHEAD);
    const faced = facing(input, soon, base, gate, tRest + CLOSING_TIME, root, here);
    let most = 0;
    for (let t = Math.max(gate, tGo); t <= tFree; t += 1 / 60) most = Math.max(most, Math.abs(faced(t) - base(t)));
    const share = most > closing ? closing / most : 1;
    heading = share === 1 ? faced : (t) => base(t) + (faced(t) - base(t)) * share;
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
  if (leg.last) ws.demand = facing(input, here, base, gate, ws.settle, root);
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

/** Spacing of the points along a run at which its ground is looked at (m), half the length of a sole. */
const RUN_SAMPLE = 0.15;

/** What is on the way of a run that it cannot be run over: steps, or open ground that is not level under either foot (the plan has their contacts for a walk). */
function noRunOver(flights: number, pts: readonly V3[], b: Builder, half: number): string | null {
  if (flights) return 'steps';
  for (let i = 1; i < pts.length; i++) {
    const [a, c] = [pts[i - 1], pts[i]];
    const Lv = leftOf(headingTo(a, c));
    const n = Math.max(1, Math.ceil(polylineLength([a, c]) / RUN_SAMPLE));
    const edge = b.hw + half;
    for (let k = 0; k <= n; k++)
      for (const off of [-edge, 0, edge])
        if (!isLevel(b.floor(a[0] + ((c[0] - a[0]) * k) / n + Lv[0] * off, a[2] + ((c[2] - a[2]) * k) / n + Lv[2] * off).slope)) return 'open ground that is not level';
  }
  return null;
}

/** How an authored walk came out: what the validator refuses it for (story/locomotion.ts), and whether it had to wait for the walk before it. */
interface WalkResult {
  /** what is refused of the walk, and of the actions after it: no room for a change of speed or a run, no steps that its legs can take, a kneel before it stands */
  faults: number;
  /** speeds that it is given and has no room for */
  lost: number;
  /** how far it comes to rest from its `end`, or how long after the shot, and what its followers lack of their time (s) */
  miss: number;
  waits: boolean;
}

/** The findings that a walk is refused for, or an action after it that it leaves too little time. */
const REFUSED = ['pace-room', 'run-room', 'reach', 'acting-walk', 'kneel-room', 'sit-room'];
const FOLLOWERS = REFUSED.slice(3);

/** All walks of the placement and the standing turns between and after them; `less`: what each of them gives up, in their order (absent: nothing). */
function planWalks(d: Draft, repair: boolean, less: readonly GivenUp[]): WalkResult[] {
  const { input, b } = d;
  const walksIn = input.placement.actions.filter((a) => a.clip === 'walk' && a.path?.length).sort((p, q) => p.start - q.start);
  const outside = (v: number, run: boolean) => Math.abs(v - withinBand(v, run, b.L)) > 1e-9;
  const bandText = (run: boolean) => `${run ? 'running' : 'walking'} band [${+bandOf(run, b.L).min.toFixed(2)}, ${bandOf(run, b.L).max.toFixed(2)}] m/s`;
  let pos = d.origin;
  let cursor = 0;
  let demand: Authored = d.heading[0].fn;
  const results: Array<Pick<WalkResult, 'miss' | 'waits'>> = [];
  for (const [order, w] of walksIn.entries()) {
    const waits = cursor > w.start + ON_TIME;
    const speed = (w.speed ?? PLAN_DEFAULT_WALK_SPEED) * input.castDef.gait;
    const run = w.gait === 'run';
    if (outside(speed, run)) issue(b, { code: 'speed-band', t: w.start, detail: `walk at ${w.start}s: ${speed.toFixed(2)} m/s is outside the ${bandText(run)}`, value: speed });
    const raw = [pos, ...w.path!.map((p) => input.points[pointKey(p)])];
    const authored = cleanPolyline(raw);
    if (authored.length < 2) {
      issue(b, { code: 'no-way', t: w.start, detail: `walk at ${w.start}s has no length: its path ends where the character stands; it does not walk`, value: 0 });
      results.push({ miss: 0, waits });
      continue;
    }
    // the further speeds by the point of the clean path they start at; one that repeats the speed and gait before it is no change
    const pace: Array<Leg['pace'][number] & { where: string }> = [];
    for (const p of w.pace ?? []) {
      const v = p.speed * input.castDef.gait;
      const runs = p.gait === 'run';
      if (outside(v, runs))
        issue(b, {
          code: 'speed-band',
          t: w.start,
          detail: `walk at ${w.start}s: ${v.toFixed(2)} m/s from path point ${p.from} is outside the ${bandText(runs)}`,
          value: v,
        });
      const at = cleanPolyline(raw.slice(0, p.from + 2)).length - 1;
      const before = pace[pace.length - 1] ?? { speed, run };
      if (at < authored.length - 1 && (Math.abs(v - before.speed) > 1e-9 || runs !== before.run)) pace.push({ at, speed: v, run: runs, where: `from path point ${p.from} on` });
    }
    const levelFrom = (i: number) => pace.reduce((l, p) => (p.at <= i ? p : l), { speed, run });
    const speedAt = (i: number) => levelFrom(i).speed;
    const { steps, room, refused } = stepsOn(authored, d);
    for (const r of refused) issue(b, { code: 'stairs', t: w.start, detail: `walk at ${w.start}s ${r.why}`, value: r.value });
    const ground = run || pace.some((p) => p.run) ? noRunOver(steps.length, authored, b, reachOf(input.drawers).half) : null;
    if (ground) issue(b, { code: 'run-ground', t: w.start, detail: `walk at ${w.start}s runs over ${ground}: a run needs a level floor`, value: 0 });
    const travel = pace.length ? authored.slice(1).reduce((t, p, i) => t + polylineLength([authored[i], p]) / speedAt(i), 0) : polylineLength(authored) / speed;
    const asked = w.start + travel + 0.25;
    // nobody sees the arrival of a walk that is cut on its way: it keeps its speed, and with it its place at the cut
    const cut = asked > (input.shotEnd ?? Infinity) + 1e-3;
    const arrival = w.end ?? (steps.length || run || cut || pace.some((p) => p.run) ? null : asked);
    const next = walksIn.find((x) => x.start > w.start)?.start ?? input.horizon;
    const legs = splitAtStops(authored, b.L, room);
    // of a walk with several speeds: the nearest to each of them that it has on the stretch of it
    const speeds = pace.length ? [{ at: 0, speed, run, where: 'from its start on' }, ...pace].map((p) => ({ ...p, speed: withinBand(p.speed, p.run && !ground, b.L), goes: Infinity })) : [];
    let first = 0;
    legs.forEach((pts, i) => {
      const from = first;
      first += pts.length - 1;
      const start = i === 0 ? Math.max(w.start, cursor) : cursor;
      const points = pts.map((p) => [p[0], pos[1], p[2]] as V3);
      points[0] = pos;
      standSitting(b, d.heading, input, d.sits, pos, cursor, start, false, demand);
      const legPace = pace.filter((p) => p.at > from && p.at < first).map((p) => ({ ...p, at: p.at - from }));
      const ahead = steps.filter((x) => x.at >= from && x.at < first).map((x) => ({ ...x, at: x.at - from }));
      const leg: Leg = {
        points,
        walkStart: w.start,
        authoredSpeed: speedAt(from),
        run: !ground && levelFrom(from).run,
        pace: ground ? legPace.map((p) => ({ ...p, run: false })) : legPace,
        steps: ahead,
        room: room.slice(from, first - 1),
        arrival,
        less: less[order] ?? 0,
        asked,
        last: i === legs.length - 1,
        start,
        next,
      };
      planLeg(d, leg, repair);
      const ws = d.walks[d.walks.length - 1];
      speeds
        .filter((s, k) => s.at < first && (speeds[k + 1]?.at ?? Infinity) > from)
        .forEach((s, k) => {
          const v = ws.profile.goes?.[k] ?? (legPace.length ? s.speed : ws.profile.vp);
          if (Math.abs(v - s.speed) < Math.abs(s.goes - s.speed)) s.goes = v;
        });
      cursor = ws.settle;
      pos = ws.to;
      demand = ws.demand;
    });
    for (const s of speeds)
      if (Math.abs(s.goes / s.speed - 1) > SPEED_OFF)
        issue(b, {
          code: 'pace-lost',
          t: w.start,
          detail: `walk at ${w.start}s has no room for its ${s.speed.toFixed(2)} m/s ${s.where}: it goes at ${s.goes.toFixed(2)} m/s there`,
          value: s.goes,
        });
    const { tRest } = d.walks[d.walks.length - 1].profile;
    results.push({ miss: w.end !== undefined ? Math.abs(tRest - w.end) : cut ? 0 : Math.max(0, tRest - (input.shotEnd ?? Infinity)), waits });
  }
  standSitting(b, d.heading, input, d.sits, pos, cursor, input.horizon, true, demand);
  reportUnplanned(b, d.sits, cursor);
  // (a leg is over when its closing feet are flat: a kneel that ends just before that is one inside the walk)
  issuePostures(
    b,
    input,
    d.planned.map((w, i) => ({ start: w.start, tArrive: d.walks[i].settle })),
  );
  return results.map((r, i) => {
    const own = b.issues.filter((x) => x.t >= walksIn[i].start && x.t < (walksIn[i + 1]?.start ?? Infinity));
    return {
      waits: r.waits,
      faults: own.filter((x) => REFUSED.includes(x.code)).length,
      lost: own.filter((x) => x.code === 'pace-lost').length,
      miss: own.reduce((s, x) => s + (FOLLOWERS.includes(x.code) ? x.value : 0), r.miss),
    };
  });
}

const isRefused = (r: WalkResult): boolean => r.faults > 0 || r.miss > ON_TIME;

/** Of two ways to lay the first `n` walks of a character: whether `a` has fewer walks to refuse than `b`, or fewer speeds lost, or the same ones nearer to their ends. */
function fewerRefused(a: readonly WalkResult[], b: readonly WalkResult[], n: number): boolean {
  const sum = (of: readonly WalkResult[], what: (r: WalkResult) => number) => of.slice(0, n).reduce((x, r) => x + what(r), 0);
  const order = [(r: WalkResult) => Number(isRefused(r)), (r: WalkResult) => r.faults, (r: WalkResult) => r.lost, (r: WalkResult) => r.miss];
  for (const what of order) {
    const less = sum(b, what) - sum(a, what);
    if (Math.abs(less) > ON_TIME) return less > 0;
  }
  return false;
}

/**
 * The walks of a draft, as slow walks go (params.ts slowWalk, stopStretch) wherever they can. Such a walk needs more room to stop and more time, on
 * the way also for a turn: one that would be refused for that, or lose one of its speeds, or leave a kneel or crouch after it too little time, is
 * laid with the usual steps and the usual stop, all of it, and so is the walk before it, if it is that one's arrival that it waits for. One that is
 * refused with these too is laid without a first or last speed that has too little room, if that helps. So nothing is refused that the usual steps
 * can walk, and nothing for a speed that the walk can do without: the validator names it. `begin`: an empty draft.
 */
export function layWalks(begin: () => Draft, repair: boolean): Draft {
  const lay = (less: readonly GivenUp[]) => {
    const d = begin();
    return { d, less, results: planWalks(d, repair, less) };
  };
  let best = lay([]);
  if (repair)
    for (let k = 0; k < best.results.length; k++)
      for (const give of [1, 2] as const)
        for (let from = k; from >= 0 && (isRefused(best.results[k]) || (give === 1 && best.results[k].lost > 0)); from--) {
          const tried = lay(best.results.map((_, i) => (i >= from && i <= k ? give : (best.less[i] ?? 0))));
          if (fewerRefused(tried.results, best.results, k + 1)) best = tried;
          if (!tried.results[from].waits) break;
        }
  return best.d;
}
