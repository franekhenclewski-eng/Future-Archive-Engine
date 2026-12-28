# Character engine

**Purpose.** Recurring characters that stay consistent across shots and films: definitions (body, outfit, helmet,
gear), locomotion (the contact-space plan and its foot-contact metrics), and the in-browser rig and clips.

## Public interface (`src/engines/character/index.ts`)

| Export | Meaning |
|---|---|
| `characters`, `CharacterDef`, `OUTFIT_BASES`, `HEADGEAR`, `GEAR` | the character library (part of every render cache key that shows the character) |
| `planShot`, `planInputs`, `planShotCharacters`, `sampleAt`, `rootAt`, `contactSchedule`, `footstepEvents`, `speedBand`, `runLimits`, `PLAN_DEFAULT_WALK_SPEED`, `LOCOMOTION_VERSION`, `LOCOMOTION_LABEL` | locomotion 2.0.0: the contact-space plan of a shot and what is read from it ([../FOOT_CONTACT.md](../FOOT_CONTACT.md), [ADR-050](../production/adr/ADR-050-locomotion-plan.md)); `gaitParams` holds the gait parameters the motion engine shares |
| `FOOT_CONTACT_LIMITS`, `CONTACT_METRICS_VERSION`, `measureContact`, `summarizeContact`, `FootContactSummary`, `skateSeries`, `penetrationOf`, `plannedError` | the foot-contact metrics 2.8.0 (`contact-metrics.ts`), which compare the drawn boot with the plan, and the owner's limits |
| `CONTACT_VALUES`, `contactValueText`, `footContactIssues` | the foot-contact values with their limits in words (`contact-text.ts`): one text for QC and for the warning of a shot |
| `loadMeasurements`, `referenceMeasurements`, `legChainFor`, `bodyMeasurementsFile`, `cinematicFootSource` | the measured bodies (`measurements.json`, or the file of that name beside a generated body), the leg chain of a definition, and what the plan knows of a cinematic foot: `measured`, `estimated` or `procedural-fallback` |
| `identityAssetName`, `identityAssetBase`, `identitySourceHash`, `IDENTITY_SOURCES` | the name of an identity build and what it is made from (`identity-build.ts`): the key of the identity assets of the Cycles engine and of the measurements |
| `characterSystem` | internal Stage 2 (global stage 3) character system namespace (`system/index.ts`): spec schema, `resolve`, proportions, fingerprints, props, gate |

`./runtime/*` (rig, outfits, clips) is imported only by the render runtime bundle.

`./system/*` is the internal Stage 2 (global stage 3) universal character system: specification schema, proportions,
building blocks, layered fingerprints, props and holds, character gate. Pure TypeScript, no renderer imports (the
runtime's `appearance-view.ts`, `appearance-materials.ts` and `grasp-view.ts` import types from it only). See
[../character-system/README.md](../character-system/README.md). Who imports it (checked 2026-12-20):

- **The production run**, through this engine's `cast.ts` and `look-approval.ts`: `castCharacter`, `castBodyIssues`
  and `generatedBodyRef` resolve a generated body (`cast[].body`) with `parseCharacterSpec`, `resolve`, `bodyRequest`
  and `BODY_PROVIDERS`; `castAppearanceIssues` and `lookApprovalKey` check an appearance (`cast[].appearance`) with
  `appearanceIssues` and `fingerprints`. Their callers on the run path are the story validator
  (`src/engines/story/validate.ts`, every spec), `src/pipeline/character-production.ts` (the render stage's
  `prepareCharacters`), `src/pipeline/generated-bodies.ts`, and the `castCharacter` callers (`preflight.ts`,
  `cache.ts`, `render-config.ts`, `production-plan.ts`, `continuity.ts`, `character-qc.ts`, `identity-models.ts` in
  `src/pipeline`, and `src/engines/cycles/contract.ts`). `src/pipeline/body-generation.ts` (a `run` module, reached
  through `generated-bodies.ts`) imports the system directly: `generateBody` builds the body request with
  `parseCharacterSpec`, `resolve`, `bodyRequest` and `BODY_PROVIDERS`, and `judge` checks the generated body with the
  system's C1, C4 and C10 checks.
- **Loaded only behind a gate:** character-detail (`coverage.ts`, `regions.ts`, `identity.ts`,
  `hair/representations.ts`). The QC stage's character plan (`src/pipeline/character-plan.ts`, one declared, gated
  `import()`, called through `characterChecks` and `runDetailPlan` of `src/pipeline/character-qc.ts`) loads it when
  `FAE_CHARACTER_DETAIL=validation`, for any project: the engine's own gate then refuses ARCHIVE 001–003. With the
  variable unset or any other value, QC does not load it.
