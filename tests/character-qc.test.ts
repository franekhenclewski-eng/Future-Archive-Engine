/**
 * The character checks of a run's QC (src/pipeline/character-qc.ts, wired in src/pipeline/stages/qc.ts; Stage III
 * Part VI, global stage 4): `character-contract` from the render stage's preparation record, `continuity` with the models
 * the render stage passed to the runtime, and `character-detail-plan` only with FAE_CHARACTER_DETAIL=validation. Each is
 * `pass` or `fail`, never `warn`. Pure apart from a temporary directory: the specs are read, nothing is rendered, and
 * the ARCHIVE 001–003 spec files are only read.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { inspectCharacters, type CharacterPreparationOptions } from '../src/pipeline/character-production.js';
import { CONTINUITY_FILE, CONTINUITY_SCHEMA, continuityFacts, drawnIdentities } from '../src/pipeline/continuity.js';
import { productionPlan } from '../src/pipeline/production-plan.js';
import type { CharacterPlanner, ContractShot, DetailImporter, FramingSample } from '../src/pipeline/character-plan.js';
import type { ShotState } from '../src/pipeline/state.js';
import {
  CHARACTER_CONTRACT_CHECK_ID,
  CHARACTER_DETAIL_PLAN_CHECK_ID,
  characterChecks,
  characterContractCheck,
  characterDetailPlanCheck,
  characterDetailPlans,
  contractTable,
  detailPlanRequested,
  planTable,
  recordedDetailPlan,
  runContinuity,
  runDetailPlan,
  sceneContractFile,
  type DetailPlanRun,
} from '../src/pipeline/character-qc.js';

const REPO = path.join(import.meta.dirname, '..');
const ENV = 'FAE_CHARACTER_DETAIL';
const TESTBED = 'testbed-hybrid-control';
const read = (dir: 'projects' | 'testbeds', id: string): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(REPO, dir, id, 'project.json'), 'utf8')));
const archive = (id: string) => read('projects', id);
const testbed = (id: string) => read('testbeds', id);
/** identity models and Cycles off, whatever the session sets */
const OFF: CharacterPreparationOptions = { env: {} };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-character-qc-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
let dirs = 0;
const newDir = () => fs.mkdtempSync(path.join(tmp, `d${++dirs}-`));

/** A shot state as the render stage records it, with only what these checks read. */
const state = (s: Partial<ShotState>): ShotState => ({ key: 'k', file: 'f.mp4', frames: 1, seconds: 1, msPerFrame: 1, errors: 0, renderedAt: '2026-12-20T00:00:00.000Z', ...s });
/** Every shot drawn by Three.js (as a default run of ARCHIVE 001–003 draws it). */
const threejsRun = (spec: ProductionSpec): Record<string, ShotState> => Object.fromEntries(spec.shots.map((s) => [s.id, state({ backend: 'threejs' })]));

interface Fixture extends Omit<ContractShot, 'shot' | 'project'> {
  source: { project: string; shot: string };
  framing: FramingSample[];
}
const FIXTURE = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/character-plan/hybrid-control-s03.json'), 'utf8')) as Fixture;
const S03_CONTRACT: ContractShot = { ...FIXTURE, project: FIXTURE.source.project, shot: FIXTURE.source.shot };

