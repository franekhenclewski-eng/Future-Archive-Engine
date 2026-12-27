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
    if (!found.install && !identityAssetReady(identityAsset(def))) {
      out.skipped[c] = 'identity model not built and no usable Blender to build it';
      continue;
    }
    try {
      out.models[c] = (await ensureIdentityAsset(def, found.install?.path ?? '', log, signal)).name;
    } catch (e) {
      signal?.throwIfAborted();
      out.skipped[c] = `identity model build failed: ${(e as Error).message.slice(0, 300)}`;
    }
  }
  for (const [c, why] of Object.entries(out.skipped)) log.warn('cast member drawn procedurally by Three.js', { cast: c, why });
  return out;
}

/** The figures of a trial render: the newest that the library has. */
export interface TrialFigures {
  /** cast id → identity asset name */
  models: Record<string, string>;
  /** cast members that the library has no newer figure of, and why: drawn procedurally, to be reported */
  old: Record<string, string>;
}

export interface TrialOptions {
  /** the shots that are drawn: only their cast members are built, judged and reported (default: all shots) */
  shots?: readonly string[];
  /** what the tool offers someone who cannot build the newest figures, for the refusal */
  wayOut?: string;
}

/** The spec with only the cast members that these shots draw. */
export function drawnCast(spec: ProductionSpec, shots?: readonly string[]): ProductionSpec {
  if (!shots) return spec;
  const drawn = new Set(spec.shots.filter((s) => shots.includes(s.id)).flatMap((s) => s.characters.map((c) => c.cast)));
  return { ...spec, cast: spec.cast.filter((m) => drawn.has(m.id)) };
}

/**
 * What a trial render draws of a prepared cast. A cast member that has a newer figure is never drawn by its old one
 * instead: that is an error here (in a production run it is a recorded substitution, character-production.ts).
 */
export function trialFigures(spec: ProductionSpec, prepared: IdentityModels, wayOut?: string): TrialFigures {
  const missing = Object.entries(prepared.skipped);
  if (missing.length)
    throw new Error(
      `the old figure would be drawn in place of the newest one: ${missing.map(([c, why]) => `${c}: ${why}`).join('; ')}. ` + `Trial renders draw the newest library${wayOut ? `; ${wayOut}` : ''}`,
    );
  const newest = new Set(cinematicCast(spec));
  const old = spec.cast.filter((m) => !newest.has(m.id)).map((m) => [m.id, `the library has no identity model of ${m.character}`]);
  return { models: prepared.models, old: Object.fromEntries(old) };
}

/** The newest figures for a trial render, built when they are missing. Throws when one cannot be built. */
export async function trialIdentityModels(spec: ProductionSpec, log: Logger, o: TrialOptions = {}): Promise<TrialFigures> {
  const drawn = drawnCast(spec, o.shots);
  const figures = trialFigures(drawn, await prepareIdentityModels(drawn, log, { ...process.env, FAE_CINEMATIC_IDENTITIES: '1' }), o.wayOut);
  for (const [cast, why] of Object.entries(figures.old)) log.warn('trial render draws an old figure', { cast, why });
  return figures;
}

/**
 * The models for the stills of a look-dev command (lookdev, lookdev-story, lookdev-cast, `fae stills`): the newest figures,
 * or with `--as-production` those that a film draws today.
 */
export async function lookdevModels(spec: ProductionSpec, log: Logger, o: { asProduction: boolean; shots?: readonly string[] }): Promise<Record<string, string> | undefined> {
  const { models } = o.asProduction
    ? await prepareIdentityModels(drawnCast(spec, o.shots), log)
    : await trialIdentityModels(spec, log, { shots: o.shots, wayOut: '`--as-production` draws the figures that a film draws today' });
  return Object.keys(models).length ? models : undefined;
}

/** The models used by one shot (its characters only): passed to the runtime and salted into the shot's cache key. */
export function shotModels(spec: ProductionSpec, shotId: string, models: Record<string, string>): Record<string, string> | undefined {
  const shot = spec.shots.find((s) => s.id === shotId);
  if (!shot) throw new Error(`unknown shot ${shotId}`);
  const used = Object.fromEntries(shot.characters.filter((c) => models[c.cast]).map((c) => [c.cast, models[c.cast]]));
  return Object.keys(used).length ? used : undefined;
}
