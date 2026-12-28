# Body–garment collision (Stage III Part II)

Stage III Part II is work inside global stage 4.

`src/engines/physics/garment/` corrects the skinned garments of a generated character, one pose at a time, so that
the skin stays inside the cloth and each layer stays inside the one over it. The core is `GarmentFit` in
`src/engines/physics/garment/fit.ts` (`GARMENT_FIT_VERSION` 1.1.0).

**Status.**

- **Implemented and opt-in.** The engine is disabled by default ([FEATURE_FLAGS.md](FEATURE_FLAGS.md)). No production
  render, approved project or ARCHIVE 001–003 uses it. Production use is refused while
  `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false (`src/engines/physics/garment/modes.ts`).
- **Quasi-static.** It is a geometric contact solve of one pose, not a dynamic simulation. A frame of a motion is placed
  from the frame before it, so that the clothes jump less and rest on a held pose. Why:
  [adr/ADR-010-garment-fit.md](adr/ADR-010-garment-fit.md).
- **Measured on five generated characters in seven poses.** Failing C5 checks: 27 as exported, 0 after the fit (2 with
  fit 1.0.0 of Part II). The skinned garments without the fit still fail C5: it is still an internal Stage 2
  (global stage 3) technical failure of the production path.
- **Not the solver.** The fit is FAE's own code and does not call Rapier. Rapier
  `@dimforge/rapier3d-deterministic-compat` 0.21.0 stays the engine's solver for rigid bodies, ragdolls, foot anchors
  and the Part I dynamic cloth.

Related documents: [MULTI_LAYER_CLOTHING.md](MULTI_LAYER_CLOTHING.md) (layers),
[MATERIAL_CALIBRATION.md](MATERIAL_CALIBRATION.md) (garment materials),
[EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md) (worn parts), [CACHE_AND_FINGERPRINTS.md](CACHE_AND_FINGERPRINTS.md),
[PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md).

## Files

| file | what it does |
| --- | --- |
| `src/engines/physics/garment/contracts.ts` | body collision contract, garments, layer relations, contact diagnostics, run modes |
| `src/engines/physics/garment/mesh.ts` | triangle BVH: nearest point, ray cast, signed distance with the internal Stage 2 sign convention |
| `src/engines/physics/garment/body-surface.ts` | posed skin as a collision surface, sign from angle-weighted pseudo-normals |
| `src/engines/physics/garment/regions.ts` | 18 anatomical regions per skin vertex |
| `src/engines/physics/garment/fit.ts` | `GarmentFit`: the per-pose contact solve, and the solve of a motion frame after frame |
| `src/engines/physics/garment/project.ts` | the last step of the solve: what a height above the skin cannot clear |
| `src/engines/physics/garment/measure.ts` | the internal Stage 2 measurements (C5), reimplemented with the same definitions |
| `src/engines/physics/garment/dressed.ts`, `src/engines/physics/garment/dressed-solve.ts` | read a dressed export, build and solve the system |
| `src/engines/physics/garment/qc.ts` | garment QC G01–G13 |
| `src/engines/physics/blender/export_dressed.py` | Blender export of a dressed character in its poses (read-only on the character) |

## Body collision contract

`BodyCollisionSchema` in `src/engines/physics/garment/contracts.ts`. It is exported from
`src/engines/physics/index.ts`.

| field | default | meaning |
| --- | --- | --- |
| `representation` | `surface` | the posed skin triangles themselves (the only value) |
| `marginM` | 0.03 m | collision margin: how far along a particle's line of travel another body part is looked for |
| `swept` | true | each particle's line of travel is ray-tested against the rest of the body; false: no gap bounds |
| `defaults` | see below | parameters of every region |
| `regions` | `{}` | per-region overrides of `defaults` |

Region parameters (`RegionParamsSchema`):

| field | default | meaning |
| --- | --- | --- |
| `enabled` | true | false masks the region: garments do not collide with it |
| `skinOffsetM` | 0.0005 m | distance kept between the skin and the near face of the cloth |
| `renderSeparationM` | 0 | extra distance kept over visible skin (a display need) |
| `maxDepthM` | 0.04 m | a garment point deeper than this is a body overlap: reported, not moved |
| `intentionalContact` | false | the garment is meant to touch here; only marks the diagnostic `intentional` |

`DEFAULT_BODY_COLLISION` sets `intentionalContact` on wrists, ankles and neck, and `renderSeparationM` 0.0005 m on
the hands. The Part I capsule proxies stay the rigid-body representation of a character
([CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md)). They are not used for cloth.

### Distances that are kept apart

| distance | where it lives | value |
| --- | --- | --- |
| penetration tolerance | the measurement (`measure.ts`, garment QC) | 2 mm (internal Stage 2 C5; Part I P13) |
| collision margin | `marginM` | 0.03 m; a detection distance, not a clearance |
| garment thickness | the material, `thicknessM` | 0.2–0.9 mm across the 8 presets |
| contact offset | `skinOffsetM` + half the thickness | 0.0005 m + half the thickness |
| render separation | `renderSeparationM` | 0, hands 0.0005 m |
| intentional contact | the region, `intentionalContact` | a mark, not a distance: a contact there is meant |

Worn parts have a clearance of their own (`minClearanceM`, [EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md)); the
fit does use that one.

The clearance a garment was designed with (internal Stage 2 `clearance`) is in its skinned positions, not in the
contract. The contracts are strict (`fae.physics.garment/2`): a field that nothing reads is refused, not stored. The
fields that were stored and ignored until then are gone: region `friction`, and `kind`, `clearanceM`, `selfCollision`
and `meshes` of a garment.

Test: `tests/physics-garment.test.ts`, 'keeps penetration tolerance, margin, thickness, contact offset and render
separation apart'.

### Anatomical regions

18 regions (`BODY_REGIONS`): head, neck, shoulders, chest, abdomen, back, pelvis, hips, upperArms, elbows, forearms,
wrists, hands, thighs, knees, calves, ankles, feet. `TORSO_REGIONS` is chest, abdomen and back.

`bodyRegions()` gives every skin vertex one region and a side:

1. **Bone.** The bone that moves the vertex most, by name (the generator's default rig). An unknown bone name falls
   back to chest.
2. **Facing.** Trunk skin that faces backwards in the bind pose is back. Pelvis and upper-thigh skin facing sideways is
   hips.
3. **Joints.** Vertices within a radius of the line where two bone groups meet: elbows 0.045 m, knees 0.06 m, wrists
   0.03 m, ankles 0.045 m (`JOINT_RADIUS`).

The map is deterministic. Tests: `tests/physics-garment.test.ts`, 'names the anatomical regions the brief lists, each
with parameters of its own' and 'maps bones to regions deterministically'.

## Body surface

`BodySurface` (`src/engines/physics/garment/body-surface.ts`) is the posed skin with a triangle BVH
(`src/engines/physics/garment/mesh.ts`).

- **Queries.** Nearest point (triangle, barycentric coordinates, distance, lateral offset) and ray casts.
- **Pose change.** `update()` moves the vertices, refits the BVH and recomputes the normals. Nothing is rebuilt.
- **Sign in the fit.** From the angle-weighted pseudo-normal of the nearest feature (face, edge or vertex). It is
  correct at creases, where the nearest triangle's own normal can give the wrong sign.
- **Sign in the measurement.** `MeshBvh` gives the sign from the nearest triangle's normal. That is the internal Stage 2
  convention (the same query as Blender's `BVHTree.find_nearest`). C5 is judged with it only.

Test: `tests/physics-garment.test.ts`, 'measures signed distance to the posed skin and follows a pose without being
rebuilt'.

## The fit

A skinned garment follows the skeleton, not the skin. In a pose its particles can end up inside the body, inside the
layer under them, or across a body part they do not belong to. `GarmentFit.solve()` corrects one pose.

**One unknown per particle.** Each particle is anchored in the bind pose to the nearest skin within `ownReach`. In
the pose, its frame is the nearest skin of its own within `frameReach`. Skin is its own when it lay within `ownReach`
of the particle in the bind pose and its normal now has a cosine above `ownCos` with the anchor skin's normal. The
particle moves only along that frame's normal. The unknown is its height δ above that skin.

Cloth of an armpit has skin of its own on two parts of the body, the trunk and the arm. Where the nearest skin of its
own belongs to another limb than its anchor (`limbs()` in `regions.ts`: head and trunk, each arm, each leg) and that
limb has come through the particle, while the particle still stands over the skin of its anchor's part, that skin stays
its own. The limb is then the other body part ahead (below) and the cloth lies between the two. Taken for its own skin,
the limb threw the particle out by its nearest side: one way in one frame of a motion and the other way in the next, by
up to 26 mm (e2e-03 `sit` → `reach`). Test: `tests/physics-garment.test.ts`, 'cloth over the trunk that an arm has gone
through stays on the trunk’s side of it, whichever side of the arm is nearer'.

**Every contact is a bound on the height.**

- **lo, body.** At least the contact offset: `skinOffsetM` + half the thickness, plus `renderSeparationM` over visible
  skin. A particle deeper than `maxDepthM` is not moved; it is reported as a body overlap.
- **hi, another body part ahead** (only with `swept`). A ray along the normal, `gapReach` long (default: the
  contract's `marginM`). If it hits another part of the body at distance gap, hi = `gapShare` × gap − half the
  thickness. The rest of the gap belongs to the cloth on the other part, so two sheets over two limbs cannot cross.
- **No room.** If hi < lo, or the ray leaves a body part (the two parts overlap), there is no valid height. The
  garments are placed in layer order over the room there is, and the particle is reported as `confined` or
  `body-overlap` (G04).
- **lo, layer below.** The outer garment stays above the inner one by the two half thicknesses plus `gapM`
  ([MULTI_LAYER_CLOTHING.md](MULTI_LAYER_CLOTHING.md)).
- **Equipment.** Cloth passes above a worn part, or is held under it, as the attachment states
  ([EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md)).
- **Largest distance.** `maxDistanceM` of the garment (default 0.06 m) cuts both bounds. A cut particle is counted in
  `cutAtMaxDistance`.

**Spread between the bounds.** Inside the bounds the correction is spread over the neighbours by minimising

    Σ_edges w (δi − δj)² + Σ_particles κ δi²

- w is the area an edge carries over its squared length.
- κ = `spread` × r × Σw, with r = √(`spreadBendRefNm` / bendNm) clamped to 0.25–4. A stiffer fabric gets a smaller κ,
  so its correction spreads further.
- The problem is strictly convex with box constraints. Projected Gauss–Seidel (sweep direction alternating) lowers the
  energy at every step and reaches its one minimum; the result does not depend on the sweep count.

**Coarse-face corrections.** A cloth face is coarser than the skin under it. After a relaxation, three checks find what
a face can still straddle and tighten the bounds of that face's particles:

| check | finds | correction |
| --- | --- | --- |
| `skinFaces` | a visible skin vertex standing through a face whose particles are all clear | raise the particles |
| `layerFaces` | a particle of the layer below standing through a face of the layer above | raise the outer particles |
| `partFaces` | a corner of a worn part standing through a face that passes over it, or under it | raise the particles, or lower them, never below lo |

Lower bounds only rise and upper bounds only fall, so the rounds end. A face correction is capped above where the
particle was before the face corrections began: at `faceRiseM` for skin, `pokeReach` for a worn part, `layerPokeReach`
plus the layer gap for layer faces. `faceRiseM` (3 mm) is what a chord needs: an edge of 25 mm over a limb of 50 mm
radius lies 1.6 mm under the arc. Skin that stands further out of a face is not under a chord but past it (a collar, a
hem, a finger), and is left to the last step; raising the whole face after it moved the cloth of e2e-03 up to 30 mm.
`partFaces` measures a corner along the normal of the cloth face, not along the skin's: the last face of a hem can turn
under, and a part beside it is then clear of the cloth although it lies below it. A bound change under 20 µm is ignored.
A garment has settled when a round finds nothing to correct or moves no bound by more than `settleToleranceM`. After
`maxRounds` rounds without that, the rounds stop and the garment is reported as not settled (G02 fails). A face that
only a corner far from the contact can lift needs many: with 3 % of the weight there it takes 38 rounds from 0.3 mm. One
that no rise clears goes on to its cap: 66 rounds for a layer face (6.55 mm) at just over the tolerance. The 24 rounds
of fit 1.0.0 were too few for single frames of the e2e-02 motions, and 48 for one pose of 466 in the cup track of the
motion engine (it settles in round 49; seven frames failed G02 for it). `maxRounds` is 96, the tolerance is unchanged;
poses that settled before end in the same state.

**Order.** Each garment is solved innermost first. The body alone is settled before any layer asks for more room;
then layers and body together. Where an outer layer could not rise (no room, or no priority), the layer below then
gives way as far as the body lets it, outermost first.

**Last step: projection** (fit 1.1.0, `project.ts`). Some defects have no height that clears them: a collar that must
move sideways past a neck, a fold whose two sheets lie over one another, the chord of a hem that cuts a round arm. The
step looks only where the measurement below counts a defect:

| defect | correction |
| --- | --- |
| a covered vertex (skin, or a garment under this one) outside its nearest face | the face moves out along its own normal until the vertex is inside it |
| a covered vertex inside its own sheet, but nearer to the back of another sheet of the same garment | the two sheets share the way: the own one towards the vertex, the other one away. Only where the vertex lies over the back of the other sheet; beside it (a crease, an armpit) only with the wider rule below |
| a cloth edge through open skin | the edge moves out of the skin |
| open skin through a cloth face | the face moves over it, or back from it where the skin faces the cloth, whichever is shorter; where the skin ends beside the face (a fingertip beyond a hem), only the part over the face counts |
| open skin of one body part, through the cloth, where the skin under the cloth lies inside another part | the particle over that skin goes under it, as deep as it lies in the other part |

**Open skin** is visible skin that the garment does not cover at all three corners of the triangle (`openSkin`,
`measure.ts`). A triangle with one or two covered corners is the one a hem lies on; it counts.

The last row is a defect of the body, not of the cloth: the two parts lie in one another, and above the outer skin there
is no place where the cloth does not cut the inner one. The particles that end under their skin are reported as body
overlap (G04, experimental), never as a clearance: G03 leaves them out, and G04 prints how deep the deepest is. In the
35 poses that is 14 particles in the armpits of e2e-03 (3 in `stand`, 3 in `sit`, 2 in `reach`, 2 in `overhead`, 4 in
`present`), up to 2.94 mm under their skin, in `present` up to 6.01 mm.

**The wider rule.** The rules above move as little as they can and come to rest. Where a check still fails when nothing
is left to do, or after the last round, up to 60 more rounds start from the best state and, where that is not enough
either, 60 more from the height fit, with two rules changed: a fold is parted along the line to the nearest point of its
other sheet, wherever that is; and where skin of another part crosses a face, all three particles of the face go as deep
as that skin lies under the skin beneath the cloth.

- A face moves by the smallest displacement of its three particles that moves the point by what is missing
  (position-based dynamics, Müller et al. 2007). The displacement is spread over the garment with the energy above.
- No particle goes further than `maxDistanceM` from its skinned position, or more than 1.5 mm under its contact offset
  except between two parts of the body that lie in one another (above). Particles pinned, held under a part or raised
  over one do not move.
- Every round is measured. The best state is kept: the fewest failing checks (the C5 fractions, and crossing open skin,
  where one pair is a failure), then the fewest defects. A state in which a check fails that passed before the step is
  never kept.
- A region masked in the body contract and a layer relation with `collide` false are left alone here too.
- Options: `projection` of the fit options (`DEFAULT_PROJECTION`): 60 rounds, 0.5 mm inside the face, 0.5 mm off the
  skin. `rounds: 0` is the height fit alone.
- What it did is in `stats.projection` of the result: rounds, the round kept, defects and crossings before and after,
  and how many checks still fail.
- The state it keeps is the best of up to 180. It is repeatable to the bit, but no continuous function of the pose: a
  change in the last bit of a coordinate can end in another state. A single pose does not show it, a motion would
  (below).

Tests: `tests/physics-garment-projection.test.ts`: a collar beside a neck, a fold of two layers, a cuff, a hem, the rim
of a sleeve, a fingertip over a hem, a crease and an arm in the side of the chest, each beyond the limit with `rounds:
0` and inside it with the step; and a collar between a lump of the neck and a finger, which the step must not take
across the finger.

**A motion** (`GarmentFit.motion`, `runDressed` with `sequence: true`). Two close poses can have solutions a centimetre
apart, because a contact is there in one and not in the other, and because the last step picks one of many states. A
frame of a motion is therefore placed from the frame before it:

1. *Where the cloth goes.* Each frame is solved alone. How far each particle was moved from its skinned position is
   blended over the frames around it with a cubic B-spline whose knots lie `motionSpacing` frames apart
   (`src/core/key-blend.ts`). With the default of 2 a whole frame reads seven solutions, three on each side.
2. *How far it gets in one frame* (`motionStep`). The skin takes the cloth along: a particle starts where the frame
   before had it over its skin, turned with what lies within `nearM` of it. From there it moves towards the blend by at
   most `share` of the largest motion of that skin and skinned cloth, or by what the same blend of the height fits
   changes there, up to `fitShare` of that motion; and never by more than `capM`, 4 mm. That motion is measured from
   the particle itself (`src/core/near-motion.ts`): the rigid motion that fits what is near it best (Horn 1987) is no
   motion. So a held pose keeps the cloth of the frame before it on a figure that stands, travels or turns, and noise
   of a pose moves the cloth by at most `fitShare` times itself while the checks pass. The share is 1, because cloth
   over a point that moves on at a steady pace falls behind it with less. The second bound is for cloth that has to
   start ahead of a contact while the skin still moves slowly.
3. *Correction.* What a solution guarantees, a state between two of them does not. A particle that is left lower than
   its contact offset, or than its own solution where that is lower, is raised towards there, and the last step runs on
   the result, both within the same limit. In a frame of a motion the last step corrects only what a failing check
   needs, and ends with the first state in which none fails. What the checks allow (up to 2 % of the covered vertices
   more than 2 mm through) stays where the blend has it: corrections that no check asks for end in another state from
   frame to frame, and sent single particles there and back.
4. *Where a check still fails.* Skin that moves faster than the cloth may, as two thighs that pass each other do, can
   take a particle in deeper than G03 allows all the same. The frame is then placed once more with that particle alone
   brought out, as far as it takes. Where a check fails even so (G03, G05, G06 or G12), the cloth within `nearM` of that
   place is placed another way, and no other cloth: towards the solution of its own pose, which can lie on the other
   side of a fold, or towards that of the pose after or before, which can pass where its own does not. First within the
   same limit, then that cloth may move further, up to 5, 6, 7, 8 and 12 mm and at last without a limit, one after the
   other, until no check fails. Where none of them passes, the frame stays within its limit and the check says so. A
   particle that the frame before left too deep then counts for G03 with its depth in the body; it is not taken for
   cloth between two parts of the body.

The first frame has no frame before it: it is corrected from the blend without a limit. The state after the correction
is what is measured: C5, depths and strains in the result are its own. The result of a frame, its diagnostics included,
is a function of the motion up to it and of up to three frames after it. It does not depend on which frames were asked
for: the frames before it are placed on the way, so the last frame of a motion asked for alone costs the whole motion.

**The result depends on the frame rate.** `capM`, the wider steps and `motionSpacing` count frames, not seconds. The
same movement in twice as many frames gives the cloth twice the way per second, a blend over half the time and other
states on the way, so a preview at another frame rate does not show the cloth of the film. e2e-03 `sit` → `reach`,
eased, in 13 frames and in 25, compared at the 13 instants they share: 0.054 mm apart in the mean, but 1.90 to 6.96 mm
in the furthest particle of each instant, and 3 to 35 of the 2197 particles by more than 1 mm; no check fails in either
(session measurement). Give a motion the frame rate it will be rendered at.

Tests: `tests/physics-garment-pipeline.test.ts`, describe 'the frames of a motion';
`tests/physics-garment-projection.test.ts`, describe 'a frame of a motion' (a held pose whose last bits change, the
same on a figure that travels and turns, a finger that moves on under the cloth, a pose no state of which passes, a
defect that the checks allow, cloth far from a failing check, a pose whose own solution fails);
`tests/near-motion.test.ts`.

**Default options** (`DEFAULT_FIT_OPTIONS`):

| option | value | option | value |
| --- | --- | --- | --- |
| `maxSweeps` | 400 | `frameReach` | 0.06 m |
| `tolerance` | 1e-6 m | `ownReach` | 0.08 m |
| `maxRounds` | 96 | `ownCos` | 0.03 |
| `settleToleranceM` | 1e-4 m | `layerReach` | 0.02 m |
| `spread` | 1/16 | `pokeReach` | 0.015 m |
| `spreadBendRefNm` | 8e-6 N·m | `layerPokeReach` | 0.006 m |
| `gapReach` | 0.03 m (= `marginM`) | `edgeReach` | 0.003 m |
| `gapShare` | 0.4 | `faceRiseM` | 0.003 m |
| `motionSpacing` | 2 frames | `motionStep` | share 1 (fitShare 10) within 0.05 m, at most 0.004 m |

`ownCos` was 0.2 in fit 1.0.0, against skin normals that were not of unit length (about 2π long): the angle it stood
for, about 88°, is the same. No limit of a check depends on it.

**What the fit is not.** No mass, gravity, friction or time step act in it. The fabric enters only through its
thickness and its bending stiffness ([MATERIAL_CALIBRATION.md](MATERIAL_CALIBRATION.md)). There is no continuous
collision detection over time: the fit has no time step to tunnel through. A large overlap is still resolved, up to
the garment's largest distance.

**Cost.** 386 to 1284 ms of CPU time per pose for one solve with its measurements, 1.3 to 6.8 times that of fit 1.0.0
([BENCHMARKS.md](BENCHMARKS.md)). The wall times in [garment.json](benchmarks/garment.json) (`cases[].ms`) were taken
beside other work on the machine.

### Tests on synthetic geometry

All in `tests/physics-garment.test.ts`, describe 'body–cloth collision' and 'layers':

| test | what it shows |
| --- | --- |
| 'reproduces the defect: the swollen torso stands through the shirt beyond the C5 gate' | the defect is measured before the fit |
| 'removes it: no covered skin through the cloth, no particle under its contact offset' | C5 0 after; mid-surface at least the contact offset off the skin |
| 'leaves a pose with nothing to correct exactly as it was skinned' | no false contact |
| 'releases a contact: after the bulge the next pose is the skinned shape again (no hysteresis)' | collision release |
| 'keeps the hems stable: a border particle moves no further than the cloth beside it' | open edges |
| 'does not tunnel: a bulge several times the cloth offset is still resolved, up to the garment’s largest distance' | a 0.03 m bulge; a cut at the largest distance is reported |
| 'is repeatable: the same input twice gives the same positions bit for bit, in a new solver too' | determinism on one machine |
| 'where an arm leaves less room than the cloth needs, the cloth stays out of both and the zone is reported' | gap bounds |
| 'the collision margin and the swept test of the body contract are inputs of the solve' | `swept` false: no gap bound; a margin of 5 mm sees only the nearest of the arm, 60 mm what 30 mm sees there |

## Diagnostics

Every particle in contact gets a `ContactDiagnostic` (`src/engines/physics/garment/contracts.ts`):

- position, kind (body–garment, skin over garment, layer, equipment), garment, the other garment or part;
- body region and side, contact normal;
- depth before and after the solve, and whether the remaining depth exceeds 2 mm;
- `durationSteps`: consecutive solves of one system in which the particle was in contact; always 1 in a frame of a
  motion;
- `intentional`: the region allows contact there;
- `unresolved`: body-overlap, confined, pinched, max-distance, masked or rigid; for confined contacts the room
  measured (`gapM`).

Tests: `tests/physics-garment.test.ts`, 'gives every contact a location, region, depth before and after, normal and
garment' and 'counts how long a contact persists over consecutive solves and starts again after a release'.

Pictures: `npm run physics -- garment <dressed.json> --mode validation --images` writes before/after panels with
identical framing, contact markers and hip, waist and chest cross-sections under
`output/_physics/garment/<character>/diagnostics/`. They are not committed.

## How C5 is measured

`measurePose()` and `c5Checks()` in `src/engines/physics/garment/measure.ts` reimplement the internal Stage 2
measurement with the same definition. The definition and the limits are unchanged.

- **Skin through cloth** (`<item>.<pose>.pokeThrough`): a covered, visible skin vertex whose signed distance to the
  nearest garment face is above 2 mm. The sign comes from that face's normal.
- **Inner layer through outer** (`<inner>.under.<outer>.<pose>`): a covered vertex of the inner garment outside the
  outer garment by more than 2 mm.
- **Gate.** At most 2 % of the covered vertices, per item and per pose (`C5_FRACTION_LIMIT` 0.02).
- **Before and after.** The same function measures the exported (skinned) positions and the fitted positions.
- **Where the sign has no margin.** A vertex over an edge or a corner of the garment has several nearest faces at one
  distance, and the sign is that of the first of them in the list of faces (`MeshBvh.nearest`). In a fold they can look
  different ways, so the share depends a little on the order in which the export lists its faces. In the seven exported
  poses of e2e-02 the inner layer through the outer one stays at or below 1.18 % (0.71 % as listed) in twelve orders of
  the same faces: as listed, reversed and ten shuffled. In a motion the statement that no check fails has no margin: the
  last frame of g8 has 1.95 % as listed and 1.71 to 2.54 % in the twelve orders, the last of g9 1.77 % and 1.54 to 2.25
  %, two frames of `present` → `sit` at most 1.89 % as listed and up to 2.60 %, against a limit of 2 %. With the sign
  from the angle-weighted normal of the nearest edge or corner (Bærentzen and Aanæs, 2005), which needs no order, they
  have 2.54, 2.07 and 2.37 % (session measurement). The rule and the limit are those of the internal Stage 2
  measurement, and they stay as they are.
- **Skin through an opening** (`skinCrossing`). Open skin (above) may go into a garment through an opening (a hand out
  of a cuff), but not through the cloth. The measure counts the pairs of an open skin triangle and a cloth triangle that
  pass through each other; any pair is a defect (G12 fails). The border of the cover is part of it.
- **Beside C5, never instead.** `ownCover` (the bound-point measure) and `contactInside` (visible skin a garment does
  not cover, on the inner side of its nearest face) are reported. They are not gates. `contactInside` was the only
  measure of a cuff in Part II, and it cannot judge one: the wrist behind the opening of a sleeve has that sign too.
- The pseudo-normal sign of the body surface is used by the fit only. It is not used to judge C5. No new C5 measure
  was introduced.
- The measurement was checked against a brute-force search of the nearest triangle:
  `tests/physics-garment-projection.test.ts`.

Garment QC (`src/engines/physics/garment/qc.ts`) turns this into G05 (skin through cloth) and G06 (inner layer
through outer), with G07 (no C5 check that passed before fails after). Statuses are pass, fail, not-measured,
not-applicable and experimental; only pass is a pass. P01–P15 are unchanged ([PHYSICAL_QC.md](PHYSICAL_QC.md)).
Test: `tests/physics-garment.test.ts`, 'uses the existing thresholds, unchanged'.

## Modes

| mode | solves | writes results | feeds a renderer |
| --- | --- | --- | --- |
| disabled (default) | no | no | no |
| preview | yes | yes | no |
| validation | yes | yes | no |
| production-opt-in | refused while `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false | — | — |

