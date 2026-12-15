/**
 * One shot, rendered once: by Cycles (one Blender render at a time) or by the Three.js runtime, then verified (frame
 * count, size) and described as a ShotState. Retries, sessions and the order of shots are the render stage's.
 */
import path from 'node:path';
import type { Logger } from '../core/logger.js';
import { renderShot, type RenderShotResult, type RuntimeSession } from '../engines/render/host/index.js';
import { renderShotCycles } from '../engines/cycles/index.js';
import { PermanentError, verifyShotFile } from './cache.js';
import { fileSha256 } from './production.js';
import { shotFile, type ShotState } from './state.js';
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

/** Refuse frame options this pipeline cannot honour yet (kept frames, a frame range). */
export function assertFrameOptionsAvailable(opts: Pick<RunOptions, 'frames' | 'frameRange'>): void {
  if (opts.frames === 'png' || opts.frameRange) throw new PermanentError('--frames is not available yet');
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
  // by id: with --shot, the stage's file list holds only the selected shots, so a position in spec.shots is not an index
  const outFile = shotFile(dirs.shots, opts.quality, shotId);
  let cycles: ShotState['cycles'];
  let r: RenderShotResult;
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
    r = c;
  } else r = await renderShot({ session, spec, shot, timing, quality, outFile, log: wlog, onFrame, models: aux.models });
  const problem = await verifyShotFile(r.file, { frames: timing.renderFrames, width: quality.width, height: quality.height });
  if (problem) throw new Error(`rendered file failed verification: ${problem}`);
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
  };
}
