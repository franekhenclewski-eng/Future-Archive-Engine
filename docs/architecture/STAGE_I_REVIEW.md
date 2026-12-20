# Internal Stage 1 review: the foundation

Brief §17.1, "Stage I": internal Stage 1 (global stages 1 and 2). Scope ([README.md](README.md), "Stages"): `src/core`,
`src/lib/media`, `src/integrations/models`, the engines render, story, audio, editing, qc and cycles, the runtime half
of `src/engines/character`, the production run in `src/pipeline` as internal Stage 1 left it, and `src/cli`. Reviewed at
`a776401`. Every statement carries its label: *measured* (a command of [README.md](README.md), M1–M14, or one printed in
the line), *read* (a file and line), or *judgement*. Register rows (W…) are in
[CROSS_STAGE_WEAKNESSES.md](CROSS_STAGE_WEAKNESSES.md).

## Foundational architecture

- A film is a JSON specification (`projects/<id>/project.json`) parsed by one schema, `src/core/schema.ts`
  (`schemaVersion` at `src/core/schema.ts`:405), and every creative choice of a film is in that file. *(read)*
- Four layers: `src/core` (types, style, scene contract, configuration, logging) imports no other area; `src/lib/media`
  imports only core; an engine imports core, `src/lib/media` and the engines its manifest declares; `src/pipeline`
  imports core, `src/lib/media` and every engine; `src/cli` imports anything. The table is enforced by
  `tests/architecture.test.ts`:52, which also requires that other areas reach an engine only through its entry
  (`tests/architecture.test.ts`:90) and forbids runtime import cycles between files (`tests/architecture.test.ts`:114).
  *(read)*
- The picture is drawn by a Three.js runtime bundled for Chromium (`src/engines/render/runtime`, 30 files) and, behind
  a switch, by Blender Cycles through one scene contract (`src/core/scene-contract.ts`:18, version 1.5.0). *(read; file
  count: `git ls-files src/engines/render/runtime | wc -l`, measured)*
- Judgement: the layering is sound and, unusually, tested rather than documented only. Its two weak points are that the
  browser bundle cuts across the engine boundary (W10, W17) and that the Python half of the Cycles adapter has no layer
  rule at all (W11).

## Core system responsibilities

- Internal Stage 1 code at `a776401`: core 33 files / 5,053 lines; `src/lib/media` 7 / 1,981; `src/integrations/models`
  4 / 453; render 40 / 9,017; story 16 / 3,322; audio 15 / 2,349; editing 5 / 516; qc 15 / 4,308; cycles 11 TypeScript
  files / 1,272 lines plus 16 Python files / 5,179 lines; character runtime 15 / 3,921; `src/cli` 45 / 8,525.
  *(measured, M1)*
- Responsibilities by area: story turns the specification into a validated shot plan and narration; render frames and
  draws shots; audio makes narration, ambience, effects and music and mixes them; editing builds captions and the
  composition; qc measures the film; cycles is the second renderer; models fetches local speech models; core holds
  what every area shares; `src/lib/media` holds the ffmpeg and image helpers. *(read: each engine's `manifest.ts`
  description and `docs/engines/`)*
- Judgement: each engine has one job and its name says which. The exceptions are the character engine, which holds both
  the renderer's rig and the internal Stage 2 (global stage 3) character system (W10), and `src/pipeline`, which holds
  both the production run and validation harnesses (W4).

## Internal component organization

- Twelve manifests (eleven engines and one integration) declare id, version, contract version, entry, `dependsOn` and
  activation; `npm run -s fae -- engines` prints them and "compatibility: OK". *(measured, M8)*
- The render engine is three parts: `runtime/` (browser bundle, 30 files), `library/` (the shared catalogue of anchors,
  controls and props the validator and the runtime both read, 3 files) and `host/` (the Node side that builds the
  bundle and drives Chromium, 4 files). *(measured: `git ls-files src/engines/render`)*
- The bundle's source hash covers `src/engines/render/runtime`, `src/engines/render/library`, the whole
  `src/engines/character` folder, `src/core` and `assets/fonts` (`src/engines/render/host/runtime-build.ts`:18). *(read)*
- The command line has two dispatch mechanisms: 13 command modules and 20 inline `case` branches in a 498-line
  `src/cli/main.ts`. *(measured, M12)* → W16.
- Judgement: the organization by engine is consistent; the inner organization of the render runtime (one flat folder
  of 30 files) is the densest part of internal Stage 1 and has no sub-boundaries, which is acceptable for a bundle that
  is re-keyed as a whole.

## Public interfaces and contracts

- Exported names of each internal Stage 1 engine entry: audio 20, character 78 (plus the 155 names of the character
  system namespace), cycles 45, editing 13, qc 125, render 30, story 29, models 18; only the character entry has an
  `export *` line (`export * as characterSystem`). *(measured, M3)*
- Contract versions are checked as ranges between manifests (`checkCompatibility`, `src/core/engine.ts`:154) and by
  `tests/engine-contracts.test.ts`; nothing ties a contract version to the exported names. *(read)* → W7.
