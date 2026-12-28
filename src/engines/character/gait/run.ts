/**
 * The run of a plan: which steps of a walk action are running steps, their flights, and what the pelvis does between them.
 *
 * A walk action runs where it says so (`gait: 'run'`, on the action or on a level of its `pace`). It starts and ends as a
 * walk: a body at rest cannot take off, so every run has a walk before and after it. The gait changes where the change of
 * speed passes the speed at which people change it (PLAN_RUN.changeFroude): into a run at the first heel strike after that, back at the nearest one.
 *
 * The schedule is that of the walk (steps.ts): footprint k lands at φ = k − dₖ and lifts at φ = k + 1, where dₖ is the share
 * of a step that both feet are down. A running step has dₖ < 0: it lands |dₖ| steps after the other foot has left the ground,
 * and between the two is a flight. Over the change dₖ goes, for example, 0.20, 0.06, −0.10, −0.17: no step has dₖ = 0.
 *
 * Height of the pelvis (`runBob`): in a flight nothing but gravity acts on the body, so it moves on a parabola. In a stance
 * the ground pushes it back up: the force has the shape of half a sine and a mean, over the step, of the body's weight, and
 * leans to the first half of the stance as far as the body leaves the ground higher than it lands. So contact and flight time
 * give the bounce, and height, speed and acceleration are continuous at every landing and lift-off. The pelvis is lowest a
 * little before the middle of a stance (in a walk it is highest there).
 */
import { DEG, clamp, smoother } from './frame.js';
import { PLAN_RUN, PLAN_WALK, doubleSupport, froudeSpeedLimit } from './params.js';
import { levelNow, vAt, type SpeedProfile } from './profile.js';
import type { GaitChange, RunSteps } from './types.js';

const G = 9.81;

/** Cadence of a run (steps/s) at speed v. */
export const runCadence = (v: number, L: number): number => (PLAN_RUN.cadence[0] + PLAN_RUN.cadence[1] * (v / Math.sqrt(G * L))) * Math.sqrt(G / L);

/** Double support of a run at speed v as a share of a step: negative, minus the share of the flight. */
export const runSupport = (v: number, L: number): number => 2 * Math.min(PLAN_RUN.dutyMax, PLAN_RUN.duty[0] + PLAN_RUN.duty[1] * (v / Math.sqrt(G * L))) - 1;

/** Step length of a run (m) at speed v. */
export const runStep = (v: number, L: number): number => v / runCadence(v, L);

/** The speeds of a run (m/s) that the plan can step. The validator lets a run begin where the walk of the character ends (story/locomotion.ts). */
export const runLimits = (L: number): { min: number; max: number } => ({ min: Math.sqrt(PLAN_RUN.minFroude * G * L), max: PLAN_RUN.maxSpeed });

/** The fastest run round an arc of radius r (m/s); below the slowest run: the arc is walked. */
export function runSpeedOnArc(r: number, L: number): number {
  // step length = r · maxTurn: v / (c0·√(g/L) + c1·v/L) = r·maxTurn
  const step = r * PLAN_RUN.maxTurn * DEG;
  const slope = 1 - (step * PLAN_RUN.cadence[1]) / L;
  return slope <= 0 ? PLAN_RUN.maxSpeed : Math.min(PLAN_RUN.maxSpeed, (step * PLAN_RUN.cadence[0] * Math.sqrt(G / L)) / slope);
}

/** The largest walking speed the plan assumes for the steps before and after a run. */
const walkingSpeed = (v: number, L: number): number => clamp(v, PLAN_WALK.minSpeed, froudeSpeedLimit(L));

