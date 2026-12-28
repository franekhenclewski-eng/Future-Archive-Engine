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
   unknown is its height above that skin. Its own skin is the nearest of what lies about its place in the bind pose; a
   limb that has come through the cloth beside it is not, while the cloth still stands over the part it was fitted to
   (fit 1.1.0).
3. **Contacts are bounds.** Lower bound: contact offset over the skin, the layer below, a part worn under the cloth.
   Upper bound: a share (`gapShare` 0.4) of the gap to another body part straight ahead, a part the cloth passes
   under.
4. **Spread by a convex problem.** Between the bounds, minimise Σ w (δi − δj)² + Σ κ δi² with projected
   Gauss–Seidel. The problem is strictly convex with box constraints: one minimum, reached whatever the sweep count.
5. **Coarse-face corrections only tighten bounds** (`skinFaces`, `layerFaces`, `partFaces`), so the rounds end.
6. **What no height clears is projected** (fit 1.1.0, `project.ts`). A collar beside a neck and a fold whose two sheets
   lie over one another need a sideways move, and so does the chord of a hem that cuts a round arm. After the height
   fit, up to 60 rounds of position-based projection (Müller et al. 2007) move particles in all three directions, only
   where the measurement of point 9 counts a defect or open skin (visible, not covered at all three corners) crosses the
   cloth. Every round is measured, the best state is kept, and a state in which a check fails that passed after the
   height fit is never kept. Where a check still fails, up to 120 more rounds go on with a wider rule for folds and
   overlapping parts.
7. **A frame of a motion is placed from the frame before it** (fit 1.1.0, `GarmentFit.motion`). The best of many states
   is no continuous function of the pose: on e2e-02 the last bit of the coordinates decides between states up to 14.81
   mm apart. So the frames are solved alone, their corrections are blended in time (the cubic B-spline of
   `src/core/key-blend.ts`, knots two frames apart), and from where the skin has taken it since the frame before a
   particle moves towards that blend by no more than what moves within 50 mm of it, seen from the particle itself
   (`src/core/near-motion.ts`; ten times that where the blend of the height fits, points 2 to 5, moves it), and at most
   4 mm. A state between two valid ones need not be valid, so point 6 runs again within that limit. What it leaves too
   deep in the skin comes out as far as that takes, and that particle alone. In a frame of a motion point 6 corrects
   only what a failing check needs, up to the first state in which none fails: corrections that no check asks for change
   from frame to frame. Only where a check still fails is the cloth within 50 mm of that place, and no other, placed
   towards the solution of its own pose or of the pose after or before, and may move further, 5 mm first and then by as
   little more as lets the checks pass. Where no state passes the check reports it. A frame depends on the motion
   before it and on three frames after it, never on the order in which frames are asked for: its fingerprint names all
   of them, so it can be cached and rendered in pieces.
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
- single poses between the exported ones, each fitted alone: with the joints turned 4 of 316 poses of two characters
  fail (G12, a hand on its way through the loose hem of e2e-03; as frames of a motion they pass, there and back); of 465
  blends in which the vertices move in a straight line, which shortens an arm to a fifth of its length, 3 fail
  ([BODY_GARMENT_COLLISION.md](../BODY_GARMENT_COLLISION.md)). The 35 poses are the gate, not a proof for every pose;
- pairs of open skin and cloth triangles that cross: 1363 as exported (410 of skin with no covered corner, 953 at the
  border of the cover) → 0; with fit 1.0.0 58 and 832;
- every pose converged and settled; every pose solved twice to the same state hash (G13 pass in 35 of 35);
- no check that passed before fails after (G07 pass in 35 of 35).

Tests: `tests/physics-garment-regressions.test.ts`, 'C5 gate checks failing: 27 as handed over, none after the fit' and
'every pose converged and solved twice to the same state (G13); nothing was skipped'. On synthetic geometry, each with
the height fit alone as the failing case: `tests/physics-garment-projection.test.ts`.

