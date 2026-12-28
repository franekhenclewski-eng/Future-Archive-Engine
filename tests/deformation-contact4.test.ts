/**
 * skin-contact 4.0.0 and 4.1.0 and tension-relax 3.0.0 (Stage III, H1 follow-up; global stage 4), and the H1 criterion
 * helpers.
 *
 * skin-contact 4.0.0 measures each vertex's depth behind the partner's skinned surface and pushes in a fixed number of
 * passes; 4.1.0 (experimental) is 4.0.0 with smoothed partner normals (`normalSweeps`); tension-relax 3.0.0 is 2.0.0
 * with a continuous projection count. They must be continuous in the pose, keep a bounded gain, hold no state and
 * (4.x) reduce the intersection they are there to reduce. That no version moves the head is tested where a partner can
 * reach it, in tests/deformation-head-boundary.test.ts. The H1 criterion (docs/deformation/TEMPORAL.md §10.1) is
 * checked on synthetic probe reports.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CONTACT4_VERSION,
  CONTACT41_MAX_NORMAL_SWEEPS,
  CONTACT41_VERSION,
  CORRECTIVE_VERSIONS,
  DEFAULT_CONTACT4,
  DEFAULT_CONTACT41,
  DEFAULT_TENSION_RELAX2,
  DEFAULT_TENSION_RELAX3,
  H1_CRITERION,
  TENSION_RELAX3_VERSION,
  bisectStep,
  closestPointOnTriangle,
  correctionAt,
  correctionGain,
  correctiveSpecFromArg,
  deformPose,
  deformTrack,
  deformationConfig,
  h1Step,
  h1StepVerdict,
  maxVertexDelta,
  prepareBody,
  resolvedOptions,
  selfIntersectingPairs,
  skinPose,
  subStepPath,
  tensionRelax2,
  tensionRelax3,
  trianglePenetrationDepth,
  type BisectReport,
  type CorrectionSample,
  type GainReport,
  type SubStepReport,
} from '../src/engines/deformation/index.js';
import { meshTopology } from '../src/engines/deformation/topology.js';
import { legsIn, thighBody } from './deformation-thigh-fixture.js';

const body = thighBody();
const prepared = prepareBody(body);
/** solved for every pose: these tests are about the solver, not about its correction over time */
const v4 = deformationConfig({ temporal: 'per-pose', correctives: [{ id: 'skin-contact', version: CONTACT4_VERSION }] });
const at = (deg: number): CorrectionSample => correctionAt(prepared, v4, legsIn(deg));

/**
 * Self-intersecting triangle pairs of the thigh fixture that are deeper than 0.01 mm. The two tubes mirror each other and
 * meet in a plane, so a part of the raw pairs only graze, and the last bit of a position decides whether they count: a
 * change of 1e-15 m in the bone translations moves the raw count at 7° between 42 → 5 and 56 → 16 (measured, with
 * skinning 1.0.0 and 2.0.0). The deeper pairs are the same for every such change.
 */
function deepPairs(X: ArrayLike<number>): number {
  const { tris } = prepared.topo;
  const corners = (t: number): [number, number, number] => [tris[t * 3] * 3, tris[t * 3 + 1] * 3, tris[t * 3 + 2] * 3];
  return selfIntersectingPairs(X, tris).filter(([a, b]) => trianglePenetrationDepth(X, corners(a), corners(b)) > 1e-5).length;
}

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

/**
 * The hinge of tests/deformation-temporal.test.ts: a sheet folding about y = −0.1 by up to 1.6 rad, the rows across
 * the hinge stretched as at a bending joint. As the fold grows, edges reach their projection limits one by one.
 */
function hingeFixture() {
  const n = 10;
  const rest: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) rest.push(i / n - 0.5, j / n - 0.5, 0);
  const faces: number[][] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      faces.push([a, a + 1, a + n + 2, a + n + 1]);
    }
  const nv = rest.length / 3;
  const topo = meshTopology(nv, faces);
  const labels = Array(nv).fill('pelvis.L');
  const frame = (t: number): { X: Float64Array; R: Float64Array } => {
    const X = Float64Array.from(rest);
    const R = new Float64Array(nv * 9);
    for (let v = 0; v < nv; v++) {
      const w = Math.min(1, Math.max(0, (rest[v * 3 + 1] + 0.1) / 0.2));
      const angle = 1.6 * t * w;
      const c = Math.cos(angle),
        si = Math.sin(angle);
      const yy = (rest[v * 3 + 1] + 0.1) * (1 + 3 * w * (1 - w) * 1.6 * t);
      X[v * 3 + 1] = -0.1 + c * yy;
      X[v * 3 + 2] = si * yy;
      R.set([1, 0, 0, 0, c, -si, 0, si, c], v * 9);
    }
    return { X, R };
  };
  return { topo, labels, rest, frame };
}

