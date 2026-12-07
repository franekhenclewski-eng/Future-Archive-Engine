# Visual review issues (Stage 2 Part IV)

The owner's review of the Part III sheets named six visual issues. Each was reproduced, its cause found and the
result classified before anything was changed:

- **fit**: the parts sit as intended;
- **acceptable overlap**: a small overlap that does not read on screen;
- **intentional compression**: cloth pressed by a body part, wanted, within a few millimetres;
- **unacceptable penetration**: one part visibly inside another;
- **failure**: a defect of the pipeline (material, staging, check).

Anything whose fix would change approved artistic content or identity was not changed; it is listed for the owner.

| Issue | Classification | Cause | Status |
| --- | --- | --- | --- |
| short02 reads as a grey, shiny cap (e2e-01, e2e-02) | failure (material) | Part III's card-hair material | fixed by the `hair-cards` preset |
| e2e-03's fringe covers an eye | fit; the occlusion is the asset's styling | bob01 is styled with a side-swept fringe | owner decision (O2/O4) |
| ponytail dark seams | failure (Three.js draw order) | sorted blending of crossing cards | fixed: cards alpha-tested |
| a heavy body reads broad, not heavy (e2e-02) | fit; a calibration question | `build` 0.85 gives BMI ≈ 28, waist/height 0.51 | owner decision (spec scale) |
| the sit pose floats (no seat) | failure (staging) | the benchmark rendered no seat | fixed: seat from the posed body |
| fingers inside the trouser leg (e2e-02) | unacceptable penetration (P0 only), hidden in the rendered views | the P0 arms against a broad hip and loose overalls; no body–garment collision | measured, not fixed: Stage 3 |

## short02: the grey cap

**Seen.** In the Part III e2e sheet the short02 hair of e2e-01 and e2e-02 reads as a light grey, shiny cap in the
studio portrait. The same hair in the appearance stage's own renders reads dark brown.

**Cause.** Part III built the card-hair material from the item table: an estimated roughness of 0.45 and Blender's
default specular (`Specular IOR Level` 0.5, F0 4 %). A card hair is many stacked alpha-cut layers. Each layer adds its
own specular lobe under the studio key, and the sum whitens the dark texture. The MakeHuman `.mhmat` gives only a
Phong `shininess` (0.96 for short02) and a specular colour of 0.05, which Part III did not use.

**Fix.** Part IV gives every surface a look-library preset. `hair-cards@1.0.0` has roughness 0.62 and specular
intensity 0.25 (level 0.125): "low, broad specular so stacked cards do not whiten".

**Evidence.** See "Isolation test" below.

## e2e-03: the fringe over the eye

**Seen.** In the e2e-03 portrait, bob01's fringe covers the right eye.

**Measured.**

- Before the layer resolve, 105 hair vertices were inside the head, up to 19.9 mm deep. The resolve moved 166
  vertices out by up to 20.9 mm. After it, 0 are inside.
- In the seven checked poses, 14–34 of 5203 hair vertices clip the body (under 1 %, within the hair gate).
- Scalp coverage is 0.982.

**Classification.** Fit. The fringe lies on the face, not in it. Covering the eye is how the asset is styled: bob01
is a side-swept bob. A different fringe means a different hair asset or a groomed variant. That is a hair
specification choice (O2) and a production appearance choice (O4), so it was not changed.

## Ponytail seams

**Seen.** ponytail01 showed dark seams along the tail in the Part III Three.js view.

**Cause.** Three.js drew the hair cards with sorted alpha blending. Crossing cards cannot be sorted per pixel, so a
card behind another was sometimes drawn after it: its dark, semi-transparent edge was blended over the card in front.

**Fix.** Card surfaces are alpha-tested (threshold 0.4), with alpha-to-coverage under MSAA, and written to the depth
buffer (`appearance-materials.ts`). No sorting is needed. What is lost is the soft card edge ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)).

**Asset note.** ponytail01 has 40 coincident vertices and 14.9 % of its UV area overlapping (readiness report). They
do not show in the renders; they are recorded for a future re-layout.

## e2e-02: heavy reads broad

**Measured.** Body volume from the closed mesh, mass at an assumed density of 1010 kg/m³:

