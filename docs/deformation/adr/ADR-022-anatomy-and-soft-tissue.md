# ADR-022. Anatomical joint correction and soft tissue: space constraints on the skin, no muscle simulation

**Status.** Accepted for the deformation engine (opt-in, experimental; no production stage uses it).

## Problem

The brief asks for anatomically informed deformation at the major joints (shoulder girdle to ankle), for measurable
anatomical space constraints where body surfaces meet, and for a practical muscle and soft-tissue approach that is
honest about what is simulated and what is a visual approximation.

What the generated bodies actually get wrong was measured first ([C10_DIAGNOSIS.md](../C10_DIAGNOSIS.md)):

- **Surfaces pass through each other.** Skin-on-skin intersections that did not exist in the bind pose: upper arm into
  the ribcage at the armpit (in every pose of the senior bodies and of the broader heavy and muscular ones, in `P0`
  only on most others, never on the slim and lean ones), thigh into the pelvis in `sit`, the hanging hand into the
  thigh in `stand`, and finger into finger. These are most of the C10 failures.
- **A joint's motion concentrates on a few edges.** In `sit` the crotch and the front-of-hip crease of the MakeHuman
  base are stretched to up to 10.7 times their rest length or crushed to 0.13 of it (e2e-02 `sit`, C10 `edgeMax` and
  `edgeMin`), and some faces fold over. These cause
  the `edgeMin` and `edgeMax` failures (the two heavy bodies in `sit` and `walk`, one of them also in `P0`; the petite
  slim body in `walk`) and the `foldedFaces` failures in `sit`.
- **Joint volume.** A per-joint measure (`jointVolumeChange` in `docs/deformation/benchmarks/skinning.json`: the
  signed volume of the joint's skin patch about the joint centre, exactly unchanged under rigid motion) shows where
  skinning collapses a joint. Linear blending loses far more than dual quaternion skinning at the hip in `sit` and at
  the shoulder under `overhead`; the dual quaternion base still loses volume at the raised shoulder.

## Alternatives

1. **Procedural muscle primitives** (bulge under flexion, sliding under twist). The MakeHuman base has no muscle
   layer and FAE has no anatomical muscle data to fit one to each generated body; nothing could check that a bulge is
   right, and C10 does not fail for want of bulging.
2. **Volume-preserving correction** (per-joint scaling to restore a volume). Restores a number, not a shape; it does
   not separate two surfaces that pass through each other and it moves skin that is already right.
3. **Position-based or XPBD tissue layer** (distance and volume constraints on a tissue mesh). Needs a tissue mesh and
   material parameters per body; the iteration count trades stiffness for time; it is a simulation whose parameters
   nothing in FAE can calibrate.
4. **Reduced-order or FEM soft tissue** (Part I [ADR-004](../../physics/adr/ADR-004-deformable-strategy.md), point 3).
   Needs a tetrahedral body per character and an implicit solve per pose; deferred in Part I and not justified here
   by any measured defect that a surface method cannot fix.
5. **Space constraints and strain relaxation on the skin surface**, on a dual quaternion base: skin against skin is
   flattened instead of interpenetrating (`skin-contact`), and a strained crease is re-solved to its rest shape
   (`tension-relax`), each guarded against worsening the edge ratios of its own input ([ADR-017](ADR-017-solver-correctives.md);
   the guards and their limits are in [CORRECTIVES.md](../CORRECTIVES.md)).

## Decision

Alternative 5, as the engine's anatomical layer:

- **Base:** dual quaternion skinning, as Blender's generator already uses ([ADR-016](ADR-016-skinning.md)); it keeps
  the joint volume that linear blending loses at the hip and shoulder (measured).
- **Anatomical space constraint:** `skin-contact`, for every pair of body parts including finger against finger.
  The contact is a geometric constraint (no surface may pass through another), resolved by pushing both sides inward
  along their own normals, which is how soft tissue flattens on contact; it is not a simulation.
- **Joint correction:** `tension-relax` on the hip and lower spine, where the strain failures are.
- **Muscle and soft tissue:** none simulated. No bulging, no sliding, no jiggle, no dynamics. Muscle and fat
  distribution exist only as the generated body's shape (the generator's proportion and body-fat targets).

## Reasons

- It fixes the defects that were measured (intersections, strain, folds) and nothing else, on every body without
  per-body data.
- It is deterministic, procedural and exactly zero in the bind pose, and each operation records what it did
  (moved vertices, displacement, pairs before and after, guard rounds), so its effect can be audited per pose.
- The alternatives either need data FAE does not have (muscle layers, tissue materials) or add simulation cost for
  a quality nothing can currently measure.

## Evidence

- C10 before and after, in Blender on the three e2e bodies and in the mirror on 16 bodies:
  [C10_DIAGNOSIS.md](../C10_DIAGNOSIS.md), [MORPHOLOGY.md](../MORPHOLOGY.md), `docs/deformation/benchmarks/c10.json`.
- Joint volume per joint, pose and skinning mode: [SKINNING_BENCHMARK.md](../SKINNING_BENCHMARK.md),
  `docs/deformation/benchmarks/skinning.json`.

## Limitations

- Visual approximation only: no material, mass, volume preservation, dynamics or secondary motion. Nothing here may
  be described as a physical soft-tissue simulation.
- Shoulder girdle, scapula and clavicle motion is whatever the rig's own bones (clavicle, shoulder01, upperarm01/02)
  and their skin weights give; no coordinated scapulo-humeral rhythm is added. The raised shoulder still loses patch
  volume under DQS; no corrective restores it.
- Elbow, knee, wrist and forearm twist get no joint correction: `tension-relax` acts only at `spine05`, `pelvis`,
  `upperleg01` and `root`, because no C10 strain check fails elsewhere. `skin-contact` does act at these joints where
  two surfaces meet: in e2e-02 `sit` it separates calf and thigh at the back of the right knee, and that made one
  diagnostic C10 region measure worse (region "other", edgeMin 0.3290 → 0.3195; the rule's whole-body edgeMin still
  passes). Spine rotation is skinning only.
- No muscle bulge under flexion; no fat or skin sliding; no wrinkles or dynamic folds (Part III makes no shader-based
  skin detail either).
- The contact resolves the surfaces it can without breaking its guards; finger-on-finger pairs remain in every pose
  (fewer than in the reference body, so C10 passes, but not zero), and `skin-contact` stops without resolving them in
  all 96 mirror rows. Before correction the generated and reference bodies had the same finger-pair counts, so most of
  the margin by which `newIntersections` now passes comes from removing finger pairs that the uncorrected reference
  keeps, not from the non-finger contacts ([C10_DIAGNOSIS.md](../C10_DIAGNOSIS.md)). The C10 rule is unchanged; this
  says where the margin is, not that it is undeserved.

## Consequences

- Part IV inherits a per-pose (quasi-static) anatomical layer: its continuity is measured ([TEMPORAL.md](../TEMPORAL.md))
  but temporal state is Part IV's.
- A muscle or tissue model can be added later as another versioned corrective in the registry (`CORRECTIVES` in
  `src/engines/deformation/deform.ts`) without changing the contract; it would have to show a measured gain over this
  baseline.
- Part V (face, hair) and garment collision (Part II) are unaffected: the engine changes only the body skin.
