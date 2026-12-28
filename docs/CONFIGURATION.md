# Configuration

Three layers, from most creative to most technical. Nothing secret is ever stored in the repository.

| Layer | File | Validated by | Examples |
|---|---|---|---|
| Film | `projects/<id>/project.json` | `ProductionSpec` (`src/core/schema.ts`) + `fae validate` | shots, narration, music cue, title |
| Series | `config/series.json` | `SeriesConfig` (`src/core/config.ts`) | narrator voice, archive label, which narration providers a final render accepts |
| Engines | `config/engines.json` | `EnginesConfig` | `disabled` may list only `models` (no model is downloaded; cached models are still used); committed: none (ADR-048) |
| Render | `config/render.json` | `RenderConfig` (`src/core/config.ts`) | render backends, Cycles feature flag, Blender, render profiles, kept frames |
| Machine | `FAE_*` environment variables | `ENV_VARS` in `src/core/config.ts`; see `.env.example` | output directory, offline mode, model cache |

`npm run fae -- config` prints the series and engine configuration and shows which `FAE_*` variables are set (it
never prints their values).

## Film format

`format` in `project.json` sets the delivered film's size, frame rate and length window (default 1080x1920, 30 fps,
30–45 s). `fae validate` refuses (an error, which blocks production):
- a `width`:`height` other than the aspect the renderers draw. Every quality tier renders at its own fixed size
  (`QUALITY` in `src/engines/render/profiles.ts`: final 1080x1920, high 810x1440, preview 540x960, draft 360x640,
  all 9:16), and compose scales the shots to `format` without keeping their aspect, so a film of another aspect
  would come out stretched. Another size of the same aspect (720x1280, say) is accepted: compose scales it. A width
  or height that is not positive is refused too, and so is an odd one (1089x1936 is 9:16): the delivery encode is
  4:2:0 (`yuv420p`), which libx264 refuses for an odd side, and only at compose, after every shot has rendered.
- a frame larger than the H.264 level the delivery encode declares allows: level 4.2, 8,704 macroblocks (16x16) a
  frame (`DELIVERY_LEVEL` in `src/lib/media/encoding.ts`). 1080x1920 is 8,160 and 1116x1984 8,680; 1134x2016 (8,946)
  and every larger 9:16 size are refused, because libx264 encodes them with only a warning into a stream labelled with
  a level it breaks. Inside that frame limit every allowed frame rate is inside the level's rate limit (8,704 × 60 =
  522,240 macroblocks a second).
- an `fps` that is not a whole number from 24 to 60 (`DELIVERY_FPS` in `src/lib/media/encoding.ts`). 24 is the
  lowest of the common delivery rates (24, 25, 30, 48, 50, 60); 60 is the highest of them that the delivery
  encode's H.264 level 4.2 holds at 1080x1920, which allows 64 frames a second.

The QC format check names the spec's own size, frame rate and aspect in its title.

## Render backends

`config/render.json` → `backends` says which backend a shot asks for. `src/pipeline/backends.ts` plans each shot
(`planBackends`); each backend's own steps (its part of a shot's key, its jobs, how it renders and keeps frames) live
in its module of `src/pipeline/render-backends/`, found by name in the registry `RENDER_BACKENDS` of
`src/pipeline/render-backends/index.ts` (ADR-046):
- `backends.default` (`"threejs"` or `"cycles"`; committed: `"threejs"`) is the backend a shot asks for when its
  spec names none. A shot's own `render.backend` always wins over it.
- `backends.cycles.enabled` (committed: `false`) is the Cycles feature flag; `FAE_CYCLES=1` switches it on for one
  session.

A shot is planned once per run, before rendering (`planBackends`):
1. It asks for its `render.backend`, else for `backends.default`. A shot that asks for Three.js is drawn by
   Three.js.
2. A shot that asks for Cycles is drawn by Cycles only when the flag is on, the shot has no blockers
   (`cyclesBlockers`: a character without a cinematic build, an action or held prop the Blender side does not
   implement, a target on another character or on something that moves) and a
   Blender of at least `cycles.minVersion` is found. Otherwise it falls back
   to Three.js, and the run log and the shot's record in `output/<id>/state.json` say why.

