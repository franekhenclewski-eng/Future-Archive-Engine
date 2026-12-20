# C10 diagnosis and result (Stage III Part III)

Stage III Part III is work inside global stage 4.

C10 is the generator's deformation gate: six poses, four checks per pose, each the generated body against its own
unproportioned reference body. Part III did not change the measure, the rule, the thresholds, the poses, the reference
bodies or the stored results. How C10 is measured is in [AUDIT.md](AUDIT.md) section 3. This page traces every
failure to a cause, names the corrective that addresses it, and gives the result with what it does and does not show.

- Rule: `c10Checks()` in `src/engines/character/system/generation.ts`, unchanged: `foldedFaces` and
  `newIntersections` generated ≤ reference; `edgeMin` generated ≥ reference × 0.85; `edgeMax` generated ≤ reference ×
  1.15.
- Authoritative measure: Blender 5.0.1, `body_gen.deformation` (dual quaternion skinning, "preserve volume"), run by
  `npm run deformation -- measure <id>` on the engine's positions.
- Mirror: `src/engines/deformation/c10-mirror.ts`, a TypeScript copy of the same measure for iteration on all 16 rig
  exports. It is not the gate ([ADR-019](adr/ADR-019-c10-methodology.md)).
- Data: `docs/deformation/benchmarks/c10.json` (Blender checks per e2e body, the engine's per-pose diagnostics, and the
  mirror rows for 16 bodies).

## 1. Reproduction

The original failures were reproduced before any code changed.

| body | stored `result.json` (generator 1.5.0) | Blender re-measure of the same stored bodies |
| --- | --- | --- |
| e2e-01 | 18/24 | 18/24, every measure equal |
| e2e-02 | 20/24 | 20/24, every measure equal |
| e2e-03 | 18/24 | 18/24, every measure equal |

`measure` rebuilds each body from its rig export in Blender, runs `body_gen.deformation` on Blender's own skinning
and compares the result with the stored `result.json` measure by measure: "Blender re-measure equals result.json —
generated true, reference true" for all three bodies. (An earlier build compared the JSON text and printed `false`
because `body_gen` writes the poses in another key order; the comparison is now structural, `isDeepStrictEqual`.)

The mirror reproduces Blender's counts to within one intersecting pair where float32 and float64 disagree on a
touching pair (e2e-03 `P0` reference: 560 in the mirror, 559 in Blender), and its edge ratios to 1e-4.

## 2. Each failure and its cause

Every bone's deform rotation is the same in the generated and the reference rig in every C10 pose (within 0.0003°,
[AUDIT.md](AUDIT.md) section 3). The failures come from different geometry under the same skin and the same rotations.
The intersecting pairs below are attributed to the dominant bone of each triangle's face, and the extreme edges are
located, with `npm run deformation -- diagnose <id>` (mirror).

### e2e-01 (6 failing checks)

| check | generated (reference) | excess, by bone pair | cause |
| --- | --- | --- | --- |
| `stand.newIntersections` | 271 (265) | upperarm02 / spine01: +3 per side | upper arm into the ribcage at the armpit |
| `walk.newIntersections` | 267 (265) | upperarm02.L / spine01: +2 | the same, left arm swung back |
| `sit.newIntersections` | 335 (325) | spine05 / spine05: +4; upperarm02 / spine01: +3 per side | crotch skin against itself under hip flexion; armpit |
| `sit.foldedFaces` | 11 (9) | spine05: 6 against 4 | crotch faces collapse under hip flexion |
| `reach.newIntersections` | 223 (220) | upperarm02.L / spine01: +3 | armpit of the hanging left arm |
| `overhead.newIntersections` | 221 (218) | upperarm02.L / spine01: +3 | the same |

### e2e-02 (4 failing checks)

| check | generated (reference) | the extreme edge | cause |
| --- | --- | --- | --- |
| `P0.edgeMax` | 3.7069 (3.0671) | seat, spine05/spine05: bind 3.02 mm, posed 11.20 mm (reference 3.76 mm, 11.54 mm) | the posed seat gap is set by the bones; proportioning made the edge's bind length 20 % shorter, so the ratio is higher |
| `walk.edgeMax` | 5.2566 (4.2540) | the same edge: posed 15.88 mm (reference 16.00 mm) | the same |
| `sit.edgeMax` | 10.71 (8.35) | seat, spine05/spine05: bind 2.79 mm, posed 29.84 mm (reference 3.53 mm, 29.50 mm) | the same |
| `sit.edgeMin` | 0.1277 (0.1696) | front-of-hip crease, upperleg01: 23.38 mm → 2.98 mm (reference 23.41 → 4.04 mm) | the hip-flexion crease crushed harder on the heavy body |

