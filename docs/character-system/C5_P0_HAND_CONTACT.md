# C5: hands inside the clothes in P0 (root cause)

Stage 2 Part V. Investigation of the P0 penetration defect recorded in Part IV
([VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md#fingers-inside-the-trouser-leg-p0), storyboard frame F01). **Nothing
in the generator, the appearance stage, P0, the C5 check or its limits was changed.** This document records the
cause, the measured effect of candidate corrections, and the decision the owner is asked to make.

Diagnostic: `src/engines/character/generation/blender/c5_hand_contact.py` (read-only; it measures a dressed
character and saves nothing):

```bash
/opt/blender-5.0.1-linux-x64/blender -b <appearance dir>/dressed.blend \
  --python src/engines/character/generation/blender/c5_hand_contact.py -- out.json 3 6 9
```

## What P0 is

P0 is `identity_asset.reference_pose(rig)`: every arm segment aimed straight down, (0, 0, −1), and the forearm
twisted so the palms face the thighs. It is the measurement pose: identity measurements, the C10 deformation
references and the Three.js rest-pose parity are taken in it. Part IV added P0 to the poses that the appearance stage
checks for skin poking through clothes, and C5 has failed on every run since.

## Measurements

For each pose, counted against the bind pose (vertices already under a cuff in bind are not counted). "Hand in
garment" = hand skin vertices inside a garment; "hand in skin" = hand skin vertices inside the trunk or leg skin;
"forearm through cuff" = forearm skin that a sleeve covers in bind and that is now outside it. Depth is the 90th
percentile and maximum, in mm. Wrist and shoulder: distance from the body's mid-plane, in m.

| Character (garments) | Pose | Hand in garment (p90 / max) | Hand in skin (p90) | Forearm through cuff (max) | Wrist / shoulder |
| --- | --- | --- | --- | --- | --- |
| e2e-01 (casualsuit02: jeans and long sleeves) | stand | 2 (25.8 / 27.2) | 0 | 0 | 0.253 / 0.193 |
| | **P0** | **738 (13.3 / 20.0)** | **376 (12.2)** | **24 (10.1)** | 0.194 / 0.194 |
| | P0 without the forearm twist | 1558 (33.2 / 39.9) | 1522 (28.9) | 22 (11.6) | 0.194 / 0.194 |
| | P0, upper arms out 3° | 2 (32.4 / 34.0) | 0 | 14 (13.2) | 0.220 / 0.194 |
| | P0, upper arms out 6° | 1 (24.9) | 0 | 0 | 0.247 / 0.194 |
| | P0, upper arms out 9° | 1 (17.7) | 0 | 0 | 0.274 / 0.194 |
| e2e-02 (sportsuit01 under worksuit01) | stand | 0 | 0 | 0 | 0.308 / 0.238 |
| | **P0** | **54 (7.0 / 8.6)** | **14 (5.8)** | 0 | 0.238 / 0.238 |
| | P0 without the forearm twist | 631 (22.8 / 33.1) | 500 (23.3) | 0 | 0.238 / 0.238 |
| | P0, upper arms out 3° / 6° / 9° | 0 / 0 / 0 | 0 | 0 | 0.269 / 0.300 / 0.331 |
| e2e-03 (casualsuit01, petite, age 74) | stand | **168 (5.9 / 9.1)** | 0 | 0 | 0.192 / 0.142 |
| | **P0** | **2867 (22.3 / 40.0)** | **1734 (19.1)** | 0 | 0.143 / 0.143 |
| | P0 without the forearm twist | 3113 (35.7 / 40.0) | 3160 (31.7) | 0 | 0.143 / 0.143 |
| | P0, upper arms out 3° | 191 (17.0 / 22.1) | 68 (8.6) | 0 | 0.166 / 0.143 |
| | P0, upper arms out 6° | 0 | 0 | 0 | 0.188 / 0.143 |
| | P0, upper arms out 9° | 0 | 0 | 0 | 0.210 / 0.143 |

e2e-02 and e2e-03 have no sleeve over the forearm in bind, so the cuff column is 0 by definition. The single e2e-01
vertex left at 6° and 9° (and the 2 in stand) is at the wrist, next to the cuff.

Further checks on e2e-01, with the earlier scratch version of the same measurement:

- **Garment weights are not the cause.** Garments take the nearest skin's weights, truncated to 4 influences
  (`appearance_gen.top4`). With every influence kept, P0 gives the same result (737 hand vertices in the garment, 376
  in the skin, 24 forearm vertices through the cuff, 10.2 mm).
- **The fit is not loose.** The gap between the jeans and the thigh at hand height is 6.7 mm (median) and 13.6 mm
  (90th percentile): a normal fit.
- **Skinning mode is not the cause.** The hand goes into the thigh's own skin, before any garment is involved.

## Root cause

**P0's definition puts the hands inside the thighs.** With every arm segment vertical, the wrist is exactly under
the shoulder (wrist and shoulder at the same distance from the mid-plane in the table). The hand then hangs where the
outer thigh is. That is why "hand in skin" is non-zero in P0: the hand is inside the body itself, so every garment
over the thigh is pierced, however it is fitted.

The depth follows the build: shallow on e2e-02 (broad shoulders, 7 mm), deepest on e2e-03 (narrow shoulders, wide hips
for the shoulder width, 22 mm at p90). On e2e-01 the long sleeve is also pushed by the forearm against the hip, and the
forearm comes through the cuff.

The forearm twist reduces the problem (the palm faces the thigh, so the flat of the hand is closer to parallel with
it). Without it, the penetration doubles.

This is a **Stage 2 definition issue**, not a Stage 3 dependency. No collision solver is needed: the hand only has to
start outside the thigh.

## Is there a safe Stage 2 correction?

Yes, technically: **turn the upper arms out by about 6° in P0.** On all three characters that clears the hand
penetration (0, 0 and 1 vertex at the wrist) and the e2e-01 cuff. 3° is not enough (e2e-01 cuff, e2e-03 hands).

It is **not applied**, because it changes the authoritative measurement pose:

- every identity's P0 measurements (`src/engines/character/measurements.json` and the identity assets);
- the C10 deformation references, which are measured from P0;
- the Three.js rest pose: P0 is the rig's rest pose in the GLB, so the identity GLBs and their parity measurements
  are re-baselined;
- the meaning of C5 for P0 (the check would pass because the pose changed, not because the clothing changed).

The brief requires approval for a change to the P0 definition and to a gate's meaning. It is decision **D1** in
[STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md#decisions).

## Presentation pose (Q-A)

A presentation pose is a different pose for pictures, while P0 stays the measurement pose. The storyboard already
chooses its pose per frame in configuration, so nothing is substituted silently. Findings:

- `stand` (arms down with 0.05 backward lean, relaxed hands, contrapposto) is clean on e2e-01 and e2e-02.
- **`stand` is not clean on e2e-03:** 168 hand vertices of the right hand are inside the garment (p90 5.9 mm). The
  appearance stage records the same (149 vertices, max 8.7 mm). Contrapposto shifts the hip towards the right hand,
  and the petite body has little room. So `stand` is not a universal presentation pose either.
- A presentation pose would therefore hide the P0 defect in pictures without fixing it, and would show the same
  defect on some bodies. **Recommendation:** do not introduce a separate presentation pose to work around C5. Keep F01
  as P0 so the defect stays visible, and decide on D1. A storyboard frame may use `stand` where the story asks for
  it, as F07 does.

## Q-B: resolution of C5

- **C5 remains failing.** Nothing was reclassified, the check and its limits are unchanged, and P0 is still checked.
- **P0 hand penetration:** root cause found (the pose definition). A Stage 2 correction exists and is measured. It
  needs the owner's approval (D1). If D1 is rejected, the defect becomes a documented limitation of the measurement
  pose. It would still fail C5 in P0 until Stage 3 body–garment contact deformation.
- **C5 failures outside P0** have other causes, not addressed here: e2e-03's right hand in `stand` (contrapposto),
  small shoulder and neck pokes on e2e-02 and e2e-03 (4–9 vertices, ≤ 5.8 mm), and inner layers through outer
  layers on e2e-02 (up to 36.8 mm in sit). See [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md).
