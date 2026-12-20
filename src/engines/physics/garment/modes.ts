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
 */
import { PROTECTED_PRODUCTIONS } from '../../../core/delivery.js';
import { GARMENT_MODES, type GarmentMode } from './contracts.js';

export const GARMENT_MODE_ENV = 'FAE_GARMENT_PHYSICS';

/** No production stage consumes corrected garment geometry yet: wiring it is Part VI (docs/physics/ROADMAP.md). */
export const PRODUCTION_STAGES_USE_GARMENT_PHYSICS = false;

export interface ModeRequest {
  /** the mode asked for (a CLI flag, a test); wins over the environment */
  requested?: string;
  /** the project the run belongs to, if any */
  projectId?: string;
  /** the project's own configuration asks for production use */
  projectOptIn?: boolean;
  env?: NodeJS.ProcessEnv;
}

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

const isMode = (v: string): v is GarmentMode => (GARMENT_MODES as readonly string[]).includes(v);

/**
 * The mode a run may use. Throws on an unknown mode and on a production request that is not allowed; never falls back
 * silently to a weaker or stronger mode than the one asked for.
 */
export function resolveGarmentMode(r: ModeRequest = {}): ResolvedMode {
  const env = r.env ?? process.env;
  const fromEnv = (env[GARMENT_MODE_ENV] ?? '').trim();
  const raw = r.requested ?? (fromEnv || 'disabled');
  const source: ResolvedMode['source'] = r.requested !== undefined ? 'request' : fromEnv ? 'environment' : 'default';
  if (!isMode(raw)) throw new Error(`garment physics: unknown mode "${raw}" (${GARMENT_MODES.join(', ')})`);
  if (raw === 'production-opt-in') {
    if (r.projectId && (PROTECTED_PRODUCTIONS as readonly string[]).includes(r.projectId))
      throw new Error(`garment physics: ${r.projectId} is a protected production; garment physics never runs in it`);
    if (source === 'environment') throw new Error("garment physics: production use cannot be switched on from the environment; it needs the project's own opt-in");
    if (!r.projectId || !r.projectOptIn) throw new Error("garment physics: production use needs a project and that project's explicit opt-in");
    if (!PRODUCTION_STAGES_USE_GARMENT_PHYSICS) throw new Error('garment physics: no production stage consumes corrected garment geometry yet (Stage III Part VI); use validation');
  }
  if (r.projectId && (PROTECTED_PRODUCTIONS as readonly string[]).includes(r.projectId) && raw !== 'disabled')
    throw new Error(`garment physics: ${r.projectId} is a protected production; garment physics never runs in it`);
  return { mode: raw, source, solves: raw !== 'disabled', writes: raw !== 'disabled', feedsRenderer: raw === 'production-opt-in' };
}
