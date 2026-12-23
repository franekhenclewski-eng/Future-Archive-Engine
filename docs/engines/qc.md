# Quality-control engine

**Purpose.** Measure a composed film and report. Three separate verdicts, never merged:

1. **Technical QC** — PASS / WARN / FAIL per check (`report.status`).
2. **Production readiness** — `ready-for-review` or `blocked` with blockers (e.g. scratch narration).
3. **Approval** — never set by QC. Only the user approves a film (`approve <id> film`).

## Public interface (`src/engines/qc/index.ts`)

| Export | Input → output |
|---|---|
| `runChecks(q: QcInputs)` | final MP4 + spec + timeline + cues + subtitle boxes + framing samples → `CheckResult[]` |
| `productionBlockers(results)`, `overallStatus(results)` | readiness and technical status |
| `summarize`, `writeReport`, `makePreviews` | `output/<id>/qc/report.json`, `report.md`, preview frames, contact sheet |
| `validateVideo(file, expect, opts)` | an encoded file, its preset (`VIDEO_EXPECTATIONS`) and the film it must be → `VideoValidation`: the fourteen checks of `VIDEO_CHECKS` and the facts they read (`video-validation@1.0.0`, ADR-039); never throws for a bad or missing file |
| `validationSummary`, `validationProblems`, `mp4Atoms`, `halfSize` | the one-line summary a run record keeps, the failed checks as text, the MP4 atom scan, half a size in even pixels |
| `cameraContinuity(samples, opts)`, `rotationAngleDeg` | the camera of every frame of one shot → camera-jump findings (report-only: docs/production/VISUAL_QC.md section 4) |
| `alphaStats(pngFiles)`, `alphaShare`, `readAlpha` | kept RGBA frames → per frame, the share of pixels with alpha below 255, and the worst frame (report-only: VISUAL_QC.md section 5) |
| `footContactCheck(spec, shotStates)`, `footContactIssues` | the feet of every shot with characters, from the measurement its backend recorded → the `foot-contact` check ([../FOOT_CONTACT.md](../FOOT_CONTACT.md#production-qc-foot-contact)) |
| `VISUAL_QC_COVERAGE`, `CARRYOVER_COVERAGE`, `CARRYOVER_REGISTERS`, `CARRYOVER_DIR` | data only (`coverage.ts`): the visual QC coverage map and the registers of the Part V carryover items |

## Dependencies

audio (loudness, voice tiers), character (foot-contact limits and summary), editing (layout boxes), story (critique), models (Whisper ASR for intelligibility),
lib/media, core (`imageQc` and `lightingQc` thresholds in style.ts). Env: `FAE_OFFLINE` (ASR skipped with a WARN if the model is not
cached).

## Errors and logging

A check that cannot run reports WARN with the reason instead of passing silently. Checks are never disabled to
get a green report.

## Tests

`tests/pipeline-v2.test.ts` (exposure, framing, dead-air analysis), `tests/lighting-qc.test.ts` (lighting intent,
subject readability, insert clipping), `tests/narration-qc.test.ts`, `tests/framing.test.ts`, `tests/audio.test.ts`.
Encoding validation and the checks built on it: `tests/video-validation.test.ts`, `tests/qc-verdict-stability.test.ts`
(no verdict moved by the re-based checks), `tests/qc-report-atomic.test.ts`, `tests/downgrades.test.ts`,
`tests/qc-thumbnail.test.ts`. Report-only checks and the coverage map: `tests/camera-continuity.test.ts`,
`tests/alpha-stats.test.ts` (decoding cases skipped without ffmpeg), `tests/visual-qc-coverage.test.ts`. The character
checks a production run adds (computed outside this engine): `tests/character-qc.test.ts`,
`tests/qc-stage-characters.test.ts`. The feet and `frames-deterministic`: `tests/foot-contact-check.test.ts`.

## Changelog

- 2.6.0 + contract 1.4.0 — Stage III Part VI (global stage 4), P0 locomotion: the `foot-contact` check, called by the QC
  stage on every film for both renderers. It fails and blocks a value over the owner's limits (`FOOT_CONTACT_LIMITS`),
  a discontinuity (also of a boot or toe box that leaves its bone), an unexplained lock loss, a difference between
  sequential and single-frame renders, a swinging foot that is dragged over the floor (5 mm), a boot, an ankle or a
  leg that is not drawn where the plan has it on the measured body (contact metrics 2.7.0), a
  planned flight that is not one, a time without a stance that is no planned flight, a
  shot with characters that has no measurement, a measurement by other metrics (`CONTACT_METRICS_VERSION`) or for
  another renderer than the one that drew the shot, a shot drawn with another locomotion than 2.0.0, and anything the
  measurement could not see (the detail names it).
  `runChecks` adds the warning `frames-deterministic` when a shot's record names frames that drew differently when
  they were rendered again; a film without one has no such line. The coverage map names it for contact discontinuities
  and for feet against the floor. New dependency: character.
- 2.5.0 — Stage III Part VI (global stage 4). Contract unchanged (the new exports are additive).
  - WP6 (ADR-039): one `validateVideo` of the film gives the facts the `format`, `duration`, `decode` and
    `av-container` checks read, and each keeps its own rule; the `shots` check reads each intermediate's frame count the
    same way (no decode). Three new checks, never blocking: `faststart`, `colour` and `metadata` (PASS when the file is
    as its preset and spec declare it, WARN on a mismatch or "not checked" when the check could not run). A film made
    with `--audio none` (`QcInputs.audio.present: false`): the `format` check expects no audio stream, and `loudness`,
    `av-container`, `av-structural`, `av-measured`, `caption-sync`, `narration`, `intelligibility` and
    `audio-dead-air` become a blocking WARN "not applicable: no audio (<reason>)"; `report.md` says "Audio: **none**"
    and the previews have no waveform (an earlier one is removed). `report.json` and `report.md` are written
    atomically, and the previews are rendered into a temporary folder and renamed over the old files.
  - WP9 (ADR-042): the `downgrades` check (`QcInputs.downgrades`): PASS with none or with only the quality tier,
    otherwise WARN naming each one, blocking at final for `backend-fallback`, `narration-scratch` and `audio-none`
    (`DOWNGRADES_BLOCKING_AT_FINAL`). `QcInputs.tags` (the opt-in `fae_*` tags) feeds the `metadata` check.
  - Q1: the thumbnail frame stays inside its shot (`thumbnailFrame`: 30 frames into the sixth shot, never past that
    shot's last frame). Before, a last shot of 30 frames or fewer put the frame past the film's end, ffmpeg wrote no
    file and the QC stage failed.
  - X6: new exports from `coverage.ts` (`VISUAL_QC_COVERAGE`, `CARRYOVER_COVERAGE`, `CARRYOVER_REGISTERS`,
    `CARRYOVER_DIR`), `camera-continuity.ts` (`cameraContinuity`, `rotationAngleDeg`) and `alpha.ts` (`alphaStats`,
    `alphaShare`, `readAlpha`), and the two report-only checks (docs/production/VISUAL_QC.md): they measure and give
    no verdict, and production QC does not call them (`cameraContinuity` runs in the continuity resolver,
    `src/cli/continuity.ts --resolve`).
  - X17: a production run's QC reports its characters: `character-contract` (the render stage's preparation record),
    `continuity` (`continuityCheck` over the run's shot states with the models the render stage passed to the
    runtime, and the set hashes and poses of `continuity.json` when it was resolved for the same spec and runtime
    bundle) and, only with `FAE_CHARACTER_DETAIL=validation`, `character-detail-plan`; computed in
    `src/pipeline/character-qc.ts`; each is `pass` or `fail`, never `warn`; the engine's own checks and contract
    unchanged.
  - Close-out (W27): `summarize` names the film as records do (`QcReport.file`: relative to the checkout, or
    `$FAE_OUTPUT_DIR/…`), not by its absolute path, and no other text of the report (a check's detail and data, the
    previews) names a local directory. No check, verdict or threshold changes.
- 2.4.1 — the `format` check's title names the spec's own format, `Delivery format (H.264/AAC, <width>x<height>,
  <fps> fps, <aspect>)`, instead of the fixed "1080x1920, 30 fps, 9:16" (Stage III Part VI, global stage 4;
  audit PP-D5); a film of another format used to pass under that title. With the default format the title is unchanged,
  and what the check measures is unchanged.
- 2.4.0 — intentional-effect declarations (`applyDeclarations`, `QC_DECLARABLE_CHECKS`; decision D6): a matching
  finding becomes `intentional`, keeps its measurement and still asks for review; hard failures are never
  reclassified. Contract unchanged (additive).
- 2.3.0 + contract 1.3.0 — `compareRenders` measures silhouettes on object-ID mattes when both sides have one
  (`method: 'matte'`) and keeps the plate mask as a diagnosis (`segmentation`, `geometry`, `shading`);
  `setLuminanceRatio` for the set around the character (lighting experiments).
- 2.2.0 + contract 1.2.0 — `compareRenders` (`parity.ts`): cross-renderer parity metrics on a frame and its plate per renderer — silhouette IoU, luminance ratio, Lab ΔE of the mean colour, surface detail, highlights, cast shadow, and the same in the head region (visor/helmet). Provisional limits in `PARITY_LIMITS`, reported with every result.
- 2.0.0 — per-shot exposure, scene integrity, character framing, story critique, dead air; readiness separate.
- 2.0.0+contract 1.0.0 — public entry.
- 2.1.0+contract 1.1.0 —
  - `narration-lines` check: every line is classified ok / unclear / missing / truncated / duplicated / misassigned;
  - `caption-sync` check: caption cues against narration timing;
  - framing honours each character's framing intent (required / optional / offscreen);
  - exposure judged against `lighting.intent`: a low-key shot passes dark while its subject reads (subject-window
    contrast and highlight); insert shots are checked for clipped document/screen detail; high-key tolerates more
    clipped white;
  - new exports: `lumaStats`, `subjectWindow`, `centreClipped`, `pickSubject`, `EXPOSURE_ACCEPTED`,
    `intentionalUniformWindows`, `classifyNarrationLine`, `captionSyncIssues`.

## Versioning and rollback

- Implementation version and contract version live in `src/engines/qc/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/engines/qc/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/engines/qc` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
