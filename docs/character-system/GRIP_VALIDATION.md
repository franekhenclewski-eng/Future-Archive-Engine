# Grip validation: contact, penetration and functional plausibility

Internal Stage 2 Part III (global stage 3). Code: `handChecks`, `feasibility` and `solveGrasp` in
`src/engines/character/system/grasp.ts`; tests: `tests/grasp.test.ts`. Engine:
[GRASP_ADAPTATION_ENGINE.md](GRASP_ADAPTATION_ENGINE.md).

## Per digit (measured on the solved hand)

| Measure | Definition |
|---|---|
| `gap` | distance from the digit's nearest segment surface to the object (m, ≥ 0) |
| `penetration` | depth of the digit inside the object (m, ≥ 0) |
| `touching` | gap ≤ 2 mm (`TOUCH`) |
| `segment` | the segment nearest the surface (0 proximal … 2 distal; −1 the palm) |
| `point`, `normal` | the surface point nearest the digit and the surface normal there |
| `joints` | flexion per joint, degrees, within the joint limits |

## Per grasp (the verdict)

A grasp is **plausible** only if all hold:

| Check | Rule | Why |
|---|---|---|
| required contacts | every digit the strategy requires touches | the object is held, not hovering |
| penetration | ≤ 1 mm (`PEN_LIMIT`) on every digit and the palm | no visible intersection |
| opposition | for squeezing grasps, some contact of one group pushes against some contact of the other (normals' dot < −0.3) | otherwise the object slips out |
| pad contact | precision: the distal segment makes the contact | a pinch is made with the pads |
| support | hook: the finger contacts face up against gravity (normal·up < −0.3) | the object hangs on the fingers |
| forbidden zones | no touching digit's surface point in a forbidden zone | the screen, lens or sensor stays clear |
| control reach | the operating digit's tip within the control's reach | the trigger can be pulled |

## Before solving (feasibility)

Side of a side-specific affordance; aperture as a fraction of the hand length within the grasp class's range;
mass per hand within the class's one-hand limit; for two hands, the grip points within reach of both arms. These
limits are engineering estimates (`GRASP_LIMITS`, props.ts) and every rejection says which and by how much.

## Result record

`GraspSolution`: engine version, object reference, intent, the chosen plan, each hand's placement and digits, the
rejected plans with reasons, the verdict, metrics (contacts, required contacts, maximum penetration and maximum
required gap in mm) and fingerprints (object, hands, solution).

## Tested scenarios

| Scenario | Expected and observed |
|---|---|
| tablet read / carry / present | flat with palm + 4 fingers / edge pinch with opposed thumb / two hands left-to-right |
| 9 objects × 12 intents × 3 hand sizes | all plausible, penetration ≤ 1 mm, required gaps ≤ 2 mm |
| hand size changes joint angles | flashlight index joints differ between 165 and 215 mm hands |
| measured finger segments | used when present; older results fall back to the recorded estimate |
| 14 kg crate | one-hand plans rejected by mass, two-hand plan chosen |
| 80 kg crate | infeasible, every plan rejected with reasons |
| narrow body | two-hand plan rejected: grip points beyond both arms' reach |
| oversized aperture | rejected before solving |
| left hand only on the scanner | the left-hand affordance is used |
| trigger moved out of reach | rejected with the measured index-to-trigger distance |
| unknown intent | error |
| registry | stale on object content change, new version, removal, other hand, other engine |

## Not validated

Force closure and friction (no physics), slip under motion, hand–body collision (the arm is not posed), and visual
plausibility of a drawn grasp (nothing draws it yet). Those need global stage 4.
