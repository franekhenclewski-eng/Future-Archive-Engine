// Deformation engine support checks (Stage III Part IV, G3; global stage 4): rig identity, mapping, hierarchy and the
// measured body range. A required correction must never silently do nothing: a corrective that cannot run as designed
// on a body is refused with the reason, and a body outside the measured range is reported as NOT VERIFIED.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MEASURED_BODY_RANGE,
  bodyMeasures,
  bodySupport,
  deformPose,
  deformationConfig,
  hierarchyProblems,
  isMakeHumanBone,
  prepareBody,
  runDeformation,
  type DeformationBody,
} from '../src/engines/deformation/index.js';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'motion', 'makehuman-rig.json');
const rig = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { bones: string[]; parents: number[]; rest: number[] };

/** A small body on the fixture skeleton: one triangle at the head of every bone, fully weighted to it. */
function fixtureBody(opts: { scale?: number; rename?: (b: string) => string; label?: (b: string) => string; extraBones?: string[] } = {}): DeformationBody {
  const k = opts.scale ?? 1;
  const bones = rig.bones.map(opts.rename ?? ((b) => b));
  const rest = Float64Array.from(rig.rest);
  for (let i = 0; i < bones.length; i++) for (const t of [3, 7, 11]) rest[i * 16 + t] *= k;
  const bind: number[] = [];
  const faces: number[][] = [];
  const labels: string[] = [];
  const index: number[] = [];
  bones.forEach((b, i) => {
    const h = [rest[i * 16 + 3], rest[i * 16 + 7], rest[i * 16 + 11]];
    const v = bind.length / 3;
    bind.push(h[0], h[1], h[2], h[0] + 0.004, h[1], h[2], h[0], h[1] + 0.004, h[2]);
    faces.push([v, v + 1, v + 2]);
    const l = opts.label ? opts.label(b) : b;
    labels.push(l, l, l);
    index.push(i, i, i);
  });
  const extra = opts.extraBones ?? [];
  const allBones = [...bones, ...extra];
  const allRest = new Float64Array(allBones.length * 16);
  allRest.set(rest);
  extra.forEach((_, j) => allRest.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 1], (bones.length + j) * 16));
  return {
    rig: { bones: allBones, parents: [...rig.parents, ...extra.map(() => 0)], rest: allRest },
    weights: { stride: 1, index: Int32Array.from(index), value: new Float64Array(index.length).fill(1) },
    bind: Float64Array.from(bind),
    faces,
    labels,
  };
}

const bindPose = (b: DeformationBody) => ({ name: 'bind', boneMatrices: b.rig.rest });

