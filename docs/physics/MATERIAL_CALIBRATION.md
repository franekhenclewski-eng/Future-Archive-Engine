# Garment material calibration (Stage III Part II)

Stage III Part II is work inside global stage 4.

`src/engines/physics/garment/materials.ts`, version `GARMENT_MATERIALS_VERSION` 1.0.0.

**Every value is a calibrated approximation, not measured by FAE.** Each preset is a typical value inside the range
published for that kind of fabric (fabric weights, KES-F tensile, shear and bending tests, leather data sheets). Its
`basis` field says what it rests on and ends with "calibrated approximation, not measured by FAE". No value was
measured on a real fabric sample.

The garment presets extend the Part I cloth material (`ClothMaterial`) with three fields a garment in contact may
need. The Part I cloth presets are unchanged ([MATERIALS.md](MATERIALS.md)).

## The eight presets

Mechanical values:

| id | fabric | kg/m² | stretch N/m (warp / weft) | shear N/m | bend N·m | thickness |
| --- | --- | --- | --- | --- | --- | --- |
| cotton | plain-weave cotton shirting or light suiting | 0.15 | 2000 / 1500 | 50 | 1e-5 | 0.5 mm |
| denim | 12 oz cotton denim twill | 0.40 | 8000 / 6000 | 300 | 3e-4 | 0.9 mm |
| wool | worsted wool suiting or flannel | 0.28 | 1200 / 1000 | 40 | 2e-5 | 0.9 mm |
| polyester | woven polyester (lining, uniform shirting) | 0.12 | 3000 / 2500 | 60 | 8e-6 | 0.3 mm |
| nylon | nylon taffeta or light ripstop | 0.07 | 3500 / 3000 | 70 | 5e-6 | 0.2 mm |
| leather | garment leather, about 0.9 mm | 0.85 | 20000 / 20000 | 2000 | 2e-3 | 0.9 mm |
| technical | three-layer technical shell (laminated woven) | 0.20 | 6000 / 6000 | 150 | 8e-5 | 0.5 mm |
| stretch | elastane jersey (sportswear, base layers) | 0.22 | 150 / 100 | 15 | 4e-6 | 0.6 mm |

Contact values and basis:

| id | damping ratio | friction | air permeability | compressed thickness | compression ratio | basis |
| --- | --- | --- | --- | --- | --- | --- |
| cotton | 1 | 0.5 | 0.3 | 0.7 | 0.1 | fabric weights 120–180 g/m²; KES-F order of magnitude for tensile and shear |
| denim | 1 | 0.55 | 0.1 | 0.8 | 0.2 | 12 oz/yd² = 407 g/m²; stiff twill, bending two orders above shirting |
| wool | 1 | 0.6 | 0.4 | 0.5 | 0.1 | suiting 240–320 g/m²; lofty and compressible |
| polyester | 1 | 0.35 | 0.2 | 0.85 | 0.1 | woven polyester 90–150 g/m²; smoother and stiffer in tension than cotton |
| nylon | 1 | 0.3 | 0.05 | 0.9 | 0.1 | taffeta 50–90 g/m² |
| leather | 1 | 0.6 | 0 | 0.9 | 0.5 | density about 950 kg/m³ × 0.9 mm; Young's modulus 20–50 MPa × thickness; plate bending E·t³/12 |
| technical | 1 | 0.35 | 0.02 | 0.9 | 0.2 | hardshell laminates 150–250 g/m² |
| stretch | 1 | 0.6 | 0.5 | 0.6 | 0.1 | elastane jersey 180–260 g/m²; knit moduli an order below woven |

The three garment fields:

- `airPermeability`: 0 is air-tight (leather, a coated shell), 1 fully open; meant to scale the normal air drag
  (code comment in `materials.ts`). No solver reads it yet.
- `compressedThicknessFraction`: the fraction of the thickness left when the sheet is pinched between two surfaces.
- `compressionRatio`: compression stiffness against in-plane shortening, as a fraction of the stretch stiffness.

The garment `cotton` preset has the same physical values as the Part I `cotton-woven` preset (only its description
and `basis` text differ). The others differ from the Part I presets.

**Plausibility checks.** `garmentMaterialIssues()` checks that ids are unique and each value lies in a plausible
range: areal density 0.03–1.5 kg/m², thickness 0.1–3 mm, stretch 50–1e5 N/m, shear positive and below the weaker
stretch, bending 1e-7–1e-2 N·m, friction 0.1–1, air permeability 0–1, compressed thickness fraction in (0, 1], and a
basis that says the values are not measured by FAE. These are range checks, not a calibration. Test:
`tests/physics-garment.test.ts`, 'has the eight fabric presets with every physical value and labels what is
approximate'.

## What a parameter does in the garment fit

The Part II garment fit is a quasi-static geometric solve of one pose
([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md), [adr/ADR-010-garment-fit.md](adr/ADR-010-garment-fit.md)).
It has no mass, no forces and no time step. It reads two material values:

