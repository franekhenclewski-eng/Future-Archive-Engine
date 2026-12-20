# ADR-010. Garment fit: a quasi-static contact solve per pose

**Status.** Accepted for the physics engine (opt-in; disabled by default; no production stage uses it).

## Context

- Internal Stage 2 (global stage 3) garments are skinned to the skeleton, with no contact response. C5 is an
  internal Stage 2 technical failure: skin through sleeves, collars and hips, and an inner layer through the outer one
  on e2e-02 ([STAGE2_HANDOVER_RECONCILIATION.md](../STAGE2_HANDOVER_RECONCILIATION.md)). Part II is to address S3-2,
  S3-3 and S3-4.
- The tolerance is tight: 2 mm, at most 2 % of the covered vertices per item and pose. Part I's capsule proxies are
  too coarse for it ([ADR-005](ADR-005-character-representation.md)).
- Part I cloth is a rectangular mass-spring grid in the Rapier adapter ([ADR-003](ADR-003-cloth.md)). Garment meshes
  are not grids.
- Garments come in layers whose order is stated, not inferred ([ADR-011](ADR-011-layer-order.md)).
- Rapier `@dimforge/rapier3d-deterministic-compat` 0.21.0 is the solver ([ADR-002](ADR-002-rigid-technology.md)) and
  stays so. No new runtime dependency was to be added without need.

## Decision

1. **Correct each pose geometrically.** `GarmentFit` (`src/engines/physics/garment/fit.ts`) solves one pose at a
   time against the posed skin surface, with no time integration.
2. **One unknown per particle.** Each garment particle moves only along the normal of its own skin in that pose. The
   unknown is its height above that skin.
3. **Contacts are bounds.** Lower bound: contact offset over the skin, the layer below, a part worn under the cloth.
   Upper bound: a share (`gapShare` 0.4) of the gap to another body part straight ahead, a part the cloth passes
   under.
4. **Spread by a convex problem.** Between the bounds, minimise Σ w (δi − δj)² + Σ κ δi² with projected
   Gauss–Seidel. The problem is strictly convex with box constraints: one minimum, reached whatever the sweep count.
5. **Coarse-face corrections only tighten bounds** (`skinFaces`, `layerFaces`, `facingFaces`, `partFaces`), so the
   rounds end.
6. **Report what has no solution.** Where the body leaves no room, the layers are placed in order and the place is
   reported (G04, experimental). Nothing is hidden.
7. **Judge with the internal Stage 2 measurement, unchanged** (`src/engines/physics/garment/measure.ts`; 2 mm, 2 %).
8. **Rapier stays the solver** for rigid bodies, ragdolls, joints and the Part I dynamic cloth. The fit is FAE's own
   TypeScript and adds no dependency.

Details: [BODY_GARMENT_COLLISION.md](../BODY_GARMENT_COLLISION.md).

## Evidence

**Results of the fit** ([garment-regressions.json](../benchmarks/garment-regressions.json), five characters, seven
poses):

- failing C5 checks 27 as exported → 2 after the fit; both remaining failures are recorded as FAIL;
- e2e-01-helmet 6 → 0, e2e-02 15 → 1, e2e-03 6 → 1, e2e-01 and e2e-01-field 0 → 0;
- every pose converged and settled; every pose solved twice to the same state hash (G13 pass in 35 of 35);
- no check that passed before fails after (G07 pass in 35 of 35).

Tests: `tests/physics-garment-regressions.test.ts`, 'C5 gate checks failing: 27 as handed over, 2 after the fit — and
those two are recorded as failing' and 'every pose converged and solved twice to the same state (G13); nothing was
skipped'.

**Cost** ([garment.json](../benchmarks/garment.json), 4 vCPU): mean 240 ms per pose for one garment (2136
particles), 709 ms for two layers (5560 particles), 627 ms over all 35 poses of five characters; peak RSS 323–353 MB.

## Rejected

Both were tried in the Part II session on real exports. Their numbers are not in a committed file; the relaxation
solver's code was removed and is not shipped.

**1. Rapier `SoftBodyDesc.trimesh` (Part I's solver).** e2e-02 `sit`: the body as a fixed trimesh collider, the two
garments as trimesh soft bodies, self contacts on, particle radius 1.5 mm, gravity 0, 60 steps.

| measure | as exported | after |
| --- | --- | --- |
| sportsuit skin pokes | 7 vertices | 3 (4.62 mm) |
| worksuit skin pokes | 12 | 15 (9.65 mm) |
| inner layer through outer | 117 vertices | 327 (31.81 mm) |
| shoes under the sportsuit | 0 | 212 |

- Largest particle move 51.9 / 56.9 mm.
- 168 983 ms for the 60 steps (2.8 s per step).
- No layer model and no anchoring to the skeleton.

Worse in three of four measures, and slow: rejected for garment contact.

**2. An own projective-dynamics relaxation solver** (edge springs, hinge bending, a fit spring, inertia, drag,
friction, a swept test, half-space contacts). On e2e-02 `stand`:

- body contact alone converged (residual 223 µm, strain 4.4 %);
- with self contact the upper-arm pokes went (12 → 0–2), but strain was 66–112 %;
- no case with layers converged (residual 0.6–11 mm, strain 300–1000 %);
- full run: `stand` not converged, worksuit pokes 12 → 13; `sit` layer 117 → 70.

Abandoned. One finding was kept: the upper-arm C5 pokes are crossings of the arm's sheet and the trunk's sheet. The fit
therefore needs a rule for "another body part straight ahead": the gap bound.

## Consequences

- **No time.** Each pose is solved on its own. There is no temporal coherence: in the g6 sequence (9 blended frames)
  the result moves up to 16.11 mm more between frames than its input ([garment.json](../benchmarks/garment.json),
  `cases[g6-sequence].popM`; experimental metric, no threshold). A warm start or a filter is needed for animation
  (Part IV).
- **No sideways motion.** A particle cannot slide along the skin. The e2e-03 `reach` collar check stays at 2.25 %
  against 2 % (FAIL).
- **No room, no fix.** The e2e-02 `sit` layer check stays at 2.07 % against 2 % (FAIL): the thigh folded against the
  trunk leaves less room than the two layers need. That room comes from the body's shape in the pose; Part III
  (deformation correctives) may change it, NOT VERIFIED.
- **Self-collision** is handled only between sheets over two facing body parts. A fold over a fold of the same sheet
  is not simulated (DEFERRED).
- **Most material values are unused.** Only thickness and bending stiffness act in the fit
  ([MATERIAL_CALIBRATION.md](../MATERIAL_CALIBRATION.md)).
- **Deterministic on one machine.** The same input gives the same positions bit for bit (tested), so results can be
  cached by fingerprint ([ADR-014](ADR-014-garment-modes-and-cache.md)). Across machines: NOT VERIFIED.
- **Renderer-independent.** The result is positions in the rig's space. No renderer consumes it yet; writing it back
  into a skinned mesh is Part VI (NOT VERIFIED).
- C5 remains an internal Stage 2 technical failure. Internal Stage 2 is not accepted; C7, C11 and C15 are not accepted.

## Revisit when

- animation needs frame-to-frame coherence (Part IV): add a warm start or filter, or a dynamic solve seeded by the
  fit;
- a dynamic garment solver converges on layered characters within the 2 mm / 2 % limits at a usable cost;
- the remaining failures need tangential motion (collar) or the Part III correctives change the room between body
  parts (sit);
- a renderer is wired to fitted garments (Part VI) and shows defects the measurement does not see.
