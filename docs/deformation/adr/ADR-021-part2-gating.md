# ADR-021. Part II regression gate on corrected skin by correction injection

**Status.** Accepted as the Part III regression method. It is a measurement, not an integration: no Part II result
store, registry or default path is written.

## Problem

The brief requires that corrected skin does not break Part II: C5 failures ≤ 2 (only the two known failures), G07 in
every pose, equipment, feet, determinism and cache unchanged, and no pass turning into a fail. The garment engine reads
dressed exports (`output/_physics/dressed/*.json`) whose body positions are Blender's DQS positions. Re-exporting
dressed characters from Blender with corrected bodies would need a writable corrected body inside Blender.

## Alternatives

1. Re-export dressed characters from Blender with the corrected body.
2. **Inject the correction**: per pose, add the engine's correction (deformed − skinned, both computed by the engine)
   to the body positions of the dressed export, leave the bind pose unchanged, and run the garment engine in
   `validation` mode into a scratch root.

## Decision

Alternative 2, as `npm run deformation -- part2` (`src/cli/deformation.ts`):

- The dressed body is matched to a rig export by its bind positions (within the export rounding, 2·10⁻⁵ m).
- Where the correction is exactly zero the exported coordinate is kept unchanged; elsewhere the sum is rounded to
  10⁻⁵ m, the dressed export's precision.
- The garment engine runs with `cache: false, repeat: true` into `output/_deformation/part2/`, never into
  `output/_physics/garment/` and never writing `docs/physics/benchmarks/garment-regressions.json`.
- Every C5 check is compared by id with the committed registry, and G07 and G13 are read per pose.
- With `--correctives none` the injected correction is zero, so every fingerprint and state hash must equal the
  registry's: this proves the injection itself changes nothing.

## Evidence

[PART2_INTEGRATION.md](../PART2_INTEGRATION.md), `docs/deformation/benchmarks/part2-gate.json`.

## Limitations

- The correction is computed on the rig export's DQS positions and added to the dressed export's positions, which
  equal them to within 0.009 mm; it is not a Blender re-export.
- Only the five dressed exports of Part II are covered.

## Consequences

The Part II registry stays the baseline. Corrected skin is not wired into the garment engine's defaults.

The deformation CLI becomes the second command-line caller of the garment engine's `runDressed()`. The Part II test
"no production code reaches the garment engine" (`tests/physics-garment-pipeline.test.ts`) named the physics CLI as
the only one; it now names both, and requires that the deformation CLI makes exactly one call, in validation mode, and
uses none of the garment benchmark, mode resolution or foot-anchoring entry points. The check on production folders is
unchanged.