describe('character-contract: pass, or fail on a refusal; never warn', () => {
  it('ARCHIVE 001–003, computed from their spec files: pass, every contract ready, every substitution listed', () => {
    expect(PROTECTED_PRODUCTIONS.length).toBe(3);
    for (const id of PROTECTED_PRODUCTIONS) {
      const record = inspectCharacters(archive(id), OFF).record;
      const c = characterContractCheck(record);
      expect(c.status, `${id}: ${c.detail}`).toBe('pass');
      expect(c.id).toBe(CHARACTER_CONTRACT_CHECK_ID);
      expect((c.data as { states: Record<string, number> }).states, id).toEqual({ ready: record.contracts.length });
      expect((c.data as { substitutions: unknown[] }).substitutions, id).toEqual(JSON.parse(JSON.stringify(record.substitutions)));
      for (const s of record.substitutions) expect(c.detail, id).toContain(`${s.cast} ${s.kind} in ${s.shots.join(', ')}`);
    }
  });

  it('a record with a refusal fails, naming the cast member, the field and the reason', () => {
    const spec = structuredClone(archive(PROTECTED_PRODUCTIONS[0]));
    spec.cast[0] = { ...spec.cast[0], body: 'config/characters/e2e/e2e-01-standard.json' };
    const record = inspectCharacters(spec, OFF).record;
    expect(record.refusals.length).toBeGreaterThan(0);
    const c = characterContractCheck(record);
    expect(c.status).toBe('fail');
    expect(c.detail).toContain(`cast "${spec.cast[0].id}" cast[].body: `);
    expect((c.data as { refusals: unknown[] }).refusals).toHaveLength(record.refusals.length);
  });

  it('a backend fallback and a procedural stand-in are listed as substitutions, and the check passes', () => {
    const spec = testbed(TESTBED);
    const shots = Object.fromEntries(spec.shots.map((s) => [s.id, s.id === 'S03' ? { backend: 'threejs' as const, fallback: 'no usable Blender' } : { backend: 'threejs' as const }]));
    const record = inspectCharacters(spec, { ...OFF, backends: { shots } }).record;
    const c = characterContractCheck(record);
    expect(c.status).toBe('pass');
    expect(record.substitutions.map((s) => s.kind)).toEqual(expect.arrayContaining(['backend-fallback']));
    expect(c.detail).toContain('backend-fallback in S03: threejs instead of cycles (no usable Blender)');
  });

  it('never warn, over every spec of the repository', () => {
    for (const dir of ['projects', 'testbeds'] as const)
      for (const id of fs.readdirSync(path.join(REPO, dir)).filter((d) => fs.existsSync(path.join(REPO, dir, d, 'project.json')))) {
        const status = characterContractCheck(inspectCharacters(read(dir, id), OFF).record).status;
        expect(['pass', 'fail'], `${dir}/${id}`).toContain(status);
      }
  });
});

