# ADR-012. Equipment attachment

**Status.** Accepted for the physics engine (opt-in; the garment engine is `disabled` by default and no production
stage uses it).

## Context

- Internal Stage 2 (global stage 3) left one equipment defect (S3-4): the wrist device of e2e-01-field 3.1 mm into the
  suit in `present`. The belt radio is clear in all seven poses after the internal Stage 2 socket fix, and that fix must
  hold ([STAGE2_HANDOVER_RECONCILIATION.md](../STAGE2_HANDOVER_RECONCILIATION.md), rows 7 and 8).
- Part I had rigid bodies, joints, contact reporting and an `equipment` collision layer, but no skinned attachment
  and no dedicated equipment attachment interface (S3-4 in
  [STAGE2_HANDOVER_RECONCILIATION.md](../STAGE2_HANDOVER_RECONCILIATION.md)).
- The brief asks for one contract for every kind of worn part, a choice of attachment method per part (not a fixed
  joint for everything), and no equipment logic in the character generator.

## Decision

- **One contract**, `EquipmentAttachmentSchema` in `src/engines/physics/garment/contracts.ts` (version
  `EQUIPMENT_VERSION` 1.1.0): character, part, region (13, hand-held included), attachment type, collision behaviour,
  covering garments, clearance, damping, allowed motion, detachment, mass, validation.
- **Two halves**, both driven by the contract ([EQUIPMENT_ATTACHMENT.md](../EQUIPMENT_ATTACHMENT.md)):
  - *seating*, per pose: the part is a collider of the garment fit and is then lifted along its seat normal by what
    the cloth could not give, up to `allowedMotion.maxLiftM`;
  - *dynamics*: a jointed part (`fixed`, `spherical`, `revolute`, `configurable`) hangs on a kinematic frame in a Part
    I world; drift, jitter, joint load and detachment are measured. `kinematic` and `transform-driven` parts are not
    simulated, and the code refuses them.
- **Who yields is stated.** `collisionBehavior`: `both` (default; cloth pressed first, the part lifted by the rest),
  `part-yields`, `cloth-yields`, `none`.
- **Order is stated, never guessed.** `coveredBy` names the garments that pass over a part; every other garment it
  overlaps lies under it.
- **The internal Stage 2 tolerance is the judge.** G10 fails above 2 mm; G11 fails when a part would have to leave its
  seat. P01–P15 and C5 are unchanged.
- **Hand-held** parts collide with cloth and are measured, and seating never lifts them: the grasp of the character and
  interaction engines holds them. The physics engine gets no grasp of its own (decided in Stage III Part VI,
  global stage 4; Part II had deferred a dynamic grasp to Part IV).
- The character generator is not touched: parts are read from the dressed export (`dressedParts`) or added on the
  body surface (`withSurfacePart`).

## Evidence

- `tests/physics-equipment.test.ts` (22 tests in Part II, 32 now; synthetic geometry): each collision behaviour, covered and uncovered
  parts, the lift limit, determinism, the fingerprint, and the dynamics of fixed, spherical, revolute and detachable
  mounts.
- Synthetic seating (implementing session): a box sunk 6 mm into a shirt, 4 vertices 4.11 mm deep as placed; `both`
  clears it (cloth pressed 1.50 mm, part lifted 1.07 mm); `none` leaves 4.11 mm and fails G10.
- Dynamics (implementing session; no command runs them, the tests assert looser bounds): drift ≤ 0.0017 mm walking
  for fixed, spherical and revolute mounts; residual swing of a free mount 469 mm/s at damping 2 and 0.0008 mm/s at
  damping 60; a part detachable at 100 N comes off at 0.004 s under 6 m/s reversals and is reported as a fail.
- e2e-01-field, seven poses ([benchmarks/garment-regressions.json](../benchmarks/garment-regressions.json)): wrist
  device 1 vertex 3.15 mm in `present` as exported, clear after, not lifted; radio, badge and backpack clear before
  and after in all seven poses; G10 and G11 pass in all seven. Tests in `tests/physics-garment-regressions.test.ts`
  read this file; the re-run on the export is SKIPPED where the export is absent (CI).
- Cost ([benchmarks/garment.json](../benchmarks/garment.json)): g3-equipment 1183 ms per pose (mean) with four parts;
  g4-combined fails G10 and G11 in `sit` (the thigh folds into the hip box), reported.

## Consequences

- The whole attachment contract and every part's position enter the garment result fingerprint, also for parts that
  do not press on cloth. Another part, another position or another contract value gives another fingerprint
  (`tests/physics-garment-pipeline.test.ts`, "change with a worn part, with where it is and with its attachment
  contract"), so a stored result is never reused for it ([CACHE_AND_FINGERPRINTS.md](../CACHE_AND_FINGERPRINTS.md)).
- **No field without behaviour** (Part VI, contract `fae.physics.garment/2`). Part II's contract also took a local
  transform, a reference frame, a stiffness, a swing limit, a simulation owner and a list of poses, and nothing read
  them: a part was placed by its export, whatever the contract said. They are removed, and the schema refuses unknown
  fields. A field comes back with the code that reads it.
- The cuff contact of e2e-01 and e2e-01-field (hand skin inside the cuff, a report-only measure) is not changed by
  this decision and is not claimed fixed.
- Seated parts are renderer-independent data; no renderer consumes them yet (Part VI): NOT VERIFIED in a renderer.
- The wrist-device result is a technical result of the opt-in engine. It does not change any internal Stage 2 gate: C5
  stays a technical fail and internal Stage 2 is not accepted or frozen.

## Revisit when

- A physically simulated part has to hang on an animated character: detachment judged from joint forces instead of the
  part's acceleration.
- A part has to slide or turn to clear cloth: seating moves a part along its seat normal only.
- A part needs a time-coherent seat over a pose sequence: seating is per pose.
- Part VI wires a production stage to garment results.
