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
| Clearance | `clearance.ts` | How deep any part of the body is in a surface or an object, and the free arm held in front of the body where it would be. |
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
   - **Fix.** The height of the hips is planned over the whole track, so it comes down before the landing. Until engine
     0.4.0 the planned drop was a running maximum over ±0.1 s, averaged with a Hann window; now it is the curve under
     [The height of the hips](#the-height-of-the-hips).
   - **Swing feet.** A swinging foot beyond reach is pulled in with an exponential ease over the last
     `WALK_LEGS.swingSoftness` (4 %) of the leg, in a run `SWING_REACH_SOFTNESS` (1.5 %).
2. **Shadowed heel-off after a turn in place.** A start step right after a turn in place had its heel-off roll
   window covered by the previous landing's roll, so the whole pitch was released in one frame (ankle 44 mm, knee
   19.5°).
   - **Fix.** The two roll windows now share the stance time between landing and lift. The pitch scales with the
     window that is left (`footStateAt`).

| Measure (reference walk, e2e-01, 30 fps) | Before Part IV | Part IV | Engine 0.4.0 |
|---|---|---|---|
| largest knee change in one frame | 33.9° | 13.3° | 12.7° |
| largest pelvis height change in one frame | 40 mm | 11 mm | 8.0 mm |
| foot schedule continuity (sampled every 0.5 ms; the schedule only, not the solved foot: defect 4 below) | 54 mm jump | < 3 mm and < 1° | < 3 mm and < 1° |
| flexion of the planted knee, mean over the flat foot (standing) | — | 22.6° (21.9°) | 11.2° (8.0°) |
| planted foot shortfall from its anchor | — | ≤ 1 mm | ≤ 1 mm |

The tests also cover a turning walk, and bit-identical determinism.

**Six defects of the planted foot, the hips, the swing and the knees** were fixed in engine 0.4.0
(`tests/motion-walk-run.test.ts`: fifteen walks on the three fixture bodies, straight, diagonal, on a curve, with turns in
place, over a short way and of the longest steps):

1. **The ball crept while the heel rose.** When the body passed obliquely over a planted foot, the ankle met its
   eversion limit (15°). The extra heel-off roll read that as missing dorsiflexion and kept rolling, up to 41°, and the
   clamped ankle swung the ball off its place.
   - **Fix.** Only the flexion the foot asks for counts towards the extra roll. The foot turns on its ball toward the
     next step as its heel rises, by at most `MAX_STANCE_PIVOT` (45°), so the ankle stays inside its range. Where an
     ankle still ends at a limit, the solve moves the ankle, not the loaded pivot (`PIVOT_HOLD_ITERATIONS`). The toes
     turn with the foot and stay out of the floor (`toesOnFloor`).
