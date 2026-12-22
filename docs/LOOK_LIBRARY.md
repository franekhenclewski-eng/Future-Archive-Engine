# Look library — reusable rendering components

Part 2 target: **cinematic stylized realism** that future productions can reuse without touching ARCHIVE 001–003.
The library lives in `src/core/look` (pure data and math, shared by the validator, the Three.js runtime, the scene
contract and the Cycles adapter). Related: [LIGHTING.md](LIGHTING.md), [MATERIALS.md](MATERIALS.md),
[ATMOSPHERE.md](ATMOSPHERE.md), [CAMERA.md](CAMERA.md), [COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md),
[RENDERER_COMPATIBILITY.md](RENDERER_COMPATIBILITY.md), [REFERENCE_SCENES.md](REFERENCE_SCENES.md).

## Components and manifests

Every component carries a manifest (`src/core/look/manifest.ts`): `id`, `version` (SemVer), `kind`
(lighting | material | atmosphere | camera | grade | look), `description`, `dependencies` (`id@version`),
renderer support per backend (`native` | `approximate` | `none`) with a one-line note, and `status`
(`stable` | `experimental`).

| Kind | File | Library 1.0.0 (later additions in brackets) |
|---|---|---|
| lighting rig | `src/core/look/lighting.ts` | laboratory, industrial, emergency, cold-scifi, warm-interior, high-contrast, low-key, exterior, backlight-rim, practicals (library 1.2.0: laboratory, industrial, emergency, warm-interior, high-contrast, low-key and backlight-rim 1.1.0, whose lights stand inside the rooms of the library, in `src/core/look/index.ts`) |
| PBR material | `src/core/look/materials.ts` | 6 metals, 6 glasses, suit fabric, canvas, rubber, glossy polymer, matte plastic, carbon fibre, composite, concrete, wall paint, glazed ceramic, epoxy floor, powder coat, organic specimen |
| atmosphere | `src/core/look/atmosphere.ts` | clear, lab-haze, industrial-dust, smoke, steam, exterior-perspective, volumetric-shafts |
| camera | `src/core/look/camera.ts` | documentary-s35, cinema-ff-prime, vintage-anamorphic-look, clean-reference (+ composition presets) |
| grade | `src/core/look/grade.ts` | archive-legacy (stable), neutral-reference, cinematic-neutral, teal-amber, cold-scifi, warm-interior, bleach-bypass (1.1.0: the last five with the calibrated bloom model `excess`) |
| falloff (Part 4) | `src/core/look/falloff.ts` | authored (stable, the legacy behaviour), physical (experimental) |
| bloom clamp (internal Stage 1 D3, global stage 1) | `src/core/look/bloom-clamp.ts` | glint-clamp (experimental; ceiling 128, Three.js only) |
| look preset | `src/core/look/index.ts` | lab-clean, industrial-dust, emergency-alert, cold-scifi, warm-interior, noir-contrast, low-key-mystery, exterior-day, rim-silhouette, practical-glow, measurement (1.1.0: all but `measurement`, pointing at the 1.1.0 grades; 1.2.0: lab-clean, industrial-dust, emergency-alert, warm-interior, noir-contrast, low-key-mystery and rim-silhouette, pointing at the 1.1.0 rigs) |

## Using it in a production

```json
{ "look": { "preset": "lab-clean@1.2.0" },
  "shots": [ { "id": "S04", "look": { "grade": "teal-amber@1.1.0", "subject": "@researcher" } } ] }
```

- Production `look` applies to every shot; a shot's `look` overrides field by field (a shot `preset` replaces the
  production's parts unless the shot names them).
- References are exact versions. `npm run fae -- validate <id>` refuses unknown references (and lists the versions
  that exist) and refuses experimental components in ARCHIVE productions (`archive-NNN-…`).
