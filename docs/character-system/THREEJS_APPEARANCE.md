# Three.js appearance path

Stage 2 Part IV. Before Part IV, Three.js drew generated bodies from the identity GLB with flat materials. Garments,
hair, eyes and the surface presets were drawn only in Cycles. Part IV draws the whole dressed character in Three.js
from the same exported file and the same presets, and measures it against Cycles view by view.

Code:

- export: `src/engines/character/generation/blender/appearance_gen.py` writes `dressed.glb` next to `dressed.blend`.
  It holds the skinned body, garments, shoes, hair, brows, lashes, eyes, teeth and equipment. Each material carries
  its surface preset as glTF extras (`fae_surface`, `fae_class`, `fae_alpha`). Wear is the vertex colour `COLOR_0`.
- material conversion: `src/engines/character/runtime/appearance-materials.ts`.
- viewer: `src/engines/character/runtime/appearance-view.ts`, on the shared stage
  `src/engines/character/runtime/view-stage.ts` (light, orthographic or perspective camera, PNG out).
- comparison runner: `src/pipeline/appearance-compare.ts`, Cycles side
  `src/engines/character/generation/blender/appearance_views.py`.
- CLI: `npx tsx src/cli/character.ts compare <appearance-dir>`.

## One preset, two conversions

A material's look is a versioned preset in the look library ([MATERIAL_ARCHITECTURE.md](MATERIAL_ARCHITECTURE.md)).
`src/engines/character/system/surfaces.ts` converts each preset twice:

- `principledInputs` gives Principled BSDF inputs;
- `threeSurface` gives `MeshPhysicalMaterial` parameters, how alpha is drawn, and a `dropped` list: what Three.js
  cannot draw of the preset.

The appearance request carries both conversions. The Three.js side looks presets up by reference (`id@version`), so
the two renderers cannot drift apart. Textured items (the MakeHuman pack) keep their own colour, normal and alpha
textures through glTF. The preset sets the scalar response.

| Preset feature | Cycles | Three.js |
| --- | --- | --- |
| base colour, roughness, metalness | yes | yes |
| specular level | yes | `specularIntensity` |
| sheen (fabric) | yes | yes |
| clear coat | yes | yes |
| subsurface (skin) | yes | **dropped** |
| card hair alpha | blended, soft edges | alpha-tested at 0.4 with alpha-to-coverage, depth-written (**soft edges dropped**) |
| cornea | blended | blended, drawn last (`renderOrder`) |
| wear: colour | vertex colour multiplies base colour | same (`vertexColors`) |
| wear: roughness | roughness raised by the wear mask | **not drawn** |
| visor glass | transmission, IOR, thickness | screen-space transmission (**refraction of other glass and absorption dropped**) |

Card hair is alpha-tested on purpose. Sorted blending of thousands of crossing cards leaves dark seams wherever two
cards overlap in the wrong order. Alpha testing writes depth and needs no sorting.

## What is compared

`compare` renders the same views of the same dressed character under the same light in both renderers:

- three full-figure views (front, three-quarter, back) and three head views (front, three-quarter, side);
- orthographic cameras;
- light `COMPARE_LIGHT`: a sun of irradiance 3 from front-left-above, a uniform grey world;
- no tone mapping (Cycles Standard view transform).

Per view it measures:

- **silhouette IoU** of the two alpha masks: geometry, skinning export, card alpha;
- **mean absolute difference** in sRGB code values (0–255) inside the shared silhouette, per channel and overall;
- **luminance ratio** Three.js / Cycles: light units and exposure.

It also writes a sheet: Cycles, Three.js, and the absolute difference. No verdict is computed. The numbers are read
against the known differences in the table above.

The storyboard test ([STORYBOARD_TEST.md](STORYBOARD_TEST.md)) uses the same viewer with a perspective `lens` on the
posed scene.

## Results

Recorded after the Part IV runs; see the end of this file.
