/**
 * The contact-space locomotion plan (locomotion 2.0.0): one pure plan per character and shot, the single source of
 * truth for root motion, footprints, contact windows, foot poses and the pelvis. `planCharacter` is a function of its
 * `PlanInput` only (no fps, no clock, no caches); `sampleAt` is stateless and reads only the plan.
 */
import { DEG, GRID_DT, clamp, dist3, gridAt, gridCount, headingTo, originAboutPivot, pitchPoint, r6, smoother, unwrapNear, worldOf } from './frame.js';
import { placeFeet } from './floor.js';
import { footPoseAt, isStandKind, type FootContext } from './foot.js';
import { cadence, doubleSupport, froudeSpeedLimit, PLAN_WALK, stepLength } from './params.js';
import { cleanPolyline, cornerAngles, filletPath, pathAt, polylineLength } from './path.js';
import { buildPelvis, buildReach, hipJoints, type CycleState } from './pelvis.js';
import { makeProfile, sAt, solveArrival, vAt, type SpeedProfile } from './profile.js';
import { FACING_LEAD, facing, issueMovingTargets, meanFootYaw, pairDuration, standingTurns, turningActions, turnPair } from './standing.js';
import { addStance, footprintAt, issue, never, scheduleWalk, type Builder, type WalkPhase } from './steps.js';
import {
  LOCOMOTION_VERSION,
  pointKey,
  type CharacterPlan,
  type ContactSchedule,
  type ContactWindow,
  type Drawer,
  type DrawerGeometry,
  type FootstepEvent,
  type PlanInput,
  type PlannedPathPiece,
  type PlannedWalk,
  type PlanSample,
  type ReachReport,
  type RootState,
  type RootTrack,
  type Side,
  type V3,
} from './types.js';

/** Authored walk speed when a walk has none (m/s): the legacy DEFAULT_WALK_SPEED (character/locomotion.ts). */
export const PLAN_DEFAULT_WALK_SPEED = 1.0;
export const DRAWERS: readonly Drawer[] = ['procedural', 'identity'];

