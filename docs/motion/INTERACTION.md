# Interaction: contact kinds, the grasp lifecycle and primitives

Part of the motion engine ([README.md](README.md)). The modules are `src/engines/motion/track.ts`,
`src/engines/motion/grasp.ts`, `src/engines/motion/interaction.ts`, `src/engines/motion/objects.ts` and
`src/engines/motion/scenario.ts`.

## Four kinds of contact, never reported as one another

A track declares every contact it claims (`ContactSpan.kind`). Motion QC checks each kind by what it claims, and
nothing in the engine upgrades a claim. The kinds, weakest first:

| Kind | What it claims | How it is checked |
|---|---|---|
| `visual-proximity` | The parts are near each other in the frame. Nothing touches. | Not measured. It is never counted as touching. |
| `geometric-contact` | The surfaces touch within a tolerance, and nothing holds them together. | `contact-gap`: the body part's skeletal point minus a soft-tissue allowance must be within the tolerance of the target's surface (signed distance of the cylinder or box). A target or body part the track does not provide is an error (`contact-unmeasurable`), not a pass. |
| `constrained-attachment` | A kinematic constraint carries one with the other. A held cup follows the hand bone. | `attachment`: the object's pose must equal `attachedPose(bone, offset)` within 1 mm on every frame of the span. |
| `physically-simulated` | A solver produced the contact. | Not produced by the motion engine in Part IV. An object counts as simulated only while such a span targets it. |

**Consequences enforced by motion QC**
- A geometric contact holds nothing. An object held only by touching fingers, with no attachment and no simulation,
  is checked for support. If it rests on nothing, it fails `unsupported-object`.
- An object may move only while it is attached or simulated (`object-moves-by-itself`).

**In the reference scenario**
- The grip is five `geometric-contact` spans (thumb, index, middle, ring, little; frames of closure to release).
- The carry is one `constrained-attachment` span from hold to release.
- Nothing is `physically-simulated`.

`tests/motion-scenario.test.ts` checks that these stay distinct.

## Grasp lifecycle

The eight phases in `GRASP_PHASES` follow each other, and their frame windows come from `graspWindows`. A phase with
zero duration is still listed, so a missing phase is visible.

1. **approach**: the hand travels along a raised arc to the pre-grasp pose. The fingers open on the way.
2. **pre-grasp**: the open hand waits `backOff` (80 mm) back from the grasp placement along the palm normal.
3. **contact**: the hand slides along the palm normal onto the placement chosen by the character engine's grasp
   solver.
4. **closure**: the fingers close joint by joint until each touches the object (`closeOnObject`).
   - Each digit stops at the surface; it is not posed from a table.
   - `physicalEstimate` gives a static friction estimate of the grip force the contacts need: μ 0.5, safety 1.5,
     comfortable power grip 40 N.
   - The estimate is a plausibility check. It is not a simulation.
5. **hold**: the object is attached to the hand bone at the grip (constrained attachment).
6. **manipulate**: lift, carry and place move the hand. The object follows the attachment.
7. **release**: the fingers open. The object is detached only once it rests on the target surface: the support
   check comes before the release.
8. **recover**: the hand backs off along the palm normal and rises above the object. It then returns through the
   carry height to its standing pose, and the arm blends back into the body's own motion.

The grasp is chosen, not scripted. `chooseGrasp` solves each variant of the affordance (72 for the cup: turns about
its axis and tilts). It solves the arm to each one on a copy of the pose and closes the rig hand on the object.

A variant is acceptable when all three hold:
- the arm realises it: wrist orientation within tolerance after the wrist's limits, and position within 2 mm;
- the closed hand stays out of the obstacles (fingers cannot wrap under a cup standing on a table);
- the static estimate says the contacts hold.

Among acceptable variants the least turned and tilted wins. If none is acceptable, the best-realised one is
returned, flagged as not acceptable, and the stage fails. Every variant tried is reported.

## Primitives (`PRIMITIVES` in `interaction.ts`)

| Primitive | Contact | Status | What exists |
|---|---|---|---|
| pick | geometric contact | implemented | Grasp choice by reachability, approach, pre-grasp, contact, adaptive closing on the rig |
| place | constrained attachment | implemented | Transfer, hover, lower until the attached object rests; support check before release; rest yaw search for round objects |
| carry | constrained attachment | implemented | Hand position fixed in the chest frame. Orientation stays upright and turns with the walking heading. The object follows the attachment. |
| pass | constrained attachment | foundation | Attachment schedule check (the hand-over overlaps; the object is never unheld). No two-hand scenario. |
| push | geometric contact | foundation | Palm path and object path along an axis (kinematic) |
| pull | constrained attachment | foundation | Grip path and object path along an axis (kinematic) |
| support | geometric contact | foundation | Palm planted while the body moves |
| door | constrained attachment | foundation | Handle arc about the hinge axis |
| drawer | constrained attachment | foundation | Handle line along the slide axis |
| button | geometric contact | foundation | Fingertip approach, press by the travel, hold, release |
| lean | geometric contact | foundation | Palm facing check and weight share range (an estimate) |

"Foundation" means the path builders and contact plans exist and are unit-checked (`tests/motion-primitives.test.ts`:
push and pull move hand and object together along the axis, the door handle stays on its arc, the drawer handle on its
line, the button press is continuous through its four phases, the pass schedule and the lean check refuse what they
should). No scenario exercises them end to end, and no claim is made about how they look.

## The reference interaction, stage by stage

`cupScenario` records 16 stages. Each is required, carries measures and has a status of `done`, `skipped`, `failed`
or `not-run`.

- A failed required stage fails the verdict (`stageVerdict`), and every stage after it is `not-run` with the reason.
- Nothing after a failure is reported as done.

| Stage | What happens | Measured |
|---|---|---|
| walk-to-table | Footsteps from the start to the stand point derived from the table edge | Steps, duration |
| stop-and-plant | Stop step; both feet planted | Feet to plan anchors (mm) |
| grasp-choice | Solver candidates tried for reach | Family, tilt, yaw, lift |
| approach, pre-grasp, contact | Lifecycle phases 1–3 | — |
| closure | Lifecycle phase 4 | Digits touching, grip force estimate |
| hold | Attachment starts | — |
| lift | Cup lifted `liftHeight`, then brought to the carry pose | — |
| carry-walk | Walk to the second surface with the cup attached | Max cup tilt |
| stop-at-surface | Feet planted at the place stand point | — |
| place-transfer | Cup brought `hover` above its rest pose | Base clearance |
| place-lower | Lowered onto the surface | Gap, tilt, edge distance |
| release | Fingers open; cup detached and resting | — |
| recover, neutral | Lifecycle phase 8 and the standing pose | Distance to the neutral reference |

The measured results of the three runs are in [README.md](README.md#reference-scenario).
