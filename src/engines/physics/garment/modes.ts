/**
 * Run modes of the garment contact engine (docs/physics/FEATURE_FLAGS.md). The engine is **disabled** unless a caller
 * asks for a mode; nothing in a production render, an approved project or the character generator asks for one.
 *
 * - disabled: nothing runs, nothing is read, nothing is written;
 * - preview: solves and writes diagnostics; coarse settings allowed; never hands geometry to a renderer;
 * - validation: solves with the default settings, measures and writes results, QC and diagnostics; never hands
 *   geometry to a renderer;
 * - production-opt-in: may hand corrected geometry to a renderer. Needs the project's explicit opt-in, is refused for
 *   the protected productions, and is refused altogether while no production stage is wired to it (Stage III Part VI,
 *   global stage 4).
 *
 * The rules are src/core/run-mode.ts (ADR-048); whether a production stage consumes corrected garment geometry is
 * written once, in the physics manifest's `activation.production`. The garment engine names its "may work" switch
 * `solves`.
 */
import { runModeActivation } from '../../../core/engine.js';
import { resolveRunMode, type RunModeDefinition, type RunModeRequest } from '../../../core/run-mode.js';
import { manifest } from '../manifest.js';
import { GARMENT_MODES, type GarmentMode } from './contracts.js';

export const GARMENT_MODE_ENV = 'FAE_GARMENT_PHYSICS';

/** No production stage consumes corrected garment geometry yet: wiring it is Part VI (docs/physics/ROADMAP.md). */
export const PRODUCTION_STAGES_USE_GARMENT_PHYSICS = runModeActivation(manifest).production;

/** `requested` (a CLI flag, a test) wins over the environment; `projectOptIn`: the project's own configuration asks for production use. */
export type ModeRequest = RunModeRequest;

export interface ResolvedMode {
  mode: GarmentMode;
  /** where the mode came from */
  source: 'default' | 'environment' | 'request';
  /** the engine may solve */
  solves: boolean;
  /** results and diagnostics may be written under output/_physics */
  writes: boolean;
  /** corrected geometry may be handed to a renderer */
  feedsRenderer: boolean;
}

/** frozen: an importer cannot open the production gate in process (the constant it replaces could not be assigned either) */
export const GARMENT_RUN_MODE: Readonly<RunModeDefinition> = Object.freeze({
  label: 'garment physics',
  subject: 'garment physics',
  env: GARMENT_MODE_ENV,
  modes: GARMENT_MODES,
  productionConsumer: PRODUCTION_STAGES_USE_GARMENT_PHYSICS,
  notConsumedMessage: 'no production stage consumes corrected garment geometry yet (Stage III Part VI); use validation',
});

/**
 * The mode a run may use. Throws on an unknown mode and on a production request that is not allowed; never falls back
 * silently to a weaker or stronger mode than the one asked for.
 */
export function resolveGarmentMode(r: ModeRequest = {}): ResolvedMode {
  const { mode, source, runs, writes, feedsRenderer } = resolveRunMode(GARMENT_RUN_MODE, r);
  return { mode, source, solves: runs, writes, feedsRenderer };
}
