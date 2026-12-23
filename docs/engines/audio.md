# Audio engine

**Purpose.** All sound: narration, ambience, SFX, music, mix and mastering. Details of the sound design are in
`docs/AUDIO.md`.

## Public interface (`src/engines/audio/index.ts`)

| Export | Input → output |
|---|---|
| `buildSoundtrack(spec, timeline, {dir, projectDir, log, …})` | → `mix.wav`, stems, `cues.json`, placed narration lines, loudness |
| `prepareNarration(...)` | TTS per line, treatment, silence trim, tempo fit → `PlacedLine[]` |
| `getProvider(id, projectDir)` | TTS adapter: `kokoro` (neural), `file` (recorded), `flite` (scratch), `silent`, external stubs |
| `voiceRecordings(projectDir)` | the recordings in `voice/` as the `file` provider reads them: each line's file, the continuous takes (the preflight reads them through it) |
| `SFX`, `renderSfx`, `ACOUSTICS`, `MUSIC_CUES`, `KOKORO_VOICES` | libraries (39 SFX, 8 set acoustics, 4 cues, curated voices) |
| `measureLoudness(file)` | integrated LUFS and true peak (ffmpeg ebur128) |

Contracts: `TtsProvider` (`tts/types.ts`), `SfxDef` (`types.ts`).

## Dependencies

render (set ambience/acoustics from the catalog), character (footsteps), models (Kokoro, Whisper alignment of
recorded takes), lib/media (ffmpeg), core. Config: `config/series.json` (narrator; final vs draft providers).
Env: `FAE_OFFLINE`. `FAE_TTS_APPROVED` is reserved: no code reads it, and every external TTS provider is a stub that
always refuses ([AUDIO.md](../AUDIO.md)). Never set it on your own.

## Errors and logging

A provider that cannot run throws with the reason (model missing, offline). Tempo fitting above ×1.3 is refused,
lower fits are logged per line. Each line is cached by text + voice + chain version (`NARRATION_VERSION`).

## Tests

`tests/audio.test.ts`, `tests/audio-v2.test.ts`, `tests/voice.test.ts`.

## Changelog

- 2.1.0 — Stage III Part VI (global stage 4), P0 locomotion. Contract unchanged. The footsteps of the mix are the heel
  strikes and turn scuffs of the shot's locomotion plan (`footsteps.ts`, `footstepEvents` of the character engine), so a step
  is heard on the frame on which the drawn heel lands. ARCHIVE 001–003 follow too: the steps of
  001 S03 and S06 and of 003 S01 sound at other times than in the films rendered before 2026-12-23. `tests/audio-footsteps.test.ts`.
  - The step of a run is one contact: louder than a walking step and shorter (`runStepDb`, `runStepLength` in
    `src/core/style.ts`), at the moment the foot lands. In the air there is no step.
- 2.0.0 — Kokoro neural narration, recorded takes with Whisper alignment, set acoustics, 39 SFX, 4 music cues.
- 2.0.0+contract 1.0.0 — public entry; `tts/types.ts`, `tts/voice-files.ts` and `types.ts` split out (two import
  cycles removed); offline handling through `core/config.ts`.
- 2.0.1+contract 1.1.0 (additive) — a line recorded with an upper-case extension (`voice/S01-0.WAV`) is that line's
  recording; the `file` provider ignored it before (it was neither a line file nor a take). New export
  `voiceRecordings`, which the preflight now uses instead of its own copy of the folder rules.
- 2.0.2 — a line recorded with a lower-case line id (`voice/s01-0.wav`) is that line's recording. Before, such a file
  was neither a line file nor a take: a run without a take was refused, and a run with one aligned the take and
  ignored the file. A line with several files uses its exact name (`S01-0.wav`) first among names with one extension.
- 2.0.3 — only files count as recordings. A `voice` that is a file is no `voice/` folder: reading it threw (`ENOTDIR`)
  in the preflight and the audio stage, and the `file` provider called itself available. A folder named like a
  recording (`voice/S01-0.wav/`) is neither a line file nor a take; before, the preflight counted it as the line's
  recording and the audio stage then failed on it. A link to a file is a recording; a broken link is not, and the
  audio stage now skips it in the key of the recordings too (it threw `ENOENT` there after the preflight had passed).
  An empty `voice/` folder is a folder without recordings, as before (the description of `voiceRecordings` said
  otherwise). A continuous take is aligned only with the lines that have no file of their own, as the preflight
  says: before, every line was aligned with it, so a take that held only the other lines failed the audio stage
  ("line S01-0 not found reliably") for a line that had its own file. A take alignment that failed fails the next run
  too: its report, which stays next to the audio cache, is read back with its scores checked. Before, the next run in
  the same work folder read it unchecked and cut the line from the take at a low match.

## Versioning and rollback

- Implementation version and contract version live in `src/engines/audio/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/engines/audio/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/engines/audio` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
