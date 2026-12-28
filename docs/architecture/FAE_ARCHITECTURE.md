# FAE architecture overview: three stages as one system

Brief §17.6, Stage III Part VI (global stage 4), package X20: Future Archive Engine as one system across internal
Stage 1 (global stages 1 and 2), internal Stage 2 (global stage 3) and Stage III (global stage 4), in the brief's twelve
sections. The stage names are those of [README.md](README.md), "Stages"; the tables write them I, II and III.

**State described.** Drafted on the Part VI integration branch at `7beda4a` (2026-12-20), after X16, X17 and X18 and
before X14, X19 and the documentation package WP11. The final head, the checks run on it and their verdicts are in
[CROSS_STAGE_ACCEPTANCE.md](CROSS_STAGE_ACCEPTANCE.md); until that record names a head, statements here describe
`7beda4a`.

**How this page relates to the others.** [../ARCHITECTURE.md](../ARCHITECTURE.md) is the module reference (layout,
areas, engines, determinism, caching). The three stage reviews ([STAGE_I_REVIEW.md](STAGE_I_REVIEW.md),
[STAGE_II_REVIEW.md](STAGE_II_REVIEW.md), [STAGE_III_REVIEW.md](STAGE_III_REVIEW.md)) judge each stage on its own, and
[CROSS_STAGE_WEAKNESSES.md](CROSS_STAGE_WEAKNESSES.md) keeps the weaknesses (W…), the deferred improvements (DF…) and
the open findings (CF…). This page puts them together and adds what only the whole system shows.

**The generated part.** The diagram in "Dependencies between the stages" and
[architecture-map.json](architecture-map.json) are generated from the code by `src/cli/architecture-map.ts`: the units
of `src` and their stages, the import edges between them, every engine manifest with its activation, what a production
loads, the browser bundle's entry and the data formats of [data-formats.json](data-formats.json). The folders every
stage builds on (`src/core`, `src/core/look`, `src/lib/media`, `src/pipeline`, `src/cli`), which the table of
[README.md](README.md), "Stages", splits by stage, are one shared group in the map. "Loads" means what a production
process imports: a Python file is never imported but run by a Blender child process, so the map marks a Python-only
unit "run by Blender" and says nothing of whether a production runs it (see internal Stage 2 below). Regenerate both with
one command, `npx tsx src/cli/architecture-map.ts --write`; `tests/architecture-map.test.ts` fails, naming that command,
when the committed copies differ from what the code gives. The map holds no line or file counts and no implementation
versions, so it changes only when the structure does.

**Evidence labels** (as in [README.md](README.md), "Evidence labels"): *measured* — the output of a command named in
the line (`map` means `npx tsx src/cli/architecture-map.ts`, run at `7beda4a` plus this package); *read* — a file and
line; *judgement* — an assessment, said so.

## Internal Stage 1 (global stages 1 and 2): responsibilities and architecture

- **Responsibility.** Turn one spec (`projects/<id>/project.json`, `ProductionSpec` in `src/core/schema.ts`) into a
  vertical documentary short: validate the story, render the shots, make the soundtrack, edit, check quality, and stop
  at two human approvals (script and film). Everything downstream is a function of the spec, the code and a seed.
  *(read: [../ARCHITECTURE.md](../ARCHITECTURE.md), "Principles")*
- **Units.** `engines/story` (structures and the spec validator), `engines/render` (the Three.js runtime, the catalogue
  of anchors, controls and props, the host that drives headless Chromium), `engines/character` (library, rig,
  locomotion plan, foot contact, production contract) with `engines/character/runtime` (the rig drawn in the browser),
  `engines/cycles` (the Blender Cycles backend), `engines/audio`, `engines/editing`, `engines/qc`,
  `integrations/models` (local TTS and transcription models), and the look library `src/core/look`, which the map
  places in the shared base because both renderers and the QC engine use it. *(measured: map, `units`)*
- **Activation.** story, render, character, audio, editing and qc are always on; `models` is switched by
  `config/engines.json` (on); `cycles` by `config/render.json` (off by default). *(measured: map, `engines`;
  `npm run -s fae -- engines`)*
