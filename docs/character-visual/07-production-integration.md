# 7. Production integration — hybrid backends, shared characters, testbed

Status: **experimental, behind a feature flag (off).** The Cycles backend is wired into the production runner and
validated on an independent testbed; ARCHIVE 001/002/003 are untouched and do not ask for it. Three.js remains the
default renderer. Nothing here is a creative approval: the frames below are technical evidence for the user's own
review. Legend: **done+verified** (run and output read, or frame inspected), **implemented, not verified**,
**proposed**, **blocked**.

Earlier documents: 03 (PoC iteration 1), 04 (architecture proposal), 06 (iteration 2). This document records what
was built on top of them and what was measured.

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
| + ACES pre-scale | see §7.4 | | |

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

(Filled from the runs below; every number is from a run whose log or report was read.)

## 7.5 Limitations

- One walk per shot; no acting during a walk (warned); no `operate`, `examine`, `kneel`, `turn`, `write`,
  `listen`, `shield-eyes`, `recoil`, `startle`, `stare`, `crouch-inspect` in Blender yet — such shots stay on
  Three.js.
- Held props in Cycles: tablet only.
- Fog only with volumetrics (review/production profiles); drafts warn and skip it.
- Particles, sprites and lines (dust, light beams drawn as sprites) are not exported to Cycles.
- The contract samples lights per frame; a set with many lights makes the scene file and the Blender keyframes
  large (S03: 62 lights × 90 frames).
- GPU rendering is implemented (device choice, OPTIX/CUDA/HIP/METAL/ONEAPI) but **not verified**: this machine has
  no GPU, and renting one was not authorised.
