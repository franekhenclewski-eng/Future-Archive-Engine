# Character engine

**Purpose.** Recurring characters that stay consistent across shots and films: definitions (body, outfit, helmet,
gear), the walk solver, and the in-browser rig and clips.

## Public interface (`src/engines/character/index.ts`)

| Export | Meaning |
|---|---|
| `characters`, `CharacterDef`, `OUTFIT_BASES`, `HEADGEAR`, `GEAR` | the character library (part of every render cache key that shows the character) |
| `evaluateLocomotion`, `footstepTimes`, `STEP_LENGTH`, `DEFAULT_WALK_SPEED` | deterministic walk solver; the audio engine places footsteps from it |

`./runtime/*` (rig, outfits, clips) is imported only by the render runtime bundle.

## Dependencies

render (catalog anchors, runtime build context, textures — same bundle), core.

## Errors and logging

Unknown characters or anchors are caught by the story validator before rendering. The rig throws on an unknown
clip id (logged as a browser error for that shot).

## Tests

`tests/character.test.ts`.

## Changelog

- 2.2.0 + contract 1.1.0 — optional `cinematic` build on a `CharacterDef` (body shape, costume system, preset, helmet) so one record drives both render backends; three sealed-suit identities (`researcher-hb04`, `operator-ops11`, `security-sec02`); `identityHash()` over the whole definition and `cinematicIdentities()` (exported for Python by `fae characters export`).
- 2.0.0 — anatomy, articulated hands, modular outfits, helmets and visors, IK acting, foot roll.
- 2.0.0+contract 1.0.0 — public entry `index.ts`.
- 2.1.0 — hair: the nape band was oriented by the wrong φ origin and wrapped across the cheeks (the jagged dark
  patch at the temples); it is now centred on the back of the head. Hair caps are finely tessellated. Brows are
  thin rounded strokes instead of boxes. Every shot with a bare-headed character renders differently.

## Versioning and rollback

- Implementation version and contract version live in `src/engines/character/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/engines/character/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/engines/character` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
