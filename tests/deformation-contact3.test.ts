/**
 * skin-contact 3.0.0 (Stage III Part V, H1) and the temporal probes.
 *
 * The fixture is two open tubes around the thighs of the MakeHuman fixture skeleton, each fully weighted to its
 * upperleg01 bone; turning both legs inward about the hips presses the tubes into each other by a growing depth, as
 * the inner thighs do while walking. The corrective must be continuous in that motion (its change halves when the
 * step halves), its change must stay bounded against the skin's own motion, it must not depend on which poses were
 * evaluated before, and it must reduce the intersection it is there to reduce.
 */
import fs from 'node:fs';
import path from 'node:path';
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
  type DeformationBody,
} from '../src/engines/deformation/index.js';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'motion', 'makehuman-rig.json');
const rig = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { bones: string[]; parents: number[]; rest: number[] };
const bi = (b: string): number => rig.bones.indexOf(b);
const headOf = (M: ArrayLike<number>, b: number): [number, number, number] => [M[b * 16 + 3], M[b * 16 + 7], M[b * 16 + 11]];

/** Open tubes of radius r around upperleg01 → lowerleg01 of both legs, plus one small head triangle. */
function thighBody(r = 0.1, rings = 14, around = 24): DeformationBody {
  const bind: number[] = [];
  const faces: number[][] = [];
  const labels: string[] = [];
  const index: number[] = [];
  for (const side of ['L', 'R']) {
    const b = bi(`upperleg01.${side}`);
    const h = headOf(rig.rest, b),
      k = headOf(rig.rest, bi(`lowerleg01.${side}`));
    const u = [k[0] - h[0], k[1] - h[1], k[2] - h[2]];
    const len = Math.hypot(u[0], u[1], u[2]);
    const a = [u[0] / len, u[1] / len, u[2] / len];
    // e1 ⟂ axis (from world Y), e2 = a × e1
    const y = [0, 1, 0];
    const d = y[0] * a[0] + y[1] * a[1] + y[2] * a[2];
    const e1n = [y[0] - d * a[0], y[1] - d * a[1], y[2] - d * a[2]];
    const l1 = Math.hypot(e1n[0], e1n[1], e1n[2]);
    const e1 = e1n.map((x) => x / l1);
    const e2 = [a[1] * e1[2] - a[2] * e1[1], a[2] * e1[0] - a[0] * e1[2], a[0] * e1[1] - a[1] * e1[0]];
    const v0 = bind.length / 3;
    for (let i = 0; i < rings; i++) {
      const t = 0.08 + (0.84 * i) / (rings - 1);
      for (let j = 0; j < around; j++) {
        const th = (2 * Math.PI * j) / around;
        const c = Math.cos(th) * r,
          s = Math.sin(th) * r;
        bind.push(h[0] + u[0] * t + e1[0] * c + e2[0] * s, h[1] + u[1] * t + e1[1] * c + e2[1] * s, h[2] + u[2] * t + e1[2] * c + e2[2] * s);
        labels.push(`upperleg01.${side}`);
        index.push(b);
      }
    }
    for (let i = 0; i < rings - 1; i++)
      for (let j = 0; j < around; j++) {
        const p = v0 + i * around + j,
          q = v0 + i * around + ((j + 1) % around);
        faces.push([p, q, q + around, p + around]);
      }
  }
  // one head triangle: never a tester, its correction is the head region's
  const hd = headOf(rig.rest, bi('head'));
  const v = bind.length / 3;
  bind.push(hd[0], hd[1], hd[2], hd[0] + 0.01, hd[1], hd[2], hd[0], hd[1], hd[2] + 0.01);
  faces.push([v, v + 1, v + 2]);
  labels.push('head', 'head', 'head');
  index.push(bi('head'), bi('head'), bi('head'));
  return {
    rig: { bones: rig.bones, parents: rig.parents, rest: Float64Array.from(rig.rest) },
    weights: { stride: 1, index: Int32Array.from(index), value: new Float64Array(index.length).fill(1) },
    bind: Float64Array.from(bind),
    faces,
    labels,
  };
}

/** Bone matrices with both legs turned inward about their hips by `deg` (world, row-major). */
function legsIn(deg: number): Float64Array {
  const M = Float64Array.from(rig.rest);
  for (const side of ['L', 'R'] as const) {
    const phi = ((side === 'L' ? 1 : -1) * deg * Math.PI) / 180;
    const c = Math.cos(phi),
      s = Math.sin(phi);
    // rotation about world Y through the hip: x' = x c + z s, z' = −x s + z c
    const R = [c, 0, s, 0, 1, 0, -s, 0, c];
    const h = headOf(rig.rest, bi(`upperleg01.${side}`));
    rig.bones.forEach((name, b) => {
      if (!new RegExp(`^(upperleg|lowerleg|foot|toe)[0-9a-z]*\\.${side}$`).test(name)) return;
      const o = b * 16;
      const old = Array.from(rig.rest.slice(o, o + 16));
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 3; col++) M[o + row * 4 + col] = R[row * 3] * old[col] + R[row * 3 + 1] * old[4 + col] + R[row * 3 + 2] * old[8 + col];
        const p = [old[3] - h[0], old[7] - h[1], old[11] - h[2]];
        M[o + row * 4 + 3] = h[row] + R[row * 3] * p[0] + R[row * 3 + 1] * p[1] + R[row * 3 + 2] * p[2];
      }
    });
  }
  return M;
}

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
    expect(Object.keys(CORRECTIVE_VERSIONS['skin-contact']).sort()).toEqual(['1.0.0', '2.0.0', '3.0.0']);
    expect(deformationConfig({}).correctives.map((c) => `${c.id}@${c.version}`)).toEqual(['tension-relax@2.0.0', 'skin-contact@2.0.0']);
    expect(correctiveSpecFromArg('skin-contact@3.0.0')).toEqual({ id: 'skin-contact', version: '3.0.0', enabled: true, options: {} });
    expect(correctiveSpecFromArg('skin-contact').version).toBe('2.0.0');
    expect(() => correctiveSpecFromArg('skin-contact@9.9.9')).toThrow(/has no version 9\.9\.9 \(registered: 1\.0\.0, 2\.0\.0, 3\.0\.0\)/);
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

  it('never moves the head (the Part V safe boundary), with either version', () => {
    const head = partMask(prepared, ['head']);
    for (const version of ['2.0.0', '3.0.0']) {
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
