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
| Walk on a ragdoll | `ragdoll-walk.ts` | A planned walk drives the pelvis and legs of the physics engine's ragdoll; the feet, the body above and a part on the belt are simulated. |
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
| largest knee change in one frame | 33.9° | 13.3° (terminal swing, ≈ 400°/s); 10.1° since engine 0.4.0 |
| largest pelvis height change in one frame | 40 mm | 11 mm |
| foot schedule continuity (sampled every 0.5 ms; the schedule only, not the solved foot: defect 4 below) | 54 mm jump | < 3 mm and < 1° |
| planted knee flexion, mean | — | 22.6° (standing 21.9°) |
| planted foot shortfall from its anchor | — | ≤ 1 mm |

The tests also cover a turning walk, and bit-identical determinism.

**Five defects of the planted foot, the hips and the swing** were fixed in engine 0.4.0
(`tests/motion-walk-run.test.ts`: a straight walk, the walk to the table of the reference scenario and a walk to a goal at
40°, on the three fixture bodies):

1. **The ball crept while the heel rose.** When the body passed obliquely over a planted foot, the ankle met its
   eversion limit (15°). The extra heel-off roll read that as missing dorsiflexion and kept rolling, up to 41°, and the
   clamped ankle swung the ball off its place.
   - **Fix.** Only the flexion the foot asks for counts towards the extra roll. The foot turns on its ball toward the
     next step as its heel rises, by at most `MAX_STANCE_PIVOT` (45°), so the ankle stays inside its range. Where an
     ankle still ends at a limit, the solve moves the ankle, not the loaded pivot (`PIVOT_HOLD_ITERATIONS`). The toes
     turn with the foot and stay out of the floor (`toesOnFloor`).
2. **The hips moved faster than the bound.** The bob, the planned drop and the list added up to more than 12 mm in a
   frame, on both hips and on all three bodies. The old test measured the right hip of one body.
   - **Fix.** `calmHips` scales the rise of the hips above their low envelope by one factor for the whole plan, so that
     neither hip moves faster than `HIP_VERTICAL_SPEED.walk` (0.35 m/s, 11.7 mm at 30 fps). The curve keeps its shape,
     and the hips are never planned higher than before.
