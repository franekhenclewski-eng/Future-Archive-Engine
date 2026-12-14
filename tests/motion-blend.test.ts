import { describe, expect, it } from 'vitest';
import { fixtureSkeleton } from './motion-fixture.js';
import { jointAxes, setJoint, type AnatomicalAngles } from '../src/engines/motion/anatomy.js';
import { DEG, dist, qAxisAngle, qConj, qHeading, qMul, xIdentity, type Q, type Xform } from '../src/engines/motion/math.js';
import { CANONICAL_JOINTS, clonePose, restPose, worldTransforms, type CanonicalJoint, type MotionPose, type Skeleton } from '../src/engines/motion/skeleton.js';
import {
  LOWER_BODY,
  UPPER_BODY,
  bakeClip,
  blendLayers,
  clipDuration,
  crossfade,
  crossfadeClips,
  crossfadeWeight,
  invertMask,
  lowerBodyMask,
  maskFromJoints,
  maskFromSpec,
  sampleClip,
  splitBody,
  upperBodyMask,
  type MotionClip,
} from '../src/engines/motion/blend.js';

const { skel } = fixtureSkeleton();
const axes = jointAxes(skel);
const N = skel.bones.length;
const ROOT_BONE = skel.parents.findIndex((p) => p < 0);
const bonesOf = (j: CanonicalJoint): readonly number[] => skel.joints.get(j) ?? [];

/** A pose from anatomical angles (degrees) on the fixture rig. */
function posed(angles: Partial<Record<CanonicalJoint, Required<AnatomicalAngles>>>, root: Xform = xIdentity()): MotionPose {
  const p = restPose(skel);
  p.root = { q: [...root.q] as Q, t: [...root.t] as [number, number, number] };
  for (const [j, a] of Object.entries(angles) as Array<[CanonicalJoint, Required<AnatomicalAngles>]>) setJoint(skel, p, axes.get(j)!, a);
  return p;
}

const A = (flex: number, abd = 0, twist = 0): Required<AnatomicalAngles> => ({ flex, abd, twist });

/** A mid-stride pose: legs apart, arms swinging, the trunk turned a little. */
const strideA = posed(
  {
    'thigh.L': A(30),
    'shin.L': A(20),
    'thigh.R': A(-15),
    'shin.R': A(35),
    'upperarm.L': A(-20, 10),
    'upperarm.R': A(25, 10),
    'forearm.L': A(30),
    'forearm.R': A(15),
    spine: A(5, 0, 8),
    pelvis: A(0, 0, -4),
  },
  { q: qHeading(0.1), t: [0, 0, -0.02] },
);
/** The other half of the stride (mirrored roughly). */
const strideB = posed(
  {
    'thigh.L': A(-15),
    'shin.L': A(35),
    'thigh.R': A(30),
    'shin.R': A(20),
    'upperarm.L': A(25, 10),
    'upperarm.R': A(-20, 10),
    'forearm.L': A(15),
    'forearm.R': A(30),
    spine: A(5, 0, -8),
    pelvis: A(0, 0, 4),
  },
  { q: qHeading(0.1), t: [0, -0.35, -0.01] },
);
/** A reach: right arm up and forward, trunk bent and turned, knees soft. */
const reach = posed(
  {
    'thigh.L': A(10),
    'shin.L': A(15),
    'thigh.R': A(5),
    'shin.R': A(10),
    'upperarm.R': A(90, 20, 10),
    'forearm.R': A(10),
    'upperarm.L': A(5, 15),
    spine: A(25, 5, -15),
    neck: A(-10, 0, 10),
    pelvis: A(8, 0, 0),
  },
  { q: qHeading(-0.3), t: [0.2, -0.1, -0.05] },
);

/** Every number of a pose, in order (root rotation, root translation, bases). */
function flatten(p: MotionPose): Float64Array {
  return Float64Array.from([...p.root.q, ...p.root.t, ...p.local.flat()]);
}
const bitEqual = (a: Float64Array, b: Float64Array): boolean => a.length === b.length && Buffer.from(a.buffer).equals(Buffer.from(b.buffer));

/** Largest distance between the same bone's world joint centre in two poses, metres. */
function maxJointDisplacement(s: Skeleton, a: MotionPose, b: MotionPose): number {
  const wa = worldTransforms(s, a),
    wb = worldTransforms(s, b);
  let m = 0;
  for (let i = 0; i < wa.length; i++) m = Math.max(m, dist(wa[i].t, wb[i].t));
  return m;
}

