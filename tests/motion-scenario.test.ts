// The Part IV reference interaction (src/engines/motion/scenario.ts) end to end on the CC0 fixture rig: walk to a
// table, stop, plant, reach a cup, adapt the hand, grip, lift, carry, place on another surface, release, return to
// neutral — with every position derived from the spec. The same code must pass with the surfaces moved and turned
// and with the other hand, the four kinds of contact must stay distinct, and the run must be deterministic.
import { describe, expect, it } from 'vitest';
import { armsOf, CUP_SPECS, fixtureSkeleton } from './motion-fixture.js';
import { jointBone, skeletonFingerprint, worldTransforms } from '../src/engines/motion/skeleton.js';
import { xApply } from '../src/engines/motion/math.js';
import { CUP_SCENARIO_GENERATOR, cupScenario, referenceCupSpec, type CupScenarioResult, type CupScenarioSpec } from '../src/engines/motion/scenario.js';
import * as locomotion from '../src/engines/motion/locomotion.js';
import { surfaceSdf } from '../src/engines/motion/objects.js';
import { MOTION_TRACK_SCHEMA } from '../src/engines/motion/track.js';
import { cupScenarioConstants, cupScenarioKey, trackHash } from '../src/engines/motion/fingerprint.js';
import { GRASP_ENGINE_VERSION, GRASP_STRATEGIES } from '../src/engines/character/system/grasp.js';

const { skel, ground } = fixtureSkeleton();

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

const runs: Record<string, { spec: CupScenarioSpec; r: CupScenarioResult }> = {};
const run = (name: string, spec: CupScenarioSpec) => (runs[name] ??= { spec, r: cupScenario(skel, ground, spec) });

function checkRun(name: string, spec: CupScenarioSpec) {
  const { r } = run(name, spec);
  expect(r.track.stages.map((s) => s.name)).toEqual(STAGES);
  const failed = r.track.stages.filter((s) => s.status !== 'done').map((s) => `${s.name}: ${s.reason}`);
  expect(failed).toEqual([]);
  expect(r.verdict.ok).toBe(true);
  expect(r.qc.findings).toEqual([]);
  expect(r.recovery?.qc.findings ?? []).toEqual([]);
  // the emptied hand went 10 mm (the reference, the left hand) and 16 mm (moved) deep through the cup it had just set down, on
  // its way back, and its elbow turned 35° in one frame on the way down, with every stage done and no finding
  const arms = armsOf(skel, r, spec.hand);
  expect(arms.inCupMm, arms.inCupAt).toBeLessThanOrEqual(Math.max(1, arms.releasedMm));
  expect(arms.turnDeg, arms.turnAt).toBeLessThanOrEqual(15);
  for (const s of r.track.stages) if (s.frames) expect(s.measures!.armTurnDeg, s.name).toBeLessThanOrEqual(15);
  return r;
}

describe('cup scenario: reference', () => {
  it('passes every stage with no QC finding at all', { timeout: 600_000 }, () => {
    const r = checkRun('reference', referenceCupSpec());
    expect(r.track.schema).toBe(MOTION_TRACK_SCHEMA);
    expect(r.track.generator).toEqual(CUP_SCENARIO_GENERATOR);
  });

  it('keeps the four kinds of contact distinct: attachment ≠ geometric contact, and nothing is called simulated', { timeout: 600_000 }, () => {
    const { r } = run('reference', referenceCupSpec());
    const hold = r.track.contacts.find((c) => c.id === 'hold')!;
    expect(hold.kind).toBe('constrained-attachment');
    const grips = r.track.contacts.filter((c) => c.id.startsWith('grip-'));
    expect(grips.length).toBeGreaterThanOrEqual(3);
    for (const g of grips) expect(g.kind).toBe('geometric-contact');
    expect(r.track.contacts.some((c) => (c.kind as string) === 'physically-simulated')).toBe(false);
    // the cup is attached only between closure and release, and rests on a surface before and after
    expect(r.track.attachments.length).toBe(1);
    const [a0, a1] = r.track.attachments[0].frames;
    const closure = r.track.stages.find((s) => s.name === 'closure')!.frames!;
    const release = r.track.stages.find((s) => s.name === 'release')!.frames!;
    expect(a0).toBeGreaterThanOrEqual(closure[0]);
    expect(a1).toBeLessThan(release[1]);
  });

  it('sets the cup down on the counter: base on the top, upright, inside the edges', { timeout: 600_000 }, () => {
    const { r } = run('reference', referenceCupSpec());
    const m = r.track.stages.find((s) => s.name === 'place-lower')!.measures!;
    expect(m.gapMm).toBeLessThanOrEqual(1);
    expect(m.tiltDeg).toBeLessThanOrEqual(1);
    expect(m.edgeMarginMm).toBeGreaterThan(20);
  });

  it('derives the stand points from the surfaces (feet clear of the table, the body facing it)', { timeout: 600_000 }, () => {
    const spec = referenceCupSpec();
    const { r } = run('reference', spec);
    for (const [st, surf] of [
      [r.derived.standPick, spec.pickFrom],
      [r.derived.standPlace, spec.placeOn],
    ] as const) {
      expect(surfaceSdf(surf, [st.x, st.y, surf.height / 2], 0)).toBeGreaterThan(0.2);
    }
  });
});

