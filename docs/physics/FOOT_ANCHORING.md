# Foot anchoring (Stage III Part II)

Stage III Part II is work inside global stage 4.

How the physics engine keeps the planted feet of a simulated character on the ground without freezing them: a
reusable foot contact contract, a classifier that says what each foot is doing, and ground anchors that exist only
while a foot is planted.

**Status.** Implemented in the physics engine, opt-in. No production stage calls the physics engine; no production
render, approved project or ARCHIVE 001–003 uses it. The test "no production code reaches the garment engine"
(`tests/physics-garment-pipeline.test.ts`) also fails if production code names `withFootAnchors`. Outside the
tests, only the physics command line runs it (`npm run physics -- feet`). Version: `FOOT_CONTACT_VERSION` 1.0.0.
Decision record: [ADR-013](adr/ADR-013-foot-anchoring.md).

| what | where |
| --- | --- |
| contract (`FootContactSchema`, `FOOT_STATES`, `FootContactSample`) | `src/engines/physics/garment/contracts.ts` |
| classifier, planted intervals, anchors, foot report | `src/engines/physics/foot-contact.ts` |
| comparison runs, F01–F03, plots, the isolating worlds | `src/engines/physics/foot-run.ts` |
| windowed joints (Part I contract extended) | `src/engines/physics/contracts.ts` (`JointSchema.window`), `src/engines/physics/adapters/rapier.ts`, `src/engines/physics/qc.ts` (`jointMetrics`) |
| command | `src/cli/physics.ts` (`feet`) |
| tests | `tests/physics-feet.test.ts` (24 tests), `tests/physics-garment-regressions.test.ts` (committed foot results) |
| fixtures | `tests/fixtures/physics/ragdoll-hold-e2e-01-standard.json`, `tests/fixtures/physics/ragdoll-hold-e2e-03-senior-petite.json` |
| measured data | [benchmarks/feet.json](benchmarks/feet.json) |

## Not the same as the render-side foot contact

[../FOOT_CONTACT.md](../FOOT_CONTACT.md) describes foot contact in the rendered animation: a locomotion plan places
the feet and both renderers draw the legs onto it. This document is about the physics engine: a
simulated ragdoll whose proxy feet sink into and creep over the ground. The two share no code.

| | render-side foot contact | physics foot anchoring (this document) |
| --- | --- | --- |
| what moves the foot | the locomotion plan (feet placed in contact space) and the leg solver | the solver (Part I pose-holding ragdoll, Rapier) |
| defect | planted feet slid because the root and the legs moved on their own (legacy 1.0.0) | proxy feet sink about 5 mm (P02) and creep 2–3 mm/s (P10) |
| remedy | locomotion 2.0.0: the legs reach the planned foot (`src/engines/character/runtime/legs.ts`, `src/engines/cycles/blender/legs.py`) | ground anchors: spherical joints that exist while a foot is planted (`src/engines/physics/foot-contact.ts`) |
| expected contact comes from | the contact windows of the locomotion plan (`contactSchedule`) | the animation's foot track, classified into six states |
| measured by | `src/cli/foot-contact.ts` and every rendered shot (drift, penetration, lift, IK error, discontinuities, lock loss; `FOOT_CONTACT_LIMITS`) | P02, P10 (Part I, unchanged) and F01–F03 |
| switched on by | always: locomotion 2.0.0 is the walk of every production | running the physics engine (`npm run physics -- feet`) |
| reaches a render | yes | no |

## Why the feet sank and crept

Part I recorded both defects, with a working hypothesis for the sinking (the ankle motor pressing one edge of the
light foot box into the ground), and left them unresolved ([CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md)). Part II
found the mechanism:

- The solver's contact is a damped spring whose stiffness scales with the mass of the body that touches.
- A 0.9 kg foot proxy that carries half the body through its ankle therefore sinks; and the friction that should hold
  it acts on a contact that is never at rest, so the foot creeps.
- It is a property of carrying a heavy load through a light body, not of feet.

