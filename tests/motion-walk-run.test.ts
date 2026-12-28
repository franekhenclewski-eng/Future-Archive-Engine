// The walk and the run of the motion engine on the three end-to-end bodies (Stage III Part VI (global stage 4),
// close-out): the contact point of a planted foot stays where it was planted, whatever the direction of the step; both
// hips and both knees move within the walk's bounds; a foot leaves and meets the ground without a jump at any frame rate.
// The walk's landing place, toe-off and planted knee, and the bounds of the run, are what 42 people walking and 31 people
// running do, not tolerances of this engine: docs/motion/README.md, "Locomotion" and "The run", names the data sets, how
// each number was measured, and what the walk and the run do not meet.
import { describe, expect, it } from 'vitest';
import { fixtureSkeleton, type RigFixtureId } from './motion-fixture.js';
import { neutralStance, stanceParams, type StanceParams } from '../src/engines/motion/stance.js';
import { jointAxes, measureJoint } from '../src/engines/motion/anatomy.js';
import { jointBone, worldTransforms, type Side, type Skeleton } from '../src/engines/motion/skeleton.js';
import { footSoles, solePoints, type FootSole } from '../src/engines/motion/balance.js';
import { add, dist, qAngle, qConj, qMul, scale, sub, wrapAngle, xApply, type V3, type Xform } from '../src/engines/motion/math.js';
import {
  GAITS,
  hipHeights,
  planFootsteps,
  rootTrajectory,
  solePivots,
  synthesizeLocomotion,
  type Footstep,
  type FootstepPlan,
  type GaitKind,
  type LocomotionFrame,
} from '../src/engines/motion/locomotion.js';
import { MOTION_QC_THRESHOLDS } from '../src/engines/motion/qc.js';

const SIDES: Side[] = ['L', 'R'];
const FPS = 30;
const median = (v: number[]): number => {
  const o = [...v].sort((a, b) => a - b),
    m = o.length >> 1;
  return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
};
/** Statures of the bodies, m (docs/character-system/END_TO_END_VALIDATION.md). */
const STATURE: Record<RigFixtureId, number> = { 'e2e-01-standard': 1.75, 'e2e-02-tall-heavy': 1.93, 'e2e-03-senior-petite': 1.53 };
const BODIES = Object.keys(STATURE) as RigFixtureId[];

interface Body {
  skel: Skeleton;
  sp: StanceParams;
  soles: Record<Side, FootSole>;
}
const bodies = new Map<RigFixtureId, Body>();
const body = (id: RigFixtureId): Body => {
  if (!bodies.has(id)) {
    const { skel, ground } = fixtureSkeleton(id);
    bodies.set(id, { skel, sp: stanceParams(skel, ground), soles: footSoles(skel, ground) });
  }
  return bodies.get(id)!;
};

interface Go {
  plan: FootstepPlan;
  frames: LocomotionFrame[];
  world: Xform[][];
}
type Place = { x: number; y: number; heading: number };
function go(b: Body, gait: GaitKind, goal: Place, start: Place = { x: 0, y: 0, heading: 0 }, fps = FPS): Go {
  const st = neutralStance(b.skel, b.sp, start);
  const plan = planFootsteps(b.sp, st.feet, goal, GAITS[gait]);
  const frames = synthesizeLocomotion(b.skel, b.sp, plan, b.soles, { fps, base: st.pose });
  return { plan, frames, world: frames.map((f) => worldTransforms(b.skel, f.pose)) };
}

/** Largest distance (mm) of a planted foot's loaded pivot (heel while it lands, else ball) from where that stance began to load it. */
function pivotDrift(b: Body, g: Go): { mm: number; at: string } {
  const worst = { mm: 0, at: '' };
  for (const s of SIDES) {
    const foot = jointBone(b.skel, `foot.${s}`);
    const pivots = solePivots(b.soles[s]);
    let lock: V3 | null = null,
      on = '';
    g.frames.forEach((fr, f) => {
      const { phase } = fr.feet[s];
      const next = phase === null ? '' : phase === 'heel-strike' ? 'heel' : 'ball';
      const at = xApply(g.world[f][foot], next === 'heel' ? pivots.heel : pivots.ball);
      if (next !== on) lock = next ? at : null;
      on = next;
      if (!lock) return;
      const mm = dist(at, lock) * 1000;
      if (mm > worst.mm) Object.assign(worst, { mm, at: `${s} ${phase} frame ${f}` });
    });
  }
  return worst;
}

/** Largest change of the height of either hip joint between two frames, mm. */
function hipStep(b: Body, g: Go): number {
  let worst = 0;
  for (const s of SIDES) {
    const z = g.world.map((w) => w[jointBone(b.skel, `thigh.${s}`)].t[2] * 1000);
    for (let f = 1; f < z.length; f++) worst = Math.max(worst, Math.abs(z[f] - z[f - 1]));
  }
  return worst;
}

/** Largest turn of either knee between two frames, degrees. */
function kneeStep(b: Body, g: Go): number {
  let worst = 0;
  for (const s of SIDES) {
    const shin = jointBone(b.skel, `shin.${s}`);
    for (let f = 1; f < g.frames.length; f++) worst = Math.max(worst, (qAngle(qMul(g.frames[f].pose.local[shin], qConj(g.frames[f - 1].pose.local[shin]))) * 180) / Math.PI);
  }
  return worst;
}

/** How far a point's step into sample f is from the mean of its steps before and after, mm. */
const jump = (at: V3[], f: number): number => {
  const step = (k: number) => sub(at[k], at[k - 1]);
  return dist(step(f), scale(add(step(f - 1), step(f + 1)), 0.5)) * 1000;
};

