/**
 * The register stage (src/pipeline/stages/register.ts, ADR-040) on a film the compose stage made: the film becomes a
 * catalogue version, the run's output record names it (`version`, `path`) and the run's evidence says it is registered;
 * a film that changed after its validation is not registered; a film QC failed is registered as `qc-failed`. The version
 * records how the film was made (ADR-042): the render configuration (summary and render-config.json) and the
 * downgrades; a run without its render report is not registered.
 *
 * No renderer: the shots are test patterns (tests/film-fixtures.ts), so this runs wherever ffmpeg does. The project is
 * a scratch copy in its own FAE_PROJECTS_DIR and FAE_OUTPUT_DIR.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger, type LogLevel } from '../src/core/logger.js';
import { outDir, projectDir } from '../src/core/paths.js';
import { buildTimeline } from '../src/core/timeline.js';
import type { ProductionSpec } from '../src/core/schema.js';
import { buildSubtitles } from '../src/engines/editing/index.js';
import type { QcReport } from '../src/engines/qc/index.js';
import { PermanentError } from '../src/pipeline/cache.js';
import { catalogueFile, filmOf, readCatalogue, resolveStoredPath, verifyVersion, versionDirOf } from '../src/pipeline/catalogue.js';
import { listDrafts } from '../src/pipeline/draft-history.js';
import { REQUIRED_EVIDENCE } from '../src/pipeline/evidence.js';
import { openJournal, writeRunFile } from '../src/pipeline/journal.js';
import { loadRenderConfig } from '../src/core/config.js';
import { resolveRenderConfig } from '../src/pipeline/render-config.js';
import { fileSha256, scriptHash, type HistoryEntry } from '../src/pipeline/production.js';
import type { RunContext, RunOptions } from '../src/pipeline/run-context.js';
import { composeStage } from '../src/pipeline/stages/compose.js';
import { registerStage } from '../src/pipeline/stages/register.js';
import { encodeShot, makeMix, twoShotSpec } from './film-fixtures.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-register-stage-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ID = 'testbed-temporal-reference';
const ENGINE = { engine: '0.0.0-test', git: 'test', dirty: false, runtime: 'runtime-hash', node: process.version, engines: { qc: '1.2.3' } };

/** A logger that keeps what it is told. */
class Recorder extends Logger {
  records: Array<{ level: LogLevel; msg: string }> = [];
  constructor() {
    super('test', { quiet: true });
  }
  override log(level: LogLevel, msg: string) {
    this.records.push({ level, msg });
  }
}

let n = 0;
/**
 * A run up to the register stage: two test-pattern shots composed by the compose stage (so the film is validated and
 * the run's journal has its validation), and the QC report of the run with the files QC writes.
 */
