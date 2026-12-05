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
