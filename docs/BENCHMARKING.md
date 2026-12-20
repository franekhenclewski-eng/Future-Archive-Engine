# Benchmarking and comparison methodology

How render benchmarks and cross-renderer comparisons are run, recorded and judged, so that two numbers are only
compared when they are comparable. Results live next to the subject they measure: render paths in
[RENDER_BASELINE.md](RENDER_BASELINE.md), the look suite in [REFERENCE_SCENES.md](REFERENCE_SCENES.md), cost drivers
in [PERFORMANCE.md](PERFORMANCE.md). This page holds the rules, the metadata and the Cycles sampling study.

## Rules for a fair comparison

1. **Same work.** Same spec, shot, frame, camera, resolution and quality on both sides. Renderer comparisons use one
   pose (the Three.js bone matrices drawn by Cycles: `parity`) and one material specification, so a difference is
   the renderer's and not the input's.
2. **One change at a time.** Diagnostics change one cause per pass (`parity --lighting`, `lookref --lights`, the
   `noAdditive` experiment) and compare against the unchanged other side.
3. **Cold and warm are reported separately.** The first Cycles frame of a shot pays the scene build and the acting
   bake; later frames do not. Reuse of a cached frame is reported (`cyclesReused`), never mixed into timings.
4. **One Blender process at a time** on this 4 vCPU machine. Three.js and Blender share the CPU, so a benchmark is
   not run while another render job is active.
5. **Measured or theoretical, never blended.** A number in the docs comes from a run that is named (run id and
   output directory). Anything not measured on this machine is marked as such (see the hardware audit in
   [engine-evaluation/README.md](engine-evaluation/README.md)).
6. **Limits do not move to make a run pass.** A failing comparison is classified (below); the limits change only
   with a stated reason in the same commit.

## Reproducibility metadata (`src/pipeline/bench-meta.ts`)

Every report of `bench-render`, `build-cache-bench`, `cycles-sampling`, `cycles-temporal`, `lookref`, `parity` and
`renderer-compare` carries this metadata, and so does every line those tools write to `docs/benchmarks/history.jsonl`
(`bench-render` writes its report only):

| Group | Fields |
|---|---|
| machine | CPU model and count, RAM, GPU as detected (`nvidia-smi`, else DRI render nodes, else "none detected"), VRAM (not measurable without a GPU), OS, and the 1, 5 and 15 minute load averages when the record was taken (a timing taken on a busy machine says so) |
| software | commit and dirty flag, Node, Three.js revision, Blender, ffmpeg |
| fingerprints | Three.js runtime sources (`runtimeSourceHash`), Cycles adapter facts (adapter sources, pinned MakeHuman assets, Blender version: the same facts as the Cycles cache key), `config/render.json`, `package-lock.json` |

Two history lines are comparable for timing when machine and software match, and for pixels when the fingerprints
match. A pixel difference between runs with equal fingerprints is noise (sampling) or nondeterminism, and is a bug
to report. History lines recorded before this metadata existed say so in their `note`.

The renderer measurements of Stage III Part VI (global stage 4) on Blender 5.0.1, with every run, its load and its
fingerprints, are in [production/RENDERERS.md](production/RENDERERS.md) (§10); the comparison suite that re-checks
them (`npx tsx src/cli/renderer-compare.ts --quick`) is described in
[production/RENDERER_COMPARISON.md](production/RENDERER_COMPARISON.md).

## Parity verdicts (`src/engines/qc/parity-verdict.ts`)

`parity` used to exit 1 whenever a *total* comparison broke a limit. The hybrid testbed did so on every run since
Part 1, for reasons that were measured and explained (doc 09 §9.2.6: Three.js shadows only the key light and adds
unoccluded ambient, so its figures are brighter). An exit code that is always 1 hides a real regression. Each metric
of each comparison is now classified, with the limits (`PARITY_LIMITS`) unchanged:

| Category | Meaning | Exit code |
|---|---|---|
| pass | inside the limits | 0 |
| known | outside the limits, listed in `config/parity-known.json` with the value measured when it was explained, its cause and the document; no further outside than recorded + 3 % of the bound | 0 |
| resolved | inside the limits although a gap is listed: remove the record | 0 |
| regression | listed, but further outside than recorded (or outside on the other side of the range) | 1 |
| new | outside the limits and not listed: unexplained | 1 |

The *total* pair (Cycles procedural vs Three.js) decides the exit code, as before; renderer and material pairs are
classified and reported. `--strict` restores the old rule (exit 1 on any total failure). `--verdict=<run dir>`
classifies an existing report without rendering. A gap is added to the list only together with its explanation in
a document; the test suite checks that every listed document exists.

Earlier runs, classified again (no rendering):

```bash
npx tsx src/cli/parity.ts --verdict=output/testbed-hybrid-control/parity/20261206-064000
```

| Run | Total pair | Renderer pair | Verdict |
|---|---|---|---|
| hybrid `20261206-064000` | S02 luminance 1.281, head 2.170 known; S03 luminance 1.451 known | S02 1.436 / 2.078, S03 1.591 known | acceptable (exit 0); `--strict` exit 1 |
| hybrid `20261205-074034` | the same within 0.003 | the same | acceptable |
| material `20261205-050159` | all pass | S01 luminance 1.321 known | acceptable |

