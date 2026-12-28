---
name: character-animation
description: Define recurring characters and stage their actions (walks, work, reactions, held props) in shots, keeping them consistent across a film. Use when adding a character, blocking character movement in a shot, or fixing pose/foot-sliding/consistency problems.
---

# Character animation

Files: `src/engines/character/characters.ts` (library), `src/engines/character/gait/` (the locomotion plan),
`src/engines/character/runtime/character.ts` (rig + clips).

## Consistency model

A cast member in the spec (`cast: [{id: "lead", character: "ilse-maren", role}]`) always resolves to the same
`CharacterDef`: height, build, skin, hair, coat colour and trim, accessories, gait. Never re-describe a
character inside a shot. A wardrobe or look change is a new character definition with a story reason.

New character: add a `CharacterDef` (height 1.55–1.95 m, `build` 0–1, palette colours from `style.ts`), then
render a look-dev still next to an existing character to compare scale and style.

## Cinematic identities (both render backends)

A `CharacterDef` with a `cinematic` block (body shape, `sealed-suit` system version, preset, helmet, marking) can
also be drawn by the Cycles backend (MakeHuman CC0 body). Current: `researcher-hb04`, `operator-ops11`,
`security-sec02`. After changing any definition run `npm run fae -- characters export` (the test fails when
`src/engines/cycles/blender/identities.json` drifts); `characters list` shows the identity hashes. The Blender
acting library performs `idle`, `walk` and `turn` (as many per shot as the spec has, with the actions of the hands and the
head during them), `sit`, `look`, `look-around`, `point`, `press`, `reach`, `type`, `kneel`, `crouch-inspect`, `recoil` and
carries `tablet` only; anything else keeps the shot on Three.js (`fae validate` says why). Test scenes for this live in `testbeds/`, never in the ARCHIVE films. Both backends draw a
cinematic identity from the same
Blender-built skinned GLB (built on demand by the runner and look-dev; docs/character-visual/09-shared-identity-models.md);
after a change to the Blender sources run `npm run fae -- characters measure` and commit the regenerated
`src/engines/character/measurements.json` (standing, seated and reach references per identity, and the foot the
locomotion plan stands on: until then `fae validate` warns that the foot is only estimated and no run draws the cinematic
body; `npm run fae -- characters check` lists what is out of date).

**Generated bodies.** A character spec (spec 1.1.0, e.g. `config/characters/benchmark/`) is built into a measured
body in Blender 5.0.1: `npx tsx src/cli/character.ts generate <spec.json> [--repeat] [--provider=mpfb]`. C1
(proportions), C4 (integrity, head proxies included) and C10 (deformation in six poses, relative to the unproportioned
reference) are judged on the built geometry; `describe "<words>" --id=<id> --seed=<n>` turns a description into a
spec. A film uses one through `cast[].body` (repo-relative spec path) on a character with a cinematic build: the
spec's stature must match the character height within 5 mm, a body failing C1 or C4 is refused, C10 is reported.
Three.js draws it only through the shared identity model. Never in ARCHIVE 001–003 (the validator refuses it);
the test scene is `testbeds/testbed-generated-body`. docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md.
`cast[].appearance` (clothing and hair on a generated body, S2-D7) needs the owner's look approval for its exact
inputs (`config/characters/look-approvals.json`, key from `character.ts look-key <spec> <appearance>`; never write
one yourself). The validator refuses it until the production renderers draw generated clothing (S3-9).
docs/character-system/PRODUCTION_APPEARANCE.md.

**The character production contract (Stage III Part VI, global stage 4; ADR-045).** Every cast member of a run goes
through one contract, `fae.character.production/1` (identity, body, rig, animation, appearance, equipment, renderers,
substitutions, validation, key: ids, hashes and `id@version` references only): `inspectCharacters` reads it without
building anything, `prepareCharacters` prepares it at the start of the render stage (a generated body before, in the stage `bodies`), and the run
records it in `runs/<runId>/characters.json` (`src/pipeline/character-production.ts`,
docs/production/CHARACTER_PIPELINE.md). A refusal (a cast or rig the validator refuses, a generated body its gates
refuse) stops the run before its shots render; a stand-in is listed under substitutions. Preflight's
`characters.contract` and QC's `character-contract` read the same contract.
`npx tsx src/cli/character.ts contract <project>` prints it for a spec (read-only); `… plan <project> [--shot S]
[--run=<runId>]` prints the character plan QC recorded in a run. That plan (visibility and level of detail per cast
member and shot) is computed only with `FAE_CHARACTER_DETAIL=validation`, never for ARCHIVE 001–003, and reaches no
renderer.