/** Deepest point of either sole under the floor, mm. */
const sink = (b: Body, g: Go): number => Math.max(0, ...g.world.flatMap((w) => SIDES.flatMap((s) => solePoints(b.skel, w, b.soles[s]).map((p) => -p[2] * 1000))));

/**
 * No knee turns more than 15° in the 1/30 s that end at any sample of a walk, and none pops by the rule of motion QC over the
 * frames of a track that would hold that sample: whether a frame of a 30 fps track shows the fastest turn is luck.
 */
function kneesTurnSteadily(b: Body, g: Go, fps: number): void {
  const N = fps / FPS,
    { popMinDeg, popRatio } = MOTION_QC_THRESHOLDS;
  for (const s of SIDES) {
    const shin = jointBone(b.skel, `shin.${s}`);
    const turn = g.frames.map((x, f) => (f < N ? 0 : (qAngle(qMul(qConj(g.frames[f - N].pose.local[shin]), x.pose.local[shin])) * 180) / Math.PI));
    turn.forEach((v, f) => {
      expect(v, `${s} knee at ${g.frames[f].t.toFixed(3)} s`).toBeLessThanOrEqual(15);
      const around = [f - 2 * N, f - N, f + N, f + 2 * N].filter((k) => k >= N && k < turn.length).map((k) => turn[k]);
      if (v > popMinDeg) expect(v, `${s} knee pops at ${g.frames[f].t.toFixed(3)} s`).toBeLessThanOrEqual(popRatio * median(around));
    });
  }
}

/** The steps with a stance after them that the walk itself makes: landed after the start step, lifted before the closing one. */
function stances(plan: FootstepPlan): Array<{ on: Footstep; other: Footstep; off: Footstep }> {
  return plan.steps.flatMap((on) => {
    const other = plan.steps[on.index + 1],
      off = plan.steps.find((q) => q.index > on.index && q.side === on.side);
    return on.kind === 'step' && other && off?.kind === 'step' ? [{ on, other, off }] : [];
  });
}

/** Elevation of a foot's heel over its ball, degrees (negative: toes up). */
function footPitch(b: Body, w: Xform[], s: Side): number {
  const p = solePivots(b.soles[s]);
  const [heel, ball] = [p.heel, p.ball].map((q) => xApply(w[jointBone(b.skel, `foot.${s}`)], q));
  return (Math.atan2(heel[2] - ball[2], Math.hypot(ball[0] - heel[0], ball[1] - heel[1])) * 180) / Math.PI;
}

// Observed on both legs of 42 people walking overground at their own comfortable pace: Fukuchi, Fukuchi and Duarte (2018),
// PeerJ 6:e4640, and its data set (docs/motion/README.md, "Locomotion").
const WALKERS = {
  /** share of the way from ankle to ankle that lies ahead of the hips as a foot lands */
  ahead: [0.378, 0.577],
  /** heel over ball at 62 % of the cycle, where the foot lifts, degrees */
  toeOff: [33.5, 71.8],
  /** toes up as the foot lands, degrees */
  heelStrike: [12.8, 29.2],
  /** largest knee flexion at 62 % of the cycle, degrees */
  stanceKnee: 51.0,
  /** largest knee flexion as the foot lands (median 0.6), and at 50 %, as the other foot lands (median 8.1), degrees */
  landingKnee: 15.8,
  otherLandingKnee: 19.6,
  /** largest knee flexion of the first 30 % of the cycle, as the knee takes the weight, degrees */
  loadingKnee: 30.1,
  /** largest dorsiflexion of the ankle of a planted foot, degrees */
  stanceAnkle: [5.7, 21.9],
  /** heel over ball at 50 % of the cycle, degrees */
  otherLandingPitch: [3.7, 20.1],
  /** height of the pelvis (mean of the four markers on the iliac spines) in 423 steps, one mean step a leg: highest minus
   * lowest point of a step and height at the landing against standing, shares of the leg; when it is lowest and highest,
   * share of the step after the landing */
  hipRange: [0.022, 0.065],
  hipLanding: [-0.054, -0.003],
  hipLowest: [0.083, 0.181],
  hipHighest: [0.586, 0.712],
} as const;

