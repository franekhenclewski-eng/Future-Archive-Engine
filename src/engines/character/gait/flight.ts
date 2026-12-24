/**
 * Walks over steps. Where a straight stretch of a walk crosses risers, one after another, it has a flight: the last whole
 * print before the first riser, one print on every tread, and the first whole print after the last riser. A tread is
 * shorter than a boot, so the place of these prints follows from the steps (params.ts PLAN_STEPS), the speed of the flight
 * from the distance between them, and the phase of the walk is fitted so that the root passes over each of them at the
 * time it passes over any other print: between flights, and before and after them, the walk has a whole number of steps
 * again, at a cadence scale within PLAN_WALK.cadenceScale. A single riser (the edge of a platform) is a flight without a
 * tread in between.
 *
 * What cannot be walked is refused with its reason: steps crossed sideways or at an angle, a riser too high, treads that
 * hold too little of the sole, a walk that starts, turns or ends on the steps.
 */
import { DEG, clamp, fwd, headingTo, leftOf, smoother } from './frame.js';
import { PLAN_STEPS, PLAN_WALK } from './params.js';
import { sAt, type SpeedProfile, type SpeedZone } from './profile.js';
import type { StepFit } from './steps.js';
import { LEVEL_EPS } from './sweep.js';
import { DRAWERS, type Climb, type Drawer, type DrawerGeometry, type FloorSample, type FloorSampler, type PlannedPathPiece, type Side, type V3 } from './types.js';

export interface Flight {
  /** floor heights and level names, from before the first riser, over the treads, to after the last riser */
  y: number[];
  level: string[];
  /** where the print of each of them lies on the way (m from the start of the segment), per side, and where the root passes it */
  at: Record<Side, number[]>;
  root: number[];
  /** how much earlier the first print may lie, and how much later the last one (m) */
  slack: [number, number];
}

/** How far a foot reaches from its sole origin along its length, the ball (nearest and furthest of both drawers), its half width, and each sole. */
interface Reach {
  tip: number;
  heel: number;
  ball: [number, number];
  half: number;
  soles: Array<{ tip: number; heel: number }>;
}

export function reachOf(drawers: Record<Drawer, DrawerGeometry>): Reach {
  const feet = DRAWERS.map((d) => drawers[d].foot);
  const soles = feet.map((f) => ({ tip: Math.max(...f.envelope.toe.map((p) => p[0])), heel: -Math.min(...f.envelope.foot.map((p) => p[0])) }));
  const balls = feet.map((f) => f.ball[0]);
  return {
    tip: Math.max(...soles.map((s) => s.tip)),
    heel: Math.max(...soles.map((s) => s.heel)),
    ball: [Math.min(...balls), Math.max(...balls)],
    half: Math.max(...feet.map((f) => f.halfWidth)),
    soles,
  };
}

/** Spacing of the floor samples along the way (m); a level shorter than TREAD_MIN belongs to the edge between its neighbours (a slanted side). */
const SAMPLE = 0.01;
const TREAD_MIN = 0.1;
/** The ball stays this far inside the rounded edge of its tread (m). */
const NOSING = 0.005;

interface Level {
  y: number | null;
  level: string;
  s0: number;
  s1: number;
}

/** A change of height on the way: where the level before it ends, where the one after it begins, and the two. */
interface Riser {
  from: number;
  to: number;
  dy: number;
  before: Level;
  after: Level;
}

