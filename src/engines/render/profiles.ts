/**
 * Render quality profiles (docs/QUALITY_PROFILES.md). "final" is the delivery spec (1080x1920); the lower tiers
 * exist for iteration in CPU-only cloud sessions.
 *
 *   draft    blocking, timing, staging (360x640, no AO/DOF)
 *   preview  look review of a whole film (540x960, DOF, no AO)
 *   high     every final effect at 3/4 resolution (810x1440): the last check of lighting, AO, shadows and DOF
 *            before an approved final render. A review tier: never delivered, never approvable, and it needs no
 *            script approval (src/pipeline/policy.ts), because its resolution can never pass as final.
 *   final    delivery. Needs an approved script and a production narration provider (approval-gated).
 *
 * Versioning: every tier has a SemVer version and its content is recorded in quality-snapshots.json
 * (tests/quality-profiles.test.ts). Changing a tier's settings means publishing a new version; the cache key of a
 * shot includes the version once it is not 1.0.0 (src/pipeline/cache.ts), so a changed tier re-renders and the
 * history records which version drew a film. The profiles are frozen: no code path can change one at run time.
 */
import { createHash } from 'node:crypto';
import type { QualityProfile } from './runtime/context.js';

export type QualityName = 'final' | 'high' | 'preview' | 'draft';

/** From lowest to highest. Each tier is at least as good as the one before it in every setting (quality ladder). */
export const QUALITY_ORDER: readonly QualityName[] = Object.freeze(['draft', 'preview', 'high', 'final'] as const);

const freeze = (p: QualityProfile): QualityProfile => Object.freeze({ ...p });

export const QUALITY: Readonly<Record<QualityName, QualityProfile>> = Object.freeze({
  final: freeze({ width: 1080, height: 1920, samples: 4, shadowMapSize: 2048, textureSize: 1024, particles: 1, ao: true, dof: true, envMap: true }),
  high: freeze({ width: 810, height: 1440, samples: 4, shadowMapSize: 2048, textureSize: 1024, particles: 1, ao: true, dof: true, envMap: true }),
  preview: freeze({ width: 540, height: 960, samples: 2, shadowMapSize: 1024, textureSize: 512, particles: 0.7, ao: false, dof: true, envMap: true }),
  draft: freeze({ width: 360, height: 640, samples: 0, shadowMapSize: 512, textureSize: 256, particles: 0.5, ao: false, dof: false, envMap: true }),
});

/** Published version of each tier's Three.js settings (bump on any change; quality-snapshots.json). */
export const QUALITY_VERSIONS: Readonly<Record<QualityName, string>> = Object.freeze({ final: '1.0.0', high: '1.0.0', preview: '1.0.0', draft: '1.0.0' });

/** Tiers that produce a deliverable, approvable film. Only final. */
export const DELIVERY_QUALITIES: readonly QualityName[] = Object.freeze(['final'] as const);

export function isQualityName(q: string): q is QualityName {
  return (QUALITY_ORDER as readonly string[]).includes(q);
}

/**
 * Settings where `upper` is worse than `lower` (the quality ladder: a higher tier never inherits a lower tier's
 * reduced setting). Pure; used by the tests and by assertDeliveryProfile.
 */
export function ladderIssues(lower: Record<string, unknown>, upper: Record<string, unknown>, lowerName: string, upperName: string, lowerIsBetter: readonly string[] = []): string[] {
  const out: string[] = [];
  for (const [k, lo] of Object.entries(lower)) {
    const up = upper[k];
    if (typeof lo === 'number' && typeof up === 'number') {
      const worse = lowerIsBetter.includes(k) ? up > lo : up < lo;
      if (worse) out.push(`${upperName}.${k} = ${up} is worse than ${lowerName}.${k} = ${lo}`);
    } else if (typeof lo === 'boolean' && typeof up === 'boolean') {
      if (lo && !up && !lowerIsBetter.includes(k)) out.push(`${upperName}.${k} is off but ${lowerName}.${k} is on`);
    } else if (up === undefined && lo !== undefined) out.push(`${upperName}.${k} is missing`);
  }
  return out;
}

/** Every ladder violation of the Three.js tiers (empty = each tier at least as good as the one below). */
export function qualityLadderIssues(q: Readonly<Record<QualityName, QualityProfile>> = QUALITY): string[] {
  const out: string[] = [];
  for (let i = 1; i < QUALITY_ORDER.length; i++) {
    const lo = QUALITY_ORDER[i - 1];
    const up = QUALITY_ORDER[i];
    out.push(...ladderIssues(q[lo] as unknown as Record<string, unknown>, q[up] as unknown as Record<string, unknown>, lo, up));
  }
  return out;
}

/**
 * Guard at the start of a run: a final run must render with exactly the published final profile. Refuses a profile
 * object that differs from it in any setting, so preview or high settings can never leak into a delivery render.
 */
export function assertDeliveryProfile(quality: QualityName, profile: QualityProfile): void {
  if (!DELIVERY_QUALITIES.includes(quality)) return;
  const want = QUALITY[quality] as unknown as Record<string, unknown>;
  const got = profile as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(want), ...Object.keys(got)]);
  const diff = [...keys].filter((k) => want[k] !== got[k]);
  if (diff.length)
    throw new Error(
      `a ${quality} run must use the published ${quality} profile ${QUALITY_VERSIONS[quality]}; differs in: ${diff.map((k) => `${k} (${String(got[k])} ≠ ${String(want[k])})`).join(', ')}`,
    );
}

/** Content hash of a profile (canonical JSON, keys sorted; 16 hex). Recorded in quality-snapshots.json and run history. */
export function profileHash(profile: object): string {
  const canon = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(canon)
      : x && typeof x === 'object'
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((k) => [k, canon((x as Record<string, unknown>)[k])]),
          )
        : x;
  return createHash('sha256')
    .update(JSON.stringify(canon(profile)))
    .digest('hex')
    .slice(0, 16);
}

// Encoding arguments live in src/lib/media/encoding.ts (shared by the render and editing engines).
export { INTERMEDIATE_ARGS, DELIVERY_VIDEO_ARGS, DELIVERY_AUDIO_ARGS } from '../../lib/media/encoding.js';

/**
 * Memory one render worker needs (headless Chromium + SwiftShader + its x264 encoder), in MB.
 * Measured: Chromium peaks at ~1160 MB (final) and ~750 MB (draft) on the control-centre set; the encoder adds
 * ~150–250 MB at 1080x1920. Used by the pipeline to cap parallel workers so a run never swaps or gets OOM-killed.
 * high: not measured; set to the final value (same textures and shadow maps, 56 % of the pixels) so the planner
 * errs on the safe side.
 */
export const WORKER_MEMORY_MB: Readonly<Record<QualityName, number>> = Object.freeze({ final: 1450, high: 1450, preview: 1100, draft: 900 });
