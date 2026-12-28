# Architecture

## Principles

1. **One spec, everything derived.** `projects/<id>/project.json` (Zod schema `ProductionSpec`, `src/core/schema.ts`)
   is the only creative input. Story, shot list, staging, camera, lighting keyframes, narration, sound cues,
   overlays and transitions all live there. Every downstream artifact is a pure function of the spec, the code
   and a seed.
2. **Frame-driven determinism.** The renderer never reads a clock: frame *n* of a shot is rendered at
   `t = n / fps`. Textures are procedural and seeded, particles are evaluated in shaders from `t`, handheld
   motion is seeded fbm noise. Rendering the same spec twice gives the same frames.
3. **Validate before spending.** `validateSpec` rejects unknown anchors, props, controls, sounds, cast members,
   bad story structure and impossible narration *before* a single frame is rendered.
4. **Everything is cached by content hash; a run can be resumed within a session.** A production run re-run in the
   same container continues from the last good shot (a Cycles shot from its last good frame). `output/` does not
   survive the container: in a new session the run renders again from the spec, and only `projects/<id>/`
   (spec, approvals, run history) carries over.
5. **Nothing is "ready" without QC and a human.** Script approval gates rendering; film approval is only possible
   after QC passed and is bound to the file hash.

## Repository layout

```
config/            series.json (narrator, naming), engines.json (`disabled`: the models integration off, ADR-048),
                   render.json (backends, Cycles profiles and device, frames) — zod-validated
projects/<id>/     project.json (the spec), script.md, concepts.md, production.json (approvals + history)
testbeds/<id>/     technical test scenes in the same spec format (not films of the series; testbeds/README.md)
src/core/          schema, timeline, style tokens, math, clock, logger, paths, config, engine contracts, run modes
                   (run-mode.ts), canonical hashing (canonical.ts), atomic-write.ts, exit-hooks.ts, scene-contract.ts,
                   framing.ts, delivery.ts (colour pipelines), production-defaults.ts, look/, generation/
                   (no engine imports)
src/lib/media/     ffmpeg wrapper (ffmpeg.ts), encode presets (encoding.ts), capabilities.ts, kept frames (frames.ts,
                   encode-frames.ts), image.ts (readRgb), colorcheck.ts (delivery colour check)
src/integrations/  models/ — local model download/cache + Whisper ASR (Kokoro, Whisper; Apache-2.0)
src/engines/       story/ render/ character/ audio/ editing/ qc/ cycles/ physics/ deformation/ motion/
                   character-detail/ — each: manifest.ts, index.ts, docs/engines/<id>.md
src/pipeline/      the production run (runner.ts, stages/, render-backends/, transports/, scheduler, records,
                   catalogue, delivery), modules behind a command or tool, and the character-system validation
                   harnesses (see "src/pipeline" below)
src/cli/           `fae` (main.ts, command.ts, commands/) and the tools (look-dev, comparison, validation, the
                   architecture map); the only area allowed to import anything
assets/fonts/      bundled fonts + licence files     assets/cache/  downloaded models (git-ignored)
scripts/           setup.sh, setup-blender.sh, setup-mpfb.sh, fetch-makehuman.sh, fetch-resources.sh,
                   fetch-delivery-artifact.sh, ci-packages.sh, verify.mjs, deps-report.mjs, audit-signatures.mjs,
                   graphify.mjs, load.mjs (load of the machine), power.mjs (its power by priority),
                   resources-report.mjs, blender-validation.mjs, character-closeups.py, physics-audit/, lib/
tests/             vitest: unit, architecture, docs, contracts; blender/ (Blender-side probes), fixtures/, helpers/
poc/               look-dev labs and Blender-side tests, not production code (poc/README.md)
.claude/skills/    one skill per production role (eight)
.github/           CI (workflows/ci.yml, load-macos.yml, load-windows.yml), Dependabot, CODEOWNERS, pull request template
docs/              this file and the rest of the documentation      output/  everything generated (git-ignored)
```

## Areas, boundaries and contracts

By area, dependencies point one way: `cli → pipeline → engines → integrations / lib → core`. That holds for the
areas, not between engines and stages: the character engine and its internal Stage 2 system (`engines/character` ⇄
`engines/character/system`) import each other, and Blender Python adds declared edges between engine folders that
TypeScript does not show. The generated map ([architecture/architecture-map.json](architecture/architecture-map.json),
`stageDependencies`) and "Dependencies between the stages" in
[architecture/FAE_ARCHITECTURE.md](architecture/FAE_ARCHITECTURE.md) list every edge.

| Area | May import |
|---|---|
| `core` | nothing outside core |
| `lib/media` | core |
| `integrations/models` | core, lib |
| `engines/<id>` | core, lib, and the engines its `manifest.ts` lists in `dependsOn` |
| `pipeline` | core, lib, every engine and integration |
| `cli` | anything |

Rules enforced by `tests/architecture.test.ts`:
- **Imports respect the table.** For engines the allowed set is read from the manifests, so a manifest cannot drift
  from the code.
- **One way in.** Another area reaches an engine only through its public entry: `index.ts`, plus
  `render/host/index.ts`, which loads the browser driver. The registry may also read `manifest.ts`.
- **One exception.** `render` ⇄ `character` may import each other's files directly. Their runtime code is a single
  browser bundle (the character rig is built inside the render runtime).
- **No runtime import cycles** between files. Type-only and dynamic imports are allowed.
- **Every engine is registered** in `src/pipeline/engines.ts` and has a doc in `docs/engines/`.
- **Tools find the checkout themselves.** No tool in `src/cli/*.ts` or `src/cli/commands/*.ts` passes a literal
  relative path into one of the repository's trees (`testbeds/`, `projects/`, `config/`, `assets/`, `docs/`,
  `scripts/`, `src/`) to `path.resolve` or to a file read or write (`readFileSync`, `existsSync`, `readdirSync`,
  `statSync`, `writeFileSync`, `appendFileSync`, `mkdirSync`, `rmSync`, `copyFileSync`, a file stream), starts a
  `path.join` or `path.resolve` with such a tree's name, or joins a path on `process.cwd()`: they use
  `src/core/paths.ts`.

