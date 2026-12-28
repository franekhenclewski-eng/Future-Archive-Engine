# 7. Production integration — hybrid backends, shared characters, testbed

Status: **experimental, behind a feature flag (off).** The Cycles backend is wired into the production runner and
validated on an independent testbed; ARCHIVE 001/002/003 are untouched and do not ask for it. Three.js remains the
default renderer. Nothing here is a creative approval: the frames below are technical evidence for the user's own
review. Legend: **done+verified** (run and output read, or frame inspected), **implemented, not verified**,
**proposed**, **blocked**.

Earlier documents: 03 (PoC iteration 1), 04 (architecture proposal), 06 (iteration 2). This document records what
was built on top of them and what was measured. Document 08 proposes the next step for environments (reusable,
data-driven layouts).

## 7.1 Decisions (ADR)

| # | Decision | Why | Reversible by |
|---|---|---|---|
| 1 | One **scene contract** (`src/core/scene-contract.ts`, v1.0.0) between the spec and any renderer. The Three.js runtime resolves the shot (camera rig, handheld, lighting preset, controls) and samples it per frame; other backends consume the samples | The Three.js runtime already is the one implementation of camera grammar, lighting presets and set building. Re-implementing them in Python would fork the look; sampling guarantees the same camera and lights | deleting the `cycles` engine; nothing else depends on the contract |
| 2 | The set travels as a **GLB exported from the runtime** (`FAE.exportSet`), characters do not | One set definition; characters are rebuilt natively per backend from the shared identity | — |
| 3 | **Characters are defined once** (`src/engines/character/characters.ts`), with an optional `cinematic` block; `identities.json` for Python is generated and checked by a test; `identityHash` travels in the contract and is printed by the builder | Identity drift between backends is detectable, not a convention | — |
| 4 | **Root motion from one solver** (`evaluateLocomotion`): the Blender walk planner follows the contract track (`Gait.drive`) | Footstep audio, Three.js rig and Cycles agree on where a character is at every frame | — |
| 5 | **Per-shot backend choice with fallback** (`src/pipeline/backends.ts`), flag off by default, Cycles one shot at a time | Existing workflow unchanged; a shot that cannot be drawn is drawn by Three.js with a logged reason, never dropped | `backends.cycles.enabled` |
| 6 | **Profiles by run quality** in `config/render.json` (draft / review / production) and **device** `auto|cpu|gpu` | CPU → GPU is a configuration change; no code path differs | config |
| 7 | **Testbeds** (`testbeds/<id>`) for technical scenes | ARCHIVE films stay untouched; engines get independent test scenes | delete the directory |

## 7.2 Light units — derivation and calibration

The first adapter version treated the Three.js values as photometric (cd, lux, nits) and divided by 683 lm/W. The
first end-to-end frame was almost black except for emissive screens. Reading the Three.js shaders (r155+ physical
mode): a Lambert surface of albedo ρ under a point light of intensity I at distance d renders as ρ/π · I/d²; there
is no 683 anywhere. Cycles renders a point light of P W as ρ/π · P/(4πd²). Equal pixels need P = 4πI; the full
table is in docs/engines/cycles.md. Second cause: Three.js `ACESFilmicToneMapping` multiplies by exposure / 0.6
before its curve; AgX has no pre-scale, so the adapter divides the exposure by 0.6 as well.

Measured on testbed S03, frame 0, draft profile (324×576, 8 samples), Three.js draft still at the same frame,
mean linear luminance after decoding sRGB:

| Adapter version | Cycles | Three.js | Ratio |
|---|---|---|---|
| 683 lm/W conversion | — (only screens visible; not measured) | 0.0337 | — |
| radiometric conversion, no ACES pre-scale | 0.0179 | 0.0337 | 0.53 (top 0.55, middle 0.58, bottom 0.47) |
| + ACES pre-scale (run 2 frames, operator moved to the keyboard) | 0.0325 | 0.0363 | 0.90 (frame 48: 0.0328 / 0.0326 = 1.01) |

The 0.53 matches the 0.6 pre-scale within the difference of the two tone curves, which is why the pre-scale is
applied as an exposure correction and not as a light gain. Per-family `GAIN` stays 1.0.