/** The levels along a line from `a` for `len` m on heading `h`, `off` m to its left. */
function levelsAlong(floor: FloorSampler, a: V3, h: number, len: number, off: number): Level[] {
  const [F, Lv] = [fwd(h), leftOf(h)];
  const at = (s: number) => floor(a[0] + F[0] * s + Lv[0] * off, a[2] + F[2] * s + Lv[2] * off);
  // (open ground has a slope and no levels: its height changes without an edge)
  const same = (p: FloorSample, q: FloorSample) => (p.y === null || q.y === null ? p.y === q.y : Math.abs(p.y - q.y) <= LEVEL_EPS || !!(p.slope && q.slope));
  const n = Math.max(1, Math.ceil(len / SAMPLE));
  let prev = at(0);
  const out: Level[] = [{ y: prev.y, level: prev.level, s0: 0, s1: len }];
  for (let i = 1; i <= n; i++) {
    const s = (len * i) / n;
    const here = at(s);
    if (!same(here, prev)) {
      let [lo, hi] = [(len * (i - 1)) / n, s];
      for (let k = 0; k < 10; k++) {
        const m = (lo + hi) / 2;
        if (same(at(m), prev)) lo = m;
        else hi = m;
      }
      out[out.length - 1].s1 = lo;
      out.push({ y: here.y, level: here.level, s0: hi, s1: len });
    }
    prev = here;
  }
  return out.filter((l, i) => i === 0 || i === out.length - 1 || l.s1 - l.s0 >= TREAD_MIN);
}

/**
 * The width (m) of the steps of a walk of which only a part goes over them, because its path leaves them at the side; null
 * when all lines of the feet stay inside that width (a walk along the steps), or the floor does not know its steps.
 */
function leftWidth(floor: FloorSampler, a: V3, h: number, lines: ReadonlyArray<{ off: number; risers: readonly Riser[] }>): number | null {
  const [F, Lv] = [fwd(h), leftOf(h)];
  const at = (s: number, off: number): [number, number] => [a[0] + F[0] * s + Lv[0] * off, a[2] + F[2] * s + Lv[2] * off];
  const all = lines.flatMap((x) => x.risers);
  const ends = [Math.min(...all.map((r) => r.from)), Math.max(...all.map((r) => r.to))];
  const steps = lines.flatMap(({ off, risers }) => risers.map((r) => floor(...at(r.to + 1e-3, off)).steps)).find((x) => x !== undefined);
  if (!steps) return null;
  const across = ([x, z]: [number, number]) => (x - steps.at[0]) * Math.cos(steps.heading) - (z - steps.at[1]) * Math.sin(steps.heading);
  return lines.some((l) => ends.some((s) => Math.abs(across(at(s, l.off))) > steps.width / 2)) ? steps.width : null;
}

