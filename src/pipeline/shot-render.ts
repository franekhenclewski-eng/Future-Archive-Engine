/**
 * One shot, rendered once: by Cycles (one Blender render at a time) or by the Three.js runtime, then verified (frame
 * count, size) and described as a ShotState. Retries, sessions and the order of shots are the render stage's.
 *
 * Frames (ADR-037, docs/production/adr/ADR-037-frame-persistence.md): a Three.js shot streams its frames into the
 * encoder (`none`, every tier's default in config/render.json) or keeps them (`png`: output/<id>/frames/<quality>/<shot>/,
 * src/lib/media/frames.ts) and is encoded from the validated set. Kept frames let an interrupted shot resume from its last
 * recorded frame (only on a tier FRAME_RESUME_CAPABLE marks seek-deterministic) and let `render --shot S --frames a-b`
 * re-render a few frames. Cycles always keeps its frames, as before.
 */
import path from 'node:path';
import type { Logger } from '../core/logger.js';
import { loadRenderConfig, type FramePersistence, type FrameRetention } from '../core/config.js';
import { payloadHashOf, renderShot, renderShotFrames, type RendererFingerprint, type RenderShotResult, type RuntimeSession } from '../engines/render/host/index.js';
import { QUALITY_VERSIONS, profileHash, type QualityName } from '../engines/render/index.js';
import { renderShotCycles } from '../engines/cycles/index.js';
import { encoderInfo } from '../lib/media/ffmpeg.js';
import { encodeShotFromFrames } from '../lib/media/encode-frames.js';
import {
  describeKeyDiff,
  describeSequence,
  FRAME_RESUME_CAPABLE,
  FrameFailedError,
  FrameKeyMismatchError,
  frameRangeRefusal,
  FrameRangeError,
  frameResumeCapable,
  forgetFrames,
  inspectFrames,
  prepareFrames,
  releaseFrames,
  validateSequence,
  type FrameBackend,
  type FrameSetSpec,
} from '../lib/media/frames.js';
import { PermanentError, verifyShotFile } from './cache.js';
import { fileSha256, hashJson } from './production.js';
import { appendEvent } from './journal.js';
import { shotFile, type ShotFrameSet, type ShotState } from './state.js';
import type { ShotBackend } from './backends.js';
import type { RunContext, RunOptions } from './run-context.js';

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

/** Whether a shot keeps its frames: Cycles always; Three.js per `--frames`, else the tier's config; a frame range always. */
export function frameModeOf(opts: Pick<RunOptions, 'frames' | 'frameRange' | 'quality'>, backend: FrameBackend, persist: FramePolicy['persist']): FramePersistence {
  if (backend === 'cycles' || opts.frameRange) return 'png';
  return opts.frames ?? persist[opts.quality];
}

/** The folder of a Three.js shot's kept frames: output/<id>/frames/<quality>/<shot>/. */
export const threeFramesDir = (framesRoot: string, quality: QualityName, shotId: string) => path.join(framesRoot, quality, shotId);

/** A run id as frame records and temporary names carry it (letters, digits, `-`). */
export const frameRunTag = (runId: string) => runId.replace(/[^A-Za-z0-9-]/g, '-') || 'run';

/**
 * The kept-frame set of a Three.js shot. The key covers what draws the pixels: the shot key (visual fields, cast,
 * runtime bundle, quality, fps, seed, identity models), the payload the host builds (R3), the frame count, the PNG
 * layout and the Chromium/WebGL build. `facts` repeats the inputs readably, for the log of a key change.
 */
export function threeFrameSet(a: {
  spec: RunContext['spec'];
  shotId: string;
  quality: QualityName;
  profile: RunContext['quality'];
  shotKey: string;
  renderFrames: number;
  models?: Record<string, string>;
  browser: RendererFingerprint;
  runtimeHash?: string;
  engine?: { git: string; dirty: boolean };
  runId: string;
}): FrameSetSpec {
  const shot = a.spec.shots.find((s) => s.id === a.shotId);
  if (!shot) throw new Error(`unknown shot ${a.shotId}`);
  const payloadHash = payloadHashOf(a.spec, shot, a.profile, a.models);
  const size: [number, number] = [a.profile.width, a.profile.height];
  const key = hashJson({ v: 1, shotKey: a.shotKey, payloadHash, renderFrames: a.renderFrames, size, format: 'png', depth: 8, channels: 'rgba', browser: a.browser });
  return {
    key,
    facts: {
      shotKey: a.shotKey,
      runtimeHash: a.runtimeHash ?? 'unknown',
      qualityProfile: `${QUALITY_VERSIONS[a.quality]} ${profileHash(a.profile)}`,
      payloadHash,
      models: a.models && Object.keys(a.models).length ? JSON.stringify(a.models) : 'none',
      renderFrames: String(a.renderFrames),
      fps: String(a.spec.format.fps),
      seed: String(a.spec.seed),
      chromium: a.browser.chromium,
      gl: a.browser.gl,
      'engine.git': a.engine?.git ?? 'unknown',
      'engine.dirty': String(a.engine?.dirty ?? 'unknown'),
    },
    backend: 'threejs',
    shot: a.shotId,
    quality: a.quality,
    width: size[0],
    height: size[1],
    fps: a.spec.format.fps,
    total: a.renderFrames,
    channels: 'rgba',
    runId: a.runId,
  };
}

