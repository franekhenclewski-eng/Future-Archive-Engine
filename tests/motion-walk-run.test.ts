// The walk and the run of the motion engine on the three end-to-end bodies (Stage III Part VI (global stage 4),
// close-out): the contact point of a planted foot stays where it was planted, whatever the direction of the step; both
// hips and both knees move within the walk's bounds; the run stays inside what 31 people do at 2.5 m/s. The bounds of the run
// are observed ranges, not tolerances of this engine: docs/motion/README.md, "The run", names the data set, how each
// was measured, and what the run does not meet.
import { describe, expect, it } from 'vitest';
import { fixtureSkeleton, type RigFixtureId } from './motion-fixture.js';
import { neutralStance, stanceParams, type StanceParams } from '../src/engines/motion/stance.js';
import { jointAxes, measureJoint } from '../src/engines/motion/anatomy.js';
import { jointBone, worldTransforms, type Side, type Skeleton } from '../src/engines/motion/skeleton.js';
import { footSoles, solePoints, type FootSole } from '../src/engines/motion/balance.js';
import { dist, qAngle, qConj, qMul, xApply, type V3, type Xform } from '../src/engines/motion/math.js';
import { GAITS, calmHips, planFootsteps, rootTrajectory, solePivots, synthesizeLocomotion, type FootstepPlan, type GaitKind, type LocomotionFrame } from '../src/engines/motion/locomotion.js';

const SIDES: Side[] = ['L', 'R'];
const FPS = 30;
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
function go(b: Body, gait: GaitKind, goal: Place, start: Place = { x: 0, y: 0, heading: 0 }): Go {
  const st = neutralStance(b.skel, b.sp, start);
  const plan = planFootsteps(b.sp, st.feet, goal, GAITS[gait]);
  const frames = synthesizeLocomotion(b.skel, b.sp, plan, b.soles, { fps: FPS, base: st.pose });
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

/** Deepest point of either sole under the floor, mm. */
const sink = (b: Body, g: Go): number => Math.max(0, ...g.world.flatMap((w) => SIDES.flatMap((s) => solePoints(b.skel, w, b.soles[s]).map((p) => -p[2] * 1000))));

describe.each(BODIES)('the walk of %s', (id) => {
  // straight ahead, to the table of the reference scenario (the body passes obliquely over the foot that turned least)
  // and to a goal at 40°
  const walks: Record<string, () => Go> = {
    straight: () => go(body(id), 'walk', { x: 0, y: -4, heading: 0 }),
    'to the table': () => go(body(id), 'walk', { x: 0.294, y: -1.001, heading: 0 }, { x: -0.6, y: 0.4, heading: 0 }),
    diagonal: () => go(body(id), 'walk', { x: 1.6, y: -1.9, heading: 0 }),
  };
  it.each(Object.keys(walks))(
    '%s: the loaded pivot stays, the hips move at most 12 mm and the knees turn at most 15° a frame, no sole is 5 mm under the floor',
    (which) => {
      const b = body(id);
      const g = walks[which]();
      const drift = pivotDrift(b, g);
      expect(drift.mm, drift.at).toBeLessThanOrEqual(1);
      expect(hipStep(b, g)).toBeLessThanOrEqual(12);
      expect(kneeStep(b, g)).toBeLessThanOrEqual(15);
      expect(sink(b, g)).toBeLessThan(5);
    },
    120_000,
  );
});

describe('the height of the hips in the plan', () => {
  it('a curve inside the bound is left alone', () => {
    const z = Array.from({ length: 60 }, (_, f) => [0.9 + 0.01 * Math.sin(f / 5), 0.9 + 0.01 * Math.sin(f / 5)]);
    expect(calmHips(z, 0.012, 7).every((d) => d === 0)).toBe(true);
  });

  it('a faster one is lowered to the bound, never raised, and keeps its ends', () => {
    // still, seven rises of a step each, still; one hip lower than the other
    const rise = (f: number) => (f < 7 || f > 56 ? 0 : 0.03 * Math.sin((Math.PI * (f - 7)) / 7) ** 2);
    const z = Array.from({ length: 64 }, (_, f) => [0.9 + rise(f), 0.88 + rise(f)]);
    const steps = (c: number[][]) => c.slice(1).flatMap((v, i) => v.map((x, k) => Math.abs(x - c[i][k])));
    expect(Math.max(...steps(z))).toBeGreaterThan(0.012);
    const d = calmHips(z, 0.01, 7);
    expect(Math.min(...d)).toBeGreaterThanOrEqual(-1e-12);
    expect([d[0], d[63]]).toEqual([0, 0]);
    expect(Math.max(...steps(z.map((v, f) => v.map((x) => x - d[f]))))).toBeLessThanOrEqual(0.01 + 1e-9);
  });
});

// Observed over 31 runners at 2.5 m/s: Fukuchi, Fukuchi and Duarte (2017), PeerJ 5:e3298, and its data set
// (docs/motion/README.md, "The run").
const RUNNERS = {
  /** largest change of the height of a hip joint in 1/30 s, mm */
  hipStep: 42.4,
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
  // 10 m has eight or more steps at full pace on every body; 4 m is mostly start and stop
  it.each([10, 4])(
    '%d m: inside the observed range of 31 runners at 2.5 m/s, on pivots that stay',
    (metres) => {
      const b = body(id);
      const g = go(b, 'run', { x: 0, y: -metres, heading: 0 });
      const axes = jointAxes(b.skel);
      const drift = pivotDrift(b, g);
      expect(drift.mm, drift.at).toBeLessThanOrEqual(1);
      expect(sink(b, g)).toBeLessThan(5);
      expect(hipStep(b, g), 'hip').toBeLessThanOrEqual(RUNNERS.hipStep);
      expect(kneeStep(b, g), 'knee').toBeLessThanOrEqual(RUNNERS.kneeStep);
      const cadence = 60 / g.plan.stepTime;
      expect(cadence).toBeGreaterThanOrEqual(RUNNERS.cadence[0]);
      expect(cadence).toBeLessThanOrEqual(RUNNERS.cadence[1]);

      // steps at full pace, each from one landing to the next
      const { steps } = g.plan;
      const steady = steps.slice(1).filter((s, i) => s.pace === 1 && steps[i].pace === 1);
      if (metres === 10) expect(steady.length).toBeGreaterThanOrEqual(6);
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
