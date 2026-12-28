# Global technology audit

The technology and resource audit of the nine-stage FAE roadmap ([GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md)), required
by sections 3 and 9 of the owner's roadmap addendum. It says how the audit was done, what it found, what was
downloaded and checked, what was rejected and why, and which findings need an owner decision.

Related records:

- [registry.json](registry.json): the data, one entry per resource. It is the source of every number here.
- [RESOURCE_REGISTRY.md](RESOURCE_REGISTRY.md): tables generated from the registry, per status and per stage.
- [CROSS_STAGE_DEPENDENCIES.md](CROSS_STAGE_DEPENDENCIES.md): which stages and resources depend on which.
- `config/resources.json`: the downloaded resources, pinned by SHA-256.

Checked on 2026-12-11. A status is a fact about this repository on that date. It is not a plan to integrate anything.
The numbers below were computed from the registry when this report was written. If they differ from the generated
tables in RESOURCE_REGISTRY.md, the generated tables are current (a test keeps them in sync with the registry) and
this report needs updating.

## Stage numbers used here

"Stage" means a global roadmap stage 1–9 from the addendum. Stage numbers in this document are global stages. The
repository's older documents use internal names. This is how they map:

| global stage | name | earlier repository work it continues | status (as in GLOBAL_ROADMAP.md) | evidence |
| --- | --- | --- | --- | --- |
| 1 | Visual & Rendering | internal Stage 1: Three.js runtime, look library, Cycles backend, parity | partly implemented | [ACCEPTANCE_GATE.md](../ACCEPTANCE_GATE.md), `src/engines/render/`, `src/core/look/` |
| 2 | Rendering Engine Evaluation & Technology Selection | internal Stage 1: technology evaluation, benchmarks | partly implemented | [engine-evaluation/README.md](../engine-evaluation/README.md), `src/engines/cycles/` (opt-in) |
| 3 | Character & Anatomy | internal Stage 2: character system ([character-system/](../character-system/README.md)) | partly implemented; not accepted and not frozen (C7, C11 and C15 are not accepted) | [STAGE2_ACCEPTANCE_CHECKLIST.md](../character-system/STAGE2_ACCEPTANCE_CHECKLIST.md), `src/engines/character/` |
| 4 | Physics & Animation | internal Stage III, Parts I–VI ([physics/](../physics/README.md)) | partly implemented: Part I done (opt-in); Part II implemented as opt-in, no C5 check fails after the fit since physics engine 0.3.0; Parts III–VI: [GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md) (at the date of this audit Part III had not started). Physics is disabled by default. | [physics/ROADMAP.md](../physics/ROADMAP.md), `src/engines/physics/` |
| 5 | Assets & Environment | no internal stage; earlier release work only ([ROADMAP.md](../ROADMAP.md)) | partly implemented (baseline only) | `src/engines/render/runtime/environments/` |
| 6 | Audio & Cinematic Effects | no internal stage; earlier release work only | partly implemented (baseline only) | `src/engines/audio/` |
| 7 | Story & Content Generation | no internal stage; one stage with three systems: Story Engine, Narrative-to-Film Interpretation Engine, Production Planning Engine | partly implemented (baseline only: a rule-based story engine) | `src/engines/story/` |
| 8 | Post-Production & Delivery | no internal stage; earlier release work only | partly implemented (baseline only) | `src/engines/editing/`, `src/engines/qc/`, `src/pipeline/deliver.ts` |
| 9 | Production Orchestration & Optimization | no internal stage; earlier release work only | partly implemented (baseline only) | `src/pipeline/runner.ts`, `src/pipeline/cache.ts`, `src/pipeline/queue.ts` |

"Baseline only" means that code from the releases v0.1–v0.3 exists and no work defined by the stage has started. No
stage is accepted. GLOBAL_ROADMAP.md keeps the full status, criteria and evidence of each stage; this report only
repeats it.

The registry field `stage3Parts` uses the internal Stage III Part numbers I–VI (physics and animation only).
[CROSS_STAGE_GENERATION_ROADMAP.md](../CROSS_STAGE_GENERATION_ROADMAP.md) used an older numbering until 2026-12-20:
its Stage 1 covered global stages 1 and 2, its Stage 2 to Stage 7 were global stages 3 to 8, and its "8–9" was global
stage 9.

## 1. Method

- **Two audits, merged.** Both ran on 2026-12-11: one for stages 1–5 (87 entries only there) and one for stages 6–9
  (88 only there). 6 resources appeared in both and were merged into one entry each, with a `mergeNote`:
  `opencolorio`, `ocio-config-aces`, `colour-science`, `rhubarb-lip-sync`, `git-lfs`, `dvc`. Total: 181 entries. Two data
  sets were added at the close-out of Stage III Part VI (global stage 4), `rbds-running` and `wbds-walking`: 183 now.
- **What the audits downloaded.** Only licence texts, small metadata pages and HTTP headers. Resources were downloaded
  afterwards, in a separate acquisition step (section 4).
- **Versions** come from registry.npmjs.org, pypi.org, download.blender.org listings, or files on the projects'
  default branches, as served on the check date. GitHub release pages and the GitHub API could not be read.
- **Verified licence** (`licence.verified: true`) means that a primary licence text, or an official licence or terms
  page, was fetched and read on the check date. `licence.url` names what was read; for installed software it is a
  local file. 166 entries are verified, 17 are not. Where the licence is not verified, the fields `commercialUse`,
  `redistribution` and `modification` are conservative placeholders, not findings. A verified licence alone does not
  make a resource usable in production: see `productionEligible`.
- **DOWNLOADED AND VERIFIED** means: downloaded, pinned by SHA-256, compared with an upstream-published hash where one
  exists, and a basic functional check run (`acquisition.check`). A download that only succeeded is never given this
  status. It never means integrated.
- **PREPARED FOR FUTURE INTEGRATION** means: licence read, source reachable, size known where it could be measured.
  Nothing was fetched or configured.
- **ALREADY AVAILABLE** means: installed by the repository setup, or bundled in the installed Blender or in
  `node_modules`. The entry's `compatibility` field says whether FAE code actually uses it.
- **INSTALLED AND CONFIGURED**: no entry has this status. Nothing from this audit was installed into the production
  runtime or configured for it.
- **Production eligibility** (`productionEligible`: yes, conditional or no) is a licence and fit judgement.
  `tests/resources.test.ts` fails if an AGPL or non-commercial resource, or one with an unread licence, is marked
  `yes`. Two kinds are exempt from the unread-licence rule: published specifications and the project's own code.

### Hosts that could not be read

