# Temporal stability of the corrections (Stage III Part III; Part IV fix in §8)

Does the deformation engine's correction change smoothly when the pose changes smoothly, and is it repeatable? The
brief (§8) asks for foundations only: no unexpected corrective activation jumps, no discontinuous interpolation, no
unexplained geometry jumps caused by the engine, stable and reproducible output, explicit state and reset semantics,
and interfaces for Part IV. It does not ask for temporal animation or for a fix of Part II's quasi-static
frame-to-frame limitation.

**Result.** Repeatability holds on one machine. Continuity does not: the default stack's correction jumps by up to
22 mm between two poses an eighth of a frame apart, at a vertex whose own skin moves 0.57 mm. The jumps are traced to
yes-or-no decisions inside both solvers. Acceptance criterion H1 is **FAIL**, H2 **PARTIAL**, H3 **PASS (one
machine)** ([PART3_ACCEPTANCE_CHECKLIST.md](PART3_ACCEPTANCE_CHECKLIST.md)). The fix is handed to Part IV (§6).

**Part IV (§8).** Both correctives were rewritten without yes-or-no decisions (`tension-relax` 2.0.0, `skin-contact`
2.0.0) and are the validation default stack. On the same 12 sequences the largest change per frame falls from
21.98 mm to 9.95 mm, the 99th percentile from 18.14 mm to 3.68 mm, and no probed sub-step carries a frame's change: at
1/64 of a frame the worst sub-step is 0.80 mm. The cost is 3 of 384 C10 checks against 1.0.0 in the mirror and 1 of 72
in Blender's authoritative measure (e2e-03 `P0`, by one finger pair, §8.5). **On real animation it is still not
continuous** (§8.9): deforming the motion engine's walk gives up to 25.9 mm per frame at the inner thighs and changes
far larger than the skin's motion at 1/256 of a frame, so H1 remains FAIL for animation. Sections 1–7
below describe the Part III state and are kept as the record.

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

(Part IV took the first option for `tension-relax` and replaced `skin-contact`'s decisions by continuous terms; no
temporal filter, warm start or per-sequence solve was needed. See §8.)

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

## 8. Part IV: continuous correctives (H1, H2, H3)

Stage III Part IV replaced the decisions behind the jumps of §3 with continuous terms. No temporal filter, warm start or
per-sequence solve was added: `deformPose()` is still a function of one pose, so a frame's correction cannot lag behind
the pose, drift over a sequence or depend on the frames before it (there is nothing to reset, and the order of
evaluation cannot change a result). The 1.0.0 correctives stay selectable by version for comparison.

- Commands (same bodies, sequences and frame count as §1):
  - `npm run deformation -- temporal e2e-01-standard e2e-02-tall-heavy e2e-03-senior-petite --write docs/deformation/benchmarks/temporal-part4.json`;
  - `npm run deformation -- jumps <the worst frame step of each of the 12 sequences> --write docs/deformation/benchmarks/temporal-jumps-part4.json`
    (specs `e2e-01-standard:bind:sit:16`, `e2e-01-standard:bind:P0:24`, `e2e-01-standard:stand:walk:20`,
    `e2e-01-standard:random:1:24`, `e2e-02-tall-heavy:bind:sit:22`, `e2e-02-tall-heavy:bind:P0:18`,
    `e2e-02-tall-heavy:stand:walk:24`, `e2e-02-tall-heavy:random:1:22`, `e2e-03-senior-petite:bind:sit:23`,
    `e2e-03-senior-petite:bind:P0:24`, `e2e-03-senior-petite:stand:walk:18`, `e2e-03-senior-petite:random:1:24`);
  - `npm run deformation -- jumps e2e-03-senior-petite:bind:sit:23 e2e-02-tall-heavy:bind:sit:22 --sub 64` (the two
    worst steps at 64 sub-steps; two runs merged into `temporal-jumps-sub64-part4.json`).
- Code: `src/engines/deformation/correctives/tension-relax2.ts`, `src/engines/deformation/correctives/contact2.ts`;
  the stack in `deform.ts` (`DEFAULT_CORRECTIVES`).

### 8.1 What changed

| corrective | decision in 1.0.0 (§3) | 2.0.0 |
| --- | --- | --- |
| `tension-relax` | the mask split into connected regions (a set that changes with the pose), each region's worst edge ratios as limits, the mask halved in up to 6 yes-or-no rounds and released in the last | fixed limits per vertex: the smallest and largest edge ratio of the input within a fixed neighbourhood; after the solve a mask-weighted projection of the edges back inside those limits, a fixed number of sweeps. An edge's correction is shared by the mask weights of its ends, so a vertex whose mask fades stops moving continuously |
| `skin-contact` | a push by the depth behind the partner triangle's plane (already large when two triangles first touch); cluster steps accepted or rejected by whether a pair count falls; iterations until no step improves | the push is capped by the pair's penetration depth (0 at first touch, at most twice as fast as the vertices move) and weighted by smooth facing and depth windows; one guard evaluation of smooth hold factors (no accept/reject); a fixed number of iterations; normals of the current surface; a Gauss-Seidel edge projection with a smooth mobility; a fold check after the projection |
| `skin-contact`, scope | finger against finger in the same hand corrected | pairs inside one hand ignored (`ignoreWithin: ['hand.L', 'hand.R']`); hand against another part is still corrected. Reason and cost: §8.5 |

What 2.0.0 gives up: 1.0.0 never returned more intersecting pairs than its input or a newly folded face, because it
refused any step that did. 2.0.0 limits both smoothly instead of refusing, and reports them (`pairsBefore`,
`pairsAfter`, `newFolds`, `violations`).

### 8.2 Sequences

The same 12 sequences, default stack 2.0.0, against §2:

| body | sequence | Part III largest change (mm per frame) | Part IV largest change | at frame | largest skin motion that step (mm) | Part IV worst change / motion | Part III largest correction (mm) | Part IV largest correction | repeatable |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-01 | `bind→sit` | 18.05 | 2.87 | 16 | 26.17 | 0.110 | 22.17 | 22.46 | yes |
| e2e-01 | `bind→P0` | 14.10 | 0.21 | 24 | 23.39 | 0.009 | 14.25 | 0.36 | yes |
| e2e-01 | `stand→walk` | 3.80 | 0.40 | 20 | 20.38 | 0.020 | 10.35 | 3.46 | yes |
| e2e-01 | `random(seed 1)` | 12.37 | 3.59 | 24 | 65.27 | 0.055 | 14.35 | 9.01 | yes |
| e2e-02 | `bind→sit` | 21.98 | 3.62 | 22 | 29.30 | 0.124 | 24.74 | 25.29 | yes |
| e2e-02 | `bind→P0` | 17.88 | 0.53 | 18 | 27.87 | 0.019 | 18.05 | 4.19 | yes |
| e2e-02 | `stand→walk` | 1.65 | 0.61 | 24 | 22.32 | 0.027 | 10.43 | 4.51 | yes |
| e2e-02 | `random(seed 1)` | 13.55 | 4.00 | 22 | 72.31 | 0.055 | 16.40 | 11.97 | yes |
| e2e-03 | `bind→sit` | 13.55 | 9.95 | 23 | 22.51 | 0.442 | 14.63 | 16.88 | yes |
| e2e-03 | `bind→P0` | 8.49 | 2.09 | 24 | 19.05 | 0.110 | 8.49 | 3.76 | yes |
| e2e-03 | `stand→walk` | 11.31 | 0.76 | 18 | 16.76 | 0.045 | 15.81 | 3.39 | yes |
| e2e-03 | `random(seed 1)` | 19.68 | 3.30 | 24 | 54.90 | 0.060 | 25.59 | 4.53 | yes |

(e2e-03 `bind→sit` reads 13.56 in §2 and 13.55 here: §2 rounds the stored 13.555.)

**Distribution over all 288 frame steps** (12 sequences × 24):

| measure | Part III (1.0.0) | Part IV (2.0.0) |
| --- | --- | --- |
| median change per frame | 2.26 mm | 0.39 mm |
| 90th percentile | 10.54 mm | 2.09 mm |
| 99th percentile | 18.14 mm | 3.68 mm |
| largest | 21.98 mm | 9.95 mm |
| change / largest skin motion: median, 99th percentile, largest | 0.072, 0.675, 0.750 | 0.013, 0.124, 0.442 |
| steps above 5 mm / 2 mm / 1 mm | 94 / 150 / 179 | 1 / 34 / 70 |
| largest correction in any frame | 25.59 mm | 25.29 mm |

- **Not by reducing strength.** Where the correction is a deep contact (`bind→sit`: thigh on belly, calf on thigh) the
  largest correction is the same or larger (22.17 → 22.46, 24.74 → 25.29, 14.63 → 16.88 mm), and over all frames it is
  25.29 against 25.59 mm. The correction now grows over the transition instead of appearing in one frame.
- **Where it is smaller.** In `bind→P0` and the random sequences the Part III maximum was at the fingers, which 2.0.0
  no longer corrects (e2e-01 `bind→P0`: 14.25 → 0.36 mm). In `stand→walk` it was a pop (e2e-03: 8.5 → 15.8 → 11.3 →
  5.3 mm over frames 16–19, §2) that 2.0.0 does not have. Outside the hands 2.0.0 removes about as many new pairs as 1.0.0
  (§8.5, table below): the smaller corrections come from leaving finger pairs alone, not from correcting less elsewhere.
- The one step above 5 mm, e2e-03 `bind→sit` frame 23 (9.95 mm while the skin moves up to 22.51 mm), is where the calf
  closes onto the thigh: the largest correction in the frame goes 11.70 → 15.74 mm. §8.3 shows it is a steep ramp, not
  a jump.

### 8.3 Jump probes: all 12 worst steps (H2)

Part III probed 5 of the 12 sequences. Part IV probes the worst frame step of every sequence at 8 sub-steps, with each
corrective alone, and the two worst again at 64 sub-steps. "Share" is the largest sub-step over the sum of the frame
step's sub-steps (1/8 = 0.125 for an even change, about 1 for a jump).

| body | sequence (frame) | stack: 8 sub-steps (mm) | largest: vertex, bone, its own motion | share | from |
| --- | --- | --- | --- | --- | --- |
| e2e-01 | `bind→sit` (16) | 0.31 0.33 0.34 0.36 0.40 0.41 0.39 0.40 | 0.41: 4345 `upperleg01.R`, 0.51 mm | 0.14 | `tension-relax` |
| e2e-01 | `bind→P0` (24) | 0.02 0.05 0.05 0.03 0.03 0.03 0.03 0.03 | 0.05: 8336 `upperarm02.L`, 0.17 mm | 0.18 | `skin-contact` |
| e2e-01 | `stand→walk` (20) | 0.05 in every sub-step | 0.05: 4380 `spine05`, 0.10 mm | 0.13 | `tension-relax` |
| e2e-01 | `random` (24) | 0.25 0.47 0.49 0.50 0.50 0.50 0.52 0.51 | 0.52: 4373 `spine05`, 0.20 mm | 0.14 | `tension-relax` |
| e2e-02 | `bind→sit` (22) | 0.43 0.37 0.51 0.45 0.57 0.48 0.70 1.19 | 1.19: 4338 `spine05`, 0.27 mm | 0.25 | both |
| e2e-02 | `bind→P0` (18) | 0.07 in every sub-step | 0.07: 12987 `spine05`, 0.03 mm | 0.13 | `tension-relax` |
| e2e-02 | `stand→walk` (24) | 0.08 0.08 0.08 0.08 0.08 0.08 0.08 0.07 | 0.08: 4373 `spine05`, 0.06 mm | 0.13 | `tension-relax` |
| e2e-02 | `random` (22) | 0.17 0.54 0.60 0.60 0.59 0.56 0.52 0.46 | 0.60: 4373 `spine05`, 0.24 mm | 0.15 | `tension-relax` |
| e2e-03 | `bind→sit` (23) | 0.58 0.60 0.46 2.60 1.32 1.52 1.87 1.05 | 2.60: 4659 `lowerleg01.R`, 2.55 mm | 0.26 | `skin-contact` |
| e2e-03 | `bind→P0` (24) | 0.49 0.42 0.41 0.42 0.41 0.37 0.51 0.33 | 0.51: 1707 `upperarm02.R`, 0.35 mm | 0.15 | `skin-contact` |
| e2e-03 | `stand→walk` (18) | 0.10 0.12 0.13 0.12 0.25 0.09 0.08 0.10 | 0.25: 11024 `upperleg01.L`, 0.14 mm | 0.25 | `skin-contact` |
| e2e-03 | `random` (24) | 0.68 0.66 1.36 1.46 1.08 1.06 0.82 0.96 | 1.46: 4459 `upperleg02.R`, 1.54 mm | 0.18 | `skin-contact` |

