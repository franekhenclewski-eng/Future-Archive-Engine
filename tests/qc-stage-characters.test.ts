/**
 * The QC stage's character checks as the stage wires them (src/pipeline/stages/qc.ts): the render stage's preparation
 * goes to characterChecks unchanged, with the run's shot states, QC directory, output base and runtime bundle; its checks
 * reach the report; ctx.continuity is what they were computed from; and in validation mode the plan is added to the run's
 * characters.json. What the checks compute is tested in tests/character-qc.test.ts. The foot-contact check of the run's
 * shot states is wired here too (what it computes: tests/foot-contact-check.test.ts). The film checks, previews, shot QC and
 * the report file are fakes (vi.mock), so no ffmpeg run or browser is needed; the spec is a scratch copy of a testbed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger.js';
import { outDir, paths } from '../src/core/paths.js';
import { buildTimeline } from '../src/core/timeline.js';
import { QUALITY } from '../src/engines/render/index.js';
import { summarize, type CheckResult } from '../src/engines/qc/index.js';
import { characterChecks, CHARACTER_CONTRACT_CHECK_ID, CHARACTER_DETAIL_PLAN_CHECK_ID } from '../src/pipeline/character-qc.js';
import { prepareCharacters, type CharacterPreparation } from '../src/pipeline/character-production.js';
import { openJournal } from '../src/pipeline/journal.js';
import { loadSpec, type HistoryEntry } from '../src/pipeline/production.js';
import type { RunContext } from '../src/pipeline/run-context.js';
import { loadState, saveState, type ShotState } from '../src/pipeline/state.js';
import { CONTACT_METRICS_VERSION, type FootContactSummary } from '../src/engines/character/index.js';
import { qcStage } from '../src/pipeline/stages/qc.js';

vi.mock('../src/engines/qc/index.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/engines/qc/index.js')>();
  return {
    ...o,
    runChecks: vi.fn(async () => [{ id: 'film-under-test', title: 'film', status: 'pass', detail: 'fake' }]),
    makePreviews: vi.fn(async () => ({})),
    writeReport: vi.fn(),
    summarize: vi.fn((_spec: unknown, _file: unknown, checks: CheckResult[]) => ({ status: checks.some((c) => c.status === 'fail') ? 'fail' : 'pass', checks })),
  };
});
vi.mock('../src/pipeline/shot-qc.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/shot-qc.js')>();
  return { ...o, runShotQc: vi.fn(async () => ({})), shotQcCheck: vi.fn(() => ({ id: 'shot-qc', title: 'shot QC', status: 'pass', detail: 'fake' })) };
});
vi.mock('../src/pipeline/character-qc.js', async (importOriginal) => {
  const o = await importOriginal<typeof import('../src/pipeline/character-qc.js')>();
  return { ...o, characterChecks: vi.fn(o.characterChecks) };
});

const ID = 'testbed-temporal-reference';
const RUNTIME = 'runtime-under-test';
const MODELS = { researcher: 'researcher-model-under-test' };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-qc-stage-characters-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  vi.mocked(characterChecks).mockClear();
});
afterEach(() => vi.unstubAllEnvs());

/** A foot-contact measurement within every limit, as a render records it. */
const FEET: FootContactSummary = {
  version: CONTACT_METRICS_VERSION,
  backend: 'threejs',
  locomotion: '2.0.0',
  pass: true,
  maxMm: { drift: 1, penetration: 0.5, lift: 0.5, ikError: 0.5, drag: 1 },
  discontinuities: 0,
  unexplainedLockLoss: 0,
  freshMismatchMm: 0,
  report: 'foot-contact.json',
};

let runs = 0;