3. **The swinging foot was too fast in the middle and dropped late.** It followed a smootherstep, whose top speed is 1.875
   times its mean, so the knee was thrown straight at the end of the swing: 14.8° to 18.9° in one frame. The old test
   allowed 15° and measured the straight walk of e2e-01 only.
   - **Measured on people.** In the 160 swings of the captured walk
     ([Thresholds against motion capture](#thresholds-against-motion-capture)) the ankle's top speed is 1.41 times its mean
     (95 % of the swings under 1.53), and the ankle is highest at 0.20 of the swing (0.13–0.27).
   - **Fix.** The foot follows a smoothstep (1.5 times), and its clearance is largest at 0.37 of the swing instead of 0.43.
4. **The foot jumped between its schedule and the ground.** The swing left from and arrived at the scheduled foot, while a
   planted foot stands where the ankle's limits put it: at each landing the foot moved up to 18 mm in one sample at 240
   samples a second. On the last step of a walk the forefoot slapped down 17 mm in one frame of 30 fps, rose again and then
   came down. Motion QC compares a planted foot with its lock and cannot see it.
   - **Fix.** The swing starts and ends at the pose that the planted foot really has at the lift and at the landing, a
     landing foot may use the whole range of its ankle while it stands on its heel, and the easing near full reach is gone
     at both ends of the swing. The hips' speed limit is now a mean over 1/30 s (`HIP_SPEED_WINDOW`), so a plan is the
     same at any frame rate.
5. **The planted knee stayed bent at push-off, 53° to 66°.** The pelvis was half way between the feet only after the
   double support, so each front foot landed far ahead of it (0.62–0.66 of the way from ankle to ankle) and the leg pulled
   the hips 66 mm down; and the heel rose to 22° only, so that it came down again before the lift.
   - **Measured on people.** The table below: 42 walkers have the hips midway as the foot lands, and their foot lifts at
     34° to 72°.
   - **Fix.** The pelvis is midway between the feet at each landing, and this engine's walk lifts its foot at 35°
     (`GAITS.walk`; the shared walk of the locomotion plan is unchanged), the heel rising over 1.5 times the shared window
     (`HEEL_RISE`).

| Largest value over the three walks, before → after | Bound | e2e-01 | e2e-02 | e2e-03 |
|---|---|---|---|---|
| loaded pivot off its place, mm | 1 | 15.6 → 0.0 | 12.3 → 0.0 | 22.9 → 0.0 |
| either hip's height change per frame, mm | 12 | 15.3 → 9.5 | 15.6 → 9.9 | 15.7 → 8.5 |
| either knee's turn per frame | 15° | 15.1° → 12.2° | 14.8° → 10.7° | 18.9° → 13.3° |
| sole below the floor, mm | 5 | 4.5 → 1.8 | 5.7 → 1.6 | 4.4 → 3.9 |

**Against people walking.** C. A. Fukuchi, R. K. Fukuchi and M. Duarte, "A public dataset of overground and treadmill
walking kinematics and kinetics in healthy individuals", PeerJ 6:e4640 (2018),
[doi:10.7717/peerj.4640](https://doi.org/10.7717/peerj.4640); data on figshare,
[doi:10.6084/m9.figshare.5722711](https://doi.org/10.6084/m9.figshare.5722711) (the paper states CC BY; the figshare
record leaves its licence field empty). The numbers come from its processed curves of 42 people, 24 young and 18 older,
walking overground at the pace they chose: 84 legs, one mean cycle each. The share ahead of the hips follows from the
thigh and shank angles, each segment taken as half a leg. The data stay outside the repository. In the rows marked "yes" the
test keeps every step of the straight walk inside the range of all legs.

| Measure | 42 walkers: min / median / 95 % / max | In the test | Straight walk, e2e-01 / e2e-02 / e2e-03 |
|---|---|---|---|
| share of the way from ankle to ankle ahead of the hips as a foot lands | 0.378 / 0.481 / 0.528 / 0.577 | yes | 0.50–0.55 / 0.50–0.53 / 0.50–0.54 |
| heel over ball at the lift (62 % of the cycle) | 33.5° / 55.5° / 65.5° / 71.8° | yes | 34.9–35.0° / 34.9–35.0° / 34.6–34.7° |
| toes up at the landing | 12.8° / 22.9° / 27.9° / 29.2° | yes | 13.9–14.0° / 14.0° / 13.8–14.0° |
| planted knee at the lift (62 %; here its largest flexion from landing to lift) | 15.8° / 36.6° / 46.0° / 51.0° | yes, ≤ 51.0° | 45.5° / 46.4° / 45.5° |
| ankle dorsiflexion in the stance | 5.7° / 14.0° / 18.9° / 21.9° | no | 15.4° / 15.3° / 15.5° |
| knee as the foot lands | −8.1° / 0.6° / 7.9° / 15.8° | no: **outside** | 20–25° / 20–25° / 20–24° |
| planted knee as the other foot lands (50 %) | −7.6° / 8.1° / 16.0° / 19.6° | no: **outside** | 43–44° / 45° / 42–44° |

**What stays: the walk goes on soft knees.** The planted knee does not straighten in mid-stance, and when the other foot
lands it is bent more than twice as far as any walker's. The cause is `LEG_REACH` and the pelvis plan: a leg reaches at
most 0.985 of its length, which alone is a knee of about 20°, and the hips are planned low enough for both legs. A reach of
0.995 was tried: the knee at the other foot's landing went down to 36–40° at best, and either the knees or the soles left
their bounds. A straighter walk needs a pelvis that rises over the planted leg, which is a change of the plan and not of a
constant. Only validation uses this walk (the cup scenario, the ragdoll walk, hair on a walking head); no production does.

### The run

The production run gait of the locomotion plan is a separate piece of work. This engine's `GAITS.run` is its own since
0.4.0: on a straight 10 m the shared parameters gave 116–131 steps a minute at 2.2–2.4 m/s, landed each foot flat and far
ahead, bent the planted knee to 78–85°, pushed the soles 8 to 12.5 mm into the floor and let the ball creep up to 6.4 mm.

**Source of the bounds.** R. K. Fukuchi, C. A. Fukuchi and M. Duarte, "A public dataset of running biomechanics and the
effects of running speed on lower extremity kinematics and kinetics", PeerJ 5:e3298 (2017),
[doi:10.7717/peerj.3298](https://doi.org/10.7717/peerj.3298); data on figshare,
[doi:10.6084/m9.figshare.4543435](https://doi.org/10.6084/m9.figshare.4543435) (the paper states CC BY; the figshare
record leaves its licence field empty). The data stay outside the repository. The numbers below were measured on the
markers and ground forces of the 31 runners whose files hold a trial at 2.5 m/s, the slowest speed of the set; changes
are taken over 1/30 s, one frame of a track. Each bound is the most extreme value of any runner, not a percentile.

| Measure | 31 runners at 2.5 m/s: min / median / max | Bound in the test | e2e-01 | e2e-02 | e2e-03 |
|---|---|---|---|---|---|
| hip joint, largest height change in 1/30 s | 27.1 / 35.6 / 42.4 mm | ≤ 42.4 mm, no lower bound | 23.2 mm | 23.9 mm | 21.1 mm |
| knee flexion, largest change in 1/30 s | 18.2° / 21.8° / 25.0° | ≤ 25.0°, no lower bound | 16.7° | 16.5° | 17.4° |
| knee of the planted leg, largest flexion | 30.3° / 43.1° / 59.9° | ≤ 59.9°, no lower bound | 58.3° | 58.1° | 57.9° |
| pelvis height range within a step, share of the stature | 4.02 % / 5.17 % / 6.82 % (68–124 mm) | 4.02–6.82 % | 77–82 mm | 84–86 mm | 64–69 mm |
| steps per minute | 144 / 161 / 184 | 144–184 | 165 | 157 | 178 |
| share of the time in flight | 0.20 / 0.27 / 0.41 | 0.20–0.41 | 0.35 | 0.35 | 0.35 |
| share of the stance ahead of the pelvis at landing | 0.252 / 0.309 / 0.354 | 0.252–0.354 | 0.28 | 0.27 | 0.28 |
| loaded pivot off its place; sole below the floor | — | 1 mm; 5 mm (the walk's) | 0.0; 1.4 mm | 0.0; 1.3 mm | 0.0; 4.2 mm |

**What the run does not meet.** Cadence, flight, landing place and pelvis range lie inside the runners' range. The change
of the hips and of the knee in a frame does not: it is smaller than that of the calmest of the 31 runners (27.1 mm, 18.2°)
on all three bodies, and the bounds say only that it is not above the liveliest one. The run is softer than a person's.

**Between frames.** At 240 samples a second a foot of this run used to move 22 mm (e2e-01) in the one sample of its landing;
with the swing that arrives at the real foot (defect 4 above) it moves at most 2.1 mm there and 1.5 mm at the lift, and in
a walk 0.3 and 0.9 mm. The test walks and runs e2e-01 and e2e-03 at 240 samples a second and bounds that jump at 3 mm.

The paper's own table 4 gives a stride of 1.86 ± 0.11 m at 80.8 ± 4.6 strides a minute at 2.5 m/s, which the measured
cadence agrees with. The bodies run at 2.18, 2.26 and 2.04 m/s (Froude 0.6). The runners are 1.63–1.87 m tall; the
range is scaled by stature because e2e-02 (1.93 m) and e2e-03 (1.53 m) lie outside that.

**Near the edge of the range:** the planted knee bends 58°, more than most of the runners' (95 % of their legs stay under
53°). A track's ankle may dorsiflex 20° (`JOINT_LIMITS`; the runners reach 18–29°), so the heel rises early and the knee
takes up the difference. The hips sink 0.085 of a leg length into each stance: with 0.1 the knee reached 63°, and with
0.08 the pelvis of e2e-03 moves less than any runner's. The run is a validation gait and is used by no scenario.

### The walk on the ragdoll

`ragdollWalk` (`ragdoll-walk.ts`) puts a planned walk of two steps or more on the physics engine's pose-holding ragdoll.
The pelvis and the legs follow the plan (kinematic); the body above them, the feet and a 0.25 kg part on the belt are
simulated. Each foot is a hindfoot carried by the ankle and toes on a hinge at the ball line, so the toes stay on the
ground while the heel rises; the foot anchors of the physics engine hold the toes.

| 1.2 m (3, 3 and 4 steps), with foot anchors | Limit | e2e-01 | e2e-02 | e2e-03 |
|---|---|---|---|---|
| P02 foot in the ground: resting | 5 mm | 0.04 mm | 0.02 mm | 0.08 mm |
| P02 foot in the ground: peak | 20 mm (warning) | 1.32 mm | 1.47 mm | 1.20 mm |
| F02 drift within a stance | 10 mm | 0.10 mm | 0.14 mm | 0.30 mm |
| F03 released foot from its track | 10 mm | 0.41 mm | 0.47 mm | 0.34 mm |
| belt part from its place | 1 mm | 0.002 mm | 0.003 mm | 0.002 mm |

F01 (the sole at the end, ≤ 5 mm) passes on all three. Without anchors F01 to F03 pass as well: driven legs already hold
the feet.

Every planted interval ends at the plan's lift and starts again after its landing. P10 compares a foot with the first
place it was planted at, so it reads the stride itself (1200 mm) as a slide and fails by construction. **Decision:** for a
foot that steps, F02 takes the place of P10: the same drift under the same 10 mm limit, taken stance by stance
([FOOT_ANCHORING.md](../physics/FOOT_ANCHORING.md)). The gate of the walk is P02, F01 to F03 and the part on the belt; P10
is printed and recorded, and counts only for the standing bodies. The legs are driven, so the feet do not
carry the body's weight here: standing loads were judged on the standing ragdolls. Record:
`docs/physics/benchmarks/feet.json`, cases `<body>-walk`; tests: `tests/physics-feet.test.ts`.

## Motion QC and recovery

`motionQc` runs 15 deterministic checks over a track: structure, foot slide, foot drift, penetration, joint limits,
pose pops, root speed, contact gaps, attachments, unsupported objects, objects moving by themselves, and stages.
Failing frames are grouped into runs and graded against `MOTION_QC_THRESHOLDS`.

**Where the thresholds stand.** Every threshold has a note in `MOTION_QC_THRESHOLD_NOTES`. All but two are provisional:
engineering starting values, not yet calibrated on reference motion (`MOTION_QC_PROVISIONAL`). Those that free motion
capture can judge were compared with it ([below](#thresholds-against-motion-capture)). A comparison is not a calibration:
captured motion crosses most of them, so fitting them to it would relax them, and none was relaxed.

| Threshold | Value | Provisional |
|---|---|---|
| foot slide (warning / error) | 2 / 5 mm per frame | yes; compared, stricter than a capture |
| foot drift from lock | 10 / 25 mm | yes; compared, stricter than a capture |
| sole penetration | 5 / 10 mm | yes: a real foot does not enter the floor, so a capture shows its own error there |
| joint limit excess | 2° / 8° | 2°: no (the anatomy tolerance). 8°: yes; compared, stricter than captured running |
| pose pop | more than max(12°, 3 × the median of its neighbourhood) | yes; compared, stricter than a capture |
| pelvis speed | 4 m/s | yes; compared, captured running stays under it |
| geometric contact gap | 5 mm after a soft-tissue allowance (palm 15 mm, fingertip 6 mm) | yes: the captures hold no reach and no touch |
| attachment error | 1 mm | no: a kinematic attachment is exact |
| support tolerance; an object that stays still | 5 mm; 0.5 mm | yes: the captures hold no objects |

### Thresholds against motion capture

**Data.** 100STYLE: I. Mason, S. Starke and T. Komura, "Real-Time Style Modelling of Human Locomotion via Feature-Wise
Transformations and Local Motion Phases" (2022), [doi:10.1145/3522618](https://doi.org/10.1145/3522618); data on
Zenodo, record [8127870](https://zenodo.org/records/8127870). The record states the licence as `cc-by-4.0` (Creative
Commons Attribution 4.0 International). The archive itself holds no licence file, so the record is the only place where
it stands. The data are not in this repository; what is here are measurements of three of its files (`Neutral_FW`,
`Neutral_FR`, `Neutral_ID`, described there as "Normal walking"): one person walking forward, running forward and
standing, cut as the archive's own frame list says.

**Method.** Every second frame of the 60 fps clips, so that a frame is one of a 30 fps track. The floor height and the
heel and ball points of the soles come from the standing clip. A foot is in contact while its lowest point is within
30 mm of the standing floor and its slower pivot moves slower than 0.5 m/s for at least four frames; the loaded pivot
is the heel, the ball or the better of the two by the pitch of the foot, as in motion QC; the lock is the median place
over the flat frames. Slide, drift and pops are then the formulas of `qc.ts`. A capture has errors of its own (marker
and solver noise, a skeleton without soft soles), so these ranges are upper limits of what the person did.

| Measure | Threshold (warning / error) | Walking, 118.6 s: median / 95 % / 99 % | Share over | Running, 64.5 s: median / 95 % / 99 % | Share over | Result |
|---|---|---|---|---|---|---|
| foot slide, mm per frame | 2 / 5 | 0.2 / 5.9 / 8.3 | 21.1 % / 8.0 % | 0.8 / 9.0 / 11.1 | 35.7 % / 18.7 % | stricter than a capture; kept |
| foot drift, mm | 10 / 25 | 1.9 / 13.7 / 29.0 | 10.7 % / 1.2 % | 1.4 / 21.6 / 31.6 | 16.3 % / 3.4 % | stricter than a capture; kept |
| sole depth, mm | 5 / 10 | 6.4 / 11.5 / 12.5 | 59 % / 20 % | 3.2 / 11.2 / 13.4 | 35 % / 8.9 % | cannot be judged |
| pelvis speed, m/s | – / 4 | 0.73 / 1.09 / 1.17 (max 1.27) | 0 | 1.43 / 1.86 / 2.03 (max 2.24) | 0 | holds |

| Measure | Threshold | Walking | Running | Result |
|---|---|---|---|---|
| pose pop, degrees per frame | 12 and 3 × the median around it | 67 findings, mostly toes; largest change: toes 27.6, ankle 12.8, knee 12.5 | 131 findings; toes 46.6, knee 16.9, ankle 16.2 | stricter than a capture; kept |
| joint limit excess | 2° / 8° | none: knee 0.3–67.3°, ankle −25.8–16.7° | the ankle dorsiflexes 34.5°, 14.5° past its 20°; knee 7.9–87.5° | stricter than captured running; kept |

**What it says about the walk's own bounds.** The captured hips rise and fall by at most 5.7 mm per frame at 0.73 m/s;
this engine's walk is faster (1.22–1.38 m/s) and stays under 12 mm. The captured swings also set how evenly the engine's
foot travels ([Locomotion](#locomotion)). The captured person is one adult in one style: the comparison shows which
thresholds real motion crosses, not what every person does.

**Thresholds that would be too strict for a recorded person** (slide, drift, pops on the toes, the ankle in a run) are
kept on purpose: they judge generated motion, which has no measurement noise. A captured clip put through motion QC
would need its own thresholds.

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
- **Since engine 0.4.0** the e2e-03 walk no longer creeps, so no cup track needs a re-lock; the numbers above are the
  tracks of engine 0.3.0. The rules stay for tracks from elsewhere, and the synthetic cases test them.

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
  - A body whose cup would walk into the surface it takes the cup to raises it before it gets there (1.2.0): `hover`
    (50 mm) above the top within `carryRaise` (0.8 s), the elbow out to the side so that the wrist keeps the cup upright.
    It goes back over the edge at that height.
- Every stage with the hand near a surface measures it against both surfaces, and fails when it is more than 1 mm inside one.
- The place spot is on the target surface. It stays `placeMargin` inside its edges and is turned among
  `placeYawOffsets` for the best wrist.

| Run (`npm run motion -- scenario reference moved left --mode validation`) | Frames | Stages done | QC findings | After recovery |
|---|---|---|---|---|
| reference (table → counter, right hand) | 446 | 16/16 | 0 | 0 |
| moved (both surfaces moved, turned, other heights; other start) | 621 | 16/16 | 0 | 0 |
| left (left hand) | 419 | 16/16 | 0 | 0 |

**Measured in the reference run**

| Stage | Measure |
|---|---|
| stop-and-plant | feet 0.0 mm from their plan anchors |
| closure | five digits touching; friction needs 4.4 N per opposing contact (μ 0.5, safety 1.5) |
| carry-walk | max cup tilt 0.0° |
| place-lower | gap 0.0 mm, tilt 0.0°, 65 mm from the edge |
| recover / neutral | standing pose 0.000 mm from the neutral reference |
| motion QC, the whole track | foot slide 0.007 mm per frame (1.84 before engine 0.4.0), foot drift 0.006 mm (7.76), foot below the floor 1.41 mm (3.47) |

The moved variant carries with a 2.2° max tilt.

**On the three end-to-end bodies** (scenario 1.2.0). All three specs were run on the rig fixtures of
`tests/fixtures/motion` (`npm run motion -- scenario reference moved left --mode validation --body <id>`;
`tests/motion-scenario.test.ts` and `tests/motion-grasp-bodies.test.ts` run the same nine). Recovery had nothing to do on
any of them.

| Body | Spec | Frames | Stages done | Grasp | QC findings | Generator | Track hash |
|---|---|---|---|---|---|---|---|
| e2e-01 standard | reference | 446 | 16/16 | cylindrical, tilt 30°, standing | 0 | `@1.2.0` | `591fac828c2bbd5531540503` |
| e2e-01 standard | moved | 621 | 16/16 | cylindrical, tilt 30°, standing | 0 | `@1.2.0` | `a7ff4b970437574c948d1d15` |
| e2e-01 standard | left | 419 | 16/16 | cylindrical, tilt 30°, standing | 0 | `@1.2.0` | `e85da56870af546335435d92` |
| e2e-02 tall, heavy | reference | 466 | 16/16 | cylindrical, tilt 15°, knees bent 152 mm | 0 | `@1.2.0+adapted` | `ea2fe9f09c8f6a5234c59fd4` |
| e2e-02 tall, heavy | moved | 636 | 16/16 | cylindrical, tilt 15°, knees bent 101 mm | 0 | `@1.2.0+adapted` | `5a6a60b65dcde6647e8a6432` |
| e2e-02 tall, heavy | left | 410 | 16/16 | cylindrical, tilt 15°, knees bent 152 mm | 0 | `@1.2.0+adapted` | `8fdfb27fbf066c52c36ece4d` |
| e2e-03 senior, petite | reference | 434 | 16/16 | large-diameter, tilt 15°, standing | 0 | `@1.2.0+adapted` | `f9fbfa12794b720f0a6a28a0` |
| e2e-03 senior, petite | moved | 613 | 16/16 | large-diameter, tilt 15°, standing | 0 | `@1.2.0+adapted` | `347bfa48f0d1433adb34d70c` |
| e2e-03 senior, petite | left | 409 | 16/16 | large-diameter, tilt 15°, standing | 0 | `@1.2.0+adapted` | `4adc287c3fa80bddaf514ef3` |

Before 1.1.0 the reference runs stopped at `grasp-choice` on e2e-02 and e2e-03 (91 and 84 frames on the rig exports).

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
  and the approach rises on the least higher arc that keeps them out, 80 mm (scenario 1.1.0; 100 mm in `moved`, where the
  60 mm arc went 12.4 mm in). The digits then stay at least 6.2 mm clear of the table on the reference approach, and
  0 mm in on every stage.
- The centre of mass stayed 88.8 mm inside the support polygon at the grip.

**What the moved and left specs found (1.2.0).** Until engine 0.4.0 only e2e-01 ran them. On e2e-02 both complete with
no finding. On e2e-03 `moved` failed 2 of 16 stages: the carry pose is derived from the arm, so this body carries the cup
lower than the tops it takes it to.
- **moved.** The cup walked 55 mm into the edge of the 0.95 m shelf. The transfer started 42 mm inside it with the wrist
  13.9° off, because the elbow stayed down and the forearm rose steeply, and the hand came back through the shelf.
- **reference and left.** The cup went 8.8 and 10.0 mm into the edge of the 0.90 m counter at the end of the walk. No stage
  measured the cup against the surface while it was carried, so all 16 stages passed.
- **Now.** The cup comes up 42 mm (reference, left) and 92 mm (moved), the wrist stays within 0.1° in the carry walk, and
  `carry-walk` fails when the cup enters the surface (`cupClearanceMm`).

**QC of the walks.** Under engine 0.3.0 the e2e-03 reference run had 11 warnings, all in the walks: foot slides up to
4.5 mm per frame, foot drifts up to 20.1 mm and knees that turned up to 18.9° in one frame; six stayed after recovery.
None is left ([Locomotion](#locomotion)).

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
| engine (`manifest.ts`) | 0.4.0, contract 1.1.0 |
| track schema | `fae.motion.track/1` |
| cup scenario (`MOTION_SCENARIO_VERSION`) | 1.2.0 |
| recovery (`MOTION_RECOVERY_VERSION`) | 1.2.0 (the re-lock edge check, weighed against the slide the run removes) |
| cup generator ids | `motion.scenario.cup@1.2.0` (tracks the 1.0.0 rules make), `motion.scenario.cup@1.2.0+adapted` (tracks that needed a rule of 1.1.0 or 1.2.0) |
| interaction, grasp, objects (`motion-cup`) | 1.1.0 |
| character grasp strategy `large-diameter` | 1.0.0 (grasp engine 1.0.0 unchanged) |

A change that alters the poses of the same spec must bump the generator version. 1.2.0 does: every walk changed with
the planted foot and the hips ([Locomotion](#locomotion)), so every track and every cache key is new, on every body. The
frame counts and the footstep plans are the same. A track is stamped `+adapted` when it needed a rule that 1.0.0 did
not have: a knee bend, a grip the stricter acceptance changed, a finger brought out of the table, a versioned grasp
strategy, a raised approach arc, a bend at the place (all 1.1.0), or a cup raised on the way (1.2.0). Tracks written by
1.0.0 and 1.1.0 keep their ids `motion.scenario.cup@1.0.0` and `@1.1.0`.

## Limits (not claimed)

- **Little reference data.** Gaits are procedural. The run's cadence, flight, landing place and pelvis range lie inside
  those of 31 runners; its hips and knees change less in a frame than any of them, and its planted knee bends nearly as far
  as the most bent one (58° of 60°, [The run](#the-run)). The walk lands, lifts and rolls its feet within the range of 42
  walkers, but its planted knee is bent about 44° when the other foot lands, where theirs is at most 20°
  ([Locomotion](#locomotion)). Motion QC was compared with one captured person walking and running; its thresholds stay
  provisional but for two.
- **No dynamics.** Balance is a static support-polygon check. Grip forces are a friction estimate, not a
  simulation. Nothing in the reference scenario is `physically-simulated`.
- **Primitives.** Pick, place and carry are implemented end to end. Pass, push, pull, support, door, drawer, button
  and lean are foundations: paths and contact plans without a scenario that exercises them.
- **Three bodies end to end, three specs.** The reference, moved and left specs complete on e2e-01, e2e-02 and e2e-03
  (tables above). Other surfaces, heights and bodies are not tested.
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
- **The short body still swings its knee fast.** On e2e-03 a knee turns up to 14.5° in one frame. The pose-pop rule
  (12° and three times the frames around it) does not report it, because the frames around it turn nearly as fast. The
  captured walk's largest knee change is 12.5°, at a slower walk (0.73 against 1.22 m/s).
- **The large-diameter range is a solver measurement, not a human reference.** The upper bound of 0.5 hand lengths
  comes from the sweep below, made with the character engine's own adaptive closing. No grip measurement of real hands
  backs it.
- **Fixtures, not rig exports, in the tests.** The rig fixtures round the rest matrices to 6 decimals, so their track
  hashes differ from runs on the full rig exports.
- **The run is a validation gait.** It is tested on three bodies against observed ranges ([The run](#the-run)); no
  scenario uses it, and it has no change between walk and run. Production's run gait is separate.
- **The walk on the ragdoll carries no weight on its feet.** The legs are driven ([above](#the-walk-on-the-ragdoll)).
- **The gait ignores body volume.** Step width comes from the skeleton, not from thigh girth: on the generated
  bodies the inner thighs pass through each other while walking (the deformation engine corrects up to 17–38 mm
  there, and not smoothly, TEMPORAL §8.9).
- **No real-time and no GPU claim.** Every number above was measured on CPU in this container.
