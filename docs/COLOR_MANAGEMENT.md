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
| Bounce light | none (AO only, GTAO at the high and final tiers) | path traced (diffuse/glossy bounces) | no — renderer property, documented |
| Buffer | HalfFloat render target, MSAA | 32-bit float | equivalent |
| Bloom | UnrealBloom on scene-linear radiance before exposure; looks 1.1.0: the `excess` model (radiance above the threshold, strength ÷ 9) | compositor Glare (Bloom) on scene-linear radiance (`apply_bloom`) | legacy and 1.0.0: **no** (UnrealBloom adds ≈ 9 × strength × the whole pixel, see finding 6); 1.1.0: matched definition |
| Exposure | `toneMappingExposure` = lighting.exposure × post.exposure × 2^look.exposureBias | `view_settings.exposure` = log2(exposure / pre-scale), keyed per frame | yes |
| View transform | `legacy`: ACES Filmic (÷0.6 pre-scale) | `legacy`: AgX + "Medium High Contrast" | **no** (different curves, Part 1 §9.2.6) |
|  | `agx` (look): AgXToneMapping | `agx`: AgX, look None (base) | yes (Three.js AgX is the Blender AgX base curve) |
|  | `neutral` (look): Khronos PBR Neutral | `neutral`: Khronos PBR Neutral | yes |
| Display encode | sRGB OETF (OutputPass) | sRGB display (view transform output) | yes |
| Grade | ArchiveGradeShader (display-referred) | legacy: **none** but the shot's post tracks (finding 7); look: the same math in Node (`src/engines/cycles/grade-stage.ts`) | legacy no; look yes |
| Frame file | PNG 8-bit sRGB | PNG 8-bit sRGB | yes |
| Intermediate MP4 | x264 yuv420p, swscale default matrix (BT.601), untagged | same | yes |
| Composition | concat/xfade, captions and graphics (libass) on the BT.601 YUV of the intermediates | same | yes |
| Delivery MP4 | x264 yuv420p, **tagged BT.709**; `legacy`: BT.601 pixels; `bt709@1.0.0` (opt-in, Part 3): converted to the BT.709 matrix | same | see finding 1 and the delivery section |

### Findings

1. **Delivery tag/matrix mismatch (pre-existing, both renderers, not changed).** `DELIVERY_VIDEO_ARGS`
   (`src/lib/media/encoding.ts`) tags the stream `bt709` but the RGB→YUV conversion uses swscale's default BT.601
   matrix (ffmpeg 6.1). Measured on a flat sRGB (48, 160, 80) patch: decoded by a player honouring the tag it reads
   (39, 142, 78) — greens and reds shift (ΔE*ab 10.4 on that patch; neutral greys are unaffected). The fix is one
   filter (`scale=out_color_matrix=bt709:out_range=tv` before the encode, and `in_color_matrix=bt601` when the
   untagged intermediates are read). It changes the delivered colours of every film, ARCHIVE 001–003 included, so it
   is **not applied** in Part 2: it is listed for approval in the Part 2 report and in [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).
   Part 3 adds the fix as an opt-in, versioned pipeline (`delivery.color: "bt709@1.0.0"`); see the delivery section.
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
7. **Post tracks (fixed in Cycles backend 0.10.0).** The Cycles post stage applies `post.flash`, `post.glitch` and
   `post.fade` frame by frame from the shot's tracks, at the times the Three.js runtime samples them and by the same
   math (`postControls`, `tests/cycles-post-tracks.test.ts`). A legacy shot with such a track takes them over a grade
   that changes nothing else (`NO_GRADE`); a shot without one is encoded as before. One difference stays: a flash also
   raises the bloom in Three.js (+ 1.5 × flash), while the Glare of a Cycles frame keeps its strength.

## Delivery colour pipelines (Part 3)

**Where the matrix comes from.** Every frame (Three.js and Cycles alike) is an 8-bit sRGB PNG. The per-shot
intermediate encode (`INTERMEDIATE_ARGS`) converts RGB → YUV 4:2:0 with swscale's default matrix, BT.601, limited
range, and writes no colour tags; decoders read untagged streams as BT.601, so the intermediates are self-consistent.
The composition (`src/engines/editing/compose.ts`) concatenates, cross-fades, scales and burns in captions and
graphics on that YUV without converting it, and the delivery encode (`DELIVERY_VIDEO_ARGS`) only **tags** the stream
BT.709. A player that honours the tag decodes BT.601 numbers with the BT.709 matrix. Previews and finals share the path
(review encode = delivery arguments with a fast preset), so drafts, previews, finals and the QC frames read from them
are all affected in the same way; the intermediates and stills are not. The metadata is correct; the pixels are not.

