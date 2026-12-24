/**
 * Stage III Part II (global stage 4) — foot contact and ground anchoring (internal Stage 2 handover P02 and P10;
 * internal Stage 2 is global stage 3).
 *
 * The two ragdoll worlds in tests/fixtures/physics are the pose-holding ragdolls of the generated characters
 * e2e-01-standard and e2e-03-senior-petite, written by `npm run physics -- feet <body dir> --dump-world`. They
 * reproduce the original defects without Blender: the first fails P02 (feet sink past 5 mm), the second fails P10
 * (feet creep past 10 mm). The thresholds are those of Part I and are asserted here so they cannot move silently.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FOOT_STATES,
  FootContactSchema,
  LOADED_FEET,
  QC_THRESHOLDS,
  classifyFeet,
  footAnchorComparison,
  footChecks,
  footStepCase,
  loadedFeetWorld,
  parseWorld,
  physicalQc,
  plantedIntervals,
  simulate,
  standingTrack,
  withFootAnchors,
  type FootTrackSample,
  type FootTracks,
  type PhysicsWorldInput,
} from '../src/engines/physics/index.js';
import { GAITS, footSoles, neutralStance, partDrift, planFootsteps, ragdollWalk, stanceParams, synthesizeLocomotion } from '../src/engines/motion/index.js';
import { fixtureSkeleton } from './motion-fixture.js';

const fixture = (id: string): PhysicsWorldInput => JSON.parse(fs.readFileSync(`tests/fixtures/physics/ragdoll-hold-${id}.json`, 'utf8'));
const FEET = { L: 'foot.L', R: 'foot.R', ground: 'ground' };
const mm = (s: string) => Number(/(-?[\d.]+) mm/.exec(s)![1]);

describe('thresholds', () => {
  it('are those of Part I', () => {
    expect(QC_THRESHOLDS.restingPenetration).toBe(0.005);
    expect(QC_THRESHOLDS.transientPenetration).toBe(0.02);
    expect(QC_THRESHOLDS.footSlide).toBe(0.01);
  });
});

describe('foot state detection', () => {
  const track = (f: (t: number) => Partial<FootTrackSample>, durationS = 1): FootTrackSample[] => standingTrack(durationS).map((s) => ({ ...s, ...f(s.t) }));

  it('knows six states', () => {
    expect(FOOT_STATES).toEqual(['planted', 'walking', 'running', 'lifting', 'sliding', 'passive']);
  });

  it('a still, loaded foot on the ground is planted after the plant time, not before', () => {
    const s = classifyFeet({ L: standingTrack(1), R: standingTrack(1) });
    expect(s.L[0].state).not.toBe('planted');
    expect(s.L[s.L.length - 1].state).toBe('planted');
    const first = s.L.find((x) => x.state === 'planted')!;
    expect(first.t).toBeGreaterThanOrEqual(0.05 - 1e-9);
    expect(first.t).toBeLessThan(0.06);
    expect(first.ground).toEqual({ heightM: 0, normal: [0, 1, 0] });
  });

  it('a touching foot without load is passive contact, never an anchor', () => {
    const s = classifyFeet({ L: track(() => ({ loadFraction: 0.01 })), R: standingTrack(1) });
    expect(new Set(s.L.map((x) => x.state))).toEqual(new Set(['passive']));
    expect(plantedIntervals(s).filter((i) => i.foot === 'L')).toEqual([]);
  });

  it('a touching foot that moves along the ground is sliding', () => {
    const s = classifyFeet({ L: track((t) => ({ position: [0.2 * t, 0] })), R: standingTrack(1) });
    expect(s.L[s.L.length - 1].state).toBe('sliding');
    expect(plantedIntervals(s).filter((i) => i.foot === 'L')).toEqual([]);
  });

  it('a foot pushed past friction is sliding even when it is slow', () => {
    const s = classifyFeet({ L: track(() => ({ tangentialRatio: 1.1 })), R: standingTrack(1) });
    expect(s.L[s.L.length - 1].state).toBe('sliding');
    expect(s.L[s.L.length - 1].confidence).toBe(1);
  });

  it('a rising foot is lifting; in the air with the other foot down it is walking, with both up running', () => {
    const up = (t: number) => ({ heightM: t < 0.3 ? 0 : Math.min(0.08, (t - 0.3) * 0.4), loadFraction: t < 0.3 ? 0.5 : 0 });
    const walk = classifyFeet({ L: track(up), R: standingTrack(1) });
    expect(walk.L.find((x) => x.t > 0.31)!.state).toBe('lifting');
    expect(walk.L[walk.L.length - 1].state).toBe('walking');
    const run = classifyFeet({ L: track(up), R: track(up) });
    expect(run.L[run.L.length - 1].state).toBe('running');
    expect(run.R[run.R.length - 1].state).toBe('running');
  });

  it('confidence is lower when load is unknown and had to be assumed', () => {
    const known = classifyFeet({ L: standingTrack(1), R: standingTrack(1) });
    const blind = classifyFeet({ L: standingTrack(1).map(({ loadFraction: _l, ...s }) => s), R: standingTrack(1) });
    expect(blind.L[blind.L.length - 1].state).toBe('planted');
    expect(blind.L[blind.L.length - 1].confidence).toBeLessThan(known.L[known.L.length - 1].confidence);
  });

  it('planted intervals end where the foot stops being planted and start again where it lands', () => {
    const { tracks } = footStepCase();
    const iv = plantedIntervals(classifyFeet(tracks));
    const left = iv.filter((i) => i.foot === 'L');
    expect(left).toHaveLength(2);
    expect(left[0].untilS).toBeGreaterThan(0.99);
    expect(left[0].untilS).toBeLessThan(1.03);
    expect(left[1].fromS).toBeGreaterThan(1.6);
    expect(left[1].untilS).toBeUndefined();
    expect(iv.filter((i) => i.foot === 'R')).toHaveLength(1);
  });

  it('the contract has defaults for detection, anchor, release and ground', () => {
    const c = FootContactSchema.parse({});
    expect(c.detection).toEqual({ contactHeightM: 0.005, plantSpeedMS: 0.02, plantTimeS: 0.05, minLoadFraction: 0.05 });
    expect(c.anchor).toMatchObject({ enabled: true, points: 'heel-ball' });
    expect(c.release.liftSpeedMS).toBe(0.05);
    expect(c.ground).toEqual({ type: 'plane', heightM: 0 });
  });
});

describe('anchors in a world', () => {
  const world = loadedFeetWorld();
  const iv = plantedIntervals(classifyFeet({ L: standingTrack(2), R: standingTrack(2) }));

  it('are windowed spherical joints made where the foot is, two per planted foot, with contact left on', () => {
    const w = withFootAnchors(world, LOADED_FEET, iv);
    const anchors = (w.joints ?? []).filter((j) => j.window);
    expect(anchors).toHaveLength(4);
    for (const j of anchors) {
      expect(j.type).toBe('spherical');
      expect(j.bodyA).toBe('ground');
      expect(j.window).toMatchObject({ attach: 'at-activation', snapY: 0 });
      expect(j.collideConnected).toBe(true);
    }
    expect(() => parseWorld(w)).not.toThrow();
    // the given world is not changed
    expect((world.joints ?? []).filter((j) => j.window)).toHaveLength(0);
  });

  it('one point per foot when asked, none when disabled or when nothing is planted', () => {
    expect((withFootAnchors(world, LOADED_FEET, iv, { anchor: { points: 'centre' } }).joints ?? []).filter((j) => j.window)).toHaveLength(2);
    expect(withFootAnchors(world, LOADED_FEET, iv, { anchor: { enabled: false } })).toBe(world);
    expect(withFootAnchors(world, LOADED_FEET, [])).toBe(world);
  });

  it('a windowed joint must be fixed or spherical, without a motor, and end after it starts', () => {
    const j = (extra: object) => ({ ...world, joints: [...(world.joints ?? []), { id: 'w', bodyA: 'ground', bodyB: 'foot.L', anchor: [0.12, 0, 0], ...extra }] });
    expect(() => parseWorld(j({ type: 'spherical', window: { fromS: 0.5, untilS: 1 } }) as PhysicsWorldInput)).not.toThrow();
    expect(() => parseWorld(j({ type: 'revolute', axis: [1, 0, 0], window: { fromS: 0.5 } }) as PhysicsWorldInput)).toThrow(/only fixed and spherical/);
    expect(() => parseWorld(j({ type: 'spherical', window: { fromS: 1, untilS: 0.5 } }) as PhysicsWorldInput)).toThrow(/ends before it starts/);
  });
});

describe('why a standing character sinks, and that the anchors stop it', () => {
  it('a light foot under a heavy load sinks and creeps; the same load on a heavy foot does not', async () => {
    const light = await footAnchorComparison(loadedFeetWorld({ footMassKg: 0.9, loadKg: 32 }), LOADED_FEET);
    const heavy = await footAnchorComparison(loadedFeetWorld({ footMassKg: 8, loadKg: 32 }), LOADED_FEET);
    const sink = (c: typeof light) => Math.max(...c.original.feet.map((f) => f.finalPenetrationM));
    // 0.9 kg feet sink about 2.5 mm, 8 kg feet under the same 32 kg about 0.5 mm: the contact gives way with the
    // mass of the body that touches, not with the load it carries
    expect(sink(light)).toBeGreaterThan(0.002);
    expect(sink(heavy)).toBeLessThan(0.0006);
    expect(sink(light)).toBeGreaterThan(4 * sink(heavy));
    expect(light.original.p10.status).toBe('fail');
    expect(heavy.original.p10.status).toBe('pass');
    // anchored: the light foot neither sinks nor creeps, and nothing else fails
    expect(Math.max(...light.anchored.feet.map((f) => f.finalPenetrationM))).toBeLessThan(0.0001);
    expect(Math.max(...light.anchored.feet.map((f) => f.maxDriftM))).toBeLessThan(0.0005);
    expect(light.anchored.p10.status).toBe('pass');
    expect(light.anchored.failed).toEqual([]);
  }, 120_000);
});

describe('internal Stage 2 handover regressions on the generated characters', () => {
  it('P02: e2e-01-standard sinks past 5 mm as handed over, and stays above ground when anchored', async () => {
    const c = await footAnchorComparison(fixture('e2e-01-standard'), FEET);
    // the original defect
    expect(c.original.p02.status).toBe('fail');
    expect(mm(c.original.p02.measured)).toBeGreaterThan(5);
    // with anchors, against the same threshold
    expect(c.anchored.p02.status).toBe('pass');
    expect(mm(c.anchored.p02.measured)).toBeLessThan(1);
    expect(c.anchored.p10.status).toBe('pass');
    expect(c.anchored.failed).toEqual([]);
    expect(c.anchored.anchors).toBe(4);
    expect(c.original.p02.threshold).toBe(c.anchored.p02.threshold);
  }, 240_000);

  it('P10: e2e-03-senior-petite creeps past 10 mm as handed over, and holds when anchored', async () => {
    const c = await footAnchorComparison(fixture('e2e-03-senior-petite'), FEET);
    expect(c.original.p10.status).toBe('fail');
    expect(mm(c.original.p10.measured)).toBeGreaterThan(10);
    expect(Math.max(...c.original.feet.map((f) => f.driftRateMS))).toBeGreaterThan(0.002); // 2 mm/s and more
    expect(c.anchored.p10.status).toBe('pass');
    expect(mm(c.anchored.p10.measured)).toBeLessThan(2);
    expect(c.anchored.p02.status).toBe('pass');
    expect(c.anchored.failed).toEqual([]);
    expect(Math.max(...c.anchored.feet.map((f) => Math.abs(f.driftRateMS)))).toBeLessThan(0.0005);
    expect(c.original.p10.threshold).toBe(c.anchored.p10.threshold);
  }, 240_000);
});

describe('release', () => {
  it('a foot the animation lifts is let go, follows its track and is anchored again where it lands', async () => {
    const { world, tracks } = footStepCase();
    const c = await footAnchorComparison(world, LOADED_FEET, { tracks });
    const checks = footChecks(c.world, c.anchored, LOADED_FEET, tracks);
    expect(checks.map((x) => `${x.id}:${x.status}`)).toEqual(['F01:pass', 'F02:pass', 'F03:pass']);
    // the left foot ends a stride ahead, on the ground
    const last = c.anchored.result.samples[c.anchored.result.samples.length - 1].bodies['foot.L'];
    expect(last.p[2]).toBeCloseTo(0.3, 3);
    expect(last.p[1]).toBeCloseTo(0.04, 3);
    // the joints hold while they exist: P04 is measured inside each window only
    const qc = physicalQc(parseWorld(c.world), c.anchored.result, { feet: ['foot.L', 'foot.R'] });
    expect(qc.find((x) => x.id === 'P04')!.status).toBe('pass');
    expect(qc.find((x) => x.id === 'P02')!.status).toBe('pass');
  }, 120_000);

  it('an anchor that is never released holds the foot back, and every check says so', async () => {
    const { world, tracks, never } = footStepCase();
    const stuck = await footAnchorComparison(world, LOADED_FEET, { tracks: never });
    const last = stuck.anchored.result.samples[stuck.anchored.result.samples.length - 1].bodies['foot.L'];
    expect(last.p[2]).toBeLessThan(0.05); // it should be at 0.3 m
    const checks = footChecks(stuck.world, stuck.anchored, LOADED_FEET, tracks);
    expect(checks.find((x) => x.id === 'F03')!.status).toBe('fail');
    expect(stuck.anchored.failed.length).toBeGreaterThan(0);
  }, 120_000);

  it('F03 is not applicable, not passed, when no foot leaves the ground', async () => {
    const world = loadedFeetWorld({ durationS: 0.5 });
    const tracks: FootTracks = { L: standingTrack(0.5), R: standingTrack(0.5) };
    const c = await footAnchorComparison(world, LOADED_FEET, { tracks });
    expect(footChecks(c.world, c.anchored, LOADED_FEET, tracks).find((x) => x.id === 'F03')!.status).toBe('not-applicable');
  }, 60_000);
});

describe('a walk on the ragdoll', () => {
  // until now only a standing ragdoll and a box foot under a moving box had been measured; here the walk of the motion
  // engine moves the pelvis and the legs of the generated body's ragdoll, and the feet, the body above and a part on
  // the belt follow by physics (src/engines/motion/ragdoll-walk.ts)
  it.each([
    ['e2e-01-standard', 0.9],
    ['e2e-01-standard', 2],
    ['e2e-03-senior-petite', 0.9],
  ] as const)(
    '%s, %s m: each foot is anchored while it stands and let go when it steps: F01–F03 and P02 pass, the part stays on',
    async (id, length) => {
      const { skel, ground } = fixtureSkeleton(id);
      const sp = stanceParams(skel, ground);
      const soles = footSoles(skel, ground);
      const stand = neutralStance(skel, sp, { x: 0, y: 0, heading: 0 });
      const plan = planFootsteps(sp, stand.feet, { x: 0, y: -length, heading: 0 }, GAITS.walk);
      const frames = synthesizeLocomotion(skel, sp, plan, soles, { fps: 60, base: stand.pose });
      const w = ragdollWalk(skel, ground, soles, frames, fixture(id), { fps: 60, settleS: 0.25 });
      const c = await footAnchorComparison(w.world, w.feet, { tracks: w.tracks });
      // both feet step, so each is anchored at least twice, and no anchor outlasts its stance: a lift ends the interval
      for (const s of ['L', 'R'] as const) {
        const own = c.intervals.filter((i) => i.foot === s);
        expect(own.length).toBeGreaterThanOrEqual(2);
        for (const step of plan.steps.filter((q) => q.side === s)) expect(own.some((i) => i.fromS < step.land - 0.02 && (i.untilS ?? Infinity) > step.lift + 0.02)).toBe(false);
      }
      const checks = footChecks(c.world, c.anchored, w.feet, w.tracks);
      expect(
        checks.map((x) => `${x.id}:${x.status}`),
        checks.map((x) => x.measured).join(' | '),
      ).toEqual(['F01:pass', 'F02:pass', 'F03:pass']);
      expect(c.anchored.p02.status, c.anchored.p02.measured).toBe('pass');
      // P10 compares with the first stance, so it reads every stride as sliding (docs/physics/FOOT_ANCHORING.md); it is
      // the only failure
      expect(c.anchored.failed).toEqual(['P10']);
      // the acceptance limit of an attachment (src/engines/physics, `validation.maxDriftM`)
      expect(partDrift(w.part, c.anchored.result.samples)).toBeLessThan(0.001);
    },
    300_000,
  );
});

describe('determinism and resume with windowed joints', () => {
  it('two runs agree bit for bit, and a run resumed on either side of a window boundary ends in the same state', async () => {
    const { world, tracks } = footStepCase();
    const anchored = parseWorld(withFootAnchors(world, LOADED_FEET, plantedIntervals(classifyFeet(tracks))));
    const snaps: Array<{ step: number; snapshot: Uint8Array }> = [];
    // 240 Hz: step 120 is 0.5 s (left anchors on), step 312 is 1.3 s (left foot in the air, anchors removed)
    const a = await simulate(anchored, { checkpointSteps: [120, 312], onCheckpoint: (step, snapshot) => snaps.push({ step, snapshot }) });
    const b = await simulate(anchored);
    expect(b.stateHash).toBe(a.stateHash);
    expect(snaps.map((s) => s.step)).toEqual([120, 312]);
    for (const snap of snaps) {
      const c = await simulate(anchored, { resume: snap });
      expect(c.resumedFromStep).toBe(snap.step);
      expect(c.stateHash).toBe(a.stateHash);
    }
  }, 120_000);

  it('the anchors are part of the fingerprint', async () => {
    const world = loadedFeetWorld({ durationS: 0.25 });
    const iv = plantedIntervals(classifyFeet({ L: standingTrack(0.25), R: standingTrack(0.25) }));
    const a = await simulate(parseWorld(world));
    const b = await simulate(parseWorld(withFootAnchors(world, LOADED_FEET, iv)));
    const c = await simulate(parseWorld(withFootAnchors(world, LOADED_FEET, iv, { anchor: { points: 'centre' } })));
    expect(new Set([a.fingerprint, b.fingerprint, c.fingerprint]).size).toBe(3);
  }, 60_000);
});
