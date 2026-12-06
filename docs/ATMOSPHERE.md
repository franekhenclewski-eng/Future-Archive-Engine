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

- **S08: the steam is the whole gap.** Without the medium the renderers agree within 0.76–1.09. With it Cycles is
  2.2× brighter: its volume scatters the two strong rims towards the camera (anisotropy 0.7, forward glow), while
  Three.js has no in-scattering. Its additive shaft cones have a constant brightness: they do not scale with the
  light's intensity (`runtime/look.ts shaft`: colour × strength × 0.05).
- **S05: the smoke is not the cause** (the Part 2 hypothesis is refuted). The emergency key is 0.31 of Three.js
  with and without smoke. The fog domain does not shadow light (`visible_shadow` off in `apply_fog`), so the medium
  cannot absorb the key on its way to the figure. What remains is a property of that key: a saturated red light
  (linear colour 1, 0.06, 0.03). It is not isolated further here. The likely candidates are how each view transform
  handles a near-monochromatic red, and the Rec.709 luminance weight of red (0.21).
- Classification: S08 is a **renderer** difference (in-scattering exists only in Cycles). The shaft model is a
  **Three.js approximation defect** (brightness independent of the light). S05 is not atmospheric.
