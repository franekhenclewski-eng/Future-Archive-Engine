# Render baseline — reference scene suite

A fixed set of five frames, rendered by both backends with the settings that produced them, their cost and their
memory. It is the reference against which later rendering changes (either backend) are measured: re-run it, compare
the frames and the numbers, and say what moved.

```bash
npx tsx src/cli/baseline.ts testbed-reference-suite preview          # every shot at 1 s
npx tsx src/cli/baseline.ts testbed-reference-suite preview S04:1    # one shot
```

Output: `output/testbed-reference-suite/baseline/<run>/` — both frames per shot, a side-by-side sheet per shot,
`contact.jpg` and `baseline.json` (settings, timings, memory, warnings). Nothing in a production changes; the tool
reads the spec and renders stills. It uses Blender (one process at a time) and the Three.js runtime, and ignores
the Cycles feature flag (Cycles always runs here).

Recorded run: `20261205-070614` (preview quality). Contact sheet (each pair: Three.js left, Cycles right; S01–S05):

![baseline contact sheet](render-baseline-contact.jpg)

## The suite (`testbeds/testbed-reference-suite`)

Existing sets and identities only; nothing was modelled for it. Every shot is `backend: threejs` in the spec (the
baseline tool renders Cycles itself); `fae validate` passes with 12 warnings that are expected for a testbed
(no narration, single-shot scenes).

| Shot | What it tests | Set / lighting preset | Lens | Cast |
|---|---|---|---|---|
| S01 | Laboratory interior, empty, wide: set geometry, practical lights, floor reflections | lab-interior / work | 24 mm | — |
| S02 | Character in a protective suit, full figure, three-quarter back | control-center / operations | 35 mm | operator |
| S03 | Helmet with a transparent, reflective visor, close-up | lab-interior / work | 85 mm | security |
| S04 | Metal and glass: containment partition and lit specimen tanks | biotech-lab / clean | 28 mm | — |
| S05 | Service corridor with fog and haze under bulkhead lamps | service-corridor / normal | 28 mm | — |

## Settings

Machine: 4 vCPU (Intel Xeon @ 2.10 GHz), 16 GB RAM, no GPU. Three.js 0.187 in headless Chromium on SwiftShader;
Blender 4.5.17 LTS, Cycles on CPU.

| | Three.js (`QUALITY.preview`) | Cycles (profile `review`, used for preview) |
|---|---|---|
| Resolution | 540 × 960 | 540 × 960 (resolution scale 0.5) |
| Sampling | MSAA 2 | 16 samples, adaptive threshold 0.05, OpenImageDenoise |
| Shadows | shadow maps 1024², only lights marked `castShadow` (1–3 per shot) | every light casts shadows (ray traced) |
| Ambient occlusion | off at preview (on at final) | path traced (implicit) |
| Reflections | environment map | path traced, 6 bounces max |
| Depth of field | per shot (off in all five) | per shot (off in all five) |
| Fog / volumetrics | exponential fog + haze light cones (custom shader) | volume scatter in the room, step rate 4; haze cones left out |
| Ambient | ambient probe (light probe from the scene) | the same probe per frame, carried in the scene contract |
| Colour | sRGB output, ACESFilmic, exposure = lighting × post, shared grade + bloom | AgX, look "Medium High Contrast", exposure = log2(exposure / 0.6), bloom as compositor glare |
| Motion blur | none | off |

Per shot (from `baseline.json`): exposure 1.2 everywhere; fog density S01/S03 0.035, S02 0.018, S04 0.012, S05
0.028; lights S01/S03 14 (3 shadowed in Three.js), S02 62 (1), S04 22 (2), S05 19 (2).

## Timings and memory

One frame (frame 30), wall clock on the machine above. "first frame" includes Three.js shader compilation;
"next frame" is frame 31 in the same session (the steady per-frame cost of a film render).

| Shot | Three.js load | first frame | next frame | Chromium RSS | Draw calls | Triangles | Cycles build | Cycles frame | Cycles wall | Blender peak RSS |
|---|---|---|---|---|---|---|---|---|---|---|
| S01 lab | 2.0 s | 2.4 s | 0.5 s | 741 MB | 679 | 128 k | 1.8 s | 33.2 s | 36 s | 1011 MB |
| S02 suit | 1.9 s | 16.5 s | 2.6 s | 910 MB | 722 | 379 k | 43.5 s | 39.1 s | 83 s | 1873 MB |
| S03 visor | 2.4 s | 3.6 s | 1.1 s | 890 MB | 738 | 338 k | 43.3 s | 44.2 s | 88 s | 1711 MB |
| S04 metal/glass | 1.8 s | 3.8 s | 0.5 s | 836 MB | 560 | 110 k | 1.3 s | 43.0 s | 45 s | 968 MB |
| S05 corridor | 1.6 s | 2.6 s | 0.5 s | 830 MB | 410 | 85 k | 1.4 s | 30.7 s | 33 s | 944 MB |

