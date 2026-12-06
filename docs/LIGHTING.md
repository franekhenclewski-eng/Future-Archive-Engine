# Lighting model and cinematic light rigs

Look library ([LOOK_LIBRARY.md](LOOK_LIBRARY.md)), `src/core/look/lighting.ts` (data), `src/engines/render/runtime/look.ts`
(Three.js), `src/engines/cycles/blender/render_contract.py` (Cycles). Measured results:
[REFERENCE_SCENES.md](REFERENCE_SCENES.md).

## What is explicit in a rig

Part 1 found three causes of the brightness gap between the renderers (doc 09 §9.2.6): the shadow policy (largest),
the unoccluded Three.js ambient (68 % of the light on the S02 figure) and, much smaller, the view transform. A rig
makes every one of them an explicit, versioned parameter instead of a side effect:

| Component | Parameter | Three.js | Cycles |
|---|---|---|---|
| Rig lights (key, fill, rim, kicker, practical, bounce, background, sun) | type, colour temperature or colour, **target illuminance at the aim point**, azimuth/elevation from the camera axis, distance, aim height, cone and penumbra, area size, source radius, shadow flag | SpotLight / PointLight / DirectionalLight / RectAreaLight, physical falloff (decay 2) | the same lights through the scene contract (`group` = role, `radius` → soft shadow size, sun angle) |
| Intensity | illuminance E at distance d: spot/point candela = E·d², rect radiance = E·d²/(w·h), directional = E | as computed | P = 4πI (point/spot), I (sun), I·w·h·π (area): the Part 1 derivation, `GAIN` = 1 |
| Shadows | `shadow` per light + `shadowPolicy` | shadow maps (blur radius from the source radius) | traced; `cast-shadow` policy = exactly the flagged lights |
| Ambient | `ambient {illuminance, kelvin, ground, threejsOcclusion}` | hemisphere light × `threejsOcclusion` (and the probe at the same level) | world light × `ambientScale` = 1/`threejsOcclusion`, occluded by the real set |
| The set's own lights | `environment` (multiplier) | scaled every frame after the set's updaters | carried by the contract at the scaled value |
| Exposure | grade `exposureBias` (stops) | `toneMappingExposure` × 2^bias | view exposure, same formula |

Rect lights never cast shadows (Three.js `RectAreaLight` has none), so a soft *shadowing* key is a spot with a large
source radius. All ten rigs use the `cast-shadow` policy so that both renderers shadow the same lights.

## Rigs (library 1.0.0, experimental)

| Rig | Key | Other lights | Ambient (lux · K) | Set lights × |
|---|---|---|---|---|
| `laboratory` | soft 5000 K spot, 50° up | warm rect fill, neutral rim | 0.35 · 5500 | 0.55 |
| `industrial` | hard 2400 K sodium spot | cool rect bounce, 2900 K practical | 0.25 · 6200 | 0.7 |
| `emergency` | saturated red spot from above | amber rim | 0.06 · 4000 | 0.3 |
| `cold-scifi` | soft 9000 K spot | 14 000 K rim, cyan rect fill | 0.3 · 10 000 | 0.5 |
| `warm-interior` | 3000 K spot | 3400 K rect fill, 4300 K rim | 0.35 · 3200 | 0.6 |
| `high-contrast` | hard 5600 K side spot, 10 lux | — | 0.06 · 6000 | 0.25 |
| `low-key` | dim 4300 K side spot | thin rim | 0.04 · 6000 | 0.15 |
| `exterior` | 5200 K sun, 32° | sky hemisphere | 0.9 · 9000 | 1 |
| `backlight-rim` | two strong rims | faint frontal rect fill | 0.1 · 6000 | 0.3 |
| `practicals` | 2700 K practical point | 7500 K screen-glow rect | 0.12 · 5000 | 0.4 |

Rigs are placed from the camera at the start of the shot around the look's `subject`, so a rig looks the same at
any camera distance and for any staging. A shot that wants a different balance names a different rig or version.

## Per-light diagnostics

