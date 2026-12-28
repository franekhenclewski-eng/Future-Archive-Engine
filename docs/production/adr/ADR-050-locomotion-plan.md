# ADR-050. Locomotion 2.0.0: one contact-space plan for every renderer

**Status.** Accepted. Stage III Part VI (global stage 4), P0 locomotion package: the plan is drawn and measured in both
renderers ([FOOT_CONTACT.md, Status](../../FOOT_CONTACT.md#status)). The run, steps, open ground and ARCHIVE 001–003 on this
plan were [added by the extension](#what-the-extension-added), and legacy locomotion 1.0.0 is removed (decision 26).

## Problem

Planted feet slide in every film that shows a character, in both renderers. Measured on the legacy code (Three.js,
contact model 1): a planted foot drifts 94–180 mm in each ARCHIVE walk and 236–386 mm in the recoil shots; at one stop
the body turns 35.5° in a single frame and the ankles jump by up to 281 mm. The owner's limits are 5 mm of drift, 2 mm
of penetration, 3 mm of lift, 5 mm of IK error and no discontinuity.

The causes are structural:

- **The root and the legs move independently.** The root advances by distance, the leg swing scales with speed and
  body height; the two match only by coincidence. The clip never knows where a foot should stand.
- **Nothing holds the foot in the default model.** Model 1 has no leg IK. Models 2 and 3 pin the ankle after the clip:
  the lock pulls against the clip and against a pelvis that keeps moving away, releases before toe off, and captures
  whatever pose the first rendered frame had, so frames rendered alone differ from frames rendered in sequence.
- **Heading changes in jumps:** at corners, at the start of a walk, and when an action's target takes over at a stop.
- **Several versions of the same walk.** The Three.js clips, the Blender gait, the footstep sounds, the camera track
  and the validator each had their own step length, phase or floor height.
- **The measure could not see it.** The tool looked at joints instead of the boot, at the flat part of the stance only,
  against a limit of 10 mm, and no production check read it.

## Alternatives

| | Alternative | Why not |
|---|---|---|
| A | repair contact model 3, and repair the Blender gait separately | the mismatch between root and clip stays the source of every slide; the logic stays in two languages; a stronger lock hides the defect and moves it into the knee |
| B | a new plan written from nothing | rebuilds gait parameters, timing and turn steps the motion engine already has, calibrated and tested |
| C | make the motion engine's `planFootsteps` the production walk | it follows a sampled root instead of owning it, plants a rigid foot, uses another up axis, and production would depend on a validation-only engine |

## Decision

**C′: one pure plan in the character engine, with the gait parameters taken from the motion engine.**

1. **One source of truth.** `planCharacter(PlanInput)` in `src/engines/character/gait/` plans the root, the footprints,
   the contact windows, the two-segment foot poses and the pelvis of one character for one shot. Every consumer reads
   the plan and computes none of these itself: both renderers, footstep sounds, camera tracks, continuity, the
   validator and QC.
2. **Footprints first.** The plan fixes where and when each foot stands, and the root moves over the footprints. A
   stance has fixed contact points in every phase (heel; heel and ball; ball and tip), and the legs reach them by IK.
   No lock is applied after an animation.
3. **Purity.** `gait/` imports only its own files, `core/math.ts`, `posture.ts` (the seated legs both renderers draw; a
   module without imports) and the body-geometry modules, and takes everything else as input. No fps, clock, cache or
   renderer value enters the plan, so sequential, resumed and single-frame renders agree by construction
   (`tests/gait-purity.test.ts`, `tests/locomotion-determinism.test.ts`). The measured
   geometry of an identity is an input of the plan that `planShot` loads itself: it is part of what the plan hashes and of
   the shot key, and no option can change it. It is the measurement of the build that is drawn (`identityAssetName`); one
   of another build is an estimate, which the validator reports and no run draws. A generated body is therefore made and
   measured in a stage of its own (`bodies`), before the first stage that draws, and the spec is checked again on its
   foot. The front of the bent knee is measured like the foot, from the built model with its suit and guards. The numbers
   of a procedural body come from the constants that draw it (`body-geometry.ts` `KNEE`), so the plan and the picture
   cannot disagree.
4. **Reuse from the motion engine.** `GAITS`, `blendGait`, the locomotion constants and the swing and turn timing moved
   to `gait/params.ts` with the same values. They are character-engine code now. The motion engine re-exports the
   constants; since its version 0.4.0 its walk differs in the heel strike (15°) and the toe-off (45°), its run is its own,
   and its `blendGait` leaves a walk as it is ([motion/README.md](../../motion/README.md#locomotion)).
   The motion engine's gate (`production: false`, [ADR-048](ADR-048-engine-activation.md)) still governs motion tracks
   and nothing here: production does not run the motion engine. `planFootsteps`, `footStateAt` and `stance.ts` stay
   there. The plan walks tighter corners than `GAITS.walk` (30° per step instead of 20°, `PLAN_WALK`). The run of the plan has
   its own numbers (`PLAN_RUN`): `GAITS.run` stays with the motion engine.
5. **Targets.** Props and sets publish their target points in the asset catalogue, and `resolveTarget` is the only
   resolver. A part that moves is marked `moving`; no action may turn the body toward it. A target on another character
   (`@cast`, `@cast.handL`, `@cast.prop`) is read from that character's pose at the same time t. The runtime reads all of
   these targets, each from the other rig posed at t, before it applies any final pose (`runtime/cast-stage.ts`), so the
   picture does not depend on the order of the cast or on the frame drawn before. Characters that aim at each other have
   no first one to read. Their targets are settled together in six passes, each moving a target half of the way to where
   it is drawn. The number is fixed, not a tolerance, so the picture stays a function of time.
6. **Arrival.** The body comes to rest when legacy arrived (path length / speed + 0.25 s), so cuts and actions keep
   their timing. The cruise speed may change by up to 15 % to pay for the acceleration; beyond that the arrival moves
   and the validator reports the shift. An authored `end` wins. A walk over steps has no legacy arrival to keep; it takes the time
   of its steps. Neither has a walk with a run in it. A walk that the end of the shot cuts on its way keeps its speed instead
   (since 2026-12-23): with the raised cruise the lead of ARCHIVE 003 S01 was 0.3 m further on at the cut and his hands had left the
   picture.
7. **Turning.** Without a turn before the walk, the initial heading is the one legacy drew on the walk's first frame. Up
   to 20° stay in the hips; more needs turn steps. A walk itself turns up to 60° in its first steps (below 0.7 m/s less, 36° at
   0.4), so a start further off its heading steps only for the rest.
8. **Speed changes inside a walk.** `pace` gives a walk more than one speed. The profile keeps closed forms for position
   and speed, so the footprints stay a pure function of the spec; two walks in a row would stop between them.
   An entry may change the gait too (decision 20).
9. **The feet answer the acting.** The pelvis envelope of the clips decides when the hips leave the support; the plan then
   steps (`authored-step`), kneels (`kneel-transition`) or raises the heels. The rear footprint of a kneel and the heel
   raise of a crouch follow from the leg geometry, not from authored numbers. A clip gets the lower pelvis of its pose from
   the plan; `legs.ts` and `legs.py` draw the raise through the ankle target, the sole and the toe of the sample and need no
   code of their own for it. What depends on the heading (the pelvis height of a kneel, the heel raise of a crouch) is
   solved over the whole hold, not at one instant: the body still turns then. A heel rises at one rate before every step in
   place (8° in 60 ms); one that must rise further begins earlier. The plan bounds this and tests hold it: the contact
   metrics have no limit for the speed of a heel, because it is a matter of looks and not of contact.
10. **Sitting is a movement of the plan.** Every `sit` with a fixed seat gives seated footprints, the steps to them and
    back, and one weight of the seat (0 to 1), which the pelvis curve, the split of a forward lean and the seated pose all
    follow. The weight changes only while both feet stand. A sit that does not fit is refused with the numbers that would
    fit.
11. **One action at a time owns the feet.** The feet are planned one hold after the other; the body blends all actions that
    run. Where two of them would need the feet at once (two kneels, a recoil on the knee, a kneel inside a walk) no plan can
    agree with the picture, so the validator refuses the spec and names the time that would do, instead of drawing a
    compromise.
12. **Refused, not approximated:** what the plan has no gait for (steps that a foot cannot stand on, open ground steeper than 8
    degrees, a run on steps, on open ground or faster than 3 m/s) and speeds outside the band of their gait are validator errors. An identity model without a current measured foot is
    refused too.
13. **One measure.** `contact-metrics.ts` holds the metric definitions and the owner's limits. Production QC and motion
    QC use the same primitives. The measure compares the drawn feet with the plan's schedule, never with flags the
    renderer reports about itself. The measured points are drawn: vertices of the sole chosen once on the undeformed boot,
    and points fixed to the drawn foot and toe bones. The plan carries the measured sole and knee of each body, and the
    measure compares the drawn boot, ankle and knee with them (metrics 2.8.0): what a renderer draws is never its own
    reference. What is not drawn, not sampled or not on a floor of the set is reported as not measured and does not pass.
    The floor is the floor table of the set, held to the drawn ground by a ray test. A swing has its own gate, the drag:
    the owner's limits name the planted foot, and a foot that slides in its swing is the same defect on screen. It uses the
    owner's 5 mm, no new number. A flight is measured, not excused: the drawn pelvis has to fall, and a time without a stance has
    to be a planned flight. A knee on the floor is a contact like a foot.
14. **On by default, gated by QC.** Locomotion 2.0.0 is not an option in a spec: every production
    uses it. The `foot-contact` QC check blocks a film over a limit, and also a film with characters that nobody
    measured.
15. **The pin.** `LEGACY_LOCOMOTION_PRODUCTIONS` (in `locomotion-pin.ts` of `src/core`, removed since) names the productions that keep
    legacy 1.0.0: ARCHIVE 001–003, equal to the protected productions (a test held the two lists together). Legacy is kept
    unchanged for them only, and byte-exact fixtures guard it. No environment variable or configuration key selects a
    version. *Emptied on 2026-12-23:* the three ARCHIVE specs are drawn with 2.0.0. No spec changed, so no approval did; what the
    cast went through in the sets was fixed in the sets (decision 24). The list and its module are gone since (decision 26).
16. **Keys.** The render cache must depend on the plan, because the plan is computed in Node and is not in the runtime
    bundle: a shot's key covers the locomotion version and the hash of its plans (the hash includes the measured
    leg and foot). While productions were pinned, a pinned shot's key covered only version 1.0.0. The keys of every shot change once. Nothing else moved them: of
    the 608 shot keys of the 13 specs, all are the keys of before when the locomotion entry is left out of the key, except
    those of the specs this stage edited (`testbed-hybrid-control`, `testbed-production-film`) and of the two generated
    bodies (`testbed-generated-body` S02 and S03), whose keys now name what the bodies are made from.
17. **Slopes.** Open ground is a pure function of the seed (of the scene since the close-out of Part VI, `src/core/scenes.ts`; before, of the shot) on the drawn triangles, not on the noise. The plane under
    the sole belongs to the footprint, so both renderers get it through the quaternion of the sole and the contract does not
    change. The plane is fitted to the whole sole with the smallest largest distance, not taken from the slope at one point:
    a sole of 285 mm spans several triangles of a 2 m grid at their edges.
18. **One bending plane of the knee.** The plan's: upright, through hip and ankle, bent toward the horizontal direction of the
    foot (`kneeOf`). `legs.py` used the plane of the model's rest knee, 6 to 18 degrees beside the foot, so one plan was drawn
    with two knees and the height of a kneel was right in one renderer only. The measured direction of the rest knee
    (`kneeOut`) is gone from the plan, the measurements and the metrics, and with it the range that the metrics had to allow.
    The direction of a foot is the one square to the hinge of its heel (`soleYaw` in `gait/frame.ts`), not the long axis of its sole:
    on ground that is tilted sideways that axis turns off the way of the walk as the heel rises, and the knee went with it (13° on
    a slope of 8°, on every step). That turn came from the projection of the axis alone; the abstracts read on walking across a slope
    give no direction of the knee, so the decision rests on the geometry.
19. **Steps.** The treads have one table that the set is drawn from and the feet stand on. The steps fix the prints; the
    phase of the walk, its speed and the height of the root follow from them. A stance on a tread names the points it stands on,
    and the metrics read what hangs over an edge from the plan, never from the picture: a boot that is drawn over the edge
    although the plan has it on the tread is still a lifted boot. The control centre's treads are 0.30 m deep instead of
    0.27 m: on 0.27 m the ball of the two largest identities (boots of 334 and 343 mm) was on the rounded edge.
    **Speed zones.** A stretch of a walk that has to be slower, a flight of steps or a tight corner, is a zone of the speed
    profile with ramps on both sides. One mechanism serves `pace`, steps and corners; the arrival rule scales the free
    stretches only.
20. **The run is the walk's schedule with negative double support.** No second scheduler, no second planner: footprints, contact
    windows, foot poses and the reach of the legs come from the code of the walk, and a walk without a run keeps its plan byte for
    byte. A run says so in the spec (`gait`): a speed alone does not choose a gait, because a typing error would make a person run.
    It starts and ends as a walk, and changes where people change.
21. **The pelvis of a run follows from forces, not from a curve that looks like one.** Gravity in the flight, half a sine of push in
    the stance; contact and flight times give the height. The numbers of `PLAN_RUN` are fitted to published measurements, which the
    tests hold it to. `GAITS.run` of the motion engine (a slow cadence, validation only) is not used and not changed.
22. **Both renderers blend the upper body by one number of the plan** (`pace`, scene contract 2.1.0, optional). A renderer never
    decides that a character runs.
23. **Ankles over steps are held to people, not to the level walk.** The steps fix prints and pelvis, so the ankle takes what is
    left: up to 46.5° on the drawn identities, more than an ankle bends. The free quantities are when and how high a heel rises, how a
    foot lands, how it hangs in the air and when the body climbs; they are chosen so that the ankle stays inside the range measured on
    people (Lewis et al. 2015). Rejected: a lower limit in the metrics (it would only have named the defect), a longer tread (the
    treads are the set's). Ankles alone do not make a step look right: a foot that hung down through the whole swing kept them in
    range and carried the leg like a march, down the steps and up them. So the leg of the swing is fitted too, to people on steps of
    97 to 162 mm (Reznick et al. 2021): down, the foot turns to its landing early and the hips go ahead of the root; up, the toes
    hang down by as much as the riser asks for, and the toe joint is carried over the edge as low as it clears it. Tests hold the
    thigh and the knee of the swinging leg to the mean and two standard deviations of people, for walks of 1 m/s of figures of 1.6 to
    1.9 m; the largest values at other speeds and for the figures of the library are measured and documented. Rejected:
    a lower push-off alone (below 50° the ankle of the foot left behind bends by more than 35° on steps of 200 mm), a swing that is
    over its tread early (lower by some millimetres, but the knee is then far ahead of the hips), and one shape of the way up for
    every riser (a step of 120 mm was climbed like one of 200).
24. **The set gives way, not the protected spec.** Where an ARCHIVE shot went through a door, a wall, a desk or a stool, the picture
    disagreed with the floor table or with what a room does (a door stands open for who walks through it, a stool is moved). What
    depends on the shot is one function for the picture and the validator (`objectsIn`).
25. **Shadow maps follow the action.** A set has as many shadow-casting lamps as before (the GPU's budget), but they are the ones that
    light the ground under the characters most. A boot on the floor without a shadow reads as a boot in the air, whatever the contact
    metrics say.
26. **Legacy locomotion is removed** (2026-12-23). When the list of decision 15 was empty, nothing called the old walk any more. The
    list and its module, the walk solver, the frozen controller, the leg motion of the walk clip, the legacy contact windows of the
    metrics, the older geometry that the sets kept for the pinned films and the pinned rows of the QC check and the validator went in
    one change. The session took this decision under the owner's instruction of 2026-12-22 to close every item of the stage with full
    autonomy; the owner was not asked about it separately. It was proved before and after on the 14 committed specs: the keys of all
    their shots, every joint of every character (60 shots, 1325 frames, largest difference 0 mm), the messages of the validator, the
    step sounds and the camera tracks are the same. What the tests of the legacy walk described as defects is tested against the plan.
    `animation.contact` had no reader left: a spec that has an `animation` block is refused with a message that says to delete it.
    Rejected: to keep the controller for the films rendered before. They exist as files, no command can reproduce their feet from the
    approved specs any more, and a second walk that nothing uses would have to follow every change of the runtime.

## What this does not decide

- The motion engine's production switch is unchanged.

## Consequences

- A film with characters cannot pass QC without the measurement of its drawn feet. An old cached shot has no record under
  its new key and is rendered again.
- The largest values of this plan, over the staged cases and the seated testbed in both renderers, against the limits:
  [FOOT_CONTACT.md, Measured](../../FOOT_CONTACT.md#measured). What legacy slides:
  [Legacy locomotion 1.0.0](../../FOOT_CONTACT.md#legacy-locomotion-100).
- Walks look different from the legacy ones: they accelerate and brake, and cruise up to 15 % faster where they have to arrive at the
  same time.
- **The pelvis follows from the legs.** (2026-12-23) No height is authored: recorded laws give the angles of the foot and the bend of
  the loaded knee, the figure's own leg gives the height, and the pelvis is the highest curve over the whole plan that both legs reach
  and that turns upward no faster than recorded walkers. Rejected: a recorded pelvis height laid over the walk (one of the two legs
  came out too short), a hard least knee of 4° (the knee stops there within a frame), a table per figure. The frame-step rule of the
  contact metrics was examined and not changed.
- **A slow walk takes longer steps than the law of the usual speeds gives** (`slowWalk` in `gait/params.ts`). Froude scaling with one
  exponent made the steps between 0.4 and 0.9 m/s too short and too many against the recorded walkers; they are up to 13.5 % longer now.
  The speed that counts is the one that the walk is given, not that of the moment: a usual walk starts, stops and takes its corners as before,
  and a slow one takes a corner with the steps of the usual law, because a tight arc has no room for longer ones.
  A slow walk stops over a time that is counted in its steps (`stopStretch`): with the ramp of the start, 0.6 of a step at 0.55 m/s, the
  last step was up to 1.2 times as long as the others and the hips sank by up to 6 cm in it. That stop takes longer, and so
  does a turn or a stop on the way, and the slow steps ask for more room: a walk that would be refused for that takes the usual steps and
  the usual stop (`walkWithout`), and so does the walk before it that it waits for (`layWalks` lays the walks once, and again where one is
  refused; 2026-12-27). What follows a walk counts like its end: a kneel, a crouch or a sit that it leaves too little time. Rejected: to choose by the arrival at the speeds alone, inside one leg of the walk: slow walks off the body's
  heading, with a corner stop or slowing down at their end were refused although the usual steps walk them. Rejected: a shorter stop of
  the longer steps, in which the hips sink further than with one step more.
- **No speed is lost in silence.** (2026-12-27) On a path with a tight corner or steps, a stretch of `pace` without room for its speed was
  first held to a creep and later joined to the slower one beside it, without a word: in 118 random runs with corners between a slower first and
  last stretch, all three speeds were walked in 25, and about 90 lost one unseen. One rule now stands for the special cases (`zonedProfile`): a
  stretch takes the room that it lacks from a neighbour that is no slower, and goes at the highest speed that is left (all three walked in
  47, and none lost unseen). What comes out more than 15 % off, the most that the arrival rule may move a speed, is the warning
  `pace-lost` with the speed that the walk has there. Rejected: to refuse it, because walks that older versions accepted would then
  fail; to let a first or last stretch always take its room, because a run between short ends then loses the room for its two flights
  and is refused (`layWalks` leaves the short end out instead).
- **A turn is asked for from where the body is.** (2026-12-27) The heading that the actions ask for was one function of
  time, laid down before the plan knew how far hips and feet get: which way round a second look turns, and how the body goes
  home after the last one, was decided for a body that had made every turn. A look that ended early, or two on opposite
  sides behind the figure, then left the body with its back to the second one, or spun it by nearly a whole turn. Now the
  plan asks again as often as it has laid a piece of the heading (`Authored.from` in `gait/standing.ts`), and every turn
  goes the shorter way from there. What it asks for is one thing at a time (`goalsOf`; 2026-12-28): the action that runs
  until it lets go of the body, in a pause of at most 0.4 s the next one, else the way home. In a pause of up to 1.2 s the
  next one counts too, unless home is the first part of the way to it: half way home and back again is a turn that nobody
  makes (50 to 70° there and back, with 4 to 8 steps, between two presses of one button). Actions at one place are one
  thing, and a turn that is on its way goes on where the next thing lies further on the same way. Steps to a target are made only when they land while it counts, or while something after it does that is on the same
  way round (`stepsAhead`), and what no longer counts does not lead the body on: it comes to rest within about 5°.
  Before that, all actions together shaped one heading: a body that was late still went for a first look that was over, up
  to a whole turn round, and one that was to turn on for the next look passed the first one before that let go. That rule
  replaces two older ones, the forecast of how far hips and feet get and the list of steps to leave out before a kneel or a
  crouch. Rejected: a rule per pair of looks, which each repaired the reported scenes and broke a neighbouring family.
  Rejected: to leave out turns of less than 5°: a figure that looks at one thing after the other then stood still. Rejected: to
  end the steps to every action with it, whatever follows: a body with several things to do in one direction stood still half
  way round to them. Rejected: to take targets up to 20° apart for one: it helped the steps, but not those a little further
  apart. The price is that a body turns less far to a look that is over early, and that the way to a next one on the other
  side begins only then.
- New-production default B is version 2.0.0 and writes nothing. The contact models 1, 2 and 3 are removed, and the field that chose
  them with them.
- Specs that legacy drew and this plan refuses (speeds above the walk without `gait: "run"`, a body turned toward a moving part) fail
  validation instead of sliding.
- Between a recoil, kneel or crouch and a walk the feet need time: a kneel or crouch that overlaps a walk is refused.
- Arms and chest swing a quarter cycle after the leg phase of the plan (`cyclePhase + 0.25`), which puts the opposite hand
  forward at heel strike. The clip library counts its phase from mid-stance, the plan from heel strike.
- The ground of a set is one level surface per walkable area, or open ground (`FloorSample.slope`), a pure function of the scene's seed
  that the mesh is built from: what is painted is part of it (`levelFloor`), what has a
  height is in the floor table as a level or as an object. A new set that lays a plane over its floor fails
  `tests/floor-parity.test.ts`.
- The motion engine depends on the character engine for the gait parameters, as it already did for the grasp solver.
- One walk implementation exists. The motion engine's own (validation only) shares its gait parameters.

## What the extension added

The run, steps, open ground and ARCHIVE 001–003 on this plan: decisions 17 to 25; the removal of the legacy walk: decision 26. What
changed in the three films: [FOOT_CONTACT.md](../../FOOT_CONTACT.md#archive-001003-on-locomotion-200).
