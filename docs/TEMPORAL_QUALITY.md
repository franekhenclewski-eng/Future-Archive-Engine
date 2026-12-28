# Temporal quality: Cycles sampling and denoising on moving sequences (Part 4)

The brief (§2.3, §5) asks for the denoiser default to be chosen from sequences, not from still PSNR or SSIM. A
denoiser that scores well on one frame can still flicker, crawl or pump across frames. This file covers the
benchmark, its metrics and the recommendation that follows from them.

Related: [QUALITY_PROFILES.md](QUALITY_PROFILES.md), [BENCHMARKING.md](BENCHMARKING.md),
[PERFORMANCE.md](PERFORMANCE.md).

## Test sequences

`testbeds/testbed-temporal-reference`: three controlled shots. Each is rendered identically under every setting, with
the same scene build (build cache), frames and camera.

| Shot | What moves | Stresses |
|---|---|---|
| S01 | walking figure in the lab, slow dolly | character motion, moving shadows, glossy floor reflections, haze |
| S02 | steam and rims in the control centre, slow orbit | volumetric in-scattering, moving camera, metal reflections |
| S03 | material close-up, push-in at f/2 | depth of field, fine fabric and composite detail (texture crawl), small highlights, thin geometry |

## Method

`npx tsx src/cli/cycles-temporal.ts testbed-temporal-reference [--frames=6] [--scale=0.25] [--settings=…]`

- **Window.** Six consecutive frames from the middle of each shot. They render at 1/4 of the delivery size so that
  every setting and the reference fit in one session on 4 CPU cores.
- **Settings:**

  | Setting | Meaning |
  |---|---|
  | `4d`, `8d`, `16d`, `32d` | 4–32 samples, OpenImageDenoise, adaptive sampling off (exact count), fixed seed |
  | `16r` | 16 samples raw (no denoiser) |
  | `16d-anim` | 16 samples denoised with the animated seed (a new noise pattern every frame) |
  | `32d-prod` | the production profile's own sampling (32 samples, adaptive threshold 0.02, denoised) |

- **Reference.** 128 samples, denoised, animated seed, so its residual noise does not share the fixed pattern of the
  settings under test.
- **Frames.** The raw path-traced image, with grade and post dropped.

## Metrics (src/engines/qc/temporal.ts)

| Metric | What it catches | Lower is better |
|---|---|---|
| PSNR mean / min (dB) | per-frame still quality against the reference | no (higher is better) |
| temporal error | RMS of (ΔI − ΔR) over consecutive frames. Real motion cancels, flicker, crawl and popping remain. | yes |
| static flicker | RMS frame-to-frame change in the pixels where the reference is static (denoiser shimmer where nothing moves) | yes |
| mean drift | std. dev. of the per-frame mean-luma ratio against the reference (exposure pumping) | yes |
| 2nd difference | no-reference flicker index (the same index sequence QC uses on any render) | yes, compared within one shot |
| frame time, build time, peak RSS | cost | yes |

## Results (measured on this machine, run `output/_bench/temporal/20261206-120502`)

4 vCPU Xeon @ 2.1 GHz, no GPU, Blender 4.5.17. 270×480 (1/4 size), six frames per shot. Frame time is Cycles render
time per frame; the scene build (22–38 s) is shared through the build cache.