/** Rotation angle between two unit quaternions (radians), sign-agnostic; atan2 keeps it accurate near 0 (acos does not). */
function angleBetween(a: Q, b: Q): number {
  const d = qMul(qConj(a), b);
  return 2 * Math.atan2(Math.hypot(d[1], d[2], d[3]), Math.abs(d[0]));
}

function expectPoseClose(a: MotionPose, b: MotionPose, tol = 1e-12): void {
  for (let i = 0; i < a.local.length; i++) expect(angleBetween(a.local[i], b.local[i])).toBeLessThan(tol * 10);
  expect(angleBetween(a.root.q, b.root.q)).toBeLessThan(tol * 10);
  expect(dist(a.root.t, b.root.t)).toBeLessThan(tol);
}

describe('crossfade (poses)', () => {
  it('returns copies of its inputs exactly at w = 0 and w = 1 (and clamps outside)', () => {
    const before = [flatten(strideA), flatten(reach)];
    const c0 = crossfade(strideA, reach, 0);
    const c1 = crossfade(strideA, reach, 1);
    expect(bitEqual(flatten(c0), flatten(strideA))).toBe(true);
    expect(bitEqual(flatten(c1), flatten(reach))).toBe(true);
    expect(c0).not.toBe(strideA);
    expect(c0.local[3]).not.toBe(strideA.local[3]);
    expect(c0.root.t).not.toBe(strideA.root.t);
    expect(bitEqual(flatten(crossfade(strideA, reach, -0.5)), flatten(strideA))).toBe(true);
    expect(bitEqual(flatten(crossfade(strideA, reach, 1.5)), flatten(reach))).toBe(true);
    // inputs untouched
    expect(bitEqual(flatten(strideA), before[0])).toBe(true);
    expect(bitEqual(flatten(reach), before[1])).toBe(true);
  });

  it('interpolates halfway per bone and on the root at w = 0.5', () => {
    const m = crossfade(strideA, reach, 0.5);
    for (let b = 0; b < N; b++) {
      const da = angleBetween(strideA.local[b], m.local[b]);
      const db = angleBetween(m.local[b], reach.local[b]);
      expect(Math.abs(da - db)).toBeLessThan(1e-7);
    }
    expect(m.root.t[0]).toBeCloseTo(0.1, 12);
    expect(m.root.t[1]).toBeCloseTo(-0.05, 12);
    expect(angleBetween(m.root.q, qHeading(-0.1))).toBeLessThan(1e-9);
  });

  it('refuses poses of different skeletons and a NaN weight', () => {
    const short: MotionPose = { root: xIdentity(), local: strideA.local.slice(1) };
    expect(() => crossfade(strideA, short, 0.5)).toThrow(/bones/);
    expect(() => crossfade(strideA, reach, Number.NaN)).toThrow(/NaN/);
  });
});

