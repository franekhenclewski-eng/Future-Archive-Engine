---
name: shorts-editor
description: Edit the vertical short — shot durations, transitions, captions and documentary graphics (overlays), pacing and the final composition. Use when the film feels slow or confusing, captions/graphics need changes, or composition/subtitle rendering fails.
---

# Shorts editor

Files: `src/core/timeline.ts`, `src/engines/editing/subtitles.ts`, `src/engines/editing/compose.ts`, `src/engines/editing/text.ts`.

## Pacing

- Hook lands in the first 2 s; the first spoken word ≤ 0.3 s.
- Shot lengths 2.5–4.5 s typically; never longer than the information needs. Total 30–45 s.
- Transitions: `cut` by default; `dissolve` (0.4–0.6 s) for place/time change; `dip-to-black`/`dip-to-white` rarely.
  Transitions do not change film length — the outgoing shot renders a tail handle.
- The climax is followed by ≥ 0.6 s without narration.

## Captions

Generated from the narration timings (actual TTS durations): chunked at phrase punctuation, ≤ 2 lines,
≤ 818 px wide, Inter SemiBold 64, bottom-centre at y≈1415, numbers in amber. Edit the wording in
`narration[].text`, not in the ASS file. Side-car `.srt` is written next to the MP4.

## Overlays (`shot.overlays`)

| kind | text / sub | where |
|---|---|---|
| `archive-header` | "FUTURE ARCHIVE" / "FILE 001" | top-left, usually spans most of the film (`duration`) |
| `timestamp` | "04 MAR 1987  02:14" | top-right |
| `location-card` | place / region · detail | centre-low, setup beat |
| `title-card` | title / sub | centre-low |
| `file-stamp` | "TELEPRINTER OUTPUT · RECOVERED …" | top-centre plate |
| `end-card` | "ARCHIVE 001 — TITLE" / "FILE STATUS: OPEN" | centre, last shot |

All boxes are measured and written to `output/<id>/edit/layout.json`; QC fails anything outside the safe area
(x 72–930, y 200–1490).

## Composition

`compose.ts` builds one filtergraph: per-shot normalise → concat (cuts) / xfade (dissolves, offset = editorial
cut time) → trim to film length → libass subtitles with bundled fonts → delivery encode (H.264 High 4.2,
CRF 22 tune film — no VBV cap, which would break bit-reproducibility —, BT.709, AAC 256k, faststart). To inspect: the graph is written next to the film as
`output/<id>/final/<id>.filtergraph.txt` (or call `buildVideoGraph` in a test, see `tests/editing.test.ts`).

## Iterating

Edits to durations/transitions re-render only the affected shots (their handles change) and re-run audio,
captions, compose and QC. Use `--quality preview` to judge pacing quickly.
