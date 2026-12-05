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

## Limitations of this baseline

- One frame per shot at preview quality: no motion, no final-quality features (AO, Cycles `final` profile).
- Timings are single runs on a shared cloud VM; expect ±10 % between runs. Compare trends, not single seconds.
- The JS heap figure (`jsHeapMb`, 48 MB everywhere) is Chromium's bucketed `performance.memory`, not a measurement;
  use `chromiumRssMb` (sum of the resident memory of all Chromium processes; shared pages are counted per process,
  so it is an upper bound).
- Known backend differences visible on the sheet, all documented, none fixed here:
  - tone mapping ACES (Three.js) vs AgX (Cycles): near-white materials are brighter in Three.js (doc 09 §9.2.3);
  - Three.js shadows only the lights marked `castShadow`, Cycles shadows every light: in the 62-light control
    centre Cycles characters are darker (doc 09 §9.2.4);
  - the haze light cones (S01, S03, S04, S05) are a Three.js shader and are left out of Cycles by design; Cycles
    has its fog volume instead (export notes in the report);
  - the Cycles frames have no ArchiveGradeShader (grain, vignette, tint).
- The validator does not check a character's floor height against raised set surfaces: S02 first put the operator
  inside the raised operations tier and had to be restaged by hand.
