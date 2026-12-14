# ADR-009. Simulation caching

**Status.** Accepted for the physics engine.

## Decision

- A result is stored under `output/_physics/<world id>/<input fingerprint>/` (`spec.json`, `result.json`).
- It is reused only if the stored schema and fingerprint match. `FAE_PHYSICS_CACHE=off` turns reuse off.
- `output/` is never committed. Committed benchmark data is small JSON in `docs/physics/benchmarks/`.

## Evidence

`tests/physics-sim.test.ts`: a second run reuses the stored result; a changed input does not.

## Consequences

Resuming in a new container re-simulates: `output/` does not survive the container, as for renders.
