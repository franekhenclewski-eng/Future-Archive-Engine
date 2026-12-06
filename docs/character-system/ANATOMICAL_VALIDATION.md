# Anatomical validation: gates C1 and C4

Two of the Character Visual Acceptance Gate's criteria ([VISUAL_QUALITY.md](VISUAL_QUALITY.md)) are measured on
generated geometry in Part II:
- **C1:** overall human proportions;
- **C4:** mesh integrity.

`judge(request, result)` in `src/pipeline/body-generation.ts` computes both. The character gate
(`gate.ts`, `GateOptions.generated`) takes the verdicts: C1 fails if the spec's proportions fail **or** the built
geometry fails, and C4 comes only from a generated body.

Nothing here is a visual-quality verdict. A person must still review the views (C7, C11, C15 stay `needs-review`).

## C1: proportions on the built body (`c1Checks`, 40 checks)

| Group | Checks | Tolerance (`GEOMETRY_TOLERANCE`) |
|---|---|---|
| Heights | stature, eye height, shoulder height | ±5 mm |
| Segments per side | upper arm, forearm, hand, thigh, shin, shoulder half width, hip half width (joint centres) | ±2 % of the target |
| Feet per side | foot length (skin) | ±3 % |
| Plausibility of what was built | every ratio and index of the **measured** body against `plausibleFor(foundation)` | inside the adult range |

How the body is measured: in P0, grounded, with the same functions the foundation was calibrated with.
- Stature is the mesh height.
- Eye height is at the `eye.L` bone head.
- Joints are bone heads (shoulder `upperarm01`, elbow `lowerarm01`, wrist the `lowerarm02` tail, hip `upperleg01`,
  knee `lowerleg01`, ankle the `lowerleg02` tail).
- Hand length is the straight line from the wrist to the tail of the middle finger's last bone (`finger3-3`).
- Foot length is the extent of the foot skin along the walking direction.

Also recorded (not judged yet):
- chest, waist and hip girths (convex-hull perimeter of a horizontal section);
- head width, depth and height;
- palm width, finger lengths and hand mesh length;
- foot width;
- reach.

## C4: mesh integrity (`c4Checks`, 8 checks)

See [GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md) for the checks, the reference body and why C4 is measured
in the bind pose. The P0 numbers are kept as a diagnostic.

## Results

Six benchmark bodies and three control bodies, generator `mh-skeletal@1.1.1`, Blender 5.0.1:
- all nine pass C1;
- all six benchmark bodies and two of the three control bodies pass C4;
- **`ctrl-face-broad-strong` fails C4**: one self-intersecting triangle pair at the lips more than its reference
  ([HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md)). It is reported as a failure;
- every repeat build (a second process) has the identical geometry hash.

Per-body numbers: [BENCHMARK_BODIES.md](BENCHMARK_BODIES.md).

## Tests

- `tests/body-generation.test.ts`:
  - the foundation 1.1.0 calibration;
  - ±2.5 SD plausibility on every axis at both forms and frames;
  - the interpreter;
  - request hashing (anatomy only) and asymmetry determinism;
  - the macro grid;
  - `judge` passing an exact body, failing a 3 % segment error by name, and failing C4 on added intersections,
    flipped faces and stretch.
- `tests/character-system.test.ts`: the gate with and without generated verdicts.

## What C1 and C4 do not cover

- **Appearance:** whether a body looks good, believable or attractive. That is a human review.
- **Medical or biological claims:** none are made. The ranges catch impossible geometry. They do not grade bodies.
- **Deformation in poses:** C10 (pose compatibility), not measured yet. The P0 armpit artefact is a first finding for it.
- **Faces:** close-up quality (C11) needs eyes and brows first, then human review (C15); see [HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md).
