/**
 * skin-contact 3.0.0 (Stage III Part V, H1) and the temporal probes.
 *
 * The fixture is two open tubes around the thighs of the MakeHuman fixture skeleton, each fully weighted to its
 * upperleg01 bone; turning both legs inward about the hips presses the tubes into each other by a growing depth, as
 * the inner thighs do while walking. The corrective must be continuous in that motion (its change halves when the
 * step halves), its change must stay bounded against the skin's own motion, it must not depend on which poses were
 * evaluated before, and it must reduce the intersection it is there to reduce.
 */
import { describe, expect, it } from 'vitest';
import {
  CONTACT3_VERSION,
  CORRECTIVE_VERSIONS,
  bisectStep,
  correctionAt,
  correctionGain,
  correctiveSpecFromArg,
  deformPose,
  deformTrack,
  deformationConfig,
  maxVertexDelta,
  partMask,
  prepareBody,
  regionCorrection,
  subStepPath,
  type CorrectionSample,
} from '../src/engines/deformation/index.js';
import { legsIn, thighBody } from './deformation-thigh-fixture.js';

const body = thighBody();
const prepared = prepareBody(body);
const v3 = deformationConfig({ correctives: [{ id: 'skin-contact', version: CONTACT3_VERSION }] });
const at = (deg: number): CorrectionSample => correctionAt(prepared, v3, legsIn(deg));

/** Largest per-step correction change of a sweep of n steps over [a, b] degrees. */
function sweepWorst(a: number, b: number, n: number): number {
  let prev = at(a),
    worst = 0;
  for (let i = 1; i <= n; i++) {
    const s = at(a + ((b - a) * i) / n);
    worst = Math.max(worst, maxVertexDelta(prev.correction, s.correction).max);
    prev = s;
  }
  return worst;
}

describe('skin-contact 3.0.0 (H1)', () => {
  it('is registered as an explicit version only; the default stack keeps 2.0.0', () => {
    expect(Object.keys(CORRECTIVE_VERSIONS['skin-contact']).sort()).toEqual(['1.0.0', '2.0.0', '3.0.0', '4.0.0']);
    expect(deformationConfig({}).correctives.map((c) => `${c.id}@${c.version}`)).toEqual(['tension-relax@2.0.0', 'skin-contact@2.0.0']);
    expect(correctiveSpecFromArg('skin-contact@3.0.0')).toEqual({ id: 'skin-contact', version: '3.0.0', enabled: true, options: {} });
    expect(correctiveSpecFromArg('skin-contact').version).toBe('2.0.0');
    expect(() => correctiveSpecFromArg('skin-contact@9.9.9')).toThrow(/has no version 9\.9\.9 \(registered: 1\.0\.0, 2\.0\.0, 3\.0\.0, 4\.0\.0\)/);
    expect(() => correctiveSpecFromArg('nope@1.0.0')).toThrow(/unknown corrective "nope"/);
    expect(() => deformationConfig({ correctives: [{ id: 'skin-contact', version: '3.0.0', options: { passes: 'two' } }] })).toThrow();
  });

  it('presses the tubes into each other in the fixture, and reduces the intersection', () => {
    const before = at(0);
    expect(before.maxCorrection).toBe(0);
    const d = deformPose(prepared, v3, { name: 'in', boneMatrices: legsIn(9) });
    const detail = d.correctives[0].detail as { pairsBefore: number; pairsAfter: number; skipped: string[]; newFolds: number };
    expect(detail.pairsBefore).toBeGreaterThan(20);
    expect(detail.pairsAfter).toBeLessThan(detail.pairsBefore);
    expect(detail.newFolds).toBe(0);
    // the segments without skin are reported, not silently run
    expect(detail.skipped).toEqual(expect.arrayContaining(['shin.L', 'torso', 'upperarm.L']));
    expect(d.maxCorrection).toBeGreaterThan(0.002);
  });

  it('is continuous in the pose: halving the step halves the largest change', () => {
    const coarse = sweepWorst(4, 10, 12),
      fine = sweepWorst(4, 10, 24);
    expect(coarse).toBeGreaterThan(1e-4);
    expect(fine / coarse).toBeLessThan(0.62);
  });

  it('keeps a bounded gain against the skin and a monotone path (no oscillation)', () => {
    const g = correctionGain(at, 8, 0.01);
    expect(g.maxChangeMm).toBeGreaterThan(0);
    expect(g.relativeGain).toBeLessThan(3);
    const p = subStepPath(at, 7, 9, 8);
    expect(p.pathOverNet).toBeLessThan(1.5);
    const b = bisectStep(at, 7, 9, 12);
    expect(b.verdict).toBe('continuous');
  });

  it('has no hidden state: a pose gives the same bits whatever was evaluated before', () => {
    const fwd = [5, 7, 9].map((d) => at(d).correction);
    const rev = [9, 7, 5].map((d) => at(d).correction).reverse();
    for (let i = 0; i < 3; i++) expect(Buffer.from(fwd[i].buffer).equals(Buffer.from(rev[i].buffer))).toBe(true);
    // a fresh preparation of the same body gives the same bits too
    const again = correctionAt(prepareBody(thighBody()), v3, legsIn(7)).correction;
    expect(Buffer.from(again.buffer).equals(Buffer.from(fwd[1].buffer))).toBe(true);
  });

  it('never moves the head (the Part V safe boundary), with any version', () => {
    const head = partMask(prepared, ['head']);
    for (const version of ['2.0.0', '3.0.0', '4.0.0']) {
      const cfg = deformationConfig({ correctives: [{ id: 'skin-contact', version }] });
      for (const deg of [0, 6, 10]) expect(regionCorrection(correctionAt(prepared, cfg, legsIn(deg)).correction, head).max).toBe(0);
    }
  });
});

