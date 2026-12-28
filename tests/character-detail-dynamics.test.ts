// Checkpointed timeline (src/engines/character-detail/timeline.ts) and guide-strand dynamics
// (src/engines/character-detail/hair/dynamics.ts), the §7 named tests. Head frames come from synthetic rigid motion or
// from the motion engine's walk/run on the CC0 rig fixture; the scalp, head surface, neck and helmet come from the
// scalp fixtures reduced from the real e2e-01 exports. Measurements are printed as `HAIR-MEASURE {...}` lines.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APPROXIMATION_LABEL, type EquipmentEvent, type HairStyle, type RigidFrame, type V3 } from '../src/engines/character-detail/contracts.js';
import { CheckpointStore, CheckpointedSimulation, digest, inputsDigest, sequenceKey, type SequenceDefinition } from '../src/engines/character-detail/timeline.js';
import { fixtureHeadSurface, fixtureHelmetContainer, fixtureNeckCapsule, headFrameFromBone, scalpFromFixture, type ScalpFixture } from '../src/engines/character-detail/hair/scalp.js';
import {
  bodyJointsFromRest,
  bodyJointsToLocal,
  colliderToWorld,
  COLLISION_VERSION,
  containerHolds,
  hoodContainer,
  hoodContainerFromSurface,
  measureClipping,
  penetration,
  radialSurfaceFromEllipsoid,
  shoulderCapsules,
  surfaceNormal,
  type BodyJoints,
  type EquipmentContainer,
  type HairCollider,
} from '../src/engines/character-detail/hair/collision.js';
import { bindChildren, groomPreset, growGroom, type Groom, type GroomContext } from '../src/engines/character-detail/hair/groom.js';
import { representationForLevel } from '../src/engines/character-detail/hair/representations.js';
import { sequenceStrands } from '../src/engines/character-detail/hair/pipeline.js';
import {
  HAIR_DYNAMICS_1_2_BEHAVIOUR,
  HAIR_DYNAMICS_1_3_BEHAVIOUR,
  HAIR_DYNAMICS_DEFAULTS,
  HairDynamics,
  REST,
  capsulePointBefore,
  equipmentTimeline,
  interpolateFrame,
  lengthError,
  quatFromFrame,
  frameFromQuat,
  settleFrame,
  strandDeviation,
  type Capsule,
  type HairDynamicsParams,
  type HairSequence,
  type HairState,
} from '../src/engines/character-detail/hair/dynamics.js';
import { fixtureSkeleton } from './motion-fixture.js';
import { neutralStance, stanceParams } from '../src/engines/motion/stance.js';
import { jointBone, worldTransforms } from '../src/engines/motion/skeleton.js';
import { footSoles } from '../src/engines/motion/balance.js';
import { qRotate } from '../src/engines/motion/math.js';
import { GAITS, planFootsteps, synthesizeLocomotion } from '../src/engines/motion/locomotion.js';

/** the solver alone: without the rule that holds a strand at rest (1.8.0), so a test sees that it comes to rest by itself */
const CREEP = { rest: 'creep' as const };
/** the solve of 1.7.0: the controls that show what 1.7.0's own parameters are needed for run on it (1.8.0's grooves, the
 * drag of the air, the limit of the rest pull and ftlVelocity 0.8 bring those cases to rest as well) */
const SOLVE_1_7 = { ...CREEP, friction: 0.3, grooves: 'leave' as const, fallSpeed: null, pullSpeed: null, ftlVelocity: 0 };

const measure = (name: string, v: Record<string, unknown>): void => console.info(`HAIR-MEASURE ${JSON.stringify({ test: name, ...v })}`);
const mm = (m: number): number => Math.round(m * 1e5) / 100;

// ---------------------------------------------------------------------------------------------------------------
// Timeline on a toy sequence

interface Toy {
  x: Float64Array;
}

function toyDefinition(id: string, frames = 50, gain = 0.9): SequenceDefinition<Toy, number> {
  const input = (f: number): number => Math.sin(0.37 * f) + 0.1 * f;
  return {
    sequenceId: id,
    kind: 'toy',
    version: '1',
    params: { gain },
    inputsHash: inputsDigest(frames, input),
    frames,
    initial: () => ({ x: new Float64Array([0.5, -0.25]) }),
    inputs: input,
    step: (s, _f, u) => ({ x: new Float64Array([gain * s.x[0] + 0.1 * Math.cos(s.x[1]) + u, s.x[1] + 0.01 * s.x[0] * u]) }),
    clone: (s) => ({ x: Float64Array.from(s.x) }),
  };
}

const bits = (t: Toy): string => digest(t.x);

