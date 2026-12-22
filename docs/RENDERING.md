# Rendering

The renderer is Three.js (r187) running in headless Chromium. In the cloud container there is no GPU:
WebGL2 is executed by **SwiftShader** (Chromium's CPU rasteriser). Everything below was measured there.

## Pipeline (per frame)

```
RenderPass (MSAA ×samples, half-float HDR target)
  → GTAOPass        ambient occlusion, half resolution, Poisson-denoised      (quality.ao)
  → BokehPass       depth of field, thin-lens aperture                         (quality.dof + shot camera)
  → UnrealBloomPass practical lights, screens, flashes
  → OutputPass      ACES filmic tone mapping + sRGB output transform
  → ArchiveGrade    split tone, saturation, contrast, vignette, CA, grain, flash, glitch, fade
```

Lighting: physically based (`MeshStandardMaterial` / `MeshPhysicalMaterial`, physically correct light units),
PCF shadow maps from the key practicals (map size from the quality profile), exponential fog for
atmospheric depth, volumetric light cones and particle fields (dust, snow, rain) from `atmosphere.ts`.

**Environment reflections** (`probe.ts`, quality.envMap): a PMREM-filtered probe per shot, so glass, metal and
screens pick up plausible reflections.
- *Interiors* use the room probe tinted toward the set's fog colour.
- *Exteriors* use a sky gradient.

Its intensity follows the set's ambient (hemisphere) level every frame: when the power goes out, the
reflections go with it. Without this, reflections would glow in a blacked-out room.

**Depth of field** (`optics.ts`):
- *When it applies.* Automatic on `extreme-close`, `close` and `medium-close` shots, forced with
  `camera.dof: "on"`, or whenever `camera.fStop` is set.
- *What stays sharp.* The focus point is `camera.focus` (a point or an anchor), otherwise the rig target. It is
  re-measured every frame, so dollies rack focus naturally.
- *Blur amount.* It comes from the lens, the f-stop and the focus distance (thin-lens circle of confusion,
  36 mm vertical gate). The default is f/2.8 on close sizes and f/4 otherwise.

**Colour management:** linear working space, ACES Filmic tone mapping, sRGB output. The x264 delivery stream is
tagged BT.709 limited range.

**Looks (opt-in, Part 2).** A shot with a `look` ([LOOK_LIBRARY.md](LOOK_LIBRARY.md)) adds a lighting rig, an
ambient term with an explicit occlusion factor, an atmosphere and a camera profile in `runtime/look.ts`, uses the
grade's view transform (AgX or Khronos PBR Neutral instead of ACES Filmic) and the grade's parameters in the same
ArchiveGrade pass. The Cycles backend applies the same view transform in Blender and the same grade to its frames
(`cycles/grade-stage.ts`). Shots without a look are rendered exactly as before (verified: the reference suite's
Three.js frames are byte-identical before and after Part 2).

## Determinism

The same spec renders to bit-identical frames. Third-party passes that use `Math.random` (GTAO's noise
texture) get a seeded PRNG per shot (`main.ts`). Checked by rendering S04 @1.2 s and S08 @2.0 s twice: identical
PNG hashes.

## Quality profiles (`src/engines/render/profiles.ts`)

| profile | size | MSAA | shadow map | AO | DOF | env reflections |
|---|---|---|---|---|---|---|
| final   | 1080×1920 | 4 | 2048 | yes | yes | yes |
| high    | 810×1440  | 4 | 2048 | yes | yes | yes |
| preview | 540×960   | 2 | 1024 | no  | yes | yes |
| draft   | 360×640   | 0 | 512  | no  | no  | yes |

Under SwiftShader (this machine has no GPU) `preview`'s MSAA 2 is drawn as 4: SwiftShader offers only 4×
multisampling for the half-float render target, and MSAA 2 and 4 gave identical frames in the Stage III Part VI
(global stage 4) measurement ([production/RENDERERS.md](production/RENDERERS.md) §6.1). On a GPU they would differ.

## Measured cost (SwiftShader, final 1080×1920)

`npx tsx src/cli/bench-render.ts final` renders ARCHIVE 001 S01, S02, S04 and S08 at 1.0 s, 1.2 s and 1.4 s (a shorter
shot at a third, two thirds and its end: always three different frames, and a shot with fewer is refused) with each
feature toggled. The figure is the median ms per frame; the first frame of each shot (shader compile) is
excluded. Other specs and settings: `--project <id>` and `--shots S01,S02` choose what is rendered, and
`--variants` (default: all) a comma list of the variants: `base`, `envMap`, `ao`, `dof`, `all`, and the knob variants
`samples=<n>`, `shadowMapSize=<n>` and `textureSize=<n>`, each changing that knob alone from the base, for each value of
`KNOB_VALUES` other than the tier's own (`benchVariants` in `src/pipeline/renderer-comparison.ts`). The base is always
rendered; each variant's stills are compared with the base stills (PSNR, ΔE), and the report goes to
`output/_bench/render/<run>/` with the reproducibility metadata ([BENCHMARKING.md](BENCHMARKING.md)).

| variant | ms/frame | × base |
|---|---|---|
| base (MSAA, shadows, bloom, grade) | 1304 | 1.00 |
| + environment reflections | 1886 | 1.45 |
| + ambient occlusion | 2348 | 1.80 |
| + depth of field | 1718 | 1.32 |
| all three (final profile) | 3066 | 2.35 |

The table is the measurement on ARCHIVE 001. Stage III Part VI (global stage 4) measured the same effects on the
heavier cinematic reference scenes (M11, final and preview, with each effect's visual contribution and the shadow-map,
texture-size and MSAA knobs): reflections +10 %, ambient occlusion +32 %, depth of field +5 %, all three +42 % at
final, and kept every tier as it is ([production/RENDERERS.md](production/RENDERERS.md) §6.1).

**What this means for a film.** A 40 s film is 1200 frames: about 26 min of pure frame time at base cost and
about 61 min with everything on. The film runner renders shots in parallel workers, and the wall-clock time is
reported by `production.json` per run. The visible gain is moderate:
- contact darkening under desks, props and characters;
- shallow focus on close-ups;
- correct reflections on screens and glass.

That is why AO is only on in `high` and `final`.

**Limits we cannot get around without a GPU:**
- no ray-traced or screen-space reflections;
- no real volumetric scattering (light cones are geometry);
- no motion blur (it would multiply frame cost by the sample count);
- shadow maps limited to a few practicals per set.

With a GPU, the same code runs 20–50× faster (no code change; Chromium picks the hardware GL backend).
