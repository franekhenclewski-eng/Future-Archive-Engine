/** Render profiles for the Cycles backend, chosen by run quality through config/render.json (never in code). */
import type { RenderConfig, RenderProfileName } from '../../core/config.js';
import type { RenderProfileSpec } from '../../core/scene-contract.js';

export type RunQuality = 'draft' | 'preview' | 'final';

export function profileFor(cfg: RenderConfig, quality: RunQuality): { name: RenderProfileName; spec: RenderProfileSpec } {
  const name = cfg.cycles.qualityToProfile[quality];
  const spec = cfg.cycles.profiles[name];
  if (!spec) throw new Error(`config/render.json: profile "${name}" (for quality ${quality}) is not defined`);
  return { name, spec };
}

/** Pixel size Cycles renders at for a delivery size and profile (even numbers, as x264 needs). */
export function renderSize(width: number, height: number, spec: RenderProfileSpec): { width: number; height: number } {
  const even = (x: number) => Math.max(2, Math.round((x * spec.resolutionScale) / 2) * 2);
  return { width: even(width), height: even(height) };
}
