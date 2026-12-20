# Jolt adapter (optional second rigid-body solver)

Stage III Part VI, Section 6 (physics architecture and the Jolt Physics evaluation). Decision record:
[adr/ADR-034-jolt-adapter.md](adr/ADR-034-jolt-adapter.md). Code: `src/engines/physics/adapters/jolt.ts`,
`src/engines/physics/solvers.ts`. Tests: `tests/physics-jolt.test.ts`.

## Status and decision

**Outcome (Section 6.4): adopt through an isolated, optional adapter; Rapier is retained as the default.**

- Jolt Physics runs behind the same `SolverAdapter` interface as Rapier ([ADR-001](adr/ADR-001-solver-abstraction.md)).
  No Jolt type leaves `src/engines/physics/adapters/jolt.ts`; the world spec, the runner, the QC, the cache and the
  fingerprints are unchanged.
- It is **opt-in only**. A caller has to name it. Nothing in FAE names it: no production stage, no default, no
  environment variable and no feature flag selects it. Rapier stays the solver of every existing path, including
  character proxies, ragdolls, garment work and cloth.
- `jolt-physics` is an **optional dependency**. An install without optional packages (`npm ci --omit=optional`) still
  runs every Rapier path. Choosing Jolt there fails with an error that names the package.
- Jolt runs ten of the fifteen benchmark scenarios and passes all ten with the Rapier tests' tolerances. It refuses
  the other five before the first step: reduced-coordinate joints, cloth and FEM soft bodies.

