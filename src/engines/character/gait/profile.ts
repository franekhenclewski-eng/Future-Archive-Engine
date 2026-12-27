/**
 * The speed profile of a walk and the arrival rule R1.
 *
 * Raised-cosine acceleration from rest over Ta starting at t_go, cruise at v′, raised-cosine deceleration over Td to
 * rest (acceleration is continuous; position is closed form per piece). Td is Ta, longer in a slow walk (params.ts
 * stopStretch). A walk too short to reach v′ peaks at 2D/(Ta + Td). R1: the root comes to rest at the arrival target T_arr — the authored `end`, else
 * start + L/v + 0.25 — by choosing v′ in v·arrivalScale (and ≤ the speed band's top); when no v′ in range reaches
 * T_arr, v′ is the bound and the difference is published as `arrivalShift`.
 *
 * Speed levels: a walk may change its speed without stopping. Each further level starts at a point of the path and is
 * joined to the one before it by a raised-cosine ramp that covers equal lengths of the path on both sides of that point,
 * as long as the start ramp of the faster of the two. Position stays closed form, speed and acceleration stay
 * continuous. R1 scales all levels of a walk together. A profile without further levels is the one-speed profile.
 *
 * Slow stretches (`zones`): a part of the path that is walked no faster than its own speed, whatever the walk's is: a flight
 * of steps (flight.ts), or a corner tighter than the walk's speed allows (path.ts). The walk slows down before it and speeds
 * up after it, on the faster side of its border; where there is no room to reach a speed and leave it again, that stretch of
 * the walk has the highest speed there is room for. The walk's speed itself is not lowered.
 *
 * A run (gait/run.ts) is a level like any other: the profile only keeps which of its stretches were given as one (`runs`).
 */
import { PLAN_WALK, rampTime, stopStretch, type PlanWalkParams } from './params.js';
import type { SpeedRamp } from './types.js';

export interface SpeedProfile {
  tGo: number;
  Ta: number;
  Td: number;
  /** speed reached by the start ramp (m/s): v′, or less for a walk too short to cruise */
  vp: number;
  /** path length (m) */
  D: number;
  /** rest time */
  tRest: number;
  /** the changes of speed between the start ramp and the stop ramp, in time order (absent: one speed) */
  ramps?: SpeedRamp[];
  /** the levels that were asked for and how they fit: metres the ramps had to move from their points, null = no room */
  levelShift?: number | null;
  /** which stretches are given as a run: the one after the start ramp, then the one after each of `ramps` (absent: none) */
  runs?: boolean[];
}

/** A further speed of a walk: from path length `s` (m) on, `v` m/s. */
export interface SpeedLevel {
  s: number;
  v: number;
  run?: boolean;
}

/** A part of the path, `s0` to `s1` (m), that is walked at most at `v` m/s. */
export interface SpeedZone {
  s0: number;
  s1: number;
  v: number;
}

/** The runs of a profile, or nothing when it has none. */
const runsOf = (runs: ReadonlyArray<boolean | undefined>): Pick<SpeedProfile, 'runs'> => (runs.some(Boolean) ? { runs: runs.map(Boolean) } : {});

/** Path length covered by a ramp. */
const rampLength = (r: Pick<SpeedRamp, 'T' | 'from' | 'to'>): number => ((r.from + r.to) / 2) * r.T;

/** The speed at the end of the last ramp: what the stop ramp starts from. */
export const lastSpeed = (p: SpeedProfile): number => p.ramps?.[p.ramps.length - 1]?.to ?? p.vp;

/**
 * The given speed that the cadence of a walk goes by at time t (`speeds`: all that it is given, in order): it starts with the steps of its first
 * speed and stops with those of its last, for which the stop is timed (stopStretch); between them, those of its slowest.
 */
export function givenAt(p: SpeedProfile, speeds: readonly number[]): (t: number) => number {
  const slowest = Math.min(...speeds);
  return (t) => (t < p.tGo + p.Ta ? speeds[0] : t > p.tRest - p.Td ? speeds[speeds.length - 1] : slowest);
}

/** The speed level of the path length `s`: on a ramp the faster of its two. */
export function levelAt(p: SpeedProfile, s: number): number {
  let v = p.vp;
  for (const r of p.ramps ?? []) if (r.s <= s) v = s < r.s + rampLength(r) ? Math.max(r.from, r.to) : r.to;
  return v;
}

/** The speed level at time t: on a ramp the one before it in its first half, the one after it in its second. */
export function levelNow(p: SpeedProfile, t: number): number {
  return (p.ramps ?? []).reduce((v, r) => (t >= r.t + r.T / 2 ? r.to : v), p.vp);
}

