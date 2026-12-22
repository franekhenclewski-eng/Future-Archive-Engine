# Rendering engine evaluation and technology selection (Part 3)

The question: which rendering technology should Future Archive use for its documentary shorts, given what this
project can verify? This page updates the Part 1 evaluation
([../character-visual/02-technology-evaluation.md](../character-visual/02-technology-evaluation.md)) with what was
measured since: the cinematic reference suite, the parity suite, the lighting diagnostics and the sampling study.

**Labels used on this page.** Every claim carries one:

| Label | Meaning |
|---|---|
| **measured** | run on this machine in this repository; the run or document is named |
| **verified (docs)** | read from the vendor's current documentation or release notes during Part 3; the source is linked |
| **reported** | from secondary sources (press, forums); not confirmed against the vendor |
| **theoretical** | follows from documented requirements, not run |

Nothing was purchased, installed from a paid source or downloaded at scale for this evaluation.

## 1. The machine (measured)

| Item | Value |
|---|---|
| CPU | 4 vCPU, Intel Xeon @ 2.10 GHz |
| RAM | 15–16 GB |
| GPU | none (`nvidia-smi` missing, no `/dev/dri` render node; `src/pipeline/bench-meta.ts detectGpu` reports "none detected") |
| OS | Linux container, no display, no EGL/libGL |
| Software | Node 22, Chromium + Three.js r187 (SwiftShader software WebGL), Blender 4.5.17 LTS (Cycles CPU), ffmpeg 6.1.1 |

## 2. Candidates

### 2.1 Three.js, WebGL 2 on SwiftShader (current production renderer)

- **measured**: draft films in under 4 minutes end to end (268–378 ms/frame, [PERFORMANCE.md](../PERFORMANCE.md));
  final quality about 3 s/frame with AO, DOF and reflections (×2.35 over the base cost); reference scenes 0.5–2.6 s
  per steady frame, 2.4–16.5 s for the first frame of a shot (shader compilation), 740–920 MB Chromium RSS
  ([RENDER_BASELINE.md](../RENDER_BASELINE.md)).
- **measured** limitations against Cycles, all isolated by one-change experiments:
  - only the key light casts shadows, so figures are 1.13–1.59× brighter than in Cycles (doc 09 §9.2.6);
  - ambient (hemisphere + probe) is unoccluded; the ambient solo is 0.19–1.39× Cycles' world light depending on the
    set ([REFERENCE_SCENES.md](../REFERENCE_SCENES.md), [LIGHTING.md](../LIGHTING.md));
  - no bounce light, no volumetric shadows; atmosphere is additive cones and sprites
    ([ATMOSPHERE.md](../ATMOSPHERE.md));
  - no motion blur.
- Licence: MIT (**verified**, `package-lock.json`, [DEPENDENCIES.md](../DEPENDENCIES.md)).
- WebGPU renderer and the community path tracer (`three-gpu-pathtracer`, MIT): **theoretical** here. Both need a
  GPU to be practical; the WebGPU backend falls back to WebGL 2 without one. Not tried.

### 2.2 Blender Cycles, CPU (second backend, opt-in per shot)

- **measured**: preview (16 spp, half resolution) frames 22–75 s plus 2–85 s scene build per process; peak RSS
  0.95–2.57 GB ([REFERENCE_SCENES.md](../REFERENCE_SCENES.md), [RENDER_BASELINE.md](../RENDER_BASELINE.md)). A 15 s
  shot at production quality is hours on 4 vCPU; a whole film is not practical on this machine without more cores.