describe('tension-relax 3.0.0: a continuous projection count', () => {
  const h = hingeFixture();
  const sampler =
    (run: (X: Float64Array, R: Float64Array) => Float64Array) =>
    (t: number): CorrectionSample => {
      const f = h.frame(t);
      const out = run(f.X, f.R);
      return { skinned: f.X, correction: Float64Array.from(out, (x, i) => x - f.X[i]), maxCorrection: 0, correctives: [] };
    };
  const tr2 = sampler((X, R) => tensionRelax2(h.topo, h.rest, X, R, h.labels, DEFAULT_TENSION_RELAX2).positions);
  const tr3 = sampler((X, R) => tensionRelax3(h.topo, h.rest, X, R, h.labels, DEFAULT_TENSION_RELAX3).positions);

  it('removes the jump 2.0.0 has where an edge reaches its limit (regression)', () => {
    // measured on this fixture: 2.0.0 keeps a 0.50 mm step down to 6e-11 of the fold (its divisor counts edges outside
    // their limits, a count that steps by one); 3.0.0's change shrinks to 0 over the same 22 halvings
    const old = bisectStep(tr2, 0.647, 0.64725, 22, 1e-4);
    expect(old.verdict).toBe('jump');
    expect(old.rows[old.rows.length - 1].totalMm).toBeGreaterThan(0.3);
    const fixed = bisectStep(tr3, 0.647, 0.64725, 22, 1e-4);
    expect(fixed.verdict).toBe('continuous');
    expect(fixed.rows[fixed.rows.length - 1].totalMm).toBeLessThan(1e-3);
  });

  it('2.0.0, now run through tensionRelaxCore, gives the bits of the code before that refactor', () => {
    // SHA-256 of 2.0.0's positions over the hinge at t = 0.05 … 1 (11 of the 20 frames have active vertices), recorded
    // with a copy of tension-relax2.ts from 5db5f42, before tensionRelaxCore existed. The whole default stack was also
    // compared with the 5db5f42 code on the real rig exports (Round F, TEMPORAL.md §10.7): 303 poses per skinning mode
    // (16 bodies × 6 C10 poses, every third frame of the three e2e tracks), linear, dual-quaternion and hybrid, all identical.
    const hash = createHash('sha256');
    for (let i = 1; i <= 20; i++) {
      const f = h.frame(i / 20);
      const out = tensionRelax2(h.topo, h.rest, f.X, f.R, h.labels, DEFAULT_TENSION_RELAX2).positions;
      hash.update(Buffer.from(out.buffer, out.byteOffset, out.byteLength));
    }
    expect(hash.digest('hex').slice(0, 24)).toBe('6f717fe228a4e5fd068fcab6');
  });

  it('is registered as an explicit version; the default stack keeps 2.0.0; countSoftness must be positive', () => {
    expect(Object.keys(CORRECTIVE_VERSIONS['tension-relax']).sort()).toEqual(['1.0.0', '2.0.0', TENSION_RELAX3_VERSION]);
    expect(correctiveSpecFromArg('tension-relax@3.0.0').version).toBe('3.0.0');
    expect(DEFAULT_TENSION_RELAX3.countSoftness).toBeGreaterThan(0);
    const f = h.frame(0.5);
    expect(() => tensionRelax3(h.topo, h.rest, f.X, f.R, h.labels, { ...DEFAULT_TENSION_RELAX3, countSoftness: 0 })).toThrow(/countSoftness must be > 0/);
  });

  it('changes the correction less as the fold is sampled more finely, and repeats bit for bit', () => {
    const worst = (n: number): number => {
      let prev = tr3(0),
        w = 0;
      for (let i = 1; i <= n; i++) {
        const s = tr3(i / n);
        w = Math.max(w, maxVertexDelta(prev.correction, s.correction).max);
        prev = s;
      }
      return w;
    };
    expect(worst(128)).toBeLessThan(0.6 * worst(64));
    const a = tr3(0.8).correction,
      b = tr3(0.8).correction;
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true);
  });
});