describe('sampleClip', () => {
  const thigh = bonesOf('thigh.L')[0];
  const axis = [0.3, 0.8, -0.2];
  const frame = (deg: number, x: number): MotionPose => {
    const p = restPose(skel);
    p.local[thigh] = qAxisAngle(axis, deg * DEG);
    p.root = { q: qHeading(deg * DEG * 0.1), t: [x, 0, 0] };
    return p;
  };
  const clip: MotionClip = { name: 'swing', fps: 30, frames: [frame(0, 0), frame(40, 0.3), frame(10, 0.6)] };

  it('returns frames exactly at frame times and interpolates between them', () => {
    for (let k = 0; k < 3; k++) expect(bitEqual(flatten(sampleClip(clip, k / 30)), flatten(clip.frames[k]))).toBe(true);
    const mid = sampleClip(clip, 0.5 / 30);
    expect(angleBetween(mid.local[thigh], qAxisAngle(axis, 20 * DEG))).toBeLessThan(1e-9);
    expect(mid.root.t[0]).toBeCloseTo(0.15, 12);
    expect(angleBetween(mid.root.q, qHeading(2 * DEG))).toBeLessThan(1e-9);
    const quarter = sampleClip(clip, 1.25 / 30);
    expect(angleBetween(quarter.local[thigh], qAxisAngle(axis, 32.5 * DEG))).toBeLessThan(1e-9);
    expect(quarter.root.t[0]).toBeCloseTo(0.375, 12);
    // untouched bones stay at rest
    expect(mid.local[bonesOf('thigh.R')[0]]).toEqual([1, 0, 0, 0]);
  });

  it('clamps at the ends by default', () => {
    expect(bitEqual(flatten(sampleClip(clip, -1)), flatten(clip.frames[0]))).toBe(true);
    expect(bitEqual(flatten(sampleClip(clip, 10)), flatten(clip.frames[2]))).toBe(true);
    expect(clipDuration(clip)).toBeCloseTo(2 / 30, 15);
    expect(clipDuration(clip, { loop: true })).toBeCloseTo(3 / 30, 15);
  });

  it('wraps when looping: the last frame blends into the first and the period is frames / fps', () => {
    const wrapMid = sampleClip(clip, 2.5 / 30, { loop: true });
    expect(angleBetween(wrapMid.local[thigh], qAxisAngle(axis, 5 * DEG))).toBeLessThan(1e-9);
    expect(wrapMid.root.t[0]).toBeCloseTo(0.3, 12);
    const period = 3 / 30;
    for (const t of [0.013, 0.05, 0.091]) {
      const p0 = sampleClip(clip, t, { loop: true });
      expectPoseClose(sampleClip(clip, t + period, { loop: true }), p0, 1e-9);
      expectPoseClose(sampleClip(clip, t + 7 * period, { loop: true }), p0, 1e-9);
      expectPoseClose(sampleClip(clip, t - 2 * period, { loop: true }), p0, 1e-9);
    }
    expect(bitEqual(flatten(sampleClip(clip, 4 * period, { loop: true })), flatten(clip.frames[0]))).toBe(true);
  });

  it('takes the shortest arc between frames stored in opposite hemispheres', () => {
    const q30 = qAxisAngle(axis, 30 * DEG);
    const f1 = restPose(skel);
    f1.local[thigh] = [-q30[0], -q30[1], -q30[2], -q30[3]];
    const c: MotionClip = { fps: 10, frames: [frame(10, 0), f1] };
    const mid = sampleClip(c, 0.05);
    expect(angleBetween(mid.local[thigh], qAxisAngle(axis, 20 * DEG))).toBeLessThan(1e-9);
  });

  it('handles a single-frame clip and refuses an empty clip, a bad fps or a non-finite time', () => {
    const one: MotionClip = { fps: 24, frames: [strideA] };
    expect(bitEqual(flatten(sampleClip(one, 3.3, { loop: true })), flatten(strideA))).toBe(true);
    expect(() => sampleClip({ fps: 24, frames: [] }, 0)).toThrow(/no frames/);
    expect(() => sampleClip({ fps: 0, frames: [strideA] }, 0)).toThrow(/fps/);
    expect(() => sampleClip(clip, Number.NaN)).toThrow(/not finite/);
  });
});

