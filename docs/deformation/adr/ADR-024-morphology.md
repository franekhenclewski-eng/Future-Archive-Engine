# ADR-024. Morphology: one configuration for every body, per-body data refused on another body

**Status.** Accepted for the opt-in deformation engine. Measured on sixteen bodies; no production change.

## Problem

The brief (§7.2, §7.3) requires that the engine not depend on one reference character, that morphology changes do
not break the architecture or make correctives behave unexpectedly, that a corrective dataset that is not valid for a
morphology be detected and reported, and that the tested morphologies, supported ranges and limitations be
documented. It also forbids body-shape sliders without a coherent parameter model.

## Alternatives

1. **Correctives tuned per body or per morphology class** (option sets selected by height, weight or gender).
2. **Datasets per body** (sculpted or trained correctives stored per body) as the main mechanism.
3. **One configuration computed from each body's own bind shape**, with per-body data only where it cannot be avoided
   (the pose-space model), refused on any other body.

## Decision

Alternative 3:

- The default stack (`tension-relax`, `skin-contact`) has one option set for every body. Its thresholds are relative to
  each body's own rest edge lengths and to its own skinned input; nothing reads a reference body or a per-body table.
- Body shape enters only through the body's geometry, weights and labels, all of which are in the body identity and the
  fingerprint ([ADR-020](ADR-020-output-contract-and-cache.md)). Part III adds no shape parameter: shapes come from
  the internal Stage 2 (global stage 3) generator's `fae-anthro@1.1.0` model.
- The pose-space model is the one per-body dataset. It stores its body's topology hash and bind hash, and the engine
  refuses it on a body with another topology ("trained on another mesh") or another bind shape ("trained on another
  body shape"). A model file is read through a validating reader that refuses files it cannot evaluate. Poses outside
  a model's training range are reported per pose.

## Reasons

- Alternative 1 would hide a morphology dependence in a table and needs a body-shape classification the generator does
  not have; alternative 2 needs data per body, which a generator of arbitrary bodies cannot supply.
- Relative thresholds are what made one configuration sufficient: the same options take 326 to 382 of 384 C10 checks
  across the sixteen bodies, with no check made to fail.
- Refusing a dataset by hash is exact and cheap. A model trained on another body of the same mesh would apply that
  body's corrections per vertex, so "same mesh" is not enough.

## Evidence

[MORPHOLOGY.md](../MORPHOLOGY.md) (bodies, ranges, per-body results, what is detected),
`docs/deformation/benchmarks/c10.json` (`mirror.rows`, 96 rows), [C10_DIAGNOSIS.md](../C10_DIAGNOSIS.md) (Blender's
authoritative C10 on the three e2e bodies). Tests in `tests/deformation-engine.test.ts`: "a pose with no correctives is
plain skinning, and the bind pose needs no correction" (both refusals) and "a trained model reproduces its training
correction, survives a file round trip, and a model that cannot be evaluated is refused".

## Limitations

- Sixteen bodies from one generator, one mesh and one rig; heights 1.53–1.95 m, adults aged 24–74, `proportions` 0.5
  only, one asymmetric body. Outside these ranges the result is NOT VERIFIED.
- Twelve of the bodies were measured with the TypeScript mirror only (rebuilt by the current generator code).
- Two C10 checks still fail after correction (bench-02 `walk` edgeMin, bench-06 `reach` folded); both failed before.
- Absolute lengths in the options (contact margin 0.2 mm, largest contact depth 0.06 m) are not scaled with body size.
- A rig with other bone names is not detected: `tension-relax` silently does nothing on it.

## Consequences

- A new generated body needs no retraining or tuning for the default stack; it does need its own rig export.
- A pose-space model remains a per-body artefact. Part IV (animation) must train one per body, or use a feature space
  that does not depend on the body, before it can rely on pose-space correction.
- Bodies outside the measured ranges (children, very large adults, strong asymmetry) need their own measurement
  before any claim of support.
