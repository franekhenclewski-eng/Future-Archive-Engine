# Temporal stability of the corrections (Stage III Part III)

Does the deformation engine's correction change smoothly when the pose changes smoothly, and is it repeatable? The
brief (§8) asks for foundations only: no unexpected corrective activation jumps, no discontinuous interpolation, no
unexplained geometry jumps caused by the engine, stable and reproducible output, explicit state and reset semantics,
and interfaces for Part IV. It does not ask for temporal animation or for a fix of Part II's quasi-static
frame-to-frame limitation.

**Result.** Repeatability holds on one machine. Continuity does not: the default stack's correction jumps by up to
22 mm between two poses an eighth of a frame apart, at a vertex whose own skin moves 0.57 mm. The jumps are traced to
yes-or-no decisions inside both solvers. Acceptance criterion H1 is **FAIL**, H2 **PARTIAL**, H3 **PASS (one
machine)** ([PART3_ACCEPTANCE_CHECKLIST.md](PART3_ACCEPTANCE_CHECKLIST.md)). The fix is handed to Part IV (§6).

- Commands:
  - `npm run deformation -- temporal e2e-01-standard e2e-02-tall-heavy e2e-03-senior-petite --write docs/deformation/benchmarks/temporal.json`;
  - `npm run deformation -- jumps e2e-02-tall-heavy:bind:sit:22 e2e-01-standard:bind:P0:22 e2e-03-senior-petite:stand:walk:19 e2e-01-standard:bind:sit:24 e2e-03-senior-petite:bind:sit:23 --write docs/deformation/benchmarks/temporal-jumps.json`;
  - `npm run deformation -- temporal e2e-02-tall-heavy --psd output/_deformation/e2e-02-tall-heavy/pose-space.json --write docs/deformation/benchmarks/temporal-pose-space.json`
    (the model written by `psd e2e-02-tall-heavy`, [POSE_SPACE.md](POSE_SPACE.md)).
- Code: `temporalSequence()`, `jumpProbe()`, `interpolatePose()` and `seededRandom()` in
  `src/engines/deformation/experiments.ts`.
- Data: `temporal.json`, `temporal-jumps.json`, `temporal-pose-space.json` in `docs/deformation/benchmarks/`.

## 1. Method

**Sequences** (`temporalSequence()`, 24 frames each, per body):

| sequence | poses |
| --- | --- |
| `bind→sit` | the bind pose to the C10 `sit` pose: a slow transition into the pose with the largest correction |
| `bind→P0` | the bind pose to `P0` |
| `stand→walk` | the C10 `stand` pose to `walk` |
| `random(seed 1)` | through three keyframes, 12 frames between each; each keyframe is a blend of two C10 poses picked, with its blend weight, by a generator seeded with 1: (`sit`, `P0`, 0.527), (`walk`, `walk`, 0.281), (`sit`, `stand`, 0.426). Randomised but the same on every run and for every body |

Poses in between are interpolated per bone: local rotation by slerp, location linearly, then the armature matrices are
rebuilt (`interpolatePose()`). Every frame is skinned and deformed by the default stack (`tension-relax` 1.0.0, then
`skin-contact` 1.0.0, on DQS). Per frame step the record stores:

- `motionMm`: the largest skin motion of any vertex (skinned positions, this frame against the last);
- `correctionChangeMm`: the largest change of any vertex's correction (corrected − skinned);
- `maxCorrectionMm`: the largest correction in the frame.

The ratio `worstChangeToMotion` is the largest `correctionChangeMm / motionMm` over the steps. Every sixth frame
(frames 0, 6, 12, 18, 24) is deformed a second time and the two position hashes compared (`repeatable`).

**Why the frame-level ratio understates jumps.** Both maxima are taken over the whole body, usually at different
vertices: the largest motion is wherever the skin moves most (16.8–67.6 mm in the worst steps), the largest
correction change at a hip, a thigh, a calf or a hand (§3). A ratio below 1 therefore does not mean that any vertex's correction changes less than its own skin moves.
The jump probe measures that directly.