describe('skin-contact 4.0.0', () => {
  it('is registered as an explicit version only, never in the default stack', () => {
    expect(Object.keys(CORRECTIVE_VERSIONS['skin-contact']).sort()).toEqual(['1.0.0', '2.0.0', '2.1.0', '3.0.0', '4.0.0', '4.1.0']);
    expect(deformationConfig({}).correctives.map((c) => `${c.id}@${c.version}`)).not.toContain('skin-contact@4.0.0');
    expect(correctiveSpecFromArg('skin-contact@4.0.0')).toEqual({ id: 'skin-contact', version: '4.0.0', enabled: true, options: {} });
    expect(DEFAULT_CONTACT4.fixedSegments).toEqual(['hand.L', 'hand.R']);
    const bad = deformationConfig({ correctives: [{ id: 'skin-contact', version: '4.0.0', options: { direction: 'sideways' } }] });
    expect(() => deformPose(prepared, bad, { name: 'x', boneMatrices: legsIn(8) })).toThrow(/direction must be/);
  });

  it('closest point on a triangle: face, edge and vertex regions', () => {
    const X = [0, 0, 0, 1, 0, 0, 0, 1, 0];
    const out = new Float64Array(3);
    const near = (p: number[], q: number[]) => p.forEach((x, i) => expect(x).toBeCloseTo(q[i], 12));
    expect(closestPointOnTriangle([0.2, 0.2, 0.5], X, 0, 3, 6, out)).toBeCloseTo(0.25, 12);
    near(Array.from(out), [0.2, 0.2, 0]);
    expect(closestPointOnTriangle([0.5, -1, 0], X, 0, 3, 6, out)).toBeCloseTo(1, 12);
    near(Array.from(out), [0.5, 0, 0]);
    expect(closestPointOnTriangle([2, -1, 0], X, 0, 3, 6, out)).toBeCloseTo(2, 12);
    near(Array.from(out), [1, 0, 0]);
  });

  it('presses the tubes apart and removes most of their intersection where they press in', () => {
    expect(at(0).maxCorrection).toBe(0);
    for (const [deg, most] of [
      [7, 0.25],
      [7.5, 0.25],
    ]) {
      const d = deformPose(prepared, v4, { name: 'in', boneMatrices: legsIn(deg) });
      const detail = d.correctives[0].detail as { pairsBefore: number; newFolds: number };
      // measured, deeper than 0.01 mm: 28 → 0 at 7°, 42 → 0 at 7.5° (2.0.0: 0 and 21)
      const before = deepPairs(skinPose(prepared, v4, legsIn(deg)).skinned);
      expect(detail.pairsBefore).toBeGreaterThan(30);
      expect(before).toBeGreaterThan(20);
      expect(deepPairs(d.positions)).toBeLessThan(most * before);
      expect(detail.newFolds).toBe(0);
      expect(d.maxCorrection).toBeGreaterThan(0.003);
    }
  });

  it('is continuous in the pose: halving the step halves the largest change', () => {
    const coarse = sweepWorst(4, 10, 12),
      fine = sweepWorst(4, 10, 24);
    expect(coarse).toBeGreaterThan(1e-3);
    // measured: 6.00 → 3.48 mm
    expect(fine / coarse).toBeLessThan(0.62);
  });

  it('keeps a bounded gain, a monotone path and no jump', () => {
    // measured: relative gain 1.69 against the skin at 8° (2.0.0: 7.81 on the same fixture), path over net 1.0
    const g = correctionGain(at, 8, 0.01);
    expect(g.maxChangeMm).toBeGreaterThan(0);
    expect(g.relativeGain).toBeLessThan(3);
    expect(subStepPath(at, 7, 9, 8).pathOverNet).toBeLessThan(1.5);
    expect(bisectStep(at, 7, 9, 12).verdict).toBe('continuous');
  });

  it('has no hidden state: a pose gives the same bits whatever was evaluated before', () => {
    const fwd = [6, 7.5, 9].map((d) => at(d).correction);
    const rev = [9, 7.5, 6].map((d) => at(d).correction).reverse();
    for (let i = 0; i < 3; i++) expect(Buffer.from(fwd[i].buffer).equals(Buffer.from(rev[i].buffer))).toBe(true);
    const again = correctionAt(prepareBody(thighBody()), v4, legsIn(7.5)).correction;
    expect(Buffer.from(again.buffer).equals(Buffer.from(fwd[1].buffer))).toBe(true);
  });

  it('deformTrack counts the pairs left on the corrected output', () => {
    const frames = [0, 7, 7.5].map((deg, i) => ({ name: `f${i}`, stage: 'in', boneMatrices: legsIn(deg) }));
    const r = deformTrack(prepared, v4, frames, { pairs: true, outputPairs: true });
    expect(r.outputPairs?.map((p) => p.frame)).toEqual([0, 1, 2]);
    expect(r.outputPairs?.every((p) => p.withinHand === 0)).toBe(true);
    // the corrected output keeps far fewer pairs than the skinned input of the same frame
    expect(r.outputPairs?.[2].count).toBeLessThan(0.25 * (r.pairs?.[2].count ?? 0));
    expect(r.outputPairsMean?.all).toBeCloseTo(((r.outputPairs ?? []).reduce((a, p) => a + p.count, 0) / 3) as number, 2);
  });
});

