# ADR-004. Deformable strategy for bodies

**Status.** Proposed. The owner decides the skinning mode for correctives.

## Context

- C10 fails on generated bodies (S3-1): proportioning moves the skin away from the reference the MakeHuman weights
  were made for.
- Decision D3: an opt-in dual-quaternion skinning path exists in Three.js and is off for productions.
- The solver offers FEM soft bodies (corotational, neo-Hookean), measured within 0.4–0.7 % of analytic on bars.

## Decision (proposed)

1. **Pose-space correctives first** (shapes or helper bones per joint region), judged by C10 unchanged (Part III).
2. **DQS stays opt-in.** Nothing here enables it. Correctives are made for one skinning mode, chosen by the owner.
3. **FEM only for props and specimens** (`organic-specimen` maps to soft tissue). FEM tissue for characters would
   need a tetrahedral body per character and per pose; not planned.
4. **Physics never writes the body.** Corrections are new data judged by the existing gates.

## Evidence

f1 soft rubber bar: −0.618 mm against −0.705 mm uniaxial (ν 0.48 shortens it), within 15 %.

## Consequences

Part I implements no body deformation. S3-1 stays open.
