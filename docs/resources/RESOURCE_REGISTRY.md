# Resource registry

Every technology, library, model, dataset, asset source, service and tool audited for the nine-stage FAE roadmap
([GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md)). Stage numbers in this document are global stages. The data is
[registry.json](registry.json); the tables below are generated from it. The audit report, with the findings that need
the owner, is [GLOBAL_TECHNOLOGY_AUDIT.md](GLOBAL_TECHNOLOGY_AUDIT.md); the dependency map is
[CROSS_STAGE_DEPENDENCIES.md](CROSS_STAGE_DEPENDENCIES.md).

## What a status means

A status is a fact about this repository on the check date. It is not a plan to integrate.

| status | meaning |
| --- | --- |
| ALREADY AVAILABLE | Already in the repository, its lockfile, or the configured toolchain (for example Blender 5.0.1). |
| DOWNLOADED AND VERIFIED | Downloaded, pinned by SHA-256, compared with an upstream-published hash where one exists, and a basic functional check run. Never means integrated. |
| INSTALLED AND CONFIGURED | Installed and configured for use by FAE. No resource of this audit is in this class. |
| PREPARED FOR FUTURE INTEGRATION | Licence read, source reachable, size known where it could be measured. Nothing fetched or configured. Waits for its stage. |
| REQUIRES FURTHER EVALUATION | Not decided: a measurement, a licence question or a design decision is open (see its `risks` and `futureIntegration`). |
| REJECTED — LICENSE | Not usable in commercial production: AGPL in the production chain, non-commercial terms, or terms that could not be verified. |
| REJECTED — TECHNICAL COMPATIBILITY | Does not fit the platform (CPU only, Linux, headless, Node/TypeScript and Blender pipeline). |
| NOT REQUIRED | Covered by something FAE already has, or outside FAE's needs. |

Each entry also records:

- `licence.verified`: true only when a primary licence text was read on the check date.
- `productionEligible`: yes / conditional / no.
- `decision`: already-available / download-now / prepare-later / evaluate-only / reject.

## Rules the tests enforce

`tests/resources.test.ts` checks:

- Only the eight status classes and the nine stages are used. Every entry has the audit fields.
- No AGPL or non-commercial resource is marked usable in production.
- No resource with an unread licence is marked usable in production. Two kinds are exempt: published specifications
  and the project's own code.
- The downloaded-and-verified entries are exactly the resources pinned in `config/resources.json`, with the same
  hashes and stages. Each has a recorded check and a read licence that is not AGPL or non-commercial (GPL is not
  excluded: `ffmpeg-static-build` is a GPL-3.0 binary).
- Every pinned file has an https URL, a size and a SHA-256; every pinned resource is marked "not integrated".
- Seven of the downloaded npm packages (pixelmatch, @gltf-transform/core, property-graph, gltf-validator, wink-nlp,
  wink-eng-lite-web-model, meshoptimizer) are not dependencies in `package.json`; fountain-js and harfbuzzjs are not
  in that list. No tracked file under `src/` names the download cache folder.
- The tables below match `registry.json`.

## Updating

1. Edit `registry.json`.
2. If a download changes, edit `config/resources.json` and run `scripts/fetch-resources.sh <id>`.
3. Run `node scripts/resources-report.mjs --write`, then `npm run check`.

Integrating a resource into the product is a separate change, made at its roadmap stage. It needs a reason in
[TECH_STACK.md](../TECH_STACK.md).

<!-- generated:start (node scripts/resources-report.mjs --write) -->

Registry checked on 2026-12-11: 183 resources. A resource can serve several stages, so the stage columns add up to more than the total.

| status | total | S1 | S2 | S3 | S4 | S5 | S6 | S7 | S8 | S9 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ALREADY AVAILABLE | 36 | 10 | 8 | 5 | 4 | 4 | 8 | 2 | 10 | 5 |
| DOWNLOADED AND VERIFIED | 30 | 7 | 1 | 2 | 1 | 6 | 4 | 6 | 9 | 6 |
| INSTALLED AND CONFIGURED | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| PREPARED FOR FUTURE INTEGRATION | 7 | 0 | 0 | 0 | 2 | 2 | 0 | 0 | 3 | 0 |
| REQUIRES FURTHER EVALUATION | 53 | 6 | 9 | 8 | 14 | 10 | 6 | 6 | 2 | 4 |
| REJECTED — LICENSE | 35 | 0 | 2 | 7 | 9 | 4 | 6 | 6 | 2 | 4 |
| REJECTED — TECHNICAL COMPATIBILITY | 6 | 0 | 2 | 0 | 3 | 0 | 0 | 0 | 0 | 1 |
| NOT REQUIRED | 16 | 0 | 1 | 0 | 1 | 3 | 1 | 3 | 2 | 7 |

Stages: S1 Visual & Rendering; S2 Rendering Engine Evaluation & Technology Selection; S3 Character & Anatomy; S4 Physics & Animation; S5 Assets & Environment; S6 Audio & Cinematic Effects; S7 Story & Content Generation; S8 Post-Production & Delivery; S9 Production Orchestration & Optimization.

## Downloaded and verified

Pinned in `config/resources.json`, restored by `scripts/fetch-resources.sh` into `assets/cache/resources/` (git-ignored). None is integrated.

