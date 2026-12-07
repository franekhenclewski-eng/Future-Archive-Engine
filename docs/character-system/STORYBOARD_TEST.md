# Storyboard dev test

Stage 2 Part IV. A controlled, storyboard-level test of one generated, dressed character in a plain set. It is
rendered in both renderers and repeated to check reproducibility.

It is a **development test**, not a film of the series:

- no narration, no music, no delivery;
- it does not touch ARCHIVE 001, 002 or 003;
- the validator refuses a storyboard whose character points at a production project.

Code:

- spec: `testbeds/testbed-character-storyboard/storyboard.json`;
- runner: `src/pipeline/storyboard-test.ts`;
- Blender: `src/engines/character/generation/blender/storyboard_frames.py`, staging props in
  `src/engines/character/generation/blender/staging.py`;
- CLI: `npx tsx src/cli/character.ts storyboard <file> [--out=<dir>] [--repeat-of=<dir>]`.

Tests: `tests/storyboard.test.ts`.

## The spec

A storyboard names:

- **The character.** An e2e run (`config/characters/e2e/runs/*.json`). The runner takes the dressed character that
  run produced (its `appearance.dir`), so the test uses the e2e's own appearance fingerprint and identity. Run the
  e2e first.
- **The set.** A floor and two walls, each a material preset from the look library.
- **The render.** A vertical 9:16 size and the Cycles sample count.
- **The frames.** Each frame has:
  - an id and a beat;
  - a pose: `stand`, `walk`, `sit`, `reach` and `overhead` are body_gen's C10 poses; `present` is P0;
  - staging props: `seat` (sit only), `desk` (sit or reach);
  - a framing: `full`, `medium` or `close`;
  - a camera: azimuth and elevation around the target, focal length in mm on a 36 mm sensor across the frame's
    height.

`storyboardIssues` refuses:

- duplicate frame ids;
- unknown presets;
- a seat outside the sit pose;
- a desk outside sit and reach;
- an ARCHIVE project as the character source.

## Staging props

The props are for the picture. They are not contact solves: the pose is never changed to meet them.

- **Seat.** A block under the back of the thighs. Its top is at the lowest point of the posed body there, so there
  is contact with no gap. It is no wider than the thighs, so it does not swallow the hands hanging beside them. The
  visual benchmark's sit posture uses the same seat; before Part IV it sat on nothing.
- **Desk (sit).** A slab 0.17 m above the thighs, in front of the knees, on a panel at its far edge.
- **Wall panel (reach).** 4 cm beyond the fingertips of the reaching right hand, centred on the hand.

## Per frame

1. Pose the rig.
2. Put the lowest point of the body on the floor.
3. Build the props.
4. Frame the camera:
   - close: head plus 6 % of stature, 26 % of stature tall;
   - medium: on `spine03`, 62 % of stature;
   - full: the bounding box, 1.12 × its height.
5. Render in Cycles: Standard view transform, fixed seed, denoised.
6. Export the posed scene as GLB, modifiers applied, no skin.
7. Draw the GLB in Three.js with the same camera (`ViewSpec.lens`) and light, materials converted by preset
   ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)).

Outputs in `output/<storyboard id>/`:

- `cycles/` and `three/` frames;
- `pair-<id>.png`: Cycles, Three.js, difference;
- `storyboard.jpg`: a contact sheet, the Cycles row over the Three.js row;
- `storyboard.json`: per frame the props, render time, the Cycles SHA-256, and IoU and colour difference against
  Three.js.

## Repeatability

`--repeat-of=<dir>` compares every Cycles frame with an earlier run's:

- byte-identical (same SHA-256); or
- the maximum and mean absolute pixel difference.

The same dressed character, the same request and a fixed seed should give identical frames on the same machine.
Cycles on CPU with denoising is deterministic per build and thread count.

## Results

Recorded after the Part IV runs; see the end of this file.
