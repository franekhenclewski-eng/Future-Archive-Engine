/**
 * Scene contract 2.0.0 (locomotion 2.0.0 in the Cycles backend), without Blender: the contract carries the shared
 * locomotion plan sampled per frame, the pins and targets the Cycles adapter refuses, the measured identity foot the
 * plan is built for, and the reader of Blender's drawn feet (cyclesFootContact). Blender's side: legs.py, run by
 * tests/cycles-locomotion-blender.test.ts where Blender is installed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cyclesBlockers, profileFor, resolveCharacters, UnsupportedShotError, PY_DIR } from '../src/engines/cycles/index.js';
import { loadRenderConfig } from '../src/core/config.js';
import { cyclesFootContact } from '../src/engines/cycles/render-shot.js';
import { locomotionFrames, MOTION_BLUR_SAMPLES } from '../src/engines/cycles/contract.js';
import { contractRootTrack } from '../src/pipeline/character-plan.js';
import { loadMeasurements, type MeasurementsFile } from '../src/pipeline/reference-measurements.js';
import { SceneContract, SCENE_CONTRACT_VERSION, ContractLocomotion } from '../src/core/scene-contract.js';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { buildTimeline } from '../src/core/timeline.js';
import { paths } from '../src/core/paths.js';
import { castCharacter, characters, contactSchedule, planShot, sampleAt, type ShotPlans } from '../src/engines/character/index.js';
import { measuredLegFor } from '../src/engines/character/measurements.js';
import { PLAN_WALK } from '../src/engines/character/gait/index.js';
import { RUN_UPPER, WALK_UPPER, planWalkClip, runClip } from '../src/engines/character/runtime/clips.js';
import { ACTION_BLEND } from '../src/engines/character/gait/params.js';
import { add3, qRotate } from '../src/engines/character/gait/frame.js';
import { plannedSample, type FootContactSample } from '../src/engines/character/contact-metrics.js';
import { kneeOf } from '../src/engines/character/gait/pelvis.js';
import { pinned } from './helpers/pinned.js';

const load = (dir: string, id: string): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(paths.root, dir, id, 'project.json'), 'utf8')));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** The tablet-grip testbed's S04 (lab-interior, flat floor) with its operator replaced by `actions`. */
function labShot(actions: unknown[], over: Record<string, unknown> = {}): { spec: ProductionSpec; shotIndex: number } {
  const raw = JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', 'testbed-tablet-grip', 'project.json'), 'utf8'));
  const shotIndex = raw.shots.findIndex((s: { id: string }) => s.id === 'S04');
  const shot = raw.shots[shotIndex];
  shot.duration = 6;
  Object.assign(shot.characters[0], { at: [1.6, 0, -1.0], rotationY: 0, holding: 'none', actions, ...over });
  delete shot.characters[0].grip;
  return { spec: parseProductionSpec(raw), shotIndex };
}

const framesOf = (spec: ProductionSpec, shotIndex: number) => buildTimeline(spec).shots[shotIndex].renderFrames;

