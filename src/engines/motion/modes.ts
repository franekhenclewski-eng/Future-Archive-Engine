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
 */
import { PROTECTED_PRODUCTIONS } from '../../core/delivery.js';

export const MOTION_MODES = ['disabled', 'preview', 'validation', 'production-opt-in'] as const;
export type MotionMode = (typeof MOTION_MODES)[number];

export const MOTION_MODE_ENV = 'FAE_MOTION';

/** No production stage consumes motion tracks yet: renderer integration is Stage III Part VI. */
export const PRODUCTION_STAGES_USE_MOTION = false;

export interface MotionModeRequest {
  requested?: string;
  projectId?: string;
  projectOptIn?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface ResolvedMotionMode {
  mode: MotionMode;
  source: 'default' | 'environment' | 'request';
  runs: boolean;
  writes: boolean;
  feedsRenderer: boolean;
}

const isMode = (v: string): v is MotionMode => (MOTION_MODES as readonly string[]).includes(v);

/** The mode a run may use. Throws on an unknown mode and on a production request that is not allowed; never falls back. */
export function resolveMotionMode(r: MotionModeRequest = {}): ResolvedMotionMode {
  const env = r.env ?? process.env;
  const fromEnv = (env[MOTION_MODE_ENV] ?? '').trim();
  const raw = r.requested ?? (fromEnv || 'disabled');
  const source: ResolvedMotionMode['source'] = r.requested !== undefined ? 'request' : fromEnv ? 'environment' : 'default';
  if (!isMode(raw)) throw new Error(`motion: unknown mode "${raw}" (${MOTION_MODES.join(', ')})`);
  const isProtected = !!r.projectId && (PROTECTED_PRODUCTIONS as readonly string[]).includes(r.projectId);
  if (isProtected && raw !== 'disabled') throw new Error(`motion: ${r.projectId} is a protected production; the motion engine never runs in it`);
  if (raw === 'production-opt-in') {
    if (source === 'environment') throw new Error("motion: production use cannot be switched on from the environment; it needs the project's own opt-in");
    if (!r.projectId || !r.projectOptIn) throw new Error("motion: production use needs a project and that project's explicit opt-in");
    if (!PRODUCTION_STAGES_USE_MOTION) throw new Error('motion: no production stage consumes motion tracks yet (Stage III Part VI); use validation');
  }
  return { mode: raw, source, runs: raw !== 'disabled', writes: raw !== 'disabled', feedsRenderer: raw === 'production-opt-in' };
}