The mode comes from `--mode` or `FAE_GARMENT_PHYSICS`. production-opt-in is also refused from the environment, without
the project's own opt-in, and for the protected productions (ARCHIVE 001–003). Details:
[FEATURE_FLAGS.md](FEATURE_FLAGS.md). Results go to `output/_physics/garment/<character>/<pose>.<fingerprint>.json`
and are reused only on a matching fingerprint and versions ([CACHE_AND_FINGERPRINTS.md](CACHE_AND_FINGERPRINTS.md)).

```bash
npm run physics -- dressed <appearance dir> <out.json>                 # Blender export, read-only on the character
npm run physics -- garment <dressed.json> --mode validation --repeat    # fit, C5 before/after, G01–G13
```

Without `--mode` and without `FAE_GARMENT_PHYSICS`, `garment` says that garment physics is disabled and runs nothing.

## Results on the generated characters

Source: [garment-regressions.json](benchmarks/garment-regressions.json) (schema `fae.physics.garment-regressions/1`,
engine 0.3.0, node v22.23.5, linux-x64, 4 CPUs). Five characters, seven poses each (bind, stand, walk, sit, reach,
overhead, present), validation mode. Each pose was solved twice to the same state hash (G13 pass in all 35 poses) and
every pose converged and settled. Tests: `tests/physics-garment-regressions.test.ts`, 'every pose converged and solved
twice to the same state (G13); nothing was skipped' and 'C5 gate checks failing: 27 as handed over, none after the fit'.

