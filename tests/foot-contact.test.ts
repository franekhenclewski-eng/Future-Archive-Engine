/** Foot contact: planted-feet leg IK (character/runtime/contact.ts) and the foot-slide measurement (foot-contact.ts). */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { captureFeet, legsChanged, pinFeet, stanceLockWeight, steppingSegmentStart } from '../src/engines/character/runtime/contact.js';
import { parseProductionSpec } from '../src/core/schema.js';
import { buildPayload } from '../src/engines/render/host/index.js';
import { QUALITY } from '../src/engines/render/index.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { clone, loadArchive001 } from './helpers.js';
import { restPose, type JointName } from '../src/engines/character/runtime/clips.js';
import { measureFootContact, type FootSample, type Vec3 } from '../src/engines/character/foot-contact.js';

/** A root, pelvis and two legs with the procedural rig's layout (hip → knee → ankle → toe, Y up, +Z forward). */
function legs(heading = 0, floor = 0) {
  const root = new THREE.Group();
  root.position.set(0.3, floor, -0.2);
  root.rotation.y = heading;
  const J = {} as Record<JointName, THREE.Group>;
  const mk = (name: JointName, parent: THREE.Object3D, p: Vec3) => {
    const g = new THREE.Group();
    g.position.set(...p);
    parent.add(g);
    J[name] = g;
    return g;
  };
  const pelvis = mk('pelvis', root, [0, 0.93, 0]);
  for (const [s, x] of [
    ['L', 0.09],
    ['R', -0.09],
  ] as const) {
    const hip = mk(`hip${s}`, pelvis, [x, -0.05, 0]);
    const knee = mk(`knee${s}`, hip, [0, -0.42, 0]);
    const ankle = mk(`ankle${s}`, knee, [0, -0.4, 0]);
    mk(`toe${s}`, ankle, [0, -0.06, 0.1]);
    knee.rotation.x = 0.06; // the idle's slight knee flexion
  }
  root.updateMatrixWorld(true);
  return { root, J };
}

/** the reach lean of character.ts at full strength (lean 0.32): hips flexed, pelvis back */
function lean(J: Record<JointName, THREE.Group>, l = 0.32, H = 1.75) {
  J.hipL.rotation.x -= l * 0.35;
  J.hipR.rotation.x -= l * 0.35;
  J.pelvis.position.z -= l * 0.04 * H;
}

const pos = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

describe('foot contact: planted feet under the reach lean', () => {
  it.each([0, 1.2, Math.PI, -Math.PI / 2])('keeps both ankles and foot orientations where the stance put them (heading %f)', (h) => {
    const { root, J } = legs(h);
    const plants = captureFeet(root, J);
    lean(J);
    root.updateMatrixWorld(true);
    const slid = pos(J.ankleL).distanceTo(plants.L.ankle);
    expect(slid).toBeGreaterThan(0.05); // the defect: the lean swings the legs, the foot slides forward
    const miss = pinFeet(root, J, plants, 1);
    for (const s of ['L', 'R'] as const) {
      expect(pos(J[`ankle${s}`]).distanceTo(plants[s].ankle)).toBeLessThan(1e-4);
      expect(miss[s]).toBeLessThan(1e-4);
      expect(J[`ankle${s}`].getWorldQuaternion(new THREE.Quaternion()).angleTo(plants[s].quat)).toBeLessThan(1e-4);
      // bones keep their lengths, the knee still bends forward (never backwards)
      expect(pos(J[`knee${s}`]).distanceTo(pos(J[`hip${s}`]))).toBeCloseTo(0.42, 6);
      expect(pos(J[`ankle${s}`]).distanceTo(pos(J[`knee${s}`]))).toBeCloseTo(0.4, 6);
      const fwd = new THREE.Vector3(Math.sin(h), 0, Math.cos(h));
      const kneeAhead = pos(J[`knee${s}`])
        .sub(pos(J[`hip${s}`]).lerp(pos(J[`ankle${s}`]), 0.5))
        .dot(fwd);
      expect(kneeAhead).toBeGreaterThan(0);
    }
  });

  it('works on a raised floor and blends by weight', () => {
    const { root, J } = legs(0.4, 0.5);
    const plants = captureFeet(root, J);
    lean(J);
    root.updateMatrixWorld(true);
    const before = pos(J.ankleL);
    pinFeet(root, J, plants, 0.5);
    const half = pos(J.ankleL);
    expect(half.distanceTo(before.clone().lerp(plants.L.ankle, 0.5))).toBeLessThan(1e-3);
    expect(plants.L.ankle.y).toBeGreaterThan(0.5);
  });

  it('does nothing at weight 0 (walking, stepping, seated)', () => {
    const { root, J } = legs();
    const plants = captureFeet(root, J);
    lean(J);
    root.updateMatrixWorld(true);
    const q = J.hipL.quaternion.clone();
    expect(pinFeet(root, J, plants, 0)).toEqual({ L: 0, R: 0 });
    expect(J.hipL.quaternion.equals(q)).toBe(true);
  });

  it('reports what a later layer changed in the legs', () => {
    const a = restPose();
    const b = restPose();
    expect(legsChanged(a, b)).toBe(false);
    b.r.spine[0] = 0.2; // the upper body alone does not move the feet
    b.r.shoulderR = [1, 0, 0];
    expect(legsChanged(a, b)).toBe(false);
    b.back = 0.01;
    expect(legsChanged(a, b)).toBe(true);
    const c = restPose();
    c.r.hipL[0] = -0.1;
    expect(legsChanged(a, c)).toBe(true);
  });
});

