# Performance — where the time goes (measured)

All figures were measured in a 4 vCPU / 16 GB cloud container without a GPU (Chromium + SwiftShader). Each figure
names its source. Re-measure after any change to the render, audio or encode path and update this page.

## A film run, by stage

Source: `projects/archive-001-the-last-signal/production.json`, run `2026-12-03T17-54-47-445Z` (preview
quality, 11 shots, 43.2 s, 1296 frames, nothing cached):

| Stage | Seconds | Share |
|---|---|---|
| render (3D, parallel workers) | 206 | 56 % |
| compose (filter graph + delivery encode) | 92 | 25 % |
| qc (decode, loudness, exposure, Whisper on every line) | 48 | 13 % |
| audio (Kokoro narration, SFX, mix, master) | 19 | 5 % |
| validate, approval, runtime, captions | < 2 | — |

The render dominates; the compose step was the second-largest cost, mostly the delivery encode at the `slow`
x264 preset — paid on every draft and preview too.

### Draft runs after the changes

Source: the run logs of `2026-12-04T04-04-27-759Z` (001), `2026-12-04T04-08-16-658Z` (002) and
`2026-12-04T04-11-59-415Z` (003). Draft quality, review encode, every shot rendered (nothing cached), 3 workers,
CPU-limited. Seconds per stage:

| Film | framing | render | audio | compose | qc | total |
|---|---|---|---|---|---|---|
| ARCHIVE 001 (11 shots, 1323 frames, 268 ms/frame) | 5 | 129 | 11 | 38 | 44 | 228 |
| ARCHIVE 002 (10 shots, 1179 frames, 351 ms/frame) | 6 | 147 | 14 | 19 | 35 | 222 |
| ARCHIVE 003 (10 shots, 1167 frames, 378 ms/frame) | 6 | 160 | 13 | 20 | 37 | 237 |

A whole draft film takes under 4 minutes end to end. The 001 compose ran 2× longer than 002/003's. The cause was
not investigated; possible factors are its 11 shots and its flash/whiteout filters. These are not comparable with
the preview run above: drafts render at a lower resolution and fewer samples.

Re-running a draft after a caption-only fix (every shot cached and verified; audio, captions, compose and QC re-run)
took 67 s for ARCHIVE 002 and 66 s for ARCHIVE 003 (04:18:04 → 04:19:11 → 04:20:17 wall clock).

## Changes made from this audit

| Change | Measured effect |
|---|---|
| Drafts and previews use a review encode (`REVIEW_VIDEO_ARGS`: `veryfast`, CRF 23); final keeps `slow`, CRF 22 | 10 s of ARCHIVE 001: 13.8 s → 3.5 s (4×); SSIM against the source 0.978 → 0.965; still bit-reproducible (`tests/encode.test.ts`) |
| Framing preflight (`fae framing`) before any render | measured 5.5–6.4 s for a whole film (2.4–2.6 s for one shot); catches an off-frame character before a 20–25 min final render |
| Exposure preview (`fae exposure`) | measured 3.3–6.6 s per shot at draft quality (37–66 s per film); dark or clipped shots found without a film render |

## Render features at final quality

Source: `npx tsx src/cli/bench-render.ts final` (details and method in [RENDERING.md](RENDERING.md)): base
1304 ms/frame; reflections ×1.45, AO ×1.80, DOF ×1.32; all three 3066 ms/frame (×2.35). AO is therefore on only
at final quality.

## Not changed, and why

- **Render workers** are already memory-aware (`limitedBy` in each run's timing record says whether CPU or memory
  set the worker count).
- **QC's Whisper pass** is what makes the narration line checks possible; its share of the 48 s was not measured
  separately. It is skipped only offline, with a WARN.
- **Shot cache:** only shots whose visual key changed re-render; audio-only edits re-run audio, compose and QC.

## Remaining cost drivers

- SwiftShader: CPU rasterisation is the hard ceiling. A GPU container would change every figure above.
- The final delivery encode at `slow` (about 1 min per 43 s film, extrapolated from the 10 s measurement) is kept
  deliberately: it is paid once per final.
