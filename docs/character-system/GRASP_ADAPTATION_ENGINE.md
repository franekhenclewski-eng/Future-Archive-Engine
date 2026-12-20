# Grasp adaptation engine

Internal Stage 2 Part III (global stage 3). Code: `src/engines/character/system/grasp.ts` (engine `1.0.0`); tests:
`tests/grasp.test.ts`; CLI: `npx tsx src/cli/character.ts grasp <object> <intent> [handLength]`. Experimental and
opt-in: the renderers do not yet draw a solved grasp (they draw the internal Stage 1 tablet contract; internal Stage 1
is global stages 1 and 2), so no film changes.

## What it does

Given a character's hands and an interaction object's intent ([OBJECT_INTERACTION_SPEC.md](OBJECT_INTERACTION_SPEC.md)),
it chooses a strategy, places each hand and closes each digit until it touches the surface, then measures the
result. The hand configuration therefore follows the actual hand: the same flashlight is closed with different joint
angles by a 165 mm and a 215 mm hand (tested).

## The hand

`HandModel`: side, hand length, palm width, length and thickness, five digits with three segments and a radius each,
joint limits.

- From a generated body (`handFromMeasurements`, body generator ≥ 1.3.0): hand length, palm width and the **rest
  bone lengths of every phalanx** (`measurements.fingerSegments`) are measured; palm length and thickness, digit
  radii and joint limits are estimates (`GRASP_ESTIMATES`, listed in `hand.estimates`).
- From older results (no `fingerSegments`): the P0 chord length of each finger is split by typical ratios and
  lengthened 6 % for the relaxed curl (estimate, recorded).
- `referenceHand(side, length)`: the prop library's reference hand scaled to a length.

## Strategies

Open set (`registerStrategy`; ids are unique). Built in:

| Strategy | Grasp class (limits) | Palm | Closing digits | Thumb | Required contacts | Extra rule |
|---|---|---|---|---|---|---|
| wrap | power-cylindrical | on the object | 4 fingers | opposes | palm, thumb, index, middle, ring | palm/thumb oppose the fingers |
| cylindrical | power-cylindrical | on | 4 fingers | opposes | palm, thumb, all fingers | same |
| handle | power-cylindrical | on | 4 fingers | opposes | palm, index, middle, ring | same |
| hook | hook | searched | 4 fingers, pre-shaped | free | index, middle, ring | fingers carry from below (support) |
| flat | palm-support | on | 4 fingers flat | clear | palm, index, middle, ring | — |
| edge-pinch | edge-pinch | searched | index, middle, ring | opposes | thumb, index, middle | thumb opposes the fingers |
| precision | precision-pinch | searched | index, middle | opposes | thumb, index (distal pads) | pad contact, opposition |
| lateral | lateral-pinch | at the index side | 4 fingers curled | opposes | thumb, index | thumb pad against the index side |

## Solving

1. **Plans.** For the intent, every (affordance, strategy, side) combination in preference order; one hand first,
   two hands if the intent is `2`, or after all one-hand plans fail if it is `auto` (two-hand escalation). Two-hand
   plans pair the affordances left to right.
2. **Feasibility before solving.** Side, aperture relative to the hand length (`GRASP_LIMITS` of the grasp class),
   mass per hand against the class's one-hand limit (estimates), and for two hands whether both grip points are
   within the arms' reach (`2 × shoulder half-width + 1.4 × arm reach`, estimate). A failing plan is rejected with
   the reasons, without solving.
3. **Placement.** Power grasps put the palm on the affordance; pinches search the palm stand-off (11 steps) and a
   slide along the finger axis (−8…+6 steps), with the strategy's pre-shapes. Flat support centres the palm;
   lateral puts the index's middle segment side on the face.
4. **Adaptive closing.** Each finger is a chain of three capsules. Joints flex from proximal to distal; a joint stops
   when its segment or any segment beyond it touches the surface (signed distance ≤ 2 mm), and the proximal joint
   locks when a distal segment touches. A digit that starts inside the object first opens its base joint (down to
   −40°). Joint limits always apply.
5. **Thumb.** For the best three placements the thumb's carpometacarpal posture is searched (abduction 0–75°, tilt
   −15–45°) before it closes, so it can oppose the fingers on the other face.
6. **Score.** Required gaps (×10), penetration (×50), pad and support rules, palm contact, opposition and forbidden
   contact (0.05 each); the best placement wins.
7. **Checks** ([GRIP_VALIDATION.md](GRIP_VALIDATION.md)). The first plan that is feasible and has no issue is the
   solution (`plausible`). If none is, the result is `infeasible` with every rejected plan and its reasons.

Deterministic: the same hand, object and engine version give the same solution and fingerprint (tested).

## Grip registry

`gripRecord(solution)` stores the plan, the verdict and the fingerprints it was solved from: object content
(`objectFingerprint`), each hand (`handFingerprint`) and the engine version. `staleGrips(records, current)` lists
records whose object disappeared, got a new version, changed without a new version, whose hand is no longer a
current hand (a body regenerated with other hands), or whose engine changed. A stale grip is solved again; nothing
is reused silently. The records plug into the shared artefact graph as domain `grip`
([UNIVERSAL_GENERATION_ARCHITECTURE.md](../UNIVERSAL_GENERATION_ARCHITECTURE.md)).

## Tablet compatibility

The internal Stage 1 tablet grip contract (`read` and `carry`, both renderers) is not changed. The engine reproduces its
behaviour as a regression case (`tests/grasp.test.ts`):

- `read`: flat support, the palm and the four fingers under the back face, the screen untouched;
- `carry`: an edge pinch on the top edge, the thumb opposing index and middle (contact normals more than ~107° apart);
- `present`: two hands on the side edges, left on left.

## Results (2026-12-07)

All 12 intents of the 9 reference objects are plausible for reference hands of 165, 190 and 215 mm (36 solves,
`tests/grasp.test.ts`): maximum penetration ≤ 1 mm, required gaps ≤ 2 mm.

On the hands of the 11 generated bodies (generator 1.3.0, measured phalanx lengths; hands 155–248 mm), 130 of 132
solves are plausible. The two failures are genuine: bench-06's hand (248 mm, the longest in the set) presses its
palm 1.6 mm into the trigger-scanner's 34 mm grip in every placement, so `scan` and `hold` are refused with that
reason (and for `scan`, the index tip ends 105 mm from the trigger). A larger hand would need a larger grip
(a different object version), not a forced grasp. Kept as the failure example.

## Limits

- Static: no approach, release, re-grasp or force; no friction; no object motion (global stage 4).
- No wrist or arm: the returned placement is where the hand must be; reaching it is global stage 4's IK.
- Capsule digits and a box palm: soft-tissue compression is not modelled; "touching" is within 2 mm.
- Joint limits, palm proportions and digit radii are estimates.
- Not drawn yet: the renderers still draw the authored tablet contract. Drawing a solved grasp needs the hand rig
  mapping in both backends.