/** What the render stage hands a shot render besides the run context. */
export interface ShotRenderAux {
  /** the shot's render key (cache.ts) */
  key: string;
  /** the shared cinematic models of a Three.js shot */
  models?: Record<string, string>;
  /** the worker's logger */
  log: Logger;
  /** the Blender slot shared by the run's workers */
  blender: SerialSlot;
  /** the logger's error count when this attempt began (errors since then are the shot's) */
  errorsBefore: number;
  /** the frame policy (default framePolicy(): config/render.json and FRAME_RESUME_CAPABLE); tests override parts */
  frames?: Partial<FramePolicy>;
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

/** Render shot `shotId` with `plan`'s backend into output/<id>/shots/<quality>/<shot>.mp4; verified. */
export async function renderOneShot(
  ctx: RunContext,
  shotId: string,
  session: RuntimeSession,
  plan: ShotBackend,
  onFrame: (frame: number, total: number) => void,
  aux: ShotRenderAux,
): Promise<ShotState> {
  assertFrameOptionsAvailable(ctx.opts);
  const { spec, timeline, quality, opts, dirs } = ctx;
  const shot = spec.shots.find((s) => s.id === shotId)!;
  const timing = timeline.shots.find((s) => s.id === shotId)!;
  const wlog = aux.log;
  const policy: FramePolicy = { ...framePolicy(), ...aux.frames };
  const runTag = frameRunTag(ctx.runId);
  // a frame range applies to the one selected shot (assertFrameOptionsAvailable)
  const frameRange = opts.frameRange && opts.only?.[0] === shotId ? opts.frameRange : undefined;
  // by id: with --shot, the stage's file list holds only the selected shots, so a position in spec.shots is not an index
  const outFile = shotFile(dirs.shots, opts.quality, shotId);
  const want = { frames: timing.renderFrames, width: quality.width, height: quality.height };
  const verify = async (file: string) => {
    const problem = await verifyShotFile(file, want);
    if (problem) throw new Error(`rendered file failed verification: ${problem}`);
  };
  let cycles: ShotState['cycles'];
  let frameSet: ShotFrameSet | undefined;
  let r: RenderShotResult;
  try {
    if (plan.backend === 'cycles') {
      const c = await aux.blender(() =>
        renderShotCycles({
          session,
          spec,
          shot,
          timing,
          quality,
          runQuality: opts.quality,
          blender: plan.blender,
          device: plan.device,
          outFile,
          workDir: path.join(dirs.base, 'cycles', opts.quality, shotId),
          log: wlog,
          onFrame,
          runId: runTag,
          signal: ctx.signal,
          ...(frameRange ? { frameRange } : {}),
          verify,
        }),
      );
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
      if (c.nondeterministic.length) frameEvent(ctx, wlog, { type: 'frames.nondeterministic', shot: shotId, backend: 'cycles', frames: c.nondeterministic });
      frameSet = {
        mode: 'png',
        key: c.frameSet.key,
        ...(c.frameSet.manifestSha256 ? { manifestSha256: c.frameSet.manifestSha256 } : {}),
        count: c.frameSet.count,
        reused: c.frameSet.reused,
        rendered: c.frameSet.rendered,
        encoder: await encoderInfo(),
      };
      r = c;
    } else if (frameModeOf(opts, 'threejs', policy.persist) === 'none') {
      r = await renderShot({ session, spec, shot, timing, quality, outFile, log: wlog, onFrame, models: aux.models, signal: ctx.signal });
      await verify(r.file);
    } else {
      const k = await renderThreeKept(ctx, shotId, session, onFrame, aux, policy, { outFile, runTag, frameRange, verify });
      r = k.result;
      frameSet = k.frameSet;
    }
  } catch (e) {
    throw permanentFrameError(e);
  }
  // the run state now carries a kept-frame record (PipelineState.schema: 2 once it does; saved by the render stage)
  if (frameSet && ctx.state) ctx.state.schema = 2;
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
    ...(cycles ? { cycles } : {}),
    ...(plan.backend === 'threejs' && plan.fallback ? { fallback: plan.fallback } : {}),
    ...(frameSet ? { frameSet } : {}),
  };
}

/**
 * A Three.js shot with kept frames: prepare the folder (frames of an earlier attempt with the same key are kept), render
 * what is missing (a partial set resumes only on a resume-capable tier, after the overlap canary; elsewhere it is
 * rendered again from frame 0), validate, encode, verify, then release the frames per `frames.retain`.
 */
