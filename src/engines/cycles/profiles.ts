/**
 * Render profiles for the Cycles backend, chosen by run quality through config/render.json (never in code).
 * docs/QUALITY_PROFILES.md. The profile versions and their content hashes are recorded in
 * src/engines/render/quality-snapshots.json (tests/quality-profiles.test.ts).
 */
import type { RenderConfig, RenderProfileName } from '../../core/config.js';
import type { RenderProfileSpec } from '../../core/scene-contract.js';
import { QUALITY_ORDER, ladderIssues, type QualityName } from '../render/index.js';

export type RunQuality = QualityName;

/** Profile settings that order the tiers (the rest — denoise, persistent data, motion blur — are choices, not levels). */
const LADDER_KEYS = ['resolutionScale', 'samples', 'maxBounces', 'adaptiveThreshold', 'volumeStepRate', 'volumetrics'] as const;
const LOWER_IS_BETTER = ['adaptiveThreshold', 'volumeStepRate'];

const pick = (s: RenderProfileSpec): Record<string, unknown> => Object.fromEntries(LADDER_KEYS.map((k) => [k, s[k]]));

/**
 * Ladder violations of the configured Cycles tiers: a higher run quality whose profile is worse than a lower one's in
 * a ladder setting, or a final profile below full resolution. Tiers without a mapping (high is optional) are skipped.
 */
export function cyclesLadderIssues(cfg: RenderConfig): string[] {
  const out: string[] = [];
  const mapped = QUALITY_ORDER.filter((q) => cfg.cycles.qualityToProfile[q] && cfg.cycles.profiles[cfg.cycles.qualityToProfile[q]!]);
  for (let i = 1; i < mapped.length; i++) {
    const lo = mapped[i - 1];
    const up = mapped[i];
    const a = cfg.cycles.profiles[cfg.cycles.qualityToProfile[lo]!]!;
    const b = cfg.cycles.profiles[cfg.cycles.qualityToProfile[up]!]!;
    out.push(...ladderIssues(pick(a), pick(b), `${lo}(${cfg.cycles.qualityToProfile[lo]})`, `${up}(${cfg.cycles.qualityToProfile[up]})`, LOWER_IS_BETTER));
  }
  const fin = cfg.cycles.profiles[cfg.cycles.qualityToProfile.final];
  if (fin && fin.resolutionScale !== 1) out.push(`final(${cfg.cycles.qualityToProfile.final}).resolutionScale = ${fin.resolutionScale}: a delivery render is full resolution`);
  return out;
}

export function profileFor(cfg: RenderConfig, quality: RunQuality): { name: RenderProfileName; spec: RenderProfileSpec } {
  const name = cfg.cycles.qualityToProfile[quality];
  if (!name) throw new Error(`config/render.json: cycles.qualityToProfile has no profile for quality ${quality}`);
  const spec = cfg.cycles.profiles[name];
  if (!spec) throw new Error(`config/render.json: profile "${name}" (for quality ${quality}) is not defined`);
  if (quality === 'final') {
    // preview or high settings must never leak into a delivery render through the configuration
    const issues = cyclesLadderIssues(cfg);
    if (issues.length) throw new Error(`config/render.json: the final profile is not the top of the quality ladder: ${issues.join('; ')}`);
  }
  return { name, spec };
}

/** Pixel size Cycles renders at for a delivery size and profile (even numbers, as x264 needs). */
export function renderSize(width: number, height: number, spec: RenderProfileSpec): { width: number; height: number } {
  const even = (x: number) => Math.max(2, Math.round((x * spec.resolutionScale) / 2) * 2);
  return { width: even(width), height: even(height) };
}
