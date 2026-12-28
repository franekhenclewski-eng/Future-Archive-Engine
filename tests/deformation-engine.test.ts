/**
 * Deformation engine (Stage III Part III, global stage 4): modes and isolation, skinning, kinematics, RBF, triangle
 * intersection, correctives and fingerprints on small synthetic rigs and meshes (no Blender, no output/ needed). Tests
 * that need a rig export of a generated body are in tests/deformation-c10.test.ts and are skipped where none exists
 * (CI).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import {
  CONTACT_ID,
  CONTACT2_VERSION,
  CONTACT_VERSION,
  DEFAULT_CONTACT,
  DEFAULT_TENSION_RELAX,
  TENSION_RELAX2_VERSION,
  TENSION_RELAX_ID,
  boneDualQuaternions,
  bodyIdentity,
  c10Topology,
  contactKind,
  diagnoseC10Pose,
  cholesky,
  configFingerprint,
  deformMatrices,
  deformationConfig,
  evalRbf,
  evaluatePoseSpace,
  faceRotations,
  fitRbf,
  localBases,
  manifest,
  measureC10Pose,
  modelFingerprints,
  meshTopology,
  nearestCenterDistance,
  poseFromBases,
  poseSpaceModelFromJson,
  poseSpaceModelToJson,
  prepareBody,
  deformPose,
  quatExp,
  quatLog,
  resolveContacts,
  resolveDeformationMode,
  runDeformation,
  selfIntersectingPairs,
  setBasisRotation,
  restBases,
  skinDualQuaternion,
  skinLinear,
  tensionRelax,
  trainPoseSpace,
  trianglesIntersect,
  vertexRotations,
  RIG_EXPORT_SCHEMA,
  type PoseSpaceModel,
  type RigExport,
  type SkinRig,
  type SkinWeights,
} from '../src/engines/deformation/index.js';
import { jumpProbe, patchVolume, seededRandom, subdivideBody } from '../src/engines/deformation/experiments.js';
import { mat4FromQuat, nearestRotationQuat } from '../src/engines/deformation/math.js';
import { ENGINES } from '../src/pipeline/engines.js';

const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Two bones along +Y: `a` at the origin, `b` (child) from y = 1. */
function twoBoneRig(): SkinRig {
  const rest = new Float64Array(32);
  rest.set(I4, 0);
  rest.set([1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1], 16);
  return { bones: ['a', 'b'], parents: [-1, 0], rest };
}

/** Pose where `b` is turned by `angle` about +Z at its head (y = 1). */
function bentPose(rig: SkinRig, angle: number): Float64Array {
  const bases = restBases(rig);
  setBasisRotation(bases, 1, [0, 0, angle]);
  return poseFromBases(rig, bases);
}

function weights(rows: Array<Array<[number, number]>>): SkinWeights {
  const stride = Math.max(...rows.map((r) => r.length));
  const index = new Int32Array(rows.length * stride).fill(-1);
  const value = new Float64Array(rows.length * stride);
  rows.forEach((r, v) =>
    r.forEach(([b, w], k) => {
      index[v * stride + k] = b;
      value[v * stride + k] = w;
    }),
  );
  return { stride, index, value };
}

describe('deformation engine: modes and isolation', () => {
  it('is registered, opt-in and depends on no other engine', () => {
    expect(ENGINES.map((m) => m.id)).toContain('deformation');
    expect(manifest.required).toBe(false);
    expect(manifest.dependsOn).toEqual({});
    expect(fs.existsSync(manifest.docs)).toBe(true);
  });

  it('is disabled by default and refuses production use', () => {
    expect(resolveDeformationMode({ env: {} })).toMatchObject({ mode: 'disabled', runs: false, writes: false, feedsRenderer: false });
    expect(resolveDeformationMode({ env: { FAE_DEFORMATION: 'validation' } })).toMatchObject({ mode: 'validation', source: 'environment', runs: true, feedsRenderer: false });
    expect(() => resolveDeformationMode({ requested: 'fast' })).toThrow(/unknown mode/);
    expect(() => resolveDeformationMode({ env: { FAE_DEFORMATION: 'production-opt-in' } })).toThrow(/environment/);
    expect(() => resolveDeformationMode({ requested: 'production-opt-in', projectId: 'some-film' })).toThrow(/opt-in/);
    expect(() => resolveDeformationMode({ requested: 'production-opt-in', projectId: 'some-film', projectOptIn: true })).toThrow(/Part VI/);
    for (const id of PROTECTED_PRODUCTIONS) {
      expect(() => resolveDeformationMode({ requested: 'validation', projectId: id }), id).toThrow(/protected production/);
      expect(resolveDeformationMode({ projectId: id, env: {} }).mode).toBe('disabled');
    }
  });

  it('no production code reaches the deformation engine, and it reaches no other engine', () => {
    const offenders: string[] = [];
    const walk = (dir: string, pattern: RegExp) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) walk(f, pattern);
        else if (/\.(ts|mts|py)$/.test(e.name) && pattern.test(fs.readFileSync(f, 'utf8'))) offenders.push(path.relative(process.cwd(), f));
      }
    };
    for (const dir of ['src/pipeline', 'src/core', 'src/lib', 'src/engines/render', 'src/engines/cycles', 'src/engines/character', 'src/engines/physics', 'src/engines/audio', 'src/engines/story'])
      if (fs.existsSync(dir)) walk(dir, /engines\/deformation|deformPose|runDeformation|resolveDeformationMode/);
    expect(offenders.filter((f) => f !== path.join('src', 'pipeline', 'engines.ts'))).toEqual([]);
    expect(fs.readFileSync('src/pipeline/engines.ts', 'utf8')).not.toMatch(/deformPose|runDeformation/);
    // every CLI module, command modules in src/cli/commands/ included: only the deformation CLI runs the engine
    offenders.length = 0;
    walk('src/cli', /runDeformation|engines\/deformation\/index/);
    expect(offenders).toEqual([path.join('src', 'cli', 'deformation.ts')]);
    // the engine itself imports no other engine (its Python tool uses the character generator's own functions)
    offenders.length = 0;
    walk('src/engines/deformation', /from '\.\.\/\.\.\/engines\/|from '\.\.\/(physics|character|cycles|render)\//);
    expect(offenders).toEqual([]);
  });
});