/** The flights of one straight segment of a walk, or why its steps cannot be walked. */
export function flightsOn(floor: FloorSampler, a: V3, b: V3, hw: number, L: number, foot: Reach): { flights: Flight[]; refused?: { why: string; value: number } } {
  const h = headingTo(a, b);
  const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
  const refuse = (why: string, value = 0) => ({ flights: [], refused: { why, value } });
  const edge = hw + foot.half;
  // the ground under both feet: the inner, middle and outer line of each
  const lines = ([1, -1] as const).flatMap((sg) => [-foot.half, 0, foot.half].map((w) => ({ off: sg * (hw + w), levels: levelsAlong(floor, a, h, len, sg * (hw + w)) })));
  if (lines.some((l) => l.levels.some((x) => x.y === null))) return { flights: [] }; // no floor: said of the feet (floor.ts)
  const risersOf = (levels: Level[]) =>
    levels.slice(1).flatMap((l, i): Riser[] => {
      const dy = l.y! - levels[i].y!;
      return Math.abs(dy) > LEVEL_EPS ? [{ from: levels[i].s1, to: l.s0, dy, before: levels[i], after: l }] : [];
    });
  const risers = lines.map((l) => risersOf(l.levels));
  // steps that only some of these lines cross are passed at their side: the feet clear them or not (floor.ts)
  if (risers.some((r) => !r.length)) return { flights: [] };
  const middle = risers[1];
  /** refused for `why`, or for the cause of it where the path leaves the steps at their side */
  const refuseSteps = (why: string, value = 0) => {
    const width = leftWidth(floor, a, h, lines.map((l, i) => ({ off: l.off, risers: risers[i] }))); // prettier-ignore
    if (width === null) return refuse(why, value);
    return refuse(`leaves the width of the steps it goes over: they are ${width.toFixed(2)} m wide, and both feet have to stay on them (${(2 * edge).toFixed(2)} m)`, width);
  };
  if (risers.some((r) => r.length !== middle.length || r.some((x, i) => Math.abs(x.dy - middle[i].dy) > LEVEL_EPS))) return refuseSteps('walks along the steps, not up or down over them');
  const [outerL, outerR] = [risers[lines.findIndex((l) => l.off === edge)], risers[lines.findIndex((l) => l.off === -edge)]];
  const skew = Math.max(...middle.map((_r, i) => Math.atan2(Math.abs(outerL[i].from - outerR[i].from), 2 * edge))) / DEG;
  if (skew > PLAN_STEPS.maxSkew) return refuseSteps(`crosses the steps at ${skew.toFixed(0)}° from straight up or down (at most ${PLAN_STEPS.maxSkew}°)`, skew);
  const highest = Math.max(...middle.map((r) => Math.abs(r.dy)));
  if (highest > PLAN_STEPS.maxRiser + LEVEL_EPS) return refuse(`has a riser of ${(highest * 1000).toFixed(0)} mm in its way (a step is at most ${PLAN_STEPS.maxRiser * 1000} mm)`, highest);

  /** the riser i as a side's foot meets it: the first and the last of its three lines */
  const bySide = (side: Side) => middle.map((_r, i) => ({ from: Math.min(...riserLines(side).map((r) => r[i].from)), to: Math.max(...riserLines(side).map((r) => r[i].to)) }));
  const riserLines = (side: Side) => risers.filter((_r, i) => (side === 'L' ? lines[i].off > 0 : lines[i].off < 0));
  const met = { L: bySide('L'), R: bySide('R') };
  const { tip, heel, ball, soles } = foot;
  const stride = PLAN_WALK.firstStepMin * L;
  const { tipGap, heelGap } = PLAN_STEPS;
  const flights: Flight[] = [];
  for (let first = 0; first < middle.length;) {
    // the steps that follow without room for two whole prints between them
    let last = first;
    const depth = (i: number) => Math.min(met.L[i + 1].from - met.L[i].to, met.R[i + 1].from - met.R[i].to);
    while (last + 1 < middle.length && depth(last) < tip + heel + tipGap + heelGap + stride) last++;
    const up = middle[first].dy > 0;
    if (middle.slice(first, last + 1).some((r) => r.dy > 0 !== up)) return refuse('goes up and down again over steps that leave no room to stand between them');
    const at = { L: [] as number[], R: [] as number[] };
    for (const side of ['L', 'R'] as const) {
      const e = met[side];
      at[side].push(e[first].from - (up ? tipGap : heelGap) - tip);
      for (let i = first; i <= last; i++) {
        const x = up && i < last ? e[i + 1].from - tipGap - tip : e[i].to + heelGap + heel;
        at[side].push(x);
        if (i === last) continue;
        // on a tread: how much of each sole, and the ball
        const share = Math.min(...soles.map((f) => (Math.min(x + f.tip, e[i + 1].from) - Math.max(x - f.heel, e[i].to)) / (f.tip + f.heel)));
        const held = x + ball[0] >= e[i].to + NOSING && x + ball[1] <= e[i + 1].from - NOSING;
        if (share < PLAN_STEPS.minShare || !held)
          return refuseSteps(
            `has a tread of ${((e[i + 1].from - e[i].to) * 1000).toFixed(0)} mm in its way: it holds ${(Math.max(0, share) * 100).toFixed(0)} % of the sole (at least ${PLAN_STEPS.minShare * 100} %, and its ball)`,
            share,
          );
      }
    }
    const root = at.L.map((x, i) => (x + at.R[i]) / 2);
    const gaps = root.slice(1).map((x, i) => x - root[i]);
    const most = Math.max(PLAN_STEPS.reach * Math.max(...gaps), 0.45 * L);
    if (root[0] < -1e-6) return refuse('starts on the steps, or too close to them for a whole foot');
    if (root[root.length - 1] > len + 1e-6) return refuse('ends or turns on the steps, or too close to them for a whole foot');
    const places = [middle[first].before, ...middle.slice(first, last + 1).map((r) => r.after)];
    flights.push({
      y: places.map((p) => p.y!),
      level: places.map((p) => p.level),
      at,
      root,
      slack: [Math.min(most - gaps[0], root[0]), Math.min(most - gaps[gaps.length - 1], len - root[root.length - 1])],
    });
    first = last + 1;
  }
  // two flights with a landing share it: neither may reach into the other's prints
  for (let i = 1; i < flights.length; i++) {
    const room = Math.max(0, flights[i].root[0] - flights[i - 1].root[flights[i - 1].root.length - 1] - stride) / 2;
    flights[i].slack[0] = Math.min(flights[i].slack[0], room);
    flights[i - 1].slack[1] = Math.min(flights[i - 1].slack[1], room);
  }
  return { flights };
}

