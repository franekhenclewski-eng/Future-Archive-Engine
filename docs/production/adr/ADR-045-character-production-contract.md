# ADR-045. Character production contract and unified character preparation

**Status.** Accepted (draft). Stage III Part VI (global stage 4). New modules only, not wired into a run: no shot key,
frame or run record changes. Description: [../CHARACTER_PIPELINE.md](../CHARACTER_PIPELINE.md).

*Amendment (2026-12-20, WP11):* since X17 (commit 319fdb8, merged in a9322ab) the preparation is wired into every run:
the render stage (`src/pipeline/stages/render.ts`) calls `prepareCharacters` once per run and writes its record to the
run's `characters.json`, preflight inspects the cast through the contract (`characters.contract`), and QC reports the
record (`character-contract`, `src/pipeline/character-qc.ts`); `tests/render-stage.test.ts` and
`tests/qc-stage-characters.test.ts` cover the wiring. The status line above describes the code when this record was
written; the Consequences below describe the wiring.

## Problem

The brief asks for a production-level, modular contract per character (§3.1), one preparation path that fails clearly
on unsupported combinations and never substitutes silently (§3.2), and multi-character consistency with cache keys
that tell configurations apart (§3.3). The pieces exist but were never joined per cast member:

- the library definition, the generated body request, the Blender scene contract's character, the body's artefact
  record, the Cycles blockers and the look approval are separate records with separate owners;
- the checks are spread over the validator, preflight and the head of the render stage
  (`src/pipeline/stages/render.ts`), with several messages in several stages;
- rig compatibility is not checked before a render: a skeleton without a bone the Blender modules address fails inside
  Blender with a `ValueError`;
- a cinematic cast member drawn procedurally by Three.js is only logged (`src/pipeline/identity-models.ts`);
- four validation-only engines (deformation, motion, garment physics, character detail) describe what a character
  could have, while productions consume none of them, and nothing says so per character;
- no production renderer has a level of detail, and nothing records it.

## Alternatives

1. **A new character model that copies the data it needs** (body numbers, colours, measurements, gate checks) into one
   rich record. Self-contained; a second copy of data that already has owners, which drifts from them, and a monolith
   every engine would have to edit.
2. **Leave the pieces separate and document how they relate.** No code; nothing a run can record, refuse with or test
   as a whole.
3. **A record of references per cast member, made by two functions that call the existing ones.** Chosen.

## Decision

- **The contract** (`fae.character.production/1`, `src/engines/character/production-contract.ts`) has one section per
  item of brief §3.1: identity, body, rig, animation, deformation, appearance, hair, equipment, visibility, collision,
  renderers, usage per shot, substitutions, limitations, validation state and a key. Sections hold ids, hashes and
  `id@version` references only. The module is pure and imports the character engine and `src/core` only.
- **Two functions** (`src/pipeline/character-production.ts`). `inspectCharacters` reads only. `prepareCharacters`
  refuses first (the validator's cast checks, the rig check, the gates of a generated body that is ready and a
  generation report that cannot be read), then calls `ensureGeneratedBodies` and
  `prepareIdentityModels` in the render stage's order and returns the same `models`. They re-implement none of the
  existing functions; their records are deep-frozen.
- **One error for every refusal.** `CharacterPreparationError` (a `PermanentError`) lists each refusal with the cast
  member, the spec field, the reason in the existing function's words and a remedy. A failure that is not a refusal is
  passed on unchanged.
- **Substitutions are data.** A procedural stand-in for a cinematic member and a Cycles shot drawn by Three.js are
  recorded with what was requested, what is used and why.
- **Rig requirement as a checked list.** `PRODUCTION_RIG_BONES` is the set of bones the Blender modules of a production
  run (the scripts of a Cycles shot and of an identity model, and every module they import) address by name; a test
  extracts them from the Python sources and holds the list equal to that set and inside the MakeHuman default skeleton. The check runs only for members a Blender build uses in the run.
- **The key follows the shot key.** The contract key hashes the drawn definition only, the same definition
  `visualShotKey` hashes, so a contract key changes exactly when a shot key's character part changes. An appearance is
  not in it, since it is never drawn.
- **Upstream engines are named, not loaded.** `UPSTREAM_ENGINES` lists the validation-only engines (version and
  contract from their manifests through the engine registry, the flag's name, `consumed`, the limitation ids). It was a
  static table; with the run wiring (Stage III Part VI, global stage 4) it is derived from the manifests' `activation`
  (every `run-mode` engine; the flag's name from its run-mode variable, `consumed` from `activation.production`), and a
  test holds it equal to the table it replaced. The test, not production code, imports the four flag constants and
  holds `consumed` equal to them.
- **Level of detail is stated.** `visibility` says `lod: none`; the planner's plan is filled in later, in validation
  mode, and no renderer consumes it in Part VI.

## Consequences

- One place to read what a run draws for each cast member, and one error with every reason a spec cannot be drawn.
- The run wiring (Stage III Part VI, global stage 4) replaced the render stage's two calls by one `prepareCharacters`
  call and writes the record per run (`runs/<runId>/characters.json`); nothing drawn in a production changed with
  either change (the bundle and shot-key gates hold the runtime bundle and every shot key of the projects and testbeds
  equal before and after each). Preflight inspects the cast through the contract and QC reports the record
  (`character-contract`).
- A cast with a generated body is prepared in a stage of its own, `bodies` (`src/pipeline/stages/bodies.ts`), between
  preflight and the first stage that draws. The locomotion plan stands on the foot that is measured on the body, so a body
  that no committed spec names was validated on an estimated foot and drawn on its measured one: the first run could draw a
  walk that the second refused. When the stage measures a foot, the runner checks the spec and the preflight again on it.
  The render stage still makes its one call and finds the bodies ready.
- `prepareCharacters` refuses a cinematic body that a shot would draw (Cycles, or the identity model in Three.js) while its
  foot is not measured on the current build, before any shot renders. The Three.js runtime refuses the same thing in the
  browser, for the tools that do not go through the preparation. A production pinned to legacy locomotion has no plan and
  is not concerned.
- A new section or a changed meaning is a new schema version (`fae.character.production/2`); a reference that changes
  version changes the record, not the schema.
- A bone a Blender module starts to address must be added to `PRODUCTION_RIG_BONES` in the same change, or the rig test
  fails.
- When a validation-only engine is activated, its entry moves from the static table to the manifest's activation and
  the section that names it records what was consumed.
- The key depends on how `castCharacter` names `body.blend` (relative to the checkout inside it, absolute outside), as
  the shot key already does.
