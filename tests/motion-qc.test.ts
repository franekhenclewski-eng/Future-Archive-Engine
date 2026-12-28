// Motion QC and conservative recovery (src/engines/motion/qc.ts, recovery.ts) on the CC0 fixture rig with synthetic
// tracks built here: every check fires on the frames it should with the right severity, clean tracks pass, recovery
// fixes what it claims and reports the rest honestly, and everything is deterministic.
import { describe, expect, it } from 'vitest';
import { fixtureSkeleton } from './motion-fixture.js';
import { neutralStance, rotateAbout, stanceParams } from '../src/engines/motion/stance.js';
import { clonePose, jointBone, worldTransforms, type MotionPose, type Side } from '../src/engines/motion/skeleton.js';
import { addJoint, jointAxes, measureJoint, setJoint } from '../src/engines/motion/anatomy.js';
import { limbBones, rotateBoneWorld, setBoneWorldRotation } from '../src/engines/motion/ik.js';
import { footSoles } from '../src/engines/motion/balance.js';
import { MOTION_TRACK_SCHEMA, attachedPose, type FootPlant, type MotionTrack, type ObjectTrack } from '../src/engines/motion/track.js';
import { add, qAxisAngle, scale, sub, xApply, type V3, type Xform } from '../src/engines/motion/math.js';
import {
  MOTION_QC_PROVISIONAL,
  MOTION_QC_THRESHOLDS,
  MOTION_QC_THRESHOLD_NOTES,
  footPivots,
  motionQc,
  plantDrift,
  plantSlide,
  shapeLowestZ,
  shapeSignedDistance,
  type MotionQcResult,
  type QcFinding,
} from '../src/engines/motion/qc.js';
import { recoverTrack } from '../src/engines/motion/recovery.js';
import { surfaceTrack } from '../src/engines/motion/objects.js';

const { skel, ground } = fixtureSkeleton();
const axes = jointAxes(skel);
const sp = stanceParams(skel, ground);
const base = neutralStance(skel, sp, { x: 0, y: 0, heading: 0 }, 0).pose;
const baseWorld = worldTransforms(skel, base);
const opts = { restGround: ground, axes };
const N = 30;

function makeTrack(frames: MotionPose[], extra: Partial<MotionTrack> = {}): MotionTrack {
  return {
    schema: MOTION_TRACK_SCHEMA,
    generator: 'test.synthetic@0.0.0',
    skeleton: { fingerprint: 'fixture', bones: skel.bones.length },
    fps: 30,
    frames,
    stages: [],
    plants: [],
    contacts: [],
    objects: [],
    attachments: [],
    notes: [],
    ...extra,
  };
}
/** N copies of the neutral stance, each edited by `edit`. */
const frames = (edit?: (f: number, p: MotionPose) => void, n = N): MotionPose[] =>
  Array.from({ length: n }, (_, f) => {
    const p = clonePose(base);
    edit?.(f, p);
    return p;
  });
const moveRoot = (p: MotionPose, d: V3): void => {
  p.root = { q: p.root.q, t: add(p.root.t, d) };
};
const footLock = (s: Side): Xform => {
  const x = baseWorld[jointBone(skel, `foot.${s}`)];
  return { q: [...x.q], t: [...x.t] };
};
const plant = (s: Side, frames: [number, number], extra: Partial<FootPlant> = {}): FootPlant => ({ side: s, frames, lock: footLock(s), ground: 0, ...extra });
const find = (r: { findings: QcFinding[] }, check: string, joint?: string): QcFinding[] => r.findings.filter((f) => f.check === check && (joint === undefined || f.joint === joint));
const errors = (r: MotionQcResult): QcFinding[] => r.findings.filter((f) => f.severity === 'error');
const box = (size: V3): ObjectTrack['shape'] => ({ kind: 'box', size });
const still = (t: V3, n = N): Xform[] => Array.from({ length: n }, () => ({ q: [1, 0, 0, 0], t: [...t] }));

describe('motion QC thresholds', () => {
  it('documents every threshold and marks the provisional ones', () => {
    for (const k of Object.keys(MOTION_QC_THRESHOLDS)) expect(MOTION_QC_THRESHOLD_NOTES[k as keyof typeof MOTION_QC_THRESHOLDS]?.note.length).toBeGreaterThan(10);
    expect(Object.keys(MOTION_QC_THRESHOLD_NOTES).sort()).toEqual(Object.keys(MOTION_QC_THRESHOLDS).sort());
    // only two rest on something other than a starting value: the anatomy model's tolerance and floating point. A
    // comparison with captured motion is no calibration: it must not take a threshold off this list by itself
    expect(Object.keys(MOTION_QC_THRESHOLDS).filter((k) => !(MOTION_QC_PROVISIONAL as readonly string[]).includes(k))).toEqual(['limitWarnDeg', 'attachmentErrorMm']);
    // what captured walking and running can say something about names its comparison
    const compared = Object.entries(MOTION_QC_THRESHOLD_NOTES).filter(([, v]) => /compared/.test(v.note));
    expect(compared.map(([k]) => k)).toEqual(['slideWarnMm', 'slideErrorMm', 'driftWarnMm', 'driftErrorMm', 'limitErrorDeg', 'popRatio', 'popMinDeg', 'popNeighbours', 'rootSpeedErrorMps']);
    expect(MOTION_QC_THRESHOLDS).toMatchObject({
      slideWarnMm: 2,
      slideErrorMm: 5,
      driftWarnMm: 10,
      driftErrorMm: 25,
      penetrationWarnMm: 5,
      penetrationErrorMm: 10,
      limitWarnDeg: 2,
      limitErrorDeg: 8,
      popRatio: 3,
      popMinDeg: 12,
      rootSpeedErrorMps: 4,
    });
  });
});