**Continuity across cuts (docs/production/CONTINUITY.md).** QC's `continuity` check fails only when one cast member is
drawn with two identities in a run (or a shot's set, exported again after the shot is loaded anew, has another content
hash); everything else is listed with both values. Inside a sequence, a cast member's root that moves more than 5 cm or
turns more than 5° across a cut is a review item (`state`, from `npx tsx src/cli/continuity.ts <id> --resolve`), and
so is a held object that appears, disappears or is swapped (`cast.holding`); a `grip` or `expression` change from
their previous appearance is listed with both values, not marked for review. The look's spot and directional lights
aim at the look's subject, else at the first-listed cast member: reordering `characters` can move the light.

**Cycles character sequences (validation).** `npx tsx src/cli/character-sequence.ts <project> <shot>… [--quality q]`
builds a Cycles shot's characters in the production Blender as a render would and hashes what they draw at every
frame (in order, in a seeded random order, after a scene reset), with the vertex, bone, root and helmet steps between
adjacent frames, then gives the verdict of a pre-registered rule. It renders nothing, needs Chromium and Blender, and
refuses the ARCHIVE films (docs/production/CHARACTER_CARRYOVER.md).

**Face corrections and the `large-diameter` grasp (Stage III Part V, global stage 4; opt-in, validation only).** An
appearance spec may name a face correction profile, `"corrections": "face-eye-oral@1.1.0"` (or `@1.2.0`, `@1.3.0`,
`@1.4.0`; each later one is the earlier; `@1.0.0` is refused): eyeball size, lid follow, lid lining, bite, tongue,
mouth pocket, the hair's jaw weights, the brown iris and lash colour (`FACE_CORRECTION_PROFILES` in
`src/engines/character/system/appearance.ts`). Use it in validation builds (`dress`, the e2e runs); a film's cast
appearance stays refused as above, always for ARCHIVE 001–003. Without the field nothing changes; with it the
request hash, both appearance fingerprint layers and the look-approval key change, so adding it to a look is a new
look. docs/character-system/HEAD_AND_FACE_GENERATION.md. The grasp strategy `large-diameter` 1.0.0
(`src/engines/character/system/grasp.ts`; grasp class `power-large-diameter`, 0.4–0.5 hand lengths: palm on the
object, fingers spread round it, thumb opposed) is chosen only where an object's affordance lists it; the motion
engine's cup lists it after the power grasps, and e2e-03's small hand takes it (docs/motion/README.md).

**Internal Stage 2 Part III tools (global stage 3; opt-in, outside production).** All `npx tsx src/cli/character.ts …`:
`dress <body-dir> <appearance.json>` fits CC0 garments, hair, skin and eyes to a generated body and checks them in
six poses; `grasp <object> <intent> [handLength]` solves a static grip; `exchange <body-dir>` runs the format round
trips and the Three.js probe; `benchmark <body.blend|dressed.blend>` renders the fixed views and measures topology,
UV and skinning readiness (`--reference=<run>` compares, never overwrites); `variant <base> <variant>`,
`history <spec> --record`, `rollback <spec> <version>` manage variants and versions; `e2e <run.json>` takes one
character through all 14 steps (configs in `config/characters/e2e/runs/`) and `e2e-failures <spec>` the controlled
failures. Habitual posture is the top-level `posture.habitual`, never a change to the body; `check` prints the posture
checks (seat range, overhead reach). The e2e and benchmark characters are test subjects: never put them in ARCHIVE
001–003. Visual quality (C11, C15) stays a person's call. docs/character-system/END_TO_END_VALIDATION.md.
`quality <appearance-dir> [--e2e=<report>] [--reference=<run>] [--review=<review.json>]` renders a dressed character
at seven distances under six lights and lists flagged checks as defects (docs/character-system/
STAGE2_VISUAL_QUALITY_REPORT.md): a flag sends you to the picture; it is not a gate result. Write your own
impressions only into a `review.json` with yourself as author, never as an approval. `storyboard <file>
[--e2e=<report>]` takes per-frame `light` (studio, side, lowkey) and the `clothing` and `equipment` framings.

