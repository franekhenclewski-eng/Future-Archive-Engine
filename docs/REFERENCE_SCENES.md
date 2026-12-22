# Cinematic reference scenes — results

Ten reference scenes render the look library ([LOOK_LIBRARY.md](LOOK_LIBRARY.md)) in both renderers, before and
after the look, and measure each by region with `src/engines/qc/color-metrics.ts`. Spec:
`testbeds/testbed-cinematic-reference/project.json`; tool: `src/cli/lookref.ts`. Related:
[LIGHTING.md](LIGHTING.md), [COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md), [MATERIALS.md](MATERIALS.md),
[ATMOSPHERE.md](ATMOSPHERE.md), [CAMERA.md](CAMERA.md), [RENDERER_COMPATIBILITY.md](RENDERER_COMPATIBILITY.md).

```bash
npx tsx src/cli/lookref.ts testbed-cinematic-reference preview --lights=S01,S02,S03,S05,S09,S10
```

The reference suite is a testbed: no ARCHIVE production uses a look, and none of these frames is a production render.

## The scenes

| Shot | Set | What it tests | Look (1.1.0 run) |
|---|---|---|---|
| S01 | lab-interior | laboratory: researcher, soft overhead key, haze, neutral AgX grade | `lab-clean` |
| S02 | control-center | suit character: operator full figure, cold key and ice rim | `cold-scifi` |
| S03 | lab-interior | metal and glass: the six metal presets in front of the six glass presets | laboratory rig, clear air, clean camera, `cinematic-neutral` |
| S04 | service-corridor | volumetric corridor: side key, rim, light shafts in haze | `low-key-mystery` |
| S05 | biotech-lab | dramatic multi-light: red emergency key, amber rim, smoke | `emergency-alert` |
| S06 | lab-interior | material close-up: fabric, rubber, polymer, carbon, composite under a warm key, f/2 | `warm-interior` |
| S07 | control-center | depth of field and composition: over the shoulder, f/2, practical glow | `practical-glow` |
| S08 | control-center | multi-light with reflections: two rims beside polished and brushed metal, steam | `rim-silhouette` |
| S09 | lab-interior | direct vs indirect light: one hard key in a dark lab (Cycles adds the bounce) | `noir-contrast` |
| S10 | station-exterior | colour grading outdoors: low sun, aerial perspective, neutral AgX grade | `exterior-day` |

Per shot, at the middle frame: the shot with its look (`threejs-look`, `cycles-look`; Cycles frames through the shared
post stage), the same shot without any look (`legacy`, the production behaviour: before), the object-ID mattes
(characters, reflective objects), and for `--lights` shots every light group alone, raw.

## Runs

| Run | Looks | Cycles frames | Notes |
|---|---|---|---|
| `20261205-115820` | 1.0.0 (bloom model `unreal`) | rendered (preview profile, 16 samples, 540×960) | full suite, 1 h 16 min |
| `20261206-060338` | 1.1.0 (bloom model `excess`) | reused from the run above (`--reuse-cycles`, Part 2 key: contracts identical apart from the component names and the minor contract version; the adapter had not changed between the runs. Since Part 3 the key also covers the set, the adapter sources, the asset pins and Blender, and runs without a key are not reused) | Three.js re-rendered, 8 min |

Contact sheets (Three.js left, Cycles right in each pair; S01–S05 top row, S06–S10 bottom row):

- [look-1.1.0.jpg](reference-scenes/look-1.1.0.jpg): the calibrated looks.
- [look-1.0.0.jpg](reference-scenes/look-1.0.0.jpg): the same with the 1.0.0 looks. The Three.js frames have a milky veil
  and large halos; that is UnrealBloom.
- [before-after-1.1.0.jpg](reference-scenes/before-after-1.1.0.jpg): per shot, legacy Three.js, legacy Cycles, look
  Three.js, look Cycles.

## Brightness and colour between the renderers

Cycles / Three.js mean luminance by region, and ΔE*ab of the mean figure colour. Values are listed as legacy (no look)
/ look 1.0.0 / look 1.1.0. A ratio of 1 means equal brightness. The last column is the look's effect on each renderer
against its own legacy frame (Three.js 1.1.0 / Cycles).

