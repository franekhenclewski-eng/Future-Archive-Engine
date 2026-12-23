# Tablet grip — the shared interaction contract

Part 1 found that the two renderers interpret "holding a tablet" differently (doc 09 §9.2.7): Three.js holds it flat
on the left palm in front of the body (reading), Cycles pinches its top edge and carries it at the side. Choosing one
for a film is a creative decision, so Part 2 makes the grip **explicit and selectable** instead of picking one.

## The contract (`src/engines/character/interaction.ts`)

| | `read` | `carry` |
|---|---|---|
| hand | left (the right hand stays free for press, point, type) | left |
| object placement | palm support: fingers 2–5 and the palm under the back face, thumb free | edge pinch: fingers 2–5 on the back face, the top edge in the crease of the knuckles, the thumb over the edge on the front face |
| board orientation | screen up, top edge away from the body | upright beside the thigh, screen towards the body |
| arm | upper arm slightly forward, elbow 65–90°, wrist supinated (palm up) | hanging, slightly out, elbow 10–20°, wrist neutral, palm towards the thigh |
| walking | the arm keeps its posture (no swing) | the arm swings at 0.3 of the free arm |
| version | 1.0.0 | 1.0.0 |

A spec selects it per character and shot:

```json
{ "cast": "operator", "holding": "tablet", "grip": "carry", "at": "console", "actions": [] }
```

- `grip` is optional with no default. Without it each renderer keeps its legacy grip
  (`LEGACY_TABLET_GRIP` = Three.js `read`, Cycles `carry`), so ARCHIVE 001–003 render exactly as before: their specs
  do not set it, their `scriptHash` is unchanged, and their interpretation is not changed.
- The validator refuses `grip` on a character that holds no tablet or clipboard.
- The scene contract (1.3.0) carries `grip` to the Cycles adapter only when the spec sets it.

## Implementations

**Three.js** (`character/runtime/character.ts`, `buildHeld` and the held-prop layer):
- `read` (legacy): the board group sits on the palm; reading posture shoulder/elbow/wrist; hand pose `GRIPS.flat`.
- `carry` (new): the board hangs below the hand with its top edge at the middle of the fingers (`GRIPS.edge`), the arm
  hangs (elbow 0.22 rad) and the walk keeps its own reduced swing.

**Cycles**:
- `carry` (legacy): `acting.py` `hold_tablet`, a grip-first pinch solver on the drawn hand, solved in the hanging arm: the
  wrist stays neutral, each finger turns at its base until it hangs straight down and then on until its drawn surface
  touches the back face, the top edge lies just below the knuckles and clear of the palm, and the thumb bends over it onto
  the front face (Part VI). While the character stands, the carrying arm keeps that hang (`hang_arm`), so the breath and
  the idle's elbow do not swing the board.
- `read` (new): `grip.py` `read_tablet` (kept out of `acting.py`, an identity-model source, so adding it does not
  rebuild the identity models; `tests/interaction.test.ts`) solves the arm once with the analytic two-bone IK
  (`pose.two_bone`) to a wrist point in front of the shoulder, twists the forearm until the palm faces up (measured
  palmar direction, not a bone axis), lowers the board onto the drawn palm, turns each finger up to its first contact
  and the thumb down until it is 5 mm clear (Part VI). The arm and hand rotations are re-applied every frame
  (`apply_grip`), also during walks. Gaps per finger, palm and thumb, and how far the palm faces up (`palmUp`), are
  printed (`FAE_GRIP … read …`) and stored in the shot report.

## Reference scenes

`testbeds/testbed-tablet-grip` (operator, lab set): S01 legacy (no grip), S02 `read`, S03 `carry`, S04 `carry`
while walking. Rendered in both renderers, see the results below.

## Results (preview, both renderers)

Run `output/testbed-tablet-grip/lookref/20261206-063214` (`npx tsx src/cli/lookref.ts testbed-tablet-grip preview
--no-legacy --no-history`); sheet: [tablet-grip.jpg](reference-scenes/tablet-grip.jpg) (pairs Three.js | Cycles, S01–S04).

| Shot | Three.js | Cycles | Cycles contact (gap pad → board, mm) |
|---|---|---|---|
| S01 legacy (no `grip`) | `read` (unchanged) | `carry` (unchanged) | index 0, middle 5.0, ring 7.6, little 0.5 |
| S02 `read` | board on the palm in front of the body | board flat on the palm, screen up | index 0, middle 2.4, ring 0, little 18.6, palm 13.6; palm faces up 0.976 |
| S03 `carry` | board hanging beside the thigh | the pinch at the side | as S01 |
| S04 `carry`, walking | carried at the side, reduced swing | carried at the side | as S01 |

- Both renderers now show the same interpretation whenever the spec names a grip; without it each keeps its legacy
  grip (S01), so ARCHIVE 001–003 are unchanged.