- **The browser bundle.** One page, `src/engines/render/runtime/index.html`, with one module entry,
  `src/engines/render/runtime/main.ts`; the units it pulls in are `core`, `core/look`, `engines/render`,
  `engines/character` and `engines/character/runtime`. The hash of the built bundle is part of every shot's render key;
  the hash of its sources only decides whether to rebuild it (see "Critical integration boundaries"). *(measured: map,
  `bundle` and `units[].bundle`; read: `src/pipeline/cache.ts`:30, `src/engines/render/host/runtime-build.ts`:6-9)*
- **The production run** is internal Stage 1's design, ten stages, kept by Part VI and extended to thirteen: `validate`,
  `script-approval`, `preflight`, `bodies` (only for a cast with a generated body),
  `runtime`, `framing`, `render`, `audio`, `captions`, `compose`, `qc`, `register`,
  `film-approval`; `preflight` (ADR-038) and `register` (ADR-040) are Part VI's, in the list since the pipeline seams
  (ADR-044, `64738b0`). *(read: `src/pipeline/run-context.ts`, `STAGES`; measured: `git show 64738b0 --
  src/pipeline/runner.ts src/pipeline/run-context.ts`)*
- *Judgement:* the strongest part of the system: one source of truth, deterministic frames, content-hash caching and
  QC before a human. Its two structural costs are the render ⇄ character pair (W17) and a story validator that accepts
  `@prop` targets the runtime cannot resolve (W26).

## Internal Stage 2 (global stage 3): responsibilities and architecture

- **Responsibility.** The universal human character system: a character specification, body generation in Blender
  (MakeHuman assets, Blender 5.0.1 in the `generation` role), appearance (garments, hair, skin, eyes), grasp
  adaptation, variants and identity fingerprints, and the artefact record that says what was generated from what.
  *(read: [STAGE_II_REVIEW.md](STAGE_II_REVIEW.md), "Complete internal architecture")*
- **Units.** `engines/character/system` (TypeScript), `engines/character/generation` (Python only, run by Blender),
  `core/generation` (the artefact record), and in `src/pipeline` the generation runners and validation harnesses.
  *(measured: map, `units`)*
- **One manifest for two systems.** The internal Stage 2 system shares the `character` manifest and version with the
  internal Stage 1 runtime rig: the map gives the `character` engine both stages (`"stages": ["I", "II"]`). → W10, DF2.
  *(measured: map, `engines`)*
- **Reach into a production.** A cast member with a generated body is prepared once per run by the render stage
  (`prepareCharacters`, `src/pipeline/character-production.ts`, contract `fae.character.production/1`, recorded per
  run as `characters.json`; X17), and before that by the stage `bodies`, which makes and measures it before anything
  is drawn. A body that is not built yet is generated then: `src/pipeline/generated-bodies.ts`
  calls `src/pipeline/body-generation.ts`, which a production loads, and Blender runs the generator's Python
  (`engines/character/generation`). Twelve modules of `src/pipeline` are not loaded by a production: the appearance
  runner and eleven validation, comparison and benchmark harnesses, named in the map. Production appearance is
  a feature of the `character` manifest, off (`PRODUCTION_RENDERERS_DRAW_APPEARANCE`). *(measured: map,
  `production.pipeline` and `engines[character].features`; read: `src/pipeline/stages/render.ts`)*
- *Judgement:* a well-tested library whose weakest seam was reuse: when a generated body may be reused, and whether the
  caches after it notice a body generated again (W12, W20–W24, fixed by the close-out of Part VI).

## Stage III (global stage 4): responsibilities and architecture

- **Parts I–V: four engines, validation only.** physics (rigid, cloth, garment fit, attachment, foot anchoring),
  deformation (skinning and correctives), motion (rig identity, IK, locomotion, contacts, motion QC) and
  character-detail (hair, face, eyes, mouth, secondary motion). Each is switched by a run mode (`FAE_GARMENT_PHYSICS`,
  `FAE_DEFORMATION`, `FAE_MOTION`, `FAE_CHARACTER_DETAIL`), default disabled, `production: false` in its manifest;
  ARCHIVE 001–003 accept only `disabled`. A production loads only their
  `manifest.ts`, except one declared, gated `import()`: `src/pipeline/character-plan.ts` loads
  `src/engines/character-detail/index.ts` only after the `FAE_CHARACTER_DETAIL` gate (X13). *(measured: map,
  `engines[].activation` and `production.gatedImports`; read: `src/pipeline/engines.ts`, `activationReport`)*
