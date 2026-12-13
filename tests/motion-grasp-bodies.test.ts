// The reference cup scenario on the other two end-to-end bodies (motion scenario 1.1.0), and the pieces it added.
// e2e-02 (tall, heavy) cannot take the cup standing: every standing grip puts the hand or the open fingers into the
// table, so the knees bend (the pelvis also moves back to keep the ankles inside their range) and the spread ring and
// little fingers are brought toward the middle finger over the table. e2e-03 (senior, petite) has a hand for which the
// cup is 0.47 hand lengths across, too wide for the power grasps: it takes it with the character engine's
// large-diameter wrap. e2e-01 keeps the 1.0.0 rules bit for bit (tests/motion-scenario.test.ts pins its hash).
// The rig fixtures are skeleton-only (tests/fixtures/motion/README.md).
import { describe, expect, it } from 'vitest';
import { fixtureSkeleton } from './motion-fixture.js';
import { CUP_SCENARIO_GENERATOR_1_1, cupScenario, referenceCupSpec, type CupScenarioResult } from '../src/engines/motion/scenario.js';
import { trackHash } from '../src/engines/motion/fingerprint.js';
import { adductOutOfSupport, FINGERS, handFrame, openHandLocals, rigHand, type Finger } from '../src/engines/motion/grasp.js';
import { KNEE_BEND, kneeBendFor, kneeBentPose } from '../src/engines/motion/interaction.js';
import type { Surface } from '../src/engines/motion/objects.js';
import { JOINT_LIMITS, jointAxes, measureJoint } from '../src/engines/motion/anatomy.js';
import { neutralStance, stanceParams } from '../src/engines/motion/stance.js';
import { clonePose, jointBone, worldTransforms, type MotionPose, type Skeleton } from '../src/engines/motion/skeleton.js';
import { DEG, dist, dot, qAngle, qConj, qMul, qRotate, sub, type V3 } from '../src/engines/motion/math.js';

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

const runs: Partial<Record<'e2e-02-tall-heavy' | 'e2e-03-senior-petite', CupScenarioResult>> = {};
const run = (id: 'e2e-02-tall-heavy' | 'e2e-03-senior-petite'): CupScenarioResult => {
  if (!runs[id]) {
    const { skel, ground } = fixtureSkeleton(id);
    runs[id] = cupScenario(skel, ground, referenceCupSpec());
  }
  return runs[id]!;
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
function digitsIntoSurfacesMm(id: 'e2e-02-tall-heavy' | 'e2e-03-senior-petite', r: CupScenarioResult, frames: [number, number]): number {
  const { skel } = fixtureSkeleton(id);
  const spec = referenceCupSpec();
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
        for (const surface of [spec.pickFrom, spec.placeOn])
          deepest = Math.max(deepest, (hand.model.digits[d].radius - segmentBoxDistance(surface, head, tail, floor)) * 1000);
      }
  }
  return deepest;
}

