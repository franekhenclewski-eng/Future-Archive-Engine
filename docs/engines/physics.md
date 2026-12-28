# Physics engine (Stage III Parts I, II and VI, opt-in)

**Purpose.** FAE's own physics layer: SI world specs simulated at a fixed step through a solver adapter, with
fingerprints, checkpoints, a cache and the physical QC P01–P15. Full documentation:
[docs/physics/README.md](../physics/README.md).

**Solver adapters** ([docs/physics/README.md, Solver adapters](../physics/README.md#solver-adapters)):
- **Rapier** (deterministic-compat 0.21.0) is the default of every path.
- **Jolt** (`jolt-physics` 1.1.2, Part VI) is an optional second rigid-body solver. It runs only when a caller names
  it: `{ adapter: joltAdapter }`, `solverAdapter('jolt')`, or `--solver jolt` on `bench` and `run`.
- Jolt is not a production solver. Promoting it needs the conditions of
  [ADR-034](../physics/adr/ADR-034-jolt-adoption.md) and the owner's approval.

**Part II (0.2.0)** adds garment–body contact for dressed characters: a garment fit on the posed skin surface with
explicit layers, equipment attachment contracts, foot anchoring with time-windowed joints, garment QC G01–G13 and
foot checks F01–F03 beside the unchanged P01–P15, run modes, a garment result store by fingerprint and a renderer
conversion layer. Documentation:
[BODY_GARMENT_COLLISION.md](../physics/BODY_GARMENT_COLLISION.md),
[MULTI_LAYER_CLOTHING.md](../physics/MULTI_LAYER_CLOTHING.md),
[EQUIPMENT_ATTACHMENT.md](../physics/EQUIPMENT_ATTACHMENT.md),
[FOOT_ANCHORING.md](../physics/FOOT_ANCHORING.md),
[MATERIAL_CALIBRATION.md](../physics/MATERIAL_CALIBRATION.md),
[FEATURE_FLAGS.md](../physics/FEATURE_FLAGS.md),
[CACHE_AND_FINGERPRINTS.md](../physics/CACHE_AND_FINGERPRINTS.md).

**Status.** No production stage calls it. It is registered in `src/pipeline/engines.ts` with `required: false`. The
garment engine is `disabled` unless a run asks for `preview` or `validation`; `production-opt-in` is refused on every
path while `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false (Stage III Part VI, global stage 4). No production render,
approved project or ARCHIVE 001–003 uses it. With the fit no C5 check fails on the five generated characters (27 as
exported; [garment-regressions.json](../physics/benchmarks/garment-regressions.json)). No production uses the fit, so C5
remains an internal Stage 2 (global stage 3) technical failure of the skinned garments.

**How it is switched** ([ADR-048](../production/adr/ADR-048-engine-activation.md)). The manifest's `activation` is
`run-mode`: the garment engine's mode is the `--mode` flag of `npm run physics -- garment`, else `FAE_GARMENT_PHYSICS`,
else `disabled` (`resolveRunMode` in `src/core/run-mode.ts`; an unknown mode is an error, never a fallback). Its
`production: false` is the value `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` reads, so `production-opt-in` stays refused
until a production stage consumes the engine; [FEATURE_FLAGS.md](../physics/FEATURE_FLAGS.md) is what opens it.
`npm run fae -- engines` prints the switch, the state now, whether a production consumes the engine and that document.

## Public interface (`src/engines/physics/index.ts`)

| Export | Meaning |
|---|---|
| `parseWorld`, `PhysicsWorldSpec` and the schemas | the world contract (`contracts.ts`) |
| `simulate`, `simulateCached` | run a world; reuse a cached result with the same fingerprint |
| `rapierAdapter`, `SolverAdapter` | the default solver adapter and its interface |
| `joltAdapter`, `loadJolt`, `joltRefusals`, `joltApproximations`, `JOLT_CAPABILITIES` | the optional second rigid-body solver (opt-in; [JOLT_ADAPTER.md](../physics/JOLT_ADAPTER.md)) |
| `SOLVERS`, `DEFAULT_SOLVER`, `solverAdapter`, `refusalsOf` | choose an adapter by name (`rapier` unless a caller names `jolt`); what an adapter refuses in a spec before the first step |
| `physicalQc` | P01–P15 on a result |
| `SCENARIOS`, `runScenario` | the benchmark scenarios A–F |
| `buildProxies`, `ragdollWorld`, `characterPhysicsRun` | character proxies, balance and ragdolls of a generated body |
| `RIGID_MATERIALS`, `CLOTH_MATERIALS`, `SOFT_MATERIALS`, `VISUAL_TO_PHYSICAL`, `physicalFor` | physical materials and the visual mapping |
| `linePlot`, `resultPlots`, `contactTable` | diagnostics |

Part II exports (same entry point):

| Export | Meaning |
|---|---|
| `BodyCollisionSchema`, `GarmentSchema`, `EquipmentAttachmentSchema`, `FootContactSchema` and the other contracts | body collision, garment, layer relation, equipment attachment, foot contact, contact diagnostic, modes (`garment/contracts.ts`) |
| `BodySurface`, `MeshBvh`, `bodyRegions` | posed skin surface with signed distance; 18 anatomical regions |
| `GARMENT_MATERIALS`, `garmentMaterial` | eight fabric presets (calibrated approximations, not measured by FAE) |
| `resolveLayers` | layer order from relations and classes |
| `GarmentFit`, `DEFAULT_FIT_OPTIONS`, `DEFAULT_PROJECTION` | the quasi-static garment fit of a pose, or of the frames of a motion (`motion`) |
| `readDressed`, `buildDressedSystem`, `solveDressedPose`, `measurePose`, `c5Checks` | dressed exports, one pose solved, the internal Stage 2 C5 measurement |
| `dressedParts`, `seatPart`, `attachmentDynamics`, `withSurfacePart` | equipment seating and jointed-part dynamics |
| `resolveGarmentMode`, `runDressed`, `runSummary` | run modes and a garment run with its result store |
| `garmentFingerprint`, `systemFingerprint` | garment fingerprints |
| `garmentQc`, `garmentQcSummary` | G01–G13 |
| `toRenderer` | conversion of a result to `three`, `blender` or `cycles` geometry |
| `classifyFeet`, `plantedIntervals`, `withFootAnchors`, `footAnchorComparison`, `footChecks` | foot states, anchors, F01–F03 |
| `runBenchCase`, diagnostics (`dressedLayers`, `sideBySide`, `sliceSvg`) | benchmarks g1–g9 and before/after pictures |

## Dependencies

`core`; the character engine (glTF reader, generated body reports). npm: `@dimforge/rapier3d-deterministic-compat`
0.21.0 (Apache-2.0), reason in [TECH_STACK.md](../TECH_STACK.md). Optional: `jolt-physics` 1.1.2 (MIT), loaded only
when a caller chooses the Jolt adapter; an install without optional packages runs every Rapier path
([ADR-034](../physics/adr/ADR-034-jolt-adoption.md)). Part II adds no dependency. Blender (5.0.1, through
`src/engines/physics/blender/export_dressed.py`) is used only by `npm run physics -- dressed` to export dressed
characters; nothing in the engine calls Blender at render time.

## Configuration

- `FAE_PHYSICS_CACHE=off` re-simulates every time (Part I worlds). For garment runs it applies only when the caller
  leaves `cache` unset; the `garment` command uses `--no-cache` instead. Results go to `output/_physics/`.
- `FAE_GARMENT_PHYSICS`: `disabled` (default), `preview` or `validation`. Production use cannot be set from the
  environment ([FEATURE_FLAGS.md](../physics/FEATURE_FLAGS.md)).
- Garment results: `output/_physics/garment/<character>/<pose>.<fingerprint>.json`, schema
  `fae.physics.garment-result/1` ([CACHE_AND_FINGERPRINTS.md](../physics/CACHE_AND_FINGERPRINTS.md)).
- Commands: `npm run physics -- dressed | garment | garment-bench | feet` (`src/cli/physics.ts`).
- Solver: `npm run physics -- bench|run … --solver jolt` runs the benchmark scenarios or a world on Jolt; without
  `--solver` (or with `--solver rapier`) they run on Rapier. A scenario Jolt cannot run is listed as REFUSED with the
  reasons. There is no environment variable or production switch for the solver.

## Tests

`tests/physics.test.ts` (contracts, materials, time, fingerprints, QC, mass model, diagnostics) and
`tests/physics-sim.test.ts` (determinism, resume, cache, fast scenarios, adapter regressions).
`tests/physics-jolt.test.ts` (40): the Jolt adapter's loading and recovery, refusals, the ten scenarios it admits with
the Rapier tests' tolerances, determinism, snapshot/restore, reset, memory over 200 worlds, the contact capacity and
mapping regressions.

Part II:

- `tests/physics-garment.test.ts` (51 tests): contracts, body surface, body–cloth collision, layers, render binding,
  garment QC, renderer conversion; synthetic geometry.
- `tests/physics-garment-projection.test.ts` (34): the last step of the fit on a collar, a fold, a cuff, a hem and a
  fingertip; a frame of a motion; the C5 measurement against a brute-force search.
- `tests/physics-garment-diagnostics.test.ts` (10): pictures, markers and cross-sections.
- `tests/physics-garment-pipeline.test.ts` (26): frames of a motion, run modes, isolation, fingerprints, result cache,
  benchmark harness, CLI.
- `tests/physics-equipment.test.ts` (32): attachment contract, a rigid part against cloth, jointed-part dynamics.
- `tests/physics-feet.test.ts` (24): foot states, anchors, the loaded-foot mechanism, P02/P10 on two committed ragdoll
  fixtures, release, determinism and resume.
- `tests/physics-garment-regressions.test.ts` (25): reads the committed garment and foot measurements; three describes
  re-run the engine on real dressed exports and are SKIPPED where `output/_physics/dressed/` is absent (CI).

## Changelog

- 0.1.0 — first version: contracts, Rapier adapter, time and determinism, cache, materials, QC P01–P15, benchmarks
  A–F, character proxies and ragdolls, diagnostics, CLI `npm run physics`.
- 0.2.0 — Stage III Part II (contract 1.0.0 unchanged): garment fit on the skin surface (`garment/`), anatomical
  regions, layer planner, eight garment material presets, equipment attachment, foot contact and time-windowed joints
  (`JointSchema.window`; P04 measures a windowed joint inside its window), run modes (default disabled), garment
  fingerprints and result store, garment QC G01–G13 and foot checks F01–F03, conversion layer, benchmarks g1–g6,
  CLI `dressed`, `garment`, `garment-bench`, `feet`. P01–P15 thresholds unchanged. The engine version is in every Part I
  input fingerprint, so worlds stored by 0.1.0 are simulated again.
- 0.2.0, review fixes of PR #1 (no version change; every world accepted before that the solver could read is accepted
  and simulated as before): a `trimesh` index must name one of its vertices (nonnegative, below `vertices.length`;
  before, an index past the end or below 0 was passed to Rapier as an unsigned 32-bit number); `loadRapier()` no longer
  keeps a failed WASM load for the rest of the process, the next call loads again.

- 0.2.0, contract 1.1.0 — Stage III Part VI (additive; no Rapier result or fingerprint changes, so the version that
  is hashed into every Part I input fingerprint stays): solver selection by name (`solvers.ts`, the CLI's `--solver`),
  the optional `refusals` member of `SolverAdapter` and `refusalsOf`, and the optional Jolt adapter
  (`adapters/jolt.ts`, [ADR-034](../physics/adr/ADR-034-jolt-adoption.md)). Rapier stays the default.
- 0.2.0, contract 1.1.0, review fix (no version change; no result or fingerprint changes): the Rapier adapter's
  `restore` refuses a snapshot of another world, as the Jolt adapter's does since P18-2: any change to the spec, also to
  `time.durationS`, `time.sampleHz` or `record`. FAE's header of a Rapier snapshot now carries the solver (`rapier`),
  the world id, the body, joint, cloth and soft-body counts and `specHash` (shared with the Jolt adapter,
  `fingerprint.ts`); Rapier's own bytes after it are unchanged. The Jolt header carries its solver (`jolt`) too, and
  each adapter refuses the other's snapshot (`not a jolt snapshot (a rapier snapshot of …)`). Snapshots live in memory
  only. Tests: `tests/physics-sim.test.ts` "restore refuses a snapshot of another world (another id; the same id with
  other gravity or a changed body shape)", `tests/physics-jolt.test.ts` "refuses a snapshot of the other solver, or with
  no solver in its header, with a message that names it".
- 0.3.0, contract 2.0.0 — Stage III Part VI. Limits, thresholds and rigid results unchanged:
  - garment fit 1.1.0: a last step that moves cloth in all three directions where the C5 measurement still counts a
    defect or a hem cuts skin at its border or beyond; a part that a garment lies under also presses its corners into it;
    the frames of a motion are blended in time and pass the last step again (`GarmentFit.motion`, `runDressed` with
    `sequence`);
  - `skinCrossing` in the measurement: G12 fails when visible skin that a garment does not cover at all three corners
    crosses its cloth. It was experimental, on the count of skin inside a garment, which also counts a wrist behind the
    opening of its cuff; G08 still counts that, and the crossings too;
  - the skin normals of `BodySurface` have length one; before, a cosine measured with them was about 2π times too large;
  - worlds with cloth or soft bodies renew their contacts from their own snapshot every 10 steps, so that a resumed run
    ends in the same state after contact; a snapshot off that grid is refused. Their results differ slightly from
    0.2.0;
  - breaking: `fae.physics.garment/2`. The garment, equipment and foot contracts refuse unknown fields and lose those
    that nothing read ([BODY_GARMENT_COLLISION.md](../physics/BODY_GARMENT_COLLISION.md),
    [EQUIPMENT_ATTACHMENT.md](../physics/EQUIPMENT_ATTACHMENT.md)).

## Versioning and rollback

- Version and contract live in `src/engines/physics/manifest.ts`. Every Part I input fingerprint includes both, the
  material version and the solver identity. The garment fingerprint includes the garment contract and the fit and
  garment material versions instead ([CACHE_AND_FINGERPRINTS.md](../physics/CACHE_AND_FINGERPRINTS.md)).
- Roll back this engine alone: `git checkout <commit> -- src/engines/physics` then `npm run check`.