- **Part VI: production orchestration.** Not an engine: modules of `src/pipeline` and `src/lib/media` that wrap the
  internal Stage 1 run with a lifecycle and a queue, jobs and a scheduler, frame persistence, a preflight, encode and
  validation, a catalogue of immutable versions, delivery transports, resource admission and retention, a
  render-backend interface, the character production contract, derived scenes, engine activation and canonical
  hashing, each with a decision record (ADR-035–049; "Architectural changes implemented" below), and the run wiring of
  the character preparation (X17), which has none of its own. The
  Jolt evaluation added an opt-in second physics solver (ADR-034; Rapier stays the default).
- *Judgement:* Stage III is four validation libraries and one production layer. The libraries are fenced off from
  production by data (activation) and by one closure test; the production layer is the most carefully tested part of
  the code base. Its open questions are activation (none of the four engines has started its activation path) and the
  evidence that X19's runs provide.

## Dependencies between the stages

The generated map. Boxes are units of `src`, grouped by stage; a solid arrow is a value import, a dotted one an
`import()` or a type-only import; edges into the shared base (`core`, `core/look`, `lib/media`) and out of `cli` are left
out of the diagram (they are in [architecture-map.json](architecture-map.json)). A dashed box is a unit a production
loads only by its manifest.

<!-- architecture-map:begin (generated by `npx tsx src/cli/architecture-map.ts --write`; do not edit by hand) -->
```mermaid
flowchart LR
  subgraph stage_I["internal Stage 1 (global stages 1 and 2)"]
    integrations_models["integrations/models"]
    engines_story["engines/story"]
    engines_render["engines/render<br/><small>in the browser bundle</small>"]
    engines_character["engines/character<br/><small>in the browser bundle</small>"]
    engines_character_runtime["engines/character/runtime<br/><small>in the browser bundle</small>"]
    engines_cycles["engines/cycles"]
    engines_audio["engines/audio"]
    engines_editing["engines/editing"]
    engines_qc["engines/qc"]
  end
  subgraph stage_II["internal Stage 2 (global stage 3)"]
    core_generation["core/generation"]
    engines_character_system["engines/character/system"]
    engines_character_generation["engines/character/generation<br/><small>Python only, run by Blender</small>"]
  end
  subgraph stage_III["Stage III (global stage 4)"]
    engines_physics["engines/physics<br/><small>production loads its manifest only</small>"]
    engines_deformation["engines/deformation<br/><small>production loads its manifest only</small>"]
    engines_motion["engines/motion<br/><small>production loads its manifest only</small>"]
    engines_character_detail["engines/character-detail<br/><small>production loads its manifest only</small>"]
  end
  subgraph stage_shared["shared infrastructure"]
    core["core<br/><small>in the browser bundle</small>"]
    core_look["core/look<br/><small>in the browser bundle</small>"]
    lib_media["lib/media"]
    pipeline["pipeline"]
    cli["cli"]
  end
  core_look --> core_generation
  engines_audio --> engines_character
  engines_audio --> engines_render
  engines_audio --> integrations_models
  engines_character --> core_generation
  engines_character --> engines_character_runtime
  engines_character --> engines_character_system
  engines_character --> engines_render
  engines_character_detail --> core_generation
  engines_character_detail --> engines_character
  engines_character_detail --> engines_deformation
  engines_character_detail --> engines_motion
  engines_character_detail --> engines_physics
  engines_character_runtime --> engines_character
  engines_character_runtime -. type .-> engines_character_system
  engines_character_runtime --> engines_render
  engines_character_system --> core_generation
  engines_character_system --> engines_character
  engines_cycles --> engines_character
  engines_cycles --> engines_render
  engines_deformation --> core_generation
  engines_editing -. type .-> engines_audio
  engines_motion --> core_generation
  engines_motion --> engines_character
  engines_motion --> engines_physics
  engines_physics --> engines_character
  engines_qc --> engines_audio
  engines_qc --> engines_character
  engines_qc -. type .-> engines_editing
  engines_qc -. type .-> engines_story
  engines_qc --> integrations_models
  engines_render --> core_generation
  engines_render --> engines_character
  engines_render --> engines_character_runtime
  engines_story --> engines_audio
  engines_story --> engines_character
  engines_story --> engines_render
  pipeline --> core_generation
  pipeline --> engines_audio
  pipeline --> engines_character
  pipeline --> engines_character_detail
  pipeline --> engines_cycles
  pipeline --> engines_deformation
  pipeline --> engines_editing
  pipeline --> engines_motion
  pipeline --> engines_physics
  pipeline --> engines_qc
  pipeline --> engines_render
  pipeline --> engines_story
  pipeline --> integrations_models
  classDef validation stroke-dasharray: 5 5
  class engines_physics,engines_deformation,engines_motion,engines_character_detail validation
```
<!-- architecture-map:end -->

