# Stage 2 quality gate status (C1–C15)

Stage 2 Part V. This is the status of the Character Visual Acceptance Gate (`src/engines/character/system/gate.ts`,
[VISUAL_QUALITY.md](VISUAL_QUALITY.md)) on the e2e characters, reassessed at the end of Stage 2. **No limit, check or
pose was changed to reach these results**, and none of them has been accepted on the owner's behalf.

The runs:

- e2e-01 (standard), with its variants e2e-01-field (equipment) and e2e-01-helmet (work suit and helmet);
- e2e-02 (tall, heavy, two garment layers);
- e2e-03 (petite, age 74, stooped).

Generator `mh-skeletal@1.5.0`, appearance 0.5.0: decision D1 applied, P0 of generated characters with the upper arms
turned out 6°. The Part V re-run and the D1 re-run are in
[END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md#part-v-re-run).

Statuses: **pass**, **fail**, **not measured** (no method on built geometry yet), **needs review** (a person
judges), **awaiting approval** (blocked on an owner decision), **deferred** (Stage 3).

## Summary

| | e2e-01 | e2e-01-field | e2e-01-helmet | e2e-02 | e2e-03 | Part V status | Kind of open item |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C1 proportions | pass | pass | pass | pass | pass | **pass** | — |
| C2 anatomical plausibility | n/m | n/m | n/m | n/m | n/m | **not measured** | method planned (joint limits, mass, surface anatomy) |
| C3 silhouette | n/m | n/m | n/m | n/m | n/m | **not measured** | method planned (matte distinctness within a cast) |
| C4 geometry integrity | pass | pass | pass | pass | pass | **pass** | — (age 74 / small head included: e2e-03 13/13) |
| C5 clothing fit | **pass** | **pass** | fail | fail | fail | **fail** (2 of 5 pass) | P0 hands fixed by D1. Upper-arm sleeve pokes in every pose, inner layer through outer: Stage 3 (S3-2, S3-3) |
| C6 equipment placement | n/m | n/m | n/m | n/m | n/m | **not measured** | gate method planned; the e2e equipment step measures it (see below) |
| C7 material quality | review | review | review | review | review | **needs review** | owner (sheets) |
| C8 hands and feet | n/m | n/m | n/m | n/m | n/m | **not measured** | finger ranges and foot contact on renders planned |
| C9 hand–prop contact | n/m | n/m | n/m | n/m | n/m | **not measured** | contact on the built hand mesh; grips are feasible (see below) |
| C10 pose compatibility | fail | fail | fail | fail | fail | **fail → deferred** | Stage 3 correctives (S3-1) |
| C11 close-up quality | review | review | review | review | review | **needs review** | owner (O1) |
| C12 lighting compatibility | n/m | n/m | n/m | n/m | n/m | **not measured** | Stage 1 reference scenes with the character not run |
| C13 renderer consistency | n/m | n/m | n/m | n/m | n/m | **not measured** | parity suite not run on generated characters; the dressed comparison measures IoU |
| C14 temporal consistency | n/m | n/m | n/m | n/m | n/m | **deferred** | needs animation (S3-5) |
| C15 human review | review | review | review | review | review | **needs review** | owner (O1) |

No character reaches `ready-for-review`: C10 fails on all of them, and C5 on three.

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
  - These are Stage 3 contact work ([STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md) S3-2, S3-3).
- **Unchanged.** P0 is still checked, and the limits (2 % of covered skin, the depth bands) are unchanged.

### C6: equipment placement — not measured

- **Gate.** The gate's method (distance from the attachment to the body surface) is not wired.
- **The e2e equipment step measures placement directly:**
  - helmet: the shell clears the head and hair by at least 12.0 mm, and the visor is 20.6 mm in front of the face;
  - field variant: the belt radio goes up to 20.3 mm into the suit in bent poses (Stage 3, S3-4).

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

### C10: pose compatibility — fail (deferred to Stage 3)

- **Evidence.** A few more self-intersections than the reference has in every pose, and edge stretch on the heavy
  body (C10 lines in each e2e report).
- **Cause.** Proportioning moves the skin away from what the weights were made for. Pose-space correctives are
  Stage 3 (S3-1). The measurement and its limits are unchanged.

### C11: close-up quality — needs review

- **Status.** Not accepted. The review sheets are listed in [STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md#visual-review-package).

### C12: lighting compatibility — not measured

- **Status.** Stage 1 lighting is accepted, so this is no longer blocked. The Stage 1 reference scenes have not been
  run with a generated character.
- **Why not run.** Doing it means placing a generated character in a reference scene with a production light rig.
  That is the integration Stage 3 starts with, and it needs the presentation decisions first (D1, D2).

### C13: renderer consistency — not measured

- **Status.** The criterion's method (the Stage 1 parity suite) has not been run on generated characters.
- **What is measured.** The dressed-appearance comparison draws each dressed character in both renderers: silhouette
  IoU 0.994–0.999 in every view ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)). The e2e Three.js step checks the
  generated body's GLB: geometry, rig, skinning, shape keys, clips, material.
- **Measured differences.**
  - Skinning: centimetres in bent poses ([SKINNING_STRATEGY_O5.md](SKINNING_STRATEGY_O5.md#part-v-evaluation-what-dual-quaternions-in-threejs-would-leave-over), decision D3).
  - Subsurface, hair-card edges and visor reflections: [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md).

### C14: temporal consistency — deferred

- **Status.** Needs animated renders. Stage 2 builds still poses (S3-5).

### C15: human visual review — needs review

- **Status.** Not accepted. A person records an approval per fingerprint (O1).

## What would change the summary

| Change | Effect |
| --- | --- |
| D1 (applied) | C5 passes on e2e-01 and e2e-01-field. The upper-arm sleeve pokes keep it failing on the other three |
| S3-1, S3-2, S3-3 done | C10 and the rest of C5 can pass without a limit change |
| Owner review | C7, C11 and C15 move from needs review to pass or fail |
