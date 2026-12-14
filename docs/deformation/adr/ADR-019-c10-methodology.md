# ADR-019. C10 stays measured in Blender; a TypeScript mirror for iteration

**Status.** Accepted. The C10 metric, thresholds, poses, reference body and history are unchanged.

## Problem

Part III must improve C10 without changing its thresholds, removing difficult cases or modifying references. C10 is
measured by `body_gen.deformation()` in Blender (`src/engines/character/generation/blender/body_gen.py`) and judged by
`c10Checks` (`src/engines/character/system/generation.ts`). A Blender round trip takes 15–20 s per body, too slow to
iterate correctives on, and the generator has no way to measure positions computed outside it.

## Alternatives

1. Iterate in Blender only.
2. Reimplement the measure in TypeScript and use it as the gate.
3. Reimplement it in TypeScript as a **mirror** for iteration, keep Blender as the authority, and measure the engine's
   positions with the unchanged Blender function.

## Decision

Alternative 3.

- `c10-mirror.ts` mirrors folded faces (polygon normal against the dominant bone's rotation of the bind normal, ties
  to the alphabetically first bone), new self-intersections (exact triangle–triangle test, pairs sharing a vertex
  excluded, coplanar pairs not reported, bind-pose pairs removed) and the edge-ratio extremes, overall and per region.
- `npm run deformation -- measure` runs `rig_tool.py measure` in Blender: it rebuilds the reference and generated
  bodies from the character's request, re-measures both with `body_gen.deformation` (checking the re-measure equals
  the stored `result.json`), then measures the engine's positions with the same function by substituting them for
  `world_verts` in pose order. It prints the 24 checks with `c10Checks`.
- Reports name which numbers are Blender's and which are the mirror's.

## Reasons

The mirror makes a pose take milliseconds to measure and makes C10 testable in vitest; keeping Blender authoritative
means no claim rests on the reimplementation.

## Evidence

- Rig export: the mirror equals Blender's folded-face counts and edge extremes exactly in every pose of the test
  body, and its intersection counts within one pair (`tests/deformation-c10.test.ts`). Over all 16 exported bodies,
  intersection counts agree exactly in most rows and differ by one pair in the rest; folded counts and edge
  extremes agree ([C10_DIAGNOSIS.md](../C10_DIAGNOSIS.md)).
- The one-pair differences are float32 (Blender) against float64 (mirror) on nearly touching triangles, mostly in
  the fingers. They matter where a check is a tie: e2e-03 `P0` intersections were 560 against 560 in the mirror and
  560 against 559 in Blender before the finger contacts were included (C10_DIAGNOSIS.md).

## Limitations

- The mirror is not the gate. A tie in the mirror is not a pass.
- `measure` needs Blender and the character's stored `request.json` and `result.json`.

## Consequences

Every C10 claim in Part III cites the Blender measurement (`c10-blender.json` per run, summarised in
`docs/deformation/benchmarks/c10.json`); mirror numbers are labelled as such.
