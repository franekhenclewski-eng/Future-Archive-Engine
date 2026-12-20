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
config/            series.json (narrator, naming), engines.json (optional engines off), render.json (backends,
                   Cycles profiles and device) — zod-validated
projects/<id>/     project.json (the spec), script.md, concepts.md, production.json (approvals + history)
testbeds/<id>/     technical test scenes in the same spec format (not films of the series; testbeds/README.md)
src/core/          schema, timeline, style tokens, math, clock, logger, paths, config, engine contracts (no engine imports)
src/lib/media/     ffmpeg wrapper, x264/AAC argument sets
src/integrations/  models/ — local model download/cache + Whisper ASR (Kokoro, Whisper; Apache-2.0)
src/engines/       story/ render/ character/ audio/ editing/ qc/ cycles/ physics/ deformation/ motion/ character-detail/ — each: manifest.ts, index.ts,
                   docs/engines/<id>.md
src/pipeline/      runner (stages), backend choice per shot (backends.ts), cache keys, production record, queue,
                   engine registry
src/cli/           `fae` commands and look-dev tools (the only area allowed to import anything)
assets/fonts/      bundled fonts + licence files     assets/cache/  downloaded models (git-ignored)
scripts/           setup.sh, deps-report.mjs
tests/             vitest: unit, architecture, docs, contracts
docs/              this file and the rest of the documentation      output/  everything generated (git-ignored)
```

## Areas, boundaries and contracts

Dependencies point one way: `cli → pipeline → engines → integrations / lib → core`.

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

Each engine has two versions:
- `version`: its implementation version (SemVer);
- `contract`: the version of its public interface (SemVer).

Dependants declare ranges against `contract`. `src/core/engine.ts` checks them in `checkCompatibility`.
- **When the check runs:** `npm run fae -- engines` prints the result. Every production runs it in its `validate`
  stage.
- **Disabling an engine:** only optional engines (`required: false`, currently `models`) can be disabled, in
  `config/engines.json`.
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
        │ qc      ─ up to 20 film checks (src/engines/qc) + render-backends, shot-qc and     │
        │           shot-logs (+2–3 Cycles checks when Cycles drew a shot): 22–23 for a      │
        │           Three.js film → report.json/.md + contact sheet, thumbnail, waveform     │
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
- `engine.ts` — `EngineManifest`, SemVer ranges, `checkCompatibility`.
- `production-defaults.ts` — the new-production defaults profile `new-production@1.0.0` (options A–F, each
  versioned, written into the spec by `fae new`; refused for ARCHIVE 001–003) and its validator issues
  (internal Stage 1 decision D1; global stage 1).
- `look/bloom-clamp.ts` — the versioned bloom input clamp `glint-clamp@1.0.0` (opt-in, Three.js only, decision D3).

### `src/engines/render`
- `library/catalog.ts` — the **contract between story and renderer**: environments (anchors such as `console`,
  `platform`, `door`; animatable controls such as `lab.power`, `lab.alarm`; lighting presets), props and their
  controls, post controls. Shared by the validator (Node) and the runtime (browser).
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
  one Chromium page reused across shots; frames piped into ffmpeg), `stills.ts` (look-dev).

### `src/engines/character`
- `characters.ts` — the character library (proportions, colours, wardrobe, gait). Characters are referenced by
  id from the cast; changing a definition invalidates exactly the shots they appear in.
- `locomotion.ts` — pure functions for walking along paths (ramped speed, heading, step phase). The same
  function drives the rig in the browser and the footstep sounds in Node, so steps are frame-accurate.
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
Stage III Parts III–IV, opt-in: no production stage calls it, its run modes default to `disabled`, and production use is
refused ([deformation/FEATURE_FLAGS.md](deformation/FEATURE_FLAGS.md)). Production skinning is unchanged.

- `skinning.ts` (LBS, Blender's preserve-volume DQS with its scale path, hybrid), `math.ts`, `fk.ts` (forward
  kinematics in Blender's convention), `topology.ts`, `tri-intersect.ts` (exact triangle–triangle test).
- `rig-export.ts` reads rig exports written by `blender/rig_tool.py export` (Blender, read-only on the character);
  `rig_tool.py measure` measures engine positions with the generator's unchanged C10 function.
- `c10-mirror.ts` — the C10 measures in TypeScript, for iteration; Blender stays the authority.
- `correctives/` — `tension-relax2.ts` and `contact2.ts` (2.0.0, the default stack since Part IV), `tension-relax.ts`
  and `contact.ts` (1.0.0, selectable), `contact3.ts`, `contact4.ts` and `tension-relax3.ts` (experimental, by version
  only), `joint-volume.ts` (opt-in), `pose-space.ts` (with `rbf.ts`); versioned, with diagnostics.
- `support.ts` — rig hierarchy, MakeHuman bone names and the measured body range; a corrective that cannot run on a
  body is refused (`assertSupported` in `deform.ts`).
- `deform.ts` (one pose through skinning and the corrective stack), `run.ts` (runs and the result store under
  `output/_deformation/`), `fingerprint.ts`, `contracts.ts`, `modes.ts`, `experiments.ts` (benchmarks for the CLI).

Data flow: rig export (`fae.deformation.rig-export/1`) → `deformPose()` per pose → `fae.deformation.output/1`
(rig space, the export's vertex order). No renderer consumes it yet (Part VI). The engine depends on no other engine;
only `src/cli/deformation.ts` runs it. That CLI also imports the physics engine's `readDressed` and `runDressed`,
for the Part II regression gate only (`tests/deformation-engine.test.ts`, "no production code reaches the deformation
engine, and it reaches no other engine"). See [deformation/README.md](deformation/README.md).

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
  AAC 48 kHz stereo); duration; full decode with frame count; A/V container sync.
- **Picture:**
  - black and uniform frames, minus intentional flash/fade windows;
  - per-shot exposure (decoded luma samples; thresholds `imageQc` in style.ts);
  - scene integrity (runtime diagnostics);
  - character framing (runtime projection + head occlusion ray test, recorded at render time).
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

That is 20 checks on a finished film, 19 when speech recognition did not complete (no spoken narration, no speech
model while offline, or a recognition error). The runner adds `render-backends`, `shot-qc` and `shot-logs` (no runtime errors while rendering
shots), and for shots Cycles drew `cycles-identity`, `cycles-adapter` and, when a fingertip error was measured,
`cycles-contact` (`src/pipeline/backends.ts`, `src/pipeline/shot-qc.ts`, `src/pipeline/runner.ts`).

The pure analysis (luma statistics, exposure verdicts, framing issues, dead air) lives in `analysis.ts` and is
unit-tested.

**Readiness rule.** A film is blocked from production readiness by any FAIL or by a WARN marked
`blocksProduction`:
- scratch or placeholder narration;
- unverified narration;
- a close or reaction shot without a visible face;
- dead air.

Approval is always a separate, human step.

### `src/pipeline`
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
  without `runner` (from before run locks) is never marked.
- `runner.ts`:
  - stages, with per-stage status in `output/<id>/state.json`;
  - N parallel render workers (longest shot first), each shot a job of the scheduler (`scheduler.ts`, ADR-036): up to
    3 attempts per Three.js shot and 2 per Cycles shot, never on a browser that has failed. A job starts only once it
    holds every slot it needs (a browser slot, and the Blender slot for a Cycles shot). Once the render stops (another
    shot has failed for good, or the run was aborted), no shot or retry that has not started starts: no browser is
    opened for it and nothing runs in the Blender slot, a failed attempt is not tried again, and neither fails its
    shot. After an abort, the job's signal ends the attempts already running: one whose browser opens after the abort
    renders nothing, a Three.js render stops at its next frame, and a Cycles shot still building its scene contract
    starts no Blender (a Blender render already running is not interrupted: the stage waits for it). After another
    shot failed for good, the attempts already running finish (failure policy `drain`), including one whose browser
    is still opening and a Cycles shot that then starts Blender; one that fails is not tried again;
  - audio, captions and compose retried once;
  - a run log per run, plus `output/<id>/timing.json`;
  - one run per project at a time: a run holds the run lock `output/<id>/.run.lock` (`src/pipeline/dir-lock.ts`)
    for its whole length. While another live run holds it, a new run fails at once with "another run of this
    project is in progress", naming the holder's pid, host and start time, and writes no history entry. A lock
    whose holder has certainly ended (this host and PID namespace, pid gone or reused) is taken over;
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
- `engines.ts` — registry of manifests, enable/disable, compatibility assertion.
- `shot-qc.ts` — shot QC as a production check: hard failures block readiness, declared intentional effects are
  listed (decisions D2, D6; [SHOT_QC.md](SHOT_QC.md)).
- `body-generation.ts` — runs the body generator in Blender, caches by request hash, generator and Blender
  version, checks `--repeat` determinism, and writes `report.json` with the C1, C4 and C10 verdicts.
- `generated-bodies.ts` — before the render stage and the identity models: generates each cast member's body that
  is missing and refuses one that fails C1 or C4 ([character-system/GENERATED_BODIES_IN_PRODUCTION.md](character-system/GENERATED_BODIES_IN_PRODUCTION.md)).

## Extending

- **New engine**: a directory under `src/engines/` with `manifest.ts`, `index.ts` and `docs/engines/<id>.md`,
  registered in `src/pipeline/engines.ts`. The architecture test lists whatever is missing.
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
  `src/engines/audio/tts/provider.ts`. Paid providers must stay opt-in
  (`FAE_TTS_APPROVED=1` + key in the environment, never in git).

## Why not …

See [TECH_STACK.md](TECH_STACK.md). Short version: no GPU rules out Blender at useful speed; a browser renderer
with SwiftShader is the fastest deterministic path on CPU, and owning the frame clock rules out time-driven
frameworks.
