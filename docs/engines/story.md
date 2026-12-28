# Story engine

**Purpose.** Turn a topic into a draft production spec, and judge any spec: structure, references, timing, story
quality. It never approves anything.

## Public interface (`src/engines/story/index.ts`)

| Export | Input → output |
|---|---|
| `generateStory({id, topic, archiveNumber?, seed?, structure?, world?, title?})` | topic → `{spec, candidates, …}` (structures × worlds × stage tables → composer → critique → scoring) |
| `generateProject(...)` | legacy single-template generator (`--legacy`) |
| `validateSpec(spec, { quality? })` | spec (and the run's quality, when there is a run) → `Issue[]` (errors block a production, warnings are reported) |
| `critiqueSpec(spec)` | spec → `Critique` (scores and findings; also run inside `validate`) |
| `renderScript(spec)` | spec → `script.md` text (what the user approves) |
| `composeStory`, `speakable`, `STRUCTURES`, `WORLDS`, `rankStructures`, `pickWorld` | building blocks used by look-dev tools |
| `modelFromEnv`, `refineNarration` | optional narration rewording through a **loopback-only** local LLM; every proposal is re-checked |

## Inputs and outputs

- Inputs: topic text, seed, optional structure/world/title; or an existing `projects/<id>/project.json`.
- Outputs: `projects/<id>/project.json`, `concepts.md`, `script.md`; validation issues on stdout and in the run log.

## Dependencies

render (asset catalog: sets, anchors, props, `@` targets), character (character library, locomotion plan), audio (SFX ids, music cues, voices),
core (schema, timeline, style). Config: `config/series.json` (series narrator voice). Env: `FAE_LLM_URL`,
`FAE_LLM_MODEL` (optional, loopback only).

## Errors and logging

Validation never throws: it returns issues. `generateStory` throws on an unknown structure/world id. The pipeline's
`validate` stage logs every issue and fails on errors.

## Tests

`tests/story-engine.test.ts`, `tests/generator.test.ts`, `tests/validate.test.ts`, `tests/downgrades.test.ts` (the
upscale rule), `tests/validate-delivery-outputs.test.ts` (the delivery options), `tests/locomotion-validate.test.ts`
(locomotion rules, `@` targets), `tests/ground.test.ts`, `tests/cast-clear-of-set.test.ts` (nobody stands in furniture:
the validator's warning, every generated story, and the feet and legs of every committed testbed on the drawn set).

## Changelog

- 2.7.1 — close-out of global stage 4 (Part VI). Contract unchanged. The rules for the ground and for feet in the furniture ask
  for the open ground of the scene (`setSeedOf`), which is the one that is drawn.
- 2.7.0 + contract 1.2.0 — Stage III Part VI (global stage 4), P0 locomotion. New export `locomotionIssues`: the foot-contact
  tool asks it about one shot.
  - `locomotion.ts`: the validator plans every shot and reports what the plan cannot do as
    asked: speeds outside the character's band, an `end` it cannot meet, a later arrival, a cut corner, a turn toward a
    moving target ([../FOOT_CONTACT.md](../FOOT_CONTACT.md#what-the-validator-reports)). A walk may run (`gait: "run"`):
    its speed has a band of its own, from the top of the walk to 3 m/s; a run on steps or open ground, or without room for
    two flights, is refused. A run and a walk over steps take the time they take, so one that arrives after the shot
    although its speeds alone would not is an error that names both times. One that arrives inside the shot, but later than
    path length and speed say, is a warning that names the reason: the start and the stop of a run, the treads, or a corner.
  - `ground.ts`: a point given as a fixed `@` target is checked like an anchor. Every point of a
    walk is on the floor there, a tread included, and the way between them has a floor. What steps on the way ask of the
    legs is the plan's to say, with its reason: a riser above 200 mm, a tread that does not hold the ball of the foot, steps
    crossed at an angle, a walk that starts, turns or ends on them, or up and down again without a place to stand. A place on
    open ground steeper than 8 degrees is refused; the ground of a shot is that of its seed.
  - `furniture.ts`: a warning for a planned foot in something that stands on the set's floor, with its name and place
    ("character security has a foot in the stool of the set at (0.76, -4.15), 0.0s"), from the outlines in the floor
    table, as the shot has them (`objectsIn` of the render engine).
  - The composer stages nobody in furniture any more. A companion or a survey stands where a shoe has room on one level
    of the floor, if need be nearer to the camera than the subject; the arrival of the laboratory's stories passes the
    open leaf of its entrance door. Newly composed films differ, existing specs do not.
  - Fix: `@` references are checked with `resolveTarget`, the table the runtime registers. Before, every prop id passed
    (`@crate1` validated and then failed the render with "Unknown target"), and `@<cast>.handL` and `@<cast>.prop` were
    refused although the runtime has them.
- 2.6.0 — Stage III Part VI (global stage 4). Contract unchanged (`validateSpec` takes an optional second argument).
  - WP9 (ADR-042): `validateSpec(spec, { quality })`. A film `format` larger than the final tier renders
    (`QUALITY.final`, 1080x1920), which compose would scale up, is a warning below final or without a quality
    (`fae validate`) and an error for a final run (`formatUpscaleIssues`; such a run records the `upscale` downgrade).
    The run's render configuration (`src/pipeline/render-config.ts`) passes its quality.
  - WP9: the delivery options (`deliveryIssues`). `delivery.metadata` and `delivery.outputs` are refused in the
    protected productions (ARCHIVE 001–003), as `delivery.color` already was (that rule moved here); an output named
    twice is refused; `hevc@1.0.0` is refused pending owner decision P6-O1 (open); `delivery.poster.at` must be inside
    the film.
  - Fix (code scanning): the local LLM adapter no longer follows a redirect (`redirect: 'manual'`); a 3xx answer
    throws `local LLM refused redirect <status>` (`tests/story-engine.test.ts`).
- 2.5.0 — the validator refuses a film `format` the pipeline cannot deliver (Stage III Part VI, global stage 4; audit
  PP-D5), as errors: a `width`:`height` other than the aspect every `QUALITY` tier renders (9:16; compose would stretch
  the picture), a width or height that is not positive or is odd (the delivery encode is `yuv420p`, 4:2:0, and libx264
  refuses an odd side, but only at compose), a frame of more macroblocks than H.264 level 4.2 allows (8,704;
  `DELIVERY_LEVEL`: the delivery encode declares that level, and libx264 only warns and writes a stream that breaks it;
  1080x1920 has 8,160, and 1134x2016 and every larger 9:16 size are refused), and an `fps` that is not a whole number
  from 24 to 60 (`DELIVERY_FPS`, `src/lib/media/encoding.ts`). Before, a 16:9, 1:1, 0x0, 1089x1936 or 1440x2560 format
  and fps 0 or 1000 validated.
  [CONFIGURATION.md § Film format](../CONFIGURATION.md#film-format).
- 2.4.0 — the validator reports new-production defaults issues (`defaultsIssues`: unknown profile or option,
  defaults in a protected production, a held tablet or clipboard without a grip) and per-shot `look.inscatter`
  rules (decisions D1, D4).
- 2.3.0 — ground validation (`ground.ts`): characters inside a raised surface, floating, outside the set, or walking
  through a level change other than on stairs are errors; tolerance 3 cm. The composer reads the control centre's
  tier heights from the shared floor data.
- 2.2.0 — the validator and the composer accept an environment's published surfaces (`consoleKeyboard`, …) wherever an anchor is accepted.
- 2.0.0 — nine structures, five worlds, critique and scoring, operator titles, LLM adapter (production upgrade).
- 2.0.0+contract 1.0.0 — public entry `index.ts`; `Issue`/`countWords` moved to `text.ts` (cycle removed); one
  series narrator from `config/series.json`; validator warns when an episode's voice differs from it.
- 2.1.0 — the composer stages secondary characters inside the camera frustum (ring search around the subject,
  camera pull-back and lens variants, checked over the whole camera move) and checks over-the-shoulder offsets;
  validator warns on a low-key insert shot and on sound/picture contradictions (`sound-picture.ts`), and checks
  project identity (`identity.ts`). Existing specs are unchanged; newly composed films differ.
- 2.1.0 also: the reaction shot is a lost profile (no frontal close-up of a stylised face); validator warns on
  frontal face close-ups (`faces.ts`).
- contract 1.1.0 — new exports `identityIssues`, `parseProjectId`, `endCardText`, `soundPictureIssues`.

## Versioning and rollback

- Implementation version and contract version live in `src/engines/story/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/engines/story/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/engines/story` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
