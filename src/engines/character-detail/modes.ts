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
 */
import { PROTECTED_PRODUCTIONS } from '../../core/delivery.js';

export const DETAIL_MODES = ['disabled', 'preview', 'validation', 'production-opt-in'] as const;
export type DetailMode = (typeof DETAIL_MODES)[number];

export const DETAIL_MODE_ENV = 'FAE_CHARACTER_DETAIL';

/** No production stage consumes character detail yet: renderer integration is Stage III Part VI. */
export const PRODUCTION_STAGES_USE_CHARACTER_DETAIL = false;

export interface DetailModeRequest {
  requested?: string;
  projectId?: string;
  projectOptIn?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface ResolvedDetailMode {
  mode: DetailMode;
  source: 'default' | 'environment' | 'request';
  runs: boolean;
  writes: boolean;
  feedsRenderer: boolean;
}

const isMode = (v: string): v is DetailMode => (DETAIL_MODES as readonly string[]).includes(v);

/** The mode a run may use. Throws on an unknown mode and on a production request that is not allowed; never falls back. */
export function resolveDetailMode(r: DetailModeRequest = {}): ResolvedDetailMode {
  const env = r.env ?? process.env;
  const fromEnv = (env[DETAIL_MODE_ENV] ?? '').trim();
  const raw = r.requested ?? (fromEnv || 'disabled');
  const source: ResolvedDetailMode['source'] = r.requested !== undefined ? 'request' : fromEnv ? 'environment' : 'default';
  if (!isMode(raw)) throw new Error(`character-detail: unknown mode "${raw}" (${DETAIL_MODES.join(', ')})`);
  const isProtected = !!r.projectId && (PROTECTED_PRODUCTIONS as readonly string[]).includes(r.projectId);
  if (isProtected && raw !== 'disabled') throw new Error(`character-detail: ${r.projectId} is a protected production; the character detail engine never runs in it`);
  if (raw === 'production-opt-in') {
    if (source === 'environment') throw new Error("character-detail: production use cannot be switched on from the environment; it needs the project's own opt-in");
    if (!r.projectId || !r.projectOptIn) throw new Error("character-detail: production use needs a project and that project's explicit opt-in");
    if (!PRODUCTION_STAGES_USE_CHARACTER_DETAIL) throw new Error('character-detail: no production stage consumes character detail yet (Stage III Part VI); use validation');
  }
  return { mode: raw, source, runs: raw !== 'disabled', writes: raw !== 'disabled', feedsRenderer: raw === 'production-opt-in' };
}
