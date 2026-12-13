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
`PRODUCTION_STAGES_USE_MOTION` is false (renderer integration is Stage III Part VI), and every mode but `disabled` is
refused for the protected productions (ARCHIVE 001–003). It never writes a character's files.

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
| `locomotion.ts` | `planFootsteps`, `footStateAt`, `rootTrajectory`, `synthesizeLocomotion`, `GAITS`, the planning constants (`LEG_REACH`, `PELVIS_DROP_WINDOW`, `ROLL_WINDOW`, `TOE_RELEASE`, …) |
| `objects.ts` | `MOTION_CUP`, `Surface`, `surfaceSdf`, `restingOn`, `supportCheck`, `affordanceVariant` |
| `grasp.ts` | `rigHand`, `placeHand`, `closeOnObject`, `clearOfObject`, `measureHand`, `physicalEstimate`, `GRASP_PHASES`, `graspWindows` |
| `interaction.ts` | `chooseGrasp`, `PRIMITIVES` (pick, place, carry implemented; pass, push, pull, support, door, drawer, button, lean as foundations) and their path builders |
| `track.ts` | `MOTION_TRACK_SCHEMA`, `CONTACT_KINDS`, `stageVerdict`, `attachedPose` |
| `qc.ts`, `recovery.ts` | `motionQc` (15 checks), `MOTION_QC_THRESHOLDS`, `MOTION_QC_PROVISIONAL`; `recoverTrack` (foot relock, limit clamp, pop smoothing), `MOTION_RECOVERY_VERSION` (1.2.0: a relock that would move a creep into one step is not applied unless it removes more slide than it adds) |
| `scenario.ts` | `cupScenario`, `referenceCupSpec`, `standPointFor`, `derivePlants`, `CUP_TIMING`, `CUP_SCENARIO_RATIOS` |

## Dependencies

`core`, the character engine (`characterSystem` hand models and grasp solutions) and the physics engine (de Leva
segment masses, convex hull and polygon margin for the support polygon), each through its `index.ts`. The manifest
also declares the deformation engine: the rig format it reads is the deformation engine's rig export
(`fae.deformation.rig-export/1`). No npm dependency. Blender (5.0.1) is used only by the CLI command `sheet`
(`src/engines/motion/blender/track_frames.py`, Workbench renders of a track for diagnostics).

## Configuration

- `FAE_MOTION`: `disabled` (default), `preview` or `validation`. A `--mode` flag wins. Production use cannot be set
  from the environment.
- Thresholds of motion QC: `MOTION_QC_THRESHOLDS` in `src/engines/motion/qc.ts`; the ones listed in
  `MOTION_QC_PROVISIONAL` are engineering estimates, not calibrated against measured human motion.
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
planted feet, determinism), `tests/motion-qc.test.ts` (every QC check and recovery), `tests/motion-primitives.test.ts` (the foundation
primitives' paths and checks), `tests/motion-scenario.test.ts`
(the reference interaction and its variants end to end, contact kinds, determinism).
