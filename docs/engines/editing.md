# Editing engine

**Purpose.** Captions (ASS with exact font metrics, SRT side-car), documentary graphics, transitions and the
delivery encode.

## Public interface (`src/engines/editing/index.ts`)

| Export | Input → output |
|---|---|
| `buildSubtitles(spec, timeline, lines)` | placed narration → ASS/SRT text + layout boxes (QC checks them against safe areas) |
| `composeFilm({...})` | shot intermediates + soundtrack (`AudioSource`) + subtitles → `output/<id>/final/<id>.mp4`, its `FilmEncoding` and, when asked for, the editing master |
| `composeArgs({...})` | pure: the ffmpeg arguments of a composition and its `FilmEncoding` (presets and encoder arguments) |
| `audioSourceOf(opts)`, `mixSource(file)` | the soundtrack the options give: the mix (`kind: 'mix'`) or none (`kind: 'none'`, `--audio none`) |
| `buildVideoGraph(timeline, size, subs?, color?)` | the ffmpeg filter graph (cuts, dissolves, dips; the delivery colour conversion when `color` is not `legacy`) |
| `FILM_COMMENT` | the comment tag every film carries |

## Dependencies

audio (`PlacedLine`), lib/media (ffmpeg, delivery args), core (style: typography and safe areas).

## Errors and logging

ffmpeg failures throw with the tail of stderr (whole lines, `outputTail` in `src/core/paths.ts`, so that the run
record can write a path in it without its local directory); the runner retries the stage once. The delivery encode is
bit-reproducible (CRF, no VBV) — see the comment in `src/lib/media/encoding.ts`.

## Tests

`tests/editing.test.ts`, `tests/encode.test.ts`, `tests/compose-audio.test.ts` (the mix keeps the arguments of every
earlier film; `--audio none` gives `-an` and no audio stream), `tests/compose-master.test.ts` (the film's bytes are the
same with and without the master; the `fae_*` tags), `tests/video-validation.test.ts` (files made with each preset).

## Changelog

- 1.1.0 — delivery at CRF 22 (reproducible), caption chunking by pauses.
- 1.1.0+contract 1.0.0 — public entry; delivery args moved to `src/lib/media/encoding.ts`.
- 1.2.0 — drafts and previews use the review encode (`REVIEW_VIDEO_ARGS`, `veryfast` CRF 23); final keeps the
  delivery encode.
- 1.2.1 — fix: captions split times and numbers at their colon, point or comma ("03:54" was shown as "03: 54", or
  as "01:" and "51" in two cues). The amber accent now covers the whole number.
- 1.3.0 — Contract unchanged (the new exports are additive). Every option below is absent for a film made before it,
  and the film's arguments are then the ones it always had.
  - Opt-in BT.709 delivery colour (spec `delivery.color: "bt709@1.0.0"`, 2026-12-06; this line was missing until now):
    `buildVideoGraph` adds `deliveryColorFilter` (BT.601 → BT.709 matrix, limited range) after the captions, before
    the final pixel format; `legacy` adds nothing.
  - WP6 (ADR-039, Stage III Part VI, global stage 4): the soundtrack is an `AudioSource`, the mix or none; a film made
    with `--audio none` gets no audio input, map, filter or encoder and `-an`. `composeArgs` builds the arguments
    purely from the encoding presets (`ENCODE_PRESETS`, `filmPresetId`), and `composeFilm` returns the `FilmEncoding`
    it used. `FILM_COMMENT` is exported.
  - WP9 (ADR-042): opt-in `metadata` (the spec's `delivery.metadata`): `fae_*` tags embedded with
    `-movflags +faststart+use_metadata_tags`, each key checked against `FILM_TAG_KEY` and each value on one line.
    Opt-in `master` (`master-prores@1.0.0`, ProRes 422 HQ in MOV): a second output of the same encode, split after the
    composed picture's last filter, so the film's bytes are equal with and without it; a failed encode removes the
    master's partial file.

## Versioning and rollback

- Implementation version and contract version live in `src/engines/editing/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/engines/editing/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/engines/editing` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
