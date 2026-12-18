/**
 * The render stage: which shots are up to date (cached and verified), which need rendering, and the workers that
 * render them (longest first; failed attempts retried with a fresh browser session until the render stops).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { outDir } from '../../core/paths.js';
import { RuntimeSession } from '../../engines/render/host/index.js';
import { WORKER_MEMORY_MB } from '../../engines/render/index.js';
import type { Logger } from '../../core/logger.js';
import { planBackends } from '../backends.js';
import { prepareIdentityModels, shotModels } from '../identity-models.js';
import { ensureGeneratedBodies } from '../generated-bodies.js';
import { PermanentError, availableMemoryMB, planWorkers, verifyShotFile, visualShotKey } from '../cache.js';
import { saveState, shotFile, type ShotState } from '../state.js';
import { assertFrameOptionsAvailable, renderOneShot, serialSlot, type SerialSlot } from '../shot-render.js';
import { needs, type RenderStats, type RunContext } from '../run-context.js';
import type { HistoryEntry } from '../production.js';

/** How a shot is tried at most before the run gives it up (each failed attempt reopens the browser session). */
export const SHOT_ATTEMPTS = 3;

/** An attempt whose work would begin once the render has stopped (its browser opened, or it got the Blender slot). */
class RenderStoppedError extends Error {}

export interface ShotWorkerOptions {
  /** once aborted, no worker starts another shot */
  signal?: AbortSignal;
  /** called when worker `w` has no more shot to render (closes its browser session) */
  onWorkerEnd?: (w: number) => Promise<void> | void;
}

/**
 * Render `ids` (in that order) on `workers` workers: each takes the next shot when it is free. After a shot fails, or
 * the signal aborts, no worker takes another shot, and `renderOne`'s `stopped` turns true so that a shot in flight
 * starts no further work (no new attempt, and no render or Blender run that has not begun); every render in flight
 * still settles (none is left running behind the stage's back), and only then does this fail: with the shot's own
 * error when one shot failed, with an AggregateError naming every failed shot when several did, or with the abort
 * reason.
 */
export async function runShotWorkers(
  ids: readonly string[],
  workers: number,
  renderOne: (id: string, w: number, stopped: () => boolean) => Promise<void>,
  opts: ShotWorkerOptions = {},
): Promise<void> {
  const queue = [...ids];
  const errors: Error[] = [];
  const stopped = () => errors.length > 0 || opts.signal?.aborted === true;
  const worker = async (w: number) => {
    try {
      while (queue.length && !stopped()) {
        const id = queue.shift()!;
        try {
          await renderOne(id, w, stopped);
        } catch (e) {
          errors.push(e as Error);
        }
      }
    } finally {
      try {
        await opts.onWorkerEnd?.(w);
      } catch (e) {
        errors.push(e as Error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, workers) }, (_, w) => worker(w)));
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, `${errors.length} shots failed: ${errors.map((e) => e.message).join(' | ')}`);
  if (opts.signal?.aborted) throw opts.signal.reason instanceof Error ? opts.signal.reason : new Error('the render was aborted');
}

