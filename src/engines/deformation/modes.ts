/**
 * Run modes of the deformation engine (docs/deformation/FEATURE_FLAGS.md). The engine is **disabled** unless a caller asks
 * for a mode; nothing in a production render, an approved project or the character generator asks for one.
 *
 * - disabled: nothing runs, nothing is read, nothing is written;
 * - preview: deforms and writes diagnostics; never hands geometry to a renderer;
 * - validation: deforms with the default settings, measures (C10 mirror) and writes results and diagnostics; never hands
 *   geometry to a renderer;
 * - production-opt-in: may hand corrected geometry to a renderer. Needs the project's explicit opt-in, is refused for
 *   the protected productions, and is refused altogether while no production stage is wired to it (Stage III Part VI,
 *   global stage 4).
 *
 * The rules are src/core/run-mode.ts (ADR-048); whether a production stage consumes corrected skin is written once, in
 * the manifest's `activation.production`. `ResolvedDeformationMode`: `runs` = the engine may deform; `writes` = results
 * and diagnostics may be written under output/_deformation; `feedsRenderer` = corrected geometry may be handed to a
 * renderer.
 */
import { runModeActivation } from '../../core/engine.js';
import { RUN_MODES, resolveRunMode, type RunModeDefinition, type RunModeRequest, type ResolvedRunMode } from '../../core/run-mode.js';
import { manifest } from './manifest.js';

export const DEFORMATION_MODES = RUN_MODES;
export type DeformationMode = (typeof DEFORMATION_MODES)[number];

export const DEFORMATION_MODE_ENV = 'FAE_DEFORMATION';

/** No production stage consumes corrected skin yet: renderer integration is Stage III Part VI. */
export const PRODUCTION_STAGES_USE_DEFORMATION = runModeActivation(manifest).production;

export type DeformationModeRequest = RunModeRequest;
export type ResolvedDeformationMode = ResolvedRunMode;

/** frozen: an importer cannot open the production gate in process (the constant it replaces could not be assigned either) */
export const DEFORMATION_RUN_MODE: Readonly<RunModeDefinition> = Object.freeze({
  label: 'deformation',
  subject: 'the deformation engine',
  env: DEFORMATION_MODE_ENV,
  modes: DEFORMATION_MODES,
  productionConsumer: PRODUCTION_STAGES_USE_DEFORMATION,
  notConsumedMessage: 'no production stage consumes corrected skin yet (Stage III Part VI); use validation',
});

/** The mode a run may use. Throws on an unknown mode and on a production request that is not allowed; never falls back. */
export function resolveDeformationMode(r: DeformationModeRequest = {}): ResolvedDeformationMode {
  return resolveRunMode(DEFORMATION_RUN_MODE, r);
}
