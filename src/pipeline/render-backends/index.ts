/**
 * The render-backend registry (ADR-046, docs/production/adr/ADR-046-render-backend-interface.md). The render stage,
 * the job planner, the shot renderer and the backend QC checks find a backend here by the name a shot's plan carries;
 * none of them names a backend. A new backend is one module of this folder and one entry below (ADR-046 lists the rest:
 * the name in the closed enums of the spec and the configuration, its configuration block, its frame-library row).
 */
import { cyclesBackend } from './cycles.js';
import { threejsBackend } from './threejs.js';
import type { RenderBackend } from './types.js';

export type * from './types.js';
export { RENDER_FEATURES } from './types.js';

/** Every backend, the fallback (Three.js) first. Shared code takes a registry as a parameter, defaulting to this one. */
export const RENDER_BACKENDS: readonly RenderBackend[] = Object.freeze([threejsBackend, cyclesBackend] as RenderBackend[]);

/** The backend named `name` in `registry`; a name no backend has is an error (a plan never names one). */
export function backendOf(name: string, registry: readonly RenderBackend[] = RENDER_BACKENDS): RenderBackend {
  const b = registry.find((x) => x.name === name);
  if (!b) throw new Error(`no render backend named "${name}" (registered: ${registry.map((x) => x.name).join(', ')})`);
  return b;
}

/** The backend every shot falls back to: exactly one per registry. */
export function fallbackBackend(registry: readonly RenderBackend[] = RENDER_BACKENDS): RenderBackend {
  const all = registry.filter((b) => b.fallback);
  if (all.length !== 1) throw new Error(`a render-backend registry needs exactly one fallback backend, has ${all.length} (${all.map((b) => b.name).join(', ') || 'none'})`);
  return all[0];
}
