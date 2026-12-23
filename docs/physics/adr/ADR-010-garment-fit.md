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
5. **Coarse-face corrections only tighten bounds** (`skinFaces`, `layerFaces`, `partFaces`), so the rounds end.
6. **What no height clears is projected** (fit 1.1.0, `project.ts`). A collar beside a neck and a fold whose two sheets
   lie over one another need a sideways move, and so does the chord of a hem that cuts a round arm. After the height fit,
   up to 60 rounds of position-based projection (Müller et al. 2007) move particles in all three directions, only where
   the measurement of point 9 counts a defect or open skin (visible, not covered at all three corners) crosses the cloth.
   Every round is measured, the best state is kept, and a state in which a check fails that passed after the height fit is
   never kept.
7. **A motion is blended in time, then mended** (fit 1.1.0, `GarmentFit.motion`). The frames of a motion are solved alone,
   and the correction of every particle is blended over the frames around it with the cubic B-spline of
   `src/core/key-blend.ts`, knots two frames apart. A blend of two valid states need not be valid, so point 6 runs again on
   the blend, and what is measured is the state after it. The result depends on the motion and the frame, never on the
   order in which frames are asked for, so it can be cached and rendered in pieces.
8. **Report what has no solution.** Where the body leaves no room, the layers are placed in order and the place is
   reported (G04, experimental). Nothing is hidden.
9. **Judge with the internal Stage 2 measurement, unchanged** (`src/engines/physics/garment/measure.ts`; 2 mm, 2 %).
10. **Rapier stays the solver** for rigid bodies, ragdolls, joints and the Part I dynamic cloth. The fit is FAE's own
   TypeScript and adds no dependency.

Details: [BODY_GARMENT_COLLISION.md](../BODY_GARMENT_COLLISION.md).

## Evidence

**Results of the fit** ([garment-regressions.json](../benchmarks/garment-regressions.json), five characters, seven
poses, fit 1.1.0):

- failing C5 checks 27 as exported → 0 after the fit (2 with fit 1.0.0: the collar of e2e-03 in `reach`, 2.25 %, and
  the inner layer of e2e-02 in `sit`, 2.07 %); the same body corrected by the deformation engine (four characters,
  28 poses, session measurement): no failing check, no crossing pair;
- pairs of open skin and cloth triangles that cross: 1363 as exported (410 of skin with no covered corner, 953 at the
  border of the cover) → 0; with fit 1.0.0 58 and 832;
- every pose converged and settled; every pose solved twice to the same state hash (G13 pass in 35 of 35);
- no check that passed before fails after (G07 pass in 35 of 35).

Tests: `tests/physics-garment-regressions.test.ts`, 'C5 gate checks failing: 27 as handed over, none after the fit' and
'every pose converged and solved twice to the same state (G13); nothing was skipped'. On synthetic geometry, each with
the height fit alone as the failing case: `tests/physics-garment-projection.test.ts`.

**In time** ([garment.json](../benchmarks/garment.json), `popM`): the largest move of a particle between two frames beyond
that of its skinned input is 3.57 mm in g6 (nine frames stand → walk → reach; 16.11 mm in Part II), 9.85 mm in g7 (a loose
garment), 16.72 mm in g8 (two layers, stand → sit) and 19.84 mm in g9 (the same in one second at 24 frames per second);
every check passes on every frame. A blend alone, with knots one frame apart, gave 7.02, 16.75 and 25.72 mm in g6 to g8,
and frames of g7 and g8 failed: the skin came back through the cloth halfway between two solutions. Hence knots two frames
apart and the correction after the blend. What stays on two layers is a step between two solutions of about 50 mm, of
which the spline takes up to a third per frame; a smaller one needs a solve that knows the frame before.

**Cost.** CPU time per pose of one solve with its measurements, against fit 1.0.0 on the same machine: 191 → 598 ms for
one garment (2136 particles), 394 → 1565 ms for two layers (5560 particles) ([BENCHMARKS.md](../BENCHMARKS.md)). The wall
times in [garment.json](../benchmarks/garment.json) were taken beside other work: means of 4797–18552 ms per pose, with
two solves each; peak RSS 602–828 MB.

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

- **No dynamics.** A pose alone is solved without time. A motion is blended, not simulated: cloth has no inertia and
  does not swing. The largest step between frames (above) has no accepted limit (G09 family, experimental).
- **A frame costs its neighbours.** A frame of a motion needs the solutions of seven frames (its own and three on each
  side); run in order, each is solved once, and each frame is mended once.
- **No room, no clearance.** In e2e-02 `sit` the thigh folded against the trunk leaves less room than the two layers
  need. The check passes (0.83 % of at most 2 %), but the layers there are pressed against each other, and G04 reports
  the confined particles.
- **Self-collision** is handled between sheets over two facing body parts and, in the last step, where a fold makes the
  measurement count a defect. A fold over a fold that hides no skin is not looked for: over the 35 poses 7794 pairs of
  triangles of one garment cross each other in the skinned input, 6683 after fit 1.0.0 and 6879 after fit 1.1.0 (session
  measurement, not in a committed file). General cloth self-collision stays DEFERRED.
- **`facingFaces` is gone.** Fit 1.0.0 lowered a sheet that straddled skin facing it. With the projection step the
  results are as good without it, and it moved cloth in some poses and not in the next (part of the 16.11 mm).
- **Most material values are unused.** Only thickness and bending stiffness act in the fit
  ([MATERIAL_CALIBRATION.md](../MATERIAL_CALIBRATION.md)).
- **Deterministic on one machine.** The same input gives the same positions bit for bit (tested), so results can be
  cached by fingerprint ([ADR-014](ADR-014-garment-modes-and-cache.md)). Across machines: NOT VERIFIED.
- **Renderer-independent.** The result is positions in the rig's space. No renderer consumes it yet; writing it back
  into a skinned mesh is Part VI (NOT VERIFIED).
- C5 remains an internal Stage 2 technical failure. Internal Stage 2 is not accepted; C7, C11 and C15 are not accepted.

## Revisit when

- clothes have to swing or flutter: a dynamic solve seeded by the fit;
- a dynamic garment solver converges on layered characters within the 2 mm / 2 % limits at a usable cost;
- a renderer is wired to fitted garments (Part VI) and shows defects the measurement does not see.
