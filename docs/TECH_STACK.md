# Tech stack

Constraints that shaped every choice: **cloud-first, no GPU, no paid services, verifiable licences,
deterministic output, resumable across short-lived sessions.**

| Layer | Choice | Why | Alternatives rejected |
|---|---|---|---|
| Language | TypeScript 5.9 (strict), Node ≥ 22.12 (vitest 5 and vite 8 need it; CI uses Node 22; `scripts/setup.sh` checks the range), ESM, run with `tsx` | One language for the pipeline *and* the 3D runtime; shared types between validator, renderer and audio | Python + Blender (no GPU → Cycles far too slow, EEVEE needs a GPU/display; huge install) |
| Spec / validation | Zod 4 | One schema = runtime validation + static types + defaults | JSON Schema + codegen |
| 3D | Three.js r187 (MIT) | Mature PBR, shadows, post-processing; fully scriptable; deterministic when we own the clock | Babylon (heavier), React-Three-Fiber (its render loop is time-driven, not frame-driven) |
| Headless rendering | Playwright 1.63 + Chromium, WebGL2 on SwiftShader (`--use-angle=swiftshader`) | Works on CPU-only containers; same build every run | Native GL (needs GPU/Xvfb), Remotion (company licence terms, adds React layer and a second browser) |
| Frame transport | `preserveDrawingBuffer` → PNG data URL → `image2pipe` into ffmpeg | Lossless; measured fastest of the lossless options we tried | JPEG (artifacts in grain), raw RGBA readback (slower over CDP) |
| Runtime bundle | Vite 8 → `dist/runtime`, rebuilt automatically when its source hash changes | Fast; content-hash stamp feeds the render cache key | – |
| Video | ffmpeg 6.1 (libx264, libass, xfade, ebur128, blackdetect, signalstats) | Free, everywhere, scriptable; one tool for encode, compose, captions and QC | MoviePy (slow, Python) |
| Captions | ASS via libass, laid out in TS with opentype.js measurement | Exact typography, safe-area layout known before render (QC checks the boxes) | Burned-in canvas text (no SRT side-output) |
| Audio | Own DSP in TS (biquads, Freeverb, polyBLEP oscillators, limiter) → WAV → ffmpeg | Original, licence-free SFX and music; deterministic; no sample libraries to verify | Sample packs (licence verification), paid music APIs |
| Narration | Adapter interface with voice tiers. **Kokoro-82M** (Apache-2.0) through `kokoro-js` / ONNX Runtime on CPU = production neural voice; `file` provider for recorded VO (takes aligned with local **Whisper base.en**, Apache-2.0 weights); **Flite** = scratch; `silent`. External providers are stubs that always refuse (`externalProvider` in `src/engines/audio/tts/provider.ts`), and no code reads `FAE_TTS_APPROVED`: a provider implemented later needs the owner's approval of provider and cost, `FAE_TTS_APPROVED=1` and a key in the environment | Free, offline after one download (~620 MB into `assets/cache/hf`, not committed), licences verifiable; no paid TTS without approval | Piper (voice licences vary per voice), Coqui XTTS (non-commercial licence) |
| Story text | Rule-based composer (structures × worlds × stage tables) + critique; optional refinement through any OpenAI-compatible server on **loopback only** | Deterministic and free; a local model can be added without any paid API | Hosted LLM APIs (paid; a Claude Pro subscription does not include API access) |
| Tests | Vitest 5 | Fast, TS-native | – |

## Fonts (bundled, licence files next to them)

