# Internal Stage 2 review: the universal character system

Brief §17.1, "Stage II": internal Stage 2 (global stage 3). Scope ([README.md](README.md), "Stages"):
`src/engines/character/system`, `src/engines/character/generation`, `src/core/generation`, and the eleven harness
modules of `src/pipeline` that run it (`appearance`, `appearance-compare`, `artifact-index`, `body-generation`,
`character-e2e`, `exchange`, `generated-bodies`, `grasp-render`, `storyboard-test`, `visual-benchmark`,
`visual-quality`). Reviewed at `a776401`. Labels: *measured* (M1–M14 of [README.md](README.md), or the command in the
line), *read* (file and line), *judgement*. Register rows (W…) are in
[CROSS_STAGE_WEAKNESSES.md](CROSS_STAGE_WEAKNESSES.md). The internal Stage 2 design itself is described in
`docs/character-system/STAGE2_FINAL_ARCHITECTURE.md`; this review judges it against the code.

## Complete internal architecture

- Size: the character system 27 TypeScript files / 7,606 lines; the generation scripts 17 Python files / 6,656 lines
  (body, appearance, comparison and view scripts run in Blender); `src/core/generation` 4 files / 596 lines (artefact
  record, artefact index, generation domains, dependency graph); the eleven harness modules 2,262 lines. *(measured: M1;
  `git ls-files src/core/generation src/engines/character/generation | xargs wc -l`; `wc -l` of the eleven modules)*
- Layers, bottom up: specification and resolution (`spec.ts`, `anthropometry.ts`, `describe.ts`, `variants.ts`,
  `posture.ts`); body providers (`generation.ts`: `BODY_PROVIDERS`, the default `mh-skeletal@1.5.0`); appearance,
  surfaces, assets and import (`appearance.ts`, `surfaces.ts`, `assets.ts`, `asset-registry.ts`, `asset-import.ts`,
  `gltf-import.ts`); interaction (`grasp.ts`, `grasp-scene.ts`, `interaction-objects.ts`, `props.ts`); evaluation
  (`gate.ts`: C1–C15, `readiness.ts`, `visual-quality.ts`, `visual-benchmark.ts`); identity (`fingerprint.ts`,
  `artifacts.ts`). *(read: `src/engines/character/system/index.ts`, `src/engines/character/system/gate.ts`:26-40,
  `src/engines/character/system/generation.ts`:38-40)*
- Judgement: the TypeScript side is a clean, renderer-independent library (it imports no renderer); the work that
  touches geometry is in Blender scripts, and the boundary between the two is a request and a result file per body.

## Implemented systems and their relationships

- Specification → resolved character → body request → Blender body (`body.blend`, `report.json`, `result.json`) →
  appearance (garments, hair, skin, eyes) → identity fingerprint → look approval → (opt-in) production. *(read:
  `docs/character-system/STAGE2_FINAL_ARCHITECTURE.md`, "The pipeline"; `src/pipeline/body-generation.ts`;
  `src/pipeline/appearance.ts`)*
- The reuse decisions differ by system: a body needs an equal request hash, provider version, Blender version and,
  since X9, an equal `source.key` of its generator sources; an appearance needs an equal request hash,
  `APPEARANCE_VERSION`, Blender version and asset-files key, not its scripts. *(read:
  `src/pipeline/appearance.ts`:159-171; X9 record)* → W12, W20, W21, W22.
- Judgement: each system is versioned, but the systems are not chained by content: a body generated again in place
  does not change the keys downstream of it (W23).

## Integration with internal Stage 1

- The production closure reaches all 27 character-system files, through the character engine's one entry, although
  productions use the system only for `cast[].body` (generated bodies) and the opt-in production appearance.
  *(measured, M2)* → W10.
- A generated body enters a production through the cast: `withGeneratedBody` (`src/engines/character/cast.ts`:42-48)
  names `body.blend` relative to the checkout when the output directory is inside it, absolutely otherwise; the
  identity hash includes that path. *(read)* → W24.
- Before a render, `ensureGeneratedBodies` (`src/pipeline/generated-bodies.ts`:63-76) generates a body only when
  `body.blend` or `report.json` is missing. *(read)* → W12 (production path).
- The production preflight imports `makehumanRoot` from the experimental appearance runner
  (`src/pipeline/preflight.ts`:52). *(read)* → W3.
- Production appearance is a manifest feature, off: `PRODUCTION_RENDERERS_DRAW_APPEARANCE`
  (`src/engines/character/look-approval.ts`:36) reads `featureFlag(manifest, 'production-appearance')`; it is refused
  for ARCHIVE and needs a per-fingerprint look approval. *(read; measured, M8: "now off, production consumer: no")*
