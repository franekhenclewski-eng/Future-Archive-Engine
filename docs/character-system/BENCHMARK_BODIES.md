# Benchmark bodies

Six benchmark bodies, each generated from its own spec by the same generator, and three control bodies that isolate
the face and hand controls. They are **generated geometry**, not chosen finished models: every one is built from the
CC0 base mesh by `mh-skeletal@1.2.0` in Blender 5.0.1, measured, judged and rendered by the same code.

> **Part III.** All bodies were rebuilt with `mh-skeletal@1.3.0` ([C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md)).
> Dressed versions, diversity sweeps and the end-to-end test characters are in [ANATOMICAL_DIVERSITY.md](ANATOMICAL_DIVERSITY.md)
> and [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md).

```bash
npx tsx src/cli/character.ts generate config/characters/benchmark/<id>.json --repeat
```

Specs: `config/characters/benchmark/` and `config/characters/controls/`. Output (not committed):
`output/_characters/…` with `request.json`, `result.json`, `report.json`, `body.glb`, `body.blend` and six views.

## The six bodies

They span stature (1.55–1.95 m), skeletal form (0 = female-typical, 1 = male-typical, 0.5 intermediate), build,
muscularity, frame, segment variation, soft-tissue shape and asymmetry.

| Body | Spec summary | Seed |
|---|---|---|
| bench-01 athletic tall | 1.851 m, form 1, build 0.35, muscularity 0.71, frame 0.8; legs, arms, shoulders +1 SD; waist −1.2, V-shape +0.5 | 101 |
| bench-02 petite slim | 1.55 m, form 0, build 0.15, muscularity 0.35, frame 0.3; hands and feet −1 SD, neck +0.5, fingers +0.5; hips +0.3; face: length −0.5, eyes +0.8, chin −0.5 | 102 |
| bench-03 average intermediate | 1.70 m, form 0.5, everything at the mean | 103 |
| bench-04 heavy | 1.74 m, form 1, build 0.9, muscularity 0.4, frame 0.6, age 55; legs −1, neck −1; waist +1.5, chest +0.5; jaw +1, chin −0.5, head width +0.8 | 104 |
| bench-05 muscular female | 1.74 m, form 0, build 0.3, muscularity 0.9, frame 0.75; shoulders +1.2, arms +0.5; V-shape +1.2, waist −0.5; cheekbones +1, chin +0.5 | 105 |
| bench-06 tall lean asymmetric | 1.95 m, form 1, build 0.1, muscularity 0.3, frame 0.4, age 63; legs +2, arms +1.5, neck +1, hands +1.5, fingers +1.5; asymmetry 0.7; face length +1.2, nose +1, ears +1 | 106 |

Age is built since generator 1.2.0 (MakeHuman's old-age targets, blended from 25 to 90 years;
[BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md)). Posture is in the specs but is not built: it is a pose, not anatomy
([PART2_KNOWN_LIMITATIONS.md](PART2_KNOWN_LIMITATIONS.md)).

![Six benchmark bodies, bind pose, front, side, back, same scale](benchmark/benchmark-bodies.jpg)

![Six benchmark heads, front and three-quarter, same scale](benchmark/benchmark-heads.jpg)

The sheets are neutral clay references in the bind pose, all at the same scale (full body 2.25 m frame width, heads
0.34 m). They show geometry only: the body with the fitted eyes, brows, lashes and teeth (1.2.0), no skin or hair. **They are evidence for a human review, not a
visual verdict**: nobody has approved these bodies' appearance (gates C11, C15).

## Results

Generator 1.2.0, Blender 5.0.1, 4 vCPU, CPU only, 2026-12-06. Lengths in metres. "repeat" = a second build in a new
process (`--repeat`); every repeat gave the same geometry hash.