describe('deformation engine: skinning', () => {
  it('LBS and DQS agree on rigid influences and differ as expected on a blended bend', () => {
    const rig = twoBoneRig();
    const pose = bentPose(rig, Math.PI / 2);
    const bind = Float64Array.from([0, 0.5, 0, 0, 1.5, 0, 0.2, 1, 0]);
    const w = weights([
      [[0, 1]],
      [[1, 1]],
      [
        [0, 0.5],
        [1, 0.5],
      ],
    ]);
    const lbs = skinLinear(bind, w, deformMatrices(rig, pose));
    const dqs = skinDualQuaternion(bind, w, boneDualQuaternions(rig, pose));
    // rigid: same for both; the child-bone vertex turns 90° about (0, 1, 0)
    for (const X of [lbs, dqs]) {
      expect(X[0]).toBeCloseTo(0, 12);
      expect(X[1]).toBeCloseTo(0.5, 12);
      expect(X[3]).toBeCloseTo(-0.5, 12);
      expect(X[4]).toBeCloseTo(1, 12);
    }
    // blended: LBS averages the two transforms (shortens the radius), DQS keeps it (no candy-wrapper collapse)
    const r = (X: Float64Array) => Math.hypot(X[6], X[7] - 1);
    expect(r(lbs)).toBeCloseTo(0.2 * Math.SQRT1_2, 9);
    expect(r(dqs)).toBeCloseTo(0.2, 9);
  });

  it('normalises weights that do not sum to one, as Blender does', () => {
    const rig = twoBoneRig();
    const pose = bentPose(rig, 0.7);
    const bind = Float64Array.from([0, 2, 0]);
    const a = skinLinear(bind, weights([[[1, 0.5]]]), deformMatrices(rig, pose));
    const b = skinLinear(bind, weights([[[1, 1]]]), deformMatrices(rig, pose));
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('vertex rotations are the blended skinning rotation', () => {
    const rig = twoBoneRig();
    const pose = bentPose(rig, Math.PI / 2);
    const R = vertexRotations(weights([[[1, 1]], [[0, 1]]]), boneDualQuaternions(rig, pose), 2);
    expect(Array.from(R.subarray(0, 9)).map((x) => +x.toFixed(9) + 0)).toEqual([0, -1, 0, 1, 0, 0, 0, 0, 1]);
    expect(Array.from(R.subarray(9, 18)).map((x) => +x.toFixed(9) + 0)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });

  it('a vertex DQS leaves at its bind position (weights summing to at most 1e-4) keeps the identity rotation (review of PR #1)', () => {
    const rig = twoBoneRig();
    const pose = bentPose(rig, Math.PI / 2);
    const bones = boneDualQuaternions(rig, pose);
    const w = weights([[[1, 0.00001]], [[1, 0.0001]], [[1, 0.00011]]]);
    const bind = Float64Array.from([0, 2, 0, 0, 2, 0, 0, 2, 0]);
    const dqs = skinDualQuaternion(bind, w, bones);
    const R = vertexRotations(w, bones, 3);
    const rows = (v: number) => Array.from(R.subarray(9 * v, 9 * v + 9)).map((x) => +x.toFixed(9) + 0);
    for (const v of [0, 1]) {
      expect(Array.from(dqs.subarray(3 * v, 3 * v + 3))).toEqual([0, 2, 0]);
      expect(rows(v)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    }
    // just above the limit DQS moves the vertex with the bone, and the rotation is the bone's
    expect(rows(2)).toEqual([0, -1, 0, 1, 0, 0, 0, 0, 1]);
  });

  it('the quaternion conversion round-trips rotations, and a bone scaled along its axes keeps its rotation', () => {
    for (const v of [
      [0.3, -0.2, 0.9],
      [2.5, 0.1, -0.4],
      [0, 3.1, 0],
    ]) {
      const m = mat4FromQuat(quatExp(v));
      const back = mat4FromQuat(nearestRotationQuat(m));
      for (let i = 0; i < 16; i++) expect(back[i]).toBeCloseTo(m[i], 12);
      // columns scaled: a bone with a scale along its own axes still turns by its rotation, its Y axis (the bone's
      // direction) included
      const scaled = Float64Array.from(m, (x, i) => x * [1.01, 2, 0.5, 1][i % 4]);
      const kept = mat4FromQuat(nearestRotationQuat(scaled));
      for (let i = 0; i < 16; i++) expect(kept[i]).toBeCloseTo(m[i], 12);
      // a block that is skewed as well still gives a rotation, close to the one it was made from
      const skew = Float64Array.from(m);
      skew[0] *= 1.01;
      const o = mat4FromQuat(nearestRotationQuat(skew));
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) expect(o[i * 4] * o[j * 4] + o[i * 4 + 1] * o[j * 4 + 1] + o[i * 4 + 2] * o[j * 4 + 2]).toBeCloseTo(i === j ? 1 : 0, 12);
      for (let i = 0; i < 16; i++) expect(Math.abs(o[i] - m[i])).toBeLessThan(0.01);
    }
  });
});

describe('deformation engine: kinematics and RBF', () => {
  it('joint patch volume is unchanged by a rigid motion of patch and joint, and drops when the patch collapses', () => {
    // a closed tetrahedron (outward faces) about a "joint" at its centroid: volume 1/6
    const X = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    const tris = Int32Array.from([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]);
    const at = (x: number, y: number, z: number) => Float64Array.from([1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1]);
    const v0 = patchVolume(X, tris, at(0.25, 0.25, 0.25), 0);
    expect(v0).toBeCloseTo(1 / 6, 12);
    // rotate 90° about z and translate, joint with it
    const R = (p: number[]) => [-p[1] + 2, p[0] - 1, p[2] + 0.5];
    const Y: number[] = [];
    for (let v = 0; v < 4; v++) Y.push(...R(X.slice(v * 3, v * 3 + 3)));
    const c = R([0.25, 0.25, 0.25]);
    const M = Float64Array.from([0, -1, 0, c[0], 1, 0, 0, c[1], 0, 0, 1, c[2], 0, 0, 0, 1]);
    expect(patchVolume(Y, tris, M, 0)).toBeCloseTo(v0, 12);
    // squash the apex halfway down: the volume halves
    const S = [...X];
    S[11] = 0.5;
    expect(patchVolume(S, tris, at(0.25, 0.25, 0.25), 0)).toBeCloseTo(v0 / 2, 12);
  });

  it('subdivision for the density benchmark keeps the shape and normalised weights', () => {
    const rig = twoBoneRig();
    const body = {
      rig,
      weights: weights([
        [[0, 1]],
        [[0, 1]],
        [[1, 1]],
        [
          [1, 0.5],
          [0, 0.5],
        ],
      ]),
      bind: Float64Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      faces: [[0, 1, 2, 3]],
      labels: ['a', 'a', 'b', 'b'],
    };
    const d = subdivideBody(body);
    expect(d.bind.length / 3).toBe(9);
    expect(d.faces).toHaveLength(4);
    expect(Array.from(d.bind.slice(0, 12))).toEqual(Array.from(body.bind));
    for (let v = 0; v < 9; v++) {
      let sum = 0;
      for (let k = 0; k < d.weights.stride; k++) sum += d.weights.value[v * d.weights.stride + k];
      expect(sum).toBeCloseTo(1, 12);
      expect(d.bind[v * 3 + 2]).toBe(0);
    }
    // the centroid is the mean of the corners, its label its largest weight's bone
    expect(Array.from(d.bind.slice(d.faces[0][2] * 3, d.faces[0][2] * 3 + 3))).toEqual([0.5, 0.5, 0]);
    expect(subdivideBody(d).faces).toHaveLength(16);
  });

  it('randomized temporal sequences are reproducible from their seed', () => {
    const draw = (seed: number) => {
      const r = seededRandom(seed);
      return Array.from({ length: 8 }, () => r());
    };
    expect(draw(1)).toEqual(draw(1));
    expect(draw(2)).not.toEqual(draw(1));
    for (const x of draw(7)) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('forward kinematics inverts exactly', () => {
    const rig = twoBoneRig();
    const bases = restBases(rig);
    setBasisRotation(bases, 0, [0.2, -0.4, 0.1]);
    setBasisRotation(bases, 1, [1.1, 0.3, -0.7]);
    bases[1 * 16 + 3] = 0.05;
    const pose = poseFromBases(rig, bases);
    const back = localBases(rig, pose);
    for (let i = 0; i < bases.length; i++) expect(back[i]).toBeCloseTo(bases[i], 12);
    expect(quatLog(quatExp([0.3, -0.2, 0.1])).map((x) => +x.toFixed(12))).toEqual([0.3, -0.2, 0.1]);
  });

  it('RBF interpolates its centres, fades to zero far away and is deterministic', () => {
    const centers = Float64Array.from([0, 0, 1, 0, 0, 1, 1, 1]);
    const values = Float64Array.from([0, 0, 1, 2, -1, 0.5, 3, 3]);
    const m = fitRbf(centers, 2, values, 2, { radius: 0.8, regularization: 1e-12 });
    for (let i = 0; i < 4; i++) {
      const y = evalRbf(m, [centers[i * 2], centers[i * 2 + 1]]);
      expect(y[0]).toBeCloseTo(values[i * 2], 8);
      expect(y[1]).toBeCloseTo(values[i * 2 + 1], 8);
    }
    expect(Math.abs(evalRbf(m, [10, 10])[0])).toBeLessThan(1e-12);
    expect(nearestCenterDistance(m, [2, 1])).toBeCloseTo(1, 12);
    expect(Array.from(fitRbf(centers, 2, values, 2, { radius: 0.8, regularization: 1e-12 }).weights)).toEqual(Array.from(m.weights));
    expect(() => cholesky(Float64Array.from([1, 2, 2, 1]), 2)).toThrow(/positive definite/);
  });
});

/** a stack a sheet of hip skin can carry: the default one also works at the shoulder and the thumb, and refuses a body without them */
const SHEET_STACK = [
  { id: TENSION_RELAX_ID, version: TENSION_RELAX2_VERSION, options: {} },
  { id: CONTACT_ID, version: CONTACT2_VERSION, options: {} },
];

/** A flat grid of n × n quads in the plane z = z0, normals along `up` (+Z when true). */
function sheet(n: number, z0: number, up: boolean, offset: number): { X: number[]; faces: number[][] } {
  const X: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) X.push(i / n - 0.5, j / n - 0.5, z0);
  const faces: number[][] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = offset + j * (n + 1) + i;
      const q = [a, a + 1, a + n + 2, a + n + 1];
      faces.push(up ? q : [...q].reverse());
    }
  return { X, faces };
}

describe('deformation engine: geometry and correctives', () => {
  it('triangle intersection follows the C10 conventions', () => {
    const X = Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0.2, 0.2, -0.5, 0.2, 0.2, 0.5, 0.8, 0.8, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(trianglesIntersect(X, 0, 3, 6, 9, 12, 15)).toBe(true);
    expect(trianglesIntersect(X, 0, 3, 6, 18, 21, 24)).toBe(false); // coplanar
    const tris = Int32Array.from([0, 1, 2, 3, 4, 5]);
    expect(selfIntersectingPairs(X, tris)).toEqual([[0, 1]]);
    expect(selfIntersectingPairs(X, tris, Uint8Array.from([0, 0]))).toEqual([]);
    expect(selfIntersectingPairs(X, tris, Uint8Array.from([0, 1]))).toEqual([[0, 1]]);
  });

  it('C10 diagnosis attributes new pairs to bones and kinds of contact and finds the extreme edges', () => {
    expect(contactKind('finger1-2.R', 'metacarpal1.R')).toBe('hand/hand');
    expect(contactKind('upperarm02.L', 'spine02')).toBe('arm/torso');
    expect(contactKind('upperleg01.R', 'finger5-2.R')).toBe('hand/leg');
    expect(contactKind('spine05', 'upperleg01.L')).toBe('leg/pelvis/torso');
    expect(contactKind('head', 'upperarm01.R')).toBe('other');
    // an upper-arm triangle stretched along x, and a ribcage triangle that is far away in bind and crosses it when posed
    const labels = ['upperarm02.L', 'upperarm02.L', 'upperarm02.L', 'spine02', 'spine02', 'spine02'];
    const faces = [
      [0, 1, 2],
      [3, 4, 5],
    ];
    const bind = [0, 0, 0, 1, 0, 0, 0, 1, 0, 5.2, 0.2, -0.5, 5.2, 0.2, 0.5, 5.8, 0.8, 0];
    const posed = [0, 0, 0, 2, 0, 0, 0, 1, 0, 0.2, 0.2, -0.5, 0.2, 0.2, 0.5, 0.8, 0.8, 0];
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const topo = c10Topology(faces, labels, bind);
    const m = measureC10Pose(
      topo,
      posed,
      [...identity, ...identity],
      [...identity, ...identity],
      new Map([
        ['upperarm02.L', 0],
        ['spine02', 1],
      ]),
    );
    expect(m.newIntersections).toBe(1);
    const d = diagnoseC10Pose(topo, m, labels, 2);
    expect(d.pairsByBone).toEqual({ 'spine02 / upperarm02.L': 1 });
    expect(d.pairsByKind).toEqual({ 'hand/hand': 0, 'arm/torso': 1, 'hand/leg': 0, 'leg/pelvis/torso': 0, other: 0 });
    expect(d.foldedByBone).toEqual({});
    expect(d.maxEdges[0].ratio).toBeCloseTo(2, 12);
    expect(d.maxEdges[0].bones).toEqual(['upperarm02.L', 'upperarm02.L']);
    expect(d.maxEdges[0].bindLength).toBeCloseTo(1, 12);
    expect(d.maxEdges[1].ratio).toBeCloseTo(Math.sqrt(5 / 2), 12);
    expect(d.minEdges[0].ratio).toBeCloseTo(1, 12);
    expect(diagnoseC10Pose(topo, m, labels, 2)).toEqual(d);
  });

  it('tension relaxation leaves the rest pose and unstrained surfaces untouched', () => {
    const s = sheet(6, 0, true, 0);
    const topo = meshTopology(s.X.length / 3, s.faces);
    const rot = new Float64Array((s.X.length / 3) * 9);
    for (let v = 0; v < s.X.length / 3; v++) rot.set([1, 0, 0, 0, 1, 0, 0, 0, 1], v * 9);
    const labels = Array(s.X.length / 3).fill('pelvis.L');
    const r = tensionRelax(topo, s.X, s.X, rot, labels, DEFAULT_TENSION_RELAX);
    expect(r.activeVertices).toBe(0);
    expect(Array.from(r.positions)).toEqual(s.X);
    // stretch one row of edges threefold: the mask switches on and the relaxed edges are shorter than the stretched ones
    const posed = Float64Array.from(s.X);
    for (let v = 0; v < posed.length / 3; v++) if (posed[v * 3 + 1] > 0.1) posed[v * 3 + 1] += 0.4;
    const r2 = tensionRelax(topo, s.X, posed, rot, labels, DEFAULT_TENSION_RELAX);
    expect(r2.activeVertices).toBeGreaterThan(0);
    expect(r2.guardViolations).toBe(0);
    // the guard keeps the region's extreme edge ratios within what skinning gave it: no worse compression, no worse stretch
    const range = (P: ArrayLike<number>) => {
      let mn = Infinity,
        mx = 0;
      for (let v = 0; v < topo.vertexCount; v++)
        for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
          const u = topo.adj[k];
          const r =
            Math.hypot(P[v * 3] - P[u * 3], P[v * 3 + 1] - P[u * 3 + 1], P[v * 3 + 2] - P[u * 3 + 2]) /
            Math.hypot(s.X[v * 3] - s.X[u * 3], s.X[v * 3 + 1] - s.X[u * 3 + 1], s.X[v * 3 + 2] - s.X[u * 3 + 2]);
          mn = Math.min(mn, r);
          mx = Math.max(mx, r);
        }
      return [mn, mx];
    };
    const [skMin, skMax] = range(posed);
    const [rlMin, rlMax] = range(r2.positions);
    expect(rlMin).toBeGreaterThanOrEqual(skMin - 1e-9);
    expect(rlMax).toBeLessThanOrEqual(skMax + 1e-9);
    // outside the allowed bones nothing moves
    expect(tensionRelax(topo, s.X, posed, rot, Array(s.X.length / 3).fill('upperarm01.L'), DEFAULT_TENSION_RELAX).activeVertices).toBe(0);
  });

  it('skin contact resolves a local penetration, never adds pairs and is deterministic', () => {
    // a sheet facing up at z = 0 and, 2 mm above it, one facing down whose middle is dented 4 mm through the first
    // (a local press of one soft surface into another)
    const a = sheet(8, 0, true, 0);
    const b = sheet(8, 0, false, a.X.length / 3);
    const X = [...a.X, ...b.X.map((x, i) => (i % 3 === 2 ? 0.002 - 0.006 * Math.max(0, 1 - Math.hypot(b.X[i - 2], b.X[i - 1]) / 0.2) : x))];
    const faces = [...a.faces, ...b.faces];
    const nv = X.length / 3;
    const topo = meshTopology(nv, faces);
    const rot = new Float64Array(nv * 9);
    for (let v = 0; v < nv; v++) rot.set([1, 0, 0, 0, 1, 0, 0, 0, 1], v * 9);
    const parts = Array.from({ length: nv }, (_, v) => (v < a.X.length / 3 ? 'torso' : 'arm.L')) as Array<'torso' | 'arm.L'>;
    // the "bind pose": sheets 5 cm apart, flat
    const bind = [...a.X, ...b.X.map((x, i) => (i % 3 === 2 ? 0.05 : x))];
    const r = resolveContacts(topo, bind, X, rot, parts, new Set(), DEFAULT_CONTACT);
    expect(r.pairsBefore).toBeGreaterThan(0);
    expect(r.pairsAfter).toBeLessThan(r.pairsBefore);
    expect(r.steps.filter((s) => s.accepted).every((s) => s.after < s.before)).toBe(true);
    const again = resolveContacts(topo, bind, X, rot, parts, new Set(), DEFAULT_CONTACT);
    expect(Array.from(again.positions)).toEqual(Array.from(r.positions));
    // contacts inside one part count too (finger against finger), unless that part is listed in ignoreWithin
    const hands = parts.map(() => 'hand.L') as Array<'hand.L'>;
    expect(DEFAULT_CONTACT.ignoreWithin).toEqual([]);
    expect(resolveContacts(topo, bind, X, rot, hands, new Set(), DEFAULT_CONTACT).pairsBefore).toBe(r.pairsBefore);
    expect(resolveContacts(topo, bind, X, rot, hands, new Set(), { ...DEFAULT_CONTACT, ignoreWithin: ['hand.L'] }).pairsBefore).toBe(0);
  });

  it('skin contact never stretches an edge past its guards, keeps every body part extreme edge ratio and never folds a polygon against its expected rotation', () => {
    const a = sheet(8, 0, true, 0);
    const b = sheet(8, 0, false, a.X.length / 3);
    const X = [...a.X, ...b.X.map((x, i) => (i % 3 === 2 ? 0.002 - 0.006 * Math.max(0, 1 - Math.hypot(b.X[i - 2], b.X[i - 1]) / 0.2) : x))];
    const faces = [...a.faces, ...b.faces];
    const nv = X.length / 3;
    const topo = meshTopology(nv, faces);
    const rot = new Float64Array(nv * 9);
    for (let v = 0; v < nv; v++) rot.set([1, 0, 0, 0, 1, 0, 0, 0, 1], v * 9);
    const parts = Array.from({ length: nv }, (_, v) => (v < a.X.length / 3 ? 'torso' : 'arm.L')) as Array<'torso' | 'arm.L'>;
    const bind = [...a.X, ...b.X.map((x, i) => (i % 3 === 2 ? 0.05 : x))];
    const len = (P: ArrayLike<number>, v: number, u: number) => Math.hypot(P[v * 3] - P[u * 3], P[v * 3 + 1] - P[u * 3 + 1], P[v * 3 + 2] - P[u * 3 + 2]);
    // every edge counts as stretched and may not grow at all: no edge ends longer than in the input
    const strict = resolveContacts(topo, bind, X, rot, parts, new Set(), { ...DEFAULT_CONTACT, stretchCeiling: 0, stretchedGrow: 0 });
    for (let v = 0; v < nv; v++) for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) expect(len(strict.positions, v, topo.adj[k])).toBeLessThanOrEqual(len(X, v, topo.adj[k]) * (1 + 1e-12));
    // with the default options no body part's extreme edge length / bind length ratios get worse than in the input
    const extremes = (P: ArrayLike<number>, part: string) => {
      let mn = Infinity,
        mx = 0;
      for (let v = 0; v < nv; v++)
        for (let k = topo.adjStart[v]; k < topo.adjStart[v + 1]; k++) {
          const u = topo.adj[k];
          if (parts[v] !== part && parts[u] !== part) continue;
          const r = len(P, v, u) / len(bind, v, u);
          mn = Math.min(mn, r);
          mx = Math.max(mx, r);
        }
      return [mn, mx];
    };
    const plain = resolveContacts(topo, bind, X, rot, parts, new Set(), DEFAULT_CONTACT);
    expect(plain.pairsAfter).toBeLessThan(plain.pairsBefore);
    for (const part of ['torso', 'arm.L']) {
      const [inMin, inMax] = extremes(X, part);
      const [outMin, outMax] = extremes(plain.positions, part);
      expect(outMin).toBeGreaterThanOrEqual(inMin - 1e-12);
      expect(outMax).toBeLessThanOrEqual(inMax + 1e-12);
    }
    // polygon guard: identity face rotations keep every polygon facing the way it faces in the bind pose
    const identity = new Float64Array(faces.length * 9);
    for (let k = 0; k < faces.length; k++) identity.set([1, 0, 0, 0, 1, 0, 0, 0, 1], k * 9);
    const guarded = resolveContacts(topo, bind, X, rot, parts, new Set(), DEFAULT_CONTACT, identity);
    expect(guarded.pairsAfter).toBeLessThan(guarded.pairsBefore);
    const normal = (P: ArrayLike<number>, f: readonly number[]) => {
      const n = [0, 0, 0];
      for (let i = 1; i < f.length - 1; i++) {
        const [p, q, r] = [f[0], f[i], f[i + 1]].map((j) => [P[j * 3], P[j * 3 + 1], P[j * 3 + 2]]);
        const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]],
          w = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
        n[0] += u[1] * w[2] - u[2] * w[1];
        n[1] += u[2] * w[0] - u[0] * w[2];
        n[2] += u[0] * w[1] - u[1] * w[0];
      }
      return n;
    };
    for (const f of faces) {
      const n0 = normal(bind, f),
        n1 = normal(X, f),
        n2 = normal(guarded.positions, f);
      if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] >= 0) expect(n0[0] * n2[0] + n0[1] * n2[1] + n0[2] * n2[2]).toBeGreaterThanOrEqual(0);
    }
    expect(() => resolveContacts(topo, bind, X, rot, parts, new Set(), DEFAULT_CONTACT, new Float64Array(9))).toThrow(/face rotations/);
  });

  it('configs refuse unknown correctives, versions, options and option values of the wrong kind, and fingerprint what matters', () => {
    expect(() => deformationConfig({ correctives: [{ id: 'muscle', version: '1.0.0' }] })).toThrow(/unknown corrective/);
    expect(() => deformationConfig({ correctives: [{ id: TENSION_RELAX_ID, version: '9.9.9' }] })).toThrow(/not available/);
    expect(() => deformationConfig({ correctives: [{ id: CONTACT_ID, version: CONTACT_VERSION, options: { strength: 2 } }] })).toThrow(/no option/);
    // a value is checked against its default's kind: number (finite), string, array
    expect(() => deformationConfig({ correctives: [{ id: CONTACT_ID, version: CONTACT_VERSION, options: { margin: '0.001' } }] })).toThrow(/skin-contact\.margin must be a finite number/);
    expect(() => deformationConfig({ correctives: [{ id: CONTACT_ID, version: CONTACT_VERSION, options: { margin: Number.NaN } }] })).toThrow(/finite number/);
    expect(() => deformationConfig({ correctives: [{ id: TENSION_RELAX_ID, version: '1.0.0', options: { bones: 'pelvis' } }] })).toThrow(/tension-relax\.bones must be an array/);
    expect(() => deformationConfig({ correctives: [{ id: TENSION_RELAX_ID, version: '1.0.0', options: { strain: 1 } }] })).toThrow(/tension-relax\.strain must be a string/);
    expect(deformationConfig({ correctives: [{ id: TENSION_RELAX_ID, version: '1.0.0', options: { bones: ['pelvis'], rings: 2 } }] }).correctives[0].options).toEqual({ bones: ['pelvis'], rings: 2 });
    const base = deformationConfig({});
    expect(base.correctives.map((c) => c.id)).toEqual([TENSION_RELAX_ID, TENSION_RELAX_ID, 'joint-volume', CONTACT_ID]);
    // the parsed default is a copy: changing it changes no later config
    (base.correctives[0].options.bones as string[]).push('spine01');
    expect(deformationConfig({}).correctives[0].options.bones).not.toContain('spine01');
    (base.correctives[0].options.bones as string[]).pop();
    expect(deformationConfig({ correctives: [] }).correctives).toEqual([]);
    const fp = configFingerprint(base);
    expect(configFingerprint(deformationConfig({}))).toBe(fp);
    expect(configFingerprint(deformationConfig({ skinning: 'linear' }))).not.toBe(fp);
    // a pose alone is the same under both temporal modes: the mode belongs to the fingerprint of a track (temporal-blend.ts)
    expect(configFingerprint(deformationConfig({ temporal: 'per-pose' }))).toBe(fp);
    expect(() => deformationConfig({ temporal: 'sometimes' as 'per-pose' })).toThrow();
    expect(configFingerprint(deformationConfig({ correctives: [{ id: CONTACT_ID, version: CONTACT_VERSION, options: { margin: 1e-3 } }] }))).not.toBe(fp);
    // a disabled corrective does not change the computation, so not the fingerprint
    const withDisabled = deformationConfig({ correctives: [...base.correctives, { id: CONTACT_ID, version: CONTACT_VERSION, enabled: false, options: { margin: 1 } }] });
    expect(configFingerprint(withDisabled)).toBe(fp);
  });

  it('body identity covers geometry, weights, skeleton and labels', () => {
    const rig = twoBoneRig();
    const bind = Float64Array.from([0, 0.5, 0, 0, 1.5, 0, 0.2, 1, 0]);
    const w = weights([
      [[0, 1]],
      [[1, 1]],
      [
        [0, 0.5],
        [1, 0.5],
      ],
    ]);
    const faces = [[0, 1, 2]];
    const id = bodyIdentity(bind, faces, w, rig, ['a', 'b', 'a']);
    expect(bodyIdentity(Float64Array.from(bind), faces, w, rig, ['a', 'b', 'a'])).toEqual(id);
    expect(bodyIdentity(bind, faces, w, rig, ['a', 'b', 'b']).labels).not.toBe(id.labels);
    const w2 = weights([
      [[0, 1]],
      [[1, 1]],
      [
        [0, 0.4],
        [1, 0.6],
      ],
    ]);
    expect(bodyIdentity(bind, faces, w2, rig, ['a', 'b', 'a']).weights).not.toBe(id.weights);
    const moved = Float64Array.from(bind);
    moved[0] += 1e-9;
    expect(bodyIdentity(moved, faces, w, rig, ['a', 'b', 'a']).bind).not.toBe(id.bind);
  });

  it('a run stores its result by fingerprint, reads it back with its diagnostics, and ignores a stale or broken file', () => {
    const rig = { ...twoBoneRig(), bones: ['pelvis.L', 'upperleg01.L'] };
    const s = sheet(4, 0, true, 0);
    const nv = s.X.length / 3;
    const w = weights(Array.from({ length: nv }, (_, v) => [[s.X[v * 3 + 1] > 0 ? 1 : 0, 1]] as Array<[number, number]>));
    const body = { rig, weights: w, bind: Float64Array.from(s.X), faces: s.faces, labels: Array.from({ length: nv }, (_, v) => (s.X[v * 3 + 1] > 0 ? 'upperleg01.L' : 'pelvis.L')) };
    const poses = [{ name: 'bent', boneMatrices: bentPose(rig, 0.6) }];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-deformation-'));
    try {
      const config = deformationConfig({ correctives: SHEET_STACK });
      const first = runDeformation(body, config, poses, { dir, cache: true });
      expect(first.cached).toBe(false);
      const stored = JSON.parse(fs.readFileSync(path.join(dir, 'deformation.json'), 'utf8'));
      expect(stored.poses[0].correctives.map((c: { id: string; version: string }) => `${c.id}@${c.version}`)).toEqual([
        `${TENSION_RELAX_ID}@${TENSION_RELAX2_VERSION}`,
        `${CONTACT_ID}@${CONTACT2_VERSION}`,
      ]);
      expect(TENSION_RELAX2_VERSION).toBe('2.0.0');
      expect(stored.poses[0].correctives[1].detail).toHaveProperty('pairsBefore');
      const again = runDeformation(body, config, poses, { dir, cache: true });
      expect(again.cached).toBe(true);
      expect(Array.from(again.poses[0].positions)).toEqual(Array.from(first.poses[0].positions));
      expect(again.poses[0].correctives[1].detail).toEqual(stored.poses[0].correctives[1].detail);
      // another config has another fingerprint: computed, not read
      expect(runDeformation(body, deformationConfig({ correctives: [] }), poses, { dir, cache: true }).cached).toBe(false);
      // a file of an older schema is ignored and computed again
      fs.writeFileSync(path.join(dir, 'deformation.json'), JSON.stringify({ ...stored, poses: stored.poses.map((p: object) => ({ ...p, correctives: [] })), schema: 'old' }));
      expect(runDeformation(body, config, poses, { dir, cache: true }).cached).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the garment gate looks past a stored export it cannot read, and names it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-deformation-'));
    try {
      // an export from before the format, in the way of the one a gate looks for: it sorts first and belongs to another body
      fs.mkdirSync(path.join(dir, '_deformation', 'a-old', 'rig'), { recursive: true });
      fs.writeFileSync(path.join(dir, '_deformation', 'a-old', 'rig', 'rig.json'), JSON.stringify({ request: 'a-old', generatorVersion: '1.5.0' }));
      const dressed = path.join(dir, 'dressed.json');
      const bind = [0, 0, 0, 1, 0, 0, 0, 1, 0];
      const body = { tris: [[0, 1, 2]], dom: ['root', 'root', 'root'], visible: [true, true, true], positions: { bind } };
      fs.writeFileSync(
        dressed,
        JSON.stringify({ schema: 'fae.physics.dressed-poses/1', appearance: 'none', units: 'm', poses: ['bind'], pokeTolerance: 0.002, coverLateral: 0.01, body, items: {}, equipment: {} }),
      );
      const repo = path.join(import.meta.dirname, '..');
      const r = spawnSync(path.join(repo, 'node_modules', '.bin', 'tsx'), [path.join(repo, 'src', 'cli', 'deformation.ts'), 'part2', dressed], {
        encoding: 'utf8',
        env: { ...process.env, FAE_OUTPUT_DIR: dir },
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('no rig export matches this dressed body: export its character first (passed over, not readable: a-old)');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('the jump probe splits a frame step into sub-steps, tests each corrective alone, and finds no change without correctives', () => {
    const rig = { ...twoBoneRig(), bones: ['pelvis.L', 'upperleg01.L'] };
    const s = sheet(4, 0, true, 0);
    const nv = s.X.length / 3;
    const body = {
      rig,
      weights: weights(Array.from({ length: nv }, (_, v) => [[s.X[v * 3 + 1] > 0 ? 1 : 0, 1]] as Array<[number, number]>)),
      bind: Float64Array.from(s.X),
      faces: s.faces,
      poses: { bent: { boneMatrices: bentPose(rig, 0.6), blenderDqs: new Float64Array(0), blenderLbs: new Float64Array(0) } },
      blenderC10: {},
      geometryHash: null,
      rigWorldIdentity: true,
    };
    const ex: RigExport = {
      schema: RIG_EXPORT_SCHEMA,
      id: 'sheet',
      generatorVersion: 'test',
      blender: 'none',
      labels: Array.from({ length: nv }, (_, v) => (s.X[v * 3 + 1] > 0 ? 'upperleg01.L' : 'pelvis.L')),
      geometryHashStored: null,
      generated: body,
      reference: body,
    };
    const quiet = (): void => undefined;
    type Probe = { configs: Array<{ correctives: string; subSteps: Array<{ t0: number; t1: number; changeMm: number }>; largestShare: number }> };
    const none = jumpProbe('sheet', ex, { from: 'bind', to: 'bent', frame: 3 }, quiet, 4, 4, { correctives: [] }) as unknown as Probe;
    expect(none.configs.map((c) => c.correctives)).toEqual(['none']);
    expect(none.configs[0].subSteps.map((r) => r.changeMm)).toEqual([0, 0, 0, 0]);
    expect(none.configs[0].subSteps.map((r) => [r.t0, r.t1])).toEqual([
      [0.5, 0.5625],
      [0.5625, 0.625],
      [0.625, 0.6875],
      [0.6875, 0.75],
    ]);
    const stack = jumpProbe('sheet', ex, { from: 'bind', to: 'bent', frame: 4 }, quiet, 4, 2, { correctives: SHEET_STACK }) as unknown as Probe;
    expect(stack.configs.map((c) => c.correctives)).toEqual(['tension-relax + skin-contact', 'tension-relax alone (stage 1)', 'skin-contact alone (stage 2)']);
    expect(stack).toEqual(jumpProbe('sheet', ex, { from: 'bind', to: 'bent', frame: 4 }, quiet, 4, 2, { correctives: SHEET_STACK }));
    expect(() => jumpProbe('sheet', ex, { from: 'bind', to: 'bent', frame: 5 }, quiet, 4, 2, { correctives: SHEET_STACK })).toThrow(/frame must be 1–4/);
    expect(() => jumpProbe('sheet', ex, { from: 'bind', to: 'sit', frame: 1 }, quiet, 4, 2, { correctives: SHEET_STACK })).toThrow(/has no pose sit/);
  });

  it('a pose with no correctives is plain skinning, and the bind pose needs no correction', () => {
    const rig = { ...twoBoneRig(), bones: ['pelvis.L', 'upperleg01.L'] };
    const s = sheet(4, 0, true, 0);
    const nv = s.X.length / 3;
    const w = weights(Array.from({ length: nv }, (_, v) => [[s.X[v * 3 + 1] > 0 ? 1 : 0, 1]] as Array<[number, number]>));
    const prepared = prepareBody({ rig, weights: w, bind: Float64Array.from(s.X), faces: s.faces, labels: Array.from({ length: nv }, (_, v) => (s.X[v * 3 + 1] > 0 ? 'upperleg01.L' : 'pelvis.L')) });
    // each face's expected rotation is its dominant bone's: identity in the bind pose
    const atRest = faceRotations(prepared, rig.rest);
    for (let k = 0; k < s.faces.length; k++) expect(Array.from(atRest.slice(k * 9, k * 9 + 9)).map((x) => Math.round(x * 1e12) / 1e12)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(() => prepareBody({ ...prepared.body, labels: Array(nv).fill('spine01') })).toThrow(/not a bone of the rig/);
    const pose = bentPose(rig, 0.4);
    const plain = deformPose(prepared, deformationConfig({ correctives: [] }), { name: 'bent', boneMatrices: pose });
    expect(Array.from(plain.positions)).toEqual(Array.from(skinDualQuaternion(prepared.body.bind, w, boneDualQuaternions(rig, pose))));
    const rest = deformPose(prepared, deformationConfig({ correctives: SHEET_STACK }), { name: 'bind', boneMatrices: rig.rest });
    expect(rest.maxCorrection).toBe(0);
    expect(rest.correctives.map((c) => c.movedVertices)).toEqual([0, 0]);
    // a pose-space model trained on another body (another mesh, or the same mesh in another shape) is refused
    const psd = deformationConfig({ correctives: [{ id: 'pose-space', version: '1.0.0', enabled: true, options: { model: 'm' } }] });
    const model = (body: { topology: string; bind: string }): PoseSpaceModel => ({ schema: 'fae.deformation.pose-space/1', version: '1.0.0', body, teacher: [], trainingPoses: [], regions: [] });
    const own = { topology: prepared.identity.topology, bind: prepared.identity.bind };
    expect(() => deformPose(prepared, psd, { name: 'bent', boneMatrices: pose }, { m: model({ ...own, topology: 'other' }) })).toThrow(/trained on another mesh/);
    expect(() => deformPose(prepared, psd, { name: 'bent', boneMatrices: pose }, { m: model({ ...own, bind: 'other' }) })).toThrow(/trained on another body shape/);
    expect(deformPose(prepared, psd, { name: 'bent', boneMatrices: pose }, { m: model(own) }).maxCorrection).toBe(0);
  });
});

describe('deformation engine: pose-space model files', () => {
  it('a trained model reproduces its training correction, survives a file round trip, and a model that cannot be evaluated is refused', () => {
    const rig = twoBoneRig();
    const pose = bentPose(rig, 0.4);
    const skinned = [0, 0.5, 0, 0.2, 1.5, 0];
    const corrected = [0, 0.5, 0.01, 0.2, 1.48, 0.005];
    const identity = Array.from({ length: 2 }, () => [1, 0, 0, 0, 1, 0, 0, 0, 1]).flat();
    const model = trainPoseSpace(
      rig,
      { topology: 't', bind: 'b' },
      [{ id: 'tension-relax', version: '1.0.0' }],
      [{ spec: { name: 'r', drivers: ['b'], vertices: [0, 1] }, samples: [{ name: 'bent', boneMatrices: pose, skinned, corrected, rotations: identity }] }],
    );
    const at = (m: PoseSpaceModel) => Array.from(evaluatePoseSpace(m, rig, pose, identity, skinned).positions);
    at(model).forEach((x, i) => expect(x).toBeCloseTo(corrected[i], 5));
    // written and read back through JSON, the model evaluates to exactly the same positions
    const back = poseSpaceModelFromJson(JSON.parse(JSON.stringify(poseSpaceModelToJson(model))));
    expect(at(back)).toEqual(at(model));
    expect(back.regions[0].rbf.centers).toBeInstanceOf(Float64Array);
    // plain JSON.stringify turns the Float64Arrays into index-keyed objects, which would correct nothing: refused
    expect(() => poseSpaceModelFromJson(JSON.parse(JSON.stringify(model)))).toThrow(/must be arrays of numbers/);
    const json = poseSpaceModelToJson(model) as Record<string, unknown>;
    expect(() => poseSpaceModelFromJson({ ...json, version: '0.9.0' })).toThrow(/version 0.9.0/);
    expect(() => poseSpaceModelFromJson({ ...json, schema: 'other' })).toThrow(/schema other/);
    expect(() => poseSpaceModelFromJson({ ...json, regions: [] })).toThrow(/no regions/);
    const region = (json.regions as Array<Record<string, unknown>>)[0];
    const rbf = region.rbf as Record<string, unknown>;
    expect(() => poseSpaceModelFromJson({ ...json, regions: [{ ...region, rbf: { ...rbf, weights: (rbf.weights as number[]).slice(1) } }] })).toThrow(/do not fit/);
    expect(() => poseSpaceModelFromJson({ ...json, regions: [{ ...region, vertices: [0] }] })).toThrow(/outDim 3 per vertex/);
    // the run fingerprint covers the model's content, not only the file name the config holds
    const config = deformationConfig({ correctives: [{ id: 'pose-space', version: '1.0.0', enabled: true, options: { model: 'm.json' } }] });
    expect(modelFingerprints(deformationConfig({}), { 'm.json': model })).toBeUndefined();
    expect(modelFingerprints(config, { 'm.json': model })).toEqual(modelFingerprints(config, { 'm.json': back }));
    const retrained = trainPoseSpace(rig, model.body, model.teacher, [
      { spec: { name: 'r', drivers: ['b'], vertices: [0, 1] }, samples: [{ name: 'bent', boneMatrices: pose, skinned, corrected: corrected.map((x) => x + 0.001), rotations: identity }] },
    ]);
    expect(modelFingerprints(config, { 'm.json': retrained })).not.toEqual(modelFingerprints(config, { 'm.json': model }));
    expect(() => modelFingerprints(config, {})).toThrow(/is not loaded/);
  });
});
