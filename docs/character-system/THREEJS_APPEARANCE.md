# Three.js appearance path

Internal Stage 2 Part IV (global stage 3). Before Part IV, Three.js drew generated bodies from the identity GLB with
flat materials. Garments, hair, eyes and the surface presets were drawn only in Cycles. Part IV draws the whole dressed
character in Three.js from the same exported file and the same presets, and measures it against Cycles view by view.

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

Run on 2026-12-07: appearance 0.4.1, Blender 5.0.1, Three.js 0.187.0, 4 vCPU. Three dressed versions of e2e-01:
the base (casual suit, short02), the field variant (ponytail01, badge, backpack, radio, wrist device) and the helmet
run (work suit, helmet with the gold visor, chest light).

| Run | View | Silhouette IoU | mean abs Δ (R/G/B) | luminance Three.js / Cycles |
| --- | --- | --- | --- | --- |
| e2e-01 | full front | 0.9950 | 4.35 (5.27/4.19/3.59) | 1.021 |
| | full ¾ | 0.9946 | 5.73 | 1.040 |
| | full back | 0.9949 | 2.52 | 0.978 |
| | head front | 0.9982 | 5.94 | 1.044 |
| | head ¾ | 0.9984 | 6.25 | 1.047 |
| | head side | 0.9983 | 4.79 | 1.037 |
| e2e-01-field | full front | 0.9948 | 4.48 | 1.023 |
| | full ¾ | 0.9949 | 6.49 | 1.050 |
| | full back | 0.9948 | 4.26 | 1.019 |
| | head front | 0.9982 | 6.61 | 1.047 |
| | head ¾ | 0.9979 | 7.09 | 1.061 |
| | head side | 0.9938 | 6.01 | 1.064 |
| e2e-01-helmet | full front | 0.9937 | 4.88 | 1.018 |
| | full ¾ | 0.9938 | 5.27 | 1.024 |
| | full back | 0.9939 | 2.93 | 1.015 |
| | head front | 0.9989 | 4.44 | 1.012 |
| | head ¾ | 0.9990 | 4.25 | 1.014 |
| | head side | 0.9988 | 4.25 | 1.013 |

Time per comparison (six views each side): Cycles 51–60 s, Three.js 8.1–9.5 s.

**Reading the sheets.**

- **Shape.** IoU 0.994–0.999 in every view: the GLB carries the same geometry, skinning and card alpha. The 0.5–0.6 %
  missing on the full figures is the card-hair edge (alpha-tested at 0.4 against Cycles' soft edge) and the
  anti-aliased outline.
- **Skin.** Three.js draws skin 4–6 % brighter and flatter in the head views: no subsurface scattering, so no soft
  red fill in the shadowed side of the nose, lips and ears. That is the largest share of the head-view difference.
- **Card hair.** short02 is dark brown in both renderers (the Part III grey cap is gone). Ponytail01 shows no dark
  seams in Three.js. The cost of alpha testing shows at the hairline: the edge of the scalp cards is hard and
  jagged in Three.js where Cycles fades it. Visible in head close-ups; not visible in the full-figure views.
- **Visor.** The gold-coated visor is dark from outside in both. Cycles shows the character's shoulder and strap
  reflected in the lower visor; Three.js reflects only the uniform world, not the scene. The face behind the visor
  is invisible in both at this light, by design of the preset ([EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md)).
- **Garments.** The jeans, shirt graphic, work-suit denim and shoes match in colour within a few code values; the
  difference images show them mostly as outlines.
- **Equipment.** Box and cylinder parts on their presets match; the badge (on the shirt graphic) and the backpack of the field variant sit on
  the chest and back in both (the comparison views use the bind pose).

**What is not equal, and stays so.** Subsurface, soft card edges, scene reflections in the visor and the wear
roughness are dropped in Three.js (table above). For a storyboard or preview pass that is acceptable. For a
close-up hero shot, Cycles is the renderer of record.
