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

Contact model 2 (`src/engines/character/runtime/contact.ts`) works in four steps:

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

## Open items

- **Walk heel rise:** see above.
- **Model 3 changes staging of kneels** (root motion): a production that turns it on should check kneel framing.
- Models 1 and 2 keep their walking (157 mm), turning (111 mm) and kneel/crouch slides: they are the legacy
  behaviour of every existing film; model 3 is the fix, opt-in.
- **Cycles' own acting** (`acting.py`, `locomotion.py`) has its own foot lock (`test_walk_footlock_and_knees`) and is
  not measured by this tool. Through the parity shared pose, Cycles draws whatever Three.js produces.
