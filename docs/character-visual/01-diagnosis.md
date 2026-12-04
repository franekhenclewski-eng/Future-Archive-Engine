# 1. Diagnosis — why the current characters read as mannequins

Scope: the character engine at `src/engines/character/` (engine version 2.1.0) as rendered by the Three.js runtime
in headless Chromium/SwiftShader. Reference frames: `poc/character-visual/threejs-current/` (spec + render script,
the same three benchmark scenes as the proof of concept) rendered at final quality.

## What the engine builds

| Layer | Current implementation | Effect on screen |
|---|---|---|
| Geometry | Every body part is a separate rigid primitive: `LatheGeometry` limbs and torso revolved from radius profiles (`runtime/body.ts`), spheres for joints and head parts, boxes/cylinders for equipment; dozens of separate meshes parented to joint groups. | No continuous surface. Joints read as ball joints; silhouettes are tubes. |
| Deformation | None. Parts are rotated, never skinned (no `SkinnedMesh`, no bone weights). | Shoulders, hips, elbows and knees cannot bend a surface; cloth cannot fold; a raised arm leaves a gap or an intersection. |
| Anatomy | Proportions are fractions of the height (`PROPORTIONS`, ~7.5 heads), profiles are hand-typed tables. | Plausible proportions but no muscle/fat/bone landmarks: the body is a turned wooden figure. |
| Garments | Outfits are the same lathe shells scaled up (`outfits.ts`), patches and badges as planes. | A suit is a slightly fatter mannequin; no seams, no folds, no layers, no thickness at openings. |
| Materials | `MeshStandardMaterial` with one colour and one roughness per part, no normal/roughness maps. | Every surface is the same smooth plastic. Fabric, rubber, painted metal and glass are indistinguishable. |
| Hands | Articulated, but built from primitives: a rounded palm block + 5 fingers × 3 phalanx pieces (`hand.ts`). | Readable at distance, toy-like in medium shots. |
| Animation | Authored clips (`clips.ts`) + analytic arm IK (`ik.ts`) + root locomotion (`locomotion.ts`). Ankle angles follow the gait phase (`clips.ts`); there is no world-space foot lock or contact solver. | Motion is plausible but light: small foot sliding at speed changes, no weight transfer through a deforming body. |
| Renderer | Three.js 0.187 in SwiftShader (CPU rasterisation). Final quality = SSAO + DOF + env reflections, ~3 s/frame. | No global illumination, no soft area light, no subsurface, no volumetric light: bounce light and contact darkening — the cues that make a figure sit in a room — are missing. |

## Root causes, in order of impact

1. **No skinned, continuous body.** This is the single cause of the mannequin read. Better profiles or more parts
   cannot fix it; the surface has to be one mesh deformed by a skeleton.
2. **No garment layer with its own construction** (seams, panels, closures, straps, boots, gloves). A suit must be
   a separate, slightly loose surface that hides anatomy, with hard parts attached to bones.
3. **Single-parameter materials.** Without micro-normal detail, roughness variation and wear, light cannot tell
   fabric from plastic.
4. **Lighting model.** Rasterised direct light + SSAO cannot produce the soft key/rim, bounce and haze that the
   series' look relies on. This is a renderer limit, not an asset limit (see §2 for how the two were separated).
5. **No foot locking / contact solver.** Minor compared to 1–4, but visible in walking shots.

## What is fine and should be kept

- The spec-driven pipeline (cast, placements, actions, cameras) and the deterministic locomotion timing that the
  audio engine uses for footsteps.
- The facial policy is already easy to honour: helmets and visors are part of the cast definitions.
- Draft speed: the rasterised path is the right tool for blocking and previews.
