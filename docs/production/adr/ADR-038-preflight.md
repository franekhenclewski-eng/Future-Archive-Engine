# ADR-038. Pre-render preflight and disk estimates

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 3. The `preflight` stage, a stub since
the pipeline-seams change (ADR-044), now runs its checks; `fae preflight` runs the same checks without starting a run;
`fae estimate` gives every disk figure a basis and never shows an unknown size as 0. Preflight reads and probes; it
renders nothing and changes no film's output.

## Problem

- A run found a missing dependency only when the stage that needed it started: an ffmpeg build without a filter at
  the audio stage, no Kokoro model with downloads off after the whole render, a full disk in the middle of the shots.
  Each failure came alone, so fixing one revealed the next.
- Nothing checked the output directory or the free space before the first frame.
- `fae estimate` printed an unknown shot size without any bound, and `--device gpu` (written with a space) estimated
  for the CPU without a word.
- A project id given on the command line could be a path (`../x`): preflight's own probes must not read or create
  anything outside the projects and output trees for such an id.

## Alternatives

1. **Keep the failures where they are** (each stage checks what it needs). No new code; every failure stays late and
   alone.
2. **A separate diagnostics command only.** Useful by hand, but a run would still start without it.
3. **One preflight function with injectable probes, run as a stage of every run and as a command, scoped to the stages
   the run reaches.** Chosen.

## Decision

- **One function.** `preflight(spec, opts, env, probes = defaultProbes)` in `src/pipeline/preflight.ts` returns a
  `PreflightReport`: the checks (id, area, severity, subject, detail, remedy, data), `blocking`, the counts, the plan
  (backends per shot, frames, audio, narration provider, workers, the shots), the disk plan and the brief coverage.
  Every probe of the machine (ffmpeg, Chromium, Blender, the narration provider, Whisper, fonts, free space, memory,
  the output directory, the production record) is injectable, so the tests need no tool and no network.
