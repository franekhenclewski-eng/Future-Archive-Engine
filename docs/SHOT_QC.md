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

Context comes from the spec, and the renderer from the run's shot state:
- `lighting.intent`;
- the flash/fade windows (`intentionalUniformWindows`, the same windows production QC uses);
- the look's atmosphere and the camera's depth of field;
- the renderer: the backend that drew the shot, from the run's shot state (a shot that asked for Cycles and fell back
  is judged as the Three.js frames it is; the run's `render-backends` check names the fallback). A shot the state does
  not list (the shot-qc CLI on a render with no state) is judged by the backend it asks for: `shot.render.backend`,
  else `config/render.json` `backends.default`;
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
| intersections other than foot/floor | penetration is a 3D property | grip fit and reach checks; feet against the floor are the production QC check `foot-contact` ([FOOT_CONTACT.md](FOOT_CONTACT.md)) |
| missing shadows | needs a frame without the character | parity shadow-plate renders |
| reflections (correctness) | depends on the scene | lookref's reflective region against Cycles |
| materials | needs the intended reference | the material parity testbed |
| texture stretching and seams | no reference texture | the sheet |
| silhouette without a matte | needs the subject mask | `--matte` (lookref writes `matte.png`) |

## Calibration and evidence

Measured on real renders on this machine. The limits were not moved to fit these numbers: the two changes below
correct what the detectors measure, each with a test.

**1. Lossless Cycles sequences** (`testbed-temporal-reference` S01: walking figure and slow dolly, 270×480 PNG
frames, no grade; [TEMPORAL_QUALITY.md](TEMPORAL_QUALITY.md)):

| Setting | Shimmer | Findings |
|---|---|---|
| 128 samples, denoised (reference) | 1.10 | none |
| 4 samples, denoised | 0.78 | none |
| 32 samples, production sampling | 0.93 | none |
| 16 samples, denoised, animated seed | 1.02 | none |
| 16 samples, raw | 4.93 | shimmer; fireflies 46/Mpx; grain 6.85 |

The first version measured shimmer as the plain frame-to-frame change of smooth pixels. It read 2.9 on the
reference, because a dolly and a walking figure move smooth areas too. It also flagged a swinging boot as popping.
The fixes:
- shimmer is measured on the spatial high-pass, which motion does not produce;
- a popping tile must not be explained by a neighbour stepping;
- a neighbour that impulses too belongs to the same pop.

With these, every clean setting passes and the raw one fails on three counts (`tests/shot-qc.test.ts`).

**2. ARCHIVE 001 preview** (Three.js, 540×960 crf-12 intermediates, analysed at 360 wide; read only, nothing about
the film changed). The first pass flagged shimmer (2.0–4.1) and grain (2.7–3.5) in almost every shot. The cause is
the house grade's film grain (`grade.grain` 0.055), a new pattern every frame by design. Measured with the detectors,
that grain alone gives at most:

| Tier (render width) | Shimmer floor | Grain floor |
|---|---|---|
| final (1080) | 2.49 | 1.74 |
| high (810) | 2.84 | 1.97 |
| preview (540) | 4.12 | 2.90 |
| draft (360) | 7.57 | 5.33 |

These are at 360-wide analysis, mid-grey (the worst case), and 0.055 grain. Looks with 0.02–0.035 grain have
proportionally lower floors. The limits now add the floor in quadrature (`tests/shot-qc-floor.test.ts`). In
Three.js shots, fireflies are an artistic finding: a rasteriser has no sampling fireflies.

After the change (analysis at 360 wide):

| Shot | Shimmer / grain (limit 4.38 / 3.83) | Remaining findings | What the sheet shows |
|---|---|---|---|
| S01 | 2.24 / 1.57 | exposure jumps f0–2 (1.21, 0.59, 0.34 stops); popping f40 | the oscilloscope screen powering up at the start of the shot; the trace's peak |
| S02 | 3.22 / 2.31 | colour shift f123 (4.29) | the beacon's red light sweeping the snow |
| S03 | 2.04 / 1.68 | popping f59, f114 | content (review) |
| S04 | 2.53 / 1.89 | exposure jumps f30–31 (0.74, 0.49); popping f5 | the flashlight beam leaving the CRT |
| S05 | 2.61 / 1.78 | popping f65–66 (≈ 9) | content (review) |
| S06 | 3.51 / 2.52 | exposure jump, popping, colour shift 2.66; fireflies 126/Mpx (artistic) | small lights and particles |
| S07 | 2.23 / 1.57 | none | |
| S08 | 3.43 / 2.58 | colour shift f30 (5.25); popping f59 | the red alarm washing the room; a headset indicator |
| S09 | 3.97 / 3.09 | popping (up to 63); fireflies 43/Mpx (artistic); focus (artistic); 44 fade frames intentional | the device's flashes and the alarm light on the floor |
| S10 | 2.99 / 2.30 | popping (18); fireflies 169/Mpx (artistic); 4 white frames intentional | blinking rack indicators, dust motes, the white fade-in |
| S11 | 3.12 / 2.18 | none | |

