# Tech stack

Constraints that shaped every choice: **cloud-first, no GPU, no paid services, verifiable licences,
deterministic output, resumable across short-lived sessions.**

| Layer | Choice | Why | Alternatives rejected |
|---|---|---|---|
| Language | TypeScript 5.9 (strict), Node ≥ 20, ESM, run with `tsx` | One language for the pipeline *and* the 3D runtime; shared types between validator, renderer and audio | Python + Blender (no GPU → Cycles far too slow, EEVEE needs a GPU/display; huge install) |
| Spec / validation | Zod 4 | One schema = runtime validation + static types + defaults | JSON Schema + codegen |
| 3D | Three.js r187 (MIT) | Mature PBR, shadows, post-processing; fully scriptable; deterministic when we own the clock | Babylon (heavier), React-Three-Fiber (its render loop is time-driven, not frame-driven) |
| Headless rendering | Playwright 1.63 + Chromium, WebGL2 on SwiftShader (`--use-angle=swiftshader`) | Works on CPU-only containers; same build every run | Native GL (needs GPU/Xvfb), Remotion (company licence terms, adds React layer and a second browser) |
| Frame transport | `preserveDrawingBuffer` → PNG data URL → `image2pipe` into ffmpeg | Lossless; measured fastest of the lossless options we tried | JPEG (artifacts in grain), raw RGBA readback (slower over CDP) |
| Runtime bundle | Vite 8 → `dist/runtime`, rebuilt automatically when its source hash changes | Fast; content-hash stamp feeds the render cache key | – |
| Video | ffmpeg 6.1 (libx264, libass, xfade, ebur128, blackdetect, signalstats) | Free, everywhere, scriptable; one tool for encode, compose, captions and QC | MoviePy (slow, Python) |
| Captions | ASS via libass, laid out in TS with opentype.js measurement | Exact typography, safe-area layout known before render (QC checks the boxes) | Burned-in canvas text (no SRT side-output) |
| Audio | Own DSP in TS (biquads, Freeverb, polyBLEP oscillators, limiter) → WAV → ffmpeg | Original, licence-free SFX and music; deterministic; no sample libraries to verify | Sample packs (licence verification), paid music APIs |
| Narration | Adapter interface. Implemented: **Flite** (via ffmpeg `flite` filter, offline, free) as a *scratch* voice; `file` provider for recorded VO; `silent`. External providers are inert stubs that refuse to run without explicit approval | No paid TTS without approval; never claim scratch TTS is final narration | Piper/Coqui (models not available offline here; can be added as a provider) |
| Tests | Vitest 5 | Fast, TS-native | – |

## Fonts (bundled, licence files next to them)

- **Inter** SemiBold / Medium — SIL Open Font License 1.1 (`assets/fonts/licenses/OFL-Inter.txt`)
- **JetBrains Mono** Regular / Bold — Apache 2.0 / OFL (`assets/fonts/licenses/LICENSE-JetBrainsMono.txt`)

## Runtime dependencies

`three`, `zod`, `opentype.js` — that is all. Dev: `typescript`, `tsx`, `vite`, `vitest`, `playwright` (pinned 1.63.0
to match the pre-installed Chromium), type packages.

## Measured performance (4 vCPU cloud container, no GPU)

| | final 1080×1920, MSAA 4×, 2048 shadows | preview 540×960 |
|---|---|---|
| Lab interior | ~1.3 s / frame | ~0.3 s / frame |
| Exterior | ~0.8 s / frame | ~0.2 s / frame |
| 3 parallel sessions | ~1.44 s / frame each (near-linear) | |

A 43 s film (1,300 frames incl. transition handles) renders in ~10–12 min at final quality with 3 workers.
Audio (synthesis + mix + mastering) ~10 s, composition ~1 min, QC ~1 min.

## System packages

Ubuntu 24.04: `apt-get install -y ffmpeg` (6.1 ships libass, flite and rubberband). `scripts/setup.sh` checks
for the required filters and fails loudly if one is missing.
