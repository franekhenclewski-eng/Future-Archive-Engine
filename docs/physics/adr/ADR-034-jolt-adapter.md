# ADR-034. Jolt Physics as an optional second solver

**Status.** Accepted for the physics engine (opt-in). Rapier stays the default. Jolt is not a production solver.

## Context

The Stage III Part I audit measured Jolt 1.1.2 (WASM) and rated it "evaluate further". It had the best stack and pile
results and exact state recording, but it was not wired to FAE's contract
([TECHNOLOGY_AUDIT.md](../TECHNOLOGY_AUDIT.md), [ADR-002](ADR-002-rigid-technology.md)). Part VI, Section 6 asks for a
decision:
- adopt via an isolated adapter;
- use it selectively;
- keep the existing solver;
- or defer.

If Jolt is adopted, the integration has to meet these conditions:
- a clear adapter boundary;
- optional at first;
- deterministic tests;
- reset and recovery;
- documented limitations;
- unsupported inputs refused with useful diagnostics, and no silent substitution of defaults.

## Decision

**Adopt through an isolated, optional adapter.** `src/engines/physics/adapters/jolt.ts` implements the existing
`SolverAdapter` interface ([ADR-001](ADR-001-solver-abstraction.md)) for `jolt-physics` 1.1.2 (`wasm-compat` build).

- **Selection is by name only.** It is available through `solverAdapter('jolt')`, `{ adapter: joltAdapter }` and the
  physics CLI's `--solver jolt`. Rapier stays the default of `simulate`, `simulateCached`, `runScenario` and the CLI.
  No flag, environment variable or production stage selects Jolt.
- **`jolt-physics` is an optional dependency**, pinned exactly at 1.1.2 under `optionalDependencies`. It is only
  loaded by a dynamic import when a caller chooses Jolt, so an install that omits optional packages runs every Rapier
  path.
- **The capabilities are declared honestly.** Jolt has no reduced-coordinate joints, no cloth and no FEM soft bodies.
  The adapter has its own refusals (`SolverAdapter.refusals`, a new optional member, and `refusalsOf`):
  - a body with both sensor and solid colliders;
  - colliders of one body on different layers;
  - a kinematic triangle mesh;
  - revolute limits wider than a turn;
  - more than 10 240 bodies;
  - an initial velocity above Jolt's caps.

  All are refused before the first step and before the module loads. Every inexact mapping is a warning in the result.
  One limit is checked during the run: a collision step whose contact manifolds reach Jolt's capacity (10 240) stops
  the run with an error, because Jolt drops the contacts past it without reporting them.
- **The mapping choices that change results** are made explicit and tested:
  - convex radius 0;
  - the gyroscopic force on;
  - FAE's friction and restitution rule per contact and per collider;
  - a restitution threshold of 0.1 m/s instead of 1 m/s;
  - 1 mm allowed penetration;
  - joints measured from the middle of their limits;
  - swing-twist frames for spherical motors.
- **Determinism and recovery.** The same build on the same machine is bit-exact. Resuming from a checkpoint is
  bit-exact. Reset replays a run bit for bit. A module that failed inside WebAssembly is discarded, and a failed load
  is retried.
- **Engine versioning.** The physics engine contract goes from 1.0.0 to 1.1.0 (additive). The engine version (0.2.0),
  which is hashed into every Part I fingerprint, does not change, because no Rapier result changes. The world contract
  (1.0.0) is unchanged.

## Evidence

[JOLT_ADAPTER.md](../JOLT_ADAPTER.md) has the full numbers. In short:
- Jolt runs 10 of the 15 benchmark scenarios and passes all 10, with the Rapier tests' tolerances and the physical QC.
  It refuses the other 5 (c2, e1, e2, f1, f2) by capability.
- Against Rapier, Jolt has:
  - lower energy drift on free rotation (−5·10⁻⁷ J against 0.003 J);
  - less overlap at a CCD impact (1.0 mm against 15.6 mm);
  - a lower static incline creep (1.7 mm against 4.2 mm).
- Jolt has more joint separation at a hinge limit (0.24 mm against 0.009 mm). Its 40-box rubber pile settles more
  slowly (1.25 J against 0.12 J kinetic energy at 4 s; open, recorded).
- `tests/physics-jolt.test.ts` covers:
  - loading and retry;
  - refusals;
  - the ten scenarios;
  - determinism and bit-exact resume, including time-windowed joints;
  - reset;
  - 200 world cycles without heap growth, and the world of a failed run freed;
  - the contact capacity;
  - regressions for each mapping defect found while building the adapter, and the mappings checked against the
    analytic values and Rapier.
- Licence: MIT, verified from the package's `LICENSE` and `package.json`. The compiled runtime is under MIT/NCSA and
  Apache-2.0 WITH LLVM-exception.

## Rejected alternatives

- **Use Jolt selectively in production now.** Rejected for now. Jolt is not cross-platform deterministic in the npm
  build, so a cache made on one machine may not be valid on another. There is no settling-pile scenario. Solved
  contact impulses are not available. Rapier already passes every scenario.
- **Retain Rapier only (no adapter).** Rejected. The adapter is isolated and optional, and it costs nothing at run
  time for Rapier users. It keeps a measured second solver ready for large rigid scenes and gives an independent check
  of Rapier's results.
- **Defer.** Rejected. The adapter is complete, tested and documented, so deferring would only postpone the same work.
- **A regular dependency.** Rejected in favour of an optional one. The package is 46.8 MB unpacked, and the
  production chain never needs it.
- **The multithreaded builds.** Rejected. They start worker threads and do not support the JavaScript callbacks the
  adapter needs (contacts, sensors, the per-contact material rule).
- **Jolt soft bodies as FAE cloth or FEM.** Rejected. They are a different model (XPBD), not calibrated against
  FAE's materials, so those specs are refused instead.

## Consequences

- Two solvers double the validation matrix for any shot that uses Jolt. A Jolt run must be checked with the same QC,
  and its warnings read.
- Upgrading `jolt-physics` changes every Jolt fingerprint, and needs the Jolt tests and
  `npm run physics -- bench --solver jolt` again.
- Promoting Jolt to a production solver needs:
  - a settling-pile scenario that both solvers pass;
  - a decision on cross-platform determinism;
  - QC on real shots;
  - the owner's approval ([JOLT_ADAPTER.md](../JOLT_ADAPTER.md), "Maintenance and re-evaluation").
- Removing the adapter is a contained change: the adapter file, its entry in `solvers.ts`, its exports, its test
  file and the optional dependency.