`loadedFeetWorld()` isolates it: two box feet, each under a 32 kg load on a fixed joint, 2 s. Source:
[benchmarks/feet.json](benchmarks/feet.json), cases `loaded-feet-0.9kg-under-32kg` and `loaded-feet-8kg-under-32kg`.
P02 is Part I's check from the solver's recorded contacts; "sole" is the lowest corner of the foot box at the end
(`feet[].finalPenetrationM`).

| feet | run | P02 (resting, peak) | sole at the end (L, R) | P10 | failed |
| --- | --- | --- | --- | --- | --- |
| 0.9 kg | original | pass: 2.23 mm, 3.64 mm | 2.47 mm, 2.74 mm under | **fail: 10.9 mm** | P10 |
| 0.9 kg | anchored | pass: 0.04 mm, 1.2 mm | 0.01 mm, 0.01 mm under | pass: 0.5 mm | none |
| 8 kg | original | pass: 0 mm, 0 mm | 0.48 mm, 0.48 mm under | pass: 0.1 mm | none |
| 8 kg | anchored | pass: 0 mm, 0 mm | 0.00 mm, 0.00 mm under | pass: 0.1 mm | none |

Test: "a light foot under a heavy load sinks and creeps; the same load on a heavy foot does not"
(`tests/physics-feet.test.ts`). It asserts the light feet sink more than 2 mm and more than four times the heavy
feet, P10 fails for the light feet and passes for the heavy ones, and the anchored light feet neither sink (< 0.1 mm)
nor creep (< 0.5 mm) with no P check failing.

## The foot contact contract

`FootContactSchema` (zod), defaults in brackets. Test: "the contract has defaults for detection, anchor, release and
ground".

| group | field | meaning |
| --- | --- | --- |
| detection | `contactHeightM` (0.005 m) | sole height under which the foot counts as touching |
| | `plantSpeedMS` (0.02 m/s) | sole speed under which a touching foot counts as still |
| | `plantTimeS` (0.05 s) | how long a touching, still foot must stay so before it is planted |
| | `minLoadFraction` (0.05) | load, as a fraction of body weight, under which a touching foot is passive contact |
| anchor | `enabled` (true) | false: no anchors |
| | `points` (`heel-ball`) | `heel-ball`: two points under the sole; `centre`: one point under the ankle |
| | `heelAt` (0.15), `ballAt` (0.75) | where the two points are, as fractions of the foot length from the heel |
| release | `liftSpeedMS` (0.05 m/s) | a foot that rises faster than this is lifting |
| | `slideFriction` (0.8) | tangential over normal force above which a touching foot is sliding |
| ground | `type: 'plane'`, `heightM` (0) | the ground is a plane in Part II |

Each classified sample (`FootContactSample`) carries: time, foot, state, confidence (0–1), sole height (negative is
penetration), horizontal speed, drift from where the foot was planted, and the ground height and normal.

## Classifier

`classifyFeet()` reads what the animation asks of each foot (`FootTrackSample`: time, lowest sole height, horizontal
position, and, when known, load fraction and tangential force ratio) and gives each sample one of six states:

| state | when |
| --- | --- |
| `planted` | touching (height ≤ 5 mm), loaded (or load unknown), still (speed < 0.02 m/s, not slipping) for at least 0.05 s |
| `lifting` | rising faster than 0.05 m/s, while touching or within 0.15 s after the last touch |
| `sliding` | touching and loaded but moving (speed ≥ 0.02 m/s), or pushed past friction (tangential ratio > 0.8) even when slow |
| `passive` | touching with a known load under 5 % of body weight: contact, not support; never anchored |
| `walking` | in the air while the other foot is down; also a touch-down that has not been still for 0.05 s yet |
| `running` | in the air during an airborne interval in which the other foot is also off the ground at some moment (flight) |

The rules are checked in this order for a touching foot: lifting, passive, sliding, planted, touch-down.

Confidence is 0 (a guess) to 1 (every signal agrees). A planted foot whose load is unknown gets 0.8 × its confidence.
The tests in the describe block "foot state detection" check each state on synthetic tracks.