Failing C5 checks (`runs[].poses[].c5.before` / `.after`):

| character | garments (material) | as exported | after fit 1.0.0 (Part II) | after fit 1.1.0 |
| --- | --- | --- | --- | --- |
| e2e-01 | male_casualsuit02 (cotton), shoes01 | 0 | 0 | 0 |
| e2e-01-field | male_casualsuit02 (cotton), shoes01, 4 worn parts | 0 | 0 | 0 |
| e2e-01-helmet | male_worksuit01 (technical), shoes02 | 6 | 0 | 0 |
| e2e-02 | female_sportsuit01 (stretch) under male_worksuit01 (technical), shoes02 | 15 | 1 | 0 |
| e2e-03 | female_casualsuit01 (cotton), shoes06 | 6 | 1 | 0 |
| **all** | | **27** | **2** | **0** |

Shoes are rigid in the fit (not moved; the garments over them collide with them).

### The two failures of Part II

| case | check | as exported | after fit 1.0.0 | after fit 1.1.0 | limit |
| --- | --- | --- | --- | --- | --- |
| e2e-03 `reach`, collar | `female_casualsuit01.reach.pokeThrough` | 2.81 % (5 of 178 covered vertices, deepest 5.81 mm) | 2.25 % (4, 2.89 mm) FAIL | 0.56 % (1 vertex at `neck01`, 5.14 mm) pass | 2 % |
| e2e-02 `sit`, inner layer through outer | `female_sportsuit01.under.male_worksuit01.sit` | 6.92 % (117 of 1691, deepest 36.80 mm) | 2.07 % (35, 35.04 mm) FAIL | 0.71 % (12, 33.54 mm) pass | 2 % |

