// Locomotion regressions (src/engines/motion/locomotion.ts) on the CC0 fixture rig: the knee pops found in Part IV
// (the pelvis pulled down in one frame for a landing foot; a heel-off roll shadowed by the previous landing's roll after
// a turn in place) stay fixed, the foot schedule is continuous at every phase boundary, planted feet are reached, the
// walk is not a crouch, and synthesis is deterministic.
import { describe, expect, it } from 'vitest';
import { fixtureSkeleton } from './motion-fixture.js';
import { footOffsets, neutralStance, stanceParams } from '../src/engines/motion/stance.js';
import { jointAxes, measureJoint } from '../src/engines/motion/anatomy.js';
import { jointBone, worldTransforms, type Side } from '../src/engines/motion/skeleton.js';
import { footSoles } from '../src/engines/motion/balance.js';
import { qAngle, qConj, qMul, dist } from '../src/engines/motion/math.js';
import { GAITS, PELVIS_DROP_WINDOW, footStateAt, planFootsteps, solePivots, synthesizeLocomotion, type FootstepPlan, type LocomotionFrame } from '../src/engines/motion/locomotion.js';

const { skel, ground } = fixtureSkeleton();
const axes = jointAxes(skel);
const sp = stanceParams(skel, ground);
const soles = footSoles(skel, ground);
const offsets = footOffsets(skel, ground);
const pivots = { L: solePivots(soles.L), R: solePivots(soles.R) };
const SIDES: Side[] = ['L', 'R'];
const FPS = 30;

function walk(start: { x: number; y: number; heading: number }, goal: { x: number; y: number; heading: number }): { plan: FootstepPlan; frames: LocomotionFrame[] } {
  const st = neutralStance(skel, sp, start);
  const plan = planFootsteps(sp, st.feet, goal, GAITS.walk);
  return { plan, frames: synthesizeLocomotion(skel, sp, plan, soles, { fps: FPS, base: st.pose }) };
}

/** largest frame-to-frame local rotation of a bone, degrees */
function maxStep(frames: LocomotionFrame[], bone: number): { deg: number; frame: number } {
  let best = { deg: 0, frame: 0 };
  for (let f = 1; f < frames.length; f++) {
    const d = (qAngle(qMul(frames[f].pose.local[bone], qConj(frames[f - 1].pose.local[bone]))) * 180) / Math.PI;
    if (d > best.deg) best = { deg: d, frame: f };
  }
  return best;
}

// the walk to the table of the reference scenario (straight, four steps) and the walk from the table to the counter
// (three turn-in-place pairs, then a start step 0.12 s after the same foot's last turn step lands)
const straight = walk({ x: -0.6, y: 0.4, heading: 0 }, { x: 0.294, y: -1.001, heading: 0 });
const turning = walk({ x: 0.294, y: -1.001, heading: 0 }, { x: 0.951, y: -0.606, heading: Math.PI / 2 });

describe('locomotion: no knee pops', () => {
  it('the knees turn at most 15° per frame (450°/s at 30 fps) on a straight walk; it was 33.9° before Part IV', () => {
    for (const s of SIDES) {
      const m = maxStep(straight.frames, jointBone(skel, `shin.${s}`));
      expect(m.deg, `shin.${s} at frame ${m.frame}`).toBeLessThanOrEqual(15);
    }
  });

  it('the knees and ankles stay under 15° per frame through turns in place and a start step right after them', () => {
    // before the shared roll windows, the start step's whole heel-off (13°) happened in one frame: 19.5° at the knee
    for (const s of SIDES)
      for (const j of [`shin.${s}`, `foot.${s}`] as const) {
        const m = maxStep(turning.frames, jointBone(skel, j));
        expect(m.deg, `${j} at frame ${m.frame}`).toBeLessThanOrEqual(15);
      }
  });

  it('the pelvis height changes by at most 12 mm per frame (it came down 40 mm in one frame for a landing foot)', () => {
    for (const run of [straight, turning]) {
      const z = run.frames.map((fr) => worldTransforms(skel, fr.pose)[jointBone(skel, 'thigh.R')].t[2]);
      const worst = Math.max(...z.slice(1).map((v, i) => Math.abs(v - z[i])));
      expect(worst).toBeLessThanOrEqual(0.012);
    }
  });

  it('the walk is not a crouch: the planted knee bends on average less than 8° more than in the standing pose', () => {
    const standKnee = measureJoint(skel, worldTransforms(skel, neutralStance(skel, sp, { x: 0, y: 0, heading: 0 }).pose), axes.get('shin.L')!).flex;
    const flat: number[] = [];
    for (const fr of straight.frames) {
      const w = worldTransforms(skel, fr.pose);
      for (const s of SIDES) if (fr.feet[s].phase === 'flat') flat.push(measureJoint(skel, w, axes.get(`shin.${s}`)!).flex);
    }
    const mean = flat.reduce((a, b) => a + b, 0) / flat.length;
    expect(mean - standKnee).toBeLessThan(8);
  });
});

