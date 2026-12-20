/**
 * Run modes of the motion engine (docs/motion/README.md). The engine is **disabled** unless a caller asks for a mode;
 * nothing in a production render, an approved project or the character generator asks for one.
 *
 * - disabled: nothing runs, nothing is read, nothing is written;
 * - preview: builds tracks and writes diagnostics; never hands motion to a renderer;
 * - validation: builds tracks with the default settings, runs motion QC and writes results and diagnostics; never
 *   hands motion to a renderer;
 * - production-opt-in: may hand motion to a renderer. Needs the project's explicit opt-in, is refused for the
 *   protected productions, and is refused altogether while no production stage is wired to it (Stage III Part VI,
 *   global stage 4).
 *
 * The rules are src/core/run-mode.ts (ADR-048); whether a production stage consumes motion is written once, in the
 * manifest's `activation.production`.
 */
import { runModeActivation } from '../../core/engine.js';
import { RUN_MODES, resolveRunMode, type RunModeDefinition, type RunModeRequest, type ResolvedRunMode } from '../../core/run-mode.js';
import { manifest } from './manifest.js';

export const MOTION_MODES = RUN_MODES;
export type MotionMode = (typeof MOTION_MODES)[number];

export const MOTION_MODE_ENV = 'FAE_MOTION';

/** No production stage consumes motion tracks yet: renderer integration is Stage III Part VI. */
export const PRODUCTION_STAGES_USE_MOTION = runModeActivation(manifest).production;

export type MotionModeRequest = RunModeRequest;
export type ResolvedMotionMode = ResolvedRunMode;

/** frozen: an importer cannot open the production gate in process (the constant it replaces could not be assigned either) */
export const MOTION_RUN_MODE: Readonly<RunModeDefinition> = Object.freeze({
  label: 'motion',
  subject: 'the motion engine',
  env: MOTION_MODE_ENV,
  modes: MOTION_MODES,
  productionConsumer: PRODUCTION_STAGES_USE_MOTION,
  notConsumedMessage: 'no production stage consumes motion tracks yet (Stage III Part VI); use validation',
});

/** The mode a run may use. Throws on an unknown mode and on a production request that is not allowed; never falls back. */
export function resolveMotionMode(r: MotionModeRequest = {}): ResolvedMotionMode {
  return resolveRunMode(MOTION_RUN_MODE, r);
}
