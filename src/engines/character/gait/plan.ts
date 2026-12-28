/**
 * The contact-space locomotion plan (locomotion 2.0.0): one pure plan per character and shot, the single source of
 * truth for root motion, footprints, contact windows, foot poses and the pelvis. `planCharacter` is a function of its
 * `PlanInput` only (no fps, no clock, no caches); `sampleAt` is stateless and reads only the plan.
 */
import { DEG, GRID_DT, gridAt, gridCount, r6, unwrapNear } from './frame.js';
import { placeFeet } from './floor.js';
import { climbAt } from './flight.js';
import { soleExtent } from './ground.js';
import { footPoseAt, heldBy, isStandKind, type FootContext } from './foot.js';
import { HIP_TWIST_MAX, hipTwist } from './heading.js';
import { froudeSpeedLimit, PLAN_WALK, SIT_LEAN } from './params.js';
import { rootOn } from './path.js';
import { buildPelvis, pushOffOf, seatAt, type PelvisInputs } from './pelvis.js';
import { sAt, vAt, type SpeedProfile } from './profile.js';
import { paceAt } from './run.js';
import { sitsOf, startText } from './sitting.js';
import { facing, issueMovingTargets, leadHeels, sitLater, turningActions } from './standing.js';
import { addStance, footprintAt, issue, never, type Builder } from './steps.js';
import { cycleOf, headingOf, layWalks, pelvisInputs, rootOf, type Draft } from './walks.js';
import {
  DRAWERS,
  LOCOMOTION_VERSION,
  pointKey,
  type Action,
  type CharacterPlan,
  type ContactSchedule,
  type ContactWindow,
  type Drawer,
  type FootstepEvent,
  type PlanInput,
  type PlanSample,
  type PlannedWalk,
  type ReachReport,
  type RootState,
  type RootTrack,
  type SitStart,
  type V3,
} from './types.js';

/** The locomotion plan of one character. */
export function planCharacter(input: PlanInput): CharacterPlan {
  return planWith(input, true);
}

/** The draft of a character before its first walk: it stands on its place, and turns to what it does there. */
function begin(input: PlanInput): Draft {
  const { placement, body } = input;
  const b: Builder = {
    horizon: input.horizon,
    L: body.legLength,
    hw: body.stanceHalfWidth,
    floor: input.floor,
    sole: soleExtent(DRAWERS.map((w) => input.drawers[w].foot)),
    stances: [],
    toeOff: [],
    heelStrike: [],
    heel: [],
    last: { L: -1, R: -1 },
    issues: [],
    windows: [],
    behind: [],
    kneels: [],
    sits: [],
  };
  const at = input.points[pointKey(placement.at)];
  const f0 = input.floor(at[0], at[2]);
  if (f0.y === null) issue(b, { code: 'off-floor', t: 0, detail: `the placement (${at[0].toFixed(2)}, ${at[2].toFixed(2)}) is outside the set's floor`, value: 0 });
  const origin: V3 = [at[0], f0.y ?? at[1], at[2]];
  const h0 = input.initialHeading;
  for (const side of ['L', 'R'] as const) addStance(b, { side, footprint: footprintAt(b, side, origin, h0), hs: -1, ff: -1, ho: never(b), to: never(b), kind: 'stand', contact: 'sole' }, 0);

  const turning = turningActions(input);
  issueMovingTargets(b, input, turning);
  const d: Draft = { input, b, turning, sits: sitsOf(b, input), origin, walks: [], heading: [], planned: [] };
  // (the turns before the first walk; each walk plans those that follow it)
  const walking = placement.actions.filter((a) => a.clip === 'walk' && a.path?.length).map((a) => a.start);
  d.heading.push({
    t0: -Infinity,
    fn: facing(
      input,
      turning.filter((a) => a.start < Math.min(input.horizon, ...walking)),
      () => h0,
      0,
      0,
      (t) => rootOf(d, t),
    ),
  });
  return d;
}

/** Starts of a refused sit that are tried with the whole plan, each named by the one before. */
const START_TRIES = 8;

