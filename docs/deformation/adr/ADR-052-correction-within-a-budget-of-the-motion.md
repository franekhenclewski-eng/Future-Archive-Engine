# ADR-052. On a track the correction changes only within a budget of the skin's own motion

**Status.** Accepted for the deformation engine (opt-in, disabled by default, refused for productions).
Basis: the owner's instruction of 2026-12-22 that no item of this stage stays open, which gave the session the decision.
Switching the engine on for productions remains the owner's decision.
Stage III Part VI (global stage 4), engine 0.7.0. Amends [ADR-051](ADR-051-default-stack-and-opt-in-blend.md) (time was
solved per pose; the thumb stage worked on squeezed skin too).

## Problem

ADR-051 left criterion H1 failed for the default stack. On the three motion tracks the correction changed by up to 12.96,
25.85 and 17.48 mm from one frame to the next, at places where a real contact comes and goes inside one or two frames: thigh
against thigh in the walk, forearm against upper arm when the figure gets up. The blend of ADR-051 lowered that by a third
and missed its rule twice: it moved the correction in poses that stand still, and it added contact pairs.

Two smaller things rested on it. `tension-relax` 2.0.0 has jumps of 1.5 to 7.7 µm between two poses (H2). And the held grip of
e2e-02 had more pairs inside the hand than the old default (264 against 257 a frame).

## Alternatives

1. **A blend over neighbouring frames** (ADR-051, alternative 3): measured on whole tracks, missed the rule. An average
   dilutes the correction of the frame in contact and reads moving frames into a hold.
2. **A contact solver whose result is continuous and effective**: separating surfaces fixed from the bind pose. Prototyped on
   windows of the tracks. It leaves almost no pairs outside the hands, but the largest change hardly falls (12.96 → 12.81 mm,
   25.85 → 24.63 mm): the thighs do come apart in one frame, so a correction that is right for each pose has to leave in one
   frame. No better solver can remove that; only time can.
3. **A least-squares path under a step limit** (Dykstra's projections). Prototyped on windows. It meets the limit, but it
   spreads the error over all frames near a fast step, the frame in contact included.
4. **A path envelope**: every frame keeps its own correction, bit for bit, unless it cannot be reached inside the budget from
   a frame with a longer one; only there the correction is led in and out.

## Decision

- **Time.** `temporal: 'path-envelope'` is the default on a track. From one frame to the next a vertex's correction changes by
  at most 0.8 of the largest motion of the skin in that step, and never by more than 8 mm
  ([TEMPORAL.md](../TEMPORAL.md) §12.3). In a hold it does not change at all. Between two frames it is the straight line
  between their corrections. `per-pose` and `key-blend` stay selectable.
- **The thumb stage** works on stretched skin only (`strain: 'stretch'`). Squeezed skin at the ball of the thumb was evened out
  and pushed into its neighbours; that is where the additional pairs in the grip came from.
- The other stages, their versions and their options are those of ADR-051. A single pose has no neighbours, so `deformPose`
  and C10 use the stack without the envelope.

## Reasons

- The step limit holds by construction, whatever the corrections are, so it does not depend on the three tracks.
- The frame with the longer correction keeps it, so a contact stays solved as its own solve left it. The frames around it give
  way a little early or late. Of the corrections it changed on the three tracks, 890 of 901 became longer.
- It has no memory. A frame made alone, in any order, on any machine that renders part of a shot has the same bits, which a
  filter that runs along the shot could not give (ADR-026).
- A rule written before the first whole track was run decided, not the look of the numbers (§11.1, §12.1). The first of three
  candidates passed on all three bodies; the other two were not run.

## Evidence

- Whole tracks, every frame, three bodies: [TEMPORAL.md](../TEMPORAL.md) §12.5, `benchmarks/motion-track-part6b.json`.
- C10 and the garment gate: [CORRECTIVES.md](../CORRECTIVES.md), "Engine 0.7.0"; [PART2_INTEGRATION.md](../PART2_INTEGRATION.md);
  `benchmarks/c10-part6b.json`, `benchmarks/joint-volume-part6b.json`, `benchmarks/part2-gate-part6b.json`.
- Tests: `tests/path-envelope.test.ts` (the step limit on random corrections, holds, track ends),
  `tests/deformation-track.test.ts` (H1 on a fixture, holds and cold starts bit for bit), `tests/deformation-temporal.test.ts`
  (pin), `tests/deformation-head-boundary.test.ts` (thumb stage).

## Limitations

- **Contact between two frames is not solved.** Where a contact opens and closes inside one frame, a picture taken between the
  frames shows skin in skin: half-way between frames 25 and 26 of e2e-03 there are 93 pairs up to 3.57 mm deep, where a solve at
  that instant leaves 2 pairs and no depth (§12.6). A film at the track's frame rate has no such picture; motion blur with samples
  between frames would.
- **The candidates were not chosen blind.** They were developed on windows of these same three tracks, and the windows contain
  every step on which the envelope acts, so the whole tracks confirm the windows rather than testing them afresh. Independent of the
  windows were the thumb stage between them, the worst steps a track picks for clause 5, and Blender (§12.2).
- The rule compares with the old default on three tracks of one scenario. It says nothing of other motion, and the fact that
  the largest change now equals the cap on all three shows that the cap is what limits it.
- Some skin gives way before it is touched, or after. It is a few places only: 426 of 434, 425 of 466 and 439 of 446
  frames keep their own correction bit for bit (e2e-03, e2e-02, e2e-01). The largest difference is 18.6 mm, at the thighs of e2e-02
  (frame 29, 99 vertices); in a still the inside of the thigh is visibly flat there for three frames after the legs have parted.
- Where the direction of a push turns within a few frames, a correction can become shorter than the frame's own. It
  happened at 11 vertex-frames of e2e-02, by at most 3.63 mm (frame 28, 23.13 → 19.50 mm); clauses 2 to 4 hold there all the same.
- A frame made alone needs the corrections of its neighbourhood, 18 to 20 of them in the median and at most 45 on the three
  tracks; a track made in order needs no more solves than before ([PERFORMANCE.md](../PERFORMANCE.md), "The path envelope").
- **The thumb stage gives back a part of what it had gained in the C10 poses.** Over the 96 poses of the sixteen bodies the folded
  faces are 661, not 538 as with 0.6.0 (704 with the default of 0.5.0), and the pairs 27,741, not 27,704 (28,068). No C10 check
  changes, in Blender or in the mirror (381 of 384, the e2e bodies 72 of 72), but 81 of the 192 counts now equal their limit, where 0.6.0
  had 25 and 0.5.0 had 102. The squeezed skin that 0.6.0 evened out is left as the skinning puts it; that is the price of the calmer grip.
- `tension-relax` 2.0.0 still has its jumps of at most 7.7 µm between two poses solved one by one. On a track nothing is solved
  between frames, so they do not appear there.
- The limitations of ADR-051 on the shoulder, on joints without a corrective and on three C10 checks of bench bodies stand.

## Consequences

- H1 passes for the default stack on the three tracks. A renderer that takes the corrected skin must know the poses of the whole
  shot, not only of the frame it draws, or be given corrections solved for the shot before.
- The fingerprint of a frame covers the poses of the whole track, because which of them shape it depends on the solves. So a
  changed pose anywhere in the shot gives every frame of it a new fingerprint ([CACHE.md](../CACHE.md)).
- The engine stays off by default and refused for productions; no film changes.
- 0.6.0's behaviour stays selectable: `temporal: 'per-pose'` (`--temporal per-pose`) and, for the thumb stage, `strain: 'both'` in
  the configuration.
