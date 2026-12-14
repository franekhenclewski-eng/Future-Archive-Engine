# ADR-020. Deformation output contract, fingerprints and result store

**Status.** Accepted for the deformation engine (opt-in).

## Problem

Corrected positions are new data. Consumers (the Part II garment engine as a test, a future renderer integration)
need a stable contract, and a stored result must never be reused when anything that changes it has changed. The brief
lists geometry, topology, weights, skeleton, pose, correctives, morphology, algorithm/version, quality and config as
fingerprint inputs, asks to keep the appearance-independent garment fingerprint, and forbids claiming cross-machine
determinism that was not tested.

## Decision

- **Contract** `fae.deformation.output/1` (`contracts.ts`): per pose the corrected positions in the rig's space
  (`DEFORMATION_FRAME`: metres, +Z up, facing −Y, the order of the rig export's vertices), the per-corrective
  diagnostics (`id`, `version`, `ms`, moved vertices, max and mean displacement, detail), the largest correction and
  the out-of-range list; plus the config and the fingerprint.
- **Fingerprints** (`fingerprint.ts`): `bodyIdentity` hashes topology, bind positions (float64 bits), weights,
  skeleton (bones, parents, rest matrices) and vertex labels; `configFingerprint` hashes the contract, engine version,
  skinning mode and version, hybrid settings, each enabled corrective's id, version and resolved options, and
  quality; `poseFingerprint` adds the pose's bone matrices; a run's fingerprint is the body identity, the config,
  every pose and, when a `pose-space` corrective is enabled, the content hash of each model it names
  (`modelFingerprints`, `run.ts`; added in Part III after a retrained model under the same file name was found to be
  served the old result). Names, ids, colours and appearance never enter.
- **Store**: `output/_deformation/<character>/runs/<mode>-<fingerprint>/` with `deformation.json`, `positions.bin`
  (float64) and `positions.json`. A stored run is reused only if its fingerprint and the hash of its positions match.
- **Garment fingerprints are unchanged**: the deformation engine adds nothing to the physics engine's fingerprints.
  A corrected body is a different body surface to the garment engine and so gets different garment fingerprints
  through the existing mechanism, while a zero correction reproduces them exactly
  ([PART2_INTEGRATION.md](../PART2_INTEGRATION.md)).

## Evidence

`tests/deformation-engine.test.ts` ("configs refuse unknown correctives, versions, options and option values of the wrong kind, and
fingerprint what matters", "body identity covers geometry, weights, skeleton and labels", "a trained model reproduces its training
correction, survives a file round trip, and a model that cannot be evaluated is refused"); a repeated `run` of
e2e-01 reads the stored result in 0.4 s, against 29.2 s to compute it on a shared 4-vCPU container (8.3 s for the
whole command including Node.js start-up and the C10 mirror on the stored positions; [CACHE.md](../CACHE.md)).

## Limitations

- Determinism is tested within one machine and one Node.js build (repeat runs, identical bytes). Cross-machine
  determinism has **not** been tested: the solvers use float64 arithmetic in a fixed order but `Math` functions are
  not guaranteed bit-identical across platforms.
- Morphology enters only through the body's geometry and weights; the generator's request parameters are not hashed
  separately.

## Consequences

Any change to an algorithm or default option must bump the corrective's version (and so every fingerprint).
