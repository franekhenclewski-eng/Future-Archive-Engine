---
name: quality-control
description: Run and interpret Future Archive QC on a produced film, inspect real frames, diagnose failures and decide whether a film may be marked ready. Use after every production run, before any claim that a film works, and when a QC check fails or warns.
---

# Quality control

A film is **never** "ready" unless the latest run's QC status is not `fail` **and** you looked at real frames.
Film approval (`npm run fae -- approve <id> film`) is a human decision; it is refused when QC failed or the file
changed since QC.

## Run

QC runs as the `qc` stage of `produce`. Results: `output/<id>/qc/report.md` (+ `report.json`,
`contact-sheet.jpg` — one frame from the middle of each shot, `thumbnail.jpg`, `waveform.png`).

## The checks and what to do when they fail

| id | verifies | typical fix |
|---|---|---|
| `shots` | every shot intermediate exists with the expected frame count | re-render the shot (`render --shot Sxx`) |
| `format` | H.264 High, yuv420p, 1080×1920, 30 fps, BT.709, AAC 48 kHz stereo | profiles in `src/rendering/profiles.ts` |
| `duration` | container duration = timeline ±1 frame, inside 30–45 s | spec durations |
| `decode` | full decode without errors; decoded frame count = timeline frames | corrupt intermediate → re-render |
| `av-container` | streams start at 0 and their durations agree (≤ 50 ms) | mixer length / compose `-shortest` |
| `blank-frames` | no black or uniform frames outside intentional flash/fade windows | over-dark preset, missing scene (runtime error), camera inside a wall |
| `loudness` | −14 ±1.5 LUFS, true peak ≤ −0.5 dBTP | see audio-designer |
| `av-structural` | cues inside their shots, narration lines do not overlap or run past the end | spec timing |
| `av-measured` | measured offset between flash onset and impact onset ≤ 3 frames | align keys |
| `safe-area` | every caption/graphic box inside x 72–930, y 200–1490; captions never overlap | wording, overlay text length |
| `logs` | no `error` records in the run log | read `output/<id>/logs/<runId>.jsonl` |
| `narration` | which TTS provider produced the VO; WARN if not production grade | expected with Flite — report it |
| `shot-logs` | no runtime errors while rendering any shot | browser console errors are logged per worker |

## Look at the film yourself

```bash
ffmpeg -v error -ss 30.5 -i output/<id>/final/<id>.mp4 -frames:v 1 /tmp/f.png    # any frame
```
Open the contact sheet and 3–5 frames around the hook, the twist insert and the climax with the Read tool.
Judge against VISUAL_BIBLE.md: readable subject, no blown highlights, captions legible, nothing toy-like or
glitchy that is not intentional. Automated checks cannot see a character's arm through a desk — you can.

## Reporting

Quote the report's status per check, list WARNs with their reasons (e.g. scratch narration), state what you
looked at manually. Never write "passes QC" for a run you did not complete.
