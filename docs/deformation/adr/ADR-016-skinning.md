# ADR-016. Skinning: dual quaternion as the corrective base, no production change

**Status.** Accepted for the deformation engine only (experimental base for its correctives). No production
skinning changes: the Blender generator keeps `use_deform_preserve_volume = True`; Three.js keeps linear blend
skinning by default (`DEFAULT_SKINNING_MODE = 'linear'`, `src/engines/character/runtime/dq-skinning.ts`); DQS is not enabled
globally anywhere.

## Problem

Correctives are authored against one skinning result. The brief asks for a benchmark of linear blend skinning (LBS),
dual quaternion skinning (DQS), a hybrid and a per-region choice, forbids switching DQS on globally or changing the
production default without the owner's approval, and lets Part III choose the experimental approach for correctives.

## Alternatives

| variant | what it is |
| --- | --- |
| `linear` | LBS over all weights (Blender normalises un-normalised weights at evaluation; the engine does too) |
| `dual-quaternion` | DQS over all weights, as Blender's preserve-volume option; scale and shear in a first, linear phase |
| `hybrid-0.5` | per-vertex blend 0.5·LBS + 0.5·DQS |
| `hybrid-by-part` | DQS everywhere, LBS on hands and feet |

## Decision

The engine's default skinning is `dual-quaternion`, because it is what the C10 measure and Cycles already use for
generated bodies. Correctives are computed on top of it. `linear` and `hybrid` remain selectable for experiments
(`--skinning`). No production path changes.

## Reasons and evidence