describe('scene contract 2.0.0: the locomotion plan replaces the root track', () => {
  it('is major 2 and every character carries the plan sampled per frame (drawer identity)', () => {
    expect(SCENE_CONTRACT_VERSION).toBe('2.1.0');
    const { spec, shotIndex } = labShot([{ clip: 'walk', start: 0.3, path: [[1.6, 0, 2.8]], speed: 1.2 }]);
    const shot = spec.shots[shotIndex];
    const frames = framesOf(spec, shotIndex);
    let plans: ShotPlans | undefined;
    const [c] = resolveCharacters(spec, shot, frames, { plans: (p) => (plans = p) });
    expect(c).not.toHaveProperty('track');
    expect(ContractLocomotion.parse(c.locomotion)).toBeTruthy();
    expect(c.locomotion).toMatchObject({ version: '2.0.0', drawer: 'identity', samplesPerFrame: 1 });
    expect(c.locomotion.frames).toHaveLength(frames);
    const plan = plans!.plans[c.cast];
    // every frame is sampleAt(plan, f / fps, 'identity'), to the contract's 1e-7 rounding
    for (const f of [0, 17, Math.floor(frames / 2), frames - 1]) {
      const e = c.locomotion.frames[f];
      const s = sampleAt(plan, f / spec.format.fps, 'identity');
      expect(e.f).toBe(f);
      expect(e.root.map((v, i) => Math.abs(v - s.root[i]))).toSatisfy((d: number[]) => d.every((x) => x < 1e-6));
      expect(e.heading).toBeCloseTo(s.heading, 6);
      expect(e.cyclePhase).toBeCloseTo(s.cyclePhase, 6);
      for (const side of ['L', 'R'] as const) {
        expect(e.feet[side].ankleTarget[1]).toBeCloseTo(s.feet[side].ankleTarget[1], 6);
        expect(e.feet[side].sole.quat[3]).toBeCloseTo(s.feet[side].sole.quat[3], 6);
        expect(e.feet[side].phase).toBe(s.feet[side].phase);
        expect(e.feet[side].contact).toEqual(s.feet[side].contact);
      }
    }
    // the geometry Blender checks its rig against
    expect(c.locomotion.geometry).toEqual(JSON.parse(JSON.stringify(plan.drawers.identity)));
    // the walk moves the root from z -1.0 to about 2.8
    expect(c.locomotion.frames[0].root[2]).toBeCloseTo(-1.0, 2);
    expect(c.locomotion.frames[frames - 1].root[2]).toBeGreaterThan(2.6);
    expect(c.locomotion.frames.some((e) => e.walking)).toBe(true);
  });

  it('a shot with motion blur keys subframes: samplesPerFrame samples per frame, fractional f', () => {
    const { spec, shotIndex } = labShot([{ clip: 'walk', start: 0.3, path: [[1.6, 0, 2.8]] }]);
    const frames = 6;
    const [c] = resolveCharacters(spec, spec.shots[shotIndex], frames, { samplesPerFrame: MOTION_BLUR_SAMPLES });
    expect(c.locomotion.samplesPerFrame).toBe(MOTION_BLUR_SAMPLES);
    expect(c.locomotion.frames.map((e) => e.f)).toEqual(Array.from({ length: frames * MOTION_BLUR_SAMPLES }, (_, i) => i / MOTION_BLUR_SAMPLES));
  });

  it('chains several walks in one shot (start, stop, start again) and supports a turn in place', () => {
    const walks = [
      { clip: 'walk', start: 0.3, path: [[1.6, 0, 0.2]] },
      { clip: 'walk', start: 2.6, path: [[1.6, 0, 1.4]] },
      { clip: 'walk', start: 4.4, path: [[1.6, 0, 2.6]] },
    ];
    const { spec, shotIndex } = labShot(walks);
    expect(cyclesBlockers(spec, spec.shots[shotIndex])).toEqual([]);
    const [c] = resolveCharacters(spec, spec.shots[shotIndex], framesOf(spec, shotIndex));
    const moving = c.locomotion.frames.map((e) => e.walking);
    const starts = moving.filter((m, i) => m && !moving[i - 1]).length;
    expect(starts).toBe(3);
    const turn = labShot([{ clip: 'turn', start: 0.5, target: [3.6, 1.5, -1.0] }]);
    expect(cyclesBlockers(turn.spec, turn.spec.shots[turn.shotIndex])).toEqual([]);
    const [t] = resolveCharacters(turn.spec, turn.spec.shots[turn.shotIndex], framesOf(turn.spec, turn.shotIndex));
    const h = t.locomotion.frames.map((e) => e.heading);
    expect(Math.abs(h[h.length - 1] - h[0])).toBeGreaterThan(1.2); // faces +x from +z: about 90°
    // unwrapped: no jump of more than a few degrees between frames
    expect(Math.max(...h.slice(1).map((v, i) => Math.abs(v - h[i])))).toBeLessThan(0.2);
  });

  it('marks the frames of a seated character, with its pelvis on the seat and planned feet on the floor', () => {
    const spec = load('testbeds', 'testbed-seated-posture');
    const shotIndex = spec.shots.findIndex((s) => s.id === 'S01');
    const shot = spec.shots[shotIndex];
    const frames = framesOf(spec, shotIndex);
    const [c] = resolveCharacters(spec, shot, frames);
    const seat = c.actions.find((a) => a.type === 'sit')!.target![1];
    expect(c.locomotion.frames.every((e) => e.seated)).toBe(true);
    for (const e of c.locomotion.frames) {
      expect(e.pelvis.offset[0]).toBe(0);
      expect(e.root[1] + e.pelvis.offset[1]).toBeGreaterThan(seat);
      for (const side of ['L', 'R'] as const) expect(e.feet[side].contact).toEqual(expect.arrayContaining(['heel', 'ball']));
    }
    expect(c.locomotion.frames.every((e) => e.seat === 1 && e.lean === undefined)).toBe(true);
    // a standing character has no such field
    const { spec: lab, shotIndex: i } = labShot([{ clip: 'idle', start: 0 }]);
    const [stands] = resolveCharacters(lab, lab.shots[i], 4);
    expect(stands.locomotion.frames.some((e) => 'seated' in e || 'seat' in e || 'lean' in e)).toBe(false);
  });

  it('carries the weight of the seat and the lean of the trunk while a character sits down and gets up', () => {
    const { spec, shotIndex } = labShot([{ clip: 'sit', start: 0.4, end: 3.4, target: [1.6, 0.51, 1.0] }], { at: [1.6, 0, 1.42] });
    const [c] = resolveCharacters(spec, spec.shots[shotIndex], framesOf(spec, shotIndex));
    const { frames } = c.locomotion;
    const seat = frames.map((e) => e.seat ?? 0);
    expect([seat[0], Math.max(...seat), seat[seat.length - 1]]).toEqual([0, 1, 0]);
    expect(frames.filter((e) => e.seated).length).toBeGreaterThan(15);
    expect(frames.filter((e) => e.seated).every((e) => e.seat === 1)).toBe(true);
    const between = frames.filter((e) => (e.seat ?? 0) > 0.05 && e.seat! < 0.95);
    expect(between.length).toBeGreaterThan(10);
    for (const e of between) expect(e.lean, `frame ${e.f}`).toBeGreaterThan(0.02);
    expect(Math.max(...seat.slice(1).map((v, i) => Math.abs(v - seat[i])))).toBeLessThan(0.1);
  });

  it('Blender eases actions in and out by the time of the Three.js rig', () => {
    const py = fs.readFileSync(path.join(PY_DIR, 'render_contract.py'), 'utf8');
    expect(Number(/^ACTION_BLEND = ([\d.]+)$/m.exec(py)?.[1])).toBe(ACTION_BLEND);
  });

  it('keeps the heading unwrapped across ±π (a walk facing -z that turns past it), on whole frames and subframes', () => {
    // facing -z is heading π; the second leg heads to atan2(-0.8, -1.2) = -2.55 rad, i.e. π + 0.59 unwrapped
    const { spec, shotIndex } = labShot(
      [
        {
          clip: 'walk',
          start: 0.3,
          path: [
            [1.6, 0, 0.6],
            [0.8, 0, -0.6],
          ],
          speed: 1.0,
        },
      ],
      { at: [1.6, 0, 2.6], rotationY: Math.PI },
    );
    for (const spf of [1, MOTION_BLUR_SAMPLES]) {
      const [c] = resolveCharacters(spec, spec.shots[shotIndex], framesOf(spec, shotIndex), { samplesPerFrame: spf });
      const h = c.locomotion.frames.map((e) => e.heading);
      expect(Math.max(...h.slice(1).map((v, i) => Math.abs(v - h[i]))), `spf ${spf}`).toBeLessThan(0.2);
      expect(h[h.length - 1], `spf ${spf}`).toBeGreaterThan(Math.PI + 0.4);
      expect(h[h.length - 1], `spf ${spf}`).toBeLessThan(Math.PI + 0.8);
    }
  });

  it('resolves `@` targets as the runtime does, and refuses character and moving targets', () => {
    const tb = load('testbeds', 'testbed-hybrid-control');
    const s = clone(tb.shots.find((x) => x.characters.length)!);
    s.environment.template = 'observatory';
    s.characters = [{ ...s.characters[0], at: [0, 0, 2.6], holding: 'none', actions: [{ clip: 'look', start: 0, target: '@telescope.eyepiece' }] }] as typeof s.characters;
    const spec = { ...tb, shots: [s] } as ProductionSpec;
    expect(cyclesBlockers(spec, s)).toEqual([]);
    const [c] = resolveCharacters(spec, s, 4);
    expect(c.actions[0].target).toEqual([0, 1.4, 1.2]); // ENV_TARGETS.observatory['telescope.eyepiece']
    const onCast = clone(s);
    onCast.characters[0].actions = [{ clip: 'look', start: 0, target: `@${onCast.characters[0].cast}.head` }] as (typeof onCast.characters)[0]['actions'];
    expect(cyclesBlockers(spec, onCast).join(' ')).toMatch(/targets on characters are runtime-only/);
    const moving = clone(s);
    moving.environment.template = 'research-platform';
    moving.characters[0].actions = [{ clip: 'look', start: 0, target: '@probe' }] as (typeof moving.characters)[0]['actions'];
    expect(cyclesBlockers(spec, moving).join(' ')).toMatch(/moving targets are runtime-only/);
  });

  it('refuses a production pinned to legacy locomotion (as ARCHIVE 001 was)', () => {
    const spec = load('projects', 'archive-001-the-last-signal');
    const shot = spec.shots.find((s) => s.characters.length)!;
    expect(pinned(spec.id, () => cyclesBlockers(spec, shot))).toContain(`${spec.id}: pinned to legacy locomotion; Cycles draws locomotion 2 only`);
    expect(() => pinned(spec.id, () => resolveCharacters(spec, shot, 3))).toThrow(UnsupportedShotError);
    expect(pinned(spec.id, () => planShot(spec, spec.shots.indexOf(shot))).mode).toBe('legacy');
  });

  it('a run is in the frames as `pace`, and a walk has no such field (contract 2.1.0)', () => {
    const walk = [{ clip: 'walk', start: 0.3, path: [[1.6, 0, 2.8]], speed: 1.2 }];
    const { spec, shotIndex } = labShot(walk);
    for (const e of resolveCharacters(spec, spec.shots[shotIndex], 30)[0].locomotion.frames) expect(e).not.toHaveProperty('pace');
    const bed = parseProductionSpec(JSON.parse(fs.readFileSync('testbeds/testbed-locomotion-extended/project.json', 'utf8')));
    const i = bed.shots.findIndex((s) => s.characters.some((c) => c.actions.some((a) => a.pace?.some((p) => p.gait === 'run'))));
    let plans: ShotPlans | undefined;
    const [c] = resolveCharacters(bed, bed.shots[i], framesOf(bed, i), { plans: (p) => (plans = p) });
    expect(ContractLocomotion.parse(c.locomotion)).toBeTruthy();
    const plan = plans!.plans[c.cast]!;
    c.locomotion.frames.forEach((e) => expect(e.pace ?? 0).toBeCloseTo(sampleAt(plan, e.f / bed.format.fps, 'identity').pace ?? 0, 6));
    expect(c.locomotion.frames.some((e) => e.pace === 1)).toBe(true);
    expect(c.locomotion.frames.some((e) => e.pace === undefined && e.speed > 1)).toBe(true);
  });

  it('Blender runs with the arms, elbows, lean and hands of the Three.js rig', () => {
    const py = fs.readFileSync(path.join(PY_DIR, 'locomotion.py'), 'utf8');
    const table = /^RUN_UPPER = (\{.*\})$/m.exec(py)![1];
    expect(JSON.parse(table.replaceAll("'", '"'))).toEqual(RUN_UPPER);
    expect(runClip(0, 0).r.chest[1]).toBeCloseTo((RUN_UPPER.chest * Math.PI) / 180, 9);
  });

  it('Blender turns the chest of a walk and of a run with the arms, as the Three.js rig, and not with the pelvis', () => {
    // regression: 0.6 times the turn of the pelvis in Blender, which comes an eighth of a cycle after the arms in a walk, against a turn of its
    // own in Three.js, where the trunk takes the turn of the pelvis back first (applyPlanPose): the wrists were 41 mm apart in a walk
    const py = fs.readFileSync(path.join(PY_DIR, 'locomotion.py'), 'utf8');
    expect(py).toMatch(/chest = \(walk \* WALK_UPPER\['chest'\] \* min\(1\.0, vn\) \+ pace \* RUN_UPPER\['chest'\]\) \* math\.cos\(math\.pi \* gp\)/);
    expect(py).toMatch(/'spine04', \(0, 0, 1\), -yaw\)/);
    expect(py).toMatch(/'spine02', \(0, 0, 1\), chest\)/);
    const deg = 180 / Math.PI;
    for (const [speed, share] of [
      [0, 0],
      [WALK_UPPER.speed / 2, 0.5],
      [WALK_UPPER.speed, 1],
      [2, 1],
    ]) {
      expect(planWalkClip(0, speed, 0).r.chest[1] * deg).toBeCloseTo(WALK_UPPER.chest * share, 6); // the right arm in front
      expect(planWalkClip(0.5, speed, 0).r.chest[1] * deg).toBeCloseTo(-WALK_UPPER.chest * share, 6);
    }
  });

  it('Blender walks with the arms of the Three.js rig', () => {
    // regression: 17 degrees of swing and an elbow of 28 to 52 degrees by the speed of the shot in Blender, against 17 and 14 to 30
    // by the speed in m/s in Three.js: the front forearm hung up to 28 degrees further forward in Cycles
    const py = fs.readFileSync(path.join(PY_DIR, 'locomotion.py'), 'utf8');
    const table = /^WALK_UPPER = (\{.*\})$/m.exec(py)![1];
    expect(JSON.parse(table.replaceAll("'", '"'))).toEqual(WALK_UPPER);
    // the same laws (tests/cycles-locomotion-blender.test.ts holds the drawn joints together): a quarter of the swing and
    // the elbow of `still` at a standstill, all of them at the table's speed
    expect(py).toMatch(/speed \/ WALK_UPPER\['speed'\]/);
    expect(py).toMatch(/WALK_UPPER\['arm'\] \* \(0\.25 \+ 0\.75 \* vn\)/);
    const deg = 180 / Math.PI;
    const atStrike = planWalkClip(0, WALK_UPPER.speed, 0).r; // the left heel lands: the left arm is at the back, the right one in front
    expect([atStrike.elbowL[0], atStrike.elbowR[0]].map((x) => -x * deg)).toEqual(WALK_UPPER.elbow.map((x) => expect.closeTo(x, 6)));
    expect(((atStrike.shoulderL[0] - atStrike.shoulderR[0]) / 2) * deg).toBeCloseTo(WALK_UPPER.arm, 6);
    const still = planWalkClip(0, 0, 0).r;
    expect(-still.elbowR[0] * deg).toBeCloseTo(WALK_UPPER.still, 6);
  });

  it('legs.py measures the heel pivot at the plan heel-strike pitch and bends toes to the plan toe limit', () => {
    const py = fs.readFileSync(path.join(PY_DIR, 'legs.py'), 'utf8');
    expect(Number(/^HS_DEG = ([\d.]+)/m.exec(py)![1])).toBe(PLAN_WALK.heelStrike);
    expect(Number(/^TOE_LIMIT_DEG = ([\d.]+)/m.exec(py)![1])).toBe(PLAN_WALK.toeLimit);
    // render_contract.py reads contract major 2
    expect(fs.readFileSync(path.join(PY_DIR, 'render_contract.py'), 'utf8')).toMatch(/^CONTRACT_MAJOR = 2$/m);
  });
});