| Body | Target stature | Built stature | Eye | Shoulder | Hip | Chest / waist / hip girth | C1 | C4 | C10 | repeat |
|---|---|---|---|---|---|---|---|---|---|---|
| bench-01 | 1.851 | 1.8500 | 1.735 | 1.478 | 1.017 | 0.841 / 0.735 / 0.986 | pass | pass | **fail** | identical |
| bench-02 | 1.550 | 1.5500 | 1.450 | 1.224 | 0.813 | 0.639 / 0.569 / 0.822 | pass | pass | **fail** | identical |
| bench-03 | 1.700 | 1.6998 | 1.592 | 1.352 | 0.905 | 0.773 / 0.711 / 0.932 | pass | pass | **fail** | identical |
| bench-04 | 1.740 | 1.7403 | 1.632 | 1.400 | 0.916 | 1.014 / 0.969 / 1.013 | pass | **fail** | **fail** | identical |
| bench-05 | 1.740 | 1.7397 | 1.627 | 1.379 | 0.917 | 0.699 / 0.622 / 0.904 | pass | pass | **fail** | identical |
| bench-06 | 1.950 | 1.9469 | 1.825 | 1.545 | 1.089 | 0.885 / 0.775 / 0.977 | pass | **fail** | **fail** | identical |

C1 is 40 checks per body (heights ±5 mm, segments ±2 %, feet ±3 %, plausibility of the built body); see
[ANATOMICAL_VALIDATION.md](ANATOMICAL_VALIDATION.md). The girths are recorded, not judged. C10 (deformation in six
poses, relative to the unproportioned reference) is in [DEFORMATION.md](DEFORMATION.md).

| Body | Request hash | Geometry hash | Largest solver residual (mm) | Bind: edge stretch | Bind: normal turn | Bind: new intersections | P0: edge stretch (reference) | P0: folded faces (reference) | P0: new intersections (reference) |
|---|---|---|---|---|---|---|---|---|---|
| bench-01 | `dfe3e971ba0d2122` | `7bd7cccdc9271cd2` | 0.97 | 0.73 … 1.42 | 32° | 0 | 0.24 … 3.10 (0.04 … 3.03) | 22 (24) | 400 (702) |
| bench-02 | `95989eddf8dac628` | `7bb6e2803191f24c` | 0.18 | 0.75 … 1.16 | 8° | 0 | 0.34 … 2.95 (0.34 … 2.95) | 22 (22) | 1808 (1488) |
| bench-03 | `296dea9a18a899a0` | `e08558e6f8ca50e1` | 0.22 | 0.88 … 1.13 | 8° | 0 | 0.29 … 3.03 (0.28 … 3.03) | 22 (22) | 1536 (1620) |
| bench-04 | `81d1f8e9573c9f41` | `ce47b35cf78750aa` | 0.31 | **0.43** … 1.32 | 19° | 0 | 0.31 … 4.66 (0.31 … 3.23) | 28 (28) | 1038 (1776) |
| bench-05 | `6c4ef0d65d25d077` | `1fd0d902753301be` | 0.30 | 0.88 … 1.24 | 8° | 0 | 0.27 … 3.09 (0.26 … 3.09) | 24 (26) | 864 (1030) |
| bench-06 | `b6cfa226fdb5ab9c` | `5906626428fb267a` | 3.07 | 0.70 … **1.75** | 53° | 0 | 0.35 … 2.99 (0.35 … 2.99) | 22 (22) | 458 (622) |

C4 is judged in the bind pose. The P0 columns are the C10 measurement of the calibration pose; the reference is the
same shaped body, unproportioned. The request hashes changed from 1.1.1 because the provider version is part of the
request. The geometry hashes changed because 1.2.0 builds age and smooths the shoulder skin.

The two C4 failures are caused by the age targets (55 and 63 years), not by the proportioning. Built without age,
bench-04 passes C4, and bench-06 keeps only one new eye pair:

- **bench-04**: four seat edges of 1.2–3.5 mm at spine05 (z ≈ 0.85 m) compress to 0.43–0.56 of their reference
  length (limit ≥ 0.6).
