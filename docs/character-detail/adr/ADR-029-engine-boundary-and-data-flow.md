# ADR-029. A separate opt-in character-detail engine with read-only inputs

**Status.** Accepted for the opt-in `character-detail` engine (run modes default `disabled`; no production stage uses
it). Stage III Part V (global stage 4).

## Problem

Part V adds adaptive appearance detail (what a shot needs of the face, eyes, mouth, hair, skin, hands, feet, clothing
and equipment, decided from coverage and visibility), facial, eye and oral checks, a hair system and approximate
secondary dynamics. These systems need posed geometry and bone frames. The brief also makes H1 (unstable corrective
deformation on animation) a blocker unless a documented boundary keeps it out of Part V's results, forbids touching
production skinning defaults, the protected productions and the existing engines' contracts, and leaves renderer
integration to Part VI.

## Alternatives

1. **Extend the character engine** (`src/engines/character`). It owns generation and the appearance catalogue;
   adding per-shot visibility, LOD and hair dynamics there would put validation-only code on the production path of
   every generated character, and change its fingerprints.
2. **Extend the deformation or motion engine.** Both have contracts from Part III/IV (deformation 1.1.0, motion
   1.0.0) and the brief forbids recreating or duplicating them; neither is about appearance.
3. **A new engine that reads the other engines' outputs and writes only its own results.**

## Decision

Option 3: `src/engines/character-detail/`, registered in `src/pipeline/engines.ts` with `required: false`.

- **Inputs (read-only).** Bone frames of motion tracks (`fae.motion.track/1`, forward kinematics only); head, eye,
  teeth, tongue, brow, lash, hair and helmet geometry exported from a dressed character in Blender with the production
  skinning (`fae.character-detail.head-export/1`, `blender/head_export.py`); the character engine's appearance
  catalogue and the look library's material presets.
- **Never** corrected body positions from the deformation engine (the H1 safe boundary,
  [ADR-028](../../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md)): the engine imports only the
  deformation engine's topology and intersection helpers, never a function that deforms
  (`tests/character-detail-boundary.test.ts`). That import rule is the boundary. *Corrected in the Part V docs
  consolidation:* this line first also said that no corrective in the registry moves a vertex of the head part. That
  is not guaranteed: `skin-contact` 1.0.0 and 2.0.0 (the default) have no head rule and move head vertices where a
  limb or the torso intersects them (one of 96 C10 poses, 1.85 mm; 0 mm on the three measured tracks); 2.1.0, 3.0.0
  and 4.x pin the head ([TEMPORAL.md §10.13](../../deformation/TEMPORAL.md)). Part V output is unaffected because it
  reads no corrected positions.
- **Outputs.** Plans, reports and diagnostics as data; files only under `output/_detail/` and only in `preview` or
  `validation` mode. Nothing is handed to a renderer: `production-opt-in` is refused while
  `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` is false, it can never be switched on from the environment, and every mode
  but `disabled` is refused for ARCHIVE 001–003 (`modes.ts`).
- **No renderer import.** The engine is renderer-independent; the Blender scripts under `blender/` are measurement
  and inspection tools run by hand or by the CLI, not a production render path.

## Reasons

- The engines it reads keep their contracts and hashes; rolling back this engine removes one directory, one registry
  entry and its tests.
- Reading Blender's own skinning for the head means the face, eye and mouth checks measure what production renders
  would show today, not what an experimental corrective would produce.
- Keeping detail decisions as data (plans, schedules) lets Part VI integrate them without re-deciding them, and lets
  them be tested without a renderer.

## Evidence

`tests/character-detail-boundary.test.ts` (imports: no deforming function, no renderer; run modes),
`tests/architecture.test.ts` (registered engine, imports only through engine entries and declared dependencies),
`tests/deformation-head-boundary.test.ts` (head vertices never moved by `skin-contact` 2.1.0, 3.0.0, 4.0.0 and
4.1.0 on a forearm-into-head fixture; the same assertion fails for 2.0.0). Track measurements of the head region:
docs/deformation/benchmarks/motion-track-part5.json and motion-track-h1.json (CLI data, not unit tests).
*Corrected in the Part V docs consolidation:* this list first named a head test in the boundary test file and a
"three tracks" head test in `tests/deformation-contact3.test.ts`; neither exists in that form.

## Limitations

- The head export is a static set of jaw and gaze states, not an animated head: animated face behaviour is not
  validated (no facial animation exists in the motion engine).
- The boundary covers the head. Hands, torso and legs of the motion tracks are read as bone frames only; any later
  stage that consumes corrected body positions inherits H1 as open.

## Consequences

Engine 0.1.0, contract 1.0.0. Activating the engine in any production workflow, and Part VI renderer integration that
changes production output, remain owner decisions.
