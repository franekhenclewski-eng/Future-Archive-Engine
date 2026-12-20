# Character production pipeline: the contract and the unified preparation

Stage III Part VI (global stage 4). Decision record:
[adr/ADR-045-character-production-contract.md](adr/ADR-045-character-production-contract.md).

What a production draws for a cast member used to be spread over several records that were never joined: the library
definition (`CharacterDef`), the generated body request (`GeneratedBodyRef`), the Blender scene contract's character,
the shared artefact record of a generated body, the Cycles blockers, the look approval and a log line when a cinematic
cast member was drawn procedurally. This page describes the record that joins them, one per cast member, and the two
functions that produce it.

- `src/engines/character/production-contract.ts`: the contract (`fae.character.production/1`), the rig requirement
  and the limitations table. Pure; imports the character engine and `src/core` only.
- `src/pipeline/character-production.ts`: `inspectCharacters` (reads only) and `prepareCharacters` (does what the
  render stage does today, through the same functions), the record of a preparation (`fae.character.preparation/1`)
  and `UPSTREAM_ENGINES`.

**Status: not wired.** The render stage (`src/pipeline/stages/render.ts`) still calls `ensureGeneratedBodies` and
`prepareIdentityModels` itself, so no run, shot key or frame changes. The run wiring is a later Part VI work package:
it replaces those two calls by one `prepareCharacters` call, which returns the same `models`, and writes the record
with the run.

## The contract (`fae.character.production/1`)