What the map shows *(measured: map, `stageDependencies`)*:

- **Stage III depends on both earlier stages and nothing depends on it** except the production run, which loads only
  its manifests (plus the one gated `import()`), and the engines' own command-line tools (`src/cli/physics.ts`,
  `src/cli/deformation.ts`, `src/cli/motion.ts`, the `detail-*` tools), which import the engines and which a
  production does not load: character-detail, motion and physics import
  `engines/character`; character-detail, deformation and motion import `core/generation`. No unit of internal Stage 1
  or internal Stage 2 imports a Stage III unit.
- **Internal Stage 1 and internal Stage 2 depend on each other**, through the character engine: `engines/character`
  imports `engines/character/system` and `core/generation`; `engines/render` imports `core/generation`
  (`src/engines/render/host/render-shot.ts`); `engines/character/runtime` imports `engines/character/system` for types
  only; and `engines/character/system` imports the rig's data files of `engines/character` (`characters`,
  `grip-measure`, `identity`, `interaction`, `posture`). → W10, W17, DF2.
- **The shared base reaches into internal Stage 2 once:** the look library records its components with the artefact
  record (`src/core/look/index.ts` imports `src/core/generation/artifact.ts`). *(read)*
- **Python adds six edges between engine folders** that TypeScript does not show, declared with their reasons in
  `PYTHON_EDGES` (`tests/architecture-production.test.ts`, X18): character generation → cycles, character-detail →
  character generation, deformation → character generation and → cycles, physics → character generation and → cycles.
  Cycles depends on character in TypeScript and character generation on cycles in Python: a cycle across the two
  languages, declared and tested, not removed (W11, DF10). *(read)*
- **Four data formats cross the language boundary** (written by Blender Python, read by TypeScript):
  `fae.character-detail.body-export/1`, `fae.character-detail.head-export/1`, `fae.deformation.rig-export/1`,
  `fae.physics.dressed-poses/1`; `tests/data-formats.test.ts` holds writer and reader to the same id. *(measured: map,
  `dataFormats[].crossesLanguage`)*
- *Judgement:* the direction is right for Stage III (it builds on the character engine and the artefact record, and
  production does not build on it). The two-way dependency between internal Stage 1 and internal Stage 2 is the
  structural debt of the system; it is one engine split (DF2), deferred because it moves about 54 files and their
  validation digests.

## Shared infrastructure and services