/** Walking speed over a flight (m/s): the shortest of its steps takes the time of a tread. */
const flightSpeed = (f: Flight): number => Math.min(...f.root.slice(1).map((x, i) => x - f.root[i])) / PLAN_STEPS.treadTime;

/** A flight on a walk's path: `at` is the point its straight stretch starts from (`a`), `heading` that stretch's. */
export interface StepsAhead {
  at: number;
  flight: Flight;
  a: V3;
  heading: number;
}

/** A flight on the path of a leg: `offset` is the path length at the start of its segment, `a` and `heading` that segment. */
export interface PlacedFlight {
  flight: Flight;
  offset: number;
  a: V3;
  heading: number;
}

/** The speed zones of the flights on a path, at `pace` times the usual speed over them. */
export const flightZones = (placed: readonly PlacedFlight[], pace: number): SpeedZone[] =>
  placed.map(({ flight: f, offset }) => ({ s0: offset + f.root[0], s1: offset + f.root[f.root.length - 1], v: pace * flightSpeed(f) }));

/** Paces over the steps that the repair of a walk tries, the mildest first (a tread takes 0.48 to 0.68 s). */
export const FLIGHT_PACES = [1.06, 0.94, 1.12, 0.88, 1.2, 0.85];

/** The print of a flight that footprint `k` of the walk takes: level `j` of it, `shift` m along the way from its nearest place. */
export interface Lock {
  placed: PlacedFlight;
  j: number;
  shift: number;
}

/** A number of steps for a leg with flights: the phase (as a step fit), the locked prints, and the largest cadence scale it needs. */
export interface FlightFit {
  fit: StepFit;
  steps: number;
  kappa: number;
  locks: Map<number, Lock>;
}

/** One way to walk a stretch between flights: its steps (footprints it adds), the shift of the print at its start and at its end, its cadence scale. */
interface Stretch {
  steps: number;
  before: number;
  after: number;
  kappa: number;
  /** the flight's own end print is not used: the standing feet (start) or the closing pair (end) take its place */
  open?: true;
}

/** The shortest first step in front of a flight (share of the leg length): a shuffle that brings the foot to the step. */
const FIRST_STEP = 0.15;
/** Shares of the slack that are tried. */
const SHARES = [0, 0.25, 0.5, 0.75, 1];
/** What the whole slack costs, as a cadence scale (log): a little slack is better than a cadence that is off. */
const SLACK_COST = 0.06;

