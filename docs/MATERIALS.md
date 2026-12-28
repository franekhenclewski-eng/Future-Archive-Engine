# PBR material presets

Look library ([LOOK_LIBRARY.md](LOOK_LIBRARY.md)), `src/core/look/materials.ts`. One renderer-neutral definition per
surface, published as `id@version` (all 1.0.0 and experimental, except `glass-visor`, which has a 1.0.0 and a 1.1.0). Existing sets and characters keep their own materials
(`src/engines/render/runtime/textures.ts`, the character builder): presets are opt-in for new props and sets.

## Definition

| Field | Meaning |
|---|---|
| `family` | metal, glass, fabric, rubber, polymer, composite, mineral, paint, coating, organic |
| `base` | base colour, sRGB hex (as authored) |
| `metalness`, `roughness`, `roughnessVariation` | linear PBR parameters; variation is painted by the detail pattern |
| `clearcoat`, `clearcoatRoughness` | lacquer / enamel layer |
| `transmission`, `ior`, `thickness`, `attenuationColor`, `attenuationDistance` | glass body (Beer–Lambert absorption) |
| `opacity` | a thin sheet: the share its surface answers for; the rest passes straight through, lamp light too |
| `sheen`, `sheenColor`, `sheenRoughness` | fabric fibres, waxy organics |
| `specularIntensity`, `anisotropy` | dielectric specular level, brushed-metal highlight |
| `detail {pattern, scale, normal}` | procedural micro detail: `brushed`, `scratches`, `weave`, `orange-peel`, `pores`, `grain`, `ripstop`, `cells` (repeats per metre, normal strength) |
| `wear {amount, base, metalness, roughness}` | a worn layer revealed in patches (chipped paint to bare steel) |

## Presets (library 1.0.0)

- **Metals:** `metal-brushed`, `metal-polished`, `metal-anodized`, `metal-painted`, `metal-scratched`, `metal-worn`.
- **Glass:** `glass-clear`, `glass-tinted`, `glass-visor` (1.0.0 dark from outside, 1.1.0 a see-through thin sheet),
  `glass-reflective`, `glass-frosted`, `glass-layered`.
- **Fabrics:** `fabric-suit` (ripstop), `fabric-canvas`.
- **Rubber / polymers / composites:** `rubber-matte`, `polymer-glossy`, `plastic-matte`, `carbon-fibre`, `composite-panel`.
- **Mineral / coatings:** `concrete`, `paint-wall`, `ceramic-glazed`, `floor-epoxy`, `equipment-powdercoat`.
- **Organic:** `organic-specimen`.

Values are physically plausible starting points (metals: metalness 1 with measured-looking base colours; dielectrics:
IOR 1.45–1.52, specular 0.5; glass thickness in metres). They are not measured BRDFs.

## Backend mapping

| | Three.js (`runtime/pbr.ts`) | Cycles |
|---|---|---|
| Material | `MeshPhysicalMaterial` (cached per preset and repeat) | Principled BSDF built by Blender's glTF importer from the set GLB |
| Detail | procedural height field → normal map; roughness variation and wear in a packed ORM texture (G roughness, B metalness); colour map when worn | the same textures travel in the GLB |
| Clearcoat, transmission, volume, IOR, sheen, specular, anisotropy | native | KHR_materials_* extensions → Principled inputs |
| Glass | transmission samples a blurred copy of the opaque scene: no glass behind glass, no caustics | physical refraction and absorption |
| Organic | sheen + low roughness (no SSS in glTF) | same (approximate in both) |

Because Cycles receives the material through the exported GLB, there is no second hand-written Blender material
that could drift from the definition. Renderer differences are measured on the material swatches of the cinematic
reference suite ([REFERENCE_SCENES.md](REFERENCE_SCENES.md), shots S03 and S06).

## Using presets

- Prop `material-swatches` (catalogue, size 2.7 × 1.2 × 0.35 m): a row of spheres on stands showing a swatch set,
  `params.set` = `metals` | `glass` | `soft` | `surfaces`, or `params.presets` = a list of preset ids.
- In runtime code: `pbrMaterial(ctx, findPreset('metal-brushed'), repeat)`.

All textures are generated procedurally at load: no downloaded texture, no licence to track.