| Service | Where | Used by |
|---|---|---|
| spec schema, style tokens, timeline, framing, math | `src/core/schema.ts`, `src/core/style.ts`, `src/core/timeline.ts`, `src/core/framing.ts`, `src/core/math.ts` | every stage |
| blend in time of per-frame solver results | `src/core/key-blend.ts` (`blendKeys`, `keySupport`, `keyTrack`) | the garment fit of a motion (`src/engines/physics/garment/fit.ts`) |
| corrections that change only within a budget over time | `src/core/path-envelope.ts` (`pathEnvelope`) | the default of the deformation engine on a track (`src/engines/deformation/temporal-blend.ts`) |
| how much moves near a point in one step, seen from the point, and how what is near it turns | `src/core/near-motion.ts` (`nearMotion`) | the garment fit of a motion (`src/engines/physics/garment/fit.ts`) |
| paths, configuration and the environment-variable registry | `src/core/paths.ts`, `src/core/config.ts` (`ENV_VARS`) | every stage; `tests/env-registry.test.ts` holds the code's `FAE_*` reads to the registry |
| engine contract and activation | `src/core/engine.ts`, `src/core/run-mode.ts`; the registry `src/pipeline/engines.ts` (`ENGINES`, `activationReport`, `fae engines`) | every engine (ADR-048) |
| canonical hashing | `src/core/canonical.ts` | keys, fingerprints, approvals (ADR-049) |
| logger, atomic records, exit hooks, clock | `src/core/logger.ts`, `src/core/atomic-write.ts`, `src/core/exit-hooks.ts`, `src/core/clock.ts` | the production run and the tools |
| scene contract | `src/core/scene-contract.ts` | the Three.js runtime and the Cycles adapter |
| look library | `src/core/look` | both renderers, QC |
| artefact record | `src/core/generation/artifact.ts`; its index `src/pipeline/artifact-index.ts` | internal Stage 2, the character and render engines of internal Stage 1, the look library, three Stage III engines, the production run and the tools |
| media | `src/lib/media` (ffmpeg, encoding, frame sets, capabilities, colour check, images) | render, audio, editing, QC, Part VI encode |
| directory lock, journal, run state, shot keys | `src/pipeline/dir-lock.ts`, `src/pipeline/journal.ts`, `src/pipeline/state.ts`, `src/pipeline/cache.ts` (`visualShotKey`) | the production run |
| architecture registries | [data-formats.json](data-formats.json), `tests/fixtures/engine-surface.json`, this page's map | the guards (next section) |

*(read: the files named; measured: map, `imports` for "used by")*

## Public interfaces and major contracts

| Contract | Defined in | Versioned as | Held by |
|---|---|---|---|
| the spec | `src/core/schema.ts` (`ProductionSpec`) | `schemaVersion` | the story validator; `npm run fae -- validate <id>` |
| the scene contract | `src/core/scene-contract.ts` | SemVer `contractVersion` | both renderers |
| engine manifests | `src/core/engine.ts`; one `manifest.ts` per engine | SemVer `contract`, `dependsOn` ranges, `activation` | `tests/engine-contracts.test.ts`; `tests/engine-surface.test.ts` (a removed or added name needs a contract bump, W7) |
| data formats | [data-formats.json](data-formats.json) | `fae.<area>[.<name>]/<n>` ids and five convention rows | `tests/data-formats.test.ts` (W6) |
| render backends | `src/pipeline/render-backends/types.ts` (`RenderBackend`, `ShotRenderRequest`) | registry `src/pipeline/render-backends/index.ts` | `tests/render-backends.test.ts` (ADR-046) |
| character production contract | `src/engines/character/production-contract.ts`, `src/pipeline/character-production.ts` | `fae.character.production/1` | `tests/character-production.test.ts` (ADR-045) |
| catalogue and versions | `src/pipeline/catalogue.ts` | `fae.catalogue/1` | `tests/catalogue.test.ts` (ADR-040) |
| delivery | `src/pipeline/deliver.ts`, `src/pipeline/transports` | `fae.delivery/1` | `tests/deliver.test.ts`, `tests/transports.test.ts` (ADR-041) |
| frames, jobs, preflight, render configuration, production plan | `src/lib/media/frames.ts`, `src/pipeline/jobs.ts` (the record written by `src/pipeline/stages/render.ts`), `src/pipeline/preflight.ts`, `src/pipeline/render-config.ts`, `src/pipeline/production-plan.ts` | `fae.frames/2`, `fae.jobs/1`, `fae.preflight/1`, `fae.render-config/1`, `fae.production.plan/1` | `tests/frames.test.ts`, `tests/jobs.test.ts`, `tests/preflight.test.ts`, `tests/render-config.test.ts`, `tests/production-plan.test.ts` (ADR-037, 036, 038, 042, 047) |
| the command line | `src/cli/main.ts` and the command modules of `src/cli/commands` | — | `tests/cli-commands.test.ts` |

