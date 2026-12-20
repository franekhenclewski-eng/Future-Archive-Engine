# Visual review issues (internal Stage 2 Part IV, global stage 3)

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
| short02 reads as a grey, shiny cap (e2e-01, e2e-02) | failure (material) and an unset colour | stacked specular on card hair; the asset's own light ash-brown where the spec gives no hair colour | shine fixed by the `hair-cards` preset; e2e-01 now uses its spec colour; e2e-02's colour is an owner choice |
| e2e-03's fringe covers an eye | fit; the occlusion is the asset's styling | bob01 is styled with a side-swept fringe | owner decision (O2/O4) |
| ponytail dark seams | failure (Three.js draw order) | sorted blending of crossing cards | fixed: cards alpha-tested |
| a heavy body reads broad, not heavy (e2e-02) | fit; a calibration question | `build` 0.85 gives BMI ≈ 28, waist/height 0.51 | owner decision (spec scale) |
| the sit pose floats (no seat) | failure (staging) | the benchmark rendered no seat | fixed: seat from the posed body |
| fingers inside the trouser leg (P0; reported on e2e-02, worse on e2e-01) | **unacceptable penetration**, visible on e2e-01 | P0 aims each arm straight down into the space of a loose trouser leg; no body–garment collision | measured, **not fixed**: owner decision and global stage 4 |

## short02: the grey cap

**Seen.** In the Part III e2e sheet the short02 hair of e2e-01 and e2e-02 reads as a light grey, shiny cap in the
studio portrait.

**Two causes, measured apart.**

1. **Shine.** Part III built the card-hair material from the item table: an estimated roughness of 0.45 and
   Blender's default specular (`Specular IOR Level` 0.5, F0 4 %). A card hair is many stacked alpha-cut layers. Each
   layer adds its own specular lobe under the studio key, and the sum shows as white patches. The MakeHuman `.mhmat`
   gives only a Phong `shininess` (0.96 for short02) and a specular colour of 0.05, which Part III did not use.
