# ADR-039. Encode presets, video validation, encoder provenance, licence position and the audio boundary

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 6. A film made as before keeps its bytes
and its QC verdict (measured, see "Evidence"). What is new: every encode has a named, versioned preset; the composed
film is validated before QC (a failure gives one re-encode, then the run fails); QC has three more checks, which pass
when the file is what it declares; QC's report and previews and the captions beside the film are replaced, never
rewritten in place; and `--audio none` makes a film without a soundtrack, which can never be approved.

## Problem

- The ffmpeg arguments of the intermediates, the review and delivery films and the soundtrack were unnamed constants.
  A film did not record which ffmpeg build and which arguments made it, and nothing stopped a later edit of an argument
  from silently changing the bytes of every later film.
- Nothing checked the encoded film against what it should be before QC, and QC did not look at the container itself: a
  copy cut off in the middle of `mdat` still probes when `moov` comes first, a film without faststart, without colour
  tags or beyond the H.264 level it declares passed every check.
- `writeReport` rewrote `report.json` and `report.md` with `fs.writeFileSync`, `makePreviews` let ffmpeg overwrite the
  previews (`-update 1`) and the compose stage copied the captions over `<film>.srt` with `fs.copyFileSync`: each on the
  same inode, so a hard-linked copy of an earlier run's file (a delivery package, a registered version) changed under
  whatever held it.
- `--audio none` was refused (ADR-044 put the guard in), the composition required a mix, and QC failed a film without
  an audio stream.
- The licence position of the GPL encoders inside the system ffmpeg was implicit.

## Alternatives

1. **Keep the constants and let QC alone judge the film.** No change; a bad encode is found only after the slowest
   checks, and nothing names the encode.
2. **An external validator** (MediaInfo, MP4Box). A new system dependency for what ffprobe, the atom headers and a full
   ffmpeg decode already show.
3. **Presets as data, one validator, used after compose and in QC.** Chosen.

For the audio boundary:

1. **A silent soundtrack** when there is no mix. Rejected: it invents audio, and every audio check would pass on a
   track that is not the film's sound.
2. **No audio automatically** when narration cannot be made. Rejected: a missing voice model is a preflight error with
   remedies, never a silent film.
3. **An explicit `--audio none`**: no audio stream at all (`-an`), and every check of the sound "not applicable" and
   blocking. Chosen.

## Decision

**Encode presets** (`ENCODE_PRESETS` in `src/lib/media/encoding.ts`). An id is `<name>@<semver>`; a preset's arguments
never change under one id (a change is a new version). The four presets in use hold the arrays every film was made
with before (`tests/encoding-presets.test.ts` pins them byte for byte):

