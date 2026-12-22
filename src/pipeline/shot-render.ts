/**
 * One shot, rendered once by the backend its plan names (render-backends/: ADR-046,
 * docs/production/adr/ADR-046-render-backend-interface.md), then verified (frame count, size) and described as a
 * ShotState. Retries, sessions and the order of shots are the render stage's; what a backend does to draw the shot is
 * its own (render-backends/threejs.ts, render-backends/cycles.ts).
 *
 * Frames (ADR-037, docs/production/adr/ADR-037-frame-persistence.md): a backend whose frames are `configurable`
 * (Three.js) keeps them (`png`, every tier's setting in config/render.json since the WP11 activation, ADR-037 amendment
 * 2026-12-21: output/<id>/frames/<quality>/<shot>/, src/lib/media/frames.ts) and is encoded from the validated set, or
 * streams them into the encoder (`none`: `--frames none`, or a configuration file without the frames block). Kept
 * frames let an interrupted shot resume from its last recorded frame (only on a tier FRAME_RESUME_CAPABLE marks
 * seek-deterministic) and let `render --shot S --frames a-b` re-render a few frames. A backend whose frames are
 * `always` kept (Cycles) keeps them whatever the run asks, as before.
 */
import path from 'node:path';
import type { Logger } from '../core/logger.js';
import { loadRenderConfig, type FramePersistence, type FrameRetention } from '../core/config.js';
import { CONTACT_METRICS_VERSION, type FootContactSummary } from '../engines/character/index.js';
import type { RuntimeSession } from '../engines/render/host/index.js';
import type { QualityName } from '../engines/render/index.js';
import { FRAME_RESUME_CAPABLE, FrameFailedError, FrameKeyMismatchError, FrameRangeError, type FrameBackend } from '../lib/media/frames.js';
import { PermanentError, verifyShotFile } from './cache.js';
import { fileSha256 } from './production.js';
import { appendEvent } from './journal.js';
import { shotFile, type ShotState } from './state.js';
import { backendOf } from './render-backends/index.js';
import type { BackendRenderOutput, FrameKeeping, RenderBackend, ShotPlan, ShotRenderRequest } from './render-backends/types.js';
import type { RunContext, RunOptions } from './run-context.js';

// moved to the Three.js backend (ADR-046); named here as before for their readers (production-plan.ts, tests)
export { threeFrameSet, threeFramesDir } from './render-backends/threejs.js';

/** Runs Blender work one at a time, in the order asked (Blender uses every core). */
export type SerialSlot = <T>(run: () => Promise<T>) => Promise<T>;

/** A SerialSlot: each run starts once the one before it has settled (failed or not). */
export function serialSlot(): SerialSlot {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(run: () => Promise<T>) => {
    const r = tail.then(run);
    tail = r.catch(() => undefined);
    return r;
  };
}

/**
 * Refuse frame options this pipeline cannot honour, before any work (the validate stage and the render stage call it):
 * `--frames png|none` pass; a frame range needs exactly one selected shot, a valid range, and kept frames (not
 * `--frames none`). Whether the range fits the shot and its frames are usable is checked when the shot renders.
 */
export function assertFrameOptionsAvailable(opts: Pick<RunOptions, 'frames' | 'frameRange'> & Partial<Pick<RunOptions, 'only'>>): void {
  if (opts.frames !== undefined && opts.frames !== 'png' && opts.frames !== 'none') throw new PermanentError(`--frames takes png or none, not "${String(opts.frames)}"`);
  const r = opts.frameRange;
  if (!r) return;
  if (!Number.isInteger(r.first) || !Number.isInteger(r.last) || r.first < 0 || r.first > r.last) throw new PermanentError(`--frames ${r.first}-${r.last} is not a frame range`);
  if (opts.frames === 'none') throw new PermanentError('a frame range (--frames a-b) re-renders kept frames: it cannot run with --frames none');
  if (opts.only?.length !== 1) throw new PermanentError('a frame range (--frames a-b) needs exactly one shot (--shot S)');
}

