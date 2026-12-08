# Physics engine (Stage III Part I, opt-in)

**Purpose.** FAE's own physics layer: SI world specs simulated at a fixed step through a solver adapter (Rapier
deterministic-compat 0.21.0), with fingerprints, checkpoints, a cache and the physical QC P01–P15. Full
documentation: [docs/physics/README.md](../physics/README.md).

**Status.** No production stage calls it. It is registered in `src/pipeline/engines.ts` with `required: false`.

## Public interface (`src/engines/physics/index.ts`)

| Export | Meaning |
|---|---|
| `parseWorld`, `PhysicsWorldSpec` and the schemas | the world contract (`contracts.ts`) |
| `simulate`, `simulateCached` | run a world; reuse a cached result with the same fingerprint |
| `rapierAdapter`, `SolverAdapter` | the solver adapter and its interface |
| `physicalQc` | P01–P15 on a result |
| `SCENARIOS`, `runScenario` | the benchmark scenarios A–F |
| `buildProxies`, `ragdollWorld`, `characterPhysicsRun` | character proxies, balance and ragdolls of a generated body |
| `RIGID_MATERIALS`, `CLOTH_MATERIALS`, `SOFT_MATERIALS`, `VISUAL_TO_PHYSICAL`, `physicalFor` | physical materials and the visual mapping |
| `linePlot`, `resultPlots`, `contactTable` | diagnostics |

## Dependencies

`core`; the character engine (glTF reader, generated body reports). npm: `@dimforge/rapier3d-deterministic-compat`
0.21.0 (Apache-2.0), reason in [TECH_STACK.md](../TECH_STACK.md).

## Configuration

`FAE_PHYSICS_CACHE=off` re-simulates every time. Results go to `output/_physics/`.

## Tests

`tests/physics.test.ts` (contracts, materials, time, fingerprints, QC, mass model, diagnostics) and
`tests/physics-sim.test.ts` (determinism, resume, cache, fast scenarios, adapter regressions).

## Changelog

- 0.1.0 — first version: contracts, Rapier adapter, time and determinism, cache, materials, QC P01–P15, benchmarks
  A–F, character proxies and ragdolls, diagnostics, CLI `npm run physics`.

## Versioning and rollback

- Version and contract live in `src/engines/physics/manifest.ts`. Every input fingerprint includes both, the
  material version and the solver identity.
- Roll back this engine alone: `git checkout <commit> -- src/engines/physics` then `npm run check`.
