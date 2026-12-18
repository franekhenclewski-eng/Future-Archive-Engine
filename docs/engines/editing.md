# Editing engine

**Purpose.** Captions (ASS with exact font metrics, SRT side-car), documentary graphics, transitions and the
delivery encode.

## Public interface (`src/engines/editing/index.ts`)

| Export | Input → output |
|---|---|
| `buildSubtitles(spec, timeline, lines)` | placed narration → ASS/SRT text + layout boxes (QC checks them against safe areas) |
| `composeFilm({...})` | shot intermediates + mix + subtitles → `output/<id>/final/<id>.mp4` |
| `buildVideoGraph(timeline, size, subs?)` | the ffmpeg filter graph (cuts, dissolves, dips) |

## Dependencies

audio (`PlacedLine`), lib/media (ffmpeg, delivery args), core (style: typography and safe areas).

## Errors and logging

ffmpeg failures throw with the tail of stderr (whole lines, `outputTail` in `src/core/paths.ts`, so that the run
record can write a path in it without its local directory); the runner retries the stage once. The delivery encode is
bit-reproducible (CRF, no VBV) — see the comment in `src/lib/media/encoding.ts`.

## Tests

`tests/editing.test.ts`, `tests/encode.test.ts`.

## Changelog

- 1.1.0 — delivery at CRF 22 (reproducible), caption chunking by pauses.
- 1.1.0+contract 1.0.0 — public entry; delivery args moved to `src/lib/media/encoding.ts`.
- 1.2.0 — drafts and previews use the review encode (`REVIEW_VIDEO_ARGS`, `veryfast` CRF 23); final keeps the
  delivery encode.
- 1.2.1 — fix: captions split times and numbers at their colon, point or comma ("03:54" was shown as "03: 54", or
  as "01:" and "51" in two cues). The amber accent now covers the whole number.

## Versioning and rollback

- Implementation version and contract version live in `src/engines/editing/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/engines/editing/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/engines/editing` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