- **Engines a production does not load:** motion (`grasp.ts`, `interaction.ts`, `scenario.ts`, `fingerprint.ts`) and
  `src/engines/physics/skeleton.ts`. `src/pipeline/engines.ts` imports only their manifests.
- **Commands and validation harnesses:** `src/cli/character.ts`, `src/cli/deformation.ts`, `src/cli/detail.ts`, and
  the `harness` modules of `src/pipeline` (`appearance`, `appearance-compare`, `character-e2e`, `exchange`,
  `grasp-render`, `storyboard-test`, `visual-benchmark`, `visual-quality`; roles in
  `tests/architecture-production.test.ts`).

So every production run loads the system, and its run path above calls it only for a cast member that names
`cast[].body` or `cast[].appearance`; with `FAE_CHARACTER_DETAIL=validation` the QC stage also loads it through
character-detail. None of the three committed films names a body or an appearance: they are protected productions,
and the validator refuses a body or an appearance for them. An approved appearance is still refused, because the
production renderers do not draw generated clothing and hair (`PRODUCTION_RENDERERS_DRAW_APPEARANCE` is false).

## Dependencies

render (catalog anchors, runtime build context, textures — same bundle), core.

## Errors and logging

Unknown characters or anchors are caught by the story validator before rendering. The rig throws on an unknown
clip id (logged as a browser error for that shot).

## Look-dev

`src/cli/lookdev-cast.ts` places every cast definition in the lab set, renders acting and close-up stills (hands,
visor, back view, device operation) and tiles them into `output/_lookdev/cast/sheet.jpg`. Usage:
`npx tsx src/cli/lookdev-cast.ts [preview|final]` (the newest figures; `--as-production`: those of a film today). [../lookdev-cast.jpg](../lookdev-cast.jpg) is a dated sheet:
it was committed with the tool on 2026-12-03 (character system v2) and has not been re-rendered since, so later
character changes are not in it.

## Tests

`tests/character.test.ts`. Locomotion 2.0.0:

- the plan: `tests/gait-plan.test.ts`, `tests/gait-purity.test.ts`, `tests/gait-transitions.test.ts` (corners, starts, speed
  changes, balance steps, kneeling, crouching, one motion through all of them), `tests/gait-knees.test.ts` (the knees, the feet, the
  pelvis and the timing of steady steps against recorded walkers, both knees of every landing from a start over a corner to a stop,
  the least drop of the pelvis, a step in place, a kneel, a crouch and a recoil), `tests/gait-steps.test.ts` (walks over the steps of
  every set, what is refused, the ankles and the lift of the leg against people's, up and down, and the metrics on a tread), `tests/gait-run.test.ts` (the run: steps,
  flights, pelvis, change of gait, what is refused, the metrics of a flight), `tests/open-ground.test.ts` (the dunes),
  `tests/locomotion-seated.test.ts` (sitting, sitting down, getting up), `tests/locomotion-determinism.test.ts`,
  `tests/locomotion-validate.test.ts`;
- the drawing: `tests/locomotion-drawn-boot.test.ts` (vertices of the drawn boot and the drawn knee, on the procedural rig and
  on a skinned model; helpers `drawn-sole.ts`, `skinned-rig.ts`), `tests/boot-shaft.test.ts` (the shin stays in the shaft of the drawn boot),
  `tests/locomotion-runtime.test.ts`,
  `tests/character-purity.test.ts` (a pose depends on its time only, also when characters aim at each other), and for Blender
  `tests/cycles-locomotion-blender.test.ts`;
