// Rig validation and retargeting (Stage III Part IV, global stage 4; G3: never silently report success when a required
// correction has not run). Every rig variant is built here from the CC0 MakeHuman fixture; nothing is read from
// output/.
import { describe, expect, it } from 'vitest';
import { prng } from '../src/core/math.js';
import { plausibleFor } from '../src/engines/character/system/anthropometry.js';
import { jointAxes, measureJoint, setJoint } from '../src/engines/motion/anatomy.js';
import { plantFeet } from '../src/engines/motion/ik.js';
import { DEG, add, dist, qAxisAngle, qConj, qExp, qHeading, qMul, qRotate, qToMat3, scale, sub, type Q, type V3, type Xform } from '../src/engines/motion/math.js';
import { LEG_LENGTH_RATIO_RANGE, retargetClip, retargetPose, retargetReport } from '../src/engines/motion/retarget.js';
import {
  MAKEHUMAN_MAPPING,
  RANGE_MARGIN,
  REQUIRED_JOINTS,
  buildSkeleton,
  clonePose,
  hierarchyIssues,
  lowestFootJoint,
  proportionIssues,
  requireValid,
  restPose,
  worldTransforms,
  type CanonicalJoint,
  type JointMapping,
  type MotionPose,
  type Skeleton,
  type SupportedRanges,
} from '../src/engines/motion/skeleton.js';
import { neutralStance, stanceParams } from '../src/engines/motion/stance.js';
import { fixtureSkeleton, loadRigFixture, type RigFixture } from './motion-fixture.js';

// ---------------------------------------------------------------------------------------------------------------
// rig variants (pure functions of the fixture)

const cloneRig = (r: RigFixture): RigFixture => ({ ...r, bones: [...r.bones], parents: [...r.parents], rest: [...r.rest] });
const idx = (r: RigFixture, name: string): number => {
  const i = r.bones.indexOf(name);
  if (i < 0) throw new Error(`test: no bone ${name}`);
  return i;
};
const headOf = (r: RigFixture, b: number): V3 => [r.rest[b * 16 + 3], r.rest[b * 16 + 7], r.rest[b * 16 + 11]];
const setHead = (r: RigFixture, b: number, p: readonly number[]): void => {
  r.rest[b * 16 + 3] = p[0];
  r.rest[b * 16 + 7] = p[1];
  r.rest[b * 16 + 11] = p[2];
};

/** Every bone renamed with a prefix (a Mixamo-style export of the same skeleton). */
function renameRig(r: RigFixture, prefix: string): RigFixture {
  return { ...cloneRig(r), bones: r.bones.map((b) => prefix + b) };
}

/** The MakeHuman mapping with every bone renamed the same way: the explicit mapping a renamed rig needs. */
function prefixMapping(m: JointMapping, prefix: string): JointMapping {
  return Object.fromEntries(Object.entries(m).map(([j, bones]) => [j, (bones as readonly string[]).map((b) => prefix + b)])) as JointMapping;
}

/** A bone removed, its children reparented to its parent (rest matrices are armature space, so nothing else moves). */
function removeBone(r: RigFixture, name: string): RigFixture {
  const gone = idx(r, name);
  const keep = r.bones.map((_, b) => b).filter((b) => b !== gone);
  const newIndex = new Map(keep.map((b, i) => [b, i]));
  return {
    ...r,
    bones: keep.map((b) => r.bones[b]),
    parents: keep.map((b) => {
      const p = r.parents[b] === gone ? r.parents[gone] : r.parents[b];
      return p < 0 ? -1 : newIndex.get(p)!;
    }),
    rest: keep.flatMap((b) => r.rest.slice(b * 16, b * 16 + 16)),
  };
}

/** Leaf bones appended (identity rotation, given head). */
function addBones(r: RigFixture, extra: Array<{ name: string; parent: string; head: V3 }>): RigFixture {
  const out = cloneRig(r);
  for (const e of extra) {
    out.parents.push(idx(out, e.parent));
    out.bones.push(e.name);
    out.rest.push(1, 0, 0, e.head[0], 0, 1, 0, e.head[1], 0, 0, 1, e.head[2], 0, 0, 0, 1);
  }
  return out;
}

/** A new root bone (identity at the origin) above the old root: every index shifts by one. */
function addRootAbove(r: RigFixture, name: string): RigFixture {
  return {
    ...r,
    bones: [name, ...r.bones],
    parents: [-1, ...r.parents.map((p) => p + 1)],
    rest: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, ...r.rest],
  };
}

/** Uniformly scaled copy (rest translations × k; rotations unchanged). */
function scaleRig(r: RigFixture, k: number): RigFixture {
  const out = cloneRig(r);
  for (let b = 0; b < out.bones.length; b++) setHead(out, b, scale(headOf(r, b), k));
  return out;
}

