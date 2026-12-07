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
- `storyboard.json`: per frame the props, render time, two SHA-256 of the Cycles frame (the file, and its decoded
  pixels), and IoU and colour difference against Three.js.

## Repeatability

`--repeat-of=<dir>` compares every Cycles frame with an earlier run's:

- **identical pixels**: the same decoded picture (pixel SHA-256), the reproducibility claim; of these, **identical
  bytes** when the files match too;
- otherwise **differing**, with the maximum and mean absolute pixel difference.

The same dressed character, the same request and a fixed seed are expected to give identical pixels on the same
machine (Cycles on CPU, fixed seed, denoised). This is checked, not assumed: see Results. A different CPU, thread
count or Blender build may change the noise pattern; that is not covered by one machine's repeat.

## Results

Run on 2026-12-07: e2e-01 dressed by appearance 0.4.1 (fingerprint `03974a1804838191`, identity `fdc971bc864c4eed`),
432 × 768, 32 samples, Blender 5.0.1, Three.js 0.187.0, 4 vCPU. Cycles took 68.3 s for the six frames (6.6–13.7 s
each) and Three.js 40.6 s.

| Frame | Pose, framing, lens | Props | mean abs Δ (8-bit) | luminance Three.js / Cycles |
| --- | --- | --- | --- | --- |
| F01 | present, full, 35 mm | — | 6.14 | 0.959 |
| F02 | walk, medium, 50 mm | — | 5.92 | 0.988 |
| F03 | sit, full, 35 mm | seat top 0.43 m, desk top 0.79 m | 7.32 | 1.017 |
| F04 | reach, full, 35 mm | wall panel 4 cm beyond the fingertips | 7.56 | 0.978 |
| F05 | present, close, 85 mm | — | 3.07 | 0.999 |
| F06 | walk, full, from behind, 35 mm | — | 3.20 | 0.980 |

The frames are opaque in both renderers (the world colour fills the background), so the silhouette IoU is 1 by
construction. The colour difference over the whole frame is the measure.

Sheet: [storyboard-test.jpg](storyboard-test.jpg), the Cycles row over the Three.js row.

**Repeatability.** A second run from the same request gave the same pixels in all six Cycles frames (pixel SHA-256
equal). The PNG files still differ in bytes: Cycles writes its render times into text chunks, even with the stamp
metadata off. The image data chunks were byte-identical (checked on F01).

**Fixed in the test itself on the way.** The first run had three faults, all visible on its sheet:

- the Three.js frames had a black background where Cycles showed the world colour (the view stage drew a
  transparent background; `ViewSpec.background: 'world'` added);
- the medium framing was centred on spine03 and cut the head off (now from the crown down, centred on the chest);
- F04's medium framing left out the reaching hand and the panel, so the beat did not read (now a full shot).

Its repeat also reported identical pictures as "differing" because it compared file hashes; repeats are now judged
by decoded pixels (`classifyRepeat`, tested).

**Reading the frames.**

- **Defect, F01:** the fingers of both hands go into the trouser legs. F01 is P0, the measurement pose, with the arms
  straight down; the jeans are not pushed aside by the hands. It is measured (668 skin vertices inside the garment in
  P0) and classified as unacceptable penetration in [VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md). It was not
  hidden by changing F01's pose. No penetration is visible in the other five frames at this size.
- The character reads the same in both renderers: hair, skin, garment colours and the graphic on the shirt.
- The sit and the reach read as staged: the body sits on the seat with no gap, and the fingertips stop at the panel.
- The glossy epoxy floor clips to white under the sun in F06 (Standard view transform, no tone mapping). That is the
  test light, not the character. A production frame would use a light rig and a grade.
- Three.js draws card hair with hard edges (alpha-tested): at the hairline of the close-up (F05) single cards show
  as lighter flecks. Known and listed in [THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md).
- Nothing moves: these are posed stills. The walk is one pose of the cycle; animation is Stage 3.
