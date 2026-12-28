# Garment physics run modes and feature flags (Stage III Part II)

Stage III Part II is work inside global stage 4.

The garment engine (garment fit, equipment seating, garment QC, garment results) runs only when a caller asks for a
mode. The default is `disabled`. No production render, no approved project and none of ARCHIVE 001–003 asks for a
mode, and a production mode is refused on every path today.

- Code: `src/engines/physics/garment/modes.ts` (`resolveGarmentMode`, `GARMENT_MODE_ENV`,
  `PRODUCTION_STAGES_USE_GARMENT_PHYSICS`); the mode list `GARMENT_MODES` is in
  `src/engines/physics/garment/contracts.ts`.
- Tests: `tests/physics-garment-pipeline.test.ts`, describes "run modes" and "command line".
- Decision record: [adr/ADR-014-garment-modes-and-cache.md](adr/ADR-014-garment-modes-and-cache.md).

The physics engine as a whole stays opt-in, as in Part I: it is listed in `ENGINES` (`src/pipeline/engines.ts`), its
manifest (`src/engines/physics/manifest.ts`) says `required: false` and an `activation` of `switch: 'run-mode'`,
`env: 'FAE_GARMENT_PHYSICS'`, `production: false` and `opensWith: 'docs/physics/FEATURE_FLAGS.md'` (this page)
([ADR-048](../production/adr/ADR-048-engine-activation.md)), and no production stage calls it ([README.md](README.md)).

## The four modes

`resolveGarmentMode()` returns the mode and three switches: `solves`, `writes` and `feedsRenderer`.

| mode | solves | writes under `output/_physics/garment/` | hands geometry to a renderer | how a run gets it |
| --- | --- | --- | --- | --- |
| `disabled` (default) | no | no | no | nothing asked: no `--mode`, `FAE_GARMENT_PHYSICS` unset or empty; or asked for by name |
| `preview` | yes | yes | no | `--mode preview` or `FAE_GARMENT_PHYSICS=preview` |
| `validation` | yes | yes | no | `--mode validation` or `FAE_GARMENT_PHYSICS=validation` |
| `production-opt-in` | refused | refused | would be yes (`feedsRenderer`) | refused on every path while `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false |

What each mode does in `runDressed()` (`src/engines/physics/garment/run.ts`):

- **disabled.** Returns `null`. Nothing is read, solved or written. Test "a disabled run reads, solves and writes
  nothing" (an empty output directory after two disabled runs).
- **preview and validation.** Solve every requested pose, seat the worn parts, measure C5 before and after, run the
  garment QC G01–G13 and write one result file per pose
  (`output/_physics/garment/<character>/<pose>.<fingerprint>.json`, see
  [CACHE_AND_FINGERPRINTS.md](CACHE_AND_FINGERPRINTS.md)). With `--images` the command also writes before/after
  pictures and cross-sections under `output/_physics/garment/<character>/diagnostics/`. Neither mode hands geometry
  to a renderer.
- **preview against validation.** `modes.ts` allows coarse settings in preview. Part II has no preset of coarse
  settings: both modes run the same solve unless the caller passes other options. The mode is not an input of the
  fingerprint, so a preview run and a validation run of the same input share one result file (test "do not change
  with appearance: the character’s name, a material’s description, the run mode"). Coarse settings would be fit
  options, and fit options are in the fingerprint, so a coarse result can never be reused as a full one.
- **production-opt-in.** Would allow corrected geometry to be handed to a renderer. It is refused (next section).

## Where the mode comes from

1. A request (`ModeRequest.requested`: the CLI's `--mode`, or a caller such as a test or the benchmark harness). A
   request wins over the environment.
2. The environment variable `FAE_GARMENT_PHYSICS` (trimmed): `disabled`, `preview` or `validation`.
3. Otherwise `disabled`.

`ResolvedMode.source` records which of the three it was (`request`, `environment`, `default`). An unknown mode is an
error, never a fallback to another mode. Test "takes preview and validation from a request or from the environment; a
request wins" (`on` and `yes` are refused as unknown).

| command | mode used |
| --- | --- |
| `npm run physics -- garment <dressed.json>…` | `--mode`, else `FAE_GARMENT_PHYSICS`, else `disabled`: prints "garment physics is disabled (default): nothing was run" and exits 0 |
| `npm run physics -- garment … --mode always` | refused: "unknown mode", exit code 2 |
| `npm run physics -- garment-bench <dir>` | always `validation` (the harness asks for it: `src/engines/physics/garment/bench.ts`) |
| `npm run physics -- feet <body dir>…` | no garment mode: foot anchoring is not part of the garment engine (below) |
| `npm run deformation -- part2 …` | always `validation`: the Stage III Part III regression gate runs the garment engine on dressed exports with the deformation engine's correction injected; the garment results go only under `output/_deformation/part2/<corrected|identity>/` (never `output/_physics/garment/`), and the gate's report goes to the file named by `--write` ([../deformation/PART2_INTEGRATION.md](../deformation/PART2_INTEGRATION.md)) |

Test "does nothing by default and says so; refuses an unknown mode" runs the CLI with `FAE_GARMENT_PHYSICS` empty.

## Refusals

A refusal is an error with a message; the run stops. In the order `resolveGarmentMode()` checks them:

| # | request | refused because | message contains |
| --- | --- | --- | --- |
| 1 | `production-opt-in` for a protected production | ARCHIVE 001–003 never run garment physics | "is a protected production" |
| 2 | `production-opt-in` from `FAE_GARMENT_PHYSICS` | production use cannot be switched on from the environment | "cannot be switched on from the environment" |
| 3 | `production-opt-in` without a project id, or without the project's opt-in (`projectOptIn`) | production use needs both | "needs a project and that project's explicit opt-in" |
| 4 | `production-opt-in` with a project and its opt-in | `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is `false`: no production stage consumes corrected garment geometry yet | "Stage III Part VI" |
| 5 | `preview` or `validation` for a protected production | same as 1 | "is a protected production" |

