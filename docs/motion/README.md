# Motion engine — Stage III Part IV

Character motion for **validation**. The engine builds motion tracks (per-frame bone rotations, root placement,
foot plants, contacts, object poses and attachments) for a MakeHuman-rigged generated body. It also checks those
tracks with deterministic motion QC. Engine summary and public interface: [docs/engines/motion.md](../engines/motion.md).
Contact kinds and the grasp lifecycle: [INTERACTION.md](INTERACTION.md).

## Status and safety

- **Validation only.** No production stage calls the engine (`PRODUCTION_STAGES_USE_MOTION = false` in
  `src/engines/motion/modes.ts`). It is registered in `src/pipeline/engines.ts` with `required: false`.
- **Run modes.** `disabled` is the default. `preview` and `validation` must be requested with `--mode` or
  `FAE_MOTION`. `production-opt-in` is refused on every path. Every mode except `disabled` is refused for the
  protected productions (ARCHIVE 001–003).
- **No writes outside its own folder.** It never writes a character's files, a production or a renderer. Results go
  to `output/_motion/<scenario id>/` (not in git).
- **No new dependency.** The engine is TypeScript only. Blender 5.0.1, already installed for the cycles engine, is
  used for diagnostic contact sheets only.
- **Renderer integration is out of scope.** It is Stage III Part VI. Hair, teeth, face and appearance are Part V.

## Layers, bottom up

| Layer | Module | What it does |
|---|---|---|
| Maths | `math.ts` | Vectors, quaternions (w, x, y, z) and rigid transforms. The world is Z up; heading 0 faces −Y: `facing(h) = [sin h, −cos h, 0]`. |
| Rig identity | `skeleton.ts` | Builds a skeleton from a rig export through an explicit joint mapping. It validates the hierarchy, required and optional joints, and proportions against supported ranges. It reports renamed, missing and extra bones, invalid parents and out-of-range proportions. `requireValid` refuses an invalid rig, and nothing is guessed. `skeletonFingerprint` gives the rig identity. |
| Anatomy | `anatomy.ts` | Anatomical joint frames (flexion, abduction, twist) and AAOS ranges of motion. `limitViolations` and `clampHinges` work with them. |
| IK | `ik.ts` | Two-bone IK with a pole vector, hinge limits, reach clamp, soft reach and end orientation. Reach with the spine and with the whole body, and planted feet. |
| Stance and balance | `stance.ts`, `balance.ts` | Neutral stance. Centre of mass from de Leva segment masses. Foot sole model, support polygon (convex hull), support state and balance margin. |
| Blending and retargeting | `blend.ts`, `retarget.ts` | Crossfades with a smooth weight, clip sampling and looping, bone masks, override and additive layers, and an upper/lower body split. Retargeting goes through explicit mappings, with root motion scaled by leg length and chains of other lengths resampled. Rest-pose differences are reported. |
| Locomotion | `locomotion.ts` | Footstep plans for walk, run, start, stop, turn while walking and turn in place. Foot roll (heel strike, flat, heel-off, toe-off), root trajectory and gait synthesis with planted feet. |
| Objects and grasp | `objects.ts`, `grasp.ts`, `interaction.ts` | Surfaces and props with signed distances, support and affordances. The grasp lifecycle runs over the character engine's grasp solver, followed by interaction primitives. |
| Contract, QC, recovery | `track.ts`, `qc.ts`, `recovery.ts` | The `fae.motion.track/1` contract, 15 motion QC checks and conservative repair. |
| Reference scenario | `scenario.ts` | Walk to a table, pick up a cup, carry it, set it down on another surface and return to neutral. |
| Cache | `fingerprint.ts` | `cupScenarioKey` (input key) and `trackHash` (content hash of a built track). |

## Locomotion

`planFootsteps` turns a path (start, turns and distance) into alternating steps. Step length and cadence follow a
Froude number from the gait (walk 0.2, run 0.6) and the leg length. A turn larger than the gait's walking limit
becomes a turn in place. Each foot is either planted (locked to its anchor, rolling heel → flat → ball) or swinging
(a smooth arc with clearance). `synthesizeLocomotion` places the pelvis and solves each leg with two-bone IK onto the
foot target, using a knee pole from the heading.

Two knee pops were found in Part IV and fixed at their root (`tests/motion-locomotion.test.ts`):

1. **Reactive pelvis drop.** When a landing foot was out of reach, the pelvis was lowered on that frame only. This
   pulled it down 40 mm in one frame (frame 32 of the reference walk) and flexed the knee 33.9° in one frame.
   - **Fix.** The drop is now planned over the whole track. A running maximum over ±`PELVIS_DROP_WINDOW` (0.1 s) of
     the needed drop is averaged with a Hann window. The planned drop is never below what is needed, and its slope is
     bounded. A wider window (0.2 s) was measured and rejected because the stance knee crouched at 35–40°.
   - **Swing feet.** A swinging foot beyond reach is pulled in with an exponential ease over the last
     `SWING_REACH_SOFTNESS` (1.5 %) of the leg.