| Shot | frame | figure | set | ΔE figure | after/before Three.js / Cycles |
|---|---|---|---|---|---|
| S01 | 0.57 / 0.53 / 0.82 | 0.5 / 0.59 / 0.82 | 1 / 0.27 / 0.74 | 15.1 / 12.7 / 4.5 | 0.87 / 1.26 |
| S02 | 0.44 / 0.4 / 0.67 | 0.3 / 0.42 / 0.65 | 0.6 / 0.37 / 0.7 | 19.9 / 17.5 / 7.7 | 0.84 / 1.29 |
| S03 | 0.95 / 0.4 / 0.49 | – | – | – | 1.89 / 0.97 |
| S04 | 1.67 / 0.66 / 0.83 | 0.42 / 0.29 / 0.41 | 2.8 / 0.79 / 0.97 | 4.3 / 10.6 / 7.0 | 4.44 / 2.2 |
| S05 | 0.57 / 0.28 / 0.48 | 0.32 / 0.21 / 0.38 | 1.06 / 0.43 / 0.67 | 19.5 / 22.9 / 16.3 | 0.39 / 0.32 |
| S06 | 1.14 / 0.53 / 0.62 | – | – | – | 1.17 / 0.63 |
| S07 | 0.82 / 0.39 / 0.72 | 0.54 / 0.36 / 0.65 | 1.36 / 0.42 / 0.82 | 8.8 / 12.6 / 4.6 | 0.55 / 0.48 |
| S08 | 1.18 / 1 / 2.15 | 0.79 / 0.61 / 1.63 | 2.22 / 1.25 / 2.38 | 2.5 / 6.7 / 5.6 | 8.09 / 14.69 |
| S09 | 0.35 / 0.59 / 0.91 | 0.33 / 0.61 / 0.91 | 0.65 / 0.14 / 1.44 | 16.3 / 9.3 / 1.7 | 1.16 / 2.99 |
| S10 | 1.31 / 0.91 / 1.34 | 0.75 / 0.67 / 1.11 | 6.21 / 1.58 / 1.79 | 16.4 / 9.6 / 1.9 | 1.6 / 1.64 |

Consistency over the suite (mean |Δ stops| between the renderers; mean ΔE*ab):

| Region | legacy | look 1.0.0 | look 1.1.0 |
|---|---|---|---|
| frame (10 shots) | 0.63 stops, ΔE 7.5 | 0.92, ΔE 9.7 | **0.61, ΔE 6.0** |
| figure (8 shots) | 1.12 stops, ΔE 12.9 | 1.20, ΔE 12.7 | **0.65, ΔE 6.1** |
| set (8 shots) | 0.90 stops, ΔE 6.9 | 1.24, ΔE 8.9 | **0.56, ΔE 4.9** |

- With the 1.1.0 looks, characters and sets agree between the renderers about twice as well as the production
  (legacy) path: half the stops and half the colour difference on the figure. That comes from the explicit rigs and
  the shared grade. The frame mean is no better than legacy, because the legacy path's frame-level errors partly
  cancel each other (dark figure, bright set).
- **The 1.0.0 looks were worse than legacy**, and the reason was found by the suite: bloom. See below.

## Bloom: the largest single cause of the look-mode gap

S01 broken down by stage, mean luminance (frame / figure / set):

| Stage | Three.js | Cycles |
|---|---|---|
| view transform only, no bloom | 0.149 / 0.227 / 0.041 | (solo groups agree, see LIGHTING.md) |
| + bloom 1.0.0 (UnrealBloom) | 0.244 / 0.329 / 0.127 | 0.128 / 0.195 / 0.036 (Glare) |
| + bloom 1.1.0 (`excess`) | 0.159 / 0.239 / 0.047 | unchanged |
| + grade (final) 1.0.0 → 1.1.0 | 0.223 → 0.146 | 0.119 |