- **Every check runs.** There is no fail-fast. A probe that throws becomes a `warn` "the check could not run: …" for the
  check that needed it, never a pass and never an exception out of preflight. The plans that several checks share (the
  validator's issues, the identity models, the worker count, the disk plan) are made inside those guards too: if one
  cannot be made, the checks that need it say so and the others still run.
- **Scoped to the stages the run reaches.** The runner ends a run early only after `validate`, `preflight` or `render`
  (`STOP_POINTS`; a test reads the runner's source to keep the two lists equal). `lastStage(opts)` is the stop point the
  run asked for, `render` for `--shot`, else the end. A check for a stage the run does not reach is `info` "not needed:
  the run stops after X", never an error. CI's integration render (ARCHIVE 001, `--shot S01`, draft, downloads off, no
  Kokoro model) therefore gets `audio.narration` = info; the ffmpeg capabilities it needs are `libx264` and `mp4`.
- **Severity rule.** A check is an `error` only where the run would fail later anyway (tool absence, a validator
  error, an option the run refuses, no Blender for a body the render must generate, narration that cannot be made, an
  output directory that cannot be written, a disk that measured figures already fill) or where a standing policy
  refuses (an unapproved script at final quality, a font without its licence file). A fallback is a `warn` with a
  recorded downgrade; what is fine or not needed is `info`.
- **The checks, in order** (`PREFLIGHT_CHECKS`):

  | Id | What | Error when |
  |---|---|---|
  | `spec.id` | the id is a project id (the spec schema's rule) and the spec's own | a path id, or another spec's id |
  | `spec.valid` | `specIssues` (what `fae validate` prints: the story validator, the backend each shot falls back from, arm reach and seat heights), minus the format and protection issues. Its warnings are named in the detail (the first five) and in `data.warnings` (all); they stay `info`, since the first stage of the run logs each of them | a validation error |
  | `spec.format` | the validator's format rules and `fpsLevelOk` (H.264 level 4.2) | a format error |
  | `policy.script` | `decideRun`, and again as if the script were approved | the quality refuses an unapproved script, and (a second finding) the narration provider it refuses even once the script is approved (warn when it labels the run) |
  | `policy.options` | the frames and audio guards, `--shot` and `--stop-after` | an option the run refuses; `--shot` without a stop point (warn: a `--stop-after` stage the runner does not stop at, other than the last stage) |
  | `engines.compat` | the configured engine set | a version mismatch |
  | `tools.ffmpeg` | `encoderInfo()`; version against the pin in `docs/DEPENDENCIES.md` | no ffmpeg or ffprobe (warn: another version) |
  | `tools.ffmpeg.caps` | `ffmpegCapabilities()` against `ffmpegNeeds()`, only the stages reached | a needed encoder, filter or muxer is missing (warn: only the ProRes master's are; the run goes on without the master and records `master-skipped`, ADR-042) |
  | `tools.chromium` | Playwright's Chromium (from `framing`, or `render` for `--shot`) | not installed |
  | `renderer.runtime` | whether the runtime bundle is current | never (info) |
  | `renderer.backends` | `planBackends` per shot | the plan fails (for example `gpu` asked for without a GPU); a Cycles fallback is a warn |
  | `characters.bodies` | `inspectGeneratedBody` (reads the report, generates nothing); for a body to generate, the MakeHuman CC0 assets the generator reads (`MAKEHUMAN_INPUTS` in `FAE_MAKEHUMAN_DIR` or assets/cache/makehuman) | a body fails C1 or C4, or is to be generated without those assets (warn: C10) |
  | `renderer.blender` | `findBlender` per role | bodies to generate and no `generation` Blender (warn: Cycles shots or identity models without Blender fall back) |
  | `characters.identities` | the identity models when cinematic identities are on | never (warn: a procedural stand-in) |
  | `characters.flags` | the character engine's `PRODUCTION_RENDERERS_DRAW_APPEARANCE` flag; the validation-only engines' `PRODUCTION_STAGES_USE_*` flags are not read (a production run does not load those engines) | never (info) |
  | `audio.narration` | the provider: Kokoro's model cached or downloadable; a recording for every line, or a take Whisper can align; with `--narration kokoro`, a spec voice (`voice.voice`) that Kokoro has | the audio stage could not make the narration (for example `--narration kokoro` on a spec with narration lines whose voice is a flite voice) |
  | `audio.asr` | the Whisper model for QC | never (warn only when it is not cached and downloads are off) |
  | `audio.fonts` | the fonts and their licence files (from `runtime`) | no font, or a font without its licence |
  | `output.writable` | write, fsync, rename and remove a probe file in the output directory | the directory takes no file |
  | `disk.space` | `diskPlan` against `freeBytes` (from `render`) | measured and benchmarked figures alone exceed the free space |
  | `memory.worker` | available memory for one worker of the tier plus 1 024 MB | never (warn: one worker) |
  | `protection.archive` | `PROTECTED_PRODUCTIONS` | never (warn; info for a scratch copy outside any git checkout) |
  | `protection.optins` | the validator's protected-production refusals | an opt-in a protected production refuses |

  The checks the brief lists but nothing can resolve are reported as such, not as passed: textures ("n/a
  (procedural)") and simulation data (a production run does not load the engines that make it). `characters.contract` is absent until the
  character workstream ships `prepareCharacter`; `resume.frames` and `resume.stale` belong to the lifecycle work.
- **The stage.** `src/pipeline/stages/preflight.ts` writes the report to `output/<id>/runs/<runId>/preflight.json`,
  records `{ok, errors, warnings, reportSha256}` (the hash of the file's bytes) in the run's history entry, logs every
  warning, and when the report blocks fails with a `PermanentError` that lists every error with its remedy.
- **The command.** `fae preflight <id>` takes the run's options (`--quality`, `--shot`, `--stop-after`, `--frames`,
  `--audio`, `--narration`, `--workers`, `--json`) and refuses the ones that run would refuse. Without `--stop-after` it
  checks a full `produce`; with `--shot` it checks what `render --shot` needs. It prints one line per check, the remedies
  and what is not covered, and exits 1 exactly when the report blocks. A path id is refused before anything is read or
  made.
- **ffmpeg capabilities.** `src/lib/media/capabilities.ts` lists the encoders, filters and muxers of the ffmpeg in use
  (`-encoders`, `-filters`, `-muxers`), parsed by name, never from the legend lines; `tests/fixtures/ffmpeg-6.1.1`
  holds the captured listings of the pinned build. `ffmpegNeeds({provider, audio, pitch, outputs})` names what each
  stage spawns: `libx264` and `mp4` (render); `flite` and `rubberband` for the scratch voice, `rubberband` for a voice
  pitch, `atempo`, `ebur128` (audio); `aac`, `subtitles`, `xfade`, and `prores_ks` with `mov` or `libx265` only when the
  spec's `delivery.outputs` asks for the master or an HEVC file (compose); `png`, `mjpeg`, `image2`, `blackdetect`, `signalstats`, `astats`,
  `showwavespic` (QC).
- **Disk plan.** `diskPlan(spec, quality, options)` in `src/pipeline/resources.ts` lists what the run writes: the shot
  intermediates of the shots it renders, their frames when kept (one shot per worker until verified, or all of them),
  the soundtrack when the run reaches the audio stage, the film, the preview the register stage makes of it, and the
  ProRes master when the spec's `delivery.outputs` asks for it. Each item has a basis: `measured` (this project's file at this quality), `benchmark` (the render benchmarks)
  or `bound`; an unknown size is never 0. The free space is read with `fs.statfsSync`. The verdict (`checkDisk`): an
  error only when the measured and benchmarked figures, without margin, exceed the free space; a shortfall caused only by
  bounds, the 1.2 margin or the reserve (`frames.reserveMB` in `config/render.json`) is a warning; enough space for the
  whole need with margin and reserve is info.
- **Bounds** (1 MB = 10^6 bytes):

  | Item | Bound |
  |---|---|
  | frames | width × height × 4 bytes × 0.6 per frame |
  | shot intermediates | 16 MB/s at 1080×1920, scaled by the square root of the pixel count: 5.3, 8, 12 and 16 MB/s at draft, preview, high and final |
  | film | 2 MB/s |
  | preview | 0.3 MB/s |
  | ProRes master | 1.05 MB a frame (31.5 MB/s at 30 fps, twice that at 60) |
  | audio (WAV mix, stems, narration takes) | 2 MB/s of film |

- **`fae estimate`.** The disk line names the basis and prints `unknown (bound N MB)` for an unmeasured size. `--device`
  takes `=cpu` or `=gpu`; written without `=`, it is refused instead of being ignored.

## Measurements behind the bounds

The shot MP4s, films and soundtracks ARCHIVE 001–003 left on the development machine (cloud container, 4 vCPU), read
without changing them:

| Quality | Worst shot measured | Linear scaling of 12 MB/s (the plan) | Square-root scaling of 16 MB/s |
|---|---|---|---|
| draft (360×640) | 2.36 MB/s (ARCHIVE 001 S10) | 1.33 MB/s: too low | 5.33 MB/s |
| preview (540×960) | 5.80 MB/s (ARCHIVE 002 S08) | 3.0 MB/s: too low | 8 MB/s |
| final (1080×1920) | 14.64 MB/s (ARCHIVE 001 S08) | 12 MB/s: too low | 16 MB/s |

Whole films averaged 1.4–1.8 MB/s of shot MP4s at draft, 3.3–3.6 at preview and 10.5 at final. At CRF 12 with film grain,
a small frame costs more bits per pixel than a large one, so a linear scaling is no bound. The composed films measured
1.0–1.5 MB/s at draft, 1.6–1.8 MB/s at preview and 1.05 MB/s at final; the soundtrack files 1.9 MB per second of film.
`tests/estimate-disk.test.ts` keeps the worst shots below the bound and shows that linear scaling falls short.

## Evidence on the testbeds

`fae preflight` on scratch copies (`FAE_PROJECTS_DIR`, `FAE_OUTPUT_DIR`) of four testbeds and ARCHIVE 001, on the
development machine (ffmpeg 6.1.1, Playwright's Chromium, Blender 5.0.1, the Whisper model not cached):

| Project, run | Errors | Warnings | Which, and whether they were right |
|---|---|---|---|
| testbed-hybrid-control, full run at draft | 0 | 2 | `policy.script` (the script is not approved: the run is labelled UNAPPROVED); `renderer.backends` (S02 and S03 ask for Cycles, which is switched off: they fall back to Three.js). Both true. |
| testbed-generated-body, full run at draft | 0 | 2 | the same two (S01–S03 fall back); `characters.bodies` info: two bodies to generate, with the `generation` Blender found. True. (A later review run in a worktree without the MakeHuman assets gives two `characters.bodies` errors instead, and info again with `FAE_MAKEHUMAN_DIR` set; see the differences below.) |
| testbed-temporal-reference, full run at draft | 0 | 1 | `policy.script`. True. |
| testbed-cinematic-reference, full run at draft | 0 | 1 | `policy.script`. True. |
| ARCHIVE 001 (scratch copy), `--shot S01` at draft, downloads off, empty model cache | 0 | 1 | `policy.script` (its script hash differs from the approved one at this commit). `audio.narration` and `audio.asr` info (not needed), capabilities `libx264, mp4` only, `protection.archive` info (a scratch copy). True. |

No check fired falsely. A `produce --stop-after preflight` of the temporal testbed wrote `preflight.json`, recorded
`preflight: {ok: true, errors: 0, warnings: 1, reportSha256}` with the hash of that file, and stopped. The stage took
about 0.2 s. Once preflight stopped loading the validation-only engines (see `characters.flags` below), `fae preflight`
took 2.2–2.6 s against 2.3 s for `fae validate` on the same testbed (three runs each, on a shared, loaded machine),
most of either loading the modules.

## Reasons

- One function for the stage and the command means the command cannot promise what the run would refuse.
- Injected probes make every severity testable without the tools: no ffmpeg, no libx264, ProRes only when the
  spec asks for a master, Kokoro uncached with downloads off, no Blender with Cycles shots, a disk that is short by measured figures
  or only by bounds.
- Scoping keeps preflight from failing a run for a stage it never reaches (CI's single-shot render).
- Errors only for what would fail anyway keep a pessimistic probe from blocking a film that would render.

## Consequences

- Every run spends a fraction of a second more before the runtime stage (ffmpeg listings, the Chromium path, Blender
  detection when a check needs it; the Kokoro module is loaded only when Kokoro narration is reached).
- A run that would have failed late now fails before the first frame, with every error at once.
- New history entries record `stages.preflight` with the counts ("N checks: E error(s), W warning(s)") and the
  `preflight` summary; old entries are not rewritten.
- A run of a protected production in the tracked tree carries one warning (`protection.archive`), CI's included.
- Nothing about a film changes: the stage writes only the report and the summary.

## Differences from the plan

- **The intermediates bound** is 16 MB/s at 1080×1920 scaled by the square root of the pixel count, not 12 MB/s scaled
  linearly: the measurements above exceed the plan's bound at every quality.
- **Stop points.** The plan scoped checks by `stopAfter`; the runner honours it only at three stages, so preflight models
  exactly those, warns when `--stop-after` names another stage (the run goes on to the end), and treats `--shot` without
  a stop point as an error (the runner throws after the render stage).
- **New ids** `spec.id` (a path id, or a directory holding another spec) and `policy.options` (the run's options).
- **`renderer.blender`** is an error only for generated bodies the render must make; for Cycles shots and identity models
  it is a warn, because the run falls back to Three.js or the procedural stand-in instead of failing.
- **`audio.asr`** is info when the Whisper model is cached or downloads are allowed (QC downloads it once, for free) and
  a warn only when it is not cached and downloads are off (QC skips the check).
- **`audio.narration`** checks the recorded-voice provider line by line (a file per line, or a continuous take, which
  needs Whisper to be aligned) and says for Kokoro whether the model is cached, will be downloaded (about 326 MB, free),
  cannot be loaded, or is missing with downloads off. Its remedies offer `--narration flite` only where the quality
  allows flite, and `--audio none` only once that option is available.
- **`audio.fonts`** is scoped to the runtime stage (the runtime bundle draws in-scene text with the fonts).
- **`protection.archive`** is info for a scratch copy (`FAE_PROJECTS_DIR`) outside any git checkout, whose tracked files
  cannot be touched. `FAE_PROJECTS_DIR` alone proves nothing: `FAE_PROJECTS_DIR=projects`, or a link to that tree, is the
  tracked tree itself, and a directory inside a git checkout may hold tracked files, so those keep the warning.
- **`policy.script`** asks the policy twice: as the run stands, and as if the script were approved. The policy gives one
  reason at a time, so at final quality an unapproved script would otherwise hide a narration provider it refuses
  (`--narration flite`, or a spec that uses it) until the script was approved.
- **`disk.space`** is scoped like the other checks: a run that stops before the render writes nothing but its report,
  so its free space is `info` "not needed". The plan's rule for an error had two clauses that disagree where the bounds
  push the need past the free space while the measured and benchmarked files still fit ("error when free < need
  without the margin" and "a shortfall that exists only because of bound items is warn"); the second is the one kept,
  since it is the rule's stated purpose (a pessimistic bound never blocks a run that would succeed).
- **`protection.optins`** takes the validator's own refusals, so the list of opt-ins a protected production refuses has
  one source.
- **ffmpeg needs** add `atempo`, `rubberband` for a voice pitch, `mjpeg` and `image2` (the QC stills) to the plan's list.
- **`output.writable`** removes the directories it had to create, and returns the reason instead of throwing when the
  output path runs through a file.
- **`characters.contract`** is absent (no `prepareCharacter` yet), and the `resume.*` checks moved to the lifecycle work.
- **`characters.bodies`** also checks, for a body the run must generate, the MakeHuman CC0 assets the
  generator reads on every generation (base mesh, shape targets, skeleton, weights; the head proxies are left out because
  a request may leave them out). Without them the check said "will be generated" and the generation failed at the start
  of the render stage, after the runtime build and the framing; it is now an error naming the directory, with
  `scripts/fetch-makehuman.sh` or `FAE_MAKEHUMAN_DIR` as remedies. A body already generated needs no assets.
- **`characters.flags`** reads only `PRODUCTION_RENDERERS_DRAW_APPEARANCE` (the character engine draws in a production
  run). The plan's `PRODUCTION_STAGES_USE_*` flags belong to the deformation, garment-physics, motion and
  character-detail engines, which production code does not load: only the engine registry (`src/pipeline/engines.ts`)
  reads their manifests, and `tests/deformation-engine.test.ts` and `tests/physics-garment-pipeline.test.ts` hold that
  rule. Reading the flags made every run's preflight load all four engines and failed both tests. No production stage
  can call those engines whatever their flags say, so the check states that and does not report the flags as read.
- **Project ids.** `projectIdProblem` uses the spec schema's id rule. `fae estimate` already refused a path id at the base
  (through `projectDir`). `fae produce` and `fae render` refuse it too, but the runner creates the output directory (and
  takes its lock) before it checks the id, so `produce ../x` leaves an empty directory next to the output tree: the
  runner's owner checks the id first (`src/pipeline/runner.ts` is not this package's file).
- **`--device gpu`.** The argument parser (`src/cli/args.ts`, not this package's file) takes `--device` without `=` as a
  flag; the estimate refuses that form with a message naming `--device=gpu`. Adding `device` to the parser's value
  options would accept both forms.
