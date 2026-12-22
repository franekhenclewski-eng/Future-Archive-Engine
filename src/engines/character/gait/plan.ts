/**
 * The contact-space locomotion plan (locomotion 2.0.0): one pure plan per character and shot, the single source of
 * truth for root motion, footprints, contact windows, foot poses and the pelvis. `planCharacter` is a function of its
 * `PlanInput` only (no fps, no clock, no caches); `sampleAt` is stateless and reads only the plan.
 */
import { DEG, GRID_DT, gridAt, gridCount, r6, unwrapNear } from './frame.js';
import { placeFeet } from './floor.js';
import { footPoseAt, isStandKind, type FootContext } from './foot.js';
import { cadence, froudeSpeedLimit, PLAN_WALK } from './params.js';
import { pathAt } from './path.js';
import { buildPelvis, raisePushOff } from './pelvis.js';
import { sAt, vAt, type SpeedProfile } from './profile.js';
import { facing, issueMovingTargets, turningActions } from './standing.js';
import { addStance, footprintAt, issue, never, type Builder } from './steps.js';
import { cycleOf, headingOf, pelvisInputs, planWalks, rootOf, type Draft, type WalkState } from './walks.js';
import {
  LOCOMOTION_VERSION,
  pointKey,
  type CharacterPlan,
  type ContactSchedule,
  type ContactWindow,
  type Drawer,
  type FootstepEvent,
  type PlanInput,
  type PlannedWalk,
  type PlanSample,
  type ReachReport,
  type RootState,
  type RootTrack,
  type Side,
  type V3,
} from './types.js';

export const DRAWERS: readonly Drawer[] = ['procedural', 'identity'];

/** Twist (rad) beyond which a standing turn is reported as slow: the turn steps lag the legacy turn time. */
const SLOW_TURN_TWIST = (PLAN_WALK.standTwistMax + 15) * DEG;

/** 'turn-slow' warning: while standing, the root heading runs ahead of the planted feet by more than SLOW_TURN_TWIST. */
function slowTurns(b: Builder, walks: readonly WalkState[], headingAt: (t: number) => number): void {
  const walking = (t: number) => walks.some((w) => t >= w.start && t <= Math.max(w.profile.tRest, w.settle));
  let worst = 0;
  let at = 0;
  for (let k = 0; k * GRID_DT <= b.horizon; k += 4) {
    const t = k * GRID_DT;
    if (walking(t)) continue;
    const planted = (side: Side) => {
      let yaw: number | null = null;
      for (const s of b.stances) if (s.side === side && s.hs <= t && t <= s.to) yaw = s.footprint.yaw;
      return yaw;
    };
    const l = planted('L');
    const r = planted('R');
    if (l === null || r === null) continue;
    const h = headingAt(t);
    const mean = (unwrapNear(l, h) + unwrapNear(r, h)) / 2;
    const twist = Math.abs(h - mean);
    if (twist > worst) {
      worst = twist;
      at = t;
    }
  }
  if (worst > SLOW_TURN_TWIST)
    issue(b, { code: 'turn-slow', t: at, detail: `at ${at.toFixed(2)}s the root heading runs ${(worst / DEG).toFixed(0)}° ahead of the planted feet (turn steps lag the turn)`, value: worst / DEG });
}

/** The locomotion plan of one character. */
export function planCharacter(input: PlanInput): CharacterPlan {
  return planWith(input, true);
}

