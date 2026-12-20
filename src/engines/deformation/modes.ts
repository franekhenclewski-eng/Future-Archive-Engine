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
 */
import { PROTECTED_PRODUCTIONS } from '../../core/delivery.js';

export const DEFORMATION_MODES = ['disabled', 'preview', 'validation', 'production-opt-in'] as const;
export type DeformationMode = (typeof DEFORMATION_MODES)[number];

export const DEFORMATION_MODE_ENV = 'FAE_DEFORMATION';

/** No production stage consumes corrected skin yet: renderer integration is Stage III Part VI. */
export const PRODUCTION_STAGES_USE_DEFORMATION = false;

export interface DeformationModeRequest {
  /** the mode asked for (a CLI flag, a test); wins over the environment */
  requested?: string;
  /** the project the run belongs to, if any */
  projectId?: string;
  /** the project's own configuration asks for production use */
  projectOptIn?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface ResolvedDeformationMode {
  mode: DeformationMode;
  source: 'default' | 'environment' | 'request';
  /** the engine may deform */
  runs: boolean;
  /** results and diagnostics may be written under output/_deformation */
  writes: boolean;
  /** corrected geometry may be handed to a renderer */
  feedsRenderer: boolean;
}

const isMode = (v: string): v is DeformationMode => (DEFORMATION_MODES as readonly string[]).includes(v);

/** The mode a run may use. Throws on an unknown mode and on a production request that is not allowed; never falls back. */
export function resolveDeformationMode(r: DeformationModeRequest = {}): ResolvedDeformationMode {
  const env = r.env ?? process.env;
  const fromEnv = (env[DEFORMATION_MODE_ENV] ?? '').trim();
  const raw = r.requested ?? (fromEnv || 'disabled');
  const source: ResolvedDeformationMode['source'] = r.requested !== undefined ? 'request' : fromEnv ? 'environment' : 'default';
  if (!isMode(raw)) throw new Error(`deformation: unknown mode "${raw}" (${DEFORMATION_MODES.join(', ')})`);
  const isProtected = !!r.projectId && (PROTECTED_PRODUCTIONS as readonly string[]).includes(r.projectId);
  if (isProtected && raw !== 'disabled') throw new Error(`deformation: ${r.projectId} is a protected production; the deformation engine never runs in it`);
  if (raw === 'production-opt-in') {
    if (source === 'environment') throw new Error("deformation: production use cannot be switched on from the environment; it needs the project's own opt-in");
    if (!r.projectId || !r.projectOptIn) throw new Error("deformation: production use needs a project and that project's explicit opt-in");
    if (!PRODUCTION_STAGES_USE_DEFORMATION) throw new Error('deformation: no production stage consumes corrected skin yet (Stage III Part VI); use validation');
  }
  return { mode: raw, source, runs: raw !== 'disabled', writes: raw !== 'disabled', feedsRenderer: raw === 'production-opt-in' };
}
