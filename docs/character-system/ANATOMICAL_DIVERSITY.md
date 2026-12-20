# Anatomical diversity and generation coverage

Internal Stage 2 Part III (global stage 3). This document covers how far the anatomy system reaches and where it
stops, and checks that it stops clearly. Every parameter here already exists in the character specification and is
measured on the built body (C1). No parameter was added.

Tests: `tests/anatomical-diversity.test.ts` (coverage, boundaries, compatibility). Posture boundaries are in
`tests/character-posture.test.ts`.

## Supported parameters

| Parameter | Range | What it changes | Measured by |
|---|---|---|---|
| `height` | 1.4–2.1 m | stature | C1 (stature within 5 mm) |
| `skeletalForm` | 0–1 | pelvis, shoulder girdle, segment ratios (fae-anthro foundation, both ends calibrated) | C1 joint heights, widths |
| `frame` | 0–1 | shoulder width up to ±8%, pelvis width up to ∓6% | C1 widths |
| `build`, `muscularity` | 0–1 | girth and contour only, never lengths | girths recorded |
| `shape.*` (1.1.0) | ±2.5 SD | chest, waist, hips, V-shape | girths recorded, not solved |
| `variation.*` | ±2.5 SD | leg length (trunk to leg ratio), arm length, shoulder width, hip width, neck length, head size, hand size, foot size; finger length and thickness (1.1.0) | C1 per segment |
| `asymmetry` (1.1.0) | 0–1 | left/right limb, shoulder and face differences from the seed | C1 per side |
| `age` | 18–95 (surface from 25 to 90) | surface ageing (MakeHuman age blend); not the skeleton | C4 |

The spec's own bounds are enforced at parsing:

- the height range;
- ±2.5 SD on every variation;
- `schema 1.0.0` refusing 1.1.0 fields;
- the two posture fields disagreeing.

A value outside them never reaches the generator.

## Coverage, measured over the supported range

The sweep covers 960 configurations:

- stature 1.4, 1.6, 1.8 and 2.1 m;
- skeletal form 0, 0.5 and 1;
- frame 0 and 1;
- each variation at −2.5, −2, 0, +2 and +2.5 SD.

The measured range of each ratio, as a fraction of stature:

| Measure | Range covered | Plausible adult range (C1) |
|---|---|---|
| hip joint (leg share) | 0.489–0.571 | 0.48–0.60 |
| shoulder joint | 0.774–0.817 | 0.79–0.85 |
| knee | 0.273–0.313 | 0.26–0.345 |
| upper arm, forearm | 0.128–0.161, 0.119–0.170 | 0.13–0.20, 0.12–0.17 |
| hand | 0.092–0.134 | 0.09–0.135 |
| foot | 0.130–0.170 | 0.13–0.17 |
| head | 0.115–0.144 | 0.115–0.15 |
| shoulder half-width | 0.077–0.143 | 0.075–0.145 |
| hip half-width | 0.046–0.076 | 0.045–0.08 |
| shoulder ÷ hip width | 1.27–2.54 | — |
| reach (shoulder to fingertip) | 0.354–0.448 | 0.36–0.46 |
| crural, brachial index | 1.03–1.09, 0.92–1.07 | 0.9–1.2, 0.8–1.15 |

**What the ranges show.**

- The lengths reach the published adult ranges at both ends, so the supported bodies differ in proportion, not only
  in scale. Bodies at opposite corners differ by more than 5% of stature in leg share and by 1.5× in shoulder-to-hip
  ratio (tested).
- The shoulder joint at 0.774 is below the plausible 0.79 lower bound, but only in configurations already refused
  (see below).
- The crural and brachial indices move little: the foundation keeps segment ratios within a limb.

**Visual evidence.** Part II's six benchmark bodies and three controls:

- `benchmark/benchmark-bodies.jpg`;
- `benchmark/controls-hands-feet.jpg`;
- `benchmark/controls-heads.jpg`.

### Boundaries