**In time** ([garment.json](../benchmarks/garment.json), `stepM`): the largest step of a particle from its skinned
position between two frames, in any direction, is 3.45 mm in g6 (nine frames stand → walk → reach), 7.10 mm in g7 (a
loose garment), 6.38 mm in g8 (two layers, stand → sit) and 6.78 mm in g9 (the same in one second at 24 frames per
second); every check passes on every frame. `popM`, the number of Part II, is the difference of two lengths (how far
the particle moves less how far its skinned position does) and shows only the part of a step that goes along the
motion: 3.36, 5.29, 3.90 and 3.87 mm (g6 16.11 mm in Part II). The tries below were measured with it. `back`, how
often a particle goes there and back by more than 2 mm in two frames, is 0, 21, 8 and 9. What was tried on the way to
this solve:

- a blend alone, with knots one frame apart: 7.02, 16.75 and 25.72 mm in g6 to g8, and frames of g7 and g8 failed: the
  skin came back through the cloth halfway between two solutions. Hence knots two frames apart and the correction after
  the blend;
- that correction for each frame on its own: 9.85, 16.72 and 19.84 mm in g7 to g9, and anything from 16.72 to 28.50 mm
  in g8 and g9 when the last bits of the poses changed or noise of up to 1e-5 m lay on them. A held pose with other last
  bits moved the two layers by 2.44–14.81 mm from one frame to the next. Hence the limit from the frame before: the same
  held pose now moves nothing. With the same changes the largest step of g8 now lies between 6.35 and 6.38 mm
  and of g9 between 6.76 and 6.78 mm, and those of g6 and g7 stay at 3.45 and 7.10 mm
  ([BENCHMARKS.md](../BENCHMARKS.md));
- a limit of 8 mm that a raise could widen: a particle that the blend left lower over its skin than the last step may
  put it was raised to there at once, however far that was. No check fails in those frames, so nothing showed it: steps
  of up to 21.54 mm in g8, 13.76 in g9, 17.12 in g7 and 29.38 mm in e2e-02 `sit` → `walk` (24 frames, eased). Within
  the limit the raise takes several frames; G03 says where that is too long for a particle, and that one comes out at
  once (below). On the frames of g8 a limit of 4 mm then has a largest step of 6.80 mm against 8.00 mm for one of 8 mm,
  and as many particles that move by more than 4 mm in a frame (241 and 246 over the eight steps): the smaller limit
  costs nothing. These two and the pairs of numbers below are session measurements on poses whose last bits are not
  those of the committed file;
- motion near a particle measured in the room: the seated e2e-02 carried on by 58 mm a frame flickered by up to 3.62 mm,
  turned by 3.75° a frame by 4.96 mm, although nothing moved on the figure. Measured from the particle itself: 0 and
  0 mm;
- a greater width on the way to the blend: in the frame of g7 in which a fingertip goes through the hem, skin crosses
  the cloth with every width (45 pairs), because the blend lies between two solutions there. On the way to the solution
  of the pose itself 7 mm are enough. Hence the other aim where a check fails;
- that wider step for the whole garment where one particle is too deep in the skin: on a walk of the motion engine
  (0.3.0, e2e-02) a thigh that passes the other one takes a single particle of the crotch up to 37 mm in. No width short of no
  limit at all lets G03 pass then, and up to 45 particles moved by more than 12 mm in the frame, the furthest by 42.36
  mm. Hence only what is too deep comes out: over the 61 frames of that walk 28 particle steps are longer than 8 mm,
  against 236 with the raise without a limit, and no check fails. The furthest single particle still moved by 38.65 mm
  in the frame in which the thighs pass (22.69 mm with the fit as it is now);
- 8 mm at once where a check fails within 4 mm: steps of 8.30 mm in g8 and 10.57 mm in g7, against 6.80 and 7.99 mm when
  the width grows by a millimetre at a time;
- the nearest skin of its own as the frame of every particle: in an armpit that is the trunk in one frame and the arm in
  the next. Where the arm came through the particle, it left the arm by the nearer side, and the side changed between
  two frames: steps of 26.35 and 22.03 mm in e2e-03 `sit` → `reach` (13 and 25 frames) and of 18.78 mm under an arm that
  circles, in blends that no committed motion holds, and no check fails there either. A particle keeps the skin of the
  limb it is anchored to while it stands over it (point 2): 5.65, 4.27 and 6.97 mm;