/** A run of a scratch copy of the testbed that has rendered (every shot by Three.js), composed and is at QC; `--audio none`. */
async function atQc(): Promise<RunContext> {
  const dir = path.join(tmp, `run${++runs}`);
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(path.join(projects, ID), { recursive: true });
  fs.copyFileSync(path.join(paths.testbeds, ID, 'project.json'), path.join(projects, ID, 'project.json'));
  vi.stubEnv('FAE_PROJECTS_DIR', projects);
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(dir, 'out'));
  vi.stubEnv('FAE_CINEMATIC_IDENTITIES', '0');
  const spec = loadSpec(ID);
  const runId = `run-${runs}`;
  const dirs = outDir(ID);
  const shots: Record<string, ShotState> = Object.fromEntries(
    spec.shots.map((s) => [
      s.id,
      {
        key: `key-${s.id}`,
        file: path.join(dirs.shots, `${s.id}.mp4`),
        frames: 1,
        seconds: 0,
        msPerFrame: 1,
        errors: 0,
        renderedAt: '2026-12-20T00:00:00.000Z',
        backend: 'threejs',
        footContact: FEET,
      } satisfies ShotState,
    ]),
  );
  const prep = await prepareCharacters(spec, { quality: 'draft' });
  const entry: HistoryEntry = { runId, startedAt: new Date().toISOString(), status: 'running', quality: 'draft', stages: {} };
  return {
    projectId: ID,
    runId,
    spec,
    timeline: buildTimeline(spec),
    quality: QUALITY.draft,
    opts: { quality: 'draft', audio: 'none' },
    dirs,
    log: new Logger('qc-stage-characters', { quiet: true }),
    logFile: path.join(dirs.logs, `${runId}.jsonl`),
    entry,
    state: { shots: { draft: shots } } as unknown as RunContext['state'],
    journal: openJournal(ID, runId),
    runtimeHash: RUNTIME,
    renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
    decision: { scriptApproved: true, provider: 'flite' } as unknown as RunContext['decision'],
    finalFile: path.join(dirs.base, 'film.mp4'),
    shotFiles: spec.shots.map((s) => shots[s.id].file),
    subs: { assFile: path.join(dirs.base, 'subs.ass'), boxes: [] },
    // the models the render stage passed to the runtime (a preparation is frozen: a copy with known models)
    characters: { ...prep, models: MODELS } as CharacterPreparation,
  };
}

/** The checks the stage handed to the report. */
const reported = (): CheckResult[] => vi.mocked(summarize).mock.calls.at(-1)![2];
const charactersFile = (ctx: RunContext) => path.join(ctx.journal.dir, 'characters.json');

describe("the QC stage's character checks", () => {
  it("hands the render stage's preparation and the run to characterChecks once, reports its checks and keeps its continuity", async () => {
    const ctx = await atQc();
    await qcStage(ctx);
    expect(vi.mocked(characterChecks)).toHaveBeenCalledTimes(1);
    const input = vi.mocked(characterChecks).mock.calls[0][0];
    expect(input.characters).toBe(ctx.characters);
    expect(input.characters.models).toEqual(MODELS);
    expect(input).toMatchObject({ spec: ctx.spec, projectId: ID, quality: 'draft', qcDir: ctx.dirs.qc, base: ctx.dirs.base, runtime: RUNTIME });
    expect(input.shots).toBe(ctx.state.shots.draft);
    const out = await vi.mocked(characterChecks).mock.results[0].value;
    // the continuity QC judged is the one the run keeps, computed with the models the render stage used
    expect(ctx.continuity).toEqual(out.continuity);
    expect(ctx.continuity!.records.map((r) => r.shot)).toEqual(ctx.spec.shots.map((s) => s.id));
    const ids = reported().map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([CHARACTER_CONTRACT_CHECK_ID, 'continuity']));
    expect(ids).not.toContain(CHARACTER_DETAIL_PLAN_CHECK_ID);
    // after the backend checks, before shot QC
    expect(ids.indexOf(CHARACTER_CONTRACT_CHECK_ID)).toBeGreaterThan(ids.indexOf('render-backends'));
    expect(ids.indexOf('continuity')).toBeLessThan(ids.indexOf('shot-qc'));
    for (const c of reported().filter((x) => [CHARACTER_CONTRACT_CHECK_ID, 'continuity'].includes(x.id))) expect(c.status, c.id).toBe('pass');
    // without the validation mode the stage writes no characters.json of its own
    expect(fs.existsSync(charactersFile(ctx))).toBe(false);
  });

  it("in validation mode reports the plan check and adds the plan to the run's characters.json", async () => {
    const ctx = await atQc();
    vi.stubEnv('FAE_CHARACTER_DETAIL', 'validation');
    await qcStage(ctx);
    const out = await vi.mocked(characterChecks).mock.results[0].value;
    expect(out.detail).toBeDefined();
    expect('error' in out.detail!).toBe(false);
    expect(reported().map((c) => c.id)).toContain(CHARACTER_DETAIL_PLAN_CHECK_ID);
    const recorded = JSON.parse(fs.readFileSync(charactersFile(ctx), 'utf8'));
    expect(recorded).toEqual(JSON.parse(JSON.stringify({ ...ctx.characters!.record, detail: out.detail })));
  });

  it('records no plan when it could not be computed, and fails the check', async () => {
    const ctx = await atQc();
    vi.mocked(characterChecks).mockImplementationOnce(async (i) => {
      const r = await vi.importActual<typeof import('../src/pipeline/character-qc.js')>('../src/pipeline/character-qc.js');
      const base = await r.characterChecks({ ...i, env: {} });
      return { ...base, checks: [...base.checks, r.characterDetailPlanCheck({ error: 'planner refused under test' })], detail: { error: 'planner refused under test' } };
    });
    const rep = await qcStage(ctx);
    expect(reported().find((c) => c.id === CHARACTER_DETAIL_PLAN_CHECK_ID)?.status).toBe('fail');
    expect(rep.status).toBe('fail');
    expect(fs.existsSync(charactersFile(ctx))).toBe(false);
  });

  it('stops when the render stage left no preparation (a stage ran out of order)', async () => {
    const ctx = await atQc();
    delete ctx.characters;
    await expect(qcStage(ctx)).rejects.toThrow('run context: the character preparation is not set (a stage ran out of order)');
    expect(vi.mocked(characterChecks)).not.toHaveBeenCalled();
  });
});