- the measurement: `tests/contact-metrics.test.ts`, `tests/foot-contact-drawn.test.ts` (a correct walk passes; raised, sliding,
  tilted, missing and hidden feet fail; the drawn knees within 0.5° of the plan and in the recorded range, as
  `tests/cycles-locomotion-blender.test.ts` does; the table is `tests/helpers/recorded-walkers.ts`), `tests/foot-contact.test.ts`
  (the payload and the shot key);
- the measured body: `tests/measured-foot.test.ts`, `tests/identity-knee.test.ts`, `tests/identity-sole.test.ts`.

## Changelog

- 3.1.1: sits ([../FOOT_CONTACT.md](../FOOT_CONTACT.md), "Which way it sits"). No export and no shot key changes: every
  committed sit runs from second 0.
  - Every `sit` is judged by one heading: the back to the seat, or over the seat what a `turn` (or something faced for
    more than 1.2 s) says that goes on through the sit, else the character's own. A `turn` that began 0.4 to 0.9 s before a
    sit over the seat left the figure on its old heading, up to 162° off the turn; it is refused, with the action
    at fault and the first start that works.
  - A refused sit names a start that works in more cases: together with what begins with it, before the action that holds the
    character away, for a second sit soon after the first, and with the time that it has to last where the authored end is too
    early for one of the starts that are named.
  - A `turn` that begins while the character still looks at the same place no longer ends with that look for a sit after it.
  - What begins in the last 1.2 s before a sit (was 0.4 s) and goes on through it no longer turns the character away from its
    seat: it sat down up to 20° askew when the work beside the chair began 0.45 to 1 s before, or was refused.
  - A run with only just room for its two flights after a slow walk no longer takes the hips 16 cm down (19 round a corner)
    in the step before it: the walk takes one step more or less where that makes the room.
  - A sit that is written for before its walk comes to rest is judged as the character stands, by what was asked of it until
    then: its refusal names a start, and a character that the walk's last steps have turned as asked sits down.
  - A cast member's character or appearance file that is not valid, or no JSON at all, is named in one line, path and reason.
- 3.1.0 — close-out of global stage 4 (Part VI). Contract unchanged. **The clothes of the procedural figure bend with its
  trunk** (`runtime/garment.ts`): the cloth of the trunk is one surface from the hem to the neck, skinned to bones of its own that
  follow the joints; zip, harness, lanyard, pockets, badges, tool and radio take their place from the cloth under them. Before, a
  bent back opened a ragged band between a stiff jacket and its stiff skirt. The locomotion plan takes the slope of open
  ground from the seed of the scene. Every Three.js picture with a procedural figure changes.
