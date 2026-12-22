# ADR-015. A separate, opt-in deformation engine

**Status.** Accepted for the deformation engine (opt-in; run modes default to `disabled`; no production stage
calls it). Not an acceptance of internal Stage 2 (global stage 3), C10 or any gate.

## Problem

C10 fails on generated bodies: proportioning moves the skin away from the reference the MakeHuman weights were made
for, and skinning alone folds, crushes and interpenetrates the skin at the hips, armpits and fingers
([C10_DIAGNOSIS.md](../C10_DIAGNOSIS.md)). Part III (S3-1) needs a place for skinning variants, correctives,
diagnostics, fingerprints and an output contract. The work must not change any production render, approved project
or character-generation workflow, and must stay CPU-testable.

## Alternatives

1. **Correct inside the Blender generator** (`body_gen.py`): shape keys or corrective bones baked into each generated
   body. This changes the character engine's output, the C10 measure's input and every stored character, and it
   cannot be iterated on without a Blender round trip.
2. **Put deformation into the physics engine** (Part I ADR-004 suggested correctives next to physics). Physics owns
   simulation; deformation correctives are geometry, not dynamics, and mixing them would put physics on the path of
   ordinary character deformation, which the brief forbids.
3. **A new engine, `src/engines/deformation`**, that reads an exported rig and writes corrected positions as new data.

## Decision

Alternative 3.

- `src/engines/deformation/` with its own manifest (0.1.0, contract 1.0.0), `index.ts`, run modes
  (`disabled` default, `preview`, `validation`, `production-opt-in` refused while `PRODUCTION_STAGES_USE_DEFORMATION`
  is false), fingerprints, a result store under `output/_deformation/` and the CLI `npm run deformation`.
- It depends on no other engine. Its input is a rig export (`fae.deformation.rig-export/1`) written by a read-only
  Blender tool (`src/engines/deformation/blender/rig_tool.py`); it never writes a character's files.
- Only the CLI (`src/cli/deformation.ts`) runs it. The engine registry imports its manifest and nothing else.

## Reasons

- Isolation is testable: `tests/deformation-engine.test.ts` ("no production code reaches the deformation engine, and
  it reaches no other engine").
- The generator, its C10 measure and every stored character stay byte-identical, so C10 before and after a
  corrective is a clean comparison.
- A TypeScript reference on CPU runs in CI and does not need Blender.

## Evidence

- The engine's dual quaternion skinning reproduces Blender's within 0.01 mm in every pose
  (`tests/deformation-c10.test.ts`, skipped in CI where no rig export exists). Measured with skinning 1.0.0; with 2.0.0
  it holds on 14 of the 16 rig exports, and the other two are at 0.0121 and 0.0227 mm
  ([ADR-016](ADR-016-skinning.md), amendment).
- The physics engine is untouched: the Part II gate with zero correction reproduces every committed garment
  fingerprint and state hash ([PART2_INTEGRATION.md](../PART2_INTEGRATION.md)).

## Limitations

- Corrected positions are not yet consumed by any renderer (Part VI). Writing them back into a skinned asset (shape
  keys per pose, or a pose-space model in the renderer) is not designed here.
- The engine needs a Blender export of each body; there is no export from the Three.js path.

## Consequences

- Part I's ADR-004 point 1 ("pose-space correctives first") is refined by [ADR-017](ADR-017-solver-correctives.md)
  and [ADR-018](ADR-018-pose-space.md): solver correctives first, pose-space correctives as their experimental
  smooth approximation. Its point 4 ("physics never writes the body") still holds: neither engine writes the body.
- Rolling back is `git checkout <commit> -- src/engines/deformation src/cli/deformation.ts` and removing the manifest
  line from `src/pipeline/engines.ts`.
