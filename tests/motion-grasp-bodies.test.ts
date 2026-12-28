// The cup scenarios (reference, moved surfaces, left hand) on the other two end-to-end bodies, and the pieces that
// motion scenario 1.1.0 and 1.2.0 added for them.
// e2e-02 (tall, heavy) cannot take the cup standing: every standing grip puts the hand or the open fingers into the
// table, so the knees bend (the pelvis also moves back to keep the ankles inside their range) and the spread ring and
// little fingers are brought toward the middle finger over the table. e2e-03 (senior, petite) has a hand for which the
// cup is 0.47 hand lengths across, too wide for the power grasps: it takes it with the character engine's
// large-diameter wrap, and carries it lower than the counter and the shelf it is taken to, so the cup comes up on the
// way (1.2.0). e2e-01 needs none of these rules (tests/motion-scenario.test.ts).
// The rig fixtures are skeleton-only (tests/fixtures/motion/README.md).
import { describe, expect, it, vi } from 'vitest';
import { armsOf, CUP_SPECS, fixtureSkeleton, type CupSpecId } from './motion-fixture.js';
import { CUP_SCENARIO_GENERATOR_1_1, CUP_SCENARIO_RATIOS, cupScenario, referenceCupSpec, type CupScenarioResult, type CupScenarioSpec } from '../src/engines/motion/scenario.js';
import { trackHash } from '../src/engines/motion/fingerprint.js';
import { adductOutOfSupport, FINGERS, handFrame, openHandLocals, rigHand, type Finger } from '../src/engines/motion/grasp.js';
import { KNEE_BEND, kneeBendFor, kneeBentPose } from '../src/engines/motion/interaction.js';
import type { Surface } from '../src/engines/motion/objects.js';
import { MOTION_QC_THRESHOLDS } from '../src/engines/motion/qc.js';
import { JOINT_LIMITS, jointAxes, measureJoint } from '../src/engines/motion/anatomy.js';
import { neutralStance, stanceParams } from '../src/engines/motion/stance.js';
import { clonePose, jointBone, worldTransforms, type CanonicalJoint, type MotionPose, type Skeleton } from '../src/engines/motion/skeleton.js';
import { armDepth, holdArmIn } from '../src/engines/motion/clearance.js';
import { DEG, dist, dot, qAngle, qConj, qMul, qRotate, sub, type V3 } from '../src/engines/motion/math.js';

// a run (one test below) with the free arm left as it swings, a cup measured `wider` metres thicker than it is, and nothing
// measured against the surfaces: what the stages then find is what they measure against the cup
const swinging = vi.hoisted(() => ({ on: false, wider: 0.15 }));
vi.mock('../src/engines/motion/clearance.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/engines/motion/clearance.js')>();
  return {
    ...real,
    cylinderObstacle: (...[pose, r, h]: Parameters<typeof real.cylinderObstacle>) => real.cylinderObstacle(pose, swinging.on ? r + swinging.wider : r, h),
    holdArmIn: (...args: Parameters<typeof real.holdArmIn>) => (swinging.on ? null : real.holdArmIn(...args)),
    bodyDepth: (...args: Parameters<typeof real.bodyDepth>) => (swinging.on ? { m: -1, part: '', obstacle: -1 } : real.bodyDepth(...args)),
  };
});

const STAGES = [
  'walk-to-table',
  'stop-and-plant',
  'grasp-choice',
  'approach',
  'pre-grasp',
  'contact',
  'closure',
  'hold',
  'lift',
  'carry-walk',
  'stop-at-surface',
  'place-transfer',
  'place-lower',
  'release',
  'recover',
  'neutral',
];

type Body = 'e2e-01-standard' | 'e2e-02-tall-heavy' | 'e2e-03-senior-petite';
const runs: Record<string, CupScenarioResult> = {};
const run = (id: Body, spec: CupSpecId = 'reference'): CupScenarioResult => {
  const { skel, ground } = fixtureSkeleton(id);
  return (runs[`${id} ${spec}`] ??= cupScenario(skel, ground, CUP_SPECS[spec]()));
};
const stageOf = (r: CupScenarioResult, name: string) => r.track.stages.find((s) => s.name === name)!;
const num = (v: unknown): number => v as number;

/**
 * Signed distance (m) from a point to a surface's box (floor to top, negative inside), written here apart from the
 * motion engine's `surfaceSdf`: the point is taken into the box frame and clamped onto the box for the distance
 * outside; inside, it is the distance to the nearest face.
 */
function boxDistance(s: Surface, p: V3, floor: number): number {
  const c = Math.cos(s.yaw),
    sn = Math.sin(s.yaw);
  const dx = p[0] - s.centre[0],
    dy = p[1] - s.centre[1];
  const local = [c * dx + sn * dy, -sn * dx + c * dy, p[2]];
  const lo = [-s.size[0] / 2, -s.size[1] / 2, floor],
    hi = [s.size[0] / 2, s.size[1] / 2, s.height];
  const off = local.map((v, i) => v - Math.min(Math.max(v, lo[i]), hi[i]));
  const outside = Math.hypot(off[0], off[1], off[2]);
  return outside > 0 ? outside : -Math.min(...local.map((v, i) => Math.min(v - lo[i], hi[i] - v)));
}

/**
 * Least signed distance (m) from a segment to a box: 64 samples, then a golden-section search between the
 * neighbours of the least sample. A box's signed distance is convex along a line, so the search finds the minimum
 * even when it falls between samples (a fingertip crossing a table edge).
 */
