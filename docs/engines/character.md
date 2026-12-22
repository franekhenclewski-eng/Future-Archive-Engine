# Character engine

**Purpose.** Recurring characters that stay consistent across shots and films: definitions (body, outfit, helmet,
gear), locomotion (the contact-space plan, its foot-contact metrics and the pinned legacy walk), and the in-browser rig
and clips.

## Public interface (`src/engines/character/index.ts`)

| Export | Meaning |
|---|---|
| `characters`, `CharacterDef`, `OUTFIT_BASES`, `HEADGEAR`, `GEAR` | the character library (part of every render cache key that shows the character) |
| `planShot`, `planInputs`, `planShotCharacters`, `sampleAt`, `rootAt`, `contactSchedule`, `footstepEvents`, `speedBand` | locomotion 2.0.0: the contact-space plan of a shot and what is read from it ([../FOOT_CONTACT.md](../FOOT_CONTACT.md), [ADR-050](../production/adr/ADR-050-locomotion-plan.md)); `gaitParams` holds the gait parameters the motion engine shares |
| `FOOT_CONTACT_LIMITS`, `measureContact`, `summarizeContact`, `FootContactSummary`, `driftFromEntry`, `skateSeries`, `penetrationOf`, `plannedError` | the foot-contact metrics (`contact-metrics.ts`) and the owner's limits; `measureFootContact` from this entry is the older joint measure of contact models 1–3 (`foot-contact.ts`) |
| `evaluateLocomotion`, `footstepTimes`, `legacyHeadingAt`, `legacyContactSchedule`, `STEP_LENGTH`, `DEFAULT_WALK_SPEED` | legacy locomotion 1.0.0: the walk solver the controller and the audio engine read, its heading and its contact windows |
| `loadMeasurements`, `referenceMeasurements`, `legChainFor` | the measured bodies (`measurements.json`) and the leg chain of a definition |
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
`npx tsx src/cli/lookdev-cast.ts [preview|final]`. [../lookdev-cast.jpg](../lookdev-cast.jpg) is a dated sheet:
it was committed with the tool on 2026-12-03 (character system v2) and has not been re-rendered since, so later
character changes are not in it.

## Tests

`tests/character.test.ts`. Locomotion 2.0.0: `tests/gait-plan.test.ts`, `tests/gait-purity.test.ts`,
`tests/locomotion-determinism.test.ts`, `tests/locomotion-pin.test.ts`, `tests/contact-metrics.test.ts`. Legacy
locomotion: `tests/locomotion-legacy-runtime.test.ts` (byte-exact), `tests/locomotion-legacy-schedule.test.ts`,
`tests/foot-contact.test.ts` (contact models 1–3).

## Changelog

- 2.10.0 + contract 1.7.0 — Stage III Part VI (global stage 4), P0 locomotion (additive). The entry exports the
  foot-contact metrics, limits and summary (`contact-metrics.ts`), `legacyContactSchedule` (the stance windows of the
  legacy walk clip; it explains no lost contact) and `legacyHeadingAt`, and the measured bodies (`measurements.ts`,
  moved from `src/pipeline/reference-measurements.ts`, which re-exports it) with `legChainFor`, the leg chain of
  staging. The plan reads the same measurements through its drawers (`identityGeometry`), not this function. The
  production contract's `collision.footContact` holds the locomotion label. The entry also exports `MeasuredLeg` and
  `footPointsOf` (the measured leg and foot a drawer gives the plan, and the plan's foot reference points), and the
  measured bodies hold the rest-pose foot and leg (`MeasuredFoot`), for the Cycles drawer.
- 2.9.0 + contract 1.6.0 — locomotion 2.0.0 ([ADR-050](../production/adr/ADR-050-locomotion-plan.md)): `gait/`, the pure
  contact-space plan of a character in a shot; `locomotion-shot.ts` (`planShot`), which builds its input from the spec;
  `body-geometry.ts`, the proportions and boot dimensions without three; `gaitParams`, the gait parameters moved from
  the motion engine with the same values. ARCHIVE 001–003 keep legacy 1.0.0 (`src/core/locomotion-pin.ts`) and stay
  byte-identical. Fix: `point` and `examine` read the shoulder's and the eyes' world position from the frame rendered
  before, so the arm depended on the render order (by 0.6 to 1 m at the wrist); they now read the pose of their own
  frame (`tests/character-purity.test.ts`). No ARCHIVE film uses either clip.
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
  per foot; `measureFootContact` (`foot-contact.ts`) measures drift and slide during expected contact
  (`src/cli/foot-contact.ts`). [../FOOT_CONTACT.md](../FOOT_CONTACT.md#history-contact-models-1-2-and-3).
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
