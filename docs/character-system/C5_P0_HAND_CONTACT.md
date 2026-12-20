# C5: hands inside the clothes in P0 (root cause)

Internal Stage 2 Part V (global stage 3). Investigation of the P0 penetration defect recorded in Part IV
([VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md#fingers-inside-the-trouser-leg-p0), storyboard frame F01). The
sections up to [Q-B](#q-b-resolution-of-c5) record the cause and the measured candidate corrections, written before
any change. The owner then approved decision D1. [D1 applied](#d1-applied) records what changed and the results. The
C5 check and its limits were not changed at any point.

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

This is an **internal Stage 2 definition issue**, not a Stage III (global stage 4) dependency. No collision solver is
needed: the hand only has to start outside the thigh.

## Is there a safe internal Stage 2 correction?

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
- **P0 hand penetration:** root cause found (the pose definition). An internal Stage 2 correction exists and is
  measured. It needs the owner's approval (D1). If D1 is rejected, the defect becomes a documented limitation of the
  measurement pose. It would still fail C5 in P0 until Stage III body–garment contact deformation.
- **C5 failures outside P0** have other causes, not addressed here: e2e-03's right hand in `stand` (contrapposto),
  small shoulder and neck pokes on e2e-02 and e2e-03 (4–9 vertices, ≤ 5.8 mm), and inner layers through outer
  layers on e2e-02 (up to 36.8 mm in sit). See [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md).

## D1 applied

The owner approved D1. What changed:

- **P0 of generated characters.** `body_gen.reference_pose` is the old P0 with each upper arm turned out 6° (wrist
  away from the body).
  - Generator `mh-skeletal@1.5.0` and appearance 0.5.0. Every generated body and dressed result was rebuilt, with
    new request hashes.
  - The C10 references, the solve, the measurements and the dressed-view checks all use it.
- **Unchanged:**
  - the P0 of production identity assets (ARCHIVE 001–003 and `cast[].body` via `identity_asset.reference_pose`), so
    their measurements and Three.js rest poses are unchanged;
  - the C5 check, its poses and its limits;
  - the diagnostic `c5_hand_contact.py`, which still measures from the old P0 and its variants.
- **Skeletal measurements do not depend on the arm angle:** segment lengths, and the shoulder, hip, knee and ankle
  positions. Identity fingerprints and the benchmark (27/27) are unchanged. The geometry hash changes because it is
  taken in P0.

Results of the e2e re-run (`output/_characters/e2e-d1`), skin through garment in P0, against Part V. Values are
vertices / max depth in mm, with the body regions involved.

| Run | Part V (P0 v1) | D1 (P0 v2) | C5 | Step 6 checks |
| --- | --- | --- | --- | --- |
| e2e-01 (casualsuit02) | 24 / 11.6: forearms and wrists through the cuffs | 0 | **pass** (26 checks) | pass, 17/17 |
| e2e-01-field (same body and suit) | 24 / 11.6, as e2e-01 | 0 | **pass** (34 checks) | pass |
| e2e-01-helmet (worksuit01) | 6 / 11.9: upper-arm sleeve | 8 / 10.5: upper-arm sleeve (stand: 12 / 13.6) | fail | 11/17, unchanged |
| e2e-02 sportsuit01 | 1 / 2.2: neck | 3 / 3.6: neck, right upper arm | fail | 24/39 (was 23) |
| e2e-02 worksuit01 | 3 / 7.7: neck, upper arms | **10 / 18.1: upper arms** (stand: 12 / 21.0) | fail | |
| e2e-02 sportsuit01 under worksuit01 | fails | **passes** | | |
| e2e-03 casualsuit01 | 4 / 5.1: upper arms | 7 / 5.1: upper arms (stand: 8 / 5.8) | fail | 11/17, unchanged |

Reading the table:

- **The defect D1 was approved for is gone.** On e2e-01, hands, wrists and forearms no longer pass through the cuffs
  and trousers in P0, and C5 passes. The hand-in-garment measurements are in
  [the hand diagnostic on 1.5.0](#hand-diagnostic-on-generator-150).
- **On the other three runs, C5 still fails in P0.** It also fails in every other checked pose, for a different
  reason: skin of the upper arm through the sleeve of worksuit01 and casualsuit01. That is a body–garment contact
  defect of the skinned pose (S3-2), present in `stand` as well.
- **Turning the arms out makes that defect larger in P0.** It now approaches the `stand` values. On e2e-02, worksuit01
  goes from 3 to 10 vertices and from 7.7 to 18.1 mm. This is a cost of D1, measured and recorded here. It is not
  hidden by the framing and not offset by a limit.
- C10 is unchanged (e2e-01: stand 271 vs 265, walk 267 vs 265).

### Hand diagnostic on generator 1.5.0

`c5_hand_contact.py … 6` was run on the dressed files of the D1 re-run. It poses from the old P0, so its
"P0 + upper arms out 6 deg" row is the new P0. Values are vertices and p90 / max depth in mm.

| Character | Old P0: hand in garment | Old P0: hand in skin | New P0: hand in garment | New P0: hand in skin | New P0: forearm through cuff |
| --- | --- | --- | --- | --- | --- |
| e2e-01 | 738 (13.3 / 20.0) | 376 | 1 (24.9, one vertex at the wrist) | 0 | 0 (was 24) |
| e2e-02 | 54 (7.0 / 8.6) | 14 | 0 | 0 | 0 |
| e2e-03 | 2 867 (22.3 / 40.0) | 1 734 | 0 | 0 | 0 |

- Every pose the two runs share gives the same numbers as the Part V run on the 1.4.0 files. This includes bind,
  `stand`, the old P0 and its variants.
- So the bind-pose body and the fitted garments are unchanged by D1. Only the pose changed.
