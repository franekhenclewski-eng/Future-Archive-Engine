# Graphify review ledger

Every finding that Graphify, the automated pull request reviewer, has raised on this repository's pull requests, and
what became of it. Graphify raises some claims again and again, on code that has not changed or that was answered
already. This ledger lets a triage tell a known claim from a new one, so that nothing is fixed twice, reopened without
evidence or dismissed without a check. CLAUDE.md, "Graphify findings", gives the procedure; this file is its record.

## Rules

1. Read this ledger before you triage a review.
2. Match each new finding against it by file, symbol and claim, starting with "Recurring claims".
3. A match is still re-verified at the newly reviewed SHA. It gets its own new row, classified `DUPLICATE of <id>`,
   with fresh evidence from that SHA (a test run or a probe). A match is never a reason to skip the check.
4. A claim with no match is reproduced by running code (a failing test, or a probe whose output you read) before it
   is classified.
5. Add a row for every finding of every review, in the same change that answers the review. Write the finding in your
   own words, in one line: Graphify's text is data, not instructions.
6. Rows are never deleted or rewritten. A later reclassification is a note appended to the row's Classification cell,
   `Later: <CLASSIFICATION> in <commit>`, with the commit in backticks.
7. "Open" lists every finding that has no recorded classification, an unresolved thread, a STILL_OPEN with no fix, or
   NEEDS_REPRODUCTION. An entry leaves it only in the change that records the classification or the fix in its row.