describe.each(BODIES)('the walk of %s', (id) => {
  // straight ahead, to the table of the reference scenario (the body passes obliquely over the foot that turned least),
  // to a goal at 40°, on a curve, from the table to the counter (three turn-in-place pairs, then three steps), one
  // whose first step leaves with the foot that turned last, 0.12 s after it landed, and walks of the longest steps the
  // gait takes, straight and at 40° (their hips come down furthest and have the least time to come up again), and of one
  // shorter step, before which the heel of the standing foot takes over from the need of its leg as the other foot lands;
  // then one step of the longest as far off the heading as a walk leaves without turning first (the outer edge of the sole
  // goes deepest), and steps between two turns in place (a short stance whose heel has the least time to rise, a start out of
  // a turn whose heel rose before the other foot was down)
  const walks: Record<string, (fps?: number) => Go> = {
    straight: (fps) => go(body(id), 'walk', { x: 0, y: -4, heading: 0 }, undefined, fps),
    'to the table': (fps) => go(body(id), 'walk', { x: 0.294, y: -1.001, heading: 0 }, { x: -0.6, y: 0.4, heading: 0 }, fps),
    diagonal: (fps) => go(body(id), 'walk', { x: 1.6, y: -1.9, heading: 0 }, undefined, fps),
    'on a curve': (fps) => go(body(id), 'walk', { x: 1.2, y: -3, heading: 0.9 }, undefined, fps),
    'after turning in place': (fps) => go(body(id), 'walk', { x: 0.951, y: -0.606, heading: Math.PI / 2 }, { x: 0.294, y: -1.001, heading: 0 }, fps),
    'off the foot that turned last': (fps) => go(body(id), 'walk', { x: 0.35, y: 0.7, heading: 1.37 }, { x: -0.8, y: -0.5, heading: 0.4 }, fps),
    'one step of the longest': (fps) => go(body(id), 'walk', longest(1), undefined, fps),
    'one shorter step': (fps) => go(body(id), 'walk', longest(0.86), undefined, fps),
    'three of the longest': (fps) => go(body(id), 'walk', longest(3), undefined, fps),
    'as far as four of the longest, diagonal': (fps) => go(body(id), 'walk', longest(4, 40), undefined, fps),
    'to the side, 49° off the way the body faces': (fps) => go(body(id), 'walk', longest(4.6, 49), undefined, fps),
    'one step of the longest, at 41°': (fps) => go(body(id), 'walk', longest(1, 41), undefined, fps),
    'a short way at 45°, turning on': (fps) => go(body(id), 'walk', way(0.55, 45, 0.3), undefined, fps),
    'a short way back, turning round': (fps) => go(body(id), 'walk', way(0.714, 161.2, -0.816), undefined, fps),
    'two metres at 56°, turning on': (fps) => go(body(id), 'walk', way(2.008, 56, 1.51), undefined, fps),
  };
  const way = (metres: number, degrees: number, heading = 0): Place => {
    const a = (degrees * Math.PI) / 180;
    return { x: metres * Math.sin(a), y: -metres * Math.cos(a), heading };
  };
  const longest = (steps: number, degrees = 0) => way(steps * GAITS.walk.stepRatio * body(id).sp.legLength - 1e-6, degrees);
  /** joints and hips of a walk between the frames of a track */
  const FINE = 120;
  it.each(Object.keys(walks))(
    '%s: the loaded pivot stays, a landed ball only comes down, the hips move at most 12 mm and the knees turn at most 15° a frame, no sole is 5 mm under the floor',
    (which) => {
      const b = body(id);
      const g = walks[which]();
      const drift = pivotDrift(b, g);
      expect(drift.mm, drift.at).toBeLessThanOrEqual(1);
      expect(hipStep(b, g)).toBeLessThanOrEqual(12);
      expect(kneeStep(b, g)).toBeLessThanOrEqual(15);
      expect(sink(b, g)).toBeLessThan(5);
      // up to 0.4.0's first version a foot landing ahead of a low pelvis slapped down (24 → 7 mm) and rose again (10 mm)
      for (const s of SIDES) {
        const ball = g.world.map((w) => xApply(w[jointBone(b.skel, `foot.${s}`)], solePivots(b.soles[s]).ball)[2] * 1000);
        for (let f = 1; f < ball.length; f++) if (g.frames[f].feet[s].phase && g.frames[f - 1].feet[s].phase) expect(ball[f] - ball[f - 1], `${s} ball, frame ${f}`).toBeLessThanOrEqual(0.5);
      }
    },
    120_000,
  );

  it.each(Object.keys(walks))(
    '%s: both knees are as straight as a foot lands as those of 42 walkers, from the first step to the last, and wherever the frames fall no sole is 5 mm under the floor and no knee turns more than 15° in one or pops',
    (which) => {
      const b = body(id);
      const g = walks[which](FINE);
      expect(sink(b, g)).toBeLessThan(5);
      const axes = jointAxes(b.skel);
      const knee = (t: number, s: Side) => {
        const f = Math.floor(t * FINE),
          [a, z] = [f, f + 1].map((k) => measureJoint(b.skel, g.world[k], axes.get(`shin.${s}`)!).flex);
        return a + (z - a) * (t * FINE - f);
      };
      for (const { index, kind, side, land } of g.plan.steps) {
        // the closing foot of the longest steps lands last on hips that have the furthest to rise: they are up in time
        expect(knee(land, side), `landing knee, step ${index}`).toBeLessThanOrEqual(kind === 'stop' ? 15 : WALKERS.landingKnee);
        expect(knee(land, side === 'L' ? 'R' : 'L'), `standing knee, step ${index}`).toBeLessThanOrEqual(WALKERS.otherLandingKnee);
      }
      kneesTurnSteadily(b, g, FINE);
    },
    240_000,
  );

  it.each(['straight', 'diagonal', 'on a curve'])(
    '%s: the toe tip leaves the floor with the ball: it is 2 mm up within 10 mm of its way and clears the floor through the middle of the swing',
    (which) => {
      const b = body(id);
      const g = walks[which](240);
      for (const { index, side, lift, land } of g.plan.steps) {
        const [from, to] = [Math.ceil(lift * 240), Math.floor(land * 240)];
        const tip = g.world.slice(from, to + 1).map((w) => xApply(w[jointBone(b.skel, `toes.${side}`)], b.soles[side].local[4]));
        const up = tip.findIndex((p) => p[2] >= 0.002);
        expect(Math.hypot(tip[up][0] - tip[0][0], tip[up][1] - tip[0][1]) * 1000, `scrape after the lift, step ${index}`).toBeLessThanOrEqual(10);
        const middle = tip.slice(Math.round(0.15 * tip.length), Math.round(0.85 * tip.length));
        expect(Math.min(...middle.map((p) => p[2])) * 1000, `lowest in the middle of the swing, step ${index}`).toBeGreaterThanOrEqual(5);
      }
    },
    120_000,
  );

  it('takes no step longer along its way than the longest of the gait, straight on or up to 50° off the heading it starts and ends with', () => {
    const b = body(id);
    for (const degrees of [-50, -40, -20, 0, 20, 40, 50])
      for (const steps of [0.9, 1, 2, 3.5, 4]) {
        const goal = longest(steps, degrees);
        const plan = planFootsteps(b.sp, neutralStance(b.skel, b.sp, { x: 0, y: 0, heading: 0 }).feet, goal, GAITS.walk);
        const way = Math.hypot(goal.x, goal.y);
        const on = { ...plan.start };
        for (const { index, side, kind, to } of plan.steps) {
          const other = on[side === 'L' ? 'R' : 'L'];
          if (kind !== 'turn') expect(((to.x - other.x) * goal.x + (to.y - other.y) * goal.y) / way, `${degrees}°, ${steps} steps, step ${index}`).toBeLessThanOrEqual(plan.stepLength + 1e-6);
          on[side] = to;
        }
      }
  });

  it('ends with both feet facing its goal, to a hundredth of a degree, on a way that turns less than 41° off the heading', () => {
    const b = body(id);
    for (let degrees = -40; degrees <= 40; degrees += 5)
      for (const steps of [0.5, 0.9, 1, 1.5, 2, 3, 3.5, 4, 5]) {
        const { end } = planFootsteps(b.sp, neutralStance(b.skel, b.sp, { x: 0, y: 0, heading: 0 }).feet, longest(steps, degrees), GAITS.walk);
        for (const s of SIDES) expect((Math.abs(wrapAngle(end[s].heading)) * 180) / Math.PI, `${degrees}°, ${steps} steps, ${s} foot`).toBeLessThanOrEqual(0.01);
      }
  });

  it('ends facing its goal, wherever it comes from', () => {
    // a foot may stay 8° off, the turn that is not worth two more steps on the spot; the body between the feet is then 4° off
    const b = body(id);
    const off = (heading: number) => (Math.abs(wrapAngle(heading)) * 180) / Math.PI;
    for (const from of [0, 1.4])
      for (let degrees = -170; degrees <= 170; degrees += 10)
        for (const steps of [0.5, 1, 2, 3, 4, 5]) {
          const { end } = planFootsteps(b.sp, neutralStance(b.skel, b.sp, { x: 0, y: 0, heading: from }).feet, longest(steps, degrees), GAITS.walk);
          const where = `${degrees}°, ${steps} steps, from ${from}`;
          for (const s of SIDES) expect(off(end[s].heading), `${where}, ${s} foot`).toBeLessThanOrEqual(8);
          expect(off(end.L.heading + wrapAngle(end.R.heading - end.L.heading) / 2), `${where}, body`).toBeLessThanOrEqual(4);
        }
  });

  it('stands on soft knees: 8° bent as asked, where 16–18° were (the feet came under the hips, the hips stayed at the height of a rest pose with feet apart)', () => {
    const b = body(id);
    const w = worldTransforms(b.skel, neutralStance(b.skel, b.sp, { x: 0, y: 0, heading: 0 }).pose);
    for (const s of SIDES) expect(Math.abs(measureJoint(b.skel, w, jointAxes(b.skel).get(`shin.${s}`)!).flex - 8), `${s} knee`).toBeLessThanOrEqual(1);
  });

  it('straight on, the hips rise and fall as far as those of 42 walkers, are lowest and highest when theirs are, and the standing heel is as high as the other foot lands', () => {
    const b = body(id);
    const g = walks.straight(FINE);
    const hips = (w: Xform[]) => (w[jointBone(b.skel, 'thigh.L')].t[2] + w[jointBone(b.skel, 'thigh.R')].t[2]) / 2 / b.sp.legLength;
    const standing = hips(g.world[0]);
    for (const { on, other } of stances(g.plan)) {
      const [from, to] = [on.land, other.land].map((t) => Math.ceil(t * FINE));
      const z = g.world.slice(from, to + 1).map((w) => hips(w) - standing);
      const when = (v: number) => z.indexOf(v) / (z.length - 1);
      const within = (v: number, [lo, hi]: readonly [number, number], what: string) => {
        expect(v, `${what}, step ${on.index}`).toBeGreaterThanOrEqual(lo);
        expect(v, `${what}, step ${on.index}`).toBeLessThanOrEqual(hi);
      };
      within(Math.max(...z) - Math.min(...z), WALKERS.hipRange, 'range of the hips');
      within(z[0], WALKERS.hipLanding, 'hips at the landing');
      within(when(Math.min(...z)), WALKERS.hipLowest, 'lowest place of the hips');
      within(when(Math.max(...z)), WALKERS.hipHighest, 'highest place of the hips');
      within(footPitch(b, g.world[to], on.side), WALKERS.otherLandingPitch, 'heel as the other foot lands');
    }
  }, 240_000);

  it('straight on, a foot lands as far ahead, tilts as far at both ends and bends the planted knee no more than 42 walkers do', () => {
    const b = body(id);
    const g = walks.straight();
    const axes = jointAxes(b.skel);
    const frame = (t: number) => Math.round(t * FPS);
    const all = stances(g.plan);
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const { on, off } of all) {
      const w = g.world[frame(on.land)];
      const y = (j: 'thigh' | 'foot', s: Side) => w[jointBone(b.skel, `${j}.${s}`)].t[1];
      const other: Side = on.side === 'L' ? 'R' : 'L';
      const hips = (y('thigh', 'L') + y('thigh', 'R')) / 2;
      const ahead = (y('foot', on.side) - hips) / (y('foot', on.side) - y('foot', other));
      expect(ahead, `step ${on.index}`).toBeGreaterThanOrEqual(WALKERS.ahead[0]);
      expect(ahead, `step ${on.index}`).toBeLessThanOrEqual(WALKERS.ahead[1]);
      const strike = Math.max(...[Math.floor(on.land * FPS), Math.ceil(on.land * FPS)].map((f) => -footPitch(b, g.world[f], on.side)));
      expect(strike, `step ${on.index}`).toBeGreaterThanOrEqual(WALKERS.heelStrike[0]);
      expect(strike, `step ${on.index}`).toBeLessThanOrEqual(WALKERS.heelStrike[1]);
      const lift = Math.max(...[Math.floor(off.lift * FPS), Math.ceil(off.lift * FPS)].map((f) => footPitch(b, g.world[f], on.side)));
      expect(lift, `step ${on.index}`).toBeGreaterThanOrEqual(WALKERS.toeOff[0]);
      expect(lift, `step ${on.index}`).toBeLessThanOrEqual(WALKERS.toeOff[1]);
      const planted = g.world.filter((_, f) => f >= on.land * FPS && f <= off.lift * FPS);
      const flex = (q: Xform[], j: 'shin' | 'foot') => measureJoint(b.skel, q, axes.get(`${j}.${on.side}`)!).flex;
      expect(Math.max(...planted.map((q) => flex(q, 'shin'))), `stance knee after step ${on.index}`).toBeLessThanOrEqual(WALKERS.stanceKnee);
      const loading = g.world.filter((_, f) => f >= on.land * FPS && f <= (on.land + 0.6 * g.plan.stepTime) * FPS).map((q) => flex(q, 'shin'));
      expect(Math.max(...loading), `knee taking the weight, step ${on.index}`).toBeLessThanOrEqual(WALKERS.loadingKnee);
      const ankle = Math.max(...planted.map((q) => flex(q, 'foot')));
      expect(ankle, `stance ankle, step ${on.index}`).toBeGreaterThanOrEqual(WALKERS.stanceAnkle[0]);
      expect(ankle, `stance ankle, step ${on.index}`).toBeLessThanOrEqual(WALKERS.stanceAnkle[1]);
    }
  }, 120_000);
});

