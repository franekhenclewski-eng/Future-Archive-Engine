/**
 * The solver adapters a caller can choose by name (docs/physics/JOLT_ADAPTER.md). Rapier is the default everywhere:
 * `simulate`, `simulateCached` and the physics CLI use it unless a caller names another adapter. Jolt is an optional
 * second rigid-body solver, opt-in only; its package is an optional dependency, loaded on the first Jolt run.
 */
import { joltAdapter } from './adapters/jolt.js';
import { rapierAdapter } from './adapters/rapier.js';
import type { SolverAdapter } from './solver.js';

export const SOLVERS = { rapier: rapierAdapter, jolt: joltAdapter } as const satisfies Record<string, SolverAdapter>;
export type SolverId = keyof typeof SOLVERS;
/** the adapter FAE uses when a caller names none */
export const DEFAULT_SOLVER: SolverId = 'rapier';

/** the adapter called `id`; an unknown id is an error that lists the known ones */
export function solverAdapter(id: string = DEFAULT_SOLVER): SolverAdapter {
  if (!Object.hasOwn(SOLVERS, id)) throw new Error(`unknown physics solver '${id}' (known: ${Object.keys(SOLVERS).join(', ')})`);
  return SOLVERS[id as SolverId];
}