With the committed default nothing changes for a shot without `render.backend`: it is drawn by Three.js and is
never reported as a fallback. With `"default": "cycles"`, every such shot asks for Cycles and falls back, with the
reason, wherever Cycles cannot draw it. The other readers follow the same rule:
- `fae validate` warns about each shot that asks for Cycles but has blockers, and names `render.backend` or
  `backends.default` as the source of the request (the flag and Blender belong to the session and are not checked
  there); it warns too when Cycles, once it is on, would draw some shots without a graded look beside shots of Three.js,
  because the picture then changes at the cut;
- `fae estimate` takes the same default when it picks the backend each shot is costed for;
- production shot QC judges a shot as Cycles or Three.js output by the backend that drew it, from the shot's record
  in `output/<id>/state.json`, so a shot that fell back is judged as Three.js output; the shot-qc CLI does the same,
  and judges a shot with no record by the backend it asks for.

The production-defaults rule F (`fae new`: physical falloff for dual-backend productions) looks only at an explicit
`render.backend`. Run profiles follow the run quality (`cycles.qualityToProfile`: draft → draft, preview → review,
high → high, final → production). See [engines/cycles.md](engines/cycles.md).

## Kept frames and disk

`config/render.json` → `frames` (ADR-037, ADR-043), as committed:
- `persist` per quality tier (`draft`, `preview`, `high`, `final`): `"png"` keeps a Three.js shot's frames as files and
  encodes the shot from them, `"none"` streams them into the encoder. Committed: `"png"` for every tier since
  2026-12-21 (work package 11's activation check, second attempt, passed at draft, preview, high and final on ARCHIVE
  001, 002 and 003: the intermediate of kept frames equals the streamed one byte for byte; ADR-037, amendment
  2026-12-21. The first attempt passed at no tier: amendment 2026-12-20). A file without the block, or a tier it
  leaves out, streams (`"none"`, the schema default and the behaviour before Part VI). `--frames png|none` overrides
  it for one run (`--frames none` streams, as before); `--frames a-b` (a frame range, `render --shot S` only) needs
  exactly one shot and always keeps frames. Cycles always keeps its frames.
- A shot interrupted part-way continues from its last recorded frame, at every tier since 2026-12-22
  (`FRAME_RESUME_CAPABLE`, the tiers whose seek-determinism gate has passed; ADR-037). The last kept frame is drawn again
  first; when it differs, the set is discarded and the shot renders from frame 0.
- `retain` (`until-shot-verified`, `until-delivered` or `always`; committed: `until-shot-verified`).
  `until-shot-verified` deletes a Three.js shot's frames once its intermediate verified and keeps the manifest with
  the release; the other two keep them until `fae clean` removes them. Cycles frames are never released by a run. The
  default retention for final renders is owner decision P6-O3, open; the plan recommends `until-shot-verified`.
- `reserveMB` (committed: 2048): the free space a render job that keeps frames must leave (every Cycles job, a
  Three.js job with `png`). Before such a job starts, the render stage checks `bytes + in flight + reserve` against
  the free space of the output directory (`diskCheck` in `src/pipeline/resources.ts`); a job that does not fit ends
  the run interrupted (disk), resumable once space is freed, and free space that cannot be read admits the job.
  Preflight checks the whole run's disk plan beforehand (`disk.space`: an error only when what it writes by measured
  and benchmarked sizes alone does not fit). With `png` at every tier, every Three.js shot job is admitted this way:
  its frames count at the bound `width × height × 2.4` bytes (`DISK_BOUNDS.frameBytesPerPixel`: 0.55 MB a frame at
  draft, 1.24 at preview, 2.80 at high, 4.98 at final; the largest kept set of the activation at each tier averaged 83
  to 90 % of it, all its sets 43 to 90 %), so a 102-frame final shot needs about 508 MB plus the reserve; with
  `until-shot-verified` the set is freed once the shot verified. A `--frames none` run admits no Three.js job against
  the disk.

## Delivery options of a film

`delivery` in `project.json` is optional and has no default: a spec without it delivers as before (`src/core/schema.ts`;
`fae validate` refuses what is marked refused, `deliveryIssues` in `src/engines/story/validate.ts`; ADR-042):
- `color`: the delivery colour pipeline, `legacy` or `bt709@1.0.0`; refused for ARCHIVE 001–003.
- `metadata: "fae-tags@1.0.0"`: the film carries `fae_*` MP4 tags (project, run, quality, spec and render
  configuration hashes, downgrades). They change the film's bytes, so they are opt-in and refused for ARCHIVE 001–003;
  every other film carries the same facts in its version's manifest only.
