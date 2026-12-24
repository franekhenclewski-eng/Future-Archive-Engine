# Equipment attachment (Stage III Part II)

Stage III Part II is work inside global stage 4.

How a rigid part worn on a character (a wrist device, a belt radio, a badge, a backpack) is described, how it meets
cloth and skin in a pose, and how a jointed part behaves on a moving frame.

**Status.** Implemented in the garment engine. Opt-in:

- The garment engine is `disabled` by default ([FEATURE_FLAGS.md](FEATURE_FLAGS.md)).
- No production render, approved project or ARCHIVE 001–003 uses it.
- `production-opt-in` is refused while `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false.
- The dynamics half (`attachmentDynamics()`) is a library function of the physics engine. No command runs it; only
  `tests/physics-equipment.test.ts` calls it.
- Version: `EQUIPMENT_VERSION` 1.1.0. Decision record: [ADR-012](adr/ADR-012-equipment-attachment.md).

| what | where |
| --- | --- |
| contract | `src/engines/physics/garment/contracts.ts` (`EquipmentAttachmentSchema`, `ATTACHMENT_REGIONS`, `HAND_HELD_REGIONS`) |
| seating, the internal Stage 2 (global stage 3) measurement, parts of an export, dynamics | `src/engines/physics/garment/equipment.ts` |
| parts as colliders of the garment fit | `src/engines/physics/garment/fit.ts` (`FitCollider`) |
| parts set on the body surface | `src/engines/physics/garment/surface-part.ts` |
| one pose: fit, seating, measurement, QC | `src/engines/physics/garment/run.ts`, `src/engines/physics/garment/qc.ts` (G10, G11) |
| tests | `tests/physics-equipment.test.ts` (32 tests, synthetic geometry, no Blender), `tests/physics-garment-regressions.test.ts`, `tests/physics-garment-pipeline.test.ts` |
| measured data | [benchmarks/garment-regressions.json](benchmarks/garment-regressions.json), [benchmarks/garment.json](benchmarks/garment.json) |

The garment fit itself is described in [BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md), layers in
[MULTI_LAYER_CLOTHING.md](MULTI_LAYER_CLOTHING.md).

## The contract

`EquipmentAttachmentSchema` (zod). `characterId`, `equipmentId`, `region` and `attachmentType` are required; every
other field has a stated default (test "fills every field the brief asks for with a stated default"). The whole
attachment enters the result fingerprint (`run.ts`). Every field is read by the code named in the table. The schema is
strict: a field it does not know is refused (test "refuses a field that nothing reads"). Until contract
`fae.physics.garment/2` it also took `localTransform`, `referenceFrame`, `stiffness`, `simulationOwnership`,
`allowedMotion.swingLimitRad` and `validation.poses`, stored them and ignored them; they are gone.

| field | values (default) | what reads it |
| --- | --- | --- |
| `characterId`, `equipmentId` | strings | names the part in results |
| `region` | `wrist.L`, `wrist.R`, `forearm.L`, `forearm.R`, `hip.L`, `hip.R`, `belt`, `chest`, `back`, `shoulder.L`, `shoulder.R`, `hand.L`, `hand.R` | reported; hand-held regions are never lifted |
| `attachmentType` | `fixed`, `spherical`, `revolute`, `configurable`, `kinematic`, `transform-driven` | dynamics (first four); parts of an export are `transform-driven` |
| `collisionBehavior` | `cloth-yields`, `part-yields`, `both` (default), `none` | fit and seating |
| `coveredBy` | garment ids (`[]`) | fit, seating and the measurement |
| `minClearanceM` | 0–0.05 m (0.0005 m) | fit and seating |
| `damping` | N·m·s/rad (0) | dynamics: angular damping of the part (0.5 when 0) |
| `allowedMotion.maxLiftM` | 0–0.1 m (0.01 m) | seating, G11 |
| `allowedMotion.axis`, `allowedMotion.angleLimits` | vector, [min, max] rad | dynamics: hinge axis and limits |
| `detachment.allowed`, `detachment.breakForceN` | false, none | dynamics |
| `massKg` | up to 50 kg (0.1 kg) | dynamics |
| `validation.penetrationToleranceM` | 0.002 m (the internal Stage 2 tolerance, unchanged) | seating, G10 |
| `validation.maxDriftM` | 0.001 m | dynamics pass/fail |

**Order is stated, never guessed.** A garment named in `coveredBy` passes over the part (a device under a sleeve).
Every other garment the part overlaps lies under it. Nothing is read from where the meshes happen to be.

**Hand-held** (`hand.L`, `hand.R`). A part in a hand is a collider of the fit and is measured, but seating never lifts
it off the hand: the grasp holds it. The grasp is not the physics engine's. The character engine solves where the
fingers close, and the interaction primitives of the motion engine pick the object up, carry it and put it down
([../motion/INTERACTION.md](../motion/INTERACTION.md)). A second, dynamic grasp in the physics engine is not
planned (decision of Stage III Part VI, global stage 4).

## How a part enters the garment fit

The fit gives each cloth particle one unknown, its height along the skin normal under it, and solves between a lower
and an upper bound ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)). A part adds bounds:

1. `fitCollider()` turns a part into a collider when its behaviour is `both` or `cloth-yields`. `part-yields` and
   `none` parts do not press on cloth. All parts still enter the fingerprint.
2. For each particle the fit casts a ray along the particle's skin normal, as far as the collision margin
   (`marginM`, 0.03 m), against the part.
3. **Garment under the part** (not in `coveredBy`): an upper bound. The cloth is held under the part by
   `minClearanceM` plus half the garment's thickness. If that bound is below the particle's lower bound, the particle
   stays at its lower bound and the lift the part needs is recorded (`equipmentLiftM`, reported per seat as
   `clothLiftM`).
4. **Garment over the part** (in `coveredBy`): a lower bound. The cloth is raised over the part by the same
   clearance.
5. **Corners.** A part can be smaller than a face of the cloth: its corner stands through the face although no
   particle is over or under the part. A coarse-face pass (`partFaces`) finds such corners. Where the garment passes
   over the part it raises the face's particles until the corner is under the face by the clearance; where the garment
   lies under the part it lowers them, but never below their own lower bound (fit 1.1.0; before, only the first case
   was handled, and the `hip-box` of benchmark g4-combined stood 4.20 mm in the suit in `sit`). The depth of a corner is
   measured along the normal of the cloth face. The first version of the second case measured it along the skin's normal
   and took a part beside a hem that turns under for a part in the cloth: on e2e-01-field it pressed the cuff in `bind`
   under a wrist device that is clear of it (largest strain 9.8 → 67.4 %). Test: 'a part beside a hem that turns under,
   clear of the cloth: nothing is pressed' (`tests/physics-equipment.test.ts`).
6. Particles held under a part or raised over it are counted per garment as `raisedByEquipment`. The count says that a
   part set the bound, not how far each particle moved.

## Seating after the fit

`seatPart()` runs on the fitted surfaces of the pose:

- `both` and `part-yields`: the part is lifted along its **seat normal** until its deepest vertex under a surface it
  sits on is no deeper than the tolerance less the clearance (2 mm − 0.5 mm = 1.5 mm with the defaults), or until the
  lift reaches `allowedMotion.maxLiftM`. A part already that close is not moved, so it does not creep from pose to
  pose.
- Cloth that cannot go lower counts too: where the flat side of a part presses on cloth that already lies on the body,
  no vertex of the part shows how deep it stands, so the depth is taken from the bound the cloth could not meet
  (`clothLiftM` less the clearance). It is lifted out or, for `cloth-yields`, reported in `maxPenetrationAfterM` like
  the depth of a vertex (equipment 1.1.0).
- The seat normal is given in the bind pose (the export's socket normal, or the skin normal under a surface part;
  +Z when the export has none) and is rotated with the part into each pose (`rotateWithPart`).
- `cloth-yields` and `none`: the part stays where its frame puts it.
- The lift stops at `maxLiftM`. If the part is still deeper than the tolerance there, `exceedsLift` is set and G11
  fails: the part would have to leave its seat. It is never moved further to make the check pass.
- A seat passes when its deepest vertex after seating is within the tolerance and its lift within `maxLiftM`.

**The measurement** (`partContact`) is the internal Stage 2 equipment measurement: vertices of the part inside a surface
by more than the tolerance (2 mm), less than 4 cm deep, within the export's lateral tolerance (`coverLateral`). For a
garment that covers the part the test is reversed: vertices of the part outside the cloth. A run reports it as
exported (`contact.before.equipment`) and after the fit and seating (`contact.after.equipment`), and per seat
(`seats[]`: `liftM`, `clothLiftM`, `exceedsLift`, `pass`). The committed regressions JSON stores the first two as
`contact.equipmentBefore` and `contact.equipmentAfter`.

### Collision behaviour, measured on synthetic geometry

A box 5 × 8 × 2 cm sunk 6 mm into a shirt that lies 4 mm over the skin. As placed: 4 vertices, 4.11 mm deep. Values
from the implementing session (not stored in a committed JSON file); the tests in `tests/physics-equipment.test.ts`,
describe block "a rigid part against cloth", assert the outcome.

| `collisionBehavior` | in the fit | seating | result | test |
| --- | --- | --- | --- | --- |
| `both` | cloth under the part held down | lifted by what remains | clear: cloth pressed down, part lifted 1.22 mm | "both: the cloth is pressed down and the part lifted by what remains" |
| `part-yields` | no collider | lifted | clear, lift 2.71 mm | "part-yields: only the part moves, and further than when both give way" |
| `cloth-yields` | cloth under the part held down | not moved | 2.72 mm left under the flat side; G10 fail, reported | "cloth-yields: the part stays; what the cloth cannot give is reported, not hidden" |
| `none` | no collider | not moved | unchanged 4.11 mm; G10 fail | "reproduces the defect: the part as exported is inside the shirt" |
| `part-yields`, `maxLiftM` 0.001 m | no collider | lift stops at 1 mm | `exceedsLift`; G11 fail | "a lift beyond the allowed motion fails instead of leaving the seat" |

A flat device (4 × 4 × 0.8 cm) on the skin, under the shirt:

- declared `coveredBy: ['shirt']`: 6.64 mm as placed, clear after; the shirt is raised over it and the part is not
  lifted (test "a covered part: the garment stated to pass over it is raised over it");
- not declared covered: the cloth is held under it and the part is lifted onto it; clear (test "the same part not
  stated as covered is treated as lying on the cloth (order is never guessed)").

The same tests check that the result is repeatable (same state hash twice), that a part which touches nothing moves
no cloth, and that another behaviour gives another fingerprint.

## Surface parts

`withSurfacePart()` (`src/engines/physics/garment/surface-part.ts`) adds a box part to a dressed export:

- it is set at the skin triangle nearest a given bind-pose point;
- it rests on the outermost garment over that skin (`on: 'clothes'`, default) or on the skin (`on: 'skin'`), 0.5 mm
  above it, or sunk into it by `sinkM`;
- it is carried into every pose by the frame of that skin triangle;
- its seat normal is the skin normal under it, stored as a socket named `surface:<id>`.

It gives an export without equipment a part to test with (the synthetic tests, the `hip-box` of benchmark
g4-combined). The same file has
`blendedSequence()`, which blends poses into a frame sequence for benchmark g6.

## Parts of a dressed export

`dressedParts()` reads the parts of a `fae.physics.dressed-poses/1` export (written by
`src/engines/physics/blender/export_dressed.py`). Each part:

- gets its region from its socket (`wrist-left` → `wrist.L`, `belt-left` → `hip.L`, `belt-front` → `belt`,
  `chest-badge` → `chest`, `back-pack` → `back`, …; `chest` when the socket is unknown);
- rides on its socket's bone as internal Stage 2 placed it (`transform-driven`);
- has `collisionBehavior: 'both'` and the export's tolerance;
- can be overridden field by field per part.

## Garment QC for equipment

Beside P01–P15 (unchanged) and the other G checks ([PHYSICAL_QC.md](PHYSICAL_QC.md)):

| check | passes when | otherwise |
| --- | --- | --- |
| G10 equipment penetration | the deepest vertex of every part after seating ≤ 2 mm (the internal Stage 2 tolerance) | fail; `not-applicable` without equipment; `not-measured` when the run did no seating |
| G11 equipment lift within its limit | no part has `exceedsLift` (lift limit reached, still too deep) | fail; same statuses |

Only `pass` is a pass.

## Dynamics of a jointed part

`attachmentDynamics()` builds a world of the physics contract (`PhysicsWorldSpec`, Rapier) and measures it:

- a kinematic **frame** body (a sphere of 1 cm radius) follows the given path; it stands for the bone the part hangs on;
- the **part** is a dynamic 6 × 4 × 2 cm box of `massKg`, hanging 3 cm below the anchor (at the anchor for `fixed`);
- the **mount** is the contract's joint: `fixed`, `spherical` or `revolute`. `configurable` becomes `revolute` when
  `allowedMotion.axis` is given and `spherical` otherwise. `kinematic` and `transform-driven` parts are not simulated:
  `attachmentWorld()` refuses them with an error;
- 240 Hz samples, 16 solver iterations; neither body collides with anything.

Measured from the samples:

| result | meaning |
| --- | --- |
| `maxDriftM`, `finalDriftM` | distance between the part's anchor and the frame's |
| `jitterMS` | RMS speed of the part relative to the frame over the second half of the settle time; on a free joint this is the swing left over |
| `peakForceN` | largest mass × (acceleration − gravity) of the part's centre |
| `detaches`, `detachTimeS` | detachment allowed and `peakForceN` above `breakForceN` |
| `separationAfterDetachM` | the same world simulated again with the mount as a windowed joint that ends at `detachTimeS` (`attach: 'initial'`): the distance between part and frame at the end. Fixed and spherical mounts only: a revolute joint cannot have a time window |
| `pass` | `maxDriftM` ≤ `validation.maxDriftM` and no detachment |

### Measured

A 0.25 kg part on a hip frame. **Walk:** the frame swings 30 cm sideways and 5 cm up twice a second, then 2 s to
settle. **Violent:** 0.6 m sideways and 0.2 m up and back every 0.2 s (6 m/s reversals). Values from the implementing
session; they are not stored in a committed JSON file. The right-hand column is what `tests/physics-equipment.test.ts`
(describe "a jointed part on a moving frame") asserts.

| case | result | test asserts |
| --- | --- | --- |
| walk; fixed, spherical, revolute (hinge ±0.6 rad) | max drift ≤ 0.0017 mm; no detachment | max drift < 0.01 mm, final < 0.001 mm, pass ("fixed, spherical and revolute mounts hold: no drift, no detachment") |
| violent; fixed | max drift 0.0004 mm | drift < 0.1 mm, peak force > 100 N ("holds under violent motion (6 m/s reversals) and does not tunnel off its anchor") |
| violent; spherical | max drift 0.032 mm | same test |
| peak force | 73 N walking (the mount is not recorded); 760 N violent, fixed mount | — |
| fixed mount at rest | jitter 0 | < 1e-6 m/s ("a fixed mount comes to rest without jitter") |
| detachable at 100 N, violent, spherical | detaches at 0.004 s; separation > 0.5 m; reported as fail | detaches, separation > 0.5 m, `pass` false ("a detachable part comes off above its break force, and only then") |
| detachable at 500 N, walk | holds | no detachment, pass (same test) |
| not detachable, `breakForceN` 5 N, violent | never detaches | ("a part that may not come off never does, whatever the force") |

Residual swing of a free joint against the contract's `damping` (implementing session):

| `damping` | 2 | 8 | 20 | 60 | fixed mount |
| --- | --- | --- | --- | --- | --- |
| residual swing (RMS relative speed) | 469 mm/s | 133 mm/s | 3.3 mm/s | 0.0008 mm/s | 0 |

The test "a free mount keeps swinging until the attachment's damping takes the swing out" runs damping 2 and 60 with
a spherical mount on the violent path with 3 s to settle and asserts > 100 mm/s and < 0.1 mm/s. The joint and the
motion used for damping 8 and 20 are not recorded. Two runs of one input give the same state hash and fingerprint
(test "is deterministic").

## The internal Stage 2 regressions on e2e-01-field

e2e-01-field wears four parts from its export, all `transform-driven` with `collisionBehavior: 'both'`. Measured in
validation mode, solved twice per pose (`--repeat`, `--no-cache`), seven poses (bind, stand, walk, sit, reach,
overhead, present). Source: [benchmarks/garment-regressions.json](benchmarks/garment-regressions.json), run
`e2e-01-field-4fa8046887c417e4`, keys `poses[].contact.equipmentBefore`, `poses[].contact.equipmentAfter`,
`poses[].seats[]`, `poses[].qc[]`.

| part | region | as exported | after the fit | lift | G10, G11 |
| --- | --- | --- | --- | --- | --- |
| `wrist-device` | `wrist.L` | `present`: 1 vertex 3.15 mm into `male_casualsuit02`; clear in the other six poses | clear in all 7 | 0 m in all 7 | pass in all 7 |
| `radio` | `hip.L` | clear in all 7 | clear in all 7 | 0 m in all 7 | pass in all 7 |
| `badge` | `chest` | clear in all 7 | clear in all 7 | 0 m in all 7 | pass in all 7 |
| `backpack` | `back` | clear in all 7 | clear in all 7 | 0 m in all 7 | pass in all 7 |

- **Wrist device.** The internal Stage 2 handover recorded 3.1 mm in `present`
  ([STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md), row 8). The part was not lifted
  (`seats[].liftM` 0), so the change is in the cloth. In `present` 22 particles of `male_casualsuit02` were held or pressed
  by a part (`stats.garments.male_casualsuit02.raisedByEquipment`). That count is over all four parts and cannot be
  attributed to the wrist device alone; it is 9–14 in the other six poses. Test: "wrist device in `present`
  (e2e-01-field): 1 vertex 3.15 mm in the suit as handed over, clear after".
- **Belt radio.** Clear in all seven poses before and after, and never lifted. The internal Stage 2 socket fix is
  preserved. Test: "belt radio (e2e-01-field): clear in all seven poses, before and after, and never lifted off its
  seat".
- Both tests read the committed JSON and always run. The re-run of the engine on the real export (describe "re-run on
  the export: e2e-01-field") needs `output/_physics/dressed/e2e-01-field.json`, which needs Blender and the generated
  characters. Without it, as in CI, that test is SKIPPED, and a skipped test is not a pass.
- **Picture.** The last row of [part2-garment-contact-sheet.jpg](part2-garment-contact-sheet.jpg) shows the wrist
  before and after. The 3.15 mm is below the picture's resolution: the evidence is the JSON, not the picture.
- **What this is not.** These are technical results of the opt-in engine. No production render draws the fitted cloth
  or the seated parts (Part VI). They do not change the status of any internal Stage 2 gate: C5 stays a technical fail,
  C7, C11 and C15 await the owner, and internal Stage 2 is not accepted or frozen.

### Benchmarks with equipment

From [benchmarks/garment.json](benchmarks/garment.json) (`cases[]`, engine 0.3.0, 4 vCPU shared with other work; CPU times:
[BENCHMARKS.md](BENCHMARKS.md)):

| case | character | parts | poses | ms per pose: mean / median / p95 | QC failures |
| --- | --- | --- | --- | --- | --- |
| g1-one-garment (no parts, for comparison) | e2e-01 | 0 | 7 | 4797 / 4433 / 7996 | none |
| g3-equipment | e2e-01-field | 4 | 7 | 9014 / 9301 / 11218 | none |
| g4-combined (two layers, a hip box on the outer layer) | e2e-02 | 1 | 7 | 15492 / 14968 / 22471 | none |

In g4-combined the thigh folds into the hip box in `sit`. With fit 1.0.0 the box stood 4.20 mm in the suit there and
would have needed more than its largest lift (G10 and G11 failed). Now the suit is pressed down under the corners of the
box and the box is lifted 2.15 mm of the 10 mm it may be; nothing is left inside, and skin and layers stay within their
limits in that pose (0.69 % and 0.89 % of at most 2 %).

## Cuff contact

The internal Stage 2 handover lists 15 vertices at the cuffs of e2e-01 and e2e-01-field (row 4 of
[STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md)). Part II measured them with the internal
Stage 2 report-only measure `contactInside` and did not claim them fixed. That measure cannot tell a defect from a wrist
in its sleeve: it takes the side of the nearest face, and behind the opening every point of the wrist is on the inner
side. The question is whether hand and cuff pass through each other. `skinCrossing` answers it: pairs of a visible skin
triangle, not covered at all three corners, and a cloth triangle that cross.

- **As exported** 1363 pairs cross in the 35 poses: 410 of skin with no covered corner, 356 of them the hand in the hip of
  e2e-03 in `stand`; and 953 of the skin a hem lies on, with one or two covered corners. On e2e-01 and e2e-01-field all 36
  pairs each are of the second kind: the rim of the cuff cuts the wrist, the hand goes through the opening.
- **After the fit** none, on any character in any pose (G12 pass in 35 of 35).

From [benchmarks/garment-regressions.json](benchmarks/garment-regressions.json),
`poses[present].contact.before|after.male_casualsuit02.contactInside`, for information. The vertex counts are over every region the
measure lists (wrists, forearms, a lower leg and, after the fit, one `spine01` vertex); the last column is the
`wrist.L` share:

| character | pose | as exported | after the fit | `wrist.L` vertices |
| --- | --- | --- | --- | --- |
| e2e-01 | present | 10 vertices, 39.24 mm | 11 vertices, 39.34 mm | 3 → 3 |
| e2e-01-field | present | 10 vertices, 39.24 mm | 14 vertices, 39.34 mm | 3 → 6 |

On e2e-01-field the cuff also gives way to the wrist device, so more of the wrist lies behind the hem. Test: "no open
skin crosses a garment in any pose, the border of the cover included: hands go through the openings (G12)"
(`tests/physics-garment-regressions.test.ts`); on a synthetic hand and tube, through the opening and through the wall, on
the rim of a sleeve and with a fingertip over a hem: `tests/physics-garment-projection.test.ts`.

## Limitations

- **Static per pose.** Seating runs on each pose on its own, after a quasi-static fit: no time integration and no
  temporal coherence between poses ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)).
- **Seating moves a part along its seat normal only**, up to `maxLiftM`. It does not slide or turn a part.
- **The dynamics world is not the character.** The part is a fixed-size box on a kinematic frame, nothing collides,
  and the part's mesh, the body and the cloth are not in it. Equipment is not mounted on the ragdoll proxies.
- **Detachment** is judged from the part's own acceleration (mass × (acceleration − gravity)), not from joint forces
  read from the solver.
- **Not simulated:** `kinematic` and `transform-driven` parts (the parts of every export are `transform-driven`).
- **A part rides on its bone or on the skin under it**, never on a garment.
- **No measured case (NOT VERIFIED):** shoulder parts, a holster over trousers; collision impulses between a part and the body (nothing collides in the dynamics world);
  jitter of a part on an animated character (jitter was measured on the kinematic frame only).
- **Renderer:** no renderer consumes the seated parts yet. Handing them to a renderer belongs to Part VI: NOT VERIFIED
  in a renderer.
- **Corners are pressed, not cut out.** A lowered face can end on the skin; the last step of the fit then clears the skin
  beside the part, and what stays is measured (G10).