describe('deformation support: rig identity and mapping (G3)', () => {
  it('recognises every bone of the generator rig, and nothing else', () => {
    expect(rig.bones.length).toBe(163);
    expect(rig.bones.filter((b) => !isMakeHumanBone(b))).toEqual([]);
    for (const b of ['thigh_l', 'upperleg01.X', 'upperleg01.L.001', 'upperleg03.L', 'mixamorig:Hips', 'Bone']) expect(isMakeHumanBone(b), b).toBe(false);
    const s = bodySupport(fixtureBody());
    expect(s.unknownLabels).toEqual([]);
    expect(s.unknownBones).toEqual([]);
  });

  it('(a) renamed bones: the default correctives are refused with the reason, never run as a no-op', () => {
    const renamed = fixtureBody({ rename: (b) => `mx_${b.replace('.', '_')}` });
    const prepared = prepareBody(renamed);
    expect(prepared.support.unknownLabels.length).toBe(163);
    // tension-relax is first in the stack: none of its bones exists
    expect(() => deformPose(prepared, deformationConfig({}), bindPose(renamed))).toThrow(/tension-relax@2\.0\.0" cannot run on this body: none of its bones/);
    // skin-contact alone: unknown names would all be put into the torso
    const contactOnly = deformationConfig({ correctives: [{ id: 'skin-contact', version: '2.0.0' }] });
    expect(() => deformPose(prepared, contactOnly, bindPose(renamed))).toThrow(/skin-contact@2\.0\.0" cannot run on this body: .*MakeHuman bone names.*mx_/);
    expect(() => runDeformation(renamed, contactOnly, [bindPose(renamed)])).toThrow(/cannot run on this body/);
    // plain skinning needs no names: it runs
    expect(deformPose(prepared, deformationConfig({ correctives: [] }), bindPose(renamed)).correctives).toEqual([]);
  });

  it('(b) missing bones: tension-relax runs while one of its bones remains, is refused when none does; measures it cannot take are reported', () => {
    // the thigh bones are gone from the names (their vertices now belong to upperleg02); a leftover helper keeps the indices
    const noThigh = fixtureBody({ rename: (b) => (b.startsWith('upperleg01') ? `old_${b}` : b), label: (b) => (b.startsWith('old_upperleg01') ? b.replace('old_upperleg01', 'upperleg02') : b) });
    const prepared = prepareBody(noThigh);
    expect(() => deformPose(prepared, deformationConfig({}), bindPose(noThigh))).not.toThrow();
    expect(prepared.support.measures.hipHalfWidthM).toBeNull();
    expect(prepared.support.outsideMeasuredRange.some((m) => m.startsWith('hipHalfWidthM: not measurable'))).toBe(true);
    const none = deformationConfig({ correctives: [{ id: 'tension-relax', version: '2.0.0', options: { bones: ['nosuchbone'] } }] });
    expect(() => deformPose(prepared, none, bindPose(noThigh))).toThrow(/none of its bones \(nosuchbone\)/);
  });

  it('(c) extra bones: helpers that weight no vertex are listed, and the run goes ahead', () => {
    const extra = fixtureBody({ extraBones: ['ik_hand_target.L', 'prop_socket'] });
    const run = runDeformation(extra, deformationConfig({}), [bindPose(extra)]);
    expect(run.output.body?.unknownBones).toEqual(['ik_hand_target.L', 'prop_socket']);
    expect(run.poses[0].correctives.map((c) => c.id)).toEqual(['tension-relax', 'tension-relax', 'joint-volume', 'skin-contact']);
  });

  it('(d) invalid hierarchies are refused when the body is prepared', () => {
    const base = fixtureBody();
    const withParents = (parents: number[]): DeformationBody => ({ ...base, rig: { ...base.rig, parents } });
    const parents = Array.from(base.rig.parents);
    const cyc = [...parents];
    cyc[0] = 5; // root under one of its descendants
    expect(hierarchyProblems(withParents(cyc).rig).join()).toMatch(/cycle/);
    expect(() => prepareBody(withParents(cyc))).toThrow(/invalid rig hierarchy: .*cycle/);
    const out = [...parents];
    out[3] = 999;
    expect(() => prepareBody(withParents(out))).toThrow(/invalid parent 999/);
    const self = [...parents];
    self[4] = 4;
    expect(() => prepareBody(withParents(self))).toThrow(/invalid parent 4/);
    expect(() => prepareBody(withParents(parents.slice(1)))).toThrow(/162 parents for 163 bones/);
    const dup: DeformationBody = { ...base, rig: { ...base.rig, bones: base.rig.bones.map((b, i) => (i === 7 ? base.rig.bones[6] : b)) } };
    expect(() => prepareBody(dup)).toThrow(/duplicate bone name/);
  });

  it('(e) unusual proportions: a body scaled outside the measured range runs, and is reported NOT VERIFIED', () => {
    const inside = bodySupport(fixtureBody());
    expect(inside.outsideMeasuredRange.filter((m) => !m.startsWith('heightM'))).toEqual([]);
    const child = fixtureBody({ scale: 0.6 });
    const run = runDeformation(child, deformationConfig({}), [bindPose(child)]);
    const outside = run.output.body?.outsideMeasuredRange ?? [];
    for (const k of ['shoulderHalfWidthM', 'hipHalfWidthM', 'upperArmM', 'thighM'])
      expect(
        outside.some((m) => m.startsWith(k)),
        k,
      ).toBe(true);
    expect(run.poses[0].correctives.length).toBe(4);
    const giant = bodySupport(fixtureBody({ scale: 1.3 })).outsideMeasuredRange;
    expect(giant.some((m) => m.startsWith('thighM'))).toBe(true);
  });

  it('measures the fixture body inside the range of the bodies the engine was measured on (limbs and widths)', () => {
    const m = bodyMeasures(fixtureBody());
    for (const k of ['shoulderHalfWidthM', 'hipHalfWidthM', 'upperArmM', 'thighM'] as const) {
      const [lo, hi] = MEASURED_BODY_RANGE[k];
      expect(m[k]!, k).toBeGreaterThanOrEqual(lo);
      expect(m[k]!, k).toBeLessThanOrEqual(hi);
    }
    expect(m.asymmetry).toBeLessThan(1e-6);
  });
});
