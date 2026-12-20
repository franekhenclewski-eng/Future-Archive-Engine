# ADR-034. Jolt Physics adoption (Part VI, Section 6.4)

**Status.** Accepted for the physics engine (opt-in). Outcome 1 of Section 6.4: Jolt is adopted through an isolated
adapter. Rapier stays the default solver of every path. Jolt is not a production solver, and no production default,
flag or output changes. The record was first written with the adapter (commit `63486f1`). This revision, of
2026-12-20, adds the controlled benchmarks (`6442682`) and the verification of the adapter (`3c528a4`). The decision
did not change.

## Context

- **Part I.** The Part I audit measured `jolt-physics` 1.1.2 on raw engines and rated it "evaluate further; second
  adapter candidate behind `SolverAdapter`". It had the best stack and pile results and exact state recording
  ([TECHNOLOGY_AUDIT.md](../TECHNOLOGY_AUDIT.md), [ADR-002](ADR-002-rigid-technology.md)).
- **Section 6.4** asks for one of four outcomes:
  1. adopt Jolt through an isolated adapter;
  2. use it selectively for appropriate rigid-body interactions;
  3. retain the existing implementation;
  4. defer because of unresolved technical or licensing issues.

  An adopted integration must:
  - use a clear adapter boundary;
  - preserve existing contracts;
  - remain optional at first;
  - include deterministic tests, and reset and recovery;
  - not force unrelated systems to depend on Jolt;
  - have documented limitations.
- **Section 1.1.** Activating an experimental physics system as a production default needs the owner's approval. So
  does any production-default change that could alter existing output.
- **The physics engine is itself opt-in.** No production stage runs a solver. The pipeline imports only the engine's
  manifest (`src/pipeline/engines.ts`, `required: false`). No film and none of ARCHIVE 001–003 uses it.
- **Scope.** This decision is about rigid-body simulation only: rigid and kinematic bodies, contacts, sensors and
  maximal-coordinate joints. It does not touch kinematic animation, procedural motion, the approximate secondary
  dynamics of hair and accessories, the garment fit, cloth, FEM soft bodies or reduced-coordinate articulations.

