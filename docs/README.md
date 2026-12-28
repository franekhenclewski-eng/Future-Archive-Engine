# Documentation map

Where each document is and what it is for. Nothing here moves a file: the map indexes the documents where they are.
Every tracked Markdown file under `docs/` must be reachable from the repository README through links
(`tests/docs.test.ts` fails otherwise), so a new document is linked from this page or from its folder's README in the
same commit.

## Start here

| Document | What it is for |
|---|---|
| [../README.md](../README.md) | what FAE is, quick start, commands, honest status |
| [../CLAUDE.md](../CLAUDE.md) | working rules for Claude Code sessions |
| [ARCHITECTURE.md](ARCHITECTURE.md) | modules, data flow, determinism, caching, engine boundaries |
| [DEVELOPMENT.md](DEVELOPMENT.md) | standards, the workflow for a change, branches and worktrees, integrating into `main`, releases |
| [TESTING.md](TESTING.md) | verification levels, commands, what each test file covers |
| [HOWTO.md](HOWTO.md) | step-by-step recipes (new film, change a line, fix a dark shot, recorded VO, local LLM, retitle) |
| [CONFIGURATION.md](CONFIGURATION.md) | `FAE_*` environment variables and configuration files |
| [TECH_STACK.md](TECH_STACK.md), [DEPENDENCIES.md](DEPENDENCIES.md) | technology choices and why; dependency licences |
| [../CHANGELOG.md](../CHANGELOG.md) | release notes (each engine also keeps its own changelog, see [Engines](#engines)) |

## Creative and look reference

| Document | What it is for |
|---|---|
| [VISUAL_BIBLE.md](VISUAL_BIBLE.md) | the look of Future Archive (tokens live in `src/core/style.ts`) |
| [STORY_RULES.md](STORY_RULES.md) | how a Future Archive short is written |
| [CAMERA.md](CAMERA.md) | camera system: lenses, moves, profiles, composition presets |
| [LIGHTING.md](LIGHTING.md) | lighting model and cinematic light rigs |
| [LOOK_LIBRARY.md](LOOK_LIBRARY.md) | reusable, versioned rendering components (`look` in the spec) |
| [MATERIALS.md](MATERIALS.md), [ATMOSPHERE.md](ATMOSPHERE.md) | PBR material presets; atmosphere profiles |
| [COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md) | how colour travels from a material to the delivered file |
| [RENDERER_COMPATIBILITY.md](RENDERER_COMPATIBILITY.md) | what each look component does in Three.js and in Cycles |
| [AUDIO.md](AUDIO.md) | sounds, acoustics, music cues, narration providers and models |
| [TABLET_GRIP.md](TABLET_GRIP.md), [FOOT_CONTACT.md](FOOT_CONTACT.md) | the tablet grip contract; locomotion, foot-contact limits and metrics, the QC check, how the walk slid before |

## Rendering, QC and performance

| Document | What it is for |
|---|---|
| [RENDERING.md](RENDERING.md) | render pipeline, quality profiles, measured cost, GPU limits |
| [QUALITY_PROFILES.md](QUALITY_PROFILES.md) | the four versioned quality tiers per renderer |
| [HYBRID_ARCHITECTURE.md](HYBRID_ARCHITECTURE.md) | Three.js primary, Cycles per shot: contracts, adapters, caches |
| [BLENDER_ENVIRONMENT.md](BLENDER_ENVIRONMENT.md) | pinned Blender versions and their roles |
| [TEMPORAL_QUALITY.md](TEMPORAL_QUALITY.md) | Cycles sampling and denoising on moving sequences |
| [SHOT_QC.md](SHOT_QC.md) | per-shot frame and sequence QC, finding classes, human review |
| [ACCEPTANCE_GATE.md](ACCEPTANCE_GATE.md) | the visual quality acceptance gate A–J: evidence and status |
| [REFERENCE_LIBRARY.md](REFERENCE_LIBRARY.md), [REFERENCE_SCENES.md](REFERENCE_SCENES.md) | master reference scenes; the look suite's measured results |
| [RENDER_BASELINE.md](RENDER_BASELINE.md), [BENCHMARKING.md](BENCHMARKING.md) | reference scene suite timings and memory; how benchmarks are run and compared |
| [PERFORMANCE.md](PERFORMANCE.md) | where the time goes, measured |
| [ASSET_STRATEGY.md](ASSET_STRATEGY.md) | what lives in git and what does not; image size rule |
| [ARTIFACT_INDEX.md](ARTIFACT_INDEX.md) | the persistent artefact index and appearance fingerprints |

## Engines

One document per engine, named by the engine id in its manifest (the manifest's `docs` field points to it; the
architecture test checks that). Each engine document keeps the engine's changelog in its "Changelog" section.

| Engine | Document | Manifest | Required |
|---|---|---|---|
| audio | [engines/audio.md](engines/audio.md) | `src/engines/audio/manifest.ts` | yes |
| character | [engines/character.md](engines/character.md) | `src/engines/character/manifest.ts` | yes |
| editing | [engines/editing.md](engines/editing.md) | `src/engines/editing/manifest.ts` | yes |
| qc | [engines/qc.md](engines/qc.md) | `src/engines/qc/manifest.ts` | yes |
| render | [engines/render.md](engines/render.md) | `src/engines/render/manifest.ts` | yes |
| story | [engines/story.md](engines/story.md) | `src/engines/story/manifest.ts` | yes |
| character-detail | [engines/character-detail.md](engines/character-detail.md) | `src/engines/character-detail/manifest.ts` | no (opt-in, validation only) |
| cycles | [engines/cycles.md](engines/cycles.md) | `src/engines/cycles/manifest.ts` | no (experimental backend) |
| deformation | [engines/deformation.md](engines/deformation.md) | `src/engines/deformation/manifest.ts` | no (opt-in) |
| motion | [engines/motion.md](engines/motion.md) | `src/engines/motion/manifest.ts` | no (validation only) |
| physics | [engines/physics.md](engines/physics.md) | `src/engines/physics/manifest.ts` | no (opt-in) |
| models | [engines/models.md](engines/models.md) | `src/integrations/models/manifest.ts` | no (local speech models) |

`npm run fae -- engines` prints the current versions and the compatibility check.

## Domain folders

Each folder has a README that lists its documents.

| Folder | Contents |
|---|---|
| [character-system/](character-system/README.md) | internal Stage 2 (global stage 3): the universal human character system, Parts I–V, acceptance checklist |
| [character-visual/](character-visual/README.md) | documents 01–09: the character diagnosis, the Blender proof of concept, the hybrid backend and the shared identity models (history and design records) |
| [physics/](physics/README.md) | Stage III Parts I–II (global stage 4): physics engine, garment–body contact, ADR-001–014; Stage III Part VI: the optional Jolt solver adapter, [ADR-034](physics/adr/ADR-034-jolt-adoption.md) |
| [deformation/](deformation/README.md) | Stage III Parts III–VI: deformation engine, ADR-015–028, ADR-051 and ADR-052 |
| [motion/](motion/README.md) | Stage III Part IV: motion engine, interaction and grasp |
| [character-detail/](character-detail/README.md) | Stage III Part V: face, eyes, mouth, hair, ADR-029–033, carryover register |
| [production/](production/README.md) | Stage III Part VI (global stage 4): production integration, its records and [ADR-035–049](production/adr/README.md) (see [Production integration](#production-integration-stage-iii-part-vi)) |
| [architecture/](architecture/README.md) | the architecture reviews of the internal stages, the cross-stage weaknesses and acceptance, the generated architecture map |
| [engine-evaluation/](engine-evaluation/README.md) | internal Stage 1 (global stages 1 and 2): rendering engine evaluation, internal Stage 1 review and decisions, Part 4 decisions |
| [resources/](resources/RESOURCE_REGISTRY.md) | the global resource registry, cross-stage dependencies, technology audit |
| [security/](security/PUBLIC_REPOSITORY_SECURITY.md) | public-repository audit, safeguards, owner actions |

Shared generation architecture (internal Stage 2 Part III):
[UNIVERSAL_GENERATION_ARCHITECTURE.md](UNIVERSAL_GENERATION_ARCHITECTURE.md),
[GENERATION_INTEGRITY_ADAPTATION.md](GENERATION_INTEGRITY_ADAPTATION.md).

## Production integration (Stage III Part VI)

Stage III Part VI (global stage 4) keeps its documents in [production/](production/README.md) and its decision
records in [production/adr/](production/adr/README.md) (ADR-035 to ADR-050, also in the register below).

| Document | What it is for |
|---|---|
| [production/README.md](production/README.md) | the index of Part VI: its documents, decision records, images and open owner decisions |
| [production/CHARACTER_PIPELINE.md](production/CHARACTER_PIPELINE.md) | the character production contract and the unified character preparation (X2, ADR-045) |
| [production/SCENES_AND_SHOTS.md](production/SCENES_AND_SHOTS.md) | the production plan: derived scenes, explicit shots (X5, ADR-047) |
| [production/CONTINUITY.md](production/CONTINUITY.md) | continuity across shots: invariants and listed changes (X12) |
| [production/VISUAL_QC.md](production/VISUAL_QC.md) | visual QC coverage, camera continuity, transparency and the evidence register (X6) |
| [production/RENDERERS.md](production/RENDERERS.md) | the renderer record: Three.js and Cycles on Blender 5.0.1 (X14) |
| [production/RENDERER_COMPARISON.md](production/RENDERER_COMPARISON.md) | the renderer comparison suite (X3) |
| [production/BLENDER_VALIDATION.md](production/BLENDER_VALIDATION.md) | Blender-dependent validation at the head: C10 and the gated tests (X4) |
| [production/CHARACTER_CARRYOVER.md](production/CHARACTER_CARRYOVER.md) | the Part V carryover items measured again at the Part VI head (X10) |
| [production/SCENARIO_H.md](production/SCENARIO_H.md) | scenario H: a film retrieved and played by the person it is delivered to (ADR-041) |
| [production/SCENARIOS.md](production/SCENARIOS.md) | scenarios A–F: the evidence runs R0–R4 on scratch copies of seven testbeds, with verdicts, numbers, six sheets and handovers (X19) |
| [production/evidence/part6-visual-evidence.json](production/evidence/part6-visual-evidence.json) | the visual evidence register of Part VI: every committed sheet with its finding and verdict, agent inspection only (X6 format, X19 entries); `npx tsx src/cli/visual-evidence.ts check docs/production/evidence/part6-visual-evidence.json` checks it |

## Decisions

### ADR register

ADR numbers are global across folders. Reserve a number here in the same commit as the first draft of its ADR;
never renumber, reuse or move an accepted ADR. A reserved ADR is named in plain text until its file exists.

| ADR | Domain | Where | Status |
|---|---|---|---|
| ADR-001 – ADR-014 | physics (Stage III Parts I–II) | [physics/adr/README.md](physics/adr/README.md) | written |
| ADR-015 – ADR-028 | deformation (Stage III Parts III–V) | [deformation/adr/README.md](deformation/adr/README.md) | written |
| ADR-029 – ADR-033 | character detail (Stage III Part V) | [character-detail/adr/README.md](character-detail/adr/README.md) | written |
| ADR-034 | Jolt Physics adoption: an optional, opt-in second solver; Rapier stays the default (Stage III Part VI) | [physics/adr/ADR-034-jolt-adoption.md](physics/adr/ADR-034-jolt-adoption.md) | written |
| ADR-035 | Production lifecycle, run state machine and completion evidence (Stage III Part VI, work package 2) | [production/adr/ADR-035-production-lifecycle.md](production/adr/ADR-035-production-lifecycle.md) | written (accepted, draft) |
| ADR-036 | Job model and in-process render scheduler (Stage III Part VI, work package 5) | [production/adr/ADR-036-job-model.md](production/adr/ADR-036-job-model.md) | written (accepted, draft) |
| ADR-037 | Frame persistence, frame manifests v2, resume compatibility keys and the PNG intermediate (Stage III Part VI, work package 4) | [production/adr/ADR-037-frame-persistence.md](production/adr/ADR-037-frame-persistence.md) | written (accepted, draft) |
| ADR-038 | Pre-render preflight and disk estimates (Stage III Part VI, work package 3) | [production/adr/ADR-038-preflight.md](production/adr/ADR-038-preflight.md) | written (accepted, draft) |
| ADR-039 | Encode presets, video validation, encoder provenance, licence position and the audio boundary (Stage III Part VI, work package 6) | [production/adr/ADR-039-encode-validate-audio.md](production/adr/ADR-039-encode-validate-audio.md) | written (accepted, draft) |
| ADR-040 | Output catalogue, immutable versions, record locking and output layout (Stage III Part VI, work package 7) | [production/adr/ADR-040-output-catalogue.md](production/adr/ADR-040-output-catalogue.md) | written (accepted, draft) |
| ADR-041 | Delivery by catalogue version, delivery transports and retrieval verification (Stage III Part VI, work package 10) | [production/adr/ADR-041-delivery-transports.md](production/adr/ADR-041-delivery-transports.md) | written (accepted, draft) |
| ADR-042 | Quality modes, downgrades, the render-configuration snapshot and MP4 metadata (Stage III Part VI, work package 9) | [production/adr/ADR-042-quality-downgrades-metadata.md](production/adr/ADR-042-quality-downgrades-metadata.md) | written (accepted, draft) |
| ADR-043 | Resources and retention: disk admission, resident memory, cleanup, render report (Stage III Part VI, work package 8) | [production/adr/ADR-043-resources-retention.md](production/adr/ADR-043-resources-retention.md) | written (accepted, draft) |
| ADR-044 | Pipeline seams: stage modules, CLI command modules and atomic record writes (Stage III Part VI, work package 1) | [production/adr/ADR-044-pipeline-seams.md](production/adr/ADR-044-pipeline-seams.md) | written (accepted, draft) |
| ADR-045 | Character production contract and unified character preparation (Stage III Part VI, package X2) | [production/adr/ADR-045-character-production-contract.md](production/adr/ADR-045-character-production-contract.md) | written (accepted, draft) |
| ADR-046 | Render-backend interface: one registry for the render stage, the job planner, the shot renderer and backend QC (Stage III Part VI, package X16) | [production/adr/ADR-046-render-backend-interface.md](production/adr/ADR-046-render-backend-interface.md) | written (accepted, draft) |
| ADR-047 | Scenes are derived, shots are explicit: the production plan (Stage III Part VI, package X5) | [production/adr/ADR-047-derived-scenes-explicit-shots.md](production/adr/ADR-047-derived-scenes-explicit-shots.md) | written (accepted, draft) |
| ADR-048 | Engine activation: one run-mode resolver, and every manifest says how its engine is switched (Stage III Part VI, package X7) | [production/adr/ADR-048-engine-activation.md](production/adr/ADR-048-engine-activation.md) | written (accepted, draft) |
| ADR-049 | One canonical hashing module in core (Stage III Part VI, package X8) | [production/adr/ADR-049-canonical-hashing.md](production/adr/ADR-049-canonical-hashing.md) | written (accepted, draft) |
| ADR-050 | Locomotion 2.0.0: one contact-space plan for every renderer (Stage III Part VI, P0 locomotion) | [production/adr/ADR-050-locomotion-plan.md](production/adr/ADR-050-locomotion-plan.md) | written (accepted); the unpinning of ARCHIVE 001–003 follows in the locomotion extension |
| ADR-051 – ADR-052 | deformation: the default skin correction, and a correction that changes only within a budget of the skin's motion (Stage III Part VI close-out) | [deformation/adr/README.md](deformation/adr/README.md) | written (accepted, engine only) |

The next free number is ADR-053.

### Decision series

Several series reuse the same short labels (D1, O1, …). Outside its own document, cite a decision with its series
prefix (for example "S1-D1" or "internal Stage 1 decision D1"); a bare D or O number is ambiguous.

| Prefix | Series | Record |
|---|---|---|
| S1-D1 … S1-D6 | internal Stage 1 acceptance decisions (2026-12-06) | [engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md) |
| P4-A … P4-F | Part 4 options A–F (internal Stage 1) | [engine-evaluation/PART4_DECISIONS.md](engine-evaluation/PART4_DECISIONS.md) |
| S2-D1 … S2-D8 | internal Stage 2 owner decisions, carried out as recommended | [character-system/STAGE2_ACCEPTANCE_CHECKLIST.md](character-system/STAGE2_ACCEPTANCE_CHECKLIST.md#decisions) |
| S2P3-O1 … S2P3-O4 | internal Stage 2 Part III owner questions | [character-system/STAGE2_PART3_ROADMAP.md](character-system/STAGE2_PART3_ROADMAP.md) |
| S2-O5 | skinning across renderers (internal Stage 2 Part IV) | [character-system/SKINNING_STRATEGY_O5.md](character-system/SKINNING_STRATEGY_O5.md) |
| P6-O1 … P6-O3 | Stage III Part VI owner decisions: GPL encoders and HEVC (P6-O1, open (owner)); derived files, tags and a committed catalogue for the protected productions (P6-O2, taken 2026-12-22 by the session under the owner's instruction); the default frame retention at final quality (P6-O3, open (owner)) | [engine-evaluation/PART6_DECISIONS.md](engine-evaluation/PART6_DECISIONS.md); [production/README.md](production/README.md#open-owner-decisions) |
| Security O1 … O8 | public-repository owner actions | [security/PUBLIC_REPOSITORY_SECURITY.md](security/PUBLIC_REPOSITORY_SECURITY.md#owner-actions) |

Numbered work items and criteria keep their own documents: S3-1 … S3-9 in
[character-system/STAGE3_DEPENDENCIES.md](character-system/STAGE3_DEPENDENCIES.md), the gate A–J in
[ACCEPTANCE_GATE.md](ACCEPTANCE_GATE.md), C1–C15 in
[character-system/STAGE2_QUALITY_GATE_STATUS.md](character-system/STAGE2_QUALITY_GATE_STATUS.md).

## Plans and status

| Document | Role |
|---|---|
| [GLOBAL_ROADMAP.md](GLOBAL_ROADMAP.md) | **authoritative**: the nine global stages, their status with evidence, and the mapping to the internal stages |
| [physics/ROADMAP.md](physics/ROADMAP.md) | the detailed plan of internal Stage III, Parts I–VI |
| [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) | **the living list** of open limitations of every engine and the production pipeline |
| [character-detail/CARRYOVER.md](character-detail/CARRYOVER.md) | open items carried into and out of Stage III Part V |
| [ROADMAP.md](ROADMAP.md) | release history v0.1–v0.3 and the release-level backlog (before the nine-stage plan) |
| [CROSS_STAGE_GENERATION_ROADMAP.md](CROSS_STAGE_GENERATION_ROADMAP.md) | generation domains by global stage (until 2026-12-20 in an older stage numbering, mapped in GLOBAL_ROADMAP.md) |

Superseded limitation lists, kept as history: [character-system/KNOWN_LIMITATIONS.md](character-system/KNOWN_LIMITATIONS.md)
(internal Stage 2 Part I), [character-system/PART2_KNOWN_LIMITATIONS.md](character-system/PART2_KNOWN_LIMITATIONS.md),
[character-system/STAGE2_PART3_LIMITATIONS.md](character-system/STAGE2_PART3_LIMITATIONS.md).

## Evidence and history

- Reviews and audits: [engine-evaluation/STAGE1_REVIEW.md](engine-evaluation/STAGE1_REVIEW.md),
  [engine-evaluation/ARCHITECTURE_AUDIT.md](engine-evaluation/ARCHITECTURE_AUDIT.md) (the code base after Parts 1–3,
  measured on 2026-12-06), [physics/STAGE2_HANDOVER_RECONCILIATION.md](physics/STAGE2_HANDOVER_RECONCILIATION.md).
- Architecture across the stages ([architecture/README.md](architecture/README.md)):
  [architecture/FAE_ARCHITECTURE.md](architecture/FAE_ARCHITECTURE.md) (the architecture of FAE as a whole, with the
  generated diagram), [architecture/CROSS_STAGE_WEAKNESSES.md](architecture/CROSS_STAGE_WEAKNESSES.md) (weaknesses,
  deferred and carried findings, with status),
  [architecture/CROSS_STAGE_ACCEPTANCE.md](architecture/CROSS_STAGE_ACCEPTANCE.md) (the cross-stage acceptance
  record), and two files the tests hold to the code:
  [architecture/architecture-map.json](architecture/architecture-map.json) (generated by
  `npx tsx src/cli/architecture-map.ts --write`, checked by `tests/architecture-map.test.ts`) and
  [architecture/data-formats.json](architecture/data-formats.json) (every `fae.*` data format, checked by
  `tests/data-formats.test.ts`).
- Graphify review findings: [reviews/GRAPHIFY_LEDGER.md](reviews/GRAPHIFY_LEDGER.md), every finding of the automated
  pull request reviewer with its classification, evidence and thread, the claims it raises again and again, and the
  findings still open; each review's coverage and its findings' severity; and its "Metrics" section, generated from
  the file (claims by lifecycle state, open and high-risk claims, verified fixes, coverage). Read it before triaging a
  new review: `npm run graphify -- status` prints the open claims and what is recorded for HEAD
  ([DEVELOPMENT.md](DEVELOPMENT.md), "Graphify").
- Acceptance checklists: [character-system/STAGE2_ACCEPTANCE_CHECKLIST.md](character-system/STAGE2_ACCEPTANCE_CHECKLIST.md),
  [physics/PART2_ACCEPTANCE_CHECKLIST.md](physics/PART2_ACCEPTANCE_CHECKLIST.md),
  [deformation/PART3_ACCEPTANCE_CHECKLIST.md](deformation/PART3_ACCEPTANCE_CHECKLIST.md).
- Measurement data written by tools: `docs/benchmarks/history.jsonl` (render benchmark history, appended by the CLIs),
  [physics/benchmarks/README.md](physics/benchmarks/README.md), `docs/deformation/benchmarks/` (JSON).
- Contact and look-dev sheets: small JPEGs next to the document that shows them (size rule in
  [ASSET_STRATEGY.md](ASSET_STRATEGY.md)). The tools that make the look-dev sheets are named in
  [engines/render.md](engines/render.md#look-dev) and [engines/character.md](engines/character.md#look-dev).
- Proof-of-concept and look-dev labs outside `src/`: [../poc/README.md](../poc/README.md).

## Security

- [security/PUBLIC_REPOSITORY_SECURITY.md](security/PUBLIC_REPOSITORY_SECURITY.md): the public-repository audit,
  measures in the repository, owner actions O1–O8, licence options.
- [../SECURITY.md](../SECURITY.md): how to report a vulnerability.
- [../CONTRIBUTING.md](../CONTRIBUTING.md): what is open to outside contributions today.
- [../THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md): third-party material and its licences.

## Naming conventions

- **Topic documents** at the top of `docs/`: `UPPER_SNAKE_CASE.md` (`LIGHTING.md`, `SHOT_QC.md`).
- **Stage or part in the name** when a document belongs to one: a prefix (`STAGE2_…`, `PART2_…`,
  `PART3_ACCEPTANCE_CHECKLIST.md`).
- **Domain folders** in kebab case (`character-detail/`, `character-system/`), each with a `README.md` index.
- **ADRs:** `ADR-NNN-kebab-title.md` in `docs/<domain>/adr/`, listed in that folder's `README.md`, numbered from the
  register above.
- **Engine documents:** `docs/engines/<id>.md`, named by the id in the engine's manifest.
- **Numbered history series:** `NN-kebab-title.md` (the character-visual documents).
- **Images:** small JPEGs next to the document that shows them; at most 300 KiB for new images
  ([ASSET_STRATEGY.md](ASSET_STRATEGY.md)).
- **Paths that do not exist yet** (a planned folder or document) are written as plain text: no link and no
  backticks, because the docs test checks both.
- **Same name, different scope.** These names exist in more than one folder; always give the folder:
  `ARCHITECTURE.md` (top level: the whole engine; `docs/physics/`, `docs/character-system/`: that domain),
  `KNOWN_LIMITATIONS.md` (top level: the living list; `docs/character-system/`: internal Stage 2 Part I, history),
  `MATERIALS.md` (top level: PBR look presets; `docs/physics/`: physical materials),
  `PERFORMANCE.md` (top level, `docs/deformation/`, `docs/character-detail/`),
  `ROADMAP.md` (top level: release history; `docs/physics/`: the Stage III plan),
  `FEATURE_FLAGS.md` (`docs/physics/`, `docs/deformation/`).