/** The bones below `name` (not the bone itself) scaled by k about its head: a longer or shorter limb segment chain. */
function scaleBelow(r: RigFixture, names: readonly string[], k: number): RigFixture {
  const out = cloneRig(r);
  for (const name of names) {
    const top = idx(out, name);
    const c = headOf(out, top);
    const below = (b: number): boolean => {
      for (let x = out.parents[b]; x >= 0; x = out.parents[x]) if (x === top) return true;
      return false;
    };
    for (let b = 0; b < out.bones.length; b++) if (below(b)) setHead(out, b, add(c, scale(sub(headOf(out, b), c), k)));
  }
  return out;
}

/** A bone and everything below it turned about the bone's head by a world rotation (a raised rest arm: a T-pose). */
function rotateFrom(r: RigFixture, name: string, R: Q): RigFixture {
  const out = cloneRig(r);
  const top = idx(out, name);
  const c = headOf(out, top);
  const M = qToMat3(R);
  const inTree = (b: number): boolean => {
    for (let x = b; x >= 0; x = out.parents[x]) if (x === top) return true;
    return false;
  };
  for (let b = 0; b < out.bones.length; b++) {
    if (!inTree(b)) continue;
    const o = b * 16;
    for (let j = 0; j < 3; j++) {
      const col = [r.rest[o + j], r.rest[o + 4 + j], r.rest[o + 8 + j]];
      for (let i = 0; i < 3; i++) out.rest[o + i * 4 + j] = M[i * 3] * col[0] + M[i * 3 + 1] * col[1] + M[i * 3 + 2] * col[2];
    }
    setHead(out, b, add(c, qRotate(R, sub(headOf(r, b), c))));
  }
  return out;
}

/** The rig moved vertically so its lowest foot joint is back at the fixture's height (the rest pose stands on z = 0). */
function standOnFloor(r: RigFixture): RigFixture {
  const fix = fixtureSkeleton().skel;
  const ref = lowestFootJoint(fix, fix.restWorld);
  const s = buildSkeleton(r, MAKEHUMAN_MAPPING);
  const dz = ref - lowestFootJoint(s, s.restWorld);
  const out = cloneRig(r);
  for (let b = 0; b < out.bones.length; b++) out.rest[b * 16 + 11] += dz;
  return out;
}

const codes = (s: Skeleton): string[] => s.validation.issues.map((i) => i.code);

/**
 * Supported ranges for the tests. buildSkeleton applies no ranges unless given (none is exported by skeleton.ts), so
 * the tests pass the ones its comment describes: the body generator's plausible adult indices (fae-anthro 1.1.0)
 * widened by RANGE_MARGIN, plus a hip-height range of [0.6, 1.25] m (adult statures 1.40–2.10 m × hip height
 * 0.46–0.58 of stature) — a test-local assumption, not a value of the engine.
 */
const P = plausibleFor('1.1.0');
const widen = (r: readonly [number, number]): readonly [number, number] => [r[0] * (1 - RANGE_MARGIN), r[1] * (1 + RANGE_MARGIN)];
const RANGES: SupportedRanges = {
  cruralIndex: widen(P.cruralIndex),
  brachialIndex: widen(P.brachialIndex),
  intermembralIndex: widen(P.intermembralIndex),
  shoulderHipRatio: widen(P.shoulderHipRatio),
  legLength: [0.6, 1.25],
};

// ---------------------------------------------------------------------------------------------------------------
// poses

/** Deterministic pose: every bone of every mapped joint rotated by up to `amp` radians, a heading and a root offset. */
function randomPose(skel: Skeleton, seed: number, amp = 0.5, root: Xform = { q: qHeading(0.6), t: [1.2, -0.7, 0.05] }): MotionPose {
  const rnd = prng(seed);
  const pose = restPose(skel);
  pose.root = { q: [...root.q] as Q, t: [...root.t] as V3 };
  for (const bones of skel.joints.values()) for (const b of bones) pose.local[b] = qExp([(rnd() * 2 - 1) * amp, (rnd() * 2 - 1) * amp, (rnd() * 2 - 1) * amp]);
  return pose;
}

/** World transforms of a pose, and one bone's by name. */
const worldOf = (s: Skeleton, p: MotionPose) => worldTransforms(s, p);
const byName = (s: Skeleton, w: readonly Xform[], name: string): Xform => w[s.index.get(name)!];

function maxPositionError(a: Skeleton, wa: readonly Xform[], b: Skeleton, wb: readonly Xform[], names: readonly string[], kb = 1): number {
  let e = 0;
  for (const n of names) {
    const pa = byName(a, wa, n).t,
      pb = byName(b, wb, n).t;
    e = Math.max(e, dist([pa[0] * kb, pa[1] * kb, pa[2] * kb], pb));
  }
  return e;
}

