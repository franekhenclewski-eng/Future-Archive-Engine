/**
 * Continuity resolved in the Three.js runtime (src/pipeline/continuity.ts resolveShots, docs/production/CONTINUITY.md):
 * testbed-production-film loaded shot by shot at draft quality (no frame rendered, nothing written), with the runtime
 * calls the scene contract already uses. One identity per cast member over S01–S05, one set over S01–S04, the
 * researcher's end of S02 equals her start of S03 within 5 cm and 5°, and a copy with S03's `at` moved by 1 m reports
 * 1.00 m ± 0.05 (negative control). Camera continuity is clean on every rig of the camera-rig matrix fixture
 * (tests/camera-rig-fixture.ts). Needs Chromium (skipped without it, as in CI until it has a Chromium job).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { characters, identityHash } from '../src/engines/character/index.js';
import { productionPlan } from '../src/pipeline/production-plan.js';
import { continuityCheck, continuityFacts, resolvedContinuity, resolveShots, type ContinuityFacts } from '../src/pipeline/continuity.js';
import { HAS_CHROMIUM } from './frame-helpers.js';
import { rigMatrixSpec, RIGS } from './camera-rig-fixture.js';

const REPO = path.join(import.meta.dirname, '..');
const FILM = path.join(REPO, 'testbeds/testbed-production-film/project.json');
const raw = () => JSON.parse(fs.readFileSync(FILM, 'utf8'));
const factsOf = (spec: ProductionSpec): ContinuityFacts => continuityFacts(spec, productionPlan(spec, { quality: 'draft', cyclesEnabled: false }));

describe.skipIf(!HAS_CHROMIUM)('continuity in the runtime (Chromium)', () => {
  // opened in beforeAll, not here: vitest runs a skipped suite's body to collect it
  let session: Awaited<ReturnType<typeof import('../src/engines/render/host/index.js').RuntimeSession.open>> | undefined;
  beforeAll(async () => {
    const { RuntimeSession, ensureRuntimeBuilt } = await import('../src/engines/render/host/index.js');
    const { QUALITY } = await import('../src/engines/render/index.js');
    await ensureRuntimeBuilt();
    session = await RuntimeSession.open(QUALITY.draft);
  }, 300_000);
  afterAll(async () => {
    await session?.close();
  });

  it('testbed-production-film: one identity per cast member, one set over S01–S04, the researcher carries over S02→S03, no camera jump', async () => {
    const spec = parseProductionSpec(raw());
    const facts = factsOf(spec);
    const shots = await resolveShots(session!, spec, facts);
    const resolved = resolvedContinuity(
      facts,
      shots.map((s) => s.record),
    );
    const identity = resolved.invariants.find((i) => i.id === 'identity')!;
    const environment = resolved.invariants.find((i) => i.id === 'environment')!;
    const s0203 = resolved.state.find((s) => s.previousShot === 'S02' && s.shot === 'S03' && s.cast === 'researcher')!;
    console.log(
      `continuity-runtime: ${shots.map((s) => `${s.record.shot} load ${s.ms.load} poses ${s.ms.poses} camera ${s.ms.camera} set ${s.ms.set} ms`).join('; ')}; ` +
        `S02→S03 researcher ${s0203.distanceM} m ${s0203.headingDeg}°; state ${resolved.state.map((s) => `${s.previousShot}→${s.shot} ${s.cast} ${s.distanceM}/${s.headingDeg}`).join(', ')}`,
    );
    // one identity per cast member over every shot (9 cast appearances), the library's
    expect(identity).toMatchObject({ tested: 9, untested: [], violations: [] });
    expect(new Set(shots.map((s) => s.record.identities.researcher))).toEqual(new Set([identityHash(characters['researcher-hb04'])]));
    expect(new Set(shots.filter((s) => s.record.identities.operator).map((s) => s.record.identities.operator))).toEqual(new Set([identityHash(characters['operator-ops11'])]));
    // the set S01–S04 export is one set (equal set inputs, looks differ); S05 is alone in its scene and not exported
    expect(environment).toMatchObject({ tested: 4, untested: [], violations: [] });
    expect(shots.map((s) => !!s.record.setSha256)).toEqual([true, true, true, true, false]);
    // the testbed is authored so the researcher stops in S02 where S03 has her stand
    expect(s0203.distanceM).toBeLessThanOrEqual(0.05);
    expect(s0203.headingDeg).toBeLessThanOrEqual(5);
    expect(resolved.unmeasured).toEqual([]);
    // the camera of every drawn frame of every shot: no jump (camera continuity, report-only)
    expect(Object.fromEntries(shots.map((s) => [s.record.shot, s.camera!.findings]))).toEqual({ S01: [], S02: [], S03: [], S04: [], S05: [] });
    expect(continuityCheck(facts, resolved).status).toBe('pass');
  }, 300_000);

  it('negative control: S03 with the researcher moved 1 m reports 1.00 m ± 0.05 across S02→S03', async () => {
    const r = raw();
    const s03 = r.shots.find((s: { id: string }) => s.id === 'S03');
    const researcher = s03.characters.find((c: { cast: string }) => c.cast === 'researcher');
    researcher.at = [researcher.at[0] + 1, researcher.at[1], researcher.at[2]];
    const spec = parseProductionSpec(r);
    const facts = factsOf(spec);
    const shots = await resolveShots(session!, spec, facts, { shots: ['S02', 'S03'], sets: 'none', camera: false });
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

  it('camera continuity is clean on every rig of the camera-rig matrix fixture', async () => {
    const spec = rigMatrixSpec();
    const facts = factsOf(spec);
    const shots = await resolveShots(session!, spec, facts, { sets: 'none' });
    const found = Object.fromEntries(shots.map((s, i) => [RIGS[i], s.camera!.findings]));
    console.log(`continuity-runtime rigs: ${shots.map((s, i) => `${RIGS[i]} ${s.camera!.frames} frames, max step ${s.camera!.steps.position.max} m / ${s.camera!.steps.rotation.max}°`).join('; ')}`);
    expect(shots.map((s) => s.camera!.frames)).toEqual(facts.shots.map((s) => s.renderFrames));
    expect(found).toEqual(Object.fromEntries(RIGS.map((r) => [r, []])));
  }, 300_000);
});
