# Physics engine (Stage III Part I — physical foundation)

`src/engines/physics/` is FAE's own physics layer. It does not depend on any engine or renderer:

- **Input.** A world is a JSON spec in SI units ([ARCHITECTURE.md](ARCHITECTURE.md)).
- **Solver.** A solver adapter simulates it at a fixed step (Rapier today: [adr/ADR-002-rigid-technology.md](adr/ADR-002-rigid-technology.md)).
- **Output.** The result is data:
  - samples;
  - contacts and events;
  - energy;
  - cloth strain;
  - a state hash;
  - the physical QC P01–P15 ([PHYSICAL_QC.md](PHYSICAL_QC.md)).

**It is opt-in.** No production stage calls it, no production setting changed, and ARCHIVE 001–003 are untouched. It
is registered in `src/pipeline/engines.ts` as a non-required engine.

```bash
npm run physics -- bench                     # 15 benchmark scenarios with analytic checks and QC
npm run physics -- run world.json            # simulate a world spec (cached by fingerprint)
npm run physics -- character <body dir>…     # proxies, balance and ragdolls of a generated body
```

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
| Determinism, fingerprints, checkpoint and resume | implemented | `fingerprint.ts`, `simulate.ts` | P07/P08 on f2; `tests/physics-sim.test.ts` |
| Simulation cache | implemented | `cache.ts` | `tests/physics-sim.test.ts` |
| Collision layers, masks, sensors, events | implemented | `contracts.ts`, adapter | b2 benchmark |
| Physical materials, mapping from the 34 visual presets | implemented | `materials.ts` | [MATERIALS.md](MATERIALS.md) |
| Physical QC P01–P15 | implemented | `qc.ts` | [PHYSICAL_QC.md](PHYSICAL_QC.md) |
| Diagnostics (SVG plots, contact table) | implemented | `diagnostics.ts` | `npm run physics -- run` |
| Cloth (mass-spring, anisotropic) | implemented | adapter `buildCloth` | e1, e2; [CLOTH.md](CLOTH.md) |
| FEM soft bodies (corotational, neo-Hookean) | implemented | adapter | f1 (within 15 % of analytic, audit 0.4–0.7 %) |
| Character proxies, mass, COM, support polygon, balance | implemented | `character.ts`, `skeleton.ts` | 4 e2e bodies; [CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md) |
| Passive ragdoll (collapse with joint limits and damping) | implemented | `ragdollWorld` | all QC pass on 4 bodies |
| Pose-holding ragdoll (force-based motors) | **experimental** | `ragdollWorld({ holdPose })` | stands 4 s on 4 bodies; P02 fails on 3, P10 on 1 |
| Reduced-coordinate articulations | implemented without motors | adapter (multibody) | c2; motors refused (binding has none) |
| Garment simulation on characters, body–garment contact | planned | — | [ROADMAP.md](ROADMAP.md) Part II |
| Equipment, grasp contracts, animation–physics blending | interface only / planned | existing grasp solver unchanged | [ROADMAP.md](ROADMAP.md) |
| Facial/body deformation (LBS/DQS/PSD) | planned | DQS stays opt-in (D3) | [adr/ADR-004-deformable-strategy.md](adr/ADR-004-deformable-strategy.md) |
| Hair dynamics | deferred | — | S3-8 |
| Jolt adapter | benchmark only | audit | [TECHNOLOGY_AUDIT.md](TECHNOLOGY_AUDIT.md) |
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
| [ROADMAP.md](ROADMAP.md) | Stage III parts after this one, reconciled with the Stage 3 dependencies |
| [STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md) | Stage 2 findings → Stage III subsystems, regression cases |
| [adr/](adr/) | decision records ADR-001 to ADR-009 |
