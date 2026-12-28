# Motion engine — Stage III Part IV

Stage III Part IV is work inside global stage 4.

Character motion for **validation**. The engine builds motion tracks (per-frame bone rotations, root placement,
foot plants, contacts, object poses and attachments) for a MakeHuman-rigged generated body. It also checks those
tracks with deterministic motion QC. Engine summary and public interface: [docs/engines/motion.md](../engines/motion.md).
Contact kinds and the grasp lifecycle: [INTERACTION.md](INTERACTION.md).

## Status and safety

- **Validation only.** No production stage calls the engine: `PRODUCTION_STAGES_USE_MOTION`
  (`src/engines/motion/modes.ts`) reads the manifest's `activation.production`, which is `false`. The engine is listed
  in `ENGINES` (`src/pipeline/engines.ts`); its manifest (`src/engines/motion/manifest.ts`) says `required: false` and
  `activation: { switch: 'run-mode', env: 'FAE_MOTION', production: false, opensWith: 'docs/motion/README.md' }`.
  Turning it on for productions is one reviewed change of the manifest with a version bump, after renderer
  integration of motion tracks exists (the activation path of
  [ADR-048](../production/adr/ADR-048-engine-activation.md)).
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

**Recovery 1.1.0: re-lock edges.** A run of re-locked frames is also judged where it meets a frame of the same plant
that it leaves as it was. If the foot would slide there more than the 2 mm warning threshold and more than 0.5 mm
(`RECOVERY_GUARD_MM`) beyond its slide before, the whole run is put back and reported as skipped, with the slide.
- **Why.** A foot that creeps off its lock, and whose later frames cannot be re-locked (they would push the foot into
  the floor), took the whole creep in one step. On the e2e-03 walk the slide into frame 16 went from 1.8 to 6.7 mm
  per frame and the slide into frame 45 from 2.9 to 8.5 mm per frame: two errors (frame 16, frames 45–48) where the
  input QC had none.
- **What it changes.** Only runs with such an edge. Every e2e-01 track (reference, moved, left; fixture and rig
  export) and the e2e-02 track recover bit for bit as before; `tests/motion-qc.test.ts` has the synthetic case
  (9.5 mm/frame error before, the 3 mm/frame warning left after).

**Recovery 1.2.0: the edge weighed against the run.** 1.1.0 judged the edge alone, so it could keep a slide error
that the re-lock would have turned into a warning. A run whose edge fails the bound above is now still applied when it
removes more slide than it adds: over the slides it changes (into its first frame, between its frames, into the frame
after it) the slide it takes away exceeds the slide it adds by more than 0.5 mm per frame, and the worst of those
slides falls, so the largest slide there and its severity can only go down (a smaller finding the edge step makes is
listed as introduced). Otherwise it is put back as in 1.1.0, and the skip reason gives both sums and the worst slide
before and after.
- **The case.** A foot that jumps 6 mm off its lock (an error), comes 3 mm back and stays 2.5 mm off: re-locking the
  two flagged frames removes 9 mm per frame of slide and adds 2 (the step into the next frame goes from 0.5 to 2.5 mm
  per frame, a warning). 1.1.0 left the error; 1.2.0 applies the re-lock and QC passes with that one warning
  (`tests/motion-qc.test.ts`).
- **What it changes.** Only runs that 1.1.0 put back. The two on the e2e-03 walk are still put back (they remove 3.3
  and 5.6 mm per frame of slide and add 4.9 and 5.6; the worst slide would rise from 2.1 to 6.7 and from 3.2 to 8.5),
  as is the creep case above (removes 9.0, adds 9.0). Every e2e-01 track, the e2e-02 track and the e2e-03 track and
  recovered track are the same bit for bit as under 1.1.0.

## Reference scenario

`cupScenario(skeleton, ground, spec)` builds the whole interaction from a spec of surfaces, the cup, a start pose and
a hand.

**Nothing is a hard-coded position.**
- Stand points come from the surface edges and the arm length (`standPointFor`). The working shoulder is in line
  with the target, and the toes clear the edge.