describe.each(['e2e-01-standard', 'e2e-03-senior-petite'] as const)('between the frames of a track (240 fps), %s', (id) => {
  const FINE = 240;
  const START = { x: 0, y: 0, heading: 0 };
  const STRAIGHT = { x: 0, y: -4, heading: 0 };
  /** the way, and how far a foot may jump, mm: the straight walk jumped 1.4 mm where the need of a straight leg took over */
  const cases: Record<string, { gait: GaitKind; goal: Place; start: Place; jump: number }> = {
    walk: { gait: 'walk', goal: { x: 0.294, y: -1.001, heading: 0 }, start: { x: -0.6, y: 0.4, heading: 0 }, jump: 1 },
    'straight walk': { gait: 'walk', goal: STRAIGHT, start: START, jump: 1 },
    run: { gait: 'run', goal: STRAIGHT, start: START, jump: 3 },
  };
  it.each(Object.keys(cases))(
    'the %s: no foot jumps as it lands or lifts, the pelvis does not jump at a lift, and the hips are where they are at 30 fps',
    (which) => {
      const b = body(id);
      const { gait, goal, start, jump: most } = cases[which];
      const g = go(b, gait, goal, start, FINE);
      for (const s of SIDES) {
        const p = solePivots(b.soles[s]);
        for (const [name, point] of Object.entries({ heel: p.heel, ball: p.ball })) {
          const at = g.world.map((w) => xApply(w[jointBone(b.skel, `foot.${s}`)], point));
          for (let f = 2; f < at.length - 1; f++) {
            const [was, is] = [f - 1, f].map((k) => g.frames[k].feet[s].phase);
            if ((was === null) !== (is === null)) expect(jump(at, f), `${s} ${name} ${was ?? 'swing'} > ${is ?? 'swing'} at ${g.frames[f].t.toFixed(3)} s`).toBeLessThanOrEqual(most);
          }
        }
      }
      const pelvis = jointBone(b.skel, 'pelvis');
      const turn = (f: number) => (qAngle(qMul(g.world[f][pelvis].q, qConj(g.world[f - 1][pelvis].q))) * 180) / Math.PI;
      for (let f = 2; f < g.world.length - 1; f++) expect(Math.abs(turn(f) - (turn(f - 1) + turn(f + 1)) / 2), `pelvis at ${g.frames[f].t.toFixed(3)} s`).toBeLessThanOrEqual(0.3);
      // one track frame is 8 of these samples
      const coarse = go(b, gait, goal, start);
      const hip = (w: Xform[]) => ((w[jointBone(b.skel, 'thigh.L')].t[2] + w[jointBone(b.skel, 'thigh.R')].t[2]) / 2) * 1000;
      coarse.world.forEach((w, f) => expect(Math.abs(hip(w) - hip(g.world[f * (FINE / FPS)] ?? g.world[g.world.length - 1])), `hips, frame ${f}`).toBeLessThanOrEqual(12));
    },
    240_000,
  );
});