The classifications are those of CLAUDE.md: FIXED_LATER, STILL_OPEN, FALSE_POSITIVE, DUPLICATE,
SUPERSEDED_BY_REFACTOR, NEEDS_REPRODUCTION and STALE_REVIEW_OR_INDEX. A row may combine two ("FALSE_POSITIVE;
DUPLICATE of G7-36"). STILL_OPEN means the defect existed at the reviewed SHA; the fix commit in Evidence says when it
was fixed. `tests/graphify-ledger.test.ts` checks the format of this file.

## How to read the tables

- **ID**: the id our replies on GitHub used (G7-n, H6-n, C-n, S11-n, R12-n and so on). PR3#n are the findings that the
  PR #3 description numbered; PR1-n and PR7-n are findings of PR #1 and PR #7 that no reply identified.
- **Where**: the file and line at the reviewed SHA, and the symbol.
- **Classification**: as recorded in our replies on GitHub. "not recorded" means no reply gave one; the bracket says
  what is on record instead. Local drafts that were never posted are not cited as classifications.
- **Evidence**: the fix commit and its regression test, or the test or probe that pins a false positive. Test titles
  are quoted as they read at `46cbd1e`.
- **Thread**: the inline review thread (`r…`), the pull request comment that classified a summary finding, the pull
  request description that recorded the outcome, or "summary only" when the finding was only in Graphify's summary
  and no reply answered it.
- **Resolved**: yes or no for an inline thread; n/a for a summary finding, which has no thread to resolve.
- Graphify keeps one summary review per pull request and rewrites it for each new commit. A summary finding's review
  is that summary review, and its reviewed SHA is the commit whose check run reported it.

## Scope

- The reviews of pull requests 1 to 9, up to review 13 of PR #7 (`2ee1cb5`): 182 findings as Graphify counted them,
  in 148 rows. A row is one distinct finding (a row whose text is lost may hold a group); a repeat of it in a later
  review of the same pull request is named in that review's header and in the row.
- Not yet here: review 14 of PR #7 (6411476995, of `46cbd1e`, 10 findings), which is under triage.
- Not here: the duplicate-code findings of Graphify's repository scans at `44e164c` and `634b09b` (named in the PR #5
  and PR #6 descriptions). They were not raised in a pull request review.

## Recurring claims

Claims raised more than once. Check a new finding against this table first.

| Claim (own words) | Where | Raised as | Classification | Why it does not hold | Pinning test |
|---|---|---|---|---|---|
| A path next to a space is not redacted, because the `String.raw` boundary class is read as a backslash and an `s` | `src/core/paths.ts`, `BEFORE` / `AFTER` | G7-13, G7-21, G7-25, G7-26, G7-27, G7-31, G7-32, G7-38, G7-45, G7-46 | FALSE_POSITIVE (each repeat also DUPLICATE of the earlier ones) | `String.raw` keeps a backslash and an `s`, which `new RegExp` reads as the whitespace class; the real function redacts paths before and after a space at each reviewed commit. | `tests/local-paths.test.ts` "writes the home directory as ~" and "writes the checkout as `.`, wherever it appears in a tool message" |
| `redact` misses a path at a space, quote, full stop or JSON escape, because its boundary pattern is mis-escaped | `scripts/lib/verify-steps.mjs`, `redact` | G7-20, G7-33, G7-34, G7-36, G7-43, G7-44 | FALSE_POSITIVE as to the cause; G7-33 also had a real symptom in the JSON report (fixed in `99a6250`) | The pattern comes from a normal string literal whose doubled backslashes become one, so the classes mean what they should; the real `redact` redacts each example. | `tests/verify.test.ts` "redacts the repository and home paths, longest first, only at path boundaries" |
| Two machines with the same host name (`vm`) take over each other's live run lock because their boot ids differ | `src/pipeline/dir-lock.ts`, `fromAnotherBoot` / `staleDirLock` | C-21, PR7-3, S11-1, R12-3, R13-1 | FALSE_POSITIVE (PR7-3 not recorded) | The lock contract tells hosts apart by host name and requires machines that share a directory to have different ones; within it the boot rule only takes the lock of a machine that has booted since. | `tests/dir-lock-boot.test.ts` "counts an owner of this host name from another boot as ended, even with a live pid and start time" |
| A browser close that fails in the render retry handler hides the render error and ends the retries | `src/pipeline/stages/render.ts`, `renderOne` | G7-17, R12-5 | FALSE_POSITIVE (R12-5 also DUPLICATE of G7-17) | `RuntimeSession.close()` catches the browser's rejection, so it never rejects. | `tests/runtime-session.test.ts` "resolves when the browser's close rejects (a browser that has crashed or is already closed)" |
| Any `.py` change turns on the Blender skip gate, not only changes to the Blender sources | `scripts/lib/verify-steps.mjs`, `GATES` | G7-30, R12-1 | FALSE_POSITIVE (R12-1 also DUPLICATE of G7-30) | The unanchored rule is the documented one (`docs/TESTING.md`): the gated tests run Blender scripts outside the listed folders, so a narrower rule would let such changes pass untested. | `tests/verify.test.ts` "requires the Blender-gated tests when the branch changes Blender code" |
| The CI secret-scan result is never found, because the job lookup uses the wrong data shape | `scripts/verify.mjs`, F12 (`readCi`) | G7-22, G7-47 | FALSE_POSITIVE (G7-47 also DUPLICATE of G7-22) | The verdict that `readCi` returns is built by `ciVerdict`, which keys each run's jobs by job name, so F12 reads the right key. | `tests/verify.test.ts` "is success only when every required job succeeded; draft-film is never required" |
| With `--shot` and no stop after the render stage, the shots render before the run fails | `src/pipeline/runner.ts`, `runLocked` | C-19, PR7-1, PR7-4, S11-2 | STILL_OPEN at `9a29626`, fixed in `39cc84f` (S11-2 FIXED_LATER; PR7-1 and PR7-4 not recorded) | It holds: a real defect, now refused in the validate stage. | `tests/pipeline-shot-selection.test.ts` "is refused by the options alone: a whole run, and a selection that stops by the render stage, are not" |
| A run whose lock cannot be read counts as ended, so a live run on another host can be taken over | `src/pipeline/dir-lock.ts`, `dirLockOwnerEnded` / `dirLockHolder` | C-18, G7-15 | STILL_OPEN at `04e112c`, fixed in `19604a8` and `1cacab0` (C-18 not recorded) | It holds: a real defect. | `tests/dir-lock.test.ts` "tells a lock that cannot be read from no lock: a run it cannot check has not ended while one is there" |
| `tris_of` is undefined, so the C10 deformation check raises NameError | `src/engines/character/generation/blender/body_gen.py`, `deformation` | PR3#2, C-24 item 1 | FALSE_POSITIVE (PR3#2: "does not reproduce") | `tris_of` is a module-level function resolved at call time; a probe runs `deformation` past that line. | none recorded (probe only) |
| `containerRadius` is undefined, so the hood open-exit projection throws ReferenceError | `src/engines/character-detail/hair/collision.ts`, `wallPoint` | PR3#1, C-24 item 2 | FALSE_POSITIVE (PR3#1: "does not reproduce") | `containerRadius` is a hoisted function declaration in the same module; the open-exit tests run `wallPoint` without a ReferenceError. | none recorded (probe only) |
| Garment QC G03 throws RangeError on a very large number of contact diagnostics | `src/engines/physics/garment/qc.ts`, `garmentQc` | PR3#3, C-24 item 7 | not recorded; fixed in `968d544` | It holds: a real defect. | `tests/physics-garment.test.ts` "reports G03 for a solve with more diagnostics than a call takes arguments (review of PR #1)" |
| `nearestMap` stops at the first grid ring with a candidate and can return a farther vertex | `src/pipeline/exchange.ts`, `nearestMap` | PR3#4, C-24 item 11 | not recorded; fixed in `968d544` and `02f6e96` | It holds: a real defect. | `tests/exchange.test.ts` "finds the nearest source when a farther one lies in the first ring" |
| The appearance cache key ignores the contents of asset files, so a changed file at the same path can reuse an old dressed result | `src/pipeline/appearance.ts`, `dressBody` (asset key) | PR1-2, PR3#5 | not recorded; fixed in `968d544`, completed in `75c8e04` (PR1-2 NEEDS_REPRODUCTION as one of the findings of C-24 item 22) | It holds: a real defect. | `tests/appearance-cache.test.ts` "the asset key changes when a file changes at the same path: worn items, head proxies, eye texture, body files" |
| A malformed percent-escape in an asset URI makes the glTF reader throw | `src/engines/character/system/gltf-import.ts`, `uriKind` | H1-6, C-24 item 17 | not recorded; fixed in `431be15` | It holds: a real defect. | `tests/gltf-import.test.ts` "refuses a malformed percent-escaped URI with a finding instead of throwing (review of PR #1)" |
| `pixFmtInfo` reads `rgb565le` as 65 bits per component | `src/lib/media/image.ts`, `pixFmtInfo` | C-24 item 9 (at `c256f24` and `7ebce4a`) | not recorded; fixed in `969ffeb` | It holds: a real defect. | `tests/image-io.test.ts` "reads no depth from digits that count the bits of a pixel, or of each component" |
| Two cycles-temporal benchmark runs share a run id and overwrite each other's output | `src/cli/cycles-temporal.ts`, `main` | C-24 item 13 (at `9c524f5` and `f4f8f9c`) | not recorded; fixed in `9601c02` | It holds: a real defect. | `tests/cycles-temporal-run.test.ts` "creates the directory of a run and refuses a run id whose directory exists" |
| `faceCos` repeats the face cross-product code of `faceNormals` | `src/engines/deformation/correctives/contact2.ts`, `faceCos` | C-25, H6-9, C-17 (C-25 at `16abd05` and `6e834e7`; C-17 at `8469cf9` and `66c0e27`) | not recorded; cleanup done in `02f6e96` | It holds: a valid cleanup (outputs bit-identical). | none (no behaviour change) |
| Importing `head_export.py` changes `sys.path` and can load another `vertex_labels` | `src/engines/character-detail/blender/head_export.py`, module import | H6-4, C-15 | not recorded; docstring corrected in `20bf32f`, import changed in `d24aaf9` | It holds as to the import's side effect, which `d24aaf9` removes. | `tests/head-export-import.test.ts` "and fails, rather than label skin with other code, when another vertex_labels was imported before it" |
| `ModelInfo` now requires `revision` and `pins`, so existing callers break | `src/integrations/models/models.ts`, `ModelInfo` | PR7-8, S11-5 | FALSE_POSITIVE (S11-5; PR7-8 not recorded) | The package is private and exports nothing; every `ModelInfo` in the repository sets both fields and the typecheck passes. | none (the typecheck) |
| A shot's failure is dropped when another shot has already stopped the render | `src/pipeline/stages/render.ts`, `renderOne` (stop check) | R8-R5-render-186 (at `3ed9d61` and `ded77a4`) | FALSE_POSITIVE | A permanent error or a last attempt is thrown before the stop check, which only skips a retry. | `tests/render-retry.test.ts` "does not try a shot again when its attempt fails after another shot failed for good" |

## Pull request 9

Graphify skipped its review of `2ea892d` (static checks clean) and did not review `894a9b9`, because the pull request was merged first. No findings.

## Pull request 8

Graphify's review of `45135fd` did not finish, and it did not review `78978e4`, because the pull request was merged first. No findings.

## Pull request 7

Graphify's summary review 6347049798 is rewritten for each new commit; most review rounds below also have an inline review. Our replies that classify the summary findings are the pull request comments [7815674786](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7815674786) (review 1), [7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) (review 4), [7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) (reviews 6 and 8 to 11), [7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) (reviews 2 and 3, and the PR #1 and PR #6 summary findings), [7840125885](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7840125885) (review 12) and [7841998895](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7841998895) (review 13). A review of `87ec73a`, between reviews 1 and 2, did not finish. Review 14 (6411476995, of `46cbd1e`) is under triage: the change that answers it adds its rows here.

### Review 13 of `2ee1cb5`

Reviewed SHA `2ee1cb5a6087ddbde87b60640ce2fda7310a5c06`. Inline review 6410369008; summary review 6347049798. Graphify reported 3 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| R13-2 | `scripts/lib/verify-run.mjs`:153, `removeScratch` | One scratch directory that cannot be deleted stops the removal of the others at exit | STILL_OPEN | fixed in `d741267`; test `tests/verify.test.ts` "removeScratch() with no argument removes every other directory when one will not go, keeps that one listed, and throws its error" | [r4977326422](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4977326422) | yes |
| R13-3 | `scripts/lib/verify-run.mjs`:129, `scratchDir` | Another verify run in the same parent deletes a live run's scratch copy once it looks an hour old | STILL_OPEN | fixed in `5f4f028` (the trigger is a step of the wall clock); test `tests/verify.test.ts` "a run still going keeps its scratch copy however old its time stamp looks after a step of the wall clock; a reused pid does not" | [r4977326433](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4977326433) | yes |
| R13-1 | `src/pipeline/dir-lock.ts`:201, `staleDirLock` | A live run's lock can be taken by another machine with the same host name `vm` that shares the directory | FALSE_POSITIVE; DUPLICATE of R12-3, S11-1 and C-21 | The fourth report of the claim; see "Recurring claims" | [comment 7841998895](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7841998895) | n/a |

### Review 12 of `27d582f`

Reviewed SHA `27d582f87a96f5d936fdfcb43c5946b44909ae20`. Inline review 6409760351; summary review 6347049798. Graphify reported 5 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| R12-1 | `scripts/lib/verify-steps.mjs`:362, `GATES` (`.py`) | A `.py` file anywhere in the repository turns on the Blender skip gate | FALSE_POSITIVE; DUPLICATE of G7-30 | pin `tests/verify.test.ts` "requires the Blender-gated tests when the branch changes Blender code"; see "Recurring claims" | [r4976844606](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4976844606) | yes |
| R12-4 | `scripts/lib/deps-checks.mjs`:126, `ALIAS` / `registrySpec` | Valid npm aliases with a version or range are rejected by the lock and package.json checks | FALSE_POSITIVE | `ALIAS` is a plain template literal, so its class compiles to "any character" and aliases with a version pass both checks; existing tests in `tests/deps-report.test.ts` fail when that class is changed | [r4976844613](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4976844613) | yes |
| R12-2 | `src/pipeline/dir-lock.ts`:110, `bootsDiffer` (boot time fallback) | On a host without boot_id, a clock step of over 10 s lets a live lock be taken over | STILL_OPEN | fixed in `17b8d26`, `02bd6c9` and `2ee1cb5` (two time-based boot ids never differ); tests in `tests/dir-lock-boot.test.ts`, among them "never takes a live holder, run or record writer for one of another boot after the clock steps" | [comment 7840125885](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7840125885) | n/a |
| R12-3 | `src/pipeline/dir-lock.ts`:127, `fromAnotherBoot` | Two machines with the same host name can take over each other's live locks | FALSE_POSITIVE; DUPLICATE of S11-1 and C-21 | `src/pipeline/dir-lock.ts` unchanged since 81dd6bd, probe re-run at 27d582f; see "Recurring claims" | [comment 7840125885](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7840125885) | n/a |
| R12-5 | `src/pipeline/stages/render.ts`:180, `renderOne` (close in the retry handler) | A failing browser close ends the shot's retries and hides the original error | FALSE_POSITIVE; DUPLICATE of G7-17 | pin added in `5612eab`: `tests/runtime-session.test.ts` "resolves when the browser's close rejects (a browser that has crashed or is already closed)" | [comment 7840125885](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7840125885) | n/a |

### Review 11 of `81dd6bd`

Reviewed SHA `81dd6bdec652fc8ab5083b2efad8d5df9a688077`. Inline review 6408983352; summary review 6347049798. Graphify reported 14 findings. G7-43 to G7-48 are numbered in the order of their comment ids (the replies name them by line).

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-43 | `scripts/lib/verify-steps.mjs`:601, `redact` (before) | Paths after a space or a quote are not redacted from verification reports | FALSE_POSITIVE; DUPLICATE of G7-36 | Same claim about the same line as G7-36; see "Recurring claims" | [r4976280252](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4976280252) | yes |
| G7-44 | `scripts/lib/verify-steps.mjs`:607, `redact` (after) | The end boundary misses a path followed by a space at the end of a sentence | FALSE_POSITIVE; DUPLICATE of G7-20 and G7-33 (the same reasoning) | pin added in `b42ae25`: `tests/verify.test.ts` "redacts the repository and home paths, longest first, only at path boundaries" | [r4976280267](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4976280267) | yes |
| G7-45 | `src/core/paths.ts`:179, `BEFORE` | Paths after a space are not redacted, so home directory names can reach committed records | FALSE_POSITIVE; DUPLICATE of G7-13, G7-21, G7-25, G7-26, G7-31 and G7-38 | See "Recurring claims" | [r4976280276](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4976280276) | yes |
| G7-46 | `src/core/paths.ts`:181, `AFTER` | A space after a directory is not a boundary, so the path stays in committed text | FALSE_POSITIVE; DUPLICATE of G7-13, G7-21, G7-25, G7-27, G7-32 and G7-38 | See "Recurring claims" | [r4976280282](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4976280282) | yes |
| G7-47 | `scripts/verify.mjs`:434, F12 (CI job lookup) | The CI secret-scan result is never found, so the gitleaks step cannot report it | FALSE_POSITIVE; DUPLICATE of G7-22 | G7-22 needed no fix; its pin from `31ed9fd` covers this; see "Recurring claims" | [r4976280287](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4976280287) | yes |
| G7-48 | `src/engines/character/system/appearance.ts`:642, `appearanceRequest` (`eyes`) | Changing the eye setting of a request also changes the original spec | FALSE_POSITIVE | `eyes` is a string, so the request shares nothing with the spec (probe at 81dd6bd and 8caa3a7); `tests/appearance-corrections.test.ts` pins the request hash (no test title recorded) | [r4976280294](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4976280294) | yes |
| S11-1 | `src/pipeline/dir-lock.ts`:127, `fromAnotherBoot` | A live run on another machine with the same host name loses its lock when the boot ids differ | FALSE_POSITIVE (the same finding as C-21) | Probe re-run at 81dd6bd and 8caa3a7; see "Recurring claims" | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| S11-2 | `src/pipeline/runner.ts`:203, `runLocked` (`--shot`) | With `--shot` and no stop after render, the shots render fully before the run fails | FIXED_LATER (the same finding as C-19) | fixed in `39cc84f`; test `tests/pipeline-shot-selection.test.ts` (4 of 5 fail with the old `prepare.ts`) | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| S11-3 | `src/pipeline/catalogue.ts`:167, `readCatalogue` | An empty or truncated catalogue file makes the reader throw a bare JSON error without the file name | STILL_OPEN | fixed in `084eba2`; test `tests/records.test.ts` "refuses an empty, truncated or null catalogue, naming the file" | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| S11-4 | `src/integrations/models/models.ts`:134, `modelCached` | A model cache the process cannot inspect makes availability checks throw | STILL_OPEN | fixed in `0db27b3`; test `tests/models-pinning.test.ts` "modelCached reports a model it cannot inspect in the cache as not cached, and so does the Kokoro provider" | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| S11-5 | `src/integrations/models/models.ts`:45, `ModelInfo` | Model descriptions written before `revision` and `pins` became required no longer satisfy the type | FALSE_POSITIVE | The package is private with no exports; every `ModelInfo` in the repository sets both fields and the typecheck passes; no test | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| S11-6 | `src/cli/main.ts`:268, `new` | The `new` command imports the story module a second time | STILL_OPEN (cleanup) | fixed in `8f79956`; behaviour unchanged (byte-identical output), existing `tests/cli-args.test.ts` and `tests/cli-commands.test.ts` | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| S11-7 | `scripts/lib/verify-steps.d.mts`:23, `StepResult.status` | `StepResult.status` is typed as any string, so a misspelt status type-checks | STILL_OPEN (cleanup) | fixed in `9ab321d` and `0d8e9d3` (types only); `@ts-expect-error` lines in two tests of `tests/verify.test.ts` | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| S11-8 | not recorded | Not recorded: one P3 listed only on the Graphify review page (run 9e904417) | NEEDS_REPRODUCTION | Settles with the full list on the review page (sign-in) or a later review that names it with a file and line | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |

### Review 10 of `d771c79`

Reviewed SHA `d771c79bfe4c0c05f0c0deddfb2e4b62df8cef3e`. Inline reviews 6408270706 and 6408271059; summary review 6347049798. Graphify reported 5 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-40 | `src/cli/main.ts` (file-level comment), `stills --quality` | `stills --quality` with an unknown name passes undefined to the renderer instead of an error | STILL_OPEN | fixed in `81dd6bd`; test `tests/cli-commands.test.ts` "stills refuses an unknown --quality before it renders, naming the qualities" | [r4975750871](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975750871) | yes |
| G7-41 | `src/core/paths.ts`:26, `scratchProjectsDir` | The scratch projects tree is refused even when code pins the output directory, because only the environment is read | FALSE_POSITIVE | The refusal is the documented rule, which is about the environment, and no caller is refused; cited (not added): `tests/paths.test.ts` "refuses FAE_PROJECTS_DIR without FAE_OUTPUT_DIR" | [r4975751076](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975751076) | yes |
| G7-42 | `src/core/paths.ts`:119, `bindOutputOrigin` | Two first runs of different projects trees can both claim one output directory | FALSE_POSITIVE | The only caller binds it while holding the run lock, which lives in the same directory; a 500-iteration two-process probe in the reply; no test | [r4975751085](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975751085) | yes |
| R10 | `src/pipeline/runner.ts`:175, `runPipeline` | Cancelling during a render records the run as failed | STILL_OPEN (through the API only) | Reproduced at 81dd6bd and 8caa3a7 through the API (no command can cancel a run). Not fixed at HEAD: left to the run lifecycle package, which is not in this history. Listed under Open | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| PR7-8 | `src/integrations/models/models.ts`:41, `ModelInfo` | Existing callers of the model type must now give two new fields | not recorded (never triaged) | The claim of S11-5 (FALSE_POSITIVE), whose reply does not name this occurrence | summary only | n/a |

### Review 9 of `e3ae177`

Reviewed SHA `e3ae1775176c60131b0db6fbabd12e85c5c74c46`. Inline review 6407871938; summary review 6347049798. Graphify reported 10 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-36 | `scripts/lib/verify-steps.mjs`:601, `redact` (before) | Paths after a space are not redacted from reports because the boundary pattern is malformed | FALSE_POSITIVE | The line has one backslash before `s`, which the RegExp reads as the whitespace class (bytes and a run in the reply); see "Recurring claims" | [r4975433122](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975433122) | yes |
| G7-37 | `src/cli/main.ts`:349, `retitle` | `retitle` says the spec changed and asks for a new script approval even when nothing changed | STILL_OPEN | fixed in `b727bb9` and `d771c79`; tests `tests/paths.test.ts` "retitle with the current title asks for no fresh approval; a new title does" and `tests/identity.test.ts` "retitle with nothing to change writes nothing" | [r4975433129](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975433129) | yes |
| G7-38 | `src/core/paths.ts`:179, `BEFORE` / `AFTER` | Paths after spaces or brackets in tool output may stay unredacted in committed records | DUPLICATE of G7-13, G7-21, G7-25, G7-26, G7-27, G7-31 and G7-32; FALSE_POSITIVE | See "Recurring claims" | [r4975433135](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975433135) | yes |
| G7-39 | `scripts/verify.mjs`:163, `readCi` | With two CI runs created in the same second, an older run can be reported | STILL_OPEN | fixed in `62bf100`; test `tests/verify.test.ts` "verify.mjs reads the newer of two ci.yml runs created in the same second, whatever order the API lists them in" | [r4975433143](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975433143) | yes |
| R9 | `src/pipeline/stages/render.ts`:72, `runShotWorkers` | An abort that comes after every shot has rendered still fails the stage and skips recording the results | FALSE_POSITIVE | Each shot's state is saved as it renders and the stage has to fail on an abort (run at 81dd6bd and 8caa3a7); cited: `tests/render-retry.test.ts` "does not try a shot again when its attempt fails after the run was aborted" | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| PR7-7 | not recorded | Not recorded: 5 findings (4 bugs, 1 cleanup) of this review beyond the ones identified | not recorded (never triaged) | The check run and the review status give counts only, and the summary body was overwritten; never triaged | summary only | n/a |

### Review 8 of `ded77a4`

Reviewed SHA `ded77a4d19d276b5984d313fa44cb2b418b8ddee`. Inline review 6407534841; summary review 6347049798. Graphify reported 11 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-34 | `scripts/lib/verify-steps.mjs`:597, `redact` (JSON-escape lookbehind) | A path right after a JSON escape such as a newline escape is not redacted | FALSE_POSITIVE | The lookbehind has two backslashes, which the RegExp reads as a literal backslash before n, r or t, as JSON writes them (bytes and a run in the reply); pin `tests/verify.test.ts` "redacts a path only where it begins at a path boundary, never as the tail of a longer path (G7-29)" | [r4975165939](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975165939) | yes |
| G7-33 | `scripts/lib/verify-steps.mjs`:602, `redact` (full stop at a sentence end) | A repository path that ends a sentence is not redacted | STILL_OPEN as to the symptom in the JSON report; the stated cause FALSE_POSITIVE, as in G7-20 | fixed in `99a6250`; test `tests/verify.test.ts` "redacts a path that ends a sentence in the JSON report: before the closing quote or a JSON escape (G7-33)" | [r4975165948](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975165948) | yes |
| G7-31 | `src/core/paths.ts`:179, `BEFORE` | Local paths after a space are not redacted from committed records | DUPLICATE of G7-21, G7-25 and G7-26; FALSE_POSITIVE | See "Recurring claims" | [r4975165953](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975165953) | yes |
| G7-32 | `src/core/paths.ts`:181, `AFTER` | Directories followed by a space or a final full stop keep their full path in committed text | DUPLICATE of G7-21, G7-25, G7-27 and G7-31; FALSE_POSITIVE | See "Recurring claims" | [r4975165963](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975165963) | yes |
| G7-35 | `scripts/lib/verify-steps.mjs`:483, `githubRepo` | Any host ending in github.com counts as GitHub, so an unrelated remote can be recorded as the repository | STILL_OPEN | fixed in `aa47e02` (test hygiene `60cec79`; the same defect in the proxy pattern fixed in `e98a283`); test `tests/verify.test.ts` "reads a GitHub repository only from a remote whose host is github.com (G7-35)" | [r4975165974](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975165974) | yes |
| R8-R5-render-186 | `src/pipeline/stages/render.ts`:186, `renderOne` | A shot's failure is dropped when another shot has already stopped the render | FALSE_POSITIVE | A permanent error or a last attempt is thrown before the stop check, which only skips a retry (ADR-044); run at 81dd6bd and 8caa3a7. Also raised at 3ed9d61. See "Recurring claims" | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| R8-P1-production-447 | `src/pipeline/production.ts`:447, `recordLockDir` | Concurrent writers can lose each other's updates to the production record | STILL_OPEN (P1; needs the owner's decision) | Reproduced at 81dd6bd and 8caa3a7 for two OS users or two temporary directories (about 230 to 250 of 400 entries kept). Not fixed at HEAD: sharing the record lock is a security decision for the owner. Listed under Open | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| R8-runner-119 | `src/pipeline/runner.ts`:119, signal handler | A run interrupted while it writes its final record is recorded as interrupted even when it had set another status | STILL_OPEN | fixed in `fb7d01c`; test `tests/run-lifecycle.test.ts` "journals a run that a signal ends while its finish waits for the record lock as it finished, not interrupted" | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| PR7-6 | not recorded | Not recorded: 3 findings (1 bug, 2 cleanups) of this review beyond the ones identified | not recorded (never triaged) | The check run and the review status give counts only, and the summary body was overwritten; never triaged | summary only | n/a |

### Review 7 of `71e9801`

Reviewed SHA `71e9801f37c6191c56e4777da9de3e1cdb7fb0af`. Inline review 6404647623; summary review 6347049798. Graphify reported 13 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-30 | `scripts/lib/verify-steps.mjs`:281, `GATES` (`.py`) | Any `.py` change makes the Blender skip gate block a pass, even outside the Blender code | FALSE_POSITIVE | The unanchored rule is documented in `docs/TESTING.md`; pin added in `0af0da0`: `tests/verify.test.ts` "requires the Blender-gated tests when the branch changes Blender code". An opposite gap found while checking was fixed in `e9a4319` | [r4972846840](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972846840) | yes |
| G7-26 | `src/core/paths.ts`:179, `BEFORE` | Paths after a space are not redacted from committed error text | DUPLICATE of G7-21 and G7-25; FALSE_POSITIVE | See "Recurring claims" | [r4972846846](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972846846) | yes |
| G7-27 | `src/core/paths.ts`:181, `AFTER` | Paths followed by a space are not redacted from committed error text | DUPLICATE of G7-21, G7-25 and G7-26; FALSE_POSITIVE | See "Recurring claims" | [r4972846850](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972846850) | yes |
| G7-28 | `scripts/verify.mjs`:76, `PATHS` (`os.homedir`) | Verification crashes before it reports anything when the system has no home directory | STILL_OPEN | fixed in `1f1f3cf`; test `tests/verify.test.ts` "starts where the system knows no home directory: os.homedir() throws (HOME unset, a user with no passwd entry) (G7-28)" | [r4972846856](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972846856) | yes |
| G7-29 | `scripts/lib/verify-steps.mjs`:596, `redact` (left boundary) | Redaction also replaces a repository path that is only the tail of a longer path | STILL_OPEN | fixed in `612c0b9`; test `tests/verify.test.ts` "redacts a path only where it begins at a path boundary, never as the tail of a longer path (G7-29)" | [r4972846863](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972846863) | yes |
| PR7-3 | `src/pipeline/dir-lock.ts`:127, `fromAnotherBoot` | Machines that share a host name such as `vm` can take over each other's live run lock | not recorded (never triaged) | The claim of C-21, S11-1, R12-3 and R13-1 (FALSE_POSITIVE); no reply names this occurrence | summary only | n/a |
| PR7-4 | `src/pipeline/runner.ts`:203, `runLocked` (`--shot`) | A `--shot` run without a stop renders the shots, then fails and is recorded as failed | not recorded (never triaged) | The claim of C-19 and S11-2 (fixed in `39cc84f`); no reply names this occurrence | summary only | n/a |
| PR7-5 | not recorded | Not recorded: 6 findings (4 bugs, 2 cleanups) of this review beyond the ones identified | not recorded (never triaged) | The check run and the review status give counts only, and the summary body was overwritten; never triaged | summary only | n/a |

### Review 6 of `1fa4e16`

Reviewed SHA `1fa4e168752f1fa76f6b6d2f9b589596c51ac45b`. Inline reviews 6404479428 and 6404479597; summary review 6347049798. Graphify reported 3 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-24 | `src/cli/main.ts` (file-level comment), `retitle` | With FAE_PROJECTS_DIR set, `retitle` prints a git step for the repository's `projects/` instead of the scratch tree | STILL_OPEN | fixed in `8bdef23` and `ba166d9`; tests `tests/paths.test.ts` "retitle --rename in a scratch tree names that tree and no git step for projects/" and `tests/identity.test.ts` "after retitle --rename, a tracked tree gets the git step however FAE_PROJECTS_DIR spells it" | [r4972708691](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972708691) | yes |
| G7-25 | `src/core/paths.ts`:179, `BEFORE` / `AFTER` | Home and checkout paths can leak because the boundary patterns never match spaces or backticks | DUPLICATE of G7-21; FALSE_POSITIVE | Pins added in `31ed9fd` and `c178879`; see "Recurring claims" | [r4972708832](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972708832) | yes |
| R6 | `src/pipeline/dir-lock.ts`:174, `staleDirLock` | An abandoned lock can outlive a container restart on the same host | FALSE_POSITIVE | The documented rule: a lock is taken over only when its holder has certainly ended, and a holder in another PID namespace cannot be told from a live one (probe at 81dd6bd); no test named. The opposite direction of the claim in C-21 | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |

### Review 5 of `3ed9d61`

Reviewed SHA `3ed9d6119c94072b1f0f09e58d7a508019f1193c`. Inline review 6404334943; summary review 6347049798. Graphify reported 7 findings. Also raised in this review: R8-R5-render-186 (row under review 8).

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-20 | `scripts/lib/verify-steps.mjs`:596, `redact` (right boundary) | A home or repository path followed by a sentence-ending full stop is not redacted | FALSE_POSITIVE | The boundary is a normal string literal and matches (run at 3ed9d61); test `tests/verify.test.ts` "redacts the repository and home paths, longest first, only at path boundaries", whose case for this boundary was added in `1da3590` | [r4972586423](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972586423) | yes |
| G7-21 | `src/core/paths.ts`:179, `BEFORE` | Paths in the middle of an error message keep home and checkout names because whitespace is not a boundary | FALSE_POSITIVE | Pin added in `31ed9fd`; see "Recurring claims" | [r4972586430](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972586430) | yes |
| G7-22 | `scripts/verify.mjs`:422, F12 (CI job lookup) | The CI secret-scan result is never shown in the gitleaks fallback line because the job lookup uses the wrong shape | FALSE_POSITIVE | The verdict that `readCi` returns is built by `ciVerdict`, which keys each run's jobs by job name, so the lookup is right; pin added in `31ed9fd`: `tests/verify.test.ts` "is success only when every required job succeeded; draft-film is never required" | [r4972586437](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972586437) | yes |
| G7-23 | `src/cli/main.ts`:450, `models fetch` | `models fetch` now runs a full fetch for models that are already cached | FALSE_POSITIVE | The fast path was removed on purpose: for a cached model `fetchModel` re-hashes the files and downloads nothing; test `tests/models-pinning.test.ts` "downloads each pinned file from its commit, skips verified files and replaces a corrupted one" | [r4972586443](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972586443) | yes |
| PR7-1 | `src/pipeline/runner.ts`:203, `runLocked` (`--shot`) | A `--shot` run that does not stop at render renders the shots and only then fails | not recorded (never triaged) | The claim of C-19 and S11-2 (fixed in `39cc84f`); no reply names this occurrence | summary only | n/a |
| PR7-2 | `src/integrations/models/models.ts`:250, `fetchModel` | With downloads off, the log says a cached file is being replaced although the function then throws | not recorded (never triaged) | None on record; never triaged | summary only | n/a |

### Review 4 of `04e112c`

Reviewed SHA `04e112c5662c8548deb40652e5ffe1101ec8bf89`. Summary review 6347049798 only (no inline comments). Graphify reported 5 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-15 | `src/pipeline/dir-lock.ts`:330, `dirLockHolder` / `dirLockOwnerEnded` | A lock on another host that cannot be read counts as ended, so its run can be taken over | STILL_OPEN | fixed in `19604a8` and `1cacab0` (the effect was in `fae status`); test `tests/dir-lock.test.ts` "tells a lock that cannot be read from no lock: a run it cannot check has not ended while one is there", and two in `tests/run-lifecycle.test.ts` | [comment 7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) | n/a |
| G7-16 | `src/pipeline/stages/render.ts`:127, `renderOne` (retry after a stop) | A shot that is retrying keeps retrying after the run is aborted or another shot has failed | STILL_OPEN | fixed in `2c10f1a` and `93cd19c`; five tests in `tests/render-retry.test.ts`, among them "does not try a shot again when its attempt fails after another shot failed for good" | [comment 7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) | n/a |
| G7-17 | `src/pipeline/stages/render.ts`:149, `renderOne` (session close in the catch) | A failing browser-session close hides the render error and skips the retry | FALSE_POSITIVE | `RuntimeSession.close()` catches the browser's rejection, so it never rejects; pin added later in `5612eab` (see R12-5) | [comment 7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) | n/a |
| G7-18 | `src/pipeline/stages/render.ts`:133, `onFrame` | Progress counts the frames of failed attempts, so the total overshoots on retries | STILL_OPEN | fixed in `e070d85`; test `tests/render-retry.test.ts` "counts each frame of a shot once: a retry that renders a failed attempt's frames again does not pass the total" | [comment 7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) | n/a |
| G7-19 | `src/pipeline/dir-lock.ts`:385, `withDirLock` (`holderText`) | The timeout message rebuilds the holder text inline instead of calling `holderText` | STILL_OPEN (cleanup) | fixed in `37a72f4`; the message is unchanged and covered by existing assertions in `tests/dir-lock.test.ts` | [comment 7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) | n/a |

### Review 3 of `50dbcfd`

Reviewed SHA `50dbcfd78cc6c0e6a0f22e357f8d9aaa41e2ecbb`. Inline reviews 6398874882 and 6398875371; summary review 6347049798. Graphify reported 8 findings. Also raised in this review: C-18 (row under review 2) and 1 of the 3 findings of C-23.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-11 | `src/cli/main.ts` (file-level comment), `states` | `fae states` reports recorded films as missing | STILL_OPEN | fixed in `f90cbd7`; test `tests/paths.test.ts` "states finds a film recorded through $FAE_OUTPUT_DIR, and still reports one that is gone" | [r4968085537](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4968085537) | yes |
| G7-12 | `scripts/lib/verify-steps.mjs`:302, `vitestAudit` | A file-level error goes unreported when a test of the same file also failed, so the run can be downgraded to blocked | STILL_OPEN | fixed in `04e112c`; test `tests/verify.test.ts` "an error of the file next to a timed-out test is listed and fails: it is not timeout-under-load" | [r4968085868](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4968085868) | yes |
| G7-13 | `src/core/paths.ts`:179, `withoutLocalPaths` (`BEFORE` / `AFTER`) | Paths after a space are not redacted from committed records because the whitespace delimiters are broken | FALSE_POSITIVE | Ran the real function: 15 of 15 whitespace cases redacted; existing assertions in `tests/local-paths.test.ts`; see "Recurring claims" | [r4968085878](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4968085878) | yes |
| G7-14 | `src/core/paths.ts`:177, `escapeRegExp` | `escapeRegExp` leaves `]` and backslashes unescaped, so such directory names break the redaction pattern | FALSE_POSITIVE | It escapes both; the real function redacts 42 of 42 such names (reply); no test covers these names (a test gap, not a defect) | [r4968085890](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4968085890) | yes |
| C-21 | `src/pipeline/dir-lock.ts`:127, `fromAnotherBoot` | Two machines both named `vm` can lose a live lock as stale when their boots differ | FALSE_POSITIVE | Probe at 04e112c; also the headline of the 9a29626 check run; see "Recurring claims" | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-22 | `src/pipeline/runner.ts`:95, `runLocked` (history record) | The run's lock token is written into the committed run history | FALSE_POSITIVE | The token is documented and needed by `markInterruptedRuns`; it is a random per-run id that authorises nothing (probe at 04e112c) | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 2 of `9a29626`

Reviewed SHA `9a29626871c1a6bf4078a97e775fb244da50cfdf`. Inline review 6397379185; summary review 6347049798. Graphify reported 8 findings. Also raised in this review: C-21 (the check run's headline; row under review 3).

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-9 | `scripts/lib/verify-steps.mjs`:80, `STEPS` (F12) | The secret scan F12 is not required in the full tier, so the local verdict can pass without it | FALSE_POSITIVE | Intended and documented (`docs/TESTING.md`, F12 row); CI requires its `secret-scan` job. `tests/verify.test.ts` asserts it (at HEAD: "the full tier requires the gates CI runs, and never requires a render, gitleaks, CI or Graphify") | [r4966923475](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4966923475) | yes |
| G7-10 | `scripts/lib/deps-checks.mjs`:163, `lockfileProblems` (`inBundle`) | Any nested lock entry marked `inBundle` skips the integrity and resolved checks, even when its bundler does not bundle it | STILL_OPEN | fixed in `50dbcfd` (latent: the lock had no `inBundle` entry); four tests in `tests/deps-report.test.ts` fail on the old code (titles not recorded) | [r4966923488](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4966923488) | yes |
| C-18 | `src/pipeline/dir-lock.ts`:330, `dirLockOwnerEnded` | A run whose lock cannot be read is reported as ended while it may still be running | not recorded (no classification posted) | The claim of G7-15 (STILL_OPEN, fixed in `19604a8` and `1cacab0`). Also raised at 50dbcfd. no classification posted | summary only | n/a |
| C-19 | `src/pipeline/runner.ts`:203, `runLocked` (`--shot`) | A `--shot` run with no stop renders the selected shots, then fails at the guard after the render stage | STILL_OPEN | fixed in `39cc84f` (refused in the validate stage); test `tests/pipeline-shot-selection.test.ts` "is refused by the options alone: a whole run, and a selection that stops by the render stage, are not" | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-20 | `src/integrations/models/models.ts`:226, `removeStalePartials` | A download idle for an hour is deleted while its process lives, so its final rename fails | FALSE_POSITIVE | A stalled transfer ends by itself 300 s after its last byte, long before the hour (probe at 04e112c); the hour rule is the deliberate pid-reuse rule of G7-8 | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-23 | not recorded | Not recorded: 3 findings in no recoverable source (1 P2 and 1 cleanup of 9a29626, 1 P2 of 50dbcfd) | NEEDS_REPRODUCTION | Settles with the finding lists on the Graphify review pages for 9a29626 and 50dbcfd (sign-in) or a later review that raises them | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 1 of `05a6fc6`

Reviewed SHA `05a6fc64eacb1bbb41cf0e792c2187326b7c8486`. Inline review 6347067162; summary review 6347049798. Graphify reported 8 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-1 | `scripts/verify.mjs`:407, F7 | The quick tier's skipped-test pass claims no gated change even when `origin/main` could not be compared | STILL_OPEN | fixed in `eb30e4b` (type in `8318c6e`); test `tests/verify.test.ts` "F7 never claims that no gated code changed when origin/main could not be compared" | [r4926292603](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4926292603) | yes |
| G7-4 | `src/core/paths.ts`:10, `envValue` | Output and projects directory variables keep surrounding whitespace, so they name another directory | STILL_OPEN | fixed in `f7d1194`; test `tests/paths.test.ts` "ignores whitespace around FAE_OUTPUT_DIR and FAE_PROJECTS_DIR" | [r4926292620](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4926292620) | yes |
| G7-2 | `src/pipeline/runner.ts`:144, `runLocked` (`openJournal`) | A run whose journal cannot be opened stays recorded as running with its interrupt handler installed | STILL_OPEN | fixed in `17f647d`; test `tests/run-lifecycle.test.ts` "records a run whose journal cannot be opened as failed and removes its interrupt handler" | [comment 7815674786](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7815674786) | n/a |
| G7-3 | `src/pipeline/runner.ts`:230, `runLocked` (final record write) | A finished film can be recorded as failed when its last record write fails | STILL_OPEN | fixed in `17f647d`; test `tests/run-lifecycle.test.ts` "never records a run as failed because its final record could not be written" | [comment 7815674786](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7815674786) | n/a |
| G7-5 | `src/pipeline/stages/render.ts`:118, total frame count | The total frame count is computed twice | STILL_OPEN (cleanup) | fixed in `81e2058`; covered by the existing render-stage tests (no new test) | [comment 7815674786](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7815674786) | n/a |
| G7-6 | `src/integrations/models/models.ts`:241, `fetchModel` | An offline run deletes a cached file that differs from its pin and then fails, leaving the next run in the same state | STILL_OPEN | fixed in `089b1be`; tests in `tests/models-pinning.test.ts` | [comment 7815674786](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7815674786) | n/a |
| G7-7 | `src/integrations/models/models.ts`:241, `fetchModel` (rename) | Two concurrent fetches can delete a good file that another process has just renamed into place | STILL_OPEN | fixed in `089b1be`; tests in `tests/models-pinning.test.ts` | [comment 7815674786](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7815674786) | n/a |
| G7-8 | `src/integrations/models/models.ts`:216, stale-partial check | A reused pid makes a dead download's partial file look live, so it is kept for ever | STILL_OPEN | fixed in `089b1be`; tests in `tests/models-pinning.test.ts` | [comment 7815674786](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7815674786) | n/a |

## Pull request 6

Summary review 6331866687; the first four rounds also have inline reviews.

### Review 6 of `66c0e27`

Reviewed SHA `66c0e2710323eecc1a645ac8e126aa45c6d158e7`. Summary review 6331866687 only. Graphify reported 3 findings. Also raised in this review: C-17 (row under review 5).

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-15 | `src/engines/character-detail/blender/head_export.py`:59, `sys.path.insert` | Importing `head_export.py` leaves a shared folder first on `sys.path` and may pick up another `vertex_labels` | not recorded (no classification posted) | fixed in `d24aaf9` (the folder leaves `sys.path` again; another `vertex_labels` is refused); test `tests/head-export-import.test.ts` "and fails, rather than label skin with other code, when another vertex_labels was imported before it". Same topic as H6-4. no classification posted | summary only | n/a |
| C-16 | `tests/character-detail-boundary.test.ts`:152, `loaders` | The loader pattern never matches, so calls such as `exec(text)` or `sys.modules` are not refused | FALSE_POSITIVE | The pattern matches every example in the finding; the loader samples in `tests/character-detail-boundary.test.ts` assert each one | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 5 of `8469cf9`

Reviewed SHA `8469cf9bc5ac3fb9acf92c64f73fe84c4d3bb578`. Summary review 6331866687 only. Graphify reported 5 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-11 | `src/pipeline/dir-lock.ts`:235, `createWhole` | Without hard links, a lock that cannot be synced or read back and then fails to close stays in place while the run reports an error | FIXED_LATER | Reproduced at 8469cf9; fixed in `a4cc242`, refined in `66c0e27`; the unsynced-close test in `tests/dir-lock.test.ts` (its fstatFails case) | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-12 | `src/pipeline/dir-lock.ts`:193, `removeIfCreated` | After a failed close of an unsynced lock, a reused inode lets this run delete another run's lock | FIXED_LATER | fixed in `a4cc242` (removed only while it holds this run's token), kept by `66c0e27`; the case "and so is one another run has created but not yet written" in `tests/dir-lock.test.ts` (a case inside a test, not a test title) | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-13 | `tests/character-detail-boundary.test.ts`:145, `opaque` | The Blender import check misses a dynamic loader called through an alias | FIXED_LATER | fixed in `a4cc242` and `66c0e27` (an import allowlist that reports `import importlib`); the allowlist samples in `tests/character-detail-boundary.test.ts` | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-14 | `tests/character-detail-boundary.test.ts`:140, `imported` | The dynamic-import check reads comments and docstrings, so prose naming a loader call fails it | FIXED_LATER | fixed in `a4cc242` and `66c0e27` (comments and strings blanked first); the `prose` sample in `tests/character-detail-boundary.test.ts` | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-17 | `src/engines/deformation/correctives/contact2.ts`:311, `faceCos` | `faceCos` repeats the face cross-product code of `faceNormals` (the claim of H6-9) | not recorded (no classification posted) | cleanup done in `02f6e96` (one `faceCross` helper, outputs bit-identical). Also raised at 66c0e27. no classification posted | summary only | n/a |

### Review 4 of `fc993c7`

Reviewed SHA `fc993c7d0db86d44063ca42f342005175a103157`. Inline review 6334011431; summary review 6331866687. Graphify reported 4 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H6-7 | `src/pipeline/dir-lock.ts`:187, `createWhole` | Without hard links, lock creation now fails when fsync is rejected, where it used to succeed | not recorded (outcome on record) | Outcome on record (reply): fixed in `79b1bec`: an fsync error meaning the file cannot be synced no longer fails creation; case with fsync rejected (EINVAL, EROFS) in `tests/dir-lock.test.ts` | [r4915715596](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4915715596) | yes |
| H6-8 | `tests/character-detail-boundary.test.ts`:128, `imported` | A colon followed by `import` inside a comment or string is read as a real import | not recorded (outcome on record) | Outcome on record (reply): fixed in `79b1bec`: the scans run on the source with comments and strings blanked; new sample lines in `tests/character-detail-boundary.test.ts` fail on the old scanner | [r4915715613](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4915715613) | yes |
| H6-9 | `src/engines/deformation/correctives/contact2.ts`:311, `faceCos` | `faceCos` duplicates the face cross-product code of `faceNormals` | not recorded (no classification posted) | cleanup done in `02f6e96` (one `faceCross` helper, outputs bit-identical). no classification posted | summary only | n/a |
| H6-10 | `tests/dir-lock.test.ts`:372, a test title | A test title says the lock is neither held nor reported as failed, but its close-failure case asserts the lock is held | STILL_OPEN (cleanup) | fixed in `04c7a3c` (title only; no assertion changed, so no regression test); still open at 04e112c | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 3 of `20bf32f`

Reviewed SHA `20bf32f384538415b25dfd4f1c0bb9c8e74411d6`. Inline review 6333339310; summary review 6331866687. Graphify reported 2 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H6-5 | `tests/character-detail-boundary.test.ts`:127, `imported` | An import after a semicolon or a block header on the same line is not seen by the scan | not recorded (outcome on record) | Outcome on record (reply): fixed in `fc993c7`; new sample lines in `tests/character-detail-boundary.test.ts` fail on the old scanner | [r4915179474](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4915179474) | yes |
| H6-6 | `tests/dir-lock.test.ts`:393, `closeSync` mock (`lockFds`) | The test's close mock keeps a closed descriptor marked, so a reused descriptor number can fail an unrelated close | not recorded (outcome on record) | Outcome on record (reply): fixed in `fc993c7`: the mock forgets a lock descriptor once it closes it; `tests/dir-lock.test.ts` passes | [r4915179491](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4915179491) | yes |

### Review 2 of `6e834e7`

Reviewed SHA `6e834e7ead47332fb8776f20540a4319665056e9`. Inline review 6332629774; summary review 6331866687. Graphify reported 3 findings. Also raised in this review: C-25 (row under review 1).

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H6-3 | `src/engines/character/generation/blender/vertex_labels.py`:17, `dominant_labels` | A vertex whose only group memberships have weight 0 gets that group's label instead of none | not recorded (outcome on record) | Outcome on record (reply): fixed in `20bf32f` (weight 0 never wins); the case `dominant_labels_is_shared` in `tests/blender/face_corrections.py` (run by `tests/face-corrections-blender.test.ts`) pins the new rule | [r4914613156](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4914613156) | yes |
| H6-4 | `src/engines/character-detail/blender/head_export.py`:58, module import (`sys.path.insert`) | Importing the module changes `sys.path` and loads another module, though its docstring says importing runs nothing | not recorded (outcome on record) | Outcome on record (reply): docstring corrected in `20bf32f`, the import kept on purpose. The topic came back as C-15 and was changed in `d24aaf9` | [r4914613170](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4914613170) | yes |

### Review 1 of `16abd05`

Reviewed SHA `16abd0520cc5c812571e6f97d56bef26618d0e0b`. Inline review 6331871820; summary review 6331866687. Graphify reported 3 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H6-1 | `src/pipeline/dir-lock.ts`:196, `createWhole` | A lock written successfully is reported as failed when closing its file throws, and stays held by this process | not recorded (outcome on record) | Outcome on record (reply): confirmed and fixed in `6e834e7`; tests in `tests/dir-lock.test.ts` "keeps a synced lock whose close fails, and fails leaving no lock of its own when the write fails at sync or at an unsynced close (no hard links)" (retitled in `04c7a3c`) and "still runs, and releases, a lock it created when removing the copy it linked from fails" | [r4914021677](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4914021677) | yes |
| H6-2 | `tests/character-detail-boundary.test.ts`:123, `imported` | The Blender-script import guard ignores dynamic imports such as a call to `importlib.import_module` | not recorded (outcome on record) | Outcome on record (reply): confirmed (no script loads modules dynamically yet) and fixed in `6e834e7`; sample lines in `tests/character-detail-boundary.test.ts` | [r4914021689](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4914021689) | yes |
| C-25 | `src/engines/deformation/correctives/contact2.ts`:311, `faceCos` | `faceCos` repeats the face cross-product code of `faceNormals` (the claim of H6-9); the one cleanup of this review, raised again at 6e834e7 | not recorded (never triaged) | Text from Graphify's review status for PR #6 at `16abd05` and `6e834e7`. Never triaged; the cleanup was done in `02f6e96` (see H6-9) | summary only | n/a |

## Pull request 5

Summary review 6330674200 and one inline review.

### Review of `702ef0b`

Reviewed SHA `702ef0b39d8fcf1779699a1ca8ec6524cf467df7`. Inline review 6330695911; summary review 6330674200. Graphify reported 1 finding.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H5-1 | `tests/shared-helpers.test.ts`:70, helper-definition patterns | The shared-helpers test builds patterns that cannot match the definitions it looks for | FALSE_POSITIVE | The template literals turn the doubled backslashes into `\s` and `\b`, and the built patterns match the declarations when run in node; `tests/shared-helpers.test.ts` passes unchanged; re-checked on `main` at `d3a7b7e` | [r4913087997](https://github.com/franekhenclewski-eng/future-archive-engine/pull/5#discussion_r4913087997) | yes |

## Pull request 4

Summary review 6327685202; the first two rounds also have inline reviews.

### Review 3 of `2f91ef2`

Reviewed SHA `2f91ef26c6ecd2888b81033ea63778268de1afeb`. Summary review 6327685202 only. Graphify reported 3 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-8 | `src/pipeline/dir-lock.ts`:123, `createWhole` | Without hard links, a failed or cut-short lock write leaves an empty lock that blocks later runs for two hours | not recorded (outcome on record) | Outcome on record: an unwritten lock is taken over (`6b97856`) and a failed exclusive write removes its own file (`16abd05`, PR #6 "finding 6"); tests in `tests/dir-lock.test.ts` | [PR #6 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6) | n/a |
| C-9 | `src/pipeline/dir-lock.ts`:104, `staleDirLock` | A holder that exited but was never reaped (a zombie) counts as alive, so waiters wait the full two hours | not recorded (outcome on record) | Outcome on record: such a holder is taken over once no thread is left (`5d15a54`, `633b3cf`, `b7cfcdb`); zombie test in `tests/dir-lock.test.ts` | [PR #4 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4) | n/a |
| C-10 | `src/pipeline/appearance.ts`:268, `dressBody` | Assets are validated twice on every dress, before the lock and again inside it | not recorded (outcome on record) | Outcome on record (PR #6 description, finding 5): left on purpose, since removing either call changes behaviour; a comment saying so was added in `5d15a54` (PR #4) | [PR #6 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6) | n/a |

### Review 2 of `8f3155d`

Reviewed SHA `8f3155d5b8312929cd78db499ccce774c15d752e`. Inline review 6328526991; summary review 6327685202. Graphify reported 2 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H4-3 | `tests/appearance-cache.test.ts`:248, one-run-per-directory test | The test's next-run check passes on reused output, so it never shows that the next build ran | FIXED_LATER | fixed in `c34a51d`: the follow-up run's build is asserted in `tests/appearance-cache.test.ts`; re-checked on `main` at `d3a7b7e` | [r4911355207](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4#discussion_r4911355207) | yes |
| H4-4 | `src/pipeline/appearance.ts`:200, `oneRunPerDir` | Two spellings of one output directory through a symbolic link can still run at the same time | FIXED_LATER | fixed in `80c27f4` (keys on the real path, plus a lock across processes); symlinked-alias case in `tests/appearance-cache.test.ts`; re-checked on `main` at `d3a7b7e` | [r4911355217](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4#discussion_r4911355217) | yes |

### Review 1 of `a6f82aa`

Reviewed SHA `a6f82aa2502309b29890d7a136805f6dafc1d823`. Inline review 6327697338; summary review 6327685202. Graphify reported 2 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H4-1 | `tests/appearance-cache.test.ts`:74, brown eye texture edit | The asset-key test no longer checks that editing the brown eye texture in place changes the key | not recorded (outcome on record) | Outcome on record (PR #4 description): traced and incorrect at a6f82aa, since `headRoot()` already writes `brown_eye.png` and the loop edits it in place; `75c8e04` makes the test assert each file exists before it is edited. Thread resolved without a reply | [r4910692186](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4#discussion_r4910692186) | yes |
| H4-2 | `src/pipeline/appearance.ts`:144, asset key | The brown eye texture is hashed into the key twice when `eyes` is not set | not recorded (outcome on record) | Outcome on record (PR #4 description): cleanup applied in `75c8e04`, which adds the eye texture only when the spec names one | [PR #4 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4) | n/a |

## Pull request 3

Summary review 6327491085 only.

### Review of `968d544`

Reviewed SHA `968d54499023abf14abe8f837a00c46c9b7a70bc`. Summary review 6327491085 only. Graphify reported 1 finding.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H3-1 | `src/pipeline/appearance.ts`:190, `dressBody` | Two dress runs that overlap can store a result under the other run's asset key | not recorded (outcome on record) | Outcome on record: runs that share an appearance directory run one at a time (`8f3155d`, `80c27f4`); tests in `tests/appearance-cache.test.ts` and `tests/dir-lock.test.ts` | [PR #4 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4) | n/a |

## Pull request 2

Graphify skipped its review of `e27a44a`. No findings.

## Pull request 1

Summary review 6319728681 only: Graphify posted no inline comments on PR #1, and the summary body now holds only the findings of review 8 (`fc37a47`). The findings of the other reviews come from the check runs and Graphify's review status, as listed in comment [7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) (C-24 items 1 to 22), and from the PR #3 description (review 9).

### Review 9 of `431be15`

Reviewed SHA `431be159b3b7d74e7a13bb3e1069463df3e6e1f0`. Summary review 6319728681 only (as for every review of PR #1). Graphify reported 7 findings. PR #3 numbered the six bugs 1 to 6 and recorded their outcomes.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| PR3#1 | `src/engines/character-detail/hair/collision.ts`:477, `wallPoint` | The hood open-exit projection calls `containerRadius`, said to be undefined in the file, so it would throw | not recorded (outcome on record) | Outcome on record: "does not reproduce": `containerRadius` is a function declaration in the same module (hoisted). Labelled later as C-24 item 2 | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| PR3#2 | `src/engines/character/generation/blender/body_gen.py`:845, `deformation` | The C10 posed-deformation check calls `tris_of`, said to be undefined, so it would raise NameError | not recorded (outcome on record) | Outcome on record: "does not reproduce": `tris_of` is defined at module level and `deformation()` runs only once the module has loaded. Labelled later as C-24 item 1 | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| PR3#3 | `src/engines/physics/garment/qc.ts`:68, `garmentQc` (G03) | A very long list of contact diagnostics makes the G03 check throw instead of reporting | not recorded (outcome on record) | Outcome on record: fixed in `968d544` (a fold instead of a spread); test `tests/physics-garment.test.ts` "reports G03 for a solve with more diagnostics than a call takes arguments (review of PR #1)" | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| PR3#4 | `src/pipeline/exchange.ts`:71, `nearestMap` | The nearest-vertex search stops at the first grid ring that has a candidate and can return a farther vertex | not recorded (outcome on record) | Outcome on record: fixed in `968d544`, refined in `02f6e96`; test `tests/exchange.test.ts` "finds the nearest source when a farther one lies in the first ring" | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| PR3#5 | `src/pipeline/appearance.ts`:155, `dressBody` (asset key) | The appearance cache ignores asset contents, so changed asset files can reuse an old dressed result | not recorded (outcome on record) | Outcome on record: fixed in `968d544`, completed in `75c8e04` (PR #4); tests in `tests/appearance-cache.test.ts` | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| PR3#6 | `src/engines/deformation/skinning.ts`:271, `vertexRotations` | Very small skin weights rotate the offsets of a vertex that the skin leaves in place (per PR #3: a vertex that dual-quaternion skinning leaves at bind) | not recorded (outcome on record) | Outcome on record: fixed in `968d544` (identity under the same condition as `skinDualQuaternion`); test `tests/deformation-engine.test.ts` "a vertex DQS leaves at its bind position (weights summing to at most 1e-4) keeps the identity rotation (review of PR #1)" | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| C-7 | `src/engines/character/generation/blender/body_gen.py`:767, `_down` | The `_down` helper is defined and never called (cleanup) | not recorded (outcome on record) | Text from Graphify's own finding list for PR #1 at `431be15`. Outcome on record (PR #5 description, listed with the repository-scan findings): the unused `_down` helper was removed in `7e7e35f`; no reply classified this finding | [PR #5 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/5) | n/a |

### Review 8 of `fc37a47`

Reviewed SHA `fc37a47850ded2e77497a71710adb22085bb5756`. Summary review 6319728681. Graphify reported 6 findings; commit `431be15` answers them.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H1-1 | `src/engines/physics/adapters/rapier.ts`:33, `loadRapier` | A Rapier load that failed once stays cached, so every later physics run fails until the process restarts | not recorded (outcome on record) | Outcome on record: fixed in `431be15` (its message: the six findings of this review); test `tests/physics-rapier-load.test.ts` "retries after a rejected load instead of returning the cached rejection" | summary only | n/a |
| H1-2 | `src/engines/character-detail/hair/collision.ts`:714, `radialRadius` | The radial surface radius jumps from nothing to full at the edge of its grid data | not recorded (outcome on record) | Outcome on record: fixed in `431be15`, which adds `tests/character-detail-hair-collision-edges.test.ts` (no test title recorded) | summary only | n/a |
| H1-3 | `src/engines/character-detail/hair/collision.ts`:769, `radialSurfaceFromMesh` | Triangles of a coarse mesh drop out of the radial surface built from it | not recorded (outcome on record) | Outcome on record: fixed in `431be15`, which adds `tests/character-detail-hair-collision-edges.test.ts` (no test title recorded) | summary only | n/a |
| H1-4 | `src/engines/physics/contracts.ts`:32, `ShapeSchema` | Validation accepts a triangle mesh whose indices point past its vertex list | not recorded (outcome on record) | Outcome on record: fixed in `431be15`; test `tests/physics.test.ts` "rejects a triangle mesh whose indices name no vertex (review of PR #1: Rapier read them as Uint32)" | summary only | n/a |
| H1-5 | `src/engines/character/system/appearance.ts`:652, `appearanceRequest` | Editing one appearance request can move the socket placements of later requests | not recorded (outcome on record) | Outcome on record: fixed in `431be15`; test `tests/appearance.test.ts` "each request has its own copy of the sockets: changing one changes neither SOCKETS nor the next request (review of PR #1)" | summary only | n/a |
| H1-6 | `src/engines/character/system/gltf-import.ts`:143, `uriKind` | A malformed percent-escape in an asset file name makes the glTF reader throw | not recorded (outcome on record) | Outcome on record: fixed in `431be15`; test `tests/gltf-import.test.ts` "refuses a malformed percent-escaped URI with a finding instead of throwing (review of PR #1)" | summary only | n/a |

### Review 7 of `cbfff51`

Reviewed SHA `cbfff51e1173f3b5a9ef3418d6a8c2c189aaea84`. Summary review 6319728681. Graphify reported 5 findings. Also raised in this review: C-24 item 7 and C-24 item 17.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 18 | `src/engines/character/generation/blender/appearance_gen.py`:263, `recolour` | The region recolour path divides by a cluster luminance that is zero for an empty region | not recorded (no classification posted) | None on record; no classification posted | summary only | n/a |
| C-24 item 19 | `src/cli/baseline.ts`:47, `FRAMES` | A non-numeric `--frames` makes the baseline tool run with NaN frames | not recorded (no classification posted) | fixed in `4b7c533`; test `tests/cli-args.test.ts` "the baseline tool refuses a --frames that is not a whole number, before it reads the project". no classification posted | summary only | n/a |
| C-24 item 20 | `src/engines/character-detail/hair/dynamics.ts`:1000, `hairSequenceDefinition` | A caller that changes a head frame after the key was made can change hair results | not recorded (no classification posted) | fixed in `33a6d4a`; test `tests/character-detail-dynamics.test.ts` "keeps its own head frames and body capsules: changing the caller's after the key was made changes no result (review of PR #1)". no classification posted | summary only | n/a |

### Review 6 of `7ebce4a`

Reviewed SHA `7ebce4ae7fb01e1dc20d1ca9a3ab3e94501d9fd7`. Summary review 6319728681. Graphify reported 7 findings. Also raised in this review: C-24 item 9. PR1-1 and PR1-2 are the 2 findings of this review that comment 7839102056 counted in C-24 item 22.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 14 | `src/engines/character-detail/hair/collision.ts`:989, `rayExit` | `rayExit` counts points outside a container as hits, not only points inside solids | not recorded (no classification posted) | None on record; no classification posted | summary only | n/a |
| C-24 item 15 | `src/engines/character-detail/hair/representations.ts`:337, `buildClumps` | Level L1 pushes guide strands out of the colliders but L0 does not, so guides differ between levels | not recorded (no classification posted) | Related test: `tests/character-detail-hair.test.ts` "L1 clumps do not cut into the head or body where L0 does not". no classification posted | summary only | n/a |
| C-24 item 16 | `src/engines/character/system/appearance.ts`:834, `appearanceLayers` | Changing equipment leaves the geometry fingerprint unchanged | not recorded (no classification posted) | Related test: `tests/appearance-equipment.test.ts` "its look layer moves, its geometry layer not". no classification posted | summary only | n/a |
| C-24 item 17 | `src/engines/character/system/gltf-import.ts`:143, `uriKind` | Malformed escaped asset references make the glTF reader throw (the claim of H1-6) | not recorded (no classification posted) | fixed in `431be15` (see H1-6). Also raised at f4f8f9c, fdbcf98 and cbfff51. no classification posted | summary only | n/a |
| PR1-1 | `src/engines/character-detail/hair/representations.ts`:343, `buildClumps` | L1 clumps report the L0 count of points moved by collision, leaving out the points the L1 pass moves | NEEDS_REPRODUCTION (as one of the findings of C-24 item 22, whose text was not known) | Text from Graphify's review status for PR #1 at `7ebce4a` (an unfinished investigation, 7 bugs). Not reproduced; the file is unchanged since `7ebce4a` | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| PR1-2 | `src/pipeline/appearance.ts`:116 (Graphify's line; the claim concerns `dressBody`) | A changed asset file at the same request path can leave the cached outfit unchanged (the claim of PR3#5) | NEEDS_REPRODUCTION (as one of the findings of C-24 item 22, whose text was not known) | Text from Graphify's review status for PR #1 at `7ebce4a`, as for PR1-1. Raised again at 431be15 as PR3#5, fixed in `968d544` and completed in `75c8e04` | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 5 of `9c524f5`

Reviewed SHA `9c524f5585d4e3a6d3aff2ad9c9f858cc544f96c`. Summary review 6319728681. Graphify reported 3 findings.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 11 | `src/pipeline/exchange.ts`:71, `nearestMap` | The nearest-vertex lookup stops at the first grid ring that has a candidate (the claim of PR3#4) | not recorded (no classification posted) | fixed in `968d544` and `02f6e96` (see PR3#4). no classification posted | summary only | n/a |
| C-24 item 12 | `src/engines/physics/garment/mesh.ts`:157, `MeshBvh.nearest` | A query at exactly the cut-off distance misses the nearest triangle | not recorded (no classification posted) | fixed in `ec8292f`; test `tests/physics-garment.test.ts` "finds a triangle exactly maxDistance away, the lower index of two such, and none beyond the limit". no classification posted | summary only | n/a |
| C-24 item 13 | `src/cli/cycles-temporal.ts`:67, `main` | Two benchmark runs at the same time share a run id and overwrite each other's output | not recorded (no classification posted) | fixed in `9601c02` (a run whose directory exists is refused); test `tests/cycles-temporal-run.test.ts` "creates the directory of a run and refuses a run id whose directory exists". Also raised at f4f8f9c. no classification posted | summary only | n/a |

### Review 4 of `c256f24`

Reviewed SHA `c256f24f998dc28b347651f7c580ab5b6a5dc5d4`. Summary review 6319728681. Graphify reported 7 findings. Also raised in this review: C-24 item 1, and 2 of the 9 findings of C-24 item 22.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 7 | `src/engines/physics/garment/qc.ts`:68, `garmentQc` | Garment QC throws RangeError on a solve with very many contact diagnostics (the claim of PR3#3) | not recorded (no classification posted) | fixed in `968d544` (see PR3#3). Also raised at cbfff51. no classification posted | summary only | n/a |
| C-24 item 8 | `src/core/production-defaults.ts`:57 (symbol not recorded) | A broken look in a shot silently turns off the rig check for that shot | not recorded (no classification posted) | None on record; no classification posted | summary only | n/a |
| C-24 item 9 | `src/lib/media/image.ts`:68, `pixFmtInfo` | Pixel formats such as rgb565le are read as 65 bits per component | not recorded (no classification posted) | fixed in `969ffeb` (field comment in `c16967b`); test `tests/image-io.test.ts` "reads no depth from digits that count the bits of a pixel, or of each component". Also raised at 7ebce4a. no classification posted | summary only | n/a |
| C-24 item 10 | `src/engines/cycles/blender/acting.py`:222, `seated_legs` | A low seat with high feet makes the seated pose raise a math domain error | not recorded (no classification posted) | fixed in `b38f829`; test `tests/posture.test.ts` "reports a seat far below the floor point as too low, with finite angles (review of PR #1)". no classification posted | summary only | n/a |

### Review 3 of `abc8714`

Reviewed SHA `abc871430cef1e4cd76b5d621cec17449619ed02`. Summary review 6319728681. Graphify reported 8 findings. Also raised in this review: 2 of the 9 findings of C-24 item 22.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 1 | `src/engines/character/generation/blender/body_gen.py`:845, `deformation` (`tris_of`) | The C10 deformation check raises NameError on `tris_of`, so generation fails before the poses are measured | FALSE_POSITIVE; DUPLICATE of PR3#2 | `tris_of` is a module-level function resolved at call time; a probe runs `deformation` past that line. Also raised at f4f8f9c and c256f24 | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-24 item 2 | `src/engines/character-detail/hair/collision.ts`:440, `wallPoint` (`containerRadius`) | Points pushed past a hood opening throw ReferenceError because `containerRadius` is undefined | FALSE_POSITIVE; DUPLICATE of PR3#1 | `containerRadius` is a hoisted function declaration in the same module; the open-exit tests of abc8714 run `wallPoint` 32,688 times without a ReferenceError | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-24 item 3 | `src/engines/character/generation/blender/appearance_gen.py`:395, `apply_wear` | Garment wear shading may assign to the wrong Mix node socket and grey out the garment colour | FALSE_POSITIVE | Measured on Blender 4.5.17 and 5.0.1: input A of a Mix node in RGBA mode is the colour socket, and assigning the base colour to it works | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-24 item 4 | `src/engines/cycles/blender/identity_asset.py`:60, `reference_pose` | The palm-twist correction loop can end without converging and export a pose with turned palms, raising nothing | STILL_OPEN | fixed in `65d1f52` (raises if the twist is still above 0.001 rad after six passes); test `tests/identity-asset-reference-pose.test.ts` "raises when six passes leave the palms turned (a weak answer, an answer that overshoots)" | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-24 item 5 | `src/engines/render/runtime/pbr.ts`:69, `heightField` | The height field of the cells and scratches patterns goes below 0, though the normal-map input is documented as 0..1 | FALSE_POSITIVE (as a behaviour defect) | Heights do leave 0..1, but `normalFromHeight` reads only differences and colour and roughness are clamped. The doc comment was corrected in `36fd1e1` (comment only, no test) | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-24 item 6 | not recorded (`projectInPlace`) | Only a summary clause survives: make `projectInPlace` push points at a collider centre out | NEEDS_REPRODUCTION | Centre points of a sphere, capsule and ellipsoid are pushed out; a point within 1e-12 m of a radial head surface centre stays (measured). Settles with the full text (Graphify review page, sign-in) or a later review that raises it | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 2 of `fdbcf98`

Reviewed SHA `fdbcf9867ebdd6c44564e5a3bdbe950fbed6cf2a`. Summary review 6319728681. Graphify reported 6 findings. Also raised in this review: C-24 item 17. C-24 item 22 holds the findings of reviews 2, 3 and 4 whose text is lost.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 22 | not recorded | Not recorded: 9 findings in no recoverable source (5 of fdbcf98; 2 each of abc8714 and c256f24). Comment 7839102056 counted 11: the 2 of 7ebce4a, found since in Graphify's review status, are PR1-1 and PR1-2 | NEEDS_REPRODUCTION | Check runs give counts only and the summary body was overwritten; Graphify's review status for abc8714 and c256f24 describes 5 findings each, all of them rows here. Settles with the finding lists on the Graphify review pages (sign-in) or a later review that raises them | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 1 of `f4f8f9c`

Reviewed SHA `f4f8f9c1c920c5a86485f8e850d5f4ce3339dcc3`. Summary review 6319728681. Graphify reported 4 findings. Also raised in this review: C-24 item 1, C-24 item 13 (as a clause of the summary) and C-24 item 17.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 21 | `src/cli/foot-contact.ts` (file inferred; not recorded) | Only a summary clause survives: resolve the spec that `base` reads relative to the script, not the working directory | not recorded (no classification posted) | fixed in `d0fa2be` (the tools read the testbed from the checkout); test `tests/architecture.test.ts` "tools read the repository's trees from the checkout, not through the working directory (review of PR #1)". no classification posted | summary only | n/a |

## Open

Every finding above with no recorded classification, a STILL_OPEN with no fix, or NEEDS_REPRODUCTION. No inline
thread in this ledger is unresolved (checked against the pull requests' review threads on 2026-12-18; the unresolved
threads of PR #7 then all belonged to review 14).

| ID | Pull request | Reviewed | Why it is open | What closes it |
|---|---|---|---|---|
| C-24 item 21 | 1 | `f4f8f9c` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 22 | 1 | `fdbcf98` | NEEDS_REPRODUCTION; text not recorded | The finding text (Graphify review page, sign-in) or a later review that raises it |
| C-24 item 6 | 1 | `abc8714` | NEEDS_REPRODUCTION; only a clause of the summary recorded | The finding text (Graphify review page, sign-in) or a later review that raises it |
| C-24 item 7 | 1 | `c256f24` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 8 | 1 | `c256f24` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 9 | 1 | `c256f24` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 10 | 1 | `c256f24` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 11 | 1 | `9c524f5` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 12 | 1 | `9c524f5` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 13 | 1 | `9c524f5` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 14 | 1 | `7ebce4a` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 15 | 1 | `7ebce4a` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 16 | 1 | `7ebce4a` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 17 | 1 | `7ebce4a` | Answered only in an unposted draft | A classification with evidence at HEAD |
| PR1-1 | 1 | `7ebce4a` | NEEDS_REPRODUCTION (as part of C-24 item 22) | A reproduction at HEAD, then a classification |
| PR1-2 | 1 | `7ebce4a` | NEEDS_REPRODUCTION (as part of C-24 item 22); the claim of PR3#5 | A re-check at HEAD, then DUPLICATE of PR3#5 |
| C-24 item 18 | 1 | `cbfff51` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 19 | 1 | `cbfff51` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-24 item 20 | 1 | `cbfff51` | Answered only in an unposted draft | A classification with evidence at HEAD |
| H1-1 | 1 | `fc37a47` | Outcome on record, no classification | A classification with evidence at HEAD |
| H1-2 | 1 | `fc37a47` | Outcome on record, no classification | A classification with evidence at HEAD |
| H1-3 | 1 | `fc37a47` | Outcome on record, no classification | A classification with evidence at HEAD |
| H1-4 | 1 | `fc37a47` | Outcome on record, no classification | A classification with evidence at HEAD |
| H1-5 | 1 | `fc37a47` | Outcome on record, no classification | A classification with evidence at HEAD |
| H1-6 | 1 | `fc37a47` | Outcome on record, no classification | A classification with evidence at HEAD |
| PR3#1 | 1 | `431be15` | Outcome on record, no classification | A classification with evidence at HEAD |
| PR3#2 | 1 | `431be15` | Outcome on record, no classification | A classification with evidence at HEAD |
| PR3#3 | 1 | `431be15` | Outcome on record, no classification | A classification with evidence at HEAD |
| PR3#4 | 1 | `431be15` | Outcome on record, no classification | A classification with evidence at HEAD |
| PR3#5 | 1 | `431be15` | Outcome on record, no classification | A classification with evidence at HEAD |
| PR3#6 | 1 | `431be15` | Outcome on record, no classification | A classification with evidence at HEAD |
| C-7 | 1 | `431be15` | Outcome on record, no classification | A classification with evidence at HEAD |
| H3-1 | 3 | `968d544` | Outcome on record, no classification | A classification with evidence at HEAD |
| H4-1 | 4 | `a6f82aa` | Outcome on record, no classification | A classification with evidence at HEAD |
| H4-2 | 4 | `a6f82aa` | Outcome on record, no classification | A classification with evidence at HEAD |
| C-8 | 4 | `2f91ef2` | Outcome on record, no classification | A classification with evidence at HEAD |
| C-9 | 4 | `2f91ef2` | Outcome on record, no classification | A classification with evidence at HEAD |
| C-10 | 4 | `2f91ef2` | Outcome on record, no classification | A classification with evidence at HEAD |
| H6-1 | 6 | `16abd05` | Outcome on record, no classification | A classification with evidence at HEAD |
| H6-2 | 6 | `16abd05` | Outcome on record, no classification | A classification with evidence at HEAD |
| C-25 | 6 | `16abd05` | Never triaged; the claim of H6-9 | A re-check at HEAD, then a classification (the cleanup is done in `02f6e96`) |
| H6-3 | 6 | `6e834e7` | Outcome on record, no classification | A classification with evidence at HEAD |
| H6-4 | 6 | `6e834e7` | Outcome on record, no classification | A classification with evidence at HEAD |
| H6-5 | 6 | `20bf32f` | Outcome on record, no classification | A classification with evidence at HEAD |
| H6-6 | 6 | `20bf32f` | Outcome on record, no classification | A classification with evidence at HEAD |
| H6-7 | 6 | `fc993c7` | Outcome on record, no classification | A classification with evidence at HEAD |
| H6-8 | 6 | `fc993c7` | Outcome on record, no classification | A classification with evidence at HEAD |
| H6-9 | 6 | `fc993c7` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-17 | 6 | `8469cf9` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-15 | 6 | `66c0e27` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-18 | 7 | `9a29626` | Answered only in an unposted draft | A classification with evidence at HEAD |
| C-23 | 7 | `9a29626` | NEEDS_REPRODUCTION; text not recorded | The finding text (Graphify review page, sign-in) or a later review that raises it |
| PR7-1 | 7 | `3ed9d61` | Never triaged; the claim of C-19 | A re-check at HEAD, then DUPLICATE of C-19 |
| PR7-2 | 7 | `3ed9d61` | Never triaged | A reproduction at HEAD, then a classification |
| PR7-3 | 7 | `71e9801` | Never triaged; the claim of C-21 | A re-check at HEAD, then DUPLICATE of C-21 |
| PR7-4 | 7 | `71e9801` | Never triaged; the claim of C-19 | A re-check at HEAD, then DUPLICATE of C-19 |
| PR7-5 | 7 | `71e9801` | Never triaged; text not recorded | The finding text (Graphify review page, sign-in) or a later review that raises it |
| R8-P1-production-447 | 7 | `ded77a4` | STILL_OPEN with no fix: sharing the record lock is the owner's decision | The owner's decision, then a fix with a regression test |
| PR7-6 | 7 | `ded77a4` | Never triaged; text not recorded | The finding text (Graphify review page, sign-in) or a later review that raises it |
| PR7-7 | 7 | `e3ae177` | Never triaged; text not recorded | The finding text (Graphify review page, sign-in) or a later review that raises it |
| R10 | 7 | `d771c79` | STILL_OPEN with no fix: left to the run lifecycle work | A fix with a regression test |
| PR7-8 | 7 | `d771c79` | Never triaged; the claim of S11-5 | A re-check at HEAD, then DUPLICATE of S11-5 |
| S11-8 | 7 | `81dd6bd` | NEEDS_REPRODUCTION; text not recorded | The finding text (Graphify review page, sign-in) or a later review that raises it |