**The two pipelines** (`src/core/delivery.ts`, filter in `src/lib/media/encoding.ts deliveryColorFilter`):

| `delivery.color` | What happens | Used by |
|---|---|---|
| absent / `legacy` | nothing added: BT.601 pixels under the BT.709 tag (the graph is byte-identical to Part 2) | every film before Part 3; ARCHIVE 001–003 (the validator refuses any `delivery.color` in them) |
| `bt709@1.0.0` | the end of the composition graph adds `scale=in_color_matrix=bt601:out_color_matrix=bt709:in_range=tv:out_range=tv:flags=accurate_rnd+full_chroma_int`; matrix only (sRGB and BT.709 share primaries; the transfer tag stays `bt709` as before) | opt-in per production |

Without `accurate_rnd+full_chroma_int` swscale's YUV → YUV conversion costs about 4 code values on a saturated green
(measured: (44, 158, 75) instead of (46, 161, 78) for a (48, 160, 80) source); the colorspace filter gives the same
result as the chosen one within 2 code values.

**Measurement** (`npx tsx src/cli/colorcheck.ts <frames…>`: every input is copied first; run `output/_color/20261206-071543`,
ffmpeg 6.1.1). Each image goes through the real path: intermediate, composition tail, delivery encode; it is decoded
as a tag-honouring player does and compared with the source (ΔE*ab, CIE76). The *floor* is the intermediate alone (8-bit
4:2:0 quantisation, decoded with its own matrix): no delivery can do better.

| Patch | source | legacy decoded | ΔE legacy | bt709 decoded | ΔE bt709 | floor |
|---|---|---|---|---|---|---|
| red | 220, 30, 30 | 236, 49, 28 | 7.53 | 220, 31, 31 | 0.45 | 0.45 |
| green | 48, 160, 80 | 39, 145, 77 | 8.06 | 46, 161, 78 | 1.71 | 1.16 |
| cyan | 30, 190, 210 | 15, 176, 212 | 11.09 | 30, 190, 210 | 0 | 0.61 |
| magenta | 200, 40, 180 | 211, 64, 184 | 7.88 | 199, 40, 179 | 0.47 | 0.39 |
| yellow | 230, 210, 40 | 234, 202, 32 | 5.86 | 230, 209, 39 | 0.55 | 0.24 |
| pure green | 0, 255, 0 | 0, 216, 0 | 18.66 | 0, 255, 1 | 0.08 | 0 |
| emergency red | 255, 0, 0 | 255, 24, 0 | 2.16 | 254, 0, 0 | 0.37 | 0.37 |
| teal (look grades) | 20, 120, 130 | 10, 111, 131 | 7.49 | 18, 120, 129 | 0.75 | 0.67 |
| amber (look grades) | 230, 140, 40 | 240, 143, 34 | 5.11 | 231, 141, 38 | 1.09 | 0.79 |
| ice rim | 150, 200, 255 | 144, 198, 255 | 1.65 | 148, 201, 252 | 2.48 | 1.17 |
| skin light / medium / tan / deep | | | 2.25 / 3.69 / 3.02 / 3.09 | | 0.41 / 0.64 / 0.65 / 0 | 0.64 / 0 / 0.48 / 0.72 |
| greys, white, black, shadow | | identical | 0–0.37 | identical | 0–0.37 | 0–0.37 |
| near white / warm highlight | 245, 240, 230 / 255, 230, 200 | | 0.45 / 1.55 | | 0.45 / 0.63 | 0.67 / 0 |

Ramps (mean / max ΔE across the ramp): grey 0.20 / 0.59 → 0.12 / 0.52; red 4.34 / 6.77 → 0.48 / 1.12; green
10.58 / 18.82 → 0.47 / 1.53; skin 1.74 / 2.33 → 0.70 / 1.10. The ice rim is the one patch where legacy reads closer:
its blue is near 255 and legacy's shift is clipped back to 255 by chance; bt709 is within 1.3 of the floor there.