/** The fits of a leg with flights, the best first: the free stretches with whole numbers of steps, joined by the flights. */
export function flightFits(p: SpeedProfile, base: StepFit, ds: number, L: number, pieces: readonly PlannedPathPiece[], placed: readonly PlacedFlight[]): FlightFit[] {
  const { dt, phi1, tLift } = base;
  const natural = (t: number): number => {
    const x = clamp((t - tLift) / dt, 0, phi1.length - 1);
    const i = Math.min(Math.floor(x), phi1.length - 2);
    return phi1[i] + (phi1[i + 1] - phi1[i]) * (x - i);
  };
  /** the natural phase at which the root passes the path length s */
  const passing = (s: number): number => {
    let [lo, hi] = [p.tGo, p.tRest];
    for (let k = 0; k < 40; k++) {
      const m = (lo + hi) / 2;
      if (sAt(p, m) < s) lo = m;
      else hi = m;
    }
    return natural((lo + hi) / 2);
  };
  // the root passes print k at the phase k + under
  const under = PLAN_WALK.footUnderHip * (1 + ds) - ds;
  const end = natural(p.tRest);
  const n = placed.length;
  const rootAt = (i: number, j: number, shift = 0) => placed[i].offset + placed[i].flight.root.at(j)! + shift;
  // the prints before and after a flight stay on the straight piece of the path
  const slack = placed.map(({ flight: f }, i) => {
    const line = pieces.find((x) => x.kind === 'line' && rootAt(i, 0) >= x.s0 - 1e-6 && rootAt(i, 0) <= x.s0 + x.length + 1e-6);
    if (!line) return [0, 0];
    return [Math.max(0, Math.min(f.slack[0], rootAt(i, 0) - line.s0)), Math.max(0, Math.min(f.slack[1], line.s0 + line.length - rootAt(i, -1)))];
  });
  const cost = (x: Stretch) => Math.abs(Math.log(x.kappa)) + SLACK_COST * Math.max(...SHARES.filter((s) => s * slackOf(x) <= Math.max(Math.abs(x.before), Math.abs(x.after)) + 1e-9), 0);
  const slackOf = (x: Stretch) => Math.max(Math.abs(x.before), Math.abs(x.after), 1e-9);
  const best = (list: Stretch[]) => list.filter((x) => Number.isFinite(x.kappa) && x.kappa > 0).sort((x, y) => cost(x) - cost(y) || x.steps - y.steps);
  const counts = (x: number, least: number) => [...new Set([Math.floor(x), Math.ceil(x), Math.round(x) + 1].map((c) => Math.max(least, c)))];

  const stretches: Stretch[][] = [];
  for (let i = 0; i <= n; i++) {
    const list: Stretch[] = [];
    for (const share of SHARES) {
      const after = i > 0 ? share * slack[i - 1][1] : 0; // the print after the flight before this stretch
      const before = i < n ? -share * slack[i][0] : 0; // the print before the flight at its end
      if (i === 0) {
        const x = passing(rootAt(0, 0, before));
        if (rootAt(0, 0, before) >= FIRST_STEP * L - 1e-9) for (const c of counts(x - under, 1)) list.push({ steps: c, before, after, kappa: (c + under) / x });
      } else if (i === n) {
        const x = end - passing(rootAt(n - 1, -1, after));
        for (const c of counts(x + ds + under, 2)) list.push({ steps: c, before, after, kappa: (c - ds - under) / x });
      } else {
        const x = passing(rootAt(i, 0, before)) - passing(rootAt(i - 1, -1, after));
        for (const c of counts(x, 1)) list.push({ steps: c, before, after, kappa: c / x });
      }
    }
    // near enough, the standing feet are the last ones before the steps, and the closing pair the first after them
    if (i === 0 && rootAt(0, 0) <= Math.max(slack[0][0], FIRST_STEP * L)) list.push({ steps: 0, before: 0, after: 0, kappa: (1 + under) / passing(rootAt(0, 1)), open: true });
    if (i === n && p.D - rootAt(n - 1, -1) <= Math.max(slack[n - 1][1], FIRST_STEP * L))
      list.push({ steps: 1, before: 0, after: 0, kappa: (2 - ds - under) / (end - passing(rootAt(n - 1, -2))), open: true });
    stretches.push(best(list));
  }
  if (stretches.some((s) => !s.length)) return [];

  const build = (pick: Stretch[]): FlightFit => {
    const locks = new Map<number, Lock>();
    const knots: Array<[x: number, phase: number]> = [[0, 0]];
    let k = 0;
    placed.forEach((pl, i) => {
      const [into, out] = [pick[i], pick[i + 1]];
      k += into.steps;
      const last = pl.flight.root.length - 1;
      pl.flight.root.forEach((_r, j) => {
        if ((j === 0 && into.open) || (j === last && out.open)) return;
        const shift = j === 0 ? into.before : j === last ? out.after : 0;
        locks.set(k + j, { placed: pl, j, shift });
        knots.push([passing(rootAt(i, j, shift)), k + j + under]);
      });
      k += last;
    });
    const steps = k + pick[n].steps;
    knots.push([end, steps - ds]);
    const warp = monotone(knots);
    // (a single riser between the standing feet and the closing pair: two steps, and no print of its own to pass over)
    const kappas = locks.size ? pick.map((x) => x.kappa) : [(steps - ds) / end];
    return {
      fit: { tLift, dt, phi1: phi1.map(warp), natural: steps, kappa: () => 1 },
      steps,
      kappa: kappas.reduce((w, k) => (Math.abs(Math.log(k)) > Math.abs(Math.log(w)) ? k : w), 1),
      locks,
    };
  };
  const picks = [stretches.map((s) => s[0])];
  // then with one more or one fewer step in one of the stretches
  stretches.forEach((s, i) => {
    const other = s.find((x) => x.steps !== s[0].steps || x.open !== s[0].open);
    if (other) picks.push(picks[0].map((x, j) => (j === i ? other : x)));
  });
  return picks.map(build);
}

