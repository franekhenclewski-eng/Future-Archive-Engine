# Compatibility matrix

Internal Stage 2 Part III (global stage 3). What survives when a generated character moves between FAE's tools and the
exchange formats. Every status here comes from a round trip run on this machine and read back (2026-12-07). Nothing is
copied from a format's documentation.

```bash
npx tsx src/cli/character.ts exchange <body-dir> [--out=<dir>]     # ~55 s for both Blender versions + Three.js
```

Code:

- `src/engines/character/generation/blender/exchange_test.py`: Blender side;
- `src/pipeline/exchange.ts`: runner and Three.js check;
- `src/engines/character/runtime/exchange-probe.ts`: the Three.js loader, as the runtime uses it;
- `src/engines/character/system/exchange.ts`: the status rules (pure, `tests/exchange.test.ts`).

## Method

**Source.** The source is a generated body:

- 13,380 vertices, 163 bones, weights with up to 9 influences per vertex (1,859 vertices have more than 4);
- dual-quaternion skinning ("preserve volume"), as the generator sets it.

The test adds what a production character carries and the plain body lacks:

- a material with the CC0 skin texture;
- a shape key (head +10 mm);
- an action: rest on frames 1–5, a ramp to a pose on frame 10 (arm up 60°, elbow, spine, head, leg), held to frame
  20, with the shape key animated 0 → 1.

**Round trip.** For each format, the scene is exported, an empty scene is loaded and the file is imported. Then:

| Measure | How |
|---|---|
| geometry | each imported vertex to the nearest source vertex at rest (mm) |
| UV | each imported face corner against the source UVs at that position |
| weights | largest per-vertex difference, bone names compared without punctuation |
| skinning | pose at frame 15 against the source pose, as imported, then with the source's skinning mode restored and the shape key at its posed value |
| shape keys, animation, material | imported or not; the key's value at the posed frame; texture pixels present |
| render | Cycles (8 samples) and Eevee (EGL, llvmpipe), fixed orthographic camera, frame 15: silhouette IoU and mean colour against the source |
| cross-version | files written by one Blender version imported by the other; each version's `.blend` opened by the other |
| Three.js | the GLB parsed by GLTFLoader in Chromium, clip played by AnimationMixer, CPU-skinned positions compared with Blender's |

**Bodies tested:**

- bench-03 (average) and bench-05 (muscular female), from `mh-skeletal` 1.3.0;
- an MPFB 2.0.18 body (bench-03 spec, `--provider=mpfb`; MPFB writes GLB only, so that GLB is its source).

The results for the two `mh-skeletal` bodies agree to the third decimal.

Tolerances (`EXCHANGE_TOLERANCE`), all new:

- positions: 0.01 mm (the reference is rounded to 10 µm);
- posed: 0.1 mm;
- UV and weights: 1e-4 and 1e-3;
- silhouette IoU: 0.98;
- colour: 0.02.

## Formats × Blender (5.0.1 and 4.5.17 give identical results)

| Aspect | GLB | FBX | OBJ | USD | Alembic |
|---|---|---|---|---|---|
| geometry | VERIFIED (≤ 0.001 mm; 14,517 vertices: split at UV seams) | VERIFIED (≤ 0.001 mm) | VERIFIED (≤ 0.001 mm) | VERIFIED (≤ 0.001 mm) | VERIFIED (0) |
| UV | VERIFIED (0) | VERIFIED (0) | VERIFIED (0) | VERIFIED (0) | VERIFIED (0) |
| rig and weights | WITH LIMITATIONS: 163 bones; 4 influences per vertex: weights differ by up to 0.146 | VERIFIED: weights equal | INCOMPATIBLE | WITH LIMITATIONS: weights differ by up to 0.046 (p99 0.001) | INCOMPATIBLE: deformation baked |
| skinning (pose) | WITH LIMITATIONS: as imported p99 10.1 / max 12.7 mm; with the skinning mode restored p99 1.1 / max 12.7 mm (the 4-influence limit) | WITH LIMITATIONS: as imported p99 5.0 / max 11.7 mm; restored 0.003 mm | INCOMPATIBLE (static) | WITH LIMITATIONS: as imported p99 5.0 / max 11.7 mm; restored 0.001 mm | WITH LIMITATIONS: baked cache exact (0 mm), cannot be re-posed |
| shape keys | WITH LIMITATIONS: imported, animation not bound on import into Blender (value 0 at the pose) | VERIFIED: animated | INCOMPATIBLE | VERIFIED: animated | INCOMPATIBLE: baked into the cache |
| animation | VERIFIED (2 actions) | VERIFIED | INCOMPATIBLE | VERIFIED | WITH LIMITATIONS: baked per frame, not editable |
| material | VERIFIED: base-colour texture | VERIFIED (texture embedded) | VERIFIED (mtl + copied texture) | VERIFIED | ADAPTER REQUIRED: no material, face sets only |
| render, Cycles | VERIFIED (IoU 0.993) | VERIFIED (0.993) | WITH LIMITATIONS: rest pose only | VERIFIED (0.993) | ADAPTER REQUIRED: same silhouette, grey (colour Δ 0.21) |
| render, Eevee | VERIFIED (IoU 0.999) | VERIFIED (1.0) | WITH LIMITATIONS: rest pose only | VERIFIED (1.0) | ADAPTER REQUIRED: grey (Δ 0.20) |
| file size / export / import | 4.9 MB / 0.46 s / 0.23 s | 5.8 MB / 0.35 s / 0.39 s | 1.9 MB / 0.02 s / 0.02 s | 2.0 MB / 0.06 s / 0.03 s | 1.7 MB / 0.06 s / 0.01 s |

