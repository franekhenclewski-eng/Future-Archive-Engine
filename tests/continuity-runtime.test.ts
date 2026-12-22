/**
 * Continuity resolved in the Three.js runtime (src/pipeline/continuity.ts resolveShots, docs/production/CONTINUITY.md):
 * testbed-production-film loaded shot by shot at draft quality (no frame rendered, nothing written), with the runtime
 * calls the scene contract already uses. One identity per cast member over S01–S05, a set that is the same when a shot
 * is loaded again, the sets of S01–S04 listed with both hashes (today each shot's own seed makes S01 and S02 differ:
 * CONTINUITY.md, "The set across a cut"), the researcher's end of S02 equals her start of S03 within 5 cm and 5°, and a
 * copy with S03's `at` moved by 1 m reports 1.00 m ± 0.05 (negative control). Camera continuity is clean on every rig
 * of the camera-rig matrix fixture (tests/camera-rig-fixture.ts). Needs Chromium: skipped without it (static-and-unit
 * has none); CI's integration-render job runs it with Chromium, in a vitest run of its own after the other Chromium
 * files, and fails on a skip. Each test resolves on a runtime session of its own, closed when the test ends or times
 * out (tests/runtime-test-session.ts), and logs each shot as it resolves.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { characters, identityHash } from '../src/engines/character/index.js';
import { productionPlan } from '../src/pipeline/production-plan.js';
import { continuityCheck, continuityFacts, resolvedContinuity, resolveShots, type ContinuityFacts, type ResolvedShot } from '../src/pipeline/continuity.js';
import type { RuntimeSession } from '../src/engines/render/host/index.js';
import { HAS_CHROMIUM } from './frame-helpers.js';
import { rigMatrixSpec, RIGS } from './camera-rig-fixture.js';
import { withOwnSession } from './runtime-test-session.js';

const REPO = path.join(import.meta.dirname, '..');
const FILM = path.join(REPO, 'testbeds/testbed-production-film/project.json');
const raw = () => JSON.parse(fs.readFileSync(FILM, 'utf8'));
const factsOf = (spec: ProductionSpec): ContinuityFacts => continuityFacts(spec, productionPlan(spec, { quality: 'draft', cyclesEnabled: false }));
/** logs each shot of a test as it resolves, with the seconds since the test started: a timeout shows where the time went */
const progress = (test: string) => {
  const t0 = Date.now();
  return (shot: string, ms: ResolvedShot['ms']) =>
    console.log(`continuity-runtime ${test}: ${shot} at ${((Date.now() - t0) / 1000).toFixed(1)} s (load ${ms.load} poses ${ms.poses} camera ${ms.camera} set ${ms.set} ms)`);
};