| Preset | Arguments | Use |
|---|---|---|
| `intermediate@1.0.0` | `INTERMEDIATE_ARGS`: x264 medium CRF 12, yuv420p, tune grain, untagged | default (shot intermediates) |
| `delivery-h264@1.0.0` | `DELIVERY_VIDEO_ARGS`: x264 slow CRF 22, High@4.2, tune film, faststart, BT.709 tags, tv range | default (final films) |
| `review-h264@1.0.0` | `REVIEW_VIDEO_ARGS`: the delivery settings with veryfast CRF 23 | default (draft, preview, high films) |
| `audio-aac@1.0.0` | `DELIVERY_AUDIO_ARGS`: native AAC-LC 256 kb/s, 48 kHz, stereo | default (every MP4's soundtrack) |
| `preview-h264@1.0.0` | `scale=trunc(iw/4)*2:trunc(ih/4)*2:flags=lanczos`, x264 medium CRF 28, High@3.1, yuv420p, faststart, BT.709 tags; AAC 128 kb/s | derived (a registered version's review copy) |
| `poster@1.0.0` | one RGB PNG at full size, at `delivery.poster.at` s or 40 % of the film | derived |
| `master-prores@1.0.0` | `prores_ks -profile:v 3 -vendor apl0 -pix_fmt yuv422p10le`, BT.709 tags, MOV, PCM s24le 48 kHz | opt-in; refused for the protected productions |
| `hevc@1.0.0` | `libx265 -crf 24 -tag:v hvc1 -profile:v main`, faststart, BT.709 tags | refused (`encodePreset` throws) until owner decision P6-O1 |

`filmPresetId` maps a run to its film preset (delivery for final, review otherwise). The derived and opt-in presets are
data for the packages that derive and opt in; nothing here encodes with them.

**Validation** (`validateVideo(file, expect, opts)` in `src/engines/qc/video.ts`, version `video-validation@1.0.0`).
`VIDEO_EXPECTATIONS` holds, for every preset that makes a file, its container and brand, whether faststart is required,
the video codec, profile, level rule, pixel format and tag, its soundtrack (`AAC_AUDIO` for the MP4 presets), its colour
tags, its size (the film's, or half of it for the preview) and whether a comment tag is required. The call gives the
film it must be (size, frame rate, timeline length and allowed range, frame count, `audio: mix|none`, the declared colour
pipeline, opted-in tags, the recorded SHA-256). Fourteen checks, each `pass`, `fail` or `skipped`:

| # | Check | Rule |
|---|---|---|
| 1 | container | ffprobe reads it with the preset's format; the top-level atoms (`mp4Atoms`: 32-bit and 64-bit sizes, size 0 to the end) parse to the end of the file; the first is `ftyp` with the preset's brand |
| 2 | faststart | `moov` before `mdat` where the preset requires it (delivery, review, preview, HEVC); skipped otherwise |
| 3 | codec | exactly one video stream with the preset's codec, profile, level (`= 42` delivery/review, `≤ 31` preview), pixel format and tag; an H.264 stream must fit the level it declares (frame and rate macroblocks, `H264_LEVELS`) |
| 4 | resolution | the film's size (or half of it), SAR 1:1, DAR of that size |
| 5 | fps | r and average frame rate within 0.01 |
| 6 | duration | within one frame of the timeline and inside the allowed range |
| 7 | frames | the frame count equals the timeline's (decoded, or the container's without a decode) |
| 8 | decode | `strict`: `ffmpeg -v error -xerror -i <file> -map 0 -f null -` exits 0 with nothing on stderr and every stream decodes frames; `qc`: the decode QC has always run, with its rule; `none`: skipped |
| 9 | audio | `mix`: exactly one stream as the preset's soundtrack; `none` (or a preset without audio): no audio stream |
| 10 | sync | video starts within 1 ms, audio within 30 ms, lengths within 50 ms (QC's measured sync stays in `av-measured`) |
| 11 | colour | the preset's tags (BT.709 matrix, primaries and transfer, tv range); the detail says that the pixel matrix is not in the tags (legacy and `bt709@1.0.0` carry the same ones) |
| 12 | metadata | the comment tag where required; opted-in tags with their recorded values |
| 13 | playback | the automated part: fails with any of checks 1–4 or 8; skipped without a full decode; real playback on a device is confirmed by a person |
| 14 | integrity | streaming SHA-256 compared with the recorded value: pass or fail only against one; with the hash asked for (`opts.hash`) and no recorded value, skipped, the computed hash in the detail and the facts |

`ok` means no check failed; a skipped check never counts as a pass of what it would check. `validateVideo` never throws
for a missing or unreadable file (the container check fails), only for an unknown preset. The facts it keeps (the
ffprobe streams and format, the atoms, the decode result, the hash) name no local directory: ffprobe's `filename` is
dropped, and a tool's message (the decode's stderr, a probe error, an unreadable atom header) names the file by its base
name, any other local directory as `withoutLocalPaths` writes it. `VIDEO_EXPECTATIONS` is frozen to its last field: a
changed rule is a new `VIDEO_VALIDATION_VERSION`.

**After compose** (`src/pipeline/stages/compose.ts`). The composed film is validated with the strict decode and its
SHA-256 (the hash is a fact here: nothing is recorded yet to compare it with, so `integrity` is skipped). A failure is
logged, the film is moved aside to `<film>.invalid.mp4` and encoded once more (the encode writes `<film>.partial.mp4` and
renames it), so a run stopped during the second encode, or a second encode that fails, leaves no film that failed its
validation as the film. A valid second encode removes the first one's file; a second failure moves its file aside too and
fails the stage with a permanent error. Either way the run keeps `evidence.video = {ok, at}` (`REQUIRED_EVIDENCE` in
`src/pipeline/evidence.ts` now names `qc` and `video`), the whole validation in `runs/<runId>/validation.json` and the
encoding record in `runs/<runId>/encoding.json`. The context carries both (`ctx.composed`), and `composedOutput(ctx)`
gives the register stage what `HistoryEntry.output.encoding` and `.validation` keep. The two journal files are evidence,
not authority: one that cannot be written is logged as a warning and never fails, or re-encodes, a validated film.

**Encoder provenance** (`EncodingRecord` and `encodingRecord` in `src/lib/media/encoding.ts`): the ffmpeg version line,
the hash of its build configuration, the licence that configuration implies, the binary as configured, the video and
audio presets, the encoder arguments (no input, graph or output path), the colour pipeline, whether tags were embedded,
and the distinct encoders of the shot intermediates where a shot recorded one (kept frames do; a streamed shot records
none, so `intermediates` is then absent).

**QC re-based** (`src/engines/qc/checks.ts`). One `validateVideo` call (decode mode `qc`) gives the facts of the `shots`
(an intermediate's container frame count, no decode), `format`, `duration`, `decode` (the same ffmpeg and ffprobe
commands as before) and `av-container` checks. Each keeps its id, its rule, its detail text and its data. The format
title stays data-driven (batch 1 made it so). Three checks are added after `av-container`, never blocking and `pass`
with the detail when the file is what it declares, so a film made as declared keeps its verdict: `faststart`, `colour`
(on a legacy film: "legacy pipeline; matrix not verifiable from tags") and `metadata` (without opted-in tags: "sidecar
only"). They warn only on a mismatch, or when they could not be checked.

**QC files replaced, not rewritten** (`src/engines/qc/report.ts`, the compose stage). `writeReport` writes both files
atomically (a temporary file renamed over the old one; the same bytes as before). `makePreviews` renders the contact
sheet, thumbnail and waveform with the same ffmpeg arguments into a temporary directory beside them and renames them
over the old ones only when all are made. The captions are copied to a temporary file and renamed over `<film>.srt`.

**Audio boundary** (`AudioSource` in `src/engines/editing/compose.ts`):
`{kind: 'mix', file, sampleRate: 48000, channels: 2}` or `{kind: 'none', reason}`. `composeArgs` builds the arguments:
with the mix exactly those of every earlier film (`tests/compose-audio.test.ts`); with none, no audio input, map,
`-af` or AAC arguments, and `-an`. `audioFile` stays as the shorthand for a mix. `--audio none` is honoured only when
the operator gives it; any other value than `mix` or `none` is refused before any work
(`assertAudioOptionsAvailable`, now a validator). With it (`src/pipeline/stages/audio.ts`): no soundtrack is built; the
run records `audio: {present: false, reason: "requested with --audio none"}` and narration
`{provider: "none", tiers: [], production: false}`; the cue sheet becomes empty (no sound of an earlier run is reported);
the captions have no narration lines (graphics are still burned in); the film has no audio stream. QC
(`src/pipeline/stages/qc.ts`) expects no audio stream in `format` (title "Delivery format (H.264, no audio, …)"),
reports `av-container`, `loudness`, `av-structural`, `av-measured`, `caption-sync`, `narration`, `intelligibility` and
`audio-dead-air` as a blocking WARN "not applicable: no audio (requested with --audio none)" (`av-structural` too: an
empty cue sheet would pass it without checking anything), makes no waveform (and removes an earlier
one), and states the absence in the report's context and `report.md`. A silent film is therefore never ready for
review and never approvable.

**Licence position.** The system ffmpeg (Ubuntu 7:6.1.1-3ubuntu5: `--enable-gpl --enable-libx264 --enable-libx265`, no
`--enable-nonfree`) is GPL-2.0-or-later. It is started as a separate process (`ffmpegBin()`, `FAE_FFMPEG`), never
bundled or linked, and every encoding record names its build. libx264 stays the default H.264 encoder (there is no
GPL-free H.264 encoder in this environment); `prores_ks` is native FFmpeg code and opt-in; libx265 stays refused until
the owner decides (P6-O1, recorded by the final package in the Part VI decisions document). Codec patents (H.264, HEVC,
AAC) are not verified: a documented limitation, not an engineering decision of this package.

## Reasons

- Named presets make an argument change visible (a new id) and let every record say what made a film.
- Validating right after compose stops a broken encode before the slowest checks and before anything registers it; the
  one re-encode covers a transient failure, the second failure is not transient.
- Re-basing QC on the same facts without moving a rule keeps every verdict (the gate below) while the container-level
  findings reach QC as non-blocking checks.
- A rename gives a new inode, so every copy that shares the old one keeps its bytes; a temporary directory keeps the
  previews' file names, so ffmpeg writes exactly the same bytes as before.
- `-an` is the only honest silent film: no stream, no invented sound, and QC says so in every check that would judge it.

## Consequences

- A film made as before is byte-identical, and so is its QC verdict (see "Evidence"). The report has three more checks.
- Compose takes longer: a full decode, an ffprobe frame count and a SHA-256 of the film. Measured on the testbed draft
  (5.4 s, 1080x1920): the compose stage took 5.9 s instead of 4.2 s. For a 43 s film the extra time is proportional
  (about 13 s, estimated, not measured).
- A film that fails its validation now fails the run at compose (twice encoded), where before it failed later in QC or
  was not caught. Its `<film>.invalid.mp4` stays beside the film's path until a later failure replaces it or a cleanup
  removes it; so does the temporary directory of previews whose process was killed (`.previews.<owner>.fae-tmp`; an
  error removes it). The cleanup sweep of the resources package (ADR-043) should name both.
- A shot or film that ffprobe cannot read gives a failing QC check instead of an exception that ended the QC stage.
- `HistoryEntry.output.encoding` and `.validation` are filled by the register stage (`src/pipeline/stages/register.ts`,
  a later package's file) from `composedOutput(ctx)`. Until it does, the run journal and the context hold them.
- The preview preset (High@3.1) holds 540x960 up to 52 fps; the preview of a 60 fps film breaks the level, and
  `validateVideo` reports it: the package that derives previews must lower the preview's rate or raise its level.
- A ProRes master in MOV keeps no colour range (ffprobe reports `unknown` although `-color_range tv` is passed); its
  expectation does not check the range.
- The `--audio none` run records the audio stage as `done` (the runner records stage statuses); the downgrade of kind
  `audio-none` and the `fae_audio` tag belong to the quality-modes package (ADR-042).

## Evidence

- `tests/encoding-presets.test.ts`, `tests/video-validation.test.ts`, `tests/compose-audio.test.ts`,
  `tests/compose-stage.test.ts`, `tests/qc-report-atomic.test.ts` and `tests/qc-verdict-stability.test.ts`.
- The verdict gate: the same two-shot film, composed by the production compose, checked in three contexts (an
  unapproved draft with the narration overridden to the scratch voice, an approved draft, a final film), gives on the
  code before this package and after it the same status for every earlier check, the same overall verdict and the same
  production blockers; the three new checks pass.
- The testbed draft (`testbed-temporal-reference`, scratch copy, `--quality draft`) before and after this package:
  the same film SHA-256, the same shot files and mix, the same QC status for every earlier check and the same blockers;
  the new checks pass and the run keeps `evidence.video.ok = true`. With `--audio none`: a film with one video stream
  (the same video bitstream as the film with the mix), `audio: {present: false}`, the blocking "not applicable" checks,
  production readiness blocked.
- Measured again after the review fixes (the same testbed, both trees run from scratch output directories): the film
  made by the code before this package and the film made after it have the same SHA-256, and so do their shot files
  and mix; every earlier QC check has the same status, title and detail, with the same overall verdict and blockers;
  two runs with the mix gave the same film. In `validation.json` every check passes but `integrity`, skipped with the
  computed hash. With `--audio none`: one video stream whose copied bitstream has the same MD5 as the film with the
  mix, the eight blocking "not applicable" checks (`av-structural` included), no waveform, readiness blocked, and
  `evidence.video.ok = true`.

## Differences from the plan

- `EncodingRecord` is declared in `src/pipeline/production.ts` (work package 1) and, with the same shape, in
  `src/lib/media/encoding.ts` with its builder: the media library may import only the core, never the pipeline. A test
  assigns one to the other.
- The plan has the compose stage write `output.encoding`. The runner replaces `entry.output` with the register stage's
  result when the run finishes, and the register stage belongs to a later package, so the compose stage keeps the record
  on the context and in the journal and gives the register stage `composedOutput(ctx)` to spread.
- QC's re-based checks read their facts from `validateVideo`; their rules are QC's own (the validator's stricter rules,
  such as the level, reach QC only through the new non-blocking checks and the validation after compose).
- The strict decode adds `-hide_banner -nostdin -nostats` to the plan's command, so an empty stderr means no error.
- `audio-aac@1.0.0` makes no file, so it has no entry in `VIDEO_EXPECTATIONS`; the MP4 presets name its expectation
  (`AAC_AUDIO`).
- A check that was not run is `skipped`, never a pass.
