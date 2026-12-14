# Testing and verification

Verification has five levels. They answer different questions and are never merged into one "OK".

| Level | Question | How | Where |
|---|---|---|---|
| 1. Static | Does it compile? Is it formatted? Are the engines compatible? | `npm run typecheck`, `npm run format:check`, `npm run fae -- engines` | CI `static-and-unit` |
| 2. Unit and architecture | Are pure functions, contracts, boundaries and docs right? | `npm test` (vitest) | CI `static-and-unit` |
| 3. Integration and render | Do the projects validate? Does the runtime build? Do a draft still and a draft shot render? | see the CI job | CI `integration-render` |
| 4. Production-quality verification | Does a whole film pass technical QC, and is it production-ready? | `npm run fae -- produce <id> --quality draft\|preview\|final`, then `output/<id>/qc/report.md` | manually, or the `draft-film` CI job (draft + scratch voice: a pipeline check, never a production-ready film) |
| 5. Human approval | Is the script right? Is the film good? | a person reads `script.md` and watches the MP4, then runs `fae approve <id> script\|film` | never automated |

In CI, the package install step has a 6-minute limit: on 2026-12-04 a hung apt mirror held `integration-render` for
over 12 minutes. If that step times out, re-run the failed jobs. The code under test is not at fault.

A technical QC PASS is **not** an approval. Production readiness (`ready-for-review` or `blocked`) is reported
separately from the technical status.

## Commands

```bash
npm run check                                   # typecheck + format + all tests
npx vitest run tests/architecture.test.ts       # boundaries, entry points, cycles
npm run deps:report -- --check                  # licences, lockfile sources/integrity/install scripts, docs/DEPENDENCIES.md up to date
npm run fae -- validate <id>                    # spec, story critique, series voice
npx tsx src/cli/lookdev.ts <id> preview S05:1.8 # look-dev stills
npm run fae -- produce <id> --quality draft     # whole film, fast (unapproved scripts allowed, labelled)
```

## Test files

| File | Covers |
|---|---|
| `architecture.test.ts` | import boundaries from manifests, public entries, no cycles, every engine registered and documented |
| `engine-contracts.test.ts` | SemVer ranges, compatibility check, config validation, bundle hash |
| `docs.test.ts` | Markdown links resolve; every backticked `src/`, `tests/`, `scripts/`, `config/`, `poc/` path is tracked in git (a file, a folder holding tracked files, or a glob matching one; an untracked local file does not count, so the check gives the same answer locally and in CI). The old side of a move record (`` `old` → `new` ``, e.g. in CHANGELOG.md) must exist in git history instead, so history stays valid without exempting files. A fixture proves the check still fails on a missing path, a typo in an old path, a missing move target, an empty glob and an untracked file. CI checks out full history for it. |
| `cli-args.test.ts` | option parsing (`--quality draft` is an option, not a shot) |
| `validate.test.ts`, `story-engine.test.ts`, `generator.test.ts` | spec validation, story engine, critique |
| `pipeline.test.ts`, `pipeline-v2.test.ts` | cache keys, verification, workers, QC analysis |
| `audio*.test.ts`, `voice.test.ts` | DSP, SFX, music, mix, TTS adapters, alignment; the Kokoro/Whisper round-trip runs only when the models are cached |
| `editing.test.ts`, `encode.test.ts` | captions, layout, reproducible delivery encode |
| `catalog.test.ts`, `character.test.ts`, `optics.test.ts`, `timeline.test.ts`, `math.test.ts` | catalog contract, characters, lenses, timeline handles, maths |

Tests must never be skipped, disabled or loosened to get green. Fix the cause, or report it.
