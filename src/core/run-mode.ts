/**
 * Run modes of the validation-only engines (ADR-048, docs/production/adr/ADR-048-engine-activation.md): the one
 * implementation of the gate each of them applies before it does any work. Every such engine keeps its own
 * `modes.ts` with its own exported names: a `RunModeDefinition` and a call to `resolveRunMode`. Its manifest's
 * `activation` (src/core/engine.ts) says that it is switched by a run mode, names the environment variable and holds
 * the one `production` value the gate reads.
 *
 * - disabled: the default; nothing runs, nothing is written;
 * - preview: runs and writes diagnostics; coarse settings allowed; never hands anything to a renderer;
 * - validation: runs with the default settings and writes results and diagnostics; never hands anything to a
 *   renderer;
 * - production-opt-in: may hand results to a renderer. Needs a request (never the environment), a project and that
 *   project's explicit opt-in, and a production stage that consumes the engine (`productionConsumer`).
 *
 * Every mode but `disabled` is refused for the protected productions (ARCHIVE 001–003). An unknown mode is an error,
 * never a fallback to another mode.
 */
import { PROTECTED_PRODUCTIONS } from './delivery.js';

export const RUN_MODES = ['disabled', 'preview', 'validation', 'production-opt-in'] as const;
export type RunMode = (typeof RUN_MODES)[number];

/** What one engine's gate needs to know about the engine. */
export interface RunModeDefinition {
  /** what every message starts with ("motion", "garment physics") */
  label: string;
  /** what never runs in a protected production ("the motion engine", "garment physics") */
  subject: string;
  /** the environment variable a mode may come from (the manifest's `activation.env`) */
  env: string;
  /** the modes the engine accepts, in the order the unknown-mode message lists them */
  modes: readonly RunMode[];
  /** whether a production stage consumes the engine's results (the manifest's `activation.production`) */
  productionConsumer: boolean;
  /** why production-opt-in is refused while nothing consumes the engine (the text after "<label>: ") */
  notConsumedMessage: string;
}

export interface RunModeRequest {
  /** the mode asked for (a CLI flag, a test); wins over the environment */
  requested?: string;
  /** the project the run belongs to, if any */
  projectId?: string;
  /** the project's own configuration asks for production use */
  projectOptIn?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface ResolvedRunMode {
  mode: RunMode;
  /** where the mode came from */
  source: 'default' | 'environment' | 'request';
  /** the engine may do its work */
  runs: boolean;
  /** results and diagnostics may be written under output/ */
  writes: boolean;
  /** results may be handed to a renderer */
  feedsRenderer: boolean;
}

const isProtected = (projectId: string | undefined): boolean => !!projectId && (PROTECTED_PRODUCTIONS as readonly string[]).includes(projectId);

/**
 * The mode a run may use: the request's mode, else the environment's (trimmed), else `disabled`. Throws on an unknown
 * mode and on a request that is not allowed; never falls back.
 */
export function resolveRunMode(def: RunModeDefinition, r: RunModeRequest = {}): ResolvedRunMode {
  const env = r.env ?? process.env;
  const fromEnv = (env[def.env] ?? '').trim();
  const raw = r.requested ?? (fromEnv || 'disabled');
  const source: ResolvedRunMode['source'] = r.requested !== undefined ? 'request' : fromEnv ? 'environment' : 'default';
  const mode = def.modes.find((m) => m === raw);
  if (mode === undefined) throw new Error(`${def.label}: unknown mode "${raw}" (${def.modes.join(', ')})`);
  if (isProtected(r.projectId) && mode !== 'disabled') throw new Error(`${def.label}: ${r.projectId} is a protected production; ${def.subject} never runs in it`);
  if (mode === 'production-opt-in') {
    if (source === 'environment') throw new Error(`${def.label}: production use cannot be switched on from the environment; it needs the project's own opt-in`);
    if (!r.projectId || !r.projectOptIn) throw new Error(`${def.label}: production use needs a project and that project's explicit opt-in`);
    if (!def.productionConsumer) throw new Error(`${def.label}: ${def.notConsumedMessage}`);
  }
  return { mode, source, runs: mode !== 'disabled', writes: mode !== 'disabled', feedsRenderer: mode === 'production-opt-in' };
}
