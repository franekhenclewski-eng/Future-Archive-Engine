# ADR-042. Quality modes, downgrades, the render-configuration snapshot and MP4 metadata

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 9. No film of ARCHIVE 001–003 changes:
they opt into nothing this record adds (the validator refuses the opt-ins for them), and the new QC check passes for a
film whose only downgrade is its tier. What is new: every run resolves its render configuration once and records it with
a hash; every run records what it used that is not what was asked for (its **downgrades**) and QC checks them; a format
larger than the final tier is an **upscale** that a final run refuses; and a production may opt into `fae_*` MP4 tags
and a ProRes editing master.

## Problem

- A run's settings come from five places: the spec, the quality tier, `config/render.json`, environment variables and
  the command line. Nothing recorded them together. A film's record had the tier's profile hash and the spec hash, but
  not which backend each shot asked for, whether Cycles was switched on, on which device, whether the frames were kept,
  or which narration provider was asked for.
- What a run used that was not what was asked for was spread over log warnings and single QC checks (a fallback
  backend, a scratch voice), or not recorded at all. A film format larger than the tier's render size was scaled up by
  compose and nothing said so, even at final.
- A film carried no facts about itself in the file, only the comment tag: its project, run and configuration were only
  in sidecar files.
- There was no editing master: the only picture was the 8-bit 4:2:0 delivery encode.

## Alternatives

For the configuration record:

1. **Copy the inputs** (`config/render.json`, the environment, the options) into the run. The run's decisions (a shot's
   backend, the frame mode) would have to be derived again by whoever reads it, with the code of that day.
2. **One resolved object, each setting with its source.** Chosen.

For its hash:

1. **The values and their sources.** A setting given on the command line with the spec's own value would make the same
   film under another hash.
2. **The values only.** Chosen. The number of render workers is left out too: it changes the time a run takes, never
   what it makes.

For the film's tags:

1. **Embed them in every film.** Every film's bytes change, ARCHIVE 001–003's included: refused.
2. **Opt-in per production, refused for the protected productions.** Chosen.

For the editing master:

1. **Transcode it from the delivery film.** A generation of 8-bit 4:2:0 loss in the master: refused.
2. **A separate ffmpeg pass from the same inputs.** Decodes and filters everything twice.
3. **A second output of the same encode**, from a `split` after the composed picture's last filter. Chosen, on the
   condition that the film's bytes are the same with and without it (measured below). Had they differed, the master
   would have been made by alternative 2.

## Decision

### The render configuration

`src/pipeline/render-config.ts`. `resolveRenderConfig(spec, opts, { render, env })` is pure; the runner calls it once,
before the first stage. Schema `fae.render-config/1`, version `render-config@1.0.0`. Every setting is
`{ value, source }`, the source one of `spec`, `tier`, `config`, `env`, `cli` or `fixed`.

| Setting | Source |
|---|---|
| quality | `cli` (`--quality`) |
| Three.js tier profile (version, hash), render width and height, MSAA samples, ambient occlusion, depth of field, film encode preset | `tier` |
| format width, height, fps; upscale; delivery colour, metadata, outputs, poster time; the spec's voice; each shot's asked-for backend | `spec` (a shot without `render.backend`: `config`, `backends.default`) |
| Cycles profile, its content hash (`profileHash`, as `quality-snapshots.json` records it: every setting Blender gets from the profile), samples, denoising, motion blur; backends default; frame retention and disk reserve; what the tier's `frames.persist` says | `config` |
| Cycles switched on, Cycles device, cinematic identities | `env` when `FAE_CYCLES=1`, `FAE_CYCLES_DEVICE`, `FAE_CINEMATIC_IDENTITIES=1`, else `config` |
| frame mode, soundtrack, narration provider, workers | `cli` when given, else `config`, `fixed` or `spec` |
| aspect (9:16), bit depth (8-bit 4:2:0), Three.js denoising (not applicable) and motion blur (unsupported) | `fixed` |

- **Hash.** `hashOf('stable-strict', values, 16)` (docs/production/adr/ADR-049-canonical-hashing.md): the values of the
  settings, without their sources, the workers or the hash. The file read back hashes the same.
- **Where it goes.** `runs/<runId>/render-config.json` (the whole configuration and its hash), written at run start;
  `HistoryEntry.renderConfig = { version, hash }`; the catalogue entry's and the version manifest's `renderConfig`
  summary (version, hash, film size and fps, aspect, shots per backend, frame mode); and `render-config.json` in the
  version directory.
- **Reproducibility** is the 4-tuple (`specHash`, `renderConfig.hash`, `engine`, `encoder`), all four in the run's
  record and the catalogue entry.
- **Partly met: per-production sampling.** Sampling, denoising and motion blur are settings of the tier (Three.js) and of
  the Cycles profile the tier maps to, never of a production: no spec field changes them. The configuration records
  them; it does not choose them. A production that needs other values needs a new published tier or profile version.

### Downgrades

`downgradesOf(config, outcomes)` is pure: a downgrade is anything a run used that is not what was asked for, in this
order.