describe('skin-contact 4.1.0 (experimental: smoothed partner normals)', () => {
  const v41 = (options: Record<string, unknown> = {}) => deformationConfig({ correctives: [{ id: 'skin-contact', version: CONTACT41_VERSION, options }] });
  const at41 = (deg: number, options: Record<string, unknown> = {}): CorrectionSample => correctionAt(prepared, v41(options), legsIn(deg));
  /** SHA-256 (24 hex) of a config's positions on the thigh fixture with the legs in by 6, 7, 7.5, 8 and 9 degrees */
  const fixtureHash = (config: ReturnType<typeof deformationConfig>): string => {
    const h = createHash('sha256');
    for (const deg of [6, 7, 7.5, 8, 9]) {
      const p = deformPose(prepared, config, { name: 'in', boneMatrices: legsIn(deg) }).positions;
      h.update(Buffer.from(p.buffer, p.byteOffset, p.byteLength));
    }
    return h.digest('hex').slice(0, 24);
  };

  it('is registered as an explicit version only, never in the default stack: 4.0.0 plus normalSweeps (default 1)', () => {
    expect(CONTACT41_VERSION).toBe('4.1.0');
    expect(correctiveSpecFromArg('skin-contact@4.1.0')).toEqual({ id: 'skin-contact', version: '4.1.0', enabled: true, options: {} });
    expect(deformationConfig({}).correctives.map((c) => `${c.id}@${c.version}`)).not.toContain('skin-contact@4.1.0');
    expect(DEFAULT_CONTACT41).toEqual({ ...DEFAULT_CONTACT4, normalSweeps: 1 });
    expect('normalSweeps' in DEFAULT_CONTACT4).toBe(false);
  });

  it('with normalSweeps 0 gives 4.0.0 bit for bit (both pinned to the bits of the 4.0.0 code before 4.1.0 existed)', () => {
    // recorded with skin-contact 4.0.0 at f4f8f9c, before 4.1.0 was added to contact4.ts, on skinning 2.0.0 (with
    // skinning 1.0.0 it gives 8bba9bfaaf64c8ab065ac5a2: the positions differ by up to 6e-12 mm)
    expect(fixtureHash(v4)).toBe('49efc397e23d7246887d1cda');
    expect(fixtureHash(v41({ normalSweeps: 0 }))).toBe('49efc397e23d7246887d1cda');
    // one sweep (the default) changes the output; pinned so a later change to 4.1.0 is seen (skinning 1.0.0:
    // 8532f28be1d17ff4e23fd13c)
    expect(fixtureHash(v41())).toBe('77b4d38c02b5bcf8c4e7cc14');
  });

  it('refuses a normalSweeps that is not a whole number from 0 to 16, and 4.0.0 refuses the option', () => {
    const run = (options: Record<string, unknown>, version = CONTACT41_VERSION) =>
      deformPose(prepared, deformationConfig({ correctives: [{ id: 'skin-contact', version, options }] }), { name: 'x', boneMatrices: legsIn(7) });
    for (const n of [-1, 1.5, CONTACT41_MAX_NORMAL_SWEEPS + 1]) expect(() => run({ normalSweeps: n })).toThrow(/normalSweeps must be a whole number from 0 to 16/);
    expect(() => resolvedOptions({ id: 'skin-contact', version: '4.1.0', enabled: true, options: { normalSweeps: Number.NaN } })).toThrow(/must be a finite number/);
    expect(() => resolvedOptions({ id: 'skin-contact', version: '4.1.0', enabled: true, options: { normalSweeps: '2' } })).toThrow(/must be a finite number/);
    expect(() => run({ normalSweeps: 1 }, '4.0.0')).toThrow(/has no option "normalSweeps"/);
    expect(() => run({ direction: 'sideways' })).toThrow(/skin-contact 4\.1\.0: direction must be/);
    expect(run({ normalSweeps: CONTACT41_MAX_NORMAL_SWEEPS }).maxCorrection).toBeGreaterThan(0);
  });

  it('presses the tubes apart as 4.0.0 does', () => {
    for (const [deg, most] of [
      [7, 0.25],
      [7.5, 0.25],
    ]) {
      const d = deformPose(prepared, v41(), { name: 'in', boneMatrices: legsIn(deg) });
      const detail = d.correctives[0].detail as { pairsBefore: number; newFolds: number };
      // measured, deeper than 0.01 mm: 28 → 0 at 7°, 42 → 0 at 7.5° (as 4.0.0)
      const before = deepPairs(skinPose(prepared, v41(), legsIn(deg)).skinned);
      expect(detail.pairsBefore).toBeGreaterThan(30);
      expect(before).toBeGreaterThan(20);
      expect(deepPairs(d.positions)).toBeLessThan(most * before);
      expect(detail.newFolds).toBe(0);
    }
  });

  it('is continuous in the pose with a bounded gain', () => {
    const sweep = (n: number): number => {
      let prev = at41(4),
        worst = 0;
      for (let i = 1; i <= n; i++) {
        const s = at41(4 + (6 * i) / n);
        worst = Math.max(worst, maxVertexDelta(prev.correction, s.correction).max);
        prev = s;
      }
      return worst;
    };
    // measured: 6.08 → 3.07 mm; relative gain 1.67 at 8°; path over net 1.0
    const coarse = sweep(12);
    expect(coarse).toBeGreaterThan(1e-3);
    expect(sweep(24) / coarse).toBeLessThan(0.62);
    expect(correctionGain((t) => at41(t), 8, 0.01).relativeGain).toBeLessThan(3);
    expect(bisectStep((t) => at41(t), 7, 9, 12).verdict).toBe('continuous');
  });

  it('has no hidden state: order independence, repetition and a fresh preparation give the same bits', () => {
    for (const options of [{}, { normalSweeps: 2 }]) {
      const fwd = [6, 7.5, 9].map((d) => at41(d, options).correction);
      const rev = [9, 7.5, 6].map((d) => at41(d, options).correction).reverse();
      for (let i = 0; i < 3; i++) expect(Buffer.from(fwd[i].buffer).equals(Buffer.from(rev[i].buffer))).toBe(true);
      const again = correctionAt(prepareBody(thighBody()), v41(options), legsIn(7.5)).correction;
      expect(Buffer.from(again.buffer).equals(Buffer.from(fwd[1].buffer))).toBe(true);
    }
  });
});