2. **Shadowed heel-off after a turn in place.** A start step right after a turn in place had its heel-off roll
   window covered by the previous landing's roll, so the whole pitch was released in one frame (ankle 44 mm, knee
   19.5°).
   - **Fix.** The two roll windows now share the stance time between landing and lift. The pitch scales with the
     window that is left (`footStateAt`).

| Measure (reference walk, 30 fps) | Before | After |
|---|---|---|
| largest knee change in one frame | 33.9° | 13.3° (terminal swing, ≈ 400°/s) |
| largest pelvis height change in one frame | 40 mm | 11 mm |
| foot schedule continuity (sampled every 0.5 ms) | 54 mm jump | < 3 mm and < 1° |
| planted knee flexion, mean | — | 22.6° (standing 21.9°) |
| planted foot shortfall from its anchor | — | ≤ 1 mm |

The tests also cover a turning walk, and bit-identical determinism.

## Motion QC and recovery

`motionQc` runs 15 deterministic checks over a track: structure, foot slide, foot drift, penetration, joint limits,
pose pops, root speed, contact gaps, attachments, unsupported objects, objects moving by themselves, and stages.
Failing frames are grouped into runs and graded against `MOTION_QC_THRESHOLDS`.

**Most thresholds are provisional.** `MOTION_QC_PROVISIONAL` lists them. They are engineering starting values, not
calibrated against measured human motion; every one has a note in `MOTION_QC_THRESHOLD_NOTES`.

| Threshold | Value | Provisional |
|---|---|---|
| foot slide (warning / error) | 2 / 5 mm per frame | yes |
| foot drift from lock | 10 / 25 mm | yes |
| sole penetration | 5 / 10 mm | yes |
| joint limit excess | 2° / 8° | 2° no (anatomy tolerance), 8° yes |
| pose pop | more than max(12°, 3 × the median of its neighbourhood) | yes |
| pelvis speed | 4 m/s | yes |
| geometric contact gap | 5 mm after a soft-tissue allowance (palm 15 mm, fingertip 6 mm) | yes |
| attachment error | 1 mm | no |
| support tolerance | 5 mm | yes |

`recoverTrack` is conservative. It relocks a sliding planted foot with leg IK on the flagged frames only, clamps
joint-limit excess on the flagged frames only, and smooths a single-frame pop in a 3-frame window. It does nothing
that would move a planted foot off its lock. Every fix is re-checked; a fix is marked resolved only when the re-run
no longer reports it. Whatever it skips, it reports with a reason.

## Reference scenario

`cupScenario(skeleton, ground, spec)` builds the whole interaction from a spec of surfaces, the cup, a start pose and
a hand.

**Nothing is a hard-coded position.**
- Stand points come from the surface edges and the arm length (`standPointFor`). The working shoulder is in line
  with the target, and the toes clear the edge.
- Footsteps are planned from start to stand point.
- The grasp is chosen by the character engine's grasp solver (`chooseGrasp`, 72 candidates).
- The carry pose is derived from the arm proportions (`CUP_SCENARIO_RATIOS`) and held in the chest frame while
  walking.
- The place spot is on the target surface. It stays `placeMargin` inside its edges and is turned among
  `placeYawOffsets` for the best wrist.

| Run (`npm run motion -- scenario reference moved left --mode validation`) | Frames | Stages done | QC findings | After recovery |
|---|---|---|---|---|
| reference (table → counter, right hand) | 446 | 16/16 | 0 | 0 |
| moved (both surfaces moved, turned, other heights; other start) | 621 | 16/16 | 1 warning (pose pop, lowerleg01.R 13.8°) | 0 |
| left (left hand) | 419 | 16/16 | 0 | 0 |

**Measured in the reference run**

| Stage | Measure |
|---|---|
| stop-and-plant | feet 0.0 mm from their plan anchors |
| closure | five digits touching; friction needs 4.4 N per opposing contact (μ 0.5, safety 1.5) |
| carry-walk | max cup tilt 0.0° |
| place-lower | gap 0.0 mm, tilt 0.0°, 65 mm from the edge |
| recover / neutral | standing pose 0.000 mm from the neutral reference |

The moved variant carries with a 2.2° max tilt.

Build time is 8–17 s per run on the 4-vCPU container. `tests/motion-scenario.test.ts` checks:
- stages and verdict, contact kinds and place accuracy;
- stand-point clearance;
- both variants;
- bit-identical determinism (`trackHash`);
- the cache key.

## Visual diagnostics