- the last step as it works on a pose alone, also in the frames of a motion: it corrects every defect it counts and
  keeps the best of its rounds. Which round that is changes from frame to frame: `back` 24, 40 and 110 in g7 to g9, and
  in two frames of g7 a round against three open pairs took the collar of e2e-03 down until covered skin showed over it
  (133 mm² from the worst view, 12 now). Stopping after five rounds without a better state left the flicker as it was
  (36 such steps in g8, seen from the skin), one round of every correction and then only what a check needs left 32;
  none that no check needs, 7;
- all cloth of the figure towards the solution of its own pose where a check fails somewhere: cloth 40 cm away went
  there and back too, and where that solution fails as well (e2e-03 `reach` → `sit` with the joints turned, 13 frames)
  no way was left. Now only the cloth within 50 mm, and the solutions of the poses beside it as well. The place where
  the skin took the cloth, as a further way, changed nothing in any motion measured;
- a path planned over the whole motion, which never moves faster than the limit and stays as near as it can to the fits
  of the frames (a review measured it): 4.00 mm in g8 and g9 and no failing check, against 6.38 and 6.78 mm, with more
  strain in the cloth (p99.9 of the edges 1.12 against 0.59 in g8). On the loose garment of e2e-03 checks fail with it
  (three of C5 and 98 crossing pairs in g7), and it needs the whole motion before its first frame. Not taken;
- a share of 0.8 in that limit: cloth over a finger that moves on at a steady pace stayed behind it;
- what the blend of the height fits (points 2 to 5) changes, without a bound: a seated pose with 10 micrometres of noise
  moved the cloth of e2e-03 by 1.8 mm a frame. Without that part of the limit g6 to g9 jump as far as with it, but cloth
  cannot start ahead of a contact in a motion that starts slowly: e2e-02 `stand` → `present`, 13 frames, eased, 17.66 mm
  against 10.72 mm (`popM`, measured with the limit of 8 mm).

**Cost.** CPU time per pose of one solve with its measurements, against fit 1.0.0 on the same machine: 102 → 386 ms for
one garment (2136 particles), 339 → 1284 ms for two layers (5560 particles) ([BENCHMARKS.md](../BENCHMARKS.md)). The
wall times in [garment.json](../benchmarks/garment.json) were taken beside other work: means of 1703–6394 ms per pose,
with two solves each; peak RSS 433–553 MB, one process for all cases.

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

- **No dynamics.** A pose alone is solved without time. The frames of a motion are placed one from the other, not
  simulated: cloth has no inertia and does not swing. The largest step between frames (above) has no accepted limit (G09
  family, experimental).
- **A frame costs the motion before it.** It needs the frame before it, and that one its own, and the solutions of seven
  frames (its own and three on each side). Run in order, each pose is solved once and each frame is placed once; the
  last frame asked for alone costs all of them. A result in the cache is not read as a frame before: a run that starts
  in the middle of a motion places the earlier frames again.
- **It depends on the frame rate.** The limit of a step, the wider ones and the knots of the blend count frames, not
  seconds. The same movement in 13 and in 25 frames (e2e-03 `sit` → `reach`) leaves single particles 1.90 to 6.96 mm
  apart at the instants both have, 0.054 mm in the mean. A motion is solved at the frame rate it is rendered at.
- **The history stays in the cloth.** What a frame ends in depends on how it was reached: the same pose at the end of
  two motions can hold the cloth in two states, both of which pass the checks.
- **No room, no clearance.** In e2e-02 `sit` the thigh folded against the trunk leaves less room than the two layers
  need. The check passes (0.71 % of at most 2 %), but the layers there are pressed against each other, and G04 reports
  the confined particles.
- **Self-collision** is handled between sheets over two facing body parts and, in the last step, where a fold makes the
  measurement count a defect. A fold over a fold that hides no skin is not looked for: over the 35 poses 7794 pairs of
  triangles of one garment cross each other in the skinned input, 6683 after fit 1.0.0 and 6905 after fit 1.1.0 (session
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