describe('the H1 criterion (TEMPORAL.md §10.1)', () => {
  const bisect = (verdict: 'continuous' | 'jump'): BisectReport => ({ rows: [], final: { t0: 0.5, t1: 0.5 }, verdict });
  const sub = (per: number[], skin: number[], pathOverNet: number): SubStepReport => ({
    k: per.length,
    perSubStepMm: per,
    skinPerSubStepMm: skin,
    netMm: 0,
    pathMm: 0,
    pathVertex: 0,
    pathVertexNetMm: 0,
    pathOverNet,
  });
  const gain = (relativeGain: number): GainReport => ({ t: 0.5, delta: 1e-3, maxChangeMm: 0, vertex: 0, skinMotionMm: 0, relativeGain, maxLocalGain: 2, localVertex: 0 });
  const even = Array(16).fill(1);

  it('passes a continuous, even, monotone step that moves slower than the skin', () => {
    const v = h1StepVerdict(bisect('continuous'), sub(even, Array(16).fill(2), 1.1), gain(0.5));
    expect(v).toMatchObject({ continuous: true, share: 0.0625, subStepRatio: 0.5, failed: [], pass: true, maxLocalGain: 2 });
  });

  it('names every part that fails', () => {
    const spike = [...Array(15).fill(0.1), 10];
    const v = h1StepVerdict(bisect('jump'), sub(spike, Array(16).fill(1), 3), gain(1.5));
    expect(v.failed).toEqual(['continuity', 'share', 'pathOverNet', 'subStepRatio', 'relativeGain']);
    expect(v.pass).toBe(false);
    expect(v.share).toBeCloseTo(10 / 11.5, 4);
    expect(v.subStepRatio).toBe(10);
  });

  it('h1Step runs the three probes: a smooth field passes, a jump fails continuity', () => {
    const field =
      (f: (t: number) => number) =>
      (t: number): CorrectionSample => ({
        skinned: Float64Array.from([t * 0.01, 0, 0]),
        correction: Float64Array.from([f(t), 0, 0]),
        maxCorrection: Math.abs(f(t)),
        correctives: [],
      });
    const smooth = h1Step(field((t) => 0.004 * t));
    expect(smooth.verdict.pass).toBe(true);
    expect(smooth.substep.k).toBe(H1_CRITERION.subSteps);
    const jump = h1Step(field((t) => (t < 0.3 ? 0 : 0.002)));
    expect(jump.verdict.failed).toContain('continuity');
  });
});