`npm run motion -- sheet reference moved left --mode validation` renders track frames headless in Blender 5.0.1
Workbench (`src/engines/motion/blender/track_frames.py`). Bones are drawn as prisms, coloured by body, hand and foot;
the cup and the surfaces are drawn too. Only body-chain bones are drawn: face-rig bones drawn as sticks looked like a
forward-leaning head. ffmpeg tiles the frames into three sheets per run:

- **overview**: over the working shoulder, following the body;
- **hand**: a close view of the hand from approach to release;
- **gait**: the walk from the side.

The sheets were looked at for the three runs. They show:
- a readable stride with an upright trunk (measured lean ≈ 1°);
- the hand opening before contact and the fingers wrapping the cup;
- the cup upright in the carry, set down on the target surface;
- the fingers opening at release and the arm returning.

They are skeleton diagnostics, not renders of the body. Skinned bodies are the renderer integration of Part VI.

## Determinism and cache

- **Same machine.** Every generator and check is pure. No clock and no unseeded randomness reach a result. Two
  builds give bit-identical tracks: equal `trackHash`, which hashes every number as float64 bits, and equal JSON.
- **Cross-machine.** `tests/motion-scenario.test.ts` pins the `trackHash` of the reference cup track as recorded on
  the development container (x86-64, Node 22). CI runs the same test on a GitHub Actions runner (`ubuntu-24.04`,
  Node 22): a pass there is evidence of bit-identical tracks on a second machine with the same Node major version and
  the CC0 fixture rig. Other CPU architectures and Node versions are not tested, and Node's `Math` functions may differ
  in the last bit between them. The CI result is recorded in
  [deformation/TEMPORAL.md §8.4](../deformation/TEMPORAL.md).
- **Cache key.** `cupScenarioKey` covers:
  - the engine version and contract, the track schema and the generator version;
  - the skeleton fingerprint, the floor and the spec;
  - by value, the constants the generator reads: timing, ratios, gaits, locomotion constants, QC thresholds, the
    cup model, the grasp and interaction tolerances and poles, the recovery guard and the joint limits;
  - the module versions of grasp and interaction and the version of the character engine, whose grasp solver
    `chooseGrasp` calls. Constants of the character engine itself are covered only through its version.

  Names of outputs, the run mode and sheet settings are not inputs. The CLI records the key and the track hash in
  `report.json`. It always rebuilds, because a run takes seconds.

## Contracts and versions

| Item | Version |
|---|---|
| engine (`manifest.ts`) | 0.1.0, contract 1.0.0 |
| track schema | `fae.motion.track/1` |
| cup generator | `motion.scenario.cup@1.0.0` |

A change that alters the poses of the same spec must bump the generator version.

## Limits (not claimed)

- **No motion capture or reference data.** Gaits are procedural, and the QC thresholds are not calibrated against
  measured human motion.
- **No dynamics.** Balance is a static support-polygon check. Grip forces are a friction estimate, not a
  simulation. Nothing in the reference scenario is `physically-simulated`.
- **Primitives.** Pick, place and carry are implemented end to end. Pass, push, pull, support, door, drawer, button
  and lean are foundations: paths and contact plans without a scenario that exercises them.
- **One body end to end.** The reference scenario completes on e2e-01 (the CC0 fixture rig). Built on the rig exports
  of e2e-02 (tall, heavy) and e2e-03 (senior, petite) it stops at `grasp-choice`, reported as failed with the reason
  and every later stage `not-run`: on e2e-02 the solver places 36 of 72 variants, the arm realises 13 of them, and
  each of those puts the hand 23.5–32.8 mm into the table (20.6–41.0 mm over all 36); on e2e-03 all 72 variants are
  infeasible because the cup is 0.47 hand lengths across, outside the character engine's 0.1–0.4 range for cylindrical
  and wrap grasps. The walk to the table completes on both
  ([deformation/TEMPORAL.md §8.9](../deformation/TEMPORAL.md)). Records written before the end-of-part review fix,
  among them `docs/deformation/benchmarks/motion-track-part4.json`, leave `stop-at-surface` out of the failure path
  (15 stages, 13 failed required instead of 14); the deformation numbers in them are unaffected.
- **The run is not validated.** `GAITS.run` is planned and synthesised, but no test and no scenario uses it. A
  session probe on the fixture rig (a straight 4 m path, `planFootsteps` and `synthesizeLocomotion`) gave a run
  with 7 frames of flight, the knees turning up to 16.2° per frame and the pelvis moving up to 15.3 mm per frame:
  over the bounds the walk is tested against (15° and 12 mm), and no bound for running exists. The same probe's
  walk gave 14.3° and 13 mm: the walk's 12 mm bound is met on the two tested paths, not on every path.
- **The gait ignores body volume.** Step width comes from the skeleton, not from thigh girth: on the generated
  bodies the inner thighs pass through each other while walking (the deformation engine corrects up to 17–38 mm
  there, and not smoothly, TEMPORAL §8.9).
- **No real-time and no GPU claim.** Every number above was measured on CPU in this container.
