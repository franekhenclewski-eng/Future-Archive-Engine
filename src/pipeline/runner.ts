/**
 * Production runner — executes the pipeline for one project, resumably.
 *
 *  validate → script-approval → runtime → framing (preflight, no rendering) → render (parallel, cached per shot)
 *  → audio → captions → compose → qc → film-approval
 *
 * Every stage is idempotent and keyed by a content hash, so re-running after a
 * crash, a closed cloud session or a single edited shot only redoes what changed.
 * Shot cache keys cover only what changes pixels (see cache.ts): editing narration,
 * captions, overlays or sound never re-renders 3D. Cached shot files are verified
 * (frame count, size, checksum) before reuse. Failed shot renders are retried with a
 * fresh browser session; transient audio/caption/compose failures are retried once.
 * Parallel workers are capped by CPU and by available memory.
 */
import { runShotQc, shotQcCheck } from './shot-qc.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import { buildTimeline, type Timeline } from '../core/timeline.js';
import { Logger } from '../core/logger.js';
import { outDir, projectDir, recordedPath, withoutLocalPaths } from '../core/paths.js';
import { validateSpec, renderScript, critiqueSpec } from '../engines/story/index.js';
import { ensureRuntimeBuilt, RuntimeSession, renderShot, type RenderShotResult } from '../engines/render/host/index.js';
import { QUALITY, QUALITY_VERSIONS, WORKER_MEMORY_MB, assertDeliveryProfile, profileHash, type QualityName } from '../engines/render/index.js';
import { hasFfmpeg, probe } from '../lib/media/ffmpeg.js';
import { buildSoundtrack } from '../engines/audio/index.js';
import { buildSubtitles, composeFilm } from '../engines/editing/index.js';
import { runChecks, makePreviews, summarize, writeReport, type QcReport } from '../engines/qc/index.js';
import { approve, fileSha256, loadRecord, markInterruptedRuns, recordedHost, saveRecord, scriptHash, type HistoryEntry } from './production.js';
import { DIR_LOCK_FILE, dirLockHolder, withDirLock, type DirLockOwner } from './dir-lock.js';
import { assertEnginesCompatible } from './engines.js';
import { decideRun } from './policy.js';
import { framingPreflight } from './framing.js';
import { loadSeriesConfig } from '../core/config.js';
import { renderShotCycles } from '../engines/cycles/index.js';
import { backendChecks, planBackends } from './backends.js';
import { prepareIdentityModels, shotModels } from './identity-models.js';
import { ensureGeneratedBodies } from './generated-bodies.js';
import { archiveDraft } from './draft-history.js';
import { PermanentError, availableMemoryMB, engineVersion, planWorkers, verifyShotFile, visualShotKey, withRetries } from './cache.js';

export const STAGES = ['validate', 'script-approval', 'runtime', 'framing', 'render', 'audio', 'captions', 'compose', 'qc', 'film-approval'] as const;
export type StageName = (typeof STAGES)[number];

export interface RunOptions {
  quality: QualityName;
  workers?: number;
  /** Force re-render of these shots (or all if true). */
  force?: boolean | string[];
  /** Record script approval for the current spec (the operator — a person — explicitly passed --yes). */
  approveScript?: { by: string };
  /** Explicit narration provider for this run (e.g. "flite" for a scratch draft). Final quality refuses scratch voices. */
  narration?: string;
  /** Render only these shots (with stopAfter 'render'); others are left as they are. */
  only?: string[];
  stopAfter?: StageName;
  log?: Logger;
}

export interface ShotState {
  key: string;
  file: string;
  frames: number;
  seconds: number;
  msPerFrame: number;
  errors: number;
  renderedAt: string;
  sha256?: string;
  width?: number;
  height?: number;
  /** scene diagnostics from the runtime */
  scene?: { meshes: number; triangles: number; lights: number; unknownTracks: string[]; runtimeErrors: string[] };
  /** character framing samples (QC) */
  framing?: RenderShotResult['framing'];
  /** which backend drew the shot (absent = threejs, for records written before the hybrid pipeline) */
  backend?: 'threejs' | 'cycles';
  /** Cycles only: profile, device, Blender and the adapter's report (timings, identity hashes, contact, warnings) */
  cycles?: {
    profile: string;
    device: string;
    blender: string;
    samples: number;
    renderSize: [number, number];
    buildSeconds: number;
    secondsPerFrame: number;
    identities: Record<string, string>;
    contactMaxMm: number | null;
    warnings: string[];
  };
  /** set when the spec asked for another backend and the shot was drawn by Three.js instead */
  fallback?: string;
}