describe('foot contact: slide measurement', () => {
  /** frames of a foot: flat on the floor (y = 0.08 ankle, 0.02 toe) or lifted, at x */
  const sample = (frame: number, xL: number, liftL = 0, xR = 0): FootSample => ({
    frame,
    root: [0, 0, 0],
    heading: 0,
    L: { ankle: [xL, 0.08 + liftL, 0], toe: [xL, 0.02 + liftL, 0.1] },
    R: { ankle: [xR, 0.08, 0], toe: [xR, 0.02, 0.1] },
  });

  it('measures drift and path length while the foot is flat, not while it is lifted', () => {
    const s = [sample(0, 0), sample(1, 0.01), sample(2, 0.03), sample(3, 0.5, 0.1), sample(4, 0.6), sample(5, 0.6)];
    const [L, R] = measureFootContact(s, 30);
    expect(L.intervals).toBe(2);
    expect(L.contactFrames).toBe(5);
    expect(L.drift).toBeCloseTo(0.03, 9);
    expect(L.slide).toBeCloseTo(0.03, 9); // the swing (0.03 → 0.5 → 0.6) is not contact
    expect(L.speed).toBeCloseTo(0.6, 9); // 0.02 m in one frame at 30 fps
    expect(R).toMatchObject({ drift: 0, slide: 0, intervals: 1, contactFrames: 6 });
  });

  it('uses the contact the animation expects when the runtime publishes it (a foot swung up by the hips still counts)', () => {
    const s = [sample(0, 0), sample(1, 0.03, 0.05), sample(2, 0.06, 0.08)].map((x) => ({ ...x, expect: { L: true, R: false } }));
    const [L, R] = measureFootContact(s, 30);
    expect(L).toMatchObject({ contactFrames: 3, intervals: 1 });
    expect(L.drift).toBeCloseTo(0.06, 9);
    expect(R).toMatchObject({ contactFrames: 0, drift: 0 });
  });

  it('measures heights from the ground point (raised floors) and splits intervals at gaps in the frames', () => {
    const up = (f: FootSample, y: number): FootSample => ({
      ...f,
      root: [0, y, 0],
      L: { ankle: [f.L.ankle[0], f.L.ankle[1] + y, 0], toe: [f.L.toe[0], f.L.toe[1] + y, 0.1] },
      R: { ankle: [0, 0.08 + y, 0], toe: [0, 0.02 + y, 0.1] },
    });
    const s = [up(sample(0, 0), 0.4), up(sample(1, 0.02), 0.4), up(sample(5, 0.5), 0.4), up(sample(6, 0.5), 0.4)];
    const [L] = measureFootContact(s, 30);
    expect(L.intervals).toBe(2);
    expect(L.slide).toBeCloseTo(0.02, 9);
  });
});

describe('foot contact: heights and stability', () => {
  const at = (frame: number, ankleY: number, toeY: number, x = 0, rootY = 0): FootSample => ({
    frame,
    root: [0, rootY, 0],
    heading: 0,
    L: { ankle: [x, ankleY + rootY, 0], toe: [x, toeY + rootY, 0.1] },
    R: { ankle: [0, 0.08 + rootY, 0], toe: [0, 0.02 + rootY, 0.1] },
    expect: { L: true, R: true },
  });

  it('reports the lowest and highest heights during contact (penetration, floating) from the ground point', () => {
    const s = [at(0, 0.08, 0.02), at(1, 0.07, 0.015), at(2, 0.09, 0.02)].map((x) => at(x.frame, x.L.ankle[1], x.L.toe[1], 0, 0.4));
    const [L, R] = measureFootContact(s, 30);
    expect(L.lowAnkle).toBeCloseTo(0.07, 9);
    expect(L.lowToe).toBeCloseTo(0.015, 9);
    expect(L.highAnkle).toBeCloseTo(0.09, 9);
    expect(L.bob).toBeCloseTo(0.02, 9);
    expect(R.bob).toBeCloseTo(0, 9);
  });

  it('jitter is the RMS per-frame step; no contact gives no heights', () => {
    const s = [at(0, 0.08, 0.02, 0), at(1, 0.08, 0.02, 0.003), at(2, 0.08, 0.02, 0), at(3, 0.08, 0.02, 0.004)];
    const [L] = measureFootContact(s, 30);
    expect(L.jitter).toBeCloseTo(Math.sqrt((0.003 ** 2 + 0.003 ** 2 + 0.004 ** 2) / 3), 9);
    expect(L.drift).toBeCloseTo(0.004, 9);
    const none = measureFootContact(
      s.map((x) => ({ ...x, expect: { L: false, R: false } })),
      30,
    );
    expect(none[0]).toMatchObject({ contactFrames: 0, lowAnkle: null, lowToe: null, highAnkle: null, jitter: 0, bob: 0 });
  });
});

