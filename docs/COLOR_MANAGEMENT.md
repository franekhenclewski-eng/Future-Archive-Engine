# Colour management

How colour travels from a material or a light to the delivered file, in both renderers, and what the look library
(`src/core/look`, [LOOK_LIBRARY.md](LOOK_LIBRARY.md)) controls. Measured results: [REFERENCE_SCENES.md](REFERENCE_SCENES.md).

## The path, stage by stage (audit, Part 2)

| Stage | Three.js runtime | Cycles adapter | Same? |
|---|---|---|---|
| Authored colours | sRGB hex in `src/core/style.ts`, recipes, presets; textures tagged `SRGBColorSpace` | arrive through the set GLB (glTF: base colour textures are sRGB, factors linear) | yes, one source |
| Working space | scene-linear Rec.709 primaries | Blender scene-linear Rec.709 (default OCIO config) | yes |
| Lights | Three.js "physical" units used as radiometric values (render_contract.py header) | P = 4πI (point/spot), I (sun), I·w·h·π (area), hemisphere → world C·I/π | yes by derivation, `GAIN` = 1 |
| Ambient | hemisphere lights + PMREM probe, **unoccluded** | world light, **occluded by the set** | no (legacy); explicit with a look (`threejsOcclusion` ↔ `ambientScale`) |
| Bounce light | none (AO only, GTAO at final quality) | path traced (diffuse/glossy bounces) | no — renderer property, documented |
| Buffer | HalfFloat render target, MSAA | 32-bit float | equivalent |
| Bloom | UnrealBloom on scene-linear radiance before exposure; looks 1.1.0: the `excess` model (radiance above the threshold, strength ÷ 9) | compositor Glare (Bloom) on scene-linear radiance (`apply_bloom`) | legacy and 1.0.0: **no** (UnrealBloom adds ≈ 9 × strength × the whole pixel, see finding 6); 1.1.0: matched definition |
| Exposure | `toneMappingExposure` = lighting.exposure × post.exposure × 2^look.exposureBias | `view_settings.exposure` = log2(exposure / pre-scale), keyed per frame | yes |
| View transform | `legacy`: ACES Filmic (÷0.6 pre-scale) | `legacy`: AgX + "Medium High Contrast" | **no** (different curves, Part 1 §9.2.6) |
|  | `agx` (look): AgXToneMapping | `agx`: AgX, look None (base) | yes (Three.js AgX is the Blender AgX base curve) |
|  | `neutral` (look): Khronos PBR Neutral | `neutral`: Khronos PBR Neutral | yes |
| Display encode | sRGB OETF (OutputPass) | sRGB display (view transform output) | yes |
| Grade | ArchiveGradeShader (display-referred) | legacy: **none**; look: the same math in Node (`src/engines/cycles/grade-stage.ts`) | legacy no; look yes |
| Frame file | PNG 8-bit sRGB | PNG 8-bit sRGB | yes |
| Intermediate MP4 | x264 yuv420p, swscale default matrix (BT.601), untagged | same | yes |
| Delivery MP4 | x264 yuv420p, **tagged BT.709**, converted with the BT.601 matrix | same | see finding 1 |

### Findings

1. **Delivery tag/matrix mismatch (pre-existing, both renderers, not changed).** `DELIVERY_VIDEO_ARGS`
   (`src/lib/media/encoding.ts`) tags the stream `bt709` but the RGB→YUV conversion uses swscale's default BT.601
   matrix (ffmpeg 6.1). Measured on a flat sRGB (48, 160, 80) patch: decoded by a player honouring the tag it reads
   (39, 142, 78) — greens and reds shift (ΔE*ab 10.4 on that patch; neutral greys are unaffected). The fix is one
   filter (`scale=out_color_matrix=bt709:out_range=tv` before the encode, and `in_color_matrix=bt601` when the
   untagged intermediates are read). It changes the delivered colours of every film, ARCHIVE 001–003 included, so it
   is **not applied** in Part 2: it is listed for approval in the Part 2 report and in [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).
2. **Legacy view transforms differ** (ACES Filmic vs AgX MHC). Part 1 measured it as a minor cause of the renderer gap;
   it stays for ARCHIVE (its approved look). Looks choose `agx` or `neutral`, which are the same curve in both.
3. **Legacy Cycles frames carry no grade.** Production Cycles shots of ARCHIVE stay ungraded (unchanged behaviour);
   a look shot gets the shared post stage.
4. **Ambient.** The unoccluded Three.js ambient is the second largest cause of the brightness gap (Part 1). With a
   look the factor is explicit and measured per rig (per-light diagnostics, [LIGHTING.md](LIGHTING.md)).
5. Film grain is a float32 hash in the shader; the Node stage computes the same hash with `Math.fround`, so grain has
   the same distribution and amplitude, not necessarily the same pixel pattern (GPU float behaviour may differ).
6. **Bloom energy (fixed for looks 1.1.0).** three r187 `UnrealBloomPass` keeps the whole pixel above the threshold
   and composites `3.0 × strength × Σ mip factors` (the factors sum to 3 at any radius): about 9 × strength × the
   pixel. Blender's Glare adds strength × the excess over the threshold. In the reference suite this was the largest
   cause of the look-mode gap (S01 set region Cycles/Three.js 0.27 → 0.77 with the `excess` model). ARCHIVE keeps
   UnrealBloom (its approved look); `tests/look.test.ts` pins the constant to the installed three source.
7. Per-frame post controls (`post.flash`, `post.glitch`, `post.fade`) are not in the scene contract: the Cycles post
   stage does not apply them (legacy Cycles frames did not either).

## The grading workflow (looks)

- **Where:** a shared, display-referred post stage. Decision: the grade is implemented once as pure math
  (`gradeImage` in `src/core/look/grade.ts`, a transcription of the shader) and run by the Three.js shader and by the
  Cycles post stage. In-renderer grading in Blender (compositor nodes) was rejected: a second implementation of the
  same grade would drift, and a compositor graph is not unit-testable.
- **What is configurable** (a grade profile, versioned `id@version`): view transform, exposure bias, saturation,
  contrast, split-tone shadow/highlight tints, vignette, grain, chromatic aberration, bloom. A camera profile adds lens
  vignetting, chromatic aberration and barrel distortion to the same stage.
- **Reproducible:** frames are a pure function of the spec (grain seeded by frame); profiles are immutable once
  published (snapshot test); the contract records which refs a shot used (`look.refs`).
- **Versioned and opt-in:** a production names `grade: 'id@x.y.z'` (or a look preset). Nothing is applied otherwise.
  The validator refuses experimental grades in ARCHIVE productions. `archive-legacy@1.0.0` reproduces the style.ts
  grade exactly (test) for productions that want the archive tone with other look components.

## Consistency metrics

`src/engines/qc/color-metrics.ts`, per region (characters, set, reflective objects, directly lit, shadowed):
mean luminance and exposure in stops relative to 18 % grey, shadows (p05) and highlights (p99) of display luma,
clipped fraction, mean saturation, mean colour in CIELAB and ΔE*ab between two renders, neutral-grey cast (a*, b* of the
mean of near-neutral pixels). Suit colours are the character region; reflective response is the reflective region.
The cinematic reference suite (`src/cli/lookref.ts`) reports them for every renderer pair and before/after.