describe.each(BODIES)('within a stance (240 fps), %s', (id) => {
  const FINE = 240;
  const START = { x: 0, y: 0, heading: 0 };
  const way = (metres: number, degrees: number, heading = 0): Place => {
    const a = (degrees * Math.PI) / 180;
    return { x: metres * Math.sin(a), y: -metres * Math.cos(a), heading };
  };
  const LONGEST = GAITS.walk.stepRatio * body(id).sp.legLength - 1e-6;
  /** how far a point of a foot may jump within one sample, mm: while the foot stands, and as it lifts or lands */
  const JUMP = { walk: { stands: 1, moves: 1 }, run: { stands: 2.5, moves: 3 } };
  /** The runs are short: a heel rose for the ankle, came down up to 27 mm as the hips came up again and rose once more with
   * the schedule. Where the plan of the hips did not know the moment of a lift, the foot jumped up to 4.4 mm there. On the
   * longest steps of a walk the ankle reached its limit as the hips came down, and the heel left the floor at once; where they
   * came down faster for the swinging foot the knee popped. A foot of a walk that lands far across the other one tips with its
   * leg and settled by up to 3.9 mm once the body was over it. In a run to one side or into a turn the heel of a foot that was
   * already on its ball jumped 31 mm to its turned place as the landing was over, and the hips jumped wherever the pace changes
   * (8 mm) and before a turn on the spot (16 mm). The tip of the toes, which no point of the foot itself follows, was held on
   * the floor as a runner's foot lifted and jumped after it (3.3 mm on the run to the side), and it stopped at once where the
   * foot came flat and its heel rose within one sample (2.6 mm at −44°). A run well off the heading put the inner edge of a
   * sole 5.1 mm into the floor (e2e-03, 29°) */
  const cases: Record<string, { gait: GaitKind; goal: Place; start?: Place }> = {
    'walk to the table': { gait: 'walk', goal: { x: 0.294, y: -1.001, heading: 0 }, start: { x: -0.6, y: 0.4, heading: 0 } },
    'diagonal walk': { gait: 'walk', goal: { x: 1.6, y: -1.9, heading: 0 } },
    'walk of 1.2 m at 20°, turning back': { gait: 'walk', goal: way(1.2, 20, -0.5) },
    'walk of five of the longest steps': { gait: 'walk', goal: way(5 * LONGEST, 0) },
    'walk of one of the longest steps at 41°': { gait: 'walk', goal: way(LONGEST, 41) },
    'walk of one of the longest steps at 41°, turning away from it': { gait: 'walk', goal: way(LONGEST, 41, -1) },
    'run of 2.1 m at 35°': { gait: 'run', goal: way(2.1, 35) },
    'run of 2.3 m, turning a little': { gait: 'run', goal: way(2.3, 0, -0.3) },
    'run of 2.5 m, turning': { gait: 'run', goal: way(2.5, 0, 0.6) },
    'run of 3.3 m': { gait: 'run', goal: way(3.3, 0) },
    'run of 3.1 m at 30°': { gait: 'run', goal: way(3.1, 30) },
    'run of 2.6 m at 29°, turning further': { gait: 'run', goal: way(2.6, 29, 1.2) },
    'run of 6.2 m to the side, turning back': { gait: 'run', goal: way(6.2, 89, -0.6) },
    'run of 3.4 m at −44°, turning round': { gait: 'run', goal: way(3.4, -44, 2.234) },
    'run of 5.5 m at 20°': { gait: 'run', goal: way(5.5, 20) },
    'run of 4 m at 20°, then a turn on the spot': { gait: 'run', goal: way(4, 20, Math.PI) },
  };
  it.each(Object.keys(cases))(
    '%s: a heel that has left the floor stays up until the foot lifts, no point of a foot and no hip jumps, no sole goes 5 mm into the floor, and no knee of a walk pops',
    (which) => {
      const b = body(id);
      const { gait, goal, start } = cases[which];
      const g = go(b, gait, goal, start ?? START, FINE);
      if (gait === 'walk') kneesTurnSteadily(b, g, FINE);
      expect(sink(b, g), 'sole in the floor').toBeLessThan(5);
      for (const s of SIDES) {
        const hip = g.world.map((w) => w[jointBone(b.skel, `thigh.${s}`)].t);
        for (let f = 2; f + 1 < hip.length; f++) expect(jump(hip, f), `${s} hip at ${g.frames[f].t.toFixed(3)} s`).toBeLessThanOrEqual(1);
        const p = solePivots(b.soles[s]),
          foot = jointBone(b.skel, `foot.${s}`);
        const [heel, ball] = [p.heel, p.ball].map((q) => g.world.map((w) => xApply(w[foot], q)));
        const tip = g.world.map((w) => solePoints(b.skel, w, b.soles[s])[4]);
        let highest = 0;
        for (let f = 1; f < g.frames.length; f++) {
          const { phase } = g.frames[f].feet[s];
          if (phase === null || phase === 'heel-strike') highest = 0;
          else {
            highest = Math.max(highest, heel[f][2]);
            expect((highest - heel[f][2]) * 1000, `${s} heel comes down again at ${g.frames[f].t.toFixed(3)} s`).toBeLessThanOrEqual(0.6);
          }
          if (f < 2 || f + 1 >= g.frames.length) continue;
          const planted = [f - 2, f - 1, f, f + 1].map((k) => g.frames[k].feet[s].phase !== null);
          const most = planted.every(Boolean) ? JUMP[gait].stands : planted.some(Boolean) ? JUMP[gait].moves : null;
          if (most === null) continue;
          for (const [name, at] of Object.entries({ heel, ball, tip })) expect(jump(at, f), `${s} ${name} at ${g.frames[f].t.toFixed(3)} s`).toBeLessThanOrEqual(most);
        }
      }
    },
    240_000,
  );
});