- **Collar.** A collar particle framed on the shoulder has only that frame's normal to move along. No height takes it
  away from the neck sideways. The projection step does.
- **Sit.** The thigh folded against the trunk leaves less room than the two layers' thicknesses; there is still no room
  there, and G04 still reports 13 confined particles, 1 of them where the two body parts overlap (experimental). Part
  of what the check counted were folds, where a vertex of the inner layer is under its own sheet but nearer to another
  sheet of the outer one. The step parts such sheets and clears 23 of the 35 vertices. The deepest of the 12 that remain
  is about as deep as before.

### Other cases

| case | measure | as exported | after the fit | status |
| --- | --- | --- | --- | --- |
| e2e-03 `stand` (the internal Stage 2 hip case), skin through cloth | `female_casualsuit01.stand.pokeThrough` | 4.49 % (8 of 178, 5.81 mm; all at the upper arms) | 0 % | pass (G05) |
| e2e-03 `stand`, hand at the garment's hip | crossing pairs of hand and cloth triangles (`skinCrossing`) | 356 | 0 | pass (G12) |
| e2e-02, collar (the internal Stage 2 collar case) | vertices at `neck01` through the sportsuit | 1–2 in each of stand, walk, sit, reach, overhead, present | 0 in every pose, through either suit | pass (G05) |
| e2e-01-field `present`, wrist device | part in `male_casualsuit02` | 1 vertex, 3.15 mm | none | G10 pass ([EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md)) |
| all 35 poses, skin with no corner covered by the garment | crossing pairs (`skinCrossing`) | 410 | 0 (58 with fit 1.0.0) | pass (G12) |
| all 35 poses, skin at the border of the cover (one or two corners covered) | crossing pairs (`skinCrossing`) | 953 | 0 (832 with fit 1.0.0) | pass (G12) |
| e2e-01 `present`, hand skin behind the cuff opening | `contactInside` (internal Stage 2 report-only) | 10 vertices, 39.24 mm | 11 vertices, 39.34 mm | information: no triangle crosses |