[SKINNING_BENCHMARK.md](../SKINNING_BENCHMARK.md), `docs/deformation/benchmarks/skinning.json`: on the three e2e
bodies, DQS is the best skinning-only variant on C10 and is exact against Blender's own deformation (0.00 mm; with
`SKINNING_VERSION` 1.0.0, see the amendment below),
LBS loses three C10 checks per body and deviates from Blender's result by 35–69 mm, the 0.5 hybrid scores between
LBS and DQS (15, 18, 15 of 24 against DQS's 18, 20, 18), and the per-part hybrid equals DQS on C10 while moving hands
and feet 3–5 mm away from what Blender renders. Correctives on LBS do not recover what correctives on DQS reach (22,
22, 21 against 24, 24, 24). Per-joint volume: LBS collapses the raised shoulder by about 63 % and the flexed hip by
10–22 %; DQS halves the shoulder loss (35–43 %, still the largest joint defect) and keeps the hip within ±10 %.

## Limitations

- The benchmark judges C10 and the difference from Blender; it does not measure renderer appearance in Three.js,
  which draws LBS by default. Corrected positions computed on DQS would be wrong for an LBS renderer by the
  skinning difference above; any renderer integration (Part VI) must use the same skinning the corrections were
  computed for.
- Candy-wrapper and bulging artefacts of DQS at the elbow and wrist are not part of C10 and were not measured.

## Consequences

- Correctives and their fingerprints record the skinning mode and version (`SKINNING_VERSION`); changing it
  invalidates every stored result.
- The owner's decision on production skinning (Part I ADR-004 point 2) is still open; this ADR does not make it, and
  no approval for a production change was requested or given in Part III. The recommendation is DQS as the corrective
  base, with any renderer that draws corrected positions using the same skinning.

## Amendment: skinning 2.0.0 (Stage III Part VI, global stage 4)

The skinning functions (`src/engines/deformation/skinning.ts` and the rotation helpers of `math.ts`) are written again
from the published method, independent of any other implementation. `SKINNING_VERSION` 2.0.0, engine 0.5.0, contract
2.0.0. The decision above does not change: DQS stays the corrective base, and no production path calls the engine.

**What the functions implement.**

- Linear blend skinning: v' = Σ wᵢ Dᵢ v over the normalised weights.
- Dual quaternion skinning: Kavan, Collins, Žára, O'Sullivan, "Geometric Skinning with Approximate Dual Quaternion
  Blending", ACM Transactions on Graphics 27(4), 2008: blend by equation 11, signs by section 4.1, scale and shear in a
  first, linear phase by section 4.2.
- The rotation of a bone is the one nearest to its deform matrix (the polar decomposition), found as the eigenvector of
  a symmetric 4×4 matrix (Horn 1987; Bar-Itzhack 2000).
- Every bone matrix is split as D = M · E: E holds everything beyond a rotation and a translation, float32 noise
  included, about the bone's own joint; M is the rigid motion that is blended. A vertex with one influence lands where D
  puts it.
- The signs are taken against the influence with the largest weight (of equals, the bone with the lowest index), so the
  order of the weight slots does not matter.
- The inverse of a bone matrix is computed from the cross products of its rows and accepts affine matrices only.

**Measured distance from Blender's positions.** All 16 rig exports, the generated and the reference body, six poses each
(192 poses, 2,568,960 vertex positions): the largest difference of one coordinate, in mm. The third column is Blender's
own dual quaternion result against its own linear result on vertices with one influence, where both should give the same
position.

| rig export | engine DQS to Blender DQS (1.0.0 before) | Blender DQS to Blender LBS, one influence | engine LBS to Blender LBS |
| --- | --- | --- | --- |
| bench-01-athletic-tall | 0.0078 (0.0081) | 0.0072 | 0.0005 |
| bench-02-petite-slim | 0.0007 (0.0006) | 0.0007 | 0.0004 |
| bench-03-average-intermediate | 0.0020 (0.0007) | 0.0017 | 0.0004 |
| bench-04-heavy | 0.0021 (0.0007) | 0.0018 | 0.0005 |
| bench-05-muscular-female | 0.0011 (0.0007) | 0.0010 | 0.0004 |
| bench-06-tall-lean-asymmetric | 0.0013 (0.0007) | 0.0012 | 0.0005 |
| bench-07-senior-small-head | 0.0032 (0.0007) | 0.0030 | 0.0005 |
| ctrl-face-broad-strong | 0.0023 (0.0009) | 0.0023 | 0.0004 |
| ctrl-face-long-narrow | 0.0025 (0.0008) | 0.0023 | 0.0004 |
| ctrl-hands-feet-large | 0.0020 (0.0007) | 0.0018 | 0.0004 |
| e2e-01-standard, e2e-01-standard-field | 0.0049 (0.0009) | 0.0046 | 0.0004 |
| e2e-02-tall-heavy | **0.0227** (0.0010) | 0.0226 | 0.0006 |
| e2e-03-senior-petite | 0.0021 (0.0006) | 0.0018 | 0.0004 |
| testbed-operator-athletic | 0.0031 (0.0008) | 0.0030 | 0.0005 |
| testbed-security-heavy | **0.0121** (0.0009) | 0.0121 | 0.0005 |

- 14 of the 16 exports are within the 0.01 mm that `tests/deformation-c10.test.ts` holds on the export it reads
  (bench-01-athletic-tall). e2e-02-tall-heavy and testbed-security-heavy are not, in all 12 of their poses, at up to
  3,850 and 1,992 vertices of a pose.
- The distance is almost all in the data compared with: on no export is it more than 0.0006 mm above what Blender's two
  results differ by on vertices with one influence. On those vertices the engine's DQS is within 0.0004 mm of Blender's
  linear result on every export.
- Against 1.0.0 the DQS positions move by at most 0.0226 mm, the per-vertex rotations by at most 2.1e-5 rad, and the
  linear positions not at all (below 1e-9 mm).

**Consequences measured.**

- **C10, mirror, 16 exports × 6 poses × 4 checks.** No check changes: DQS alone 326 of 384, the default stack 379,
  `tension-relax` 2.0.0 with `skin-contact` 3.0.0 337 and with 2.1.0 379, LBS 288 and the 0.5 hybrid 292, with skinning
  1.0.0 and 2.0.0 alike. On nine of the exports the stacks S4 (214 of 216) and S4n1 (213) and the default stack with
  `joint-volume` (211) do not change either. The largest difference of a corrected position in all of these is 0.0246 mm.
  The 1.0.0 correctives, which decide yes or no, move by up to 4.3 mm on two exports, again without a changed check.
  Blender was not run again: its recorded C10 rows are from 1.0.0's positions.
- **C5, the Part II gate.** 89 of 91 instead of 90 of 91: e2e-03 `reach` collar is at its value without correction again
  ([PART2_INTEGRATION.md](../PART2_INTEGRATION.md), "Skinning 2.0.0").
- **H1, default stack, four of the recorded steps** ([TEMPORAL.md](../TEMPORAL.md) §10.6). The verdicts and the criteria
  that fail are the same: e2e-01 f26 FAIL (continuity, relativeGain), e2e-01 f27 PASS, e2e-02 f27 FAIL (pathOverNet,
  subStepRatio, relativeGain), e2e-03 f25 FAIL (continuity, relativeGain). Relative gain 1.4287 (1.4441 with 1.0.0),
  0.8653 (0.8651), 4.4169 (4.1788), 1.9682 (1.9677).
- The other recorded figures (the remaining H1 steps, temporal tracks, joint volume, pose space, timing) were measured
  with 1.0.0 and are kept as they were recorded.

**Tests.** `tests/deformation-skinning.test.ts`: the promises in the header of `skinning.ts` one by one, against slow
reference versions of the published formulas, and the table above on every rig export that exists.
