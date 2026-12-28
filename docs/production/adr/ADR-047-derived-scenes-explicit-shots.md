# ADR-047. Scenes are derived, shots are explicit: the production plan

**Status.** Accepted (draft). Stage III Part VI (global stage 4), package X5. No schema change and no behaviour change:
the plan is a new read-only view of the spec (`src/pipeline/production-plan.ts`, `src/cli/production-plan.ts`). The
model, the field table and the limitations are in [SCENES_AND_SHOTS.md](../SCENES_AND_SHOTS.md).

## Problem

The brief (§5.1, §5.2) asks that a production scene define its environment, characters, props, equipment, materials,
lighting, cameras, animation references, simulation requirements, renderer settings, frame range and output
configuration, and that each shot reference a scene and define its identity, camera, frame range, resolution, FPS,
visibility requirements, animation references, lighting, render quality, output destination and validation
requirements, all versioned and reproducible, without one file that holds the whole production.

At the base every one of those values exists, but spread over the spec (`ShotSpec`), the quality profiles, the render
configuration, the timeline and the QC code. Three things were missing:

- **A scene reference.** `src/core/schema.ts` has no `scenes`; each shot embeds its environment.
- **A record of a scene's configuration and its hash.** Shots are reproducible one by one (`visualShotKey`), but nothing
  states which shots form one set-up and whether that set-up changed.
- **What is checked on a shot.** Every check applies to every shot implicitly; `qc.intentional` declares exceptions.
  Nothing listed, per shot, the declarations and the checks that apply.

Simulation requirements are absent by design (no production stage simulates), but were not stated per scene.

## Alternatives

1. **An explicit `scenes[]` field in the spec, shots referencing it.** The model the brief describes literally. It
   changes the schema and the validator (owned by another package at this time), and a new field must be optional
   without a default so that no existing spec changes its hash and approval. Every film at the base would still have to
   be migrated or carry no scenes, so the code would need the derived model anyway.
2. **A scene file per location** (a scene description outside the spec). A second source of truth beside the spec;
   CLAUDE.md makes the spec the single source.
3. **Derive scenes from the spec, make every shot value explicit in a plan object.** Chosen. No schema change; the plan
   is a pure function of the spec, the tier and `config/render.json`.

## Decision

- **Scene = the shots with the same environment template and equal params**, in order of first appearance; id
  `<template>#<n>`. Shots of one scene need not be adjacent.
- **Sequence = two or more consecutive shots of one scene joined by cuts**; id `<first>-<last>`. A dissolve, a dip or a
  change of scene ends it.
- **Shot = explicit.** `shotManifest` resolves every §5.1 and §5.2 item of a shot. Every value is
  `{ value, source, from, reason?, note? }` with `source` one of `spec`, `tier`, `config`, `derived`; a value that does
  not apply is `null` with its reason. Unresolvable input (quality, shot, environment, anchor, lighting preset, cast
  member, generated body, look reference, a duplicate shot id) throws with the shot and the field named; no default is
  substituted.
- **Single sources.** Frames from `buildTimeline`, sizes from `QUALITY` and the Cycles profile (`renderSize`,
  `profileFor`), paths from `shotFile`, `threeFramesDir` and `finalFileOf`, the backend from `cyclesCandidates`, check
  ids from `PREFLIGHT_CHECKS`, `VIDEO_CHECKS`, `NOT_AUTOMATED`, `QC_DECLARABLE_CHECKS` and `backendChecks`, simulation
  from the preflight's `BRIEF_COVERAGE`. The shot-QC detector ids have no exported list; the plan's list is tied to the
  detector source by a test.
- **Keys.** `sceneKey`: content hash of a scene's configuration (environment and set version; its shots without
  `NON_VISUAL_SHOT_FIELDS`, with each shot's index in the film and rendered frame count; the cast it shows as drawn; the
  production's visual settings), independent of the output folder. `planKey`: content hash of the plan. Both are in the
  encoding [ADR-049](ADR-049-canonical-hashing.md) prescribes for a new key (they were made with `hashJson` at first; the
  bytes, and so the keys of every tracked spec, are the same). `specHash`: `scriptHash`. The scene key is a
  configuration record, not a render-cache key; `visualShotKey` keeps that role.
- **Deterministic output.** The plan is deep-frozen; values copied from the spec are written with sorted keys and paths
  are relative to the project's output folder, so `planJson` is byte-identical for one spec whatever the key order of
  the spec file and whatever machine runs it. The identity hash of a cast member with a generated body was an exception
  until the drawn character named the body file independently of `FAE_OUTPUT_DIR`
  (docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md, step 2).
- **Read-only command.** `npx tsx src/cli/production-plan.ts <id> [--quality q] [--shot S01,S02] [--json]` renders and
  writes nothing; it works on the protected ARCHIVE films.
- **Simulation** is stated per scene as `{ required: false, reason }` with the preflight's reason.

## Reasons

- The brief's scene items all exist per shot; what was missing is the grouping, its hash and a view that names each
  value's source. A derived grouping supplies all three for every existing film, without touching one approval or one
  shot key.
- A plan that names its sources prevents a second source of truth: the test compares each number with the function it
  comes from, so a later change in the timeline, the tiers or the paths is reflected or fails the test.
- Keeping the plan pure (no render, no write, no environment variable read inside the function) makes it safe on the
  protected films and lets later packages (continuity across shots, run records) import it.

## Consequences

- Two shots of one location with different params are two scenes; that is how the set is built, so it is the honest
  grouping, but a film that wants one scene with a varying param would need the explicit field.
- A sequence is only cut-joined; continuity across a dissolve is not implied.
- HDRI lighting and per-object light linking are not built; SCENES_AND_SHOTS.md states why (licence rule; neither
  adapter supports linking; the equivalent in use is light groups rendered alone) and the extension path.
- The plan imports the preflight module for its check list and its simulation entry; a module that imports the plan
  imports what the preflight imports (no validation-only engine: `tests/deformation-engine.test.ts` and
  `tests/physics-garment-pipeline.test.ts` hold that rule for every production module).
- The canonical hashing package (ADR-049, in parallel) may move `hashJson` into core; the scene and plan keys are new
  and recorded nowhere persistent yet, so switching them to the encoding that package prescribes for new keys changes
  no stored record.

## Extension path

An explicit `scenes[]` field (optional, no default) with an optional `shot.scene` reference, validated against the
shot's environment, with the derived ids as the migration path. No shot's visual fields change, so no shot re-renders.
SCENES_AND_SHOTS.md lists the steps. It needs the owner of the schema and the validator.

## Evidence

`tests/production-plan.test.ts` (pure, runs on CI; two child-process runs of the command): every item present with a
value or a reason for every shot of every testbed and of ARCHIVE 001–003 at every quality and both Cycles switches;
scene and sequence derivation; scene keys under non-visual, cast and lighting edits; byte-identical JSON; deep freeze;
every number against its single source; failure paths; the command prints the same bytes as the function and writes
nothing.