- Footsteps are planned from start to stand point.
- The grasp is chosen by the character engine's grasp solver (`chooseGrasp`, 72 candidates).
  - A body that cannot take the cup standing tries up to four knee-bend levels of 72 candidates each (1.1.0,
    [INTERACTION.md](INTERACTION.md#what-110-adds-interaction-110-grasp-110-scenario-110)).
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

**On the three end-to-end bodies** (scenario 1.1.0). The reference spec was run on the rig fixtures of
`tests/fixtures/motion` (`npm run motion -- scenario reference --mode validation --body <id>`, and
`tests/motion-grasp-bodies.test.ts`).

| Body | Frames | Stages done | Grasp | QC findings | After recovery | Generator | Track hash |
|---|---|---|---|---|---|---|---|
| e2e-01 standard | 446 | 16/16 | cylindrical, tilt 30°, standing | 0 | 0 | `@1.0.0` | `c55e1ecc199944e7534d35c6` (unchanged) |
| e2e-02 tall, heavy | 466 | 16/16 | cylindrical, tilt 15°, knees bent | 0 | 0 | `@1.1.0` | `7834f544f1a5628a5aef08c1` |
| e2e-03 senior, petite | 434 | 16/16 | large-diameter, tilt 15°, standing; approach arc 80 mm | 11 warnings, all in the walks | 6 warnings, all in the walk to the table | `@1.1.0` | `1b62d15fc387f8169d471f18` |

Before 1.1.0 the same runs stopped at `grasp-choice` on e2e-02 and e2e-03 (91 and 84 frames on the rig exports).

**e2e-02: knee bend.**
- The bend: the pelvis 151.7 mm lower and 160 mm back, ankles at 17.9°, centre of mass 51.8 mm inside the support
  polygon. 288 variants were tried and 2 were acceptable.
- The open hand: the ring finger moved 8° and the little finger 14° toward the middle finger. The digits (capsules,
  fingertips included) went 0 mm into the table on every stage; the closest was 0.49 mm clear, on the approach and
  the pre-grasp.
- The grip: five digits touching; the cup 1.64 mm into the fingers' capsules (≤ 3 mm allowed).
- The place: the knees also bend at the counter (50.6 mm, 10 mm back, centre of mass 115.1 mm inside).

**e2e-03: large-diameter wrap.**
- The cup is 0.47 hand lengths across for this hand. 72 variants were tried and 3 were acceptable.
- The grip: five digits touching; the cup 0.16 mm into the capsules.
- The approach: on the 60 mm arc of 1.0.0 the middle fingertip went 1.63 mm into the table's front edge (frame 94).
  The 1.0.0 stage measure sampled the bone heads only and read 0 mm. The stage measure now uses the digit capsules,
  and the approach rises on the least higher arc that keeps them out, 80 mm (scenario 1.1.0). The digits then stay
  at least 6.2 mm clear of the table on the approach, and 0 mm in on every stage.
- The centre of mass stayed 88.8 mm inside the support polygon at the grip.

**e2e-03 QC.**
- The 11 warnings come from the walks. They are foot slide and drift of foot.L (2.1–4.5 mm per frame, 17.8–20.1 mm)
  and knee and toe pops, in frames 14–51 of the walk to the table, plus one 12.8° knee pop at frame 288 of the carry
  walk.
- The walk to the table is built before the grasp and is the same as before 1.1.0. The same 10 walk warnings were
  reported then.
- Recovery smooths the walk's pops (four resolved; the toe pop at frame 50 goes from 17.3° to 16.0° and stays) and
  the carry-walk pop. It does not re-lock foot.L on frames 14–15 and 43–44 (recovery 1.1.0 and 1.2.0 above): the
  re-lock would have moved the creep into one step of 6.7 and 8.5 mm per frame. Six warnings remain, no error: the three
  foot-slide and two foot-drift warnings of the walk, as in the input, and the toe pop.

Build time is 8–17 s per run on the 4-vCPU container. On the other bodies it was 9.5–29.6 s (e2e-03) and 33.7–76.9 s
(e2e-02: four levels of 72 variants), measured while other jobs shared the CPU. `tests/motion-scenario.test.ts` checks:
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

`--body <rig fixture>` runs the same on e2e-02 or e2e-03, and `--out <dir>` writes somewhere other than
`output/_motion`. The 1.1.0 sheets of e2e-02 and e2e-03 (reference spec) were looked at. They show:
- e2e-02 crouching with the hips back while the hand closes on the cup, upright again after the lift;
- the open fingers spread above the table;
- the petite hand's fingers round the cup from closure to release;
- e2e-03 lifting the cup, carrying it upright to the second surface, setting it down and standing back to neutral.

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
    cup model, the grasp and interaction tolerances and poles, the recovery rules' version and guard and the joint
    limits;
  - the support adduction limit, the knee-bend constants and the pre-grasp sampling (1.1.0);
  - the module versions of grasp and interaction and the version of the character engine, whose grasp solver
    `chooseGrasp` calls;
  - by value, the character engine's grasp engine version, the grasp strategies the cup's affordances list and the
    working limits of their grasp classes (`cylindrical`, `wrap`, `large-diameter`; `power-cylindrical`,
    `power-large-diameter`). Other constants of the character engine are covered only through its version.

  Names of outputs, the run mode and sheet settings are not inputs. The CLI records the key and the track hash in
  `report.json`. It always rebuilds, because a run takes seconds.

## Grasp on a small hand

`large-diameter` has its own grasp class, `power-large-diameter`, with a working range of 0.4–0.5 hand lengths
(props.ts `GRASP_LIMITS`; one-hand mass 2 kg, an estimate).

- **The lower bound** is where `power-cylindrical` ends.
- **The upper bound** is measured. A session sweep ran the character engine's solver on a cylinder with the strategy
  unbounded. It measured, for each aperture, the largest angle round the axis (from the palm contact) that a finger
  reaches. The thumb was not counted.

| Aperture (hand lengths) | 0.30 | 0.36 | 0.40 | 0.44 | 0.47 | 0.50 | 0.52 | 0.54 | 0.56 | 0.58 | 0.60 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| reference hand 0.19 m | 143° | 112° | 111° | 132° | 118° | 123° | 120° | 117° | 114° | 112° | 109° |
| e2e-01 | 137° | 119° | 132° | 112° | 119° | 109° | 111° | 108° | 105° | 103° | 100° |
| e2e-02 | 136° | 119° | 114° | 113° | 113° | 114° | 111° | 98° | 109° | 103° | 100° |
| e2e-03 | 134° | 118° | 132° | 124° | 119° | 109° | 111° | 106° | 106° | 103° | 100° |

- **Reading the sweep.** The fingers alone wrap past the solver's opposition angle (`OPPOSED` −0.3, about 107°) on
  all four hands up to 0.52. At 0.54 two hands fall below it (98° and 106°), so the class ends at 0.5.
- **Wider apertures.** The solver still calls grips plausible up to 0.74–0.84 hand lengths, but past about 0.6 only
  because the thumb lands behind the palm, so those are not used.
- **Unchanged results.** The character engine's results for its own objects are unchanged. A session comparison
  covered 192 cases: 8 interaction objects × their intents × 16 hands (reference hands of 0.15–0.235 m and the rig
  hands of the three bodies). The solution, the grip record and the grasp scene were identical before and after.
- **The cup.** On `motion-cup`, 32 cases were compared (3 intents × the hands that fit them). The 16 cases that were
  plausible before keep the same plan, hand, metrics and issues. The 12 that become plausible are hands for which
  the cup is 0.41–0.47 hand lengths (reference hands of 0.15 and 0.17 m, and e2e-03). The 4 e2e-02 cases stay
  infeasible for the affordance as defined. In the scenario the solver places turned and tilted variants of it for
  e2e-02, which took tilt 15°.

## Contracts and versions

| Item | Version |
|---|---|
| engine (`manifest.ts`) | 0.3.0, contract 1.0.0 |
| track schema | `fae.motion.track/1` |
| cup scenario (`MOTION_SCENARIO_VERSION`) | 1.1.0 |
| recovery (`MOTION_RECOVERY_VERSION`) | 1.2.0 (the re-lock edge check, weighed against the slide the run removes) |
| cup generator ids | `motion.scenario.cup@1.0.0` (tracks the 1.0.0 rules make), `motion.scenario.cup@1.1.0` (tracks that needed a 1.1.0 rule) |
| interaction, grasp, objects (`motion-cup`) | 1.1.0 |
| character grasp strategy `large-diameter` | 1.0.0 (grasp engine 1.0.0 unchanged) |

A change that alters the poses of the same spec must bump the generator version. 1.1.0 is additive. A track is
stamped `@1.1.0` when it needed any 1.1.0 rule: a knee bend, a grip the stricter acceptance changed, a finger
brought out of the table, a versioned grasp strategy, a raised approach arc, or a bend at the place. Otherwise the poses are the 1.0.0 ones
bit for bit, and the track keeps `@1.0.0`. The e2e-01 track is bit-identical (`c55e1ecc…` on the fixture,
`a4e2f2baed7799ea0ebc4aac` on the rig export, both as before).

## Limits (not claimed)

- **No motion capture or reference data.** Gaits are procedural, and the QC thresholds are not calibrated against
  measured human motion.
- **No dynamics.** Balance is a static support-polygon check. Grip forces are a friction estimate, not a
  simulation. Nothing in the reference scenario is `physically-simulated`.
- **Primitives.** Pick, place and carry are implemented end to end. Pass, push, pull, support, door, drawer, button
  and lean are foundations: paths and contact plans without a scenario that exercises them.
- **Three bodies end to end, one spec.** The reference scenario completes on e2e-01, e2e-02 and e2e-03 (table above).
  Only the reference spec was run on e2e-02 and e2e-03; `moved` and `left` were run on e2e-01 only.
  - **Before 1.1.0.** On e2e-02 every standing grip put the hand 20.6–41.0 mm into the table. On e2e-03 every variant
    was infeasible: the cup is 0.47 hand lengths across, outside the 0.1–0.4 range of the cylindrical and wrap
    grasps.
  - **What fixes it.** The knee bend and the finger adduction fix e2e-02; the large-diameter wrap fixes e2e-03.
  - **The knee bend is kinematic.** Balance is the static support-polygon check, and nothing limits how fast the
    knees bend except the reach blend. The 18° ankle bound is the anatomy limit less a margin, not a measured human
    strategy.
  - **The adduction** is at most 20° per finger and acts only on the ring, little and index fingers.
  - Records written before the end-of-part review fix, among them
    `docs/deformation/benchmarks/motion-track-part4.json`, leave `stop-at-surface` out of the failure path (15 stages,
    13 failed required instead of 14); the deformation numbers in them are unaffected.
- **The walk on e2e-03 warns.** The walk to the table on the petite body has foot-slide, foot-drift and pop warnings
  (frames 14–51), with or without 1.1.0. Both the track and the recovered track pass QC with warnings only.
  - **The creep is the gait's.** foot.L's ball creeps 17.8 and 20.1 mm off its lock during heel-off (frames 13–21 and
    43–48). Recovery cannot remove it: re-locking the later frames would push the foot 5.5–9.0 mm into the floor,
    and re-locking only the first frames would put the creep into one step (recovery 1.1.0 leaves them as they
    were). This is the locomotion generator on this body, not the grasp, and it is not fixed here.
  - **Before recovery 1.1.0** the re-lock was applied and the recovered track had two foot-slide errors (6.7 mm at
    frame 16, 8.5 mm in frames 45–48).
- **The large-diameter range is a solver measurement, not a human reference.** The upper bound of 0.5 hand lengths
  comes from the sweep below, made with the character engine's own adaptive closing. No grip measurement of real hands
  backs it.
- **Fixtures, not rig exports, in the tests.** The rig fixtures round the rest matrices to 6 decimals, so their track
  hashes differ from runs on the full rig exports (e2e-02 `7b1f54e3ec46a43ba0190e73`, e2e-03
  `9db6da5595fc19798c06ad51` on the exports). Stages, grasps and QC findings are the same.
- **The run is not validated.** `GAITS.run` is planned and synthesised, but no test and no scenario uses it. A
  session probe on the fixture rig (a straight 4 m path, `planFootsteps` and `synthesizeLocomotion`) gave a run
  with 7 frames of flight, the knees turning up to 16.2° per frame and the pelvis moving up to 15.3 mm per frame:
  over the bounds the walk is tested against (15° and 12 mm), and no bound for running exists. The same probe's
  walk gave 14.3° and 13 mm: the walk's 12 mm bound is met on the two tested paths, not on every path.
- **The gait ignores body volume.** Step width comes from the skeleton, not from thigh girth: on the generated
  bodies the inner thighs pass through each other while walking (the deformation engine corrects up to 17–38 mm
  there, and not smoothly, TEMPORAL §8.9).
- **No real-time and no GPU claim.** Every number above was measured on CPU in this container.
