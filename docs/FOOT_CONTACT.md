# Foot contact and locomotion

How characters walk, turn, sit and stand without sliding their feet, how that is measured, and what production QC
blocks.

- [Status](#status)
- [Limits](#limits)
- [Locomotion 2.0.0](#locomotion-200): the contact-space plan every production uses, unless it is pinned
- [Metrics](#metrics) and [reason codes](#reason-codes)
- [Measured](#measured)
- [Production QC: foot-contact](#production-qc-foot-contact)
- [Legacy locomotion 1.0.0](#legacy-locomotion-100): what the pinned productions keep, and how much it slides
- [The extension: run, steps, slopes, ARCHIVE unpinned](#the-extension-run-steps-slopes-archive-unpinned)
- [Known limits](#known-limits)
- [History: contact models 1, 2 and 3](#history-contact-models-1-2-and-3)
- [Physics foot anchoring](#physics-foot-anchoring-separate)

Decision record: [ADR-050](production/adr/ADR-050-locomotion-plan.md).

## Status

| Part | Where | State |
|---|---|---|
| the plan | `src/engines/character/gait/`, `src/engines/character/locomotion-shot.ts` | on for every production that is not pinned |
| the validator's locomotion and furniture rules | `src/engines/story/locomotion.ts`, `src/engines/story/furniture.ts` | on |
| the metrics | `src/engines/character/contact-metrics.ts` | version 2.7.0; motion QC uses the same primitives |
| the QC check | `src/engines/qc/foot-contact-check.ts` | on, blocking |
| drawing the plan and measuring the drawn feet | the Three.js runtime (`runtime/legs.ts`, `runtime/feet.ts`, `host/foot-contact.ts`) and the Blender adapter (`legs.py`, `contact_probe.py`) | on; every rendered shot with characters keeps its measurement |
| run, steps, slopes, ARCHIVE 001–003 unpinned | none yet | follows in the [extension](#the-extension-run-steps-slopes-archive-unpinned) |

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
stands and when*; the legs follow by IK. Legacy did the reverse: it moved the root and swung the legs independently, so
a planted foot slid by the difference.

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

- **Speed.** `speed` × the character's `gait` (as legacy). Step length and cadence follow the speed and the leg length
  (Froude scaling, calibrated in the motion engine: `gait/params.ts`). The walk accelerates and decelerates. One walk
  can change its speed on the way: `pace: [{ "from": 1, "speed": 1.3 }]` walks at 1.3 m/s from the second point listed in
  `path` on. `from` counts the listed points from 0, and the place where the character stands is not one of them: up to the
  first `from` the walk goes at `speed`. The levels are joined by raised-cosine ramps of 0.5 to 0.9 s around the path
  point, the arrival rule scales them together, and the cadence follows. A walk without `pace`, or with the same speed at
  every point, has one speed.
- **Arrival.** The body comes to rest when legacy arrived (path length / speed + 0.25 s), or at the action's `end` when
  it has one. To pay for the acceleration, the cruise speed may change by up to 15 %; if that is not enough, the
  arrival moves and the validator says by how much.
- **Corners** up to 90° are walked as an arc of at most 30° per step. A sharper corner, and one whose segments are so
  short that the arc could only be walked below 0.3 m/s, is a stop, a turn on the spot and a new start. A tight arc sets
  the speed of the whole leg of the walk. The body eases into and out of the arc: its turning rate rises and falls over
  0.2 s instead of jumping at the ends of the arc.
- **Turns.** A walk that starts up to 60° off the body's heading turns in its first steps. Beyond that the body turns
  first, in pairs of turn steps (0.96 s each), only as far as the first steps cannot: one pair up to 110°, two up to
  160°, then three. The last turn step pushes off into the walk. An action with a target turns the body (every clip
  except `look`, `look-around`, `walk` and `sit`): up to 20° in the hips, beyond that with a pair of turn steps. Facing a
  target that begins within 0.5 s after the walk begins before the walk ends, so the closing step already turns. The
  hips never twist more than 35° against a planted foot; the validator reports a plan that would.
- **Speed band.** Each character has one, from 0.3 m/s to the fastest walk its legs reach (at most 1.8 m/s). A faster
  speed is refused until the run gait of the extension exists.

### Standing and acting

The feet keep their footprints through every clip; the clip moves the pelvis (reading, typing) and the legs reach the
feet by IK. When an action takes the body off its feet, the feet answer (`gait/acting.ts`):

- **Recoil.** The body moves back 0.2 of the height, off the feet. One foot steps back under it at once: 0.35 s after
  the start of the recoil the hips are at least 20 mm inside the support of the feet again. The foot returns beside the
  other when the body comes forward. Turn steps in between keep it back. A walk that starts first begins with it.
- **Kneel.** The right foot steps back onto its toes, the knee rests on the floor, the left foot stays flat. The rear
  footprint follows from the leg. The pelvis is as high as the knee of each drawer needs, at every moment, also while
  the body turns to a target at the side. The knee rests on what is drawn: the cap, the folds and ribs of the trousers
  and the knee pads of a procedural body, the knee guard or the trousers of an identity model (`leg.knee`).
- **Crouch.** Both heels rise about the toe joint, as far as the ankles need to stay within 35° over the whole crouch,
  the turn to a target at the side included.

While a foot steps, and during a whole kneel or crouch, the body turns only as far as the hips allow (20°): no foot can
take a turn step then. The feet carry one of these at a time: a kneel or crouch cannot overlap a walk, a sit or another
kneel or crouch, a recoil cannot begin during a kneel, and a kneel lasts at least 0.8 s (0.4 s until the foot has
stepped back and the knee is down, 0.4 s up again), longer when the foot is still on another step.

**Sitting.** Every `sit` of a shot is planned (`gait/sitting.ts`). Seated, both feet stand flat where the seated legs of
`posture.ts` put them (`seatedLegs`), about 0.42 m in front of the seat point, and the hips rest on the seat.

- A sit that runs at second 0 opens on the seat. One without an `end`, or with one at the end of the shot, stays there.
- A sit that starts inside the shot sits down from its `start` on: the hips go back and down in 0.8 s over feet that do
  not move. One that ends inside the shot is up again at its `end`, in the same way.
- A character that stands on the floor point under its seat first steps out in front of it, one foot after the other
  (about 1 s), and steps back when it is up. One that stands in front of the seat needs no step. Every step has a
  planned swing and the reason `authored-step`; no foot is moved in any other way.
- When time is short, sitting down and getting up take 0.6 s each. Faster than that the hips would fall: 0.33 m in the
  0.4 s of an action's blend needs 1.2 times the acceleration of gravity.
- A walk, or a sit on another seat, ends a sit in time to get up and step away. Between two sits that are close together
  the feet wait in front of the seat.
- The heading does not turn while the character sits, and no action moves its feet. The trunk leans over the feet on the
  way down and up (at most 0.4 rad), in both renderers from the same number of the plan.

### Floor and targets

- Footprints stand on the floor of the set (`floorAt`), raised levels included. Stairs and slopes are refused until the
  gait for them exists (the [extension](#the-extension-run-steps-slopes-archive-unpinned)).
- Paint has no height. Roads, lines, zones and the corridor's grating are cut into the floor of the set (`levelFloor`,
  `src/engines/render/runtime/geometry.ts`), so a foot stands on a line as on the floor beside it, in Three.js and in
  Cycles. Only a production pinned to legacy still draws them 1 to 31 mm over the floor. What stays higher than the floor
  is a real step or an object: tiers and their edges, platforms, plinths, the station's pad.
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

`fae validate` plans every shot of a production that is not pinned with `planShot` and reports (`locomotionIssues`,
`groundIssues`, `furnitureIssues`):

| Severity | Finding |
|---|---|
| error | a speed outside the character's band; a `pace` speed outside the band, or without room for its ramp; a walk on stairs or a slope, or off the floor; a foot on an uneven place or through a part of the set; a foot beyond the leg's reach; hips twisted more than 35°; an `end` that cannot be met; a walk that arrives after the shot where legacy arrived inside it; an action that turns the body toward a moving target; a kneel or crouch that overlaps a walk, a sit or another kneel or crouch; a recoil that begins during a kneel; a kneel too short to step back and up again; a sit without the time to sit down and get up again, without a seat point, or with a seat that is not behind the character |
| warning | an arrival moved by more than one frame; a corner cut by more than 0.25 m; turn steps slower than the turn; a change of speed more than 0.25 m from its path point; a recoil with no level floor behind it for the balance step; a sit that begins later or ends earlier than authored, by more than one frame, because the character still walks or has to walk off; a cinematic body without a current measured foot; a foot in something that stands on the floor of the set |
| note | a cruise speed changed by more than 2 %; `animation.contact`, which locomotion 2.0.0 ignores |

The message of a refused sit, kneel or crouch names what it needs: the earliest `end`, the earliest start of the next
walk, the time at which the character has stood up, or the place to stand.

Schema and story rules refuse a `pace` that is not on a walk, whose points do not increase, that starts at the last
point, or in a production pinned to legacy locomotion. A pinned production gets one more locomotion rule:
`animation.contact` 2 or 3 is an error, because legacy keeps model 1. The ground rules, the one against walks on stairs
and slopes included, apply to every production.

### Furniture

The floor table (`src/engines/render/library/floors.ts`) also has the outline of what stands on each set's floor: desks,
stools, racks, crates, railings, stilts. `fae validate` warns when a planned foot is in one of them, with the name and the
place; the story generator stages nobody there. `tests/floor-parity.test.ts` holds the outlines to the drawn sets, and
`tests/cast-clear-of-set.test.ts` looks at every committed production that is not pinned: no foot, shin or standing thigh
is in anything drawn, set or props, and two characters stay 5 cm apart or more.

In the pinned films the check finds (reported, not changed):

| Shot | Finding |
|---|---|
| ARCHIVE 001 S03 | lead (from 1.4 s) and tech (from 2.5 s) walk through the open leaf of the entrance door at (-2.25, -9.1) |
| ARCHIVE 002 S03 | tech stands in the star of the stool at (0.78, -4.08) |
| ARCHIVE 003 S01 | a shin of the tech goes through the railing at (2.06, 5.98), 1.1 s |
| ARCHIVE 003 S03 | tech stands in the star of the stool at (0.69, -4.05) |
| ARCHIVE 003 S05 | a foot and the leg of the lead are in the side panel and top of a desk at (2.86, 1.27) |

An ARCHIVE film that is unpinned gets the validator's warning for the feet among them; moving the character is part of
unpinning it, in the extension.

## Metrics

`measureFootContact` (`src/engines/character/contact-metrics.ts`, version 2.7.0) reads, per frame and foot, what is
drawn, and compares it with the contact windows of the plan (`contactSchedule`), not with what the renderer thinks it
did. For a pinned production the windows come from the legacy clip (`legacyContactSchedule` in
`src/engines/character/locomotion.ts`). It reads two kinds of points, and each metric takes the worst of both:

- **drawn vertices of the sole:** two under the heel, four under the foot and four under the toe, medial and lateral,
  the same ones in every frame. They are the corners of the tread, found on the undeformed boot from the plane it rests
  on when it is put down (`chooseVertices` in `src/engines/character/gait/sole.ts`; `sole_vertices` in
  `src/engines/cycles/blender/contact_probe.py` is the same rule, `tests/sole-rule.test.ts`). A boot that is mounted
  raised, tilted or pitched is therefore sampled at the same places as a correct one, and the metrics see where it is
  drawn. The lowest vertex of the heel, ball and toe regions gives the penetration;
- **heel, ball and toe tip:** points fixed to the drawn foot bone and to the model's own toe bone.

| Metric | Definition |
|---|---|
| stance drift | 3-D distance of a planted point or sole vertex from where it was when its contact began |
| swing drag | how far a swinging foot slides along the floor: the path of its lowest sole point over consecutive frames in which it is less than 1 mm above the floor, per swing; limit: the 5 mm of the stance drift |
| ground penetration | how deep a drawn foot goes below the floor, over all frames, swings included |
| unintended stance lift | height above the floor of a planted point or of a sole vertex under it; every one that should hold must hold |
| IK foot-contact error | 3-D distance from where the plan puts it, for every frame: the ankle, every followed vertex of the drawn sole (in a swing too) and each planted point; legacy has no leg IK, so no value |
| sudden discontinuity | a jump of more than 1 mm or 0.5° that remains when time is narrowed to 0.1 ms; a renderer that cannot be sampled between frames is judged against the planned step instead (2 mm) |
| unexplained lock loss | a planted point or sole vertex more than 3 mm above or 2 mm below the floor, moving more than 2 mm in a frame, or more than 5 mm from its plan, without a reason code on its own foot and window |

The six other values are the owner's limits; the swing drag applies the owner's drift limit to the foot that no contact
window covers: a foot that is dragged was invisible to the other values, because a swing has no point that must hold.

A discontinuity is looked for in the root, the heading, the pelvis and, per leg, the hip, the knee, the ankle, the points
of the sole, the drawn boot against its ankle and heel (`boot`) and the drawn toe box against the toe joint (`toe-box`).
The last two hold also in a swing, where no contact window looks at the boot. Without samples between the frames (Cycles)
a knee is compared with the knee that the drawn hip and ankle allow. It points where the sole of its foot points, as in
both renderers; the bone lengths are the body's own (medians over the drawn frames).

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
that leg is wrong in every frame. So the knee has to point where the sole of its foot points, within 5°, as the plan and
both renderers bend it (since metrics 2.5.0; Blender kept the direction that the knee of the model has at rest before, 6° to
18° beside the foot), the thigh and the shin have to be as long as measured to 5 mm, and the hip has to be within 5 mm of the
hip of the plan. Else the report names the leg as not measured and fails.

**The knee of a kneel is a contact too** (since metrics 2.7.0). In every frame the drawn knee has to be where the plan has it:
its distance counts as an IK error, 5 mm. While the plan has the knee on the floor (the outline that the body draws around the
knee less than 0.5 mm above it), the drawn knee is judged as a planted foot is: by its drift from where it came down, its lift
and its penetration. A kneel whose feet stood still passed before, whatever its knee did.

**Not measured is not a pass.** Whatever cannot be measured is listed in the report (`unmeasured`), and a report with
such an entry does not pass: a foot or a region without drawn vertices, a cast member of the shot or a frame that the
samples lack, a foot outside the floor of the set, a character without a contact schedule, a discontinuity that could
not be narrowed down, a comparison frame that is missing. The cast and the number of frames come from the shot, not
from what the page returned.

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

### Reason codes

A foot may leave its lock only for a listed reason, on its own foot and window: `turn-step`, `authored-step`,
`kneel-transition`, `out-of-reach`. The legacy schedule uses `start-step` and `settle`, and only on swings: a legacy
stance never excuses a slide. An explained loss is still counted in drift, lift, penetration and IK error. The plan gives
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
npx tsx src/cli/foot-contact.ts [--backend threejs|cycles] [--models] [--legacy] [--json out.json]
                                [--case <substring> | --project <id> [--shots S01,S02]]
```

It measures 29 staged cases with the metrics above: standing, walks, turns, reaches, a held tablet, startle, recoil,
crouch, kneel, headings and transitions in the laboratory, and six of them on the raised tiers of the control centre
(+0.35 m and +0.70 m). `--project` measures the shots with characters of a production or testbed as it is on disk instead.
`--models` draws the cinematic identities from their shared model; `--backend cycles` lets Blender build and key the
characters and reads the evaluated feet of every frame, without a picture (`bakeShotFeet`, `src/engines/cycles/bake.ts`),
and lists what Cycles does not draw; `--legacy` measures each case with the frozen legacy controller as well. It exits 1
when a 2.0.0 case is over a limit or not measured, and 2 when it measured nothing: no case of that name, or a case that the
validator refuses.

## Measured

Largest value over every frame, in millimetres (2026-12-24, metrics 2.7.0, Blender 5.0.1). The first 39 shots are at 30 fps:
the staged cases of the tool, the three of `testbed-seated-posture`, the two of `testbed-generated-body` with a character, and
five in which a character acts and walks or steps (`testbed-hybrid-control` S02 and S03, `testbed-production-film` S02,
`testbed-tablet-grip` S04, `testbed-temporal-reference` S01). The other rows have every character that Cycles draws, the three
identities and the two generated bodies: first a kneel, a crouch and a recoil, each before and after a short walk, at 24, 25
and 30 fps, on the level floor of the laboratory and on the raised tiers of the control centre; then, at 30 fps, a kneel with
two presses and a reach, a crouch with a press, and a walk that ends in a press. Every shot is within the limits and no frame
is missing. In Three.js a frame drawn on its own is the frame drawn in sequence (0.00 mm).

| Drawn by | shots | drift | penetration | lift | IK error | swing drag | discontinuities | lock losses |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| limit | | 5 | 2 | 3 | 5 | 5 | 0 | 0 |
| Three.js, procedural figures | 39 | 0.00 | 0.00 | 0.00 | 0.00 | 1.10 | 0 | 0 |
| Three.js, identity models | 39 | 0.62 | 0.01 | 0.81 | 0.02 | 0.89 | 0 | 0 |
| Cycles, evaluated mesh | 35 | 0.62 | 0.01 | 0.81 | 0.02 | 0.80 | 0 | 0 |
| Cycles, kneel, crouch and recoil | 36 | 0.99 | 0.01 | 0.99 | 0.99 | 2.06 | 0 | 0 |
| Cycles, press and reach from a kneel, a crouch and after a walk | 10 | 1.13 | 0.01 | 0.98 | 1.14 | 0.51 | 0 | 0 |
| Three.js, identity models, the same ten | 10 | 1.14 | 0.01 | 0.98 | 1.14 | 0.51 | 0 | 0 |

- Cycles draws 26 of the 29 staged cases. `operate`, `examine` and `startle` are drawn by Three.js only
  (`SUPPORTED_ACTIONS`); a production draws such a shot there. `testbed-production-film` S02 is one of them.
- **The same character in both renderers.** On the same plan, a point of the sole lies within 0.01 mm of the same place in
  Three.js (identity models) and in Cycles in every frame, and so do the ankles, the hips and the pelvis; a walk arrives at
  the same time. Compared in five shots: a walk (`testbed-hybrid-control` S02), a walk with a tablet (`testbed-tablet-grip`
  S04), two seated characters (`testbed-seated-posture` S01 and S03) and a generated body (`testbed-generated-body` S02). The
  knees bend in the same plane: their distance to the plan is in the IK error since metrics 2.7.0.
- **Generated bodies.** Both of `testbed-generated-body` stand within 0.03 mm of lift and 0.02 mm of IK error in both
  renderers.
- **A whole film.** The draft of `testbed-hybrid-control`, one shot in Three.js and two in Cycles, passes `foot-contact`:
  drift 0.6, penetration 0.005, lift 0.6, IK error 0.015 and swing drag 0.8 mm, no discontinuity and no unexplained lock loss.

## Production QC: foot-contact

`footContactCheck` (`src/engines/qc/foot-contact-check.ts`) runs in the QC stage on every film, for both renderers. It
reads the measurement the render backend recorded with each shot; a shot reused from the cache keeps its record.

| Result | When |
|---|---|
| fail, blocks production | a value over a limit or not a number; a discontinuity, an unexplained lock loss or a sequential/fresh difference; a record that says it failed; legacy motion in a production that is not pinned, or the plan in a pinned one; **a shot with characters and no measurement, or one of other metrics than the current version**, or for another renderer than the one that drew the shot; anything the measurement could not see (the detail names the first three) |
| warn, does not block | a production pinned to legacy locomotion, with its values, or with the shots nobody measured |
| pass | every shot with a character is measured and within the limits, or no shot shows a character |

The check judges the values itself; it does not trust the record's own verdict. The remedy for a failed measurement is to
fix the cause and render the named shots again. A missing or outdated one of a Three.js shot is made by the next `produce`
or `render` run, without rendering the shot.

A frame of the shot that draws differently when it is rendered again (`render --shot S --frames a-b`) is on record from the
moment it is found until the shot is finished (`unfinishedDifferences` in `state.json`), and then in the shot's own record:
a retry, or the next run after one that failed in the encoder, does not reuse the older file and still reports the frame
(QC `frames-deterministic`).

A final film with characters whose QC ran before this check existed (QC engine before 2.6.0) cannot be approved: it has
to be produced again. Pinned productions and films without characters are not affected.

## Legacy locomotion 1.0.0

ARCHIVE 001–003 are pinned to it (`LEGACY_LOCOMOTION_PRODUCTIONS`, `src/core/locomotion-pin.ts`): the protected
productions keep the pipeline they were made with until the [extension](#the-extension-run-steps-slopes-archive-unpinned)
unpins them. The pin is the only switch: no environment variable or configuration key selects legacy. Pinned productions
stay byte-identical (`tests/locomotion-legacy-runtime.test.ts`: per-frame joint transforms of four ARCHIVE shots).

**Until then ARCHIVE 001–003 keep their measured foot sliding.** Measured on the legacy code, contact model 1:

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
them. `npx tsx src/cli/foot-contact.ts --legacy` measures the drawn boots of the legacy controller on the staged cases.

## The extension: run, steps, slopes, ARCHIVE unpinned

This package covers walking, turning, sitting and acting on level floors. Its next package, the extension, follows in
the same part of the stage and brings:

- a run gait with walk-run transitions (a speed over the band is refused until then);
- steps up and down, and slopes (a walk on them is refused until then);
- ARCHIVE 001–003 unpinned and drawn with locomotion 2.0.0, and then the legacy controller removed.

Until ARCHIVE is unpinned nothing changes in the three films, and QC warns "pinned to legacy locomotion 1.0.0" on every
run. What will change on screen, from the plan of the same specs:

- the feet no longer slide, in walks, turns and acting (reading, typing, recoil);
- the walks keep their arrival times, but accelerate, brake and cruise faster: 001 S03 +10 % and +12 %, 001 S06 +15 %,
  003 S01 +9 % and +8 %;
- 001 S06 turns toward the core during its last step instead of snapping 35.5° in one frame;
- the small turns of 001 S04, S08 and S09 (up to 17°) stay in the hips;
- in the three recoil shots (001 S09, 002 S08, 003 S08) both characters take one step back;
- no ARCHIVE shot gets a turn step or a later arrival.

Unpinning means removing the production from the list, a new render and a new approval of each film.

## Known limits

- No stairs or slopes and no run yet: the validator refuses them; they follow in the extension.
- Short walks can arrive later than legacy (up to 0.27 s in the committed testbeds: production-film S02, tablet-grip
  S04, temporal-reference S01).
- A walk that starts more than 110° off the body's heading leaves later than 1.2 s: after 1.9 s up to 160° and after
  2.9 s beyond, because each pair of turn steps turns 50° in 0.96 s.
- Near the top of the speed band the pelvis drops so that the legs reach, which looks slightly crouched.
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
- Cycles draws the kneel, the crouch and the recoil with the same feet, but its knee keeps the direction it has at rest
  ([Known limitations](KNOWN_LIMITATIONS.md)). `operate`, `examine` and `startle` are drawn by Three.js only
  (`SUPPORTED_ACTIONS`).
- While an action holds the feet, the body turns in the 0.4 s blend of the action: its turning rate then changes by up to
  about 37°/s from one frame to the next at 30 fps, against 20°/s in walks and turns in place.
- A character sits down with its back to the seat and does not turn while it sits. A `turn` before the sit brings the back
  to it.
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
- A production pinned to legacy locomotion has no plan of its feet, so its boots are compared with the clip's windows only.

## History: contact models 1, 2 and 3

Before locomotion 2.0.0 the Three.js controller had three contact models, chosen with `animation.contact` in the spec.
Model 1 is what legacy locomotion still does. Models 2 and 3 were optional, no film used them, and they are removed.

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

`animation.contact` still parses, so old specs stay valid; the plan ignores it. New-production default B wrote it (1.0.0)
and now writes nothing (2.0.0): [STAGE1_DECISIONS.md §D1](engine-evaluation/STAGE1_DECISIONS.md#d1-new-production-defaults).

## Physics foot anchoring (separate)

Stage III Part II (global stage 4) added foot anchoring to the physics engine: ground joints that hold the planted feet
of a simulated ragdoll ([physics/FOOT_ANCHORING.md](physics/FOOT_ANCHORING.md)). It is opt-in, shares no code with this
document's locomotion and changes no rendered frame.
