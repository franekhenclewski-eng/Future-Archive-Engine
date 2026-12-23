# Character material architecture

Internal Stage 2 Part IV (global stage 3). How a dressed character's surfaces get their materials, in Cycles and
Three.js, from one definition.

Code:

- presets: `src/core/look/materials.ts` (the look library, shared with the environments);
- character surfaces: `src/engines/character/system/surfaces.ts`;
- Cycles side: `src/engines/character/generation/blender/appearance_gen.py`;
- Three.js side: `src/engines/character/runtime/appearance-materials.ts`.

Comparison of the two renderers: [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md). Equipment and the visor:
[EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md).

## One preset, two conversions

A material is a **preset** of the look library: an immutable, versioned record (`id@version`, content-hashed in
`src/core/look/snapshots.json`, so a published version cannot change). A preset is renderer-neutral: base colour,
metalness, roughness, specular level, and the optional layers below. Each preset states how each renderer supports it
(`native` or `approximate`) and why.

| Layer | Preset fields | Cycles (Principled BSDF) | Three.js (MeshPhysicalMaterial) |
| --- | --- | --- | --- |
| base | `base`, `metalness`, `roughness`, `specularIntensity` | Base Color, Metallic, Roughness, Specular IOR Level = intensity / 2 | color, metalness, roughness, specularIntensity |
| coat | `clearcoat`, `clearcoatRoughness` | Coat Weight, Coat Roughness | clearcoat, clearcoatRoughness |
| sheen (fabric) | `sheen`, `sheenRoughness`, `sheenColor` | Sheen Weight, Roughness, Tint | sheen, sheenRoughness, sheenColor (another sheen model: `approximate`) |
| transmission (glass, visor) | `transmission`, `ior`, `thickness` | Transmission Weight, IOR | transmission, ior, thickness (screen-space: no refraction of other glass, no absorption) |
| subsurface (skin, teeth) | `subsurface.weight`, `radiusMm` | Subsurface Weight, Radius, Scale 0.001 | dropped: glTF has no subsurface |
| alpha | `alpha: cards` | alpha-blended (exact in a path tracer) | alpha-tested at `CARD_ALPHA_TEST` 0.4, alpha-to-coverage, depth-written |
| alpha | `alpha: blend` | alpha-blended | sorted transparency, drawn last |

`surfaces.ts` does both conversions:

- `principledInputs(preset, textured)` gives the Cycles inputs;
- `threeSurface(preset)` gives the Three.js parameters and lists what Three.js drops.

The appearance request carries both. The Blender stage applies the Cycles inputs and writes the preset reference into
the GLB as material extras (`fae_surface`, `fae_class`, `fae_alpha`). Three.js reads the extras and converts the
material from the same preset. Nothing is hand-tuned per renderer, so the two cannot drift.

Textured items (the MakeHuman pack: garments, shoes, hair, skin, eyes) keep their own textures (colour, normal,
alpha). The preset gives them the scalar response only. Untextured parts (teeth, tongue, equipment) take the preset's
base colour too.

## Presets

34 presets in 15 families. The character uses the ones marked in the last column.

| Family | Presets | Used by characters |
| --- | --- | --- |
| skin | skin-subsurface | skin |
| hair | hair-cards | hair, brows, lashes |
| eye | eye-wet | eyes (cornea blended) |
| organic | teeth-enamel, organic-specimen | teeth, tongue |
| fabric | fabric-suit, fabric-canvas, fabric-cotton, fabric-knit, fabric-technical | garments (per item), headwear; canvas for a backpack stand-in |
| leather | leather-smooth | shoes01, shoes06 |
| rubber | rubber-matte | shoes02 |
| polymer | polymer-glossy, plastic-matte | equipment (radio, badge) |
| metal | metal-brushed, metal-polished, metal-anodized, metal-scratched | equipment (wrist device, chest light) |
| paint | metal-painted, metal-worn, paint-wall | environments |
| coating | floor-epoxy, equipment-powdercoat | equipment default, helmet shell |
| glass | glass-clear, glass-tinted, glass-visor, glass-reflective, glass-frosted, glass-layered | helmet visor (glass-visor@1.0.0) |
| composite | carbon-fibre, composite-panel | available for equipment |
| mineral | concrete, ceramic-glazed | environments |
| mechanical | mechanical-assembly | equipment class default |

The categories the brief asks for map as follows:

| Category | Presets |
| --- | --- |
| skin | skin-subsurface |
| fabric | the five fabric presets |
| leather | leather-smooth |
| rubber | rubber-matte |
| plastic / polymer | polymer-glossy, plastic-matte |
| painted metal | metal-painted, metal-worn |
| brushed metal | metal-brushed |
| polished metal | metal-polished |
| glass | glass-clear, glass-tinted, glass-reflective, glass-frosted, glass-layered |
| visor | glass-visor (1.0.0 dark from outside; 1.1.0 a see-through thin sheet) |
| composite | carbon-fibre, composite-panel |
| ceramic | ceramic-glazed |
| mechanical | mechanical-assembly |