`plantedIntervals()` turns the states into intervals: from the first planted sample to the first sample that is not
planted (lifting, sliding, passive, walking or running). An interval that lasts to the end of the track has no end.

## Anchors

`withFootAnchors()` returns a new world (the given one is not changed) with, for every planted interval:

- two **spherical** joints between the ground and the foot, at the heel (15 % of the sole) and at the ball (75 %),
  or one at the sole's centre with `points: 'centre'`;
- a **time window** for each joint: `{ fromS, untilS, attach: 'at-activation', snapY: <ground height> }`, so the
  joint is made where the foot is when the interval begins, at ground height, and removed when it ends;
- **contact left on** (`collideConnected: true`), so P02 keeps measuring the real overlap of foot and ground.

The foot body needs a box collider (the Part I foot proxy: local +Z the toe, −Y the sole). With anchors disabled or
no planted interval the world is returned as it is. A heel–ball pair holds the sole at two points: the foot can
neither sink nor creep, but can still roll about the line between them.

**Not "freeze both feet".** Only intervals the classifier calls planted get anchors. A foot that is lifting,
walking, running, sliding or in passive contact is never held.

Tests (describe "anchors in a world"): "are windowed spherical joints made where the foot is, two per planted foot,
with contact left on", "one point per foot when asked, none when disabled or when nothing is planted".

## Windowed joints (Part I contract, extended)

`JointSchema.window` in `src/engines/physics/contracts.ts`:

| field | meaning |
| --- | --- |
| `fromS` (0) | the joint is created at this time |
| `untilS` | the joint is removed at this time; absent: it stays to the end |
| `attach` (`at-activation`) | `at-activation`: bodyB's anchor is the authored anchor in the initial pose; bodyA's is wherever that point is when the joint is created. `initial`: both from the initial pose |
| `snapY` | with `at-activation`: the anchor on bodyA is moved to this height first (the ground) |