These hosts did not answer, or refused the session's proxy. The right column says what could therefore not be checked
(from the registry's `unreachableHosts` and the affected entries).

| host | answer | consequence |
| --- | --- | --- |
| github.com (repository and release pages), api.github.com, codeload.github.com | 403 outside this session's repositories | No latest-release lookups. Some release asset names could not be listed (llama.cpp stable tag, a VMAF release binary). Licence files were read from raw.githubusercontent.com; release asset URLs did work. |
| www.blender.org | 403 (Cloudflare challenge) | Licences of the Blender Open Data benchmark scenes and of the Blender Studio Human Base Meshes were not read. Blender's own licence was read from the installed copy. |
| www.unrealengine.com | 403 (Cloudflare challenge) | Unreal Engine EULA not read (it also governs MetaHuman). |
| mocap.cs.cmu.edu over HTTPS | timeout; plain HTTP answers | The CMU download is plain HTTP: it must be checked by a recorded SHA-256. |
| spacedata.copernicus.eu | no response | Copernicus DEM licence not read. |
| www.si.edu, 3d.si.edu | 403 | Smithsonian Open Access terms not read. |
| tech.ebu.ch | 403 | EBU R 128 text not read (the ITU BS.1770 index page was). |
| www.openair.hosted.york.ac.uk | no response | OpenAIR per-impulse-response licences not read. |
| www.oscars.org | 403 | The Academy's ACES licence text not read. |
| wordnet.princeton.edu | 403 | WordNet was dropped from the list. |
| www.academysoftwarefoundation.org, www.gnu.org | no response | None: licence texts were read from the projects' own repositories and COPYING files. |
| huggingface.co (gated Stable Audio Open files) | 401 without an account | Licence read on stability.ai instead. |
| support.tiktok.com, help.instagram.com | 200, but script-rendered | TikTok and Instagram upload limits not verified. |
| sourceforge.net, freesound.org (HEAD) | 403 | None: not needed, or the page was read with GET. |

## 2. Counts

Per status class and per stage. A resource can serve several stages, so the stage columns add up to more than the
total.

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
| all entries | 183 | 23 | 23 | 22 | 34 | 29 | 25 | 23 | 28 | 27 |

Stages: S1 Visual & Rendering; S2 Rendering Engine Evaluation & Technology Selection; S3 Character & Anatomy; S4
Physics & Animation; S5 Assets & Environment; S6 Audio & Cinematic Effects; S7 Story & Content Generation; S8
Post-Production & Delivery; S9 Production Orchestration & Optimization.

- Decision: evaluate-only 58, reject 52, already-available 36, download-now 30, prepare-later 7.
- Production eligibility: yes 72, conditional 65, no 46.
- Category: software 57, library 49, model-weights 23, dataset 22, format-or-spec 13, asset-pack 11, service 8.
- Licence read on the check date, or for the two added data sets on 2026-12-23 and 24: 166 yes, 17 no.

To recount from the registry:

```bash
node -e '
const r = require("./docs/resources/registry.json");
for (const s of r.statusClasses) {
  const o = r.resources.filter((x) => x.status === s);
  const perStage = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => o.filter((x) => x.stages.includes(n)).length);
  console.log(s, o.length, perStage.join(" "));
}'
```

## 3. The five classes of the final report

Section 9 of the addendum asks to keep five things apart. This is where each resource of the registry falls.

| class | what it means here | resources |
| --- | --- | --- |
| Implemented and tested | FAE code uses the resource today, and that code has tests | the ALREADY AVAILABLE resources in the table below |
| Downloaded and verified | status DOWNLOADED AND VERIFIED (definition in section 1) | 30 (section 4) |
| Prepared but not integrated | prepared for future integration (nothing fetched); the 30 downloaded resources are also not integrated, so this class overlaps the one above | 7 prepared (section 6); with the downloaded ones, 37 resources that no FAE code uses |
| Evaluated but not selected | REQUIRES FURTHER EVALUATION, REJECTED (licence or technical) or NOT REQUIRED | 53 + 35 + 6 + 16 = 110 (section 5) |
| Not yet investigated | licences that could not be read, checks that were not run, and anything not in the registry | section 8 |

### Implemented and tested

Resources that FAE code already uses, the code that uses them, and test files that import that code. This report does
not say whether those tests passed in any particular session; `npm run check` reports that.

| registry id | used by | tests of that code |
| --- | --- | --- |
| threejs, playwright-chromium, swiftshader | `src/engines/render/` (runtime bundle; `src/engines/render/host/render-shot.ts` starts Chromium with SwiftShader) | `tests/inscatter.test.ts`, `tests/look.test.ts` |
| blender-cycles, open-image-denoise | `src/engines/cycles/` (Cycles backend, opt-in) | `tests/cycles.test.ts` |
| makehuman-cc0-assets | `src/engines/character/generation/blender/` (body generator inside Blender) | `tests/body-generation.test.ts` |
| rapier-deterministic | `src/engines/physics/adapters/rapier.ts` (physics engine, opt-in) | `tests/physics.test.ts`, `tests/physics-sim.test.ts` |
| jolt-physics | `src/engines/physics/adapters/jolt.ts` (optional second solver, opt-in; Stage III Part VI) | `tests/physics-jolt.test.ts` |
| kokoro-82m-onnx, kokoro-js, whisper-base-en-onnx, transformers-js | `src/engines/audio/tts/kokoro.ts`, `src/integrations/models/` | `tests/voice.test.ts` (the model tests are skipped when the models are not cached) |
| ffmpeg, x264 | `src/lib/media/ffmpeg.ts`, `src/lib/media/encoding.ts` | `tests/encode.test.ts` |
| zod-json-schema-constrained-output (Zod) | `src/core/schema.ts` | `tests/validate.test.ts` |
| fae-in-repo-orchestration | `src/pipeline/runner.ts`, `src/pipeline/cache.ts`, `src/pipeline/queue.ts`, `src/pipeline/production.ts` | `tests/pipeline.test.ts` |

The table is a grouping made for this report; the registry has no such field. Other ALREADY AVAILABLE entries are also
used by FAE code, for example flite as the scratch narration provider (`src/engines/audio/tts/provider.ts`), libass
for caption burn-in (`src/engines/editing/compose.ts`) and the ffmpeg ebur128 filter for loudness
(`src/engines/audio/mixer.ts`). Others are present but not used by FAE code, for example OpenUSD and OpenEXR inside
Blender. Each entry's `compatibility` field says which.

## 4. The 30 downloaded and verified resources

30 resources, 40 files, 1,456,990,756 bytes in total (1457.0 MB, 1389.5 MiB). Source: `config/resources.json`. Stages
are taken from the registry. None of them is integrated: every entry's `integration` field begins with "not
integrated".

| id | version | licence | stages | files | MB | upstream hash |
| --- | --- | --- | --- | ---: | ---: | --- |
| nvidia-flip | 1.7 (PyPI flip-evaluator, 2025-11-07) | BSD-3-Clause | 1, 2 | 1 | 0.42 | yes, all files |
| pixelmatch | 8.0.0 | ISC | 1 | 1 | 0.01 | yes, all files |
| physically-based-db | v2 data files (deploy/v2), rolling (checked 2026-12-11) | CC0-1.0 | 1, 5 | 1 | 0.34 | none published |
| polyhaven-hdris | rolling (checked 2026-12-11) | CC0-1.0 | 1, 5 | 1 | 6.31 | none published |
| rhubarb-lip-sync | 1.14.0 | MIT | 3, 4, 6 | 1 | 87.23 | none published |
| ambientcg | rolling (checked 2026-12-11) | CC0-1.0 | 1, 5 | 1 | 9.35 | none published |
| gltf-transform | 4.5.1 | MIT | 5 | 2 | 0.42 | yes, all files |
| meshoptimizer | 1.3.0 (npm latest); 1.1.1 already in the lockfile as a dev dependency of @types/three | MIT | 5 | 1 | 0.09 | yes, all files |
| gltf-validator | 2.0.0-dev.3.10 (npm latest; pubspec on the default branch says 2.0.0-dev.3.11) | Apache-2.0 | 3, 5 | 1 | 0.11 | yes, all files |
| hrtf-mit-kemar-sofa | mit_kemar_normal_pinna.sofa (file dated 2020-03-24) | LicenseRef-MIT-KEMAR (no usage restrictions, citation requested) | 6 | 1 | 1.17 | none published |
| cmudict | rolling (checked 2026-12-11) | BSD-2-Clause | 6, 7 | 1 | 3.62 | none published |
| dnsmos-p835 | rolling (checked 2026-12-11; sig_bak_ovr.onnx) | CC-BY-4.0 AND MIT | 6, 8 | 1 | 1.16 | none published |
| wink-nlp | wink-nlp 2.4.0 (2025-06-30); wink-eng-lite-web-model 1.8.1 (2024-11-30) | MIT | 7 | 2 | 1.15 | yes, all files |
| all-minilm-l6-v2-onnx | Xenova/all-MiniLM-L6-v2 (HF rev 751bff37, 2025-07-22), int8 quantised | Apache-2.0 | 7 | 2 | 23.68 | yes, all files |
| ocio-config-aces | v4.0.0 (2025-10-02): cg-config-v4.0.0_aces-v2.0_ocio-v2.5.ocio | BSD-3-Clause | 1, 8 | 1 | 0.03 | none published |
| mediainfo | 26.10 (mediaarea.net); Ubuntu 24.04 apt candidate is 24.01.1 | BSD-2-Clause | 8 | 4 | 3.35 | 1 of 4 files |
| py-spy | 0.4.4 (PyPI, 2026-11-19) | MIT | 9 | 1 | 2.99 | yes, all files |
| hyperfine | 2.0.0 (2026-10-07) | MIT OR Apache-2.0 | 9 | 1 | 0.74 | none published |
| gitleaks | 8.30.1 (2026-03-21) | MIT | 9 | 2 | 8.23 | 1 of 2 files |
| colour-science | 0.4.7 (PyPI, 2025-12-06) | BSD-3-Clause | 1, 8 | 1 | 9.07 | yes, all files |
| llama-cpp | v1.1.1 (2026-12-04); nightly build tags continue as b13171 (2026-12-11) | MIT | 7 | 1 | 23.95 | none published |
| qwen2-5-1-5b-instruct-gguf | Qwen2.5-1.5B-Instruct-GGUF (HF rev 91cad511, 2024-09-20), file q4_k_m | Apache-2.0 | 7 | 1 | 1117.32 | yes, all files |
| fountain-format | fountain-js 1.2.4 (npm, 2023-11-14); Fountain syntax as published on fountain.io (checked 2026-12-11) | MIT | 7 | 1 | 0.02 | yes, all files |
| ffmpeg-static-build | n9.1-34-g0cad0744d7 (FFmpeg 9.1 branch), BtbN FFmpeg-Builds release autobuild-2026-12-11-12-45, gpl static linux64 | GPL-3.0-or-later (binary of the 'gpl' variant); MIT (build scripts) | 8 | 2 | 64.58 | 1 of 2 files |
| opentimelineio | 0.18.1 (PyPI, 2025-11-09) | Apache-2.0 | 8 | 1 | 0.84 | yes, all files |
| harfbuzzjs | 1.6.4 (npm, 2026-10-22) | MIT | 8 | 1 | 0.50 | yes, all files |
| bagit | BagIt 1.0 (RFC 8493); bagit-python 1.9.0 (PyPI, 2025-06-13) | CC0-1.0 (bagit-python); IETF Trust terms (RFC text) | 8 | 1 | 0.02 | yes, all files |
| rclone | 1.76.1 (2026-12-09) | MIT | 8, 9 | 2 | 31.75 | 1 of 2 files |
| reuse-tool | reuse 6.3.0 (PyPI, 2026-10-30); REUSE specification 3.3 | Apache-2.0 AND CC0-1.0 AND CC-BY-SA-4.0 AND GPL-3.0-or-later | 9 | 1 | 0.35 | yes, all files |
| osv-scanner | 2.7.1 (2026-11-09) | Apache-2.0 | 9 | 2 | 58.19 | 1 of 2 files |

Upstream hashes: for 15 resources every file was compared with a hash the publisher publishes (for example PyPI, the
npm registry, Hugging Face or a release checksum file). For 5 only some files have one. For 10 no hash is published:
the SHA-256 was recorded at the first download. That pin protects against a later change of the file. It cannot prove
that the first download was the intended file.

`config/resources.json` carries the registry's stages for every pinned resource, and `tests/resources.test.ts`
requires it. Before the correction recorded in section 8, it listed fewer stages for `rhubarb-lip-sync` and
`ocio-config-aces`. The registry is authoritative for stages.

### Check run on each

Copied from `acquisition.check` in the registry. They are basic checks, not quality evaluations. Most show that the
file loads or runs on a test input. Seven first had weaker checks (a file header, a zip listing or an HDF5
signature; four tools only printed their version); they were checked again on real input before this report was
final: the HDRI and three of the ambientCG textures decoded, the SOFA file read with h5py, Rhubarb run on a narration
WAV, py-spy run on a Python loop, `reuse lint` run on two samples, OSV-Scanner run on a one-package dummy lockfile.

- **nvidia-flip.** Installed into a Python 3.12 venv (the wheel is cp312; the system python3 is 3.13) with numpy,
  which the wheel does not declare. flip_evaluator.evaluate on two 64x64 images: mean FLIP 0.05247 for a changed 10x10
  patch, 0.0 for identical images.
- **pixelmatch.** Imported from an isolated node_modules: 10 differing pixels counted on a 16x16 test pair with 10
  changed pixels. The package declares pngjs ^7 for its command-line tool; the library function used here does not
  need it.
- **physically-based-db.** Parsed: schemaVersion 2.2, header licence "CC0 1.0 Universal", 122 materials with name,
  color, metalness, roughness, ior fields.
- **polyhaven-hdris.** Radiance header read (#?RADIANCE, 32-bit_rle_rgbe, 2048x1024), then decoded with ffmpeg 6.1.1
  to 32-bit float RGB: 3 x 2048 x 1024 values, all finite, 0 to 548, mean luminance 0.716, 11.4 % of pixels above 1.0
  (real HDR range).
- **rhubarb-lip-sync.** Unzipped; the binary prints "Rhubarb Lip Sync version 1.14.0"; no missing shared libraries
  (ldd). Run on a 1.71 s Kokoro narration WAV from an earlier draft render: 13 mouth cues over 0.00-1.71 s using
  shapes A, B, C, E, F, H, X (JSON output). Lip-sync quality not judged.
- **ambientcg.** Zip unpacked: Color, NormalGL, NormalDX, Roughness, AmbientOcclusion, Displacement JPGs, .mtlx,
  .usdc, .blend, preview. Color, NormalGL and Roughness decoded with ffmpeg (1024x1024 each); the .mtlx parses as
  MaterialX 1.39 with 4 image nodes. Not rendered.
- **gltf-transform.** With property-graph 4.1.0 (its only dependency) in an isolated node_modules: a one-triangle
  Document written as a 504-byte GLB.
- **meshoptimizer.** MeshoptEncoder/MeshoptDecoder (WASM) ready; an index buffer encoded and decoded back unchanged.
- **gltf-validator.** validateBytes on the gltf-transform test GLB: validator 2.0.0-dev.3.10, 0 errors, 0 warnings.
- **hrtf-mit-kemar-sofa.** Read with h5py 3.16.0 (BSD-3-Clause, scratch venv): SOFA SimpleFreeFieldHRIR 1.0, Data.IR
  710 directions x 2 ears x 512 taps at 44.1 kHz (11.6 ms), azimuth 0-355 deg, elevation -40 to 90 deg, all values
  finite, peak 0.818. The file's License attribute: 'provided without any usage restrictions', citation requested. Not
  yet used to spatialise audio.
- **cmudict.** 135166 lines; "archive AA1 R K AY2 V" and "signal S IH1 G N AH0 L" present.
- **dnsmos-p835.** Loaded and run with onnxruntime-node 1.21.0 (already in node_modules): input_1 [1,144160] float, 3
  raw scores. Not calibrated: the polynomial mapping of the DNSMOS script was not applied; scores are not yet
  meaningful.
- **wink-nlp.** wink-nlp 2.4.0 with the model: 2 sentences, 11 tokens from a two-sentence test text.
- **all-minilm-l6-v2-onnx.** Loaded with onnxruntime-node 1.21.0; 4 tokens from tokenizer.json vocab ->
  last_hidden_state [1,4,384], all finite. Pooling and normalisation not yet implemented.
- **ocio-config-aces.** Text config, ocio_profile_version 2.5. Loaded and validated with OpenColorIO 2.6.0 (PyPI, in a
  scratch venv): 25 colour spaces, 8 displays; ACES2065-1 0.18 grey -> sRGB - Display 0.4614. OpenColorIO 2.4.2
  bundled with Blender 5.0.1 refuses this file (profile version 2.5); the v4.0.0 release publishes no ocio-v2.4
  variant (checked).
- **mediainfo.** The four .deb files extracted (not installed); with LD_LIBRARY_PATH the CLI reports MediaInfoLib
  v26.10 and reads a preview shot: AVC 540x960 30.000 fps.
- **py-spy.** Unpacked wheel; py-spy --version prints 0.4.4. `py-spy record -r 50 -d 2 -f raw` on a small Python loop
  in this container: 99 samples, 0 errors, stacks attribute the time to the inner loop (74 / 25 samples on its two
  lines).
- **hyperfine.** hyperfine --version prints 2.0.0; a 5-run benchmark of `true` completed.
- **gitleaks.** gitleaks version prints 8.30.1; a redacted scan of the full git history of this repository reported 0
  findings.
- **colour-science.** Installed with numpy into a Python 3.12 scratch venv: colour 0.4.7; sRGB 0.5 grey -> XYZ
  [0.2034, 0.214, 0.2331]; CIE 2000 delta E of identical colours 0.0; ColorChecker24 (after Nov 2014) has 24 swatches.
- **llama-cpp.** Unpacked; llama-completion reports version 1.1.1-dev (build 13171, commit 88405c1af). With the
  Qwen2.5-1.5B q4_k_m model, 4 threads, temperature 0: load 1.45 s, prompt 85.7 tokens/s, generation 15.8 tokens/s, 29
  tokens in 4 s wall.
- **qwen2-5-1-5b-instruct-gguf.** Loaded and run with llama.cpp b13171 (see llama-cpp). The answer to "List three
  sounds of an empty archive room, comma separated" listed ten words with repeats: the format instruction was not
  followed; quality for FAE tasks is not yet measured.
- **fountain-format.** fountain-js 1.2.4 (CommonJS) parsed a 5-element test script: title "The Last Signal"; tokens
  title, scene_heading, action, dialogue_begin, character, dialogue, dialogue_end.
- **ffmpeg-static-build.** ffmpeg n9.1-34-g0cad0744d7 (build 2026-12-11), configured with --enable-gpl
  --enable-version3 --enable-libvmaf (GPL-3.0 binary). libvmaf filter present; VMAF of a CRF 35 re-encode against its
  CRF 18 source (540x960, 1 s testsrc): 91.18; source against itself: 97.82.
- **opentimelineio.** Installed into a Python 3.13 scratch venv: a 3-clip timeline written to .otio and read back, 3
  clips, 9.0 s at 24 fps.
- **harfbuzzjs.** Loaded (ES module, WASM) in an isolated node_modules: HarfBuzz 15.0.0 shaped "ARCHIVE 001" with the
  repository font Inter-Medium.otf into 11 glyphs, total advance 13091 font units.
- **bagit.** bagit-python 1.9.0 installed from the sdist into a scratch venv: make_bag with sha256 on a test folder,
  is_valid() true.
- **rclone.** rclone v1.76.1 runs (version; lsf on a local folder). No remote configured; nothing uploaded.
- **reuse-tool.** reuse 6.3.0 installed with its PyPI dependencies into a Python 3.13 scratch venv. `reuse lint` on a
  one-file sample with SPDX headers and LICENSES/MIT.txt: compliant (exit 0); on a sample without headers: not
  compliant, missing copyright and licensing information (exit 1). The repository was not linted.
- **osv-scanner.** osv-scanner 2.7.1 (osv-scalibr 0.5.3) runs (--version). `osv-scanner scan source --lockfile` on a
  one-package dummy package-lock.json (lodash 4.17.20, nothing from this repository): 4 advisories returned
  (GHSA-29mw-wpgm-hmr9, GHSA-35jh-r3h4-6jhm, GHSA-r5fr-rjxr-66jc, GHSA-xxjr-mmjv-4gpg). That query went to
  api.osv.dev. The repository's own lockfile was not scanned: a scan sends its package list to api.osv.dev.

What the checks do not cover yet (from the same records):

- The HRTF data was read but not used to spatialise any sound.
- The Poly Haven HDRI was decoded but not used for lighting; the ambientCG textures were decoded and the .mtlx parsed,
  but the material was not rendered.
- Rhubarb's mouth cues were not judged for quality; py-spy profiled a test loop only, not an FAE process.
- DNSMOS scores are raw: the calibration mapping of the DNSMOS script was not applied.
- all-MiniLM-L6-v2: pooling and normalisation are not implemented, so no embedding was compared.
- Qwen2.5-1.5B-Instruct did not follow a format instruction in its one test; its quality for FAE tasks is not
  measured.
- OSV-Scanner was run only on a dummy one-package lockfile, not on the repository's (a scan sends package names to
  api.osv.dev). The REUSE tool did not lint the repository. rclone has no remote and uploaded nothing.
- Python tools (FLIP, colour-science, OpenTimelineIO, BagIt, REUSE) were checked in scratch virtual environments, not
  in the project.

### Where the files are and how to restore them

- The files live in `assets/cache/resources/<id>/`. The folder `assets/cache/` is git-ignored, so nothing downloaded
  is committed.
- The cache does not survive the cloud container. `scripts/fetch-resources.sh` restores it from
  `config/resources.json`: all resources, or only the ids given; `--list` prints ids, sizes and licences without
  downloading.
- The script accepts only https URLs. A file already present with the pinned hash is not downloaded again. A
  downloaded file whose SHA-256 differs from the pin is deleted and the script stops.
- `tests/resources.test.ts` checks that the DOWNLOADED AND VERIFIED entries are exactly the pinned resources, with the
  same hashes, a recorded check and a read licence that is not AGPL or non-commercial. It checks that every pinned
  file has an https URL, a size, a SHA-256 and an upstream-hash note, and that every pinned resource's `integration`
  text begins with "not integrated". It also checks that seven npm package names
  (pixelmatch, @gltf-transform/core, property-graph, gltf-validator, wink-nlp, wink-eng-lite-web-model, meshoptimizer)
  are not dependencies in `package.json` and that no tracked file under `src/` reads the cache.

## 5. Evaluated but not selected

### REJECTED — LICENSE (35)

Grouped by reason. The reason column summarises the entry's `licence.notes`.

**AGPL in the production chain** (6)

| id | licence | stages | reason |
| --- | --- | --- | --- |
| makehuman-app | AGPL-3.0-or-later | 3 | Application source is AGPL-3.0-or-later. Its CC0 assets are used through `makehuman-cc0-assets`. |
| mb-lab | AGPL-3.0-or-later | 3 | AGPL-3.0 covers the character data itself (meshes, images, JSON); the code is GPL-3.0. |
| kitsu | AGPL-3.0-only | 7, 9 | Kitsu web app and Zou API server are AGPL-3.0. |
| redis | RSALv2 OR SSPL-1.0 OR AGPL-3.0-only | 9 | Redis 8 and later: RSALv2, SSPL-1.0 or AGPL-3.0 (7.2 and earlier were BSD-3-Clause). |
| minio | AGPL-3.0-only | 9 | AGPL-3.0; the open repository is no longer maintained. |
| grafana | AGPL-3.0-only | 9 | AGPL-3.0; there is also no persistent host to run it on. |

**Non-commercial terms** (15)

| id | licence | stages | reason |
| --- | --- | --- | --- |
| smpl-family | LicenseRef-MPI-SMPL-Non-Commercial | 3, 4 | Non-commercial research, education or art only; no distribution; registration required. |
| flame-head-model | LicenseRef-MPI-FLAME-Non-Commercial | 3, 4 | Non-commercial, except "FLAME 2023 Open" (CC BY); every download needs an account. |
| amass | LicenseRef-MPI-AMASS-Non-Commercial | 4 | Non-commercial only, including training models; depends on SMPL. |
| lafan1 | CC-BY-NC-ND-4.0 | 4 | CC BY-NC-ND 4.0. |
| bandai-namco-motion | CC-BY-NC-4.0 | 4 | CC BY-NC 4.0. |
| mano-hand-model | LicenseRef-MPI-MANO-Non-Commercial | 4 | Non-commercial only; registration required. |
| motion-diffusion-models | MIT | 4 | Code is MIT, but the weights and HumanML3D derive from AMASS (non-commercial). |
| coqui-xtts-v2 | LicenseRef-CPML-1.0.0 | 6 | Coqui Public Model License: non-commercial use of the model and its outputs. |
| f5-tts | CC-BY-NC-4.0 | 6 | Weights CC BY-NC 4.0 (the MIT code licence does not cover them). |
| mms-ctc-forced-aligner | CC-BY-NC-4.0 | 6 | Weights CC BY-NC 4.0 (the BSD code licence does not cover them). |
| nisqa | CC-BY-NC-SA-4.0 | 6 | Weights CC BY-NC-SA 4.0. |
| musicgen | CC-BY-NC-4.0 | 6 | Weights CC BY-NC 4.0. |
| qwen2-5-3b-instruct | LicenseRef-Qwen-Research | 7 | Qwen Research licence: non-commercial only (other sizes of the family are Apache-2.0). |
| houdini-apprentice | LicenseRef-SideFX-EULA | 4, 5 | Free edition is non-commercial and watermarks renders; commercial editions are paid. EULA not read. |
| renderman | LicenseRef-RenderMan-EULA | 2 | Free edition is "Non-Commercial RenderMan"; the commercial licence is paid. EULA not read. |

**Proprietary or restrictive terms** (10)

| id | licence | stages | reason |
| --- | --- | --- | --- |
| unity-6 | LicenseRef-Unity-Editor-Software-Terms | 2 | Personal edition only below USD 200,000 total finances; proprietary; account required. |
| metahuman | LicenseRef-Unreal-Engine-EULA | 3 | Unreal Engine terms above USD 1 million revenue; the governing EULA could not be read. |
| stable-audio-open | LicenseRef-Stability-AI-Community | 6 | Free commercial use only below USD 1 million revenue; registration; revocable; gated. |
| remotion | LicenseRef-Remotion | 8 | Free only up to three employees; larger companies need a paid licence. |
| gemma-3 | LicenseRef-Gemma-Terms-of-Use | 7 | Gemma Terms of Use with use restrictions that must be passed on; gated download. |
| llama-3-2-3b | LicenseRef-Llama-3.2-Community | 7 | Community licence with conditions (attribution, acceptable-use policy); gated download. |
| fab-megascans | LicenseRef-Fab-Standard-License | 5 | Epic account; most assets paid; the full EULA was not read. |
| sketchfab | LicenseRef-Sketchfab-per-asset | 5 | Per-model licences chosen by uploaders; account required. |
| wikipedia-text | CC-BY-SA-4.0 | 7 | CC BY-SA: narration adapted from article text would itself have to be CC BY-SA. |
| fdk-aac | LicenseRef-FDK-AAC | 8 | No patent licence; only in non-redistributable --enable-nonfree ffmpeg builds. |

**Unclear or unverifiable licence** (4)

| id | licence | stages | reason |
| --- | --- | --- | --- |
| charmorph | GPL-3.0-or-later | 3 | Only a GPL header was read; the licences of its character bases could not be read. |
| mixamo | LicenseRef-Adobe-Terms | 3, 4 | Only the FAQ was read, not the binding Adobe terms; Adobe ID needed; not scriptable. |
| objaverse | ODC-By-1.0 | 5 | Per-object licences set by uploaders and not verified; includes non-commercial objects. |
| screenplay-corpora | NOASSERTION | 7 | No licence stated; third-party copyrighted screenplays. |

### REJECTED — TECHNICAL COMPATIBILITY (6)

| id | stages | reason |
| --- | --- | --- |
| unreal-engine-5 | 2 | Needs a GPU (Vulkan, 8 GB VRAM class) and an Epic account; the container has no GPU. EULA not read. |
| nvidia-omniverse-rtx | 2 | Needs an NVIDIA RTX GPU; no CPU fallback for the RTX renderer. |
| physx-5 | 4 | C++ SDK with no maintained Node or WASM build; GPU features need CUDA. |
| ammo-js | 4 | No determinism guarantee or snapshot API; unversioned builds; empty licence field on npm. |
| nvidia-audio2face-3d | 4 | Needs CUDA 12.8 and TensorRT; model licences not read. |
| clinic-js | 9 | No longer actively maintained; last release 2023. |

### NOT REQUIRED (16)

| id | stages | reason |
| --- | --- | --- |
| blender-eevee | 2 | The earlier evaluation found no reason for a third renderer. |
| opensim | 4 | MuJoCo covers the planned biomechanics checks. |
| ktx-software | 5 | GPU texture compression saves nothing on a CPU rasteriser; Cycles cannot read KTX2. |
| dvc | 5, 9 | Every third-party file can be re-fetched by hash; DVC would need a storage remote. |
| trimesh | 5 | Not needed if the Node-side glTF tools are adopted. |
| freesound | 6 | The audio pipeline is procedural; only on owner request, CC0 items only. |
| ollama | 7 | llama.cpp covers the same use; the archive bundles GPU runtimes this container cannot use. |
| outlines | 7 | llama.cpp JSON-schema decoding plus Zod cover it. |
| or-tools | 7, 9 | An in-repo estimator from recorded timings is planned instead. |
| x265 | 8 | Slow on 4 vCPU; x264 and SVT-AV1 cover delivery. |
| natron | 8 | The Blender compositor, ffmpeg and the existing grade stage cover it. |
| temporal | 9 | Needs a server and a database; the in-repo runner covers one container. |
| snakemake | 9 | Python rule language; the in-repo runner covers it. |
| ray | 9 | A cluster framework; orchestration would move to Python. |
| prometheus | 9 | A pull server for long-lived targets; FAE runs are short batch jobs. |
| youtube-data-api-upload | 9 | Needs accounts and API secrets; the owner uploads manually today. |

### REQUIRES FURTHER EVALUATION (51)

Not decided: a measurement, a licence question or a design decision is open. Each entry's `risks` and
`futureIntegration` say what. They are listed per stage in section 9 and in RESOURCE_REGISTRY.md.

## 6. Prepared for later (7)

Licence read and source reachable; nothing fetched. Each waits for the stage that will use it.

| id | stages | Part | licence | known size | waits for |
| --- | --- | --- | --- | --- | --- |
| cmu-mocap | 4 | IV | LicenseRef-CMU-Mocap | 1.08 GB | Part IV: 5–10 clips (walk, sit, reach, turn) retargeted in Blender and compared with the procedural gait. Plain-HTTP source: check by SHA-256. Keep clips and retargeted derivatives out of git. |
| 100style | 4 | IV | CC-BY-4.0 | 1.47 GB | Optional second source of clips after the CMU subset works. Three clips were read for measurements in the close-out of Part VI and deleted. |
| polyhaven-textures-models | 5 |  | CC0-1.0 | not known | Stage 5: terrain and ground materials for one exterior set, chosen by the owner and registered in the asset registry. Assets are chosen one by one. |
| nasa-3d-resources | 5 |  | LicenseRef-NASA-Media-Usage-Guidelines | not known | Stage 5, or story selection in stage 7 (`futureIntegration` and `acquisitionNote`; until the correction in section 8, `futureIntegration` said "Stage 6 story selection" in the older numbering): only when a script needs real spacecraft; per-asset owner review. NASA insignia are not public domain. |
| vmaf | 8 |  | BSD-2-Clause-Patent | not known | Stage 8: a WARN-level encode-fidelity QC metric. The downloaded static ffmpeg build has the libvmaf filter (see `ffmpeg-static-build`). |
| noto-fonts | 8 |  | OFL-1.1 | 0.83 MB (one Regular file) | Stage 8: when localisation is planned; fonts go through `src/core/style.ts` and the Visual Bible. |
| ffv1-matroska-archive | 8 |  | LGPL-2.1-or-later (ffmpeg's FFV1 encoder); IETF Trust terms (RFC text) | not known | Stage 8: an optional lossless "archive" delivery profile, off by default. |

`scripts/fetch-resources.sh` accepts only https URLs. The CMU archive is served over plain HTTP, so it cannot be pinned
there as it is; its download needs another route with a recorded SHA-256.

## 7. Findings that need the owner

Nothing below was changed. Each finding records what was found, where, and the options named in the registry. The
decision is the owner's.

### F1. GPL-3.0 eSpeak NG inside the production narration path

- **Found.** kokoro-js 1.2.1, which the Kokoro provider in `src/engines/audio/tts/kokoro.ts` loads, depends on the npm
  package phonemizer 1.2.1. That package declares Apache-2.0 in its LICENSE and package.json. Its README says it uses
  eSpeak NG, and its `dist/phonemizer.js` contains compiled eSpeak NG symbols. eSpeak NG is GPL-3.0 (COPYING read).
- **Why it matters.** GPL-3.0 code runs as WebAssembly inside the Node process. The licence allow-list in
  [DEPENDENCIES.md](../DEPENDENCIES.md) contains no GPL licence (only LGPL-3.0-or-later, for the libvips binaries of
  sharp). `scripts/deps-report.mjs` reads only the declared
  Apache-2.0, so the CI licence check does not see it. The registry notes that the GPL does not restrict the generated
  audio, but it matters as soon as FAE code is distributed.
- **Registry.** `espeak-ng-via-phonemizer`: REQUIRES FURTHER EVALUATION. `kokoro-js`: ALREADY AVAILABLE, production
  eligibility conditional on this question.
- **Options recorded.** Document an exception in DEPENDENCIES.md; or move phonemisation out of process (the espeak-ng
  command-line tool as a separate executable); or a dictionary G2P from CMUdict (downloaded) with a permissive
  fallback; or an own phoneme table for the narration vocabulary. In every case, add a deps-report rule that flags
  phonemizer explicitly.

### F2. Kokoro-82M training data

- **Found.** The upstream model card says the weights are Apache-2.0 and the training data was permissive or
  non-copyrighted audio. It includes CC BY sets (Koniwa CC BY 3.0, SIWIS CC BY 4.0) and synthetic audio generated by
  closed TTS models of large providers. The full dataset is not published, so the provenance of the synthetic part
  cannot be checked.
- **Why it matters.** A provider could object to voices derived from its synthetic output, although the weights are
  Apache-2.0. The CC BY sources imply an attribution line.
- **Registry.** `kokoro-82m-onnx`: ALREADY AVAILABLE, production eligible yes, with this risk recorded.
- **Options recorded.** Add an attribution note for the CC BY sets to the delivery credits; use recorded human
  narration through the existing file provider where the risk is not acceptable.

### F3. Whisper ONNX conversion without a licence field

- **Found.** The base model openai/whisper-base.en is Apache-2.0 (Hugging Face metadata), and the openai/whisper code
  is MIT. The ONNX conversion that FAE downloads, onnx-community/whisper-base.en, has no licence field in its card. It
  states that it is a conversion of the base model.
- **Registry.** `whisper-base-en-onnx`: ALREADY AVAILABLE, production eligible yes, relying on the upstream licence.
- **Option recorded.** Rely on the upstream licence and record both URLs in `src/integrations/models/models.ts`.
  Whether the upstream licence is enough is the owner's decision.

### F4. FFmpeg licence and VMAF

- **Found.** The installed ffmpeg is the Ubuntu 6.1.1 build (registry `ffmpeg`: GPL-2.0-or-later for this build;
  FFmpeg's core is LGPL-2.1-or-later). It was configured with --enable-gpl and without --enable-nonfree, so it is a
  GPL binary that may be redistributed. FAE calls it as a separate executable, so the GPL does not reach FAE code or
  the rendered films. Redistributing the binary itself, for example in a container image, would carry the GPL
  obligations. Codec patents are a separate question that the registry does not answer (`x264`, `x265`, `fdk-aac`).
- **VMAF.** The installed ffmpeg has no libvmaf filter, and the image has no apt candidate. The downloaded static
  build (`ffmpeg-static-build`, FFmpeg 9.1 branch, GPL-3.0 binary) has the filter and produced VMAF scores in its
  check. It would be a second ffmpeg beside the production one.
- **Why it matters.** A second ffmpeg binary is a reproducibility risk and must never replace the production encoder
  silently. The build host removes old automatic builds, so the pinned URL can disappear; the SHA-256 pin then makes
  the fetch fail instead of taking another build. VMAF models are trained on live-action content, so scores on
  stylised vertical CG are relative indicators only.
- **Options recorded.** Use the static build for QC only, through a setup script with URL and SHA-256 in config, like
  `scripts/setup-blender.sh`; or build libvmaf from source; or keep the SSIM and PSNR filters already present and
  decide that VMAF is not required.

### F5. ACES OCIO config needs a newer OpenColorIO than Blender has

- **Found.** OpenColorIO-Config-ACES v4.0.0 (`cg-config-v4.0.0_aces-v2.0_ocio-v2.5.ocio`) uses OCIO profile version
  2.5. OpenColorIO 2.6.0 from PyPI loaded and validated it in a scratch environment. The OpenColorIO 2.4.2 bundled
  with Blender 5.0.1 refuses the file. The v4.0.0 release publishes no variant for OCIO 2.4.
- **Why it matters.** The config cannot be used on the Cycles side with the pinned Blender. The approved ARCHIVE look
  uses ACES Filmic (Three.js) and AgX (Cycles), not the ACES output transform; switching would be a re-baseline of
  every film.
- **Options recorded.** Keep the config as a reference for colour QC with a standalone OpenColorIO; or use the config
  bundled in Blender 5.0.1, which already has ACES views. No production change without owner approval. The Academy's
  own ACES licence text was not read (section 1).

### F6. FLIP 1.7 needs numpy and a matching Python

- **Found.** The downloaded FLIP 1.7 wheel is built for CPython 3.12 (cp312); the system python3 is 3.13. The wheel
  does not declare numpy, which it needs. The check ran in a Python 3.12 environment with numpy installed by hand. A
  cp313 wheel was not confirmed.
- **Why it matters.** Using FLIP needs a pinned Python 3.12 environment with numpy, or a wheel that matches the system
  Python. Its thresholds must be calibrated on FAE's own grain and bloom before it gates anything.

### Other open points recorded in the registry

- The project has no LICENSE file in the repository root (`fae-in-repo-orchestration`, `reuse-tool`). Full REUSE
  compliance would need a licence decision for FAE's own code.
- GarmentCode declares the Python package "cgal" (CGAL is GPL/LGPL upstream; not checked) and numpy<2.
- MyoSuite requires mujoco<4, while the physics audit measured MuJoCo 4.1.0: it would need its own environment.
- Infinigen pins bpy 4.2.0 and Python 3.11: a third Blender version beside 5.0.1 and 4.5.17.
- Rapier's cross-platform determinism is promised by its build but verified on one machine only.

## 8. Not yet investigated

- **Licences not read (17):** `mesa-lavapipe`, `unreal-engine-5`, `renderman`, `blender-benchmark-scenes`,
  `blender-human-base-meshes`, `charmorph`, `ansur-ii`, `mixamo`, `nvidia-audio2face-3d`,
  `smithsonian-open-access-3d`, `copernicus-dem`, `houdini-apprentice`, `loudness-specs-bs1770-r128`,
  `openair-impulse-responses`, `screenplay-corpora`, `platform-upload-specs`, `fae-in-repo-orchestration`. For
  specifications and FAE's own code this is allowed; all others are not production eligible (`yes`) until the licence
  is read.
- **Hosts not reachable:** see section 1. The checks named there were not done.
- **Checks not run:** see "What the checks do not cover yet" in section 4.
- **Nothing was installed or configured** (INSTALLED AND CONFIGURED: 0).
- **Outside the registry.** A technology or asset that has no entry in registry.json was not investigated. The
  registry is the complete list of what was.

### Registry text that disagrees with other fields

Found while writing this report and corrected in `registry.json` and `config/resources.json` in the same change.
The table keeps what each field said before, so the correction can be traced. `tests/resources.test.ts` now also
requires `config/resources.json` to carry the registry's stages for every pinned resource.

| entry | field | what it said | what the other record says (now also in the field) |
| --- | --- | --- | --- |
| `qwen2-5-1-5b-instruct-gguf` | `risks` | the download needs owner approval, "which is why this is not 'download-now'" | `decision` is download-now; status DOWNLOADED AND VERIFIED |
| `ocio-config-aces` | `compatibility` | Blender's OCIO 2.4.2 "may not load it — not tested" | `acquisition.check`: OCIO 2.4.2 refuses the file |
| `nvidia-warp` | `stage3Parts` | Parts II, III, V | `futureIntegration` names Part VI |
| `blender-human-base-meshes` | `stage3Parts`, `futureIntegration` | no Part; "Stage 4 Part III (S3-1 correctives)" | `futureIntegration` names Part III; now `stage3Parts` is [III], `stages` stays [3], and the text says it is a stage 3 asset used during internal Stage III Part III (global stage 4) |
| `nasa-3d-resources` | `futureIntegration` | "Stage 6 story selection" (older numbering) | story selection is global stage 7; its `acquisitionNote` says "Stage 5/7" |
| `blender-mantaflow-openvdb` | `futureIntegration` | "building on Stage 3 physics records" | the physics records are internal Stage III, which is global stage 4 |
| `rhubarb-lip-sync`, `ocio-config-aces` | `stages` in `config/resources.json` | [3, 4] and [1] | registry: [3, 4, 6] and [1, 8]; the registry is authoritative |

## 9. Stage by stage

Generated lists per stage, with a short note taken from the registry entries. RESOURCE_REGISTRY.md has the same
entries with versions and licences.

### Stage 1 — Visual & Rendering (23 entries)

The production renderer and its colour tools are already present (Three.js 0.187.0; Blender 5.0.1 with OpenColorIO
2.4.2 and Open Image Denoise; ffmpeg metrics). Downloaded for later image checks and look-dev: the ACES config, FLIP,
pixelmatch, colour-science and three CC0 references. VMAF, LPIPS, MaterialX and OpenPBR are open.

- ALREADY AVAILABLE (10): threejs, blender-cycles, opencolorio, openimageio, openexr, open-image-denoise,
  ffmpeg-metrics, gltf-2-spec, swiftshader, playwright-chromium.
- DOWNLOADED AND VERIFIED (7): ocio-config-aces, nvidia-flip, pixelmatch, colour-science, physically-based-db,
  polyhaven-hdris, ambientcg.
- REQUIRES FURTHER EVALUATION (6): libvmaf, lpips, materialx, openpbr, mesa-lavapipe, gltf-sample-assets.

### Stage 2 — Rendering Engine Evaluation & Technology Selection (23 entries)

Three.js and Cycles are the two renderers in code. Unreal Engine 5 and Omniverse need a GPU this platform does not
have; Unity and RenderMan fail on licence. WebGPURenderer, Godot, Mitsuba 3 and a GPU path tracer are open candidates.

- ALREADY AVAILABLE (8): threejs, blender-cycles, opencolorio, openimageio, openexr, swiftshader, playwright-chromium,
  openusd.
- DOWNLOADED AND VERIFIED (1): nvidia-flip.
- REQUIRES FURTHER EVALUATION (9): lpips, materialx, openpbr, mesa-lavapipe, three-webgpu-renderer, godot-4,
  mitsuba-3, three-gpu-pathtracer, blender-benchmark-scenes.
- REJECTED — LICENSE (2): unity-6, renderman.
- REJECTED — TECHNICAL COMPATIBILITY (2): unreal-engine-5, nvidia-omniverse-rtx.
- NOT REQUIRED (1): blender-eevee.

### Stage 3 — Character & Anatomy (22 entries)

MakeHuman CC0 assets and MPFB 2 are present. The SMPL, FLAME (except 2023 Open) and MANO families are non-commercial.
Anny, ICT-FaceKit, Rigify, libigl, GarmentCode and ANSUR II are open; the Blender human base meshes licence was not
re-verified.

- ALREADY AVAILABLE (5): blender-cycles, gltf-2-spec, openusd, makehuman-cc0-assets, mpfb2.
- DOWNLOADED AND VERIFIED (2): rhubarb-lip-sync, gltf-validator.
- REQUIRES FURTHER EVALUATION (8): blender-human-base-meshes, anny-body-model, ict-facekit, blender-rigify, three-vrm,
  libigl, garmentcode, ansur-ii.
- REJECTED — LICENSE (7): makehuman-app, smpl-family, flame-head-model, mb-lab, charmorph, metahuman, mixamo.

### Stage 4 — Physics & Animation (34 entries)

Rapier is the default solver behind FAE's solver adapter (physics engine, opt-in). Since Stage III Part VI, Jolt is an
optional second solver that a caller has to choose by name ([JOLT_ADAPTER.md](../physics/JOLT_ADAPTER.md)). MuJoCo,
Warp and IPC Toolkit are open. Of the human motion data, CMU and 100STYLE are prepared; AMASS, LAFAN1, Bandai-Namco,
MANO and the MDM models are non-commercial. The runners and walkers of Fukuchi and Duarte were measured, not kept.
Rhubarb (lip sync, Part V) is downloaded.

- ALREADY AVAILABLE (4): blender-cycles, rapier-deterministic, blender-physics, jolt-physics.
- DOWNLOADED AND VERIFIED (1): rhubarb-lip-sync.
- PREPARED FOR FUTURE INTEGRATION (2): cmu-mocap, 100style.
- REQUIRES FURTHER EVALUATION (14): ict-facekit, blender-rigify, three-vrm, libigl, garmentcode, mujoco, myosuite,
  nvidia-warp, ipc-toolkit, rbds-running, wbds-walking, quaternius-ual, three-vrm-springbone, closed-chain-ik.
- REJECTED — LICENSE (9): smpl-family, flame-head-model, mixamo, amass, lafan1, bandai-namco-motion, mano-hand-model,
  motion-diffusion-models, houdini-apprentice.
- REJECTED — TECHNICAL COMPATIBILITY (3): physx-5, ammo-js, nvidia-audio2face-3d.
- NOT REQUIRED (1): opensim.

### Stage 5 — Assets & Environment (29 entries)

glTF, OpenUSD and Git LFS are present. glTF Transform, meshoptimizer, glTF-Validator and three CC0 material and
lighting references are downloaded. Bulk sources with unverified per-item licences (Objaverse, Sketchfab) are
rejected.

- ALREADY AVAILABLE (4): blender-cycles, gltf-2-spec, openusd, git-lfs.
- DOWNLOADED AND VERIFIED (6): physically-based-db, polyhaven-hdris, ambientcg, gltf-transform, meshoptimizer,
  gltf-validator.
- PREPARED FOR FUTURE INTEGRATION (2): polyhaven-textures-models, nasa-3d-resources.
- REQUIRES FURTHER EVALUATION (10): materialx, quaternius-ual, kenney-assets, smithsonian-open-access-3d,
  openstreetmap-data, copernicus-dem, blendkit, gltf-sample-assets, infinigen, ez-tree.
- REJECTED — LICENSE (4): objaverse, sketchfab, fab-megascans, houdini-apprentice.
- NOT REQUIRED (3): ktx-software, dvc, trimesh.

### Stage 6 — Audio & Cinematic Effects (25 entries)

Kokoro, Whisper, flite and ffmpeg are present and used. Findings F1 and F2 concern this stage. Coqui XTTS-v2, F5-TTS,
MusicGen, NISQA and the MMS aligner are non-commercial; Stable Audio Open has a revenue threshold. Rhubarb, the HRTF
file, CMUdict and DNSMOS are downloaded.

- ALREADY AVAILABLE (8): kokoro-82m-onnx, kokoro-js, whisper-base-en-onnx, flite, loudness-specs-bs1770-r128,
  blender-mantaflow-openvdb, transformers-js, ffmpeg.
- DOWNLOADED AND VERIFIED (4): rhubarb-lip-sync, hrtf-mit-kemar-sofa, cmudict, dnsmos-p835.
- REQUIRES FURTHER EVALUATION (6): espeak-ng-via-phonemizer, openair-impulse-responses, piper-tts, chatterbox-tts,
  montreal-forced-aligner, three-quarks.
- REJECTED — LICENSE (6): coqui-xtts-v2, f5-tts, mms-ctc-forced-aligner, nisqa, musicgen, stable-audio-open.
- NOT REQUIRED (1): freesound.

### Stage 7 — Story & Content Generation (23 entries)

One stage with three systems (Story Engine, Narrative-to-Film Interpretation Engine, Production Planning Engine); the
resources serve all three. llama.cpp with Qwen2.5-1.5B, winkNLP, all-MiniLM-L6-v2, CMUdict and Fountain are
downloaded, not integrated. The story engine in code stays rule-based. Qwen 3B, Gemma and Llama 3.2 fail on licence
terms.

- ALREADY AVAILABLE (2): transformers-js, zod-json-schema-constrained-output.
- DOWNLOADED AND VERIFIED (6): cmudict, llama-cpp, qwen2-5-1-5b-instruct-gguf, fountain-format, wink-nlp,
  all-minilm-l6-v2-onnx.
- REQUIRES FURTHER EVALUATION (6): node-llama-cpp, qwen3-4b-gguf, phi-4-mini-instruct, spacy, wikidata,
  project-gutenberg.
- REJECTED — LICENSE (6): qwen2-5-3b-instruct, gemma-3, llama-3-2-3b, wikipedia-text, screenplay-corpora, kitsu.
- NOT REQUIRED (3): ollama, outlines, or-tools.

### Stage 8 — Post-Production & Delivery (28 entries)

The system ffmpeg is present and used for encoding (x264) and caption burn-in (libass). Downloaded include a static
ffmpeg with libvmaf, MediaInfo, OpenTimelineIO, harfbuzzjs, BagIt and rclone. FDK AAC and Remotion fail on licence.

- ALREADY AVAILABLE (10): opencolorio, whisper-base-en-onnx, loudness-specs-bs1770-r128, ffmpeg, x264, svt-av1, opus,
  libass-ass-format, subtitle-sidecar-formats, blender-compositor-oiio.
- DOWNLOADED AND VERIFIED (9): ocio-config-aces, colour-science, dnsmos-p835, ffmpeg-static-build, opentimelineio,
  harfbuzzjs, mediainfo, bagit, rclone.
- PREPARED FOR FUTURE INTEGRATION (3): vmaf, noto-fonts, ffv1-matroska-archive.
- REQUIRES FURTHER EVALUATION (2): platform-upload-specs, c2pa-content-credentials.
- REJECTED — LICENSE (2): fdk-aac, remotion.
- NOT REQUIRED (2): x265, natron.

### Stage 9 — Production Orchestration & Optimization (27 entries)

FAE's own runner, cache and queue are the baseline. py-spy, hyperfine, Gitleaks, the REUSE tool, OSV-Scanner and
rclone are downloaded. Server-based orchestrators and dashboards are not required or fail on licence (AGPL).

- ALREADY AVAILABLE (5): git-lfs, fae-in-repo-orchestration, sbom-npm-cyclonedx, github-actions, gh-cli.
- DOWNLOADED AND VERIFIED (6): rclone, py-spy, hyperfine, reuse-tool, osv-scanner, gitleaks.
- REQUIRES FURTHER EVALUATION (4): bullmq-valkey, node-sqlite, opentelemetry-js, container-runtime.
- REJECTED — LICENSE (4): kitsu, redis, minio, grafana.
- REJECTED — TECHNICAL COMPATIBILITY (1): clinic-js.
- NOT REQUIRED (7): dvc, or-tools, temporal, snakemake, ray, prometheus, youtube-data-api-upload.

## 10. Keeping this report current

- Change the data in registry.json (and `config/resources.json` for a download), then follow "Updating" in
  [RESOURCE_REGISTRY.md](RESOURCE_REGISTRY.md).
- Recompute the counts in section 2 with the command given there, and update the findings when the owner decides one.
- Integrating a resource into FAE is a separate change at its stage, with a reason in
  [TECH_STACK.md](../TECH_STACK.md). Its status then changes; this report does not.