interface PipelineState {
  project: string;
  shots: Record<string, Record<string, ShotState>>; // quality → shot → state
  stages: Record<string, { status: string; key?: string; at: string; detail?: string }>;
}

function loadState(id: string): PipelineState {
  const f = outDir(id).state;
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  return { project: id, shots: {}, stages: {} };
}

function saveState(s: PipelineState) {
  const f = outDir(s.project).state;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(s, null, 2));
}

/** Render cache key of a shot: only what changes its pixels (see cache.ts). */
export const shotKey = visualShotKey;

export interface RunResult {
  status: 'succeeded' | 'failed' | 'awaiting-approval' | 'stopped';
  finalFile?: string;
  report?: QcReport;
  runId: string;
  logFile: string;
}

/** How long a run waits for a run lock it cannot read (being written, or just released) before it fails. */
const RUN_LOCK_UNREADABLE_WAIT_MS = 60_000;

/**
 * Until the returned function is called, SIGINT or SIGTERM first calls `interrupted` (which records the run, synchronously)
 * and then ends the process (exit code 130 or 143); any other exit of the process calls `interrupted` too. It runs before
 * any other handler of the signal (Playwright's, a Blender run's); process.exit still runs their exit handlers, which stop
 * Chromium and Blender. A failure of `interrupted` is reported on stderr and never thrown: an exit handler that throws
 * would skip the exit handlers after it, and leave Chromium or Blender running.
 */