function segmentBoxDistance(s: Surface, a: V3, b: V3, floor: number): number {
  const at = (u: number): number => boxDistance(s, [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u], floor);
  const n = 64;
  let k0 = 0;
  for (let k = 1; k <= n; k++) if (at(k / n) < at(k0 / n)) k0 = k;
  let lo = Math.max(0, (k0 - 1) / n),
    hi = Math.min(1, (k0 + 1) / n);
  const g = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 60; i++) {
    const u1 = hi - g * (hi - lo),
      u2 = lo + g * (hi - lo);
    if (at(u1) <= at(u2)) hi = u2;
    else lo = u1;
  }
  return Math.min(at(k0 / n), at((lo + hi) / 2));
}

/**
 * The deepest any digit (capsules of its model radius, head to tail: fingertips included) goes into either surface
 * over a stage's frames, mm. Independent of the scenario's stage measure and of the function behind it
 * (`handObstaclePenetration`, 5 samples per bone on the engine's `surfaceSdf`): its own box distance and segment
 * minimum. Before 1.1.0 the stage measure sampled the bone heads only and reported 0 mm for a fingertip 1.6 mm into
 * the table edge on the e2e-03 approach.
 */
function digitsIntoSurfacesMm(id: Body, spec: CupScenarioSpec, r: CupScenarioResult, frames: [number, number]): number {
  const { skel } = fixtureSkeleton(id);
  const floor = spec.floor ?? 0;
  const hand = rigHand(skel, spec.hand ?? 'R', jointAxes(skel));
  let deepest = 0;
  for (let f = frames[0]; f <= frames[1]; f++) {
    const w = worldTransforms(skel, r.track.frames[f]);
    for (const d of FINGERS)
      for (const b of hand.digits[d]) {
        const head = w[b].t,
          along = qRotate(w[b].q, [0, skel.lengths[b], 0]);
        const tail: V3 = [head[0] + along[0], head[1] + along[1], head[2] + along[2]];
        for (const surface of [spec.pickFrom, spec.placeOn]) deepest = Math.max(deepest, (hand.model.digits[d].radius - segmentBoxDistance(surface, head, tail, floor)) * 1000);
      }
  }
  return deepest;
}

/**
 * The deepest any part of the body is in either surface over a track, mm, and where: the digits of both hands as above, and
 * the lines of the palms, forearms, upper arms, thighs, shanks, feet and trunk, joint to joint. Up to scenario 1.2.0's first
 * version only the digits of the working hand were measured: the free hand of e2e-02 hung 196 mm deep in a high counter
 * beside the table and its right foot stood 96 mm in the table, with every stage done and no QC finding.
 */
function bodyIntoSurfacesMm(id: Body, spec: CupScenarioSpec, r: CupScenarioResult): { mm: number; at: string } {
  const { skel } = fixtureSkeleton(id);
  const axes = jointAxes(skel);
  const joint = (j: CanonicalJoint) => jointBone(skel, j);
  const hands = (['L', 'R'] as const).map((s) => rigHand(skel, s, axes));
  let worst = { mm: -Infinity, at: '' };
  r.track.frames.forEach((pose, f) => {
    const w = worldTransforms(skel, pose);
    const tail = (b: number): V3 => {
      const along = qRotate(w[b].q, [0, skel.lengths[b], 0]);
      return [w[b].t[0] + along[0], w[b].t[1] + along[1], w[b].t[2] + along[2]];
    };
    const lines: Array<[string, V3, V3, number]> = [['trunk', w[joint('pelvis')].t, w[joint('neck')].t, 0]];
    for (const hand of hands) {
      const s = hand.side;
      const chain = (['upperarm', 'forearm', 'hand'] as const).map((j) => w[joint(`${j}.${s}`)].t);
      const leg = (['thigh', 'shin', 'foot', 'toes'] as const).map((j) => w[joint(`${j}.${s}`)].t);
      lines.push([`upper arm ${s}`, chain[0], chain[1], 0], [`forearm ${s}`, chain[1], w[hand.wrist].t, 0]);
      lines.push([`thigh ${s}`, leg[0], leg[1], 0], [`shank ${s}`, leg[1], leg[2], 0], [`foot ${s}`, leg[2], leg[3], 0], [`toes ${s}`, leg[3], tail(joint(`toes.${s}`)), 0]);
      for (const d of FINGERS) {
        lines.push([`palm ${s}`, w[hand.wrist].t, w[hand.digits[d][0]].t, 0]);
        for (const b of hand.digits[d]) lines.push([`${d} ${s}`, w[b].t, tail(b), hand.model.digits[d].radius]);
      }
    }
    for (const surface of [spec.pickFrom, spec.placeOn])
      for (const [part, a, b, radius] of lines) {
        // a line whose middle is further from the box than its half length is outside it
        const middle: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
        if (boxDistance(surface, middle, spec.floor ?? 0) > dist(a, b) / 2 + radius) continue;
        const mm = (radius - segmentBoxDistance(surface, a, b, spec.floor ?? 0)) * 1000;
        if (mm > worst.mm) worst = { mm, at: `${part} in ${surface.id}, frame ${f}` };
      }
  });
  return worst;
}

/** The least distance of the upper arm and the forearm of the free arm, joint to joint, from either surface, as a share of the forearm. */
function freeArmClear(id: Body, spec: CupScenarioSpec, r: CupScenarioResult): number {
  const { skel } = fixtureSkeleton(id);
  const free = rigHand(skel, (spec.hand ?? 'R') === 'R' ? 'L' : 'R', jointAxes(skel));
  let least = Infinity;
  for (const pose of r.track.frames) {
    const w = worldTransforms(skel, pose);
    const [shoulder, elbow, wrist] = [w[jointBone(skel, `upperarm.${free.side}`)].t, w[jointBone(skel, `forearm.${free.side}`)].t, w[free.wrist].t];
    for (const surface of [spec.pickFrom, spec.placeOn])
      for (const [a, b] of [
        [shoulder, elbow],
        [elbow, wrist],
      ])
        least = Math.min(least, segmentBoxDistance(surface, a, b, spec.floor ?? 0) / dist(elbow, wrist));
  }
  return least;
}

