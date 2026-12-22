# Foot contact — measurement, contact models 2 and 3, open items

Three.js characters slid their feet whenever a layer above the walk moved the pelvis or the hips. The first case
found was the reach lean: the left foot moved forward by 0.134 m at full lean (doc 09, hybrid testbed). This document
describes:

- how foot slide is measured;
- the general fix (contact model 2, opt-in per film);
- locomotion and transitions (contact model 3, opt-in per film);
- the regression cases and their numbers;
- what is still open.

## Measuring

```bash
npx tsx src/cli/foot-contact.ts [--json out.json]
```

Every case is measured in contact models 1, 2 and 3.

The tool builds one 3 s shot per case in memory (testbed-material-parity's lab set and the operator; nothing on
disk changes). It samples every frame's ankles and toes through the runtime's `FAE.feet` and measures each foot once
per contact model (`src/engines/character/foot-contact.ts`).

**Expected contact comes from the animation, not from the result.** For every frame and foot, the controller
publishes whether that foot should be on the floor:
- The foot is planted while the character is not stepping, unless a clip moves it on purpose: kneel's lunge, or
  crouch-inspect's squat onto the toes.
- While walking or turning, the foot is expected on the floor during the flat-foot part of its stance phase (walk
  cycle 0.09–0.42).

A foot that the hips swing forward and lift is therefore still measured. A height threshold would have missed it,
and the first version of this tool did.

For each contact interval the tool reports:

| Metric | Meaning |
|---|---|
| drift | Largest horizontal distance of the ankle from where the interval started |
| slide | Horizontal path length of the ankle during the interval |
| speed | Largest per-frame ankle speed |

Heights are taken relative to the character's ground point, so raised floors work.

The tool gates only cases that list planted feet, per model: model 2 the standing and acting cases, model 3 those
plus walking, turning, kneel and crouch. Every gated foot must stay within **10 mm** (`DRIFT_LIMIT`) during expected
contact. Exit code 1 if one does not.

## Contact model 2 (`animation.contact: 2` in the spec)

The character controller (`character.ts`) builds the pose in layers:

1. idle
2. actions
3. locomotion
4. seat
5. reach lean, held prop and look

Two of these layers move planted feet:

- **Action clips** replace the idle's legs as they blend in. The idle's weight shift goes, and with it the planted
  feet: 18.8 mm for every reach, press, operate and examine.
- **Layers that move the pelvis and flex the hips** swing the legs. The full reach lean moves the feet 138.6 mm (the
  foot also lifts). Recoil moves them 341 mm and startle 160 mm.

Contact model 2 (`runtime/contact.ts` of the character engine, removed by locomotion 2.0.0, whose legs are
`src/engines/character/runtime/legs.ts`) worked in four steps:

1. **Base stance.** Idle, locomotion and seat are the layers whose job is to put the feet on the floor. The base
   stance is built from them alone.