**Architecture guards.** Besides `tests/architecture.test.ts`, five tests hold the architecture to the code:
- `tests/architecture-production.test.ts` — what a production reaches. From `fae` and its command modules, only the
  `manifest.ts` of an engine no production consumes is loaded (plus the one declared `import()`, `character-plan.ts` →
  the character-detail engine after its run-mode gate); every module of `src/pipeline` has a role (`run`, `command` or
  `harness`, see below), and a run module must be loaded by a value import, and only a module of types in a role
  folder (the compiler emits no code for it; transports/types.ts) may be reached through type imports alone. A
  literal dynamic `import()` counts as a value import. Every Python edge between engine folders is declared
  (`PYTHON_EDGES`).
- `tests/engine-surface.test.ts` — an engine's `contract` follows its public interface: the names its public entries
  export, compared with `tests/fixtures/engine-surface.json`.
- `tests/data-formats.test.ts` — every `fae.<area>/<n>` format id in the code has a row in
  [architecture/data-formats.json](architecture/data-formats.json), with its owner, writers and readers.
- `tests/env-registry.test.ts` — every `FAE_*` variable the code reads is registered (`ENV_VARS` in
  `src/core/config.ts`).
- `tests/architecture-map.test.ts` — the committed map
  ([architecture/architecture-map.json](architecture/architecture-map.json) and the diagram in
  [architecture/FAE_ARCHITECTURE.md](architecture/FAE_ARCHITECTURE.md)) equals what `src/cli/architecture-map.ts`
  generates now; after a structural change, regenerate both with `npx tsx src/cli/architecture-map.ts --write`. The
  reviews, weaknesses and acceptance records of the architecture are indexed in
  [architecture/README.md](architecture/README.md).

Each engine has two versions:
- `version`: its implementation version (SemVer);
- `contract`: the version of its public interface (SemVer).

Dependants declare ranges against `contract`. `src/core/engine.ts` checks them in `checkCompatibility`.
- **When the check runs:** `npm run fae -- engines` prints the result. Every production runs it in its `validate`
  stage.
- **How an engine is switched (ADR-048):** every manifest's `activation` names exactly one switch. `always`: story,
  render, character, audio, editing and qc (required). `engines-config`: the `models` integration, the only entry
  that `disabled` in `config/engines.json` switches off (then no model is downloaded; cached models are still used);
  the check refuses `disabled` for any other engine. `render-config`: `cycles`, by `config/render.json`
  `backends.cycles.enabled` or, for a session, `FAE_CYCLES=1`. `run-mode`: physics, deformation, motion and
  character-detail run only in a mode asked for with a command's `--mode` or their variable (`FAE_GARMENT_PHYSICS`,
  `FAE_DEFORMATION`, `FAE_MOTION`, `FAE_CHARACTER_DETAIL`; default `disabled`), through one resolver
  (`src/core/run-mode.ts`); no production consumes them (`production: false`). `npm run fae -- engines` prints each
  engine's switch and its state now.
- **What a run records:** each production history entry stores the version of every engine, the git commit and the
  runtime bundle hash.

Replacing or rolling back one engine is described in `docs/engines/<id>.md` and [DEVELOPMENT.md](DEVELOPMENT.md).

## Data flow

```
             ┌──────────────────────── src/engines/story (engine v2) ────────────────────────┐
topic ──▶ pickWorld + rankStructures ─▶ composeFilm ×3 (stage tables) ─▶ critique + score ─▶ project.json
                                                                       ◀── human / story-architect skill edits
                                                              │
                                                  validateSpec│ renderScript → script.md
                                                              ▼
                                             [script approval: hash(spec)]
                                                              │
        ┌──────────────────────────────── src/pipeline/runner ───────────────────────────────┐
        │ buildTimeline(spec) → shots with start, frames, transition handles                  │
        │                                                                                    │
        │ render  ─ N workers × RuntimeSession (Playwright + Chromium + dist/runtime)        │
        │           per shot: load(payload) → for f in frames: render(f) → PNG → ffmpeg x264  │
        │           cache key = hash(visual shot fields, handle, cast defs, bundle hash,     │
        │           quality, fps, seed) — narration/audio/overlays/story excluded            │
        │           cached files verified (frames, size, sha256); workers capped by memory   │
        │           after encoding: FAE.inspect → character framing samples for QC           │
        │ audio   ─ narration (TTS adapter, fit to windows) + ambience + SFX + footsteps      │
        │           + music → ducking → mastering to −14 LUFS → mix.wav + stems + cues.json   │
        │ captions─ narration timings → caption chunks + overlays → film.ass + layout.json    │
        │ compose ─ concat / xfade graph + subtitles → delivery encode → final MP4 (+ .srt)   │
        │ qc      ─ up to 24 film checks (src/engines/qc; 23 without ASR) + render-backends, │
        │           character-contract, continuity, shot-qc and shot-logs: 29 for a Three.js │
        │           film (+2–3 Cycles checks when Cycles drew a shot, +1 character-detail-   │
        │           plan in validation mode) → report.json/.md + contact sheet, thumbnail,   │
        │           waveform                                                                 │
        │           technical PASS/WARN/FAIL ≠ production readiness (blocked/ready-for-review) │
        └────────────────────────────────────────────────────────────────────────────────────┘
                                                              │
                                             [film approval: sha256(mp4), only if QC ≠ fail]
```

## Modules

### `src/core`
- `schema.ts` — the production spec. Key types: `ShotSpec` (beat, duration, environment, props, characters,
  camera, lighting, tracks, narration, audio, overlays, transitionOut).
- `timeline.ts` — the **handles model**: a non-cut transition of *d* seconds is rendered as *d* extra seconds at
  the tail of the outgoing shot, and xfade starts at the editorial cut point. Film length is exactly the sum of
  shot durations, so audio and captions never need to know about transitions.
- `style.ts` — the Visual Bible as data: palette, grade, typography, safe area, lens grammar, pacing, mix levels.
  Code reads these values; nobody hard-codes a colour or a loudness target elsewhere.
