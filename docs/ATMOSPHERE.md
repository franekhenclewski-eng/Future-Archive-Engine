# Atmosphere profiles

Look library ([LOOK_LIBRARY.md](LOOK_LIBRARY.md)), `src/core/look/atmosphere.ts`. A profile describes the
participating medium of a shot once; each renderer implements it with what it has.

| Profile | Fog density (1/m) | Volume anisotropy · density × | Particles | Shafts (Three.js) |
|---|---|---|---|---|
| `clear` | 0 | 0 · 0 | — | 0 |
| `lab-haze` | 0.025 | 0.35 · 1 | 260 fine dust | 0 |
| `industrial-dust` | 0.04 | 0.5 · 1.2 | 900 warm dust | 0.35 |
| `smoke` | 0.075 | 0.2 · 1 | 500 large soft puffs | 0.2 |
| `steam` | 0.06 | 0.7 · 1 | 420 large bright puffs | 0.25 |
| `exterior-perspective` | 0.012 | 0.6 · 0.6 | — | 0 |
| `volumetric-shafts` | 0.035 | 0.75 · 1.6 | 600 fine dust | 0.6 |

## Implementation per renderer

| | Three.js (`runtime/look.ts`) | Cycles (`render_contract.py`) |
|---|---|---|
| Extinction / aerial perspective | `FogExp2` with the profile density and colour (re-asserted every frame over the set's own fog) | Principled Volume matched to the same transmittance at the subject distance, × `densityScale` |
| In-scattering | none: the fog colour stands in for scattered light | real, from every light, with Henyey–Greenstein `anisotropy` |
| Light shafts | additive cone meshes on the rig's spot lights, strength `shafts` (no occlusion inside the beam) | emerge from the volume, shadowed by geometry |
| Floating dust / steam / smoke | deterministic particle fields around the subject | not exported (glTF has no point sprites): the volume stands in |

Consequences (documented, not bugs):

- Shafts and glows look stronger and cleaner in Three.js (no shadowing) and correct but noisier in Cycles.
- Dense profiles (`smoke`, `steam`) darken Cycles more at distance because in-scattering also lights the medium
  between objects and camera from all lights, while FogExp2 blends towards one fixed colour.
- Particles exist only in Three.js. A production that needs visible dust in Cycles should rely on the volume.

The `clear` profile is identical in both renderers and is what the material and measurement shots use.

## Dense media: what the medium changes (Part 3, measured)

**Method.** The same shots rendered twice in both renderers, once with their profile and once with `clear@1.0.0`
(`lookref --atmosphere=clear@1.0.0`, the spec unchanged), with the rig groups alone (raw) and the look frame. If the
renderer ratio moves towards 1 without the medium, the medium is the cause. Runs `20261206-083041` (profile) and
`20261206-084053` (clear), preview.

| Shot | Profile | Comparison (Cycles / Three.js) | With profile | Clear air |
|---|---|---|---|---|
| S05 biotech, emergency key | `smoke` | key solo, figure | 0.31 | 0.31 |
| | | rim solo, figure | 1.25 | 1.16 |
| | | look frame / figure / set | 0.48 / 0.38 / 0.67 | 0.40 / 0.36 / 0.48 |
| S08 control centre, two rims | `steam` | rim solo, frame / figure / set | 2.61 / 3.42 / 2.54 | **0.95 / 1.09 / 0.94** |
| | | look frame / figure / set | 2.15 / 1.63 / 2.38 | **0.85 / 0.76 / 0.90** |

**Findings.**

- **S08: the steam is the whole gap** (measured with one of the two rims behind the set's west wall in Cycles. With
  both inside the room, 2026-12-22, it still is: look frame / figure / set 3.21 / 2.54 / 3.52 in steam, 0.99 / 0.93 /
  1.01 in clear air, [REFERENCE_SCENES.md](REFERENCE_SCENES.md#rigs-inside-the-rooms-s04-s05-s08-s11)). Without
  the medium the renderers agree within 0.76–1.09. With it Cycles is 2.2× brighter: its volume scatters the two
  strong rims towards the camera (anisotropy 0.7, forward glow), while Three.js has no in-scattering. Its additive
  shaft cones have a constant brightness: they do not scale with the light's intensity (`runtime/look.ts shaft`: colour × strength × 0.05).
- **S05: the smoke is not the cause** (the Part 2 hypothesis is refuted). The emergency key is 0.31 of Three.js
  with and without smoke. The fog domain does not shadow light (`visible_shadow` off in `apply_fog`), so the medium
  cannot absorb the key on its way to the figure. What remains is a property of that key: a saturated red light
  (linear colour 1, 0.06, 0.03). It is not isolated further here. The likely candidates are how each view transform
  handles a near-monochromatic red, and the Rec.709 luminance weight of red (0.21). *Settled on 2026-12-22, and it was
  neither:* the key stood above the set's ceiling, which casts a shadow in Cycles only. Under the ceiling
  (`emergency@1.1.0`) the key alone is 0.98 of Three.js on the figure, in the same smoke
  ([LIGHTING.md](LIGHTING.md#rigs-and-rooms)).
- Classification: S08 is a **renderer** difference (in-scattering exists only in Cycles). The shaft model is a
  **Three.js approximation defect** (brightness independent of the light). S05 is not atmospheric.

### Can the shaft strength close S08? (Part 3, measured, not adopted)

The shaft cones' strength was scaled for the run only (`lookref S08 --shaft-scale=<k>`, runtime experiment
`shaftScale`; the profile, the spec and Cycles unchanged; Cycles frames reused). Runs `20261206-085654` (k = 1),
`20261206-085755` (k = 4), `20261206-085854` (k = 12), Cycles / Three.js on the look frame:

| k | frame | figure | set |
|---|---|---|---|
| 1 (steam@1.0.0) | 2.15 | 1.63 | 2.38 |
| 4 | 1.51 | 1.63 | 1.47 |
| 12 | 0.83 | 1.61 | 0.72 |

![S08 Three.js at k = 1, 4, 12, then Cycles](reference-scenes/steam-shaft-sweep.jpg)

- The frame mean can be matched (k ≈ 9 by interpolation), but the **figure does not move** (1.63 → 1.61): the cones
  sit behind and around the figure, while Cycles' steam puts a forward-scattered veil *in front of* it. Additive
  geometry cannot reproduce in-scattering along the camera ray.
- At k = 12 the cone reads as a hard-edged bright ellipse on the wall (frame 3 above), which Cycles does not show.
  Matching the mean this way would trade one difference for a visible artefact.
- **Decision: no `steam@1.1.0`.** A published component that matches a mean while looking wrong would be
  calibration in name only. Options, none adopted without the user's approval of a look change:
  1. a light-dependent shaft model in Three.js (strength from the light's intensity at the cone, so it follows the
     rig instead of a constant), still without the veil;
  2. a screen-space in-scattering pass (a depth-based fog lit by the rig's spots) in the Three.js post chain: the
     only option that would reach the figure, at a render cost to be measured;
  3. accept S08 as a renderer difference and render steam-heavy shots in Cycles (the hybrid option B), which is what
     the evaluation recommends today.

## In-scattering in Three.js (Part 4, measured, opt-in, not adopted as a default)

Option 2 above is implemented as `runtime/inscatter.ts`: a screen-space single-scattering pass. Each pixel's camera
ray is marched to the first opaque surface, and every selected light contributes σ · albedo · phase · attenuation ·
cone · shadow · transmittance, with the parameters Cycles' volume uses (see the file header). It runs only when an
atmosphere profile sets `inscatter` (a strength, 1 = the physical estimate) or with the lookref experiment
`--inscatter=<k>`. No published profile sets it, so no existing shot changes.

**Experiment.** `lookref testbed-cinematic-reference preview S05 S08`. The table compares runs with and without the
pass, so the increment the medium adds can be compared between the renderers. Shafts are off (`--shaft-scale=0`)
because the pass replaces them. Mean luminance of the look frame (linear):

| Run | Falloff | Atmosphere | S05 Three.js | S05 Cycles | S08 Three.js | S08 Cycles |
|---|---|---|---|---|---|---|
| `084053` | authored | clear | 0.0476 | 0.0192 | 0.0158 | 0.0134 |
| `115926` | authored | profile + in-scatter 1 | 0.0535 | 0.0220 | 0.0700 | 0.0382 |
| `130649` | `physical@1.0.0` | clear | 0.0500 | 0.0260 | 0.0162 | 0.0135 |
| `131026` | `physical@1.0.0` | profile + in-scatter 1 | 0.0561 | 0.0302 | 0.0705 | 0.0383 |

| Increment the medium adds (Three.js ÷ Cycles) | S05 (smoke, weak) | S08 (steam, dense) |
|---|---|---|
| authored falloff | 2.11× | 2.19× |
| physical falloff | 1.45× | 2.19× |

![Before (shafts), in-scatter 1, Cycles; bottom: physical falloff](reference-scenes/inscatter.jpg)

What this shows:
- **The pass reaches the figure.** The shaft cones could not do that (figure ratio 1.63 → 1.61 at any strength,
  above). With the pass, S08's figure moves from 1.63× darker than Cycles to 2.0× brighter (Cycles/Three.js 0.49).
  The veil in front of the subject exists now. It is too strong.
- **It overshoots, and not by one constant.** S08's increment is 2.19× the Cycles increment under either falloff
  model. In S05 the physical falloff takes it from 2.11× to 1.45×. A single global strength cannot match both.
  Strength ≈ 0.46 would match S08's mean, and ≈ 0.69 S05's, but that is fitting a mean, the thing the brief rules out.
- **The shape differs, not only the level.** Cycles' steam is a lit cone, bright near the fixture and dark at the
  floor and edges. The pass gives a flatter veil over the whole frame (bottom row of the sheet). Likely causes,
  **not verified**:
  1. point lights in the pass are unshadowed, so they scatter through occluders;
  2. Cycles shadows the medium inside fixtures and housings, which the pass cannot see;
  3. the pass leaves out multiple scattering.
- **Cost:** within the run-to-run noise of a lookref still (S08 Three.js 39.6 s with the pass, 45.5 s without,
  including set-up). The per-frame cost on a sequence was not measured.

**Decision (Part 4): kept opt-in, no new published profile, no shaft change.**
- No `steam@1.1.0` or `smoke@1.1.0` with `inscatter`: the evidence does not support one strength for every shot.
- Shaft intensity unchanged: forcing the mean through the shafts was rejected in Part 3, and the pass makes it
  unnecessary.
- For a shot that needs a dense medium in Three.js, the recommendation is shot-specific. Make a per-shot
  atmosphere choice with an `inscatter` strength, check it against Cycles with `lookref --inscatter=<k>`, and have a
  person review it. Hero shots in dense steam or smoke can still render in Cycles (`shot.render.backend`).
- Before any strength becomes a default, the open items are: shadowed point lights (cube shadow maps) in the pass,
  and a sequence test of its per-pixel jitter (shot QC shimmer).

**Internal Stage 1 (global stage 1) decision D4 (2026-12-06): per-shot strength.** `shot.look.inscatter` (0 … 2) sets
the strength for one shot and takes precedence over the atmosphere profile's. It needs an atmosphere and is refused at
production level and in ARCHIVE productions. Validated on S08 (strength 0.46: the medium's increment 1.11× Cycles', the
figure 1.26×) and S05 (0.69; S05's remaining gap is base lighting, not the medium)
([engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md#d4-per-shot-in-scattering)). The
shadowed-point-light and sequence-jitter items above are still open.

**Blender 5.0 (volume rendering changes):** 5.0.1 is installed for character generation (decision D5,
[BLENDER_ENVIRONMENT.md](BLENDER_ENVIRONMENT.md)). Since 2026-12-06 it is also the production version: all 12 Cycles
look references on 5.0.1 matched the 4.5.17 ones (ΔE ≤ 0.23), the fog, smoke and steam scenes included, and were
re-recorded. No new 5.0 volume feature is used.