| id | version | licence | stages | MB | check |
| --- | --- | --- | --- | ---: | --- |
| ocio-config-aces | v4.0.0 (2025-10-02): cg-config-v4.0.0_a… | BSD-3-Clause | 1, 8 | 0.0 | Text config, ocio_profile_version 2.5. Loaded and validated with OpenColorIO 2.6.0 (PyPI, in a scratch venv):… |
| nvidia-flip | 1.7 (PyPI flip-evaluator, 2025-11-07) | BSD-3-Clause | 1, 2 | 0.4 | Installed into a Python 3.12 venv (the wheel is cp312; the system python3 is 3.13) with numpy, which the whee… |
| pixelmatch | 8.0.0 | ISC | 1 | 0.0 | Imported from an isolated node_modules: 10 differing pixels counted on a 16x16 test pair with 10 changed pixe… |
| colour-science | 0.4.7 (PyPI, 2025-12-06) | BSD-3-Clause | 1, 8 | 9.1 | Installed with numpy into a Python 3.12 scratch venv: colour 0.4.7; sRGB 0.5 grey -> XYZ [0.2034, 0.214, 0.23… |
| physically-based-db | v2 data files (deploy/v2), rolling (che… | CC0-1.0 | 1, 5 | 0.3 | Parsed: schemaVersion 2.2, header licence "CC0 1.0 Universal", 122 materials with name, color, metalness, rou… |
| polyhaven-hdris | rolling (checked 2026-12-11) | CC0-1.0 | 1, 5 | 6.3 | Radiance header read (#?RADIANCE, 32-bit_rle_rgbe, 2048x1024), then decoded with ffmpeg 6.1.1 to 32-bit float… |
| rhubarb-lip-sync | 1.14.0 | MIT | 3, 4, 6 | 87.2 | Unzipped; the binary prints "Rhubarb Lip Sync version 1.14.0"; no missing shared libraries (ldd). Run on a 1.… |
| ambientcg | rolling (checked 2026-12-11) | CC0-1.0 | 1, 5 | 9.4 | Zip unpacked: Color, NormalGL, NormalDX, Roughness, AmbientOcclusion, Displacement JPGs, .mtlx, .usdc, .blend… |
| gltf-transform | 4.5.1 | MIT | 5 | 0.4 | With property-graph 4.1.0 (its only dependency) in an isolated node_modules: a one-triangle Document written… |
| meshoptimizer | 1.3.0 (npm latest); 1.1.1 already in th… | MIT | 5 | 0.1 | MeshoptEncoder/MeshoptDecoder (WASM) ready; an index buffer encoded and decoded back unchanged. |
| gltf-validator | 2.0.0-dev.3.10 (npm latest; pubspec on… | Apache-2.0 | 5, 3 | 0.1 | validateBytes on the gltf-transform test GLB: validator 2.0.0-dev.3.10, 0 errors, 0 warnings. |
| hrtf-mit-kemar-sofa | mit_kemar_normal_pinna.sofa (file dated… | LicenseRef-MIT-KEMAR (no usage restrict… | 6 | 1.2 | Read with h5py 3.16.0 (BSD-3-Clause, scratch venv): SOFA SimpleFreeFieldHRIR 1.0, Data.IR 710 directions x 2… |
| cmudict | rolling (checked 2026-12-11) | BSD-2-Clause | 6, 7 | 3.6 | 135166 lines; "archive AA1 R K AY2 V" and "signal S IH1 G N AH0 L" present. |
| dnsmos-p835 | rolling (checked 2026-12-11; sig_bak_ov… | CC-BY-4.0 AND MIT | 6, 8 | 1.2 | Loaded and run with onnxruntime-node 1.21.0 (already in node_modules): input_1 [1,144160] float, 3 raw scores… |
| llama-cpp | v1.1.1 (2026-12-04); nightly build tags… | MIT | 7 | 23.9 | Unpacked; llama-completion reports version 1.1.1-dev (build 13171, commit 88405c1af). With the Qwen2.5-1.5B q… |
| qwen2-5-1-5b-instruct-gguf | Qwen2.5-1.5B-Instruct-GGUF (HF rev 91ca… | Apache-2.0 | 7 | 1117.3 | Loaded and run with llama.cpp b13171 (see llama-cpp). The answer to "List three sounds of an empty archive ro… |
| fountain-format | fountain-js 1.2.4 (npm, 2023-11-14); Fo… | MIT | 7 | 0.0 | fountain-js 1.2.4 (CommonJS) parsed a 5-element test script: title "The Last Signal"; tokens title, scene_hea… |
| wink-nlp | wink-nlp 2.4.0 (2025-06-30); wink-eng-l… | MIT | 7 | 1.2 | wink-nlp 2.4.0 with the model: 2 sentences, 11 tokens from a two-sentence test text. |
| all-minilm-l6-v2-onnx | Xenova/all-MiniLM-L6-v2 (HF rev 751bff3… | Apache-2.0 | 7 | 23.7 | Loaded with onnxruntime-node 1.21.0; 4 tokens from tokenizer.json vocab -> last_hidden_state [1,4,384], all f… |
| ffmpeg-static-build | n9.1-34-g0cad0744d7 (FFmpeg 9.1 branch)… | GPL-3.0-or-later (binary of the 'gpl' v… | 8 | 64.6 | ffmpeg n9.1-34-g0cad0744d7 (build 2026-12-11), configured with --enable-gpl --enable-version3 --enable-libvma… |
| opentimelineio | 0.18.1 (PyPI, 2025-11-09) | Apache-2.0 | 8 | 0.8 | Installed into a Python 3.13 scratch venv: a 3-clip timeline written to .otio and read back, 3 clips, 9.0 s a… |
| harfbuzzjs | 1.6.4 (npm, 2026-10-22) | MIT | 8 | 0.5 | Loaded (ES module, WASM) in an isolated node_modules: HarfBuzz 15.0.0 shaped "ARCHIVE 001" with the repositor… |
| mediainfo | 26.10 (mediaarea.net); Ubuntu 24.04 apt… | BSD-2-Clause | 8 | 3.4 | The four .deb files extracted (not installed); with LD_LIBRARY_PATH the CLI reports MediaInfoLib v26.10 and r… |
| bagit | BagIt 1.0 (RFC 8493); bagit-python 1.9.… | CC0-1.0 (bagit-python); IETF Trust term… | 8 | 0.0 | bagit-python 1.9.0 installed from the sdist into a scratch venv: make_bag with sha256 on a test folder, is_va… |
| rclone | 1.76.1 (2026-12-09) | MIT | 9, 8 | 31.7 | rclone v1.76.1 runs (version; lsf on a local folder). No remote configured; nothing uploaded. |
| py-spy | 0.4.4 (PyPI, 2026-11-19) | MIT | 9 | 3.0 | Unpacked wheel; py-spy --version prints 0.4.4. `py-spy record -r 50 -d 2 -f raw` on a small Python loop in th… |
| hyperfine | 2.0.0 (2026-10-07) | MIT OR Apache-2.0 | 9 | 0.7 | hyperfine --version prints 2.0.0; a 5-run benchmark of `true` completed. |
| reuse-tool | reuse 6.3.0 (PyPI, 2026-10-30); REUSE s… | Apache-2.0 AND CC0-1.0 AND CC-BY-SA-4.0… | 9 | 0.3 | reuse 6.3.0 installed with its PyPI dependencies into a Python 3.13 scratch venv. `reuse lint` on a one-file… |
| osv-scanner | 2.7.1 (2026-11-09) | Apache-2.0 | 9 | 58.2 | osv-scanner 2.7.1 (osv-scalibr 0.5.3) runs (--version). `osv-scanner scan source --lockfile` on a one-package… |
| gitleaks | 8.30.1 (2026-03-21) | MIT | 9 | 8.2 | gitleaks version prints 8.30.1; a redacted scan of the full git history of this repository reported 0 finding… |

## Stage 1 — Visual & Rendering (23)

| id | name | version | licence | read | production | status |
| --- | --- | --- | --- | --- | --- | --- |
| threejs | Three.js | 0.187.0 (r187; npm "latest" on 202… | MIT | yes | yes | ALREADY AVAILABLE |
| blender-cycles | Blender (Cycles, EEVEE, Python API, bundled… | pinned 5.0.1 (2025-12-16); current… | GPL-3.0-or-later | yes | yes | ALREADY AVAILABLE |
| opencolorio | OpenColorIO | 2.6.0 on PyPI (2026-10-01); 2.4.2… | BSD-3-Clause | yes | yes | ALREADY AVAILABLE |
| openimageio | OpenImageIO (oiiotool, idiff, Python binding… | 3.2.3.0 on PyPI (2026-11-30); a bu… | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| openexr | OpenEXR | 3.5.5 on PyPI (2026-11-23) | BSD-3-Clause | yes | yes | ALREADY AVAILABLE |
| open-image-denoise | Intel Open Image Denoise | 2.5.1 (top of upstream CHANGELOG.m… | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| ffmpeg-metrics | FFmpeg (encode, compose, ssim/psnr/identity/… | 6.1.1-3ubuntu5 (installed) | GPL-2.0-or-later | yes | yes | ALREADY AVAILABLE |
| gltf-2-spec | glTF 2.0 specification and KHR material exte… | 2.0 | CC-BY-4.0 | yes | yes | ALREADY AVAILABLE |
| swiftshader | SwiftShader (CPU WebGL/Vulkan rasteriser) | rolling (checked 2026-12-11); the… | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| playwright-chromium | Playwright + headless Chromium | pinned 1.63.0; npm latest 1.66.0 | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| ocio-config-aces | OpenColorIO-Config-ACES (CG config, ACES 2.0) | v4.0.0 (2025-10-02): cg-config-v4.… | BSD-3-Clause | yes | yes | DOWNLOADED AND VERIFIED |
| nvidia-flip | FLIP (NVlabs image difference evaluator) | 1.7 (PyPI flip-evaluator, 2025-11-… | BSD-3-Clause | yes | yes | DOWNLOADED AND VERIFIED |
| pixelmatch | pixelmatch | 8.0.0 | ISC | yes | yes | DOWNLOADED AND VERIFIED |
| colour-science | Colour (colour-science) | 0.4.7 (PyPI, 2025-12-06) | BSD-3-Clause | yes | yes | DOWNLOADED AND VERIFIED |
| physically-based-db | Physically Based (material, light-source and… | v2 data files (deploy/v2), rolling… | CC0-1.0 | yes | yes | DOWNLOADED AND VERIFIED |
| polyhaven-hdris | Poly Haven HDRIs | rolling (checked 2026-12-11) | CC0-1.0 | yes | yes | DOWNLOADED AND VERIFIED |
| ambientcg | ambientCG materials, HDRIs and models | rolling (checked 2026-12-11) | CC0-1.0 | yes | yes | DOWNLOADED AND VERIFIED |
| libvmaf | VMAF (libvmaf) | 3.2.0 (libvmaf/meson.build on defa… | BSD-2-Clause-Patent | yes | conditional | REQUIRES FURTHER EVALUATION |
| lpips | LPIPS (Learned Perceptual Image Patch Simila… | 0.1.4 (PyPI, 2021-08-25) | BSD-2-Clause | yes | conditional | REQUIRES FURTHER EVALUATION |
| materialx | MaterialX | 1.39.6 on PyPI (2026-12-03); 1.39.… | Apache-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| openpbr | OpenPBR Surface | 1.1 (spec repository index.html me… | Apache-2.0 | yes | yes | REQUIRES FURTHER EVALUATION |
| mesa-lavapipe | Mesa llvmpipe / lavapipe | not verified (checked 2026-12-11)… | MIT | no | conditional | REQUIRES FURTHER EVALUATION |
| gltf-sample-assets | Khronos glTF Sample Assets | rolling (checked 2026-12-11) | LicenseRef-per-model | yes | no | REQUIRES FURTHER EVALUATION |

## Stage 2 — Rendering Engine Evaluation & Technology Selection (23)

| id | name | version | licence | read | production | status |
| --- | --- | --- | --- | --- | --- | --- |
| threejs | Three.js | 0.187.0 (r187; npm "latest" on 202… | MIT | yes | yes | ALREADY AVAILABLE |
| blender-cycles | Blender (Cycles, EEVEE, Python API, bundled… | pinned 5.0.1 (2025-12-16); current… | GPL-3.0-or-later | yes | yes | ALREADY AVAILABLE |
| opencolorio | OpenColorIO | 2.6.0 on PyPI (2026-10-01); 2.4.2… | BSD-3-Clause | yes | yes | ALREADY AVAILABLE |
| openimageio | OpenImageIO (oiiotool, idiff, Python binding… | 3.2.3.0 on PyPI (2026-11-30); a bu… | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| openexr | OpenEXR | 3.5.5 on PyPI (2026-11-23) | BSD-3-Clause | yes | yes | ALREADY AVAILABLE |
| swiftshader | SwiftShader (CPU WebGL/Vulkan rasteriser) | rolling (checked 2026-12-11); the… | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| playwright-chromium | Playwright + headless Chromium | pinned 1.63.0; npm latest 1.66.0 | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| openusd | OpenUSD | 26.11 (PyPI usd-core, 2026-10-21);… | LicenseRef-TOST-1.0 | yes | yes | ALREADY AVAILABLE |
| nvidia-flip | FLIP (NVlabs image difference evaluator) | 1.7 (PyPI flip-evaluator, 2025-11-… | BSD-3-Clause | yes | yes | DOWNLOADED AND VERIFIED |
| lpips | LPIPS (Learned Perceptual Image Patch Simila… | 0.1.4 (PyPI, 2021-08-25) | BSD-2-Clause | yes | conditional | REQUIRES FURTHER EVALUATION |
| materialx | MaterialX | 1.39.6 on PyPI (2026-12-03); 1.39.… | Apache-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| openpbr | OpenPBR Surface | 1.1 (spec repository index.html me… | Apache-2.0 | yes | yes | REQUIRES FURTHER EVALUATION |
| mesa-lavapipe | Mesa llvmpipe / lavapipe | not verified (checked 2026-12-11)… | MIT | no | conditional | REQUIRES FURTHER EVALUATION |
| three-webgpu-renderer | Three.js WebGPURenderer / TSL | part of three 0.187.0 | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| godot-4 | Godot Engine | 4.8 (stable, 2026-12-10 per the of… | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| mitsuba-3 | Mitsuba 3 | 3.9.1 (PyPI, 2026-08-07) | BSD-3-Clause | yes | conditional | REQUIRES FURTHER EVALUATION |
| three-gpu-pathtracer | three-gpu-pathtracer | 0.0.31 | MIT | yes | no | REQUIRES FURTHER EVALUATION |
| blender-benchmark-scenes | Blender Open Data benchmark (launcher CLI an… | launcher CLI 3.3.0 (2026-03-10); s… | NOASSERTION | no | conditional | REQUIRES FURTHER EVALUATION |
| unity-6 | Unity Editor | not verified (checked 2026-12-11) | LicenseRef-Unity-Editor-Software-Terms | yes | no | REJECTED — LICENSE |
| renderman | Pixar RenderMan | 28 | LicenseRef-RenderMan-EULA | no | no | REJECTED — LICENSE |
| unreal-engine-5 | Unreal Engine 5 | 5.9 (version shown by the official… | LicenseRef-Unreal-Engine-EULA | no | no | REJECTED — TECHNICAL COMPATIBILITY |
| nvidia-omniverse-rtx | NVIDIA Omniverse (Kit, RTX renderer) | rolling (checked 2026-12-11) | LicenseRef-NVIDIA-Software-License-Agre… | yes | no | REJECTED — TECHNICAL COMPATIBILITY |
| blender-eevee | Blender EEVEE (rasteriser, on Mesa llvmpipe) | part of Blender 5.0.1 | GPL-3.0-or-later | yes | conditional | NOT REQUIRED |

## Stage 3 — Character & Anatomy (22)

| id | name | version | licence | read | production | status |
| --- | --- | --- | --- | --- | --- | --- |
| blender-cycles | Blender (Cycles, EEVEE, Python API, bundled… | pinned 5.0.1 (2025-12-16); current… | GPL-3.0-or-later | yes | yes | ALREADY AVAILABLE |
| gltf-2-spec | glTF 2.0 specification and KHR material exte… | 2.0 | CC-BY-4.0 | yes | yes | ALREADY AVAILABLE |
| openusd | OpenUSD | 26.11 (PyPI usd-core, 2026-10-21);… | LicenseRef-TOST-1.0 | yes | yes | ALREADY AVAILABLE |
| makehuman-cc0-assets | MakeHuman CC0 asset set (base mesh, targets,… | makehuman repo master + makehuman_… | CC0-1.0 | yes | yes | ALREADY AVAILABLE |
| mpfb2 | MPFB 2 (MakeHuman Plugin For Blender) | 2.0.18 (extensions.blender.org, pu… | GPL-3.0-or-later | yes | conditional | ALREADY AVAILABLE |
| rhubarb-lip-sync | Rhubarb Lip Sync | 1.14.0 | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| gltf-validator | Khronos glTF-Validator | 2.0.0-dev.3.10 (npm latest; pubspe… | Apache-2.0 | yes | yes | DOWNLOADED AND VERIFIED |
| blender-human-base-meshes | Blender Studio Human Base Meshes bundle | 1.4.1 (2026-01-20) | CC0-1.0 | no | conditional | REQUIRES FURTHER EVALUATION |
| anny-body-model | Anny (NAVER LABS parametric body model) | 0.6.2 (PyPI, 2026-10-26) | Apache-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| ict-facekit | ICT-FaceKit (USC ICT face model, light versi… | rolling (checked 2026-12-11) | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| blender-rigify | Rigify (Blender bundled add-on) | bundled with Blender 5.0.1 (script… | GPL-3.0-or-later | yes | conditional | REQUIRES FURTHER EVALUATION |
| three-vrm | @pixiv/three-vrm and the VRM 1.0 humanoid sp… | 3.6.1 | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| libigl | libigl (Python bindings) | 2.6.3 (PyPI, 2026-09-01) | MPL-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| garmentcode | GarmentCode / pygarment (parametric sewing p… | 2.0.2 (PyPI pygarment, 2025-04-18) | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| ansur-ii | ANSUR II anthropometric survey (2012, public… | 2012 survey; files as published on… | NOASSERTION | no | conditional | REQUIRES FURTHER EVALUATION |
| makehuman-app | MakeHuman desktop application | not verified (checked 2026-12-11) | AGPL-3.0-or-later | yes | no | REJECTED — LICENSE |
| smpl-family | SMPL / SMPL-X / STAR body models | rolling (checked 2026-12-11) | LicenseRef-MPI-SMPL-Non-Commercial | yes | no | REJECTED — LICENSE |
| flame-head-model | FLAME head model | FLAME 2017-2023; "FLAME 2023 Open"… | LicenseRef-MPI-FLAME-Non-Commercial | yes | no | REJECTED — LICENSE |
| mb-lab | MB-Lab (ManuelBastioniLAB successor) | 1.8.1 (final version per its READM… | AGPL-3.0-or-later | yes | no | REJECTED — LICENSE |
| charmorph | CharMorph | 0.3.5 (bl_info in __init__.py) | GPL-3.0-or-later | no | no | REJECTED — LICENSE |
| metahuman | MetaHuman (Epic Games) | rolling (checked 2026-12-11) | LicenseRef-Unreal-Engine-EULA | yes | no | REJECTED — LICENSE |
| mixamo | Adobe Mixamo (animations, auto-rigger) | rolling (checked 2026-12-11) | LicenseRef-Adobe-Terms | no | no | REJECTED — LICENSE |

## Stage 4 — Physics & Animation (34)

| id | name | version | licence | read | production | status |
| --- | --- | --- | --- | --- | --- | --- |
| blender-cycles | Blender (Cycles, EEVEE, Python API, bundled… | pinned 5.0.1 (2025-12-16); current… | GPL-3.0-or-later | yes | yes | ALREADY AVAILABLE |
| rapier-deterministic | Rapier (rapier3d-deterministic-compat) | 0.21.0 (npm "latest" on 2026-12-11) | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| jolt-physics | Jolt Physics (jolt-physics WASM build) | npm jolt-physics 1.1.2; upstream J… | MIT | yes | conditional | ALREADY AVAILABLE |
| blender-physics | Blender cloth, soft-body, hair-curve and rig… | part of Blender 5.0.1 | GPL-3.0-or-later | yes | conditional | ALREADY AVAILABLE |
| rhubarb-lip-sync | Rhubarb Lip Sync | 1.14.0 | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| cmu-mocap | CMU Graphics Lab Motion Capture Database | rolling (checked 2026-12-11) | LicenseRef-CMU-Mocap | yes | conditional | PREPARED FOR FUTURE INTEGRATION |
| 100style | 100STYLE locomotion dataset | Zenodo record 8127870 (published 2… | CC-BY-4.0 | yes | conditional | PREPARED FOR FUTURE INTEGRATION |
| ict-facekit | ICT-FaceKit (USC ICT face model, light versi… | rolling (checked 2026-12-11) | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| blender-rigify | Rigify (Blender bundled add-on) | bundled with Blender 5.0.1 (script… | GPL-3.0-or-later | yes | conditional | REQUIRES FURTHER EVALUATION |
| three-vrm | @pixiv/three-vrm and the VRM 1.0 humanoid sp… | 3.6.1 | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| libigl | libigl (Python bindings) | 2.6.3 (PyPI, 2026-09-01) | MPL-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| garmentcode | GarmentCode / pygarment (parametric sewing p… | 2.0.2 (PyPI pygarment, 2025-04-18) | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| mujoco | MuJoCo | 4.1.0 (PyPI, 2026-12-01) | Apache-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| myosuite | MyoSuite / MyoSim musculoskeletal models | 3.1.0 (PyPI, 2026-11-11) | Apache-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| nvidia-warp | NVIDIA Warp | 1.20.0 (PyPI warp-lang, 2026-11-30) | Apache-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| ipc-toolkit | IPC Toolkit (ipctk) | 1.6.1 (PyPI, 2026-10-22) | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| rbds-running | Public data set of running biomechanics (R.… | PeerJ 5:e3298; figshare article 45… | CC-BY-4.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| wbds-walking | Public data set of overground and treadmill… | PeerJ 6:e4640; figshare article 57… | CC-BY-4.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| quaternius-ual | Quaternius Universal Animation Library (1 an… | UAL 1 (March 2025) and UAL 2; roll… | LicenseRef-Quaternius-Asset-License-1.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| three-vrm-springbone | @pixiv/three-vrm-springbone | 3.6.1 | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| closed-chain-ik | closed-chain-ik (JS) | 0.0.3 | Apache-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| smpl-family | SMPL / SMPL-X / STAR body models | rolling (checked 2026-12-11) | LicenseRef-MPI-SMPL-Non-Commercial | yes | no | REJECTED — LICENSE |
| flame-head-model | FLAME head model | FLAME 2017-2023; "FLAME 2023 Open"… | LicenseRef-MPI-FLAME-Non-Commercial | yes | no | REJECTED — LICENSE |
| mixamo | Adobe Mixamo (animations, auto-rigger) | rolling (checked 2026-12-11) | LicenseRef-Adobe-Terms | no | no | REJECTED — LICENSE |
| amass | AMASS motion-capture archive | rolling (checked 2026-12-11) | LicenseRef-MPI-AMASS-Non-Commercial | yes | no | REJECTED — LICENSE |
| lafan1 | Ubisoft La Forge Animation Dataset (LAFAN1) | rolling (checked 2026-12-11) | CC-BY-NC-ND-4.0 | yes | no | REJECTED — LICENSE |
| bandai-namco-motion | Bandai-Namco-Research-Motiondataset (1 and 2) | rolling (checked 2026-12-11) | CC-BY-NC-4.0 | yes | no | REJECTED — LICENSE |
| mano-hand-model | MANO hand model (and datasets built on it, e… | rolling (checked 2026-12-11) | LicenseRef-MPI-MANO-Non-Commercial | yes | no | REJECTED — LICENSE |
| motion-diffusion-models | Text-to-motion diffusion models (MDM) and th… | rolling (checked 2026-12-11) | MIT | yes | no | REJECTED — LICENSE |
| houdini-apprentice | SideFX Houdini Apprentice | not verified (checked 2026-12-11) | LicenseRef-SideFX-EULA | no | no | REJECTED — LICENSE |
| physx-5 | NVIDIA PhysX 5 SDK | 5.13.0 (per the compatibility tabl… | BSD-3-Clause | yes | no | REJECTED — TECHNICAL COMPATIBILITY |
| ammo-js | ammo.js (Bullet via Emscripten) | 0.0.10 (npm; upstream unversioned) | Zlib | yes | no | REJECTED — TECHNICAL COMPATIBILITY |
| nvidia-audio2face-3d | NVIDIA Audio2Face-3D (SDK and models) | models v2.3 / v3.0 per the project… | MIT | no | no | REJECTED — TECHNICAL COMPATIBILITY |
| opensim | OpenSim | 4.6 (PyPI, 2026-04-26) | Apache-2.0 | yes | conditional | NOT REQUIRED |

## Stage 5 — Assets & Environment (29)

| id | name | version | licence | read | production | status |
| --- | --- | --- | --- | --- | --- | --- |
| blender-cycles | Blender (Cycles, EEVEE, Python API, bundled… | pinned 5.0.1 (2025-12-16); current… | GPL-3.0-or-later | yes | yes | ALREADY AVAILABLE |
| gltf-2-spec | glTF 2.0 specification and KHR material exte… | 2.0 | CC-BY-4.0 | yes | yes | ALREADY AVAILABLE |
| openusd | OpenUSD | 26.11 (PyPI usd-core, 2026-10-21);… | LicenseRef-TOST-1.0 | yes | yes | ALREADY AVAILABLE |
| git-lfs | Git LFS | 3.4.1 installed (upstream 3.8.1, 2… | MIT | yes | conditional | ALREADY AVAILABLE |
| physically-based-db | Physically Based (material, light-source and… | v2 data files (deploy/v2), rolling… | CC0-1.0 | yes | yes | DOWNLOADED AND VERIFIED |
| polyhaven-hdris | Poly Haven HDRIs | rolling (checked 2026-12-11) | CC0-1.0 | yes | yes | DOWNLOADED AND VERIFIED |
| ambientcg | ambientCG materials, HDRIs and models | rolling (checked 2026-12-11) | CC0-1.0 | yes | yes | DOWNLOADED AND VERIFIED |
| gltf-transform | glTF Transform (@gltf-transform/core, functi… | 4.5.1 | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| meshoptimizer | meshoptimizer | 1.3.0 (npm latest); 1.1.1 already… | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| gltf-validator | Khronos glTF-Validator | 2.0.0-dev.3.10 (npm latest; pubspe… | Apache-2.0 | yes | yes | DOWNLOADED AND VERIFIED |
| polyhaven-textures-models | Poly Haven PBR textures and 3D models | rolling (checked 2026-12-11) | CC0-1.0 | yes | yes | PREPARED FOR FUTURE INTEGRATION |
| nasa-3d-resources | NASA 3D Resources | rolling (checked 2026-12-11) | LicenseRef-NASA-Media-Usage-Guidelines | yes | conditional | PREPARED FOR FUTURE INTEGRATION |
| materialx | MaterialX | 1.39.6 on PyPI (2026-12-03); 1.39.… | Apache-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| quaternius-ual | Quaternius Universal Animation Library (1 an… | UAL 1 (March 2025) and UAL 2; roll… | LicenseRef-Quaternius-Asset-License-1.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| kenney-assets | Kenney 3D asset kits | per kit; City Kit (Commercial) 2.1… | CC0-1.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| smithsonian-open-access-3d | Smithsonian Open Access 3D | not verified (checked 2026-12-11) | CC0-1.0 | no | conditional | REQUIRES FURTHER EVALUATION |
| openstreetmap-data | OpenStreetMap data (building footprints, roa… | rolling (checked 2026-12-11) | ODbL-1.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| copernicus-dem | Copernicus DEM GLO-30 / GLO-90 (global eleva… | 2021 release (per the AWS Open Dat… | NOASSERTION | no | conditional | REQUIRES FURTHER EVALUATION |
| blendkit | Blendkit (formerly BlenderKit) asset library | rolling (checked 2026-12-11) | LicenseRef-BlenderKit-Royalty-Free | yes | conditional | REQUIRES FURTHER EVALUATION |
| gltf-sample-assets | Khronos glTF Sample Assets | rolling (checked 2026-12-11) | LicenseRef-per-model | yes | no | REQUIRES FURTHER EVALUATION |
| infinigen | Infinigen (procedural nature and indoor scen… | rolling (checked 2026-12-11) (vers… | BSD-3-Clause | yes | conditional | REQUIRES FURTHER EVALUATION |
| ez-tree | EZ-Tree (@dgreenheck/ez-tree) | 1.1.0 | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| objaverse | Objaverse (800K+ 3D objects) | 1.0 dataset card, rolling (checked… | ODC-By-1.0 | yes | no | REJECTED — LICENSE |
| sketchfab | Sketchfab (downloadable models) | rolling (checked 2026-12-11) | LicenseRef-Sketchfab-per-asset | yes | no | REJECTED — LICENSE |
| fab-megascans | Fab marketplace (incl. Quixel Megascans) | rolling (checked 2026-12-11) | LicenseRef-Fab-Standard-License | yes | no | REJECTED — LICENSE |
| houdini-apprentice | SideFX Houdini Apprentice | not verified (checked 2026-12-11) | LicenseRef-SideFX-EULA | no | no | REJECTED — LICENSE |
| ktx-software | KTX-Software / Basis Universal (KTX2 texture… | 4.4.2 (release asset confirmed by… | Apache-2.0 | yes | conditional | NOT REQUIRED |
| dvc | DVC (Data Version Control) | 3.67.1 (PyPI, 2026-03-31) | Apache-2.0 | yes | conditional | NOT REQUIRED |
| trimesh | trimesh | 5.2.4 (PyPI, 2026-12-10) | MIT | yes | conditional | NOT REQUIRED |

## Stage 6 — Audio & Cinematic Effects (25)

| id | name | version | licence | read | production | status |
| --- | --- | --- | --- | --- | --- | --- |
| kokoro-82m-onnx | Kokoro-82M v1.0 (ONNX weights) | v1.0 (onnx-community/Kokoro-82M-v1… | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| kokoro-js | kokoro-js (Kokoro inference for Node) | 1.2.1 (npm latest, published 2025-… | Apache-2.0 | yes | conditional | ALREADY AVAILABLE |
| whisper-base-en-onnx | Whisper base.en (ONNX) | base.en (onnx-community/whisper-ba… | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| flite | Flite (via ffmpeg libflite) | 2.2 (libflite1 2.2-6build3 in the… | LicenseRef-flite (BSD-like, CMU) | yes | no | ALREADY AVAILABLE |
| loudness-specs-bs1770-r128 | ITU-R BS.1770-5 / EBU R 128 loudness specifi… | BS.1770-5 (11/2023, in force); EBU… | NOASSERTION | no | yes | ALREADY AVAILABLE |
| blender-mantaflow-openvdb | Mantaflow fluid solver and OpenVDB volumes (… | Mantaflow 0.13 and OpenVDB 12.0.0… | GPL-3.0-or-later (Blender); Apache-2.0… | yes | yes | ALREADY AVAILABLE |
| transformers-js | Transformers.js (@huggingface/transformers) | 3.8.1 locked in package-lock.json… | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| ffmpeg | FFmpeg (Ubuntu 24.04 distribution build) | 6.1.1-3ubuntu5 installed (upstream… | GPL-2.0-or-later (this build; FFmpeg co… | yes | yes | ALREADY AVAILABLE |
| rhubarb-lip-sync | Rhubarb Lip Sync | 1.14.0 | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| hrtf-mit-kemar-sofa | MIT KEMAR HRTF (SOFA file) | mit_kemar_normal_pinna.sofa (file… | LicenseRef-MIT-KEMAR (no usage restrict… | yes | yes | DOWNLOADED AND VERIFIED |
| cmudict | CMU Pronouncing Dictionary | rolling (checked 2026-12-11) | BSD-2-Clause | yes | yes | DOWNLOADED AND VERIFIED |
| dnsmos-p835 | DNSMOS P.835 (non-intrusive speech quality m… | rolling (checked 2026-12-11; sig_b… | CC-BY-4.0 AND MIT | yes | yes | DOWNLOADED AND VERIFIED |
| espeak-ng-via-phonemizer | eSpeak NG (compiled into npm 'phonemizer', u… | phonemizer 1.2.1 (npm, 2025-01-16)… | GPL-3.0-or-later | yes | conditional | REQUIRES FURTHER EVALUATION |
| openair-impulse-responses | OpenAIR (Open Acoustic Impulse Response libr… | rolling (checked 2026-12-11, host… | NOASSERTION | no | no | REQUIRES FURTHER EVALUATION |
| piper-tts | Piper TTS (piper1-gpl) and Piper voices | piper-tts 1.9.0 (PyPI, 2026-12-03) | GPL-3.0-or-later | yes | conditional | REQUIRES FURTHER EVALUATION |
| chatterbox-tts | Chatterbox (Resemble AI) | chatterbox-tts 0.1.7 (PyPI, 2026-0… | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| montreal-forced-aligner | Montreal Forced Aligner + english_mfa models | 3.4.5 (PyPI, 2026-11-25); acoustic… | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| three-quarks | three.quarks particle/VFX system | 0.18.0 (npm, 2026-11-17) | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| coqui-xtts-v2 | Coqui XTTS-v2 | XTTS-v2 (HF rev 6c2b0d75, 2023-12-… | LicenseRef-CPML-1.0.0 | yes | no | REJECTED — LICENSE |
| f5-tts | F5-TTS | f5-tts 1.2.0 (PyPI, 2026-11-26); w… | CC-BY-NC-4.0 | yes | no | REJECTED — LICENSE |
| mms-ctc-forced-aligner | ctc-forced-aligner with MMS-300m aligner wei… | ctc-forced-aligner 1.0.2 (PyPI); M… | CC-BY-NC-4.0 | yes | no | REJECTED — LICENSE |
| nisqa | NISQA speech quality / naturalness model | rolling (checked 2026-12-11) | CC-BY-NC-SA-4.0 | yes | no | REJECTED — LICENSE |
| musicgen | MusicGen (Meta AudioCraft) | audiocraft 1.3.0 (PyPI, 2024-06-03… | CC-BY-NC-4.0 | yes | no | REJECTED — LICENSE |
| stable-audio-open | Stable Audio Open 1.0 | 1.0 (HF last modified 2025-06-19) | LicenseRef-Stability-AI-Community | yes | no | REJECTED — LICENSE |
| freesound | Freesound sample library | rolling (checked 2026-12-11) | CC0-1.0 OR CC-BY-4.0 OR CC-BY-NC-4.0 (p… | yes | conditional | NOT REQUIRED |

## Stage 7 — Story & Content Generation (23)

| id | name | version | licence | read | production | status |
| --- | --- | --- | --- | --- | --- | --- |
| transformers-js | Transformers.js (@huggingface/transformers) | 3.8.1 locked in package-lock.json… | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| zod-json-schema-constrained-output | Zod 4 JSON Schema export + llama.cpp schema-… | zod 4.6.7 (locked; npm latest 4.6.… | MIT | yes | yes | ALREADY AVAILABLE |
| cmudict | CMU Pronouncing Dictionary | rolling (checked 2026-12-11) | BSD-2-Clause | yes | yes | DOWNLOADED AND VERIFIED |
| llama-cpp | llama.cpp (llama-server) | v1.1.1 (2026-12-04); nightly build… | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| qwen2-5-1-5b-instruct-gguf | Qwen2.5-1.5B-Instruct (GGUF) | Qwen2.5-1.5B-Instruct-GGUF (HF rev… | Apache-2.0 | yes | yes | DOWNLOADED AND VERIFIED |
| fountain-format | Fountain screenplay format and fountain-js p… | fountain-js 1.2.4 (npm, 2023-11-14… | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| wink-nlp | winkNLP with wink-eng-lite-web-model | wink-nlp 2.4.0 (2025-06-30); wink-… | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| all-minilm-l6-v2-onnx | all-MiniLM-L6-v2 sentence embeddings (ONNX) | Xenova/all-MiniLM-L6-v2 (HF rev 75… | Apache-2.0 | yes | yes | DOWNLOADED AND VERIFIED |
| node-llama-cpp | node-llama-cpp | 3.22.4 (npm, 2026-11-25) | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| qwen3-4b-gguf | Qwen3-4B (GGUF) | Qwen3-4B-GGUF (HF rev bc640142, 20… | Apache-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| phi-4-mini-instruct | Phi-4-mini-instruct | microsoft/Phi-4-mini-instruct (HF… | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| spacy | spaCy with en_core_web_sm | spaCy 3.8.21 (PyPI, 2026-12-09); e… | MIT | yes | conditional | REQUIRES FURTHER EVALUATION |
| wikidata | Wikidata (structured facts) | rolling (checked 2026-12-11) | CC0-1.0 | yes | yes | REQUIRES FURTHER EVALUATION |
| project-gutenberg | Project Gutenberg texts | rolling (checked 2026-12-11) | LicenseRef-Project-Gutenberg (US public… | yes | conditional | REQUIRES FURTHER EVALUATION |
| qwen2-5-3b-instruct | Qwen2.5-3B-Instruct | Qwen2.5-3B-Instruct-GGUF (HF rev 7… | LicenseRef-Qwen-Research | yes | no | REJECTED — LICENSE |
| gemma-3 | Gemma 3 (4B instruct) | google/gemma-3-4b-it (HF, 2025-03-… | LicenseRef-Gemma-Terms-of-Use | yes | no | REJECTED — LICENSE |
| llama-3-2-3b | Llama 3.2 3B Instruct | meta-llama/Llama-3.2-3B-Instruct (… | LicenseRef-Llama-3.2-Community | yes | no | REJECTED — LICENSE |
| wikipedia-text | Wikipedia article text | rolling (checked 2026-12-11) | CC-BY-SA-4.0 | yes | conditional | REJECTED — LICENSE |
| screenplay-corpora | Cornell Movie-Dialogs Corpus and scraped scr… | rolling (checked 2026-12-11) | NOASSERTION | no | no | REJECTED — LICENSE |
| kitsu | Kitsu / Zou production tracker (CGWire) | rolling (checked 2026-12-11) | AGPL-3.0-only | yes | no | REJECTED — LICENSE |
| ollama | Ollama | 0.40.22 (2026-12-05) | MIT | yes | yes | NOT REQUIRED |
| outlines | Outlines (structured generation, Python) | 1.3.3 (PyPI, 2026-08-06) | Apache-2.0 | yes | yes | NOT REQUIRED |
| or-tools | Google OR-Tools (CP-SAT) | 9.15.6755 (PyPI) | Apache-2.0 | yes | yes | NOT REQUIRED |

## Stage 8 — Post-Production & Delivery (28)

| id | name | version | licence | read | production | status |
| --- | --- | --- | --- | --- | --- | --- |
| opencolorio | OpenColorIO | 2.6.0 on PyPI (2026-10-01); 2.4.2… | BSD-3-Clause | yes | yes | ALREADY AVAILABLE |
| whisper-base-en-onnx | Whisper base.en (ONNX) | base.en (onnx-community/whisper-ba… | Apache-2.0 | yes | yes | ALREADY AVAILABLE |
| loudness-specs-bs1770-r128 | ITU-R BS.1770-5 / EBU R 128 loudness specifi… | BS.1770-5 (11/2023, in force); EBU… | NOASSERTION | no | yes | ALREADY AVAILABLE |
| ffmpeg | FFmpeg (Ubuntu 24.04 distribution build) | 6.1.1-3ubuntu5 installed (upstream… | GPL-2.0-or-later (this build; FFmpeg co… | yes | yes | ALREADY AVAILABLE |
| x264 | x264 (H.264/AVC encoder) | libx264 build 164 (0.164.3108+git3… | GPL-2.0-or-later | yes | yes | ALREADY AVAILABLE |
| svt-av1 | SVT-AV1 (AV1 encoder) | 4.3.0 upstream (2026-11-01); libsv… | BSD-3-Clause-Clear AND LicenseRef-AOM-P… | yes | conditional | ALREADY AVAILABLE |
| opus | Opus audio codec (libopus) | libopus 1.4 in the installed ffmpe… | BSD-3-Clause | yes | conditional | ALREADY AVAILABLE |
| libass-ass-format | libass and the ASS subtitle format (with Har… | libass 0.17.1 installed (upstream… | ISC | yes | yes | ALREADY AVAILABLE |
| subtitle-sidecar-formats | Subtitle sidecar formats: SubRip (.srt) and… | WebVTT: W3C Candidate Recommendati… | W3C-20150513 (document licence) | yes | yes | ALREADY AVAILABLE |
| blender-compositor-oiio | Blender compositor with bundled OpenImageIO… | Blender 5.0.1 (bundles OpenImageIO… | GPL-3.0-or-later | yes | yes | ALREADY AVAILABLE |
| ocio-config-aces | OpenColorIO-Config-ACES (CG config, ACES 2.0) | v4.0.0 (2025-10-02): cg-config-v4.… | BSD-3-Clause | yes | yes | DOWNLOADED AND VERIFIED |
| colour-science | Colour (colour-science) | 0.4.7 (PyPI, 2025-12-06) | BSD-3-Clause | yes | yes | DOWNLOADED AND VERIFIED |
| dnsmos-p835 | DNSMOS P.835 (non-intrusive speech quality m… | rolling (checked 2026-12-11; sig_b… | CC-BY-4.0 AND MIT | yes | yes | DOWNLOADED AND VERIFIED |
| ffmpeg-static-build | Pinned static FFmpeg build with libvmaf (Btb… | n9.1-34-g0cad0744d7 (FFmpeg 9.1 br… | GPL-3.0-or-later (binary of the 'gpl' v… | yes | conditional | DOWNLOADED AND VERIFIED |
| opentimelineio | OpenTimelineIO | 0.18.1 (PyPI, 2025-11-09) | Apache-2.0 | yes | yes | DOWNLOADED AND VERIFIED |
| harfbuzzjs | harfbuzzjs (HarfBuzz as WebAssembly) | 1.6.4 (npm, 2026-10-22) | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| mediainfo | MediaInfo (CLI) | 26.10 (mediaarea.net); Ubuntu 24.0… | BSD-2-Clause | yes | yes | DOWNLOADED AND VERIFIED |
| bagit | BagIt packaging format (RFC 8493) and bagit-… | BagIt 1.0 (RFC 8493); bagit-python… | CC0-1.0 (bagit-python); IETF Trust term… | yes | yes | DOWNLOADED AND VERIFIED |
| rclone | rclone | 1.76.1 (2026-12-09) | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| vmaf | VMAF (libvmaf and models) | 3.2.1 (2026-09-14) | BSD-2-Clause-Patent | yes | yes | PREPARED FOR FUTURE INTEGRATION |
| noto-fonts | Noto Sans font family | rolling (notofonts.github.io, chec… | OFL-1.1 | yes | yes | PREPARED FOR FUTURE INTEGRATION |
| ffv1-matroska-archive | FFV1 in Matroska (lossless archival master) | FFV1 versions 0, 1 and 3 (RFC 9043… | LGPL-2.1-or-later (ffmpeg's FFV1 encode… | yes | yes | PREPARED FOR FUTURE INTEGRATION |
| platform-upload-specs | Upload specifications of YouTube Shorts, Tik… | as published on 2026-12-11 | NOASSERTION | no | yes | REQUIRES FURTHER EVALUATION |
| c2pa-content-credentials | C2PA Content Credentials (c2pa-rs / c2patool) | c2pa-rs 0.92.7 (2026-12-10); speci… | MIT OR Apache-2.0 | yes | conditional | REQUIRES FURTHER EVALUATION |
| fdk-aac | Fraunhofer FDK AAC (libfdk_aac) | rolling (no tagged GitHub release… | LicenseRef-FDK-AAC | yes | no | REJECTED — LICENSE |
| remotion | Remotion | 4.0.549 (npm, 2026-12-07) | LicenseRef-Remotion | yes | no | REJECTED — LICENSE |
| x265 | x265 (HEVC encoder) | 4.2 upstream (2026-04-19); libx265… | GPL-2.0-or-later | yes | conditional | NOT REQUIRED |
| natron | Natron (node-based compositor) | no tagged stable release listed on… | GPL-2.0-or-later | yes | no | NOT REQUIRED |

## Stage 9 — Production Orchestration & Optimization (27)

| id | name | version | licence | read | production | status |
| --- | --- | --- | --- | --- | --- | --- |
| git-lfs | Git LFS | 3.4.1 installed (upstream 3.8.1, 2… | MIT | yes | conditional | ALREADY AVAILABLE |
| fae-in-repo-orchestration | FAE's own runner, file queue and content-has… | package version 0.3.0 (repository… | NOASSERTION (project's own code; no LIC… | no | yes | ALREADY AVAILABLE |
| sbom-npm-cyclonedx | SBOM generation: 'npm sbom' and @cyclonedx/c… | npm 10.9.9 installed (has 'npm sbo… | Apache-2.0 (cyclonedx-npm); Artistic-2.… | yes | yes | ALREADY AVAILABLE |
| github-actions | GitHub Actions (CI) and nektos/act | service (checked 2026-12-11); act… | LicenseRef-GitHub-Terms (service); MIT… | yes | conditional | ALREADY AVAILABLE |
| gh-cli | GitHub CLI (gh) | 2.89.0 installed (upstream 2.107.0… | MIT | yes | conditional | ALREADY AVAILABLE |
| rclone | rclone | 1.76.1 (2026-12-09) | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| py-spy | py-spy (sampling profiler for Python) | 0.4.4 (PyPI, 2026-11-19) | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| hyperfine | hyperfine (command-line benchmarking) | 2.0.0 (2026-10-07) | MIT OR Apache-2.0 | yes | yes | DOWNLOADED AND VERIFIED |
| reuse-tool | REUSE specification and reuse tool | reuse 6.3.0 (PyPI, 2026-10-30); RE… | Apache-2.0 AND CC0-1.0 AND CC-BY-SA-4.0… | yes | yes | DOWNLOADED AND VERIFIED |
| osv-scanner | OSV-Scanner | 2.7.1 (2026-11-09) | Apache-2.0 | yes | yes | DOWNLOADED AND VERIFIED |
| gitleaks | Gitleaks (secret scanner) | 8.30.1 (2026-03-21) | MIT | yes | yes | DOWNLOADED AND VERIFIED |
| bullmq-valkey | BullMQ job queue on Valkey | bullmq 6.7.13 (npm, 2026-12-06); V… | MIT (BullMQ); BSD-3-Clause (Valkey) | yes | yes | REQUIRES FURTHER EVALUATION |
| node-sqlite | SQLite through Node's built-in node:sqlite | Node 22.23.5 installed (module add… | blessing (SQLite, public domain); MIT (… | yes | conditional | REQUIRES FURTHER EVALUATION |
| opentelemetry-js | OpenTelemetry for Node (API and SDK) | @opentelemetry/api 1.10.0 (2026-10… | Apache-2.0 | yes | yes | REQUIRES FURTHER EVALUATION |
| container-runtime | Docker Engine / Podman (OCI containers) | Docker client 29.9.3 installed (mo… | Apache-2.0 | yes | yes | REQUIRES FURTHER EVALUATION |
| kitsu | Kitsu / Zou production tracker (CGWire) | rolling (checked 2026-12-11) | AGPL-3.0-only | yes | no | REJECTED — LICENSE |
| redis | Redis Open Source | 8.12.2 (2026-12-08) | RSALv2 OR SSPL-1.0 OR AGPL-3.0-only | yes | no | REJECTED — LICENSE |
| minio | MinIO object storage (community edition) | RELEASE.2025-10-15T17-29-55Z (last… | AGPL-3.0-only | yes | no | REJECTED — LICENSE |
| grafana | Grafana | 13.4.0 (2026-12-08) | AGPL-3.0-only | yes | no | REJECTED — LICENSE |
| clinic-js | Clinic.js (Node profiling suite) | 13.0.0 (npm, 2023-06-28) | MIT | yes | no | REJECTED — TECHNICAL COMPATIBILITY |
| dvc | DVC (Data Version Control) | 3.67.1 (PyPI, 2026-03-31) | Apache-2.0 | yes | conditional | NOT REQUIRED |
| or-tools | Google OR-Tools (CP-SAT) | 9.15.6755 (PyPI) | Apache-2.0 | yes | yes | NOT REQUIRED |
| temporal | Temporal (durable workflow engine) | 1.32.3 (2026-12-07; 1.31.x and 1.3… | MIT | yes | yes | NOT REQUIRED |
| snakemake | Snakemake (file-based workflow engine) | 9.27.2 (PyPI, 2026-11-15) | MIT | yes | yes | NOT REQUIRED |
| ray | Ray (distributed execution) | 2.61.0 (PyPI, 2026-12-05) | Apache-2.0 | yes | yes | NOT REQUIRED |
| prometheus | Prometheus and prom-client | Prometheus 3.17.0 (2026-12-11); pr… | Apache-2.0 | yes | yes | NOT REQUIRED |
| youtube-data-api-upload | Automated publishing through platform APIs (… | v3 (terms page as of 2026-12-11) | LicenseRef-YouTube-API-Services-Terms | yes | no | NOT REQUIRED |

<!-- generated:end -->
