# ADR-028. Volumetric skin contact (3.0.0) as an experiment, and a safe boundary for Part V

**Status.** Accepted for the deformation engine (experimental, opt-in by version; the validation default stack is
unchanged; the engine stays disabled by default and no production stage uses it). Stage III Part V.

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
bounded gain, bisection continuous, no hidden state, head region exactly 0 for 2.0.0 and 3.0.0) and the probe tests in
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