describe('continuity: the run with the models of its render stage; fail only on a violated invariant', () => {
  it('ARCHIVE 001–003, computed from their spec files with every shot drawn by Three.js: pass, nothing merged', () => {
    for (const id of PROTECTED_PRODUCTIONS) {
      const spec = archive(id);
      const r = runContinuity(spec, threejsRun(spec), {});
      expect(r.check.status, `${id}: ${r.check.detail}`).toBe('pass');
      expect(r.check.id).toBe('continuity');
      expect(r.resolution).toEqual({ merged: false, reason: 'no resolution file given' });
      expect(r.check.detail).toContain('resolution: not merged (no resolution file given)');
      // the environment invariant is reported as not tested, never as passed
      expect(r.resolved.invariants.find((i) => i.id === 'environment')!.tested).toBe(0);
    }
  });

  it('the identities are the ones the render stage drew: the models it passed, not models prepared here', () => {
    // a generated body: drawn from the shared model, the cast member is its generated body, not the library figure
    const spec = testbed('testbed-generated-body');
    const cast = spec.cast.find((m) => m.body)!.id;
    const shot = spec.shots.find((s) => s.characters.some((c) => c.cast === cast))!;
    const plain = runContinuity(spec, threejsRun(spec), {});
    const withModel = runContinuity(spec, threejsRun(spec), { [cast]: 'identity-under-test' });
    const of = (r: typeof plain) => r.records.find((x) => x.shot === shot.id)!.identities[cast];
    expect(of(plain)).toBe(drawnIdentities(spec, shot, {})[cast]);
    expect(of(withModel)).toBe(drawnIdentities(spec, shot, { [cast]: 'identity-under-test' })[cast]);
    expect(of(withModel)).not.toBe(of(plain));
    // the same models in every shot: still one identity per cast member
    expect(withModel.check.status).toBe('pass');
    // neither the checks nor the QC stage prepare characters (that can build identity assets with Blender)
    for (const f of ['src/pipeline/character-qc.ts', 'src/pipeline/stages/qc.ts']) {
      const text = fs.readFileSync(path.join(REPO, f), 'utf8');
      expect(text, f).not.toMatch(/prepareIdentityModels|ensureGeneratedBodies|prepareCharacters\(|identity-models\.js|generated-bodies\.js/);
    }
    expect(fs.readFileSync(path.join(REPO, 'src/pipeline/stages/qc.ts'), 'utf8')).toContain("needs(ctx.characters, 'the character preparation')");
  });

  it('two identities of one cast member in one run fail (a shot drawn by Cycles with another hash)', () => {
    const spec = archive(PROTECTED_PRODUCTIONS[0]);
    const [a, b] = spec.shots.filter((s) => s.characters.some((c) => c.cast === 'lead'));
    const shots = threejsRun(spec);
    shots[b.id] = state({ backend: 'cycles', cycles: { identities: { lead: 'f'.repeat(64) } } as unknown as ShotState['cycles'] });
    const r = runContinuity(spec, shots, {});
    expect(r.check.status).toBe('fail');
    expect(r.check.detail).toContain('lead');
    expect(r.resolved.invariants.find((i) => i.id === 'identity')!.violations[0]).toMatchObject({ cast: 'lead', firstShot: a.id, shot: b.id });
  });

  it('continuity.json is merged only when it was resolved for this spec and this runtime bundle; a violated environment invariant fails', () => {
    const spec = testbed(TESTBED);
    const facts = continuityFacts(spec, productionPlan(spec, { quality: 'draft', cyclesEnabled: false }));
    const dir = newDir();
    const file = path.join(dir, CONTINUITY_FILE);
    const doc = (over: Record<string, unknown> = {}, records: unknown[] = [{ shot: 'S01', backend: 'threejs', identities: {}, seed: 7, setSha256: 'a'.repeat(64), setSha256Repeat: 'a'.repeat(64) }]) =>
      fs.writeFileSync(file, JSON.stringify({ schema: CONTINUITY_SCHEMA, project: TESTBED, specHash: facts.specHash, runtime: 'rt-1', resolvedAt: '2026-12-20T00:00:00.000Z', records, ...over }));
    const run = (runtime = 'rt-1') => runContinuity(spec, threejsRun(spec), {}, { resolutionFile: file, runtime });

    expect(run().resolution).toEqual({ merged: false, reason: `no ${CONTINUITY_FILE} (npx tsx src/cli/continuity.ts <id> --resolve writes it)` });
    fs.writeFileSync(file, '{ not json');
    expect(run().resolution).toMatchObject({ merged: false, reason: expect.stringContaining(`${CONTINUITY_FILE} cannot be read`) });
    doc({ schema: 'fae.continuity/0' });
    expect(run().resolution).toEqual({ merged: false, reason: `${CONTINUITY_FILE} is not ${CONTINUITY_SCHEMA}` });
    doc({ specHash: 'another' });
    expect(run().resolution).toMatchObject({ merged: false, reason: expect.stringContaining('another version of the spec') });
    doc();
    expect(run('rt-2').resolution).toMatchObject({ merged: false, reason: expect.stringContaining('another runtime bundle (rt-1, now rt-2)') });

    const merged = run();
    expect(merged.resolution).toEqual({ merged: true, file, resolvedAt: '2026-12-20T00:00:00.000Z', shots: 1 });
    expect(merged.records.find((r) => r.shot === 'S01')).toMatchObject({ seed: 7, setSha256: 'a'.repeat(64), setSha256Repeat: 'a'.repeat(64) });
    expect(merged.resolved.invariants.find((i) => i.id === 'environment')!.tested).toBe(1);
    expect(merged.check.status).toBe('pass');
    expect(merged.check.detail).toContain(`resolution: 1 shot(s) of ${CONTINUITY_FILE} merged (resolved 2026-12-20T00:00:00.000Z)`);
    // the identities stay the run's: a resolution's identities are not merged
    doc({}, [{ shot: 'S01', backend: 'threejs', identities: { operator: 'e'.repeat(64) } }]);
    expect(run().records.find((r) => r.shot === 'S01')!.identities.operator).toBe(drawnIdentities(spec, spec.shots[0], {}).operator);

    doc({}, [{ shot: 'S01', backend: 'threejs', identities: {}, setSha256: 'a'.repeat(64), setSha256Repeat: 'b'.repeat(64) }]);
    const broken = run();
    expect(broken.check.status).toBe('fail');
    expect(broken.resolved.invariants.find((i) => i.id === 'environment')!.violations).toHaveLength(1);
  });
});

describe('character-detail-plan: only with FAE_CHARACTER_DETAIL=validation', () => {
  it('the switch: validation (trimmed) asks for it; anything else does not', () => {
    expect(detailPlanRequested({})).toBe(false);
    expect(detailPlanRequested({ [ENV]: 'disabled' })).toBe(false);
    expect(detailPlanRequested({ [ENV]: 'preview' })).toBe(false);
    expect(detailPlanRequested({ [ENV]: ' validation ' })).toBe(true);
  });

  it('without validation: no check, and the engine is not loaded', async () => {
    const importer = vi.fn<DetailImporter>(() => import('../src/engines/character-detail/index.js'));
    for (const env of [{}, { [ENV]: 'disabled' }, { [ENV]: 'preview' }])
      expect(await runDetailPlan({ spec: testbed(TESTBED), projectId: TESTBED, quality: 'draft', base: newDir(), shots: {}, env, importer })).toBeNull();
    expect(importer).not.toHaveBeenCalled();
  });

  it('ARCHIVE 001–003 in validation mode: the engine refuses, and the check fails (preflight refuses it before the run)', async () => {
    for (const id of PROTECTED_PRODUCTIONS) {
      const r = await runDetailPlan({ spec: archive(id), projectId: id, quality: 'draft', base: newDir(), shots: threejsRun(archive(id)), env: { [ENV]: 'validation' } });
      expect(r!.check).toMatchObject({ id: CHARACTER_DETAIL_PLAN_CHECK_ID, status: 'fail' });
      expect(r!.check.detail).toContain('is a protected production');
    }
  });

  it('a testbed in validation mode: a Cycles shot planned from its scene contract, a Three.js shot from its framing samples; G-B3 reported', async () => {
    const spec = testbed(TESTBED);
    const env = { [ENV]: 'validation' };
    // S03 drawn by Cycles: its scene contract where the Cycles backend writes it
    const base = newDir();
    fs.mkdirSync(path.dirname(sceneContractFile(base, 'draft', 'S03')), { recursive: true });
    fs.writeFileSync(sceneContractFile(base, 'draft', 'S03'), JSON.stringify(S03_CONTRACT));
    const cycles = await runDetailPlan({ spec, projectId: TESTBED, quality: 'draft', base, shots: { S03: state({ backend: 'cycles', framing: FIXTURE.framing as ShotState['framing'] }) }, env });
    expect(cycles!.check.status, cycles!.check.detail).toBe('pass');
    const run = cycles!.run as DetailPlanRun;
    expect(run).toMatchObject({ mode: 'validation', feedsRenderer: false, unplanned: [], errors: [] });
    expect(run.plans.map((p) => `${p.shot}/${p.cast}/${p.renderer}/${p.basis}`)).toEqual(['S03/operator/cycles/scene-contract', 'S03/security/cycles/scene-contract']);
    expect(run.crossChecks.map((c) => `${c.shot}/${c.cast}`)).toEqual(['S03/operator', 'S03/security']);
    expect(cycles!.check.detail).toContain('G-B3 (reported, not a verdict)');

    // S03 drawn by Three.js: its framing samples; S02 drawn by Three.js without samples, S01 by Cycles without a contract
    const three = await runDetailPlan({
      spec,
      projectId: TESTBED,
      quality: 'draft',
      base: newDir(),
      shots: {
        S01: state({ backend: 'cycles' }),
        S02: state({ backend: 'threejs' }),
        S03: state({ backend: 'threejs', framing: FIXTURE.framing as ShotState['framing'], width: FIXTURE.width, height: FIXTURE.height }),
      },
      env,
    });
    expect(three!.check.status, three!.check.detail).toBe('pass');
    const t = three!.run as DetailPlanRun;
    expect(t.plans.map((p) => `${p.shot}/${p.cast}/${p.renderer}`)).toEqual(['S03/operator/threejs', 'S03/security/threejs']);
    expect(t.unplanned).toEqual(['S01/operator: no scene contract on disk', 'S01/security: no scene contract on disk', 'S02/researcher: no framing samples in the shot state']);
    expect(planTable(t, 'S03')).toHaveLength(3);
    expect(planTable(t, 'S03')[1]).toMatch(/^ {2}S03 operator +threejs/);
    expect(planTable(t).filter((l) => l.startsWith('  not planned: '))).toHaveLength(3);
  });

  it('a plan that cannot be computed fails the check; a disagreeing G-B3 does not', () => {
    const spec = testbed(TESTBED);
    const record = (shot: string, cast: string) => ({ shot, cast, renderer: 'threejs', basis: 'framing-samples', frames: { count: 1 }, components: [], unmet: [] });
    const planner = (o: { throws?: string; agrees?: boolean | null }) =>
      ({
        mode: 'validation',
        engine: 'character-detail@test',
        contract: 'character-detail/test',
        newCache: () => ({}),
        referenceRig: () => ({}),
        shotPlanFromContract: () => {
          throw new Error('not used');
        },
        shotPlanFromSamples: (_f: unknown, cast: string, _s: unknown, x: { shot: string }) => {
          if (o.throws && cast === o.throws) throw new Error(`plan of ${cast} failed under test`);
          return { record: record(x.shot, cast) };
        },
        crossCheck: (p: { record: { shot: string; cast: string } }) => ({
          shot: p.record.shot,
          cast: p.record.cast,
          basis: 'framing-samples',
          inFrame: { compared: 1, agreed: o.agrees ? 1 : 0 },
          height: { compared: 1, within: 1 },
          unplanned: [],
          headOffset: null,
          agrees: o.agrees ?? null,
          perSample: [],
        }),
      }) as unknown as CharacterPlanner;
    const shots = { S03: state({ backend: 'threejs', framing: FIXTURE.framing as ShotState['framing'] }) };
    const input = (p: CharacterPlanner) => ({ spec, shots, planner: p, sceneContract: () => undefined });

    const disagree = characterDetailPlanCheck(characterDetailPlans(input(planner({ agrees: false }))));
    expect(disagree.status).toBe('pass');
    expect(disagree.detail).toContain('0 of 2 cross-check(s) agree, 2 disagree');
    expect((disagree.data as { gb3: unknown }).gb3).toEqual({ compared: 2, agree: 0, disagree: 2, notComparable: 0 });

    const failed = characterDetailPlans(input(planner({ throws: 'security', agrees: true })));
    expect(failed.errors).toEqual(['S03/security: plan of security failed under test']);
    expect(failed.plans).toHaveLength(1);
    expect(characterDetailPlanCheck(failed)).toMatchObject({ status: 'fail', detail: '1 plan(s) cannot be computed: S03/security: plan of security failed under test' });
    expect(characterDetailPlanCheck({ error: 'the planner refused' })).toMatchObject({ status: 'fail', detail: 'the plan cannot be computed: the planner refused' });
  });
});

describe("the QC stage's character checks (characterChecks)", () => {
  const prep = (spec: ProductionSpec) => {
    const p = inspectCharacters(spec, OFF);
    return { record: p.record, models: p.models };
  };

  it('ARCHIVE 001–003 from their spec files: character-contract and continuity, both pass; no plan without the switch', async () => {
    for (const id of PROTECTED_PRODUCTIONS) {
      const spec = archive(id);
      const r = await characterChecks({ spec, projectId: id, quality: 'draft', characters: prep(spec), shots: threejsRun(spec), qcDir: newDir(), base: newDir(), runtime: 'rt', env: {} });
      expect(
        r.checks.map((c) => `${c.id}:${c.status}`),
        id,
      ).toEqual(['character-contract:pass', 'continuity:pass']);
      expect(r.detail).toBeUndefined();
      expect(r.continuity.resolution).toMatchObject({ merged: false, reason: expect.stringContaining(`no ${CONTINUITY_FILE}`) });
    }
  });

  it('with FAE_CHARACTER_DETAIL=validation: a third check; failing for ARCHIVE, passing for a testbed; never warn', async () => {
    const env = { [ENV]: 'validation' };
    const a = archive(PROTECTED_PRODUCTIONS[0]);
    const refused = await characterChecks({ spec: a, projectId: a.id, quality: 'draft', characters: prep(a), shots: threejsRun(a), qcDir: newDir(), base: newDir(), env });
    expect(refused.checks.map((c) => `${c.id}:${c.status}`)).toEqual(['character-contract:pass', 'continuity:pass', 'character-detail-plan:fail']);
    expect(refused.detail).toHaveProperty('error');
    const t = testbed(TESTBED);
    const shots = { S03: state({ backend: 'threejs', framing: FIXTURE.framing as ShotState['framing'], width: FIXTURE.width, height: FIXTURE.height }) };
    const ok = await characterChecks({ spec: t, projectId: TESTBED, quality: 'draft', characters: prep(t), shots, qcDir: newDir(), base: newDir(), env });
    expect(ok.checks.map((c) => `${c.id}:${c.status}`)).toEqual(['character-contract:pass', 'continuity:pass', 'character-detail-plan:pass']);
    expect((ok.detail as DetailPlanRun).plans).toHaveLength(2);
    for (const c of [...refused.checks, ...ok.checks]) expect(c.status).not.toBe('warn');
  });
});

describe('the plan a run recorded (character.ts plan)', () => {
  it('the given run, or the latest run whose characters.json holds a plan; else why there is none', () => {
    const runs = newDir();
    expect(recordedDetailPlan(runs)).toEqual({ reason: 'no run of this project recorded a character plan (QC records it when the run sets FAE_CHARACTER_DETAIL=validation)' });
    const detail = (engine: string): DetailPlanRun => ({
      schema: 'fae.character.plan/1',
      mode: 'validation',
      feedsRenderer: false,
      engine,
      contract: 'c',
      plans: [],
      crossChecks: [],
      unplanned: [],
      errors: [],
    });
    const write = (runId: string, value: unknown, at: number) => {
      fs.mkdirSync(path.join(runs, runId), { recursive: true });
      const f = path.join(runs, runId, 'characters.json');
      fs.writeFileSync(f, JSON.stringify(value));
      fs.utimesSync(f, at, at);
    };
    write('run-a', { schema: 'fae.character.preparation/1', detail: detail('older') }, 1_000);
    write('run-b', { schema: 'fae.character.preparation/1', detail: detail('newer') }, 2_000);
    write('run-c', { schema: 'fae.character.preparation/1' }, 3_000); // a run without the switch: no plan
    fs.mkdirSync(path.join(runs, 'run-d'));
    fs.writeFileSync(path.join(runs, 'run-d', 'characters.json'), '{ broken');
    expect(recordedDetailPlan(runs)).toMatchObject({ runId: 'run-b', detail: { engine: 'newer' } });
    expect(recordedDetailPlan(runs, 'run-a')).toMatchObject({ runId: 'run-a', detail: { engine: 'older' } });
    expect(recordedDetailPlan(runs, 'run-c')).toEqual({ reason: 'run run-c recorded no character plan in characters.json (QC records it when the run sets FAE_CHARACTER_DETAIL=validation)' });
    expect(recordedDetailPlan(path.join(runs, 'missing'))).toHaveProperty('reason');
  });
});

describe('the contract table (character.ts contract)', () => {
  it('one line per cast member, the substitutions, and the verdict', () => {
    const spec = archive(PROTECTED_PRODUCTIONS[0]);
    const record = inspectCharacters(spec, OFF).record;
    const lines = contractTable(record);
    expect(lines[0]).toBe(`${spec.id}: ${spec.cast.length} cast member(s), backends ${record.backends}, shots ${record.shots.join(', ')}`);
    for (const m of spec.cast) expect(lines.some((l) => l.startsWith(`  ${m.id.padEnd(14)} ${m.character.padEnd(22)} ready`))).toBe(true);
    expect(lines.filter((l) => l.startsWith('  substitution: '))).toHaveLength(record.substitutions.length);
    expect(lines.at(-1)).toBe('  PASS character-contract');
  });
});