One record per cast member. Each section holds ids, hashes and `id@version` references, never a copy of another
contract's data: no colour, body number, measurement or check of the library, the generator report or the scene
contract is in it (the tests check that the library's colours, names and descriptions do not appear).

| Section | What it holds | Where the referenced data lives |
|---|---|---|
| `identity` | cast id, library character id, `identityHash` of the drawn definition, `character@<engine version>` | `src/engines/character/characters.ts`, `src/engines/character/cast.ts` (`castCharacter`) |
| `body` | Three.js: the procedural library body. Cinematic: `none` (Three.js only), `makehuman-macro` (library build) or `generated` with the spec path, request hash, generator (`mh-skeletal@1.5.0`), state on disk (`ready`, `to-generate`, `unreadable`: the spec or the generator's report cannot be read; the request only when the spec can be), geometry hash and artefact id when the report exists | `src/pipeline/generated-bodies.ts` (`inspectGeneratedBody`), the body's `report.json` |
| `rig` | Three.js: the procedural runtime rig. Cinematic: the skeleton source (`makehuman:default.mhskel`) and its hash, the requirement (70 bones, hash of the list) and the check: `pass`, `fail`, `not-checked` (skeleton not installed) or `not-needed` (no Blender build for this member in this run) | [Rig compatibility](#rig-compatibility) |
| `animation` | the clips the run's shots give the member, the Cycles blockers per shot, the motion engine reference | `src/engines/cycles/contract.ts` (`cyclesBlockers`) |
| `deformation` | `renderer-native` skinning, no correctives; the deformation engine reference | `src/engines/deformation/` (validation only) |
| `appearance` | the costume per renderer (`library-outfit:<base>`; `<system>@<version>:<preset>`), the appearance file, its look approval key and approval state (`n/a`, `none`, `stale`, `approved`, `unreadable`), whether it is drawn (never, while `PRODUCTION_RENDERERS_DRAW_APPEARANCE` is `false`) | `src/engines/character/look-approval.ts`, `config/characters/look-approvals.json` |
| `hair` | Three.js: the procedural style (under its headgear); Cycles: covered by the sealed-suit helmet; no dynamics; the character-detail engine reference | `src/engines/character-detail/` (validation only) |
| `equipment` | headgear, gear ids, the cinematic helmet, the props held in the run's shots | the library outfit, the spec's `holding` |
| `visibility` | `lod: none`, `plan: off`: neither production renderer has a level of detail | [Visibility and level of detail](#visibility-and-level-of-detail) |
| `collision` | the foot contact model, the interactions (`tablet-grip:read@1.0.0`, `held:flashlight`, `kinematic:press`), the garment physics reference | `src/engines/character/interaction.ts` (`TABLET_GRIPS`) |
| `renderers` | Three.js: `procedural` or `identity-model`, the identity asset name and whether it is built; Cycles: supported or the reason | `src/engines/cycles/identity-assets.ts` (`identityAsset`) |
| `usedBy` | per shot of the run: backend, representation (`procedural`, `identity-model`, `cinematic-build`), the fallback reason | the backend plan |
| `substitutions` | every stand-in, with what was requested, what is used and why | [Substitutions](#substitutions) |
| `limitations` | ids of the known limitations that apply, each with its source document | [Limitations](#limitations) |
| `validation` | `ready`, `needs-generation` or `refused`; the C1, C4, C10 gate records of the generated body; the refusals | [Refusals](#refusals) |
| `key` | the configuration key | [Keys](#keys) |

The preparation record (`fae.character.preparation/1`) holds the project, the mode (`inspect`, `prepare`), whether the
backend plan was given or derived from the spec and the switches (`plan`, `candidates`; Blender is not probed), the
run's shots, the rig source, `UPSTREAM_ENGINES`, the contracts, the substitutions, the models and every refusal. The
returned objects are deep-frozen; the library definitions they are made from are not touched (the contract copies the
arrays it takes from them).

## The preparation steps (brief §3.2)

| Step | What does it | Mode |
|---|---|---|
| 1. Resolve source assets | `castCharacter` (library definition, with the generated body when `cast[].body` is set), `generatedBodyRef`, `inspectGeneratedBody`; `ensureGeneratedBodies` generates a missing body | inspect reads; prepare generates |
| 2. Validate rig compatibility | `rigIssues` on the MakeHuman default skeleton, for members a Blender build uses in this run | both, before anything is built |
| 3. Resolve appearance configuration | `castAppearanceIssues`, `lookApprovalKey` | both |
| 4. Prepare clothing and equipment | recorded: library outfit (Three.js), sealed-suit preset and helmet (Cycles), held props and grips | both |
| 5. Resolve material assignments | recorded by reference: the costume system and preset per renderer; materials stay with the renderers | both |
| 6. Configure visibility and level of detail | recorded as `lod: none`: no production renderer has one | both |
| 7. Prepare supported animation inputs | the clips per member, `cyclesBlockers` (actions the Blender acting library does not perform) | both |
| 8. Deformation and simulation dependencies | recorded as references to the four validation-only engines, each `consumed: false`: nothing is simulated in a production | both |
| 9. Prepare renderer-compatible data | `prepareIdentityModels` (identity assets for Three.js when `threejs.cinematicIdentities` is on), `identityAsset` names | inspect predicts; prepare builds |
| 10. Character-level validation | `castBodyIssues`, `castAppearanceIssues`, the gates of the generated body (C1, C4 refuse; C10 is reported), the rig check | both |

`prepareCharacters` keeps the render stage's order: the cast checks, the rig check, the gates of every generated
body that is ready and a generation report that cannot be read first (a refusal stops the run before anything is built), then `ensureGeneratedBodies` when a cast
member has a body, then `prepareIdentityModels` when a shot of the run is drawn by Three.js. A ready body whose report
fails C1 or C4 is final (`ensureGeneratedBodies` would not regenerate it), so it is refused at once; with the render
stage's order alone, the bodies of the cast members before it would be generated first. A failing report without
`body.blend` is left to `ensureGeneratedBodies`, which regenerates it, as today, and its refusal becomes a
`cast[].body` refusal. Any failure that is not a refusal (no Blender, a crashed generation) is passed on unchanged.

`inspectCharacters` does not probe Blender: with identity models on it names the model a run would use and says
whether it is built (`modelReady`); a run without a usable Blender would then stand the member in procedurally, and
the preparation record says so.

## Refusals

A refusal names the cast member, the field, the reason (the existing function's own words) and a remedy.
`prepareCharacters` throws all of them together as one `CharacterPreparationError`, a `PermanentError` (retrying cannot
fix a spec); `inspectCharacters` puts them in the contracts (`validation.state: refused`) and in the record.

| Field | Refused when | Remedy |
|---|---|---|
| `cast[].character` | the library has no such character | cast a library character |
| `cast[].body` | the production is protected (ARCHIVE 001–003) | remove `cast[].body` |
| `cast[].body` | the character has no cinematic build | cast a character with a cinematic build, or remove the body |
| `cast[].body` | the character spec cannot be read, or cannot request a body (generator older than 1.1.0) | name a readable spec |
| `cast[].body` | the stature differs from the library height by more than 5 mm | a spec of that stature, or a character of that height |
| `cast[].body` | the generated body fails C1 or C4 | change the spec until the body passes (`npx tsx src/cli/character.ts generate <spec>` reports the gates) |
| `cast[].body` | the generator's report of the body (`report.json`) cannot be read, e.g. truncated (`ensureGeneratedBodies` would throw on it at every run) | delete that directory, so that the next run generates the body again |
| `cast[].appearance` | the production is protected | remove `cast[].appearance` |
| `cast[].appearance` | there is no generated body | name one in `cast[].body`, or remove the appearance |
| `cast[].appearance` | the appearance is invalid (catalogue, layers) | fix the appearance file |
| `cast[].appearance` | the look is not approved (or the approval is for other inputs) | the owner reviews the sheets and records an approval; an agent never writes one |
| `cast[].appearance` | the look is approved, but the production renderers do not draw generated clothing and hair | remove the appearance until they do ([../character-system/PRODUCTION_APPEARANCE.md](../character-system/PRODUCTION_APPEARANCE.md)) |
| `rig` | the MakeHuman skeleton lacks a bone the Blender modules address, or cannot be read | restore the default skeleton (`scripts/fetch-makehuman.sh`, or `FAE_MAKEHUMAN_DIR`) |

## Substitutions

A substitution is never silent: it is in the member's contract and in the record, with its reason.

- **`procedural-stand-in`**: Three.js draws a cinematic cast member from the library numbers instead of its identity
  model (its cinematic build, or its generated body). Today this happens in every run unless
  `threejs.cinematicIdentities` is on: the reason is `prepareIdentityModels`' own (switch off, no usable Blender, a
  failed build, a generated body that is not available).
- **`backend-fallback`**: a shot that asks for Cycles is drawn by Three.js (Cycles off, or the shot's blockers).

## Rig compatibility

`PRODUCTION_RIG_BONES` lists the 70 bones that the Blender modules of a production run address by name: the scripts
of a Cycles shot (`src/engines/cycles/blender/render_contract.py`) and of an identity model (`identity_asset.py`) and
every module they import (`cyclesSourceFiles`, the closure the shot cache key follows), among them `acting.py`,
`locomotion.py`, `pose.py`, `grip.py`, `costume.py` and `secondary.py`. The parity-only modules render_contract.py loads
by name (`parity.py`, `pose_source.py`) are not read. The bones: the spine, neck and head, the clavicles, shoulders,
arms, wrists, metacarpals and the fifteen finger bones of each hand, the legs and feet.
`tests/character-production-rig.test.ts` extracts every bone literal from those modules (the side placeholders
expanded; `costume.py`'s zone prefix tables are prefixes, not bones; `identity_asset.py`'s eye lookups are behind a
membership test) and holds the list equal to it, and checks that the list is a subset of the MakeHuman default skeleton
(`tests/fixtures/motion/makehuman-rig.json`, 163 bones). Before this check, a skeleton without one of these bones failed inside Blender with a `ValueError`.

The check runs for a cinematic cast member only when a Blender build uses the skeleton in this run: a generated body, a
Cycles shot, or an identity model for a Three.js shot. Without the MakeHuman skeleton it is `not-checked` (stated,
not passed); a skeleton that lacks a required bone, or cannot be read, is a refusal.

## Keys

The contract key is a hash of the schema and the `identityHash` of the drawn definition (`castCharacter`): the library
entry, its cinematic build, the generated body request. It changes exactly when the character part of `visualShotKey`
(`src/pipeline/cache.ts`) changes, since both hash the same definition; the tests hold "contract key differs ⇔ shot key
differs" over a set of variants. The renderer-side salts (the identity model name, the Cycles adapter sources) stay in
the shot key and in `renderers`. An appearance is not in the key: it is refused and never drawn.

The drawn definition names the generated body's `body.blend` by its path: relative to the checkout for an output
directory inside it (the default `output/`), absolute otherwise. A run whose `FAE_OUTPUT_DIR` lies outside the
checkout therefore has other shot keys and contract keys than one inside it, for the same body; this is today's shot
key behaviour, which the contract key follows.

The character-detail switch (`FAE_CHARACTER_DETAIL=validation`) changes no contract and no key.

## Visibility and level of detail

Neither production renderer has a level of detail: every character is drawn at full detail (limitation `lod-none`).
The Part V visibility and level-of-detail planner exists in the character-detail engine but has no production
consumer. The contract states `lod: none` and `plan: off`. A later Part VI package computes the plan in validation mode
from a run's shots and records it with the run; the renderers still draw full detail.

## Limitations

Each limitation also carries the text of its source the statement rests on (`quote`); the tests check that the source
holds it.

| Id | Scope | Statement | Source |
|---|---|---|---|
| `lod-none` | drawn | no level of detail in either production renderer | this page |
| `sealed-suit-only` | drawn | the cinematic build dresses every member in the sealed suit (helmet on, no uncovered face or hair) | [../character-system/GENERATED_BODIES_IN_PRODUCTION.md](../character-system/GENERATED_BODIES_IN_PRODUCTION.md) |
| `appearance-not-drawn` | drawn | generated clothing and hair are not drawn by the production renderers | [../character-system/PRODUCTION_APPEARANCE.md](../character-system/PRODUCTION_APPEARANCE.md) |
| `procedural-stand-in` | drawn | without an identity model Three.js draws a cinematic member procedurally | [../character-system/GENERATED_BODIES_IN_PRODUCTION.md](../character-system/GENERATED_BODIES_IN_PRODUCTION.md) |
| `H1`, `H2`, `C10` | upstream | deformation correctives on real tracks; jumps; the C10 poses | [../character-detail/CARRYOVER.md](../character-detail/CARRYOVER.md) |
| `C5` | upstream | garment layer fit (e2e-02, sit pose) | [../character-detail/CARRYOVER.md](../character-detail/CARRYOVER.md) |
| `motion-running`, `motion-grasp` | upstream | the run gait is not validated; grasping beyond the reference scenario is not built | [../character-detail/CARRYOVER.md](../character-detail/CARRYOVER.md) |
| `hair-dynamics` | upstream | hair and secondary motion are approximate dynamics, not a physical hair simulation | [../character-detail/README.md](../character-detail/README.md) |

## Upstream engines and the activation path

`UPSTREAM_ENGINES` names the four validation-only engines a character depends on, each with its manifest's version and
contract (read through the engine registry), its production flag and `consumed: false`. The new production files import
none of these engines and no `modes.ts`; the test imports the four flag constants and holds `consumed` equal to each.
Nothing is activated in Part VI.

| Flag | Value | What would open it |
|---|---|---|
| `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` | `false` | first step: the Cycles consumer of the planner's level (a `lod` field in the scene contract, applied by the adapter after the build, constant per shot so nothing can pop), built behind the flag on testbeds and passing gate G-B4 (per identity at each level's distance, stills with and without it: silhouette IoU ≥ 0.98 on the object-ID matte, mean ΔE ≤ 2 on the character region, build and frame seconds measured three times, no saving claimed inside the run-to-run spread; a level that fails maps to "as built"). Then the plan checked against the renderer's own inspection, a per-project opt-in field, the hair items of the register closed or scoped out, the owner's visual review and approval |
| `PRODUCTION_RENDERERS_DRAW_APPEARANCE` | `false` | drawing fitted garments and hair in a production scene (both renderers), C5 passing for the look, an owner look approval on record |
| `PRODUCTION_STAGES_USE_DEFORMATION` | `false` | a corrective stack that passes H1 on full tracks and is no worse than the default on C10; the owner's approval |
| `PRODUCTION_STAGES_USE_MOTION` | `false` | the motion engine's own register (running, grasping); the owner's approval |
| `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` | `false` | the garment engine's own register (C5); the owner's approval |

When a flag opens, the run wiring reads the engine's activation from its manifest instead of the static table, and the
section that names the engine records what it consumed.

## Tests

- `tests/character-production.test.ts`: shape (ARCHIVE 001's cast read from its spec file; `testbed-generated-body`),
  states `needs-generation` → `ready` → `refused` with a temporary output directory, the refusal table through both
  functions, every character spec under `config/characters/`, one character cast twice, cast order, isolation and
  frozen records, key ⇔ shot key, the character-detail switch, models off → stand-in recorded, the upstream table
  against the four flags, the import boundary.
- `tests/character-production-rig.test.ts`: the bone list against the Blender modules a production run executes and the
  MakeHuman skeleton, with a negative control.
- `tests/character-production-blender.test.ts` (heavy; skipped without the generation Blender or the MakeHuman
  assets, as in CI): bodies A, B, A prepared in one process; A's geometry hash is the same both times and differs
  from B's. A ready body that fails C4 is refused before the body of a cast member before it is generated.