describe("the QC stage's foot-contact check", () => {
  const feet = () => reported().find((c) => c.id === 'foot-contact');

  it('judges the measurement of every shot with characters and passes the film when all hold', async () => {
    const ctx = await atQc();
    const rep = await qcStage(ctx);
    const measured = ctx.spec.shots.filter((s) => s.characters.length).map((s) => s.id);
    expect(measured.length).toBeGreaterThan(0);
    expect(feet()).toMatchObject({ status: 'pass', data: { shots: Object.fromEntries(measured.map((id) => [id, FEET])) } });
    expect(rep.status).toBe('pass');
  });

  it('fails the film when a shot slides, and when a shot was not measured', async () => {
    for (const footContact of [{ ...FEET, maxMm: { ...FEET.maxMm, drift: 5.2 } }, undefined]) {
      const ctx = await atQc();
      const id = ctx.spec.shots.find((s) => s.characters.length)!.id;
      ctx.state.shots.draft[id].footContact = footContact;
      const rep = await qcStage(ctx);
      expect(feet()?.status).toBe('fail');
      expect(feet()?.detail).toContain(id);
      expect(rep.status).toBe('fail');
    }
  });

  it('reads the measurement a reused shot kept in the state file, and fails a reused shot from before it existed', async () => {
    const ctx = await atQc();
    const id = ctx.spec.shots.find((s) => s.characters.length)!.id;
    // the run that rendered the shot saved it; this run renders nothing and loads the state
    const rendered = { ...FEET, maxMm: { ...FEET.maxMm, lift: 2.75 } };
    ctx.state.shots.draft[id].footContact = rendered;
    saveState({ project: ID, shots: ctx.state.shots, stages: {} });
    ctx.state = loadState(ID);
    await qcStage(ctx);
    expect(feet()?.status).toBe('pass');
    expect((feet()?.data?.shots as Record<string, unknown>)[id]).toEqual(rendered);

    const old = loadState(ID);
    delete old.shots.draft[id].footContact;
    saveState(old);
    ctx.state = loadState(ID);
    await qcStage(ctx);
    expect(feet()).toMatchObject({ status: 'fail' });
    expect(feet()?.detail).toContain(`${id} no foot-contact measurement`);
  });
});