/** The deepest the cup's base rim (16 points) goes into the surface it is carried to, from the lift to the hover, mm. */
function cupIntoPlaceMm(spec: CupScenarioSpec, r: CupScenarioResult): number {
  const cup = r.track.objects.find((o) => o.shape.kind === 'cylinder')!;
  const shape = cup.shape as { radius: number; length: number };
  let deepest = -Infinity;
  for (let f = stageOf(r, 'lift').frames![1]; f <= stageOf(r, 'place-transfer').frames![1]; f++) {
    const at = cup.poses[f];
    for (let k = 0; k < 16; k++) {
      const a = (k * Math.PI) / 8;
      const p = qRotate(at.q, [shape.radius * Math.cos(a), -shape.length / 2, shape.radius * Math.sin(a)]);
      deepest = Math.max(deepest, -boxDistance(spec.placeOn, [at.t[0] + p[0], at.t[1] + p[1], at.t[2] + p[2]], spec.floor ?? 0) * 1000);
    }
  }
  return deepest;
}

/** How high the lowest of 64 points of the released cup's base rim is over the top it stands on, mm (negative: in it). */
function cupOnTopMm(spec: CupScenarioSpec, r: CupScenarioResult): number {
  const cup = r.track.objects.find((o) => o.shape.kind === 'cylinder')!;
  const shape = cup.shape as { radius: number; length: number };
  const at = cup.poses[cup.poses.length - 1];
  const rim = Array.from({ length: 64 }, (_, k) => (k * Math.PI) / 32).map((a) => qRotate(at.q, [shape.radius * Math.cos(a), -shape.length / 2, shape.radius * Math.sin(a)]));
  return (Math.min(...rim.map((p) => at.t[2] + p[2])) - spec.placeOn.height) * 1000;
}

describe('the independent capsule check', () => {
  const box: Surface = { id: 't', kind: 'table', centre: [0.3, -0.5], size: [0.2, 0.2], height: 0.76, yaw: 0.4 };
  const toWorld = (l: V3): V3 => [0.3 + Math.cos(0.4) * l[0] - Math.sin(0.4) * l[1], -0.5 + Math.sin(0.4) * l[0] + Math.cos(0.4) * l[1], l[2]];
  it('measures a box: above the top, inside, past an edge', () => {
    expect(boxDistance(box, toWorld([0.05, -0.02, 0.8]), 0)).toBeCloseTo(0.04, 12);
    expect(boxDistance(box, toWorld([0.08, 0, 0.5]), 0)).toBeCloseTo(-0.02, 12);
    expect(boxDistance(box, toWorld([0.13, 0, 0.8]), 0)).toBeCloseTo(Math.hypot(0.03, 0.04), 12);
  });
  it("finds a segment's closest approach to a box corner between its samples", () => {
    // a 4 cm bone passing 2 mm off the top corner (0.1, 0.1, 0.76) at a tenth of its length, across the corner's
    // outward diagonal: 5 samples (0, ¼, …) see 4.1 mm at best, 64 samples 2.02 mm
    const corner: V3 = [0.1, 0.1, 0.76];
    const nrm: V3 = [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)],
      u: V3 = [1 / Math.sqrt(2), -1 / Math.sqrt(2), 0];
    const p = (s: number): V3 => toWorld([corner[0] + 0.002 * nrm[0] + s * u[0], corner[1] + 0.002 * nrm[1] + s * u[1], corner[2] + 0.002 * nrm[2]]);
    const a = p(-0.004),
      b = p(0.036);
    expect(Math.min(...[0, 0.25, 0.5, 0.75, 1].map((k) => boxDistance(box, [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k], 0)))).toBeGreaterThan(0.004);
    expect(segmentBoxDistance(box, a, b, 0)).toBeCloseTo(0.002, 9);
  });
});

/**
 * The whole body stays out of both surfaces, measured here and by every stage; the working hand comes to the cup and leaves
 * it without passing through it, and no joint of an arm turns more than 15° in 1/30 s. Before, the emptied hand swept up to
 * 42 mm deep through the cup it had just set down, and an elbow turned 38.5° in one frame.
 */
function checkBody(id: Body, spec: CupScenarioSpec, r: CupScenarioResult) {
  const arms = armsOf(fixtureSkeleton(id).skel, r, spec.hand);
  expect(arms.inCupMm, arms.inCupAt).toBeLessThanOrEqual(Math.max(1, arms.releasedMm));
  expect(arms.turnDeg, arms.turnAt).toBeLessThanOrEqual(15);
  const { mm, at } = bodyIntoSurfacesMm(id, spec, r);
  expect(mm, at).toBeLessThanOrEqual(1);
  for (const s of r.track.stages) if (s.frames) expect(num(s.measures!.bodyIntoSurfaceMm), s.name).toBeLessThanOrEqual(1);
}