interface WalkState {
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

export function planCharacter(input: PlanInput): CharacterPlan {
  const { placement, body } = input;
  const L = body.legLength;
  const b: Builder = { horizon: input.horizon, L, hw: body.stanceHalfWidth, floor: input.floor, stances: [], toeOff: [], heelStrike: [], last: { L: -1, R: -1 }, issues: [], windows: [] };
  const at = input.points[pointKey(placement.at)];
  const f0 = input.floor(at[0], at[2]);
  if (f0.y === null) issue(b, { code: 'off-floor', t: 0, detail: `the placement (${at[0].toFixed(2)}, ${at[2].toFixed(2)}) is outside the set's floor`, value: 0 });
  const origin: V3 = [at[0], f0.y ?? at[1], at[2]];
  const h0 = input.initialHeading;
  for (const side of ['L', 'R'] as const) addStance(b, { side, footprint: footprintAt(b, side, origin, h0), hs: -1, ff: -1, ho: never(b), to: never(b), kind: 'stand', contact: 'sole' }, 0);

  const turning = turningActions(input);
  issueMovingTargets(b, input, turning);
  const walksIn = placement.actions.filter((a) => a.clip === 'walk' && a.path?.length).sort((a, b) => a.start - b.start);
  const walks: WalkState[] = [];
  const planned: PlannedWalk[] = [];

  const rootAtT = (t: number): V3 => {
    let p = origin;
    for (const w of walks) {
      if (t < w.start) break;
      if (t <= w.profile.tGo) return w.from;
      if (t < w.profile.tRest) return pathAt(w.pieces, sAt(w.profile, t)).p;
      p = w.to;
    }
    return p;
  };
  const pieces: Array<{ t0: number; fn: (t: number) => number }> = [{ t0: -Infinity, fn: (t) => facing(input, turning, h0, t, 0, rootAtT(t)) }];
  const headingAt = (t: number): number => {
    let f = pieces[0].fn;
    for (const p of pieces) {
      if (p.t0 > t) break;
      f = p.fn;
    }
    return f(t);
  };

  let pos = origin;
  let cursor = 0;
  const vTop = froudeSpeedLimit(L);
  for (const w of walksIn) {
    const v0 = (w.speed ?? PLAN_DEFAULT_WALK_SPEED) * input.castDef.gait;
    if (v0 < PLAN_WALK.minSpeed - 1e-9 || v0 > vTop + 1e-9)
      issue(b, { code: 'speed-band', t: w.start, detail: `walk at ${w.start}s: ${v0.toFixed(2)} m/s is outside the walking band [${PLAN_WALK.minSpeed}, ${vTop.toFixed(2)}] m/s`, value: v0 });
    const v = clamp(v0, PLAN_WALK.minSpeed, vTop);
    const authored = cleanPolyline([pos, ...w.path!.map((p) => input.points[pointKey(p)])]);
    if (authored.length < 2) continue;
    const legacyLength = polylineLength(authored);
    const tArr = w.end ?? w.start + legacyLength / v0 + 0.25;
    const legs = splitAtStops(authored);
    let start = Math.max(w.start, cursor);
    for (let li = 0; li < legs.length; li++) {
      const legPts = legs[li].map((p) => [p[0], pos[1], p[2]] as V3);
      legPts[0] = pos;
      const lastLeg = li === legs.length - 1;
      // standing turns before the walk, then the start turn
      standingTurns(b, pos, cursor, start, headingAt);
      const hStart = headingAt(start);
      const feetYaw = meanFootYaw(b, hStart);
      const hp = unwrapNear(headingTo(legPts[0], legPts[1]), feetYaw);
      const delta = hp - feetYaw;
      let startTurn = 0;
      if (Math.abs(delta) > PLAN_WALK.maxTurnInPlace * DEG) {
        const nPairs = Math.ceil(Math.abs(delta) / (PLAN_WALK.maxTurnInPlace * DEG));
        const dur = pairDuration(b);
        for (let k = 1; k <= nPairs; k++) turnPair(b, pos, start + (k - 1) * dur, feetYaw + (delta * k) / nPairs);
        startTurn = nPairs * dur;
        const hS = hStart;
        const hT = unwrapNear(hp, hS);
        const s0 = start;
        pieces.push({ t0: start, fn: (t) => hS + (hT - hS) * smoother((t - s0) / startTurn) });
      }
      const tGo = start + startTurn;
      const radius = (v: number) => stepLength(v, L) / (PLAN_WALK.maxTurnWalking * DEG);
      const build = (cv: number) => {
        const path = filletPath(legPts, radius(cv), pos[1], L);
        return { D: path.length, extra: path };
      };
      let hi = Math.min(PLAN_WALK.arrivalScale[1] * v, vTop);
      hi = Math.min(hi, build(hi).extra.vCap);
      const lo = Math.min(PLAN_WALK.arrivalScale[0] * v, hi);
      const solved = lastLeg ? solveArrival(tGo, tArr, lo, hi, build) : { cruise: hi, profile: makeProfile(tGo, build(hi).D, hi), extra: build(hi).extra, shift: 0 };
      const path = solved.extra;
      const profile = solved.profile;
      const cruise = solved.cruise;
      if (path.cornerCutMax > 0.25) issue(b, { code: 'corner-cut', t: start, detail: `walk at ${w.start}s cuts a corner by ${path.cornerCutMax.toFixed(2)} m`, value: path.cornerCutMax });
      if (lastLeg && Math.abs(solved.shift) > 1e-3)
        issue(b, {
          code: 'arrival-shift',
          t: w.start,
          detail: `walk at ${w.start}s arrives at ${profile.tRest.toFixed(3)}s, ${solved.shift >= 0 ? '+' : ''}${solved.shift.toFixed(3)}s from ${tArr.toFixed(3)}s`,
          value: solved.shift,
        });
      // heading while walking: path tangent, blended in from the heading at t_go over the acceleration ramp, turning
      // toward facing targets over the last FACING_LEAD seconds
      const hGo = headingAt(tGo);
      const tan = tangentAlong(path.pieces, hGo);
      const off0 = hGo - tan(0);
      const gateW = profile.tRest - FACING_LEAD;
      const baseW = (t: number) => tan(sAt(profile, t)) + off0 * (1 - smoother((t - tGo) / Math.max(profile.Ta, 1e-6)));
      const ws: WalkState = {
        start,
        profile,
        pieces: path.pieces,
        from: legPts[0],
        to: pathAt(path.pieces, path.length).p,
        phase: undefined as unknown as WalkPhase,
        ds: doubleSupport(cruise, L),
        firstSide: 'L',
        settle: profile.tRest,
      };
      walks.push(ws);
      pieces.push({ t0: tGo, fn: (t) => (t >= gateW ? facing(input, turning, baseW(t), t, gateW, rootAtT(t)) : baseW(t)) });
      const endBase = baseW(profile.tRest);
      const endPos = ws.to;
      pieces.push({ t0: profile.tRest, fn: (t) => facing(input, turning, endBase, t, gateW, endPos) });
      // the first swing foot: the side the path first turns toward, else the side of the start offset, else L
      const firstArc = path.pieces.find((p) => p.kind === 'arc');
      const turnSign = firstArc && firstArc.kind === 'arc' ? Math.sign(firstArc.sweep) : Math.abs(off0) > DEG ? -Math.sign(off0) : 0;
      ws.firstSide = turnSign < 0 ? 'R' : 'L';
      const nextStart = walksIn.find((x) => x.start > w.start)?.start ?? input.horizon;
      const finalYaw = headingAt(Math.min(profile.tRest + 1.2, Math.max(profile.tRest, lastLeg ? nextStart : profile.tRest)));
      ws.phase = scheduleWalk(b, { pieces: path.pieces, profile, cruise, ds: ws.ds, firstSide: ws.firstSide, heading: headingAt, finalYaw });
      // a level change is a change of height: two named levels at one height (a landing level with a tier) are one floor
      const prints = b.stances.filter((s) => s.hs >= tGo && s.hs <= profile.tRest + 1e-9).map((s) => s.footprint);
      const heights = prints.map((f) => f.origin[1]);
      const rise = heights.length ? Math.max(...heights) - Math.min(...heights) : 0;
      if (rise > 1e-3)
        issue(b, {
          code: 'stairs',
          t: w.start,
          detail: `walk at ${w.start}s changes floor height by ${(rise * 1000).toFixed(0)} mm (${[...new Set(prints.map((f) => f.level))].join(', ')})`,
          value: rise,
        });
      planned.push({
        start,
        tGo,
        tArrive: profile.tRest,
        arrivalTarget: lastLeg ? tArr : profile.tRest,
        arrivalShift: lastLeg ? solved.shift : 0,
        cruise,
        cruiseRatio: cruise / v0,
        startTurn,
        path: path.pieces,
        cornerCutMax: path.cornerCutMax,
        accel: profile.Ta,
        decel: profile.Td,
        peak: profile.vp,
        length: profile.D,
        legacyLength,
        speed: v0,
        y: pos[1],
        tLift: ws.phase.tLift,
        cadenceScale: ws.phase.kappa,
        steps: ws.phase.steps,
      });
      b.windows.push({ t0: start, t1: profile.tRest, kind: 'walk' });
      pos = endPos;
      // the walk has settled once the closing feet are flat (they land after the root rests: CLOSING_LEAD < 0)
      ws.settle = Math.max(profile.tRest, ...b.stances.slice(-2).map((s) => s.ff));
      cursor = ws.settle;
      start = cursor;
    }
  }
  standingTurns(b, pos, cursor, input.horizon, headingAt);
  slowTurns(b, walks, headingAt);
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
  const cycleAt = (t: number): CycleState | null => {
    for (const w of walks)
      if (t >= w.profile.tGo && t <= w.profile.tRest) {
        const phi = w.phase.phi(t);
        const lhs = (w.firstSide === 'L' ? 1 : 2) - w.ds;
        return { phi, ds: w.ds, phiRightHS: (w.firstSide === 'L' ? 2 : 1) - w.ds, phiLeftMid: lhs + (1 + w.ds) / 2 };
      }
    return null;
  };
  for (let i = 0; i < n; i++) {
    const t = i * GRID_DT;
    const h = unwrapNear(headingAt(t), prevH);
    heading.push(r6(h));
    prevH = h;
    const cs = cycleAt(t);
    if (cs) {
      const lhs = cs.phiLeftMid - (1 + cs.ds) / 2;
      lastCycle = (cs.phi - lhs) / 2;
    }
    cycle.push(r6(lastCycle));
  }
  const speedAt = (t: number) => {
    for (const w of walks) if (t > w.profile.tGo && t < w.profile.tRest) return vAt(w.profile, t);
    return 0;
  };
  const pelvis = {} as CharacterPlan['pelvis'];
  const reach = {} as Record<Drawer, ReachReport>;
  const pushOff = {} as CharacterPlan['pushOff'];
  for (const d of DRAWERS) pushOff[d] = { toeOff: raisePushOff(b, input.drawers[d], headingAt, rootAtT).map(r6), heelStrike: b.heelStrike.map(r6) };
  placeFeet(b, input.drawers, pushOff);
  const gridHeading = (t: number): number => heading[Math.round(t / GRID_DT)];
  for (const d of DRAWERS) {
    const pitch = pushOff[d];
    const ctx: FootContext = { stances: b.stances, foot: input.drawers[d].foot, pitch };
    const res = buildPelvis(
      { horizon: input.horizon, L, stanceHalfWidth: body.stanceHalfWidth, heading: gridHeading, root: rootAtT, speed: speedAt, cycle: cycleAt, acting: input.acting },
      input.drawers[d],
      ctx,
    );
    pelvis[d] = res.curve;
    reach[d] = { maxDropFrac: res.maxDrop / body.height, maxPushOff: Math.max(0, ...pitch.toeOff), minMargin: res.minMargin };
    if (res.unreachable.length)
      issue(b, { code: 'reach', t: res.unreachable[0], detail: `${d} drawer: a foot is beyond leg reach at ${res.unreachable[0].toFixed(3)}s`, value: res.unreachable.length });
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
    walks: planned,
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

/**
 * Push-off per drawer: at toe off the hip (at its standing height, no reach drop) must still reach the ankle of the
 * trailing foot; the heel rises about the MTP line as far as needed, from the gait's toeOff up to the foot's toeLimit.
 * The pelvis drop takes the rest (pelvis.ts).
 */
function raisePushOff(b: Builder, geo: DrawerGeometry, headingAt: (t: number) => number, rootAtT: (t: number) => V3): number[] {
  const reach = buildReach(geo.leg) * 0.999;
  const lateral = Math.abs(geo.leg.hipHalfWidth - b.hw);
  const h0 = Math.min(geo.leg.hipHeight, geo.foot.ankle + Math.sqrt(Math.max(0, reach * reach - lateral * lateral))) - 0.003;
  return b.toeOff.map((base, i) => {
    const st = b.stances[i];
    if (base <= 0 || st.to > b.horizon || st.kind === 'turn') return base;
    const root = rootAtT(st.to);
    const hips = hipJoints([root[0], root[1] + h0, root[2]], headingAt(st.to), 0, 0, geo.leg.hipHalfWidth);
    const hip = hips[st.side];
    const ankleAt = (theta: number): V3 => {
      const [oz, oy] = originAboutPivot(geo.foot.mtp, -theta);
      const [az, ay] = pitchPoint(0, geo.foot.ankle, -theta);
      return worldOf(st.footprint.origin, st.footprint.yaw, oz + az, oy + ay);
    };
    const fits = (theta: number) => dist3(hip, ankleAt(theta)) <= reach;
    if (fits(base)) return base;
    if (!fits(geo.foot.toeLimit)) return geo.foot.toeLimit;
    let lo = base;
    let hi = geo.foot.toeLimit;
    for (let k = 0; k < 30; k++) {
      const m = (lo + hi) / 2;
      if (fits(m)) hi = m;
      else lo = m;
    }
    return hi;
  });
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
    const plan = planCharacter({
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
    });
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