describe('the identity drawer uses the measured foot', () => {
  const file = loadMeasurements();
  it('gives the plan the identity record foot and rest leg; the plan marks it measured', () => {
    const { spec, shotIndex } = labShot([{ clip: 'walk', start: 0.3, path: [[1.6, 0, 2.8]] }]);
    const shot = spec.shots[shotIndex];
    const def = castCharacter(spec, shot.characters[0].cast)!;
    const rec = file.characters[def.id].metres;
    expect(measuredLegFor(def)).toMatchObject({ hipHeight: rec.restLeg!.hipHeight, thigh: rec.restLeg!.thigh, shin: rec.restLeg!.shin, ankleHeight: rec.foot!.ankleSole });
    const [c] = resolveCharacters(spec, shot, 4);
    expect(c.locomotion.geometry.foot.source).toBe('measured');
    expect(c.locomotion.geometry.foot.mtp).toEqual(rec.foot!.mtp);
    expect(c.locomotion.geometry.leg.thigh).toBe(rec.restLeg!.thigh);
  });

  it('every cinematic identity record carries the rest-pose foot and leg', () => {
    for (const [id, rec] of Object.entries(file.characters)) {
      expect(rec.metres.foot, id).toBeDefined();
      expect(rec.metres.restLeg, id).toBeDefined();
    }
  });

  it('gives a record of another identity hash, and a character without a cinematic build, no measurement', () => {
    const { spec, shotIndex } = labShot([{ clip: 'idle', start: 0 }]);
    const def = castCharacter(spec, spec.shots[shotIndex].characters[0].cast)!;
    const stale: MeasurementsFile = clone(file);
    stale.characters[def.id].identityHash = '0000000000000000';
    expect(measuredLegFor(def, stale)).toBeNull();
    expect(measuredLegFor({ ...def, gait: def.gait + 0.01 })).toBeNull();
    expect(measuredLegFor(Object.values(characters).find((d) => !d.cinematic)!)).toBeNull();
  });
});