The internal Stage 2 handover gives other numbers for some of these cases: cuff 15 vertices (e2e-01 and e2e-01-field),
hip 134 vertices in `stand` (149–168 up to 9.1 mm in another source), wrist device 3.1 mm
([STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md)). They come from other runs and measures. This
document quotes the Part II measurement and does not reconcile them.

No C5 check is higher after the fit than as exported, and none that passed before fails after (G07 pass everywhere). At
the neck of e2e-03 one vertex stays counted in `reach` and one new one in `overhead`; both checks pass. The largest
share left is 1.12 % (e2e-03 `walk`, 2 of 178, 4.68 mm). Tests: 'no check is higher after the fit than as handed over'
and 'no open skin crosses a garment in any pose, the border of the cover included: hands go through the openings (G12)'.
The internal Stage 2 evidence these cases come from is in
[STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md).

**What C5 does not see between two layers.** C5 judges the vertices of the inner layer. Where the outer layer folds into
a crease, a face of the inner one can lie across the crease with its three corners inside the outer suit and its middle
in front of it. A patch of the inner suit then shows, and the check passes. The area of the sportsuit of e2e-02 that
shows through its worksuit so, from the worst of 62 directions and in the mean of all, in mm² (session measurement):

| pose | as exported: worst / mean | after the fit: worst / mean |
| --- | --- | --- |
| stand | 69 / 19 | 194 / 29 |
| walk | 130 / 29 | 56 / 4 |
| sit | 373 / 88 | 466 / 78 |
| reach | 811 / 138 | 186 / 24 |
| overhead | 4797 / 1397 | 230 / 74 |
| present | 105 / 22 | 169 / 34 |

