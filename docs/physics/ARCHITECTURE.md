# Physics engine architecture

## Principles

- **FAE owns the model.** A world is FAE data (`PhysicsWorldSpec`): no solver type appears outside
  `src/engines/physics/adapters/`. A second solver (Jolt is the candidate) is a second adapter; the spec, the
  runner, the QC and the cache do not change ([adr/ADR-001-solver-abstraction.md](adr/ADR-001-solver-abstraction.md)).
- **Simulation is separate from presentation.** The result is samples of body poses, particle positions, contacts
  and energy. A renderer, or the character engine, reads them later. Nothing here draws.
- **Explicit units.** SI throughout:
  - m, kg, s, rad, N, Pa;
  - +Y up;
  - standard gravity 9.80665 m/s².
  - `units.ts` holds the Z-up conversion used for Blender data.
- **Opt-in.** No production stage calls the engine. New capabilities stay opt-in until validated and approved.
- **Nothing silently dropped.** An adapter refuses a feature it cannot do (`unsupported`) and records one it only
  approximates (`approximations`, then `warnings` in the result).

## Modules

| module | role |
| --- | --- |
| `contracts.ts` | zod schemas of the world spec (bodies, colliders, joints, motors, cloths, soft bodies, time, solver settings, record flags), cross-field validation, result types |
| `units.ts` | units, vectors and quaternions, Z-up conversion |
| `materials.ts` | physical material presets (rigid, cloth, soft), version 1.0.0, visual → physical mapping ([MATERIALS.md](MATERIALS.md)) |
| `time.ts` | step plan: fixed step, warm-up, samples on the step grid, path interpolation for kinematic bodies |
| `fingerprint.ts` | canonical JSON, input fingerprint (contract, engine version, solver identity and settings, spec, materials used), float-exact state hash |
| `solver.ts` | `SolverAdapter` / `SolverInstance` interfaces, capability table, refusal and approximation reports |
| `adapters/rapier.ts` | Rapier deterministic-compat: rigid, kinematic, CCD, impulse and multibody joints, limits, motors, cloth, FEM, events, contacts, snapshots |
| `simulate.ts` | runner: warm-up, steps, samples, contact and event recording, energy, cloth strain, checkpoints, resume |
| `cache.ts` | `output/_physics/<world>/<fingerprint>/` reuse; `FAE_PHYSICS_CACHE=off` |
| `qc.ts` | physical QC P01–P15 ([PHYSICAL_QC.md](PHYSICAL_QC.md)) |
| `scenarios.ts` | the 15 benchmark scenarios A–F with analytic checks ([BENCHMARKS.md](BENCHMARKS.md)) |
| `skeleton.ts` | joint world positions and body mesh volume from a generated body GLB (through the character engine's glTF reader) |
| `character.ts` | segment proxies, de Leva masses and COM, support polygon, balance margin, ragdoll worlds ([CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md)) |
| `character-run.ts` | the character vertical slice: proxies → static balance → passive and pose-holding ragdolls → QC |
| `diagnostics.ts` | SVG line plots (energy, strain) in Visual Bible colours, contact table |
| `manifest.ts`, `index.ts` | engine manifest (version 0.1.0, contract 1.0.0, depends on character ^1.5.0) and public interface |

CLI: `src/cli/physics.ts` (`npm run physics`). Allowed imports (checked by `tests/architecture.test.ts`): `core`,
and the character engine (for the glTF reader).

## Data flow

```
world JSON ──parseWorld──▶ PhysicsWorldSpec ──inputFingerprint──▶ cache lookup (output/_physics/…)
                                   │
                                   ▼
                     SolverAdapter.create(spec) ── unsupported? → error before step 1
                                   │                approximations → result.warnings
                                   ▼
             warm-up steps → fixed steps (substeps inside) → samples on the step grid
                                   │      contacts / events every step, checkpoints on request
                                   ▼
               SimulationResult (samples, contacts, events, cloth strain, soft displacement,
                                 state hash, perf, warnings) ──physicalQc──▶ P01–P15
```

## Adapter interface

`SolverAdapter`:

- `identity` — package and version, part of every fingerprint;
- `capabilities`;
- `settings(spec)`;
- `create(spec)` and `restore(spec, snapshot)`, which return a `SolverInstance`.

The instance exposes:

- `step(t)`;
- `bodies()`, `contacts()`, `events()`, `masses()`, `rotationalEnergy()`;
- `particles(id)` and `clothTopology(id)` — grid order;
- `state()`, which feeds the state hash;
- `snapshot()`, `dispose()`;
- `warnings`.

## Solver facts the adapter handles

Each was measured in this part. The fixed ones have a regression test in `tests/physics-sim.test.ts`.

| fact (Rapier JS 0.21.0) | handling |
| --- | --- |
| Limits given on the joint descriptor are not applied to impulse joints | limits set on the created joint (`setLimits`); test "hinge limits are enforced" |
| A spherical joint reports type Generic, so the JS object has no motor methods | motors configured through the joint set (`jointConfigureMotorPosition`, `jointConfigureMotorModel`); test "spherical joint motors are applied" |
| Multibody (reduced) joints have no motor API | capability `motors.reduced = []`: a warning in the result; the pose-holding ragdoll refuses reduced coordinates |
| Soft-body rest positions are body-local | positions read once at creation, in world space |
| Cloth particle order is not documented | grid ↔ particle map built from positions; structural edges translated to grid indices (test "cloth strain on a non-square grid") |
| Default contact frequency (30 Hz) lets a 10-box stack sink 2.2 cm | default contactHz 120 (2.2 mm) |
| Cloth springs at twice the step rate are stable; soft shear springs over-stretch the lattice | stretch springs capped at 2 × step rate, shear floored at half the stretch frequency, both reported in `warnings` |

## Versions

- engine 0.1.0
- contract `PHYSICS_CONTRACT` 1.0.0
- materials `PHYSICAL_MATERIALS_VERSION` 1.0.0
- solver `@dimforge/rapier3d-deterministic-compat` 0.21.0, pinned exactly

All four are in every input fingerprint, so a change of any of them invalidates cached results.