In the three `edgeMax` failures the posed edge is within 3 % of the reference's posed length: the ratio to the
body's own bind length fails, not the posed shape. They are still real strain on very short seat edges, and the
relaxation spreads it.

### e2e-03 (6 failing checks)

| check | generated (reference) | excess, by bone pair | cause |
| --- | --- | --- | --- |
| `P0.newIntersections` | 666 (559) | upperarm02 / spine02: +53 per side | upper arm into the ribcage at the armpit, both arms |
| `stand.newIntersections` | 386 (260) | upperarm02 / spine02: +42 per side; finger5-2.R / upperleg01.R +28, finger5-3.R / upperleg01.R +14 | armpit; the right little finger into the right thigh (contrapposto lowers the right hand onto a wider thigh) |
| `walk.newIntersections` | 336 (260) | upperarm02 / spine02: +40 R, +31 L; upperarm02.L / spine01 +5 | armpit |
| `sit.newIntersections` | 404 (302) | upperarm02 / spine02: +42 per side; spine05 / upperleg01: +6 per side; spine05 / spine05: +6 | armpit; thigh into the pelvis; crotch against itself |
| `reach.newIntersections` | 259 (217) | upperarm02.L / spine02: +42 | armpit of the hanging left arm |
| `overhead.newIntersections` | 257 (215) | upperarm02.L / spine02: +42 | the same |

### The causes

| cause | failures | what addresses it |
| --- | --- | --- |
| **rigid interpenetration**: skinning moves each part rigidly and knows nothing of its neighbour (armpit, hand on thigh, thigh into pelvis, crotch against itself) | 12 `newIntersections` | `skin-contact` |
| **strain concentrated on short seat edges**: posed gap set by the bones, bind length shortened by proportioning | 3 `edgeMax` | `tension-relax` |
| **crushed hip-flexion crease** | 1 `edgeMin` | `tension-relax` |
| **collapsed crotch faces** in `sit` | 1 `foldedFaces` | both |

The finger-on-finger pairs inside each hand dominate every count (e2e-01 `stand`: 265 of 271), but before correction
generated and reference have the same number in every pose of all three bodies (for example 265 = 265 in `stand`), so
they are not the cause of any failure.

## 3. Result

### Authoritative: Blender, three e2e bodies

Default stack (`tension-relax` then `skin-contact`, dual quaternion base), measured by the unchanged
`body_gen.deformation` in Blender 5.0.1.

| body | before | after | checks fixed (before → after, reference) |
| --- | --- | --- | --- |
| e2e-01 | 18/24 | 24/24 | `newIntersections` stand 271 → 168 (265), walk 267 → 168 (265), sit 335 → 174 (325), reach 223 → 164 (220), overhead 221 → 162 (218); `sit.foldedFaces` 11 → 6 (9) |
| e2e-02 | 20/24 | 24/24 | `edgeMax` P0 3.7069 → 3.0151 (≤ 3.5272), walk 5.2566 → 4.2494 (≤ 4.8921), sit 10.71 → 6.3147 (≤ 9.6025); `sit.edgeMin` 0.1277 → 0.1661 (≥ 0.1442) |
| e2e-03 | 18/24 | 24/24 | `newIntersections` P0 666 → 524 (559), stand 386 → 199 (260), walk 336 → 199 (260), sit 404 → 213 (302), reach 259 → 173 (217), overhead 257 → 171 (215) |

No check that passed before fails after. The smallest margin is e2e-03 `P0`: 524 against 559.

### Which contacts were removed

New intersecting pairs by kind, mirror (`npm run deformation -- diagnose <id>` after a run; "arm/torso" includes the
clavicle and shoulder bones, "leg/pelvis/torso" is thigh, pelvis and crotch):

| body, pose | kind | reference | before | after |
| --- | --- | --- | --- | --- |
| e2e-01 stand | arm/torso | 0 | 6 | 0 |
| e2e-01 sit | arm/torso; leg/pelvis/torso | 0; 60 | 6; 64 | 0; 6 |
| e2e-02 sit | leg/pelvis/torso | 60 | 80 | 16 |
| e2e-03 P0 | arm/torso | 0 | 106 | 0 |
| e2e-03 stand | arm/torso; hand/leg | 0; 0 | 84; 42 | 0; 0 |
| e2e-03 sit | arm/torso; leg/pelvis/torso | 0; 42 | 84; 60 | 0; 14 |
| every pose of the three bodies | hand/hand (finger on finger) | 215–560 | 215–560 | 162–524 |