`npx tsx src/cli/lookref.ts <project> preview --lights=S01,S03` renders, in both renderers, the shot with only one
light group switched on: each rig role (`key`, `fill`, `rim`, …), `set` (the environment's own lights) and `ambient`
(hemisphere lights, the probe, the world). The report gives the mean luminance of each group per renderer and the
ratio Cycles / Three.js, and splits the frame into directly lit and shadowed regions from the key-only frame
(`litShadowMasks`), so a gap can be attributed to a light and to lit or shadowed surfaces.

Grouping uses the light's `group` (rig role) from the scene contract; a light without one is `set`, a hemisphere is
`ambient`. Emissive surfaces (screens, LED strips) are not lights and stay on in every solo frame, in both renderers.

## What the diagnostics showed (S03, laboratory rig, lab-interior set)

Mean luminance of the display-referred frame, raw (view transform only: no bloom, no grade), Cycles / Three.js:

| Group | Three.js | Cycles | Cycles / Three.js |
|---|---|---|---|
| key (soft spot, shadowed) | 0.0164 | 0.0104 | 0.63 |
| fill (rect, unshadowed) | 0.0062 | 0.0082 | 1.32 |
| rim (spot, shadowed) | 0.0116 | 0.0117 | 1.01 |
| set lights | 0.0365 | 0.0178 | 0.49 |
| ambient | 0.0135 | 0.0026 | 0.19 |
| all | 0.1076 | 0.0428 | 0.40 |

- The rig lights agree within a factor 0.6–1.3: the explicit illuminance model works across renderers. The key's
  0.63 is shadowing (a soft traced shadow of the swatch stands darkens more of the floor than the blurred shadow map);
  the fill's 1.32 is bounce light, which only Cycles has.
- **The set's own lights (0.49) and the ambient (0.19) make the gap.** The lab-interior set is a closed room: world
  light reaches the swatches only through the room's openings, so the effective occlusion of this set is about
  0.35 × 0.19 ≈ 0.07, not the rig's 0.35 (frames: the Three.js ambient lights the back wall evenly, the Cycles
  ambient leaves the room almost black). Both renderers shadow the same set lights (policy `cast-shadow`); the
  visible difference under the set's own lights is the set's additive haze cones and glow sprites, which Three.js
  draws and the contract does not export (Part 1 finding, `exportNote`). That is the most likely main cause of the
  0.49; it was read from the frames, not isolated by a separate render.
- Consequence: **occlusion is a property of the set, not of the rig.** A rig's `threejsOcclusion` can only be right
  for one kind of room. The full-suite numbers per set ([REFERENCE_SCENES.md](REFERENCE_SCENES.md)) are the data for
  publishing calibrated versions; the current 1.0.0 rigs are not changed after the fact (immutability).

## The whole suite (ten scenes) and the bloom finding

The per-light results of six scenes are in [REFERENCE_SCENES.md](REFERENCE_SCENES.md). In summary:

- Rig lights agree within 0.6–1.7× in 12 of 13 raw solo measurements. The exception is a key through smoke (S05,
  0.33), which the Cycles volume absorbs.
- Ambient ranges from 0.19 (closed lab) to 1.39 (exterior) between the renderers: it is the set-dependent term.
- **The largest cause of the look-mode gap was not lighting but bloom.** Raw solos agreed while the finished frames did
  not (S01 set region 0.27). Three.js UnrealBloom added about 9 × strength × the whole pixel above the threshold. With
  the Glare definition in Three.js (grades and looks 1.1.0, bloom model `excess`), the suite's mean renderer difference
  on the figure fell from 1.20 to 0.65 stops and on the set from 1.24 to 0.56 stops. Legacy is 1.12 and 0.90.

What is left for calibrated rig versions (a Part 3 recommendation; 1.0.0 rigs stay as published): a per-set
occlusion table instead of one `threejsOcclusion` per rig, measured with `lookref --lights` on every set.

## Ambient calibration (Part 3)

**Method.** The ambient group (hemisphere lights and the environment probe) is rendered alone in both renderers
(`lookref --lights=… --groups=ambient,set`, raw: no bloom, no grade). The Cycles / Three.js luminance ratio `r` is
read on the figure, or on the whole frame when the shot has no figure. Cycles' world light does not depend on the
rig's `threejsOcclusion` (the adapter divides it back out), so `v = r × threejsOcclusion` is the share of the world
light that the set's geometry lets through at the subject: the Three.js factor that would have matched Cycles.

**Rules.**
- `v` is capped at 1. A factor above 1 would brighten Three.js's ambient to stand in for Cycles' bounce light, which
  is global illumination faked by ambient; bounce stays a documented renderer difference.
