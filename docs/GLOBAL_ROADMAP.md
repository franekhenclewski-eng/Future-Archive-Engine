# Global FAE roadmap: nine stages

This is the product roadmap of Future Archive Engine (FAE): nine global stages, in the owner's order. It is the
persistent record asked for in the owner's addendum (§1 and §7A). It keeps the plan readable for later sessions.

Checked on 2026-12-11. Every status below is a fact about the repository on that date, with an evidence path.
**No global stage is accepted.** A stage is "implemented", "partly implemented" or "not started"; nothing more.
On 2026-12-14 the policy section was annotated (marked *Annotation*) and the Stage III Part IV and Part VI
statuses were brought in line with the CHANGELOG and the carryover register; the other statuses were not
re-checked then. On 2026-12-17 the owner's long-term scope for Stage 9 was appended as that stage's last
subsection; no status changed. On 2026-12-20 the stage labels across the repository were aligned with this page
([Writing stage labels](#writing-stage-labels)); no status changed. Later on 2026-12-20 the Stage III Part VI status
(the Part VI row and the global stage 4 section) was brought up to date with packages X17 and X18, merged on the
integration branch; the other statuses were not re-checked then. Later still on 2026-12-20 (work package 11) the same
two places were brought up to date with X14, the X20 draft and the CHANGELOG's work package 11 entry, and now name
Part VI's open owner decisions; the other statuses were not re-checked then.

Related records:

| Record | Contents |
| --- | --- |
| [resources/RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md) | every audited resource, by stage and status (generated from the JSON) |
| [resources/registry.json](resources/registry.json) | the registry data: 183 resources, licences, stages, risks, future integration |
| [resources/CROSS_STAGE_DEPENDENCIES.md](resources/CROSS_STAGE_DEPENDENCIES.md) | which stages share which technologies, adapters, conflicts |
| [resources/GLOBAL_TECHNOLOGY_AUDIT.md](resources/GLOBAL_TECHNOLOGY_AUDIT.md) | the audit report, stage by stage |
| `config/resources.json`, `scripts/fetch-resources.sh` | the 30 downloaded resources, pinned by SHA-256, and how to fetch them again |
| `tests/resources.test.ts` | the rules the registry must keep (status classes, licences, pins, no runtime use) |
| [physics/ROADMAP.md](physics/ROADMAP.md) | the detailed plan of internal Stage III (Parts I–VI), inside global stage 4 |
| [ROADMAP.md](ROADMAP.md) | release history v0.1–v0.3 (before the nine-stage plan) |

## How to read this page

- **Global stage** means one of the nine stages below. **Internal stage** means a label the repository used before
  this plan: internal Stage 1, internal Stage 2 and Stage III. They are different numbering systems. The mapping is
  [below](#mapping-global-stages-and-internal-work), and how the repository writes each label is in
  [Writing stage labels](#writing-stage-labels).
- Stage numbers in this document are global stages: a bare "Stage 4" or "stage 4" on this page is global stage 4.
- **Baseline** means code that exists from the releases v0.1–v0.3 ([ROADMAP.md](ROADMAP.md)). It was built before
  the nine-stage plan. A baseline is not the stage's work; it is what the stage starts from.
- **Registry counts.** A resource can serve several stages, so the per-stage counts add up to more than 183.
  Abbreviations in tables: AA = ALREADY AVAILABLE, DV = DOWNLOADED AND VERIFIED, IC = INSTALLED AND CONFIGURED,
  PF = PREPARED FOR FUTURE INTEGRATION, RE = REQUIRES FURTHER EVALUATION, RL = REJECTED — LICENSE,
  RT = REJECTED — TECHNICAL COMPATIBILITY, NR = NOT REQUIRED.
- **What a registry status means.** DOWNLOADED AND VERIFIED: downloaded, pinned by SHA-256, checked against an
  upstream hash where one is published, and a basic functional check run. It never means integrated. PREPARED FOR
  FUTURE INTEGRATION: licence read, source reachable, size known where it could be measured (3 of the 7); nothing
  was fetched or configured. No resource is INSTALLED AND CONFIGURED.
- **Acceptance criteria.** Where the repository already has a gate, it is named. Where it has none, the criteria
  are marked *proposed*: they follow the addendum's scope and are not approved by the owner.

## Writing stage labels

This page is the only source of the nine global stage numbers. Every tracked file writes stage labels as below;
`tests/stage-numbering.test.ts` checks it. The rules were set on 2026-12-20, when the repository's older labels were
brought in line with this page: until then several documents still used the numbering of the time they were written.

- **A global stage** is written "global stage N" (N from 1 to 9, plural "global stages 3–6"), or with its title from
  the [overview](#overview), exactly as written there: "Stage 4 — Physics & Animation" or "stage 4 (Physics &
  Animation)". A title written next to a global number must be that number's title.
- **Documents numbered globally.** A document whose stage numbers are all global says so near its top, with the
  sentence "Stage numbers in this document are global stages". In that document a bare "Stage N" is global stage N.
  They are this page, [CROSS_STAGE_GENERATION_ROADMAP.md](CROSS_STAGE_GENERATION_ROADMAP.md) and the resource
  records under [resources/](resources/) (the registry data says it in its `$comment`).
- **Internal labels** name the work packages the repository ran before and inside this plan. They keep their own
  numbers, and each one maps to the global stages in the [mapping](#mapping-global-stages-and-internal-work):

  | Internal label | Its parts | Global stage |
  | --- | --- | --- |
  | internal Stage 1 | Parts 1–4; criteria A–J; decisions D1–D6 | 1 (rendering work) and 2 (technology work) |
  | internal Stage 2 | Parts I–V; criteria C1–C15; decisions D1–D8 | 3 |
  | Stage III | Parts I–VI | 4 |

  An internal label with an Arabic number always carries the word "internal", because "Stage 2" alone reads as
  global stage 2. Stage III is written in Roman numerals, which no global stage uses ("internal Stage III" is
  correct too; "global" is never put before it). A file that uses an internal label also names its global stage at
  least once, for example "internal Stage 2 (global stage 3)" or "Stage III (global stage 4)".
- **Not used**, because each reads as another stage: "Stage II" or any Roman number other than III (internal Stage 2
  is written "internal Stage 2"); a global number with an internal Part, such as "Stage 4 Part IV" (write "Stage III
  Part IV"); "internal" with an Arabic 3 (that is Stage III).
- **Quotations stay verbatim.** The title of a brief or a sentence quoted from the owner keeps the label it was given,
  inside double quotes, for example the "Stage 2 Part V — final Stage 2 completion" brief; the file still names the
  global stage.
- **Identifiers keep their names.** File names such as `STAGE2_ACCEPTANCE_CHECKLIST.md`, `STAGE1_DECISIONS.md` and
  `STAGE3_DEPENDENCIES.md`, test files such as `tests/stage2-decisions.test.ts`, code names such as `STAGE1_J` and
  data values such as the visual-quality status `stage3` keep the internal number they were created with: renaming
  them would break links, records and history. The document or code around them says which global stage they
  belong to. Finding IDs (S3-1 to S3-9, C1–C15, P01–P15) are identifiers too.
- The word "stage" for a step of the production pipeline (the render stage, the encode stage) is not a roadmap stage
  and carries no number of this plan.

## Policy

From the addendum, §5, §6, §8 and §10, recorded as written while internal Stage III Part II was under way. These
rules hold for every stage, with the two annotations below.

- **Part II first (§8).** The current task is internal Stage III, Part II. The audit and the downloads must not
  postpone it. Priorities, in order: complete Part II; keep the existing architecture, tests and decisions; run the
  nine-stage audit; prepare free, correctly licensed resources; keep this roadmap and the registry; keep current
  work and future preparation apart. No acceptance criterion is weakened. No decision reserved to the owner is
  changed.
  *Annotation (2026-12-14):* "the current task" refers to the time of the addendum; the status of each Part is in the
  [mapping](#mapping-global-stages-and-internal-work) below. The rest of the rule still holds.
- **No premature integration (§6).** A future stage may be *prepared*: downloads, checksums, isolated installs,
  compatibility checks, manifests, dependency maps, interface notes, small isolated experiments. It is not
  *implemented* early. No unused dependency enters the production runtime because it was downloaded. No future-stage
  system is activated, integrated or made mandatory before its stage. `tests/resources.test.ts` checks that seven
  of the downloaded npm packages are not direct dependencies in `package.json`, that no tracked file under `src/`
  names the cache folder `assets/cache/resources`, and that every pinned resource is marked "not integrated".
- **Licences and money (§5).** No purchases, paid services, usage charges or paid dependencies. No AGPL in
  production components. No non-commercial resource in commercial production. A resource with an unclear licence
  stays out of the production pool.
- **Repository safety (§10).** No merge into main, no force-push, no history rewrite. ARCHIVE 001–003 are not
  modified without the owner's authorisation.
  *Annotation (2026-12-14):* superseded for merges by the owner's standing consent in [CLAUDE.md](../CLAUDE.md)
  ("Owner's standing consent and direction", recorded 2026-12-14): `main` changes through merged pull requests, under
  the "Public repository safeguards" there and in [DEVELOPMENT.md](DEVELOPMENT.md#integrating-into-main). No
  force-push, no history rewrite and the ARCHIVE 001–003 rule still apply.

## Overview

| # | Global stage | Internal work it maps to | Status | AA | DV | PF | RE | RL | RT | NR | Total |
| --- | --- | --- | --- | --: | --: | --: | --: | --: | --: | --: | --: |
| 1 | Visual & Rendering | internal Stage 1 (look library, quality gate) | partly implemented | 10 | 7 | 0 | 6 | 0 | 0 | 0 | 23 |
| 2 | Rendering Engine Evaluation & Technology Selection | internal Stage 1 (Cycles backend, engine evaluation) | partly implemented | 8 | 1 | 0 | 9 | 2 | 2 | 1 | 23 |
| 3 | Character & Anatomy | internal Stage 2 (Parts I–V, decisions D1–D8) | partly implemented | 5 | 2 | 0 | 8 | 7 | 0 | 0 | 22 |
| 4 | Physics & Animation | internal Stage III (Parts I–VI) | partly implemented | 4 | 1 | 2 | 14 | 9 | 3 | 1 | 34 |
| 5 | Assets & Environment | none yet; baseline sets from v0.1–v0.2 | partly implemented (baseline only) | 4 | 6 | 2 | 10 | 4 | 0 | 3 | 29 |
| 6 | Audio & Cinematic Effects | none yet; baseline audio from v0.1–v0.2 | partly implemented (baseline only) | 8 | 4 | 0 | 6 | 6 | 0 | 1 | 25 |
| 7 | Story & Content Generation | none yet; baseline story engine from v0.1–v0.2 | partly implemented (baseline only) | 2 | 6 | 0 | 6 | 6 | 0 | 3 | 23 |
| 8 | Post-Production & Delivery | none yet; baseline edit, QC, delivery from v0.1–v0.3 | partly implemented (baseline only) | 10 | 9 | 3 | 2 | 2 | 0 | 2 | 28 |
| 9 | Production Orchestration & Optimization | none yet; baseline runner, cache, CI from v0.1–v0.3 | partly implemented (baseline only) | 5 | 6 | 0 | 4 | 4 | 1 | 7 | 27 |

All registry totals: 183 resources. AA 36, DV 30, IC 0, PF 7, RE 53, RL 35, RT 6, NR 16
([registry.json](resources/registry.json)). The pinned files of the 30 DOWNLOADED AND VERIFIED resources add up to
1 456 990 756 bytes (about 1.46 GB; the sum of the file sizes in `config/resources.json`). The largest is the
Qwen2.5-1.5B-Instruct GGUF model, 1 117 320 736 bytes. They are fetched into the git-ignored cache
`assets/cache/resources/`, which does not survive a cloud container. None is integrated.

"Baseline only" means: code from the releases exists, and no work defined by this stage has started.

## Mapping: global stages and internal work

The addendum (§2) keeps the internal Stage III Parts I–VI. **They are not global stages.** For example, Stage III
Part III is work inside global stage 4. It is not global stage 3.

### Global stage ↔ internal stages and Parts

| Internal label | What it is | Global stage | Status | Evidence |
| --- | --- | --- | --- | --- |
| Releases v0.1–v0.3 | first productions: runtime, sets, characters and clips, audio, story, edit, QC, pipeline, CI | baselines in 1, 3, 4, 5, 6, 7, 8, 9 | done (release history) | [ROADMAP.md](ROADMAP.md) |
| internal Stage 1, rendering work | look library (Part 2), colour pipeline, reference library, shot QC, acceptance gate A–J (Part 4) | 1 | built; gate A–D partly met, E–I met, J approved by the owner on 2026-12-06 | [ACCEPTANCE_GATE.md](ACCEPTANCE_GATE.md), [LOOK_LIBRARY.md](LOOK_LIBRARY.md) |
| internal Stage 1, technology work | technology evaluation (Parts 1 and 3); Cycles as a second backend; hybrid architecture (Part 4) | 2 | evaluation written; recommendation: keep the hybrid | [engine-evaluation/README.md](engine-evaluation/README.md), [HYBRID_ARCHITECTURE.md](HYBRID_ARCHITECTURE.md) |
| internal Stage 2, Parts I–V, decisions D1–D8 | universal human character system | 3 | not accepted, not frozen; C7, C11, C15 await the owner | [character-system/STAGE2_ACCEPTANCE_CHECKLIST.md](character-system/STAGE2_ACCEPTANCE_CHECKLIST.md) |
| Stage III, Part I | foundational architecture, physics, animation ecosystem, deformation systems, production infrastructure | 4 | done, opt-in | [physics/README.md](physics/README.md) |
| Stage III, Part II | garment–body contact, cloth collision, garment layers, attachments, foot anchoring, opt-in integration | 4 | implemented as opt-in; no C5 check fails after the fit since physics engine 0.3.0 | [physics/benchmarks/garment-regressions.json](physics/benchmarks/garment-regressions.json) |
| Stage III, Part III | body deformation, skinning, correctives, PSD-based deformation | 4 (on global 3's rig) | implemented as an opt-in deformation engine, disabled by default; partial against its acceptance criteria; C10 passes with the engine's positions on the three e2e bodies, the generator's own C10 verdict is unchanged; the two C5 failures it left are fixed in the garment engine since physics engine 0.3.0 | [deformation/README.md](deformation/README.md), [deformation/PART3_ACCEPTANCE_CHECKLIST.md](deformation/PART3_ACCEPTANCE_CHECKLIST.md) |
| Stage III, Part IV | animation–physics blending, temporal integration, dynamic interaction and grasp | 4 | implemented as validation-only engines (motion 0.1.0, deformation 0.2.0), disabled in production; not accepted: H1 fails on animation (passes for the default deformation stack since its engine 0.7.0, on the three tracks of its rule); the reference scenario completed on one of three bodies at the end of Part IV and, since Part V rounds B1 and C2 (cup scenario 1.1.0), completes on all three e2e bodies ([character-detail/CARRYOVER.md](character-detail/CARRYOVER.md)); since the close-out of Part VI (motion engine 0.4.0, cup scenario 1.2.0) in three layouts, its walk and run held against recorded people ([motion/README.md](motion/README.md)) | [deformation/PART3_ACCEPTANCE_CHECKLIST.md](deformation/PART3_ACCEPTANCE_CHECKLIST.md) |
| Stage III, Part V | facial and hair physics, teeth–lip contact, character dynamics; delivered as visibility-aware character detail (face, eyes, mouth, hair, approximate secondary motion) | 4 | implemented as an opt-in, validation-only engine (`character-detail`), not used by production; partial against its acceptance criteria; H1 stayed FAIL for the default deformation stack (it passes since deformation engine 0.7.0 of Part VI, on the three tracks of its rule); later rounds (G–N) fixed the hood-up jump and the hood collar flips and added opt-in face profiles up to `face-eye-oral@1.4.0`; the close-out put the torso into the hair dynamics, brought the hair to rest and removed the jolt spike and the jump at a hood's release (engine 0.4.0); open items in the carryover register | [character-detail/README.md](character-detail/README.md) |
| Stage III, Part VI | production integration, validation, renderer compatibility, performance, final technology evaluation | 4 (touches 1 and 2) | in progress (2026-12-14). In the CHANGELOG's Unreleased section: batch 1 (pipeline defects from the handover audit); work packages 2 to 10 (run lifecycle, preflight, kept frames, jobs, encode and validation, output catalogue, resources and retention, render configuration, delivery by catalogue version); packages X1–X13, X15 and X16 with the Q1 rehearsal; and the Jolt evaluation (2026-12-20): an optional, opt-in second solver, not a production solver ([ADR-034](physics/adr/ADR-034-jolt-adoption.md)). Merged on the integration branch since, and recorded in the CHANGELOG's work package 11 entry: X14 (the renderer record on Blender 5.0.1, [production/RENDERERS.md](production/RENDERERS.md)), X17 (one character preparation per run, with its preflight and QC checks), X18 (architecture guards and the preflight boundary repair) and the X20 draft (the architecture overview, the generated map and the cross-stage acceptance record, [architecture/FAE_ARCHITECTURE.md](architecture/FAE_ARCHITECTURE.md)). The production ADRs of Part VI (ADR-035 to ADR-049) are in the register of [README.md](README.md). Frame persistence is on at every tier since 2026-12-21 (the work package 11 activation, [ADR-037](production/adr/ADR-037-frame-persistence.md)); the other new opt-ins stay off by default. Owner decisions P6-O1 and P6-O3 are open, P6-O2 was taken on 2026-12-22 ([engine-evaluation/PART6_DECISIONS.md](engine-evaluation/PART6_DECISIONS.md)). Open: X19 (the scenario evidence), X20 at the final head (the map regenerated, the acceptance record filled in) and the rest of work package 11 (version 0.17.0 and the close-out; its gates ran and frame persistence is activated). | [physics/ROADMAP.md](physics/ROADMAP.md) |

The criterion J record is an approval of internal Stage 1's human visual review, given before this plan existed.
It is not an acceptance of global stage 1 or 2 against the criteria on this page.

### Global stage ↔ the older numbering of CROSS_STAGE_GENERATION_ROADMAP.md

[CROSS_STAGE_GENERATION_ROADMAP.md](CROSS_STAGE_GENERATION_ROADMAP.md) was written in internal Stage 2 Part III,
before this plan, with its own numbering: its Stages 2–7 were one lower than the global stages; its Stage 1 covered
global 1 and 2, and its "8–9" was global 9. Since 2026-12-20 that file uses global numbers. This table is the key to
its older numbering, which records written before 2026-12-20 still use (CHANGELOG entries, commit messages).
Checked against its ownership table as it was before that date:

| That file's stage before 2026-12-20 | What its table gave the stage | Global stage |
| --- | --- | --- |
| 1 | renderers, look library, Blender environment, lighting contracts; it also called the audio engine, grade, composition, delivery conversion and shot QC "Stage 1" | 1 and 2 (rendering); the audio engine belongs to 6, composition and delivery to 8 |
| 2 | anatomy, body generation, head and face, clothing and hair fitting, character assets, static grasp | 3 |
| 3 | motion, IK, dynamic grasp, cloth and hair dynamics, pose-time collision, correctives, facial animation | 4 |
| 4 | layout-as-data, procedural locations, environment objects and props, lighting from a location | 5 |
| 5 | sound from scene events, sound asset adaptation, particles and other effects | 6 |
| 6 | story-driven selection of characters, wardrobe, props, locations; interaction planning from a script | 7 |
| 7 | post driven by generated metadata, delivery adaptations | 8 |
| 8–9 | orchestration and distribution ("per the brief"; that file says they are not described in the repository) | 9 (distribution also touches 8) |

## Dependencies between stages

Every dependency points to an earlier stage. Rows 3–8 follow the "builds on" column of
[CROSS_STAGE_GENERATION_ROADMAP.md](CROSS_STAGE_GENERATION_ROADMAP.md) (global numbers since 2026-12-20). Rows 2
and 9 are not stated in any source: they follow from the addendum's scope (stage 2 selects a renderer for stage 1's
standard; stage 9 orchestrates the whole pipeline) and are *proposed*. Resource-level dependencies are in
[resources/CROSS_STAGE_DEPENDENCIES.md](resources/CROSS_STAGE_DEPENDENCIES.md).

| Global stage | Needs first | Main input it needs |
| --- | --- | --- |
| 1 | — | — |
| 2 | 1 (*proposed*) | quality standards and reference scenes to benchmark against |
| 3 | 1, 2 | renderers, look library, Blender environment |
| 4 | 3 (and 1, 2 for Part VI) | bodies, rig, sockets, grip solutions, appearance results |
| 5 | 1, 3 | lighting and material contracts; the shared artefact record; prop and interaction-object catalogues |
| 6 | 4, 5 | contact events (4); surface materials and spaces (5); the existing audio engine |
| 7 | 3–6 | registries and records to select from |
| 8 | 1–7 | records of everything upstream (what changed, what to re-render) |
| 9 | 1–8 (*proposed*) | the whole pipeline to orchestrate |

## Stage 1 — Visual & Rendering

- **Objective.** Set the visual foundation and the quality standards of the whole production system.
- **Owns.** Lighting, shading, materials, textures and PBR. Colour management. Camera systems, composition and
  lenses. Rendering quality, stability and reproducibility. Visual presets and look development. Image-quality
  assessment and visual regression testing.
- **Depends on.** Nothing; it is the foundation.
- **Deliverables.** A production renderer. A versioned look library shared by both backends (lighting rigs, PBR
  presets, atmospheres, lens profiles, grades). A colour pipeline to the delivery file. A reference scene library.
  Shot QC and visual regression checks.
- **Acceptance criteria.** The existing gate is internal Stage 1's criteria A–J
  ([ACCEPTANCE_GATE.md](ACCEPTANCE_GATE.md)). *Proposed* in addition for the global scope: a perceptual
  regression check on golden stills per set in CI (listed as open in [ROADMAP.md](ROADMAP.md)); every
  Three.js–Cycles difference closed, or accepted by the owner, per scene.
- **Main risks.** Measured Three.js–Cycles differences (S08 dense media, S10 sky dome, S12 fill;
  [ACCEPTANCE_GATE.md](ACCEPTANCE_GATE.md) A). CPU-only rendering at about 3 s per frame at final quality
  ([ROADMAP.md](ROADMAP.md)). Each Three.js upgrade can change shading and needs a look-dev comparison
  ([DEPENDENCIES.md](DEPENDENCIES.md)).
- **Status: partly implemented.**
  - Three.js runtime: `src/engines/render/`. Look library: `src/core/look/` ([LOOK_LIBRARY.md](LOOK_LIBRARY.md)).
  - Colour pipeline: `src/core/delivery.ts` ([COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md)).
  - Reference library and shot QC: `src/pipeline/reference-library.ts`, `src/engines/qc/shot-qc.ts`
    ([REFERENCE_LIBRARY.md](REFERENCE_LIBRARY.md), [SHOT_QC.md](SHOT_QC.md)).
  - Gate: A–D partly met, E–I met, J approved by the owner for internal Stage 1.
  - Open: the perceptual CI regression above; FLIP is downloaded but not integrated.
- **Internal work.** Internal Stage 1: look library (Part 2), quality gate and reference library (Part 4).
- **Registry resources.** 23: 10 AA, 7 DV, 6 RE. Key: Three.js 0.187.0 (AA, MIT); Blender 5.0.1 with Cycles
  (AA, GPL-3.0-or-later); OpenColorIO (AA, BSD-3-Clause); OpenColorIO-Config-ACES v4.0.0 (DV, BSD-3-Clause); FLIP
  1.7 (DV, BSD-3-Clause); Poly Haven HDRIs (DV, CC0-1.0). See [RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md).

## Stage 2 — Rendering Engine Evaluation & Technology Selection

- **Objective.** Select and validate the rendering technology for FAE's long-term quality, performance and
  extensibility, on evidence. No automatic migration to another renderer.
- **Owns.** Evaluation of Three.js, Blender/Cycles, Unreal Engine 5, NVIDIA Omniverse and RTX, and other
  alternatives. Cross-renderer consistency. Performance, memory, deployment. Licensing and redistribution limits.
  Benchmarking and selection documents.
- **Depends on.** Stage 1 (the quality standard and the reference scenes to compare against).
- **Deliverables.** A written selection with measured benchmarks per candidate, licences read, and a decision
  record. Renderer adapters only where a candidate is selected.
- **Acceptance criteria.** *Proposed.* Every stage-2 candidate in the registry has a decided status with
  evidence. The selection rests on measurements made on this machine, or is marked theoretical. A change of the
  production renderer happens only by the owner's decision, with a parity re-baseline.
- **Main risks.** No GPU on the machine, so GPU renderers cannot be measured. A renderer change means a full
  re-baseline of every published film (registry risk of the WebGPU renderer). The Blender pin 5.0.1 is two feature
  releases behind; moving to the 5.2 LTS line is an open decision (registry, Blender entry).
- **Status: partly implemented.**
  - Evaluation of Three.js, Cycles, Eevee, UE5 and Omniverse, with the recommendation to keep the hybrid (Three.js
    for production, Cycles opt-in per shot); no migration proposed
    ([engine-evaluation/README.md](engine-evaluation/README.md)).
  - Cycles backend: `src/engines/cycles/`; backend choice: `src/pipeline/backends.ts`
    ([HYBRID_ARCHITECTURE.md](HYBRID_ARCHITECTURE.md), [RENDERER_COMPATIBILITY.md](RENDERER_COMPATIBILITY.md)).
  - Open: 9 stage-2 resources are REQUIRES FURTHER EVALUATION (among them the Three.js WebGPU renderer, Mitsuba 3,
    three-gpu-pathtracer, Godot 4, MaterialX, OpenPBR).
- **Internal work.** Internal Stage 1: technology evaluation in Part 1
  ([02-technology-evaluation.md](character-visual/02-technology-evaluation.md)) and Part 3; hybrid architecture
  (Part 4).
- **Registry resources.** 23: 8 AA, 1 DV, 9 RE, 2 RL, 2 RT, 1 NR. Key: Three.js (AA); Blender with Cycles (AA);
  Three.js WebGPURenderer (RE, MIT); Mitsuba 3 (RE, BSD-3-Clause); Unreal Engine 5 (RT: needs a GPU, the container
  has none); NVIDIA Omniverse (RT: needs an RTX GPU, no CPU fallback). See
  [RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md).

## Stage 3 — Character & Anatomy

- **Objective.** A character system for convincing human appearance, anatomy, deformation, clothing and physical
  interaction.
- **Owns.** Body architecture and proportions. Procedural character generation. Skeletons, rigs, skinning and
  deformation. Facial structure and facial animation foundations. Garments. Hair, eyes, teeth. Character materials.
  Character asset interoperability. Character quality validation.
- **Depends on.** Stages 1 and 2 (renderers, look library, Blender environment).
- **Deliverables.** Body generator, appearance (garments, hair, skin, eyes), asset registry and adapters (glTF,
  MPFB), identity and variants, static grasp adaptation, the C1–C15 gate and the visual-quality sheets.
- **Acceptance criteria.** The existing ones: the 33 criteria of
  [character-system/STAGE2_ACCEPTANCE_CHECKLIST.md](character-system/STAGE2_ACCEPTANCE_CHECKLIST.md) and the C1–C15
  gate ([character-system/STAGE2_QUALITY_GATE_STATUS.md](character-system/STAGE2_QUALITY_GATE_STATUS.md)), with no
  limit change. C5 and C10 must pass on the e2e characters (fixes S3-1 to S3-3, inside global stage 4). The owner
  accepts C7, C11 and C15 (decision D4) and declares the internal Stage 2 freeze; today the freeze is only a proposal.
- **Main risks.** C10 fails on all five e2e runs of the generator's own output. Stage III Part III's opt-in
  correctives pass it on the three e2e bodies (Blender's measure, [deformation/C10_DIAGNOSIS.md](deformation/C10_DIAGNOSIS.md)),
  but no production path uses the corrected positions yet (Part VI), so the gate result of the generator is unchanged. C5
  fails on three of five runs in internal Stage 2's gate. C2, C3, C8, C9, C12 and C13 are not measured on generated
  characters; C6 is measured only in the e2e step, not in the gate. Many body and face models carry
  non-commercial, AGPL or vendor terms: 7 of 22 stage-3 resources are REJECTED — LICENSE (for example SMPL, FLAME,
  MetaHuman, MB-Lab).
- **Status: partly implemented.**
  - Character system: `src/engines/character/` (generator, appearance, asset registry, grasp, gate); Blender
    generation scripts in `src/engines/character/generation/blender/`
    ([character-system/README.md](character-system/README.md)).
  - Tests: `tests/character-system.test.ts`, `tests/stage2-decisions.test.ts`, `tests/body-generation.test.ts`.
  - The agent's verdict was "READY WITH DOCUMENTED STAGE 3 DEPENDENCIES"; its "Stage 3" is the stage after internal
    Stage 2, which became Stage III (global stage 4). That is not acceptance. Internal Stage 2 is not accepted and
    not frozen. C7, C11 and C15 are not accepted. Not all gates pass.
  - The generated appearance is off the production path: the production renderers do not draw `cast[].appearance`
    yet (decision D7), and a look needs the owner's approval per fingerprint (D8).
  - Next, before stage 5: the renderers draw the best characters that the library has. The owner gave leave for it on
    2026-12-27 and asked the same day that it start at once, beside the end of stage 4. The plan covers the cast of
    ARCHIVE 001–003, whose looks change only when the owner approves them from pictures
    ([PRODUCTION_APPEARANCE.md](character-system/PRODUCTION_APPEARANCE.md#what-is-not-built-yet)).
- **Internal work.** Internal Stage 2, Parts I–V and decisions D1–D8.
- **Registry resources.** 22: 5 AA, 2 DV, 8 RE, 7 RL. Key: MakeHuman CC0 asset set (AA, CC0-1.0); MPFB 2 (AA,
  GPL-3.0-or-later, comparison provider); Blender Studio Human Base Meshes (RE, CC0-1.0, not re-verified in this
  audit); Rhubarb Lip Sync 1.14.0 (DV, MIT); Khronos glTF-Validator (DV, Apache-2.0); SMPL family (RL,
  non-commercial). See [RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md).

## Stage 4 — Physics & Animation

- **Objective.** Physically credible movement, interaction and simulation through the whole pipeline.
- **Owns.** Rigid bodies. Soft bodies and cloth. Collision detection and response. Human movement and
  biomechanics. Animation systems and blending. Physics–animation integration. Object manipulation and dynamic
  grasping. Equipment attachment. Foot contact, balance, grounding. Facial and hair dynamics. Deterministic,
  reproducible simulation.
- **Depends on.** Stage 3 (bodies, rig, sockets, grip solutions, appearance results). Part VI also needs stages 1
  and 2 (the production renderers).
- **Deliverables, by internal Part.** I: physical foundation (solver adapter, Rapier, physical QC P01–P15, cache,
  determinism). II: garment–body contact, garment layers, equipment attachment, foot anchoring, opt-in pipeline
  modes. III: deformation correctives. IV: animation–physics blending, temporal metrics, arm IK and dynamic grasp.
  V: facial and hair dynamics, teeth–lip contact. VI: production integration, renderer compatibility, performance,
  second-solver evaluation.
- **Acceptance criteria.** Per Part, with thresholds unchanged ([physics/ROADMAP.md](physics/ROADMAP.md)):
  P01–P15 for every simulation ([physics/PHYSICAL_QC.md](physics/PHYSICAL_QC.md)). Part II: the C5 steps of the
  e2e runs and Addendum T cases 3–8, C5 limit 2 % unchanged. Part III: C10 unchanged. Part IV: C14 temporal
  metrics. Every Part stays opt-in until it is validated and the owner approves.
- **Main risks.**
  - Part II's fit is quasi-static: cloth has no inertia. Since Part VI a frame of a motion is placed from the frame
    before it (pose-sequence pop 3.36 mm, `g6-sequence` in [garment.json](physics/benchmarks/garment.json);
    [BODY_GARMENT_COLLISION.md](physics/BODY_GARMENT_COLLISION.md)).
  - Rapier's cross-platform determinism has been checked on one machine only (registry risk).
  - Motion data licences: 7 of the 17 resources for Part IV are REJECTED — LICENSE (for example AMASS, LAFAN1,
    Mixamo).
  - A second solver doubles the validation matrix (registry risk of Jolt). Since Part VI, Jolt is an optional, opt-in
    adapter; Rapier stays the default ([ADR-034](physics/adr/ADR-034-jolt-adoption.md)).
  - No renderer consumes corrected garments yet; that is Part VI.
- **Status: partly implemented.**
  - Physics engine: `src/engines/physics/`, manifest version 0.3.0 (`src/engines/physics/manifest.ts`)
    ([physics/README.md](physics/README.md)).
  - Part I: done, opt-in.
  - Part II: implemented as opt-in. On 5 characters × 7 poses, failing C5 checks go from 27 as exported to 0 after
    the fit (2 until engine 0.3.0) ([garment-regressions.json](physics/benchmarks/garment-regressions.json)). With
    foot anchors, no P check fails on the four e2e bodies ([feet.json](physics/benchmarks/feet.json)).
  - Part III: implemented as an opt-in deformation engine (`src/engines/deformation/`, manifest version 0.1.0),
    disabled by default; production skinning unchanged. With its default correctives C10 passes on the three e2e
    bodies in Blender's own measure (18, 20, 18 → 24 of 24) and on 14 of 16 bodies in the mirror; the Part II gate
    with the corrected body keeps C5 at the same two failures (e2e-02 `sit` layer worse in degree, 2.07 % → 2.90 %),
    measured with garment fit 1.0.0.
    The correction is repeatable but not continuous in the pose (jumps up to 22 mm between nearby poses; criterion H1
    fails, fix handed to Part IV, [deformation/TEMPORAL.md](deformation/TEMPORAL.md)).
    Partial against its acceptance criteria ([deformation/PART3_ACCEPTANCE_CHECKLIST.md](deformation/PART3_ACCEPTANCE_CHECKLIST.md)).
  - Part IV: a validation-only motion engine (`src/engines/motion/`, [motion/README.md](motion/README.md)) and
    deformation engine 0.2.0, still disabled by default. The default correctives have no yes-or-no decisions:
    on 12 interpolated sequences the largest change between neighbouring frames falls 21.98 → 9.95 mm (0.80 mm at
    1/64-frame sampling), but on motion-engine walking tracks it is still up to 25.9 mm and not continuous, so H1
    remains a blocking failure for animation ([deformation/TEMPORAL.md](deformation/TEMPORAL.md) §8, §8.9). C10 in the mirror: 379 of 384 checks (1.0.0
    correctives: 382); in Blender 71 of 72 on the three e2e bodies (1.0.0: 72; e2e-03 `P0` fails by one finger pair). Part II gate with garment fit 1.0.0: C5 e2e-02 `sit` layer 2.42 % (failing, limit 2 %), e2e-03 `reach`
    passes.
  - Part V: the cause of H1 on animation measured (the default contact corrective is continuous but its iterated pair
    search amplifies the skin's motion up to 35×); an experimental volumetric `skin-contact` 3.0.0 is continuous but
    corrects far less (C10 mirror 337 of 384) and is not the default; H1 stayed FAIL for the default stack. A tested
    boundary keeps corrected positions out of the new opt-in `character-detail` engine's input (it reads none; the
    default of that time, `skin-contact` 2.0.0, could move head vertices; 2.1.0, the default since deformation engine
    0.6.0, pins them; [deformation/TEMPORAL.md](deformation/TEMPORAL.md)
    §9 and §10.13, [character-detail/README.md](character-detail/README.md)). Round A wrote an H1 criterion and added
    opt-in `skin-contact` 4.0.0 and `tension-relax` 3.0.0: no stack measured there passes H1 (§10.8). Round C's
    uncommitted attempt passed H1 but left more intersections than the default (§10.11); Round F committed it as
    experimental `skin-contact` 4.1.0, and no committed stack passes H1 and is as effective as the default (§10.12).
    The motion engine's cup scenario 1.1.0 completes on e2e-02 and e2e-03 (docs/motion/README.md).
    Part VI close-out: deformation engine 0.7.0 has a new default stack (shoulder and thumb corrected, head never
    moved; C10 72 of 72 in Blender on the e2e bodies) and passes H1 on the three tracks of its rule: the correction
    changes only within a budget of the motion of the skin near it ([deformation/TEMPORAL.md](deformation/TEMPORAL.md)
    §12). Contact between two frames is not solved. Motion engine 0.4.0: a planted foot keeps its place, the walk and the
    run are held against recorded walkers and runners, and cup scenario 1.2.0 completes in three layouts on all three
    e2e bodies ([motion/README.md](motion/README.md)); validation only, as before.
    Part VI: in progress (2026-12-14). In the CHANGELOG's Unreleased section: batch 1 of pipeline defect fixes, work
    packages 2 to 10 (from the run lifecycle to delivery by catalogue version), packages X1–X13, X15 and X16 with the
    Q1 rehearsal, and the Jolt evaluation (2026-12-20, opt-in; Rapier stays the default). Merged on the integration
    branch since, and recorded in the CHANGELOG's work package 11 entry: X14 (the renderer record on Blender 5.0.1),
    X17 (one character preparation per run), X18 (architecture guards) and the X20 draft (architecture overview,
    generated map, cross-stage acceptance record). Frame persistence is on at every tier since 2026-12-21 (work package
    11's activation, ADR-037); the other new opt-ins stay off by default; owner decisions P6-O1 and P6-O3 are open,
    P6-O2 was taken on 2026-12-22 as recommended
    ([engine-evaluation/PART6_DECISIONS.md](engine-evaluation/PART6_DECISIONS.md)). Open: X19 (scenario evidence), X20
    at the final head, and the rest of work package 11 (version 0.17.0, close-out; its gates ran and frame persistence
    is activated).
  - **Physics is disabled by default.** The garment mode defaults to `disabled`, and production use is refused while
    `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false (`src/engines/physics/garment/modes.ts`). No production stage
    calls the engine.
  - Animation baseline outside the physics engine: procedural clips, IK and locomotion
    (`src/engines/character/runtime/clips.ts`, `src/engines/character/runtime/ik.ts`,
    `src/engines/character/gait/`, `src/engines/character/contact-metrics.ts`).
  - Tests: `tests/physics.test.ts`, `tests/physics-sim.test.ts`, `tests/physics-garment.test.ts`,
    `tests/physics-garment-pipeline.test.ts`, `tests/physics-garment-regressions.test.ts`,
    `tests/physics-equipment.test.ts`, `tests/physics-feet.test.ts`, `tests/deformation-engine.test.ts`,
    `tests/deformation-c10.test.ts`.
- **Internal work.** Internal Stage III, Parts I–VI. Registry entries for physics and animation carry their Part:
  I 5, II 6, III 4, IV 19, V 9, VI 7 resources. Part III includes one stage 3 entry, `blender-human-base-meshes`.
- **Registry resources.** 34: 4 AA, 1 DV, 2 PF, 14 RE, 9 RL, 3 RT, 1 NR. Key: Rapier 0.21.0 (AA, Apache-2.0, the
  default solver); Blender cloth and soft body (AA, GPL-3.0-or-later); Jolt Physics (AA, MIT, optional second
  solver); MuJoCo (RE, Apache-2.0); CMU motion capture database (PF); 100STYLE (PF, CC-BY-4.0). See
  [RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md).

## Stage 5 — Assets & Environment

- **Objective.** The reusable world, objects and environments needed for complete cinematic scenes.
- **Owns.** Procedural and reusable environments. Buildings and interiors. Terrain, landscapes, vegetation.
  Furniture, props, everyday objects. Vehicles and mechanical objects. Environment materials. Asset metadata,
  versioning and dependencies. Geometry optimisation, LOD, streaming. Scene assembly and spatial consistency.
- **Depends on.** Stage 1 (lighting and material contracts) and stage 3 (the shared artefact record, the prop and
  interaction-object catalogues, the asset registry).
- **Deliverables.** Layout-as-data for every set. Procedural locations. An asset import step (inspect, validate,
  optimise, record provenance) that feeds the asset registry. An `environment` record adapter. A licensed asset
  library with a licence file next to each asset.
- **Acceptance criteria.** *Proposed.* Every set is built from versioned layout data. Every imported asset has a
  licence file and provenance and passes format validation ([ASSET_STRATEGY.md](ASSET_STRATEGY.md)). A moved prop
  makes the grips that depend on it stale through the artefact graph. Look-dev stills are compared for each new set.
- **Main risks.** Licences per asset: Objaverse, Sketchfab, Fab/Megascans and Houdini Apprentice are REJECTED —
  LICENSE. Downloads do not survive a cloud container; the cache is git-ignored and must be fetched again. No heavy
  binaries in git ([ASSET_STRATEGY.md](ASSET_STRATEGY.md)). OpenUSD from PyPI and Blender's bundled USD are
  different versions (registry risk).
- **Status: partly implemented (baseline only).**
  - Eight sets: `src/engines/render/runtime/environments/`; modular kit: `src/engines/render/runtime/kit/`;
    catalogue: `src/engines/render/library/catalog.ts`.
  - Layout-as-data exists for the lab-interior console only: `src/engines/render/library/layouts/lab-interior.ts`
    ([08-reusable-environments.md](character-visual/08-reusable-environments.md)).
  - Asset registry and glTF import, for character assets only: `src/engines/character/system/asset-registry.ts`,
    `src/engines/character/system/gltf-import.ts`. Interaction objects:
    `src/engines/character/system/interaction-objects.ts`.
  - Not started: procedural environments, terrain, vegetation, LOD and streaming, environment records.
- **Internal work.** None yet. CROSS_STAGE_GENERATION_ROADMAP.md numbered it 4 before 2026-12-20.
- **Registry resources.** 29: 4 AA, 6 DV, 2 PF, 10 RE, 4 RL, 3 NR. Key: ambientCG (DV, CC0-1.0); Poly Haven HDRIs
  (DV, CC0-1.0); Physically Based database (DV, CC0-1.0); glTF Transform 4.5.1 (DV, MIT); meshoptimizer 1.3.0 (DV,
  MIT); Objaverse (RL). See [RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md).

## Stage 6 — Audio & Cinematic Effects

- **Objective.** A complete sound and cinematic-effects system, integrated with the visual pipeline.
- **Owns.** Dialogue and voice generation. Voice processing and synchronisation. Sound effects and environment
  audio. Foley and object-interaction sounds. Music and scoring. Spatial audio and acoustics. Particles and
  atmospheric effects. Smoke, fire, fog, rain, water. Audio–visual sync. Mixing and mastering.
- **Depends on.** Stage 4 (contact events for foley) and stage 5 (surface materials and spaces). It starts from
  the existing audio engine.
- **Deliverables.** Sound from scene events. An `audio` record adapter, so that a changed shot invalidates its mix
  stems. Optional spatial mix. A fluid and smoke bake step for the Cycles backend. Voice-quality checks.
- **Acceptance criteria.** *Proposed.* Loudness −14 LUFS integrated, ≤ −1 dBTP (README.md). Existing sync and
  narration QC checks pass. Contact sounds match contact events. Effects are deterministic across workers. Scratch
  narration is always labelled scratch.
- **Main risks.** Voice and music model licences: Coqui XTTS v2, F5-TTS, MusicGen and Stable Audio Open are
  REJECTED — LICENSE. Kokoro is a synthetic voice and must be disclosed where platforms require it
  ([ROADMAP.md](ROADMAP.md)). Fluid simulation on a CPU-only machine is slow.
- **Status: partly implemented (baseline only).**
  - Audio engine: `src/engines/audio/` (procedural SFX and music, mixer, narration); voice providers in
    `src/engines/audio/tts/` (Kokoro, recorded takes); ASR check: `src/integrations/models/asr.ts`
    ([AUDIO.md](AUDIO.md)).
  - Particles, dust and atmosphere in the renderer: `src/engines/render/runtime/atmosphere.ts`
    ([ATMOSPHERE.md](ATMOSPHERE.md)).
  - Not started: sound from physics contacts, spatial audio, smoke, fire and water simulation.
- **Internal work.** None yet. CROSS_STAGE_GENERATION_ROADMAP.md numbered it 5 before 2026-12-20.
- **Registry resources.** 25: 8 AA, 4 DV, 6 RE, 6 RL, 1 NR. Key: Kokoro-82M v1.0 ONNX (AA, Apache-2.0); FFmpeg
  (AA); Blender Mantaflow and OpenVDB (AA); MIT KEMAR HRTF (DV); DNSMOS P.835 (DV, CC-BY-4.0 and MIT); MusicGen (RL,
  CC-BY-NC-4.0). See [RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md).

## Stage 7 — Story & Content Generation

- **Objective.** Turn creative intent into coherent, structured, executable cinematic productions.
- **Owns three integrated systems, as one stage.** They are not separate stages (addendum, Stage 7).
  1. **Story Engine:** story development, narrative structure, characters, dialogue, continuity, creative
     consistency.
  2. **Narrative-to-Film Interpretation Engine:** narrative material into scenes, shots, character actions, visual
     language, camera, lighting and cinematic instructions.
  3. **Production Planning Engine:** the interpreted narrative into an executable plan: dependencies, assets,
     simulations, render tasks, quality requirements.
- **Depends on.** Stages 3–6: registries and records to select characters, wardrobe, props, locations and sounds
  from.
- **Deliverables.** The three engines behind one interface, producing a validated production spec and a plan. A
  selection layer that proposes characters and wardrobe from the registry; its output is reviewed by the owner and
  never auto-approved ([CROSS_STAGE_GENERATION_ROADMAP.md](CROSS_STAGE_GENERATION_ROADMAP.md)).
- **Acceptance criteria.** *Proposed.* Every output validates against the spec schema and passes the story
  validator and critique. Continuity is checked. Every generated script or plan is reviewed by the owner. Only local
  or self-hostable models; no paid API.
- **Main risks.** Model and corpus licences: Qwen2.5-3B, Gemma 3, Llama 3.2, Wikipedia text, screenplay corpora and
  Kitsu are REJECTED — LICENSE. Inference on CPU is slow (Qwen2.5-1.5B: 15.8 tokens/s generation on 4 threads).
  In its first check that model did not follow a format instruction (registry). Generated text must pass the same
  validators as hand-written specs.
- **Status: partly implemented (baseline only).**
  - Story Engine: rule-based, with nine structures, five worlds, critique and concept scoring:
    `src/engines/story/` ([STORY_RULES.md](STORY_RULES.md)). A local-only LLM refinement adapter exists
    (`src/engines/story/llm.ts`). No model is wired to it: llama.cpp and Qwen2.5-1.5B-Instruct are downloaded and
    verified in the cache, not integrated.
  - Interpretation Engine: the composer writes a draft spec from structure × world for a seed
    (`src/engines/story/composer.ts`). It does not interpret free narrative text.
  - Production Planning Engine: not started. The runner derives stages and shots from the spec
    (`src/pipeline/runner.ts`); `src/pipeline/estimate.ts` estimates render cost.
- **Internal work.** None yet. CROSS_STAGE_GENERATION_ROADMAP.md numbered it 6 before 2026-12-20.
- **Registry resources.** 23: 2 AA, 6 DV, 6 RE, 6 RL, 3 NR. Key: Zod 4 JSON Schema export (AA, MIT); winkNLP
  (DV, MIT); all-MiniLM-L6-v2 ONNX (DV, Apache-2.0); CMU Pronouncing Dictionary (DV, BSD-2-Clause); llama.cpp (DV,
  MIT); Qwen2.5-1.5B-Instruct GGUF (DV, Apache-2.0). See [RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md).

## Stage 8 — Post-Production & Delivery

- **Objective.** Turn rendered scenes and audio into finished, technically compliant films.
- **Owns.** Editing and timelines. Shot assembly. Transitions and compositing. Grading and final image processing.
  Final audio sync and mix. Titles, subtitles, captions. Encoding and format conversion. Export profiles and
  delivery validation. QC of the final video and audio. Archiving and reproducible delivery.
- **Depends on.** Stages 1–7: the grade and colour pipeline (1), audio stems (6), the plan and its metadata (7).
- **Deliverables.** Re-render only the shots whose upstream records changed, through the artefact graph. Delivery
  profiles. An encode-fidelity QC metric. A timeline side file. An archive package.
- **Acceptance criteria.** *Proposed.* The delivery format in README.md: 1080×1920, 30 fps, H.264 BT.709, AAC
  48 kHz, −14 LUFS, ≤ −1 dBTP. Reproducible encodes. Production QC passes. Every delivery package is validated.
- **Main risks.** Codec licences: FDK AAC is REJECTED — LICENSE; x264 is GPL with a patent caveat (registry).
  TikTok and Instagram upload limits could not be read; only YouTube's were verified (registry entry
  `platform-upload-specs`). Remotion is REJECTED — LICENSE.
- **Status: partly implemented (baseline only).**
  - Edit and captions: `src/engines/editing/`; encoding: `src/lib/media/`; delivery colour: `src/core/delivery.ts`;
    delivery package with a checksummed manifest: `src/pipeline/deliver.ts`; production QC: `src/engines/qc/`.
  - Tests: `tests/editing.test.ts`, `tests/delivery-color.test.ts`.
  - Not started: metadata-driven partial re-render (the render cache uses its own hash per shot), timeline
    interchange, archive formats, VMAF.
- **Internal work.** None yet. CROSS_STAGE_GENERATION_ROADMAP.md numbered it 7 before 2026-12-20.
- **Registry resources.** 28: 10 AA, 9 DV, 3 PF, 2 RE, 2 RL, 2 NR. Key: FFmpeg 6.1.1 (AA); x264 (AA,
  GPL-2.0-or-later); MediaInfo (DV, BSD-2-Clause); OpenTimelineIO 0.18.1 (DV, Apache-2.0); VMAF 3.2.1 (PF,
  BSD-2-Clause-Patent); FDK AAC (RL). See [RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md).

## Stage 9 — Production Orchestration & Optimization

- **Objective.** Integrate the whole FAE ecosystem into an efficient, reliable, scalable production system.
- **Owns.** End-to-end orchestration. Scheduling and dependency graphs. Parallel and distributed execution.
  CPU/GPU allocation. Render and simulation queues. Caching and incremental recomputation. Failure recovery and
  checkpoints. Monitoring and logging. Profiling. Automated quality gates. Reproducibility and version management.
  End-to-end validation and delivery automation.
- **Depends on.** Stages 1–8.
- **Deliverables.** One persistent artefact index per project, read by the runners before regenerating. A
  scheduler that regenerates from a plan. Run metrics. Cache export between sessions. CI gates.
- **Acceptance criteria.** *Proposed.* A production resumes after a lost container from committed records. Only
  stale artefacts are regenerated. Every run records its engine versions. Quality gates block on hard errors only
  (decision D2, [engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md)). CI passes.
- **Main risks.** Redis, MinIO, Grafana and Kitsu are REJECTED — LICENSE (AGPL or SSPL). `output/` does not
  survive a cloud container. One 4 vCPU machine without GPU. A distributed queue is only worth it with more than
  one worker machine (registry).
- **Status: partly implemented (baseline only).**
  - Resumable runner with content-hash cache, parallel shots and retries: `src/pipeline/runner.ts`,
    `src/pipeline/cache.ts`. File queue: `src/pipeline/queue.ts`. Run policy and approvals:
    `src/pipeline/policy.ts`. History: `src/pipeline/production.ts`.
  - Engine registry and compatibility check: `src/pipeline/engines.ts`.
  - Dependency graph with a regeneration plan: `src/core/generation/graph.ts`; persistent artefact index for
    character artefacts: `src/pipeline/artifact-index.ts` ([ARTIFACT_INDEX.md](ARTIFACT_INDEX.md)).
  - CI: `.github/workflows/ci.yml` (static-and-unit, unit-heavy, integration-render, draft-film).
  - Not started: a persistent graph across all domains, a scheduler that regenerates from a plan
    ([UNIVERSAL_GENERATION_ARCHITECTURE.md](UNIVERSAL_GENERATION_ARCHITECTURE.md)), distributed workers,
    monitoring.
- **Internal work.** None yet. CROSS_STAGE_GENERATION_ROADMAP.md numbered it "8–9" before 2026-12-20.
- **Registry resources.** 27: 5 AA, 6 DV, 4 RE, 4 RL, 1 RT, 7 NR. Key: FAE's own runner, queue and cache
  (AA); GitHub Actions (AA); hyperfine 2.0.0 (DV, MIT OR Apache-2.0); Gitleaks 8.30.1 (DV, MIT); BullMQ on Valkey
  (RE); Redis (RL). See [RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md).

### Advanced Film Production, Autonomous Media Intelligence & Unified FAE Orchestration Ecosystem

Appended on 2026-12-17 at the owner's request (the request calls this stage "Milestone 9"). It is the last item of
this stage's scope and extends the Objective and Owns lists above, which stay as written. It describes the
**long-term target architecture** of FAE. It adds no tenth stage and moves no work out of stages 1–8: where a
capability already belongs to an earlier stage, this scope reuses it.

- **Status: long-term target, not started.** Nothing in this subsection is implemented except what a "Today" line
  names with its evidence. No intelligence, distribution, analytics or learning code exists. No platform API is
  integrated: the registry entry `youtube-data-api-upload` is NOT REQUIRED, "only on explicit owner request", and
  stays so until this scope is approached and audited.
- **Objective.** One unified, extensible FAE ecosystem that plans, generates, produces, quality-checks,
  distributes, publishes and analyses cinematic video. It combines advanced film production with autonomous
  content intelligence and distribution management. It is not two disconnected systems, one making films and
  another trying to manage their distribution: production, distribution, analytics and strategic decisions are
  coordinated layers of one system, and each layer can be maintained on its own.
- **Acceptance criteria.** Not defined yet. They are set, and approved by the owner, when this scope is approached.

#### The five layers

1. **Intelligence layer:** strategic intelligence and content planning.
   - Responsibilities: trends and audience interests; finding and evaluating film topics; estimating a topic's
     content potential and audience appeal; competitor and format analysis; planning series, formats and future
     production directions; evaluating the performance of earlier films; turning analytical results into creative
     and production decisions.
   - Target: generate and prioritise content proposals from the available data, past performance and the defined
     production objectives.
   - Builds on Stage 7. The Story Engine already analyses a topic and scores concepts for it
     (`src/engines/story/generator.ts`). The Intelligence layer decides which topics, formats and series to pursue
     and hands them to Stage 7; Stage 7 keeps story development, interpretation and production planning.
   - Today: none.
2. **Creative & Production layer:** creative development and advanced film production.
   - Responsibilities: storytelling and screenplay generation; narrative development and interpretation;
     character generation and development; environment and scene generation; advanced animation and character
     interaction; Blender-based production and rendering; camera systems, cinematography and lighting; editing,
     sound design and audio integration; generating and assembling finished cinematic material.
   - The aim is not basic video assembly. It is increasingly sophisticated systems that produce complete cinematic
     content with a high degree of creative and technical automation.
   - Builds on the existing production architecture and the engines of stages 1–8, which keep owning their work:
     rendering (1, 2), characters (3), physics and animation (4), assets and environments (5), audio (6), story,
     interpretation and production planning (7), post-production and delivery (8). This layer is their
     integration into one production path. A new production capability is planned in the stage that owns it.
   - Today: the baseline pipeline renders a film from a spec (`src/pipeline/runner.ts`). The Stage III engines are
     opt-in or validation-only (see the [mapping](#mapping-global-stages-and-internal-work)).
3. **Distribution & Growth layer:** content distribution and channel management.
   - Responsibilities: integration with the YouTube Data API and other relevant platform interfaces; titles,
     descriptions, thumbnails and publishing metadata; scheduling and managing publications; managing generated
     video assets and their publication status; distribution optimisation; monitoring publishing operations and
     their results.
   - Scope: YouTube first, on the owner's existing channel only, without multi-channel complexity. The interfaces
     leave room for other platforms later without a redesign of the whole system.
   - Builds on Stage 8: it publishes the delivery package Stage 8 produced (`src/pipeline/deliver.ts`, with its
     checksummed manifest) and does not re-encode. The verified YouTube upload facts are in the registry entry
     `platform-upload-specs`.
   - Gates: only a film that passed QC and the owner's approvals is published. OAuth credentials go through the
     environment's secret store, never into git (registry entry `youtube-data-api-upload`).
   - Today: none.
4. **Analytics & Learning layer:** performance analytics and operational learning.
   - Responsibilities: views; audience retention and watch time; traffic sources; evaluating formats and content
     strategies; finding trends and performance patterns; comparing results across earlier productions; delivering
     actionable insights to the Intelligence layer.
   - Analytics must change later production decisions: a continuous improvement loop in which the system learns
     from the available performance data and uses it to plan the next films. Analytics alone does not guarantee
     audience growth or a film's success; its conclusions are observations, not promises.
   - Builds on the production history (`src/pipeline/production.ts`), which ties a published film to the spec, the
     engine versions and the run that made it.
   - Today: none. No registry entry covers a source of audience analytics yet.
5. **Orchestration layer:** central process coordination and system management. It coordinates all the other
   layers.
   - Responsibilities: starting and scheduling tasks; execution queues; dependencies between modules; the
     end-to-end production workflow; errors, retries and interrupted operations; task status and execution history;
     resource allocation; operational costs and usage limits; permissions and execution policies; local and
     cloud-based workloads.
   - It does not replace the specialised work of the other layers. It coordinates them through clearly defined
     interfaces, shared state where appropriate, and reliable workflow management.
   - Builds on this stage's baseline: the resumable runner and its cache (`src/pipeline/runner.ts`,
     `src/pipeline/cache.ts`), the file queue (`src/pipeline/queue.ts`), the run policy and approvals
     (`src/pipeline/policy.ts`), the run history (`src/pipeline/production.ts`) and the render cost estimate
     (`src/pipeline/estimate.ts`).
   - Today: baseline only, for production runs. It does not coordinate intelligence, distribution or analytics.

#### The end-to-end workflow

1. **Content intelligence.** The Intelligence layer analyses the available information and proposes a film concept.
2. **Concept evaluation.** The concept is evaluated against the defined objectives and the available performance
   data.
3. **Creative development.** The creative systems (Stage 7) prepare the narrative, the screenplay and the
   production requirements.
4. **Production planning.** FAE prepares the scenes, assets, characters, environments and production tasks
   (Stage 7's Production Planning Engine).
5. **Film generation.** The Production layer generates and renders the cinematic material.
6. **Quality control.** The finished material goes through technical and visual quality checks.
7. **Distribution preparation.** The Distribution layer prepares the publication package, with its metadata and
   thumbnail.
8. **Publication.** The film is published or scheduled through the supported platform integration.
9. **Analytics.** FAE collects and evaluates the available performance data.
10. **Continuous learning.** The conclusions return to the Intelligence layer and inform later production decisions.

The Orchestration layer coordinates this workflow: task dependencies, execution status, errors and resource use.
**Quality control is a cross-cutting gate, not a sixth layer.** It gates production (step 6, production QC in
`src/engines/qc/`) and publication (steps 7–8): nothing is published that has not passed QC. Quality gates block on
hard errors only (decision D2). Which steps may run without the owner's review is decided when this scope is
approached; until then Stage 7's rule holds: generated scripts and plans are reviewed by the owner and never
auto-approved, and a final-quality run needs an approved script (`src/pipeline/policy.ts`).

#### Cloud execution and operational autonomy

- The long-term architecture supports cloud execution and scheduled operations, so that routine management,
  analytics, scheduling and supported production tasks run without the owner's computer staying on.
- Cloud execution is introduced when an actual technical requirement needs it.
- Rendering and other GPU-heavy work runs on demand where practical.
- The design accounts for infrastructure costs, API usage, resource limits and execution budgets.
- No assumption is made that a Claude Max subscription provides unlimited API access or unlimited autonomous cloud
  execution.
- Paid infrastructure, external APIs and subscriptions stay subject to the owner's explicit authorisation, item by
  item ([CLAUDE.md](../CLAUDE.md)). Until the owner authorises one, the [Policy](#policy) rule (§5) holds: no paid
  services or usage charges.
- The architecture stays modular enough for different execution environments; FAE does not depend on a single
  cloud provider.
- Today: production runs in one cloud container per session (4 vCPU, no GPU), and `output/` does not survive it
  (see Main risks above). Nothing is scheduled.

#### Integration principles

1. All five layers belong to one unified FAE ecosystem.
2. The layers stay modular and independently maintainable.
3. Existing FAE systems are extended, not duplicated without need.
4. The Story & Content Generation capabilities of Stage 7 are dependencies and are reused.
5. Advanced production and film generation stay a fundamental part of this stage.
6. YouTube distribution and autonomous channel management are added capabilities; they do not replace the
   film-production objective.
7. Analytics feeds information back into content intelligence and future production.
8. Orchestration coordinates the complete workflow without becoming a monolith that absorbs the specialised
   responsibilities.
9. The architecture supports future expansion without a complete redesign.
10. The system is developed, validated and tested step by step, not built as one oversized feature.

#### When this scope is approached

- Inspect the existing FAE architecture first and list the components to reuse.
- Establish the dependencies on earlier stages: Stage 7 for intelligence and creative work, Stage 8 for delivery,
  this stage's baseline for orchestration.
- Identify the missing capabilities and the technical limits.
- Propose an incremental implementation order.
- Add no parallel system without a demonstrated architectural need.
- Define the interfaces, data contracts, workflow states and validation requirements.
- Separate the costs of local execution, cloud execution, API usage and GPU rendering.
- Introduce autonomous operations progressively, with safeguards and observability.
- Audit every new resource in the [registry](resources/registry.json) first (licence, terms, cost), under the
  [Policy](#policy) rules.

No cloud provider, orchestration framework, agent framework or paid technology is chosen here. One is chosen only
when the existing architecture and a later technical assessment justify it.

## What is next

1. **Stage III Part II has no failing C5 check left** (global stage 4, physics engine 0.3.0), with unchanged thresholds.
   What the fit still leaves is in [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md); no renderer draws the fitted garments.
2. **Stage III Part III is implemented as opt-in and partial.** Open items are in
   [deformation/PART3_ACCEPTANCE_CHECKLIST.md](deformation/PART3_ACCEPTANCE_CHECKLIST.md): the temporal continuity of
   the solver correctives beyond the three tracks of the H1 rule, on which H1 passes since deformation engine 0.7.0
   (other motions, and the tracks of motion engine 0.4.0), and the production use of corrected positions (Part VI).
   Production skinning stays as it is until the owner decides.
3. **Future stages stay prepared, not implemented.** The 30 downloaded resources stay in the git-ignored cache,
   outside `src/` and `package.json`, until their stage starts.

Decisions open for the owner, from the sources above:

| Decision | Stage | Where |
| --- | --- | --- |
| C7, C11, C15 (material quality, close-up quality, human review) and the internal Stage 2 freeze | 3 | [STAGE2_ACCEPTANCE_CHECKLIST.md](character-system/STAGE2_ACCEPTANCE_CHECKLIST.md) |
| Acceptance of Stage III Part III; whether production ever uses the deformation engine's positions, and on which skinning (DQS is the engine's corrective base; production skinning unchanged) | 4 | [deformation/PART3_ACCEPTANCE_CHECKLIST.md](deformation/PART3_ACCEPTANCE_CHECKLIST.md), [deformation/adr/ADR-016-skinning.md](deformation/adr/ADR-016-skinning.md) |
| Move the Blender pin from 5.0.1 to the 5.2 LTS line (needs a parity re-baseline) | 2 | [registry.json](resources/registry.json), entry `blender-cycles` |
| Which local model the Stage 7 engines use | 7 | [registry.json](resources/registry.json), entries `llama-cpp`, `qwen2-5-1-5b-instruct-gguf` |

## Keeping this page current

- When a stage's status changes, update its row and its section here with the evidence path, in the same change.
- When a resource's status changes, change [registry.json](resources/registry.json) first; `tests/resources.test.ts`
  checks it. Then update the counts above.
- Do not mark a stage accepted here. Only the owner accepts a stage.
