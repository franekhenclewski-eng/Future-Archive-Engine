# ADR-051. A new default skin correction; a blend over time stays opt-in

**Status.** Accepted for the deformation engine (opt-in, disabled by default, refused for productions). An engineering
decision of the stage's close-out; the owner was not asked about it on its own, and switching the engine on for
productions remains the owner's decision. Stage III Part VI (global stage 4), engine 0.6.0. Amends
[ADR-027](ADR-027-joint-volume-and-support.md) (`joint-volume` was not in the default stack) and
[ADR-028](ADR-028-volumetric-contact-and-safe-boundary.md) (`skin-contact` 2.1.0 is in the default stack; its
alternative 1, smoothing the correction over time, was measured and is opt-in). Amended by
[ADR-052](ADR-052-correction-within-a-budget-of-the-motion.md) (engine 0.7.0): on a track the default is a path
envelope, which passes H1, the thumb stage works on stretched skin only, and the blend of this record is removed
(`src/core/key-blend.ts` stays; the cloth reads it).

## Problem

The default stack of engine 0.5.0 (`tension-relax` 2.0.0 + `skin-contact` 2.0.0, solved for every pose on its own) had
four open defects:

- **Time (H1).** On animation the contact solve amplifies the skin's motion up to 35 times, so the correction jumps from
  frame to frame ([TEMPORAL.md](../TEMPORAL.md) §9.1). Every contact solver written since that passed the H1 criterion
  left more contacts than the default (§10).
- **The hand.** C10 `P0` of e2e-03 failed in Blender by one finger pair.
- **The head.** `skin-contact` 2.0.0 has no head rule and moved neck skin by 1.85 mm in one of 96 poses.
- **The shoulder.** The raised shoulder loses 28 to 43 % of its volume; `joint-volume` restored half of it but broke three
  C10 checks, so it was left out.

They meet in one place, the default stack, so they were worked on as one version of it. The last three are solved or reduced;
the first is not.

## Alternatives

For time:

1. **Another contact solver**, continuous by construction: `skin-contact` 3.0.0, 4.0.0, 4.1.0. Built and measured in
   Part V: smooth, but less effective than the default on every track.
2. **A filter with memory** (exponential, warm start). It lags, and a frame made alone differs from the same frame of
   the film, so a render could not be split or resumed. ADR-026 rejected it for those reasons.
3. **A blend of the corrections of neighbouring whole frames** with a symmetric kernel: no lag, no memory. ADR-028
   rejected smoothing over time because it softens the contact just when it is needed. The measurements agree for the
   plain blend (contacts up to 6.82 mm deep on e2e-03 against 1.71 mm). Widening each key to the longest correction of its
   neighbourhood first removes most of that (1.47 mm there), but not every miss of the rule.

For the shoulder: `joint-volume` 1.0.0 as it is (breaks checks); the same behind a relaxed shoulder at a lower gain;
nothing.

For the head: a hard cut of the weights at the head part (leaves a step in the neck); a fade over the last mesh rings.

## Decision

- **Stack** (`DEFAULT_CORRECTIVES`): `tension-relax` 2.0.0 at hip and shoulder; `tension-relax` 2.0.0 at the thumb with
  3 iterations; `joint-volume` 1.1.0 at the shoulder with gain 0.4; `skin-contact` 2.1.0. No stage moves the head
  ([CORRECTIVES.md](../CORRECTIVES.md), "The default stack of engine 0.6.0").
- **`joint-volume` 1.1.0:** 1.0.0 with weights that fade to zero over the four mesh rings before the head part.
- **Time:** every pose is solved on its own (`temporal: 'per-pose'`), as before. The blend of the envelope is built, tested and
  opt-in (`temporal: 'key-blend'`, `--temporal key-blend`). It is not the default, because no candidate passed the rule
  committed before the runs. **H1 stays FAIL for the default stack.**
- A single pose has no neighbours, so `deformPose` and C10 use the stack without the blend, whatever `temporal` says.