- Only `fixed` and `spherical` joints in maximal coordinates, without a motor, can have a window, and a window must end
  after it starts. The validator refuses anything else (test "a windowed joint must be fixed or spherical, without a
  motor, and end after it starts").
- The Rapier adapter creates and removes windowed joints while stepping, checked before every substep.
- A solver snapshot stores which windowed joints exist, so a run resumed across a window boundary has the same joints.
- **P04 fix.** Part I's P04 measured a windowed joint against its authored anchor for the whole run, which read as
  300 mm of "separation" (implementing session). `jointMetrics` now measures a windowed joint only inside
  its window, against the anchor made at activation. No P threshold changed.
- The equipment engine uses the same window to measure where a detached part goes
  ([EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md)).

## Checks F01–F03

`footChecks()` in `src/engines/physics/foot-run.ts`, beside P02 and P10 and with their thresholds
(`QC_THRESHOLDS.restingPenetration` 5 mm, `QC_THRESHOLDS.footSlide` 10 mm; asserted unchanged by the test "are those
of Part I"):

| check | measured | passes when |
| --- | --- | --- |
| F01 sole under the ground | sole penetration at the end of the run and the deepest while touching | at the end ≤ 5 mm (the P02 limit) |
| F02 drift within a stance | largest horizontal drift of the sole from where it first touched, per stance | ≤ 10 mm (the P10 limit) |
| F03 released foot follows the animation | where the animation has a foot off the ground: horizontal distance of the simulated sole from its track, and its lowest height while the track is above 2 cm | ≤ 10 mm from the track, and above the ground |

- **F03 skips touch-downs.** A foot that has just landed is `walking` until it has been still for 0.05 s. Samples at
  or below the contact height (5 mm) are skipped: that foot has not left the ground.
- F03 is `not-applicable`, not passed, when no foot leaves the ground (test "F03 is not applicable, not passed, when no
  foot leaves the ground").
- **Why F02 beside P10.** P10 compares every low, slow sample of a foot with the first one. That is right for a
  standing pose and reads a whole stride as sliding for a foot that steps. P10 is left unchanged; F02 measures the
  same thing stance by stance.

## Results on the generated bodies

The Part I pose-holding ragdoll (experimental), 4 s, both feet standing for the whole run. Source:
[benchmarks/feet.json](benchmarks/feet.json), `cases[<body>].runs[original|anchored]`; drift rate from
`feet[].driftRateMS` of the worse foot. Thresholds unchanged: P02 resting ≤ 5 mm (peak ≤ 20 mm warns), P10 ≤ 10 mm.

| body | run | anchors | P02 resting (peak) | P10 | drift rate | failed P checks | wall time (engine 0.2.0, idle machine) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-01-standard | original | 0 | **fail 5.16 mm** (7.48 mm) | pass 8.7 mm | 2.32 mm/s | P02 | 575 ms |
| e2e-01-standard | anchored | 4 | pass 0.16 mm (3 mm) | pass 1 mm | 0.00 mm/s | none | 419 ms |
| e2e-01-standard-field | original | 0 | **fail 5.16 mm** (7.48 mm) | pass 8.7 mm | 2.32 mm/s | P02 | 379 ms |
| e2e-01-standard-field | anchored | 4 | pass 0.16 mm (3 mm) | pass 1 mm | 0.00 mm/s | none | 400 ms |
| e2e-02-tall-heavy | original | 0 | **fail 5.16 mm** (7.01 mm) | pass 7.6 mm | 2.05 mm/s | P02 | 370 ms |
| e2e-02-tall-heavy | anchored | 4 | pass 0.12 mm (2.97 mm) | pass 0.9 mm | 0.00 mm/s | none | 419 ms |
| e2e-03-senior-petite | original | 0 | pass 4.52 mm (7.85 mm) | **fail 12.5 mm** | 3.09 mm/s | P10 | 407 ms |
| e2e-03-senior-petite | anchored | 4 | pass 0.19 mm (3.13 mm) | pass 1.1 mm | 0.00 mm/s | none | 392 ms |

- With anchors no P check fails on any of the four bodies.
- e2e-01-standard-field has the same body as e2e-01-standard (only the wardrobe differs), so its runs end in the same
  state hashes.
- Wall time is about the same with and without anchors: about 0.4 s per 4 s run (4 vCPU, `environment.cpus`).
- Thresholds were not weakened: the tests assert that the original and anchored runs are judged against the same
  threshold string.

Tests:

- `tests/physics-feet.test.ts`, describe "internal Stage 2 handover regressions on the generated characters"
  (internal Stage 2 is global stage 3): "P02:
  e2e-01-standard sinks past 5 mm as handed over, and stays above ground when anchored" and "P10: e2e-03-senior-petite
  creeps past 10 mm as handed over, and holds when anchored". They re-simulate the committed fixtures, written by
  `npm run physics -- feet <body dir> --dump-world <dir>`, and need no Blender.
- `tests/physics-garment-regressions.test.ts`: "P02 failed on three bodies and P10 on one as handed over; with anchors
  no P check fails on any" reads the committed JSON for all four bodies. e2e-02-tall-heavy and e2e-01-standard-field
  have no fixture: for them the evidence is the committed measurement only.

## Release: a step

`footStepCase()`: the right foot stands; the left foot is carried 5 cm up and 0.3 m forward between 1.0 s and 1.6 s by
a kinematic leg on a fixed ankle, 2.6 s in all. Source: [benchmarks/feet.json](benchmarks/feet.json), cases
`foot-step` and `foot-step-never-released`.

| | released (the animation's track) | never released (foot said planted throughout) |
| --- | --- | --- |
| planted intervals | L 0.05–1.00 s, R 0.05 s–end, L 1.65 s–end (6 anchors) | L and R 0.05 s–end (4 anchors) |
| left foot ends at (`leftFootEndZM`) | 300.0 mm (the leg at 300 mm) | 6.2 mm |
| F01 | pass: 0.00 mm at the end, deepest 0.07 mm | fail: 31.45 mm at the end, deepest 54.31 mm |
| F02 | pass: 0.57 mm | fail: 24.12 mm |
| F03 | pass: 0.14 mm from its track; lowest 20.12 mm while the track is above 2 cm | fail: 304.18 mm from its track; lowest −54.31 mm |
| P02 | pass: resting 0.07 mm (peak 0.17 mm) | fail: resting 49.02 mm (peak 54.31 mm) |
| P04 | pass | fail |
| P10 | fail: 300 mm | fail: 10.6 mm |

- The released step passes F01–F03, P02 and P04. Its P10 failure is P10 reading the stride as sliding (above); the
  unanchored run of the same world reads the same 300 mm.
- A missing release is caught by every check: the anchor holds the foot back (it ends at 6.2 mm instead of 300 mm)
  and its sole ends 31.45 mm under the ground.
- Tests (describe "release"): "a foot the animation lifts is let go, follows its track and is anchored again where it
  lands" and "an anchor that is never released holds the foot back, and every check says so".

## Determinism, checkpoint and resume

- Test "two runs agree bit for bit, and a run resumed on either side of a window boundary ends in the same state":
  the anchored step world at 240 Hz, checkpoints at step 120 (0.5 s, left anchors on) and step 312 (1.3 s, left foot
  in the air, its anchors removed). Two runs and both resumed runs end in the same state hash.
- Test "the anchors are part of the fingerprint": no anchors, heel–ball and centre anchors give three fingerprints.
- As in Part I ([ADR-006](adr/ADR-006-time-and-determinism.md)), determinism holds for the same solver build and
  inputs; cross-machine equality was not measured.

## Command

```bash
npm run physics -- feet <body dir>… [--write docs/physics/benchmarks/feet.json] [--dump-world <dir>]
```

- Simulates the pose-holding ragdoll of each generated body (4 s) as it is and with anchors, then the loaded-feet and
  step cases.
- For a body with a rig fixture (`tests/fixtures/motion`: e2e-01-standard, e2e-02-tall-heavy, e2e-03-senior-petite) it
  also runs a 1.2 m walk of the motion engine on that ragdoll with a 0.25 kg part on the belt (case `<body>-walk`), and
  judges F01–F03 and the drift of the part (1 mm).
- Writes `feet-height.svg` and `feet-drift.svg` (original against anchored, with the P02 and P10 limits) under
  `output/_physics/feet/<id>/`. `output/` is never committed.
- `--dump-world` writes the ragdoll world as `ragdoll-hold-<id>.json` (how the test fixtures were made).
- Exit code 1 if an anchored body still fails P02 or P10, or an anchored walk fails P02 or F01–F03 or loses its part.

## Limitations

- **Standing and a driven walk on the generated bodies.** On the four standing ragdolls both feet were planted for the
  whole run. In the walk ([../motion/README.md](../motion/README.md#the-walk-on-the-ragdoll)) the pelvis and legs follow
  the plan and the feet, the body above and the belt part are simulated: with anchors F02 is 2.30, 1.38 and 3.62 mm
  and F03 1.23, 1.07 and 0.69 mm (e2e-01, e2e-02, e2e-03). Release was measured on the synthetic box-foot world with a
  kinematic leg as well. Feet that carry a walking body's weight, and a run on a ragdoll: NOT VERIFIED.
- **The track comes from the animation, the release too.** Anchors end where the track says the foot is no longer
  planted. There is no release on a pulling force: a track that holds a foot too long shows in F01–F03 and P02.
- **Only a validation walk drives the ragdoll.** The pose-holding motors target the rest pose (Part I); a planned walk of
  the motion engine drives the pelvis and legs (`ragdollWalk`). The ragdoll stays experimental and no production stage
  uses it.
- **The ground is a plane.** Uneven ground or ground meshes are not supported in Part II. The contract leaves ground
  meshes for later, "with the scene contract" (comment in `src/engines/physics/garment/contracts.ts`); the sources name
  no Part for them.
- **The mechanism is worked around, not removed.** The foot proxy mass and the solver's contact are unchanged; the
  anchors carry the load instead.
- **A heel–ball anchor lets the foot roll** about the line between the two points.
- **P10 misreads steps.** It is unchanged; use F02 for stepping feet.
- **Physics only.** Nothing here changes the render-side foot contact or any rendered frame.
