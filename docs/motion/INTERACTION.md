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

### What 1.1.0 adds (interaction 1.1.0, grasp 1.1.0, scenario 1.1.0)

Each rule is an option of `chooseGrasp` or a step of the scenario that changes nothing for a body the 1.0.0 rules
serve. When 1.1.0 was made, the e2e-01 track was bit-identical to 1.0.0 and kept the generator id
`motion.scenario.cup@1.0.0`.

- **The slide onto the grip is checked** (`preGrasp`). A variant the 1.0.0 rules accept must also let the open hand
  slide along the palm normal from the pre-grasp onto the grip, as the scenario moves it (`preGraspSlide`, 9 wrist
  placements). On that slide the hand must stay at most 1 mm into the table and at most 3 mm into the cup, and the
  wrist must stay within 5° and 2 mm. Without this check a grip could be accepted whose open fingers pass through
  the table on the way in.
- **Balance** (`balance`). The centre of mass at the grip must stay over the support polygon of the feet
  (`supportState`, static).
- **Knee bend** (`kneeBends`, from `CUP_SCENARIO_RATIOS.kneeBends`: 5, 10, 15 and 20 % of the standing pelvis height).
  - **When.** Only when no standing variant is acceptable. Each level drops the pelvis.
  - **The pelvis also moves back.** `kneeBendFor` moves it back in 5 mm steps until both ankles are at most 18°
    dorsiflexed: the ankle limit of 20° less a 2° margin (`KNEE_BEND`). A straight-down bend of 15 cm puts the ankles
    at the IK clamp of 20°, and the feet tip 10.6–12.8° onto their heels (measured on the three fixtures). The feet
    stay on their anchors.
  - **Order.** The first level with an acceptable variant wins.
  - **Skipped when it cannot help.** The levels are not tried when the solver places no variant (that is the hand
    against the object, which a bend does not change). They are not tried either when the object is not below the
    working shoulder: a bend lowers the shoulder away from it. `kneeBendsSkipped` says which.
  - **In the scenario.** The bend is blended in with the reach and blended out during the lift.
- **Spread fingers over the table** (`adductOutOfSupport`, grasp 1.1.0). On the slide, a ring or little finger of
  the open hand may reach into the table. It then turns at its knuckle toward the middle finger, about the chain's
  abduction axis, in 1° steps.
  - **Limits.** At most 20° per finger (`SUPPORT_ADDUCTION_MAX_DEG`, the knuckle's abduction range). A finger stops
    at its neighbour, so fingers never cross. The ring finger closes up with the little finger when the little finger
    needs room.
  - **What does not move.** The thumb and the middle finger never move. A finger that is clear keeps its rotation
    bit for bit.
- **Large-diameter wrap.** `motion-cup` 1.1.0 lists the character engine's `large-diameter` strategy after
  `cylindrical` and `wrap`.
  - **Who uses it.** A hand for which the cup is 0.4–0.5 hand lengths across: a small hand. The palm goes on the cup,
    the fingers spread round it without closing, and the thumb is opposed.
  - **Who does not.** The solver tries strategies in order, so a hand that could take the cup before takes it the
    same way.
  - **How it is recorded.** A grip with it records the strategy's version (`strategyVersion` in the grasp-choice
    measures, a note in the track).
- **Knee bend at the place.** The standing arm may not set the cup down within 5° of wrist error. Then the same
  levels are tried at the place stand point, and the bend must leave the centre of mass over the feet.