- `outputs`: further files composed with the film. `master-prores@1.0.0` is an editing master (ProRes 422 HQ in MOV).
  `hevc@1.0.0` is refused until owner decision P6-O1, open (the plan recommends: confirm, and keep HEVC opt-in after
  confirmation). An output named twice is refused; any output is refused for ARCHIVE 001–003.
- `poster.at`: the poster's frame time in seconds, at least 0 and inside the film (default: 40 % of the film).

## A run's render configuration

Each run writes `runs/<runId>/render-config.json` (`render-config@1.0.0`, schema `fae.render-config/1`,
`src/pipeline/render-config.ts`): every setting that decides what the run makes, resolved once at its start, each with
its source (`spec`, `tier`, `config`, `env`, `cli` or `fixed`). Its hash covers the values only, not the sources and
not the workers. What feeds it:

| Setting | Source |
|---|---|
| quality | the command line |
| profile, render size, Three.js samples, ambient occlusion, depth of field | the quality tier |
| format, upscale, colour, metadata, outputs, poster time, voice | the spec (colour: fixed `legacy` without `delivery.color`) |
| Cycles samples, denoise, motion blur, Cycles profile | `config/render.json` (the profile the tier maps to) |
| video encode | the tier: `delivery-h264@1.0.0` at final, `review-h264@1.0.0` below it |
| audio encode | `audio-aac@1.0.0`; none with `--audio none` |
| backends: default; per shot | `config/render.json`; the shot's `render.backend` where it names one |
| Cycles switch, Cycles device, cinematic identities | `FAE_CYCLES=1`, `FAE_CYCLES_DEVICE`, `FAE_CINEMATIC_IDENTITIES=1` for the session, else `config/render.json` |
| frames persist; retain, reserve | `--frames`, else `config/render.json`; `config/render.json` |
| narration | `--narration`, else the spec's voice |
| workers (not hashed) | `--workers`, else auto |

## Environment variables

`ENV_VARS` in `src/core/config.ts` is the registry; `.env.example` has a commented entry for each name, and
tests/env-registry.test.ts and tests/env-example.test.ts keep the code, the registry and `.env.example` in step.
`npm run fae -- config` shows which are set.

| Variable | What it does |
|---|---|
| `FAE_OUTPUT_DIR` | where productions write output (default `./output`); FAE passes it to every Blender it starts, and no key depends on it |
| `FAE_PROJECTS_DIR` | a scratch projects tree, read and written instead of `projects/` and `testbeds/`; needs `FAE_OUTPUT_DIR` |
| `FAE_LOG_LEVEL` | `debug`, `info` (default), `warn` or `error` |
| `FAE_OFFLINE` | `1`: never download models; checks that need an uncached model are skipped with a warning |
| `FAE_MODEL_CACHE` | the model cache (default `assets/cache/hf`) |
| `FAE_OPERATOR` | the name recorded with approvals and reviews (public: a handle, never a personal name) |
| `FAE_LLM_URL`, `FAE_LLM_MODEL` | an optional local OpenAI-compatible server on loopback for narration refinement |
| `FAE_CYCLES`, `FAE_CYCLES_DEVICE`, `FAE_BLENDER` | the Cycles switch for the session, its device, the Blender binary |
| `FAE_CINEMATIC_IDENTITIES` | `1`: Three.js draws cinematic identities with the shared identity asset |
| `FAE_FFMPEG`, `FAE_FFPROBE` | the ffmpeg and ffprobe binaries (default: on PATH); run as separate processes |
| `FAE_BUILD_CACHE` | the Blender builder's scene-build cache (default `<FAE_OUTPUT_DIR or output>/_cache/blender-build`, set for every Blender run of `runBlender`); `0` or empty: every build fresh |
| `FAE_PHYSICS_CACHE` | `off`: always re-simulate; otherwise results under `output/_physics` whose fingerprint matches are reused |
| `FAE_MAKEHUMAN_DIR` | the MakeHuman CC0 assets (default `assets/cache/makehuman`, fetched by `scripts/fetch-makehuman.sh`); in a git worktree, point it at the main checkout's copy |
| `FAE_DEFORMATION`, `FAE_MOTION`, `FAE_GARMENT_PHYSICS`, `FAE_CHARACTER_DETAIL` | run modes of the validation-only engines (below) |
| `FAE_TTS_APPROVED` | reserved: no code reads it. External TTS providers are stubs that always refuse; never set it on your own |