Each corrective alone (largest sub-step): `skin-contact` alone reaches 2.15 mm on e2e-02 `bind→sit` (vertex 4411
`upperleg01.R`, own motion 0.62 mm, share 0.33), more than in the stack, where `tension-relax` has already moved the
region; every other case equals the stack's value or is below it. Part III's largest sub-steps were 22.18, 18.13,
15.93 and 14.40 mm (§3).

**64 sub-steps** on the two largest:

| probe | stack: largest sub-step | its vertex, own motion | the sub-steps around it | `skin-contact` alone | `tension-relax` alone |
| --- | --- | --- | --- | --- | --- |
| e2e-03 `bind→sit` 22→23 | 0.80 mm | 11201 `upperleg02.L`, 0.30 mm | 0.03 0.23 **0.80** 0.60 0.64 | the same (0.80 mm) | 0.03 mm, even |
| e2e-02 `bind→sit` 21→22 | 0.26 mm | 4343 `spine05`, 0.03 mm | 0.17 0.18 **0.26** 0.18 0.14 | 0.89 mm at 11029 `upperleg01.L` (own motion 0.08 mm; neighbours 0.22 0.44 **0.89** 0.39 0.04) | 0.05 mm, even |

What this shows:

- **No sub-step carries a frame's change.** The largest share is 0.33 (Part III: one sub-step of 8 carried 22.18 mm of a
  21.98 mm frame step). As the sampling gets 8 times finer the largest change gets smaller: e2e-03 `sit` 9.95 mm per
  frame → 2.60 mm per 1/8 → 0.80 mm per 1/64; `skin-contact` alone on e2e-02 `sit` 2.15 → 0.89 mm. This is what a
  continuous correction does and a switch does not (§3, and the fixtures of §8.7).
- **Steep ramps remain.** The decrease is slower than the sampling (8× finer, 3.2× and 2.4× smaller), so locally the
  correction changes faster than the skin under it: 0.80 mm against 0.30 mm of own motion (2.7×), and 0.89 against
  0.08 mm (11×) for `skin-contact` alone. These are where a contact deepens quickly (calf closing on thigh, thigh
  pressing the belly). A steep ramp is continuous, but it can still read as a quick change on screen.
- **Each worst step is explained**: vertex, bone, corrective. `tension-relax` dominates where the change is small and
  even (`spine05` and hip vertices, 0.05–0.60 mm); `skin-contact` where contacts form (thigh, calf, upper arm).
- **Not excluded:** a jump smaller than about 0.9 mm inside one 1/64 of a frame, and anything on sequences, bodies or
  motions not measured. The code argument is that 2.0.0 has no decision: the pair set changes only where a pair's
  depth is 0 (its push is then 0), and the rest are smooth functions and minima or maxima of them, with a fixed number
  of iterations.

### 8.4 Repeatability and determinism (H3)

- **Same machine, bit-identical.** All 12 sequences: every sixth frame deformed twice gave identical positions
  (`repeatable`, 60 pairs). A re-run of the e2e-03 sequences after the broad-phase change (§8.6) wrote a byte-identical
  JSON. Test: "both 2.0.0 correctives are bit-for-bit repeatable".
- **Across machines.** `tests/deformation-temporal.test.ts` pins the SHA-256 of the float64 bit patterns of both 2.0.0
  correctives' output on the two synthetic fixtures, and `tests/motion-scenario.test.ts` pins the motion engine's
  reference cup track, as recorded on the development container (x86-64, Node 22.23.5). CI runs both on a GitHub
  Actions runner (`ubuntu-24.04`, Node 22). CI run 48991888874 on commit `58669a4` (job
  `static-and-unit`, runner image `ubuntu-24.04` 20261129.29.1, Node v22.23.5, x86-64) passed both files: 5 and 9
  tests, the pinned hashes included. So the 2.0.0 output on the two fixtures and the motion reference track are
  **bit-identical on a second machine**. That machine had the same Node version as the development container; other
  Node versions, other CPU architectures and real bodies (their rig exports are not in CI) were not tested.
- Bit-identical (the same bits) is what is tested; numerically equivalent within a tolerance is not claimed or
  needed where the bits match. Real bodies were run on one machine only; other CPU architectures (ARM) and other
  Node.js major versions were not tested.

### 8.5 Cost in C10

C10 mirror on all 16 rig exports, 6 poses, 4 checks (`c10-part4.json`, production rule unchanged; the historical
records `c10.json` and the generator verdict are unchanged):

| stack | checks passed (of 384) |
| --- | --- |
| DQS, no corrective | 326 |
| 1.0.0 (Part III) | 382 |
| 2.0.0 (Part IV default) | 379 |

The three checks 2.0.0 loses against 1.0.0:

| body, pose, check | reference | DQS | 1.0.0 | 2.0.0 | cause |
| --- | --- | --- | --- | --- | --- |
| bench-02 `P0` new intersections | 366 | 368 | 354 | 368 | finger pairs (thumb and metacarpal), inside one hand: 2.0.0 ignores them, so it equals DQS |
| bench-06 `P0` new intersections | 388 | 390 | 362 | 390 | the same |
| bench-05 `reach` folded faces | 0 | 0 | 0 | 1 | one face at `neck01` folds; `skin-contact` moves it (`neck01`–`spine01` pairs 4 → 7). The only check 2.0.0 breaks against DQS alone. Likely cause, not verified: 2.0.0's fold guard orients a face by the mean skinning rotation of its corners, C10 by its dominant bone's |