describe('clean tracks', () => {
  it('a planted neutral stance has no finding at all', () => {
    const r = motionQc(skel, makeTrack(frames(), { plants: [plant('L', [0, N - 1]), plant('R', [0, N - 1])] }), opts);
    expect(r.findings).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.measures['feet.soleModel']).toBe(1);
    expect(r.measures['footSlide.maxMmPerFrame']).toBeLessThan(1e-6);
    expect(r.measures['footPenetration.maxMm']).toBeLessThan(0.01);
  });

  it('a root moving at walking speed without plants has no finding', () => {
    const r = motionQc(skel, makeTrack(frames((f, p) => moveRoot(p, [0, (-1.2 * f) / 30, 0]))), opts);
    expect(r.findings).toEqual([]);
    expect(r.measures['root.maxSpeedMps']).toBeCloseTo(1.2, 6);
  });

  it('works without a sole model (foot joints) and says so', () => {
    const r = motionQc(skel, makeTrack(frames(), { plants: [plant('L', [0, N - 1]), plant('R', [0, N - 1])] }), { axes });
    expect(r.findings).toEqual([]);
    expect(r.measures['feet.soleModel']).toBe(0);
  });
});

describe('foot checks', () => {
  // the body slides 4 mm/frame to its left over frames 5–14 and stays 40 mm off; only the left foot is declared planted
  const offset = (f: number): number => 0.004 * Math.min(10, Math.max(0, f - 4));
  const slideTrack = (): MotionTrack =>
    makeTrack(
      frames((f, p) => moveRoot(p, [offset(f), 0, 0])),
      { plants: [plant('L', [0, N - 1])] },
    );

  it('reports the slide per frame and the drift from the lock, grouped into frame ranges', () => {
    const r = motionQc(skel, slideTrack(), opts);
    const slide = find(r, 'foot-slide');
    expect(slide).toHaveLength(1);
    expect(slide[0]).toMatchObject({ joint: 'foot.L', severity: 'warning', frames: [5, 14], threshold: 2 });
    expect(slide[0].value).toBeCloseTo(4, 3);
    const drift = find(r, 'foot-drift');
    expect(drift).toHaveLength(1);
    expect(drift[0]).toMatchObject({ joint: 'foot.L', severity: 'error', frames: [7, N - 1], threshold: 25 });
    expect(drift[0].value).toBeCloseTo(40, 3);
    expect(find(r, 'foot-slide', 'foot.R')).toEqual([]);
    expect(r.ok).toBe(false);
  });

  it('grades a fast slide as an error', () => {
    const r = motionQc(
      skel,
      makeTrack(
        frames((f, p) => moveRoot(p, [f === 10 ? 0.006 : f > 10 ? 0.012 : 0, 0, 0])),
        { plants: [plant('R', [0, N - 1])] },
      ),
      opts,
    );
    const slide = find(r, 'foot-slide', 'foot.R');
    expect(slide.map((f) => [f.frames, f.severity])).toEqual([[[10, 11], 'error']]);
    expect(slide[0].value).toBeCloseTo(6, 3);
  });

  it('does not call a roll about the loaded heel or ball a slide (pivot model)', () => {
    const pl = plant('L', [0, 10]);
    const soles = footSoles(skel, ground);
    const pv = footPivots(skel, 'L', soles);
    expect(pv.soles).toBe(true);
    const lock = pl.lock;
    const rolledHeel = rotateAbout(lock, xApply(lock, pv.heel), [1, 0, 0], 12 * (Math.PI / 180));
    const rolledBall = rotateAbout(lock, xApply(lock, pv.ball), [1, 0, 0], -15 * (Math.PI / 180));
    expect(plantDrift(rolledHeel, pl, 'heel', pv)).toBeLessThan(1e-9);
    expect(plantDrift(rolledBall, pl, 'ball', pv)).toBeLessThan(1e-9);
    expect(plantDrift(rolledHeel, pl, 'ball', pv)).toBeGreaterThan(0.01);
    expect(plantSlide(lock, rolledHeel, 'either', pv)).toBeLessThan(1e-9);
    const slid: Xform = { q: lock.q, t: add(lock.t, [0.003, 0, 0]) };
    expect(plantSlide(lock, slid, 'either', pv)).toBeCloseTo(0.003, 9);
  });

  it('reports heel-strike frames it cannot check without a sole model as info only', () => {
    const phases = { heel: [0, 4] as [number, number], flat: [5, 25] as [number, number], toe: [26, N - 1] as [number, number] };
    const r = motionQc(skel, makeTrack(frames(), { plants: [plant('L', [0, N - 1], { phases })] }), { axes });
    expect(r.findings.map((f) => [f.check, f.severity, f.frames])).toEqual([['foot-slide-unchecked', 'info', [0, 4]]]);
    expect(r.ok).toBe(true);
    // with soles the same plant is fully checked and clean
    expect(motionQc(skel, makeTrack(frames(), { plants: [plant('L', [0, N - 1], { phases })] }), opts).findings).toEqual([]);
  });

  it('reports sole penetration by depth', () => {
    const drop = (f: number): number => (f >= 5 && f <= 7 ? 0.008 : f === 12 ? 0.015 : 0);
    const r = motionQc(skel, makeTrack(frames((f, p) => moveRoot(p, [0, 0, -drop(f)]))), opts);
    const pen = find(r, 'foot-penetration');
    expect(pen.map((f) => [f.joint, f.frames, f.severity])).toEqual([
      ['foot.L', [5, 7], 'warning'],
      ['foot.R', [5, 7], 'warning'],
      ['foot.L', [12, 12], 'error'],
      ['foot.R', [12, 12], 'error'],
    ]);
    expect(pen[0].value).toBeCloseTo(8, 1);
    expect(pen[2].value).toBeCloseTo(15, 1);
    // a plant on a raised surface: the foot is measured against the plant's ground
    const raised = motionQc(skel, makeTrack(frames(), { plants: [plant('L', [0, N - 1], { ground: 0.02 })] }), opts);
    expect(find(raised, 'foot-penetration', 'foot.L')[0]).toMatchObject({ frames: [0, N - 1], severity: 'error' });
  });
});