- `math.ts` — easing, keyframe sampling, seeded PRNG, value noise, quaternion product.
- `logger.ts` — console + JSONL per run (`output/<id>/logs/<runId>.jsonl`); QC scans these files.
- `config.ts` — loads and validates `config/*.json`; lists the `FAE_*` environment variables.
- `engine.ts` — `EngineManifest` (with its `activation`), SemVer ranges, `checkCompatibility`.
- `run-mode.ts` — the one run-mode resolver of the validation-only engines (`resolveRunMode`; ADR-048, Part VI X7):
  each engine's `modes.ts` defines its modes and calls it before any work.
- `canonical.ts` — the canonical JSON encodings and content hashes every stored hash depends on (ADR-049, Part VI X8;
  golden vectors in `tests/canonical.test.ts`).
- `atomic-write.ts` — atomic file writes (a temporary `.<name>.<tag>.fae-tmp` beside the target, then a rename).
- `exit-hooks.ts` — synchronous exit hooks, run before a signal handler ends the process, given the reason it ends (a
  frame manifest's last records, the render jobs' end in the run journal).
- `production-defaults.ts` — the new-production defaults profile `new-production@1.2.0` (options A–H, each
  versioned, written into the spec by `fae new`; refused for ARCHIVE 001–003) and its validator issues
  (internal Stage 1 decisions D1 and D3, global stage 1; G is the bloom input clamp, H the film's embedded `fae_*`
  metadata, ADR-042).
- `look/bloom-clamp.ts` — the versioned bloom input clamp `glint-clamp@1.0.0` (opt-in, Three.js only, decision D3).

### `src/engines/render`
- `library/catalog.ts` — the **contract between story and renderer**: environments (anchors such as `console`,
  `platform`, `door`; animatable controls such as `lab.power`, `lab.alarm`; lighting presets), props and their
  controls, post controls. Shared by the validator (Node) and the runtime (browser).
- `library/floors.ts` — the floor table of every set: levels, open ground, what stands on it, and `objectsIn`, what stands on the floor
  of a set in one shot. `library/stairs.ts` and `library/terrain.ts` are the steps and the dunes that are drawn from the same numbers.
- `runtime/` — browser code bundled by Vite. `main.ts` exposes `window.FAE.load(payload)` and
  `window.FAE.render(frame)`. Per frame: evaluate the **control bus** (every keyframe track `scope.control`
  resolved against preset defaults) → run updaters (lights, screens, particles, characters, props) → camera rig
  → post (bloom, ACES, ArchiveGrade: split-tone, vignette, grain, chromatic aberration, flash/glitch/fade).
  - `FAE.inspect(frame)` returns, for each character, whether head/chest/feet are in frame, the projected
    height and whether the head is occluded (ray test). The host calls it only after a shot is encoded.
  - `environments/*.ts`: eight kit-bashed sets (lab, station exterior, biotech lab, control centre, service
    corridor, observatory, research platform, array exterior) from reusable builders in `kit/`
    (`geometry.ts`, `materials.ts` procedural PBR surfaces, `screens.ts` animated CRT canvases,
    `atmosphere.ts` dust/snow/volumetric cones).
  - `props.ts` — prop builders (`unit7` device, teleprinter note, chair, case, lamp, flashlight).
  - `camera.ts` — rigs: static, dolly, orbit, track (follows a character with lag), crane, POV; handheld
    noise and shake from `post.shake`.
- `host/` — Node side: `runtime-build.ts` (Vite build, rebuilt when the source hash changes; returns the hash of
  the *built* bundle, which is the render cache key), `render-shot.ts` (`RuntimeSession`:
  one Chromium page reused across shots; `renderShotFrames` writes a shot's kept frames, the default at every tier, and
  `renderShot` pipes them into ffmpeg for `--frames none`), `stills.ts` (look-dev).

### `src/engines/character`
- `characters.ts` — the character library (proportions, colours, wardrobe, gait). Characters are referenced by
  id from the cast; changing a definition invalidates exactly the shots they appear in.
- `gait/` — locomotion 2.0.0 (ADR-050): the pure contact-space plan of one character in one shot (`planCharacter`,
  `sampleAt`, `contactSchedule`, `footstepEvents`, `speedBand`). It imports only itself, `core/math.ts` and the body
  geometry (`tests/gait-purity.test.ts`). `params.ts` holds the gait parameters the motion engine shares, `run.ts` the
  run, `flight.ts` the steps, `ground.ts` open ground, `sitting.ts` plans the sits, `acting.ts` what the feet do for a recoil, a kneel
  or a crouch.
- `locomotion-shot.ts` — `planShot` resolves a spec into the plan's input in Node (floor, targets, body, acting, shot
  length) and plans every character. Consumers and limits: [FOOT_CONTACT.md](FOOT_CONTACT.md).
- `body-geometry.ts` — the leg and foot geometry of a drawn body, without three. `measurements.ts` loads the measured
  bodies (`measurements.json`); `src/pipeline/reference-measurements.ts` re-exports it.
- `contact-metrics.ts` — the foot-contact metrics and the owner's limits (`FOOT_CONTACT_LIMITS`), used by motion QC and
  production QC.
- `runtime/character.ts` — procedural rig (joint hierarchy, lathe/tube body parts), clips (idle, walk, type,
  reach, recoil, stare, crouch-inspect), 0.4 s cross-fades, look-at layer, held props (flashlight with light).
- `system/` — internal Stage 2 (global stage 3) universal character system (spec, proportions, building blocks,
  fingerprints, props, gate), renderer-independent. `system/generation.ts` turns a spec into a body request and judges
  the built body (C1, C4, C10); `generation/blender/body_gen.py` builds it in Blender (role `generation`; `mpfb_gen.py`
  is the comparison provider). `cast.ts` resolves a cast member with `body` to the library definition plus its generated
  body (`castCharacter`), the one entry point the Cycles contract, the cache keys and the identity models use.
  See [character-system/README.md](character-system/README.md).

### `src/engines/physics`
Stage III Part I (global stage 4), opt-in: no production stage calls it. SI world specs simulated at a fixed step
through a solver adapter (Rapier deterministic-compat), with input fingerprints, checkpoints, a cache in
`output/_physics/`, physical materials mapped from the visual presets, the physical QC P01–P15, benchmarks A–F and
character proxies and ragdolls read from generated bodies. See [physics/README.md](physics/README.md).

