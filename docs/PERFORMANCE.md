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

## Optimization review, December 2026 (Cycles backend, parity, look-dev)

Measured on the 4 vCPU container (no GPU), Blender 4.5.17, review profile (540×960, 16 samples). Status per line:
*fixed*, *measured — no change*, *proposed*.

| Area | Finding (measured) | Status |
|---|---|---|
| Cache behaviour | Three.js shot keys cover only visual fields; Cycles keys add `cyclesSourceHash()` (every `.py`/`.json` under `src/engines/cycles/blender`), the profile and the Blender minor version; identity assets are keyed by identity + builder source hashes. No stale-reuse path found. | measured — no change |
| Cache over-invalidation | The Cycles source hash includes parity-only code (`pose_source.py`): editing it re-renders every cached Cycles shot (20–25 min each at final) although production output cannot change. Excluding files is only safe with a guarantee they never run in production. | proposed (low priority) |
| Scene initialization | One Blender parity pass = ~45 s build (character 43–47 s, set 1.6–4.7 s) + ~35 s frame; the character is rebuilt and its acting baked for every one of the five passes per shot (~3.7 of ~6.5 min). | proposed: render all parity variants in one Blender process (est. −40 % per shot) |
| Duplicated computation | Single-frame Cycles renders (parity, baseline, look-dev) still bake the acting for every frame of the shot; secondary motion needs the history, so a shorter bake would change pixels slightly. | proposed (only with a measured equivalence check) |
| Unnecessary re-rendering | An interrupted Cycles shot restarts at frame 0 (`renderShotCycles` clears its frame folder): the hybrid testbed's S02 was stopped at 30/75 frames and all 30 were lost. Frame-level resume needs a key over contract + adapter sources + Blender version per frame folder. | proposed (medium priority) |
| Resource loading | Chromium + runtime page open in 0.15–0.19 s (3 runs); the runtime bundle check hashes sources in ~6 ms. Reusing a session instead of `renderStills` saves under 0.5 s per parity shot. | measured — no change |
| Logging | GLTFExporter printed the same "Merged metalnessMap and roughnessMap" warning once per material on every set export (14 identical lines per parity shot). Repeated identical runtime warnings are now logged once per session; errors are never deduplicated. | fixed |
| Memory | Blender peak RSS 1.7–1.9 GB per parity/hybrid pass (`peakRssMb`, new report field); Three.js workers keep their measured 0.9–1.45 GB budgets (`WORKER_MEMORY_MB`). One Blender at a time (runner `blenderSlot`) stays right for 4 vCPU. | measured — no change |
| Safe parallelism | Cycles uses every core; running a Three.js worker beside it costs Blender frame time (not measured in isolation here). Not changed. | measured — no change |