**Run modes (ADR-048).** `disabled`, `preview` or `validation`; default `disabled`. A mode asked for (an engine
command's `--mode`) wins, else the variable (trimmed) decides, else `disabled`; an unknown mode is an error that lists
the modes (`resolveRunMode` in `src/core/run-mode.ts`). `production-opt-in` is refused from the environment: it needs a
project's own opt-in and a production stage that consumes the engine, and no production consumes one of these four
yet. The engines' gate refuses every mode but `disabled` for ARCHIVE 001–003. With
`FAE_CHARACTER_DETAIL=validation`, QC computes the character plan of every cast member (check `character-detail-plan`)
and adds it to the run's `characters.json`; nothing is handed to a renderer. Preflight's `characters.detail` check is
an error only for `validation` with ARCHIVE 001–003, where that QC step would fail; otherwise it is information.

**Set by FAE, not by users.** These are read by the code but are not in `ENV_VARS`: FAE sets them for a child process
or a CI step, or a person sets them by hand for one diagnostic.
- `FAE_POSE_FILE`, `FAE_PARITY_PASSES`, `FAE_CYCLES_SPEC_MATERIALS`: set by the parity tool (`src/cli/parity.ts`) for
  the Blender process it starts (the pose file of the compared frame, the comparison passes, the spec materials).
- `FAE_CHAR_ITER`: set by hand to rebuild costume iteration 1 for side-by-side sheets (default 2;
  docs/character-visual/06-iteration-2.md).
- `FAE_CYCLES_BAKE_ONLY=1`: set by the foot-contact tool for Blender (`src/engines/cycles/bake.ts`) and by
  `tests/cycles-locomotion-blender.test.ts`: `render_contract.py` builds and keys the characters and measures their drawn feet
  (`report.footContact`) without importing the set or rendering (docs/engines/cycles.md).
- `FAE_GEN_EXPERIMENT`: set by hand for a scratch body-generation experiment
  (docs/character-system/C10_DEFORMATION_IMPROVEMENTS.md).
- `FAE_POWER_WORKERS`: set by `npm run power -- run` for the command it starts (docs/DEVELOPMENT.md, "Power by priority"):
  the parallel workers that its priority and the free memory allow. A `power run` inside that command sees by it that the
  command has had its turn.
- `FAE_REPOSITORY_PRIVATE`: set by the CI delivery job from the repository's visibility; the `github-artifact`
  transport reads it, and anything but `true` counts as public (ADR-041).

The delivery transports also read variables of the platform: `CLAUDE_CODE_REMOTE` (a cloud container of an agent
session: set unless empty, `0`, `false` or `no`) and `GITHUB_ACTIONS` (`true` on a CI runner); `local` refuses to
deliver on either. `github-artifact` runs only with `GITHUB_ACTIONS=true` and names the run from `GITHUB_RUN_ID`,
`GITHUB_SERVER_URL` and `GITHUB_REPOSITORY`.

## Production records

`projects/<id>/production.json` and the output catalogue are written under the record lock: a directory
`.fae-record-lock-<uid>` in the production's own directory (its real path), mode 0700, git-ignored, empty between
writes (`recordLockDir` in `src/pipeline/production.ts`). Every writer re-reads, changes and writes atomically under
it. The lock of earlier versions, `<tmpdir>/fae-records-<uid>`, is no longer read; let a run started by such a version
end before the record is written again (docs/KNOWN_LIMITATIONS.md).

## Series narrator

All episodes use the narrator in `config/series.json` (Kokoro `af_heart`, documentary treatment):
- the story engine writes it into new specs;
- `fae validate` warns when an episode uses a different voice.

Changing the series voice is a creative decision for the user.

## Secrets

The engine needs **no** secret to run: local models, procedural audio, no paid APIs. If the user ever approves
an external service, its key goes into the cloud environment's secret store or a local, git-ignored `.env`, and the
adapter reads it from `process.env`. Never commit it, log it or print it.
