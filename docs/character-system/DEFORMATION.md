# Deformation in poses (C10) and the shoulder skin

Internal Stage 2 Part II (global stage 3). Generator `mh-skeletal@1.2.0`
(`src/engines/character/generation/blender/body_gen.py`), judged by `c10Checks` in
`src/engines/character/system/generation.ts`.

> **Part III.** Generator 1.3.0 changed the results below for four bodies; the current numbers and causes are in
> [C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md). Topology, UV and skinning readiness are in
> [TOPOLOGY_UV_DEFORMATION_READINESS.md](TOPOLOGY_UV_DEFORMATION_READINESS.md). This page is the Part II baseline.

C10 checks that a generated body still deforms correctly when the rig poses it. The proportioning (segment lengths,
widths, asymmetry) changes where the skin sits relative to the bones. If the generator broke the skinning, it would
show up as folds, collapsed or stretched edges, or the surface cutting through itself in poses that the bind pose
never shows.

## What is measured

The rig is posed in six reference poses, built from the same rig controls as the acting library:

| Pose | What it does |
|---|---|
| `P0` | the calibration reference pose (arms straight down; `identity_asset.reference_pose`) |
| `stand` | relaxed standing: arms lowered about 75° from the bind pose, slight elbow bend, relaxed fingers |
| `walk` | mid-stride: one hip flexed 25°, the other extended 15°, the trailing knee bent 30°, opposite arm swing |
| `sit` | hips flexed 90°, knees 90°, arms resting |
| `reach` | one arm raised forward to shoulder height, elbow nearly straight |
| `overhead` | both arms raised above the head |

For each pose the following is recorded:

- **edge stretch**: posed edge length divided by bind length, as minimum and maximum, and the six worst edges with their dominant bones;
- **folded faces**: faces whose normal turned more than 90° away from the bind normal rotated by its dominant bone, so the surface has folded over;
- **new self-intersections**: triangle pairs that intersect in the pose but not in the bind pose, with the bones where they are;
- **per region**: the same three measures for the shoulders, hips, hands and the rest of the body.

## How it is judged

The judgement is relative to the base asset. The MakeHuman base mesh and its published weights already deform badly
in some places. For example, the curled fingers of a relaxed hand pass through each other, and the crotch stretches
in a deep sit. So C10 compares the generated body with the **reference body**: the same shaped base (macro and
surface targets, the same skin weights), unproportioned, in the same pose.

A pose passes when all of the following hold:

- the folded faces are ≤ the reference's;
- the new intersections are ≤ the reference's;
- the edge minimum is ≥ the reference's × 0.85;
- the edge maximum is ≤ the reference's × 1.15 (`DEFORMATION_TOLERANCE`).

C10 is reported by `character generate` and exits non-zero on a failure. A production does not refuse a body for a
C10 failure, but it does refuse a C1 or C4 failure (`src/pipeline/generated-bodies.ts`). The reason: the reference
already fails in these poses in absolute terms, so a C10 failure says "worse than the base asset" rather than
"broken". The figures below show how much worse.

## The shoulder skin (fixed in 1.2.0)

The P0 armpit artefact from Part II, step 4, came from the published weights. They change from upper arm to trunk
over a band only one or two edges wide. Lowering the arm from the bind pose collapsed that band, and the surface
folded through itself. 1.2.0 smooths the skin weights in the shoulder zone over the surface (`SKIN_SMOOTHING`: 20
iterations, α 0.5, at most four influences):

- The zone is the shoulder bones plus spine01–03 and the breast.
- Only vertices that carry a shoulder weight and whose dominant bone is in that zone change.
- Every other vertex keeps the published weights exactly.

The solve, the reference body and the generated body all use the same skin.

Measured on bench-01, shoulders region, before and after:

| Pose | Minimum edge ratio | Folded faces | New self-intersections |
|---|---|---|---|
| P0 | 0.13 → 0.24 | 8 → 0 | 28 → 0 |
| stand | 0.09 → 0.39 | — | — |
| walk | 0.27 → 0.43 | — | — |
| overhead | — | 12 → 8 | — |

The P0 net new pairs went from 26 to 0. A first version truncated every vertex to four influences and let the zone
grow freely. That made the hips and hands worse. It was replaced by the fixed-boundary version above.

## Results (generator 1.2.0, Blender 5.0.1, 2026-12-06)

Each body was generated twice (`--repeat`), and both runs gave identical geometry hashes.

| Body | C10 | Failures: generated (reference) |
|---|---|---|
| bench-01 | FAIL | sit: folded 17 (11), new intersections 310 (306) |
| bench-02 | FAIL | P0 new intersections 1808 (1488); stand 337 (295); sit folded 13 (11), new 351 (349) |
| bench-03 | FAIL | new intersections in stand 291 (279), sit 367 (355), reach 235 (229), overhead 235 (229) |
| bench-04 | FAIL | edge max P0 4.66 (3.23), walk 8.19 (3.96), sit 12.41 (6.73); sit edge min 0.060 (0.101) |
| bench-05 | FAIL | sit folded 13 (11) |
| bench-06 | FAIL | sit folded 10 (8), reach folded 2 (0) |
| ctrl-face-broad-strong | FAIL | new intersections in stand 303 (279), sit 381 (355), reach 241 (229), overhead 241 (229) |
| ctrl-face-long-narrow | PASS | — |
| ctrl-hands-feet-large | FAIL | new intersections in stand 423 (411), sit 499 (487), reach 362 (356), overhead 362 (356); sit folded 11 (9) |

Reading the failures:

- **New intersections a few percent above the reference** (bench-03, the two controls, bench-02 stand). These are
  where the upper arm meets the torso in the arms-down poses, plus the fingers. A body with broader shoulders,
  larger hands or a wider face has more surface in contact. They are counted honestly; C10 has no contact zone that
  would excuse them.
- **Sit**, every body. The base asset's crotch and seat are its weakest area: the reference itself stretches edges
  up to 7–8× and folds 8–35 faces. Proportioning adds a few folds.
- **bench-04 (heavy, age 55)**. The largest real differences: a heavy body with short legs stretches the seat and
  inner thigh in walk and sit to about twice the reference.
- **Absolute limits that are also in the reference**:
  - the relaxed hand's fingers intersect each other (about 220–270 pairs);
  - the overhead pose folds about 8 faces at the shoulder;
  - the deep sit stretches the crotch.

  These need better weights or corrective shapes for the base asset, which is outside the generator (PART2_KNOWN_LIMITATIONS.md).

A displacement-smoothing variant was tried, and rejected because it made the results worse. It averaged the
proportioning displacement over the surface. bench-04's crotch edges stayed at 0.42, and bench-06 gained 76 new body
pairs and up to 224 eye-to-lid pairs. The generator does not use it.