/** When a walk with a run in it changes its gait, in time order; empty when none of its speeds is a run. */
export function gaitChanges(p: SpeedProfile, L: number): Array<{ t: number; to: 'walk' | 'run' }> {
  if (!p.runs) return [];
  const slowest = runLimits(L).min;
  const at = Math.sqrt(PLAN_RUN.changeFroude * G * L);
  // the stretches between rest and rest, with the ramps that join them
  const ramps = [{ t: p.tGo, T: p.Ta, from: 0, to: p.vp }, ...(p.ramps ?? []), { t: p.tRest - p.Td, T: p.Td, from: p.ramps?.[p.ramps.length - 1]?.to ?? p.vp, to: 0 }];
  const runs = [false, ...ramps.slice(0, -1).map((r, i) => p.runs![i] && r.to >= slowest - 1e-9), false];
  const out: Array<{ t: number; to: 'walk' | 'run' }> = [];
  ramps.forEach((r, i) => {
    if (runs[i] === runs[i + 1]) return;
    const [lo, hi] = [Math.min(r.from, r.to), Math.max(r.from, r.to)];
    const margin = PLAN_RUN.changeInside * (hi - lo);
    const share = hi - lo < 1e-9 ? 0.5 : (clamp(at, lo + margin, hi - margin) - r.from) / (r.to - r.from);
    out.push({ t: r.t + (r.T / Math.PI) * Math.acos(1 - 2 * share), to: runs[i + 1] ? 'run' : 'walk' });
  });
  return out;
}

/** The cadence of a walk with a run in it (steps/s) at time t, before it is scaled to whole steps; `walking`: that of its walking steps. */
export function mixedCadence(p: SpeedProfile, changes: ReadonlyArray<{ t: number; to: 'walk' | 'run' }>, walking: (t: number) => number, L: number): (t: number) => number {
  const half = PLAN_RUN.cadenceBlend / 2;
  return (t) => {
    const w = paceAt(
      changes.map((c) => ({ t0: c.t - half, t1: c.t + half, to: c.to })),
      t,
    );
    return (1 - w) * walking(t) + w * runCadence(vAt(p, t), L);
  };
}

/** Share of the run at time t: 0 a walk, 1 a run, smooth over each change. */
export function paceAt(changes: readonly GaitChange[], t: number): number {
  let w = 0;
  for (const c of changes) {
    if (t <= c.t0) break;
    const x = smoother((t - c.t0) / Math.max(1e-6, c.t1 - c.t0));
    w += ((c.to === 'run' ? 1 : 0) - w) * x;
  }
  return w;
}

/**
 * The steps of a walk with a run in it, for a phase `phi` with the inverse `tOf` and `steps` footprints. `room` is false when
 * the run has fewer than minFlights flights, or fewer than stepsAfter footprints are left after it.
 */
export function runSteps(p: SpeedProfile, L: number, phi: (t: number) => number, tOf: (phi: number) => number, steps: number): RunSteps {
  const d: number[] = [];
  const run: number[] = [];
  for (let k = 0; k <= steps + 1; k++) {
    d.push(doubleSupport(walkingSpeed(levelNow(p, tOf(k)), L), L));
    run.push(0);
  }
  const changes: GaitChange[] = [];
  const flights: Array<[number, number]> = [];
  let [room, early] = [true, false];
  let [soonest, from] = [0, 0];
  for (const c of gaitChanges(p, L)) {
    const k = Math.round(phi(c.t));
    if (c.to === 'run') {
      // a landing before the body has the speed would give a long, deep last stance before the first flight (footprint 1 is the first step out of standing)
      [soonest, from] = [k, Math.ceil(phi(c.t))].map((x) => Math.min(Math.max(2, x), steps));
      continue;
    }
    const to = Math.min(k, steps + 1 - PLAN_RUN.stepsAfter);
    // (without room for both flights the run takes the step before it as well)
    early ||= from > to - PLAN_RUN.minFlights;
    from = Math.max(soonest, Math.min(from, to - PLAN_RUN.minFlights));
    if (to - from < PLAN_RUN.minFlights) {
      room = false;
      continue;
    }
    const slowest = runLimits(L).min;
    for (let i = from; i < to; i++) {
      run[i] = 1;
      d[i] = runSupport(Math.max(slowest, vAt(p, tOf(i))), L);
    }
    d[from] *= PLAN_RUN.firstFlight;
    d[to - 1] *= PLAN_RUN.firstFlight;
    d[from - 1] *= PLAN_RUN.lastSupport;
    d[to] *= PLAN_RUN.lastSupport;
    // the change takes the two steps before the first flight, and the two after the last one
    changes.push({ t0: tOf(from - 2), t1: tOf(from), to: 'run' }, { t0: tOf(to - 1 - d[to - 1]), t1: tOf(to + 1), to: 'walk' });
    for (let i = from; i < to; i++) flights.push([tOf(i), tOf(i - d[i])]);
  }
  // (footprint 0: the foot that still stands when the other one has lifted)
  const beats = d.slice(0, steps + 1).map((ds, k) => ({ down: k === 0 ? tOf(0) : tOf(k - ds), up: tOf(k + 1) }));
  return { support: d, run, changes, flights, room, early, bob: runBob(beats) };
}