/** `repair` false: walks keep their first solution even when it breaks the reach or cadence rules (speedBand measures it). */
function planWith(input: PlanInput, repair: boolean): CharacterPlan {
  const { placement, body } = input;
  const b: Builder = {
    horizon: input.horizon,
    L: body.legLength,
    hw: body.stanceHalfWidth,
    floor: input.floor,
    stances: [],
    toeOff: [],
    heelStrike: [],
    last: { L: -1, R: -1 },
    issues: [],
    windows: [],
  };
  const at = input.points[pointKey(placement.at)];
  const f0 = input.floor(at[0], at[2]);
  if (f0.y === null) issue(b, { code: 'off-floor', t: 0, detail: `the placement (${at[0].toFixed(2)}, ${at[2].toFixed(2)}) is outside the set's floor`, value: 0 });
  const origin: V3 = [at[0], f0.y ?? at[1], at[2]];
  const h0 = input.initialHeading;
  for (const side of ['L', 'R'] as const) addStance(b, { side, footprint: footprintAt(b, side, origin, h0), hs: -1, ff: -1, ho: never(b), to: never(b), kind: 'stand', contact: 'sole' }, 0);

  const turning = turningActions(input);
  issueMovingTargets(b, input, turning);
  const d: Draft = { input, b, turning, origin, walks: [], heading: [], planned: [] };
  d.heading.push({ t0: -Infinity, fn: (t) => facing(input, turning, h0, t, 0, rootOf(d, t)) });
  planWalks(d, repair);
  const headingAt = (t: number) => headingOf(d, t);
  const rootAtT = (t: number) => rootOf(d, t);
  slowTurns(b, d.walks, headingAt);
  for (const a of placement.actions)
    if (a.clip !== 'walk') {
      const kind = a.clip === 'kneel' ? 'kneel' : a.clip === 'crouch-inspect' ? 'crouch' : a.clip === 'sit' ? 'seated' : 'acting';
      b.windows.push({ t0: a.start, t1: a.end ?? input.horizon, kind });
    }
  b.windows.sort((x, y) => x.t0 - y.t0 || x.t1 - y.t1);

  // grids: heading (unwrapped), upper-body cycle phase, pelvis per drawer
  const n = gridCount(input.horizon);
  const heading: number[] = [];
  const cycle: number[] = [];
  let prevH = h0;
  let lastCycle = 0;
  for (let i = 0; i < n; i++) {
    const t = i * GRID_DT;
    const h = unwrapNear(headingAt(t), prevH);
    heading.push(r6(h));
    prevH = h;
    const cs = cycleOf(d, t);
    if (cs) {
      const lhs = cs.phiLeftMid - (1 + cs.ds) / 2;
      lastCycle = (cs.phi - lhs) / 2;
    }
    cycle.push(r6(lastCycle));
  }
  const pelvis = {} as CharacterPlan['pelvis'];
  const reach = {} as Record<Drawer, ReachReport>;
  const pushOff = {} as CharacterPlan['pushOff'];
  for (const w of DRAWERS) pushOff[w] = { toeOff: raisePushOff(b, input.drawers[w], headingAt, rootAtT).map(r6), heelStrike: b.heelStrike.map(r6) };
  placeFeet(b, input.drawers, pushOff);
  const pelvisIn = { ...pelvisInputs(d), heading: (t: number) => heading[Math.round(t / GRID_DT)] };
  for (const w of DRAWERS) {
    const ctx: FootContext = { stances: b.stances, foot: input.drawers[w].foot, pitch: pushOff[w] };
    const res = buildPelvis(pelvisIn, input.drawers[w], ctx);
    pelvis[w] = res.curve;
    reach[w] = { maxDropFrac: res.maxDrop / body.height, maxPushOff: Math.max(0, ...pushOff[w].toeOff), minMargin: res.minMargin };
    if (res.unreachable.length)
      issue(b, { code: 'reach', t: res.unreachable[0], detail: `${w} drawer: a foot is beyond leg reach at ${res.unreachable[0].toFixed(3)}s`, value: res.unreachable.length });
  }
  const round3 = (v: V3): V3 => [r6(v[0]), r6(v[1]), r6(v[2])];
  for (const s of b.stances) s.footprint.origin = round3(s.footprint.origin);
  return {
    version: LOCOMOTION_VERSION,
    cast: placement.cast,
    envId: input.envId,
    horizon: input.horizon,
    body,
    drawers: input.drawers,
    origin: round3(origin),
    walks: d.planned,
    stances: b.stances,
    heading: { t0: 0, dt: GRID_DT, v: heading },
    cycle: { t0: 0, dt: GRID_DT, v: cycle },
    pelvis,
    pushOff,
    reach,
    windows: b.windows,
    issues: b.issues,
  };
}

