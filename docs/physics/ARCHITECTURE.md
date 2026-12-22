# Physics engine architecture

Stage III Parts I–II (global stage 4). Part I sections first; the Part II garment–body contact engine is in
[Part II: garment–body contact](#part-ii-garmentbody-contact).

## Principles

- **FAE owns the model.** A world is FAE data (`PhysicsWorldSpec`): no solver type appears outside
  `src/engines/physics/adapters/`. A second solver is a second adapter; the spec, the runner, the QC and the cache
  do not change. Jolt is that second adapter since Part VI: optional, chosen by name (`solvers.ts`), with Rapier the
  default ([JOLT_ADAPTER.md](JOLT_ADAPTER.md)) ([adr/ADR-001-solver-abstraction.md](adr/ADR-001-solver-abstraction.md)).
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
| `manifest.ts`, `index.ts` | engine manifest (version 0.2.0 since Part II, contract 1.0.0, depends on character ^1.5.0) and public interface |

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
- `create(spec)` and `restore(spec, snapshot)`, which return a `SolverInstance`. `restore` takes only a snapshot that
  the same adapter took of an instance of the same spec. Both adapters write their own id (`solver`), the world id,
  counts and `specHash` (the hash of the whole parsed spec, `fingerprint.ts`) into the snapshot header. Each refuses
  another solver's snapshot or a header with no solver (`not a rapier snapshot`, `not a jolt snapshot`), then a snapshot
  of any other spec (`does not belong to`): also one with the same id and counts, and one that differs only in
  `time.durationS`, `time.sampleHz` or `record`, so a run cannot be extended by resuming it into a longer spec. A Rapier
  snapshot holds the whole world (gravity, bodies, colliders), so restored into another spec the old world would run on
  under the new fingerprint. Snapshots live in memory only (`simulate`'s checkpoints); none is written to disk or keyed
  by content.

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

- engine 0.1.0 in Part I; **0.2.0** since Part II (`src/engines/physics/manifest.ts`)
- contract `PHYSICS_CONTRACT` 1.0.0 (Part II adds the optional `window` of a joint)
- materials `PHYSICAL_MATERIALS_VERSION` 1.0.0
- solver `@dimforge/rapier3d-deterministic-compat` 0.21.0, pinned exactly

All four are in every input fingerprint, so a change of any of them invalidates cached results. The Part II versions
are listed in [Part II versions](#part-ii-versions).

## Part II: garment–body contact

Stage III Part II adds the garment–body contact engine. It sits inside the physics engine, behind the same public
entry, and is opt-in: its run mode is `disabled` unless a caller asks for one
([FEATURE_FLAGS.md](FEATURE_FLAGS.md)).

**Principles kept from Part I.**

- **Data, not drawing.** The result is positions and measurements in the rig's space (metres, +Z up, facing −Y). A
  renderer would read it through the conversion layer; none does yet (Part VI).
- **One public entry.** Everything is exported from `src/engines/physics/index.ts`. The CLI and the Part II tests
  import from there.
- **Nothing hidden.** What the fit cannot resolve (no room between two body parts, body overlap) is reported in
  the diagnostics and in QC (G04), not suppressed.
- **Thresholds from Part I and internal Stage 2 (global stage 3).** Garment QC takes the 2 mm penetration limit from
  `QC_THRESHOLDS` and the 2 % C5 fraction from the internal Stage 2 definition. P01–P15 are unchanged.

### Modules

`src/engines/physics/garment/`:

| module | role |
| --- | --- |
| `contracts.ts` | zod contracts: body collision (18 regions, region parameters, margin, swept test), garment, layer relation and layer classes, equipment attachment, foot contact, contact diagnostic, run modes; strict: unknown fields are refused; `GARMENT_CONTRACT` `fae.physics.garment/2` |
| `mesh.ts` | triangle mesh BVH: nearest point, ray cast, normals; internal Stage 2 sign convention |
| `body-surface.ts` | posed skin as a collision surface with angle-weighted pseudo-normals, updated in place per pose |
| `regions.ts` | skin vertex → anatomical region from dominant bones, facing and joint distance |
| `materials.ts` | eight fabric presets (calibrated approximations), internal Stage 2 layer → preset |
| `layers.ts` | layer planner: order from explicit relations, else from class; issues reported |
| `render-binding.ts` | a render or collision mesh bound to the simulation mesh; carries a correction over |
| `fit.ts` | `GarmentFit`: per-pose contact solve (bounds, convex relaxation, coarse-face rounds) |
| `dressed.ts` | reads the Blender export `fae.physics.dressed-poses/1` |
| `dressed-solve.ts` | builds the system of a dressed character (body, regions, garments, materials, layers) and solves one pose |
| `measure.ts` | the internal Stage 2 C5 measurements, same definitions (`measurePose`, `c5Checks`) |
| `equipment.ts` | worn parts: seating against cloth and skin, parts of an export, attachment worlds and dynamics |
| `surface-part.ts` | a part set on the body surface; blended pose sequences |
| `modes.ts` | run modes and the production refusal (`resolveGarmentMode`, `PRODUCTION_STAGES_USE_GARMENT_PHYSICS`) |
| `fingerprint.ts` | garment and system fingerprints (physical inputs only) |
| `qc.ts` | garment QC G01–G13 |
| `run.ts` | per-pose run: mode, fingerprint, cache, fit, seating, measurement, QC, result file |
| `convert.ts` | renderer conversion: three (+Y up, `Float32Array`), blender and cycles (rig space as is) |
| `bench.ts` | benchmark harness (time, contacts, sweeps, memory, cache, repeatability) |
| `diagnostics.ts` | before/after panels, contact markers, cross-section SVGs |
| `synthetic.ts` | a synthetic dressed character for tests |

Beside the folder:

| file | role |
| --- | --- |
| `src/engines/physics/foot-contact.ts` | foot state classifier, planted intervals, foot anchors as windowed joints, foot reports |
| `src/engines/physics/foot-run.ts` | original-against-anchored comparison, checks F01–F03, loaded-feet and step cases, plots |
| `src/engines/physics/blender/export_dressed.py` | Blender export of a dressed character in its poses; read-only on the character |

Part I files extended in Part II:

- `contracts.ts`: `JointSchema.window`, a time window for a fixed or spherical joint;
- `adapters/rapier.ts`: windowed joints created and removed while stepping, kept in the snapshot;
- `qc.ts`: `jointMetrics` measures a windowed joint only inside its window (thresholds unchanged);
- `index.ts`, `manifest.ts`;
- `src/cli/physics.ts`: commands `dressed`, `garment`, `garment-bench`, `feet`. The CLI finds Blender through the
  Cycles engine; the physics engine itself does not import it.

### Dependencies between the modules

- **No runtime import cycles.** `tests/architecture.test.ts` checks this for the whole source tree ('has no runtime
  import cycles between files'), together with the allowed imports between source areas.
- **Inside the repository** the garment modules import only the physics engine and `src/core/`:
  - `style` (diagnostic colours);
  - `delivery` (the protected productions);
  - `paths` (the output folder).
- **One-way use of Part I.** The garment modules use the Part I modules below. No Part I module imports a garment
  module; only `index.ts` (exports) and the two Part II foot files do. The Part I modules used:
  - `fingerprint.ts` (`canonicalJson`, `sha256`);
  - `simulate.ts` and `contracts.ts` (equipment dynamics);
  - `qc.ts` (`QC_THRESHOLDS`);
  - `units.ts` (conversion);
  - `materials.ts` (cloth material type).
- **Order inside the folder.** From the bottom up:
  1. `contracts.ts` and `mesh.ts`;
  2. `body-surface.ts`, `regions.ts`, `layers.ts`, `materials.ts`, `render-binding.ts`, `dressed.ts`, `modes.ts`,
     `convert.ts`;
  3. `fit.ts` and `measure.ts`;
  4. `fingerprint.ts`;
  5. `dressed-solve.ts` and `equipment.ts`;
  6. `qc.ts`;
  7. `run.ts`;
  8. `bench.ts`.
  `diagnostics.ts`, `surface-part.ts` and `synthetic.ts` are leaves.

### Data flow: garments

```
appearance dir (dressed.blend) ──export_dressed.py (Blender 5.0.1, read-only)──▶ fae.physics.dressed-poses/1 JSON
                                   │
                                   ▼
             resolveGarmentMode ── disabled (default) → nothing read, solved or written; runDressed returns null
                                   │ preview / validation   (production-opt-in refused)
                                   ▼ readDressed (the CLI reads the file only after the mode check)
             buildDressedSystem: body surface + regions, garments + fabric presets,
                                 layer plan (resolveLayers); dressedParts: worn parts
                                   │ for each pose
                                   ▼
             garmentFingerprint ──▶ output/_physics/garment/<character>/<pose>.<fingerprint>.json
                                   │ reused only if schema, fingerprint and run/fit/equipment versions match
                                   ▼ (otherwise)
             GarmentFit: bounds from skin, gaps to other body parts, layers and parts;
                         projected Gauss–Seidel; coarse-face rounds ──▶ fitted positions, contact diagnostics
                                   │ seatPart (worn parts)
                                   ▼
             measurePose / c5Checks (internal Stage 2 definition) on the exported and the fitted positions
                                   ▼
             garmentQc G01–G13 ──▶ fae.physics.garment-result/1
                                   ▼
             toRenderer: three (+Y up) | blender, cycles (rig space)     ← no renderer consumes it yet
```

### Data flow: feet and worn parts

```
animation foot tracks (default standingTrack: both feet still for the whole run)
     ──classifyFeet──▶ states (planted, walking, running, lifting, sliding, passive) ──plantedIntervals──▶ intervals
ragdoll world (Part I ragdollWorld, pose holding) ──withFootAnchors(intervals)──▶ world + windowed spherical joints
     (heel, ball)
original world and anchored world, each ──simulate (Rapier)──▶ result
     ──physicalQc──▶ P01–P15 (P02, P10 reported)   ──footReport──▶ simulated per-foot states, drift, penetration
     ──footChecks──▶ F01–F03 (the simulated feet against the animation tracks)

attachment contract ──attachmentWorld──▶ world (body frame + part + fixed/spherical/revolute joint)
     ──simulate (Rapier)──▶ attachmentDynamics: drift, peak force, detachment, residual swing
```

### Garment and foot versions (Part II, raised in Part VI)

| constant | value | where |
| --- | --- | --- |
| engine (`manifest.version`) | 0.3.0 (contract 2.0.0) | `src/engines/physics/manifest.ts` |
| `GARMENT_CONTRACT` | `fae.physics.garment/2` | `src/engines/physics/garment/contracts.ts` |
| `GARMENT_RESULT_SCHEMA` | `fae.physics.garment-result/1` | same |
| `DRESSED_SCHEMA` | `fae.physics.dressed-poses/1` | `src/engines/physics/garment/dressed.ts` |
| `GARMENT_FIT_VERSION` | 1.1.0 | `src/engines/physics/garment/fit.ts` |
| `GARMENT_MATERIALS_VERSION` | 1.1.0 | `src/engines/physics/garment/materials.ts` |
| `EQUIPMENT_VERSION` | 1.1.0 | `src/engines/physics/garment/equipment.ts` |
| `GARMENT_RUN_VERSION` | 1.1.0 | `src/engines/physics/garment/run.ts` |
| `FOOT_CONTACT_VERSION` | 1.0.0 | `src/engines/physics/foot-contact.ts` |

What enters a garment fingerprint, and what does not: [CACHE_AND_FINGERPRINTS.md](CACHE_AND_FINGERPRINTS.md).
Decisions: [ADR-010](adr/ADR-010-garment-fit.md) (the fit), [ADR-011](adr/ADR-011-layer-order.md) (layer order),
[ADR-012](adr/ADR-012-equipment-attachment.md) (equipment), [ADR-013](adr/ADR-013-foot-anchoring.md) (feet),
[ADR-014](adr/ADR-014-garment-modes-and-cache.md) (modes and cache).
