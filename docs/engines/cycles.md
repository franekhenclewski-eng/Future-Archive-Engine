# Cycles render backend (experimental)

**Purpose.** Render chosen shots in Blender/Cycles with the cinematic characters (MakeHuman CC0 body, sealed-suit
costume, constructed gloves, helmet variants, planned locomotion), from the *same* spec that drives the Three.js
backend. Everything after rendering (audio, captions, compose, QC, approvals) is shared and unchanged.

**Status: experimental, behind a feature flag.** Off by default (`config/render.json` → `backends.cycles.enabled`);
`FAE_CYCLES=1` switches it on for one session. With the flag off, a shot that asks for Cycles renders in Three.js
and the run logs why. ARCHIVE 001–003 do not ask for it.

## How a shot reaches Blender

```
spec + shot (render.backend = "cycles")
  │  Three.js runtime: load the shot, FAE.sample(frame) for every frame, FAE.exportSet(0)
  ▼
scene.json (src/core/scene-contract.ts, v1.0.0) + set.glb          ← one resolution of the shot, renderer-neutral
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
| `hardware.py` | device probe (`FAE_HARDWARE {json}`) and device set-up |

## Configuration

`config/render.json` (zod: `RenderConfig` in `src/core/config.ts`):

| Key | Meaning |
|---|---|
| `backends.cycles.enabled` | the feature flag (`FAE_CYCLES=1` overrides it for a session) |
| `cycles.blender` | `auto` or a path; `FAE_BLENDER` wins |
| `cycles.minVersion` | oldest Blender accepted (4.2.0) |
| `cycles.device` | `auto` (best GPU, else CPU), `cpu`, `gpu` (refused without a GPU); `FAE_CYCLES_DEVICE` wins |
| `cycles.qualityToProfile` | run quality → profile: draft → `draft`, preview → `review`, final → `production` |
| `cycles.profiles.*` | resolution scale, samples, adaptive threshold, denoise, volumetrics, volume step rate, bounces, motion blur, persistent data |

`npm run fae -- hardware` shows the Blender found, the devices and the device the configuration would use.

## Characters

A character is defined once in `src/engines/character/characters.ts`. Its optional `cinematic` block (body shape,
costume system and version, preset, helmet, marking) is what this backend needs on top of the shared height and
gait. `npm run fae -- characters export` writes `src/engines/cycles/blender/identities.json` for Python; a test fails
when that file drifts from the library. The identity hash (`identityHash`, sha256 of the whole definition) is
recorded in `scene.json` and printed by the builder; the adapter warns when they differ.

## Light units

Three.js uses physical units (r155+): point/spot candela, directional lux, rect-area nits. The adapter converts at
683 lm/W: point/spot W = cd·4π/683, sun W/m² = lux/683, area W = nits·w·h·π/683, then applies one gain per light
family (`GAIN` in `render_contract.py`). Hemisphere lights become the world colour. The gains start at 1.0; their
calibration against the Three.js render is recorded in docs/character-visual/07-production-integration.md.

## Errors and logging

- An unsupported shot (no cinematic build, unknown action or prop) is refused before any work; the runner falls
  back to Three.js and logs the reasons, and the validator reports them.
- Blender's exit code, its last lines and the report's warnings go to the run log. A frame count that differs from
  the contract fails the shot.

## Tests

- `tests/cycles.test.ts`: profiles, device choice, version parsing, blockers, contract building from a real spec.
- `tests/character-visual-poc.test.ts`: asset manifest, pinned fetch script, identities export up to date.
- `poc/character-visual/blender/tests.py` (Blender; not in CI): body, costume, gloves, helmets, locomotion metrics,
  contact, identities.

## Changelog

- 0.1.0 — first version: scene contract 1.0.0, GLB set export, keyed camera/lights/exposure, fog volume, cinematic
  characters with walk (track-driven) and standing actions, profiles and device selection from config.
