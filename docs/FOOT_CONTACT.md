# Foot contact — measurement, contact model 2 and open items

Three.js characters slid their feet whenever a layer above the walk moved the pelvis or the hips. The first case
found was the reach lean: the left foot moved forward by 0.134 m at full lean (doc 09, hybrid testbed). This document
describes:

- how foot slide is measured;
- the general fix (contact model 2, opt-in per film);
- the regression cases and their numbers;
- what is still open.

## Measuring

```bash
npx tsx src/cli/foot-contact.ts [--json out.json]
```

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

The tool gates only cases that list planted feet. Contact model 2 must keep every such foot within **10 mm**
(`DRIFT_LIMIT`). Exit code 1 if it does not.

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

## Open items (not fixed by contact model 2)

- **Walking: 157 mm drift during the flat-foot phase.** The walk cycle's leg swing does not match the travel speed.
  Fixing this needs stride-matched phase or a foot lock across the stance phase, with a blended release; without the
  blend, the foot pops at toe-off.
- **Turning in place: 111 mm.** Stepping is the walk cycle driven by the heading, with no step targets.
- **Kneel and crouch-inspect transitions slide the feet.** Kneel moves 82–102 mm in model 2 (only partly pinned
  during the blend) and 218–272 mm in model 1. Neither clip has a lifted step; a proper fix is a stepping
  transition.
- **Cycles' own acting** (`acting.py`, `locomotion.py`) has its own foot lock (`test_walk_footlock_and_knees`) and is
  not measured by this tool. Through the parity shared pose, Cycles draws whatever Three.js produces.