- 3.0.0 + contract 2.0.0 — Stage III Part VI (global stage 4), P0 locomotion ([ADR-050](../production/adr/ADR-050-locomotion-plan.md)).
  The versions 2.9.0 and 2.10.0 and the contracts 1.6.0 and 1.7.0 named steps of this work and were never released.
  **Breaking:** `measureFootContact` and its types, the joint measurement of contact models 1–3 (`foot-contact.ts`), are gone;
  `measureContact` of the entry is the measurement of the contact metrics. The planted-foot IK of contact models 2 and 3
  (`runtime/contact.ts`) is gone from the runtime. **Legacy locomotion 1.0.0 is removed** (2026-12-23; ADR-050, decision 26):
  `evaluateLocomotion`, `footstepTimes`, `legacyHeadingAt`, `legacyContactSchedule`, `STEP_LENGTH` and `DEFAULT_WALK_SPEED` of the entry
  (`locomotion.ts`), the frozen controller (`runtime/legacy-controller.ts`), the leg motion of the walk clip and the list of the
  productions that kept them. Whoever read a step time reads `footstepEvents`, and the root of a walk is `rootAt`.
  - **The plan** (`gait/`): the pure contact-space plan of a character in a shot. `planShot` (`locomotion-shot.ts`) builds its
    input from the spec, reads the measured leg and foot itself (`measuredLegFor`) and keeps the last 64 plans by the hash of
    their inputs. `gait/profile.ts` has the speed levels of a walk (`pace`); `gait/flight.ts` finds the steps on the way of a
    walk, puts one print on every tread and fits the phase, the speed zone and the climb of the root to them
    (`PlannedWalk.climb`, `Stance.support`, `Stance.swing`, `PLAN_STEPS`; its `landing` and `pushOff` hold the ankles,
    `turnedBy`, `raisedBy`, `tuck`, `late`, `early` and `lead` the leg that swings, to people's on steps; a tight corner is a speed
    zone too); `gait/run.ts` finds the changes of gait on the way, gives the running steps
    their flights (negative double support) and the pelvis its parabolas and springs (`runBob`; `PlannedWalk.run`, and `pace`
    and `flight` of a sample); `gait/acting.ts` plans balance steps, kneels and crouches; `gait/sitting.ts` plans every `sit`
    (`CharacterPlan.sits`; `PlanSample.seat`, the weight of the seat, and `lean`).
    `leadHeels` (`gait/standing.ts`) starts a heel earlier that must rise further before a step in place.
    Issue codes: [../FOOT_CONTACT.md](../FOOT_CONTACT.md#what-the-validator-reports). `gaitParams` holds the gait parameters, moved
    from the motion engine with the same values.
  - **Straight legs.** The plan follows the pitch of the foot, its place under the hip and the bend of the loaded knee of recorded
    walkers (Fukuchi, Fukuchi and Duarte 2018), as laws over the Froude number of the moment (`gait/params.ts`). The heel of a rear
    foot is as high as its own leg needs when the other foot lands (`pushOffOf`). A walk that is given a slow speed takes the longer
    steps of recorded slow walkers (`slowWalk`) and stops over a time counted in them (`stopStretch`). The hips are the highest
    smooth curve over the whole plan that both legs reach (`leastDrop`): they come down only as far as the feet need, and turn
    upward no faster than recorded. A leg may reach 0.999 of its length in a walk (`PLAN_REACH`, knee 5°) and 0.9962 standing
    (`STAND_REACH`, knee 10°). `LEG_REACH` 0.985 is the motion engine's own.
  - **Open ground** (`gait/ground.ts`): `Footprint.tilt`, `PlannedWalk.ground`, `FloorSample.slope`, the issue `steep`.
    `floorSampler(envId, seed)` and the memo of the plans know the seed of the scene (`src/core/scenes.ts`; the shot's until the close-out of Part VI); a set without open ground ignores it, so the plan of
    such a shot does not depend on the seed.
  - **The body:** `body-geometry.ts` owns the proportions and boot dimensions and what `runtime/outfits.ts` draws around the
    knee (`KNEE`: cap, folds, ribs, pad) and the leg looseness; `kneeOutline` and `kneelingKnee` turn it into `leg.knee`, the
    height of the knee joint over the floor in a kneel on the toes. `MeasuredLeg.knee` and `ReferenceMeasurements.knee` hold
    the outline of an identity.
  - **The measured bodies** (`measurements.ts`, `measurements.json`, moved from `src/pipeline/reference-measurements.ts`): rest-pose
    leg and foot of the characters and of the generated bodies that committed specs name (`generated`). `identity-build.ts` holds
    the name of an identity build (it was the Cycles engine's); the record of the build that is drawn is preferred over
    an older committed one, and a foot of another build is `estimated`. `staleMeasurements` reports a record without foot, leg or
    sole, and one taken on another build. `legChainFor` is the leg chain of staging.
  - **The drawing:** `runtime/character.ts` draws every character from its plan and refuses an identity model without
    its measured foot. `runtime/skinned.ts` takes the rest of the foot and toe bones from the bind matrices, turns
    the toes about the plan's MTP line, draws thigh and shin as the bind pose has them and places the knee with the plan's
    `kneeOf`, bent the way the foot points on the level (`soleYaw` in `gait/frame.ts`: square to the hinge of the heel, so a heel that
    rises on a side slope does not turn the knee). The arms swing against the legs. `runtime/cast-stage.ts` reads the targets on other characters from their rigs
    posed at t and settles characters that aim at each other in six passes. Fix: `point` and `examine` read the shoulder's
    and the eyes' world position from the frame rendered before (0.6 to 1 m off at the wrist). No ARCHIVE film uses either.
    The shaft of the procedural boot goes with the shin, up to the height of the shaft, and the foot with the sole: a stiff shaft on
    the foot let the shin lean 36 to 54° out of it on steps and in a run (`BOOT` in `body-geometry.ts`).
  - **One upper body for both renderers.** `RUN_UPPER` and `runClip` in `runtime/clips.ts`, blended with `walkClip` by the `pace` of the
    sample; `locomotion.py` has the same numbers, as for `WALK_UPPER` (`tests/cycles-locomotion-contract.test.ts`). The chest turns with
    the arms (`chest` in both tables, 11.5° in a walk and 12.8° in a run, to each side of the way). Blender swung the arms by the speed
    relative to the shot's cruise and bent the front elbow to 52° (the front forearm hung up to 28° further forward), and turned the
    chest by the pelvis, which in a walk comes an eighth of a cycle after the arms: the wrists were 41 mm apart in a walk and 49 mm in a
    run.
  - **Contact metrics 2.8.0** (`contact-metrics.ts`): drift, lift and penetration of drawn vertices of the sole, and of the knee
    that a kneel rests on; the IK error of the ankle, the knee and every followed vertex in every frame, against the plan; the
    drag of a swinging foot (`FootContactSummary.maxMm.drag`, `DRAG_CLEARANCE_MM`); the discontinuity channels `boot` and
    `toe-box`; a knee, thigh, shin or hip that is not the measured one (`KNEE_DEG`, `LEG_MM`) is not measured. `FootGeometry.sole`
    and, in the measurements, `sole` carry what it compares with; `characterSystem.footSole` chooses the vertices.
    `ContactWindow.onTread`: a sole vertex that the plan has over the edge of a tread has no lift and no drift. `flights`: every
    planned flight of a run is measured (a foot on the floor, a pelvis that does not fall, a body that is off its plan), and a time
    without a stance has to be a planned flight.
    `contact-text.ts` puts the values in words.
  - **What a kneel and a crouch do under the actions of the hands** (`runtime/acting-pelvis.ts`, `gait/pelvis.ts`): the hips stay
    down (a press, a point or a look around during a crouch stood the body up and let it down again), and a kneeling body turns
    to its target about the hip over the knee it rests on, not about its root, which pulled that knee over the floor.
  - **The head and the arms of the Three.js figure**: a target behind the body is looked at over one shoulder, the same one for
    the whole action (`gaze.ts`; Blender's twin is `cycles/blender/gaze.py`): the one where it first lies behind, or the other one
    when the face would come to look more than 150° away from it over the first, and an arm that a second action takes over goes
    there from where the first one had it. An arm lets go of a target that lies half a turn from the middle of its reach, behind
    the body (`GIVE_UP`, `runtime/ik.ts`): it used to jump to the other side of the body there, up to 1.02 m in 1/30 s.
    The arms of the shared identity model (`runtime/skinned.ts`) are solved on their own and do not let go.
  - The production contract's `collision.footContact` holds the locomotion label (`LOCOMOTION_LABEL`).
  - **Generated bodies** (Part VI close-out). `system/generation-inputs.ts`: the keys of what a generated body is made from
    (`generatorSourceKey`, moved here from the pipeline, and `bodyAssetsKey`: the MakeHuman files a request reads, and the
    version of the add-on its provider runs). `GeneratedBodyRef` carries both. `withGeneratedBody` records them in the
    generator's name and names `body.blend` under `output/` wherever the output directory is: the identity hash follows what a
    body is made from, not where it lies (W23, W24). A character without a generated body keeps its identity hash. Appearance
    0.5.1: the shape, socket and size of an equipment part are in the geometry layer (C-24 item 16).
- 2.8.1, Stage III Part VI (global stage 4) batch 1 (fixes; contract unchanged) —
  - glTF reader 1.0.1 (`GLTF_READER_VERSION`): values of the wrong JSON type are refused with an error finding that
    names the member, never coerced (a numeric or null `uri`, a string `extensionsRequired`, `"0"` or `[0]` as an
    index, a missing `byteLength` or `count`). A buffer view's `byteStride` that glTF 2.0 does not allow (not a
    multiple of 4 from 4 to 252, longer than the view, or shorter than the element of an accessor that reads through
    the view) is an error finding as well: the bounds check counted too few bytes with it. `character gltf` reports anything the reader
    still throws on as an error finding (exit 1), and so an external file that is not a regular file (a directory of
    that name, a FIFO, a device) or that it cannot read (no read permission).
    [GLTF_ADAPTER.md](../character-system/GLTF_ADAPTER.md).
  - `appearanceRequest` gives every request its own copies of the body, the items' `covers` and `material`, the poses,
    the equipment `size` and the skin preset's subsurface radius (`principledInputs`), and `APPEARANCE_CATALOG` is
    deep-frozen: editing one request changed other requests, the caller's spec, the catalogue and the look-library
    preset. The copies are structural, so request hashes are unchanged.
  - The look approval key (`lookApprovalKey`) covers `wear` when it is above 0, so the key of a look without wear is
    unchanged.
  - This version bump changes the motion engine's `cupScenarioKey`, which hashes this manifest's version (see the
    2.8.0 entries below). The motion CLI always rebuilds the cup scenario and records the key in its report;
    `trackHash` does not depend on it.
- 2.8.0 (unchanged version), Stage III Part V rounds H, L and N — opt-in profiles `face-eye-oral@1.2.0` (lashes take
  the bone weights of the nearest skin vertex, `lashSkinWeights`; down-gaze lid follow 0.5 upper / 0.4 lower),
  `face-eye-oral@1.3.0` (the eye-socket lining on a second skin material slot `fae_skin_socket` coloured from the
  character's own skin, `socketSkin`) and `face-eye-oral@1.4.0` (the nasal lining pulled toward the eye, gated by the
  lid-lining gaze sweep, `socketPull`). `FACE_CORRECTION_PROFILES` is `face-eye-oral@1.1.0` … `face-eye-oral@1.4.0`;
  each profile is the previous one plus one change, and the request hashes of the earlier profiles are pinned in
  `tests/appearance-corrections.test.ts`. Without `corrections` nothing changes. The Three.js appearance path loads
  the body's second (socket) primitive with the skin preset (`tests/appearance-socket-primitive.test.ts`). The engine
  version stays 2.8.0 for the reason given in the next entry. Details:
  docs/character-system/HEAD_AND_FACE_GENERATION.md (which calls rounds L and N rounds I and M).
- 2.8.0 (unchanged version), Stage III Part V round C2 — opt-in appearance correction profile
  `face-eye-oral@1.1.0`: optional `AppearanceSpec.corrections`, `FACE_CORRECTIONS` in
  `src/engines/character/system/appearance.ts`, corrections in `appearance_gen.py`, and `axis_for` reading the rest
  pose (diagnostics only); grasp strategy `large-diameter` 1.0.0 (grasp engine 1.0.0 unchanged; rounds B1/C2). Without
  `corrections` the request hash, fingerprints, look-approval key and built files are unchanged
  (`tests/appearance-corrections.test.ts`). The engine version is **not** bumped to 2.9.0 / contract 1.6.0: the motion
  engine's cup-scenario cache key hashes this manifest's version (`cupScenarioConstants().character` in
  `src/engines/motion/fingerprint.ts`), so a bump would change every `cupScenarioKey`. Probe on 2026-12-13: the same
  inputs give `7c8bef0a4534e24daa1d16a1` at 2.8.0 and `da064d17d93e0c337dbc3e5e` at 2.9.0. Details:
  docs/character-system/HEAD_AND_FACE_GENERATION.md.
- 2.8.0 — generated bodies in productions and generator 1.2.0 (internal Stage 2 Part II follow-up): `cast.ts`
  (`castCharacter`, `generatedBodyRef`, `castBodyIssues`, `GENERATED_HEIGHT_TOLERANCE`) for the optional spec field
  `cast[].body`; `mh-skeletal@1.2.0` (eyes, brows, lashes, teeth and tongue fitted to the head, shoulder skin
  smoothing, the lip resolver, the age blend, `body.blend`); C10 deformation in six reference poses; provider `mpfb`
  (adapter 1.0.0, MPFB 2.0.18, comparison only). Library definitions and identity hashes unchanged: a cast member
  without `body` resolves exactly as before. docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md, DEFORMATION.md,
  MPFB_ADAPTER.md.
- 2.7.0 — body generation (internal Stage 2 Part II): spec schema 1.1.0 (shape, asymmetry, face and finger controls),
  foundation `fae-anthro@1.1.0` (barefoot), the description interpreter `fae-describe@1.0.0`, body requests and the
  C1/C4 judge (`system/generation.ts`), the Blender generator `mh-skeletal@1.1.1`
  (`generation/blender/body_gen.py`, role `generation`, Blender 5.0.1). Contract unchanged: the additions are inside
  the `characterSystem` namespace. No production reads them; nothing renders differently.
- 2.6.0 + contract 1.5.0 — `characterSystem` (namespace export of `system/`): character specification schema 1.0.0, anthropometric foundation
  `fae-anthro@1.0.0`, building-block registry, layered fingerprints with approvals and variants, lossless bridge
  from the legacy library (all 11 identity hashes unchanged), prop/hold model with contact on any shape, asset
  licence policy, character gate C1–C15; CLI `src/cli/character.ts`. Opt-in: nothing renders differently.
- 2.5.0 + contract 1.4.0 — foot contact model 2 (`runtime/contact.ts`, spec `animation.contact: 2`, opt-in):
  feet captured in the base stance (idle + locomotion + seat) and pinned with two-bone IK after actions and the
  reach lean; `solveTwoBone` and `rotateTo` moved to `runtime/ik.ts`; the controller publishes the expected contact
  per foot; `measureFootContact` measures drift and slide during expected contact. Both were removed by 3.0.0. [../FOOT_CONTACT.md](../FOOT_CONTACT.md#history-contact-models-1-2-and-3).
- 2.4.0 + contract 1.3.0 — seated posture: `posture.ts` (`seatedLegs`, `seatedShoulder`, `HIP_ABOVE_SEAT`, exported from `index.ts`) and the `sit` action (target = seat point; a state for the whole span, transitions not animated); the runtime applies it as a layer after the action blend (`clips.seatedLayer`), a seated lean comes from the spine. `SkinnedIdentity`: the two-bone IK bent knees and elbows the wrong way (seated model knelt) — `solveTwoBone`, regression test. Document 09 §9.1, §9.4.
- 2.3.0 + contract 1.2.0 — `SkinnedIdentity` (`runtime/skinned.ts`): the Three.js runtime can draw a cinematic identity from its shared Blender-built model (identity asset GLB, see docs/engines/cycles.md) instead of the procedural stand-in. The procedural rig still animates; its joint rotations are retargeted onto the model relative to the reference pose P0 (world-space deltas), legs are corrected by two-bone IK to the procedural ankles, arms by IK to the fingertip goal of a contact action, held props follow the model's wrist. Behind `threejs.cinematicIdentities` / `FAE_CINEMATIC_IDENTITIES=1`; off = unchanged.
- 2.2.0 + contract 1.1.0 — optional `cinematic` build on a `CharacterDef` (body shape, costume system, preset, helmet) so one record drives both render backends; three sealed-suit identities (`researcher-hb04`, `operator-ops11`, `security-sec02`); `identityHash()` over the whole definition and `cinematicIdentities()` (exported for Python by `fae characters export`).
- 2.0.0 — anatomy, articulated hands, modular outfits, helmets and visors, IK acting, foot roll.
- 2.0.0+contract 1.0.0 — public entry `index.ts`.
- 2.1.0 — hair: the nape band was oriented by the wrong φ origin and wrapped across the cheeks (the jagged dark
  patch at the temples); it is now centred on the back of the head. Hair caps are finely tessellated. Brows are
  thin rounded strokes instead of boxes. Every shot with a bare-headed character renders differently.
- Review fixes of PR #1 (no version, request hash or render change): `appearanceRequest` gives each request its own
  copy of `SOCKETS` (a caller that edited `request.sockets` changed the module's table and every later request); the
  glTF reader refuses a URI with a malformed percent-escape (e.g. `%ZZ`) with a finding instead of throwing `URIError`.

## Versioning and rollback

- Implementation version and contract version live in `src/engines/character/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/engines/character/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/engines/character` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
