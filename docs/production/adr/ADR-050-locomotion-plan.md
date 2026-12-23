# ADR-050. Locomotion 2.0.0: one contact-space plan for every renderer

**Status.** Accepted. Stage III Part VI (global stage 4), P0 locomotion package: the plan is drawn and measured in both
renderers ([FOOT_CONTACT.md, Status](../../FOOT_CONTACT.md#status)). The run gait, steps, slopes and the unpinning of
ARCHIVE 001–003 [follow in the extension](#what-follows-in-the-extension).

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
   to `gait/params.ts` with the same values, and the motion engine re-exports them. They are character-engine code now.
   The motion engine's gate (`production: false`, [ADR-048](ADR-048-engine-activation.md)) still governs motion tracks
   and nothing here: production does not run the motion engine. `planFootsteps`, `footStateAt` and `stance.ts` stay
   there. The plan walks tighter corners than `GAITS.walk` (30° per step instead of 20°, `PLAN_WALK`).
5. **Targets.** Props and sets publish their target points in the asset catalogue, and `resolveTarget` is the only
   resolver. A part that moves is marked `moving`; no action may turn the body toward it. A target on another character
   (`@cast`, `@cast.handL`, `@cast.prop`) is read from that character's pose at the same time t. The runtime reads all of
   these targets, each from the other rig posed at t, before it applies any final pose (`runtime/cast-stage.ts`), so the
   picture does not depend on the order of the cast or on the frame drawn before. Characters that aim at each other have
   no first one to read. Their targets are settled together in six passes, each moving a target half of the way to where
   it is drawn. The number is fixed, not a tolerance, so the picture stays a function of time.
6. **Arrival.** The body comes to rest when legacy arrived (path length / speed + 0.25 s), so cuts and actions keep
   their timing. The cruise speed may change by up to 15 % to pay for the acceleration; beyond that the arrival moves
   and the validator reports the shift. An authored `end` wins.
7. **Turning.** Without a turn before the walk, the initial heading is the one legacy drew on the walk's first frame. Up
   to 20° stay in the hips; more needs turn steps. A walk itself turns up to 60° in its first steps, so a start further
   off its heading steps only for the rest.
8. **Speed changes inside a walk.** `pace` gives a walk more than one speed. The profile keeps closed forms for position
   and speed, so the footprints stay a pure function of the spec; two walks in a row would stop between them.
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
12. **Refused, not approximated:** what the plan has no gait for (stairs, slopes, a run, until the extension brings them)
    and speeds outside the character's band are validator errors. An identity model without a current measured foot is
    refused too.
13. **One measure.** `contact-metrics.ts` holds the metric definitions and the owner's limits. Production QC and motion
    QC use the same primitives. The measure compares the drawn feet with the plan's schedule, never with flags the
    renderer reports about itself. The measured points are drawn: vertices of the sole chosen once on the undeformed boot,
    and points fixed to the drawn foot and toe bones. The plan carries the measured sole and knee of each body, and the
    measure compares the drawn boot, ankle and knee with them (metrics 2.4.0): what a renderer draws is never its own
    reference. What is not drawn, not sampled or not on a floor of the set is reported as not measured and does not pass.
    The floor is the floor table of the set, held to the drawn ground by a ray test. A swing has its own gate, the drag:
    the owner's limits name the planted foot, and a foot that slides in its swing is the same defect on screen. It uses the
    owner's 5 mm, no new number.
14. **On by default, gated by QC.** Locomotion 2.0.0 is not an option in a spec: every production that is not pinned
    uses it. The `foot-contact` QC check blocks a film over a limit, and also a film with characters that nobody
    measured.
15. **The pin.** `LEGACY_LOCOMOTION_PRODUCTIONS` (`src/core/locomotion-pin.ts`) names the productions that keep
    legacy 1.0.0: ARCHIVE 001–003, equal to the protected productions (`tests/locomotion-pin.test.ts`). Legacy is kept
    unchanged for them only, and byte-exact fixtures guard it. No environment variable or configuration key selects a
    version.
16. **Keys.** The render cache must depend on the plan, because the plan is computed in Node and is not in the runtime
    bundle: an unpinned shot's key covers the locomotion version and the hash of its plans (the hash includes the measured
    leg and foot), a pinned shot's key only version 1.0.0. The keys of every shot change once. Nothing else moved them: of
    the 608 shot keys of the 13 specs, all are the keys of before when the locomotion entry is left out of the key, except
    those of the specs this stage edited (`testbed-hybrid-control`, `testbed-production-film`) and of the two generated
    bodies (`testbed-generated-body` S02 and S03), whose keys now name what the bodies are made from.

## What this does not decide

- The motion engine's production switch is unchanged.

## Consequences

- A film with characters cannot pass QC without the measurement of its drawn feet. An old cached shot has no record under
  its new key and is rendered again.
- The largest values of this plan, over the staged cases and the seated testbed in both renderers, against the limits:
  [FOOT_CONTACT.md, Measured](../../FOOT_CONTACT.md#measured). What legacy slides:
  [Legacy locomotion 1.0.0](../../FOOT_CONTACT.md#legacy-locomotion-100).
- Unpinned walks look different: they accelerate and brake, and cruise up to 15 % faster for the same arrival.
- The plan ignores `animation.contact`, and legacy keeps model 1, so the field no longer chooses anything. New-production
  default B is version 2.0.0 and writes nothing. Contact models 2 and 3 are removed.
- Specs that legacy drew and this plan refuses (walks on stairs, `run` speeds, a body turned toward a moving part) fail
  validation instead of sliding.
- Between a recoil, kneel or crouch and a walk the feet need time: a kneel or crouch that overlaps a walk is refused.
- Arms and chest swing a quarter cycle after the leg phase of the plan (`cyclePhase + 0.25`), which puts the opposite hand
  forward at heel strike. The clip library counts its phase from mid-stance, the plan from heel strike.
- The ground of a set is one level surface per walkable area: what is painted is part of it (`levelFloor`), what has a
  height is in the floor table as a level or as an object. A new set that lays a plane over its floor fails
  `tests/floor-parity.test.ts`.
- The motion engine depends on the character engine for the gait parameters, as it already did for the grasp solver.
- Two walk implementations exist while a production is pinned. The legacy one is removed when the pin list is empty.

## What follows in the extension

The next package of this stage part, the locomotion extension, adds what this one leaves out: a run gait with walk-run
transitions, steps up and down, slopes, and ARCHIVE 001–003 unpinned and drawn with locomotion 2.0.0, after which the
legacy controller is removed. Until then the three films stay on legacy locomotion 1.0.0 with the sliding measured above.
What will change on screen, and the measured values of the films as they are:
[FOOT_CONTACT.md](../../FOOT_CONTACT.md#the-extension-run-steps-slopes-archive-unpinned).
