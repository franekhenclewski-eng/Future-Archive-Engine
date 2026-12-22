# Testing and verification

Verification has five levels. They answer different questions and are never merged into one "OK".

| Level | Question | How | Where |
|---|---|---|---|
| 1. Static | Does it compile? Is it formatted? Are the engines compatible? Are the dependencies allowed and the lockfile sound? Is no secret in the history or the tree? | `npm run typecheck`, `npm run format:check`, `npm run fae -- engines`, `node scripts/deps-report.mjs --check`, `npm audit --omit=dev --audit-level=high`, `node scripts/audit-signatures.mjs` (`npm audit signatures`; a checksum-pinned npm 11 audits again only after npm/cli#10300's `EMISSINGSIGNATUREKEY`, [DEPENDENCIES.md](DEPENDENCIES.md)), gitleaks with `.gitleaks.toml` | CI `static-and-unit` and `secret-scan` |
| 2. Unit and architecture | Are pure functions, contracts, boundaries and docs right? | `npm test` (vitest, every file); `npm run test:quick` for the inner loop | CI `static-and-unit` |
| 3. Integration and render | Do the projects validate? Does the runtime build? Do a draft still and a draft shot render? | see the CI job | CI `integration-render` |
| 4. Production-quality verification | Does a whole film pass technical QC, and is it production-ready? | `npm run fae -- produce <id> --quality draft\|preview\|final`, then `output/<id>/qc/report.md` | manually, or the `draft-film` CI job (draft + scratch voice: a pipeline check, never a production-ready film) |
| 5. Human approval | Is the script right? Is the film good? | a person reads `script.md` and watches the MP4, then runs `fae approve <id> script\|film` | never automated |

In CI, the package install step has a 6-minute limit: on 2026-12-04 a hung apt mirror held `integration-render` for
over 12 minutes. If that step times out, re-run the failed jobs. The code under test is not at fault.

A technical QC PASS is **not** an approval. Production readiness (`ready-for-review` or `blocked`) is reported
separately from the technical status. Technical QC, production readiness, creative review and approval are four
separate states; `npm run verify` checks none of them.

## Commands

```bash
npm run check                                   # typecheck + format check + every vitest file: before and after every change
npm run -s verify -- --preflight                # read-only: git, HEAD against the remote, worktrees, CI runs for HEAD (~3 s)
npm run -s verify -- --quick                    # inner loop, never a gate: environment, typecheck, format check, test:quick (~3–3.5 min)
npm run -s verify                               # the full procedure at the end of a stage (vitest alone ≈ 10 min on 4 vCPU: run it in the background)
npm run test:quick                              # every test file except the heavy ones in tests/tiers.json
npx vitest run tests/architecture.test.ts       # boundaries, entry points, cycles
node scripts/deps-report.mjs --check            # licences, lockfile sources/integrity/install scripts, .npmrc, docs/DEPENDENCIES.md up to date
npm run graphify -- check                       # the Graphify ledger: format, lifecycle states, relations, coverage lines, metrics block (offline)
npm run graphify -- status                      # open Graphify claims, accepted risks, fixes not verified, what is recorded for HEAD
npm run fae -- validate <id>                    # spec, story critique, series voice
npx tsx src/cli/lookdev.ts <id> preview S05:1.8 # look-dev stills
npm run fae -- produce <id> --quality draft     # whole film, fast (unapproved scripts allowed, labelled)
```

`npm run check` stays the rule before and after every change (CLAUDE.md). `npm run verify` is the one entry point
for everything else; it runs the steps below in a fixed order, and a failing step does not stop the run.

## `npm run verify`: three verdicts

| Verdict | Values | Rule |
|---|---|---|
| Local | `pass` (exit 0), `fail` (exit 1), `incomplete` (exit 2); 64 is a usage error. Exit 1 means a check failed and nothing else: verify also exits 2 when it could not run (not a git checkout, an error of the script itself) or could not write its report after a run that would have passed (a failed check stays exit 1), and 129, 130 or 143 when it was interrupted | `pass` only when no required step failed, was skipped, blocked or not run. A failure of any local step, required or not, is `fail`. A step whose command did not run to a result (not found, past its time limit, ended by a signal) is `blocked` with that reason, never `fail` and never `pass`: nothing was learnt about the code, so a required one makes the verdict `incomplete`. So is a vitest run, the first or the re-run, that exits 129, 130 or 143 with no JSON report, or with one that shows no failure (the signal came after the report was written: nothing failed, but the run did not finish): an outside signal ended it (vitest's own handler exits 130 on SIGINT and 143 on SIGTERM and writes no report; vitest has no SIGHUP handler, so a SIGHUP leaves it no exit code, and a shell reports it as 129). A report that shows a failure is still a `fail` whatever the exit code, and any other exit with no report is a `fail`. Skipped tests are listed by name in the verdict line and never counted as passed; when the test step left no report (blocked, timed out, no readable JSON), the line says "no test report", never "no test skipped". When the branch changes Blender code or setup since `origin/main` (the Cycles backend `src/engines/cycles/`, `poc/`, `scripts/setup-blender.sh`, `config/blender.json`, Python files, and what the Blender-gated tests import or read outside them: `src/core/scene-contract.ts`, `src/engines/character/characters.ts`, `config/render.json` (its `cycles.blender` is a Blender they may run, and the walking-character test renders with its draft profile) and the hybrid testbed's `testbeds/testbed-hybrid-control/project.json`, or `projects/testbed-hybrid-control/project.json` should one exist), a skipped Blender-gated test blocks a pass; with no `origin/main` to compare with, any skipped Blender-gated test blocks a pass, since a change to that code cannot be ruled out. A failure that is only timeouts (every failure message of every failed test is a test or hook timeout) is re-run once alone with `--maxWorkers=1`; if it then passes it is "timeout-under-load": `incomplete`, never `pass`. Each run's reports are deleted before it starts (the first run's JSON report and errors record, the re-run's own JSON report), so a file another run left never stands in for a run that wrote none. An error vitest reports for a test file itself (a top-level `afterAll` hook that throws or times out, a collection error) is a `fail`, also when a test of that file timed out. So is an error vitest's JSON report leaves out, in any file: an error of a describe block (its `beforeAll` or `afterAll` hook) and an unhandled error or rejection. F6 records those with its own reporter, `scripts/lib/vitest-errors-reporter.mjs`, next to the JSON report, and names them in its reason; a missing or unreadable record of them is a `fail` too. An error of a `globalSetup` teardown is not recorded (vitest reports it after the run ends); the configuration has no `globalSetup`. |
| CI for HEAD | `success`, `failure`, `blocked`, `in progress`, `incomplete`, `none`, `not checked` | One `ci.yml` run per event (push, pull_request) for the exact HEAD commit: the newest run of the current branch, else the newest of another branch (the same commit can be on several branches, each with its own runs). A run in which no required job ran (cancelled before any had a result, as when its branch was pushed again) is passed over when another run of that event for the commit has a result. Counted jobs: `static-and-unit`, `integration-render`, `secret-scan`. A failed job that executed no step is "blocked (not started)" (for example an Actions billing block), not a failure. `draft-film` is dispatch-only: skipped there is neither a pass nor counted. A required job skipped, cancelled or missing is `incomplete`. The full tier reads CI again at the end when it was `in progress` or `none`; the quick tier does not read it. |
| Graphify for HEAD | always "not checked by this script (agent step)", followed by what the Graphify ledger records for HEAD | The agent reads the review for HEAD with the review tool and reports it as completed (findings triaged, actionable defects fixed with a regression test), pending or missing. Reviews exist only for pull requests: while pull requests are disabled (owner action O1 in [security/PUBLIC_REPOSITORY_SECURITY.md](security/PUBLIC_REPOSITORY_SECURITY.md)) a commit's review is missing. Never report it as passed while it is pending or missing. The line ends with the ledger's clause (`graphifyLedgerClause`, from the text of [reviews/GRAPHIFY_LEDGER.md](reviews/GRAPHIFY_LEDGER.md) only): "review of `<sha>` recorded" with its coverage (complete, partial, unknown or not recorded) and the findings Graphify counted, or "no review of `<sha>` recorded", and the open claims with how many are high-risk (P0, P1) and of unknown severity. A recorded review is what the ledger says, not a pass; a partial one is not a complete review. |

The report goes to `output/verify/<sha>-<UTC>.json` and `.md` (with the vitest JSON report next to them). It records
no host name, user name or home path: the home directory is written `~` as HOME and as the user database name it, so
also when HOME is empty or `/`. When the report cannot be written (`output/verify` cannot be created, the disk
is full), the steps still run and the summary is still printed, with "the report was not written" in its local
verdict line; a run that would have passed is then `incomplete`, and F6 is blocked when it has nowhere to write its
own report. `output/` does not survive the container: paste the printed Markdown summary
(the three verdicts, every step, the skipped tests and the warnings) into the integration merge-commit body or the
pull request body. Options: `--workers N` (or `FAE_TEST_WORKERS`) passes `--maxWorkers` to vitest; `--no-fetch`
skips `git fetch`; `--with-render` (full tier only) asks for the draft shot render, which is refused until scratch
isolation exists (F13). A missing option value or an unknown option is a usage error: nothing runs. The step table and the verdict rules are pure functions in `scripts/lib/verify-steps.mjs`, tested by
`tests/verify.test.ts`; Part VI packages add their steps there instead of writing new runners.

Every command of a step runs in its own process group (`scripts/lib/verify-run.mjs`). A command that runs past its
step's time limit has the whole group ended (SIGTERM, then SIGKILL five seconds later), so a timed-out step leaves no
vitest worker, ffmpeg, Chromium or Blender running behind the report. When verify itself is interrupted (SIGHUP,
SIGINT or SIGTERM: exit 129, 130 or 143, with no verdict and no report), the groups of the commands still running get
SIGTERM as it exits; there is no SIGKILL after it, so a command that ignores SIGTERM runs on. What it cannot end: a
process that left its group (one started detached), that command on an interrupt, and anything at all when verify is
ended with SIGKILL. A process that left its group can keep the command's output open; verify does not wait for it: one
second after the SIGKILL it stops reading that output and the step is `blocked` as timed out. When the command itself
has exited, verify stops reading one second after it finds no process of its group left (it looks every 100 ms), and the step goes by the command's
own exit code (a process of the group that holds the output is waited for, and ended at the limit). The same exit paths
remove F12's scratch copy of the tree.

## Verification inventory

Tiers: P = `--preflight`, Q = `--quick`, F = full (default). "Required" steps decide the local verdict; the others
are reported. Times are measured on the 4-vCPU container unless marked CI.

| Step | Command | Tiers (required) | Local / CI | Tool detection | Skipped, blocked or not run means | Time |
|---|---|---|---|---|---|---|
| P1 git | `git fetch --prune origin`; `git status --porcelain=v1 -z`; `git rev-list --left-right --count HEAD...@{u}` and `HEAD...origin/main`; `git worktree list`; `git branch --merged origin/main` | P (yes), Q (no), F (yes) | local | git | blocked: uncommitted changes to tracked files, or untracked files that the steps read (under `src/`, `tests/`, `scripts/`, `config/`, `poc/`, `projects/`, `testbeds/` or `assets/`, or a top-level `.ts`, `.js` or `.json` file): commit first, the verdict must describe HEAD, and a step that passes with such a file says nothing about a commit that lacks it. Other untracked files, divergence, a gone upstream, a shallow clone, locked worktrees and merged local branches are warnings | ~1 s |
| P2 CI for HEAD | `gh api repos/<owner>/<repo>/actions/runs?head_sha=<HEAD>` and the jobs of the `ci.yml` run that decides each event (see the CI verdict) | P, F (CI verdict) | GitHub | runs the real query (not `gh auth status`, which can fail while queries work) | skipped: gh missing or the query failed; the CI verdict is then "not checked" | ~1 s |
| P3 Graphify | the review tool; the reason adds what the Graphify ledger records for HEAD (see the Graphify verdict) | P, Q, F (Graphify verdict) | agent | none | always not run by the script (see the Graphify verdict) | — |
| P4 GitHub settings | `gh api repos/<owner>/<repo>` and `…/rulesets/<id>` | P, F (reported) | GitHub | real query | skipped when unreadable; warns while pull requests are disabled or the token can bypass a ruleset (owner actions O1, O2) | ~1 s |
| Q0 environment | Node against `engines.node`; npm; `ffmpeg -filters` (the filters `scripts/setup.sh` checks); python3; Blender (`FAE_BLENDER`, PATH, `/opt/blender-*`); Playwright's Chromium path; gitleaks | Q, F (yes) | local | as listed | fail: Node outside `engines.node`. Missing tools are listed; they decide later skips | 1 s idle, 17.5 s under load |
| Q1 dependency gate | `node scripts/deps-report.mjs --check` | F (yes) | both (CI runs it before `npm ci`) | — | — | <1 s |
| Q2 typecheck | `npm run -s typecheck` | Q, F (yes) | both | — | — | ~13 s |
| Q3 format | `npm run -s format:check` | Q, F (yes) | both | — | — | ~13 s |
| Q4 engines | `npm run -s fae -- engines` (must print `compatibility: OK`) | F (yes) | both | — | — | ~2 s |
| Q5 validate | `npm run -s fae -- validate <id>` for every `projects/*/project.json` and `testbeds/*/project.json` | F (yes) | both (CI: projects only) | — | warnings allowed; any error fails; blocked when no spec is invalid and a validation gave no result (3 min limit per spec) | ~1.6 s per spec (13 specs: 3 projects, 10 testbeds) |
| D1 docs fast check | `npx vitest run tests/docs.test.ts tests/docs-images.test.ts tests/repo-hygiene.test.ts tests/resources.test.ts` | F (yes) | local (part of F6 in CI) | — | — | ~2 s |
| F6 tests | `npx vitest run --reporter=default --reporter=json --outputFile.json=… --reporter=./scripts/lib/vitest-errors-reporter.mjs` with `FAE_VITEST_ERRORS_FILE=….errors.json` (`--quick`: with `FAE_TEST_TIER=quick`) | Q, F (yes) | both (CI: `npm test`) | ffmpeg with those filters | blocked without ffmpeg; timeout-under-load is blocked (see the local verdict); blocked when the run (limit 60 min, quick 30 min) or the re-run alone (20 min) gave no result (also exit 129, 130 or 143 with no JSON report or with one that shows no failure: an outside signal ended it) | full: 245 s wall in CI with 3 workers (661.6 s summed per-file time, run 49382085660), ≈ 10 min locally under load; quick: 2.7–2.8 min with `--workers 1` (measured before `tests/shot-qc.test.ts` built its fixtures once) |
| F7 skip audit | from F6's JSON report, against the change set since `origin/main`: `git diff --name-only --no-renames -z <merge base> HEAD` (a moved file counts at both its paths) and the local changes of `git status --porcelain=v1 -z` (both paths of a rename). Paths are read NUL-separated, so a name git would print quoted (non-ASCII, a space, a quote) is compared as it is on disk | Q, F (yes) | local | — | blocked: Blender code changed (or no `origin/main` to compare with) and Blender-gated tests were skipped (enable with `scripts/setup-blender.sh`; two tests also need the MakeHuman assets, see below) | <1 s |
| F8 runtime bundle | `npm run -s build:runtime` | F (yes) | both (CI `integration-render`) | — | — | ~2 s |
| F9 draft still | `npm run -s fae -- stills archive-001-the-last-signal S04:1.5 --quality draft` | F (no) | CI `integration-render` | — | not run locally: no render runs on ARCHIVE 001–003 (a render writes the tracked `production.json`) until Part VI WP1's `FAE_PROJECTS_DIR`/`FAE_OUTPUT_DIR` scratch isolation exists; then on a scratch copy of a testbed | — |
| F10 advisories | `npm audit --omit=dev --audit-level=high` | F (yes) | both | npm registry | skipped: registry unreachable (then `incomplete`); blocked: `npm audit` gave no result (3 min limit; then `incomplete` too) | <1 s |
| F11 signatures | `node scripts/audit-signatures.mjs`: `npm audit signatures`, and the pinned npm 11.21.3's second pass only when the first fails with the `EMISSINGSIGNATUREKEY` of npm/cli#10300 ([DEPENDENCIES.md](DEPENDENCIES.md), "Registry signature gate"); the same command as CI | F (yes) | both | npm registry | without a second pass, as before: skipped when the registry is unreachable (a DNS, connection or TLS error, or an HTTP 5xx or 429 answer, as through a proxy that cannot reach the host), any other npm error fails with npm's error code and message as the reason. After a second pass its `[audit-signatures] verdict:` line decides: pass on exit 0 with a `pass` verdict; anything else fails, also a second pass that could not download or check the pinned npm or found the registry unreachable (never a skip). Blocked as F10 (6 min limit). In a git worktree whose `node_modules` is a symbolic link to another checkout's, npm audits only 16 packages, not the 112 installed ones (measured on 2026-12-20): run it where `node_modules` is a directory for the full count | ~6 s; ~20 s with a second pass |
| F12 secret scan | `gitleaks git --config .gitleaks.toml --redact --no-banner .`, and `gitleaks dir` over a copy of the tracked and untracked, not ignored files (listed with `git ls-files -z -co --exclude-standard`: NUL-separated, so a file whose name git would print quoted is copied too; symbolic links, nested repositories and files deleted in the working tree have nothing to copy). The copy holds untracked files, so it stays inside the checkout, in `output/verify/tree-<pid>-…` (git-ignored), and is removed when the step ends and when verify is interrupted; a run ended with SIGKILL leaves it there, and the next F12 removes it (once it is an hour old if that run was on Linux, in another PID namespace or on another machine: its pid does not name it here) | F (no) | CI `secret-scan`; locally only with gitleaks on PATH or in `$GITLEAKS` | PATH, `$GITLEAKS` (never the downloaded copy in `assets/cache`: `config/resources.json` keeps it out of package scripts) | skipped without the binary; blocked when the files of the tree could not be listed, a listed file could not be read for the copy, or a gitleaks run gave no result (10 min limit each), or a copied file was gone from the copy after the scan (another run removed the copy meanwhile): nothing was found, but not everything was scanned; blocked too when the copy could not be removed after the scan (verify tries again when it exits). A leak found by either run is a fail whatever else happened. F12 is not required, so its `blocked` shows in the report without changing the local verdict; the CI verdict counts `secret-scan` | — |
| F13 draft shot render | `npm run -s fae -- render <id> --shot S01 --quality draft --workers 1` | F (no; opt-in `--with-render`) | CI `integration-render` | — | not run, as F9 | — |
| E1 end guard | at the start and at the end: `git rev-parse HEAD`, `git status --porcelain=v1 -z`, the staged changes (`git diff-index --cached HEAD`) and a SHA-256 of every file with a local change and of every untracked, not ignored file (`git ls-files -z -o --exclude-standard`, so also the files inside an untracked directory) | P, Q, F (yes) | local | git | fail: "HEAD moved … while verification ran" (a commit, checkout or reset meanwhile: the steps did not all run on the commit the report names) or "verification modified the working tree" (a new or gone status entry, other content in a file that was already modified or untracked, a new file in an untracked directory, other staged content). An edit or commit made by anyone while it runs also fails it, so do not touch the tree meanwhile. It cannot see: a git-ignored file (the steps write under `output/` and `dist/`), a change undone before the end, a file over 16 MiB that keeps its size and modification time, the inside of a nested repository. What git could not tell at one end is not compared (a failed `git status` at one end is no difference: its entries are unknown there, not gone); blocked when git could not tell the state and no difference was seen | <1 s |

Not in `npm run verify`, and why: what `npm run fae -- characters check` compares is asserted in `tests/cycles.test.ts`
and `tests/character-visual-poc.test.ts`, and `tests/resources.test.ts` runs `node scripts/resources-report.mjs --check`,
all inside F6. Film-level QC (`produce`, then `qc/report.md`) is "not run" unless a `draft-film`
dispatch exists for HEAD or a scratch-copy film was produced; Flite narration in such a film is scratch.

In a git worktree the git-ignored caches of the main checkout are absent. The tests that need the MakeHuman assets then
skip: one in `tests/interaction.test.ts` and, where Blender is installed, two in `tests/cycles-blender5.test.ts`, one in
`tests/appearance-delete-verts.test.ts`, the one in `tests/cycles-abort-blender.test.ts`, both in
`tests/character-production-blender.test.ts` and the heavy one in `tests/character-sequence-blender.test.ts` (which
needs Chromium too); and F7 blocks a pass when Blender code changed. Point them at the main checkout's copy (read
only): `FAE_MAKEHUMAN_DIR=<main checkout>/assets/cache/makehuman npm run -s verify`.