| Case | Result |
|---|---|
| any single parameter at ±2.5 SD, at either stature end, either skeletal form, either frame (128 configurations) | all plausible (tested) |
| every combination of the eight variations at ±2.5 SD, at the four corners of stature × form × frame (4,096 configurations) | 256 refused, every one by `reach` (arm and hand both −2.5 SD on a short body); refused with the measure and the range named (tested) |
| height 2.3 m, a variation at 2.6 SD, 1.1.0 fields under schema 1.0.0, posture fields that disagree | refused at parsing (tested) |

A refused proportion is an error in `resolve()` and in `character generate`. The body is not built.

## Compatibility with clothing, grips and postures

### Clothing

The appearance stage fits the same CC0 garments to different bodies and measures them in six poses
([CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md)). Results on 2026-12-07, appearance 0.2.1:

| Body | Items | Result |
|---|---|---|
| bench-01 athletic tall | casual suit, shoes, bob | all 29 checks pass |
| bench-04 heavy | casual suit, shoes, short hair | all 29 checks pass |
| bench-02 petite slim | casual suit (female), shoes, ponytail | poke-through in skinned poses |
| bench-05 muscular female | elegant suit, shoes, afro | poke-through in stand and sit |
| bench-06 tall lean asymmetric | two layers, shoes, long hair | poke-through of the base layer in skinned poses |
| ctrl-face-broad-strong | two layers, shoes, braid | poke-through of both layers in skinned poses |
| bench-03 average | two layers, shoes, hair, hat | same |

**Fitting works on every body; skinned poses do not always.** Every check of the fitted state (bind pose) and of the
layer resolve passes on every body. The failures are all in skinned poses:

- skin poking through the garment;
- on bench-03 and bench-06, the inner layer showing through the outer worksuit (`under.*`).

Both come from linear blend skinning of garment and skin. No body was refused for its proportions. That is the
Stage III (global stage 4) dependency "pose-time interpenetration" ([STAGE2_PART3_ROADMAP.md](STAGE2_PART3_ROADMAP.md)).

### Grips

Each object's intents were solved with the hands of the smallest and largest supported bodies:

| Hand | Body | Result |
|---|---|---|
| 0.131 m | 1.4 m, form 0, hand −2.5 SD | 11 of 12 intents plausible. **rock-sample hold is infeasible:** "wrap over 60 mm is 0.46 hand lengths, outside 0.1–0.4" |
| 0.277 m | 2.1 m, form 1, hand +2.5 SD | 10 of 12 plausible. **trigger-scanner scan and hold are infeasible:** the palm penetrates the grip by 13.7 mm and the index tip cannot reach the trigger |

These are true limits of the objects, not faults. They are reported with the reason, and a production would get the
same refusal ([GRIP_VALIDATION.md](GRIP_VALIDATION.md)).

### Postures

Static posture checks ([POSTURE_SYSTEM.md](POSTURE_SYSTEM.md)):

| Body | Seats it can use with the feet on the floor | Raised hand reaches |
|---|---|---|
| 1.4 m | 0.15–0.52 m | 1.65 m |
| 2.1 m | 0.15–0.80 m | 2.55 m |

A 0.60 m seat is an error for the 1.4 m body (tested). No proportion is changed to make a posture fit.

## Unsupported, and how it fails

| Not supported | How it fails |
|---|---|
| stature outside 1.4–2.1 m; children | schema error |
| a variation beyond ±2.5 SD | schema error |
| combinations leaving the plausible adult ranges | C1 error naming the measure; body not built |
| skeleton change with age | not modelled: age is surface only (documented, no error) |
| limb differences, amputations, prostheses, scoliosis | not supported: the base mesh and rig have one topology and full limbs. Nothing in the spec can ask for them, so they cannot be generated silently |
| very high adiposity or muscularity beyond MakeHuman's targets | clamped by the target range (build 0.9 reads as stocky, Part II) |
| an object too large or too small for a hand | grasp infeasible, with the reason |
| a seat too high or too low, a ceiling too low | posture error, with the reason |