**Reach.** Characters do not step or bend into a target. A `press` / `reach` / `type` / `operate` target must be within the
arm: standing, the shoulder is at about 0.81 × height and arm + hand about 0.41 × height (measured on the
cinematic rig; `src/pipeline/staging.ts`); a seated character's shoulder comes from `seatedShoulder()`
(`src/engines/character/posture.ts`). `fae validate` warns; the Cycles report gives the fingertip error and QC
`cycles-contact` fails above 30 mm. Never move a target to make a warning go away in an ARCHIVE film. Give press,
reach and look targets as coordinates: the validator accepts `@<prop>` targets that the runtime resolves only for
the `unit7` and note props. Worked example: `testbed-production-film` S03 seats the operator on the stool (`sit` at
[0.8, 0.65, -4.19]) and presses [0.65, 0.815, -4.81] on the keyboard, with no reach warning and the pressing hand
towards the camera. Standing, nobody reaches that key: the thighs are at the desk's edge 6 cm before the hand gets there.

**Sitting.** `{"clip": "sit", "target": <seat point>}`; the character's `at` is the floor point under the seat, or about
0.42 m in front of it. From second 0 the shot opens on the seat; without an `end` it stays there. A sit that starts or
ends inside the shot is drawn as a movement: it sits down from `start` on (0.8 s) and is up again at `end`, with both feet
on their footprints. From in front of the seat it needs no step; from the point under the seat it takes two small steps
out and two back (about 1 s each way). Its back must be to the seat. A shot may have several sits, and walks between
them; an `error` of `fae validate` that begins with `sit at` names the time or the place that is missing. Seat height comes from the target's y (the catalog's
`seatHeight` on `stool` 0.65 m and `office-chair` 0.51 m). One shared solver (`seatedLegs`, TS and
`acting.py:seated_legs`, golden-value tested in both) sets hip height 0.048 × H above the seat, thigh pitch and shin
tilt; staging warns when the feet would hang (seat too high), when it becomes a squat (too low), or when a seat prop
nearby has another height. Desk work: `type` at a surface such as `consoleKeyboard` (catalog `surfaces`, resolved like
anchors). Not done: leaning on a surface, footrests.

**Reach lean and hands.** Both backends lean the torso in towards a target beyond 0.42 × H horizontally (one rule,
`posture.ts reachLean`; the validator measures from the leaned shoulders). In Cycles, `point` puts the index finger
on the line to the target (arm at 0.86, never locked) and a held tablet is gripped first (board placed from the
hand, grip re-applied every frame); the left hand holding a tablet leaves point/press/reach to the right hand.
A press/type/reach whose key is out of the arm's reach from an upright torso (low on a desk) makes the Cycles figure
bend until it is in reach and look at the key. Contact numbers are in the Cycles report (`pointing`,
`motion.<cast>.grip`, `contactMaxMm`).

**Feet and locomotion (docs/FOOT_CONTACT.md).** Locomotion 2.0.0 plans where each foot stands and when
(`src/engines/character/gait/`); the root and the legs follow the plan. Its state per renderer is in that document's
Status table. What matters when staging:

- A walk comes to rest at path length / speed + 0.25 s, or at the action's `end`. `fae validate` warns when the walk is
  too short for its speed and arrives later. One that the end of the shot cuts on its way keeps its speed. After a look to the side leave the body
  1.6 s to come back before a walk with an `end` begins (0.8 s after a short look): otherwise the walk starts late and its `end` is refused.
- Give each walk a speed inside the character's band (from 0.3 m/s to about a brisk walk; the validator names the
  band).
- A run is a walk action with `"gait": "run"`, from the top of the walking band to 3 m/s: `{ "clip": "walk", "start": 0,
  "speed": 2.5, "gait": "run", "path": [[0, 0, -8]] }`. A character starts and stops running as a walk, so give it room:
  2.5 m is the shortest run, and about 5 m shows more than two or three steps in the air. It comes to rest 1.3 to 1.6 s
  after path length / speed; `fae validate` refuses a run that arrives after the shot for that reason, and names the time.
- A change between walk and run is an entry of `pace` with its own `gait`: `"speed": 1.3, "pace": [{ "from": 0, "speed":
  2.5, "gait": "run" }, { "from": 1, "speed": 1.3 }]` walks, runs from the first path point on and walks again from the
  second. An entry without `gait` is a walk: it does not take over the run of the action.
- A run needs a level floor: no steps, no dunes. It takes a corner as a wide arc that cuts it by 0.4 to 0.8 m (`fae validate`
  warns); give a running corner at least 3 m on both sides. A camera that follows a run at 2.5 m/s has to be a `track` rig.
