# Internal Stage 2 quality gate status (C1–C15)

Final Part V (end of internal Stage 2, global stage 3). This is the status of the Character Visual Acceptance Gate
(`src/engines/character/system/gate.ts`, [VISUAL_QUALITY.md](VISUAL_QUALITY.md)) on the e2e characters, reassessed at
the end of internal Stage 2. **No limit, check or pose was changed to reach these results**, and none of them has been
accepted on the owner's behalf.

The runs:

- e2e-01 (standard), with its variants e2e-01-field (equipment) and e2e-01-helmet (work suit and helmet);
- e2e-02 (tall, heavy, two garment layers);
- e2e-03 (petite, age 74, stooped).

Generator `mh-skeletal@1.5.0`, appearance 0.5.0: decision D1 applied, P0 of generated characters with the upper arms
turned out 6°. The Part V re-run and the D1 re-run are in
[END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md#part-v-re-run).

Final Part V runs: [STAGE2_E2E_VALIDATION.md](STAGE2_E2E_VALIDATION.md). The visual-quality reports per character are
in [STAGE2_VISUAL_QUALITY_REPORT.md](STAGE2_VISUAL_QUALITY_REPORT.md).

The §23 statuses:

- **technical pass**: measured on built geometry, inside the unchanged limits;
- **technical fail**: measured, outside the limits;
- **not measured**: there is no method on built geometry yet; this is not a pass;
- **needs review**: a person judges from the sheets;
- **awaiting user acceptance**: only the owner can close it;
- **deferred to Stage III**: the fix is a listed Stage III (global stage 4) dependency.

## Summary

| | e2e-01 | e2e-01-field | e2e-01-helmet | e2e-02 | e2e-03 | Final Part V status |
| --- | --- | --- | --- | --- | --- | --- |
| C1 proportions | pass | pass | pass | pass | pass | **technical pass** |
| C2 anatomical plausibility | n/m | n/m | n/m | n/m | n/m | **not measured** |
| C3 silhouette | n/m | n/m | n/m | n/m | n/m | **not measured** |
| C4 geometry integrity | pass | pass | pass | pass | pass | **technical pass** |
| C5 clothing fit | **pass** | **pass** | fail | fail | fail | **technical fail** (2 of 5 pass), deferred to Stage III |
| C6 equipment placement | n/m | n/m | n/m | n/m | n/m | **not measured** in the gate; the e2e step measures it |
| C7 material quality | review | review | review | review | review | **needs review**, awaiting user acceptance |
| C8 hands and feet | n/m | n/m | n/m | n/m | n/m | **not measured** |
| C9 hand–prop contact | n/m | n/m | n/m | n/m | n/m | **not measured** |
| C10 pose compatibility | fail 18/24 | fail 18/24 | fail 18/24 | fail 20/24 | fail 18/24 | **technical fail**, deferred to Stage III |
| C11 close-up quality | review | review | review | review | review | **needs review**, awaiting user acceptance |
| C12 lighting compatibility | n/m | n/m | n/m | n/m | n/m | **not measured** |
| C13 renderer consistency | n/m | n/m | n/m | n/m | n/m | **not measured** |
| C14 temporal consistency | n/m | n/m | n/m | n/m | n/m | **deferred to Stage III** |
| C15 human review | review | review | review | review | review | **awaiting user acceptance** |

No character reaches `ready-for-review`: C10 fails on all of them, and C5 on three. This is the same as in the D1
re-run.

## Audit (§23)

The table gives, per criterion:

- the regression coverage: tests that fail if the gate logic or the measurement changes, and the runs that re-measure
  it;
- the known limitations;
- whether it is needed to close internal Stage 2;
- its Stage III dependency ([STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md));
- whether it waits on the owner.

| | Measurement (final Part V) | Regression coverage | Known limitations | Internal Stage 2 closure | Stage III | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | 41/41 checks on the built skeleton, every run | `body-generation`, `visual-quality`, `character-system` tests; e2e step 3 | adult ranges only | required: met | — | no |
| C2 | none | none | no method (joint limits, mass, surface anatomy) | not required: documented gap | method | no |
| C3 | renderer IoU only | none | distinctness within a cast not built | not required: documented gap | method | no |
| C4 | 13/13 bind checks, every run, age 74 included | `visual-quality`, `character-artifacts` tests; e2e step 3 | bind pose only | required: met | — | no |
| C5 | passes on e2e-01 and -field. Upper-arm sleeve and collar pokes (4–12 vertices, up to 21.0 mm) and inner layer through outer (124 vertices, 36.8 mm in sit, e2e-02) on the other three | `character-e2e` test; C5 step of every e2e run; `c5_sleeve_contact.py`; quality `clothing.*` checks | the cause is the garment's own sheets in a hanging arm, not the weights ([C5_SLEEVE_CONTACT.md](C5_SLEEVE_CONTACT.md)) | measured and reported honestly: met; passing is not | S3-2, S3-3 | definition change proposed, not made |
| C6 | gate: none. e2e step 7: belt radio clear in all 7 poses (was 21.7 mm in); wrist device 1 vertex, 3.14 mm in `present`; helmet shell ≥ 12.0 mm, visor 20.6 mm from the face | `character-system` test (gate logic); `appearance-equipment` test; e2e step 7; quality `equipment.*` checks | rigid parts on sockets do not follow the skin | not required: documented gap | S3-4 | no |
| C7 | presets resolve; quality sheets at 7 distances × 6 lights | `visual-quality` test (image checks); review sheets | judged by a person | needs the review package: met | — | yes |
| C8 | hand and foot lengths only; quality `hands.contact` | `visual-quality` test | finger ranges and foot contact on renders not measured | not required: documented gap | method | no |
| C9 | grasp engine grips wired in; contact with capsule hands | `character-system` test (C9 wiring) | not on the built hand mesh | not required: documented gap | S3-6 | no |
| C10 | 18/24 or 20/24 poses within the self-intersection reference | `character-e2e`, `character-artifacts`, `universal-generation` tests; e2e step 3 | proportioning moves skin away from the weights | measured and reported honestly: met; passing is not | S3-1 | no |
| C11 | head close-ups at 85 mm under 6 lights; `eyes.visible`, skin checks | `visual-quality` test; review sheets | judged by a person | needs the review package: met | — | yes |
| C12 | none; quality runs use 6 lights, not the internal Stage 1 (global stage 1) reference scenes | `character-system` test (status not-measured) | not run in a production light rig | not required: documented gap | first integration step | no |
| C13 | dressed silhouette IoU 0.994–0.999; storyboard in both renderers | `character-system` test; dressed comparison | parity suite not run on generated characters | not required: documented gap | parity suite | no |
| C14 | none | none | needs animation | not required | S3-5 | no |
| C15 | none | `character-system` test (needs-review) | only the owner can record it | owner decision | — | **yes, not accepted for the owner** |

## Per criterion

### C1: overall human proportions — pass

- **Evidence.** 41 measured checks on the built skeleton within tolerance for every run, including `ankleHeight`,
  which Part IV added. Every anthropometric ratio and index is inside the adult ranges.
- **Open.** Nothing.

### C2: anatomical plausibility — not measured

- **Evidence.** The proportions are plausible (C1). Joint limits, mass distribution and surface anatomy have no
  measurement on built geometry yet.
- **Open.** A method is needed. Without one, C2 stays not measured; it is not a pass.

### C3: silhouette — not measured

- **Evidence.** Silhouettes are compared between renderers (IoU, below). The criterion's own measure, distinctness
  against the other characters of a cast, is not built.

### C4: geometry integrity — pass

- **Evidence.** Bind-pose checks pass on every run (e2e-03, age 74 with a small head: 13/13, 0 new eye–lid contact
  pairs). The Part IV fix was made at the cause (negative MakeHuman weights, float32 rounding), and the limit was
  not changed.

### C5: clothing structure and fit — fail

- **P0 hands: fixed by D1.**
  - Before: the hands were inside the thighs and the clothes over them (e2e-01: 738 hand vertices in the garment,
    p90 13.3 mm, plus 24 forearm vertices through the cuffs; e2e-03: 2 867, p90 22.3 mm).
  - Root cause: P0's definition put the wrist under the shoulder ([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md)).
  - The owner approved D1: generator 1.5.0 turns the upper arms out 6° in the P0 of generated characters. C5 now
    passes on e2e-01 and e2e-01-field, where the cuffs were the only P0 failure.
- **C5 still fails on e2e-01-helmet, e2e-02 and e2e-03, in P0 as in every other pose.** The cause there was never the
  hands. It is skin of the upper arm through the sleeve of worksuit01 and casualsuit01.
  - The Part V forecast ("C5 in P0 passes on e2e-01 to e2e-03") was wrong for these three runs. It was based on the
    hand diagnostic alone.
  - D1 makes the sleeve poke in P0 larger, close to its `stand` value. On e2e-02, worksuit01 goes from 3 to 10
    vertices and from 7.7 to 18.1 mm; `stand` is 12 vertices, 21.0 mm.
  - [C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md#d1-applied) has the table.
- **Other poses (e2e-01-helmet, e2e-02, e2e-03).**
  - Skin pokes at the upper arm and neck: 4–12 vertices, up to 21 mm (worksuit01 on e2e-02).
  - Inner layer through the outer layer on e2e-02: up to 36.8 mm in sit.
  - e2e-03's right hand into the garment hip in `stand`.
  - These are Stage III contact work ([STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md) S3-2, S3-3).
- **Unchanged.** P0 is still checked, and the limits (2 % of covered skin, the depth bands) are unchanged.

### C6: equipment placement — not measured

- **Gate.** The gate's method (distance from the attachment to the body surface) is not wired.
- **The e2e equipment step measures placement directly:**
  - helmet: the shell clears the head and hair by at least 12.0 mm, and the visor is 20.6 mm in front of the face;
  - field variant, before the final Part V socket change: the belt radio went up to 21.7 mm into the suit in bent
    poses;
  - field variant, final Part V: the belt sockets point 45° to the rear, and the radio is clear in all seven poses
    ([EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md#part-v-belt-sockets)). The wrist device remains, 1 vertex
    3.14 mm into the suit in `present` (Stage III, S3-4).

### C7: material quality — needs review

- **Evidence.** Every material reference resolves to a versioned preset. Quality is judged on the review sheets.

### C8: hands and feet — not measured

- **Evidence.** Hand and foot lengths are recorded (e2e-01: hand 0.2015 m, foot 0.2639 m). Finger joint ranges and
  foot contact on renders are not measured.

### C9: hand–prop contact and grip — not measured

- **Part V wiring fix.** The gate showed "no holds requested" although the e2e runs solve grips with the grasp
  engine. The gate now takes those grips:
  - an implausible grip fails C9;
  - plausible grips are listed with their drawn contact evidence;
  - tested in `tests/character-system.test.ts`.
- **Status.** It stays not measured: contact is measured with capsule hands, not on the built hand mesh.

### C10: pose compatibility — fail (deferred to Stage III)

- **Evidence.** A few more self-intersections than the reference has in every pose, and edge stretch on the heavy
  body (C10 lines in each e2e report).
- **Cause.** Proportioning moves the skin away from what the weights were made for. Pose-space correctives are Stage III
  (S3-1). The measurement and its limits are unchanged.

### C11: close-up quality — needs review

- **Status.** Not accepted. The review sheets are listed in [STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md#visual-review-package).

### C12: lighting compatibility — not measured

- **Status.** Internal Stage 1 lighting is accepted, so this is no longer blocked. The internal Stage 1 reference scenes
  have not been run with a generated character.
- **Why not run.** Doing it means placing a generated character in a reference scene with a production light rig. That
  is the integration Stage III starts with, and it needs the presentation decisions first (D1, D2).

### C13: renderer consistency — not measured

- **Status.** The criterion's method (the internal Stage 1 parity suite) has not been run on generated characters.
- **What is measured.** The dressed-appearance comparison draws each dressed character in both renderers: silhouette
  IoU 0.994–0.999 in every view ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)). The e2e Three.js step checks the
  generated body's GLB: geometry, rig, skinning, shape keys, clips, material.
- **Measured differences.**
  - Skinning: centimetres in bent poses ([SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md#part-v-evaluation-what-dual-quaternions-in-threejs-would-leave-over), decision D3).
  - Subsurface, hair-card edges and visor reflections: [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md).

### C14: temporal consistency — deferred

- **Status.** Needs animated renders. Internal Stage 2 builds still poses (S3-5).

### C15: human visual review — needs review

- **Status.** Not accepted. A person records an approval per fingerprint (O1).

## What would change the summary

| Change | Effect |
| --- | --- |
| D1 (applied) | C5 passes on e2e-01 and e2e-01-field. The upper-arm sleeve pokes keep it failing on the other three |
| S3-1, S3-2, S3-3 done | C10 and the rest of C5 can pass without a limit change |
| Owner review | C7, C11 and C15 move from needs review to pass or fail |