describe('cup scenario: no hard-coded positions', () => {
  it('passes with both surfaces moved, turned and at other heights, starting elsewhere', { timeout: 600_000 }, () => {
    const spec = CUP_SPECS.moved();
    const { frames } = checkRun('moved', spec).track;
    // the skin of bare toes reaches 41 mm past the end of the toe bone. The foot that turns for the walk away from the desk came
    // to 40 mm of it, and its toes were 1.7 mm in
    let least = Infinity;
    for (const pose of frames) {
      const w = worldTransforms(skel, pose);
      for (const b of [jointBone(skel, 'toes.L'), jointBone(skel, 'toes.R')])
        for (const surface of [spec.pickFrom, spec.placeOn]) least = Math.min(least, surfaceSdf(surface, xApply(w[b], [0, skel.lengths[b], 0]), 0) * 1000);
    }
    expect(least).toBeGreaterThan(42);
  });

  it('passes with the left hand', { timeout: 600_000 }, () => {
    checkRun('left', CUP_SPECS.left());
  });
});

describe('cup scenario: determinism', () => {
  it('two runs of the same spec give bit-identical tracks', { timeout: 600_000 }, () => {
    const { r } = run('reference', referenceCupSpec());
    const again = cupScenario(skel, ground, referenceCupSpec());
    expect(JSON.stringify(again.track)).toBe(JSON.stringify(r.track));
    // the content hash covers every number as float64 bits: equal hashes = bit-identical tracks
    expect(trackHash(again.track)).toBe(trackHash(r.track));
    const nudged = structuredClone(r.track);
    nudged.frames[200].local[5][1] += 1e-12;
    expect(trackHash(nudged)).not.toBe(trackHash(r.track));
  });

  it('the reference track is bit-identical to the one recorded on the development machine (cross-machine evidence)', { timeout: 600_000 }, () => {
    // recorded on the development container (x86-64, Node 22); CI runs this on a GitHub Actions runner, so a pass there
    // shows the same bits on a second machine with the same Node major version. If it fails, the track is
    // machine-dependent: record that (docs/motion/README.md) instead of updating the hash.
    const { r } = run('reference', referenceCupSpec());
    expect(trackHash(r.track)).toBe('62076826176b39bd38a0dad9');
  });
});

describe('cup scenario: failure record', () => {
  it('a failed grasp choice records all 16 stages, every later one not-run with the reason', { timeout: 600_000 }, () => {
    // the cup on a 2.2 m shelf is out of reach for the fixture body: grasp-choice fails, nothing after it may run, and
    // the record must still list every stage (stop-at-surface was missing from the failure path before Part IV's review)
    const ref = referenceCupSpec();
    const r = cupScenario(skel, ground, { ...ref, id: 'out-of-reach', pickFrom: { ...ref.pickFrom, height: 2.2 } });
    expect(r.track.stages.map((s) => s.name)).toEqual(STAGES);
    const status = Object.fromEntries(r.track.stages.map((s) => [s.name, s.status]));
    expect(status['grasp-choice']).toBe('failed');
    for (const name of STAGES.slice(STAGES.indexOf('grasp-choice') + 1)) expect(status[name], name).toBe('not-run');
    expect(r.verdict.ok).toBe(false);
    expect(r.verdict.failedRequired.join('\n')).toMatch(/stop-at-surface/);
    // 1.1.0: no knee bend is tried for a cup above the shoulder (a bend lowers the shoulder away from it); trying the
    // four levels anyway took this test from 12 s to 118 s
    expect(r.derived.grasp.length).toBe(72);
    expect(r.derived.grasp.some((t) => t.kneeBendM !== undefined)).toBe(false);
    // and the result says why (a run that never had knee bends cannot say this)
    expect(r.derived.kneeBendsSkipped).toBe('the object is not below the working shoulder, and a knee bend lowers the shoulder away from it');
  });
});

