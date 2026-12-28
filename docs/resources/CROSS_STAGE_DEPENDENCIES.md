# Cross-stage dependencies

Which global stages, technologies and resources depend on which (section 7C of the owner's roadmap addendum). It is
the dependency view of the resource audit. The stage plan is in [GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md); the
resource data is in [registry.json](registry.json), with generated tables in
[RESOURCE_REGISTRY.md](RESOURCE_REGISTRY.md); the audit report is
[GLOBAL_TECHNOLOGY_AUDIT.md](GLOBAL_TECHNOLOGY_AUDIT.md).

Checked on 2026-12-11. Nothing here is a decision or an integration: it records dependencies that exist or are planned.

## How to read this page

- **Stage** means a global stage 1–9. Stage numbers in this document are global stages. Internal labels
  (internal Stage 1, internal Stage 2, Stage III Parts I–VI) are mapped to global stages in
  [GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md#mapping-global-stages-and-internal-work): internal Stage 1 to
  global stages 1 and 2, internal Stage 2 to global stage 3. Stage III Parts are work inside global stage 4.
- **Stages:** 1 Visual & Rendering; 2 Rendering Engine Evaluation & Technology Selection; 3 Character & Anatomy; 4
  Physics & Animation; 5 Assets & Environment; 6 Audio & Cinematic Effects; 7 Story & Content Generation; 8
  Post-Production & Delivery; 9 Production Orchestration & Optimization.
- **"A needs B"** means A cannot be built or run without B. In the graphs, an arrow points from A to B.
- **Evidence.** Every edge names where it comes from. *Code*: a manifest `dependsOn` field or an import in `src/`,
  with the path. *Registry*: a field of an entry in registry.json (`dependencies`, `stages`, `stage3Parts`,
  `futureIntegration`, `compatibility`), with the entry id. *Planned*: the "builds on" column of
  [CROSS_STAGE_GENERATION_ROADMAP.md](../CROSS_STAGE_GENERATION_ROADMAP.md), which uses global numbers since
  2026-12-20.
- **Candidates** are the 126 registry entries that are not rejected and not NOT REQUIRED: ALREADY AVAILABLE (AA),
  DOWNLOADED AND VERIFIED (DV), PREPARED FOR FUTURE INTEGRATION (PF) and REQUIRES FURTHER EVALUATION (RE). Generated
  tables use only candidates unless they say otherwise.
- Stage numbers quoted from registry text are global numbers, except where this page says otherwise.

Where each part of the addendum's section 7C is answered:

| 7C asks | section |
| --- | --- |
| which stages depend on which technologies | 4 (and per stage in GLOBAL_TECHNOLOGY_AUDIT.md section 9) |
| which libraries are shared across stages | 2, 3.2, 4 |
| which resources should be downloaded only once | 5.1 |
| which systems need adapters or compatibility layers | 5.3 |
| which technologies may create architectural conflicts | 5.4 |
| which resources stay isolated until their stage | 5.2 |
| stage to stage dependencies | 1, 6 |
| resource to resource dependencies | 3 |

## 1. Stage to stage

### 1.1 Where each stage's code lives today

From the evidence lines of [GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md). Most of it is baseline code from the releases
v0.1–v0.3, written before the nine-stage plan. One engine can serve more than one stage.

| code | engine manifest | serves stage |
| --- | --- | --- |
| `src/engines/render/` (Three.js runtime), `src/core/look/` (look library) | `src/engines/render/manifest.ts` | 1; the sets in `src/engines/render/runtime/environments/` and the catalogue `src/engines/render/library/catalog.ts` are the stage 5 baseline |
| `src/engines/cycles/`, `src/pipeline/backends.ts` | `src/engines/cycles/manifest.ts` (opt-in) | 2 (second backend), rendering for 1 |
| `src/engines/character/` | `src/engines/character/manifest.ts` | 3; its clips, IK, locomotion and foot contact (`src/engines/character/runtime/clips.ts`, `src/engines/character/runtime/ik.ts`, `src/engines/character/gait/`, `src/engines/character/contact-metrics.ts`) are the stage 4 baseline |
| `src/engines/physics/` | `src/engines/physics/manifest.ts` (opt-in; `FAE_GARMENT_PHYSICS` default disabled) | 4 |
| `src/engines/audio/` | `src/engines/audio/manifest.ts` | 6 |
| `src/engines/story/` | `src/engines/story/manifest.ts` | 7 (rule-based baseline) |
| `src/engines/editing/`, `src/engines/qc/`, `src/lib/media/`, `src/core/delivery.ts`, `src/pipeline/deliver.ts` | `src/engines/editing/manifest.ts`, `src/engines/qc/manifest.ts` | 8; `src/engines/qc/shot-qc.ts` serves 1 |
| `src/pipeline/` (runner, cache, queue, policy, engine registry), `src/core/generation/graph.ts` | none | 9 |
| `src/integrations/models/` (model download, TTS and ASR loading) | `src/integrations/models/manifest.ts` (no dependencies) | shared by 6 and 8 |

### 1.2 Edges in code today

From the `dependsOn` field of each engine manifest and from the imports between engines. `src/pipeline/engines.ts`
imports every manifest and refuses an engine set whose `dependsOn` versions do not match. `src/core/` (schema, style,
timeline, look) is imported by every engine and is listed as shared infrastructure in section 2, not here.

| stage | needs stage | what is used | evidence (code) |
| --- | --- | --- | --- |
| 1 | 3 | the render runtime draws the characters | `src/engines/render/manifest.ts` (dependsOn character ^1.0.0); `src/engines/render/runtime/main.ts` imports the character runtime |
| 3 | 1, 5 | locomotion places characters on set anchors from the render catalogue (5); the character runtime uses the render runtime's build context, atmosphere and texture helpers (1) | `src/engines/character/manifest.ts` (dependsOn render ^1.0.0); `src/engines/character/locomotion-shot.ts` imports `resolveTarget` and the floor from `src/engines/render/library/catalog.ts`; `src/engines/character/runtime/character.ts` and `src/engines/character/runtime/outfits.ts` import from `src/engines/render/runtime/` |
| 2 | 1 | Cycles reuses the runtime payload, the sets, the anchors and the look | `src/engines/cycles/manifest.ts` (dependsOn render ^1.1.0); `src/engines/cycles/contract.ts` |
| 2 | 3 | Cycles casts the characters and evaluates locomotion | `src/engines/cycles/manifest.ts` (dependsOn character ^1.1.0); `src/engines/cycles/contract.ts` |
| 4 | 3 | physics builds its skeleton from the character system | `src/engines/physics/manifest.ts` (dependsOn character ^1.5.0, required false); `src/engines/physics/skeleton.ts` |
| 4 | 1 | physics material parameters come from the look library's material presets | `src/engines/physics/materials.ts` imports `src/core/look/materials.ts` |
| 6 | 5 | the mixer reads the set definitions (the stage 5 baseline, kept in the render engine) | `src/engines/audio/manifest.ts` (dependsOn render ^1.0.0); `src/engines/audio/mixer.ts` imports `environments` from the render engine |
| 6 | 3, 4 | the mixer reads the cast and the footstep times of the locomotion | `src/engines/audio/manifest.ts` (dependsOn character ^1.0.0); `src/engines/audio/footsteps.ts` imports `footstepEvents` and `planShot` (`src/engines/character/index.ts`) |
| 6 | models | Kokoro narration through the models integration | `src/engines/audio/manifest.ts` (dependsOn models ^1.0.0); `src/engines/audio/tts/kokoro.ts` |
| 7 | 1, 5 | shot composition and validation read sets, props and post controls | `src/engines/story/manifest.ts` (dependsOn render ^1.0.0); `src/engines/story/composer.ts`, `src/engines/story/validate.ts` |
| 7 | 3 | cast, body and appearance checks | `src/engines/story/manifest.ts` (dependsOn character ^1.0.0); `src/engines/story/validate.ts` |
| 7 | 6 | voice, SFX and music cue names | `src/engines/story/manifest.ts` (dependsOn audio ^1.0.0); `src/engines/story/validate.ts` |
| 8 | 6 | captions are placed from the narration lines; QC measures loudness | `src/engines/editing/manifest.ts` (dependsOn audio ^1.0.0); `src/engines/editing/subtitles.ts`; `src/engines/qc/checks.ts` |
| 8 | 7 | QC reports the story critique | `src/engines/qc/manifest.ts` (dependsOn story ^1.0.0); `src/engines/qc/checks.ts` |
| 8 | 1 | colour metrics and shot QC use the look library's colour and grade code | `src/engines/qc/color-metrics.ts`, `src/engines/qc/shot-qc.ts` |
| 8 | models | word error rate of the narration check | `src/engines/qc/manifest.ts` (dependsOn models ^1.0.0); `src/engines/qc/analysis.ts` |
| 9 | all | the engine registry and its compatibility check | `src/pipeline/engines.ts` |

What the code edges show:

- **Stage 1 and stage 3 depend on each other.** The render engine needs the character engine and the character engine
  needs the render runtime and catalogue (both manifests, rows 1 and 2). Stage 2 also needs stage 3, and stage 3 needs
  the set anchors of stage 5. These are the only code edges from an earlier stage to a later one. The planned order
  in 1.3 has none: there, every stage needs only earlier stages.
- **The opt-in engines are leaves.** No other engine imports Cycles or physics code; only `src/pipeline/` and the
  command-line tools in `src/cli/` do. Both manifests say `required: false`. Of the other engines, physics imports
  only the character engine; from `src/core/` it uses the look library's material presets. The character
  engine does read data files kept under `src/engines/cycles/` (for example
  `src/engines/cycles/blender/identities.json`, named in `src/engines/character/identity.ts`).
- **Stages 6, 7 and 8 already form a chain** (story needs audio; editing and QC need audio and story), as the planned
  order expects.

### 1.3 Planned edges

The "builds on" column of [CROSS_STAGE_GENERATION_ROADMAP.md](../CROSS_STAGE_GENERATION_ROADMAP.md), which has
used global numbers since 2026-12-20 (before that, its Stage 2 to 7 were global stages 3 to 8 and its "Stage 1"
covered global 1 and 2). This is the same reading as the "Dependencies between stages" table in
[GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md#dependencies-between-stages). Rows 2 and 9 have no source there;
GLOBAL_ROADMAP.md marks them *proposed*.

| stage | needs stage | what (from the source) | source |
| --- | --- | --- | --- |
| 1 | — | — | — |
| 2 | 1 | quality standards and reference scenes to benchmark against | GLOBAL_ROADMAP.md (*proposed*); registry `blender-cycles`: a move of production to another Blender line needs a parity re-baseline |
| 3 | 1, 2 | renderers, look library, Blender environment | CROSS_STAGE_GENERATION_ROADMAP.md (its Stage 3) |
| 4 | 3 | bodies, rig, sockets, grip solutions, appearance results | CROSS_STAGE_GENERATION_ROADMAP.md (its Stage 4) |
| 4 (Part III) | 3 | body deformation and skinning work on the stage 3 rig | GLOBAL_ROADMAP.md mapping table |
| 4 (Part VI) | 1, 2 | renderer compatibility and production integration | GLOBAL_ROADMAP.md mapping table |
| 5 | 1, 3 | lighting contracts (1); the shared artefact record and the prop and interaction-object catalogues (3) | CROSS_STAGE_GENERATION_ROADMAP.md (its Stage 5) |
| 6 | 4, 5 | contact events (4); surface materials and spaces (5); the existing audio engine | CROSS_STAGE_GENERATION_ROADMAP.md (its Stage 6) |
| 7 | 3, 4, 5, 6 | registries and records to select from | CROSS_STAGE_GENERATION_ROADMAP.md (its Stage 7) |
| 8 | 1–7 | records of everything upstream (what changed, what to re-render) | CROSS_STAGE_GENERATION_ROADMAP.md (its Stage 8) |
| 9 | 1–8 | the whole pipeline to orchestrate | GLOBAL_ROADMAP.md (*proposed*); CROSS_STAGE_GENERATION_ROADMAP.md says its Stage 9 is not described in the repository |

### 1.4 Stage edges named by registry entries

Some registry entries say in `futureIntegration` or `compatibility` that their use in one stage needs the work of
another. Each line names the entry.

| edge | registry entries | what the entries say |
| --- | --- | --- |
| 4 (Part V) needs 3 | `rhubarb-lip-sync` (DV), `ict-facekit` (RE) | lip sync and expression shapes need the facial rig first (internal item S3-7, Stage III Part V). |
| 4 (Part IV) needs 3 | `cmu-mocap` (PF), `100style` (PF), `blender-rigify` (RE), `three-vrm` (RE) | motion capture is retargeted in Blender to the MakeHuman skeleton that stage 3 generates. |
| 4 (Part IV) needs 3 | `mujoco` (RE) | validation only: FAE joint trajectories replayed on a humanoid built from the generated skeleton. |
| 4 (Part III) needs 3 | `libigl` (RE), `blender-human-base-meshes` (RE) | skinning weights compared with the current smoothed MakeHuman weights on the C10 pose set; donor corrective shapes after a wrap or transfer to the MakeHuman topology. |
| 4 (Part II) needs 3 | `garmentcode` (RE) | a garment generated from a FAE body's measurements, judged by the existing appearance gates. |
| 6 needs 4 | `blender-mantaflow-openvdb` (AA) | a smoke or fluid bake "building on the global stage 4 physics records (internal Stage III)". The bake settings go into the shot key of the Cycles adapter (2) and the cache (9). |
| 6 and 8 share | `dnsmos-p835` (DV), `loudness-specs-bs1770-r128` (AA) | voice and loudness measurements made for the audio stage are checked again in delivery QC. |
| 8 and 4 (Part V) need 6 | `whisper-base-en-onnx` (AA) | its word timestamps are to be evaluated as the alignment source for captions (8) and visemes (4). |
| 7 needs 3, 4, 5, 6 | `all-minilm-l6-v2-onnx` (DV) | a selection layer that ranks registry entries for a script; output reviewed, never auto-approved. |
| 7 needs 5 | `nasa-3d-resources` (PF) | spacecraft models only when a script needs them: "Stage 5 (or global stage 7, story selection)". |
| 7 needs 9 | `or-tools` (NR) | NOT REQUIRED: the planning engine is to estimate cost and time from timings the runner records instead. |
| 1 and 5 share | `physically-based-db` (DV), `polyhaven-hdris` (DV), `ambientcg` (DV) | material and lighting references: look-dev and material parity (1), environment materials (5). |
| 1 and 8 share | `opencolorio` (AA), `ocio-config-aces` (DV), `colour-science` (DV) | colour: one view transform baked to a LUT for Three.js and ffmpeg; a stage 8 test of the baked look. |
| 3 and 5 share | `gltf-validator` (DV) | a format-level gate in the asset adapter, beside the FAE-level checks of the character assets. |
| 5 needs 3 | `gltf-transform` (DV), `polyhaven-textures-models` (PF) | imported assets feed the asset registry (today in the character engine, `src/engines/character/system/asset-registry.ts`) and the artefact graph. |
| 1 and 2 share | `nvidia-flip` (DV) | an image metric for the parity and reference-library reports. |
| 8 and 9 share | `rclone` (DV) | delivery push (8) and cache export between sessions (9), once a destination is approved. |
| 5 and 9 share | `git-lfs` (AA) | large-file storage; only with the owner's approval of the hosting quota. |

One registry edge points forward: the planning part of stage 7 would read timings recorded by the stage 9 runner. The
runner already records them (`fae-in-repo-orchestration`: JSONL logs and timing.json per run), and
`src/pipeline/estimate.ts` already estimates render cost.

## 2. Shared infrastructure

Technologies that more than one stage uses or will use. "Stages" combines the registry `stages` field of the entry
with the code users from section 1. Versions are from the registry.

| infrastructure | stages | evidence | note |
| --- | --- | --- | --- |
| Blender 5.0.1 | `blender-cycles` 1, 2, 3, 4, 5; `blender-physics` 4; `blender-mantaflow-openvdb` 6; `blender-compositor-oiio` 8; named in the `dependencies` of 15 candidates (stages 2, 3, 4, 5, 6, 8) | `config/blender.json` (both roles, production and generation, use 5.0.1; 4.5.17 is also listed), `scripts/setup-blender.sh`; Blender-side Python in `src/engines/cycles/blender/`, `src/engines/character/generation/blender/`, `src/engines/physics/blender/` | Bundles OpenColorIO 2.4.2, Open Image Denoise 2.3.3, Embree 4, OpenVDB 12, OSL 1.14.7, MaterialX 1.39.3, OpenUSD, OpenImageIO, Rigify and the glTF/FBX/BVH importers (`blender-cycles` compatibility). Changing the production version is a re-baseline of every Cycles output. |
| ffmpeg 6.1.1 (system) | `ffmpeg` 6, 8; `ffmpeg-metrics` 1; `x264`, `svt-av1`, `opus`, `libass-ass-format` 8; named by 11 candidates (stages 1, 6, 8) | `src/lib/media/ffmpeg.ts`, `src/lib/media/encoding.ts`; `scripts/setup.sh` checks the required filters | No libvmaf filter. A second, static ffmpeg 9.1 with libvmaf is downloaded (`ffmpeg-static-build`, DV) and is planned for QC only. |
| Three.js 0.187.0, Chromium (Playwright 1.63.0), SwiftShader | `threejs`, `playwright-chromium`, `swiftshader`: 1, 2; 6 candidate add-ons need three (`three-gpu-pathtracer`, `three-vrm`, `three-vrm-springbone`, `closed-chain-ik`, `ez-tree`, `three-quarks`) | `src/engines/render/`, `src/engines/render/host/render-shot.ts` | The production renderer. Each add-on declares its own range of three versions (for example `three-quarks`: three >= 0.182), checked against the locked 0.187.0 before adoption. |
| transformers.js 3.8.1 with onnxruntime-node 1.21.0 | `transformers-js` 6, 7; named by 4 candidates (`kokoro-82m-onnx`, `kokoro-js`, `whisper-base-en-onnx`, `all-minilm-l6-v2-onnx`); onnxruntime named by 7 candidates | `src/integrations/models/models.ts`, `src/integrations/models/asr.ts`, `src/engines/audio/tts/kokoro.ts` | Narration (6), the ASR check of QC (8), and the planned embeddings of 7 all load through it. The downloaded DNSMOS and all-MiniLM checks ran on the same onnxruntime-node. |
| Local LLM adapter | `llama-cpp`, `qwen2-5-1-5b-instruct-gguf`: 7; 3 candidate models name llama.cpp (`qwen2-5-1-5b-instruct-gguf`, `qwen3-4b-gguf`, `phi-4-mini-instruct`) | `src/engines/story/llm.ts` (an OpenAI-compatible client that refuses non-loopback URLs) | One adapter for the three systems of stage 7 (Story, Interpretation, Planning). No model is wired to it today. |
| Zod schemas | `zod-json-schema-constrained-output` 7 | `src/core/schema.ts` | Validates the production spec; planned as the source of JSON schemas for LLM output (7). |
| Look library and style constants | code: 1, 2, 4, 8; style also 6 (mix) and 8 (captions) | `src/core/look/`, `src/core/style.ts`; imported by `src/engines/cycles/contract.ts`, `src/engines/physics/materials.ts`, `src/engines/qc/color-metrics.ts`, `src/engines/audio/mixer.ts`, `src/engines/editing/subtitles.ts` | Colours, typography, loudness, safe areas, lens ranges and pacing come from `src/core/style.ts` only (CLAUDE.md). |
| Artefact graph, artefact index, asset registry | code: 3, 9; planned: 5 and 7 (registry `gltf-transform`, `polyhaven-textures-models`, `all-minilm-l6-v2-onnx`) | `src/core/generation/graph.ts`, `src/pipeline/artifact-index.ts`, `src/engines/character/system/asset-registry.ts` | Built for character assets. Stages 5 and 7 plan to register and select through it. |
| Runner, cache and queue | `fae-in-repo-orchestration` 9; used by every render | `src/pipeline/runner.ts`, `src/pipeline/cache.ts`, `src/pipeline/queue.ts` | Content-hash keys decide re-renders. Any new input of a shot (a physics cache, a bake, an imported asset) must enter the key. |
| glTF 2.0 | `gltf-2-spec` 1, 3, 5 | GLTFLoader/GLTFExporter in `src/`; `src/engines/character/system/gltf-import.ts` | The exchange format between Blender and Three.js. Known losses: more than 4 skin influences, dual-quaternion skinning (`gltf-2-spec` compatibility). |
| Python environments | 20 candidates name Python, a venv or conda environment, numpy, scipy, torch or bpy (stages 1, 2, 3, 4, 5, 6, 7, 8, 9) | production Python runs only inside Blender (the three folders above) | Every other Python tool is planned in its own venv (section 5.2). |
| Resource cache | all 9 stages (30 resources) | `config/resources.json`, `scripts/fetch-resources.sh`, `tests/resources.test.ts` | Pinned by SHA-256, outside git, not read by `src/` (section 5.2). |

## 3. Resource to resource

From the `dependencies` field of each candidate entry. A dependency string is matched to a registry entry only where
it names that entry's software; everything else is an external dependency (3.2). Rejected and NOT REQUIRED entries are
left out as sources; two rejections follow from a dependency: `amass` depends on SMPL (non-commercial) and
`motion-diffusion-models` depends on SMPL and AMASS data.

### 3.1 Edges between registry entries

50 candidates name another registry entry. Status in brackets. One match is an interpretation: "an ffmpeg build with
--enable-libvmaf" is matched to `ffmpeg-static-build`, the only such build in the registry (its `acquisition.check`
found the libvmaf filter; the system `ffmpeg` has none).

| entry | stages | needs (registry entries) | `dependencies` as recorded |
| --- | --- | --- | --- |
| `threejs` (AA) | 1, 2 | `playwright-chromium` (AA) | Chromium (Playwright); Vite |
| `ocio-config-aces` (DV) | 1, 8 | `opencolorio` (AA) | OpenColorIO >= 2.5 |
| `ffmpeg-metrics` (AA) | 1 | `x264` (AA), `libass-ass-format` (AA), `flite` (AA) | libx264; libass; flite; rubberband |
| `libvmaf` (RE) | 1 | `ffmpeg-static-build` (DV) | meson/ninja build, or an ffmpeg build with --enable-libvmaf |
| `swiftshader` (AA) | 1, 2 | `playwright-chromium` (AA) | Chromium |
| `three-webgpu-renderer` (RE) | 2 | `playwright-chromium` (AA) | Chromium WebGPU on a software Vulkan driver |
| `three-gpu-pathtracer` (RE) | 2 | `threejs` (AA) | three; three-mesh-bvh; WebGPU |
| `blender-benchmark-scenes` (RE) | 2 | `blender-cycles` (AA) | Blender |
| `makehuman-cc0-assets` (AA) | 3 | `blender-cycles` (AA) | Blender 5.0.1 (generation role) |
| `mpfb2` (AA) | 3 | `blender-cycles` (AA) | Blender >= 4.2 |
| `blender-human-base-meshes` (RE) | 3 | `blender-cycles` (AA) | Blender |
| `anny-body-model` (RE) | 3 | `nvidia-warp` (RE), `trimesh` (NR) | torch>=2.0; roma; warp-lang; trimesh; safetensors; numpy |
| `ict-facekit` (RE) | 3, 4 | `blender-cycles` (AA) | numpy; Blender for transfer |
| `blender-rigify` (RE) | 3, 4 | `blender-cycles` (AA) | Blender |
| `three-vrm` (RE) | 3, 4 | `threejs` (AA) | three |
| `garmentcode` (RE) | 3, 4 | `trimesh` (NR), `libigl` (RE) | numpy<2; scipy; svgpathtools; trimesh; libigl; pyrender; cgal; nicegui; CairoSVG; cloth simulator for draping |
| `blender-physics` (AA) | 4 | `blender-cycles` (AA) | Blender |
| `myosuite` (RE) | 4 | `mujoco` (RE) | mujoco<4; gymnasium; numpy; scipy; h5py; onnxruntime |
| `cmu-mocap` (PF) | 4 | `blender-cycles` (AA) | Blender for retargeting |
| `100style` (PF) | 4 | `blender-cycles` (AA) | Blender for retargeting |
| `quaternius-ual` (RE) | 4, 5 | `blender-cycles` (AA) | Blender for retargeting |
| `three-vrm-springbone` (RE) | 4 | `threejs` (AA) | three |
| `closed-chain-ik` (RE) | 4 | `threejs` (AA) | gl-matrix; svd-js; linear-solve; three-mesh-bvh ^0.5; peer: three, urdf-loader |
| `nasa-3d-resources` (PF) | 5 | `blender-cycles` (AA) | Blender for conversion |
| `smithsonian-open-access-3d` (RE) | 5 | `meshoptimizer` (DV), `blender-cycles` (AA) | Blender or meshoptimizer for decimation |
| `blendkit` (RE) | 5 | `blender-cycles` (AA) | Blender add-on; possibly an account |
| `gltf-transform` (DV) | 5 | `meshoptimizer` (DV) | @gltf-transform/core; @gltf-transform/functions; @gltf-transform/extensions; meshoptimizer; sharp (cli only) |
| `ez-tree` (RE) | 5 | `threejs` (AA) | three |
| `kokoro-82m-onnx` (AA) | 6 | `kokoro-js` (AA), `transformers-js` (AA) | kokoro-js; @huggingface/transformers; onnxruntime-node |
| `kokoro-js` (AA) | 6 | `espeak-ng-via-phonemizer` (RE), `transformers-js` (AA) | phonemizer 1.2.1; @huggingface/transformers; onnxruntime-node |
| `whisper-base-en-onnx` (AA) | 6, 8 | `transformers-js` (AA) | @huggingface/transformers; onnxruntime-node |
| `flite` (AA) | 6 | `ffmpeg` (AA) | ffmpeg |
| `loudness-specs-bs1770-r128` (AA) | 6, 8 | `ffmpeg` (AA) | ffmpeg ebur128 |
| `hrtf-mit-kemar-sofa` (DV) | 6 | `ffmpeg` (AA) | ffmpeg sofalizer (libmysofa) |
| `openair-impulse-responses` (RE) | 6 | `ffmpeg` (AA) | ffmpeg afir |
| `piper-tts` (RE) | 6 | `espeak-ng-via-phonemizer` (RE) | onnxruntime (Python); espeak-ng data (GPL) |
| `blender-mantaflow-openvdb` (AA) | 6 | `blender-cycles` (AA) | Blender 5.0.1 |
| `three-quarks` (RE) | 6 | `threejs` (AA) | three >= 0.182; quarks.core |
| `qwen2-5-1-5b-instruct-gguf` (DV) | 7 | `llama-cpp` (DV) | llama.cpp |
| `qwen3-4b-gguf` (RE) | 7 | `llama-cpp` (DV) | llama.cpp |
| `phi-4-mini-instruct` (RE) | 7 | `llama-cpp` (DV) | llama.cpp |
| `all-minilm-l6-v2-onnx` (DV) | 7 | `transformers-js` (AA) | @huggingface/transformers |
| `ffmpeg` (AA) | 6, 8 | `x264` (AA), `libass-ass-format` (AA), `flite` (AA) | libx264; libass; libflite; librubberband; libmysofa; libzimg |
| `vmaf` (PF) | 8 | `ffmpeg-static-build` (DV) | ffmpeg built with --enable-libvmaf |
| `x264` (AA) | 8 | `ffmpeg` (AA) | ffmpeg |
| `svt-av1` (AA) | 8 | `ffmpeg` (AA) | ffmpeg |
| `opus` (AA) | 8 | `ffmpeg` (AA) | ffmpeg |
| `libass-ass-format` (AA) | 8 | `ffmpeg` (AA) | ffmpeg; HarfBuzz; FriBidi; fontconfig |
| `ffv1-matroska-archive` (PF) | 8 | `ffmpeg` (AA) | ffmpeg |
| `blender-compositor-oiio` (AA) | 8 | `blender-cycles` (AA) | Blender 5.0.1 |

Most-needed entries: `blender-cycles` 15, `ffmpeg` 9, `threejs` 6, `transformers-js` 4, `playwright-chromium` 3,
`llama-cpp` 3, `x264` 2, `libass-ass-format` 2, `flite` 2, `ffmpeg-static-build` 2.

### 3.2 External dependencies shared by several candidates

Dependencies without a registry entry of their own, counted over the candidates. They are the technologies several
stages would share if those candidates were adopted.

| dependency | candidates | stages | entries |
| --- | ---: | --- | --- |
| numpy | 12 | 1, 2, 3, 4, 7, 8 | `openimageio`, `nvidia-flip`, `colour-science`, `anny-body-model`, `ict-facekit`, `libigl`, `garmentcode`, `mujoco`, `myosuite`, `nvidia-warp`, `ipc-toolkit`, `spacy` |
| scipy | 5 | 1, 3, 4, 8 | `colour-science`, `libigl`, `garmentcode`, `myosuite`, `ipc-toolkit` |
| torch | 3 | 1, 2, 3, 6 | `lpips`, `anny-body-model`, `chatterbox-tts` |
| a Python version, venv or conda environment | 10 | 1, 2, 4, 5, 6, 7, 8, 9 | `nvidia-flip`, `mitsuba-3`, `mujoco`, `infinigen`, `piper-tts`, `chatterbox-tts`, `montreal-forced-aligner`, `spacy`, `opentimelineio`, `reuse-tool` |
| onnxruntime (Node or Python) | 7 | 4, 6, 7, 8 | `myosuite`, `kokoro-82m-onnx`, `kokoro-js`, `whisper-base-en-onnx`, `piper-tts`, `dnsmos-p835`, `transformers-js` |
| three-mesh-bvh | 2 | 2, 4 | `three-gpu-pathtracer`, `closed-chain-ik` |
| a cloth simulator | 1 | 3, 4 | `garmentcode` |

## 4. Resource to stage

Which stages depend on which technologies. Every candidate lists its stages; the per-stage lists are in
[GLOBAL_TECHNOLOGY_AUDIT.md](GLOBAL_TECHNOLOGY_AUDIT.md#9-stage-by-stage) and RESOURCE_REGISTRY.md. Here: how many
candidates two stages share, and the 48 candidates that serve more than one stage or name Stage III Parts.

### 4.1 Candidates shared by two stages

Number of candidates whose `stages` contain both stages. The diagonal is the number of candidates of the stage.

| stage | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 23 | 12 | 2 | 1 | 7 | 0 | 0 | 3 | 0 |
| 2 |  | 18 | 2 | 1 | 3 | 0 | 0 | 1 | 0 |
| 3 |  |  | 15 | 7 | 4 | 1 | 0 | 0 | 0 |
| 4 |  |  |  | 19 | 2 | 1 | 0 | 0 | 0 |
| 5 |  |  |  |  | 22 | 0 | 0 | 0 | 1 |
| 6 |  |  |  |  |  | 18 | 2 | 4 | 0 |
| 7 |  |  |  |  |  |  | 14 | 0 | 0 |
| 8 |  |  |  |  |  |  |  | 24 | 1 |
| 9 |  |  |  |  |  |  |  |  | 15 |

Pairs with the most shared candidates: 1 and 2 (12), 1 and 5 (7), 3 and 4 (7), 3 and 5 (4), 6 and 8 (4).

### 4.2 Candidates in more than one stage, or in a Stage III Part

The last column is the entry's `futureIntegration` field as recorded, which says how each stage would use it. "Parts"
are Stage III Parts inside global stage 4.

| entry | status | stages | Parts | `futureIntegration` |
| --- | --- | --- | --- | --- |
| `lpips` | RE | 1, 2 |  | Only if FLIP proves insufficient in Stage 1; verify the torchvision weight licence first. |
| `mesa-lavapipe` | RE | 1, 2 |  | Stage 2 benchmark only; if adopted, scripts/setup.sh must install and pin it. |
| `nvidia-flip` | DV | 1, 2 |  | Stage 1: add as an optional metric next to PSNR/SSIM in the parity and reference-library reports; document thresholds in docs/TESTING.md. |
| `openexr` | AA | 1, 2 |  | Stage 1: optional EXR output for Cycles shots and for look-dev stills. |
| `openimageio` | AA | 1, 2 |  | Stage 1: move parity and reference-library comparisons that currently work on 8-bit PNG to EXR in linear light. |
| `openpbr` | RE | 1, 2 |  | Stage 1: use as the naming reference when docs/MATERIALS.md is next revised. |
| `playwright-chromium` | AA | 1, 2 |  | None until the image changes. |
| `swiftshader` | AA | 1, 2 |  | Stage 2: benchmark SwiftShader against lavapipe for the same frames before any renderer change. |
| `threejs` | AA | 1, 2 |  | None needed. The locked version equals the current npm release; re-check at the next deliberate upgrade. |
| `blender-cycles` | AA | 1, 2, 3, 4, 5 | II, III, V, VI | Stage 2 (engine evaluation): decide whether production moves to the 5.2 LTS line; needs a parity re-baseline per docs/BLENDER_ENVIRONMENT.md. |
| `materialx` | RE | 1, 2, 5 |  | Stage 2: only if a third renderer is adopted; otherwise the two-backend contract is cheaper. |
| `opencolorio` | AA | 1, 2, 8 |  | Stage 1: if one view transform must be identical in both renderers, bake it with OCIO (ociobakelut) to a LUT and apply the LUT in Three.js and ffmpeg. Stage 8 (from the stage 6-9 audit): Stage 8: a test that bakes the look to a 33-point cube, applies it with ffmpeg lut3d and compares with the shader output within a tolerance. |
| `gltf-2-spec` | AA | 1, 3, 5 |  | Stage 5: use KHR_xmp_json_ld or extras for licence/provenance metadata inside imported assets. |
| `ambientcg` | DV | 1, 5 |  | Stage 5: a small, owner-approved starter set (ground, concrete, metal, fabric) at 1K for look-dev of the first data-driven set. |
| `gltf-sample-assets` | RE | 1, 5 |  | Stage 1/5: optional importer regression set. |
| `physically-based-db` | DV | 1, 5 |  | Stage 1: cross-check docs/MATERIALS.md entries; Stage 5: default parameters for new environment materials. |
| `polyhaven-hdris` | DV | 1, 5 |  | Stage 1 look-dev: one neutral studio HDRI as a shared lighting reference for material parity tests; Stage 5 for exteriors. |
| `colour-science` | DV | 1, 8 |  | Stage 1: an independent cross-check of the colour-chart sheet in docs/color/. |
| `ocio-config-aces` | DV | 1, 8 |  | Stage 8: reference only, together with the opencolorio entry; no production change without owner approval. |
| `openusd` | AA | 2, 3, 5 |  | Stage 5 scene assembly/layout-as-data could export USD for external review; Stage 2 if another renderer is trialled. |
| `blender-human-base-meshes` | RE | 3 | III | Stage 3 asset, used during internal Stage III Part III (global stage 4, S3-1 correctives): donor shapes after a wrap/transfer to the MakeHuman topology; commit the licence statement next to any derived asset. |
| `blender-rigify` | RE | 3, 4 | IV | Stage III Part IV: only as an intermediate rig for retargeting mocap in Blender before baking to the MakeHuman skeleton. |
| `garmentcode` | RE | 3, 4 | II | Stage III Part II: one garment (a tunic) generated from a FAE body's measurements, draped in Blender cloth, judged by the existing appearance gates. |
| `ict-facekit` | RE | 3, 4 | V | Stage III Part V (S3-7 facial rig): evaluate as the expression basis for jaw-open and lip shapes. |
| `libigl` | RE | 3, 4 | III | Stage III Part III: compare its weights against the current smoothed MakeHuman weights on the C10 pose set. |
| `three-vrm` | RE | 3, 4 | IV, V | Stage III Part IV: use the humanoid bone list as the neutral naming for a retargeting map; no format adoption. |
| `rhubarb-lip-sync` | DV | 3, 4, 6 | V | Stage III Part V: prototype viseme track -> jaw/lip shape keys on one talking shot; needs the facial rig of S3-7 first. |
| `gltf-validator` | DV | 3, 5 |  | Stage 5: gate in the asset adapter (docs/character-system/ASSET_VALIDATION.md already defines FAE-level checks; this adds format-level ones). |
| `100style` | PF | 4 | IV | Optional second source of clips after the CMU subset is working; used once for measurements only (close-out of Part VI). |
| `blender-physics` | AA | 4 | II, V | Stage III Part II/V: garment drape on generated bodies and hair secondary motion, baked and replayed in both renderers. |
| `closed-chain-ik` | RE | 4 | IV | Stage III Part IV step 1 (arm IK to a solved grip frame): compare against an analytic two-bone solver first. |
| `cmu-mocap` | PF | 4 | IV | Stage III Part IV: pick 5-10 clips (walk, sit, reach, turn), retarget in Blender, compare with the procedural gait on the S02 locomotion metrics. |
| `ipc-toolkit` | RE | 4 | II | Stage III Part II: first use as an independent penetration/CCD oracle for the garment-layer collision gate (S3-3). |
| `jolt-physics` | AA | 4 | I, VI | Adopted in Stage III Part VI as an optional, opt-in second solver ([ADR-034](../physics/adr/ADR-034-jolt-adoption.md)); production use needs a settling-pile scenario, a cross-platform determinism decision, QC on real shots and the owner's approval. |
| `mujoco` | RE | 4 | I, IV, VI | Stage III Part IV: validation-only role - replay FAE joint trajectories on a MuJoCo humanoid built from the generated skeleton and report torque/limit violations. |
| `myosuite` | RE | 4 | IV | Stage III Part IV: optional source of joint-limit and hand-opposition reference values for the grasp and posture systems. |
| `nvidia-warp` | RE | 4 | II, III, V, VI | Stage III Part VI: include in the final technology evaluation with the repository's cloth scenes (hang, drape) on CPU. |
| `rapier-deterministic` | AA | 4 | I, II, IV, VI | Current; the locked version is the newest published. |
| `rbds-running` | RE | 4 | IV | None planned: measured for the bounds of the motion engine's run (docs/motion/README.md) and the run of the locomotion plan (docs/FOOT_CONTACT.md). |
| `three-vrm-springbone` | RE | 4 | V | Stage III Part V (S3-8): reference implementation to compare against an in-house deterministic spring chain. |
| `wbds-walking` | RE | 4 | IV | None planned: measured for the bounds of the motion engine's walk (docs/motion/README.md) and of the straight walk of the locomotion plan (docs/FOOT_CONTACT.md). |
| `quaternius-ual` | RE | 4, 5 | IV | Needs the owner's decision (or the author's written confirmation of CC0) before any download. |
| `git-lfs` | AA | 5, 9 |  | Stage 9: use only with owner approval of the hosting quota; otherwise manifest + external storage. |
| `cmudict` | DV | 6, 7 |  | Stages 6–7: use in the story validator (speakable-word check, syllable-based duration estimate) and as a permissive G2P base. |
| `transformers-js` | AA | 6, 7 |  | Stage 7: use for embeddings (all-MiniLM-L6-v2) now; keep generation on llama.cpp. |
| `dnsmos-p835` | DV | 6, 8 |  | Stage 6: add as a WARN-level QC metric and calibrate thresholds on existing Kokoro and flite outputs first. |
| `ffmpeg` | AA | 6, 8 |  | Stage 8: record 'ffmpeg -version' and the build configuration in each delivery manifest; treat the binary like a pinned dependency. |
| `loudness-specs-bs1770-r128` | AA | 6, 8 |  | Stage 8: keep one measured cross-check of the mixer's own meter against ffmpeg ebur128 in the QC report. |
| `whisper-base-en-onnx` | AA | 6, 8 |  | Stage 6: evaluate word-level timestamps as forced-alignment source for captions and visemes before adding any aligner dependency. |
| `rclone` | DV | 8, 9 |  | Stage 9: 'fae cache export\|import' and 'fae deliver --push' wrappers once a destination is approved. |

## 5. Download once, isolate, adapt, conflicts

### 5.1 Download once

Each downloaded resource is stored once, in `assets/cache/resources/<id>/`, pinned in `config/resources.json`,
whatever the number of stages that use it. These downloaded or prepared resources serve more than one stage, so no
stage should fetch its own copy:

| entry | status | stages | size |
| --- | --- | --- | ---: |
| `ocio-config-aces` | DV | 1, 8 | 0.03 MB |
| `nvidia-flip` | DV | 1, 2 | 0.42 MB |
| `colour-science` | DV | 1, 8 | 9.07 MB |
| `physically-based-db` | DV | 1, 5 | 0.34 MB |
| `polyhaven-hdris` | DV | 1, 5 | 6.31 MB |
| `rhubarb-lip-sync` | DV | 3, 4, 6 | 87.23 MB |
| `ambientcg` | DV | 1, 5 | 9.35 MB |
| `gltf-validator` | DV | 3, 5 | 0.11 MB |
| `cmudict` | DV | 6, 7 | 3.62 MB |
| `dnsmos-p835` | DV | 6, 8 | 1.16 MB |
| `rclone` | DV | 8, 9 | 31.75 MB |

- Models that are already used (Kokoro-82M, Whisper base.en) are downloaded once into the model cache of the models
  integration (`FAE_MODEL_CACHE` in `src/integrations/models/manifest.ts`) and shared by stages 6 and 8.
- Blender is installed once per version by `scripts/setup-blender.sh` (versions and roles in `config/blender.json`)
  and serves stages 1–6 and 8 (registry entries `blender-cycles`, `blender-physics`, `blender-mantaflow-openvdb`,
  `blender-compositor-oiio`).
- A second copy of a library that is already present should not be downloaded without a reason: see the duplicate
  versions in 5.4.

### 5.2 Keep isolated until the stage that uses it

| what | how it is kept apart, and the evidence |
| --- | --- |
| All DOWNLOADED AND VERIFIED resources | They stay in the git-ignored cache. `tests/resources.test.ts` checks that every one has `integration` beginning with "not integrated", that seven npm package names from the downloads are not dependencies in `package.json`, and that no tracked file under `src/` reads the cache. |
| All PREPARED FOR FUTURE INTEGRATION resources | Not fetched. Licence read and source noted; each waits for its stage (GLOBAL_TECHNOLOGY_AUDIT.md section 6). |
| Motion capture data (`cmu-mocap`, `100style`) | Clips and retargeted derivatives stay out of git (`cmu-mocap` risks: committing them could count as redistribution). Only a manifest and a licence statement would be committed (`install` field). |
| Python tools | Each in an isolated venv, as the `install` fields say: for example `nvidia-flip` (a cp312 wheel; the system Python is 3.13), `colour-science`, `garmentcode` (numpy<2), `myosuite` (a separate venv because of mujoco<4), `infinigen` (Python 3.11 and bpy 4.2.0), `nvidia-warp`, `piper-tts`, `opentimelineio`; `reuse-tool` in CI only. Production Python runs only inside Blender. |
| The static ffmpeg build | `ffmpeg-static-build`: planned for QC only, never as the production encoder; a setup script with URL and SHA-256 in config, like `scripts/setup-blender.sh`. |
| The physics engine | Opt-in: `required: false` in `src/engines/physics/manifest.ts`; `FAE_GARMENT_PHYSICS` defaults to disabled; no production stage uses garment physics (`src/engines/physics/garment/modes.ts`). |
| The Cycles backend | Opt-in: `required: false` in `src/engines/cycles/manifest.ts`, selected with `FAE_CYCLES`. |
| Local LLM | `llama-cpp` and `qwen2-5-1-5b-instruct-gguf` are downloaded only. The adapter `src/engines/story/llm.ts` refuses non-loopback URLs; no model is wired to it. |
| Storage and upload tools | `rclone` has no remote and uploaded nothing; credentials, if the owner chooses a destination, only through the environment's secret store (`rclone` dependencies). |

### 5.3 Adapters and compatibility layers

| system | stages | layer that exists | layer that is planned (registry entry) |
| --- | --- | --- | --- |
| Physics solvers | 4 | The `SolverAdapter` interface (`src/engines/physics/solver.ts`); Rapier is the default (`src/engines/physics/adapters/rapier.ts`); Jolt is an optional second adapter chosen by name (`src/engines/physics/adapters/jolt.ts`, `src/engines/physics/solvers.ts`). | Jolt in production only after the conditions of [ADR-034](../physics/adr/ADR-034-jolt-adoption.md) (`jolt-physics`). MuJoCo in a validation-only role (`mujoco`). Blender cloth is a second cloth model beside Rapier's (`blender-physics` risks). |
| Render backends | 1, 2 | `src/pipeline/backends.ts` chooses Three.js or Cycles; `src/engines/cycles/contract.ts` translates the runtime payload. | MaterialX only if a third renderer is adopted (`materialx`). |
| Colour | 1, 8 | Three.js tone mapping and the shared grade (`src/core/look/`); OpenColorIO only inside Blender. | One view transform baked with OCIO to a LUT and applied in Three.js and ffmpeg (`opencolorio`). |
| Motion capture | 4 (Part IV) | — | Retarget in Blender, with Rigify as an intermediate rig (`blender-rigify`), the three-vrm humanoid bone list as neutral names (`three-vrm`), baked to the MakeHuman skeleton; foot-contact repair (`cmu-mocap`). |
| Asset import | 3, 5 | glTF import for character assets (`src/engines/character/system/gltf-import.ts`) and the asset registry. | An import step: inspect, validate, resize textures, write provenance (`gltf-transform`, `gltf-validator`), LOD with `meshoptimizer`, feeding the asset registry. |
| Lip sync | 4 (Part V) | — | A Rhubarb viseme track mapped to jaw and lip shape keys (`rhubarb-lip-sync`). |
| Voice | 6 | The provider interface `src/engines/audio/tts/provider.ts` (Kokoro, recorded takes, flite as scratch). | A permissive G2P (`cmudict`) or an out-of-process phonemiser if the eSpeak NG finding (5.4) requires it. |
| LLM | 7 | `src/engines/story/llm.ts` (loopback only). | Zod-derived JSON schemas per task; a pinned llama-server started by a script (`llama-cpp`, `zod-json-schema-constrained-output`). |
| Text analysis and screenplay import | 7 | — | A small text-analysis interface in `src/engines/story/` so `wink-nlp` can be swapped; a mapping from Fountain elements to shots and narration (`fountain-format`). |
| Timeline and delivery formats | 8 | `src/pipeline/deliver.ts` (checksummed manifest). | A one-way OTIO exporter (`opentimelineio`); a BagIt option (`bagit`); a MediaInfo cross-check (`mediainfo`). |
| Spatial audio | 6 | — | An optional bus through ffmpeg sofalizer with the HRTF file (`hrtf-mit-kemar-sofa`). |
| Simulation bakes | 6, 2, 9 | — | A Mantaflow bake step in the Cycles adapter, with the domain settings hashed into the shot key (`blender-mantaflow-openvdb`). |
| Storage | 8, 9 | — | Wrappers for cache export/import and delivery push once a destination is approved (`rclone`). |

### 5.4 Architectural conflicts and risks

| conflict | stages | evidence |
| --- | --- | --- |
| GPL-3.0 eSpeak NG inside kokoro-js | 6 | `kokoro-js` depends on phonemizer 1.2.1, which declares Apache-2.0 but contains compiled eSpeak NG (GPL-3.0); `scripts/deps-report.mjs` sees only the declared licence. `piper-tts` also needs eSpeak NG data. Finding F1 of GLOBAL_TECHNOLOGY_AUDIT.md; owner decision. |
| OpenColorIO 2.5 config, Blender with 2.4.2 | 1, 2, 8 | `ocio-config-aces` needs OCIO >= 2.5 (`dependencies`); the OCIO 2.4.2 bundled with Blender 5.0.1 refuses it (`acquisition.check`). Finding F5. |
| Two ffmpeg binaries | 6, 8 | System 6.1.1 (`ffmpeg`) and the static 9.1 build (`ffmpeg-static-build`). A second binary must never replace the production encoder silently. Finding F4. |
| Two versions of one library | 1, 5, 8 | `meshoptimizer` 1.3.0 downloaded, 1.1.1 in the lockfile; HarfBuzz 8.3.0 inside libass and 15.0.0 in `harfbuzzjs` (risk: layout and render drift apart); OpenColorIO 2.4.2 in Blender and 2.6.0 used for the check; MaterialX 1.39.3 in Blender, 1.39.6 on PyPI. |
| Version pins that cannot share one environment | 1, 3, 4, 5 | `myosuite` needs mujoco<4 while the physics audit measured MuJoCo 4.1.0; `garmentcode` pins numpy<2; `infinigen` pins bpy 4.2.0 and Python 3.11 (a third Blender beside 5.0.1 and 4.5.17); `nvidia-flip` has a cp312 wheel only. |
| Python beside TypeScript | all | 20 candidates need Python or a conda environment (section 2). The pipeline is TypeScript plus Blender-side Python; each Python tool needs its own pinned environment. |
| One upgrade touches three stages | 6, 7, 8 | `transformers-js` is locked at 3.8.1 (npm latest 4.3.2). Kokoro, Whisper and the planned embeddings all load through it. |
| glTF exchange limits | 3, 4, 5 | At most 4 skin influences and no dual-quaternion skinning in glTF (`gltf-2-spec`). Stage III Part III (skinning, correctives) and imported stage 5 assets are affected by it. |
| GPU-only technologies | 2, 4 | `unreal-engine-5`, `nvidia-omniverse-rtx`, `physx-5` (GPU features), `nvidia-audio2face-3d` are rejected because the container has no GPU; `nvidia-warp` runs on CPU but publishes only CUDA performance. |
| Earlier stages need a later one | 1, 2, 3, 5 | The render and Cycles engines need the character engine, and the character engine needs the render runtime and the set anchors of the catalogue (section 1.2). An interface change in either engine affects the other, and the planned order (1.3) does not show this. |
| Every new shot input must enter the cache key | 2, 4, 5, 6, 9 | Physics caches, simulation bakes and imported assets change frames; the runner re-renders only when the content hash changes (`src/pipeline/cache.ts`; `blender-mantaflow-openvdb` futureIntegration). |
| Stage lists in the two records (resolved) | 1, 3, 4, 6, 8 | `config/resources.json` listed fewer stages than the registry for `rhubarb-lip-sync` and `ocio-config-aces`. Both now carry the registry's stages, and `tests/resources.test.ts` requires the two records to agree for every pinned resource. The registry is authoritative. |

## 6. Graphs

### 6.1 Stages in code today

Solid arrows are code edges (section 1.2); "models" is `src/integrations/models/`. Stage 9 (`src/pipeline/engines.ts`)
imports every engine manifest, so it has an arrow to every other node. Stage 5 has no engine of its own: its sets live
in the render engine.

```mermaid
flowchart LR
  S1["1 Visual and Rendering"]
  S2["2 Rendering Engine Evaluation and Technology Selection"]
  S3["3 Character and Anatomy"]
  S4["4 Physics and Animation"]
  S5["5 Assets and Environment"]
  S6["6 Audio and Cinematic Effects"]
  S7["7 Story and Content Generation"]
  S8["8 Post-Production and Delivery"]
  S9["9 Production Orchestration and Optimization"]
  M["models integration"]
  S1 --> S3
  S3 --> S1
  S3 --> S5
  S2 --> S1
  S2 --> S3
  S4 --> S3
  S4 --> S1
  S6 --> S5
  S6 --> S3
  S6 --> S4
  S7 --> S1
  S7 --> S5
  S7 --> S3
  S7 --> S6
  S8 --> S6
  S8 --> S7
  S8 --> S1
  S6 --> M
  S8 --> M
  S9 --> M
  S9 --> S1
  S9 --> S2
  S9 --> S3
  S9 --> S4
  S9 --> S5
  S9 --> S6
  S9 --> S7
  S9 --> S8
```

### 6.2 Stages as planned

Dashed arrows are planned edges (section 1.3); *proposed* edges are labelled.

```mermaid
flowchart LR
  S1["1 Visual and Rendering"]
  S2["2 Rendering Engine Evaluation and Technology Selection"]
  S3["3 Character and Anatomy"]
  S4["4 Physics and Animation"]
  S5["5 Assets and Environment"]
  S6["6 Audio and Cinematic Effects"]
  S7["7 Story and Content Generation"]
  S8["8 Post-Production and Delivery"]
  S9["9 Production Orchestration and Optimization"]
  S2 -. proposed .-> S1
  S3 -.-> S1
  S3 -.-> S2
  S4 -.-> S3
  S4 -.-> S1
  S4 -.-> S2
  S5 -.-> S1
  S5 -.-> S3
  S6 -.-> S4
  S6 -.-> S5
  S7 -.-> S3
  S7 -.-> S4
  S7 -.-> S5
  S7 -.-> S6
  S8 -.-> S1
  S8 -.-> S2
  S8 -.-> S3
  S8 -.-> S4
  S8 -.-> S5
  S8 -.-> S6
  S8 -.-> S7
  S9 -. proposed .-> S1
  S9 -. proposed .-> S2
  S9 -. proposed .-> S3
  S9 -. proposed .-> S4
  S9 -. proposed .-> S5
  S9 -. proposed .-> S6
  S9 -. proposed .-> S7
  S9 -. proposed .-> S8
```

### 6.3 Plain-text adjacency

Stage: needs (code) | needs (planned).

```text
1 Visual & Rendering: 3 | —
2 Rendering Engine Evaluation & Technology Selection: 1, 3 | 1 (proposed)
3 Character & Anatomy: 1, 5 | 1, 2
4 Physics & Animation: 1, 3 | 3; Part VI also 1, 2
5 Assets & Environment: — (sets live in the render engine) | 1, 3
6 Audio & Cinematic Effects: 3, 4, 5, models | 4, 5
7 Story & Content Generation: 1, 3, 5, 6 | 3, 4, 5, 6
8 Post-Production & Delivery: 1, 6, 7, models | 1–7
9 Production Orchestration & Optimization: all engines | 1–8 (proposed)
```

### 6.4 Shared technologies and the stages that use them

```text
Blender 5.0.1                              1, 2, 3, 4, 5, 6, 8
ffmpeg (system 6.1.1)                      1, 6, 8
Three.js + Chromium + SwiftShader          1, 2
transformers.js + onnxruntime-node         6, 7, 8
local LLM adapter (llama.cpp)              7
look library and style                     1, 2, 4, 6, 8
artefact graph and asset registry          3, 9 (planned: 5, 7)
runner, cache, queue                       9 (every render)
glTF 2.0                                   1, 3, 5
resource cache (assets/cache/resources)    1–9
```

The stages of each line come from section 2: registry `stages` of the entry plus the code users. Blender:
`blender-cycles` 1–5, `blender-mantaflow-openvdb` 6, `blender-compositor-oiio` 8.

## 7. Keeping this page current

- A new or changed registry entry: update sections 3–5 from the entry's `dependencies`, `stages`, `stage3Parts` and
  `futureIntegration` fields.
- A new import between engines or a changed manifest `dependsOn`: update sections 1.2 and 6.1.
- A stage plan change: update GLOBAL_ROADMAP.md first, then sections 1.3 and 6.2.
- Integrating a resource is a separate change at its stage, with a reason in [TECH_STACK.md](../TECH_STACK.md).
