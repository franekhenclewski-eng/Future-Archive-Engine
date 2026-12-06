# Hands and feet (§8)

Hands and feet are generated with the body: the base mesh's five-finger hands and bare feet, sized by the skeletal
solve and shaped by finger targets. They are measured on the built geometry and judged in C1 (hand and foot length). The rest of C8 (finger joint ranges, foot contact on a generated body) is not measured yet.

## Controls

| Control | Effect | Unit | Where |
|---|---|---|---|
| `body.variation.handSize` | hand segment length (wrist → middle fingertip), solved on the skeleton | SD, CV 4 % | `proportions` → `segments.hand` |
| `body.variation.footSize` | foot length (skin), solved on the skeleton | SD, CV 4 % | `proportions` → `segments.foot` |
| `body.variation.fingerLength` (1.1.0) | finger length relative to the palm | SD → `l-/r-hand-fingers-length` target | `surfaceTargets` |
| `body.variation.fingerThickness` (1.1.0) | finger thickness | SD → `l-/r-hand-fingers-diameter` target | `surfaceTargets` |
| `body.asymmetry` | per-side hand and foot length factors: a left–right difference of up to 1 % at amount 1 | seeded | `asymmetryFactors` |

Stature scales everything. `handSize` and `footSize` are anthropometric (they change the C1 targets); the finger
controls are surface shape (they do not, so the hand length target ignores them and the solve keeps the hand length
while the fingers lengthen relative to the palm).

## Measurements (`measure_body`, per side, in P0)

| Measure | Definition | Judged |
|---|---|---|
| hand length | straight line from the wrist (tail of `lowerarm02`) to the tail of `finger3-3` (joint centres) | C1, ±2 % |
| hand mesh length | vertical extent of the skin bound to the wrist subtree, in the hanging pose | recorded |
| palm width | distance between the index and little-finger knuckle joints (`finger2-1`, `finger5-1` heads) | recorded |
| finger lengths | per finger, straight line from the first bone's head to the last bone's tail (a chord, not the curled arc) | recorded |
| foot length | extent of the foot skin along the walking direction (includes the toes' current curl) | C1, ±3 % |
| foot width | extent of the foot skin across the walking direction | recorded |

Palm width and finger lengths are joint-centre measures, so they are smaller than the skin measures a tape would give.

## Results

Left side, metres. Target = the request's per-side target (C1).

| Body | Stature | Hand length (target) | Hand mesh length | Palm width | Middle finger | Thumb | Foot length (target) | Foot width |
|---|---|---|---|---|---|---|---|---|
| bench-02 (handSize −1, footSize −1, fingerLength +0.5) | 1.55 | 0.1550 (0.1550) | 0.155 | 0.051 | 0.076 | 0.080 | 0.2202 (0.2202) | 0.093 |
| bench-03 (base) | 1.70 | 0.1904 (0.1904) | 0.190 | 0.066 | 0.089 | 0.095 | 0.2550 (0.2550) | 0.099 |
| ctrl-hands-feet-large (handSize +2, footSize +2, fingerLength +2, fingerThickness +1.5) | 1.70 | 0.2056 (0.2056) | 0.207 | 0.061 | 0.111 | 0.113 | 0.2754 (0.2754) | 0.107 |
| bench-06 (handSize +1.5, fingerLength +1.5, asymmetry 0.7) | 1.95 | 0.2475 (0.2475) | 0.248 | 0.078 | 0.127 | 0.132 | 0.2962 (0.2962) | 0.110 |

Reading it:
- **handSize and footSize** move the length targets by 4 % per SD, and the built lengths meet them: +2 SD gives
  +8.0 % hand length and +8.0 % foot length against bench-03 (foot width +8.1 %).
- **fingerLength** changes proportion, not length: in the control body the middle finger is 25 % longer but the
  hand is only 8 % longer (handSize alone). Because the solve holds the wrist-to-fingertip length at its target,
  the palm gets smaller: its width falls 7 % (0.066 → 0.061). A long-fingered hand is a narrower-palmed hand at the
  same hand length. This is the intended behaviour of the controls, and it is now documented, not hidden.
- **Asymmetry** (bench-06): right hand 0.2477 against left 0.2475, right foot 0.2966 against left 0.2962; both meet
  their own per-side targets.

All four bodies pass C1 and C4.

![Hands and feet of bench-02, bench-03, the hands-and-feet control body and bench-06 (back of the left hand; left foot from the side and from below), same scale](benchmark/controls-hands-feet.jpg)

The close-ups are rendered from each body's GLB by `scripts/character-closeups.py` (orthographic, 0.32 m frame for
the hand and 0.36 m for the foot, Cycles 24 samples), so sizes compare directly. The hands are in the bind pose (an
A-pose with the palms towards the body), so the hand is seen at an angle.

## Limitations

- **Hand pose.** The hands are measured hanging, with the base rig's rest curl. There is no grip or gesture
  library for generated bodies yet; the runtime's grip contract (tablet read and carry) is for the legacy casts.
- **No nails, creases or knuckle detail** beyond the base mesh. No skin shading.
- **Feet are bare.** fae-anthro 1.1.0 is a barefoot foundation; shoes are wardrobe and change no anatomy hash
  ([ANATOMICAL_FOUNDATION.md](ANATOMICAL_FOUNDATION.md)).
- **Finger and toe deformation** under bending is not measured (part of C8 hands and feet, and C10 poses).
- **Finger ratios** follow the base mesh. Only the overall finger length and thickness are controlled; there is
  no per-finger control.