- The table is versioned and frozen (`src/core/look/occlusion.ts`, `set@1.0.0`); a re-measurement is a new version.
- Per environment the default is the median `v` of its measured shots; a shot can give its own number instead.
- Opt-in only (`look.ambientOcclusion`); the 1.0.0 rigs, the ARCHIVE productions and every spec without the field
  render exactly as before. The validator refuses it in ARCHIVE productions.

**Measurements** (preview, raw; runs `20261205-115820` and `20261206-080514` of
`output/testbed-cinematic-reference/lookref/`; all rigs used `threejsOcclusion` 0.35 except the exterior, 0.9):

| Shot | Environment | Region | Ambient ratio r (Cycles / Three.js) | Visibility v |
|---|---|---|---|---|
| S01 | lab-interior | figure | 0.40 | 0.14 |
| S03 | lab-interior | frame (no figure) | 0.19 | 0.07 |
| S06 | lab-interior | frame (no figure) | 0.15 | 0.05 |
| S09 | lab-interior | figure | 0.88 | 0.31 |
| S02 | control-center | figure | 0.62 | 0.22 |
| S07 | control-center | figure (two) | 0.60 | 0.21 |
| S08 | control-center | figure | 0.38 | 0.13 |
| S04 | service-corridor | figure | 0.38 | 0.13 |
| S05 | biotech-lab | figure | 0.85 | 0.30 |
| S10 | station-exterior | figure | 0.89 | 0.80 |

Table `set@1.0.0` (median per environment): lab-interior **0.10**, control-center **0.21**, service-corridor
**0.13**, biotech-lab **0.30**, station-exterior **0.80**. Every interior is below the rigs' 0.35, so Three.js
interiors carry 1.2–3.5× too much ambient against Cycles; the exterior's 0.9 is close.

The spread inside one set is large (lab-interior 0.05–0.31): visibility depends on where the subject stands and
what the camera sees, not only on the room. That is why a shot may give its own number, and why the table is a
default, not a correction that fits every shot.

## The set-light gap: falloff, not haze (Part 3, isolated)

Part 2 read the set-light difference of S03/S06 (Cycles about 0.5× Three.js) from the frames and attributed it to
the Three.js-only haze cones and glow sprites. Isolated, that is wrong for those shots. The set solo was rendered in
Three.js four ways against the same Cycles frame (`lookref --lights … --groups=set --falloff`, runs
`20261206-080514` and `20261206-085147`, Cycles frames reused):

| Shot | as drawn | without additive elements | + decay 2 | + no range cut-off |
|---|---|---|---|---|
| S03 lab (frame) | 0.49 | 0.51 | 1.11 | **1.02** |
| S06 lab (frame) | 0.51 | 0.53 | 1.03 | **0.97** |
| S04 corridor (frame / figure) | 0.09 / 0.56 | **1.33 / 1.13** | 1.33 / 1.13 | 1.33 / 1.13 |
| S08 control centre (frame / figure) | 0.42 / 2.11 | 1.40 / 2.11 | 1.40 / 2.11 | **1.17 / 1.46** |

**Causes, by shot:**
- **S03, S06: the light falloff (contract).** The sets' own Three.js lights use `decay` 1.3–1.8 (the lab spots 1.5)
  and a range (`distance`), a non-physical falloff chosen when the sets were lit by eye. Cycles' lamps always fall
  off as 1/d² and have no range. The contract does not carry `decay`, and the adapter ignores `distance`. With
  physical falloff in Three.js, the two renderers agree within 3 %.
- **S04: the additive elements (Three.js only).** The corridor's glow sprites and haze cones account for the whole
  difference (0.09 → 1.33). The contract does not export them (`exportNote`).
- **S08: both.** The additive elements dominate the frame and the range cut-off matters at the figure. What remains
  (1.17 frame, 1.46 figure) is the next term.

**What would close it (a decision, not done).** Each fix changes pixels of existing material, so none is applied
silently:
1. Make the set lights physical in Three.js (decay 2, no range). Cycles then matches without approximation, but
   every set gets darker away from its lamps (about 0.6× at 3 m for decay 1.5). The sets would have to be re-lit,
   and ARCHIVE 001–003 would change. Only possible as an opt-in for new productions.
2. Carry `decay` and `distance` in the contract and approximate them in Cycles (match the falloff at the subject
   distance, as the fog is matched). Cycles has no native power-law falloff or range, so this is exact only at
   one distance. It changes every Cycles render, so it is a global rendering change that needs approval.
3. Leave it and document it (current state). The measured difference stays in the parity and lookref reports.