- `subject` (anchor, `@target` or coordinates) is what the rig is placed around; default: the first character, else
  the camera target. The rig is placed from the camera at the start of the shot. The validator warns when a rig light
  lands outside the room of an interior set ([LIGHTING.md](LIGHTING.md#rigs-and-rooms)).
- `ambientOcclusion` (optional, no default) replaces the rig's Three.js ambient factor `threejsOcclusion`: a number
  in (0, 1], or `"set@1.0.0"` for the value measured for the shot's environment (`src/core/look/occlusion.ts`,
  [LIGHTING.md](LIGHTING.md#ambient-calibration-part-3)). It needs a lighting rig, changes only Three.js (Cycles
  occludes world light with the geometry) and is refused in ARCHIVE productions.
- `falloff` (optional, no default, Part 4): a falloff model `id@version` for the set's own point and spot lights
  ([LIGHTING.md](LIGHTING.md#light-falloff-contract-part-4)). It is not part of any preset and needs no rig.
- `probeCap: "unoccluded"` (optional, no default, Part 4) applies the environment probe's cap before the Three.js
  ambient factor, so Cycles' probe light no longer depends on that factor
  ([LIGHTING.md](LIGHTING.md#environment-probe-cap-part-4)). It needs a lighting rig and is refused in ARCHIVE
  productions.
- `bloomClamp` (optional, no default, internal Stage 1 decision D3): `"glint-clamp@1.0.0"` limits the luminance one
  pixel may feed into the Three.js bloom, against the flicker of an aliased sub-pixel glint
  ([engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md#d3-bloom-input-clamp)). Cycles is
  unchanged. Refused in ARCHIVE productions.
- `inscatter` (optional, no default, shot level only, internal Stage 1 decision D4): the Three.js in-scattering strength
  for one shot, replacing the atmosphere profile's. It needs an atmosphere, is refused in ARCHIVE productions, and the
  validator warns until it is checked against Cycles
  ([engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md#d4-per-shot-in-scattering)).

## Immutability: shared components cannot silently change a production

- Specs pin `id@version`; nothing has a default.
- `src/core/look/snapshots.json` records a content hash of every published component; `tests/look.test.ts` fails when
  a published component changes or a new one is added without updating the snapshot. Change = publish a new version.
- The spec field is optional with no default, so specs without it keep their `scriptHash`, approvals and cache keys,
  and their payloads (test: ARCHIVE 001–003 payloads carry no look).
- Scene contract 1.2.0 (looks), 1.3.0 (tablet `grip`) and 1.4.0 (light `decay`, falloff contract) add optional fields only; the Cycles adapter reads them only
  when present.
- Use the newest version of a component in new work. 1.1.0 grades and looks differ from 1.0.0 only by the calibrated
  bloom (`model: 'excess'`, [REFERENCE_SCENES.md](REFERENCE_SCENES.md)); 1.1.0 rigs differ from 1.0.0 only by where
  one or two of their lights stand, and 1.2.0 looks from 1.1.0 only by the rig ([LIGHTING.md](LIGHTING.md#rigs-and-rooms)).
  Older versions stay available for specs that pin them.

## Data flow

```
spec.look + shot.look ─resolveLook─▶ ResolvedLook (payload.look)
   Three.js runtime: render/runtime/look.ts (rig, ambient, environment scale, atmosphere)
                     render/runtime/post.ts  (grade + lens: the shared post math)
                     render/runtime/pbr.ts   (material presets, material-swatches prop)
   scene contract:   lights (with group, radius) + look {view, shadowPolicy, ambientScale, atmosphere, shutter, grade}
   Cycles adapter:   render_contract.py (view transform, shadows, world scale, volume, motion blur)
                     cycles/grade-stage.ts (the shared post stage on the PNG frames)
```

Adding a component: add it to its file with a new `id` or a higher `version` (never edit a published one), run
`npx tsx src/core/look/snapshot.ts > src/core/look/snapshots.json`, add it to the reference suite if it is visual, and
note the renderer differences in [RENDERER_COMPATIBILITY.md](RENDERER_COMPATIBILITY.md).