*(read: the files named; measured: map, `dataFormats` — 43 ids at this draft, this package's map included)*

## Data and control flows

- **A production.** `fae produce <id>` (or the queue) opens a run under the directory lock and the lifecycle
  (ADR-035) and walks the stages: `validate` (the spec, and engine compatibility), `script-approval`,
  `preflight` (refusals before any frame, ADR-038),
  `bodies` (generated bodies made and measured, then `validate` and `preflight` again on their feet), `runtime` (the bundle, built and hashed), `framing`, `render` (one
  character preparation, the backend plan per shot through the registry, jobs and the scheduler, kept frames;
  ADR-036, 037, 046), `audio`, `captions`, `compose` (the film; encode and validation, ADR-039), `qc` (film and shot
  checks, the character checks of X17), `register` (an immutable catalogue version, ADR-040) and `film-approval`
  (a person). `fae deliver` then packages a version through a transport (`local`, `outbox`, `github-artifact`;
  ADR-041). *(read: `src/pipeline/run-context.ts`, `STAGES`, `src/pipeline/transports/index.ts`:23, the ADRs)*
- **What is cached by what.** A shot's frames by `visualShotKey` (spec content that changes pixels, the bundle hash,
  the quality profile and, for Cycles, the backend record); a run is resumed from its last good shot, a Cycles shot from
  its last good frame. Approvals are bound to hashes, a film approval to the file hash. *(read: `src/pipeline/cache.ts`)*
- **A character for validation.** `character generate <spec>` → `src/pipeline/body-generation.ts` → Blender (role
  `generation`) → `result.json` with a `source.key` → the artefact index. The Stage III engines are exercised by their
  own tools (`src/cli/physics.ts`, `src/cli/deformation.ts`, `src/cli/motion.ts`, the `detail-*` tools), which write
  their own stores under `output/` (`_physics`, `_deformation`, `_motion`, `_detail`; W14, DF5). *(read)*
- **Control.** Within what the code declares, what runs is chosen by data: the committed configuration
  (`config/engines.json`, `config/render.json`), the run-mode switches and the spec's own opt-ins; a protected
  production (ARCHIVE 001–003) refuses every run mode but `disabled`. What the code declares is the manifests'
  activation (ADR-048): whether a production consumes a run-mode engine (`production` in its manifest) and whether a
  feature is on (`PRODUCTION_RENDERERS_DRAW_APPEARANCE`) are constants, so changing either is a code change with a
  version bump (`fae engines` says so for the feature). *(read: ADR-048, `src/pipeline/engines.ts`, `activationReport`;
  measured: map, `engines[].activation`)*

## Critical integration boundaries