## Which part uses which preset

`CLASS_PRESETS` gives a default per part class: skin, hair, brows, lashes, eye, teeth, tongue, garment, shoes,
headwear, equipment. `ITEM_PRESETS` refines it per catalog item, from what the asset depicts. For example, the work
suit is `fabric-technical` and the sports suit `fabric-knit`. Equipment names its preset in the spec, with defaults
(`equipment-powdercoat`; the visor `glass-visor@1.0.0`).

A material change is a new preset version. It invalidates only the appearances that use it: each appearance record in
the artefact index depends on its presets ([../ARTIFACT_INDEX.md](../ARTIFACT_INDEX.md)).

## Parametric colour

Recolouring is a texture operation done once in the Blender stage. The GLB embeds the result and the `.blend` packs
it, so both renderers read the same pixels.

- **Hair (one colour).** `colours.hair` recolours the hair item and the brows. Each pixel becomes colour × its
  luminance / the mean luminance of the opaque pixels, so the strands' light and dark stay.
- **Garments and shoes (up to `MAX_REGIONS` = 3 colours).** `colours.items[id]` gives one colour per colour region of
  the item's texture, darkest region first.
  - The regions are found by k-means in linear RGB on every 7th opaque pixel, initialised at luminance quantiles,
    12 iterations. This is deterministic: the same texture gives the same regions.
  - Each pixel takes its region's colour the same luminance-relative way, with soft weights near region borders.
  - The report lists each region's mean colour and share, so a person can check that "region 1" is what they meant.

Colour is in the **look** layer of the appearance fingerprint. A recolour leaves the geometry layer, the body and the
identity fingerprints unchanged (`appearanceLayers`, tested in `tests/character-artifacts.test.ts`).

## Wear (appearance 0.4.0)

Context-sensitive detail is deterministic and placed where clothes wear first. Appearance 0.3.0 accepted `wear` in the
spec but did not draw it; 0.4.0 draws it.

**Zones.** The zones are on the rig's bind-pose joints, per side:

| Zone | Where | Radius | Weight |
| --- | --- | --- | --- |
| knee | lowerleg01 head | 7 cm | 1.0 |
| elbow | lowerarm01 head | 6 cm | 0.8 |
| cuff | lowerarm02 tail | 5 cm | 0.7 |
| hem | lowerleg02 tail | 6 cm | 0.7 |
| toe | foot tail | 6 cm | 0.9 |
| seat | between the hip joints, 8 cm back and 4 cm down | 10 cm | 0.6 |

**Mask.** For each vertex of each garment and shoe:

- *m* = clip(wear × the strongest zone's Gaussian falloff × (0.55 + 0.45 × noise), 0, 1);
- the noise is value noise on a 4 cm lattice, seeded by sha256(item id : body geometry hash);
- the pattern is a function of position, item and body, not of vertex order or run.

**Drawing.**

- **Both renderers.** The mask is stored as a colour attribute `fae_wear` = 1 − 0.35 *m* and exported as glTF
  `COLOR_0`. glTF multiplies the base colour by it, and so does the Cycles material.
- **Cycles only.** Roughness also rises by up to 0.25 at full wear, from the same attribute.
- **Three.js.** Keeps the preset roughness (listed in THREEJS_APPEARANCE.md).

Wear is a vertex attribute, not a texture. The pack's UVs are shared or mirrored (`App_shoes01`: 100 % of the used UV
area overlaps; step 11 of the e2e), so painting unique detail into the textures would repeat it on both shoes and
mirrored panels. Per-vertex wear needs no UV layout. Its resolution is the mesh's: a garment vertex every 1–3 cm,
which suits soiling and abrasion, not stitches.

Seams and stitching are not generated. The pack's normal maps carry the seams the assets depict. New seams would need
the garment's pattern pieces, which the pack does not have.

Wear is part of the look layer and of the request hash. `wear: 0` (the default) leaves the materials as 0.3.0 made
them.

## What is approximate

- Fabric sheen uses another model in each renderer (Charlie sheen in Three.js, Principled sheen in Cycles).
- Subsurface: Cycles only.
- Hair cards: soft edges in Cycles, alpha-tested in Three.js.
- Transmission: physical in Cycles; screen-space in Three.js (a blurred copy of what is behind, no refraction of other
  transmissive surfaces, no absorption).
- Wear roughness: Cycles only.

Measured differences: THREEJS_APPEARANCE.md.