describe('a run whose planted leg is longer than a swinging one may be', () => {
  // the ankle's limits hold the hips over a foot that comes down across the way, so its leg is up to 2.9 mm longer than the
  // reach of a swinging leg. The swing had ended at that reach, and the foot jumped by the rest as it landed. Samples of
  // 1/960 s tell a jump from a turn of the way: the one stays as it is, the other shrinks with the time
  it.each([
    ['e2e-01-standard', 1.5, 52, -0.2],
    ['e2e-02-tall-heavy', 1.7, 41, 0.1],
  ] as const)('%s, %d m at %d°: the foot does not jump as it lifts or lands', { timeout: 240_000 }, (id, metres, degrees, heading) => {
    const b = body(id);
    const a = (degrees * Math.PI) / 180;
    const g = go(b, 'run', { x: metres * Math.sin(a), y: -metres * Math.cos(a), heading }, { x: 0, y: 0, heading: 0 }, 960);
    for (const s of SIDES) {
      const ankle = g.world.map((w) => w[jointBone(b.skel, `foot.${s}`)].t);
      const down = g.frames.map((f) => f.feet[s].phase !== null);
      for (let f = 2; f + 1 < ankle.length; f++) if (down[f - 1] !== down[f]) expect(jump(ankle, f), `${s} at ${g.frames[f].t.toFixed(3)} s`).toBeLessThanOrEqual(1);
    }
  });
});