2. **Plants.** `captureFeet` records each ankle's world position and orientation in the base stance.
3. **Full pose.** The full pose is applied as before.
4. **Pinning.** If the full pose moved the pelvis or a leg joint (`legsChanged`), `pinFeet` solves each leg with
   two-bone IK (`ik.ts solveTwoBone`, shared with the identity model's retargeting):
   - the ankle returns to its plant;
   - the knee bends the way it already bends;
   - the foot gets back its planted orientation.

Pinning is weighted by how planted the feet are. It is off while walking or stepping through a turn. Per foot, it
also yields to clips that move the foot deliberately: kneel's lunge and crouch-inspect's squat.

The shared identity model follows the procedural ankles (`skinned.ts`). Both character paths therefore keep their
feet planted, and so does the pose that parity sends to Cycles.

**Isolation.** The field is optional and has no default. A spec without it parses exactly as before, so these do not
change:
- `scriptHash` and approvals;
- shot cache keys (the contact model enters the key only when it is 2);
- the rendered frames.

ARCHIVE 001–003 do not set it, so their output is unchanged. Turning it on for a film changes the frames of every
shot with a lean or an action clip, which is a creative decision (see the decisions in the Part 1 report).

## Regression cases

Run on 2026-12-05 (draft quality, operator, 90 frames per case). Values are the largest drift / path length in mm,
left | right.

| Case | Model 1 drift | Model 1 slide | Model 2 drift | Model 2 slide | Gated |
|---|---|---|---|---|---|
| stand (idle) | 1.7 · 1.7 | 1.7 · 1.7 | 1.7 · 1.7 | 1.7 · 1.7 | both |
| walk 1.6 m | 157.2 · 111.7 | 366.3 · 138.3 | 157.2 · 111.7 | 366.3 · 138.3 | — |
| turn in place 180° | 111.2 · 51.6 | 309.4 · 160.7 | 111.2 · 51.6 | 309.4 · 160.7 | — |
| lean forward, full reach | 138.6 · 138.6 | 138.6 · 138.6 | **1.7 · 1.7** | 1.9 · 1.7 | both |
| lean forward, partial reach | 18.7 · 18.8 | 18.7 · 18.8 | **1.7 · 1.7** | 1.8 · 1.7 | both |
| press within reach | 18.7 · 18.8 | 18.7 · 18.8 | **1.7 · 1.7** | 1.8 · 1.7 | both |
| operate panel | 18.7 · 18.8 | 18.7 · 18.8 | **1.7 · 1.7** | 1.8 · 1.7 | both |
| examine held tablet | 18.7 · 18.8 | 18.7 · 18.8 | **1.7 · 1.7** | 1.8 · 1.7 | both |
| startle (backward) | 97.4 · 97.5 | 160.4 · 160.4 | **1.7 · 1.7** | 2.2 · 1.7 | both |
| recoil (backward) | 255.7 · 340.6 | 256.3 · 341.0 | **1.7 · 1.7** | 1.7 · 1.7 | both |
| crouch-inspect | 98.2 · 68.8 | 98.2 · 68.8 | 36.9 · 25.9 | 36.9 · 25.9 | — |
| kneel | 217.6 · 272.0 | 217.6 · 272.0 | 81.8 · 102.3 | 81.8 · 102.3 | — |
| lean forward, heading 90° / 180° / −90° | 138.6 · 138.6 | 138.6 · 138.6 | **1.7 · 1.7** | 1.9 · 1.7 | both |
| lean forward, raised floor +0.4 m | 138.6 · 138.6 | 138.6 · 138.6 | **1.7 · 1.7** | 1.9 · 1.7 | both |

The 1.7 mm that remains everywhere is the idle's own weight shift: the base stance moves slightly. Unit tests
(`tests/foot-contact.test.ts`) check the solver at four headings and on a raised floor, the per-foot weights and
the measurement on synthetic samples.

**Frames inspected.** Side views of lean, recoil, startle and kneel were rendered at t = 2 s in both models:
- **Model 1:** under the lean and the recoil the feet are lifted off the floor and moved.
- **Model 2:** they stand flat, and the knees and the slant of the legs take up the pelvis movement.

A first version of model 2 pinned kneel's left foot. That pulled both knees to the floor, because kneel is a lunge:
its left foot steps forward on purpose. Both of kneel's feet are now released. At full kneel the two models give the
same pose.

## Contact model 3 (`animation.contact: 3` in the spec)

Model 3 is model 2 plus locomotion and transitions. It is implemented in the controller (`character.ts`, the pure
lock curve in `contact.ts stanceLockWeight`) and is versioned like model 2: optional, no default, part of the shot
cache key only when set, not used by any film.

**Stance lock (walking, turning in place).** Each foot is locked to the world through the flat part of its stance
phase. The walk clip has the foot flat between cycle positions 0.09 and 0.42; the lock ramps in from 0.06 and is
released, blended, by 0.48 (toe-off), so the foot does not pop. The plant is where the base stance (idle +
locomotion) put the ankle at the moment the flat phase began. The animation is a pure function of time, so the
plant is found by evaluating the stance at that moment (bisection on the gait phase): any frame renders the same
without state, and plants are cached per step. Turning in place uses the same lock on the turn-step phase, in either
direction.

**Starts and stops.**
- Start: the foot that is in its stance when stepping begins stays on its standing plant until its toe-off; the
  leading foot makes a lifted first step (5 cm arc) to its first flat phase.
- Stop: when stepping ends, both feet settle in 0.5 s from where they were locked to the standing pose; a foot that
  has to move more than 3 cm makes a lifted step (6 cm arc).

**Kneel and crouch (root motion).**
- Kneel is a lunge. In models 1–2 the clip slides the kneeling (right) foot 0.27 m back and the stepping (left) foot
  forward. Model 3 moves the body instead (root motion, horizontal): the kneeling foot stays where it stood, and the
  clip's foot travel becomes the left foot's step, lifted 8 cm at mid-transition. The figure therefore ends about
  0.27 m further forward than in models 1–2.
- Crouch-inspect: the body moves by the mean of the two feet's travel and both feet are held horizontally (height
  and orientation from the clip: the squat goes onto the toes).

Plants without an orientation (`FootPlant.quat` absent) hold a foot's position but keep the orientation the clip
gave it; the IK (`pinFeet`) is shared with model 2.

**Expected contact in model 3** is model 3's own schedule: a foot is expected on the floor while it is locked at full
weight, through the whole kneel except the stepping foot between its plant and the kneel, through the crouch, and
outside the settle step.

### Measurements (2026-12-05, draft quality, operator, 90 frames per case)

Largest drift during expected contact (mm, L · R). Model 3 gates walk, turn, kneel and crouch at 10 mm, in addition
to every case model 2 gates.