describe('locomotion: the foot schedule', () => {
  it('is continuous: sampled every 0.5 ms, a foot never moves more than 3 mm or turns more than 1° between samples', () => {
    // a phase boundary that jumps (a heel-off shadowed by the previous landing's roll released its whole pitch at
    // once: 44 mm) shows up as one large step between two samples 0.5 ms apart
    const dt = 0.0005;
    for (const run of [straight, turning])
      for (const s of SIDES) {
        let prev = footStateAt(run.plan, s, 0, offsets, pivots, 0, sp).xform;
        let worst = { mm: 0, deg: 0, t: 0 };
        for (let t = dt; t <= run.plan.duration; t += dt) {
          const x = footStateAt(run.plan, s, t, offsets, pivots, 0, sp).xform;
          const mm = dist(x.t, prev.t) * 1000;
          const deg = (qAngle(qMul(x.q, qConj(prev.q))) * 180) / Math.PI;
          if (mm > worst.mm || deg > worst.deg) worst = { mm: Math.max(mm, worst.mm), deg: Math.max(deg, worst.deg), t };
          prev = x;
        }
        expect(worst.mm, `${s} near ${worst.t.toFixed(3)} s`).toBeLessThan(3);
        expect(worst.deg, `${s} near ${worst.t.toFixed(3)} s`).toBeLessThan(1);
      }
  });

  it('a stance shorter than two rolls shares it: the heel-off never starts before the previous landing roll ends', () => {
    const own = turning.plan.steps.filter((x) => x.side === 'R');
    const start = own.findIndex((x) => x.kind === 'start');
    expect(start).toBeGreaterThan(0);
    const gap = own[start].lift - own[start - 1].land;
    expect(gap).toBeLessThan(2 * 0.18);
    // the foot is flat (or rolling) but never lifted before the shared midpoint
    const mid = own[start - 1].land + gap / 2;
    const x = footStateAt(turning.plan, 'R', mid - 1e-3, offsets, pivots, 0, sp);
    expect(x.phase === 'flat' || x.phase === 'heel-strike').toBe(true);
  });

  it('planted feet are reached: every leg on the ground is within 1 mm of its foot', () => {
    for (const run of [straight, turning]) for (const fr of run.frames) for (const s of SIDES) if (fr.feet[s].step === null) expect(fr.shortfall[s]).toBeLessThanOrEqual(0.001);
  });

  it('the pelvis drop window is a fixed planning constant (±0.1 s)', () => {
    expect(PELVIS_DROP_WINDOW).toBe(0.1);
  });
});

describe('locomotion: determinism', () => {
  it('synthesising the same plan twice gives bit-identical poses', () => {
    const again = walk({ x: -0.6, y: 0.4, heading: 0 }, { x: 0.294, y: -1.001, heading: 0 });
    expect(again.frames.length).toBe(straight.frames.length);
    for (let f = 0; f < again.frames.length; f++) {
      expect(again.frames[f].pose.root).toEqual(straight.frames[f].pose.root);
      expect(again.frames[f].pose.local).toEqual(straight.frames[f].pose.local);
    }
  });
});