![ARCHIVE 001 preview, shots S04, S08 and S10 with their findings boxed](reference-scenes/shot-qc-archive-001.jpg)

Reading: every remaining ARCHIVE finding seen on the sheets is a story event: a light switching, a flash, an alarm,
a blinking indicator. None is a rendering defect. They stay *anomalies for review*, not *intentional*. The spec
declares flashes and fades, but not light cues such as a CRT powering up or a beam moving. A detector cannot tell a
light cue from a light that pops by mistake, so marking them intentional would need the spec to declare them
(an outstanding item, not done).

**3. Three.js high-tier sequences** (`testbed-temporal-reference --quality high`, 810×1440, analysed at 360). These
are the same controlled moves as the Cycles benchmark. Each look's grade grain gives its own floor: 1.03 / 0.71 for
S01's look, 1.54 / 1.07 for S02's and S03's.

| Shot | Shimmer | Popping | Findings |
|---|---|---|---|
| S01 walk + dolly | 1.89 (limit 1.82) | 20.7 at the boots | shimmer just over the limit at f52; popping at the feet on the floor (a foot contact or its shadow, for review) |
| S02 steam + orbit | 1.04 | up to 24.9 at the helmet glint, 5 times | **defect**: the frame mean oscillates 16.5–19.2 with 7 reversals, and the glint's glow pulses. Opt-in remedy since internal Stage 1 D3 (global stage 1): `look.bloomClamp: "glint-clamp@1.0.0"` (0 reversals) ([engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md#d3-bloom-input-clamp)) |
| S03 close-up push | 1.42 | 0.8 | none |

The S02 finding is why the detectors exist: a still frame of that shot looks fine.

**What the calibration costs.** On top of the house grain, the shimmer limit at preview size lets through up to
≈ 1.5 of extra noise at mid-grey (the bare limit, by construction), and more in dark areas where the grain is
weaker. For a strict check, analyse `high` or `final` renders (lower floors), or frames rendered without grain.


## Relation to production QC

**Since 2026-12-06 (internal Stage 1 decision D2) shot QC is part of production readiness, and only hard failures
block.**
`src/pipeline/shot-qc.ts` runs shot QC on the rendered shots of a production run (`runner.ts`) and adds one check:

| Shot QC result | Production check | Blocks readiness |
|---|---|---|
| any hard failure (e.g. a blank or frozen frame) | WARN, `blocksProduction`, detail `S02 f7 blank-frame: …` per finding | yes |
| anomalies or artistic findings only | WARN, listed for review | no |
| only declared intentional findings, or nothing | PASS, declared findings listed in the check's data | no |

The policy is `SHOT_QC_BLOCKING` (`enabled: true, since: '2026-12-06'`). Anomalies never block: glints, light cues
and grain need a person, not a gate. Existing films keep their delivered verdicts; the check applies when a
production is run again.

## Declaring intentional effects (decision D6)

A shot can declare an effect it wants, so the findings it causes are classified `intentional` instead of `anomaly`:

```json
"qc": { "intentional": [ { "effect": "beacon lens flare", "reason": "the beacon flares the lens on purpose at the reveal",
  "checks": ["fireflies", "clipping"], "at": [1.0, 2.5], "region": { "x": 0.4, "y": 0.1, "w": 0.3, "h": 0.3 } } ] }
```

Each entry has:
- `effect` and `reason`;
- `checks`: which checks the effect explains, from `QC_DECLARABLE_CHECKS`: clipping, exposure-jump, shimmer, popping,
  fireflies, grain, colour-shift, focus, silhouette;
- optionally `at`: seconds within the shot;
- optionally `region`: a normalised frame box.

`applyDeclarations` (`src/engines/qc/shot-qc.ts`) reclassifies only findings that match all four. It keeps the
measured value, sets `humanReview`, and prefixes the explanation with "declared intentional (effect): ".

**It cannot hide a real problem:**
- a hard failure is never reclassified;
- a regional declaration needs an overlapping finding region;
- every declared finding is still listed and still asks for review.