| Case | Model 1 | Model 2 | Model 3 |
|---|---|---|---|
| stand (idle) | 1.7 · 1.7 | 1.7 · 1.7 | 1.7 · 1.7 |
| walk 1.6 m | 157.2 · 111.7 | 157.2 · 111.7 | **9.1 · 1.2** |
| turn in place 180° | 111.2 · 51.6 | 111.2 · 51.6 | **1.7 · 1.5** |
| lean, press, operate, examine, startle, recoil (all headings, raised floor) | 18.7–340.6 | 1.7 · 1.7 | 1.7 · 1.7 |
| crouch-inspect | 98.2 · 68.8 | 36.9 · 25.9 | **1.7 · 1.7** |
| kneel | 217.6 · 272.0 | 81.8 · 102.3 | **1.7 · 1.7** |

The 9.1 mm of the walk is the last frames of a stance in which the leg runs out of reach and the heel rises (the
ankle lifts from 89 to 116 mm): a heel-rise / toe pivot would remove it. Models 1 and 2 are unchanged to the tenth
of a millimetre (the controller's locomotion layer was refactored into `gaitAt` without changing a value).

**Frames inspected.** Side views of kneel (t = 0.3, 0.5, 0.7, 2.0 s), crouch (0.5, 2.0 s) and walk (0.5, 0.8, 1.2,
2.2, 2.6 s) in models 1 and 3: the kneel's back foot stays put and the knee reaches the floor, the front foot steps;
the walk's last frame of stepping shows the settle step; poses are otherwise the same.

## Part 3 evaluation: models 1, 2 and 3 (2026-12-06)

`npx tsx src/cli/foot-contact.ts [--json out.json]` now runs 28 cases (operator, draft quality, 30 fps) in all three
models and reports, besides the drift, the height and stability of each foot during its expected contact
(`measureFootContact` in `src/engines/character/foot-contact.ts`):

| Metric | Meaning |
|---|---|
| drift | largest horizontal distance of the ankle from where the contact began (slide) |
| jitter | RMS of the per-frame horizontal ankle step during contact (stability) |
| bob | largest range of ankle height within one contact (a planted foot pumping up and down) |
| pen | how far the ankle or toe joint goes below its height in the standing pose of the same model |
| float | how far the ankle rises above its standing height |

New cases: walk on a raised floor (+0.4 m), diagonal walk (45°), long walk (3.2 m), walk with a bend, turn 90°,
turn on a raised floor, kneel at heading 90°, kneel and crouch on a raised floor, and three transitions
(walk → kneel, walk → turn, walk → press). Exit code 0: every gated foot is within 10 mm.

### Slide (largest drift during expected contact, mm, worse foot)

| Case | Model 1 | Model 2 | Model 3 |
|---|---|---|---|
| walk 1.6 m / raised floor / diagonal / 3.2 m | 157.2 | 157.2 | **9.1** |
| walk with a bend | 161.8 | 161.8 | **9.1** |
| turn in place 180° / 90° | 111.2 / 102.6 | 111.2 / 102.6 | **1.7 / 1.8** |
| lean, press, operate, examine, startle, recoil (all headings, raised floor) | 18.7–340.6 | 1.7 | 1.7 |
| crouch-inspect (also raised floor) | 98.2 | 36.9 | **1.7** |
| kneel (also heading 90°, raised floor) | 272.0 | 102.3 | **1.7** |
| walk → kneel | 272.8 | 157.2 | **9.1** |
| walk → turn | 157.2 | 157.2 | **9.1** |
| walk → press | 157.2 | 157.2 | **9.1** |

### Height and stability (mm, worse foot: pen / float / bob / jitter)

| Case | Model 1 | Model 2 | Model 3 |
|---|---|---|---|
| stand | 0 / 0 / 2.2 / 0 | 0 / 0 / 2.2 / 0 | 0 / 0 / 2.2 / 0 |
| walk 1.6 m | 18.8 / 23.8 / 24.3 / 13.0 | same as model 1 | 0 / 38.4 / 27.3 / **0.6** |
| turn 180° | 7.9 / 8.8 / 7.9 / 14.5 | same as model 1 | 6.1 / 11.0 / 7.6 / **0.2** |
| lean (full reach) | 1.7 / 8.5 / 9.6 / 4.6 | 0 / 4.4 / 5.5 / 0 | 0 / 4.1 / 5.2 / 0 |
| recoil | 108.7 / 0 / 105.7 / 13.1 | 0 / 0 / 2.2 / 0 | 0.3 / 0 / 2.2 / 0 |
| crouch-inspect | 109.8 / 0 / 108.9 / 12.8 | 55.8 / 0 / 41.0 / 6.0 | 147.3 / 24.3 / 145.2 / 0 |
| kneel | 167.0 / 0 / 102.6 / 35.3 | 74.2 / 0 / 38.6 / 16.7 | 167.0 / 63.7 / 127.8 / 0 |

Reading the height table:
- Walking and turning: model 3 removes the slide and nearly all the jitter (13 → 0.6 mm per frame). Its float of
  38 mm is the heel rising at the end of a locked stance (above); models 1–2 instead let the planted foot sink 19 mm.
- Kneel and crouch: "pen" and "bob" compare the joints with the *standing* heights, so they also count the foot
  rotating (onto the toes in the squat, onto its instep in the kneel). The same 167 mm appears in model 1, so this is
  the clip, not the contact model. Side views (kneel t = 1.2, 2.0 s, close-up of the feet) show the boot resting on
  the floor without visible penetration, but a joint measure cannot prove the mesh stays above the floor: see open
  items. Model 3 holds the clip's foot heights in the crouch (no horizontal correction pulls the feet up), which is
  why its crouch numbers are higher than model 2's.

### Fixed: model 3 walk → turn (regression found by the new cases)

The stance lock finds the start of the current stepping segment by bisection, which assumed one stepping segment
per shot. With a walk followed by a turn, the turn's lock was solved from the walk's start: the turning foot was
planted 0.68 m away and the leg kicked up (drift 677 / 698 mm). `steppingSegmentStart`
(`runtime/contact.ts` of the character engine, since removed by locomotion 2.0.0) now scans back on a global frame grid to the last non-stepping time and
bisects only inside that gap; results are cached per time. Now 9.1 / 1.7 mm. Gaps shorter than one frame still form
one segment (the clip cannot show them). Tests: `tests/foot-contact.test.ts` ("model 3: stepping segments").

![walk then turn, model 3 before (top) and after (bottom) the fix, t = 2.2, 2.6, 3.0, 3.6 s](foot-contact/model3-walk-turn-fix.jpg)

### Renderer compatibility

- **Three.js:** model 3 is implemented here (controller + IK).
- **Cycles via parity:** the shared pose draws whatever Three.js produces, so model 3 shows identically.
- **Cycles production acting:** until scene contract 2.0.0, `acting.py` and `locomotion.py` planned their own
  footsteps, with their own lock. Since 2.0.0 Cycles draws locomotion 2 only: the shared contact-space plan, with
  both legs solved onto it by `legs.py` and the drawn feet measured against the P0 limits on every frame
  ([engines/cycles.md](engines/cycles.md#locomotion)); a production pinned to legacy locomotion (models 1–3) stays on
  Three.js.

### Recommendation (for the owner's decision)

Model 3 is measurably better than models 1 and 2 on every slide and stability case: walk, turn, kneel, crouch,
transitions, headings and raised floors. Its costs:
- kneels move the body (root motion, about 0.27 m), which changes staging;
- the walk leaves 9 mm in the last frames of a stance;
- kneel and crouch foot heights are the clip's.

Recommendation: keep it opt-in. Offer it to new productions as the preferred setting once the floor check below
exists. Do not enable it in ARCHIVE 001–003 (§12): it would change their delivered motion and kneel framing. The
choice is the owner's; nothing changes until a spec sets `animation.contact: 3`.

## Open items

- **Walk heel rise:** see above.
- **Kneel/crouch foot height:** measure the lowest boot vertex against the floor (not the joints), and add a floor
  clamp to the foot IK if the mesh goes below it. Not done in Part 3.
- **Model 3 changes staging of kneels** (root motion): a production that turns it on should check kneel framing.
- Models 1 and 2 keep their walking (157 mm), turning (111 mm) and kneel/crouch slides: they are the legacy
  behaviour of every existing film; model 3 is the fix, opt-in.
- **Cycles' own acting** no longer has its own foot lock: since scene contract 2.0.0 it draws the shared locomotion
  plan and measures its drawn feet itself (`report.footContact`, [engines/cycles.md](engines/cycles.md#locomotion)).
  Through the parity shared pose, Cycles draws whatever Three.js produces.

## Status after Part 4

Contact model 3 (`animation.contact: 3`) is written into every new production by `fae new` since 2026-12-06
(internal Stage 1 decision D1, global stage 1; option B). The boot-vertex floor check is still open, so a new
production should check its kneel framing. ARCHIVE 001–003 keep their contact model. Decision:
[STAGE1_DECISIONS.md §D1](engine-evaluation/STAGE1_DECISIONS.md#d1-new-production-defaults).

## Physics foot anchoring (separate)

Stage III Part II (global stage 4) added foot anchoring to the physics engine: ground joints that hold the planted feet
of a simulated ragdoll ([physics/FOOT_ANCHORING.md](physics/FOOT_ANCHORING.md)). It is opt-in, shares no code with the
contact models above and changes no rendered frame: nothing in this document depends on it.