Stage III Part II (engine 0.2.0) adds garment–body contact, still opt-in. The garment engine is `disabled` by default
and production use is refused ([physics/FEATURE_FLAGS.md](physics/FEATURE_FLAGS.md)):

- `garment/` — the garment engine. `contracts.ts` (body collision, garment, layer relation, equipment attachment, foot
  contact, contact diagnostic, modes), `mesh.ts` and `body-surface.ts` (BVH and the posed skin with signed distance),
  `regions.ts` (18 anatomical regions), `materials.ts` (eight fabric presets), `layers.ts` (layer order),
  `fit.ts` (the quasi-static garment fit), `dressed.ts` and `dressed-solve.ts` (dressed exports, one pose solved),
  `measure.ts` (the internal Stage 2 C5 measurement, same definition), `equipment.ts` and `surface-part.ts` (worn
  parts), `render-binding.ts` (render mesh bound to the simulation mesh), `modes.ts` (run modes), `fingerprint.ts`,
  `run.ts` (a garment run and its result store under `output/_physics/garment/`), `qc.ts` (G01–G13), `convert.ts`
  (the only place that knows a renderer's axes), `bench.ts`, `diagnostics.ts` (before/after pictures) and
  `synthetic.ts` (a synthetic dressed character for tests).
- `foot-contact.ts` — foot states and time-windowed ground anchors on a world spec; `foot-run.ts` — original against
  anchored runs and the foot checks F01–F03.
- `blender/export_dressed.py` — exports a dressed character in its reference poses (Blender, read-only on the
  character; `npm run physics -- dressed`).

Data flow: dressed export (`fae.physics.dressed-poses/1`) → `runDressed()` → one result per pose
(`fae.physics.garment-result/1`, rig space) → `toRenderer()`. No renderer consumes the result yet (Part VI). The
garment engine is run only by command-line tools: its own CLI (`src/cli/physics.ts`) and, for the Stage III Part III
regression gate only, the deformation CLI (`src/cli/deformation.ts`, one call, validation mode). In the production
folders only the engine registry
(`src/pipeline/engines.ts`) imports anything of the physics engine, and only its manifest
(`tests/physics-garment-pipeline.test.ts`, "no production code reaches the garment engine").
See [physics/BODY_GARMENT_COLLISION.md](physics/BODY_GARMENT_COLLISION.md).

### `src/engines/deformation`
Stage III Parts III–VI, opt-in: no production stage calls it, its run modes default to `disabled`, and production use is
refused ([deformation/FEATURE_FLAGS.md](deformation/FEATURE_FLAGS.md)). Production skinning is unchanged.

- `skinning.ts` (LBS, DQS in two phases: stretch, then rigid motion; hybrid), `math.ts`, `fk.ts` (forward
  kinematics in Blender's convention), `topology.ts`, `tri-intersect.ts` (exact triangle–triangle test).
- `rig-export.ts` reads rig exports written by `blender/rig_tool.py export` (Blender, read-only on the character);
  `rig_tool.py measure` measures engine positions with the generator's unchanged C10 function.
- `c10-mirror.ts` — the C10 measures in TypeScript, for iteration; Blender stays the authority.
- `correctives/` — `tension-relax2.ts` (2.0.0), `joint-volume.ts` (1.1.0) and `contact2.ts` (2.1.0): the default stack
  since engine 0.6.0 (`DEFAULT_CORRECTIVES`, ADR-051); `tension-relax.ts` and `contact.ts` (1.0.0, selectable),
  `contact3.ts`, `contact4.ts` and `tension-relax3.ts` (experimental, by version only), `pose-space.ts` (with `rbf.ts`);
  versioned, with diagnostics.
- `temporal-blend.ts` (`trackDeformer`) and `near-motion.ts` — a body along a track: the correction changes from frame to
  frame only within a budget of the motion of the skin near each vertex (ADR-052; the arithmetic is
  `src/core/path-envelope.ts`).
- `support.ts` — rig hierarchy, MakeHuman bone names and the measured body range; a corrective that cannot run on a
  body is refused (`assertSupported` in `deform.ts`).
- `deform.ts` (one pose through skinning and the corrective stack), `run.ts` (runs and the result store under
  `output/_deformation/`), `fingerprint.ts`, `contracts.ts`, `modes.ts`, `experiments.ts` (benchmarks for the CLI).

Data flow: rig export (`fae.deformation.rig-export/1`) → `deformPose()` per pose → `fae.deformation.output/1`
(rig space, the export's vertex order). No renderer consumes it yet (Part VI). In TypeScript the engine depends on no
other engine (`dependsOn: {}`); its Blender script does: `blender/rig_tool.py` imports the body generator's `body_gen`
(the C10 measurement) and the Cycles adapter's `identity_asset` (the P0 helpers), two edges declared in `PYTHON_EDGES`
(`tests/architecture-production.test.ts`). Only `src/cli/deformation.ts` runs it. That CLI also imports the physics
engine's `readDressed` and `runDressed`, for the Part II regression gate only (`tests/deformation-engine.test.ts`, "no
production code reaches the deformation engine, and it reaches no other engine": a TypeScript rule). See
[deformation/README.md](deformation/README.md).

### `src/engines/motion`
Stage III Part IV, validation only: no production stage calls it, its run modes default to `disabled`,
`production-opt-in` is refused while `PRODUCTION_STAGES_USE_MOTION` is false, and every mode but `disabled` is refused
for ARCHIVE 001–003. It never writes a character's files.

- `skeleton.ts` (rig identity through an explicit joint mapping, hierarchy and proportion checks), `anatomy.ts` (joint
  frames and limits), `ik.ts`, `stance.ts`, `balance.ts`, `blend.ts`, `retarget.ts`, `locomotion.ts` (planted feet).
- `objects.ts`, `grasp.ts` (the grasp lifecycle over the character engine's grasp solver), `interaction.ts`
  (primitives), `track.ts` (`fae.motion.track/1`, four contact kinds kept distinct), `qc.ts` and `recovery.ts`.
- `scenario.ts` (the reference cup interaction), `fingerprint.ts` (`cupScenarioKey`, `trackHash`),
  `blender/track_frames.py` (Workbench contact sheets for visual diagnostics).

It imports the character and physics engines through their `index.ts`; only `src/cli/motion.ts` runs it
(`npm run motion`). See [motion/README.md](motion/README.md) and [engines/motion.md](engines/motion.md).

### `src/engines/character-detail`
Stage III Part V, validation only: appearance detail decided per component from coverage and visibility (helmet and
visor states, hood, gloves, boots, garments), a render/simulation dependency graph, a per-shot LOD schedule and
content-keyed caches, facial regions and landmarks, face/jaw/eye/scalp/hair rig contracts, eye and oral checks, a hair
system with approximate dynamics, and identity checks. Run modes default to `disabled`; `production-opt-in` is refused
while `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` is false and every mode but `disabled` is refused for ARCHIVE 001–003.
It reads head geometry exported by `blender/head_export.py` and bone frames from motion tracks; it never consumes
corrected body positions from the deformation engine and imports no renderer (`tests/character-detail-boundary.test.ts`).
See [character-detail/README.md](character-detail/README.md) and [engines/character-detail.md](engines/character-detail.md).

### `src/engines/audio`
DSP primitives → procedural SFX library (`sfx.ts`) → music cue generator (`music.ts`) → narration (`narration.ts`,
TTS adapters in `tts/`) → `mixer.ts` (placement, auto footsteps, ducking, iterative loudness normalisation,
true-peak limiting, cue sheet). See [docs/AUDIO.md](AUDIO.md).

### `src/engines/editing`
- `text.ts` — opentype.js measurement with libass's em-size convention, so wrapping decisions match the render.
- `subtitles.ts` — caption chunking (≤ 2 lines, phrase-aware), overlays (archive header, timestamp, location
  card, file stamp, end card) as ASS events + layout boxes for QC.
- `compose.ts` — filtergraph builder (concat for cuts, xfade for dissolves/dips, subtitles) and delivery encode.

### `src/engines/qc`
`checks.ts` runs the following checks, and `report.ts` writes JSON + Markdown + previews.

- **Files and stream:** shots rendered; format (H.264 yuv420p at the spec's size and frame rate, square pixels;
  AAC 48 kHz stereo); duration; full decode with frame count; A/V container sync; faststart (moov before mdat);
  colour tags as the declared colour pipeline; metadata tags as declared; and, when the run resolved its render
  configuration (every production run does), its downgrades (`downgrades`, ADR-042).
- **Picture:**
  - black and uniform frames, minus intentional flash/fade windows;
  - per-shot exposure (decoded luma samples; thresholds `imageQc` in style.ts);
  - scene integrity (runtime diagnostics);
  - character framing (runtime projection + head occlusion ray test, recorded at render time);
  - `frames-deterministic`, only when a selected-frame re-render drew a frame differently from its record: a warning that
    names the shot and its frames (not counted below: a film without such a frame has no such line).
- **Sound:**
  - loudness;
  - structural sync (cue sheet vs. timeline);
  - **measured** sync at the climax (luma onset vs. audio onset);
  - dead air;
  - narration provenance (voice tier);
  - ASR intelligibility (local Whisper) and, when it ran, narration line structure (missing, truncated,
    duplicated or misassigned lines).
- **Text and logs:** captions and graphics inside the safe area, captions not overlapping; captions in sync with
  the narration; log errors.
- **Story:** the story critique.

That is 24 checks on a film a production run made, 23 when speech recognition did not complete (no spoken
narration, no speech model while offline, or a recognition error); a stage run on its own, without a resolved render
configuration, has no `downgrades`. The QC stage (`src/pipeline/stages/qc.ts`) adds:
- `render-backends` (which backend drew each shot; `backendChecks` in `src/pipeline/backends.ts`, which still decides
  the backend per shot), then each backend's own checks from the registry (`src/pipeline/render-backends/`): for
  shots Cycles drew, `cycles-identity`, `cycles-adapter` and, when a fingertip error was measured, `cycles-contact`
  (`render-backends/cycles.ts`);
- `foot-contact` (`src/engines/qc/foot-contact-check.ts`): the feet of every shot with characters, from the measurement
  the backend recorded; over a limit or not measured is a blocking fail ([FOOT_CONTACT.md](FOOT_CONTACT.md));
- the character checks of `src/pipeline/character-qc.ts`: `character-contract` and `continuity`, and
  `character-detail-plan` only with `FAE_CHARACTER_DETAIL=validation`;
- `shot-qc` (`src/pipeline/shot-qc.ts`) and `shot-logs` (no runtime errors while rendering shots).

So a Three.js film made by a production run gets 30 checks (29 without speech recognition), plus 2–3 when Cycles
drew a shot.

The pure analysis (luma statistics, exposure verdicts, framing issues, dead air) lives in `analysis.ts` and is
unit-tested. Visual QC (Part VI X6, [production/VISUAL_QC.md](production/VISUAL_QC.md)): `coverage.ts` maps every
frame-level and temporal failure the brief lists to its detectors (`tests/visual-qc-coverage.test.ts`);
`camera-continuity.ts` (`cameraContinuity`: a camera that jumps inside a shot) and `alpha.ts` (`alphaStats`:
unexpected transparency in kept frames) are pure and report-only.

**Readiness rule.** A film is blocked from production readiness by any FAIL or by a WARN marked
`blocksProduction`:
- scratch or placeholder narration;
- unverified narration;
- a close or reaction shot without a visible face;
- dead air.

Approval is always a separate, human step.

### `src/pipeline`
Every module of the folder has one role (`tests/architecture-production.test.ts`, "Pipeline roles"):
- **the production run** (`run`): what a production (`fae` and its command modules) loads: every module of
  `stages/`, `render-backends/` and `transports/`, and the top-level modules the test's `RUN` list names (the main
  ones are described below);
- **behind a command or tool** (`command`): `renderer-comparison.ts` (loaded by the tools `renderer-compare.ts`,
  `bench-render.ts` and `parity.ts` of `src/cli`) and `visual-evidence.ts` (by `src/cli/visual-evidence.ts`); see
  "Behind a command or tool";
- **character-system validation harnesses** (`harness`): internal Stage 2 runners no production loads (see
  "Validation harnesses").

A run goes through the stages of `STAGES` (`run-context.ts`) in this order: validate → script-approval → preflight →
bodies → runtime → framing → render → audio → captions → compose → qc → register → film-approval. `bodies` is a stage of
the runs whose cast has a generated body: it makes and measures the bodies before anything is drawn, and when a foot was
measured in it, `validate` and `preflight` run again on that foot.

**The production run**
- `production.ts` — `production.json` (committed): approvals bound to hashes and the full run history. Each history
  entry records its `runner`, the owner of the run lock (pid, thread, token, `since`, and on Linux the PID namespace
  and process start time). The repository is public, so the host is recorded as `recordedHost` gives it: `host-` and
  16 hex digits of a salted SHA-256 of the host name. The salt is random and kept in `output/.host-salt` (never
  committed), so this container can match its own entries and nobody can read a machine name from the record.
  `markInterruptedRuns` marks a `running` entry `interrupted` once its run has certainly ended: on this host and PID
  namespace, its pid is gone or reused; anywhere else, it no longer holds the run lock. A run is this host's when its
  record carries this output directory's host id, or, on Linux, this machine's kernel boot id and this PID namespace:
  a run started with another `FAE_OUTPUT_DIR` hashes the host with that directory's salt and holds its run lock
  there, and is still checked by its pid. Without that (a salt lost with `output/` and a boot since, or a machine
  with no kernel boot id), it reads as another host's. A run lock that is there but cannot be read (a read error,
  another format) may still be that run's, so such an entry stays `running` as long as the next run would wait for
  that lock; an empty or cut-short one unchanged for 30 s, which the next run takes over, counts as no lock. An entry
  without `runner` (from before run locks) is never marked. Writes of `production.json` and of the catalogue go
  through one writer, `updateRecords` (`updateRecordsSync` on the signal path; ADR-044): it takes the record lock
  `.fae-record-lock-<uid>` in the production's own directory (`recordLockDir`, git-ignored), re-reads both files,
  applies a synchronous change and writes them atomically. The lock no longer lives under the temporary directory.
  `fae retitle --rename` (`identity.ts`) moves and rewrites the record under the run lock and the record lock, and
  refuses a production with catalogue versions or a run in progress.
- `runner.ts`:
  - stages, with per-stage status in `output/<id>/state.json`;
  - N parallel render workers (longest shot first), each shot a job of the scheduler (`scheduler.ts`, ADR-036): up to
    3 attempts per Three.js shot and 2 per Cycles shot, never on a browser that has failed. A job starts only once it
    holds every slot it needs (a browser slot, and the Blender slot for a Cycles shot). Once the render stops (another
    shot has failed for good, or the run was aborted), no shot or retry that has not started starts: no browser is
    opened for it and nothing runs in the Blender slot, a failed attempt is not tried again, and neither fails its
    shot. After an abort, the job's signal ends the attempts already running: one whose browser opens after the abort
    renders nothing, a Three.js render stops at its next frame, a Cycles shot still building its scene contract
    starts no Blender, and a Blender render already running is stopped (SIGTERM, then SIGKILL after 3 s; Part VI
    X1): the frames it finished are kept and the attempt ends with the abort. After another
    shot failed for good, the attempts already running finish (failure policy `drain`), including one whose browser
    is still opening and a Cycles shot that then starts Blender; one that fails is not tried again;
  - audio, captions and compose retried once;
  - a run log per run, plus `output/<id>/timing.json`;
  - one run per project at a time: a run holds the run lock `output/<id>/.run.lock` (`src/pipeline/dir-lock.ts`)
    for its whole length. While another live run holds it, a new run fails at once with "another run of this
    project is in progress", naming the holder's pid, host and start time, and writes no history entry. A lock
    whose holder has certainly ended (this host and PID namespace, pid gone or reused, or the same host after a
    kernel boot since: the lock records the holder's `bootId`) is taken over. The lock also records the holder's
    `role`: `queue` when the queue runner (`fae queue run`) holds it, else `cli` (a run started by a `fae` command,
    or a command that takes the lock itself: `deliver`, `clean`, `approve`, `retire`, `catalogue`);
  - run status in the history: `running` (with the process that runs it), then `succeeded`, `failed` or
    `awaiting-approval`; `stopped` when it ended early on request (`--stop-after validate` or `render`, and
    `fae render`); `interrupted` when SIGINT or SIGTERM ended it (recorded with `finishedAt` before the process
    exits with 130 or 143; any other exit during the run is recorded the same way), or when the next run finds its
    process gone (`error` says so, no `finishedAt`). `fae status` reports such an entry as `interrupted` without
    writing it, and an entry from before run locks as `running?`.
- `cache.ts`:
  - `visualShotKey`: what changes pixels;
  - `verifyShotFile`: integrity of cached intermediates;
  - `planWorkers` + `availableMemoryMB`: CPU and cgroup-aware memory cap, with the per-worker footprint
    measured per quality (`WORKER_MEMORY_MB`);
  - `engineVersion`: package, git commit, runtime bundle hash, Node and every engine version, recorded in each
    history entry;
  - `withRetries`.
- `queue.ts` — file queue (`output/queue.json`); orphaned jobs (a dead runner) are re-queued. A job records the runner
  that claimed it as a lock records its owner, and a runner of this host is judged as a lock holder is (another kernel
  boot, its pid gone, or its pid now a process started at another time); a job claimed by an older version or by a
  runner of another host is judged by its pid alone. Every add, claim and
  complete reads, changes and writes `queue.json` while holding the directory lock of `output/`
  (`output/.run.lock`, `withDirLock`; a few milliseconds, polled every 20 ms, at most 60 s), so processes that change
  the queue at once never lose a job or claim one twice. Job ids are `job-<time base 36>-<8 random hex>`, unique in
  the queue.
- `engines.ts` — the registry of manifests (`ENGINES`), the `disabled` list of `config/engines.json`, the
  compatibility assertion and the activation table `fae engines` prints (`activationReport`, ADR-048).
- `shot-qc.ts` — shot QC as a production check: hard failures block readiness, declared intentional effects are
  listed (decisions D2, D6; [SHOT_QC.md](SHOT_QC.md)).
- `body-generation.ts` — runs the body generator in Blender, caches by request hash, generator and Blender
  version, the provider's script and the Python modules it imports (`source.key` beside `result.json`,
  `generatorSourceKey`) and the MakeHuman files and add-on version a body is built from (`assets.key`,
  `bodyAssetsKey`), checks `--repeat` determinism, and writes `report.json` with the C1, C4 and C10 verdicts.
- `generated-bodies.ts` — in the stage `bodies` and before the identity models: generates each cast member's body that
  is missing or was made from something else (the reuse rule of `body-generation.ts`), measures its legs and feet for the locomotion plan and refuses one that fails C1 or C4 ([character-system/GENERATED_BODIES_IN_PRODUCTION.md](character-system/GENERATED_BODIES_IN_PRODUCTION.md)).
- `run-context.ts` — the run's contracts: `STAGES`, its options, its result and the `RunContext` every stage module
  works on (each stage reads what earlier stages left there and adds its own: `characters` from the render stage,
  `continuity` from QC).
- `stages/` — one module per stage group (ADR-044): `prepare.ts` (validate, script approval, runtime, framing),
  `bodies.ts` (generated bodies made and measured before anything is drawn),
  `preflight.ts`, `render.ts`, `audio.ts` (soundtrack and captions), `compose.ts` (encode and `validateVideo`),
  `qc.ts` and `register.ts`; `runner.ts` runs them in order. The render stage plans one job per shot
  (`jobs.ts`), runs them on the scheduler and writes `runs/<runId>/characters.json` (the character preparation).
- `shot-render.ts` — one shot rendered once by the backend its plan names, then verified (frame count, size) and
  described as a `ShotState`; retries, sessions and the order of shots are the render stage's.
- `render-backends/` — the render-backend interface (`types.ts`) and registry (`index.ts`) with `threejs.ts` (the
  default and the fallback) and `cycles.ts` (Part VI X16, ADR-046). The render stage, the job planner, the shot
  renderer and the backend QC checks find a backend there by name; `backends.ts` still decides the backend per shot.
- `state.ts` — `output/<id>/state.json`: which shots are rendered at which quality, under which key, and each
  stage's last status (never committed).
- `journal.ts` — the run journal `output/<id>/runs/<runId>/` (progress, events, preflight report, resolved
  configuration) and the render report `render-report.json` (`fae.render-report/1`, ADR-043). Evidence, never
  authority: reuse is decided from content keys and verified files.
- `lifecycle.ts` and `evidence.ts` — the run state machine (ADR-035): a status changes only through `transitionRun`,
  and a run ends `succeeded` or `awaiting-approval` only with the QC verdict, the film's validation and its catalogue
  registration as evidence.
- `run-signals.ts` — records a run that SIGINT, SIGTERM or another exit ends early as `cancelled` (after
  `fae cancel`) or `interrupted`; it loads only node built-ins and the core exit hooks.
- `jobs.ts` and `scheduler.ts` — the job model and the in-process scheduler (ADR-036): a job starts when its
  dependencies are done and a unit of every slot it names is free (browser sessions, one Blender, ffmpeg), the
  memory it needs fits beside the reserve, and (WP8 admission, ADR-043; when the render stage gives a disk check)
  the bytes it will write fit on the disk beside the reserve and what the jobs in flight still have to write.
- `resources.ts` — disk and memory resources (ADR-043): `diskPlan` and `diskCheck` (what a run will write, each figure
  measured, from a benchmark or a bound), the resident-memory sampler and the kept-frame inspector a resume uses.
- `clean.ts` — cleanup under `output/<id>/` (ADR-043): temporary files of ended writers are swept at the start of
  every run; `fae clean` (`src/cli/commands/clean.ts`) removes on request kept frames, stale shot files, old unpinned
  versions and confirmed outbox staging (categories `temp`, `frames`, `shots`, `versions`, `outbox`).
- `catalogue.ts`, `derive.ts` and `stages/register.ts` — the output catalogue (ADR-040): every film a run registers
  becomes an immutable version `output/<id>/outputs/v<NNNN>-<quality>/` with its preview and poster (`derive.ts`,
  each validated), its QC and run evidence and a manifest; the entries live in `projects/<id>/catalogue.json`
  (`fae.catalogue/1`), or `output/<id>/catalogue.local.json` for the protected productions, whose approved finals are
  committed as well. `fae catalogue`
  (`src/cli/commands/catalogue.ts`) lists, shows, verifies and records receipts and confirmations.
- `render-config.ts` — the run's render configuration (`render-config@1.0.0`, ADR-042, WP9): every setting that
  decides what a run makes, resolved once with its source and written to `runs/<runId>/render-config.json`; its
  downgrades (what the run used that is not what was asked for) feed the `downgrades` QC check and the version record.
- `deliver.ts` and `transports/` — delivery (ADR-041, WP10): `deliverVersion` builds a checksummed package
  `output/<id>/delivery/v<NNNN>-<time>-<6 hex>/` from a catalogue version under the run lock, and a transport stages
  it (`local`, `outbox` for an agent session's own tools, `github-artifact` for the CI delivery job, whose artifacts
  `scripts/fetch-delivery-artifact.sh` retrieves and checks). Only the person who played the film confirms it.
- `production-plan.ts` — the production plan (Part VI X5, ADR-047): scenes derived from the shots that share an
  environment, sequences, and for every shot each item it defines with its value and source; `npx tsx
  src/cli/production-plan.ts <id>` prints it.
- `character-production.ts` — unified character preparation (Part VI X2, ADR-045): every cast member resolved into
  the character production contract (`fae.character.production/1`, `src/engines/character/production-contract.ts`);
  `inspectCharacters` only reads; `prepareCharacters` (one call in the render stage) refuses what the validator and
  the rig check refuse, then generates missing bodies and prepares the identity models with the existing functions.
  It also refuses a cinematic body whose foot was not measured on its current build. A cast with a generated body has
  one more call, in the stage `bodies`.
- `character-plan.ts` — the visibility, level-of-detail and dependency plan of a production's characters (Part VI
  X13), computed by the character-detail engine only with `FAE_CHARACTER_DETAIL=validation` (the one declared
  `import()`); a validation record, never handed to a renderer.
- `continuity.ts` — continuity across shots (Part VI X12, [production/CONTINUITY.md](production/CONTINUITY.md)):
  per shot the value of every attribute a cut has to carry, checked as invariants or listed as changes; `npx tsx
  src/cli/continuity.ts <id>` prints it.
- `character-qc.ts` — the character checks of a run's QC (Part VI X17): `character-contract` from
  `runs/<runId>/characters.json`, `continuity`, and `character-detail-plan` in validation mode.
- `makehuman.ts` — where the MakeHuman assets are (`FAE_MAKEHUMAN_DIR`, else `assets/cache/makehuman`), a module of
  its own so that preflight and the character preparation do not load the appearance runner (Part VI X18).

**Output directory.** `output/<id>/` holds `state.json`, `logs/`, `shots/`, `audio/`, `edit/`, `qc/`, `final/`,
`runs/<runId>/` (journals), `frames/` (kept Three.js frames), `outputs/` (catalogue versions), `outbox/` (staging),
`delivery/` (packages), `catalogue.local.json` for the protected productions and `.origin` (the projects tree it
belongs to). `history/` (`draft-history.ts`) is legacy: new runs no longer write it, and only `fae status` reads it.

**Behind a command or tool** (role `command`; a production may load such a module or not)
- `renderer-comparison.ts` — the renderer comparison suite (Part VI X3,
  [production/RENDERER_COMPARISON.md](production/RENDERER_COMPARISON.md)): which visual properties the two backends
  must keep consistent, and one summary over the reports of the existing comparison tools;
  `src/cli/renderer-compare.ts` runs it, and `bench-render.ts` and `parity.ts` use it too.
- `visual-evidence.ts` — the visual evidence register (Part VI X6, `fae.visual-evidence/1`,
  [production/VISUAL_QC.md](production/VISUAL_QC.md)): which images a person or an agent looked at and what they
  saw; `src/cli/visual-evidence.ts` checks a register.

**Validation harnesses** (role `harness`; no production loads them)
- `appearance.ts`, `appearance-compare.ts`, `exchange.ts`, `grasp-render.ts`, `character-e2e.ts`,
  `storyboard-test.ts`, `visual-benchmark.ts` and `visual-quality.ts`: the internal Stage 2 (global stage 3)
  character-system runners, run by `src/cli/character.ts`;
- `reference-library.ts` (the master reference library, `src/cli/reference-library.ts`) and `bench-meta.ts`
  (reproducibility metadata of the bench, parity and reference tools).

### `src/cli`
- `main.ts` — `fae`: a few commands inline (`engines`, `new`, `validate`, `estimate`, `models`, …) and the command
  modules of `commands/` (`produce`, `render`, `resume`, `cancel`, `status`, `queue`, `preflight`, `approve`,
  `catalogue`, `deliver`, `clean`, `frames`, `retire`), which `command.ts` discovers, dispatches by name and lists in
  the help text.
- Tools run with `npx tsx src/cli/<tool>.ts`: look-dev (`lookdev.ts`, `lookdev-story.ts`, `lookdev-cycles.ts`, …),
  comparison and validation (`parity.ts`, `renderer-compare.ts`, `shot-qc.ts`, `visual-evidence.ts`,
  `character-sequence.ts`: the production-path character sequence probe of Part VI X10, which runs
  `tests/blender/character_sequence_probe.py`), the production plan and continuity (`production-plan.ts`,
  `continuity.ts`), the engines' own CLIs (`physics.ts`, `deformation.ts`, `motion.ts`, `detail.ts`) and
  `architecture-map.ts` (the architecture map, Part VI X20: `--write` regenerates it, `--check` compares).

## Extending

- **New engine**: a directory under `src/engines/` with `manifest.ts`, `index.ts` and `docs/engines/<id>.md`,
  registered in `src/pipeline/engines.ts`. The architecture test lists whatever is missing.
- **New render backend**: one module of `src/pipeline/render-backends/` and one entry in its registry (`index.ts`);
  ADR-046 lists the rest (the name in the closed enums of the spec and the configuration, its configuration block,
  its frame-library row).
- **New deformation corrective**: an entry in `CORRECTIVES` (`src/engines/deformation/deform.ts`) with id, version,
  defaults and `run`; bump the version on any change ([deformation/CORRECTIVES.md](deformation/CORRECTIVES.md)).
- **New set**: add an environment to `catalog.ts` (anchors, controls, presets), a builder in
  `runtime/environments/`, register it in `runtime/main.ts`. Validator and docs pick it up automatically.
- **New prop**: catalog entry + builder in `props.ts`.
- **New character**: entry in `src/engines/character/characters.ts`.
- **New sound / music cue**: generator in `src/engines/audio/sfx-v2.ts` / `src/engines/audio/music.ts`.
- **New narrative structure**: slots (role, intent, location, tension, duration, line templates) in
  `src/engines/story/structures.ts`. The composer stages it in every world.
- **New story world / set staging**: a `World` and, for a new set, a `Stage` table in `src/engines/story/worlds.ts`:
  - entrance path, console, key object, reaction spot, document surface;
  - tension presets and per-intent exposure.

  Tests check that every stage only addresses anchors, controls and presets the catalog defines. Look-dev it with
  `src/cli/lookdev-story.ts`.
- **Clock and dates on sets**: pass them as environment params (`clock`, `originYear`) from the world
  templates, so screens agree with the narration.
- **New TTS provider**: implement `TtsProvider` (`src/engines/audio/tts/types.ts`) and register it in
  `src/engines/audio/tts/provider.ts`. Paid providers must stay opt-in: a provider implemented later, after the
  user approves it and its cost, must require `FAE_TTS_APPROVED=1` and a key in the environment (never in git).
  Today every external provider is a stub that always refuses, and no code reads `FAE_TTS_APPROVED`.

## Why not …

See [TECH_STACK.md](TECH_STACK.md). Short version: no GPU rules out Blender at useful speed; a browser renderer
with SwiftShader is the fastest deterministic path on CPU, and owning the frame clock rules out time-driven
frameworks.