describe('the height of the hips in the plan', () => {
  const plain = (z: number[]) => z.map((top, at) => ({ at, top }));
  const steps = (z: number[]) => z.slice(1).map((v, i) => v - z[i]);

  it('a curve that changes by no more than fall/turn a sample is left alone, a steeper one passed at most s²·turn/(4·fall) lower', () => {
    const [fall, turn] = [0.012, 7];
    for (const [period, lower] of [
      [8, 0],
      [5, 0.002 ** 2 * (turn / (4 * fall))],
    ]) {
      const z = Array.from({ length: 60 }, (_, f) => 0.9 + 0.01 * Math.sin(f / period));
      expect(Math.max(...steps(z).map(Math.abs)) <= fall / turn, `sin(f/${period})`).toBe(lower === 0);
      hipHeights(plain(z), 60, { fall, rise: fall }, turn, 1).forEach((v, f) => {
        expect(v, `sample ${f}`).toBeLessThanOrEqual(z[f] + 1e-12);
        expect(v, `sample ${f}`).toBeGreaterThanOrEqual(z[f] - lower - 1e-12);
      });
    }
  });

  it('a faster one is lowered to the bounds, never raised, and keeps its ends', () => {
    // still, seven rises of a step each, still
    const z = Array.from({ length: 64 }, (_, f) => 0.9 + (f < 7 || f > 56 ? 0 : 0.03 * Math.sin((Math.PI * (f - 7)) / 7) ** 2));
    expect(Math.max(...steps(z).map(Math.abs))).toBeGreaterThan(0.012);
    const h = hipHeights(plain(z), 64, { fall: 0.01, rise: 0.004 }, 7, 1);
    h.forEach((v, f) => expect(v).toBeLessThanOrEqual(z[f] + 1e-12));
    expect([h[0], h[63]]).toEqual([z[0], z[63]]);
    expect(Math.min(...steps(h))).toBeGreaterThanOrEqual(-0.01 - 1e-9);
    expect(Math.max(...steps(h))).toBeLessThanOrEqual(0.004 + 1e-9);
    expect(Math.max(...steps(steps(h)))).toBeLessThanOrEqual(0.02 / 7 + 1e-9);
  });

  it('a sharp crest is cut to the bend it may have, between the places where it already bends less, and nothing else is touched', () => {
    const z = Array.from({ length: 41 }, (_, f) => 1 - 0.01 * Math.max(0, Math.abs(f - 20) - 0.5));
    const h = hipHeights(plain(z), 41, { fall: 0.02, rise: 0.02 }, 1, 0.002);
    h.forEach((v, f) => expect(v, `sample ${f}`).toBeLessThanOrEqual(z[f] + 1e-12));
    expect(Math.min(...steps(steps(h)))).toBeGreaterThanOrEqual(-0.002 - 1e-9);
    // it rises and falls at 0.01 a sample: the bend takes five samples on either side of the middle
    for (const f of [0, 10, 14, 26, 30, 40]) expect(h[f], `sample ${f}`).toBeCloseTo(z[f], 12);
    expect(h[20]).toBeCloseTo(z[15] + (0.002 * 5 ** 2) / 2, 12);
  });

  it('after a landing the hips go on down to their lowest place', () => {
    const h = hipHeights([...plain(Array.from({ length: 40 }, () => 1)), { at: 10, top: 0.97, lowest: 6, drop: 0.005 }], 40, { fall: 0.003, rise: 0.0015 }, 12, 1);
    expect(h[10]).toBeCloseTo(0.97, 12);
    expect(h.indexOf(Math.min(...h))).toBe(16);
    expect(h[16]).toBeCloseTo(0.965, 12);
  });
});

// Observed over 31 runners at 2.5 m/s: Fukuchi, Fukuchi and Duarte (2017), PeerJ 5:e3298, and its data set
// (docs/motion/README.md, "The run"). A pair is the whole range; a single number is the largest of any runner.
const RUNNERS = {
  /** largest change of the height of a hip joint in 1/30 s, mm */
  hipStep: [27.1, 42.4],
  /** largest change of the knee flexion in 1/30 s, degrees */
  kneeStep: 25.0,
  /** highest minus lowest point of the pelvis within a step, share of the stature */
  range: [0.0402, 0.0682],
  /** steps per minute */
  cadence: [144, 184],
  /** share of the time with no foot on the ground */
  flight: [0.2, 0.41],
  /** share of the distance the pelvis covers in a stance that lies ahead of it at landing */
  ahead: [0.252, 0.354],
  /** largest flexion of the knee of a planted leg, degrees */
  stanceKnee: 59.9,
} as const;

