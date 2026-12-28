# Physics engine (Stage III Parts I, II and VI)

Stage III Parts I, II and VI are work inside global stage 4.

`src/engines/physics/` is FAE's own physics layer. It does not depend on any engine or renderer:

- **Input.** A world is a JSON spec in SI units ([ARCHITECTURE.md](ARCHITECTURE.md)).
- **Solver.** A solver adapter simulates it at a fixed step. There are two adapters:
  - **Rapier**, the default of every path ([adr/ADR-002-rigid-technology.md](adr/ADR-002-rigid-technology.md));
  - **Jolt**, an optional second rigid-body solver that runs only when a caller names it
    ([adr/ADR-034-jolt-adoption.md](adr/ADR-034-jolt-adoption.md)). See [Solver adapters](#solver-adapters).
- **Output.** The result is data:
  - samples;
  - contacts and events;
  - energy;
  - cloth strain;
  - a state hash;
  - the physical QC P01–P15 ([PHYSICAL_QC.md](PHYSICAL_QC.md)).

**It is opt-in.** No production stage calls it, no production setting changed, and ARCHIVE 001–003 are untouched. It
is registered in `src/pipeline/engines.ts` as a non-required engine.

**Part I** (commit `0e46a1e`) is the physical foundation: world contract, solver adapter, Rapier, cloth, FEM,
character proxies, QC P01–P15.

**Part II** (commit `f9dfa6f`) is the garment–body contact engine in `src/engines/physics/garment/`:

- a per-pose garment fit on the posed skin, with 18 anatomical regions and explicit layer order;
- an equipment attachment contract;
- foot anchoring for the pose-holding ragdoll;
- garment QC G01–G13 and foot checks F01–F03, beside the unchanged P01–P15.

Its run mode is `disabled` by default ([FEATURE_FLAGS.md](FEATURE_FLAGS.md)). `production-opt-in` is refused while
`PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false. Results: failing C5 checks 27 → 2 on the five generated e2e
characters, and 0 since engine 0.3.0 of Part VI ([PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md)). Internal
Stage 2 (global stage 3) is not accepted.

**Part VI** adds an optional second rigid-body solver, Jolt Physics. The decision is Section 6.4, outcome 1: adopt
through an isolated adapter ([ADR-034](adr/ADR-034-jolt-adoption.md), [JOLT_ADAPTER.md](JOLT_ADAPTER.md)).
- Rapier stays the default of every path.
- Jolt is not a production solver.
- No production default, flag or output changed.

Part VI also closed what Part II had left open (engine 0.3.0, contract 2.0.0):
- the garment fit clears the last two failing checks, and no hand cuts through a cuff;
- each frame of a motion is placed from the frame before it: cloth jumps less and rests on a held pose;
- a cloth resumes bit for bit after contact;
- the contracts lose every field that nothing read.

```bash
npm run physics -- bench                     # 15 benchmark scenarios with analytic checks and QC
npm run physics -- run world.json            # simulate a world spec (cached by fingerprint)
npm run physics -- bench --solver jolt       # the same on the optional Jolt solver (refused scenarios listed)
npm run physics -- character <body dir>…     # proxies, balance and ragdolls of a generated body
# Part II
npm run physics -- dressed <appearance dir> <out.json>               # Blender export of a dressed character (read-only)
npm run physics -- garment <dressed.json>… --mode validation         # garment fit, C5 before/after, G01–G13
npm run physics -- garment <dressed.json>… --mode validation --repeat --no-cache --images   # as committed, with pictures
npm run physics -- garment-bench <dir of dressed exports>            # the nine garment benchmarks g1–g9
npm run physics -- feet <body dir>…                                  # foot anchoring: original against anchored
```

Without `--mode` and without `FAE_GARMENT_PHYSICS`, `garment` says that garment physics is disabled and runs nothing.
`--write <file>` stores the committed measurements under `docs/physics/benchmarks/`
([benchmarks/README.md](benchmarks/README.md)).

![Before and after the garment fit, identical framing](part6-garment-contact-sheet.jpg)

[part6-garment-contact-sheet.jpg](part6-garment-contact-sheet.jpg), before and after the fit; the C5 limit is 2 %:

1. e2e-03 `stand`: 4.49 % → 0 %.
2. e2e-03 `reach`: collar 2.81 % → 0.56 %.
3. e2e-02 `sit`: inner layer 6.92 % → 0.71 %.
4. e2e-02 `present`: inner layer 2.01 % → 0.30 %.

The numbers are in [benchmarks/garment-regressions.json](benchmarks/garment-regressions.json). The sheet of Part II:
[part2-garment-contact-sheet.jpg](part2-garment-contact-sheet.jpg).

## Solver adapters

| adapter | status | how it is chosen | runs | refuses |
| --- | --- | --- | --- | --- |
| Rapier, `@dimforge/rapier3d-deterministic-compat` 0.21.0 (`adapters/rapier.ts`) | the default | `simulate(spec)`, `solverAdapter()`, CLI without `--solver` | all 15 benchmark scenarios; rigid bodies, maximal- and reduced-coordinate joints, cloth, FEM | no scenario of the suite (it refuses motors on reduced-coordinate joints) |
| Jolt, `jolt-physics` 1.1.2, an optional dependency (`adapters/jolt.ts`) | opt-in; not a production solver | `simulate(spec, { adapter: joltAdapter })`, `solverAdapter('jolt')`, `--solver jolt` on `bench` and `run` | 10 of the 15 scenarios; rigid bodies, maximal-coordinate joints, sensors, CCD | reduced-coordinate joints, cloth, FEM, and the specs listed in [JOLT_ADAPTER.md](JOLT_ADAPTER.md#refusals-before-the-first-step) |

How selection behaves:
- An unknown name, or `--solver` without a name, is an error. Neither falls back to Rapier.
- The other physics commands (`character`, `dressed`, `garment`, `garment-bench`, `feet`) always use Rapier.
- The adapter that ran is recorded in the result and in the input fingerprint, so cached results of the two solvers
  never mix.
- Without the optional package, every Rapier path runs, and choosing Jolt fails with an error that names the package.

## Status of each subsystem

Labels:

- **implemented** — built, tested and measured here;
- **experimental** — built and measured, with known failures recorded;
- **interface only** — a contract exists, with no behaviour behind it;
- **benchmark only** — measured in the audit, not integrated;
- **planned** — in the roadmap;
- **deferred** — later, with the reason given.

| subsystem | status | where | evidence |
| --- | --- | --- | --- |
| World contract (SI units, layers, validation) | implemented | `contracts.ts`, `units.ts` | `tests/physics.test.ts` |
| Solver adapter interface | implemented | `solver.ts` | capabilities, unsupported/approximation reports, tested |
| Rapier adapter: rigid, kinematic, CCD, joints, limits, motors | implemented | `adapters/rapier.ts` | [BENCHMARKS.md](BENCHMARKS.md) A, B, C |
| Fixed timestep, substeps, warm-up, sampling | implemented | `time.ts`, `simulate.ts` | tests; [ADR-006](adr/ADR-006-time-and-determinism.md) |
| Determinism, fingerprints, checkpoint and resume | implemented; worlds with cloth or soft bodies are saved on a grid of 10 steps | `fingerprint.ts`, `simulate.ts`, `adapters/rapier.ts` | P07/P08 on f2; `tests/physics-sim.test.ts`, also for a cloth in contact |
| Simulation cache | implemented | `cache.ts` | `tests/physics-sim.test.ts` |
| Collision layers, masks, sensors, events | implemented | `contracts.ts`, adapter | b2 benchmark |
| Physical materials, mapping from the 34 visual presets | implemented | `materials.ts` | [MATERIALS.md](MATERIALS.md) |
| Physical QC P01–P15 | implemented | `qc.ts` | [PHYSICAL_QC.md](PHYSICAL_QC.md) |
| Diagnostics (SVG plots, contact table) | implemented | `diagnostics.ts` | `npm run physics -- run` |
| Cloth (mass-spring, anisotropic) | implemented | adapter `buildCloth` | e1, e2; [CLOTH.md](CLOTH.md) |
| FEM soft bodies (corotational, neo-Hookean) | implemented | adapter | f1 (within 15 % of analytic, audit 0.4–0.7 %) |
| Character proxies, mass, COM, support polygon, balance | implemented | `character.ts`, `skeleton.ts` | 4 e2e bodies; [CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md) |
| Passive ragdoll (collapse with joint limits and damping) | implemented | `ragdollWorld` | all QC pass on 4 bodies |
| Pose-holding ragdoll (force-based motors) | **experimental** | `ragdollWorld({ holdPose })` | stands 4 s on 4 bodies; without foot anchors P02 fails on 3, P10 on 1 |
| Reduced-coordinate articulations | implemented without motors | adapter (multibody) | c2; motors refused (binding has none) |
| **Part II** | | | |
| Garment fit on the posed skin (body–garment contact), per pose | implemented, opt-in | `garment/fit.ts`, `garment/project.ts`, `garment/body-surface.ts` | 27 → 0 failing C5 checks; [BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md) |
| Anatomical collision regions (18) | implemented | `garment/regions.ts`, `garment/contracts.ts` | `tests/physics-garment.test.ts`, also with a region masked |
| Multi-layer order and inter-layer contact | implemented, opt-in | `garment/layers.ts`, `garment/fit.ts` | [MULTI_LAYER_CLOTHING.md](MULTI_LAYER_CLOTHING.md) |
| General cloth self-collision (fold over fold) | deferred | — | not simulated; no Part schedules it yet |
| Garment fabric presets (8, calibrated approximations) | implemented | `garment/materials.ts` | [MATERIAL_CALIBRATION.md](MATERIAL_CALIBRATION.md); only thickness and bending act in the fit |
| Render/collision mesh bound to the simulation mesh | implemented (synthetic meshes only) | `garment/render-binding.ts` | `tests/physics-garment.test.ts` |
| Equipment attachment contract, seating against cloth and skin | implemented, opt-in | `garment/equipment.ts`, `garment/contracts.ts` | wrist device 3.15 mm → clear; radio clear in 7 poses; [EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md) |
| Jointed equipment parts (fixed, spherical, revolute) | implemented (synthetic moving frame) | `attachmentDynamics` | `tests/physics-equipment.test.ts` |
| Kinematic and transform-driven attachment, hand-held regions | implemented: placed by the export, collide with cloth, not simulated | `garment/contracts.ts`, `garment/equipment.ts` | the four parts of e2e-01-field; a hand-held part is held by the grasp of the character and motion engines |
| Foot contact classification and time-windowed ground anchors | implemented, opt-in | `foot-contact.ts`, `foot-run.ts` | no P check fails on 4 bodies with anchors; [FOOT_ANCHORING.md](FOOT_ANCHORING.md) |
| Garment run modes (disabled, preview, validation, production-opt-in) | implemented; default disabled; production refused | `garment/modes.ts` | [FEATURE_FLAGS.md](FEATURE_FLAGS.md) |
| Garment fingerprints and result cache | implemented | `garment/fingerprint.ts`, `garment/run.ts` | [CACHE_AND_FINGERPRINTS.md](CACHE_AND_FINGERPRINTS.md) |
| Garment QC G01–G13, foot checks F01–F03 | implemented; G04, G08 and G09 have no accepted limit: G09 is experimental whenever cloth is solved, G04 and G08 when they find something (pass otherwise). G12 fails when skin crosses cloth at the border of a garment or beyond it | `garment/qc.ts`, `foot-run.ts` | [PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md) |
| Garment diagnostics (before/after panels, markers, cross-sections) | implemented | `garment/diagnostics.ts` | `tests/physics-garment-diagnostics.test.ts`; `--images`; contact sheet above |
| Renderer conversion (Three.js, Blender, Cycles) | implemented; no renderer consumes it | `garment/convert.ts` | in a render NOT VERIFIED (Part VI) |
| Temporal coherence of the fit between frames | implemented for the frames of a motion (`runDressed` with `sequence`) | `garment/fit.ts` (`motion`), `src/core/key-blend.ts`, `src/core/near-motion.ts` | a held pose holds the cloth; largest step of a particle from its skinned position in a frame: g6 3.45 mm, g7 7.68 mm, g8 6.40 mm, g9 6.84 mm ([benchmarks/garment.json](benchmarks/garment.json)) |
| Grasp contracts, animation–physics blending | planned | existing grasp solver unchanged | [ROADMAP.md](ROADMAP.md) Part IV |
| Facial/body deformation (LBS/DQS/PSD) | planned | DQS stays opt-in (D3) | [adr/ADR-004-deformable-strategy.md](adr/ADR-004-deformable-strategy.md) |
| Hair dynamics | deferred | — | S3-8 |
| Jolt adapter (optional second rigid-body solver) | implemented, opt-in (chosen by name; Rapier stays the default); not a production solver; refuses reduced joints, cloth and FEM | `adapters/jolt.ts`, `solvers.ts` | 10 of 15 scenarios run and pass; controlled benchmarks S1–S9 against Rapier; [JOLT_ADAPTER.md](JOLT_ADAPTER.md), [ADR-034](adr/ADR-034-jolt-adoption.md) |
| MuJoCo biomechanics | benchmark only | audit | [TECHNOLOGY_AUDIT.md](TECHNOLOGY_AUDIT.md) |
| Blender cloth | benchmark only | audit | [TECHNOLOGY_AUDIT.md](TECHNOLOGY_AUDIT.md) |

## Documents

| document | contents |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | modules, data flow, contracts, units, adapter interface |
| [TECHNOLOGY_AUDIT.md](TECHNOLOGY_AUDIT.md) | installed and measured candidates, matrix, verdicts |
| [BENCHMARKS.md](BENCHMARKS.md) | scenarios A–F, results, reproduction |
| [PHYSICAL_QC.md](PHYSICAL_QC.md) | P01–P15, thresholds and why |
| [MATERIALS.md](MATERIALS.md) | physical presets, visual → physical mapping |
| [CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md) | proxies, mass model, balance, ragdolls, measured results |
| [CLOTH.md](CLOTH.md) | cloth and soft bodies: parameters, measured stretch, limits |
| [JOLT_ADAPTER.md](JOLT_ADAPTER.md) | Part VI: the optional Jolt adapter: selection, capabilities, mapping, refusals, results against Rapier, determinism, memory, licence |
| [ROADMAP.md](ROADMAP.md) | Stage III parts, progress, reconciled with the Stage III dependencies |
| [STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md) | internal Stage 2 findings → Stage III subsystems, regression cases; Part II status |
| [BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md) | Part II: body collision contract, regions, the garment fit, C5 measurement, results |
| [MULTI_LAYER_CLOTHING.md](MULTI_LAYER_CLOTHING.md) | Part II: layer classes, relations, order planner, layer results |
| [MATERIAL_CALIBRATION.md](MATERIAL_CALIBRATION.md) | Part II: fabric presets, cloth softness investigation |
| [EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md) | Part II: equipment contract, seating, dynamics, wrist and radio regressions |
| [FOOT_ANCHORING.md](FOOT_ANCHORING.md) | Part II: foot contact contract, anchors, P02/P10 results, release |
| [FEATURE_FLAGS.md](FEATURE_FLAGS.md) | Part II: run modes, production refusal |
| [CACHE_AND_FINGERPRINTS.md](CACHE_AND_FINGERPRINTS.md) | Part II: garment fingerprints and result cache |
| [benchmarks/README.md](benchmarks/README.md) | committed measurement files |
| [PART2_IMPLEMENTATION_REPORT.md](PART2_IMPLEMENTATION_REPORT.md) | Part II final report (24 items) |
| [PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md) | Part II: every internal Stage 2 regression, before and after |
| [PART2_ACCEPTANCE_CHECKLIST.md](PART2_ACCEPTANCE_CHECKLIST.md) | Part II acceptance criteria A–G and the internal Stage 2 boundaries |
| [adr/](adr/) | decision records ADR-001 to ADR-009 (Part I); [ADR-010](adr/ADR-010-garment-fit.md), [ADR-011](adr/ADR-011-layer-order.md), [ADR-012](adr/ADR-012-equipment-attachment.md), [ADR-013](adr/ADR-013-foot-anchoring.md), [ADR-014](adr/ADR-014-garment-modes-and-cache.md) (Part II); [ADR-034](adr/ADR-034-jolt-adoption.md) (Part VI) |
