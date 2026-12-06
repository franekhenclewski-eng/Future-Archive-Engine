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
| arm | upper arm slightly forward, elbow 65–90°, wrist supinated (palm up) | hanging, slightly out, elbow 10–20°, palm towards the thigh |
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
- `carry` (legacy): `acting.py` `hold_tablet`, the grip-first pinch solver (pads fitted to the board, thumb CCD over the edge,
  measured gaps per finger).
- `read` (new): `grip.py` `read_tablet` (kept out of `acting.py`, an identity-model source, so adding it does not
  rebuild the identity models; `tests/interaction.test.ts`) solves the arm once with the analytic two-bone IK (`pose.two_bone`) to a wrist point in
  front of the shoulder, twists the forearm until the palm faces up (measured palmar direction, not a bone axis),
  lays the fingers nearly flat and fits the board to the highest pad or palm point from above. The arm and hand
  rotations are re-applied every frame (`apply_grip`), also during walks (`Gait.prop_pose`). Gaps per finger and the
  palm, and how far the palm faces up (`palmUp`), are printed (`FAE_GRIP … read …`) and stored in the shot report.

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
- Remaining: the little finger stays 18.6 mm under the board and the palm 13.6 mm (the board rests on the finger
  pads); in Three.js the reading board is seen nearly edge-on at this camera height, so it reads less clearly than in
  Cycles. The Three.js `carry` thumb stays beside the board rather than over its front face.