UnrealBloom tripled the luminance of the dark set (0.041 → 0.127): its high pass keeps the whole pixel above the
threshold, and its composite gain is 3 × strength × Σ mip factors (= 9 × strength). Blender's Glare adds strength × the
excess over the threshold. The `excess` model ([COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md) finding 6) applies the Glare
definition in Three.js. The grade math itself was checked separately on real frames: the Three.js shader and the
shared Node stage agree within 1 code value (cinematic-neutral, teal-amber; grain off). With bleach-bypass and the
anamorphic lens, 5.6 % of pixels differ by more than 8 (grain pattern and distortion sampling), but 8×8 block means
agree within 2.1.

## Per light group (raw: no bloom, no grade)

Cycles / Three.js, frame / figure / set. The lit/shadowed columns use the full look frames (1.1.0), split by the
key-only frame.

| Shot | key | fill | rim | set lights | ambient | sun | lit set | shadowed set |
|---|---|---|---|---|---|---|---|---|
| S01 | 0.92 / 0.91 / 1.2 | 1.07 / 1 / 1.61 | 1.52 / 1.54 / 1.47 | 0.77 / 0.73 / 1 | 0.41 / 0.4 / 0.41 | – | 0.61 | 0.78 |
| S02 | 0.81 / 0.7 / 1.16 | 1.09 / 1.09 / 1.1 | 1.31 / 1.35 / 1.3 | 0.66 / 0.8 / 0.6 | 0.67 / 0.62 / 0.71 | – | 0.61 | 0.87 |
| S03 | 0.63 | 1.32 | 1.01 | 0.49 | 0.19 | – | 0.52 | 0.46 |
| S05 | 0.33 / 0.31 / 0.38 | – | 1.66 / 1.25 / 2.42 | 1.08 / 1.16 / 1.01 | 0.7 / 0.85 / 0.52 | – | 0.41 | 1.21 |
| S09 | 0.88 / 0.88 / 0.81 | – | – | 1.24 / 1.16 / 2.08 | 0.9 / 0.88 / 1.05 | – | 0.65 | 3 |
| S10 | – | – | – | 0.94 / 1.34 / 0.57 | 1.39 / 0.89 / 2.14 | 1.25 / 2.1 / 0.8 | 0.76 | 3.69 |