**Part 4 reruns** (after every Part 4 change; same commands and frames as the baselines). Classes: pass, known,
resolved, regression, new.

| Run | Shots | Total pair | Renderer pair | Class | Verdict |
|---|---|---|---|---|---|
| material `20261206-163626` | S01–S03, frame 30 | all pass | S01 luminance 1.307 known (recorded 1.321) | pass / known | acceptable (exit 0) |
| hybrid `20261206-161736` | S01–S03, frame 30 (default shot list, **not** the baseline's frames) | S01 1.961 new; S02 known; S03 1.365 known (frame 30) | S01 2.112 new | not comparable with the baseline | exit 1 |
| hybrid `20261206-165007` | S01:1 S02:1 S03:2.2 `--lighting` (the baseline's frames, plus S01) | S02 1.280 / head 2.168 known; S03 1.451 known (identical) | S02 1.435 / 2.080, S03 1.591 known | no regression, nothing resolved | exit 1 before, exit 0 after S01 was explained |

- The first hybrid rerun used the default shot list. It differs from the baseline: S03 at frame 30, not 66, and S01
  included. It was repeated with the baseline's frames instead of reading it against the baseline.
- **S01 is new coverage, not a regression.** No earlier hybrid run measured it. Its two figure-luminance failures were
  isolated with `--lighting`: without Three.js' unoccluded ambient the pair is 1.10 (inside the limit). The cause is
  the one already recorded for S02, documented in
  [doc 09 §9.2.6](character-visual/09-shared-identity-models.md#926-lighting-and-colour-causes-isolated-parity---lighting).
  The two values were then added to `config/parity-known.json`; the limits are unchanged.

## Cycles sampling and denoising (`src/cli/cycles-sampling.ts`)

One frame per shot rendered at several sample counts, with OpenImageDenoise and without, against a high-sample
reference of the same frame (grade and post dropped: the raw path-traced image). Fidelity is PSNR on Rec.709 luma,
RMSE and the mean-luminance ratio against the reference (`src/engines/qc/noise.ts`).

```bash
npx tsx src/cli/cycles-sampling.ts testbed-cinematic-reference S01 S05 --scale=0.25
```

Results: see [Sampling results](#sampling-results).

## Sampling results

Run `output/_bench/sampling/20261206-091901` (commit `0f6dd24`, 4 vCPU Xeon @ 2.1 GHz, no GPU, Blender 4.5.17,
Cycles CPU, profile `review`, frame 18, 270×480 = `--scale=0.25`). Reference: 256 samples, denoised (208–209 s per
frame). PSNR in dB against the reference, mean = mean-luminance ratio against the reference. Scene build 41–51 s per
process and peak RSS 1.30–1.43 GB in every setting.

| Setting | S01 frame s | S01 PSNR | S01 mean | S05 frame s | S05 PSNR | S05 mean |
|---|---|---|---|---|---|---|
| 4 spp, OIDN | 9.6 | 33.9 | 1.001 | 8.4 | 34.4 | 1.000 |
| 8 spp, OIDN | 13.2 | 35.8 | 1.002 | 12.0 | 36.6 | 1.001 |
| 16 spp, OIDN | 20.1 | 37.5 | 1.001 | 18.2 | 37.7 | 0.998 |
| 32 spp, OIDN | 31.9 | 38.8 | 1.000 | 30.8 | 39.5 | 0.999 |
| 64 spp, OIDN | 58.2 | 39.4 | 1.000 | 56.4 | 40.9 | 0.999 |
| 16 spp, raw | 17.6 | 27.1 | 0.985 | 17.4 | 25.3 | 0.950 |
| 64 spp, raw | 55.2 | 33.2 | 0.997 | 55.5 | 30.6 | 0.987 |

![S05: 4, 8, 16, 32, 64 spp denoised, 16 and 64 raw, reference](benchmarks/cycles-sampling-S05.jpg)

**What it shows.**
- OpenImageDenoise at 4–8 samples is closer to the reference than 64 raw samples, at a sixth to a quarter of the
  time. Without denoising the frames are visibly grainy and darker on average (raw 16 spp: −1.5 % on S01, −5 % on
  S05, where the smoke volume is noisiest).
- Beyond 16–32 samples the gain is small (≤ 1.9 dB for doubling twice) while the time doubles each step. The frame
  time is roughly linear in samples (≈ 0.8 s per sample at this size) plus about 6 s of fixed cost.
- The scene build (40–51 s, the procedural costume) is the same in every setting and dominates at low sample
  counts: for a single frame at 4 spp it is 80 % of the wall time (architecture audit finding 2).

**Limits of this measurement.** One still per shot at quarter resolution; PSNR is against a *denoised* reference,
which favours denoised settings somewhat; temporal stability (denoiser flicker between frames) is not measured, and
it is where low sample counts usually fail first. Before a production profile is lowered, the same comparison is
needed at delivery resolution on a moving sequence. No production profile was changed.
