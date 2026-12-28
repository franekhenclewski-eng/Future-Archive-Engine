# Storyboard dev test

Internal Stage 2 Part IV (global stage 3). A controlled, storyboard-level test of one generated, dressed character in a
plain set. It is rendered in both renderers and repeated to check reproducibility.

It is a **development test**, not a film of the series:

- no narration, no music, no delivery;
- it does not touch ARCHIVE 001, 002 or 003;
- the validator refuses a storyboard whose character points at a production project.

Code:

- specs: `testbeds/testbed-character-storyboard/storyboard.json` (Part IV–V, e2e-01) and `storyboard-part5.json`
  (Part V final test, e2e-01-field);
- runner: `src/pipeline/storyboard-test.ts`;
- Blender: `src/engines/character/generation/blender/storyboard_frames.py`, staging props in
  `src/engines/character/generation/blender/staging.py`;
- CLI: `npx tsx src/cli/character.ts storyboard <file> [--out=<dir>] [--repeat-of=<dir>] [--e2e=<e2e-report.json>]`.
  `--e2e` names the e2e report when the run was written with `--out`; otherwise the report is read from
  `output/_characters/e2e/<run id>/`.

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
  - optionally a held object, `hold` (stand only, Part V): `tablet-carry` or `tablet-read`, through the existing
    tablet grip contract in the right hand;
  - a framing: `full`, `medium` or `close`. Part V adds two detail framings:
    - `clothing`: the left sleeve and shoulder seam, on the middle of the upper arm, a frame of a fifth of the
      stature;
    - `equipment`: the first worn equipment part (a belt radio preferred, never the helmet), framed on its posed
      bounds;
  - optionally a light (Part V): `studio`, the dressed-appearance comparison light and the default; `side`, a hard
    low key from the subject's right over a dark world; or `lowkey`, a high back-side key over a near-black world.
    Each is one sun and a uniform world, so Three.js draws the same light. A frame without a light renders exactly as
    before;
  - a camera: azimuth and elevation around the target, focal length in mm on a 36 mm sensor across the frame's
    height.

`storyboardIssues` refuses:

- duplicate frame ids;
- unknown presets;
- a seat outside the sit pose;
- a desk outside sit and reach;
- a held object outside the stand pose;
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
- Nothing moves: these are posed stills. The walk is one pose of the cycle; animation is global stage 4.

## Part V: object interaction (F07, F08)

Two frames were added. F01–F06 are unchanged, and P0 stays in F01, so its defect stays visible
([C5_P0_HAND_CONTACT.md](C5_P0_HAND_CONTACT.md)).

- **F07, carry** (`hold: tablet-carry`, full shot). The right arm takes the carrying-arm posture that locomotion uses
  for carry (`arms_down` out 0.15, elbow 14°, upper arm 3° forward). Then `acting.hold_tablet` pinches the top
  edge, unchanged.
- **F08, read** (`hold: tablet-read`, medium shot from the right). `grip.read_tablet` solves the arm once, and the
  board rests on the palm, screen up.

Both use the tablet grip contract exactly as productions do (`render_contract.py`). The board is parented to the
hand. Before the GLB export it is unparented in place, because the rig is not exported and the board would
otherwise land at its bone-local position. Each frame records the contract's own contact gaps and the board's
clearance to the body and clothes (the holding hand excluded):

| Frame | Contract contact (m) | Board to body and clothes |
| --- | --- | --- |
| F07 carry | fingers 0.0005, 0, 0.0003, 0.0107 (little finger); thumb −0.0122, 0.027 from its goal, no thumb joint inside the board | 32.3 mm, no board vertex inside |
| F08 read | fingers 0.0172, 0.0004, 0, 0; palm 0.0297; palm-up 0.985 | 66.5 mm, no board vertex inside |

Results (2026-12-07, same set-up as above): Cycles 78.5 s for eight frames, Three.js 48.7 s.

| Frame | mean abs Δ (8-bit) | luminance Three.js / Cycles |
| --- | --- | --- |
| F07 | 6.30 | 0.958 |
| F08 | 5.77 | 0.992 |

**Repeat.** Against the Part IV run, F01–F06 gave identical pixels (pixel SHA-256 equal). F07 and F08 are new.

**Found and fixed on the way.**

- **The board was missing from the Three.js frames.** It was exported at its bone-local position, because the rig
  is not exported. It is now unparented in place before the export.
- **Carry with the arm as `stand` leaves it brought the board against the thigh.** The board's lower corner
  disappeared behind the jeans. That first measurement still counted the holding hand: 2 board vertices 30.5 mm
  inside the character. The contract's carrying-arm posture (above) clears it: 32.3 mm with the hand excluded.
- **The board was drawn white in Three.js.** Its materials are procedural (`painted`, `emissive`) with no surface
  preset, so glTF carried no colour. Three.js now draws a material without a preset from its procedural material
  record (`fae_spec`): base colour × mean darkening, roughness, metalness, coat, emission
  (`appearance-materials.ts` `specMaterial`, tested in `tests/surfaces.test.ts`). The procedural wear is not drawn.
- **F08's first framing (from the left) cut the tablet off.** It is now shot from the right.