## Reasons

- **The stack** keeps every C10 check of the old one and wins three, the `P0` pairs of e2e-03, bench-02 and bench-06: 381 of
  384 on sixteen bodies in Blender (378 before; the three e2e bodies 72 of 72) and 381 in the mirror (379). The raised
  shoulder loses 13.7 to 24.5 % of its volume instead of 27.9 to 42.6 %. No stage moves the head, on any of the 96 C10 poses
  or any frame of the three motion tracks. What the two added stages cost in time is less than the noise of the
  measurements ([PERFORMANCE.md](../PERFORMANCE.md), "Part VI").
- **Joint volume at a lower gain, behind a relaxed shoulder:** at full gain it breaks `overhead` checks; at 0.4 it breaks
  none.
- **No blend by default.** The rule asked for less change from frame to frame without more contact, and for a correction
  that never moves more than the skin. The envelope blend cuts the largest change by about a third on every body, but it
  adds pairs outside the hands on e2e-02 and e2e-03 and moves the correction on 17 to 20 steps a track where the skin moves
  less, mostly at the ends of held poses. The rule was not changed to fit it.

## Evidence

- The rule the candidates were judged by was committed before any whole track was run: [TEMPORAL.md](../TEMPORAL.md)
  §11.1; the results are in §11.2, every frame in `benchmarks/motion-track-part6.json`.
- C10: [CORRECTIVES.md](../CORRECTIVES.md), "The default stack of engine 0.6.0"; `benchmarks/c10-part6.json`,
  `benchmarks/joint-volume-part6.json`. The Part II garment gate: `benchmarks/part2-gate-part6.json`.
- Tests: `tests/deformation-track.test.ts`, `tests/deformation-temporal.test.ts` (pin),
  `tests/deformation-head-boundary.test.ts`, `tests/deformation-joint-volume.test.ts`,
  `tests/deformation-c10.test.ts` (real body, where its export exists).

## Limitations

- (Until engine 0.7.0, ADR-052.) H1 is FAIL for the default: on fast steps the correction still changes much faster than the skin (up to 25.85 mm from one
  frame to the next on e2e-02). What rested on the blend becoming the default is open with it.
- The change is spread over more vertices than before: its 90th percentile rises from 2.53 to 2.83 mm on e2e-01 and from 1.55
  to 1.88 mm on e2e-03. The thumb stage does that while the hand moves to the cup and back; the four such steps probed pass
  the H1 criterion ([TEMPORAL.md](../TEMPORAL.md) §11.3).
- (Until engine 0.7.0, ADR-052.) On e2e-02 the held grip has more pairs inside the hand (264 instead of 257 a frame).
- The shoulder's loss is halved, not gone; the crease next to the neck stays, and from behind a small ridge shows on top of
  the raised shoulder. Elbow, wrist, fingers, knee and the hip volume lost to contact are not corrected.
- C5 in the Part II gate is 89 of 91 as before, with the same two failures. The one at e2e-02 `sit` reads 2.42 % instead of
  2.31 %: two vertices whose side of the cloth is decided by rounding, not by the skin
  ([PART2_INTEGRATION.md](../PART2_INTEGRATION.md)). Garment fit 1.1.0 passes all 91.
- Three C10 checks still fail on three synthetic bench bodies, by one edge and two polygons
  ([CORRECTIVES.md](../CORRECTIVES.md), "The default stack of engine 0.6.0").

## Consequences

- With the opt-in blend, the fingerprint of a frame of a track covers the poses of every frame it reads, so a changed pose
  invalidates the frames around it as well, and a renderer would have to know the motion of the whole shot, not only the
  frame it draws. The default needs neither.
- A later attempt at H1 has a rule, a yardstick and three measured tracks to start from (TEMPORAL.md §11.5).
- 0.5.0's behaviour stays selectable: `--correctives tension-relax@2.0.0,skin-contact@2.0.0`.