/** The mean speed between the start ramp and the stop ramp (the cruise of a walk with one speed). */
export function meanCruise(p: SpeedProfile, cruise: number): number {
  if (!p.ramps?.length) return cruise;
  return (p.D - (p.vp * p.Ta) / 2 - (lastSpeed(p) * p.Td) / 2) / (p.tRest - p.Td - p.tGo - p.Ta);
}

/**
 * The profile of a walk of D m on legs of length L; `stretch` ≥ 1 lengthens the start and stop ramps (a short walk taken more
 * slowly). Levels that do not fit between those two ramps are left out (levelShift null). `run`: the cruise is a run.
 */
export function makeProfile(
  tGo: number,
  D: number,
  cruise: number,
  L: number,
  gait: PlanWalkParams = PLAN_WALK,
  stretch = 1,
  levels: readonly SpeedLevel[] = [],
  zones: readonly SpeedZone[] = [],
  run = false,
): SpeedProfile {
  if (zones.some((z) => z.v < Math.max(cruise, ...levels.map((l) => l.v)))) return zonedProfile(tGo, D, cruise, L, gait, stretch, levels, zones, run);
  if (levels.length) return levelProfile(tGo, D, cruise, L, gait, stretch, levels, run) ?? { ...makeProfile(tGo, D, cruise, L, gait, stretch, [], [], run), levelShift: null };
  const Ta = rampTime(cruise, gait) * stretch;
  const Td = Ta * stopStretch(cruise, L, gait);
  if (D <= 0) return { tGo, Ta, Td, vp: 0, D: 0, tRest: tGo };
  if (D >= (cruise * (Ta + Td)) / 2) return { tGo, Ta, Td, vp: cruise, D, tRest: tGo + Ta + (D - (cruise * (Ta + Td)) / 2) / cruise + Td, ...runsOf([run]) };
  const vp = (2 * D) / (Ta + Td);
  return { tGo, Ta, Td, vp, D, tRest: tGo + Ta + Td, ...runsOf([run]) };
}

/** The profile with its levels, or null when their ramps do not fit between the start ramp and the stop ramp. */
function levelProfile(tGo: number, D: number, cruise: number, L: number, gait: PlanWalkParams, stretch: number, levels: readonly SpeedLevel[], run: boolean): SpeedProfile | null {
  const Ta = rampTime(cruise, gait) * stretch;
  const vEnd = levels[levels.length - 1].v;
  const Td = rampTime(vEnd, gait) * stopStretch(vEnd, L, gait) * stretch;
  const s0 = (cruise * Ta) / 2;
  const sEnd = D - (vEnd * Td) / 2;
  const ramps: SpeedRamp[] = levels.map((l, i) => {
    const from = i === 0 ? cruise : levels[i - 1].v;
    return { t: 0, T: rampTime(Math.max(from, l.v), gait), s: 0, from, to: l.v };
  });
  // each ramp as near to its point as its neighbours let it be: from the start on, then back from the end
  const centred = ramps.map((r, i) => levels[i].s - rampLength(r) / 2);
  let free = s0;
  ramps.forEach((r, i) => {
    r.s = Math.max(centred[i], free);
    free = r.s + rampLength(r);
  });
  free = sEnd;
  for (let i = ramps.length - 1; i >= 0; i--) {
    ramps[i].s = Math.min(ramps[i].s, free - rampLength(ramps[i]));
    free = ramps[i].s;
  }
  if (free < s0 - 1e-9) return null;
  let t = tGo + Ta;
  let s = s0;
  for (const r of ramps) {
    t += (r.s - s) / r.from;
    r.t = t;
    t += r.T;
    s = r.s + rampLength(r);
  }
  return {
    tGo,
    Ta,
    Td,
    vp: cruise,
    D,
    tRest: t + (sEnd - s) / vEnd + Td,
    ramps,
    levelShift: Math.max(...ramps.map((r, i) => Math.abs(r.s - centred[i]))),
    ...runsOf([run, ...levels.map((l) => l.run)]),
  };
}

/** A stretch of the path, `s0` to `s1` (m), that is walked at one speed `v`, or run; `held`: the speed is that of a corner or a flight of steps. */
type Section = SpeedZone & { run: boolean; held: boolean };

