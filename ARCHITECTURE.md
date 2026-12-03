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
4. **Everything is cached by content hash; everything can be resumed.** Cloud sessions end; a production run
   restarted in a new session continues from the last good shot.
5. **Nothing is "ready" without QC and a human.** Script approval gates rendering; film approval is only possible
   after QC passed and is bound to the file hash.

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
        │           cache key = hash(visual shot fields, handle, cast defs, runtime hash,    │
        │           quality, fps, seed) — narration/audio/overlays/story excluded            │
        │           cached files verified (frames, size, sha256); workers capped by memory   │
        │           after encoding: FAE.inspect → character framing samples for QC           │
        │ audio   ─ narration (TTS adapter, fit to windows) + ambience + SFX + footsteps      │
        │           + music → ducking → mastering to −14 LUFS → mix.wav + stems + cues.json   │
        │ captions─ narration timings → caption chunks + overlays → film.ass + layout.json    │
        │ compose ─ concat / xfade graph + subtitles → delivery encode → final MP4 (+ .srt)   │
        │ qc      ─ 19 checks → report.json/.md + contact sheet, thumbnail, waveform           │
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
- `math.ts` — easing, keyframe sampling, seeded PRNG, value noise.
- `logger.ts` — console + JSONL per run (`output/<id>/logs/<runId>.jsonl`); QC scans these files.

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
- `host/` — Node side: `runtime-build.ts` (hash-stamped Vite build), `render-shot.ts` (`RuntimeSession`:
  one Chromium page reused across shots; frames piped into ffmpeg), `stills.ts` (look-dev).

### `src/engines/character`
- `characters.ts` — the character library (proportions, colours, wardrobe, gait). Characters are referenced by
  id from the cast; changing a definition invalidates exactly the shots they appear in.
- `locomotion.ts` — pure functions for walking along paths (ramped speed, heading, step phase). The same
  function drives the rig in the browser and the footstep sounds in Node, so steps are frame-accurate.
- `runtime/character.ts` — procedural rig (joint hierarchy, lathe/tube body parts), clips (idle, walk, type,
  reach, recoil, stare, crouch-inspect), 0.4 s cross-fades, look-at layer, held props (flashlight with light).

### `src/engines/audio`
DSP primitives → procedural SFX library (`sfx.ts`) → music cue generator (`music.ts`) → narration (`narration.ts`,
TTS adapters in `tts/`) → `mixer.ts` (placement, auto footsteps, ducking, iterative loudness normalisation,
true-peak limiting, cue sheet). See [docs/AUDIO.md](docs/AUDIO.md).

### `src/engines/editing`
- `text.ts` — opentype.js measurement with libass's em-size convention, so wrapping decisions match the render.
- `subtitles.ts` — caption chunking (≤ 2 lines, phrase-aware), overlays (archive header, timestamp, location
  card, file stamp, end card) as ASS events + layout boxes for QC.
- `compose.ts` — filtergraph builder (concat for cuts, xfade for dissolves/dips, subtitles) and delivery encode.

### `src/engines/qc`
`checks.ts` runs the following checks, and `report.ts` writes JSON + Markdown + previews.

- **Files and stream:** shots rendered; format (codec/profile/size/fps/pix_fmt/colour); duration; full decode
  with frame count; A/V container sync.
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
  - ASR intelligibility (local Whisper).
- **Text and logs:** caption safe area; log errors; shot render errors.
- **Story:** the story critique.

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
- `production.ts` — `production.json` (committed): approvals bound to hashes and the full run history.
- `runner.ts`:
  - stages, with per-stage status in `output/<id>/state.json`;
  - N parallel render workers (longest shot first), up to 3 attempts per shot with a fresh browser;
  - audio, captions and compose retried once;
  - a run log per run, plus `output/<id>/timing.json`.
- `cache.ts`:
  - `visualShotKey`: what changes pixels;
  - `verifyShotFile`: integrity of cached intermediates;
  - `planWorkers` + `availableMemoryMB`: CPU and cgroup-aware memory cap, with the per-worker footprint
    measured per quality (`WORKER_MEMORY_MB`);
  - `engineVersion`: package, git commit, runtime hash and Node, recorded in each history entry;
  - `withRetries`.
- `queue.ts` — file queue (`output/queue.json`); orphaned jobs (dead PID) are re-queued.

## Extending

- **New set**: add an environment to `catalog.ts` (anchors, controls, presets), a builder in
  `runtime/environments/`, register it in `runtime/main.ts`. Validator and docs pick it up automatically.
- **New prop**: catalog entry + builder in `props.ts`.
- **New character**: entry in `animation/characters.ts`.
- **New sound / music cue**: generator in `audio/sfx.ts` / `audio/music.ts`.
- **New narrative structure**: slots (role, intent, location, tension, duration, line templates) in
  `src/engines/story/structures.ts`. The composer stages it in every world.
- **New story world / set staging**: a `World` and, for a new set, a `Stage` table in `src/engines/story/worlds.ts`:
  - entrance path, console, key object, reaction spot, document surface;
  - tension presets and per-intent exposure.

  Tests check that every stage only addresses anchors, controls and presets the catalog defines. Look-dev it with
  `src/cli/lookdev-story.ts`.
- **Clock and dates on sets**: pass them as environment params (`clock`, `originYear`) from the world
  templates, so screens agree with the narration.
- **New TTS provider**: implement `TtsProvider` in `audio/tts/provider.ts`. Paid providers must stay opt-in
  (`FAE_TTS_APPROVED=1` + key in the environment, never in git).

## Why not …

See [TECH_STACK.md](TECH_STACK.md). Short version: no GPU rules out Blender at useful speed; a browser renderer
with SwiftShader is the fastest deterministic path on CPU, and owning the frame clock rules out time-driven
frameworks.