describe('joint limits, pops and root speed', () => {
  // elbows bent 9°/frame (no pop) past the 150° limit: left peaks at 165° (error), right at 156° (warning)
  const flexL = (f: number): number => (f <= 17 ? Math.min(12 + 9 * f, 165) : f <= 19 ? 165 : Math.max(12, 165 - 9 * (f - 19)));
  const flexR = (f: number): number => (f <= 18 ? Math.min(12 + 9 * f, 156) : Math.max(12, 156 - 9 * (f - 18)));
  const limitTrack = (): MotionTrack =>
    makeTrack(
      frames((f, p) => {
        setJoint(skel, p, axes.get('forearm.L')!, { flex: flexL(f), abd: 0, twist: 0 });
        setJoint(skel, p, axes.get('forearm.R')!, { flex: flexR(f), abd: 0, twist: 0 });
      }),
    );

  it('reports joint-limit runs with axis, severity and peak excess', () => {
    const r = motionQc(skel, limitTrack(), opts);
    const lim = find(r, 'joint-limit');
    // sorted by check, then frames, then joint
    expect(lim.map((f) => [f.joint, f.axis, f.frames, f.severity])).toEqual([
      ['forearm.R', 'flex', [16, 18], 'warning'],
      ['forearm.L', 'flex', [16, 20], 'error'],
    ]);
    expect(lim[1].value).toBeCloseTo(15, 3);
    expect(lim[1].threshold).toBe(8);
    expect(lim[0].value).toBeCloseTo(6, 3);
    expect(lim[0].threshold).toBe(2);
    expect(find(r, 'pose-pop')).toEqual([]);
  });

  it('reports a single-frame spike of one bone as a pop', () => {
    const r = motionQc(skel, makeTrack(frames((f, p) => f === 15 && addJoint(skel, p, axes.get('upperarm.L')!, { flex: 30 }))), opts);
    expect(r.findings.map((f) => [f.check, f.joint, f.frames, f.severity])).toEqual([['pose-pop', 'upperarm01.L', [15, 16], 'warning']]);
    // +30° of flexion at 9° abduction turns the bone by a little more than 30°
    expect(r.findings[0].value).toBeGreaterThan(29);
    expect(r.findings[0].value).toBeLessThan(32);
    expect(r.findings[0].threshold).toBe(12);
    expect(r.ok).toBe(true);
  });

  it('does not call steady fast motion a pop', () => {
    // 20°/frame every frame: fast, but no spike against its neighbours
    const r = motionQc(skel, makeTrack(frames((f, p) => addJoint(skel, p, axes.get('upperarm.L')!, { flex: f % 2 ? 20 : 0 }))), opts);
    expect(find(r, 'pose-pop')).toEqual([]);
  });

  it('reports the pelvis moving faster than 4 m/s as an error', () => {
    const x = (f: number): number => (5 / 30) * Math.min(5, Math.max(0, f - 9));
    const r = motionQc(skel, makeTrack(frames((f, p) => moveRoot(p, [x(f), 0, 0]))), opts);
    expect(r.findings.map((f) => [f.check, f.frames, f.severity])).toEqual([['root-speed', [10, 14], 'error']]);
    expect(r.findings[0].value).toBeCloseTo(5, 6);
  });
});

