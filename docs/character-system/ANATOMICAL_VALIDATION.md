# Anatomical validation: gates C1, C4 and C10

Two of the Character Visual Acceptance Gate's criteria ([VISUAL_QUALITY.md](VISUAL_QUALITY.md)) are measured on
generated geometry in Part II:
- **C1:** overall human proportions;
- **C4:** mesh integrity;
- **C10:** pose compatibility, measured since generator 1.2.0 (DEFORMATION.md).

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

## C4: mesh integrity (`c4Checks`, 8 checks + one per head proxy)

See [GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md) for the checks, the reference body and why C4 is measured
in the bind pose. The P0 numbers are kept as a diagnostic.

Since 1.2.0, the following changed:

- **Self-intersections are judged by name.** C4 counts the pairs the generated body has and its reference does not
  (`selfIntersections.new === 0`), so a pair that moves elsewhere is no longer hidden by an equal total.
- **Each head proxy is checked against the skin** (`proxy.<name>.skinIntersections.new === 0`, against the same fit
  on the reference).
- **The surface targets are checked before the reference is built.** Lips pressed into each other are separated and
  reported as a warning (HEAD_AND_FACE_GENERATION.md).

## C10: pose compatibility (`c10Checks`, 4 checks × 6 poses)

Folded faces, new self-intersections and edge extremes in P0, stand, walk, sit, reach and overhead. Each pose is
judged against the unproportioned reference with the same skin (edge tolerance ±15 %). See
[DEFORMATION.md](DEFORMATION.md). `character generate` exits non-zero on a C10 failure. A production refuses a C1 or
C4 failure only, because C10 is relative to a base asset that fails these poses on its own.

## Results

Six benchmark bodies and three control bodies, generator `mh-skeletal@1.2.0`, Blender 5.0.1, 2026-12-06:

- **C1:** all nine pass.
- **C4:** seven pass. Two fail:
  - **bench-04** (heavy, age 55): four seat edges of 1.2–3.5 mm are compressed to 0.43–0.56 of their reference
    length (limit 0.6).
  - **bench-06** (tall lean, age 63): 28 neck edges are stretched from ~9 mm to ~16 mm, up to 1.75 (limit 1.6), and
    the teeth gain 3 pairs against the skin.

  Both came with the age targets that 1.2.0 applies. Without age, bench-04 passes and bench-06 keeps 1 eye pair.
  The limits were not changed (DEFORMATION.md, PART2_KNOWN_LIMITATIONS.md).
- **`ctrl-face-broad-strong`** now passes C4: the lip pairs that failed it in 1.1.1 are separated.
- **C10:** one body passes (ctrl-face-long-narrow) and eight fail, all relative to the base asset. Details in
  DEFORMATION.md.
- Every repeat build (a second process) has the identical geometry hash.

Per-body numbers: [BENCHMARK_BODIES.md](BENCHMARK_BODIES.md).

## Tests

- `tests/body-generation.test.ts`:
  - the foundation 1.1.0 calibration;
  - ±2.5 SD plausibility on every axis at both forms and frames;
  - the interpreter;
  - request hashing (anatomy only) and asymmetry determinism;
  - the macro grid;
  - `judge` passing an exact body, failing a 3 % segment error by name, and failing C4 on added intersections,
    flipped faces and stretch;
  - C4 judging new pairs by name and the proxies;
  - the age blend (young/old weights, empty base targets skipped).
- `tests/character-system.test.ts`: the gate with and without generated verdicts.

## What C1 and C4 do not cover

- **Appearance:** whether a body looks good, believable or attractive. That is a human review.
- **Medical or biological claims:** none are made. The ranges catch impossible geometry. They do not grade bodies.
- **Absolute pose quality:** C10 is relative. It shows a generated body does not deform worse than the base asset,
  not that the base asset deforms well (fingers, sit, overhead; DEFORMATION.md).
- **Faces:** close-up quality (C11) is reviewable now; the human verdict (C15) is the owner's and is open; see [HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md).
