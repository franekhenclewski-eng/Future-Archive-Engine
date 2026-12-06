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

## Results

*The run on this machine is in progress; the measured table and the recommendation are added when it finishes.
No profile setting changes before then.*