- Python: four generation scripts import the Cycles adapter's `mh.py` through `sys.path`. *(measured, M9)* → W11.
- Judgement: internal Stage 2 reaches production through two narrow, explicit doors (a cast field, an approved look),
  which is right; the doors do not yet carry the content keys that the rest of the production relies on (W12, W23, W24).

## Shared infrastructure and duplicated functionality

- Shared with internal Stage 1 (global stages 1 and 2): the canonical JSON and hashing module since X8
  (`src/core/canonical.ts`); the Blender environment by role (`config/blender.json`, role `generation`); the MakeHuman
  assets of the Cycles adapter (`scripts/fetch-makehuman.sh`). *(read)*
- Not shared: `hash16` (`src/engines/character/system/fingerprint.ts`:29) is a private sha256 over `stableJson`. *(read)*
  → W5 (remaining).
- Grasp exists in four places (`src/engines/character/runtime/grip-fit.ts`, `src/engines/cycles/blender/grip.py`,
  `src/engines/character/system/grasp.ts`, `src/engines/motion/grasp.ts`). *(read)* → W13.
- The artefact index (`src/core/generation/artifact-index.ts`) is internal Stage 2's shared record of generated
  artefacts; only three internal Stage 2 modules write it. *(measured, M13)* → W14.
- Judgement: internal Stage 2 built shared infrastructure (`src/core/generation`) that only internal Stage 2 uses; that
  is the main missed integration, not a duplication.

## Public contracts and dependency boundaries

- The character system is exported as one namespace of 155 names through the character engine's entry
  (`export * as characterSystem`), under the engine's version 2.8.1. *(measured, M3; read:
  `src/engines/character/manifest.ts`:8)* → W7, W10.
- Data formats: the identity record uses a numeric `schema: 2` (`src/engines/character/identity.ts`:42); the production
  contract added in Part VI is `fae.character.production/1`; provider, foundation and interpreter versions are
  `name@x.y.z` strings (`mh-skeletal@1.5.0`, `fae-anthro@1.1.0`, `fae-describe@1.0.0`). *(read; measured, M4)* → W6.
- The documented provider version was stale (`mh-skeletal@1.2.0` in the generation pipeline document); fixed in this
  package with `tests/generation-docs.test.ts`. *(read)* → W30.