**Jump probe** (`jumpProbe()`): one frame step of a sequence (frame − 1 to frame, of 24) is split into 8 sub-steps.
Each sub-step pose is deformed with the stack and with each of its correctives alone. Per sub-step it records the
largest change of the correction, the vertex and its dominant bone, that vertex's own skin motion over the sub-step,
its correction before and after, and the full corrective diagnostics on both sides of the worst sub-step. A corrective
that is continuous in the pose has sub-step changes that shrink with the sub-step (about one eighth of the frame step
each); a switch shows as one sub-step much larger than the vertex's motion. The probed steps are the worst frame step
of five of the twelve sequences.

## 2. Sequences

All 12 sequences, default stack:

| body | sequence | largest correction change (mm per frame) | at frame | largest skin motion that step (mm) | worst change / motion | largest correction (mm) | repeatable |
| --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-01 | `bind→sit` | 18.05 | 24 | 26.35 | 0.685 | 22.17 | yes |
| e2e-01 | `bind→P0` | 14.10 | 22 | 23.33 | 0.604 | 14.25 | yes |
| e2e-01 | `stand→walk` | 3.80 | 6 | 20.26 | 0.187 | 10.35 | yes |
| e2e-01 | `random(seed 1)` | 12.37 | 3 | 61.53 | 0.201 | 14.35 | yes |
| e2e-02 | `bind→sit` | 21.98 | 22 | 29.30 | 0.750 | 24.74 | yes |
| e2e-02 | `bind→P0` | 17.88 | 22 | 28.21 | 0.634 | 18.05 | yes |
| e2e-02 | `stand→walk` | 1.65 | 19 | 22.33 | 0.074 | 10.43 | yes |
| e2e-02 | `random(seed 1)` | 13.55 | 2 | 67.58 | 0.200 | 16.40 | yes |
| e2e-03 | `bind→sit` | 13.56 | 23 | 22.51 | 0.602 | 14.63 | yes |
| e2e-03 | `bind→P0` | 8.49 | 22 | 19.02 | 0.446 | 8.49 | yes |
| e2e-03 | `stand→walk` | 11.31 | 19 | 16.76 | 0.674 | 15.81 | yes |
| e2e-03 | `random(seed 1)` | 19.68 | 24 | 54.90 | 0.358 | 25.59 | yes |

- The largest change of the correction in one frame step, 21.98 mm, is almost the whole correction (24.74 mm): the
  correction appears or disappears within one frame rather than growing over the transition.
- On e2e-03 `stand→walk` the largest correction in the frame goes 8.5 → 15.8 → 11.3 → 5.3 mm over frames 16–19 while
  the pose changes smoothly: a transient pop.
- For scale: Part II reported garment geometry jumps of about 16 mm between poses (its quasi-static fitting). The
  correction's own jumps are of the same size, so the engine would add to Part II's discontinuity, not hide it. The
  combined effect on garments over a sequence was not measured (the Part II gate is per pose,
  [PART2_INTEGRATION.md](PART2_INTEGRATION.md)).

## 3. Jump probes

Eight sub-steps per frame step; changes in millimetres. "Alone" is one corrective without the other.

| probe (frame step) | stack | `tension-relax` alone | `skin-contact` alone |
| --- | --- | --- | --- |
| e2e-02 `bind→sit` 21→22 | 7.27 6.83 8.62 4.13 3.32 7.33 8.07 **22.05** | 0.23 0.22 3.95 0.19 0.18 0.17 0.71 **22.18** | 7.27 6.05 5.28 4.13 3.96 7.33 8.07 7.12 |
| e2e-01 `bind→P0` 21→22 | 0.64 5.17 5.14 6.44 6.52 **15.93** 4.53 9.35 | 0.01 in every sub-step | identical to the stack |
| e2e-03 `stand→walk` 18→19 | 0.57 **6.61** 0.26 4.19 0.07 1.07 1.57 0.27 | 0.00 (inactive) | identical to the stack |
| e2e-01 `bind→sit` 23→24 | **18.04** 4.87 5.99 8.02 3.52 7.66 6.96 6.70 | **18.13** 0.13 0.13 0.13 0.14 0.13 0.13 0.13 | 6.10 4.87 10.02 9.65 3.52 7.66 6.96 **11.24** |
| e2e-03 `bind→sit` 22→23 | 5.56 2.37 3.67 7.00 5.56 5.13 **14.40** 5.20 | 0.25 0.25 1.10 0.26 0.26 0.26 1.70 0.27 | identical to the stack |