For F7 a Blender-gated test file counts as Blender code too, and so does the code these tests run (`GATES` in
`scripts/lib/verify-steps.mjs`: the Cycles backend, `poc/`, every `.py`, the Blender setup script, the Blender and
render configuration, the scene contract, the character library, the body, dressing and character stages of the
pipeline, the character-sequence command, and the testbeds and bodies the tests use): a branch that changes one while a
test is skipped gets no pass, since the test never ran on it. `tests/blender-validation.test.ts` finds the test files
that look for a Blender by their use of `findBlender`, however the skip is written, and fails when one is missing from
the gate, from the runner's list below or from the skip hints.

Blender-dependent validation is a runner of its own, not a verify step: `npx tsx scripts/blender-validation.mjs`
([production/BLENDER_VALIDATION.md](production/BLENDER_VALIDATION.md)). It makes the artefacts that gated tests read,
runs every gated vitest file with the JSON reporter (`GATED_FILES` in `scripts/lib/blender-validation.mjs`: eleven
files, 24 gated tests), where a skipped test is `not-run`, then the PoC adapter tests and the C10 measures. Exit 0 when
every item passed, 1 when one failed, 2 when one did not run; the report is
`output/_blender-validation/<run>/report.json`.
CI has no Blender: the tests that start it skip there.

