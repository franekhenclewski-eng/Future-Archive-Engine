# Hand-prop interaction

Code: `src/engines/character/system/props.ts`. Existing implementations it builds on:
`src/engines/character/interaction.ts` (tablet grip contract), `src/engines/character/runtime/grip-fit.ts` (finger fit),
`src/engines/character/grip-measure.ts` (contact measurement), `src/engines/character/runtime/hand.ts` (hand rig and
presets), `src/engines/cycles/blender/grip.py`.

## 1. What exists and its limits

- **Six props**, built in one `switch` in the runtime (`buildHeld`). The geometry, mount transform, hand (left or
  right) and hand pose preset are all fixed per prop. The spec's `holding` is a closed enum.
- **The tablet and clipboard** have a renderer-neutral contract with two grips:
  - `read`: palm support, left hand;
  - `carry`: edge pinch, left hand.

  Fingers are fitted to the board by sweeping each finger to contact. The thumb is searched for a front-face rest.
  Per-digit gap and penetration are measured every frame against the board's box.
- **Limits:**
  - no prop has data the system can reason about (size, mass, where to hold it);
  - no two-handed holds;
  - no adaptation to hand size;
  - the contact measurement knows only boxes;
  - a new prop needs runtime code in two backends.

## 2. The model

```
PropDefinition  id@version, category, shape (box / cylinder / sphere), mass (kg), sites[], holds[], legacy?
  GripSite      id, grasp, hand frame (position, palm normal, finger axis), aperture (m), hands (L/R/either),
                digit roles (contact / clear / free)
  HoldDefinition id, sites per hand (one or two), contract? (existing renderer implementation), build per backend
```

- **Grasp types:** power-cylindrical, palm-support, edge-pinch, precision-pinch, lateral-pinch, hook. This is a
  simplified grasp taxonomy, enough for what film characters hold.
- **Sites, not one grip per prop.** A tablet has a back face (palm support), a top edge (edge pinch) and two side
  edges. Holds choose sites per hand: `read`, `carry` and two-handed `present`.
- **The tablet grips are reused, not redefined.** The board holds `read` and `carry` are derived from `TABLET_GRIPS`.
  They carry a `contract` reference to the implementation, and a test checks they agree: same grasp, same hand, same
  version.
- **Mass and two hands.** A two-handed hold shares the load. The limits per grasp are working values for believable
  sustained holding on screen, not ergonomic standards. They live in one table, `GRASP_LIMITS`, with the reason for
  each.
- **Hand size.** Every check scales with the character's own hand length, taken from the proportions. The same
  object can be feasible for one character and not for another.

## 3. Checks available now

| Function | What it checks |
|---|---|
| `holdIssues(prop, hold, handLength)` | sites exist; each hand may use its site; the aperture fits the grasp's span for this hand; mass per hand is within the grasp's limit (warning for one hand, error when even two hands are not enough) |
| `shapeSdf(p, shape)` | signed distance to any prop shape (box, cylinder, sphere) |
| `shapeContacts(points, shape)` | per digit: gap and penetration against any shape. On a box it equals the tablet measurement (tested) |
| `siteVerdict(site, contacts)` | `contact` digits touch, `clear` digits do not, nothing penetrates (thresholds 4 mm and 2 mm) |

Every library hold is feasible for 0.165–0.215 m hands, small to large adults (tested). Infeasible spans, wrong hands
and overloads are reported (tested).

## 4. Library 1.0.0

| Prop | Category | Shape | Mass | Holds | Built today |
|---|---|---|---|---|---|
| `tablet@1.0.0` | display device | box 250×180×12 mm | 0.6 kg | read, carry (tablet contract), present (two hands) | read, carry: both backends; present: none |
| `clipboard@1.0.0` | document | box 230×310×12 mm | 0.4 kg | read, carry, present | as tablet |
| `flashlight@1.0.0` | light | cylinder r 21 mm, 290 mm | 0.35 kg | aim (R, power) | Three.js |
| `sample-vial@1.0.0` | sample | cylinder r 10.5 mm, 100 mm | 0.03 kg | inspect (R, precision pinch) | Three.js |
| `scanner@1.0.0` | instrument | box 160×35×60 mm | 0.3 kg | scan (R, power) | Three.js |
| `wrench@1.0.0` | tool | box 220×12×22 mm | 0.25 kg | hold (R, power) | Three.js |
| `equipment-case@0.1.0` | container | box 450×320×140 mm | 4 kg | carry (hook) | designed only |
| `portable-analyser@0.1.0` | instrument | box 340×120×220 mm | 2.8 kg | operate (two hands, power) | designed only |

The dimensions of the six legacy props are those the runtime draws (`buildHeld`). The two `designed` props show what
the model covers beyond them; no renderer builds them, and they are labelled so.

## 5. How the runtime will use it (designed, not implemented)

1. A shot names a prop by `id@version` and a hold (an optional new field next to `holding`; `holding` keeps working).
2. The adapter builds the prop's geometry from a prop builder registered per backend (data-driven, replacing the
   `switch` for new props only).
3. The hand's grip frame is placed on the site's frame; the arm reaches it by IK (global stage 4).
4. The grip fit generalises `grip-fit.ts`: each finger sweeps until `shapeSdf` reports contact. That needs no new
   physics, only the shape's SDF.
5. `shapeContacts` + `siteVerdict` measure every frame, as the tablet grip is measured today. Floating objects,
   floating fingers and penetration become measured failures (gate C9).

Physical interaction, weight shifts while holding, hand-overs and animation belong to global stage 4.
