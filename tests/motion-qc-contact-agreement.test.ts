/**
 * Motion QC measures a planted foot with the primitives of the production foot-contact metrics
 * (src/engines/character/contact-metrics.ts), and its numbers did not move: the formulas it had before are kept here and
 * compared, on random foot transforms and over whole tracks. Motion's world is z-up, the metrics' world is y-up.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureSkeleton } from './motion-fixture.js';
import { prng } from '../src/core/math.js';
import * as character from '../src/engines/character/index.js';
import { footSoles } from '../src/engines/motion/balance.js';
import { add, dist, qAxisAngle, xApply, type V3, type Xform } from '../src/engines/motion/math.js';
import { footLowestZ, footPivots, motionQc, pivotRule, plantDrift, plantSlide, type FootPivots, type PivotRule } from '../src/engines/motion/qc.js';
import { clonePose, jointBone, worldTransforms } from '../src/engines/motion/skeleton.js';
import { neutralStance, stanceParams } from '../src/engines/motion/stance.js';
import { MOTION_TRACK_SCHEMA, type FootPlant, type MotionTrack } from '../src/engines/motion/track.js';

vi.mock('../src/engines/character/index.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/engines/character/index.js')>();
  return { ...o, plannedError: vi.fn(o.plannedError), skateSeries: vi.fn(o.skateSeries), penetrationOf: vi.fn(o.penetrationOf) };
});
afterEach(() => vi.clearAllMocks());

// the formulas motion QC computed inline before it called the shared primitives
const loaded = (rule: PivotRule, pv: FootPivots): V3[] => (rule === 'heel' ? [pv.heel] : rule === 'ball' ? [pv.ball] : [pv.heel, pv.ball]);
function oldDrift(foot: Xform, plant: FootPlant, rule: PivotRule, pv: FootPivots): number {
  let d = Infinity;
  for (const p of loaded(rule, pv)) d = Math.min(d, dist(xApply(foot, p), xApply(plant.lock, p)));
  return d;
}
function oldSlide(prev: Xform, cur: Xform, rule: PivotRule, pv: FootPivots): number {
  let d = Infinity;
  for (const p of loaded(rule, pv)) {
    const a = xApply(prev, p);
    const b = xApply(cur, p);
    d = Math.min(d, Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  return d;
}
const oldDepth = (surface: number, lowestZ: number): number => surface - lowestZ;

const { skel, ground } = fixtureSkeleton();
const soles = footSoles(skel, ground);
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

describe('motion QC and the foot-contact metrics agree', () => {
  it('drift from the lock and slide per frame, for every pivot rule (1e-12 m)', () => {
    const rnd = prng(20261222);
    const span = (k: number) => (rnd() - 0.5) * k;
    const pose = (): Xform => ({ q: qAxisAngle([span(1), span(1), 0.4 + span(0.5)], span(2)), t: [span(4), span(4), span(0.4)] });
    for (const s of [soles, undefined])
      for (const side of ['L', 'R'] as const) {
        const pv = footPivots(skel, side, s);
        for (let i = 0; i < 200; i++) {
          const [a, b] = [pose(), pose()];
          const plant: FootPlant = { side, frames: [0, 1], lock: a, ground: 0 };
          for (const rule of ['heel', 'ball', 'either'] as const) {
            expect(Math.abs(plantDrift(b, plant, rule, pv) - oldDrift(b, plant, rule, pv))).toBeLessThanOrEqual(1e-12);
            expect(Math.abs(plantSlide(a, b, rule, pv) - oldSlide(a, b, rule, pv))).toBeLessThanOrEqual(1e-12);
          }
        }
      }
  });

  it('the measures of a whole track: a planted foot that slides, sinks and lifts', () => {
    const rnd = prng(7);
    const base = neutralStance(skel, stanceParams(skel, ground), { x: 0, y: 0, heading: 0 }, 0).pose;
    const frames = Array.from({ length: 40 }, () => {
      const p = clonePose(base);
      p.root = { q: p.root.q, t: add(p.root.t, [(rnd() - 0.5) * 0.02, (rnd() - 0.5) * 0.02, (rnd() - 0.5) * 0.03]) };
      return p;
    });
    const worlds = frames.map((p) => worldTransforms(skel, p));
    const plants: FootPlant[] = (['L', 'R'] as const).map((side) => ({
      side,
      frames: side === 'L' ? [0, 39] : [5, 30],
      lock: worlds[0][jointBone(skel, `foot.${side}`)],
      ground: side === 'L' ? 0 : 0.004,
      ...(side === 'R' ? { phases: { heel: [5, 8], flat: [9, 24], toe: [25, 30] } } : {}),
    })) as FootPlant[];
    const track: MotionTrack = {
      schema: MOTION_TRACK_SCHEMA,
      generator: 'test.synthetic@0.0.0',
      skeleton: { fingerprint: 'fixture', bones: skel.bones.length },
      fps: 30,
      frames,
      stages: [],
      plants,
      contacts: [],
      objects: [],
      attachments: [],
      notes: [],
    };
    const got = motionQc(skel, track, { soles }).measures;
    let slide = 0;
    let drift = 0;
    let depth = 0;
    for (const plant of plants) {
      const fb = jointBone(skel, `foot.${plant.side}`);
      const pv = footPivots(skel, plant.side, soles);
      for (let f = plant.frames[0]; f <= plant.frames[1]; f++) {
        const rule = pivotRule(plant, f);
        drift = Math.max(drift, oldDrift(worlds[f][fb], plant, rule, pv) * 1000);
        if (f > plant.frames[0]) slide = Math.max(slide, oldSlide(worlds[f - 1][fb], worlds[f][fb], rule, pv) * 1000);
      }
      for (let f = 0; f < frames.length; f++)
        depth = Math.max(depth, oldDepth(f >= plant.frames[0] && f <= plant.frames[1] ? plant.ground : 0, footLowestZ(skel, worlds[f], plant.side, soles)) * 1000);
    }
    expect(slide).toBeGreaterThan(5);
    expect(depth).toBeGreaterThan(2);
    expect(got['footSlide.maxMmPerFrame']).toBe(r4(slide));
    expect(got['footDrift.maxMm']).toBe(r4(drift));
    expect(got['footPenetration.maxMm']).toBe(r4(depth));
    // one definition: the numbers above came from the shared primitives, not from formulas of this engine's own
    for (const fn of [character.plannedError, character.skateSeries, character.penetrationOf]) expect(vi.mocked(fn)).toHaveBeenCalled();
  });
});