So the fit closes most of what shows in `overhead`, `reach` and `walk`, and opens or widens patches in the other three.
The largest is in `sit`, in the crease between the folded left thigh and the trunk near (0.17, −0.40, 0.94) m (238 mm²
with fit 1.0.0): the corners of four faces lie 1.3 to 15 mm inside the outer suit, their middles up to 3.8 mm in front
of it. In `stand` it is one face at the rear of the left armpit, near (0.20, 0.06, 1.48) m. No check reports them, and
no limit is accepted for them. Four other rules of the last step were measured on the seven poses; the two patches stay
with each, and none was taken over:

- the middle of every covered inner face counts as a vertex does: smaller in `walk`, `sit` (360 mm²) and `present`,
  larger in `stand` (278), `reach` and `overhead`; 45 % more CPU time;
- the middle of every edge too: `present` fails G12 (8 pairs);
- 1 or 2 mm inside the layer above instead of 0.5 mm: 556 and 443 mm² in `sit`, 268 and 245 mm² in `stand`;
- the outer layer is also pushed out where it stands behind a covered inner face: smaller in all six poses, but 457 mm²
  in `sit` and 182 mm² in `stand`; 22 % more CPU time.

The table holds the exported poses only. In a motion such patches come and go. From the worst direction they are at most
273 and 270 mm² in the frames of g8 and g9 (455 as skinned), and 429 mm² in the other motions of e2e-02 of
[BENCHMARKS.md](BENCHMARKS.md), in frames that hold the poses `sit` (up to 429) and `overhead` (up to 395, more than the
230 of the pose fitted alone: a frame of a motion is corrected only as far as the checks need). A review had found 757
mm² in one frame of a blend of vertices (`walk` → a mix of `sit` and `present` → `stand`, eased, 8 frames a leg), more
than the 495 mm² of the skinned suit there. The last step had made that patch while it corrected what the checks allow;
now it is 219 mm² there, the most in any frame of that blend. Closing them needs two layers that meet face against face,
edges included: a dynamic garment solve.

**On the corrected body.** With the skin corrected by the deformation engine (its default stack) on e2e-01,
e2e-01-field, e2e-02 and e2e-03, 28 poses: 1241 crossing pairs before the fit, 0 after, and no check fails (session
measurement, not in a committed file; e2e-01-helmet was not measured so).

**Between the exported poses.** Two sets of poses that no export holds, each fitted alone (session measurements).

