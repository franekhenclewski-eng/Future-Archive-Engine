# Cycles render backend (experimental)

**Purpose.** Render chosen shots in Blender/Cycles with the cinematic characters (MakeHuman CC0 body, sealed-suit
costume, constructed gloves, helmet variants, planned locomotion), from the *same* spec that drives the Three.js
backend. Everything after rendering (audio, captions, compose, QC, approvals) is shared and unchanged.

**Status: experimental, behind a feature flag.** Off by default (`config/render.json` → `backends.cycles.enabled`);
`FAE_CYCLES=1` switches it on for one session. With the flag off, a shot that asks for Cycles renders in Three.js
and the run logs why. ARCHIVE 001–003 do not ask for it.

## How a shot reaches Blender

```
spec + shot (render.backend = "cycles", or none and backends.default = "cycles")
  │  Three.js runtime: load the shot, FAE.sample(frame) for every frame, FAE.exportSet(0)
  ▼
scene.json (src/core/scene-contract.ts, v2.1.0) + set.glb          ← one resolution of the shot, renderer-neutral
  │  blender -b --python src/engines/cycles/blender/render_contract.py -- scene.json frames/ report.json
  ▼
frames/f0000.png … + report.json (device, per-frame seconds, identity hashes, footContact, warnings)
  │  ffmpeg, scaled to the run's size
  ▼
output/<id>/shots/<quality>/<shot>.mp4        (same intermediate format as the Three.js backend)
```

What comes from where:

