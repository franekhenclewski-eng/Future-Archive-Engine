# Internal Stage 2 end-to-end validation (final Part V)

This page is the multi-character benchmark (§20 of the brief) and the end-to-end production test (§23 of the acceptance
list) at the end of internal Stage 2 (global stage 3). It reuses the e2e runner and records of
[END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md). The fourteen steps, the characters' specs and the earlier re-runs
(Part III, Part IV, Part V, D1) are described there.

## Run

- **Where.** Run on 2026-12-08 on the session branch, in Blender 5.0.1 on 4 vCPU.
- **Code.** After the final Part V changes:
  - the belt sockets point 45° to the rear;
  - development hair colours on e2e-02 and e2e-03;
  - the visual-quality and storyboard additions, which do not touch the e2e steps.
- **Command.** One per run:

  ```bash
  npx tsx src/cli/character.ts e2e config/characters/e2e/runs/<id>.json --out=output/_characters/e2e-p5f/<id> --reference=<earlier benchmark>
  ```

  The reference is the earlier Part V benchmark, or D1's for e2e-01-helmet, which Part V did not repeat.

| | e2e-01 | e2e-01-field | e2e-01-helmet | e2e-02 | e2e-03 |
| --- | --- | --- | --- | --- | --- |
| body | 1.75 m, standard | same body | same body | 1.93 m, heavy, long arms | 1.53 m, age 74, stooped |
| clothing | casualsuit02, shoes01 | casualsuit02, shoes01 | worksuit01, shoes02 | sportsuit01 under worksuit01, shoes02 | casualsuit01, shoes06 |
| hair | short02 (spec colour) | ponytail01 (spec colour) | short02 | short02, #2a1d16 (development) | short02, #b5afa8 (development) |
| equipment | none | backpack, badge, belt radio, wrist device | helmet with visor, chest light | none worn | none worn |
| identity fingerprint | equal to D1 | equal | equal | equal | equal |
| appearance fingerprint | new | new | new | new | new |
| body geometry | reused (cache) | reused | reused | reused | reused |
| step 1 spec | pass | pass | pass | pass | pass |
| step 2 generation | pass | pass | pass | pass | pass |
| step 3 anatomy (C1, C4, C10) | fail (C10) | fail (C10) | fail (C10) | fail (C10) | fail (C10) |
| step 4 head, face, hands, feet | pass | pass | pass | pass | pass |
| step 5 hair and appearance | limitation | limitation | limitation | limitation | limitation |
| step 6 clothing layers | pass | pass | limitation | limitation | limitation |
| step 7 equipment | limitation (none worn) | limitation (wrist device) | **pass** | limitation (none worn) | limitation (none worn) |
| step 8 grasp | limitation (static) | limitation | limitation | limitation | limitation |
| step 9 identity | pass | pass | pass | pass | pass |
| step 10 posture | limitation | limitation | limitation | **fail**: raised arms reach 2.38 m under the run's 2.20 m ceiling | limitation |
| step 11 topology, UV, deformation | limitation | limitation | limitation | limitation | limitation |
| step 12 Cycles | pass | pass | pass | pass | pass |
| step 13 Three.js | limitation | limitation | limitation | limitation | limitation |
| step 14 benchmark | review | review | review | review | review |
| gate C1 / C4 | pass / pass | pass / pass | pass / pass | pass / pass | pass / pass |
| gate C5 | **pass** | **pass** | fail | fail | fail |
| gate C10 | fail (18/24) | fail (18/24) | fail (18/24) | fail (20/24) | fail (18/24) |
| benchmark shots unchanged | 27/27 | 22/27 | 27/27 | 22/27 | 10/27 |
| wall time | 262 s | 222 s | 222 s | 220 s | 222 s |

Every step has the same status as in the D1 re-run. Nothing passed that failed before, and nothing failed that
passed. Step 10 on e2e-02 is a correct refusal, as in every run since Part III: the 1.93 m body cannot raise its arms
under the run's ceiling.

## What changed, and why

