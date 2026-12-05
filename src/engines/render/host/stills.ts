/** Render individual frames of shots to PNG — look development and previews. */
import fs from 'node:fs';
import path from 'node:path';
import type { ProductionSpec } from '../../../core/schema.js';
import { buildTimeline } from '../../../core/timeline.js';
import type { Logger } from '../../../core/logger.js';
import type { QualityProfile } from '../runtime/context.js';
import { RuntimeSession, buildPayload } from './render-shot.js';
import { ensureRuntimeBuilt } from './runtime-build.js';
import type { LightingExperiment } from '../runtime/context.js';

export interface StillRequest {
  shotId: string;
  /** Shot-local time in seconds. */
  time: number;
}

/** @param models cast id → identity asset name (see buildPayload); omitted = procedural characters
 *  @param post 'raw' = no bloom or grade (parity measurements)
 *  @param experiment parity lighting experiments only (RuntimeShot.experiment) */
export async function renderStills(
  spec: ProductionSpec,
  requests: StillRequest[],
  quality: QualityProfile,
  outDir: string,
  log: Logger,
  models?: Record<string, string>,
  post?: 'full' | 'raw' | 'shadow-plate' | 'matte' | 'ungraded',
  experiment?: LightingExperiment,
): Promise<string[]> {
  await ensureRuntimeBuilt(log);
  const timeline = buildTimeline(spec);
  fs.mkdirSync(outDir, { recursive: true });
  const session = await RuntimeSession.open(quality, log);
  const files: string[] = [];
  try {
    let loaded = '';
    for (const r of requests) {
      const shot = spec.shots.find((s) => s.id === r.shotId);
      if (!shot) throw new Error(`Unknown shot ${r.shotId}`);
      if (loaded !== shot.id) {
        const d = await session.load(buildPayload(spec, shot, quality, models, post, experiment));
        log.info('loaded', { shot: shot.id, meshes: d.drawCalls, triangles: d.triangles, unknownTracks: d.unknownTracks });
        loaded = shot.id;
      }
      const frame = Math.min(Math.round(r.time * spec.format.fps), timeline.shots.find((s) => s.id === shot.id)!.renderFrames - 1);
      const t0 = Date.now();
      const png = await session.renderPng(frame);
      const file = path.join(outDir, `${shot.id}_f${String(frame).padStart(4, '0')}.png`);
      fs.writeFileSync(file, png);
      log.info('still', { file: path.basename(file), ms: Date.now() - t0 });
      files.push(file);
    }
  } finally {
    await session.close();
  }
  return files;
}
