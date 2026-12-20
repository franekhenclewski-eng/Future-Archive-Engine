/**
 * Run modes of the character detail engine (docs/character-detail/README.md). The engine is **disabled** unless a caller asks for a mode;
 * nothing in a production render, an approved project or the character generator asks for one.
 *
 * - disabled: the commands that write under output/ stop with "nothing runs" (src/cli/detail.ts: head-export, views,
 *   hair-body, hair-export, hair-plan, hair-sequence, and hair-colour with --write or --next). *Corrected in the final
 *   review* ("nothing runs, nothing is read"): the CLI's read-only commands (iris, optics, check, expressions, bench,
 *   hair-colour without --write) run without a run mode, read head exports and catalogue files and print; check, iris
 *   and bench write a report only with --write, fixture and scalp-fixture the file they are given;
 * - preview: builds plans, strands and diagnostics; never hands detail to a renderer;
 * - validation: runs the validation suites with the default settings and writes results and diagnostics; never
 *   hands detail to a renderer.
 * - production-opt-in: may hand detail to a renderer. Needs the project's explicit opt-in, is refused for the
 *   protected productions, and is refused altogether while no production stage is wired to it (Stage III Part VI,
 *   global stage 4).
 *
 * The rules are src/core/run-mode.ts (ADR-048); whether a production stage consumes character detail is written once,
 * in the manifest's `activation.production`.
 */
import { runModeActivation } from '../../core/engine.js';
import { RUN_MODES, resolveRunMode, type RunModeDefinition, type RunModeRequest, type ResolvedRunMode } from '../../core/run-mode.js';
import { manifest } from './manifest.js';

export const DETAIL_MODES = RUN_MODES;
export type DetailMode = (typeof DETAIL_MODES)[number];

export const DETAIL_MODE_ENV = 'FAE_CHARACTER_DETAIL';

/** No production stage consumes character detail yet: renderer integration is Stage III Part VI. */
export const PRODUCTION_STAGES_USE_CHARACTER_DETAIL = runModeActivation(manifest).production;

export type DetailModeRequest = RunModeRequest;
export type ResolvedDetailMode = ResolvedRunMode;

/** frozen: an importer cannot open the production gate in process (the constant it replaces could not be assigned either) */
export const DETAIL_RUN_MODE: Readonly<RunModeDefinition> = Object.freeze({
  label: 'character-detail',
  subject: 'the character detail engine',
  env: DETAIL_MODE_ENV,
  modes: DETAIL_MODES,
  productionConsumer: PRODUCTION_STAGES_USE_CHARACTER_DETAIL,
  notConsumedMessage: 'no production stage consumes character detail yet (Stage III Part VI); use validation',
});

/** The mode a run may use. Throws on an unknown mode and on a production request that is not allowed; never falls back. */
export function resolveDetailMode(r: DetailModeRequest = {}): ResolvedDetailMode {
  return resolveRunMode(DETAIL_RUN_MODE, r);
}