- **bench-06**: 28 neck edges of ~9 mm stretch to ~16 mm (1.75, limit ≤ 1.6), and the teeth cut the skin in 3 new
  triangle pairs.

Two variants that tried to remove these failures (displacement smoothing, barycentric proxy displacement) made other
results worse and were rejected ([DEFORMATION.md](DEFORMATION.md)). The gates were not changed: a production would
refuse these two bodies ([GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md)).

Every body has 13,380 vertices and 13,378 quads (26,756 triangles), the same topology. The GLB is ~2.15 MB with the
eyes, brows, lashes, teeth and tongue. Per body: 38–44 s with views (the views take 20–26 s of that), and a peak RSS of
~1,000 MB.

## Control bodies

Each is bench-03 with one group of controls changed, so its difference from bench-03 is caused by those controls.

| Body | Changed | C1 | C4 | C10 | Geometry hash | Details |
|---|---|---|---|---|---|---|
| ctrl-face-long-narrow | face length +2, head width −1.5, jaw −1.5, nose length +1.5, nose width −1, mouth −1, ears −1 | pass | pass | pass | `a695cf314c9955c3` | [HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md) |
| ctrl-face-broad-strong | face length −1, head width +1.5, jaw +2, chin +1.5, brow +1.5, cheekbones +1.5, nose width +1.5, lips +1.5, eye spacing +1 | pass | pass | **fail** | `410cb4bb038be20f` | [HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md) |
| ctrl-hands-feet-large | hands +2, feet +2, fingers length +2, thickness +1.5 | pass | pass | **fail** | `b2bf00c5770c61c8` | [HANDS_AND_FEET.md](HANDS_AND_FEET.md) |

All three rebuild identically. In 1.1.1, ctrl-face-broad-strong failed C4 with one new self-intersection at the lips.
The 1.2.0 lip resolver separates the lips along their normals (118 triangle pairs, 97 vertices moved by at most
0.8 mm), and C4 now passes. The C10 failures are a few percent more contact at the arms and fingers than the
reference ([DEFORMATION.md](DEFORMATION.md)).

![Face controls against bench-03](benchmark/controls-heads.jpg)

![Hands and feet: bench-02, bench-03, the hands-and-feet control, bench-06; same scale](benchmark/controls-hands-feet.jpg)

## Across Blender versions

Measured with generator 1.1.1: bench-03 built with Blender 4.5.17 passes C1 and C4 with the same measurements, and its bind-pose GLB is identical to
the 5.0.1 build. Its geometry hash differs (`d4d9d5e9155e8fba`) because 4 of 40,140 P0 coordinates, which differ by
float32 rounding (≤ 1.5 × 10⁻⁸ m), cross a 0.01 mm rounding step
([GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md#fingerprints)). Only bench-03 was compared.

## Generated bodies in a production

Two testbed bodies, derived from bench-01's structure, are used by `testbeds/testbed-generated-body`
([GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md)):

| Body | Spec | Stature | C1 | C4 | C10 |
|---|---|---|---|---|---|
| operator | `config/characters/testbed/testbed-operator-athletic.json` (age 30, seed 911) | 1.79 m | pass | pass | **fail** |
| security | `config/characters/testbed/testbed-security-heavy.json` (age 32, seed 912) | 1.84 m | pass | pass | **fail** |

![Generated bodies in a production: library macro body and generated body, Cycles and the Three.js shared model](benchmark/generated-in-production.jpg)

Preview quality, frame 30, the same shot, light and camera. The specs give the
operator broader shoulders and longer arms, and the security officer a heavier build and shorter legs; under the sealed suit the difference is subtle. Both
renderers draw the generated body: Cycles from `body.blend`, Three.js through the shared identity model. This is
evidence for the owner's review, not a visual verdict.

## Another provider

The same spec built by MPFB 2.0.18 behind the provider adapter is compared with `mh-skeletal` in
[MPFB_ADAPTER.md](MPFB_ADAPTER.md).