## CI jobs and verify steps

| CI job (`.github/workflows/ci.yml`) | What it runs | verify steps | In the CI verdict |
|---|---|---|---|
| `static-and-unit` | dependency gate (before `npm ci`), typecheck, format check, engines, `npm test`, `npm audit` and the signature gate (`node scripts/audit-signatures.mjs`) | Q1, Q2, Q3, Q4, F6, F10, F11 | yes |
| `integration-render` | validate every project and testbed, runtime build, the Chromium-gated test files (four vitest runs: the one-browser files two at a time, then pipeline-run, render-stage-parity and continuity-runtime each alone; every run is made, and a skip or a failure in any of them fails the step), draft still, draft shot render | Q5 (projects only), F8, F9, F13 | yes |
| `secret-scan` | gitleaks 8.30.1 (SHA-256 checked) over the history and the tree | F12 | yes |
| `draft-film` | dispatch only: makes a draft film with scratch narration and uploads its QC report, not the film | none (film-level QC) | never; skipped is not a pass |

GitHub requires no status check yet; which checks `main` requires is owner action O2. CI has no Blender and no
speech models, so their tests are skipped there: compare a local run with CI by test name, not by totals.

The Chromium-gated test files (a `skipIf` on `HAS_CHROMIUM`, less the Blender-gated
`tests/character-sequence-blender.test.ts` and `tests/scenario-g-recovery.test.ts`, which takes 10 to 13 minutes
locally and runs locally only: the job's budget below has no room for it; `tests/ci-workflow.test.ts` keeps the step's
list equal to them) skip in `static-and-unit` and run in `integration-render`, in four vitest runs
(`tests/ci-workflow.test.ts` pins this schedule):