- **Inter** SemiBold / Medium — SIL Open Font License 1.1 (`assets/fonts/licenses/OFL-Inter.txt`)
- **JetBrains Mono** Regular / Bold — SIL Open Font License 1.1 (`assets/fonts/licenses/LICENSE-JetBrainsMono.txt`; the fonts' own licence field, see the provenance note there)

## Runtime dependencies

`three`, `zod`, `opentype.js`, `kokoro-js` (local neural TTS; brings `@huggingface/transformers` and ONNX
Runtime, used for Kokoro and for Whisper ASR in QC). Dev: `typescript`, `tsx`, `vite`, `vitest`, `playwright` (pinned 1.63.0
to match the pre-installed Chromium), type packages.

`@dimforge/rapier3d-deterministic-compat` 0.21.0 (Apache-2.0, pinned exactly) — the solver behind the opt-in physics
engine (`src/engines/physics`). Reason: of the six physics libraries installed and benchmarked
(docs/physics/TECHNOLOGY_AUDIT.md) it is the only one that gives, from Node, rigid and articulated bodies, CCD,
cloth and FEM soft bodies, bit-exact snapshots and cross-platform determinism under a permissive licence. The
`-compat` build embeds its WebAssembly, so no bundler step is needed. It is loaded lazily: nothing in a film
production imports it. Decision record: docs/physics/adr/ADR-002-rigid-technology.md.

`jolt-physics` 1.1.2 (MIT, pinned exactly, an **optional** dependency) — the optional second rigid-body solver of the
physics engine (`src/engines/physics/adapters/jolt.ts`, Stage III Part VI).

Reason:
- The Part I audit, on raw engines, found Jolt the best on stacks and piles and with exact state recording. Section 6
  of Part VI asked for a decision on it.
- Measured through FAE's adapter against Rapier, Jolt is better on small rigid-contact scenes: resting contact,
  stacks, carried props and impacts with CCD.
- It is worse on joint chains, hinge limits and large piles; at 1000 cubes it is 4 × slower per step.
- It is also an independent check of the default solver.

So it is kept as a selectable second solver, not a default (Section 6.4, outcome 1). It runs behind the same
`SolverAdapter` interface as Rapier and is chosen only by name (`solverAdapter('jolt')`, `--solver jolt`). Rapier
stays the default of every path.

Licence: MIT for the binding and for the Jolt Physics engine compiled into it. The compiled runtime parts are MIT,
University of Illinois/NCSA and Apache-2.0 WITH LLVM-exception. Each was read from the files, and the components are
listed in docs/DEPENDENCIES.md.

Packaging: it is under `optionalDependencies`, not `dependencies`, because only the dynamic import in `loadJolt()`
reaches it.
- A film production never loads it.
- An install with `--omit=optional` runs every Rapier path. It is not a development checkout: `npm run typecheck`
  then fails with TS2307 (the module `jolt-physics/wasm-compat` is not found) and `tests/physics-jolt.test.ts` fails.
- The package is 46.8 MB unpacked.

Its single-threaded `wasm-compat` build embeds the WebAssembly, so no bundler step is needed. It refuses
reduced-coordinate joints, cloth and FEM soft bodies. Decision record: docs/physics/adr/ADR-034-jolt-adoption.md;
details and measurements: docs/physics/JOLT_ADAPTER.md.

Stage III Part II (global stage 4; physics engine 0.2.0, garment–body contact) adds no runtime or dev dependency:
`package.json` is unchanged. The garment fit, layer planner, equipment seating and foot anchoring are FAE's own
TypeScript; Rapier 0.21.0 stays the solver for rigid bodies, ragdolls, joints and the Part I cloth. Rapier's trimesh
soft bodies were tried for garment contact and rejected (docs/physics/adr/ADR-010-garment-fit.md). Blender 5.0.1 is used
only by `npm run physics -- dressed` (`src/engines/physics/blender/export_dressed.py`) to export dressed characters in
their reference poses, read-only on the character; nothing calls Blender at render time for physics. Both the physics
engine and its garment engine are opt-in and disabled by default (docs/physics/FEATURE_FLAGS.md).

## The dependency gate uses npm's own arborist

`node scripts/deps-report.mjs --check` (`npmLockProblems` in `scripts/lib/deps-checks.mjs`) loads `@npmcli/arborist` and
`npm-package-arg` from the npm that runs it (`npm_execpath`, else the npm that ships with node), not from
`package.json`: no dependency is added, and the modules exist before `npm ci`, which is when CI and
`scripts/setup.sh` run the check. They are the code that reads the lock when npm installs it, so the gate judges the
lock as that npm does: it loads the lock offline (`loadVirtual`), compares the lock's dependency flags with the flags
npm computes (`lib/calc-dep-flags.js`, `lib/reset-dep-flags.js`), lists the dependencies npm would resolve again
outside the lock, and checks the gate's own spec rule against `npm-package-arg` in the tests. The loader refuses any
module that resolves inside the project or its `node_modules`, so the check never runs code the project installs.

The coupling is deliberate: those are npm's internal modules, with no promise of stability. The gate was written
against npm 10.9.9 (arborist 8.0.5, npm-package-arg 12.0.2). With the modules of npm 9.9.4 (arborist 6.5.1), 11.21.3
(arborist 9.9.4) and 12.2.3 (arborist 10.0.5) it gave the same verdicts on this repository's lock and on three
crafted locks (a peer that resolves to a nested copy, a `dev` flag on a runtime package, a URL spec). That holds for
those inputs, not in general: the gate gives each npm's own verdict, and two are known to differ. From arborist 9.1.7
(first in npm 11.6.3; seen with npm 11.19.1, 11.21.3 and 12.2.3) npm computes a package that only an optional peer
edge reaches as `extraneous`, where npm 9 and 10 compute it `optional` and `peer`, so a lock that keeps such a
leftover passes with npm 10 and fails with those. npm 12 (arborist 10) ignores a package's own npm-shrinkwrap.json, so
for a dependency below a `hasShrinkwrap` entry its message says npm would resolve it again, not that a shrinkwrap
provides it (the pure rule reports the entry with every npm). `tests/deps-report.test.ts` expects each npm's answer by
the version of the arborist it loads, and passes with the modules of npm 9.9.4, 10.9.9, 11.19.1, 11.21.3 and 12.2.3.

An npm that moves these modules, or changes them so that the gate cannot use them, makes the check fail closed, with
a message that says how to run it or that the gate needs an update; it never falls back to the project's modules and
never passes without npm's verdict. That includes an arborist that loads but judges nothing: a tree without a package
for every lock entry, a reset that leaves a flag unset, or a calculation that leaves a dependency of `package.json`
extraneous or `dev` (tested with stand-in modules). An npm that changes what they mean in any other way would not be
noticed: review the gate when the npm major changes.

## npm 11 for the signature gate's second pass (a CI and verify tool, not a dependency)

`node scripts/audit-signatures.mjs` (CI `static-and-unit`, `npm run verify` F11) runs `npm audit signatures` with the
project's npm, and only when that fails with the stale attestation response of npm/cli#10300 (`EMISSINGSIGNATUREKEY`)
does it download npm 11.21.3 and audit every package again with it ([DEPENDENCIES.md](DEPENDENCIES.md), "Registry
signature gate"). Why npm 11: its bundled pacote (21.5.2) has npm/pacote#454, first in npm 11.11.0, which verifies a
keyless provenance attestation through Sigstore instead of failing the whole audit, and still requires every package's
registry signature; npm 10.9.9 (pacote 19.0.2) cannot. Why 11.21.3: it is the newest npm 11 release (dist-tag
`next-11` on 2026-12-20), not deprecated, and its engines (`^20.17.0 || >=22.9.0`) cover the project's `>=22.12`; npm
12 requires `^22.22.2 || ^24.15.0 || >=26.0.0`, which leaves out Node 22.12 to 22.22.1. It is pinned by version and by
the sha512 integrity of its registry tarball (`PINNED_NPM` in `scripts/lib/audit-signatures.mjs`), checked before it
is unpacked, and run with the current node from a temporary directory with its own cache. It is not in `package.json`
or the lock, nothing at render or run time uses it, and it needs no other host than registry.npmjs.org (and the
Sigstore TUF host from which npm already reads its keys). Free (Artistic-2.0). It goes when the project's npm is
11.11.0 or later or the upstream cache is fixed (DEPENDENCIES.md says how to tell).

## CI: the delivery job and the Chromium-gated tests

CI is one workflow, `.github/workflows/ci.yml`. It uses three actions, each pinned to a full commit SHA:
`actions/checkout`, `actions/setup-node` and `actions/upload-artifact`. Stage III Part VI (global stage 4) added no
action; it added two jobs and a step to this workflow, and two small workflows, `load-macos` and `load-windows`:

- **`delivery`** (manual: `workflow_dispatch` with `delivery=true`, after `integration-render`). It makes a draft of a
  testbed (never an archive) with scratch narration, packages it by catalogue version with the `github-artifact`
  transport (`src/pipeline/transports/github-artifact.ts`), verifies the package and uploads it with
  `actions/upload-artifact`, which the workflow already used for the draft still. The workflow passes the
  repository's visibility as `FAE_REPOSITORY_PRIVATE`. Every run uploads the delivery record (`delivery.json`) and the
  run's QC report. A private repository also uploads the whole package; a public one uploads the delivery record,
  `manifest.json` and the QC report, never the film, and the film is recorded BLOCKED (public repository)
  ([ADR-041](production/adr/ADR-041-delivery-transports.md)). `scripts/fetch-delivery-artifact.sh` retrieves a run's
  artifacts with `gh api`, compares each zip with the digest GitHub gives and checks what it holds
  ([production/SCENARIO_H.md](production/SCENARIO_H.md)). The job uses no secret and runs only when dispatched.
- **`unit-heavy`** runs the heavy unit tests of `tests/tiers.json` beside `static-and-unit`, which ran every file
  before and used 15 of its 20 minutes ([TESTING.md](TESTING.md), "Two unit jobs"). It has the same actions, pins and
  dependency gate, and runs no new tool.
- **`load-macos`** runs `scripts/load.mjs` on a real Mac and fails when it cannot measure a value there
  ([DEVELOPMENT.md](DEVELOPMENT.md), "Load of the machine"), then shares two tasks out with `scripts/power.mjs`, without
  administrator rights, and runs its tests with real programs. It has
  the same actions, pins and dependency gate, and installs without install scripts. macOS runners are free for a public repository only, so the job is skipped in a private one. It is a workflow of
  its own (`.github/workflows/load-macos.yml`): when GitHub is short of macOS runners it cancels the job unstarted, and
  as a job of `ci.yml` that made the whole CI run read as cancelled. It asks for a Mac of either processor (`macos-latest`,
  arm64, and `macos-26-intel`), whose runners have separate queues. It runs when a push changes one of the two, or by hand.
- **`load-windows`** (`.github/workflows/load-windows.yml`) does the same on `windows-latest`: every value of a reading, exit
  codes, priority classes, npm, two tasks of different priority, then the tests of both. Same files, actions, pins and
  dependency gate. It is apart from `load-macos`, so that a shortage of Macs does not cancel it.
- **The Chromium-gated test files** run in `integration-render`, where Chromium is installed, in four vitest runs:
  `camera-rigs`, `encode-equivalence`, `frame-seek-determinism`, `runtime-session` and `shot-render-frames` in one run
  at two workers, then `pipeline-run`, `render-stage-parity` and `continuity-runtime` each alone. Every run is made,
  and a skipped test or a failure in any of them fails the step. `static-and-unit` has no Chromium, so they skip
  there. CI has no Blender: `character-sequence-blender`, which needs both, runs in neither ([TESTING.md](TESTING.md)).

## Measured performance (4 vCPU cloud container, no GPU)

Per-frame cost and per-feature breakdown: docs/RENDERING.md.

| Profile | Per frame | 4-shot benchmark |
|---|---|---|
| final (AO + DOF + reflections) | ~3.1 s | median of ARCHIVE 001 shots |
| final without the v0.2 features | ~1.3 s | |
| preview (540×960) | ~0.3 s | |
| draft (360×640) | ~0.2–0.3 s | |

- **Parallel sessions:** 3 sessions scale near-linearly.
- **Memory per worker:** about 1.2 GB at final quality, 0.75 GB at draft (measured). The runner caps workers by
  memory.
- **A 38 s film** is ~1150 frames: estimated at 20–25 min at final quality with 3 workers (per-run timings are
  recorded in `production.json`).
- **Audio:** ~10 s procedural, plus Kokoro synthesis at ~0.2× real time after a ~6 s model load.
- **Composition:** ~1 min. **QC:** ~1–2 min (Whisper ASR included).

## Hardware requirements

| | Minimum | Recommended |
|---|---|---|
| CPU | 2 vCPU (1 render worker) | 4–8 vCPU (3–7 workers) |
| RAM | 4 GB | 8–16 GB (1.45 GB per final-quality worker + 1 GB reserve) |
| Disk | 3 GB (node_modules, Chromium, models ~620 MB, one film's intermediates ~300 MB) | 10 GB |
| GPU | not needed (SwiftShader) | any WebGL2 GPU: 20–50× faster, no code change |
| OS | Linux with ffmpeg 6.x (libass, flite) | Ubuntu 24.04 (what `scripts/setup.sh` targets) |

## System packages

Ubuntu 24.04: `apt-get install -y ffmpeg` (6.1 ships libass, flite and rubberband). `scripts/setup.sh` checks
for the required filters and fails loudly if one is missing. It also stops with an error when the runtime build
fails, so "setup complete" is printed only with `dist/runtime` built.

`setpriv` (util-linux, GPL-2.0-or-later; part of the Linux base system, nothing to install). On Linux `runBlender`
(`src/engines/cycles/blender.ts`) starts Blender through `setpriv --pdeathsig KILL`. Reason: a `kill -9` of the runner
runs no exit handler, and X19's run R2 found its Cycles Blender alive 7–10 s after one, writing a frame no record
names; the kernel's parent-death signal is the one guard such a kill cannot skip, and `setpriv` sets it without a
native addon or a change on the Blender side. It is a separate executable that executes Blender in its place, under
owner decision P6-O1 (open) with ffmpeg and Blender ([engine-evaluation/PART6_DECISIONS.md](engine-evaluation/PART6_DECISIONS.md)).
Without it Blender is started directly, as before.

## Experimental: Blender character PoC (not part of the production pipeline)

`poc/character-visual/blender/` needs Blender 4.5 LTS (GPL; the tool only — rendered output and the project's
files are not covered). It is installed by hand under `/opt/blender-4.5.17-linux-x64/` and is **not** installed by
`scripts/setup.sh`, because the production pipeline does not depend on it.

- **Cycles** runs on the CPU with no extra packages.
- **Eevee and Workbench headless** need an EGL implementation. On a machine without a GPU, the free Mesa packages
  are enough: `apt-get install -y libegl1 libegl-mesa0`, then run Blender with `EGL_PLATFORM=surfaceless`. Mesa then
  renders on the CPU through llvmpipe. "EGL_BAD_MATCH" lines in the log are harmless.
- The measured costs of each engine are in docs/character-visual/06-iteration-2.md §7.

**Blender versions used by the pipeline.** The Cycles backend and the internal Stage 2 (global stage 3) body generator
use the versions pinned per role in `config/blender.json` (`production` and `generation`: 5.0.1 since 2026-12-06; 4.5.17
remains installable), installed by `scripts/setup-blender.sh` from download.blender.org with SHA-256 checks
([BLENDER_ENVIRONMENT.md](BLENDER_ENVIRONMENT.md)). The PoC above keeps 4.5.

**MPFB (optional, comparison only).** MPFB 2.0.18 (GPL-3.0-or-later), installed by `scripts/setup-mpfb.sh` into
`~/.cache/fae/blender-extensions`, outside the repository, pinned by SHA-256. Reason: the owner approved evaluating it
as a second body provider behind the adapter on 2026-12-06. Nothing imports it unless `character generate
--provider=mpfb` is run; productions never use it
([character-system/MPFB_ADAPTER.md](character-system/MPFB_ADAPTER.md)).

Why the TS pipeline still says "no Blender" in the table above: that row compares languages for the *production*
renderer. The Blender PoC is an experimental, separately approved direction (hybrid character renders). It does not
replace the Three.js runtime.
