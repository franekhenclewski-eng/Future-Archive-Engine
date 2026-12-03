/**
 * Production runner — executes the pipeline for one project, resumably.
 *
 *  validate → script-approval → runtime → render (parallel, cached per shot)
 *  → audio → captions → compose → qc → film-approval
 *
 * Every stage is idempotent and keyed by a content hash, so re-running after a
 * crash, a closed cloud session or a single edited shot only redoes what changed.
 * Failed shot renders are retried with a fresh browser session.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProductionSpec } from '../core/schema.js';
import { buildTimeline, type Timeline } from '../core/timeline.js';
import { Logger } from '../core/logger.js';
import { outDir, projectDir } from '../core/paths.js';
import { characters } from '../animation/characters.js';
import { validateSpec } from '../story/validate.js';
import { renderScript } from '../story/script.js';
import { ensureRuntimeBuilt } from '../3d/host/runtime-build.js';
import { RuntimeSession, renderShot } from '../3d/host/render-shot.js';
import { QUALITY, type QualityName } from '../rendering/profiles.js';
import { hasFfmpeg, probe } from '../rendering/ffmpeg.js';
import { buildSoundtrack } from '../audio/mixer.js';
import { buildSubtitles } from '../editing/subtitles.js';
import { composeFilm } from '../editing/compose.js';
import { runChecks } from '../quality/checks.js';
import { makePreviews, summarize, writeReport, type QcReport } from '../quality/report.js';
import { approve, fileSha256, hashJson, loadRecord, saveRecord, scriptHash, type HistoryEntry } from './production.js';

export const STAGES = ['validate', 'script-approval', 'runtime', 'render', 'audio', 'captions', 'compose', 'qc', 'film-approval'] as const;
export type StageName = (typeof STAGES)[number];

export interface RunOptions {
  quality: QualityName;
  workers?: number;
  /** Force re-render of these shots (or all if true). */
  force?: boolean | string[];
  /** Record script approval for the current spec (operator explicitly passed --yes). */
  approveScript?: { by: string };
  stopAfter?: StageName;
  log?: Logger;
}