Rendered frames (copies; mean / 95th percentile / max ΔE per pixel):

| Frame | legacy | bt709@1.0.0 | floor |
|---|---|---|---|
| reference S02 (Three.js, cold-scifi) | 1.42 / 3.55 / 25.9 | 1.41 / 3.45 / 24.3 | 0.89 / 2.14 / 19.7 |
| reference S05 (Cycles, emergency red) | 1.41 / 3.26 / 25.1 | 1.35 / 3.11 / 25.9 | 0.82 / 1.75 / 15.8 |
| reference S10 (Cycles, exterior) | 1.48 / 3.25 / 13.6 | 1.46 / 3.07 / 16.9 | 0.95 / 1.98 / 12.2 |
| reference S01 (Three.js, laboratory) | 1.60 / 3.54 / 29.0 | 1.54 / 3.50 / 29.0 | 1.04 / 2.23 / 27.1 |
| ARCHIVE 001 S04 still (copy) | 1.42 / 4.28 / 25.5 | 1.39 / 3.94 / 28.8 | 0.87 / 2.18 / 25.2 |

The films are mostly desaturated, so the average change on real frames is small (≤ 0.06 ΔE mean, ≤ 0.34 at the 95th
percentile); the difference is in saturated light: emergency reds, screen greens and cyans, teal/amber grades, LED
strips. The maxima are single pixels at hard chroma edges (4:2:0 subsampling), present in both pipelines and in the
floor. Composition with transitions, captions and graphics (ARCHIVE 001 timeline and captions, chart shots, scratch
copy): legacy max 19.15 ΔE, bt709 max 2.29; captions and graphics render identically
([delivery-legacy-vs-bt709.jpg](color/delivery-legacy-vs-bt709.jpg), left legacy, right bt709;
[delivery-colorcheck-sheet.jpg](color/delivery-colorcheck-sheet.jpg): source | legacy | bt709). Tags of both files:
`bt709 / bt709 / bt709 / tv`.

**Migration for new productions** (the decision is the owner's): setting `delivery.color: "bt709@1.0.0"` changes only
the compose stage (no shot is re-rendered); colours chosen by eye on legacy deliveries (graded on a tag-honouring
player) will look more saturated in greens/cyans and less orange in reds than before; QC colour metrics read from the
delivery file change accordingly. A future default would be a new spec version or a series setting, never a silent
change of `legacy`.

## Reading images (Part 4)

Every tool that measures pixels reads them through one function, `readRgb` in `src/lib/media/image.ts`; the
lookref, parity, cycles-sampling and colour-check tools used to carry their own ffmpeg readers. What it returns is
stated, not implied:

| Input | Result |
|---|---|
| RGB PNG (8-bit) | the stored code values (sRGB-encoded for every PNG this project writes); no transfer function, no grade |
| RGBA | refused unless the caller says what alpha means: `drop` (ignore it, ffmpeg's rgba→rgb24) or `over-black` (colour × alpha) |
| grey | expanded to R = G = B |
| 16-bit | reduced to 8 bits (an 8-bit image widened to 16 reads back exactly) |
| YUV (video) | the first frame, converted with the stream's tagged matrix and range (BT.601 if untagged), accurate rounding: what a tag-honouring player shows |
| a size given | scaled with the named filter (`area` by default) |

Three.js stills are RGBA with opaque alpha; the tools that read them pass `alpha: 'drop'`, which is what they did
before. `tests/image-io.test.ts` compares the shared reader's bytes with the earlier command lines (RGB, RGBA,
scaled, YUV), and the migration was checked on real frames of both renderers: identical bytes. The grey readers of
the QC checks and the exposure probe (`format=gray`, a luma measurement) and the streaming grade stage are not
image readers of this kind and keep their own ffmpeg calls.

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

## Status after Part 4

BT.709 delivery conversion (`delivery.color: "bt709@1.0.0"`) is written into every new production by `fae new` since
2026-12-06 (internal Stage 1 decision D1, global stage 1; option A; `--defaults=none` leaves it out). ARCHIVE 001–003
keep the `legacy` delivery pipeline. Decision:
[STAGE1_DECISIONS.md §D1](engine-evaluation/STAGE1_DECISIONS.md#d1-new-production-defaults).