- **measured** quality: true area-light shadows from every light, bounce light (6–12 % of a figure's light),
  occluded world light, volumetric media, glass transmission, OIDN denoising. Matches the shared look through the
  shared grade stage ([COLOR_MANAGEMENT.md](../COLOR_MANAGEMENT.md)).
- Sampling and denoising cost: [BENCHMARKING.md](../BENCHMARKING.md#sampling-results).
- Licence: GPL for the program; rendered output belongs to the user and is not covered by the GPL
  (**verified (docs)** in Part 1). Free.
- Blender 5.0 (released Nov 2025, **verified (docs)**:
  [Cycles release notes](https://developer.blender.org/docs/release_notes/5.0/cycles/)): null-scattering volumes by
  default (no step-size tuning, fewer artefacts in overlapping volumes; the old ray marching remains as "Biased"),
  which bears on the dense-media calibration (S05 smoke, S08 steam). **Not adopted**: the pinned 4.5.17 LTS is part
  of every Cycles cache key and of the ARCHIVE reproducibility; an upgrade is a separate, measured proposal.

### 2.3 Blender Eevee

- **measured** (Part 1): does not start in this container (`Couldn't open libEGL.so.1`). Needs an OpenGL/EGL
  context, normally a GPU. **theoretical** otherwise: raster speed close to Three.js with better shadows and
  volumetrics; still no path-traced bounce.

### 2.4 Unreal Engine 5 (Movie Render Queue, Lumen, Path Tracer)

- **theoretical** here: cannot run without a GPU. Epic recommends a quad-core CPU, 32 GB RAM and a GeForce
  2080-class GPU for Linux development (Part 1, linked there).
- Licence (**reported**; Epic's own pages were not reachable from this container in Part 3): since 2024 free for
  individuals and companies under USD 1 M annual gross revenue; non-game (linear content) companies above that pay a
  seat subscription of USD 1,850 per seat per year
  ([Epic blog](https://www.unrealengine.com/en-US/blog/we-are-updating-unreal-engine-twinmotion-and-realitycapture-pricing-in-late-april),
  [Engadget](https://www.engadget.com/epic-will-charge-non-game-developers-1850-per-seat-to-use-unreal-engine-162015997.html),
  [CG Channel](https://www.cgchannel.com/2024/03/new-pricing-for-unreal-engine-twinmotion-and-realitycapture)).
  Not an open licence; terms can change. MetaHuman has its own terms (not reviewed).
- Costs that apply regardless of the licence: a GPU workstation or cloud GPU (needs approval: paid infrastructure),
  a C++/Blueprint integration with no reuse of the TypeScript runtime, and a second animation/material system.

### 2.5 NVIDIA Omniverse (RTX renderer, OpenUSD)

- Licence (**verified (docs)**, NVIDIA Omniverse licensing page updated 3 Dec 2026): "As of May 2026, Omniverse is
  freely available for both development and production use with no NVIDIA AI Enterprise subscription required";
  redistribution allowed; community support only. Earlier it was sold per GPU per year (**reported**: StorageReview,
  Jul 2026).
- **theoretical** here: the RTX renderer needs an NVIDIA RTX GPU (the licensing page does not state hardware; the
  requirement follows from the renderer). Nothing to run on this machine.
- Scenes are OpenUSD. Adopting it would mean a USD exporter of the scene contract (see §5).

### 2.6 Others considered briefly

| Option | Status | Why not now |
|---|---|---|
| Godot 4 (MIT) | theoretical | a game engine with its own scene format; no advantage over Three.js for offline frames on CPU, a full rewrite |
| Filament / Babylon.js | theoretical | real-time rasterisers like Three.js; the same limits (no GPU here) and a rewrite of the runtime |
| LuxCore, appleseed, Mitsuba 3 (open, CPU path tracers) | theoretical | Cycles already gives an open CPU path tracer with a working adapter; a second one adds a third parity target |
| Cloud rendering (any) | not evaluated | paid infrastructure: needs the user's approval |

## 3. Hardware and software audit

| Capability | Status on this machine | What it needs |
|---|---|---|
| Three.js WebGL 2 (SwiftShader) | **verified**: runs, all productions | nothing more |
| Cycles CPU, OIDN | **verified**: runs, reference suite and parity | more cores scale it almost linearly (theoretical) |
| Cycles GPU (CUDA/OptiX/HIP) | **needs hardware** | an NVIDIA/AMD GPU; `chooseDevice` already selects it when detected |
| Eevee | **needs software + hardware** | EGL/OpenGL (normally a GPU) |
| Three.js WebGPU / path tracing | **needs hardware** | a GPU with WebGPU drivers |
| Unreal Engine 5 | **needs hardware**, licence **free under USD 1 M** (reported) | GPU workstation (paid) |
| Omniverse RTX | **needs hardware**, licence **free** (verified (docs)) | NVIDIA RTX GPU (paid) |
| Cloud GPU rendering | **paid** | user approval |
| Blender 5.x | **needs software**: a download (~300 MB) and a re-baseline | an approved upgrade proposal |

## 4. Selection matrix

Four options. Scores 1–5 (5 best), each from the evidence above; "m" marks a measured basis, "t" a theoretical one.

| Criterion (weight) | A. Three.js only | B. Hybrid: Three.js production, Cycles opt-in per shot (current) | C. Cycles primary for finals | D. GPU engine (UE5 or Omniverse) |
|---|---|---|---|---|
| Image quality (3) | 2 m | 4 m (Cycles where it matters) | 5 m | 5 t |
| Speed on this machine (3) | 5 m | 4 m | 1 m | n/a: does not run (1) |
| Hardware fit (2) | 5 m | 5 m | 3 m (needs cores) | 1 t |
| Licence and cost (2) | 5 m | 5 m | 5 m | 3 t (UE seat above USD 1 M; GPU cost for both) |
| Reproducibility / ARCHIVE safety (3) | 5 m | 5 m (ARCHIVE unchanged) | 2 m (ARCHIVE would change backend) | 1 t |
| Integration effort (2) | 5 m | 4 m (parity work continues) | 3 m | 1 t (rewrite) |
| Cross-renderer consistency (1) | n/a (5) | 3 m (known gaps, classified) | 3 m | 2 t |
| Capability ceiling (2): shots Three.js cannot draw faithfully (glass, dense media, many shadowing lights) | 1 m | 4 m | 5 m | 5 t |
| **Weighted total (/90)** | **73** | **78** | **59** | **43** |

Without the capability criterion A scores 71 and B 70 (/80): on speed and simplicity alone Three.js only would
win by a point. B wins because it keeps A's speed for every existing film and adds Cycles' light transport for the
shots that need it; what B costs is the parity work between two renderers. C is the quality ceiling but costs
hours per shot here. D cannot be verified without paid hardware. The weights are this evaluation's judgement and
are stated so that a reader can re-weight; the per-criterion scores carry their basis (m/t).

## 5. Interoperability (OpenUSD)

The scene contract (`src/engines/cycles/contract.ts`, JSON, versioned) is already the interchange between the
Three.js runtime and Blender; it carries geometry references, lights, materials, cameras and poses. An OpenUSD
export is **not** added now: no consumer in this project reads USD, and an abstraction without a consumer is cost
without benefit. It becomes justified when option D (Omniverse) is approved; then the contract maps to USD
(prims per set object, UsdLux lights, UsdPreviewSurface from the PBR presets, UsdSkel for the identity models), and
the parity suite would gain a third renderer.

## 6. Recommendation

**Keep option B** (hybrid, Three.js production renderer with Cycles opt-in per shot), and spend the next effort on
the measured Three.js gaps that the calibration work in Part 3 can close without faking light transport (per-set
ambient occlusion, dense media), not on a migration.

No migration is proposed for approval now. If the user wants a higher quality ceiling for new productions, the
proposal would be, separately and only with approval:

1. a GPU (local or cloud, paid) and Cycles GPU through the existing adapter: no code change beyond the device
   selection, measured with `cycles-sampling` and the reference suite;
2. only then, a UE5 or Omniverse prototype on one reference scene, judged by the same parity and benchmark tools.

ARCHIVE 001–003 stay on their current backend and configuration in every case.

## 7. Decision records

The owner's decisions on the questions this evaluation and its follow-ups left open are recorded on their own pages:

- [STAGE1_DECISIONS.md](STAGE1_DECISIONS.md): internal Stage 1 (global stages 1 and 2): criterion J and decisions D1–D6.
- [PART4_DECISIONS.md](PART4_DECISIONS.md): Part 4 options A–F, the defaults for new productions.
- [PART6_DECISIONS.md](PART6_DECISIONS.md): Stage III Part VI (global stage 4) decisions P6-O1 to P6-O3, all open
  (owner) on 2026-12-20; P6-O2 taken on 2026-12-22.