- The first Blender run of `read` found two defects, both fixed and covered: a bone that does not exist in the
  MakeHuman rig (`metacarpal5`, test: every bone `grip.py` addresses exists), and the board resting on the index
  finger alone with the other fingers 49–91 mm below it. The fingers now lift at their base joint until they touch the
  board (`_lift_finger`). Fitting the board to a least-squares plane through the pads was tried first and rejected:
  it stood the board up 80° from the palm.
- Remaining at the time: the little finger stays 18.6 mm under the board and the palm 13.6 mm (the board rests on the
  finger pads; fixed in [Part VI](#part-vi-the-cycles-grips-on-the-drawn-hand)); in Three.js the reading board is seen nearly edge-on at this camera height, so it reads less clearly than in
  Cycles. The Three.js `carry` thumb stays beside the board rather than over its front face.

## Part 3: fitted Three.js grips (contact, thumb wrap, palm, wrist)

When the spec names a `grip`, the Three.js runtime now fits the hand to the board once, when the character is built
(`src/engines/character/runtime/grip-fit.ts`). It fits against the hand that is actually drawn: the procedural capsule
hand, or the cinematic identity model's skinned hand. For the skinned hand it uses the vertices as Three.js skins them,
selected by their strongest bone: MakeHuman `finger1` (thumb), `finger2–5` (index to little), `metacarpal1–4` (palm).
The board is rigid to the hand, so the fit holds for every frame that shows the grip pose (including walks). The legacy
grip (no `grip` in the spec) is not fitted and draws exactly as before: ARCHIVE 001–003 are unchanged. No default grip
is chosen.

| Grip | Fit |
|---|---|
| `read` | The board is lowered along its normal onto the palm. Each finger is swept upwards from extended at its base joint and stops where its surface first touches the back face. The thumb moves the least it must (coordinate descent over its five angles) to stay 5 mm clear of the board, as the contract keeps it free. |
| `carry` | The board's back face is brought against the fingers, and each finger flexes at its base until it touches. The thumb (five angles) is searched until its distal pad rests on the front face, inside the board's outline, with no part of the thumb inside the board: the thumb wraps over the top edge. |

The fit costs 430–570 surface evaluations, well under a second per character at build time.

### Measurement in Three.js

`npx tsx src/cli/grip.ts [--json out.json] [--no-model]` measures testbed-tablet-grip S01–S04 per frame (runtime
`FAE.grip`) for the procedural hand and for the identity model. Per digit it reports:
- the gap to the board and the penetration into it, measured with a signed distance to the board box over the drawn
  surface points (`src/engines/character/grip-measure.ts`, unit-tested);
- the nearest board face.

It also reports the elbow flexion and the screen orientation (screen·up, screen·inward). Exit 1 if a fitted grip
breaks the contract, with a tolerance of 3 mm:
- fingers 2–5 not touching;
- any penetration;
- in `read`, a thumb touching the board;
- in `carry`, a thumb not on the front face.

The legacy grip is measured but not gated.

Middle frame, gap / penetration in mm (run 2026-12-06, exit 0):

| Shot | Hand drawn | Thumb | Index | Middle | Ring | Little | Palm | Elbow | Screen |
|---|---|---|---|---|---|---|---|---|---|
| S01 legacy `read` | procedural | 0 / **5.9** | 0.9 / 0 | 0 / **5.3** | 0 / **5.9** | 2.0 / 0 | 12.9 / 0 | 71.6° | ·up 0.92 |
| S02 fitted `read` | procedural | 5.8 / 0 (free) | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | **0 / 0** | 71.6° | ·up 0.92 |
| S03, S04 fitted `carry` | procedural | 0 / 0 **front** | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 27.9 / 0 | 12.6° | ·inward 0.94–0.95 |
| S01 legacy `read` | identity model | 0 / 1.4 | 0 / **4.7** | 0 / **6.0** | 0 / **6.0** | 0 / 0.2 | 12.4 / 0 | 71.6° | ·up 0.92 |
| S02 fitted `read` | identity model | 5.0 / 0 (free) | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 4.5 / 0 | 71.6° | ·up 0.92 |
| S03, S04 fitted `carry` | identity model | 0 / 0 **front** | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 25.1 / 0 | 12.6° | ·inward 0.91–0.92 |

- In the legacy Three.js grip the fingers go up to 6 mm into the board and the palm stays 12–13 mm below it. The
  fitted grips touch with every finger and nothing penetrates, across all sampled frames of the walk (S04) too.
- The `carry` thumb now lies on the front face. Part 2's open item, "the thumb stays beside the board", is fixed. In
  `carry` the palm is 25–28 mm from the board: the board hangs below the knuckles and is held by the fingers and the
  thumb, as the contract describes.
- Wrist and arm meet the contract in both grips: `read` has its elbow at 71.6° (contract 65–90°) and the screen up
  (0.92); `carry` has its elbow at 12.6° (10–20°) and the screen towards the body (0.91–0.95).

### Both renderers

Run `output/testbed-tablet-grip/lookref/20261206-075238`; sheet: [tablet-grip-p3.jpg](reference-scenes/tablet-grip-p3.jpg)
(pairs Three.js | Cycles, S01–S04). Close-ups, legacy | fitted `read` (edge-on) and fitted `carry` (from below),
procedural hand above, identity model below: [tablet-grip-fit.jpg](reference-scenes/tablet-grip-fit.jpg).

| | Three.js (fitted, identity model) | Cycles (`grip.py`, `acting.py`) |
|---|---|---|
| `read` fingers | all touch (0 mm), no penetration | index 0, middle 2.4, ring 0, little 18.6 mm |
| `read` palm | 4.5 mm | 13.6 mm |
| `read` thumb | free (5.0 mm) | free |
| `carry` fingers | all touch | index 0, middle 5.0, ring 7.6, little 0.5 mm |
| `carry` thumb | on the front face, 0 mm | over the edge, 0 mm to its goal, 0 inside |

The two renderers measure differently: Three.js uses the signed distance of skinned vertices to the board, while
Blender measures the gaps from finger pads. They agree on what the contract asks. The Three.js fit is now the tighter
of the two. The Cycles adapter was not changed in Part 3; its gaps were closed in Part VI (below).

### Open items

- Which grip a production uses remains a creative decision (owner).

## Part VI: the Cycles grips on the drawn hand

Measured on the glove the character wears (each vertex with its strongest bone) instead of the finger bones, both Cycles
grips were worse than their recorded gaps: the carried board leaned 41° in the standing idle (38 to 43° in a walk), and
the board that is read from cut 4.8 mm into the palm and 5.4 mm into the thumb with the little finger 24.9 mm below it.
Three causes:

1. **The fingers bent sideways.** `mh.py` rolls every finger bone so that its Z axis is the normal of the plane it bends
   in; the grips turned the fingers about X, which swings them towards the thumb. The palm's normal was measured with the
   same turn, so the board lay against the thumb's edge of the hand. `FINGER_BEND` (`pose.py`) is now the one axis of
   both grips and of every other hand.
2. **The carried board followed the slant of the fingers.** It now hangs plumb. The first repair turned the wrist to it, by 42
   to 45°, which the contract does not allow (`wrist: 'neutral'`), and left the board up to 5.0 mm inside the glove, because it
   was fitted to the bones. Now the wrist stays as the arm hangs and the fingers turn at their base instead, fitted to the
   drawn glove.
3. **The board that is read from was placed on the finger pads.** It is now lowered onto the drawn palm (with its heel and
   the ball of the thumb), and the digits come to it, as in the Three.js fit.

| Cycles, drawn hand to board (mm; below 0: inside) | Before | Now | Contract |
|---|---|---|---|
| `read` index, middle, ring, little | 0.9, 5.0, 3.9, 24.9 | 0.3, 0.3, 0.3, 0.3 | 0 to 3 |
| `read` palm: the metacarpals; the heel of the hand | −4.8; — | 2.8; 0.0 | 0 to 3 |
| `read` thumb | −5.4 | 5.0 (free) | free |
| `carry` index, middle, ring, little | 0.3, −2.7, 1.2, −1.9 | 0.3, 0.3, 0.3, 0.0 | touch |
| `carry` palm; thumb on the front face | −3.0; −3.1 | 25.0; 0.3 | outside; touch |
| `carry` lean of the board, standing | 42.4° | 0.5° | under 5° |
| `carry` forearm to hand | up to 7.6° | up to 7.6° | neutral: under 15° |

Operator, `tests/blender/acting_selftest.py` (`carry_upright`, `read_contact`; both fail on the old code), run by
`tests/cycles-acting-blender.test.ts`. The fingers and the thumb of the researcher and the security officer close
to 0.3 mm in the same way, with the palm 20.9 and 25.6 mm clear. The limit of the wrist is the first class of
[RULA](https://doi.org/10.1016/0003-6870%2893%2990080-S) after a neutral one, a bend of up to 15°.

Rendered: `npx tsx src/cli/lookdev-cycles.ts testbed-tablet-grip preview S01:1 S02:1 S03:1` (Blender 5.0.1, 2026-12-23);
sheet: [tablet-grip-p6.jpg](reference-scenes/tablet-grip-p6.jpg) (`read` above, `carry` below; Cycles, its panels
brightened, beside the Three.js identity model).

- In a walk the carried board swings with the arm, by 3 to 13° from plumb (the arm swings at its reduced share, as the
  contract asks): the 5° are for the hanging arm.
- The arms hang wider than they did, by what the character wears
  ([character-visual/09 §9.8](character-visual/09-shared-identity-models.md)). The board that the researcher carries went 41
  to 45 mm into the thigh before; on all three identities it now hangs at least 68 mm clear of the body, and the arm 21 mm.
- The relaxed hand and the hands of `press` and `point` had the same fault as cause 1 and have the same axis now (§9.8
  as well).

## Status after Part 4

The grip stays a per-action spec choice (`grip: "read" | "carry"`). There is no default grip, because choosing one is a creative decision. Decision report: [PART4_DECISIONS.md §C](engine-evaluation/PART4_DECISIONS.md).
