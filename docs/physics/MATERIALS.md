# Physical materials

`src/engines/physics/materials.ts`, version `PHYSICAL_MATERIALS_VERSION` 1.0.0.

**Physical materials are separate from the visual shader presets** in `src/core/look/materials.ts`. A visual preset
says how a surface looks. A physical preset says how it moves and collides:

- density;
- friction and restitution;
- cloth moduli;
- FEM modulus.

A world spec names physical presets only. The mapping below links the two for scenes built from a production's
props, and `materialIssues()` (tested) refuses a visual preset without a mapping.

**The values are not measurements by FAE.** Each preset's `basis` field says where its value comes from: typical
engineering values inside published ranges. A preset change bumps the version. Only the presets a world uses enter
its fingerprint, so changing one preset invalidates only the cached results that use it.

## Rigid (density kg/m³, friction, restitution)

| id | density | μ | e | note |
| --- | --- | --- | --- | --- |
| steel | 7850 | 0.5 | 0.6 | |
| aluminium | 2700 | 0.45 | 0.5 | |
| glass | 2500 | 0.4 | 0.6 | |
| polycarbonate | 1200 | 0.35 | 0.5 | visors, plastic housings |
| rubber | 1150 | 0.9 | 0.7 | |
| carbon-composite | 1600 | 0.3 | 0.4 | |
| concrete | 2400 | 0.6 | 0.2 | |
| ceramic | 2400 | 0.5 | 0.5 | |
| leather | 860 | 0.6 | 0.2 | straps, boots (rigid approximation) |
| enamel | 2900 | 0.3 | 0.4 | teeth |
| soft-tissue-contact | 1050 | 0.5 | 0.1 | character proxies: collision only |

**Pair rules.**

- Friction is the mean of the two surfaces (Rapier `Average`).
- Restitution is the larger of the two (`Max`), so a rubber ball bounces off concrete.

Both rules are checked by the a2 and a3 benchmarks.

## Cloth (areal density, stretch warp/weft, shear, bend)

| id | kg/m² | stretch N/m | shear N/m | bend N·m | thickness |
| --- | --- | --- | --- | --- | --- |
| cotton-woven | 0.15 | 2000 / 1500 | 50 | 1e-5 | 0.5 mm |
| knit-jersey | 0.18 | 300 / 150 | 20 | 5e-6 | 0.7 mm |
| technical-ripstop | 0.12 | 4000 / 4000 | 80 | 2e-5 | 0.4 mm |
| canvas-heavy | 0.40 | 6000 / 5000 | 200 | 2e-4 | 1 mm |

The solver works with spring frequencies, not moduli. The adapter converts each modulus to a spring frequency, applies
a cap and a floor, and writes a warning whenever it uses one ([CLOTH.md](CLOTH.md)).

## Soft bodies (FEM: density, Young's modulus, Poisson ratio)

| id | kg/m³ | E (Pa) | ν |
| --- | --- | --- | --- |
| soft-tissue | 1050 | 3e4 | 0.45 |
| foam-padding | 40 | 5e4 | 0.3 |
| rubber-soft | 1150 | 2e6 | 0.48 |

## Visual → physical mapping

All 34 visual presets are mapped. The main ones are listed here; the full table is `VISUAL_TO_PHYSICAL`.

- **Metals.**
  - Most metal presets map to steel.
  - `metal-anodized` and `equipment-powdercoat` map to aluminium.
- **Glass.**
  - Glass presets map to glass.
  - `glass-visor` maps to polycarbonate: helmet visors are polycarbonate, not glass.
- **Fabrics.**
  - `fabric-cotton` → cotton-woven
  - `fabric-knit` → knit-jersey
  - `fabric-technical` and `fabric-suit` → technical-ripstop
  - `fabric-canvas` → canvas-heavy
- **Hard surfaces.**
  - `concrete`, `paint-wall` and `floor-epoxy` map to concrete; the coating does not collide, the slab does.
  - `teeth-enamel` maps to enamel.
  - `leather-smooth` maps to leather.
  - `mechanical-assembly` maps to aluminium (dominant material).
- **Tissue.**
  - `eye-wet` and `organic-specimen` map to soft-tissue (FEM).
  - `skin-subsurface` maps to soft-tissue-contact (proxies).
- **Hair.** `hair-cards` → soft-tissue-contact. Hair is not simulated in this part; the head proxy collides for it
  (S3-8).

## Part II: garment materials

Garments in the Stage III Part II (global stage 4) garment engine use their own presets, in
`src/engines/physics/garment/materials.ts` (`GARMENT_MATERIALS_VERSION` 1.0.0): cotton, denim, wool, polyester, nylon,
leather, technical and stretch.

- They extend the cloth material above with air permeability, compressed thickness fraction and compression ratio.
- Every value is a calibrated approximation, not measured by FAE; each `basis` says so.
- The garment fit reads only thickness and bending stiffness. The other values enter the garment fingerprint.
- Internal Stage 2 (global stage 3) garments get a preset by layer: `base` → stretch, `mid` → cotton, `outer` →
  technical.
- The cloth, rigid and FEM presets above and the visual → physical mapping are unchanged.

Values, their use and the cloth softness investigation: [MATERIAL_CALIBRATION.md](MATERIAL_CALIBRATION.md).
