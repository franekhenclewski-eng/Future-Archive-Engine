/**
 * The walks of a plan: each leg gets its cruise speed, path, heading, steps and footprints, and is checked before it is
 * kept. A leg is accepted when its cadence scale κ is inside PLAN_WALK.cadenceScale and no foot needs a pelvis drop of
 * more than maxDropFrac·H, for both drawers and with the acting envelope. If the first solution (the arrival solve R1
 * with the number of steps nearest to κ = 1) fails, the plan repairs it with, in this order: one more or one fewer step;
 * a lower cruise, down to arrivalScale[0] of the authored speed; and for a walk shorter than templateBelow a two- or
 * three-step template with longer ramps. The repair moves the arrival, which is published (arrivalShift). A leg that
 * cannot be repaired keeps its least bad solution and is a `reach` issue, which the validator turns into an error.
 */
import { DEG, clamp, headingTo, smoother, unwrapNear } from './frame.js';
import type { FootContext } from './foot.js';
import { PLAN_WALK, doubleSupport, froudeSpeedLimit, stepLength } from './params.js';
import { cleanPolyline, cornerAngles, filletPath, pathAt, polylineLength, type PathPlan } from './path.js';
import { raisePushOff, reachDrop, type CycleState, type PelvisInputs } from './pelvis.js';
import { makeProfile, sAt, solveArrival, vAt, type SpeedProfile } from './profile.js';
import { FACING_LEAD, facing, meanFootYaw, pairDuration, standingTurns, turnPair, turningActions } from './standing.js';
import { fitSteps, issue, restore, scheduleWalk, snapshot, type Builder, type WalkPhase } from './steps.js';
import { pointKey, type Drawer, type PlanInput, type PlannedPathPiece, type PlannedWalk, type Side, type V3 } from './types.js';

/** Authored walk speed when a walk has none (m/s): the legacy DEFAULT_WALK_SPEED (character/locomotion.ts). */
export const PLAN_DEFAULT_WALK_SPEED = 1.0;

export interface WalkState {
  start: number;
  profile: SpeedProfile;
  pieces: PlannedPathPiece[];
  from: V3;
  to: V3;
  phase: WalkPhase;
  ds: number;
  firstSide: Side;
  /** the closing feet are flat */
  settle: number;
}

/** The root heading from t0 until the next piece. */
export interface HeadingPiece {
  t0: number;
  fn: (t: number) => number;
}

/** A plan while it is built: the feet (b), the root (origin and walks) and the heading (pieces). */
export interface Draft {
  input: PlanInput;
  b: Builder;
  turning: ReturnType<typeof turningActions>;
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
    if (t < w.profile.tRest) return pathAt(w.pieces, sAt(w.profile, t)).p;
    p = w.to;
  }
  return p;
}

export function headingOf(d: Draft, t: number): number {
  let f = d.heading[0].fn;
  for (const p of d.heading) {
    if (p.t0 > t) break;
    f = p.fn;
  }
  return f(t);
}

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
  };
}

/** Largest pelvis drop for reach over [t0, t1], both drawers, as a share of the height; every `stride`-th grid instant. */
function dropOver(d: Draft, t0: number, t1: number, stride: number): number {
  const inp = pelvisInputs(d);
  let drop = 0;
  for (const g of Object.values(d.input.drawers) as Array<PlanInput['drawers'][Drawer]>) {
    const feet: FootContext = { stances: d.b.stances, foot: g.foot, pitch: { toeOff: raisePushOff(d.b, g, inp.heading, inp.root), heelStrike: d.b.heelStrike } };
    drop = Math.max(drop, reachDrop(inp, g, feet, t0, t1, stride));
  }
  return drop / d.input.body.height;
}

/** Unwrapped travel heading along a path (the sum of the arcs' sweeps), from `h0` at s = 0. */
function tangentAlong(pieces: readonly PlannedPathPiece[], ref: number): (s: number) => number {
  const starts: number[] = [];
  let h = unwrapNear(pathAt(pieces, 0).heading, ref);
  for (const pc of pieces) {
    starts.push(h);
    if (pc.kind === 'arc') h += pc.sweep;
  }
  return (s: number) => {
    let i = pieces.length - 1;
    for (let k = 0; k < pieces.length; k++)
      if (s <= pieces[k].s0 + pieces[k].length) {
        i = k;
        break;
      }
    const pc = pieces[i];
    if (pc.kind === 'line') return starts[i];
    return starts[i] + (pc.sweep * Math.min(Math.max(s - pc.s0, 0), pc.length)) / pc.length;
  };
}