Reading it:

- **Skinning mode is lost by every format.** No exchange format records Blender's dual-quaternion skinning. Every
  importer gives linear skinning, which differs by up to 11.7 mm in this pose (shoulder and elbow). FBX and USD
  carry everything else exactly: after setting the mode on import, the pose matches to 0.003 mm.
- **GLB keeps four influences per vertex.** The generator's weights have up to nine. The remaining 12.7 mm (p99 1.1
  mm) is that truncation, on the vertices with more than four.
- **The Cycles IoU of 0.993 is not geometry.** FBX and USD match the source pose to 0.003 mm, yet Cycles at 8
  samples gives IoU 0.993 while Eevee gives 1.0. The MPFB body gives 1.0 in Cycles too. The difference is at the
  silhouette edge in Cycles' sampling; its exact cause was not isolated. It is above the 0.98 gate.
- **OBJ and Alembic are not character formats.**
  - OBJ holds a static mesh with its UVs and material.
  - Alembic holds an exact baked cache: right for handing a finished deformation to another renderer, wrong for a
    character that must be re-posed.

### Cross-version

| Direction | GLB | FBX | OBJ | USD | Alembic | `.blend` |
|---|---|---|---|---|---|---|
| 4.5.17 → 5.0.1 | VERIFIED | VERIFIED | VERIFIED | VERIFIED | VERIFIED | VERIFIED |
| 5.0.1 → 4.5.17 | VERIFIED | VERIFIED | VERIFIED | VERIFIED | VERIFIED | WITH LIMITATIONS: 4.5.17 warns "File written by newer Blender binary (500.119), expect loss of data"; the test content (mesh, rig, key, material, action) survived |

Rest and posed positions agree to 0.01 mm in every direction; GLB keeps its own 4-influence loss. The production
roles both use 5.0.1 (config/blender.json); 4.5.17 stays installed and reads 5.0.1's exchange files.

### Three.js (0.187.0, GLB from Blender 5.0.1)