| Kind | When | requested → used |
|---|---|---|
| `quality-tier` | the run is below final | `final` → the tier |
| `backend-fallback` | a shot drawn by another backend than the one it asked for (one per shot) | `cycles` → `threejs`, with the reason the backend plan gave |
| `identity-model-skipped` | identities switched on, and a cinematic cast member of a shot Three.js drew has no built model | identity model → procedural stand-in |
| `narration-scratch` | the narration is not production narration, and the run overrode the spec's voice (`--narration`) or the spec's voice is a final provider that fell back. Never for a film with no narration (no narration line, or `--audio none`): it made no voice to fall back from, and QC's `narration` check reports it | the spec's voice → the provider and its tiers |
| `audio-none` | `--audio none` | `mix` → `none` |
| `frames-none` | the frames were streamed although the configuration keeps them for the tier | `png` → `none` |
| `master-skipped` | the spec asks for the master and the run did not make it | `master-prores@1.0.0` → `none` |
| `upscale` | the format is larger than the final tier renders, for the shots Three.js drew | the format → the tier size, upscaled |

The run collects the outcomes from its context (`runOutcomes`): the states of the shots its own render stage drew or
reused (a shot state of an earlier run says nothing about this one), the narration and soundtrack as the audio stage
recorded them, and the compose stage's master. `noteDowngrades` records the list on `HistoryEntry.downgrades` at run
start, after the render stage, in the compose stage (for the tags), in QC, in the register stage and when the run ends;
the last call has them all. The render report, the catalogue entry and the version manifest carry the same list.
A reason is tool text (the Blender paths a backend plan tried, an ffmpeg error naming the files it wrote), and the run's
record and the catalogue are committed files: a recorded reason is one line, with no local directory in it
(`withoutLocalPaths`, as the runner writes a stage's error) and at most 500 characters (`recordedDowngrade`).

No code path lowers a setting to finish faster. A downgrade is what an operator asked for (a tier, `--audio none`,
`--frames none`, `--narration`) or what a missing tool forced (a fallback backend, an identity model that could not be
built, a master that could not be made), and it is recorded.

### The QC check `downgrades`

`downgradesCheck` in `src/engines/qc/checks.ts`, run when the QC stage passes the run's downgrades:

- **pass** when there are none, and when the only one is the tier itself: the tier is already a context blocker of the
  report, and a draft must not turn `warn` for being a draft;
- **warn** otherwise, naming each one; it **blocks production readiness** at final for `backend-fallback`,
  `narration-scratch` and `audio-none`.

A QC run without the run's downgrades (a stage run on its own, the verdict-stability scenarios) has no such check.

### Upscale

Three.js draws every tier at its fixed size and compose scales the shots to the format. A format larger than the final
tier (1080×1920) is therefore scaled up at every tier, final included.

- The validator (`formatUpscaleIssues` in `src/engines/story/validate.ts`) reports it as a warning without a quality and
  below final, and as an error at final. `validateSpec(spec, { quality })` takes the run's quality; the runner's
  validate stage validates a final run once more at its quality (`assertValidAtQuality`), so a final run is refused
  before any work.
- Batch 1's 9:16 rule and the H.264 level 4.2 rule of the delivery encode (8,704 macroblocks a frame) already refuse
  most such formats. Only two even 9:16 formats above 1080×1920 pass both: 1098×1952 and 1116×1984. The tests use
  1116×1984.
- Cycles renders at the format's size scaled by its profile, so only the shots Three.js drew are recorded as upscaled.

### The spec's delivery options

`src/core/schema.ts`: `delivery` is a strict object of four optional fields.

| Field | Values | Rule |
|---|---|---|
| `color` | `legacy`, `bt709@1.0.0` | unchanged (refused for a protected production) |
| `metadata` | `fae-tags@1.0.0` | refused for a protected production: the tags change the film's bytes |
| `outputs` | `master-prores@1.0.0`, `hevc@1.0.0` | refused for a protected production; `hevc@1.0.0` refused everywhere, pending owner decision P6-O1; no output twice |
| `poster.at` | seconds, at least 0 | inside the film (the catalogue's poster frame) |

### MP4 tags `fae-tags@1.0.0`

With `delivery.metadata`, compose adds `-movflags +faststart+use_metadata_tags` and one `-metadata fae_<key>=<value>`
per tag after the comment. The mp4 muxer writes keys of its own only with `use_metadata_tags`, and the last `-movflags`
wins, so faststart is named again. Measured on ffmpeg 6.1.1: the tags round-trip in `format_tags` and the atoms stay
`ftyp, moov, free, mdat`.

| Key | Value |
|---|---|
| `fae_project` | the project id |
| `fae_run` | the run id |
| `fae_quality` | the tier |
| `fae_profile` | `<tier>@<version>#<hash>` of the Three.js tier |
| `fae_spec` | the spec hash |
| `fae_engine` | `<engine>+<git>`, `-dirty` for a working tree with changes |
| `fae_render_config` | `render-config@1.0.0#<hash>` |
| `fae_downgrades` | `none`, or `kind:[subject ]requested>used` joined by `;` (the downgrades known before the encode) |
| `fae_audio` | `mix` or `none` |
| `fae_color` | the delivery colour pipeline |

The film's validation (`validateVideo`, `expect.tags`) and QC's validation of the film expect the tags with these values;
the encoding record says `metadataTags: true` and the catalogue's film output `metadataEmbedded: true`.

### The editing master `master-prores@1.0.0`

With `outputs` naming it, compose splits the composed picture after its last filter (`split=2`) and encodes the second
copy with the preset (`prores_ks` profile 3, `yuv422p10le`, BT.709 tags, `pcm_s24le` 48 kHz, MOV) as a second output of
the same ffmpeg command: `final/<film>.master.mov`, encoded to `<master>.partial.mp4` (a name the run's temp sweep
knows) and renamed into place.

- The compose stage validates it against its preset (a strict decode and its SHA-256) and records it in
  `runs/<runId>/master.json` and in the run context.
- A combined encode that fails is followed by an encode of the film alone (the encode removes the master's partial
  file first); a master that fails its validation is removed. Either way the run records the `master-skipped` downgrade and the film goes on: the master is an extra
  output, never a reason to fail the film.
- The register stage puts it into the version directory (since 2026-12-22) as `<id>-v<NNNN>-master.mov`: a hard link of
  the working copy (a verified copy where there are none), checked against its preset and its SHA-256, and recorded as
  the output `master`. `fae catalogue verify`, the delivery package and the pruning treat it like the version's other
  files. The next compose of the film replaces or removes the working copy beside the film; the version keeps its own. A
  master that is no longer the validated one is left out, recorded in the version's `missing[]` and logged as a warning:
  the film is registered all the same.

### Defaults option H

The new-production defaults (`src/core/production-defaults.ts`) gain option H, `delivery.metadata = "fae-tags@1.0.0"`,
in profile `new-production@1.2.0` (options A–H). Profile `new-production@1.1.0` (A–G) stays known, so a spec that
recorded it still validates. The master is not a default: ProRes 422 HQ is an intra-frame 10-bit codec, many times the
film's size per version, so it is a decision per production.

### The register stage

- The film registered must be the film the compose stage validated: the run context carries its SHA-256, and the
  journal's `validation.json` is only the fallback.
- `render-config.json` and `render-report.json` are mandatory in the version directory: the run journal is lost with the
  container, so without them the version would carry a hash and nothing it is the hash of. A missing
  `render-config.json` is written again from the run context; a missing render report refuses the registration (a
  permanent error), before a version number is reserved. The runner writes the report just before the register stage; a full disk that
  stops that write interrupts the run (resumable once space is freed), as a full disk does anywhere else, rather than
  letting the register stage end it failed.

## Consequences

- ARCHIVE 001–003: no byte changes (no opt-in is possible), and with the committed configuration no verdict changes from
  the new check: their drafts' only downgrade is the tier, and a scratch narration override already makes the narration
  check warn and block. Each run record and version gains the configuration reference and the downgrades.
- A new production made with the defaults carries its facts in the film itself.
- A final run of a format larger than 1080×1920 is refused before any work, where it was silently upscaled.
- A version directory holds two more small JSON files, and the editing master when the spec asks for one: its bytes stay
  on disk as long as the version does (a draft's until it is pruned, a final's for good).

## Evidence

- `tests/compose-master.test.ts`: on the two-shot test-pattern fixture (72×128), the film's SHA-256 is the same with and
  without the master for the review encode, the delivery encode and a film without a soundtrack; the master validates as
  `master-prores@1.0.0` (ProRes HQ `apch`, `yuv422p10le`, `pcm_s24le`, brand `qt  `). The compose stage records the
  master and the tags, and skips a master it cannot make.
- `tests/video-validation.test.ts`: the tags round-trip with `use_metadata_tags` and faststart; without the flag the
  muxer drops them; a ProRes 422 (profile 2) file is not the master.
- `tests/render-config.test.ts`, `tests/downgrades.test.ts`, `tests/validate-delivery-outputs.test.ts`,
  `tests/register-stage.test.ts` (the master in the version directory, kept when the next compose removes the one
  beside the film) and `tests/stage2-decisions.test.ts`: the rules above.

## Differences from the plan

- **Option H, not G.** The plan names the defaults option G; G is the bloom clamp already, so the option is H, in a new
  profile version.
- **No `fae_version` tag.** The catalogue version is allocated in the register stage, after the film is encoded and
  validated (docs/production/adr/ADR-040-output-catalogue.md); a tag cannot name it without a second encode. `fae_run`
  links the film to its version through the catalogue.
- **The master was beside the film only, until 2026-12-22.** The catalogue's registration had no input for it, and the
  version named the master in its limitations; it now holds the master (above).
- **Upscale definition.** "Larger than the tier's render size" would make every draft an upscale (every draft is smaller
  than its format), which the tier downgrade already says. An upscale is a format larger than the final tier renders.
- **`validateSpec` takes a quality.** The validate stage (another package's file) validates without one, so the runner
  validates a final run once more at its quality.
- **The QC check runs only with the run's downgrades**, so the verdict-stability scenarios, which pass none, keep their
  check list.
