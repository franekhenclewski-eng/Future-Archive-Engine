# Object interaction specification

Internal Stage 2 Part III (global stage 3). Code: `src/engines/character/system/grasp.ts` (types and engine) and
`src/engines/character/system/interaction-objects.ts` (reference objects). Experimental and opt-in: no production reads
an interaction object yet. The internal Stage 1 (global stages 1 and 2) prop library
([HAND_PROP_INTERACTION.md](HAND_PROP_INTERACTION.md), `props.ts`) and the tablet grip contract stay as they are; an
interaction object extends a prop of the same name (`prop: 'tablet@1.0.0'`) with what the grasp engine needs.

## An interaction object

| Field | Meaning |
|---|---|
| `id`, `version` | identity; a change of content must come with a new version (the grip registry detects content changes without one) |
| `shape` | collision shape in the object frame (metres): a prop primitive (`box`, `cylinder`, `sphere`, `capsule`) or a `compound` of parts, each placed by `at` |
| `mass`, `massSource` | kilograms, and where the number comes from: `design value` or `estimate` (never silent) |
| `affordances` | where and how the object may be taken (below) |
| `forbidden` | zones no digit may touch (a screen, a lens, a sensor window), each a box with a reason |
| `controls` | buttons, triggers: a point, the digit that operates it, the reach within which the digit tip must be |
| `intents` | what a character does with the object (`read`, `carry`, `present`, `aim`, `scan`, `lift`...): the affordances it may use, the number of hands (1, 2 or `auto`), an optional control and an optional `up` direction |

## Affordances (geometry and semantics)

An affordance is a place on the object plus the grasp strategies that may be used there:

- `frame.position`: the grasp centre on the surface (palm-side contact point for power grasps, the edge for pinches);
- `frame.palmNormal`: the direction the palm faces (into the object);
- `frame.fingerAxis`: the direction the fingers point (for a handle, across the bar);
- `aperture`: the object's thickness across the grasp (the span the hand must close over);
- `strategies`: an ordered preference list (`['cylindrical', 'wrap']`);
- `hands`: `either`, `L` or `R`. A side-specific affordance mirrors the grasp (a pistol grip's fingers wrap the other
  way for the left hand), so the two sides are two affordances.

Semantics enter through the intent: the tablet's `read` uses the back face with a flat support grasp and `up` = the
screen normal, `carry` uses the top edge with an edge pinch, and `present` uses both side edges with two hands. The
same geometry gives different grasps for different purposes.

## Reference objects

One per class the engine must handle. Dimensions are design values.

| Object | Class | Shape | Mass | Intents → affordance / strategies |
|---|---|---|---|---|
| tablet | flat device (internal Stage 1 regression case) | box 250 × 180 × 12 mm | 0.6 kg design | read → back-face/flat; carry → top-edge/edge-pinch; present (2 hands) → left-edge + right-edge/edge-pinch |
| flashlight | cylinder | Ø 42 mm × 290 mm | 0.35 kg design | aim → barrel/cylindrical, wrap |
| equipment-case | handled object | box + Ø 25 mm handle bar | 4 kg design | carry → handle/hook, handle |
| sample-vial | small precision object | Ø 21 mm × 100 mm | 0.03 kg design | inspect → body/precision |
| access-card | thin object | ID-1 card, 0.8 mm | 0.005 kg estimate | show → face-r/face-l (per hand)/lateral |
| supply-crate | heavy, two hands | box + two Ø 28 mm side bars | 14 kg design | lift (`auto`) → left-bar/right-bar/hook, handle |
| portable-analyser | two-handed device | box + two Ø 32 mm side handles | 2.8 kg design | operate (2 hands) → left-handle + right-handle/handle |
| trigger-scanner | object with a control | Ø 34 mm pistol grip + head | 0.45 kg design | scan (control: trigger, index, 25 mm) and hold → grip-r/grip-l/handle, wrap |
| rock-sample | irregular | three fused spheres | 0.35 kg estimate | hold → body/wrap |

Forbidden zones: the tablet's screen (12 mm bezel kept free), the flashlight's lens, the analyser's display, the
scanner's sensor window.

## Adding an object

1. Describe its shape in the object frame (compound for anything that is not one primitive).
2. Give mass with its source; an estimate must say so.
3. Add affordances with frames, aperture and strategies; add forbidden zones and controls.
4. Add intents. For two hands, list the affordances from the character's left to right (the left hand takes the
   earlier one, so the arms do not cross).
5. Run `npx tsx src/cli/character.ts grasp <object> <intent> [handLength]` for small, reference and large hands
   and read the rejected plans: a grasp the engine cannot make plausibly is reported, never forced.

## Limits

Static only: an object never moves, no friction or force is simulated, the arm and the wrist are not solved
(global stage 4 drives the arm to the returned hand placement). Shapes are primitives: a mesh object needs a compound
approximation. See [GRASP_ADAPTATION_ENGINE.md](GRASP_ADAPTATION_ENGINE.md) and [GRIP_VALIDATION.md](GRIP_VALIDATION.md).
