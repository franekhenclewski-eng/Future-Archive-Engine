# ADR-050. Locomotion 2.0.0: one contact-space plan for every renderer

**Status.** Accepted (draft). Stage III Part VI (global stage 4), P0 locomotion package. Which parts are connected is
in [FOOT_CONTACT.md, Status](../../FOOT_CONTACT.md#status). One question stays with the owner:
[unpin ARCHIVE 001–003](#open-owner-decision).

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
3. **Purity.** `gait/` imports only its own files, `core/math.ts` and the body-geometry modules, and takes everything
   else as input. No fps, clock, cache or renderer value enters the plan, so sequential, resumed and single-frame
   renders agree by construction (`tests/gait-purity.test.ts`, `tests/locomotion-determinism.test.ts`).
4. **Reuse from the motion engine.** `GAITS`, `blendGait`, the locomotion constants and the swing and turn timing moved
   to `gait/params.ts` with the same values, and the motion engine re-exports them. They are character-engine code now.
   The motion engine's gate (`production: false`, [ADR-048](ADR-048-engine-activation.md)) still governs motion tracks
   and nothing here: production does not run the motion engine. `planFootsteps`, `footStateAt` and `stance.ts` stay
   there. The plan walks tighter corners than `GAITS.walk` (30° per step instead of 20°, `PLAN_WALK`).
5. **Targets.** Props and sets publish their target points in the asset catalogue, and `resolveTarget` is the only
   resolver. A part that moves is marked `moving`; no action may turn the body toward it.
6. **Arrival.** The body comes to rest when legacy arrived (path length / speed + 0.25 s), so cuts and actions keep
   their timing. The cruise speed may change by up to 15 % to pay for the acceleration; beyond that the arrival moves
   and the validator reports the shift. An authored `end` wins.
7. **Turning.** Without a turn before the walk, the initial heading is the one legacy drew on the walk's first frame. Up
   to 20° stay in the hips; more needs turn steps.
8. **Refused, not approximated:** stairs, slopes, a run, and speeds outside the character's band are validator errors.
9. **One measure.** `contact-metrics.ts` holds the metric definitions and the owner's limits. Production QC and motion
   QC use the same primitives. The measure compares the drawn feet with the plan's schedule, never with flags the
   renderer reports about itself.
10. **On by default, gated by QC.** Locomotion 2.0.0 is not an option in a spec: every production that is not pinned
    uses it. The `foot-contact` QC check blocks a film over a limit, and also a film with characters that nobody
    measured.
11. **The pin.** `LEGACY_LOCOMOTION_PRODUCTIONS` (`src/core/locomotion-pin.ts`) names the productions that keep
    legacy 1.0.0: ARCHIVE 001–003, equal to the protected productions (`tests/locomotion-pin.test.ts`). Legacy is kept
    unchanged for them only, and byte-exact fixtures guard it. No environment variable or configuration key selects a
    version.
12. **Keys.** The render cache must depend on the plan, because the plan is computed in Node and is not in the runtime
    bundle: an unpinned shot's key covers the locomotion version and the hash of its plans, a pinned shot's key only
    version 1.0.0. The keys of every shot change once.

## What this does not decide

- Balance steps after a push, a knee on the floor, crouching on the toes and stepping up to a seat are reserved in the
  types (`authored-step`, `kneel-transition`, raised heels, a seated footprint). No plan emits them; the feet stay on
  their footprints instead.
- A run, stairs and slopes need their own gait and their own decision.
- The motion engine's production switch is unchanged.

## Consequences

- A film with characters cannot pass QC until its renderer draws the plan and records the measurement. An old cached
  shot without a measurement must be rendered again.
- Unpinned walks look different: they accelerate and brake, and cruise up to 15 % faster for the same arrival.
- The plan ignores `animation.contact`, and legacy keeps model 1, so the field no longer chooses anything. New-production default B is version 2.0.0 and writes
  nothing.
- Specs that legacy drew and this plan refuses (walks on stairs, `run` speeds, a body turned toward a moving part) fail
  validation instead of sliding.
- The motion engine depends on the character engine for the gait parameters, as it already did for the grasp solver.
- Two walk implementations exist while a production is pinned. The legacy one can be removed when the pin list is empty.

## Open owner decision

ARCHIVE 001–003 stay on legacy locomotion 1.0.0, with the sliding measured above, until the owner decides:
**"Unpin ARCHIVE 001–003 and re-render with locomotion 2?"** What would change on screen, and the measured values of the
films as they are: [FOOT_CONTACT.md](../../FOOT_CONTACT.md#owner-question-unpin-archive-001003).