**Why hand pairs are ignored.** With hand pairs enabled, 2.0.0 made the two `P0` checks worse than DQS (448 and 456
new pairs against references 366 and 388, measured during development with `ignoreWithin: []`; not committed), and
finger against finger was the largest remaining source of jumps (Part III's 15.93 mm sub-step was a metacarpal).
Correcting fingers continuously needs a hand-specific contact model (finger pads, joint creases), which is not built.
Until it is, finger-to-finger interpenetration of the generator's mesh is left as skinning gives it: the same as DQS
and the same as production today.

**What 2.0.0 corrects, by region.** New intersecting face pairs summed over the 96 mirror poses (16 rig exports × 6
poses), by C10 region. A pair whose faces lie in two regions counts in both, so the region sums are larger than the
totals in the last column (`newIntersections` summed over the poses).

| stack | shoulders | hips | other | all but hands | hands | total |
| --- | --- | --- | --- | --- | --- | --- |
| reference (uncorrected generator output) | 2,346 | 940 | 2,651 | 5,937 | 27,811 | 31,133 |
| DQS only | 2,332 | 1,127 | 2,693 | 6,152 | 27,895 | 31,321 |
| DQS + 1.0.0 correctives | 30 | 190 | 143 | 363 | 19,875 | 20,122 |
| DQS + 2.0.0 correctives | 42 | 168 | 161 | 371 | 27,815 | 28,068 |

Outside the hands the two versions are within 2 % of each other (371 against 363 pairs, 94 % below DQS): 2.0.0 leaves
12 more pairs at the shoulders and 18 more in "other", and 22 fewer at the hips. In 11 of the 96 poses it leaves more
non-hand pairs than 1.0.0 (largest: testbed-security-heavy `stand`, 16 against 0; bench-05 `sit`, 88 against 78); in
none does it leave more than the uncorrected reference. The whole difference in the totals (28,068 against 20,122) is
the hands, where 2.0.0 is at the DQS level by design. Measured by session scripts over the stored rig exports with
the mirror's `measureC10Pose` (the 2.0.0 rows are the runs behind `c10-part4.json`, the 1.0.0 rows a re-run with the
1.0.0 stack); the region counts are not committed as a benchmark file.

**Authoritative measure (Blender).** `npm run deformation -- run <id>` then `measure <id>` on the three e2e bodies,
Blender 5.0.1 `body_gen.deformation` on the positions of the 2.0.0 run (runs `validation-2821fcdcb76702d9`,
`validation-ac04d2effe0f19e7`, `validation-a242331cb938ffb1`; output under `output/`, not committed). Blender re-measured
the stored generated and reference bodies equal to `result.json` in all three.

| body | before | Part III, 1.0.0 | Part IV, 2.0.0 | checks fixed by 2.0.0 (before → after, reference) |
| --- | --- | --- | --- | --- |
| e2e-01 | 18/24 | 24/24 | 24/24 | `newIntersections` stand 271 → 265 (265), walk 267 → 265 (265), sit 335 → 267 (325), reach 223 → 220 (220), overhead 221 → 218 (218); `sit.foldedFaces` 11 → 5 (9) |
| e2e-02 | 20/24 | 24/24 | 24/24 | `edgeMax` P0 3.7069 → 3.0151, walk 5.2566 → 4.2494, sit 10.71 → 6.3299; `sit.edgeMin` 0.1277 → 0.1744 |
| e2e-03 | 18/24 | 24/24 | **23/24** | `newIntersections` stand 386 → 260 (260), walk 336 → 260 (260), reach 259 → 217 (217), overhead 257 → 215 (215), sit 404 → 274 (302); **`P0` 666 → 560 against 559: FAIL** |