describe.skipIf(!HAS_CHROMIUM)('continuity in the runtime (Chromium)', () => {
  // the runtime is built in beforeAll, not here: vitest runs a skipped suite's body to collect it. No session is shared
  // between the tests: vitest does not stop a test that times out, and its resolveShots would go on loading shots into
  // the page the next test reads (withOwnSession)
  let open: (() => Promise<RuntimeSession>) | undefined;
  beforeAll(async () => {
    const { RuntimeSession, ensureRuntimeBuilt } = await import('../src/engines/render/host/index.js');
    const { QUALITY } = await import('../src/engines/render/index.js');
    await ensureRuntimeBuilt();
    open = () => RuntimeSession.open(QUALITY.draft);
  }, 300_000);

  it('testbed-production-film: one identity per cast member, a reproducible set, the sets of the scene listed, the researcher carries over S02→S03, no camera jump', async ({ signal }) => {
    const onShot = progress('testbed-production-film');
    const spec = parseProductionSpec(raw());
    const facts = factsOf(spec);
    const shots = await withOwnSession(signal, open!, (session) => resolveShots(session, spec, facts, { onShot }));
    const resolved = resolvedContinuity(
      facts,
      shots.map((s) => s.record),
    );
    const identity = resolved.invariants.find((i) => i.id === 'identity')!;
    const environment = resolved.invariants.find((i) => i.id === 'environment')!;
    const s0203 = resolved.state.find((s) => s.previousShot === 'S02' && s.shot === 'S03' && s.cast === 'researcher')!;
    console.log(
      `continuity-runtime: ${shots.map((s) => `${s.record.shot} load ${s.ms.load} poses ${s.ms.poses} camera ${s.ms.camera} set ${s.ms.set} repeat ${s.ms.repeat} ms`).join('; ')}; ` +
        `S02→S03 researcher ${s0203.distanceM} m ${s0203.headingDeg}°; state ${resolved.state.map((s) => `${s.previousShot}→${s.shot} ${s.cast} ${s.distanceM}/${s.headingDeg}${s.review ? ' REVIEW' : ''}`).join(', ')}; ` +
        `sets ${resolved.sets.map((s) => `${s.previousShot}→${s.shot} ${s.from.set.slice(0, 12)}→${s.to.set.slice(0, 12)}${s.review ? ' differ' : ' same'}`).join(', ')}`,
    );
    // one identity per cast member over every shot (9 cast appearances), the library's
    expect(identity).toMatchObject({ tested: 9, untested: [], violations: [] });
    expect(new Set(shots.map((s) => s.record.identities.researcher))).toEqual(new Set([identityHash(characters['researcher-hb04'])]));
    expect(new Set(shots.filter((s) => s.record.identities.operator).map((s) => s.record.identities.operator))).toEqual(new Set([identityHash(characters['operator-ops11'])]));
    // the set of S01, loaded again after S05, is the same set; S05 is alone in its scene and not exported
    expect(environment).toEqual({ id: 'environment', tested: 1, untested: ['lab-interior#1: no set exported twice'], violations: [] });
    expect(shots.map((s) => !!s.record.setSha256)).toEqual([true, true, true, true, false]);
    expect(shots[0].record.setSha256Repeat).toBe(shots[0].record.setSha256);
    // S01–S03 have equal set inputs, but every shot has its own seed: the sets are listed with both hashes, and S01 and
    // S02 differ (seeded set dressing; the measured cause is in CONTINUITY.md). When the runtime seeds a scene's set once,
    // this pin turns: re-pin it with that change.
    // S04 lists the researcher first, and the look aims its light targets at the first-listed cast member: S03→S04 has
    // other set inputs as well as another seed
    expect(resolved.sets.map((s) => `${s.previousShot}→${s.shot} ${s.sameSetInputs}`)).toEqual(['S01→S02 true', 'S02→S03 true', 'S03→S04 false']);
    expect(resolved.sets.every((s) => s.from.seed !== s.to.seed)).toBe(true);
    expect(resolved.sets[0].review).toBe(true);
    // the testbed is authored so the researcher stops in S02 where S03 has her stand
    expect(s0203.distanceM).toBeLessThanOrEqual(0.05);
    expect(s0203.headingDeg).toBeLessThanOrEqual(5);
    expect(resolved.unmeasured).toEqual([]);
    // measured: the operator ends S03 turned to the key he presses (about 26°) and starts S04 (offscreen) facing the
    // console again; that is the one cut for review, and a review item moves no verdict
    const review = resolved.state.filter((s) => s.review);
    expect(review.map((s) => `${s.previousShot}→${s.shot} ${s.cast}`)).toEqual(['S03→S04 operator']);
    expect(review[0].distanceM).toBeLessThanOrEqual(0.05);
    expect(review[0].headingDeg).toBeGreaterThan(20);
    expect(review[0].headingDeg).toBeLessThan(30);
    // the camera of every drawn frame of every shot: no jump (camera continuity, report-only)
    expect(Object.fromEntries(shots.map((s) => [s.record.shot, s.camera!.findings]))).toEqual({ S01: [], S02: [], S03: [], S04: [], S05: [] });
    expect(continuityCheck(facts, resolved).status).toBe('pass');
  }, 600_000); // docs/TESTING.md, "Sizing rule": 214 to 261 s in CI

  it('negative control: S03 with the researcher moved 1 m reports 1.00 m ± 0.05 across S02→S03', async ({ signal }) => {
    const onShot = progress('negative control');
    const r = raw();
    const s03 = r.shots.find((s: { id: string }) => s.id === 'S03');
    const researcher = s03.characters.find((c: { cast: string }) => c.cast === 'researcher');
    researcher.at = [researcher.at[0] + 1, researcher.at[1], researcher.at[2]];
    const spec = parseProductionSpec(r);
    const facts = factsOf(spec);
    const shots = await withOwnSession(signal, open!, (session) => resolveShots(session, spec, facts, { shots: ['S02', 'S03'], sets: 'none', camera: false, onShot }));
    const resolved = resolvedContinuity(
      facts,
      shots.map((s) => s.record),
    );
    const moved = resolved.state.find((s) => s.previousShot === 'S02' && s.shot === 'S03' && s.cast === 'researcher')!;
    console.log(`continuity-runtime negative control: S02→S03 researcher ${moved.distanceM} m ${moved.headingDeg}°`);
    expect(moved.distanceM).toBeGreaterThanOrEqual(0.95);
    expect(moved.distanceM).toBeLessThanOrEqual(1.05);
    expect(moved.review).toBe(true);
    // a state jump is a review item, never a failure
    expect(continuityCheck(facts, resolved).status).toBe('pass');
  }, 300_000);

  it('camera continuity is clean on every rig of the camera-rig matrix fixture', async ({ signal }) => {
    const onShot = progress('rig matrix');
    const spec = rigMatrixSpec();
    const facts = factsOf(spec);
    const shots = await withOwnSession(signal, open!, (session) => resolveShots(session, spec, facts, { sets: 'none', onShot }));
    const found = Object.fromEntries(shots.map((s, i) => [RIGS[i], s.camera!.findings]));
    console.log(`continuity-runtime rigs: ${shots.map((s, i) => `${RIGS[i]} ${s.camera!.frames} frames, max step ${s.camera!.steps.position.max} m / ${s.camera!.steps.rotation.max}°`).join('; ')}`);
    expect(shots.map((s) => s.camera!.frames)).toEqual(facts.shots.map((s) => s.renderFrames));
    expect(found).toEqual(Object.fromEntries(RIGS.map((r) => [r, []])));
  }, 300_000);
});
