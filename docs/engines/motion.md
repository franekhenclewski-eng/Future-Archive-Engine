# Motion engine (Stage III Part IV, validation only)

**Purpose.** Character motion for validation: skeleton identity and joint-mapping checks, anatomical joint frames and
limits, two-bone and body inverse kinematics, animation blending (crossfades, masks, layers, additive), retargeting
between rigs, root motion, locomotion with planted feet (walk, run, start, stop, turn in place), centre of mass and
support, a dynamic grasp lifecycle over the character engine's grasp solver, interaction primitives, deterministic
motion QC with conservative recovery, the `fae.motion.track/1` contract, and one end-to-end reference interaction
(walk to a table, pick up a cup, carry it, set it down on another surface, return to neutral). Full documentation:
[docs/motion/README.md](../motion/README.md); contact kinds and the grasp lifecycle:
[docs/motion/INTERACTION.md](../motion/INTERACTION.md).

**Status.** Validation only. No production stage calls it; it is registered in `src/pipeline/engines.ts` with
`required: false`. Its run modes default to `disabled`; `production-opt-in` is refused on every path while
`PRODUCTION_STAGES_USE_MOTION` is false (renderer integration is Stage III Part VI, global stage 4), and every mode but
`disabled` is refused for the protected productions (ARCHIVE 001–003). It never writes a character's files.

**How it is switched** ([ADR-048](../production/adr/ADR-048-engine-activation.md)). The manifest's `activation` is
`run-mode`: the mode is the `--mode` flag of `npm run motion -- scenario` or `sheet`, else `FAE_MOTION`, else `disabled`
(`resolveRunMode` in `src/core/run-mode.ts`; an unknown mode is an error, never a fallback). Its `production: false` is
the value `PRODUCTION_STAGES_USE_MOTION` reads, so `production-opt-in` stays refused until a production stage consumes
the engine; [docs/motion/README.md](../motion/README.md) is what opens it. `npm run fae -- engines` prints the switch,
the state now, whether a production consumes the engine and that document.

## Public interface (`src/engines/motion/index.ts`)