| Aspect | Status | Evidence |
|---|---|---|
| geometry | VERIFIED | rest ≤ 0.009 mm |
| rig | WITH LIMITATIONS | 163 bones; at most 4 influences per vertex (the source has up to 9) |
| skinning | WITH LIMITATIONS | linear skinning: against Blender's dual-quaternion pose p99 5.0 / max 12.7 mm (bench-05: 5.1 / 12.2); against Blender's linear pose p99 1.1 / max 12.6 mm (the 4-influence truncation) |
| shape keys | VERIFIED | morph target animated by the clip (Three.js binds it; Blender's importer does not) |
| animation | VERIFIED | 2 clips |
| material | VERIFIED | base-colour map loaded |

Three.js has no dual-quaternion skinning. Productions draw a generated body this way: Cycles uses `body.blend`
(dual quaternions, all influences), and the Three.js identity asset is a GLB (linear, 4 influences). So **the same
pose can differ by up to ~12 mm between the two renderers at the shoulder and elbow.** In productions the sealed
suit covers the body. The internal Stage 1 (global stages 1 and 2) parity measure (silhouette IoU ≥ 0.85) is not
designed to catch a difference of this size. It is recorded here as a measured limitation; see the options below.

FBX, USD and OBJ loaders exist in three.js's examples, but FAE's runtime uses GLB only. They are **NOT VERIFIED**.

## Tools

| Tool | Status | Evidence |
|---|---|---|
| Blender 5.0.1 | VERIFIED | all of the above; production and generation role |
| Blender 4.5.17 LTS | VERIFIED | same results; reads 5.0.1's exchange files; opens a 5.0.1 `.blend` with a warning |
| Cycles | VERIFIED | renders every import (IoU ≥ 0.993) |
| Eevee | VERIFIED (headless through EGL/llvmpipe) | IoU 0.999–1.0; 2–3 s per 128×256 frame after a first shader compile of ~25 s |
| Three.js 0.187.0 | VERIFIED WITH LIMITATIONS | GLB only; linear skinning, 4 influences |
| MPFB 2.0.18 | VERIFIED WITH LIMITATIONS | its GLB body goes through GLB, USD, Alembic and Three.js exactly (posed ≤ 0.009 mm; it already has 4 influences and linear skinning). **GLB → FBX carries an extra mesh:** the glTF importer's bone-display helper ("Icosphere") is exported by FBX and renders as a grey sphere (IoU 0.38; see the sheet). Skinning and geometry are exact. MPFB's own C1 misses (Part II) are unchanged |
| MakeHuman 1.x application | NOT VERIFIED | not installed: AGPL desktop application, not adopted (PART2_TECHNOLOGY_EVALUATION.md). Its data (CC0) is what `mh-skeletal` reads, and its `.mhclo`/`.mhmat` proxies are read by FAE's own parser ([ASSET_VALIDATION.md](ASSET_VALIDATION.md)) |
| MakeHuman proxies (`.mhclo`, `.mhmat`, `.obj`) | VERIFIED for FAE's reader | 15 CC0 items validated, fitted and rendered ([CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md)) |

Sheet ([compatibility/exchange-renders.jpg](compatibility/exchange-renders.jpg)), left to right:

- bench-03 source in Cycles and Eevee;
- GLB in Cycles and Eevee;
- FBX and USD in Cycles;
- OBJ in Cycles (rest pose);
- Alembic in Cycles and Eevee (grey: no material);
- the MPFB body in Cycles: source, then GLB → FBX with the helper sphere.

![exchange renders](compatibility/exchange-renders.jpg)

## Options for the skinning difference (not applied)

| Option | Effect | Cost |
|---|---|---|
| Generator limits weights to 4 influences and uses linear skinning | Cycles and Three.js deform the same way | a new generator version: changes every body's deformation, so C10 must be re-measured and productions re-baselined; needs approval |
| Generator limits to 4 influences, keeps dual quaternions in Cycles | removes the truncation part (~p99 1 mm, max 12.6 mm) | same re-baseline |
| Dual-quaternion skinning in the Three.js runtime (custom shader) | Three.js matches Cycles | runtime work; affects every skinned character |
| Leave it | documented difference under a costume | none |

This is a decision for the owner and for Stage III (global stage 4; deformation is animation work). It is listed in
[STAGE2_PART3_ROADMAP.md](STAGE2_PART3_ROADMAP.md).

## Not covered

- **Other external tools.** Maya, Unreal, Unity, Houdini and others are not installed. A format verified here
  between Blender versions is not verified in another tool.
- **More than base colour.** Normal, roughness and subsurface channels are not compared after import. The skin's
  subsurface does not exist in Three.js at all ([SKIN_FACIAL_APPEARANCE.md](SKIN_FACIAL_APPEARANCE.md)).
- **Dressed characters in other formats.** `dressed.glb` is not in the format round trip above (FBX, USD, Alembic).
  Its Three.js side is covered by the section below.

## Dressed characters in Three.js (Part IV)

The dressed GLB (body, garments, shoes, card hair, eyes, teeth, equipment, materials as preset references) is drawn
by Three.js and compared with Cycles view by view ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)).

| Element | Status | Evidence (e2e-01, e2e-01-field, e2e-01-helmet; appearance 0.4.1) |
| --- | --- | --- |
| geometry and skinning of body, garments, shoes | VERIFIED | silhouette IoU 0.994–0.999 in 18 views |
| card hair (short02, ponytail01) | VERIFIED WITH LIMITATIONS | alpha-tested: no seams, hard hairline edge |
| skin | VERIFIED WITH LIMITATIONS | no subsurface; 4–6 % brighter in head views |
| eyes (cornea blended, drawn last) | VERIFIED | readable in head views of both |
| garment textures and fabric presets | VERIFIED | colour within a few code values |
| equipment parts (box, cylinder) on sockets | VERIFIED | same position and preset in both |
| helmet shell and glass visor | VERIFIED WITH LIMITATIONS | screen-space transmission; no scene reflections in the visor |
| wear (roughness part) | NOT SUPPORTED | colour part drawn; roughness part dropped |
| posed dressed scene (storyboard) | VERIFIED WITH LIMITATIONS | GLB exported posed with modifiers applied, no skin; mean abs Δ 3.1–7.6 per frame ([STORYBOARD_TEST.md](STORYBOARD_TEST.md)) |