describe('cup scenario: cache key', () => {
  it('changes with the skeleton, the floor and every part of the spec, and not with a key order', () => {
    const fp = r0Fingerprint();
    const base = cupScenarioKey(fp, ground, referenceCupSpec());
    expect(base).toMatch(/^[0-9a-f]{24}$/);
    expect(cupScenarioKey(fp, ground, referenceCupSpec())).toBe(base);
    const reordered = Object.fromEntries(Object.entries(referenceCupSpec()).reverse()) as unknown as CupScenarioSpec;
    expect(cupScenarioKey(fp, ground, reordered)).toBe(base);
    expect(
      cupScenarioKey(
        fp.replace(/^./, (c) => (c === '0' ? '1' : '0')),
        ground,
        referenceCupSpec(),
      ),
    ).not.toBe(base);
    expect(cupScenarioKey(fp, ground + 0.001, referenceCupSpec())).not.toBe(base);
    expect(cupScenarioKey(fp, ground, { ...referenceCupSpec(), hand: 'L' })).not.toBe(base);
    expect(cupScenarioKey(fp, ground, { ...referenceCupSpec(), cupYaw: 0.1 })).not.toBe(base);
    expect(cupScenarioKey(fp, ground, { ...referenceCupSpec(), timing: { lift: 1.0 } })).not.toBe(base);
    expect(cupScenarioKey(fp, ground, { ...referenceCupSpec(), recover: false })).not.toBe(base);
    // every top-level field of the spec, including the optional ones the reference leaves out
    const ref = referenceCupSpec();
    const changed: Array<[string, CupScenarioSpec]> = [
      ['id', { ...ref, id: 'other' }],
      ['fps', { ...ref, fps: 30 }],
      ['floor', { ...ref, floor: 0.01 }],
      ['start', { ...ref, start: { ...ref.start, heading: ref.start.heading + 0.1 } }],
      ['pickFrom', { ...ref, pickFrom: { ...ref.pickFrom, height: ref.pickFrom.height + 0.01 } }],
      ['cupAt', { ...ref, cupAt: [ref.cupAt[0] + 0.01, ref.cupAt[1]] }],
      ['placeOn', { ...ref, placeOn: { ...ref.placeOn, yaw: ref.placeOn.yaw + 0.1 } }],
      ['placeAt', { ...ref, placeAt: [0.1, 0.2] }],
    ];
    const keys = new Set([base]);
    for (const [label, spec] of changed) {
      const k = cupScenarioKey(fp, ground, spec);
      expect(keys.has(k), label).toBe(false);
      keys.add(k);
    }
  });

  it('hashes the generator constants of every module the scenario reads, and the character engine version', () => {
    const c = cupScenarioConstants();
    expect(Object.keys(c).sort()).toEqual(['anatomy', 'character', 'cup', 'gaits', 'grasp', 'interaction', 'locomotion', 'qc', 'ratios', 'recovery', 'timing']);
    expect(c.character).toEqual({ id: 'character', version: expect.stringMatching(/^\d+\.\d+\.\d+$/), grasp: expect.any(Object) });
    // the recovery rules the recovered track went through (1.1.0: the re-lock edge check; 1.2.0: weighed against what the run removes)
    expect(c.recovery).toEqual({ version: '1.2.0', guardMm: 0.5 });
    // every constant the locomotion exports shapes a walk, but for the ankle limit of production's gait, which it does not read
    expect(Object.keys(c.locomotion as object).sort()).toEqual(
      [...Object.keys(locomotion).filter((k) => /^[A-Z][A-Z_]+$/.test(k) && k !== 'GAITS' && k !== 'MAX_STANCE_DORSIFLEXION'), 'STANDING_KNEE'].sort(),
    );
  });

  it('hashes, by value, the character engine grasp strategies the cup lists and the limits of their grasp classes (1.1.0)', () => {
    const g = (cupScenarioConstants().character as { grasp: { engine: string; strategies: Record<string, unknown>; limits: Record<string, unknown> } }).grasp;
    expect(g.engine).toBe(GRASP_ENGINE_VERSION);
    expect(Object.keys(g.strategies)).toEqual(['cylindrical', 'large-diameter', 'wrap']);
    expect(Object.keys(g.limits)).toEqual(['power-cylindrical', 'power-large-diameter']);
    // a strategy edited in place (no version bump) still changes the key
    const fp = r0Fingerprint();
    const base = cupScenarioKey(fp, ground, referenceCupSpec());
    const st = GRASP_STRATEGIES['large-diameter']!;
    const description = st.description;
    try {
      st.description = `${description} (edited)`;
      expect(cupScenarioKey(fp, ground, referenceCupSpec())).not.toBe(base);
    } finally {
      st.description = description;
    }
    expect(cupScenarioKey(fp, ground, referenceCupSpec())).toBe(base);
  });
});

function r0Fingerprint(): string {
  return skeletonFingerprint(skel);
}