Run-to-run spread, against the previous run `20261205-064256` (same code apart from the second frame): Cycles
frames within −9 % … +6 % (S04 47.2 → 43.0 s), Three.js first frames within 0.5 s, Chromium memory within 4 %, Blender peak memory within 0.5 %.

Where the time goes:

- **Cycles build** is the character: 40.8 s (operator) and 41.2 s (security) of the 43 s, the set itself 1.2–2.4 s.
  The procedural builder rebuilds the identity in every Blender process (docs/PERFORMANCE.md, optimization review,
  "Scene initialization"; reusing a built character across processes is not done).
- **Three.js first frame** carries the one-off shader compilation and upload on SwiftShader: 16.5 s in the
  62-light control centre (Three.js compiles its lit shaders per light configuration; the light count is the
  likely cause, not isolated here) against 2.4–3.8 s elsewhere; once compiled a frame costs 0.5–2.6 s.
- **Cycles frame** 31–44 s at 16 samples; S04 (glass, transmission) and S03 (visor, close-up) are the slowest.
- **Memory**: Blender peaks at ~1 GB for a set alone and ~1.7–1.9 GB with a character; Chromium (all processes)
  740–920 MB. The machine has 16 GB, so one of each at a time leaves ample room.

## Cold and warm runs, Part 1 (2026-12-05)

`src/cli/baseline.ts` now separates the first frame from the steady state (median of `--frames N` − 1 further
frames; Cycles renders the frame and the next one). It also records the software and the cache state each run
started from, and appends one line per run to `docs/benchmarks/history.jsonl`. Earlier runs stay in that file
unchanged; the three runs above were imported into it without software or cache data.

Runs `20261205-104031` (cold) and `20261205-104958` (warm), back to back, same code. Software: Node v22.23.5,
Three.js r187, Chromium 158.0.8127.36, Blender 4.5.17. Both runs were recorded with `dirty: true`: the testbed's
production history had uncommitted run entries, and no source file differed.

| Cache | Cold run | Warm run |
|---|---|---|
| Runtime bundle (vite build of the Three.js runtime) | rebuilt: 3.2 s (stamp removed before the run) | reused: 8 ms (hash check) |
| Identity models (shared GLB per cinematic identity) | reused: 117 ms | reused: 104 ms |

Building an identity model cold costs a Blender run per identity. It was not timed here, because removing the
models would also rebuild them for every other tool.

| Shot | Three.js load (cold / warm) | first frame | steady frame | Chromium RSS | Cycles build | Cycles frame 30 | Cycles frame 31 | Blender peak RSS |
|---|---|---|---|---|---|---|---|---|
| S01 lab | 2.2 / 1.9 s | 2.8 / 2.6 s | 0.5 / 0.5 s | 745 / 742 MB | 1.9 / 2.2 s | 34.3 / 36.8 s | 33.9 / 33.3 s | 1021 / 1029 MB |
| S02 suit | 2.4 / 2.4 s | 17.9 / 18.3 s | 2.7 / 2.6 s | 874 / 879 MB | 46.4 / 48.9 s | 43.6 / 41.3 s | 37.3 / 34.3 s | 1880 / 1881 MB |
| S03 visor | 2.2 / 2.0 s | 4.0 / 3.8 s | 1.0 / 1.0 s | 902 / 898 MB | 47.3 / 45.9 s | 45.0 / 45.7 s | 42.6 / 44.1 s | 1720 / 1722 MB |
| S04 metal/glass | 2.1 / 1.9 s | 4.3 / 4.3 s | 0.5 / 0.5 s | 844 / 821 MB | 1.5 / 1.5 s | 44.3 / 47.5 s | 44.7 / 44.9 s | 972 / 973 MB |
| S05 corridor | 1.6 / 1.9 s | 2.7 / 2.9 s | 0.5 / 0.5 s | 828 / 830 MB | 1.2 / 1.1 s | 29.5 / 30.5 s | 29.3 / 29.6 s | 950 / 946 MB |

What this shows:

- **Cache state matters little on this machine.** A cold runtime costs 3.2 s once per process tree, and nothing
  else. Per-shot figures differ between the two runs by no more than the run-to-run spread (Cycles frames −5 % …
  +7 %).
- **First frame against steady state.**
  - Three.js: the first frame costs 2.6–18 s and later frames 0.5–2.7 s. The first frame includes shader
    compilation, so a film render pays it once per shot load, not per frame.
  - Cycles: frame 31 costs between 1 % more and 17 % less than frame 30. S02 gains most (BVH and kernel set-up
    in the 62-light control centre).