- **Appearance fingerprints are new for all five runs.** The socket table (`SOCKETS`) is part of every appearance
  request, because sockets are measured on every character, with or without equipment.
  - The bodies were reused from cache, by request hash, as the artefact index intends.
  - The identity fingerprints are equal to D1's.
  - The index recorded the new appearances as `recorded` and the old ones as `retired`; all else is `unchanged`. It
    was not rebuilt (§21).
- **Benchmark shots.** Each run is compared with its reference:
  - **e2e-01, e2e-01-helmet: 27/27 unchanged.** No belt equipment, so the new sockets change nothing in the picture.
  - **e2e-01-field: 22/27.** The radio moved to the rear-side socket, and the reference is the Part V run from
    before D1 (P0 changed).
  - **e2e-02: 22/27.** The development hair colour, and P0 since D1.
  - **e2e-03: 10/27.** The reference predates D6 and D1: the hair changed from bob01 to short02 and was recoloured,
    and P0 changed.
- **Equipment (e2e-01-field).**
  - The belt radio is clear of the body and the suit in all seven poses. It was up to 21.7 mm in before the socket
    change ([EQUIPMENT_AND_VISOR.md](EQUIPMENT_AND_VISOR.md#part-v-belt-sockets)).
  - What remains is the wrist device: 1 vertex, 3.14 mm into the suit in `present`.
  - Step 7 stays a limitation, because posed contact remains.
- **C5.** Unchanged. It passes on e2e-01 and e2e-01-field. On the other three it fails on the upper-arm sleeve pokes and
  on the inner layer coming through the outer layer. The cause is measured in
  [C5_SLEEVE_CONTACT.md](C5_SLEEVE_CONTACT.md) and assigned to Stage III, inside global stage 4 (S3-2, S3-3). The limits
  are unchanged.
- **C10.** Unchanged and failing on all five, by a few self-intersections above the reference per pose (S3-1).

## Per character (§20)

The table below gives each aspect of §20 for each run. "Report" means the per-character section of
[STAGE2_VISUAL_QUALITY_REPORT.md](STAGE2_VISUAL_QUALITY_REPORT.md), which has the renders at seven distances and
six lights.

| Aspect | Evidence |
| --- | --- |
| Anatomy | C1 41/41 and C4 13/13 on every run (step 3); C10 fails (S3-1) |
| Head | step 4: head size and eye height measured; report row `head` |
| Skin | step 5: skin texture and subsurface; report, check `skin.*` |
| Eyes | step 5; report, check `eyes.visible`. The brown iris texture reads red-brown (an asset limitation, the owner's decision) |
| Hair | step 5: scalp coverage 0.99–1.0 and 0 clipping vertices on short02; report, check `hair.*` |
| Hands | step 4: hand length and palm width, per-hand fingerprints; report row `hand`, check `hands.contact` |
| Clothing | step 6; report row `clothing`, checks `clothing.*` |
| Equipment | step 7; report row `equipment`, checks `equipment.*` |
| Identity | step 9: every layer fingerprint; identity equal to D1 |
| Renderer output | step 12 (27 Cycles views), step 13 (Three.js probe), the storyboard in both renderers |
| Quality gates | [STAGE2_QUALITY_GATE_STATUS.md](STAGE2_QUALITY_GATE_STATUS.md) |
| Reproducibility | below |

## Reproducibility

- **Bodies and identities.** Reused by request hash, with identical geometry hashes and identity fingerprints. The
  from-scratch rebuild was shown in Part IV and again in D1 (generator 1.5.0, all five rebuilt):
  [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md#reproducibility).
- **Pictures.** e2e-01 and e2e-01-helmet re-dressed with a new appearance fingerprint and rendered 27/27 shots
  unchanged. A change that cannot affect the picture does not move the picture.
- **Storyboard.** See [STORYBOARD_TEST.md](STORYBOARD_TEST.md#final-part-v). The Part IV–V storyboard was repeated
  against the D1 run, and the final Part V storyboard was run on e2e-01-field.