describe.each(BODIES)('the run of %s', (id) => {
  // 10 m has eight or more steps at full pace on every body; 4 m is mostly start and stop. Over 11 m the hips of e2e-03 move
  // least: with RUN_FLIGHT_RISE at 0.22 they were 26.9 mm in a frame, below any runner's
  it.each([10, 11, 4])(
    '%d m: cadence, flight, landing place and pelvis range inside those of 31 runners at 2.5 m/s, hips and knees not above any, on pivots that stay',
    (metres) => {
      const b = body(id);
      const g = go(b, 'run', { x: 0, y: -metres, heading: 0 });
      const axes = jointAxes(b.skel);
      const drift = pivotDrift(b, g);
      expect(drift.mm, drift.at).toBeLessThanOrEqual(1);
      expect(sink(b, g)).toBeLessThan(5);
      expect(hipStep(b, g), 'hip').toBeLessThanOrEqual(RUNNERS.hipStep[1]);
      // a run of 4 m is over before its hips move as far as at full pace
      if (metres >= 10) expect(hipStep(b, g), 'hip').toBeGreaterThanOrEqual(RUNNERS.hipStep[0]);
      expect(kneeStep(b, g), 'knee').toBeLessThanOrEqual(RUNNERS.kneeStep);
      const cadence = 60 / g.plan.stepTime;
      expect(cadence).toBeGreaterThanOrEqual(RUNNERS.cadence[0]);
      expect(cadence).toBeLessThanOrEqual(RUNNERS.cadence[1]);

      // steps at full pace, each from one landing to the next
      const { steps } = g.plan;
      const steady = steps.slice(1).filter((s, i) => s.pace === 1 && steps[i].pace === 1);
      if (metres >= 10) expect(steady.length).toBeGreaterThanOrEqual(6);
      const hip = (f: number): V3 => {
        const [l, r] = SIDES.map((s) => g.world[f][jointBone(b.skel, `thigh.${s}`)].t);
        return [(l[0] + r[0]) / 2, (l[1] + r[1]) / 2, (l[2] + r[2]) / 2];
      };
      const frame = (t: number) => Math.min(g.frames.length - 1, Math.round(t * FPS));
      /** where the hips are on the way (−y is forward) at time t, between two frames */
      const along = (t: number) => {
        const f = Math.min(g.frames.length - 2, Math.floor(t * FPS));
        const u = t * FPS - f;
        return hip(f)[1] * (1 - u) + hip(f + 1)[1] * u;
      };
      for (const s of steady) {
        const from = steps[s.index - 1].land;
        const z = g.frames.map((_, f) => f).filter((f) => f >= frame(from) && f <= frame(s.land));
        const heights = z.map((f) => hip(f)[2]);
        const range = (Math.max(...heights) - Math.min(...heights)) / STATURE[id];
        expect(range, `step ${s.index}`).toBeGreaterThanOrEqual(RUNNERS.range[0]);
        expect(range, `step ${s.index}`).toBeLessThanOrEqual(RUNNERS.range[1]);
        const flight = (s.land - Math.max(s.lift, steps[s.index - 1].lift, ...steps.filter((q) => q.index > s.index && q.lift < s.land).map((q) => q.lift))) / (s.land - from);
        expect(flight).toBeGreaterThanOrEqual(RUNNERS.flight[0]);
        expect(flight).toBeLessThanOrEqual(RUNNERS.flight[1]);
        const off = steps.find((q) => q.index > s.index && q.side === s.side);
        if (!off || off.pace < 1) continue;
        const planted = g.world.filter((_, f) => f >= s.land * FPS && f <= off.lift * FPS);
        const flexions = planted.map((w) => measureJoint(b.skel, w, axes.get(`shin.${s.side}`)!).flex);
        expect(Math.max(...flexions), `stance knee after step ${s.index}`).toBeLessThanOrEqual(RUNNERS.stanceKnee);
        // how far ahead of the hips the foot is planted (the point under its ankle), against what the hips cover until
        // it lifts again
        const landing = along(s.land);
        const ahead = (landing - s.to.y) / (landing - along(off.lift));
        expect(ahead, `step ${s.index}`).toBeGreaterThanOrEqual(RUNNERS.ahead[0]);
        expect(ahead, `step ${s.index}`).toBeLessThanOrEqual(RUNNERS.ahead[1]);
      }
    },
    180_000,
  );

  it('the root of a plan with a single step is defined (a caller may cut a plan)', () => {
    const b = body(id);
    const plan = planFootsteps(b.sp, neutralStance(b.skel, b.sp, { x: 0, y: 0, heading: 0 }).feet, { x: 0, y: -2, heading: 0 }, GAITS.run);
    const root = rootTrajectory({ ...plan, steps: plan.steps.slice(0, 1) }, b.sp);
    for (let t = 0; t <= plan.duration; t += 0.05) expect(Number.isFinite(root(t).bob)).toBe(true);
  });

  it('the stance knee stays within what the anatomy allows', () => {
    const b = body(id);
    const g = go(b, 'run', { x: 0, y: -10, heading: 0 });
    const axes = jointAxes(b.skel);
    for (const w of g.world) for (const s of SIDES) expect(measureJoint(b.skel, w, axes.get(`shin.${s}`)!).flex).toBeLessThanOrEqual(150);
  }, 120_000);
});
