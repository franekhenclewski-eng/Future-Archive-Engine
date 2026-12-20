# Renderers: the Part VI record (Three.js and Cycles on Blender 5.0.1)

The closing record of the renderer evaluation (brief §4.3–§4.6): which backend produces the films, what each backend
is for, what must match between them and what may differ, what they cost, which effects are worth their cost, what
cannot be done here, and how a further backend would be added. Every number names the run that produced it
([§10](#10-runs-fingerprints-and-how-to-re-check)); the instrument that runs the comparisons is described in
[RENDERER_COMPARISON.md](RENDERER_COMPARISON.md).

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
[engine-evaluation/README.md](../engine-evaluation/README.md) §4): ⟨perf-summary⟩ Cycles is the quality ceiling for the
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
| Interactive previews | not provided: the runtime runs headless in Chromium and has no viewer | — | — | ⟨M10 interactive⟩ |
| Real-time scene inspection | provided per frame, not in real time: `RuntimeSession.inspect` reports what the camera sees of each character (framing QC, preflight) | `npm run fae -- framing <id> --shot S01,S07` | M10c | ⟨M10c⟩ |
| Lightweight visualization | the draft tier (360×640, no ambient occlusion, no depth of field) | `npm run fae -- stills <id> S07:1 S08:1 --quality draft` | M10b | ⟨M10b⟩ |
| Character and asset previews | procedural characters, or the shared identity model (`FAE_CINEMATIC_IDENTITIES=1`) beside the Cycles build | `npx tsx src/cli/lookdev-cycles.ts <id> <quality> S01:1` (third panel: the shared model) | M6 | ⟨M6 role⟩ |
| Shot composition | look-dev stills and the exposure preview | `npx tsx src/cli/lookdev.ts <id> preview S01:1 S07:1`; `npm run fae -- exposure <id> --quality draft` | M10a, M10d | ⟨M10a/d⟩ |
| Material previews | the same material specification drawn by both backends | `npx tsx src/cli/parity.ts testbed-material-parity preview` (material and renderer pairs) | M2 | ⟨M2 role⟩ |
| Debug visualization | object-ID mattes, shadow plates, one light group at a time, the additive effects removed | `parity` matte overlay; `lookref --lights=…` solo groups | M1, M3 | ⟨M1/M3 role⟩ |
| Production review | the production renderer: every tier of every film, and the preview and poster of each registered version | `npm run fae -- produce <id> --quality preview` | not here | not run by this package: the testbed films of the rehearsals (queue slots Q1, Q6) and the scenario runs of package X19 are its evidence; this record measures stills and short frame ranges only |

Cycles' role: the per-shot quality backend (opt-in), the reference for light transport in the comparison suite
(parity, lookref, reference library), and the builder of the shared identity models that Three.js draws
(`identity_asset.py`). It never renders an ARCHIVE shot.

## 3. What must match and what may differ

The eighteen properties of brief §4.4 as the comparison suite holds them (`RENDERER_PROPERTIES` in
`src/pipeline/renderer-comparison.ts`; how a row's status is read: [RENDERER_COMPARISON.md](RENDERER_COMPARISON.md)).
The status is the one `renderer-compare --quick` gave over the runs of §10 (M13); the last column says what that
status rests on at Blender 5.0.1.

⟨M13 table⟩

## 4. Known differences

### 4.1 Known parity gaps

Every entry of `config/parity-known.json` (a failure of a parity limit with an explained cause; the limits are never
edited). *Recorded* is the entry as committed; *4.5.17* the last value measured with Blender 4.5.17 (the recorded runs
of December 5–6, before the role switch to 5.0.1 on 2026-12-06); *5.0.1* the value of this record's run and the
category parity gave it **when it ran** (against the file as it was then). The three head entries with a 5.0.1 run in
the recorded column were re-recorded by this package with their cause (below); the limits did not move.

⟨gap table⟩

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
differs only by sampling noise (red and green speckle of both signs). Which change of Blender 5.0 does this is not
identified (it would need a Blender-side probe of the helmet materials, which this package does not own); the
classification is: a difference of the production Blender version, not of Part VI code, so the gaps are re-recorded
with that cause and nothing is fixed. The Three.js side of every head gap is the cause recorded before (unoccluded
hemisphere and probe ambient; the `noambient` experiment of M1 brings S01's renderer head ratio to 1.003; S02's falls to
0.304, so the walking figure's head is lit almost only by that ambient in Three.js).

![S02 head: Cycles 4.5.17, Cycles 5.0.1, their difference, Three.js](renderers/s02-head-4517-501.jpg)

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
surfaces, Cycles brighter still) and S04 figure (0.41 → 0.43), and the colour difference of S03's reflective region
(ΔE 8.14 → 8.28). The 5.0.1 run of 2026-12-06 (`20261206-210449`, commit 8c31f03) and this one agree to the second
decimal in every cell: twelve days of Part V and Part VI code did not move a reference scene. The reference check of
this run against the library (M4) reports *matches* for all twelve scenes. The per-scene causes of the large ratios
(S08 steam, S12 night exterior, S05 emergency light) are in [../REFERENCE_SCENES.md](../REFERENCE_SCENES.md) and
unchanged.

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

⟨performance⟩

## 6. Image quality: contribution, cost and decision per effect

⟨effects⟩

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
  cones, glow sprites and particles are Three.js only; per-frame post controls (`post.flash`, `post.glitch`,
  `post.fade`) are not applied to Cycles frames; no image-based lighting from an HDRI and no light linking in the
  contract (neither backend uses them).
- **Hair is not compared.** Production characters wear catalogue hair cards; the hair system is not used by any
  production workflow, and no hair appears in a parity pair.
- **The Blender 5.0.1 visor change is classified, not explained to a line of Blender code** (§4.1).
- **Visual acceptance is outstanding.** Every image description here is agent inspection; the owner's acceptance of
  the Blender 5.0.1 look (brief §4.6) has not been given.
- **The ratios are SwiftShader against CPU Cycles at reduced profiles.** A different rasteriser (a GPU WebGL driver)
  could move Three.js values by small amounts (MSAA resolve, texture filtering); nothing here measures that.

## 8. Future migration and extension

- **A further backend plugs in behind the render-backend interface** (package X16 of Part VI and its decision record
  ADR-046, integrated separately from this record): it reads the same scene contract, declares its capabilities, and
  the run, the scheduler, the frame persistence, the encode, QC, catalogue and delivery stay as they are. The
  stub-backend conformance test of that package is the evidence that no orchestration code has to change.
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

⟨inspected⟩

## 10. Runs, fingerprints and how to re-check

### 10.1 Runs

⟨runs⟩

### 10.2 Fingerprints

What the 5.0.1 runs measured. Package X19 compares these with its closing head: equal means the measurements here still
describe the code; a different runtime or adapter source means M1–M5 run again (PLAN, package X14 rule).

| Fingerprint | Value | Where it is read |
|---|---|---|
| runtime bundle | `0949dcaa9ee0637c` | second field of `dist/runtime/.build-hash` after `ensureRuntimeBuilt` |
| runtime source | `d6b466db651deabe` | first field of `dist/runtime/.build-hash`; `fingerprints.threejsRuntime` of the history lines |
| Cycles adapter source | `a033cd3796728c8d` | `cyclesSourceHash()`; `fingerprints.cyclesAdapter.source` |
| Cycles asset pins | `9121b649cfd1be7c` | `cyclesAssetPinsHash()`; `fingerprints.cyclesAdapter.assets` |

### 10.3 How to re-check

Every run of §10.1 is one command; run them on scratch copies of the testbeds (`FAE_PROJECTS_DIR`, `FAE_OUTPUT_DIR`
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
   match ([../BENCHMARKING.md](../BENCHMARKING.md)).
6. **The pictures.** Open the sheets the commands write and compare them with §9; a description is agent inspection
   until the owner accepts it.