describe('temporal probes', () => {
  /** A fake correction field: vertex 0 follows f(t), vertex 1 is the skin moving linearly. */
  const field =
    (f: (t: number) => number) =>
    (t: number): CorrectionSample => ({
      skinned: Float64Array.from([t * 0.01, 0, 0, 0, 0, 0]),
      correction: Float64Array.from([f(t), 0, 0, 0, 0, 0]),
      maxCorrection: Math.abs(f(t)),
      correctives: [],
    });

  it('bisection tells a steep ramp from a jump', () => {
    expect(
      bisectStep(
        field((t) => 0.01 * Math.tanh((t - 0.3) * 50)),
        0,
        1,
        20,
      ).verdict,
    ).toBe('continuous');
    const jump = bisectStep(
      field((t) => (t < 0.3 ? 0 : 0.005)),
      0,
      1,
      20,
    );
    expect(jump.verdict).toBe('jump');
    expect(jump.final.t0).toBeLessThan(0.3);
    expect(jump.final.t1).toBeGreaterThanOrEqual(0.3);
    expect(jump.rows[jump.rows.length - 1].totalMm).toBeCloseTo(5, 6);
    expect(() =>
      bisectStep(
        field((t) => t),
        1,
        0,
        4,
      ),
    ).toThrow(/empty interval/);
    expect(() =>
      bisectStep(
        field((t) => t),
        0,
        1,
        0,
      ),
    ).toThrow(/positive integer/);
  });

  it('sub-step path: 1 for a monotone correction, ≫ 1 for an oscillating one', () => {
    expect(
      subStepPath(
        field((t) => 0.004 * t),
        0,
        1,
        16,
      ).pathOverNet,
    ).toBeCloseTo(1, 6);
    const osc = subStepPath(
      field((t) => 0.004 * t + 0.002 * Math.sin(8 * Math.PI * t)),
      0,
      1,
      32,
    );
    expect(osc.pathOverNet).toBeGreaterThan(3);
    expect(() =>
      subStepPath(
        field((t) => t),
        0,
        1,
        0,
      ),
    ).toThrow(/positive integer/);
  });

  it('gain: change over skin motion', () => {
    const g = correctionGain(
      field((t) => 0.05 * t),
      0.5,
      0.01,
    );
    expect(g.relativeGain).toBeCloseTo(5, 3);
    expect(g.maxLocalGain).toBeCloseTo(5, 3);
    expect(() =>
      correctionGain(
        field((t) => t),
        0,
        0,
      ),
    ).toThrow(/positive/);
  });

  it('deformTrack: per-step change, trajectories, regions and pair history; repeatable', () => {
    const frames = [0, 3, 6, 9, 6, 3].map((deg, i) => ({ name: `f${i}`, stage: i < 4 ? 'in' : 'out', boneMatrices: legsIn(deg) }));
    const run = () => deformTrack(prepared, v3, frames, { watch: [5], regions: { head: partMask(prepared, ['head']) }, pairs: true });
    const r = run();
    expect(r.steps.length).toBe(5);
    expect(r.summary.frames).toBe(6);
    expect(r.trajectories['5'].length).toBe(6);
    expect(r.regions.head.maxCorrectionMm).toBe(0);
    expect(r.pairs?.length).toBe(6);
    // at rest a few touching (zero-depth) pairs flip with rounding; pressing in adds many deep ones
    expect(r.pairs?.[3].count).toBeGreaterThan((r.pairs?.[0].count ?? 0) + 50);
    // a coarse step: pairs appear already crossing (depth > 0); bisection, not this history, tests continuity
    expect(r.pairs?.[3].maxEnterDepthMm).toBeGreaterThan(0.5);
    expect(r.contact.length).toBe(6);
    const again = run();
    expect(again.steps).toEqual(r.steps);
    expect(again.pairs).toEqual(r.pairs);
    expect(again.trajectories).toEqual(r.trajectories);
  });
});