2. **The hips moved faster than the bound.** The bob, the planned drop and the list added up to more than 12 mm in a
   frame, on both hips and on all three bodies. The old test measured the right hip of one body.
   - **Fix.** Neither hip joint is planned to move faster than `HIP_VERTICAL_SPEED` ([The height of the
     hips](#the-height-of-the-hips)); what the list moves one joint counts towards its speed.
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
     at both ends of the swing. The hips are planned on a grid of their own (`HIP_PLAN_RATE`), so a walk is the same at
     any frame rate.
5. **The planted knee stayed bent at push-off, 53° to 66°.** The pelvis was half way between the feet only after the
   double support, so each front foot landed far ahead of it (0.62–0.66 of the way from ankle to ankle) and the leg pulled
   the hips 66 mm down; and the heel rose to 22° only, so that it came down again before the lift.
   - **Measured on people.** The table below: 42 walkers have the hips midway as the foot lands, and their foot lifts at
     34° to 72°.
   - **Fix.** As a foot lands the pelvis is where both legs let it be equally high, close to midway, and this engine's
     walk lifts its foot at 45° (`GAITS.walk`; the shared walk of the locomotion plan is unchanged), the heel rising over
     1.7 times the shared window (`HEEL_RISE`).
6. **The walk went on soft knees.** With the five fixes above the knee was still bent 20–29° as a foot landed (42 walkers:
   at most 15.8°) and 42–49° on the planted leg as the other foot landed (at most 19.6°), and a body stood with 16–18°.
   Four causes:
   - **Standing.** `neutralStance` kept the hips at the height of the rest pose, whose feet stand apart, and put the feet
     under the hips. The hips are now as high as knees bent by `STANDING_KNEE` (8°) let them be.
   - **The reach of a leg.** `LEG_REACH` (0.985 of the leg) is a knee of about 20°. A walk now stands on legs as straight
     as in standing; `LEG_REACH` stays for the run.
   - **The heel.** The hips were planned for a flat foot. The ankle then met its limit and lifted the heel, and the leg
     had to fold. The plan now lifts the heel as far as a straight leg needs it, from `WALK_LEGS.rollFrom` (12°) on, and
     the hips follow. The heel rises with the cube of the time, so it is still low as the other foot lands, and goes on
     rising after the lift as people's does.
   - **The height of the hips.** It was the need of the worst leg, dilated and averaged, which kept the hips at the lowest
     place for the whole double support. It is now the curve below.

   Straighter legs also showed two moments at which the feet were too slow for them. A leg that is nearly straight folds
   far for every millimetre it gets shorter:
   - **The landing.** The foot took 0.35 of a step to come down flat, slowly at first, while the hips passed over it: the
     knee folded by up to 14.9° in the 1/30 s after a landing (walkers: at most 12.2° anywhere in a stance), and motion QC
     found a pop in the `moved` cup run. The walkers' foot has half of its landing pitch left at 0.09 of a step and 8 % at
     0.2. The walk's foot is now half way down at 0.09 and flat at 0.18 (`WALK_LEGS.footFlat`).
   - **The first step off a foot that has just turned in place.** It stands for 0.12 s, and its heel has half of that to
     rise: it did so at the pace of a full roll, and the straight knee folded 16.3° in 1/30 s (e2e-03). The heel of a walk
     now rises less, with the square of its time, so the foot leaves such a short stance nearly flat (at most 12.0°).

   Walks of the longest steps (0.72 of the leg) and walks at an angle had six defects of their own. No tested walk showed
   them until a cup run of e2e-02 landed on a closing knee of 18.9°:
   - **Steps longer than the longest.** Feet turned out of the path are apart along it too, so a walk at 40° took steps of
     up to 0.87 of the leg. The hips came down further for them, the closing foot landed on a knee of up to 24.5° and the
     sole of e2e-03 went 5.1 mm into the floor. `planFootsteps` now takes one step more instead, so no step of a walk is
     longer along the path than the longest of its gait.
   - **The end of a walk.** The hips had 0.19 m/s to rise to the height of standing and were still low as the closing foot
     landed: on three of the longest steps e2e-02 lands it on a knee of 15.6° with 0.19 m/s and of 13.2° with the 0.25 m/s they
     now have.
   - **Before a landing.** The hips came down for the swinging foot, the ankle of the planted one met its limit and lifted
     the heel, and the planted knee folded 31° deep over it and popped straight again. A straight leg rolls onto its ball
     from 12° on (`WALK_LEGS.rollFrom`), a bent one now only from 18.9° (`WALK_LEGS.dorsiflexion`; 95 % of the walkers stay
     under it). At 18° the heel of the longest steps still rose at once and came down again: by 2.5 mm where the hips come
     down as gently as they do now (3 m/s², `WALK_LEGS.landing`), and with 8 m/s² the knee of the other leg popped.
   - **The heel of the standing foot.** It is up as far as a straight leg needs it, then as far as the schedule says. Where
     the schedule took over, the heel rose six times as fast from one sample to the next, and the knee folded 13.5° in the
     frame after 0.3°. The two now meet as a smooth maximum.
   - **Setting off sideways.** A walk turned in place first only from 50° off the body's heading on. At 45 to 50° the ankle of
     the foot that the body passed over came to the end of its sideways range, and one edge of the sole of e2e-03 went up to
     6.9 mm into the floor. It turns first from 41° on (`WALK_LEGS.turnFirst`).
   - **Feet that cross.** A walk to one side sets one foot across the other. Where that was by more than 0.2 of the leg (up to
     0.38 on a way of 41° to a goal turned the other way), the body was further to the side of the landed foot than its ankle
     leans (15°): the foot came down on one edge and settled by 1 to 3.9 mm within 1/240 s as the body came over it.
     `planFootsteps` takes one step more where a step would cross the other foot by more than 0.16 (`WALK_LEGS.across`); one walk
     in six needs it. A single longest step at 36 to 41° off the heading, which also put the outer edge of the sole of e2e-03 up
     to 5.2 mm into the floor, is two steps now.
   - **The closing foot.** It took the heading half way between the two feet before it, so a walk of three or more steps that
     came in at 25 to 40° ended with one foot up to 10° off the goal's heading (14° where the goal is turned further). At the table this cost
     e2e-03 the reach of a counter of 1.0 m. It now turns to the goal's heading, by at most the turn of one walking step, a turn
     of 41 to 60° takes the last three steps instead of two, and the turn on the spot after them asks for each foot instead of
     the middle of the two. A foot may stay 8° off, a turn that is not worth two more steps.

   Two more were found between turns in place. A walk that starts out of a turn lifts the foot that has just turned: its heel
   rose before the other foot had landed, on a knee bent past any walker's (20.0°, e2e-01 and e2e-02). It now rises over at
   most twice the time since that landing (`sinceTurn` in `footStateAt`). And a foot that turns on its ball did so in proportion
   to its pitch and then stopped dead (its turning changed by up to 516° a second from one 1/240 s to the next, now by at
   most 129°); it eases into the whole turn, which it reaches at a pitch of 26° (`STANCE_PIVOT_PITCH`; a run at 33°).

   And the higher heel showed one at the lift. The foot goes on turning over its ball there (to 51° on e2e-01, before to 35°),
   which brings the toe joint down, so the toe tip scraped 41 to 124 mm along the floor. The tip now rises with the ball:
   it is 2 mm up after 7 to 9 mm of its way and 7 to 12 mm above the floor through the middle of the swing, on a straight,
   a diagonal and a curved walk. The toes bend up to 77° for it, those of the run up to 71°; the walkers' toes were not
   measured.

#### The height of the hips

Every sample of the plan gives a ceiling: the height at which the straighter of the two legs just reaches its foot. The
hips follow the highest curve that passes under all of them, falls by at most 0.35 and rises by at most 0.25 m/s
(`HIP_VERTICAL_SPEED`), and turns from one to the other within 0.1 s (`HIP_TURN`): `hipHeights` hangs a
parabola that ends in two straight lines on every ceiling and takes the lowest. Where the ceilings themselves fall or rise
steeply the curve passes a little below them. Over a crest it bends by at most 20 m/s² (`HIP_CREST`; the hips of the runners
[below](#the-run), a smooth wave of their height and cadence, turn at 8 to 22): where two ceilings met, the hips used to turn from
rising to falling between two samples.

Four details of a walk put its hips on the path of people's (`WALK_LEGS`; measured in the table below):

- **After a landing** they go on down for 14 % of a step, by 0.7 % of the leg, as the front knee takes the weight
  (`loading`).
- **From one walking step to the next** they rise more slowly than at the start and the end of a walk, by at most 0.033 of
  √(g · leg), about 0.1 m/s (`rise`).
- **After the middle of its step** the planted leg straightens from 8° to 5° of knee flexion (`straightening`). At one
  angle for the whole stance the hips were highest as they passed over the foot, 0.47–0.56 of the way through the step,
  and people's are highest at 0.59–0.71.
- **As a foot lands** they are 1.2 % of the step behind the place where both legs let them be equally high (`behind`).

The largest values over the walks of the test. Those of engine 0.3.0, and in the last two rows those before the sixth fix, were
measured on its first six walks; those of now on all fifteen.

| Largest value over the walks, before → now | Bound | e2e-01 | e2e-02 | e2e-03 |
|---|---|---|---|---|
| loaded pivot off its place, mm | 1 | 15.6 → 0.0 | 12.3 → 0.0 | 22.9 → 0.0 |
| either hip's height change per frame, mm | 12 | 15.3 → 9.9 | 15.6 → 10.8 | 15.7 → 9.0 |
| either knee's turn per frame | 15° | 15.1° → 12.8° | 14.8° → 12.8° | 18.9° → 14.7° |
| sole below the floor, mm | 5 | 4.5 → 2.3 | 5.7 → 2.0 | 4.4 → 4.2 |
| knee as a foot lands | 15.8° | 29.2° → 13.7° | 28.7° → 13.2° | 30.2° → 14.5° |
| planted knee as the other foot lands | 19.6° | 48.6° → 18.6° | 45.5° → 18.7° | 48.9° → 17.3° |

Between the frames (240 samples a second) a knee turns at most 14.7° and a hip rises or falls at most 11.0 mm in any 1/30 s.
Another 180 walks of 0.2 to 4.2 m, up to 60° off the body's heading and to goals turned by up to 180°, stay inside the same bounds
(knee at a landing at most 14.5°, at the other foot's 18.0°, hips 10.6 mm, a knee in any 1/30 s 14.7°, sole 4.6 mm). The largest
landing knee found lies outside both sets: 15.1° on e2e-03, on a walk of a single 0.35 m step to a goal turned by 120° or more
(the walkers' largest, and the bound of the test, is 15.8°).

**Between two samples of 1/240 s** the test holds six walks on each body (to the table, diagonal, 1.2 m at 20° turning back,
five of the longest steps, and one of the longest steps at 41°, also turning away from it): a heel that has left the floor does
not come down again (0.6 mm), and no point of a foot and neither hip jumps by more than 1 mm, the foot while it stands, lifts or
lands. A jump is how much further the point moves into one sample than into the two beside it. The fifteen walks and the 180 more
stay inside it too: a foot jumps by at most 0.8 mm, a hip by 0.5 mm, and a heel comes down again by 0.2 mm.

**Against people walking.** C. A. Fukuchi, R. K. Fukuchi and M. Duarte, "A public dataset of overground and treadmill
walking kinematics and kinetics in healthy individuals", PeerJ 6:e4640 (2018),
[doi:10.7717/peerj.4640](https://doi.org/10.7717/peerj.4640); data on figshare,
[doi:10.6084/m9.figshare.5722711](https://doi.org/10.6084/m9.figshare.5722711) (CC BY 4.0 by the paper and by figshare's
registration of the DOI; the figshare record leaves its licence field empty). The numbers come from its processed curves
of 42 people, 24 young and 18 older, walking overground at the pace they chose: 84 legs, one mean cycle each. The share
ahead of the hips follows from the thigh and shank angles, each segment taken as half a leg. The rows of the hips come
from the raw markers of 126 trials of the same people, 423 steps: the mean height of the four markers on the iliac
spines, against the same person's standing trial, as a share of the leg (the height of the marker over the trochanter),
one mean step for each of the 84 legs. A foot lands where its heel marker is farthest ahead of the sacrum (Zeni,
Richards and Higginson 2008, [doi:10.1016/j.gaitpost.2007.07.007](https://doi.org/10.1016/j.gaitpost.2007.07.007)). The
data stay outside the repository. In the rows marked "yes" the test keeps every step inside the range of all legs: every
landing of all fifteen walks for the two knees, the steps of the straight walk for the others.

| Measure | 42 walkers: min / median / 95 % / max | In the test | Straight walk, e2e-01 / e2e-02 / e2e-03 |
|---|---|---|---|
| knee as the foot lands | −8.1° / 0.6° / 7.9° / 15.8° | yes, ≤ 15.8° | 8.5–13.1° / 8.6–13.1° / 8.0–14.1° |
| planted knee as the other foot lands (50 %) | −7.6° / 8.1° / 16.0° / 19.6° | yes, ≤ 19.6° | 5.8–15.3° / 6.5–16.5° / 5.9–14.6° |
| largest flexion as the knee takes the weight (0–30 %) | 0.3° / 15.9° / 26.5° / 30.1° | yes, ≤ 30.1° | 25.0° / 27.7° / 24.8° |
| least flexion after it (25–50 %) | −8.8° / 2.5° / 10.0° / 18.0° | no | 5.1° / 5.1° / 4.2° |
| planted knee at the lift (62 %; here its largest flexion from landing to lift) | 15.8° / 36.6° / 46.0° / 51.0° | yes, ≤ 51.0° | 37.7° / 43.3° / 38.1° |
| toes up at the landing | 12.8° / 22.9° / 27.9° / 29.2° | yes | 13.9–14.0° / 14.8° / 14.3–14.4° |
| heel over ball as the other foot lands (50 %) | 3.7° / 10.8° / — / 20.1° | yes | 11.2–12.2° / 13.0–13.2° / 10.6–11.9° |
| heel over ball at the lift (62 % of the cycle) | 33.5° / 55.5° / 65.5° / 71.8° | yes | 40.3–42.9° / 43.7–44.2° / 40.6–43.5° |
| ankle dorsiflexion in the stance | 5.7° / 14.0° / 18.9° / 21.9° | yes | 13.7° / 15.3° / 12.4° |
| share of the way from ankle to ankle ahead of the hips as a foot lands | 0.378 / 0.481 / 0.528 / 0.577 | yes | 0.46–0.47 / 0.46 / 0.47–0.48 |
| hips: highest minus lowest within a step | 0.022 / 0.042 / 0.057 / 0.065 of the leg (18–58 mm) | yes | 0.023 / 0.024 / 0.023 |
| hips at a landing, against standing | −0.054 / −0.037 / −0.023 / −0.003 | yes | −0.027 / −0.034 / −0.029 |
| hips lowest, share of the step after the landing | 0.083 / 0.124 / 0.157 / 0.181 | yes | 0.12–0.14 / 0.13 / 0.13–0.15 |
| hips highest, share of the step | 0.586 / 0.636 / 0.692 / 0.712 | yes | 0.59–0.60 / 0.63 / 0.60–0.62 |
| hip joint, largest height change in 1/30 s (markers over the trochanters) | 6.6 / 11.0 / 15.7 / 16.5 mm | no (≤ 12 mm) | 8.1 / 8.7 / 8.1 mm |

The test reads the first two rows at the landing itself, between two samples of 1/120 s; the other rows are read from the frames
of 30 a second.

**What stays.** The knees bend deeper than most people's as a foot lands and as they take the weight, still inside the
range of the 42 walkers. The walkers were measured straight on, so the test applies every row but the first two to the
straight walk; on the other walks a knee takes the weight with up to 26.6° (on a curve, e2e-02). Only validation
uses this walk (the cup scenario, the ragdoll walk, hair on a walking head); no production does.

### The run

The production run gait of the locomotion plan is a separate piece of work. This engine's `GAITS.run` is its own since
0.4.0: on a straight 10 m the shared parameters gave 116–131 steps a minute at 2.2–2.4 m/s, landed each foot flat and far
ahead, bent the planted knee to 78–85°, pushed the soles 8 to 12.5 mm into the floor and let the ball creep up to 6.4 mm.

**Source of the bounds.** R. K. Fukuchi, C. A. Fukuchi and M. Duarte, "A public dataset of running biomechanics and the
effects of running speed on lower extremity kinematics and kinetics", PeerJ 5:e3298 (2017),
[doi:10.7717/peerj.3298](https://doi.org/10.7717/peerj.3298); data on figshare,
[doi:10.6084/m9.figshare.4543435](https://doi.org/10.6084/m9.figshare.4543435) (CC BY 4.0 by the paper and by figshare's
registration of the DOI; the figshare record leaves its licence field empty). The data stay outside the repository. The
numbers below were measured on the markers and ground forces of the 31 runners whose files hold a trial at 2.5 m/s, the
slowest speed of the set; changes are taken over 1/30 s, one frame of a track. Each bound is the most extreme value of
any runner, not a percentile.

| Measure | 31 runners at 2.5 m/s: min / median / max | Bound in the test | e2e-01 | e2e-02 | e2e-03 |
|---|---|---|---|---|---|
| hip joint, largest height change in 1/30 s | 27.1 / 35.6 / 42.4 mm | 27.1–42.4 mm | 30.5 mm | 31.9 mm | 28.4 mm |
| knee flexion, largest change in 1/30 s | 18.2° / 21.8° / 25.0° | ≤ 25.0°, no lower bound | 19.5° | 18.8° | 21.3° |
| knee of the planted leg, largest flexion | 30.3° / 43.1° / 59.9° | ≤ 59.9°, no lower bound | 59.0° | 58.9° | 58.3° |
| pelvis height range within a step, share of the stature | 4.02 % / 5.17 % / 6.82 % (68–124 mm) | 4.02–6.82 % | 84–86 mm | 92–94 mm | 72–74 mm |
| steps per minute | 144 / 161 / 184 | 144–184 | 165 | 157 | 178 |
| share of the time in flight | 0.20 / 0.27 / 0.41 | 0.20–0.41 | 0.35 | 0.35 | 0.35 |
| share of the stance ahead of the pelvis at landing | 0.252 / 0.309 / 0.354 | 0.252–0.354 | 0.28 | 0.27 | 0.28 |
| loaded pivot off its place; sole below the floor | — | 1 mm; 5 mm (the walk's) | 0.0; 1.6 mm | 0.0; 1.4 mm | 0.0; 4.3 mm |

Every measure of the straight run of 10 m lies inside the runners' range. Its hips changed less in a frame than those of the
calmest runner on two bodies (25.9 and 25.5 mm): they now rise above standing height between two stances by 0.35 of what they
sink into the shallower of the two (`RUN_FLIGHT_RISE`). A run of 11 m needs that rise most: the hips of e2e-03 move by 28.1 mm in a
frame there, and by 26.9 mm, less than those of any runner, with 0.22. The tests hold both lengths.

**The heel of the planted foot.** It rises as the ankle needs it and later with the schedule. The ankle needs less again as the
hips come up after a landing, so on all three bodies and at every length tried (1.1 to 10 m) the heel came down by 13 to 27 mm
in the middle of the stance and rose once more. Now a heel that has left the floor stays up until the foot lifts, on the
largest need so far (`runStances` in `synthesizeLocomotion`), and it begins to rise 5° before the ankle's limit
(`RUN_HEEL_SOFTNESS`), so that it does not leave the floor at once at full speed. Over twelve runs of 1.1 to 10 m on each body it
comes down by at most 0.01 mm.

**Between frames.** At 240 samples a second a foot of this run used to move 22 mm (e2e-01) in the one sample of its landing.
The swing now arrives at the real foot (defect 4 above), its leg reaches as far there as the planted one does, and the plan
knows the moment of every lift and landing. The planted leg is up to 2.9 mm longer than a swinging one may be where the ankle's
limits hold the hips over a foot that comes down across the way; with the swing's own reach the ankle jumps by 2.7 mm (e2e-01, 1.5 m
at 52°) and 2.5 mm (e2e-02, 1.7 m at 41°) there. Two tests at 960 samples a second hold it to 1 mm (0.3 mm measured). Three more jumps showed in runs to one side, over a change of pace and into a turn:
- **The heel, up to 31 mm.** A foot that is on its ball before its landing roll is over (`RUN_STANCE_DORSIFLEXION`) turned to the
  way of its next step only once that roll had ended, all at once. It now turns on its ball from the moment it is on it.
- **The hips, 4 to 8 mm** halfway between two stances of a different depth: each rose there by a share of its own. Both now end
  at the rise of the shallower one, and over a crest the hips bend no more sharply than the runners' (`HIP_CREST`).
- **The hips, up to 14 mm,** before a turn on the spot, where a knee turned by up to 6.7° in one sample: the middle of the long stance before the turn
  fell on the moment of the last dip. A foot that turns next has stopped, and its dip lies where that of a last step does. That
  knee turns by at most 0.7° now.

The tests hold ten runs (2.1 m at 35° off the heading, 2.3, 2.5 and 3.3 m, 3.1 m at 30°, 5.5 m at 20°, 4 m at 20° with a turn of
180° after it, 2.6 m at 29°, 6.2 m at 89° and 3.4 m at −44° with turns after them) to jumps of 2.5 mm while a foot stands, 3 mm at
its lift and landing and 1 mm at the hips, for the heel, the ball and the tip of the toes, and to a sole less than 5 mm in the floor.
Sixty more runs of 1.1 to 9 m, up to 50° off the heading and to goals turned by up to 180°, stay inside every bound as well: 2.1, 2.7
and 0.6 mm at most, a heel comes down again by at most 0.01 mm, and a knee jumps by at most 1.8° (no bound; the largest is where a
foot of the longest runs touches down). So do thirty
in any direction (2.0, 2.8 and 0.6 mm).

**The tip of the toes** follows no point of the foot itself: the toes stay on the floor while the heel rises, and straighten after
the lift. In a run it jumped twice. It was held on the floor until the toes had straightened, and then jumped after the foot by up to
3.5 mm (e2e-02); it now rises with the ball, as in a walk. Where the foot came flat and its heel rose within one sample it stopped at
once (2.6 mm); the foot now rolls over its flat position more slowly, over about 1° (`RUN_FLAT_SOFTNESS`; 1.5 mm at most).

**Runs at an angle.** The further a run leaves the heading, the deeper the inner edge of the sole of e2e-03 goes: 4.3 mm straight
ahead, up to 5.1 mm from 23° on and up to 5.7 mm at 46°, where the heel comes down again by 1.7 mm as well. A run now turns first
from 20° on (`RUN_TURN_FIRST`; it was 50° and then 30°; a walk from 41°). The edge is then 4.8 mm in at most (28 runs at 17 to
30° and the ninety above), and 4.96 mm in the deepest run found since, 2.6 m at 20° to a goal turned by 40°: just inside its
bound of 5 mm.

The paper's own table 4 gives a stride of 1.86 ± 0.11 m at 80.8 ± 4.6 strides a minute at 2.5 m/s, which the measured
cadence agrees with. The bodies run at 2.18, 2.26 and 2.04 m/s (Froude 0.6). The runners are 1.63–1.87 m tall; the
range is scaled by stature because e2e-02 (1.93 m) and e2e-03 (1.53 m) lie outside that.

**Near the edge of the range:** the planted knee bends 59°, more than most of the runners' (95 % of their legs stay under
53°). A track's ankle may dorsiflex 20° (`JOINT_LIMITS`; the runners reach 18–29°), so the heel rises early and the knee
takes up the difference. The hips sink 0.09 of a leg length into each stance: with 0.1 the knee passed 60°. They turn from
falling to rising within 0.1 s (`HIP_TURN`, as in a walk). The run is a validation gait and is used by no scenario.

### The walk on the ragdoll

`ragdollWalk` (`ragdoll-walk.ts`) puts a planned walk of two steps or more on the physics engine's pose-holding ragdoll.
The pelvis and the legs follow the plan (kinematic); the body above them, the feet and a 0.25 kg part on the belt are
simulated. Each foot is a hindfoot carried by the ankle and toes on a hinge at the ball line, so the toes stay on the
ground while the heel rises; the foot anchors of the physics engine hold the toes.

| 1.2 m (3, 3 and 4 steps), with foot anchors | Limit | e2e-01 | e2e-02 | e2e-03 |
|---|---|---|---|---|
| P02 foot in the ground: resting | 5 mm | 0.02 mm | 0.11 mm | 0.02 mm |
| P02 foot in the ground: peak | 20 mm (warning) | 0.61 mm | 0.74 mm | 0.78 mm |
| F02 drift within a stance | 10 mm | 2.30 mm | 1.38 mm | 3.62 mm |
| F03 released foot from its track | 10 mm | 1.23 mm | 1.07 mm | 0.69 mm |
| belt part from its place | 1 mm | 0.002 mm | 0.002 mm | 0.002 mm |

F01 (the sole at the end, ≤ 5 mm) passes on all three. Without anchors F01 to F03 pass as well (F02 2.62, 2.76
and 4.52 mm): driven legs already hold the feet.

**What F02 measures here** is no longer a planted foot that creeps: between touching down and lifting the anchored toes move
at most 0.07 mm (e2e-03). It is the toe tip as the foot lifts. The heel of the walk is 40–44° up at the lift and still
rising, so the toes hang towards the floor, and the check counts a toe as touching until it is 5 mm up or rises. The spring
of the toes is fastest right after the lift, when the walk's own toes have hardly begun to straighten. With the damping of the
slower, flatter walk (0.16 N·m·s/rad) the tip dragged 15 to 21 mm and F02 failed; at 0.34 and 0.5 it failed at some lengths
of the walk (up to 15.4 mm). It is 0.7, the middle of the range 0.6 to 1 that passed when it was chosen; on the walk of now F02 is
at most 7.1 mm and F03 1.5 mm over 0.7, 0.9, 1.05, 1.2, 1.5 and 2 m on the three bodies.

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
Failing frames are grouped into runs and graded against `MOTION_QC_THRESHOLDS`. The top of a surface that holds an object turns
with that surface since 0.4.0. Before, the check read it along the world's axes: a cup on the corner of a turned counter was
reported as unsupported, and one beside that counter could pass.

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
  with the target, and the toes clear the edge by 105 mm past the toe joint
  (`toeClearance`; with 100 mm the bare toes of e2e-01 were 1.7 mm in the desk of `moved` as it turned for the next walk).
- Footsteps are planned from start to stand point.
- The grasp is chosen by the character engine's grasp solver (`chooseGrasp`, 72 candidates).
  - A body that cannot take the cup standing tries up to four knee-bend levels of 72 candidates each (1.1.0,
    [INTERACTION.md](INTERACTION.md#what-110-adds-interaction-110-grasp-110-scenario-110)).
- The carry pose is derived from the arm proportions (`CUP_SCENARIO_RATIOS`) and held in the chest frame while
  walking.
  - A body whose cup would walk into the surface it takes the cup to raises it before it gets there (1.2.0): `hover`
    (50 mm) above the top within `carryRaise` (0.8 s), the elbow out to the side so that the wrist keeps the cup upright.
    So does one whose cup would pass the edge by less than `carryClear` (10 mm).
    It goes back over the edge at that height.
  - A cup raised to shoulder height close to the body bends the wrist sideways past its range. The cup is then held up to
    0.2 m further forward and the elbow further out: the first of `raisedForward` and `raisedElbows` that keeps the wrist within
    1° on the walk, over the place and at the rest, else the pair nearest to that.
- Every stage measures the whole body against both surfaces (`bodyIntoSurfaceMm`, `clearance.ts`) and fails when any of it is
  more than 1 mm inside one, naming the part: the fingers of both hands (capsules), the points of both soles, and the palms,
  the arms, the legs and the trunk as the lines between their joints. The free arm is measured against the cup as well, and
  so is the working arm on its way to the cup and back from it.
- Every stage gives the largest turn of a shoulder, an elbow or a wrist in 1/30 s (`armTurnDeg`). The tests hold it to 15°, the bound of
  the walk's knees.
- The free arm swings and hangs as in any walk, unless its fingers would come nearer than 10 mm or its forearm nearer than 0.21 of its
  length (43 to 65 mm) to a surface or the cup (`freeArm`). Then it is held in front of the body, in the first of three poses that
  keeps it clear and by the least share that does, eased in and out over 0.8 s. A line outside a surface may still have skin in it:
  the skin stands up to 0.19 to 0.21 of the forearm away from the line of the arm. With 45 mm for every body the free arm of e2e-02,
  whose elbow is over the edge of a 1.1 m counter beside the table, was 9 mm in it; in the third pose the elbow is in front of the body.
- The emptied hand backs off no further from the shoulder than 95 % of the arm (`backOffReach`, 1.2.0): from a stand aside
  the arm snapped straight, 23° at the elbow in one frame.
- Its way back leads past the cup it has just set down and past both surfaces (1.2.0). From where it backed off it comes straight in to
  the body and then down over the standing hand's place. It used to go by way of the carry position, which is where the cup now stands:
  the fingers passed up to 42 mm deep through it, on all three bodies, and no stage measured them.
  - Where the cup stands between the hand and the body (from a stand aside), the hand goes over it, on a curve that rises by half of
    80, 150 or 200 mm, the least that keeps the hand out of it (`CUP_SCENARIO_RATIOS.recoverOver`).
  - Where the way down meets a surface (a counter of 1.1 m: the fingers of e2e-01 would sweep 6.7 mm into its edge), the hand sweeps
    down beside that way: from 0.1 m further out and 0.13 m above the higher surface, on one curve that goes down first and comes in last
    (`recoverAround`; up to 0.2 m out, 0.05 to 0.16 m above and 0.06 m further back from the edge).
  - From a raised cup the elbow stays below the hand (`recoverElbow`). It used to go behind the body at the height of the shoulder, which
    passed the range of e2e-03 by 46.5° over a counter of 1.1 m.
  - A way counts only when the hand goes no deeper into the cup than 1 mm or than the opened fingers still were (3 mm at most), stays out
    of the surfaces, and no joint of the arm passes its range. Where none does, `recover` fails and says so.
  - The stage lasts 1.8 s. In 1.1 s the elbow opened from 144° to 12° within five frames, by up to 38.5° in one; it now turns by 9 to 14°.
- Where the standing hand itself would hang into a surface (a counter right beside the table), no way leads back to it, and
  where the table stands in the way a leg would stand in it. The body then stands aside at the place, away from the hand's
  side, by the least of `standAside` (0.05 to 0.3 m) that leaves the hand and, on every frame of the walk there, both legs and
  feet free. (The soles where they stand and turn are not enough: a foot turns on its ball before it lifts, and the heel of
  e2e-02 went 1.1 mm through the table beside a place where its soles were clear.) Where none does (surfaces that overlap), the
  stand point stays, and every stage from the walk on fails with the part and its depth.
- The place spot is on the target surface. It stays `placeMargin` inside its edges and is turned among
  `placeYawOffsets` for the best wrist, at the rest pose, above it and half way there: of two turns of the cup that suited both ends
  alike, one bent the wrist of e2e-01 by 5.7° on the way (`moved`). A body that cannot reach the rest pose standing bends its knees (1.1.0). Since
  1.2.0 a rest pose also needs room for the hand to open: on e2e-02 the least bend brought the wrist within 1.1° of its
  pose, and the opening little finger went 2.5 mm into the counter.
- A wrist a little off its pose sets the cup down leaning, by up to the 5° of its tolerance. The cup then stands on the rim it
  leans on, the wrist higher by as much, and `gapMm` is the height of the lowest point of its rim over the top. On e2e-01 right
  beside the table, at 1.1 m, it leans by 0.8°; the stage used to measure the middle of the base, 0.8 mm in the top, while the
  rim was 1.3 mm in it. `place-lower` fails when the rim is more than 1 mm in.

| Run (`npm run motion -- scenario reference moved left --mode validation`) | Frames | Stages done | QC findings | After recovery |
|---|---|---|---|---|
| reference (table → counter, right hand) | 467 | 16/16 | 0 | 0 |
| moved (both surfaces moved, turned, other heights; other start) | 630 | 16/16 | 0 | 0 |
| left (left hand) | 440 | 16/16 | 0 | 0 |

**Measured in the reference run**

| Stage | Measure |
|---|---|
| stop-and-plant | feet 0.0 mm from their plan anchors |
| closure | five digits touching; friction needs 4.4 N per opposing contact (μ 0.5, safety 1.5) |
| carry-walk | max cup tilt 0.0° |
| place-lower | gap 0.0 mm, tilt 0.0°, 65 mm from the edge |
| recover | hand 0.0 mm into the cup and the surfaces; the arm turns by at most 8.8° in a frame |
| recover / neutral | standing pose 0.000 mm from the neutral reference |
| motion QC, the whole track | foot slide 0.008 mm per frame (1.84 before engine 0.4.0), foot drift 0.04 mm (7.76), foot below the floor 1.92 mm (3.47) |

The moved variant carries with a 2.2° max tilt.

**On the three end-to-end bodies** (scenario 1.2.0). All three specs were run on the rig fixtures of
`tests/fixtures/motion` (`npm run motion -- scenario reference moved left --mode validation --body <id>`;
`tests/motion-scenario.test.ts` and `tests/motion-grasp-bodies.test.ts` run the same nine). Recovery had nothing to do on
any of them. All nine take the hand straight back, and no part of the body is inside a surface or the cup at any frame outside the grip. The free arm swings
and hangs as in any walk on the three reference runs; on the six others it is held in, by 5 to 65 % of the way to the pose in
front of the body.

| Body | Spec | Frames | Stages done | Grasp | QC findings | Generator | Track hash |
|---|---|---|---|---|---|---|---|
| e2e-01 standard | reference | 467 | 16/16 | cylindrical, tilt 30°, standing | 0 | `@1.2.0` | `62076826176b39bd38a0dad9` |
| e2e-01 standard | moved | 630 | 16/16 | cylindrical, tilt 30°, standing | 0 | `@1.2.0+adapted` | `36442db8faece0e7c4c22067` |
| e2e-01 standard | left | 440 | 16/16 | cylindrical, tilt 30°, standing | 0 | `@1.2.0+adapted` | `b415720c744bc3fa3533804d` |
| e2e-02 tall, heavy | reference | 487 | 16/16 | cylindrical, tilt 15°, knees bent 205 mm | 0 | `@1.2.0+adapted` | `4736157a9d2ae190983a5038` |
| e2e-02 tall, heavy | moved | 645 | 16/16 | cylindrical, tilt 15°, knees bent 154 mm | 0 | `@1.2.0+adapted` | `8a77f4a861a6dc5e5962e033` |
| e2e-02 tall, heavy | left | 447 | 16/16 | cylindrical, tilt 15°, knees bent 205 mm | 0 | `@1.2.0+adapted` | `f00a94861833a2d18283054e` |
| e2e-03 senior, petite | reference | 469 | 16/16 | large-diameter, tilt 15°, standing | 0 | `@1.2.0+adapted` | `3aefbcfb352d5fbcf9a47f34` |
| e2e-03 senior, petite | moved | 636 | 16/16 | large-diameter, tilt 15°, standing | 0 | `@1.2.0+adapted` | `52e4721441c152e43ba4e13e` |
| e2e-03 senior, petite | left | 430 | 16/16 | large-diameter, tilt 15°, standing | 0 | `@1.2.0+adapted` | `783f86890bb827ebc7b239dd` |

Before 1.1.0 the reference runs stopped at `grasp-choice` on e2e-02 and e2e-03 (91 and 84 frames on the rig exports).

**e2e-02: knee bend.**
- The bend: the pelvis 204.6 mm lower and 195 mm back, ankles at 18.0°, centre of mass 20.5 mm inside the support
  polygon, after 360 variants. The body now stands on straighter legs, so its shoulder starts higher and it bends 50 mm
  further than under engine 0.3.0 for the same grip.
- The open hand: the ring finger moved 6° and the little finger 12° toward the middle finger. The digits (capsules,
  fingertips included) went 0 mm into the table on every stage.
- The grip: five digits touching; the cup 1.64 mm into the fingers' capsules (≤ 3 mm allowed).
- The place: the knees also bend at the counter (102.3 mm, 85 mm back, centre of mass 56.3 mm inside).

**e2e-03: large-diameter wrap.**
- The cup is 0.47 hand lengths across for this hand. The grip was found among the first 72 variants, standing.
- The grip: five digits touching; the cup 0.16 mm into the capsules.
- The approach: on the 60 mm arc of 1.0.0 the fingers went 8.2 mm into the front edge of the higher table of `moved`. The
  1.0.0 stage measure sampled the bone heads only and read 0 mm; it uses the digit capsules since 1.1.0, and the approach
  rises on the least higher arc that keeps them out. Once the body stood square to that table the higher arcs left 6.0 to
  8.4 mm in it as well, so on them the hand now comes up before it goes forward (`CUP_SCENARIO_RATIOS.approachEarly`, 1.2.0);
  80 mm are enough. On the lower table of the reference and left
  specs the 60 mm arc is clear since the body stands on straighter legs (under engine 0.3.0 it went 1.63 mm in). The digits
  stay out on every stage.
- The centre of mass stayed 91.8 mm inside the support polygon at the grip.

**What the moved and left specs found (1.2.0).** Until engine 0.4.0 only e2e-01 ran them. On e2e-02 both complete with
no finding. On e2e-03 `moved` failed 2 of 16 stages: the carry pose is derived from the arm, so this body carries the cup
lower than the tops it takes it to.
- **moved.** The cup walked 55 mm into the edge of the 0.95 m shelf. The transfer started 42 mm inside it with the wrist
  13.9° off, because the elbow stayed down and the forearm rose steeply, and the hand came back through the shelf.
- **reference and left.** The cup went 8.8 and 10.0 mm into the edge of the 0.90 m counter at the end of the walk. No stage
  measured the cup against the surface while it was carried, so all 16 stages passed.
- **Now.** The cup comes up 33 mm (reference, left) and 83 mm (moved) and passes the edge with 30 mm or more to spare, the
  wrist stays within 0.1° in the carry walk, and `carry-walk` fails when the cup enters the surface it is taken to
  (`cupClearanceMm`; the table it was taken from is not measured there, see [KNOWN_LIMITATIONS](../KNOWN_LIMITATIONS.md)).

**A counter of 1.1 m, and one beside the table (1.2.0).** The reference spec with another counter, run on the rig
fixtures:

| Counter | e2e-01 | e2e-02 | e2e-03 |
|---|---|---|---|
| 0.9 m, right beside the table | 16/16 | 16/16 | 16/16 |
| 1.0 m | 16/16 | 16/16 | 16/16 |
| 1.0 m, right beside the table | 16/16 | 16/16 | 16/16 |
| 1.05 m | 16/16 | — | 16/16 |
| 1.05 m, right beside the table on the left, with the left hand | 16/16 | 16/16 | 16/16 |
| 1.1 m | 16/16 | 16/16 | 16/16 |
| 1.1 m, right beside the table | 16/16 | 16/16 | 16/16 |
| 1.15 m | 16/16 | — | 14/16: `carry-walk` 9.2° and `place-transfer` 12.3° off |
| 1.2 m | 14/16: `carry-walk` 7.2° and `place-transfer` 6.7° off | 16/16 | — |
| 1.2 m, right beside the table | 14/16: `carry-walk` 6.2° and `place-transfer` 5.7° off | 16/16 | — |
| 1.3 m | 13/16: `carry-walk` 23.3° and `place-transfer` 23.7° off, `place-lower` | 16/16 | — |
| 1.4 m | — | 16/16 | — |

A dash is a run not made. In every run the whole body stays out of both surfaces (1 mm) in every stage that is done, and the only
QC findings are on runs that the table names. A cup that is set down stands upright, but for that of e2e-01 at 1.1 m beside the table,
which leans by 0.8°. Five things were wrong before:
- **Only the working hand was measured.** Beside a counter of 1.1 m the free hand of e2e-02 went 196 mm deep into it and its
  right shank about 70 mm into the table, and all 16 stages passed; in five of the nine runs of the three specs the free hand went 20 to
  37 mm in. The free arm and the stand point now keep out of the surfaces, and a stage that finds any part of the
  body in one fails.
- **The way back.** The hand of e2e-01 went 19 mm into the counter of 1.1 m, and in most runs through the cup it had just set down:
  e2e-01 34 mm at 1.15 m and 42 mm in a layout of its own, e2e-03 23 mm in the reference run. From a stand aside (0.9 m on e2e-03,
  1.1 m on e2e-01 and e2e-03, right beside the table) the hand now rises over the cup.
- **The feet beside the table.** The place to stand was chosen by the soles where they stand and turn. With the left hand and the
  counter on the left, a heel of e2e-02 went 1.1 mm through the table as the foot turned on its ball. The walk there is measured now.
- **The cup was carried too close.** At shoulder height a cup close to the body bends the wrist sideways past its range: e2e-03
  (1.53 m) failed from 1.0 m beside the table on (wrist 5.2 to 14.8° off). Held up to 0.2 m further forward, with the elbow
  further out, the wrist stays within 1° up to 1.1 m.

What still fails is the carry over a counter as high as the shoulder, by the rule that the wrist stays within 5° of the pose
that keeps the cup upright. No arm does it: with the grip that each body takes at the table and the way the cup is turned in the
carry, the least error at the place over all positions of the arm is 3.3° on e2e-03 at 1.15 m and 4.2° on e2e-01 at 1.2 m, and the
walk adds to it. The way back is not what stops them: with the elbow below the hand every run of the table has one. Turning the cup
about its own axis on the way (by 40°, tried on a copy of the code) mends one of these runs, e2e-01 at 1.2 m apart from the table
(wrist 2.5° off), and leaves e2e-01 beside the table (9.8° at 1.25 m) and e2e-03 at 1.15 m (9.2°) as they are. So 1.1 m stays the height that all three bodies serve.

**The skin.** The measure is made on the skeleton: digits as capsules, the rest of the arm, the legs and the trunk as lines. On the
rig exports, with the skin on it (linear blend, every third frame), no skin is more than 1 mm inside a surface on the nine runs of the
three specs nor beside or over a counter of 1.1 m on any of the three bodies, and the free arm is out of the body and the cup. In the
grip itself the skin is not pressed in: the ball of the thumb is 8 mm (e2e-03), 12 mm (e2e-01) and 16 mm (e2e-02) inside the cup and the
fingers up to 6 mm, while their capsules touch it. On the way back the hand leaves the cup within three frames and does not come back to it.

**QC of the walks.** Under engine 0.3.0 the e2e-03 reference run had 11 warnings, all in the walks: foot slides up to
4.5 mm per frame, foot drifts up to 20.1 mm and knees that turned up to 18.9° in one frame; six stayed after recovery.
None is left ([Locomotion](#locomotion)).

Build time was 8–10 s per run on e2e-01 and e2e-03 and 24–43 s on e2e-02 (up to five levels of 72 variants), measured on
the 4-vCPU container while other jobs shared the CPU. `tests/motion-scenario.test.ts` checks:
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
the planted foot, the hips and the knees ([Locomotion](#locomotion)), so every track and every cache key is new, on every body.
Most frame counts and footstep plans changed with it: no step is longer than the longest of the gait, a way of more than 41° off
the heading starts with a turn in place, a walk ends facing its goal, and a body may stand aside at the place. A track is stamped `+adapted` when it needed a rule that 1.0.0 did
not have: a knee bend, a grip the stricter acceptance changed, a finger brought out of the table, a versioned grasp
strategy, a raised approach arc, a bend at the place (all 1.1.0), or a cup raised on the way, a way back round a surface,
a step aside at the place, or a free arm held in front of the body (1.2.0). Tracks written by
1.0.0 and 1.1.0 keep their ids `motion.scenario.cup@1.0.0` and `@1.1.0`.

## Limits (not claimed)

- **Little reference data.** Gaits are procedural. The straight run lies inside the range of 31 runners in every measure taken,
  and its planted knee bends nearly as far as the most bent one (59° of 60°, [The run](#the-run)). The knees, the feet and the hips of the walk stay within
  the range of 42 walkers ([Locomotion](#locomotion)). Motion QC was compared with one captured person walking and running; its thresholds
  stay provisional but for two.
- **No dynamics.** Balance is a static support-polygon check. Grip forces are a friction estimate, not a
  simulation. Nothing in the reference scenario is `physically-simulated`.
- **Primitives.** Pick, place and carry are implemented end to end. Pass, push, pull, support, door, drawer, button
  and lean are foundations: paths and contact plans without a scenario that exercises them.
- **Three bodies end to end, three specs.** The reference, moved and left specs complete on e2e-01, e2e-02 and e2e-03
  (tables above), and so do counters of up to 1.1 m, apart from the table and right beside it; higher ones are in the table of
  counters above. Other surfaces and bodies are not tested.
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
- **The skeleton has no skin.** The scenario keeps the fingers, the soles and the lines of the arms, the legs and the trunk out of
  the surfaces, not the skin round those lines ([Reference scenario](#reference-scenario)).
- **The short body still swings its knee fast.** On e2e-03 a knee turns up to 14.7° in one frame. The pose-pop rule
  (12° and three times the frames around it) does not report it, because the frames around it turn nearly as fast. The
  captured walk's largest knee change is 12.5°, at a slower walk (0.73 against 1.22 m/s); the 42 walkers' is 9.9–17.2°.
- **The large-diameter range is a solver measurement, not a human reference.** The upper bound of 0.5 hand lengths
  comes from the sweep below, made with the character engine's own adaptive closing. No grip measurement of real hands
  backs it.
- **Fixtures, not rig exports, in the tests.** The rig fixtures round the rest matrices to 6 decimals, so their track
  hashes differ from runs on the full rig exports.
- **The run is a validation gait.** It is tested on three bodies against observed ranges ([The run](#the-run)); no
  scenario uses it, and it has no change between walk and run. Production's run gait is separate.
- **The walk on the ragdoll carries no weight on its feet.** The legs are driven ([above](#the-walk-on-the-ragdoll)).
- **The gait ignores body volume.** Step width comes from the skeleton, not from thigh girth: on the generated
  bodies the inner thighs pass through each other while walking (17–38 mm in the walk of engine 0.3.0). The deformation
  engine's contact corrective takes the overlap up; since its version 0.7.0 it does so without a jump (at most 8 mm from
  frame to frame, [TEMPORAL.md](../deformation/TEMPORAL.md) §12.7). By an estimate from lengths, not a measurement,
  clearing it by step width alone would move each foot about 80 mm outwards.
- **No real-time and no GPU claim.** Every number above was measured on CPU in this container.