/** The path cut at the borders of its speed levels and zones; a level starts half its ramp into the slower side, as without zones. */
function sectionsOf(D: number, cruise: number, gait: PlanWalkParams, levels: readonly SpeedLevel[], zones: readonly SpeedZone[], run: boolean): Section[] {
  const starts = levels.map((l, i) => {
    const from = i === 0 ? cruise : levels[i - 1].v;
    const half = rampLength({ T: rampTime(Math.max(from, l.v), gait), from, to: l.v }) / 2;
    return l.s + (l.v < from ? half : -half);
  });
  const cuts = [...new Set([0, D, ...starts, ...zones.flatMap((z) => [z.s0, z.s1])].map((s) => Math.min(D, Math.max(0, s))))].sort((a, b) => a - b);
  const out: Section[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const [s0, s1] = [cuts[i - 1], cuts[i]];
    const mid = (s0 + s1) / 2;
    const at = levels.reduce<{ v: number; run?: boolean }>((v, l, k) => (starts[k] <= mid ? l : v), { v: cruise, run });
    const v = zones.reduce((least, z) => (z.s0 <= mid && z.s1 >= mid ? Math.min(least, z.v) : least), at.v);
    out.push({ s0, s1, v, run: at.run ?? false, held: v < at.v });
  }
  return out;
}

/** Neighbours with one speed and one gait are one stretch. */
function joined(list: readonly Section[]): Section[] {
  const out: Section[] = [];
  for (const x of list) {
    const p = out[out.length - 1];
    if (p && Math.abs(p.v - x.v) < 1e-9 && p.run === x.run) Object.assign(p, { s1: x.s1, held: p.held || x.held });
    else out.push({ ...x });
  }
  return out;
}

/** The profile of a walk with slow stretches: every stretch at the highest speed that its ramps leave room for. */
function zonedProfile(
  tGo: number,
  D: number,
  cruise: number,
  L: number,
  gait: PlanWalkParams,
  stretch: number,
  levels: readonly SpeedLevel[],
  zones: readonly SpeedZone[],
  run: boolean,
): SpeedProfile {
  const T = (v: number) => rampTime(v, gait);
  const slow = stopStretch(levels[levels.length - 1]?.v ?? cruise, L, gait);
  // what the ramps of a stretch walked at v take of it, from the speed before it and to the one after it (0: standing)
  const start = (v: number) => (v * T(v) * stretch) / 2;
  const between = (u: number, v: number) => (u < v ? ((u + v) / 2) * T(v) : 0);
  let list = joined(sectionsOf(D, cruise, gait, levels, zones, run));
  const need = (i: number, v: number) => (i === 0 ? start(v) : between(list[i - 1].v, v)) + (i === list.length - 1 ? slow * start(v) : between(list[i + 1].v, v));
  // A first stretch with too little room to come up to its speed, or a last one with too little to stop from it, beside one that is no slower:
  // the walk is on its way up, or down, all along it, so it goes with the other one. A corner or a flight keeps its speed and takes the room it
  // lacks from the other one. (Slowed down to the room it has, it could hold the stretches beside it to that speed: the walk crept for metres.)
  const fitEnds = () => {
    for (const first of [true, false]) {
      const [x, beside] = first ? [list[0], list[1]] : [list[list.length - 1], list[list.length - 2]];
      const lacks = (first ? 1 : slow) * start(x.v) - (x.s1 - x.s0);
      if (!beside || x.v > beside.v + 1e-9 || lacks <= 1e-9) continue;
      const taken = x.held && x.v < beside.v - 1e-9 ? Math.min(lacks, beside.s1 - beside.s0) : x.s0 - x.s1;
      if (first) x.s1 = beside.s0 = x.s1 + taken;
      else x.s0 = beside.s1 = x.s0 - taken;
      if (Math.abs(x.v - beside.v) < 1e-9) beside.held ||= x.held;
      list = joined(list.filter((y) => y.s1 - y.s0 > 1e-9));
      return true;
    }
    return false;
  };
  while (fitEnds());
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < list.length && !changed; i++) {
      const x = list[i];
      const len = x.s1 - x.s0;
      if (need(i, x.v) <= len + 1e-9) continue;
      changed = true;
      const near = [list[i - 1]?.v, list[i + 1]?.v].filter((v): v is number => v !== undefined);
      const least = near.length ? Math.max(...near.filter((v) => v < x.v), 0) : 0;
      if (near.length && need(i, least) > len + 1e-9) {
        // no room even for the faster neighbour's speed: the stretch belongs to the slower one, whose ramp goes on in the other
        x.v = Math.min(...near, x.v * (1 - 1e-6));
      } else {
        let [lo, hi] = [least, x.v];
        for (let k = 0; k < 50; k++) {
          const m = (lo + hi) / 2;
          if (need(i, m) <= len) lo = m;
          else hi = m;
        }
        x.v = lo;
      }
      list = joined(list);
      while (fitEnds());
    }
  }
  const [first, last] = [list[0], list[list.length - 1]];
  const Ta = T(first.v) * stretch;
  const Td = T(last.v) * slow * stretch;
  const ramps: SpeedRamp[] = [];
  let t = tGo + Ta;
  let s = start(first.v);
  for (let i = 1; i < list.length; i++) {
    const [from, to] = [list[i - 1].v, list[i].v];
    // (from a walk to a run of the same speed there is nothing to change: a ramp there would begin inside the one before it)
    const r = { t: 0, T: Math.abs(from - to) < 1e-9 ? 0 : T(Math.max(from, to)), s: 0, from, to };
    r.s = to > from ? list[i].s0 : list[i].s0 - rampLength(r);
    r.t = t + (r.s - s) / from;
    ramps.push(r);
    t = r.t + r.T;
    s = r.s + rampLength(r);
  }
  return { tGo, Ta, Td, vp: first.v, D, tRest: t + (D - slow * start(last.v) - s) / last.v + Td, ...(ramps.length ? { ramps } : {}), ...runsOf(list.map((x) => x.run)) };
}