export function onInterruption(interrupted: (reason: string) => void): () => void {
  const record = (reason: string) => {
    try {
      interrupted(reason);
    } catch (e) {
      try {
        fs.writeSync(2, `could not record the interrupted run: ${(e as Error).message}\n`);
      } catch {
        // nowhere left to say it
      }
    }
  };
  const onSignal = (sig: NodeJS.Signals) => {
    record(`interrupted by ${sig}`);
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  const onExit = (code: number) => record(`the process exited (code ${code}) before the run finished`);
  process.prependListener('SIGINT', onSignal);
  process.prependListener('SIGTERM', onSignal);
  process.prependListener('exit', onExit);
  return () => {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('exit', onExit);
  };
}

/**
 * Run the pipeline for one project. One run per project at a time: runs share output/<id> (shot temp files,
 * state.json) and production.json, so a run holds the project's run lock (output/<id>/.run.lock, dir-lock.ts) while it
 * runs and fails at once, naming the holder, while another live run holds it. A lock left by a run whose process has
 * ended is taken over.
 */
export async function runPipeline(projectId: string, opts: RunOptions): Promise<RunResult> {
  const base = outDir(projectId).base;
  fs.mkdirSync(base, { recursive: true });
  return withDirLock(base, (lock) => runLocked(projectId, opts, lock), {
    maxWaitMs: RUN_LOCK_UNREADABLE_WAIT_MS,
    onWait: (holder) => {
      if (holder)
        throw new Error(
          `${projectId}: another run of this project is in progress (pid ${holder.pid} on ${holder.host}, since ${holder.since}; lock ${path.join(base, DIR_LOCK_FILE)}). Wait for it to end; remove the lock only if that run has ended (a run on another host cannot be checked from here)`,
        );
    },
  });
}

async function runLocked(projectId: string, opts: RunOptions, lock: DirLockOwner): Promise<RunResult> {
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const dirs = outDir(projectId);
  const logFile = path.join(dirs.logs, `${runId}.jsonl`);
  const log = opts.log ?? new Logger('fae', { file: logFile });
  const { loadSpec } = await import('./production.js');
  const spec = loadSpec(projectId);
  const timeline = buildTimeline(spec);
  const quality = QUALITY[opts.quality];
  assertDeliveryProfile(opts.quality, quality);
  const state = loadState(projectId);
  const record = loadRecord(projectId);
  // runs that ended without recording it (killed, or their container gone) are recorded as interrupted now
  for (const h of markInterruptedRuns(record, lock)) log.warn('an earlier run ended without finishing — recorded as interrupted', { runId: h.runId, pid: h.runner?.pid, host: h.runner?.host });
  const entry: HistoryEntry = {
    runId,
    startedAt: new Date().toISOString(),
    status: 'running',
    runner: { ...lock, host: recordedHost(lock.host) },
    quality: opts.quality,
    profile: { version: QUALITY_VERSIONS[opts.quality], hash: profileHash(quality) },
    stages: {},
  };
  record.history.push(entry);
  saveRecord(record);
  const saveEntry = () => {
    const rec = loadRecord(projectId);
    rec.history = rec.history.filter((h) => h.runId !== runId).concat(entry);
    saveRecord(rec);
  };
  // a signal (or any exit) before the run finishes: record it interrupted and release its lock, which withDirLock no
  // longer can once the process exits
  const unwatch = onInterruption((reason) => {
    if (entry.status !== 'running') return;
    Object.assign(entry, { status: 'interrupted', finishedAt: new Date().toISOString(), error: withoutLocalPaths(reason) });
    saveEntry();
    if (dirLockHolder(dirs.base)?.token === lock.token) fs.rmSync(path.join(dirs.base, DIR_LOCK_FILE), { force: true });
  });
  const finish = async (status: HistoryEntry['status'], extra: Partial<HistoryEntry> = {}) => {
    Object.assign(entry, extra, { status, finishedAt: new Date().toISOString() });
    try {
      saveEntry();
    } finally {
      unwatch();
    }
    await log.close();
  };
  const stage = async <T>(name: StageName, fn: () => Promise<T>, attempts = 1): Promise<T> => {
    const t0 = Date.now();
    log.info(`▶ ${name}`);
    entry.stages[name] = { status: 'running' };
    try {
      const r = await withRetries(() => fn(), { attempts, onRetry: (a, e) => log.warn(`stage ${name} attempt ${a} failed — retrying`, { error: e.message.slice(0, 500) }) });
      entry.stages[name] = { status: 'done', seconds: (Date.now() - t0) / 1000 };
      state.stages[name] = { status: 'done', at: new Date().toISOString() };
      saveState(state);
      return r;
    } catch (e) {
      const msg = (e as Error).message;
      // production.json is committed: tool messages there name no local directory (state.json and the log keep them)
      entry.stages[name] = { status: 'failed', seconds: (Date.now() - t0) / 1000, detail: withoutLocalPaths(msg).slice(0, 500) };
      state.stages[name] = { status: 'failed', at: new Date().toISOString(), detail: msg.slice(0, 500) };
      saveState(state);
      log.error(`stage ${name} failed`, { error: msg.slice(0, 2000) });
      throw e;
    }
  };
  const stopHere = (name: StageName) => opts.stopAfter === name;

  try {
    // ------------------------------------------------------------ validate
    await stage('validate', async () => {
      if (!(await hasFfmpeg())) throw new Error('ffmpeg/ffprobe not found on PATH (see docs/TECH_STACK.md)');
      assertEnginesCompatible();
      const issues = validateSpec(spec);
      for (const i of issues) (i.severity === 'error' ? log.error : log.warn).call(log, `story: ${i.message}`, { shot: i.shot });
      if (issues.some((i) => i.severity === 'error')) throw new Error(`${issues.filter((i) => i.severity === 'error').length} story validation error(s)`);
      fs.writeFileSync(path.join(projectDir(projectId), 'script.md'), renderScript(spec));
    });
    if (stopHere('validate')) return (await finish('stopped'), { status: 'stopped', runId, logFile });

    // ------------------------------------------------------------ script approval gate
    const decision = await stage('script-approval', async () => {
      const h = scriptHash(spec);
      if (opts.approveScript) approve(projectId, 'script', h, opts.approveScript.by, 'approved via CLI --yes');
      const approved = loadRecord(projectId).approvals.script?.hash === h;
      const d = decideRun({ quality: opts.quality, scriptApproved: approved, specProvider: spec.voice.provider, override: opts.narration, narration: loadSeriesConfig().narration });
      if (!d.allowed) throw new PermanentError(`${d.reason} — spec hash ${h}, script: projects/${projectId}/script.md`);
      for (const w of d.warnings) log.warn(w);
      entry.scriptApproved = approved;
      entry.specHash = h;
      return { ...d, scriptApproved: approved };
    });
    const audioSpec = decision.override ? { ...spec, voice: { ...spec.voice, provider: decision.provider } } : spec;

    // ------------------------------------------------------------ runtime
    const runtimeHash = await stage('runtime', () => ensureRuntimeBuilt(log));
    entry.engine = engineVersion(runtimeHash);

    // ------------------------------------------------------------ framing preflight (no rendering)
    if (!opts.only) {
      await stage('framing', async () => {
        const fr = await framingPreflight(spec, { log: log.child('framing') });
        const blocking = fr.issues.filter((i) => i.blocking);
        if (blocking.length && opts.quality === 'final')
          throw new PermanentError(
            `framing preflight: ${blocking.map((i) => `${i.shot} ${i.kind}: ${i.detail}`).join('; ')} — fix the spec before a final render (npm run fae -- framing ${projectId})`,
          );
        if (blocking.length) log.warn(`framing preflight found ${blocking.length} blocking issue(s) — continuing because this is a ${opts.quality} run; QC will block readiness`);
      });
    }

    // ------------------------------------------------------------ render
    const renderStats = { rendered: [] as string[], cached: [] as string[], framesRendered: 0, seconds: 0, workers: 0, limitedBy: '' };
    const shotFiles = await stage('render', async () => {
      const backends = await planBackends(spec, opts.quality, log);
      // generated bodies (cast[].body) before any Blender build needs them; a body the gates refused stops the run
      if (spec.cast.some((m) => m.body)) await ensureGeneratedBodies(spec, log);
      // shared cinematic models for Three.js shots (feature flag; off = procedural characters, unchanged keys)
      const needModels = spec.shots.some((s) => (!opts.only || opts.only.includes(s.id)) && backends.shots[s.id].backend === 'threejs');
      const { models } = needModels ? await prepareIdentityModels(spec, log) : { models: {} };
      const modelsOf = (id: string) => (backends.shots[id].backend === 'threejs' ? shotModels(spec, id, models) : undefined);
      const keyOf = (id: string) => {
        const b = backends.shots[id];
        const m = modelsOf(id);
        // the asset name carries the identity and builder hashes: a rebuilt model is a legitimate re-render
        return shotKey(spec, id, runtimeHash, opts.quality, b.backend === 'cycles' ? b.salt : m ? { models: m } : undefined);
      };
      // Blender uses every core: at most one Cycles render at a time, whatever the Three.js worker count
      let blenderSlot: Promise<unknown> = Promise.resolve();
      const qShots = (state.shots[opts.quality] ??= {});
      const files: string[] = [];
      const pending: string[] = [];
      const cachedIds: string[] = [];
      for (const s of spec.shots) {
        if (opts.only && !opts.only.includes(s.id)) continue;
        const key = keyOf(s.id);
        const file = shotFile(dirs.shots, opts.quality, s.id);
        files.push(file);
        const forced = opts.force === true || (Array.isArray(opts.force) && opts.force.includes(s.id));
        const st = qShots[s.id];
        if (st?.key === key && !forced) {
          const frames = timeline.shots.find((t) => t.id === s.id)!.renderFrames;
          const problem = await verifyShotFile(file, { frames, width: quality.width, height: quality.height, sha256: st.sha256 });
          if (!problem) {
            log.info('shot up to date (cached, verified)', { shot: s.id });
            cachedIds.push(s.id);
            continue;
          }
          log.warn('cached shot is unusable — re-rendering', { shot: s.id, problem });
        }
        pending.push(s.id);
      }
      const plan = planWorkers({ requested: opts.workers, cpus: os.cpus().length, availableMB: availableMemoryMB(), perWorkerMB: WORKER_MEMORY_MB[opts.quality], pending: pending.length });
      const workers = plan.workers;
      if (plan.limitedBy === 'memory') log.warn('render workers limited by available memory', { ...plan, perWorkerMB: WORKER_MEMORY_MB[opts.quality] });
      renderStats.cached = cachedIds;
      renderStats.workers = workers;
      renderStats.limitedBy = plan.limitedBy;
      // longest shots first for better load balancing
      pending.sort((a, b) => timeline.shots.find((s) => s.id === b)!.renderFrames - timeline.shots.find((s) => s.id === a)!.renderFrames);
      log.info('rendering shots', { pending, workers, quality: opts.quality, totalFrames: pending.reduce((n, id) => n + timeline.shots.find((s) => s.id === id)!.renderFrames, 0) });
      const queue = [...pending];
      const t0 = Date.now();
      let framesDone = 0;
      const totalFrames = pending.reduce((n, id) => n + timeline.shots.find((s) => s.id === id)!.renderFrames, 0);
      const worker = async (w: number) => {
        const wlog = log.child(`render${w}`);
        let session: RuntimeSession | null = null;
        while (queue.length) {
          const id = queue.shift()!;
          const shot = spec.shots.find((s) => s.id === id)!;
          const timing = timeline.shots.find((s) => s.id === id)!;
          let attempt = 0;
          for (;;) {
            attempt++;
            const errorsBefore = wlog.errors;
            try {
              session ??= await RuntimeSession.open(quality, wlog);
              const onFrame = (f: number, total: number) => {
                framesDone++;
                if (f % 30 === 29 || f === total - 1) {
                  const el = (Date.now() - t0) / 1000;
                  const eta = (el / framesDone) * (totalFrames - framesDone);
                  wlog.info(`${id} ${f + 1}/${total}`, { overall: `${framesDone}/${totalFrames}`, etaSec: Math.round(eta) });
                }
              };
              // by id: with --shot, `files` holds only the selected shots, so a position in spec.shots is not an index
              const outFile = shotFile(dirs.shots, opts.quality, id);
              const plan = backends.shots[id];
              let cycles: ShotState['cycles'];
              let r: RenderShotResult;
              if (plan.backend === 'cycles') {
                const s = session;
                const run = blenderSlot.then(() =>
                  renderShotCycles({
                    session: s,
                    spec,
                    shot,
                    timing,
                    quality,
                    runQuality: opts.quality,
                    blender: plan.blender,
                    device: plan.device,
                    outFile,
                    workDir: path.join(dirs.base, 'cycles', opts.quality, id),
                    log: wlog,
                    onFrame,
                  }),
                );
                blenderSlot = run.catch(() => undefined);
                const c = await run;
                const rep = c.report;
                cycles = {
                  profile: c.profile,
                  device: rep.device,
                  blender: rep.blender,
                  samples: rep.samples,
                  renderSize: [rep.width, rep.height],
                  buildSeconds: Math.round(rep.buildSeconds * 10) / 10,
                  secondsPerFrame: Math.round((rep.frameSeconds.reduce((a, b) => a + b, 0) / Math.max(1, rep.frameSeconds.length)) * 100) / 100,
                  identities: rep.identities,
                  contactMaxMm: rep.contactMaxMm ?? null,
                  warnings: rep.warnings,
                };
                r = c;
              } else r = await renderShot({ session, spec, shot, timing, quality, outFile, log: wlog, onFrame, models: modelsOf(shot.id) });
              const problem = await verifyShotFile(r.file, { frames: timing.renderFrames, width: quality.width, height: quality.height });
              if (problem) throw new Error(`rendered file failed verification: ${problem}`);
              const d = r.diagnostics;
              qShots[id] = {
                key: keyOf(id),
                file: r.file,
                frames: r.frames,
                seconds: r.seconds,
                msPerFrame: Math.round(r.msPerFrame),
                errors: wlog.errors - errorsBefore,
                renderedAt: new Date().toISOString(),
                sha256: fileSha256(r.file),
                width: quality.width,
                height: quality.height,
                scene: { meshes: d.drawCalls, triangles: d.triangles, lights: d.lights, unknownTracks: d.unknownTracks, runtimeErrors: d.errors },
                framing: r.framing,
                backend: plan.backend,
                ...(cycles ? { cycles } : {}),
                ...(plan.backend === 'threejs' && plan.fallback ? { fallback: plan.fallback } : {}),
              };
              renderStats.rendered.push(id);
              renderStats.framesRendered += r.frames;
              saveState(state);
              wlog.info('shot rendered', { shot: id, frames: r.frames, seconds: Math.round(r.seconds), msPerFrame: Math.round(r.msPerFrame) });
              break;
            } catch (e) {
              wlog.warn('shot render attempt failed', { shot: id, attempt, error: (e as Error).message.slice(0, 500) });
              await session?.close();
              session = null;
              if (attempt >= 3) throw new Error(`shot ${id} failed after ${attempt} attempts: ${(e as Error).message}`);
            }
          }
        }
        await session?.close();
      };
      await Promise.all(Array.from({ length: workers }, (_, w) => worker(w)));
      renderStats.seconds = (Date.now() - t0) / 1000;
      return files;
    });
    if (stopHere('render')) return (await finish('stopped'), { status: 'stopped', runId, logFile });

    // ------------------------------------------------------------ audio
    writeTiming(projectId, opts.quality, renderStats, state.shots[opts.quality] ?? {}, entry);
    if (opts.only) throw new PermanentError('--shot renders only some shots; it must stop after the render stage');
    const sound = await stage('audio', () => buildSoundtrack(audioSpec, timeline, { dir: dirs.audio, projectDir: projectDir(projectId), log: log.child('audio') }), 2);
    entry.narration = { provider: decision.provider, override: decision.override, tiers: sound.voiceTiers, production: sound.narrationIsProduction };
    if (!sound.narrationIsProduction)
      log.warn('narration is NOT production audio (scratch/placeholder voice) — the film will be blocked from production readiness', {
        tiers: sound.voiceTiers,
        providers: [...new Set(sound.lines.map((l) => l.provider))],
      });
    else log.info('narration voice', { tiers: sound.voiceTiers, providers: [...new Set(sound.lines.map((l) => l.provider))] });

    // ------------------------------------------------------------ captions & graphics
    const subs = await stage(
      'captions',
      async () => {
        fs.mkdirSync(dirs.edit, { recursive: true });
        const b = buildSubtitles(spec, timeline, sound.lines);
        const assFile = path.join(dirs.edit, 'film.ass');
        fs.writeFileSync(assFile, b.ass);
        fs.writeFileSync(path.join(dirs.edit, 'captions.srt'), b.srt);
        fs.writeFileSync(path.join(dirs.edit, 'layout.json'), JSON.stringify(b.boxes, null, 2));
        return { assFile, boxes: b.boxes };
      },
      2,
    );

    // ------------------------------------------------------------ compose
    const suffix = opts.quality === 'final' ? '' : `.${opts.quality}`;
    const finalFile = path.join(dirs.final, `${projectId}${suffix}.mp4`);
    await stage(
      'compose',
      async () => {
        await composeFilm({
          timeline,
          shotFiles,
          audioFile: sound.mixFile,
          subtitlesFile: subs.assFile,
          outFile: finalFile,
          size: { width: spec.format.width, height: spec.format.height },
          encode: opts.quality === 'final' ? 'delivery' : 'review',
          color: spec.delivery?.color,
          log,
        });
        fs.copyFileSync(path.join(dirs.edit, 'captions.srt'), finalFile.replace(/\.mp4$/, '.srt'));
      },
      2,
    );

    // ------------------------------------------------------------ QC
    const report = await stage('qc', async () => {
      const qShots = state.shots[opts.quality];
      const cueSheet = JSON.parse(fs.readFileSync(path.join(dirs.audio, 'cues.json'), 'utf8'));
      const checks = await runChecks({ spec, timeline, finalFile, shotFiles, layout: subs.boxes, cueSheet, logFiles: [logFile], shotStates: qShots, critique: critiqueSpec(spec) });
      const shotErrors = spec.shots.filter((s) => (qShots[s.id]?.errors ?? 0) > 0).map((s) => s.id);
      checks.push(...backendChecks(spec, qShots));
      // shot QC on every shot's frames: only hard failures block (decision D2, pipeline/shot-qc.ts)
      checks.push(shotQcCheck(await runShotQc(spec, shotFiles, opts.quality)));
      if (shotErrors.length) checks.push({ id: 'shot-logs', title: 'No runtime errors while rendering shots', status: 'fail', detail: `errors during: ${shotErrors.join(', ')}` });
      else checks.push({ id: 'shot-logs', title: 'No runtime errors while rendering shots', status: 'pass', detail: `${spec.shots.length} shot render logs clean` });
      const previews = await makePreviews(finalFile, timeline, dirs.qc);
      const rep = summarize(spec, finalFile, checks, previews, {
        quality: opts.quality,
        scriptApproved: decision.scriptApproved,
        narrationProvider: decision.provider,
        narrationOverride: decision.override,
      });
      writeReport(rep, dirs.qc);
      for (const c of checks) (c.status === 'fail' ? log.error : c.status === 'warn' ? log.warn : log.info).call(log, `QC ${c.status.toUpperCase()} ${c.title}: ${c.detail}`);
      return rep;
    });

    writeTiming(projectId, opts.quality, renderStats, state.shots[opts.quality] ?? {}, entry);
    const p = await probe(finalFile);
    const output: NonNullable<HistoryEntry['output']> = {
      file: recordedPath(finalFile),
      sha256: fileSha256(finalFile),
      bytes: Number(p.format.size),
      duration: Number(p.format.duration),
    };
    // drafts and previews keep their own copy (draft-history.ts): the next run overwrites final/ and qc/
    const archived = archiveDraft({
      projectId,
      quality: opts.quality,
      runId,
      sha256: output.sha256,
      scriptHash: scriptHash(spec),
      files: {
        'film.mp4': finalFile,
        'captions.srt': finalFile.replace(/\.mp4$/, '.srt'),
        'qc-report.json': path.join(dirs.qc, 'report.json'),
        'contact-sheet.jpg': path.join(dirs.qc, 'contact-sheet.jpg'),
      },
    });
    if (archived) output.archived = recordedPath(archived);
    if (report.status === 'fail') {
      await finish('failed', { qc: report.status, production: report.production, output, error: 'quality control failed' });
      return { status: 'failed', finalFile, report, runId, logFile };
    }
    // ------------------------------------------------------------ film approval gate (human)
    if (report.production.state === 'blocked') log.warn('film is technically valid but BLOCKED from production readiness', { blockers: report.production.blockers });
    else log.info('film passed QC and is ready for review — awaiting manual approval', { file: finalFile, qc: report.status });
    if (opts.quality !== 'final') {
      // a draft or preview is for review only: it can never be approved, so nothing awaits approval
      entry.stages['film-approval'] = { status: 'not-applicable', detail: `${opts.quality} film: for review only; only a final-quality film can be approved` };
      await finish('succeeded', { qc: report.status, production: report.production, output });
      return { status: 'succeeded', finalFile, report, runId, logFile };
    }
    entry.stages['film-approval'] = { status: 'awaiting', detail: `run: npm run fae -- approve ${projectId} film` };
    await finish('awaiting-approval', { qc: report.status, production: report.production, output });
    return { status: 'awaiting-approval', finalFile, report, runId, logFile };
  } catch (e) {
    await finish('failed', { error: withoutLocalPaths((e as Error).message).slice(0, 1000) });
    return { status: 'failed', runId, logFile };
  }
}

/** output/<id>/timing.json: where the time of the last run went (stages, shots, cache). Also kept in the history. */
function writeTiming(
  projectId: string,
  quality: string,
  render: { rendered: string[]; cached: string[]; framesRendered: number; seconds: number; workers: number; limitedBy: string },
  shots: Record<string, ShotState>,
  entry: HistoryEntry,
) {
  const rendered = render.rendered.map((id) => shots[id]).filter(Boolean);
  const msPerFrame = rendered.length
    ? Math.round(
        rendered.reduce((a, s) => a + s.msPerFrame * s.frames, 0) /
          Math.max(
            1,
            rendered.reduce((a, s) => a + s.frames, 0),
          ),
      )
    : null;
  entry.timing = { render: { ...render, msPerFrame } };
  const report = {
    runId: entry.runId,
    quality,
    stages: entry.stages,
    render: { ...render, msPerFrame },
    shots: Object.fromEntries(
      Object.entries(shots).map(([id, s]) => [id, { frames: s.frames, seconds: Math.round(s.seconds), msPerFrame: s.msPerFrame, renderedAt: s.renderedAt, cachedThisRun: render.cached.includes(id) }]),
    ),
    engine: entry.engine,
  };
  const f = path.join(path.dirname(outDir(projectId).state), 'timing.json');
  fs.writeFileSync(f, JSON.stringify(report, null, 2));
}

/** Where a rendered shot lives: output/<id>/shots/<quality>/<shot>.mp4 (one file per shot id and quality). */
export function shotFile(shotsDir: string, quality: string, shotId: string): string {
  return path.join(shotsDir, quality, `${shotId}.mp4`);
}

export function timelineOf(spec: ProductionSpec): Timeline {
  return buildTimeline(spec);
}