interface ShotState {
  key: string;
  file: string;
  frames: number;
  seconds: number;
  msPerFrame: number;
  errors: number;
  renderedAt: string;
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

export function shotKey(spec: ProductionSpec, shotId: string, runtimeHash: string, quality: QualityName): string {
  const shot = spec.shots.find((s) => s.id === shotId)!;
  const idx = spec.shots.indexOf(shot);
  const next = spec.shots[idx + 1];
  const cast = shot.characters.map((c) => characters[spec.cast.find((m) => m.id === c.cast)?.character ?? '']);
  // the handle length depends on the outgoing transition; the seed on the shot index
  return hashJson({ shot, cast, runtimeHash, quality, fps: spec.format.fps, seed: spec.seed, idx, last: !next });
}

export interface RunResult {
  status: 'succeeded' | 'failed' | 'awaiting-approval' | 'stopped';
  finalFile?: string;
  report?: QcReport;
  runId: string;
  logFile: string;
}

export async function runPipeline(projectId: string, opts: RunOptions): Promise<RunResult> {
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const dirs = outDir(projectId);
  const logFile = path.join(dirs.logs, `${runId}.jsonl`);
  const log = opts.log ?? new Logger('fae', { file: logFile });
  const { loadSpec } = await import('./production.js');
  const spec = loadSpec(projectId);
  const timeline = buildTimeline(spec);
  const quality = QUALITY[opts.quality];
  const state = loadState(projectId);
  const record = loadRecord(projectId);
  const entry: HistoryEntry = { runId, startedAt: new Date().toISOString(), status: 'running', quality: opts.quality, stages: {} };
  record.history.push(entry);
  saveRecord(record);
  const finish = async (status: HistoryEntry['status'], extra: Partial<HistoryEntry> = {}) => {
    Object.assign(entry, extra, { status, finishedAt: new Date().toISOString() });
    const rec = loadRecord(projectId);
    rec.history = rec.history.filter((h) => h.runId !== runId).concat(entry);
    saveRecord(rec);
    await log.close();
  };
  const stage = async <T>(name: StageName, fn: () => Promise<T>): Promise<T> => {
    const t0 = Date.now();
    log.info(`▶ ${name}`);
    entry.stages[name] = { status: 'running' };
    try {
      const r = await fn();
      entry.stages[name] = { status: 'done', seconds: (Date.now() - t0) / 1000 };
      state.stages[name] = { status: 'done', at: new Date().toISOString() };
      saveState(state);
      return r;
    } catch (e) {
      const msg = (e as Error).message;
      entry.stages[name] = { status: 'failed', seconds: (Date.now() - t0) / 1000, detail: msg.slice(0, 500) };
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
      if (!(await hasFfmpeg())) throw new Error('ffmpeg/ffprobe not found on PATH (see TECH_STACK.md)');
      const issues = validateSpec(spec);
      for (const i of issues) (i.severity === 'error' ? log.error : log.warn).call(log, `story: ${i.message}`, { shot: i.shot });
      if (issues.some((i) => i.severity === 'error')) throw new Error(`${issues.filter((i) => i.severity === 'error').length} story validation error(s)`);
      fs.writeFileSync(path.join(projectDir(projectId), 'script.md'), renderScript(spec));
    });
    if (stopHere('validate')) return (await finish('succeeded'), { status: 'stopped', runId, logFile });

    // ------------------------------------------------------------ script approval gate
    await stage('script-approval', async () => {
      const h = scriptHash(spec);
      if (opts.approveScript) approve(projectId, 'script', h, opts.approveScript.by, 'approved via CLI --yes');
      const rec = loadRecord(projectId);
      if (rec.approvals.script?.hash !== h) throw new Error(`script not approved for current spec hash ${h} — review projects/${projectId}/script.md, then run: npm run fae -- approve ${projectId} script`);
    });

    // ------------------------------------------------------------ runtime
    const runtimeHash = await stage('runtime', () => ensureRuntimeBuilt(log));

    // ------------------------------------------------------------ render
    const shotFiles = await stage('render', async () => {
      const qShots = (state.shots[opts.quality] ??= {});
      const files: string[] = [];
      const pending: string[] = [];
      for (const s of spec.shots) {
        const key = shotKey(spec, s.id, runtimeHash, opts.quality);
        const file = path.join(dirs.shots, opts.quality, `${s.id}.mp4`);
        files.push(file);
        const forced = opts.force === true || (Array.isArray(opts.force) && opts.force.includes(s.id));
        const cached = qShots[s.id]?.key === key && fs.existsSync(file);
        if (cached && !forced) log.info('shot up to date (cached)', { shot: s.id });
        else pending.push(s.id);
      }
      const workers = Math.max(1, Math.min(opts.workers ?? Math.max(1, os.cpus().length - 1), pending.length || 1));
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
              const r = await renderShot({
                session,
                spec,
                shot,
                timing,
                quality,
                outFile: files[spec.shots.indexOf(shot)],
                log: wlog,
                onFrame: (f, total) => {
                  framesDone++;
                  if (f % 30 === 29 || f === total - 1) {
                    const el = (Date.now() - t0) / 1000;
                    const eta = (el / framesDone) * (totalFrames - framesDone);
                    wlog.info(`${id} ${f + 1}/${total}`, { overall: `${framesDone}/${totalFrames}`, etaSec: Math.round(eta) });
                  }
                },
              });
              qShots[id] = {
                key: shotKey(spec, id, runtimeHash, opts.quality),
                file: r.file,
                frames: r.frames,
                seconds: r.seconds,
                msPerFrame: Math.round(r.msPerFrame),
                errors: wlog.errors - errorsBefore,
                renderedAt: new Date().toISOString(),
              };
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
      return files;
    });
    if (stopHere('render')) return (await finish('succeeded'), { status: 'stopped', runId, logFile });

    // ------------------------------------------------------------ audio
    const sound = await stage('audio', () => buildSoundtrack(spec, timeline, { dir: dirs.audio, projectDir: projectDir(projectId), log: log.child('audio') }));
    if (!sound.narrationIsProduction)
      log.warn('narration is NOT production audio (scratch/placeholder voice) — the film will be blocked from production readiness', { tiers: sound.voiceTiers, providers: [...new Set(sound.lines.map((l) => l.provider))] });
    else log.info('narration voice', { tiers: sound.voiceTiers, providers: [...new Set(sound.lines.map((l) => l.provider))] });

    // ------------------------------------------------------------ captions & graphics
    const subs = await stage('captions', async () => {
      fs.mkdirSync(dirs.edit, { recursive: true });
      const b = buildSubtitles(spec, timeline, sound.lines);
      const assFile = path.join(dirs.edit, 'film.ass');
      fs.writeFileSync(assFile, b.ass);
      fs.writeFileSync(path.join(dirs.edit, 'captions.srt'), b.srt);
      fs.writeFileSync(path.join(dirs.edit, 'layout.json'), JSON.stringify(b.boxes, null, 2));
      return { assFile, boxes: b.boxes };
    });

    // ------------------------------------------------------------ compose
    const suffix = opts.quality === 'final' ? '' : `.${opts.quality}`;
    const finalFile = path.join(dirs.final, `${projectId}${suffix}.mp4`);
    await stage('compose', async () => {
      await composeFilm({ timeline, shotFiles, audioFile: sound.mixFile, subtitlesFile: subs.assFile, outFile: finalFile, size: { width: spec.format.width, height: spec.format.height }, log });
      fs.copyFileSync(path.join(dirs.edit, 'captions.srt'), finalFile.replace(/\.mp4$/, '.srt'));
    });

    // ------------------------------------------------------------ QC
    const report = await stage('qc', async () => {
      const qShots = state.shots[opts.quality];
      const cueSheet = JSON.parse(fs.readFileSync(path.join(dirs.audio, 'cues.json'), 'utf8'));
      const checks = await runChecks({ spec, timeline, finalFile, shotFiles, layout: subs.boxes, cueSheet, logFiles: [logFile] });
      const shotErrors = spec.shots.filter((s) => (qShots[s.id]?.errors ?? 0) > 0).map((s) => s.id);
      if (shotErrors.length) checks.push({ id: 'shot-logs', title: 'No runtime errors while rendering shots', status: 'fail', detail: `errors during: ${shotErrors.join(', ')}` });
      else checks.push({ id: 'shot-logs', title: 'No runtime errors while rendering shots', status: 'pass', detail: `${spec.shots.length} shot render logs clean` });
      const previews = await makePreviews(finalFile, timeline, dirs.qc);
      const rep = summarize(spec, finalFile, checks, previews);
      writeReport(rep, dirs.qc);
      for (const c of checks) (c.status === 'fail' ? log.error : c.status === 'warn' ? log.warn : log.info).call(log, `QC ${c.status.toUpperCase()} ${c.title}: ${c.detail}`);
      return rep;
    });

    const p = await probe(finalFile);
    const output = { file: path.relative(process.cwd(), finalFile), sha256: fileSha256(finalFile), bytes: Number(p.format.size), duration: Number(p.format.duration) };
    if (report.status === 'fail') {
      await finish('failed', { qc: report.status, production: report.production, output, error: 'quality control failed' });
      return { status: 'failed', finalFile, report, runId, logFile };
    }
    // ------------------------------------------------------------ film approval gate (human)
    entry.stages['film-approval'] = { status: 'awaiting', detail: `run: npm run fae -- approve ${projectId} film` };
    if (report.production.state === 'blocked') log.warn('film is technically valid but BLOCKED from production readiness', { blockers: report.production.blockers });
    else log.info('film passed QC and is ready for review — awaiting manual approval', { file: finalFile, qc: report.status });
    await finish('awaiting-approval', { qc: report.status, production: report.production, output });
    return { status: 'awaiting-approval', finalFile, report, runId, logFile };
  } catch (e) {
    await finish('failed', { error: (e as Error).message.slice(0, 1000) });
    return { status: 'failed', runId, logFile };
  }
}

export function timelineOf(spec: ProductionSpec): Timeline {
  return buildTimeline(spec);
}