describe('contacts, attachments and objects', () => {
  const hand = jointBone(skel, 'hand.L');
  const palm = scale(add(baseWorld[hand].t, baseWorld[jointBone(skel, 'middle.L')].t), 0.5);

  it('measures geometric contact gaps (palm centre minus the soft-tissue allowance) and ignores visual proximity', () => {
    // a pillar standing on the floor with its top 17 mm under the palm centre: a 2 mm gap after the 15 mm allowance
    const H = palm[2] - (MOTION_QC_THRESHOLDS.contactSkinMm.hand + 2) / 1000;
    const pillar: ObjectTrack = { id: 'pillar', shape: box([0.06, 0.06, H]), poses: still([palm[0], palm[1], H / 2]) };
    const track = makeTrack(
      frames((f, p) => f >= 10 && f <= 14 && moveRoot(p, [0, 0, 0.018])),
      {
        objects: [pillar],
        contacts: [
          { id: 'touch', kind: 'geometric-contact', joint: 'hand.L', target: 'pillar', frames: [0, N - 1] },
          { id: 'near', kind: 'visual-proximity', joint: 'hand.R', target: 'pillar', frames: [0, N - 1] },
          { id: 'ghost', kind: 'geometric-contact', joint: 'hand.R', target: 'nothing', frames: [3, 4] },
        ],
      },
    );
    const r = motionQc(skel, track, opts);
    expect(r.findings.map((f) => [f.check, f.joint, f.object, f.frames, f.severity])).toEqual([
      ['contact-gap', 'hand.L', 'pillar', [10, 14], 'error'],
      ['contact-unmeasurable', 'hand.R', 'nothing', [3, 4], 'error'],
    ]);
    expect(r.findings[0].value).toBeCloseTo(20, 3);
    expect(r.findings[0].threshold).toBe(5);
    expect(r.measures['contact.maxGapMm']).toBeCloseTo(20, 3);
  });

  it('reports an attachment with a wrong offset and the object left hanging after release', () => {
    const offset: Xform = { q: [1, 0, 0, 0], t: [0, 0.08, 0] };
    const wrong: Xform = { q: [1, 0, 0, 0], t: [0.003, 0.08, 0] };
    const right = attachedPose(baseWorld[hand], offset);
    const bad = attachedPose(baseWorld[hand], wrong);
    const cup: ObjectTrack = { id: 'cup', shape: { kind: 'cylinder', radius: 0.04, length: 0.1, axis: 'z' }, poses: Array.from({ length: N }, (_, f) => (f < 10 ? right : bad)) };
    const track = makeTrack(frames(), { objects: [cup], attachments: [{ object: 'cup', bone: hand, joint: 'hand.L', frames: [0, 19], offset }] });
    const r = motionQc(skel, track, opts);
    expect(r.findings.map((f) => [f.check, f.object, f.frames, f.severity])).toEqual([
      ['attachment', 'cup', [10, 19], 'error'],
      ['unsupported-object', 'cup', [20, N - 1], 'error'],
    ]);
    expect(r.findings[0].value).toBeCloseTo(3, 6);
    expect(r.findings[1].value).toBeGreaterThan(500);
  });

  it('reports an object that moves by itself, unless a solver moves it', () => {
    const x = (f: number): number => 0.5 + 0.01 * Math.min(5, Math.max(0, f - 4));
    const crate: ObjectTrack = { id: 'crate', shape: box([0.2, 0.2, 0.2]), poses: Array.from({ length: N }, (_, f) => ({ q: [1, 0, 0, 0], t: [x(f), -0.5, 0.1] })) };
    const r = motionQc(skel, makeTrack(frames(), { objects: [crate] }), opts);
    expect(r.findings.map((f) => [f.check, f.object, f.frames, f.severity])).toEqual([['object-moves-by-itself', 'crate', [5, 9], 'error']]);
    expect(r.findings[0].value).toBeCloseTo(10, 6);
    const simulated = makeTrack(frames(), { objects: [crate], contacts: [{ id: 'push', kind: 'physically-simulated', joint: 'hand.L', target: 'crate', frames: [5, 9] }] });
    expect(motionQc(skel, simulated, opts).findings).toEqual([]);
    expect(motionQc(skel, makeTrack(frames(), { objects: [crate] }), { ...opts, simulatedObjects: ['crate'] }).findings).toEqual([]);
  });

  it('accepts objects resting on the floor or on a support top, and fixed set pieces', () => {
    const table: ObjectTrack = { id: 'table', shape: box([1, 0.6, 0.75]), poses: still([0, -1, 0.375]), supportTop: { height: 0.75, halfSize: [0.5, 0.3], centre: [0, -1] } };
    const book: ObjectTrack = { id: 'book', shape: box([0.2, 0.15, 0.03]), poses: still([0.1, -1, 0.765]) };
    const floating: ObjectTrack = { id: 'book2', shape: box([0.2, 0.15, 0.03]), poses: still([-0.2, -1, 0.795]) };
    const shelf: ObjectTrack = { id: 'shelf', shape: box([0.8, 0.25, 0.02]), poses: still([0, 1, 1.5]) };
    const r = motionQc(skel, makeTrack(frames(), { objects: [table, book, floating, shelf] }), { ...opts, fixedObjects: ['shelf'] });
    expect(r.findings.map((f) => [f.check, f.object, f.frames, f.severity])).toEqual([['unsupported-object', 'book2', [0, N - 1], 'error']]);
    expect(r.findings[0].value).toBeCloseTo(30, 6);
  });

  it('a support that is turned offers its turned top: what stands on its corner rests, what stands beside it does not', () => {
    const yaw = -0.6;
    const counter = surfaceTrack({ id: 'counter', kind: 'counter', centre: [0.9, -1.2], size: [0.6, 1], height: 1, yaw }, N);
    const at = (x: number, y: number): V3 => [0.9 + Math.cos(yaw) * x - Math.sin(yaw) * y, -1.2 + Math.sin(yaw) * x + Math.cos(yaw) * y, 1.05];
    // on the turned top but outside a rectangle along the world's axes, and the other way round
    const [on, off] = [at(-0.2, -0.4), at(-0.34, 0.3)];
    const inWorldAxes = ([x, y]: V3) => Math.abs(x - 0.9) <= 0.3 && Math.abs(y + 1.2) <= 0.5;
    expect([on, off].map(inWorldAxes)).toEqual([false, true]);
    const cup = (id: string, t: V3): ObjectTrack => ({ id, shape: box([0.08, 0.08, 0.1]), poses: still(t) });
    const r = motionQc(skel, makeTrack(frames(), { objects: [counter, cup('on', on), cup('off', off)] }), opts);
    expect(r.findings.map((f) => [f.check, f.object])).toEqual([['unsupported-object', 'off']]);
  });

  it('measures shapes exactly (signed distance, lowest point)', () => {
    const pose: Xform = { q: [1, 0, 0, 0], t: [0, 0, 1] };
    expect(shapeSignedDistance(box([0.2, 0.2, 0.2]), pose, [0, 0, 1.15])).toBeCloseTo(0.05, 12);
    expect(shapeSignedDistance(box([0.2, 0.2, 0.2]), pose, [0, 0, 1.02])).toBeCloseTo(-0.08, 12);
    expect(shapeSignedDistance({ kind: 'cylinder', radius: 0.1, length: 0.4, axis: 'z' }, pose, [0.3, 0, 1])).toBeCloseTo(0.2, 12);
    const lying: Xform = { q: [Math.SQRT1_2, Math.SQRT1_2, 0, 0], t: [0, 0, 0.1] };
    expect(shapeLowestZ({ kind: 'cylinder', radius: 0.1, length: 0.4, axis: 'z' }, lying)).toBeCloseTo(0, 12);
  });
});