- **Digits measured as capsules on every stage.** The stage measure `handIntoSurfaceMm` (and the stage's 1 mm limit)
  now takes each digit bone as a capsule of the hand model's radius from head to tail, fingertips included, as the
  grasp choice does (`handObstaclePenetration`). 1.0.0 sampled the bone heads only. On e2e-01 and e2e-02 every
  stage reads the same as before (0 mm); on e2e-03 it found a fingertip 1.63 mm into the table's front edge on the
  approach, which the heads had missed.
- **Approach arc** (`CUP_SCENARIO_RATIOS.approachArcs`: 80, 100, 120 mm). When the fingers would enter the table on
  the 60 mm arc of 1.0.0, the approach rises on the least higher arc that keeps them out. A hand that stays out keeps the
  60 mm arc bit for bit.

`grasp-choice` measures `rules` (1.0.0 or 1.1.0), `kneeBendMm`, `pelvisBackMm`, `ankleDeg`, `comMarginMm`,
`preGraspIntoSurfaceMm` and `strategyVersion` only on a track that needed a 1.1.0 rule. `contact` adds
`digitsAdductedDeg` when a finger was brought in, `approach` adds `approachArcMm` and `lowArcIntoSurfaceMm` when the
arc was raised, and `place-transfer` adds the place bend. When no grip is acceptable and the knee-bend levels were
not tried, the scenario result says why (`derived.kneeBendsSkipped`); the track does not, so a record the 1.0.0 rules
made stays as it was.

### What 1.2.0 adds (scenario 1.2.0)

- **Up before the edge** (`CUP_SCENARIO_RATIOS.carryRaise`, `raisedElbows`, `raisedForward`). The carry pose comes from the arm's proportions, so
  a small body may carry the cup lower than the top it takes it to. When the carried cup would come into that surface
  anywhere on the walk, or past it by less than `carryClear` (10 mm), the hand raises it to `hover` (50 mm) above the top
  within 0.8 s, before the cup is 50 mm near.
  - **The elbow goes out to the side** (the second direction of `GRASP_POLES`), so the forearm stays level. With the
    grip's own elbow direction the forearm rises steeply and the wrist meets its limit: the cup tilted 13.9° on e2e-03
    at a 0.95 m shelf.
  - **At shoulder height** a cup close to the body bends the wrist sideways past its range (14.8° off on e2e-03 over a counter of
    1.1 m). The cup is then held up to 0.2 m further forward and the elbow further out: the first of three elbow directions and
    five ways forward that keeps the wrist within 1° of its grip on the walk, over the place and at the rest, else the pair nearest
    to that. `carryForwardMm` records the way forward.
  - **The way back** goes over the edge at the same height, and the way down gets a larger share of the recovery
    (`recoverRaisedAt`).
  - **Recorded** as `carryRaiseMm` in the `carry-walk` measures and as a note of the track.
- **The carried cup is measured against the surface it goes to** (`cupClearanceMm` of `carry-walk`): the stage fails when the cup
  enters it. The table it was taken from is not measured in that stage.
  - **The cup decides.** In the grips of the three bodies every finger stays 9 to 30 mm above the cup's base, so a surface
    that the cup clears is clear of the hand too. A hand that does enter a surface fails the stage (next item).
- **The whole body is measured against both surfaces on every stage** (`bodyIntoSurfaceMm`, at most 1 mm; a stage that fails names
  the part, `deepest`): the fingers of both hands, the soles, and the palms, arms, legs and trunk as lines between their joints
  (`clearance.ts`). Before, only the working hand was measured (`handIntoSurfaceMm`, still there): the free hand of e2e-02 hung
  196 mm deep in a counter of 1.1 m and its right shank stood about 70 mm deep in the table beside it, and all 16 stages reported done.
- **The free arm is held in** (`CUP_SCENARIO_RATIOS.freeArm`, `holdArmIn`). Where its fingers would come nearer than 10 mm or its
  forearm nearer than 0.21 of its length (43 to 65 mm; the skin stands that far from the line of the arm) to a surface or the cup, the arm
  goes the least share of the way to one of three poses in front of the body that keeps it clear, eased over 0.8 s. An arm that stays clear keeps its swing bit for bit.
- **Up before forward** (`CUP_SCENARIO_RATIOS.approachEarly`). The higher approach arcs of 1.1.0 have their middle a quarter
  of the way instead of half, so the hand comes up before it goes forward. At the desk of the `moved` spec the fingers of
  e2e-03 went 6 to 8 mm into the front edge on all four arcs; on the 80 mm one that rises early they stay out.
- **The way back past the cup** (`CUP_SCENARIO_RATIOS.recoverOver`). From where it backed off, the emptied hand comes straight in to the
  body and then down. Until this version it went by the carry position, where the cup now stands, and its fingers passed up to 42 mm deep
  through it. From a stand aside the cup stands between the hand and the body: the hand then rises on the way in, on a curve by half of 80, 150
  or 200 mm, the least that keeps it out of the cup.
- **The way back round a surface** (`CUP_SCENARIO_RATIOS.recoverAround`). On the way down over the standing hand's place the fingers of
  e2e-01 would sweep 7 mm into the edge of a 1.1 m counter. A hand that would enter a surface there sweeps down beside that way.
  - **The way.** From a place 0.1 to 0.2 m to the hand's side and 0.05 to 0.16 m above the higher surface, on one curve
    that leaves it going down and comes in last. Where the hand hangs close to the edge, that place is 0.02 to 0.06 m
    further back from it.
  - **What counts.** The hand stays at most 1 mm in a surface and in the cup (or as deep as the opened fingers still were in the cup, 3 mm
    at most) and every joint of the arm within its range. The first way that does all three is taken; where none does, `recover` fails and says so.
  - **The elbow** stays below the hand on the way back from a raised cup (`recoverElbow`). Behind the body at the height of the shoulder it
    passed the range of e2e-03 by 46.5°.
  - **The time.** The stage lasts 1.8 s (1.1 s before): the elbow opened by up to 38.5° in one 30 fps frame, now by at most 14°.
  - **Recorded** as `handIntoCupMm`, and where the hand is led, `straightIntoSurfaceMm`, `straightIntoCupMm`, `straightPastRangeDeg`, `riseMm`,
    `aroundBackMm`, `aroundOutMm` and `aroundAboveMm` in the `recover` measures and as a note.
- **The arms' turn on every stage** (`armTurnDeg`): the largest turn of a shoulder, an elbow or a wrist in 1/30 s. A measure, not a check of
  the engine; the tests hold it to 15°.
- **The turn of the cup at the place** is chosen for the wrist at the rest pose, above it and half way there. Two turns that suited both ends of
  `moved` on e2e-01 alike bent the wrist by 4.2° and 5.7° on the way.
- **Room to stand** (`standAside`). Right beside another surface the standing hand would hang in it, and no way back leads
  there, or a leg would stand in it. The body then stands 0.05 to 0.3 m aside at the place, the least that leaves the hand and, on
  every frame of the walk there, both legs and feet free. Where none does, the stages from the walk on fail and say how deep which
  part is.
- **Room to open the hand at the place.** The open hand is measured at the rest pose too, and the knees bend where it has
  no room.
- **A cup that leans stands on its rim.** A wrist up to 5° off its pose sets the cup down leaning. The wrist is then as much higher
  as the rim would be in the top, and `gapMm` (`supportCheck`) is the height of the lowest point of the base, not of its middle.
  `place-lower` fails when that point is more than 1 mm in the top.
- A body that carries the cup well above the top, keeps its free arm clear, opens its hand freely and comes back clear does none
  of this.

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