| Boundary | What crosses it | What guards it | Open |
|---|---|---|---|
| Node ↔ the browser bundle | the scene, pose and frame requests; frames back | one bundle, its hash in every shot key; `tests/architecture.test.ts` (imports respect the area table) | the rebuild trigger, `runtimeSourceHash` (`src/engines/render/host/runtime-build.ts`:28), hashes every file under `src/engines/character`, internal Stage 2 code and untracked Python caches included, so those rebuild the bundle (X16's observation); the render keys use the bundle hash, which they do not change |
| TypeScript ↔ Blender Python | request and result files; the four cross-language formats; six Python edges | `tests/data-formats.test.ts`, `PYTHON_EDGES` in `tests/architecture-production.test.ts`, the Blender tests that run where Blender is installed | CI has no Blender: the real generation and Cycles steps are local only; W11, W12, W28 |
| production ↔ validation | nothing, by design, but one gated `import()` | manifest activation (ADR-048); the production-closure test with its negative controls; the five production flags `false` (`tests/engine-contracts.test.ts`) | activation of any Stage III engine (ADR-048, "The activation path") |
| run ↔ render backend | `ShotRenderRequest`, capabilities, job needs | `tests/render-backends.test.ts` (a third backend through the unedited stage) | every backend still receives its scene from the Three.js runtime (ADR-046) |
| tracked records ↔ `output/` | `projects/<id>/production.json` (approvals, history) and its catalogue (of a protected production, the approved finals); everything else in `output/`, which does not survive the container | `.gitignore` (`output/`); the catalogue's record locking (ADR-040) | a protected production commits only its approved finals (P6-O2, decided 2026-12-22); its other versions go with `output/` |
| the repository ↔ the outside | delivery packages | the transports' refusals (ADR-041) | the film in a public Actions artifact: BLOCKED (public repository) until the owner decides |

*(read: the tests and ADRs named; judgement: the "Open" column)*

## Architectural changes implemented

Stage III Part VI's changes to the architecture, by decision record. "Added in" is the commit that added the record
*(measured: `git log --diff-filter=A --format=%h -1 -- <adr>`)*; the package merges are mapped in
[README.md](README.md), "Evidence labels".

| Record | Change | Package | Added in |
|---|---|---|---|
| ADR-034 | an optional Jolt solver adapter, opt-in by name; Rapier stays the default | Jolt evaluation (merge `c66c438`) | `2fc8a7a` |
| ADR-035 | production lifecycle: statuses, cancel, interrupt, resume | WP2 | `e591ed3` |
| ADR-036 | job model and in-process scheduler for the render stage | WP5 | `f486c6c` |
| ADR-037 | frame persistence: keep, resume and encode shot frames | WP4 | `344eb5f` |
| ADR-038 | preflight before rendering, disk estimates | WP3 | `0a15267` |
| ADR-039 | encode presets, video validation, provenance, the audio boundary | WP6 | `7084a0b` |
| ADR-040 | output catalogue, immutable versions, record locking | WP7 | `3946ce8` |
| ADR-041 | delivery transports | WP10 (merge `e6789af`) | `364ff80` |
| ADR-042 | quality modes, downgrades, the render configuration, MP4 metadata | WP9 (merge `95670ca`) | `7c2a3fa` |
| ADR-043 | resources and retention | WP8 | `f8edd21` |
| ADR-044 | pipeline seams: stage and command modules, locked atomic records | WP1 | `64738b0` |
| ADR-045 | character production contract | X2 (merge `a66d7da`) | `2a5b5bf` |
| ADR-046 | render-backend interface and registry | X16 (merge `c59ebb8`) | `5351702` |
| ADR-047 | derived scenes and explicit shots | X5 (the A1 integration) | `a03ef08` |
| ADR-048 | one engine activation mechanism for every engine | X7 (merge `b7bfbb7`) | `a88d140` |
| ADR-049 | one canonical hashing module in core | X8 (merge `6b1130f`) | `fca459f` |
| ADR-050 | locomotion 2.0.0: one contact-space plan for every renderer, the foot-contact check, the production pin | P0 locomotion | `ca1e573` |
| ADR-051 | the deformation engine's default skin correction: hip, shoulder, thumb and contacts, never the head (validation only) | close-out (merge `b707510`) | `c1f386e` |
| ADR-052 | on a track the skin correction changes only within a budget of the skin's motion (validation only) | close-out (merge `b707510`) | `facad86` |

Changes without a decision record of their own: generator reuse keyed by its sources (X9, W12); the shot-to-shot
continuity check (X12); the character plan from production data, validation mode (X13); the stage reviews and the
weakness register (X15); one character preparation per run with its preflight and QC checks (X17, W25, W32); the
architecture guards and the preflight boundary repair (X18: the production closure, pipeline roles, Python edges,
engine surfaces, the data-format and environment registries; W3, W4, W6, W7, W8, W11); this overview with its generated
map (X20). Each is one merge commit on the integration branch ([README.md](README.md), "Evidence labels").

## Remaining technical debt

The register is the list; at this draft, by status *(read: [CROSS_STAGE_WEAKNESSES.md](CROSS_STAGE_WEAKNESSES.md),
"Summary")*:

- **Deferred on purpose, each with its reason, risk and remaining work** (DF1–DF10): what is left of the four motion
  generations after locomotion 2.0.0 (upper body, IK, grasp: W13, DF1), the split of the character engine (W10, W17, DF2), the harness move out of `src/pipeline` (W4, DF3), one
  verdict vocabulary (W9, DF4), Stage III results in the artefact record (W14, DF5), shared vector helpers (W15, DF6),
  the command-line seam (W16, DF8), scene contract 2.0 (DF9), a shared Python package (W11, DF10). Type-aware linting
  (DF7) is done for unhandled promises, by a test and without a linter (`1a6d38f`).
- **Open at the head, with an owner:** the story validator's `@prop` targets (W26) and the Cycles frame and MP4 sizes of
  the cost table, which are those of the Blender before the production one and marked so (W33). The close-out fixed the
  reuse of generated bodies and the caches after it (W12, W20–W23), the keys that depended on the output directory (W24),
  the non-strict new content keys (W19), the QC report's absolute film path (W27, `7eeffe6`) and the regions the reference
  check skipped (W29, `bd2e375`). The stop stages listed twice (W18) were fixed by the Part VI
  clean-up (`6bf30c5`). Documents that contradict the code (W30) were open at this draft; the register marks
  W30, and the environment registry (W8), FIXED since 2026-12-20, after the WP11 merge (`2392be8`).
- **Open findings that are defects, not architecture** (CF1–CF16). Fixed since, in engines that no production uses:
  the H1 temporal instability of the default deformation stack (CF1) in deformation engine 0.7.0, on the three tracks
  of its rule; C5's garment checks (CF2) in the garment engine of physics engine 0.3.0; and in character detail engine
  0.4.0 the hair that did not rest under a helmet or a hood (CF3), the step of the hair when a hood goes down (CF4;
  the hood itself stays a container, not a garment) and the jump at the lowest row of a radial surface (CF6).

## Known risks and unresolved dependencies

- **Owner decisions** (recorded under these ids by WP11): P6-O1, GPL encoders used as separate executables and HEVC
  (refused until decided; ADR-039, ADR-042); P6-O3, the default frame retention for final quality (the WP11 activation
  value; ADR-037 describes the retention modes, `frames.retain` in `config/render.json`). P6-O2, the committed catalogue
  of a protected production, was taken on 2026-12-22 as recommended (ADR-040).
- **Public repository:** a film in the `delivery` job's Actions artifact is BLOCKED (public repository) until the
  owner decides; only the manifest and the QC report are uploaded (ADR-041).
- **H1:** the default corrective stack passes the temporal criterion on the three tracks of its rule since deformation
  engine 0.7.0 (CF1), which says nothing about other motions: on the one other motion measured one clause misses by
  0.006 %, the tracks of motion engine 0.4.0 are not measured, and contact between two frames is not solved. The
  deformation engine stays validation only, and so does everything that would draw its output.
- **No GPU and four shared CPUs:** a final-quality Cycles film is hours; equivalence evidence is taken at draft quality
  and carried to the other tiers by the bundle hash and the shot keys (CROSS_STAGE_ACCEPTANCE.md, E2 and E3).
- **CI has no Blender:** generation, Cycles and the Blender validation run locally only; CI runs their pure parts.
- **Unresolved dependencies between stages:** activation of any Stage III engine needs its results in the artefact
  record (DF5), the Python boundary (declared now, W11) and one motion source (DF1); production appearance needs a look
  approval per fingerprint and stays off.
- *Judgement:* the highest architectural risk of the draft, a stale generated body used by a production without notice
  (W12, W23), is closed: the reuse rule and every key after it cover the generator's sources and asset files.

## Recommended future improvements

In order (the register's deferred items, with what each needs first):

1. One source for the upper body, the IK and the grasp of both renderers and validation (DF1; the walk has one since
   ADR-050), behind visual acceptance.
2. Split the character engine into the runtime rig and the character system (DF2), on a quiet tree, with the digests
   re-pinned once.
3. Move the validation harnesses out of `src/pipeline` (DF3); the closure test already guarantees the boundary.
4. A mapping layer for the verdict and severity vocabularies (DF4) once a cross-engine report consumes them.
5. Stage III results in the shared artefact record (DF5), as the first step of any activation.
6. Shared vector helpers for new code (DF6); a type-aware linter only when a second rule is wanted (DF7).
7. Finish the command-line seam (DF8), one command per change.
8. Scene contract 2.0 in physical units (DF9), when a second consumer needs it.
9. A shared Python package for the Blender helpers (DF10), together with a Cycles adapter bump that re-keys anyway.