- Rig lights (key, fill, rim, sun; frame) agree within 0.6–1.7 in 12 of 13 measurements. The exception is S05's key (0.33): the emergency key
  crosses the `smoke` volume, which absorbs it in Cycles; Three.js fog attenuates only between the surface and the
  camera. This was the Part 2 hypothesis; Part 3 refuted it (the ratio is the same in clear air,
  [ATMOSPHERE.md](ATMOSPHERE.md)). The cause was the place of the light, above the set's ceiling: see
  [Rigs inside the rooms](#rigs-inside-the-rooms-s04-s05-s08-s11).
- Ambient is the most set-dependent term: 0.19 (closed lab, S03) to 1.39 (exterior, S10). The rig's single
  `threejsOcclusion` cannot be right for every set ([LIGHTING.md](LIGHTING.md)). Part 3 calibrates it per set
  (opt-in); on the graded look it moves the ratio by 2–11 %, most in the closed rooms
  ([LIGHTING.md](LIGHTING.md#ambient-calibration-part-3)).
- Shadowed set regions are brighter in Cycles where bounce light exists (S09 3.0, S10 3.7: path-traced indirect light,
  which Three.js does not compute). S09 was built to show exactly this.

## Remaining differences, documented

| Scene | Difference | Cause | Status |
|---|---|---|---|
| S03, S06 (no characters) | Cycles 0.49–0.62 of Three.js (0.57–0.68 with `set@1.0.0`) | ambient in a closed room (0.15–0.19) and the set lights' non-physical falloff (decay 1.5 + range in Three.js, 1/d² in Cycles); the additive cones are only 2–4 % (Part 3, [LIGHTING.md](LIGHTING.md#the-set-light-gap-falloff-not-haze-part-3-isolated)) | ambient: opt-in `look.ambientOcclusion`; falloff: decision |
| S05 | Cycles 0.48; figure ΔE 16 | the key stood above the 3.2 m ceiling, which casts a shadow in Cycles only | closed with `emergency-alert@1.2.0`: 0.90, figure ΔE 5.0 ([below](#rigs-inside-the-rooms-s04-s05-s08-s11)) |
| S08 | Cycles 2.15× brighter (3.21× with both rims, [below](#rigs-inside-the-rooms-s04-s05-s08-s11)) | the steam: in clear air 0.85 (Part 3), 0.99 with both rims ([ATMOSPHERE.md](ATMOSPHERE.md)); real in-scattering in Cycles, constant-brightness shaft cones in Three.js | a shaft-strength calibration was measured and not adopted (artefact, does not reach the figure); options in ATMOSPHERE.md |
| S09, S10 | Cycles brighter in shadow | bounce light (path tracing) | renderer property |
| S10 | Cycles 1.34× brighter overall | most likely bounce light from the bright ground (shadowed set 3.7×, above), not isolated; the occlusion table (0.80) widens it to 1.41 | keep the rig's factor outside; documented ([LIGHTING.md](LIGHTING.md#ambient-calibration-part-3)) |
| S04 | figure 0.41 | the key stood behind the leaf of the corridor's side door, which casts a shadow in Cycles only | closed with `low-key-mystery@1.2.0`: 0.99 ([below](#rigs-inside-the-rooms-s04-s05-s08-s11)) |
| S06 | composition | the f/2 close-up fills the frame with two out-of-focus spheres; it tests material response, not framing | reference scene, acceptable |

## Rigs inside the rooms (S04, S05, S08, S11)

Four of the scenes had a rig light behind a ceiling, a wall or a door
([LIGHTING.md](LIGHTING.md#rigs-and-rooms)): Three.js drew it, Cycles did not. Since 2026-12-22 they use the 1.2.0
looks, whose rigs (1.1.0) stand inside the room. Cycles / Three.js luminance, before → after, preview, Blender 5.0.1:

| Shot | What hid the light in Cycles | Light alone, figure | Look: frame | Look: figure | Look: figure ΔE |
|---|---|---|---|---|---|
| S04 `low-key-mystery` | the key: the leaf of the side door | 0.19 → 0.79 | 0.83 → 1.36 | 0.43 → **0.99** | 6.9 → 0.9 |
| S05 `emergency-alert` | the key: the 3.2 m ceiling | 0.31 → 0.98 | 0.48 → 0.90 | 0.37 → **0.80** | 16.3 → 5.0 |
| S08 `rim-silhouette` | one of the two rims: the west wall | 3.42 → 7.30 (the veil of the steam) | 2.15 → 3.21 | 1.64 → 2.54 | 5.6 → 11.3 |
| S11 `industrial-dust` | the key: the plant room's 3.4 m ceiling | 0.01 → 0.68 | 0.56 → 0.84 | 0.47 → **0.73** | 15.8 → 5.7 |

- S04, S05 and S11 were lighting defects, and most of their gap is closed.
- **S08 has both outlines in Cycles now, and a larger gap, all of it steam.** The same shot in clear air: look frame
  0.99, figure 0.93 (ΔE 0.7), set 1.01. The rims alone, without the steam, are 1.04 on the set and 1.89 on the figure,
  where they light only the thin outlines (mean luminance 0.006 in Three.js, 0.011 in Cycles). In the steam both lamps
  glow at the top of the Cycles frame and their veil lies over the figure; Three.js draws neither. The veil (Cycles, the
  rims alone, steam less clear air) went from 0.017 to 0.030 on the figure and from 0.060 to 0.094 on the set, 1.75 and
  1.57 times. That is the second lamp, which now reaches the steam as well: an estimate with single scattering gives 1.8
  and 1.4 times, and only 1.05 on the figure for the first lamp's nearer place. The Three.js answer to steam stays the
  opt-in in-scattering pass ([ATMOSPHERE.md](ATMOSPHERE.md)).
- S04's frame is now brighter in Cycles than in Three.js (1.36), at a mean luminance of 0.003 to 0.005 (frame ΔE 1.3).
- `testbed-lighting-matrix` S04, the same rig in the lab without smoke, the key alone: figure 0.36 → 0.89;
  red-dominant figure pixels in Cycles 61 → 34,720 of 46,189 (Three.js 25,983 → 30,012). Its look: figure 0.49 → 0.76,
  ΔE 16.5 → 5.2.

![Old and new rigs, Three.js and Cycles per shot](reference-scenes/rigs-in-room.jpg)

Runs: before `20261206-210449` (S05, S11), `20261222-122504` (S04, S08) and `20261222-144553` (matrix S04); after
`20261222-140809` (S04, S08), `20261222-142708` (S05, S11) and `20261222-131801` (matrix S04); S08 in clear air
`20261222-185428`; S11's old key alone `20261222-190423` (its look repeats the before values: 0.56, 0.47, ΔE 15.7). The
tables above keep the values of the 1.0.0 rigs. S05's 0.31 for the key alone and S08's old rims in clear air
(`20261206-084053`) are Part 3 measurements (Blender 4.5.17).

## Performance and memory (preview, 4 vCPU, CPU only)

| | Three.js (SwiftShader) | Cycles (CPU, 16 samples, 540×960) |
|---|---|---|
| one still | 5–29 s for the first still of a shot (scene load); 3–10 s per further still | scene build 2–85 s + frame 22–75 s |
| look vs legacy | the same within noise | the same within noise (S03 and S06: 22 vs 41 s, clear air) |
| peak memory | — (not measured per still) | 1.05–2.57 GB RSS (S07, two characters, the heaviest) |
| full suite | 8 min (all Three.js frames, Cycles reused) | 1 h 04 min of the 1 h 16 min run (45 Cycles frames) |

Looks add no measurable cost: volumes and the shared post stage are cheap at preview quality. The timings of each run
are in `docs/benchmarks/history.jsonl` (`kind: lookref`).

## Status after Part 4

The S01–S10 suite is extended into the master reference library: 15 scenes with S11 (industrial stand-in), S12 (night exterior) and three temporal sequences. Each scene has a configuration hash, recorded reference measurements, limitations and a history ([REFERENCE_LIBRARY.md](REFERENCE_LIBRARY.md)). The first references come from run `20261206-131419`. The renderer differences per scene listed above are unchanged by Part 4, except where [ATMOSPHERE.md](ATMOSPHERE.md) (in-scattering, opt-in) and [LIGHTING.md](LIGHTING.md) (falloff, opt-in) say otherwise. Acceptance status: [ACCEPTANCE_GATE.md](ACCEPTANCE_GATE.md).

## Blender 5.0.1 (Stage III Part VI, global stage 4)

M3 (`npx tsx src/cli/lookref.ts testbed-cinematic-reference --lights=S01,S05,S09`, run `20261218-222451`, Blender
5.0.1) rendered the twelve scenes again with their looks; it is compared with the last complete 4.5.17 run
`20261206-131419`, the run the reference library was first recorded from. Of the Cycles over Three.js luminance ratios
(frame, figure, set and reflective region per scene), every one moved by at most 0.02, except the reflective regions of
S04 (2.21 → 2.16) and S07 (6.25 → 6.50: the practical-glow scene's glossy surfaces, Cycles brighter still); the colour
difference of S03's reflective region went from ΔE 8.14 to 8.28. The reference check of that run against the library
(M4) reports *matches* for all twelve scenes. The per-scene table is in
[production/RENDERERS.md](production/RENDERERS.md) §4.2; the tables and causes on this page are the 4.5.17 history and
still describe the differences between the renderers.

X20 rendered the twelve scenes again at a92e2de (run `20261221-054044`, 2026-12-21, a step of the suite run
`20261221-035706`): every ratio of that table and every reflective-region ΔE is the same to the second decimal, the
scene contracts are byte-identical to M3's, and the reference check reports *matches* for all twelve scenes. The
remaining pixel differences (Cycles PSNR 46–90 dB against M3 in the ten scenes with a figure, none in S03 and S06) come
from the character's Blender scene build, which X20 built afresh (RENDERERS.md §4.2).