- Versioned creative components: look-library components carry `id@version` and a status, and ARCHIVE productions may
  use only stable ones (the validator). *(read: `docs/engine-evaluation/ARCHITECTURE_AUDIT.md`, "What holds", re-read at
  the head: the rule is unchanged)*
- The validator and the runtime share the catalogue (`src/engines/render/library/catalog.ts`), as CLAUDE.md requires.
  One disagreement was found by a real run: `@prop` targets pass validation for every prop while the runtime resolves
  them for two prop builders only. *(read: `src/engines/story/validate.ts`:33, :133)* → W26.
- Configuration: the environment-variable registry `ENV_VARS` (`src/core/config.ts`:143) lists 15 of the 27 names the
  code reads. *(measured, M7)* → W8.

## Data structures and data flows

- A run is twelve stages in a fixed order: validate, script-approval, preflight, runtime, framing, render, audio,
  captions, compose, qc, register, film-approval (`src/pipeline/run-context.ts`:20). *(read)*
- Frames flow once: the runtime writes a shot's frames, the compose stage encodes them with the mixed audio, qc reads the
  encoded film. A shot is reused when its key is unchanged: `visualShotKey` (`src/pipeline/cache.ts`:30) hashes the
  shot's specification, the runtime bundle's hash, the quality and the backend's own key. *(read)*
- Data formats: 35 distinct `fae.<area>.<name>/<n>` ids in TypeScript and 5 in Python, each a private string literal;
  the specification uses `schemaVersion`, the scene contract SemVer. *(measured, M4)* → W6.
- Judgement: the flow is simple and has no redundant copies of frames; the inefficiency found is a rebuild of the
  runtime bundle when internal Stage 2 files change, without a change of the bundle hash that keys shots (W10).

## Dependencies and integration relationships

- Import edges with three or more imports among internal Stage 1 areas (value / type-only): render → core 51/16,
  character → core 20/8, story → core 19/12, qc → core 12/9, cycles → core 10/11, audio → core 8/9, editing → core 3/5,
  `src/lib/media` → core 4/2, models → core 2/1, render → character 4/3, character → render 4/2, story → render 6/0,
  story → character 3/0, render → `src/lib/media` 4/0, audio → `src/lib/media` 4/0, qc → `src/lib/media` 6/0, qc →
  models 3/0, cycles → `src/lib/media` 6/0, cycles → render 3/2; `src/cli` is not in the list (it may import anything).
  *(measured, M2)*
- Render and character import each other and declare each other (`src/engines/render/manifest.ts`:14-15,
  `src/engines/character/manifest.ts`:14-15); the architecture test forbids cycles between files, not between engines.
  *(read)* → W17.
- Python edges: four character generation scripts put the Cycles adapter's folder on `sys.path` while Cycles depends on
  character in TypeScript (`src/engines/cycles/manifest.ts`:15-17). *(measured, M9)* → W11.
- Runtime dependencies: five (`three`, `zod`, `opentype.js`, `kokoro-js`, and the Rapier build Stage III
  (global stage 4) added). *(measured: `node -e 'console.log(Object.keys(require("./package.json").dependencies))'`)*

## Reusability and extensibility

- Shared code that is reused, measured by its users: `readRgb` (`src/lib/media/image.ts`:113) replaced six private
  image readers in Part 4 (Part 3 audit finding 3, below); canonical JSON and hashing are one module since X8
  (`src/core/canonical.ts`). *(read)* → W5 (partial).
- Adding a renderer: the backend name is written 19 times in orchestration modules. *(measured, M13)* → W31.
- Adding an engine: a manifest, an entry, maintenance docs and an `activation` are enough for the compatibility check,
  the import rule and `fae engines` (X7, ADR-048). *(read: `docs/production/adr/ADR-048-engine-activation.md`)*
- Judgement: internal Stage 1 extends well by data (looks, sets, props through the catalogue, structures through the
  story engine) and less well by code (a renderer, a command).

## Error handling and recovery

- Internal Stage 1 engines define no error class of their own (none in render, story, audio, editing, qc or core). The
  pipeline defines 18 classes, `src/lib/media` 3 and cycles 1. *(measured, M5)*
- Retry classification is one class: `PermanentError` (`src/pipeline/cache.ts`:140) marks a failure that is not
  retried; it is tested with `instanceof` in the cache, the scheduler, the runner, the render stage and the queue
  command. *(measured, M5)*
- Logging: one JSON Lines logger (`src/core/logger.ts`); `console` is used only in `src/cli`. *(measured, M14)*
- Recovery of a run (lifecycle, directory lock, frame resume, interruption records) is Part VI work and is reviewed in
  [STAGE_III_REVIEW.md](STAGE_III_REVIEW.md). Blender process control has residual gaps (no abort signal into scene
  builds; a `kill -9` orphans Blender). *(read: the X1 record)* → W28.