/** Pass 1 roots of every cast member, then pass 2 with the others' tracks (cast targets). */
export function planShotCharacters(inputs: ReadonlyArray<Omit<PlanInput, 'others'>>): Record<string, CharacterPlan> {
  const pass1: Record<string, CharacterPlan> = {};
  for (const i of inputs) pass1[i.placement.cast] = planCharacter({ ...i, others: {} });
  const tracks: Record<string, RootTrack> = {};
  for (const [cast, p] of Object.entries(pass1)) {
    const xz: Array<[number, number]> = [];
    for (let k = 0; k < gridCount(p.horizon); k++) {
      const r = rootAt(p, k * GRID_DT).position;
      xz.push([r6(r[0]), r6(r[2])]);
    }
    tracks[cast] = { cast, t0: 0, dt: GRID_DT, xz };
  }
  const out: Record<string, CharacterPlan> = {};
  for (const i of inputs) {
    const others = Object.fromEntries(Object.entries(tracks).filter(([c]) => c !== i.placement.cast));
    out[i.placement.cast] = planCharacter({ ...i, others });
  }
  return out;
}

function profileOf(w: PlannedWalk): SpeedProfile {
  return { tGo: w.tGo, Ta: w.accel, Td: w.decel, vp: w.peak, D: w.length, tRest: w.tArrive };
}

/** Root state at t (closed form for position and speed; heading and cycle from their grids). */
export function rootAt(plan: CharacterPlan, t: number): RootState {
  let position: V3 = plan.origin;
  let walking = false;
  let speed = 0;
  for (const w of plan.walks) {
    if (t < w.start) break;
    const pr = profileOf(w);
    if (t <= w.tGo) {
      position = pathAt(w.path, 0).p;
      break;
    }
    if (t < w.tArrive) {
      position = pathAt(w.path, sAt(pr, t)).p;
      speed = vAt(pr, t);
      walking = true;
      break;
    }
    position = pathAt(w.path, w.length).p;
  }
  return { position, heading: gridAt(plan.heading.t0, plan.heading.dt, plan.heading.v, t), walking, speed, cyclePhase: gridAt(plan.cycle.t0, plan.cycle.dt, plan.cycle.v, t) };
}

/** Everything a renderer needs at time t for one drawer. Stateless: reads only the plan. */
export function sampleAt(plan: CharacterPlan, t: number, drawer: Drawer): PlanSample {
  const r = rootAt(plan, t);
  const pc = plan.pelvis[drawer];
  const g = (v: number[]) => gridAt(pc.t0, pc.dt, v, t);
  const ctx: FootContext = { stances: plan.stances, foot: plan.drawers[drawer].foot, pitch: plan.pushOff[drawer] };
  return {
    t,
    root: r.position,
    heading: r.heading,
    walking: r.walking,
    speed: r.speed,
    cyclePhase: r.cyclePhase,
    pelvis: { offset: [g(pc.x), g(pc.y), g(pc.z)], yaw: g(pc.yaw), list: g(pc.list) },
    feet: { L: footPoseAt(ctx, 'L', t), R: footPoseAt(ctx, 'R', t) },
  };
}

/** Heel strikes of every step (walking, turn, balance, kneel), with scuffs for short turn steps. Audio uses these. */
export function footstepEvents(plan: CharacterPlan): FootstepEvent[] {
  const out: FootstepEvent[] = [];
  const prevOf = new Map<number, number>();
  plan.stances.forEach((s, i) => {
    if (s.next !== null) prevOf.set(s.next, i);
  });
  plan.stances.forEach((s, i) => {
    if (s.hs < 0 || s.hs > plan.horizon) return;
    const prev = prevOf.get(i);
    const moved = prev === undefined ? Infinity : Math.hypot(s.footprint.origin[0] - plan.stances[prev].footprint.origin[0], s.footprint.origin[2] - plan.stances[prev].footprint.origin[2]);
    const scuff = s.kind === 'turn' && moved < PLAN_WALK.scuffBelow;
    out.push({ t: s.hs, side: s.side, kind: scuff ? 'scuff' : 'heel-strike', stance: i, ...(s.reason ? { reason: s.reason } : {}) });
  });
  return out.sort((a, b) => a.t - b.t || (a.side < b.side ? -1 : 1));
}