- Steps are walked, one foot on each (risers up to 0.2 m, treads that hold the ball of the foot): the aisles of the
  control centre, the telescope of the observatory, the stairs of the research platform, the edge of the laboratory's
  platform. Walk straight at them, give the start and the end of the walk at the heights of their floors, and leave about
  0.5 m of level floor before the first and behind the last step. Each tread takes about 0.6 s, whatever the speed of
  the walk; give the shot the time (`fae validate` refuses a walk that arrives after it, and names the arrival). A corner, a stop or a second character on the
  steps does not work.
- The dunes of `station-exterior` (outside the flat pad, 15 m around the station) carry a character, standing, walking,
  turning or kneeling, up to 8° steep. Keep `at` and the path points at height 0 there: the ground is drawn from the
  seed of the scene (all its shots have one ground), and the plan puts the feet and the body on it. The slope of the first 90 m is below 6°.
- One walk can change its speed on the way, without a stop: `pace: [{ "from": 1, "speed": 1.3 }]` walks at 1.3 m/s from
  the second point of `path` on (`from` counts the listed points from 0). The change is a ramp of 0.5 to 0.9 s around
  that point, so leave about 0.6 m on both sides. Between two corners, or between a corner and an end of the walk, a speed without that room is
  walked slower: `fae validate` warns with the speed that it has there. Two walks one after the other stop between them.
- Up to 90° a corner is walked as an arc; a sharper corner, or one between segments too short for an arc, is a stop and
  a turn. The walk slows down around a corner without room and is at its own speed again behind it. A slow walk (0.45 to
  0.65 m/s) loses 0.8 s on average at a corner of 45 to 90° with 0.6 to 1.3 m behind it, 3.0 s at most.
- An action with a target turns the body (not `look`, `look-around`, `walk`, `sit`): up to 20° in the hips, more with
  turn steps, 50° in a second. One that is over before the body has come round is turned to as far as its time allows
  (50° in 1.5 s, 100° in 2.5 s; one of 0.5 s hardly turns the body), so give a look, point or press behind the figure 3
  to 5 s. The body turns to one thing at a time: to an action until that lets go of it, 0.4 s before its end, then to
  the next one, by the shorter way round from where the body has come to, when it begins within 0.4 s, or within 1.2 s
  and the figure's own heading is not on the way there; else back home, over up to 1.1 s. So a figure that presses,
  waits for a second and presses again stays with the panel; let it wait for longer than 1.2 s if it should turn away.
  In such a short pause it also turns to the next thing before that begins: a reaction to a cue needs a longer one.
  Give a walk that must start on time that much room. One that begins well before its walk ends and is over less than
  0.2 s after it does not turn the body: let it last longer. Several actions at one place are one thing to the body,
  and to things one after the other in about one direction it turns without a stop. A sit needs the
  back to the seat: give the body time to turn back between a look to the side and a sit (0.6 s after
  2 s at 70 or 120°, 1.8 s after 3 s at 120°; a refused sit names the action at fault and a start that works, sometimes
  together with what begins with it), or set its back to the seat with a `turn` without an end (1.5 s before the sit for
  60°, 2 s for 90°, 3.5 s for 150°). What begins in the last 1.2 s before a sit and goes on through it does not turn the
  body: the hands take it up as it sits down. What begins earlier and goes on through it, beside the chair, has the sit
  refused. A figure that works at a place whose chair is
  behind it and then sits down there stays as it stands and needs no `turn`, unless it kneels, crouches or walks in
  between. One whose `at` is the floor point under the seat sits facing what a `turn` without an end says, however shortly
  before the sit that begins (too shortly: the sit is refused), else its own heading: give it 1 s to turn back after 2 s to
  the side,
  2.5 s after 3 s at 120°. When it is up again and works on there within 1.2 s, it stays with the place. In the pause before a
  sit the body does not turn for a `look` either: keep it within 70° of the place, or put it before the work. A body cannot
  turn toward a moving target; use `look`.
- A walk that starts away from the character's facing turns in place first: not at all up to 60° (47° at 0.6 m/s,
  36° at 0.4), about 1 s for the next 50°, another second per further 50°.