describe('crossfadeWeight and crossfadeClips', () => {
  it('eases from 0 to 1 with zero slope at both ends', () => {
    for (const curve of ['smoothstep', 'smootherstep'] as const) {
      expect(crossfadeWeight(0.9, 1, 0.4, curve)).toBe(0);
      expect(crossfadeWeight(1, 1, 0.4, curve)).toBe(0);
      expect(crossfadeWeight(1.2, 1, 0.4, curve)).toBeCloseTo(0.5, 12);
      expect(crossfadeWeight(1.4, 1, 0.4, curve)).toBe(1);
      expect(crossfadeWeight(2, 1, 0.4, curve)).toBe(1);
      const h = 1e-3 * 0.4;
      expect(crossfadeWeight(1 + h, 1, 0.4, curve)).toBeLessThan(1e-5);
      expect(1 - crossfadeWeight(1.4 - h, 1, 0.4, curve)).toBeLessThan(1e-5);
      let prev = 0;
      for (let k = 0; k <= 100; k++) {
        const w = crossfadeWeight(1 + (0.4 * k) / 100, 1, 0.4, curve);
        expect(w).toBeGreaterThanOrEqual(prev);
        prev = w;
      }
    }
    expect(crossfadeWeight(0.999, 1, 0, 'smoothstep')).toBe(0);
    expect(crossfadeWeight(1, 1, 0, 'smoothstep')).toBe(1);
    expect(() => crossfadeWeight(1, 1, -0.1)).toThrow(/duration/);
    expect(() => crossfadeWeight(1, 1, 0.2, 'linear' as never)).toThrow(/curve/);
  });

  // a one-second stride cycle and a reach that settles over a second: speeds of real motion (hands ~1–2 m/s)
  const walk: MotionClip = { name: 'walk', fps: 2, frames: [strideA, strideB] };
  const reachClip: MotionClip = { name: 'reach', fps: 2, frames: [crossfade(strideA, reach, 0.6), reach, crossfade(reach, strideB, 0.2)] };

  it('is exactly clip A before the transition and exactly clip B after it', () => {
    const f = crossfadeClips(walk, reachClip, 0.2, 0.3, { loopA: true, bOffset: 0.01 });
    for (const t of [0, 0.07, 0.2]) expect(bitEqual(flatten(f(t)), flatten(sampleClip(walk, t, { loop: true })))).toBe(true);
    for (const t of [0.5, 0.6, 1.3]) expect(bitEqual(flatten(f(t)), flatten(sampleClip(reachClip, t - 0.2 + 0.01)))).toBe(true);
  });

  it('is continuous: a small time step moves no joint far, unlike a cut', () => {
    const start = 0.2,
      duration = 0.4,
      dt = 1e-3;
    for (const curve of ['smoothstep', 'smootherstep'] as const) {
      const f = crossfadeClips(walk, reachClip, start, duration, { curve, loopA: true });
      let worst = 0;
      let prev = f(start - 0.05);
      for (let k = 1; k <= Math.round((duration + 0.1) / dt); k++) {
        const cur = f(start - 0.05 + k * dt);
        worst = Math.max(worst, maxJointDisplacement(skel, prev, cur));
        prev = cur;
      }
      // the clips themselves move up to ~1.5 m/s at the hands; the eased fade adds at most ~2 × (pose gap) / duration
      expect(worst).toBeLessThan(0.01);
      // straddling both ends of the fade: no jump
      expect(maxJointDisplacement(skel, f(start - 1e-6), f(start + 1e-6))).toBeLessThan(1e-4);
      expect(maxJointDisplacement(skel, f(start + duration - 1e-6), f(start + duration + 1e-6))).toBeLessThan(1e-4);
    }
    // control: a cut between the same clips jumps by decimetres, so the measure does detect a discontinuity
    const cut = crossfadeClips(walk, reachClip, start, 0, { loopA: true });
    expect(maxJointDisplacement(skel, cut(start - 1e-6), cut(start + 1e-6))).toBeGreaterThan(0.1);
  });

  it('bakes into a clip whose frames are the transition sampled at k / fps', () => {
    const f = crossfadeClips(walk, reachClip, 0.1, 0.2, { loopA: true });
    const baked = bakeClip(f, 30, 12, { name: 'walk-to-reach' });
    expect(baked.name).toBe('walk-to-reach');
    expect(baked.frames).toHaveLength(12);
    for (let k = 0; k < 12; k++) expect(bitEqual(flatten(baked.frames[k]), flatten(f(k / 30)))).toBe(true);
    for (let k = 0; k < 12; k++) expect(bitEqual(flatten(sampleClip(baked, k / 30)), flatten(baked.frames[k]))).toBe(true);
    expect(() => bakeClip(f, 30, 0)).toThrow(/frame count/);
  });
});