describe('stages and structure', () => {
  it('reports every failed required stage as an error and failed optional stages as warnings', () => {
    const track = makeTrack(frames(), {
      stages: [
        { name: 'approach', required: true, status: 'done', frames: [0, 9], reason: 'walked 1.2 m' },
        { name: 'grip', required: true, status: 'failed', frames: [10, 20], reason: 'hand could not reach the handle' },
        { name: 'wave', required: false, status: 'not-run', frames: null, reason: 'grip failed' },
      ],
    });
    const r = motionQc(skel, track, opts);
    expect(r.findings.map((f) => [f.check, f.frames, f.severity])).toEqual([
      ['required-stage', [10, 20], 'error'],
      ['optional-stage', [0, N - 1], 'warning'],
    ]);
    expect(r.findings[0].reason).toContain('grip: failed (hand could not reach the handle)');
    expect(r.ok).toBe(false);
  });

  it('reports a track that does not fit the skeleton instead of throwing', () => {
    const r = motionQc(skel, { ...makeTrack(frames()), skeleton: { fingerprint: 'other', bones: 52 } }, opts);
    expect(r.ok).toBe(false);
    expect(r.findings.map((f) => f.check)).toEqual(['track-structure']);
    const short: ObjectTrack = { id: 'mug', shape: box([0.1, 0.1, 0.1]), poses: still([0, 0, 0.05], 3) };
    const r2 = motionQc(skel, makeTrack(frames(), { objects: [short], plants: [plant('L', [20, 40])] }), opts);
    expect(r2.findings.map((f) => [f.check, f.object ?? f.joint])).toEqual([
      ['track-structure', 'mug'],
      ['track-structure', 'foot.L'],
    ]);
  });
});