describe('timeline: checkpointed sequential evaluation', () => {
  const N = 50;
  const sequential = (): string[] => {
    const s = new CheckpointedSimulation(toyDefinition('seq'), { interval: 7 });
    return s.evaluateRange(0, N - 1).map(bits);
  };
  const ref = sequential();

  it('forward, backward, random order and repeated evaluation are bit-identical to a sequential run', () => {
    const fwd = new CheckpointedSimulation(toyDefinition('seq'), { interval: 7 });
    expect(Array.from({ length: N }, (_, f) => bits(fwd.evaluate(f)))).toEqual(ref);
    const back = new CheckpointedSimulation(toyDefinition('seq'), { interval: 7 });
    for (let f = N - 1; f >= 0; f--) expect(bits(back.evaluate(f))).toBe(ref[f]);
    const rnd = new CheckpointedSimulation(toyDefinition('seq'), { interval: 7 });
    let s = 3;
    for (let i = 0; i < 200; i++) {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      const f = s % N;
      expect(bits(rnd.evaluate(f))).toBe(ref[f]);
      expect(bits(rnd.evaluate(f))).toBe(ref[f]);
    }
    const st = rnd.stats();
    expect(st.checkpoints).toBe(Math.floor((N - 1) / 7) + 1);
    expect(st.maxStepsPerEvaluation).toBeLessThanOrEqual(N);
    expect(st.exactHits).toBeGreaterThan(0);
  });

  it('random access after a full pass runs at most K − 1 steps per frame', () => {
    const s = new CheckpointedSimulation(toyDefinition('seq'), { interval: 7 });
    s.evaluate(N - 1);
    const before = s.stats().stepsRun;
    for (const f of [40, 3, 22, 48, 15]) s.evaluate(f);
    const ran = s.stats().stepsRun - before;
    expect(ran).toBeLessThanOrEqual(5 * 6);
  });

  it('reset forgets cursor and checkpoints; results do not change', () => {
    const s = new CheckpointedSimulation(toyDefinition('seq'), { interval: 7 });
    s.evaluate(30);
    s.reset();
    expect(s.stats().checkpoints).toBe(0);
    expect(bits(s.evaluate(30))).toBe(ref[30]);
    expect(s.stats().coldStarts).toBe(2);
  });

  it('a returned state is a copy: changing it changes nothing', () => {
    const s = new CheckpointedSimulation(toyDefinition('seq'), { interval: 7 });
    const a = s.evaluate(14);
    a.x[0] = 1e9;
    expect(bits(s.evaluate(14))).toBe(ref[14]);
    expect(bits(s.evaluate(20))).toBe(ref[20]);
  });

  it('two instances do not share state; a shared store is keyed by content', () => {
    const store = new CheckpointStore<Toy>();
    const a = new CheckpointedSimulation(toyDefinition('seq'), { interval: 7, store });
    const b = new CheckpointedSimulation(toyDefinition('seq', N, 0.8), { interval: 7, store });
    expect(a.key).not.toBe(b.key);
    a.evaluate(N - 1);
    // b has its own key: nothing of a's is used
    expect(b.checkpointFrames()).toEqual([]);
    const bRef = new CheckpointedSimulation(toyDefinition('seq', N, 0.8), { interval: 7 }).evaluate(33);
    expect(bits(b.evaluate(33))).toBe(bits(bRef));
    // an instance with the same key reuses a's checkpoints and gets the same results
    const c = new CheckpointedSimulation(toyDefinition('seq'), { interval: 7, store });
    expect(bits(c.evaluate(42))).toBe(ref[42]);
    expect(c.stats().checkpointResumes + c.stats().exactHits).toBe(1);
    // the key covers the sequence id, params and inputs
    expect(sequenceKey(toyDefinition('other'))).not.toBe(a.key);
    expect(store.keys().sort()).toEqual([a.key, b.key].sort());
  });

  it('refuses bad frames and definitions', () => {
    const s = new CheckpointedSimulation(toyDefinition('seq'));
    expect(() => s.evaluate(N)).toThrow(/outside/);
    expect(() => s.evaluate(-1)).toThrow(/outside/);
    expect(() => new CheckpointedSimulation({ ...toyDefinition('seq'), inputsHash: 'x' })).toThrow(/inputsHash/);
    expect(() => new CheckpointedSimulation(toyDefinition('seq'), { interval: 0 })).toThrow(/interval/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Hair context: fixtures and rig

const readFixture = (id: string): ScalpFixture => JSON.parse(fs.readFileSync(`tests/fixtures/character-detail/scalp-${id}.json`, 'utf8')) as ScalpFixture;
const FX = readFixture('e2e-01-helmet');
const SCALP = scalpFromFixture(FX);
const HEAD = fixtureHeadSurface(FX);
const NECK = fixtureNeckCapsule(FX)!;
const HELMET = fixtureHelmetContainer(FX)!;
const { skel, ground, rig } = fixtureSkeleton();
const norm = (a: number[]): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const REST_HEAD = (() => {
  const o = 16 * rig.bones.indexOf('head'),
    m = rig.rest;
  return headFrameFromBone({ origin: [m[o + 3], m[o + 7], m[o + 11]], x: norm([m[o], m[o + 4], m[o + 8]]), y: norm([m[o + 1], m[o + 5], m[o + 9]]), z: norm([m[o + 2], m[o + 6], m[o + 10]]) });
})();
const SHOULDERS_LOCAL = shoulderCapsules(bodyJointsToLocal(bodyJointsFromRest(rig.bones, rig.rest), REST_HEAD));
const CTX: GroomContext = { scalp: SCALP, head: HEAD, colliders: [NECK, ...SHOULDERS_LOCAL] };

const grooms = new Map<string, Groom>();
const groomOf = (style: HairStyle, over: Record<string, unknown> = {}): Groom => {
  const k = style + JSON.stringify(over);
  if (!grooms.has(k)) grooms.set(k, growGroom(groomPreset(style, { guides: 100, ...over }), CTX));
  return grooms.get(k)!;
};

const I: RigidFrame = { origin: [0, 0, 1.6], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
function rotZ(deg: number, origin: V3 = I.origin): RigidFrame {
  const a = (deg * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  const r = (v: V3): V3 => [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
  return { origin, x: r(I.x), y: r(I.y), z: r(I.z) };
}
/** rotation by deg about a unit axis (Rodrigues) applied to a frame's axes and to its origin about `pivot` */
function rotAbout(axis: V3, deg: number, f: RigidFrame = I, pivot: V3 = f.origin): RigidFrame {
  const a = (deg * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  const r = (v: V3): V3 => {
    const d = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];
    const x: V3 = [axis[1] * v[2] - axis[2] * v[1], axis[2] * v[0] - axis[0] * v[2], axis[0] * v[1] - axis[1] * v[0]];
    return [v[0] * c + x[0] * s + axis[0] * d * (1 - c), v[1] * c + x[1] * s + axis[1] * d * (1 - c), v[2] * c + x[2] * s + axis[2] * d * (1 - c)];
  };
  const o = r([f.origin[0] - pivot[0], f.origin[1] - pivot[1], f.origin[2] - pivot[2]]);
  return { origin: [pivot[0] + o[0], pivot[1] + o[1], pivot[2] + o[2]], x: r(f.x), y: r(f.y), z: r(f.z) };
}
/** shoulders carried rigidly with the head (synthetic motions) */
const rigidBody = (head: readonly RigidFrame[]): Capsule[][] => head.map((f) => SHOULDERS_LOCAL.map((c) => colliderToWorld(c, f)));

function sequence(id: string, groom: Groom, head: RigidFrame[], extra: Partial<HairSequence> = {}): HairSequence {
  return { sequenceId: id, fps: 30, groom, head, headSurface: HEAD, headSolids: [NECK], body: rigidBody(head), ...extra };
}

interface RunStats {
  dev: number[];
  tip: number[];
  clipInside: number;
  clipWorst: number;
  lengthError: number;
  frames: string[];
}

function run(d: HairDynamics, groom: Groom, reference = d.definition.restLocal): RunStats {
  const out: RunStats = { dev: [], tip: [], clipInside: 0, clipWorst: 0, lengthError: 0, frames: [] };
  const np = groom.strands.points;
  for (let f = 0; f < d.frames; f++) {
    const r = d.frame(f);
    expect(r.label).toBe(APPROXIMATION_LABEL);
    const dv = strandDeviation(r.local, reference, np);
    out.dev.push(dv.max);
    out.tip.push(dv.tipMax);
    const clip = measureClipping(r.local, d.collidersAt(f, false), 0.0005, (i) => i % np === 0);
    out.clipInside = Math.max(out.clipInside, clip.inside);
    out.clipWorst = Math.max(out.clipWorst, clip.worst);
    out.lengthError = Math.max(out.lengthError, lengthError(r.positions, groom.strands.segment, np));
    out.frames.push(digest(r.positions));
  }
  return out;
}

// motion engine walk/run on the rig fixture: hair head frames and shoulder capsules per frame
function locomotion(gait: 'walk' | 'run'): { head: RigidFrame[]; body: Capsule[][] } {
  const sp = stanceParams(skel, ground);
  const soles = footSoles(skel, ground);
  const st = neutralStance(skel, sp, { x: 0, y: 0, heading: 0 });
  const plan = planFootsteps(sp, st.feet, { x: 0, y: -2.4, heading: 0 }, GAITS[gait]);
  const frames = synthesizeLocomotion(skel, sp, plan, soles, { fps: 30, base: st.pose });
  const hb = jointBone(skel, 'head');
  const idx = (n: string): number => skel.bones.indexOf(n);
  const head: RigidFrame[] = [];
  const body: Capsule[][] = [];
  for (const fr of frames) {
    const w = worldTransforms(skel, fr.pose);
    const x = w[hb];
    head.push(headFrameFromBone({ origin: [...x.t] as V3, x: qRotate(x.q, [1, 0, 0]), y: qRotate(x.q, [0, 1, 0]), z: qRotate(x.q, [0, 0, 1]) }));
    const t = (n: string): V3 => [...w[idx(n)].t] as V3;
    const j: BodyJoints = {
      neckBase: t('neck01'),
      head: t('head'),
      clavicle: { L: t('clavicle.L'), R: t('clavicle.R') },
      shoulder: { L: t('shoulder01.L'), R: t('shoulder01.R') },
      upperarm: { L: t('upperarm01.L'), R: t('upperarm01.R') },
    };
    body.push(shoulderCapsules(j));
  }
  return { head, body };
}

// ---------------------------------------------------------------------------------------------------------------

describe('hair dynamics: frames and inputs', () => {
  it('frame interpolation: quaternion round trip, end points exact, unit axes', () => {
    const f = rotZ(37, [0.1, 0.2, 1.5]);
    const back = frameFromQuat(quatFromFrame(f), f.origin);
    for (const k of ['x', 'y', 'z'] as const) for (let i = 0; i < 3; i++) expect(back[k][i]).toBeCloseTo(f[k][i], 12);
    const a = rotZ(0),
      b = rotZ(90, [0, 0.1, 1.6]);
    expect(interpolateFrame(a, b, 0)).toBe(a);
    expect(interpolateFrame(a, b, 1)).toBe(b);
    const m = interpolateFrame(a, b, 0.5);
    expect(Math.hypot(...m.x)).toBeCloseTo(1, 12);
    expect(Math.atan2(m.x[1], m.x[0]) * (180 / Math.PI)).toBeCloseTo(45, 9);
  });

  it('equipment timeline: on, off, worn from the start, hood down does not contain', () => {
    const helmet = { id: 'h', kind: 'helmet' as const };
    const t = equipmentTimeline(10, [
      { frame: 3, item: helmet, id: 'h' },
      { frame: 7, item: null, id: 'h' },
    ]).frames;
    expect(t.map((e) => e.active)).toEqual([null, null, null, 'h', 'h', 'h', 'h', null, null, null]);
    expect(t[3].sinceOn).toBe(0);
    expect(t[5].sinceOn).toBe(2);
    expect(t[7].release).toBe('h');
    const start = equipmentTimeline(3, [], [helmet]).frames;
    expect(start[0].active).toBe('h');
    expect(start[0].sinceOn).toBe(Infinity);
    const hood = equipmentTimeline(2, [], [{ id: 'd', kind: 'hood', up: false }]).frames;
    expect(hood[0].active).toBeNull();
    // every giving of an id is its own key; an item given again while worn is a change (release the old giving)
    const again = equipmentTimeline(4, [{ frame: 2, item: { id: 'd', kind: 'hood', up: true, rimDrop: 0.03 }, id: 'd' }], [{ id: 'd', kind: 'hood', up: true }]);
    expect(again.frames.map((e) => e.activeKey)).toEqual(['d#0', 'd#0', 'd#1', 'd#1']);
    expect(again.frames[2].releaseKey).toBe('d#0');
    expect(again.items.get('d#0')!.rimDrop).toBeUndefined();
    expect(again.items.get('d#1')!.rimDrop).toBe(0.03);
  });

  it('equipment changed at frame 0 starts from the frame-0 equipment and releases nothing (1.1.0 crashed)', () => {
    const g = groomOf('afro', { guides: 60 });
    const head = Array.from({ length: 6 }, () => I);
    const helmet = { id: 'h', kind: 'helmet' as const };
    // removed at frame 0: same as never worn
    const off = equipmentTimeline(3, [{ frame: 0, item: null, id: 'h' }], [helmet]).frames;
    expect(off.map((e) => [e.active, e.release])).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ]);
    const removed = new HairDynamics(sequence('off-at-0', g, head, { equipment: { initial: [helmet], events: [{ frame: 0, item: null, id: 'h' }], containers: { helmet: HELMET } } }));
    const plain = new HairDynamics(sequence('plain-0', g, head));
    for (let f = 0; f < 6; f++) expect(digest(removed.frame(f).positions)).toBe(digest(plain.frame(f).positions));
    // swapped at frame 0: the new item is worn from the start, contained, nothing released
    const swap = equipmentTimeline(2, [{ frame: 0, item: { id: 'B', kind: 'helmet' }, id: 'A' }], [{ id: 'A', kind: 'helmet' }]).frames;
    expect(swap[0]).toMatchObject({ active: 'B', activeKey: 'B#0', release: null, releaseKey: null, sinceOn: Infinity });
    const sw = new HairDynamics(
      sequence('swap-at-0', g, head, { equipment: { initial: [{ id: 'A', kind: 'helmet' }], events: [{ frame: 0, item: { id: 'B', kind: 'helmet' }, id: 'A' }], containers: { helmet: HELMET } } }),
    );
    for (let f = 0; f < 6; f++) expect(sw.contained(f, 1e-9)).toBe(true);
  });

  it('a later event never changes earlier frames: hood down at frame 20 keeps the rimDrop of the hood worn before', () => {
    const g = groomOf('long', { guides: 60 });
    const head = Array.from({ length: 24 }, (_, f) => rotZ(8 * Math.sin(f / 4)));
    const hood = hoodContainer(SCALP.cranium, SCALP.landmarks.browFrontY);
    const initial = [{ id: 'hood', kind: 'hood' as const, up: true, rimDrop: 0.05 }];
    const still = new HairDynamics(sequence('hood-still', g, head, { equipment: { initial, containers: { hood } } }));
    const down = new HairDynamics(sequence('hood-down', g, head, { equipment: { initial, events: [{ frame: 20, item: { id: 'hood', kind: 'hood', up: false }, id: 'hood' }], containers: { hood } } }));
    expect(down.definition.containers.get('hood#0')!.openBelowZ).toBeCloseTo(-0.05, 12);
    for (let f = 0; f < 20; f++) expect(digest(down.frame(f).positions)).toBe(digest(still.frame(f).positions));
    expect(down.frame(20).equipment).toMatchObject({ active: null, release: 'hood', releaseKey: 'hood#0' });
  });

  it('a head already moving at frame 0 carries the guides without a start jolt (1.1.0 started from rest)', () => {
    const g = groomOf('long', { guides: 60 });
    // constant 1.4 m/s forward from frame 0 (no acceleration in any frame)
    const head = Array.from({ length: 20 }, (_, f) => rotZ(0, [0, (-1.4 * f) / 30, 1.6]));
    const d = new HairDynamics(sequence('moving-start', g, head));
    let worst = 0;
    for (let f = 0; f < 20; f++) worst = Math.max(worst, strandDeviation(d.frame(f).local, d.definition.restLocal, g.strands.points).max);
    measure('moving-start', { worstDeviationMm: mm(worst) });
    expect(worst).toBeLessThan(1e-6);
  });

  it('the content key covers every field of the head surface (1.1.0 left out elMax)', () => {
    const g = groomOf('short', { guides: 60 });
    const head = Array.from({ length: 4 }, () => I);
    const a = new HairDynamics(sequence('key', g, head));
    const b = new HairDynamics(sequence('key', g, head, { headSurface: { ...HEAD, elMax: HEAD.elMax - 0.6 } }));
    expect(a.simulation.key).not.toBe(b.simulation.key);
  });

  it("keeps its own head frames and body capsules: changing the caller's after the key was made changes no result (review of PR #1)", () => {
    const g = groomOf('short', { guides: 60 });
    const frames = (): RigidFrame[] => Array.from({ length: 4 }, (_, f) => rotZ(12 * f, [0.01 * f, 0, 1.6]));
    const reference = new HairDynamics(sequence('own-inputs', g, frames()));
    const want = [0, 1, 2, 3].map((f) => [digest(reference.frame(f).positions), digest(reference.frame(f).local), digest(reference.collidersAt(f))]);
    const seq = sequence('own-inputs', g, frames());
    const d = new HairDynamics(seq);
    expect(d.simulation.key).toBe(reference.simulation.key);
    d.frame(0);
    // the caller moves frame 1's head and frame 2's shoulder after the content key was made
    (seq.head as RigidFrame[])[1].origin[0] += 0.05;
    (seq.body as Capsule[][])[2][0].a[2] += 0.05;
    const got = (): string[][] => [0, 1, 2, 3].map((f) => [digest(d.frame(f).positions), digest(d.frame(f).local), digest(d.collidersAt(f))]);
    expect(got()).toEqual(want);
    d.reset();
    expect(got()).toEqual(want);
  });

  it("keeps its own head surface, head solids, containers, parameters and segment lengths: changing the caller's after the key was made changes no result (internal review of the PR 7 changes)", () => {
    const helmet = { id: 'h', kind: 'helmet' as const };
    const make = (): HairSequence => {
      const head = Array.from({ length: 4 }, (_, f) => rotZ(12 * f, [0.01 * f, 0, 1.6]));
      return sequence('own-colliders', structuredClone(groomOf('long', { guides: 60 })), head, {
        headSurface: structuredClone(HEAD),
        headSolids: [structuredClone(NECK)],
        equipment: { initial: [helmet], containers: { helmet: structuredClone(HELMET) } },
        params: { wind: { direction: [1, 0.2, 0], acceleration: 3, gust: 0.5, seed: 7 } },
      });
    };
    const results = (d: HairDynamics): string[][] => [0, 1, 2, 3].map((f) => [digest(d.frame(f).positions), digest(d.collidersAt(f)), digest(d.childCollidersAt(f))]);
    const reference = new HairDynamics(make());
    const want = results(reference);
    // each a change the caller makes to its own objects after the content key was made
    const changes: Record<string, (s: HairSequence) => void> = {
      'neck radius': (s) => ((s.headSolids![0] as Capsule).radius += 0.03),
      'head surface': (s) => s.headSurface.radius.forEach((r, i, a) => (a[i] = r > 0 ? r + 0.01 : 0)),
      'helmet radii': (s) => s.equipment!.containers!.helmet!.radii.forEach((r, i, a) => (a[i] = r - 0.01)),
      'wind gust': (s) => (s.params!.wind!.gust = 1),
      'segment lengths': (s) => s.groom.strands.segment.forEach((l, i, a) => (a[i] = 1.1 * l)),
      fps: (s) => (s.fps = 24),
    };
    for (const [change, apply] of Object.entries(changes)) {
      const seq = make();
      const d = new HairDynamics(seq);
      expect(d.simulation.key).toBe(reference.simulation.key);
      d.frame(0);
      apply(seq);
      expect({ change, results: results(d) }).toEqual({ change, results: want });
      d.reset();
      expect({ change, results: results(d) }).toEqual({ change, results: want });
    }
  });

  it("childCollidersAt takes the strands' point count from the definition: changing the caller's groom after the key was made changes no container (internal review of the PR 7 changes)", () => {
    // a hood that goes up at frame 2 ('eased' donning): the children's container is widened to the guides, the roots
    // left out by the point count
    const make = (): HairSequence =>
      sequence('own-points', structuredClone(groomOf('long', { guides: 60 })), [I, I, I, I], {
        equipment: { events: [{ frame: 2, item: { id: 'hood', kind: 'hood', up: true }, id: 'hood' }], containers: { hood: hoodContainer(SCALP.cranium, SCALP.landmarks.browFrontY) } },
      });
    const reference = new HairDynamics(make());
    const want = [2, 3].map((f) => digest(reference.childCollidersAt(f)));
    // the widened container, not the one collidersAt gives
    expect(want[0]).not.toBe(digest(reference.collidersAt(2)));
    const changes: Record<string, (s: HairSequence) => void> = {
      'point count': (s) => (s.groom.strands.points = 1),
      'strands replaced': (s) => (s.groom.strands = { ...s.groom.strands, points: 3 }),
    };
    for (const [change, apply] of Object.entries(changes)) {
      const seq = make();
      const d = new HairDynamics(seq);
      expect(d.simulation.key).toBe(reference.simulation.key);
      apply(seq);
      expect({ change, children: [2, 3].map((f) => digest(d.childCollidersAt(f))) }).toEqual({ change, children: want });
    }
  });
});

describe('hair dynamics (§7 named tests)', () => {
  it('static: strands stay within 0.1 mm of rest (synthetic head and the rig rest head)', () => {
    for (const style of ['short', 'long', 'afro'] as const) {
      const g = groomOf(style);
      const head = Array.from({ length: 60 }, () => I);
      const r = run(new HairDynamics(sequence(`static-${style}`, g, head)), g);
      expect(Math.max(...r.dev)).toBeLessThan(0.0001);
      measure('static', { style, maxDeviationMm: mm(Math.max(...r.dev)) });
    }
    const g = groomOf('long');
    const head = Array.from({ length: 40 }, () => REST_HEAD);
    const r = run(new HairDynamics(sequence('static-rig', g, head, { params: { restOrientation: REST_HEAD } })), g);
    expect(Math.max(...r.dev)).toBeLessThan(0.0001);
  });

  it('head rotation: strands follow a 60° turn, the lag is bounded and they settle', () => {
    for (const style of ['short', 'bob', 'long'] as const) {
      const g = groomOf(style);
      const head = Array.from({ length: 100 }, (_, f) => rotZ(60 * Math.min(1, f / 10)));
      const r = run(new HairDynamics(sequence(`yaw-${style}`, g, head)), g);
      const lag = Math.max(...r.dev);
      const settled = settleFrame(r.dev, 0.0001, 10);
      expect(lag).toBeLessThan(0.25 * g.spec.length);
      expect(settled).not.toBeNull();
      expect(settled! - 10).toBeLessThanOrEqual(60);
      expect(r.clipInside).toBe(0);
      // 1.3.0: interleaved constraints (1.2.0: long 0.084)
      expect(r.lengthError).toBeLessThanOrEqual(0.03);
      measure('head-rotation', { style, lengthMm: mm(g.spec.length), maxLagMm: mm(lag), settleFramesAfterTurn: settled! - 10, maxLengthError: r.lengthError });
    }
  });

  it('walk (motion engine, rig fixture): bounded tip excursion, no point inside head/neck/shoulders beyond 0.5 mm', () => {
    const { head, body } = locomotion('walk');
    for (const style of ['short', 'long', 'ponytail'] as const) {
      const g = groomOf(style);
      const t0 = performance.now();
      const d = new HairDynamics({ sequenceId: `walk-${style}`, fps: 30, groom: g, head, headSurface: HEAD, headSolids: [NECK], body, params: { restOrientation: REST_HEAD } });
      const r = run(d, g);
      const ms = (performance.now() - t0) / head.length;
      const tip = Math.max(...r.tip);
      expect(tip).toBeLessThan(Math.min(0.05, 0.25 * g.spec.length));
      expect(r.clipInside).toBe(0);
      // 1.3.0: interleaved constraints (1.2.0: long 0.153, ponytail 0.009)
      expect(r.lengthError).toBeLessThanOrEqual(0.03);
      measure('walk', {
        style,
        frames: head.length,
        guides: g.strands.count,
        points: g.strands.points,
        tipExcursionMaxMm: mm(tip),
        clippedPoints: r.clipInside,
        worstPenetrationMm: mm(r.clipWorst),
        maxLengthError: r.lengthError,
        msPerFrameInclMeasures: Math.round(ms * 10) / 10,
      });
    }
  });

  it('run (the validation run GAITS.run of the motion engine, docs/motion/README.md "The run"): same measures, labelled', () => {
    let motion: { head: RigidFrame[]; body: Capsule[][] };
    try {
      motion = locomotion('run');
    } catch (e) {
      measure('run', { status: 'SKIPPED', reason: `the motion engine refused the run: ${(e as Error).message}` });
      return;
    }
    for (const style of ['short', 'long'] as const) {
      const g = groomOf(style);
      const d = new HairDynamics({
        sequenceId: `run-${style}`,
        fps: 30,
        groom: g,
        head: motion.head,
        headSurface: HEAD,
        headSolids: [NECK],
        body: motion.body,
        params: { restOrientation: REST_HEAD },
      });
      const r = run(d, g);
      const tip = Math.max(...r.tip);
      expect(Number.isFinite(tip)).toBe(true);
      expect(tip).toBeLessThan(0.25 * g.spec.length);
      expect(r.clipInside).toBe(0);
      // 1.3.0: interleaved constraints (1.2.0: long 0.135)
      expect(r.lengthError).toBeLessThanOrEqual(0.03);
      measure('run', {
        label: 'the validation run of the motion engine, not a production gait (docs/motion/README.md, "The run")',
        style,
        frames: motion.head.length,
        tipExcursionMaxMm: mm(tip),
        clippedPoints: r.clipInside,
        maxLengthError: r.lengthError,
      });
    }
  });

  it('sudden movement and recovery: a 30° / 50 mm jolt in two frames, settled within N frames', () => {
    for (const style of ['short', 'long', 'ponytail', 'buzz'] as const) {
      const g = groomOf(style);
      const J = 10;
      const head = Array.from({ length: 130 }, (_, f) => {
        const t = Math.min(1, Math.max(0, (f - J) / 2));
        return rotZ(30 * t, [0.05 * t, 0, 1.6]);
      });
      const r = run(new HairDynamics(sequence(`jolt-${style}`, g, head)), g);
      const settled = settleFrame(r.dev, 0.0001, J + 2);
      expect(settled).not.toBeNull();
      const N = settled! - (J + 2);
      expect(N).toBeLessThanOrEqual(60);
      expect(r.clipInside).toBe(0);
      // 1.3.0: interleaved constraints (1.2.0: long 0.120)
      expect(r.lengthError).toBeLessThanOrEqual(0.03);
      measure('sudden-movement', { style, peakDeviationMm: mm(Math.max(...r.dev)), settleFrames: N, maxLengthError: r.lengthError });
    }
  });

  it('equipment change: helmet on mid-sequence contains every point within a few frames; off releases and settles', () => {
    const ON = 20,
      OFF = 60,
      N = 110;
    const events: EquipmentEvent[] = [
      { frame: ON, item: { id: 'helmet-1', kind: 'helmet', visor: 'opaque' }, id: 'helmet-1' },
      { frame: OFF, item: null, id: 'helmet-1' },
    ];
    const head = Array.from({ length: N }, (_, f) => rotZ(10 * Math.sin(f / 7), [0, -0.02 * f, 1.6]));
    for (const style of ['afro', 'short', 'long'] as const) {
      const g = groomOf(style);
      const d = new HairDynamics(sequence(`helmet-${style}`, g, head, { equipment: { events, containers: { helmet: HELMET } } }));
      const ref = new HairDynamics(sequence(`helmet-ref-${style}`, g, head));
      // before the helmet: bit-identical to the run without equipment
      for (let f = 0; f < ON; f++) expect(digest(d.frame(f).positions)).toBe(digest(ref.frame(f).positions));
      let contained = -1;
      for (let f = ON; f < OFF; f++) {
        const c = d.contained(f, 1e-9);
        if (c && contained < 0) contained = f;
        if (contained >= 0) expect(c).toBe(true);
      }
      expect(contained).toBeGreaterThanOrEqual(ON);
      const framesToContain = contained - ON + 1;
      expect(framesToContain).toBeLessThanOrEqual(d.definition.params.dynamics.containFrames);
      // released: converges to the run that never wore the helmet
      const diff: number[] = [];
      for (let f = 0; f < N; f++) diff.push(strandDeviation(d.frame(f).local, ref.frame(f).local, g.strands.points).max);
      const settled = settleFrame(diff, 0.0001, OFF);
      expect(settled).not.toBeNull();
      expect(settled! - OFF).toBeLessThanOrEqual(30);
      const restOutside = d.definition.restLocal.length / 3 - countHeld(d.definition.restLocal);
      measure('equipment', {
        style,
        restPointsOutsideHelmet: restOutside,
        framesToContain,
        releaseSettleFrames: settled! - OFF,
        containedRestDeviationMm: mm(strandDeviation(d.definition.containedRest.get('helmet-1#0')!, d.definition.restLocal, g.strands.points).max),
      });
    }
  });

  it('equipment: a helmet worn from frame 0 starts contained; a hood up contains with the face open', () => {
    const g = groomOf('afro');
    const head = Array.from({ length: 12 }, () => I);
    const d = new HairDynamics(sequence('helmet-start', g, head, { equipment: { initial: [{ id: 'h', kind: 'helmet' }], containers: { helmet: HELMET } } }));
    for (let f = 0; f < 12; f++) expect(d.contained(f, 1e-9)).toBe(true);
    const hood = hoodContainer(SCALP.cranium, SCALP.landmarks.browFrontY);
    const dh = new HairDynamics(
      sequence(
        'hood',
        g,
        Array.from({ length: 2 + HAIR_DYNAMICS_DEFAULTS.containFrames }, () => I),
        { equipment: { events: [{ frame: 2, item: { id: 'hood', kind: 'hood', up: true }, id: 'hood' }], containers: { hood } } },
      ),
    );
    // contained at the end of frame on + containFrames − 1
    expect(dh.contained(1 + HAIR_DYNAMICS_DEFAULTS.containFrames, 1e-9)).toBe(true);
    expect(() => new HairDynamics(sequence('no-geometry', g, head, { equipment: { initial: [{ id: 'h', kind: 'helmet' }] } }))).toThrow(/container geometry/);
  });

  it('camera transition: a LOD/camera change does not change guide positions', () => {
    const g = groomOf('bob', { guides: 60, childrenPerGuide: 4 });
    const head = Array.from({ length: 40 }, (_, f) => rotZ(20 * Math.sin(f / 5)));
    const plain = new HairDynamics(sequence('camera', g, head));
    const withLod = new HairDynamics(sequence('camera', g, head));
    const binding = bindChildren(g);
    const levels = ['L0', 'L1', 'L2', 'L3', 'off', 'L2', 'L0'] as const;
    for (let f = 0; f < 40; f++) {
      const r = withLod.frame(f);
      const before = digest(r.positions);
      representationForLevel(levels[Math.floor(f / 6)], { groom: g, binding, guides: r.positions, scalp: SCALP, frame: head[f] }, { hybrid: f % 2 === 0 });
      expect(digest(r.positions)).toBe(before);
      expect(digest(withLod.frame(f).positions)).toBe(digest(plain.frame(f).positions));
    }
    // neither the camera nor the level is an input of the guide sequence
    expect(withLod.simulation.key).toBe(plain.simulation.key);
  });

  it('repeated evaluation, random access, resets and two sequences are bit-identical and independent', () => {
    const g = groomOf('long', { guides: 60 });
    const { head, body } = locomotion('walk');
    const seq: HairSequence = { sequenceId: 'walk-a', fps: 30, groom: g, head, headSurface: HEAD, headSolids: [NECK], body, params: { restOrientation: REST_HEAD } };
    const sequential = new HairDynamics(seq, { interval: 8 });
    const ref = Array.from({ length: head.length }, (_, f) => digest(sequential.frame(f).positions));
    const rnd = new HairDynamics(seq, { interval: 8 });
    let s = 5;
    for (let i = 0; i < 120; i++) {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      const f = s % head.length;
      expect(digest(rnd.frame(f).positions)).toBe(ref[f]);
    }
    for (let f = head.length - 1; f >= 0; f -= 7) expect(digest(rnd.frame(f).positions)).toBe(ref[f]);
    rnd.reset();
    expect(digest(rnd.frame(50).positions)).toBe(ref[50]);
    // a second sequence (other head motion) in a shared store does not disturb the first
    const store = new CheckpointStore<HairState>();
    const a = new HairDynamics(seq, { interval: 8, store });
    const b = new HairDynamics({ ...seq, sequenceId: 'walk-b', head: head.map((h) => rotZ(5, h.origin)) }, { interval: 8, store });
    for (let f = 0; f < head.length; f += 9) {
      b.frame(head.length - 1 - f);
      expect(digest(a.frame(f).positions)).toBe(ref[f]);
    }
    expect(a.simulation.key).not.toBe(b.simulation.key);
  });

  it('wind is deterministic and seeded, and bounded', () => {
    const g = groomOf('long', { guides: 60 });
    const head = Array.from({ length: 60 }, () => I);
    const wind = (seed: number) => new HairDynamics(sequence(`wind-${seed}`, g, head, { params: { wind: { direction: [1, 0.2, 0], acceleration: 3, gust: 0.5, seed } } }));
    const a = run(wind(1), g),
      b = run(wind(1), g),
      c = run(wind(2), g);
    expect(a.frames).toEqual(b.frames);
    expect(c.frames[59]).not.toBe(a.frames[59]);
    const tip = Math.max(...a.tip);
    expect(tip).toBeGreaterThan(0.001);
    expect(tip).toBeLessThan(g.spec.length);
    expect(a.clipInside).toBe(0);
    measure('wind', { style: 'long', accelerationMs2: 3, tipExcursionMaxMm: mm(tip) });
  });

  it('performance: 400 guides × 12 points, ms per frame and checkpoint memory', () => {
    const g = growGroom(groomPreset('bob', { guides: 400, points: 12 }), CTX);
    const { head, body } = locomotion('walk');
    const d = new HairDynamics({ sequenceId: 'perf', fps: 30, groom: g, head, headSurface: HEAD, headSolids: [NECK], body, params: { restOrientation: REST_HEAD } }, { interval: 12 });
    d.frame(4);
    const t0 = performance.now();
    for (let f = 5; f < head.length; f++) d.frame(f);
    const ms = (performance.now() - t0) / (head.length - 5);
    const st = d.stats();
    // positions, positions one substep earlier and the rest anchors, a rest count per strand, the frame whose load they
    // rest under, and where the closing wall of an item that goes on stands (1.8.0)
    const perCheckpoint = 3 * 400 * 12 * 3 * 8 + 400 + 8 + 8;
    expect(st.checkpointBytes).toBe(st.checkpoints * perCheckpoint);
    expect(ms).toBeLessThan(250);
    measure('performance', {
      guides: 400,
      points: 12,
      substeps: 2,
      iterations: HAIR_DYNAMICS_DEFAULTS.iterations,
      constraints: HAIR_DYNAMICS_DEFAULTS.constraints,
      frames: head.length - 5,
      msPerFrame: Math.round(ms * 100) / 100,
      checkpoints: st.checkpoints,
      checkpointBytes: st.checkpointBytes,
      bytesPerCheckpoint: perCheckpoint,
      interval: 12,
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 1.3.0: settled start, interleaved constraints, contact friction

/** largest movement of any point between consecutive frames from `from` on (world; m), and the worst length error */
function frameMotion(d: HairDynamics, groom: Groom, from = 1): { move: number; lengthError: number } {
  let move = 0,
    lengthErr = 0,
    prev = Float64Array.from(d.frame(from - 1).positions);
  for (let f = from; f < d.frames; f++) {
    const P = d.frame(f).positions;
    for (let i = 0; i < P.length; i += 3) move = Math.max(move, Math.hypot(P[i] - prev[i], P[i + 1] - prev[i + 1], P[i + 2] - prev[i + 2]));
    lengthErr = Math.max(lengthErr, lengthError(P, groom.strands.segment, groom.strands.points));
    prev = Float64Array.from(P);
  }
  return { move, lengthError: lengthErr };
}

describe('hair dynamics 1.3.0: settled start, segment lengths, contact friction', () => {
  it('settled start: a head held pitched 15°/30° or rolled 30° from frame 0 moves no point more than 0.1 mm per frame', () => {
    // 1.2.0 started from the groom: long hair under a 30° pitch moved up to 7.8 mm/frame for 29 frames
    const tilts: [string, V3, number][] = [
      ['pitch15', [1, 0, 0], 15],
      ['pitch30', [1, 0, 0], 30],
      ['roll30', [0, 1, 0], 30],
    ];
    for (const [name, axis, deg] of tilts)
      for (const style of ['short', 'long', 'afro'] as const) {
        const g = groomOf(style);
        const head = Array.from({ length: 40 }, () => rotAbout(axis, deg));
        const d = new HairDynamics(sequence(`tilt-${name}-${style}`, g, head, { params: CREEP }));
        const t0 = performance.now();
        d.frame(0);
        const preRollMs = performance.now() - t0;
        const m = frameMotion(d, g);
        expect(m.move).toBeLessThanOrEqual(0.0001);
        expect(m.lengthError).toBeLessThanOrEqual(0.03);
        const report = d.definition.settle();
        expect(report.converged).toBe(true);
        measure('settled-start', { tilt: name, style, maxMoveFromFrame1Mm: mm(m.move), preRollFrames: report.frames, preRollMs: Math.round(preRollMs), maxLengthError: m.lengthError });
      }
  });

  it('settled start with equipment worn from frame 0: a helmet (afro) and a hood (long) hold still from frame 1', () => {
    // 1.2.0: the afro in the helmet moved 6 mm/frame with a 0.91 length error, the long hair in the hood 21 mm/frame
    const head = Array.from({ length: 30 }, () => I);
    const hood = hoodContainer(SCALP.cranium, SCALP.landmarks.browFrontY);
    const cases = [
      { style: 'afro' as const, equipment: { initial: [{ id: 'h', kind: 'helmet' as const }], containers: { helmet: HELMET } } },
      { style: 'long' as const, equipment: { initial: [{ id: 'hood', kind: 'hood' as const, up: true }], containers: { hood } } },
    ];
    for (const c of cases) {
      const g = groomOf(c.style);
      const d = new HairDynamics(sequence(`worn-${c.style}`, g, head, { equipment: c.equipment, params: CREEP }));
      const t0 = performance.now();
      d.frame(0);
      const preRollMs = performance.now() - t0;
      const m = frameMotion(d, g);
      expect(m.move).toBeLessThanOrEqual(0.0001);
      expect(m.lengthError).toBeLessThanOrEqual(0.03);
      for (let f = 0; f < 30; f += 7) expect(d.contained(f, 1e-9)).toBe(true);
      const report = d.definition.settle();
      expect(report.converged).toBe(true);
      measure('settled-start-equipment', {
        style: c.style,
        item: c.equipment.initial[0].kind,
        maxMoveFromFrame1Mm: mm(m.move),
        preRollFrames: report.frames,
        preRollMs: Math.round(preRollMs),
        maxLengthError: m.lengthError,
      });
    }
  });

  // Equipment × tilted head from frame 0 (a still head): every case comes to rest. An earlier 1.3.0 draft with
  // frictionless container walls left long hair in a hood, head pitched 30° or −20°, in a cycle of up to 0.16 / 0.44 mm
  // per frame (pre-roll not converged after 600 frames).
  const restTilts: [string, V3, number][] = [
    ['pitch15', [1, 0, 0], 15],
    ['pitch30', [1, 0, 0], 30],
    ['roll30', [0, 1, 0], 30],
    ['pitch-20', [1, 0, 0], -20],
  ];
  const wornFromFrame0 = (item: 'none' | 'helmet' | 'hood') =>
    item === 'helmet'
      ? { initial: [{ id: 'h', kind: 'helmet' as const }], containers: { helmet: HELMET } }
      : item === 'hood'
        ? { initial: [{ id: 'hood', kind: 'hood' as const, up: true }], containers: { hood: hoodContainer(SCALP.cranium, SCALP.landmarks.browFrontY) } }
        : undefined;
  // one test per item and tilt (each well under the test timeout on a loaded machine)
  for (const item of ['none', 'helmet', 'hood'] as const)
    for (const [name, axis, deg] of restTilts)
      it(`settled start, ${item}, head ${name} from frame 0: no point moves 0.01 mm a frame from frame 1 (short, long, afro)`, () => {
        const equipment = wornFromFrame0(item);
        for (const style of ['short', 'long', 'afro'] as const) {
          const g = groomOf(style);
          const head = Array.from({ length: 60 }, () => rotAbout(axis, deg));
          const d = new HairDynamics(sequence(`rest-${item}-${name}-${style}`, g, head, equipment ? { equipment, params: CREEP } : { params: CREEP }));
          const t0 = performance.now();
          d.frame(0);
          const preRollMs = performance.now() - t0;
          const m = frameMotion(d, g);
          const report = d.definition.settle();
          measure('settled-start-matrix', {
            item,
            tilt: name,
            style,
            maxMoveFromFrame1Um: Math.round(m.move * 1e7) / 10,
            preRollFrames: report.frames,
            preRollMs: Math.round(preRollMs),
            maxLengthError: m.lengthError,
          });
          expect(m.move, `${item}/${name}/${style}`).toBeLessThan(0.00001);
          expect(report.converged, `${item}/${name}/${style}`).toBe(true);
          expect(m.lengthError, `${item}/${name}/${style}`).toBeLessThanOrEqual(0.03);
        }
      });

  it('settled start at the production guide count (400): an afro in a hood with a tilted head holds still from frame 0', () => {
    // without the face-opening rule, strands at the rim of the opening flipped between the hood wall and the opening every
    // substep (1.9 mm, unseen at the frame rate), the pre-roll stopped on it, and frames 1–3 moved up to 0.19–0.35 mm
    const g = groomOf('afro', { guides: 400 });
    const equipment = wornFromFrame0('hood')!;
    for (const [name, axis, deg] of restTilts.slice(0, 3)) {
      const head = Array.from({ length: 12 }, () => rotAbout(axis, deg));
      const d = new HairDynamics(sequence(`rest400-${name}`, g, head, { equipment, params: CREEP }));
      const report = d.definition.settle();
      const settled = report.local;
      const L0 = d.frame(0).local;
      let fromSettled = 0;
      for (let i = 0; i < L0.length; i += 3) fromSettled = Math.max(fromSettled, Math.hypot(L0[i] - settled[i], L0[i + 1] - settled[i + 1], L0[i + 2] - settled[i + 2]));
      const m = frameMotion(d, g);
      measure('settled-start-400', { tilt: name, preRollFrames: report.frames, frame0FromSettledUm: Math.round(fromSettled * 1e7) / 10, maxMoveFromFrame1Um: Math.round(m.move * 1e7) / 10 });
      expect(report.converged, name).toBe(true);
      expect(fromSettled, name).toBeLessThan(0.00001);
      expect(m.move, name).toBeLessThan(0.00001);
    }
  });

  it('contact friction: hair lying on the shoulders slides less under a slow body sway, nothing clips, lengths hold', () => {
    // head and shoulders rigid, leaning 40° forward about a pivot 0.6 m below the head, rolling ±5° at 0.2 Hz
    const pivot: V3 = [0, 0, 1.0];
    const lean = rotAbout([1, 0, 0], 40, I, pivot);
    const N = 120;
    const head = Array.from({ length: N }, (_, f) => rotAbout([0, 1, 0], 5 * Math.sin((2 * Math.PI * 0.2 * f) / 30), lean, pivot));
    const g = groomOf('long');
    const np = g.strands.points;
    // within 1.5 mm of a shoulder capsule (head frame = shoulder frame here)
    const onShoulder = (L: Float64Array, i: number): boolean => SHOULDERS_LOCAL.some((c) => penetration(c, [L[3 * i], L[3 * i + 1], L[3 * i + 2]]) > -0.0015);
    const slide = (friction: number): { perContactFrame: number; contacts: number; clip: number; lengthError: number } => {
      const d = new HairDynamics(sequence(`sway-${friction}`, g, head, { params: { friction } }));
      const L = Array.from({ length: N }, (_, f) => Float64Array.from(d.frame(f).local));
      let path = 0,
        pairs = 0;
      for (let f = 1; f < N; f++)
        for (let i = 0; i < L[f].length / 3; i++) {
          if (i % np === 0 || !onShoulder(L[f], i) || !onShoulder(L[f - 1], i)) continue;
          path += Math.hypot(L[f][3 * i] - L[f - 1][3 * i], L[f][3 * i + 1] - L[f - 1][3 * i + 1], L[f][3 * i + 2] - L[f - 1][3 * i + 2]);
          pairs++;
        }
      const r = run(d, g);
      return { perContactFrame: path / Math.max(1, pairs), contacts: pairs, clip: r.clipInside, lengthError: r.lengthError };
    };
    const without = slide(0),
      withFriction = slide(HAIR_DYNAMICS_DEFAULTS.friction);
    expect(without.contacts).toBeGreaterThan(100);
    expect(withFriction.perContactFrame).toBeLessThan(0.5 * without.perContactFrame);
    for (const r of [without, withFriction]) {
      expect(r.clip).toBe(0);
      expect(r.lengthError).toBeLessThanOrEqual(0.03);
    }
    measure('friction-sway', {
      slidePerContactFrameMm: { friction0: mm(without.perContactFrame), [`friction${HAIR_DYNAMICS_DEFAULTS.friction}`]: mm(withFriction.perContactFrame) },
      contactFrames: withFriction.contacts,
    });
  });

  it('HAIR_DYNAMICS_1_2_BEHAVIOUR selects the 1.2.0 behaviour (groomed start, lengths then collisions, no friction)', () => {
    const g = groomOf('long');
    const tilted = new HairDynamics(
      sequence(
        'legacy-tilt',
        g,
        Array.from({ length: 12 }, () => rotAbout([1, 0, 0], 30)),
        { params: { ...HAIR_DYNAMICS_1_2_BEHAVIOUR } },
      ),
    );
    expect(frameMotion(tilted, g).move).toBeGreaterThan(0.001);
    expect(tilted.definition.settle().frames).toBe(0);
    // the one-frame jolt of 60° and 10 cm that the defaults hold (below, "a hard single-frame jolt"): 1.2.0 stretched a
    // segment by 177 % there. A motion of this file, not a walk of the motion engine: how far a walk shakes the head
    // changes with that engine
    const head = Array.from({ length: 40 }, (_, f) => (f >= 10 ? rotAbout([1, 0, 0], 60, { ...I, origin: [0, 0.1, 1.6] }) : I));
    const jolt = new HairDynamics(sequence('legacy-jolt', g, head, { params: { ...HAIR_DYNAMICS_1_2_BEHAVIOUR } }));
    const { lengthError: stretched } = run(jolt, g);
    measure('legacy-jolt', { maxLengthError: stretched });
    expect(stretched).toBeGreaterThan(1);
  });

  it('refuses the new parameters out of range', () => {
    const g = groomOf('short', { guides: 60 });
    const head = Array.from({ length: 3 }, () => I);
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ constraints: 'random' }, /constraints/],
      [{ alternations: 0 }, /alternations/],
      [{ friction: -0.1 }, /friction/],
      [{ start: 'warm' }, /start/],
      [{ settleFrames: -1 }, /settleFrames/],
      [{ settleTolerance: 0 }, /settleTolerance/],
      [{ settleDamping: 1.5 }, /settleDamping/],
      // the 1.2.0 order has no contact friction: refused rather than ignored (HAIR_DYNAMICS_1_2_BEHAVIOUR sets friction 0)
      [{ constraints: 'lengths-then-collisions' }, /friction needs constraints 'interleaved'/],
    ];
    for (const [params, re] of bad) expect(() => new HairDynamics(sequence('bad', g, head, { params }))).toThrow(re);
  });

  it('surfaceNormal is the outward surface normal (sphere, capsule, ellipsoid gradient, radial surface)', () => {
    const near = (a: V3 | null, b: V3, eps = 1e-9): void => {
      expect(a).not.toBeNull();
      for (let i = 0; i < 3; i++) expect(a![i]).toBeCloseTo(b[i], -Math.log10(eps));
    };
    near(surfaceNormal({ kind: 'sphere', id: 's', center: [1, 0, 0], radius: 0.5 }, [1, 0.3, 0.4]), [0, 0.6, 0.8]);
    near(surfaceNormal({ kind: 'capsule', id: 'c', a: [0, 0, 0], b: [0, 0, 1], radius: 0.1 }, [0.05, 0, 0.5]), [1, 0, 0]);
    // ellipsoid: the gradient (p − c)/r², not the ray from the centre
    const n = surfaceNormal({ kind: 'ellipsoid', id: 'e', center: [0, 0, 0], radii: [2, 1, 1] }, [Math.SQRT2, Math.SQRT1_2, 0])!;
    const g: V3 = [Math.SQRT2 / 4, Math.SQRT1_2, 0];
    const gl = Math.hypot(...g);
    near(n, [g[0] / gl, g[1] / gl, 0]);
    // a radial surface of a sphere: radial
    const radial = radialSurfaceFromEllipsoid({ center: [0, 0, 0], radii: [0.1, 0.1, 0.1] });
    near(surfaceNormal(radial, [0, 0.06, 0.08]), [0, 0.6, 0.8], 1e-6);
    near(surfaceNormal(radial, [0.05, -0.03, 0.07]), [0.05 / Math.hypot(0.05, 0.03, 0.07), -0.03 / Math.hypot(0.05, 0.03, 0.07), 0.07 / Math.hypot(0.05, 0.03, 0.07)], 1e-6);
  });

  it('capsulePointBefore carries a point with the capsule rigid motion (translation and rotation)', () => {
    const c0: Capsule = { kind: 'capsule', id: 'c', a: [0, 0, 0], b: [0, 0, 0.3], radius: 0.05 };
    // rotate 20° about x through a, then translate
    const R = rotAbout([1, 0, 0], 20, { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
    const m = (v: V3, t: V3 = [0.01, -0.02, 0.03]): V3 => [
      R.x[0] * v[0] + R.y[0] * v[1] + R.z[0] * v[2] + t[0],
      R.x[1] * v[0] + R.y[1] * v[1] + R.z[1] * v[2] + t[1],
      R.x[2] * v[0] + R.y[2] * v[1] + R.z[2] * v[2] + t[2],
    ];
    const c1: Capsule = { ...c0, a: m(c0.a), b: m(c0.b) };
    const p0: V3 = [0.03, 0.04, 0.12];
    const back = capsulePointBefore(c1, c0, ...m(p0));
    for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(p0[i], 12);
  });
});

function countHeld(local: Float64Array): number {
  let n = 0;
  for (let i = 0; i < local.length; i += 3) if (containerHolds(HELMET, [local[i], local[i + 1], local[i + 2]], 1e-9)) n++;
  return n;
}

// ---------------------------------------------------------------------------------------------------------------
// 1.4.0: the content key covers everything the simulation reads; a hood going up is a bounded, smooth transition

describe('hair dynamics 1.4.0: content key, hood going up', () => {
  // the hood the CLI builds: from the head surface, the clearance kept at the real skin and roots, resting on the body
  const HOOD = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { points: Float64Array.from([...FX.cranium, ...SCALP.positions]), body: [...SHOULDERS_LOCAL, NECK] });
  /** the hood with its surface 40 mm wider over the back of the head, everything else the same */
  const widerBack = (h: EquipmentContainer): EquipmentContainer => {
    const s = h.surface!;
    const R = Float64Array.from(s.radius);
    for (let k = 0; k < R.length; k++) if (R[k] > 0 && Math.abs(-Math.PI + ((k % s.azimuths) / s.azimuths) * 2 * Math.PI) > 2.5) R[k] += 0.04;
    return { ...h, surface: { ...s, radius: R } };
  };
  const hoodUp = (frame: number, hood: EquipmentContainer = HOOD): HairSequence['equipment'] => ({
    events: [{ frame, item: { id: 'hood', kind: 'hood', up: true }, id: 'hood' }],
    containers: { hood },
  });

  it('two hoods that differ only in their radial surface have different keys (1.3.0: one key, different results)', () => {
    const g = groomOf('afro', { guides: 60 });
    const head = Array.from({ length: 3 }, () => I);
    const worn = (hood: EquipmentContainer): HairDynamics =>
      new HairDynamics(sequence('key-hood', g, head, { equipment: { initial: [{ id: 'hood', kind: 'hood', up: true }], containers: { hood } }, params: { start: 'groomed' } }));
    const a = worn(HOOD),
      b = worn(widerBack(HOOD));
    expect(digest(a.frame(2).positions)).not.toBe(digest(b.frame(2).positions));
    expect(a.simulation.key).not.toBe(b.simulation.key);
    // the collision code's version is part of the key (1.2.0 changed surfaceNormal of radial containers)
    expect(a.definition.params.collision).toBe(COLLISION_VERSION);
  });

  it('every single-field change of the inputs that changes the simulated output changes the key', () => {
    const g = groomOf('long', { guides: 40 });
    // the head pitching forward (gravity acts relative to the head), the hood up at frame 2 and contained at the end of
    // frame 5 (containFrames 4 for a short test), then worn
    const N = 9;
    const head = Array.from({ length: N }, (_, f) => rotAbout([1, 0, 0], 3 * f));
    const params: Partial<HairDynamicsParams> = { start: 'groomed', containFrames: 4 };
    const base = (): HairSequence => sequence('prop', g, head, { equipment: hoodUp(2), params });
    const withHood = (h: Partial<EquipmentContainer>): Partial<HairSequence> => ({ equipment: hoodUp(2, { ...HOOD, ...h }) });
    const shifted = (a: Float64Array, d: number, every = 1): Float64Array => a.map((v, i) => (i % every === 0 ? v + d : v));
    const changes: Array<[string, Partial<HairSequence>]> = [
      ['head frame 3', { head: head.map((f, i) => (i === 3 ? rotAbout([1, 0, 0], 12) : f)) }],
      ['body capsule radius at frame 3', { body: rigidBody(head).map((caps, i) => (i === 3 ? caps.map((c) => ({ ...c, radius: c.radius + 0.02 })) : caps)) }],
      ['head surface radius', { headSurface: { ...HEAD, radius: HEAD.radius.map((r) => r * 1.1) } }],
      ['head surface elMax', { headSurface: { ...HEAD, elMax: HEAD.elMax - 0.6 } }],
      ['neck radius', { headSolids: [{ ...NECK, radius: NECK.radius + 0.01 }] }],
      ['hood surface', { equipment: hoodUp(2, widerBack(HOOD)) }],
      // the merged collision 1.2.0 `over` option (round G): the hood lies over the body solids it is given (the CLI: the
      // neck and the --body torso); it acts through the surface, which the key carries
      [
        'hood over the shoulders and neck (over)',
        {
          equipment: hoodUp(
            2,
            hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, {
              points: Float64Array.from([...FX.cranium, ...SCALP.positions]),
              body: [...SHOULDERS_LOCAL, NECK],
              over: [...SHOULDERS_LOCAL, NECK],
            }),
          ),
        },
      ],
      ['hood centre', withHood({ center: [HOOD.center[0], HOOD.center[1] + 0.005, HOOD.center[2]] })],
      ['hood collar', withHood({ openBelowZ: HOOD.openBelowZ + 0.03 })],
      ['hood face opening', withHood({ opening: { ...HOOD.opening!, offset: HOOD.opening!.offset - 0.06 } })],
      ['hood inscribed radii', withHood({ radii: [HOOD.radii[0] * 0.9, HOOD.radii[1] * 0.9, HOOD.radii[2] * 0.9] })],
      ['hood event frame', { equipment: hoodUp(3) }],
      // the strands with the same groom.key (1.3.0 keyed the groom by groom.key only)
      ['strand positions', { groom: { ...g, strands: { ...g.strands, positions: shifted(g.strands.positions, 0.002, 3) } } }],
      ['strand segment lengths', { groom: { ...g, strands: { ...g.strands, segment: g.strands.segment.map((l) => l * 1.02) } } }],
      ['spec stiffness', { groom: { ...g, spec: { ...g.spec, stiffness: g.spec.stiffness * 1.5 } } }],
      ['fps', { fps: 24 }],
      ['gravity', { params: { ...params, gravity: 5 } }],
      ['friction', { params: { ...params, friction: 0 } }],
      ['containFrames', { params: { ...params, containFrames: 6 } }],
      ['donning', { params: { ...params, donning: 'ramp' } }],
      ['collarExit', { params: { ...params, collarExit: false } }],
      ['containProjection', { params: { ...params, containProjection: 'radial' } }],
    ];
    const ref = new HairDynamics(base());
    const refFrames = Array.from({ length: N }, (_, f) => digest(ref.frame(f).positions));
    let changedOutput = 0;
    const unchanged: string[] = [];
    for (const [name, change] of changes) {
      const d = new HairDynamics({ ...base(), ...change });
      const outputChanged = refFrames.some((h, f) => digest(d.frame(f).positions) !== h);
      if (outputChanged) changedOutput++;
      else unchanged.push(name);
      expect({ name, outputChanged, keyChanged: d.simulation.key !== ref.simulation.key }).toEqual({ name, outputChanged, keyChanged: outputChanged ? true : d.simulation.key !== ref.simulation.key });
    }
    measure('key-property', { changes: changes.length, changedOutput, unchanged });
    // the property is not vacuous: every change above changes the output but the face opening (no long hair reaches it
    // here), the inscribed radii (a bound for speed) and, with the collision 1.5.0 hood, collarExit: the hood now drapes
    // straight down from the head's lowest common row and is wider at the sides below the head than 1.4.1's, so no guide
    // of this short sequence leaves it near the collar (with 1.4.1 one did, and collarExit changed the output; the next
    // test covers collarExit's effect on the 1.5.0 hood). All three
    // are in the key all the same
    expect(unchanged.sort()).toEqual(['collarExit', 'hood face opening', 'hood inscribed radii']);
    for (const name of unchanged) {
      const change = changes.find(([n]) => n === name)![1];
      expect(new HairDynamics({ ...base(), ...change }).simulation.key, name).not.toBe(ref.simulation.key);
    }
  });

  it('collarExit still acts on the collision 1.5.0 hood: long hair hanging below the collar while the hood goes up leaves through the open bottom', () => {
    // the key-property sequence above no longer reaches the collar exit (round S), so this one does: long hair (100
    // guides) on a still head, the hood the CLI builds going up at frame 5. The guide points below the collar plane are
    // put through the open bottom where that is nearer than the wall instead of onto the wall (collarExit, 1.4.0);
    // without it the wall drags them in and the transition moves up to 9.6 mm a frame instead of 2.4 mm (round T)
    const g = groomOf('long');
    const head = Array.from({ length: 30 }, () => I);
    const hoodOn = (collarExit: boolean): { d: HairDynamics; max: number } => {
      const d = new HairDynamics(sequence(`collar-exit-${collarExit}`, g, head, { equipment: hoodUp(5), params: { collarExit } }));
      let prev = d.frame(0).positions,
        max = 0;
      for (let f = 1; f < head.length; f++) {
        const P = d.frame(f).positions;
        for (let i = 0; i < P.length; i += 3) max = Math.max(max, Math.hypot(P[i] - prev[i], P[i + 1] - prev[i + 1], P[i + 2] - prev[i + 2]));
        prev = P;
      }
      return { d, max };
    };
    const on = hoodOn(true),
      off = hoodOn(false);
    measure('collar-exit', { maxMoveMm: { collarExit: mm(on.max), without: mm(off.max) } });
    expect(digest(on.d.frame(29).positions)).not.toBe(digest(off.d.frame(29).positions));
    expect(on.d.simulation.key).not.toBe(off.d.simulation.key);
    // contained at the end of the transition (frame on + containFrames − 1) and after it, either way
    for (const f of [19, 29]) {
      expect(on.d.contained(f, 1e-6), `frame ${f}`).toBe(true);
      expect(off.d.contained(f, 1e-6), `frame ${f}`).toBe(true);
    }
    expect(on.max).toBeLessThan(0.5 * off.max);
  });

  it('the children follow their guides into the hood (childCollidersAt); collidersAt put them into it at once', () => {
    const ON = 2;
    const CF = HAIR_DYNAMICS_DEFAULTS.containFrames;
    const N = ON + CF + 6;
    const g = groomOf('long', { childrenPerGuide: 8 });
    const binding = bindChildren(g);
    const d = new HairDynamics(
      sequence(
        'hood-children',
        g,
        Array.from({ length: N }, () => I),
        { equipment: hoodUp(ON) },
      ),
    );
    const strands = (f: number, colliders: HairCollider[]): Float64Array => representationForLevel('L0', { groom: g, binding, guides: d.frame(f).local, scalp: SCALP, colliders })!.strands!.positions;
    const step = (a: Float64Array, b: Float64Array): { max: number; p99: number } => {
      const m: number[] = [];
      for (let i = 0; i < a.length; i += 3) m.push(Math.hypot(b[i] - a[i], b[i + 1] - a[i + 1], b[i + 2] - a[i + 2]));
      m.sort((x, y) => x - y);
      return { max: m[m.length - 1], p99: m[Math.floor(0.99 * (m.length - 1))] };
    };
    const follow: Array<{ max: number; p99: number }> = [];
    let prev = strands(ON - 1, d.childCollidersAt(ON - 1));
    for (let f = ON; f < N; f++) {
      const cur = strands(f, d.childCollidersAt(f));
      follow.push(step(prev, cur));
      prev = cur;
    }
    const atOnce = step(strands(ON - 1, d.collidersAt(ON - 1)), strands(ON, d.collidersAt(ON)));
    measure('hood-children', { childrenMaxMm: follow.map((x) => mm(x.max)), childrenP99Mm: follow.map((x) => mm(x.p99)), atOnceMaxMm: mm(atOnce.max), atOnceP99Mm: mm(atOnce.p99) });
    // at once the children jump (collision 1.5.0: up to 24.5 mm; 1.4.1's hood, narrower at the sides below the head,
    // 45.1 mm); following their guides they move less than that a frame (1.5.0: up to 8.9 mm; 1.4.1: 22.4 mm)
    expect(atOnce.max).toBeGreaterThan(0.02);
    expect(Math.max(...follow.map((x) => x.max))).toBeLessThan(atOnce.max);
    for (const x of follow) {
      expect(x.max).toBeLessThanOrEqual(0.04);
      expect(x.p99).toBeLessThanOrEqual(0.02);
    }
    // worn: the children hold still with their guides (no flips at the collar)
    for (const x of follow.slice(CF + 1)) expect(x.max).toBeLessThan(0.002);
  });

  it('pipeline sequenceStrands resolves the children against childCollidersAt (1.4.0: only the CLI did)', () => {
    const ON = 2;
    const g = groomOf('long', { childrenPerGuide: 4 });
    const binding = bindChildren(g);
    const d = new HairDynamics(
      sequence(
        'hood-seq-strands',
        g,
        Array.from({ length: ON + 3 }, () => I),
        { equipment: hoodUp(ON) },
      ),
    );
    for (const f of [ON - 1, ON, ON + 1]) {
      const s = sequenceStrands(d, f, { groom: g, binding, scalp: SCALP });
      const ref = representationForLevel('L0', { groom: g, binding, guides: d.frame(f).local, scalp: SCALP, colliders: d.childCollidersAt(f) })!.strands!;
      expect(digest(s.positions)).toBe(digest(ref.positions));
    }
    // in the frame the hood goes up the children are not put into it at once (collidersAt would)
    const at = representationForLevel('L0', { groom: g, binding, guides: d.frame(ON).local, scalp: SCALP, colliders: d.collidersAt(ON) })!.strands!;
    expect(digest(sequenceStrands(d, ON, { groom: g, binding, scalp: SCALP }).positions)).not.toBe(digest(at.positions));
  });

  it('a hood going up is a bounded, smooth transition: no pop, contained at its end, then still (long, afro, short)', () => {
    const ON = 2;
    const CF = HAIR_DYNAMICS_DEFAULTS.containFrames;
    const AFTER = 20;
    const N = ON + CF + AFTER;
    const head = Array.from({ length: N }, () => I);
    const motion = (d: HairDynamics): Array<{ max: number; p99: number }> => {
      const out: Array<{ max: number; p99: number }> = [];
      let prev = Float64Array.from(d.frame(ON - 1).local);
      for (let f = ON; f < N; f++) {
        const L = d.frame(f).local;
        const m: number[] = [];
        for (let i = 0; i < L.length; i += 3) m.push(Math.hypot(L[i] - prev[i], L[i + 1] - prev[i + 1], L[i + 2] - prev[i + 2]));
        m.sort((a, b) => a - b);
        out.push({ max: m[m.length - 1], p99: m[Math.floor(0.99 * (m.length - 1))] });
        prev = Float64Array.from(L);
      }
      return out;
    };
    for (const style of ['long', 'afro', 'short'] as const) {
      const g = groomOf(style);
      const d = new HairDynamics(sequence(`hood-up-${style}`, g, head, { equipment: hoodUp(ON) }));
      const m = motion(d);
      const during = m.slice(0, CF);
      const after = m.slice(CF).map((x) => x.max);
      const old = motion(new HairDynamics(sequence(`hood-up-1.3-${style}`, g, head, { equipment: hoodUp(ON), params: { ...HAIR_DYNAMICS_1_3_BEHAVIOUR } })));
      const firstStill = after.findIndex((_, i) => after.slice(i).every((x) => x < 0.001));
      measure('hood-up', {
        style,
        transitionMaxMm: mm(Math.max(...during.map((x) => x.max))),
        duringMm: during.map((x) => mm(x.max)),
        transitionP99Mm: mm(Math.max(...during.map((x) => x.p99))),
        afterMm: after.map(mm),
        stillFromFrameAfter: firstStill + 1,
        containedAtEnd: d.contained(ON + CF - 1, 1e-9),
        old13MaxMm: mm(Math.max(...old.slice(0, 4).map((x) => x.max))),
        old13AfterMaxMm: mm(Math.max(...old.slice(4).map((x) => x.max))),
      });
      const transitionMax = Math.max(...during.map((x) => x.max));
      // bounded: at most 40 mm a frame (p99 20 mm) while the hood goes up (1.3.0 here: long hair 85.6 mm in the first
      // four frames and 161.8 mm a frame after them), and every constrained point inside it at the end
      expect(transitionMax).toBeLessThanOrEqual(0.04);
      expect(Math.max(...during.map((x) => x.p99))).toBeLessThanOrEqual(0.02);
      expect(d.contained(ON + CF - 1, 1e-9)).toBe(true);
      for (let f = ON + CF; f < N; f++) expect(d.contained(f, 1e-9)).toBe(true);
      // no pop after it: nothing moves more than in the transition, still (< 1 mm a frame) within 20 frames
      expect(Math.max(...after)).toBeLessThanOrEqual(transitionMax);
      expect(firstStill).toBeGreaterThanOrEqual(0);
      if (style !== 'afro') {
        // long and short: the motion decays monotonically and is below 1 mm from the first frame after (long 0.44 mm)
        for (let i = 1; i < after.length; i++) expect(after[i]).toBeLessThanOrEqual(Math.max(after[i - 1], 1e-5));
        expect(firstStill).toBe(0);
      }
      // the afro is not monotone (6.5 mm the first frame after, 2.7 / 1.8 / 2.7 mm …, below 1 mm 18 frames after): the
      // compressed afro keeps sliding into the hood quasi-statically, a settling the transition does not finish
    }
  });
});

describe('hair dynamics 1.5.0: friction at one contact, non-finite pre-roll', () => {
  // a head turn of 70° on the neck with the shoulders still: hair on the shoulders is pushed by the head surface or the
  // neck and by a shoulder capsule in one substep (the wedge between them)
  const turnHead = Array.from({ length: 24 }, (_, f) => rotZ(70 * Math.min(1, Math.max(0, (f - 4) / 12))));
  const stillShoulders = rigidBody(turnHead.map(() => I));
  const turn = (id: string, g: Groom, params: Partial<HairDynamicsParams>): HairDynamics => new HairDynamics(sequence(id, g, turnHead, { body: stillShoulders, params }));

  it("friction takes its budget, its carry and its plane from one contact (frictionContact 'first'; 1.3.0/1.4.0: 'last')", () => {
    const g = groomOf('long');
    expect(HAIR_DYNAMICS_DEFAULTS.frictionContact).toBe('first');
    expect(HAIR_DYNAMICS_1_3_BEHAVIOUR.frictionContact).toBe('last');
    const first = turn('fc-first', g, {});
    const last = turn('fc-last', g, { frictionContact: 'last' });
    // the two differ where a point touches two colliders in one substep (before 1.5.0 the parameter did not exist and the
    // default was the 'last' behaviour: identical frames)
    let differ = 0;
    for (let f = 0; f < turnHead.length; f++) if (digest(first.frame(f).positions) !== digest(last.frame(f).positions)) differ++;
    expect(differ).toBeGreaterThan(0);
    // the content key covers it
    expect(first.definition.params.dynamics.frictionContact).toBe('first');
    expect(sequenceKey(first.definition)).not.toBe(sequenceKey(last.definition));
    // without friction the choice does nothing
    const a = turn('fc0-first', g, { friction: 0 }),
      b = turn('fc0-last', g, { friction: 0, frictionContact: 'last' });
    for (let f = 0; f < turnHead.length; f += 5) expect(digest(a.frame(f).positions)).toBe(digest(b.frame(f).positions));
    expect(() => turn('fc-bad', g, { frictionContact: 'middle' as 'first' })).toThrow(/frictionContact/);
  });

  it("a head turn on the neck with the shoulders still: dynamic follow-the-leader (ftlVelocity, opt-in up to 1.7.0) settles the hair on the shoulders at 1, and at 0.8 only with gravityInBody 'relative' (bounded with the default 'full')", () => {
    // 70° yaw over frames 4–16, then still until frame 47; the shoulders stay at the rest pose
    const head = Array.from({ length: 48 }, (_, f) => rotZ(70 * Math.min(1, Math.max(0, (f - 4) / 12))));
    const body = rigidBody(head.map(() => I));
    const g = groomOf('long');
    // compared on the solve of 1.7.0 (1.8.0 settles this hair by itself: the test of 1.8.0 below)
    const late = (params: Partial<HairDynamicsParams>): { max: number; last: number } => {
      const d = new HairDynamics(sequence(`neck-turn-${JSON.stringify(params)}`, g, head, { body, params: { ...SOLVE_1_7, ...params } }));
      let prev = d.frame(27).positions,
        max = 0,
        last = 0;
      for (let f = 28; f < head.length; f++) {
        const P = d.frame(f).positions;
        let m = 0;
        for (let i = 0; i < P.length; i += 3) m = Math.max(m, Math.hypot(P[i] - prev[i], P[i + 1] - prev[i + 1], P[i + 2] - prev[i + 2]));
        max = Math.max(max, m);
        last = m;
        prev = P;
      }
      return { max, last };
    };
    const skip = late({});
    const pull = late({ bendingInBody: 'pull', frictionContact: 'last' });
    const dftl = late({ ftlVelocity: 0.8, gravityInBody: 'relative' });
    const dftlFull = late({ ftlVelocity: 0.8 });
    const dftl1 = late({ ftlVelocity: 1 });
    measure('neck-turn-late-motion', {
      maxMmFrom28: { skip: mm(skip.max), pull: mm(pull.max), dftl08relative: mm(dftl.max), dftl08: mm(dftlFull.max), dftl1: mm(dftl1.max) },
      lastFrameMm: { skip: mm(skip.last), pull: mm(pull.last), dftl08relative: mm(dftl.last), dftl08: mm(dftlFull.last), dftl1: mm(dftl1.last) },
    });
    // measured: from frame 28 at most 142.6 mm a frame with the defaults, 158.8 mm with the ≤ 1.4.0 pull, 14.4 mm with
    // ftlVelocity 1 (last frame 12.5 / 15.0 / 0.5 mm), 0.8 in between (measure line). The default of 1.7.0 left most of
    // the motion: dynamic follow-the-leader is what settled it, and it was opt-in until 1.8.0 (module comment 7). Round R2
    // (gravityInBody 'full', the hair whose rest lies in a still shoulder falls onto it):
    // defaults 107.3 mm, last frame 3.6 mm; ftlVelocity 1 15.6 / 0.5 mm; ftlVelocity 0.8 72.4 / 1.7 mm instead of
    // 18.1 / 0.6 mm with 'relative' (frames 48–89 at most 1.45 mm a frame, at rest at frame 89): with ftlVelocity 0.8
    // the late motion is worse, a known regression of that opt-in setting (VISUAL_VALIDATION.md, round R2). Round T (default
    // frictionDepth 'normal'; 'pull' now runs with 'normal' too): the same numbers to 0.01 mm (skip 107.3 / 3.6, pull 158.8
    // / 15.0, 0.8 'relative' 18.1 / 0.6, 0.8 'full' 72.4 / 1.7, 1 15.4 / 0.5 mm)
    expect(HAIR_DYNAMICS_DEFAULTS.bendingInBody).toBe('skip');
    expect(HAIR_DYNAMICS_DEFAULTS.ftlVelocity).toBe(0.8);
    expect(skip.max).toBeLessThan(pull.max);
    expect(dftl1.max).toBeLessThan(0.2 * pull.max);
    expect(dftl1.last).toBeLessThan(0.001);
    expect(dftl.max).toBeLessThan(0.25 * pull.max);
    expect(dftl.last).toBeLessThan(0.001);
    // the regression, bounded: no worse than half the ≤ 1.4.0 pull, and under 2 mm a frame at the last frame
    expect(dftlFull.max).toBeLessThan(0.5 * pull.max);
    expect(dftlFull.last).toBeLessThan(0.002);
  });

  it('the settled-start pre-roll refuses a non-finite state instead of reporting it converged', () => {
    const g = groomOf('short', { guides: 60 });
    const np = g.strands.points;
    const positions = Float64Array.from(g.strands.positions);
    positions[3 * (5 * np + 3) + 2] = Number.NaN;
    const bad: Groom = { ...g, strands: { ...g.strands, positions } };
    const d = new HairDynamics(
      sequence(
        'nan-start',
        bad,
        Array.from({ length: 3 }, () => rotAbout([1, 0, 0], 30)),
      ),
    );
    // before 1.5.0: { converged: true } after one pre-roll frame (Math.max(NaN, x) is NaN, and NaN > last is false)
    expect(() => d.definition.settle()).toThrow(/non-finite position/);
  });
});

// 1.6.0: with dynamic follow-the-leader (ftlVelocity > 0; opt-in up to 1.7.0, default 0.8 since 1.8.0) the settled start
// is a fixed point of the step
describe('hair dynamics 1.6.0: a settled start with dynamic follow-the-leader', () => {
  it('with dynamic follow-the-leader a tilted head (hair on the shoulders; an afro in a helmet) starts at rest: the pre-roll keeps the rest velocity (settle().velocity)', () => {
    // at rest each point keeps its share of its child's length correction as velocity (P ≠ Q). 1.5.0 (ftlVelocity opt-in)
    // dropped it at the start and pre-rolled at settleDamping, which scales it: with ftlVelocity 1 long hair under a 15°
    // pitch then moved 0.12 mm in frame 1 (bound here 0.01 mm, the settled-start matrix's)
    const cases = [
      { style: 'long' as const, deg: 30, equipment: undefined },
      { style: 'afro' as const, deg: 15, equipment: { initial: [{ id: 'h', kind: 'helmet' as const }], containers: { helmet: HELMET } } },
    ];
    for (const c of cases) {
      const g = groomOf(c.style);
      const head = Array.from({ length: 30 }, () => rotAbout([1, 0, 0], c.deg));
      const d = new HairDynamics(sequence(`dftl-rest-${c.style}`, g, head, { params: { ...CREEP, ftlVelocity: 0.8 }, ...(c.equipment ? { equipment: c.equipment } : {}) }));
      const report = d.definition.settle();
      let kept = 0;
      for (const v of report.velocity) kept = Math.max(kept, Math.abs(v));
      const m = frameMotion(d, g);
      measure('dftl-settled-start', {
        style: c.style,
        pitch: c.deg,
        maxRestVelocityUmPerSubstep: Math.round(kept * 1e7) / 10,
        preRollFrames: report.frames,
        maxMoveFromFrame1Um: Math.round(m.move * 1e7) / 10,
      });
      expect(report.converged, c.style).toBe(true);
      expect(kept, c.style).toBeGreaterThan(1e-6);
      expect(m.move, c.style).toBeLessThan(0.00001);
    }
    // ftlVelocity 0 has no rest velocity
    const g = groomOf('long');
    const plain = new HairDynamics(
      sequence(
        'dftl-rest-off',
        g,
        Array.from({ length: 3 }, () => rotAbout([1, 0, 0], 30)),
        { params: { ftlVelocity: 0 } },
      ),
    );
    expect(plain.definition.settle().velocity.every((v) => v === 0)).toBe(true);
  });

  it('refuses a pre-roll damping of 1 with dynamic follow-the-leader (it would drop the rest velocity)', () => {
    const g = groomOf('short', { guides: 60 });
    const head = Array.from({ length: 3 }, () => I);
    expect(() => new HairDynamics(sequence('dftl-damp1', g, head, { params: { settleDamping: 1, ftlVelocity: 0.8 } }))).toThrow(/settleDamping must be < 1/);
    expect(() => new HairDynamics(sequence('dftl-damp1-off', g, head, { params: { settleDamping: 1, ftlVelocity: 0 } }))).not.toThrow();
  });
});

// 1.7.0: the friction budget from the length of the projection's push (frictionDepth 'push'); the pre-roll's
// follow-the-leader share at most 1
describe('hair dynamics 1.7.0: friction depth from the push, follow-the-leader share at most 1', () => {
  // the hood the CLI builds (from the head surface, resting on the body), the shoulders carried with the head
  const HOOD = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { points: Float64Array.from([...FX.cranium, ...SCALP.positions]), body: [...SHOULDERS_LOCAL, NECK] });
  // grown against the head and neck only: the long hair hangs straight down and the hood's lower wall takes it at the start
  // (the round O verifier's fixture, whose shoulder capsules did not reach the groom, gives the same numbers)
  const neckGroom = new Map<HairStyle, Groom>();
  const groomOnNeck = (style: HairStyle): Groom => {
    if (!neckGroom.has(style)) neckGroom.set(style, growGroom(groomPreset(style, { guides: 100 }), { scalp: SCALP, head: HEAD, colliders: [NECK] }));
    return neckGroom.get(style)!;
  };
  const stillInHood = (id: string, style: HairStyle, axis: V3, deg: number, params: Partial<HairDynamicsParams> = {}): HairDynamics =>
    new HairDynamics(
      sequence(
        id,
        groomOnNeck(style),
        Array.from({ length: 12 }, () => rotAbout(axis, deg)),
        { equipment: { initial: [{ id: 'hood', kind: 'hood', up: true }], containers: { hood: HOOD } }, params },
      ),
    );

  // A static start in the body-aware hood with the shoulders carried comes to rest (long hair, head pitched −20°; braid),
  // with the default frictionDepth and with 'push'; one test per case (each case is a full pre-roll).
  // collision 1.4.1, dynamics 1.6.0 (frictionDepth 'normal'): long hair at the hood's lower wall (head-local about (±72,
  // 30, −75 … −130) mm, where the wall stepped between neighbouring azimuth columns) cycled stick/slip with a period of 4
  // frames: pre-roll not converged after 600 frames, frame 0 0.20 mm from the settled state, 0.52 mm a frame. The
  // budget was the push along the solved normal, a fraction of the push where the projection turned the corner of the
  // wall; round R's 'push' settled it. Collision 1.5.0 made that wall continuous, and the default 'normal' (round T)
  // settles it too; with collision 1.4.1 and the 1.7.0 defaults the long case does not come to rest (this test fails
  // there: it guards collision 1.5.0 for the defaults and round R's 'push' explicitly)
  const staticStartCases: [HairStyle, V3, number, Partial<HairDynamicsParams>][] = [];
  for (const params of [{}, { frictionDepth: 'push' as const }]) staticStartCases.push(['long', [1, 0, 0], -20, params], ['braid', [1, 0, 0], 20, params], ['braid', [1, 0, 0], 0, params]);
  for (const [style, axis, deg, params] of staticStartCases)
    it(`a static start in the body-aware hood with the shoulders carried comes to rest: ${style}, head pitched ${deg}°, frictionDepth ${params.frictionDepth ?? 'default'}`, () => {
      const d = stillInHood(`fd-${style}-${deg}-${params.frictionDepth ?? 'default'}`, style, axis, deg, { ...CREEP, ...params });
      const report = d.definition.settle();
      const L0 = d.frame(0).local;
      let fromSettled = 0;
      for (let i = 0; i < L0.length; i += 3) fromSettled = Math.max(fromSettled, Math.hypot(L0[i] - report.local[i], L0[i + 1] - report.local[i + 1], L0[i + 2] - report.local[i + 2]));
      const m = frameMotion(d, groomOnNeck(style));
      measure('static-start-body-hood', {
        style,
        pitch: deg,
        frictionDepth: params.frictionDepth ?? 'default',
        preRollFrames: report.frames,
        frame0FromSettledUm: Math.round(fromSettled * 1e7) / 10,
        maxMoveFromFrame1Um: Math.round(m.move * 1e7) / 10,
      });
      const what = `${style}/${deg}/${params.frictionDepth ?? 'default'}`;
      expect(report.converged, what).toBe(true);
      expect(fromSettled, what).toBeLessThan(0.00001);
      expect(m.move, what).toBeLessThan(0.00001);
      expect(m.lengthError, what).toBeLessThanOrEqual(0.03);
    });

  // Long hair whose rest lies in a shoulder gets the whole of gravity (gravityInBody full): rolled ±30° in the body-aware
  // hood it comes to rest (default frictionDepth and 'push'); one test per case, and one that 'push' + 'relative' still moves.
  // groom grown against the neck only, so rest points of long hair lie inside the shoulder capsules and bendingInBody
  // 'skip' (1.5.0) leaves them without a rest pull. With gravity relative to the rest ('relative', 1.5.0 / 1.6.0) such a
  // point had no gravity on a level head and a push of 2 g sin(15°), partly upward in the head frame, on a head rolled
  // 30°: shoulders of radius 0.055 (the rig's), roll +30°, one point drifted up into the edge of the head surface's data
  // (head-local about (30, 41, −10) mm, radius 0 → 102 mm across one cell), was thrown 14 mm out and the strand cycled
  // with a period of 6 frames at up to 14.7 mm a frame (pre-roll not converged; 1.4.0 and 'pull' settled). Shoulders of
  // radius 0.075: roll −30° 12.0 mm a frame (1.6.0 and 1.7.0 with 'relative'); roll +30° settled with 1.6.0 and moved up
  // to 4.9 mm a frame with 1.7.0 'relative' (frictionDepth 'push' held a point creeping up the neck longer, then it let go).
  // Those numbers are collision 1.4.1. With collision 1.5.0 'normal' + 'relative' (1.6.0) rests all three; 'push' +
  // 'relative' (round R) still leaves radius 0.075 rolled −30° moving (0.9–4.1 mm a frame), so the whole of gravity is
  // checked with the default frictionDepth and with 'push', and 'push' + 'relative' must still move (not vacuous)
  const gravityCases: [number, number, Partial<HairDynamicsParams>][] = [];
  for (const params of [{}, { frictionDepth: 'push' as const }]) gravityCases.push([0.055, 30, params], [0.075, 30, params], [0.075, -30, params]);
  const rolledLong = (radius: number, deg: number, params: Partial<HairDynamicsParams>): HairDynamics => {
    // the rig's shoulders at this radius, the hood resting on them (as the CLI builds it), carried with the head
    const shoulders = shoulderCapsules(bodyJointsToLocal(bodyJointsFromRest(rig.bones, rig.rest), REST_HEAD), radius);
    const hood = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { points: Float64Array.from([...FX.cranium, ...SCALP.positions]), body: [...shoulders, NECK] });
    const head = Array.from({ length: 12 }, () => rotAbout([0, 1, 0], deg));
    return new HairDynamics(
      sequence(`gb-long-${radius}-${deg}-${JSON.stringify(params)}`, groomOnNeck('long'), head, {
        body: head.map((f) => shoulders.map((c) => colliderToWorld(c, f))),
        equipment: { initial: [{ id: 'hood', kind: 'hood', up: true }], containers: { hood } },
        params: { ...CREEP, ...params },
      }),
    );
  };
  for (const [radius, deg, params] of gravityCases)
    it(`long hair whose rest lies in a shoulder gets the whole of gravity (gravityInBody full): shoulder radius ${radius}, rolled ${deg}°, frictionDepth ${params.frictionDepth ?? 'default'}, comes to rest in the body-aware hood`, () => {
      const g = groomOnNeck('long');
      const d = rolledLong(radius, deg, params);
      const report = d.definition.settle();
      const L0 = d.frame(0).local;
      let fromSettled = 0;
      for (let i = 0; i < L0.length; i += 3) fromSettled = Math.max(fromSettled, Math.hypot(L0[i] - report.local[i], L0[i + 1] - report.local[i + 1], L0[i + 2] - report.local[i + 2]));
      const m = frameMotion(d, g);
      const what = `${radius}/${deg}/${params.frictionDepth ?? 'default'}`;
      measure('gravity-in-body', {
        radius,
        roll: deg,
        frictionDepth: params.frictionDepth ?? 'default',
        preRollFrames: report.frames,
        frame0FromSettledUm: Math.round(fromSettled * 1e7) / 10,
        maxMoveFromFrame1Um: Math.round(m.move * 1e7) / 10,
      });
      expect(report.converged, what).toBe(true);
      expect(fromSettled, what).toBeLessThan(0.00001);
      expect(m.move, what).toBeLessThan(0.00001);
      expect(m.lengthError, what).toBeLessThanOrEqual(0.03);
    });

  // the one case of the round T matrix that only gravityInBody 'full' brought to rest moved 4.07 mm a frame on the solve of
  // 1.7.0, and what moved it was the head surface that ended at its lowest row (CF6): with collision 1.6.0 it rests on that
  // same solve. So does the ponytail with 'relative' below, whose cause was the rest pull that ended at the surface. Both
  // were controls that asserted motion up to 1.7.0 and were turned round when their causes were mended: no case here needs
  // 'full' any more. It stays the default: gravity relative to the rest counts on the rest pull that is left out there
  it("long hair whose rest lies in a shoulder rests with 'push' and gravityInBody 'relative' too (shoulder radius 0.075, rolled −30°), now that the head surface goes on below its lowest row", () => {
    const g = groomOnNeck('long');
    const pushRelative = frameMotion(rolledLong(0.075, -30, { ...SOLVE_1_7, frictionDepth: 'push', gravityInBody: 'relative' }), g);
    measure('gravity-in-body', { radius: 0.075, roll: -30, frictionDepth: 'push', gravityInBody: 'relative', maxMoveFromFrame1Um: Math.round(pushRelative.move * 1e7) / 10 });
    expect(pushRelative.move).toBeLessThan(0.00001);
  });

  // With the default frictionDepth the whole of gravity (gravityInBody 'full') brings a ponytail pitched −30° in a hood
  // without `body` over still shoulders to rest ('relative', 1.6.0: about 5 mm a frame); one test per setting.
  // the round R verifier's plain-hood matrix (round T): shoulder capsules of radius 0.055 that stay while the head
  // pitches, the hood from the head surface without `body` (its wall passes through the still shoulder), groom grown
  // against the neck. 'normal' + 'relative' (1.6.0) left the ponytail pitched −20° / −30° moving 0.99 / 5.8 mm a frame (30 frames; 5.1 mm over the 11 here);
  // 'normal' + 'full' (the round T defaults) brings both to rest from frame 1 (−20° with a pre-roll that does not
  // converge: a two-substep cycle that returns over a frame). The lengths are not held there (up to 34 % at −30°,
  // 57 % at −20°: the hair is squeezed between the wall and the shoulder in every version), so only the motion is checked
  const plainHoodFixture = () => {
    const shoulders: Capsule[] = [
      { kind: 'capsule', id: 'sh.L', a: [0.03, 0, -0.2], b: [0.19, 0, -0.22], radius: 0.055 },
      { kind: 'capsule', id: 'sh.R', a: [-0.03, 0, -0.2], b: [-0.19, 0, -0.22], radius: 0.055 },
    ];
    return {
      still: shoulders.map((c) => colliderToWorld(c, I)),
      plain: hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY),
      head: Array.from({ length: 12 }, () => rotAbout([1, 0, 0], -30)),
    };
  };
  let plainHood: ReturnType<typeof plainHoodFixture> | undefined;
  const ponytailInPlainHood = (params: Partial<HairDynamicsParams>): number => {
    const { still, plain, head } = (plainHood ??= plainHoodFixture());
    return frameMotion(
      new HairDynamics(
        sequence(`gb-plain-ponytail-${JSON.stringify(params)}`, groomOnNeck('ponytail'), head, {
          body: head.map(() => still),
          equipment: { initial: [{ id: 'hood', kind: 'hood', up: true }], containers: { hood: plain } },
          params: { ...CREEP, ...params },
        }),
      ),
      groomOnNeck('ponytail'),
    ).move;
  };
  // Each of the two ponytail-in-a-plain-hood tests simulates a whole sequence: measured 30.6–35.4 s on CI, 41.9 s alone
  // on 4 local vCPUs and 61.7–66.9 s under a full local check, past the 60 s default. The timeout is sized to that cost.
  const PLAIN_HOOD_TIMEOUT = 180_000;
  it(
    "with the default frictionDepth the whole of gravity (gravityInBody 'full') brings a ponytail pitched −30° in a hood without `body` over still shoulders to rest",
    () => {
      const full = ponytailInPlainHood({});
      measure('gravity-in-body-plain-hood', { style: 'ponytail', pitch: -30, fullUm: Math.round(full * 1e7) / 10 });
      expect(full).toBeLessThan(0.00001);
    },
    PLAIN_HOOD_TIMEOUT,
  );

  it(
    "with the rest pull left out by degrees inside the body (IN_BODY) the same ponytail rests with gravity relative to the rest ('relative') too, by the solve of 1.7.0 (about 5 mm a frame for ever with the pull dropped at once at the surface)",
    () => {
      const relative = ponytailInPlainHood({ ...SOLVE_1_7, gravityInBody: 'relative' });
      measure('gravity-in-body-plain-hood', { style: 'ponytail', pitch: -30, relativeUm: Math.round(relative * 1e7) / 10 });
      expect(relative).toBeLessThan(0.00001);
    },
    PLAIN_HOOD_TIMEOUT,
  );

  it("gravityInBody: 'full' by default, 'relative' (≤ 1.6.0) in the 1.3/1.2 presets, in the content key, read only with bendingInBody 'skip', refused otherwise", () => {
    expect(HAIR_DYNAMICS_DEFAULTS.gravityInBody).toBe('full');
    expect(HAIR_DYNAMICS_1_3_BEHAVIOUR.gravityInBody).toBe('relative');
    expect(HAIR_DYNAMICS_1_2_BEHAVIOUR.gravityInBody).toBe('relative');
    const full = stillInHood('gb-key-full', 'long', [0, 1, 0], 30);
    const relative = stillInHood('gb-key-relative', 'long', [0, 1, 0], 30, { gravityInBody: 'relative' });
    expect(full.definition.params.dynamics.gravityInBody).toBe('full');
    expect(sequenceKey(full.definition)).not.toBe(sequenceKey(relative.definition));
    // with the rest pull kept everywhere ('pull') no point is left without it, and the setting is not read
    const a = stillInHood('gb-pull-full', 'long', [0, 1, 0], 30, { bendingInBody: 'pull' }),
      b = stillInHood('gb-pull-relative', 'long', [0, 1, 0], 30, { bendingInBody: 'pull', gravityInBody: 'relative' });
    for (let f = 0; f < 12; f += 5) expect(digest(a.frame(f).positions)).toBe(digest(b.frame(f).positions));
    expect(() => stillInHood('gb-bad', 'short', [1, 0, 0], 0, { gravityInBody: 'none' as 'full' })).toThrow(/gravityInBody/);
  });

  it("gravityInBody 'full' needs the rest target inside the body in the frame's own pose: a skip of one substep only keeps gravity relative to the rest (60° one-frame jolt, cranium hood)", () => {
    // shoulders carried with the head, so no rest target is inside them in any frame's pose; but a substep interpolates the
    // head frame by rotation and the capsule endpoints linearly, and halfway through the 60° pitch 348 rest targets tested
    // inside the substep's capsules. Given the whole of gravity there (a first draft of this rule), the jolt's worst segment
    // error in the cranium hood was 55.9 % at 100 guides (13.4 % with 'relative') and 52.4 % at 400 (11.4 %, 30 frames over
    // 3 % instead of 2)
    const g = groomOf('long');
    const head = Array.from({ length: 13 }, (_, f) => (f >= 10 ? rotAbout([1, 0, 0], 60, { ...I, origin: [0, 0.1, 1.6] }) : I));
    const equipment = { initial: [{ id: 'hood', kind: 'hood' as const, up: true }], containers: { hood: hoodContainer(SCALP.cranium, SCALP.landmarks.browFrontY) } };
    // (those numbers with frictionDepth 'push', round R2; checked with the default frictionDepth and with 'push')
    let worst = 0;
    for (const fd of [{}, { frictionDepth: 'push' as const }]) {
      const full = new HairDynamics(sequence(`gb-jolt-full-${fd.frictionDepth ?? 'default'}`, g, head, { equipment, params: fd }));
      const relative = new HairDynamics(sequence(`gb-jolt-relative-${fd.frictionDepth ?? 'default'}`, g, head, { equipment, params: { ...fd, gravityInBody: 'relative' } }));
      for (let f = 9; f < 13; f++) {
        const P = full.frame(f).positions;
        expect(digest(P), `frame ${f} ${fd.frictionDepth ?? 'default'}`).toBe(digest(relative.frame(f).positions));
        worst = Math.max(worst, lengthError(P, g.strands.segment, g.strands.points));
      }
    }
    measure('gravity-in-body-jolt', { maxLengthError: worst });
    expect(worst).toBeLessThan(0.2);
  });

  it("frictionDepth: 'normal' by default (round T; ≤ 1.6.0) and in the 1.3/1.2 presets, 'push' opt-in (round R), in the content key, refused otherwise", () => {
    expect(HAIR_DYNAMICS_DEFAULTS.frictionDepth).toBe('normal');
    expect(HAIR_DYNAMICS_1_3_BEHAVIOUR.frictionDepth).toBe('normal');
    expect(HAIR_DYNAMICS_1_2_BEHAVIOUR.frictionDepth).toBe('normal');
    const push = stillInHood('fd-key-push', 'long', [1, 0, 0], -20, { frictionDepth: 'push' });
    const normal = stillInHood('fd-key-normal', 'long', [1, 0, 0], -20);
    expect(normal.definition.params.dynamics.frictionDepth).toBe('normal');
    expect(push.definition.params.dynamics.frictionDepth).toBe('push');
    expect(sequenceKey(push.definition)).not.toBe(sequenceKey(normal.definition));
    expect(sequenceKey(stillInHood('fd-key-normal', 'long', [1, 0, 0], -20, { frictionDepth: 'normal' }).definition)).toBe(sequenceKey(normal.definition));
    // without friction the depth is not read
    const a = stillInHood('fd0-push', 'short', [1, 0, 0], 30, { friction: 0, frictionDepth: 'push' }),
      b = stillInHood('fd0-normal', 'short', [1, 0, 0], 30, { friction: 0 });
    for (let f = 0; f < 12; f += 5) expect(digest(a.frame(f).positions)).toBe(digest(b.frame(f).positions));
    expect(() => stillInHood('fd-bad', 'short', [1, 0, 0], 0, { frictionDepth: 'along' as 'push' })).toThrow(/frictionDepth/);
  });

  it('the pre-roll keeps the follow-the-leader share within 0 … 1 and lowers its damping instead (long hair, ftlVelocity 1)', () => {
    // the share that makes the settled start a fixed point is ftlVelocity × (1 − d) / (1 − settle d) per substep: long hair
    // (damping 0.12 a frame, settleDamping 0.3) at ftlVelocity 1 got 1.12 in 1.6.0
    const g = groomOf('long');
    const head = Array.from({ length: 30 }, () => rotAbout([1, 0, 0], 30));
    const at = (ftlVelocity: number): { share: number; damping: number; converged: boolean; move: number } => {
      const d = new HairDynamics(sequence(`ftl-share-${ftlVelocity}`, g, head, { params: { ftlVelocity } }));
      const r = d.definition.settle();
      return { share: r.ftlShare, damping: r.damping, converged: r.converged, move: frameMotion(d, g).move };
    };
    const one = at(1);
    const below = at(0.8);
    const off = at(0);
    measure('ftl-share', { one, below, off });
    // share 1 at the sequence's own damping: (1 − 0.12) × 1 per frame, the product 1.6.0 had
    expect(one.share).toBe(1);
    expect(one.damping).toBeCloseTo(0.12, 12);
    expect(one.converged).toBe(true);
    expect(one.move).toBeLessThan(0.00001);
    // 0.8 × 1.12 < 1: unchanged from 1.6.0, at settleDamping
    expect(below.share).toBeGreaterThan(0.8);
    expect(below.share).toBeLessThan(1);
    expect(below.damping).toBe(HAIR_DYNAMICS_DEFAULTS.settleDamping);
    expect(below.converged).toBe(true);
    expect(below.move).toBeLessThan(0.00001);
    expect(off.share).toBe(0);
    expect(off.damping).toBe(HAIR_DYNAMICS_DEFAULTS.settleDamping);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 1.8.0: rest, the groove between two colliders, the drag of the air, hoods and helmets that come off

describe('hair dynamics 1.8.0: rest, grooves, air drag, eased release', () => {
  const HOOD = hoodContainerFromSurface(HEAD, SCALP.landmarks.browFrontY, { points: Float64Array.from([...FX.cranium, ...SCALP.positions]), body: [...SHOULDERS_LOCAL, NECK] });
  const worn = { initial: [{ id: 'hood', kind: 'hood' as const, up: true }], containers: { hood: HOOD } };
  let braidGroom: Groom | undefined;
  const braid = (): Groom => (braidGroom ??= growGroom(groomPreset('braid', { guides: 100 }), { scalp: SCALP, head: HEAD, colliders: [NECK] }));
  /** the largest move of any point per frame (world; m; 0 for frame 0) */
  const moves = (d: HairDynamics): number[] => {
    const out = [0];
    for (let f = 1; f < d.frames; f++) {
      const P = d.frame(f).positions,
        Q = Float64Array.from(d.frame(f - 1).positions);
      let m = 0;
      for (let i = 0; i < P.length; i += 3) m = Math.max(m, Math.hypot(P[i] - Q[i], P[i + 1] - Q[i + 1], P[i + 2] - Q[i + 2]));
      out.push(m);
    }
    return out;
  };
  const most = (m: readonly number[], from: number, to = m.length): number => Math.max(0, ...m.slice(from, to));
  const TIMEOUT = 180_000;

  for (const [name, axis, deg] of [
    ['pitched −30°', [1, 0, 0], -30],
    ['pitched −20°', [1, 0, 0], -20],
    ['rolled 30°', [0, 1, 0], 30],
  ] as [string, V3, number][])
    it(
      `a braid in the body-aware hood, head ${name}: the pre-roll converges and nothing moves (≤ 1.7.0: 600 pre-roll frames, 30–69 µm in frame 1)`,
      () => {
        const head = Array.from({ length: 31 }, () => rotAbout(axis, deg));
        const d = new HairDynamics(sequence(`rest-braid-${deg}-${axis}`, braid(), head, { equipment: worn }));
        const report = d.definition.settle();
        const m = moves(d);
        measure('rest-braid', { name, preRollFrames: report.frames, heldFrom: REST.settle, maxMoveUm: Math.round(most(m, 1) * 1e7) / 10 });
        expect(report.converged).toBe(true);
        expect(report.still.every((x) => x === 1)).toBe(true);
        expect(most(m, 1)).toBe(0);
        expect(lengthError(d.frame(30).positions, braid().strands.segment, braid().strands.points)).toBeLessThanOrEqual(0.03);
      },
      TIMEOUT,
    );

  it(
    'a strand at rest wakes when the head turns and comes to rest again; two runs agree bit for bit in any order',
    () => {
      // still for 20 frames, a turn of 40° over frames 20–30, then still
      const N = 100;
      const head = Array.from({ length: N }, (_, f) => {
        const t = Math.min(1, Math.max(0, (f - 20) / 10));
        return rotAbout([0, 0, 1], 40 * t * t * (3 - 2 * t), rotAbout([1, 0, 0], -20));
      });
      const seq = sequence('rest-wake', braid(), head, { equipment: worn });
      const d = new HairDynamics(seq);
      const m = moves(d);
      measure('rest-wake', { stillMaxUm: most(m, 1, 20) * 1e6, turnMaxMm: mm(most(m, 20, 32)), restFromFrame: m.length - [...m].reverse().findIndex((x) => x > 0) });
      expect(most(m, 1, 20)).toBe(0);
      expect(most(m, 20, 32)).toBeGreaterThan(0.005);
      // every strand moves with the head: none is left behind by the hold
      const np = braid().strands.points;
      const A = d.frame(19).positions,
        B = d.frame(30).positions;
      for (let s = 0; s < A.length / 3 / np; s++) {
        const o = 3 * (s * np + np - 1);
        expect(Math.hypot(A[o] - B[o], A[o + 1] - B[o + 1], A[o + 2] - B[o + 2]), `strand ${s}`).toBeGreaterThan(0.001);
      }
      expect(most(m, N - 20)).toBe(0);
      const forward = Array.from({ length: N }, (_, f) => digest(d.frame(f).positions));
      const back = new HairDynamics(seq, { interval: 7 });
      for (let f = N - 1; f >= 0; f -= 3) expect(digest(back.frame(f).positions)).toBe(forward[f]);
    },
    TIMEOUT,
  );

  it(
    'a head that sways a little (0.2 mm and 0.3°) does not move hair at rest in it; a nod of 2° does (a hold that needed the head equal bit for bit left the braid going round, 69 µm a frame)',
    () => {
      const N = 60;
      // the body sways with the head; from frame 40 on the head nods
      const head = Array.from({ length: N }, (_, f) => {
        const w = Math.sin((2 * Math.PI * f) / 60);
        const nod = f < 40 ? 0 : 2 * Math.min(1, (f - 40) / 10);
        return rotAbout([1, 0, 0], -20 + 0.3 * w + nod, { ...I, origin: [0.0002 * w, 0, 1.6] });
      });
      const d = new HairDynamics(sequence('rest-sway', braid(), head, { equipment: worn }));
      const inHead = (a: number, b: number): number => {
        let m = 0;
        for (let f = a; f < b; f++) {
          const P = d.frame(f).local,
            Q = d.frame(f - 1).local;
          for (let i = 0; i < P.length; i += 3) m = Math.max(m, Math.hypot(P[i] - Q[i], P[i + 1] - Q[i + 1], P[i + 2] - Q[i + 2]));
        }
        return m;
      };
      const sway = inHead(1, 40),
        nod = inHead(40, N);
      measure('rest-sway', { swayUm: sway * 1e6, nodUm: nod * 1e6 });
      expect(sway).toBeLessThan(1e-9);
      expect(nod).toBeGreaterThan(1e-5);
      // and the guides went with the head
      const A = d.frame(15).positions,
        B = d.frame(39).positions;
      expect(Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2])).toBeGreaterThan(1e-5);
    },
    TIMEOUT,
  );

  it('the hold is a parameter: in the key, off in the 1.2 and 1.3 presets, and nothing at rest without it', () => {
    const head = Array.from({ length: 3 }, () => I);
    const key = (params: Partial<HairDynamicsParams>): string => new HairDynamics(sequence('rest-key', groomOf('short'), head, { params })).simulation.key;
    const defaults = key({});
    for (const [k, v] of [
      ['rest', 'creep'],
      ['grooves', 'leave'],
      ['fallSpeed', null],
      ['pullSpeed', null],
      ['ftlVelocity', 0],
      ['release', 'restart'],
    ] as const) {
      expect(HAIR_DYNAMICS_1_3_BEHAVIOUR[k]).toBe(v);
      expect(HAIR_DYNAMICS_1_2_BEHAVIOUR[k]).toBe(v);
      expect(HAIR_DYNAMICS_DEFAULTS[k]).not.toBe(v);
      expect(key({ [k]: v }), k).not.toBe(defaults);
      expect(() => key({ [k]: v === null ? 0 : 'other' } as unknown as Partial<HairDynamicsParams>), k).toThrow(new RegExp(`${k} must be`));
    }
    const d = new HairDynamics(sequence('rest-off', groomOf('short'), head, { params: CREEP }));
    expect(d.definition.settle().still.some((x) => x !== 0)).toBe(false);
  });

  // the jolt puts guide points into the groove between the neck and a shoulder, where the lengths and the colliders took
  // turns between the two tangent planes and stopped short (≤ 1.7.0: 2.83 % at 60°, 6 % at 75° in a hood)
  for (const [item, equipment] of [
    ['no item', undefined],
    ['the body-aware hood', worn],
  ] as const)
    it(
      `a hard single-frame jolt (30° … 90° about any axis and 10 cm in one frame), ${item}: the segment error stays within 1 %`,
      () => {
        const g = groomOf('long');
        const worst: Record<string, number> = {};
        // rolled −45° or −60° a point ended inside the neck's far side, where neither contact line lies at its length (1.30 and
        // 2.25 %, with and without the hood)
        for (const [turn, axis, deg, frames] of [
          ['pitch 30', [1, 0, 0], 30, 30],
          ['pitch 45', [1, 0, 0], 45, 30],
          ['pitch 60', [1, 0, 0], 60, 30],
          ['pitch 75', [1, 0, 0], 75, 30],
          ['pitch 90', [1, 0, 0], 90, 30],
          ['pitch -60', [1, 0, 0], -60, 30],
          ['yaw -60', [0, 0, 1], -60, 14],
          ['yaw -45', [0, 0, 1], -45, 14],
          ['yaw -30', [0, 0, 1], -30, 14],
          ['yaw 60', [0, 0, 1], 60, 14],
          ['roll 60', [0, 1, 0], 60, 14],
          ['roll -45', [0, 1, 0], -45, 14],
          ['roll -60', [0, 1, 0], -60, 14],
        ] as [string, V3, number, number][]) {
          const head = Array.from({ length: frames }, (_, f) => (f >= 10 ? rotAbout(axis, deg, { ...I, origin: [0, 0.1, 1.6] }) : I));
          const d = new HairDynamics(sequence(`hard-jolt-${item}-${turn}`, g, head, equipment ? { equipment } : {}));
          const r = run(d, g);
          worst[turn] = r.lengthError;
          expect(r.clipInside, turn).toBe(0);
        }
        measure('hard-jolt', { item, maxLengthError: worst });
        expect(Math.max(...Object.values(worst))).toBeLessThanOrEqual(0.01);
      },
      TIMEOUT,
    );

  it(
    'hair wedged where the walls leave it no room (a hood that presses into the head, pitched 90° in one frame) does not go on jumping, and its segments stay within 1 %',
    () => {
      // the groom grown without the shoulders, so that the hood holds it against them
      const g = growGroom(groomPreset('long', { guides: 60 }), { scalp: SCALP, head: HEAD, colliders: [NECK] });
      const head = Array.from({ length: 80 }, (_, f) => (f >= 10 ? rotAbout([1, 0, 0], 90, { ...I, origin: [0, 0.1, 1.6] }) : I));
      const hood = hoodContainer(SCALP.cranium, SCALP.landmarks.browFrontY);
      const d = new HairDynamics(sequence('wedged', g, head, { equipment: { initial: [{ id: 'hood', kind: 'hood', up: true }], containers: { hood } } }));
      let prev = d.frame(39).positions,
        late = 0,
        off = 0;
      for (let f = 10; f < 40; f++) off = Math.max(off, lengthError(d.frame(f).positions, g.strands.segment, g.strands.points));
      for (let f = 40; f < head.length; f++) {
        const P = d.frame(f).positions;
        for (let i = 0; i < P.length; i += 3) late = Math.max(late, Math.hypot(P[i] - prev[i], P[i + 1] - prev[i + 1], P[i + 2] - prev[i + 2]));
        off = Math.max(off, lengthError(P, g.strands.segment, g.strands.points));
        prev = P;
      }
      measure('wedged', { from40Mm: mm(late), maxLengthError: off });
      // a point without a way out where it was put was put somewhere else, for ever: 195 mm a frame, 7.9 %
      expect(late).toBeLessThan(0.025);
      expect(off).toBeLessThanOrEqual(0.01);
    },
    TIMEOUT,
  );

  it('after a head turn with the shoulders still the hair on them comes to rest: the drag of the air, a limited rest pull, dynamic follow-the-leader (≤ 1.7.0: 3.6 mm in the last frame, a tip whipping round at 107 mm a frame)', () => {
    // 70° yaw over frames 4–16, then still until frame 47; the shoulders stay at the rest pose
    const head = Array.from({ length: 48 }, (_, f) => rotZ(70 * Math.min(1, Math.max(0, (f - 4) / 12))));
    const body = rigidBody(head.map(() => I));
    const g = groomOf('long');
    const late = (params: Partial<HairDynamicsParams>): { from28: number; last: number } => {
      const m = moves(new HairDynamics(sequence(`turn-${JSON.stringify(params)}`, g, head, { body, params })));
      return { from28: most(m, 28), last: m[47] };
    };
    const now = late({}),
      before = late(SOLVE_1_7);
    measure('neck-turn-drag', { from28Mm: { now: mm(now.from28), before: mm(before.from28) }, lastMm: { now: mm(now.last), before: mm(before.last) } });
    expect(now.last).toBeLessThan(0.002);
    expect(before.last).toBeGreaterThan(0.002);
    expect(now.from28).toBeLessThan(before.from28);
  });

  // what drives a lock is its rest pull, which speeds it up to PULL_SPEED at most, and its weight, which the drag of the air
  // balances at AIR_DRAG.fallSpeed, 1 m/s each. A lock drawn over the shoulder along itself unrolls at its end, and the
  // length correction moved that end faster than either; the last step of a strand holds it to the speed of a fall. The test
  // holds the number, 1 m/s, and not the constant, so that a change of it cannot move it
  for (const [name, axis, deg, guides] of [
    ['pitched −40°', [1, 0, 0], -40, 100],
    ['pitched −35°', [1, 0, 0], -35, 200],
    ['rolled 40°', [0, 1, 0], 40, 100],
    ['yawed 70°', [0, 0, 1], 70, 100],
  ] as [string, V3, number, number][])
    it(
      `once the head (${name} in half a second, the shoulders still, ${guides} guides) stands, no lock goes faster than hair falls (1 m/s, 33 mm in a frame), and the hair comes to rest (without a limit of the rest pull locks were thrown off the shoulders at 86–126 mm a frame)`,
      () => {
        const N = 130;
        const head = Array.from({ length: N }, (_, f) => {
          const t = Math.min(1, Math.max(0, (f - 10) / 15));
          return rotAbout(axis, deg * t * t * (3 - 2 * t));
        });
        const g = groomOf('long', { guides });
        const d = new HairDynamics(sequence(`neck-${name}`, g, head, { body: rigidBody(head.map(() => I)) }));
        const m = moves(d);
        measure('neck-turn-speed', {
          name,
          guides,
          turnMm: mm(most(m, 10, 26)),
          after: { '26-49': mm(most(m, 26, 50)), '50-79': mm(most(m, 50, 80)), '80-109': mm(most(m, 80, 110)), '110-129': mm(most(m, 110)) },
        });
        expect(most(m, 26)).toBeLessThanOrEqual(1.001 / 30);
        expect(most(m, 120)).toBeLessThan(0.0005);
      },
      TIMEOUT,
    );

  it(
    'a lock in the groove between the neck and a shoulder comes to rest there (pitched −36° on the neck in half a second): it does not go on jumping from one end of the groove to the other (up to 292 mm a frame, still 85 to 104 frames after the head stood)',
    () => {
      const N = 130;
      const head = Array.from({ length: N }, (_, f) => {
        const t = Math.min(1, Math.max(0, (f - 10) / 15));
        return rotAbout([1, 0, 0], -36 * t * t * (3 - 2 * t));
      });
      // grown without the shoulders, so that more of the hair has to find a place on them
      const g = growGroom(groomPreset('long', { guides: 100 }), { scalp: SCALP, head: HEAD, colliders: [NECK] });
      const m = moves(new HairDynamics(sequence('groove-ends', g, head, { body: rigidBody(head.map(() => I)) })));
      measure('groove-ends', { '26-49': mm(most(m, 26, 50)), '50-79': mm(most(m, 50, 80)), '80-109': mm(most(m, 80, 110)), '110-129': mm(most(m, 110)) });
      expect(most(m, 110)).toBeLessThan(0.0005);
    },
    TIMEOUT,
  );

  for (const [style, guides] of [
    ['long', 100],
    ['afro', 60],
  ] as const)
    it(
      `a hood that goes down moves no guide point more in a frame than it did going up (${style}, ${guides} guides; ≤ 1.7.0: 36–49 mm at once in the frame of its release)`,
      () => {
        const ON = 2,
          OFF = 34,
          N = 80;
        const head = Array.from({ length: N }, () => I);
        const events: EquipmentEvent[] = [
          { frame: ON, item: { id: 'hood', kind: 'hood', up: true }, id: 'hood' },
          { frame: OFF, item: { id: 'hood', kind: 'hood', up: false }, id: 'hood' },
        ];
        const g = groomOf(style, { guides });
        const d = new HairDynamics(sequence(`hood-down-${style}-${guides}`, g, head, { equipment: { events, containers: { hood: HOOD } } }));
        const m = moves(d);
        const up = most(m, ON, OFF),
          down = most(m, OFF);
        measure('hood-down', { style, guides, upMm: mm(up), downMm: mm(down), releaseFrameMm: mm(m[OFF]), lastMm: mm(m[N - 1]) });
        expect(up).toBeGreaterThan(0);
        expect(down).toBeLessThanOrEqual(up);
        // the wall it leaves by is gone in the end: the hair is back where hair without a hood hangs, and still
        const free = new HairDynamics(sequence(`hood-never-${style}-${guides}`, g, head));
        expect(strandDeviation(d.frame(N - 1).local, free.frame(N - 1).local, g.strands.points).max).toBeLessThan(0.01);
        expect(m[N - 1]).toBeLessThan(0.0005);
        // the children leave it with their guides: no container in one frame and none in the next
        const slack = (f: number): number => {
          const c = d.childCollidersAt(f).find((x) => x.kind === 'container') as EquipmentContainer | undefined;
          return c ? c.radii[0] : 0;
        };
        expect(slack(OFF - 1)).toBeCloseTo(HOOD.radii[0], 6);
        for (let f = OFF; f < OFF + HAIR_DYNAMICS_DEFAULTS.containFrames; f++) expect(slack(f)).toBeGreaterThanOrEqual(slack(f - 1) - 1e-9);
        expect(slack(OFF + HAIR_DYNAMICS_DEFAULTS.containFrames)).toBe(0);
      },
      TIMEOUT,
    );

  for (const [from, to] of [
    ['hood', 'helmet'],
    ['helmet', 'hood'],
  ] as const)
    it(
      `one item taken off and another put on in the same frame (${from} → ${to}) moves an afro no more in a frame than taking the first one off or putting the second one on (the hair used to spring out between the two walls, 20–31 mm at once)`,
      () => {
        const SWAP = 5,
          N = 40;
        const head = Array.from({ length: N }, () => I);
        const item = (id: 'hood' | 'helmet'): EquipmentEvent['item'] => (id === 'hood' ? { id, kind: 'hood', up: true } : { id, kind: 'helmet' });
        const g = groomOf('afro', { guides: 60 });
        const largest = (id: string, initial: 'hood' | 'helmet' | null, events: EquipmentEvent[]): { most: number; swap: number; contained: boolean } => {
          const d = new HairDynamics(sequence(id, g, head, { equipment: { initial: initial ? [item(initial)!] : [], events, containers: { hood: HOOD, helmet: HELMET } } }));
          const m = moves(d);
          return { most: most(m, 1), swap: m[SWAP], contained: d.contained(N - 1, 1e-9) };
        };
        const swapped = largest(`swap-${from}-${to}`, from, [
          { frame: SWAP, item: null, id: from },
          { frame: SWAP, item: item(to), id: to },
        ]);
        const off = largest(`swap-off-${from}`, from, [{ frame: SWAP, item: null, id: from }]);
        const on = largest(`swap-on-${to}`, null, [{ frame: SWAP, item: item(to), id: to }]);
        measure('item-swap', { from, to, swapMm: mm(swapped.most), swapFrameMm: mm(swapped.swap), offMm: mm(off.most), onMm: mm(on.most) });
        expect(swapped.contained).toBe(true);
        expect(swapped.most).toBeLessThanOrEqual(Math.max(off.most, on.most));
        // the frame of the change is the slowest of the way, not a jump
        expect(swapped.swap).toBeLessThan(0.005);
      },
      TIMEOUT,
    );
});