*Joints turned.* The poses of e2e-02 and e2e-03 with bone matrices on disk (`stand`, `walk`, `sit`, `reach`, `overhead`;
`present` has none), every joint turned part of the way against its parent, body and garments skinned by dual
quaternions with the weights of the export (which give the exported poses back to 0.015 mm, the outer suit of e2e-02 to
3.03 mm): every pair at every twelfth, 110 poses a figure, and for e2e-02 the raised arm (`stand` and `reach` →
`overhead`) at the other sixtieths, 96 more. No check fails in any of the 206 poses of e2e-02 (C5 at most 1.42 %). In
e2e-03 G12 fails in 4 of 110: `stand` → `sit` at 5/12 and 6/12 (65 and 27 crossing pairs) and `sit` → `reach` and `sit`
→ `overhead` at 6/12 (20 each). There the left hand passes through the loose hem, and nothing tells a pose that is
fitted alone on which side of the hand the cloth belongs. Four times the rounds of the last step clear three of the
four; the limit of 60 rounds was not changed for it, and G12 reports such a pose. The code before the limb rule gives
the same in the three of them that were run with it.

As frames of a motion these poses pass in both directions, in 16 motions of e2e-03 with 11 to 25 frames
([BENCHMARKS.md](BENCHMARKS.md)). Until a review looked at the way back, this page said so of the way there only:
`reach` → `sit`, `overhead` → `sit` and `sit` → `stand` in 11 to 17 frames had one frame each with 18 to 64 crossing
pairs. The only other way such a frame tried was the solution of its own pose, which fails there too; now it tries those
of the poses after and before it.

*Vertices moved in a straight line.* 465 blends of two reference poses: all pairs of the six poses besides `bind` of the
five characters at a quarter, half and three quarters (225), and those of e2e-02 and e2e-03 at the other twelfths (240).
Three of them fail, all e2e-02 with the right arm on its way: `stand` → `overhead` at 5/12 (G05 2.17 %, G12 10 pairs)
and `overhead` → `present` at 6/12 (G05 2.07 %) and 7/12 (G05 2.17 %, G12 4 pairs). In steps of 1/300, 26 of 76 poses
fail between 0.383 and 0.497 of the first way and 22 of 81 between 0.500 and 0.650 of the second, with up to 6.52 % (3
of 46 vertices) and up to 29 pairs; which of them fail changes with the last bits of the blend. They are no poses of a
figure. A straight line is the chord of the arc on which an arm swings, so the arm gets short on the way: half way from
`stand` to `overhead` the right upper arm of e2e-02 has 22 % of its length, in the poses that fail 22 to 39 %, and its
skin is crumpled into creases of a few millimetres, partly through itself, in which two layers have no room. On the way
from `stand` to `overhead` with the joints turned no pose fails. The limits stay and G05 and G12 report such input. An
earlier version of this page took the armpit of the posed body for the cause and asked the deformation engine for a
corrective; these poses give no reason for one.

The motions g6 to g9 of the benchmark are blends of vertices too. In g6 and g7 the arm that comes up to `reach` is
shortened on the way (from `walk` to 85 % of its length half way); in g8 and g9 the arms hardly move. Placed from the
frame before it, a frame of such a blend passes more often: no frame of `stand` → `overhead` or `overhead` → `present`
fails in 13 or in 25 frames (until the last change of the fit one and two of the second did). Which frames a motion
meets depends on how many it has, so another number can still meet one that fails. The 21 motions measured with the
joints turned have no failing frame ([BENCHMARKS.md](BENCHMARKS.md)).

Three tests in `tests/physics-garment-regressions.test.ts` run the engine again on the real exports and compare with
the committed state hashes; one takes the loose hem of g7 past the fingertip, and two hold a pose with noise. They need
`output/_physics/dressed/*.json` (Blender and the generated characters) and are SKIPPED without them, for example in CI.
A skipped test is not a pass.

### Contact sheet

![Before and after the fit, identical framing](part6-garment-contact-sheet.jpg)

[part6-garment-contact-sheet.jpg](part6-garment-contact-sheet.jpg), fit 1.1.0: before and after, front and back. Red
markers: visible skin through cloth (more than 2 mm). Violet: inner layer through outer.

1. e2e-03 `stand`: C5 4.49 % → 0 %; the hand no longer cuts the hip.
2. e2e-03 `reach`: collar 2.81 % → 0.56 %, limit 2 %. One marker stays at the neck.
3. e2e-02 `sit`: inner layer through outer 6.92 % → 0.71 %, limit 2 %. The markers that stay are at the folded hip and
   the armpits.
4. e2e-02 `present`: inner layer 2.01 % → 0.30 %, skin through the outer suit 6.90 % → 0.69 %.

The sheet of Part II (fit 1.0.0), with the wrist device of e2e-01-field:
[part2-garment-contact-sheet.jpg](part2-garment-contact-sheet.jpg).

## Known limitations

- **Sideways motion only where a defect is counted.** The height fit has one unknown per particle, along its own skin's
  normal. The projection step moves cloth sideways, but only to clear what the measurement counts.
- **Quasi-static.** There is no time integration: cloth has no inertia and does not swing. The frames of a motion are
  placed one from the other. The largest step of a fitted particle from its skinned position in one frame, in any
  direction (`stepM`), is 3.45 mm on e2e-01 (g6: 9 frames `stand` → `walk` → `reach`), 7.10 mm on the loose garment of
  e2e-03 (g7: the same in 17 frames, where a fingertip goes through the hem), and on the two layers of e2e-02, which let
  go of each other at the bent hip, 6.38 mm (g8: `stand` → `sit` in 9 frames) and 6.78 mm (g9: the same in one second
  at 24 frames per second). With the joints turned it is up to 12.21 mm (e2e-03, the hand that leaves the thigh or
  comes back to it), in other blends of the vertices of reference poses up to 8.80 mm and once 18.38 mm (below). The
  way has to be gone and the limit spreads it over frames, so a slide of 4 mm a frame can still be seen; a smaller step
  needs cloth that has a momentum of its own, a dynamic solve ([garment.json](benchmarks/garment.json); how far the
  values depend on the last bits of the poses: [BENCHMARKS.md](BENCHMARKS.md)). No check fails in any frame of the
  four, without a margin on the two layers (see "How C5 is measured"); nor does one in the other blends measured. On
  the cup track of the motion engine (up to version 0.3.0) none does either (three figures, 1346 frames, session
  measurement), but where the thighs of e2e-02 pass each other in the walk, single particles of the crotch come out of
  the skin by up to 22.69 mm in one frame. This is an experimental metric with no threshold.