/** Contact of one foot in a run: from its heel strike to its toe off (s). */
export interface Beat {
  down: number;
  up: number;
}

/**
 * Height of the pelvis (m) from the contacts of both feet in time order, over the mean of a flight's lift-off and landing.
 * Where two contacts overlap (a walking step) they meet halfway, without a flight.
 */
export function runBob(beats: readonly Beat[]): (t: number) => number {
  const down = beats.map((b, i) => (i > 0 && beats[i - 1].up > b.down ? (beats[i - 1].up + b.down) / 2 : b.down));
  const up = beats.map((b, i) => (i + 1 < beats.length && beats[i + 1].down < b.up ? (beats[i + 1].down + b.up) / 2 : b.up));
  const n = beats.length;
  /** the flight before stance i (s), 0 where there is none (index n: after the last stance) */
  const air = Array.from({ length: n + 1 }, (_, i) => (i > 0 && i < n ? down[i] - up[i - 1] : 0));
  // a flight of T s begins below · G T²/4 over the mean and ends as much under it: PLAN_RUN.landingBelow, or as much as the
  // stances beside it can give when the ground only pushes (|Q| ≤ P/2 below; the terms of that are linear in `below`)
  const below = air.map(() => PLAN_RUN.landingBelow as number);
  for (let i = 0; i < n; i++) {
    const [b, a, T] = [air[i], air[i + 1], up[i] - down[i]];
    const has = PLAN_RUN.landingBelow * (b * (4 * b + 3 * T) + a * (4 * a + 5 * T));
    const share = has > 0 ? clamp((T * (2 * T + 5 * a - 3 * b)) / has, 0, 1) : 1;
    for (const k of [i, i + 1]) below[k] = Math.min(below[k], share * PLAN_RUN.landingBelow);
  }
  const rise = (k: number) => (below[k] * G * air[k] ** 2) / 4;
  return (t) => {
    if (!beats.length || t <= down[0] || t >= up[up.length - 1]) return 0;
    let i = 0;
    while (i + 1 < beats.length && down[i + 1] <= t) i++;
    const [before, after] = [air[i], air[i + 1]];
    if (t >= up[i]) return rise(i + 1) * (1 - (2 * (t - up[i])) / after) + (G / 2) * (t - up[i]) * (down[i + 1] - t);
    // the stance: height and speed at both its ends are those of the flights beside it
    const T = up[i] - down[i];
    const x = t - down[i];
    const v0 = (-G * before * (1 + below[i])) / 2;
    const v1 = (G * after * (1 - below[i + 1])) / 2;
    const w = Math.PI / T;
    // the ground pushes with half a sine that gives the change of speed, and a skew that gives the change of height
    const P = (w * (G * T + v1 - v0)) / 2;
    const Q = ((2 * w) / T) * (rise(i) + rise(i + 1) - (T * (v0 + v1)) / 2);
    return -rise(i) + v0 * x - (G * x * x) / 2 + (P / w) * (x - Math.sin(w * x) / w) + (Q / (2 * w)) * (x - Math.sin(2 * w * x) / (2 * w));
  };
}

/** The heel-off pitch of a running step at speed v (rad). */
export function runToeOff(v: number, L: number): number {
  const { min, max } = runLimits(L);
  const [a, b] = PLAN_RUN.toeOff;
  return (a + (b - a) * clamp((v - min) / (max - min), 0, 1)) * DEG;
}