2. **Colour.** Part III did not apply the spec's hair colour, so short02 kept its own texture: a light ash-brown
   (mean sRGB #4b3c31 over the opaque texels). Under the studio key and the AgX view transform that renders at about
   #8e7f71 and reads grey. Part IV applies the spec's hair colour by recolouring the texture by luminance
   ([MATERIAL_ARCHITECTURE.md](MATERIAL_ARCHITECTURE.md#parametric-colour)).

**Fix.**

- Every surface gets a look-library preset. `hair-cards@1.0.0` has roughness 0.62 and specular intensity 0.25 (level
  0.125): "low, broad specular so stacked cards do not whiten".
- e2e-01's spec sets the hair colour `#3b2a20`, which is now applied.
- e2e-02's spec sets no hair colour, so it still shows the asset's own colour. Choosing one is an appearance choice
  for the owner (O4); none was invented.

**Isolation test.** A copy of e2e-01's Part IV `dressed.blend` with only the card-hair material set back to the Part
III values (roughness 0.45, specular level 0.5), rendered by the same benchmark
(`output/_isolation/hair-part3-bench`). Hair region of the studio portrait, 8-bit sRGB:

| Build | mean RGB | 90th percentile luminance | pixels brighter than 170 |
| --- | --- | --- | --- |
| Part IV material, spec colour (e2e-01) | 123, 100, 87 | 139 | 5.2 % |
| Part III material, spec colour (isolation) | 132, 113, 103 | 183 | 12.5 % |
| Part IV material, no spec colour (e2e-02) | 142, 127, 113 | 165 | 7.9 % |

So the preset more than halves the white patches. Most of the "grey" in Part III, though, was the uncoloured
asset: e2e-02 with the new material is still lighter than e2e-01 with the old one. Before/after sheet:
[benchmark/part4-before-after.jpg](benchmark/part4-before-after.jpg).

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

## Fingers inside the trouser leg (P0)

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

**e2e-01 is worse, and it shows.** The same check on e2e-01 (`male_casualsuit02`, the jeans and shirt) finds 668
skin vertices inside the garment in P0, almost all of them fingers and metacarpals of both hands, against 2–4 in each
C10 pose. Its P0 sleeve cuffs also let 24 forearm and wrist vertices through (up to 11.6 mm, 6.3 % of the covered
skin against a 2 % limit): that is the C5 failure of e2e-01. The e2e-01 appearance was built before the depth was
reported. The recolour build of the same body and garments, with the same fitted geometry, gives it: in P0, 668
vertices, p90 13.7 mm, max 39.2 mm, which is at the 4 cm edge of the window the check looks in. In the dressed front view only thin
slivers of the hands remain outside the jeans; in the side view the back half of the hand is in the trouser leg; in
the storyboard's F01 the fingers of both hands disappear into the trouser legs.

**Cause.** P0 is the measurement pose: the Three.js rig's rest pose, each arm segment aimed straight down. On a body
whose hips are about as wide as its shoulders, the hand lands where a loose trouser leg is. Nothing moves the cloth
out of the way: garments are fitted in the bind pose and follow the skeleton, with no collision against the body's own
hands. The C10 `stand` pose (`arms_down` with the arms 5 % back and relaxed hands) clears the cloth: 3 skin vertices
inside on e2e-01.

**Classification.** At 13–16 mm (e2e-02) the hand is not pressing the cloth (a few millimetres); it is inside the
trouser leg. That is **unacceptable penetration** in P0. On e2e-02 it is hidden in the rendered views; on e2e-01 it is
visible in the dressed views and in storyboard frame F01, so **the P0 frames do not meet "no critical visual defects"**.

**Not fixed, on purpose.**

- Changing P0's arm angle changes the reference pose every measurement and identity uses.
- Showing dressed characters in another pose than P0 (for instance `stand`) would change what the dressed sheets
  and the storyboard's presentation frame show. That is the owner's choice, and it would not remove the P0 check.
- Pushing the cloth out around the hand is a pose-dependent garment deformation: body–garment collision is
  global stage 4.
- The thresholds were not touched, P0 stays among the checked poses, and the report keeps the numbers visible in
  every e2e run.

## Part V status

Part V found the cause of the P0 finding and re-checked the others. Nothing was changed on the owner's behalf.

| Issue | Part V status |
| --- | --- |
| short02 grey cap | shine fixed in Part IV; e2e-02's hair colour is still unset in its spec: decision D5 |
| e2e-03 fringe | unchanged: decision D6 |
| ponytail seams | fixed in Part IV; still alpha-tested in the Part V storyboard |
| heavy reads broad | unchanged: decision D6 (what `build` means) |
| sit pose without a seat | fixed in Part IV |
| fingers inside the trouser leg (P0) | **root cause found.** P0 aims every arm segment straight down, so the wrist is under the shoulder and the hand is in the thigh, under the skin as well as the cloth. 6° of upper-arm abduction clears it on all three e2e bodies, by measurement. It is not applied, because it changes the measurement pose: decision D1 ([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md)) |

The decisions are in [STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md#decisions).

## Status after the owner's decisions (D1–D8)

| Issue | Status |
| --- | --- |
| short02 grey cap, e2e-02 hair colour | the spec gives no colour, so the asset's light ash-brown stays. None was invented (D5); the owner can name one in the run's `colours.hair` |
| e2e-03 fringe | another cut: e2e-03 wears `short02`. Its colour is the asset's too, because e2e-03 has none in its spec (D5, D6) |
| heavy reads broad | measured (D6): `build` is a linear waist-to-height scale, independent of height. e2e-02's broad look comes from frame 0.85, `shape.waist` +1.2 SD and its height ([BUILD_CALIBRATION.md](BUILD_CALIBRATION.md)). No spec changed |
| fingers inside the trouser leg (P0) | **fixed by D1** (generator 1.5.0). Storyboard F01 shows the hands clear of the thighs in both renderers. The sleeve pokes at the upper arm (S3-2) remain and are slightly larger in P0 ([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md#d1-applied)) |

New overview: [benchmark/e2e-characters-d1.jpg](benchmark/e2e-characters-d1.jpg).

## Final Part V status

| Issue | Status |
| --- | --- |
| e2e-02 hair colour | development colour `#2a1d16` (dark brown). The final brief lets the agent choose colours for development characters (§8, §24.2); it is not an artistic approval |
| e2e-03 hair colour | development colour `#b5afa8` (grey, for age 74), on the same terms |
| ponytail crown | light gaps between hair cards under low-key light. An alpha-bleed fix was tried and rejected (no visible change); it is the asset's card layering (S3-8) |
| belt radio | clear in all seven poses since the belt sockets point 45° to the rear; the wrist device remains (S3-4) |
| new: skin at e2e-02's collar | a small patch of skin through the T-shirt collar in the head close-up, the measured sportsuit01 poke (S3-2) |

The per-character renders at seven distances and six lights are in
[STAGE2_VISUAL_QUALITY_REPORT.md](STAGE2_VISUAL_QUALITY_REPORT.md#results).
