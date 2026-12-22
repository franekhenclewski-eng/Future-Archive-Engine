# Foot contact and locomotion

How characters walk, turn and stand without sliding their feet, how that is measured, and what production QC blocks.

- [Status](#status)
- [Limits](#limits)
- [Locomotion 2.0.0](#locomotion-200): the contact-space plan every production uses, unless it is pinned
- [Metrics](#metrics) and [reason codes](#reason-codes)
- [Production QC: foot-contact](#production-qc-foot-contact)
- [Legacy locomotion 1.0.0](#legacy-locomotion-100): what the pinned productions keep, and how much it slides
- [Owner question: unpin ARCHIVE 001–003](#owner-question-unpin-archive-001003)
- [Known limits](#known-limits)
- [History: contact models 1, 2 and 3](#history-contact-models-1-2-and-3)
- [Physics foot anchoring](#physics-foot-anchoring-separate)

Decision record: [ADR-050](production/adr/ADR-050-locomotion-plan.md).

## Status

| Part | Where | State |
|---|---|---|
| the plan | `src/engines/character/gait/`, `src/engines/character/locomotion-shot.ts` | implemented and tested |
| the validator's locomotion rules | `src/engines/story/locomotion.ts` | on for every unpinned production |
| the metrics | `src/engines/character/contact-metrics.ts` | implemented; motion QC uses the same primitives |
| the QC check | `src/engines/qc/foot-contact-check.ts` | on, blocking |
| drawing the plan and measuring the drawn feet | the Three.js runtime and the Blender adapter | not connected: both renderers still draw their former walk, and neither records a measurement |

Until the renderers record a measurement, the QC check fails every unpinned film that shows a character ("not
measured"). That is intended: a film whose feet nobody measured is not a pass.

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
footprints, the contact windows, the foot poses and the pelvis. Everything that needs the walk reads it: the
validator, QC, and the renderers, audio, camera tracks and continuity as they are connected. The plan decides *where
each foot stands and when*; the legs follow by IK. Legacy did the reverse: it moved the root and swung the legs
independently, so a planted foot slid by the difference.

**A pure function.** `gait/` reads only its `PlanInput`: no fps, clock, cache, file, DOM or three
(`tests/gait-purity.test.ts`). `planShot` (Node) resolves the spec into that input: the floor of the set, the points
and targets, the body's leg and foot geometry, the pelvis movement of the idle and acting clips, and the shot's length.
`sampleAt(plan, t, drawer)` gives the pose at any time and has no state, so frame order, the start frame and resumed
renders cannot change it. There are two drawers, `procedural` and `identity`: one set of footprints, each with its own
leg and foot geometry.

### Stance: fixed contact points

The foot has two rigid segments, the foot and the toes. In every phase the planted points do not move, whatever the
body does:

| Phase | What turns | Points that hold |
|---|---|---|
| heel strike → flat | the foot lowers about the heel | heel |
| flat → heel off | nothing | heel and ball |
| heel off → toe off | the foot rises about the toe joint; the toe segment stays flat | ball and tip |
| standing | nothing | heel, ball and tip |
| swing | the foot travels to the next footprint with zero speed at both ends | none |

A planted foot never pivots: its yaw is fixed from heel strike to toe off, and the hips take the turn of the body.

### Walks

- **Speed.** `speed` × the character's `gait` (as legacy). Step length and cadence follow the speed and the leg length
  (Froude scaling, calibrated in the motion engine: `gait/params.ts`). The walk accelerates and decelerates.
- **Arrival.** The body comes to rest when legacy arrived (path length / speed + 0.25 s), or at the action's `end` when
  it has one. To pay for the acceleration, the cruise speed may change by up to 15 %; if that is not enough, the
  arrival moves and the validator says by how much.
- **Corners** up to 90° are walked as an arc of at most 30° per step. A sharper corner, and one whose segments are so
  short that the arc could only be walked below 0.3 m/s, is a stop, a turn on the spot and a new start. A tight arc sets
  the speed of the whole leg of the walk.
- **Turns.** A start more than 50° off the walk's direction begins with turn steps. An action with a target turns the
  body (every clip except `look`, `look-around`, `walk` and `sit`): up to 20° in the hips, beyond that with a pair of
  turn steps. Facing a target that begins within 0.5 s after the walk begins before the walk ends, so the closing step
  already turns. The hips never twist more than 35° against a planted foot; the validator reports a plan that would.
- **Speed band.** Each character has one, from 0.3 m/s to the fastest walk its legs reach (at most 1.8 m/s). There is
  no run gait.

### Standing and acting

The feet keep their footprints through every clip; the clip moves the pelvis (reading, typing, recoil, crouch, kneel)
and the legs reach the feet by IK.

### Floor and targets

- Footprints stand on the floor of the set (`floorAt`), raised levels included. Stairs and slopes are refused: no gait
  climbs them.
- The whole sole is checked against that floor, not single points: planted soles as a polygon, and a swinging foot along
  its way (`gait/sweep.ts`), so a foot that passes through a plinth, a step or a post is an error.
- An `@` target means the same place in every consumer, through one function (`resolveTarget`,
  `src/engines/render/library/catalog.ts`): a prop's or a set's fixed point; another character (its planned position);
  or a moving part, at which an action may look but not turn the body.

### What the validator reports

`fae validate` plans every shot of an unpinned production with `planShot` and reports (`locomotionIssues`,
`groundIssues`):

| Severity | Finding |
|---|---|
| error | a speed outside the character's band; a walk on stairs or a slope, or off the floor; a foot on an uneven place or through a part of the set; a foot beyond the leg's reach; hips twisted more than 35°; an `end` that cannot be met; a walk that arrives after the shot where legacy arrived inside it; an action that turns the body toward a moving target |
| warning | an arrival moved by more than one frame; a corner cut by more than 0.25 m; turn steps slower than the turn |
| note | a cruise speed changed by more than 2 %; `animation.contact`, which locomotion 2.0.0 ignores |

A pinned production gets only one locomotion rule: `animation.contact` 2 or 3 is an error, because legacy keeps
model 1. The ground rules, the one against walks on stairs and slopes included, apply to every production.

## Metrics

`measureFootContact` (`src/engines/character/contact-metrics.ts`) reads, per frame and foot, points attached to the
drawn body and the drawn sole, and compares them with the contact windows of the plan (`contactSchedule`), not
with what the renderer thinks it did. For a pinned production the windows come from the legacy clip
(`legacyContactSchedule` in `src/engines/character/locomotion.ts`).

| Metric | Definition |
|---|---|
| stance drift | 3-D distance of a planted point from where it was when its contact began |
| ground penetration | how deep a drawn foot goes below the floor, over all frames, swings included |
| unintended stance lift | height above the floor of a planted point; every point that should hold must hold |
| IK foot-contact error | 3-D distance of a planted point from its planned position; legacy has no leg IK, so no value |
| sudden discontinuity | a jump of more than 1 mm or 0.5° that remains when time is narrowed to 0.1 ms; a renderer that cannot be sampled between frames is judged against the planned step instead (2 mm) |
| unexplained lock loss | a planted point more than 3 mm above or 2 mm below the floor, moving more than 2 mm in a frame, or more than 5 mm from its plan, without a reason code on its own foot and window |

The summary a shot keeps (`FootContactSummary`, `ShotState.footContact`) also records the largest difference between
frames rendered in sequence and the same frames rendered alone: it must be 0.

A schedule carries the plan it comes from, so the planned steps are always known; a value that could not be measured is
listed as `unmeasured`, never left out as a zero. The summary records the version of the metrics
(`CONTACT_METRICS_VERSION`): numbers of another version are not evidence for these limits.

Motion QC (validation only) measures its planted feet with the same primitives and its own thresholds
(`tests/motion-qc-contact-agreement.test.ts`).

### Reason codes

A foot may leave its lock only for a listed reason, on its own foot and window: `turn-step`, `authored-step`,
`kneel-transition`, `out-of-reach`. The legacy schedule uses `start-step` and `settle`, and only on swings: a legacy
stance never excuses a slide. An explained loss is still counted in drift, lift, penetration and IK error.

## Production QC: foot-contact

`footContactCheck` (`src/engines/qc/foot-contact-check.ts`) runs in the QC stage on every film, for both renderers. It
reads the measurement the render backend recorded with each shot; a shot reused from the cache keeps its record.

| Result | When |
|---|---|
| fail, blocks production | a value over a limit or not a number; a discontinuity, an unexplained lock loss or a sequential/fresh difference; a record that says it failed; legacy motion in a production that is not pinned, or the plan in a pinned one; **a shot with characters and no measurement**, with something listed as unmeasured, or with a measurement made by another version of the metrics or for another renderer than the one that drew the shot |
| warn, does not block | a production pinned to legacy locomotion, with its values, or with the shots nobody measured |
| pass | every shot with a character is measured and within the limits, or no shot shows a character |

The check judges the values itself; it does not trust the record's own verdict. The remedy for a missing or failed
measurement is to render the named shots again.

A final film with characters whose QC ran before this check existed (QC engine before 2.6.0) cannot be approved: it has
to be produced again. Pinned productions and films without characters are not affected.

## Legacy locomotion 1.0.0

ARCHIVE 001–003 are pinned to it (`LEGACY_LOCOMOTION_PRODUCTIONS`, `src/core/locomotion-pin.ts`), because the protected
productions keep the pipeline they were made with and changing it is the owner's decision. The pin is the only switch:
no environment variable or configuration key selects legacy. Pinned productions stay byte-identical
(`tests/locomotion-legacy-runtime.test.ts`: per-frame joint transforms of four ARCHIVE shots).

**ARCHIVE 001–003 therefore keep their measured foot sliding until the owner decides to unpin them.** Measured on the
legacy code, contact model 1:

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

Method: every frame of the shot at 30 fps, joint positions from the runtime's own foot sampler, during the contact the
clip itself declares (`measureFootContact` of `src/engines/character/foot-contact.ts`). These are joints, not the boot
mesh, so the 2 mm penetration limit is not decided by them.

The command-line tool measures the legacy contact models 1, 2 and 3 on 28 staged cases:

```bash
npx tsx src/cli/foot-contact.ts [--json out.json]
```

It gates legacy regressions at 10 mm (`DRIFT_LIMIT`). That is not the owner's limit and not a production gate.

## Owner question: unpin ARCHIVE 001–003

**"Unpin ARCHIVE 001–003 and re-render with locomotion 2?"** Open. Until it is answered nothing changes in them, and QC
warns "pinned to legacy locomotion 1.0.0 (owner decision pending)" on every run. What would change on screen, from the
plan of the same specs:

- the feet no longer slide, in walks, turns and acting (reading, typing, recoil);
- the walks keep their arrival times, but accelerate, brake and cruise faster: 001 S03 +10 % and +12 %, 001 S06 +15 %,
  003 S01 +9 % and +8 %;
- 001 S06 turns toward the core during its last step instead of snapping 35.5° in one frame;
- the small turns of 001 S04, S08 and S09 (up to 17°) stay in the hips;
- no ARCHIVE shot gets a turn step or a later arrival.

Unpinning means removing the production from the list, a new render and a new approval of each film.

## Known limits

- No stairs or slopes, and no run: the validator refuses them.
- A recoil, a crouch or a kneel keeps both feet on their footprints: no plan has a balance step or a kneeling step.
- Short walks can arrive later than legacy (up to 0.27 s in the committed testbeds: production-film S02, tablet-grip
  S04, temporal-reference S01).
- Near the top of the speed band the pelvis drops so that the legs reach, which looks slightly crouched.
- The `identity` drawer uses the leg and foot geometry measured from the built identity; without a measurement it falls
  back to the procedural geometry. Feet of generated bodies are not measured.

## History: contact models 1, 2 and 3

Before locomotion 2.0.0 the Three.js controller had three contact models, chosen with `animation.contact` in the spec.
Model 1 is what legacy locomotion still does. Models 2 and 3 were optional and no film used them.

| Model | Idea | Largest drift, mm (2026-12-06, 28 cases) |
|---|---|---|
| 1 | clips only; layers after the walk rotate the hips and carry the feet with them | walk 157, turn 111, recoil 341, kneel 272 |
| 2 | the feet are pinned to the standing pose by leg IK while the character is not walking | standing and acting 1.7; walk 157, turn 111, kneel 102, crouch 37 |
| 3 | model 2, plus a lock through the flat part of each walking step, a root-compensated kneel and crouch | walk 9.1, everything else 1.8 |

Model 3 did not solve the problem, although its numbers looked close: the tool measured only the flat part of the
stance, joints instead of the boot, one start time and a 10 mm limit. Measured against the owner's limits, model 3
releases the foot before toe off, plants it above the floor, pops at stops and depends on which frame is rendered
first. Locking a clip that does not match the root cannot be repaired by a stronger lock; hence a plan that owns both
([ADR-050](production/adr/ADR-050-locomotion-plan.md)).

Two cases from that work are still regression tests (`tests/foot-contact.test.ts`): the reach lean that moved the feet
by 139 mm, and a walk followed by a turn.

![walk then turn, model 3 before (top) and after (bottom) its fix, t = 2.2, 2.6, 3.0, 3.6 s](foot-contact/model3-walk-turn-fix.jpg)

`animation.contact` still parses, so old specs stay valid. The plan ignores it; the Three.js controller reads it until it
draws the plan. New-production default B wrote it (1.0.0) and now writes
nothing (2.0.0): [STAGE1_DECISIONS.md §D1](engine-evaluation/STAGE1_DECISIONS.md#d1-new-production-defaults).

## Physics foot anchoring (separate)

Stage III Part II (global stage 4) added foot anchoring to the physics engine: ground joints that hold the planted feet
of a simulated ragdoll ([physics/FOOT_ANCHORING.md](physics/FOOT_ANCHORING.md)). It is opt-in, shares no code with this
document's locomotion and changes no rendered frame.
