/**
 * Register the film the run made (docs/production/adr/ADR-040-output-catalogue.md): a new catalogue version
 * (registerVersion: output/<id>/outputs/v<NNNN>-<quality>/ with the film, its captions, the derived preview and poster,
 * the QC and run evidence and a manifest), the run's evidence that it is registered (`evidence.registered`, the version
 * number), and the run's output record: file, sha256, size and duration, the film's encoding and validation, its path
 * in the output directory and its version. A film QC failed is registered too (`qc-failed`: kept as evidence, never
 * approvable). Drafts are no longer copied into history/ (draft-history.ts): the version directory is their copy.
 *
 * The version records how the film was made (docs/production/adr/ADR-042-quality-downgrades-metadata.md): the run's
 * resolved render configuration (a summary in the catalogue entry, `render-config.json` in the version directory) and
 * its downgrades. `render-config.json` and `render-report.json` are mandatory in the version directory: the run
 * journal is lost with the container, so without them the version would carry a hash and nothing it is the hash of.
 * The film registered is the film the compose stage validated: its SHA-256 is carried in the run context (and kept in
 * the journal's validation.json). An editing master made beside the film is named in the version's limitations; the
 * version directory does not hold it yet (the catalogue has no input for it).
 */
import fs from 'node:fs';
import path from 'node:path';
import { recordedPath } from '../../core/paths.js';
import { probe } from '../../lib/media/ffmpeg.js';
import { PermanentError, type EngineVersion } from '../cache.js';
import { registerVersion, storedPath, type CatalogueEntry, type RegisterInput } from '../catalogue.js';
import { limitationsOf } from '../deliver.js';
import { runDir } from '../journal.js';
import { RENDER_CONFIG_FILE, catalogueRenderConfig, noteDowngrades, writeRenderConfig } from '../render-config.js';
import { fileSha256, filmStates, loadRecord, scriptHash, type HistoryEntry } from '../production.js';
import { needs, type RunContext } from '../run-context.js';
import { shotFile } from '../state.js';
import { silentRun } from './audio.js';
import { composedOutput } from './compose.js';

/** The runs this one resumed, nearest first (`resumeOf`, followed through the record). */
function resumeChain(history: HistoryEntry[], first: string | undefined): string[] {
  const chain: string[] = [];
  for (let r = first; r && !chain.includes(r); r = history.find((h) => h.runId === r)?.resumeOf) chain.push(r);
  return chain;
}

/** What the catalogue records of each shot of the film (its state at this quality). */
function shotsOf(ctx: RunContext): CatalogueEntry['shots'] {
  const states = ctx.state.shots[ctx.opts.quality] ?? {};
  return ctx.spec.shots.flatMap((s) => {
    const st = states[s.id];
    if (!st) return [];
    const file = shotFile(ctx.dirs.shots, ctx.opts.quality, s.id);
    return [
      {
        id: s.id,
        environment: s.environment.template,
        backend: st.backend ?? 'threejs',
        ...(st.fallback ? { fallback: st.fallback } : {}),
        frames: st.frames,
        key: st.key,
        intermediateSha256: st.sha256 ?? (fs.existsSync(file) ? fileSha256(file) : 'unknown'),
        ...(st.frameSet?.manifestSha256 ? { framesManifestSha256: st.frameSet.manifestSha256 } : {}),
        ...(st.frameSet?.reused ? { resumedFrames: st.frameSet.reused } : {}),
      },
    ];
  });
}

/**
 * The SHA-256 the compose stage computed when it validated the film (runs/<runId>/validation.json), or undefined when
 * the journal does not have it (the journal is evidence only: compose never fails for a journal it cannot write).
 */
function validatedSha256(journalDir: string): string | undefined {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(journalDir, 'validation.json'), 'utf8')) as { facts?: { sha256?: unknown } };
    return typeof v.facts?.sha256 === 'string' ? v.facts.sha256 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The run's evidence files the version directory must hold (runs/<runId>/): the resolved render configuration, written
 * again from the run context when the journal lost it, and the render report the runner wrote before this stage.
 * Either missing is a permanent error: a version without them could not say how its film was made.
 */
export function assertRunEvidence(ctx: Pick<RunContext, 'projectId' | 'runId' | 'journal' | 'renderConfig'>, journalDir: string): void {
  const configFile = path.join(journalDir, RENDER_CONFIG_FILE);
  if (!fs.existsSync(configFile)) {
    if (!ctx.renderConfig) throw new PermanentError(`the run has no render configuration (${RENDER_CONFIG_FILE}): it is not registered`);
    try {
      writeRenderConfig(ctx, ctx.renderConfig);
    } catch (e) {
      throw new PermanentError(`the run's ${RENDER_CONFIG_FILE} could not be written: it is not registered (${(e as Error).message.slice(0, 300)})`, { cause: e });
    }
  }
  if (!fs.existsSync(path.join(journalDir, 'render-report.json')))
    throw new PermanentError('the run has no render report (render-report.json, written by the runner before this stage): it is not registered');
}