async function ready(o: { entry?: Partial<HistoryEntry>; qc?: Partial<QcReport>; spec?: ProductionSpec } = {}): Promise<RunContext & { log: Recorder; finalFile: string }> {
  const spec = o.spec ?? twoShotSpec();
  const timeline = buildTimeline(spec);
  const dirs = outDir(ID);
  const runId = `run-${++n}`;
  fs.mkdirSync(dirs.edit, { recursive: true });
  const shotFiles = timeline.shots.map((s) => encodeShot(path.join(tmp, `${runId}-${s.id}.mp4`), { width: 72, height: 128, fps: 30, frames: s.renderFrames }));
  const assFile = path.join(dirs.edit, 'film.ass');
  fs.writeFileSync(assFile, buildSubtitles(spec, timeline, []).ass);
  fs.writeFileSync(path.join(dirs.edit, 'captions.srt'), `1\n00:00:00,200 --> 00:00:00,700\ncaptions of ${runId}\n`);
  const entry = { runId, startedAt: new Date().toISOString(), status: 'running', quality: 'draft', stages: {}, engine: ENGINE, specHash: scriptHash(spec), ...o.entry } as HistoryEntry;
  const shots = Object.fromEntries(
    timeline.shots.map((s, i) => [
      s.id,
      { key: `key-${s.id}`, file: shotFiles[i], frames: s.renderFrames, seconds: 1, msPerFrame: 30, errors: 0, renderedAt: entry.startedAt, sha256: fileSha256(shotFiles[i]) },
    ]),
  );
  const ctx = {
    projectId: ID,
    runId,
    spec,
    timeline,
    quality: {} as RunContext['quality'],
    opts: { quality: 'draft' } as RunOptions,
    dirs,
    log: new Recorder(),
    logFile: path.join(tmp, 'log.jsonl'),
    entry,
    state: { project: ID, shots: { draft: shots }, stages: {} },
    journal: openJournal(ID, runId),
    renderStats: { rendered: [], cached: [], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' },
    decision: { allowed: true, provider: 'flite', override: false, warnings: [], scriptApproved: false },
    shotFiles,
    subs: { assFile, boxes: [] },
    sound: { mixFile: makeMix(path.join(tmp, `${runId}-mix.wav`), timeline.duration) } as RunContext['sound'],
  } as unknown as RunContext & { log: Recorder; finalFile: string };
  ctx.finalFile = await composeStage(ctx);
  // what the runner does around the stages: the resolved configuration, and the render report before register
  ctx.renderConfig = resolveRenderConfig(spec, ctx.opts, { render: loadRenderConfig(), env: {} });
  writeRunFile(ctx, 'render-report.json', { schema: 'test-render-report', runId });
  writeRunFile(ctx, 'characters.json', { schema: 'test-characters', runId }); // the render stage writes it
  const report: QcReport = {
    project: ID,
    title: spec.title,
    generatedAt: new Date().toISOString(),
    status: 'warn',
    production: { state: 'blocked', blockers: ['script not approved by the user'] },
    file: ctx.finalFile,
    checks: [{ id: 'loudness', title: 'Loudness', status: 'pass', detail: '-14.2 LUFS', data: { integrated: -14.2 } }] as QcReport['checks'],
    previews: {},
    ...o.qc,
  };
  fs.mkdirSync(dirs.qc, { recursive: true });
  fs.writeFileSync(path.join(dirs.qc, 'report.json'), JSON.stringify({ status: report.status, production: report.production }, null, 2));
  fs.writeFileSync(path.join(dirs.qc, 'report.md'), `# QC of ${runId}: ${report.status}\n`);
  ctx.report = report;
  return ctx;
}

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(tmp, 'case-'));
  vi.stubEnv('FAE_PROJECTS_DIR', path.join(root, 'projects'));
  vi.stubEnv('FAE_OUTPUT_DIR', path.join(root, 'out'));
  fs.mkdirSync(projectDir(ID), { recursive: true });
  expect(projectDir(ID).startsWith(tmp)).toBe(true);
});
afterEach(() => vi.unstubAllEnvs());