/** Angle between two rotations, radians (atan2 form: acos of w near 1 would turn 1e-16 of rounding into 3e-8 rad). */
const rotationError = (a: Q, b: Q): number => {
  const d = qMul(a, qConj(b));
  return 2 * Math.atan2(Math.hypot(d[1], d[2], d[3]), Math.abs(d[0]));
};

const { skel: FIX, rig: RIG } = fixtureSkeleton();

// ---------------------------------------------------------------------------------------------------------------

describe('motion rig validation (G3)', () => {
  it('the fixture validates cleanly, also against the supported ranges', () => {
    expect(FIX.validation.ok).toBe(true);
    expect(FIX.validation.issues).toEqual([]);
    const s = buildSkeleton(loadRigFixture(), MAKEHUMAN_MAPPING, RANGES);
    expect(s.validation.ok).toBe(true);
    expect(s.validation.issues).toEqual([]);
  });

  it('(a) renamed bones: refused without a mapping (nothing guessed), valid with an explicit one', () => {
    const renamed = renameRig(RIG, 'mixamorig:');
    const implicit = buildSkeleton(renamed, MAKEHUMAN_MAPPING);
    expect(implicit.validation.ok).toBe(false);
    const missing = implicit.validation.issues.filter((i) => i.code === 'missing-bone' && i.severity === 'error').map((i) => i.joint);
    expect(new Set(missing)).toEqual(new Set(REQUIRED_JOINTS));
    expect(() => requireValid(implicit)).toThrow(/skeleton refused[\s\S]*not in the rig/);

    const explicit = buildSkeleton(renamed, prefixMapping(MAKEHUMAN_MAPPING, 'mixamorig:'), RANGES);
    expect(explicit.validation.ok).toBe(true);
    expect(explicit.validation.issues).toEqual([]);
    expect(requireValid(explicit)).toBe(explicit);
    expect(explicit.validation.measures).toEqual(FIX.validation.measures);
  });

  it('(b) a missing required bone: missing-bone error, refused; a missing optional bone: a warning', () => {
    const cut = buildSkeleton(removeBone(RIG, 'wrist.L'), MAKEHUMAN_MAPPING);
    expect(cut.validation.ok).toBe(false);
    const e = cut.validation.issues.find((i) => i.code === 'missing-bone');
    expect(e).toMatchObject({ severity: 'error', joint: 'hand.L', bones: ['wrist.L'] });
    expect(() => requireValid(cut)).toThrow(/required joint hand\.L: bone wrist\.L not in the rig/);

    const toe = buildSkeleton(removeBone(RIG, 'toe1-1.L'), MAKEHUMAN_MAPPING);
    expect(toe.validation.ok).toBe(true);
    expect(toe.validation.issues).toEqual([expect.objectContaining({ code: 'missing-bone', severity: 'warning', joint: 'toes.L', bones: ['toe1-1.L'] })]);
  });

  it('(c) extra bones: still valid; bones outside the canonical tree are listed as info', () => {
    const extra = addBones(RIG, [
      { name: 'prop.socket.L', parent: 'wrist.L', head: [0.52, -0.25, 1.0] },
      { name: 'cape.01', parent: 'spine01', head: [0, 0.12, 1.35] },
      { name: 'cape.02', parent: 'cape.01', head: [0, 0.16, 1.05] },
    ]);
    const s = buildSkeleton(extra, MAKEHUMAN_MAPPING, RANGES);
    expect(s.validation.ok).toBe(true);
    // under mapped joints: they follow them, nothing to report
    expect(s.validation.issues).toEqual([]);
    const top = buildSkeleton(addRootAbove(extra, 'Armature'), MAKEHUMAN_MAPPING, RANGES);
    expect(top.validation.ok).toBe(true);
    expect(top.validation.issues).toEqual([expect.objectContaining({ code: 'extra-bones', severity: 'info', bones: ['Armature'] })]);
  });

  it('(d) invalid hierarchies: invalid-hierarchy errors, buildSkeleton does not throw, requireValid refuses', () => {
    const variants: Array<[string, (r: RigFixture) => void]> = [
      ['cycle', (r) => (r.parents[idx(r, 'upperleg01.L')] = idx(r, 'upperleg02.L'))],
      ['parent after child', (r) => (r.parents[idx(r, 'foot.L')] = idx(r, 'foot.R'))],
      ['parent index out of range', (r) => (r.parents[10] = r.bones.length + 5)],
      ['two roots', (r) => (r.parents[idx(r, 'spine05')] = -1)],
      ['no root', (r) => (r.parents[0] = 3)],
      ['parents length', (r) => r.parents.pop()],
      ['rest length', (r) => r.rest.splice(-16, 16)],
      // non-integer parent indices pass every < / >= comparison; before the fix buildSkeleton threw a TypeError
      ['parent index NaN', (r) => (r.parents[10] = Number.NaN)],
      ['parent index null', (r) => ((r.parents as unknown as Array<number | null>)[10] = null)],
      ['parent index 2.5', (r) => (r.parents[10] = 2.5)],
    ];
    for (const [label, mutate] of variants) {
      const r = cloneRig(RIG);
      mutate(r);
      const hierarchy = hierarchyIssues(r).map((i) => i.code);
      expect(hierarchy, label).toContain('invalid-hierarchy');
      const s = buildSkeleton(r, MAKEHUMAN_MAPPING);
      expect(s.validation.ok, label).toBe(false);
      expect(codes(s), label).toContain('invalid-hierarchy');
      expect(() => requireValid(s), label).toThrow(/skeleton refused/);
      const rep = retargetReport(FIX, s);
      expect(rep.ok, label).toBe(false);
      expect(rep.issues.join('\n'), label).toMatch(/target skeleton failed validation[\s\S]*\[invalid-hierarchy\]/);
      expect(() => retargetPose(FIX, s, randomPose(FIX, 1)), label).toThrow(/retarget refused/);
    }
    const dup = cloneRig(RIG);
    dup.bones[idx(dup, 'toe2-1.L')] = 'foot.L';
    expect(codes(buildSkeleton(dup, MAKEHUMAN_MAPPING))).toContain('duplicate-bone');
  });

  it('(e) unusual proportions: out-of-range errors against the supported ranges', () => {
    const issuesOf = (r: RigFixture) => buildSkeleton(r, MAKEHUMAN_MAPPING, RANGES).validation.issues.filter((i) => i.code === 'out-of-range');
    // legs × 1.6 below the hip joints, standing on the floor again: the arms are short for the legs, the hips high
    const longLegs = issuesOf(standOnFloor(scaleBelow(RIG, ['upperleg01.L', 'upperleg01.R'], 1.6)));
    expect(longLegs.map((i) => i.measure).sort()).toEqual(['intermembralIndex', 'legLength']);
    const im = longLegs.find((i) => i.measure === 'intermembralIndex')!;
    expect(im.severity).toBe('error');
    expect(im.value).toBeCloseTo(FIX.validation.measures!.intermembralIndex / 1.6, 3);
    expect(im.range).toEqual(RANGES.intermembralIndex);
    // arms × 0.5 below the shoulder joints
    const shortArms = issuesOf(scaleBelow(RIG, ['upperarm01.L', 'upperarm01.R'], 0.5));
    expect(shortArms.map((i) => i.measure)).toEqual(['intermembralIndex']);
    expect(shortArms[0].value).toBeCloseTo(FIX.validation.measures!.intermembralIndex / 2, 3);
    // shins × 1.6 below the knees: the crural index
    const longShins = issuesOf(standOnFloor(scaleBelow(RIG, ['lowerleg01.L', 'lowerleg01.R'], 1.6)));
    expect(longShins.map((i) => i.measure)).toContain('cruralIndex');
    // a uniform giant keeps every index; only the leg length is out
    const giant = issuesOf(scaleRig(RIG, 1.6));
    expect(giant.map((i) => i.measure)).toEqual(['legLength']);
    // proportionIssues on its own agrees
    const m = buildSkeleton(scaleBelow(RIG, ['upperarm01.L', 'upperarm01.R'], 0.5), MAKEHUMAN_MAPPING).validation.measures!;
    expect(proportionIssues(m, RANGES).map((i) => i.measure)).toEqual(['intermembralIndex']);
  });
});

