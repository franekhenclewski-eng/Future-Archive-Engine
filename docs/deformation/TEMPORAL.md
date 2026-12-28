# Temporal stability of the corrections (Stage III Part III; Part IV fix in §8)

Stage III Parts III to VI are work inside global stage 4.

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

**Round A (§10).** A pass/fail criterion for H1 was written before measuring and applied to every stack; a surface
contact corrective (`skin-contact` 4.0.0) and a continuous `tension-relax` (3.0.0) were built and measured as opt-in
stacks. **No measured stack passes H1**: the default fails 7 of 8 probed worst steps, the best new stack (S4) 1 of 7
(a hip-crease vertex, relative gain 1.60) but leaves more intersections than the default, and the stack that is more
effective than the default (S42) fails 4 of 8. The default is unchanged. **Round C (§10.11)** made one bounded
attempt at the hip crease: smoothing the partner surface's normal (a scratch `skin-contact` 4.1.0) gives the first
stacks that pass the H1 criterion at every probed step, but they leave more intersections than the default on every
track and add one or two C10 folds, so nothing from it was committed. **Round F (§10.12)** committed that partner
normal as the EXPERIMENTAL, opt-in `skin-contact` 4.1.0 (never the default; Round C's numbers reproduced with the real
CLI), made one bounded effectiveness attempt (no stack passed H1 and matched the default's effectiveness), and
corrected the head test, test counts, the bit-identity claim and the cost ratios of Round A. H1 stays FAIL for every
default stack; the default is unchanged. **Round G (§10.13)** measured that the default `skin-contact` 2.0.0 moves head
vertices on one of 96 C10 poses (1.85 mm, neck against upper torso) and added the opt-in `skin-contact` 2.1.0, 2.0.0
with the head pinned (bit-identical to 2.0.0 on 95 of 96 C10 poses; on the one pose where 2.0.0 moves the head,
non-head vertices also differ, by up to 1.9247 mm); making it the default is an owner decision.

**Part VI (§11).** Engine 0.6.0 has a new default stack with `skin-contact` 2.1.0 as its contact stage, still solved for
every pose. The correctives were also evaluated at whole frames only and blended over time. Four variants of that blend
were judged by a rule committed before any whole track was run, and none passes it: the best lowers the largest change per
frame by about a third, but it adds contact pairs on two of three bodies and moves the correction where the skin stands
still. It was opt-in in 0.6.0 (`--temporal key-blend`) and is removed in 0.7.0. With 0.6.0 H1 stays **FAIL**.

**Part VI, second attempt (§12).** Engine 0.7.0 keeps the correction solved for each frame and only limits how fast it
may change: from one frame to the next by at most 0.8 of the skin's largest motion, and at most 8 mm. By the same
rule, unchanged, the first candidate passes on all three tracks: the largest change falls from 12.96, 25.85 and 17.48
mm to 8.00 mm with no more contact pairs, depth or folds, and **H1 passes** there. A review found that its one budget
for the whole body lets a correction go on skin that stands still while another limb moves (§12.8). Candidate 4 gives
every vertex the budget of the skin within 50 mm of it, passes the same rule and is the default on a track (§12.9).
Large steps are smaller, hardly fewer, and between two frames contact is not solved (§12.6). On a fourth motion, which
is no part of the rule, all clauses but one hold; the mean depth is 0.006 % above the yardstick (§12.10).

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
2. **No corrective moves the head region on the measured tracks.** `partOfBone` maps the neck, head, jaw, eye and
   face bones to the part `head`. `tension-relax` acts only on its own bones (`spine05`, `pelvis`, `upperleg01`,
   `root`) and 3.0.0's head vertices do not test. Measured on every frame of the three tracks for both stacks: largest
   correction and largest change in the `head` region exactly 0 mm. *Corrected in Round F (§10.7):* that holds by rule
   only for `tension-relax`, `skin-contact` 3.0.0 and 4.x. `skin-contact` 2.0.0, the default, has no head rule: it
   pushes both triangles of every new intersecting pair, and with a forearm pressed into the head it moves head
   vertices (7.7 mm at 5 mm of overlap; `tests/deformation-head-boundary.test.ts`). The 0 mm on the tracks holds
   because nothing reaches the head there. The thigh-fixture test cited here before could not fail (its head triangle
   is out of every partner's reach) and was replaced by that test. *Round G (§10.13):* on the C10 poses the default
   moves head vertices on one of 96 (bench-05-muscular-female `reach`, 12 `neck01` vertices, 1.85 mm); the opt-in
   `skin-contact` 2.1.0 is 2.0.0 with the head pinned. Item 1 is what keeps Part V's output unaffected either way.
3. **Enforced.** `tests/character-detail-boundary.test.ts` parses every import of `src/engines/character-detail/` and
   fails if it uses anything from the deformation engine other than pure geometry utilities (triangle intersection,
   topology, the bone-to-part map), or anything from the render runtime or Cycles.

So H1 cannot contaminate Part V results, whichever corrective stack is selected: item 3, not item 2, is what
guarantees it. It stays open for any later work that
consumes corrected body positions (renderer integration, Part VI).

### 9.5 Status after Part V

| criterion | after Part IV | after Part V |
| --- | --- | --- |
| H1 | FAIL for animation | **FAIL for animation (default stack, unchanged).** Cause measured (§9.1). Experimental 3.0.0: continuous, bounded gain, smaller steps, but C10 337 of 384, not default. Part V protected by the boundary (§9.4) |
| H2 | PARTIAL (located, not explained) | PASS for the measured worst steps of the three tracks: each explained by vertex, corrective and mechanism (§9.1–9.2), including the µm `tension-relax` jump; frames not probed individually are not claimed |
| H3 | PASS (one machine; two fixtures and the motion track on CI) | unchanged; 3.0.0 bit-repeatable on one machine (test), no cross-machine hash pinned for it |

## 10. Round A: an H1 criterion, `skin-contact` 4.0.0 and `tension-relax` 3.0.0

§9 left two facts: the default stack's `skin-contact` 2.0.0 is effective but its correction moves up to 35 × faster
than the skin on animation (§9.1), and 3.0.0 is continuous but corrects far less (§9.2). This round wrote down a
pass/fail criterion for H1 before measuring anything new (§10.1), built a contact corrective that measures depth
against the partner's actual skinned surface in a fixed number of passes (`skin-contact` 4.0.0) and a continuous
version of `tension-relax` (3.0.0), and measured four stacks with the same probes, tracks and C10 checks. Nothing in
the default stack changed: `DEFAULT_CORRECTIVES` is still `tension-relax@2.0.0` + `skin-contact@2.0.0`, the engine
stays disabled by default and no production stage, ARCHIVE film, skinning default, DQS or joint-volume setting was
touched. Decision record: the amendment of [ADR-028](adr/ADR-028-volumetric-contact-and-safe-boundary.md).

Stacks (all selectable with `--correctives`; the names are this section's shorthand):

| name | stack | role |
| --- | --- | --- |
| 2.0.0 | `tension-relax@2.0.0,skin-contact@2.0.0` | the validation default, unchanged |
| 3.0.0 | `tension-relax@2.0.0,skin-contact@3.0.0` | Part V's experiment (§9.2) |
| S4 | `tension-relax@3.0.0,skin-contact@4.0.0` | the new corrective alone |
| S42 | `tension-relax@3.0.0,skin-contact@4.0.0,skin-contact@2.0.0` | 4.0.0 for the deep contact, then 2.0.0 on what is left |

- Code: `src/engines/deformation/correctives/contact4.ts` (`skin-contact` 4.0.0, method in its header),
  `correctives/tension-relax3.ts` (3.0.0; `tension-relax2.ts` now exports the shared `tensionRelaxCore`, 2.0.0's output
  is bit-identical), `temporal-probe.ts` (`TEMPORAL_PROBE_VERSION` 1.1.0: `deformTrack` counts the intersecting pairs of
  the corrected output, `H1_CRITERION`, `h1StepVerdict`, `h1Step`). CLI: `track … --output-pairs` and
  `h1 <id>:<frame>… [--correctives …] [--write <file>]` in `src/cli/deformation.ts`. Engine manifest 0.4.0, contract
  1.3.0 (additive).
- Tests: `tests/deformation-contact4.test.ts` (15 at Round A, not 16 as this line said until Round F; 20 after Round
  F, §10.12), `tests/deformation-contact3.test.ts` (10 at Round A, 9 after Round F), the shared fixture
  `tests/deformation-thigh-fixture.ts` (the thigh tubes and `legsIn`, moved verbatim out of the 3.0.0 test so both
  files use one copy). The head tests of Round A could not fail (§10.7); Round F replaced them with
  `tests/deformation-head-boundary.test.ts` (4; 9 after Round G and 11 after its follow-up, §10.13) and its fixture `tests/deformation-head-fixture.ts`.
- Data: `benchmarks/motion-track-h1.json` (tracks, H1 probes and C10 tallies of the four stacks; the commands are in
  its `note`).
- Machine: one container, 4 vCPU shared with other agents (load average 15–20 during the runs), Node v22: the times
  are indicative and inflated by the load. The work was finished in a second session (Round C) in the same worktree:
  the S42c0 track on e2e-01 and its probe at frame 419 were measured there, with the same code and commands.

### 10.1 The H1 criterion

Written before any 4.0.0 measurement and applied identically to every stack (`H1_CRITERION` and `h1StepVerdict` in
`temporal-probe.ts`; the thresholds come from what §8.3 and §9.1–9.2 already called a jump, an oscillation and a
too-fast correction):

- **Input.** The motion engine's reference cup track on e2e-01 (446 frames), e2e-02 (91) and e2e-03 (84), root at the
  identity, every frame deformed (as §8.9 and §9; track hashes in the benchmark).
- **Worst steps.** For each stack: the two frame steps with the largest correction change on each track, plus the five
  2.0.0 worst points of §9 (e2e-02 frames 27 and 28, e2e-03 frames 25 and 26, e2e-01 frame 409).
- **A worst step passes** iff all of:
  1. *continuity*: bisection of the step over 22 halvings ends `continuous` (the change shrank at least 4× over the
     last four halvings, or is below the 1 µm floor);
  2. *no sub-step carries the frame and no oscillation*: at 16 sub-steps, the largest sub-step is at most 0.25 of the
     sum of the sub-steps, and the path over the net change is at most 2.5 (2.0.0's 3.75 is what §9.1 calls
     oscillating, 3.0.0's 1.5–2.1 what §9.2 calls not);
  3. *the correction moves no faster than the skin*: (a) at each of the 16 sub-steps the largest change of the
     correction is at most that sub-step's largest skin motion, and (c) at the steepest bisected point the relative
     gain over 1/1000 of a frame is at most 1.
- **Track level** (3b): on every frame step of the track, the largest correction change is at most the largest skin
  motion (`summary.maxRelativeChange` ≤ 1).
- **Reported, not thresholded:** the per-vertex local gain (a vertex's correction change over its own skin motion). In
  a sliding contact a vertex that hardly moves is rightly corrected as its partner slides past it.
- **A stack passes H1** if every worst step of every track passes and every track passes 3b.

**Effectiveness**, required of a candidate but not part of H1: C10 mirror (16 bodies × 6 poses × 4 checks) at least
379 of 384 (the default's tally) with no folded-face failure the default does not have, and on each track a mean number
of intersecting pairs on the corrected output no larger than 2.0.0's, counted the same way for every stack
(`deformTrack … outputPairs`, every pair outside the bind pairs, including pairs inside one hand, which no version
corrects; the count without the within-hand pairs is shown too).

### 10.2 What was built

**`tension-relax` 3.0.0** removes the micrometre jump of §9.1. 2.0.0's projection divides each vertex's summed edge
corrections by the number of its edges outside their limits, a count that steps by one when an edge reaches its limit.
3.0.0 counts an edge by smoothstep(excess / (`countSoftness` × rest length)), `countSoftness` 0.01, and divides by
max(1, count); nothing else changes. On the hinge fixture of `tests/deformation-temporal.test.ts`, bisecting the fold
from 0.647 to 0.64725 over 22 halvings: 2.0.0 keeps a 0.50 mm step down to 6e-11 of the interval (`jump`), 3.0.0's
change falls below 0.001 mm (`continuous`). Alone in the C10 mirror it scores 327 of 384 (DQS alone 326): it is a
continuity fix, not a corrective of its own.

**`skin-contact` 4.0.0** (method in the header of `correctives/contact4.ts`) keeps what made 2.0.0 effective, contact
measured against the other surface, and drops what made it steep, the iterated pair search:

1. Every vertex and triangle belongs to a contact segment by its dominant bone (head, torso, and per side hand, upper
   arm, forearm, thigh, shin, foot). A vertex tests against the triangles of other segments only, weighted by smooth,
   fixed-per-pair or pose-continuous factors: a junction cut on skin weights (a thigh–torso cut of its own, so the
   hip crease of a sitting body is corrected), incident triangles excluded, a facing ramp on the current normals,
   and a bind-pose rule that drops the far side of the same limb (a wrist seen from the forearm). The hands and the
   head do not move and act as fixed partners; head vertices never test.
2. Depth: for each partner triangle within reach, the exact closest point and the signed distance along its normal;
   the surface estimate is a soft closest-point blend (Gaussian × compact support), so neither the depth nor its
   direction switches where the closest point crosses an edge. One measurement reaches the deepest vertex, which is
   what 2.0.0's iterations do one crossing line at a time.
3. Push: half the depth each side against a moving partner, all of it against a fixed one, plus a 3 mm clearance
   that fades out for skin weighted to its partner's segment (crease skin is pushed only once it is inside); a C¹
   onset ramp, a depth window and a tanh saturation; the direction is the mean of the partner's normal and the
   vertex's skinned inward normal, not renormalised.
4. Linear smoothing, the fold guard and the edge guard of 2.0.0, as smooth hold factors.
5. Steps 1–4 run three times, a fixed number. Each pass measures what the previous one left, so the passes do not
   multiply each other's response the way 2.0.0's iterations do. No state is kept between calls.

It does not correct a segment against itself (a torso fold at the groin or the belly), which 2.0.0's pair push
reaches. That is what S42 is for: 4.0.0 first, so the deep contact is gone before 2.0.0 runs, then 2.0.0 on the
shallow residual, where its iterations have nothing deep to march into (its gain is measured below, not assumed).

On the thigh fixture of `tests/deformation-thigh-fixture.ts` (two tubes pressed together by rotating the legs in;
`correctionAt` on one corrective; session script, numbers in the test comments):

| legs in | pairs, skinned → 4.0.0 | → 2.0.0 | largest correction 4.0.0 / 2.0.0 |
| --- | --- | --- | --- |
| 7° | 42 → 5 | 42 → 5 | 3.76 / 2.94 mm |
| 7.5° | 67 → 7 | 67 → 28 | 8.25 / 9.89 mm |
| 8° | 83 → 50 | 83 → 24 | 14.25 / 25.19 mm |
| 10° | 100 → 129 | 100 → 43 | 31.22 / 31.60 mm |
| 12° | 116 → 143 | 116 → 80 | 26.69 / 34.72 mm |

Relative gain at 8° (δ = 0.01°): 1.69 for 4.0.0, 7.81 for 2.0.0; halving the sweep step from 0.5° to 0.25° takes
4.0.0's largest step from 6.00 to 3.48 mm (ratio 0.58; 2.0.0 0.82). Beyond 8° on this fixture 4.0.0 gets worse, not
better: the tubes overlap by more than the depth window and the push creates new crossings (129 and 143 pairs against
100 and 116). On the body tracks of §10.5, S42 leaves fewer pairs than 2.0.0 on all three, so they do not show that
regime for it; a deeper input could.

### 10.3 Development: what was tried and dropped

Every step below was measured in this round with the C10 mirror (session script `c10pairs.mts` over the stored rig
exports, the mirror's `measureC10Pose`) or the `h1` command; the final defaults are the result. Tallies on a subset of
bodies are marked as such.

| change tried | measured | outcome |
| --- | --- | --- |
| partners by skin-weight overlap only (first draft) | many false pushes between skin of one limb | replaced by segments, a junction cut and a per-segment grid |
| a bind-pose "in front" rule instead of the junction cut | false pushes at the wrist (17.8 mm, metacarpal against wrist) and torso against upper arm | dropped, junction cut kept |
| hands as moving segments | e2e-03 `P0` 564 and `stand` 263 new intersections against references 560 and 260 (finger pairs) | hands made fixed partners (`fixedSegments`) |
| fixed hands without clearance | fingers left through the coarse thigh triangles | 3 mm clearance against fixed partners |
| no edge guard | e2e-03 `walk` edge max 2.1076 → 2.6455 and edge-min breaks | 2.0.0's edge guard added (`edgeSoftness` 0.05, `guardSoftness` 0.1) |
| one junction cut for all torso pairs (0.15, 0.5, 1) | 0.5 and 1 break `reach`/`overhead` folds (bench-01 `reach` 0 → 3, bench-02 `P0` 22 → 24; 9-body subset) | a separate thigh–torso cut, `hipCut` 0.5 |
| `hipCut` 0.15 | 372 of 384 | 0.5 (379–380) |
| direction `partner` | relative gain 1.44 and 1.84 at e2e-02 frames 27 and 28 (H1 3c fails) | dropped |
| direction `own` (current vertex normal) | relative gain 12.5 (crumpled normals turn fast); mirror 380 with a `sit` fold break (testbed-security-heavy 17 → 18) | dropped |
| direction `skinned` | frame 27 passes, frame 28 sub-step ratio 1.16–1.20 (groin vertex 10985); mirror 379 with a `sit` fold break (testbed-security-heavy 17 → 19) | dropped |
| direction `mixed` (mean of partner and skinned normals) | passes e2e-02 frames 27 and 28; no `sit` fold break | **kept** |
| a fold guard in `tension-relax` 3.0.0 | `tension-relax` 3.0.0 alone: many `sit` folds 9 → 17 | removed: 3.0.0 differs from 2.0.0 only in the count |
| self-contact within a segment (`selfNear`, for the groin and belly folds) | foot-against-foot pairs rose to 154; torso pairs not reduced | reverted |
| no clearance against moving partners (`mobileClearance` 0) | e2e-02 frame 20: 263 pairs on the output against 197 skinned | 3 mm kept |
| clearance at crease skin (`clearanceCut` 0) | 11 new torso–torso pairs at the groin of standing frames (e2e-02 frames 0 and 75–90); track means 25.41 (e2e-02) and 6.37 (e2e-03) | `clearanceCut` 0.3 by default; with 0, see S42c0 in §10.6 |

What the variants share: every one that changed which skin counts as a partner moved the C10 tally by a few checks
and the gain at the worst steps by up to an order of magnitude; the direction mattered most for the gain, the cuts
for C10.

### 10.4 C10

**Mirror** (16 bodies × 6 poses × 4 checks; `OUT=<file> npx tsx <session>/c10pairs.mts <stack> [options]`, the
mirror's `measureC10Pose` on the stored rig exports with DQS; ms per pose under the shared load):

| stack | passes of 384 | ms per pose | checks failing |
| --- | --- | --- | --- |
| DQS, no corrective | 326 | 4 | 58 |
| 2.0.0 (default) | **379** | 487 | bench-02 `P0` new intersections 368 (ref. 366); bench-02 `walk` edge min; bench-05 `reach` folds 0 → 1 (made by the stack); bench-06 `P0` new intersections 390 (388); bench-06 `reach` folds 2 (0) |
| 3.0.0 | 337 | 199 | 47, among them `sit` folds ctrl-face-broad-strong 9 → 11 and testbed-security-heavy 17 → 23 (made by the stack) |
| S4 | **380** | 2090 | bench-02 `P0` new intersections; bench-04 `sit` edge min 0.062 → 0.0639 (DQS fails it too; limit = ref. × 0.85); bench-06 `P0` new intersections; bench-06 `reach` folds 2 (0) |
| S42 | **380** | 3218 | bench-02 `P0` new intersections; bench-05 `reach` folds 0 → 1 (the default's own failure, made by its 2.0.0 stage); bench-06 `P0` new intersections; bench-06 `reach` folds 2 (0) |
| S42c0 | **380** | 6057 | the same four as S42 (measured during the heaviest load of the round, hence the time) |

(Round F: the ms-per-pose column comes from separate runs at different times under a varying load and does not compare
the stacks; §10.9 has a back-to-back measurement.)

S4 and S42 meet the effectiveness bar (≥ 379, and no folded-face failure the default does not have: S4 has none of the
default's made failures, S42 the same one). The `P0` and bench-06 `reach` failures are DQS's and no stack removes them.

**Authoritative measure (Blender 5.0.1, `body_gen.deformation`)** on the three e2e bodies. Positions written by
`runDeformation` with DQS on the six C10 poses (session script `blender-run.mts <tag> <stack> <ids>` into
`output/_roundA-h1-corrective/blender/<tag>/<id>`), then
`FAE_MAKEHUMAN_DIR=<main checkout>/assets/cache/makehuman npm run deformation -- measure <id> --run <that dir>` (the
worktree has no MakeHuman cache; the variable is `mh.py`'s documented override). Blender re-measured the stored
generated and reference values identically for every body.

| stack | e2e-01 | e2e-02 | e2e-03 | total of 72 |
| --- | --- | --- | --- | --- |
| DQS, no corrective | 18 | 20 | 18 | 56 |
| 2.0.0 | 24 | 24 | 23 | 71 |
| S4 | 24 | 24 | 23 | 71 |
| S42 | 24 | 24 | 23 | 71 |

The one failure is the same for every stack: e2e-03 `P0` new intersections 666 → 560 against a reference of 559,
finger pairs that no version corrects (§8.5). Where the stacks differ the values are inside the limits: e2e-01 `sit`
folds 11 → 5 (2.0.0), 9 (S4), 7 (S42), reference 9; `sit` new intersections 267, 303, 265 (reference 325); e2e-03
`sit` new intersections 274, 292, 282 (reference 302); e2e-02 `sit` edge min 0.1744, 0.1579, 0.188.

### 10.5 Tracks

`npm run deformation -- track <id> --correctives <stack> [--options <json>] --output-pairs --write <file>`, every
frame, root at the identity, track hashes e2e-02 `5d8dcaa8034630724e7a17d2`, e2e-03 `4ca140fb0e2db01326f33cb9`,
e2e-01 `a4e2f2baed7799ea0ebc4aac` (as §9). "Change" is the largest change of any vertex's correction between
consecutive frames; "rel." the largest ratio of that change to the largest skin motion of the step (criterion 3b);
"pairs" the mean intersecting pairs on the corrected output (bind pairs excluded; in brackets without the pairs inside
one hand); the skinned input has 69.0 (e2e-02), 84.5 (e2e-03) and 147.8 (21.1) (e2e-01) (§9.2). Milliseconds per
frame are indicative only: the runs shared 4 vCPU with other jobs at a load average of 15–20.

| body | stack | largest change | 90th pct. | steps > 5 / 1 mm | rel. (3b) | largest correction | pairs | ms per frame | worst steps |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-02 | 2.0.0 | 25.854 | 13.882 | 33 / 51 | 0.3975 | 38.12 | 20.2 (20.2) | 1614 | f28, f29 |
| e2e-02 | 3.0.0 | 17.359 | 7.81 | 15 / 48 | 0.2055 | 23.33 | 63.26 (63.26) | 440 | f28, f27 |
| e2e-02 | S4 | 21.815 | 10.421 | 20 / 53 | 0.2697 | 28.18 | 25.89 (25.89) | 729 | f28, f27 |
| e2e-02 | S42 | 21.815 | 10.421 | 25 / 53 | 0.2906 | 28.18 | 18.02 (18.02) | 1405 | f28, f27 |
| e2e-02 | S42c0 | 21.815 | 10.621 | 27 / 61 | 0.7002 | 28.18 | 24.34 (24.34) | 5800 | f28, f27 |
| e2e-03 | 2.0.0 | 17.481 | 6.265 | 13 / 27 | 0.3247 | 17.48 | 1.88 (1.88) | 1216 | f25, f26 |
| e2e-03 | 3.0.0 | 10.367 | 2.653 | 5 / 25 | 0.21 | 10.37 | 64.92 (64.92) | 504 | f25, f26 |
| e2e-03 | S4 | 14.12 | 4.127 | 8 / 43 | 0.2993 | 14.12 | 7.17 (7.17) | 867 | f25, f26 |
| e2e-03 | S42 | 14.12 | 4.127 | 8 / 43 | 0.2993 | 14.12 | 1.68 (1.68) | 3405 | f25, f26 |
| e2e-03 | S42c0 | 14.12 | 4.564 | 8 / 43 | 0.2993 | 14.12 | 1.73 (1.73) | 1831 | f25, f26 |
| e2e-01 | 2.0.0 | 12.954 | 2.528 | 18 / 110 | 0.8797 | 17.25 | 130.01 (3.33) | 1179 | f27, f26 |
| e2e-01 | 3.0.0 | 9.309 | 1.38 | 4 / 75 | 0.1266 | 12.58 | 145.94 (19.26) | 387 | f27, f26 |
| e2e-01 | S4 | 12.157 | 1.836 | 10 / 95 | 0.3868 | 14.9 | 137.86 (11.18) | 1234 | f27, f26 |
| e2e-01 | S42 | 12.157 | 2.114 | 12 / 105 | 0.3868 | 17.95 | 128.55 (1.87) | 1793 | f27, f419 |
| e2e-01 | S42c0 | 12.157 | 2.11 | 12 / 111 | 0.2853 | 17.95 | 128.79 (2.11) | 1217 | f27, f419 |

Reading:

- **Per-frame change.** Every new stack changes less per frame than 2.0.0 on every track (largest change 21.8 against
  25.9 mm on e2e-02, 14.1 against 17.5 on e2e-03, 12.2 against 13.0 on e2e-01; 90th percentile 10.4 against 13.9 and
  4.1 against 6.3) and more than 3.0.0, which corrects less. Criterion 3b holds for every stack on every track (largest
  ratio 0.88, 2.0.0 on e2e-01).
- **Effectiveness on the tracks.** S4 leaves more pairs than 2.0.0 on all three (25.89 against 20.2; 7.17 against
  1.88; 137.86 against 130.01, and 11.18 against 3.33 without the within-hand pairs): it does not reach the torso's own
  folds at the groin and belly, and leaves some thigh–torso pairs. S42 leaves fewer than 2.0.0 on all three (18.02,
  1.68, 128.55 and 1.87): the 2.0.0 stage removes that residual.
- **The head** is never moved: largest correction and change in the `head` region 0 mm on every frame of every track
  above. (Round F, §10.7: measured on these tracks; it is a rule only for `tension-relax`, `skin-contact` 3.0.0 and
  4.x, and 2.0.0 moves head vertices when a limb presses into the head. Round G, §10.13: also on one C10 pose, and the
  rule now also holds for the opt-in 2.1.0.)

### 10.6 H1 at the worst steps

`npm run deformation -- h1 <id>:<frame>… --correctives <stack> [--options <json>] --write <file>` (one `h1Step` per
step: bisection over 22 halvings, `continuous` when the change keeps shrinking (at least 4× over the last four
halvings) or falls below 1 µm; 16 sub-steps; gain over 1/1000 of a frame at the steepest bisected point).
Columns: the bisection verdict and its last change; share of the largest sub-step; path over net change; the largest
sub-step correction change over that sub-step's skin motion (3a); the relative gain (3c); the largest local gain and
its vertex (reported only); the verdict. Steps probed: each stack's two worst steps per track (§10.5) and the five
2.0.0 points of §9.

| stack | step | bisection | share | path / net | sub-step ratio | relative gain | local gain | verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2.0.0 | e2e-01 f26 | jump (2.77 µm) | 0.0901 | 1.882 | 0.582 | 1.4441 | 12.195 (v4466) | FAIL: continuity, relativeGain |
| 2.0.0 | e2e-01 f27 | continuous (0.14 µm) | 0.094 | 1.631 | 0.4962 | 0.8651 | 19.1 (v6740) | PASS |
| 2.0.0 | e2e-01 f409 | continuous (0.78 µm) | 0.7858 | 1.005 | 6.0334 | 20.0516 | 34.847 (v3398) | FAIL: share, subStepRatio, relativeGain |
| 2.0.0 | e2e-02 f27 | continuous (0.25 µm) | 0.1022 | 3.752 | 2.5152 | 4.1788 | 84.531 (v4371) | FAIL: pathOverNet, subStepRatio, relativeGain |
| 2.0.0 | e2e-02 f28 | continuous (0.88 µm) | 0.1006 | 1.907 | 1.4258 | 7.4129 | 108.609 (v6399) | FAIL: subStepRatio, relativeGain |
| 2.0.0 | e2e-02 f29 | jump (1.09 µm) | 0.1011 | 1.162 | 0.665 | 2.601 | 51.302 (v6739) | FAIL: continuity, relativeGain |
| 2.0.0 | e2e-03 f25 | jump (6.35 µm) | 0.1175 | 1.158 | 0.8098 | 1.9677 | 19.924 (v4561) | FAIL: continuity, relativeGain |
| 2.0.0 | e2e-03 f26 | continuous (0.16 µm) | 0.1198 | 1.348 | 0.7084 | 2.0985 | 40.557 (v4581) | FAIL: relativeGain |
| 3.0.0 | e2e-01 f26 | continuous (0.96 µm) | 0.0764 | 1.111 | 0.1553 | 0.1779 | 1.514 (v6400) | PASS |
| 3.0.0 | e2e-01 f27 | continuous (0.10 µm) | 0.0742 | 1.048 | 0.1196 | 0.1071 | 2.348 (v6740) | PASS |
| 3.0.0 | e2e-01 f409 | continuous (0.00 µm) | 0.1357 | 1.51 | 0.1099 | 0.1123 | 0 (v-1) | PASS |
| 3.0.0 | e2e-02 f27 | jump (1.34 µm) | 0.1021 | 1.992 | 0.8223 | 0.7156 | 5.05 (v4561) | FAIL: continuity |
| 3.0.0 | e2e-02 f28 | jump (1.49 µm) | 0.1151 | 1.65 | 0.5687 | 0.4071 | 5.01 (v4580) | FAIL: continuity |
| 3.0.0 | e2e-03 f25 | jump (7.66 µm) | 0.1001 | 1.526 | 0.4367 | 0.3918 | 3.696 (v4619) | FAIL: continuity |
| 3.0.0 | e2e-03 f26 | continuous (0.02 µm) | 0.0918 | 2.143 | 0.3408 | 0.2437 | 6.976 (v4618) | PASS |
| S4 | e2e-01 f26 | continuous (0.07 µm) | 0.2148 | 2.133 | 1.0445 | 1.5998 | 7.867 (v11049) | FAIL: subStepRatio, relativeGain |
| S4 | e2e-01 f27 | continuous (0.01 µm) | 0.1839 | 1.047 | 0.4526 | 0.1469 | 2.949 (v4504) | PASS |
| S4 | e2e-01 f409 | continuous (0.00 µm) | 0.1064 | 1.094 | 0.0677 | 0.0683 | 0 (v-1) | PASS |
| S4 | e2e-02 f27 | continuous (0.01 µm) | 0.1443 | 1.023 | 0.7706 | 0.3348 | 22.265 (v4374) | PASS |
| S4 | e2e-02 f28 | continuous (0.02 µm) | 0.0757 | 1.035 | 0.2952 | 0.269 | 4.112 (v4524) | PASS |
| S4 | e2e-03 f25 | continuous (0.02 µm) | 0.0913 | 1.113 | 0.4278 | 0.4017 | 3.813 (v4619) | PASS |
| S4 | e2e-03 f26 | continuous (0.08 µm) | 0.0755 | 1.375 | 0.2466 | 0.9961 | 6.437 (v4600) | PASS |
| S42 | e2e-01 f26 | continuous (0.07 µm) | 0.1956 | 2.133 | 1.0445 | 1.5998 | 56.05 (v4376) | FAIL: subStepRatio, relativeGain |
| S42 | e2e-01 f27 | continuous (0.01 µm) | 0.1795 | 1.047 | 0.5245 | 0.1469 | 2.949 (v4504) | PASS |
| S42 | e2e-01 f409 | continuous (0.02 µm) | 0.2265 | 1.268 | 0.8878 | 1.5811 | 2.875 (v3880) | FAIL: relativeGain |
| S42 | e2e-01 f419 | continuous (0.09 µm) | 0.1897 | 1.151 | 0.7384 | 2.2776 | 5.48 (v3364) | FAIL: relativeGain |
| S42 | e2e-02 f27 | continuous (6.49 µm) | 0.2087 | 1.27 | 1.6792 | 40.4544 | 2628.409 (v4376) | FAIL: subStepRatio, relativeGain |
| S42 | e2e-02 f28 | continuous (0.02 µm) | 0.0757 | 1.035 | 0.2952 | 0.3665 | 45.802 (v4371) | PASS |
| S42 | e2e-03 f25 | continuous (0.02 µm) | 0.0917 | 1.113 | 0.4278 | 0.4017 | 3.813 (v4619) | PASS |
| S42 | e2e-03 f26 | continuous (0.08 µm) | 0.0755 | 1.375 | 0.2466 | 0.9961 | 6.437 (v4600) | PASS |
| S42c0 | e2e-01 f26 | continuous (0.05 µm) | 0.1316 | 1.472 | 0.592 | 1.0166 | 131.503 (v4373) | FAIL: relativeGain |
| S42c0 | e2e-01 f27 | continuous (0.40 µm) | 0.2211 | 1.17 | 0.8067 | 4.7421 | 369.747 (v4371) | FAIL: relativeGain |
| S42c0 | e2e-01 f409 | continuous (0.02 µm) | 0.2369 | 1.262 | 0.9305 | 1.6001 | 2.91 (v3880) | FAIL: relativeGain |
| S42c0 | e2e-01 f419 | continuous (0.09 µm) | 0.1852 | 1.178 | 0.7323 | 2.4203 | 5.824 (v3364) | FAIL: relativeGain |
| S42c0 | e2e-02 f27 | continuous (0.01 µm) | 0.1323 | 1.023 | 0.6218 | 0.308 | 1.638 (v6742) | PASS |
| S42c0 | e2e-02 f28 | continuous (0.30 µm) | 0.1449 | 1.035 | 0.6168 | 5.0665 | 632.129 (v4371) | FAIL: relativeGain |
| S42c0 | e2e-03 f25 | continuous (0.02 µm) | 0.0917 | 1.113 | 0.4278 | 0.4017 | 3.813 (v4619) | PASS |
| S42c0 | e2e-03 f26 | continuous (0.08 µm) | 0.0755 | 1.375 | 0.2466 | 0.9961 | 6.437 (v4600) | PASS |
| S4, `guardSoftness` 0.3 | e2e-01 f26 | continuous (0.08 µm) | 0.2187 | 1.592 | 0.8865 | 1.6041 | 7.888 (v11049) | FAIL: relativeGain |
| S4, `foldCos` −2 | e2e-01 f26 | continuous (0.08 µm) | 0.2302 | 1.383 | 0.8562 | 1.7683 | 8.695 (v11049) | FAIL: relativeGain |

S42c0 is S42 with `--options '{"skin-contact":{"clearanceCut":0}}'` (4.0.0 keeps its clearance at crease skin). It was
measured after S42 failed at e2e-02 frame 27, to test the cause (below); it was probed at the seven steps probed for S4
(e2e-02 frames 27 and 28, e2e-03 frames 25 and 26, e2e-01 frames 26, 27 and 409) and, once its e2e-01 track was
measured (Round C), at its own second-worst e2e-01 step, frame 419: eight steps, its own two worst on every track
included.

**Per stack** (criterion of §10.1, the same for all):

- **2.0.0: FAIL**, at 7 of the 8 probed steps. Its gain is the measured cause of §9.1: relative gains 1.4–20, local
  gains 12–109, the sub-step ratio 2.5 and path over net change 3.75 at e2e-02 frame 27, a sub-step carrying 0.79 of the
  frame at e2e-01 frame 409, and micrometre jumps (1.1, 2.8 and 6.4 µm; §9.1 traces this kind to `tension-relax` 2.0.0).
- **3.0.0: FAIL**, only by continuity: at e2e-02 frames 27 and 28 and e2e-03 frame 25 the bisection keeps
  `tension-relax` 2.0.0's jump (1.34, 1.49 and 7.66 µm, the jump §9.1 describes). Every other part passes at every
  step (relative gain ≤ 0.72, sub-step ratio ≤ 0.82). The jump is what `tension-relax` 3.0.0 removes; the stack
  `tension-relax@3.0.0,skin-contact@3.0.0` was not measured on the tracks in this round, so no claim is made for it.
  3.0.0 fails the effectiveness bar by far (C10 337).
- **S4: FAIL at 1 of 7 steps.** e2e-01 frame 26: sub-step ratio 1.04, relative gain 1.60 at vertex 11049
  (`upperleg01.L`, the inner thigh next to the groin). Its partner is the torso (`spine05`), 25 mm deep in the hip
  crease while the leg swings forward; as the thigh leaves the crease the depth falls from 24 to 2 mm in a tenth of a
  frame, faster than any skin moves, because the blended surface of a crease turns as the nearest triangles change.
  Two probes at that step (`probe-*` in the benchmark): a softer fold guard (`guardSoftness` 0.3) and no fold guard
  (`foldCos` −2) both bring the sub-step ratio below 1 (0.89, 0.86) and leave the relative gain at 1.60 and 1.77:
  the fold guard adds to the sub-step change, the crease depth is the gain. Every other step passes, with relative
  gains 0.07–1.00 (e2e-03 frame 26: 0.996). Continuous at every step (bisection ≤ 0.08 µm).
- **S42: FAIL at 4 of 8 steps.** The 2.0.0 stage brings its gain back where 4.0.0 leaves pairs for it to find:
  e2e-02 frame 27 relative gain 40.5, local gain 2628 at vertex 4376 (groin crease), sub-step ratio 1.68; e2e-01
  frames 26 (as S4), 409 (1.58) and 419 (2.28). It passes e2e-02 frame 28, e2e-03 frames 25 and 26 and e2e-01 frame 27.
- **S42c0: FAIL at 5 of 8 steps.** It passes e2e-02 frame 27 (relative gain 0.31, local 1.6): with the clearance kept at
  crease skin, 4.0.0 leaves the crease apart there and the 2.0.0 stage has nothing at that step to march into. It does
  not remove the gain, it moves it: S42c0 fails at e2e-02 frame 28 (relative gain 5.07, local 632 at vertex 4371) and
  e2e-01 frame 27 (4.74, local 370 at vertex 4371), two steps S42 passes, and at e2e-01 frames 26 (1.02, local 132 at
  vertex 4373), 409 (1.60, as S42, at vertex 3880 of the right upper arm) and 419 (2.42, at vertex 3364 of the right
  forearm, S42's 2.28 at the same vertex): 5 of 8. Vertices 4371 and 4373, like S42's
  4376, are midline pelvis vertices (`spine05`) at the groin; 4371 is also where 2.0.0 alone has its largest local gain
  at e2e-02 frame 27 (84.5). Vertices 3880 and 3364 are the two sides of the right elbow crease (upper arm against
  forearm) while the arm lifts the cup. S42c0 also leaves more pairs than 2.0.0 on e2e-02 (24.34 against 20.2) and has
  the largest ratio 3b of the new stacks there (0.70); on e2e-03 and e2e-01 it leaves fewer (1.73 against 1.88, 128.79
  against 130.01).

### 10.7 Determinism, state and the head

- **The default stack's output is unchanged.** `tension-relax` 2.0.0 now runs through the shared `tensionRelaxCore`
  with `countSoftness` 0, where the count is `cnt += 1` and the divisor `cnt`, the same operations in the same order as
  before. Round C compared it bit for bit against a copy of `tension-relax2.ts` from 5db5f42 on the real rig exports
  and reported "400 poses … × default and DQS skinning"; *corrected in Round F:* the schema's default skinning is DQS,
  so both of those passes were DQS, and no other skinning mode was compared. Round F re-ran the comparison on the
  **whole default stack** (`deformPose` with the default config, the 5db5f42 tree against this tree, session script
  `bitident.mts`), over 303 poses per skinning mode (16 bodies × the six C10 poses, and every third frame of the three
  e2e motion tracks, 149 + 30 + 28, root at the identity): **linear 303 of 303 identical** (289 with a correction),
  **dual-quaternion 303 of 303** (286), **hybrid with `hybridDefault` 0.5 303 of 303** (286); hybrid with the
  schema's `hybridDefault` 1 is DQS everywhere and gave DQS's bits (303 of 303). The same script compared
  `tension-relax@3.0.0,skin-contact@4.0.0` (S4) between f4f8f9c and this tree, and 4.0.0 at f4f8f9c with 4.1.0 at
  `normalSweeps` 0 in this tree, over 124 poses per mode (C10 poses and every 23rd track frame): identical in linear,
  dual-quaternion and hybrid 0.5 (S4) and in linear, dual-quaternion and hybrid 1 (4.1.0 with 0 sweeps). Hashes in
  the benchmark (`roundF.bitIdentity`). Test: '2.0.0, now run through tensionRelaxCore, gives the bits of the code
  before that refactor' pins the SHA-256 of 2.0.0 over 20 hinge frames, recorded with the 5db5f42 copy; the pinned
  2.0.0 hashes of §8.4 (`tests/deformation-temporal.test.ts`) still pass.
- **No state.** `deformPose()` is still a function of the pose alone: 4.0.0 and `tension-relax` 3.0.0 keep nothing
  between calls (no warm start, no filter, no per-sequence data). 4.0.0's prepared data (segments, bind-pose far-side
  depths, the bind normals) is cached per prepared body and per option set in a `WeakMap` (`contact4For`), like
  3.0.0's profiles, and only skips a rebuild. Tested in `tests/deformation-contact4.test.ts`: forward and reverse
  evaluation of three poses are bit-identical, and so is a freshly prepared body; `tension-relax` 3.0.0 repeats bit for
  bit.
- **Continuity on the fixtures** (same file): halving the sweep step of the thigh fixture takes 4.0.0's largest step
  from 6.00 to 3.48 mm; relative gain 1.69 at 8° (bounded below 3); sub-step path over net 1.0; bisection
  `continuous`. `tension-relax` 3.0.0 on the hinge: the 0.50 mm jump of 2.0.0 is gone (regression test, below).
- **The head, on the tracks and on a fixture that can fail (corrected in Round F).** On every frame of every track in
  §10.5 the `head` region's largest correction and largest change are exactly 0 mm, for all five stacks (the `regions`
  of each track in the benchmark). Round A's unit tests for the head (in `tests/deformation-contact3.test.ts` and
  `tests/deformation-contact4.test.ts`) used the thigh fixture, whose one head triangle has no partner within reach:
  they passed whatever the code did, so they were removed in Round F. Their replacement,
  `tests/deformation-head-boundary.test.ts`, presses a forearm tube 0–20 mm into a head tube (the forearm moves 2.5–4.7
  mm under 4.x there, so contact is in reach) and asserts 0 mm on every head vertex for `skin-contact` 3.0.0, 4.0.0 and
  4.1.0, alone and after `tension-relax` 3.0.0. It fails when 4.x's head rule is removed (`contact4.ts`
  `(s === head || fixed.has(s) ? 0 : 1)` → `(fixed.has(s) ? 0 : 1)`: "expected 0.0017233211138941856 to be +0") and
  when 3.0.0's tester rule is removed ("expected 0.02039073925477729 to be +0"). **`skin-contact` 2.0.0, the default,
  has no head rule**: on the same fixture it moves head vertices by 7.7, 12.6 and 21.3 mm at 5, 10 and 20 mm of
  overlap; the test pins that (more than 5 mm at 5 and 10 mm) as a known limitation rather than asserting 0, because
  changing the default's output is out of scope. The guarantee "the head is never moved" therefore holds for
  `tension-relax` (any version) and `skin-contact` 3.0.0, 4.0.0 and 4.1.0, and for 2.0.0 only where nothing presses
  into the head (every track frame measured so far). *Round G (§10.13):* not on every C10 pose (1.85 mm on one of
  96), and the opt-in 2.1.0 (2.0.0 with the head pinned) is tested on the same fixture. The boundary test of §9.4 (`tests/character-detail-boundary.test.ts`)
  is unchanged and passes.
- **Regression test for the `tension-relax` fix.** 'removes the jump 2.0.0 has where an edge reaches its limit'
  bisects the hinge with 2.0.0 (`jump`, last step > 0.3 mm) and 3.0.0 (`continuous`, < 0.001 mm). Run against the old
  code (3.0.0 forced to 2.0.0's hard count, `countSoftness` 0, in a temporary copy) it fails with "expected 'jump' to
  be 'continuous'".

### 10.8 Verdict and recommendation

| stack | H1 (§10.1) | C10 mirror | Blender (e2e) | track pairs ≤ 2.0.0 | candidate? |
| --- | --- | --- | --- | --- | --- |
| 2.0.0 (default) | **FAIL** (7 of 8 steps) | 379 | 71 / 72 | (reference) | stays the validation default |
| 3.0.0 | **FAIL** (3 of 7, `tension-relax` 2.0.0's µm jump only) | 337 | not measured | no (63.3, 64.9, 145.9) | no |
| S4 | **FAIL** (1 of 7: e2e-01 frame 26) | 380 | 71 / 72 | no (25.89, 7.17, 137.86) | no |
| S42 | **FAIL** (4 of 8) | 380 | 71 / 72 | yes (18.02, 1.68, 128.55) | no |
| S42c0 | **FAIL** (5 of 8) | 380 | not measured | no (24.34 on e2e-02; 1.73 and 128.79 below) | no |

> Since Stage III Part VI (global stage 4), package X4: Blender's C10 of the 3.0.0 stack (`tension-relax` 2.0.0 +
> `skin-contact` 3.0.0) on the three e2e bodies is 60 of 72, as the mirror says for those bodies
> ([../production/BLENDER_VALIDATION.md](../production/BLENDER_VALIDATION.md)). The table is the record of this
> round and is unchanged; S42c0 is still not measured in Blender.

**No stack passes H1.** The goal of this round, a selectable stack that passes H1 on the three tracks with C10 at least
the default's, is not met, and nothing is recommended for animation or as a default. What the round established:

1. The H1 failure of the default is its contact corrective's gain, and it can be removed: S4 is continuous at every
   probed step and its correction moves slower than the skin at 6 of the 7 (relative gain ≤ 1.00, against 1.4–20 for
   2.0.0), with C10 at 380 in the mirror and 71 of 72 in Blender, the default's own counts. Its one failure is a
   thigh vertex in the hip crease (relative gain 1.60 at e2e-01 frame 26).
2. S4 is not as effective as 2.0.0 on the tracks: it leaves 28, 281 and 6 % more intersecting pairs (e2e-02, e2e-03,
   e2e-01), because it does not correct the torso against itself. Adding 2.0.0 after it (S42) makes it more effective
   than the default everywhere measured (fewer pairs on every track, C10 380, Blender 71) but brings 2.0.0's gain back
   at four steps, worst at the groin crease (relative gain 40.5).
3. Keeping 4.0.0's clearance at crease skin (S42c0) removes that worst failure (e2e-02 frame 27: 40.5 → 0.31) but
   not its cause: the 2.0.0 stage fails instead at e2e-02 frame 28 (5.07) and e2e-01 frame 27 (4.74), at the same
   groin vertex 4371, S42c0 fails five of its eight steps, and it leaves more pairs than 2.0.0 on e2e-02 (24.34
   against 20.2). That locates the
   remaining work: the hip crease, where a thigh is pressed into the torso and the torso folds on itself, needs a
   continuous self-contact term in 4.0.0 (the one tried, §10.3, did not work), not 2.0.0 run after it.

**Best measured stack:** S4 for H1 (one failing step, by a ratio of 1.04 and a gain of 1.60), S42 for effectiveness
(fewer pairs than the default on all tracks; four failing steps). Neither is recommended: S4 would trade visible
intersections for stability, S42 keeps instability at the crease. Both stay selectable for further work
(`--correctives tension-relax@3.0.0,skin-contact@4.0.0[,skin-contact@2.0.0]`); `DEFAULT_CORRECTIVES` is unchanged.
Round C's attempt at the crease, and why it was not committed, is in §10.11.

### 10.9 Limitations

- Three bodies, one motion track (walk, cup, recover); the worst steps are the stacks' own two per track plus §9's five,
  not every frame. A step not probed is not claimed.
- The thigh fixture shows 4.0.0 losing ground beyond its depth window: at 10° and 12° the tubes overlap by more than
  `depth1` and the stack leaves more pairs than it found (129 and 143 against 100 and 116). Deeper contact than the
  tracks' (up to 38 mm, §9.1) is not covered.
- 4.0.0 does not correct a segment against itself (torso folds at the groin and the belly), a hand against itself or
  against another fixed segment, or fingers at all; in S42 the 2.0.0 stage does some of that, at the price above.
- The local gain at crease vertices is large for every stack that corrects the crease (S4 22.3 at e2e-02 frame 27,
  vertex 4374; S42 2628; 2.0.0 85–109). It is reported, not thresholded (§10.1).
- Cost (indicative; corrected in Round F). Round A said here that S4 and S42 are 4.3 and 6.6 × the default's time per
  C10 pose (2090 and 3218 against 487 ms in §10.4's table). Those three figures were measured in separate runs at
  different times under a shared, varying load, so the ratios are withdrawn. Round F re-measured the stacks back to
  back in one process (session script `cost.mts`): 3 bodies (bench-01-athletic-tall, bench-04-heavy,
  e2e-03-senior-petite) × the six C10 poses, DQS; every body prepared once and every stack run once on every body,
  untimed, before timing; then 5 rounds in which each stack deforms all 18 poses, the order of the stacks rotating by
  one per round; 4 vCPU shared with other agents, 1-minute load average 5.8–8.7 during the run. Mean ms per pose,
  median over the 5 rounds, with the lowest and highest round:

  | stack | median ms per pose | lowest – highest round | median / default |
  | --- | --- | --- | --- |
  | default (`tension-relax@2.0.0` + `skin-contact@2.0.0`) | 520.6 | 465.9 – 700.1 | 1.00 |
  | S4 | 480.3 | 426.8 – 592.9 | 0.92 |
  | S42 | 1029.4 | 885.6 – 1340.8 | 1.98 |
  | S4n1 (`skin-contact@4.1.0`, `normalSweeps` 1) | 507.0 | 463.8 – 531.7 | 0.97 |
  | S4n2 (`normalSweeps` 2) | 500.6 | 468.2 – 662.9 | 0.96 |

  The spread of one stack across rounds (up to 1.5 ×) is larger than the differences between the default, S4, S4n1
  and S4n2, so at this load these four cannot be told apart; S42, which runs two contact stages, takes about twice
  the default's time. These figures leave out the first call on a freshly prepared body, where 4.0.0 and 4.1.0 build
  their per-body data (`contact4Cache` in `deform.ts`); in a separate run on the same 3 bodies (pose `P0`, one call
  each) that first call took 0.06–0.28 s longer than the next one for S4 and S4n1, and 0.01–0.08 s longer for the
  default. That does not account for Round A's ratios; their cause was not located. Times on the motion tracks were
  not re-measured.
- `tension-relax` 3.0.0 is not made part of the default: that changes the default stack's output and its pinned hashes
  (§8.4). Its fix is measured on the hinge fixture and inside S4/S42; the µm jump of §9.1 stays in the default.
- Bit repeatability is tested on one machine; no cross-machine hash is pinned for 4.0.0 or `tension-relax` 3.0.0.

### 10.10 Status after Round A

| criterion | after Part V | after Round A |
| --- | --- | --- |
| H1 | FAIL for animation (default unchanged) | **FAIL for every measured stack**, with a written criterion (§10.1) applied to all. Default unchanged. Closest: S4 (one step, hip crease, relative gain 1.60); S42c0 (five steps) moves S42's worst failure to neighbouring steps at the same groin vertex; most effective: S42 (four steps) |
| H2 | PASS for the measured worst steps | PASS for the steps probed in §10.6: each failure is named by vertex, partner and mechanism (2.0.0's iterations, the hip-crease depth, the 2.0.0 stage on a residual crease) |
| H3 | PASS (one machine) | unchanged; 4.0.0 and `tension-relax` 3.0.0 bit-repeatable and order-independent on one machine (tests) |
| Part V safe boundary | head never moved; tested | 0 mm for every stack on every track frame. *Corrected in Round F (§10.7):* the unit test could not fail, and `skin-contact` 2.0.0 moves head vertices when a limb presses into the head; the property is tested (and holds) for `tension-relax`, 3.0.0 and 4.x only. *Round G (§10.13):* 2.0.0 moves the head on 1 of 96 C10 poses (1.85 mm); opt-in 2.1.0 pins it (tested); Part V reads no corrected positions, so its output is unaffected |

After Round C (§10.11): H1 **PASS** at every probed step and on every track for two scratch stacks (S4n2, S4n1), which
fail effectiveness (more pairs than 2.0.0 on every track; C10 378 and 379 with new `sit` folds). Not committed;
the default and every other row above are unchanged.

After Round F (§10.12): the same two stacks are now committed code, `tension-relax@3.0.0,skin-contact@4.1.0` with
`normalSweeps` 1 (the version's default, S4n1) or 2 (S4n2), EXPERIMENTAL and opt-in; reproduced with the real CLI, they
pass H1 and stay less effective than 2.0.0. H1 stays **FAIL for every default stack**. One bounded effectiveness
attempt found no stack that passes H1 and is at least as effective as 2.0.0: the closest (4.1.0 with
`mobileClearance` 0.01) passes six of seven steps, beats 2.0.0 on e2e-02 and e2e-03 with C10 380, and fails on e2e-01
(H1 at frame 27, and 133.36 pairs against 130.01).

### 10.11 Round C: one bounded attempt at the crease (not committed)

*Round F note:* the `normalSweeps` part of this attempt is now committed as the experimental `skin-contact` 4.1.0
(without `selfSegments`), and the numbers below were reproduced with it and the real CLI (§10.12). The text below is
Round C's record as written.

§10.8 left one cause: at the hip crease a thigh is pressed into the torso and the torso folds on itself, and only
2.0.0 run after 4.0.0 corrects that, at 2.0.0's gain. Round C made one bounded attempt at it (about 90 minutes of one
session), measured with the same H1 criterion (§10.1), the same C10 mirror and the same track pairs, under a rule
fixed before it started: a stack that passes all three (H1 at its probed steps and on the tracks; C10 mirror at least
379 of 384 with no new folded-face failure; mean output pairs on each track no higher than 2.0.0's) becomes a new
selectable version, otherwise the attempt is recorded here and stopped. **No stack passed all three. Nothing from the
attempt is committed: the code below is a session script, `DEFAULT_CORRECTIVES` and the committed `skin-contact`
4.0.0 are unchanged.**

**Where the residue is.** A session script counted the intersecting pairs of the corrected output by contact segment
(bind pairs and pairs inside one hand excluded, as in the track means) at the frames where S4 leaves the most:

| frame | skinned | 2.0.0 | S4 | S4n2 (below) |
| --- | --- | --- | --- | --- |
| e2e-03 f47 | 213: thigh/thigh 81, torso/torso 54, torso/upper arm 54, thigh/torso 21, foot 3 | 7: torso/torso 4, foot 3 | 37: torso/torso 26, thigh/torso 8, foot 3 | 34: torso/torso 23, thigh/torso 8, foot 3 |
| e2e-03 f21 | 194: thigh/thigh 65, torso/upper arm 54, torso/torso 38, thigh/torso 34, foot 3 | 7: torso/torso 4, foot 3 | 36: torso/torso 22, thigh/torso 11, foot 3 | 38: torso/torso 24, thigh/torso 11, foot 3 |
| e2e-02 f22 | 193: thigh/thigh 105, torso/torso 41, thigh/torso 45, other 2 | 61: torso/torso 25, thigh/torso 24, thigh/thigh 12 | not counted | 106: thigh/torso 61, torso/torso 39, thigh/thigh 6 |
| e2e-02 f54 | 194: thigh/thigh 105, torso/torso 47, thigh/torso 42 | 36: torso/torso 25, thigh/torso 11 | not counted | 73: thigh/torso 41, torso/torso 31, thigh/thigh 1 |

S4 and S4n2 remove the thigh-against-thigh pairs: all of them on e2e-03, all but 6 and 1 on e2e-02 (S4n2), where 2.0.0
leaves 12 and 0. What they leave is torso against torso (the crumpled skin at the groin and the belly fold,
weighted to `spine05`, whose triangles lie 0.6–2 cm apart in the bind pose) and thigh against torso. The other option
considered, a walk whose step width follows the body's volume, separates the thighs; that is the pair class 4.x
already removes, and it leaves the torso folds where they are. It was therefore not attempted (it would also change
the reference track that every measurement here is keyed to by hash).

**What was built.** A copy of `contact4.ts` registered in-process as `skin-contact` 4.1.0 by a session script, with
two options; both default to 4.0.0's behaviour:

- `selfSegments`, `selfWeightDiff` (0.2): a listed segment's vertices also test against their own segment's triangles,
  each weighted by smoothstep(Δw / `selfWeightDiff`), Δw being the L1 difference between the vertex's and the
  triangle's (mean of its corners) per-segment skin weights. Skin that moves with the same bones is not a partner; skin
  weighted differently (left and right of the groin) is.
- `normalSweeps`: the partner normal at the closest point is the barycentric blend of the triangle's corner vertex
  normals, each averaged with its neighbours `normalSweeps` times and renormalised (0 is 4.0.0's flat face normal). It
  is used for the signed distance and the push direction, so a crumpled crease presents one smooth normal field
  instead of one that turns with every small triangle.

With both options at their defaults 4.1.0 gives S4's numbers at e2e-01 frame 26 (relative gain 1.5998, sub-step ratio
1.0445, §10.6), so the copy itself changes nothing. The copy is not in the repository; the two options above are its
whole difference from 4.0.0.

**Self contact (the cause named in §10.8).** `selfSegments` ["torso"] made the residue larger: 39 and 42 pairs at
e2e-03 frames 47 and 21 (S4 37 and 36), 47 and 45 with `normalSweeps` 2 as well. Dropped without an H1 probe; as with
`selfNear` (§10.3), self contact inside the torso did not reduce its pairs.

**Smoothed partner normals.** At S4's one failing step (e2e-01 frame 26) with `normalSweeps` 0, 1, 2, 4 and 8:

| `normalSweeps` | verdict | sub-step ratio | relative gain | local gain |
| --- | --- | --- | --- | --- |
| 0 | FAIL: subStepRatio, relativeGain (= S4) | 1.0445 | 1.5998 | as S4 |
| 1 | PASS | 0.1903 | 0.1662 | 1.082 (v6399) |
| 2 | PASS | 0.2064 | 0.1666 | 1.079 (v6399) |
| 4 | FAIL: relativeGain | 0.3145 | 3.2891 | 55.357 (v12932) |
| 8 | FAIL: relativeGain | 0.2366 | 2.7821 | 228.592 (v6431) |

One or two sweeps remove the failure; four and eight fail at other vertices (not investigated further). Three stacks
were then measured: **S4n2** = `tension-relax@3.0.0,skin-contact@4.1.0` with `normalSweeps` 2, **S4n1** the same
with 1, and **S42n2** = S4n2 then `skin-contact@2.0.0`.

**H1** (same `h1Step` and criterion as §10.6; the steps are §10.6's: each stack's own two worst steps per track, which
for S4n2 and S4n1 are e2e-01 f27 and f26, e2e-02 f28 and f27, e2e-03 f25 and f26, as for S4, plus the §9 points):

| stack | step | bisection | share | path / net | sub-step ratio | relative gain | local gain | verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S4n2 | e2e-01 f26 | continuous (0.01 µm) | 0.0845 | 1.07 | 0.2064 | 0.1666 | 1.079 (v6399) | PASS |
| S4n2 | e2e-01 f27 | continuous (0.02 µm) | 0.0945 | 1.055 | 0.2034 | 0.2574 | 28.739 (v6431) | PASS |
| S4n2 | e2e-01 f409 | continuous (0.00 µm) | 0.1372 | 1.239 | 0.0873 | 0.0664 | 0 (v-1) | PASS |
| S4n2 | e2e-02 f27 | continuous (0.01 µm) | 0.0724 | 1.034 | 0.3186 | 0.3221 | 1.933 (v4526) | PASS |
| S4n2 | e2e-02 f28 | continuous (0.02 µm) | 0.1016 | 1.041 | 0.4429 | 0.2822 | 4.065 (v4524) | PASS |
| S4n2 | e2e-03 f25 | continuous (0.02 µm) | 0.088 | 1.122 | 0.4048 | 0.3745 | 3.554 (v4619) | PASS |
| S4n2 | e2e-03 f26 | continuous (0.02 µm) | 0.0707 | 1.375 | 0.2274 | 0.2336 | 7.25 (v4600) | PASS |
| S4n1 | e2e-01 f26 | continuous (0.01 µm) | 0.0778 | 1.068 | 0.1903 | 0.1662 | 1.082 (v6399) | PASS |
| S4n1 | e2e-01 f27 | continuous (0.01 µm) | 0.114 | 1.051 | 0.2582 | 0.1422 | 2.855 (v4504) | PASS |
| S4n1 | e2e-01 f409 | continuous (0.00 µm) | 0.1133 | 1.302 | 0.0679 | 0.0669 | 0 (v-1) | PASS |
| S4n1 | e2e-02 f27 | continuous (0.01 µm) | 0.0717 | 1.034 | 0.3118 | 0.319 | 1.907 (v4526) | PASS |
| S4n1 | e2e-02 f28 | continuous (0.02 µm) | 0.1607 | 1.04 | 0.7024 | 0.2792 | 4.013 (v4524) | PASS |
| S4n1 | e2e-03 f25 | continuous (0.02 µm) | 0.0876 | 1.121 | 0.404 | 0.3724 | 3.534 (v4619) | PASS |
| S4n1 | e2e-03 f26 | continuous (0.02 µm) | 0.0721 | 1.372 | 0.2285 | 0.231 | 7.169 (v4600) | PASS |
| S42n2 | e2e-01 f26 | continuous (1.60 µm) | 0.1262 | 1.07 | 0.3542 | 3.3271 | 143.992 (v4375) | FAIL: relativeGain |
| S42n2 | e2e-01 f27 | continuous (0.40 µm) | 0.1732 | 1.055 | 0.4181 | 1.2803 | 130.872 (v4373) | FAIL: relativeGain |
| S42n2 | e2e-01 f409 | continuous (0.03 µm) | 0.1738 | 1.15 | 0.7352 | 2.0518 | 3.79 (v3347) | FAIL: relativeGain |
| S42n2 | e2e-01 f419 | continuous (0.15 µm) | 0.1169 | 1.505 | 0.5258 | 4.2185 | 8.16 (v3877) | FAIL: relativeGain |
| S42n2 | e2e-02 f27 | continuous (0.30 µm) | 0.1385 | 1.034 | 0.6678 | 6.4289 | 94.306 (v11003) | FAIL: relativeGain |
| S42n2 | e2e-02 f28 | continuous (0.02 µm) | 0.173 | 1.041 | 0.863 | 0.2822 | 19.657 (v4371) | PASS |
| S42n2 | e2e-03 f25 | continuous (0.02 µm) | 0.088 | 1.122 | 0.4048 | 0.3745 | 3.554 (v4619) | PASS |
| S42n2 | e2e-03 f26 | continuous (0.02 µm) | 0.0707 | 1.375 | 0.2274 | 0.2336 | 7.25 (v4600) | PASS |

S42n2 was probed at S42's eight steps; it fails five of them, so its own tracks were not measured.

**Tracks** (same command and track hashes as §10.5, with the scratch registration; three or four runs in parallel, so
the times are indicative):

| body | stack | largest change | 90th pct. | steps > 5 / 1 mm | rel. (3b) | largest correction | pairs | ms per frame | worst steps |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-02 | S4n2 | 22.048 | 10.499 | 18 / 52 | 0.2767 | 28.23 | 27.35 (27.35) | 1009 | f28, f27 |
| e2e-02 | S4n1 | 22.11 | 10.482 | 18 / 53 | 0.2758 | 28.16 | 27.33 (27.33) | 472 | f28, f27 |
| e2e-03 | S4n2 | 14.401 | 4.393 | 8 / 40 | 0.2946 | 14.4 | 7.52 (7.52) | 1420 | f25, f26 |
| e2e-03 | S4n1 | 14.351 | 4.366 | 8 / 40 | 0.2939 | 14.35 | 8 (8) | 720 | f25, f26 |
| e2e-01 | S4n2 | 12.36 | 1.69 | 10 / 87 | 0.1837 | 14.97 | 137.85 (11.16) | 525 | f27, f26 |
| e2e-01 | S4n1 | 12.323 | 1.691 | 10 / 87 | 0.1785 | 14.95 | 137.87 (11.19) | 516 | f27, f26 |

Criterion 3b holds on every track; the head is never moved (0 mm on every frame). Against 2.0.0 (20.2, 1.88,
130.01 / 3.33) both stacks leave more pairs on every track, and slightly more than S4 on e2e-02 and e2e-03 (25.89,
7.17).

**C10 mirror** (16 bodies × 6 poses × 4 checks, DQS, as §10.4): S4n2 378 of 384 (skinned 326), S4n1 379. Both keep
S4's four failures; S4n2 adds two folded-face breaks in `sit` (ctrl-face-broad-strong 9 → 11 and
testbed-security-heavy 17 → 19, references 9 and 17), S4n1 one (testbed-security-heavy 17 → 19). 1055 and 452 ms
per pose (the load varied; not comparable with §10.4's times). Blender C10: not measured.
(Since Stage III Part VI (global stage 4), package X4: S4n1 and S4n2 each 71 of 72 in Blender on the three e2e
bodies, failing only e2e-03 `P0.newIntersections`, 560 against 559;
[../production/BLENDER_VALIDATION.md](../production/BLENDER_VALIDATION.md).)

**Effectiveness variants.** At e2e-02 frame 22 (S4n2 106 pairs, 2.0.0 61, S42n2 51), 4.1.0 with `normalSweeps` 2 and:
`passes` 5: 87; `clearanceCut` 0: 90; `passes` 5, `clearanceCut` 0, `hipCut` 0.3: 83; `hipCut` 1: 127;
`hipCut` 1, `passes` 5, `clearanceCut` 0: 75. None reaches 2.0.0's 61; none was carried further.

| stack | H1 (§10.1) | C10 mirror | new folded-face failure | track pairs ≤ 2.0.0 | passes all? |
| --- | --- | --- | --- | --- | --- |
| S4n2 | **PASS** (7 of 7 steps; 3b on all tracks) | 378 | yes, 2 (`sit`) | no (27.35, 7.52, 137.85) | no |
| S4n1 | **PASS** (7 of 7 steps; 3b on all tracks) | 379 | yes, 1 (`sit`) | no (27.33, 8, 137.87) | no |
| S42n2 | **FAIL** (5 of 8) | not measured | not measured | not measured | no |

What Round C established:

1. Smoothing the partner normal over one or two rings is what removes S4's last failure: S4n2 and S4n1 are the
   first measured stacks that pass the written H1 criterion at every probed step and on every track (largest relative
   gain 0.37, against 1.60 for S4 and 1.4–20 for 2.0.0).
2. It does not make 4.x more effective. Both leave more pairs than 2.0.0 on every track, and they cost one or two
   new `sit` folds in C10. Effectiveness, not H1, is now the open problem.
3. Running 2.0.0 after it (S42n2) brings 2.0.0's gain back at five of eight steps (relative gain up to 6.43), as it
   did after 4.0.0 (S42).
4. The residue is torso against torso and thigh against torso at the groin and belly. A self term from skin-weight
   differences made it larger, and the passes and cuts of 4.x did not close the gap. A wider gait would not reach it.

No stack is recommended and none was committed. The measurements are in `benchmarks/motion-track-h1.json` under
`roundC`.

### 10.12 Round F: 4.1.0 committed (experimental), one bounded effectiveness attempt, corrections

Round F made Round C's evidence reproducible from the repository, made one bounded attempt at the effectiveness
problem §10.11 left, and corrected four statements of this section that an independent verification found wrong or
unsupported (the head test, the test counts, the bit-identity claim of §10.7 and the cost ratios of §10.9). **Nothing
in the default stack changed**: `DEFAULT_CORRECTIVES` is `tension-relax@2.0.0` + `skin-contact@2.0.0`, its output is
bit-identical (§10.7), the engine stays disabled by default, and no production default, fingerprint, ARCHIVE project or
look approval was touched. Engine manifest version unchanged at 0.4.0 (it is hashed into every configuration
fingerprint, so a bump would have given every deformation run a new fingerprint), contract 1.4.0 (additive: new
corrective versions; 4.1.0 here, 2.1.0 in Round G, §10.13).

**`skin-contact` 4.1.0 (EXPERIMENTAL, opt-in, never the default).** Round C's scratch copy is now
`correctives/contact4.ts` itself, registered as `skin-contact@4.1.0` and selected only by naming that version. Its one
option over 4.0.0 is `normalSweeps` (default 1; a whole number from 0 to 16, anything else refused): the partner normal
at the closest point is the barycentric blend of the triangle's corner vertex normals, each averaged with its
neighbours `normalSweeps` times and renormalised, used for the signed distance and the push direction (the facing test
keeps the face normal). Round C's `selfSegments` / `selfWeightDiff` option was dropped: it made the residue larger
(§10.11). With `normalSweeps` 0, 4.1.0 runs exactly 4.0.0's operations: on the thigh fixture its SHA-256 (sweep of 6, 7,
7.5, 8 and 9°, first 24 hex digits) is `8bba9bfaaf64c8ab065ac5a2`, the same as 4.0.0 in this tree and in f4f8f9c; with
the default 1 it is `8532f28be1d17ff4e23fd13c` (both pinned in `tests/deformation-contact4.test.ts`; since skinning
2.0.0, whose positions differ by up to 6e-12 mm there, `b55655b96f69d4807070d031` and `9f8128dc76ae491ea9963b31`); and on the real
rig exports 4.1.0 with 0 sweeps gives 4.0.0's output bit for bit (§10.7). 4.0.0's own output is unchanged.

**Round C reproduced with the committed code and the real CLI.** `npm run deformation -- h1 <id>:<frame>…
--correctives tension-relax@3.0.0,skin-contact@4.1.0 [--options '{"skin-contact":{"normalSweeps":2}}'] --write <file>`:

| stack | step | bisection (last change) | share | path / net | sub-step ratio | relative gain | local gain | verdict | §10.11 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S4n1 | e2e-01 f26 | continuous (0.007 µm) | 0.0778 | 1.068 | 0.1903 | 0.1662 | 1.082 | PASS | same |
| S4n1 | e2e-02 f27 | continuous (0.013 µm) | 0.0717 | 1.034 | 0.3118 | 0.319 | 1.907 | PASS | same |
| S4n1 | e2e-03 f25 | continuous (0.019 µm) | 0.0876 | 1.121 | 0.404 | 0.3724 | 3.534 | PASS | same |
| S4n2 | e2e-01 f26 | continuous (0.007 µm) | 0.0845 | 1.07 | 0.2064 | 0.1666 | 1.079 | PASS | same |
| S4n2 | e2e-02 f28 | continuous (0.016 µm) | 0.1016 | 1.041 | 0.4429 | 0.2822 | 4.065 | PASS | same |
| S4n2 | e2e-03 f26 | continuous (0.016 µm) | 0.0707 | 1.375 | 0.2274 | 0.2336 | 7.25 | PASS | same |

Every number equals §10.11's (which rounds the bisection's last change to 0.01 µm). The C10 mirror with the committed
code gives the same tallies and failures as §10.11: S4n1 379 and S4n2 378 of 384 (skinned 326), S4's four failures
plus the `sit` folds (testbed-security-heavy 17 → 19; S4n2 also ctrl-face-broad-strong 9 → 11). The tracks were not
re-run (§10.11's are the reference).

**One bounded effectiveness attempt** (rule fixed before it started, as in Round C: a stack passes if it passes H1 at
its probed steps (each track's two worst steps by largest change, plus §9's points: e2e-01 f26, f27, f409, e2e-02 f27,
f28, e2e-03 f25, f26) and criterion 3b on every track, has mean output pairs on each track no higher than 2.0.0's
(20.2, 1.88 and 130.01 on e2e-02, e2e-03 and e2e-01) and a C10 mirror tally of at least 379 of 384 with no new
folded-face failure; at most 75 minutes; a passing stack would become another experimental version, never the
default). The attempt ran from 12:10 to 12:26 UTC on 13 December 2026 and was stopped there, well inside the bound,
because every lever measured traded one criterion for another (below), so the next step needs new code, not options.

*Screen.* Output pairs by contact segment (bind pairs and pairs inside one hand excluded) at the four frames where S4
leaves most (e2e-03 f47 and f21, e2e-02 f22 and f54), summed (session script; per-frame detail in the benchmark):

| stack (all `tension-relax@3.0.0` + 4.1.0 unless named) | sum of pairs at the four frames |
| --- | --- |
| 2.0.0 (default) | 111 |
| 4.1.0 (S4n1) | 255 |
| `passes` 5 / 8 | 217 / 208 |
| `tension-relax@3.0.0` again after 4.1.0 | 236 |
| then `skin-contact@2.0.0` with `iterations` 1 / 2 | 152 / 129 |
| `edgeGuard` false | 219 |
| `mobileClearance` 0.006 / 0.008 with `share` 0.6 / 0.01 / 0.015 | 147 / 113 / 93 / 55 |
| `mobileClearance` 0.006 with `passes` 5 / with `clearanceCut` 0 | 135 / 113 |
| `mobileClearance` 0.01 with `passes` 5 | 76 |

Only a larger clearance against mobile partners (`mobileClearance`, 3 mm by default) brings 4.1.0 to or below 2.0.0 at
these frames: it moves the thigh and the torso skin further apart instead of stopping at contact. Three candidates were
measured further, with the same commands as §10.5–10.6 and the C10 mirror of §10.4:

| candidate (`--options '{"skin-contact":…}'`) | H1 | 3b (largest rel.) | pairs e2e-02 / e2e-03 / e2e-01 | C10 mirror | passes all? |
| --- | --- | --- | --- | --- | --- |
| `mobileClearance` 0.01 | **FAIL** at e2e-01 f27 (relative gain 21.92, local 2266 at torso vertex 6431); the other 6 steps PASS | 0.353 / 0.347 / 0.450 | 10.14 / 1.29 / **133.36** (6.68 without within-hand pairs; 2.0.0 3.33) | 380 (S4's four failures, no new fold) | no |
| `mobileClearance` 0.015 | **FAIL** at e2e-01 f26 (relative gain 8.40, local 349.7); other steps not probed | 0.803 / 0.385 / not measured | 6.22 / 0.61 / not measured | 380 (the same four) | no |
| `mobileClearance` 0.01, `passes` 5 | **FAIL** at e2e-01 f26 (relative gain 12.46, local 1092) | not measured | not measured | not measured | no |

With `mobileClearance` 0.01 the stack passes H1 at six of seven steps, including both worst steps of e2e-02 and
e2e-03, and leaves fewer pairs than 2.0.0 on e2e-02 (10.14 against 20.2) and e2e-03 (1.29 against 1.88), with C10 at
380 and none of the `sit` fold breaks of S4n1/S4n2. It fails twice on e2e-01:

1. **H1 at e2e-01 f27, at the groin.** The steepest point (t = 0.936) moves torso vertex 12987 (`spine05`) by
   2.68 mm in 1/1000 of a frame while the skin moves 0.12 mm (relative gain 21.9); after 22 halvings a change of
   0.175 mm remains (it still shrinks, so the bisection calls it continuous, but the correction is very steep there).
   Neither `sigma` 0.02 (wider closest-point blend; 22.92) nor `normalSweeps` 2 (25.32) removes it (probes at that
   step only). With the default 3 mm the same step passes (relative gain 0.14, §10.11): the deeper push creates a new
   steep point at the groin torso skin.
2. **Effectiveness on e2e-01, at the elbow.** It leaves 6.68 pairs per frame outside the hands against 2.0.0's 3.33.
   At three frames (f18, f414, f300): 2.0.0 53, 23 and 8 pairs; `mobileClearance` 0.01 30, 33 and 16. The walk (f18,
   torso against torso) is better than 2.0.0; the grasp, carry and recovery (f300, f414) are worse, forearm against
   upper arm at the right elbow crease (24 against 19 at f414, 13 against 8 at f300), where 2.0.0 removes more. The
   cause was not located: a wider junction cut (`junctionCut` 0.3 and 0.5, from 0.15) does not reduce it (27 and 33
   pairs at f414; 19 and 29 at f300).

**Result: no stack passed all criteria; nothing from the attempt was committed** (the candidates are option settings of
the committed 4.1.0, selectable with `--options`, and none is recommended). What it established: on two of the three
tracks a larger mobile clearance makes 4.1.0 more effective than 2.0.0 with H1 intact, so the remaining gap is two
located problems on e2e-01, not a general one: a continuous correction of the groin torso skin under a deeper push,
and contact across the elbow crease (forearm against upper arm), which a wider junction cut does not reach. Data: `benchmarks/motion-track-h1.json` under `roundF`.

**Corrections made in Round F** (details in the sections named):

- §9.4 and §10.7: the head. Round A's head tests could not fail; `skin-contact` 2.0.0 moves head vertices when a limb
  presses into the head (7.7 mm at 5 mm overlap). New fixture and test; mutation-checked.
- §10 (header): `tests/deformation-contact4.test.ts` had 15 tests at Round A, not 16; it has 20 now.
  `tests/deformation-contact3.test.ts` has 9 (10 before its head test was removed), `tests/deformation-head-boundary.test.ts` 4
  (9 after Round G, §10.13).
- §10.7: what the bit-identity comparison covered (both earlier passes were DQS), re-run over linear, dual-quaternion
  and hybrid skinning.
- §10.9 and §10.4: the cost ratios (Round A: S4 4.3 ×, S42 6.6 × the default, from separate runs), re-measured back
  to back in one process: S4 0.92 ×, S42 1.98 ×, S4n1 0.97 ×, S4n2 0.96 × the default (median of 5 rounds, 3 bodies ×
  6 C10 poses, DQS; indicative, the spread across rounds is up to 1.5 ×).

### 10.13 Round G: the head under the default stack, and `skin-contact` 2.1.0 (opt-in)

The Part V safe boundary (§9.4) was stated as "no corrective moves the head". Round F (§10.7) found that this is a
rule only for `tension-relax`, `skin-contact` 3.0.0 and 4.x. Round G states what 2.0.0 does, measures it on the C10
poses and adds an opt-in version that pins the head. **The default stack is unchanged** (`tension-relax@2.0.0` +
`skin-contact@2.0.0`, bit-identical output: the pin is a separate code path that 2.0.0 does not take), the engine stays
disabled by default, and no production default, fingerprint, ARCHIVE project or look approval changed.

**What `skin-contact` 2.0.0 does to the head.** It has no head rule. In each of its 8 iterations it gives a need to
every vertex of both triangles of every new intersecting pair (a pair that does not intersect in the bind pose, and is
not inside one hand) whatever their body part, spreads that need 3 rings, and moves every vertex whose spread need is
above 0 along its normal; the edge projection then moves only those same vertices, each by its mobility (a smoothstep
of its spread need; a vertex with spread 0 has mobility 0 and stays put). So a vertex of the `head` part (`partOfBone`: neck, head, jaw, eyes and face bones) moves whenever a head triangle is in a new intersecting pair,
or a need spreads to it from up to 3 rings away. Measured:

- *Fixture* (`tests/deformation-head-boundary.test.ts`, a forearm pressed into a head): 7.73, 12.59 and 21.26 mm on head
  vertices at 5, 10 and 20 mm of overlap (session script `roundG-h1/c21probe.mts`; Round F rounded to 7.7, 12.6, 21.3).
- *C10* (16 rig exports × 6 poses, DQS; session script `roundG-h1/head21c10.mts`): the default stack moves head
  vertices on **one of 96 poses**, bench-05-muscular-female `reach`: 12 vertices of `neck01`, up to **1.85 mm**
  (1.847 mm). At the input of `skin-contact` there are 249 new pairs, 5 of them with a head triangle: the base of the
  neck against the upper torso skin (`neck01` against `spine01`; session script `roundG-h1/b05reach.mts`). On the other
  95 poses the head region is exactly 0 mm.
- *Tracks*: 0 mm on every frame of the three motion tracks (§10.5, unchanged).

**What it does not change.** Part V's `character-detail` engine never consumes corrected positions (§9.4: it reads bone
frames from the motion tracks and head geometry exported from Blender with the production skinning; an architecture
test enforces the imports). Part V output is therefore unaffected by any of this, whatever stack is selected. What
the head movement affects is only the deformation engine's own validation output (`output/_deformation/…`).

**`skin-contact` 2.1.0 (EXPERIMENTAL, opt-in, selected by version only).** 2.0.0's code (`correctives/contact2.ts`)
with the head pinned as in 4.x: a vertex whose body part is `head` (the same set as 4.x's head segment) never tests, so
it gets no need, and never moves: its spread is set to 0 after the ring spread, so it is not a moving vertex and has
mobility 0 in the projection. Head triangles still act as partners, so the other side of a head pair is pushed out.
Same options and defaults as 2.0.0. Where 2.0.0 gives no head vertex a need or a spread, 2.1.0 performs the same
operations in the same order, so it returns the same bits. Measured:

- *Head fixture*: 0 mm on every head vertex at 0, 5, 10 and 20 mm, alone and after `tension-relax` 2.0.0. It still
  moves the forearm (5.22, 7.64 and 15.31 mm at 5, 10 and 20 mm; 2.0.0 5.26, 9.84, 14.14) but leaves more pairs
  (37 → 28, 54 → 60, 80 → 80; 2.0.0 37 → 12, 54 → 12, 80 → 20), as 4.0.0 does there (37 → 45, 54 → 52, 80 → 80):
  with the head pinned, only one side of a head pair moves.
- *C10* (the same 96 poses; stacks `tension-relax@2.0.0` + `skin-contact@2.0.0` against `tension-relax@2.0.0` +
  `skin-contact@2.1.0`): head 0 mm on all 96; positions bit-identical on **95 of 96**. The one pose that differs is
  bench-05 `reach`, where 2.0.0 moves the head; there non-head vertices differ too (largest difference between the
  stacks 1.9247 mm, on non-head vertices), so 2.1.0 is bit-identical to 2.0.0 per pose, not per vertex.
  (Since Stage III Part VI (global stage 4), package X4: in Blender, 2.1.0 scores 71 of 72 on the three e2e bodies,
  as the default does; [../production/BLENDER_VALIDATION.md](../production/BLENDER_VALIDATION.md).)
- *Tests* (`tests/deformation-head-boundary.test.ts`, 9 tests after Round G, 5 of them new; 11 after its follow-up):
  registration (explicit version only;
  the default stack and `skin-contact` without a version keep 2.0.0); the configuration fingerprints of the default
  stack, of `skin-contact` 4.0.0 alone and of no correctives equal f4f8f9c's (engine version kept at 0.4.0; the test
  fails with 0.5.0); head 0 mm for 2.1.0 alone and after
  `tension-relax` 2.0.0 at 0–20 mm, with the same assertion shown to fail for 2.0.0 (more than 5 mm at 5, 10 and
  20 mm, alone and in the default stack); the forearm still moves; and 2.0.0's bits on the thigh fixture (with its
  head triangle) at 0–9°, alone and in the default stack, with 2.0.0 moving the thighs by more than 1 mm at three
  or more of those angles so the comparison is not vacuous. Mutation check: with the pin removed from the 2.1.0
  registration the head test fails ("expected 5.551115123125783e-17 to be +0", at 0 mm of overlap). That check could
  not tell the two halves of the pin apart: on the forearm-and-head fixture the head is a separate mesh, so no need
  spreads into it, and deleting either half alone left every test green (found by the Round G verifier). The
  follow-up adds a connected neck fixture (`neckForearmBody` in `tests/deformation-head-fixture.ts`: one tube whose
  lower 6 rings are `spine01`, torso, and upper 6 rings `neck01`, head, sharing edges) and two tests at 5 and 10 mm
  of overlap. A forearm pressed into the torso one ring below the head boundary (no pair of positive depth has a head
  vertex): 2.0.0 moves the head by spread alone (2.11 and 3.04 mm), 2.1.0 keeps it at exactly 0. A forearm pressed
  into the head above the boundary (no pair of positive depth has a torso vertex): 2.0.0 moves the torso by the
  head's spread need (1.76 and 2.11 mm), 2.1.0 moves neither head nor torso. Mutation check: deleting the line that
  sets the spread of pinned vertices to 0 fails the first ("expected 0.002108701050253573 to be +0", head); deleting
  the line that skips pinned vertices in the test fails the second ("expected 0.0015591355870983013 to be +0",
  torso; the head stays at 0 because its spread is still set to 0); deleting both fails these two and the head test
  above. In
  `tests/deformation-temporal.test.ts` (6 tests, 1 new), 2.1.0's code path (`resolveContacts2` with the head mask as
  pins; that fixture has no head) gives 2.0.0's recorded hash `e877c82bc8e624660d6fbddf` on the pressed sheets and
  2.0.0's bits at all 17 steps of a sweep.

**Owner decision, not made here.** Making 2.1.0 the default (or putting it in the default stack) would change the
default's output on the one C10 pose above and wherever a limb or the torso reaches the head, and with it the
deformation fingerprints and the recorded numbers of the default stack. That is an owner decision; Round G did not
make it. Until then the precise statement is: `skin-contact` 2.1.0, 3.0.0, 4.0.0 and 4.1.0 never move a head vertex
(by rule; tested on fixtures that fail without the rule; for 2.1.0, each half of its pin fails one test on a connected neck fixture when deleted (the spread set to 0: "expected 0.002108701050253573 to be +0" on the head; the test of pinned vertices: "expected 0.0015591355870983013 to be +0" on the torso)); `tension-relax` (any version) moves
no head vertex only because of its `bones` option: it moves only vertices whose dominant bone is in `bones`, by
default `spine05`, `pelvis`, `upperleg01` and `root`, and a `bones` option with head bones would move the head (not
tested: the head fixtures have no `tension-relax` bones near the head); `skin-contact` 2.0.0
(the default) and 1.0.0 have no head rule, and the default moves head vertices where a new intersecting pair reaches a
head triangle or its need spreads there, measured as 1.85 mm on one of 96 C10 poses and 0 mm on every track frame;
Part V is unaffected because it reads no corrected positions.

Data: `benchmarks/motion-track-h1.json` under `roundG`. Test counts after Round G: `tests/deformation-contact4.test.ts`
20, `tests/deformation-contact3.test.ts` 9, `tests/deformation-head-boundary.test.ts` 9 (11 after the follow-up), `tests/deformation-temporal.test.ts` 6.
Engine manifest version 0.4.0 (unchanged), contract 1.4.0.

**Changed in Part VI.** `skin-contact` 2.1.0 is the contact stage of the default stack since engine 0.6.0
([ADR-051](adr/ADR-051-default-stack-and-opt-in-blend.md)). The engineering work of the stage's close-out made that
change, under the general instruction to leave no item of the stage open. The owner was not asked about this default on
its own, so the record does not count as the owner's decision; the engine stays disabled by default and refused for
productions, and switching it on remains the owner's.

## 11. Part VI: the correction as a function of time (H1)

Sections 8 to 10 changed the correctives. None of them asked what the correction is *between* two frames. The default
contact corrective is continuous but steep (§9.1), and a solver evaluated afresh at every instant hands that steepness to
the film. Here the correctives run at whole film frames only, and what they find there is blended over time with the
cubic B-spline of `src/core/key-blend.ts` (weights 1/6, 2/3, 1/6 at a whole frame). The blend has no state and no lag, so
frames can still be made in any order and alone.

### 11.1 The rule (written and committed before any whole track was run)

Any smooth function of time passes the sub-frame part of the H1 criterion (§10.1), so that criterion alone cannot tell a
good blend from one that lets the limbs sink into each other. This rule adds the frame level.

**Known when it was written:** windows of 13 to 15 frames on each body (e2e-01 f403–415, e2e-02 f18–32, e2e-03 f18–30),
from the triage of this stage and from the development of the candidates below. They showed that the plain blend lets
contacts back in on e2e-03 (3.92 → 12.00 pairs a frame). No candidate had been run on a whole track.

**Input.** The motion engine's reference cup track on e2e-01, e2e-02 and e2e-03, root at the identity, every frame. The
yardstick is the default stack of engine 0.5.0 solved for every pose on its own (`tension-relax` 2.0.0 +
`skin-contact` 2.0.0), run again on the same tracks with the same code, not the numbers of §10.5 (older tracks).

**A candidate passes on a body** iff all of:

1. *change*: the largest change of any vertex's correction from one frame to the next, over the track, is smaller than
   the yardstick's;
2. *pairs*: the mean number of new intersecting triangle pairs on the corrected output is not above the yardstick's,
   counted over all pairs and also without the pairs inside one hand (both have to hold);
3. *depth*: the skin lies no deeper inside itself than with the yardstick (`contact-depth.ts`: distance out of the skin
   that a vertex has sunk into, pairs inside one hand left out because no corrective acts on them): neither the largest
   depth of the track nor the mean over the frames of each frame's largest depth is above the yardstick's;
4. *folds*: the mean number of folded faces (the C10 measure) is not above the yardstick's, because a blend mixes the
   shapes of neighbouring frames;
5. *H1*: the criterion of §10.1, unchanged: `h1Step` passes at the candidate's two worst steps of the track and at the
   2.0.0 points of §9 on that body (e2e-01 f409; e2e-02 f27, f28; e2e-03 f25, f26), and on every frame step the largest
   change is at most the largest skin motion (3b);
6. *head*: no vertex of the head part moves on any frame.

The 90th percentile of the change, the largest correction and the largest ratio of change to skin motion are reported,
not judged.

**The poses.** A single pose has no neighbours in time, so C10 judges the stack without the blend: in the mirror (16
bodies × 6 poses × 4 checks) no check that passes with the yardstick may fail, and in Blender the three e2e bodies must
pass at least the checks they pass today (71 of 72), none of them lost.

**Candidates, in this order.** Each uses the same stack of correctives; the first that passes on all three bodies
becomes the default. If none does, the best one stays opt-in and the default is solved for every pose as before.

1. the plain blend of the corrections;
2. the same after one more contact solve on the blended skin, whose result is added to the keys at half strength;
3. the same with that result added in full, but only where it is longer than 2 mm (all of it from 4 mm);
4. the blend of the *envelope* of the keys: at each frame and vertex the longest of the corrections of the frame before,
   the frame itself and the frame after. The plain blend gives a frame less than its own correction wherever its
   neighbours need less; with the envelope all three keys of the blend reach at least as far as the frame's own.

Candidates 2 and 3 come from the triage; its third variant (the shoulder and thumb stages) is part of the stack of every
candidate. Candidate 4 was found on the windows above.

### 11.2 Result: no candidate passes

All four candidates were run on the whole e2e-03 track, and all four fail there, so none can become the default. The best
of them, the blend of the envelope, was run on the other two bodies as well, as a record; it fails there too. Data:
`benchmarks/motion-track-part6.json` (every frame).

**e2e-03** (434 frames)

| | largest change, mm | 90 / 99 % | pairs | outside the hands | depth, mm | mean depth | folds | steps above 3b | clauses missed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yardstick (0.5.0, per pose) | 17.48 (f25) | 1.55 / 8.99 | 50.59 | 0.857 | 1.71 | 0.020 | 17.34 | 0 | — |
| 1. plain blend | 8.76 (f25) | 1.60 / 6.78 | 44.72 | 1.594 | 6.82 | 0.053 | 14.75 | 8 | 2 pairs outside hands; 3 depth max; 3 depth mean; 3b of H1 |
| 2. second solve, half | 9.91 (f25) | 1.62 / 7.26 | 44.46 | 1.336 | 4.34 | 0.022 | 14.77 | 8 | 2 pairs outside hands; 3 depth max; 3 depth mean; 3b of H1 |
| 3. second solve above 2 mm | 11.50 (f407) | 1.61 / 7.97 | 44.64 | 1.516 | 3.45 | 0.023 | 14.77 | 8 | 2 pairs outside hands; 3 depth max; 3 depth mean; 3b of H1 |
| 4. blend of the envelope | 11.65 (f24) | 1.68 / 6.78 | 43.82 | 0.878 | 1.47 | 0.014 | 14.69 | 17 | 2 pairs outside hands; 3b of H1 |
| default of 0.6.0, per pose | 17.48 (f25) | 1.88 / 8.99 | 43.96 | 0.857 | 1.71 | 0.020 | 14.75 | 0 | — |

**e2e-02** (466 frames)

| | largest change, mm | 90 / 99 % | pairs | outside the hands | depth, mm | mean depth | folds | steps above 3b | clauses missed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yardstick (0.5.0, per pose) | 25.85 (f28) | 5.33 / 18.54 | 163.52 | 12.281 | 4.09 | 0.050 | 28.25 | 2 | — |
| 4. blend of the envelope | 18.69 (f29) | 3.85 / 13.79 | 167.53 | 12.401 | 4.10 | 0.029 | 26.69 | 20 | 2 pairs; 2 pairs outside hands; 3 depth max; 3b of H1 |
| default of 0.6.0, per pose | 25.85 (f28) | 5.33 / 18.54 | 167.15 | 12.281 | 4.09 | 0.050 | 26.95 | 2 | — |

**e2e-01** (446 frames)

| | largest change, mm | 90 / 99 % | pairs | outside the hands | depth, mm | mean depth | folds | steps above 3b | clauses missed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yardstick (0.5.0, per pose) | 12.96 (f27) | 2.53 / 8.36 | 130.00 | 3.325 | 4.56 | 0.059 | 18.52 | 0 | — |
| 4. blend of the envelope | 8.88 (f28) | 2.13 / 6.32 | 115.93 | 2.937 | 4.38 | 0.047 | 17.76 | 20 | 3b of H1 |
| default of 0.6.0, per pose | 12.96 (f27) | 2.83 / 8.36 | 116.63 | 3.316 | 4.56 | 0.059 | 17.80 | 0 | — |

"Pairs" are new intersecting pairs a frame on the corrected skin, "depth" is the largest contact depth of the track and
"mean depth" the mean of each frame's largest, "folds" are folded faces a frame, "steps above 3b" counts the frame steps on
which the correction changes more than the skin moves. No candidate moves a head vertex. The last row of each table is the
new stack without a blend; it is not a candidate of §11.1 and is here for comparison.

**What the envelope does.** The largest change per frame falls by about a third on every body (12.96 → 8.88 mm, 25.85 →
18.69 mm and 17.48 → 11.65 mm on e2e-01, e2e-02 and e2e-03), the 99th percentile by a quarter, and the mean of each
frame's largest contact depth by 21 to 42 %. The 90th percentile falls on e2e-01 and e2e-02 and rises on e2e-03 (1.55 →
1.68 mm).

**Why it misses the rule.**

- *3b*, on every body: 20, 20 and 17 steps (e2e-01, e2e-02, e2e-03; the yardstick has 0, 2 and 0). On 18, 18 and 16 of them
  the skin stands still, at the two ends of a held pose, while the blend still reads the moving frame next to it: up to
  0.10, 0.15 and 0.06 mm. On the other five the skin moves and the correction moves more, most on e2e-02 frame 119
  (4.11 mm against 1.19 mm) and e2e-01 frame 187 (1.07 mm against 0.28 mm).
- *Pairs outside the hands* on e2e-03: 381 over the 434 frames against 372. In the walk to the table the blend removes more
  than a third of them (158 → 99, folds of the skin at the base of the spine). In the crease of the right elbow it adds more
  than that (203 → 274 over `stop-at-surface`, `place-transfer` and `recover`): on frames next to a contact it applies part of
  that contact's correction, and there it presses forearm and upper arm into each other where the frame's own correction
  leaves nothing (frames 397 and 399: 0 pairs per pose, 9 and 8 blended).
- *Pairs* on e2e-02: 167.53 a frame against 163.52, and outside the hands 12.40 against 12.28. Most of the first is the new
  stack, not the blend: solved per pose it has 167.15 (§11.3). The largest depth there is 4.098 mm against 4.093 mm.

3b is not special to the envelope. Any blend that reads a neighbouring frame moves at the edge of a held pose: candidates 1
to 3 do so on 8 steps of e2e-03. Those three also let contacts back in (6.82, 4.34 and 3.45 mm deep against 1.71 mm), and
the second solve wins back only part of it.

### 11.3 What this means for the default

By the rule, the default is solved for every pose as before, and the envelope blend stays opt-in: `config.temporal`
`'key-blend'`, `--temporal key-blend`. (Engine 0.7.0 removed that mode, once §12 had a default that passes the rule.)

What the blend was built for is still open. On the default of engine 0.6.0, solved per pose, the largest change per
frame is the one of 0.5.0, because the contact solver behind it is the same apart from the head: 12.96, 25.85 and 17.48
mm on e2e-01, e2e-02 and e2e-03. The other stages move more vertices, so the 90th percentile rises on two of them (2.53
→ 2.83 mm on e2e-01, 1.55 → 1.88 mm on e2e-03). Contact depth is that of 0.5.0, and so are the pairs outside the hands
(e2e-01: 1479 over the track instead of 1483). Inside the hands there is less overlap on e2e-01 (126.7 → 113.3 pairs a
frame) and e2e-03 (49.7 → 43.1), and more on e2e-02 (151.2 → 154.9), most of it in the one held grip (264 pairs instead
of 257).

Both rises of the 90th percentile come from the thumb stage. Six steps of e2e-01 (into frames 106–109, 411 and 412) and
seven of e2e-03 (into 96, 100–102, 104, 105 and 399) are above the old 90th percentile now and were not before. On all
thirteen the vertex that changes most is at the right thumb, which 0.5.0 did not correct, while the hand moves to the cup
(`approach`) or back from the table (`recover`): 1.73 to 4.08 mm of correction where the skin under it moves 3.4 to 27.0 mm.
On one of them (e2e-01 frame 411) the correction moves slightly more than that skin (4.08 against 3.97 mm), and less than the
fastest skin of the body (8.2 mm). They are not jumps: the criterion of §10.1 passes at two of them on each body, one in each
phase, solved per pose (relative gain 0.27 and 0.52 on e2e-01 at 106 and 411, 0.17 and 0.38 on e2e-03 at 101 and 399).

### 11.4 The H1 criterion on engine 0.6.0

| step | corrections | bisection | share | path / net | sub-step ratio | relative gain | local gain | verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-03 f25 | per pose (default) | jump (6.42 µm) | 0.1177 | 1.158 | 0.8098 | 1.9682 | 19.929 | FAIL: continuity, relativeGain |
| e2e-03 f26 | per pose (default) | continuous (0.16 µm) | 0.1198 | 1.348 | 0.7084 | 2.0964 | 40.555 | FAIL: relativeGain |
| e2e-03 f44 | per pose (default) | continuous (0.03 µm) | 0.0888 | 1.055 | 0.401 | 0.6594 | 9.858 | PASS |
| e2e-02 f26 | per pose (default) | continuous (0.40 µm) | 0.1295 | 2.104 | 3.4203 | 10.8605 | 145.682 | FAIL: subStepRatio, relativeGain |
| e2e-02 f27 | per pose (default) | continuous (0.25 µm) | 0.1022 | 3.773 | 2.5165 | 4.4169 | 84.926 | FAIL: pathOverNet, subStepRatio, relativeGain |
| e2e-02 f28 | per pose (default) | continuous (0.58 µm) | 0.1005 | 1.904 | 1.4245 | 7.3767 | 100.864 | FAIL: subStepRatio, relativeGain |
| e2e-02 f29 | per pose (default) | jump (1.42 µm) | 0.101 | 1.162 | 0.6648 | 2.6251 | 53.222 | FAIL: continuity, relativeGain |
| e2e-01 f26 | per pose (default) | jump (2.11 µm) | 0.09 | 1.882 | 0.5811 | 1.4233 | 12.258 | FAIL: continuity, relativeGain |
| e2e-01 f27 | per pose (default) | continuous (0.14 µm) | 0.094 | 1.631 | 0.4961 | 0.8654 | 19.105 | PASS |
| e2e-01 f409 | per pose (default) | continuous (2.97 µm) | 0.7219 | 1.005 | 6.0096 | 33.2396 | 57.765 | FAIL: share, subStepRatio, relativeGain |
| e2e-03 f24 | key-blend (opt-in) | continuous (0.01 µm) | 0.0702 | 1 | 0.1968 | 0.197 | 0.709 | PASS |
| e2e-03 f25 | key-blend (opt-in) | continuous (0.00 µm) | 0.1563 | 1 | 0.0756 | 0.0804 | 0 | PASS |
| e2e-03 f26 | key-blend (opt-in) | continuous (0.00 µm) | 0.1656 | 1 | 0.0572 | 0.0609 | 0 | PASS |
| e2e-03 f27 | key-blend (opt-in) | continuous (0.01 µm) | 0.0702 | 1 | 0.0854 | 0.0856 | 1.409 | PASS |
| e2e-02 f26 | key-blend (opt-in) | continuous (0.01 µm) | 0.0692 | 1 | 0.3331 | 0.3333 | 1.721 | PASS |
| e2e-02 f27 | key-blend (opt-in) | continuous (0.01 µm) | 0.0688 | 1.001 | 0.13 | 0.13 | 0.252 | PASS |
| e2e-02 f28 | key-blend (opt-in) | continuous (0.01 µm) | 0.0716 | 1 | 0.1158 | 0.1158 | 0.345 | PASS |
| e2e-02 f29 | key-blend (opt-in) | continuous (0.01 µm) | 0.0692 | 1 | 0.1555 | 0.1556 | 4.952 | PASS |
| e2e-02 f30 | key-blend (opt-in) | continuous (0.01 µm) | 0.0678 | 1.001 | 0.1423 | 0.1423 | 4.978 | PASS |
| e2e-01 f25 | key-blend (opt-in) | continuous (0.00 µm) | 0.0693 | 1 | 0.1568 | 0.157 | 0 | PASS |
| e2e-01 f28 | key-blend (opt-in) | continuous (0.01 µm) | 0.0696 | 1 | 0.0699 | 0.0699 | 0 | PASS |
| e2e-01 f409 | key-blend (opt-in) | continuous (0.00 µm) | 0.1019 | 1 | 0.1875 | 0.1937 | 0 | PASS |

Probed were each stack's two worst steps of every track, their neighbours on some, and the points of §9. The default
fails 8 of these 10 steps. Seven of them are in §10.6 and fail the same clauses there; the eighth, e2e-02 frame 26, was
not probed then, and the stack of 0.5.0 gives the same numbers at it to the last digit. The jumps at e2e-03 frame 25,
e2e-01 frame 26 and e2e-02 frame 29 are micrometre jumps of the kind §9.1 traces to `tension-relax` 2.0.0. The relative
gain at e2e-01 frame 409 is 33.2 where §10.6 has 20.1. The new stages are not the reason: the stack of 0.5.0 gives 33.1
today. On the same track the bisection now ends at another instant of the step (0.0291 instead of 0.0303 of a frame), at
the same vertex.

The opt-in blend passes the sub-frame part at all 12 steps probed, its own two worst steps of each track among them.
That is what §11.1 expected of any smooth function of time, and it is why the frame-level clauses were added: the blend
does not pass H1 as a whole, because of 3b.

### 11.5 Status after Part VI

| criterion | before | engine 0.6.0 |
| --- | --- | --- |
| H1 | FAIL for every default stack | **FAIL** for the default (§11.4). The opt-in blend passes the sub-frame part at every probed step and misses clause 3b, so it is FAIL as well |
| H2 | PASS for the probed steps | unchanged: the failing steps have the causes named in §9.1 and §10.6, the micrometre jump of `tension-relax` 2.0.0 among them (e2e-03 f25: 6.4 µm) |
| H3 | PASS (one machine) | PASS; the bits of the default stack and of the blend are pinned in a test that CI repeats (`tests/deformation-temporal.test.ts`) |

**A next step, not tried here.** Both misses are about holds and releases. A blend that gives a frame its own correction
where the skin does not move, and that never keeps a correction longer than its contact, would have to be written, given its
own rule before it is measured, and run on these three tracks. The other way is a contact stage that needs no blend; §10.12
names the best one so far (`skin-contact` 4.1.0, smooth and less effective). §12 is that next step.

## 12. Part VI, second attempt: a correction that stays inside a budget of the skin's own motion

§11 left two misses: at the ends of a hold a blend reads a frame that moves while the skin stands still, and next to a
contact it applies part of a correction that the frame does not need and that presses skin into skin. This attempt
drops the average. A frame keeps its own correction, bit for bit, unless the correction would have to change faster
than a share of what the skin itself moves; only there, and only at the vertices concerned, a longer correction of a
neighbouring frame is led in and out along the skin's own path.

### 12.1 The rule

The rule is the one of §11.1, unchanged: its six clauses, its three bodies, its yardstick, its input and its two
demands on single poses (C10 in the mirror and in Blender), with the H1 criterion of §10.1 inside clause 5, unchanged
as well. The first candidate below that passes on all three bodies becomes the default. A candidate that fails on one
body is out, whichever clause it misses. If none passes, the default stays solved per pose.

### 12.2 What was known when the candidates were written

- The record of §11.2, every frame of it: the yardstick and the default of engine 0.6.0, both solved per pose. Two of
  its misses are not a matter of time at all. On e2e-02 the default misses clause 2 by the pairs of the held grip (264
  against 257 a frame) and clause 3 by 0.0005 mm of the summed depth, all of it at frame 433.
- Where the corrections of that record change faster than the budget below, computed from the stored corrections:
  e2e-01 frames 17, 26–28, 408, 409 and 419; e2e-02 frames 16–18, 21–23, 25–30, 47–49, 57–60, 118, 120, 433, 434 and
  439; e2e-03 frames 16, 25, 26, 44, 46 and 407. The windows on which the candidates were developed (7 to 34 frames
  each, on all three bodies) contain every one of these steps. So the whole tracks confirm what the windows showed
  rather than testing it afresh. Independent of the windows are: the thumb stage between them, the worst steps a track
  picks for clause 5, and Blender.
- No candidate had been run on a whole track.

### 12.3 The candidates, in this order

**Candidate 1: path envelope, share 0.8, cap 8 mm.**

*The stack* is the default of engine 0.6.0 with one option changed: the thumb stage (`tension-relax` 2.0.0 on
`finger1-1`, `finger1-2`, `metacarpal1`, 3 iterations) runs with `strain: 'stretch'`. In the held grip the stage also
relaxed *squeezed* skin of the ball of the thumb and pushed it into its neighbours; that is where the pairs of e2e-02
come from.

*Over time* (`temporal: 'path-envelope'`), for every vertex alone. c_f is its correction solved per pose at whole
frame f, r_f = |c_f|, and m_f is the largest motion of any vertex of the skin, before any corrective, in the step f −
1 → f.

1. *Budget* of a step: b_f = min(0.8 · m_f, 8 mm), rounded down to a multiple of 2⁻⁴⁰ m. The path distance d(f, g) is
   the sum of the budgets between f and g.
2. *A hold*: frames joined by budgets of 0 are one frame, the first of them. Its correction is used for the whole run,
   bit for bit. (The poses of a hold are not equal to the last bit: the skin still moves up to 7 · 10⁻¹³ mm.)
3. *Anchors*: frame n keeps its own c_n iff |c_n − c_m| ≤ d(n, m) for every frame m, before or after it, with a longer
   correction (of two equally long ones the earlier counts as longer). Frames with d(n, m) ≥ r_n + 50 mm need no look;
   a correction longer than 50 mm is reported.
4. *Gaps*: any other frame lies between two neighbouring anchors A and B, at path s from A and u from B, q = s + u.
   With p the shortest own correction inside the gap (the first of equal ones), l_a = |A − p|, l_b = |B − p|, l = |A −
   B| and λ = (q − l) / (l_a + l_b − l) limited to 0…1 (1 where the divisor is not above 10⁻¹² m): the correction
   walks from A towards p for a length λ·l_a, one unit of length for a unit of path, reaches B the same way over
   λ·l_b, and between the two takes the straight line at even speed.
5. *Track ends*, where a gap has an anchor on one side only: from it towards p, one unit of length for a unit of path,
   and then stay at p.
6. *Between frames* the correction is the straight line C_f + u · (C_{f+1} − C_f) on the skin posed at t. Nothing is
   solved between frames.

Two anchors keep the budget between them, because the shorter was tested against the longer, and the way through a gap
is never faster than one unit of length for a unit of path. So no step changes a correction by more than min(0.8 ·
m_f, 8 mm), whatever the corrections are.

**Candidate 2: the same with a cap of 10 mm.** It lifts fewer vertices by less; it is the answer if a lifted
correction costs a pair, a depth or a fold. Same corrections per pose, no new solve.

**Candidate 3: candidate 1 over a contact solve chosen per pose** (`skin-contact` 2.2.0). First the solve of 2.1.0. If
it leaves no new pair outside the hands and no contact depth, it is the answer. Otherwise a second solve of 12
iterations in which the falloff around a pushed vertex counts what the vertex has already been given (2.x adds the
falloff of every iteration to the last one). The second is taken only if it is no worse in all of new pairs, new pairs
outside the hands, deepest contact, folded faces, smallest and largest edge stretch, and better in one of pairs
outside the hands, deepest contact and folded faces. The choice flips between frames, so it is not a candidate without
the envelope.

### 12.4 What is expected (written before the runs)

Order: e2e-01 / e2e-02 / e2e-03, yardstick → candidate 1. "Proven" follows from the construction, "computed" is the
record of §11.2 with the windows put in, "estimate" is arithmetic on window counts.

| clause | expected | basis |
| --- | --- | --- |
| 1 change, mm | 12.96 / 25.85 / 17.48 → 8.00 on all three | proven |
| 2 pairs, sum of the track | 57979 / 76199 / 21955 → about 53600 / 75600 / 19750; under 1 % of margin on e2e-02 | estimate |
| 2 pairs outside the hands | 1483 / 5723 / 372 → about 1479 / 5718 / 372; e2e-03 is a tie | computed |
| 3 largest depth, mm | 4.559 / 4.093 / 1.709, ties on all three | computed |
| 3 depth, sum of the track, mm | 26.366 / 23.243 / 8.825 → 26.361 / 23.013 / 8.825; e2e-03 is a tie | computed |
| 4 folds, sum of the track | 8259 / 13164 / 7526 → about 8200 on e2e-01 (under 1 % of margin), below the yardstick on the others | estimate |
| 5 `h1Step` | passes; continuity, share (1/16) and path over net (1) are proven, sub-step ratio and gain were measured at 48 steps (0.80 at most) | proven and measured |
| 5 clause 3b | passes: at most 0.8 of the skin's motion, exactly 0 in a hold. The yardstick itself fails it at e2e-02 frames 118 and 120 | proven |
| 6 head | 0 mm | proven: every correction of the stack is 0 there |
| C10, mirror, 16 bodies | 381 of 384 against the yardstick's 379, none lost | measured |
| C10, Blender, 3 bodies | 71 or 72 of 72, none lost | not run before |

Candidate 2 is expected to end at 10.00 mm on all three bodies and otherwise like candidate 1. It does not help
against a loss that comes from the thumb stage or from a tie per pose. Candidate 3 is expected to leave clearly fewer
pairs outside the hands and a smaller depth sum on all three, folds as candidate 1 or below, and 381 of 384 in the
mirror (the choice was measured there); its clause 5 was not run in this combination.

One weakness is known and judged by no clause: between two frames the straight line does not keep a contact. At e2e-03
frame 25.5, where the legs pass each other inside one frame, it leaves 93 pairs up to 3.57 mm deep where a solve at
that instant leaves 2 pairs and no depth. The line causes it, not the envelope.

### 12.5 Result: candidate 1 passes on all three bodies

Candidate 1 was run on every frame of the three tracks, e2e-03 first, and meets every clause of §11.1 on each body. By
the rule it becomes the default, and candidates 2 and 3 were not run. The yardstick was solved and judged again with
the same code. Data: `benchmarks/motion-track-part6b.json` (every frame). The numbers of this section are those of
candidate 1. A review of it led to candidate 4 (§12.8), which has taken its place; its numbers are in §12.9.

**e2e-03** (434 frames)

| | largest change, mm | 90 / 99 % | pairs | outside the hands | depth, mm | depth, sum | folds | steps above 3b | clauses missed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yardstick (0.5.0, per pose) | 17.48 (f25) | 1.55 / 8.99 | 21955 (50.59 a frame) | 372 (0.857) | 1.709 | 8.8249 | 7526 (17.34) | 0 | — |
| candidate 1: path envelope, 0.8, 8 mm | 8.00 (f25) | 1.88 / 8.00 | 19571 (45.09 a frame) | 372 (0.857) | 1.709 | 8.8249 | 6941 (15.99) | 0 | none |

**e2e-02** (466 frames)

| | largest change, mm | 90 / 99 % | pairs | outside the hands | depth, mm | depth, sum | folds | steps above 3b | clauses missed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yardstick (0.5.0, per pose) | 25.85 (f28) | 5.33 / 18.54 | 76199 (163.52 a frame) | 5723 (12.281) | 4.093 | 23.2431 | 13164 (28.25) | 2 | — |
| candidate 1: path envelope, 0.8, 8 mm | 8.00 (f16) | 5.37 / 8.00 | 75397 (161.80 a frame) | 5718 (12.270) | 4.093 | 23.0128 | 12580 (27.00) | 0 | none |

**e2e-01** (446 frames)

| | largest change, mm | 90 / 99 % | pairs | outside the hands | depth, mm | depth, sum | folds | steps above 3b | clauses missed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yardstick (0.5.0, per pose) | 12.96 (f27) | 2.53 / 8.36 | 57979 (130.00 a frame) | 1483 (3.325) | 4.559 | 26.3656 | 8259 (18.52) | 0 | — |
| candidate 1: path envelope, 0.8, 8 mm | 8.00 (f26) | 2.83 / 8.00 | 53180 (119.24 a frame) | 1479 (3.316) | 4.559 | 26.3605 | 8198 (18.38) | 0 | none |

"Pairs" and "folds" are sums over the track (a frame in brackets), "depth" is the largest contact depth of the track and "depth,
sum" the sum of each frame's largest, in mm. No vertex of the head moves on any frame. In the holds of a track (55 steps
on each body) the correction does not change at all, not in the last bit.

**What the envelope does.** Most frames keep their own correction bit for bit: 426 of 434 on e2e-03, 425 of 466 on e2e-02 and 439 of
446 on e2e-01. On the others a handful of vertices is led in or out, nearly all of them on the legs, where the thighs touch
in the walk: at most 54 vertices by up to 9.5 mm on e2e-03 (frame 24), 99 by up to 18.6 mm on e2e-02 (frame 29) and 19 by up
to 5.0 mm on e2e-01 (frame 27). So on those frames skin gives way that is not touched yet or no longer.
Looked at, flat-shaded, solved per pose beside the envelope: on frames 28 to 30 of e2e-02 the inside of the front thigh is still
flat while the legs are already apart, a strip with an edge that can be seen in a still. Solved per pose the thigh is round
there, and it became so in one frame.

**What is not better.** The 90th percentile of the change is that of engine 0.6.0 and a little above it on e2e-02 (5.37 against
5.33 mm), so it is above the yardstick's on all three (§11.3). Some measures are ties with the yardstick, because the frames
behind them keep their own correction there: the largest depth on every body, and on e2e-03 the depth sum and the pairs
outside the hands. Against engine 0.6.0, pairs and folds rise a little,
because squeezed skin at the thumb is no longer evened out: pairs 19,077 → 19,571 on e2e-03 and 52,017 → 53,180 on e2e-01 (on
e2e-02 they fall, 77,890 → 75,397), folds 6403 → 6941, 7940 → 8198 and 12,559 → 12,580. All stay below the yardstick's.
The largest change is the cap itself on all three bodies: the budget holds the correction there, the contact would still
change faster.

**Large steps are smaller, not fewer.** A jump that is held to 8 mm a step takes several steps. So there are more
steps above 5 mm than with the yardstick, although none is above 8 mm any more, and some frames that stood still
between two jumps now move. Steps of a track whose largest change is above the value, yardstick → candidate 1:

| body | above 1 mm | above 2 mm | above 5 mm | above 7 mm | above 8 mm | mean change, mm |
| --- | --- | --- | --- | --- | --- | --- |
| e2e-02 | 165 → 169 | 98 → 99 | 48 → 50 | 29 → 33 | 22 → 0 | 1.739 → 1.511 |
| e2e-03 | 70 → 78 | 36 → 39 | 15 → 18 | 6 → 9 | 6 → 0 | 0.689 → 0.717 |
| e2e-01 | 110 → 115 | 56 → 61 | 18 → 18 | 8 → 8 | 7 → 0 | 0.861 → 0.893 |

The steps that grew most are those beside a jump: e2e-03 frame 27 from 0.62 to 8.00 mm and frame 24 from 2.13 to 8.00
mm, e2e-02 frame 441 from 0 to 5.27 mm and frame 24 from 5.47 to 8.00 mm. Most of the additional steps of 1 to 4 mm on
e2e-01 (frames 105 to 108, 411) and e2e-03 (frames 100 to 103, 399, 409) are also there when the stack is solved for
every pose: they come from the stages that engine 0.6.0 added, not from the envelope.

**Shorter corrections.** Of the 901 corrections of single vertices that the envelope changes on the three tracks, 890 become
longer and 11 shorter, all of these on e2e-02 (frames 17, 25 to 28 and 117), by at most 3.63 mm (frame 28: 23.13 → 19.50 mm).
There the direction of the push turns within a few frames, and the way between two anchors is a straight line. Pairs, depth
and folds of these six frames are not above those of the solve per pose.

**Clause 5, the criterion of §10.1.** The cap ties the candidate's worst steps, so every step at the
largest change of a track was probed, not two of them, and the points of §9: 41 steps, all PASS.

| body | frames probed (the step into each) | share, at most | path over net | sub-step ratio, at most | relative gain, at most | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| e2e-03 | 16, 24–27, 44, 46, 407 | 0.0625 | 1 | 0.2506 | 0.2398 | 8 of 8 PASS |
| e2e-02 | 16–18, 21–31, 47–49, 57–61, 433, 434, 439, 440 | 0.0625 | 1 | 0.3341 | 0.3329 | 26 of 26 PASS |
| e2e-01 | 17, 26–28, 408, 409, 419 | 0.0625 | 1 | 0.3472 | 0.3466 | 7 of 7 PASS |

Continuity, share and path over net follow from the straight line between frames. The two that could fail, sub-step ratio and
relative gain, are at most 0.347 and 0.347, against a limit of 1. This part of the criterion says how the correction moves inside a frame, not that the
contact is right there; §12.6 looks at that.

**The poses.** A single pose has no neighbours in time, so C10 judges the stack without the envelope; what differs from
engine 0.6.0 there is the thumb stage. In the mirror 381 of 384 checks pass on the sixteen bodies, and none fails that passes
with the yardstick (379). In Blender the three e2e bodies pass 72 of 72 (the rule asks for 71, none lost), and all sixteen
381 of 384, with the three failures of 0.6.0. Numbers and what the thumb option costs: [CORRECTIVES.md](CORRECTIVES.md), "Engine
0.7.0"; `benchmarks/joint-volume-part6b.json`, `benchmarks/c10-part6b.json`.

### 12.6 Contact between two frames

Between two whole frames nothing is solved: the correction is the straight line between theirs. A contact that opens and
closes inside one frame is missed. Measured at the fastest place of the tracks, where the legs of e2e-03 pass each other
(pairs outside the hands / deepest contact; candidates 1 and 4 have the same corrections in frames 23 to 27):

| instant (frame) | the default, straight line | solved at that instant | skin without any correction |
| --- | --- | --- | --- |
| 24.5 | 31 / 1.93 mm | 2 / 0 mm | 201 / 8.86 mm |
| 25.5 | 93 / 3.57 mm | 2 / 0 mm | 189 / 16.14 mm |
| 26.5 | 2 / 0 mm | 2 / 0 mm | 64 / 1.71 mm |

No clause of the rule judges this. A film whose frames are the frames of the track shows none of it. A renderer that
samples between frames for motion blur would, for a fraction of one exposure.

**The way out is measured: give the track at the rate of the samples.** The envelope works on whole frames of whatever
rate it is given. With frames 14 to 36 of e2e-03 given at 60 instead of 30 samples a second, the committed default
solves the samples between the film frames too (candidate 4 of §12.8; the rate is the caller's `bonesAt`, no code
changes):

| instant (film frame) | track at 30 a second | track at 60 a second |
| --- | --- | --- |
| 24.5 | 31 / 1.93 mm | 2 / 0 mm |
| 25.5 | 93 / 3.57 mm | 2 / 0 mm |
| all 45 samples of the window | | at most 12 / 0.01 mm |

It has a price. The cap counts for a step of the track, so two steps lie between two film frames there: the correction
changes by up to 8.00 mm a sample and 16.00 mm a film frame (17.48 mm with the yardstick), and there are twice as many
solves. So this is right for a renderer that samples the motion inside an exposure, and not for one picture per frame.
No renderer reads corrected skin yet; the one that will has to choose the rate.

### 12.7 Status

| criterion | engine 0.6.0 | engine 0.7.0 |
| --- | --- | --- |
| H1 | FAIL for the default | **PASS** for the default (`temporal: 'path-envelope'`) on the three tracks of the reference scenario: §10.1 at every probed step, 3b on every step, and the frame-level clauses of §11.1, first with candidate 1 (§12.5), now with candidate 4 (§12.9). `per-pose` is still FAIL |
| H2 | PASS for the probed steps; the micrometre jump of `tension-relax` 2.0.0 remains | PASS on a track: nothing is solved between frames, so the jump of 1.5 to 7.7 µm cannot occur there. Poses solved one by one still have it; it is far below a pixel |
| H3 | PASS (one machine) | PASS; any order, a cold start and a track made backwards give the same bits, and a test pins them |

What H1 does not say: it holds for one scenario on three bodies at one frame rate, and large steps are smaller, hardly
fewer (§12.9). The step limit holds for any motion, by construction; that the pairs, the depth and the folds do not
rise with it is measured on these tracks. On one other motion, outside the rule, pairs and folds are lower as well,
but the mean depth is above the yardstick by 0.006 % (§12.10).

The tracks of §8 to §12 are those of the motion engine up to 0.3.0 (the three of the rule: `a4e2f2ba…`, `7b1f54e3…`,
`d951b134…`). Engine 0.4.0 walks differently and makes other tracks for the same scenario, so the commands of these
sections run on other frames now; H1 is not measured on them yet.

The thighs of the generated bodies overlap by 17 to 38 mm in the walk, because the gait takes its step width from the skeleton
([motion/README.md](../motion/README.md)). The contact corrective takes that up, and with the envelope it does so without a
jump. The overlap of the gait itself is unchanged.

### 12.8 A budget for each vertex: candidate 4 (written before it was run on a whole track)

**What an independent review found.** Clause 5's step 3b asks that the largest change of a step is at most the largest
motion of the skin, and the budget of candidate 1 is a share of that same number: the largest motion of *any* vertex.
A correction that was led on while the skin around it stopped is therefore let go as soon as another limb starts. On
e2e-02 the walk ends at frame 117 and the arm starts at frame 130: in the steps into frames 130 and 131 vertices of
the pelvis and the left thigh change by up to 1.08 and 1.52 mm, 2.60 mm together, while neither the skin around them
nor their own solve moves at all. No clause of §11.1 sees it. e2e-01 and e2e-03 have no such step.

**Candidate 4: the envelope of candidate 1 with a budget for every vertex.** Everything of §12.3 stays (stack, holds,
anchors, gaps, ends, the line between frames) except step 1. With M_f the largest motion of any vertex in the step f −
1 → f (m_f of §12.3) and N_f(v) the largest motion of any vertex that is within 50 mm of v in one of the two poses,
the budget of v is

b_f(v) = min(8 mm, 0.8 · M_f, max(0.8 · N_f(v), 0.25 mm)), rounded down to a multiple of 2⁻⁴⁰ m.

- *Near* is 50 mm because a correction measures the way out of a contact: the other side lies within the length of the
  correction, and the longest correction of the three tracks is 38 mm.
- *0.25 mm* is what a vertex may change while the skin near it stands still and the body moves elsewhere. Without it a
  led-on correction stays until this part of the body moves again. It is a tenth of what the review found in two
  frames, spread over the frames that follow.
- *0.8 · M_f* keeps 3b and the holds as they are: a pose that stands still changes nothing.

A frame far away can now shape a frame (a vertex with 0.25 mm a step needs 20 frames for 5 mm), so step 3's "frames
with d(n, m) ≥ r_n + 50 mm need no look" becomes r_n + the longest correction of that vertex on the track, and the
whole track is solved before the first result.

**Order and rule.** It comes after candidates 1 to 3. The rule of §11.1 and the criterion of §10.1 apply word for
word. One demand is added for this candidate alone: no vertex changes by 0.3 mm or more in a step in which nothing
within 50 mm of it moves by a fifth of that change. If candidate 4 meets all of it on all three bodies it takes the
place of candidate 1 as the default. If it misses anything, candidate 1 stays and what the review found is recorded as
its limitation.

**Known when it was written:** windows of the same three tracks (e2e-02 f10–65, f100–160, f425–445; e2e-03 f10–60,
f390–415; e2e-01 f10–40, f400–430), made from the stored solves of candidate 1. In them candidate 4 has at most as
many pairs, at most the depth and at most the folds of candidate 1, and no step that breaks the added demand
(candidate 1 has two). Two variants were dropped there: the share of the near motion alone (no 0.25 mm) froze 79
vertices of e2e-02 by up to 5.27 mm through the whole arm act, and 0.5 mm instead of 0.25 mm left nine steps of 0.50
mm. No candidate-4 run of a whole track exists yet.

**Expected.** Clause 1: 8.00 mm on all three bodies (proven: b ≤ 8 mm, and reached). 3b and holds: proven (b ≤ 0.8 ·
M_f). Clauses 2 to 4: at or slightly below candidate 1. Clause 5: as candidate 1, because between frames the
correction is the same straight line; the steps at the cap are the same or fewer. Price: more vertices are led on for
longer, on e2e-02 f100–160 526 instead of 67 vertex-frames, by up to 5.46 instead of 3.74 mm.

### 12.9 Result: candidate 4 passes on all three bodies and is the default

Every frame of the three tracks, judged by the clauses of §11.1 on unrounded numbers, together with the yardstick and
candidate 1. The solves are those of §12.5: candidate 4 changes no stage, only the budget.

| | largest change, mm | pairs | outside the hands | depth, mm | depth, sum | folds | steps above 3b | clauses missed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-03, yardstick | 17.48 (f25) | 21955 | 372 | 1.709 | 8.8249 | 7526 | 0 | — |
| e2e-03, candidate 1 | 8.00 (f25) | 19571 | 372 | 1.709 | 8.8249 | 6941 | 0 | none |
| e2e-03, candidate 4 | 8.00 (f25) | 19571 | 372 | 1.709 | 8.8249 | 6941 | 0 | none |
| e2e-02, yardstick | 25.85 (f28) | 76199 | 5723 | 4.093 | 23.2431 | 13164 | 2 | — |
| e2e-02, candidate 1 | 8.00 (f16) | 75397 | 5718 | 4.093 | 23.0128 | 12580 | 0 | none |
| e2e-02, candidate 4 | 8.00 (f25) | 75369 | 5690 | 4.093 | 20.2861 | 12563 | 0 | none |
| e2e-01, yardstick | 12.96 (f27) | 57979 | 1483 | 4.559 | 26.3656 | 8259 | 0 | — |
| e2e-01, candidate 1 | 8.00 (f26) | 53180 | 1479 | 4.559 | 26.3605 | 8198 | 0 | none |
| e2e-01, candidate 4 | 8.00 (f26) | 53183 | 1482 | 4.559 | 26.2836 | 8198 | 0 | none |

- **Clause 5.** Step 3b holds on every step of all three tracks. The criterion of §10.1 was run at every step within
  0.01 mm of the largest change of a track and at the points of §9: 40 steps, all PASS (8, 25 and 7 on e2e-03, e2e-02
  and e2e-01), with a share of 0.0625, path over net 1, a sub-step ratio of at most 0.35 and a relative gain of at
  most 0.35.
- **Clause 6.** No vertex of the head has a correction on any frame.
- **The added demand.** No vertex changes by 0.3 mm or more in a step in which nothing within 50 mm of it moves by a
  fifth of that: 0 steps on all three tracks (candidate 1: 2, frames 130 and 131 of e2e-02). Skin that stands still
  lets a correction go, by at most 0.25 mm a step, in 33 steps of e2e-02 and 4 of e2e-01. The review's own test is
  narrower, it looks at a vertex and its direct neighbours only. It finds one place left, frame 50 of e2e-02: one
  vertex of the pelvis changes by 1.42 mm while it moves by 0.10 mm, because the thigh 50 mm from it moves by 1.78 mm.
  There the solve of the single pose jumps by 3.1 mm from frame 50 to 51, and the envelope makes two steps of it.
- **Equal bits.** On e2e-03 the committed `trackDeformer` was run on the whole track as a caller runs it: all 434
  frames have the bits of the judged corrections. The fixture of the pin, and three frames and a time between two of
  them at its fastest step (a track of frames 22 to 27), come out the same on Node.js 22 and 24, without AVX and FMA,
  and in V8's interpreter.
- **What came out otherwise than expected.** On e2e-01 candidate 4 has 3 pairs more than candidate 1 over the track (9
  more at frames 186, 278 and 279, 6 fewer at frame 308); it stays below the yardstick there. On e2e-02 it has less
  depth than expected: a correction that is let go more slowly keeps the thighs apart at frames 114, 116 and 117,
  where the solve of the single pose leaves contacts of up to 1.59 mm.

By the rule of §12.8 candidate 4 takes the place of candidate 1 as the default (`TEMPORAL_BLEND_VERSION` 3.0.0).

**Large steps**, as in §12.5, yardstick → candidate 4:

| body | above 1 mm | above 2 mm | above 5 mm | above 7 mm | above 8 mm | mean change, mm |
| --- | --- | --- | --- | --- | --- | --- |
| e2e-02 | 165 → 165 | 98 → 96 | 48 → 43 | 29 → 28 | 22 → 0 | 1.739 → 1.443 |
| e2e-03 | 70 → 78 | 36 → 39 | 15 → 17 | 6 → 9 | 6 → 0 | 0.689 → 0.713 |
| e2e-01 | 110 → 115 | 56 → 58 | 18 → 17 | 8 → 8 | 7 → 0 | 0.861 → 0.878 |

So on e2e-02 no class of steps has grown, and on e2e-03 three more steps lie between 7 and 8 mm (frames 24, 27 and 43,
beside jumps that are led in and out).

**Where it acts.** 13 of 434 frames (141 vertex-frames), 103 of 466 (1626) and 38 of 446 (149) on e2e-03, e2e-02 and
e2e-01; the largest difference from the frame's own correction is 9.48, 18.57 and 4.96 mm, at the thighs in the walk.
Of the 1,916 corrections 1,899 became longer; the other 17 are shorter by at most 3.63 mm. The price is a correction
that no contact asks for any more: on e2e-02 the walk ends at frame 117 with up to 43 vertices of the pelvis and the
thighs led on, by up to 5.46 mm. They are let go in 32 frames, by 0.25 mm a frame while only the arm moves. A quarter
of a millimetre is a quarter of a pixel where a standing figure fills a picture 1920 pixels high. Candidate 1 had let
the last 2.60 mm go in two frames.

Looked at, flat-shaded, from the front and from the back, frames 116, 118, 122, 130, 140 and 150 of e2e-02: what is
led on lies in the crease between the left thigh and the trunk. It can be seen beside the pose solved alone as a
slightly wider crease in frames 118 to 130 and not at all in frame 150.

### 12.10 A motion that no candidate was tried on

The three tracks decide by the rule, and they are also the tracks on which the candidates were developed. So, after
the decision, the same measures were taken on one more motion: e2e-01 through the cup scenario with another layout
(another start and heading, a turned table, a higher counter on the other side; 621 frames, track
`262b93b9dd224971e06b60dd`). The layout was written before any of its frames was solved, and no other was tried. It is
no part of the rule and changes no decision.

| | largest change, mm | pairs | outside the hands | depth, mm | depth, sum | folds | steps above 3b | clauses missed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yardstick | 9.72 (f594) | 66863 | 1882 | 4.630 | 25.7639 | 9553 | 0 | — |
| the default stack, per pose | 9.72 (f594) | 61215 | 1810 | 4.630 | 25.7655 | 9489 | 0 | 1, 3 (mean depth) |
| the default | 8.00 (f594) | 61229 | 1824 | 4.630 | 25.7655 | 9487 | 0 | 3 (mean depth) |

- **One clause misses.** The mean depth is 0.0000026 mm a frame above the yardstick, 0.006 % of it. If this motion
  were one of the tracks of the rule, the default would not pass. The clause has no tolerance, and none is given here.
  The difference comes from the stack that solves a single pose, not from the envelope: without the envelope the sum
  is the same. It is the deepest contact of 19 frames, at the right arm, where the depth is above or below the
  yardstick by 1.3 µm at most.
- The other clauses hold: the largest change is lower, there are 5,634 pairs less, 58 of them outside the hands, 66
  folds less, and nothing at the head. The criterion of §10.1 passes at the step of the largest change (sub-step ratio
  0.11, relative gain 0.11), and no step goes against the added demand of §12.8.
- The envelope acts on 24 frames, 50 vertex-frames, by at most 3.55 mm. It adds 14 pairs in four frames (412, 431, 442
  and 448).
- Steps above 1, 2, 5, 7 and 8 mm: 151, 47, 8, 1 and 1 with the yardstick, 157, 54, 5, 1 and 0 with the default; the
  mean change is 0.680 and 0.704 mm. As on the three tracks, large steps are smaller, hardly fewer.

So the step limit and the gains in pairs and folds carry over to a motion that was not used, and the depth is a tie,
as on e2e-03, here on the wrong side by a hair. One more motion on one body is still a small sample.