**One authoritative check lost against Part III (72 → 71 of 72).** e2e-03 `P0` keeps one intersecting pair more than
the reference. All 560 are inside the hands (`finger1-2.R / metacarpal1.R` 65 against the reference's 64); Blender's
own skinning of the generated body has the same 560, so the pair comes from skinning and stays because 2.0.0 leaves
pairs inside one hand alone. Part III predicted exactly this ([C10_DIAGNOSIS.md](C10_DIAGNOSIS.md) §3: with fingers
left alone the e2e-03 `P0` margin "would be zero in the mirror, 560 against 560, and could go either way by a pair in
Blender"): the mirror counts the reference as 560 (a touching pair where float32 and float64 disagree), so it reports
24/24 and misses the failure. 1.0.0 passed with margin because it removed 6–37 % of the finger pairs.

**Margins.** With 2.0.0, 8 of the 10 `newIntersections` checks it fixes on these bodies pass at exactly the
reference (for example e2e-03 stand 260 against 260): what remains are the reference's own finger pairs. A one-pair
disagreement between measures can flip any of them. Not fixed in Part IV: correcting fingers needs the hand contact
model above, and turning hand pairs back on made the mirror's `P0` checks worse (see "Why hand pairs are ignored").

### 8.6 Cost in time

Profile (V8 CPU profile, e2e-02 `sit`, stack 2.0.0): 80.3 % of self time in `selfIntersectingPairs` (the triangle pair
search), about 4.1 s per call of the stack. Its broad phase was rewritten (numeric grid keys, a home-cell rule instead
of a set of pairs): the output is identical on 18 real poses (3 bodies × 6, with and without a vertex filter), and a
call takes about 55 ms instead of 300 ms. `tests/deformation-broadphase.test.ts` checks it against brute force.

| per pose, 3 bodies × `P0`, `sit`, `overhead` | Part III (1.0.0) | Part IV (2.0.0, new broad phase) |
| --- | --- | --- |
| default stack | 2.1–7.1 s | 0.58–0.72 s |
| `skin-contact` | 2.1–7.3 s | 0.54–0.72 s |
| `tension-relax` | 18–96 ms | 27–110 ms |
| skinning (DQS) | 3–13 ms | 3–5 ms |
| one density level up (53,514 vertices, `sit`) | 34–49 s | 2.3–2.4 s |

2.0.0 with the old broad phase took 3.0–4.0 s per pose, about as much as 1.0.0: the speed-up is the broad phase, which
1.0.0 also uses. Timings are on one container with other jobs running; they are indicative. Data:
`performance-part4.json` (`npm run deformation -- perf e2e-01-standard e2e-02-tall-heavy e2e-03-senior-petite`). No
real-time or GPU claim ([PERFORMANCE.md](PERFORMANCE.md)).

### 8.7 Regression tests

`tests/deformation-temporal.test.ts`, synthetic, runs in CI:

- the validation default stack is `tension-relax` 2.0.0 then `skin-contact` 2.0.0 with the options that remove the
  switches;
- `skin-contact`: two sheets, one pressed through the other by 1–8 mm, swept at 32 and 64 steps. 2.0.0's largest
  change falls with the step (0.204 → 0.131 mm, at most 1.2 × the input motion); 1.0.0 keeps a jump (1.21 → 1.55 mm,
  14 × the input motion), so the fixture detects the defect it guards against;
- `tension-relax`: a sheet folding about a hinge by up to 1.6 rad, at 64 and 128 steps: 2.0.0 3.98 → 2.01 mm, 1.0.0
  15.0 → 15.5 mm;
- both 2.0.0 correctives are bit-for-bit repeatable, and their output matches the recorded hashes (§8.4).

The real-body measurements (§8.2–8.3) need rig exports, which CI does not have; they are re-run with the commands
above.

### 8.8 Verdict

- **H1 (corrective transitions are stable): FAIL on animation; improved on the 12 interpolated sequences.** On the
  12 sequences: largest change per frame 21.98 → 9.95 mm, 99th percentile 18.14 → 3.68 mm; on every sequence the
  largest change is below half the skin motion (0.442 at worst); no sub-step of the 12 worst steps carries a frame's
  change, and the two worst are 0.80 and 0.26 mm at 1/64 of a frame. On the motion engine's reference track built on
  the same bodies (§8.9) the correction is not continuous: up to 25.9 mm per frame, and at 1/16 and 1/256 of a frame
  it still changes by many times the skin's own motion (inner thighs while walking; at the forearm in `recover`,
  8.69 mm within the first 1/16 of a frame while the skin moves 0.83 mm). The original failure is reduced, not removed, and it remains blocking for
  any animated use. Further limits: finger-to-finger contacts are not corrected (§8.5); one C10 fold on bench-05
  `reach`; 3 of 384 C10 checks against 1.0.0 in the mirror, and in Blender e2e-03 `P0` fails by one finger pair
  (71 of 72 against Part III's 72).
- **H2 (no unexplained jumps): PASS on the 12 interpolated sequences, PARTIAL overall.** All 12 worst steps probed
  and each explained by vertex, bone and corrective; the regression fixtures detect the 1.0.0 jumps. On the motion
  track (§8.9) the worst steps are located (vertex, bone, stage, sub-step) but their cause is not established, so
  they are not explained. In aggregate they were not introduced by Part IV (1.0.0's largest change per frame is
  2.1–2.6 × 2.0.0's), but not frame by frame: 2.0.0 changes more than 1.0.0 on 37 of 445, 12 of 90 and 2 of 83
  frames (§8.9).
- **H3 (deterministic): PASS on one machine, bit-identical.** Across machines: bit-identical on the CI runner for the
  two fixtures and the motion reference track (same Node version, x86-64); not tested on other Node versions, other
  architectures or real bodies.

### 8.9 Motion-engine tracks: deformation on animation

Sections 8.2–8.3 measure interpolated sequences between stored poses. Part IV also has real animation: the motion
engine's reference track (walk to a table, pick up a cup, carry it, set it down, return to neutral; [motion/README.md](../motion/README.md)).
It was built on each e2e body's own rig export (`cupScenario` on `buildSkeleton(rig, MAKEHUMAN_MAPPING)`, ground at
the lowest bind vertex), every frame was deformed with the default stack and with 1.0.0, and the change of the
correction between frames was measured as in §8.2. The root placement was set to the identity, so "skin motion" is
the body's own motion, not the walk's translation (both correctives are geometric, so a rigid motion of the whole
body does not change them). Data: `benchmarks/motion-track-part4.json` (summaries, worst steps, sub-step probes;
session scripts, the commands are in its `note`).

| body | frames deformed | stages | largest change per frame, 1.0.0 | 2.0.0 | 2.0.0 99th percentile | 2.0.0 steps above 5 mm | largest correction, 2.0.0 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-01 | 446 | 16 of 16 | 27.56 mm | 12.95 mm | 8.36 mm | 18 | 17.25 mm |
| e2e-02 | 91 (walk only) | stops at `grasp-choice` | 66.68 mm | 25.85 mm | 25.85 mm | 33 | 38.12 mm |
| e2e-03 | 84 (walk only) | stops at `grasp-choice` | 42.76 mm | 17.48 mm | 17.48 mm | 13 | 17.48 mm |

The largest changes are in `walk-to-table` (all three bodies) and, on e2e-01, in `recover` (9.27 mm) and
`carry-walk` (3.75 mm). Sub-step probes of the worst steps (pose matrices interpolated between the two frames, each
sub-step deformed with 2.0.0):

| body, frame, stage | largest change in one 1/16 of the frame (that vertex's motion) | in one 1/256 | where |
| --- | --- | --- | --- |
| e2e-02, 27, walk | 13.90 mm (0.63 mm); every 1/16 step 5.0–13.9 mm, together 136 mm for a net 21 mm | 2.18 mm (0.16 mm), every step 1.0–2.2 mm (in the worst 1/16, 0.75–0.8125 of the frame) | inner thigh, `upperleg02.R` / `.L` |
| e2e-02, 28, walk | 10.38 mm (3.29 mm) | — | inner thigh, `upperleg02.L` |
| e2e-03, 25, walk | 5.33 mm (0.66 mm) | — | inner thigh, `upperleg02.R` |
| e2e-03, 26, walk | 6.41 mm (0.26 mm) | — | inner thigh, `upperleg02.R` |
| e2e-01, 27, walk | 3.81 mm (2.95 mm); together 40.6 mm for a net 13 mm | — | inner thigh, `upperleg02.L` |
| e2e-01, 409, `recover` | 8.69 mm (0.83 mm) in the first 1/16, then ≤ 0.33 mm | 2.25 mm (0.05 mm) in the first 1/16; steps 0.38–2.25 mm, together 8.84 mm, 7.41 mm of it in the first 1/32 | forearm, `lowerarm01.R` |

**Reading.**

- While walking, the inner thighs of the generated bodies pass through each other (the largest correction is
  17–38 mm, at `upperleg02`). The gait places the feet from the skeleton and does not know the thighs' girth, so the
  deformation engine is asked to resolve a deep contact that slides every step.
- 2.0.0's correction of that contact is **not continuous in practice**. At 1/16 and at 1/256 of a frame it still
  changes by many times the skin's own motion in every sub-step, and the sub-step maxima (each the largest change of
  any vertex, so not one vertex's path) add up to several times the net change. That fits a correction that
  oscillates or a contact front that moves across the thigh; per-vertex paths were not recorded. Refining the sampling 16 × reduced the largest per-step change only 6.4 ×
  (e2e-02 frame 27: 13.90 → 2.18 mm), and in that 1/16 window the 1/256 steps still add up to 24.7 mm for a 13.9 mm
  step; a correction that follows the skin smoothly would shrink about 16 ×.
- e2e-01 `recover` frame 409 is a fast change at the forearm: 8.69 mm in the first 1/16 of the frame (the skin there
  moves 0.83 mm), then at most 0.33 mm per 1/16. At 1/256 it is not one jump: the steps are 0.38–2.25 mm, together
  8.84 mm, 7.41 mm of it in the first 1/32; but the correction moves up to 45 × faster than the skin (2.25 against
  0.05 mm).
- 2.0.0's largest change per frame is 2.1–2.6 × smaller than 1.0.0's (e2e-01 12.95 mm at frame 27 against 27.56 mm
  at frame 19; e2e-02 25.85 against 66.68 mm and e2e-03 17.48 against 42.76 mm, each on the same frame; steps above
  5 mm on e2e-01: 18 against 89): an improvement, not continuity, and not on every frame. 2.0.0 changes more than
  1.0.0 on 37 of 445 frames (e2e-01), 12 of 90 (e2e-02) and 2 of 83 (e2e-03), among them two of its own worst:
  e2e-01 frame 419 (`recover`, 9.06 against 7.38 mm) and e2e-02 frame 29 (22.42 against 21.36 mm). On e2e-01 1.0.0 also changes by 11–18 mm per frame in `approach`, `closure`, `lift`, `carry-walk`,
  `place-transfer`, `release` and `recover` (the hand around the cup); 2.0.0 does not correct finger pairs, and its
  largest change in those stages is 9.27 mm (`recover`), 0.31 mm in `approach`.
- **Cause: not established.** Candidates, none verified: (a) in a deep, sliding contact pairs enter and leave at a
  depth that is not small, so the argument of §8.3 ("the pair set changes only where a pair's depth is 0") fails,
  for example where the separating-axis depth switches between nearly parallel edge axes; (b) the fixed 8 iterations
  of the projection do not converge on a contact this deep, so the result depends on the order of the pairs; (c) the
  input: a gait that ignores body volume produces interpenetration the corrective was not designed for.
- The original 12-sequence measurement did not see this because its poses have no sliding deep contact. The H1 PASS
  that §8.8 would have given on those sequences alone does not stand: **H1 is FAIL for animation.**

The scenario's own failures on e2e-02 and e2e-03 (grasp choice: on e2e-02 the hand
enters the table by 23.5–32.8 mm in every variant the arm realises, 20.6–41.0 mm over the 36 variants the solver
places; cup 0.47 hand
lengths across, outside the grasp solver's 0.1–0.4 range) are motion-engine limits, recorded in
[motion/README.md](../motion/README.md) "Limits".

**Visual check (static poses).** The corrected bodies of the latest 2.0.0 runs were rendered as Part III's sheet was
(Cycles, 24 samples, vertex colour red at 10 mm and more, same cameras), next to Part III's 1.0.0 renders:

![Before, 1.0.0 and 2.0.0 on six poses](corrected-bodies-part4.jpg)

Looked at image by image: 2.0.0 corrects the same places as 1.0.0 (the crease where thigh meets belly in `sit`, the
side of the chest under the arm in e2e-03 `P0` and `stand`); in `sit` its band is somewhat wider and the crease
slightly deeper red (e2e-02: up to 25.3 mm); no spikes, folds or holes are visible at this size; silhouettes are
unchanged. e2e-01 `P0` shows no correction (the 1.0.0 finger correction, 10.5 mm, is gone because finger pairs are
not corrected). These are still frames at 260 px: they say nothing about motion, which is what fails above. The
render scripts are session scratch, as in Part III.

**Visual check (animation frames).** Six consecutive frames of the walk on e2e-02 (frames 24–29 of the track, the
worst steps of the table above), deformed with 2.0.0, root at the identity, one fixed camera in front of the thighs
(Cycles, 24 samples). Top row: the corrected body coloured by the size of the correction (red at 10 mm and more).
Bottom row: the same body coloured by the change of the correction since the previous frame (red at 5 mm and more).

![e2e-02 walking, frames 24–29: correction and its change per frame](motion-track-part4.jpg)

Looked at frame by frame: the correction sits on the inner thighs as the legs pass each other and grows to 38.1 mm
at frame 27; the largest values the export recorded (change 11.5, 20.1, 21.1, 25.9, 22.4 mm at frames 25–29) equal
the track run's. In the bottom row the change is not a thin moving band: at frames 26–29 most of the inner thigh
changes by 5 mm or more, in patches with angular boundaries that differ from frame to frame. The corrected surface
itself shows no spikes or holes at this size. This is what the failure looks like; it is not a render of an
acceptable result. The tiles and their labels were put together with ffmpeg; the export and render scripts are
session scratch.

## 9. Part V: the cause on animation, `skin-contact` 3.0.0 and the safe boundary

Stage III Part V needed H1 settled before the appearance work (`character-detail`) could rely on anything that moves
with the body. It measured the cause Part IV left open (§8.9), built an experimental contact corrective without the
cause, and fixed a boundary that keeps every corrective out of Part V's inputs. Nothing in the default stack changed:
**H1 for the default stack remains FAIL on animation.** Decision record: [ADR-028](adr/ADR-028-volumetric-contact-and-safe-boundary.md).

- Code: `src/engines/deformation/temporal-probe.ts` (pure functions, `TEMPORAL_PROBE_VERSION` 1.0.0: `deformTrack`,
  `bisectStep`, `subStepPath`, `correctionGain`), `src/engines/deformation/correctives/contact3.ts`; CLI commands
  `track`, `bisect`, `substep`, `gain` in `src/cli/deformation.ts` with `--correctives id@version` and
  `--options <json>`. Tests: `tests/deformation-contact3.test.ts`, `tests/character-detail-boundary.test.ts`.
- Data: `benchmarks/motion-track-part5.json` (tracks of both stacks on the three e2e bodies, bisections, sub-step
  paths, gains, the iteration sweep, C10 tallies; the commands are in its `note`).
- Track: the motion engine's reference cup track on each e2e body's rig export, root at the identity, as §8.9 (track
  hashes in the benchmark). One container, 4 vCPU, Node v22, other processes running (the ms per frame are indicative).

### 9.1 Cause of the 2.0.0 failure

§8.9 listed three candidates. Measured at the two steepest points found by bisecting the worst frame steps (e2e-02
frame 27, t = 0.8045 of the step; e2e-01 frame 409 `recover`, t = 0.0303):

| question | e2e-02 frame 27 | e2e-01 frame 409 | reading |
| --- | --- | --- | --- |
| is the correction continuous? (bisection, 24 halvings) | the change halves with the interval: 13.90 mm at 1/16 of a frame, 0.0102 mm at 1.5e-5, ≤ 0.0015 mm below 2e-6 | halves to 0.0001 mm at 6e-8 of a frame | continuous: no jump at the probed resolution |
| do pairs enter or leave at depth? (δ = 0.001 frame at the steepest point) | 207 pairs, 0 entered, 0 left; the intersection front moves ≤ 0.026 mm | 185 pairs, 0 entered, 0 left; front ≤ 0.023 mm | (a) refuted at these points |
| how large is the gain? (largest change of a vertex's correction over its own skin motion) | 35.6 (default stack) | 34.9 | the correction moves up to 35× faster than the skin |
| `skin-contact` 2.0.0 alone, gain after 1, 2, 3, 4, 6, 8 iterations | 6.0, 14.8, 20.8, 16.0, 31.1, 35.3 | 0, 1.3, 3.9, 9.4, 28.0, 34.9 | (b): the gain is built by the iterations |
| `tension-relax` 2.0.0 alone | change 0.0016 mm, gain < 1 | 0 | not the cause |

**Cause.** 2.0.0 measures contact by intersecting triangle pairs, which exist only along the line where two skin
surfaces cross. A vertex deep inside the other thigh is in no pair, so over its 8 iterations the solver marches the
crossing line inward, and each iteration's push depends on where the previous one left the partner surface: the
derivative of the output with respect to the pose is multiplied at each iteration. The result is continuous but steep
and, sampled at 1/16 of a frame, oscillating: on e2e-02 frame 27 the sub-step maxima add up to 3.75 × the net change
(78.9 mm for 21.0 mm). At frame rate that reads as jumps. The input makes it matter (candidate c): the gait passes the
thighs through each other by up to 38 mm, so the deep contact exists on every step. Fewer iterations lower the gain
only by lowering the correction (one iteration: 15.1 mm instead of 43.6 mm on e2e-02 frame 27, contact alone), which
the brief rules out.

**A second, micrometre effect.** `tension-relax` 2.0.0 divides a vertex's accumulated edge corrections by the number
of its edges currently outside their limits (`cnt` in `correctives/tension-relax2.ts`). When an edge reaches its limit
its own correction is 0, but the divisor of its end vertices changes by one. Bisection isolates this as a jump that
does not shrink: 1.49 µm at e2e-02 frame 28 (vertex 11064) and 7.66 µm at e2e-03 frame 25 (vertex 11040); with
`tension-relax` alone the same 7.7 µm jump at the same vertex, with `skin-contact` 3.0.0 alone none (the change halves to
0 at 4e-10 of a frame). It is three orders of magnitude below anything visible and is recorded, not fixed: a fix changes
the default stack's output and its pinned hashes (§8.4).

### 9.2 `skin-contact` 3.0.0 (experimental)

Contact measured as a volume: each limb segment (thigh, shin, upper arm, forearm, each side) and the torso gets a radial
profile R(t, θ) in its own frame, a smooth kernel mean of its skinned vertices' radii; a vertex of another segment inside
a profile is pushed out by a smooth, saturated function of its depth, in a fixed two passes, then smoothed and guarded
against folds. There is no find–push loop. The method is in the module's header (`correctives/contact3.ts`). Head,
hand and foot vertices are not segments; the head does not test.

Two discontinuities of the first draft were found by bisection on e2e-02 frame 28 (0.110 mm kept down to 2e-6 of a
frame at vertex 13003, `upperleg02.L`) and fixed before any measurement below: a profile node with no kernel weight
jumped from 0 to its first member's radius (now blended toward the segment's mean radius, `fillWeight`), and the
profile's slope along the axis was cut off at the grid ends by a yes-or-no test (now tapered by a smoothstep).

**Tracks** (every frame; change of the correction between consecutive frames; "pairs" = intersecting triangle pairs
outside the bind pairs, mean over the frames, before → after the stack):

| body | stack | largest change per frame | 90th pct. | steps above 5 / 1 mm | largest correction | pairs | ms per frame |
| --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-02 (91 frames) | 2.0.0 | 25.85 mm | 13.88 | 33 / 51 | 38.12 mm | 69.0 → 20.2 | 646 |
| e2e-02 | 3.0.0 | 17.36 mm | 7.81 | 15 / 48 | 23.33 mm | 69.0 → 63.3 | 173 |
| e2e-03 (84 frames) | 2.0.0 | 17.48 mm | 6.27 | 13 / 27 | 17.48 mm | 84.5 → 1.9 | 635 |
| e2e-03 | 3.0.0 | 10.37 mm | 2.65 | 5 / 25 | 10.37 mm | 84.5 → 64.9 | 163 |
| e2e-01 (446 frames) | 2.0.0 | 12.95 mm | 2.53 | 18 / 110 | 17.25 mm | 21.1 → 3.3 | 638 |
| e2e-01 | 3.0.0 | 9.31 mm | 1.38 | 4 / 75 | 12.58 mm | 147.8 → 145.9 | 168 |

(2.0.0's pair count leaves out pairs inside one hand, which it ignores by design (§8.5); 3.0.0's counts them. On e2e-01
the difference, 21.1 against 147.8 pairs, is the fingers around the cup, which neither version corrects. The 2.0.0
numbers equal §8.9's: the default stack did not change.)

**At the worst steps:**

| probe | 2.0.0 | 3.0.0 |
| --- | --- | --- |
| gain at e2e-02 frame 27 (relative / largest local) | 6.36 / 35.6 | 0.83 / 5.8 |
| gain at e2e-01 frame 409 | 20.1 / 34.9 | 0.11 / 0 |
| e2e-02 frame 27, 16 sub-steps: largest sub-step (skin 5.6 mm per sub-step); path / net | 13.90 mm; 3.75 | 4.55 mm; 1.99 |
| e2e-02 frame 28: largest sub-step (skin 7.3 mm); path / net | 10.38 mm; 1.91 | 4.14 mm; 1.65 |
| e2e-01 frame 409: largest sub-step (skin 1.4 mm); path / net | 8.69 mm (in the first 1/16); 1.005 | 0.16 mm; 1.51 |
| e2e-03 frames 25 and 26: largest sub-step (skin 6.8 and 9.1 mm); path / net | §8.9: 5.33 and 6.41 mm | 2.88 and 3.09 mm; 1.53 and 2.14 |
| bisection of the stack's worst steps (22 halvings) | continuous (e2e-02 f27, e2e-01 f409) | continuous at e2e-02 f27 (Part IV's worst), e2e-03 f26, e2e-01 f27; at e2e-02 f28 and e2e-03 f25 only `tension-relax`'s µm jump (§9.1) |

Reading:

- 3.0.0 is continuous wherever it was bisected, and its gain is bounded (≤ 5.8 at the 2.0.0 worst points, against
  35): the measured cause is gone, not filtered. Its frame steps are 1.4–1.9 × smaller and it is 3.8 × faster.
- It is still steep where the legs pass each other at speed: on e2e-03 frames 25–26 a 10.4 mm correction appears and
  disappears in two frames while the inner thigh moves 80 mm per frame. That is a fast deep contact in the input
  sampled at 30 fps, not a discontinuity (bisected continuous, path over net change 1.5–2.1).
- **It corrects much less.** On the tracks 2.0.0 leaves 20.2 and 1.9 of 69.0 and 84.5 mean intersecting pairs (e2e-02,
  e2e-03); 3.0.0 leaves 63.3 and 64.9. Its pushes are smaller and smoother, and the measure it pushes against (a
  kernel-mean radius) is not the other surface. In the C10 mirror (16 bodies × 6 poses × 4 checks) the stack with 3.0.0 passes **337 of 384**
  (DQS alone 326, default 2.0.0 379, §8.5): it leaves many new intersections that 2.0.0 removes (surfaces that are not star-shaped about the segment axis, as a belly fold in
  a deep sit or the armpit, keep pairs), and it adds two folded-face failures in `sit` against DQS (ctrl-face-broad-strong
  9 → 11, testbed-security-heavy 17 → 23; references 9 and 17). It is therefore **not** made the default.

### 9.3 Determinism and state

`deformPose()` holds no state in either version: a frame's result is a function of its pose. Tested for 3.0.0
(`tests/deformation-contact3.test.ts`): forward and reverse evaluation of a sweep are bit-identical, a fresh
`prepareBody` gives identical output, and the profile cache (`contact3For`, keyed by the options that shape it, a
`WeakMap` on the prepared body) cannot change a result, only skip rebuilding the segment table. No warm start, filter or
per-sequence state was added, so lag, drift, order dependence, seeking and reset (the brief's §0.3 list) cannot arise
in the deformation engine; the Part V engine's own temporal state (hair and secondary motion) is checkpointed and
tested separately ([character-detail](../character-detail/README.md)).

### 9.4 Safe boundary for Part V

Part V's appearance work never consumes corrected or engine-skinned positions:

1. **What it reads.** Bone frames of the motion engine's tracks (forward kinematics: head, neck, jaw, eye frames) and
   head geometry exported from Blender with the production skinning (`src/engines/character-detail/blender/head_export.py`).
2. **No corrective moves the head region.** `partOfBone` maps the neck, head, jaw, eye and face bones to the part
   `head`; `tension-relax` and `skin-contact` act only on the other parts, and 3.0.0's head vertices do not test.
   Measured on every frame of the three tracks for both stacks: largest correction and largest change in the `head`
   region exactly 0 mm. Unit test: 'never moves the head (the Part V safe boundary), with either version' in
   `tests/deformation-contact3.test.ts`.
3. **Enforced.** `tests/character-detail-boundary.test.ts` parses every import of `src/engines/character-detail/` and
   fails if it uses anything from the deformation engine other than pure geometry utilities (triangle intersection,
   topology, the bone-to-part map), or anything from the render runtime or Cycles.

So H1 cannot contaminate Part V results, whichever corrective stack is selected. It stays open for any later work that
consumes corrected body positions (renderer integration, Part VI).

### 9.5 Status after Part V

| criterion | after Part IV | after Part V |
| --- | --- | --- |
| H1 | FAIL for animation | **FAIL for animation (default stack, unchanged).** Cause measured (§9.1). Experimental 3.0.0: continuous, bounded gain, smaller steps, but C10 337 of 384, not default. Part V protected by the boundary (§9.4) |
| H2 | PARTIAL (located, not explained) | PASS for the measured worst steps of the three tracks: each explained by vertex, corrective and mechanism (§9.1–9.2), including the µm `tension-relax` jump; frames not probed individually are not claimed |
| H3 | PASS (one machine; two fixtures and the motion track on CI) | unchanged; 3.0.0 bit-repeatable on one machine (test), no cross-machine hash pinned for it |