describe('bone masks', () => {
  const lower = lowerBodyMask(skel);
  const upper = upperBodyMask(skel);
  const legs = (['hip', 'thigh', 'shin', 'foot', 'toes'] as const).flatMap((j) => (['L', 'R'] as const).map((s) => `${j}.${s}` as CanonicalJoint));
  const arms = (['shoulder', 'upperarm', 'forearm', 'hand', 'thumb', 'index', 'middle', 'ring', 'pinky'] as const).flatMap((j) => (['L', 'R'] as const).map((s) => `${j}.${s}` as CanonicalJoint));

  it('lower body: pelvis, both thigh chains, shins, feet and toes; no spine, arms or head', () => {
    expect(lower[ROOT_BONE]).toBe(1);
    for (const j of ['pelvis', ...legs] as CanonicalJoint[]) {
      expect(bonesOf(j).length).toBeGreaterThan(0);
      for (const b of bonesOf(j)) expect(lower[b]).toBe(1);
    }
    for (const j of ['spine', 'neck', 'head', ...arms] as CanonicalJoint[]) for (const b of bonesOf(j)) expect(lower[b]).toBe(0);
  });

  it('upper body: spine, neck, head, shoulders, arms and fingers; no pelvis or legs', () => {
    expect(upper[ROOT_BONE]).toBe(0);
    for (const j of ['spine', 'neck', 'head', ...arms] as CanonicalJoint[]) for (const b of bonesOf(j)) expect(upper[b]).toBe(1);
    for (const j of ['pelvis', ...legs] as CanonicalJoint[]) for (const b of bonesOf(j)) expect(upper[b]).toBe(0);
  });

  it('upper and lower body partition the fixture rig', () => {
    for (let b = 0; b < N; b++) expect(upper[b] + lower[b]).toBe(1);
    expect(Array.from(invertMask(upper))).toEqual(Array.from(lower));
    expect(Array.from(maskFromSpec(skel, UPPER_BODY))).toEqual(Array.from(upper));
    expect(Array.from(maskFromSpec(skel, LOWER_BODY))).toEqual(Array.from(lower));
  });

  it('maskFromJoints: chain only or with descendants, with a weight, one side only', () => {
    const chain = maskFromJoints(skel, ['upperarm.L'], { includeDescendants: false, weight: 0.5 });
    for (const b of bonesOf('upperarm.L')) expect(chain[b]).toBe(0.5);
    for (const b of bonesOf('forearm.L')) expect(chain[b]).toBe(0);
    expect(chain.reduce((s, w) => s + (w > 0 ? 1 : 0), 0)).toBe(bonesOf('upperarm.L').length);
    const arm = maskFromJoints(skel, ['upperarm.L'], { weight: 0.5 });
    for (const j of ['upperarm.L', 'forearm.L', 'hand.L', 'index.L', 'thumb.L'] as CanonicalJoint[]) for (const b of bonesOf(j)) expect(arm[b]).toBe(0.5);
    for (const j of ['upperarm.R', 'hand.R', 'shoulder.L', 'spine'] as CanonicalJoint[]) for (const b of bonesOf(j)) expect(arm[b]).toBe(0);
    expect(() => maskFromJoints(skel, ['hand.L'], { weight: 1.5 })).toThrow(/outside/);
  });
});

describe('blendLayers', () => {
  const all = new Float64Array(N).fill(1);

  it('additive: adding the reference onto a base returns the base', () => {
    const out = blendLayers(skel, strideA, [{ pose: reach, reference: reach, mask: all, weight: 1, mode: 'additive', rootWeight: 1 }]);
    expectPoseClose(out, strideA);
    expect(maxJointDisplacement(skel, out, strideA)).toBeLessThan(1e-12);
  });

  it('additive: adding a pose onto its own reference gives the pose; half weight gives half the change', () => {
    const out = blendLayers(skel, strideA, [{ pose: reach, reference: strideA, mask: all, weight: 1, mode: 'additive', rootWeight: 1 }]);
    expectPoseClose(out, reach, 1e-12);
    const thigh = bonesOf('thigh.L')[0];
    const base = restPose(skel);
    const layerPose = restPose(skel);
    layerPose.local[thigh] = qAxisAngle([1, 0, 0], 40 * DEG);
    const half = blendLayers(skel, base, [{ pose: layerPose, mask: all, weight: 0.5, mode: 'additive' }]);
    expect(angleBetween(half.local[thigh], qAxisAngle([1, 0, 0], 20 * DEG))).toBeLessThan(1e-9);
    // the default reference is the rest pose: a rest-pose layer adds nothing
    expectPoseClose(blendLayers(skel, reach, [{ pose: restPose(skel), mask: all, weight: 1, mode: 'additive' }]), reach);
  });

  it('override: full weight copies the masked bones, others stay; weight 0 changes nothing; later layers win', () => {
    const upper = upperBodyMask(skel);
    const out = blendLayers(skel, strideA, [{ pose: reach, mask: upper, weight: 1, mode: 'override' }]);
    for (let b = 0; b < N; b++) expect(out.local[b]).toEqual(upper[b] === 1 ? reach.local[b] : strideA.local[b]);
    // root follows the lower body by default: an upper-body layer does not move it
    expect(out.root).toEqual(strideA.root);
    const lowerLayer = blendLayers(skel, strideA, [{ pose: reach, mask: lowerBodyMask(skel), weight: 1, mode: 'override' }]);
    expect(lowerLayer.root).toEqual(reach.root);
    expect(bitEqual(flatten(blendLayers(skel, strideA, [{ pose: reach, mask: all, weight: 0, mode: 'override' }])), flatten(strideA))).toBe(true);
    const twice = blendLayers(skel, strideA, [
      { pose: reach, mask: all, weight: 1, mode: 'override' },
      { pose: strideB, mask: all, weight: 1, mode: 'override' },
    ]);
    expect(bitEqual(flatten(twice), flatten(strideB))).toBe(true);
    const halfway = blendLayers(skel, strideA, [{ pose: reach, mask: all, weight: 0.5, mode: 'override' }]);
    expectPoseClose(halfway, crossfade(strideA, reach, 0.5), 1e-15);
  });

  it('is pure and refuses malformed layers', () => {
    const before = flatten(strideA);
    blendLayers(skel, strideA, [{ pose: reach, mask: all, weight: 0.7, mode: 'additive', reference: strideB, rootWeight: 0.3 }]);
    expect(bitEqual(flatten(strideA), before)).toBe(true);
    expect(() => blendLayers(skel, strideA, [{ pose: reach, mask: new Float64Array(3), weight: 1, mode: 'override' }])).toThrow(/mask/);
    expect(() => blendLayers(skel, strideA, [{ pose: reach, mask: all, weight: 2, mode: 'override' }])).toThrow(/weight/);
    expect(() => blendLayers(skel, strideA, [{ pose: reach, mask: all, weight: 1, mode: 'override', reference: strideB }])).toThrow(/reference/);
    expect(() => blendLayers(skel, strideA, [{ pose: reach, mask: all, weight: 1, mode: 'blend' as never }])).toThrow(/mode/);
  });
});

