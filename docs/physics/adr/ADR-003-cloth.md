# ADR-003. Cloth

**Status.** Accepted for sheets. Garments on characters do not use this dynamic cloth: Part II fits them per pose, in
the opt-in physics engine that no production stage uses ([ADR-010](ADR-010-garment-fit.md)).

## Context

Garments are skinned in internal Stage 2 (global stage 3), with no contact response (S3-2, S3-3). The audit measured
Rapier cloth and Blender 5.0.1 cloth on the same hanging sheet.

## Decision

- Cloth is a rectangular particle grid in the world spec, simulated by the solver adapter as an anisotropic
  mass-spring sheet ([CLOTH.md](../CLOTH.md)).
- Fabric moduli come from physical material presets and become spring frequencies. The adapter caps stretch
  springs at twice the step rate and floors shear springs at half the weaker stretch frequency, and reports both as
  warnings.
- Blender cloth stays a comparison and authoring candidate; it is not integrated.

## Evidence

- e1 hanging cotton: strain 4.68 % (P12 limit 5 %); solver default softness gave up to 47 %.
- e2 drape on a sphere: no particle inside (P13), clearance 8.3 mm.
- f2 flag: bit-exact repeat and resume (P07, P08).

## Consequences

- At a 240 Hz step, woven cotton is softer than real cotton (real < 3 %). Stiffer fabrics need a higher step rate
  or more iterations; Part II garments must state theirs.
- Garment meshes are not grids. Part II needs arbitrary cloth topology or a different solver path, and collision
  bodies finer than the 16 proxies.