/** Every stage done, the verdict ok, no hand in the table on any stage that measures it. */
function checkComplete(id: Body, r: CupScenarioResult, spec: CupSpecId = 'reference') {
  expect(r.track.stages.map((s) => s.name)).toEqual(STAGES);
  expect(r.track.stages.filter((s) => s.status !== 'done').map((s) => `${s.name}: ${s.reason}`)).toEqual([]);
  expect(r.verdict.ok).toBe(true);
  expect(r.qc.ok).toBe(true);
  expect(r.qc.findings.filter((f) => f.severity === 'error')).toEqual([]);
  for (const s of r.track.stages)
    if (s.measures?.handIntoSurfaceMm !== undefined) {
      expect(num(s.measures.handIntoSurfaceMm), s.name).toBeLessThanOrEqual(1);
      expect(digitsIntoSurfacesMm(id, CUP_SPECS[spec](), r, s.frames!), s.name).toBeLessThanOrEqual(1);
    }
  expect(num(stageOf(r, 'grasp-choice').measures!.obstacleMm)).toBeLessThanOrEqual(1);
  expect(num(stageOf(r, 'contact').measures!.cupPenetrationMm)).toBeLessThanOrEqual(3);
  checkBody(id, CUP_SPECS[spec](), r);
  expect(cupIntoPlaceMm(CUP_SPECS[spec](), r)).toBeLessThan(0);
  expect(r.track.generator).toBe(CUP_SCENARIO_GENERATOR_1_1);
}

describe('cup scenario on e2e-02 (tall, heavy): knee bend and fingers out of the table', () => {
  it('completes every stage with no QC finding before or after recovery', { timeout: 600_000 }, () => {
    const r = run('e2e-02-tall-heavy');
    checkComplete('e2e-02-tall-heavy', r);
    expect(r.qc.findings).toEqual([]);
    expect(r.recovery?.qc.findings ?? []).toEqual([]);
  });

  it.each(['moved', 'left'] as const)('completes the %s scenario the same way', { timeout: 600_000 }, (spec) => {
    const r = run('e2e-02-tall-heavy', spec);
    checkComplete('e2e-02-tall-heavy', r, spec);
    expect(r.qc.findings).toEqual([]);
    expect(r.recovery?.qc.findings ?? []).toEqual([]);
  });

  it('bends the knees with the ankles in range and the centre of mass over the feet, and slides the open hand in clear of the table', { timeout: 600_000 }, () => {
    const r = run('e2e-02-tall-heavy');
    const m = stageOf(r, 'grasp-choice').measures!;
    expect(m.rules).toBe('1.1.0');
    expect(num(m.kneeBendMm)).toBeGreaterThan(0);
    expect(num(m.ankleDeg)).toBeLessThanOrEqual(JOINT_LIMITS.ankle.flex[1] - KNEE_BEND.ankleMarginDeg);
    expect(num(m.comMarginMm)).toBeGreaterThanOrEqual(0);
    expect(num(m.preGraspIntoSurfaceMm)).toBeLessThanOrEqual(1);
    // the ring and little fingers were brought toward the middle finger, nothing else
    const adducted = String(stageOf(r, 'contact').measures!.digitsAdductedDeg);
    expect(adducted).toMatch(/little:\d+/);
    expect(adducted).not.toMatch(/thumb|middle/);
    expect(r.track.notes.join('\n')).toMatch(/knees bend/);
  });

  it('is the track recorded on the development machine (bit-identical)', { timeout: 600_000 }, () => {
    // same evidence as the e2e-01 reference hash (tests/motion-scenario.test.ts): if it fails on another machine, the
    // track is machine-dependent; record that in docs/motion/README.md instead of updating the hash
    expect(trackHash(run('e2e-02-tall-heavy').track)).toBe('4736157a9d2ae190983a5038');
  });
});