- The protected productions are `PROTECTED_PRODUCTIONS` in `src/core/delivery.ts`: `archive-001-the-last-signal`,
  `archive-002-the-unsent-reply`, `archive-003-the-third-signature`. For them every mode except `disabled` is refused;
  with no mode asked they resolve to `disabled`.
- `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is not a setting: it reads the physics manifest's `activation.production`
  (`false`). No environment variable or configuration file turns it on. Turning it on is one reviewed change of the
  manifest with a version bump of the engine, after a production stage that consumes corrected garment geometry exists
  (the activation path of [ADR-048](../production/adr/ADR-048-engine-activation.md); [ROADMAP.md](ROADMAP.md)).
- `projectOptIn` exists only in `ModeRequest`. No field of the production spec sets it in Part II; the physics CLI
  passes no project at all, so `--mode production-opt-in` on the CLI is refused by rule 3.
- Test "refuses production use: from the environment, without the project’s opt-in, for protected productions, and
  while no stage consumes it" checks rules 1–5 and the `disabled` default for every protected production.

## Isolation from production code

Test "no production code reaches the garment engine" (`tests/physics-garment-pipeline.test.ts`):

- It reads every `.ts`, `.mts` and `.py` file under `src/pipeline`, `src/core`, `src/lib`, `src/engines/render`,
  `src/engines/cycles`, `src/engines/character`, `src/engines/audio` and `src/engines/story`, and looks for
  `runDressed`, `resolveGarmentMode`, `GarmentFit`, `withFootAnchors` or `engines/physics`.
- The only file allowed to match is `src/pipeline/engines.ts`, the engine registry, which imports the physics manifest
  to list it. That file must not name `runDressed`, `resolveGarmentMode`, `GarmentFit` or `withFootAnchors`.
- In `src/cli`, only `physics.ts` may name `runDressed` or `garmentBench`.

The test "the manifest says what Part II added and that it is opt-in" checks that the manifest is 0.3.0, not
required, and lists `FAE_GARMENT_PHYSICS` in its configuration.

## Foot anchoring has no mode of its own

Foot anchors are windowed joints added to a Part I world spec by `withFootAnchors()`
(`src/engines/physics/foot-contact.ts`; [FOOT_ANCHORING.md](FOOT_ANCHORING.md)). They have no switch: nothing calls
them unless a caller builds such a world. The isolation test above also forbids `withFootAnchors` in production code.
The only commands that use it are `npm run physics -- feet` and the tests.

## What the modes do not change

- No production default changed. No production render, approved project or ARCHIVE 001–003 uses the physics engine
  or the garment engine.
- The garment engine writes results under `output/_physics/` only, never into a character's or a project's
  directories (`run.ts`). Test "do not change with appearance …" checks that the dressed input is not modified by a
  run and that the character keeps its name.
- Internal Stage 2 (global stage 3) is not accepted or frozen. C5 remains judged by the internal Stage 2 measurement
  (2 mm, 2 % of the covered vertices per item per pose), unchanged. The skinned garments still fail it; after the fit
  no check fails since engine 0.3.0 ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)). C7, C11 and C15 are not
  accepted.
- Dual-quaternion skinning is not enabled globally, and no Part III skinning decision was made. Rapier 0.21.0 stays
  the solver.

## Not verified and deferred

- **production-opt-in with a renderer: DEFERRED to Part VI.** No renderer consumes a garment result yet; writing a
  posed correction back into a skinned Blender mesh needs the inverse of its skinning
  (`src/engines/physics/garment/convert.ts`). NOT VERIFIED in a renderer.
- **A project-level opt-in field: DEFERRED to Part VI.** The rule exists in `resolveGarmentMode()`; the spec field
  that would set it does not.