The largest sub-step of each probe, with the vertex's own motion and the decision that changed between its two
sides (from the corrective diagnostics in `temporal-jumps.json`):

| probe | corrective | vertex (dominant bone) | own skin motion | correction before → after | what changed |
| --- | --- | --- | --- | --- | --- |
| e2e-02 `bind→sit` | `tension-relax` | 10970 (`upperleg01.L`) | 0.57 mm | 0.00 → 22.18 mm | guard rounds 6 → 0: in the earlier pose the guard released the vertex, in the later one no edge broke the region's limits and the full mask applied |
| e2e-01 `bind→sit` | `tension-relax` | 4345 (`upperleg01.R`) | 0.51 mm | 18.15 → 0.02 mm | guard rounds 0 → 6: the reverse switch; the vertex's mask was halved almost to nothing (0.02 mm left), not released (a released vertex keeps exactly 0) |
| e2e-01 `bind→P0` | `skin-contact` | 9863 (`metacarpal1.L`) | 2.36 mm | 0.00 → 15.93 mm | finger pairs on both hands: pairs 342 → 274 before, 360 → 254 after; accepted steps 10 → 24, iterations 2 → 4 (a scratch probe of the same sub-step, not in the repository, counted 146 vertices changing by more than 1 mm) |
| e2e-03 `bind→sit` | `skin-contact` | 4659 (`lowerleg01.R`) | 2.55 mm | 0.00 → 14.40 mm | calf against thigh: pairs 313 → 184 before, 333 → 162 after; accepted steps 18 → 28, iterations 4 → 6 |
| e2e-03 `stand→walk` | `skin-contact` | 10941 (`upperleg01.L`) | 0.12 mm | 10.73 → 4.13 mm | the same accepted steps (14) and nearly the same pairs (348 / 344 before); the left hand–left thigh pairs 14 → 10: a different subset of clusters accepted |
| e2e-02 `bind→sit` | `skin-contact` | 9496 (`finger3-2.L`) | 3.04 mm | 8.29 → 0.23 mm | accepted steps 16 → 14, iterations 5 → 3 |

What this shows:

- **`tension-relax` is continuous except at its guard.** Most of its sub-step changes are small and even
  (0.01–0.27 mm). The large ones are where the guard's round count switches between 0 and 6: one sub-step then carries
  the whole correction of a region (22.18 mm and 18.13 mm). Medium ones (0.7–4.0 mm) appear where the count is
  unchanged (e2e-03 `sit`: 6 rounds on both sides) or was not recorded (only the worst sub-step's diagnostics are
  stored), and are consistent with a change in which vertices the guard halves. The guard makes yes-or-no decisions per
  vertex against per-region limits (edges beyond their region's floor or ceiling, then the mask halved at and around
  their vertices); there is one round count for the whole mask, up to 6, and in the 6th round those vertices are
  released, as the corrective's own comment says.
- **`skin-contact` is not continuous anywhere it is active.** Its sub-step changes do not shrink with the sub-step:
  most eighths of a frame (29 of the 40 sub-steps probed) change the correction by 4–16 mm, and one alone can be as
  much as a whole frame (15.93 mm in e2e-01 `bind→P0`, against 14.10 mm for the whole frame step); the other 11 are
  0.07–3.96 mm, six of them in e2e-03 `stand→walk`. Its candidate pairs, the
  clusters it accepts and the number of iterations before `no-improving-step` all change between nearby poses. It
  dominates every probe where `tension-relax`'s guard does not switch.
- **No guard was violated** (`guardViolations` 0 on both sides of every worst sub-step). The jumps are not failures of
  the guard; they are the guard and the contact search working per pose, with no memory of the previous pose.
- **Each probed jump is explained**: the vertex, the corrective and the decision that changed are named. The seven
  other sequences' worst steps were not probed (e2e-02 `bind→P0` 17.88 mm, e2e-03 `random` 19.68 mm, e2e-02 `random`
  13.55 mm, e2e-01 `random` 12.37 mm, e2e-03 `bind→P0` 8.49 mm, e2e-01 `stand→walk` 3.80 mm, e2e-02 `stand→walk`
  1.65 mm); by the pattern above they are expected to have the same two causes, but that is not verified.

## 4. Pose-space model alone

