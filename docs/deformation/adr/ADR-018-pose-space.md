# ADR-018. Pose-space correctives (RBF) as an experimental, smooth approximation

**Status.** Experimental. Implemented and measured; not in the default corrective stack.

## Problem

The solver correctives ([ADR-017](ADR-017-solver-correctives.md)) are computed per pose and are not guaranteed to be
continuous between poses. A renderer would also prefer evaluating a compact model over running a contact solver per
frame. The brief asks for radial-basis-function pose-space deformation where appropriate, per region, versioned,
with activation diagnostics and out-of-range detection.

## Alternatives

1. **No PSD**: keep the solvers only.
2. **PSD from sculpted shapes**: no shapes are available (ADR-017).
3. **PSD trained on the solvers' output** at sampled poses: the solvers are the teacher; a Gaussian RBF per region
   interpolates the bind-space correction from joint-rotation features.

## Decision

Alternative 3, as the corrective `pose-space` 1.0.0 (`correctives/pose-space.ts`, `rbf.ts`), opt-in only
(`--psd <model.json>`):

- Features: the log of each driver bone's basis rotation (hips: both thighs; each shoulder: its upper arm).
- Training poses: a procedural grid of hip flexion × abduction and arm down × swing angles
  (`trainingGrid`, `experiments.ts`); the six C10 poses are never training poses, so C10 measures the model on poses
  it has not seen.
- Values: the teacher's correction in bind space (Rᵀ·(corrected − skinned)), per region vertex set.
- Out of range: a pose farther from every training centre than the model's radius × `rangeFactor` is reported in
  `outOfRange`; the model still evaluates (fading to zero).

## Reasons

- Smooth by construction in the features; cheap to evaluate; region-local.
- Trained from procedural poses with procedural teachers: no external data.

## Evidence

[POSE_SPACE.md](../POSE_SPACE.md), `docs/deformation/benchmarks/pose-space.json` (e2e-02) and `pose-space-e2e-01.json`;
continuity in [TEMPORAL.md](../TEMPORAL.md) §4 and `temporal-pose-space.json`:

- 58 training poses per body; the teacher costs 1,072 ms (e2e-02) and 1,360 ms (e2e-01) per training pose.
- C10 on the six held-out poses (mirror, of 24): plain DQS 20, teacher 24, pose-space alone 22 on e2e-02; 18, 24 and
  20 on e2e-01.
- Distance from the teacher over the region vertices: largest 6.7–16.7 mm, rms 0.4–2.3 mm per pose.
- Evaluation 4–21 ms per pose. The right arm in `reach` and `overhead` is detected as out of range (1.03–2.20 against
  0.6), and the correction fades there.
- On interpolated sequences (e2e-02) the correction changes by at most 3.34 mm per frame, against 21.98 mm for the
  solvers, while reaching 21.82 mm in `sit` (24.74 mm for the solvers). Repeatable in all four sequences.
- Refused on another body: a run of the e2e-02 model on e2e-01 stopped with "trained on another body shape".

## Limitations

- On held-out C10 poses it does not reproduce the teacher well enough to replace it (see POSE_SPACE.md); it is not
  selected for the default stack.
- One model per body; regions and drivers are fixed lists. There is no hand region, so finger contacts are not
  corrected by it (the largest correction in `bind→P0` is 10.13 mm against the solvers' 18.05 mm).
- Continuity is measured per frame only; no sub-step probe was run on it.
- Measured on two bodies.

## Consequences

The default stack stays the solver correctives. Because the solvers fail temporal continuity
([TEMPORAL.md](../TEMPORAL.md)), a pose-space model is one of the measured options for Part IV, at a cost of 2 C10
checks on e2e-02 and 4 on e2e-01 against the default stack (it gains 2 over plain DQS on each). A future renderer integration (Part VI) can revisit it with denser training,
a hand region or per-region feature selection.