**Evidence.** Every measurement was made in this repository's cloud container (4 vCPU, Node v22.23.5):
1. **Licence, version and maintenance**, re-checked on 2026-12-17
   ([TECHNOLOGY_AUDIT.md, Part VI re-evaluation](../TECHNOLOGY_AUDIT.md#part-vi-re-evaluation-jolt-physics)).
2. **FAE's 15 benchmark scenarios** on both solvers ([JOLT_ADAPTER.md](../JOLT_ADAPTER.md),
   "Results").
3. **The controlled benchmarks S1–S9**: 34 variants, each run through FAE's own `simulate()` with each adapter
   ([benchmarks/jolt-vs-rapier.json](../benchmarks/jolt-vs-rapier.json); JOLT_ADAPTER.md, "Controlled benchmarks").
4. **The verification of the adapter.**
   - Mutation testing: 30 single mutations of `adapters/jolt.ts`, all killed by the 38 tests.
   - Probes of its limits.
   - Two defects found and fixed, each with a regression test: contacts were silently dropped at Jolt's contact
     capacity, and `simulate` did not free the world of a failed run.

## Decision

**Outcome 1: adopt Jolt through an isolated adapter.**
- Jolt stays optional and opt-in.
- Rapier is retained as the default solver of every path.
- Outcome 2 (sending selected rigid-body interactions to Jolt in production) is not taken now. Its conditions are
  under [Changing a default](#changing-a-default).

### What stays the default

| path | solver | changed by this decision |
|---|---|---|
| `simulate(spec)`, `simulateCached(spec)`, `runScenario(s)` without an `adapter` | Rapier | no |
| `solverAdapter()` with no name, `DEFAULT_SOLVER` | `'rapier'` | no |
| `npm run physics -- bench` and `run` without `--solver` | Rapier | no |
| the other physics commands (`character`, `dressed`, `garment`, `garment-bench`, `feet`) | Rapier (they have no solver option) | no |
| character proxies, ragdolls, equipment dynamics, foot anchors, cloth, FEM | Rapier only | no |
| production stages, films, ARCHIVE 001–003 | none: no production stage runs a solver | no |
| production flags and environment variables | unchanged; none was added for the solver | no |

### How Jolt is selected

Jolt runs only when a caller names it:
- **In code:**
  - `simulate(spec, { adapter: joltAdapter })`;
  - `simulateCached(spec, { adapter: joltAdapter })`;
  - `runScenario(s, { adapter: joltAdapter })`;
  - `solverAdapter('jolt')` (`src/engines/physics/solvers.ts`).
- **In the CLI:**
  - `npm run physics -- bench [ids…] --solver jolt`;
  - `npm run physics -- run <world.json> --solver jolt`.

How selection behaves:
- An unknown solver name is an error, and so is `--solver` without a name. Neither falls back to Rapier.
- The adapter that ran is recorded in `result.solver` and is part of the input fingerprint. So a cached result of one
  solver is never served for the other.

The package is `jolt-physics` 1.1.2, pinned exactly under `optionalDependencies`, build `jolt-physics/wasm-compat`.
Only `adapters/jolt.ts` imports it: a type-only import, and the dynamic import in `loadJolt()`. If the package is
missing, every Rapier path runs unchanged, and choosing Jolt fails with an error that names `jolt-physics@1.1.2`.

### How the adapter meets Section 6.4

| requirement | how | evidence |
|---|---|---|
| clear adapter boundary | Only `adapters/jolt.ts` imports `jolt-physics`. The rest of FAE sees the `SolverAdapter` interface, constants and `loadJolt()`, which is exported the way `loadRapier()` is. Outside the physics engine, only the physics CLI's `--solver` reaches it. | source |
| existing contracts preserved | `SolverAdapter` gains one optional member (`refusals`). The world contract (1.0.0), the runner, the physical QC, the cache and the fingerprints are unchanged. The engine contract goes from 1.0.0 to 1.1.0 (additive). The engine version 0.2.0, which every Part I fingerprint hashes, is unchanged. No Rapier result changes. | the Rapier test files pass unchanged |
| optional at first | It is opt-in by name, and the package is an optional dependency. | package moved aside: Rapier runs, and Jolt fails with a named error |
| deterministic tests | On the same build and machine, a repeat gives an identical state hash. Resuming from a checkpoint is bit-exact, including time-windowed joints checkpointed before, inside and after their windows. All 14 controlled scenarios replay bit for bit: twice in one process, from 1 to 3 mid-run snapshots, and in a fresh process. | `tests/physics-jolt.test.ts`; record S9 |
| reset and recovery | Reset (from a step-0 snapshot or a fresh world) replays bit for bit. 200 cycles of create, snapshot, restore and dispose show no heap growth. Four kinds of corrupt snapshot are each refused with a message, and the next run is identical. A module that failed inside WebAssembly is discarded and loaded again. A failed load is retried. A run that fails part way frees its world. A collision step that reaches Jolt's contact capacity stops the run with an error. | tests; record S8 |
| unrelated systems not tied to Jolt | A Rapier run never loads the module. `npm ci --omit=optional` keeps every Rapier path. | mocked-module tests; manual check |
| documented limitations | Below, and in [JOLT_ADAPTER.md](../JOLT_ADAPTER.md) (refusals, approximations, memory and limits). | |

### Documented limitations

**Refused before the first step, before the module loads:**
- by capability: reduced-coordinate joints, cloth and FEM soft bodies. These are 5 of the 15 FAE scenarios: c2, e1,
  e2, f1 and f2;
- by the adapter:
  - sensor and solid colliders on one body;
  - one body's colliders on different layers;
  - a kinematic triangle mesh;
  - revolute limits wider than a turn;
  - more than 10 240 bodies;
  - an initial velocity above Jolt's caps.

**Stopped during the run:** a collision step whose contact manifolds reach 10 240. Past that number Jolt drops
contacts without telling the caller: in a 50 × 50 grid of cubes, 399 fell through the floor.

**Not checked:** Jolt's body-pair limit of 65 536. The binding gives no way to observe it, so it stays unchecked.

**Reported as warnings in every result:**
- `solver.contactHz` is not used (Baumgarte stabilisation, 1 mm allowed penetration);
- contact impulses are 0 (the binding exposes no solved impulses);
- restitution acts only above 0.1 m/s;
- the remaining warnings are listed in JOLT_ADAPTER.md, "Approximations".

**Measured, not refused, and the user's responsibility:**
- **Tunnelling.** Without CCD, Jolt's shot passes through a 5 mm wall from 30 m/s. The physical QC does not detect
  it. Set `ccd: true` on fast bodies.
- **Joint chains.** A ten-link maximal-coordinate chain at 4 iterations opens up to 7.15 mm, and P04 fails (Rapier:
  3.07 mm).
- **Hinge limits.** At its 90° limit, Jolt's door rebounds and is at 60.9° by 5 s; its hinge gap is 1.45 mm. Rapier's
  door stays at 90°, with a gap of 0.0006 mm.
- **Large piles.** With 1000 cubes, Jolt through the adapter takes 25.9 ms per step against 6.47 ms for Rapier.
  It creates more energy (450 J against 230 J between two samples) and leaves more cubes moving at 3 s (476 against
  139). A 40-box rubber pile settles more slowly: 1.25 J against 0.12 J at 4 s.
- **Determinism.** Results are bit-exact on the same build and the same machine only. The npm build is not compiled
  for cross-platform determinism, so `crossPlatformDeterminism` is false.
- **Events.** Contact and sensor events arrive about one step later than Rapier's (a sensor entry at 0.383 s against
  0.379 s).
- **Memory.** The heap is a fixed 128 MB, and each world uses about 20 MB of it, so about six worlds fit at once. The
  seventh aborts with out-of-memory; the module is then discarded and loaded again on the next call. Loading the module
  adds about 385 MB of RSS, and its first load in a fresh process took 1.8 s (Rapier: 22 MB and 162 ms).
- **Upstream fixes missing from 1.1.2.**
  - A swing-twist or 6DOF swing far outside its limits can hang `Step`. The adapter never builds a swing limit, so
    this cannot be reached.
  - Short capsules can sink.
  - Contact points can land far away.
  - Rotations of 1e-6 rad per step or less are dropped.

## Evidence

The scenario suite: Jolt runs 10 of the 15 FAE scenarios and passes all 10. It uses the Rapier tests' tolerances
(none widened) and FAE's physical QC.

Selected rows follow. Rows a6 and b1 are from the scenario suite; the rest are from the controlled benchmarks. Both
solvers ran with the same spec, timestep, iterations, materials and friction rule:

| measure | Rapier | Jolt | better |
|---|---|---|---|
| box at rest, settling into the floor at 5 s | 0.069 mm | 0.0003 mm | Jolt |
| ten-cube stack, top cube drop at 10 s | 2.24 mm | 1.06 mm | Jolt |
| ten-cube stack, largest speed after 5 s | 0.11 mm/s | 1.42 mm/s | Rapier |
| free fall against semi-implicit Euler | +15.3 mm | −0.01 mm | Jolt |
| incline, static cube creep | 4.20 mm | 1.71 mm | Jolt |
| free rotation, kinetic energy drift (scenario a6) | 0.0031 J | −5·10⁻⁷ J | Jolt |
| CCD thin wall, deepest overlap (scenario b1) | 15.6 mm | 1.0 mm | Jolt |
| capsule character through crates, largest overlap | 0.35 mm | 1.36 mm | Rapier |
| carried box, jitter relative to the hand (RMS) | 0.014 mm/s | 10⁻⁶ mm/s | Jolt |
| carried box, horizontal placement error | 0.018 mm | 0.14 mm | Rapier |
| box thrown at a table edge, corner in the table | 1.75 mm | 0.0005 mm | Jolt |
| ten-link chain, largest joint gap | 3.07 mm | 7.15 mm (P04 fails) | Rapier |
| door at its hinge limit, hinge gap | 0.0006 mm | 1.45 mm | Rapier |
| 200 cubes, resting penetration: engine-reported / geometric | 25.5 / 3.4 mm (P02 fails) | 0.91 / 0.91 mm | Jolt |
| 200 cubes, ms per step (with contact recording) | 1.32 (7.94) | 1.82 (2.09) | mixed |
| 1000 cubes, ms per step (with contact recording) | 6.47 (66.4) | 25.9 (25.6) | mixed |
| small scenes (under 20 bodies), ms per step | reference | 0.2–0.9 × Rapier's | Jolt |
| create, run 1 s, dispose (40 boxes), per cycle | 53 ms | 29 ms | Jolt |
| corrupt snapshots refused with an error | 1 of 4 | 4 of 4 | Jolt |
| replay: in-process, resumed, fresh process (14 scenarios) | bit-exact | bit-exact | equal |
| module load time; RSS added by loading | 162 ms; 22 MB | 1766 ms; 385 MB | Rapier |
| adapter size (code lines) at `63486f1`; FAE scenarios refused | 506; 0 of 15 | 931; 5 of 15 | Rapier |

Some of these numbers need a word of explanation:
- The times were measured on a shared container whose load average rose from 2.2 to 6.3. Only the ratios, timed
  interleaved, are useful.
- A third to a half of Jolt's time on the 1000-cube pile is the adapter's JavaScript contact listener. In a probe of
  1.5 s, Jolt without the listener took 12.5–15.2 ms per step and Jolt through the adapter 23.5–24.2 ms; Rapier took
  7.5–8.5 ms.

**Licence.** MIT throughout, read from the files: the binding's `LICENSE` and `package.json`, the SPDX header of
every shipped bundle, and the C++ `LICENSE` at the pinned upstream commit. The compiled Emscripten runtime parts are
MIT, University of Illinois/NCSA and Apache-2.0 WITH LLVM-exception. There is no GPL, AGPL, non-commercial or paid term.

**Taken together.** Jolt is better than the default on small rigid-contact scenes:
- resting contact;
- stacks;
- integrator agreement;
- carried props;
- impacts with CCD.

It is worse than the default on:
- joint chains and hinge limits;
- very large piles;
- module cost.

Neither engine is better on every measure. That is why Jolt is kept as a selectable second solver, and not made a
default.

## Alternatives considered

- **Outcome 2, use Jolt selectively in production now: not taken.**
  - No production stage runs a rigid solver today. Sending any interaction to Jolt would add a production path, and
    that is a production-default change under Section 1.1.
  - The measurements show no class of interaction where Jolt is better on every measure. Even in the small scenes
    where it wins, the character–crate overlap (1.36 mm against 0.35 mm) and the placement error (0.14 mm against
    0.018 mm) favour Rapier.
  - Jolt results may not be shared between machines: its build is not cross-platform deterministic.
  - No contact impulses are reported.
- **Outcome 3, retain only Rapier and remove the adapter: rejected.**
  - The adapter meets every Section 6.4 requirement.
  - It costs Rapier users nothing: the package is optional and is never loaded on a Rapier path.
  - As an independent second solver, it has already exposed limits of the default path that Rapier-only tests did not
    show:
    - Rapier clamps speeds to 400 m/s, silently;
    - its CCD flag had no measurable effect in the tunnelling sweep;
    - P02 reads Rapier's engine-reported penetration: 25.5 mm where the geometry overlaps 3.4 mm;
    - the Rapier adapter's `restore()` does not validate a snapshot: 3 of 4 corrupt cases end in a `TypeError`
      (since the follow-up of P18-2, 2 of 4: another world's snapshot is refused).
  - It also measured better than Rapier on the small rigid-contact scenes above.
- **Outcome 4, defer: rejected.**
  - There is no unresolved licensing issue: MIT throughout, verified from the files.
  - No technical issue blocks an opt-in adapter:
    - the known upstream hang cannot be reached by construction;
    - the contact-capacity loss stops the run with an error;
    - the leak in failed runs is fixed;
    - everything Jolt cannot do is refused before the first step.
  - Deferring would leave the measured evidence unusable and postpone the same work.
- **A regular dependency instead of an optional one: rejected.** The package is 46.8 MB unpacked, and no production
  stage needs it.
- **The multithreaded builds: rejected.** They start 16 worker threads, and they do not support the JavaScript
  callbacks the adapter needs: contacts, sensors and FAE's friction rule.
- **Jolt's soft bodies as FAE cloth or FEM: rejected.** They are XPBD, not calibrated against FAE's materials. Those
  specs are refused instead.

## Consequences

- **Validation matrix.** Any shot or test that uses Jolt doubles the validation matrix. A Jolt run gets the same
  physical QC, and its warnings must be read.
- **Version bumps.** Upgrading `jolt-physics` changes every Jolt fingerprint and invalidates Jolt snapshots. After an
  upgrade, re-run `tests/physics-jolt.test.ts`, `npm run physics -- bench --solver jolt` and
  `scripts/physics-audit/jolt-vs-rapier.ts`. 1.1.2 is the minimum version: it carries the small-object inertia fix.
- **Follow-ups on the default path.** The comparison found these. They are not part of this decision, because each
  changes the default solver's or the QC's behaviour, so each needs its own change, with a regression test:
  - the Rapier adapter's `restore()` does not validate a snapshot (a defect). Partly done in the follow-up of P18-2: the
    snapshot header carries the solver, the world id, counts and spec hash, and `restore()` refuses another world's or
    another solver's snapshot (`tests/physics-sim.test.ts`, `tests/physics-jolt.test.ts`). A cut snapshot or flipped
    solver bytes still end in a `TypeError`;
  - P02 reads the engine-reported penetration;
  - Rapier clamps speeds silently;
  - the physical QC does not detect tunnelling.
- **Removal.** Removing the adapter is a contained change: `adapters/jolt.ts`, its entry in `solvers.ts`, its exports,
  `tests/physics-jolt.test.ts` and the optional dependency.

### Changing a default

Each of these is a production-default change under Section 1.1. Each needs the owner's explicit approval in addition
to the engineering conditions below:
- making Jolt the default of any path (`DEFAULT_SOLVER`, the default of `simulate` or of the CLI);
- sending any interaction or shot to Jolt automatically (outcome 2);
- moving `jolt-physics` from `optionalDependencies` to `dependencies`.

The first production use of the physics engine at all, on either solver, is a separate decision for the owner.

The engineering conditions to meet before asking:
1. A settling-pile scenario in the benchmark suite that both solvers pass.
2. Joint chains within P04 at the iteration count the shot uses, and hinge limits that hold.
3. A cross-platform determinism decision: either a build compiled for cross-platform determinism, or a rule that Jolt
   results and caches are never shared between machines.
4. A `jolt-physics` release that carries the upstream fixes missing from 1.1.2, with the tests and both benchmark
   suites re-run on it.
5. Physical QC passing on real shots, not only on synthetic scenarios.

## Revisit when

- A new `jolt-physics` release ships.
- The binding exposes solved contact impulses (upstream issue 2128).
- A shot needs more rigid bodies than Rapier runs within the P15 budget, or needs a Jolt-only feature, such as
  vehicles, characters, or its soft bodies once FAE has a contract for them.
- Rapier stops being maintained.
- The adapter is unused for a whole stage and an upgrade breaks it. Then remove it, as above.
