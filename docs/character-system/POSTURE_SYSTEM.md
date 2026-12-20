# Posture system

Internal Stage 2 Part III (global stage 3). Posture is separate from anatomy. It is not built into the body, the body
generator or the proportions.

Code:

- `src/engines/character/system/posture.ts`: habitual postures, static postures, static validation;
- `src/engines/character/system/fingerprint.ts`: the `posture` fingerprint layer;
- `src/engines/character/system/spec.ts`: the top-level `posture` field;
- `src/engines/character/posture.ts`: the sitting geometry both renderers use (internal Stage 1, global stages 1 and 2).

Tests: `tests/character-posture.test.ts`.

## The problem found

Part II had `body.posture` (upright, neutral, relaxed, stooped) inside the body specification. It was not built by
the generator, but it was hashed into the **body** fingerprint layer. So changing posture changed:

- the body fingerprint;
- the identity fingerprint;
- the appearance fingerprint, which invalidates an approval.

Posture was therefore encoded as a change of anatomy, which is what the brief forbids.

## What changed

| | Before | Now |
|---|---|---|
| Spec field | `body.posture` | top-level `posture.habitual`. `body.posture` still parses (existing specs), and is read into the same layer |
| Fingerprint | part of `body` | its own `posture` layer. Not in `identity`, not in `appearance` |
| Approval | a posture change needed a new review | a posture change leaves the approval `current`, like motion |
| Variant | could not change posture (it changed the body) | may change posture; body and head must still match |
| Both places set and different | not possible | spec error: "posture.habitual … and the legacy body.posture … disagree" |
| Body generator | did not read it | still does not read it: `requestHash` is the same for every posture (tested) |
| Proportions | did not read it | still does not (tested) |

**Fingerprint effect.**

- Specs without a posture: body, identity and appearance fingerprints are unchanged.
- Specs with a posture: those fingerprints change once. That is `bench-06` (stooped) and the example spec (upright).
- No approval record is stored in the repository, so none is invalidated.
- Body artifacts are keyed by `requestHash`, which never contained posture, so no generated body is rebuilt.
- `bench-06` now uses `posture.habitual`; moving the field changed no fingerprint.

## Two kinds of posture

### Habitual posture: specified, not drawn yet

How a character habitually holds the body. Offsets from the neutral standing pose (`HABITUAL_OFFSETS`, degrees):

| Posture | Thoracic flexion | Neck forward | Shoulder protraction | Pelvic tilt | Knee flexion |
|---|---|---|---|---|---|
| upright | −3 | −2 | −3 | 0 | 0 |
| neutral | 0 | 0 | 0 | 0 | 0 |
| relaxed | 6 | 5 | 5 | −2 | 2 |
| stooped | 18 | 14 | 10 | −5 | 5 |

- These numbers are **engineering estimates** chosen to read at documentary framing, not population data.
- **No renderer applies them yet.** Applying them is a pose layer over the rig, which belongs with the motion work in
  global stage 4.
- What exists now: the specification, the separate fingerprint, and an eye-height estimate for staging eyelines.
  For bench-06 (1.95 m, stooped) the estimate is 1.791 m, against 1.829 m for the standing anatomy.

### Static postures: built and measured

The poses a generated body is put in to be measured. They are built in Blender (`body_gen.py`) and checked by C10
and by the appearance stage's per-pose clearance.

| Static posture | Pose | Built by | Measured by |
|---|---|---|---|
| neutral | P0 (A-pose, bind) | body_gen.py | C1 anthropometry, C4, C10 rest |
| standing | stand | `pose_stand` (arms down, contrapposto) | C10, garment clearance per pose |
| walking | walk | `pose_walk` (heel strike, toe-off) | C10, garment clearance per pose |
| sitting | sit | `pose_sit`; `posture.ts seatedLegs` in both runtimes | C10, garment clearance, seat range below |
| reaching | reach | `pose_reach` (right arm forward) | C10, garment clearance per pose |
| arms raised | overhead | `pose_overhead` (right arm up) | C10, garment clearance, overhead reach below |

- C10 results per body and pose are in [C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md) and
  [DEFORMATION.md](DEFORMATION.md).
- Garment clearance per pose is in [CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md).

## Static posture validation

`postureChecks(proportions, { seatHeight?, ceiling?, habitual? })` says before rendering whether a body can take a
posture in a given context. It never changes a proportion to make a posture fit. An impossible combination is an
error naming the reason.

| Check | Rule | Error when |
|---|---|---|
| sitting | the internal Stage 1 seat geometry (`seatedLegs`): hip `0.048·H` above the seat, thigh and shin from the body's own segments | the feet would hang above the floor, or the seat is so low it becomes a squat (shin tilt > 0.9 rad) |
| seat range | every seat height 0.15–1.20 m (1 cm steps) that passes the rule above | — (reported) |
| arms raised | fingertip height = shoulder joint + upper arm + forearm + hand | a given ceiling is lower |
| habitual | eye height after the habitual offsets (rigid segments, one joint each) | — (reported, marked as an estimate) |

`character.ts check <spec>` prints these. For bench-06:

```
posture       sitting: seat 0.45 m: hip 0.544 m, knee bend 96° (this body sits on 0.15–0.78 m)
posture       arms-raised: raised hand reaches 2.40 m
posture       stooped: habitual stooped: eye height ≈ 1.791 m (standing anatomy 1.829 m; estimate, not drawn yet)
```

Tested boundaries:

- the shortest (1.4 m, skeletal form 0) and tallest (2.1 m, form 1) supported bodies sit on a standard 0.45 m seat;
- the 1.4 m body cannot sit on a 0.80 m seat with its feet on the floor, and the error says so;
- the 2.1 m body's raised hand does not fit under a 2.2 m ceiling;
- in each case the proportions are unchanged.

The lower end of the seat range is the scan's floor (0.15 m), not a measured limit. The rule only rejects a squat by
shin tilt.

## Not done

- Habitual posture is not drawn by either renderer (global stage 4 pose layer).
- No posture transitions or animation (the brief excludes them from Part III).
- Static postures are poses of one side only (reach and overhead use the right arm).
- Sitting is checked against seat height only, not seat depth or back support.
