# ADR-014. Garment run modes and the garment result cache

**Status.** Accepted for the physics engine (opt-in; the garment engine is `disabled` by default and no production
stage uses it). The `production-opt-in` mode is defined and refused until Part VI.

## Context

- The Part II brief (§12.4) asks for an explicit opt-in boundary with the conceptual modes disabled, preview,
  validation and production-opt-in. The default must stay disabled; production use needs explicit configuration;
  physics must not be switched on globally; existing production output must not change.
- §12.3 asks that fingerprints cover every input that changes a simulated result, with incremental invalidation, and
  for tests that unchanged inputs keep their identity, changed physical inputs invalidate, unrelated appearance data
  does not, character identity is not changed and stale results are never reused.
- §12.5 asks for renderer-independent output and a conversion layer kept apart from the solver.
- Part I caches whole worlds by input fingerprint ([ADR-009](ADR-009-caching.md)). A garment solve is per pose of a
  dressed character, and its inputs (skin surface, garment meshes, layers, worn parts) are not a Part I world spec.
- ARCHIVE 001–003 are protected productions (`PROTECTED_PRODUCTIONS`, `src/core/delivery.ts`).
- No production renderer draws the dressed cast yet (S3-9). Writing a posed correction back into a skinned mesh needs
  the inverse of its skinning and belongs to the production integration (Part VI, [ROADMAP.md](../ROADMAP.md)).

## Decision

1. **Four modes, one gate.** `GARMENT_MODES`: `disabled`, `preview`, `validation`, `production-opt-in`.
   `resolveGarmentMode()` (`src/engines/physics/garment/modes.ts`) is the only place that decides; it returns
   `solves`, `writes` and `feedsRenderer`. `runDressed()` runs nothing unless `solves` is true.
2. **Disabled by default.** With no request and no `FAE_GARMENT_PHYSICS`, the mode is `disabled`: nothing is read,
   solved or written.
3. **A request wins over the environment.** `--mode` (or a caller's request), then `FAE_GARMENT_PHYSICS`, then the
   default. An unknown mode is an error, never a fallback.
4. **Production use is refused** from the environment, without a project and its explicit opt-in, for the protected
   productions, and altogether while `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is `false`. That flag is a constant in
   code: switching it is a code change, made with the Part VI integration.
5. **Protected productions run no garment physics at all**: every mode except `disabled` is refused for them.
6. **Isolation is tested.** No production code names the garment engine. The engine registry
   (`src/pipeline/engines.ts`) is the only file in the production folders that may name `engines/physics`; it imports
   the physics manifest and must not name `runDressed`, `resolveGarmentMode`, `GarmentFit` or `withFootAnchors`.
7. **Results are stored per pose by fingerprint** at `output/_physics/garment/<character>/<pose>.<fingerprint>.json`,
   schema `fae.physics.garment-result/1`. A file is reused only if its schema, the fingerprint inside it and the run,
   fit and equipment versions all match. A damaged or mismatched file is ignored and solved again, never trusted.
8. **The fingerprint holds physical inputs only**: body surface and regions, body collision spec, garment meshes and
   physical material values, layer relations and order, fit options, posed positions, worn parts and their attachment
   contracts, and the fit, material-table and contract versions. Names, descriptions, colours, textures, appearance
   ids, file paths and the run mode are left out.
9. **The result is renderer-independent**: positions in the rig's space (metres, +Z up, facing −Y). `toRenderer()`
   (`src/engines/physics/garment/convert.ts`) is the only code that knows a renderer's axes.

Details: [FEATURE_FLAGS.md](../FEATURE_FLAGS.md), [CACHE_AND_FINGERPRINTS.md](../CACHE_AND_FINGERPRINTS.md).

## Evidence

- `tests/physics-garment-pipeline.test.ts`, describe "run modes": "is disabled unless a mode is asked for", "a
  disabled run reads, solves and writes nothing", "takes preview and validation from a request or from the
  environment; a request wins", "refuses production use: from the environment, without the project’s opt-in, for
  protected productions, and while no stage consumes it", "no production code reaches the garment engine", "the
  manifest says what Part II added and that it is opt-in".
- Same file, describe "command line": "does nothing by default and says so; refuses an unknown mode" (exit 0 with
  the message when disabled, exit 2 for an unknown mode).
- Same file, describes "fingerprints" and "result cache": stable fingerprints, ten physical changes giving ten
  distinct fingerprints, no change for a renamed character or another run mode, worn parts and attachment contracts
  in the fingerprint, reuse only on a full match, a third run solving only the added pose, and stale or broken files
  solved again.
- `tests/physics-garment.test.ts`, "the collision margin and the swept test of the body contract are inputs of the
  solve": four collision settings, four fingerprints.
- [benchmarks/garment.json](../benchmarks/garment.json), `cases[].cache`: in all six cases the first run in an empty
  directory had 0 hits and the second run reused every pose (hit rate 1, 100 %), at 2.4–4.5 ms per reused pose
  (`meanHitMs`). Single runs in one container, 4 CPUs.
- G13 (two solves of one input give the same state hash) passed in 35 of 35 poses of the committed regression run
  ([benchmarks/garment-regressions.json](../benchmarks/garment-regressions.json)).

## Rejected or deferred

- **Switching production use on from the environment**: rejected. An environment variable applies to every project a
  process touches, and the brief forbids activating physics globally (§12.4). The refusal message says what is needed
  instead: "it needs the project's own opt-in".
- **A preset of coarse settings for `preview`**: not made in Part II. Both modes run the same solve unless the caller
  passes other options; any such option is a fit option and therefore part of the fingerprint.
- **A project spec field for the opt-in**: DEFERRED to Part VI. `ModeRequest.projectOptIn` exists; no field of the
  production spec sets it.
- **A renderer that consumes garment results**: DEFERRED to Part VI; NOT VERIFIED in a renderer.

## Consequences

- Production output cannot change through Part II: no stage asks for a mode, and the one mode that would feed a
  renderer is refused on every path.
- A changed physical input never reuses an old result. A changed name or mode does not change the fingerprint: a run
  in another mode reuses the stored result; a renamed character is stored in a directory of its own
  (`output/_physics/garment/<character>/`), so its first run solves again, to the same fingerprint.
- `output/` does not survive the container, as for renders and Part I worlds: a new container solves every pose again.
- Raising `GARMENT_FIT_VERSION`, `GARMENT_MATERIALS_VERSION` or the garment contract changes every fingerprint; raising
  `GARMENT_RUN_VERSION` or `EQUIPMENT_VERSION` makes stored results unusable on read.
- The engine version is not in the garment fingerprint. It is in every Part I input fingerprint, so each manifest step
  (0.1.0 → 0.2.0, and 0.3.0 in Part VI) makes Part I worlds simulate again.
- Equality of results across machines is NOT VERIFIED; reuse is safe within one solver build and one platform, where
  repeatability is tested.