/** A rising C1 curve through points that rise (monotone cubic, Fritsch and Butland 1984: harmonic mean of the slopes beside a point); straight on beyond the last. */
function monotone(points: ReadonlyArray<[number, number]>): (x: number) => number {
  const n = points.length;
  const slope = points.slice(1).map(([x, y], i) => (y - points[i][1]) / Math.max(x - points[i][0], 1e-9));
  const m = points.map((_p, i) => (i === 0 ? slope[0] : i === n - 1 ? slope[n - 2] : (2 * slope[i - 1] * slope[i]) / (slope[i - 1] + slope[i])));
  return (x) => {
    const [xe, ye] = points[n - 1];
    if (x >= xe) return ye + (x - xe) * m[n - 1];
    let i = 0;
    while (i < n - 2 && x >= points[i + 1][0]) i++;
    const [x0, y0] = points[i];
    const w = Math.max(points[i + 1][0] - x0, 1e-9);
    const u = clamp((x - x0) / w, 0, 1);
    return y0 + w * (m[i] * u * (1 - u) ** 2 - m[i + 1] * u * u * (1 - u)) + slope[i] * w * u * u * (3 - 2 * u);
  };
}

/** The place `p` of the root on its path, at the height it has climbed to at t. */
export function climbAt(p: V3, climb: readonly Climb[] | undefined, t: number): V3 {
  if (!climb) return p;
  return [p[0], climb.reduce((y, c) => y + c.dy * smoother((t - c.t0) / (c.t1 - c.t0)), p[1]), p[2]];
}

/** The climbs of a leg: one per riser, in the steps around the landing of the first foot on the level it leads to. */
export function climbsOf(locks: ReadonlyMap<number, Lock>, steps: number, placed: readonly PlacedFlight[], ds: number, tOf: (phase: number) => number, tRest: number): Climb[] {
  const out: Climb[] = [];
  for (const pl of placed) {
    // the footprint that is its level 0, whether or not that one is locked
    const [k, lock] = [...locks].find(([, l]) => l.placed === pl) ?? [steps - 1 - (pl.flight.root.length - 1), { j: 0 }];
    for (let j = 1; j < pl.flight.y.length; j++) {
      const dy = pl.flight.y[j] - pl.flight.y[j - 1];
      const strike = k - lock.j + j - ds;
      const [from, to] = dy > 0 ? PLAN_STEPS.rise : PLAN_STEPS.fall;
      out.push({ t0: tOf(Math.max(0, strike + from)), t1: Math.min(tRest, tOf(strike + to)), dy });
    }
  }
  return out;
}

/** How far the hips are ahead over the steps down of a walk at t (0 to 1, PLAN_STEPS.lead): they go there as the body falls to the first of them, and back in the time of one more step, or by the end of the walk. */
export function leadAt(climb: readonly Climb[], t: number, tRest: number): number {
  const falls = climb.filter((c) => c.dy < 0);
  let lead = 0;
  for (let i = 0; i < falls.length;) {
    // the steps that follow before the hips would be back
    let last = i;
    while (last + 1 < falls.length && falls[last + 1].t0 < 2 * falls[last].t1 - falls[last].t0) last++;
    const [a, z] = [falls[i], falls[last]];
    const T = z.t1 - z.t0;
    lead += smoother((t - a.t0) / (a.t1 - a.t0)) * (1 - smoother((t - Math.min(z.t1, tRest - T)) / T));
    i = last + 1;
  }
  return lead;
}
