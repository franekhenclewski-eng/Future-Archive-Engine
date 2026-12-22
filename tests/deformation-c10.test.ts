/**
 * Deformation engine on the real rig export of one generated body, bench-01-athletic-tall (Stage III Part III, global
 * stage 4). Needs output/_deformation/bench-01-athletic-tall/rig/ (`npm run deformation -- export <character dir>`,
 * Blender); every describe here is SKIPPED where that export does not exist (CI). The body is named, not "the first one
 * found", because the limits below are those of this body; tests/deformation-skinning.test.ts reads every export. The
 * authoritative C10 stays the Blender measurement (`npm run deformation -- measure`); these tests pin the TypeScript side
 * to it:
 *
 * - the engine's dual quaternion skinning reproduces Blender's deformed positions;
 * - the TypeScript C10 mirror reproduces Blender's C10 measures of the same mesh;
 * - with the default correctives, the C10 checks of the sit pose (the hardest one) pass with the production rule.
 *
 * The last describe needs the export of e2e-03-senior-petite as well: the body whose hand failed C10 in Blender, and one
 * whose raised shoulder collapses (ADR-051).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../src/core/paths.js';
import { c10Checks, type GeneratedDeformation } from '../src/engines/character/system/generation.js';
import { bodyFromExport, c10Topology, deformPose, deformationConfig, jointBench, measureC10Pose, prepareBody, readRigExport, skinPose, type RigExport } from '../src/engines/deformation/index.js';

const base = path.join(paths.output, '_deformation');
const BODY = 'bench-01-athletic-tall';
const exported = fs.existsSync(path.join(base, BODY, 'rig', 'rig.json'));
const load = (): RigExport => readRigExport(path.join(base, BODY, 'rig'));

interface BlenderPose {
  foldedFaces: number;
  newIntersections: number;
  edgeStretch: { min: number; max: number };
}

describe.skipIf(!exported)('deformation engine on a real rig export', () => {
  // 0.01 mm holds on the body read here (0.0078 mm) and on 13 of the 15 others, not on e2e-02-tall-heavy (0.0227 mm)
  // and testbed-security-heavy (0.0121 mm). There Blender's own two results differ by as much on vertices with one
  // influence: tests/deformation-skinning.test.ts, last describe, and ADR-016.
  it('dual quaternion skinning reproduces Blender within 0.01 mm in every pose', () => {
    const ex = load();
    const prepared = prepareBody(bodyFromExport(ex));
    const config = deformationConfig({ correctives: [] });
    for (const [name, pose] of Object.entries(ex.generated.poses)) {
      const { skinned } = skinPose(prepared, config, pose.boneMatrices);
      let worst = 0;
      for (let i = 0; i < skinned.length; i++) worst = Math.max(worst, Math.abs(skinned[i] - pose.blenderDqs[i]));
      expect(worst, `${BODY} ${name}`).toBeLessThan(1e-5);
    }
  });

  it('the TypeScript C10 mirror reproduces Blender: folded faces and edge extremes exactly, intersections within one pair', () => {
    const ex = load();
    for (const body of [ex.generated, ex.reference]) {
      const topo = c10Topology(body.faces, ex.labels, body.bind);
      const bi = new Map(body.rig.bones.map((n, i) => [n, i] as [string, number]));
      for (const [name, pose] of Object.entries(body.poses)) {
        const blender = body.blenderC10[name] as BlenderPose;
        const m = measureC10Pose(topo, pose.blenderDqs, body.rig.rest, pose.boneMatrices, bi);
        expect(m.foldedFaces, name).toBe(blender.foldedFaces);
        expect(m.edgeStretch, name).toEqual(blender.edgeStretch);
        expect(Math.abs(m.newIntersections - blender.newIntersections), name).toBeLessThanOrEqual(1);
      }
    }
  });

  it('with the default correctives the sit pose passes C10 (mirror, production rule), deterministically', () => {
    const ex = load();
    const prepared = prepareBody(bodyFromExport(ex));
    const config = deformationConfig({});
    const pose = ex.generated.poses.sit;
    const a = deformPose(prepared, config, { name: 'sit', boneMatrices: pose.boneMatrices });
    const b = deformPose(prepared, config, { name: 'sit', boneMatrices: pose.boneMatrices });
    expect(Array.from(b.positions)).toEqual(Array.from(a.positions));
    const bi = new Map(ex.generated.rig.bones.map((n, i) => [n, i] as [string, number]));
    const gen = measureC10Pose(c10Topology(ex.generated.faces, ex.labels, ex.generated.bind), a.positions, ex.generated.rig.rest, pose.boneMatrices, bi);
    const ref = ex.reference.blenderC10.sit as BlenderPose;
    const asPose = (m: BlenderPose) => ({ foldedFaces: m.foldedFaces, newIntersections: m.newIntersections, edgeStretch: m.edgeStretch, maxNormalDeviationDeg: 0, regions: {} });
    const d = { generated: { sit: asPose(gen) }, reference: { sit: asPose(ref) } } as unknown as GeneratedDeformation;
    const sit = c10Checks(d).filter((c) => c.id.startsWith('sit.'));
    expect(sit).toHaveLength(4);
    expect(sit.filter((c) => !c.pass).map((c) => c.id)).toEqual([]);
  });
});

const HAND_BODY = 'e2e-03-senior-petite';
describe.skipIf(!fs.existsSync(path.join(base, HAND_BODY, 'rig', 'rig.json')))('the default stack against that of engine 0.5.0 on a real body (mirror)', () => {
  it('fewer pairs in the hand, a smaller loss at the raised shoulder, an unmoved head, and no C10 check lost', () => {
    const ex = readRigExport(path.join(base, HAND_BODY, 'rig'));
    const stack = (correctives: Array<{ id: string; version: string }>) => deformationConfig({ correctives }).correctives;
    const { rows } = jointBench(HAND_BODY, ex, () => undefined, [
      {
        name: 'engine 0.5.0',
        correctives: stack([
          { id: 'tension-relax', version: '2.0.0' },
          { id: 'skin-contact', version: '2.0.0' },
        ]),
      },
      { name: 'default', correctives: deformationConfig({}).correctives },
    ]) as { rows: Array<{ c10Fails: string[]; poses: Record<string, { newIntersections: number; joints: Record<string, number> }> }> };
    const [before, now] = rows;
    expect(now.c10Fails).toEqual([]);
    // 560 → 544; Blender counts one more than the mirror here and allows 559
    expect(before.poses.P0.newIntersections).toBe(560);
    expect(now.poses.P0.newIntersections).toBeLessThanOrEqual(552);
    // −42.6 % of the volume about the raised shoulder with the old stack
    const loss = (r: typeof now): number => Math.min(r.poses.overhead.joints['shoulder.L'], r.poses.overhead.joints['shoulder.R']);
    expect(loss(before)).toBeLessThan(-0.4);
    expect(loss(now)).toBeGreaterThan(-0.3);
    const prepared = prepareBody(bodyFromExport(ex));
    for (const [name, pose] of Object.entries(ex.generated.poses)) {
      const skinned = skinPose(prepared, deformationConfig({ correctives: [] }), pose.boneMatrices).skinned;
      const { positions } = deformPose(prepared, deformationConfig({}), { name, boneMatrices: pose.boneMatrices });
      expect(
        prepared.parts.every((part, v) => part !== 'head' || [0, 1, 2].every((k) => positions[3 * v + k] === skinned[3 * v + k])),
        name,
      ).toBe(true);
    }
  }, 300_000);
});