export async function registerStage(ctx: RunContext): Promise<NonNullable<HistoryEntry['output']>> {
  const { projectId, opts, runId, spec, dirs, entry, timeline, log } = ctx;
  const finalFile = needs(ctx.finalFile, 'the film');
  const report = needs(ctx.report, 'the QC report');
  const composed = needs(ctx.composed, 'the validated film (the compose stage)');
  const recorded = needs(entry.engine, 'the engine versions');
  const engine: EngineVersion = { ...recorded, engines: recorded.engines ?? {} };
  const journalDir = runDir(projectId, runId);
  const sha256 = fileSha256(finalFile);
  // the film registered is the film that was validated: nothing may have written it since (QC only reads it). The run
  // context carries its SHA-256; the journal's copy is the fallback for a context without it
  const validated = composed.sha256 || validatedSha256(journalDir);
  if (validated !== undefined && validated !== sha256)
    throw new PermanentError(`the film changed after its validation (sha256 ${sha256.slice(0, 12)}… now, ${validated.slice(0, 12)}… when validated): it is not registered`);
  if (validated === undefined) log.warn('the run has no SHA-256 of the validated film: the film registered is not compared with the one validated');
  assertRunEvidence(ctx, journalDir);
  const p = await probe(finalFile);
  const output: NonNullable<HistoryEntry['output']> = {
    file: recordedPath(finalFile),
    sha256,
    bytes: Number(p.format.size),
    duration: Number(p.format.duration),
    ...composedOutput(ctx),
    path: storedPath(finalFile),
  };

  // what the version's manifest says about the film: the four states and the limitations, as a delivery would
  const record = loadRecord(projectId);
  const made = { ...entry, qc: report.status, production: report.production, output };
  const states = filmStates({ ...record, history: [...record.history.filter((h) => h.runId !== runId), made] }, scriptHash(spec));
  const shots = shotsOf(ctx);
  const loudness = report.checks.find((c) => c.id === 'loudness')?.data?.integrated;
  const cycles = Object.values(ctx.state.shots[opts.quality] ?? {}).find((s) => s.backend === 'cycles' && s.cycles?.blender);
  const downgrades = ctx.renderConfig ? noteDowngrades(ctx) : (entry.downgrades ?? []);
  // the editing master beside the film (not in the version directory: the catalogue has no input for it yet)
  const master = composed.master
    ? [
        `Editing master ${composed.master.preset} made beside the film (${storedPath(composed.master.file)}, sha256 ${composed.master.sha256}); it is not in the version directory, and the next compose of this film replaces or removes it.`,
      ]
    : [];
  const input: RegisterInput = {
    project: projectId,
    title: spec.title,
    archiveNumber: spec.archiveNumber,
    runId,
    resumeOf: resumeChain(record.history, entry.resumeOf),
    createdAt: entry.startedAt,
    completedAt: composed.validation.at,
    quality: opts.quality,
    profile: entry.profile ?? { version: 'unknown', hash: 'unknown' },
    ...(ctx.renderConfig ? { renderConfig: catalogueRenderConfig(ctx.renderConfig, Object.fromEntries(shots.map((s) => [s.id, s.backend]))) } : {}),
    downgrades,
    shots,
    specHash: entry.specHash ?? scriptHash(spec),
    scriptApproved: entry.scriptApproved ?? ctx.decision?.scriptApproved ?? false,
    narration: entry.narration ? { provider: entry.narration.provider, tiers: [...entry.narration.tiers], production: entry.narration.production } : null,
    audio: {
      present: entry.audio?.present ?? !silentRun(opts),
      ...(entry.audio?.reason ? { reason: entry.audio.reason } : {}),
      ...(typeof loudness === 'number' && Number.isFinite(loudness) ? { integratedLufs: loudness } : {}),
    },
    engine,
    encoder: composed.encoding,
    ...(cycles?.cycles ? { blender: { version: cycles.cycles.blender, role: 'render' } } : {}),
    qc: { status: report.status, production: report.production, qcEngine: `qc@${engine.engines.qc ?? 'unknown'}` },
    film: {
      file: finalFile,
      sha256: output.sha256,
      validation: composed.validation,
      facts: {
        width: spec.format.width,
        height: spec.format.height,
        fps: timeline.fps,
        duration: timeline.duration,
        frames: timeline.totalFrames,
        audio: silentRun(opts) ? 'none' : 'mix',
        ...(spec.delivery?.color ? { color: spec.delivery.color } : {}),
      },
    },
    captions: finalFile.replace(/\.mp4$/, '.srt'),
    qcDir: dirs.qc,
    runDir: journalDir,
    posterAt: spec.delivery?.poster?.at,
    states,
    limitations: [...limitationsOf(made, report.checks, states, true), ...master],
    retention: { frames: shots.length && Object.values(ctx.state.shots[opts.quality] ?? {}).some((s) => s.frameSet?.mode === 'png') ? 'kept' : 'deleted' },
  };
  const v = await registerVersion(input);
  for (const problem of v.problems) log.warn(`registration: ${problem}`);
  log.info(`registered as version ${v.entry.version} (${v.entry.status})`, {
    dir: storedPath(v.dir),
    film: v.linked ? 'hard link' : 'copy',
    outputs: v.entry.outputs.length,
    ...(v.superseded.length ? { superseded: v.superseded } : {}),
    ...(v.pruned.length ? { pruned: v.pruned } : {}),
  });
  output.version = v.entry.version;
  entry.evidence = { ...entry.evidence, registered: v.entry.version };
  return output;
}
