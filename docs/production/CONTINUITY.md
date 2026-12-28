# Continuity across shots

Stage III Part VI (global stage 4), package X12. Code: `src/pipeline/continuity.ts`; command: `src/cli/continuity.ts`;
tests: `tests/continuity.test.ts` (pure) and `tests/continuity-runtime.test.ts` (Chromium). It builds on the production
plan ([SCENES_AND_SHOTS.md](SCENES_AND_SHOTS.md): derived scenes and sequences) and on camera continuity
([VISUAL_QC.md](VISUAL_QC.md), section 4).

Brief §5.5 asks that nothing about a character or a scene is reset silently between shots. Here every continuity item
is one of two things:

- an **invariant**, which fails loudly when it is violated: the same cast member is drawn with one identity over the
  whole run, a shot's set is the same set each time the shot is built, and the shots of a scene with equal set inputs
  show one set;
- a **change**, which is listed with both values (and, when the brief's rules call for it, marked for a person to look
  at): a held object, a grip, an expression, the light, the look, the camera profile, the place, an animation track,
  where each cast member stands across a cut, and the set of consecutive shots of one scene.

Nothing else is judged. A listed change is not a defect: the films change light, grip and place on purpose.

```bash
npx tsx src/cli/continuity.ts testbed-production-film              # the facts and every change (reads the spec only)
npx tsx src/cli/continuity.ts testbed-production-film --json       # the facts as JSON
npx tsx src/cli/continuity.ts testbed-production-film --resolve    # also loads each shot in the runtime (Chromium)
```

Without `--resolve` the command reads the spec only: no Chromium, nothing written. With `--resolve` it loads each shot in
the Three.js runtime at draft quality (no frame is rendered) and writes `<output>/<id>/qc/continuity.json`. Exit 0 when
the check passes, 1 when an invariant is violated or the spec cannot be planned; a review item never changes the exit
code. Resolve testbeds through a scratch copy (`FAE_PROJECTS_DIR`, `FAE_OUTPUT_DIR`); the ARCHIVE films are not resolved
in Part VI (their spec files are read by the pure test only).

## §5.5 item by item

