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
- `src/pipeline/character-plan.ts`: the visibility, level-of-detail and dependency plan of a cast member computed from
  production data by the character-detail engine in validation mode (`fae.character.plan/1`,
  `fae.character.dependencies/1`); see [Visibility and level of detail](#visibility-and-level-of-detail).

**Status: wired (Stage III Part VI, global stage 4).** The render stage (`src/pipeline/stages/render.ts`) makes one
`prepareCharacters` call where it called `ensureGeneratedBodies` and `prepareIdentityModels` before: the same functions
in the same order, the same `models`, so no shot key or frame changes (the key gate of the change holds every shot key of
the repository's specs byte-identical). Its error stops the stage unchanged, before a browser opens; its record is the
run's `runs/<runId>/characters.json` (evidence, like the rest of the run journal). Preflight inspects the cast the same
way, read only (`characters.contract`, one finding per cast member), and QC reports the record (`character-contract`),
the run's continuity (`continuity`) and, only with `FAE_CHARACTER_DETAIL=validation`, the character plan
(`character-detail-plan`); see `src/pipeline/character-qc.ts`. `npx tsx src/cli/character.ts contract <project>` prints
the contract table of a spec, and `plan <project> [--shot S]` the plan a run recorded.

## The contract (`fae.character.production/1`)

One record per cast member. Each section holds ids, hashes and `id@version` references, never a copy of another
contract's data: no colour, body number, measurement or check of the library, the generator report or the scene
contract is in it (the tests check that the library's colours, names and descriptions do not appear).

| Section | What it holds | Where the referenced data lives |
|---|---|---|
| `identity` | cast id, library character id, `identityHash` of the drawn definition, `character@<engine version>` | `src/engines/character/characters.ts`, `src/engines/character/cast.ts` (`castCharacter`) |
| `body` | Three.js: the procedural library body. Cinematic: `none` (Three.js only), `makehuman-macro` (library build) or `generated` with the spec path, request hash, generator (`mh-skeletal@1.5.0`), state on disk (`ready`: the generator's reuse rule accepts the body, `to-generate`, `unreadable`: the spec or the report of an accepted body cannot be read; the request only when the spec can be), geometry hash and artefact id when it is ready | `src/pipeline/generated-bodies.ts` (`inspectGeneratedBody`), the body's `report.json` |
| `rig` | Three.js: the procedural runtime rig. Cinematic: the skeleton source (`makehuman:default.mhskel`) and its hash, the requirement (72 bones, hash of the list) and the check: `pass`, `fail`, `not-checked` (skeleton not installed) or `not-needed` (no Blender build for this member in this run) | [Rig compatibility](#rig-compatibility) |
| `animation` | the clips the run's shots give the member, the Cycles blockers per shot, the motion engine reference | `src/engines/cycles/contract.ts` (`cyclesBlockers`) |
| `deformation` | `renderer-native` skinning, no correctives; the deformation engine reference | `src/engines/deformation/` (validation only) |
| `appearance` | the costume per renderer (`library-outfit:<base>`; `<system>@<version>:<preset>`), the appearance file, its look approval key and approval state (`n/a`, `none`, `stale`, `approved`, `unreadable`), whether it is drawn (never, while `PRODUCTION_RENDERERS_DRAW_APPEARANCE` is `false`) | `src/engines/character/look-approval.ts`, `config/characters/look-approvals.json` |
| `hair` | Three.js: the procedural style (under its headgear); Cycles: covered by the sealed-suit helmet; no dynamics; the character-detail engine reference | `src/engines/character-detail/` (validation only) |
| `equipment` | headgear, gear ids, the cinematic helmet, the props held in the run's shots | the library outfit, the spec's `holding` |
| `visibility` | `lod: none`, `plan: off`: neither production renderer has a level of detail | [Visibility and level of detail](#visibility-and-level-of-detail) |
| `collision` | the locomotion version the feet follow, the interactions (`tablet-grip:read@1.0.0`, `held:flashlight`, `kinematic:press`), the garment physics reference | `src/engines/character/interaction.ts` (`TABLET_GRIPS`) |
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
| 6. Configure visibility and level of detail | recorded as `lod: none`: no production renderer has one; with `FAE_CHARACTER_DETAIL=validation` the plan can be computed from the shot (`shotPlanFromContract`, `shotPlanFromSamples`) and is never handed to a renderer | both |
| 7. Prepare supported animation inputs | the clips per member, `cyclesBlockers` (actions the Blender acting library does not perform) | both |
| 8. Deformation and simulation dependencies | recorded as references to the four validation-only engines, each `consumed: false`: nothing is simulated in a production; `staticDependencyPlan` states what the visible components would need against what each renderer provides (`unmet[]`) | both |
| 9. Prepare renderer-compatible data | `prepareIdentityModels` (identity assets for Three.js when `threejs.cinematicIdentities` is on), `identityAsset` names | inspect predicts; prepare builds |
| 10. Character-level validation | `castBodyIssues`, `castAppearanceIssues`, the gates of the generated body (C1, C4 refuse; C10 is reported), the rig check | both |

A cast with a generated body is prepared twice in a run: in the stage `bodies`, before anything is drawn (the bodies alone,
made and measured; the spec and the preflight are then checked again when a foot was measured for the first time), and in
the render stage, which finds them ready and builds the identity models.

`prepareCharacters` keeps the render stage's order: the cast checks, the rig check, the gates of every generated
body that is ready and a generation report that cannot be read first (a refusal stops the run before anything is built), then `ensureGeneratedBodies` when a cast
member has a body, then `prepareIdentityModels` when a shot of the run is drawn by Three.js. A body is ready when the
generator would use it again (the same request, generator version, Blender, generator sources and asset files:
[GENERATED_BODIES_IN_PRODUCTION.md](../character-system/GENERATED_BODIES_IN_PRODUCTION.md), step 3). A ready body whose
report fails C1 or C4 is final (`ensureGeneratedBodies` would not regenerate it), so it is refused at once; with the
render stage's order alone, the bodies of the cast members before it would be generated first. The report of any other
body is not read: it belongs to a body the run makes again, and a refusal of the new one becomes a `cast[].body`
refusal. Two runs that need the same body take turns: one generates it, the other waits and uses it. An abort of the
run ends that wait or stops the Blender of either step, and the abort reason is thrown. Any failure that is not a refusal
(no Blender, a crashed generation) is passed on unchanged.

`inspectCharacters` generates and builds nothing. For a generated body on disk the reuse rule compares the Blender it was
made with: an explicit one (`FAE_BLENDER`, `cycles.blender`) is started with `--version` for each such body (1.7 s
measured), the pinned one is known without a start. It does not look for a Blender that could build an identity model:
with identity models on it names the model a run would use and says whether it is built (`modelReady`); a run without a
usable Blender would then stand the member in procedurally, and the preparation record says so.

## Refusals

A refusal names the cast member, the field, the reason (the existing function's own words) and a remedy.
`prepareCharacters` throws all of them together as one `CharacterPreparationError`, a `PermanentError` (retrying cannot
fix a spec); `inspectCharacters` puts them in the contracts (`validation.state: refused`) and in the record.

| Field | Refused when | Remedy |
|---|---|---|
| `cast[].character` | the library has no such character | cast a library character |
| `cast[].character`, `cast[].body` | a shot of the run draws the member from its cinematic body, and the foot in its measurements is missing or of another build of the body (locomotion plan only) | `npm run fae -- characters measure`, then commit the measurements; a generated body is measured by the next run |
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

`PRODUCTION_RIG_BONES` lists the 72 bones that the Blender modules of a production run address by name: the scripts
of a Cycles shot (`src/engines/cycles/blender/render_contract.py`) and of an identity model (`identity_asset.py`) and
every module they import (`cyclesSourceFiles`, the closure the shot cache key follows), among them `acting.py`,
`legs.py`, `locomotion.py`, `pose.py`, `grip.py`, `costume.py` and `secondary.py`. The parity-only modules
render_contract.py loads by name (`parity.py`, `pose_source.py`) are not read. The bones: the spine, neck and head, the
clavicles, shoulders, arms, wrists, metacarpals and the fifteen finger bones of each hand, the legs and feet, and the
toe bone whose head is the MTP joint the locomotion plan bends the toes about (`toe3-1`, `legs.py`).
`tests/character-production-rig.test.ts` extracts every bone literal from those modules (the side placeholders
expanded; `costume.py`'s zone prefix tables are prefixes, not bones; `identity_asset.py`'s eye lookups are behind a
membership test; `render_contract.py`'s `'root'` and `'pelvis'` are keys of the contract's locomotion frames) and holds the list equal to it, and checks that the list is a subset of the MakeHuman default skeleton
(`tests/fixtures/motion/makehuman-rig.json`, 163 bones). Before this check, a skeleton without one of these bones failed inside Blender with a `ValueError`.

The check runs for a cinematic cast member only when a Blender build uses the skeleton in this run: a generated body, a
Cycles shot, or an identity model for a Three.js shot. Without the MakeHuman skeleton it is `not-checked` (stated,
not passed); a skeleton that lacks a required bone, or cannot be read, is a refusal.

## Keys

The contract key is a hash of the schema and the `identityHash` of the drawn definition (`castCharacter`): the library
entry, its cinematic build, the generated body's request and the keys of the generator's sources and asset files. It changes exactly when the character part of `visualShotKey`
(`src/pipeline/cache.ts`) changes, since both hash the same definition; the tests hold "contract key differs ⇔ shot key
differs" over a set of variants. The renderer-side salts (the identity model name, the Cycles adapter sources) stay in
the shot key and in `renderers`. An appearance is not in the key: it is refused and never drawn.

The drawn definition names the generated body's `body.blend` as `output/_characters/…` wherever `FAE_OUTPUT_DIR` puts
the output directory, so the contract keys and the shot keys do not depend on it.

The character-detail switch (`FAE_CHARACTER_DETAIL=validation`) changes no contract and no key.

## Visibility and level of detail

Neither production renderer has a level of detail: every character is drawn at full detail (limitation `lod-none`).
The contract states `lod: none` and `plan: off`. The Part V visibility and level-of-detail planner of the
character-detail engine gets its production input from `src/pipeline/character-plan.ts`: in validation mode a run may
compute the plan of each cast member from the shot it renders. The plan is a validation record: nothing is handed to a
renderer, no shot key, cache key, frame or default changes, and the renderers still draw full detail. A run with
`FAE_CHARACTER_DETAIL=validation` computes it in QC (`character-detail-plan`: a Cycles shot from its scene contract, a
Three.js shot from its framing samples, each cross-checked against the framing samples, gate G-B3 reported with its
numbers and not turned into a verdict) and adds it to the run's `characters.json` as `detail`. The check fails only when
a plan cannot be computed; preflight `characters.detail` refuses the mode for ARCHIVE 001–003 before the run, and the
engine's gate refuses it again. Without the variable no run loads the engine.

**The gate.** `src/pipeline/character-plan.ts` is the only production module that loads the character-detail engine,
and it loads it only by a dynamic `import()` after a cheap gate. `characterPlanner({ projectId, env })` reads the
engine's run-mode variable from its manifest through the engine registry (`FAE_CHARACTER_DETAIL`); unset, empty or
`disabled` returns `{ mode: 'disabled' }` without importing anything. Any other value loads the engine and passes
through its own gate (`resolveDetailMode`), which throws for ARCHIVE 001–003 with any mode but `disabled`, for
`production-opt-in` from the environment and for an unknown mode. A mode that would feed a renderer is refused by the
module too. `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` stays `false`; the engine's manifest and version are unchanged.

**What a planner does** (all pure apart from reading the reference rig once):

| Function | Input | Output |
|---|---|---|
| `castCoverage(def, renderer)` | a library character | the worn items the renderer draws, in the engine's canonical regions. Three.js: the library outfit (`OUTFIT_COVERAGE` per outfit family; headgear through the engine's `legacyHeadgearItems`, which reproduces the builder's own `coversHair`/`coversFace` for every library character); Cycles: `SEALED_SUIT_COVERAGE` (suit shell neck to boots, gloves, boots, a helmet with an opaque visor sealed onto the suit) |
| `staticDependencyPlan(def, renderer)` | a library character | the engine's coverage and dependency graph over eight views of the rest pose (front, left, back and right at full-body distance, the mouth closed and at 12°): per component its most visible state, class and whether the graph simulates it; against `RENDERER_PROVIDES` (neither renderer simulates anything or has a level of detail), `unmet[]` names each simulation the graph would use and what the renderer draws instead |
| `shotPlanFromContract(contract, cast)` | a Cycles scene contract (camera samples, the cast member's root track) | the engine's whole-shot plan (`planShot`): per-frame visibility, the level schedule with hysteresis, hold, prewarm and crossfade, the engine's relative cost against full detail, and `unmet[]`; `basis: 'scene-contract'`, `pose: 'standing-proxy'` |
| `shotPlanFromSamples(framing, cast, size, opts)` | the run's framing samples (`FAE.inspect` at 25, 50 and 75 % of a Three.js shot) and the shot's field of view | a plan per sample, without the schedule; `basis: 'sampled-runtime'`, `pose: 'facing-camera-proxy'` |
| `crossCheck(plan, framing)` | a plan and the framing samples of the same shot | gate G-B3 (below) |

A record (`fae.character.plan/1`) carries the project, shot, cast member, renderer, basis, pose, mode,
`feedsRenderer: false`, the engine and contract versions, the coverage, the stated assumptions, per component the
frames per state, level and class, the enclosed and simulated frames and the level changes, the schedule's
transitions, `unmet[]`, an input key and the digest of the engine's deterministic plan (`planDigest`), both
`hashOf('stable-strict', …)`. The same inputs give the same JSON; casts planned on one shared engine cache, in either
order, give the digests of fresh caches.

**Assumptions, stated in every record.**

- The body is the reference rig (`tests/fixtures/motion/makehuman-rig.json`, the CC0 MakeHuman default skeleton
  rebuilt for the body `e2e-01-standard`, stature 1.75 m, the rig the engine's body proxies were measured on), scaled
  to the character's height and stood at its root track with its heading (`pose: 'standing-proxy'`). A seated,
  crouching or leaning character is lower on screen than planned; gate G-B3 measures the difference instead of
  assuming it.
- The set and the other characters are not occluders. The engine's camera has no roll; the record gives the largest
  roll of the contract's camera from it (0.05° on S03). The mouth is closed.
- Runtime coordinates (Y up, a character faces +Z at heading 0, (sin h, 0, cos h) at heading h) become the engine's
  (Z up, facing −Y) by (x, y, z) → (x, −z, y), the mapping the Cycles adapter uses for the same contract.
- The sampled-runtime basis has no camera of its own: it fits a level camera to each sample's head position and
  head-to-feet height, with the character facing it (the face is planned seen, the most demanding case). Its head
  offset and height ratio against the same samples are therefore exact by construction; only its in-frame flags of the
  chest and feet are independent. A sample in which the runtime saw the character but no such camera exists (no head
  position, no positive height, or a solution with the head or feet at or behind the camera) is not planned: the
  record lists it in `frames.unfitted` and `crossCheck` in `unplanned`, so it is neither planned as unseen nor
  compared. The camera is level: a steep high or low angle projects a shorter head-to-feet height, so the fitted camera
  stands further away than the real one and the planned levels can be coarser (measured on a synthetic shot, 1.5 m
  from the character and pitched 60° down: suit and helmet at L0 in the scene-contract plan, L1 in the sampled one;
  at 3 m both give L1).

**What the plan says for the production characters.**

- *Sealed suit (every Cycles cast member):* face, eyes, teeth, hair and the other head components are enclosed on
  every frame (`contained`, level `off`), the body, hands and feet are occluded, no hidden component needs a simulation
  (no `hidden-simulation-relevant` frame). The one simulation the engine's graph would use is the visible suit's cloth
  simulation: Cycles draws the suit shell skinned to the rig (costume.py), so `unmet` names `clothing`. The brief's
  "sealed suit → no simulation needed" holds for everything the suit hides, not for the suit itself.
- *Visible long hair (Three.js, `ana-petrov`, ponytail, no headgear):* the hair is visible and the graph simulates it;
  `unmet` names the hair simulation and says that Three.js draws a static procedural hair mesh. Under headgear that
  covers the hair (`coversHair`) the builder builds no hair at all, and `unmet` says so: a ponytail the engine sees
  below a helmet rim (`mira-solberg`) is not drawn.
- *Level schedule on a real shot:* on `testbed-hybrid-control` S03 (90 frames, 28 mm, two sealed-suit characters about
  3.9 to 4.8 m from the camera) no component changes level: the suit at L1, the helmet at L1 (operator) or L2
  (security), everything else off (sealed or occluded). A synthetic dolly from 10 m to 4.5 m crosses one threshold and
  gives exactly one transition (helmet L2 → L1, prewarmed 12 frames); the dolly out leaves L1 later (hysteresis); no
  level run is shorter than the hold.

**Gate G-B3** (pre-registered): the plan against `FAE.inspect` on every sampled frame. In-frame flags of head, chest
and feet are compared only where the plan's point is clearly inside (|NDC| ≤ 0.9) or clearly outside (|NDC| ≥ 1.1,
or behind the camera); the projected head-to-feet height must be within ± 10 %. The plan's points: the head is the
centre of the engine's scalp proxy (the runtime takes the skull's centre), the chest the spine at 0.705 of the height
(the runtime's pelvis, spine and chest proportions), the feet the root on the floor. The head offset on screen is
reported, not gated. Numbers are reported whatever they are; the tolerance is never widened. The comparison with the
object-ID matte silhouette and the real-run numbers belong to the run wiring's renders.

Measured on the committed S03 fixture (scene contract and framing samples of one session at the base commit) and on a
scratch S02 fixture of the same session:

| Shot / cast | Basis | Flags agreed / compared (in the band) | Height ratio plan / runtime | Head offset (NDC) |
|---|---|---|---|---|
| S03 operator | scene-contract | 9 / 9 (0) | 1.042, 1.043, 1.043 | 0.058, 0.061, 0.063 |
| S03 security | scene-contract | 9 / 9 (0) | 0.997, 1.012, 1.017 | 0.026, 0.026, 0.045 |
| S02 researcher | scene-contract | 9 / 9 (0) | 0.993, 0.993, 0.992 | 0.003, 0.008, 0.005 |
| all three | sampled-runtime | 9 / 9 (0) each | 1.000 (by construction) | 0 (by construction) |

On the scene-contract basis the S03 operator (who performs `press` in the shot) is about 4 % taller on screen in the
plan than in the runtime, and its head is about 0.06 NDC from where the runtime drew it: within the gate, and the size
of difference the standing proxy against the runtime's pose is expected to make (not analysed further here).

## Limitations

Each limitation also carries the text of its source the statement rests on (`quote`); the tests check that the source
holds it.

| Id | Scope | Statement | Source |
|---|---|---|---|
| `lod-none` | drawn | no level of detail in either production renderer | this page |
| `sealed-suit-only` | drawn | the cinematic build dresses every member in the sealed suit (helmet on, no uncovered face or hair) | [../character-system/GENERATED_BODIES_IN_PRODUCTION.md](../character-system/GENERATED_BODIES_IN_PRODUCTION.md) |
| `appearance-not-drawn` | drawn | generated clothing and hair are not drawn by the production renderers | [../character-system/PRODUCTION_APPEARANCE.md](../character-system/PRODUCTION_APPEARANCE.md) |
| `procedural-stand-in` | drawn | without an identity model Three.js draws a cinematic member procedurally | [../character-system/GENERATED_BODIES_IN_PRODUCTION.md](../character-system/GENERATED_BODIES_IN_PRODUCTION.md) |
| `H1` | upstream | deformation correctives keep to the motion of the skin on the three tracks of their rule; not measured on the tracks of motion engine 0.4.0 | [CHARACTER_CARRYOVER.md](CHARACTER_CARRYOVER.md) |
| `H2` | upstream | jumps of the correctives explained for the measured worst steps only | [../character-detail/CARRYOVER.md](../character-detail/CARRYOVER.md) |
| `C10` | upstream | most generated bodies do not pass C10 in every pose as they are drawn; with the positions of the deformation engine, which no production uses, 381 of 384 checks pass (every one on the three e2e bodies) | [../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md) |
| `C5` | upstream | garments carried by the skinning alone fail the layer fit; the fitted ones pass it in the reference poses, and no production uses them | [../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md) |
| `motion-running`, `motion-grasp` | upstream | the motion engine's run is a validation gait, not the run that productions draw; grasping beyond the reference scenario is not built | [../character-detail/CARRYOVER.md](../character-detail/CARRYOVER.md) |
| `hair-dynamics` | upstream | hair and secondary motion are approximate dynamics, not a physical hair simulation | [../character-detail/README.md](../character-detail/README.md) |

## Upstream engines and the activation path

`UPSTREAM_ENGINES` names the four validation-only engines a character depends on, each with its manifest's version and
contract (read through the engine registry), its production flag and `consumed: false`. The contract files import
none of these engines and no `modes.ts`; the test imports the four flag constants and holds `consumed` equal to each.
The one production module that loads one of them is `src/pipeline/character-plan.ts`, by a dynamic `import()` of the
character-detail engine after its gate (validation mode only). Nothing is activated in Part VI.

| Flag | Value | What would open it |
|---|---|---|
| `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` | `false` | first step: the Cycles consumer of the planner's level (a `lod` field in the scene contract, applied by the adapter after the build, constant per shot so nothing can pop), built behind the flag on testbeds and passing gate G-B4 (per identity at each level's distance, stills with and without it: silhouette IoU ≥ 0.98 on the object-ID matte, mean ΔE ≤ 2 on the character region, build and frame seconds measured three times, no saving claimed inside the run-to-run spread; a level that fails maps to "as built"). Then the plan checked against the renderer's own inspection, a per-project opt-in field, the hair items of the register closed or scoped out, the owner's visual review and approval |
| `PRODUCTION_RENDERERS_DRAW_APPEARANCE` | `false` | drawing fitted garments and hair in a production scene (both renderers), C5 passing for the look, an owner look approval on record |
| `PRODUCTION_STAGES_USE_DEFORMATION` | `false` | a corrective stack that passes H1 on full tracks and is no worse than the default on C10 (the default itself since engine 0.7.0, on the three tracks of its rule); a production stage that consumes it; the owner's approval |
| `PRODUCTION_STAGES_USE_MOTION` | `false` | the motion engine's own register (running, grasping); the owner's approval |
| `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` | `false` | the garment engine's own register (C5); the owner's approval |

`UPSTREAM_ENGINES` is derived from the manifests' `activation` (every run-mode engine, in the registry's order, with
`consumed` equal to `activation.production`); the static table it replaced is held equal by a test. When a flag opens,
`consumed` follows the manifest, and the section that names the engine records what it consumed.

## Tests

- `tests/character-production.test.ts`: shape (ARCHIVE 001's cast read from its spec file; `testbed-generated-body`),
  states `needs-generation` → `ready` → `refused` with a temporary output directory, the refusal table through both
  functions, every character spec under `config/characters/`, one character cast twice, cast order, isolation and
  frozen records, key ⇔ shot key, the character-detail switch, models off → stand-in recorded, the upstream table
  against the four flags, the import boundary.
- `tests/character-plan.test.ts`: the gate (disabled never calls the injected importer; every ARCHIVE id with the
  variable set throws, so do `production-opt-in` and an unknown mode), coverage against the Three.js builder's own
  flags for every library character, the chest share against the builder's proportions, the sealed suit and the
  visible long hair against `RENDERER_PROVIDES`, the pose convention (a rotation, facing and left side per heading),
  the whole-shot schedule on S03 and a synthetic dolly (frame by frame in any order equals the whole shot, the hold,
  one transition, cache order, identical JSON), gate G-B3 on S03 with negative controls, unfitted samples listed and
  not compared, and the one-importer boundary: under `src/pipeline`, `src/core`, `src/lib` and the renderer engines the
  engine's folder appears in code only in `src/pipeline/engines.ts` (the manifest) and inside `import(` in this module,
  read from the TypeScript syntax tree so comments do not count, and with relative specifiers resolved from the file
  that holds them (inside `src/engines` a sibling engine is reached by `../character-detail/…`).
- `tests/character-production-rig.test.ts`: the bone list against the Blender modules a production run executes and the
  MakeHuman skeleton, with a negative control.
- `tests/character-production-blender.test.ts` (heavy; skipped without the generation Blender or the MakeHuman
  assets, as in CI): bodies A, B, A prepared in one process; A's geometry hash is the same both times and differs
  from B's. A ready body that fails C4 is refused before the body of a cast member before it is generated.
