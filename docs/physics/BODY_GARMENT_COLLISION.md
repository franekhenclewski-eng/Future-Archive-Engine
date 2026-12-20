# Body–garment collision (Stage III Part II)

Stage III Part II is work inside global stage 4.

`src/engines/physics/garment/` corrects the skinned garments of a generated character, one pose at a time, so that
the skin stays inside the cloth and each layer stays inside the one over it. The core is `GarmentFit` in
`src/engines/physics/garment/fit.ts` (`GARMENT_FIT_VERSION` 1.0.0).

**Status.**

- **Implemented and opt-in.** The engine is disabled by default ([FEATURE_FLAGS.md](FEATURE_FLAGS.md)). No production
  render, approved project or ARCHIVE 001–003 uses it. Production use is refused while
  `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false (`src/engines/physics/garment/modes.ts`).
- **Quasi-static.** It is a geometric contact solve of one pose, not a dynamic simulation. Why:
  [adr/ADR-010-garment-fit.md](adr/ADR-010-garment-fit.md).
- **Measured on five generated characters in seven poses.** Failing C5 checks: 27 as exported, 2 after the fit. Both
  remaining failures are listed below. C5 is still an internal Stage 2 (global stage 3) technical failure.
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
| `src/engines/physics/garment/fit.ts` | `GarmentFit`: the per-pose contact solve |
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
| `friction` | 0.4 | skin against cloth; part of the contract and the fingerprint, **not read by the fit** |
| `maxDepthM` | 0.04 m | a garment point deeper than this is a body overlap: reported, not moved |
| `intentionalContact` | false | the garment is meant to touch here; only marks the diagnostic `intentional` |

`DEFAULT_BODY_COLLISION` sets `intentionalContact` on wrists, ankles and neck, and `renderSeparationM` 0.0005 m on
the hands. The Part I capsule proxies stay the rigid-body representation of a character
([CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md)). They are not used for cloth.

### Six distances that are kept apart

| distance | where it lives | value |
| --- | --- | --- |
| penetration tolerance | the measurement (`measure.ts`, garment QC) | 2 mm (internal Stage 2 C5; Part I P13) |
| collision margin | `marginM` | 0.03 m; a detection distance, not a clearance |
| garment thickness | the material, `thicknessM` | 0.2–0.9 mm across the 8 presets |
| contact offset | `skinOffsetM` + half the thickness | 0.0005 m + half the thickness |
| render separation | `renderSeparationM` | 0, hands 0.0005 m |
| intentional clearance | the garment, `clearanceM` (internal Stage 2 `clearance`); `intentionalContact` regions | `clearanceM` default 0.003 m; part of the garment contract, not read by the fit (the skinned garment already sits at it) |

Worn parts have a clearance of their own (`minClearanceM`, [EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md)); the
fit does use that one.

Test: `tests/physics-garment.test.ts`, 'keeps penetration tolerance, margin, thickness, contact offset, render
separation and clearance apart'.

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

**Coarse-face corrections.** A cloth face is coarser than the skin under it. After a relaxation, four checks find what
a face can still straddle and tighten the bounds of that face's particles:

| check | finds | correction |
| --- | --- | --- |
| `skinFaces` | a visible skin vertex standing through a face whose particles are all clear | raise the particles |
| `facingFaces` | a face of the cloth on one body part straddling visible skin of the part facing it | lower the particles, never below lo |
| `layerFaces` | a particle of the layer below standing through a face of the layer above | raise the outer particles |
| `partFaces` | a corner of a worn part standing through a face that passes over it | raise the particles |

Lower bounds only rise and upper bounds only fall, so the rounds end. A face correction is capped at `pokeReach`
above where the particle was before the face corrections began (`layerPokeReach` plus the layer gap for layer
faces). A bound change under 20 µm is ignored. A garment has settled when a round finds nothing to correct or moves
no bound by more than `settleToleranceM`. After `maxRounds` rounds without that, the rounds stop and the garment is
reported as not settled (G02 fails).

**Order.** Each garment is solved innermost first. The body alone is settled before any layer asks for more room;
then layers and body together. Where an outer layer could not rise (no room, or no priority), the layer below then
gives way as far as the body lets it, outermost first.

**Default options** (`DEFAULT_FIT_OPTIONS`):

| option | value | option | value |
| --- | --- | --- | --- |
| `maxSweeps` | 400 | `frameReach` | 0.06 m |
| `tolerance` | 1e-6 m | `ownReach` | 0.08 m |
| `maxRounds` | 24 | `ownCos` | 0.2 |
| `settleToleranceM` | 1e-4 m | `layerReach` | 0.02 m |
| `spread` | 1/16 | `pokeReach` | 0.015 m |
| `spreadBendRefNm` | 8e-6 N·m | `layerPokeReach` | 0.006 m |
| `gapReach` | 0.03 m (= `marginM`) | `edgeReach` | 0.003 m |
| `gapShare` | 0.4 | | |

**What the fit is not.** No mass, gravity, friction or time step act in it. The fabric enters only through its
thickness and its bending stiffness ([MATERIAL_CALIBRATION.md](MATERIAL_CALIBRATION.md)). There is no continuous
collision detection over time: the fit has no time step to tunnel through. A large overlap is still resolved, up to
the garment's largest distance.

**Cost.** Mean wall time per pose 211–1291 ms on 4 vCPU across the six garment benchmarks
([garment.json](benchmarks/garment.json), `cases[].ms.mean`; [BENCHMARKS.md](BENCHMARKS.md),
[benchmarks/README.md](benchmarks/README.md)).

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
| 'the collision margin and the swept test of the body contract are inputs of the solve' | `swept` false: no gap bound; margins of 5 and 60 mm see what 30 mm sees there |

## Diagnostics

Every particle in contact gets a `ContactDiagnostic` (`src/engines/physics/garment/contracts.ts`):

- position, kind (body–garment, skin over garment, layer, equipment), garment, the other garment or part;
- body region and side, contact normal;
- depth before and after the solve, and whether the remaining depth exceeds 2 mm;
- `durationSteps`: consecutive solves of one system in which the particle was in contact;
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
- **Beside C5, never instead.** `ownCover` (the bound-point measure) and `contactInside` (visible skin a garment does
  not cover, inside it) are reported. They are not gates.
- The pseudo-normal sign of the body surface is used by the fit only. It is not used to judge C5. No new C5 measure
  was introduced.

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
engine 0.2.0, node v22.23.5, linux-x64, 4 CPUs). Five characters, seven poses each (bind, stand, walk, sit, reach,
overhead, present), validation mode. Each pose was solved twice to the same state hash (G13 pass in all 35 poses) and
every pose converged and settled. Tests: `tests/physics-garment-regressions.test.ts`, 'every pose converged and solved
twice to the same state (G13); nothing was skipped' and 'C5 gate checks failing: 27 as handed over, 2 after the fit —
and those two are recorded as failing'.

Failing C5 checks (`runs[].poses[].c5.before` / `.after`):

| character | garments (material) | as exported | after the fit |
| --- | --- | --- | --- |
| e2e-01 | male_casualsuit02 (cotton), shoes01 | 0 | 0 |
| e2e-01-field | male_casualsuit02 (cotton), shoes01, 4 worn parts | 0 | 0 |
| e2e-01-helmet | male_worksuit01 (technical), shoes02 | 6 | 0 |
| e2e-02 | female_sportsuit01 (stretch) under male_worksuit01 (technical), shoes02 | 15 | 1 |
| e2e-03 | female_casualsuit01 (cotton), shoes06 | 6 | 1 |
| **all** | | **27** | **2** |

Shoes are rigid in the fit (not moved; the garments over them collide with them).

### The two failures that remain

| case | check | as exported | after the fit | limit | status |
| --- | --- | --- | --- | --- | --- |
| e2e-03 `reach`, collar | `female_casualsuit01.reach.pokeThrough` | 2.81 % (5 of 178 covered vertices, deepest 5.81 mm; 1 at `neck01`, 4 at the upper arms) | 2.25 % (4 of 178, deepest 2.89 mm; 3 at `neck01`, 1 at an upper arm) | 2 % | **FAIL** (G05) |
| e2e-02 `sit`, inner layer through outer | `female_sportsuit01.under.male_worksuit01.sit` | 6.92 % (117 of 1691, deepest 36.80 mm) | 2.07 % (35 of 1691, deepest 35.04 mm) | 2 % | **FAIL** (G06) |

- **Collar.** A collar particle framed on the shoulder can move only along that frame's normal. It cannot move away
  from the neck sideways. The fit removed the upper-arm pokes, but at the neck the count rose from 1 to 3 vertices
  (`contact.before/after.female_casualsuit01.pokeThrough.regions`). Test: 'remaining failure 1 (collar): e2e-03 reach
  2.81 % → 2.25 % against 2 % — improved, still failing, G05 fails'.
- **Sit.** The thigh folded against the trunk leaves less room than the two layers' thicknesses. G04 reports 17
  confined particles in that pose, 1 of them where the two body parts overlap (experimental). Test: 'remaining failure
  2 (inner layer through outer): e2e-02 sit 6.92 % → 2.07 % against 2 % — still failing, G06 fails'.

### Other cases

| case | measure | as exported | after the fit | status |
| --- | --- | --- | --- | --- |
| e2e-03 `stand` (the internal Stage 2 hip case), skin through cloth | `female_casualsuit01.stand.pokeThrough` | 4.49 % (8 of 178, 5.81 mm; all at the upper arms) | 1.12 % (2 of 178, 3.17 mm; 1 upper arm, 1 `neck01`) | pass (G05) |
| e2e-03 `stand`, hand at the garment's hip | skin inside the garment (`contactInside`) | 149 vertices, 8.68 mm | 1 vertex, 3.28 mm | G12 experimental: no limit, not a gate |
| e2e-02, collar (the internal Stage 2 collar case) | `female_sportsuit01.<pose>.pokeThrough`, vertices at `neck01` | 1–2 in each of stand, walk, sit, reach, overhead, present | 0 in every pose | the checks pass after the fit in every pose |
| e2e-02 `overhead`, outer suit at the neck | `male_worksuit01.overhead.pokeThrough`, vertices at `neck01` | 1 | 2 | the check passes (5.52 % → 1.38 %) |
| e2e-01-field `present`, wrist device | part in `male_casualsuit02` | 1 vertex, 3.15 mm | none | G10 pass ([EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md)) |
| e2e-01 `present`, hand skin in the cuff opening | `contactInside` (internal Stage 2 report-only) | 10 vertices, 39.24 mm | 11 vertices, 39.34 mm | not fixed: the fit does not move skin; G08 and G12 experimental |

At the neck the fit also adds single vertices: e2e-03 `stand`, `sit`, `overhead` and `present` go from 0 to 1 vertex
at `neck01`. Those checks pass after the fit (1.12 %, 1.12 %, 0.56 %, 1.12 %). The vertex counts per bone are in
`contact.before/after.<garment>.pokeThrough.regions`.

The internal Stage 2 handover gives other numbers for some of these cases: cuff 15 vertices (e2e-01 and e2e-01-field),
hip 134 vertices in `stand` (149–168 up to 9.1 mm in another source), wrist device 3.1 mm
([STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md)). They come from other runs and measures. This
document quotes the Part II measurement and does not reconcile them.

Two checks rose but stay inside the limit (both in the bind pose); no check that passed before fails after (G07 pass
everywhere):

- e2e-02 `female_sportsuit01.under.male_worksuit01.bind`: 0 → 0.12 % (2 of 1691 vertices, deepest 5.66 mm);
- e2e-03 `female_casualsuit01.bind.pokeThrough`: 0 → 0.56 % (1 of 178, 2.81 mm).

Test: 'no check that passed as handed over fails after the fit; the two that rose stay far inside the limit'. The
cuff case is in 'cuff contact on e2e-01 (hand skin inside the cuff, an internal Stage 2 report-only measure) is not
claimed fixed'. The internal Stage 2 evidence these cases come from is in
[STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md).

Three tests in `tests/physics-garment-regressions.test.ts` run the engine again on the real exports and compare with
the committed state hashes. They need `output/_physics/dressed/*.json` (Blender and the generated characters) and are
SKIPPED without them, for example in CI. A skipped test is not a pass.

### Contact sheet

![Before and after the fit, identical framing](part2-garment-contact-sheet.jpg)

[part2-garment-contact-sheet.jpg](part2-garment-contact-sheet.jpg): before and after, front and back. Red markers:
visible skin through cloth (more than 2 mm). Violet: inner layer through outer.

1. e2e-03 `stand`: C5 fails as exported and passes after; fewer markers.
2. e2e-03 `reach`: collar 2.81 % → 2.25 %, limit 2 %, still FAILS.
3. e2e-02 `sit`: inner layer through outer 6.92 % → 2.07 %, still FAILS.
4. e2e-01-field `present`: wrist device 3.15 mm in the sleeve → clear. The difference is below the picture's
   resolution; the numbers are in the JSON.

## Known limitations

- **No sideways motion.** One unknown per particle, along its own skin's normal. A particle cannot slide along the
  skin. This is the cause of the remaining collar failure.
- **Quasi-static.** Each pose is solved on its own. There is no time integration and no temporal coherence. In the g6
  pose sequence (9 frames blended stand → walk → reach) the largest frame-to-frame move of a fitted particle beyond
  the move of its skinned input is 16.11 mm ([garment.json](benchmarks/garment.json), `cases[g6-sequence].popM`
  0.0161 m). This is an experimental metric with no threshold. A warm start or filter belongs to Part IV.
- **No room, no fix.** Where two body parts leave less room than the layers need, the garments are placed in order
  and reported (G04, experimental). The room comes from the body's shape in the pose. Part III (deformation
  correctives) may change it; whether that clears e2e-02 `sit` is NOT VERIFIED.
- **Self-collision.** A fold over a fold of the same sheet is not simulated. Self-contact is handled only where it
  occurs on these garments: between sheets over two facing body parts (gap bounds, `facingFaces`). The garment
  contract's `selfCollision` flag is not read by the fit.
- **Skin is never moved.** Skin inside a cuff opening stays where it is (the e2e-01 case above).
- **More uncovered skin inside the cloth.** `contactInside` rises on three garments after the fit (for example e2e-02
  `male_worksuit01` 24 → 63 vertices over seven poses, mostly at the upper arms) while it falls on e2e-03 (167 → 9).
  Read as raised cloth enclosing skin near an opening; that reading is not checked. Report-only, G12 experimental;
  visibility NOT VERIFIED, cause not investigated ([PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md)).
- **Strain is concentrated.** G09 (experimental, no accepted limit) reports edge strain against the skinned garment.
  The largest values sit where the cloth is confined; for example e2e-02 `sit`: male_worksuit01 p95 4.46 %, max
  271.16 % (garment-regressions.json, `qc` G09).
- **Unused parameters.** Region `friction` and the garment materials' density, stretch, shear, damping, friction, air
  permeability and compression enter the fingerprint but not the fit.
- **Rig names.** Regions come from the bone names of the generator's default rig.

## Not verified and deferred

| item | status | waits for |
| --- | --- | --- |
| Fitted garments in a Three.js, Blender or Cycles render | NOT VERIFIED; no renderer consumes the result | Part VI (writing a posed correction back into a skinned mesh needs the inverse of its skinning) |
| Production use (`production-opt-in`) | refused by design | Part VI |
| Temporal coherence between frames | DEFERRED | Part IV (animation–physics) |
| Inner layer through outer on e2e-02 `sit` (confined zone) | open: FAIL | no fix scheduled; Part III (deformation correctives) may change the room between thigh and trunk, NOT VERIFIED |
| Collar on e2e-03 `reach` | open: FAIL | a formulation with tangential motion; not scheduled in a Part |
| General cloth self-collision | DEFERRED | a dynamic garment solve; not scheduled in a Part |
| Running, kneeling, bending forward, torso rotation | NOT VERIFIED: no such pose in the exports | new poses from the character engine |
| Region masks (`enabled` false), per-region friction | NOT VERIFIED: no test solves with them | — |
| Separate render mesh on a real character | NOT VERIFIED: the dressed path uses one mesh; the render binding is tested on synthetic meshes only | — |
| Separate collision mesh | NOT VERIFIED: `meshes.collision` is in the garment contract, but the fit does not read it; layers collide with the simulation mesh | — |
| Determinism across machines | NOT VERIFIED: repeat runs on one machine only | — |

**Internal Stage 2 boundaries.** C5 remains an internal Stage 2 technical failure: its definition and its 2 mm / 2 %
limits are unchanged, and two of its checks still fail. Internal Stage 2 is not accepted and not frozen. C7, C11 and C15
are reserved for the owner and not accepted. This document does not claim that all internal Stage 2 gates pass. Part II
does not deform the body or touch skinning, enables no DQS and made no Part III skinning decision; C10 is unchanged.