describe('recovery', () => {
  it('re-locks a sliding planted foot with leg IK, only on the flagged frames and only the leg', () => {
    const offset = (f: number): number => 0.004 * Math.min(10, Math.max(0, f - 4));
    const track = makeTrack(
      frames((f, p) => moveRoot(p, [offset(f), 0, 0])),
      { plants: [plant('L', [0, N - 1])] },
    );
    const qc = motionQc(skel, track, opts);
    const rec = recoverTrack(skel, track, qc, opts);
    expect(rec.actions.map((a) => [a.kind, a.joint, a.frames, a.resolved])).toEqual([['foot-relock', 'foot.L', [5, N - 1], true]]);
    expect(rec.actions[0].magnitude).toBeCloseTo(40, 0);
    expect(rec.actions[0].unit).toBe('mm');
    expect(rec.actions[0].addresses.map((f) => f.check)).toEqual(['foot-slide', 'foot-drift']);
    expect(find(rec.qc, 'foot-slide')).toEqual([]);
    expect(find(rec.qc, 'foot-drift')).toEqual([]);
    expect(rec.remaining).toEqual(rec.qc.findings);
    expect(rec.introduced).toEqual([]);
    expect(rec.qc.measures['footDrift.maxMm']).toBeLessThan(1);
    // untouched outside the flagged frames; inside, only the left leg changed
    for (let f = 0; f < 5; f++) expect(rec.track.frames[f]).toEqual(track.frames[f]);
    const leg = new Set(limbBones(skel, 'leg', 'L'));
    for (let f = 5; f < N; f++) {
      expect(rec.track.frames[f].root).toEqual(track.frames[f].root);
      rec.track.frames[f].local.forEach((q, b) => {
        if (!leg.has(b)) expect(q).toEqual(track.frames[f].local[b]);
      });
    }
    // the input track is not changed
    expect(track.frames[10].local).toEqual(frames((f, p) => moveRoot(p, [offset(f), 0, 0]))[10].local);
  });

  it('does not re-lock flagged frames when the foot would then skate into the next frame it leaves alone (recovery 1.1.0)', () => {
    // a planted foot creeps off its lock: 3 mm/frame on frames 5–7 (slide warnings), then 0.5 and 0.3 mm/frame on
    // frames 8–9 (below the warning, drift under 10 mm: not flagged). Re-locking frames 5–7 alone would put the whole
    // 9.5 mm creep into the step from frame 7 to frame 8, an error the input did not have (seen on the e2e-03 walk)
    const offset = (f: number): number => (f <= 4 ? 0 : f <= 7 ? 0.003 * (f - 4) : f === 8 ? 0.0095 : 0.0098);
    const track = makeTrack(
      frames((f, p) => moveRoot(p, [offset(f), 0, 0])),
      { plants: [plant('L', [0, 9])] },
    );
    const qc = motionQc(skel, track, opts);
    expect(qc.findings.map((f) => [f.check, f.joint, f.frames, f.severity])).toEqual([['foot-slide', 'foot.L', [5, 7], 'warning']]);
    const rec = recoverTrack(skel, track, qc, opts);
    expect(rec.actions).toEqual([]);
    expect(rec.skipped.map((x) => [x.finding.check, x.reason])).toEqual([
      [
        'foot-slide',
        expect.stringMatching(
          /^foot\.L not re-locked: 3 frames \(5–7\) re-lock not applied: foot\.L would slide 9\.5 mm\/frame \(0\.5 before\) between frames 7 and 8, where the re-locked frames 5–7 meet a frame left as it was \(the re-lock removes 9\.0 mm\/frame of slide over frames 5–8 and adds 9\.0, worst slide there 3\.0 → 9\.5 mm\/frame\)$/,
        ),
      ],
    ]);
    expect(rec.track.frames).toEqual(track.frames);
    expect(rec.introduced).toEqual([]);
    expect(errors(rec.qc)).toEqual([]);
    expect(rec.remaining).toEqual(qc.findings);
  });

  it('re-locks a run whose edge step is smaller than the slide it removes (recovery 1.2.0)', () => {
    // the foot jumps 6 mm off its lock into frame 5 (a slide error), comes 3 mm back into frame 6 and stays 2.5 mm
    // off (0.5 mm/frame into frame 7, under the warning). Re-locking the flagged frames 5–6 makes the step into frame 7
    // 2.5 mm/frame, past the 1.1.0 edge bound, so 1.1.0 left the 6 mm error as it was; the re-lock removes 9 mm/frame
    // of slide and adds 2 mm/frame, and its worst slide falls from 6 to 2.5 mm/frame (a warning)
    const offset = (f: number): number => (f <= 4 ? 0 : f === 5 ? 0.006 : f === 6 ? 0.003 : 0.0025);
    const track = makeTrack(
      frames((f, p) => moveRoot(p, [offset(f), 0, 0])),
      { plants: [plant('L', [0, 11])] },
    );
    const qc = motionQc(skel, track, opts);
    expect(qc.findings.map((f) => [f.check, f.joint, f.frames, f.severity])).toEqual([['foot-slide', 'foot.L', [5, 6], 'error']]);
    const rec = recoverTrack(skel, track, qc, opts);
    // not resolved: the re-run still reports a slide over the changed frames plus the next one (the edge step into 7)
    expect(rec.actions.map((a) => [a.kind, a.joint, a.frames, a.resolved])).toEqual([['foot-relock', 'foot.L', [5, 6], false]]);
    expect(rec.actions[0].detail).toMatch(
      /applied although foot\.L slides 2\.5 mm\/frame \(0\.5 before\) between frames 6 and 7: the re-lock removes 9\.0 mm\/frame of slide over frames 5–7 and adds 2\.0, worst slide there 6\.0 → 2\.5 mm\/frame/,
    );
    expect(rec.skipped).toEqual([]);
    expect(errors(rec.qc)).toEqual([]);
    expect(rec.qc.ok).toBe(true);
    // the edge step is the one warning left, and it is new
    expect(rec.qc.findings.map((f) => [f.check, f.joint, f.frames, f.severity])).toEqual([['foot-slide', 'foot.L', [7, 7], 'warning']]);
    expect(rec.introduced.map((f) => [f.check, f.frames, f.severity])).toEqual([['foot-slide', [7, 7], 'warning']]);
    for (let f = 0; f < N; f++) if (f < 5 || f > 6) expect(rec.track.frames[f]).toEqual(track.frames[f]);
  });

  it('clamps joint-limit violations on the flagged frames only', () => {
    const flexL = (f: number): number => (f <= 17 ? Math.min(12 + 9 * f, 165) : f <= 19 ? 165 : Math.max(12, 165 - 9 * (f - 19)));
    const track = makeTrack(frames((f, p) => setJoint(skel, p, axes.get('forearm.L')!, { flex: flexL(f), abd: 0, twist: 0 })));
    const qc = motionQc(skel, track, opts);
    const rec = recoverTrack(skel, track, qc, opts);
    expect(rec.actions.map((a) => [a.kind, a.joint, a.frames, a.resolved])).toEqual([['limit-clamp', 'forearm.L', [16, 20], true]]);
    expect(rec.actions[0].magnitude).toBeCloseTo(15, 3);
    expect(rec.remaining).toEqual([]);
    for (let f = 16; f <= 20; f++) expect(measureJoint(skel, worldTransforms(skel, rec.track.frames[f]), axes.get('forearm.L')!).flex).toBeCloseTo(150, 6);
    for (let f = 0; f < N; f++) if (f < 16 || f > 20) expect(rec.track.frames[f]).toEqual(track.frames[f]);
  });

  it('smooths a single-frame pop in a 3-frame window and leaves the other frames alone', () => {
    const track = makeTrack(frames((f, p) => f === 15 && addJoint(skel, p, axes.get('upperarm.L')!, { flex: 30 })));
    const rec = recoverTrack(skel, track, motionQc(skel, track, opts), opts);
    expect(rec.actions.map((a) => [a.kind, a.joint, a.frames, a.resolved])).toEqual([['pop-smooth', 'upperarm01.L', [15, 15], true]]);
    expect(rec.actions[0].magnitude).toBeGreaterThan(29);
    expect(rec.actions[0].magnitude).toBeLessThan(32);
    expect(rec.remaining).toEqual([]);
    for (let f = 0; f < N; f++) if (f !== 15) expect(rec.track.frames[f]).toEqual(track.frames[f]);
  });

  it('does not mark a fix resolved when the re-run still reports it', () => {
    // a 3-frame offset reads as two steps (into frame 15, out at 18): halving a step leaves a pop
    const track = makeTrack(frames((f, p) => f >= 15 && f <= 17 && addJoint(skel, p, axes.get('upperarm.L')!, { flex: 30 })));
    const qc = motionQc(skel, track, opts);
    expect(find(qc, 'pose-pop').map((f) => f.frames)).toEqual([
      [15, 15],
      [18, 18],
    ]);
    const rec = recoverTrack(skel, track, qc, opts);
    expect(rec.actions.length).toBe(2);
    expect(rec.actions.every((a) => !a.resolved)).toBe(true);
    expect(find(rec.qc, 'pose-pop').length).toBeGreaterThan(0);
    // an unreachable lock: the leg IK gets closer, the drift remains and is reported, not claimed fixed
    const far = makeTrack(frames(), { plants: [plant('L', [0, N - 1], { lock: { q: footLock('L').q, t: add(footLock('L').t, [0.6, 0, 0]) } })] });
    const farRec = recoverTrack(skel, far, motionQc(skel, far, opts), opts);
    expect(farRec.actions.map((a) => [a.kind, a.resolved])).toEqual([['foot-relock', false]]);
    expect(find(farRec.qc, 'foot-drift', 'foot.L')[0]?.severity).toBe('error');
  });

  it('does not smooth a pop when that would move a planted foot off its lock (do-no-harm guard)', () => {
    // frame 15 swings the planted left leg 40° about the hip–ankle line with the foot kept on its lock: the thigh and
    // the foot bone pop; smoothing either alone would drag the foot off the lock, so neither is applied
    const lock = footLock('L');
    const thigh = jointBone(skel, 'thigh.L'),
      foot = jointBone(skel, 'foot.L');
    const track = makeTrack(
      frames((f, p) => {
        if (f !== 15) return;
        const w = worldTransforms(skel, p);
        rotateBoneWorld(skel, p, w, thigh, qAxisAngle(sub(w[foot].t, w[thigh].t), (40 * Math.PI) / 180));
        setBoneWorldRotation(skel, p, worldTransforms(skel, p), foot, lock.q);
      }),
      { plants: [plant('L', [0, N - 1])] },
    );
    const qc = motionQc(skel, track, opts);
    expect(find(qc, 'pose-pop').map((f) => [f.joint, f.frames])).toEqual([
      ['foot.L', [15, 16]],
      ['upperleg01.L', [15, 16]],
    ]);
    expect(find(qc, 'foot-slide')).toEqual([]);
    expect(find(qc, 'foot-drift')).toEqual([]);
    const rec = recoverTrack(skel, track, qc, opts);
    expect(rec.actions.filter((a) => a.kind === 'pop-smooth')).toEqual([]);
    const popSkips = rec.skipped.filter((x) => x.finding.check === 'pose-pop');
    expect(popSkips).toHaveLength(2);
    for (const x of popSkips) expect(x.reason).toMatch(/^pop not smoothed: it would worsen planted foot\.L \(drift from its lock\) from 0\.0 to \d+\.\d mm$/);
    expect(rec.introduced).toEqual([]);
    for (let f = 0; f < N; f++) if (f !== 15) expect(rec.track.frames[f]).toEqual(track.frames[f]);
    expect(find(rec.qc, 'foot-drift')).toEqual([]);
  });

  it('smooths a knee pop that dragged a planted foot, which also clears the slide', () => {
    const track = makeTrack(
      frames((f, p) => f === 15 && addJoint(skel, p, axes.get('shin.L')!, { flex: 30 })),
      { plants: [plant('L', [0, N - 1])] },
    );
    const qc = motionQc(skel, track, opts);
    expect(find(qc, 'pose-pop').map((f) => [f.joint, f.frames])).toEqual([['lowerleg01.L', [15, 16]]]);
    expect(find(qc, 'foot-slide', 'foot.L').map((f) => [f.frames, f.severity])).toEqual([[[15, 16], 'error']]);
    const rec = recoverTrack(skel, track, qc, opts);
    expect(rec.actions.map((a) => [a.kind, a.joint, a.frames, a.resolved])).toEqual([['pop-smooth', 'lowerleg01.L', [15, 15], true]]);
    expect(rec.skipped.map((x) => [x.finding.check, x.reason])).toEqual([
      ['foot-slide', 'foot.L not re-locked: 2 frames (15–16) already within 0.5 mm of the lock'],
      ['foot-drift', 'foot.L not re-locked: frame 15 already within 0.5 mm of the lock'],
    ]);
    expect(rec.remaining).toEqual([]);
  });

  it('skips what it does not fix and says why; pops wider than the window are left alone', () => {
    const track = makeTrack(frames(), { objects: [{ id: 'cup', shape: box([0.08, 0.08, 0.1]), poses: still([0.3, -0.3, 0.9]) }] });
    const qc = motionQc(skel, track, opts);
    const synthetic: QcFinding = { check: 'pose-pop', severity: 'warning', joint: 'upperarm01.L', frames: [10, 13], value: 40, threshold: 12, reason: 'synthetic' };
    const rec = recoverTrack(skel, track, { ...qc, findings: [...qc.findings, synthetic] }, opts);
    expect(rec.actions).toEqual([]);
    expect(rec.skipped.map((s) => [s.finding.check, s.reason])).toEqual([
      ['pose-pop', 'pop over 4 frames: wider than a 3-frame window can smooth'],
      ['unsupported-object', 'not recovered: placing an object on a support is a scene decision'],
    ]);
    expect(rec.remaining.map((f) => f.check)).toEqual(['unsupported-object']);
    expect(rec.track.frames).toEqual(track.frames);
    // a fix not requested is not applied
    const slideTrack = makeTrack(
      frames((f, p) => moveRoot(p, [f > 4 ? 0.01 : 0, 0, 0])),
      { plants: [plant('R', [0, N - 1])] },
    );
    const only = recoverTrack(skel, slideTrack, motionQc(skel, slideTrack, opts), { ...opts, fixes: ['limit-clamp'] });
    expect(only.actions).toEqual([]);
    expect(only.skipped.every((s) => s.reason === 'foot-relock not requested')).toBe(true);
    expect(only.track.frames).toEqual(slideTrack.frames);
  });
});

