# ADR-026. Continuous correctives instead of a temporal filter

**Status.** Accepted for the deformation engine (validation only; disabled by default; no production stage uses it).
Stage III Part IV (global stage 4).

## Problem

The Part III default stack was repeatable but not continuous in the pose: the correction jumped by up to 22 mm between
poses an eighth of a frame apart (criterion H1 failed, [TEMPORAL.md](../TEMPORAL.md) §2–3). Each probed jump was traced
to a yes-or-no decision: the guard rounds of `tension-relax` 1.0.0 (0 ↔ 6, halving the mask per connected region) and
the accept/reject steps of `skin-contact` 1.0.0 (by whether a pair count falls), together with its push by the depth
behind a partner's plane, which is already large when two triangles first touch. The Part IV brief rules out a filter
that hides discontinuities but adds lag, drift or delayed response, and rules out reducing the corrective strength as
the fix.

## Alternatives

1. **Temporal filter on the correction** (limit each vertex's change per frame). Simple, but it hides the jump instead
   of removing it, lags behind fast motion, can leave a contact unresolved for frames, and makes a frame's result
   depend on the frames before it. Ruled out by the brief.
2. **Warm start** of `skin-contact` from the previous frame's solution. Adds temporal state that must be an input of
   every call, part of the fingerprint, and reset at cuts; it still keeps the switches, only makes them rarer.
3. **Pose-space model at runtime** ([ADR-018](ADR-018-pose-space.md)). Continuous (3.34 mm per frame at most), but one
   model per body, no hands, 22 of 24 C10 checks on e2e-02.
4. **Remove the decisions**: rewrite both correctives as continuous functions of the pose with a fixed number of
   iterations, keeping their purposes, masks and pair definition.
5. **Lower the strength** until the jumps are small. Ruled out by the brief.

## Decision

Alternative 4, as new versions; the 1.0.0 versions stay selectable for comparison.

- **`tension-relax` 2.0.0** (`correctives/tension-relax2.ts`): fixed per-vertex limits (the input's smallest and largest
  edge ratio within 4 rings) and a mask-weighted projection of the edges back inside them, instead of per-region guard
  rounds.
- **`skin-contact` 2.0.0** (`correctives/contact2.ts`): the push capped by the pair's penetration depth (0 at first
  touch), smooth facing and depth windows, one guard evaluation of smooth hold factors, a fixed 8 iterations, normals
  of the current surface, a Gauss-Seidel projection with smooth mobility, a fold check after the projection. Pairs
  inside one hand are ignored.
- `deformPose()` stays a function of one pose: no state, nothing to reset, no lag or drift by construction.

## Reasons

- It removes the cause found in Part III, not its symptom.
- No temporal state enters the contract, the fingerprint or the cache.
- Measured on the same 12 sequences: largest change per frame 21.98 → 9.95 mm, 99th percentile 18.14 → 3.68 mm, no
  sub-step of the 12 worst steps carries a frame's change, 0.80 mm at 1/64 of a frame. On the three deep contacts
  (`bind→sit`) the largest correction is the same or larger (22.17 → 22.46, 24.74 → 25.29, 14.63 → 16.88 mm), so the
  strength was not reduced there; in the other 9 sequences it fell, because their maximum was at the fingers, which
  2.0.0 no longer corrects, or a pop in `stand→walk` ([TEMPORAL.md](../TEMPORAL.md) §8).

## Evidence

`docs/deformation/benchmarks/temporal-part4.json`, `temporal-jumps-part4.json`, `temporal-jumps-sub64-part4.json`,
`c10-part4.json`, `part2-gate-part4.json`, `performance-part4.json`; regression fixtures in
`tests/deformation-temporal.test.ts` that detect the 1.0.0 jumps and pass with 2.0.0.

## Limitations

- 1.0.0 never returned more intersecting pairs or a newly folded face than its input; 2.0.0 limits both smoothly and
  reports them. Cost: C10 379 of 384 checks against 1.0.0's 382 (two hand checks, one fold at `neck01` on bench-05
  `reach`); in Blender's authoritative measure 71 of 72 against 72 (e2e-03 `P0`, one finger pair over the reference,
  which the mirror counts differently; [TEMPORAL.md](../TEMPORAL.md) §8.5).
- Finger-to-finger contacts are not corrected (with them enabled 2.0.0 made two C10 hand checks worse than DQS); a
  hand contact model is not built.
- Steep local ramps remain (up to 11 × the skin's own motion at 1/64 of a frame); sub-1/64 behaviour, authored or
  captured motion, and bodies other than the three e2e bodies were not measured for continuity.
- C5 e2e-02 `sit` (a Part II layer-fit failure) is 2.42 % with 2.0.0 (registry 2.07 %, 1.0.0 2.90 %), still above 2 %,
  with garment fit 1.0.0.

## Consequences

The validation default stack is `tension-relax@2.0.0`, `skin-contact@2.0.0`; every stored run computed with 1.0.0 has
another fingerprint and is computed again. Enabling the engine in production rendering, and any production default,
remain owner decisions. Engine version 0.2.0.

**Measured after the decision.** Removing the decisions did not make `skin-contact` continuous everywhere. On the
motion engine's reference track (walking, three e2e bodies) the correction of the inner thighs, which pass through
each other, changes by up to 25.9 mm per frame and, at 1/16 and 1/256 of a frame, by many times the skin's own motion
([TEMPORAL.md](../TEMPORAL.md) §8.9). The argument above ("the pair set changes only where a pair's depth is 0")
does not hold in practice for deep, sliding contact; the cause is not established. H1 stays open.
