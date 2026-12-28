# Renderers: the Part VI record (Three.js and Cycles on Blender 5.0.1)

The closing record of the renderer evaluation of Stage III Part VI (global stage 4; brief §4.3–§4.6): which backend
produces the films, what each backend is for, what must match between them and what may differ, what they cost, which
effects are worth their cost, what cannot be done here, and how a further backend would be added. Every number names
the run that produced it ([§10](#10-runs-fingerprints-and-how-to-re-check)); the instrument that runs the comparisons
is described in [RENDERER_COMPARISON.md](RENDERER_COMPARISON.md).

**Labels.** *Measured*: a run on this machine at the commit given in §10. *Agent inspection*: an image opened and
described by the agent that ran it; it is never the owner's visual acceptance, which is outstanding for every image on
this page. *Theoretical*: follows from measured figures by arithmetic, not run. Every Three.js number is a
**SwiftShader** number (Chromium's CPU rasteriser; the machine has no GPU). Every Cycles number is **CPU Cycles on
Blender 5.0.1** (the `production` role of `config/blender.json`) unless a column says 4.5.17. The machine is 4 vCPU
shared with other agents: every run records its load average (§10.1), and timings taken at a load above 4 are slower
than an idle machine would give.

## 1. Selected production backend

**Three.js (r187) is the production backend.** `config/render.json` sets `backends.default: "threejs"`; every shot of
ARCHIVE 001–003 renders in it. **Cycles (Blender 5.0.1, CPU)** is a second backend that a shot asks for with
`shot.render.backend: "cycles"`, behind a feature flag that is off (`backends.cycles.enabled: false`; `FAE_CYCLES=1`
for one session). Nothing in Part VI changes either default (PLAN rule 7: no `config/render.json` value, quality tier
or flag changes).

Why it stays so (measured in §5; the full selection matrix is
[engine-evaluation/README.md](../engine-evaluation/README.md) §4): a Three.js final-tier frame of the cinematic reference costs 4–6 s, a Cycles production-profile frame of the same shots 313–713 s (about 80× or more), so a Cycles film at the production profile is 4–10 days of frame time here against about 2 h; at the review profile Cycles is 15–115× a Three.js preview frame. Cycles is the quality ceiling for the
shots Three.js cannot draw faithfully (many shadowing lights, glass, dense media: §4, §6), and it is used for those
shots, per shot, when a production opts in.

## 2. Role of each backend

**The Three.js runtime resolves the scene for every backend.** It loads the shot, evaluates the camera, lights,
characters, poses and look per frame (`FAE.sample`) and exports the set (`FAE.exportSet`); the scene contract it
writes (`src/core/scene-contract.ts`, built by `src/engines/cycles/contract.ts`) is the only input of the Blender
adapter. Every Cycles frame in this record was resolved this way. A further backend would read the same contract
(§8).

| Candidate role (brief §4.3) | Three.js | Command that performs it | Run here | Finding |
|---|---|---|---|---|
| Interactive previews | not provided: the runtime runs headless in Chromium and has no viewer | — | — | not available in either backend: nothing here opens a window or reacts to input. The nearest is a look-dev still: M10a rendered S01 and S07 of the cinematic reference at `preview` in 5.0 s and 8.1 s, 19 s with the start of the runtime |
| Real-time scene inspection | provided per frame, not in real time: `RuntimeSession.inspect` reports what the camera sees of each character (framing QC, preflight) | `npm run fae -- framing <id> --shot S01,S07` | M10c | works, and reported one blocking issue that is the testbed's, not a renderer's: five samples per shot in 5.3 s; S01 researcher in frame 5/5; S07 operator 5/5, researcher 0/5, "character-off-frame" (exit 1). Cause, found with the same samples: S07 is an over-the-shoulder shot and the researcher is the foreground shoulder; the check counts a character in frame when its head, chest or feet point projects inside the frame, and the researcher's head projects at x = 1.49–1.50 in normalized device coordinates (the frame ends at 1.0), so only the edge of the helmet and the shoulder are in the picture (they are, defocused, at the right edge of the M10a, M10b and M10d stills). The shot does not mark the researcher `"framing": "optional"`; the testbed and the check are outside this package (register, X15) |
| Lightweight visualization | the draft tier (360×640, no ambient occlusion, no depth of field) | `npm run fae -- stills <id> S07:1 S08:1 --quality draft` | M10b | works: S07 and S08 at 360×640 in 7.7 s and 12.5 s per still (27 s with the start), the same composition as the preview stills; these per-still times include each shot's set-up, so they are not the tier's per-frame cost (the draft tier's frame time was not measured by this package, §5.1) |
| Character and asset previews | procedural characters, or the shared identity model (`FAE_CINEMATIC_IDENTITIES=1`) beside the Cycles build | `npx tsx src/cli/lookdev-cycles.ts <id> <quality> S01:1` (third panel: the shared model) | M6 | works: four profiles of S01 and S08 rendered in Cycles beside the Three.js procedural character and the shared identity model (§6.2 sheet). The shared model matches Cycles in costume and silhouette; the procedural stand-in, which production Three.js draws by default (`threejs.cinematicIdentities: false`), wears a different costume (untinted dark visor, a chest plate and hose instead of the gold visor and chest unit), as documented in [../character-visual/09-shared-identity-models.md](../character-visual/09-shared-identity-models.md) |
| Shot composition | look-dev stills and the exposure preview | `npx tsx src/cli/lookdev.ts <id> preview S01:1 S07:1`; `npm run fae -- exposure <id> --quality draft` | M10a, M10d | works: M10a as above; M10d judged three draft stills per shot (frames 9, 18, 27) against the lighting intent in 18.3 s: S01 "ok" (mean 85.6, 99th percentile 199.3), S07 "dark" (mean 8.3, 99th percentile 96.7) against the default intent `normal`, the subject reading in both (subject contrast 175.3 and 72.3). S07 is the low-key `practical-glow` look in the night preset with no lighting intent declared; the stills show the operator's helmet and the lit screen text readable in a dark room. Not blocking (exit 0); an intent for S07 belongs to the testbed (register, X15) |
| Material previews | the same material specification drawn by both backends | `npx tsx src/cli/parity.ts testbed-material-parity preview` (material and renderer pairs) | M2 | works: M2 drew the three suits (S01–S03) with the procedural Cycles material, the shared specification in Cycles and the specification in Three.js. The material pair (what the specification loses against Cycles' own material) passes in all three (silhouette 1.000, ΔE 1.5–2.8, luminance 0.87–0.90); the renderer pair keeps the one known gap (S01, the light-grey suit, 1.307) |
| Debug visualization | object-ID mattes, shadow plates, one light group at a time, the additive effects removed | `parity` matte overlay; `lookref --lights=…` solo groups | M1, M3 | works: the matte overlay of M1 (sheet in §4.1) shows where the silhouettes differ (IoU 0.94–0.97, held tablet only in the Three.js matte); the `--lighting` rows split the head gaps into shadow, ambient and bounce (§4.1); the solo light groups of M3 (S01, S05, S09) give the ambient share (S01: Cycles 0.40× Three.js) |
| Production review | the production renderer: every tier of every film, and the preview and poster of each registered version | `npm run fae -- produce <id> --quality preview` | not here | not run by this package: the testbed films of the rehearsals (queue slots Q1, Q6) and the scenario runs of package X19 are its evidence; this record measures stills and short frame ranges only |

Cycles' role: the per-shot quality backend (opt-in), the reference for light transport in the comparison suite
(parity, lookref, reference library), and the builder of the shared identity models that Three.js draws
(`identity_asset.py`). It never renders an ARCHIVE shot.

## 3. What must match and what may differ

The eighteen properties of brief §4.4 as the comparison suite holds them (`RENDERER_PROPERTIES` in
`src/pipeline/renderer-comparison.ts`; how a row's status is read: [RENDERER_COMPARISON.md](RENDERER_COMPARISON.md)).
The status is the one `renderer-compare --quick` gave over the runs of §10 (M13, and M13 (X20) at the last
re-baseline); the last column says what that status rests on at Blender 5.0.1.

M13 (X20) (`renderer-compare.ts --quick`, run `20261221-035706`, at a92e2de, §10.2) rendered all four runs afresh,
without `--reuse`: the hybrid parity (`20261221-035707`), the material parity (`20261221-051654`), the reference scenes
(`20261221-054044`) and the reference-suite baseline (`20261221-065716`); the reference check ran on its lookref run.
Verdict: exit code 0, no failure, nothing incomplete; the reference library: 12 of 12 scenes match their 5.0.1
references. Every property has the status of X14's suite run (`20261220-095807` at 4e8531e, which rendered the hybrid
parity afresh and reused M2, M3 and M5), and every figure in the last column is the same at the precision it is given
except the two S02 head ratios of the lighting row, which moved at the third decimal (§4.1).

| Property | Class | Status | What it rests on at 5.0.1 |
|---|---|---|---|
| Geometry | must-match | pass | object-ID mattes: silhouette IoU 0.94–0.97 in the 12 total and renderer pairs of `testbed-hybrid-control` and `testbed-material-parity` (limit ≥ 0.85) |
| Character proportions | must-match | pass | the same 12 silhouettes: both backends draw the shared identity model in the shared pose |
| Skinning | must-match | pass | the same 12 silhouettes (shared bone matrices); the pose pair, Cycles' own acting against the shared pose, is reported and not classified: IoU 0.40 (S02 hybrid, the walking researcher) to 0.81 (S01 hybrid, the seated pair) |
| Materials | must-match | pass | colour ΔE in 18 pairs (limit ≤ 12): the material pair 0.8–2.8 (what the specification loses against Cycles' own material), the renderer pair 1.9–10.2 |
| Textures | must-match | pass | detail ratio 0.97–1.52 in the 12 pairs (limit 0.5–2); no dedicated texture measure (the suit materials are procedural) |
| Lighting | must-match | known | the ten known gaps of §4.1, each classified known against its recorded value: figure luminance ratio known in 7 of 12 pairs (1.29–2.12), head luminance ratio known in 3 (S01 renderer 1.617, S02 total 2.504 and renderer 2.399; 2.500 and 2.398 in M1 and X14's M13; the head entries re-recorded by this package with their 5.0.1 cause, §4.1); lookref figure and set ratios 0.28–2.39 across the twelve looks (reported); the reference check 10 of 10 entries within their drift |
| Shadows | must-match | pass | shadow delta ≤ 0.0015 in the 12 pairs (limit ≤ 0.1) |
| Reflections | may-differ | pass | lookref reflective regions Cycles/Three.js luminance 0.56–6.5 and ΔE 1.0–10.2 (reported: a probe against traced reflections); the reference check 12 of 12 |
| Roughness | must-match | pass | highlight delta ≤ 0.022 in the 12 pairs (limit ≤ 0.05) |
| Transparency | must-match | pass | the visor: head detail ratio 0.64–1.88 and head ΔE 2.0–11.0 in the 12 pairs (limits 0.4–2.5 and ≤ 18); the glass scene S03: Cycles 0.49× Three.js over the frame (reported) |
| Volumetrics | may-differ | pass | lookref frame and set ratios of the five media scenes 0.48–2.39 (reported: Cycles scatters light in the volume, Three.js has a constant fog colour); the reference check 5 of 5 |
| Hair | not-compared | not-compared | no production renderer draws hair (`PRODUCTION_RENDERERS_DRAW_APPEARANCE` is false) |
| Denoising | not-compared | not-compared | Cycles only; measured against its own high-sample reference instead: M7 and M8 (§6.2) |
| Color management | must-match | pass | lookref frame ΔE 1.4–11.7 across the twelve looks (reported); the reference check 12 of 12; the shared post stage is tested by `tests/look.test.ts` (run by the check, not by the suite) |
| Exposure | must-match | pass | lookref frame difference −1.07 to +1.11 EV (reported; it also carries the lighting gaps); the reference check 12 of 12 |
| Tone mapping | must-match | pass | lookref frame ΔE 1.4–11.7 with the looks, 1.1–16.5 for the legacy shots without a look (different view transforms by decision); the reference check 12 of 12 |
| Output color space | not-compared | not-compared | one encode path for both backends; the delivery conversion is measured by `colorcheck`, which `--quick` does not run (not run by this package) |
| Image stability | not-compared | not-compared | each backend against itself: Cycles by `cycles-temporal` (M8, §6.2; `--quick` does not read it), Three.js by the temporal shot QC of a film (not run here) |

Reading: every must-match property passes or is known at 5.0.1, and the only known one, lighting, is the set of
recorded shading gaps; no property is `regression`, `new` or `changed`.

## 4. Known differences

### 4.1 Known parity gaps

Every entry of `config/parity-known.json` (a failure of a parity limit with an explained cause; the limits are never
edited). *Recorded* is the entry as committed; *4.5.17* the last value measured with Blender 4.5.17 (the recorded runs
of December 5–6, before the role switch to 5.0.1 on 2026-12-06); *5.0.1* the value of this record's run and the
category parity gave it **when it ran** (against the file as it was then). The three head entries with a 5.0.1 run in
the recorded column were re-recorded by this package with their cause (below); the limits did not move. *X20* is the
value and category of the re-run at a92e2de (package X20, §10.2: the hybrid run `20261221-035707` and the material run
`20261221-051654`, both rendered by the suite run `20261221-035706`), against the file as it is now.

| Project | Shot | Pair | Metric | Recorded | 4.5.17 | 5.0.1 | 5.0.1 verdict | X20 (a92e2de) | Cause |
|---|---|---|---|---|---|---|---|---|---|
| testbed-hybrid-control | S02 | total | `luminanceRatio` | 1.281 (20261206-064000) | 1.280 (20261206-165007) | 1.291 (20261218-214709) | known | 1.292 (20261221-035707) known | Three.js shadows only the key light and adds unoccluded hemisphere/probe ambient |
| testbed-hybrid-control | S02 | total | `headLuminanceRatio` | 2.5 (20261218-214709) | 2.168 (20261206-165007) | 2.500 (20261218-214709) | regression | 2.504 (20261221-035707) known | unoccluded Three.js ambient on the head; the noise of one preview frame (§4.1) |
| testbed-hybrid-control | S03 | total | `luminanceRatio` | 1.451 (20261206-064000) | 1.451 (20261206-165007) | 1.466 (20261218-214709) | known | 1.466 (20261221-035707) known | Cycles shadows 7 of the 8 ceiling spots that Three.js lets through |
| testbed-hybrid-control | S02 | renderer | `luminanceRatio` | 1.436 (20261206-064000) | 1.435 (20261206-165007) | 1.454 (20261218-214709) | known | 1.455 (20261221-035707) known | shadow policy |
| testbed-hybrid-control | S02 | renderer | `headLuminanceRatio` | 2.398 (20261218-214709) | 2.080 (20261206-165007) | 2.398 (20261218-214709) | regression | 2.399 (20261221-035707) known | unoccluded Three.js ambient on the head; the noise of one preview frame (§4.1) |
| testbed-hybrid-control | S03 | renderer | `luminanceRatio` | 1.591 (20261206-064000) | 1.591 (20261206-165007) | 1.603 (20261218-214709) | known | 1.603 (20261221-035707) known | Cycles shadows 7 of the 8 ceiling spots that Three.js lets through |
| testbed-material-parity | S01 | renderer | `luminanceRatio` | 1.321 (20261205-050159) | 1.307 (20261206-163626) | 1.307 (20261220-075551) | known | 1.307 (20261221-051654) known | the light-grey researcher suit is brighter in Three.js |
| testbed-hybrid-control | S01 | total | `luminanceRatio` | 1.961 (20261206-165007) | 1.961 (20261206-165007) | 1.972 (20261218-214709) | known | 1.972 (20261221-035707) known | the seated figures' backs face away from the set lights and are lit mostly by unoccluded Three.js ambient |
| testbed-hybrid-control | S01 | renderer | `luminanceRatio` | 2.112 (20261206-165007) | 2.112 (20261206-165007) | 2.117 (20261218-214709) | known | 2.117 (20261221-035707) known | the seated figures' backs face away from the set lights and are lit mostly by unoccluded Three.js ambient |
| testbed-hybrid-control | S01 | renderer | `headLuminanceRatio` | 1.617 (20261218-214709) | 1.579 (20261206-165007) | 1.617 (20261218-214709) | new | 1.617 (20261221-035707) known | unoccluded Three.js ambient on the head; the noise of one preview frame (§4.1) |

No gap moved by more than 0.02 between the two Blender versions except the three head entries. The material-parity run M2
(`testbed-material-parity`, preview, S01–S03) is *acceptable*: its one gap is known at 1.307, the 4.5.17 value to the third
decimal, and its total pairs pass.

**X20 at a92e2de.** Both runs are *acceptable* and all ten gaps are *known*: no `regression`, no `new`. Six gaps kept
their value to the third decimal; four of S02 moved in it (total 1.291 → 1.292 and head 2.500 → 2.504, renderer
1.454 → 1.455 and head 2.398 → 2.399). Over all 108 values of the hybrid run, 77 are equal to M1's to the third decimal
and the largest move is 0.014 (S02 pose `headColourDeltaE` 4.516 → 4.502); over the 108 of the material run, 85 are
equal and the largest move is 0.002. The cause is the identity models, not the code: X20 built them afresh (a new
worktree, the identity source hash `f7e298eba5e5` against X14's `b5f34bd50b06`), and two builds are not byte-identical,
also of the same source (X19's build of `f7e298eba5e5` differs from X20's as well): the vertex positions agree to
0.01 µm and the normals to 0.0001, but the triangle order differs in every larger primitive, and two body primitives of
the operator and of the security officer split their vertices differently (68 and 88 vertices move between them); the
`measurements.json` of the builds are identical (the Blender build noise of §5.3). The Cycles adapter change of
f903f9d renames the variable of the set-export-notes loop, which used to overwrite the frame count `n`; single-frame
stills (`only` set: `render_contract.py` reads `n` only when `only` is unset) never read `n`, so their pixels cannot
change. Measured on the
frames of the hybrid run against M13: the Cycles frames differ on 0.15–0.26 % of the pixels, spread over the frame, by
at most 12 of 255 (mean under 0.001), the Three.js frames on one pixel of S01 and a few of S02 by 1–2 levels (S03
identical), and the object-ID mattes not at all. X14's M1 and M13, which shared one build, gave the same 108 values.

**Blender 5.0.1 against 4.5.17, isolated.** Parity run M1 on 5.0.1 gave S02 `headLuminanceRatio` a *regression*
(total 2.17 → 2.500, renderer 2.078 → 2.398) and S01 renderer `headLuminanceRatio` a *new* failure (1.617 against the
limit 1.6). The same commit rendered with Blender 4.5.17 (diagnosis runs M1b `20261218-230021` and M1c
`20261218-232120`, `FAE_BLENDER` pointing at 4.5.17, no history line) gives S02 2.170 / 2.078 and S01 1.579, the
recorded values to the third decimal. Between the two runs only the Blender version differs: same commit, same scene
contract and adapter source (`cyclesSourceHash` `a033cd3796728c8d`), and the Three.js frames of the two runs are
byte-identical. Measured on one mask (both mattes), the Cycles 5.0.1 frame against the 4.5.17 frame:

| Shot | Cycles pass | Figure, 5.0.1 / 4.5.17 | Head, 5.0.1 / 4.5.17 |
|---|---|---|---|
| S02 | as rendered (`cycles`) | 0.990 | 0.868 |
| S02 | specification materials (`cycles-spec`) | 0.986 | 0.867 |
| S02 | no bounce light (`cycles-spec-direct`) | 0.986 | 0.811 |
| S02 | only the Three.js shadow casters (`cycles-spec-shadows`) | 0.990 | 0.896 |
| S01 | as rendered | 0.995 | 0.978 |
| S01 | no bounce light | 0.994 | 0.972 |

The change sits in the head, survives without bounce light, and is largest on the S02 helmet. Agent inspection of the
sheet below (S02 frame 30, head crop ×3: Cycles 4.5.17, Cycles 5.0.1, the signed luminance difference ×20 with red
where 5.0.1 is darker and green where it is brighter, and Three.js): on 5.0.1 the small bright points seen in the
visor merge into a softer, dimmer band and the top of the glossy helmet dome is darker; the suit below the neck ring
differs only by sampling noise (red and green speckle of both signs). The classification at the time: a difference of
the production Blender version, not of Part VI code, so the gaps were re-recorded with that cause. The Three.js side of
every head gap is the cause recorded before (unoccluded hemisphere and probe ambient; the `noambient` experiment of M1
brings S01's renderer head ratio to 1.003; S02's falls to 0.304, so the walking figure's head is lit almost only by that
ambient in Three.js).

![S02 head: Cycles 4.5.17, Cycles 5.0.1, their difference, Three.js](renderers/s02-head-4517-501.jpg)

**The cause: the noise pattern of 16 samples** (2026-12-22, S02 frame 30, preview profile, both Blenders on one scene
contract; mean linear light over the pixels of the visor, the helmet shell and the whole head). The visor's light is a
few small bright reflections, which 16 samples hit or miss and the denoiser then spreads or removes:

| | Visor | Shell | Head |
|---|---|---|---|
| converged (2048 samples, no denoiser), 5.0.1 / 4.5.17 | 1.031 | 0.998 | 1.007 (display values 0.999) |
| preview, each version's own default pattern, one seed (head, two more seeds: 0.901, 1.015) | 1.246 | 0.946 | 1.071 |
| preview, both on blue noise, 3 seeds | 1.009 to 1.020 | 0.993 to 1.011 | 0.995 to 1.020 |
| preview, both on Sobol, 3 seeds | 1.013 to 1.058 | 0.983 to 1.003 | 0.984 to 1.018 |
| 4.5.17 against itself, 6 seeds, largest over smallest | 2.38 | 1.05 | 1.26 |
| 5.0.1 against itself, 6 seeds, largest over smallest | 1.41 | 1.09 | 1.06 |

Both versions converge to the same picture, and they agree at 16 samples too once they draw the same noise pattern. Their
default differs: of all scene, light, camera and view-layer settings the adapter leaves alone, `cycles.sampling_pattern` is
the only one that affects this frame (`AUTOMATIC`, which is blue noise at 16 samples, in 4.5.17; `TABULATED_SOBOL` in
5.0.1). At 256 samples the visor's gap is 1.10; a plain material in place of the visor's takes it to 1.001, a plain shell
leaves it at 1.10, and the shell itself agrees within 1.5 %, so no material of ours is wrong. The head ratio of a single
preview frame is therefore uncertain by about a quarter on 4.5.17, whichever way it falls.

**What this does not show:** the darker head of the runs of 2026-12-18 (0.868) was not measured again with their seed. Of
the three seeds above one gives a darker head (0.901) and two a brighter one, and on one noise pattern the versions agree
within 2 % at every seed. Noise is therefore the plausible explanation of the 0.868 (its four passes share one seed and one
pattern, so their agreement does not speak against it), and a head that 5.0.1 always draws darker is ruled out; the single
number itself is not reproduced.

`render_contract.configure` now names the pattern (`TABULATED_SOBOL`, what production already draws on 5.0.1, so no pixel
changes there), and a change of Blender cannot change it again (`tests/cycles-blender5.test.ts`). For a comparison of
heads between versions or renderers, use the `final` profile or several seeds.

### 4.2 Reference scenes, Blender 4.5.17 and 5.0.1

The twelve cinematic reference scenes (`testbed-cinematic-reference`, preview, middle frame, with each shot's look):
Cycles over Three.js luminance per region, the last complete 4.5.17 run (`20261206-131419`, commit 3fb460f, the run the
reference library was first recorded from) against this record's 5.0.1 run (M3 `20261218-222451`). A ratio of 1 is
equal brightness; above 1 Cycles is brighter.

| Shot | Scene (look) | Frame | Figure | Set | Reflective |
|---|---|---|---|---|---|
| S01 | laboratory (`lab-clean@1.1.0`) | 0.82 → 0.81 | 0.82 → 0.82 | 0.74 → 0.74 | 0.95 → 0.95 |
| S02 | suit character (`cold-scifi@1.1.0`) | 0.67 → 0.67 | 0.65 → 0.65 | 0.70 → 0.70 | 0.79 → 0.79 |
| S03 | metal and glass (custom look) | 0.49 → 0.49 | — | — | 0.56 → 0.56 |
| S04 | volumetric corridor (`low-key-mystery@1.1.0`) | 0.83 → 0.83 | 0.41 → 0.43 | 0.97 → 0.97 | 2.21 → 2.16 |
| S05 | dramatic multi-light (`emergency-alert@1.1.0`) | 0.48 → 0.48 | 0.38 → 0.37 | 0.67 → 0.67 | 0.88 → 0.88 |
| S06 | material close-up (`warm-interior@1.1.0`) | 0.62 → 0.62 | — | — | 0.79 → 0.79 |
| S07 | depth of field and composition (`practical-glow@1.1.0`) | 0.72 → 0.72 | 0.65 → 0.65 | 0.82 → 0.83 | 6.25 → 6.50 |
| S08 | multi-light with reflections (`rim-silhouette@1.1.0`) | 2.15 → 2.15 | 1.63 → 1.64 | 2.38 → 2.39 | 1.29 → 1.30 |
| S09 | direct vs indirect light (`noir-contrast@1.1.0`) | 0.91 → 0.91 | 0.91 → 0.91 | 1.44 → 1.44 | 2.22 → 2.22 |
| S10 | colour grading (`exterior-day@1.1.0`) | 1.34 → 1.34 | 1.11 → 1.10 | 1.79 → 1.79 | 0.79 → 0.80 |
| S11 | industrial (`industrial-dust@1.1.0`) | 0.56 → 0.56 | 0.47 → 0.47 | 0.58 → 0.58 | 0.59 → 0.59 |
| S12 | night exterior (no look) | 1.64 → 1.64 | 0.28 → 0.28 | 1.87 → 1.87 | 2.05 → 2.05 |

Everything moved by at most 0.02 except the reflective regions of S07 (6.25 → 6.50: the practical-glow scene's glossy
surfaces, Cycles brighter still) and S04 (2.21 → 2.16: 0.05 lower, Cycles still more than twice as bright), and the
colour difference of S03's reflective region (ΔE 8.14 → 8.28). S04's figure (0.41 → 0.43) moved by exactly 0.02. The
5.0.1 run of 2026-12-06 (`20261206-210449`, commit 8c31f03) and this one agree to the second decimal in every cell:
twelve days of Stage III Part V and Part VI code did not move a reference scene. The reference check of this run against
the library (M4) reports *matches* for all twelve scenes. The per-scene causes of the large ratios (S08 steam, S12 night
exterior, S05 emergency light) are in [../REFERENCE_SCENES.md](../REFERENCE_SCENES.md) and unchanged. (Since 2026-12-22
S04, S05, S08 and S11 use looks whose rigs stand inside the room; their ratios are in that page's "Rigs inside the
rooms", and the rows above are those of the older looks.)

**X20 at a92e2de.** The lookref run of M13 (X20) (`20261221-054044`) gives every cell of the table above again, to the
second decimal, and the reflective-region ΔE of every scene to the second decimal (S03 8.28); of its 3,959 report
values, 36 differ from M3's by more than 0.005, the largest by one 8-bit level (S09's Cycles reflective-region p99
58 → 59 and the two dP99 values taken from it); of the non-integer values, the largest by 0.07 (S07's legacy reflective
ΔE 1.28 → 1.35). Its
reference check (M4) reports *matches* for all twelve scenes. The scene contracts are byte-identical to M3's. The two
scenes without a figure (S03, S06) render pixel-identical frames in both backends; the ten with a figure differ in
Cycles by PSNR 46–90 dB against M3 (Three.js: identical or above 72 dB), from the character's Blender scene build, a
new build in X20: most in S01, where a 21×14-pixel patch in the gap between the helmet's lower rim and the neck ring
shows more of the surface behind it (agent inspection of the crop), the build-to-build noise §5.3 measures on the same
shot (48.6 dB between two builds there at 270×480, 46.1 dB here at 540×960).

### 4.3 What else differs by design

Differences that are decisions, not gaps: each is measured by the suite (the *may-differ* and *not-compared* rows of
§3) and documented where it is decided.

| Difference | Three.js | Cycles | Where measured / decided |
|---|---|---|---|
| Shadows | only the key light casts shadows (shadow maps) | every light shadows | parity `--lighting` (`shadows` row); [../LIGHTING.md](../LIGHTING.md) |
| Ambient | hemisphere lights and a probe, unoccluded unless the set opts into ambient occlusion | the world light, occluded | parity `noambient` row; lookref `ambient` group (S01: Cycles 0.40× Three.js) |
| Bounce light | none | diffuse and glossy bounces | parity `direct` row |
| Reflections | a PMREM probe of the room | traced, including other objects | lookref reflective region (S07 6.50, S04 2.16) |
| Media (steam, haze) | constant-colour fog, additive shaft cones; in-scattering only opt-in | volumetric in-scattering | lookref S08 (Cycles 2.15× brighter), [../ATMOSPHERE.md](../ATMOSPHERE.md) |
| Depth of field | from the preview tier up (BokehPass) | thin-lens camera at every profile | lookref S07 |
| Ambient occlusion | GTAO at the high and final tiers | implicit in path tracing | §6 |
| Motion blur | none | when the look's camera profile has a shutter | M12, §6 |
| Exterior sky | the S10 sky dome | not exported (grey world) | lookref S10 (agent inspection) |
| Noise | none (rasterised) | sampling noise, denoised (OpenImageDenoise) | M7, M8, §6 |

## 5. Performance

All figures are measured on this machine (4 vCPU Xeon, no GPU) with the load average of §10.1; a film figure is
theoretical (frames × the measured seconds per frame, one worker, no encode or QC).

### 5.1 Seconds per frame by backend and tier

| Backend, tier or profile | Size | Shots measured | Seconds per frame | Run (§10.1) |
|---|---|---|---|---|
| Three.js draft tier | 360×640 | — | not measured by this package; 0.27–0.54 s per frame and worker in the measurements of 2026-12-04 (`config/render-benchmarks.json`) | — |
| Three.js preview tier, next frame | 540×960 | reference suite S01–S05 | 0.36–0.81 s; S02 2.19 s (the shared identity model of a walking suit); X20 under load 0.58–1.22 s, S02 3.01 s (§5.2) | M5 |
| Three.js preview settings, all three effects on | 540×960 | cinematic reference S01, S03, S07, S08 | 1.17–2.11 s (median 1.86 s; 1.29 s with the effects off); the first frame of each shot, 5.1–14.7 s with its shader compile, is left out by the tool | M11 preview |
| Three.js final tier (all three effects) | 1080×1920 | cinematic reference S01, S03, S07, S08 | 3.98–6.45 s (median 5.97 s; 4.22 s with the effects off); the first frame of each shot, 7.4–15.5 s, is left out | M11 final |
| Cycles draft profile (8 samples, no volumes) | 324×576 | cinematic reference S01, S08 | 9.97 s, 9.40 s | M6 |
| Cycles review profile (16 samples) | 540×960 | reference suite S01–S05 | 27.1–43.7 s first frame, 31.5–47.1 s next; X20 under load 43.3–68.3 s and 42.3–65.6 s (§5.2) | M5 |
| Cycles review profile | 540×960 | cinematic reference S01, S08 | 42.96 s, 36.26 s | M6 |
| Cycles high profile (24 samples) | 810×1440 | cinematic reference S01, S08 | 134.36 s, 114.59 s | M6 |
| Cycles production profile (32 samples) | 1080×1920 | cinematic reference S01, S08 | S01 312.99 s at load 3.0 (M6, first attempt) and 713.28 s with other agents' work running beside it (load up to 7.75); S08 494.54 s | M6 |

Per frame, Cycles costs 15× (S02) to 115× (S01) a Three.js frame at the preview tier and profile (M5, next frames of
the same five shots), and about 80× (S01 at load 3: 313 s against 4.0 s; S08: 495 s against 6.0 s) at final. The
scene build adds 10–27 s per Cycles shot with a warm build cache (M6; §5.3).

**What it means for a film** (theoretical; a 40 s film is 1200 frames, ARCHIVE 001 is 1323): Three.js final at 6 s
per frame is 2.0 h of frame time on one worker (the film runner uses several, `production.json` reports the wall
time); Cycles review at 40 s per frame is 13 h; Cycles production at 313 s per frame is 4.3 days, and 9.9 days at
the 713 s measured under load. This is why no film is rendered in Cycles here and why Cycles stays a per-shot,
opt-in backend (§1).

The cinematic reference scenes are heavier than ARCHIVE shots: the earlier `bench-render final` of ARCHIVE 001
(S01, S02, S04, S08; [../RENDERING.md](../RENDERING.md)) measured 1.30 s per frame without the effects and 3.07 s with
them, against 4.22 s and 5.97 s here.

### 5.2 Blender 5.0.1 against 4.5.17

The reference-suite baseline (`testbed-reference-suite`, preview, frame 30; M5 on 5.0.1 against the last 4.5.17
baseline `20261205-104958`, both with warm identity models):

| Shot | Cycles first frame, 4.5.17 → 5.0.1 (s) | next frame (s) | Blender peak memory (MB) | Three.js next frame (ms) |
|---|---|---|---|---|
| S01 | 36.84 → 41.40 | 33.26 → 47.06 | 1029 → 1057 | 478.5 → 407.5 |
| S02 | 41.28 → 32.60 | 34.25 → 32.32 | 1881 → 1893 | 2594.5 → 2193.5 |
| S03 | 45.68 → 43.66 | 44.14 → 40.00 | 1722 → 1768 | 1030.5 → 813 |
| S04 | 47.47 → 40.56 | 44.90 → 38.14 | 973 → 1010 | 525 → 438 |
| S05 | 30.49 → 27.08 | 29.62 → 31.52 | 946 → 982 | 471 → 360 |
| Sum / range | 201.8 → 185.3 | 186.2 → 189.0 | +1 to +4 % | −15 to −24 % |

Read with care: the two runs are twelve days apart, on different hosts of the cloud (a Xeon reported at 2.10 GHz, then
2.30 GHz) and at different loads (the 4.5.17 run's load was not recorded; M5 ran at 4.2–4.5). Within that, **Cycles
5.0.1 costs the same per frame as 4.5.17** (the first-frame sum 8.2 % lower, the next-frame sum 1.5 % higher, and
single shots move both ways by more than the sums do: S01 is slower, S04 faster), and uses 1–4 % more memory. The Three.js frames are faster on the faster host;
Three.js does not involve Blender. The scene build dropped from 46–49 s to 16–26 s for the shots with characters (S02,
S03) because of the scene-build cache added on 2026-12-06 (§5.3), not because of Blender. Chromium's resident memory
for S02 was 1685 MB against 879 MB on December 5 (observed, not investigated: Chromium is not part of the Blender
change).

**X20 at a92e2de (M5 again, run `20261221-065716`, the last step of M13 (X20)).** On a host reported at 2.10 GHz and
after three hours of the suite beside other agents' checks and renders and X20's own two E5 full checks (1-minute load
3.75 → 3.91 over the step, 3.75–9.13 at the suite's step boundaries, up to 11.4 in 30-s samples taken during it), the frames cost more than in M5 in all but one case: Cycles first frames 46.39 / 48.66 / 57.33 /
68.32 / 43.25 s (S01–S05, +12 to +68 %; sum 264.0 s, +42 %), next frames 42.25 / 50.71 / 57.29 / 65.57 / 44.46 s (S01
−10 %, the others +41 to +72 %; sum 260.3 s, +38 %), and the Three.js next frames 592.5 / 3007.5 / 1215 / 655 / 583 ms
(+37 to +62 %); per frame Cycles is 17× (S02) to 100× (S04) a Three.js frame. This is the machine, not the code: the five scene contracts are byte-identical to M5's, the Cycles
frames of S01, S04 and S05 are pixel-identical to M5's (S02 and S03, which draw the rebuilt identity models, differ at
67–74 dB), the Blender version is the same, the adapter changes since M5 are a docstring and the renamed variable of
the set-export-notes loop, which used to overwrite the frame count `n` that single-frame stills (`only` set) never
read (§4.1, §10.2), and Three.js, which does not involve Blender, slowed by as much. Blender's peak memory is within
1 % of M5's (985–1897 MB); Chromium's is 743–934 MB, so the 1685 MB of M5's S02 did not recur (934 MB). The table and
the reading above stay the cost record of 5.0.1; a re-run of M5 on a quiet machine was not done by X20 (NOT TESTED: the
heavy lane was taken by another workflow's renders when the suite ended).

### 5.3 Scene-build cache (Cycles)

The Cycles render process builds every cinematic character (body, costume, helmet, materials) before it renders, and
keeps the result as a `.blend` library per character build; the key includes the Blender version, so a 5.0.1 build
never appends a 4.5.17 one ([../PERFORMANCE.md](../PERFORMANCE.md), "Scene-build cache"). M9
(`build-cache-bench.ts testbed-cinematic-reference S01`, 270×480, review profile) renders the same frame four times:
twice without the cache, once into an empty cache and once from it.

| S01 (one character) | 4.5.17 (`20261206-113644`) | 5.0.1 (`20261220-093714`) |
|---|---|---|
| Build without the cache, two runs (s) | 44.9 / 49.5 | 43.1 / 43.2 |
| Build into an empty cache (s) | 45.9 (miss) | 41.0 (miss) |
| Build from the cache (s) | 14.8 (hit) | 13.2 (hit) |
| Character stage: without → from the cache (s) | 42.4 → 12.7 | 41.4 → 11.5 |
| Frame (s), the four runs | 17.9 / 16.6 / 17.1 / 16.1 | 16.7 / 17.3 / 16.6 / 17.3 |
| Peak memory (MB) | 1417–1431 | 1436–1452 |
| Frame from the cache against the frame built into it | identical (RMSE 0) | identical (RMSE 0) |
| PSNR against the first build without the cache: second build / cached | 46.9 / 86.5 dB | 48.6 / 81.1 dB |

On 5.0.1 the cache works as it did on 4.5.17: it saves 30 s of the 43 s build (−69 %) per character, and the cached
frame is pixel for pixel the frame of the build that wrote it. Two builds are not bit-identical: the second build
without the cache differs from the first more (48.6 dB) than the cached frame does (81.1 dB), as on 4.5.17 (46.9
against 86.5 dB); both are far above what a viewer sees.
The frame time does not depend on the cache (16.6–17.3 s). The two-character shot S07 was not measured on 5.0.1
(NOT TESTED: S01 answers the question the cache poses, and the lane time went to the remaining steps); on 4.5.17 it
built in 87.2 s without and 28.8 s with the cache. Load 2.18 → 3.40 (the 4.5.17 run's load was not recorded).

### 5.4 Memory

Blender's peak resident memory at the review profile is 1.0–1.9 GB per shot (M5; the two-character S02 and S03 are the
largest), and Chromium's 0.7–1.7 GB (X20's M5 at a92e2de: Blender the same within 1 %, Chromium 0.7–0.9 GB, §5.2). One
Blender process runs at a time (the heavy lane); a 16 GB machine holds one Blender and the Three.js workers together,
not two Blenders and a film render.

## 6. Image quality: contribution, cost and decision per effect

*Contribution* is how far the frame moves when the effect is switched on (PSNR on Rec. 709 luma and mean CIE76 ΔE
against the frame without it, from the tool; a higher PSNR and a lower ΔE mean a smaller change), *cost* the change in
measured time per frame. A decision here **confirms or recommends**; it changes no tier, profile or flag (PLAN rule 7):
*keep* (on where it is on now), *opt-in* (off unless a shot or a session asks), *off*.

### 6.1 Three.js (`bench-render`, cinematic reference S01, S03, S07, S08, M11)

Each variant changes one setting of the tier from a base with ambient occlusion, depth of field and environment
reflections off. Final tier (1080×1920, base 4.22 s per frame) and preview tier (540×960, base 1.29 s):

| Effect | Tiers that have it now | Contribution: PSNR / ΔE (final; preview) | Where it shows (per shot ΔE, final) | Cost per frame (final; preview) | Decision |
|---|---|---|---|---|---|
| Environment reflections (PMREM probe) | all | 31.3 dB / 2.30; 31.5 dB / 2.30 | metal and glass S03 4.28, helmet S01 3.38, S07 0.92, S08 0.65 | +10 % (4.64 s); +11 % | keep at every tier: the largest change per cost; it also lights PBR surfaces with the room's probe, not only mirror reflections |
| Ambient occlusion (GTAO) | high, final | 36.4 dB / 0.66; 36.6 dB / 0.66 | contact darkening under spheres and pedestals S03 1.32, under arms and the neck ring S01 0.67 | +32 % (5.55 s); +28 % | keep at high and final only; the parity `noambient` gaps (§4.1) are about the unoccluded ambient, which AO darkens only in creases |
| Depth of field (BokehPass) | preview, high, final | 32.6 dB / 0.13 overall; on S07 (the one shot with `dof: "on"`) 0.51; preview 0.39 | S07 only; frames of shots with depth of field off are identical | +5 % (4.43 s); +4 % | keep: it is a shot decision (`camera.dof`), free of change where a shot turns it off |
| All three (the final tier) | final | 29.8 dB / 2.47; 30.6 dB / 2.42 | — | +42 % (5.97 s); +44 % | keep |
| MSAA 4 → 0 | final, high 4; preview 2; draft 0 | 43.7 dB / 0.13 (edges) | S01 0.20, S03 0.16 | −17 % (3.52 s) | keep |
| MSAA 2 ↔ 4 | — | **identical frames** (12 of 12, final and preview) | — | none (within 2 %) | no decision: SwiftShader offers only 4× multisampling for the half-float target (a probe of the renderer's Chromium: `MAX_SAMPLES` 4, sample counts for RGBA16F `[4]`), so the preview tier's 2 is drawn as 4 here; on a GPU they would differ |
| Shadow map 2048 → 1024 / 512 | 2048 final, high; 1024 preview; 512 draft | 52.6 / 0.12; 46.6 / 0.25 | S01 0.22 / 0.46 | −4 % / −3 % (within the run's spread) | keep: no measurable saving |
| Texture size 1024 → 512 / 256 | 1024 final, high; 512 preview | 51.4 / 0.33; 49.0 / 0.55 | S03 (material close-up) 1.02 / 1.83 | −3 % | keep: no measurable saving, visible on material close-ups |

Two caveats from the run itself: the cinematic reference shots are 1.2 s long, so of the three times `bench-render`
renders (1.0, 1.2 and 1.4 s) the second and third are the same last frame of the shot (frame 35): the timed frames are
that frame twice, and the stills compared are frames 30 and 35 of each shot (`bench-render` now takes three different
frames of a shot of any length, `benchTimes`: a later run of these shots times frames 23 and 35). And the relative costs are smaller than
on ARCHIVE 001 (reflections ×1.45, ambient occlusion ×1.80, depth of field ×1.32, all ×2.35 in
[../RENDERING.md](../RENDERING.md)) because the base of these looks, with their light rigs, is three times heavier.

### 6.2 Cycles

| Effect | Profiles that have it now | Contribution | Cost | Decision |
|---|---|---|---|---|
| Volumetrics (fog volume, light shafts) | review, high, production (not draft) | S08 (`rim-silhouette` steam): the draft frame without volumes is 0.37× as bright as the production frame, PSNR 13.2 dB; review against production 40.6 dB (agent's computation on the M6 frames, below) | included in the profile times of §5.1; not isolated | keep: without volumes a media shot is a different picture; draft is a blocking profile |
| Samples and denoising | draft 8, review 16, high 24, production 32 samples, all with OpenImageDenoise | S05 (`emergency-alert`: red multi-light with smoke) at 270×480, against a 256-sample denoised frame (M7): denoised 4 / 8 / 16 / 32 / 64 samples 33.7 / 35.7 / 37.9 / 40.4 / 42.7 dB; without the denoiser 16 samples 25.4 dB and 64 samples 31.2 dB, so at 16 samples the denoiser is worth 12.5 dB, more than four times the samples without it. Blender 4.5.17 (`20261206-091901`, same shot and size): 34.4 / 36.6 / 37.7 / 39.5 / 40.9 dB, raw 25.3 / 30.6: on 5.0.1 4 and 8 samples are 0.8–1.0 dB further from their reference and 32–64 samples 0.9–1.8 dB closer. The stopped first 5.0.1 run gave the same values to the second decimal (the sampling is seeded) | seconds per frame 8.2 / 12.9 / 19.1 / 34.9 / 70.0 for 4–64 samples, 267 for the reference, about linear in samples above 8 (4.5.17: 8.4 / 12.0 / 18.2 / 30.8 / 56.4 / 209; this run's load rose from 1.9 to 6.0, which slowed its later settings); denoising adds nothing measurable (16 samples: 19.1 s denoised, 26.0 s raw, within that spread) | keep: the denoiser in every profile, and the sample counts: review's 16 is 2.5 dB short of production's 32 at about half the time, and 64 would add 2.2 dB for twice the time |
| Temporal stability of the denoiser | every profile: denoised, with a fixed noise seed (the same seed every frame) | S01 of `testbed-temporal-reference` (the walking researcher, `lab-clean`), frames 24–29 at 270×480, against a 128-sample reference with an animated seed (M8). Temporal error (frame-to-frame change against the reference's) for 4 / 8 / 16 / 32 samples denoised: 5.55 / 4.63 / 3.90 / 3.25, raw 16 samples 9.79; flicker of the still pixels 1.05 / 0.95 / 0.82 / 0.72 against the reference's 0.59, raw 16 samples 5.66; PSNR 32.9 / 35.4 / 37.7 / 39.7 dB. An animated seed at 16 samples gains 0.8 dB and flickers more on still pixels (1.33 against 0.82). The production profile's own sampling (32 samples, adaptive threshold 0.02) gives the values of 32 fixed samples. Blender 4.5.17 (`20261206-120502`, same shot and window): temporal error 5.28 / 4.25 / 3.61 / 3.09, still-pixel flicker 0.77 / 0.65 / 0.59 / 0.55 (reference 0.54), PSNR 33.7 / 36.6 / 38.5 / 40.3 dB: on 5.0.1 each denoised setting is 0.7–1.2 dB further from its reference (raw 16 samples 0.4 dB) and a little less stable (its still-pixel mask also differs: 29 % of the frame against 35 %) | 5.7 / 8.0 / 15.4 / 26.9 s per frame (production sampling 24.1 s), reference 108.6 s (4.5.17: 6.1 / 10.2 / 17.2 / 27.7, reference 94.0; this run's load 3.6–4.2) | keep the fixed seed (an animated seed trades still-pixel stability for 0.8 dB) and the denoiser (a raw 16-sample frame flickers seven times as much on still pixels: 5.66 against 0.82) |
| Motion blur | off in every profile; on when a look's camera profile has a shutter (`documentary-s35`, `cinema-ff-prime` and `vintage-anamorphic-look`: 0.5; `clean-reference`: 0) | S01 of `testbed-temporal-reference` (the walking researcher, look `lab-clean` with `documentary-s35`), frame 30 at the review profile (540×960, 16 samples), the same scene contract rendered with its shutter 0.5 and with shutter 0 (M12): PSNR 37.7 dB between them, mean difference 0.8 of 255; 1.3 % of the pixels differ by more than 10 levels, 97 % of those inside the box around the figure (27 % of the frame); the swinging boot and lower leg smear along the walk (sheet below), the static set does not change. Three.js has no motion blur (§7), so a shot with a shutter differs between the backends by this much on moving figures | frame 54.5 s against 46.4 s without blur (+17 %; build 46.3 s against 29.5 s, both from the scene-build cache, the difference not isolated); load 1.46 → 3.91 | keep: on where the look asks for it (a moving figure reads as filmed), off in the profiles; its cost is the +17 % on the frames of such shots |
| Light bounces (4 / 6 / 8) | draft 4, review 6, high and production 8 | not isolated: no tool varies bounces alone; the profiles change them together with samples and size | — | keep (no measurement to act on) |
| Resolution and samples together (the four profiles) | — | against production, resampled to 540×960 (agent's computation, PSNR on Rec. 709 luma): S01 draft 28.0 dB, review 37.9 dB, high 42.9 dB; S08 draft 13.2 dB (no volumes), review 40.6 dB, high 44.6 dB | §5.1: draft 9–10 s, review 36–43 s, high 115–134 s, production 313–713 s | keep the four profiles: review is the comparison profile (every parity and lookref run), production is the opt-in shot profile |

![Cycles draft, review, high and production profiles and the Three.js final tier, S01 and S08](renderers/cycles-profiles-501.jpg)

*Agent inspection* of the sheet above (M6, frame 30 of the cinematic reference S01 laboratory and S08 rim-lit steam):
at sheet size review, high and production are alike; on crops at the production size the draft frame is soft and its
denoiser smears the chest straps, review is softer at edges and shows a fine mottle on the dark S08 suit and helmet,
high and production are crisp. The draft S08 has a black background (no volumes) where every other profile has the
lit steam. The Three.js panel (final tier, the shared identity model) has no steam veil over the figure, sharper rim
highlights and a ceiling haze cone in S01 that Cycles does not draw (the cones are Three.js-only geometry, §7).

![Cycles samples and denoising (M7, S05) and frame-to-frame stability (M8, S01) on Blender 5.0.1](renderers/cycles-sampling-temporal-501.jpg)

*Agent inspection* of the sampling sheet (270×480 crops, M7: S05 frame 18 around the chest label; M8: S01 frame 27 and
the absolute difference to frame 26, ×6): with the denoiser, 4 and 16 samples are smooth and the label "HB-04 BIO
RESEARCH" reads, a little softer than in the 256-sample reference; without it, 16 samples are covered in grain with red
and green speckle and the label is barely readable, and 64 samples are still grainy. In M8 the walking figure's own
motion draws bright edges in every difference image; behind it, the raw 16-sample difference is full of speckle (the
noise changes every frame), while every denoised setting is as dark there as the reference.

![Cycles motion blur on Blender 5.0.1: shutter 0, the look's shutter 0.5, and their difference](renderers/cycles-motion-blur-501.jpg)

*Agent inspection* of the motion-blur sheet (M12, crop of frame 30): with the look's shutter the rear boot and the lower
leg are smeared along the walk and the hands' front edges are softened; at sheet size the helmet and backpack look as
sharp as without blur and the set is unchanged. The difference ×4 outlines the whole figure, helmet and backpack
included (all of it moves with the walk), brightest at the swinging boot; the set shows only isolated specks.

![Three.js final tier: base, the difference each effect makes, and all three](renderers/threejs-effects-final.jpg)

*Agent inspection* of the effects sheet (M11 final, frame 35; the middle columns are |variant − base| ×4 per pixel):
reflections change most of every frame (helmet, metal spheres, the whole S03 material scene, the S07 visor and screen
glass); ambient occlusion darkens only contacts and creases (sphere bases and pedestal feet in S03, under the arms and
the neck ring in S01, the feet in S08); depth of field changes only S07 (the background screens and the
foreground text edge).

## 7. Limitations

What cannot be done here, or is not done by either backend (the full list is
[../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md); the items below are the renderer ones that bound this record):

- **No GPU.** Every Three.js frame is SwiftShader and every Cycles frame CPU (4 vCPU). GPU numbers are assumptions
  (§8); a final-tier Cycles film is days here (§5), so no film is rendered in Cycles and the Cycles measurements are
  stills and short frame ranges.
- **A shared machine.** Other agents ran checks and renders beside these measurements; the load average is recorded
  with every run (§10.1). Timings are comparable within a run (variants of one run share its load), less so across
  runs.
- **No interactive viewer.** The Three.js runtime is headless; "real-time" in this record means per-frame inspection
  (§2), never an interactive session.
- **Shading that Three.js does not have:** no bounce light, an unoccluded ambient unless a set opts in
  (`look.ambientOcclusion`), non-physical light falloff unless `look.falloff: "physical@1.0.0"`, no in-scattering in
  media (the fog colour is a constant), no refraction of objects behind other glass and no caustics, rect lights that
  cannot shadow, no subsurface scattering (in either backend), no motion blur, ambient occlusion only at the high
  and final tiers.
- **What Cycles does not get from the contract:** the S10 exterior sky dome is not exported; the sets' additive haze
  cones, glow sprites and particles are Three.js only; no image-based lighting from an HDRI and no light linking in the
  contract (neither backend uses them). The per-frame post tracks (`post.flash`, `post.glitch`, `post.fade`) are
  applied to Cycles frames by the shared post stage since backend 0.10.0.
- **Hair is not compared.** Production characters wear catalogue hair cards; the hair system is not used by any
  production workflow, and no hair appears in a parity pair.
- **The head of a single preview frame is uncertain by up to a quarter** on a helmet with a glossy visor (§4.1): 16 samples
  hit or miss its small reflections. The gap between Blender 4.5.17 and 5.0.1 that this record first called a change of the
  visor is explained by the noise patterns they choose, not by how they draw it; the one frame of 2026-12-18 it was first
  seen in was not repeated with its seed.
- **Visual acceptance is outstanding.** Every image description here is agent inspection; the owner's acceptance of
  the Blender 5.0.1 look (brief §4.6) has not been given.
- **The ratios are SwiftShader against CPU Cycles at reduced profiles.** A different rasteriser (a GPU WebGL driver)
  could move Three.js values by small amounts (MSAA resolve, texture filtering); nothing here measures that.

## 8. Future migration and extension

- **A further backend plugs in behind the render-backend interface** (package X16 of Part VI and its decision record
  [ADR-046](adr/ADR-046-render-backend-interface.md), integrated in merge c59ebb8: the registry in
  `src/pipeline/render-backends/`): it reads the same scene contract, declares its capabilities, and the run, the
  scheduler, the frame persistence, the encode, QC, catalogue and delivery stay as they are. The stub-backend
  conformance test of that package (`tests/render-backends.test.ts`) is the evidence that no orchestration code has to
  change.
- **Cycles on a GPU** is the first and cheapest step up (theoretical here: no GPU on this machine, and renting one is a
  paid service that needs the owner's approval). The adapter already selects a GPU device when one is present
  (`cycles.device: "auto"` in `config/render.json`); the same commands (`cycles-sampling`, `lookdev-cycles`,
  `baseline`, `parity`) would measure it. `config/render-benchmarks.json` keeps a GPU speed-up of 10× as a labelled
  assumption, not a measurement.
- **Unreal Engine 5 or NVIDIA Omniverse** (paper evaluation only; neither can run here, both need a GPU, Unreal's
  licence has a revenue threshold): either would be an adapter from the scene contract, as Blender is. The natural
  interchange for Omniverse is OpenUSD; the mapping (set objects to prims, lights to UsdLux, the PBR presets to
  UsdPreviewSurface, identity models to UsdSkel) is in [../HYBRID_ARCHITECTURE.md](../HYBRID_ARCHITECTURE.md). Neither is
  proposed: the brief authorises the extensibility, not a migration or a paid dependency.
- **Migrating the films to Cycles** is not proposed: it would change the backend of ARCHIVE 001–003 (protected), and a
  final-tier Cycles film costs days on this machine (§5).
- **A Blender upgrade is a re-baseline.** This record is the measurement of the 4.5.17 → 5.0.1 switch; the next
  version change runs the same commands (§10.3) and re-records the gaps that move, with their cause, as §4.1 did.
- **What would make a Three.js gap closable without a new backend** is listed per gap in §4 and
  [../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md) (opt-in ambient occlusion per set, the physical falloff model, the
  in-scattering pass). Each is opt-in; activating one for new productions is the owner's decision after its QC gate.

## 9. What was inspected

Agent inspection of every image this record relies on (opened and described by the agent that ran the command; not the
owner's acceptance). Paths under `$FAE_OUTPUT_DIR` are scratch output (git-ignored, reproducible by the command of
§10); the sheets under `renderers/` are committed.

| Image | Configuration | Finding |
|---|---|---|
| [renderers/parity-hybrid-501.jpg](renderers/parity-hybrid-501.jpg) (from the M1 sheets) | M1: `testbed-hybrid-control` preview, S01 frame 30, S02 frame 30, S03 frame 66, Blender 5.0.1; columns Cycles as rendered, Cycles with the specification materials, Three.js, matte overlay (grey both, red Cycles only, green Three.js only) | the silhouettes coincide (IoU 0.97, 0.94, 0.96); the S02 tablet is green (in the Three.js matte only); the Three.js figures are brighter in all three shots, most on the seated backs of S01 and the walking S02 (the known ambient gaps); the S03 suits are greener in Cycles (bounce from the green screens) |
| [renderers/s02-head-4517-501.jpg](renderers/s02-head-4517-501.jpg) | M1 and M1b: S02 frame 30, head crop ×3; Cycles 4.5.17, Cycles 5.0.1, signed luminance difference ×20, Three.js | §4.1: on 5.0.1 the visor's bright points merge into a dimmer band and the dome top is darker; the suit differs by noise only |
| `$FAE_OUTPUT_DIR/testbed-hybrid-control/parity/20261218-214709/*_sheet.png` | M1, every pass of the `--lighting` mode per shot | the passes behave as their names say: `noambient` darkens the Three.js figures most (S02 head to 0.30 of Cycles), `direct` removes the green bounce on the S03 suits |
| `$FAE_OUTPUT_DIR/testbed-cinematic-reference/lookref/20261218-222451/look.jpg` | M3: the twelve reference scenes with their looks, Three.js beside Cycles, preview, middle frame | S04: Cycles draws a visible volumetric cone; S07: the background text is more blurred in Cycles; S08: Cycles' steam is brighter; S10: Three.js has its sky dome, Cycles a grey world (the dome is not exported, §7); S12: the Three.js figure is brighter. The same differences as the 4.5.17 sheet of 2026-12-06 described in [../REFERENCE_SCENES.md](../REFERENCE_SCENES.md) |
| `…/lookref/20261218-222451/before-after.jpg` | M3: per scene Three.js and Cycles without the look (legacy) and with it | with the look the two backends agree far more than without it (S05: teal against orange without, both warm with; S10: night against day without, both day with) |
| `$FAE_OUTPUT_DIR/testbed-reference-suite/baseline/20261218-234035/contact.jpg` | M5: reference suite S01–S05, Three.js beside Cycles review profile, frame 30 | S01 lab: Three.js draws haze cones under the ceiling lights, Cycles none and greener walls; S02 suit: Three.js brighter suit and backpack glow, Cycles darker with stool shadows; S03 helmet close-up: Three.js brighter visor and neck, Cycles a more reflective chrome ring; S04 metal and glass: Cycles cooler and hazier; S05 corridor: alike, Cycles' ceiling darker |
| [renderers/cycles-profiles-501.jpg](renderers/cycles-profiles-501.jpg) and crops of the same frames | M6: cinematic reference S01 and S08, frame 30, Cycles draft, review, high, production and the Three.js final tier | §6.2 |
| `$FAE_OUTPUT_DIR/testbed-cinematic-reference/lookdev-cycles/20261219-001533/*_pair.png` | M6 review: Cycles, Three.js procedural character, Three.js shared identity model | all three face the camera as the spec stages them; the procedural stand-in wears its own costume (untinted dark visor, chest plate and hose), the shared model matches Cycles' costume; in S08 Cycles has the lit steam behind the figure, both Three.js panels a dark background with a soft cone |
| [renderers/threejs-effects-final.jpg](renderers/threejs-effects-final.jpg) | M11 final: base, the absolute difference to the base ×4 for reflections, ambient occlusion and depth of field, all three | §6.1 |
| `$FAE_OUTPUT_DIR/testbed-material-parity/parity/20261220-075551/S0[1-3]_f0030_sheet.png` | M2: the three suits; Cycles with its own material, Cycles with the specification, Three.js | the two Cycles columns are alike in every row; Three.js draws the suits brighter (most the light-grey S01 suit), the ceiling black where Cycles lights it by bounce, visible spot cones, and a brighter reflection on the floor disc |
| [renderers/cycles-sampling-temporal-501.jpg](renderers/cycles-sampling-temporal-501.jpg) | M7 and M8 crops (above) | §6.2 |
| `$FAE_OUTPUT_DIR/_bench/sampling/20261220-084447/sheet.png` | M7: S05 frame 18 at 270×480, the eight settings side by side (identical, pixel for pixel, to the row of the first attempt `20261220-083101`) | at sheet size only the raw settings differ visibly: 16 samples grainy all over, 64 samples finely grainy; the denoised ones and the reference look alike |
| `$FAE_OUTPUT_DIR/_bench/temporal/20261220-085701/sheet.png` | M8: S01 frame 27 (the middle of the window) at 270×480, the seven settings and the reference | only the raw 16-sample frame differs visibly: grain over the whole frame, most visible on the dark ceiling and around the wall lamp |
| `$FAE_OUTPUT_DIR/testbed-cinematic-reference/lookdev/S0[17]_f0030.png` | M10a: Three.js `preview` (540×960), cinematic reference S01 and S07, frame 30 | S01: the researcher from behind and to the side, the visor reflecting the ceiling panels, a haze cone under the ceiling light (Three.js-only geometry, §7); S07: the operator's helmet behind a screen whose text ("…GRCV 2.1") is cut by the left edge, the researcher's helmet and shoulder large and defocused at the right edge |
| `…/testbed-cinematic-reference/stills/S0[78]_f0030.png` | M10b: Three.js `draft` (360×640), S07 and S08, frame 30 | S07: the same composition as the preview; S08: the dark-suited figure rim-lit from behind against a dark set, red rings at wrists and ankles; no steam veil (Three.js draws no in-scattering, §7) |
| `…/testbed-cinematic-reference/lookdev/exposure/S0[17]_f00{09,18,27}.png` | M10d: Three.js `draft`, three frames per shot | S01 evenly lit, the three frames alike; S07 a dark room in which the screens, the operator's helmet and the screen text read; the researcher's helmet edge in frame at the right (see M10c, §2) |
| [renderers/cycles-motion-blur-501.jpg](renderers/cycles-motion-blur-501.jpg) | M12 crop (above) | §6.2 |
| `$FAE_OUTPUT_DIR/_bench/motion-blur/20261220-104035/pair.png` | M12: the whole frame, shutter 0.5 beside shutter 0 | the same: only the walking figure differs, most at the feet |
| `$FAE_OUTPUT_DIR/testbed-hybrid-control/parity/20261221-035707/S0[12]_f0030_sheet.png`, `S03_f0066_sheet.png` | M1 (X20), a92e2de: Cycles as rendered, Cycles with the specification materials, Three.js | the pictures of M1: S01 the two seated suited figures from behind before the "TESTBED CONTROL" wall of green screens, their backs brighter and greyer in Three.js; S02 the walking researcher carrying the tablet, dark with cyan-tinted suit edges in Cycles, a light-grey suit, a visible wall and floor line and a lit tablet screen in Three.js; S03 the two figures behind the monitors, their suits greener in Cycles; the two Cycles columns alike in every shot |
| `…/testbed-material-parity/parity/20261221-051654/S0[1-3]_f0030_sheet.png` | M2 (X20): Cycles with its own material, Cycles with the specification, Three.js | as M2: the two Cycles columns alike in every row; Three.js draws the light-grey (S01), dark (S02) and blue-grey (S03) suits brighter, the ceiling black where Cycles lights it by bounce, visible spot cones and a brighter reflection on the floor disc |
| `…/testbed-cinematic-reference/lookref/20261221-054044/look.jpg` and `before-after.jpg` | M3 (X20): the twelve scenes with their looks, Three.js beside Cycles; per scene both backends without and with the look | the differences M3's sheets show: S04 a visible volumetric cone in Cycles, S07 the background text more blurred in Cycles, S08 brighter steam in Cycles, S10 the Three.js sky dome against Cycles' grey world, S12 a brighter Three.js figure; without the look S10 is night in Three.js and day in Cycles and S05 a cool white suit in Three.js against a warmer grey one in Cycles, with the look both backends are day in S10 and red-warm in S05 |
| the agent's crops of `…/lookref/20261221-054044/S01/cycles-look.png` and M3's (scratch, not kept) | X20 investigation (§4.2): S01 around the neck ring, ×4, X14 and X20 and their difference ×4, and with the Three.js frame for context | the one place the two Cycles frames differ visibly: in the gap between the helmet's lower rim and the neck ring a light patch is wider in X20; the rest of the crop is the same |
| `…/testbed-reference-suite/baseline/20261221-065716/contact.jpg` | M5 (X20): reference suite S01–S05, Three.js beside Cycles review profile, frame 30 | as M5: S01 lab with haze cones under the ceiling lights in Three.js, greener walls and no cones in Cycles; S02 a brighter suit with a glowing backpack in Three.js, a darker suit and stool shadows in Cycles; S03 brighter visor lights and neck ring in Three.js, a more reflective chrome ring in Cycles; S04 cooler and hazier in Cycles; S05 alike, the ceiling darker in Cycles |

## 10. Runs, fingerprints and how to re-check

### 10.1 Runs

Every run of this record, on scratch copies of the testbeds (`FAE_PROJECTS_DIR`, `FAE_OUTPUT_DIR` under the
worktree's `output/_scratch`), one at a time under the shared check and heavy-lane locks. *History*: whether the run
wrote its line to `docs/benchmarks/history.jsonl` (the test of this page checks those lines). *Load*: the 1-minute load
average when the run started and when it ended (other agents' checks and renders ran beside these). *Commit*: the head
the run measured (`dirty` noted when the tree had an uncommitted change).

| Step | Command (`npx tsx src/cli/…` unless shown) | Run | Blender | History | Commit | Load | Minutes |
|---|---|---|---|---|---|---|---|
| M1 | `parity.ts testbed-hybrid-control preview S01:1 S02:1 S03:2.2 --lighting` | `20261218-214709` | 5.0.1 | yes | a776401 | 2.98 → 2.93 | 28.4 |
| M1b | the same for `S02:1` with `FAE_BLENDER` set to Blender 4.5.17, `--no-history` (diagnosis, §4.1) | `20261218-230021` | 4.5.17 | no | c034469 (dirty: M3's history line and the record draft, committed in e3c6be9 half a minute after this run started) | 3.65 → 2.58 | 7.4 |
| M1c | the same for `S01:1 S03:2.2` on Blender 4.5.17, `--no-history` | `20261218-232120` | 4.5.17 | no | e3c6be9 (the head when it started; the run wrote no report to confirm it) | 2.90 → — | about 10: S01 finished (its values are in the run's log), the run was stopped before S03 when its queue was restarted, and wrote no report |
| M3 | `lookref.ts testbed-cinematic-reference --lights=S01,S05,S09` | `20261218-222451` | 5.0.1 | yes | a776401 (dirty: the uncommitted M1 history line) | 2.98 → 3.65 | 35.5 |
| M4 | `reference-library.ts check <M3 run dir>` | of M3 | 5.0.1 | no | e3c6be9 | 2.90 | under 1 |
| M5 | `baseline.ts testbed-reference-suite --frames 3` | `20261218-234035` | 5.0.1 | yes | 4497c4a | 4.21 → 4.49 | 8.1 |
| M6 | `lookdev-cycles.ts testbed-cinematic-reference draft S01:1 S08:1` | `20261218-235944` | 5.0.1 | no (the tool writes none) | c607cfa | 4.01 → 3.43 | 1.8 |
| M6 | the same at `preview` (Cycles review profile) | `20261219-001533` | 5.0.1 | no | c607cfa | 3.09 → 3.23 | 2.7 |
| M6 | the same at `high` | `20261219-001901` | 5.0.1 | no | c607cfa | 3.31 → 3.04 | 5.7 |
| M6 | the same at `final` (Cycles production profile), first attempt: S01 finished (312.99 s per frame), stopped by a container restart before S08 | `20261219-002445` | 5.0.1 | no | c607cfa | 3.04 → — | — |
| M6 | the same at `final`, again | `20261220-062014` | 5.0.1 | no | 639c203 | 1.70 → 3.50 (7.75 at its highest, sampled) | 23.2 |
| M11 | `bench-render.ts final --project testbed-cinematic-reference --shots S01,S03,S07,S08` | `20261220-065815` | — | no (the tool writes its report only) | 639c203 | 2.88 → 1.53 | 16.8 |
| M11 | the same at `preview` | `20261220-072935` | — | no | 639c203 | 1.70 → 1.95 | 9.4 |
| M2 | `parity.ts testbed-material-parity preview` | `20261220-075551` | 5.0.1 | yes | 1417a0c | 4.97 → 3.51 | 19.8 |
| M7 | `cycles-sampling.ts testbed-cinematic-reference S05` | `20261220-083101` | 5.0.1 | no: exit 1 after every setting was measured and `report.json` written (one shot gave `vstack=inputs=1`, which ffmpeg refuses; fixed by this package in d29b648: `stackArgs` in `src/lib/media/ffmpeg.ts`, `tests/image-stack.test.ts`) | a7b95be | 2.39 → 4.39 | 10.6 |
| M7 | the same, again after the fix | `20261220-084447` | 5.0.1 | yes | d29b648 | 1.91 → 6.00 | 11.2 |
| M8 | `cycles-temporal.ts testbed-temporal-reference S01 --frames=6`, first attempt: stopped by the agent in its first minute, before rendering, when M7 showed the one-shot defect it shared (run directory `20261220-084237`, no report) | — | 5.0.1 | no | a7b95be | 1.74 | under 1 |
| M8 | the same after the fix | `20261220-085701` | 5.0.1 | yes | dfb93a0 | 3.63 → 4.21 | 26.2 |
| M9 | `build-cache-bench.ts testbed-cinematic-reference S01` | `20261220-093714` | 5.0.1 | yes | 1402eac | 2.18 → 3.40 | 3.6 |
| M10a | `lookdev.ts testbed-cinematic-reference preview S01:1 S07:1` (Three.js) | — | — | no (writes stills only) | 8f0e85b | 2.42 → 2.45 | 0.3 |
| M10b | `npm run fae -- stills testbed-cinematic-reference S07:1 S08:1 --quality draft` | — | — | no | 8f0e85b (4e8531e, a record-only commit, landed during the run) | 2.45 → 2.49 | 0.5 |
| M10c | `npm run fae -- framing testbed-cinematic-reference --shot S01,S07` (exit 1: S07 researcher, §2) | — | — | no | 4e8531e | 2.82 → 2.67 | 0.1 |
| M10d | `npm run fae -- exposure testbed-cinematic-reference --shot S01,S07 --quality draft` | — | — | no | 4e8531e | 2.67 → 2.54 | 0.3 |
| M13 | `renderer-compare.ts --quick --reuse=<M2 run>,<M3 run>,<M5 run>` (renders the hybrid parity afresh: `20261220-095808`, its own history line; the reference check on the M3 run) | `20261220-095807` | 5.0.1 | yes (and the parity child's) | 4e8531e | 3.16 → 2.65 | 38.8 |
| M12 | `m12-motion-blur.mts` (the agent's scratch script: one scene contract of `testbed-temporal-reference` S01 at `preview`, rendered with `render_contract.py` at frame 30 with the look's shutter and with shutter 0), first attempt: exit 1 after the build, because the script copied the contract without the set file it names relative to itself (an error of the script, not of the adapter) | `20261220-095729` | 5.0.1 | no (the script writes none) | 4e8531e | 2.62 → 3.16 | 0.6 |
| M12 | the same, the script corrected | `20261220-104035` | 5.0.1 | no | 23ac68a | 1.46 → 3.91 | 3.1 |
| M13 (X20) | `renderer-compare.ts --quick` (package X20, §10.2), first attempt: the new worktree has no MakeHuman assets and `FAE_MAKEHUMAN_DIR` was not set, so the identity models could not be built; both parity steps stopped with "no shared model", the lookref step wrote no report and the reference check failed on it, and the agent stopped the run about a minute after it started, during the baseline step (run directory `20261221-035200`; no history line, nothing used) | — | 5.0.1 | no | a92e2de | 3.80 | under 2 |
| M13 (X20) | the same with `FAE_MAKEHUMAN_DIR` set (the 21 pinned MakeHuman files checked against `scripts/fetch-makehuman.sh` first), without `--reuse`: renders M1, M2, M3 and M5 afresh and runs M4 on its M3; each step writes its own history line | `20261221-035706` | 5.0.1 | yes (and the four steps') | a92e2de | 9.13 → 3.91 | 191.3 |
| M1 (X20) | step of M13 (X20): `parity.ts testbed-hybrid-control preview S01:1 S02:1 S03:2.2 --lighting`; the identity models built afresh (44, 32 and 34 s) | `20261221-035707` | 5.0.1 | yes | a92e2de | 9.13 → 6.78 | 79.8 |
| M2 (X20) | step of M13 (X20): `parity.ts testbed-material-parity preview` | `20261221-051654` | 5.0.1 | yes | a92e2de (dirty: the uncommitted history line of M1 (X20) and this record's draft) | 6.78 → 6.46 | 23.8 |
| M3 (X20) | step of M13 (X20): `lookref.ts testbed-cinematic-reference preview --lights=S01,S05,S09` | `20261221-054044` | 5.0.1 | yes | a92e2de (dirty, as M2 (X20)) | 6.46 → 3.75 | 76.5 |
| M4 (X20) | step of M13 (X20): `reference-library.ts check <M3 (X20) run dir>` | of M3 (X20) | 5.0.1 | no | a92e2de (dirty) | 3.75 | under 1 |
| M5 (X20) | step of M13 (X20): `baseline.ts testbed-reference-suite preview --frames 3` | `20261221-065716` | 5.0.1 | yes | a92e2de (dirty) | 3.75 → 3.91 | 11.1 |

M1 measures S03 at 2.2 s (frame 66), not at 1 s as the plan listed it: frame 66 is the frame the S03 gaps of §4.1
were recorded on (the 4.5.17 hybrid run `20261206-165007`, [../BENCHMARKING.md](../BENCHMARKING.md)), and frame 30 is a
different picture whose values do not compare with them (the 4.5.17 run `20261206-161736` measured S03 at frame 30:
total `luminanceRatio` 1.365 against 1.451 at frame 66).

### 10.2 Fingerprints

What the 5.0.1 runs measured. A later head compares the runtime bundle and the Cycles adapter source
(`cyclesSourceHash`) with the *Value* column: equal means the measurements here still describe the code; a different
value means M1–M5 run again (PLAN, package X14 rule). The runtime source hash is recorded, not compared: it is read over
the files of its source folders, git-ignored ones included, so the Python bytecode caches that a run of the Python tests
writes under `src/engines/character/` change it without a change of the code (measured at the X14 head:
`1dc5c9b045090f5e` with the caches present, `d6b466db651deabe` without them).

*Value* is what M1–M5 measured when they ran again at a92e2de (package X20; the X20 rows of §10.1); *Earlier value* is
what every run of X14 measured (the other rows of §10.1). The measurements that were not due again (M6–M12: costs and
effects, §5.1, §5.3, §6) describe the code of the earlier value.

| Fingerprint | Value | Earlier value | Where it is read |
|---|---|---|---|
| runtime bundle | `aea9bf3649d1a0ef` | `0949dcaa9ee0637c` | second field of `dist/runtime/.build-hash` after `ensureRuntimeBuilt` |
| runtime source | `3bea94ff8a8532e4` | `d6b466db651deabe` | first field of `dist/runtime/.build-hash`; `fingerprints.threejsRuntime` of the history lines |
| Cycles adapter source | `7890af2b41cff3ef` | `a033cd3796728c8d` | `cyclesSourceHash()`; `fingerprints.cyclesAdapter.source` |
| Cycles asset pins | `9121b649cfd1be7c` | `9121b649cfd1be7c` | `cyclesAssetPinsHash()`; `fingerprints.cyclesAdapter.assets` |

**M1–M5 were run again at a92e2de (package X20, 2026-12-21).** Two compared fingerprints had moved since X14 (the note
of package X19 after it): the runtime bundle, because the Dependabot update to vite 8.4.4 and rolldown 1.5.0 changed
what the bundler writes, not the bundle's source (X19 built the measured commit's source with the old and the new
dependencies and got `0949dcaa9ee0637c` and `aea9bf3649d1a0ef`; [SCENARIOS.md](SCENARIOS.md) §11); and
`cyclesSourceHash`, twice: to `83ed5e8e6913d032` by 037cc18 (stage labels), which changed only the module docstring of
`builder.py`, then to `7890af2b41cff3ef` by f903f9d, which changed `render_contract.py` (the set export notes no longer
overwrite the frame count; cycles 0.8.3). The Cycles asset pins did not move. By the rule above, X20 ran
`renderer-compare.ts --quick` without `--reuse` (M13 (X20), which renders M1, M2, M3 and M5 afresh and runs M4 on its
M3; run `20261221-035706`). The result: exit code 0 after 191 minutes; every property of §3 has the status it had in
X14's suite run `20261220-095807` (no `regression`, `new`, `changed` or `error`); all ten gaps of §4.1 are *known* and
parity's total pair is acceptable; the reference check matches 12 of 12 scenes (§4.2). The values moved only within
the build noise of the rebuilt identity models and Blender scene builds (§4.1, §4.2), and the costs of M5 rose with the
load on the machine, not with the code (§5.2). The *Value* column is therefore what the current code measures.

### 10.3 How to re-check

Every run of §10.1 but M12 is one command of the repository; run them on scratch copies of the testbeds (`FAE_PROJECTS_DIR`, `FAE_OUTPUT_DIR`
outside `projects/` and `output/`), one Blender at a time, and record `cat /proc/loadavg` beside every timing.

1. **The fingerprints first.** If the runtime bundle or `cyclesSourceHash` differs from §10.2, M1–M5 run again; if
   only the Blender version differs (`config/blender.json`), all of §10.1 runs again (a Blender upgrade is a
   re-baseline, §8).
2. **The suite.** `npx tsx src/cli/renderer-compare.ts --quick` runs M1–M5 and writes the §3 table
   (`--reuse=<run dir>,…` reads runs made separately instead of rendering them again). Exit code 0 means every step
   reported and parity's total pair is acceptable.
3. **A parity verdict.** `npx tsx src/cli/parity.ts --verdict=<run dir>` classifies a run against the current
   `config/parity-known.json` without rendering. A `regression` or `new` category is investigated to a cause (the
   same commit on the previous Blender with `FAE_BLENDER`, as §4.1 did); it is never absorbed by a limit, and an entry
   is re-recorded only with its cause and a link to the section that shows it.
4. **The reference scenes.** `npx tsx src/cli/reference-library.ts check <lookref run dir>`: *matches* for every
   scene, or the deviations it prints.
5. **The costs and effects** (§5, §6): `bench-render`, `lookdev-cycles` (four profiles), `cycles-sampling`,
   `cycles-temporal`, `build-cache-bench`, with the arguments of §10.1; their history lines in
   `docs/benchmarks/history.jsonl` are comparable with the ones cited here when machine, software and fingerprints
   match ([../BENCHMARKING.md](../BENCHMARKING.md)). Motion blur (M12) has no command here: the agent's scratch
   script built one scene contract as `lookdev-cycles` does and rendered the same frame with `render_contract.py`
   twice, once as built and once with the contract's `look.shutter` set to 0 (the set file copied beside each copy of
   the contract). A shutter variant in a committed tool would make this step repeatable; it is not part of this record.
6. **The pictures.** Open the sheets the commands write and compare them with §9; a description is agent inspection
   until the owner accepts it.