- **Against the first baseline** (`20261205-064256` / `070614`, table above): every value is within the same
  spread. The Part 1 changes add no cost to these production paths: contact model 2 is off, and the matte and
  lighting passes are parity-only.
- VRAM: not measurable (no GPU); recorded as such in every history line.

The contact sheet of the warm run was inspected and matches the earlier runs: same framing, materials and
lighting in both backends.

**Output unchanged by Part 1 (pixel comparison against `20261205-070614`):**
- Three.js: all five frames are byte-identical.
- Cycles, S01, S04 and S05: pixel-identical; only the PNG encoding differs.
- Cycles, S02 and S03: mean absolute difference 0.000–0.005 levels, at most 5 levels on single pixels. This is
  the same as between the two runs before Part 1 (`064256` and `070614`: up to 0.005 mean, 7 maximum), which is
  Cycles' multi-threaded run-to-run noise.

## Blender 5.0.1, Stage III Part VI (global stage 4)

M5: `npx tsx src/cli/baseline.ts testbed-reference-suite --frames 3`, run `20261218-234035` (commit 4497c4a, load
4.21 → 4.49), on Blender 5.0.1, against the warm 4.5.17 run `20261205-104958` above, both with warm identity models.
Cycles at the preview profile: the sum of the five first frames (frame 30) 201.8 → 185.3 s, of the next frames
186.2 → 189.0 s; Blender peak memory +1 to +4 %. Single shots move both ways by more than the sums do (S01 slower, S04
faster), so Cycles 5.0.1 costs the same per frame as 4.5.17. The Three.js next frame is 15–24 % faster, on a faster host
(2.30 against 2.10 GHz); Three.js does not involve Blender. The Cycles scene build of S02 and S03 fell from 46–49 s to
16–26 s because of the scene-build cache ([PERFORMANCE.md](PERFORMANCE.md)), not because of Blender. The per-shot table
and its reading are in [production/RENDERERS.md](production/RENDERERS.md) §5.2; the tables above stay as measured on
4.5.17.

X20 ran M5 again at a92e2de (run `20261221-065716`, 2026-12-21, the last step of the suite run `20261221-035706`; load
3.75 → 3.91 over the step after three hours of the suite beside other work, on a host reported at 2.10 GHz). The frames
cost more in all but one case (S01's Cycles next frame, 47.06 → 42.25 s): the Cycles first-frame sum 185.3 → 264.0 s
(+42 %), the next-frame sum 189.0 → 260.3 s (+38 %), the Three.js next frames +37 to +62 %. The five scene contracts are byte-identical to M5's and the Cycles frames of S01, S04 and S05
pixel-identical (S02 and S03, which draw rebuilt identity models, at 67–74 dB), so the rise is the machine, not the
code. Blender's peak memory is within 1 % of M5's. The M5 figures above stay the 5.0.1 cost record; a quiet re-run was
not done (NOT TESTED).

## Limitations of this baseline

- One frame per shot at preview quality: no motion, no final-quality features (AO, Cycles `final` profile).
- Timings are single runs on a shared cloud VM; expect ±10 % between runs. Compare trends, not single seconds.
- The JS heap figure (`jsHeapMb`, 48 MB everywhere) is Chromium's bucketed `performance.memory`, not a measurement;
  use `chromiumRssMb` (sum of the resident memory of all Chromium processes; shared pages are counted per process,
  so it is an upper bound).
- Known backend differences visible on the sheet, all documented, none fixed here:
  - tone mapping ACES (Three.js) vs AgX (Cycles): near-white materials are brighter in Three.js (doc 09 §9.2.3);
  - Three.js shadows only the lights marked `castShadow`, Cycles shadows every light: in the 62-light control
    centre Cycles characters are darker (doc 09 §9.2.4). Part 1 measured this as the largest single cause of the
    luminance and colour gap; the second is Three.js' unoccluded ambient, and tone mapping is not a cause (doc 09
    §9.2.6);
  - the haze light cones (S01, S03, S04, S05) are a Three.js shader and are left out of Cycles by design; Cycles
    has its fog volume instead (export notes in the report);
  - the Cycles frames have no ArchiveGradeShader (grain, vignette, tint).
- (Resolved in Part 1.) The validator did not check a character's floor height against raised set surfaces: S02
  first put the operator inside the raised operations tier and had to be restaged by hand. `fae validate` now
  checks every `at` and walk path against the shared floor data (`render/library/floors.ts`, `story/ground.ts`);
  `tests/ground.test.ts` keeps this case as a regression.