| Shot | Setting | Frame s | PSNR mean / min (dB) | Temporal error | Static flicker | Mean drift | 2nd diff |
|---|---|---|---|---|---|---|---|
| S01 walk | 128d reference | 93.99 | ref | | | | 21.93 |
| | 4d | 6.14 | 33.73 / 33.30 | 5.28 | 0.77 | 0.0002 | 21.69 |
| | 8d | 10.15 | 36.59 / 36.46 | 4.25 | 0.65 | 0.0007 | 21.77 |
| | 16d | 17.23 | 38.52 / 38.15 | 3.61 | 0.59 | 0.0004 | 21.92 |
| | 32d | 27.67 | 40.33 / 40.02 | 3.09 | 0.55 | 0.0004 | 21.83 |
| | 16r (raw) | 12.49 | 28.07 / 28.02 | 9.25 | 5.43 | 0.0003 | 26.28 |
| | 16d-anim | 14.98 | 38.54 / 38.39 | 3.91 | 0.89 | 0.0004 | 22.02 |
| | 32d-prod | 28.39 | 40.33 / 40.02 | 3.09 | 0.55 | 0.0004 | 21.83 |
| S02 steam orbit | 128d reference | 102.62 | ref | | | | 3.44 |
| | 4d | 5.72 | 34.99 / 34.81 | 2.23 | 0.31 | 0.0006 | 1.50 |
| | 8d | 8.75 | 36.60 / 36.50 | 2.21 | 0.27 | 0.0004 | 1.55 |
| | 16d | 17.47 | 38.68 / 38.23 | 2.17 | 0.24 | 0.0004 | 1.39 |
| | 32d | 29.47 | 39.99 / 39.63 | 2.13 | 0.21 | 0.0004 | 1.25 |
| | 16r (raw) | 14.72 | 20.08 / 20.07 | 3.17 | 1.17 | 0.0004 | 3.86 |
| | 16d-anim | 14.77 | 38.44 / 38.08 | 3.65 | 1.41 | 0.0008 | 5.30 |
| | 32d-prod | 26.84 | 39.99 / 39.63 | 2.13 | 0.21 | 0.0004 | 1.25 |
| S03 close-up push | 128d reference | 43.10 | ref | | | | 1.72 |
| | 4d | 2.14 | 42.07 / 41.95 | 1.32 | 0.62 | 0.0005 | 2.05 |
| | 8d | 3.66 | 44.93 / 44.50 | 1.13 | 0.58 | 0.0002 | 1.88 |
| | 16d | 6.32 | 47.24 / 46.85 | 1.04 | 0.53 | 0.0003 | 1.72 |
| | 32d | 11.30 | 49.07 / 48.74 | 0.94 | 0.50 | 0.0001 | 1.61 |
| | 16r (raw) | 5.44 | 28.15 / 28.06 | 6.22 | 5.20 | 0.0004 | 10.33 |
| | 16d-anim | 6.69 | 47.16 / 46.91 | 1.32 | 0.68 | 0.0006 | 2.31 |
| | 32d-prod | 12.31 | 49.07 / 48.74 | 0.94 | 0.50 | 0.0001 | 1.61 |

Peak memory of the Blender process (`report.json`): 1.45–1.59 GB for S01 and S02 and 0.76 GB for S03 with the denoiser; 0.08–0.16 GB less without it. Memory does not depend on the sample count.