Remaining by design: Three.js point and spot lights with a `distance` fade to zero there, Cycles lights do not
(the control centre's 50 desk-monitor glow lights at 0.3 with a 2.2 m cut-off add a little more fill in Cycles);
Cycles has global illumination and contact shadows, Three.js at draft has neither; tone curves differ in the
highlights.

## 7.3 Testbed `testbed-hybrid-control`

`testbeds/testbed-hybrid-control/project.json`, control-centre set, three cinematic identities:

| Shot | Backend asked | Content | Why |
|---|---|---|---|
| S01 | Three.js | operator works the console (`operate`), security looks at the wall | `operate` is not in the Blender acting library: shows the validator / fallback path |
| S02 | Cycles | researcher walks the upper tier with a tablet, towards the camera | walk planner driven by the shared track, prop carry |
| S03 | Cycles | operator presses a key, security looks at the main display and points at it | standing acting, two characters, pointing from a three-quarter front view |

## 7.4 Results

Every number below is from a run whose log, report or frames were read. Machine: cloud container, 4 vCPU Xeon @
2.30 GHz, no GPU, Blender 4.5.17 LTS (Cycles CPU), Chromium SwiftShader for Three.js. Draft profile: 324×576, 8
samples, denoised, no volumetrics. All results are **technical**; none of them is a creative approval.

### 7.4.1 Backend selection, fallback, cache — done+verified

- Flag off (default): `fae validate testbed-hybrid-control` passes; a run draws all three shots in Three.js and logs
  the fallback per shot. `FAE_CYCLES=1`: S02 and S03 go to Cycles, S01 stays on Three.js (asked for nothing).
- A shot asking for Cycles with an action the adapter lacks (`operate`) is refused by `cyclesBlockers` and the
  validator warns `render.backend "cycles" → Three.js` (unit-tested; S01 is the example).
- Three.js cache keys are unchanged (the backend salt is added only for Cycles shots; unit-tested). Re-running
  the testbed skipped S01 (cached) while S02/S03 rebuilt after an adapter change, because the Cycles key includes
  the hash of the Blender-side sources.
- Interrupting the runner (SIGINT/SIGTERM) kills the Blender child; before the fix an orphaned Blender kept
  rendering and the runner's retry started a second one.

### 7.4.2 Light calibration — done+verified

Mean linear luminance Cycles / Three.js on S03 (§7.2), run 2 frames: 0.90 at frame 0 and 1.01 at frame 48. The
median ratio is lower (0.56 / 0.69) and so is the top third of the frame (0.61 / 0.76): Cycles draws the dark ceiling and the room
depth darker (no fog at draft, different tone curve, Three.js point lights cut off at `distance` but its ambient
hemisphere is flat). Good enough for a first contract; not a match. Screens and practicals agree closely; the
helmet visor reads differently (Three.js biosuit visor is an approximation of the cinematic one).

### 7.4.3 Timing — done+verified

| Run | Shot | Characters | Frames | Build | Render | Total |
|---|---|---|---|---|---|---|
| 1 (characters built after the set) | S03 | 2 | 90 | 270 s | 5.18 s/frame | 745 s |
| 1 | S02 | 1 (walk) | 75 | 120 s | 4.46 s/frame | 462 s |
| 2 (characters built before the set) | S03 | 2 | 90 | 100.5 s | 4.91 s/frame | 550 s |
| 2 | S02 | 1 (walk) | 75 | 59.9 s | 4.48 s/frame | 403 s |
| 3 (step-timing fix, after the `--shot` path fix) | S02 | 1 (walk) | 75 | 54.8 s | 4.55 s/frame | 403 s |
| — | S01 Three.js draft | 2 | 75 | — | 0.54 s/frame | 41 s |

Building the characters before importing the set cut the build by 2.7× (Blender's dependency graph re-evaluated
the 19 MB set on every rig operation). Cycles draft is about 9× the Three.js draft per frame on this machine, plus
about 50 s per character per shot. These figures are in `config/render-benchmarks.json`; `fae estimate` uses them
and labels each shot measured / benchmark / theoretical. GPU figures are **theoretical** (assumed 10× speed-up;
no GPU here, renting one was not authorised).

### 7.4.4 Walk (S02) — done+verified

Two bugs in the drive branch of the Blender walk planner (`locomotion.py`), both found on S02 and both with a
Blender regression test (`test_locomotion_drive_partial_walk`, ease-in drive like the contract tracks):

1. The drive was scaled by the distance driven, not by the path's polyline length: a shot ending at 2 m of a
   4.85 m path ran 2.4× ahead (planted foot floating 443 mm, sliding 172 mm). Fixed with `Path.poly_length`.
2. Steps were timed by the cadence at the speed where each step started. During the track's ease-in (0 → 0.92 m/s
   in 0.5 s) the first step landed at 1.01 s while the body had already moved 0.6 m: the stance leg over-stretched
   by up to 129 mm. Steps are now timed by the speed at their middle (first step at 0.79 s).

| S02 metric | Run 2 | Run 3 |
|---|---|---|
| planted foot float | 33.7 mm | 0.04 mm |
| planted foot drift | 42 mm | 0.04 mm |
| stance-leg over-stretch | 129 mm | 12.6 mm (at 0.70 s, during the ease-in) |

Blender suite after both fixes: 16/16 passed (drive test: root 2.26 m vs track 2.24 m, float 0.1 mm, drift 0.1 mm,
over-stretch 0.0 mm).

### 7.4.5 Hand contact (S03) — staging error, caught

