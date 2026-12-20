# What `build` means, measured (decision D6)

Internal Stage 2 (global stage 3). The visual review found that "heavy" reads broad
([VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md)). The owner approved the recommendation in D6:

> calibrate `build` against BMI or waist-to-height, as a new spec version.

This page records the calibration and why it led to **no new spec version**.

## Method

`src/engines/character/generation/blender/body_volume.py` (read-only) measures generated bodies:

- **volume:** the closed skin mesh in the bind pose (no boundary edges on any body);
- **mass:** volume × 1010 kg/m³. This is an assumed whole-body density; ratios between builds do not depend on it.
- **BMI:** mass / height²;
- **waist-to-height:** the waist girth from the generator's own measurement record, divided by height.

```bash
/opt/blender-5.0.1-linux-x64/blender -b --python src/engines/character/generation/blender/body_volume.py -- out.json <body-dir> …
```

The bodies were built with `character.ts generate --no-views` from e2e-01's spec (generator `mh-skeletal@1.5.0`)
with one parameter changed at a time.

- **Reference values:** height 1.75 m, muscularity 0.5, frame 0.5, skeletal form 0.7, age 34.
- **Spec schema:** 1.1.0, so `build` is the generator's weight value.

## Results

`build` at the reference values:

| build | BMI | waist-to-height |
| --- | --- | --- |
| 0 | 19.17 | 0.396 |
| 0.25 | 20.30 | 0.412 |
| 0.5 | 21.47 | 0.427 |
| 0.75 | 22.54 | 0.453 |
| 1 | 23.64 | 0.474 |

One parameter changed at a time, at build 0.5:

| Change | BMI | waist-to-height |
| --- | --- | --- |
| none (reference, 1.75 m) | 21.47 | 0.427 |
| height 1.55 m | 19.02 | 0.427 |
| height 1.93 m | 23.68 | 0.427 |
| height 1.93 m, build 1 | 26.07 | 0.474 |
| muscularity 0.2 | 22.74 | 0.467 |
| muscularity 0.8 | 20.87 | 0.417 |
| frame 0.85 | 21.53 | 0.427 |
| skeletal form 1.0 | 22.08 | 0.439 |
| e2e-02's spec with build 0.5 (1.93 m, muscularity 0.6, frame 0.85, skeletal form 1, `shape.waist` +1.2 SD) | 25.18 | 0.472 |
| e2e-02 as specified (build 0.85) | 27.99 | 0.508 |

## What it shows

- **`build` is already linear** in both BMI and waist-to-height. The straight line through the ends is within
  0.15 BMI and 0.01 waist-to-height of every point.
- **The generator scales a body with its height.**
  - Waist-to-height does not change with height: 0.427 at 1.55, 1.75 and 1.93 m.
  - BMI is proportional to height: BMI / height = 12.27 at all three.
  - So at the same build, a tall body has a higher BMI than a short one.
- **Other parameters move both measures.**
  - Low muscularity adds waist: at 0.2, waist-to-height is 0.467 against 0.427.
  - A more male skeletal form adds a little.
  - `shape.waist` adds directly.
  - Frame changes the shoulders and pelvis, not the waist or volume.
- **Why e2e-02 "reads broad".** e2e-02 combines build 0.85 with height 1.93 m, `shape.waist` +1.2 SD, frame 0.85
  (broad shoulders) and a male skeletal form. That gives a waist-to-height of 0.508 and a BMI of 28.0. Build alone,
  at the reference values, would give 0.461 and 23.0. The broad look comes from frame and the waist shape together
  with height, not from the meaning of `build`.

## Decision taken

No spec schema 1.2.0 and no remapping of `build`:

- **Calibrating against waist-to-height** would be the identity mapping. Build already is a linear waist-to-height
  scale, and it is independent of height.
- **Calibrating against BMI** would make `build` depend on height. To reach equal BMI, tall bodies would need to be
  leaner than short ones at the same build, which is the opposite of what the parameter is meant to say.
- **A new spec version that changes nothing** would only add a version to maintain.

What was added instead:

- the measured table as data, `BUILD_CALIBRATION` in `src/engines/character/system/generation.ts`;
- `buildMeasures(build, height)`, the expected BMI and waist-to-height at the reference values, for writing specs;
- tests in `tests/build-calibration.test.ts`. They check linearity and the height scaling, and that the generator
  request is unchanged.

## Guidance for specs

Values at the reference values, from the table above:

| Intended look | build | waist-to-height |
| --- | --- | --- |
| lean | about 0–0.25 | 0.40–0.41 |
| average | about 0.5 | 0.43 |
| heavy | 1 | 0.47 |

- For a heavier look, add `shape.waist`, or lower the muscularity.
- For a less broad look, keep frame near 0.5.
- The generator's highest build reaches a waist-to-height of 0.47 at average muscle. A clinically heavy body (0.55
  and above) needs `shape.waist` or low muscularity as well. This is a limit of the asset's weight range.
- Re-measure the calibration when the generator version changes: `BUILD_CALIBRATION.generator` is tested against it.
