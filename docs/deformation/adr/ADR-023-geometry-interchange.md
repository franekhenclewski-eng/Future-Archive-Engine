# ADR-023. Geometry interchange: a rig export in, absolute posed positions with a declared frame out; no renderer format yet

**Status.** Accepted for the deformation engine (contract 1.0.0). Renderer integration is not implemented (Part VI).

## Problem

The engine must read a generated body exactly as Blender deforms it and hand its corrected geometry to whatever comes
next (the Part II garment engine now, the renderers in Part VI), without depending on a renderer. Renderers disagree
on almost every convention: Blender stores Z-up armature space with row-major matrices, glTF and Three.js are Y-up
with column-major matrices; glTF splits vertices at UV seams (13,380 Blender vertices become 14,517 glTF vertices on
the body); production exports keep four influences per vertex while the generator stores up to nine; morph targets
are applied before skinning in both Three.js and Blender, so a renderer-side corrective is only valid for the
skinning it was solved for ([OUTPUT_CONTRACT.md](../OUTPUT_CONTRACT.md), part 2).

## Alternatives

1. **glTF with morph targets** (one corrective shape per pose or per driver). The format the Three.js path already
   reads. But morph targets are bind-space deltas tied to one skinning mode and influence set, production exports
   apply modifiers (which drops shape keys when another geometry modifier is active at viewport level), and vertex
   identity is lost at seam splits.
2. **A point cache (Alembic or USD)**: absolute positions per frame. Renderer-neutral, but a new dependency and a
   frame-based model when the engine evaluates poses.
3. **The engine's own files**: the rig export as input (`fae.deformation.rig-export/1`: bones, parents, row-major
   rest matrices, all skin weights, bind positions, faces, dominant-bone labels, posed bone matrices and Blender's own
   DQS and LBS positions per pose), and as output absolute posed positions in float64 in the generator's vertex order,
   with the frame, vertex identity (count, topology hash, bind hash), skinning mode, weight set and influence count
   declared in every result (`fae.deformation.output/1`).

## Decision

Alternative 3. The output carries no renderer format. A renderer adapter (Part VI) converts at its own boundary,
as the garment engine's `toRenderer` does for garments.

## Reasons

- It is exact: the engine's DQS reproduces Blender's preserve-volume positions to within 0.01 mm in every C10 pose
  (`tests/deformation-c10.test.ts`; since skinning 2.0.0 on 14 of the 16 rig exports, 0.023 mm at most on the other two,
  [ADR-016](ADR-016-skinning.md), amendment), and the measure step puts the engine's positions back into Blender's own C10
  measure without any conversion.
- Absolute positions are valid whatever the renderer's skinning; deltas are not.
- No new dependency, no format decision taken before the renderer work that would use it.

## Evidence

[OUTPUT_CONTRACT.md](../OUTPUT_CONTRACT.md) (both parts), [AUDIT.md](../AUDIT.md) (conventions and precision),
`tests/deformation-c10.test.ts` (DQS against Blender), [PART2_INTEGRATION.md](../PART2_INTEGRATION.md) (the garment
engine consumes the corrected body unchanged).

## Limitations

- No renderer reads the output. Nothing maps glTF vertices to source vertices; no normals, tangents or deltas are
  written; the Suit and costume meshes are not covered.
- Positions are stored as float64 in the machine's byte order; a renderer delivery would be float32.
- Cross-machine equality of the output has not been tested.

## Consequences

Part VI must choose the delivery (morph targets per skinning variant, a point cache, or a live corrective evaluated
in the renderer) and add a source-vertex map, normal deltas and a float32 delivery with a declared rounding quantum.
The table in [OUTPUT_CONTRACT.md](../OUTPUT_CONTRACT.md) lists what contract 1 has and lacks for that.