- **Schedule.** `camera-rigs`, `encode-equivalence`, `frame-seek-determinism`, `runtime-session` and
  `shot-render-frames` share one run at `--maxWorkers=2`. `pipeline-run` (its render stage opens 3 browsers:
  `cpus − 1` workers), `render-stage-parity` (its 3-worker pass opens 2) and `continuity-runtime` each run alone,
  because one SwiftShader render uses most of the 4 vCPU. Every run is made, also after a failure; the skip check reads
  every run's JSON report, and the step fails at the end.
- **Evidence.** Runners of one image differ 2–3x: 60 draft shot renders took 40–84 s. At `d273efd`, on a slow runner
  with `pipeline-run` beside two other browser files, `pipeline-run` passed its 600 s limit and `render-stage-parity`
  its 900 s limit (run 50664050972). Beside the other files' browsers, `continuity-runtime`'s first test timed out at
  300 s in the CI of pull request 18; alone it takes about 27–50 s locally, and 69–77 s in a local run of all eight
  files at once. The resume test of `tests/shot-render-frames.test.ts` renders S03 about twice over in three browser
  sessions: 204 s in one CI run, more than its old 300 s limit in another.
- **Sizing rule.** It covers the limits set with this schedule: each is at least 1.5x the test's time on a runner 3.0x
  as slow as the fastest CI runner seen, in its own schedule, and at least 1.5x the slowest time CI measured for it
  while it passed. Limits: `pipeline-run` 900 s, `render-stage-parity` 1800 s (377 to 616 s in nine CI runs of
  2026-12-20 to 22), the two Chromium tests of `encode-equivalence` 360 s, the resume test 900 s.
  The job has 90 minutes, sized from the same nine runs. On the 3.0x runner, in minutes: setup 1.7 + the
  one-browser run at 2 workers 25.8 + `pipeline-run` 8.7 + `render-stage-parity` 18.9 + `continuity-runtime` about
  12 (an estimate: 560 s for its first test) + the draft still and shot render 2.7 = about 70; with parity running to
  its 1800 s limit, about 81; with both heavy files at their limits, about 87, still under 90. `frame-seek-determinism` draws four tiers since 2026-12-22: 401
  and 372 s in the first two CI runs, 175 and 164 s of it for preview and high, which took the one-browser run from
  341-353 to 515-558 s on runners of that class. The whole job took 24 and 27 minutes. The first test of
  `continuity-runtime` has 600 s: it took 214 to 261 s in CI, too close to its old 300 s; its other two take 9 to 22 s
  and keep 300 s. Parity alone above about
  1200 s on any runner calls for a look at its cost before its limit is raised again.
- **Tests that start the command line** (`cli-commands`, `cli-engines`, `preflight-cli`, `paths`, `deliver`,
  `character-visual-poc`, two of `cycles-abort`) have 120 s: a start of `src/cli/main.ts` takes about 1.5 s in CI and
  took 20 to 30 s on a 4-vCPU session machine at load 35, where the old limits of 20 to 60 s failed tests that pass.
  The limit only guards against a hang.
- **Every other test** has the general limit of `vitest.config.ts`, 120 s. It was 60 s until a full run beside renders
  stopped two tests at it: the bit-reproducible delivery of `encode` and the scalp test of `character-detail-hair-surfaces`,
  whose whole files take 14 and 32 s on their own.
- **Started from a git hook**, a run gets `GIT_DIR` and its companions, and the `git init` of a test in its temporary
  directory then writes into this repository's configuration. `vitest.config.ts` takes these variables out before the
  test workers start (`dropGitLocation` in `scripts/lib/verify-steps.mjs`).
- **General rules.** A vitest timeout fails a test but does not stop it: its async work goes on. On the session the
  continuity tests once shared, the timed-out test went on loading its shots into the page the next test sampled. So no
  Chromium test shares a runtime session with another test. Every Chromium test that renders opens its sessions through
  `withOwnSession` (`tests/runtime-test-session.ts`), which closes them when vitest aborts the test's `signal`; a test
  that drives a whole run passes the signal on instead (`pipeline-run` to `runPipeline`, `render-stage-parity` to its
  render-stage context, whose job graph drops its sessions on the abort). Parametrised Chromium tests use `it.for`,
  which hands the test its context; `it.each` does not.
- **Progress logs.** A Chromium test that renders for minutes logs its progress, so a timeout in CI shows where the
  time went:
  - `continuity-runtime`: each shot as it resolves;
  - the resume test: each of its three phases, with its time;
  - `render-stage-parity`: each pass;
  - `pipeline-run`: the runner's stages and the render progress (its info log), then each stage's seconds;
  - `encode-equivalence`: each tier's frames;
  - `frame-seek-determinism`: each shot.

## Quick tier and focused runs