Shot QC on the same lossless S01 frames ([SHOT_QC.md](SHOT_QC.md#calibration-and-evidence)): shimmer 1.10
(reference), 0.78 (4d), 1.02 (16d-anim), 0.93 (32d-prod), all under the limit. 16r gave 4.93, with fireflies and
grain also flagged.

**Blender 5.0.1 (Stage III Part VI, global stage 4).** M8 (`cycles-temporal`, run `20261220-085701`) measured S01
again on 5.0.1, frames 24–29 at 270×480 against the 128-sample reference with an animated seed. For 4d / 8d / 16d /
32d: temporal error 5.55 / 4.63 / 3.90 / 3.25, static flicker 1.05 / 0.95 / 0.82 / 0.72 (reference 0.59), PSNR 32.9 /
35.4 / 37.7 / 39.7 dB; 16r (raw) temporal error 9.79 and static flicker 5.66; 16d-anim flickers more on still pixels
than 16d (1.33 against 0.82). Frame time 5.7 / 8.0 / 15.4 / 26.9 s, the production sampling 24.1 s, the reference
108.6 s. Each denoised setting is 0.7–1.2 dB further from its reference than on 4.5.17 and a little less stable (the
still-pixel mask also differs: 29 % of the frame against 35 %); the recommendation below is unchanged (the denoiser and
the fixed seed stay). The figures and the sheet are in [production/RENDERERS.md](production/RENDERERS.md) §6.2; the table
above stays as measured on 4.5.17.

**New references (2026-12-28, run `20261228-135727`, commit b015340).** The laboratory has a new layout (its terminal stands
behind its keyboard) and the set of S03 takes the seed of S01, the first shot of its scene. S01 and S03 were rendered again on
Blender 5.0.1, the reference and the production sampling only (`--settings=32d-prod`):

| Shot | Setting | PSNR mean / min (dB) | Temporal error | Static flicker (reference) | Mean drift | 2nd diff (reference) |
|---|---|---|---|---|---|---|
| S01 walk | 32d-prod | 39.55 / 39.32 | 3.33 | 0.74 (0.58) | 0.0004 | 20.94 (21.15) |
| S03 close-up push | 32d-prod | 48.48 / 48.30 | 0.98 | 0.49 (0.47) | 0.0002 | 1.67 (1.79) |

S01 is where it was on 5.0.1 (39.66 dB, 3.25, 0.72), S03 0.6 dB below its value on 4.5.17 and as stable; the
recommendation does not change. The machine did other work at the same time, so the frame times of this run (31.8 and 13.2
s, the references 259 and 56 s) are no benchmark. The run is marked `dirty` for the history line of the run before it, not
for a change of code. S02 (the control centre) was not touched by the change and has not been measured on 5.0.1.
Sheet, reference on the left and 32d-prod on the right, first and last frame of each:
[temporal-reference-20261228.jpg](reference-scenes/temporal-reference-20261228.jpg).

### What the sequences show

1. **The denoiser is required.** 16 samples raw are 10–19 dB below 16 denoised. Their temporal error is 1.5–6×
   higher and their static flicker 5–10×. Raw sampling is not an option at any budget measured here.
2. **A fixed seed is temporally better than an animated seed.** At equal samples (16), PSNR is the same: within
   0.24 dB, and on S01 the animated seed is 0.02 dB higher. On the sequence the animated seed is worse in all three
   shots:

   | Shot | Temporal error, fixed → animated | Static flicker, fixed → animated |
   |---|---|---|
   | S01 | 3.61 → 3.91 | 0.59 → 0.89 |
   | S02 (steam) | 2.17 → 3.65 | 0.24 → 1.41 (5.9×) |
   | S03 | 1.04 → 1.32 | 0.53 → 0.68 |

   A still-frame metric would not have separated the two: this is the case the brief warned about. The reference
   itself uses the animated seed, so a fixed-seed setting gains nothing from sharing its noise.
3. **More samples help steadily, with diminishing returns.** From 16 to 32 samples, PSNR rises 1.3–1.8 dB and
   temporal error falls 2–14 %, at 1.6–1.8× the frame time. S02's temporal error is nearly flat from 4 to 32
   samples (2.23 → 2.13): the remaining error there is the volume's structure, not noise.
4. **Adaptive sampling at 0.02 changed nothing at 32 samples.** `32d-prod` (the production profile's sampling) is
   identical to fixed `32d` in every quality metric. Its frame time is within ±10 % (28.4 vs 27.7 s; 26.8 vs 29.5 s;
   12.3 vs 11.3 s). At this size and budget, no pixel converged early enough to matter.
5. **No exposure pumping.** Mean drift is ≤ 0.0008 for every denoised setting.

### Recommendation

- **No profile change.** The sequences confirm the current defaults rather than overturning them:
  - the denoiser is on in every profile;
  - the seed is fixed (`animatedSeed` off; `render_contract.py` sets `use_animated_seed` only when a profile asks);
  - production uses 32 samples.
- **Keep `animatedSeed` off for every tier.** Turning it on would be a measured regression (finding 2).
- **`high` (24 samples, adaptive 0.03)** sits between the measured 16d and 32d. It was not benchmarked itself, so
  its numbers are not claimed. By interpolation it is expected to lie between those rows; that is an inference,
  not a measurement.
- **Adaptive sampling** is kept as it is: it costs nothing measurable and may save time at full resolution. That
  saving is not demonstrated here.

### Limitations

- 1/4 resolution and six frames per shot. The denoiser sees four times fewer pixels than at delivery size, so
  full-size behaviour (usually better) is not measured.
- One machine and one run. The numbers are reproducible on this commit (the build cache fixes face order), not
  across Blender versions.
- The temporal error includes the reference's own residual noise (128 samples, animated seed). It is a floor shared
  by all settings, so comparisons between settings hold, but the absolute values are not "error to ground truth".
- Sequences were judged by these metrics, the difference videos and still rows. A person has not yet reviewed the
  MP4s in motion (`<run>/<shot>/<setting>.mp4`). Gate J (human review of internal Stage 1) was accepted on 2026-12-06
  ([ACCEPTANCE_GATE.md](ACCEPTANCE_GATE.md)). Its rendering work belongs to global stage 1; that record is not an
  acceptance of global stage 1.

## Three.js: the bloom input clamp (internal Stage 1 decision D3)

The one temporal defect measured on the Three.js side is the S02 helmet glint: an aliased sub-pixel highlight that
bloom amplifies into a pulsing halo and a frame-mean flicker. The approved remedy is opt-in and versioned:
`look.bloomClamp: "glint-clamp@1.0.0"` limits the luminance one pixel may feed into the bloom (ceiling 128, hue kept).
On S02 (54 frames) the frame-mean reversals fall from 7 to 0 and the glint's alternating energy from 493 to 2.4.
Other bright surfaces change by at most 2/255. No supersampling and no TAA were added; Cycles is unchanged.
Measurements and the ceiling sweep: [engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md#d3-bloom-input-clamp).
