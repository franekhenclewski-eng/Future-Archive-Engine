# Technology and tool evaluation (internal Stage 2 Part III, global stage 3)

The questions for Part III:

- which formats a generated character should travel in;
- which tools FAE keeps;
- what it would take to add others.

Part II's evaluation of body generators stands ([PART2_TECHNOLOGY_EVALUATION.md](PART2_TECHNOLOGY_EVALUATION.md)).
The evidence here is the round-trip test ([COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md)), the appearance stage
and the asset survey ([ASSET_DISCOVERY.md](ASSET_DISCOVERY.md)).

## Exchange formats

| Format | Carries for a character (measured) | Loses | FAE use |
|---|---|---|---|
| **GLB** | geometry, UVs, rig, 4 weights per vertex, morph targets, animation, base-colour texture | influences beyond 4 (max 12.7 mm in a test pose); dual-quaternion skinning; Blender's importer does not bind morph animation | **runtime format** (Three.js). Keep |
| **USD** | everything FBX carries, smaller files (2.0 MB vs 5.8 MB), fast (0.06 s export) | dual-quaternion skinning; weights within 0.046 | **recommended interchange format** for any future external tool (open, versioned, carries shape keys and animation) |
| **FBX** | everything exactly except the skinning mode (0.003 mm once restored) | dual-quaternion skinning; exports hidden helper meshes (seen with a glTF-imported source) | acceptable interchange; proprietary format, Blender's exporter is reverse-engineered |
| **Alembic** | exact baked deformation per frame | rig, shape keys as such, materials | handing finished animation to another renderer (global stage 4 and later) |
| **OBJ** | static geometry, UVs, material | everything that moves | static props and proxies (MakeHuman proxies are OBJ) |
| **.blend** | everything | readable by Blender only; a newer file in an older Blender warns of data loss | internal working file (`body.blend`) |

**Decision:**

- **Keep:** GLB for Three.js and `.blend` inside the Blender pipeline. Nothing changes in production.
- **USD for interchange:** if an exchange format is ever needed for an external tool, use USD. The test proves the
  round trip within Blender only.

## Tools

| Tool | Role | Verdict, with the reason |
|---|---|---|
| Blender 5.0.1 | generation, production rendering | keep: pinned per role, verified |
| Blender 4.5.17 LTS | installed, not used by a role | keep installed (brief): same exchange results, reads 5.0.1's files |
| Cycles | final renders, skin subsurface | keep |
| Eevee | not used | viable headless through EGL/llvmpipe: renders imports identically (IoU 1.0) at 2–3 s per small frame after a ~25 s shader compile. No subsurface parity with Cycles was tested. No reason to add a third renderer now |
| Three.js 0.187 | production runtime | keep; its linear 4-influence skinning is the source of the measured Cycles–Three.js difference |
| MPFB 2.0.18 | comparison provider | keep as comparison: its GLB bodies exchange exactly; GPL code stays outside FAE |
| MakeHuman 1.x app | none | not adopted (AGPL desktop app); its CC0 data is read directly |
| MakeHuman proxy format | clothing, hair, skins | adopted through FAE's own reader (`makehuman-proxy` adapter 0.1.0) |
| Blender cloth simulation | none | not used (global stage 4): needs motion to be useful; the static fit and per-pose measurements are its future regression test |
| Blender hair curves | none | candidate for global stage 4 strand hair; needs a Three.js representation first |

## Candidates not adopted now

- **Blender Studio Human Base Meshes (CC0, 49 MB):**
  - no rig, and not MakeHuman topology;
  - useful as sculpt references;
  - needs an approved download.
- **CharMorph (Vitruvian base, CC0):** a second body family. It needs its own provider adapter, rig and weights.
  The registry's `replaceProvider` and the exchange test are the path to evaluate it.
- **MetaHuman:**
  - proprietary EULA, terms not read;
  - Unreal-centred;
  - out of scope without owner review.
- **Commercial generators and simulators** (Character Creator, Marvelous Designer): paid, excluded.

## Recommendations

1. **Make Cycles and Three.js deform alike.** Decide between limiting generated weights to four influences (and
   possibly linear skinning) and dual-quaternion skinning in the runtime. The difference is up to ~12 mm today
   ([COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md), options table). It needs owner approval because it
   re-baselines bodies.
2. **Run the exchange test** (`character.ts exchange`) after any Blender version change or generator release. It
   takes about a minute.
3. **USD only when a real interchange need appears,** tested against the receiving tool.