| Contract part | Source | Blender side |
|---|---|---|
| set geometry and materials | `FAE.exportSet` (GLB, no characters, lights, cameras or particles) | glTF import |
| camera per frame | `FAE.sample` (position, orientation, vertical FOV, focus, f-stop) | keyed camera, 36 mm vertical sensor |
| lights per frame | `FAE.sample` (type, colour, intensity, transform, cone) | keyed Blender lights (units below) |
| exposure, fog | `FAE.sample` | AgX exposure (log2), volume domain when the profile allows volumetrics |
| characters | library definition + the shared locomotion plan (`planShot`, locomotion 2.0.0, drawer `identity`, built for the identity's measured leg and foot), sampled per frame (per subframe with motion blur) | `builder.build`; `legs.py` puts the pelvis, both legs, feet and toes on the plan, sitting too; `locomotion.walk_upper` (walking) or the acting library's idle (standing, sitting) draws the upper body, and the actions of head and hands go over either |

## Public interface (`src/engines/cycles/index.ts`)

| Export | Meaning |
|---|---|
| `cyclesBlockers(spec, shot)` | why a shot cannot use this backend (no cinematic build, an action or prop not implemented, a target on a character or a moving target) |
| `buildSceneContract(...)` | write `scene.json` + `set.glb` for one shot |
| `renderShotCycles(...)` | render one shot to the intermediate MP4; returns the Blender report and the foot-contact summary |
| `findBlender`, `detectHardware`, `chooseDevice` | locate Blender (`FAE_BLENDER`, config, PATH, `/opt/blender-*`), list CPU/GPU devices, pick one |
| `profileFor`, `renderSize` | the render profile for a run quality, from `config/render.json` |
| `cyclesSourceHash()` | hash of the Python sources + identities (part of the shot cache key) |
| `cyclesAssetPinsHash()`, `cyclesAdapterFacts()`, `cyclesReuseKey()` | the pinned MakeHuman assets; the adapter facts of every Cycles key; the key of `lookref --reuse-cycles` (`fingerprint.ts`) |
| `SUPPORTED_ACTIONS`, `SUPPORTED_HOLDING` | what the Blender acting library performs |

Python (Blender) modules in `src/engines/cycles/blender/`:

| Module | Role |
|---|---|
| `render_contract.py` | the adapter: scene contract → Blender scene → frames + report |
| `builder.py` | build a character from its identity record (`identities.json`, generated from the library) |
| `mh.py` | MakeHuman CC0 body + 163-bone rig, scaled to the identity's height before the rig is fitted |
| `costume.py`, `materials.py` | sealed-suit costume system (presets, gloves, folds, helmets) and procedural materials |
| `pose.py`, `acting.py` | bone helpers; acting library (idle, arm IK with fingertip contact, press, point, tablet carry, the upper body of a kneel, a crouch and a recoil); under contract 2 `idle2` leaves the pelvis and the legs to the plan |
| `legs.py` | the locomotion plan on the rig: armature on the plan's pelvis (unwrapped heading), analytic two-bone IK of each leg onto its ankle target, the foot on the plan's sole orientation, the toes bent about the MTP line; LINEAR keys with quaternion hemisphere continuity; `measure` (the rig's rest foot and leg, for `measurements.json` and the ±2 mm cross-check) |
| `contact_probe.py` | `ContactProbe`: the evaluated feet the foot-contact metrics read (bone points, lowest vertex per region, the followed vertices of the drawn tread by the rule of `render/runtime/feet.ts`); not an identity-asset source |
| `locomotion.py` | `walk_upper`: the upper body of a walk (chest counter-rotation, lean, arm swing, the prop arm and grip, the head on its target), driven by the plan's cycle phase and speed |
| `anim_compat.py` | F-curves of an action on every Blender the adapter accepts: the channelbag of the assigned slot on a slotted action (Blender 4.4+; 5.0 removed `Action.fcurves`), `Action.fcurves` on a legacy one. Every other script reads F-curves through it (`render_contract.py`, `parity.py`, the PoC's `scenes.py` and `locomotion_v1.py`); [BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md) |
| `grip.py` | the reading tablet grip (`character/interaction.ts` "read"), fitted to the drawn hand; kept out of `acting.py` so it is not an identity-asset source |
| `secondary.py` | secondary motion of costume parts (belt pouches swing as damped pendulums driven by the keyed animation); Cycles only, the identity asset is unchanged |
| `hardware.py` | device probe (`FAE_HARDWARE {json}`) and device set-up |
| `parity.py` | cross-renderer parity passes (`own`/`shared` pose, `frame`/`plate`/`matte` mode, lighting modifiers); loaded by name only when `FAE_PARITY_PASSES` is set, so it is outside the production cache key. Never used by a production render |
| `pose_source.py` | parity only: sets the Blender rig to the Three.js model's bone matrices (`FAE_POSE_FILE`), one authoritative pose for both renderers |
| `identity_asset.py` | builds one cinematic identity and exports `model.glb` + `measurements.json` in the reference pose P0 (`identity-assets.ts`; its sources are `IDENTITY_SOURCES`) |
| `check_build_cache.py` | verifies the scene-build cache: a cold, warm and clashing cached build must equal a fresh one (digest of everything a render reads); not imported by `render_contract.py` |

## How the runner uses it

`src/pipeline/backends.ts` decides per shot, once per run, before rendering:

1. the shot asks for Cycles (`render.backend: "cycles"`, or no `render.backend` while `backends.default` is
   `cycles`), else Three.js;
2. the flag is on, else Three.js ("switched off");
3. `cyclesBlockers` is empty, else Three.js with the blockers;
4. `findBlender` finds Blender ≥ `cycles.minVersion`, else Three.js;
5. `detectHardware` + `chooseDevice` pick the device; an impossible request (`gpu` without a GPU) fails the run.

Every fallback is logged and stored in the shot's state record (`fallback`); a Cycles shot's record carries
`backend: "cycles"` and the report summary (profile, device, samples, render size, build seconds, seconds per frame,
identity hashes, warnings). Only one Blender runs at a time (it uses every core); Three.js shots keep their workers.
The shot cache key of a Cycles shot adds `{backend, source: cyclesSourceHash(), assets: cyclesAssetPinsHash(), profile, blender minor}`; the
device is left out on purpose (CPU and GPU Cycles draw the same image apart from noise). Three.js keys are unchanged.
What a Cycles frame depends on and which hash covers it is listed in `src/engines/cycles/fingerprint.ts`; the frame key
(`resume.ts frameKey`) and the lookref reuse key both use it, and `tests/cycles-fingerprint.test.ts` changes each
dependency in a copy and checks that the key changes (and that parity-only modules and comments do not change it).
Work files: `output/<id>/cycles/<quality>/<shot>/` (`scene.json`, `set.glb`, `frames/`, `report.json`).

`fae validate` lists shots that ask for Cycles but would get Three.js (steps 1 and 3). `fae estimate <id>` predicts
render time and disk per shot (`src/pipeline/estimate.ts`, measurements in `config/render-benchmarks.json`); each Cycles
row there names the Blender versions its times and sizes were measured on, and the estimate says where one is not the
production version.

## Configuration

`config/render.json` (zod: `RenderConfig` in `src/core/config.ts`):

| Key | Meaning |
|---|---|
| `backends.default` | backend of a shot without `render.backend`: `threejs` (committed) or `cycles`, which nominates such shots for Cycles under the same steps as an explicit request; an explicit `render.backend` always wins |
| `backends.cycles.enabled` | the feature flag (`FAE_CYCLES=1` overrides it for a session) |
| `cycles.blender` | `auto` or a path; `FAE_BLENDER` wins |
| `cycles.minVersion` | oldest Blender accepted (4.2.0) |
| `cycles.device` | `auto` (best GPU, else CPU), `cpu`, `gpu` (refused without a GPU); `FAE_CYCLES_DEVICE` wins |
| `cycles.qualityToProfile` | run quality → profile: draft → `draft`, preview → `review`, high → `high`, final → `production` (`high` is optional: without it, a high-quality run that would draw a shot in Cycles stops with an error) |
| `cycles.profiles.*` | resolution scale, samples, adaptive threshold, denoise, volumetrics, volume step rate, bounces, motion blur, persistent data |

`npm run fae -- hardware` shows the Blender found, the devices and the device the configuration would use.

## Characters

A character is defined once in `src/engines/character/characters.ts`. Its optional `cinematic` block (body shape,
costume system and version, preset, helmet, marking) is what this backend needs on top of the shared height and
gait. `npm run fae -- characters export` writes `src/engines/cycles/blender/identities.json` for Python; a test fails
when that file drifts from the library. The identity hash (`identityHash`, sha256 of the whole definition) is
recorded in `scene.json` and printed by the builder; the adapter warns when they differ.

A cast member with `body` (a generated body, [../character-system/GENERATED_BODIES_IN_PRODUCTION.md](../character-system/GENERATED_BODIES_IN_PRODUCTION.md))
reaches the contract as the library definition plus `cinematic.generated`. The builder then appends the rig and body
from that body's `body.blend` instead of building the MakeHuman macro body, and dresses them with the same costume.
The adapter skips the `identities.json` comparison for it (a generated body is not in that file) and prints
`FAE_GENERATED_BODY`.

## Locomotion

Cycles draws **locomotion 2.0.0 only**: the contact-space plan of the character engine
(`src/engines/character/gait`, `planShot`), the same plan the Three.js legs, the footstep audio and QC read. A run
is part of the plan like a walk: the root, the feet and the pelvis need nothing of their own in Blender, and `walk_upper`
mixes the arms and the trunk of a run into those of a walk by `pace`.

**Contract.** `resolveCharacters` calls `planShot` and writes, per character, `locomotion` (scene contract 2.1.0):
`version`, `drawer: 'identity'`, `samplesPerFrame` (1, or `MOTION_BLUR_SAMPLES` = 4 when the profile or the look's
shutter turns motion blur on; then `f` is fractional), `frames` (one `sampleAt(plan, f / fps, 'identity')` per sample,
spec y-up, rounded to 1e-7: root, unwrapped heading, pelvis offset/yaw/list, each foot's sole origin and quaternion,
toe angle, ankle target, phase, contact points and reason, cycle phase, speed, walking, `pace` where the character runs or changes its
gait (absent: 0)) and `geometry` (the drawer's
leg and foot). The 1.x `track` is gone. Action targets go through `resolveTarget`: a static `@` target such as
`@unit7.core` resolves as in the runtime; a target on a character or a moving target is refused ("runtime-only
(Three.js)"). `turn` is a supported action: the upper body is idle, the root and legs come from the plan.

**Measured foot.** `planShot` (`src/engines/character/locomotion-shot.ts`) reads each cinematic character's rest leg and
foot itself, so the validator, the audio, the shot key, the Three.js host and this backend plan the same feet. They come
from `src/engines/character/measurements.json` (`npm run fae -- characters measure`; written by `legs.measure` in
`identity_asset.py`): ankle height over the sole, the heel pivot (the lowest point of the foot at the
plan's heel-strike pitch, 14°), the MTP joint (head of `toe3-1`), ball, tip, half width, toe bones, toe limit (55°)
and the sagittal envelopes of the foot and toe segments. The plan then marks the foot `measured`. A generated body has a
record of its own, by character and body request: in the same file for the bodies that committed specs name, beside
`body.blend` for any other (measured in the stage `bodies`, before anything is drawn). The front of the bent knee is measured too: `identity-knee.ts`
reads it from `model.glb` (the rigid guards on the shin bone, the trousers skinned to a kneeling leg), and
`ensureIdentityAsset` adds it to the asset's `measurements.json` as `knee`, also for an asset built before, without Blender.
`identity-sole.ts` adds, in the same way, where the sole vertices that the foot-contact metrics follow lie on each boot
(`sole`): the plan carries them, so a drawn boot of either renderer is compared with the measured body and never with
itself. Neither file is one of `IDENTITY_SOURCES`: a change of them changes no asset name. The plan reads the record of
the current build (`asset`, the name of the identity asset), beside the body or committed. A record of another build gives its numbers with the mark `estimated`; a record of another identity hash or one without the foot gives
no measurement (`procedural-fallback`). The validator warns about both, `prepareCharacters` refuses to draw a cinematic
body on them, this adapter adds a warning for a tool that does, and Blender's ±2 mm cross-check of the built rig against
the contract geometry warns `leg-geometry-mismatch` / `foot-geometry-mismatch`.

**Blender (`legs.py`).** Per sample: the armature object on the plan's pelvis (rotation heading + pelvis yaw about Z and
the pelvis list; the rest hip centre on root + pelvis offset); the upper body from the acting library while standing
and from `locomotion.walk_upper` while walking, blended by speed; then both legs solved analytically onto their ankle
targets (`upperleg01`/`lowerleg01`, the `…02` twist bones at rest, the knee bent over the foot in the upright plane of the
plan, `kneeOf` in `gait/pelvis.ts` with the direction of `soleYaw` in `gait/frame.ts`, as the Three.js runtime does), the foot set to the plan's sole orientation, and the
proximal toe bones turned about the MTP line by the plan's toe angle. A target beyond the leg is reported as a miss
(`motion.<cast>.legs.maxMissMm` and a warning), never hidden. Keys are LINEAR, with each bone's quaternion kept in the
hemisphere of its previous key. Under contract 2 `acting.idle2` no longer shifts the pelvis (contrapposto) or poses the free leg: the plan's pelvis already carries the
idle and acting offsets. A seated character (`seated: true` in a sample) is drawn like any other: the plan rests its
pelvis on the seat and puts its feet on seated footprints. A character that sits down or gets up is drawn from the same
plan: `seat` (the weight on the seat, 0 to 1) and `lean` (rad) of the frame give the trunk its share, as in Three.js.

**Actions during a walk.** The head and the hands follow their targets over the standing, seated or walking body with one
envelope, that of the Three.js runtime (`actionWeight` in `gait/params.ts`: 0.4 s in, 0.4 s out, held to the end of the
shot without an `end`): `look`, the gaze of `press`, `type` and `reach`, and the arm of those three and of `point`. The
head turns to a target in world space, whatever the pelvis and the chest do in the step. `look-around` has no target: it
fades with the idle pose while the character walks, as in Three.js.

**Measured on the drawn feet.** After keying, the adapter evaluates every frame (also those a partial or resumed render
does not draw, and those of a seated character) and writes `report.footContact[cast]`: per frame and foot, the
bone-attached reference points (heel pivot in the foot bone, ball and tip in the toe bone), the ankle, its target and
miss, the joints, the lowest evaluated-mesh vertex per region (heel, ball, toe) and overall, and ten vertices of the
drawn tread that stay the same in every frame (`contact_probe.py`; a region that draws nothing is null).
`cyclesFootContact` (`render-shot.ts`) feeds them, with the plan's points, contact schedule, floor and the number of
frames of the shot, to `measureContact`: a frame that was not sampled is unmeasured, which fails. The shot writes
`foot-contact.json` next to its frames, its record keeps the summary as `footContact` (QC's `foot-contact` check reads
it) with the report's path relative to the output folder. The feet of a finished shot whose record is of older metrics are
measured again from the report beside its frames (`measureKeptCyclesFeet`, no Blender and no browser); when that report is
gone or of another render, the shot stays unmeasured and has to be rendered again (`--force=<shot>`). The shot warns, in the
words of QC's `foot-contact` check, when a P0 limit is exceeded (stance drift 5 mm,
penetration 2 mm, unintended stance lift 3 mm, IK foot-contact error 5 mm, discontinuities 0, unexplained lock loss 0) or a
swinging foot is dragged over the floor by more than 5 mm.
`FAE_CYCLES_BAKE_ONLY=1` (set by `bake.ts`, for `src/cli/foot-contact.ts --backend cycles`, and by the Blender locomotion
test) builds, keys and bakes the feet without importing the set or rendering.

**Measured (2026-12-23, metrics 2.7.0, Blender 5.0.1, bake-only).** The 39 staged cases of the command-line tool that Cycles draws:
walks, corners, turns, reaches, transitions, kneels, crouches and a recoil on the level floor and on the raised tiers, steps up and
down, runs, and the open ground. Every case is within every P0 limit: stance drift ≤ 0.82 mm, penetration ≤ 0.19 mm (level floors
0.01), unintended stance lift ≤ 1.07 mm, IK foot-contact error ≤ 0.03 mm, swing drag ≤ 1.69 mm, no discontinuity, no unexplained lock
loss, no frame without a sample ([both renderers](../FOOT_CONTACT.md#measured)). The pre-2.0.0 planner, measured on the evaluated
rubber sole, slid 52–86 mm per stance and sank up to 59 mm at heel-off.

**The sole at the toe bend.** The plan pitches the foot about the MTP joint, 53–58 mm above the sole plane of these boots,
and a tread that follows the foot there slides h·sin θ backwards while it lifts only a·sin θ − h(1 − cos θ), a being the
distance behind the joint. `costume.flex_sole` therefore gives the tread up to 25 mm behind the joint to the toes, which stand
still through heel-off, and fades it over to the foot in the next 25 mm (`BALL_TREAD`, `BALL_FADE`); the wall between tread
and upper stretches. The sole vertices of the evaluated boot now travel at most 0.80 mm backwards in heel-off while they are
within 0.5 mm of the floor (9.7 mm before), and 2.6 mm while within 2 mm (15.4 mm before); at rest nothing changes. This is
not a P0 metric, which follows the planted points of the sole; `tests/cycles-locomotion-blender.test.ts` fails when it
passes 5 mm.

## Light units

Three.js (r155+, physically based mode) names its units candela, lux and nits, but its shaders use the number as
radiometric intensity at a pixel scale of 1: a Lambert surface of albedo ρ lit by a point light of intensity I at
distance d renders as ρ/π · I/d² (`BRDF_Lambert` = ρ/π, no 683 lm/W factor). Cycles renders a point light of P watts
as ρ/π · P/(4πd²). Equal pixels therefore need:

| Three.js light | Blender |
|---|---|
| point / spot, intensity I | point / spot, power 4π·I W (Blender spot power is specified as for a point light) |
| directional, I | sun, strength I |
| rect area, I (radiance) | area light, power I·w·h·π W |
| hemisphere, sky/ground colour C at I | world colour mean(C)·I/π (uniform; Three.js applies no π to it) |

`GAIN` in `render_contract.py` keeps one calibration factor per family on top of this (1.0 = the derivation). The
first version divided by 683 lm/W as if the Three.js values were photometric; the frames came out about 680× too
dark under the lights and only the emissive screens were visible. Differences that remain by design: Three.js
point/spot lights with a `distance` fade to zero at it, Cycles lights do not; Three.js tone-maps with ACES Filmic,
the adapter with AgX (Medium High Contrast). Measured differences are in
docs/character-visual/07-production-integration.md.

## Errors and logging

- An unsupported shot (no cinematic build, unknown action or prop) is refused before any work; the runner falls
  back to Three.js and logs the reasons, and the validator reports them.
- Blender's exit code, its last lines and the report's warnings go to the run log. A frame count that differs from
  the contract fails the shot.
- The look grade (`grade-stage.ts`) runs two ffmpeg processes, one decoding the frames and one encoding the graded
  ones. A frame that cannot be graded or written ends both, and waits for them, before the shot fails: an encoder left
  waiting for input keeps the Node process alive after the failure is reported. An encoder that exits early fails the
  shot with its own error (`ffmpeg exited <code>` and the end of its output). A decode that fails is reported as
  `graded encode failed (decode <code>)` with the end of the decoder's output; a decoder that cannot be started has
  the code -1 and the error of the start.
- Kept frames go through the shared frames library (`src/lib/media/frames.ts`, ADR-037: `frames.json` of schema
  `fae.frames/2`; the frame folder and the frame key are unchanged, and a version-1 manifest is still read). A changed
  input discards every frame and logs `cycles frames discarded: the render inputs changed` with the inputs that changed.
  A frame Blender fails in is recorded as failed (`cycles frame failed`), and the shot fails with `FrameFailedError`
  once one frame has failed `FRAME_ATTEMPTS` (3) times. A frame drawn again that gives another picture than the
  recorded one logs `nondeterministic frame <shot>/<frame>` (pictures are compared, not files: Blender writes the
  render time into every PNG).
- An abort (`fae cancel`, an interrupted run) stops a Blender that is drawing: `runBlender` takes the job's signal and
  sends SIGTERM, then SIGKILL if Blender is still running `BLENDER_KILL_GRACE_MS` (3 s) later. `renderShotCycles` reads
  the signal before the scene is built, before Blender starts and after it ends. An aborted render logs
  `cycles: Blender stopped by the abort` (frames finished, of how many, the signal) and throws the abort reason; the
  frames Blender finished are recorded and flushed, and the frame it was drawing is not recorded as failed.
- A Blender ends with the process that started it, also when that process is killed with SIGKILL (`kill -9`, the
  OOM killer) and runs no exit handler. On Linux `runBlender` starts Blender through util-linux
  `setpriv --pdeathsig KILL` and a shell line: the first sets the parent-death signal, the second ends when the
  starting process is already gone and otherwise executes Blender in its place (same pid, arguments and environment),
  so the kernel kills Blender when the thread that started it ends. Without `setpriv`
  (another system, or a `setpriv` without `--pdeathsig`) Blender is started directly, as before, and an orphan ends
  only at its next write to the closed output pipe (X19 run R2: 7–10 s, one unrecorded frame that the resume
  discarded).
- The scene diagnostics of a Cycles shot are the runtime's (`buildSceneContract` keeps what `RuntimeSession.load`
  reports): the run logs `cycles shot scene` (meshes, triangles, lights, runtime errors) and warns
  `tracks reference unknown controls`, as the Three.js backend does for its own shots.

## Tests

- `tests/cycles.test.ts`: profiles, device choice, version parsing, blockers, the backend choice per shot (flag,
  `backends.default`, fallbacks), the estimate, the backend QC checks, contract building from a real spec.
- `tests/cycles-fingerprint.test.ts`: the adapter source hash, the asset-pin hash, the production frame key and the
  `lookref --reuse-cycles` key change with the adapter modules (and modules they newly import), the asset pins, the
  Blender version and the adapter facts; they do not change with parity-only modules, or with comments and pin
  order in the fetch script.
- `tests/cycles-resume.test.ts`: frame-level resume (PNG integrity, frame folder, resume key, GLB content hash).
- `tests/cycles-frames.test.ts`: kept frames through the frames library, driven by a stand-in Blender: resume after a
  failure, failed-frame tracking up to `FRAME_ATTEMPTS`, a changed input, report reuse, a selected-frame re-render, a
  folder re-prepared by another writer and an abort; the cases that reach the encode need ffmpeg (skipped without it).
- `tests/cycles-abort.test.ts` (stand-in Blender) and `tests/cycles-abort-blender.test.ts` (the production Blender
  5.0.1 with the MakeHuman assets and ffmpeg; skipped without them): an abort stops Blender within seconds, the render
  throws the abort reason, the finished frames are kept, none is recorded as failed, and a second render draws only
  the rest.
- `tests/cycles-stop.test.ts`: the render stage hands the job's signal through `renderOneShot` to
  `renderShotCycles`, which reads it before the scene is built, before Blender starts and after it ends (fakes: no
  browser, Blender or ffmpeg).
- `tests/cycles-diagnostics.test.ts`: a Cycles shot reports the runtime's scene diagnostics, and QC's `scene` check
  reads them (needs ffmpeg; skipped without it).
- `tests/ffmpeg-pipe.test.ts`: the look grade against an encoder that cannot write its output, a frame that cannot be
  graded (no ffmpeg process is left), a decode that fails and a decoder that cannot be started; a graded encode that
  succeeds holds every frame.
- `tests/character-visual-poc.test.ts`: asset manifest, pinned fetch script, identities export up to date.
- `poc/character-visual/blender/tests.py` (Blender; not in CI): body, costume, gloves, helmets, locomotion metrics,
  contact, identities.
- `tests/cycles-blender5.test.ts`: Blender 5 compatibility. Everywhere, CI included: no Python file of the repository
  (adapter, other Blender scripts, PoC) reads `.fcurves` outside `anim_compat.py`; `Action.fcurves` is gone in Blender
  5.0. With the production Blender installed (skipped otherwise): `tests/blender/anim_compat.py` (slotted actions, per
  slot, a Blender without `is_action_layered`; no assets, seconds), the sampling pattern that `configure` leaves, and, with the MakeHuman assets,
  `test_version_compatibility`, `test_locomotion_drive_partial_walk` (the PoC planner, `locomotion_v1.py`) and
  `test_parity_passes_restore` from `tests.py` (about 2 min), and `render_contract.py` on a 12-frame contract with the
  walking researcher of the hybrid testbed's S02 (one frame, draft profile, about 1 min): the legs are solved with the
  measured foot and no miss, and the report holds the drawn feet of every frame.
- `tests/cycles-locomotion-contract.test.ts` (CI, no Blender): scene contract 2.1.0 — the `locomotion` block equals
  `sampleAt` of the shot's plan, subframes with motion blur, several walks and a turn in one shot, `@` targets (static
  resolved; character and moving targets refused), `legs.py`'s
  heel-strike and toe-limit constants and `ACTION_BLEND` equal the plan's, seated samples, the measured foot of every
  cinematic identity (none for a stale identity hash, in any cast order), every identity record carries `foot` and
  `restLeg`, `cyclesFootContact` on synthetic perfect and sliding feet, the character plan's root track, the schema refusing a 1.x `track`, rounding.
- `tests/cycles-locomotion-blender.test.ts` (the production Blender with the MakeHuman assets; skipped otherwise):
  `tests/blender/legs_selftest.py` on two body proportions (researcher, security: rest identity, exact IK, toe bend,
  out-of-reach miss, measurement, the vertices the probe follows, also of boots that are drawn beside their legs, and seven
  ways to hide the boots, after which nothing is measured), and twelve bake-only runs of `render_contract.py`
  (`tests/blender/drawn_probe.py` follows the evaluated boots, the knees and the head): a walk with a 90° corner, a walk with a
  look (the head against its target and against the Three.js controller), a character that sits down and gets up again,
  a seated shot, a press from a stool (the fingertip against the key), and a kneel, a crouch and a recoil in one shot, whose
  drawn knees are followed too. Each is measured with the foot-contact metrics against every P0 limit, and the tread that
  touches the floor may not travel more than 5 mm. Then a kneel with two presses and a reach around it and a crouch with a press, on the three
  identity models and on two generated bodies (every fingertip within 5 mm, the planted knee on the floor, the face on the target, the
  arms out of the thighs, the trunk and the helmet), and the presses of a kneel and of a crouch at 60 frames a second, in which
  no elbow, fingertip or head may jump.
- `tests/cycles-acting-blender.test.ts` (the production Blender with the MakeHuman assets; skipped otherwise):
  `tests/blender/acting_selftest.py` keys short shots of the operator and reads them back frame by frame: a press on a
  low key and a reach during a turn in which no bone end goes 60 mm in a frame, two actions that overlap, an arm that
  comes up to point without a jump, a head that does not turn over above a low key and looks behind over one shoulder, a
  breath without a hitch, typing at 60 frames a second, one warning for a target out of reach, hands and arms that stay out of the body
  in the idle, the walk, a press and a pointing gesture, at targets in front of the chest and at a high one from a kneel, and
  out of the helmet in a recoil, the belt's vertex count however the waist bends, fingers that bend about their hinge, the carried board within 5° of plumb with the drawn fingers and thumb
  on it and the wrist within 15° of straight, and the drawn palm and fingers within 0 to 3 mm of the board that is read from.
- `tests/cycles-post-tracks.test.ts` (no Blender): the post tracks on frames of a stand-in Blender.
- `tests/sole-rule.test.ts` (python3 with numpy, no Blender; skipped without them): `chooseVertices`
  (`character/gait/sole.ts`, for the Three.js runtime and `identity-sole.ts`) and `sole_vertices` of `contact_probe.py`
  name the same vertices of a foot, and `in_picture` of `contact_probe.py` gives no vertex of an object that Cycles does
  not draw (hidden, unseen by the camera, in a hidden collection, scaled to nothing, transparent).
- `tests/identity-sole.test.ts`: the soles read from a model, and the record of every measured body.

## Changelog

- 0.10.1 — the targets on props outdoors and the foot metrics take the open ground of the scene (`setSeedOf`), as the exported set
  does. Contract unchanged.
- 0.10.0 — close-out of global stage 4 (Part VI). Contract still 1.2.0, not released yet, with two more names:
  `GRADE_SOURCES` and `gradeSourceHash`, the post stage of a graded shot, which is in the key of that shot now. Three.js
  frames do not change; every Cycles frame with a character does, through the belt.
  - **No jumps in the acting.** The hand of a press, reach or type and the lean that brings its shoulder within reach are
    found once per action, before the first frame is keyed (`reach_leans`), and come in and go with it; the arm is solved in
    closed form on every frame (`acting.put_tip`: from the elbow to the fingertip the forearm and the hand are one bone) and
    goes there joint by joint, by the action's weight, as a pointing arm does. The hand reaches in line with its forearm.
  - **One warning for an action that misses**, with the most that it misses, from 5 mm (the limit of an IK contact) instead of
    3 cm. An arm that cannot get there keeps its elbow bent, and the trunk leans no further than that brings the shoulder
    nearer (`acting.lean_to_reach`): past that the shoulder only sinks, and the helmet of a kneeling character came in the way.
  - **Actions that overlap hand over.** The trunk leans for all of them in one, each action takes the arm by its weight from
    where the one before has it, and the head goes from one target to the next the same way.
  - **The head keeps to its target.** `gaze.py` has the rule of the Three.js rig (`character/gaze.ts`): straight ahead between
    the shoulders, and for a target behind over one shoulder, which a gaze keeps from its start to its end (the one where the
    target first lies behind, or the other one when the face would come to look away from it over the first). The neck makes up
    for the lean to a key, so the face stays on it, and how far down it can look (40°) counts from the trunk that a kneel or a
    crouch bends, not from the horizon. A lean to a key adds nothing to it: the head would go 60 mm in a frame.
  - **A deep lean** (more than the common rule's) turns the trunk as well, the shoulder of the reaching arm forward and its
    elbow out: arm and helmet stay apart, and the hand reaches farther.
  - **The elbow goes out for a target in front of the chest** (`ACROSS`), standing, seated, kneeling and crouching: the forearm
    of a hanging elbow went through the chest pack and the suit, up to 2 cm deep, at a button 0.55 m in front.
  - **A kneel and a crouch keep their free hand on its thigh** while the trunk leans over it, and the hips stay down under the
    actions of the hands (the shared plan). The knees bend in the plane of the plan (`legs.py`), as in Three.js.
  - **One breath of 2.6 s**, walking or standing. Its period followed the speed, and the phase jumped with it.
  - **One vertex count for the belt**: its rim is bevelled by edge weight, not by the angle of the bent band.
  - **Every finger bends about its hinge** (`pose.FINGER_BEND`): the relaxed hand, the hands of a press and of a pointing arm
    and both tablet grips. They swung sideways before, across each other
    ([character-visual/09 §9.8](../character-visual/09-shared-identity-models.md)).
  - **Hands hang beside the suit and not in it**: the arms are held out by what the character wears
    (`acting.hang_width`), and an arm goes around the body on its way to a target.
  - **Tablet grips**: the carried board hangs plumb from a neutral wrist, the board that is read from lies on the palm, and
    the fingers and the thumb touch both on the drawn glove ([TABLET_GRIP.md](../TABLET_GRIP.md)).
  - **`kneel`, `crouch-inspect` and `recoil`** are drawn: the pelvis, the legs and the feet are the shared plan's, the
    upper body has the numbers of the Three.js clips, except that the arms of a `recoil` stay clear of the helmet (the
    clip raises both gloves into it). A shot with one of them is no longer refused.
  - The arms of a walk swing as in Three.js: one set of numbers (`WALK_UPPER` in `runtime/clips.ts` and `locomotion.py`,
    held together by `tests/cycles-locomotion-contract.test.ts`). They swung by the speed relative to the cruise of the shot
    with a front elbow of 52 degrees, there by the speed in m/s with 30 degrees: the front forearm hung up to 28 degrees
    further forward.
  - The post tracks of a shot (`post.flash`, `post.glitch`, `post.fade`) reach the Cycles frames
    ([COLOR_MANAGEMENT.md](../COLOR_MANAGEMENT.md)).
  - The sampling pattern is named instead of left to the Blender version ([RENDERERS.md §4.1](../production/RENDERERS.md)).
  - While the poses are keyed, what the character wears is out of the scene's evaluation: the same keys, much sooner.
- 0.9.0 — P0 locomotion (global stage 4, Part VI). **Scene contract 2.0.0** (breaking): each character carries the
  shared locomotion plan (`locomotion`, see [Locomotion](#locomotion)) instead of the 1.x root `track`;
  `render_contract.py` refuses a contract of another major version. Blender draws both legs onto the plan with
  `legs.py` (analytic two-bone IK, the plan's sole orientation, toe bend about the MTP line, measured feet);
  `locomotion.py` keeps only the walking upper body (its footstep planner moved to the PoC as `locomotion_v1.py`);
  `idle2` no longer moves the pelvis or the free leg under contract 2. Several walks and a turn per shot are drawn. Scene
  contract 2.1.0: `LocomotionFrame.pace`, optional; a scene without it is drawn as before, and the fingerprint keeps only the contract's
  major, so finished shots without a run stay valid. `legs.py` bends the knee in the plane of the plan instead of that of the rest
  knee: the drawn knee moves, hips, ankles and feet do not. The identity assets keep their geometry; their names change with
  `legs.py`. `bakeShotFeet` uses the seed of the shot (it was the constant 1); the ground under the feet comes from the seed of the scene. Every frame's drawn feet are measured with the CORE metrics
  (`report.footContact`, `foot-contact.json`, a warning outside the P0 limits). The identity asset version is 4 (the
  measurements carry each identity's rest foot and leg) and `PRODUCTION_RIG_BONES` includes `toe3-1.L/R`. The
  engine depends on contract ^2.0.0 of the character engine. A seated character stands on the planned footprints of its seat (`LocomotionFrame.seated`; `acting.py` no longer
  has a seat) and is measured like any other. `look`, `point`, `press` and `reach` are drawn during a walk too, with the
  envelope of the Three.js runtime. `contact_probe.py` measures the drawn feet, with the sole vertices that a stance is
  followed by; a frame without a sample fails, and so does a boot that Cycles does not draw. The record of a shot keeps `footContact`. The tread of the boots bends
  behind the toe line instead of on it (`costume.flex_sole`). Generated bodies are drawn on their own measured leg and
  foot. `measurements.json` of an identity asset has `knee`, the outline that a kneel rests on. A pressing or reaching hand
  meets its target from a seat too: the reach is measured with the hand as it is posed (`acting.hand_reach`; a hand that
  rested on the thigh is bent back and reaches 7 cm less), so the torso leans far enough, and `acting.contact` learns from
  each of its steps instead of moving the wrist by the whole error every time, which swung to and fro near a straight arm.
  **Contract 1.2.0** (additive): `measureKeptCyclesFeet` measures the feet of a finished shot again from its report, and
  `footContactWarning` is the shot's warning in the words of QC (a value over its limit is never printed as the limit).
  The name of an identity build (`identityAssetName`, `identitySourceHash`, `IDENTITY_SOURCES`) is the character engine's
  and is exported here as before. Frames that Blender drew differently when they were drawn again stay on record until the
  shot is finished, also when its encode fails. Rendered pixels of a shot
  with characters change; the Blender-side sources (`cyclesSourceHash`) and the
  cache key change with them. `bakeShotFeet` (`bake.ts`) measures the feet of a shot without a render, for the foot-contact
  tool.
  **Generated bodies** (Part VI close-out). `builder.py`: `output/…` in a record is the run's output directory (`run_path`,
  `FAE_OUTPUT_DIR`, which `blenderEnv` sets for every Blender); a build-cache file being written carries its process id, and
  the next write removes those of ended processes. `ensureIdentityAsset` takes the run's abort signal, builds in a directory
  of its own, and leaves a complete asset that another run finished first in place.
- 0.8.5 — X19 follow-up (O1). Contract unchanged. On Linux `runBlender` starts Blender through util-linux
  `setpriv --pdeathsig KILL`, so a Blender ends with the process that started it, also after `kill -9` of that process
  (the runner, the OOM killer), which runs no exit handler. X19 run R2 found such an orphan alive 7–10 s, re-parented to
  pid 1, and one frame it wrote that no record names; measured with the production Blender on a draft contract, a
  `kill -9` of the process that ran `render_contract.py` left Blender alive 1346 ms and one unrecorded frame before,
  at most 5 ms and none after, with the same pictures for the frames both drew. Without `setpriv` Blender is started
  as before. Since 2026-12-22 (BL-2) the started shell also ends when the process that asked for it is already gone, and
  the character-detail commands start Blender through `runBlender` too (BL-3).
  Rendered pixels, the Blender-side sources (`cyclesSourceHash`) and the cache key are unchanged.
- 0.8.4 — X19 follow-up (O3). Contract unchanged. A Cycles shot's result says how many frame files it deleted when it
  prepared its frames (`frameSet.discarded`: unrecorded, damaged, or of other inputs; an orphaned Blender's frame after
  a kill of the runner is one), and the render report counts them as `framesDiscarded`. Rendered pixels, the frame key
  and the cache key (`cyclesSalt`) are unchanged.
- 0.8.3 — Stage III Part VI (global stage 4), package X19. Contract unchanged. `render_contract.py`: the two loops that
  log the set's export notes reused `n`, the name of the shot's frame count, so every full-shot render of a set with
  export notes (the lab interior) stopped at frame 0 with `TypeError: 'str' object cannot be interpreted as an
  integer`; a partial render (`only`) and a set without notes were not affected. The loops use `note` (f903f9d;
  `tests/cycles-contract-scope.test.ts`). The change moves the adapter source hash (`cyclesSourceHash`
  `7890af2b41cff3ef`), which is in the Cycles cache key, so cached Cycles shots render again. The engine version is
  not in the shot salt (`cyclesSalt`).
- 0.8.2 — Stage III Part VI (global stage 4). Contract unchanged.
  - Kept frames through the shared frames library (WP4, ADR-037): `frames.json` of schema `fae.frames/2` with
    failed-frame records (`FRAME_ATTEMPTS`), the changed inputs of a discarded set logged, selected frames rendered
    again (`frameRange`), and pictures compared instead of files; `resume.ts` re-exports the library's names. The
    frame key and the frame folder are unchanged, and the encode keeps the arguments Cycles always used
    (`lookahead: 'as-given'`), so the intermediates are the bytes the backend made before (ADR-037, "A real Cycles
    shot").
  - X1: an abort stops Blender while it draws (`runBlender` `signal`, SIGTERM, then SIGKILL after
    `BLENDER_KILL_GRACE_MS`); before, an aborted render waited until Blender had drawn every frame of the shot. A
    Cycles shot returns the runtime's scene diagnostics; before, it returned placeholders (no meshes), so QC's `scene`
    check failed every film with a Cycles shot as an empty scene.
  - Fixes: the look grade's encoder that exits early fails the shot with its own error; Blender's failure message is
    cut by `outputTail`; `seated_legs` (`acting.py`) reports a seat far below the floor point as too low instead of
    stopping the build with a math domain error; `identity_asset.reference_pose` raises when the palm twist does not
    converge. The `acting.py` change moves the adapter source hash and the identity source hash, so cached Cycles
    shots render again and identity assets are rebuilt. The engine version is not in the shot salt (`cyclesSalt`).
- 0.8.1 — Blender 5.0 compatibility of the animation code: Blender 5.0 removed `Action.fcurves` (slotted actions keep
  the F-curves in layers → strips → the channelbag of a slot), and `locomotion.animate` and the parity `neutral` pass
  read it, so on the production Blender 5.0.1 every Cycles shot with a walking character and the `neutral` pass
  failed with an AttributeError. They now read F-curves through `anim_compat.py` (`animation_fcurves`: the channelbag
  of the slot assigned to the object; `Action.fcurves` on a legacy action before Blender 4.4). The production cache
  key (the import closure of `render_contract.py`) changes, so cached Cycles shots render again; identity assets and
  the scene-build cache keep their keys. `tests/cycles-blender5.test.ts`.
- 0.8.0 + scene contract 1.5.0 — production role Blender 5.0.1 (re-baseline in
  [../BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md)); the identity source hash includes the production Blender
  version. Optional `cinematic.generated` in the contract: the builder appends a generated body's rig and body from
  `body.blend` and dresses them with the same costume. Identity assets of generated bodies are named
  `<id>-gen-<request8>-…`, and superseded-asset pruning matches the base name exactly (a prefix test would have
  deleted the generated variant).
- 0.7.0 — Blender roles (`config/blender.json`: `production` 4.5.17, `generation` 5.0.1; `findBlender(cfg, env,
  role)`, `blender-env.ts`); the compositor set-up works on Blender 5.0 (node-group compositor, Glare inputs) and 4.5.
  Production rendering stays on 4.5.17 ([../BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md)).
- 0.6.0 — frame-level resume (`resume.ts`, `frames.json`: render key over the contract, set.glb, Blender-side
  sources and Blender version, plus SHA-256 and a PNG completeness check per frame; only missing frames are
  rendered, and any changed input discards all frames; report field `resumedFrames`). The production cache key is
  now the static import closure of `render_contract.py`, so parity-only code (`parity.py`, `pose_source.py`) does
  not invalidate production renders. All parity passes of a shot run in one Blender process
  (`FAE_PARITY_PASSES`: frame, plate, object-ID matte, and the lighting experiments `shadows`, `direct`, `noemit`
  and `neutral`); every pass is undone pixel-exactly (`test_parity_passes_restore`). Document 09 §9.2.5–9.2.6,
  docs/PERFORMANCE.md.
- 0.5.1 — parity pose source (`pose_source.py`, `FAE_POSE_FILE`: set the rig to the Three.js model's bone matrices for one frame; per-bone frame correction measured in P0, reported as `poseSource`), report field `peakRssMb`; press/type/reach bend the torso until the key is within reach (`acting.lean_to_reach`) and look at it (testbed-hybrid-control S03: fingertip 71 mm short → 1.4 mm). Document 09 §9.2.2, §9.10.
- 0.5.0 — grip-first tablet hold (`acting.hold_tablet`: board placed from the posed hand, fingers to the back face, thumb wrapped onto the front, grip re-applied every frame by `pose.apply_grip` in walk and idle; the free hand acts while the left holds), pointing at the target (`acting.point_at`: wrist at 0.86 of the arm, index finger on the line to the target within 35° of the forearm), deterministic secondary motion of belt pouches (`secondary.py`), report fields `pointing` and `motion.<cast>.grip`/`secondaryPeakDeg`; parity shadow plates (`FAE_SHADOW_PLATE=1`: the character and everything it wears are invisible to the camera but cast shadows). Document 09 §9.8–9.9.
- 0.4.0 — `sit` in the Blender acting library (`acting.seated_legs`, `acting.sit`, same golden values as posture.ts; root keyed per frame) and in `SUPPORTED_ACTIONS`; identity asset version 2: glTF sheen colour = tint × weight (the exporter dropped the weight); pruning keeps the asset just built (`pruneSuperseded`). Document 09.
- 0.3.0 + contract 1.1.0 — identity assets (`identity-assets.ts`, `blender/identity_asset.py`): one skinned GLB per cinematic identity in the reference pose P0, with the shared material specification (`materials._flat` → `fae_spec`, MATERIAL_SPEC_VERSION 1) and neutral-pose measurements, cached under `output/_assets/identities/<id>-<identityHash>-<sourceHash>/`. Scene contract 1.1.0 adds optional `post.bloom` (the shared grade's bloom); the adapter reproduces it with the compositor's Bloom glare.
- 0.2.0 — light conversion fixed (Three.js values are radiometric at pixel scale 1; no 683 lm/W), hemisphere → world
  radiance divided by π; Blender is killed with the CLI; wired into the runner (`src/pipeline/backends.ts`).
- 0.1.0 — first version: scene contract 1.0.0, GLB set export, keyed camera/lights/exposure, fog volume, cinematic
  characters with walk (track-driven) and standing actions, profiles and device selection from config.