/** How a run treats frames: kept or streamed per tier, how long kept frames stay, which tiers may resume mid-shot. */
export interface FramePolicy {
  persist: Record<QualityName, FramePersistence>;
  retain: FrameRetention;
  capable: typeof FRAME_RESUME_CAPABLE;
}

/** config/render.json `frames` with FRAME_RESUME_CAPABLE. */
export function framePolicy(): FramePolicy {
  const f = loadRenderConfig().frames;
  return { persist: f.persist, retain: f.retain, capable: FRAME_RESUME_CAPABLE };
}

/**
 * Whether a shot keeps its frames: a backend that always keeps them, and every shot of a frame range, keep them;
 * otherwise `--frames`, else the tier's config.
 */
export function frameModeFor(opts: Pick<RunOptions, 'frames' | 'frameRange' | 'quality'>, keeping: FrameKeeping, persist: FramePolicy['persist']): FramePersistence {
  if (keeping === 'always' || opts.frameRange) return 'png';
  return opts.frames ?? persist[opts.quality];
}

/** frameModeFor for a backend by its name (the production plan names the backend it derives a shot's frames for). */
export function frameModeOf(opts: Pick<RunOptions, 'frames' | 'frameRange' | 'quality'>, backend: FrameBackend, persist: FramePolicy['persist']): FramePersistence {
  return frameModeFor(opts, backendOf(backend).frames, persist);
}

/** A run id as frame records and temporary names carry it (letters, digits, `-`). */
export const frameRunTag = (runId: string) => runId.replace(/[^A-Za-z0-9-]/g, '-') || 'run';

/** What the render stage hands a shot render besides the run context. */
export interface ShotRenderAux {
  /** the shot's render key (cache.ts) */
  key: string;
  /** the shared cinematic models of the shot (a backend that draws them: Three.js) */
  models?: Record<string, string>;
  /** the worker's logger */
  log: Logger;
  /** the Blender slot shared by the run's workers */
  blender: SerialSlot;
  /** the logger's error count when this attempt began (errors since then are the shot's) */
  errorsBefore: number;
  /** the frame policy (default framePolicy(): config/render.json and FRAME_RESUME_CAPABLE); tests override parts */
  frames?: Partial<FramePolicy>;
  /** the backends the plan's name is looked up in (default RENDER_BACKENDS) */
  backends?: readonly RenderBackend[];
}

/**
 * Whether the feet of a finished shot have to be measured again: it has characters, its record is missing (the
 * measurement failed twice after the render) or of other metrics, and the backend that drew it can measure without
 * drawing. The shot's file stays as it is.
 */
export function feetToMeasure(spec: RunContext['spec'], shotId: string, st: ShotState | undefined, plan: ShotPlan, backends?: readonly RenderBackend[]): boolean {
  if (!st || !spec.shots.find((s) => s.id === shotId)?.characters.length) return false;
  return st.footContact?.version !== CONTACT_METRICS_VERSION && backendOf(plan.backend, backends).measureFeet !== undefined;
}

/**
 * Measure the feet of a finished shot (feetToMeasure), in `session` or, for a backend that reads what its render kept
 * (feetFromKept), without one; undefined: they could not be measured (logged).
 */
export async function measureFinishedShot(
  ctx: RunContext,
  shotId: string,
  session: RuntimeSession | undefined,
  plan: ShotPlan,
  aux: Pick<ShotRenderAux, 'key' | 'models' | 'log' | 'backends'>,
): Promise<FootContactSummary | undefined> {
  const shot = ctx.spec.shots.find((s) => s.id === shotId)!;
  const timing = ctx.timeline.shots.find((s) => s.id === shotId)!;
  return backendOf(plan.backend, aux.backends).measureFeet?.({
    ctx,
    shot,
    timing,
    ...(session ? { session } : {}),
    key: aux.key,
    runTag: frameRunTag(ctx.runId),
    ...(aux.models ? { models: aux.models } : {}),
    log: aux.log,
  });
}

/** Errors of the frames library that fail the same way on every attempt become permanent (not retried). */
function permanentFrameError(e: unknown): unknown {
  if (e instanceof FrameKeyMismatchError || e instanceof FrameRangeError || e instanceof FrameFailedError) {
    const p = new PermanentError(e.message);
    p.cause = e;
    return p;
  }
  return e;
}