- Judgement: engines that are mostly pure functions do not need their own error classes; the classification that
  matters (retry or not) is in one place.

## Testing and validation architecture

- 221 test files at `a776401`; by the source areas they import: core 105, render 38, `src/lib/media` 30, qc 27,
  cycles 25, story 18, cli 13, editing 9, audio 7, models 2. *(measured, M1, M2)*
- Structural tests: the import table and entries (`tests/architecture.test.ts`), the engine contracts and activation
  (`tests/engine-contracts.test.ts`), documentation paths and reachability (`tests/docs.test.ts`), repository hygiene
  (`tests/repo-hygiene.test.ts`). *(read)*
- 34 test files gate some tests on a tool or platform, at 58 call sites: ffmpeg 15, Chromium 5, Blender 5, Python 7,
  MakeHuman assets 4, local exports or cached models 7, operating-system features 15 (grouped by hand, M10). A gated
  test that does not run is reported as skipped. *(measured, M10)*
- The opt-in quick tier is `tests/tiers.json`; the gate is the full `npm run check`. *(read: `tests/tiers.json`)*
- Judgement: the test architecture is the strongest part of internal Stage 1; its blind spot is the Three.js character
  over a whole shot, which no probe measures (CF13).

## Performance and scalability

- Recorded per-frame costs (`config/render-benchmarks.json`, measured 2026-12-04, 4 vCPU, no GPU, Blender 4.5.17,
  Chromium SwiftShader): Three.js draft 0.54 s per frame (ARCHIVE drafts 0.27–0.38 per worker), preview 0.48, final
  3.07; Cycles draft 4.71 s per frame and about 50 s of build per character. *(read)*
- The estimate the preflight, the admission and the render stage use (`src/pipeline/estimate.ts`:56) reads those
  numbers; the production Blender role moved to 5.0.1 on 2026-12-06 (`config/blender.json`, `docs/BLENDER_ENVIRONMENT.md`)
  and the scene-build cache (`docs/PERFORMANCE.md`, "Scene-build cache") changed the build cost after that date; the
  Cycles row was not measured again. *(read)* → W33.
- The full check at `a776401` took 629 s with two vitest workers. *(measured, [README.md](README.md))*
- Nothing was rendered for this review (no film, no Blender run). *(judgement: the brief asks for an architecture
  review; the costs above are the recorded ones with their dates)*
- Judgement: no bottleneck is caused by the architecture; the costs are per-frame rendering on a CPU without a GPU,
  and the render stage already spreads shots over several workers (the preview row of
  `config/render-benchmarks.json` used three) and reuses unchanged ones.

## The Part 3 audit's seven findings, at the head

The audit (`docs/engine-evaluation/ARCHITECTURE_AUDIT.md`, 2026-12-06) listed seven findings. Re-checked:

| # | Finding (audit) | At `a776401` | Evidence |
|---|---|---|---|
| 1 | Two animation systems | open and wider: four generations of locomotion, IK, grasp and foot contact | read, W13 |
| 2 | The costume is rebuilt in every Blender process | done: a scene-build cache keyed by the builder sources, the Blender version and the pinned assets | read: `src/engines/cycles/blender/builder.py`:91, `docs/PERFORMANCE.md` "Scene-build cache" |
| 3 | Image decoding helpers duplicated | done: one `readRgb` | read: `src/lib/media/image.ts`:113 |
| 4 | The ambient model is a per-rig constant | done as an opt-in, as the audit says | read: the audit row |
| 5 | Three.js-only scene elements | measured, kept by design | read: the audit row |
| 6 | The lookref and parity CLIs are large | open (DF8): 360 and 374 lines | measured: `wc -l src/cli/lookref.ts src/cli/parity.ts` |
| 7 | Blender pinned to 4.5.17 | done: roles, production and generation on 5.0.1 | read: `config/blender.json` |

## What holds

- The layer table, the single entry per engine and the absence of file cycles are enforced by a test.
- One specification per film, one scene contract between renderers, versioned creative components.
- One retry classification, one logger, one canonical hashing module.
- Shot reuse keyed by content (specification, runtime bundle hash, quality, backend key).

## Findings

W5 (partial), W6, W7, W8, W9, W10, W11, W13, W16, W17, W26, W27, W28, W30, W31, W33; open defect CF13.

## Not examined, and why

- The visual quality of frames: not an architecture question, and nothing was rendered for this review.
- Audio quality and loudness: covered by QC checks and their own documents; not re-measured.
- The browser runtime's inner design beyond its file list and bundle boundary: it is one bundle, versioned as a whole.
- Completed after `a776401` (X20, re-checked at `7beda4a`): the render-backend interface (X16, merged `c59ebb8`,
  ADR-046) answers "Reusability and extensibility" on adding a renderer: orchestration asks a registry, and W31 is
  FIXED. The rows above keep their `a776401` measurements; the register carries each row's current status. The
  cross-stage overview of brief §17.6, [FAE_ARCHITECTURE.md](FAE_ARCHITECTURE.md), re-states this review on the later
  state.