/** Arc length travelled at time t. */
export function sAt(p: SpeedProfile, t: number): number {
  if (t <= p.tGo || p.D === 0) return 0;
  if (t >= p.tRest) return p.D;
  const tau = t - p.tGo;
  if (tau < p.Ta) return (p.vp / 2) * (tau - (p.Ta / Math.PI) * Math.sin((Math.PI * tau) / p.Ta));
  const sA = (p.vp * p.Ta) / 2;
  const tD = p.tRest - p.Td;
  const r = rampBefore(p, t);
  if (t < tD) {
    if (!r) return sA + p.vp * (t - p.tGo - p.Ta);
    const x = t - r.t;
    if (x < r.T) return r.s + r.from * x + ((r.to - r.from) / 2) * (x - (r.T / Math.PI) * Math.sin((Math.PI * x) / r.T));
    return r.s + rampLength(r) + r.to * (x - r.T);
  }
  const u = t - tD;
  const v = lastSpeed(p);
  const sD = p.D - (v * p.Td) / 2;
  return sD + (v / 2) * (u + (p.Td / Math.PI) * Math.sin((Math.PI * u) / p.Td));
}

/** The last change of speed that has begun at t. */
function rampBefore(p: SpeedProfile, t: number): SpeedRamp | null {
  let r: SpeedRamp | null = null;
  for (const x of p.ramps ?? []) if (x.t <= t) r = x;
  return r;
}

/** Speed at time t. */
export function vAt(p: SpeedProfile, t: number): number {
  if (t <= p.tGo || t >= p.tRest || p.D === 0) return 0;
  const tau = t - p.tGo;
  if (tau < p.Ta) return (p.vp / 2) * (1 - Math.cos((Math.PI * tau) / p.Ta));
  const tD = p.tRest - p.Td;
  if (t < tD) {
    const r = rampBefore(p, t);
    if (!r) return p.vp;
    return t < r.t + r.T ? r.from + ((r.to - r.from) / 2) * (1 - Math.cos((Math.PI * (t - r.t)) / r.T)) : r.to;
  }
  return (lastSpeed(p) / 2) * (1 + Math.cos((Math.PI * (t - tD)) / p.Td));
}

export interface ArrivalSolve<T> {
  cruise: number;
  profile: SpeedProfile;
  extra: T;
  /** actual rest − arrival target (s): 0 when R1 holds */
  shift: number;
}

/**
 * R1: the cruise v′ ∈ [lo, hi] at which the root rests at `tArr`. `build(v′)` returns the path length for v′ (the
 * fillets depend on it), the further speed levels, and anything else the caller wants back. `stretch`: of the ramps (makeProfile).
 */
export function solveArrival<T>(
  tGo: number,
  tArr: number,
  lo: number,
  hi: number,
  build: (v: number) => { D: number; levels?: readonly SpeedLevel[]; zones?: readonly SpeedZone[]; run?: boolean; extra: T },
  L: number,
  gait: PlanWalkParams = PLAN_WALK,
  stretch = 1,
): ArrivalSolve<T> {
  const at = (v: number) => {
    const b = build(v);
    return { v, b, prof: makeProfile(tGo, b.D, v, L, gait, stretch, b.levels, b.zones, b.run) };
  };
  const top = at(hi);
  if (top.prof.tRest >= tArr || hi <= lo) return { cruise: hi, profile: top.prof, extra: top.b.extra, shift: top.prof.tRest - tArr };
  const bottom = at(lo);
  if (bottom.prof.tRest <= tArr) return { cruise: lo, profile: bottom.prof, extra: bottom.b.extra, shift: bottom.prof.tRest - tArr };
  let a = lo;
  let b = hi;
  for (let i = 0; i < 80; i++) {
    const m = (a + b) / 2;
    if (at(m).prof.tRest > tArr) a = m;
    else b = m;
  }
  const best = at(b);
  return { cruise: b, profile: best.prof, extra: best.b.extra, shift: best.prof.tRest - tArr };
}