**Reading the frames.**

- **F07.** The tablet hangs beside the thigh, held at its top edge. The fingers are on the outer face. The thumb is
  behind the board and does not reach its goal on the front face (27 mm short). This is the contract's measured
  result on this generated hand, not a penetration.
- **F08.** The board lies on the fingers. The palm is 30 mm below it (the contract's measured gap: the fingers carry
  the board). The screen faces up and towards the character.
- **Not checked visually at this size:** contact of the individual finger pads.
- **Since Part VI of global stage 4** both grips close on the drawn hand and the carried board hangs plumb from a straight
  wrist ([TABLET_GRIP.md](../TABLET_GRIP.md#part-vi-the-cycles-grips-on-the-drawn-hand)), so a new run of F07 and F08
  looks different. The numbers above are those of this run.

## Final Part V

### Spec

[`storyboard-part5.json`](../../testbeds/testbed-character-storyboard/storyboard-part5.json), on e2e-01-field (the
run with equipment), with these settings:

- appearance fingerprint `57f02f70a935d65c`, identity `dc41fdc78a4ef259`;
- 432 × 768, 32 samples;
- Blender 5.0.1, Three.js 0.187.0, 4 vCPU.

The frames are development content: no ARCHIVE character, set or line.

Command:

```bash
npx tsx src/cli/character.ts storyboard testbeds/testbed-character-storyboard/storyboard-part5.json --out=output/storyboard-p5f --e2e=output/_characters/e2e-p5f/e2e-01-field/e2e-report.json
```

### Frames

| Frame | Pose, framing, lens | Light | Hold | mean abs Δ (8-bit) | luminance Three.js / Cycles | Cycles |
| --- | --- | --- | --- | --- | --- | --- |
| F01 | stand, full, 35 mm | studio | — | 6.22 | 0.960 | 7.2 s |
| F02 | stand, full, 35 mm | side | — | 14.42 | 0.804 | 6.7 s |
| F03 | walk, medium, 50 mm | studio | — | 6.05 | 0.989 | 7.7 s |
| F04 | stand, close, 85 mm | studio | — | 3.25 | 1.000 | 9.9 s |
| F05 | stand, close, 85 mm | side | — | 18.13 | 0.779 | 9.6 s |
| F06 | stand, close, 85 mm | low-key | — | 4.44 | 0.930 | 9.2 s |
| F07 | stand, clothing detail, 85 mm | studio | — | 8.15 | 0.990 | 8.4 s |
| F08 | stand, equipment detail (belt radio), 85 mm | side | — | 20.19 | 0.667 | 6.4 s |
| F09 | stand, medium, 50 mm | studio | tablet read | 5.86 | 0.993 | 8.7 s |
| F10 | stand, medium, 50 mm | low-key | tablet read | 5.54 | 0.962 | 11.7 s |

Cycles took 92.5 s for the ten frames and Three.js 53.4 s. Sheet: [storyboard-part5.jpg](storyboard-part5.jpg), the
Cycles row over the Three.js row.

### Findings

- **Renderers agree under the studio and low-key lights.** Mean abs Δ is 3.3–8.2, and luminance is within 7 %.
- **The side light is darker in Three.js.** F02, F05 and F08 come out 20–33 % darker. A single hard lamp at 90°
  leaves the far half of the frame to the world light and to bounce light. Cycles traces the bounce; Three.js has
  only its ambient term. This is a renderer difference, not a character defect. It is the C12/C13 work that Stage III
  (global stage 4) starts with.
- **Hair.**
  - Under low-key light (F06), the ponytail's crown shows light gaps between hair cards in Cycles. This is the card
    layering of the CC0 asset (S3-8).
  - In Three.js the hairline is jagged, because the hair cards are alpha-tested there
    ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md)).
- **Equipment (F08).** The radio sits behind the hip on the rear-side belt socket, clear of the suit.
- **Object interaction (F09, F10).** The tablet lies on the left hand in the read grip in both renderers, and it
  holds in the low-key light.
- **Clothing detail (F07).** The sleeve stripe, the shoulder seam and the hair over the shoulder read the same in both
  renderers.

These are the agent's notes from the sheet. They are not the owner's review.

### Repeat

The Part IV–V storyboard ([`storyboard.json`](../../testbeds/testbed-character-storyboard/storyboard.json), eight
frames) was run again on e2e-01 from the final Part V e2e run, and compared with the D1 run:

```bash
npx tsx src/cli/character.ts storyboard testbeds/testbed-character-storyboard/storyboard.json --out=output/storyboard-p5f-repeat --repeat-of=output/storyboard-d1 --e2e=output/_characters/e2e-p5f/e2e-01/e2e-report.json
```

- **Identical pixels in all eight Cycles frames** (F01–F08). The file bytes differ, because Cycles writes render
  times into PNG text chunks.
- The e2e-01 appearance has a new fingerprint: the socket table is part of every appearance request. e2e-01 wears no
  belt equipment, so the picture cannot change, and it did not.
- The renderer comparison is the same as in D1 (mean abs Δ 3.1–7.6, luminance 0.96–1.02).
- Cycles took 64.6 s, Three.js 41.7 s.