/** Render every shot of the run that is not up to date. Returns the shot files of the run (by shot id order). */
export async function renderStage(ctx: RunContext): Promise<string[]> {
  assertFrameOptionsAvailable(ctx.opts);
  const { spec, opts, log, dirs, timeline, quality, state } = ctx;
  const runtimeHash = needs(ctx.runtimeHash, 'the runtime hash');
  const renderStats = ctx.renderStats;
  const backends = await planBackends(spec, opts.quality, log);
  ctx.backends = backends;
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
    return visualShotKey(spec, id, runtimeHash, opts.quality, b.backend === 'cycles' ? b.salt : m ? { models: m } : undefined);
  };
  // Blender uses every core: at most one Cycles render at a time, whatever the Three.js worker count
  const blender = serialSlot();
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
  const totalFrames = pending.reduce((n, id) => n + timeline.shots.find((s) => s.id === id)!.renderFrames, 0);
  log.info('rendering shots', { pending, workers, quality: opts.quality, totalFrames });
  const t0 = Date.now();
  let framesDone = 0;
  // the frames of each shot counted in framesDone: a retry renders a failed attempt's frames again (Three.js) or keeps
  // them unreported (a Cycles resume); each frame counts once, so framesDone never passes totalFrames
  const counted: Record<string, Set<number>> = {};
  const sessions: Array<RuntimeSession | null> = [];
  const logs: Logger[] = [];
  const renderOne = async (id: string, w: number, stopped: () => boolean) => {
    const wlog = (logs[w] ??= log.child(`render${w}`));
    // the Blender slot for this shot: a Cycles render that gets it once the render has stopped runs no Blender
    const blenderUntilStop: SerialSlot = (run) =>
      blender(async () => {
        if (stopped()) throw new RenderStoppedError();
        return run();
      });
    let attempt = 0;
    for (;;) {
      attempt++;
      const errorsBefore = wlog.errors;
      try {
        const session = (sessions[w] ??= await RuntimeSession.open(quality, wlog));
        // the render stopped while this browser was opening: the attempt renders nothing
        if (stopped()) throw new RenderStoppedError();
        const onFrame = (f: number, total: number) => {
          const seen = (counted[id] ??= new Set<number>());
          if (!seen.has(f)) {
            seen.add(f);
            framesDone++;
          }
          if (f % 30 === 29 || f === total - 1) {
            const el = (Date.now() - t0) / 1000;
            const eta = (el / framesDone) * (totalFrames - framesDone);
            wlog.info(`${id} ${f + 1}/${total}`, { overall: `${framesDone}/${totalFrames}`, etaSec: Math.round(eta) });
          }
        };
        const st = await renderOneShot(ctx, id, session, backends.shots[id], onFrame, { key: keyOf(id), models: modelsOf(id), log: wlog, blender: blenderUntilStop, errorsBefore });
        qShots[id] = st;
        renderStats.rendered.push(id);
        renderStats.framesRendered += st.frames;
        saveState(state);
        wlog.info('shot rendered', { shot: id, frames: st.frames, seconds: Math.round(st.seconds), msPerFrame: Math.round(st.msPerFrame) });
        return;
      } catch (e) {
        // the render stopped before this attempt's work began: it started nothing and does not fail the shot (the stage
        // fails with the cause of the stop; the worker's end closes the browser)
        if (e instanceof RenderStoppedError) {
          wlog.warn('shot not started: the render stops', { shot: id, attempt });
          return;
        }
        wlog.warn('shot render attempt failed', { shot: id, attempt, error: (e as Error).message.slice(0, 500) });
        await sessions[w]?.close();
        sessions[w] = null;
        // a permanent error (an option this pipeline refuses) fails the same way every time: not retried
        if (e instanceof PermanentError) throw e;
        if (attempt >= SHOT_ATTEMPTS) throw new Error(`shot ${id} failed after ${attempt} attempts: ${(e as Error).message}`);
        // another shot failed for good, or the run was aborted: no new attempt (nor browser); the stage fails with that cause
        if (stopped()) {
          wlog.warn('shot not retried: the render stops', { shot: id, attempt });
          return;
        }
      }
    }
  };
  await runShotWorkers(pending, workers, renderOne, {
    signal: ctx.signal,
    onWorkerEnd: async (w) => {
      await sessions[w]?.close();
      sessions[w] = null;
    },
  });
  renderStats.seconds = (Date.now() - t0) / 1000;
  ctx.shotFiles = files;
  return files;
}

/** output/<id>/timing.json: where the time of the last run went (stages, shots, cache). Also kept in the history. */
export function writeTiming(projectId: string, quality: string, render: RenderStats, shots: Record<string, ShotState>, entry: HistoryEntry) {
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