What is not decided: Jolt is not a production solver. Promoting it (for example as the solver of large rigid scenes)
needs the conditions in [Re-evaluation](#maintenance-and-re-evaluation) and the owner's approval.

## Choosing the solver

| Where | Rapier (default) | Jolt |
|---|---|---|
| Code | `simulate(spec)`, `simulateCached(spec)` | `simulate(spec, { adapter: joltAdapter })`, `simulateCached(spec, { adapter: joltAdapter })` |
| By name | `solverAdapter()`, `solverAdapter('rapier')` | `solverAdapter('jolt')` |
| Benchmarks | `runScenario(s)` | `runScenario(s, { adapter: joltAdapter })` |
| CLI | `npm run physics -- bench`, `npm run physics -- run <world.json>` | the same with `--solver jolt` |

- `solverAdapter(id)` throws `unknown physics solver '<id>' (known: rapier, jolt)` for any other name.
- `--solver` without a name is an error (`--solver needs a name: rapier or jolt`). It never falls back to Rapier.
- In `bench`, a scenario that the chosen solver refuses is listed as `REFUSED` with the reasons. It counts as neither
  a pass nor a failure. With `--write`, the JSON gets a `refused` list and records the solver in `environment.solver`.
- The adapter that ran is recorded in `result.solver` and is part of the input fingerprint, so a cached Rapier result
  is never served for a Jolt run, or the other way round.

## Capabilities

`JOLT_CAPABILITIES`, the table `unsupported()` reads, next to Rapier's:

| capability | Rapier | Jolt | note |
|---|---|---|---|
| rigid, kinematic bodies | yes | yes | |
| CCD | yes | yes | `EMotionQuality_LinearCast` |
| sensors | yes | yes | a whole body is a sensor in Jolt (see refusals) |
| maximal-coordinate joints | fixed, spherical, revolute, prismatic | the same | Fixed, Point / SwingTwist, Hinge, Slider constraints |
| reduced-coordinate joints | all four | **none** | Jolt has no articulations |
| joint limits | revolute, prismatic | the same | |
| motors | spherical, revolute, prismatic (maximal) | the same | spherical: swing-twist motor |
| cloth | yes | **no** | Jolt's soft bodies are an XPBD model, not FAE's cloth contract |
| FEM soft bodies | yes | **no** | the same reason |
| snapshot / restore | yes | yes | Jolt's StateRecorder |
| cross-platform determinism | yes | **no** | the npm build is not compiled with `JPH_CROSS_PLATFORM_DETERMINISTIC` |
| contact manifolds | yes | yes | |

## Mapping

- **Units and axes.** FAE is +Y up, metres, kilograms, seconds, radians, quaternions (x, y, z, w). So is Jolt; the
  gravity vector is passed as given.
- **Time.** One FAE step is one Jolt update of `1 / stepHz` with `substeps` collision steps
  ([ADR-006](adr/ADR-006-time-and-determinism.md)). `solver.iterations` are Jolt's velocity steps. Jolt keeps its
  2 position steps.
- **Bodies.** Sleeping is off, as in the Rapier adapter: results must not depend on wake-up order. Damping, initial
  velocities, CCD and mass overrides come from the spec. Jolt's speed caps are raised to 10 000 m/s, and to a quarter
  turn per collision step (0.25π·stepHz·substeps rad/s).
- **Shapes.** Spheres, boxes, capsules, cylinders, convex hulls and triangle meshes (fixed bodies only). A body with
  several colliders is a compound shape. Every collider keeps its own material.
- **Convex radius 0.** Boxes, cylinders and hulls keep the spec's sharp edges. With Jolt's default 5 cm rounding, the
  ten-cube stack of a4 rocked at 14 mm/s instead of settling.
- **Materials.** Friction pairs combine by the mean and restitution by the larger value (FAE's rule, `materials.ts`).
  A contact listener sets them per contact, from the two colliders that touch. Jolt's own rule would be the
  geometric mean of the two bodies' first materials.
- **Restitution threshold 0.1 m/s.** Jolt bounces only when the approach speed is above `mMinVelocityForRestitution`,
  1 m/s by default. At that default, a rubber ball (e = 0.7) dropped 1–4 cm stopped dead, where Rapier (which has no
  threshold) bounced back at 0.29–0.60 m/s. The adapter sets the threshold to 0.1 m/s (`JOLT_MIN_RESTITUTION_SPEED`).
  A bounce below that speed would rise less than 0.5 mm.
- **Penetration.** Jolt corrects penetration by Baumgarte stabilisation (factor 0.2). The adapter allows 1 mm of
  penetration (`JOLT_PENETRATION_SLOP`; Jolt's default is 2 cm), the same as Rapier's allowed error.
- **Gyroscopic torque** is on (it is off by default in Jolt). Without it, a free body keeps its angular velocity, and
  a body spinning off its principal axes does not precess as it does in Rapier.
- **Collision layers.** FAE's eight layers and two-sided masks ([ADR-007](adr/ADR-007-collision.md)) become Jolt object
  layers, one per (membership, mask, fixed) combination, in a pair filter table. There are two broad-phase layers,
  fixed and moving. Joints with `collideConnected: false` disable collision through a group filter.
- **Joints.** All are built in world space at the anchor.
  - A revolute or prismatic joint whose limits do not contain the starting pose is measured from the middle of its
    limits, because Jolt's limits must contain 0.
  - A spherical joint without a motor is a point constraint.
  - A spherical joint with a motor is a swing-twist constraint with free swing and twist. Its half angles of π are
    past Jolt's "free" threshold, so no swing limit is ever built, and the swing-limit hang known in Jolt 1.1.2 cannot
    be reached. The motor targets are the bodies' own axes.
  - Motors drive position and velocity. `acceleration` maps to Jolt's mass-normalised stiffness and damping (the
    same units), and `force` to its stiffness and damping.
- **Time-windowed joints** ([ADR-013](adr/ADR-013-foot-anchoring.md)) are created and removed at step boundaries. Their
  frames are taken at activation by the Rapier adapter's rule.
- **Contacts and events.** A pair counts as touching when one of its points overlaps, or when it is a speculative
  contact that the solver closes within the collision step. This is Rapier's `distance ≤ 0 or impulse > 0` without
  the impulse. Start and stop events are sorted and flushed after each collision step. A sensor pair counts while the
  shapes overlap.

## Refusals (before the first step)

`joltRefusals(spec)` lists everything Jolt cannot run. `create` and `restore` throw
`jolt cannot run <id>:` followed by the same list, before they load the module. `refusalsOf(adapter, spec)` gives the
list for any adapter.

| refused | message (example) | why |
|---|---|---|
| reduced-coordinate joints | `rj0: spherical joints in reduced coordinates are not supported` | no articulations |
| cloth | `cloth is not supported` | not FAE's cloth model |
| FEM soft bodies | `FEM soft bodies are not supported` | not FAE's FEM model |
| sensor and solid colliders on one body | `<body>: sensor and solid colliders on one body (Jolt makes a whole body a sensor; split it into two bodies)` | sensor is per body |
| colliders on different layers | `<body>: colliders on different collision layers (… split it into one body per layer)` | filtering is per body |
| a kinematic triangle mesh | `<body>: a kinematic triangle mesh (…)` | mesh shapes are built for fixed bodies only |
| revolute limits wider than a turn | `<joint>: revolute limits wider than one turn (Jolt measures hinge angles in [−π, π])` | |
| more than 10 240 bodies | `<n> bodies: the Jolt world is set up for at most 10240` | `mMaxBodies` |
| an initial velocity above the caps | `<body>: initial angular speed 500 rad/s is above the Jolt cap of 188.5 rad/s (…)` | Jolt would clamp it |

Nothing is dropped or replaced silently: a spec feature is either mapped, refused here, or reported as a warning.

## Approximations (warnings in the result)

`joltApproximations(spec)` adds these to `result.warnings`. QC and reports show them.

- `solver.contactHz` is not used: Jolt has no contact frequency (Baumgarte, 1 mm allowed penetration). This warning
  is always present.
- Contact impulses are not reported. The binding exposes no solved contact impulses, only
  `EstimateCollisionResponse`, which estimates them before the solve. So `impulse` and `maxImpulse` are 0. No
  physical QC check reads impulses.
- Restitution acts only on approach speeds above 0.1 m/s. This is reported when a solid collider has restitution.
- Damping is `v·(1 − c·dt)` instead of Rapier's `v / (1 + c·dt)`, equal to first order. This is reported when a body
  has damping.
- With `substeps > 1`, kinematic paths and time-windowed joints change at step boundaries, not at substep boundaries.
- A spherical motor's target is read as a rotation vector (axis × angle). This is reported when the target is not 0.
- A fixed sensor does not see other fixed bodies. This is reported when the world has a fixed sensor and another
  fixed body.

## Results: the benchmark scenarios on both solvers

Run on 2026-12-20 on a shared 4-vCPU cloud container: `npm run physics -- bench --solver jolt` and the Rapier default.
Every measurement listed passes on both solvers, with the tolerances of `src/engines/physics/scenarios.ts`. None was
widened. The ms/step column is indicative only: the container was shared with other jobs, and the first Jolt run of a
process includes loading the module (about 2 s).

| scenario | measurement (expected) | Rapier | Jolt |
|---|---|---|---|
| a1 free fall | height vs integrator (5.076244 m) | 5.091565 | 5.076235 |
| | speed (9.80665 m/s) | 9.80659 | 9.80667 |
| a2 incline friction | static cube displacement (0) | 4.20 mm | 1.71 mm |
| | effective friction (0.475) | 0.4659 | 0.4696 |
| | sliding distance | 0.473 m | 0.458 m |
| a3 restitution | rebound apex (0.49 m) | 0.4794 | 0.4997 |
| a4 stack | top cube drop (0) | 2.24 mm | 1.06 mm |
| | max drift (0) | 0.16 mm | 0.39 mm |
| | P06 rest speed (≤ 10 mm/s) | 0.11 mm/s | 1.39 mm/s |
| | P02 resting penetration (≤ 5 mm) | 0 mm | 0.42 mm |
| a5 sliding stop | stopping distance (0.7648 m) | 0.7632 | 0.7569 |
| a6 free rotation | angular speed (5 rad/s) | 5.00205 | 5.000000 |
| | kinetic energy drift (0) | 0.0031 J | −5·10⁻⁷ J |
| b1 CCD thin wall | centre x (< 0: never crosses) | −0.0369 m | −0.0515 m |
| | deepest overlap at impact | 15.6 mm | 1.0 mm |
| b2 layers and sensor | prop resting height (0.05 m) | 0.04993 | 0.04998 |
| | sensor entry time (0.1749 s) | 0.17917 | 0.17917 |
| c1 pendulum | period (2.0103967 s) | 2.010395 | 2.010374 |
| | P04 joint separation | 0 mm | 0.005 mm |
| c3 hinge limit and motor | motor angle (1.0471976 rad) | 1.0471983 | 1.0471981 |
| | limited door, largest angle (1.5707963 rad) | 1.5707962 | 1.5675852 |
| | P04 joint separation | 0.009 mm | 0.237 mm |
| c2 reduced vs maximal chain | | pass | REFUSED (reduced joints) |
| e1, e2 cloth | | pass | REFUSED (cloth) |
| f1 FEM bar | | pass | REFUSED (FEM soft bodies) |
| f2 determinism, mixed | | pass | REFUSED (cloth) |

Indicative cost per step on the same container: a4 0.25 ms (Rapier) and 0.17 ms (Jolt); c1 0.047 and 0.027 ms; a6
0.014 and 0.017 ms.

### Differences found, and what was done

| difference | evidence | action |
|---|---|---|
| Rounded edges (Jolt's default convex radius 5 cm) | a4 rocked at 14 mm/s | convex radius 0 |
| No gyroscopic torque by default | a body spinning off its principal axes kept its angular velocity | gyroscopic force on; regression test against Rapier |
| No bounce below 1 m/s (Jolt default threshold) | a ball dropped 1 cm stopped dead (Rapier: 0.29 m/s back up) | threshold 0.1 m/s; regression test; warning |
| Jolt's limits must contain 0 | hinge limits [0.2, 1.0] from a closed door | joints measured from the middle of their limits; hinge and slider tests |
| Spherical motor target about the wrong axis | an arm driven 166° about z turned about y | swing-twist frames from the bodies' own axes; tests about z (swing) and x (twist) |
| Jolt keeps one friction and restitution per body | a compound body's colliders would all take its first collider's material | per-collider materials in the contact listener; test on both solvers |
| Contact events missed under speculative contacts | the a3 bounces and the b2 landing were not reported | touching rule above; regression test |
| A 40-box rubber pile settles more slowly | see below | open; recorded |

**The pile.** This is f2 without its cloth: 40 boxes of rubber (e = 0.7) and concrete dropped together, run for 4 s.

| solver | kinetic energy at 1, 2, 3, 4 s | bodies above 1 cm/s at 4 s | farthest body from the centre |
|---|---|---|---|
| Rapier | 322, 24.2, 10.3, 0.12 J | 1 of 43 (0.42 m/s) | 3.7 m |
| Jolt | 255, 43.7, 6.5, 1.25 J | 5 of 43 (up to 0.98 m/s) | 7.1 m |

Several mapping changes were tried, and none brought Jolt's pile closer to Rapier's:
- a 2 cm convex radius (6.1 J at 4 s);
- the gyroscopic force off (0.60 J, three bodies still moving);
- Jolt's 1 m/s restitution threshold (1.9 J).

No mapping defect was found. Tumbling elastic boxes are chaotic, so their paths diverge between any two solvers.
Rapier's boxes also travelled 3.7 m. No benchmark scenario measures a pile at rest. Until one does, do not use Jolt
for shots that need a pile to settle within a given time.

## Determinism, snapshots and reset

- **Repeatability.** The same spec on the same build and machine gives an identical state hash (`stateHash`). This
  is tested on the 40-box pile and on time-windowed joints. Jolt 5.7 is deterministic for the same binary and the
  same order of API calls. The npm build is not cross-platform deterministic, so `crossPlatformDeterminism` is false:
  a Jolt result is not guaranteed to be identical on another CPU or another Node.
- **Snapshot and restore.** A snapshot is a 4-byte header length, a JSON header (step index, spec id and counts, the
  live time-windowed joints in the solver's order, the touching pairs), then Jolt's StateRecorder bytes (positions,
  velocities, contact cache, constraint impulses). Restore rebuilds the world from the spec, re-creates the live
  windowed joints in the same order, and reads the bytes back.
  - **Bit-exact:** a run resumed from a checkpoint ends with the same state hash and the same last sample as the
    uninterrupted run. Windowed joints were tested from checkpoints before, inside and after their windows, with the
    same events after the checkpoint.
  - A snapshot of another world, cut bytes, or bytes that are not a snapshot are refused with a message
    (`does not belong to`, `could not restore the snapshot of`, `not a jolt snapshot`). The module stays usable.
- **Reset.** Restoring a step-0 snapshot, or creating a fresh world, replays the same run bit for bit. Using an
  instance after `dispose()` throws `jolt instance used after dispose()`.

## Memory and limits

- The module has a fixed 128 MB WebAssembly heap (about 133 MB free after loading) and no garbage collection. Every
  Jolt object the adapter creates is destroyed, and `dispose()` frees the world.
- Measured world sizes, mostly Jolt's own fixed allocations for 10 240 bodies and its 10 MB temporary allocator:
  - the 43-body pile: 20.2 MB;
  - 1 000 boxes: 20.7 MB;
  - 10 240 boxes: 25.3 MB.

  About six worlds fit at once. FAE runs one at a time and disposes it after the run.
- The test creates, snapshots, restores and disposes 200 worlds. The free heap after the last cycle is not below the
  free heap after cycle 10, and a live world measurably holds memory.
- Limits are Jolt's defaults: 10 240 bodies (refused above), 65 536 body pairs and 10 240 contact constraints. Past the
  pair or contact limits Jolt drops contacts. No benchmark comes near them.
- **Recovery.** An error inside WebAssembly (an abort such as out of memory, a trap, or an exception thrown through
  a callback) leaves the module unusable. That module is discarded, and the next `loadJolt()` instantiates a fresh
  one. A failed load is not cached, so the next call retries, as `loadRapier()` does.

## Dependency and licence

| | |
|---|---|
| package | `jolt-physics` **1.1.2**, pinned exactly under `optionalDependencies` ([DEPENDENCIES.md](../DEPENDENCIES.md), [TECH_STACK.md](../TECH_STACK.md)) |
| build used | `jolt-physics/wasm-compat`: single-threaded WebAssembly embedded in the script, about 3.2 MB |
| why this build | the multithreaded builds start worker threads and do not support the JavaScript callbacks the adapter needs (contacts, sensors, FAE's friction rule) |
| installed size | 46.8 MB unpacked (all builds of the package) |
| licence | MIT. Verified from the package's own `LICENSE` file and `package.json`. The WebAssembly is Jolt Physics (MIT), compiled with Emscripten, whose runtime parts are MIT/NCSA (Emscripten, musl) and Apache-2.0 WITH LLVM-exception (libc++). All are permissive; no notice file in the repository changes. |
| upstream | Jolt Physics 5.7 (C++), through JoltPhysics.js |
| loading | only through the dynamic import in `loadJolt()`; a Rapier run never loads it |
| without it | checked with the package moved away: a Rapier run works, and choosing Jolt fails with `the Jolt solver needs the optional dependency jolt-physics@1.1.2 …`. The typecheck of `npm run check` reads the package's types, so a development install keeps it. |

## Maintenance and re-evaluation

- **Upgrading `jolt-physics`.** Every Jolt fingerprint changes. Run `tests/physics-jolt.test.ts` and
  `npm run physics -- bench --solver jolt`, then update the table above. Check that the swing-limit hang of 1.1.2 is
  still unreachable, or fixed upstream. Check whether the binding now exposes contact impulses.
- **Re-evaluate Jolt for production use** if a shot needs one of these:
  - more rigid bodies than Rapier runs within the P15 budget;
  - Jolt-only features (vehicles, characters, its soft bodies, once FAE has a contract for them).

  Re-evaluate also if Rapier stops being maintained.

  Promotion would need:
  - a settling-pile scenario that both solvers pass;
  - a cross-platform determinism story: a deterministic build, or a rule never to share Jolt caches between
    machines;
  - QC on real shots;
  - the owner's approval.
- **Remove the adapter** if it is not used for a whole stage and an upgrade breaks it. It is isolated: delete
  `adapters/jolt.ts`, its entry in `solvers.ts` and its exports, `tests/physics-jolt.test.ts` and the optional
  dependency.

## Tests

`tests/physics-jolt.test.ts` (32 tests):
- loading with a mocked module: retry after a failed load, a missing package named in the error, refusal before
  loading, a module discarded after a WebAssembly error;
- capabilities and refusals;
- selection by name and the Rapier default;
- the Jolt defaults it keeps and the ones it changes;
- the ten admitted scenarios with their analytic checks and the physical QC;
- determinism and checkpoint resume (with windowed joints);
- reset, snapshot refusals, and 200 worlds without heap growth;
- regressions: gyroscopic precession, spherical motors (swing and twist), hinge and slider limits that do not contain
  the start, per-collider friction, low-speed bounce, contact events.
