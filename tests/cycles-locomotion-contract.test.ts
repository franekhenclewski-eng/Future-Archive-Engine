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
import { ACTION_BLEND } from '../src/engines/character/gait/params.js';
import { add3, qRotate } from '../src/engines/character/gait/frame.js';
import { kneeOf, plannedSample, type FootContactSample } from '../src/engines/character/contact-metrics.js';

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
    expect(SCENE_CONTRACT_VERSION).toBe('2.0.0');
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

  it('refuses a production pinned to legacy locomotion (ARCHIVE 001)', () => {
    const spec = load('projects', 'archive-001-the-last-signal');
    const shot = spec.shots.find((s) => s.characters.length)!;
    expect(cyclesBlockers(spec, shot)).toContain(`${spec.id}: pinned to legacy locomotion; Cycles draws locomotion 2 only`);
    expect(() => resolveCharacters(spec, shot, 3)).toThrow(UnsupportedShotError);
    expect(planShot(spec, spec.shots.indexOf(shot)).mode).toBe('legacy');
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
    expect(r.drift.max).toBeLessThan(1e-6);
    // the measured foot is no ideal plate: as the heel starts to lift, the foot segment's low point dips 0.24 mm under the
    // floor ahead of the bend line. The measurement reports exactly what the plan draws, and nothing more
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
    const knees = (actions: unknown[], out: number, pop = 0) => {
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
          const { joints: j } = s.feet[side];
          const { quat } = feet[side].sole;
          const along = qRotate(quat, [0, 0, 1]);
          const aside = qRotate(quat, [side === 'L' ? 0.015 : -0.015, 0, 0]);
          const turned = ((side === 'L' ? 1 : -1) * (out + (f > 30 ? pop : 0)) * Math.PI) / 180;
          const knee = kneeOf(j.hip, j.ankle, thigh, shin, Math.atan2(along[0], along[2]) + turned);
          return { ...s.feet[side], joints: { ...j, knee, toe: add3(j.toe, aside) } };
        };
        return { ...s, feet: { L: leg('L'), R: leg('R') } };
      });
      return cyclesFootContact({ [cast]: drawn }, plans, spec.shots[shotIndex].environment.template, fps, frames).discontinuities.map(
        (d) => `${d.channel} ${d.jump.toFixed(1)} mm at ${d.t1.toFixed(2)} s`,
      );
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
    for (const actions of [corner, turn, point]) for (const out of [0, 10]) expect(knees(actions, out)).toEqual([]);
    expect(knees(corner, 10, 5).length).toBeGreaterThan(0);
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