describe('cyclesFootContact: the drawn feet against the plan', () => {
  type V = [number, number, number];
  type Foot = FootContactSample['feet']['L'];
  /** Change both feet of a sample. */
  const legs = (s: FootContactSample, change: (f: Foot) => Partial<Foot>): FootContactSample => ({ ...s, feet: { L: { ...s.feet.L, ...change(s.feet.L) }, R: { ...s.feet.R, ...change(s.feet.R) } } });
  /** What a sample has of the drawn boot, moved by `by`. */
  const picture = (f: Foot, by: (p: V, f: Foot) => V = (p) => p): Partial<Foot> => {
    const m = (p: V): V => by(p, f);
    const { regionMin: r, sole: s } = f;
    const sole = { heel: s!.heel.map(m), foot: s!.foot.map(m), toe: s!.toe.map(m) };
    return { regionMin: { heel: m(r.heel!), ball: m(r.ball!), toe: m(r.toe!) }, meshMin: m(f.meshMin!), sole, edges: { medial: sole.toe[0], lateral: sole.toe[1] }, outline: f.outline?.map(m) };
  };
  /** The boots moved over a skeleton that stays on the plan. */
  const boots = (s: FootContactSample, by: (p: V, f: Foot) => V): FootContactSample => legs(s, (f) => picture(f, by));

  /** Feet "drawn" exactly on the plan's points, with the given per-frame offset of the left foot. */
  function drawn(slide: (f: number) => number): { raw: Record<string, FootContactSample[]>; plans: ShotPlans; fps: number; env: string } {
    const { spec, shotIndex } = labShot([{ clip: 'walk', start: 0.3, path: [[1.6, 0, 2.8]], speed: 1.2 }]);
    const shot = spec.shots[shotIndex];
    const plans = planShot(spec, shotIndex);
    const cast = shot.characters[0].cast;
    const plan = plans.plans[cast];
    const fps = spec.format.fps;
    const out: FootContactSample[] = [];
    for (let f = 0; f < framesOf(spec, shotIndex); f++) {
      const t = f / fps;
      // the whole planned body, hips and knees included: the metric compares every channel's frame step with the plan's
      const s = plannedSample(plan, t, f, 'identity', 'cycles');
      const l = s.feet.L;
      const mv = <P extends [number, number, number] | null>(v: P): P => (v && ([v[0] + slide(f), v[1], v[2]] as P)) as P;
      const region = { heel: mv(l.regionMin.heel), ball: mv(l.regionMin.ball), toe: mv(l.regionMin.toe) };
      const joints = { ...l.joints, ankle: mv(l.joints.ankle), toe: mv(l.joints.toe) };
      const sole = l.sole && { heel: l.sole.heel.map(mv), foot: l.sole.foot.map(mv), toe: l.sole.toe.map(mv) };
      const edges = l.edges && { medial: mv(l.edges.medial), lateral: mv(l.edges.lateral) };
      const L = { ...l, heel: mv(l.heel), ball: mv(l.ball), tip: mv(l.tip), ankle: mv(l.ankle), regionMin: region, meshMin: mv(l.meshMin), joints, sole, edges };
      out.push({ ...s, feet: { L, R: s.feet.R } });
    }
    return { raw: { [cast]: out }, plans, fps, env: shot.environment.template };
  }

  it('passes the P0 limits for feet drawn on the plan', () => {
    const d = drawn(() => 0);
    const r = cyclesFootContact(d.raw, d.plans, d.env, d.fps, d.raw[Object.keys(d.raw)[0]].length);
    expect(r.ikError.max).toBeLessThan(1e-6);
    // the measured foot is no ideal plate: as the heel starts to lift, the foot segment's low point dips 0.24 mm under the
    // floor ahead of the bend line, and the tread vertex nearest to the heel pivot is 3 mm in front of it, so the heel roll
    // moves it by half a millimetre. The measurement reports exactly what the plan draws, and nothing more
    expect(r.drift.worst?.point).toBe('heel (drawn heel:1)');
    expect(r.drift.max).toBeLessThan(0.6);
    const drawnLow = Math.min(...Object.values(d.raw).flatMap((list) => list.flatMap((s) => [s.feet.L.meshMin![1], s.feet.R.meshMin![1]])));
    expect(r.penetration.max).toBeCloseTo(-drawnLow * 1000, 6);
    expect(r.penetration.max).toBeLessThan(0.3);
    expect(r.discontinuities).toEqual([]);
    expect(r.pass).toBe(true);
    expect(Object.keys(contactSchedule(d.plans.plans[Object.keys(d.plans.plans)[0]]).windows).length).toBeGreaterThan(0);
  });

  it('takes a knee that turns with its foot, while the body turns over it, for smooth, and finds its pop', () => {
    // as both renderers draw a leg (legs.py, runtime/legs.ts): the knee points along the sole, `out` degrees outwards; the
    // toe joint of a built body is about 15 mm beside the axis of its foot, so the line from the ankle to it turns at heel-off
    const knees = (actions: unknown[], out: number, pop = 0, longer = 0, beside = 0) => {
      const { spec, shotIndex } = labShot(actions);
      const plans = planShot(spec, shotIndex);
      const { cast } = spec.shots[shotIndex].characters[0];
      const plan = plans.plans[cast];
      const { thigh, shin } = plan.drawers.identity.leg;
      const { fps } = spec.format;
      const frames = framesOf(spec, shotIndex);
      const drawn = Array.from({ length: frames }, (_, f): FootContactSample => {
        const s = plannedSample(plan, f / fps, f, 'identity', 'cycles');
        const { feet } = sampleAt(plan, f / fps, 'identity');
        const leg = (side: 'L' | 'R') => {
          const j = { ...s.feet[side].joints, hip: add3(s.feet[side].joints.hip, [0.8 * beside, -0.6 * beside, 0]) };
          const { quat } = feet[side].sole;
          const along = qRotate(quat, [0, 0, 1]);
          const aside = qRotate(quat, [side === 'L' ? 0.015 : -0.015, 0, 0]);
          const turned = ((side === 'L' ? 1 : -1) * (out + (f > 30 ? pop : 0)) * Math.PI) / 180;
          const knee = kneeOf(j.hip, j.ankle, Math.atan2(along[0], along[2]) + turned, thigh, shin);
          if (longer) knee[1] += longer; // (the thigh shorter and the shin longer)
          return { ...s.feet[side], joints: { ...j, knee, toe: add3(j.toe, aside) } };
        };
        return { ...s, feet: { L: leg('L'), R: leg('R') } };
      });
      const r = cyclesFootContact({ [cast]: drawn }, plans, spec.shots[shotIndex].environment.template, fps, frames);
      return { pops: r.discontinuities.map((d) => `${d.channel} ${d.jump.toFixed(1)} mm at ${d.t1.toFixed(2)} s`), unmeasured: r.unmeasured, pass: r.pass };
    };
    const corner = [
      {
        clip: 'walk',
        start: 0.3,
        speed: 1.1,
        path: [
          [1.6, 0, 1.2],
          [3.2, 0, 1.2],
        ],
      },
    ];
    const turn = [{ clip: 'turn', start: 0.3, target: [-2, 1.5, -3] }];
    // a straight walk whose pelvis moves aside for an action
    const point = [
      { clip: 'walk', start: 0.3, speed: 1.25, path: [[1.6, 0, 3]] },
      { clip: 'point', start: 1, end: 2.8, target: [4.2, 1.2, 4.5] },
    ];
    for (const actions of [corner, turn, point]) for (const out of [0, 10]) expect(knees(actions, out).pops).toEqual([]);
    expect(knees(corner, 10, 5).pops.length).toBeGreaterThan(0);
    expect(knees(corner, 0)).toEqual({ pops: [], unmeasured: [], pass: true });
    // regressions: a knee that is wrong in every frame was its own reference; and one that points where the knees of this
    // body stand at rest, 9.5 degrees inwards, was accepted: Blender drew it there, up to 65 mm beside the plan
    for (const out of [-9.5, 40, 90, 180, -90]) {
      const r = knees(corner, out);
      expect(r.pops, `${out}`).toEqual([]);
      expect(r.unmeasured, `${out}`).toEqual(
        ['L', 'R'].map((s) => expect.stringMatching(new RegExp(`\\.${s}: not the knee of the plan \\(-?${Math.abs(out) === 9.5 ? '(9|10)' : Math.abs(out)}° outwards of the foot\\)`))),
      );
      expect(r.pass, `${out}`).toBe(false);
    }
    // and so were its bones: a shin that is 20 mm too long in every frame
    const long = knees(turn, 0, 0, 0.02);
    expect(long.pops).toEqual([]);
    expect(long.unmeasured.join()).toMatch(/L: not the shin of the measured leg \(\+\d+\.\d mm\)/);
    expect(long.pass).toBe(false);
    // and so was the body over them: a pelvis 30 mm beside its plan (and lower: straight legs reach no hip that is only beside
    // it), on legs that are whole and feet that stand right
    const aside = knees(corner, 0, 0, 0, 0.03);
    expect(aside.pops).toEqual([]);
    expect(aside.unmeasured).toEqual(['L', 'R'].map((s) => expect.stringMatching(new RegExp(`\\.${s}: not the hip of the plan \\(30\\.0 mm off\\)`))));
    expect(aside.pass).toBe(false);
  });

  /**
   * Regression: up to metrics 2.3.0 a boot was known by its own path, and one that is wrong in every frame passed. The feet
   * of the plan on the measured body of the operator, each picture wrong from the first frame to the last.
   */
  it.each<[string, (s: FootContactSample, at: (f: number) => FootContactSample) => FootContactSample]>([
    ['the boots 60 mm beside the leg', (s) => boots(s, (p) => add3(p, [0.06, 0, 0]))],
    ['the boots 200 mm beside the leg', (s) => boots(s, (p) => add3(p, [0.2, 0, 0]))],
    [
      'the boots turned by 3 degrees',
      (s) => boots(s, (p, f) => add3(f.ankle, qRotate([0, Math.sin(Math.PI / 120), 0, Math.cos(Math.PI / 120)], [p[0] - f.ankle[0], p[1] - f.ankle[1], p[2] - f.ankle[2]]))),
    ],
    ['the boots a tenth too large', (s) => boots(s, (p, f) => [f.ankle[0] + 1.1 * (p[0] - f.ankle[0]), p[1], f.ankle[2] + 1.1 * (p[2] - f.ankle[2])])],
    // the walk goes along +z: the mirror image of a boot has its sides, not its ends, the wrong way round
    ['mirrored boots', (s) => boots(s, (p, f) => [2 * f.ankle[0] - p[0], p[1], p[2]])],
    ['the left boot on the right leg and the right one on the left', (s) => ({ ...s, feet: { L: { ...s.feet.L, ...picture(s.feet.R) }, R: { ...s.feet.R, ...picture(s.feet.L) } } })],
    ['the boots frozen where they stood', (s, at) => ({ ...s, feet: { L: { ...s.feet.L, ...picture(at(0).feet.L) }, R: { ...s.feet.R, ...picture(at(0).feet.R) } } })],
    ['the boots a frame late', (s, at) => ({ ...s, feet: { L: { ...s.feet.L, ...picture(at(s.frame - 1).feet.L) }, R: { ...s.feet.R, ...picture(at(s.frame - 1).feet.R) } } })],
    ['the whole body a frame late', (s, at) => ({ ...at(s.frame - 1), frame: s.frame, t: s.t })],
    ['the whole body two frames late', (s, at) => ({ ...at(s.frame - 2), frame: s.frame, t: s.t })],
    ['the ankles 10 mm off over soles that stand right', (s) => legs(s, (f) => ({ ankle: add3(f.ankle, [0, 0.01, 0]), joints: { ...f.joints, ankle: add3(f.ankle, [0, 0.01, 0]) } }))],
    ['one boot missing', (s) => ({ ...s, feet: { ...s.feet, R: { ...s.feet.R, sole: null, edges: null, meshMin: null, regionMin: { heel: null, ball: null, toe: null } } } })],
  ])('%s', (_what, wrong) => {
    const { raw, plans, fps, env } = drawn(() => 0);
    const [[cast, list]] = Object.entries(raw);
    const at = (f: number) => list[Math.max(0, f)];
    const r = cyclesFootContact({ [cast]: list.map((s) => wrong(s, at)) }, plans, env, fps, list.length);
    expect(r.pass).toBe(false);
    if (_what === 'one boot missing') expect(r.unmeasured.join()).toMatch(/R: no drawn vertices of the heel/);
    else expect(r.ikError.max).toBeGreaterThan(5);
  });

  it('the boots of another character: every pair of measured bodies whose soles differ by more than the limit', () => {
    const { raw, plans, fps, env } = drawn(() => 0);
    const [[cast, list]] = Object.entries(raw);
    const plan = plans.plans[cast];
    const { characters: own, generated } = loadMeasurements();
    const passes: string[] = [];
    for (const [id, c] of [...Object.entries(own), ...Object.entries(generated)]) {
      const { foot, sole } = c.metres;
      const other = { ...plan, drawers: { ...plan.drawers, identity: { ...plan.drawers.identity, foot: { ...plan.drawers.identity.foot, ankle: foot!.ankleSole, sole } } } };
      const r = cyclesFootContact({ [cast]: list.map((s) => ({ ...s, feet: plannedSample(other, s.t, s.frame, 'identity', 'cycles').feet })) }, plans, env, fps, list.length);
      const groups = ['heel', 'foot', 'toe'] as const;
      const mine = plan.drawers.identity.foot.sole!;
      const apart =
        Math.max(...(['L', 'R'] as const).flatMap((s) => groups.flatMap((g) => sole![s][g].map((p, i) => Math.hypot(p[0] - mine[s][g][i][0], p[1] - mine[s][g][i][1], p[2] - mine[s][g][i][2]))))) *
        1000;
      expect(r.ikError.max, id).toBeGreaterThan(apart - 0.01);
      if (r.pass) passes.push(id);
    }
    // a boot of nearly the same size is inside the limit of 5 mm; the researcher's and the wider ones are not
    expect(passes).toContain('operator-ops11');
    expect(passes).not.toContain('researcher-hb04');
  });

  it("feet outside the set's floor are not measured: no height there, not height 0", () => {
    const { raw, plans, fps, env } = drawn(() => 0);
    const [[cast, list]] = Object.entries(raw);
    const away = (p: V): V => [p[0] + 500, p[1], p[2]];
    const r = cyclesFootContact({ [cast]: list.map((s) => legs(boots(s, away), (f) => ({ heel: away(f.heel), ball: away(f.ball), tip: away(f.tip) }))) }, plans, env, fps, list.length);
    expect(r.unmeasured).toContainEqual(expect.stringMatching(/\.L: outside the set's floor in frames 0–/));
    expect(r.penetration.n).toBe(0);
    expect(r.pass).toBe(false);
  });

  it('fails a foot that slides 1 mm per frame (drift, IK error and lock loss reported)', () => {
    const d = drawn((f) => f * 0.001);
    const r = cyclesFootContact(d.raw, d.plans, d.env, d.fps, d.raw[Object.keys(d.raw)[0]].length);
    expect(r.pass).toBe(false);
    expect(r.drift.max).toBeGreaterThan(5);
    expect(r.ikError.max).toBeGreaterThan(5);
  });
});

describe('scene contract 2.0.0 readers', () => {
  it('the character plan reads the root of each whole frame from the locomotion block', () => {
    const { spec, shotIndex } = labShot([{ clip: 'walk', start: 0.3, path: [[1.6, 0, 2.8]] }]);
    const [c] = resolveCharacters(spec, spec.shots[shotIndex], 5, { samplesPerFrame: 2 });
    const track = contractRootTrack(c);
    expect(track.map((t) => t.frame)).toEqual([0, 1, 2, 3, 4]);
    expect(track[3].position).toEqual(c.locomotion.frames[6].root);
  });

  it('SceneContract.parse accepts a 2.0.0 contract and refuses one with a 1.x track', () => {
    const { spec, shotIndex } = labShot([{ clip: 'idle', start: 0 }]);
    const shot = spec.shots[shotIndex];
    const characters = resolveCharacters(spec, shot, 2);
    const base = {
      contractVersion: SCENE_CONTRACT_VERSION,
      project: spec.id,
      shot: shot.id,
      fps: spec.format.fps,
      frames: 2,
      width: 108,
      height: 192,
      environment: { template: shot.environment.template, params: {}, setFile: 'set.glb', setSha256: 'none', setFrame: 0, space: 'interior' },
      lighting: { preset: shot.lighting.preset },
      samples: [0, 1].map((frame) => ({
        frame,
        camera: { position: [0, 1.6, 4], quaternion: [0, 0, 0, 1], fovDeg: 40, near: 0.05, far: 100, focus: 4, fStop: 8 },
        lights: [],
        exposure: 1,
        background: [0, 0, 0],
        fogDensity: 0,
      })),
      profile: profileFor(loadRenderConfig(), 'draft'),
      device: 'cpu',
      seed: 1,
    };
    expect(() => SceneContract.parse({ ...base, characters })).not.toThrow();
    const legacy = characters.map(({ locomotion: _l, ...rest }) => ({ ...rest, track: [{ frame: 0, position: [0, 0, 0], heading: 0, walking: false, speed: 0 }] }));
    expect(() => SceneContract.parse({ ...base, characters: legacy })).toThrow();
  });

  it('locomotionFrames rounds to 1e-7 and never writes a negative zero', () => {
    const { spec, shotIndex } = labShot([{ clip: 'idle', start: 0 }]);
    const plan = planShot(spec, shotIndex).plans[spec.shots[shotIndex].characters[0].cast];
    const [e] = locomotionFrames(plan, 1, spec.format.fps);
    expect(JSON.stringify(e)).not.toMatch(/-0[,\]}]/);
    for (const v of e.root) expect(Math.abs(v * 1e7 - Math.round(v * 1e7))).toBeLessThan(1e-6);
  });
});
