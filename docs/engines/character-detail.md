# Character detail engine (Stage III Part V, opt-in)

**Purpose.** Appearance detail for generated characters, for validation: which parts of a character (eyes, teeth,
hair, skin regions, equipment) need detail in a shot, decided from coverage and visibility; facial anatomy, eye and
oral checks on exported head geometry; rig compatibility contracts for the face, jaw, eyes, scalp and hair; a hair
system with approximate dynamics; identity consistency checks. Full documentation:
[docs/character-detail/README.md](../character-detail/README.md).

**Status.** Opt-in, validation only. Registered in `src/pipeline/engines.ts` with `required: false`; run modes default
to `disabled`; `production-opt-in` is refused while `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` is false, and every mode
but `disabled` is refused for ARCHIVE 001–003. No production render, approved project or character-generation
workflow uses it. Renderer integration is Stage III Part VI.

## Public interface (`src/engines/character-detail/index.ts`)

| Export | Meaning |
|---|---|
| `manifest` | id `character-detail`, version, contract |
| `resolveDetailMode`, `DETAIL_MODES`, `DETAIL_MODE_ENV`, `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` | run modes (`modes.ts`) |
| contracts (`contracts.ts`) | regions, components, coverage, visibility states, detail classes, LOD levels, plans, dependency edges, groom spec, strands, colliders, check statuses, `APPROXIMATION_LABEL` |

## Boundaries

- Reads bone frames of motion tracks and head geometry exported from Blender (`blender/head_export.py`); never
  consumes corrected body positions from the deformation engine (H1 safe boundary, [deformation/TEMPORAL.md §9](../deformation/TEMPORAL.md)).
- Imports no renderer. Tested in `tests/character-detail-boundary.test.ts`.

## Changelog

- 0.1.0 — Stage III Part V (contract 1.0.0): manifest, run modes, contracts, head export and detail-view scripts.

## Versioning and rollback

- Engine version and contract live in `src/engines/character-detail/manifest.ts`.
- Roll back this engine alone: remove `src/engines/character-detail`, its entry in `src/pipeline/engines.ts` and its
  tests, then `npm run check`. No other engine depends on it.
