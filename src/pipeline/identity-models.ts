/**
 * Which cast members the Three.js backend draws from their shared cinematic model (feature flag
 * threejs.cinematicIdentities / FAE_CINEMATIC_IDENTITIES=1), building missing identity assets with Blender.
 *
 * Off, or without a usable Blender, every character stays procedural (the previous behaviour) and the reason is
 * logged; a run never fails for want of a model. An aborted run (`signal`) is not such a want: the abort reason is
 * thrown.
 */
import type { ProductionSpec } from '../core/schema.js';
import type { Logger } from '../core/logger.js';
import { cinematicIdentitiesEnabled, loadRenderConfig } from '../core/config.js';
import { castCharacter, characters } from '../engines/character/index.js';
import { ensureGeneratedBodies } from './generated-bodies.js';
import { ensureIdentityAsset, findBlender, identityAsset, identityAssetReady } from '../engines/cycles/index.js';

export interface IdentityModels {
  /** cast id → identity asset name */
  models: Record<string, string>;
  /** why a cinematic cast member stays procedural */
  skipped: Record<string, string>;
}

/** Cast members that have a cinematic identity (candidates for the shared model). */
export function cinematicCast(spec: ProductionSpec): string[] {
  return spec.cast.filter((m) => characters[m.character]?.cinematic).map((m) => m.id);
}

export async function prepareIdentityModels(spec: ProductionSpec, log: Logger, env: NodeJS.ProcessEnv = process.env, signal?: AbortSignal): Promise<IdentityModels> {
  const out: IdentityModels = { models: {}, skipped: {} };
  const cast = cinematicCast(spec);
  if (!cast.length) return out;
  if (!cinematicIdentitiesEnabled(env)) {
    for (const c of cast) out.skipped[c] = 'threejs.cinematicIdentities is off (FAE_CINEMATIC_IDENTITIES=1 for a session)';
    return out;
  }
  const found = findBlender(loadRenderConfig(), env);
  // generated bodies (cast[].body) first: the identity asset of such a cast member is built from its body.blend
  let bodiesError = '';
  if (spec.cast.some((m) => m.body))
    await ensureGeneratedBodies(spec, log, signal).catch((e: Error) => {
      signal?.throwIfAborted();
      bodiesError = e.message.slice(0, 300);
    });
  for (const c of cast) {
    if (bodiesError && spec.cast.find((m) => m.id === c)?.body) {
      out.skipped[c] = `generated body not available: ${bodiesError}`;
      continue;
    }
    const def = castCharacter(spec, c)!;
    const ready = identityAsset(def);
    if (identityAssetReady(ready)) {
      out.models[c] = ready.name;
      continue;
    }
    if (!found.install) {
      out.skipped[c] = 'identity model not built and no usable Blender to build it';
      continue;
    }
    try {
      out.models[c] = (await ensureIdentityAsset(def, found.install.path, log, signal)).name;
    } catch (e) {
      signal?.throwIfAborted();
      out.skipped[c] = `identity model build failed: ${(e as Error).message.slice(0, 300)}`;
    }
  }
  for (const [c, why] of Object.entries(out.skipped)) log.warn('cast member drawn procedurally by Three.js', { cast: c, why });
  return out;
}

/** The models used by one shot (its characters only): passed to the runtime and salted into the shot's cache key. */
export function shotModels(spec: ProductionSpec, shotId: string, models: Record<string, string>): Record<string, string> | undefined {
  const shot = spec.shots.find((s) => s.id === shotId);
  if (!shot) throw new Error(`unknown shot ${shotId}`);
  const used = Object.fromEntries(shot.characters.filter((c) => models[c.cast]).map((c) => [c.cast, models[c.cast]]));
  return Object.keys(used).length ? used : undefined;
}