describe('foot contact model 3: stepping segments', () => {
  // a walk from 0.3 to 1.8 s, standing, then a turn in place from 2.4 s
  const steps = (t: number) => (t >= 0.3 && t < 1.8) || t >= 2.4;

  it('finds the start of the segment that contains t, not of an earlier one (regression: walk, then turn)', () => {
    expect(steppingSegmentStart(2.6, steps)).toBeCloseTo(2.4, 5);
    expect(steppingSegmentStart(3.3, steps)).toBeCloseTo(2.4, 5);
    expect(steppingSegmentStart(1.0, steps)).toBeCloseTo(0.3, 5);
    expect(steppingSegmentStart(1.79, steps)).toBeCloseTo(0.3, 5);
  });

  it('resolves gaps of a frame or more; shorter gaps are one segment; starts at 0 and the window limit', () => {
    const gapOfAFrame = (t: number) => (t >= 0.2 && t < 0.3) || t >= 0.34;
    expect(steppingSegmentStart(0.5, gapOfAFrame)).toBeCloseTo(0.34, 5);
    // a stop shorter than one frame (1/30 s) cannot be seen at the frame rate: the segment continues through it
    const subFrame = (t: number) => (t >= 0.31 && t < 0.32) || t >= 0.33;
    expect(steppingSegmentStart(0.5, subFrame)).toBeCloseTo(0.31, 5);
    expect(steppingSegmentStart(1.0, () => true)).toBe(0);
    expect(steppingSegmentStart(5.0, () => true)).toBeCloseTo(2.0, 9);
    expect(steppingSegmentStart(5.0, (t) => t >= 1.0)).toBeCloseTo(2.0, 9); // longer than the window
  });
});

describe('foot contact model 3', () => {
  it('locks a foot through the flat part of its stance and releases it blended', () => {
    expect(stanceLockWeight(0)).toBe(0);
    expect(stanceLockWeight(0.06)).toBe(0);
    expect(stanceLockWeight(0.09)).toBe(1);
    expect(stanceLockWeight(0.3)).toBe(1);
    expect(stanceLockWeight(0.42)).toBe(1);
    expect(stanceLockWeight(0.45)).toBeGreaterThan(0);
    expect(stanceLockWeight(0.45)).toBeLessThan(1);
    expect(stanceLockWeight(0.48)).toBe(0);
    expect(stanceLockWeight(0.8)).toBe(0);
    // continuous: no step between neighbouring samples larger than the ramp allows
    for (let x = 0; x < 1; x += 0.001) expect(Math.abs(stanceLockWeight(x + 0.001) - stanceLockWeight(x))).toBeLessThan(0.06);
  });

  it('holds a foot horizontally and keeps the posed orientation when the plant has none (kneel, crouch)', () => {
    const { root, J } = legs(0.7);
    const plants = captureFeet(root, J);
    lean(J);
    // the clip puts the foot on its toes: rotate the ankle, then hold only its horizontal position
    J.ankleL.rotation.x = 0.5;
    root.updateMatrixWorld(true);
    const before = pos(J.ankleL);
    const target = new THREE.Vector3(plants.L.ankle.x, before.y, plants.L.ankle.z);
    pinFeet(root, J, { L: { ankle: target }, R: plants.R }, { L: 1, R: 1 });
    expect(pos(J.ankleL).distanceTo(target)).toBeLessThan(1e-4);
    // the foot's world orientation is what the pose gave it before the leg was solved (not the planted one)
    expect(J.ankleL.getWorldQuaternion(new THREE.Quaternion()).angleTo(plants.L.quat)).toBeGreaterThan(0.3);
    expect(pos(J.ankleR).distanceTo(plants.R.ankle)).toBeLessThan(1e-4);
  });

  it('is opt-in: the spec field accepts 3, the payload and the cache key carry it only when set', () => {
    const spec = loadArchive001();
    expect(spec.animation).toBeUndefined();
    const s3 = parseProductionSpec({ ...clone(spec), animation: { contact: 3 } });
    expect(() => parseProductionSpec({ ...clone(spec), animation: { contact: 4 } })).toThrow();
    const shot = spec.shots[0];
    expect('contact' in buildPayload(spec, shot, QUALITY.preview)).toBe(false);
    expect(buildPayload(s3, s3.shots[0], QUALITY.preview).contact).toBe(3);
    const k = (x: typeof spec) => visualShotKey(x, shot.id, 'r', 'preview');
    expect(k(s3)).not.toBe(k(spec));
    expect(k(parseProductionSpec({ ...clone(spec), animation: { contact: 2 } }))).not.toBe(k(s3));
  });
});