| parameter | use in the fit |
| --- | --- |
| `thicknessM` | contact offset (lower bound = `skinOffsetM` + half the thickness); gap bound (upper bound = `gapShare` × gap − half the thickness); layer gap ((inner + outer thickness) / 2 + `gapM`); coarse-face checks; clearance to worn parts |
| `bendNm` | spread of a correction: κ = `spread` × r × Σw with r = √(`spreadBendRefNm` / bendNm), r clamped to 0.25–4 (`spread` 1/16, `spreadBendRefNm` 8e-6 N·m). A stiffer fabric gets a smaller κ, so a correction spreads over more of the cloth |

Test for `bendNm`: `tests/physics-garment.test.ts`, 'a stiffer fabric spreads a correction over more of the cloth
than a soft one' (leather moves more particles than stretch on the same synthetic bulge).

**Not read by the fit:** areal density, stretch, shear, damping ratio, friction, air permeability, compressed
thickness fraction and compression ratio. They exist for a dynamic garment solve, which Part II does not have. They
still enter the fingerprint (`physicalMaterial()` in `src/engines/physics/garment/fingerprint.ts`), so changing a
preset invalidates the stored results that use it. Test: `tests/physics-garment-pipeline.test.ts`, 'change with
every physical input' (the shirt's material changed from cotton to denim gives another fingerprint).

## Which preset a garment gets

- **Dressed exports.** A garment with no material named gets one by its internal Stage 2 (global stage 3) layer
  (`STAGE2_LAYER_MATERIAL`): `base` → stretch, `mid` → cotton, `outer` → technical; otherwise cotton. A caller can name
  a preset per garment (`materials` option of `buildDressedSystem()`).
- **Real runs.** In [garment-regressions.json](benchmarks/garment-regressions.json) (`runs[].system.materials`):
  female_sportsuit01 stretch; male_worksuit01 technical; male_casualsuit02 and female_casualsuit01 cotton; all shoes
  technical (shoes are rigid in the fit, so only their thickness is used).
- **Visual fabric names.** `FABRIC_TO_GARMENT` maps fabric names to presets. It is exported but not used by the
  dressed path. Three of its keys are visual presets in `src/core/look/materials.ts` (`fabric-cotton`,
  `fabric-technical`, `fabric-knit`). Four name no visual preset in the repository (`fabric-denim`, `fabric-wool`,
  `fabric-synthetic`, `fabric-leather`). The visual presets `fabric-suit` and `fabric-canvas` have no entry.

## Cloth softness investigation (Part I dynamic cloth)

Part I found the dynamic cloth softer than real cotton at its 240 Hz step ([CLOTH.md](CLOTH.md): e1 hanging cotton
4.68 %, real woven cotton under 3 %). Part II looked for the cause on the same scenario: Part I's e1, a hanging
cotton sheet.

Max strain after 0.5 s, final strain, and wall time per simulated second (4 vCPU):

| setting | max strain | final strain | ms per simulated s |
| --- | --- | --- | --- |
| baseline: 240 Hz, substeps 1, extra iterations 4 | 4.68 % | 1.81 % | 2461 |
| extra iterations 8 | 3.71 % | 0.97 % | 2345 |
| extra iterations 16 | 4.24 % | 1.06 % | 3189 |
| substeps 2 | 3.84 % | 0.78 % | 3513 |
| substeps 4 | 3.83 % | 1.00 % | 6792 |
| substeps 4 + extra iterations 16 | 4.00 % | 0.97 % | 13598 |
| solver iterations 16 | 4.24 % | 1.06 % | 4124 |
| 13 × 13 particles (coarser) | 2.69 % | 0.53 % | 535 |
| 13 × 13 particles, substeps 4 | 2.86 % | 0.42 % | 2042 |

**Findings.**

- The excess stretch is iteration-limited convergence of a long chain of soft constraints. It is not a cap of the
  step frequency.
- More substeps or iterations cost much (up to 5.5× the time) and gain little.
- A coarser simulation mesh helps most and is about 5× cheaper.
- Stiffness was not raised blindly. The adapter's cloth settings were not changed. Part I's P12 limit (5 %) is
  unchanged.
- The garment fit is not a dynamic solve, so this result concerns Part I's dynamic cloth only.

**Source.** These runs were made in the Part II implementation session. They are not stored in a committed benchmark
file, and no test or script in the repository re-runs them. The wall times are from that run; the Part I table in
[CLOTH.md](CLOTH.md) gives 1.5 s per simulated second for e1 from its own run.

## Not verified

| item | status |
| --- | --- |
| Preset values against real fabric samples | NOT VERIFIED: never measured by FAE |
| A repeatable calibration process for the dynamic cloth | NOT VERIFIED: the investigation above is not committed as a script, benchmark file or test |
| Air drag (`airPermeability`) and compression (`compressedThicknessFraction`, `compressionRatio`) in any solve | NOT VERIFIED: no solver in Part II reads them |
| Garment presets in a dynamic garment simulation | DEFERRED: Part II has no dynamic garment solve ([adr/ADR-010-garment-fit.md](adr/ADR-010-garment-fit.md)); no Part schedules one yet |