S03 asks the operator (1.79 m) to press a key on a 0.79 m desk while standing. The adapter measured the target
0.74 m from the shoulder against a 0.74 m straight-arm reach and drew the fingertip 75.1 mm short (run 2; 185 mm in
run 1 before the operator was moved to the keyboard). QC `cycles-contact` fails it (> 30 mm). The cause is
physical, not numeric: the shoulder is 0.64 m above the keyboard, and neither backend bends at the waist for a low
target (Three.js leans only for targets far away horizontally). The validator used estimated proportions and
called the press reachable; it now uses the rig measured by the adapter (below) and warns, in agreement with the
adapter. The fix for the shot is staging (a target at standing height) or a new pose (seated, or bending at the waist for a low
target: **proposed**, both backends), not a tolerance.
The contact solver itself is verified on reachable targets by `test_interaction_contact` (1.1 / 1.8 / 1.6 mm).

Measured proportions (adapter report `body`), now `MEASURED_BODY` in `src/pipeline/staging.ts`. Reach comes from
bone lengths and is stable; shoulder height is read from the animated rig, so it is a standing figure only for the
standing characters of S03. Shoulder half-width (new in the report): researcher 0.161 m (0.097 H; the validator's
estimate is 0.105 H).

| Identity | Height | Shoulder height | Reach (arm + hand) |
|---|---|---|---|
| researcher-hb04 | 1.66 m | 1.253–1.294 m while walking (0.755–0.780 H; not a standing measurement) | 0.627 m (0.378 H) |
| operator-ops11 | 1.79 m | 1.457 m (0.814 H) | 0.736 m (0.411 H) |
| security-sec02 | 1.84 m | 1.497 m (0.814 H) | 0.756 m (0.411 H) |

The same validator, run on ARCHIVE 001 (not changed), warns on S04 and S08: the lead's (1.72 m) `type` target is 0.90 m
from the shoulder against about 0.71 m of reach. Reported to the user; the film is theirs to change.

### 7.4.6 Visual comparison — done+verified (frames inspected)

`docs/character-visual/hybrid-testbed.jpg`: Cycles (left) and Three.js (right) of each pair, S02 frame 36 (run 3)
and S03 frames 0 and 48 (run 2). Matching: camera, composition, character placement and scale, the walk's
position along the path, the held tablet, look and point timing. Differences, largest first:

1. **Helmets do not read as the same identity.** Three.js draws the operator with a bright helmet lamp flare and
   the security officer with an opaque black dome; Cycles draws clear visors with a lit band. The Three.js biosuit
   is an approximation of the cinematic costume, so the shared identity (same hash) does not yet mean the same
   look. This is the main gap before a film could mix backends within a scene.
2. S02 in Cycles is darker around the walker (the upper tier is lit mostly by fill that Three.js approximates with
   a flat hemisphere); the mean-luminance match of §7.4.2 holds for S03, not for every shot.
3. ~~LED strips along the desks (Three.js `Line` objects) are missing in Cycles: lines are not exported to the
   GLB.~~ **Corrected in document 09 §9.5:** the runtime has no `Line` objects; the desk LEDs are instanced meshes
   and reach Cycles (zoomed frames). The real export gap was custom-shader meshes (haze cones, sky domes, the
   device core), now handled.
4. No fog in the Cycles draft; Cycles adds contact shadows and bounce light.
5. In S03 the operator's pressing hand is hidden behind the monitor in both backends, and it falls short of the
   key anyway (§7.4.5).

## 7.5 Limitations

- No `operate`, `examine`, `write`, `listen`, `shield-eyes`, `startle`, `stare` in Blender yet — such shots stay on
  Three.js. (The first version also drew one walk per shot and no acting during it. Since the shared locomotion plan a shot
  has as many walks and turns as the spec asks for, and the hands and the head act during them; `kneel`, `crouch-inspect`
  and `recoil` came in Part VI: [../engines/cycles.md](../engines/cycles.md).)
- Held props in Cycles: tablet only.
- Fog only with volumetrics (review/production profiles); drafts warn and skip it.
- Particles, sprites and lines (dust, light beams drawn as sprites) are not exported to Cycles.
- The contract samples lights per frame; a set with many lights makes the scene file and the Blender keyframes
  large (S03: 62 lights × 90 frames).
- GPU rendering is implemented (device choice, OPTIX/CUDA/HIP/METAL/ONEAPI) but **not verified**: this machine has
  no GPU, and renting one was not authorised.
- Helmet look differs between backends (§7.4.6 item 1); the Three.js costume is an approximation of the cinematic
  identity. *Addressed behind a flag in document 09 (shared identity model).*
- ~~No seated or bending pose in either backend: desk work at seated height cannot be staged with contact (§7.4.5).~~
  Superseded: seated posture (`sit`) in both backends, document 09 §9.4. Bending/leaning against a surface: still
  missing.
- ~~Lines (LED strips) are not exported to Cycles.~~ Superseded: see document 09 §9.5.
- The stance leg still over-stretches by up to 12.6 mm during a fast ease-in (S02, 0.70 s); the Blender test
  allows 20 mm.