describe('the independent capsule check', () => {
  const box: Surface = { id: 't', kind: 'table', centre: [0.3, -0.5], size: [0.2, 0.2], height: 0.76, yaw: 0.4 };
  const toWorld = (l: V3): V3 => [0.3 + Math.cos(0.4) * l[0] - Math.sin(0.4) * l[1], -0.5 + Math.sin(0.4) * l[0] + Math.cos(0.4) * l[1], l[2]];
  it('measures a box: above the top, inside, past an edge', () => {
    expect(boxDistance(box, toWorld([0.05, -0.02, 0.8]), 0)).toBeCloseTo(0.04, 12);
    expect(boxDistance(box, toWorld([0.08, 0, 0.5]), 0)).toBeCloseTo(-0.02, 12);
    expect(boxDistance(box, toWorld([0.13, 0, 0.8]), 0)).toBeCloseTo(Math.hypot(0.03, 0.04), 12);
  });
  it('finds a segment\'s closest approach to a box corner between its samples', () => {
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

/** Every stage done, the verdict ok, no hand in the table on any stage that measures it. */
function checkComplete(id: 'e2e-02-tall-heavy' | 'e2e-03-senior-petite', r: CupScenarioResult) {
  expect(r.track.stages.map((s) => s.name)).toEqual(STAGES);
  expect(r.track.stages.filter((s) => s.status !== 'done').map((s) => `${s.name}: ${s.reason}`)).toEqual([]);
  expect(r.verdict.ok).toBe(true);
  expect(r.qc.ok).toBe(true);
  expect(r.qc.findings.filter((f) => f.severity === 'error')).toEqual([]);
  for (const s of r.track.stages)
    if (s.measures?.handIntoSurfaceMm !== undefined) {
      expect(num(s.measures.handIntoSurfaceMm), s.name).toBeLessThanOrEqual(1);
      expect(digitsIntoSurfacesMm(id, r, s.frames!), s.name).toBeLessThanOrEqual(1);
    }
  expect(num(stageOf(r, 'grasp-choice').measures!.obstacleMm)).toBeLessThanOrEqual(1);
  expect(num(stageOf(r, 'contact').measures!.cupPenetrationMm)).toBeLessThanOrEqual(3);
  expect(r.track.generator).toBe(CUP_SCENARIO_GENERATOR_1_1);
}

describe('cup scenario on e2e-02 (tall, heavy): knee bend and fingers out of the table', () => {
  it('completes every stage with no QC finding before or after recovery', { timeout: 300_000 }, () => {
    const r = run('e2e-02-tall-heavy');
    checkComplete('e2e-02-tall-heavy', r);
    expect(r.qc.findings).toEqual([]);
    expect(r.recovery?.qc.findings ?? []).toEqual([]);
  });

  it('bends the knees with the ankles in range and the centre of mass over the feet, and slides the open hand in clear of the table', { timeout: 300_000 }, () => {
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

  it('is the track recorded on the development machine (bit-identical)', { timeout: 300_000 }, () => {
    // same evidence as the e2e-01 reference hash (tests/motion-scenario.test.ts): if it fails on another machine, the
    // track is machine-dependent; record that in docs/motion/README.md instead of updating the hash
    expect(trackHash(run('e2e-02-tall-heavy').track)).toBe('7834f544f1a5628a5aef08c1');
  });
});

describe('cup scenario on e2e-03 (senior, petite): large-diameter wrap', () => {
  it('completes every stage with the large-diameter grasp, palm and five digits on the cup', { timeout: 300_000 }, () => {
    const r = run('e2e-03-senior-petite');
    checkComplete('e2e-03-senior-petite', r);
    const m = stageOf(r, 'grasp-choice').measures!;
    expect(m.strategy).toBe('large-diameter');
    expect(m.strategyVersion).toBe('1.0.0');
    expect(String(stageOf(r, 'closure').measures!.touching).split(',').sort()).toEqual(['index', 'little', 'middle', 'ring', 'thumb']);
    expect(stageOf(r, 'closure').measures!.holds).toBe(true);
  });

  it('raises the approach arc when a fingertip would cross the table edge on the 1.0.0 arc (scenario 1.1.0)', { timeout: 300_000 }, () => {
    // on the 60 mm arc the middle fingertip passed 1.6 mm into the table's front edge (frame 94); the bone heads,
    // all the 1.0.0 stage measure sampled, stayed clear. The least higher arc that keeps the digits out is 80 mm
    const r = run('e2e-03-senior-petite');
    const m = stageOf(r, 'approach').measures!;
    expect(m.approachArcMm).toBe(80);
    expect(num(m.lowArcIntoSurfaceMm)).toBeGreaterThan(1);
    expect(num(m.handIntoSurfaceMm)).toBeLessThanOrEqual(1);
    expect(r.track.notes.join('\n')).toMatch(/approach 1\.1\.0: on the 60 mm arc the fingers went \d+\.\d mm into the table, so the hand rises on a 80 mm arc/);
    // e2e-02 keeps the 1.0.0 arc: its fingers stay out of the table on it
    expect(stageOf(run('e2e-02-tall-heavy'), 'approach').measures!.approachArcMm).toBeUndefined();
  });

  it('leaves QC warnings only, before and after recovery, and after recovery only in the walk to the table', { timeout: 300_000 }, () => {
    // the walk-to-table warnings (foot slide and drift of foot.L, knee and toe pops) are the same with and without
    // the 1.1.0 changes: the walk is built before the grasp and does not depend on it (docs/motion/README.md, Limits)
    const r = run('e2e-03-senior-petite');
    const walk = stageOf(r, 'walk-to-table').frames!;
    const inWalk = (f: { frames: [number, number] }) => f.frames[1] <= walk[1] + 3;
    expect(r.qc.findings.filter((f) => f.severity !== 'warning')).toEqual([]);
    // recovery 1.1.0: the foot re-lock of frames 14–15 and 43–44 is not applied, because the creep it removes would
    // land in one 6.7 / 8.5 mm step into the next frame (two errors the input did not have); the pops are smoothed.
    // 1.2.0 agrees: neither re-lock removes more slide than it adds (3.3 against 4.9, 5.6 against 5.6 mm/frame)
    const rec = r.recovery!;
    expect(rec.qc.ok).toBe(true);
    expect(rec.qc.findings.filter((f) => f.severity !== 'warning')).toEqual([]);
    expect(rec.introduced).toEqual([]);
    expect(rec.qc.findings.filter((f) => !inWalk(f))).toEqual([]);
    expect(rec.actions.filter((a) => a.kind === 'foot-relock')).toEqual([]);
    expect(rec.skipped.filter((x) => /would slide \d+\.\d mm\/frame/.test(x.reason)).map((x) => x.finding.frames)).toEqual([
      [14, 15],
      [43, 48],
    ]);
  });

  it('is the track recorded on the development machine (bit-identical)', { timeout: 300_000 }, () => {
    expect(trackHash(run('e2e-03-senior-petite').track)).toBe('1b62d15fc387f8169d471f18');
    // the recovered track (recovery 1.1.0: the walk's pops smoothed, no foot re-lock)
    expect(trackHash(run('e2e-03-senior-petite').recovered)).toBe('a680c620b3ac39a74d4efeab');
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