| Brief item | How it is covered | Kind |
|---|---|---|
| Character identity | the identity hash of every cast member in every shot, as the renderer received it (Three.js: `buildPayload`, or the shared identity model where the run drew one) or built it (Cycles: the adapter's `identities`); one hash per cast member over the run | invariant `identity` |
| Character appearance | the body and the production appearance per cast member per shot (production-level in the spec: they cannot change between shots); the identity hash covers the definition | facts |
| Equipment | `holding` and `grip` of each cast member, compared with their previous appearance inside a sequence; a held object that appears, disappears or is swapped is for review | change `cast.holding`, `cast.grip` |
| Materials | the look references per shot (preset, atmosphere, grade, falloff, bloom clamp), compared over the shots of a scene; the set and props carry their own materials | change `look.*` |
| Environment | the place (a scene boundary between adjacent shots); the set the runtime exports on frame 0: the same hash when a shot is loaded again, and the hashes of consecutive shots of one scene listed side by side (see "The set across a cut") | change `place`; invariant `environment`; `sets` (resolved) |
| Lighting | the preset, exposure, intent and light rig per shot, compared over the shots of a scene; an exposure step above 0.3 stop is for review (`docs/HOWTO.md`: ±0.3 stops keeps continuity) | change `lighting.*` |
| Camera configuration | the camera profile (look library), compared over adjacent shots of the film; inside a shot, camera continuity over every drawn frame (report-only) | change `camera.profile`; `camera` in `continuity.json` |
| Animation state | each cast member's root on the last editorial frame of a shot and the first frame of the next, across each cut of a sequence: distance (m) and heading difference (°); above 5 cm or 5° for review | `state` (resolved) |
| Temporal continuity in a sequence | each animation track's value where a shot is cut and where the next starts, across each cut of a sequence; a jump is for review | change `track` |
| No silent reset | every change above is listed with both values in the facts, in `continuity.json` and in the check's counts | — |

## What is compared across what

| Scope | Compared | Kinds |
|---|---|---|
| production | adjacent shots of the film | `place`, `camera.profile` |
| scene | consecutive shots of one scene, which need not be adjacent (ARCHIVE 001 compares S01 with S03 across the exterior S02) | `lighting.preset`, `lighting.exposure`, `lighting.intent`, `lighting.rig`, `look.preset`, `look.atmosphere`, `look.grade`, `look.falloff`, `look.bloomClamp` |
| sequence | a cast member's consecutive appearances inside a sequence (a shot without them is skipped), and adjacent shots of a sequence for the tracks | `cast.holding`, `cast.grip`, `cast.expression`, `track` |

Between two scenes only the production-scope changes are listed, the `place` and (when it changes) the `camera.profile`:
a new scene starts its own light and look. A dissolve or a dip ends
a sequence (X5's derivation), so equipment and tracks are not compared across it; lighting inside the scene still is.

Details that follow from the code:

- **Tracks** are compared at the cut time (`frames / fps` of the shot, the time the next shot's first frame stands for),
  not on the last drawn frame, which is one frame short of it: a ramp that ends at the cut and goes on in the next shot is
  continuous. A track on one side of a cut only is listed with the other value `null` (the control takes its runtime
  default there, which the spec does not state) and is not marked for review.
- **Set inputs** (`ShotFacts.setInputs`) are what the spec gives the runtime to build the set from: the environment
  (template, params, set version), the props, the lighting preset, the value of every track except `post.*` on
  frame 0, what the cast changes in the set, and the places the look's spot and directional lights aim at. The cast
  changes two things, both in the control room: a stool that someone stands in is pushed aside, and the entrance stands
  open for someone who comes through it or is within a metre of its inner side (`movedBy`,
  `src/engines/render/library/floors.ts`, the rule that the set is built with). The exported set holds the light targets
  (empty nodes at `subject + (0, aimHeight, 0)`, `resolveRig` in `src/core/look/lighting.ts`); their subject is the
  look's `subject`, else the first-listed cast member's place on frame 0, else the static camera's target on the
  floor, so the cast's order and place are set inputs of their own when the look has an aimed light. The look's light rig counts
  only through those targets (how many it aims and at which height): two rigs that aim alike give equal set inputs,
  and a rig without a spot or directional light adds none. A subject named by a runtime target is kept by its name; for
  a part of a cast member other than the feet (the chest, the head, a hand) with the whole placement, as that part
  follows the pose. This errs towards calling equal sets other inputs; it is meant never to call other sets equal
  inputs, which was read from the runtime's set builders (environments, props, `applyLook`) and measured on
  testbed-production-film, not proven for every environment. Exposure, grade, the camera and the atmosphere are not
  set inputs (light shafts and particles are not exported). The runtime adds one input of its own, the scene's seed, so
  equal set inputs of one scene make one set (next section). Sets are compared by `glbContentHash`, the hash the
  Cycles scene contract records as `setSha256`.
- **State** is measured with the runtime's own root and heading of each character (`RuntimeSession.feet`, the call the
  foot-contact measurement uses), so a turn towards an action target is included. The resolution uses only existing
  runtime calls: `load`, `sample` (camera), `feet` (roots), `exportSet` (set); there is no second sampler. Unlike the
  tracks, the state is read on the last editorial frame of a shot and the first frame of the next (the plan's
  definition), so a cast member who walks on through a cut moves one frame's distance between the two (4.7 cm at
  1.4 m/s and 30 fps, close to the 5 cm limit). No spec of the repository walks through a cut of a sequence today
  (the root of every walk of every spec, read in the X12 review). A pose that is not finite is named as not measured.
- **Generated bodies.** The Cycles adapter draws the generated body of a cast member (`castCharacter`). The Three.js
  runtime draws the library character (`buildPayload`) unless the run gives it the shared identity model built from
  `castCharacter` (`FAE_CINEMATIC_IDENTITIES`, `prepareIdentityModels` in `src/pipeline/identity-models.ts`); the
  records say which (`runRecords(spec, shots, models)`). A run that draws one cast member with a generated body by
  both backends therefore passes the identity invariant when the Three.js shots use the shared model, and fails it
  when they draw the procedural library body: then the two backends show two different bodies.

## The set across a cut

The shots of one scene show one set, but for what the spec changes in it (below). `buildPayload` gives the runtime two
seeds:

- `seed`, the shot's own (`spec.seed × 1000 + shot index + 1`, `shotSeed` in `src/core/math.ts`): the drift of a handheld
  camera, the particles in the air (dust, haze, snow, rain) and the noise of the render passes;
- `setSeed`, the seed of the first shot of the scene (`setSeedOf` in `src/core/scenes.ts`): the dressing of the set, the
  clutter of its props, its procedural materials (`MaterialLibrary`, `pbr.ts`) and the dunes of its open ground. Every
  reader of the ground takes it: the drawn terrain, the locomotion plan, the validator, the foot metrics of both
  renderers and the camera facts of the production plan.

A scene is what the production plan derives: the shots with one environment template and equal params, adjacent or not. A
film that goes back to a room after two shots elsewhere finds it as it was. Another place of the same kind needs other
params. The key of a shot that takes its set from another one names that shot (`setOf` in `visualShotKey`), so an edit
that gives the scene another first shot renders its other shots again.

Until the close-out of Part VI every shot had one seed for everything, and a cut inside a scene redrew the room. Measured
then on testbed-production-film (Three.js runtime, draft, by exporting variants of the shots): S01, S02 and S03 have equal
set inputs and exported three different sets; S01 built with S02's seed exported exactly S02's set. Between S01 and S02
the eighteen stools of the control room's three desk rows turned about their vertical axis by up to 29.5°, and 23 of the
72 textures differed. Outdoors the ground itself changed: the same place of the station's dunes was up to 0.35 m higher or
lower in the next shot.

What still differs between two shots of a scene is what the spec changes. S01 without the operator moves two empty nodes
from the operator's place to the researcher's: the look's spot and directional light targets (at 1.35 m above the subject)
aim at the first-listed cast member. They are set inputs (previous section). S04 lists the researcher first, so S03→S04
is a change of the light targets, and it is listed. In the control room a stool is 65 cm further along in the shot in which
someone stands in its place, and back in the next one without them: a change that is listed too, and that a viewer can see
when both shots show that desk. Give the person another place, or both shots the same people.

- **invariant `environment`**: the first exported shot of each scene is loaded again after the other shots and its set
  exported a second time, and the two hashes must be equal (the set is reproducible); and two consecutive shots of a scene
  with equal set inputs must export one set. A scene without a set exported twice is named as not tested.
- **`sets`** (resolved): each pair of consecutive shots of one scene whose sets were both exported, with both hashes, the
  seed and whether their set inputs are equal. A difference is marked for review; with equal set inputs it violates the
  invariant as well.

`tests/scenes.test.ts` holds every environment to it without a browser; `tests/continuity-runtime.test.ts` compares the
exported sets of testbed-production-film, textures included.

## The check

`continuityCheck(facts, resolved?)` returns the QC check `continuity`:

- `fail` only when an invariant is violated; the detail names the shot, the first shot with the other value and the
  cast member (identity), or the shot, its scene and the two exports (environment), and both hashes;
- otherwise `pass`, with the counts in the detail: changes by kind, review items, scenes and sequences, how many
  identities were compared and how many were not, how many sets were exported twice and which scenes were not tested,
  how many pairs of sets were compared and how many differ, cuts measured and how many are for review;
- never `warn`. A review item is for a person. Turning review items into a warning would add warnings to films that pass
  today, whose QC verdicts are protected: that needs the owner's agreement.

From a spec alone no invariant can be violated (the cast is production-level), so the check passes for every spec of the
repository; the pure test asserts it for ARCHIVE 001–003 and pins their count of changes (46, 27 and 36), so an edit of a
film shows up as a changed count.

## `continuity.json`

Written by `--resolve` to `<output>/<id>/qc/continuity.json` (schema `fae.continuity/1`): the project, the spec hash, the
quality (draft), the runtime bundle hash, the time, the facts, one record per shot (`identities`, `seed`, `setSha256`
where exported, `setSha256Repeat` for the shot exported twice, `poses` with the first and last root of each cast
member), the camera continuity result per shot, the time each step took, the resolved invariants, `sets` and `state`,
and the check.

## Measured on testbed-production-film

Three.js runtime, draft, `npx tsx src/cli/continuity.ts testbed-production-film --resolve` on a scratch copy
(2026-12-20, 32.6 s; load average 2.23 at the start, 1.96 at the end, on 4 vCPU):

- Facts: two scenes (control-center#1 S01–S04, lab-interior#1 S05), one sequence S01–S04, 12 changes, none for review:
  the light rig, look preset, atmosphere and grade at S02→S03 and S03→S04 (with the camera profile at S02→S03), the
  researcher's grip (carry → read) and expression at S03→S04, and the place at S04→S05.
- Identity: 9 cast appearances, one hash each for the operator and the researcher, the library's.
- Environment: S01's set exported again after S05 is the same set (`be776dce…`); lab-interior#1 has one shot and is not
  tested.
- Sets: S01→S02 and S02→S03 have equal set inputs, S03→S04 other ones (S04 lists the researcher first, so the look aims
  its light targets at her); four different set hashes (seeds 908001–908004); all three pairs are for review (previous
  section).
- State: six cuts × cast members measured. The researcher carries over every cut within 0.0007°; S02→S03 is 0 m.
  The operator ends S03 turned to the key he presses and starts S04 (where he is offscreen) facing the console again:
  0 m, 25.8°, the one state item for review. (Since 2026-12-22 he sits on his stool in S01–S04 and keeps his heading:
  nothing is left for review, and the runtime test holds that.)
- Camera continuity: no finding on any of the 315 drawn frames of S01–S05.
- Time per shot: load 2.0–2.3 s, roots 9–112 ms, camera of every drawn frame 0.3–3.0 s, set export 1.6–1.8 s; the
  repeated load and export of S01 4.1 s.

The runtime test (`tests/continuity-runtime.test.ts`) asserts the same at every run with Chromium, and its negative
control moves the researcher of S03 by 1 m and reads 1.00 m ± 0.05 across S02→S03. On the camera-rig matrix fixture
(`tests/camera-rig-fixture.ts`, one shot per rig: static, dolly, orbit, track, crane, pov) camera continuity finds
nothing on any rig.

## In production QC

Production QC runs the check (Stage III Part VI, global stage 4: the run wiring; `src/pipeline/character-qc.ts`
`runContinuity`, called from `src/pipeline/stages/qc.ts`) with the records of the run:

1. facts: `continuityFacts(spec, productionPlan(spec, { quality: 'draft', cyclesEnabled: false }))`, planned as the CLI
   plans them (the facts depend on neither);
2. records: `runRecords(spec, state.shots[quality], models)` (identities of every shot of the run: Cycles from the
   adapter's report, Three.js from the payload or, when the run used `FAE_CINEMATIC_IDENTITIES`, from the shared identity
   model; `models` are the ones the render stage passed to the runtime, taken from the run's preparation
   (`RunContext.characters`): a shot state does not record them, and QC does not call `prepareIdentityModels` again,
   which can build identity assets with Blender), and, where `output/<id>/qc/continuity.json` was resolved for the same
   spec hash and the same runtime bundle, its seeds, set hashes and poses merged into those records shot by shot (the
   identities stay the run's; `resolvedContinuity` refuses two records of one shot; a run's shot state holds no set
   hash: without `continuity.json` the environment invariant and `sets` are reported as not tested, not as passed, and
   the detail says why nothing was merged);
3. `checks.push(continuityCheck(facts, resolvedContinuity(facts, records)))`, after `character-contract`.

The gate held: `tests/qc-verdict-stability.test.ts` stays green and unchanged, the check is `pass` on ARCHIVE 001–003
from their spec files with every shot drawn by Three.js (`tests/character-qc.test.ts`), it is `pass` or `fail` and
never `warn`. The QC engine's minor version is raised with the hook, but not by the package that added it: no work
package of Stage III Part VI (global stage 4) changes an engine's version, and the single QC bump 2.4.1 → 2.5.0 of the
documentation package names this hook beside the other QC changes of the part (done in WP11:
`src/engines/qc/manifest.ts` is 2.5.0, and the 2.5.0 entry of [../engines/qc.md](../engines/qc.md) names the
`continuity` check). Review items stay counts in the detail until the owner agrees to more.