/** The contact windows of the plan (the metrics read these, never the model being measured). */
export function contactSchedule(plan: CharacterPlan): ContactSchedule {
  const windows: ContactWindow[] = [];
  const H = plan.horizon;
  const push = (w: ContactWindow) => {
    const t0 = Math.max(0, w.t0);
    const t1 = Math.min(H, w.t1);
    if (t1 > t0) windows.push({ ...w, t0, t1 });
  };
  plan.stances.forEach((s, i) => {
    if (s.ff > s.hs) push({ side: s.side, t0: s.hs, t1: s.ff, stance: i, kind: 'HS-FF', active: ['heel'], footprint: s.footprint, ...(s.reason ? { reason: s.reason } : {}) });
    const stand = isStandKind(s.kind);
    push({ side: s.side, t0: s.ff, t1: s.ho, stance: i, kind: stand ? 'stand' : 'FF-HO', active: stand ? ['heel', 'ball', 'tip'] : ['heel', 'ball'], footprint: s.footprint });
    if (s.to > s.ho) push({ side: s.side, t0: s.ho, t1: s.to, stance: i, kind: 'HO-TO', active: ['ball', 'tip'], footprint: s.footprint });
    if (s.next !== null) {
      const nx = plan.stances[s.next];
      push({ side: s.side, t0: s.to, t1: nx.hs, stance: null, kind: 'swing', active: [], footprint: null, ...(nx.reason ? { reason: nx.reason } : {}) });
    }
  });
  windows.sort((a, b) => a.t0 - b.t0 || (a.side < b.side ? -1 : 1));
  return { cast: plan.cast, version: plan.version, windows };
}

/** Per drawer: the largest pelvis drop for reach (share of H), the largest push-off pitch (rad), the smallest reach margin (m). */
export function reachReport(plan: CharacterPlan): Record<Drawer, ReachReport> {
  return plan.reach;
}

/** Steady straight-walk speed limit of a body: the fastest walk whose reach drop stays ≤ maxDropFrac·H for both drawers. */
export function speedBand(input: Pick<PlanInput, 'body' | 'drawers' | 'castDef'>): { min: number; max: number } {
  const L = input.body.legLength;
  const top = froudeSpeedLimit(L);
  const flat = () => ({ y: 0, level: 'floor', single: true });
  const ok = (v: number) => {
    // the plain walk: a repaired one would hide the drop the band is defined by
    const plan = planWith(
      {
        envId: 'band',
        placement: {
          cast: 'band',
          at: [0, 0, 0],
          rotationY: 0,
          holding: 'none',
          expression: 'neutral',
          actions: [{ clip: 'walk', start: 0, speed: v / input.castDef.gait, path: [[0, 0, 7]] }],
        } as never,
        castDef: input.castDef,
        body: input.body,
        drawers: input.drawers,
        floor: flat,
        points: { [pointKey([0, 0, 0])]: [0, 0, 0], [pointKey([0, 0, 7])]: [0, 0, 7] },
        targets: {},
        others: {},
        acting: { t0: 0, dt: GRID_DT, drop: [], back: [], side: [], bob: [] },
        initialHeading: 0,
        horizon: 9,
      },
      false,
    );
    return DRAWERS.every((d) => plan.reach[d].maxDropFrac <= PLAN_WALK.maxDropFrac);
  };
  if (ok(top)) return { min: PLAN_WALK.minSpeed, max: top };
  let lo = PLAN_WALK.minSpeed;
  let hi = top;
  for (let i = 0; i < 14; i++) {
    const m = (lo + hi) / 2;
    if (ok(m)) lo = m;
    else hi = m;
  }
  return { min: PLAN_WALK.minSpeed, max: lo };
}

/** The walk cadence model, for reports: steps per minute at v for leg length L. */
export const stepsPerMinute = (v: number, L: number): number => cadence(v, L) * 60;
