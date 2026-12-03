# Changelog

Release notes for the repository. Each engine also keeps its own changelog in `docs/engines/<id>.md`;
`npm run fae -- engines` shows the current engine versions. Versions follow SemVer.

## 0.3.0 — architecture reorganization and production readiness (unreleased)

### Architecture
- Source tree reorganized into `core / lib / integrations / engines / pipeline / cli`. Moves:
  - `src/story` → `src/engines/story`;
  - `src/3d` → `src/engines/render`;
  - `src/animation` → `src/engines/character`;
  - `src/audio` → `src/engines/audio`;
  - `src/editing` → `src/engines/editing`;
  - `src/quality` → `src/engines/qc`;
  - `src/audio/models` and the ASR code → `src/integrations/models`;
  - `src/rendering/ffmpeg.ts` → `src/lib/media`.
- Engine manifests with an implementation version, a contract version and `dependsOn` ranges; public `index.ts`
  entry points; registry and compatibility check (`fae engines`). Each run records every engine's version.
- Four import cycles removed. `tests/architecture.test.ts` enforces boundaries, entry points and no cycles.
- Configuration separated from code: `config/series.json`, `config/engines.json` (zod-validated), `.env.example`,
  `fae config`.
- Render cache keyed by the hash of the built runtime bundle (the build is deterministic), so unrelated edits no
  longer re-render shots.

### Repository
- CI (`.github/workflows/ci.yml`): static checks, unit tests, integration/render smoke tests, and a manual draft
  film job. Approval is never automated.
- Prettier formatting; the compiler fails on unused code; Markdown link and doc-path checks.
- Dependency inventory and licence allow-list (`npm run deps:report`, `docs/DEPENDENCIES.md`).
- `overrides` pin patched `sharp` (0.35.6) and `tar` (8.1.2): `npm audit` reports 0 vulnerabilities.
- Root docs moved to `docs/`. New: `DEVELOPMENT.md`, `TESTING.md`, `CONFIGURATION.md`, `DEPENDENCIES.md` and
  `docs/engines/*.md`.
- Removed the `produce:archive-001` npm script, which approved the script by itself.

### Story
- One series narrator (`config/series.json`). The validator warns when an episode's voice differs.
- The ARCHIVE 002 draft voice changed from `af_bella` to the series voice `af_heart`. Its script is not approved
  yet.

## 0.2.0 — production upgrade

- **Narration:** Kokoro-82M neural narration; recorded takes aligned with local Whisper; voice tiers in QC; ASR
  intelligibility check.
- **Characters and sets:**
  - character system v2: anatomy, hands, outfits, helmets;
  - a modular kit and six new sets.
- **Rendering:** GTAO, depth of field and reflections.
- **Story engine v2:** nine structures, five worlds, critique and scoring.
- **Audio v2:** 39 SFX, set acoustics, four music cues.
- **Pipeline and QC v2:**
  - pipeline v2: visual-only cache keys, verified cache, retries, memory-aware workers, timing;
  - QC v2: exposure, framing, scene integrity and dead air; production readiness kept separate from technical QC.

## 0.1.0 — first production engine

- Spec, validator and timeline.
- Three.js runtime in headless Chromium.
- Procedural characters, audio and captions.
- Composition, QC and a resumable pipeline.
- ARCHIVE 001 — THE LAST SIGNAL.