| Module | Main exports |
|---|---|
| `manifest.ts`, `modes.ts` | `manifest`; `resolveMotionMode`, `MOTION_MODES`, `MOTION_MODE_ENV`, `PRODUCTION_STAGES_USE_MOTION` |
| `math.ts` | vectors, quaternions, rigid transforms (`Xform`), `headingOf`, `facing`, `wrapAngle` |
| `skeleton.ts` | `buildSkeleton` (validates hierarchy, joint mapping and proportions; throws on a required problem), `MAKEHUMAN_MAPPING`, `CANONICAL_JOINTS`, `REQUIRED_JOINTS`, `skeletonFingerprint`, `worldTransforms`, `poseMatrices` |
| `anatomy.ts` | `jointAxes`, `setJoint`, `addJoint`, `measureJoint` (flexion, abduction, twist), `JOINT_LIMITS`, `limitViolations`, `clampHinges` |
| `ik.ts` | `solveTwoBone` (pole, limits, reach, soft reach, end orientation), `reachWithSpine`, `reachWithBody`, `plantFeet`, `kneePole` |
| `stance.ts`, `balance.ts` | `neutralStance`, `footOffsets`, `centreOfMass` (de Leva), `footSoles`, `supportState`, `balance` |
| `blend.ts` | `crossfade`, `crossfadeClips`, `sampleClip`, `bakeClip`, masks (`UPPER_BODY`, `LOWER_BODY`, `maskFromSpec`), `blendLayers` (override and additive), `splitBody` |
| `retarget.ts` | `retargetPose`, `retargetClip`, `retargetReport` (explicit mapping; root motion scaled by leg length) |
| `locomotion.ts` | `planFootsteps`, `footStateAt`, `rootTrajectory`, `synthesizeLocomotion`, `GAITS` (the shared walk with a higher heel at the lift, this engine's own run), `heelOffTransform`, `hipHeights`, the planning constants (`WALK_LEGS`, `LEG_REACH`, `ROLL_WINDOW`, `MAX_STANCE_PIVOT`, `HIP_VERTICAL_SPEED`, `HIP_TURN`, `HIP_CREST`, `RUN_FLIGHT_RISE`, `RUN_HEEL_SOFTNESS`, `RUN_FLAT_SOFTNESS`, `RUN_TURN_FIRST`, …) |
| `ragdoll-walk.ts` | `ragdollWalk` (a planned walk as a physics world: driven legs, simulated feet, body and belt part, with the plan's foot tracks), `partDrift` |
| `objects.ts` | `MOTION_CUP`, `Surface`, `surfaceSdf`, `restingOn`, `supportCheck`, `affordanceVariant` |
| `grasp.ts` | `rigHand`, `placeHand`, `closeOnObject`, `clearOfObject`, `measureHand`, `physicalEstimate`, `GRASP_PHASES`, `graspWindows` |
| `interaction.ts` | `chooseGrasp`, `PRIMITIVES` (pick, place, carry implemented; pass, push, pull, support, door, drawer, button, lean as foundations) and their path builders |
| `track.ts` | `MOTION_TRACK_SCHEMA`, `CONTACT_KINDS`, `stageVerdict`, `attachedPose` |
| `qc.ts`, `recovery.ts` | `motionQc` (15 checks), `MOTION_QC_THRESHOLDS`, `MOTION_QC_PROVISIONAL`; `recoverTrack` (foot relock, limit clamp, pop smoothing), `MOTION_RECOVERY_VERSION` (1.2.0: a relock that would move a creep into one step is not applied unless it removes more slide than it adds) |
| `scenario.ts` | `cupScenario`, `referenceCupSpec`, `standPointFor`, `derivePlants`, `CUP_TIMING`, `CUP_SCENARIO_RATIOS` |

`clearance.ts` is internal (the engine does not export it): the whole body measured against the surfaces and the cup, and
the free arm held out of them.

## Dependencies

`core`, the character engine (`characterSystem` hand models and grasp solutions; `gaitParams`, the gait parameters the
production locomotion plan shares; the foot-contact primitives motion QC measures with) and the physics engine (de Leva
segment masses, convex hull and polygon margin for the support polygon), each through its `index.ts`. The manifest
also declares the deformation engine: the rig format it reads is the deformation engine's rig export
(`fae.deformation.rig-export/1`). No npm dependency. Blender (5.0.1) is used only by the CLI command `sheet`
(`src/engines/motion/blender/track_frames.py`, Workbench renders of a track for diagnostics).

## Configuration

- `FAE_MOTION`: `disabled` (default), `preview` or `validation`. A `--mode` flag wins. Production use cannot be set
  from the environment.
- Thresholds of motion QC: `MOTION_QC_THRESHOLDS` in `src/engines/motion/qc.ts`, compared with free motion capture where
  that can judge them ([docs/motion/README.md](../motion/README.md#thresholds-against-motion-capture)); the ones listed in
  `MOTION_QC_PROVISIONAL` are engineering estimates.
- Results: `output/_motion/<scenario id>/` (`track.json`, `report.json`, `sheet-*.jpg`).

## Command line

```bash
npm run motion -- scenario reference moved left --mode validation
npm run motion -- sheet reference --mode validation
```

`scenario` builds the reference interaction (and its variants with the surfaces moved or the other hand), prints
each stage with its measures, motion QC and recovery, and writes the track; `sheet` also renders diagnostic frames
in Blender and tiles them into contact sheets (overview over the working shoulder, a close view of the hand, the
gait from the side).

## Tests

`tests/motion-rig.test.ts` (rig identity, mapping, hierarchy, proportions, anatomy, IK), `tests/motion-blend.test.ts`
(crossfades, masks, layers, retargeting), `tests/motion-locomotion.test.ts` (knee pops, foot schedule continuity,
planted feet, determinism), `tests/motion-walk-run.test.ts` (the walk and the run on three bodies against recorded
walkers and runners), `tests/motion-qc.test.ts` (every QC check and recovery),
`tests/motion-qc-contact-agreement.test.ts` (foot slide, drift and depth equal the formulas motion QC had before it
called the shared primitives), `tests/motion-primitives.test.ts` (the foundation primitives' paths and checks),
`tests/motion-scenario.test.ts` (the reference interaction and its variants end to end, contact kinds, determinism),
`tests/motion-grasp-bodies.test.ts` (the interaction and its variants on e2e-02 and e2e-03, other counters and stands).

## Changelog

- 0.4.0, contract 1.1.0 — close-out of Stage III Part VI (global stage 4); validation only, no production stage affected.
  - **Walk.** The ball of a planted foot keeps its place while the heel rises (it crept up to 22.9 mm when the body passed
    obliquely), neither hip falls faster than 0.35 m/s or rises faster than 0.25, and the swinging foot travels as evenly as
    captured feet do, so no knee turns more than 15° in a frame. The swing leaves from and arrives at the place where the
    foot really stands, so a landing foot does not jump (up to 18 mm in one sample at 240 samples a second, now 0.8 mm) or
    slap down. The foot lands 15° toes up and lifts with the heel 45° up (production 14° and 22°), and the toe tip clears
    the floor by 7 to 12 mm through the middle of a swing. The legs stand and walk on knees 8° bent (16–18° standing
    before) and the hips are as high as they allow: the knee is at most 15.1° bent as a foot lands and 18.7° on the
    planted leg as the other foot lands, inside the range of 42 recorded walkers, and at most 46.1° at push-off instead of
    53–66°. Every walk track changes. A footstep plan changes for a walk at an angle: no step is longer than the longest
    of the gait or crosses the other foot by more than 0.16 of the leg, a way of more than 41° off the body's heading
    starts with a turn in place (50° before), a turn of 41 to 60° at the goal takes the last three steps instead of two,
    and both feet end within 8° of the goal's heading (up to 14° off before).
  - **Run.** `GAITS.run` is this engine's own and is tested on three bodies against 31 recorded runners: cadence, flight,
    landing place, pelvis range and the change of the hips inside theirs, the knees not above any of them. The heel of a
    planted foot no longer comes down again in the middle of the stance (13 to 27 mm), and neither a planted heel nor the
    hips jump between two samples (31 and 14 mm before), nor does the tip of the toes as the foot lifts (3.5 mm before). A
    run turns on the spot first where its way leaves the body's heading by more than 20°.
  - **Cup scenario 1.2.0.** The reference, moved and left specs complete on all three bodies. A body whose cup would
    walk into the surface it takes the cup to raises it on the way; before, the cup went into the edge. Every stage fails
    when a part of the body is more than 1 mm inside a surface. The emptied hand comes straight back to the body, over the
    cup it has set down where that stands in its way, and round a surface where the way down would take it into one;
    `recover` fails when it goes into either, and its elbow turns by at most 14° in a frame (`armTurnDeg`). The body
    stands aside where its standing hand would hang in one. On a raised approach arc the hand comes up before it goes
    forward. Every stage measures the whole body against both surfaces, not only the working hand; the free arm is held in
    front of the body where it would enter one, and a cup carried at shoulder height is held further forward, so a counter
    of 1.1 m completes on all three bodies. The place to stand is chosen by the whole walk to it, and a cup that leans is
    set down on its rim (`supportCheck` measures the lowest point of the base).
  - **Ragdoll.** `ragdollWalk` puts a planned walk on the physics engine's ragdoll.
  - **Motion QC.** The thresholds were compared with free motion capture (100STYLE); none changed, and all but two stay
    provisional: a comparison is not a calibration. The top of a support turns with it; it was read along the world's axes.
  - Contract minor: new exports only. Details: [docs/motion/README.md](../motion/README.md).
- 0.3.0, contract 1.0.0 — Stage III Part VI (global stage 4), locomotion 2.0.0 of the character engine
  ([ADR-050](../production/adr/ADR-050-locomotion-plan.md)); no number of this engine changes. The gait parameters
  (`GAITS`, `LEG_REACH`, `ROLL_WINDOW`, …) and the swing and turn timing moved to
  `src/engines/character/gait/params.ts`, where the production plan uses them, and are re-exported here under the same
  names. Motion QC and recovery measure a planted foot (slide per frame, distance from its lock, depth below the
  surface) with the primitives of the production foot-contact metrics
  (`src/engines/character/contact-metrics.ts`); the thresholds, the `either` pivot rule and the plant phases stay this
  engine's own. Motion does not call the production plan and stays validation only.
- 0.2.0, contract 1.0.0 — Stage III Part V rounds B1, C2 and H (additive; validation only, no production stage
  affected). The reference cup scenario completes 16 of 16 stages on e2e-01, e2e-02 and e2e-03; at 0.1.0 it stopped
  at `grasp-choice` on e2e-02 and e2e-03, a register item now closed
  ([CARRYOVER.md](../character-detail/CARRYOVER.md), row `e2e-02 / e2e-03`). Cup scenario 1.1.0 (a knee bend at the
  grip and at the place; tracks that needed a 1.1.0 rule are stamped `motion.scenario.cup@1.1.0`, the others keep
  `@1.0.0`); interaction, grasp and objects 1.1.0 (`chooseGrasp` options `preGrasp`, `balance` and `kneeBends`; the
  open hand's spread fingers brought towards the middle finger; the `motion-cup` object lists the character engine's
  grasp strategy `large-diameter` 1.0.0 after the power grasps, used on e2e-03 with a 15° tilt and an approach raised
  to an 80 mm arc). Recovery 1.1.0 (rounds B1 and C2) does not re-lock a foot run whose edge would then slide;
  recovery 1.2.0 (round H) keeps such a run when, over the frames it changes, it removes more slide than it adds and
  the worst slide falls. The e2e-01 tracks are bit-identical; every cup-scenario cache key changes (the recovery
  version is hashed). Open: the gait's foot.L creep on e2e-03. Details: [docs/motion/README.md](../motion/README.md)
  and CHANGELOG.md 0.16.0.
- 0.1.0, contract 1.0.0 — first version (Stage III Part IV): skeleton and joint-mapping checks, joint frames and
  limits, blending, retargeting, root motion, locomotion with planted feet, IK, centre of mass and support, the grasp
  lifecycle, interaction primitives, motion QC and recovery, the `fae.motion.track/1` contract and the reference cup
  scenario (16 of 16 stages on the fixture body; on the e2e-02 and e2e-03 rigs it stopped at the grasp choice).
  CHANGELOG.md 0.15.0.