describe('cup scenario on e2e-03 (senior, petite): large-diameter wrap', () => {
  it('completes every stage with the large-diameter grasp, palm and five digits on the cup', { timeout: 600_000 }, () => {
    const r = run('e2e-03-senior-petite');
    checkComplete('e2e-03-senior-petite', r);
    const m = stageOf(r, 'grasp-choice').measures!;
    expect(m.strategy).toBe('large-diameter');
    expect(m.strategyVersion).toBe('1.0.0');
    expect(String(stageOf(r, 'closure').measures!.touching).split(',').sort()).toEqual(['index', 'little', 'middle', 'ring', 'thumb']);
    expect(stageOf(r, 'closure').measures!.holds).toBe(true);
  });

  it('raises the approach arc when a fingertip would cross the table edge on the 1.0.0 arc (scenario 1.1.0, 1.2.0)', { timeout: 600_000 }, () => {
    // on the 60 mm arc the fingertips pass 8.2 mm into the desk's front edge; the bone heads, all the 1.0.0 stage measure
    // sampled, stay clear. The higher arcs of 1.1.0, their middle half way, leave them 6.0 to 8.4 mm in it; since 1.2.0 the
    // hand comes up before it goes forward, and the least arc that keeps the digits out is 80 mm
    const r = run('e2e-03-senior-petite', 'moved');
    const m = stageOf(r, 'approach').measures!;
    expect(m.approachArcMm).toBe(80);
    expect(num(m.lowArcIntoSurfaceMm)).toBeGreaterThan(1);
    expect(num(m.handIntoSurfaceMm)).toBeLessThanOrEqual(1);
    expect(r.track.notes.join('\n')).toMatch(/approach 1\.2\.0: on the 60 mm arc the fingers went \d+\.\d mm into the table, so the hand rises on a 80 mm arc, up before it goes forward/);
    // e2e-02 keeps the 1.0.0 arc: its fingers stay out of the table on it
    expect(stageOf(run('e2e-02-tall-heavy'), 'approach').measures!.approachArcMm).toBeUndefined();
  });

  it.each(['reference', 'moved', 'left'] as const)('carries the cup over the edge of the higher surface (%s, scenario 1.2.0)', { timeout: 600_000 }, (spec) => {
    // this body carries the cup as low as the tops it is taken to (0.90 m, 0.95 m) or lower. Under 1.1.0 the cup went into
    // the edge at the end of the walk; from the 0.95 m shelf the transfer and the recovery failed as well (42 mm inside,
    // the wrist 13.9° off, because the elbow stayed down and the forearm rose steeply). On straight legs it passes the
    // 0.90 m edge by 4 to 5 mm, too near to walk by with a cup
    const r = run('e2e-03-senior-petite', spec);
    checkComplete('e2e-03-senior-petite', r, spec);
    const m = stageOf(r, 'carry-walk').measures!;
    expect(num(m.carryRaiseMm)).toBeGreaterThan(0);
    expect(num(m.cupClearanceMm)).toBeGreaterThan(0);
    expect(num(m.wristErrorDeg)).toBeLessThanOrEqual(1);
    expect(num(stageOf(r, 'place-transfer').measures!.wristErrorDeg)).toBeLessThanOrEqual(1);
    // it arrives a hover above the top
    const cup = r.track.objects.find((o) => o.shape.kind === 'cylinder')!;
    const arrived = cup.poses[stageOf(r, 'carry-walk').frames![1]];
    expect(arrived.t[2] - (cup.shape as { length: number }).length / 2 - CUP_SPECS[spec]().placeOn.height).toBeCloseTo(CUP_SCENARIO_RATIOS.hover, 2);
    expect(r.track.notes.join('\n')).toMatch(/carry 1\.2\.0: at the height of the carry the cup would come (\d+\.\d mm into|within \d+\.\d mm of) (counter-b|shelf) /);
  });

  it.each(['reference', 'moved', 'left'] as const)('has no QC finding before or after recovery (%s)', { timeout: 600_000 }, (spec) => {
    // short legs at the reference step ratios. Before locomotion 0.4.0 the foot crept while it pivoted on its ball, and
    // recovery had to refuse to re-lock it; the swing also threw the knee straight, up to 18.9° in one 30 fps frame
    // (docs/motion/README.md, Locomotion): 11 warnings on the reference track, 6 of them after recovery
    const r = run('e2e-03-senior-petite', spec);
    expect(r.qc.findings).toEqual([]);
    expect(r.recovery!.actions).toEqual([]);
    expect(trackHash(r.recovered)).toBe(trackHash(r.track));
  });

  it('is the track recorded on the development machine (bit-identical)', { timeout: 600_000 }, () => {
    expect(trackHash(run('e2e-03-senior-petite').track)).toBe('3aefbcfb352d5fbcf9a47f34');
  });
});

describe('the carry walk fails for a hand and for a cup inside the surface it goes to (scenario 1.2.0)', () => {
  const body = 'e2e-01-standard';
  /** The reference cup taken to a small stand close beside the table's cup, so that the lifted hand is already at it. */
  const taken = (stand: Pick<Surface, 'centre' | 'size' | 'height' | 'yaw'>, placeAt?: [number, number]) => {
    const spec: CupScenarioSpec = { ...referenceCupSpec(), placeOn: { id: 'stand', kind: 'counter', ...stand }, ...(placeAt ? { placeAt } : {}) };
    const { skel, ground } = fixtureSkeleton(body);
    const r = cupScenario(skel, ground, spec);
    const walk = stageOf(r, 'carry-walk');
    // the hand and the cup against the stand once more, by box formulas of this test
    const digitsMm = digitsIntoSurfacesMm(body, spec, r, walk.frames!),
      cupMm = cupIntoPlaceMm(spec, r);
    expect(num(walk.measures!.wristErrorDeg)).toBeLessThanOrEqual(5);
    expect(num(walk.measures!.cupTiltMaxDeg)).toBeLessThanOrEqual(10);
    expect(walk.status).toBe('failed');
    expect(r.verdict.failedRequired.join('\n')).toMatch(/carry-walk/);
    return { lift: stageOf(r, 'lift'), walk, digitsMm, cupMm };
  };

  it('for the hand alone: the fingertips go into the stand and the cup stays beside it', { timeout: 600_000 }, () => {
    // both stages used to report handIntoSurfaceMm 0 without measuring, and were done
    const { lift, walk, digitsMm, cupMm } = taken({ height: 1.1, size: [0.15, 0.15], yaw: 0, centre: [0.219, -1.408] }, [0.184, -1.42]);
    expect(digitsMm).toBeGreaterThan(5);
    expect(cupMm).toBeLessThan(-5);
    // the stage samples 5 points of a bone, so it may read a little less than the exact depth of this test
    expect(num(walk.measures!.handIntoSurfaceMm)).toBeGreaterThan(5);
    expect(num(walk.measures!.handIntoSurfaceMm)).toBeLessThanOrEqual(digitsMm + 0.1);
    expect(num(walk.measures!.cupClearanceMm)).toBeGreaterThan(5);
    expect(walk.reason).toMatch(/; the hand \d+\.\d mm into a surface; the right middle finger is \d+\.\d mm inside stand$/);
    expect(lift.status).toBe('failed');
    expect(lift.reason).toMatch(/hand \d+\.\d mm into a surface; the right middle finger is \d+\.\d mm inside stand$/);
  });

  it('for the cup alone: the stand is under the cup before it can come up, and between the fingers', { timeout: 600_000 }, () => {
    const { lift, walk, digitsMm, cupMm } = taken({ height: 1.022, size: [0.3, 0.3], yaw: Math.PI / 3, centre: [0.22, -1.174] });
    // the legs stand in the stand and in the table too, which the measure of the whole body adds: the cup is named by itself
    expect(num(lift.measures!.handIntoSurfaceMm)).toBeLessThanOrEqual(1);
    expect(digitsMm).toBeLessThanOrEqual(1);
    expect(num(walk.measures!.handIntoSurfaceMm)).toBeLessThanOrEqual(1);
    expect(cupMm).toBeGreaterThan(20);
    expect(num(walk.measures!.cupClearanceMm)).toBeLessThan(-20);
    expect(walk.reason).toMatch(/; the cup \d+\.\d mm into a surface; the left shank is \d+\.\d mm inside table-a$/);
  });
});

