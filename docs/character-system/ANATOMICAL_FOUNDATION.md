# Anatomical foundation

The foundation is the table that turns a character's body parameters into target proportions. Code:
`src/engines/character/system/anthropometry.ts`. It is versioned (`fae-anthro@x.y.z`). A spec gets the foundation
of its generator version (`foundationFor`), so a new table never changes an existing spec.

## What it describes

Joint-centre proportions of an adult standing in **P0** (the reference pose: straight, arms hanging, palms in, feet
parallel), as fractions of stature:
- the heights of eye, shoulder, hip, knee and ankle;
- the segment lengths (upper arm, forearm, hand, thigh, shin);
- the half widths of shoulders and hips;
- head height and foot length.

Each value has two ends: skeletal form 0 (typically female) and 1 (typically male). A body interpolates between
them by `skeletalForm`. Variation parameters move single segments in SD units (coefficients `VARIATION_CV`, e.g.
arm length 3.5 % of the mean per SD, leg length 2 %).

These are skeletal proportions, not medical claims. Skeletal form is a continuous proportion axis, independent of
age, build and muscularity. It does not encode gender identity.

## Versions

| Version | Calibrated on | Used by | Notes |
|---|---|---|---|
| `fae-anthro@1.0.0` | the three Part I identity assets (`researcher-hb04`, `operator-ops11`, `security-sec02`) as built for production, **in boots** | every spec with generator 1.0.x (all Part I specs) | joint heights ~0.02·H too high for a bare body (the boot sole). Found in Part II when the generator measured real bodies; kept unchanged for the specs that pinned it |
| `fae-anthro@1.1.0` | the same three bodies **barefoot**, measured by `calibrate_foundation.py` in P0 (`foundation-calibration.json`) | generator ≥ 1.1.0 (all Part II specs) | ratios of the standing stature in P0, which is what the generator measures and controls. Head height and foot length unchanged |

How 1.1.0 was made: `calibrate_foundation.py` builds each body from the pinned CC0 assets without clothing or
footwear. It poses the body in P0, grounds it, and measures joint centres with the same functions the generator
uses. Form 0 comes from `researcher-hb04` and form 1 from `operator-ops11`. `security-sec02` checks form 1.

The test `tests/body-generation.test.ts` rebuilds both calibration bodies' proportions from the 1.1.0 table and
compares them with the measured values: all within 1.5 mm.

## Plausible ranges

`PLAUSIBLE` holds adult ranges for every ratio and index:
- the joint heights;
- reach (shoulder to fingertip);
- the crural index (shin/thigh), the brachial index (forearm/upper arm) and the intermembral index;
- the shoulder/hip ratio.

They are deliberately wide (they catch impossible bodies, not unusual ones). `plausibleFor(version)` gives the ranges
for a foundation. 1.1.0 moves only what its measurement moved:
- the joint-height ranges shift down by 0.02 (the boot sole) and the neck range shifts up by 0.02;
- the lower reach bound follows the re-measured form-0 arm (−0.0023·H). Without it, a −2.5 SD arm of the shortest
  form and frame (reach 0.3585) would be flagged, although 1.0.0 accepted the same SD. This was found by the test
  that sweeps ±2.5 SD on every axis.

The upper bounds and all other ranges are unchanged.

## Measuring a built body

The generator measures what it built ([ANATOMICAL_VALIDATION.md](ANATOMICAL_VALIDATION.md)):
- stature is the mesh height in P0;
- eye height is at the `eye.L` bone head;
- joint centres are bone heads of the posed rig;
- foot length is the extent of the foot skin;
- girths are convex-hull perimeters of horizontal sections at chest, waist and hips.

## Limits

- Three calibration bodies; both ends of the form axis come from one body each. A larger calibration set would make
  the ends statistics rather than examples. This needs more identity bodies, not new downloads.
- Age does not change the skeleton (posture and surface ageing are future work, [PART2_KNOWN_LIMITATIONS.md](PART2_KNOWN_LIMITATIONS.md)).