/**
 * The start that a refused sit names, tried with everything before it. sitting.ts looks for it from where the character stands before the sit as it is
 * written, and that can depend on the sit: a walk turns with its last steps to what counts then, and what begins shortly before a sit does not. A start that
 * the whole plan refuses gives way to the one that it names instead; null when that is none. After a walk the later ones that are named with it are tried so
 * too, and it goes on only as far as they work.
 */
function tryStart(input: PlanInput, first: SitStart, repair: boolean): SitStart | null {
  const { actions } = input.placement;
  const refusedAt = ({ sit, along, lasts }: SitStart, to: number) => {
    const scene = sitLater(sit, to, along, lasts)(actions);
    return layWalks(() => begin({ ...input, placement: { ...input.placement, actions: scene } }), repair).b.issues.find((i) => i.code === 'sit-room' && i.t === to);
  };
  let start = first;
  for (let k = 0; k < START_TRIES; k++) {
    const { sit, to, along, lasts } = start;
    const refused = refusedAt(start, to);
    if (!refused) {
      let more = actions.some((a) => a.clip === 'walk' && a.start < sit) ? 0 : start.more;
      while (more < start.more && !refusedAt(start, r6(to + (more + 1) / 10))) more++;
      return { ...start, more };
    }
    if (!refused.start) return null;
    const next = refused.start;
    const names = (a: Action) => next.along.some((x) => x.clip === a.clip && Math.abs(x.start - a.start) < 1e-9);
    const longest = Math.max(lasts ?? 0, next.lasts ?? 0);
    start = { ...next, sit, along: actions.filter((a) => along.includes(a) || names(a)), ...(longest ? { lasts: longest } : {}), none: first.none };
  }
  return null;
}

/** `repair` false: walks keep their first solution even when it breaks the reach or cadence rules (speedBand measures it). */
function planWith(input: PlanInput, repair: boolean): CharacterPlan {
  const { placement, body } = input;
  const h0 = input.initialHeading;
  const d = layWalks(() => begin(input), repair);
  const { b, origin } = d;
  b.issues = b.issues.map(({ start, ...i }) => {
    if (!start) return i;
    const named = tryStart(input, start, repair);
    return { ...i, detail: `${i.detail}; ${named ? startText(named) : start.none}` };
  });
  const headingAt = (t: number) => headingOf(d, t);
  const twist = hipTwist(b.stances, headingAt, 0, input.horizon);
  if (twist.angle > HIP_TWIST_MAX + 1e-6)
    issue(b, {
      code: 'hip-twist',
      t: twist.t,
      detail: `at ${twist.t.toFixed(2)}s the root heading is ${(twist.angle / DEG).toFixed(0)}° from a planted foot (a hip turns at most ${PLAN_WALK.hipTwistMax}°)`,
      value: twist.angle / DEG,
    });
  for (const a of placement.actions)
    if (a.clip !== 'walk' && a.clip !== 'sit') {
      const kind = a.clip === 'kneel' ? 'kneel' : a.clip === 'crouch-inspect' ? 'crouch' : 'acting';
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
  const pitchesNow = () => DRAWERS.map((w) => pushOffOf(b, input.drawers[w], pelvisInputs(d)));
  leadHeels(
    b,
    pitchesNow().map((p) => p.toeOff),
  );
  // (how a heel rises follows from when it begins to)
  const pitches = pitchesNow();
  DRAWERS.forEach((w, i) => (pushOff[w] = { toeOff: pitches[i].toeOff.map(r6), heelStrike: b.heelStrike.map(r6), rise: pitches[i].rise.map(r6) }));
  placeFeet(b, input.drawers, pushOff);
  const pelvisIn: PelvisInputs = { ...pelvisInputs(d), heading: (t: number) => heading[Math.round(t / GRID_DT)] };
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
    ...(b.sits.length ? { sits: b.sits } : {}),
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
  return { tGo: w.tGo, Ta: w.accel, Td: w.decel, vp: w.peak, D: w.length, tRest: w.tArrive, ramps: w.ramps };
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
      position = rootOn(w.path, w.ground, 0);
      break;
    }
    if (t < w.tArrive) {
      position = climbAt(rootOn(w.path, w.ground, sAt(pr, t)), w.climb, t);
      speed = vAt(pr, t);
      walking = true;
      break;
    }
    position = climbAt(rootOn(w.path, w.ground, w.length), w.climb, t);
  }
  return { position, heading: gridAt(plan.heading.t0, plan.heading.dt, plan.heading.v, t), walking, speed, cyclePhase: gridAt(plan.cycle.t0, plan.cycle.dt, plan.cycle.v, t) };
}