- **A particle can go there and back.** `stepM` has no direction. `back` of the same file counts two steps in a row
  against each other, both over 2 mm: 0, 21, 8 and 9 in all particles and frames of g6 to g9. It was 0, 24, 40 and 110
  while the last step still corrected, in frames of a motion, what the checks allow. What is left is cloth that has to
  give way in one frame and may come back in the next: over the finger in the hem of g7, and between the two layers. The
  largest there is 4.18 mm each way; with the joints turned one is 6.99 mm (e2e-03 `sit` → `overhead`, 13 frames). The
  walk of e2e-02 has 226 in 61 frames, 449 before, the largest 13.31 mm; the rest of that track 24 in 405 frames.
- **Cloth in a crease of crumpled skin.** Where the vertices of poses are mixed in a straight line, the skin of a bent
  hip folds into itself. On e2e-01 (`sit` with a fifth of `reach` → with a fifth of `present` → with two fifths of
  `walk`, eased, 12 frames a leg) the nearest skin that faces one particle of the suit is that of the other side of the
  crease for one frame, 22 mm above; the particle comes out of the body as far as that takes, 18.38 mm, and goes back in
  the next frame (14.50 mm). No check fails. It is the largest step known, on skin that no figure has.
- **No room, no fix.** Where two body parts leave less room than the layers need, the garments are placed in order
  and reported (G04, experimental). The room comes from the body's shape in the pose.
- **Self-collision.** A fold over a fold of the same sheet is not simulated. Self-contact is handled only where it
  matters to the measurement: between sheets over two facing body parts (gap bounds) and in folds that make C5 count a
  defect (projection step).
- **Skin is never moved.** The wrist behind a cuff opening stays where it is (the e2e-01 case above).
- **More uncovered skin behind the openings.** `contactInside` rises on some garments after the fit (for example e2e-02
  `male_worksuit01` 24 → 44 vertices over seven poses, mostly at the upper arms) while it falls on e2e-03 (167 → 10).
  Part II left open whether that skin is cut. It is not: no triangle of visible skin that the garment does not cover at
  all three corners crosses the cloth in any pose (G12). G08 reports the rise (experimental, 18 of 35 poses).
- **Skin that is covered at all three corners still crosses the cloth.** It is under the garment, and C5 judges it by
  its corners (2 mm), so a fold of skin can cut a face between them without a check failing: 946 pairs of triangles over
  the 35 poses as exported, 540 with fit 1.0.0, 457 now, with 1363, 890 and 0 pairs of open skin beside them. On e2e-03
  there are more than as exported in `stand` (86 → 91), `sit` (87 → 103) and `reach` (44 → 50). What shows of it from
  the worst single view is small: in the 35 poses a review measured at most 17 mm² (e2e-01 `overhead`, 1.6 mm deep),
  against 276 mm² with fit 1.0.0 and 1120 mm² as exported. In the frames of the motions it is at most 40 mm² (e2e-03
  `reach` → `sit` with the joints turned, 25 frames) and 0.68 mm deep, 12 mm² in g7. The review had found 133 mm² there,
  at the collar of e2e-03, and up to 107 mm² in other motions: the last step pulled the collar down in the frames in
  which it cleared crossing pairs elsewhere. `skinCrossing.covered` holds the count and G12 prints it, for information:
  no limit is accepted for it.
- **Strain is concentrated.** G09 (experimental, no accepted limit) reports edge strain against the skinned garment.
  The p95 is at most 6.80 % (e2e-03 `sit`). The largest single values sit at the armpits and hips, on edges that the
  skinning has folded short: the maximum, 497.69 % on e2e-01-helmet in `sit`, is an edge of 30 mm in the pattern that is
  2.8 mm long as skinned and 16.9 mm after the fit (garment-regressions.json, `qc` G09).
- **Unused parameters.** The garment materials' density, stretch, shear, damping and friction enter the fingerprint but
  not the fit; they are the values a dynamic cloth of the same fabric would start from.
- **Rig names.** Regions come from the bone names of the generator's default rig.

## Not verified and deferred

| item | status | waits for |
| --- | --- | --- |
| Fitted garments in a Three.js, Blender or Cycles render | NOT VERIFIED; no renderer consumes the result | Part VI (writing a posed correction back into a skinned mesh needs the inverse of its skinning) |
| Production use (`production-opt-in`) | refused by design | Part VI |
| A motion of the motion engine | the cup track of e2e-01, e2e-02 and e2e-03, 1346 frames with a walk, posed without Blender: no check fails ([BENCHMARKS.md](BENCHMARKS.md)). The tracks are those of the motion engine up to 0.3.0. NOT VERIFIED on another track, nor on those of motion engine 0.4.0, which walks differently, and not part of a committed record: those motions are blends of two or three reference poses | a motion exported with its dressed skin |
| General cloth self-collision | DEFERRED | a dynamic garment solve; not scheduled in a Part |
| Running, kneeling, bending forward, torso rotation | NOT VERIFIED: no such pose in the exports | new poses from the character engine |
| Separate render mesh on a real character | NOT VERIFIED: the dressed path uses one mesh; the render binding is tested on synthetic meshes only | — |
| Determinism on another CPU architecture | NOT VERIFIED: the pinned states (`tests/physics-garment.test.ts`) were recorded on x64 Linux | a second architecture |

**Internal Stage 2 boundaries.** C5 remains an internal Stage 2 technical failure: its definition and its 2 mm / 2 %
limits are unchanged, and the skinned garments that production draws still fail it. With the fit no check fails in the
35 exported poses (single poses between them can, see above), and no production uses the fit. Internal Stage 2 is not
accepted and not frozen. C7, C11 and C15 are reserved for the owner and not accepted. This document does not claim that
all internal Stage 2 gates pass. Part II does not deform the body or touch skinning, enables no DQS and made no Part III
skinning decision; C10 is unchanged.