- `npm run test:quick` (`FAE_TEST_TIER=quick`) leaves out the 18 heavy files listed in `tests/tiers.json`, each with
  its reason: eight that took 10 s or more each in CI run 49382085660, the two Blender-gated files from before Part VI,
  seven of Part VI that skip in CI's unit job, and `tests/floating-promises.test.ts`, which type-checks the whole
  program. Four of the seven start Blender (`tests/cycles-abort-blender.test.ts`,
  `tests/character-production-blender.test.ts`, `tests/cycles-locomotion-blender.test.ts` and the whole of
  `tests/character-sequence-blender.test.ts`), and three need Chromium (`tests/continuity-runtime.test.ts`, about
  34–41 s locally, `tests/pipeline-run.test.ts`, about 150 s, and `tests/scenario-g-recovery.test.ts`, 10 to 13 minutes,
  which runs locally only, not in CI). `tests/encode.test.ts` and `tests/dir-lock.test.ts` also take 10 s or more in CI
  but stay in the quick tier: they cover the encode and lock code of the pipeline.
  `tests/camera-rigs.test.ts` (Chromium, about 27 s locally) stays too. Five Part VI files that run in CI's unit job
  stay under the 10 s line there, so they stay: in CI run 50664056366 `tests/catalogue.test.ts` took 9.8 s,
  `tests/compose-master.test.ts` 5.1 s, `tests/transports.test.ts` 8.3 s, `tests/deliver-version.test.ts` 6.4 s and
  `tests/fetch-delivery-artifact.test.ts` 4.9 s; each alone, locally at load 4.7–5.6, they took 14.2, 8.0, 9.7, 11.2 and
  8.3 s. Per-file CI times vary between runs: in run 50664056366 six quick-tier files took 10–24 s
  (`tests/verify.test.ts`, `tests/shot-render-frames.test.ts`, `tests/cli-quality.test.ts`, `tests/dir-lock.test.ts`,
  `tests/renderer-comparison.test.ts`, `tests/register-stage.test.ts`); the tiers have not been measured again against
  it. `tests/shot-qc.test.ts` took 75.8 s in CI run 49382085660; it now builds each test image once and takes about 1.2
  s locally. A new test file is in the quick tier unless it is listed there. It never replaces the full run: `npm test`,
  `npm run check`, `npm run verify` and CI run every file (`npm test` sets `FAE_TEST_TIER=full` itself, so an exported
  value cannot shrink it; a bare `npx vitest run` follows the variable). An unknown `FAE_TEST_TIER` value is an error.
- `npm run test:changed` (`vitest run --changed`) runs the tests that import changed files. It misses tests that
  read files through fs or git (docs, docs images, repo hygiene, resources): run the docs fast check for those.
- Docs-only change:
  `npx vitest run tests/docs.test.ts tests/docs-images.test.ts tests/repo-hygiene.test.ts tests/resources.test.ts`
  (the same files as step D1; `tests/verify.test.ts` keeps the two equal). A new document must be added with
  `git add` before this passes: links and paths count only when their target is tracked.

## Tests by area

A vitest filter matches file names as substrings, so an area command can also pick a file of another area. The
counts are what `npx vitest list --filesOnly <filters>` listed for each command when the table was last updated
(Stage III Part VI (global stage 4), WP11, which added `tests/scenario-g-recovery.test.ts`; package X19 then added
`tests/cycles-contract-scope.test.ts`, skinning 2.0.0 `tests/deformation-skinning.test.ts`, the CI package script
`tests/ci-packages.test.ts`, and the close-out of 2026-12-22 `tests/character-sequence-args.test.ts`,
`tests/cli-engines.test.ts`, `tests/deformation-rig-export.test.ts`, `tests/floating-promises.test.ts` and
`tests/look-rooms.test.ts`): 257 files in all. All files: `npm test`.

| Area | Focused command | Files |
|---|---|---|
| Physics (garment contact, feet, equipment, Rapier, Jolt) | `npx vitest run physics` | 9 |
| Deformation (skinning, correctives, contact, rig export) | `npx vitest run deformation` | 11 |
| Motion (rig, locomotion, blending, QC, reference scenario); the filter also matches `locomotion-*` | `npx vitest run motion` | 13 |
| Locomotion plan and foot contact (gait, pin, legacy walk, metrics, the QC check) | `npx vitest run gait locomotion foot-contact contact-metrics` | 11 |
| Character detail (face, eyes, mouth, hair, dynamics, LOD) | `npx vitest run character-detail` | 17 |
| Character system (bodies, appearance, identity, assets, grasp) | `npx vitest run appearance identity body cast-body character-system character-variants character-posture character-e2e character-artifacts asset-registry asset-manifest grasp grip interaction posture faces gltf-import exchange` | 31 |
| Audio and narration | `npx vitest run audio voice narration-qc sound-picture` | 6 |
| Rendering, look and Cycles | `npx vitest run cycles look lighting falloff inscatter shadow-plate probe-cap occlusion optics` | 22 |
| Pipeline, delivery and encode | `npx vitest run pipeline run-lifecycle queue deliver draft-history encode dir-lock` | 19 |
| Story, spec and editing | `npx vitest run validate story generator storyboard timeline editing catalog cli-args` | 13 |
| QC | `npx vitest run qc readiness parity visual-quality framing` | 20 |
| Repository rules (architecture, contracts, docs, hygiene, dependencies, CI workflow, Python syntax, verification, setup script, Graphify ledger, engine surface, data formats, environment variables, canonical encodings, run modes, registry signatures) | `npx vitest run architecture engine-contracts docs repo-hygiene resources deps-report models-pinning local-paths ci-workflow python-syntax verify version setup-script graphify-ledger engine-surface data-formats env-registry env-example canonical run-mode audit-signatures` | 28 |
| Production runs (lifecycle, cancel, jobs, scheduler, render stage, records, journal, locks, CLI run options, paths) | `npx vitest run lifecycle cancel run-status jobs scheduler render-stage render-workers records journal atomic-write exit-hooks dir-lock-boot cli-commands cli-run-options pipeline-seams tests/paths` | 19 |
| Frames, encode, compose and video validation (and scenario G) | `npx vitest run frames frame-seek encode-equivalence compose encoding-presets video-validation qc-verdict-stability qc-report-atomic ffmpeg-bins capabilities image-stack scenario-g` | 17 |
| Catalogue, delivery and resources | `npx vitest run catalogue derive register-stage approve-version deliver transports clean disk-full estimate-disk render-report render-config downgrades preflight` | 18 |
| Character production, continuity and plans | `npx vitest run character-production character-plan character-qc qc-stage-characters character-sequence continuity production-plan testbed-scenarios camera-rigs body-generation-reuse` | 15 |
| Renderers and Blender validation | `npx vitest run render-backends renderer-comparison renderers-record blender-validation cycles-abort cycles-diagnostics cycles-stop cycles-frames visual-evidence visual-qc-coverage alpha-stats` | 12 |

What some of these files check:

| File | Covers |
|---|---|
| `architecture.test.ts` | import boundaries from manifests, public entries, no cycles, every engine registered and documented, no tool in `src/cli/` or `src/cli/commands/` reaching a repository tree through the working directory (a literal relative path to `path.resolve` or a file read or write, a `path.join` or `path.resolve` that starts with a tree's name, a path joined on `process.cwd()`) |
| `engine-contracts.test.ts` | SemVer ranges, compatibility check, config validation, bundle hash; the activation contract of every engine (ADR-048) and the activation report |
| `docs.test.ts` | Relative Markdown links resolve to tracked files or folders; every backticked `src/`, `tests/`, `scripts/`, `config/`, `poc/`, `docs/` path is tracked in git (a file, a folder holding tracked files, or a glob matching one; an untracked local file does not count, so the check gives the same answer locally and in CI). The old side of a move record (`` `old` → `new` ``, e.g. in CHANGELOG.md) must exist in git history instead, so history stays valid without exempting files. Docs paths named in tracked code and data must be tracked files; the allowlist needs a reason per entry and fails on a stale entry. Every `docs/*.md` file must be reachable from README.md through links (no folder is exempt: `REACHABILITY_EXEMPT` in `tests/docs.test.ts` is empty). Fixtures prove each check still fails on a broken input. CI checks out full history for it. |
| `docs-images.test.ts` | every tracked image under `docs/` is at most 300 KiB (307,200 bytes), except the legacy sheets allowlisted by name in docs/ASSET_STRATEGY.md; a stale allowlist entry fails |
| `ci-workflow.test.ts` | the public-repository CI rules, line-based: SHA-pinned actions whose comment has the form of one exact release (`# vX.Y.Z`, the form Dependabot rewrites; the release is not compared with the SHA), `persist-credentials: false`, `contents: read` and no write grant, trusted triggers only, no untrusted expression (`inputs`, `github.event`, `github.head_ref`, `env`, by property, index or whole context) in a `run:` script, dispatch inputs validated before use, no upload of anything but reports, logs and stills named as files outside a private repository (`publicUploads`), steps in a layout the rules can read, the `ci.yml` job ids, the dependency gate with plain node (`node scripts/deps-report.mjs --check`, never through `npm run`) before `npm ci`, the gitleaks pin equal to `config/resources.json`, grouped Dependabot entries; each rule has an inline negative control |
| `ci-packages.test.ts` | `scripts/ci-packages.sh` with stand-ins for `sudo` and `apt-get` (nothing is installed): a mirror that hangs costs one attempt, three failed attempts fail the step and install nothing, an argument that is not a package name is refused; every attempt fits into the step's limit, and no workflow calls apt-get itself |
| `python-syntax.test.ts` | a syntax check only, not a compatibility guarantee: every tracked `.py` file parses and compiles with the Python of the Blender install pinned in `config/blender.json` when it is present, otherwise with the system `python3` and `feature_version=(3, 11)` (best effort); skipped without Python |
| `asset-manifest-paths.test.ts` | every `fetch` script and non-URL `source` in `src/engines/cycles/assets.manifest.json` is a tracked file, and every asset with third-party files names its fetch script |
| `repo-hygiene.test.ts` | no secrets, local settings, heavy media, personal data or session links in tracked files; no agent configuration beyond `CLAUDE.md` and one `SKILL.md` per skill in the root `.claude/skills` (front matter: name and description only, written from column 0), no `.claude` directory below the root, no `.npmrc` setting off its list or with another value, none of the ten root scripts an install runs and no root `binding.gyp`; every non-permissive licence of a locked npm package named, as a whole id, in the npm row of `THIRD_PARTY_NOTICES.md` |
| `verify.test.ts` | the quick tier (`tests/tiers.json`) and the step table, verdict rules and parsers of `npm run verify` |
| `graphify-ledger.test.ts` | the Graphify ledger ([reviews/GRAPHIFY_LEDGER.md](reviews/GRAPHIFY_LEDGER.md)) through `scripts/lib/graphify-ledger.mjs` and `npm run graphify`: the real file has no problem (with the git rules: every fix commit is in the history, every `fails at` commit lacks the fix) and its "Metrics" block is the generated one; on synthetic ledgers, with a negative control for each rule: the row format, the lifecycle states and `State:` notes (VERIFIED only with a test that fails before the fix, or a later complete review of the same pull request), DUPLICATE, RECURRING and SIMILAR links, claims counted once, Coverage and Severity lines (a partial review is never complete), the recurrence guard from pull request 18 on, the check-run and summary-review readers of `coverage`, `verify`'s conclusive outcome; from the baseline `2183879` on, every ledger version is append-only against HEAD and no finding becomes VERIFIED by the frozen historical rule; the CLI's exit codes and an output that does not depend on the locale. The git-history tests skip on a shallow clone (CI checks out all of it) |
| `setup-script.test.ts` | `scripts/setup.sh` run as it is with stubs for ffmpeg, npm and npx first on PATH (nothing is installed, built or fetched): libx264 is found in an encoder list longer than a pipe holds, a missing encoder or filter still stops it, and a failed runtime build stops it with an error instead of "setup complete" |
| `floating-promises.test.ts` | no statement in `src`, `tests` or a root configuration file drops a promise, also in a branch of `?:`, `&&`, `||`, `??` or a comma, in a union or array type and in a `for` header: it is awaited, returned, given a handler or marked `void` (TypeScript's own checker, no linter; a control file proves both directions). A promise that is stored or given to a function (`forEach(async ...)`) is not followed |
| `cli-engines.test.ts` | the `fae engines` line of an engine says DISABLED only when `config/engines.json` can switch it |
| `version.test.ts` | the `package.json` version equals the newest numbered CHANGELOG section; lockfile root and Node range agree |
| `cli-args.test.ts` | option parsing (`--quality draft` is an option, not a shot) |
| `validate.test.ts`, `story-engine.test.ts`, `generator.test.ts` | spec validation, story engine, critique |
| `pipeline.test.ts`, `pipeline-v2.test.ts` | cache keys, verification, workers, QC analysis |
| `audio*.test.ts`, `voice.test.ts` | DSP, SFX, music, mix, TTS adapters, alignment; the Kokoro/Whisper round-trip runs only when the models are cached |
| `editing.test.ts`, `encode.test.ts` | captions, layout, reproducible delivery encode (needs ffmpeg) |
| `catalog.test.ts`, `character.test.ts`, `optics.test.ts`, `timeline.test.ts`, `math.test.ts` | catalog contract, characters, lenses, timeline handles, maths |
| `pipeline-seams.test.ts`, `cli-run-options.test.ts`, `cli-commands.test.ts` | the pipeline seams (ADR-044): the runner re-exports the moved names unchanged, the stage order, the guards that refuse run options the pipeline cannot honour yet, a signal module that loads no pipeline code; what `fae produce` and `fae render` hand the pipeline and the summary they print (no run is made); every `fae` command module is discovered and listed in the help |
| Cases of the WP11 activation (`frames.persist` `png` at every tier) | `pipeline-seams.test.ts`: the committed `config/render.json` keeps Three.js frames at draft, preview, high and final, and a file without the `frames` block, or a tier it leaves out, streams; `estimate-disk.test.ts`: the kept-frame sets the activation measured (102 frames of ARCHIVE 001 S07, 002 S01 and 003 S01 at each tier) stay under the disk bound, and the disk plan counts a kept set at the bound; `shot-render-frames.test.ts`: a render without `--frames` keeps its frames, releases them once verified and gives the intermediate of `--frames none`; `render-stage.test.ts`: without `--frames` every Three.js job is admitted against the disk at the bound; `preflight.test.ts` and `register-stage.test.ts`: the plan, the disk items, the run options and the recorded render configuration say `png` by default, and a `--frames none` run streams |
| `lifecycle.test.ts`, `run-status.test.ts`, `cancel.test.ts` | the production lifecycle (ADR-035): every cell of the run and queue transition tables, the completion evidence, the derived production phase and every phase × command pair; how a run records its status (an early stop is `running → stopped`); cancel and resume (a cancel request stops a run's executor at its next frame) |
| `jobs.test.ts`, `scheduler.test.ts`, `render-stage.test.ts`, `render-workers.test.ts`, `render-stage-parity.test.ts` | the render stage on its job graph (ADR-036): the job transition table, deterministic job ids and the job plan (cached shots done, longest first, slots, retries, dependencies); the scheduler with fake executors (dependency order, `drain` and `fail-fast`, settlement); the stage with fakes for the outside world; the stage's character preparation (ADR-045): one call per run, recorded in the run (`characters.json`), each Three.js shot drawn and keyed with the prepared models of its cast (a Cycles shot builds its own), and the preparation's error stopping the stage before any browser opens; its workers after a shot failed for good; and, with Chromium, that one and three workers draw the same shots as a plain sequential render |
| `atomic-write.test.ts`, `records.test.ts`, `records-sync.test.ts`, `journal.test.ts`, `exit-hooks.test.ts`, `dir-lock-boot.test.ts`, `paths.test.ts` | what a run writes and where: atomic writes (a reader sees the old file or the new one); every write of production.json and of the catalogue takes the record lock, so concurrent writers lose no update, and a signal or exit handler waits for it a bounded time; the run journal `output/<id>/runs/<runId>/`; synchronous exit hooks; lock owners across machine boots; where specs, records and output live (`FAE_OUTPUT_DIR`, `FAE_PROJECTS_DIR`) |
| `preflight.test.ts`, `preflight-cli.test.ts`, `estimate-disk.test.ts` | preflight with injected probes (no tool, no network, no render): what is an error, a warning or info, every check runs whatever fails, checks scoped to the stages a run reaches; `fae preflight` and `fae estimate` through the real CLI; disk figures with a basis (measured, benchmark, bound; an unknown size is a bound, never 0) and the disk plan of a run |
| `frames.test.ts`, `frames-command.test.ts`, `shot-render-frames.test.ts`, `encode-equivalence.test.ts`, `frame-seek-determinism.test.ts`, `cycles-frames.test.ts`, `alpha-stats.test.ts` | kept frames (ADR-037): the frames library (manifests, key changes, damaged frames, the writer's key guard); `fae frames`, which reports and changes nothing; an aborted Three.js shot resumes from its frames and encodes to the same intermediate as an uninterrupted render; a shot encoded from frame files is byte-identical to the streamed encode; the seek-determinism gate of frame-level resume; the Cycles backend with kept frames through a stand-in for Blender; transparency in kept frames |
| `scenario-g-recovery.test.ts` | scenario G, the WP11 gate of kept frames (ADR-037), with Chromium and ffmpeg's flite filter, locally only (10 to 13 minutes; not in CI): on scratch copies of testbed-temporal-reference at draft with `--frames png` and one worker, a run aborted in process once frame 37 of S02 is drawn, and a `fae produce` child killed with SIGKILL while S02 renders (at a moment when the last records are not flushed yet), both end `interrupted` after the reconcile; the resume (`fae resume`'s plan in process, `fae resume` in a child) keeps S01 cached, reuses the recorded frames of S02 (37, and at least k − 8 of the k files the kill left; the files without a record are deleted, counted as `framesDiscarded` in the render report, and drawn again) once the overlap canary matched, and makes a film whose framemd5 equals an uninterrupted run's; a lens edit of S02 after an interrupted shot render discards its kept frames and logs the KeyDiff (shotKey and payloadHash) |
| `encoding-presets.test.ts`, `compose-audio.test.ts`, `compose-stage.test.ts`, `video-validation.test.ts`, `qc-verdict-stability.test.ts`, `qc-report-atomic.test.ts`, `qc-thumbnail.test.ts`, `capabilities.test.ts`, `ffmpeg-bins.test.ts`, `image-stack.test.ts` | encode and validation (ADR-039): versioned encode presets whose arguments equal what every film was encoded with before they had names (HEVC refused, the ProRes master opt-in); the audio boundary of compose (`--audio none`); the compose stage validates the film it made; encoding validation on tiny real encodes; the QC verdict does not move with the new checks; QC replaces its files instead of rewriting them in place; the QC thumbnail frame; ffmpeg capabilities from real 6.1.1 listings; which ffmpeg runs (`FAE_FFMPEG`, `FAE_FFPROBE`) and its recorded build; sheet rows of a single input |
| `catalogue.test.ts`, `register-stage.test.ts`, `derive.test.ts`, `approve-version.test.ts`, `pipeline-run.test.ts` | the output catalogue (ADR-040): version numbers monotonic and never reused, across concurrent registrations and processes; the register stage makes a version of the composed film; the half-size preview and the poster derived from it; `fae approve <id> film [--version=<n>]` binds a version; and, with Chromium, a whole draft run of a testbed copy ends with its film registered |
| `render-config.test.ts`, `downgrades.test.ts`, `compose-master.test.ts`, `validate-delivery-outputs.test.ts` | the run's render configuration (ADR-042): every setting resolved once with its source, a hash of the values (not the sources, not the workers), the film's `fae_*` tags; downgrades (what a run used that was not asked for); the ProRes editing master as a second output of the film's own encode; the spec's opt-in delivery options, refused for ARCHIVE 001–003 |
| `deliver-version.test.ts`, `transports.test.ts`, `fetch-delivery-artifact.test.ts` | delivery by catalogue version and its transports (ADR-041): a package built from a version directory; where each transport may deliver (`local` is refused on a cloud container and on a CI runner); `scripts/fetch-delivery-artifact.sh` without the network: its refusals before any download, and an artifact that holds only the manifest and the QC report is BLOCKED, never VERIFIED |
| `clean.test.ts`, `disk-full.test.ts`, `render-report.test.ts` | resources (ADR-043): the five invariants of `fae clean` (kept frames go only once their shot's intermediate verifies, a pinned version is never removed, finals are never pruned, a stale frame set is always removable, a dry run removes nothing); a full disk is a permanent error that ends a run interrupted, not failed; the render report per shot and per stage |
| `render-backends.test.ts`, `cycles-abort.test.ts`, `cycles-abort-blender.test.ts`, `cycles-stop.test.ts`, `cycles-diagnostics.test.ts` | the render-backend interface (ADR-046): one backend per name the configuration and the spec accept, what each adds to a shot's key and its jobs; an abort stops Blender in the middle of a Cycles shot (a stand-in, and the real Blender 5.0.1 when it is installed); a Blender whose runner is killed with SIGKILL ends with it and draws no further frame (Linux, `setpriv`); what reaches Blender when the render stops; the Cycles scene diagnostics are the runtime's, not placeholders |
| `cycles-contract-scope.test.ts` | quick, needs `python3` (skipped without it; no Blender): in `src/engines/cycles/blender/render_contract.py`, every name bound to the shot's frame count (`contract['frames']`) is bound once in its function scope, read by Python's own parser (`python3 -I`, `ast`), with a negative control (a loop variable of the same name in the same scope is reported, a comprehension is not). Package X19 found the frame count overwritten by the set export notes' loop, which stopped every full-shot render of a set with export notes at frame 0 (fixed in f903f9d) |
| New cases of package X19 | `render-stage.test.ts`, "writes frame progress while the run's heartbeat writes progress.json every 2 s": the render stage keeps its own 2-s clock for frame progress, so the heartbeat's forced writes no longer hold `progress.json` at 0 frames (990d8c8); `cycles.test.ts`, "backend QC checks" › "a cast member with a generated body is checked against the definition drawn (castCharacter), not the library one": a cast member with a generated body is checked by `cycles-identity` against the definition it is drawn as (`castCharacter`), not the library character (37c6aac, X17's F3). In X19's review each failed on the code before its fix |
| `look-rooms.test.ts` | look rigs against the sets: the rooms of `src/core/look/rooms.ts` equal the builders' own; every light of the newest version of every rig stands inside the lowest and narrowest room; 1.1.0 rigs give the same light at the aim point; the validator's warning for a rig light outside the room |
| `character-sequence-args.test.ts` | the options of `src/cli/character-sequence.ts`: any order; a missing value, an unknown and a repeated option are refused |
| `deformation-rig-export.test.ts` | the reader of Blender's rig export: a synthetic export is read whole; a missing field, another schema, an array outside `rig.bin` and a `rig.json` that is cut off or empty are refused with the file's path; the Blender side's `write_export` writes `rig.json` last and leaves none when it stops |
| `renderer-comparison.test.ts`, `renderers-record.test.ts`, `blender-validation.test.ts` | the renderer comparison suite (the eighteen properties of brief §4.4; a missing report is "not-run", never a pass; a region the run lacks is `not-measured`, never a match; `bench-render` times three different frames of a shot of any length); the renderer record docs/production/RENDERERS.md against its data (every known parity gap with its 4.5.17, 5.0.1 and last re-run values against `docs/benchmarks/history.jsonl`, and the last re-run's category against the one `classifyMetric` gives that value; the §10.2 fingerprints against the suite run that §3 cites); the pure part of the Blender-dependent validation runner `scripts/blender-validation.mjs` |
| `character-production.test.ts`, `character-production-rig.test.ts`, `character-production-blender.test.ts`, `character-plan.test.ts`, `character-qc.test.ts`, `qc-stage-characters.test.ts`, `character-sequence-blender.test.ts`, `body-generation-reuse.test.ts` | character production (ADR-045, docs/production/CHARACTER_PIPELINE.md): the contract and unified preparation (pure); rig compatibility before the render; real generated bodies prepared in Blender; the character plan from production data; the run's character checks in QC and how the QC stage wires them; the production-path character sequence probe; a generated body is reused only if it was made from the generator sources there are now |
| `continuity.test.ts`, `continuity-runtime.test.ts`, `camera-continuity.test.ts`, `camera-rigs.test.ts`, `production-plan.test.ts`, `testbed-scenarios.test.ts` | continuity and plans: the facts and listed changes across shots, and, with Chromium, testbed-production-film resolved shot by shot in the runtime; camera continuity (a camera out of place for one frame gives exactly one finding at that frame); one draft still per camera-rig type; the production plan of every testbed and of ARCHIVE 001–003 (specs read, nothing rendered); the two scenario testbeds of Part VI |
| `gait-plan.test.ts`, `gait-purity.test.ts`, `locomotion-determinism.test.ts` | the locomotion plan (ADR-050): planted footprints and the six foot-contact metrics at 0 on the plan for walks, corners, stops, turns and body sizes; the import graph of `gait/` holds no package, clock or randomness; the same numbers at any frame rate, order and start frame |
| `locomotion-pin.test.ts`, `locomotion-validate.test.ts` | exactly the protected productions are pinned to legacy locomotion, with no other switch; the validator's locomotion rules and the one `@` target table |
| `locomotion-legacy-runtime.test.ts`, `locomotion-legacy-schedule.test.ts`, `foot-contact.test.ts` | legacy locomotion: per-frame joint transforms of four ARCHIVE shots byte-equal to the recorded fixture; its contact windows, which never excuse a slide; contact models 1–3 |
| `contact-metrics.test.ts`, `foot-contact-check.test.ts`, `motion-qc-contact-agreement.test.ts` | the foot-contact metrics just inside and just outside every limit; the production QC check (over a limit or not measured fails, a pinned production warns, a reused shot's record is read); motion QC measures with the same primitives |
| `visual-evidence.test.ts`, `visual-qc-coverage.test.ts` | the visual evidence register (a changed file is stale; a missing file, an empty finding or a missing kind is refused); the visual QC coverage map of the brief's frame-level and temporal lists |
| `architecture-production.test.ts` | what a production reaches (X18; W3, W4, W11): from `fae` and its command modules, of an engine no production consumes only its `manifest.ts` is reached, except the declared dynamic imports; every module of src/pipeline has a role (run, command, harness); a run module must be loaded by a value or dynamic import, and only a module of types (the compiler emits no code for it) classified by its folder, such as `transports/types.ts`, may be reached through type-only imports alone; a module a production may load reads no undeclared test fixture, also when the path is built from literal segments (`path.join(paths.root, 'tests', 'fixtures', 'motion', file)`); the Python edges between engine folders equal a declared table. Each rule has a negative control on a synthetic tree |
| `architecture-map.test.ts`, `architecture-reviews.test.ts`, `engine-surface.test.ts`, `data-formats.test.ts`, `canonical.test.ts`, `generation-docs.test.ts` | the committed architecture map equals what its generator writes (X20); the stage reviews and the cross-stage weakness register keep their structure; an engine's `contract` version is tied to its public interface (W7); the data-format registry agrees with the source tree (W6); the canonical encodings and content hashes (ADR-049) are pinned against frozen copies of the code they replaced; the versions table of the Blender generation pipeline document |
| `env-registry.test.ts`, `env-example.test.ts` | environment variables (W8): every `FAE_*` name the code reads is in `ENV_VARS` (`src/core/config.ts`) or in a table of the test with its reason, and docs/CONFIGURATION.md lists the names FAE sets itself; every `ENV_VARS` name has a commented entry in `.env.example`, and `.env.example` names no other `FAE_*` variable |
| `run-mode.test.ts` | run modes of the four validation-only engines (ADR-048): a characterisation table of every combination of requested mode, environment value, project id and opt-in, pinned by a digest; the one resolver in `src/core/run-mode.ts` that all four use |
| `physics-jolt.test.ts` | the optional Jolt adapter (docs/physics/JOLT_ADAPTER.md): loading and recovery, the capability refusals, the benchmark scenarios it admits with the analytic tolerances of the Rapier tests, exact determinism, snapshot/restore and reset |
| `audit-signatures.test.ts` | the registry signature gate (`scripts/audit-signatures.mjs`): which first-pass results lead to the pinned npm's second pass, the pin and its integrity check, the second pass's verdict |
| `character-detail-elmin.test.ts` | Part V carryover 7 (X10), characterisation only: how far the jump of `radialRadius` at a radial surface's lowest grid row would push the groom and dynamics points near it (docs/production/CHARACTER_CARRYOVER.md) |
| Helpers and fixtures of Part VI (not test files) | `tests/film-fixtures.ts`: small real films (a two-shot spec at 72x128, composed by the production compose) for the encode, compose, catalogue and QC tests; `tests/delivery-fixtures.ts`: that film registered as a catalogue version, for the delivery tests; `tests/frame-helpers.ts`: kept-frame bytes, real PNGs, a fake runtime session and `HAS_CHROMIUM`; `tests/runtime-test-session.ts`: a runtime session of one test's own, closed when vitest aborts the test; `tests/camera-rig-fixture.ts`: the six-rig matrix, built in memory (camera-rigs, continuity-runtime); `tests/cycles-stand-in.ts`: an executable that speaks the protocol of `render_contract.py` in place of Blender; `tests/helpers/source-graph.ts` and `tests/helpers/source-files.ts`: the source graph and the source files the architecture guards read; `tests/blender/character_sequence_probe.py` and `tests/blender/character_sequence_probe_selftest.py`: the Blender side of `src/cli/character-sequence.ts` and of `character-sequence-blender.test.ts`. Fixtures: `tests/fixtures/camera/testbed-camera-samples.json` (camera-continuity), `tests/fixtures/character-plan/hybrid-control-s03.json` (character-plan, character-qc), `tests/fixtures/ffmpeg-6.1.1` (the encoder, filter and muxer lists of the Ubuntu 24.04 ffmpeg, for capabilities and preflight), `tests/fixtures/engine-surface.json` (engine-surface) |

Tests must never be skipped, disabled or loosened to get green. Fix the cause, or report it.
