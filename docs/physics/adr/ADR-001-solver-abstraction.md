# ADR-001. Solver abstraction

**Status.** Accepted for the physics engine (opt-in; no production stage uses it).

## Context

The brief asks for physics that FAE owns, independent of any engine or renderer. The audit
([TECHNOLOGY_AUDIT.md](../TECHNOLOGY_AUDIT.md)) found no single solver best at everything: Rapier for breadth from
Node, Jolt for stacks, MuJoCo for reduced-coordinate accuracy.

## Decision

- A world is FAE data: `PhysicsWorldSpec` (`contracts.ts`), in SI units, validated by zod with cross-field checks.
- A solver is reached only through `SolverAdapter` / `SolverInstance` (`solver.ts`). No solver type appears outside
  `src/engines/physics/adapters/`.
- An adapter declares its capabilities. Before step 1 it refuses what it cannot do (`unsupported`, an error) and
  records what it only approximates (`approximations`, carried into `result.warnings`).
- The runner, QC, cache, diagnostics and CLI work on the result only, so a second adapter changes none of them.

## Evidence

- `tests/physics.test.ts`: refusal and approximation reports.
- The 15 benchmark scenarios run through the interface only ([BENCHMARKS.md](../BENCHMARKS.md)).
- Binding quirks (joint limits, spherical motors, cloth order) are contained in the adapter
  ([ARCHITECTURE.md](../ARCHITECTURE.md)).

## Consequences

- A second solver (Jolt) is one new file plus a scenario-by-scenario comparison.
- The adapter identity (package and version) is in every fingerprint, so switching solvers never reuses a cached
  result.
- Features a solver lacks are visible, never silently dropped.