- Feet keep their footprints during every other clip, except when the body leaves them: a `recoil` takes one step back
  (and forward again at its end), a `kneel` puts the right foot back on its toes and the knee on the floor, a
  `crouch-inspect` raises both heels. These need the feet: begin a kneel or crouch when the last walk has come to
  rest, end it before the next one starts, and keep 0.6 m of level floor behind a recoil or kneel. While it lasts only the
  hips turn, 20° at most: after a look behind the figure leave about 1 s for each 50° of the way back before it begins. One at a time: a kneel
  or crouch must not overlap another one, a recoil must not begin during a kneel, and a kneel needs 0.8 s (more right after
  a step or another posture). The validator refuses the rest and names the time that would do.
- Write no `animation` block: the contact models it chose are gone, and `fae validate` refuses the spec and says so.
- Every production is drawn with locomotion 2.0.0, ARCHIVE 001–003 too; there is no other walk and no switch. The finished films
  of ARCHIVE 001–003 were made before that and keep their sliding feet until a new final is rendered.
- Never tune step length, speed or a limit to pass the `foot-contact` check. Find the cause.

**Tablet grip.** `grip: "read" | "carry"` next to `holding: "tablet"` (or clipboard) selects how it is held, in both
renderers (`character/interaction.ts`, docs/TABLET_GRIP.md). Without it Three.js reads and Cycles carries (legacy;
ARCHIVE 001–003). Name the grip whenever a shot may render in Cycles and the grip matters to the story.

**Ground height.** `fae validate` checks every character's `at` and walk path against the set's floor data
(`render/library/floors.ts`): it reports a character inside a raised tier or platform, floating above the floor,
or outside the set, and what is wrong with a walk over steps. Put `at[1]` and the y of every path point at the floor
height of the surface there (control centre tier B 0.35, tier C 0.7; observatory platform 0.6). It also warns
"has a foot in the <object> of the set" when a planted or low foot is in a stool, desk, rack or crate of the set
(`objects` of the same table): move the mark, never the furniture of a shared set. A leg or body against a desk top, the
props of a shot and two characters closer than 5 cm are only in `tests/cast-clear-of-set.test.ts`, which looks at every
committed testbed as drawn. A tablet raised to read reaches far ahead of its reader: leave room to a colleague.

## Staging actions (`shot.characters[].actions`)

| clip | needs | notes |
|---|---|---|
| `idle` | – | breathing, weight shift |
| `walk` | `path` (anchors/vectors), optional `speed` (m/s, default 1.0) and `pace` (changes of speed) | ramps in/out; heading follows the path; footsteps generated automatically |
| `sit` | `target` (seat point) | the whole shot or a part of it; see Sitting |
| `type` | target or position at a console | hands to keyboard height |
| `reach` | `target` | arm IK-ish reach toward the target |
| `look` | `target` | head/eyes layer, combines with other clips |
| `stare` | `target` | frozen attention; use before a reveal |
| `recoil` | `start` at the impact time | step back + arm raise; must not overlap an active walk (validator) |
| `crouch-inspect` | target | knees bent, heels up, head down toward target |
| `kneel` | optional target | right knee on the floor, left foot flat |

Clips blend over 0.4 s. `intensity` scales the pose amplitude. `holding: "flashlight"` adds a working
spotlight (control `<cast>.flashlight` 0/1) — use it in dark presets, aim with `look`.

## Rules of thumb

- Walk distances at 1.0 m/s: 4 m ≈ 4.4 s including ramps. Check that a walk ends inside the shot (+ handle; the
  validator refuses a walk that no longer fits).
- Place characters at anchors (`consoleOperator`, `doorInside`, `walkway`) to keep continuity between shots.
- Climax reaction timing: `recoil.start` = `post.flash` key = `impact-boom.at` = `musicCut`.
- Two characters in frame: offset them in depth, not just x, so silhouettes do not merge.

## Debug

`npx tsx src/cli/lookdev.ts <id> preview S03:0.5 S03:2.5 S03:4.2` — check feet on the floor, no sliding (step
phase must match travel), arms not intersecting the torso, flashlight beam pointing where the head looks.
Unit tests in `tests/audio.test.ts` assert that footsteps fall only while walking; `tests/gait-plan.test.ts` and
`tests/gait-transitions.test.ts` cover the locomotion plan, `tests/gait-knees.test.ts` the walk against recorded walkers,
`tests/gait-steps.test.ts`, `tests/gait-run.test.ts` and `tests/open-ground.test.ts` steps, runs and dunes,
`tests/contact-metrics.test.ts` and `tests/foot-contact-drawn.test.ts` the foot-contact metrics and `tests/ground.test.ts` the floor data and ground checks.