/** Everything a renderer needs at time t for one drawer. Stateless: reads only the plan. */
export function sampleAt(plan: CharacterPlan, t: number, drawer: Drawer): PlanSample {
  const r = rootAt(plan, t);
  const pc = plan.pelvis[drawer];
  const g = (v: number[]) => gridAt(pc.t0, pc.dt, v, t);
  const ctx: FootContext = { stances: plan.stances, foot: plan.drawers[drawer].foot, pitch: plan.pushOff[drawer] };
  const feet = { L: footPoseAt(ctx, 'L', t), R: footPoseAt(ctx, 'R', t) };
  const seat = (plan.sits && seatAt(plan.sits, t)?.weight) ?? 0;
  const run = r.walking ? plan.walks.find((w) => t > w.tGo && t < w.tArrive)?.run : undefined;
  const pace = run ? paceAt(run.changes, t) : 0;
  return {
    t,
    root: r.position,
    heading: r.heading,
    walking: r.walking,
    speed: r.speed,
    cyclePhase: r.cyclePhase,
    pelvis: { offset: [g(pc.x), g(pc.y), g(pc.z)], yaw: g(pc.yaw), list: g(pc.list) },
    feet,
    ...(seat > 0 ? { seat, lean: SIT_LEAN * 4 * seat * (1 - seat) } : {}),
    ...(seat === 1 ? { seated: true as const } : {}),
    ...(pace > 0 ? { pace } : {}),
    ...(run?.flights.some(([t0, t1]) => t > t0 && t < t1) ? { flight: true as const } : {}),
  };
}

/** Heel strikes of every step (walking, turn, balance, kneel, sit), with scuffs for short turn steps. Audio uses these. */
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
    out.push({ t: s.hs, side: s.side, kind: scuff ? 'scuff' : 'heel-strike', ...(s.kind === 'run' ? { gait: 'run' as const } : {}), stance: i, ...(s.reason ? { reason: s.reason } : {}) });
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
    const onTread = s.support ? { onTread: true as const } : {};
    const flat = (t0: number, t1: number) => push({ side: s.side, t0, t1, stance: i, kind: isStandKind(s.kind) ? 'stand' : 'FF-HO', active: heldBy(s), footprint: s.footprint, ...onTread });
    const onToes = heldBy(s, ['ball', 'tip']);
    // a raised heel is off the floor on purpose: the ball and the tip hold meanwhile
    let from = s.ff;
    for (const r of [...(s.raise ?? [])].sort((a, b) => a.t0 - b.t0)) {
      flat(from, r.t0);
      push({ side: s.side, t0: r.t0, t1: Math.min(r.t3, s.to), stance: i, kind: 'stand', active: onToes, footprint: s.footprint, ...onTread });
      from = r.t3;
    }
    flat(from, s.ho);
    if (s.to > s.ho) push({ side: s.side, t0: s.ho, t1: s.to, stance: i, kind: 'HO-TO', active: onToes, footprint: s.footprint, ...onTread });
    if (s.next !== null) {
      const nx = plan.stances[s.next];
      push({ side: s.side, t0: s.to, t1: nx.hs, stance: null, kind: 'swing', active: [], footprint: null, ...(nx.reason ? { reason: nx.reason } : {}) });
    }
  });
  windows.sort((a, b) => a.t0 - b.t0 || (a.side < b.side ? -1 : 1));
  return { cast: plan.cast, version: plan.version, windows, plan };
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
