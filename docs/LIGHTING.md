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

## Rigs (experimental)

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

### Rigs and rooms

A rig knows its subject and the camera, not the room. Cycles traces shadows against the whole set, so a shadow-casting
rig light behind a wall or above the ceiling does not reach the subject; the Three.js walls and ceilings cast no
shadow, so there it does. The same rig then gives two pictures.

`src/core/look/rooms.ts` holds the closed rooms of the interior sets (`tests/look-rooms.test.ts` reads them from the
builders), and `fae validate` warns about every rig light that stands outside the room of its subject, with the
distance and the side. It says nothing where only the runtime can tell: an anchor as the subject or the camera, a set
without a listed room.

The measure is the lowest and narrowest room of the library, the service corridor (3.0 m high, 3.2 m wide), with the
subject in its middle and the camera along it. Six rigs of 1.0.0 put lights outside it (the first six of the table);
their 1.1.0 keeps every light below 2.9 m and inside the walls:

| Rig 1.1.0 | Light | Height over the subject's floor, 1.0.0 → 1.1.0 | To the side of the subject |
|---|---|---|---|
| `emergency` | key | 4.17 → 2.74 m | 0.51 → 0.40 m |
| `industrial` | key | 4.74 → 2.81 m | 1.84 → 1.06 m |
| `laboratory` | key; rim | 3.19 → 2.81 m; 3.07 → 2.78 m | 0.65 → 0.52 m; 0.84 → 0.70 m |
| `high-contrast` | key | 3.36 → 2.38 m | 2.77 → 1.42 m |
| `low-key` | key | 2.21 → 1.86 m | 2.34 → 1.40 m |
| `warm-interior` | rim | 3.28 → 2.76 m | 0.59 → 0.44 m |
| `backlight-rim` | both rims | 2.85 → 2.20 m | 1.30 → 0.74 m |