- Boundaries: outside its own folder the character system imports `src/core` (look, math, scene contract, schema,
  generation records) and five data files of the character engine's root (`characters`, `grip-measure`, `identity`,
  `interaction`, `posture`), which themselves import only `src/core`; nothing of the renderers. The generation scripts
  reach into the Cycles adapter's Python. *(measured, M9, and:*
  `grep -hoE "from '\.\./[^']+'" src/engines/character/system/*.ts | sort -u` *, then the same for the five files)*
  → W10 (the system leans on the internal Stage 1 rig's data files).
- Judgement: the TypeScript contract is clear but very wide (155 names, one version for two systems); the cheapest
  improvement is the surface fixture of X18, not a split. (X18 added it since: `tests/engine-surface.test.ts`, merged
  `6194be8`; W7 FIXED.)

## Data flow and orchestration

- A body: `character generate <spec>` (`src/cli/character.ts`) → `src/pipeline/body-generation.ts` writes the request,
  runs Blender (role `generation`, 5.0.1), reads `result.json` and judges C1/C4, then records the artefact in the
  index. *(read; `config/blender.json`)*
- An appearance: `src/pipeline/appearance.ts` → `appearance_gen.py` → measured checks → artefact index. *(read)*
- In a production: no internal Stage 2 step is a pipeline stage; bodies are prepared inside the render stage's
  preparation (`ensureGeneratedBodies`), and X2's unified preparation (`src/pipeline/character-production.ts`) is not
  called by any run yet. *(measured, M2: not reached)* → W32.
- Judgement: orchestration of internal Stage 2 outside a production is a set of commands, which suits validation work;
  inside a production it needs the one preparation step X17 wires. (X17 wired it since, merged `a9322ab`: one
  `prepareCharacters` call per run, recorded as `characters.json`; W32 FIXED.)

## Resource and asset management

- Tracked assets are four fonts and their two licence files; MakeHuman (CC0) and other resources are downloaded outside
  git by scripts with pinned files and checksums (`scripts/fetch-makehuman.sh`, `src/engines/cycles/assets.manifest.json`).
  *(measured: `git ls-files assets`; read)*
- The resource registry `docs/resources/registry.json` holds 181 entries with licence and source.
  *(measured: `node -e 'console.log(require("./docs/resources/registry.json").resources.length)'`)*
- The asset root is `FAE_MAKEHUMAN_DIR` or the default cache; the variable is not in `ENV_VARS`. *(measured, M7)* → W8.
- The MPFB comparison provider is installed outside the repository (`scripts/setup-mpfb.sh`), GPL, never committed.
  *(read: `src/engines/character/system/generation.ts`:46-59)*
- Judgement: the licence discipline is complete for the assets in use; the asset files a body is built from are not in
  the body's key (W21), while the production builder's cache key does hash them
  (`docs/PERFORMANCE.md`, "Scene-build cache").

## Validation, diagnostics and recovery

- Evaluation: fifteen criteria C1–C15 (`src/engines/character/system/gate.ts`:26-40), from proportions (C1) to a human
  visual review (C15). *(read)*
- Tests: each of the eleven harness modules is imported by 1 to 4 test files (18 module-file pairs in all);
  `src/core/generation` by 8 test files. *(measured: `grep -lE "src/pipeline/<module>\.js" tests/*.test.ts | wc -l` per module;
  `grep -lE "src/core/generation/" tests/*.test.ts | wc -l`)*
- Blender-side validation: `blender-validation --only V1,V6` passes 21 checks at `a776401`; V3–V5 not re-run since the
  `delete_verts` fix. *(read: the integration note of `a776401`)* → CF14.
- Recovery in a production: a cast body whose `body.blend` or report is missing is generated again, and a body that
  fails a refusing gate stops the run before any render (`src/pipeline/generated-bodies.ts`:70-78); a body whose files
  exist but whose generator changed is the open question (W12, W20–W23). *(read)*
- Judgement: validation is thorough for geometry and appearance; what is weak is the reuse rule, which decides whether
  the validated result is the one used.

## Performance and scalability

- A body takes 38–44 s with views and 18–23 s without, peak RSS about 1,000 MB, on 4 vCPU (measured with generator
  1.2.0; not measured again for 1.3.0–1.5.0). *(read: `docs/character-system/BLENDER_GENERATION_PIPELINE.md`, "Cost")*
- A production generates the missing bodies of its cast one after another, each awaited in turn, before the render
  (`src/pipeline/generated-bodies.ts`:65-81). *(read)*
- Judgement: per-body cost is small against a film's render; no architectural bottleneck. Nothing was generated or
  rendered for this review.

## Compatibility with Stage III

- Stage III (global stage 4) engines read internal Stage 2 bodies: motion imports the character engine (5 value
  imports), character-detail (4); deformation's Blender tool imports the character generation Python
  (`src/engines/deformation/blender/rig_tool.py`:32) while its manifest declares no dependency
  (`src/engines/deformation/manifest.ts`:15). *(measured, M2, M9; read)* → W11.
- The motion engine's `cupScenarioKey` hashes the character engine's version (`src/engines/motion/fingerprint.ts`:53),
  so an internal Stage 1 rig fix re-keys Stage III tracks. *(read)* → W10.
- Stage III results are not recorded in internal Stage 2's artefact index. *(measured, M13)* → W14.
- Judgement: compatible in practice (Stage III validation runs on internal Stage 2's e2e characters) but coupled by
  version numbers rather than by content.

## What holds

- A renderer-independent character specification and resolution, with versioned providers and foundation tables.
- Explicit, opt-in doors into production (a cast field, an approved look), refused for ARCHIVE.
- A body's reuse is decided by its generator's sources since X9, tested against the old rule.
- Licence-verifiable assets only, pinned with checksums, outside git.

## Findings

W3, W5 (remaining), W6, W7, W8, W10, W11, W12 (production path), W13, W14, W20, W21, W22, W23, W24, W30, W32;
open defects CF14, CF15.

## Not examined, and why

- The visual quality of generated characters: measured by internal Stage 2's own quality system and its reports, not an
  architecture question; nothing was generated for this review.
- The appearance runner's cost: not measured again.
- The correctness of the anthropometric tables: a domain question settled by internal Stage 2's calibration tests.
- Completed after `a776401` (X20, re-checked at `7beda4a`): X17 (merged `a9322ab`) wired one preparation per run
  (W32 FIXED), which changes "Integration with internal Stage 1" and "Data flow and orchestration"; the production
  reuse rule (W12) and the strict keys (W19) were outside its plan and stay open with their owners. X18 (merged
  `6194be8`) made the boundary repair (W3 FIXED), the surface fixture (W7 FIXED) and the Python table (W11 PARTIAL),
  which changes "Public contracts and dependency boundaries". The Part VI close-out fixed the reuse rules and the keys
  after them (W12 on the production path, W19–W24). The rows above keep their `a776401` measurements; the
  register carries each row's current status.