The experimental `pose-space` corrective (Gaussian RBF, [POSE_SPACE.md](POSE_SPACE.md)), trained on e2e-02 from the
solvers, run alone on the same four e2e-02 sequences:

| sequence | largest correction change (mm per frame) | worst change / motion | largest correction (mm) | the solvers: change, largest correction (mm) |
| --- | --- | --- | --- | --- |
| `bind→sit` | 3.34 | 0.114 | 21.82 | 21.98, 24.74 |
| `bind→P0` | 2.65 | 0.094 | 10.13 | 17.88, 18.05 |
| `stand→walk` | 0.52 | 0.023 | 9.66 | 1.65, 10.43 |
| `random(seed 1)` | 2.18 | 0.031 | 11.80 | 13.55, 16.40 |

- In `bind→sit` the model reaches nearly the same correction (21.82 against 24.74 mm) and changes it by at most
  3.34 mm per frame: smooth because its features (bone rotations) and its kernel are continuous in the pose.
- It is not a like-for-like replacement: it covers the hips and shoulders only, so the hand and finger contacts of
  `bind→P0` are not corrected (10.13 against 18.05 mm), and on the held-out C10 poses it passes 22 of 24 checks
  against the solvers' 24 on this body.
- Measured per frame only; no jump probe was run on it. It is refused on any other body
  ("trained on another body shape"), which an accidental run on e2e-01 confirmed.

## 5. Repeatability, state and reset

- **Repeatable on one machine.** In all 12 default-stack sequences and all 4 pose-space sequences, each frame
  deformed twice gave bit-identical positions (80 pairs). The engine tests also require identical results for
  repeated runs, including the jump probe (`tests/deformation-engine.test.ts`, "the jump probe splits a frame step
  into sub-steps, tests each corrective alone, and finds no change without correctives").
- **Across machines: NOT VERIFIED.** Every run was on one container; floating-point results on other CPUs or Node.js
  versions were not compared ([ADR-020](adr/ADR-020-output-contract-and-cache.md)).
- **No temporal state.** `deformPose()` is a function of the body, the configuration, one pose and the optional
  pose-space models. Nothing is carried from one call to the next, so there is nothing to reset, and the order in
  which frames are evaluated cannot change a result. This is also why the jumps exist: nothing ties a pose's solution
  to its neighbour's.

## 6. Hand-over to Part IV

What Part IV receives:

- The measurement: `temporal` (sequences, repeatability) and `jumps` (sub-step localisation with per-corrective
  diagnostics). Any change to a corrective can be checked against the numbers above.
- A stateless per-pose interface (`deformPose()`), and the per-corrective diagnostics that name the decision behind a
  jump (`guardRoundsUsed`, `pairsBefore`, `pairsAfter`, `acceptedSteps`, `iterations`).
- The pose-space corrective as a continuous alternative, measured with its C10 cost.

Options for the fix, none built or measured here:

| option | what it would do | expected cost or risk |
| --- | --- | --- |
| continuous guard in `tension-relax` | scale the mask by how far an edge goes beyond the region's floor or ceiling, instead of halving it per round | changes the corrective's result in every pose: a version bump, and C10 and the Part II gate measured again |
| warm start for `skin-contact` | start each frame from the previous frame's accepted clusters and correction | adds temporal state: it must be an explicit input of the call, part of the fingerprint, with a defined reset at cuts |
| temporal filter on the correction | limit each vertex's change per frame relative to its own motion | simple; lags behind fast motion and can leave a contact unresolved for a few frames |
| pose-space model at runtime | evaluate a model trained on the solvers instead of running them | continuous (3.34 mm per frame at most, measured); 22 of 24 C10 checks on e2e-02, no hand region, one model per body |
| solve per sequence | contact and relaxation solved over a window of frames | a temporal solver: Part IV's design, not a corrective option |

## 7. Limitations

- Three bodies, four sequences each, 24 frames; five frame steps probed at 8 sub-steps. Other sequences, frame rates
  and sub-step resolutions were not measured.
- The sequences are interpolations between C10 poses, not motion capture or authored animation.
- Correction change is measured on the body only; garments, equipment and props were not run through sequences.
- The engine is opt-in and used by no production render, so these jumps affect no film today. They would affect any
  animation that uses the default stack per frame.