The rims of `backlight-rim` stood inside the corridor, but 2.2 m to the side of a figure seen from 30° off: S08, a
figure 1.4 m from a wall, lost one of them in Cycles. They now stand 1.5 instead of 2.6 m from the subject. In a
picture as tight as S08's that brings them from just outside the frame (1.04 of its half width) to inside it (0.75).
The lamps themselves are never drawn, but in a dense medium Cycles shows a glow around each
([REFERENCE_SCENES.md](REFERENCE_SCENES.md#rigs-inside-the-rooms-s04-s05-s08-s11)).

Illuminance at the aim point, colour, lit circle and apparent source size stay. Two keys come in flatter (`emergency`
60° instead of 70° up, `industrial` 50° instead of 58°), the other directions stay. The nearer light falls off faster,
so the head gains over the feet and the figure over the room. The looks that use these rigs have a 1.2.0 that points at
the 1.1.0 rig. Older versions stay published unchanged for the specs that pin them. A subject near a wall is a matter of
staging: a rig cannot know it, the validator can.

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

- Rig lights agree within 0.6–1.7× in 12 of 13 raw solo measurements. The exception (S05's key, 0.33) was the light
  above the ceiling of [Rigs and rooms](#rigs-and-rooms), not the smoke: with `emergency@1.1.0` it is 1.09.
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

**Verification on the graded look** (lookref run `20261206-085952`, every shot with `--ambient-occlusion=set@1.0.0`,
against run `20261206-060338`: the same spec, looks 1.1.0, no calibration). Cycles / Three.js luminance ratio of the
look frame, before → after:

| Shot | Value used | Frame | Figure | Set | Three.js mean luma | Cycles mean luma |
|---|---|---|---|---|---|---|
| S01 | 0.10 | 0.82 → 0.88 | 0.82 → 0.86 | 0.74 → 1.02 | −7.6 % | ±0 |
| S02 | 0.21 | 0.67 → 0.70 | 0.65 → 0.68 | 0.70 → 0.74 | −3.3 % | ±0 |
| S03 | 0.10 | 0.49 → 0.57 | – | – | −11.1 % | ±0 |
| S04 | 0.13 | 0.83 → 0.85 | 0.41 → 0.43 | 0.97 → 1.00 | −3.9 % | ±0 |
| S05 | 0.30 | 0.48 → 0.49 | 0.38 → 0.38 | 0.67 → 0.69 | −2.7 % | ±0 |
| S06 | 0.10 | 0.62 → 0.68 | – | – | −9.4 % | ±0 |
| S07 | 0.21 | 0.72 → 0.80 | 0.65 → 0.77 | 0.82 → 0.83 | −11.2 % | ±0 |
| S08 | 0.21 | 2.15 → 2.22 | 1.63 → 1.77 | 2.38 → 2.41 | −4.6 % | ±0 |
| S09 | 0.10 | 0.91 → 0.93 | 0.91 → 0.92 | 1.44 → 1.62 | −2.0 % | ±0 |
| S10 | 0.80 | 1.34 → 1.41 | 1.11 → 1.17 | 1.79 → 1.86 | −1.4 % | +1.6 % |

Mean distance of the ratio from 1, in stops: frame 0.60 → 0.54, figure 0.65 → 0.62, set 0.56 → 0.52.

![Before / after / Cycles for S01, S05, S09, S10](reference-scenes/ambient-calibration.jpg)

*Sheet: for S01, S05, S09 and S10 in turn, Three.js before (run `20261205-115820`, looks 1.0.0), Three.js after,
Cycles. The "before" column predates the bloom calibration as well, so it shows both changes together; the
numbers in the table isolate the ambient calibration.*

What this shows:

- **The calibration works where the ambient matters and is small where it does not.** The ambient solos match by
  construction; in the graded look the ambient is a minor share of the light in most shots, so the look moves by
  2–11 %. The largest gains are the closed rooms (S03, S06) and the dim two-figure shot (S07). An earlier draft of
  this comparison used a baseline with looks 1.0.0 and attributed the bloom calibration's effect to the ambient; the
  table above uses a baseline that differs only in the calibration.
- **Shots where Three.js was already darker than Cycles get worse**: S08 (steam, a media gap) and S10 (exterior,
  Cycles 1.34× before; the 0.80 table value is below the rig's 0.9). The calibration does not fix those gaps and
  should not be used to hide them: an exterior shot would give its own number or keep the rig's.
- **Cycles is invariant except when the probe saturates.** Cycles' world light = the exported hemisphere and probe
  level × `ambientScale` (1 / factor). The hemisphere is linear in the factor, so it cancels. The environment probe's
  level is capped at 0.6 in Three.js (`runtime/probe.ts`); in the bright exterior it is at the cap with both 0.9 and
  0.8, so Cycles' share of it grows by 0.9 / 0.8 and S10's Cycles frame is 1.6 % brighter. In the interiors the probe
  is below the cap and Cycles is unchanged to four decimals of mean luma. A fix (export the uncapped level) would
  change Cycles' exterior frames and is left as a finding.

## Light falloff contract (Part 4)

The Part 3 finding above (S03/S06: the set lights' falloff, not haze) is now an explicit, versioned contract. A new
look component kind, `falloff` (`src/core/look/falloff.ts`), describes how the sets' own point and spot lights lose
intensity with distance. Both renderers follow it:

| Model | Three.js set lights | Cycles | Status |
|---|---|---|---|
| `authored@1.0.0` (= no model: every existing production) | their own `decay` 1.3–1.8 and range | 1/d², no range (the documented gap) | stable |
| `physical@1.0.0` | decay 2, no range, intensity × k per light | 1/d², no range (the scaled intensity, from the contract) | experimental |

`k` matches each changed light to its authored light at a reference distance: the distance to the subject's chest
(look subject, else the first character, else the camera target, 1.35 m above the ground point). When the subject
is beyond the first half of the light's range, half the range is used instead, so a lamp that only lights its own
corner keeps its pool rather than being switched off. The distance is at least 0.5 m. Because 1/d² is steeper than
the authored decay, the light is brighter than authored nearer the lamp and darker farther away, and it no longer
stops at the range. Look rig lights are already physical and never change.

- **Opt-in:** `look.falloff: "physical@1.0.0"` at production or shot level. It is not part of any preset and needs
  no lighting rig. The validator refuses it in ARCHIVE productions (experimental).
- **Contract 1.4.0:** every point/spot light carries its `decay`. The Cycles adapter lists the lights whose falloff it
  cannot reproduce in the render report (`falloff: {lights, mismatched, examples}`), so a remaining gap is reported
  rather than silent. Under `physical@1.0.0` that list is empty.

**Evidence** (`lookref S03 S06 --lights=S03,S06 --groups=set --falloff-model=physical@1.0.0`, run
`20261206-115317`, against `20261206-085147`, preview). Cycles / Three.js:

| Shot | Set solo: authored | Set solo: physical@1.0.0 | Set solo without additive elements | Look frame: authored → physical |
|---|---|---|---|---|
| S03 lab | 0.49 | **0.86** | 0.51 → **0.89** | 0.49 → **0.64** |
| S06 lab | 0.51 | **0.89** | 0.53 → **0.93** | 0.62 → **0.79** |

Three.js frame luminance moves by about 1 %: set solo 0.0365 → 0.0354 (S03) and 0.0566 → 0.0570 (S06); look frame
0.0871 → 0.0865 and 0.0795 → 0.0802. Cycles' look frame rises by 30 % (0.0428 → 0.0557, 0.0494 → 0.0637), because it
now receives the intensity that lights the subject as the set was lit.

![S03 and S06: Three.js authored, Three.js physical, Cycles authored, Cycles physical](reference-scenes/falloff-physical.jpg)

*Sheet, per row: Three.js authored, Three.js `physical@1.0.0`, Cycles authored, Cycles `physical@1.0.0`.*

- **What it fixes.** The renderers' set light is within 7–14 % instead of off by half. This is done without
  darkening the sets, which was the cost of the Part 3 experiment (decay 2 at the authored intensity:
  Three.js set 0.0161 instead of 0.0365). The Three.js frames are visibly the same picture.
- **What remains.** The set solo is not at 1.0 (0.86–0.93), because one scale per light matches only at one
  distance. The look frame (0.64, 0.79) also contains the rig and the remaining renderer differences
  (docs/RENDERER_COMPATIBILITY.md).
- **Recommendation:** use `physical@1.0.0` for new productions that render in both backends, or that will move
  between them. Keep `authored` (the default) for everything existing. Making it a default is decision F in
  docs/engine-evaluation/PART4_DECISIONS.md and needs approval.

## Environment probe cap (Part 4)

The Three.js environment probe's level is `min(0.6, hemisphere total × gain)` (gain 0.5 exterior, 0.35 interior;
`runtime/probe.ts`, cap `PROBE_CAP`). The cap came in with the probe and was never documented. A scan of every scene
contract in the reference suites shows where it binds:

| Environment | Contracts | Largest uncapped level | Frames at the cap |
|---|---|---|---|
| biotech-lab | 2 | 0.22 | 0 % |
| control-center | 4 | 0.12 | 0 % |
| lab-interior | 14 | 0.05 | 0 % |
| service-corridor | 2 | 0.17 | 0 % |
| station-exterior | 1 | **0.74** | **100 %** |

The cap binds only in the bright exterior, where it limits the reflections on visors and metal. The Part 3 finding
was that Cycles' world light is the exported probe level × `ambientScale` (1 / the look's Three.js occlusion
factor). Below the cap the factor cancels; at the cap it does not, so Cycles' probe light grows by 1 / factor.

**Opt-in fix: `look.probeCap: "unoccluded"`.** The cap is applied to the level *before* the occlusion factor, so
Cycles gets `min(0.6, unoccluded level)` whatever the factor. Three.js renders exactly as before. Without a factor
(no look, factor 1) the two modes are identical (`probeLevels`, tests/probe-cap.test.ts). Absent means the legacy cap,
which every existing production uses. The validator refuses `probeCap` in ARCHIVE productions, though they use no
look and could not be affected.

**Evidence** (`lookref S10 --probe-cap=unoccluded`, run `20261206-114945`, against `20261206-110444`, preview):

| S10, look frame | Before | After |
|---|---|---|
| exported probe (linear RGB) | 0.163, 0.224, 0.292 | 0.147, 0.201, 0.263 (×0.9 = the factor) |
| Cycles luminance: frame / figure / set | 0.1168 / 0.0828 / 0.2225 | 0.1141 / 0.0809 / 0.2175 (−2.3 %) |
| Cycles / Three.js: frame / figure / set | 1.34 / 1.11 / 1.79 | 1.31 / 1.08 / 1.75 |
| Three.js | — | unchanged |

![S10: Three.js, Cycles before, Cycles with probeCap unoccluded](reference-scenes/probe-cap.jpg)

*Sheet: Three.js; Cycles with the legacy cap; Cycles with `probeCap: "unoccluded"`.*

- The change is small (2 %), as expected: the probe is a minor share of the light even outdoors. It removes a
  dependency of Cycles on a Three.js-only calibration factor. It does not close the S10 gap.
- **The larger S10 gap is the sky, a new finding.** The exterior's sky dome is a ShaderMaterial (gradient, stars,
  aurora). The contract cannot export it (`skipped` in the set report), so Cycles shows its world colour, a flat
  light grey, where Three.js draws a night sky. That accounts for most of the "set" ratio of 1.75. Fix options:
  export the dome with a standard emissive substitute (`userData.exportMaterial`, gradient without the stars), or
  give the Cycles world a camera-ray background colour. Neither is applied: both change Cycles exterior frames, and
  ARCHIVE 001 has an exterior shot (Three.js only, so it is unaffected either way).
- **Three.js determinism check.** Two renders at the same commit are identical (0 differing pixels, run
  `20261206-115406` against `20261206-114945`). Against the Part 3 run, 684 pixels differ at one shadow edge under
  the helmet (max 26 code values). The cause is the identity model, which was rebuilt because the builder sources
  changed (the cache key includes them). A fresh build has the same faces in a different order (docs/PERFORMANCE.md,
  "Scene-build cache"), and the shadow map rasterises edge pixels differently. With the build cache, later identity
  exports reuse one build.
- **Recommendation:** safe without approval as an opt-in. Making it the default for future look versions is
  part of decision F (lighting contract) in docs/engine-evaluation/PART4_DECISIONS.md.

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
