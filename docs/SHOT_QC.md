# Shot QC (Part 4)

Production QC (`src/engines/qc/checks.ts`) judges the finished film: exposure, framing, audio, captions, sync. Shot
QC looks at each rendered shot's own frames, single frames and frame to frame, and classifies what it finds. It
writes a report for a person to review and changes nothing: no production state, approval or QC verdict.

```bash
npx tsx src/cli/shot-qc.ts <id> --quality preview [--shot S05] [--width 360] [--from F --count N]
npx tsx src/cli/shot-qc.ts --frames-dir <dir of PNGs> [--matte matte.png] [--intent low-key] [--dof] [--dense]
```

Output goes to `output/<id>/qc/shots/<quality>/<shot>/`:
- `report.json`: findings, metrics, context and the list of what is not automated;
- `report.md`: the same, readable;
- `sheet.jpg`: up to six frames, chosen by finding with the most severe first. Each finding's region is boxed in its
  class colour (red hard failure, orange anomaly, yellow artistic, blue intentional) and labelled.

## Classes

| Class | Meaning | Examples |
|---|---|---|
| **hard failure** | the frame is broken | blank frame, corrupt (glitch) frame, missing texture (pure magenta), a black shot |
| **measurable anomaly** | a defect measured beyond a limit | clipping, crushed shadows, under/over-exposure, flat image, exposure jumps, shimmer (flicker, crawl, denoiser instability), popping, fireflies, grain, colour shifts, duplicated frames |
| **potential artistic issue** | a measurement that may be a choice | nothing in focus, a silhouette that does not separate |
| **intentional effect** | a would-be anomaly the spec asks for | a low-key shot's dark frame (the subject still reads), a high-key shot's clipped white, a `post.flash` / `post.fade` window, low contrast inside a dense atmosphere (smoke, steam) |

Context comes from the spec:
- `lighting.intent`;
- the flash/fade windows (`intentionalUniformWindows`, the same windows production QC uses);
- the look's atmosphere and the camera's depth of field;
- the renderer (`shot.render.backend`);
- the **grain noise floor**: the shimmer and grain that the shot's own film grain produces (a look's grade, else the
  house grade, `grade.grain` 0.055). `gradeNoiseFloor` measures it with the detectors themselves. It grades two flat
  mid-grey frames at the tier's render size with only the grain on (the CPU twin of the shader), at mid luma where
  the grain weight peaks (a worst case), and area-scales them to the analysis size. The shimmer and grain limits add
  the floor in quadrature (`withFloor`). Grain the look asks for is not a defect; noise on top of it still is
  (`tests/shot-qc-floor.test.ts`). `--frames-dir` runs have no floor: give frames without grain, or read the
  numbers with that in mind.

Every finding has the measured value, the limit, the unit, the frame(s), the image region where it applies, an
explanation, and `humanReview`. That flag is set where the measurement cannot tell a defect from content. Examples:
- a specular glint counts as a firefly;
- a fast object crossing a small region looks like popping;
- shimmer can be real moving water or steam.

## Detectors

Limits are in `src/core/style.ts` (`shotQc`, plus `imageQc` / `lightingQc` for the frame exposure verdict shared with
production QC).

| Check | Measurement | Limit | Brief item |
|---|---|---|---|
| blank-frame | luma standard deviation of a frame | < 0.5 | corruption |
| corrupt-frame | mean abs. difference to both neighbours, while the neighbours agree (< 1/3 of it) | > 24 | corruption, frame-to-frame differences |
| missing-texture | share of near-pure magenta pixels | > 0.2 % | texture defects, corruption |
| duplicated-frame | consecutive frames identical while the shot moves | < 0.05 | frame-to-frame differences |
| exposure-* | the production QC exposure verdict on every frame (black, dark, crushed, blown, flat, unreadable, low-key) | imageQc | clipping, crushed shadows, exposure |
| exposure-jump | mean-luma change between consecutive frames | > 0.3 stops | exposure / brightness jumps |
| shimmer | RMS frame-to-frame change of the spatial high-pass (pixel minus its 3×3 mean) in pixels smooth in both frames (gradient of the blurred luma < 3). Motion of smooth surfaces has no high-pass and does not count | > 1.5, plus the grade's grain floor in quadrature | flicker, crawl, denoiser, volumetric instability |
| popping | a 16×16 tile that goes into one frame and back out (impulse) while no neighbour steps without impulsing too (something moving through a tile steps its neighbours) | > 8 and > 4× the median tile | popping, shadow instability |
| fireflies | isolated pixels > 80 above their 3×3 median (and ≥ 200) | > 40 / Mpx; in a Three.js shot the finding is *artistic* (a rasteriser has no sampling fireflies: stars, particles, glints) | volumetric artifacts, reflections (noise) |
| grain | RMS high-pass residual in smooth pixels | > 2.5, plus the grade's grain floor in quadrature | noise, volumetric artifacts |
| focus | variance of the Laplacian in the sharpest 8×8 tile | < 12 | depth of field and focus |
| colour-shift | change of the frame's mean a*b* between consecutive frames | > 2.5 | colour shifts, material stability |
| silhouette | Michelson contrast across the subject matte's edge (when a matte is given) | < 0.12 | silhouettes |

## Not automated (always human review)

The detectors above see pixels. The items below need 3D information, a second render or a reference that a single
shot does not have, so every report lists them and the sheet is for a person to check.

| Item | Why not automated | Where it is measured instead |
|---|---|---|
| intersections | penetration is a 3D property | foot contact, grip fit and reach checks (runtime contact data, production QC) |
| missing shadows | needs a frame without the character | parity shadow-plate renders |
| reflections (correctness) | depends on the scene | lookref's reflective region against Cycles |
| materials | needs the intended reference | the material parity testbed |
| texture stretching and seams | no reference texture | the sheet |
| silhouette without a matte | needs the subject mask | `--matte` (lookref writes `matte.png`) |

## Calibration and evidence

*Measured on real renders: see the section added below once the reference sequences are analysed.*

## Relation to production QC

Shot QC is not part of the production gate, and existing films' QC verdicts are unchanged. Making it part of the
gate changes the readiness of existing productions, so it needs the owner's decision. It is listed as an
outstanding decision in docs/engine-evaluation/PART4_DECISIONS.md.
