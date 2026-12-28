# ADR-028. Volumetric skin contact (3.0.0) as an experiment, and a safe boundary for Part V

**Status.** Accepted for the deformation engine (experimental, opt-in by version; the validation default stack is
unchanged; the engine stays disabled by default and no production stage uses it). Stage III Part V (global stage 4).
Amended in Round A (H1 criterion, `skin-contact` 4.0.0, `tension-relax` 3.0.0;
[amendment](#amendment-round-a-an-h1-criterion-surface-contact-400-and-tension-relax-300)),
in Round F (`skin-contact` 4.1.0, corrections) and in Round G (the head under the default stack, `skin-contact` 2.1.0;
[amendment](#amendment-round-g-the-head-under-the-default-stack-and-skin-contact-210)).

## Problem

Part IV left criterion H1 failing on animation: on the motion engine's reference track the default stack
(`tension-relax@2.0.0`, `skin-contact@2.0.0`) changes the inner-thigh correction by up to 25.9 mm per frame, and at
1/16 and 1/256 of a frame by many times the skin's own motion; the cause was not established ([TEMPORAL.md](../TEMPORAL.md)
§8.9). The Part V brief makes H1 a blocker for the appearance work: either resolve it, or establish a documented safe
boundary that keeps unstable deformation out of Part V's results, without hiding the symptom with smoothing and without
temporal state that makes a frame depend on which frames were evaluated before it.

## Measured cause

Measured with new, pure probe functions (`src/engines/deformation/temporal-probe.ts`; [TEMPORAL.md](../TEMPORAL.md) §9.1):

- **Continuous.** Bisecting the worst frame steps (e2e-02 frame 27, e2e-01 frame 409) down to 1e-8 of a frame, the
  default stack's change halves with the interval (≤ 0.0001 mm at the end): no jump.
- **The pair set does not switch at depth.** At the steepest point of each step, over 0.001 of a frame, 207 and 185
  intersecting pairs, none entering or leaving.
- **The gain grows with the iterations.** The largest local gain (change of a vertex's correction over its own skin
  motion) of `skin-contact` 2.0.0 alone after 1, 2, 3, 4, 6, 8 find–push iterations: 6.0, 14.8, 20.8, 16.0, 31.1, 35.3
  (e2e-02 frame 27) and 0, 1.3, 3.9, 9.4, 28.0, 34.9 (e2e-01 frame 409). `tension-relax` alone: 0.0016 mm change,
  gain below 1. Sampled at 1/16 of a frame, the per-sub-step maxima add up to 3.75 × the net change (e2e-02 frame 27):
  the response oscillates.

2.0.0 measures contact by intersecting triangle pairs, which exist only along the line where two surfaces cross; a
vertex deep inside the other limb is in no pair, so the iterations march the crossing line inward and each iteration
amplifies the change of the one before. That is a property of the method, not of a parameter. The input adds to it:
the gait places the feet without knowing the thighs' girth, so the thighs pass through each other by 17–38 mm.

A second, much smaller effect: `tension-relax` 2.0.0 averages each vertex's edge corrections by the number of edges
currently outside their limits (`cnt` in `correctives/tension-relax2.ts`); when an edge crosses its limit the divisor
changes by one. Bisection isolates this as a jump of 1.5 µm (e2e-02 frame 28) and 7.7 µm (e2e-03 frame 25).

## Alternatives

1. **Temporal filter** (limit the change per frame, or smooth over frames). Hides the response, adds lag and state;
   ruled out by the brief, as in [ADR-026](ADR-026-continuous-correctives.md).
2. **Fewer iterations of 2.0.0.** Lowers the gain (6 at one iteration) by lowering the correction (15.1 instead of
   43.6 mm on e2e-02 frame 27): a reduction of strength, ruled out.
3. **Warm start from the previous frame.** Temporal state; the brief forbids state that makes a frame depend on which
   frames were evaluated before it unless it is checkpointed and proven order-independent, and it would not change the
   gain.
4. **Measure penetration as a volume** (how deep a vertex is inside another body segment), with no find–push loop:
   `skin-contact` 3.0.0.
5. **Keep the correctives out of Part V's inputs** (a safe boundary), whatever the corrective.

## Decision

Both 4 and 5, with 4 as an experiment, not a default.

- **`skin-contact` 3.0.0** (`src/engines/deformation/correctives/contact3.ts`): radial profiles of the limb segments and
  the torso, built as smooth kernel means of the skinned positions; a vertex of another segment inside a profile is
  pushed out by a smooth, saturated function of its depth; a fixed two passes; linear smoothing; the fold guard of
  2.0.0. Selected by version (`--correctives tension-relax,skin-contact@3.0.0`); `DEFAULT_CORRECTIVES` is unchanged.
- **Safe boundary.** Part V (the `character-detail` engine) never consumes corrected positions. It reads bone frames
  from motion tracks (forward kinematics) and head geometry exported from Blender with the production skinning. The
  boundary holds for every stack in the registry: no corrective moves a vertex of the `head` part (neck, head, jaw,
  eyes, face bones), measured as exactly 0 mm on every frame of the three tracks for 2.0.0 and 3.0.0 and pinned by a
  unit test; and an architecture test checks that `src/engines/character-detail/` imports nothing that deforms.
  *Corrected in Round F (amendment below):* the unit test could not fail (nothing reached its head triangle), and
  `skin-contact` 2.0.0 has no head rule: a forearm pressed 5 mm into a head moves head vertices by 7.7 mm. The
  "never moves the head" property holds for `skin-contact` 3.0.0 and 4.x (tested on a fixture that fails without the
  rule), for `tension-relax` only because of its `bones` option (hip and lower spine by default; not tested), and for
  2.0.0 only on frames where nothing presses into the head, which includes every
  track frame measured. The boundary itself, that `character-detail` reads no corrected positions, is unaffected.
  *Round G (amendment below):* the default also moves head vertices on one of 96 C10 poses (1.85 mm); the opt-in
  `skin-contact` 2.1.0 is 2.0.0 with the head pinned. The precise sentence is now "no corrective reaches Part V's
  input", not "no corrective moves the head".

## Reasons

- 3.0.0 removes the measured cause (the iterated pair search) instead of filtering its output. Bisected, it is
  continuous at every probed worst step (the stack's remaining µm jump is `tension-relax`'s; 3.0.0 alone halves to 0
  at e2e-03 frame 25). Its local gain at the 2.0.0 worst points is 5.8 and 0 (2.0.0: 35.6 and 34.9); its largest change
  per frame on the tracks is 17.36 / 10.37 / 9.31 mm (e2e-02, e2e-03, e2e-01) against 2.0.0's 25.85 / 17.48 / 12.95 mm;
  the per-sub-step path over net change at the worst steps is 1.99 and 1.65 (2.0.0: 3.75 and 1.91).
- It is not good enough to be the default. It removes few of the intersections: on the tracks the mean number of
  intersecting pairs goes 69.0 → 63.3 (e2e-02) and 84.5 → 64.9 (e2e-03), where 2.0.0 reaches 20.2 and 1.9, because it
  pushes against a kernel-mean radius, not the other surface, and saturates smoothly. In the C10 mirror it passes 337
  of 384 checks (2.0.0: 379; DQS alone: 326) and adds two folded-face failures in `sit` (ctrl-face-broad-strong
  9 → 11, testbed-security-heavy 17 → 23, references 9 and 17). It is continuity bought with correction, which is
  why it is recorded as an experiment and not as the fix of H1.
- The safe boundary makes H1 irrelevant to the appearance work without depending on which corrective is selected, and
  it is checked, not assumed.

## Evidence

`docs/deformation/benchmarks/motion-track-part5.json` (tracks of both stacks on three bodies, bisection, sub-step paths,
gains, C10 mirror tallies); `tests/deformation-contact3.test.ts` (registration, refusals, continuity over a sweep,
bounded gain, bisection continuous, no hidden state, head region exactly 0 for 2.0.0 and 3.0.0, on a fixture where
nothing reached the head; replaced in Round F by `tests/deformation-head-boundary.test.ts`) and the probe tests in
the same file; [TEMPORAL.md](../TEMPORAL.md) §9.

## Limitations

- H1 for the default stack is still **FAIL** on animation: nothing in the default changed.
- 3.0.0 is measured on three bodies and one track (walking, plus the cup scenario on e2e-01); it is still steep where
  the legs pass each other at speed (up to 3.1 mm per 1/16 of a frame on e2e-03, where the skin moves 9 mm), which is
  the input's fast deep contact, not a discontinuity.
- 3.0.0 corrects only segment-against-segment volume; hands, feet and the head are not segments. Finger contact is not
  corrected by either version.
- The `tension-relax` µm jump is recorded, not fixed: fixing it changes the default stack's output and its pinned
  hashes.

## Consequences

Deformation engine 0.3.0, contract 1.2.0 (additive: a corrective version, probe functions and
`correctiveSpecFromArg`). Making 3.0.0 or any other stack the default, and any production use, remain owner decisions.
Part V results do not depend on H1; any later stage that consumes corrected body positions inherits H1 as open.

## Amendment (Round A): an H1 criterion, surface contact 4.0.0 and `tension-relax` 3.0.0

**Status.** Accepted for the deformation engine as experiments, opt-in by version. The validation default stack, the
engine's disabled-by-default state and every production default are unchanged. H1 stays **FAIL**. This amendment is
recorded here rather than as a new record because it continues this record's decision (an experimental contact
corrective, measured, not made default) and because ADR-029 is already taken by
[character-detail](../../character-detail/adr/ADR-029-engine-boundary-and-data-flow.md).

### Problem

This record left 3.0.0 continuous but far less effective than 2.0.0 (C10 mirror 337 against 379). The follow-up asked
for a selectable stack that passes H1 on the three motion tracks while keeping C10 at least at the default's level and
the intersecting pairs on each track no higher than 2.0.0's, with no warm start or per-sequence state, the head never
moved, and a pass criterion written before measuring and applied the same way to 2.0.0, 3.0.0 and the new stack.

### Decision

1. **The H1 criterion** ([TEMPORAL.md](../TEMPORAL.md) §10.1; `H1_CRITERION`, `h1StepVerdict`, `h1Step` in
   `temporal-probe.ts`, `TEMPORAL_PROBE_VERSION` 1.1.0; CLI `h1`): at each worst step, bisection continuous
   (shrinking, or below 1 µm); at 16 sub-steps no sub-step above a quarter of the sum, path at most 2.5 × the net
   change, and no sub-step's correction change above that sub-step's skin motion; relative gain at the steepest point
   at most 1; on every frame step, correction change at most the skin motion. Local gain reported, not thresholded.
2. **`skin-contact` 4.0.0** (`correctives/contact4.ts`): depth of each vertex behind the partner segments' skinned
   surface, measured as a soft closest-point blend over their triangles, pushed out in a fixed three passes, with the
   2.0.0 fold and edge guards as smooth hold factors; hands and head as fixed partners; no state.
3. **`tension-relax` 3.0.0** (`correctives/tension-relax3.ts`): 2.0.0 with a continuous projection count, which removes
   the micrometre jump of this record's "measured cause".
4. Two stacks measured as candidates: S4 (`tension-relax@3.0.0,skin-contact@4.0.0`) and S42 (S4 followed by
   `skin-contact@2.0.0`), plus S42c0 (S42 with 4.0.0's `clearanceCut` 0) to test the cause of S42's worst failure.
   None is made default, and none is recommended.

### Alternatives considered

Every variant in [TEMPORAL.md](../TEMPORAL.md) §10.3 (push directions, partner cuts, self-contact, clearance rules,
a fold guard in `tension-relax`) was measured and dropped or kept on the C10 mirror and the `h1` probes. A temporal
filter, a warm start and fewer iterations of 2.0.0 stay ruled out for the reasons above.

### Evidence

`docs/deformation/benchmarks/motion-track-h1.json`; [TEMPORAL.md](../TEMPORAL.md) §10.4–10.8:

- C10 mirror: 2.0.0 379, 3.0.0 337, S4 380, S42 380 of 384; Blender (three e2e bodies): 2.0.0, S4 and S42 each 71 of
  72, the same e2e-03 `P0` finger-pair failure.
- Tracks, mean intersecting pairs after the stack (e2e-02, e2e-03, e2e-01): 2.0.0 20.2, 1.88, 130.01; S4 25.89, 7.17,
  137.86; S42 18.02, 1.68, 128.55. Largest change per frame: 2.0.0 25.9, 17.5, 13.0 mm; S4 and S42 21.8, 14.1, 12.2 mm.
- H1: 2.0.0 fails 7 of 8 probed steps; 3.0.0 3 of 7, only by `tension-relax` 2.0.0's µm jump; S4 1 of 7 (e2e-01 frame
  26, hip crease, relative gain 1.60); S42 4 of 8 (worst e2e-02 frame 27, relative gain 40.5 at the groin, from its
  2.0.0 stage). S42 with 4.0.0's clearance kept at crease skin (`clearanceCut` 0) passes e2e-02 frame 27 (0.31): it
  fails 5 of 8 steps instead (e2e-02 frame 28, 5.07, and e2e-01 frame 27, 4.74, at the same groin vertex 4371; e2e-01
  frames 26, 409 and 419, the last two at the right elbow crease), so the 2.0.0 stage's gain moves rather than goes.
  C10 mirror 380; mean pairs 24.34, 1.73 and 128.79, above 2.0.0's on e2e-02.
- The default stack's output is unchanged: `tension-relax` 2.0.0 now runs through a shared core with the hard count,
  compared bit for bit against the 5db5f42 code on 400 real-body poses (all identical) and pinned by a hash test.
  *Corrected in Round F:* those 400 poses were all DQS (the schema default), not two skinning modes. Round F compared
  the whole default stack with the 5db5f42 code over 303 real-body poses in each of linear, dual-quaternion and hybrid
  (`hybridDefault` 0.5) skinning: all identical ([TEMPORAL.md](../TEMPORAL.md) §10.7).
- Tests: `tests/deformation-contact4.test.ts` (15 at Round A; this line said 16 until Round F) and a head test over
  `skin-contact` 2.0.0, 3.0.0 and 4.0.0 in `tests/deformation-contact3.test.ts`, on a fixture where nothing reached the
  head, so it could not fail; Round F replaced it (below).
- Round C, one bounded attempt at the crease ([TEMPORAL.md](../TEMPORAL.md) §10.11; session scripts, not committed):
  a 4.0.0 copy whose partner normal is the barycentric blend of corner vertex normals smoothed over one or two rings
  passes the H1 criterion at every probed step and on every track (largest relative gain 0.37), with
  `tension-relax` 3.0.0 in front. It fails effectiveness: mean pairs 27.35, 7.52 and 137.85 (two rings) and 27.33,
  8.00 and 137.87 (one ring) against 2.0.0's 20.2, 1.88 and 130.01; C10 mirror 378 and 379 with two and one new
  `sit` folded-face failures. With 2.0.0 after it, 5 of 8 steps fail again (relative gain up to 6.43). A torso
  self-contact term weighted by skin-weight difference raised the residual pairs (e2e-03 frames 47 and 21: 39 and 42
  against S4's 37 and 36). The thigh-against-thigh pairs a wider gait would separate are already removed by 4.x, so
  the gait was not changed.

### Consequences

- Deformation engine 0.4.0, contract 1.3.0 (additive: two corrective versions, a probe version, the `h1` command,
  `--output-pairs`). Old versions stay selectable; the default's output and pinned hashes are unchanged.
- H1 is still open for any stage that consumes corrected body positions. The work left is located: the hip crease,
  where a thigh presses into the torso and the torso folds on itself; neither 4.0.0 (no self-contact) nor a 2.0.0 pass
  after it (its gain) handles it continuously. After Round C the H1 part has a measured answer (a smoothed partner
  normal) and the open problem is effectiveness: a continuous corrective for the torso folds at the groin and belly.
  Nothing from Round C is in the code. (Round F: its `normalSweeps` part now is, as `skin-contact` 4.1.0; below.)
- Making any stack the default, and any production use, remain owner decisions.

## Amendment (Round F): `skin-contact` 4.1.0 committed as an experiment; one effectiveness attempt; corrections

**Status.** Accepted for the deformation engine as an experiment, opt-in by version, never the default. The validation
default stack, its output, the engine's disabled-by-default state and every production default are unchanged. H1
stays **FAIL** for every default stack.

### Decision

1. **`skin-contact` 4.1.0** (`correctives/contact4.ts`, `CONTACT41_VERSION`): 4.0.0 plus one option, `normalSweeps`
   (default 1, whole numbers 0–16, others refused): the partner normal at the closest point is the barycentric blend of
   the triangle's corner vertex normals, each smoothed over `normalSweeps` rings of neighbours. With 0 it is 4.0.0 bit
   for bit. Round C's `selfSegments` option is not included (it made the residue larger). With
   `tension-relax@3.0.0` in front it is the only committed stack that passes the H1 criterion at every probed step and
   on every track (Round C's numbers, reproduced with the committed code and the real CLI: [TEMPORAL.md](../TEMPORAL.md)
   §10.12); it is less effective than 2.0.0 and is therefore not recommended, only kept selectable as evidence.
2. **The head rule is stated per version.** `skin-contact` 3.0.0 and 4.x never move a head vertex, tested on a
   fixture where a forearm is pressed into a head (`tests/deformation-head-boundary.test.ts`; the test fails when
   either rule is removed). `tension-relax` (any version) moves no head vertex only because of its `bones` option
   (hip and lower spine by default); that is not tested. `skin-contact` 2.0.0, the default, has no head rule and moves head
   vertices on that fixture (7.7 mm at 5 mm overlap), pinned as a known limitation; on the motion tracks measured so
   far nothing presses into the head and the head region stays at 0 mm. Part V's boundary does not depend on this: the
   `character-detail` engine reads no corrected positions.

### Alternatives considered (the bounded effectiveness attempt)

Under the rule of Round C (H1 at the probed steps and 3b on every track; mean track pairs no higher than 2.0.0's; C10
mirror at least 379 with no new folded-face failure), 4.1.0 with more passes, a second `tension-relax` pass, a 2.0.0
pass with one or two iterations, the edge guard off, a larger `mobileClearance` (0.006–0.015), with more passes, a
smaller `clearanceCut`, a wider `sigma`, two normal sweeps and a wider `junctionCut` were screened or measured
([TEMPORAL.md](../TEMPORAL.md) §10.12). None passed all criteria. The closest, `mobileClearance` 0.01, passes six of
seven H1 steps, leaves fewer pairs than 2.0.0 on e2e-02 and e2e-03 (10.14 and 1.29 against 20.2 and 1.88) with C10 380
and no new fold, and fails on e2e-01: relative gain 21.9 at frame 27 (groin torso skin) and 133.36 pairs against
130.01 (forearm against upper arm at the elbow crease). Nothing from the attempt is committed.

### Evidence

`docs/deformation/benchmarks/motion-track-h1.json` (`roundF`); [TEMPORAL.md](../TEMPORAL.md) §10.7, §10.9, §10.12;
`tests/deformation-contact4.test.ts` (20 tests), `tests/deformation-contact3.test.ts` (9),
`tests/deformation-head-boundary.test.ts` (4; 9 after Round G, 11 after its follow-up). Cost, re-measured back to back in one process (indicative: 3 bodies ×
6 C10 poses, DQS, median of 5 rounds whose spread is up to 1.5 ×): S4 0.92, S42 1.98, S4n1 0.97 and S4n2 0.96 × the
default's time per pose; Round A's 4.3 and 6.6 × came from separate runs and are withdrawn (§10.9).

### Consequences

- Deformation engine version unchanged at 0.4.0 (it is hashed into every configuration fingerprint), contract 1.4.0
  (additive: new corrective versions). The default's output, configuration fingerprint and pinned hashes are unchanged; 4.0.0's and `tension-relax` 3.0.0's outputs are unchanged.
- The work left for H1 with effectiveness is now two located problems on e2e-01 (a continuous correction of the groin
  torso skin under a deeper push, and contact across the elbow crease) on top of Round C's torso folds.
- Making any stack the default, and any production use, remain owner decisions.

## Amendment (Round G): the head under the default stack, and `skin-contact` 2.1.0

**Status.** Accepted for the deformation engine as an experiment, opt-in by version, never the default. The validation
default stack (`tension-relax@2.0.0` + `skin-contact@2.0.0`), its output and configuration fingerprint, the engine's
disabled-by-default state and every production default are unchanged.

### Problem

The Part V safe boundary was written as "no corrective moves the head". Round F showed it is a rule only for
`tension-relax`, `skin-contact` 3.0.0 and 4.x. `skin-contact` 2.0.0, the default, has no head rule: in each of its 8
iterations it gives a need to every vertex of both triangles of every new intersecting pair (not intersecting in the
bind pose, not inside one hand) whatever their body part, spreads it 3 rings, moves those vertices along their normals,
and the projection moves their neighbours. A `head` vertex (neck, head, jaw, eyes, face bones) therefore moves whenever
a head triangle is in a new pair or a need spreads to it. Measured ([TEMPORAL.md](../TEMPORAL.md) §10.13): 7.73, 12.59
and 21.26 mm on the head fixture at 5, 10 and 20 mm of overlap; on the C10 poses (16 rig exports × 6, DQS) one of 96,
bench-05-muscular-female `reach`, 12 `neck01` vertices, up to 1.85 mm (the base of the neck against the upper torso);
0 mm on every frame of the three motion tracks.

### Decision

1. **The boundary is stated precisely.** Part V's `character-detail` engine never consumes corrected positions (it
   reads bone frames from motion tracks and head geometry exported from Blender with the production skinning; an
   architecture test enforces its imports). Part V's output is therefore unaffected by any corrective, the default
   included. What 2.0.0's head movement affects is only the deformation engine's own validation output.
2. **`skin-contact` 2.1.0** (`correctives/contact2.ts`, `CONTACT21_VERSION`; registered in `deform.ts`): 2.0.0's code
   with the `head` part pinned as in 4.x: head vertices never test and their spread is set to 0 after the ring spread,
   so they do not move and have mobility 0 in the projection; head triangles still act as partners. Same options and
   defaults. Where 2.0.0 gives no head vertex a need or a spread, 2.1.0 performs the same operations in the same order
   and returns the same bits: on the thigh fixture (0–9°, alone and after `tension-relax` 2.0.0), on the pressed-sheet
   fixture of `tests/deformation-temporal.test.ts` (2.0.0's recorded hash) and on 95 of the 96 C10 poses; the one that
   differs is bench-05 `reach`, where it keeps the head at 0 mm and non-head vertices differ too (largest difference
   1.9247 mm, on non-head vertices). On the head fixture it
   keeps the head at 0 mm but leaves more pairs than 2.0.0 (only one side of a head pair moves), as 4.0.0 does there.
3. **The default is not changed.** Making 2.1.0 the default would change the default's output wherever 2.0.0 moves the
   head (one C10 pose measured), its configuration fingerprint and the recorded numbers of the default stack. That is
   an owner decision; Round G did not make it.

### Evidence

`tests/deformation-head-boundary.test.ts` (9 tests; 11 after the follow-up): 2.1.0 registered by version only; the configuration fingerprints
of the default stack, of 4.0.0 alone and of no correctives equal f4f8f9c's; head 0 mm for 2.1.0 alone and after
`tension-relax` 2.0.0 at 0–20 mm, with the same assertion failing for 2.0.0; the forearm still pushed; 2.0.0's bits on
the thigh fixture. Mutation: with the pin removed from the 2.1.0 registration the head test fails. Follow-up: deleting
either half of the pin alone left every test green (the forearm-and-head fixture's head is a separate mesh, so no need
spreads into it); two tests on a connected neck fixture (torso and head rings of one tube) now fail when the line that
sets the spread of head vertices to 0 is deleted (forearm pressed into the torso next to the head: the head moves
2.11 mm) and when the line that skips head vertices in the test is deleted (forearm pressed into the head: the torso
moves 1.56 mm).
`tests/deformation-temporal.test.ts` (6): 2.1.0's code path gives 2.0.0's recorded hash on the pressed sheets.
`benchmarks/motion-track-h1.json` (`roundG`).

### Consequences

- Deformation engine version unchanged at 0.4.0, contract 1.4.0 (additive). No existing configuration fingerprint
  changes (pinned by a test).
- Until an owner decision: `skin-contact` 2.1.0, 3.0.0, 4.0.0 and 4.1.0 never move a head vertex (by rule; tested on
  fixtures that fail without the rule; for 2.1.0, each half of its pin fails one test on a connected neck fixture when deleted: setting the spread of head vertices to 0, and skipping them in the test); `tension-relax` (any version) moves no head vertex
  only because of its `bones` option (it moves only vertices whose dominant bone is in `bones`, hip and lower spine by
  default; not tested); `skin-contact` 2.0.0 (the default) and 1.0.0
  have no head rule; Part V is unaffected either way.

## Amendment: Stage III Part VI (global stage 4), engine 0.6.0

[ADR-051](ADR-051-default-stack-and-opt-in-blend.md) puts `skin-contact` 2.1.0 into the default stack. It also measured
a form of the smoothing over time that alternative 1 of this record ruled out: a blend of the corrections of whole
frames without lag or state. That is opt-in; it is not the default, because it missed the rule written for it
([TEMPORAL.md](../TEMPORAL.md) §11.2). The records above leave a change of the default stack to the owner. This one was
made as engineering work of the stage's close-out, and the owner was not asked about it on its own; the engine stays
disabled by default and refused for productions, and any production use remains the owner's decision.