describe('motion retargeting (G3)', () => {
  const PREFIX = 'mixamorig:';
  const RENAMED = buildSkeleton(renameRig(RIG, PREFIX), prefixMapping(MAKEHUMAN_MAPPING, PREFIX));
  const METACARPALS = ['L', 'R'].flatMap((s) => [1, 2, 3, 4].map((k) => `metacarpal${k}.${s}`));

  it('(a) onto a renamed rig through an explicit mapping: the same world joints within 1e-9, and back', () => {
    const pose = randomPose(FIX, 7);
    const { pose: out, report } = retargetPose(FIX, RENAMED, pose);
    expect(report).toMatchObject({ ok: true, unmappedRequired: [], skippedJoints: [], resampledChains: [], scale: 1, groundCorrection: 0, issues: [] });
    expect(report.mappedJoints).toHaveLength(32);
    expect([...report.restHelpers].sort()).toEqual(METACARPALS.map((n) => PREFIX + n).sort());
    const ws = worldOf(FIX, pose),
      wt = worldOf(RENAMED, out);
    let e = 0;
    for (let b = 0; b < FIX.bones.length; b++) e = Math.max(e, dist(ws[b].t, wt[RENAMED.index.get(PREFIX + FIX.bones[b])!].t));
    expect(e).toBeLessThan(1e-9);
    // and back: the original pose
    const back = retargetPose(RENAMED, FIX, out).pose;
    const wb = worldOf(FIX, back);
    let er = 0,
      eq = 0;
    for (let b = 0; b < FIX.bones.length; b++) {
      er = Math.max(er, dist(ws[b].t, wb[b].t));
      eq = Math.max(eq, rotationError(ws[b].q, wb[b].q), rotationError(pose.local[b], back.local[b]));
    }
    expect(er).toBeLessThan(1e-9);
    expect(eq).toBeLessThan(1e-9);
    expect(dist(back.root.t, pose.root.t)).toBeLessThan(1e-9);
  });

  it('(a) is deterministic: the same input gives bit-identical output', () => {
    const pose = randomPose(FIX, 3);
    const a = retargetPose(FIX, RENAMED, pose);
    const b = retargetPose(FIX, RENAMED, clonePose(pose));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('(b) refuses a skeleton with a missing required bone, in either direction, with the reasons', () => {
    const cut = buildSkeleton(removeBone(RIG, 'wrist.L'), MAKEHUMAN_MAPPING);
    const pose = randomPose(FIX, 2);
    expect(() => retargetPose(FIX, cut, pose)).toThrow(/retarget refused[\s\S]*target: \[missing-bone\] required joint hand\.L[\s\S]*required joints not mapped: target:hand\.L/);
    const rep = retargetReport(FIX, cut);
    expect(rep.ok).toBe(false);
    expect(rep.unmappedRequired).toEqual(['target:hand.L']);
    expect(rep.issues[0]).toMatch(/target skeleton failed validation/);
    expect(retargetReport(cut, FIX).unmappedRequired).toEqual(['source:hand.L']);
    expect(() => retargetClip(cut, FIX, [])).toThrow(/retarget refused/);
    // a renamed rig mapped with the default names is refused, never matched by guessing
    const implicit = buildSkeleton(renameRig(RIG, PREFIX), MAKEHUMAN_MAPPING);
    expect(retargetReport(FIX, implicit).unmappedRequired).toEqual(REQUIRED_JOINTS.map((j) => `target:${j}`));
  });

  it('(b) a missing optional joint is skipped and reported, not dropped silently', () => {
    const noToes = buildSkeleton(removeBone(RIG, 'toe1-1.L'), MAKEHUMAN_MAPPING);
    const pose = randomPose(FIX, 4);
    const { pose: out, report } = retargetPose(FIX, noToes, pose);
    expect(report.ok).toBe(true);
    expect(report.skippedJoints).toEqual(['target:toes.L']);
    expect(report.issues).toContain('optional joints the target does not map are not transferred: toes.L');
    // the source's toe rotations are named as not transferred
    expect(report.issues.join('\n')).toMatch(/rotated and their motion is not transferred: toe1-1\.L, toe1-2\.L/);
    // the target's remaining toe bone keeps its rest basis; every transferred joint is in place
    expect(out.local[noToes.index.get('toe1-2.L')!]).toEqual([1, 0, 0, 0]);
    const names = [...FIX.joints.entries()].filter(([j]) => j !== 'toes.L').flatMap(([, bs]) => bs.map((b) => FIX.bones[b]));
    expect(maxPositionError(FIX, worldOf(FIX, pose), noToes, worldOf(noToes, out), names)).toBeLessThan(1e-9);
  });

  it('(c) extra bones are ignored: kept at rest on the target, their source rotations reported', () => {
    const extraRig = addRootAbove(
      addBones(RIG, [
        { name: 'prop.socket.L', parent: 'wrist.L', head: [0.52, -0.25, 1.0] },
        { name: 'cape.01', parent: 'spine01', head: [0, 0.12, 1.35] },
        { name: 'cape.02', parent: 'cape.01', head: [0, 0.16, 1.05] },
      ]),
      'Armature',
    );
    const EXTRA = buildSkeleton(extraRig, MAKEHUMAN_MAPPING);
    expect(EXTRA.validation.ok).toBe(true);
    const pose = randomPose(FIX, 5);
    const { pose: out, report } = retargetPose(FIX, EXTRA, pose);
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.restHelpers).toContain('Armature');
    for (const n of ['Armature', 'prop.socket.L', 'cape.01', 'cape.02']) expect(out.local[EXTRA.index.get(n)!]).toEqual([1, 0, 0, 0]);
    expect(maxPositionError(FIX, worldOf(FIX, pose), EXTRA, worldOf(EXTRA, out), FIX.bones)).toBeLessThan(1e-9);

    // the other way: the extra source bones rotated. The unmapped root's rotation reaches the target through the
    // pelvis (its world rotation and position are kept); the leaf props are named as not transferred.
    const src = randomPose(EXTRA, 6);
    src.local[EXTRA.index.get('Armature')!] = qAxisAngle([0, 0, 1], 0.4);
    src.local[EXTRA.index.get('cape.01')!] = qAxisAngle([1, 0, 0], 0.3);
    const r2 = retargetPose(EXTRA, FIX, src);
    expect(r2.report.ok).toBe(true);
    const notes = r2.report.issues.join('\n');
    expect(notes).toMatch(/rotated: Armature; the joints below them keep their world rotation/);
    expect(notes).toMatch(/rotated and their motion is not transferred: cape\.01/);
    expect(maxPositionError(EXTRA, worldOf(EXTRA, src), FIX, worldOf(FIX, r2.pose), FIX.bones)).toBeLessThan(1e-9);
  });

  it('(c) a helper between mapped joints follows its parent; the joint below keeps its exact world rotation', () => {
    const pose = randomPose(FIX, 8);
    const mc = FIX.index.get('metacarpal2.L')!;
    pose.local[mc] = qAxisAngle([1, 0, 0], 0.35);
    const { pose: out, report } = retargetPose(FIX, RENAMED, pose);
    expect(out.local[RENAMED.index.get(PREFIX + 'metacarpal2.L')!]).toEqual([1, 0, 0, 0]);
    expect(report.issues.join('\n')).toMatch(/rotated: metacarpal2\.L; the joints below them keep their world rotation, but their positions follow/);
    const ws = worldOf(FIX, pose),
      wt = worldOf(RENAMED, out);
    const f = FIX.index.get('finger3-1.L')!;
    expect(rotationError(ws[f].q, wt[RENAMED.index.get(PREFIX + 'finger3-1.L')!].q)).toBeLessThan(1e-9);
    expect(dist(ws[f].t, wt[RENAMED.index.get(PREFIX + 'finger3-1.L')!].t)).toBeGreaterThan(1e-4);
  });

  it('(e) refuses out-of-range proportions and a leg length that is not a hip height', () => {
    const shortArms = buildSkeleton(scaleBelow(RIG, ['upperarm01.L', 'upperarm01.R'], 0.5), MAKEHUMAN_MAPPING, RANGES);
    expect(() => retargetPose(FIX, shortArms, randomPose(FIX, 9))).toThrow(/target: \[out-of-range\] intermembralIndex/);
    // without ranges the long-legged rig (not re-stood on the floor) validates, but its hip height is not a leg length
    const longLegs = buildSkeleton(scaleBelow(RIG, ['upperleg01.L', 'upperleg01.R'], 1.6), MAKEHUMAN_MAPPING);
    expect(longLegs.validation.ok).toBe(true);
    const rep = retargetReport(FIX, longLegs);
    expect(rep.ok).toBe(false);
    expect(rep.issues.join('\n')).toMatch(new RegExp(`target leg length 0\\.9274 m is not a hip height: .* \\(plausible ${LEG_LENGTH_RATIO_RANGE[0]}–${LEG_LENGTH_RATIO_RANGE[1]}\\)`));
    // an explicit root scale is the caller's decision, and the report says so
    const forced = retargetReport(FIX, longLegs, { rootScale: 1.4 });
    expect(forced.ok).toBe(true);
    expect(forced.issues).toContain('root scale 1.4 given by the caller (leg lengths not used)');
    expect(retargetReport(FIX, longLegs, { rootScale: -1 }).ok).toBe(false);
  });

  it('refuses a pose that does not belong to the source skeleton', () => {
    const pose = randomPose(FIX, 10);
    expect(() => retargetPose(FIX, RENAMED, { ...pose, local: pose.local.slice(1) })).toThrow(/has 162 bone rotations, the source skeleton has 163/);
    const bad = clonePose(pose);
    bad.local[40] = [NaN, 0, 0, 0];
    expect(() => retargetPose(FIX, RENAMED, bad)).toThrow(/invalid rotation for bone toe5-3\.R/);
    const badRoot = clonePose(pose);
    badRoot.root.t[2] = Infinity;
    expect(() => retargetClip(FIX, RENAMED, [pose, badRoot])).toThrow(/frame 1 has a non-finite root/);
  });

  it('(f) onto a uniformly scaled rig (× 0.85): joint angles kept, positions and root motion scaled by 0.85', () => {
    const K = 0.85;
    const SMALL = buildSkeleton(scaleRig(RIG, K), MAKEHUMAN_MAPPING, RANGES);
    expect(SMALL.validation.ok).toBe(true);
    expect(SMALL.validation.measures!.legLength).toBeCloseTo(K * FIX.validation.measures!.legLength, 12);
    const axS = jointAxes(FIX),
      axT = jointAxes(SMALL);
    for (const seed of [11, 12, 13]) {
      const pose = randomPose(FIX, seed, 0.6, { q: qHeading(seed * 0.4), t: [0.3 * seed, -0.2 * seed, 0.04] });
      const { pose: out, report } = retargetPose(FIX, SMALL, pose);
      expect(report.ok).toBe(true);
      expect(report.scale).toBeCloseTo(K, 12);
      expect(out.root.q).toEqual(pose.root.q);
      expect(dist(out.root.t, scale(pose.root.t, K))).toBeLessThan(1e-9);
      const ws = worldOf(FIX, pose),
        wt = worldOf(SMALL, out);
      expect(maxPositionError(FIX, ws, SMALL, wt, FIX.bones, K)).toBeLessThan(1e-9);
      let worst = 0;
      for (const [j, a] of axS) {
        const ms = measureJoint(FIX, ws, a),
          mt = measureJoint(SMALL, wt, axT.get(j)!);
        worst = Math.max(worst, Math.abs(ms.flex - mt.flex), Math.abs(ms.abd - mt.abd), Math.abs(ms.twist - mt.twist));
      }
      expect(worst).toBeLessThan(1e-6);
    }
  });

  it('(f) a clip: root displacement scaled by 0.85 frame to frame, anatomical poses kept', () => {
    const K = 0.85;
    const SMALL = buildSkeleton(scaleRig(RIG, K), MAKEHUMAN_MAPPING);
    const axS = jointAxes(FIX),
      axT = jointAxes(SMALL);
    const frames: MotionPose[] = [];
    for (let i = 0; i < 12; i++) {
      const p = restPose(FIX);
      p.root = { q: qHeading(0.05 * i), t: [0.1 * i, -0.4 * i, 0.01 * Math.sin(i)] };
      setJoint(FIX, p, axS.get('thigh.L')!, { flex: 30 * Math.sin(i * 0.5), abd: 5, twist: 0 });
      setJoint(FIX, p, axS.get('shin.L')!, { flex: 20 + 20 * Math.sin(i * 0.5), abd: 0, twist: 0 });
      setJoint(FIX, p, axS.get('upperarm.R')!, { flex: 25 * Math.cos(i * 0.5), abd: 10, twist: 5 });
      setJoint(FIX, p, axS.get('spine')!, { flex: 8, abd: 0, twist: 4 * Math.sin(i) });
      frames.push(p);
    }
    const { poses, report } = retargetClip(FIX, SMALL, frames);
    expect(report.ok).toBe(true);
    expect(poses).toHaveLength(12);
    for (let i = 1; i < 12; i++) {
      const dS = sub(frames[i].root.t, frames[i - 1].root.t);
      const dT = sub(poses[i].root.t, poses[i - 1].root.t);
      expect(dist(dT, scale(dS, K))).toBeLessThan(1e-9);
    }
    for (const j of ['thigh.L', 'shin.L', 'upperarm.R', 'spine'] as CanonicalJoint[]) {
      const ms = measureJoint(FIX, worldOf(FIX, frames[5]), axS.get(j)!),
        mt = measureJoint(SMALL, worldOf(SMALL, poses[5]), axT.get(j)!);
      expect(Math.abs(ms.flex - mt.flex) + Math.abs(ms.abd - mt.abd) + Math.abs(ms.twist - mt.twist)).toBeLessThan(1e-6);
    }
    expect(retargetClip(FIX, SMALL, []).report.issues).toEqual(['empty clip: nothing was retargeted']);
  });

  it('a chain of a different length is resampled: the curve is kept, the next joint exact in rotation', () => {
    // a 3-bone spine (spine05, spine03, spine01) under the same joint centres
    const shortRig = removeBone(removeBone(RIG, 'spine04'), 'spine02');
    const map = { ...MAKEHUMAN_MAPPING, spine: ['spine05', 'spine03', 'spine01'] };
    const SHORT = buildSkeleton(shortRig, map, RANGES);
    expect(SHORT.validation.ok).toBe(true);
    // the 5-bone spine bent forward evenly, 6° per bone
    const pose = restPose(FIX);
    for (const b of FIX.joints.get('spine')!) pose.local[b] = qAxisAngle([1, 0, 0], 6 * DEG);
    const { pose: out, report } = retargetPose(FIX, SHORT, pose);
    expect(report.resampledChains).toEqual(['spine']);
    expect(report.issues).toContain('spine: 5 source bones onto 3 target bones, rotations resampled along the chain by rest length (exact only for equal counts)');
    const ws = worldOf(FIX, pose),
      wt = worldOf(SHORT, out);
    const neckS = ws[FIX.index.get('neck01')!],
      neckT = wt[SHORT.index.get('neck01')!];
    expect(rotationError(neckS.q, neckT.q)).toBeLessThan(1e-9);
    // the bend moves the neck ~20 cm; the resampled 3-bone chain puts it within 5 mm of the 5-bone one (2.2 mm measured)
    expect(dist(neckS.t, FIX.restWorld[FIX.index.get('neck01')!].t)).toBeGreaterThan(0.1);
    expect(dist(neckS.t, neckT.t)).toBeLessThan(0.005);
  });

  it('different rest poses are reported, not refused: the transfer keeps the rest difference', () => {
    // the target's left arm raised 40° in its rest pose (towards a T-pose)
    const RAISED = buildSkeleton(rotateFrom(RIG, 'upperarm01.L', qAxisAngle([0, 1, 0], -40 * DEG)), MAKEHUMAN_MAPPING, RANGES);
    expect(RAISED.validation.ok).toBe(true);
    const pose = restPose(FIX);
    const { pose: out, report } = retargetPose(FIX, RAISED, pose);
    expect(report.ok).toBe(true);
    const note = report.issues.find((i) => i.startsWith('rest poses differ at '))!;
    expect(note).toMatch(/upperarm\.L \(40\.0°\)/);
    // the rotation is about the forward axis: segments with a forward component (the bent forearm, the hand) turn less
    expect(note).toMatch(/forearm\.L \(2\d\.\d°\), hand\.L/);
    expect(note).not.toMatch(/\.R \(/);
    // a rest pose onto a rest pose: the target arm stays in its own (raised) rest
    expect(Math.max(...out.local.map((q) => rotationError(q, [1, 0, 0, 0])))).toBeLessThan(1e-9);
    const elbowS = worldOf(FIX, pose)[FIX.index.get('lowerarm01.L')!].t,
      elbowT = worldOf(RAISED, out)[RAISED.index.get('lowerarm01.L')!].t;
    expect(elbowT[2] - elbowS[2]).toBeGreaterThan(0.1);
  });

  it('feetOnGround keeps planted feet on the floor across different leg proportions', () => {
    // a target with shins × 1.15, standing on the floor (valid, inside the ranges)
    const TALL = buildSkeleton(standOnFloor(scaleBelow(RIG, ['lowerleg01.L', 'lowerleg01.R'], 1.15)), MAKEHUMAN_MAPPING, RANGES);
    expect(TALL.validation.ok).toBe(true);
    // a crouch: the pelvis lowered 15 cm with both feet kept on their standing anchors
    const sp = stanceParams(FIX, 0);
    const { pose } = neutralStance(FIX, sp, { x: 0.4, y: 0.2, heading: 0.3 }, 0);
    const ws0 = worldOf(FIX, pose);
    const anchors = { L: ws0[FIX.index.get('foot.L')!], R: ws0[FIX.index.get('foot.R')!] };
    const crouch = clonePose(pose);
    crouch.root = { q: crouch.root.q, t: [crouch.root.t[0], crouch.root.t[1], crouch.root.t[2] - 0.15] };
    plantFeet(FIX, crouch, anchors);
    const ws = worldOf(FIX, crouch);
    const standS = lowestFootJoint(FIX, FIX.restWorld),
      standT = lowestFootJoint(TALL, TALL.restWorld);
    const clearS = lowestFootJoint(FIX, ws) - standS;
    const plain = retargetPose(FIX, TALL, crouch);
    const grounded = retargetPose(FIX, TALL, crouch, { feetOnGround: true });
    const k = grounded.report.scale;
    const clearPlain = lowestFootJoint(TALL, worldOf(TALL, plain.pose)) - standT;
    const clearGrounded = lowestFootJoint(TALL, worldOf(TALL, grounded.pose)) - standT;
    // without the option the different proportions lift or sink the feet; with it they keep the source's clearance
    expect(Math.abs(clearPlain - k * clearS)).toBeGreaterThan(1e-3);
    expect(Math.abs(clearGrounded - k * clearS)).toBeLessThan(1e-9);
    expect(grounded.report.groundCorrection).toBeCloseTo(k * clearS - clearPlain, 12);
    expect(plain.report.groundCorrection).toBe(0);
    // the option only moves the root vertically
    expect(grounded.pose.local).toEqual(plain.pose.local);
    expect(grounded.pose.root.t.slice(0, 2)).toEqual(plain.pose.root.t.slice(0, 2));
  });
});