Every excess contact that caused a failure is gone (arm/torso and hand/leg to zero, thigh/pelvis/crotch to well
below the reference). The corrective also removes 6–37 % of the finger-on-finger pairs, which the uncorrected
reference keeps. **Most of the remaining margin in `newIntersections` comes from those finger pairs**: before
correction the generated and reference bodies had the same finger counts, so with fingers left alone the margin would
be the reference's own non-finger pairs (for example e2e-03 `P0`: the reference has no non-finger pairs, so the margin
would be zero in the mirror, 560 against 560, and could go either way by a pair in Blender). Finger pairs are a real defect of the base mesh in every pose, the corrective
treats them like any other contact (`ignoreWithin` is empty by default), and C10 counts them; but the reader should
know the margin's source.

### All 16 rig exports, mirror

| | before | after |
| --- | --- | --- |
| checks passed (16 × 24) | 326/384 | 382/384 |
| checks that passed before and fail after | | 0 |
| bodies at 24/24 | 2 | 14 |

The two remaining failures both failed before and the corrective leaves them unchanged:

- **bench-02 `walk.edgeMin` 0.1836 < 0.1865**: an armpit edge (upperarm02.L / spine01, bind 6.00 mm, posed 1.10 mm;
  reference 0.366) crushed by the left arm swung back. The relaxation acts on the hip and lower spine only. An
  experiment extending it to the shoulder bones (spine01/02, clavicle, shoulder01, upperarm01/02) left the edge at
  0.1836 and made `overhead.foldedFaces` fail on the same body, so the extension was not adopted.
- **bench-06 `reach.foldedFaces` 2 > 0**: one clavicle.R face and one spine01 face turn over at the right shoulder in
  `reach`. No corrective targets the shoulder.

The bench, ctrl and testbed characters were stored by generator 1.4.0. Their rig exports rebuild each body from its
stored request with the current generator code (1.5.0), so the geometry differs from the stored 1.4.0 body (the
export's `geometryHash` is not `geometryHashStored`) and the stored C10 values do not apply: for these 12 bodies the
mirror before/after is the only C10 measure, on the rebuilt bodies. The four e2e exports reproduce their stored 1.5.0
bodies exactly ([MORPHOLOGY.md](MORPHOLOGY.md)).

### C10 region measures

The four C10 regions (shoulders, hips, hands, other) are diagnostic only; `c10Checks` never reads them. Over 16 bodies
× 6 poses × 4 regions × 4 measures (1,536 region measures), the default stack improves 455, leaves 1,080 unchanged
(edge ratios within 2e-4) and makes **one** worse: e2e-02 `sit`, region "other", smallest edge ratio 0.3290 → 0.3195.
The edge is at the back of the right knee (lowerleg01.R), where the calf presses on the thigh; `skin-contact`
compresses it while separating the two surfaces. The contact guard holds each body part's range, and this edge's
part (the right leg) has a much smaller ratio at the hip crease (about 0.17), so the step is allowed. The whole-body
`edgeMin` is unaffected (0.1661). It is listed under `regionWorse` in `docs/deformation/benchmarks/c10.json`.

## 4. What this result is and is not

- C10 passes on the three e2e bodies with the engine's positions, measured by the gate's own code. The engine is
  opt-in: production skinning, the stored characters and their `result.json` are unchanged, so **the generator's own
  C10 verdict for those characters is unchanged** (18, 20 and 18 of 24). A production path that uses the engine's
  positions does not exist yet (Part VI).
- The reference bodies are uncorrected. Correcting them too would change what C10 compares against; it was not done.
- The thresholds were chosen on the e2e bodies and checked on 13 further bodies they were not tuned on, with the two
  failures above.
- C10 counts pairs and extreme ratios. It does not see area, depth or how a corrected surface looks; renders of the
  corrected bodies are in [SKINNING_BENCHMARK.md](SKINNING_BENCHMARK.md).

## 5. Part IV: the 2.0.0 correctives

Sections 1–4 are the Part III record and are unchanged. Part IV made `tension-relax` and `skin-contact` 2.0.0 the
validation default ([ADR-026](adr/ADR-026-continuous-correctives.md)) and re-ran both measures; the rule, thresholds,
poses, reference bodies and stored results are still unchanged.

| measure | DQS only | 1.0.0 (Part III) | 2.0.0 (Part IV) |
| --- | --- | --- | --- |
| Blender, three e2e bodies (of 72) | 56 | 72 | **71** |
| mirror, 16 rig exports (of 384) | 326 | 382 | 379 |

The authoritative failure is e2e-03 `P0`: 560 new pairs against the reference's 559, all inside the hands. 2.0.0
leaves pairs inside one hand to skinning (for temporal continuity, [TEMPORAL.md](TEMPORAL.md) §8.5), so the margin
became the one §3 above warned about ("could go either way by a pair in Blender"), and it went the wrong way. The
mirror, which counts that reference as 560, reports a pass: for this check the mirror is not a substitute for Blender.
Per-body numbers, the three mirror losses and the zero margins are in [TEMPORAL.md](TEMPORAL.md) §8.5; data:
`benchmarks/c10-part4.json`.