| Body | Height | `build` | Volume | Mass (est.) | BMI (est.) | Waist | Waist / height |
| --- | --- | --- | --- | --- | --- | --- | --- |
| bench-03 average | 1.70 m | 0.50 | 0.0587 m³ | 59 kg | 20.5 | 0.711 m | 0.42 |
| e2e-01 standard | 1.75 m | 0.45 | 0.0644 m³ | 65 kg | 21.2 | 0.742 m | 0.42 |
| testbed security heavy | 1.84 m | 0.85 | 0.0882 m³ | 89 kg | 26.3 | 0.930 m | 0.51 |
| bench-04 heavy | 1.74 m | 0.90 | 0.0827 m³ | 84 kg | 27.6 | 0.969 m | 0.56 |
| e2e-02 tall heavy | 1.93 m | 0.85 | 0.1032 m³ | 104 kg | 28.0 | 0.980 m | 0.51 |

**Reading.** `build` 0.85–0.90 gives a BMI of 26–28 and a waist-to-height ratio of 0.51–0.56: overweight, not
obese. On a 1.93 m frame with `frame` 0.85 and `muscularity` 0.6, that reads as big and broad, which is what the
reviewer saw. The geometry does what the scale says; the scale is milder than the word "heavy".

**Classification.** Fit. The question is what `build` should mean (a calibrated BMI or waist scale, for instance).
That changes every body built from the spec, so it is an owner decision. The e2e-02 spec was not changed.

## The sit pose: no seat

**Cause.** The visual benchmark rendered the sit pose in an empty studio.

**Fix.** `staging.py` builds a seat from the posed body: a block under the back of the thighs, its top at their
lowest point (contact, no gap), no wider than the thighs so that it does not swallow the hands. The benchmark's sit
posture and the storyboard's sit frame use it. The pose is not changed to meet it. On e2e-01 the seat top is at
0.43 m.

## Fingers inside the trouser leg

**Seen.** The e2e-02 left-hand close-up (P0) shows the fingers against the trouser leg of the work suit.

**Measured.** `contactInside` counts visible skin, not covered by a garment, that is inside it (up to 4 cm). Hand
vertices (fingers, metacarpals, wrist) inside `male_worksuit01` on e2e-02, appearance 0.4.0:

| Pose | stand | walk | sit | reach | overhead | present (P0) |
| --- | --- | --- | --- | --- | --- | --- |
| hand vertices inside the work suit | 0 | 0 | 0 | 0 | 0 | 72 |

So the C10 poses are clear; only the presentation pose, with the arms hanging at the sides, puts the hands into the
cloth. e2e-02 has the broadest hips of the e2e set (0.41 m) and the work suit is the loosest garment.

The depth of that contact is recorded from appearance 0.4.1 on (`maxDepthMm`, `p90DepthMm`). For e2e-02 under 0.4.1,
`male_worksuit01`:

| Pose | skin vertices inside | of which hand | max depth | p90 depth |
| --- | --- | --- | --- | --- |
| stand | 3 (neck) | 0 | 14.6 mm | 14.1 mm |
| walk | 3 | 0 | 16.3 mm | 15.2 mm |
| sit | 3 | 0 | 14.5 mm | 14.0 mm |
| reach | 7 | 0 | 22.0 mm | 19.4 mm |
| overhead | 6 | 0 | 22.4 mm | 20.1 mm |
| present (P0) | 101 | 72 | 15.8 mm | 13.0 mm |

The depths are per garment and pose, over all regions, not per hand. In P0 the hands dominate the count.

**Seen in the renders.** In the dressed front view the fingers lie over the outer edge of the trouser legs. In the side
view the hand reads as resting against the leg. The side of the hand that is in the cloth faces the leg, so none of
the rendered views shows the cloth cutting through a finger. The benchmark's hand close-up is a different case: it is
taken from 60° off the front, and the hand only lies in front of the leg in perspective.

**Classification.** At 13–16 mm the hand is not pressing the cloth (a few millimetres); it is inside the trouser leg.
That is **unacceptable penetration**, limited to P0, and hidden in the views rendered here. A low front camera or
motion past the hip would show it. The C10 poses have no hand contact.

**Not fixed, on purpose.**

- Changing P0's arm angle changes the reference pose every measurement and identity uses.
- Pushing the cloth out around the hand is a pose-dependent garment deformation: body–garment collision is Stage 3.
- The thresholds were not touched, and the report keeps the number visible in every e2e run.
