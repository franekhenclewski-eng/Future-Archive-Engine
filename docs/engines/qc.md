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

## Dependencies

audio (loudness, voice tiers), editing (layout boxes), story (critique), models (Whisper ASR for intelligibility),
lib/media, core (`imageQc` and `lightingQc` thresholds in style.ts). Env: `FAE_OFFLINE` (ASR skipped with a WARN if the model is not
cached).

## Errors and logging

A check that cannot run reports WARN with the reason instead of passing silently. Checks are never disabled to
get a green report.

## Tests

`tests/pipeline-v2.test.ts` (exposure, framing, dead-air analysis), `tests/lighting-qc.test.ts` (lighting intent,
subject readability, insert clipping), `tests/narration-qc.test.ts`, `tests/framing.test.ts`, `tests/audio.test.ts`.

## Changelog

- 2.5.0 — a production run's QC reports its characters (Stage III Part VI, global stage 4; the hook of
  docs/production/CONTINUITY.md): `character-contract` (the render stage's preparation record), `continuity`
  (`continuityCheck` over the run's shot states with the models the render stage passed to the runtime, and the set
  hashes and poses of `continuity.json` when it was resolved for the same spec and runtime bundle) and, only with
  `FAE_CHARACTER_DETAIL=validation`, `character-detail-plan`. Computed in `src/pipeline/character-qc.ts`; each is `pass`
  or `fail` (a refused record, a violated invariant, a plan that cannot be computed), never `warn`. The engine's own
  checks and its contract are unchanged.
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