async function renderThreeKept(
  ctx: RunContext,
  shotId: string,
  session: RuntimeSession,
  onFrame: (frame: number, total: number) => void,
  aux: ShotRenderAux,
  policy: FramePolicy,
  o: { outFile: string; runTag: string; frameRange?: { first: number; last: number }; verify: (file: string) => Promise<void> },
): Promise<{ result: RenderShotResult; frameSet: ShotFrameSet }> {
  const { spec, timeline, quality, opts, dirs } = ctx;
  const shot = spec.shots.find((s) => s.id === shotId)!;
  const timing = timeline.shots.find((s) => s.id === shotId)!;
  const wlog = aux.log;
  const t0 = Date.now();
  const dir = threeFramesDir(dirs.frames, opts.quality, shotId);
  const set = threeFrameSet({
    spec,
    shotId,
    quality: opts.quality,
    profile: quality,
    shotKey: aux.key,
    renderFrames: timing.renderFrames,
    models: aux.models,
    browser: await session.fingerprint(),
    runtimeHash: ctx.runtimeHash,
    engine: ctx.entry?.engine,
    runId: o.runTag,
  });
  const capable = frameResumeCapable('threejs', opts.quality, policy.capable);
  let todo: number[];
  let resume = false;
  let previous: Awaited<ReturnType<typeof forgetFrames>> | undefined;
  if (o.frameRange) {
    const refusal = frameRangeRefusal(inspectFrames(dir, set), shotId, o.frameRange);
    if (refusal) throw new FrameRangeError(refusal);
    if (!capable)
      throw new FrameRangeError(
        `a selected-frame re-render of ${shotId} needs a seek-deterministic tier: Three.js ${opts.quality} is not resume-capable yet (FRAME_RESUME_CAPABLE, tests/frame-seek-determinism.test.ts); re-render the shot`,
      );
    prepareFrames(dir, set);
    todo = Array.from({ length: o.frameRange.last - o.frameRange.first + 1 }, (_, i) => o.frameRange!.first + i);
    previous = forgetFrames(dir, todo, set.key);
    wlog.info('frames: re-rendering selected frames', { shot: shotId, frames: `${o.frameRange.first}-${o.frameRange.last}` });
  } else {
    let prep = prepareFrames(dir, set);
    if (prep.stale && prep.keyDiff) wlog.warn('frames discarded: the render configuration changed', { shot: shotId, discarded: prep.discarded.length, changes: describeKeyDiff(prep.keyDiff) });
    const partial = prep.reused.length > 0 && prep.missing.length > 0;
    if (partial && !capable) {
      wlog.info(`frames: Three.js ${opts.quality} is not resume-capable yet (FRAME_RESUME_CAPABLE): rendering ${shotId} again from frame 0`, { shot: shotId, kept: prep.reused.length });
      prep = prepareFrames(dir, set, { discard: true });
    } else if (prep.reused.length) wlog.info('frames: resuming the shot from its kept frames', { shot: shotId, kept: prep.reused.length, toRender: prep.missing.length });
    todo = prep.missing;
    resume = partial && capable;
  }
  const f = await renderShotFrames({
    session,
    spec,
    shot,
    timing,
    quality,
    models: aux.models,
    dir,
    set,
    todo,
    resume,
    ...(previous ? { previous } : {}),
    log: wlog,
    signal: ctx.signal,
    onFrame,
  });
  if (f.canary && !f.canary.match) frameEvent(ctx, wlog, { type: 'frames.seek-nondeterministic', shot: shotId, quality: opts.quality, ...f.canary });
  if (f.nondeterministic.length) frameEvent(ctx, wlog, { type: 'frames.nondeterministic', shot: shotId, backend: 'threejs', frames: f.nondeterministic });
  const v = validateSequence(dir, set);
  if (!v.ok) throw new Error(`frames of ${shotId} cannot be encoded: ${describeSequence(v)}`);
  await encodeShotFromFrames({ dir, fps: spec.format.fps, count: set.total, outFile: o.outFile, runId: o.runTag, verify: o.verify });
  const frameSet: ShotFrameSet = {
    mode: 'png',
    key: set.key,
    ...(v.manifestSha256 ? { manifestSha256: v.manifestSha256 } : {}),
    count: set.total,
    reused: f.reused,
    rendered: f.rendered.length,
    encoder: await encoderInfo(),
  };
  if (policy.retain === 'until-shot-verified') {
    const bytes = releaseFrames(dir, set.key, policy.retain);
    wlog.info('frames released: the shot verified (retain: until-shot-verified)', { shot: shotId, bytes });
  }
  return { result: { file: o.outFile, frames: set.total, seconds: (Date.now() - t0) / 1000, msPerFrame: f.msPerFrame, diagnostics: f.diagnostics, framing: f.framing }, frameSet };
}
