# Foot contact and locomotion

How characters walk, turn, sit and stand without sliding their feet, how that is measured, and what production QC
blocks.

- [Status](#status)
- [Limits](#limits)
- [Locomotion 2.0.0](#locomotion-200): the contact-space plan every production uses: [walks](#walks), [steps](#steps),
  [runs](#runs), [acting and sitting](#standing-and-acting), [open ground and targets](#floor-and-targets)
- [Metrics](#metrics) and [reason codes](#reason-codes)
- [Measured](#measured)
- [Production QC: foot-contact](#production-qc-foot-contact)
- [ARCHIVE 001–003 on locomotion 2.0.0](#archive-001003-on-locomotion-200)
- [Legacy locomotion 1.0.0](#legacy-locomotion-100): what ARCHIVE 001–003 were made with, and how much it slid
- [Known limits](#known-limits)
- [History: contact models 1, 2 and 3](#history-contact-models-1-2-and-3)
- [Physics foot anchoring](#physics-foot-anchoring-separate)

Decision record: [ADR-050](production/adr/ADR-050-locomotion-plan.md).

## Status

| Part | Where | State |
|---|---|---|
| the plan | `src/engines/character/gait/`, `src/engines/character/locomotion-shot.ts` | on for every production |
| the validator's locomotion and furniture rules | `src/engines/story/locomotion.ts`, `src/engines/story/furniture.ts` | on |
| the metrics | `src/engines/character/contact-metrics.ts` | version 2.8.0; motion QC uses the same primitives |
| the QC check | `src/engines/qc/foot-contact-check.ts` | on, blocking |
| drawing the plan and measuring the drawn feet | the Three.js runtime (`runtime/legs.ts`, `runtime/feet.ts`, `host/foot-contact.ts`) and the Blender adapter (`legs.py`, `contact_probe.py`) | on; every rendered shot with characters keeps its measurement |
| steps (tiers, platforms, stairs) | `gait/flight.ts`, both renderers | on, [Steps](#steps) |
| the run | `gait/run.ts`, both renderers | on, [Runs](#runs) |
| slopes (open ground up to 8 degrees) | `gait/ground.ts`, both renderers | on, [Floor and targets](#floor-and-targets) |

A shot that has no measurement fails the QC check ("no foot-contact measurement"). That is intended: a film whose feet
nobody measured is not a pass.

## Limits

The owner's limits, in world space, against the floor under the foot (`FOOT_CONTACT_LIMITS`):

| Metric | Limit |
|---|---|
| stance drift | 5 mm |
| ground penetration | 2 mm |
| unintended stance lift | 3 mm |
| IK foot-contact error | 5 mm |
| sudden discontinuities | 0 |
| unexplained lock loss | 0 |

They are not tuned to a result. A film over a limit is fixed at the cause.

## Locomotion 2.0.0

One pure plan per character and shot (`planShot`, `planCharacter`) is the single source of truth for the root, the
footprints, the contact windows, the foot poses and the pelvis. Everything that needs the walk reads it: the validator,
both renderers, footstep sounds, camera tracks, continuity, the shot key and QC. The plan decides *where each foot
stands and when*; the legs follow by IK. [Legacy locomotion](#legacy-locomotion-100) did the reverse: it moved the root
and swung the legs independently, so a planted foot slid by the difference.

**A pure function.** `gait/` reads only its `PlanInput`: no fps, clock, cache, file, DOM or three
(`tests/gait-purity.test.ts`). `planShot` (Node) resolves the spec into that input: the floor of the set, the points
and targets, the body's leg and foot geometry, the pelvis movement of the idle and acting clips, and the shot's length.
`sampleAt(plan, t, drawer)` gives the pose at any time and has no state, so frame order, the start frame and resumed
renders cannot change it. There are two drawers, `procedural` and `identity`: one set of footprints, each with its own
leg and foot geometry.

**One measured foot for every reader.** `planShot` reads the measured leg and foot of each character itself
(`measurements.json`, by identity hash; for a generated body by its body request, from the same file or from the file
beside `body.blend`). No caller passes them, so the validator, the audio, the shot key, the Three.js host and Cycles
plan the same feet. The shot key covers them: another measurement is another key.

The record of the build that is drawn now is the one that counts, wherever it is: a body that was measured again after a
change of the character builder is not planned on its old committed foot. Each plan says what its foot is
(`drawers.identity.foot.source`):

| Value | Meaning | What a run does |
|---|---|---|
| `measured` | measured on the build that is drawn | draws it |
| `estimated` | measured on another build of this body | the validator warns; no run draws the cinematic body |
| `procedural-fallback` | never measured, or measured before the foot was part of the measurements | the same |

A generated body that is new is made and measured in the stage `bodies` of its first run, before anything is drawn. The
spec and the preflight are then checked again on the measured foot, so a first run cannot draw a walk that the validator
refuses on the second.

### Stance: fixed contact points

The foot has two rigid segments, the foot and the toes. In every phase the planted points do not move, whatever the
body does:

| Phase | What turns | Points that hold |
|---|---|---|
| heel strike → flat | the foot lowers about the heel | heel |
| flat → heel off | nothing | heel and ball |
| heel off → toe off | the foot rises about the toe joint; the toe segment stays flat | ball and tip |
| standing | nothing | heel, ball and tip |
| standing with a raised heel (a crouch, the rear foot of a kneel) | the foot turns about the toe joint; the toe segment stays flat | ball and tip |
| swing | the foot travels to the next footprint with zero speed at both ends; its lowest point rises over the floor by the clearance of the step, whatever the foot's pitch | none |

A planted foot never pivots: its yaw is fixed from heel strike to toe off, and the hips take the turn of the body.
Where two phases of a stance meet, the later one counts; the instants at which a foot lands and lifts belong to the stance.
The plan and its contact schedule agree on both.

**A heel takes its time to rise.** A walk gives the heel a share of the stance. Before a step in place (a turn step, a step
to or from a seat, a balance step, the step into a kneel) the heel rises 8° in 60 ms. When the leg must reach a foot that the
hips have left behind, the heel rises further, and begins earlier in the same measure: never faster than 133°/s on average,
and only as far as the time since the foot stood flat allows. The pelvis goes down by the rest. A foot in front of the hips
is lifted at 8°, because a body that steps back does not leave over its toes (`raisePushOff` in `gait/pelvis.ts`, `leadHeels`
in `gait/standing.ts`). The heel of a step in place therefore never rises faster than about 1.1 m/s; the tests hold it below
1.15 m/s for every character, seat height and drawer. The foot-contact check has no limit for this: a fast heel over still
toes slides, sinks and jumps nowhere, so none of its values sees it.

### Walks

- **Speed.** `speed` × the character's `gait`. Step length and cadence follow the speed and the leg length
  (Froude scaling, calibrated in the motion engine: `gait/params.ts`). A walk that is given a slow speed takes longer steps and
  fewer of them than that law gives, as recorded walkers do (up to 13.5 %, `slowWalk`; from about 0.95 m/s on, nothing changes).
  The walk accelerates and decelerates. A slow walk takes longer to stop than to start: at least 1.07 of its steps, and more
  by as much as they are longer than that law (`stopStretch`), so that in a walk of five footprints or more the last step is
  no longer than the ones before it up to 0.7 m/s and at most 4 % longer at 0.7 to 0.9 m/s. The hips sink in it by up to 3.4 cm
  up to 0.7 m/s and by up to 4.6 cm, at up to 0.28 m/s, at 0.7 to 0.9 m/s. One walk can change its speed on the way: `pace: [{ "from": 1, "speed": 1.3 }]` walks at 1.3 m/s from the second
  point listed in `path` on. `from` counts the listed points from 0, and the place where the character stands is not one of
  them: up to the first `from` the walk goes at `speed`. The levels are joined by raised-cosine ramps of 0.5 to 0.9 s around
  the path point, the arrival rule scales them together, and the cadence follows. The start has the steps of the first speed
  and the stop those of the last one, for which it is timed; in between, the slowest speed says how long the steps may get.
  A walk that gets faster on its way, to 0.7 to 0.9 m/s, sinks by up to 4.9 cm, at up to 0.3 m/s, in its stop (6.9 cm
  with the cadence of its first speed), little more than a walk of one speed (400 random walks of each kind, 1 to 4.4 m long,
  five footprints or more; with three or four footprints both sink by up to 6.4 cm). A walk without `pace`, or with the same
  speed at every point, has one speed.
- **Arrival.** The body comes to rest at path length / speed + 0.25 s after the start, as the specs were timed before
  locomotion 2.0.0, or at the action's `end` when it has one. To pay for the acceleration, the cruise speed may change by up to
  15 %, and where whole steps do not fit into that time, the walk starts and stops over up to 1.4 times as long; if
  that is not enough, the arrival moves and the validator says by how much. A walk over steps, or one with a run in it,
  has no such arrival to keep: it takes the time its steps need, and only an authored `end` is held (or refused with the
  earliest one that is possible). The longer steps and the longer stop of a slow walk need more room and more time, also at a stop and a
  turn on its way. A walk that would be refused for that, because it misses its `end` or that of the shot, comes to rest too late for a
  kneel, crouch or sit that follows it, or has no room to change its speed, takes the usual steps and the usual stop instead, all of it
  (`walkWithout`, `layWalks`), and so does the walk before it, if it is that one's arrival that it waits for. If that does not help, it
  leaves out a first or last speed that is too short for its start or stop, and the validator names that speed (see Corners). So nothing is
  refused that the usual steps can walk: no `end`, no shot, no change of speed and nothing that follows the walk. A speed that
  has its room is never given up for the time: an `end`, a shot or a kneel that comes too early for it is refused, with the time that the walk
  needs. With the usual steps the hips sink by up to 38 mm in the last step (120 random walks of 0.4 to 0.8 m/s, a third of them round a corner). A walk that
  arrives after the shot although its speeds alone would not is an error that names both times. A walk that the end of the shot cuts
  on its way, without an `end`, has no arrival to keep either: it cruises at the speed it was given, so at the cut the character is
  where the shot was framed for (`shotEnd` of the plan's input).
- **Corners** up to 90° are walked as an arc of at most 30° per step. A sharper corner, and one whose segments are so
  short that the arc could only be walked below 0.3 m/s, is a stop, a turn on the spot and a new start, at any speed of the walk.
  A tight arc has no room for the longer steps of a slow walk: its steps shorten toward it over half a metre and grow again
  behind it. A tight arc
  slows the walk down around itself (`SpeedZone` in `gait/profile.ts`): the ramps of `pace` lead into the arc and out of it, and
  the straights before and after it are walked at their own speed as far as they have room for the ramps (1.2 m + 3 m with a 90°
  corner at 1.42 m/s reaches its speed and arrives 2.8 s late; when the arc set the speed of the whole walk, it was walked at
  0.38 m/s and arrived 7.7 s late). On a path with such an arc, or with steps, every speed of `pace` is walked where
  there is room for it. A first or last stretch that is too short to come up to its speed, or to stop from it, takes the room that it lacks
  from the one beside it, if that one is no slower, so its change comes earlier or later than the path point (the validator warns above
  0.25 m). A stretch without room for its speed is walked at the highest speed that it has room for, and never slower than the faster of
  its slower neighbours: no short stretch holds the rest of the walk to a creep. A speed that the walk comes no nearer to than 15 % is
  a warning with the speed that it goes there instead. The body eases into and out of the arc: its turning rate rises and falls over 0.2 s instead of
  jumping at the ends of the arc.
- **Turns.** A walk that starts off the body's heading turns in its first steps, up to 60° at 0.7 m/s or more. The shorter
  steps of a slower one turn less: about 55° at 0.65 m/s, 47° at 0.6, 40° at 0.5 and 36° at 0.4. Beyond that the body turns
  first, in pairs of turn steps (0.96 s each), only as far as the first steps cannot: one pair for the next 50° (up to 110°
  at 0.7 m/s or more, 86° at 0.4), two for 100°, then three. The last turn step pushes off into the walk. An action with a
  target turns the body (every clip except `look`, `look-around`, `walk` and `sit`): up to 20° in the hips, beyond that with
  pairs of turn steps, 50° in a second. The body turns to one thing at a time, the one that counts (`goalsOf` in
  `gait/standing.ts`): an action from its start until it lets go of the body, 0.4 s before its end; in a pause the next
  action, at once, when it begins within 0.4 s, or within 1.2 s and the body's own heading is not on the way to it;
  otherwise the way home, to its own heading. So in a pause of up to 1.2 s the body does not turn away from what comes
  next and back again; in a longer one, or when it kneels or crouches in between, it goes home. Before a sit nothing that is
  over or yet to come turns the body away from its seat. A body with its back to the seat (within 5°) stays as it stands,
  however long the pause before the sit is: a figure that works at a place whose chair stands behind it sits down there
  without a turn. Another one goes home when its own heading has the back within 15° of the seat, and else turns its back to
  the seat. After a walk, a kneel or a crouch it goes home, and so it does on the floor point under the seat, unless
  something goes on through the sit ("Which way it sits" under Sitting, below). A sit whose seat is out of reach is refused
  and turns nobody. While it sits it does
  not turn, and the pause to the next action counts from the moment at which it is up again (at the end of the sit, or as it
  walks off or sits down on another seat): a figure that gets up and works on at its place within 1.2 s does not turn away
  from it, and after a longer pause it goes home. An action that
  begins as the character sits down, or after that, or up to 1.2 s before the sit and goes on through it, does not turn it
  away either: the hands take that up as it sits down. (Exceptions are a `turn` that says which way it sits, and what brings
  it nearer to its way; one that ends within the first 0.4 s of the sit turns it when it begins more than 0.4 s before.) The
  body also goes home when a `look` of more than 0.4 s in the pause has a target that the head does not reach (70° to a
  side) from there and that is
  nearer to the body's own heading. (An action far to the side after such a look then needs the time of its whole turn again:
  about 2 s at 90°, 3 s at 120 to 150°.) In the pause before a sit it does not: there the face stops short of such a target,
  and no warning says so. Look at it before the work, or let it lie within 70° of the place. In a short pause the body therefore turns before the next action begins, up to 1.6 s
  ahead of it and often all the way: a reaction to a cue, such as a `stare`, `turn` or `point` at something that happens,
  needs a pause of more than 1.2 s before it. Two actions at
  one place, or in one direction (less than 0.5° apart), are one thing to the body: a figure that looks at a panel and
  presses it twice turns to it once, and one that presses it again a second later stays with it in between. The body
  stays with a target that it has reached for as long as the action counts, and what no longer counts never leads it
  on: it comes to rest within about 5° (8° in the short time that the end of a walk leaves). So an action that lets go
  before the whole turn could be made is turned to as far as fits into its time: as far as the pairs of steps take it
  that land by then (a target 120° to the side: 50° in 1.25 s, 69° in 2 s, 100° in 2.5 s, all of it in 3 s), or as far
  as the hips turn alone (a target 90° to the side: not at all in 0.3 s, 8° in 0.6 s, 17° in 0.8 s, 20° in 1 to 1.2 s).
  Fewer pairs are taken where more of them would leave the hips no time to lead and so turn the body less. The hips turn
  back over 0.4 s up to 25° and over up to 1.1 s for 180°, the feet with turn steps. (A sit that begins as an action to the
  side ends finds them back from up to about 20°: they turn alone in the last 0.4 s of the action. They do so only on
  their way home, not to an action that begins just before the sit.) Facing a target that begins within
  0.5 s after the walk begins before the walk ends, so the closing step already turns. An action that begins during the
  walk waits with its turn until then. One that is over less than 0.2 s after the walk has come to rest does not turn the
  body at all if it had to wait for longer than it then has left before its last 0.4 s: it would be over before the body
  had turned. Every turn goes the shorter way round from where the body is as it sets off (not from the target of the
  action before, which it may not have reached), and so does the way home: a body that has gone on from 120° to 240° goes
  on to 360°. (Only one that is up to 10° past half a turn goes on, or back, the way it has begun; and in a pause it goes
  by its own heading if that way is no longer.) The head looks at a target behind the body over the shoulder where that
  first lies; when the face would come to look away from it there, because the body turns on through its back to it, it
  looks over the other one from the start (`gaze.ts`). A turn takes its time whatever is asked for: for a second target on the other side,
  120° further round, the body needs three pairs of steps, about 3 s, and one that is looked at for 1.5 s it comes 70 to 100°
  nearer, when it had come round to the first one. Steps to something are made while it counts, or go on to what counts after
  it when that is on the same way round (`stepsAhead`): a figure that works at one thing after the other in about one
  direction, also right after a walk, comes round to them as to one that lasts as long, and does not stand half way
  until the next one begins: a turn that is on its way goes on where the next thing lies further on the same way, and
  is not begun again. Such steps never pass a target that still counts, and are at most 10° less far round to it when
  it lets go of the body than those that fit into its own time. What the hips make of a turn alone, they make as
  evenly as a turn without steps, or less of it, and no faster than about 75° a second (the fastest moment of 20°
  in the 0.4 s blend of an action), unless a walk or turn steps have set them going faster; they take up to 1.5 s for it. The hips
  go as far toward the next target as they can stop within their range, and the feet follow with turn steps
  when no kneel or crouch keeps them. The hips never twist more than 35° against a planted foot; the validator reports a
  plan that would. Where the turn steps take over hips that already turn fast (a walk whose closing steps open toward the
  target), the rate fades in proportion to it instead of stopping and setting off again (`gait/standing.ts`).
- **Speed band.** Each character has one, from 0.3 m/s to the fastest walk its legs reach (at most 1.8 m/s). A faster
  speed is a run and has to say so: [Runs](#runs).
- **Straight legs.** No height of the hips is authored. The pitch of the foot, its place under the hip and the bend of the loaded
  knee follow recorded walkers (Fukuchi, Fukuchi and Duarte 2018), the figure's own leg gives the height, and the pelvis is the
  highest smooth curve over the whole plan that both legs reach (`leastDrop` in `gait/pelvis.ts`). The knee at every named moment
  of the stride lies inside the range of 42 people (`tests/gait-knees.test.ts`); where a walk is at the edge of that range is in
  [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

### Steps

A walk may change its level: over the edge of a platform or tier, or up and down a flight of steps
(`src/engines/character/gait/flight.ts`).

- **One table.** The treads that a set draws are the ones the feet stand on: `src/engines/render/library/stairs.ts` gives
  base, rise and depth to the runtime's `stairs()` and to the floor table. `tests/floor-parity.test.ts` holds each tread to the
  picture, and the way from the last tread onto the upper floor to be without a gap, a lip or a railing.
- **One print on every tread**, and a whole print before the first riser and behind the last. A tread is shorter than a boot
  (0.30 m against 285 to 343 mm). Up, the tip is 15 mm in front of the next riser and the heel hangs back over the edge; down,
  the heel is 12 mm in front of the riser behind it and the toes hang over. The ball is always on the tread, at least 60 % of
  the sole with it. A stance says what it stands on (`Stance.support`): a point over the edge bears nothing and is no contact.
- **The phase is fitted, not the prints.** The steps fix where the prints are. The walk takes a whole number of steps
  before, between and behind them, at a cadence within 15 % of its own.
- **The pace of the steps:** one tread in 0.58 s, about 0.5 m/s, with ramps before and after (the same speed zones as at a
  corner). It follows from the treads, not from the authored speed.
- **The swing has its own timing** (`Stance.swing`, `xzFrom` and `xzTo`): up, the foot rises first and moves forward late; down,
  it is over the next tread before it goes down. The planner takes the lowest swing that clears every edge under the way of the
  whole sole; one that waits for the riser, or that is over its tread early, only where that saves height (`PLAN_STEPS.late`,
  `early`).
- **The ankles bend as far as people's.** Over steps the shin leans far forward: going down over the foot that is left behind,
  going up over the foot that lands ahead. So a foot lands on its ball in both directions, the heel 8° up on the way up and 12°
  on the way down; it leaves its level early, with the heel rising to 35° or 50°; and the body is on its way up before the foot
  lands (`PLAN_STEPS`: `landing`, `pushOff`, `rise`). In walks of 1 m/s the test holds planted and swinging ankles to
  26.1° up and 35° down: the mean and two standard deviations of 30 people on steps of 200 by 255 mm at their own speed (18.5 ± 3.8°
  up, 30.6 ± 7.3° down; Lewis et al. 2015, *J. Electromyogr. Kinesiol.* 25:982-989, doi:10.1016/j.jelekin.2015.07.011), and going
  down no more than the `MAX_DORSIFLEXION` of a crouch.
- **A leg is lifted as far as the step asks for,** as people's is (`tests/gait-steps.test.ts`; Reznick et al. 2021, *Sci. Data*
  8:282, ten people on steps of 97 to 162 mm). Up, the toe joint is carried over the edge and has risen by 0.75 of the swing
  (`Stance.swing.raisedBy`), and the toes hang down early and by the height of the riser (`tuck`): not at all up to 50 mm, 44° at
  most. Down, the foot turns to its landing in the first 0.7 of the swing (`turnedBy`), and the hips go ahead of the root by 0.08 of
  the leg length (`PLAN_STEPS.lead`, `leadAt` in `gait/flight.ts`), so that the rear foot comes past them from below. The thigh
  (from the vertical) and the knee of the leg that swings, at their most, for walks of 1 m/s of figures of 1.6 to 1.9 m:

  | Steps of the sets | up: thigh, knee | down: thigh, knee |
  |---|---|---|
  | one of 120 mm (laboratory) | 52°, 86° | 44°, 79° |
  | of 175 mm (control centre) | 59°, 102° | 47°, 96° |
  | of 200 mm (observatory) | 63°, 107° | 51°, 101° |
  | people on steps of 200 mm (Lewis et al. 2015): hip flexion, knee | 65.5 ± 9.9°, 96.7 ± 14.2° | 39.2 ± 6.9°, 93.7 ± 6.1° |

  The test holds these walks, down, below 53° and 105.9° (the mean and two standard deviations) and the thigh below that of a leg
  that swings up. It holds the way up to the mean and two standard deviations as well: flights of 97, 120, 146 and 162 mm to the
  recorded people on the same steps, the first step and the later ones apart; the laboratory's step to theirs of 120 mm, the control
  centre's to theirs of 162 mm, the observatory's to those of Lewis et al.
- **Other speeds and figures reach a few degrees further.** The steps fix the prints and their pace, but the phase in which a walk
  comes to them depends on its speed, its start and the length of the leg. The largest values in about 2300 walks of 0.5 to 1.5 m/s,
  of all figures of the library on both renderers' legs and of other heights from 1.55 to 1.95 m, with starts and stops at random:

  | Steps of the sets | up: thigh, knee | up: ankle in the air, planted | down: thigh, knee | down: ankle in the air, planted |
  |---|---|---|---|---|
  | one of 120 mm (laboratory) | 55°, 87° | 27°, 21° | 50°, 85° | 34°, 31° |
  | of 175 mm (control centre) | 63°, 104° | 26°, 31° | 54°, 99° | 37°, 33° |
  | of 200 mm (observatory) | 65°, 108° | 30°, 29° | 55°, 103° | 37°, 36° |

  On one riser of 192 mm the ankle in the air bends by up to 39°. Against the mean and two standard deviations of people: going down
  the knee (105.9°) and the ankles (45.2°) stay inside, and the thigh (53°) is up to 2° over them; going up the ankles (26.1°) are up
  to 4° over them, and the thigh at the control centre up to 4° (59.2° on steps of 162 mm). The test walks the cases with the largest
  values. Other numbers for `lead`, `landing` and `turnedBy` move these values without curing them: hips further ahead (0.12) lower
  the thigh going down by 1 to 3° and bend the ankle in the air by 2° more; a foot that turns later (0.8) or lands further toe-down
  (16°) eases that ankle by up to 3°, lifts the thigh by 1° and bends the knee by 2° more; both together lower thigh and ankle by 1
  to 2° and bend the planted ankle by up to 1° more.
- **Which swing a step takes.** A step on one level, and one on open ground, swings as recorded people do (low, the toe joint
  carried forward, `swingShare`). A step to another level and a step of a run have no recording: they keep their own swing
  (`ownSwing` in `gait/foot.ts`; the higher clearance `STEP_CLEARANCE` or `PLAN_RUN.clearance`) and the smooth push-off. Every
  walking swing is lifted over the first millimetre of its way and set down over the last three (`LIP`); on open ground, where a
  print may lie up to 1.5 mm in the ground, by as much more (`FIT.into`).
- **The pelvis climbs step by step** (`PlannedWalk.climb`): up from before a foot lands on the higher tread, down from three
  quarters of a step before one lands on the lower tread, so that the leading leg reaches it. The height and its speed are
  continuous.
- **Refused, with the reason in the message:** see [What the validator reports](#what-the-validator-reports).

### Runs

A walk action runs where it says so: `gait: "run"` on the action, or on an entry of its `pace`. Without the field it is a walk,
also in a `pace` entry after a run (`src/engines/character/gait/run.ts`, numbers in `PLAN_RUN`, `gait/params.ts`).

```json
{ "clip": "walk", "start": 0, "speed": 1.35, "path": [[0, 0, 0.2], [0, 0, -8.4], [0, 0, -11.8]],
  "pace": [{ "from": 0, "speed": 2.5, "gait": "run" }, { "from": 1, "speed": 1.35 }] }
```

- **Speeds.** From the top of the character's own walking band to 3 m/s, so that no speed between the two is refused. The slowest
  run is 1.36 to 1.48 m/s, by the length of the legs; one that is given slower is run at that speed.
- **The steps** are those of a schedule with negative double support: a running foot lands after the other one has left the floor.
  At 2.5 m/s a character of 1.75 m takes 2.69 steps/s, with 0.29 s on the floor and 0.09 s in the air.
- **From walk to run and back.** A body at rest cannot take off, so a run begins and ends as a walk. The gait changes where the
  change of speed passes Froude number 0.42 (1.96 m/s for that character), as people do: into the run at the first heel strike after
  that, back at the nearest one. (Where the run too began at the nearest one, a slow walk stood on its last foot for up to 0.74 s before the
  first flight, with the hips 17 cm down. Now they go as far down as in the run itself: by up to 12 cm at up to 2.7 m/s and
  15 cm at 2.9, in 270 such walks.) A run that has no room for its two flights after that heel strike begins at the nearest
  one after all, unless the walk makes the room with one step more or less: of the numbers of steps that it can take, it
  takes the one with the hips highest. In 570 runs of 1.6 to 3.2 m, half of them round a corner, the hips go down by up to
  14 cm, and by 14.5 in one that is itself so deep (before: 16 cm, and 19 round a corner, in the last step of a slow walk).
  Over the steps around the
  change the double support goes, for example, from 0.20 through 0.06 to -0.10 and -0.17: no step is exactly between the two. A run has
  at least two flights and two walking steps after them; a path without room for that is refused.
- **The body falls and springs.** In a flight the pelvis moves on a parabola of 9.81 m/s². In a stance the floor pushes it back
  up, with half a sine of force; contact and flight time give the bounce, 84 to 97 mm at 2.5 m/s. The floor never pulls. Height and
  speed are continuous at every landing and lift-off.
- **The feet** land on the heel, 12° of knee bend, and hold their footprints as in a walk. The limits are the same.
- **The upper body** changes with one number of the plan, `pace` (0 a walk, 1 a run): 8° of lean, bent elbows, arms that swing 30°
  against the legs. Both renderers read it, with the same numbers (`RUN_UPPER` in `runtime/clips.ts` and `locomotion.py`).
- **Sound.** One contact for each running step, louder and shorter than a walking one.
- **Refused:** a run on steps or over ground that is not level (the pad of the station is), outside its band, or without room.

Cadence and contact time are fitted to published measurements of people on level ground, the joint angles to published curves; the
run they are held to is in `tests/gait-run.test.ts`:

| At 2.5 m/s | Measured on people | The plan (1.60 / 1.75 / 1.90 m) |
|---|---|---|
| cadence | 2.69 ± 0.15 steps/s (Fukuchi et al. 2017) | 2.85 / 2.69 / 2.52 steps/s |
| contact | 279 ± 24 ms (Patoz et al. 2022) | 267 / 293 / 298 ms |
| flight | 92 ms (Patoz et al. 2022) | 84 / 86 / 83 ms |
| time on the floor, share of the cycle | 0.377 (Patoz), 0.39 (Fukuchi), 0.41 at 2.3 m/s (Van der Meulen et al. 2024) | 0.38 to 0.39 |
| knee at the landing | 11° (3 to 18°) | 12° |
| knee, most in the stance | 43° (36 to 52°) | 49 to 52° |
| knee at the lift-off | 15° (8 to 23°) | 15 to 23° |
| knee, most in the swing | 92° (78 to 107°) | 97 to 98° |
| ankle, most bent | 23° (18 to 27°, highest 29°) | 30° |
| highest push of the floor, body weights | 2.30 (2.11 to 2.53) | 2.6 to 2.7 |
| change of gait | up at 1.93 ± 0.14 m/s, down at 1.85 ± 0.10 m/s | 1.88 / 1.96 / 2.05 m/s |

Ranges in brackets are the 5th to 95th percentile of 62 legs, read from the published curves of Fukuchi et al. Two values of the
plan lie above them, both from legs that are bent a little more under the body than the median runner's: the ankle by 1 to 3° and
the push of the floor by 0.1 to 0.2 body weights.

Sources: Fukuchi R. K., Fukuchi C. A., Duarte M. 2017, *PeerJ* 5:e3298 (data: figshare 4543435); Patoz A. et al. 2022, *Front.
Physiol.* 13:1044363; Van der Meulen E. et al. 2024, *J. Hum. Kinet.* 94:37-45; change of gait: PMC3778697. Numbers were read from
the papers; no data file of theirs is in the repository.

### Standing and acting

The feet keep their footprints through every clip; the clip moves the pelvis (reading, typing) and the legs reach the
feet by IK. When an action takes the body off its feet, the feet answer (`gait/acting.ts`):

- **Recoil.** The body moves back 0.2 of the height, off the feet. One foot steps back under it at once: 0.35 s after
  the start of the recoil the hips are at least 20 mm inside the support of the feet again. The foot returns beside the
  other when the body comes forward. Turn steps in between keep it back. A walk that starts first begins with it.
- **Kneel.** The right foot steps back onto its toes, the knee rests on the floor, the left foot stays flat. The foot stands
  on its toes 0.02 s before the knee is down: the heel, still on its way up, took a knee that came down with it up to 1.3 mm
  along the floor, and up to 10 mm in a plan without the acting of the body, which no shot has. The rear footprint follows from
  the leg. It points to what the character kneels to, or as near to that as lets the hips turn from it to everything that
  the body turns to while the foot stands there: the hands may work on the other side of the kneel. The pelvis is as high
  as the knee of each drawer needs, at every moment, also while the body turns to a target at the side. The knee rests on
  what is drawn: the cap, the folds and ribs of the trousers and the knee pads of a procedural body, the knee guard or
  the trousers of an identity model (`leg.knee`).
- **Crouch.** Both heels rise about the toe joint, as far as the ankles need to stay within 35° over the whole crouch,
  the turn to a target at the side included.

While a foot steps, and during a whole kneel or crouch, the body turns only as far as the hips allow (20°): no foot can take
a turn step then. A turn to its target that would be too fast for the hips takes up to 1.5 s instead of 0.8, and still comes
as far as they reach. The body stays with its target until the kneel or crouch lets go of it, 0.4 s before its end, as with
every other action. Before a kneel or crouch the feet do what they can: the body sets off for the new target as the action
before lets go of it, and takes no steps that would land once it has begun. Between two things that the hands do during the
kneel the hips come back, so the arms pass the raised thigh and the helmet. The feet carry one of these at a time: a kneel
or crouch cannot overlap a walk, a sit or another kneel or crouch (one that ends before the closing foot is down, up to
0.18 s after the arrival, would not be drawn at all and is refused), a recoil cannot begin during a kneel, and a kneel lasts
at least 0.8 s (0.4 s until the foot has stepped back and the knee is down, 0.4 s up again), longer when the foot is still
on another step.

**Sitting.** Every `sit` of a shot is planned (`gait/sitting.ts`). Seated, both feet stand flat where the seated legs of
`posture.ts` put them (`seatedLegs`), about 0.42 m in front of the seat point, and the hips rest on the seat.

- A sit that runs at second 0 opens on the seat. One without an `end`, or with one at the end of the shot, stays there.
- A sit that starts inside the shot sits down from its `start` on: the hips go back and down in 0.8 s over feet that do
  not move. One that ends inside the shot is up again at its `end`, in the same way.
- A character that stands on the floor point under its seat first steps out in front of it, one foot after the other
  (about 1 s), and steps back when it is up. One that stands in front of the seat needs no step. Every step has a
  planned swing and the reason `authored-step`; no foot is moved in any other way.
- **Which way it sits.** Every sit has one heading, and the character sits down within 28° of it, or the sit is refused. In
  front of a seat that is its back to the seat. On the floor point under the seat, or less than 0.2 m from it, its place
  does not say which way the chair looks, so it is what the character faces as it sits down: a `turn` that begins before the
  sit, however shortly, and goes on through it (one without an end does); without one, another action that goes on through
  the sit and to which the body could turn for more than 1.2 s before it: from its start, but not before the last 0.6 s of a
  walk, nor before the character is up from an earlier seat; else its own heading. What begins later than that is what its
  hands take up as it sits down: the body does not turn to it, unless it brings the character nearer to that heading. (So a
  character that would face its seat only in passing, on the way to such a thing, does not sit down there.) A `turn` counts
  before any other action: a character that has one running and still faces something more than 28° beside it as the sit
  begins is refused. A `turn` to the place that a look has just had goes on when the look is over, as if there were no look.
  A sit that is written for before its walk comes to rest begins as the closing feet are flat, 0.18 s after that, and is
  judged then, by what was asked of the character until then.
- **What a refused sit says.** Where the character stands and how far it is off that heading; the action at fault: the one
  that it has not come round to, or not turned back from (of several the one that was over last), or that goes on through the
  sit and holds it away from its seat, or the walk that ends in the wrong place; and a start at which the sit works, tried
  out by the plan with everything else as it is, the walk before it too (its last steps turn to what counts then). That is
  the first later one, or the nearest before or after where something holds the character away. When nothing but a move of
  what begins with the sit helps (a `type` without an end that begins with it would turn the character away as soon as the
  sit begins later), the message names that too: "start the sit at 5.80s or later, and move the `type` at 4.3s by as much".
  Where the `end` as it is written would be too early for one of the starts that are named, or the sit too short for them, it
  says how long the sit has to last: "start the sit at 5.80s or later, and let it last at least 2.29 s". A second sit on a
  chair can be too short at its own start: when it lasts less than about 2.4 s the character waits in front of the chair and
  does not turn before it, and the message says only that. Where no start works it asks for more time, and names what has to
  go on, to end earlier or to begin with the sit when time alone does not help; a chair that stands less than 28° askew but
  more than 0.2 m beside the character asks for another place or a `turn` instead, however late the sit is.
- When time is short, sitting down and getting up take 0.6 s each. Faster than that the hips would fall: 0.33 m in the
  0.4 s of an action's blend needs 1.2 times the acceleration of gravity.
- A walk, or a sit on another seat, ends a sit in time to get up and step away. Between two sits that are close together
  the feet wait in front of the seat.
- The heading does not turn while the character sits, and no action moves its feet. The trunk leans over the feet on the
  way down and up (at most 0.4 rad), in both renderers from the same number of the plan.

### Floor and targets

- Footprints stand on the floor of the set (`floorAt`), raised levels included. A walk over steps: [Steps](#steps).
- **Open ground** (`ground` of a floor entry; the dunes of `station-exterior`) is a pure function of the scene's seed
  (`src/engines/render/library/terrain.ts`), read on the drawn triangles; the mesh is built from the same numbers. A
  footprint there carries the plane of the ground under the whole sole (`Footprint.tilt`, pitch and roll, at most 8
  degrees), and `gait/ground.ts` lays it so that the worst point of the sole is as near to the ground as a flat sole can
  be. Heel strike, heel-off and the raised heel turn about axes in that plane. The swing goes from one plane to the next
  and clears the ground under it, and the root follows the ground, averaged over 0.4 m of the path. On a level floor nothing
  of this exists and the plan is byte for byte the one without it.
- Paint has no height. Roads, lines, zones and the corridor's grating are cut into the floor of the set (`levelFloor`,
  `src/engines/render/runtime/geometry.ts`), so a foot stands on a line as on the floor beside it, in Three.js and in
  Cycles. What stays higher than the floor is a real step or an object: tiers and their edges, platforms, plinths,
  the station's pad.
- **What gives way to a character.** `objectsIn` (`src/engines/render/library/floors.ts`) is the furniture of a set in one shot: a
  stool of the control room that nobody sits on is drawn 65 cm further aside for a character whose place in the shot is within
  10 cm of its rim. The picture and the validator ask the same function. The laboratory's door stands open beside its approach
  (`LAB_DOOR`), and the entrance of the control room slides open for who comes through it.
- **Props on open ground** stand on the drawn ground under them and lie along its slope; the height in a spec counts from there. The
  same for a target point of the prop (`@crate.top`), so the plan, the validator, Three.js and Cycles look at one place.
- The whole sole is checked against that floor, not single points: planted soles as a polygon, and a swinging foot along
  its way (`gait/sweep.ts`), so a foot that passes through a plinth, a step or a post is an error.
- An `@` target means the same place in every consumer, through one function (`resolveTarget`,
  `src/engines/render/library/catalog.ts`): a prop's or a set's fixed point; another character (its planned position);
  or a moving part, at which an action may look but not turn the body.

### Which foot is planned and which is drawn

The plan rolls one foot outline over the floor, so the outline must be that of the drawn boot.

- **Procedural rig:** `proceduralGeometry` describes the boot that `shoe` in `runtime/outfits.ts` builds. No vertex lies
  outside the outline, the flat soles agree exactly, and at steep angles (up to 80°) the facets of the round parts stay
  up to 1.33 mm inside it (`tests/locomotion-drawn-boot.test.ts`, every character of the library).
- **Identity model (Three.js):** the plan uses the foot measured on the model with the sole level. Without a current one
  the shot is refused, never drawn on an estimated foot. The foot and toe bones take their rest from the bind matrices
  of the skin, where the sole is level; the reference pose P0 tilts the foot by 1° to 7° and is not used for them. The
  toe bones turn together about the toe line of the plan, as in Blender (`src/engines/cycles/blender/legs.py`).
- **Blender:** the adapter keys the evaluated rig from the same samples of the plan, with the same measured foot.

Measured on the three production identities, a 1 m/s walk with a stop, every vertex of the drawn boot at 60 Hz in the
Three.js path, before that (researcher / operator / security): the toes hovered 51 to 53 mm over the floor in the push-off
and drifted 54 to 63 mm, and the planted sole stood 18 mm too high.

### What the validator reports

`fae validate` plans every shot with `planShot` and reports (`locomotionIssues`,
`groundIssues`, `furnitureIssues`):

| Severity | Finding |
|---|---|
| error | a speed outside the band of its gait, on the action or in `pace`; on a path without a tight corner and without steps, a `pace` speed without room for its ramp (none of them is walked then); a run on steps or on ground that is not level, or without room for two flights; a walk over steps or with a run in it that arrives after the shot although its speeds alone would not; a walk off the floor; steps that cannot be walked: a riser above 200 mm, a tread that holds too little of the sole, steps crossed at more than 15°, a walk that starts, turns, stops or acts on them, too little room before or behind them, up and down again without a place to stand, a walk that leaves a flight at its side (the text names the way the steps go, their middle and how wide they are for both feet); a foot on open ground steeper than 8 degrees; a foot on an uneven place or through a part of the set; a foot beyond the leg's reach; hips twisted more than 35°; an `end` that cannot be met; a walk that arrives after the shot although path length / speed + 0.25 s is inside it; an action that turns the body toward a moving target; a kneel or crouch that overlaps a walk, a sit or another kneel or crouch; a recoil that begins during a kneel; a kneel too short to step back and up again; a sit without the time to sit down and get up again, without a seat point, or with a seat that is not behind the character |
| warning | an arrival moved by more than one frame; for a walk over steps or with a run in it also how much later than its speeds alone it arrives, with the reason: the slowest speed at a corner, or how long the character stands between two parts of the way; a corner cut by more than 0.25 m; turn steps slower than the turn; a change of speed more than 0.25 m from its path point; at a tight corner or steps, a `pace` speed without room, with the one that the walk has there; a recoil with no level floor behind it for the balance step; a sit that begins later or ends earlier than authored, by more than one frame, because the character still walks or has to walk off; a cinematic body without a current measured foot; a foot in something that stands on the floor of the set; a walk whose path has no length (the character stays where it stands) |
| note | a cruise speed changed by more than 2 % |

The message of a refused sit, kneel or crouch names what it needs: the earliest `end`, the earliest start of a sit whose
character has not yet turned back from what it faced before, how long the sit has to last then, the earliest start of the
next walk, the time at which the character has stood up, or the place to stand.

Schema and story rules refuse a `pace` that is not on a walk, whose points do not increase, or that starts at the last point.
The ground rules apply to every production: every point of a path has to be on the floor there, a tread included.

### Furniture

The floor table (`src/engines/render/library/floors.ts`) also has the outline of what stands on each set's floor: desks,
stools, racks, crates, railings, stilts. `fae validate` warns when a planned foot is in one of them, with the name and the
place; the story generator stages nobody there. `tests/floor-parity.test.ts` holds the outlines to the drawn sets, and
`tests/cast-clear-of-set.test.ts` looks at every committed production: no foot, shin or standing thigh
is in anything drawn, set or props, and two characters stay 5 cm apart or more. The two shots of ARCHIVE in which two people are
in each other's way are named in that test ([KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md)).

ARCHIVE 001–003 went through five things that are drawn, once their feet were on the plan. Their specs are protected, so the sets
gave way: the laboratory's door stands open beside its approach (001 S03); the control room's entrance is where the shots, the
floor table and the lamp over it have it, at x = 2 on the top tier, with a passage behind it (003 S01); the outer desks of its row
C stand 35 cm further out (003 S05); and a stool that nobody sits on is pushed aside (002 S03, 003 S03).

## Metrics

`measureFootContact` (`src/engines/character/contact-metrics.ts`, version 2.8.0) reads, per frame and foot, what is
drawn, and compares it with the contact windows of the plan (`contactSchedule`), not with what the renderer thinks it
did. It reads two kinds of points, and each metric takes the worst of both:

- **drawn vertices of the sole:** two under the heel, four under the foot and four under the toe, medial and lateral,
  the same ones in every frame. They are the corners of the tread, found on the undeformed boot from the plane it rests
  on when it is put down (`chooseVertices` in `src/engines/character/gait/sole.ts`; `sole_vertices` in
  `src/engines/cycles/blender/contact_probe.py` is the same rule, `tests/sole-rule.test.ts`). A boot that is mounted
  raised, tilted or pitched is therefore sampled at the same places as a correct one, and the metrics see where it is
  drawn. The lowest vertex of the heel, ball and toe regions gives the penetration;
- **on a tread that is shorter than the sole** (`ContactWindow.onTread`) the sole vertices that the plan has over the edge are not
  on the floor: they have no lift and no drift. Which ones they are is read from the plan, never from the drawn boot, and their
  place, their depth and their distance from the plan are measured as ever;
- **heel, ball and toe tip:** points fixed to the drawn foot bone and to the model's own toe bone;
- **the knee** that the plan has on the floor (a kneel): a contact with the limits of a foot. In every frame the drawn knee is
  compared with the plan's.

| Metric | Definition |
|---|---|
| stance drift | 3-D distance of a planted point or sole vertex from where it was when its contact began |
| swing drag | how far a swinging foot slides along the floor: the path of its lowest sole point over consecutive frames in which it is less than 1 mm above the floor, per swing; limit: the 5 mm of the stance drift |
| ground penetration | how deep a drawn foot goes below the floor, over all frames, swings included |
| unintended stance lift | height above the floor of a planted point or of a sole vertex under it; every one that should hold must hold |
| IK foot-contact error | 3-D distance from where the plan puts it, for every frame: the ankle, the knee, every followed vertex of the drawn sole (in a swing too) and each planted point |
| sudden discontinuity | a jump of more than 1 mm or 0.5° that remains when time is narrowed to 0.1 ms; a renderer that cannot be sampled between frames is judged against the planned step instead (2 mm) |
| unexplained lock loss | a planted point or sole vertex more than 3 mm above or 2 mm below the floor, moving more than 2 mm in a frame, or more than 5 mm from its plan, without a reason code on its own foot and window |

The 2 mm of the planned step are a rule for planned motion, not for people: of 250 recorded walks (Fukuchi, Fukuchi and Duarte
2018) the path of the pelvis breaks it in 230 at 24 fps and in 7 at 60 (a foot is stopped by the floor within one frame).
No detector can pass those walks and still find
every injected jump of the same size: a walk that breaks the rule at one frame is a walk that passes it with a jump injected there.
A schedule that carries its plan is compared with the step of the plan itself, so the rule does not judge it.

The six other values are the owner's limits; the swing drag applies the owner's drift limit to the foot that no contact
window covers: a foot that is dragged was invisible to the other values, because a swing has no point that must hold.

A discontinuity is looked for in the root, the heading, the pelvis and, per leg, the hip, the knee, the ankle, the points
of the sole, the drawn boot against its ankle and heel (`boot`) and the drawn toe box against the toe joint (`toe-box`).
The last two hold also in a swing, where no contact window looks at the boot. Without samples between the frames (Cycles)
a knee is compared with the knee that the drawn hip and ankle allow. It points where the plan bends it, as in both renderers;
the bone lengths are the body's own (medians over the drawn frames).

**The drawn boot is not its own reference.** Drift, lift, penetration and jumps compare a boot with the floor and with its
own path, so a boot that is drawn 200 mm beside its leg in every frame has none of them. Since metrics 2.4.0 each followed
vertex is compared with the place that the plan gives it: the pose of the planned foot, applied to where that vertex lies
on the undeformed boot. The measured foot of a body carries these places (`FootGeometry.sole`): computed from the boot of
the procedural figure, and read from the finished model of every identity (`src/engines/cycles/identity-sole.ts`, recorded
in `measurements.json` by `characters measure`). The limit is the one of the IK error, 5 mm. It covers a boot that is
moved, turned, scaled, mirrored, exchanged with the other one, taken from another body, frozen or late, and an ankle that
is off while the sole is right. The plan is read at the time of the frame, so a sample of another time than frame / fps is
not measured, and neither is a sole of another number of followed vertices than the body has.

**The leg is the measured one.** The knee is judged by its steps against the leg it is drawn with, which says nothing when
that leg is wrong in every frame. So the knee has to bend within 5 degrees of the way the plan and both renderers bend it
(`kneeOf`), the thigh and the shin have to be as long as measured to 5 mm, and the hip has to be within
5 mm of the hip of the plan. Else the report names the leg as not measured and fails. That way is the one the foot points on the
level, square to the hinge of its heel (`soleYaw` in `gait/frame.ts`): on ground that is tilted sideways the long axis of a sole
turns away from it as the heel rises, by 13 degrees on the steepest ground, and a knee must not follow (since metrics 2.8.0; up to
2.7.0 it had to).

**The knee of a kneel is a contact too** (since metrics 2.7.0). In every frame the drawn knee has to be where the plan has it:
its distance counts as an IK error, 5 mm. While the plan has the knee on the floor (the outline that the body draws around the
knee less than 0.5 mm above it), the drawn knee is judged as a planted foot is: by its drift from where it came down, its lift
and its penetration. A kneel whose feet stood still passed before, whatever its knee did.

**Not measured is not a pass.** Whatever cannot be measured is listed in the report (`unmeasured`), and a report with
such an entry does not pass: a foot or a region without drawn vertices, a cast member of the shot or a frame that the
samples lack, a foot outside the floor of the set, a character without a contact schedule, a discontinuity that could
not be narrowed down, a comparison frame that is missing. The cast and the number of frames come from the shot, not
from what the page returned.

**A flight is measured, and never an excuse.** While both feet are off the floor there is no point that must hold, so drift, lift and
lock have nothing to say there; penetration, drag, jumps and the distance from the plan are measured as in any other frame. The
report has a section `flights`: how many the plan has, and which of them are not one:

- `grounded`: a drawn foot is on the floor during it;
- `fall`: the drawn pelvis does not fall at 9.81 m/s² within 5 %, read from samples between the frames;
- `off-plan`: the drawn hips do not keep their distance from the pelvis of the plan within 1 mm. It covers a renderer that cannot be
  sampled between frames (Cycles).

The other way round, a time in which no foot has a stance has to be a planned flight: a schedule that has lost a stance has nothing
to hold and would pass every other limit. The report names the time and does not pass ("no foot has a stance in 3.18-3.57 s, and
the plan has no flight there").

**A boot that is not in the picture has no vertices.** Three.js: the object or anything above it is hidden, the camera
does not see its layer, it is scaled to nothing, its material is not visible, writes no colour or has no opacity, or its
triangles are outside the draw range or in a group whose material does not paint. Blender: hidden in the render, not
visible to the camera, a holdout or a shadow catcher, in a collection that is hidden, excluded, a holdout or only indirect,
scaled to nothing, or with a transparent surface. Such a foot is not measured. Whether a boot is inside the frame or
behind something is not asked: its feet are measured all the same.

The summary a shot keeps (`FootContactSummary`, `ShotState.footContact`) also records the largest difference between
frames rendered in sequence and the same frames rendered alone: it must be 0. It records the version of the metrics
(`CONTACT_METRICS_VERSION`): numbers of another version are not evidence for these limits. A finished shot whose record is
of older metrics is measured again without drawing it: Three.js samples the runtime, Cycles evaluates the raw samples of
the report beside its frames. A Cycles shot whose report is gone, or is of another render, stays unmeasured: QC says so,
and the shot has to be rendered again (`--force=<shot>`).

Motion QC (validation only) measures its planted feet with the same primitives and its own thresholds
(`tests/motion-qc-contact-agreement.test.ts`).

### The floor under the foot

Heights are measured against the floor table of the set (`src/engines/render/library/floors.ts`, `floorAt`), the same
one the validator and the plan use, and never against the set geometry: a foot must not be excused by a prop it
stands on. `tests/floor-parity.test.ts` holds the table to the picture: it builds every set, casts rays down along
transects of its walkable area and requires the drawn ground within 2 mm of the table. Outside the table there is no
floor to measure against: `floorAt` gives null and the foot is reported as not measured.

Open ground has its own test (`tests/open-ground.test.ts`): the height function against rays on the built mesh, for three
seeds. A height, a lift and a penetration are always read over the floor under the point itself, so the limits mean the
same on a slope; the pitch of a foot is read against the plane of its footprint.

### Reason codes

A foot may leave its lock only for a listed reason, on its own foot and window: `turn-step`, `authored-step`,
`kneel-transition`, `out-of-reach`. An explained loss is still counted in drift, lift, penetration and IK error. The plan gives
`authored-step` to a balance step and to the steps in front of a seat, and `kneel-transition` to the steps into and out of
a kneel.

### Measuring in Three.js and in Cycles

- **Three.js.** After its last frame every shot with characters is measured in the same browser session (`measureFeet`,
  `src/engines/render/host/`): every frame, then every 12th frame plus the first and the last on a newly loaded page in
  reverse order (which must be equal), then the times between frames that the search for discontinuities asks for. The
  picture never depends on the measurement: if it throws, it is tried once more on a new page, and if that fails too the
  shot keeps its file and has no record. The next run measures such a shot again, without rendering it.
- **Cycles.** `contact_probe.py` reads the evaluated mesh of every frame that Blender draws; the samples stay in the
  report beside the frames, and `measureCyclesFeet` judges them ([engines/cycles.md](engines/cycles.md#locomotion)).

The full report is `output/<id>/qc/foot-contact/<quality>/<shot>.json`, with the shot's key and the run that wrote it; the
summary goes into the shot's record.

### The command-line tool

```bash
npx tsx src/cli/foot-contact.ts [--backend threejs|cycles] [--models] [--json out.json]
                                [--case <substring> | --project <id> [--shots S01,S02]]
```

It measures 42 staged cases with the metrics above: standing, walks, turns, reaches, a held tablet, startle, recoil,
crouch, kneel, headings and transitions in the laboratory, and six of them on the raised tiers of the control centre
(+0.35 m and +0.70 m); six over steps, up and down two of 175 mm, three of 200 mm and one of 120 mm; a run at 2.5 and at
3 m/s over 10 m, and a walk, run and walk over 15 m in the service corridor; and four in the dunes of the station exterior
(standing, a walk up the hill, a half turn, a kneel). `--project` measures the shots with characters of a production or testbed as it is on disk instead.
`--models` draws the cinematic identities from their shared model; `--backend cycles` lets Blender build and key the
characters and reads the evaluated feet of every frame, without a picture (`bakeShotFeet`, `src/engines/cycles/bake.ts`),
and lists what Cycles does not draw. It exits 1 when a case is over a limit or not measured, and 2 when it measured nothing: no case of that name, or a case that the
validator refuses.

## Measured

Largest value over every frame, in millimetres (2026-12-24, metrics 2.7.0, Blender 5.0.1): the 42 staged cases of the tool with run,
steps, open ground, the straight walk and the repairs after its last review. Every case is within the limits and no frame is
missing. In Three.js a frame drawn on its own is the frame drawn in sequence (0.00 mm).

| Drawn by | cases | drift | penetration | lift | IK error | swing drag | discontinuities | lock losses |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| limit | | 5 | 2 | 3 | 5 | 5 | 0 | 0 |
| Three.js, procedural figures | 42 | 0.00 | 0.21 | 0.33 | 0.00 | 1.69 | 0 | 0 |
| Three.js, identity models | 42 | 0.82 | 0.19 | 1.07 | 0.03 | 1.69 | 0 | 0 |
| Cycles, evaluated mesh | 39 | 0.82 | 0.19 | 1.07 | 0.03 | 1.69 | 0 | 0 |

The same values by what the character does, for the two that draw the identities; Three.js and Cycles agree within 0.01 mm in every
cell, and the larger one is given:

| Cases | number | drift | penetration | lift | IK error | swing drag |
| --- | --- | --- | --- | --- | --- | --- |
| standing, walks, turns, reaches, transitions on level floors and tiers | 23 (Cycles 20) | 0.58 | 0.00 | 0.84 | 0.03 | 0.25 |
| kneel and crouch | 6 | 0.51 | 0.01 | 0.75 | 0.03 | 0.00 |
| steps, up and down | 6 | 0.53 | 0.00 | 0.80 | 0.03 | 1.69 |
| runs | 3 | 0.82 | 0.00 | 1.07 | 0.03 | 0.68 |
| open ground | 4 | 0.58 | 0.19 | 0.83 | 0.03 | 0.31 |

- **Procedural figures** stand exactly on the plan on every level floor and step (0.00 mm); what the table shows of them is the open
  ground, where a flat sole lies on a surface that is not quite flat.
- **What Cycles does not draw.** `operate`, `examine` and `startle` are drawn by Three.js only (`SUPPORTED_ACTIONS`); a production draws
  such a shot there. `testbed-production-film` S02 is one of them.
- **The same character in both renderers.** On the same plan, a point of the sole lies within 0.01 mm of the same place in
  Three.js (identity models) and in Cycles in every frame, and so do the ankles, the hips and the pelvis; a walk arrives at
  the same time. Compared in five shots before the straight walk: a walk (`testbed-hybrid-control` S02), a walk with a tablet
  (`testbed-tablet-grip` S04), two seated characters (`testbed-seated-posture` S01 and S03) and a generated body
  (`testbed-generated-body` S02). Both renderers draw the knees within 0.5° of the plan.
- **Testbeds.** Every shot with a character of `testbed-locomotion-extended` and `testbed-seated-posture` in both renderers, of
  `testbed-generated-body` in Cycles, of `testbed-hybrid-control` in the renderer that draws it, and of `testbed-material-parity` and
  `testbed-temporal-reference` in Three.js with the identity models is within the limits: at most 0.83 mm of drift, 0.01 mm of
  penetration, 1.07 mm of lift, 0.03 mm of IK error and 2.07 mm of swing drag. The seated characters and the generated bodies do not
  drift at all (0.00 mm).
- **More bodies, frame rates and hands.** Every character that Cycles draws, the three identities and the two generated bodies,
  measured on e7fab2d (2026-12-24, metrics 2.7.0), which has the adapter of today and not yet the straight walk; every shot is
  within the limits, no discontinuity and no lock loss:

  | Case | shots | drift | penetration | lift | IK error | swing drag |
  | --- | --- | --- | --- | --- | --- | --- |
  | Cycles: a kneel, a crouch and a recoil, each before and after a short walk, at 24, 25 and 30 fps, on the level floor of the laboratory and on the raised tiers of the control centre | 36 | 0.99 | 0.01 | 0.99 | 0.99 | 2.06 |
  | Cycles: a kneel with two presses and a reach, a crouch with a press, and a walk that ends in a press, at 30 fps | 10 | 1.13 | 0.01 | 0.98 | 1.14 | 0.51 |
  | Three.js with the identity models, the same ten | 10 | 1.14 | 0.01 | 0.98 | 1.14 | 0.51 |

- **A whole film.** The draft of `testbed-hybrid-control`, one shot in Three.js and two in Cycles, passed `foot-contact` on e7fab2d
  (2026-12-24): drift 0.6, penetration 0.005, lift 0.6, IK error 0.015 and swing drag 0.8 mm, no discontinuity and no unexplained
  lock loss.

## Production QC: foot-contact

`footContactCheck` (`src/engines/qc/foot-contact-check.ts`) runs in the QC stage on every film, for both renderers. It
reads the measurement the render backend recorded with each shot; a shot reused from the cache keeps its record.

| Result | When |
|---|---|
| fail, blocks production | a value over a limit or not a number; a discontinuity, an unexplained lock loss or a sequential/fresh difference; a record that says it failed; a planned flight that is not one, or a time without a stance that is no planned flight; a shot drawn with another locomotion than 2.0.0; **a shot with characters and no measurement, or one of other metrics than the current version**, or for another renderer than the one that drew the shot; anything the measurement could not see (the detail names the first three) |
| pass | every shot with a character is measured and within the limits, or no shot shows a character |

The check judges the values itself; it does not trust the record's own verdict. The remedy for a failed measurement is to
fix the cause and render the named shots again. A missing or outdated one of a Three.js shot is made by the next `produce`
or `render` run, without rendering the shot.

A frame of the shot that draws differently when it is rendered again (`render --shot S --frames a-b`) is on record from the
moment it is found until the shot is finished (`unfinishedDifferences` in `state.json`), and then in the shot's own record:
a retry, or the next run after one that failed in the encoder, does not reuse the older file and still reports the frame
(QC `frames-deterministic`).

A final film with characters whose QC ran before this check existed (QC engine before 2.6.0) cannot be approved: it has
to be produced again. Films without characters are not affected.

## ARCHIVE 001–003 on locomotion 2.0.0

The three specs are the ones they were, and so is what was approved of them. The key of every shot changed, those without a
character included: the key names the locomotion version, the plans and the runtime. A film rendered before 2026-12-23 shows the old
walk until it is rendered again. What changes in the 15 shots with characters:

- the feet no longer slide, in walks, turns and acting (reading, typing, recoil);
- the walks accelerate and brake. The one that arrives in its shot (001 S06) keeps its arrival time and cruises 15 % faster for it;
  those of 001 S03 and 003 S01, which the cut ends on their way, keep their speed and are within 0.2 m of where they were at the cut;
- 001 S06 turns toward the core during its last step instead of snapping 35.5° in one frame;
- the small turns of 001 S04, S08 and S09 (up to 17°) stay in the hips;
- in the three recoil shots (001 S09, 002 S08, 003 S08) both characters take one step back; nothing stands behind them;
- no shot has a turn step or a later arrival;
- the sets: see [Furniture](#furniture); the steps of the control room and the observatory are the ones the feet stand on
  ([Steps](#steps)).

Foot contact of the drawn boots, Three.js, preview 540 by 960, every frame at 30 fps, metrics 2.6.0, maximum / 95th percentile in mm.
"Before" is legacy locomotion 1.0.0. With locomotion 2.0.0 drift, penetration, lift and IK error are 0.00 in all 15 shots, without a
jump and without an unexplained lock loss; the largest swing drag is 0.57 mm.

| Shot | Drift before | Penetration before | Lift before | Jumps before | Lock losses before (frames of a foot) |
|---|---|---|---|---|---|
| 001 S03 | 168.92 / 151.35 | 80.04 / 67.09 | 70.10 / 41.93 | 190 | 760 |
| 001 S04 | 99.48 / 99.48 | 14.16 / 13.98 | 12.08 / 10.52 | 0 | 1184 |
| 001 S06 | 236.48 / 209.78 | 71.67 / 56.87 | 33.46 / 18.23 | 78 | 918 |
| 001 S08 | 99.48 / 89.03 | 25.01 / 14.03 | 14.52 / 10.58 | 0 | 1334 |
| 001 S09 | 418.81 / 416.93 | 126.42 / 126.42 | 12.08 / 0.89 | 0 | 657 |
| 002 S03 | 23.39 / 23.39 | 12.66 / 12.49 | 10.81 / 9.42 | 0 | 690 |
| 002 S04 | 23.39 / 23.39 | 10.13 / 9.86 | 4.71 / 1.33 | 0 | 93 |
| 002 S06 | 23.34 / 23.29 | 10.13 / 6.32 | 4.71 / 0.07 | 0 | 63 |
| 002 S07 | 102.69 / 96.91 | 24.26 / 23.30 | 10.31 / 8.32 | 0 | 705 |
| 002 S08 | 353.50 / 351.89 | 118.27 / 118.27 | 10.81 / 0.00 | 0 | 568 |
| 003 S01 | 190.43 / 162.40 | 76.04 / 67.32 | 51.04 / 38.52 | 141 | 592 |
| 003 S03 | 23.67 / 23.67 | 13.32 / 13.15 | 11.37 / 9.90 | 0 | 693 |
| 003 S05 | 23.67 / 23.67 | 10.23 / 9.98 | 4.75 / 1.35 | 0 | 93 |
| 003 S07 | 23.62 / 23.57 | 10.23 / 6.46 | 4.75 / 0.12 | 0 | 63 |
| 003 S08 | 357.57 / 355.94 | 119.63 / 119.63 | 11.37 / 0.00 | 0 | 570 |

## Legacy locomotion 1.0.0

ARCHIVE 001–003 were made with it. It was removed on 2026-12-23, when no production used it any more: the walk solver, its
controller, the leg motion of its walk clip, and the list of productions that kept it. No environment variable, configuration key or
field of a spec brings it back. The films of the three that were rendered before stay as they are until they are rendered again.

**What it slid**, measured on the legacy code, contact model 1:

| Where | What | Measured |
|---|---|---|
| the five ARCHIVE walks (001 S03 both, 001 S06, 003 S01 both) | drift of a planted foot, first step | 153–180 mm |
| the same | drift of a planted foot, each later step | 94–145 mm |
| 001 S06, walk and stop at the core | one-frame jump of the ankle when the body stops and turns 35.5° in one frame | up to 281 mm |
| the five walks | lowest joint below the floor | 37–44 mm |
| 001 S09, 002 S08, 003 S08, recoil | toe joints below the floor while both feet should stand on it | 90–102 mm |
| 001 S09, 002 S08, 003 S08, recoil | drift of the standing feet | 236–386 mm |
| 001 S04, a 15° turn while standing | drift of the right foot | 62 mm |
| stare and operate | drift of the standing feet | 17 mm |

Method: every frame of the shot at 30 fps, joint positions from the runtime's foot sampler of that time, during the
contact the clip itself declares. These are joints, not the boot mesh, so the 2 mm penetration limit is not decided by
them, and the values are smaller than those of the drawn boots [above](#archive-001003-on-locomotion-200).

## Known limits

- On steps the swing of an ascent uses up to all of the clearance it may have (0.2 of the leg). There is no reserve for a
  higher riser or a longer boot; both are refused.
- Open ground up to 8 degrees; the body does not lean into the hill.
- Short walks can arrive later than path length / speed + 0.25 s (up to 0.27 s in the committed testbeds: production-film S02, tablet-grip
  S04, temporal-reference S01).
- A walk that starts more than 110° off the body's heading (98° at 0.6 m/s, 86° at 0.4) leaves later than 1.2 s: after 1.9 s
  for the next 50° and after 2.9 s beyond, because each pair of turn steps turns 50° in 0.96 s.
- Near the top of the speed band the pelvis drops by up to 4 % of the height so that the legs reach; a walk that needs more is refused
  or slowed down.
- The `identity` drawer uses the leg and the foot measured on the built identity or generated body. Any change of a source
  of the identity build (`IDENTITY_SOURCES` in `src/engines/character/identity-build.ts`: the Blender modules of the
  character and the exported identities; also the Blender version of the `production` role) makes the committed
  measurements stale, also one that comes in with a merge. `npm run fae -- characters check` lists them and
  `tests/cycles.test.ts` fails; `npm run fae -- characters measure` measures them again (about a minute per character) and
  the file is committed. Until then the plan is marked `estimated`, the validator warns, `prepareCharacters` refuses the
  run before a shot is drawn, and the Three.js runtime refuses the model in a tool that does not prepare its characters.
- The knee of an identity model rests on the floor by its measured outline (`knee` in `measurements.json`). A record
  without one uses an estimate, 0.060 of the height (the five measured bodies need 0.057 to 0.061: the estimate puts their
  knees 1.9 mm in the floor to 5.8 mm over it); `npm run fae -- characters measure` adds the outline, without Blender when
  the model exists.
- The outline is taken for a knee bent by 130° (the kneels of the five measured bodies bend it by 125° to 134°). This only
  matters for a suit without the module `knee-guards`, which no identity has today: with the guards taken off, the trousers
  of the five bodies rest between 1.0 mm in the floor and 2.5 mm over it. While such a body still turns to a target on its
  left, the trousers twist at the knee and dip up to 4.0 mm into the floor for the first 0.2 s. An identity without guards
  needs its outline taken over the twist as well.
- Kneeling bends the ankle of the rear foot by about 50°, near what a real ankle can do.
- `operate`, `examine` and `startle` are drawn by Three.js only
  (`SUPPORTED_ACTIONS`).
- An action turns the hips in its blend of 0.4 s, where no turn step makes the turn: their turning rate then changes by more
  than the 20°/s of walks and turns in place from one frame to the next at 30 fps. An action that ends soon turns them there
  and back in its time, and faster. The largest changes, measured as `tests/gait-transitions.test.ts` does (the actions of
  the first five rows come soon after a walk):

  | What happens (plans measured) | Largest change | Plans over 35°/s |
  | --- | --- | --- |
  | one action of 2 to 4 s (768) | 27°/s | 0 |
  | one action of 1 to 1.5 s (576) | 41°/s | 3 |
  | one action of 0.8 s (192) | 28°/s | 0 |
  | one action of 0.5 s (192) | 26°/s | 0 |
  | two actions in a row, the same way (1728) | 29°/s | 0 |
  | a walk that starts the moment an action ends (240) | 33°/s | 0 |
  | a walk that starts 0.1 to 0.3 s after an action (720) | 32°/s | 0 |

  The walk of the last row takes the hips over in the middle of their way back. Measured the same way over 2400 random
  scenes (1200 each of the seeds 901 and 902: one to five actions of 0.4 to 6.5 s to a target at any angle, which touch,
  overlap by up to 0.8 s or lie up to 2 s apart, alone or before, between and after walks of 0.42 to 1.3 m/s, some with a
  kneel, a crouch, a recoil or a startle), the change passes 40°/s in 1 (41°/s; a walk that starts 0.1 s after an action)
  and 35°/s in 5, each within 0.3 s of the end or the start of a walk. The heading of the closing steps follows the target
  until 0.18 s after the walk has come to rest: an action that lets go of the body right then, one of 0.8 to 0.9 s that
  begins 0.1 to 0.3 s before it does, leaves the hips no time to slow down when it does so 0.04 to 0.05 s after these steps
  (over 40°/s in 12 of 300 random such scenes, at most 57°/s; a coarse grid of start times hardly ever meets it). An action of 0.5 s lets go before the hips have turned far (at most 3° in these 192
  looks). Let an action that turns the body last 1 s or more, and leave a walk after it the time of the return.
- A walk that starts as an action ends finds the body still turned to it, and first turns from there. After a look of 4 s at 150°
  the body stands 150° round and its walk leaves 1.9 s late; the validator says so (`arrival-shift`). Since the body turns to an
  action as far as the pairs of steps take it (before, by the hips alone when not all of them fitted into its time), and does
  not turn half way home in a short pause, 134 of the 2399 walks of the random scenes above arrive over 0.3 s later (67 over
  1 s, at most 3.3 s) and 46 over 0.3 s sooner (at most 2.8 s). Leave the return its time when the start matters. A walk
  with an `end` cannot arrive later: the late start is then an error that names the earliest `end`. After a look of 1.8 or
  2.5 s, 60 to 120° to a side, a walk 0.4 s later left 0.9 to 1.9 s late in 27 of 32 scenes, 0.8 s later in one, 1.2 s later
  in 4 (after 2.5 s at 90 and 120°), and from 1.6 s on in none.
- A kneel or crouch soon after a look behind the figure cannot have both: the feet come back from the look at 50° in a
  second, and once they are held only the hips turn. After a look of 2.5 s at 120° a kneel that begins 0.7 or 1.2 s later
  faces up to 31° past a target in front, and one that begins 1.7 s later faces it; after 4 s at 150° it takes 2.7 s. The
  validator warns (`turn-slow`). The body turns to the look for as long as that lasts, and not to the target of the kneel
  before it is over: a look behind the figure that nobody needs to see is better left out.
  After two looks one straight after the other and a kneel up to 0.6 s after them there is no time for the return. In 297 such
  scenes (looks of 1 to 2 s and then 0.8 to 2.5 s, up to 170° to a side) the kneel faces 49° past its target on average, at worst
  150°. It is more than 15° off in 205 of them, and the validator warns (`turn-slow`) in 204; in the other one it is 30° off, and
  the warning begins at 35°. Leave a kneel after such looks its time.
- A character sits down with its back to the seat and does not turn while it sits. A `turn` without an end before the sit
  brings the back to it, and needs its time: 1.5 s before the sit for 60°, 2 s for 90°, 2.5 s for 120° and 3.5 s for 150°
  (all figures of the library, from standing; one of them still sits 6° to 9° askew after 75° to 80° in 2 s). With less the
  character sits down askew, by up to 28°, or the sit is refused, also over the seat, where a `turn` says which way the
  chair looks: 0.1 to 0.9 s after a `turn` to 180° the sit is refused, and the message names the first start that works. A
  character that has worked at something or looked at it with
  its body turns its back to the seat afterwards, without a `turn`; one that has only stood there needs one, and so does one that
  has knelt, crouched or walked since.
- A sit soon after a look to the side needs the time in which the body turns back, and no `turn` makes that shorter: after a
  look of 2 s at 70 or 120° leave 0.6 s before the sit, after one of 3 s at 120° leave 1.8 s. Too early, the sit is refused,
  and the message names the first start that works. On the floor point under the seat it needs up to 1 s after a look of 2 s,
  and after one of 3 s 1.8 s at 90° and 2.5 s at 120 or 150°; there too it sits down askew by up to 28°, or the sit is
  refused. That is measured from the one heading of the sit ("Which way it sits" under Sitting): its own, or that of a
  `turn` without an end, or of what it has faced for more than 1.2 s and still does as it sits down. What begins with the
  sit does not count, so a start that the message names may lie after the end of that. Something that begins with the sit or
  soon after it may turn the body away again when the sit begins later: where the starts of a second from the first one on
  do not all work, the message says how much later the sit may begin, and a later start than that is a scene of its own:
  check it again. For a sit that begins before its walk has come to rest, with something to the side
  that begins with it, a start before the named one may work as well: the last steps of the walk stay as they are.
- The plan looks at the floor under the feet, not at the set around the body. A character that starts on the floor point
  under its seat draws its legs through the chair until it has stepped out; a crouch closer than about half a metre to the
  riser of a higher floor puts a knee into it (27 mm in one random shot), and the hem of a coat goes into the edge of the
  next level when its wearer stands just in front of it (37 mm in another). The validator does not report any of these.
- Errors inside the 5 mm of the IK limit pass by definition: a boot turned by about 1°, scaled by 2 %, that lags by
  less than 5 mm, or that belongs to a body with nearly the same boot.
- The limit holds for the followed vertices of the sole. A boot that is rolled about its long axis by about 3° moves
  its tread by 4 mm and the top of its shaft by 10 mm, and passes.
- The two boots of the procedural figure are mirror images of a symmetric box: exchanged in their own places they give the
  same picture, and the measure says so.
- The measure follows the sole, the ankle and the leg bones. A shaft or an upper that is drawn away from a sole that is
  right, or a second boot beside the right one, is not a matter of foot contact and is left to the visual check.

## History: contact models 1, 2 and 3

Before locomotion 2.0.0 the Three.js controller had three contact models, chosen with `animation.contact` in the spec.
Model 1 is what legacy locomotion did. Models 2 and 3 were optional and no film used them. All three are removed.

| Model | Idea | Largest drift, mm (2026-12-06, 28 cases) |
|---|---|---|
| 1 | clips only; layers after the walk rotate the hips and carry the feet with them | walk 157, turn 111, recoil 341, kneel 272 |
| 2 | the feet are pinned to the standing pose by leg IK while the character is not walking | standing and acting 1.7; walk 157, turn 111, kneel 102, crouch 37 |
| 3 | model 2, plus a lock through the flat part of each walking step, a root-compensated kneel and crouch | walk 9.1, everything else 1.8 |

Model 3 did not solve the problem, although its numbers looked close: the tool of that time measured only the flat part of
the stance, joints instead of the boot, one start time and a 10 mm limit. Measured against the owner's limits, model 3
releases the foot before toe off, plants it above the floor, pops at stops and depends on which frame is rendered
first. Locking a clip that does not match the root cannot be repaired by a stronger lock; hence a plan that owns both
([ADR-050](production/adr/ADR-050-locomotion-plan.md)).

![walk then turn, model 3 before (top) and after (bottom) its fix, t = 2.2, 2.6, 3.0, 3.6 s](foot-contact/model3-walk-turn-fix.jpg)

The field is gone from the spec. A spec that still has an `animation` block is refused, with a message that says to delete the
block. New-production default B wrote it (1.0.0) and now writes nothing (2.0.0): [STAGE1_DECISIONS.md §D1](engine-evaluation/STAGE1_DECISIONS.md#d1-new-production-defaults).

## Physics foot anchoring (separate)

Stage III Part II (global stage 4) added foot anchoring to the physics engine: ground joints that hold the planted feet
of a simulated ragdoll ([physics/FOOT_ANCHORING.md](physics/FOOT_ANCHORING.md)). It is opt-in, shares no code with this
document's locomotion and changes no rendered frame.