describe('determinism', () => {
  it('gives bit-identical QC and recovery for the same input', () => {
    const build = (): MotionTrack =>
      makeTrack(
        frames((f, p) => {
          moveRoot(p, [0.004 * Math.min(10, Math.max(0, f - 4)), 0, 0]);
          setJoint(skel, p, axes.get('forearm.R')!, { flex: f <= 18 ? Math.min(12 + 9 * f, 160) : Math.max(12, 160 - 9 * (f - 18)), abd: 0, twist: 0 });
          if (f === 22) addJoint(skel, p, axes.get('upperarm.L')!, { flex: 25 });
        }),
        {
          plants: [plant('L', [0, N - 1])],
          objects: [{ id: 'cup', shape: { kind: 'cylinder', radius: 0.04, length: 0.1, axis: 'z' }, poses: still([0.3, -0.3, 0.9]) }],
          stages: [{ name: 'grip', required: true, status: 'failed', frames: [10, 20], reason: 'no reach' }],
        },
      );
    const a = build(),
      b = build();
    const before = JSON.stringify(a);
    const qa = motionQc(skel, a, opts),
      qb = motionQc(skel, b, opts);
    expect(JSON.stringify(qa)).toBe(JSON.stringify(qb));
    expect(new Set(qa.findings.map((f) => f.check))).toEqual(new Set(['foot-slide', 'foot-drift', 'joint-limit', 'pose-pop', 'unsupported-object', 'required-stage']));
    const ra = recoverTrack(skel, a, qa, opts),
      rb = recoverTrack(skel, b, qb, opts);
    expect(JSON.stringify(ra)).toBe(JSON.stringify(rb));
    expect(JSON.stringify(a)).toBe(before);
    expect(ra.actions.map((x) => [x.kind, x.resolved])).toEqual([
      ['pop-smooth', true],
      ['limit-clamp', true],
      ['foot-relock', true],
    ]);
    expect(errors(ra.qc).map((f) => f.check)).toEqual(['unsupported-object', 'required-stage']);
  });
});