describe('splitBody', () => {
  it('keeps the legs from the lower pose and the hands from the upper pose when roots match', () => {
    // same root placement and pelvis, different legs, spine, arms and head
    const upperPose = clonePose(reach);
    upperPose.root = { q: [...strideA.root.q] as Q, t: [...strideA.root.t] as [number, number, number] };
    upperPose.local[ROOT_BONE] = [...strideA.local[ROOT_BONE]] as Q;
    const out = splitBody(skel, strideA, upperPose);
    const w = worldTransforms(skel, out),
      wl = worldTransforms(skel, strideA),
      wu = worldTransforms(skel, upperPose);
    const lower = lowerBodyMask(skel);
    for (let b = 0; b < N; b++) expect(dist(w[b].t, (lower[b] ? wl : wu)[b].t)).toBeLessThan(1e-12);
    for (const j of ['hand.L', 'hand.R', 'head'] as const) {
      const b = bonesOf(j)[0];
      expect(dist(w[b].t, wu[b].t)).toBeLessThan(1e-12);
      expect(dist(w[b].t, wl[b].t)).toBeGreaterThan(0.02);
    }
    for (const j of ['foot.L', 'foot.R', 'shin.L', 'toes.R'] as const) {
      const b = bonesOf(j)[0];
      expect(dist(w[b].t, wl[b].t)).toBeLessThan(1e-12);
      expect(dist(w[b].t, wu[b].t)).toBeGreaterThan(0.02);
    }
  });

  it('takes the root placement from the lower pose', () => {
    const out = splitBody(skel, strideA, reach, { upperMask: upperBodyMask(skel) });
    expect(out.root).toEqual(strideA.root);
    expect(out.local[ROOT_BONE]).toEqual(strideA.local[ROOT_BONE]);
  });
});

describe('determinism', () => {
  const run = (s: Skeleton): Float64Array => {
    const walk: MotionClip = { fps: 30, frames: [strideA, strideB] };
    const reachClip: MotionClip = { fps: 30, frames: [strideB, reach] };
    const baked = bakeClip(crossfadeClips(walk, reachClip, 0.05, 0.1, { loopA: true }), 30, 9);
    const layered = baked.frames.map((p, k) =>
      blendLayers(s, splitBody(s, p, sampleClip(walk, k / 47, { loop: true })), [
        { pose: reach, reference: strideB, mask: maskFromJoints(s, ['spine'], { weight: 0.4 }), weight: 0.8, mode: 'additive' },
      ]),
    );
    return Float64Array.from(layered.flatMap((p) => Array.from(flatten(p))));
  };

  it('gives bit-identical results on two runs (and on a freshly built skeleton)', () => {
    const a = run(skel);
    const b = run(skel);
    const c = run(fixtureSkeleton().skel);
    expect(a.length).toBe(9 * (7 + 4 * N));
    expect(bitEqual(a, b)).toBe(true);
    expect(bitEqual(a, c)).toBe(true);
    expect(a.every(Number.isFinite)).toBe(true);
  });

  it('covers every canonical joint the fixture maps with exactly one of the two body masks', () => {
    const upper = upperBodyMask(skel),
      lower = lowerBodyMask(skel);
    for (const j of CANONICAL_JOINTS) for (const b of bonesOf(j)) expect(upper[b] + lower[b]).toBe(1);
  });
});