/** A journal event of the run (render-report material); never fails the shot. */
function frameEvent(ctx: RunContext, log: Logger, event: Record<string, unknown>): void {
  try {
    appendEvent(ctx, event);
  } catch (e) {
    log.warn('frames: journal event not written', { event: event.type, error: (e as Error).message });
  }
}

/**
 * Render shot `shotId` with the backend `plan` names into output/<id>/shots/<quality>/<shot>.mp4; verified. A backend
 * writes `request.outFile` (a result naming another file fails the shot) and verifies its file before the file replaces
 * the shot's (`request.verify`); when a backend never called `request.verify`, the shot file is verified here.
 */
export async function renderOneShot(ctx: RunContext, shotId: string, session: RuntimeSession, plan: ShotPlan, onFrame: (frame: number, total: number) => void, aux: ShotRenderAux): Promise<ShotState> {
  assertFrameOptionsAvailable(ctx.opts);
  const backend = backendOf(plan.backend, aux.backends);
  const { spec, timeline, quality, opts, dirs } = ctx;
  const shot = spec.shots.find((s) => s.id === shotId)!;
  const timing = timeline.shots.find((s) => s.id === shotId)!;
  const wlog = aux.log;
  const policy: FramePolicy = { ...framePolicy(), ...aux.frames };
  // a frame range applies to the one selected shot (assertFrameOptionsAvailable)
  const frameRange = opts.frameRange && opts.only?.[0] === shotId ? opts.frameRange : undefined;
  // by id: with --shot, the stage's file list holds only the selected shots, so a position in spec.shots is not an index
  const outFile = shotFile(dirs.shots, opts.quality, shotId);
  const want = { frames: timing.renderFrames, width: quality.width, height: quality.height };
  let verified = false;
  const verify = async (file: string) => {
    const problem = await verifyShotFile(file, want);
    if (problem) throw new Error(`rendered file failed verification: ${problem}`);
    verified = true;
  };
  const request: ShotRenderRequest = {
    ctx,
    shotId,
    shot,
    timing,
    session,
    outFile,
    frames: frameModeFor(opts, backend.frames, policy.persist),
    ...(frameRange ? { frameRange } : {}),
    policy,
    runTag: frameRunTag(ctx.runId),
    key: aux.key,
    ...(aux.models ? { models: aux.models } : {}),
    log: wlog,
    blender: aux.blender,
    onFrame,
    verify,
    event: (event) => frameEvent(ctx, wlog, event),
  };
  let out: BackendRenderOutput;
  try {
    out = await backend.render(request, plan);
    // the stage hands on, and the next run verifies, the shot file: a backend that drew another file breaks the contract
    if (path.resolve(out.result.file) !== path.resolve(outFile)) throw new PermanentError(`the ${backend.label} backend returned ${out.result.file}, not the shot's file ${outFile}`);
    if (!verified) await verify(outFile);
  } catch (e) {
    throw permanentFrameError(e);
  }
  // the run state now carries a kept-frame record (PipelineState.schema: 2 once it does; saved by the render stage)
  if (out.frameSet && ctx.state) ctx.state.schema = 2;
  const r = out.result;
  const d = r.diagnostics;
  return {
    key: aux.key,
    file: r.file,
    frames: r.frames,
    seconds: r.seconds,
    msPerFrame: Math.round(r.msPerFrame),
    errors: wlog.errors - aux.errorsBefore,
    renderedAt: new Date().toISOString(),
    sha256: fileSha256(r.file),
    width: quality.width,
    height: quality.height,
    scene: { meshes: d.drawCalls, triangles: d.triangles, lights: d.lights, unknownTracks: d.unknownTracks, runtimeErrors: d.errors },
    framing: r.framing,
    backend: plan.backend,
    ...out.record,
    ...(plan.fallback ? { fallback: plan.fallback } : {}),
    ...(out.frameSet ? { frameSet: out.frameSet } : {}),
  };
}