describe('the way back of the emptied hand round a surface (scenario 1.2.0)', () => {
  /** The reference scenario with the counter at another height and, beside the table, at another place. */
  const counter = (height: number, centre?: [number, number]): CupScenarioSpec => {
    const spec = referenceCupSpec();
    return { ...spec, placeOn: { ...spec.placeOn, height, ...(centre ? { centre } : {}) } };
  };
  const leftHanded = (height: number, centre: [number, number]): CupScenarioSpec => {
    const spec = CUP_SPECS.left();
    return { ...spec, placeOn: { ...spec.placeOn, height, centre } };
  };
  const placed = (id: Body, spec: CupScenarioSpec) => {
    const { skel, ground } = fixtureSkeleton(id);
    const r = cupScenario(skel, ground, spec);
    const back = stageOf(r, 'recover');
    return { r, back, digitsMm: back.frames ? digitsIntoSurfacesMm(id, spec, r, back.frames) : NaN };
  };

  // before: straight down over the standing pose, where the fingers of e2e-01 swept 19 mm into the edge of a 1.1 m counter
  // and its standing hand hung 11 mm in the table. Beside the table that hand must also keep further back from the edge, and
  // the arm of e2e-02 jerked 14° in one frame where it had a tenth of the stage to get beside its way
  const cases: Array<[Body, string, CupScenarioSpec]> = [
    ['e2e-01-standard', 'a counter of 1.1 m', counter(1.1)],
    ['e2e-01-standard', 'a counter of 1.1 m right beside the table', counter(1.1, [0.92, -1.2])],
    ['e2e-02-tall-heavy', 'a counter of 1.1 m', counter(1.1)],
    ['e2e-02-tall-heavy', 'a counter of 1.1 m right beside the table', counter(1.1, [0.92, -1.2])],
    ['e2e-03-senior-petite', 'the counter right beside the table', counter(0.9, [0.92, -1.2])],
    // too high to carry the cup to while it stayed as far from the body as on the way: the wrist was up to 14.8° off
    ['e2e-03-senior-petite', 'a counter of 1.05 m', counter(1.05)],
    ['e2e-03-senior-petite', 'a counter of 1.1 m', counter(1.1)],
    ['e2e-03-senior-petite', 'a counter of 1.1 m right beside the table', counter(1.1, [0.92, -1.2])],
    // where the soles stand and turn the feet were clear 50 mm aside, but the heel of the left foot, which turns on its ball
    // before it lifts, passed 1.1 mm deep through the table
    ['e2e-02-tall-heavy', 'the left hand and a counter of 1.05 m right beside the table', leftHanded(1.05, [-0.95, -1.15])],
  ];
  it.each(cases)('%s, %s: every stage is done, the whole body stays out of both surfaces and no joint pops or passes its range', { timeout: 600_000 }, (id, name, spec) => {
    const { r, back, digitsMm } = placed(id, spec);
    expect(r.track.stages.filter((s) => s.status !== 'done').map((s) => `${s.name}: ${s.reason}`)).toEqual([]);
    expect(r.track.stages.map((s) => s.name)).toEqual(STAGES);
    expect(num(back.measures!.handIntoSurfaceMm)).toBeLessThanOrEqual(1);
    expect(digitsMm).toBeLessThanOrEqual(1);
    checkBody(id, spec, r);
    // it stands on the top, on its rim where it leans: beside the table the cup of e2e-01 leans by 0.8° on the counter of
    // 1.1 m, and its rim was 1.3 mm in the top while the middle of its base, 0.8 mm in it, was all that was measured
    expect(Math.abs(cupOnTopMm(spec, r))).toBeLessThanOrEqual(0.1);
    expect(r.qc.findings).toEqual([]);
    expect(r.recovery?.qc.findings ?? []).toEqual([]);
    // over the edge of 1.1 m the shoulder of e2e-03 went 46.6° past its range, with the elbow behind the body at its height
    if (id === 'e2e-03-senior-petite') expect(num(back.measures!.straightPastRangeDeg ?? 0)).toBe(0);
    // the skin of an arm stands up to 0.19 to 0.21 of the forearm away from the line of its joints. With 45 mm for every body the
    // upper arm of e2e-02, whose elbow is over the edge of this counter, was 9 mm in it
    if (id === 'e2e-02-tall-heavy' && /1\.1 m right beside/.test(name)) expect(freeArmClear(id, spec, r)).toBeGreaterThan(0.205);
    // from a stand aside the cup stands between the hand and the body: straight back the fingers pass through it
    if (/beside/.test(name) && id !== 'e2e-02-tall-heavy') expect(num(back.measures!.straightIntoCupMm)).toBeGreaterThan(10);
  });

  it('comes back over a counter that is too high to carry the cup to, and the stages of the cup fail', { timeout: 600_000 }, () => {
    // the shoulder of e2e-03 went 52.9° past its range on every way over this edge while the elbow stayed behind the body
    const { r, back, digitsMm } = placed('e2e-03-senior-petite', counter(1.15));
    expect(digitsMm).toBeLessThanOrEqual(1);
    expect(back.status).toBe('done');
    expect(r.qc.measures['jointLimit.maxExcessDeg']).toBe(0);
    expect(r.track.stages.filter((s) => s.status !== 'done').map((s) => s.name)).toEqual(['carry-walk', 'place-transfer']);
    for (const name of ['carry-walk', 'place-transfer']) expect(num(stageOf(r, name).measures!.wristErrorDeg)).toBeGreaterThan(5);
  });

  it('fails where the surfaces leave the standing hand and the legs no room, and says so', { timeout: 600_000 }, () => {
    // the near side of this counter is reached only from where the table stands, even 0.3 m aside; the legs walk through
    // the table and stand in it, which only the stage of the way back used to notice, and for the hand alone
    const { r, back, digitsMm } = placed('e2e-01-standard', counter(0.9, [0.92, -2.1]));
    expect(digitsMm).toBeGreaterThan(1);
    expect(back.status).toBe('failed');
    expect(back.reason).toMatch(/^the standing hand itself is \d+\.\d mm inside a surface: no way back leads there; the right shank is \d+\.\d mm inside table-a$/);
    expect(r.verdict.failedRequired.join('\n')).toMatch(/recover/);
    expect(bodyIntoSurfacesMm('e2e-01-standard', counter(0.9, [0.92, -2.1]), r).mm).toBeGreaterThan(100);
    expect(r.track.stages.filter((s) => s.status !== 'done').map((s) => s.name)).toEqual(STAGES.slice(STAGES.indexOf('carry-walk')));
    for (const s of r.track.stages.slice(STAGES.indexOf('carry-walk'))) {
      expect(s.reason).toMatch(/the right (thigh|shank) is \d+\.\d mm inside table-a$/);
      expect(num(s.measures!.bodyIntoSurfaceMm)).toBeGreaterThan(100);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// the pieces, on the e2e-01 fixture

const { skel, ground } = fixtureSkeleton();
const axes = jointAxes(skel);

function standing(s: Skeleton = skel, g = ground): { pose: MotionPose; anchors: { L: ReturnType<typeof worldTransforms>[number]; R: ReturnType<typeof worldTransforms>[number] } } {
  const { pose } = neutralStance(s, stanceParams(s, g), { x: 0, y: 0, heading: 0 }, 0);
  const w = worldTransforms(s, pose);
  return { pose, anchors: { L: w[jointBone(s, 'foot.L')], R: w[jointBone(s, 'foot.R')] } };
}

describe('the free arm held in front of the body (scenario 1.2.0)', () => {
  const hand = rigHand(skel, 'L', axes);
  const still = (): MotionPose[] => Array.from({ length: 90 }, () => standing().pose);
  const { freeArm } = CUP_SCENARIO_RATIOS;
  const hanging = worldTransforms(skel, standing().pose);
  const hold = { ...freeArm, clear: { digits: freeArm.clear.digits, lines: freeArm.clear.forearm * dist(hanging[jointBone(skel, 'forearm.L')].t, hanging[hand.wrist].t) } };
  const depth = (p: MotionPose, wall: (q: V3) => number): number => {
    const { digits, lines } = armDepth(skel, worldTransforms(skel, p), hand, [wall]);
    return Math.max(digits.m + hold.clear.digits, lines.m + hold.clear.lines);
  };
  const wrist = hanging[hand.wrist].t;
  /** a wall outside the hanging hand, `by` metres past its wrist (towards the body: the left hand hangs at +x) */
  const wall =
    (by: number) =>
    (q: V3): number =>
      wrist[0] - by - q[0];

  it('leaves an arm that is clear alone', () => {
    expect(holdArmIn(skel, still(), 30, hand, () => [wall(-0.3)], hold, axes)).toBeNull();
    expect(holdArmIn(skel, still(), 30, hand, () => [], hold, axes)).toBeNull();
  });

  it('brings it in where a wall comes nearer than asked, eased, and leaves every frame further off bit for bit', () => {
    const frames = still();
    const near = (f: number) => f >= 40 && f < 50;
    const at = (f: number) => (near(f) ? wall(0.02) : wall(-0.3));
    expect(depth(frames[45], at(45))).toBeGreaterThan(0.05);
    const held = holdArmIn(skel, frames, 30, hand, (f) => [at(f)], hold, axes)!;
    const ease = Math.round(hold.ease * 30);
    held.frames.forEach((p, f) => {
      expect(depth(p, at(f)), `frame ${f}`).toBeLessThanOrEqual(1e-9);
      if (f <= 40 - ease || f >= 49 + ease) expect(p, `frame ${f}`).toBe(frames[f]);
    });
    // no bone of the arm turns faster than motion QC calls a pop
    for (let f = 1; f < 90; f++)
      for (const j of ['upperarm.L', 'forearm.L'] as const) {
        const b = jointBone(skel, j);
        expect(qAngle(qMul(qConj(held.frames[f - 1].local[b]), held.frames[f].local[b])) / DEG, `${j}, frame ${f}`).toBeLessThanOrEqual(MOTION_QC_THRESHOLDS.popMinDeg);
      }
  });
});

describe('the stages measure the free arm against the cup (scenario 1.2.0)', () => {
  it('fails the walk to the table where the free hand passes through the cup, and says where', { timeout: 600_000 }, () => {
    // e2e-03 walks past the cup of the moved scenario with the free hand at the height of the desk's top. It passes 100 mm
    // beside the cup, so the cup is taken 150 mm wider: no layout of these tests brings the free hand into the real one
    const { skel: petite, ground: petiteGround } = fixtureSkeleton('e2e-03-senior-petite');
    swinging.on = true;
    try {
      const walk = stageOf(cupScenario(petite, petiteGround, CUP_SPECS.moved()), 'walk-to-table');
      expect(walk.status).toBe('failed');
      expect(walk.reason).toMatch(/the left (thumb|\w+ finger) is \d+\.\d mm inside the cup$/);
      expect(num(walk.measures!.bodyIntoSurfaceMm)).toBeGreaterThan(1);
    } finally {
      swinging.on = false;
    }
  });
});

describe('kneeBendFor (interaction 1.1.0)', () => {
  it('moves the pelvis back until both ankles are within their range, with the feet flat on their anchors', () => {
    const { pose, anchors } = standing();
    const ankleMax = JOINT_LIMITS.ankle.flex[1] - KNEE_BEND.ankleMarginDeg;
    for (const drop of [0.05, 0.1, 0.15]) {
      const b = kneeBendFor(skel, pose, anchors, 0, drop, axes);
      expect(b.ankleDeg).toBeLessThanOrEqual(ankleMax);
      expect(b.shift[2]).toBeCloseTo(-drop, 12);
      // heading 0 faces −Y: back is +Y
      expect(b.shift[1]).toBeCloseTo(b.back, 12);
      const w = worldTransforms(skel, kneeBentPose(skel, pose, b, anchors, axes));
      for (const s of ['L', 'R'] as const) {
        const f = w[jointBone(skel, `foot.${s}`)];
        expect(dist(f.t, anchors[s].t)).toBeLessThan(1e-4);
        expect(qAngle(qMul(qConj(anchors[s].q), f.q)) / DEG).toBeLessThan(0.01);
        expect(measureJoint(skel, w, axes.get(`foot.${s}`)!).flex).toBeLessThanOrEqual(ankleMax + 1e-9);
      }
    }
  });

  it('a straight-down bend of 15 cm would put the ankles at their limit and tip the feet off their anchors', () => {
    // why the pelvis moves back: the leg IK clamps the ankle at 20°, and the foot turns onto its heel
    const { pose, anchors } = standing();
    const p = kneeBentPose(skel, pose, { drop: 0.15, back: 0, shift: [0, 0, -0.15], ankleDeg: 0 }, anchors, axes);
    const w = worldTransforms(skel, p);
    const tipped = Math.max(...(['L', 'R'] as const).map((s) => qAngle(qMul(qConj(anchors[s].q), w[jointBone(skel, `foot.${s}`)].q)) / DEG));
    expect(tipped).toBeGreaterThan(5);
    expect(kneeBendFor(skel, pose, anchors, 0, 0.15, axes).back).toBeGreaterThan(0.1);
  });
});

describe('adductOutOfSupport (grasp 1.1.0)', () => {
  const hand = rigHand(skel, 'R', axes);
  const openPose = (): MotionPose => {
    const p = clonePose(standing().pose);
    for (const [b, q] of openHandLocals(skel, hand)) p.local[b] = [...q] as typeof q;
    return p;
  };
  const tip = (w: ReturnType<typeof worldTransforms>, d: Finger): V3 => {
    const b = hand.digits[d][2];
    const t = qRotate(w[b].q, [0, skel.lengths[b], 0]);
    return [w[b].t[0] + t[0], w[b].t[1] + t[1], w[b].t[2] + t[2]];
  };
  const spread = (w: ReturnType<typeof worldTransforms>, d: Finger): number => {
    const F = handFrame(hand, w);
    const v = qRotate(w[hand.digits[d][0]].q, [0, 1, 0]);
    return Math.atan2(dot(v, F.t), dot(v, F.f)) / DEG;
  };

  it('leaves a hand that is clear of every obstacle unchanged, bit for bit', () => {
    const p = openPose();
    const before = structuredClone(p);
    const r = adductOutOfSupport(skel, [p], hand, [() => 1]);
    expect(p).toEqual(before);
    for (const d of FINGERS) expect(r[d].adducted).toBe(0);
  });

  it('brings a little finger that reaches into a surface toward the middle finger until it is clear, without crossing the ring finger', () => {
    const p = openPose();
    const w = worldTransforms(skel, p);
    // the surface: a plane across the palm's width on the little finger's side, 3 mm short of its tip
    const knuckle = (d: Finger): V3 => w[hand.digits[d][0]].t;
    const F = handFrame(hand, w);
    const u: V3 = dot(sub(knuckle('little'), knuckle('middle')), F.t) > 0 ? F.t : [-F.t[0], -F.t[1], -F.t[2]];
    const level = dot(tip(w, 'little'), u) - 0.003;
    const r0 = hand.model.digits.little.radius;
    // preconditions: the little finger spreads beyond its knuckle, and its knuckle (which adduction does not move) is clear
    expect(level).toBeGreaterThan(dot(knuckle('little'), u) + r0);
    const plane = (q: V3): number => level - dot(q, u);
    const before = structuredClone(p);
    const order = Math.sign(spread(w, 'little') - spread(w, 'ring'));
    const r = adductOutOfSupport(skel, [p], hand, [plane]);
    expect(r.little.adducted).toBeGreaterThan(0);
    expect(r.little.adducted).toBeLessThanOrEqual(20);
    expect(r.little.penetration).toBeLessThanOrEqual(0);
    const w1 = worldTransforms(skel, p);
    expect(Math.sign(spread(w1, 'little') - spread(w1, 'ring'))).toBe(order);
    // the thumb, the index and the middle finger are not touched, nor is anything outside the hand
    const fingerBones = new Set(FINGERS.flatMap((d) => hand.digits[d]));
    const changed = p.local.map((q, i) => (q.every((x, k) => x === before.local[i][k]) ? -1 : i)).filter((i) => i >= 0);
    expect(changed.every((i) => fingerBones.has(i) && (hand.digits.little.includes(i) || hand.digits.ring.includes(i)))).toBe(true);
    expect(p.root).toEqual(before.root);
  });
});
