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
scene.json (src/core/scene-contract.ts, v1.5.0) + set.glb          ← one resolution of the shot, renderer-neutral
  │  blender -b --python src/engines/cycles/blender/render_contract.py -- scene.json frames/ report.json
  ▼
frames/f0000.png … + report.json (device, per-frame seconds, identity hashes, contact error, warnings)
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
| characters | library definition + `evaluateLocomotion` (the solver the Three.js rig and the footstep audio use) | `builder.build` + `locomotion.animate` driven by the track, or the acting library |

## Public interface (`src/engines/cycles/index.ts`)

| Export | Meaning |
|---|---|
| `cyclesBlockers(spec, shot)` | why a shot cannot use this backend (no cinematic build, an action or prop not implemented, more than one walk) |
| `buildSceneContract(...)` | write `scene.json` + `set.glb` for one shot |
| `renderShotCycles(...)` | render one shot to the intermediate MP4; returns the Blender report |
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
| `pose.py`, `acting.py` | bone helpers; acting library (idle, arm IK with fingertip contact, press, point, tablet carry) |
| `locomotion.py` | footstep planner; follows an external root track (`Gait.drive`) so both backends agree |
| `anim_compat.py` | F-curves of an action on every Blender the adapter accepts: the channelbag of the assigned slot on a slotted action (Blender 4.4+; 5.0 removed `Action.fcurves`), `Action.fcurves` on a legacy one. Every other script reads F-curves through it (`locomotion.py`, `parity.py`, the PoC's `scenes.py`); [BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md) |
| `grip.py` | the reading tablet grip (`character/interaction.ts` "read"); kept out of `acting.py` so it is not an identity-asset source |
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
  slot, a Blender without `is_action_layered`; no assets, seconds) and, with the MakeHuman assets,
  `test_version_compatibility`, `test_locomotion_drive_partial_walk` and `test_parity_passes_restore` from `tests.py`
  (about 2 min), and `render_contract.py` on a 12-frame contract with the walking researcher of the hybrid testbed's
  S02 (one frame, draft profile, about 1 min).

## Changelog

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