/** Split a polyline at corner stops (turns sharper than cornerStopAbove). */
function splitAtStops(pts: V3[]): V3[][] {
  const angles = cornerAngles(pts);
  const legs: V3[][] = [];
  let cur: V3[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    cur.push(pts[i]);
    if (i < pts.length - 1 && Math.abs(angles[i - 1]) > PLAN_WALK.cornerStopAbove * DEG) {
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
  steps: number;
  kappa: number;
}

/** Cruise reduction and ramp stretch per repair step, and the longest ramps of a short template. */
const CRUISE_STEP = 0.02;
const STRETCH_STEP = 0.04;
const MAX_STRETCH = 2.4;

/** The solutions of a leg in the order they are tried; κ is not checked here. */
function* solutions(first: Omit<Candidate, 'steps' | 'kappa'>, lowest: number, L: number, build: (cruise: number, stretch: number) => Omit<Candidate, 'steps' | 'kappa'>): Generator<Candidate> {
  const withSteps = function* (c: Omit<Candidate, 'steps' | 'kappa'>, counts: (natural: number) => number[]): Generator<Candidate> {
    const fit = fitSteps(c.profile, c.cruise, doubleSupport(c.cruise, L), L);
    for (const steps of counts(fit.natural)) if (steps >= 2) yield { ...c, steps, kappa: fit.kappa(steps) };
  };
  yield* withSteps(first, (n) => [n, n + 1, n - 1]);
  for (let cruise = first.cruise * (1 - CRUISE_STEP); cruise >= lowest - 1e-9; cruise -= CRUISE_STEP * first.cruise) yield* withSteps(build(cruise, 1), (n) => [n, n + 1, n - 1]);
  if (first.path.length < PLAN_WALK.templateBelow) for (let stretch = 1 + STRETCH_STEP; stretch <= MAX_STRETCH; stretch += STRETCH_STEP) yield* withSteps(build(first.cruise, stretch), () => [2, 3]);
}

interface Leg {
  points: V3[];
  /** the authored walk: its start, length, effective speed and arrival target */
  walkStart: number;
  legacyLength: number;
  authoredSpeed: number;
  arrival: number;
  last: boolean;
  /** when the feet are free for this leg, and the start of the next authored walk */
  start: number;
  next: number;
}

/** Plan one leg from standing at leg.points[0]; returns when its closing feet are flat. */
function planLeg(d: Draft, leg: Leg, repair: boolean): number {
  const { b } = d;
  const L = b.L;
  const pos = leg.points[0];
  // the start turn: turn steps in place when the path starts more than maxTurnInPlace away from the feet
  const hStart = headingOf(d, leg.start);
  const feetYaw = meanFootYaw(b, hStart);
  const hp = unwrapNear(headingTo(pos, leg.points[1]), feetYaw);
  const delta = hp - feetYaw;
  let startTurn = 0;
  if (Math.abs(delta) > PLAN_WALK.maxTurnInPlace * DEG) {
    const nPairs = Math.ceil(Math.abs(delta) / (PLAN_WALK.maxTurnInPlace * DEG));
    const dur = pairDuration(b);
    for (let k = 1; k <= nPairs; k++) turnPair(b, pos, leg.start + (k - 1) * dur, feetYaw + (delta * k) / nPairs);
    startTurn = nPairs * dur;
    const hT = unwrapNear(hp, hStart);
    d.heading.push({ t0: leg.start, fn: (t) => hStart + (hT - hStart) * smoother((t - leg.start) / startTurn) });
  }
  const tGo = leg.start + startTurn;
  const vTop = froudeSpeedLimit(L);
  const v = clamp(leg.authoredSpeed, PLAN_WALK.minSpeed, vTop);
  const pathOf = (cruise: number) => filletPath(leg.points, stepLength(cruise, L) / (PLAN_WALK.maxTurnWalking * DEG), pos[1], L);
  const build = (cruise: number, stretch: number) => {
    const path = pathOf(cruise);
    return { cruise, path, profile: makeProfile(tGo, path.length, cruise, PLAN_WALK, stretch) };
  };
  let hi = Math.min(PLAN_WALK.arrivalScale[1] * v, vTop);
  hi = Math.min(hi, pathOf(hi).vCap);
  const lo = Math.min(PLAN_WALK.arrivalScale[0] * v, hi);
  const solve = () =>
    solveArrival(tGo, leg.arrival, lo, hi, (cruise) => {
      const path = pathOf(cruise);
      return { D: path.length, extra: path };
    });
  const r1 = leg.last ? solve() : null;
  const first = r1 ? { cruise: r1.cruise, path: r1.extra, profile: r1.profile } : build(hi, 1);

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
  let kept: Candidate | null = null;
  let drop = 0;
  for (const c of solutions(first, Math.min(lo, first.cruise), L, build)) {
    if (!repair) {
      walkLeg(d, leg, c);
      drop = dropOver(d, leg.start, d.walks[d.walks.length - 1].settle, 1);
      kept = c;
      break;
    }
    const kappaOut = Math.max(0, kMin - c.kappa, c.kappa - kMax);
    if (kappaOut > 1e-9 && best) continue;
    walkLeg(d, leg, c);
    const settle = d.walks[d.walks.length - 1].settle;
    drop = dropOver(d, leg.start, settle, 4);
    if (kappaOut <= 1e-9 && drop <= PLAN_WALK.maxDropFrac) drop = dropOver(d, leg.start, settle, 1);
    const cost = Math.max(0, drop - PLAN_WALK.maxDropFrac) / PLAN_WALK.maxDropFrac + 10 * kappaOut;
    if (cost <= 1e-9) {
      kept = c;
      break;
    }
    if (!best || cost < best.cost) best = { c, cost };
    undo();
  }
  if (!kept) {
    kept = best!.c;
    walkLeg(d, leg, kept);
    drop = dropOver(d, leg.start, d.walks[d.walks.length - 1].settle, 1);
  }
  const { path, profile, cruise } = kept;
  const shift = leg.last ? profile.tRest - leg.arrival : 0;
  if (path.cornerCutMax > 0.25) issue(b, { code: 'corner-cut', t: leg.start, detail: `walk at ${leg.walkStart}s cuts a corner by ${path.cornerCutMax.toFixed(2)} m`, value: path.cornerCutMax });
  if (Math.abs(shift) > 1e-3)
    issue(b, {
      code: 'arrival-shift',
      t: leg.walkStart,
      detail: `walk at ${leg.walkStart}s arrives at ${profile.tRest.toFixed(3)}s, ${shift >= 0 ? '+' : ''}${shift.toFixed(3)}s from ${leg.arrival.toFixed(3)}s`,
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
  if (rise > 1e-3)
    issue(b, {
      code: 'stairs',
      t: leg.walkStart,
      detail: `walk at ${leg.walkStart}s changes floor height by ${(rise * 1000).toFixed(0)} mm (${[...new Set(prints.map((f) => f.level))].join(', ')})`,
      value: rise,
    });
  const ws = d.walks[d.walks.length - 1];
  d.planned.push({
    start: leg.start,
    tGo,
    tArrive: profile.tRest,
    arrivalTarget: leg.last ? leg.arrival : profile.tRest,
    arrivalShift: shift,
    cruise,
    cruiseRatio: cruise / leg.authoredSpeed,
    startTurn,
    path: path.pieces,
    cornerCutMax: path.cornerCutMax,
    accel: profile.Ta,
    decel: profile.Td,
    peak: profile.vp,
    length: profile.D,
    legacyLength: leg.legacyLength,
    speed: leg.authoredSpeed,
    y: pos[1],
    tLift: ws.phase.tLift,
    cadenceScale: ws.phase.kappa,
    steps: ws.phase.steps,
    reachDrop: drop,
  });
  b.windows.push({ t0: leg.start, t1: profile.tRest, kind: 'walk' });
  return ws.settle;
}

/** Add one solution of a leg to the draft: its root, heading, footprints and stances. */
function walkLeg(d: Draft, leg: Leg, c: Candidate): void {
  const { b, input, turning } = d;
  const { profile, path } = c;
  const { tGo } = profile;
  // heading while walking: path tangent, blended in from the heading at t_go over the acceleration ramp, turning
  // toward facing targets over the last FACING_LEAD seconds
  const hGo = headingOf(d, tGo);
  const tan = tangentAlong(path.pieces, hGo);
  const off0 = hGo - tan(0);
  const gate = profile.tRest - FACING_LEAD;
  const base = (t: number) => tan(sAt(profile, t)) + off0 * (1 - smoother((t - tGo) / Math.max(profile.Ta, 1e-6)));
  const ds = doubleSupport(c.cruise, b.L);
  // the first swing foot: the side the path first turns toward, else the side of the start offset, else L
  const firstArc = path.pieces.find((p) => p.kind === 'arc');
  const turnSign = firstArc && firstArc.kind === 'arc' ? Math.sign(firstArc.sweep) : Math.abs(off0) > DEG ? -Math.sign(off0) : 0;
  const ws: WalkState = {
    start: leg.start,
    profile,
    pieces: path.pieces,
    from: leg.points[0],
    to: pathAt(path.pieces, path.length).p,
    phase: undefined as unknown as WalkPhase,
    ds,
    firstSide: turnSign < 0 ? 'R' : 'L',
    settle: profile.tRest,
  };
  d.walks.push(ws);
  d.heading.push({ t0: tGo, fn: (t) => (t >= gate ? facing(input, turning, base(t), t, gate, rootOf(d, t)) : base(t)) });
  const endBase = base(profile.tRest);
  d.heading.push({ t0: profile.tRest, fn: (t) => facing(input, turning, endBase, t, gate, ws.to) });
  const finalYaw = headingOf(d, Math.min(profile.tRest + 1.2, Math.max(profile.tRest, leg.last ? leg.next : profile.tRest)));
  const fit = fitSteps(profile, c.cruise, ds, b.L);
  ws.phase = scheduleWalk(b, { pieces: path.pieces, profile, ds, firstSide: ws.firstSide, heading: (t) => headingOf(d, t), finalYaw }, fit, c.steps);
  // the walk has settled once the closing feet are flat (they land after the root rests: CLOSING_LEAD < 0)
  ws.settle = Math.max(profile.tRest, ...b.stances.slice(-2).map((s) => s.ff));
}

/** All walks of the placement and the standing turns between and after them. */
export function planWalks(d: Draft, repair: boolean): void {
  const { input, b } = d;
  const walksIn = input.placement.actions.filter((a) => a.clip === 'walk' && a.path?.length).sort((p, q) => p.start - q.start);
  const headingAt = (t: number) => headingOf(d, t);
  const vTop = froudeSpeedLimit(b.L);
  let pos = d.origin;
  let cursor = 0;
  for (const w of walksIn) {
    const speed = (w.speed ?? PLAN_DEFAULT_WALK_SPEED) * input.castDef.gait;
    if (speed < PLAN_WALK.minSpeed - 1e-9 || speed > vTop + 1e-9)
      issue(b, { code: 'speed-band', t: w.start, detail: `walk at ${w.start}s: ${speed.toFixed(2)} m/s is outside the walking band [${PLAN_WALK.minSpeed}, ${vTop.toFixed(2)}] m/s`, value: speed });
    const authored = cleanPolyline([pos, ...w.path!.map((p) => input.points[pointKey(p)])]);
    if (authored.length < 2) continue;
    const legacyLength = polylineLength(authored);
    const arrival = w.end ?? w.start + legacyLength / speed + 0.25;
    const next = walksIn.find((x) => x.start > w.start)?.start ?? input.horizon;
    const legs = splitAtStops(authored);
    legs.forEach((pts, i) => {
      const start = i === 0 ? Math.max(w.start, cursor) : cursor;
      const points = pts.map((p) => [p[0], pos[1], p[2]] as V3);
      points[0] = pos;
      standingTurns(b, pos, cursor, start, headingAt);
      cursor = planLeg(d, { points, walkStart: w.start, legacyLength, authoredSpeed: speed, arrival, last: i === legs.length - 1, start, next }, repair);
      pos = d.walks[d.walks.length - 1].to;
    });
  }
  standingTurns(b, pos, cursor, input.horizon, headingAt);
}
