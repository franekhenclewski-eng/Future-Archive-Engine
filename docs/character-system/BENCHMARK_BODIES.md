# Benchmark bodies

Six benchmark bodies, each generated from its own spec by the same generator, and three control bodies that isolate
the face and hand controls. They are **generated geometry**, not chosen finished models: every one is built from the
CC0 base mesh by `mh-skeletal@1.1.1` in Blender 5.0.1, measured, judged and rendered by the same code.

```bash
npx tsx src/cli/character.ts generate config/characters/benchmark/<id>.json --repeat
```

Specs: `config/characters/benchmark/` and `config/characters/controls/`. Output (not committed):
`output/_characters/…` with `request.json`, `result.json`, `report.json`, `body.glb` and five views.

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

Age and posture are in the specs but are not built yet ([PART2_KNOWN_LIMITATIONS.md](PART2_KNOWN_LIMITATIONS.md)).

![Six benchmark bodies, bind pose, front, side, back, same scale](benchmark/benchmark-bodies.jpg)

![Six benchmark heads, front and three-quarter, same scale](benchmark/benchmark-heads.jpg)

The sheets are neutral clay references in the bind pose, all at the same scale (full body 2.25 m frame width, heads
0.34 m). They show geometry only: no eyes, brows, skin or hair. **They are evidence for a human review, not a
visual verdict**: nobody has approved these bodies' appearance (gates C11, C15).

## Results

Blender 5.0.1, 4 vCPU, CPU only. Lengths in metres. "repeat" = a second build in a new process.

| Body | Target stature | Built stature | Eye | Shoulder | Hip | Chest / waist / hip girth | C1 | C4 | repeat |
|---|---|---|---|---|---|---|---|---|---|
| bench-01 | 1.851 | 1.8502 | 1.735 | 1.478 | 1.018 | 0.839 / 0.732 / 0.985 | pass | pass | identical |
| bench-02 | 1.550 | 1.5500 | 1.450 | 1.224 | 0.813 | 0.639 / 0.569 / 0.822 | pass | pass | identical |
| bench-03 | 1.700 | 1.7000 | 1.592 | 1.352 | 0.905 | 0.775 / 0.710 / 0.928 | pass | pass | identical |
| bench-04 | 1.740 | 1.7414 | 1.633 | 1.400 | 0.920 | 1.010 / 0.968 / 1.010 | pass | pass | identical |
| bench-05 | 1.740 | 1.7397 | 1.627 | 1.379 | 0.916 | 0.702 / 0.622 / 0.902 | pass | pass | identical |
| bench-06 | 1.950 | 1.9480 | 1.827 | 1.545 | 1.095 | 0.871 / 0.748 / 0.985 | pass | pass | identical |

C1 is 40 checks per body (heights ±5 mm, segments ±2 %, feet ±3 %, plausibility of the built body); see
[ANATOMICAL_VALIDATION.md](ANATOMICAL_VALIDATION.md). The girths are recorded, not judged.

| Body | Request hash | Geometry hash | Largest solver residual (mm) | Bind: edge stretch | Bind: normal turn | Bind: new intersections | P0: edge stretch | P0: normal turn | P0: flipped |
|---|---|---|---|---|---|---|---|---|---|
| bench-01 | `b6cae277db64601d` | `ec6321e5ffdfbd30` | 0.81 | 0.77 … 1.39 | 28.1° | 0 | 0.34 … 1.80 | 96.8° | 2 |
| bench-02 | `5c44ceb824fff16f` | `50911e950c366419` | 0.18 | 0.75 … 1.16 | 8.1° | 0 | 0.72 … 1.25 | 61.9° | 0 |
| bench-03 | `dd78840c65181baf` | `7f9a18d88f8a239e` | 0.05 | 0.89 … 1.13 | 3.4° | 0 | 0.93 … 1.13 | 6.7° | 0 |
| bench-04 | `ace8be9026a1391e` | `0cbcd033f6e338e4` | 1.39 | 0.73 … 1.21 | 22.1° | 0 | 0.73 … 1.13 | 28.6° | 0 |
| bench-05 | `92c658cccc255847` | `c4a062b754965d09` | 0.30 | 0.89 … 1.25 | 7.9° | 0 | 0.72 … 1.25 | 11.2° | 0 |
| bench-06 | `8b7417f95150ce52` | `cb6c3cec97257a87` | 2.00 | 0.71 … 1.47 | 32.3° | 0 | 0.60 … 2.65 | 27.2° | 0 |

C4 is judged in the bind pose; the P0 columns are a diagnostic of the P0 arm-skinning artefact
([GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md)). The request hash changed from generator 1.1.0 to 1.1.1
(the provider version is part of the request); the geometry hashes did not.

Every body has 13,380 vertices and 13,378 quads (26,756 triangles), the same topology, and a GLB of ~0.97 MB.
Per body: 22–26 s with views and a peak RSS of ~975 MB; 7.5–8.5 s and ~365 MB without views.

## Control bodies

Each is bench-03 with one group of controls changed, so its difference from bench-03 is caused by those controls.

| Body | Changed | C1 | C4 | Geometry hash | Details |
|---|---|---|---|---|---|
| ctrl-face-long-narrow | face length +2, head width −1.5, jaw −1.5, nose length +1.5, nose width −1, mouth −1, ears −1 | pass | pass | `51fb5d9f2c1da04e` | [HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md) |
| ctrl-face-broad-strong | face length −1, head width +1.5, jaw +2, chin +1.5, brow +1.5, cheekbones +1.5, nose width +1.5, lips +1.5, eye spacing +1 | pass | **fail**: 1 new self-intersection at the lips | `4cd42fe8d290cf04` | [HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md) |
| ctrl-hands-feet-large | hands +2, feet +2, fingers length +2, thickness +1.5 | pass | pass | `6ad2073e1e6d645b` | [HANDS_AND_FEET.md](HANDS_AND_FEET.md) |

All three rebuild identically. The C4 failure is a real finding and is reported as one.

![Face controls against bench-03](benchmark/controls-heads.jpg)

![Hands and feet: bench-02, bench-03, the hands-and-feet control, bench-06; same scale](benchmark/controls-hands-feet.jpg)

## Across Blender versions

bench-03 built with Blender 4.5.17 passes C1 and C4 with the same measurements, and its bind-pose GLB is identical to
the 5.0.1 build. Its geometry hash differs (`d4d9d5e9155e8fba`) because 4 of 40,140 P0 coordinates, which differ by
float32 rounding (≤ 1.5 × 10⁻⁸ m), cross a 0.01 mm rounding step
([GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md#fingerprints)). Only bench-03 was compared.