describe('register stage', () => {
  it('registers the composed film as version 1: the output record, the evidence and the catalogue entry', async () => {
    const ctx = await ready();
    const film = ctx.finalFile;
    const output = await registerStage(ctx);

    // the run's output record: the film where it is in the output directory, and the version it became
    expect(output).toMatchObject({
      file: `$FAE_OUTPUT_DIR/${ID}/final/${ID}.draft.mp4`,
      path: `${ID}/final/${ID}.draft.mp4`,
      sha256: fileSha256(film),
      bytes: fs.statSync(film).size,
      version: 1,
      encoding: { video: 'review-h264@1.0.0', audio: 'audio-aac@1.0.0' },
      validation: { ok: true, failed: [] },
    });
    expect(output.duration).toBeCloseTo(ctx.timeline.duration, 1);
    expect(output).not.toHaveProperty('archived');
    expect(listDrafts(ID)).toEqual([]); // the draft history is not written: the version directory is the copy

    // the run's evidence: everything a finished run needs is there once QC records its verdict
    expect(ctx.entry.evidence).toMatchObject({ video: { ok: true }, registered: 1 });
    expect(REQUIRED_EVIDENCE.filter((e) => !(e in ctx.entry.evidence!))).toEqual(['qc']);

    // the catalogue entry: what the run was
    expect(catalogueFile(ID)).toBe(path.join(projectDir(ID), 'catalogue.json'));
    const catalogue = readCatalogue(ID)!;
    expect(catalogue.nextVersion).toBe(2);
    const v1 = catalogue.entries[0];
    expect(v1).toMatchObject({
      id: `${ID}@v1`,
      version: 1,
      runId: ctx.runId,
      resumeOf: [],
      title: ctx.spec.title,
      archiveNumber: ctx.spec.archiveNumber,
      createdAt: ctx.entry.startedAt,
      completedAt: output.validation!.at,
      quality: 'draft',
      specHash: scriptHash(ctx.spec),
      scriptApproved: false,
      narration: null,
      audio: { present: true, integratedLufs: -14.2 },
      engine: ENGINE,
      encoder: output.encoding,
      qc: { status: 'warn', production: { state: 'blocked', blockers: ['script not approved by the user'] }, qcEngine: 'qc@1.2.3' },
      status: 'review',
      deliveries: [],
      retention: { frames: 'deleted' },
    });
    expect(v1.shots).toEqual(
      ctx.timeline.shots.map((s, i) => ({
        id: s.id,
        environment: ctx.spec.shots[i].environment.template,
        backend: 'threejs',
        frames: s.renderFrames,
        key: `key-${s.id}`,
        intermediateSha256: fileSha256(ctx.shotFiles![i]),
      })),
    );
    expect(v1.statusHistory.map((h) => [h.from, h.to, h.reason])).toEqual([[null, 'review', 'registered (QC warn)']]);
    expect(JSON.stringify(catalogue)).not.toContain(tmp);

    // the version directory: the film (the working copy's inode), its captions, the derived files, the run's evidence
    const dir = resolveStoredPath(versionDirOf(v1)!);
    expect(fs.readdirSync(dir).sort()).toEqual(
      [
        `${ID}-v0001-draft.mp4`,
        `${ID}-v0001-draft.srt`,
        `${ID}-v0001-poster.png`,
        `${ID}-v0001-preview.mp4`,
        'characters.json',
        'manifest.json',
        'qc-report.json',
        'qc-report.md',
        'render-config.json',
        'render-report.json',
        'validation.json',
      ].sort(),
    );
    expect(filmOf(v1)).toMatchObject({ sha256: output.sha256, linked: true, width: 72, height: 128, validation: { ok: true } });
    expect(fs.statSync(resolveStoredPath(filmOf(v1)!.path)).ino).toBe(fs.statSync(film).ino);
    expect(v1.outputs.find((x) => x.kind === 'preview')).toMatchObject({ width: 36, height: 64, validation: { ok: true } });
    expect(v1.outputs.find((x) => x.kind === 'poster')).toMatchObject({ width: 72, height: 128, validation: { ok: true } });
    expect(fs.readFileSync(path.join(dir, `${ID}-v0001-draft.srt`), 'utf8')).toContain(`captions of ${ctx.runId}`);
    expect(v1.qc.reportSha256).toBe(fileSha256(path.join(dir, 'qc-report.json')));
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ schema: 'fae.output/1', project: ID, version: 1, runId: ctx.runId, quality: 'draft', specHash: scriptHash(ctx.spec) });
    expect(manifest.limitations.length).toBeGreaterThan(0); // an unapproved draft says what it is not

    // how the film was made: the resolved configuration (its summary, its file) and the downgrades
    // (frames: the draft tier keeps them, config/render.json frames.persist; ADR-037, activation 2026-12-21)
    const rc = ctx.renderConfig!;
    expect(v1.renderConfig).toEqual({ version: rc.version, hash: rc.hash, width: 72, height: 128, fps: 30, aspect: '9:16', backends: { threejs: 2, cycles: 0 }, frames: 'png' });
    expect(manifest.renderConfig).toEqual(v1.renderConfig);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'render-config.json'), 'utf8'))).toEqual(rc);
    // and how its characters were made (VER-5: the run journal, where it was only, is lost with the container)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'characters.json'), 'utf8'))).toEqual({ schema: 'test-characters', runId: ctx.runId });
    expect(v1.outputs.find((x) => x.path.endsWith('/characters.json'))?.kind).toBe('characters');
    expect(v1.downgrades.map((d) => [d.kind, d.requested, d.used])).toEqual([['quality-tier', 'final', 'draft']]);
    expect(ctx.entry.downgrades).toEqual(v1.downgrades);

    expect(ctx.log.records.filter((r) => r.level === 'info').map((r) => r.msg)).toContain('registered as version 1 (review)');
    expect(ctx.log.records.filter((r) => r.level === 'warn')).toEqual([]);
  }, 60_000);

  // Regression (review of VER-5): the reason a shot fell back from Cycles names the Blenders tried, by their absolute
  // paths, and the version's catalogue entry (projects/<id>/catalogue.json, committed) recorded it as it is
  it('records why a shot fell back without a local directory', async () => {
    vi.stubEnv('HOME', path.join(tmp, 'someone'));
    const ctx = await ready();
    const tried = (home: string) => `no usable Blender ≥ 4.2.0 (tried: ${home}/tools/blender (FAE_BLENDER): does not exist)`;
    ctx.state.shots.draft!.S01.fallback = tried(path.join(tmp, 'someone'));
    await registerStage(ctx);
    expect(readCatalogue(ID)!.entries[0].shots.map((s) => s.fallback)).toEqual([tried('~'), undefined]);
    expect(fs.readFileSync(catalogueFile(ID), 'utf8')).not.toContain(tmp);
  }, 60_000);

  it('does not register a film that changed after its validation', async () => {
    const ctx = await ready();
    const film = ctx.finalFile;
    // another film takes the working copy's place (a rename, as every writer there does) after the compose stage validated it
    const other = path.join(tmp, `other-${ctx.runId}.mp4`);
    fs.copyFileSync(film, other);
    fs.appendFileSync(other, Buffer.from([0, 0, 0, 12, 0x66, 0x72, 0x65, 0x65, 1, 2, 3, 4])); // a `free` box: still a film that plays
    fs.renameSync(other, film);

    const refused = await registerStage(ctx).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(PermanentError);
    expect((refused as Error).message).toMatch(/the film changed after its validation \(sha256 [0-9a-f]{12}… now, [0-9a-f]{12}… when validated\): it is not registered/);
    expect((refused as Error).message).not.toContain(tmp);
    expect(readCatalogue(ID)).toBeUndefined(); // no number reserved, nothing written
    expect(fs.existsSync(outDir(ID).outputs) ? fs.readdirSync(outDir(ID).outputs) : []).toEqual([]);
    expect(ctx.entry.evidence?.registered).toBeUndefined();
  }, 60_000);

  it('registers a film whose journal lost its validation: the journal is evidence, not authority', async () => {
    const ctx = await ready();
    fs.rmSync(path.join(outDir(ID).runs, ctx.runId, 'validation.json'));
    const output = await registerStage(ctx);
    expect(output.version).toBe(1);
    // the version's own validation.json has the film's validation all the same (made again from the linked film)
    const v1 = readCatalogue(ID)!.entries[0];
    expect(filmOf(v1)!.validation).toMatchObject({ ok: true });
    expect(v1.outputs.map((x) => x.kind)).toContain('validation');
    // the run context carries the validated film's SHA-256: the film was compared all the same, nothing to warn about
    expect(ctx.composed!.sha256).toBe(output.sha256);
    expect(ctx.log.records.filter((r) => r.level === 'warn')).toEqual([]);
  }, 60_000);

  it('does not register a film that changed after its validation when the journal lost its validation (the context has its SHA-256)', async () => {
    // before the context carried the SHA-256, a lost validation.json let a changed film through with a warning
    const ctx = await ready();
    fs.rmSync(path.join(outDir(ID).runs, ctx.runId, 'validation.json'));
    const other = path.join(tmp, `other-${ctx.runId}.mp4`);
    fs.copyFileSync(ctx.finalFile, other);
    fs.appendFileSync(other, Buffer.from([0, 0, 0, 12, 0x66, 0x72, 0x65, 0x65, 1, 2, 3, 4]));
    fs.renameSync(other, ctx.finalFile);
    const refused = await registerStage(ctx).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(PermanentError);
    expect((refused as Error).message).toMatch(/the film changed after its validation/);
    expect(readCatalogue(ID)).toBeUndefined();
  }, 60_000);

  // Regression (ENC-1): the version only named the master in its limitations, with a path the next compose replaces.
  it('puts the editing master the compose stage made into the version directory, where the next compose leaves it (ADR-042)', async () => {
    const spec = twoShotSpec({}, { delivery: { outputs: ['master-prores@1.0.0'] } });
    const ctx = await ready({ spec });
    const made = ctx.composed!.master!;
    const sha256 = fileSha256(made.file);
    await registerStage(ctx);
    const v1 = readCatalogue(ID)!.entries[0];
    const name = `${ID}-v0001-master.mov`;
    const out = v1.outputs.find((x) => x.kind === 'master')!;
    expect(out).toMatchObject({
      path: `${versionDirOf(v1)}/${name}`,
      sha256,
      linked: true,
      container: 'mov',
      codec: 'prores',
      width: 72,
      height: 128,
      audio: true,
      validation: { ok: true, failed: [] },
    });
    expect(out.frameCount).toBe(filmOf(v1)!.frameCount);
    expect(v1.missing).toBeUndefined();
    const file = resolveStoredPath(out.path);
    expect(fs.statSync(file).ino).toBe(fs.statSync(made.file).ino); // the master costs its bytes once
    const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'manifest.json'), 'utf8'));
    expect(manifest.files).toContainEqual({ path: name, sha256, bytes: fs.statSync(file).size });
    expect(manifest.limitations.join('\n')).not.toMatch(/master/i);
    expect(JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'validation.json'), 'utf8')).master).toMatchObject({ composed: { ok: true }, copy: { file: name, ok: true } });
    expect((await verifyVersion(ID, 1)).versions[0]).toMatchObject({ failures: [], validations: expect.arrayContaining([expect.objectContaining({ kind: 'master', ok: true })]) });

    // the next run of the film makes no master and removes the one beside the film: version 1 keeps its own
    const next = await ready();
    expect(fs.existsSync(made.file)).toBe(false);
    await registerStage(next);
    expect(fileSha256(file)).toBe(sha256);
    expect(readCatalogue(ID)!.entries[1].outputs.map((x) => x.kind)).not.toContain('master');
  }, 90_000);

  it('registers the film without a master that is no longer the validated one, and says so', async () => {
    const ctx = await ready({ spec: twoShotSpec({}, { delivery: { outputs: ['master-prores@1.0.0'] } }) });
    const { file } = ctx.composed!.master!;
    fs.copyFileSync(file, `${file}.other`);
    fs.appendFileSync(`${file}.other`, Buffer.from([0, 0, 0, 12, 0x66, 0x72, 0x65, 0x65, 1, 2, 3, 4]));
    fs.renameSync(`${file}.other`, file);
    expect((await registerStage(ctx)).version).toBe(1);
    const v1 = readCatalogue(ID)!.entries[0];
    expect(v1.outputs.map((x) => x.kind)).not.toContain('master');
    expect(v1.missing).toEqual([{ kind: 'master', reason: expect.stringMatching(/^it is not the validated master: /) }]);
    expect(fs.readdirSync(resolveStoredPath(versionDirOf(v1)!)).filter((f) => f.endsWith('.mov'))).toEqual([]);
    expect(ctx.log.records.filter((r) => r.level === 'warn').map((r) => r.msg)).toEqual([expect.stringMatching(/^registration: master: it is not the validated master/)]);
    expect((await verifyVersion(ID, 1)).versions[0].failures).toEqual([]);
  }, 90_000);

  it('writes render-config.json again when the journal lost it, and refuses a run without its render report', async () => {
    const ctx = await ready();
    const run = path.join(outDir(ID).runs, ctx.runId);
    expect(fs.existsSync(path.join(run, 'render-config.json'))).toBe(false); // the runner writes it; this test did not
    fs.rmSync(path.join(run, 'render-report.json'));
    const refused = await registerStage(ctx).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(PermanentError);
    expect((refused as Error).message).toMatch(/no render report \(render-report\.json/);
    expect(readCatalogue(ID)).toBeUndefined(); // refused before a number was reserved
    // the configuration was written again from the run context; with the report back the film is registered
    expect(JSON.parse(fs.readFileSync(path.join(run, 'render-config.json'), 'utf8')).hash).toBe(ctx.renderConfig!.hash);
    writeRunFile(ctx, 'render-report.json', { schema: 'test-render-report', runId: ctx.runId });
    expect((await registerStage(ctx)).version).toBe(1);

    // a run without a resolved configuration (none in the context, none in the journal) is not registered either
    const bare = await ready();
    bare.renderConfig = undefined;
    await expect(registerStage(bare)).rejects.toThrow(/no render configuration \(render-config\.json\)/);
  }, 60_000);

  it('registers a film QC failed as qc-failed: kept as evidence, and the run still names its version', async () => {
    const ctx = await ready({ qc: { status: 'fail', production: { state: 'blocked', blockers: ['FAIL Loudness'] } } });
    const output = await registerStage(ctx);
    expect(output.version).toBe(1);
    expect(ctx.entry.evidence?.registered).toBe(1);
    const v1 = readCatalogue(ID)!.entries[0];
    expect(v1).toMatchObject({ status: 'qc-failed', qc: { status: 'fail' } });
    expect(v1.statusHistory.map((h) => h.to)).toEqual(['qc-failed']);
    expect(ctx.log.records.map((r) => r.msg)).toContain('registered as version 1 (qc-failed)');
  }, 60_000);

  it('a second run registers version 2 beside version 1, whose film keeps its inode; a resumed run names the runs it resumed', async () => {
    const first = await ready();
    await registerStage(first);
    const v1Film = resolveStoredPath(filmOf(readCatalogue(ID)!.entries[0])!.path);
    const before = fs.statSync(v1Film);
    const v1Sha = fileSha256(v1Film);

    // the record of two earlier runs, the later one a resume of the earlier; this run resumes the later
    fs.writeFileSync(
      path.join(projectDir(ID), 'production.json'),
      JSON.stringify({
        project: ID,
        approvals: {},
        history: [
          { runId: 'run-a', startedAt: '2026-01-01T00:00:00.000Z', status: 'failed', quality: 'draft', stages: {} },
          { runId: 'run-b', startedAt: '2026-01-02T00:00:00.000Z', status: 'interrupted', quality: 'draft', stages: {}, resumeOf: 'run-a' },
        ],
      }),
    );
    const second = await ready({ entry: { resumeOf: 'run-b' } });
    const output = await registerStage(second);
    expect(output.version).toBe(2);
    expect(second.entry.evidence?.registered).toBe(2);

    const catalogue = readCatalogue(ID)!;
    expect(catalogue.entries.map((e) => [e.version, e.status])).toEqual([
      [1, 'superseded'],
      [2, 'review'],
    ]);
    expect(catalogue.entries[1].resumeOf).toEqual(['run-b', 'run-a']);
    // version 1: the same inode and bytes, although the working copy was replaced; version 2 is the new working copy
    const after = fs.statSync(v1Film);
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    expect(fileSha256(v1Film)).toBe(v1Sha);
    expect(fs.statSync(second.finalFile).ino).not.toBe(before.ino);
    expect(fs.statSync(resolveStoredPath(filmOf(catalogue.entries[1])!.path)).ino).toBe(fs.statSync(second.finalFile).ino);
  }, 60_000);
});
