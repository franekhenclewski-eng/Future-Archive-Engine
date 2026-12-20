# Pose-space corrective experiment (Stage III Part III)

Stage III Part III is work inside global stage 4.

Can a pose-space deformation (PSD) model, interpolated by Gaussian radial basis functions, replace the solver
correctives? It would be smooth in the pose and cheap to evaluate. This page measures the corrective `pose-space`
1.0.0, trained on the solvers' own output, on the six C10 poses it never saw. The decision is in
[ADR-018](adr/ADR-018-pose-space.md); the corrective itself, its model file and its guards are in
[CORRECTIVES.md](CORRECTIVES.md).

- Command: `npm run deformation -- psd e2e-02-tall-heavy --write docs/deformation/benchmarks/pose-space.json`, and the
  same for `e2e-01-standard` (`docs/deformation/benchmarks/pose-space-e2e-01.json`, written to a scratch path by the
  same command and copied unchanged).
- Code: `psdExperiment()` and `trainingGrid()` in `src/engines/deformation/experiments.ts`; `trainPoseSpace()` and
  `evaluatePoseSpace()` in `src/engines/deformation/correctives/pose-space.ts`; RBF in
  `src/engines/deformation/rbf.ts`.
- The trained model is written to `output/_deformation/<id>/pose-space.json` (about 2 MB) and can be used with
  `run --psd <file>`. `output/` does not survive the container.

## Set-up

| item | value |
| --- | --- |
| teacher | the default stack, `tension-relax` 1.0.0 then `skin-contact` 1.0.0, on DQS |
| regions and drivers | `hips`: `upperleg01.L` and `upperleg01.R`; `shoulder.L`: `upperarm01.L`; `shoulder.R`: `upperarm01.R` |
| features | the log of each driver's local rotation (3 numbers per driver) |
| region vertices | the vertices the teacher moved in that region's training poses, limited to the region's body parts (`hips`: pelvis and legs; each shoulder: its arm and its half of the torso) |
| training poses | 58, procedural: both legs flexed 0–110° × abducted −8–15°, each leg alone flexed 30–90°, each arm lowered 0–55° × swung −20–50°; plus the bind pose (zero correction) in every region |
| held out | the six C10 poses: never used for training |
| kernel | φ(r) = exp(−(r / 0.6)²), ridge λ = 1e-6, out of range beyond 0.6 (radius × `rangeFactor` 1) |

## Results on the held-out C10 poses

C10 checks passed (mirror, production rule, of 24): plain DQS, the teacher (default stack), and the pose-space model
alone in place of the teacher.

| body | regions (vertices / samples) | plain DQS | teacher | pose-space | teacher time per training pose |
| --- | --- | --- | --- | --- | --- |
| e2e-01 | hips 507 / 21, shoulder.L 626 / 20, shoulder.R 622 / 20 | 18 | 24 | 20 | 1,360 ms |
| e2e-02 | hips 596 / 21, shoulder.L 440 / 20, shoulder.R 490 / 20 | 20 | 24 | 22 | 1,072 ms |

Per pose, distance of the model's positions from the teacher's over the model's region vertices, C10 checks of the
pose (plain / teacher / pose-space), evaluation time, and the regions out of range:

| body, pose | max error | rms error | C10 checks | evaluation | out of range (distance) |
| --- | --- | --- | --- | --- | --- |
| e2e-01 P0 | 12.17 mm | 0.99 mm | 4 / 4 / 4 | 9.3 ms | — |
| e2e-01 stand | 6.69 mm | 0.54 mm | 3 / 4 / 3 | 9.7 ms | — |
| e2e-01 walk | 7.34 mm | 0.67 mm | 3 / 4 / 3 | 6.1 ms | — |
| e2e-01 sit | 6.69 mm | 0.99 mm | 2 / 4 / 4 | 4.6 ms | — |
| e2e-01 reach | 6.69 mm | 0.38 mm | 3 / 4 / 3 | 4.1 ms | shoulder.R (1.03) |
| e2e-01 overhead | 6.69 mm | 0.38 mm | 3 / 4 / 3 | 4.4 ms | shoulder.R (2.20) |
| e2e-02 P0 | 10.13 mm | 1.34 mm | 3 / 4 / 4 | 6.8 ms | — |
| e2e-02 stand | 6.75 mm | 0.96 mm | 4 / 4 / 4 | 21.2 ms | — |
| e2e-02 walk | 9.66 mm | 0.90 mm | 3 / 4 / 3 | 4.2 ms | — |
| e2e-02 sit | 16.72 mm | 2.27 mm | 2 / 4 / 3 | 3.9 ms | — |
| e2e-02 reach | 6.75 mm | 0.69 mm | 4 / 4 / 4 | 9.8 ms | shoulder.R (1.06) |
| e2e-02 overhead | 6.75 mm | 0.69 mm | 4 / 4 / 4 | 3.9 ms | shoulder.R (2.16) |

Reading the table:

- **The model recovers part of what the teacher fixes, not all of it.** It gains 2 checks on each body (e2e-01 18 →
  20, e2e-02 20 → 22) where the teacher gains 6 and 4. It fixes `sit` on e2e-01 completely and `P0` on e2e-02, and
  misses checks in `stand`, `walk`, `reach` and `overhead` on e2e-01 and `walk` and `sit` on e2e-02.
- **The errors are centimetre-scale at the worst vertex.** The rms error is 0.4–2.3 mm, but the largest is 6.7–16.7
  mm; `sit` on the heavy body is the worst (16.72 mm), where the teacher's contact correction is largest.
- **The same largest error repeats across poses.** 6.69 mm (e2e-01) and 6.75 mm (e2e-02) appear in every pose whose
  left arm is at the same feature distance from the training samples (0.057 and 0.093). That places this error in the
  `shoulder.L` region and shows it does not depend on the rest of the pose. The model reads only the upper-arm and
  thigh rotations, so a correction that depends on other bones (forearm, hand, spine) cannot be represented; that is
  a reading of the driver list, not a traced cause.
- **Out-of-range detection works as designed on these poses.** The right arm in `reach` and `overhead` lies outside
  the training grid (distance 1.03–2.20 against a range of 0.6); the model reports it in `outOfRange` and fades to
  zero there (activation 0.05 and 0). No other pose is flagged. Those two poses pass all four checks on e2e-02 anyway,
  because the teacher's correction there is not needed by C10 on that body.
- **It is fast.** Evaluation takes 4–21 ms per pose for the three regions, against 1.1–1.4 s per training pose for the
  teacher and 2.2–7.0 s per pose for the default solver stack on e2e-02 ([PERFORMANCE.md](PERFORMANCE.md)).
- **It is smooth.** On the same interpolated sequences as the solvers, the model alone changes its correction by at
  most 3.34 mm per frame against 21.98 mm for the solvers ([TEMPORAL.md](TEMPORAL.md)).

## Decision

Not selected for the default stack. The solvers stay the default because they pass every C10 check on the three e2e
bodies and the model does not. The model is kept as an experimental, opt-in corrective (`run --psd <model.json>`),
because it is the only corrective in the engine that is continuous in the pose and cheap enough for animation.

## Limitations

- One model per body: a model is refused on another body (topology or bind hash, [MORPHOLOGY.md](MORPHOLOGY.md)), so
  every generated character needs its own training run (58 teacher evaluations, about 1–1.5 minutes here).
- Regions and drivers are fixed lists (`PSD_DRIVERS`); no knee, elbow, spine, hand or finger region. The teacher
  fixes finger contacts in every pose; the model never sees them.
- The grid is coarse (20–21 samples per region) and drives each region by one or two bones; denser grids, more
  drivers or per-region feature selection were not tried.
- No guard: the model's output is not checked for folds or edge ratios (the solvers' guards do not apply to it).
- Two bodies measured. Whether the model generalises to poses between the grid points was measured only through the
  six C10 poses and the temporal sequences.
