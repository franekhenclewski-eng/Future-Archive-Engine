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
6. Rows are never deleted or rewritten. A classification made later, or a reclassification, is a note appended to the
   row's Classification cell: `Later: <CLASSIFICATION> in <commit>` for the commit that changed the outcome, or
   `Later: <CLASSIFICATION> at <commit>` for the commit whose code the evidence was taken at (a test run or a probe),
   which is the form for a FALSE_POSITIVE or a STILL_OPEN that no commit changed. The commit is in backticks, right
   after `in` or `at`; a repeat of another finding, or a link that rule 9 asks for after the row was classified, then
   adds `; DUPLICATE of <id>` (or `; RECURRING of <id>`, `; SIMILAR to <id>`). The new evidence is appended to the
   Evidence cell after "Later, at <commit>:", and a fix commit there reads "fixed in" and the commit: every commit
   named so counts as a fix of the row, so a note about another defect (a follow-up outside the finding) names its
   commits otherwise. A correction of the row (a misquoted test title, a comment cited as a test) is appended to the
   Evidence cell as "Correction:"; one that takes commits named after "fixed in" out of the row's fixes, because they
   fix another defect, reads `Correction: not a fix of this finding: <commit>` (more commits joined by commas or
   "and"). Text appended to a row starts with one of these notes (`Later:` or `State:` in Classification, "Later, at
   <commit>:" or "Correction:" in Evidence); `tests/graphify-ledger.test.ts` checks this for every version of this
   file from `2183879` on, and for each version a merge brought in. The tables are append-only; the prose around them
   (these rules, the intro of "Open", a review's intro) is kept current. Every commit a note names is a commit of this
   history.
7. "Open" lists every finding in an open state (rule 8: DETECTED, TRIAGED, IN_PROGRESS or REOPENED), that is every
   finding that has no recorded classification, a STILL_OPEN with no fix, NEEDS_REPRODUCTION, a fix under way or a
   defect that holds again after its fix, and every finding with an unresolved thread. An entry leaves it only in the
   change that records the classification or the fix in its row.
8. Every finding has a lifecycle state, derived from its Classification cell (see "How to read the tables") and printed
   by `npm run graphify -- status`; no column stores it. Only three states are written, each as a note appended to the
   Classification cell after any `Later:` note: `State: <STATE> at <commit> (<reference>)` for the commit whose code
   the evidence was taken at, with the commit in backticks (the notes written before `verify` printed "at" read `in`,
   with the same meaning). A note applies only to a finding in a state that allows it, and one that does not apply
   changes nothing and is reported by `check`:
   - `IN_PROGRESS`, on a TRIAGED or REOPENED finding: a fix is under way. The reference names a pull request
     (`pull request <n>`), a commit in backticks or a branch (`` branch `<name>` ``).
   - While a finding is IN_PROGRESS or REOPENED, only a `Later: FIXED_LATER in <commit>` (or `SUPERSEDED_BY_REFACTOR
     in`) note closes it: a later STILL_OPEN or NEEDS_REPRODUCTION keeps it open, "fixed in" text elsewhere in the row
     does not count, and a FALSE_POSITIVE or STALE_REVIEW_OR_INDEX ends it.
   - `VERIFIED`, on a FIXED finding with a fix commit: the fix is proven by a machine check. The reference quotes a
     regression test that exists at HEAD, as the Evidence cells do (its file in backticks, then its title in double
     quotes, whole or a start of 20 characters or more that only one test has), and names the commit it fails at,
     `` fails at `<sha>` ``: a commit of this history that has none of the finding's fix commits.
     `npm run graphify -- verify <id>` runs the test there and at HEAD, on a working tree with no uncommitted change
     to a tracked file, and prints the note only when vitest reports that it failed there and passed at HEAD; a
     failure that never reached the code (a missing export or module at the old commit) is inconclusive. `check` reads
     a note's form and commits, not the run: `npm run graphify -- verify <id> --recheck` runs each noted test again.
     Whether the fix removes the defect's cause is a triage judgment, written in Evidence from the failure the run
     prints. The other form is `` review `<sha>` ``: a later review of the same pull
     request, recorded here with `complete yes`, at a commit that has every fix commit of the finding, which neither
     raised it again nor added a row linked to it. A statement that it was fixed, a probe, the typecheck, a link to
     another finding or a review of another pull request never makes a finding VERIFIED: it stays FIXED.
   - `ACCEPTED_RISK`, on a TRIAGED, REOPENED or IN_PROGRESS finding with no fix: the defect holds, and the owner
     decided not to fix it. The reference links that decision on this repository (a comment, review or review comment
     on one of its pull requests or issues, the link standing on its own) or names a tracked decision record under
     `docs/` (an ADR).

   DETECTED, TRIAGED, FIXED, REOPENED and FALSE_POSITIVE are derived and never written. A finding of pull requests 1 to
   17 whose fix commit is in this history and whose quoted regression test exists at HEAD is VERIFIED without a note,
   unless it was superseded or ever reopened, but no run before its fix is recorded for it. That set is frozen at
   `2183879`, the commit that added "Metrics": `RULE_A_BASELINE` in `scripts/lib/graphify-ledger.mjs` names it, and a
   test derives it again from that commit's ledger and test files. Any other finding becomes VERIFIED only through a
   note.
9. A finding raised again is linked to the earlier one, after its own classification at the commit it was checked at,
   by one of three words:
   - `DUPLICATE of <id>`: the same defect or claim. With STILL_OPEN or FIXED_LATER it repeats a defect that its fix had
     not yet reached at the reviewed commit; with FALSE_POSITIVE or STALE_REVIEW_OR_INDEX it is a repeated false claim,
     or a fixed defect raised again. A DUPLICATE always carries its own classification and never takes the state of the
     finding it names.
   - `RECURRING of <id>`: the earlier finding was fixed, its fix is in the commit the link was checked at (the
     reviewed commit, or that of the `Later: STILL_OPEN at` note that carries the link), and the defect holds again.
     It reopens the defect (REOPENED). A DUPLICATE that holds at a commit which already has the earlier fix is refused:
     it is a recurrence. In one row, a `Later: STILL_OPEN` at a commit that has the row's own fix adds `; REOPENED`.
   - `SIMILAR to <id>`: it looks alike (the same file, symbol or words), but the cause is another; the two stay
     separate defects. A finding is never both SIMILAR to and the same defect as one other finding.

   The older forms "(also of …)" and "(the same finding as …)" read as DUPLICATE. Findings linked by DUPLICATE or
   RECURRING, or named in one `same claim` row of "Recurring claims", are one claim, and "Metrics" counts each claim
   once. From pull request 18 on, `npm run graphify -- match` compares a new finding with every earlier one, and each
   earlier finding of the same file and symbol, or of the same file and claim words, must be linked by one of the three
   words.
10. The intro of every review has a `Coverage:` line, and from pull request 18 on a review with rows has a `Severity:`
    line. `npm run graphify -- coverage <sha> --pr <n>` prints the Coverage line from Graphify's check run (read-only).
    - `Coverage: status <completed|unfinished|failed|skipped|rate-limited|unknown>; scope <whole|incremental since
      `<sha>`|unknown>; changed <n>; inspected <n>; not inspected <n>; non-source <n>; complete <yes|no|unknown>;
      findings <n> (<detail>); re-checked <n>; not re-checked <n>; re-raised <ids|none>; source <where the values come
      from>.`, on one line. Any value but the source may be `unknown`, never a guess. `complete` is derived: `yes`
      only for a completed review of the whole change that left no changed file uninspected, `no` for an unfinished,
      failed, skipped or rate-limited review, an incremental one or one with files not inspected, `unknown`
      otherwise; and `no` whenever the source names `Graphify coverage flag incomplete`, Graphify's own word that the
      review left code out. A run GitHub cancelled or timed out is `failed`, a skipped one `skipped`, and a run still
      queued or in progress has no result yet. A partial, unfinished or unknown review is recorded as such and never
      reported as a complete review, and no review covers the whole repository: Graphify reviews the changed files of
      one pull request. `re-raised` names the findings of the same pull request that the review raised again without
      a row of its own, whose row is in another of its reviews (an earlier one, or for pull request 1 sometimes a
      later one); one raised at a commit that already has its fix is classified in that finding's row by
      a note at that commit, `Later: FALSE_POSITIVE at` (a stale report) or `Later: STILL_OPEN at …; REOPENED` (a
      recurrence). From pull request 18 on, the findings of a review are its rows' findings and the re-raised ones.
    - `Severity: <id> <P0|P1|P2|P3|cleanup|unknown>, …` gives one entry for each row of the review and no other. P0
      and P1 are high-risk. An entry agrees with its row: a `(P<n>` in the classification gives the same level, and
      from pull request 18 on `cleanup` stands exactly for the rows classified `(cleanup)`. An entry `unknown` never
      hides the level the row's own words give.

    After a change to this file, `npm run graphify -- report --write` writes "Metrics" again, and
    `npm run graphify -- check` must report no problem.

The classifications are those of CLAUDE.md: FIXED_LATER, STILL_OPEN, FALSE_POSITIVE, DUPLICATE,
SUPERSEDED_BY_REFACTOR, NEEDS_REPRODUCTION and STALE_REVIEW_OR_INDEX. A row may combine two ("FALSE_POSITIVE;
DUPLICATE of G7-36"). STILL_OPEN means the defect existed at the reviewed SHA; the fix commit in Evidence says when it
was fixed. A STILL_OPEN reproduced at HEAD with no fix stays under "Open" as "reproduced at HEAD; fix pending". A cleanup
suggestion is classified like a defect: STILL_OPEN (cleanup) while it holds, FIXED_LATER once a commit has done it (with
no regression test when no behaviour changes), FALSE_POSITIVE when it does not hold. `tests/graphify-ledger.test.ts`
checks the format of this file. `npm run graphify -- check` runs the same rules and those that need the git history (a
fix commit or a note's commit is in it, a `fails at` commit has no fix), and `scripts/lib/graphify-ledger.mjs` is the
parser both use.

## How to read the tables

- **ID**: the id our replies on GitHub used (G7-n, H6-n, C-n, S11-n, R12-n and so on). PR3#n are the findings that the
  PR #3 description numbered; PR1-n and PR7-n are findings of PR #1 and PR #7 that no reply identified. The ids of
  review 14 (R14-n, and C14 for its cleanup, not C-14 of PR #6), of review 15 (R15-n) and of review 16 (R16-n) are
  this ledger's; our replies to reviews 14 and 15, posted on 2026-12-18, use them, and those to review 16, posted the
  same day, name each finding by its claim and line instead. P15-n are the findings of pull request 15, numbered by
  this ledger in the order of Graphify's list; our comment on that pull request uses them. P11-n to P14-n are the
  findings of Dependabot's pull requests 11 to 14, numbered the same way (pull request 10 has none); our replies in
  their threads, posted on 2026-12-18, use them. P16-n are the findings of pull request 16, numbered the same way; our
  comment on that pull request uses them. P17-n are the findings of pull request 17, numbered the same way; our
  comment on that pull request uses them. P18-n are the findings of pull request 18, numbered by this ledger in the
  order of Graphify's reviews and of each review's list; our comment on that pull request uses them. P19-n are the
  findings of pull request 19, numbered the same way; our comment on that pull request uses them. P23-n are the
  findings of pull request 23, numbered the same way; our replies in their threads use them. P24-n are the findings of
  pull request 24, numbered the same way; our comments on that pull request and our
  replies in its threads use them. P25-n are the findings of pull request 25, numbered the same way; our replies in
  their threads use them. P26-n are the findings of pull request 26, numbered the same way; our replies in its threads
  use them.
- **Where**: the file and line at the reviewed SHA, and the symbol.
- **Classification**: as recorded in our replies on GitHub. "not recorded" means no reply gave one; the bracket says
  what is on record instead. Local drafts that were never posted are not cited as classifications. A `Later:` note is
  a classification made afterwards for this ledger, with evidence taken at the commit it names (the code of `1ec0dc8`
  for the notes of 2026-12-18; for a NEEDS_REPRODUCTION, the sources searched that day); it has not been posted as a
  reply. The rows of pull requests 11 to 14 were classified by this ledger at the reviewed heads; the replies posted
  in their threads on 2026-12-18 give the same classifications (see "Open").
- **Evidence**: the fix commit and its regression test, or the test or probe that pins a false positive. Test titles are
  quoted as they read at `46cbd1e`; those in review 14 and in the "Later" evidence, as they read at `1ec0dc8`; those in
  review 15, as they read at `2fbd3d9`; those in review 16, as they read at `162e088`; those of pull requests 11 to 14,
  as they read at `f13564f`; those of pull request 16, as they read at `274657e`; those of pull request 17, as they read
  at `2c2bb85`; those of pull request 18, as they read at `beb086d` (review 4: at `229c526`);
  those of pull request 19, as they read at `54055b8`. A probe test kept in a scratch copy, not committed, is named as such.
- **Thread**: the inline review thread (`r…`), the pull request comment that classified a summary finding, the pull
  request description that recorded the outcome, or "summary only" when the finding was only in Graphify's summary
  and no reply answered it.
- **Resolved**: yes or no for an inline thread; n/a for a summary finding, which has no thread to resolve.
- Graphify keeps one summary review per pull request and rewrites it for each new commit. A summary finding's review
  is that summary review, and its reviewed SHA is the commit whose check run reported it.
- **Coverage** and **Severity**: the lines in each review's intro (rule 10) give what the review inspected and how
  complete it was, and the priority of each of its rows.
- **Relation** (in "Recurring claims"): whether the IDs a row of that table raises are one claim or separate defects.

Each finding's lifecycle state (rule 8) is derived from its Classification cell: the initial classification and then
each `Later:` note in order, the latest deciding, and then each `State:` note that the state reached allows.
`npm run graphify -- status` prints the states; "Metrics" counts them.

| State | Open | From the Classification cell |
|---|---|---|
| DETECTED | yes | "not recorded", NEEDS_REPRODUCTION, a DUPLICATE with no classification of its own, or a classification this ledger does not know |
| TRIAGED | yes | STILL_OPEN with no fix commit in the row, or a FIXED_LATER that names none |
| IN_PROGRESS | yes | a `State: IN_PROGRESS` note on a TRIAGED or REOPENED finding |
| FIXED | no | STILL_OPEN or FIXED_LATER with a fix commit (the row reads "fixed in" it, or a `Later: FIXED_LATER in` note names it), or SUPERSEDED_BY_REFACTOR; a cleanup (classified `(cleanup)`) ends here unless a `State: VERIFIED` note shows a test that fails before it |
| VERIFIED | no | FIXED, and a `State: VERIFIED` note that rule 8 accepts; for the findings of pull requests 1 to 17 frozen at `2183879`, a quoted regression test found at HEAD (rule 8) |
| REOPENED | yes | `RECURRING of <id>`, a `Later: STILL_OPEN …; REOPENED` note after a fix, or a `Later: STILL_OPEN` after a `Later: FIXED_LATER in` or a `State: VERIFIED` note; it stays open until a `Later: FIXED_LATER in` note |
| ACCEPTED_RISK | no (listed in "Metrics") | a `State: ACCEPTED_RISK` note on a TRIAGED, REOPENED or IN_PROGRESS finding |
| FALSE_POSITIVE | no | FALSE_POSITIVE or STALE_REVIEW_OR_INDEX |

## Scope

- The reviews of pull requests 1 to 23: up to review 16 of PR #7 (`162e088`), reviews 1 to 6 of PR #15 (`33b17ff`,
  `2c4e2de`, `a8e926d`, `87b7248`, `dfec797`, `366fa70`), the reviews of Dependabot's pull requests 10 to 14 (`f2cdd18`,
  `bb34f81`, `332ef59`, `3b72502`, `1490009`, and of pull requests 12 to 14 again after their rebase: `5fabd7e`,
  `7111574`, `2ae3a84`) reviews 1 and 2 of PR #16 (`7aed1d0`, `8fd26e6`) and reviews 1 and 2 of PR #17 (`2c2bb85`,
  `9aa19c5`) and reviews 1 to 7 of PR #18 (`81af4c7`, `87449b1`, `1e26298`, `98971f4`, `d273efd`, `0a66ef9`,
  `12505af`) and review 1 of PR #19 (`3c4d82f`), which arrived after its merge (see its section), and the reviews of
  PR #20 to PR #23;
  "Metrics" below counts their findings and rows. A row is one distinct finding (a row whose text is
  lost may hold a group); a repeat of it in a later review of the same pull request is named in that review's header and
  in the row.
- Not here: the duplicate-code findings of Graphify's repository scans at `44e164c` and `634b09b` (named in the PR #5
  and PR #6 descriptions). They were not raised in a pull request review.

## Metrics

`npm run graphify -- report --write` writes the block below; `npm run graphify -- report --check` and
`tests/graphify-ledger.test.ts` fail when it differs from the one this file gives.

<!-- graphify-metrics:begin (generated by `npm run graphify -- report --write`; do not edit by hand) -->

Computed from this file by `scripts/lib/graphify-ledger.mjs`. A claim is a row together with the rows that repeat it
(DUPLICATE of, RECURRING of, or a "same claim" row of Recurring claims); a SIMILAR row is a claim of its own. Graphify
reviews the changed files of one pull request: no figure here describes the whole repository.

| Measure | Value |
|---|---|
| Reviews recorded | 96; coverage complete 13, partial 55, unknown 28; status completed 74, unfinished 22 |
| Pull requests with no review recorded | 2, 8, 9, 10 |
| Findings as Graphify counted them | 298 = 282 in rows + 16 repeats whose row is elsewhere in the same pull request |
| Rows | 261 (5 of them hold 26 findings whose text is lost) |
| Distinct claims | 208: 138 real defects, 64 false claims, 6 unconfirmed |
| Decided claims that held | 138 of 202 (68 %) |
| Claims by state | DETECTED 6, TRIAGED 1, FIXED 32, VERIFIED 97, ACCEPTED_RISK 8, FALSE_POSITIVE 64 |
| Rows by state | DETECTED 6, TRIAGED 1, FIXED 37, VERIFIED 104, ACCEPTED_RISK 8, FALSE_POSITIVE 105 |
| Open | 7 claims, 7 rows, 28 findings as Graphify counted them |
| New in pull request 26 | 16 claims (19 rows) |
| Reopened | 0 rows now; 0 rows ever recorded a recurrence |
| Verified fixes | 97 claims; rows: 76 by a regression test found at HEAD (pull requests 1–17, no recorded pre-fix run), 28 by a State note naming the commit the test fails at, 0 by a later complete review |
| Fixed, not verified | 21 claims, and 11 cleanup claims with no test that fails before the cleanup |
| False positives | 64 claims (105 rows) |
| Repeat rows, not counted again | 53 |
| Rows linked to another row, by relation | RECURRING 0, UNRESOLVED_REPEAT 11, STALE_OR_DUPLICATE_REPORT 36, SIMILAR_DIFFERENT_CAUSE 18 |
| Awaiting reproduction | 6 rows holding 27 findings |
| Files inspected, where a review gives both counts | 1465 of 6176 (24 %) in 70 reviews |
| Outstanding high-risk (P0, P1) | open 1, accepted 1; open with unknown severity 6 |
| Evidence of rows | test 144, test-missing 0, test-file 30, typecheck 6, probe 26, none 55 |

- Open high-risk: R8-P1-production-447.
- Accepted risks: P23-2, P14-2, P14-1, P13-2, P13-1, P12-2, P12-1, P11-1.
- Reopened: none.
- Fixed, not verified: P25-5, P24-20, P24-18, P24-16, P24-17, P24-14, P24-13, P18-12, P18-13, P18-7, R10, G7-10, G7-6, G7-7, G7-8, C-11, C-12, C-13, C-14, H4-3, H4-4.
- Regression test no longer found: none.

<!-- graphify-metrics:end -->

## Recurring claims

Claims raised more than once. Check a new finding against this table first.

The Relation column says how the IDs a row raises are related. `same claim`: one defect, or one false claim, raised
again, so the ledger's metrics count the row's findings as one claim. `separate defects`: one kind of claim made of
distinct defects, each a claim of its own (pull requests 11 to 14: each pull request's own inventory). For three rows
`same claim` is a triage judgment that the rows' own links do not make, recorded here as such: R16-4 with P15-1 and
P15-9; G7-20, G7-33 and G7-44 with G7-34 and with G7-36 and G7-43 (where G7-33 also had a real symptom); and H6-4 with
C-15. A triage that judges one of them to be separate defects records that in the row, and the claim counts change
with it.

| Claim (own words) | Where | Raised as | Classification | Why it does not hold | Pinning test | Relation |
|---|---|---|---|---|---|---|
| A background process that stays in the command's own process group and holds its output makes `run` wait for it (for ever with no limit; until the limit, then `timedOut`, with one) | `scripts/lib/verify-run.mjs`, `run` (`afterExit`) | R16-4, P15-1, P15-9 | FALSE_POSITIVE (P15-1 checked at `abe5aa0`; P15-9 also DUPLICATE of P15-1, checked at `dfce8ea`) | Such a process is part of the command: what it writes later is the command's output, and while it runs the command has not finished. With no limit `run` waits for it, as Node's `close` event does; with one, the limit ends the whole group and the result says `timedOut`. Only a process that left the group is not waited for (the one-second grace of `af42a6d`). | `tests/verify.test.ts` "a command that exits while a process of its own group holds the output waits for that process, and the limit ends it" | same claim |
| A path next to a space is not redacted, because the `String.raw` boundary class is read as a backslash and an `s` | `src/core/paths.ts`, `BEFORE` / `AFTER` / `PATH_START` | G7-13, G7-21, G7-25, G7-26, G7-27, G7-31, G7-32, G7-38, G7-45, G7-46, R14-7, R14-3, P19-2 (R14-6 reads `\x1b` the same wrong way) | FALSE_POSITIVE (each repeat also DUPLICATE of the earlier ones) | `String.raw` keeps a backslash and an `s`, which `new RegExp` reads as the whitespace class; the real function redacts paths before and after a space at each reviewed commit. | `tests/local-paths.test.ts` "writes the home directory as ~" and "writes the checkout as `.`, wherever it appears in a tool message" | same claim |
| `redact` misses a path at a space, quote, full stop or JSON escape, because its boundary pattern is mis-escaped | `scripts/lib/verify-steps.mjs`, `redact` | G7-20, G7-33, G7-34, G7-36, G7-43, G7-44 | FALSE_POSITIVE as to the cause; G7-33 also had a real symptom in the JSON report (fixed in `99a6250`) | The pattern comes from a normal string literal whose doubled backslashes become one, so the classes mean what they should; the real `redact` redacts each example. | `tests/verify.test.ts` "redacts the repository and home paths, longest first, only at path boundaries" | same claim |
| Two machines with the same host name (`vm`) take over each other's live run lock because their boot ids differ | `src/pipeline/dir-lock.ts`, `fromAnotherBoot` / `staleDirLock` | C-21, PR7-3, S11-1, R12-3, R13-1, R16-5 | FALSE_POSITIVE (PR7-3 also DUPLICATE of C-21, classified at `1ec0dc8`; R16-5 also DUPLICATE of C-21, checked at `162e088`) | The lock contract tells hosts apart by host name and requires machines that share a directory to have different ones; within it the boot rule only takes the lock of a machine that has booted since. | `tests/dir-lock-boot.test.ts` "counts an owner of this host name from another boot as ended, even with a live pid and start time" | same claim |
| A browser close that fails in the render retry handler hides the render error and ends the retries | `src/pipeline/stages/render.ts`, `renderOne` | G7-17, R12-5 | FALSE_POSITIVE (R12-5 also DUPLICATE of G7-17) | `RuntimeSession.close()` catches the browser's rejection, so it never rejects. | `tests/runtime-session.test.ts` "resolves when the browser's close rejects (a browser that has crashed or is already closed)" | same claim |
| Any `.py` change turns on the Blender skip gate, not only changes to the Blender sources | `scripts/lib/verify-steps.mjs`, `GATES` | G7-30, R12-1, R16-2 | FALSE_POSITIVE (R12-1 also DUPLICATE of G7-30; R16-2 also DUPLICATE of G7-30 and R12-1, checked at `162e088`) | The unanchored rule is the documented one (`docs/TESTING.md`): the gated tests run Blender scripts outside the listed folders, so a narrower rule would let such changes pass untested. At `162e088`, 28 of the 55 tracked `.py` files are outside `src/engines/cycles/` and `poc/`, and 26 of those import `bpy`; the gated tests run `tests/blender/anim_compat.py` and `tests/blender/face_corrections.py` in Blender, and only `\.py$` matches them. | `tests/verify.test.ts` "requires the Blender-gated tests when the branch changes Blender code" | same claim |
| The CI secret-scan result is never found, because the job lookup uses the wrong data shape | `scripts/verify.mjs`, F12 (`readCi`) | G7-22, G7-47 | FALSE_POSITIVE (G7-47 also DUPLICATE of G7-22) | The verdict that `readCi` returns is built by `ciVerdict`, which keys each run's jobs by job name, so F12 reads the right key. | `tests/verify.test.ts` "is success only when every required job succeeded; draft-film is never required" | same claim |
| With `--shot` and no stop after the render stage, the shots render before the run fails | `src/pipeline/runner.ts`, `runLocked` | C-19, PR7-1, PR7-4, S11-2, R16-6 | STILL_OPEN at `9a29626`, fixed in `39cc84f` (S11-2 FIXED_LATER; PR7-1 and PR7-4 FIXED_LATER and DUPLICATE of C-19, classified at `1ec0dc8`; R16-6 FALSE_POSITIVE and DUPLICATE of C-19, checked at `162e088`, which has the fix) | It holds: a real defect, now refused in the validate stage. From `39cc84f` on, the guard after the render stage that later reviews name is a second check that no run reaches. | `tests/pipeline-shot-selection.test.ts` "is refused by the options alone: a whole run, and a selection that stops by the render stage, are not" | same claim |
| A run whose lock cannot be read counts as ended, so a live run on another host can be taken over | `src/pipeline/dir-lock.ts`, `dirLockOwnerEnded` / `dirLockHolder` | C-18, G7-15 | STILL_OPEN at `04e112c`, fixed in `19604a8` and `1cacab0` (C-18 FIXED_LATER and DUPLICATE of G7-15, classified at `1ec0dc8`) | It holds: a real defect. | `tests/dir-lock.test.ts` "tells a lock that cannot be read from no lock: a run it cannot check has not ended while one is there" | same claim |
| `tris_of` is undefined, so the C10 deformation check raises NameError | `src/engines/character/generation/blender/body_gen.py`, `deformation` | PR3#2, C-24 item 1 | FALSE_POSITIVE (PR3#2: "does not reproduce"; probe re-run at `1ec0dc8`) | `tris_of` is a module-level function resolved at call time; a probe runs `deformation` past that line. | none recorded (probe only) | same claim |
| `containerRadius` is undefined, so the hood open-exit projection throws ReferenceError | `src/engines/character-detail/hair/collision.ts`, `wallPoint` | PR3#1, C-24 item 2 | FALSE_POSITIVE (PR3#1: "does not reproduce"; probe re-run at `1ec0dc8`) | `containerRadius` is a hoisted function declaration in the same module; the open-exit tests run `wallPoint` without a ReferenceError. | none recorded (probe only) | same claim |
| Garment QC G03 throws RangeError on a very large number of contact diagnostics | `src/engines/physics/garment/qc.ts`, `garmentQc` | PR3#3, C-24 item 7 | FIXED_LATER, fixed in `968d544` (C-24 item 7 also DUPLICATE of PR3#3) | It holds: a real defect. | `tests/physics-garment.test.ts` "reports G03 for a solve with more diagnostics than a call takes arguments (review of PR #1)" | same claim |
| `nearestMap` stops at the first grid ring with a candidate and can return a farther vertex | `src/pipeline/exchange.ts`, `nearestMap` | PR3#4, C-24 item 11 | FIXED_LATER, fixed in `968d544` and `02f6e96` (C-24 item 11 also DUPLICATE of PR3#4) | It holds: a real defect. | `tests/exchange.test.ts` "finds the nearest source when a farther one lies in the first ring (review of PR #1)" | same claim |
| The appearance cache key ignores the contents of asset files, so a changed file at the same path can reuse an old dressed result | `src/pipeline/appearance.ts`, `dressBody` (asset key) | PR1-2, PR3#5 | FIXED_LATER, fixed in `968d544`, completed in `a6f82aa` and `75c8e04` (PR1-2 also DUPLICATE of PR3#5) | It holds: a real defect. | `tests/appearance-cache.test.ts` "the asset key changes when a file changes at the same path: worn items, head proxies, eye texture, body files" | same claim |
| A malformed percent-escape in an asset URI makes the glTF reader throw | `src/engines/character/system/gltf-import.ts`, `uriKind` | H1-6, C-24 item 17 | FIXED_LATER, fixed in `431be15`, refined in `41f272e` (C-24 item 17 also DUPLICATE of H1-6) | It holds: a real defect. | `tests/gltf-import.test.ts` "refuses a malformed percent-escaped URI with a finding instead of throwing (review of PR #1)" | same claim |
| `pixFmtInfo` reads `rgb565le` as 65 bits per component | `src/lib/media/image.ts`, `pixFmtInfo` | C-24 item 9 (at `c256f24` and `7ebce4a`) | FIXED_LATER, fixed in `969ffeb` | It holds: a real defect. | `tests/image-io.test.ts` "reads no depth from digits that count the bits of a pixel, or of each component" | same claim |
| Two cycles-temporal benchmark runs share a run id and overwrite each other's output | `src/cli/cycles-temporal.ts`, `main` | C-24 item 13 (at `9c524f5` and `f4f8f9c`) | FIXED_LATER, fixed in `9601c02` | It holds: a real defect. | `tests/cycles-temporal-run.test.ts` "creates the directory of a run and refuses a run id whose directory exists" | same claim |
| `faceCos` repeats the face cross-product code of `faceNormals` | `src/engines/deformation/correctives/contact2.ts`, `faceCos` | C-25, H6-9, C-17 (C-25 at `16abd05` and `6e834e7`; C-17 at `8469cf9` and `66c0e27`) | FIXED_LATER, fixed in `02f6e96` (C-25 and C-17 also DUPLICATE of H6-9; all three classified at `1ec0dc8`) | It holds: a valid cleanup (outputs bit-identical). | none (no behaviour change) | same claim |
| Importing `head_export.py` changes `sys.path` and can load another `vertex_labels` | `src/engines/character-detail/blender/head_export.py`, module import | H6-4, C-15 | FIXED_LATER, fixed in `d24aaf9` after the docstring correction of `20bf32f` (both classified at `1ec0dc8`) | It holds as to the import's side effect, which `d24aaf9` removes. | `tests/head-export-import.test.ts` "and fails, rather than label skin with other code, when another vertex_labels was imported before it" | same claim |
| `ModelInfo` now requires `revision` and `pins`, so existing callers break | `src/integrations/models/models.ts`, `ModelInfo` | PR7-8, S11-5, R15-3 | FALSE_POSITIVE (PR7-8 also DUPLICATE of S11-5, classified at `1ec0dc8`; R15-3 also DUPLICATE of S11-5 and PR7-8, checked at `59c1b09`) | The package is private and exports nothing; every `ModelInfo` in the repository sets both fields and the typecheck passes. The fields pin each model download to a commit and each file to its SHA-256: a descriptor without them is refused before any download (probe at `59c1b09`). | none (the typecheck) | same claim |
| A shot's failure is dropped when another shot has already stopped the render | `src/pipeline/stages/render.ts`, `renderOne` (stop check) | R8-R5-render-186 (at `3ed9d61` and `ded77a4`) | FALSE_POSITIVE | A permanent error or a last attempt is thrown before the stop check, which only skips a retry. | `tests/render-retry.test.ts` "does not try a shot again when its attempt fails after another shot failed for good" | same claim |
| A lock entry with `bundleDependencies: true` makes `new Set` throw, so the npm lock check reports that the gate needs an update for this npm instead of its findings | `scripts/lib/deps-checks.mjs`, `npmLockProblems` | R14-4, R15-1, R16-3 | FALSE_POSITIVE (R15-1 also DUPLICATE of R14-4; R16-3 also DUPLICATE of R14-4 and R15-1, checked at `162e088`) | npm's arborist normalises the lock entry when it builds the node: `true` becomes the names of the entry's dependencies before `new Set` reads it. A probe with npm 10.9.9 gives `["b"]` and both per-edge findings, at `1ec0dc8`, at `59c1b09` and at `162e088`: no later dependency is skipped. | `tests/deps-report.test.ts` "a lock entry with bundleDependencies: true is read as npm reads it, every dependency bundled, and the other edges are still judged" | same claim |
| The secret scan F12 is not required in the full tier, so the local verdict can pass without it | `scripts/lib/verify-steps.mjs`, `STEPS` (F12) | G7-9, R16-1 | FALSE_POSITIVE (R16-1 also DUPLICATE of G7-9, checked at `162e088`) | Intended and documented (`docs/TESTING.md`, F12 row): F12 needs a gitleaks binary, so a checkout without one could never pass if it were required; CI's `secret-scan` job is required; a leak that F12 finds fails the local verdict, required or not. | `tests/verify.test.ts` "the full tier requires the gates CI runs, and never requires a render, gitleaks, CI or Graphify" | same claim |
| A Dependabot npm update leaves the generated inventory in `docs/DEPENDENCIES.md` stale, so the dependency gate fails CI before `npm ci` | `package.json` (the generated part of `docs/DEPENDENCIES.md`, compared by `node scripts/deps-report.mjs --check`) | P11-2, P12-1, P13-1 and P14-1 | STILL_OPEN at each reviewed head (each pull request's own rows, so none is a DUPLICATE; P11-2 fixed in `f13564f`; P12-1, P13-1 and P14-1 raised again at the rebased heads `5fabd7e`, `7111574` and `2ae3a84`, each a DUPLICATE of its pull request's row) | It holds: Dependabot changes `package.json` and the lock but does not run `node scripts/deps-report.mjs --write`, and CI runs the full gate, which compares the document, before `npm ci`. Every Dependabot npm pull request fails there until its inventory is regenerated, and the red gate hides the typecheck and the tests, which CI never reaches. An update that is taken carries its regenerated inventory, as `f13564f` does for prettier, tsx and vite. | `tests/deps-report.test.ts` "--check-lock is the check without the document: a stale docs/DEPENDENCIES.md fails --check and passes --check-lock" | separate defects |

## Pull request 26

The first part of the close-out after the walk: clothes that bend with the trunk, the terminal of the laboratory behind its
keyboard, one set for the shots of a scene, and checks before a render that say more.

### Review 5 of `58182c9`

Reviewed SHA `58182c968f0c115d8a7f888346031a58755d28da`, requested in our comment 8155061794 on 2026-12-28 at 15:24 UTC; the
check run ended at 15:31 UTC. One inline thread (review 6532570906); summary review 6530427206; check run 161830320798
("Graphify", success): 4/5, "Review before merging", high impact. Graphify reported 1 finding (1 P2 bug). The review finished: the 2
source files changed since `7c27ed1` were inspected, 26 files that are not source code were not reviewed, and 1 earlier finding was
not re-checked (P26-18, fixed in `b697ecd`).

Coverage: status completed; scope incremental since `7c27ed1`; changed 2; inspected 2; not inspected 0; non-source 26; complete no; findings 1 (1 P2 bug); re-checked unknown; not re-checked 1; re-raised none; source check run 161830320798, summary review 6530427206.

Severity: P26-19 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
| --- | --- | --- | --- | --- | --- | --- |
| P26-19 | `src/pipeline/production-plan.ts`:509, `cameraPlan` | A place much nearer to an end of a long camera way than 1 % is labelled "1 % of the way" | FALSE_POSITIVE; SIMILAR to P26-18 | The label is rounded to a whole percent, and stays between 1 and 99 because the ends are named by themselves; that bound is what the review of `7c27ed1` asked for (P26-18). It is never more than one percent of the way off, and the exact place is `points[].point` of the plan. The bound acts only on ways longer than 10 m; of the 39 camera moves between fixed ends in the committed projects and testbeds the longest is 4.3 m, whose first place is at 1.2 % | [r5075634992](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5075634992) | yes |

### Review 4 of `7c27ed1`

Reviewed SHA `7c27ed103f4d14ec00f492b51bba5f003d951de0`, requested in our comment 8154779429 on 2026-12-28 at 15:14 UTC; the
check run ended at 15:18 UTC. One inline thread (review 6532412445); summary review 6530427206; check run 161824021015
("Graphify", neutral): 3/5, "Review before merging", high impact. Graphify reported 1 finding (1 P2 bug). It says that the review
stopped before it finished: the 6 source files changed since `876f86a` were inspected, 26 files that are not source code were not
reviewed, and 4 earlier findings were not re-checked; all of those are answered. It names no place for the "code outside this pull
request that may need the same change". Tests were not run by Graphify, and it proved nothing formally about the changed
functions (2 tried).

Coverage: status unfinished; scope incremental since `876f86a`; changed 6; inspected 6; not inspected 0; non-source 26; complete no; findings 1 (1 P2 bug); re-checked unknown; not re-checked 4; re-raised none; source check run 161824021015, summary review 6530427206.

Severity: P26-18 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
| --- | --- | --- | --- | --- | --- | --- |
| P26-18 | `src/pipeline/production-plan.ts`:508, `cameraPlan` | The deepest place on a long camera way can be labelled "0 % of the way", which reads as its start | STILL_OPEN State: VERIFIED at `67639fe` (`tests/production-plan.test.ts` "a camera that passes below a raised floor between two clear end points is named (regression: end points only)" fails at `7c27ed1`) | Reproduced: a crane shot of 18.9 m that starts at the foot of the receiver platform's side, 5 cm above the floor, passes under the platform's top at the first place looked at, 5 cm on, and the plan named that place "0 % of the way". The place, its height and its floor were right. Fixed in `b697ecd`: the label stays between 1 and 99 %, at the other end too ("100 % of the way"). `tests/production-plan.test.ts` "a camera that passes below a raised floor between two clear end points is named (regression: end points only)" asks for both and fails on the old code | [r5075510297](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5075510297) | yes |

### Review 3 of `876f86a`

Reviewed SHA `876f86afee5399668f8e2db24d9485d8daac30f1`, requested in our comment 8154110313 on 2026-12-28 at 14:50 UTC; the
check run ended at 14:55 UTC. Three inline threads (review 6532119042); summary review 6530427206; check run 161809454751
("Graphify", neutral): 3/5, "Review before merging", high impact. Graphify reported 3 findings (2 P2 bugs, 1 P3 bug), two of them
the same defect; the first names a second line of the same function. It says that the review stopped before it finished: the 8
source files changed since `5dfa62d` were inspected, 26 files that are not source code were not reviewed, and 3 earlier findings
(review 2) were not re-checked; all of those are answered. Tests were not run by Graphify, and it proved nothing formally about
the changed functions (2 tried).

Coverage: status unfinished; scope incremental since `5dfa62d`; changed 8; inspected 8; not inspected 0; non-source 26; complete no; findings 3 (2 P2 bugs, 1 P3 bug); re-checked unknown; not re-checked 3; re-raised none; source check run 161809454751, summary review 6530427206.

Severity: P26-15 P2, P26-16 P2, P26-17 P3.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
| --- | --- | --- | --- | --- | --- | --- |
| P26-15 | `src/pipeline/spec-issues.ts`:28, `warnings` | A check of the pipeline that throws is dropped without a word when the story validator has an error, and stops the command when it has none | FALSE_POSITIVE Later: FIXED_LATER in `3601cb3` State: VERIFIED at `5c9d3b7` (`tests/preflight.test.ts` "names every error of a spec whose Cycles shot has a character file that cannot be read (regression: that file alone, as a check that could not run)" fails at `876f86a`) | On purpose, both halves, and no exception is lost. A spec with an error is not drawn, and its author repairs that error first; the same check then runs on the repaired spec, and an exception that is a defect of the check stops the command there. Run with a check that always throws: `specIssues` of testbed-seated-posture throws its error; with an unknown prop asset added to the spec it names the asset. To give the exception out beside the errors would bring back what `d54be5b` repaired, a file that cannot be read in front of the errors that say so. Correction: that it stops the command is on purpose, but the words "without a word" were right. The third check of this package named the same: while a spec has an error, nobody learns that one of the checks did not run. Fixed in `3601cb3`: beside the errors stands a warning, "the check of the render backends could not run", with the cause. `tests/preflight.test.ts` "names every error of a spec whose Cycles shot has a character file that cannot be read (regression: that file alone, as a check that could not run)" asks for it and fails on the old code | [r5075287584](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5075287584) | yes |
| P26-16 | `src/cli/production-plan.ts`:27, `shotLines` | A camera just under a floor is reported as below it, with no place named | STILL_OPEN State: VERIFIED at `bf871ec` (`tests/production-plan.test.ts` "a camera less than a tenth of a millimetre under a floor: the verdict is that of the heights the plan names (regression: "below the floor", and no place)" fails at `876f86a`) | Reproduced: with the camera of a shot 0.01 mm under the floor the summary said "BELOW THE FLOOR at" and nothing after it. The verdict came from the exact heights, the places from the heights of the plan, which are rounded to a tenth of a millimetre. Fixed in `a03ca52`, in `cameraPlan`: the verdict is that of the heights which the plan hands out. `tests/production-plan.test.ts` "a camera less than a tenth of a millimetre under a floor: the verdict is that of the heights the plan names (regression: "below the floor", and no place)" fails on the old code | [r5075287598](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5075287598) | yes |
| P26-17 | `src/cli/production-plan.ts`:27, `shotLines` | The same, in other words | STILL_OPEN; DUPLICATE of P26-16 | The same defect and the same lines in a second thread. Fixed in `a03ca52` with it, and pinned by the same test | [r5075287606](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5075287606) | yes |

### Review 2 of `5dfa62d`

Reviewed SHA `5dfa62ddeea1a8d7dda5b0f32b808671c347418f`, requested in our comment 8153805736 on 2026-12-28 at 14:39 UTC; the
check run ended at 14:44 UTC. Three inline threads (review 6531985393); summary review 6530427206; check run 161802730058
("Graphify", neutral): 3/5, "Review before merging", high impact. Graphify reported 3 findings (3 P2 bugs), one of them marked
as older than this pull request. It says that the review stopped before it finished: the 30 source files changed since `b015340`
were inspected, 26 files that are not source code were not reviewed, and 11 earlier findings (review 1) were not re-checked; all
of those are answered. Tests were not run by Graphify, and it proved nothing formally about the changed functions (2 tried).

Coverage: status unfinished; scope incremental since `b015340`; changed 30; inspected 30; not inspected 0; non-source 26; complete no; findings 3 (3 P2 bugs); re-checked unknown; not re-checked 11; re-raised none; source check run 161802730058, summary review 6530427206.

Severity: P26-12 P2, P26-13 P2, P26-14 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P26-12 | `src/engines/render/library/floors.ts`:341, `entranceOpen` | The entrance of the control room stands open for a character who only stands inside, within a metre of it | FALSE_POSITIVE | On purpose, and as on main: this pull request moved the rule here from `src/engines/render/runtime/environments/control.ts` without a change. It is a sliding door. A character whose way begins at its inner side has just come in, and the proposed test would shut the leaves behind them on the cut (testbed-hybrid-control S02 begins 0.7 m inside and walks on). Two committed shots have anybody there, that one and 003 S01, and both walk in. The comment said only "comes through it"; it names the metre now | [r5075176691](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5075176691) | yes |
| P26-13 | `src/pipeline/reference-library.ts`:101, `shotConfigHash` | The hash of a reference shot changes when shots of a testbed are reordered, although the picture does not | FALSE_POSITIVE | The picture does change. The seed of the set comes from the index of the first shot of its scene (`setSeedOf`), not from its id. With S01 and S02 of testbed-temporal-reference exchanged, the set of S03 is drawn from seed 905002 instead of 905001, so its dressing and its materials are others. A hash of the id would call the old picture up to date | [r5075176729](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5075176729) | yes |
| P26-14 | `src/core/math.ts`:63, `shotSeed` | A film with 1000 shots or more shares shot seeds with the film of the next seed | FALSE_POSITIVE | The seed keeps apart the shots of one film, and there it is different for every index, however many there are. Nothing compares or shares the seeds of two films: a frame is cached under its own shot key. A film of the committed format is at most 45 s long and a shot at least 0.5 s. Older than this pull request, which only gave the formula a name | [r5075176741](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5075176741) | yes |

### Review 1 of `b015340`

Reviewed SHA `b0153406397f3cd8cad47faf3c5089f236ecf6ce`, requested in our comment 8150290796 on 2026-12-28 at 12:30 UTC; the
check run ended at 12:38 UTC. Ten inline threads (review 6530445602); summary review 6530427206; check run 161728833423
("Graphify", success): 3/5, "Review before merging", high impact. Graphify reported 11 findings (8 P2 bugs, 3 P3 bugs), one of
them without a thread. 58 of 58 changed source files inspected; 15 files that are not source code were not reviewed. Tests were
not run by Graphify, and it proved nothing formally about the changed functions (2 tried).

Coverage: status completed; scope whole; changed 58; inspected 58; not inspected 0; non-source 15; complete yes; findings 11 (8 P2 bugs, 3 P3 bugs); re-checked unknown; not re-checked unknown; re-raised none; source check run 161728833423, summary review 6530427206.

Severity: P26-1 P2, P26-2 P2, P26-3 P2, P26-4 P2, P26-5 P2, P26-6 P2, P26-7 P2, P26-8 P2, P26-9 P3, P26-10 P3, P26-11 P3.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P26-1 | `src/engines/character/runtime/garment.ts`:120, `Wardrobe` (its bones) | The four bones of a thigh share one name, so whoever looks for a bone by its name finds only the first | FALSE_POSITIVE; SIMILAR to P26-6, P26-8 | Nothing looks for one of these bones by its name: the weights name a bone by its key (`this.bones.indexOf`), and that key is its own for each. The name tells the part of the body, which is the thigh for all four. The comment there named a file that is not in this repository yet; corrected in `56cc6c4` | [r5073952714](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5073952714) | yes |
| P26-2 | `src/pipeline/production-plan.ts`:509, the floor fact of a camera (`belowFloor`) | A camera way that leaves the walkable area is not named when an end point is already untested | STILL_OPEN State: VERIFIED at `da15a94` (`tests/production-plan.test.ts` "an end point on a runtime target or outside the set is not tested: no floor verdict is claimed for it" fails at `b015340`) | Reproduced: a dolly from a tested point to one outside named the end point alone. Fixed in `56cc6c4`. `tests/production-plan.test.ts` "an end point on a runtime target or outside the set is not tested: no floor verdict is claimed for it" fails on the old code | [r5073952723](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5073952723) | yes |
| P26-3 | `src/pipeline/backends.ts`:74, `viewMixIssues` | The validator warns that Cycles draws shots although Cycles is switched off | FALSE_POSITIVE; SIMILAR to P26-7, P26-11 Later: FIXED_LATER in `d6363fc` State: VERIFIED at `4935de5` (`tests/cycles.test.ts` "the validator warns when a film mixes ungraded Cycles shots with Three.js shots" fails at `b015340`) | `fae validate` judges the spec, not the session: whether a backend is switched on is not known to it, and the description of `backendIssues` says so. The film asks for both renderers, and the warning says what it will look like then. With Cycles off the run logs each shot that falls back. Later, at `d6363fc`: the independent review of this pull request found the same and showed who meets it. Cycles is off in the committed configuration, and there a run of testbed-hybrid-control said that Cycles draws two shots, and three lines later that both fall back to Three.js. The claim holds. The warning now names its condition ("with Cycles on, it draws ..."). `tests/cycles.test.ts` "the validator warns when a film mixes ungraded Cycles shots with Three.js shots" fails at `b015340` | [r5073952762](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5073952762) | yes |
| P26-4 | `scripts/lib/machine-load.mjs`:474, `tellOn` | `error` and `exit` can both come, so what `during` gave back may run twice | FALSE_POSITIVE | What it gives back only takes listeners off, for both callers (`onSignals` in `scripts/lib/machine-power.mjs`, and `say` in `scripts/load.mjs`), which does nothing the second time, and a promise that is settled stays as it is. No stop, resume or clean-up of a command hangs on it | [r5073952768](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5073952768) | yes |
| P26-5 | `scripts/load.mjs`:27, the handler of `EPIPE` | With `--wait` a reader that goes away makes the command end with 0 although there is no room | FALSE_POSITIVE; DUPLICATE of P25-1 | The claim of P25-1, fixed in `58e6102` with a condition in this handler. This pull request (`81e9528`) took the condition out because nothing needs it any more: with `--wait` every line is written by another program (`tell`), so this handler hears of no closed reader there, and the command ends with 3. `tests/machine-load.test.ts` "does not say that there is room when the reader of --wait goes away" pins it | [r5073952780](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5073952780) | yes |
| P26-6 | `src/engines/character/runtime/garment.ts`:149, `Wardrobe.wear` | The clothes are drawn too high by the height of the pelvis, because they are made from the root and hang on the pelvis | FALSE_POSITIVE; SIMILAR to P26-1 | A skinned mesh in the attached mode takes its own place off again (`bindMatrixInverse` follows `matrixWorld`), so its parent does not count twice. Measured on all ten people: no vertex is further than 27 mm from where it was cut, and that is the step to the side of a person who stands on one leg; the pelvis is 0.9 to 1.0 m up. Pinned in `da15a94` by `tests/character-outfits.test.ts` "stands at the height that %s was cut for: its bones take their own rest place off again" | [r5073952792](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5073952792) | yes |
| P26-7 | `src/pipeline/backends.ts`:76, `viewMixIssues` | A look that is not in the library makes the validation throw instead of naming the error | STILL_OPEN; SIMILAR to P26-3, P26-11 State: VERIFIED at `da15a94` (`tests/cycles.test.ts` "the validator warns when a film mixes ungraded Cycles shots with Three.js shots" fails at `b015340`) | Reproduced: with a shot for Cycles and an unknown look, `specIssues` threw, so `fae validate`, the preflight and the first stage of a run did not print the error that the story validator had found. Fixed in `56cc6c4`: a look that cannot be resolved is no statement of this check. `tests/cycles.test.ts` "the validator warns when a film mixes ungraded Cycles shots with Three.js shots" fails on the old code | [r5073952801](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5073952801) | yes |
| P26-8 | `src/engines/character/runtime/garment.ts`:124, `Wardrobe` (its bones) | The clothes sit too high on the body, because the bones take their rest place before the pelvis has its own | FALSE_POSITIVE; DUPLICATE of P26-6; SIMILAR to P26-1 | The same claim as P26-6, seen from the bones. They take the rest place after `updateMatrixWorld` of the parent of the pelvis, and the measurement of P26-6 holds for both | [r5073952810](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5073952810) | yes |
| P26-9 | `src/pipeline/continuity.ts`:688, `continuityCheck` | The line about the sets says that sets were compared, although some were only loaded twice | STILL_OPEN State: VERIFIED at `da15a94` (`tests/continuity.test.ts` "environment: a set exported twice from two loads of one shot must be one set; a scene without such a pair is named" fails at `b015340`) | Confirmed for the words; the verdict was right. The line names both ways to compare now, and says of the rest that no set was exported twice. Fixed in `56cc6c4`. `tests/continuity.test.ts` "environment: a set exported twice from two loads of one shot must be one set; a scene without such a pair is named" fails on the old words | [r5073952824](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5073952824) | yes |
| P26-10 | `src/pipeline/preflight.ts`:680, the `spec.valid` check | `data.warnings` is a number beside an error and a list without one | STILL_OPEN State: VERIFIED at `da15a94` (`tests/preflight.test.ts` "names what fae validate warns about: a seat beside its chair’s height (regression: the preflight asked the story validator alone)" fails at `b015340`) | Confirmed. It is the same list in both now. Fixed in `56cc6c4`. `tests/preflight.test.ts` "names what fae validate warns about: a seat beside its chair’s height (regression: the preflight asked the story validator alone)" fails on the old code | [r5073952835](https://github.com/franekhenclewski-eng/future-archive-engine/pull/26#discussion_r5073952835) | yes |
| P26-11 | `src/pipeline/backends.ts`:83, `viewMixIssues` | The warning says that Three.js draws every shot that Cycles does not, which another backend would make wrong | FALSE_POSITIVE; SIMILAR to P26-3, P26-7 | The registry has two backends, and the shots that none was asked for go to its fallback, which is Three.js. Its text is only on the page of the review; this row takes the claim from the check run | summary only | n/a |

## Pull request 25

The small package before pull request 24: the owner's standing rules, the load monitor, and look-dev commands that draw the
newest figures or stop.

### Review 3 of `065fecc`

Reviewed SHA `065fecce413598ede53d011c605e68e37910a0fe`, the head that carried the ledger of review 2, requested in our comment
8129035986 on 2026-12-27 at 19:51 UTC; the check run ended before 19:57 UTC. Summary review 6523290812; check run 161298653158
("Graphify", success): 5/5, "Looks safe to merge", high impact, "the investigation completed and reported no issues". No findings.
No source file had changed since review 2, so it looked at the open review comments only; 2 earlier findings were not checked
again. The source files of this pull request were inspected in reviews 1 (11 of 11) and 2 (14 of 14). Tests were not run by
Graphify.

Coverage: status completed; scope incremental since `e899f40`; changed 0; inspected 0; not inspected 0; non-source 13; complete no; findings 0; re-checked unknown; not re-checked 2; re-raised none; source check run 161298653158, summary review 6523290812.

### Review 2 of `e899f40`

Reviewed SHA `e899f40f40c4b8642391c2f9c3b7c45e85f40804`, requested in our comment 8128859767 on 2026-12-27 at 19:42 UTC; the
check run ended at 19:48 UTC. One inline thread (review 6523395042); summary review 6523290812; check run 161295159920
("Graphify", neutral): 3/5, "Review before merging", high impact. Graphify reported 2 findings (1 P2 bug, 1 P3 bug), both under
one thread. It says that the review stopped before it finished: the 14 changed source files were inspected, 6 earlier findings
were not checked again. So this is not a full review of that commit. Asked again on the same commit (comment 8128983649), Graphify
refused, because nothing new had been pushed (its comment 8128984658). Tests were not run by Graphify.

Coverage: status unfinished; scope incremental since `c0a925e`; changed 14; inspected 14; not inspected 0; non-source 13; complete no; findings 2 (1 P2 bug, 1 P3 bug); re-checked unknown; not re-checked 6; re-raised none; source check run 161295159920, summary review 6523290812.

Severity: P25-6 P2, P25-7 P3.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P25-6 | `src/pipeline/identity-models.ts`:105, `trialIdentityModels` | The warning of a trial render says that a cast member is drawn by an old figure, although that person never had a newer one | FALSE_POSITIVE; DUPLICATE of P25-2 Later: FALSE_POSITIVE at `4fdf8b6`; DUPLICATE of P25-2; SIMILAR to P24-10 | The list is meant to hold exactly these cast members, see P25-2. The same log line gives the reason "the library has no identity model of" that character, so it does not claim that a newer figure was passed over. `tests/trial-figures.test.ts` "names the cast members that the library has no newer figure of" pins it | [r5068157177](https://github.com/franekhenclewski-eng/future-archive-engine/pull/25#discussion_r5068157177) | yes |
| P25-7 | `src/pipeline/identity-models.ts`:94, `trialFigures` | The refusal says that an old figure would be drawn, although the newest one only could not be built | FALSE_POSITIVE; SIMILAR to P25-2 Later: FALSE_POSITIVE at `4fdf8b6`; SIMILAR to P25-2, P24-11 | Both are true at once, and the message says both: the old figure would be drawn in place of the newest one, and then for each cast member why the newest one could not be built. That is the case the rule on trial renders is about, so the tool stops. `tests/trial-figures.test.ts` pins the refusal and its reason | [r5068157177](https://github.com/franekhenclewski-eng/future-archive-engine/pull/25#discussion_r5068157177) | yes |

### Review 1 of `c0a925e`

Reviewed SHA `c0a925e71bad41be1d7a20f62f6d77398dcc7def`, requested in our comment 8128438157 on 2026-12-27 at 19:20 UTC; the
check run ended at 19:27 UTC. Five inline threads (review 6523298226); summary review 6523290812; check run 161286758431
("Graphify", success): 3/5, "Review before merging", high impact. Graphify reported 5 findings (3 P2 bugs, 2 P3 bugs). 11 of 11
changed source files inspected; 9 files that are not source code were not reviewed. Tests were not run by Graphify, and it
proved nothing formally about the changed functions. It also asked whether `grip` is meant to stop when an identity model is
missing. It is: that is the rule on trial renders, and `--no-model` measures the procedural hand alone.

Coverage: status completed; scope whole; changed 11; inspected 11; not inspected 0; non-source 9; complete yes; findings 5 (3 P2 bugs, 2 P3 bugs); re-checked unknown; not re-checked unknown; re-raised none; source check run 161286758431, summary review 6523290812.

Severity: P25-1 P2, P25-2 P2, P25-3 P2, P25-4 P3, P25-5 P3.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P25-1 | `scripts/load.mjs`:26, the handler of `EPIPE` | When the reader of `load --wait` goes away, the command ends with 0, which means that there is room, although none was found | STILL_OPEN State: VERIFIED at `3b5561a` (`tests/machine-load.test.ts` "does not say that there is room when the reader of --wait goes away" fails at `c0a925e`) | Reproduced: with the reader gone, a wait that finds no room ended with 0 instead of 3. A closed pipe now ends only one reading and `--watch`; `--wait` goes on to its own exit code. Fixed in `58e6102`. `tests/machine-load.test.ts` "does not say that there is room when the reader of --wait goes away" fails on the old code Later, at `3b5561a`: that test, run by `npm run graphify -- verify`, fails at `c0a925e` (the command ended with 0 there) and passes here | [r5068069104](https://github.com/franekhenclewski-eng/future-archive-engine/pull/25#discussion_r5068069104) | yes |
| P25-2 | `src/pipeline/identity-models.ts`:84, `trialFigures` | A cast member that never had an identity model is reported as an old figure on every trial render | FALSE_POSITIVE | That report is the purpose: the owner's rule of 2026-12-27 (`CLAUDE.md`, "Trial renders draw the newest library") asks to name what was drawn in an older version, and why. The proposed change would leave the list empty for good, because a cinematic member without a model already stops the render. `tests/trial-figures.test.ts` "names the cast members that the library has no newer figure of" pins it | [r5068069118](https://github.com/franekhenclewski-eng/future-archive-engine/pull/25#discussion_r5068069118) | yes |
| P25-3 | `scripts/lib/machine-load.mjs`:76, `containerRoom` | The active list of the page cache counts as free memory, which `MemAvailable` does not do, so a container looks roomier than it is | FALSE_POSITIVE | The kernel counts both lists for `MemAvailable`, less a small reserve. Measured on this machine on 2026-12-27 from `/proc/meminfo` and `/proc/zoneinfo`: `MemAvailable` 10 838 284 kB; the kernel's sum gives 10 922 336 kB with both lists and 7 453 864 kB with the inactive one alone. So the reading of a container follows the same rule as that of the machine. `tests/machine-load.test.ts` "has what its limit leaves, with the file cache that can go" pins it | [r5068069124](https://github.com/franekhenclewski-eng/future-archive-engine/pull/25#discussion_r5068069124) | yes |
| P25-4 | `scripts/lib/machine-load.mjs`:416, `parseArgs` | `--watch` or `--wait` given twice is refused with "use --watch or --wait, not both" | STILL_OPEN State: VERIFIED at `3b5561a` (`tests/machine-load.test.ts` "knows its options and refuses the rest" fails at `c0a925e`) | Confirmed; the refusal is right, its words were not. It now reads "use one of --watch and --wait, and only once". Fixed in `58e6102`. `tests/machine-load.test.ts` "knows its options and refuses the rest" fails on the old code Later, at `3b5561a`: that test, run by `npm run graphify -- verify`, fails at `c0a925e` (the old words) and passes here | [r5068069130](https://github.com/franekhenclewski-eng/future-archive-engine/pull/25#discussion_r5068069130) | yes |
| P25-5 | `tests/machine-load.test.ts`:209, the test of the PowerShell options | The test deletes `PSModulePath` afterwards instead of putting its value back | STILL_OPEN | Confirmed by reading; on Windows the variable is set. No test of that file reads it later, so no result was wrong. Fixed in `58e6102` with `vi.stubEnv` and `vi.unstubAllEnvs`, which put the old value back | [r5068069132](https://github.com/franekhenclewski-eng/future-archive-engine/pull/25#discussion_r5068069132) | yes |

## Pull request 24

Stage III Part VI (global stage 4), P0 walking locomotion: one plan of footprints and contacts per character and shot for
both renderers, the blocking check of the drawn soles, the close-out of the Cycles adapter, and the unit tests of CI in
two jobs.

### Review 21 of `cd41a3e`

Reviewed SHA `cd41a3e8f04077109b04f24cd1331ff0a15173f7`, requested in our comment 8146573621 on 2026-12-28 at 10:00 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161649249423 ("Graphify",
success): 3/5, "Review before merging", high impact. Graphify reported 1 finding (P24-21, P2), without an inline thread. It
looked for new problems only in what was pushed since `c0b95da`, the fifteenth repair of the turns: 3 of 3 changed files
inspected; 303 changed files unchanged since then were not reviewed again, and 104 files that are not source code were not
reviewed. Tests were not run by Graphify. It ended at 10:08 UTC.

Coverage: status completed; scope incremental since `c0b95da`; changed 3; inspected 3; not inspected 0; non-source 104; complete no; findings 1; re-checked unknown; not re-checked unknown; re-raised none; source check run 161649249423, summary review 6521981317.

Severity: P24-21 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-21 | `src/engines/character/gait/sitting.ts`:239, `standSitting` | When a sit over the seat is refused and later starts are tried, the actions it is measured against are those of the authored start: one that begins in between is left out | FALSE_POSITIVE | Meant so, and written in docs/FOOT_CONTACT.md, "Known limits": what begins with the sit, or later, does not say which way the character is to sit. Run at `cd41a3e` with the proposed change (the list read again for each start) on 54 scenes, a look to the side and a sit that is refused with a `press` beside the chair that begins 0 to 0.8 s after it: 34 of the 54 starts that the message then names seat the figure more than 28° askew, up to 98°; without the change none of 54. The test `what begins as a figure sits down over its seat does not decide whether it has turned back` (tests/locomotion-seated.test.ts) fails with the change (60° askew). Beside the claim: with an action without an end the sit stays refused and in some scenes the message names no start (34 of 54 with a `turn`); a better message for that is noted for a later change | summary only | n/a |

### Review 20 of `c0b95da`

Reviewed SHA `c0b95da99969f8a3bb1cc890cedf14165cafcfb5`, requested in our comment 8145902091 on 2026-12-28 at 09:33 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161634974366 ("Graphify",
success): 5/5, "Looks safe to merge", high impact. No findings. It looked for new problems only in what was pushed since
`dfe6fbc`, the fourteenth repair of the turns: 3 of 3 changed files inspected; 303 changed files unchanged since then were not
reviewed again, and 104 files that are not source code were not reviewed. One earlier finding was not re-checked. Tests were not
run by Graphify. It ended at 09:42 UTC.

Coverage: status completed; scope incremental since `dfe6fbc`; changed 3; inspected 3; not inspected 0; non-source 104; complete no; findings 0; re-checked unknown; not re-checked 1; re-raised none; source check run 161634974366, summary review 6521981317.

### Review 19 of `dfe6fbc`

Reviewed SHA `dfe6fbc3dc8435af23866ca14b6a18054cc1fc4e`, requested in our comment 8145049819 on 2026-12-28 at 09:00 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161617227367 ("Graphify",
success): 3/5, "Review before merging", high impact. Graphify reported 1 finding (P24-20, without a rank), without an inline
comment. It looked for new problems only in what was pushed since `92477eb`, the thirteenth repair of the turns: 2 of 2 changed
files inspected; 304 changed files unchanged since then were not reviewed again, and 104 files that are not source code were not
reviewed. One earlier finding was not re-checked. Tests were not run by Graphify. It ended at 09:08 UTC.

Coverage: status completed; scope incremental since `92477eb`; changed 2; inspected 2; not inspected 0; non-source 104; complete no; findings 1 (1 unranked bug); re-checked unknown; not re-checked 1; re-raised none; source check run 161617227367, summary review 6521981317.

Severity: P24-20 unknown.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-20 | `src/engines/character/gait/standing.ts`:204, `goalsOf` | A sit whose seat is out of reach is refused, but still counts for the turns: in the pause before it the body turns its back to that seat, and it stays so | STILL_OPEN; SIMILAR to P24-18, P24-19 | True for the plan, and run at `dfe6fbc`: after work at 60°, with a sit whose seat is 0.7, 1 or 2 m away, the heading goes to -30° or 90° and stays there; without the sit it goes home. New in the repairs after `bdde3be`. No film shows it: such a sit (`sit-room`) is an error of the validator, and `validateStage` stops the run before anything is drawn. Fixed in `6bb9678`: `goalsOf` counts a sit only when the character reaches its seat from where it stands. Regression test: tests/locomotion-seated.test.ts, `a sit whose seat is out of reach, which is refused, turns nobody toward it`, red at `dfe6fbc` | summary only | n/a |

### Review 18 of `92477eb`

Reviewed SHA `92477eb21018f6cba3bf12b7911a86b6a3bf542f`, requested in our comment 8144279926 on 2026-12-28 at 08:28 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161601083390 ("Graphify",
success): 3/5, "Review before merging", high impact. Graphify reported 1 finding (P24-19, without a rank, asked as a question about
the intent), without an inline comment. It looked for new problems only in what was pushed since `bdde3be`, the twelfth repair of
the turns: 2 of 2 changed files inspected; 304 changed files unchanged since then were not reviewed again, and 104 files that are
not source code were not reviewed. Tests were not run by Graphify. It ended at 08:38 UTC.

Coverage: status completed; scope incremental since `bdde3be`; changed 2; inspected 2; not inspected 0; non-source 104; complete no; findings 1 (1 unranked bug); re-checked unknown; not re-checked unknown; re-raised none; source check run 161601083390, summary review 6521981317.

Severity: P24-19 unknown.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-19 | `src/engines/character/gait/standing.ts`:253, `goalsOf` (`beforeSit`) | Asked as a question: a sit that is refused can leave the character facing what it did last, in the pause before the sit, instead of turning home | FALSE_POSITIVE; SIMILAR to P24-18 Later: FALSE_POSITIVE at `6bb9678`; SIMILAR to P24-20 | True for the plan, and meant so; no film shows it. Whether there is room for a sit is known only once the way to it is planned, so the plan first does what the author asked for, and the message of the refusal describes that stand ("stands 2.00 m from the seat with its back 0° off it"). Such a sit (`sit-room`) is an error of the validator (`src/engines/story/locomotion.ts`), and `validateStage` (`src/pipeline/stages/prepare.ts`) stops the run before anything is drawn. Run at `92477eb` with a sit 2 m from its seat, 3 s after the work: `sit-room`, and the heading stays at 60° until the sit; without the sit it goes home. P24-18 was about a sit without a seat, which is never planned at all. Later, at `6bb9678`: a sit whose seat is out of reach no longer counts for the turns (P24-20), so the body goes home before it | summary only | n/a |

### Review 17 of `bdde3be`

Reviewed SHA `bdde3bed6c7906160a21d418d1aba55c0ce31359`, requested in our comment 8143395555 on 2026-12-28 at 07:51 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161583141270 ("Graphify",
success): 5/5, "Looks safe to merge", high impact. No findings. It looked for new problems only in what was pushed since
`5d76df5`, the eleventh repair of the turns, the fix of P24-18 and this ledger: 4 of 4 changed files inspected; 302 changed files
unchanged since then were not reviewed again, and 104 files that are not source code were not reviewed. Tests were not run by
Graphify. It ended at 07:59 UTC.

Coverage: status completed; scope incremental since `5d76df5`; changed 4; inspected 4; not inspected 0; non-source 104; complete no; findings 0; re-checked unknown; not re-checked 2; re-raised none; source check run 161583141270, summary review 6521981317.

### Review 16 of `5d76df5`

Reviewed SHA `5d76df5d4c61f70fba0c9667e59eb1f30a5d2457`, requested in our comment 8142229896 on 2026-12-28 at 06:59 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161559807602 ("Graphify",
neutral): 3/5, "Review before merging", high impact. Graphify reported 1 finding (P24-18, at two lines), without an inline comment.
It says that it stopped before it finished, although it counts 4 of 4 changed files as inspected. It looked for new problems only in
what was pushed since `4edc694`, the tenth repair of the turns and the fixes of P24-16 and P24-17: 302 changed files unchanged since
then were not reviewed again, and 104 files that are not source code were not reviewed. Tests were not run by Graphify. It ended at
07:07 UTC.

Coverage: status unfinished; scope incremental since `4edc694`; changed 4; inspected 4; not inspected 0; non-source 104; complete no; findings 1 (1 P2 bug); re-checked unknown; not re-checked 2; re-raised none; source check run 161559807602, summary review 6521981317.

Severity: P24-18 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-18 | `src/engines/character/gait/standing.ts`:191 and 237, `goalsOf` | A sit without a seat, which is refused and not planned, still changes what the body turns to: the turn to an action beside it is lost, or the body goes home in the pause | STILL_OPEN Later: FIXED_LATER in `4dc0226`; SIMILAR to P24-19 Later: FIXED_LATER in `4dc0226`; SIMILAR to P24-20 | True for the plan, also at a third place that the finding does not name (`homeFirst`, a posture between two actions), without an effect on a film: such a sit (without a target, or with one that moves) is an error of the validator (`sit-room`, `moving-target`), so the shot is refused before it is drawn. Fixed in `4dc0226`: `goalsOf` leaves such a sit out at the one place where it reads the actions. Regression test: tests/locomotion-seated.test.ts, `a sit without a seat, which is refused, leaves the turns to other actions as they are`, red at `5d76df5` | summary only | n/a |

### Review 15 of `4edc694`

Reviewed SHA `4edc694be2564482d23e05f174ce711988ba05b8`, requested in our comment 8141526481 on 2026-12-28 at 06:28 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161545954590 ("Graphify",
success): 3/5, "Review before merging", high impact. Graphify reported 2 findings (P24-16, P24-17), without an inline comment. It
looked for new problems only in what was pushed since `b491e30`, the repair for a slow package mirror and the ninth one of the
turns: 10 of 10 changed files inspected; 296 changed files unchanged since then were not reviewed again, and 104 files that are not
source code were not reviewed. Tests were not run by Graphify. It ended at 06:33 UTC.

Coverage: status completed; scope incremental since `b491e30`; changed 10; inspected 10; not inspected 0; non-source 104; complete no; findings 2 (2 P2 bugs); re-checked unknown; not re-checked 1; re-raised none; source check run 161545954590, summary review 6521981317.

Severity: P24-16 P2, P24-17 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-16 | `scripts/ci-packages.sh`:30, `most` | The time for all attempts together is looked at only before each of them, so the download can go on well after the ten minutes that the comment gives | STILL_OPEN | True: the last attempt could run to about 705 s. No job was harmed by it, because the step has 13 minutes. Fixed in `e523c22`: an attempt gets at most what is left of the whole time. Regression test: tests/ci-packages.test.ts, `a mirror that stays slow is given up at the end of the whole time, also in the middle of an attempt`, red without that bound | summary only | n/a |
| P24-17 | `tests/ci-packages.test.ts`:60, `install` | The test of an attempt that is stopped while it still downloads never stops one: its stand-in fails at once | STILL_OPEN | True for that test; the limit itself was tested, with a mirror that hangs and brings nothing, but not together with a download that goes on. Fixed in `e523c22`: four attempts that brought something are cut off at their limit. Regression test: tests/ci-packages.test.ts, `an attempt that is stopped while it still downloads does not count: the next one goes on` | summary only | n/a |

### Review 14 of `b491e30`

Reviewed SHA `b491e3037e12ae14697fadfcac370c47a2c990e4`, requested in our comment 8140947097 on 2026-12-28 at 06:01 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161534485442 ("Graphify",
success): 4/5, "Review before merging", high impact. Graphify reported 1 finding (P24-15), without an inline comment. It looked
for new problems only in what was pushed since `5695b14`, the seventh repair of `npm run power` and the eighth one of the turns:
4 of 4 changed files inspected, two of them with a diff too long to show in full (`scripts/lib/machine-power.mjs`,
`tests/machine-power-system.test.ts`); 300 changed files unchanged since then were not reviewed again, and 104 files that are not
source code were not reviewed. Tests were not run by Graphify. It ended at 06:06 UTC.

Coverage: status completed; scope incremental since `5695b14`; changed 4; inspected 4; not inspected 0; non-source 104; complete no; findings 1 (1 P2 bug); re-checked unknown; not re-checked unknown; re-raised none; source check run 161534485442, summary review 6521981317.

Severity: P24-15 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-15 | `src/engines/character/gait/standing.ts`:344, `mostOf` | When a turn's share no longer changes as its goal ceases to count, its rate of 0 becomes 1e-9, the turn that comes to rest gets as good as no limit, and so the limit does nothing | FALSE_POSITIVE | No limit is the right answer there. `mostOf` looks for the largest turn that still comes to rest soon after its goal has ceased to count; a share that no longer changes means that the body has done its whole turn and stands, whatever the size. The turn stays limited by what is left to the target (`top`). Counted at `b491e30` in 360 random scenes of six kinds, 3784 limits: in 3013 the rate was exactly 0, and in every one of these the share was exactly 1, the goal had counted for at least 0.845 s, and what the body carried on from the goal before no longer turned either. 1e-9 only keeps the division from being one by 0 | summary only | n/a |

### Review 13 of `5695b14`

Reviewed SHA `5695b142928c81edcab047dc4ca68c04b2d85c67`, requested in our comment 8140038592 on 2026-12-28 at 05:16 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161516353376 ("Graphify",
success): 5/5, "Looks safe to merge", high impact. No findings. It looked for new problems only in what was pushed since
`444ce66`, the sixth repair of `npm run power`: 4 of 4 changed files inspected, two of them with a diff too long to show in full
(`scripts/lib/machine-power.mjs`, `tests/machine-power-system.test.ts`); 300 changed files unchanged since then were not
reviewed again, and 104 files that are not source code were not reviewed. Tests were not run by Graphify. It ended at 05:23 UTC.

Coverage: status completed; scope incremental since `444ce66`; changed 4; inspected 4; not inspected 0; non-source 104; complete no; findings 0; re-checked unknown; not re-checked 0; re-raised none; source check run 161516353376, summary review 6521981317.

### Review 12 of `444ce66`

Reviewed SHA `444ce6633f23aa9ccc7ab8a8883d19111b4e882b`, requested in our comment 8138609759 on 2026-12-28 at 04:03 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161487817756 ("Graphify",
success): 5/5, "Looks safe to merge", high impact. No findings. It looked for new problems only in what was pushed since
`fc85803`, the fix of P24-14: 2 of 2 changed files inspected, both with a diff too long to show in full
(`scripts/lib/machine-power.mjs`, `tests/machine-power-system.test.ts`); 302 changed files unchanged since then were not
reviewed again, and 104 files that are not source code were not reviewed. It says that one earlier finding was not checked
again. Tests were not run by Graphify. It ended at 04:08 UTC.

Coverage: status completed; scope incremental since `fc85803`; changed 2; inspected 2; not inspected 0; non-source 104; complete no; findings 0; re-checked unknown; not re-checked 1; re-raised none; source check run 161487817756, summary review 6521981317.

### Review 11 of `fc85803`

Reviewed SHA `fc8580372899bb80b5ad0ded1de939a9f933c218`, requested in our comment 8138398321 on 2026-12-28 at 03:53 UTC; the
check run ended at 03:58 UTC. No inline thread: the finding is in the summary only (summary review 6521981317, rewritten for
this commit; its `commit_id` still names `a388754`); check run 161483689361 ("Graphify", success): 3/5, "Review before merging",
high impact. Graphify reported 1 finding (1 P2 bug). It looked for new problems only in what was pushed since `f380953`: 11 of
11 changed files inspected, three of them with a diff too long to show in full (`scripts/lib/machine-power.mjs`,
`tests/gait-transitions.test.ts`, `tests/machine-power-system.test.ts`); 293 changed files unchanged since then were not reviewed
again, and 104 files that are not source code were not reviewed. It says that one earlier finding was not checked again. Tests
were not run by Graphify.

Coverage: status completed; scope incremental since `f380953`; changed 11; inspected 11; not inspected 0; non-source 104; complete no; findings 1 (1 P2 bug); re-checked unknown; not re-checked 1; re-raised none; source check run 161483689361, summary review 6521981317.

Severity: P24-14 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-14 | `scripts/lib/machine-power.mjs`:619, `standStill` | A program that went into another process group while a hold stopped it is told to go on at every look until the hold stands, not once, so that it cannot stop itself meanwhile | STILL_OPEN | True for the ten seconds that a hold may take to stand: 34 SIGCONT in place of one in the regression test. Fixed in `c0cf230`: the program is forgotten with the first one. Regression test: tests/machine-power-system.test.ts, `tells such a program once to go on: what it stops itself after that stays stopped, though the hold takes a while longer`, red on `fc85803` | summary only | n/a |

### Review 10 of `f380953`

Reviewed SHA `f380953840a2b98ffd850256f7b9b0377ea70a58`, requested in our comment 8136571290 on 2026-12-28 at 02:20 UTC; the
check run ended at 02:27 UTC. No inline thread: the finding is in the summary only (summary review 6521981317, rewritten for
this commit; its `commit_id` still names `a388754`); check run 161447165922 ("Graphify", success): 4/5, "Review before merging",
high impact. Graphify reported 1 finding (1 P2 bug). It looked for new problems only in what was pushed since `85597b5`: 4 of 4
changed files inspected, two of them with a diff too long to show in full (`scripts/lib/machine-power.mjs`,
`tests/machine-power-system.test.ts`); 300 changed files unchanged since then were not reviewed again, and 104 files that are not
source code were not reviewed. Tests were not run by Graphify.

Coverage: status completed; scope incremental since `85597b5`; changed 4; inspected 4; not inspected 0; non-source 104; complete no; findings 1 (1 P2 bug); re-checked unknown; not re-checked unknown; re-raised none; source check run 161447165922, summary review 6521981317.

Severity: P24-13 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-13 | `scripts/lib/machine-power.mjs`:336, `readsOf` | A program with a signalfd for SIGCHLD that it never reads counts as one that has not read of the hold yet, so the time in which a held command is told to go on never ends, and what somebody stops in that command does not stay stopped | STILL_OPEN | True, for the whole command and as long as the program does not read. Seen with the real `script` whose output nobody reads: 40 s after a hold a shell in it, stopped by hand, went on within 8 s. Fixed in `b086833`, in `again` in `run`: each program has its own time, and only the one that has read of the hold and those that started it get half a minute more, once. The same trial then leaves the shell stopped, and `script` in `script` still ends with its command. Regression test: tests/machine-power-system.test.ts, `leaves what somebody stops long after a hold as it is, though a program never reads of the hold: also that program, half a minute after it stood still`, red on `f380953`. Later, at `3576950`: the time after a hold is gone altogether (`02662d2`): a program that would hear of a hold is not held any more, nor what is below it, so nothing is told to go on later. The test that stands for the finding now: `leaves what somebody stops after a hold as it is` in the same file | summary only | n/a |

### Review 9 of `85597b5`

Reviewed SHA `85597b580678a9363d9730358ac6f5c09328bd4c`, requested in our comment 8135751375 on 2026-12-28 at 01:38 UTC.
Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`); check run 161431102448 ("Graphify",
success): 5/5, "Looks safe to merge", high impact. No findings. It looked for new problems only in what was pushed since
`efe6cff`: 5 of 5 changed files inspected; 299 changed files unchanged since then were not reviewed again, and 104 files that
are not source code were not reviewed. It says that one earlier finding was not checked again (P24-12, a false positive).
Tests were not run by Graphify, and there was no formal proof of the changed code. It ended at 01:44 UTC.

Coverage: status completed; scope incremental since `efe6cff`; changed 5; inspected 5; not inspected 0; non-source 104; complete no; findings 0; re-checked unknown; not re-checked 1; re-raised none; source check run 161431102448, summary review 6521981317.

### Review 8 of `efe6cff`

Reviewed SHA `efe6cff8bc38467f36aecffe06895f3f5d099e31`, requested in our comment 8135038868 on 2026-12-28 at 01:03 UTC; the
check run ended at 01:12 UTC. No inline thread: the finding is in the summary only (summary review 6521981317, rewritten for
this commit; its `commit_id` still names `a388754`); check run 161417361386 ("Graphify", success): 3/5, "Review before merging",
high impact. Graphify reported 1 finding (1 P2 bug). It looked for new problems only in what was pushed since `8d8812b`: 15 of
15 changed files inspected; 289 changed files unchanged since then were not reviewed again, and 104 files that are not source
code were not reviewed. Tests were not run by Graphify.

Coverage: status completed; scope incremental since `8d8812b`; changed 15; inspected 15; not inspected 0; non-source 104; complete no; findings 1 (1 P2 bug); re-checked unknown; not re-checked unknown; re-raised none; source check run 161417361386, summary review 6521981317.

Severity: P24-12 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-12 | `src/engines/character/gait/heading.ts`:45, `rateToRest` | Negative turns above about 2.5 degrees get a wrong rest rate, so the heading overshoots by several radians | FALSE_POSITIVE | No turn below 0 ever gets there. `rateToRest` has one caller, `rateAtEnd` in `src/engines/character/gait/standing.ts`, and its two callers pass the constants `REST_TURN` (5°) and `SHORT_REST` (8°): how far a body may still turn, to either side, which has no sign. For those `carryOf(rateToRest(x))` gives x back (tried at `efe6cff` from 0.01 to 2.5 rad). The review names this doubt itself (it could not see the callers). The comment of the function now says that the turn is 0 or more | summary only | n/a |

### Review 7 of `8d8812b`

Reviewed SHA `8d8812b597bd833017697331141ca3d85191a881`, requested in our comment 8133879518 on 2026-12-28 at 00:05 UTC; the
check run ended at 00:11 UTC. Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`);
check run 161394925773 ("Graphify", success): 5/5, "Looks safe to merge", high impact. No findings. It looked for new
problems only in what was pushed since `1b73f25`: 3 of 3 changed files inspected, two of them with a diff too long to show in
full (`scripts/lib/machine-power.mjs`, `tests/machine-power-system.test.ts`); 300 changed files unchanged since then were not
reviewed again, and 104 files that are not source code were not reviewed. Tests were not run by Graphify, and there was no
formal proof of the changed code.

Coverage: status completed; scope incremental since `1b73f25`; changed 3; inspected 3; not inspected 0; non-source 104; complete no; findings 0; re-checked unknown; not re-checked unknown; re-raised none; source check run 161394925773, summary review 6521981317.

### Review 6 of `1b73f25`

Reviewed SHA `1b73f25f6cfd43d4621507822e291ca330322294`, requested in our comment 8131555495 on 2026-12-27 at 22:02 UTC; the
check run ended at 22:09 UTC. Summary review 6521981317, rewritten for this commit (its `commit_id` still names `a388754`);
check run 161349118787 ("Graphify", success): 5/5, "Looks safe to merge", high impact. No findings. It looked for new
problems only in what was pushed since `4fdf8b6`: 17 of 17 changed files inspected, three of them with a diff too long to show
in full (`scripts/lib/machine-power.mjs`, `tests/gait-transitions.test.ts`, `tests/machine-power-system.test.ts`); 286 changed
files unchanged since then were not reviewed again, and 104 files that are not source code were not reviewed. Tests were not
run by Graphify. Its formal verification covers 1 of 37 changed functions.

Coverage: status completed; scope incremental since `4fdf8b6`; changed 17; inspected 17; not inspected 0; non-source 104; complete no; findings 0; re-checked unknown; not re-checked 2; re-raised none; source check run 161349118787, summary review 6521981317.

### Review 5 of `4fdf8b6`

Reviewed SHA `4fdf8b6dadf299af9d54678df6797dfcaf4dddac`, requested in our comment 8129672867 on 2026-12-27 at 20:24 UTC; the
check run ended at 20:30 UTC. No inline thread: both findings are in the summary only (summary review 6521981317, rewritten for
this commit; its `commit_id` still names `a388754`); check run 161311445512 ("Graphify", success): 4/5, "Review before
merging", high impact. Graphify reported 2 findings (1 P2 bug, 1 P3 bug), both in code that came with pull request 25. It
looked for new problems only in what was pushed since `c752df8`: 23 of 23 changed files inspected, three of them with a diff
too long to show in full (`scripts/lib/machine-power.mjs`, `tests/machine-power-system.test.ts`,
`tests/gait-transitions.test.ts`); 292 changed files unchanged since then were not reviewed again, and 107 files that are not
source code were not reviewed. Tests were not run by Graphify. Its formal verification covers 1 of 38 changed functions.

Coverage: status completed; scope incremental since `c752df8`; changed 23; inspected 23; not inspected 0; non-source 107; complete no; findings 2 (1 P2 bug, 1 P3 bug); re-checked unknown; not re-checked 2; re-raised none; source check run 161311445512, summary review 6521981317.

Severity: P24-10 P2, P24-11 P3.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-10 | `src/pipeline/identity-models.ts`:105, `trialIdentityModels` | The builds of a trial render or a look-dev still get no abort signal, so cancelling one does not stop its Blender | FALSE_POSITIVE | Only a run has an abort signal (`src/pipeline/runner.ts`), and it reaches `prepareIdentityModels` through `character-production.ts`. The callers of `trialIdentityModels` and `lookdevModels` are look-dev commands: they have no `AbortController`, and the only way to cancel one is to end its process. `runBlender` (`src/engines/cycles/blender.ts`) kills its Blender then. Probe at `4fdf8b6` with a stand-in for Blender: after SIGINT the command ended with 130, after SIGTERM with 143, and the stand-in had ended both times. After SIGKILL the parent-death signal ends it: `tests/cycles-abort.test.ts` "the character-detail command killed with SIGKILL takes its Blender with it" | summary only | n/a |
| P24-11 | `src/pipeline/identity-models.ts`:98, `trialFigures` | Every cast member without a cinematic identity is reported as an old figure, for a reason that misleads | FALSE_POSITIVE; DUPLICATE of P25-2 | The list is meant to hold exactly these cast members, see P25-2; the reason in the same log line, "the library has no identity model of" that character, is what is so. `tests/trial-figures.test.ts` "names the cast members that the library has no newer figure of" pins it | summary only | n/a |

### Review 4 of `c752df8`

Reviewed SHA `c752df8d9f355c3bb2ec3de94fa829ff61261540`, requested in our comment 8127749804 on 2026-12-27 at 18:45 UTC;
the check run ended at 18:53 UTC. One new inline thread (review 6523142812); summary review 6521981317, rewritten for this
commit (its `commit_id` still names `a388754`); check run 161273065685 ("Graphify", failure): 2/5, "Fix before merging",
high impact. Graphify reported 2 findings (1 P1 bug, 1 P2 bug), both in the part for macOS, which has not been tried on a
Mac. The check failed because of the P1. It looked for new problems only in what was pushed since `e023929`: 17 of 17
changed files inspected, `.github/workflows/load-macos.yml` without the sweep per file; 290 changed files unchanged since
then were not reviewed again, and 106 files that are not source code were not reviewed. Tests were not run by Graphify.
Its formal verification covers 1 of 38 changed functions.

Coverage: status completed; scope incremental since `e023929`; changed 17; inspected 17; not inspected 0; non-source 106; complete no; findings 2 (1 P1 bug, 1 P2 bug); re-checked unknown; not re-checked 1; re-raised none; source check run 161273065685, summary review 6521981317.

Severity: P24-8 P1, P24-9 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-8 | `.github/workflows/load-macos.yml`:90, `until_background` | The script that the step gives to `node -p` uses `fs` without a definition, so Node throws and the step ends before it looks at the priority | FALSE_POSITIVE | In a script given with `-p` or `-e` Node makes its built-in modules available as globals, `fs` among them, so the script runs as it is written. Run with Node 22.23.5 on a `status.json` with a task `slow`: it prints the process id, or `false`, and exits 0. `tests/ci-workflow.test.ts` "load-macos.yml: the scripts that its steps give to `node -p` run as they are written, and say what the step asks" takes the script out of the workflow and runs it in `bash -e` as the step does | [r5067930583](https://github.com/franekhenclewski-eng/future-archive-engine/pull/24#discussion_r5067930583) | yes |
| P24-9 | `scripts/lib/machine-power.mjs`:527, `backgroundOf` | A program that somebody else puts into the background after `power` saw it outside is taken out of it with the rest of its task | FALSE_POSITIVE | It does so, and has to: `ps` shows only a priority, and one busy thread that misses its core sinks as low by itself. To leave such a program there would leave it behind for good after the task has its share back, the worse of the two errors: `tests/machine-power-system.test.ts` "puts a program there also when its priority has sunk as low by itself" fails if `power` takes every program that low for one that somebody put there (that test did not make the priority sink until this change). The promise is only for what was there when `power` first saw it. `docs/DEVELOPMENT.md` now says so, and "takes out with the rest a program that somebody else put there after it was seen outside: it looks like one that sank by itself" in the same file pins it. In a simulated Mac, not on a real one | summary only | n/a |

### Review 3 of `e023929`

Reviewed SHA `e02392906a13f018f7276920c7ac50f46a53d2d3`, requested in our comment 8127210735 on 2026-12-27 at 18:17 UTC;
the check run ended at 18:23 UTC. No new inline thread; summary review 6521981317, rewritten for this commit (its
`commit_id` still names `a388754`); check run 161262344043 ("Graphify", success): 4/5, "Review before merging", high
impact. Graphify reported 1 finding (1 P2 bug), in the fix of P24-6. It looked for new problems only in what was pushed
since `fd466af`: 7 of 7 changed files inspected, with the diffs of `scripts/lib/machine-power.mjs` and
`tests/machine-power-system.test.ts` cut short; 299 changed files unchanged since then were not reviewed again, and 106
files that are not source code were not reviewed. Tests were not run by Graphify. Its formal verification covers 1 of 40
changed functions.

Coverage: status completed; scope incremental since `fd466af`; changed 7; inspected 7; not inspected 0; non-source 106; complete no; findings 1 (1 P2 bug); re-checked unknown; not re-checked 4; re-raised none; source check run 161262344043, summary review 6521981317.

Severity: P24-7 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-7 | `scripts/lib/machine-power.mjs`:958, `manage` | Two `power manage` that both write their claims before either looks again see each other and both end, so the rules are applied by none | STILL_OPEN; SIMILAR to P24-6 State: VERIFIED at `fbaaa6b` (`tests/machine-power-system.test.ts` "goes on in one of two that see each other, instead of ending in both" fails at `e023929`) | Confirmed; the fix of P24-6 promised at most one, not one. Of those that claimed at the same moment each now takes its claim back and tries again after a random 50 to 500 ms; one that finds a claim before its own ends, and that claim belongs to one that goes on or tries again. So one goes on. Fixed in `1b60089`. `tests/machine-power-system.test.ts` "goes on in one of two that see each other, instead of ending in both" builds that order of writes and fails on the old code; 12 rounds of three real ones started at once left exactly one each time (a probe, not committed). `power run` has no such end: after a meeting it goes back to waiting Later, at `fbaaa6b`: that test, run by `npm run graphify -- verify`, fails at `e023929` (no task of a rule is left there, and nothing has its share) and passes here | summary only | n/a |

### Review 2 of `fd466af`

Reviewed SHA `fd466afb55b26618af9f4fcbca6c0e876e1727c1`, requested in our comment 8126827840 on 2026-12-27 at 17:58 UTC;
the check run ended at 18:05 UTC. Two inline threads (review 6522912184); summary review 6521981317, rewritten for this
commit (its `commit_id` still names `a388754`); check run 161254698668 ("Graphify", success): 3/5, "Review before merging",
high impact. Graphify reported 4 findings (4 P2 bugs). It looked for new problems only in what was pushed since `a388754`:
13 of 13 changed files inspected, among them `npm run power` and the reading of Windows, with the diffs of
`scripts/lib/machine-power.mjs` and `tests/machine-power-system.test.ts` cut short; 293 changed files unchanged since then
were not reviewed again, so the 247 files that review 1 did not open still have no Graphify review. 106 files that are not
source code were not reviewed. Tests were not run by Graphify. Its formal verification covers 1 of 37 changed functions.

Coverage: status completed; scope incremental since `a388754`; changed 13; inspected 13; not inspected 0; non-source 106; complete no; findings 4 (4 P2 bugs); re-checked unknown; not re-checked 2; re-raised none; source check run 161254698668, summary review 6521981317.

Severity: P24-3 P2, P24-4 P2, P24-5 P2, P24-6 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-3 | `scripts/lib/machine-load.mjs`:337, `readLoad` | On Linux a program that starts during the reading is shown with 0 cores, because its time at the second look is also taken as its time at the first | STILL_OPEN State: VERIFIED at `4ee98b3` (`tests/machine-load.test.ts` "counts what a program used during the reading, of one that starts in it from its beginning" fails at `fd466af`) | Confirmed by reading: the missing first time fell back to the second one, and the figure of `ps` is replaced by the difference. Only the list of programs was wrong; the verdict does not read it. A program that is new in the second look now counts from its beginning, as `between` does it for Windows; one whose time could not be read at first still counts as 0. Fixed in `b43e352`. `tests/machine-load.test.ts` "counts what a program used during the reading, of one that starts in it from its beginning" fails on the old code, which leaves such a program out of the list Later, at `4ee98b3`: that test, run by `npm run graphify -- verify`, fails at `fd466af` (the program that started during the reading is missing from the list there) and passes here | summary only | n/a |
| P24-4 | `.github/workflows/load-windows.yml`:109, `on.push.paths` | A push that changes only `tests/machine-load.test.ts` or `tests/machine-power.test.ts` does not start the workflow that runs them | STILL_OPEN State: VERIFIED at `4ee98b3` (`tests/ci-workflow.test.ts` "ci.yml: no job needs a macOS or a Windows runner (a shortage would cancel the whole run); load-macos.yml and load-windows.yml follow the files they are about" fails at `fd466af`) | Confirmed: the list named one of the three test files of the last step. Fixed in `b43e352`: it names all three. `scripts/deps-report.mjs`, which the finding also asks for, stays out: here it only guards `npm ci`, and ci.yml runs it on every push. `tests/ci-workflow.test.ts` "ci.yml: no job needs a macOS or a Windows runner (a shortage would cancel the whole run); load-macos.yml and load-windows.yml follow the files they are about" compares the list with the tests that each of the two workflows runs, and fails on the old one Later, at `4ee98b3`: that test, run by `npm run graphify -- verify`, fails at `fd466af` (the list there names one of the three test files) and passes here | [r5067725290](https://github.com/franekhenclewski-eng/future-archive-engine/pull/24#discussion_r5067725290) | yes |
| P24-5 | `.github/workflows/load-windows.yml`:97, the step with two tasks | When one of the two `grep` fails, the step ends and leaves its two spinning programs running | STILL_OPEN State: VERIFIED at `4ee98b3` (`tests/ci-workflow.test.ts` "a step that starts programs in the background waits for them, also when it fails: they would run on beside the next steps" fails at `fd466af`) | Confirmed: they end by themselves after 60 s, but the next steps, which since `925403a` also run after a failure, would share the processor with them for that long. Fixed in `b43e352`: the step waits for them however it ends (`trap wait EXIT`). `tests/ci-workflow.test.ts` "a step that starts programs in the background waits for them, also when it fails: they would run on beside the next steps" holds it for every workflow and fails on the old file Later, at `4ee98b3`: that test, run by `npm run graphify -- verify`, fails at `fd466af` (the step there has no `trap wait EXIT`) and passes here | [r5067725293](https://github.com/franekhenclewski-eng/future-archive-engine/pull/24#discussion_r5067725293) | yes |
| P24-6 | `scripts/lib/machine-power.mjs`:946, `manage` | Two `power manage` started at the same moment both find no other one and then give the same programs different shares in turn | STILL_OPEN State: VERIFIED at `4ee98b3` (`tests/machine-power-system.test.ts` "runs once, also when two are started together" fails at `fd466af`) | Reproduced in the simulated machine: a second one that starts between the look and the first write of the first one goes on beside it (4 tasks of rules instead of 2). Each now writes its tasks and looks once more before it gives anything, as `power run` does it, so of two at most one goes on. Fixed in `b43e352`. `tests/machine-power-system.test.ts` "runs once, also when two are started together" fails on the old code Later, at `4ee98b3`: that test, run by `npm run graphify -- verify`, fails at `fd466af` (four tasks of rules there instead of two) and passes here | summary only | n/a |

### Review 1 of `a388754`

Reviewed SHA `a3887543a65856011eaa20ad835c23b79bb03dc4`, requested in our comment 8123074729 on 2026-12-27 at 14:51 UTC;
the check run ended at 14:58 UTC. No inline thread; summary review 6521981317; check run 161180478318 ("Graphify",
neutral): 3/5, "Review before merging", high impact. Graphify reported 2 findings (2 P2 bugs). **The review stopped before
it finished**: it inspected 53 of 300 changed files, and says that no reviewer opened the other 247, because the pull
request changes more files than one review can show; 106 files that are not source code were not reviewed. So it says
nothing about most of the change, the gait plan and the Blender locomotion among it, which rest on our own reviews and
tests. Tests were not run by Graphify. Its formal verification tried 36 changed functions and proved none (1 sampled
without a difference, 24 it could not run, 11 beyond its cap).

Coverage: status unfinished; scope whole; changed 300; inspected 53; not inspected 247; non-source 106; complete no; findings 2 (2 P2 bugs); re-checked 0; not re-checked 0; re-raised none; source check run 161180478318, summary review 6521981317.

Severity: P24-1 P2, P24-2 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P24-1 | `src/engines/character/index.ts`:7, exports of the entry | The entry of the character engine no longer exports the names of locomotion 1.0.0 (`evaluateLocomotion`, `footstepTimes`, `STEP_LENGTH`, `DEFAULT_WALK_SPEED`) nor `measureFootContact` and its types, so an import of them fails | FALSE_POSITIVE | The exports are gone, on purpose, and no import of them exists. The package is `private` and has no `main` or `exports`, so nothing outside the repository can import the entry; at `a388754` `git grep` finds the removed names in documents only (`measureFootContact` in `contact-metrics.ts` is the new function), and `npm run typecheck` passes over the sources and the tests. The engine's contract went from 1.5.0 to 2.0.0 for it, every engine that uses it asks for `^2.0.0`, and `docs/engines/character.md` ("3.0.0 + contract 2.0.0", "Breaking") names what replaces each name. An alias would bring back the code that let the feet slide (ADR-050, decision 26). The claim is of the kind of S11-5 (an exported type of this private package) | summary only | n/a |
| P24-2 | `src/engines/character/index.ts`:32, `measureFootContact` | The entry exports the new measurement as `measureContact` and has no `measureFootContact(samples, fps, tolerance)` any more | FALSE_POSITIVE; DUPLICATE of P24-1 | The same removal, named for one function; checked at `a388754` with the same `git grep` and typecheck. The old function took samples of the ankle and toe joints; the new one takes the drawn soles, the contact plan and the floor, so an alias with the old signature could not call it | summary only | n/a |

## Pull request 23

Stage III Part VI (global stage 4), close-out batch 1: records and versions, media and Blender processes, light rigs that
stay inside the room, the skinning functions of the deformation engine written again, and the CI package installs.

### Review 3 of `bbf1064`

Reviewed SHA `bbf106461258a59c3d103fe976dba70306353f14`, requested in our comment 7966033048 on 2026-12-22 at 20:12 UTC
and complete at 20:19 UTC. No inline review; summary review 6463440591, rewritten for this commit (its `commit_id` still
names `e67657f`): "Nothing blocking", 4/5, one optional nit; check run 157997400449 ("Graphify", success): 4/5, "Looks
safe to merge", high impact. Graphify reported 1 finding (1 cleanup suggestion). It looked for new problems only in what
was pushed since `94140eb`: 34 of 34 changed files inspected, 55 changed files that were unchanged since then not
reviewed again, 69 non-source files not reviewed. Tests were not run by Graphify. Its formal verification tried 3 changed functions and
proved none: two could not be compared, and for `ffmpegNeeds` it found an input with another answer than before, which is
the change this pull request makes on purpose (a missing ProRes encoder leaves out the master instead of refusing the
film; `tests/preflight.test.ts`). CI on this head passed in both runs.

Coverage: status completed; scope incremental since `94140eb`; changed 34; inspected 34; not inspected 0; non-source 69; complete no; findings 1 (1 cleanup suggestion); re-checked unknown; not re-checked unknown; re-raised none; source check run 157997400449, summary review 6463440591.

Severity: P23-6 cleanup.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P23-6 | `src/pipeline/identity.ts`:77, `ranFor` | Two doc comments stand above `ranFor`; the first one describes `cataloguesOf`, which has none | STILL_OPEN (cleanup) | It holds: `b88d723` put `ranFor` between the comment and its function. Only a comment is misplaced and nothing behaves differently, so no test can fail on it. Fixed in `6678a9e`: the comment stands on `cataloguesOf` again | summary only | n/a |

### Review 2 of `94140eb`

Reviewed SHA `94140eb6e9681612e38e5c065a960bf0748a4ab9`, requested in our comment 7958102160 on 2026-12-22 at 16:08 UTC
and complete at 16:12 UTC. No inline review; summary review 6463440591, rewritten for this commit (its `commit_id` still
names `e67657f`): "Nothing blocking", 5/5, "No confirmed bugs in the 4 changed files reviewed"; check run 157810366280
("Graphify", success): 5/5, "Looks safe to merge", "No issues reported", high impact. Graphify looked for new problems
only in what was pushed since `e67657f`: 4 of 4 changed files inspected, 73 changed files that were unchanged since then
not reviewed again, 67 non-source files not reviewed, and 5 earlier findings not re-checked. So its "no issues" says
nothing about the 73 files, and it did not confirm the answers to P23-1 to P23-5; those rest on our own evidence below.
Tests were not run by Graphify and the changed code had no formal proof (it notes a behaviour change in one function). CI
on this head passed in both runs. No findings.

Coverage: status completed; scope incremental since `e67657f`; changed 4; inspected 4; not inspected 0; non-source 67; complete no; findings 0; re-checked unknown; not re-checked 5; re-raised none; source check run 157810366280, summary review 6463440591 (as posted for `94140eb`), Graphify coverage flag incomplete.

### Review 1 of `e67657f`

Reviewed SHA `e67657f18fc9b1807c59183a578ec02b52cf003c`, submitted on 2026-12-22 at 15:54 UTC and complete at 15:56 UTC.
Summary review 6463440591 with four inline threads (review 6463458684); check run 157795527046 ("Graphify", success):
3/5, "Review before merging", high impact. It inspected 76 of 76 changed source files; 67 files that are not source code
were not reviewed, tests were not run and no changed code was formally proven. Graphify reported 5 findings (5 P2 bugs in
the check run, one of them preexisting; four "Risk" and one "Nit" in the summary review). CI on this head failed for a
reason of its own: `tests/stage-numbering.test.ts` refused the headers of two deformation tests, corrected in the commit
that fixes P23-1. Test titles of this review are quoted as they read at `1b6d109`.

Coverage: status completed; scope whole; changed 76; inspected 76; not inspected 0; non-source 67; complete yes; findings 5 (5 P2 bugs, 1 of them preexisting); re-checked unknown; not re-checked unknown; re-raised none; source check run 157795527046, summary review 6463440591, ledger prose (scope as the first review of the pull request, and re-raised), Graphify coverage flag complete.

Severity: P23-1 P2, P23-2 P2, P23-3 P2, P23-4 P2, P23-5 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P23-1 | `src/pipeline/dir-lock.ts`:440, `withDirLock` | `withDirLock` takes the option `movedTo` and ignores it, so a run that renames the directory it locked leaves the lock in the new place | STILL_OPEN; SIMILAR to G7-19 State: VERIFIED at `cfa270f` (`tests/dir-lock.test.ts` "releases the lock where the run moved the directory, whichever variant takes it" fails at `e67657f`) | Reproduced: a run under `withDirLock` that renames its directory leaves `.run.lock` in the new one. No command was affected: the two callers that pass `movedTo` use the synchronous variants, which release it there. Every variant now releases through one function; fixed in `1b6d109`. `tests/dir-lock.test.ts` "releases the lock where the run moved the directory, whichever variant takes it" fails on the old code Later, at `cfa270f`: that test, run by `npm run graphify -- verify`, fails at `e67657f` (the lock file is still in the moved directory) and passes here | [r5019939724](https://github.com/franekhenclewski-eng/future-archive-engine/pull/23#discussion_r5019939724) | yes |
| P23-2 | `src/pipeline/dir-lock.ts`:201, `staleDirLock` | On a host with no kernel boot id and no readable process start time (macOS), a lock left before a reboot whose pid now belongs to another live process is waited for instead of taken over | STILL_OPEN; SIMILAR to C14, R13-1, R6 and C-9 State: ACCEPTED_RISK at `1b6d109` (a decision of record: `docs/production/adr/ADR-044-pipeline-seams.md`, "Lock owners and boots") | It holds, and it is the direction chosen on purpose: a boot time is read off the wall clock, so taking it as proof of a reboot let a clock step take a live lock (R12-2). R6, C-9 and R13-1 are about a PID namespace, a zombie and a shared host name. Waiting is safe, and the message names the file to remove. This pull request does not change the behaviour (on `main` the same condition was in `fromAnotherBoot`). `tests/dir-lock-boot.test.ts` "never takes a live holder for one of an earlier boot when only the boot time differs (no kernel boot id, a clock step)" pins it | [r5019940137](https://github.com/franekhenclewski-eng/future-archive-engine/pull/23#discussion_r5019940137) | yes |
| P23-3 | `src/core/look/index.ts`:128, `LOOK_PRESETS` | A look whose grade has no 1.1.0 (noir-contrast is named) never gets the rig with its lights inside the room | FALSE_POSITIVE | The premise is wrong: `bleach-bypass`, the grade of noir-contrast, has a 1.1.0. Listed at `e67657f`: each of the seven looks whose rig has a 1.1.0 has a 1.2.0 that uses it, noir-contrast@1.2.0 among them; the other looks use rigs that needed no 1.1.0. The 1.0.0 and 1.1.0 looks keep their rig on purpose, since a published version never changes. `tests/look-rooms.test.ts` "1.2.0 looks are their 1.1.0 with the 1.1.0 rig, and the newest look of every id uses the newest rig" fails if a look is left out | [r5019940157](https://github.com/franekhenclewski-eng/future-archive-engine/pull/23#discussion_r5019940157) | yes |
| P23-4 | `src/pipeline/renderer-comparison.ts`:642, `measure` | A reference scene that the run did not fully measure counts as a pass in a property row, while the step summary calls the scene incomplete | FALSE_POSITIVE | `compareToReference` gives a deviation for every region and metric of the reference that the run lacks, and `reference-library check` prints each of them. A probe at `e67657f` (kept in a scratch copy, not committed) with a scene whose face was not measured: the property on the face reads not-run, and only the one on the body, which was measured and is within its limits, reads pass; a property on a region that the reference does not have reads not-run. The step is incomplete because the scene is, so the two do not disagree | summary only | n/a |
| P23-5 | `src/engines/cycles/blender.ts`:159, `blenderCommand` | A Blender given as a bare program name starts without the parent-death signal, so it can outlive a killed runner | FALSE_POSITIVE | No caller passes a bare name. Every path comes from `findBlender` or from a pinned install directory: `findBlender` refuses an explicit choice that is not an existing file, and joins each `PATH` directory with the name. A probe at `e67657f` (kept in a scratch copy, not committed): `FAE_BLENDER=blender` and `cycles.blender: blender` both give no Blender ("does not exist"), and one found on `PATH` comes back with its directory | [r5019940180](https://github.com/franekhenclewski-eng/future-archive-engine/pull/23#discussion_r5019940180) | yes |

## Pull request 22

A comment in the deformation engine corrected, the decision on the dependency updates of pull requests 11 to 14 recorded
(seven findings settled as an accepted risk), and the review of pull request 21 entered here. Merged at head
`7248dfe2b928e66063738e2c9280ab41cafb2aee` (merge commit `338f63b06b8efc502fc01af9f8bcfaa656c82e03`) after its Graphify
review and its CI had passed. The review was requested once, for that head (comment 7951019758).

### Review 1 of `7248dfe`

Reviewed SHA `7248dfe2b928e66063738e2c9280ab41cafb2aee`, submitted on 2026-12-22 at 12:36 UTC. Summary review
6459961842, no inline review; check run 157648440756 ("Graphify", success): 5/5, "looks safe to merge", high impact. It
inspected 2 of 2 changed source files and not the 2 documents; Graphify's review status marks its coverage complete. The
comparison base was `89f88db`, the head of `main` at the time. Tests were not run by Graphify and the changed code had no
formal proof. Its one advisory note is not counted as a finding: ten functions of the deformation engine with many
callers or callees in the area that the change touches (`deformPose()`, `skinPose()`, `measureC10Pose()` and seven more),
which the review itself calls "pre-existing, not introduced here". No findings.

Coverage: status completed; scope whole; changed 2; inspected 2; not inspected 0; non-source 2; complete yes; findings 0; re-checked unknown; not re-checked unknown; re-raised none; source check run 157648440756, summary review 6459961842, ledger prose (scope as the first review of the pull request, and re-raised), Graphify coverage flag complete.

## Pull request 21

The tracked half of the clean-up after pull request 20: ten dead exports removed, one list of the stages a run can stop
after (weakness W18), and three fixes left over from the deep review of pull request 7 (`fae queue run` names the jobs
that other runners hold; `--force=<shots>` refuses a shot the spec does not have, and an empty list). Merged at head
`6a4c08474b1fa0384759b2028c02a9183acae83a` (merge commit `89f88db`) after its Graphify review and its CI had passed. The
review was requested once, for that head (comment 7946862967).

### Review 1 of `6a4c084`

Reviewed SHA `6a4c08474b1fa0384759b2028c02a9183acae83a`, submitted on 2026-12-22 at 10:32 UTC. Summary review
6457942730, no inline review; check run 157561912091 ("Graphify", success): 5/5, "looks safe to merge", high impact,
"the investigation completed and reported no issues". It inspected 14 of 14 changed source files and not the 6
documents; Graphify's review status marks its coverage complete. The comparison base was `9d7e895`, the head of `main`
at the time. Tests were not run by Graphify and the changed code had no formal proof. Its one advisory note is not
counted as a finding: ten functions with many callers or callees in the area that the change touches (`validateSpec()`,
`preflight()`, `renderStage()` and seven more), which the review itself calls "pre-existing, not introduced here". No
findings.

Coverage: status completed; scope whole; changed 14; inspected 14; not inspected 0; non-source 6; complete yes; findings 0; re-checked unknown; not re-checked unknown; re-raised none; source check run 157561912091, summary review 6457942730, ledger prose (scope as the first review of the pull request, and re-raised), Graphify coverage flag complete.

## Pull request 20

Follow-up to pull request 19: the fix of P19-3 with its regression tests, the records of review 1 of pull request 19,
and the 80 % disk rule for the clean-up. Merged at head `30270354f2b0bf33d9889bc3907dd6bc299923bc` (merge commit
`9d7e895`) after its Graphify review and its CI had passed. The review was requested twice, for `1c2cf91` (comment
7943352378) and for the pushed head (comment 7944939682); it ran once, on the head.

### Review 1 of `3027035`

Reviewed SHA `30270354f2b0bf33d9889bc3907dd6bc299923bc`, submitted on 2026-12-22 at 09:56 UTC. Summary review
6457373562, no inline review; check run 157541999646 ("Graphify", success): 5/5, "looks safe to merge", high impact,
"the investigation completed and reported no issues". It inspected 8 of 8 changed source files and not the 5 documents;
Graphify's review status marks its coverage complete. The comparison base was `23f4012`, the head of `main` at the
time. Tests were not run by Graphify and the changed code had no formal proof. Two advisory notes are not counted as
findings: the coupling of `deliverVersion()`, `planClean()` and `pruneVersionBytes()`, which the fix raised by the one
helper they now share (`registeredHere`, `outputRootOf`), and a document said to name the changed symbol `held`
(`docs/production/CHARACTER_PIPELINE.md`), where the word is the prefix of the interaction id `held:flashlight` and has
nothing to do with the local variable of that name. No findings.

Coverage: status completed; scope whole; changed 8; inspected 8; not inspected 0; non-source 5; complete yes; findings 0; re-checked unknown; not re-checked unknown; re-raised none; source check run 157541999646, summary review 6457373562, ledger prose (scope as the first review of the pull request, and re-raised), Graphify coverage flag complete.

## Pull request 19

Stage III Part VI (global stage 4), second intermediate pull request: the WP11 activation, the X19 and X20 evidence,
scenarios G and H, and the Graphify error management extension. Merged at head
`3c4d82f895549869d2187bb70520dfe810e01b41` (merge commit `23f4012`) before any Graphify review: at the merge the
`graphify-labs` check suite on that head had stayed queued with no check run, and the review requests of 2026-12-22
(comments 7940373635 and 7941248517) had no answer. The owner allowed that one merge without the review
([comment 7941346088](https://github.com/franekhenclewski-eng/future-archive-engine/pull/19#issuecomment-7941346088));
the permission does not extend to any later pull request. The review arrived about an hour and a half after that
comment. It is partial, and one of its three findings is a real defect that `main` has since the merge; the fix is in
pull request 20.

### Review 1 of `3c4d82f`

Reviewed SHA `3c4d82f895549869d2187bb70520dfe810e01b41`, submitted on 2026-12-22 at 09:04 UTC. Summary review
6456548844, no inline review; check run 157506144583 ("Graphify", success): 3/5, "review before merging", high impact;
formal verification 0 of 2 changed functions verified (2 vacuous). The review calls itself "Partly reviewed": it
inspected 64 of 108 changed source files, 44 were not read (`src/pipeline/preflight.ts` and
`src/engines/render/host/render-shot.ts` among them), the diffs of 2 were too long to show in full
(`scripts/lib/graphify-ledger.mjs` and its test), and 108 files that are not source code were not reviewed. Tests were
not run by Graphify, and its code graph was that of `23f4012`. The coupling hotspots that the check lists are
pre-existing and not counted as findings. Graphify reported 3 findings (3 P2 bugs in the check run, "Risk" in the
summary review). Test titles of this review are quoted as they read at `54055b8`.

Coverage: status completed; scope whole; changed 108; inspected 64; not inspected 44; non-source 108; complete no; findings 3 (3 P2 bugs); re-checked unknown; not re-checked unknown; re-raised none; source check run 157506144583, summary review 6456548844, ledger prose (scope as the first review of the pull request, and re-raised).

Severity: P19-1 P2, P19-2 P2, P19-3 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P19-1 | `scripts/lib/graphify-ledger.mjs`:846, `lifecycleProblems` | An `ACCEPTED_RISK` note that names a decision record is accepted without checking that the record is tracked when the caller leaves out `ctx.tracked` | FALSE_POSITIVE | Every caller that decides anything passes the tracked files: `ledgerProblems` builds `{ tracked: files, ...ctx }` from its required `files` argument, and `check` and `report` in `scripts/graphify.mjs` pass `tracked` from `git ls-files`; the comment on `ctx` says that every member is optional, for a pure call without git. A probe at `1c2cf91`, where the file is the same (kept in a scratch copy, not committed): this ledger with a note naming a docs file that does not exist gives one problem through `ledgerProblems` and through `lifecycleProblems` with `tracked`, none only when a caller leaves `tracked` out, which no caller outside the tests does. `tests/graphify-ledger.test.ts` "ACCEPTED_RISK names a decision on this repository or a tracked decision record" | summary only | n/a |
| P19-2 | `src/core/paths.ts`:276, `PATH_START` | The path-start pattern never matches whitespace or a digit, because `String.raw` is read as keeping a backslash and a letter, so a path after a space is not seen as one | FALSE_POSITIVE; DUPLICATE of G7-13 | `new RegExp` reads the two characters backslash and `s` as the whitespace class, and backslash and `d` as the digit class (Graphify's own doubt: "the pattern was not run"). A probe at `1c2cf91`, where the file is the same: the pattern finds the path in "error at /srv/x/y" at index 9 and none in `s3://bucket/key`. With the pattern changed to what the finding describes (both backslashes doubled), two tests fail: `tests/local-paths.test.ts` "cuts a long word with no path in it, never one with a path: that is left out whole" and "a long token with a slash where no path starts (base64, a URL) keeps its start and its end" | summary only | n/a |
| P19-3 | `src/pipeline/catalogue.ts`:555, `outputRootOf` | A version registered in another output directory is found by `fae catalogue verify` but cannot be approved or delivered, because those two look in the current output directory | STILL_OPEN State: VERIFIED at `a1762e2` (`tests/deliver-version.test.ts` "delivers a version registered in another output directory of the checkout: its files from there, the package in this one" fails at `1c2cf91`) | Real, and documented as a limit in ADR-040 since `12cf7e3`, which gave only `verify` the recorded directory. The same cause made the pruning and `fae clean` count the versions of another output directory and mark them not present while their files stayed on disk. All four now use the recorded directory: `approve` and `deliver` read the version there, and the pruning and `fae clean` handle only the versions registered in the current one; fixed in `54055b8`. Four regression tests fail on the old code: `tests/approve-version.test.ts` "finds the film in the output directory the version was registered in, and still checks its bytes there", `tests/deliver-version.test.ts` "delivers a version registered in another output directory of the checkout: its files from there, the package in this one", `tests/catalogue.test.ts` "prunes the versions of this output directory alone: those registered in another keep their bytes and their flags", `tests/clean.test.ts` "plans the versions of this output directory alone, not those registered in another one of the checkout" Later, at `a1762e2`: each of the four tests was run by `npm run graphify -- verify` at `1c2cf91`, where it fails for this cause ("deliver: the film of version 1 is not present"), and at `a1762e2`, where it passes | summary only | n/a |

## Pull request 18

Stage III Part VI (global stage 4), intermediate: production orchestration, packages X1 to X13, X15 and X16, and the
Jolt adapter. Graphify's first review covered only part of the change, its findings were on its own review page and
in its check run but in no review comment on GitHub, and its next six reviews looked only at what was pushed after
the one before; so no review of this pull request is a complete audit of it. Review 7, of the merged head `12505af`,
reported no finding. Our triage of reviews 1 to 3 is in the
pull request comment
[7891664037](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7891664037), of
review 4 in [7892247245](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7892247245),
of review 5 in [7893131529](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7893131529),
and of review 6 in [7894487670](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7894487670).

### Review 7 of `12505af`

Reviewed SHA `12505af61f2de931765f6affae523ada489a4ed8`, the head at which the pull request was merged (merge commit
`003e155`), requested in our comment 7894511978. No inline review; summary review 6430381021, rewritten for this commit
(its `commit_id` still names `87449b1`): "Nothing blocking", 5/5, "No confirmed bugs in the 4 changed files reviewed";
check run 156382215877 ("Graphify", success): 5/5, "looks safe to merge", "No issues reported" (the investigation
completed and reported no issues); formal verification 1 of 2 changed functions verified (sampled, not proven), the
other not verified (vacuous). Graphify looked for new problems only in what was pushed since `0a66ef9`: 4 of 4 changed
files inspected, 240 changed files that were unchanged since then not reviewed again, 75 non-source files not reviewed,
and 4 earlier findings not re-checked ("4 not re-checked"). Graphify's review status marks its coverage incomplete: it
read the 4 files changed since `0a66ef9`, so its "no issues" says nothing about the 240 files it did not review again.
Tests were not run by Graphify. No findings. Recorded after the merge, at the merge of this ledger with the findings
extension, from the check run and the summary review (gh GET) and the review status.

Coverage: status completed; scope incremental since `0a66ef9`; changed 4; inspected 4; not inspected 0; non-source 75; complete no; findings 0; re-checked unknown; not re-checked 4; re-raised none; source check run 156382215877, summary review 6430381021 (as posted for `12505af`), Graphify coverage flag incomplete.

### Review 6 of `0a66ef9`

Reviewed SHA `0a66ef97c212d480d0b4e68712bc9ad8f1794b26`, requested in our comment 7893738157. Inline review 6432280117
(P18-14); summary review 6430381021, rewritten for this commit (its `commit_id` still names `87449b1`), which links
P18-14 and carries P18-15 to P18-17; check run 156365219156 ("Graphify", neutral): 3/5, "review before merging", high
impact, "4 P2 bugs · 1 preexisting"; formal verification 1 of 2 changed functions verified (1 vacuous:
`preflightDetail`). Graphify looked for new problems only in what was pushed since `d273efd`: 14 of 14 changed files
inspected, 230 changed files that were unchanged since then not reviewed again, 75 non-source files not reviewed, and 3
earlier findings not re-checked ("3 not re-checked"). The summary review says that the review stopped early and that
its findings are from the part that ran, and the check keeps the earlier findings because it "did not report complete
changed-file coverage". Tests were not run by Graphify. Graphify reported 4 findings ("4 P2 bugs" in the check run; the
summary review labels P18-14 to P18-16 "Risk" and P18-17 "Nit", marked "preexisting"); as in reviews 1 to 5, the
coupling hotspots that the check lists (144 functions, "each is listed as a finding") are not counted as findings. By
our check P18-15 and P18-17 both name code that `main` has: P18-17's alignment since `a4f8fb8`, and the unguarded
listing of `voice/` behind P18-15 in `main`'s `recorded.ts`. No finding repeats an earlier row: P18-15 is about the
function of P18-11 and P18-13, with another claim. Our review of the P18-17 fix found a related defect that Graphify did
not raise, fixed in `86252bb` and recorded in the CHANGELOG, not in this table, which holds Graphify's findings: a take
alignment that failed left its report, and the next run in the same work folder read it without checking the scores and
cut the line from the take at "match 0.00". Test titles of this review are quoted as they read at `86252bb`.

The counts, read again when this ledger was merged with the findings extension: Graphify's "N preexisting" counts some
of the bugs, not findings beside them. In review 2 of pull request 4 (`8f3155d`) the check run reads "2 P2 bugs · 1
preexisting" and "2 issues found", and the summary review for that commit reads "2 bugs (1 preexisting)" above exactly
two P2 findings, H4-3 and H4-4. So "4 P2 bugs · 1 preexisting" and "4 issues found" here are the four rows, P18-17
being the preexisting one, and no finding of this review lacks a row. Each row is P2 because every bug that the check
run counts is P2, as for the other reviews whose bugs are all of one level; "Risk" and "Nit" in the summary review are
labels, not levels (the nits of reviews 4 and 5 were P3 because their check runs count P3 bugs; this one counts none).

Coverage: status unfinished; scope incremental since `d273efd`; changed 14; inspected 14; not inspected 0; non-source 75; complete no; findings 4 (4 P2 bugs, 1 of them preexisting: P18-17); re-checked unknown; not re-checked 3; re-raised none; source check run 156365219156, ledger prose (scope, changed, inspected, not inspected, non-source, re-raised), Graphify coverage flag incomplete (the check run did not report complete changed-file coverage).

Severity: P18-14 P2, P18-15 P2, P18-16 P2, P18-17 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P18-14 | `.github/workflows/ci.yml`:133, the integration-render skip check (`node -e`, `process.argv.slice(1)`) | The skip check reads its reports from `process.argv.slice(1)`, so it never reads the first one (`chromium-tests.json`) and a skipped test there goes unnoticed | FALSE_POSITIVE | With `node -e` there is no script path: `process.argv[0]` is the node binary and `process.argv[1]` the first argument after the program (as the finding itself says), so `slice(1)` starts at the first report. The program taken from line 133 and run on Node 22.23.5, the version `actions/setup-node` gives the runner (a probe kept in a scratch copy, not committed): with clean reports it printed all four, `chromium-tests.json` first, and exited 0; with 2 skipped tests in the first report it printed "…/chromium-tests.json: 3 passed, 2 skipped" and exited 1, and so did a todo test or no passed test there; the finding's reading, `slice(2)`, exits 0 on a skipping first report. Real CI agrees: in both CI runs of `0a66ef9`, the integration-render step of job 156367449839 printed "/home/runner/work/_temp/chromium-tests.json: 41 passed, 0 skipped" first, then the pipeline-run, render-stage-parity and continuity reports (1, 1 and 3 passed, 0 skipped), and job 156367472994 printed the same four lines. `ci.yml` unchanged. Pinned since `8fce545` by `tests/ci-workflow.test.ts` "the skip check, run as the step writes it, reads every report: a skipped or todo test, or no passed test, in any report, the first included, fails it", which runs the program as the step writes it on reports in a temporary folder; with `argv.slice(2)` in `ci.yml` it fails (the clean case prints three reports instead of four), while the earlier test, which reads only the step's text, passes | [r4994820209](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#discussion_r4994820209) | yes |
| P18-15 | `src/engines/audio/tts/voice-files.ts`:40, `voiceRecordings` | A `voice/` folder that exists but cannot be listed (a permission error) makes `voiceRecordings` throw from `readdirSync`, though a description promises `undefined` for a folder that cannot be read | FALSE_POSITIVE; SIMILAR to P18-11, P18-12 and P18-13 | The throw is real and is the intended answer, and no description promised `undefined` for it: at `0a66ef9` the description of `voiceRecordings` gives `undefined` only when the project has no `voice/` folder (a `voice` that is a file is none), and "cannot be read" was in that of `kindOf` (:11), about a path whose `stat` fails, which a mode-000 folder's does not. A probe as uid 65534 on a mode-000 `voice/` (kept in a scratch copy, not committed): `kindOf` answered a folder, and `voiceRecordings`, the `file` provider's `available()`, the preflight's `recordedTakes` and the audio stage's `prepareNarration` threw "EACCES: permission denied, scandir '…/voice'"; the `preflight` command reported "WARN audio.narration: the check could not run: EACCES …" (a probe that throws is a warning, ADR-038) and the audio stage fails naming the folder, with no other voice put in its place. Pre-existing: `main` lists `voice/` the same way in `recorded.ts`. Graphify's suggestion (answer no recordings) is not taken: it would hide the cause behind a false "no voice/ folder" or "TTS provider "file" is not available". The descriptions of `voiceRecordings` and `kindOf` now say what happens (`216f1e7`, comments only). No committed test: the container runs as root, which lists a mode-000 folder. Link (2026-12-20): SIMILAR to P18-11, P18-12 and P18-13, the same function with another claim: here a `voice/` folder that exists but cannot be listed, whose permission error is the intended answer; there a `voice` that is a file, a folder named like a recording, and the description of an empty folder. Correction: the "; SIMILAR to P18-11, P18-12 and P18-13" of the Classification and the "Link (2026-12-20)" note above were appended at `05fcf8f`, the merge of this ledger with the findings extension, when `npm run graphify -- check` asked for a link (rule 9), and without the `Later:` note and the "Later, at" form that rule 6 asks for; the triage of review 6 made no link. The link stands as the note gives it | [comment 7894487670](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7894487670) | n/a |
| P18-16 | `tests/render-stage-parity.test.ts`:92, `comparable` | The parity test compares the `sha256` that the run state records for each shot, not the shot files on disk, so it does not prove that the files are byte-identical | FALSE_POSITIVE | The recorded `sha256` is the hash of the shot file on disk: `renderOneShot` sets it to `fileSha256(r.file)` (`src/pipeline/shot-render.ts`:189) once the backend has written and verified the shot's own file (another file is a permanent error, :172), and the Three.js writer encodes to a partial file that it renames only after ffmpeg has exited (`src/engines/render/host/render-shot.ts`:265 to 286). Each pass renders into an output folder of its own (`FAE_OUTPUT_DIR`, which `paths.output` reads at each use), every shot rendered and none reused (the test checks `renderStats.rendered`), and nothing writes a shot file after its hash is taken. A probe at `0a66ef9` with the real path, state and production modules (kept in a scratch copy, not committed): `fileSha256` equals the SHA-256 of the file's bytes, and each pass's state is a file of its own, empty at the start, that reads back what that pass wrote. Equal hashes are byte-identical files, so hashing the files again would compute the same values. Unchanged; the parity test is Chromium-gated and was not run for this triage | [comment 7894487670](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7894487670) | n/a |
| P18-17 | `src/engines/audio/tts/recorded.ts`:124, `recordedProvider` (`prepare`) | With recordings of their own for some lines and a continuous take for the others, `prepare` aligns every line with the take, so a line that has its own file scores low and the audio stage fails ("not found reliably") | STILL_OPEN State: VERIFIED at `05fcf8f` (`tests/voice.test.ts` "a line with a file of its own is not aligned: a take that holds only the other line is cut for that line, as the preflight says" fails at `0a66ef9`) | Pre-existing since `a4f8fb8`, which added `prepare` (`main` has the same code): it skipped the take only when every line had a file and otherwise aligned the whole script with it, though `synthesize` never cuts a line that has its own file from the take and the preflight says the take is aligned "to the other line(s)". Reproduced by the regression test on the old code: "recorded take: line S01-0 not found reliably (score 0.00, …)". Fixed in `94ea894`: `prepare` aligns only the lines without a file of their own, and the key of its alignment report covers those lines; audio engine 2.0.3 (unreleased); shot keys and `NARRATION_VERSION` unchanged. Tests `tests/voice.test.ts` "a line with a file of its own is not aligned: a take that holds only the other line is cut for that line, as the preflight says" (fails on the old code), "a take that holds every line, one of which has a file of its own: the other line is cut from its own segment" and "every line has a file of its own: the take is not transcribed and no alignment is written" (both pass on the old code too: they pin kept behaviour) and, from our review of the fix (`86252bb`), "a line file removed between runs in one work dir: the take is aligned again for that line" (fails when the key covers every line again, which the other cases let pass). Later, at `05fcf8f`: `npm run graphify -- verify P18-17` ran the first of these tests at `0a66ef9`, the commit before the fix, where it failed with "recorded take: line S01-0 not found reliably (score 0.00, …)", the failure this finding names, and at `05fcf8f`, where it passed; the next two pass at `0a66ef9` too, as said above | [comment 7894487670](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7894487670) | n/a |

### Review 5 of `d273efd`

Reviewed SHA `d273efdd5454d0f6743f6efabacd6c5083b860d0`, requested in our comment 7892263491. No inline review;
summary review 6430381021, rewritten for this commit (its `commit_id` still names `87449b1`), which carries P18-11 to
P18-13; check run 156333117517 ("Graphify", success): 3/5, "review before merging", high impact, "2 P2, 1 P3 bugs";
formal verification 1 of 2 changed functions verified (1 vacuous: `preflightDetail`). Graphify looked for new problems
only in what was pushed since `98971f4`: 6 of 6 changed files inspected, 237 changed files that were unchanged since
then not reviewed again, 75 non-source files not reviewed, and 3 earlier findings not re-checked ("3 not re-checked");
its review tool reports the coverage as incomplete. Tests were not run by Graphify. Graphify reported 3 findings (2 P2
risks, 1 P3 nit), all in `voiceRecordings`, which this pull request added (`a45e465`). Test titles of this review are
quoted as they read at `e9c4127`.

Coverage: status completed; scope incremental since `98971f4`; changed 6; inspected 6; not inspected 0; non-source 75; complete no; findings 3 (2 P2, 1 P3 bugs); re-checked unknown; not re-checked 3; re-raised none; source check run 156333117517, summary review 6430381021 (as posted for `d273efd`), Graphify coverage flag incomplete.

Severity: P18-11 P2, P18-12 P2, P18-13 P3.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P18-11 | `src/engines/audio/tts/voice-files.ts`:30, `voiceRecordings` | A `voice` path that is a file, not a folder, makes `voiceRecordings` throw instead of answering that there are no recordings, so the preflight and the recorded provider fail | STILL_OPEN State: VERIFIED at `05fcf8f` (`tests/voice.test.ts` "a voice path that is a file, not a folder, holds no recordings: the preflight and the recorded provider say so instead of throwing" fails at `d273efd`) | Reproduced at `d273efd` with a probe (kept in a scratch copy, not committed): the preflight's `recordedTakes` threw `ENOTDIR`, the `file` provider's `available()` answered `true`, and its `prepare` threw `ENOTDIR`. Fixed in `e9c4127`: `voiceRecordings` reads `voice/` only when it is a folder, and the provider's availability uses the same function, so both say the project has no `voice/` folder; audio engine 2.0.3; shot keys unchanged. Test `tests/voice.test.ts` "a voice path that is a file, not a folder, holds no recordings: the preflight and the recorded provider say so instead of throwing" (fails on the old code with `ENOTDIR`). Later, at `05fcf8f`: `npm run graphify -- verify P18-11` ran the test at `d273efd`, the commit before the fix, where it failed with `ENOTDIR` ("not a directory, scandir" of the `voice` file), the failure this finding names, and at `05fcf8f`, where it passed | [comment 7893131529](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7893131529) | n/a |
| P18-12 | `src/engines/audio/tts/voice-files.ts`:25 as Graphify anchored it (the defect is the filter at :30), `voiceRecordings` | A folder named like a recording (`voice/S01-0.wav/`) counts as that line's recording, so the preflight passes and the audio stage fails on it | STILL_OPEN; SIMILAR to P18-11 | Reproduced at `d273efd` with the same probe: the preflight answered "a recording for each of the 1 line(s)", and the provider's `synthesize` failed in ffmpeg ("Error opening input: Is a directory"). Fixed in `e9c4127`: a name counts as a recording only when it is a file or a link to one; a broken link does not. Test "a folder named like a recording is neither a line file nor a take; a link to a file is a recording, a broken link is not" (fails on the old code: `expected 'S01-0.wav' to be undefined`). Link (2026-12-20): SIMILAR to P18-11, the same function with another cause: here a name in `voice/` that is a folder, there a `voice` that is a file; each has its own fix and test in `e9c4127`. Later, at `05fcf8f`: `npm run graphify -- verify P18-12` has nothing to run: the row names its test by its title alone, without its file, so it quotes no test that verify reads. The row stays FIXED. Correction: the "; SIMILAR to P18-11" of the Classification and the "Link (2026-12-20)" note above were appended at `3cb4bce`, the merge of this ledger with the findings extension, when `npm run graphify -- check` asked for a link (rule 9), and without the `Later:` note and the "Later, at" form that rule 6 asks for; the triage of review 5 made no link. The link stands as the note gives it | [comment 7893131529](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7893131529) | n/a |
| P18-13 | `src/engines/audio/tts/voice-files.ts`:31, `voiceRecordings` (its description, lines 19 to 26) | The description says `undefined` is returned when the folder has no recordings, but an empty `voice/` folder gives a value with no line file and no takes | STILL_OPEN (description only); SIMILAR to P18-11 and P18-12 | Fixed in `e9c4127` by correcting the description; the code is kept, and Graphify's suggested change (return `undefined` for a folder without recordings) is not taken. No caller reads the value as "has recordings": they ask `lineFile(id)` and `takes[0]`, and the preflight then names the missing lines ("no recording for 1 of 1 line(s) (S01-0) and no continuous take") instead of saying that the project has no `voice/` folder, which would be false. Test "an empty voice folder is a folder without recordings: no line file and no take, and the preflight names the missing lines" pins the kept behaviour (it passes on the old code too). Link (2026-12-20): SIMILAR to P18-11 and P18-12, the same function with another claim: its description, not what it reads. Later, at `05fcf8f`: `npm run graphify -- verify P18-13` has nothing to run: the row names its test by its title alone, without its file, and that test pins the kept behaviour and passes on the old code too (the fix is to the description). The row stays FIXED. Correction: the "; SIMILAR to P18-11 and P18-12" of the Classification and the "Link (2026-12-20)" note above were appended at `3cb4bce`, the merge of this ledger with the findings extension, when `npm run graphify -- check` asked for a link (rule 9), and without the `Later:` note and the "Later, at" form that rule 6 asks for; the triage of review 5 made no link. The link stands as the note gives it | [comment 7893131529](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7893131529) | n/a |

### Review 4 of `98971f4`

Reviewed SHA `98971f434c803808c3d7da8167f43cfc57f88ce2`, requested in our comment 7892013294. Inline review 6431775421
(P18-8 and P18-9, two nits); summary review 6430381021, rewritten for this commit (its `commit_id` still names
`87449b1`), which also carries P18-10; check run 156327615867 ("Graphify", success): 3/5, "review before merging",
high impact, "1 P2, 2 P3 bugs"; formal verification 1 of 2 changed functions verified (1 vacuous). Graphify looked for
new problems only in what was pushed since `1e26298`: 33 of 33 changed files inspected, 210 changed files that were
unchanged since then not reviewed again, 75 non-source files not reviewed, and 2 earlier findings not re-checked ("2
not re-checked"); its review tool reports the coverage as incomplete. Tests were not run by Graphify. Graphify reported
3 findings (1 P2 risk, 2 P3 nits). Test titles of this review are quoted as they read at `229c526`.

Coverage: status completed; scope incremental since `1e26298`; changed 33; inspected 33; not inspected 0; non-source 75; complete no; findings 3 (1 P2, 2 P3 bugs); re-checked unknown; not re-checked 2; re-raised none; source check run 156327615867, ledger prose (scope, changed, inspected, not inspected, non-source), Graphify coverage flag incomplete.

Severity: P18-8 P3, P18-9 P3, P18-10 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P18-8 | `scripts/audit-signatures.mjs`:64, `download` | The hint added to a failed download says that fetch did not use the proxy whenever `HTTPS_PROXY` is set without `NODE_USE_ENV_PROXY`, even when the failure has another cause | FALSE_POSITIVE | The hint follows the error and its cause, which stay first (`fetch failed (ENOTFOUND); …`), and states what Node does, not why the download failed: with `HTTPS_PROXY` set and `NODE_USE_ENV_PROXY` unset, Node's `fetch` does not use the proxy. A probe on Node 22.23.5 (kept in a scratch copy, not committed) counted 0 connections to a local proxy without `NODE_USE_ENV_PROXY` and 2 with it. Unchanged | [r4994373322](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#discussion_r4994373322) | yes |
| P18-9 | `scripts/audit-signatures.mjs`:44, `lastOut` | Only stdout's last character is tracked, so where stdout and stderr share a terminal or a log, a script line can continue a stderr line that npm left without its end | STILL_OPEN (cosmetic) State: VERIFIED at `05fcf8f` (`tests/audit-signatures.test.ts` "a script line after npm output on stderr that ends without a line break starts a line of its own (one terminal)" fails at `98971f4`) | Reproduced by the regression test on the old code (both streams in one file: the script line followed `npm warn a line without its end` on the same line). Fixed in `bddb45b`: the script tracks the last character of stdout and of either stream, and starts a line when either is open. Graphify's suggested change (stderr updates the stdout tracker) fails the new case for stdout read alone. Tests `tests/audit-signatures.test.ts` "a script line after npm output on stderr that ends without a line break starts a line of its own (one terminal)" (fails on the old code) and the case for stdout left without its end, then a whole stderr line, in "passes the first pass through unchanged". Later, at `05fcf8f`: `npm run graphify -- verify P18-9` ran the first test at `98971f4`, the commit before the fix, where it failed because the script line did not start a line of its own after npm's unfinished stderr line (its pattern for the start of the line did not match), the defect this finding names, and at `05fcf8f`, where it passed | [r4994373348](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#discussion_r4994373348) | yes |
| P18-10 | `src/engines/audio/tts/voice-files.ts`:31, `lineFile` | A recording named with a lower-case line id (`s03-0.wav`) is neither its line's recording nor a take, so it is never used | STILL_OPEN State: VERIFIED at `05fcf8f` (`tests/voice.test.ts` "uses a line recorded with a lower-case line id (s01-0.wav) next to a continuous take, and the preflight agrees" fails at `bddb45b`) | `LINE_NAME`, which keeps line files out of the takes, matches a line name in any letter case, and `lineFile` compared the line id exactly. Reproduced by the regression test on the old code: with `s01-0.wav` and `take.wav` the preflight (and the audio stage) chose the take and ignored the file; without a take the run was refused ("No recorded voice for line S01-0"). Fixed in `229c526`: `lineFile` compares the line id in any letter case, the exact name first; audio engine 2.0.2; shot keys unchanged. Tests `tests/voice.test.ts` "uses a line recorded with a lower-case line id (s01-0.wav) next to a continuous take, and the preflight agrees" (fails on the old code) and the `s01-0.wav` cases of the two P18-1 tests, which now expect the line's recording. Later, at `05fcf8f`: `npm run graphify -- verify P18-10` ran the test at `bddb45b`, the commit before the fix, where it failed at its first assertion: with `s01-0.wav` next to `take.wav` the preflight did not answer "a recording for each of the 1 line(s)", the defect this finding names; at `05fcf8f` it passed | [comment 7892247245](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7892247245) | n/a |

### Review 3 of `1e26298`

Reviewed SHA `1e26298aa271e3bfd2815c38f28ed3f4a30e53a6`, requested in our comment 7888273575. Summary review
6430381021, rewritten for this commit (its `commit_id` still names `87449b1`), no inline review; check run
156246081732 ("Graphify", success): 4/5, "review before merging", high impact; formal verification 1 of 2 changed
functions verified (1 vacuous). Graphify looked for new problems only in what was pushed since `87449b1`: 4 of 4
changed source files inspected, 223 changed files that were unchanged since then not reviewed again, 71 non-source
files not reviewed, and the five findings of review 1 not re-checked ("5 not re-checked"); its review tool reports the
coverage as incomplete. Tests were not run by Graphify. Graphify reported 2 findings (1 P2 risk, 1 P3 nit).

Coverage: status completed; scope incremental since `87449b1`; changed 4; inspected 4; not inspected 0; non-source 71; complete no; findings 2 (1 P2, 1 P3 bugs); re-checked unknown; not re-checked 5; re-raised none; source check run 156246081732, ledger prose (scope, changed, inspected, not inspected, non-source).

Severity: P18-6 P2, P18-7 P3.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P18-6 | `src/lib/media/encode-frames.ts`:110, `x264Capabilities` | A probe of x264's capabilities that fails is kept per binary as an empty list, so every later encode in the process gets no `asm=` setting and depends on the heap again | STILL_OPEN State: VERIFIED in `b31b640` (`tests/encode-equivalence.test.ts` "asks the same binary again after a probe that could not start or ended before x264 answered, then keeps the answer" fails at `1e26298`) | Reproduced with the regression test on the old code (a stand-in ffmpeg that is missing, then killed, then ends without the line: the answer stays `[]`). Fixed in `10a167b`: a probe that could not start, or that ended with a non-zero exit before x264 printed its capability line, answers `[]` to its callers and is dropped from the cache, so the next call asks the same binary again; an answer, or an exit 0 with no capabilities (`none!`), is kept. Tests `tests/encode-equivalence.test.ts` "asks the same binary again after a probe that could not start or ended before x264 answered, then keeps the answer" (fails on the old code) and "keeps an answer without capabilities (none!, exit 0) once per binary". On this machine the arguments are the same before and after (the probe succeeds) | [comment 7891664037](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7891664037) | n/a |
| P18-7 | `tests/encode-equivalence.test.ts`:36, `encodeStreamed` (and the same helper in `tests/shot-render-frames.test.ts`) | The test helper that streams PNGs into ffmpeg waits for `drain` with nothing that ends the wait, so an ffmpeg that exits before its input ended hangs the test until its timeout and hides ffmpeg's error | STILL_OPEN (test helpers only) | Only the two test helpers wait this way; the production writers use `ffmpegPipe`'s `write`, which rejects when ffmpeg exits. A probe with 120 frames and the output in a missing directory: the old helper had not settled after 10 s, the new one rejected in 0.06 s with ffmpeg's error. Fixed in `eccaa96`: both helpers use `ffmpegPipe`'s `write`. Test `tests/encode-equivalence.test.ts` "the streamed reference encode fails with ffmpeg’s error when ffmpeg exits before its input ended" (with the old helper it times out after 20 s). Later, at `b31b640`: `npm run graphify -- verify P18-7` is inconclusive, since the test passes at `10a167b` as well: the defect is in the helper inside the test file, and verify runs HEAD's copy of that file, which has the new helper. The row stays FIXED. Later, at `05fcf8f`: `npm run graphify -- verify P18-7` is inconclusive again: at `10a167b`, the commit before the fix, HEAD's copy of the test file does not load (it imports `./runtime-test-session.js`, which that commit does not have), and with `--revert` (`eccaa96` reverted in a worktree of HEAD) the test passes, because verify runs HEAD's copy of the test file, which holds the new helper. The row stays FIXED | [comment 7891664037](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7891664037) | n/a |

### Review 2 of `87449b1`

Reviewed SHA `87449b1d884df398c9445840260790604cb6cc5c`. Summary review 6430381021, posted for this commit, no inline
review: "Nothing blocking", no merge score, no confirmed bugs; check run 156227325841 ("Graphify", success): "no issues
found (static checks)"; formal verification 1 of 2 changed functions verified (1 vacuous). The commit changes only the
lock file (+10 lines) and files that are not source: 0 of 0 changed files inspected, 71 non-source files not reviewed,
and only the open review comments re-checked. The five findings of review 1 had no review comment on GitHub, so this
summary review neither re-checked nor lists them. No findings.

Coverage: status completed; scope incremental since `81af4c7`; changed 0; inspected 0; not inspected 0; non-source 71; complete no; findings 0; re-checked unknown; not re-checked 5; re-raised none; source check run 156227325841, ledger prose (scope, changed, inspected, not inspected, non-source, not re-checked).

### Review 1 of `81af4c7`

Reviewed SHA `81af4c7b3b40504c80fc6743e51ed831a53f7b38`. Check run 156215807420 ("Graphify", neutral): 3/5, "review
before merging", high impact, "3 P2 bugs · 2 cleanup suggestions"; formal verification 1 of 2 changed functions
verified (1 vacuous). The coverage was incomplete: 183 of the 227 changed files were not inspected, because the pull
request changes more files than one review can show its reviewers. The findings were on the review's page in Graphify,
read through Graphify's review tool; no summary review or inline thread on GitHub carried them (the summary review
posted for `87449b1` lists none). The code they name was unchanged from `81af4c7` to `1e26298`. Graphify reported 5
findings (3 P2 bugs, 2 cleanups).

Coverage: status unfinished; scope whole; changed 227; inspected 44; not inspected 183; non-source unknown; complete no; findings 5 (3 P2 bugs, 2 cleanup suggestions); re-checked unknown; not re-checked unknown; re-raised none; source check run 156215807420, scope from its footer (first review).

Severity: P18-1 P2, P18-2 P2, P18-3 P2, P18-4 cleanup, P18-5 cleanup.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P18-1 | `src/pipeline/preflight.ts`:398, `recordedTakes` | A recording with an upper-case extension (`voice/S01-0.WAV`) is reported as a missing line | STILL_OPEN State: VERIFIED in `b31b640` (`tests/preflight.test.ts` "a line recorded with an upper-case extension (S01-0.WAV) is that line’s recording, as in the audio stage" fails at `1e26298`) State: VERIFIED in `b31b640` (`tests/voice.test.ts` "uses a line recorded with an upper-case extension, and the preflight agrees on every name" fails at `1e26298`) | A probe at `1e26298`: the audio stage refused it too ("No recorded voice for line S01-0"), because both looked a line up with a lower-case extension only and both kept such a file out of the takes, so it was neither a line nor a take. Fixed in `a45e465`: one helper, `voiceRecordings`, finds the line files and the takes for both the audio stage and the preflight; the extension may be in any letter case, the line id is exact. Tests `tests/preflight.test.ts` "a line recorded with an upper-case extension (S01-0.WAV) is that line’s recording, as in the audio stage" and `tests/voice.test.ts` "uses a line recorded with an upper-case extension, and the preflight agrees on every name" (both fail on the old code) | [comment 7891664037](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7891664037) | n/a |
| P18-2 | `src/engines/physics/adapters/jolt.ts`:1090, `joltAdapter.restore` | Restore checks only the world id and the body and joint counts, so a snapshot is restored into a changed world with the same id and counts | STILL_OPEN State: VERIFIED in `b31b640` (`tests/physics-jolt.test.ts` "refuses a snapshot of a changed world with the same id and counts (gravity, a body’s shape)" fails at `a45e465`) | A probe at `1e26298`: Jolt restored a snapshot into a world with another gravity and into one whose first box was twice as large. Fixed in `19711bb`: the snapshot records a hash of the canonical world spec, and restore refuses another id, other counts or another hash. Test `tests/physics-jolt.test.ts` "refuses a snapshot of a changed world with the same id and counts (gravity, a body’s shape)" (fails on the old code). The Rapier adapter's restore checks nothing of the spec either; outside this finding, a follow-up for the next Part VI pull request. Later, at `8c71a93`: that follow-up is fixed in `d8a10d8` (the Rapier snapshot records the canonical world spec and its hash, and restore refuses another world) and `8c71a93` (both snapshot headers name their solver, and each adapter refuses the other's snapshot or one with no solver); tests `tests/physics-sim.test.ts` "restore refuses a snapshot of another world (another id; the same id with other gravity or a changed body shape)", `tests/physics-jolt.test.ts` "refuses a snapshot of the other solver, or with no solver in its header, with a message that names it" and `tests/physics-rapier-load.test.ts` "refuses a snapshot of another solver or another world before it loads the module". Correction: not a fix of this finding: `d8a10d8` and `8c71a93`. The note "Later, at `8c71a93`" names them after "fixed in", but they mend the Rapier adapter's restore, the follow-up outside this finding, not the Jolt restore it names, which `19711bb` alone mends; read as its fixes, they would keep the recurrence rules (rule 9) from asking a later repeat of this defect at a commit with `19711bb` to be RECURRING | [comment 7891664037](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7891664037) | n/a |
| P18-3 | `src/lib/media/frames.ts`:195, `pngComplete` | A kept frame counts as complete when the PNG signature, an IHDR label of the right size and the text IEND at the end are there, without a walk of the chunks | STILL_OPEN State: VERIFIED in `b31b640` (`tests/frames.test.ts` "walks the chunks: IHDR first, image data, IEND last and at the end; a forged or broken structure is no frame" fails at `19711bb`) | The old code accepted 5 of 7 forged files (among them IHDR and IEND only, a chunk that runs past the end, IEND before the image data). Fixed in `5566fa5` and `61bc04e`: `pngComplete` walks the chunks and needs IHDR first (13 bytes), at least one IDAT with data, IEND last and empty, ending exactly at the end of the file. Every one of 8,044 real frames (Chromium, Blender Cycles, ffmpeg) is still accepted. Test `tests/frames.test.ts` "walks the chunks: IHDR first, image data, IEND last and at the end; a forged or broken structure is no frame" (fails on the old code, and its "IDAT with no data" case on `5566fa5`) | [comment 7891664037](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7891664037) | n/a |
| P18-4 | `src/pipeline/preflight.ts`:902, the `renderer.blender` check | With no production Blender, a run with both Cycles shots and identity models to build gets two findings with the same id, subject and remedy | STILL_OPEN (cleanup) State: VERIFIED in `b31b640` (`tests/preflight.test.ts` "Cycles shots and identity models without a production Blender: one finding for the role, naming each need" fails at `5566fa5`) | Valid: ADR-038 describes the Blender check per role, and every other preflight test reads one finding per role. Fixed in `6824e71`: one finding per role, with the highest severity of its needs and a detail that names each need. Test `tests/preflight.test.ts` "Cycles shots and identity models without a production Blender: one finding for the role, naming each need" (fails on the old code: two findings) | [comment 7891664037](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7891664037) | n/a |
| P18-5 | `src/lib/media/encoding.ts`:60, `DELIVERY_LEVEL` | `DELIVERY_LEVEL` repeats the level 4.2 limits of `H264_LEVELS`, so a change to one would leave the other behind | STILL_OPEN (cleanup) State: VERIFIED in `b31b640` (`tests/encode.test.ts` "takes the limits of the delivery level from H264_LEVELS: the level 4.2 limits are written once" fails at `6824e71`) | Fixed in `7766df0`: `DELIVERY_LEVEL` is built from `H264_LEVELS[42]`, the same frozen object with the same keys and values. Test `tests/encode.test.ts` "takes the limits of the delivery level from H264_LEVELS: the level 4.2 limits are written once" (fails on the old code: the limits written twice) | [comment 7891664037](https://github.com/franekhenclewski-eng/future-archive-engine/pull/18#issuecomment-7891664037) | n/a |

## Pull request 17

Stage labels aligned with the nine global stages of `docs/GLOBAL_ROADMAP.md`, and this ledger's rows for review 2 of
pull request 16 and for pull requests 12 to 14 after their rebase. Our triage is in the pull request comment
[7882552602](https://github.com/franekhenclewski-eng/future-archive-engine/pull/17#issuecomment-7882552602).

### Review 2 of `9aa19c5`

Reviewed SHA `9aa19c5e120689a00ac1f550cca33d4416dd4b89`, after our request 7882560301. Summary review 6428895491,
rewritten for this commit (its `commit_id` still names `2c2bb85`), no inline review; check run 156120420564 ("Graphify",
success): "no issues found (static checks)", nothing blocking, no merge score; formal verification 0 of 1 changed
functions verified (1 vacuous). The commit changes only `docs/reviews/GRAPHIFY_LEDGER.md` and `CHANGELOG.md`: Graphify
inspected 0 of 0 changed files and re-checked only the open review comments, did not review the 165 non-source files,
and noted again that the pull request changes `CLAUDE.md`. It listed nine documentation sections as possibly stale
(advisory, not findings), because they contain `anchors`, `slug`, `need`, `quoted` or `rules`. The pull request added
functions and local names with these names in its new `tests/stage-numbering.test.ts`, and elsewhere changed the words
only in comments and documentation (for example a comment in `src/engines/motion/balance.ts`); the listed sections use
the words for other things, such as a set's anchors or the slug of a film's id. No findings. The pull request was merged
as `897b7b8` on 2026-12-20.

Coverage: status completed; scope incremental since `2c2bb85`; changed 0; inspected 0; not inspected 0; non-source 165; complete no; findings 0; re-checked unknown; not re-checked unknown; re-raised none; source check run 156120420564, summary review 6428895491, ledger prose (scope).

### Review 1 of `2c2bb85`

Reviewed SHA `2c2bb85dc0a5e2babf79807abfc88453647adf6f`, after our request 7882421984. Summary review 6428895491, no
inline review; check run 156117229139 ("Graphify", success): 3/5, "review before merging", high impact; formal
verification 0 of 1 changed functions verified (1 vacuous). Graphify inspected 168 of 199 changed source files (31 not
read, the 165 non-source files not reviewed), ran no tests, and noted that the pull request changes `CLAUDE.md` (only
the label "Stage III Part VI (global stage 4) brief"). Graphify reported 1 finding (1 P2 risk).

Coverage: status completed; scope whole; changed 199; inspected 168; not inspected 31; non-source 165; complete no; findings 1 (1 P2 bug); re-checked unknown; not re-checked unknown; re-raised none; source check run 156117229139, scope from its footer (first review), ledger prose (changed, inspected, not inspected, non-source).

Severity: P17-1 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P17-1 | `src/engines/character/system/gate.ts`:148, `characterGate` (C12) | C12 (lighting compatibility) is unblocked by the criterion J flag alone, so `stage1Accepted: true` reports lighting as ready to measure while no lighting acceptance is recorded | FALSE_POSITIVE | The condition is the same at `b4047b0` (line 144) and has been since `805c5d7`; this pull request rewrote only the label text of the method, the evidence and the doc comment. `stage1Accepted` records the acceptance of internal Stage 1 through its human review (criterion J), and that acceptance covers internal Stage 1 as a whole, its lighting included: `docs/ACCEPTANCE_GATE.md` "Verdict (2026-12-06): internal Stage 1 is accepted" (the look library with its lighting rigs is part of criterion A); `docs/character-system/STAGE2_QUALITY_GATE_STATUS.md` (C12) "Internal Stage 1 lighting is accepted, so this is no longer blocked"; `docs/character-system/VISUAL_QUALITY.md` (C12 and C13 stay `blocked` until internal Stage 1 J is accepted). With the flag set, C12 is `not-measured`, not passed, and the verdict stays `not-ready`. Pinned by `tests/character-system.test.ts` "never accepts on structure alone; internal Stage 1 (global stage 1) dependencies show as blocked while J is open", which passes at `2c2bb85` | [comment 7882552602](https://github.com/franekhenclewski-eng/future-archive-engine/pull/17#issuecomment-7882552602) | n/a |

## Pull request 16

Dependency updates: the v7 action pins, prettier, tsx and vite (it supersedes Dependabot's pull requests 10 and 11),
and the declined updates of pull requests 12 to 14. Graphify's first request, posted in the same second the pull
request was opened, started no review; a second request did. Our triage is in the pull request comment
[7857071608](https://github.com/franekhenclewski-eng/future-archive-engine/pull/16#issuecomment-7857071608).

### Review 2 of `8fd26e6`

Reviewed SHA `8fd26e65b616dce0a56e8fc7f70548dd283344aa`, started by the push of `8fd26e6` (our request 7857101230,
posted before that push, got no new review). The summary review 6420009371 was rewritten for it; check run
155558899362 ("Graphify", success): 5/5, "looks safe to merge", high impact, no finding. It reviewed only what changed
since `7aed1d0`: 1 of 1 changed source file (`package-lock.json`), 5 non-source files not reviewed, 2 changed files
not reviewed again, and P16-1 not re-checked (fixed in `274657e`). Tests were not run by Graphify and the changed code
had no formal proof. The pull request was merged as `b4047b0` on 2026-12-20. No findings.

Coverage: status completed; scope incremental since `7aed1d0`; changed 1; inspected 1; not inspected 0; non-source 5; complete no; findings 0; re-checked unknown; not re-checked 1; re-raised none; source check run 155558899362, summary review 6420009371.

### Review 1 of `7aed1d0`

Reviewed SHA `7aed1d06f698123d48ec15196ef4ee207c04263e`. Summary review 6420009371, no inline review; check run
155550374797 ("Graphify", success): 4/5, "looks safe to merge", gate passed, coverage complete (3 of 3 changed source
files). Graphify reported 1 finding (1 cleanup, no bug).

Coverage: status completed; scope whole; changed 3; inspected 3; not inspected 0; non-source unknown; complete yes; findings 1 (1 cleanup suggestion); re-checked unknown; not re-checked unknown; re-raised none; source check run 155550374797, scope from its footer (first review), ledger prose (changed, inspected, not inspected).

Severity: P16-1 cleanup.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P16-1 | `tests/ci-workflow.test.ts`:202, `pinComments` | `pinComments` walks the jobs and their steps again, as `pins` does, so a new place where `uses:` can appear would have to be added to both walks | STILL_OPEN (cleanup) | fixed in `274657e`: both rules read one helper, `usesEntries`; no behaviour change. Test `tests/ci-workflow.test.ts` "both pin rules read every uses: a job's reusable workflow as well as each step's action" (new; it fails, 1 of 29, when `pinComments` skips a job's `uses:`) | [comment 7857071608](https://github.com/franekhenclewski-eng/future-archive-engine/pull/16#issuecomment-7857071608) | n/a |

## Pull request 15

Graphify posted no inline comment and no summary review for `33b17ff`, `2c4e2de` or `a8e926d`: their findings are in the
check run "Graphify" of each commit and on its review page (read through Graphify's review status). Its review of
`d1b0f9a` failed ("Repository checkout failed") and reported nothing. For `87b7248` it posted summary review 6417861080
and inline review 6417863763. For `dfec797` (review 5) and `366fa70` (review 6, the head merged as `cd53baf`) it posted
no review on the pull request, and the check run "Graphify" of each reported no finding. Our triage is in the pull
request comments [7851288576](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#issuecomment-7851288576) (review 1),
[7851635581](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#issuecomment-7851635581) (review 2) and
[7852475797](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#issuecomment-7852475797) (review 3) and
[7853300694](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#issuecomment-7853300694) (review 4, with a reply in each inline thread).

### Review 6 of `366fa70`

Reviewed SHA `366fa7092e837d31756d0bb378a287e767952084`, the merged head. Check run 155499964500 ("Graphify",
success): 5/5, "looks safe to merge", no finding. Graphify's review status marks its coverage incomplete: it read 6 of
the 6 changed files it could review, so no finding in the rest is not a clean result. Its formal verification did not
finish (it could not check out the commit). No findings.

Coverage: status completed; scope incremental since `dfec797`; changed 6; inspected 6; not inspected 0; non-source 6; complete no; findings 0; re-checked unknown; not re-checked unknown; re-raised none; source check run 155499964500, summary review 6417861080.

### Review 5 of `dfec797`

Reviewed SHA `dfec7974fbf24b64de46330c9080053cb6380791`. Check run 155470181496 ("Graphify", success): 5/5, "looks
safe to merge", no finding. Its formal verification (check run 155471622437, neutral) again distinguished
`read_delete_verts` (`appearance_gen.py`) with the unconfirmed witness of review 1 (path `0`, `max_index` an empty
string). Run without Blender on 2026-12-18, the functions of `42e1ce8` and `dfec797` give the same result on it: a
`FileNotFoundError` with no file `0` in the working directory, an empty set with an empty one. The difference comes
from the file system, not from the change; not a finding. No findings.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 0; re-checked unknown; not re-checked 5; re-raised none; source check run 155470181496.

### Review 4 of `87b7248`

Reviewed SHA `87b7248b236e73251a797c47cc3d638058e386ae`. Summary review 6417861080, inline review 6417863763. Graphify
reported 5 findings (3 P2, 2 P3). P15-9 repeats the claim of P15-1; P15-7 is a false positive; the fixes of P15-8 and
P15-10 are in `96ce3ae`, that of P15-11 in `dfce8ea`. Each inline thread has a reply and is resolved.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 5 (3 P2, 2 P3 bugs); re-checked unknown; not re-checked 3; re-raised none; source check run 155446213549.

Severity: P15-7 P2, P15-8 P2, P15-9 P2, P15-10 P3, P15-11 P3.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P15-7 | `src/cli/lookdev-story-sheet.ts`:23, `storySheetGraph` | A frame whose aspect ratio differs from the tile's is stretched to the tile | FALSE_POSITIVE | The only caller, `lookdev-story`, tiles stills that `renderStills` makes at a profile of `src/engines/render/profiles.ts` (1080x1920, 810x1440, 540x960 or 360x640: all 9:16) into 270x480 tiles (9:16), so a frame is scaled, never stretched; the `scale` filter is the one `lookdev-story.ts` had at `42e1ce8` (line 55). `dfce8ea` states in `StorySheetLayout` that a tile has the frames' aspect ratio | [r4983109880](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#discussion_r4983109880) | yes |
| P15-8 | `scripts/lib/verify-steps.mjs`:513, `testStepStatus` | A timeout re-run that an outside signal ends after it wrote a report with no failure is reported as "failed again" (and a first run so ended as a fail) | STILL_OPEN | fixed in `96ce3ae` (a run that exits 129, 130 or 143 with a report that shows no failure is blocked, first run and re-run). `tests/verify.test.ts` "a re-run that an outside signal ended (exit 129, 130 or 143, no JSON report) is blocked, never "failed again"" gains both cases for the three signals; with the `verify-steps.mjs` of `87b7248` it fails (`expected { status: 'fail', … } to deeply equal { status: 'blocked', … }`). Correction: the clean-report cases moved to their own test, `tests/verify.test.ts` "a run or re-run that an outside signal ended after a report with no failure (exit 129, 130 or 143) is blocked, never a fail", in the change after `dfec797` | [r4983109894](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#discussion_r4983109894) | yes |
| P15-9 | `scripts/lib/verify-run.mjs`:121, `run` | A command that exits 0 within its limit is reported as timed out when a background process of its own group keeps the output open | FALSE_POSITIVE; DUPLICATE of P15-1 | The claim of P15-1, on the next line; `run` is unchanged in that respect, and the pin of P15-1 passes at `dfce8ea`. See "Recurring claims" | [r4983109634](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#discussion_r4983109634) | yes |
| P15-10 | `scripts/lib/verify-run.mjs`:116, `afterExit` | After a command exits, `run` stops reading up to two seconds after the last process of its group is gone, not the one second it states | STILL_OPEN | fixed in `96ce3ae` (the group is looked at every 100 ms, `GROUP_POLL_MS`, before the one-second grace starts). Test `tests/verify.test.ts` "stops reading about OUTPUT_GRACE_MS after the last process of the group is gone, not a whole poll later" (the group simulated through `process.kill(-pgid, 0)`, so the system's reaping of orphans does not time it): with the `verify-run.mjs` of `87b7248` the call returned 1932 ms after the group was gone (expected under 1500). Correction: that test timed the group from before the command started, so on a loaded machine the old code could pass it; in the change after `dfec797` the simulated group lives 1.5 s from `run`'s first look, and the old code then returns 1506 ms after it (expected under 1400), the fixed one about 1 s | [r4983109906](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#discussion_r4983109906) | yes |
| P15-11 | `tests/appearance.test.ts`:292 | The span-count test bounds a 50 000-line parse by wall-clock time, so it can fail on a slow machine | STILL_OPEN | fixed in `dfce8ea`: the clock is gone; one range of 100 million vertices separates the two counts (a JavaScript `Set` of every vertex throws at 2^24 entries, `RangeError: Set maximum size exceeded`, while merging spans counts it at once); test `tests/appearance.test.ts` "counts the vertices of overlapping spans without a value per vertex, so huge or many full-mesh ranges stay cheap" | [r4983109914](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#discussion_r4983109914) | yes |

### Review 3 of `a8e926d`

Reviewed SHA `a8e926d386cac90f8a9fecd94390edd79f233919`. Graphify reported 3 findings (3 bugs). P15-4 is a defect that
`abe5aa0`, the fix of P15-2, brought in; its fix is in `8a5b941`. The fix of P15-5 is in `b4f65dc`.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 3 (3 P2 bugs); re-checked unknown; not re-checked 1; re-raised none; source check run 155413236924.

Severity: P15-4 P2, P15-5 P2, P15-6 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P15-4 | `src/engines/character/system/asset-import.ts`:124, `validateMhclo` | A `delete_verts` list of many overlapping full-mesh ranges makes validation take a very long time, because every listed vertex is put in a set | STILL_OPEN | fixed in `8a5b941` (the count merges the listed spans, `distinctInSpans`); the set came in with `abe5aa0`. Probe: 50 000 lines of `0 - 18999` took 11 405 ms with the module of `d1b0f9a` and 50 ms with the fix, both counting 19 000. Test `tests/appearance.test.ts` "counts the vertices of overlapping spans without a value per vertex, so many full-mesh ranges stay cheap" (span edge cases, and that file under 3 s); the file passes, 25 of 25. Correction: `dfce8ea` renamed the test when it replaced the 3 s bound by a count with no clock; its title is now `tests/appearance.test.ts` "counts the vertices of overlapping spans without a value per vertex, so huge or many full-mesh ranges stay cheap" | [comment 7852475797](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#issuecomment-7852475797) | n/a |
| P15-5 | `tests/drawtext-labels.test.ts`:151 (the lookdev-story check) | The test that lookdev-story draws its labels from label files only searches the CLI's source, so it passes with that path in dead code | STILL_OPEN | fixed in `b4f65dc` (the sheet is built by `writeStorySheet` in `src/cli/lookdev-story-sheet.ts`, which `lookdev-story.ts` calls). Test `tests/drawtext-labels.test.ts` "writes the lookdev-story sheet with each label read from its own file, and no text option" runs it with real FFmpeg and reads its debug log: no `text` option, and each `textfile` holds exactly its label; with the graph changed to a `text=` drawtext it fails (`expected [ 'S0', 'S1' ] to deeply equal []`); the file passes, 16 of 16 | [comment 7852475797](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#issuecomment-7852475797) | n/a |
| P15-6 | `tests/appearance-delete-verts.test.ts`:57, `read_with` | The test's fittings are written with a literal backslash-n, so the `delete_verts` header is never read as its own line | FALSE_POSITIVE | The line is inside the Python script the test keeps in a JavaScript template literal: `\\n` there is `\n` in the Python source, a newline. The test needs the header parsed (it expects `reads.helpers` to be `{ count: 181, max: 19157 }`), and it passes at `d1b0f9a`, 4 of 4, the Blender case included | [comment 7852475797](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#issuecomment-7852475797) | n/a |

### Review 2 of `2c4e2de`

Reviewed SHA `2c4e2de139c3a177ae9a4d804893303858c7b4a6`. Graphify reported 1 finding (1 bug); its fix is in `a1e44ba`.
The adversarial reviewer of package FU-2 had noted the same wording as pre-existing and outside the package's brief.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 1 (1 P2 bug); re-checked unknown; not re-checked 2; re-raised none; source check run 155403084542.

Severity: P15-3 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P15-3 | `scripts/lib/verify-steps.mjs`:511, `testStepStatus` (Graphify cites the test that pinned the wording, `tests/verify.test.ts`:1670) | A timeout re-run that exits without writing its JSON report, and that no signal ended, is reported as "failed again" although it gave no result | STILL_OPEN | fixed in `a1e44ba` (the reason now says the re-run wrote no JSON report, with its exit code; the status stays a fail, as for a first run with no report). Test `tests/verify.test.ts` "a re-run that an outside signal ended (exit 129, 130 or 143, no JSON report) is blocked, never "failed again"" checks the whole result for exits 0, 1 and 137: with the `verify-steps.mjs` of `2c4e2de` it fails (the reasons differ), at `a1e44ba` the file passes (82 of 82) | [comment 7851635581](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#issuecomment-7851635581) | n/a |

### Review 1 of `33b17ff`

Reviewed SHA `33b17ffaddae5b117c84b0e7e5868fa64e1bc8bf`. Graphify reported 2 findings (2 bugs). P15-1 repeats the claim
of R16-4 of pull request 7 from the other side (with a limit); the fix of P15-2 is in `abe5aa0`. Graphify's formal
verification of the same commit found `read_delete_verts` (`appearance_gen.py`) distinguished, with a witness it marked
unconfirmed (path `0`, `max_index` an empty string): run without Blender, the functions of `42e1ce8` and `2c4e2de` both
raise `FileNotFoundError` on it, and they differ only on a reversed range read without a bound (`TypeError` before,
`RuntimeError` after), the intended change of this pull request; not a finding.

Coverage: status completed; scope whole; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 2 (2 P2 bugs); re-checked unknown; not re-checked unknown; re-raised none; source check run 155394659956, scope from its footer (first review).

Severity: P15-1 P2, P15-2 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P15-1 | `scripts/lib/verify-run.mjs`:116, `run` | A command that exits 0 within its limit is reported as timed out when a background process of its own group keeps the output open until the limit | FALSE_POSITIVE | Intended and documented: the doc comment of `run` (lines 48-50 at `33b17ff`) says that while the output is open it waits for a process of its own group, "with one until the limit ends it"; such a process is part of the command, so a run whose work went past the limit is reported `timedOut`, with the shell's own exit code. Pinned by `tests/verify.test.ts` "a command that exits while a process of its own group holds the output waits for that process, and the limit ends it", whose second half expects `timedOut: true` and `code: 0`; `scripts/lib/verify-run.mjs` is unchanged by `abe5aa0`. See "Recurring claims" | [comment 7851288576](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#issuecomment-7851288576) | n/a |
| P15-2 | `src/engines/character/system/asset-import.ts`:154, `validateMhclo` (Graphify names it `validateAssetImport`) | The `delete_verts` info message counts a repeated or overlapping index or range again, so it can name more vertices than the file lists, more even than the base mesh has | STILL_OPEN | fixed in `abe5aa0` (the indices are collected in a set, as `read_delete_verts` in `appearance_gen.py` does); the counting predates this pull request, which only reworded the message. Test `tests/appearance.test.ts` "counts each vertex delete_verts lists once, however often an index or a range repeats or overlaps": with the `asset-import.ts` of `2c4e2de` it fails (`expected 224 to be 100`), at `abe5aa0` the file passes (24 of 24) | [comment 7851288576](https://github.com/franekhenclewski-eng/future-archive-engine/pull/15#issuecomment-7851288576) | n/a |

## Pull request 14

Dependabot's update of `@types/node` from 22.20.7 to 26.6.12, open and not merged. Its CI fails at the dependency gate
(`static-and-unit` jobs 155361695519 and 155393528030; at `2ae3a84`, after Dependabot rebased it on `b4047b0` on
2026-12-20, jobs 156099553141 and 156099569175). The update is declined in the pull request that adds these rows: the
runtime is Node 22 (`engines` `>=22.12`, CI `node-version: 22`), and the Node 26 types admit APIs that Node 22 lacks.
The findings stay open until the owner decides on the update.

### Review 2 of `2ae3a84`

Reviewed SHA `2ae3a849ee82eb4ebaecbc793c9326d86733c79a`, the head after Dependabot rebased the pull request on `b4047b0`
on 2026-12-20: the update is unchanged (`@types/node` 26.6.12 in the lock), and the diff from `1490009` adds only the
changes of `main`. Inline review 6428773540; check run 156107826888 (3/5, "review before merging", high impact).
Graphify reported 2 findings: the runtime mismatch (P14-2), and the stale inventory again, a DUPLICATE of P14-1 recorded
in that row (thread r4991754348, our reply 4991843493).

Coverage: status completed; scope whole; changed 1; inspected 1; not inspected 0; non-source unknown; complete yes; findings 2 (2 P2 bugs); re-checked 1; not re-checked unknown; re-raised P14-1; source check run 156107826888, summary review 6416006672, ledger prose (re-raised).

Severity: P14-2 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P14-2 | `package.json`:37, `@types/node` 26.6.12 | The Node 26 types let the typecheck accept APIs that only Node 24 or later has, while the runtime is Node 22 (`engines` `>=22.12`), so such a call compiles and fails when it runs | STILL_OPEN State: ACCEPTED_RISK at `89f88db` (the update is not taken: `docs/engine-evaluation/PART6_DECISIONS.md`, "Dependency updates of pull requests 11 to 14") | At `2ae3a84` the lock has `@types/node` 26.6.12, and `package.json` keeps `engines.node` at `>=22.12` (CI `node-version: 22`). Those types (installed in a scratch directory on 2026-12-20) declare `URLPattern` as a global (`web-globals/url.d.ts`), while `typeof URLPattern` is `undefined` on Node 22.23.5. The probe recorded under P14-1 (`new URLPattern(...)` compiles with 26.6.12 and throws `ReferenceError: URLPattern is not defined` on Node 22, and does not compile with the 22 types: TS2304) shows the defect. Not fixed: the update is declined. This is the runtime mismatch that review 1 did not report. Later, at `89f88db`: pull request 14 was closed without merging on 2026-12-22, and `main` keeps `@types/node` 22, so the defect is only in the closed head; the thread r4991754344 is answered and resolved (2026-12-22) | [r4991754344](https://github.com/franekhenclewski-eng/future-archive-engine/pull/14#discussion_r4991754344) | yes |

### Review 1 of `1490009`

Reviewed SHA `149000979a06001f694e828b1ddecca43b36f3da`. Summary review 6416006672 and inline review 6416021513; check
run 155360691193 (3/5, "review before merging"); its formal verification did not run. Graphify reported 1 finding
(1 P2 bug). It did not report the runtime mismatch.

Coverage: status completed; scope whole; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 1 (1 P2 bug); re-checked unknown; not re-checked unknown; re-raised none; source check run 155360691193, scope from its footer (first review).

Severity: P14-1 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P14-1 | `package.json`:37 (the `@types/node` row of the generated part of `docs/DEPENDENCIES.md`) | The update leaves the generated inventory at the old `@types/node` version, so the dependency gate fails in CI before `npm ci` | STILL_OPEN State: ACCEPTED_RISK at `89f88db` (the update is not taken: `docs/engine-evaluation/PART6_DECISIONS.md`, "Dependency updates of pull requests 11 to 14") | At `1490009` both `static-and-unit` jobs (155361695519, 155393528030) stop at `node scripts/deps-report.mjs --check` with "docs/DEPENDENCIES.md is out of date" (job logs read on 2026-12-18), so CI never reached the typecheck or the tests. Not fixed: the update is declined. With 26.6.12 the repository typechecks, but a probe that calls `new URLPattern(...)` compiles with those types and throws `ReferenceError: URLPattern is not defined` on Node 22; with the 22 types it does not compile (TS2304). See "Recurring claims". Raised again in review 2 at `2ae3a84` (thread r4991754348, our reply 4991843493): both `static-and-unit` jobs (156099553141, 156099569175) stop at the same check (job logs read on 2026-12-20), and the same command run on a checkout of `2ae3a84` exits 1 with the same message. Later, at `89f88db`: pull request 14 was closed without merging on 2026-12-22, and `main` keeps `@types/node` 22, so the defect is only in the closed head; the threads r4981653241 and r4991754348 are answered and resolved (2026-12-22) | [r4981653241](https://github.com/franekhenclewski-eng/future-archive-engine/pull/14#discussion_r4981653241), [r4991754348](https://github.com/franekhenclewski-eng/future-archive-engine/pull/14#discussion_r4991754348) | yes |

## Pull request 13

Dependabot's update of `opentype.js` from 1.3.4 to 2.0.2, open and not merged. Its CI fails at the dependency gate
(`static-and-unit` jobs 155360606346 and 155360662299; at `7111574`, after Dependabot rebased it on `b4047b0` on
2026-12-20, jobs 156099534542 and 156099548297). The update is declined in the pull request that adds these rows:
opentype.js 2 breaks font loading and changes caption layout here. The finding stays open until the owner decides on the
update.

### Review 2 of `7111574`

Reviewed SHA `7111574d422e76ce46ac5ab9ba07b3697a33314d`, the head after Dependabot rebased the pull request on `b4047b0`
on 2026-12-20: the update is unchanged (`opentype.js` 2.0.2 in the lock), and the diff from `3b72502` adds only the
changes of `main`. Inline review 6428774546; check run 156107821913 (2/5, "fix before merging", high impact). Graphify
reported 2 findings: the font loading failure (P13-2), and the stale inventory again, a DUPLICATE of P13-1 recorded in
that row (thread r4991755203, our reply 4991843364).

Coverage: status completed; scope whole; changed 1; inspected 1; not inspected 0; non-source unknown; complete yes; findings 2 (1 P1, 1 P2 bugs); re-checked 1; not re-checked unknown; re-raised P13-1; source check run 156107821913, summary review 6416009955, ledger prose (re-raised).

Severity: P13-2 P1.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P13-2 | `package.json`:32, `opentype.loadSync` (`src/engines/editing/text.ts`:15, `loadFont`) | With opentype.js 2, `loadSync` returns `undefined`, so the first font load of caption generation reads the names of `undefined` and throws, and subtitle generation fails | STILL_OPEN State: ACCEPTED_RISK at `89f88db` (the update is not taken: `docs/engine-evaluation/PART6_DECISIONS.md`, "Dependency updates of pull requests 11 to 14") | At `7111574` the lock has `opentype.js` 2.0.2, and `src/engines/editing/text.ts` is the same as at `3b72502` (`loadFont` calls `opentype.loadSync`). With 2.0.2 (installed in a scratch directory on 2026-12-20), `loadSync` prints "DEPRECATED! migrate to: opentype.parse(...)" and returns `undefined` for a font of `assets/fonts`. The run recorded under P13-1 (with 2.0.2, 7 tests fail: 6 in `tests/editing.test.ts`, 1 in `tests/narration-qc.test.ts`) shows the failure. Not fixed: the update is declined. This is the font loading failure that review 1 did not report. Later, at `89f88db`: pull request 13 was closed without merging on 2026-12-22, and `main` keeps `opentype.js` 1.3.4, so the defect is only in the closed head; the thread r4991755200 is answered and resolved (2026-12-22) | [r4991755200](https://github.com/franekhenclewski-eng/future-archive-engine/pull/13#discussion_r4991755200) | yes |

### Review 1 of `3b72502`

Reviewed SHA `3b725026f1e55d92ad3e536ee00a92ad74b47a7f`. Summary review 6416009955 and inline review 6416016239; check
run 155360632112 (4/5, "review before merging"); its formal verification did not run. Graphify reported 1 finding
(1 P2 bug). It did not report the font loading failure.

Coverage: status completed; scope whole; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 1 (1 P2 bug); re-checked unknown; not re-checked unknown; re-raised none; source check run 155360632112, scope from its footer (first review).

Severity: P13-1 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P13-1 | `package.json`:32 (the `opentype.js` row of the generated part of `docs/DEPENDENCIES.md`) | The update leaves the generated inventory at the old `opentype.js` version, so the dependency gate fails in CI before `npm ci` | STILL_OPEN State: ACCEPTED_RISK at `89f88db` (the update is not taken: `docs/engine-evaluation/PART6_DECISIONS.md`, "Dependency updates of pull requests 11 to 14") | At `3b72502` both `static-and-unit` jobs (155360606346, 155360662299) stop at `node scripts/deps-report.mjs --check` with "docs/DEPENDENCIES.md is out of date" (job logs read on 2026-12-18), so CI never reached the tests. Not fixed: the update is declined. With 2.0.2 installed, `loadSync` returns undefined and 7 tests fail (6 in `tests/editing.test.ts`, 1 in `tests/narration-qc.test.ts`) while the typecheck passes; font names moved under `names.windows`; the new kerning narrows Inter text by up to 3.3 %. See "Recurring claims". Raised again in review 2 at `7111574` (thread r4991755203, our reply 4991843364): both `static-and-unit` jobs (156099534542, 156099548297) stop at the same check (job logs read on 2026-12-20), and the same command run on a checkout of `7111574` exits 1 with the same message. Later, at `89f88db`: pull request 13 was closed without merging on 2026-12-22, and `main` keeps `opentype.js` 1.3.4, so the defect is only in the closed head; the threads r4981648972 and r4991755203 are answered and resolved (2026-12-22) | [r4981648972](https://github.com/franekhenclewski-eng/future-archive-engine/pull/13#discussion_r4981648972), [r4991755203](https://github.com/franekhenclewski-eng/future-archive-engine/pull/13#discussion_r4991755203) | yes |

## Pull request 12

Dependabot's update of `typescript` from 5.9.3 to 7.0.2, open and not merged. Its CI fails at the dependency gate
(`static-and-unit` jobs 155360551232 and 155360599677; at `5fabd7e`, after Dependabot rebased it on `b4047b0` on
2026-12-20, jobs 156099535901 and 156099551161). The update is declined in the pull request that adds these rows:
TypeScript 7.0.2 fails the typecheck. The findings stay open until the owner decides on the update.

### Review 2 of `5fabd7e`

Reviewed SHA `5fabd7e591a6a79a9ee6205b06e9f2587b135238`, the head after Dependabot rebased the pull request on `b4047b0`
on 2026-12-20: the update is unchanged (`typescript` 7.0.2 in the lock), and the diff from `332ef59` adds only the
changes of `main`. Inline review 6428775659; check run 156107827315 (3/5, "review before merging", high impact).
Graphify reported 2 findings: the typecheck failure (P12-2), and the stale inventory again, a DUPLICATE of P12-1
recorded in that row (thread r4991756126, our reply 4991843261).

Coverage: status completed; scope whole; changed 1; inspected 1; not inspected 0; non-source unknown; complete yes; findings 2 (2 P2 bugs); re-checked 1; not re-checked unknown; re-raised P12-1; source check run 156107827315, summary review 6416002697, ledger prose (re-raised).

Severity: P12-2 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P12-2 | `package.json`:43, `typescript` 7.0.2 (`src/engines/deformation/correctives/contact4.ts`:641) | With TypeScript 7.0.2 the typecheck fails: TS7022 in `contact4.ts`, so `npm run typecheck` exits with an error | STILL_OPEN State: ACCEPTED_RISK at `89f88db` (the update is not taken: `docs/engine-evaluation/PART6_DECISIONS.md`, "Dependency updates of pull requests 11 to 14") | At `5fabd7e` the lock has `typescript` 7.0.2, and `contact4.ts` is the same as at `332ef59`. `tsc --noEmit -p tsconfig.json` with 7.0.2 (installed in a scratch directory and run on the tree of `5fabd7e` on 2026-12-20) exits 1: `contact4.ts`(641,22): TS7022, `q` implicitly has type `any`. CI never reaches the typecheck, because the dependency gate fails first (P12-1). Not fixed: the update is declined. This is the typecheck failure that review 1 did not report. Later, at `89f88db`: pull request 12 was closed without merging on 2026-12-22, and `main` keeps `typescript` 5.9.3, so the defect is only in the closed head; the thread r4991756124 is answered and resolved (2026-12-22) | [r4991756124](https://github.com/franekhenclewski-eng/future-archive-engine/pull/12#discussion_r4991756124) | yes |

### Review 1 of `332ef59`

Reviewed SHA `332ef59655c3f2b8323cda60d6e8c878a0e6d325`. Summary review 6416002697 and inline review 6416013328; check
run 155360567866 (3/5, "review before merging"); its formal verification did not run. Graphify reported 1 finding
(1 P2 bug). It did not report the typecheck failure.

Coverage: status completed; scope whole; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 1 (1 P2 bug); re-checked unknown; not re-checked unknown; re-raised none; source check run 155360567866, scope from its footer (first review).

Severity: P12-1 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P12-1 | `package.json`:43 (the `typescript` row of the generated part of `docs/DEPENDENCIES.md`) | The update leaves the generated inventory at the old `typescript` version, so the dependency gate fails in CI before `npm ci` | STILL_OPEN State: ACCEPTED_RISK at `89f88db` (the update is not taken: `docs/engine-evaluation/PART6_DECISIONS.md`, "Dependency updates of pull requests 11 to 14") | At `332ef59` both `static-and-unit` jobs (155360551232, 155360599677) stop at `node scripts/deps-report.mjs --check` with "docs/DEPENDENCIES.md is out of date" (job logs read on 2026-12-18), so CI never reached the typecheck. Not fixed: the update is declined. `tsc --noEmit -p tsconfig.json` with 7.0.2 fails (`contact4.ts`(641,22): TS7022, `q` implicitly has type `any`); 7.1.2 typechecks the same tree (the full check was not run with it). See "Recurring claims". Raised again in review 2 at `5fabd7e` (thread r4991756126, our reply 4991843261): both `static-and-unit` jobs (156099535901, 156099551161) stop at the same check (job logs read on 2026-12-20), and the same command run on a checkout of `5fabd7e` exits 1 with the same message. Later, at `89f88db`: pull request 12 was closed without merging on 2026-12-22, and `main` keeps `typescript` 5.9.3, so the defect is only in the closed head; the threads r4981646447 and r4991756126 are answered and resolved (2026-12-22) | [r4981646447](https://github.com/franekhenclewski-eng/future-archive-engine/pull/12#discussion_r4981646447), [r4991756126](https://github.com/franekhenclewski-eng/future-archive-engine/pull/12#discussion_r4991756126) | yes |

## Pull request 11

Dependabot's group update of playwright (1.63.0 to 1.66.0), prettier (3.10.2 to 3.10.3), tsx (4.23.15 to 4.23.16) and
vite (8.4.1 to 8.4.4), not merged: closed on 2026-12-20 as superseded by pull request 16 (comment 7881605528). Its CI
failed at the dependency gate (`static-and-unit` jobs 155360445677 and 155361717682). The pull request that adds these
rows takes prettier, tsx and vite: Dependabot's commit as `66283f2`, `204af68` keeping playwright at 1.63.0, and
`f13564f` regenerating `docs/DEPENDENCIES.md`. Playwright 1.66 waits for the owner's decision.

### Review of `bb34f81`

Reviewed SHA `bb34f81d5c5e4b6e4c9556adae2fd55f7d07712d`. Summary review 6416001494 and inline review 6416020702; check
run 155360462307 (3/5, "review before merging"); its formal verification did not run. Graphify reported 2 findings
(2 P2 bugs).

Coverage: status completed; scope whole; changed 1; inspected 1; not inspected 0; non-source unknown; complete yes; findings 2 (2 P2 bugs); re-checked unknown; not re-checked unknown; re-raised none; source check run 155360462307, summary review 6416001494, scope from its footer (first review).

Severity: P11-1 P2, P11-2 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| P11-1 | `package.json`:40, `chromium.launch` (playwright 1.66.0) | Playwright 1.66 looks for a Chromium build that cloud sessions do not have, so a render there fails when it launches the browser | STILL_OPEN State: ACCEPTED_RISK at `89f88db` (the update is not taken: `docs/engine-evaluation/PART6_DECISIONS.md`, "Dependency updates of pull requests 11 to 14") | At `bb34f81` playwright-core 1.66.0 expects Chromium revision 1259 (160.0.8195.19, its `browsers.json`), while cloud sessions provide revision 1243 in `/opt/pw-browsers` with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` (both read on 2026-12-18). With 1.66 installed, `chromium.launch()` fails ("Executable doesn't exist" for `chromium_headless_shell-1259`) and `tests/runtime-session.test.ts` skips its real-Chromium case (4 passed and 1 skipped, against 5 passed with 1.63), so the check stays green. `scripts/setup.sh` does install a missing build, as Graphify's evidence notes: `npx playwright install chromium` ignores `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD`, and with 1.66.0 in a cloud session on 2026-12-18 it downloaded revision 1259 in 15 s (about 720 MB on disk), after which `chromium.launch()` succeeded; the defect holds for a session that runs `npm ci` without the script. CI installs its own Chromium and is not affected. Not taken: `204af68` keeps playwright at 1.63.0, so the defect does not reach `main`; keeping the pin, or taking 1.66 with that download in every fresh session and a render comparison (Chromium 153 to 160, or 161 with 1.66.1), is the owner's decision. Later, at `89f88db`: pull request 11 was closed without merging on 2026-12-20, and `main` keeps `playwright` 1.63.0, so the defect is only in the closed head; the thread r4981652623 is answered and resolved (2026-12-22) | [r4981652623](https://github.com/franekhenclewski-eng/future-archive-engine/pull/11#discussion_r4981652623) | yes |
| P11-2 | `package.json`:40 (the generated part of `docs/DEPENDENCIES.md`) | The update leaves the generated inventory at the old versions, so the dependency gate fails in CI before `npm ci` | STILL_OPEN | At `bb34f81` both `static-and-unit` jobs (155360445677, 155361717682) stop at `node scripts/deps-report.mjs --check` with "docs/DEPENDENCIES.md is out of date" (job logs read on 2026-12-18), while the lock rules pass there (`--check-lock`, 184 entries). Fixed in `f13564f` (`node scripts/deps-report.mjs --write` after prettier 3.10.3, tsx 4.23.16 and vite 8.4.4, with playwright at 1.63.0): the full gate passes with it (184 entries, inventory up to date). The gate's test `tests/deps-report.test.ts` "--check-lock is the check without the document: a stale docs/DEPENDENCIES.md fails --check and passes --check-lock" pins the failure. See "Recurring claims". Later, at `b4047b0`: our replies 4984651448 (the classification) and 4991657169 (the fix is on `main` in the merge `b4047b0` of pull request 16) are in the thread, and the thread is resolved (2026-12-20) | [r4981652630](https://github.com/franekhenclewski-eng/future-archive-engine/pull/11#discussion_r4981652630) | yes |

## Pull request 10

Dependabot's update of the three action pins in `.github/workflows/ci.yml` (actions/checkout 4.4.0 to 7.0.1,
actions/setup-node 4.4.0 to 7.2.0, actions/upload-artifact 4.6.2 to 7.0.2), head `f2cdd18`, not merged: closed on
2026-12-20 as superseded by pull request 16 (comment 7881605833); its CI passed. Graphify's summary review 6415986893
of `f2cdd18` (check run 155360184254: 5/5, "looks safe to merge", low impact) reported no finding. Its code graph was
out of date (last indexed `d3a7b7e`, 41 commits behind the base), and its formal verification did not run. It did not
report that the pull request leaves the nine version comments at the v4 releases (`# v4 (v4.4.0)` on a v7 pin):
Dependabot rewrites a comment only when it ends with the old version, so it never updates that form. The pull request
that adds these rows takes the same three pins with exact-release comments (`# v7.0.1`, `# v7.2.0`, `# v7.0.2`), and
`tests/ci-workflow.test.ts` now requires that form. No findings.

## Pull request 9

Graphify skipped its review of `2ea892d` (static checks clean) and did not review `894a9b9`, because the pull request was merged first. No findings.

## Pull request 8

Graphify's review of `45135fd` did not finish, and it did not review `78978e4`, because the pull request was merged first. No findings.

## Pull request 7

Graphify's summary review 6347049798 is rewritten for each new commit; most review rounds below also have an inline review. Our replies that classify the summary findings are the pull request comments [7815674786](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7815674786) (review 1), [7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) (review 4), [7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) (reviews 6 and 8 to 11), [7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) (reviews 2 and 3, and the PR #1 and PR #6 summary findings), [7840125885](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7840125885) (review 12), [7841998895](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7841998895) (review 13), [7848082508](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7848082508) (review 14), [7849046658](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7849046658) (review 15) and [7849569730](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7849569730) (review 16). A review of `87ec73a`, between reviews 1 and 2, did not finish. The replies to review 14 (6411476995, of `46cbd1e`) were posted on 2026-12-18: one in each of its seven inline threads, which are resolved, and comment 7848082508 for its summary findings. So were those to review 15 (6415102559, of `59c1b09`): reply 4981330050 in the inline thread of R15-1, which is resolved, and comment 7849046658 for its three findings; and those to review 16 (6415711516, of `162e088`): one in each of its four inline threads, which are resolved, and comment 7849569730 for its six findings, two of them summary only. The pull request was merged at `162e088` (merge commit `42e1ce8`), so the rows of review 16 came in the next pull request.

### Review 16 of `162e088`

Reviewed SHA `162e088791f2dcaa41b6fcc0ede5021bc9d1d2cd`. Inline review 6415711516; summary review 6347049798. Graphify reported 6 findings (6 bugs): 4 inline and 2 in the summary only (R16-5 and R16-6). The review stopped early: 93 of 171 changed files were not inspected, and 3 earlier findings were marked as not re-checked. Graphify's formal verification of the same commit again found `seated_legs` (`src/engines/cycles/blender/acting.py`) distinguished, with the witness of review 15 (a seat height of -1 m); the file is unchanged since `59c1b09`, so it is again the fix of C-24 item 10 (`b38f829`), not a finding, and no reply to review 16 mentions it. Five findings repeat earlier claims: R16-1 that of G7-9, R16-2 that of G7-30 and R12-1, R16-3 that of R14-4 and R15-1, R16-5 that of C-21 and R16-6 that of C-19; R16-4 is a new claim, about behaviour that is intended. No finding is STILL_OPEN, so the round has no commit; each was checked again at `162e088`, and test titles of this review are quoted as they read there. The replies were posted on 2026-12-18: one in each of the four inline threads, which are resolved, and comment [7849569730](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7849569730) for all six findings, the only answer to R16-5 and R16-6. Pull request 7 was merged at `162e088` (merge commit `42e1ce8`), so these rows came in the next pull request.

Coverage: status unfinished; scope unknown; changed 171; inspected 78; not inspected 93; non-source unknown; complete no; findings 6 (6 P2 bugs); re-checked unknown; not re-checked 3; re-raised none; source check run 155345588141.

Severity: R16-1 P2, R16-2 P2, R16-3 P2, R16-4 P2, R16-5 P2, R16-6 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| R16-1 | `scripts/lib/verify-steps.mjs`:80, `STEPS` (F12) | The secret scan F12 is not required in the full tier, so a local pass is possible without it | FALSE_POSITIVE; DUPLICATE of G7-9 | Line 80 still gives F12 `tiers: { full: false }`: the two commits that touch the file in `46cbd1e..162e088`, `c27b4ee` and `97c7c53`, change only F6. Intended and documented (`docs/TESTING.md`, F12 row): F12 needs a gitleaks binary, so a checkout without one could never pass if it were required; CI's `secret-scan` job is required (it passed on 162e088); a leak that F12 finds fails the local verdict, required or not. The pin passes at 162e088: `tests/verify.test.ts` "the full tier requires the gates CI runs, and never requires a render, gitleaks, CI or Graphify"; see "Recurring claims" | [r4981399874](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4981399874) | yes |
| R16-2 | `scripts/lib/verify-steps.mjs`:362, `GATES` (`.py`) | Any `.py` file anywhere in the tree turns on the Blender skip gate, because `\.py$` is not anchored to the listed folders | FALSE_POSITIVE; DUPLICATE of G7-30 and R12-1 | The rule is unchanged since 46cbd1e (`c27b4ee` and `97c7c53` change only F6) and unanchored on purpose: `docs/TESTING.md` lists Python files among the Blender code. At 162e088, 28 of the 55 tracked `.py` files are outside `src/engines/cycles/` and `poc/`, and 26 of those import `bpy` (all but `scripts/physics-audit/run_py.py` and `src/engines/character/generation/blender/vertex_labels.py`); `tests/blender/anim_compat.py` and `tests/blender/face_corrections.py` are run in Blender by the gated tests `tests/cycles-blender5.test.ts` and `tests/face-corrections-blender.test.ts`, and of the whole pattern only `\.py$` matches them. An anchored rule would let a change to them pass with the Blender tests skipped; the wider one only asks for those tests on more changes. The pin passes at 162e088: `tests/verify.test.ts` "requires the Blender-gated tests when the branch changes Blender code"; see "Recurring claims" | [r4981399888](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4981399888) | yes |
| R16-3 | `scripts/lib/deps-checks.mjs`:627, `npmLockProblems` (`bundleDependencies`) | A lock entry with `bundleDependencies: true` makes the npm lock check stop with a misleading error and skip the remaining dependency | FALSE_POSITIVE; DUPLICATE of R14-4 and R15-1 | `scripts/lib/deps-checks.mjs` unchanged since 46cbd1e (no commit touches it in `46cbd1e..162e088`); at 162e088 the arborist of npm 10.9.9 (8.0.5) turns `true` into `["b"]` before `new Set` reads it, and `npmLockProblems` reports both per-edge findings, that of the other entry (`node_modules/z`) included, without the generic line (probe, not committed); the pin of `4a2de09` passes at 162e088: `tests/deps-report.test.ts` "a lock entry with bundleDependencies: true is read as npm reads it, every dependency bundled, and the other edges are still judged"; see "Recurring claims" | [r4981399903](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4981399903) | yes |
| R16-4 | `scripts/lib/verify-run.mjs`:113, `run` (`afterExit`) | With no time limit, `run` waits for ever when a background process of the command's own group keeps the output open | FALSE_POSITIVE | A new claim, about intended behaviour: a process of the command's own group is part of the command, and with no limit `run` waits for it, as Node's `close` event does and as `run` did before `af42a6d` for every command with no limit. The one-second grace that `af42a6d` (R14-2) added is for output held by a process that left the group, which no limit can end. The only caller outside the tests, `scripts/verify.mjs`:58, always passes a limit (`timeoutMin`, 10 minutes by default), which ends such a process. The pin of `af42a6d` passes at 162e088: `tests/verify.test.ts` "a command that exits while a process of its own group holds the output waits for that process, and the limit ends it", whose first half, with no limit, expects the output `started\nlate\n` after at least 1.9 s, which the one-second bound (`OUTPUT_GRACE_MS`) that the finding reads into lines 47-49 would cut; any fixed bound cuts what such a process writes after it. The doc comment of `run` (lines 47-49), which the finding read as promising a bound, is clarified in this pull request | [r4981399916](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4981399916) | yes |
| R16-5 | `src/pipeline/dir-lock.ts`:125, `fromAnotherBoot` | A live lock of another machine with the host name `vm` can be taken over as if its run had ended | FALSE_POSITIVE; DUPLICATE of C-21 (also of PR7-3, S11-1, R12-3 and R13-1) | `src/pipeline/dir-lock.ts` unchanged since 46cbd1e (no commit touches it in `46cbd1e..162e088`); its header (lines 7-14) tells hosts apart by host name, so machines that share a directory must have different ones, and the finding's own evidence says it holds only when two machines share a directory and both report `vm`. `tests/dir-lock-boot.test.ts` "counts an owner of this host name from another boot as ended, even with a live pid and start time" passes at 162e088. Raised in six earlier reviews; see "Recurring claims" | [comment 7849569730](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7849569730) | n/a |
| R16-6 | `src/pipeline/runner.ts`:204, `runLocked` (`--shot`) | With `--shot` and no stop after the render stage, the guard refuses the run only after the shots have rendered | FALSE_POSITIVE; DUPLICATE of C-19 (also of S11-2, PR7-1 and PR7-4) | C-19's fix `39cc84f` is an ancestor of 162e088 (`git merge-base --is-ancestor` succeeds), so at the reviewed commit the defect was already gone: not FIXED_LATER. Since that fix the validate stage refuses such a run before any other stage (`src/pipeline/stages/prepare.ts`:42 calls `assertShotSelectionStops`), so the guard at `runner.ts`:204 is a second check that no run reaches; `src/pipeline/runner.ts` and `src/pipeline/stages/prepare.ts` unchanged since 46cbd1e. `tests/pipeline-shot-selection.test.ts` passes at 162e088 (5 of 5): "is refused in the validate stage, before anything is rendered: %s" (3 cases: the render stage ran 0 times, and the run is recorded failed with only the validate stage) and "is refused by the options alone: a whole run, and a selection that stops by the render stage, are not" among them; see "Recurring claims" | [comment 7849569730](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7849569730) | n/a |

### Review 15 of `59c1b09`

Reviewed SHA `59c1b092217daf8182b721d7d378f7bf03066084`. Inline review 6415102559; summary review 6347049798. Graphify reported 3 findings (3 bugs). The review stopped early: 86 of 170 changed files were not inspected, and 10 earlier findings were marked as not re-checked. R15-1 and R15-3 repeat earlier claims; the fix of R15-2 is in `2fbd3d9`, and test titles of this review are quoted as they read at `2fbd3d9`. Graphify's formal verification of the same commit found `seated_legs` (`src/engines/cycles/blender/acting.py`) distinguished: for a seat far below the floor point (its witness: a seat height of -1 m, the knee more than a shin below the ankle) it raises a math domain error at the merge base `d3a7b7e` and gives finite angles and a too-low problem at `59c1b09`. That is the fix of C-24 item 10 (`b38f829`), not a finding. The replies were posted on 2026-12-18: reply 4981330050 in the inline thread of R15-1, which is resolved, and comment [7849046658](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7849046658) for all three findings. R15-1 is raised again as R16-3 of review 16.

Coverage: status unfinished; scope unknown; changed 170; inspected 84; not inspected 86; non-source unknown; complete no; findings 3 (3 P2 bugs); re-checked unknown; not re-checked 10; re-raised none; source check run 155321276374.

Severity: R15-1 P2, R15-2 P2, R15-3 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| R15-1 | `scripts/lib/deps-checks.mjs`:627, `npmLockProblems` (`bundleDependencies`) | A lock entry with `bundleDependencies: true` makes the npm lock check report that the gate needs an update for this npm, instead of its findings | FALSE_POSITIVE; DUPLICATE of R14-4 | `scripts/lib/deps-checks.mjs` unchanged since 46cbd1e (no commit touches it in `46cbd1e..59c1b09`); at 59c1b09 the arborist of npm 10.9.9 (8.0.5) turns `true` into `["b"]` before `new Set` reads it, and `npmLockProblems` reports both per-edge findings, without the generic line (probe); the pin of `4a2de09` passes at 59c1b09 (79 of 79 in the file): `tests/deps-report.test.ts` "a lock entry with bundleDependencies: true is read as npm reads it, every dependency bundled, and the other edges are still judged"; see "Recurring claims" | [r4980965068](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4980965068) | yes |
| R15-2 | `src/pipeline/shot-qc.ts`:57, `shotQcContext` | A shot that falls back from Cycles to Three.js is judged by shot QC as a Cycles render, so its isolated bright pixels are classed as path-tracing fireflies (an anomaly) instead of content | STILL_OPEN | fixed in `2fbd3d9` (production QC and the shot-qc CLI give shot QC the backend that drew each shot, from the run's shot state; a shot with no record is judged by its request, as before). It held beyond the finding's Cycles default: with the committed config, a shot whose `render.backend` is Cycles while Cycles is switched off falls back the same way (probe at 59c1b09). Only the class and explanation of a WARN that never blocks changed, so no production readiness did. Tests `tests/cycles.test.ts` "production shot QC judges a shot that fell back by the backend that drew it, not by the default it asked for" and "classes isolated bright pixels in a shot that fell back to Three.js as content, by the shot state of the run" (both fail with the `src/pipeline/shot-qc.ts` and `src/pipeline/stages/qc.ts` of 59c1b09) | [comment 7849046658](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7849046658) | n/a |
| R15-3 | `src/integrations/models/models.ts`:39, `ModelInfo` (Graphify's line; the type starts at line 41) | Model descriptors of the old shape, without `revision` and `pins`, no longer work with the exported model helpers | FALSE_POSITIVE; DUPLICATE of S11-5 and PR7-8 | The fields came in `40b6a7f` (SC-01) on purpose: they pin each model to a commit and each file to its size and SHA-256, which closed finding 13 of docs/security/PUBLIC_REPOSITORY_SECURITY.md. At 59c1b09 the package is private, with no `main`, `exports`, `bin` or `types`; `MODELS` and the `testModel` of `tests/models-pinning.test.ts` set both fields; `tsc --noEmit` exits 0. A probe with a descriptor of the old shape: `modelCached` gives false, `verifyModel` and `fetchModel` refuse it ("revision must be a 40-hex commit"), and no download is tried; `tests/models-pinning.test.ts` passes (27 of 27). No test of its own: a claim about types, which the typecheck covers; see "Recurring claims" | [comment 7849046658](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7849046658) | n/a |

### Review 14 of `46cbd1e`

Reviewed SHA `46cbd1e0a2f4a25faf7abea25eb1bf099144cef6`. Inline review 6411476995; summary review 6347049798. Graphify reported 10 findings (9 bugs and 1 cleanup) and marked 3 earlier findings as not re-checked. The fixes are in `c27b4ee` to `1ec0dc8`; test titles of this review are quoted as they read at `1ec0dc8`. The replies were posted on 2026-12-18: one in each of the seven inline threads, which are resolved, and comment [7848082508](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7848082508) for R14-8, R14-9 and C14.

Coverage: status unfinished; scope unknown; changed 163; inspected 72; not inspected 91; non-source unknown; complete no; findings 10 (8 P2, 1 P3 bugs, 1 cleanup suggestion); re-checked unknown; not re-checked 3; re-raised none; source check run 155173826779.

Severity: R14-1 P2, R14-4 P2, R14-2 P2, R14-8 unknown, R14-7 P2, R14-3 P2, R14-6 P2, R14-5 P2, R14-9 unknown, C14 cleanup.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| R14-1 | `scripts/lib/verify-steps.mjs`:483, `testStepStatus` | A vitest run ended by a signal (no exit code) whose report is clean or missing is reported as a fail, not blocked | STILL_OPEN | fixed in `c27b4ee` and `97c7c53` (the re-run; changelog `debb1d6`); latent in `npm run verify`, whose F6 blocks such a run before this function; tests `tests/verify.test.ts` "a run ended by a signal (no exit code) is blocked whatever its report says, never a fail" and "a re-run ended by a signal (no exit code) is blocked although no unfinished reason was given, never a fail" | [r4978184379](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4978184379) | yes |
| R14-4 | `scripts/lib/deps-checks.mjs`:627, `npmLockProblems` (`bundleDependencies`) | A lock entry with `bundleDependencies: true` makes the npm lock check fail with a generic error instead of its findings | FALSE_POSITIVE | npm's arborist turns `true` into the list of dependencies before `new Set` reads it (probe with npm 10.9.9 at 1ec0dc8: `["b"]`, both per-edge findings reported); pin added in `4a2de09`: `tests/deps-report.test.ts` "a lock entry with bundleDependencies: true is read as npm reads it, every dependency bundled, and the other edges are still judged" | [r4978184383](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4978184383) | yes |
| R14-2 | `scripts/lib/verify-run.mjs`:87, `run` | Without `timeoutMs`, `run` waits for ever for output held open by a process that left the command's group | STILL_OPEN | fixed in `af42a6d` (latent: verify always passes a limit, and with one a command that had exited was reported as timed out); test `tests/verify.test.ts` "a command that exits returns although a process that left its group keeps the output open, with or without a limit" | [r4978184389](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4978184389) | yes |
| R14-8 | `src/integrations/models/models.ts`:154, `pinProblem` | A cached model file that cannot be inspected makes `fetchModel` and `verifyModel` throw instead of replacing it | STILL_OPEN | fixed in `dd8197c` (a failed stat) and `1ec0dc8` (a failed read of the hash; docs `fac22ba`); tests `tests/models-pinning.test.ts` "replaces a cached file it cannot inspect (a link loop) with a verified download, and verifyModel reports it" and "replaces a cached file it cannot read with a verified download, and verifyModel reports it". The same failure as S11-4, in another function | [comment 7848082508](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7848082508) | n/a |
| R14-7 | `src/core/paths.ts`:197, `BEFORE` | Paths after a space are not redacted, so the home directory can reach committed error text | FALSE_POSITIVE; DUPLICATE of G7-13, G7-21, G7-25, G7-26, G7-31, G7-38 and G7-45 | `src/core/paths.ts` unchanged since 46cbd1e; at 1ec0dc8 the real function redacts a path after a space, and a copy with `\s` doubled does not (probe); see "Recurring claims" | [r4978184395](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4978184395) | yes |
| R14-3 | `src/core/paths.ts`:206, `AFTER` | Paths followed by a space are not redacted, so the directory name stays in committed error text | FALSE_POSITIVE; DUPLICATE of G7-13, G7-21, G7-25, G7-27, G7-32, G7-38, G7-46 and R14-7 | The same probe at 1ec0dc8 for a path before a space; see "Recurring claims" | [r4978184405](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4978184405) | yes |
| R14-6 | `src/core/paths.ts`:197, `BEFORE` / `AFTER` (colour codes) | Paths next to a colour code are not redacted, so local paths reach committed records when colours are on | FALSE_POSITIVE | `\x1b` has one backslash, which the RegExp reads as ESC; at 1ec0dc8 the real function redacts colour-coded paths, and copies with `\x1b` doubled do not (probe); pin added in `9235758`: `tests/local-paths.test.ts` "rewrites a directory next to a colour code (ESC): Playwright colours the lines of a call log". The `String.raw` misreading of "Recurring claims", first made about `\x1b` | [r4978184415](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4978184415) | yes |
| R14-5 | `src/core/atomic-write.ts`:70, `writeFileAtomic` (cleanup after a failure) | A write whose tag is taken by another write removes that write's temporary file, so its rename fails | STILL_OPEN | fixed in `621581e` (changelog `6864d00`; latent: today's callers draw a random tag for each write); test `tests/atomic-write.test.ts` "never removes another write's temporary file when the same tag is taken, so that write still lands" | [r4978184428](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4978184428) | yes |
| R14-9 | `src/pipeline/production.ts`:616, `recordRunEndSync` | The run-end journal is written without the record temp tag, so a temporary file left by a crash is never swept | FALSE_POSITIVE | The tag is not the cause: a tagged leftover stays too, because the sweep only runs for `production.json` and the catalogue (`production.ts`:557 and :563), never in a run directory (probe at 1ec0dc8); a crash leaves a temporary file beside every run-journal write by design; pins `tests/records-sync.test.ts` "falls back to interrupted.json while the lock stays held, and the next load applies it" and `tests/records.test.ts` "removes the temporary files of writers that ended, never those of a live one" | [comment 7848082508](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7848082508) | n/a |
| C14 | `src/pipeline/dir-lock.ts`:125, `fromAnotherBoot` / `staleDirLock` | The same-host check is repeated in `fromAnotherBoot` and `staleDirLock` (cleanup) | STILL_OPEN (cleanup; not applied) Later: FIXED_LATER in `0bd03ce` | It holds and changes no behaviour: on `staleDirLock`'s path the second check is always true. Each check is needed by another caller: without either one a test fails (`tests/dir-lock-boot.test.ts` "never counts an owner of this boot with a live pid as ended; one without a boot id is checked as before", `tests/dir-lock.test.ts` "does not take over a holder on another host or a fresh unreadable lock: it fails after the longest wait, naming the lock"); only calling `bootsDiffer` directly in `staleDirLock` keeps 34 of 34 (probe at 1ec0dc8) Later, at `31253a2`: fixed in `0bd03ce`: `staleDirLock` calls `bootsDiffer` directly, `dirLockOwnerEnded` asks `staleDirLock` first, and `fromAnotherBoot` is gone. A cleanup with no change of behaviour, so no test fails before it; `tests/dir-lock.test.ts` and `tests/dir-lock-boot.test.ts` pass unchanged (37 of 37 at `31253a2`) | [comment 7848082508](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7848082508) | n/a |

### Review 13 of `2ee1cb5`

Reviewed SHA `2ee1cb5a6087ddbde87b60640ce2fda7310a5c06`. Inline review 6410369008; summary review 6347049798. Graphify reported 3 findings.

Coverage: status unfinished; scope unknown; changed 163; inspected 74; not inspected 89; non-source unknown; complete no; findings 3 (3 P2 bugs); re-checked unknown; not re-checked 5; re-raised none; source check run 155129930228.

Severity: R13-2 P2, R13-3 P2, R13-1 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| R13-2 | `scripts/lib/verify-run.mjs`:153, `removeScratch` | One scratch directory that cannot be deleted stops the removal of the others at exit | STILL_OPEN | fixed in `d741267`; test `tests/verify.test.ts` "removeScratch() with no argument removes every other directory when one will not go, keeps that one listed, and throws its error" | [r4977326422](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4977326422) | yes |
| R13-3 | `scripts/lib/verify-run.mjs`:129, `scratchDir` | Another verify run in the same parent deletes a live run's scratch copy once it looks an hour old | STILL_OPEN | fixed in `5f4f028` (the trigger is a step of the wall clock); test `tests/verify.test.ts` "a run still going keeps its scratch copy however old its time stamp looks after a step of the wall clock; a reused pid does not" | [r4977326433](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4977326433) | yes |
| R13-1 | `src/pipeline/dir-lock.ts`:201, `staleDirLock` | A live run's lock can be taken by another machine with the same host name `vm` that shares the directory | FALSE_POSITIVE; DUPLICATE of R12-3, S11-1 and C-21 | The fourth report of the claim; see "Recurring claims" | [comment 7841998895](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7841998895) | n/a |

### Review 12 of `27d582f`

Reviewed SHA `27d582f87a96f5d936fdfcb43c5946b44909ae20`. Inline review 6409760351; summary review 6347049798. Graphify reported 5 findings.

Coverage: status unfinished; scope unknown; changed 163; inspected 67; not inspected 96; non-source unknown; complete no; findings 5 (5 P2 bugs); re-checked unknown; not re-checked 14; re-raised none; source check run 155105529732.

Severity: R12-1 P2, R12-4 P2, R12-2 P2, R12-3 P2, R12-5 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| R12-1 | `scripts/lib/verify-steps.mjs`:362, `GATES` (`.py`) | A `.py` file anywhere in the repository turns on the Blender skip gate | FALSE_POSITIVE; DUPLICATE of G7-30 | pin `tests/verify.test.ts` "requires the Blender-gated tests when the branch changes Blender code"; see "Recurring claims" | [r4976844606](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4976844606) | yes |
| R12-4 | `scripts/lib/deps-checks.mjs`:126, `ALIAS` / `registrySpec` | Valid npm aliases with a version or range are rejected by the lock and package.json checks | FALSE_POSITIVE | `ALIAS` is a plain template literal, so its class compiles to "any character" and aliases with a version pass both checks; existing tests in `tests/deps-report.test.ts` fail when that class is changed | [r4976844613](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4976844613) | yes |
| R12-2 | `src/pipeline/dir-lock.ts`:110, `bootsDiffer` (boot time fallback) | On a host without boot_id, a clock step of over 10 s lets a live lock be taken over | STILL_OPEN | fixed in `17b8d26`, `02bd6c9` and `2ee1cb5` (two time-based boot ids never differ); tests in `tests/dir-lock-boot.test.ts`, among them "never takes a live holder, run or record writer for one of another boot after the clock steps" | [comment 7840125885](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7840125885) | n/a |
| R12-3 | `src/pipeline/dir-lock.ts`:127, `fromAnotherBoot` | Two machines with the same host name can take over each other's live locks | FALSE_POSITIVE; DUPLICATE of S11-1 and C-21 | `src/pipeline/dir-lock.ts` unchanged since 81dd6bd, probe re-run at 27d582f; see "Recurring claims" | [comment 7840125885](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7840125885) | n/a |
| R12-5 | `src/pipeline/stages/render.ts`:180, `renderOne` (close in the retry handler) | A failing browser close ends the shot's retries and hides the original error | FALSE_POSITIVE; DUPLICATE of G7-17 | pin added in `5612eab`: `tests/runtime-session.test.ts` "resolves when the browser's close rejects (a browser that has crashed or is already closed)" | [comment 7840125885](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7840125885) | n/a |

### Review 11 of `81dd6bd`

Reviewed SHA `81dd6bdec652fc8ab5083b2efad8d5df9a688077`. Inline review 6408983352; summary review 6347049798. Graphify reported 14 findings. G7-43 to G7-48 are numbered in the order of their comment ids (the replies name them by line).

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 14 (9 P2, 2 P3, 1 unranked bugs, 2 cleanup suggestions); re-checked unknown; not re-checked 5; re-raised none; source check run 155074186251.

Severity: G7-43 P2, G7-44 P2, G7-45 P2, G7-46 P2, G7-47 P3, G7-48 unknown, S11-1 unknown, S11-2 unknown, S11-3 unknown, S11-4 unknown, S11-5 unknown, S11-6 cleanup, S11-7 cleanup, S11-8 unknown.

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
| S11-8 | not recorded | Not recorded: one P3 listed only on the Graphify review page (run 9e904417) | NEEDS_REPRODUCTION | Settles with the full list on the review page (sign-in) or a later review that names it with a file and line. Later, on 2026-12-18: still not recovered. The check run of `81dd6bd` gives counts only (9 P2, 2 P3 and 1 unranked bugs, 2 cleanups: 14), with no finding text; inline review 6408983352 holds only Graphify's marker; the summary review now describes `46cbd1e`; Graphify's review status for PR #7 gives only the head `46cbd1e`, and its recall finds no finding list (also asked about run 9e904417). The 5 findings of the review status of `81dd6bd` in the session records are rows here. | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |

### Review 10 of `d771c79`

Reviewed SHA `d771c79bfe4c0c05f0c0deddfb2e4b62df8cef3e`. Inline reviews 6408270706 and 6408271059; summary review 6347049798. Graphify reported 5 findings.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 5 (4 P2, 1 P3 bugs); re-checked 1; not re-checked 9; re-raised none; source check run 155046724055.

Severity: G7-40 P3, G7-41 P2, G7-42 P2, R10 unknown, PR7-8 unknown.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-40 | `src/cli/main.ts` (file-level comment), `stills --quality` | `stills --quality` with an unknown name passes undefined to the renderer instead of an error | STILL_OPEN | fixed in `81dd6bd`; test `tests/cli-commands.test.ts` "stills refuses an unknown --quality before it renders, naming the qualities" | [r4975750871](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975750871) | yes |
| G7-41 | `src/core/paths.ts`:26, `scratchProjectsDir` | The scratch projects tree is refused even when code pins the output directory, because only the environment is read | FALSE_POSITIVE | The refusal is the documented rule, which is about the environment, and no caller is refused; cited (not added): `tests/paths.test.ts` "refuses FAE_PROJECTS_DIR without FAE_OUTPUT_DIR" | [r4975751076](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975751076) | yes |
| G7-42 | `src/core/paths.ts`:119, `bindOutputOrigin` | Two first runs of different projects trees can both claim one output directory | FALSE_POSITIVE | The only caller binds it while holding the run lock, which lives in the same directory; a 500-iteration two-process probe in the reply; no test | [r4975751085](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975751085) | yes |
| R10 | `src/pipeline/runner.ts`:175, `runPipeline` | Cancelling during a render records the run as failed | STILL_OPEN (through the API only) Later: STILL_OPEN at `1ec0dc8` Later: FIXED_LATER in `e591ed3` | Reproduced at 81dd6bd and 8caa3a7 through the API (no command can cancel a run). Not fixed at HEAD: left to the run lifecycle package, which is not in this history. Listed under Open. Later, at `1ec0dc8`: reproduced at HEAD; the fix is on the Part VI branch `part6-integration`, not in this history. A probe test in a scratch copy of `1ec0dc8` (not committed; stand-ins for the browser, the shot render, the backend plan and the runtime build) aborts the caller's signal while S02 renders: the run is recorded "failed" ("cancelled by the user"), because the catch of `runLocked`, which `runPipeline` runs under the run lock (`runner.ts`:238-241), records every error but a `RunRecordError` (thrown again) as failed. No command passes a signal (`src/cli/commands/_run.ts`, `src/cli/commands/queue.ts`). On `part6-integration` at `a701019` the same probe records "interrupted": fixed there by `e591ed3`, with the review fixes of `2e5c6f9`; that branch's tests cancel.test.ts "stops the executor at its next frame once the run finds its cancel request, and records the run cancelled" and run-status.test.ts "never retries a stage once the run is aborted: the run ends interrupted after one attempt" (titles at `a701019`) pass there. Neither commit is an ancestor of `1ec0dc8`; the fix reaches `main` when `part6-integration` is merged. Later, at `59f5ab3`: fixed in `e591ed3`, with the review fixes of `2e5c6f9`, both ancestors of HEAD: this file's history is that of `part6-integration`, the branch of pull request 18, so a history that holds this note holds the fix. At `59f5ab3` the two tests this row names above pass, in `tests/cancel.test.ts` and `tests/run-status.test.ts` under the same titles, and so do their whole files (30 tests). The row is FIXED, not VERIFIED: no run of those tests before the fix is recorded (both files came with `e591ed3`). Correction: the head branch of pull request 18 is not `part6-integration`, which is merged into it; what holds is that `e591ed3` and `2e5c6f9` are ancestors of `87beec7` (`git merge-base --is-ancestor`, 2026-12-20). | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| PR7-8 | `src/integrations/models/models.ts`:41, `ModelInfo` | Existing callers of the model type must now give two new fields | not recorded (never triaged) Later: FALSE_POSITIVE at `1ec0dc8`; DUPLICATE of S11-5 | The claim of S11-5 (FALSE_POSITIVE), whose reply does not name this occurrence. Later, at `1ec0dc8`: `ModelInfo` (`models.ts`:41-54) is the same at `d771c79` and at HEAD (`revision` and `pins` came in `40b6a7f`). The package is private and exports nothing (no `main`, `exports` or `bin`); the only `ModelInfo` values, `MODELS` and the `testModel` of `tests/models-pinning.test.ts`, set both fields; `tsc --noEmit` exits 0 at `d771c79` and at HEAD. No test: a claim about types, which the typecheck covers. | summary only | n/a |

### Review 9 of `e3ae177`

Reviewed SHA `e3ae1775176c60131b0db6fbabd12e85c5c74c46`. Inline review 6407871938; summary review 6347049798. Graphify reported 10 findings.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 10 (5 P2, 4 P3 bugs, 1 cleanup suggestion); re-checked 1; not re-checked 10; re-raised none; source check run 155031103682.

Severity: G7-36 P2, G7-37 P2, G7-38 P2, G7-39 P2, R9 unknown, PR7-7 unknown.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-36 | `scripts/lib/verify-steps.mjs`:601, `redact` (before) | Paths after a space are not redacted from reports because the boundary pattern is malformed | FALSE_POSITIVE | The line has one backslash before `s`, which the RegExp reads as the whitespace class (bytes and a run in the reply); see "Recurring claims" | [r4975433122](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975433122) | yes |
| G7-37 | `src/cli/main.ts`:349, `retitle` | `retitle` says the spec changed and asks for a new script approval even when nothing changed | STILL_OPEN | fixed in `b727bb9` and `d771c79`; tests `tests/paths.test.ts` "retitle with the current title asks for no fresh approval; a new title does" and `tests/identity.test.ts` "retitle with nothing to change writes nothing" | [r4975433129](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975433129) | yes |
| G7-38 | `src/core/paths.ts`:179, `BEFORE` / `AFTER` | Paths after spaces or brackets in tool output may stay unredacted in committed records | DUPLICATE of G7-13, G7-21, G7-25, G7-26, G7-27, G7-31 and G7-32; FALSE_POSITIVE | See "Recurring claims" | [r4975433135](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975433135) | yes |
| G7-39 | `scripts/verify.mjs`:163, `readCi` | With two CI runs created in the same second, an older run can be reported | STILL_OPEN | fixed in `62bf100`; test `tests/verify.test.ts` "verify.mjs reads the newer of two ci.yml runs created in the same second, whatever order the API lists them in" | [r4975433143](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975433143) | yes |
| R9 | `src/pipeline/stages/render.ts`:72, `runShotWorkers` | An abort that comes after every shot has rendered still fails the stage and skips recording the results | FALSE_POSITIVE | Each shot's state is saved as it renders and the stage has to fail on an abort (run at 81dd6bd and 8caa3a7); cited: `tests/render-retry.test.ts` "does not try a shot again when its attempt fails after the run was aborted" | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| PR7-7 | not recorded | Not recorded: 5 findings (4 bugs, 1 cleanup) of this review beyond the ones identified | not recorded (never triaged) Later: NEEDS_REPRODUCTION at `1ec0dc8` | The check run and the review status give counts only, and the summary body was overwritten; never triaged. Later, at `1ec0dc8`: the text is still not recovered. The check run of `e3ae177` gives counts only (5 P2 and 4 P3 bugs, 1 cleanup: 10), with no finding text; inline review 6407871938 holds only Graphify's marker; the summary review now describes `46cbd1e`; Graphify's review status for PR #7 gives only the head `46cbd1e`, and its recall finds no finding list. Of the 10, 5 are rows here (G7-36 to G7-39 and R9), the 5 of the review status in the session records. Settles with the review page of `e3ae177` (sign-in) or a later review that raises them with a file and line. | summary only | n/a |

### Review 8 of `ded77a4`

Reviewed SHA `ded77a4d19d276b5984d313fa44cb2b418b8ddee`. Inline review 6407534841; summary review 6347049798. Graphify reported 11 findings.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 11 (1 P1, 7 P2, 1 P3 bugs, 1 of them preexisting, 2 cleanup suggestions); re-checked 3; not re-checked 10; re-raised none; source check run 155016228435.

Severity: G7-34 P2, G7-33 P2, G7-31 P2, G7-32 P2, G7-35 P3, R8-R5-render-186 unknown, R8-P1-production-447 P1, R8-runner-119 unknown, PR7-6 unknown.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-34 | `scripts/lib/verify-steps.mjs`:597, `redact` (JSON-escape lookbehind) | A path right after a JSON escape such as a newline escape is not redacted | FALSE_POSITIVE | The lookbehind has two backslashes, which the RegExp reads as a literal backslash before n, r or t, as JSON writes them (bytes and a run in the reply); pin `tests/verify.test.ts` "redacts a path only where it begins at a path boundary, never as the tail of a longer path (G7-29)" | [r4975165939](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975165939) | yes |
| G7-33 | `scripts/lib/verify-steps.mjs`:602, `redact` (full stop at a sentence end) | A repository path that ends a sentence is not redacted | STILL_OPEN as to the symptom in the JSON report; the stated cause FALSE_POSITIVE, as in G7-20 | fixed in `99a6250`; test `tests/verify.test.ts` "redacts a path that ends a sentence in the JSON report: before the closing quote or a JSON escape (G7-33)" | [r4975165948](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975165948) | yes |
| G7-31 | `src/core/paths.ts`:179, `BEFORE` | Local paths after a space are not redacted from committed records | DUPLICATE of G7-21, G7-25 and G7-26; FALSE_POSITIVE | See "Recurring claims" | [r4975165953](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975165953) | yes |
| G7-32 | `src/core/paths.ts`:181, `AFTER` | Directories followed by a space or a final full stop keep their full path in committed text | DUPLICATE of G7-21, G7-25, G7-27 and G7-31; FALSE_POSITIVE | See "Recurring claims" | [r4975165963](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975165963) | yes |
| G7-35 | `scripts/lib/verify-steps.mjs`:483, `githubRepo` | Any host ending in github.com counts as GitHub, so an unrelated remote can be recorded as the repository | STILL_OPEN | fixed in `aa47e02` (test hygiene `60cec79`; the same defect in the proxy pattern fixed in `e98a283`); test `tests/verify.test.ts` "reads a GitHub repository only from a remote whose host is github.com (G7-35)" | [r4975165974](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4975165974) | yes |
| R8-R5-render-186 | `src/pipeline/stages/render.ts`:186, `renderOne` | A shot's failure is dropped when another shot has already stopped the render | FALSE_POSITIVE | A permanent error or a last attempt is thrown before the stop check, which only skips a retry (ADR-044); run at 81dd6bd and 8caa3a7. Also raised at 3ed9d61. See "Recurring claims" | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| R8-P1-production-447 | `src/pipeline/production.ts`:447, `recordLockDir` | Concurrent writers can lose each other's updates to the production record | STILL_OPEN (P1; needs the owner's decision) Later: STILL_OPEN at `1ec0dc8` | Reproduced at 81dd6bd and 8caa3a7 for two OS users or two temporary directories (about 230 to 250 of 400 entries kept). Not fixed at HEAD: sharing the record lock is a security decision for the owner. Listed under Open. Later, at `1ec0dc8`: reproduced at HEAD; fix pending the owner's decision. The record lock code (`userTag`, `recordLockDir`, `ensureRecordLockDir`, `assertPrivateDir`) is the same at `ded77a4` and at HEAD; `production.ts` has changed since only in the run end journal (`RunEndJournal`, `readRunEnd` and `markInterruptedRuns`; `fb7d01c`). A two-writer probe on a scratch copy of `1ec0dc8` (200 updates each, started together) keeps 400 of 400 entries when both writers share a temporary directory, and 227 of 400 (247 in a second run) when the second has another one. The lock is `fae-records-<uid>` in the temporary directory (`fae-records-0` for uid 0, `fae-records-65534` for uid 65534), so two OS users never share it. A run as a second uid could not start in this container, so the two-user loss of the earlier record (at `81dd6bd` and `8caa3a7`) stands, on unchanged code. Sharing the lock between OS users loosens `assertPrivateDir`: the owner's decision. | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| R8-runner-119 | `src/pipeline/runner.ts`:119, signal handler | A run interrupted while it writes its final record is recorded as interrupted even when it had set another status | STILL_OPEN | fixed in `fb7d01c`; test `tests/run-lifecycle.test.ts` "journals a run that a signal ends while its finish waits for the record lock as it finished, not interrupted" | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |
| PR7-6 | not recorded | Not recorded: 3 findings (1 bug, 2 cleanups) of this review beyond the ones identified | not recorded (never triaged) Later: NEEDS_REPRODUCTION at `1ec0dc8` | The check run and the review status give counts only, and the summary body was overwritten; never triaged. Later, at `1ec0dc8`: the text is still not recovered. The check run of `ded77a4` gives counts only (1 P1, 7 P2 and 1 P3 bugs, 1 of them marked pre-existing, and 2 cleanups: 11), with no finding text; inline review 6407534841 holds only Graphify's marker; the summary review now describes `46cbd1e`; Graphify's review status for PR #7 gives only the head `46cbd1e`, and its recall finds no finding list. Of the 11, 8 are rows here (G7-31 to G7-35, R8-P1-production-447, R8-runner-119 and R8-R5-render-186), among them the 5 of the review status in the session records. Settles with the review page of `ded77a4` (sign-in) or a later review that raises them with a file and line. | summary only | n/a |

### Review 7 of `71e9801`

Reviewed SHA `71e9801f37c6191c56e4777da9de3e1cdb7fb0af`. Inline review 6404647623; summary review 6347049798. Graphify reported 13 findings.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 13 (6 P2, 4 P3, 1 unranked bugs, 2 cleanup suggestions); re-checked unknown; not re-checked 3; re-raised none; source check run 154893671876.

Severity: G7-30 P2, G7-26 P2, G7-27 P2, G7-28 P2, G7-29 P3, PR7-3 unknown, PR7-4 unknown, PR7-5 unknown.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-30 | `scripts/lib/verify-steps.mjs`:281, `GATES` (`.py`) | Any `.py` change makes the Blender skip gate block a pass, even outside the Blender code | FALSE_POSITIVE | The unanchored rule is documented in `docs/TESTING.md`; pin added in `0af0da0`: `tests/verify.test.ts` "requires the Blender-gated tests when the branch changes Blender code". An opposite gap found while checking was fixed in `e9a4319` | [r4972846840](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972846840) | yes |
| G7-26 | `src/core/paths.ts`:179, `BEFORE` | Paths after a space are not redacted from committed error text | DUPLICATE of G7-21 and G7-25; FALSE_POSITIVE | See "Recurring claims" | [r4972846846](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972846846) | yes |
| G7-27 | `src/core/paths.ts`:181, `AFTER` | Paths followed by a space are not redacted from committed error text | DUPLICATE of G7-21, G7-25 and G7-26; FALSE_POSITIVE | See "Recurring claims" | [r4972846850](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972846850) | yes |
| G7-28 | `scripts/verify.mjs`:76, `PATHS` (`os.homedir`) | Verification crashes before it reports anything when the system has no home directory | STILL_OPEN | fixed in `1f1f3cf`; test `tests/verify.test.ts` "starts where the system knows no home directory: os.homedir() throws (HOME unset, a user with no passwd entry) (G7-28)" | [r4972846856](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972846856) | yes |
| G7-29 | `scripts/lib/verify-steps.mjs`:596, `redact` (left boundary) | Redaction also replaces a repository path that is only the tail of a longer path | STILL_OPEN | fixed in `612c0b9`; test `tests/verify.test.ts` "redacts a path only where it begins at a path boundary, never as the tail of a longer path (G7-29)" | [r4972846863](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972846863) | yes |
| PR7-3 | `src/pipeline/dir-lock.ts`:127, `fromAnotherBoot` | Machines that share a host name such as `vm` can take over each other's live run lock | not recorded (never triaged) Later: FALSE_POSITIVE at `1ec0dc8`; DUPLICATE of C-21 | The claim of C-21, S11-1, R12-3 and R13-1 (FALSE_POSITIVE); no reply names this occurrence. Later, at `1ec0dc8`: since `71e9801`, `dir-lock.ts` has changed only in the boot-time fallback (R12-2, `17b8d26`; the lock-holder fixes of `19604a8` and `1cacab0` are ancestors of `71e9801`); its header still says that hosts are told apart by host name, so machines that share a directory must have different ones. A probe on host `vm` gives the same answers at `71e9801` and at HEAD: a live holder of the same host name and boot is neither stale nor ended; one of another boot is both (the documented boot rule); a live holder under another host name is neither. `tests/dir-lock-boot.test.ts` "counts an owner of this host name from another boot as ended, even with a live pid and start time" passes at HEAD (8 of 8 in the file). | summary only | n/a |
| PR7-4 | `src/pipeline/runner.ts`:203, `runLocked` (`--shot`) | A `--shot` run without a stop renders the shots, then fails and is recorded as failed | not recorded (never triaged) Later: FIXED_LATER at `1ec0dc8`; DUPLICATE of C-19 | The claim of C-19 and S11-2 (fixed in `39cc84f`); no reply names this occurrence. Later, at `1ec0dc8`: fixed in `39cc84f`, which is not an ancestor of `71e9801` (it reached the reviewed branch in the merge `4dec129`) and is one of HEAD. `tests/pipeline-shot-selection.test.ts` "is refused in the validate stage, before anything is rendered: %s" (3 cases) and "is refused by the options alone: a whole run, and a selection that stops by the render stage, are not" pass at HEAD (5 of 5 in the file). On the tree of `71e9801`, 4 of them fail: the 3 cases with "expected 1 to be +0" (the render stage ran before the refusal), and the other because `assertShotSelectionStops` does not exist there; at HEAD with only the validate-stage call removed, the 3 cases fail. | summary only | n/a |
| PR7-5 | not recorded | Not recorded: 6 findings (4 bugs, 2 cleanups) of this review beyond the ones identified | not recorded (never triaged) Later: NEEDS_REPRODUCTION at `1ec0dc8` | The check run and the review status give counts only, and the summary body was overwritten; never triaged. Later, at `1ec0dc8`: the text is still not recovered. The check run of `71e9801` gives counts only (6 P2, 4 P3 and 1 unranked bugs, 2 cleanups: 13), with no finding text; inline review 6404647623 holds only Graphify's marker; the summary review now describes `46cbd1e`; Graphify's review status for PR #7 gives only the head `46cbd1e`, and its recall finds no finding list. Of the 13, 7 are rows here (G7-26 to G7-30, PR7-3 and PR7-4), among them the 5 of the review status in the session records. Settles with the review page of `71e9801` (sign-in) or a later review that raises them with a file and line. | summary only | n/a |

### Review 6 of `1fa4e16`

Reviewed SHA `1fa4e168752f1fa76f6b6d2f9b589596c51ac45b`. Inline reviews 6404479428 and 6404479597; summary review 6347049798. Graphify reported 3 findings.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 3 (1 P2, 1 P3, 1 unranked bugs); re-checked unknown; not re-checked 7; re-raised none; source check run 154885324414.

Severity: G7-24 P3, G7-25 P2, R6 unknown.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-24 | `src/cli/main.ts` (file-level comment), `retitle` | With FAE_PROJECTS_DIR set, `retitle` prints a git step for the repository's `projects/` instead of the scratch tree | STILL_OPEN | fixed in `8bdef23` and `ba166d9`; tests `tests/paths.test.ts` "retitle --rename in a scratch tree names that tree and no git step for projects/" and `tests/identity.test.ts` "after retitle --rename, a tracked tree gets the git step however FAE_PROJECTS_DIR spells it" | [r4972708691](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972708691) | yes |
| G7-25 | `src/core/paths.ts`:179, `BEFORE` / `AFTER` | Home and checkout paths can leak because the boundary patterns never match spaces or backticks | DUPLICATE of G7-21; FALSE_POSITIVE | Pins added in `31ed9fd` and `c178879`; see "Recurring claims" | [r4972708832](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972708832) | yes |
| R6 | `src/pipeline/dir-lock.ts`:174, `staleDirLock` | An abandoned lock can outlive a container restart on the same host | FALSE_POSITIVE | The documented rule: a lock is taken over only when its holder has certainly ended, and a holder in another PID namespace cannot be told from a live one (probe at 81dd6bd); no test named. The opposite direction of the claim in C-21 | [comment 7839101718](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839101718) | n/a |

### Review 5 of `3ed9d61`

Reviewed SHA `3ed9d6119c94072b1f0f09e58d7a508019f1193c`. Inline review 6404334943; summary review 6347049798. Graphify reported 7 findings. Also raised in this review: R8-R5-render-186 (row under review 8).

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 7 (5 P2, 2 P3 bugs); re-checked unknown; not re-checked 5; re-raised R8-R5-render-186; source check run 154878266952, ledger prose (re-raised).

Severity: G7-20 P2, G7-21 P2, G7-22 P3, G7-23 P3, PR7-1 unknown, PR7-2 unknown.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-20 | `scripts/lib/verify-steps.mjs`:596, `redact` (right boundary) | A home or repository path followed by a sentence-ending full stop is not redacted | FALSE_POSITIVE | The boundary is a normal string literal and matches (run at 3ed9d61); test `tests/verify.test.ts` "redacts the repository and home paths, longest first, only at path boundaries", whose case for this boundary was added in `1da3590` | [r4972586423](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972586423) | yes |
| G7-21 | `src/core/paths.ts`:179, `BEFORE` | Paths in the middle of an error message keep home and checkout names because whitespace is not a boundary | FALSE_POSITIVE | Pin added in `31ed9fd`; see "Recurring claims" | [r4972586430](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972586430) | yes |
| G7-22 | `scripts/verify.mjs`:422, F12 (CI job lookup) | The CI secret-scan result is never shown in the gitleaks fallback line because the job lookup uses the wrong shape | FALSE_POSITIVE | The verdict that `readCi` returns is built by `ciVerdict`, which keys each run's jobs by job name, so the lookup is right; pin added in `31ed9fd`: `tests/verify.test.ts` "is success only when every required job succeeded; draft-film is never required" | [r4972586437](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972586437) | yes |
| G7-23 | `src/cli/main.ts`:450, `models fetch` | `models fetch` now runs a full fetch for models that are already cached | FALSE_POSITIVE | The fast path was removed on purpose: for a cached model `fetchModel` re-hashes the files and downloads nothing; test `tests/models-pinning.test.ts` "downloads each pinned file from its commit, skips verified files and replaces a corrupted one" | [r4972586443](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4972586443) | yes |
| PR7-1 | `src/pipeline/runner.ts`:203, `runLocked` (`--shot`) | A `--shot` run that does not stop at render renders the shots and only then fails | not recorded (never triaged) Later: FIXED_LATER at `1ec0dc8`; DUPLICATE of C-19 | The claim of C-19 and S11-2 (fixed in `39cc84f`); no reply names this occurrence. Later, at `1ec0dc8`: fixed in `39cc84f`, which is not an ancestor of `3ed9d61` (it reached the reviewed branch in the merge `4dec129`) and is one of HEAD. `tests/pipeline-shot-selection.test.ts` "is refused in the validate stage, before anything is rendered: %s" (3 cases) and "is refused by the options alone: a whole run, and a selection that stops by the render stage, are not" pass at HEAD (5 of 5 in the file). On the tree of `3ed9d61`, 4 of them fail: the 3 cases with "expected 1 to be +0" (the render stage ran once before the run failed), and the other because `assertShotSelectionStops` does not exist there; at HEAD with only the validate-stage call removed, the 3 cases fail. | summary only | n/a |
| PR7-2 | `src/integrations/models/models.ts`:250, `fetchModel` | With downloads off, the log says a cached file is being replaced although the function then throws | not recorded (never triaged) Later: STILL_OPEN at `1ec0dc8` | None on record; never triaged. Later, at `1ec0dc8`: reproduced at HEAD; fix pending. `fetchModel` logs that it is replacing the cached file (`models.ts`:272; line 250 at `3ed9d61`) before it throws because downloads are off (:274); the commits that changed `models.ts` since `3ed9d61` (`0db27b3`, `dd8197c`, `fac22ba`, `1ec0dc8`) changed neither line, and the log line still comes before the throw. In a scratch copy of `1ec0dc8`, `fae models fetch` with `FAE_OFFLINE=1` and a tampered cached Kokoro `config.json` prints "... does not match its pin (18 bytes, pinned 44): replacing it with a verified download", then fails with "... and downloads are off" (exit 1), and the cached file is unchanged. A probe test in a scratch copy of `1ec0dc8` (not committed) fails on that log line; its checks of the refusal and of the unchanged file pass. A misleading log line only: the cache is untouched and the error is right. Fixed in `4eb1048`: the line is now logged after both refusals (downloads off, and a proxy without `NODE_USE_ENV_PROXY=1`), just before the download line. Test "says it replaces a cached file that differs from its pin only when the download will run" in `tests/models-pinning.test.ts` (fails on `d5012b6` with the replacing line logged). | summary only | n/a |

### Review 4 of `04e112c`

Reviewed SHA `04e112c5662c8548deb40652e5ffe1101ec8bf89`. Summary review 6347049798 only (no inline comments). Graphify reported 5 findings.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 5 (4 P2 bugs, 1 cleanup suggestion); re-checked unknown; not re-checked 8; re-raised none; source check run 154643453651.

Severity: G7-15 P2, G7-16 P2, G7-17 P2, G7-18 P2, G7-19 cleanup.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-15 | `src/pipeline/dir-lock.ts`:330, `dirLockHolder` / `dirLockOwnerEnded` | A lock on another host that cannot be read counts as ended, so its run can be taken over | STILL_OPEN | fixed in `19604a8` and `1cacab0` (the effect was in `fae status`); test `tests/dir-lock.test.ts` "tells a lock that cannot be read from no lock: a run it cannot check has not ended while one is there", and two in `tests/run-lifecycle.test.ts` | [comment 7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) | n/a |
| G7-16 | `src/pipeline/stages/render.ts`:127, `renderOne` (retry after a stop) | A shot that is retrying keeps retrying after the run is aborted or another shot has failed | STILL_OPEN | fixed in `2c10f1a` and `93cd19c`; five tests in `tests/render-retry.test.ts`, among them "does not try a shot again when its attempt fails after another shot failed for good" | [comment 7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) | n/a |
| G7-17 | `src/pipeline/stages/render.ts`:149, `renderOne` (session close in the catch) | A failing browser-session close hides the render error and skips the retry | FALSE_POSITIVE | `RuntimeSession.close()` catches the browser's rejection, so it never rejects; pin added later in `5612eab` (see R12-5) | [comment 7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) | n/a |
| G7-18 | `src/pipeline/stages/render.ts`:133, `onFrame` | Progress counts the frames of failed attempts, so the total overshoots on retries | STILL_OPEN | fixed in `e070d85`; test `tests/render-retry.test.ts` "counts each frame of a shot once: a retry that renders a failed attempt's frames again does not pass the total" | [comment 7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) | n/a |
| G7-19 | `src/pipeline/dir-lock.ts`:385, `withDirLock` (`holderText`) | The timeout message rebuilds the holder text inline instead of calling `holderText` | STILL_OPEN (cleanup) | fixed in `37a72f4`; the message is unchanged and covered by existing assertions in `tests/dir-lock.test.ts` | [comment 7829236006](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7829236006) | n/a |

### Review 3 of `50dbcfd`

Reviewed SHA `50dbcfd78cc6c0e6a0f22e357f8d9aaa41e2ecbb`. Inline reviews 6398874882 and 6398875371; summary review 6347049798. Graphify reported 8 findings. Also raised in this review: C-18 (row under review 2) and 1 of the 3 findings of C-23.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 8 (8 P2 bugs); re-checked 1; not re-checked 7; re-raised C-18; source check run 154610424262, ledger prose (re-raised).

Severity: G7-11 P2, G7-12 P2, G7-13 P2, G7-14 P2, C-21 P2, C-22 P2.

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

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 8 (7 P2 bugs, 1 cleanup suggestion); re-checked unknown; not re-checked 8; re-raised C-21; source check run 154545987198, ledger prose (re-raised).

Severity: G7-9 P2, G7-10 P2, C-18 unknown, C-19 unknown, C-20 unknown, C-23 unknown.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| G7-9 | `scripts/lib/verify-steps.mjs`:80, `STEPS` (F12) | The secret scan F12 is not required in the full tier, so the local verdict can pass without it | FALSE_POSITIVE | Intended and documented (`docs/TESTING.md`, F12 row); CI requires its `secret-scan` job. `tests/verify.test.ts` asserts it (at HEAD: "the full tier requires the gates CI runs, and never requires a render, gitleaks, CI or Graphify") | [r4966923475](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4966923475) | yes |
| G7-10 | `scripts/lib/deps-checks.mjs`:163, `lockfileProblems` (`inBundle`) | Any nested lock entry marked `inBundle` skips the integrity and resolved checks, even when its bundler does not bundle it | STILL_OPEN | fixed in `50dbcfd` (latent: the lock had no `inBundle` entry); four tests in `tests/deps-report.test.ts` fail on the old code (titles not recorded) | [r4966923488](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#discussion_r4966923488) | yes |
| C-18 | `src/pipeline/dir-lock.ts`:330, `dirLockOwnerEnded` | A run whose lock cannot be read is reported as ended while it may still be running | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8`; DUPLICATE of G7-15 | The claim of G7-15 (STILL_OPEN, fixed in `19604a8` and `1cacab0`). Also raised at 50dbcfd. no classification posted. Later, at `1ec0dc8`: the claim of G7-15, which held at `9a29626` and `50dbcfd`; fixed in `19604a8` and `1cacab0`, descendants of `9a29626` and ancestors of HEAD. A probe with an owner on another host: a lock of another format, or an empty lock being written, counts as ended at `9a29626` and not at HEAD; a readable lock (not ended) and no lock (ended) give the same answer at both. `tests/dir-lock.test.ts` "tells a lock that cannot be read from no lock: a run it cannot check has not ended while one is there" and `tests/run-lifecycle.test.ts` "reports a run of another host as running while its run lock is there but cannot be read (fae status)" and "shows a run of another host as the next run records it, also when its run lock has stayed unchanged for a minute (fae status)" pass at HEAD; all three fail with the fix reversed. | summary only | n/a |
| C-19 | `src/pipeline/runner.ts`:203, `runLocked` (`--shot`) | A `--shot` run with no stop renders the selected shots, then fails at the guard after the render stage | STILL_OPEN | fixed in `39cc84f` (refused in the validate stage); test `tests/pipeline-shot-selection.test.ts` "is refused by the options alone: a whole run, and a selection that stops by the render stage, are not" | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-20 | `src/integrations/models/models.ts`:226, `removeStalePartials` | A download idle for an hour is deleted while its process lives, so its final rename fails | FALSE_POSITIVE | A stalled transfer ends by itself 300 s after its last byte, long before the hour (probe at 04e112c); the hour rule is the deliberate pid-reuse rule of G7-8 | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-23 | not recorded | Not recorded: 3 findings in no recoverable source (1 P2 and 1 cleanup of 9a29626, 1 P2 of 50dbcfd) | NEEDS_REPRODUCTION | Settles with the finding lists on the Graphify review pages for 9a29626 and 50dbcfd (sign-in) or a later review that raises them. Later, on 2026-12-18: still not recovered. The check runs of `9a29626` (7 P2 bugs and 1 cleanup) and `50dbcfd` (8 P2 bugs) give counts only, with no finding text; the inline reviews of both commits hold only Graphify's marker; the summary review now describes `46cbd1e`; Graphify's review status for PR #7 gives only the head `46cbd1e`, and its recall finds no finding list. The session records hold Graphify's review status of both commits, 5 findings each, all of them rows here. | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 1 of `05a6fc6`

Reviewed SHA `05a6fc64eacb1bbb41cf0e792c2187326b7c8486`. Inline review 6347067162; summary review 6347049798. Graphify reported 8 findings.

Coverage: status completed; scope whole; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 8 (6 P2, 1 P3 bugs, 1 cleanup suggestion); re-checked unknown; not re-checked unknown; re-raised none; source check run 152374982636, scope from its footer (first review).

Severity: G7-1 P2, G7-4 P2, G7-2 unknown, G7-3 unknown, G7-5 cleanup, G7-6 unknown, G7-7 unknown, G7-8 unknown.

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

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 3 (1 P2, 1 P3 bugs, 1 cleanup suggestion); re-checked unknown; not re-checked 5; re-raised C-17; source check run 151863218770, ledger prose (re-raised).

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-15 | `src/engines/character-detail/blender/head_export.py`:59, `sys.path.insert` | Importing `head_export.py` leaves a shared folder first on `sys.path` and may pick up another `vertex_labels` | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8` | fixed in `d24aaf9` (the folder leaves `sys.path` again; another `vertex_labels` is refused); test `tests/head-export-import.test.ts` "and fails, rather than label skin with other code, when another vertex_labels was imported before it". Same topic as H6-4. no classification posted. Later, at `1ec0dc8`: fixed in `d24aaf9`, a descendant of `66c0e27`, whose message cites Graphify's review of the merged PR #6. `tests/head-export-import.test.ts` "from the character engine’s folder, which it takes off sys.path again" and "and fails, rather than label skin with other code, when another vertex_labels was imported before it" pass at HEAD, and both fail with the `head_export.py` of `66c0e27` or of `7b9c3f8`, the parent of `d24aaf9`. A probe with stand-in `bpy` and `mathutils`: at `66c0e27` the folder stays at `sys.path[0]` and a stand-in `vertex_labels` imported before is used for the labels without a warning; at HEAD the folder is gone and the stand-in raises ImportError. The import is the one H6-4 named (see "Recurring claims"). | summary only | n/a |
| C-16 | `tests/character-detail-boundary.test.ts`:152, `loaders` | The loader pattern never matches, so calls such as `exec(text)` or `sys.modules` are not refused | FALSE_POSITIVE | The pattern matches every example in the finding; the loader samples in `tests/character-detail-boundary.test.ts` assert each one | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 5 of `8469cf9`

Reviewed SHA `8469cf9bc5ac3fb9acf92c64f73fe84c4d3bb578`. Summary review 6331866687 only. Graphify reported 5 findings.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 5 (4 P2 bugs, 1 cleanup suggestion); re-checked unknown; not re-checked 4; re-raised none; source check run 151818196112.

Severity: C-11 P2, C-12 P2, C-13 P2, C-14 P2, C-17 cleanup.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-11 | `src/pipeline/dir-lock.ts`:235, `createWhole` | Without hard links, a lock that cannot be synced or read back and then fails to close stays in place while the run reports an error | FIXED_LATER | Reproduced at 8469cf9; fixed in `a4cc242`, refined in `66c0e27`; the unsynced-close test in `tests/dir-lock.test.ts` (its fstatFails case) | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-12 | `src/pipeline/dir-lock.ts`:193, `removeIfCreated` | After a failed close of an unsynced lock, a reused inode lets this run delete another run's lock | FIXED_LATER | fixed in `a4cc242` (removed only while it holds this run's token), kept by `66c0e27`; the case "and so is one another run has created but not yet written" in `tests/dir-lock.test.ts` (a case inside a test, not a test title) | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-13 | `tests/character-detail-boundary.test.ts`:145, `opaque` | The Blender import check misses a dynamic loader called through an alias | FIXED_LATER | fixed in `a4cc242` and `66c0e27` (an import allowlist that reports `import importlib`); the allowlist samples in `tests/character-detail-boundary.test.ts` | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-14 | `tests/character-detail-boundary.test.ts`:140, `imported` | The dynamic-import check reads comments and docstrings, so prose naming a loader call fails it | FIXED_LATER | fixed in `a4cc242` and `66c0e27` (comments and strings blanked first); the `prose` sample in `tests/character-detail-boundary.test.ts` | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-17 | `src/engines/deformation/correctives/contact2.ts`:311, `faceCos` | `faceCos` repeats the face cross-product code of `faceNormals` (the claim of H6-9) | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8`; DUPLICATE of H6-9 | cleanup done in `02f6e96` (one `faceCross` helper, outputs bit-identical). Also raised at 66c0e27. no classification posted. Later, at `1ec0dc8`: the claim of H6-9 about the same line, raised again at `8469cf9` and `66c0e27`, both ancestors of `02f6e96`; fixed in `02f6e96` (see H6-9: one cross product at HEAD, outputs bit-identical). A cleanup: no regression test. | summary only | n/a |

### Review 4 of `fc993c7`

Reviewed SHA `fc993c7d0db86d44063ca42f342005175a103157`. Inline review 6334011431; summary review 6331866687. Graphify reported 4 findings.

Coverage: status completed; scope unknown; changed 11; inspected 11; not inspected 0; non-source 3; complete unknown; findings 4 (1 P2, 1 P3 bugs, 2 cleanup suggestions); re-checked unknown; not re-checked 2; re-raised none; source check run 151780503095, summary review 6331866687.

Severity: H6-7 P2, H6-8 P3, H6-9 cleanup, H6-10 cleanup.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H6-7 | `src/pipeline/dir-lock.ts`:187, `createWhole` | Without hard links, lock creation now fails when fsync is rejected, where it used to succeed | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record (reply): fixed in `79b1bec`: an fsync error meaning the file cannot be synced no longer fails creation; case with fsync rejected (EINVAL, EROFS) in `tests/dir-lock.test.ts`. Later, at `1ec0dc8`: fixed in `79b1bec`, a descendant of `fc993c7`: an fsync rejected with EINVAL, EROFS, ENOTSUP, EOPNOTSUPP or ENOSYS no longer fails lock creation. The test of `6e834e7` with the cases `79b1bec` added for a rejected fsync (then titled "neither holds nor reports as failed a lock whose write only fails at sync or close (no hard links)") fails with the `dir-lock.ts` of `fc993c7` ("fsync failed: EINVAL") and passes with its own. At HEAD, `tests/dir-lock.test.ts` "keeps a synced lock whose close fails, and fails leaving no lock of its own when the write fails at sync or at an unsynced close (no hard links)" passes, and fails the same way when every fsync error is thrown again. | [r4915715596](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4915715596) | yes |
| H6-8 | `tests/character-detail-boundary.test.ts`:128, `imported` | A colon followed by `import` inside a comment or string is read as a real import | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record (reply): fixed in `79b1bec`: the scans run on the source with comments and strings blanked; new sample lines in `tests/character-detail-boundary.test.ts` fail on the old scanner. Later, at `1ec0dc8`: `fc993c7` brought the defect in; fixed in `79b1bec` (comments and strings are blanked before the scan). A probe on `# see note: import appearance_gen` and `x = 'a: import mh'` flags an import at `fc993c7` only, and none at `16abd05`, `6e834e7`, `20bf32f`, `79b1bec` and HEAD. `tests/character-detail-boundary.test.ts` "its Blender scripts load no module of another engine but the character engine’s vertex_labels.py" (its prose sample) passes at HEAD and fails when the scan keeps comments and plain strings. | [r4915715613](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4915715613) | yes |
| H6-9 | `src/engines/deformation/correctives/contact2.ts`:311, `faceCos` | `faceCos` duplicates the face cross-product code of `faceNormals` | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8` | cleanup done in `02f6e96` (one `faceCross` helper, outputs bit-identical). no classification posted. Later, at `1ec0dc8`: fixed in `02f6e96` (one `faceCross` helper for `faceNormals` and `faceCos`), a descendant of `fc993c7`. A cleanup: no regression test, since no behaviour changes. A probe over 20,000 random faces (239 degenerate) finds `faceNormals`, with and without `unit`, and `faceCos` bit-identical at `d24aaf9` (just before the fix) and at HEAD. The file has two copies of the cross product at `fc993c7` (one at line 311, in `faceCos`) and one at HEAD (`faceCross`, `contact2.ts`:241). | summary only | n/a |
| H6-10 | `tests/dir-lock.test.ts`:372, a test title | A test title says the lock is neither held nor reported as failed, but its close-failure case asserts the lock is held | STILL_OPEN (cleanup) | fixed in `04c7a3c` (title only; no assertion changed, so no regression test); still open at 04e112c | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 3 of `20bf32f`

Reviewed SHA `20bf32f384538415b25dfd4f1c0bb9c8e74411d6`. Inline review 6333339310; summary review 6331866687. Graphify reported 2 findings.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 2 (1 P2, 1 P3 bugs); re-checked unknown; not re-checked 3; re-raised none; source check run 151753161756.

Severity: H6-5 P2, H6-6 P3.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H6-5 | `tests/character-detail-boundary.test.ts`:127, `imported` | An import after a semicolon or a block header on the same line is not seen by the scan | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record (reply): fixed in `fc993c7`; new sample lines in `tests/character-detail-boundary.test.ts` fail on the old scanner. Later, at `1ec0dc8`: fixed in `fc993c7`, a descendant of `20bf32f`. A probe on `x = 1; import appearance_gen`, `try: import mh` and `if True: import mh` flags none of them at `16abd05`, `6e834e7` and `20bf32f`, and each from `fc993c7` on. `tests/character-detail-boundary.test.ts` "its Blender scripts load no module of another engine but the character engine’s vertex_labels.py" passes at HEAD and fails when the scan reads import statements only at the start of a line. | [r4915179474](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4915179474) | yes |
| H6-6 | `tests/dir-lock.test.ts`:393, `closeSync` mock (`lockFds`) | The test's close mock keeps a closed descriptor marked, so a reused descriptor number can fail an unrelated close | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record (reply): fixed in `fc993c7`: the mock forgets a lock descriptor once it closes it; `tests/dir-lock.test.ts` passes. Later, at `1ec0dc8`: fixed in `fc993c7` (`if (!lockFds.delete(fd)) return;`). The defect was in the test's own mock, so the check is that mock, in `tests/dir-lock.test.ts` "keeps a synced lock whose close fails, and fails leaving no lock of its own when the write fails at sync or at an unsynced close (no hard links)"; there is no separate test. A probe that opens and closes an unrelated file on the reused descriptor while the mocks are active: at `20bf32f` that close throws "input/output error" and the test fails; at `fc993c7` and HEAD it does not, and the test passes. | [r4915179491](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4915179491) | yes |

### Review 2 of `6e834e7`

Reviewed SHA `6e834e7ead47332fb8776f20540a4319665056e9`. Inline review 6332629774; summary review 6331866687. Graphify reported 3 findings. Also raised in this review: C-25 (row under review 1).

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 3 (1 P2, 1 P3 bugs, 1 cleanup suggestion); re-checked unknown; not re-checked 3; re-raised C-25; source check run 151724409071, ledger prose (re-raised).

Severity: H6-3 P2, H6-4 P3.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H6-3 | `src/engines/character/generation/blender/vertex_labels.py`:17, `dominant_labels` | A vertex whose only group memberships have weight 0 gets that group's label instead of none | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record (reply): fixed in `20bf32f` (weight 0 never wins); the case `dominant_labels_is_shared` in `tests/blender/face_corrections.py` (run by `tests/face-corrections-blender.test.ts`) pins the new rule. Later, at `1ec0dc8`: fixed in `20bf32f`, a descendant of `6e834e7`. A probe with stand-in objects (a vertex only in a group of weight 0, one in a group of weight 0 and then one of weight 0.2, one in none) gives the labels head, jaw and none at `16abd05` and `6e834e7`, and none, jaw and none at `20bf32f` and HEAD. With Blender present, `tests/face-corrections-blender.test.ts` "lid follow, signed measurement, axis search and eye drivers behave on a test rig" passes at HEAD and, with the best weight starting at -1.0 again, fails on the case `dominant_labels_is_shared`. | [r4914613156](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4914613156) | yes |
| H6-4 | `src/engines/character-detail/blender/head_export.py`:58, module import (`sys.path.insert`) | Importing the module changes `sys.path` and loads another module, though its docstring says importing runs nothing | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record (reply): docstring corrected in `20bf32f`, the import kept on purpose. The topic came back as C-15 and was changed in `d24aaf9`. Later, at `1ec0dc8`: fixed in `d24aaf9`, after the docstring correction of `20bf32f`: the engine folder leaves `sys.path` after the import, and a `vertex_labels` imported before is refused. `tests/head-export-import.test.ts` "from the character engine’s folder, which it takes off sys.path again" and "and fails, rather than label skin with other code, when another vertex_labels was imported before it" pass at HEAD, and both fail with the `head_export.py` of `6e834e7`, `20bf32f`, `66c0e27` or `7b9c3f8`. A probe with stand-in `bpy` and `mathutils`: at `6e834e7` and `20bf32f` the folder stays at `sys.path[0]` and a stand-in `vertex_labels` imported before is used; at HEAD the folder is gone and that stand-in raises ImportError. | [r4914613170](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4914613170) | yes |

### Review 1 of `16abd05`

Reviewed SHA `16abd0520cc5c812571e6f97d56bef26618d0e0b`. Inline review 6331871820; summary review 6331866687. Graphify reported 3 findings.

Coverage: status completed; scope whole; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 3 (2 P2 bugs, 1 cleanup suggestion); re-checked unknown; not re-checked unknown; re-raised none; source check run 151694594014, scope from its footer (first review).

Severity: H6-1 P2, H6-2 P2, C-25 cleanup.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H6-1 | `src/pipeline/dir-lock.ts`:196, `createWhole` | A lock written successfully is reported as failed when closing its file throws, and stays held by this process | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record (reply): confirmed and fixed in `6e834e7`; tests in `tests/dir-lock.test.ts` "keeps a synced lock whose close fails, and fails leaving no lock of its own when the write fails at sync or at an unsynced close (no hard links)" (retitled in `04c7a3c`) and "still runs, and releases, a lock it created when removing the copy it linked from fails". Later, at `1ec0dc8`: fixed in `6e834e7`, a descendant of `16abd05` and an ancestor of HEAD. The two tests as `6e834e7` added them (the first then titled "neither holds nor reports as failed a lock whose write only fails at sync or close (no hard links)") fail with the `dir-lock.ts` of `16abd05` ("input/output error", "resource busy or locked") and pass with that of `6e834e7`. At HEAD both titles above pass, and each fails when its part of the fix is removed: the first without `if (synced) return true;`, the second when the copy written aside is removed unguarded. | [r4914021677](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4914021677) | yes |
| H6-2 | `tests/character-detail-boundary.test.ts`:123, `imported` | The Blender-script import guard ignores dynamic imports such as a call to `importlib.import_module` | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record (reply): confirmed (no script loads modules dynamically yet) and fixed in `6e834e7`; sample lines in `tests/character-detail-boundary.test.ts`. Later, at `1ec0dc8`: fixed in `6e834e7` (loads by name are collected); `66c0e27` replaced the scan with an import allowlist that refuses `importlib` and `__import__`. A probe that puts the finding's examples (`importlib.import_module('mh')`, `__import__('mh')`, `import_module('appearance_gen')`) into each version's test flags none of them at `16abd05` and each of them from `6e834e7` on. `tests/character-detail-boundary.test.ts` "its Blender scripts load no module of another engine but the character engine’s vertex_labels.py" passes at HEAD and fails when `importlib` is allowed or `__import__` is no longer refused. | [r4914021689](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6#discussion_r4914021689) | yes |
| C-25 | `src/engines/deformation/correctives/contact2.ts`:311, `faceCos` | `faceCos` repeats the face cross-product code of `faceNormals` (the claim of H6-9); the one cleanup of this review, raised again at 6e834e7 | not recorded (never triaged) Later: FIXED_LATER at `1ec0dc8`; DUPLICATE of H6-9 | Text from Graphify's review status for PR #6 at `16abd05` and `6e834e7`. Never triaged; the cleanup was done in `02f6e96` (see H6-9). Later, at `1ec0dc8`: the claim of H6-9 about the same line (`contact2.ts`:311, in `faceCos`), raised first here at `16abd05` and again at `6e834e7`, both ancestors of `02f6e96`; fixed in `02f6e96` (see H6-9: one cross product at HEAD, outputs bit-identical). A cleanup: no regression test. | summary only | n/a |

## Pull request 5

Summary review 6330674200 and one inline review.

### Review of `702ef0b`

Reviewed SHA `702ef0b39d8fcf1779699a1ca8ec6524cf467df7`. Inline review 6330695911; summary review 6330674200. Graphify reported 1 finding.

Coverage: status completed; scope whole; changed 19; inspected 19; not inspected 0; non-source 4; complete yes; findings 1 (1 P2 bug); re-checked unknown; not re-checked unknown; re-raised none; source check run 151645804297, summary review 6330674200, scope from its footer (first review).

Severity: H5-1 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H5-1 | `tests/shared-helpers.test.ts`:70, helper-definition patterns | The shared-helpers test builds patterns that cannot match the definitions it looks for | FALSE_POSITIVE | The template literals turn the doubled backslashes into `\s` and `\b`, and the built patterns match the declarations when run in node; `tests/shared-helpers.test.ts` passes unchanged; re-checked on `main` at `d3a7b7e` | [r4913087997](https://github.com/franekhenclewski-eng/future-archive-engine/pull/5#discussion_r4913087997) | yes |

## Pull request 4

Summary review 6327685202; the first two rounds also have inline reviews.

### Review 3 of `2f91ef2`

Reviewed SHA `2f91ef26c6ecd2888b81033ea63778268de1afeb`. Summary review 6327685202 only. Graphify reported 3 findings.

Coverage: status completed; scope unknown; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 3 (2 P2 bugs, 1 cleanup suggestion); re-checked unknown; not re-checked 2; re-raised none; source check run 151591435613.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-8 | `src/pipeline/dir-lock.ts`:123, `createWhole` | Without hard links, a failed or cut-short lock write leaves an empty lock that blocks later runs for two hours | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: an unwritten lock is taken over (`6b97856`) and a failed exclusive write removes its own file (`16abd05`, PR #6 "finding 6"); tests in `tests/dir-lock.test.ts`. Later, at `1ec0dc8`: fixed in `6b97856` and `16abd05`. Tests `tests/dir-lock.test.ts` "takes over a lock or break marker its creator never wrote (no hard links), once it has stayed unwritten for a while" and "removes the lock it created exclusively when writing it fails (no hard links), but not a file put in its place" pass at HEAD; each fails with `dir-lock.ts` from before its fix, and when its fix is removed at HEAD. | [PR #6 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6) | n/a |
| C-9 | `src/pipeline/dir-lock.ts`:104, `staleDirLock` | A holder that exited but was never reaped (a zombie) counts as alive, so waiters wait the full two hours | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: such a holder is taken over once no thread is left (`5d15a54`, `633b3cf`, `b7cfcdb`); zombie test in `tests/dir-lock.test.ts`. Later, at `1ec0dc8`: fixed in `5d15a54`, refined in `633b3cf` and `b7cfcdb`. Test `tests/dir-lock.test.ts` "takes over a lock whose process has ended but was never reaped (a zombie), not one with a thread left" (Linux only) passes at HEAD and fails when the zombie check is removed at HEAD. Its first form, "takes over a lock whose process has ended but was never reaped (a zombie)" at `5d15a54` (`633b3cf` gave it its present title), fails with `dir-lock.ts` from before `5d15a54`. | [PR #4 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4) | n/a |
| C-10 | `src/pipeline/appearance.ts`:268, `dressBody` | Assets are validated twice on every dress, before the lock and again inside it | not recorded (outcome on record) Later: FALSE_POSITIVE at `1ec0dc8` | Outcome on record (PR #6 description, finding 5): left on purpose, since removing either call changes behaviour; a comment saying so was added in `5d15a54` (PR #4). Later, at `1ec0dc8`: the two passes do different work, at `2f91ef2` and at HEAD (probe). Without the first, a bad asset with no Blender is reported as a missing Blender, and a bad asset waits for a held directory instead of failing at once; without the second, Blender runs on an asset that went missing during the wait. No fix commit. | [PR #6 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/6) | n/a |

### Review 2 of `8f3155d`

Reviewed SHA `8f3155d5b8312929cd78db499ccce774c15d752e`. Inline review 6328526991; summary review 6327685202. Graphify reported 2 findings.

Coverage: status completed; scope unknown; changed 2; inspected 2; not inspected 0; non-source 3; complete unknown; findings 2 (2 P2 bugs, 1 of them preexisting); re-checked unknown; not re-checked 2; re-raised none; source check run 151558968303, summary review 6327685202.

Severity: H4-3 P2, H4-4 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H4-3 | `tests/appearance-cache.test.ts`:248, one-run-per-directory test | The test's next-run check passes on reused output, so it never shows that the next build ran | FIXED_LATER | fixed in `c34a51d`: the follow-up run's build is asserted in `tests/appearance-cache.test.ts`; re-checked on `main` at `d3a7b7e` | [r4911355207](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4#discussion_r4911355207) | yes |
| H4-4 | `src/pipeline/appearance.ts`:200, `oneRunPerDir` | Two spellings of one output directory through a symbolic link can still run at the same time | FIXED_LATER | fixed in `80c27f4` (keys on the real path, plus a lock across processes); symlinked-alias case in `tests/appearance-cache.test.ts`; re-checked on `main` at `d3a7b7e` | [r4911355217](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4#discussion_r4911355217) | yes |

### Review 1 of `a6f82aa`

Reviewed SHA `a6f82aa2502309b29890d7a136805f6dafc1d823`. Inline review 6327697338; summary review 6327685202. Graphify reported 2 findings.

Coverage: status completed; scope whole; changed unknown; inspected unknown; not inspected unknown; non-source unknown; complete unknown; findings 2 (1 P2 bug, 1 cleanup suggestion); re-checked unknown; not re-checked unknown; re-raised none; source check run 151528739618, scope from its footer (first review).

Severity: H4-1 P2, H4-2 cleanup.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H4-1 | `tests/appearance-cache.test.ts`:74, brown eye texture edit | The asset-key test no longer checks that editing the brown eye texture in place changes the key | not recorded (outcome on record) Later: FALSE_POSITIVE at `1ec0dc8` | Outcome on record (PR #4 description): traced and incorrect at a6f82aa, since `headRoot()` already writes `brown_eye.png` and the loop edits it in place; `75c8e04` makes the test assert each file exists before it is edited. Thread resolved without a reply. Later, at `1ec0dc8`: at `a6f82aa` the file exists before line 74 (an inserted check passes), so the test edits it in place. A key that ignores the bytes of `brown_eye.png` fails the test of `a6f82aa` and, at HEAD, "the asset key changes when a file changes at the same path: worn items, head proxies, eye texture, body files". | [r4910692186](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4#discussion_r4910692186) | yes |
| H4-2 | `src/pipeline/appearance.ts`:144, asset key | The brown eye texture is hashed into the key twice when `eyes` is not set | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record (PR #4 description): cleanup applied in `75c8e04`, which adds the eye texture only when the spec names one. Later, at `1ec0dc8`: fixed in `75c8e04`. A probe counts the reads of the eye texture for the key of a request with no eye colour: 2 at `a6f82aa`, 1 at `75c8e04` and at HEAD. A cleanup: no regression test (the duplicate put back keeps the key deterministic and every test passing). | [PR #4 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4) | n/a |

## Pull request 3

Summary review 6327491085 only.

### Review of `968d544`

Reviewed SHA `968d54499023abf14abe8f837a00c46c9b7a70bc`. Summary review 6327491085 only. Graphify reported 1 finding.

Coverage: status completed; scope whole; changed 8; inspected 8; not inspected 0; non-source 3; complete yes; findings 1 (1 P2 bug); re-checked unknown; not re-checked unknown; re-raised none; source check run 151520332500, summary review 6327491085, scope from its footer (first review).

Severity: H3-1 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H3-1 | `src/pipeline/appearance.ts`:190, `dressBody` | Two dress runs that overlap can store a result under the other run's asset key | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: runs that share an appearance directory run one at a time (`8f3155d`, `80c27f4`); tests in `tests/appearance-cache.test.ts` and `tests/dir-lock.test.ts`. Later, at `1ec0dc8`: fixed in `8f3155d` (one run per directory in a process) and `80c27f4` (a lock across processes). An overlap probe (two `dressBody` calls on one directory, a stand-in Blender, the eye texture changed between them) leaves run B's result with run A's key at `968d544` and `75c8e04`, and is consistent from `8f3155d` on. With both guards removed at HEAD, `tests/appearance-cache.test.ts` "dressBody holds its directory for the whole run, against runs in this process and in other processes" fails; it and "runs one dressing at a time per directory, so a result keeps the key of the run that built it" pass at HEAD. | [PR #4 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/4) | n/a |

## Pull request 2

Graphify skipped its review of `e27a44a`. No findings.

## Pull request 1

Summary review 6319728681 only: Graphify posted no inline comments on PR #1, and the summary body now holds only the findings of review 8 (`fc37a47`). The findings of the other reviews come from the check runs and Graphify's review status, as listed in comment [7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) (C-24 items 1 to 22), and from the PR #3 description (review 9).

### Review 9 of `431be15`

Reviewed SHA `431be159b3b7d74e7a13bb3e1069463df3e6e1f0`. Summary review 6319728681 only (as for every review of PR #1). Graphify reported 7 findings. PR #3 numbered the six bugs 1 to 6 and recorded their outcomes.

Coverage: status unfinished; scope unknown; changed 445; inspected 27; not inspected 418; non-source unknown; complete no; findings 7 (6 P2 bugs, 1 cleanup suggestion); re-checked unknown; not re-checked 6; re-raised none; source check run 151497803566.

Severity: PR3#1 P2, PR3#2 P2, PR3#3 P2, PR3#4 P2, PR3#5 P2, PR3#6 P2, C-7 cleanup.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| PR3#1 | `src/engines/character-detail/hair/collision.ts`:477, `wallPoint` | The hood open-exit projection calls `containerRadius`, said to be undefined in the file, so it would throw | not recorded (outcome on record) Later: FALSE_POSITIVE at `1ec0dc8` | Outcome on record: "does not reproduce": `containerRadius` is a function declaration in the same module (hoisted). Labelled later as C-24 item 2. Later, at `1ec0dc8`: `containerRadius` is an exported function declaration of the same module (`collision.ts`:1302). A counting probe runs `wallPoint` 1,421,620 times in `tests/character-detail-hair-surfaces.test.ts` (all 33 of its tests pass) with no ReferenceError, at `431be15` and at HEAD. No pinning test (probe only). | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| PR3#2 | `src/engines/character/generation/blender/body_gen.py`:845, `deformation` | The C10 posed-deformation check calls `tris_of`, said to be undefined, so it would raise NameError | not recorded (outcome on record) Later: FALSE_POSITIVE at `1ec0dc8` | Outcome on record: "does not reproduce": `tris_of` is defined at module level and `deformation()` runs only once the module has loaded. Labelled later as C-24 item 1. Later, at `1ec0dc8`: `tris_of` is defined at module level (`body_gen.py`:1073). A Blender 5.0.1 probe that loads the module without running it and calls `deformation` gets past the `tris_of` line and stops later on its dummy input with a TypeError, not a NameError, at `431be15` and at HEAD. No pinning test (probe only). | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| PR3#3 | `src/engines/physics/garment/qc.ts`:68, `garmentQc` (G03) | A very long list of contact diagnostics makes the G03 check throw instead of reporting | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: fixed in `968d544` (a fold instead of a spread); test `tests/physics-garment.test.ts` "reports G03 for a solve with more diagnostics than a call takes arguments (review of PR #1)". Later, at `1ec0dc8`: `968d544` is an ancestor of HEAD. The test passes at HEAD and, with the reviewed `qc.ts` put back, fails with a RangeError (maximum call stack size exceeded). | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| PR3#4 | `src/pipeline/exchange.ts`:71, `nearestMap` | The nearest-vertex search stops at the first grid ring that has a candidate and can return a farther vertex | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: fixed in `968d544`, refined in `02f6e96`; test `tests/exchange.test.ts` "finds the nearest source when a farther one lies in the first ring". Later, at `1ec0dc8`: the first-ring test fails with the reviewed `nearestMap` and passes at HEAD, as does "finds the nearest source beyond the widest grid cube, or with nothing inside it (fifth automated review)". Correction: the title ends in "(review of PR #1)": "finds the nearest source when a farther one lies in the first ring (review of PR #1)". | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| PR3#5 | `src/pipeline/appearance.ts`:155, `dressBody` (asset key) | The appearance cache ignores asset contents, so changed asset files can reuse an old dressed result | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: fixed in `968d544`, completed in `75c8e04` (PR #4); tests in `tests/appearance-cache.test.ts`. Later, at `1ec0dc8`: also completed in `a6f82aa` (PR #4: the head proxies and the eye texture in use). With HEAD's `reusableAppearance` reusing a result without the asset key, 3 of the 8 tests of `tests/appearance-cache.test.ts` fail, among them "reuses a result only with the same request, version, Blender and asset key" and "builds again when the asset key changes, writes the key only after a successful build, and keeps no key after a failed one". All pass at HEAD, as does "the asset key changes when a file changes at the same path: worn items, head proxies, eye texture, body files". | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| PR3#6 | `src/engines/deformation/skinning.ts`:271, `vertexRotations` | Very small skin weights rotate the offsets of a vertex that the skin leaves in place (per PR #3: a vertex that dual-quaternion skinning leaves at bind) | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: fixed in `968d544` (identity under the same condition as `skinDualQuaternion`); test `tests/deformation-engine.test.ts` "a vertex DQS leaves at its bind position (weights summing to at most 1e-4) keeps the identity rotation (review of PR #1)". Later, at `1ec0dc8`: the test passes at HEAD and, with the reviewed `skinning.ts` put back, fails: a vertex the skin leaves in place gets a 90-degree rotation. The finding text is only in a local session record; GitHub and Graphify's review status (its top 5 findings) do not hold it. | [PR #3 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/3) | n/a |
| C-7 | `src/engines/character/generation/blender/body_gen.py`:767, `_down` | The `_down` helper is defined and never called (cleanup) | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Text from Graphify's own finding list for PR #1 at `431be15`. Outcome on record (PR #5 description, listed with the repository-scan findings): the unused `_down` helper was removed in `7e7e35f`; no reply classified this finding. Later, at `1ec0dc8`: fixed in `7e7e35f` (PR #5). A cleanup: no regression test, since removing dead code changes no behaviour. A Blender probe finds `_down` defined and loaded by no code object at `431be15`, and absent at HEAD. | [PR #5 description](https://github.com/franekhenclewski-eng/future-archive-engine/pull/5) | n/a |

### Review 8 of `fc37a47`

Reviewed SHA `fc37a47850ded2e77497a71710adb22085bb5756`. Summary review 6319728681. Graphify reported 6 findings; commit `431be15` answers them.

Coverage: status unfinished; scope unknown; changed 443; inspected 24; not inspected 419; non-source unknown; complete no; findings 6 (1 P1, 4 P2, 1 unranked bugs); re-checked unknown; not re-checked 5; re-raised none; source check run 151440155790.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| H1-1 | `src/engines/physics/adapters/rapier.ts`:33, `loadRapier` | A Rapier load that failed once stays cached, so every later physics run fails until the process restarts | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: fixed in `431be15` (its message: the six findings of this review); test `tests/physics-rapier-load.test.ts` "retries after a rejected load instead of returning the cached rejection". Later, at `1ec0dc8`: `431be15`, the child of `fc37a47`, is an ancestor of HEAD. The test passes at HEAD and fails with `rapier.ts` put back to `fc37a47` (the cached rejection is returned). | summary only | n/a |
| H1-2 | `src/engines/character-detail/hair/collision.ts`:714, `radialRadius` | The radial surface radius jumps from nothing to full at the edge of its grid data | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: fixed in `431be15`, which adds `tests/character-detail-hair-collision-edges.test.ts` (no test title recorded). Later, at `1ec0dc8`: the test is `tests/character-detail-hair-collision-edges.test.ts` "is continuous across the edge of a solid: the radius fades to 0 instead of jumping" (added in `431be15`). It passes at HEAD and fails with the edge of `fc37a47` (a 0.1 m jump). | summary only | n/a |
| H1-3 | `src/engines/character-detail/hair/collision.ts`:769, `radialSurfaceFromMesh` | Triangles of a coarse mesh drop out of the radial surface built from it | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: fixed in `431be15`, which adds `tests/character-detail-hair-collision-edges.test.ts` (no test title recorded). Later, at `1ec0dc8`: the tests are `tests/character-detail-hair-collision-edges.test.ts` "a large triangle the ray hits is not culled by its centroid direction (review example)" and "equals the farthest hit over every triangle (no culling) at every grid direction of a coarse closed mesh" (added in `431be15`). Both pass at HEAD and fail with the fixed-angle cull of `fc37a47`, which drops the triangles. | summary only | n/a |
| H1-4 | `src/engines/physics/contracts.ts`:32, `ShapeSchema` | Validation accepts a triangle mesh whose indices point past its vertex list | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: fixed in `431be15`; test `tests/physics.test.ts` "rejects a triangle mesh whose indices name no vertex (review of PR #1: Rapier read them as Uint32)". Later, at `1ec0dc8`: the test passes at HEAD and fails with `contracts.ts` put back to `fc37a47`: an index past the vertex list is accepted. | summary only | n/a |
| H1-5 | `src/engines/character/system/appearance.ts`:652, `appearanceRequest` | Editing one appearance request can move the socket placements of later requests | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: fixed in `431be15`; test `tests/appearance.test.ts` "each request has its own copy of the sockets: changing one changes neither SOCKETS nor the next request (review of PR #1)". Later, at `1ec0dc8`: the test passes at HEAD, where each request gets a `structuredClone` of `SOCKETS`, and fails with the shared array of `fc37a47`. | summary only | n/a |
| H1-6 | `src/engines/character/system/gltf-import.ts`:143, `uriKind` | A malformed percent-escape in an asset file name makes the glTF reader throw | not recorded (outcome on record) Later: FIXED_LATER at `1ec0dc8` | Outcome on record: fixed in `431be15`; test `tests/gltf-import.test.ts` "refuses a malformed percent-escaped URI with a finding instead of throwing (review of PR #1)". Later, at `1ec0dc8`: refined in `41f272e` (a `malformed` kind with its own finding). The test passes at HEAD and fails with the `uriKind` of `fc37a47` (a URIError is thrown). The same claim as C-24 item 17, raised first at `f4f8f9c`; this finding's text is in the live PR #1 summary review. | summary only | n/a |

### Review 7 of `cbfff51`

Reviewed SHA `cbfff51e1173f3b5a9ef3418d6a8c2c189aaea84`. Summary review 6319728681. Graphify reported 5 findings. Also raised in this review: C-24 item 7 and C-24 item 17.

Coverage: status unfinished; scope unknown; changed 443; inspected 23; not inspected 420; non-source unknown; complete no; findings 5 (5 P2 bugs); re-checked unknown; not re-checked 7; re-raised C-24 item 7, C-24 item 17; source check run 151331846545, ledger prose (re-raised).

Severity: C-24 item 18 P2, C-24 item 19 P2, C-24 item 20 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 18 | `src/engines/character/generation/blender/appearance_gen.py`:263, `recolour` | The region recolour path divides by a cluster luminance that is zero for an empty region | not recorded (no classification posted) Later: FALSE_POSITIVE at `1ec0dc8` | None on record; no classification posted. Later, at `1ec0dc8`: `recolour` is unchanged since `cbfff51`. The divisor is floored at 1e-4 (`appearance_gen.py`:270) and an empty k-means region keeps its centre (line 262), so nothing divides by zero. A probe gives finite output in 5 synthetic cases, fewer distinct levels than colours included, and finds a region under the floor in none of 27 runs: the 9 catalogue clothing diffuse textures, each recoloured with 2, 3 and 4 colours (the 2-colour set is the `shoes01` tint of `config/characters/e2e/recolour/e2e-01-recolour.json`; the 3- and 4-colour sets are made up). (A pure-black region would scale near-black pixels up: not this claim, and no catalogue texture has one.) No pinning test (probe only). | summary only | n/a |
| C-24 item 19 | `src/cli/baseline.ts`:47, `FRAMES` | A non-numeric `--frames` makes the baseline tool run with NaN frames | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8` | fixed in `4b7c533`; test `tests/cli-args.test.ts` "the baseline tool refuses a --frames that is not a whole number, before it reads the project". no classification posted. Later, at `1ec0dc8`: `4b7c533` is an ancestor of HEAD and not of `cbfff51`. The test passes at HEAD and, with the `baseline.ts` change reversed, fails: the tool runs on and stops at the missing project instead of refusing `--frames`. | summary only | n/a |
| C-24 item 20 | `src/engines/character-detail/hair/dynamics.ts`:1000, `hairSequenceDefinition` | A caller that changes a head frame after the key was made can change hair results | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8` | fixed in `33a6d4a`; test `tests/character-detail-dynamics.test.ts` "keeps its own head frames and body capsules: changing the caller's after the key was made changes no result (review of PR #1)". no classification posted. Later, at `1ec0dc8`: `33a6d4a` is an ancestor of HEAD and not of `cbfff51`. The test passes at HEAD and fails (the frame digests differ) when the two `structuredClone` copies (`dynamics.ts`:1048-1049) are put back to the caller's arrays. | summary only | n/a |

### Review 6 of `7ebce4a`

Reviewed SHA `7ebce4ae7fb01e1dc20d1ca9a3ab3e94501d9fd7`. Summary review 6319728681. Graphify reported 7 findings. Also raised in this review: C-24 item 9. PR1-1 and PR1-2 are the 2 findings of this review that comment 7839102056 counted in C-24 item 22.

Coverage: status unfinished; scope unknown; changed 443; inspected 26; not inspected 417; non-source unknown; complete no; findings 7 (5 P2, 1 P3, 1 unranked bugs); re-checked unknown; not re-checked 3; re-raised C-24 item 9; source check run 151298771425, ledger prose (re-raised).

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 14 | `src/engines/character-detail/hair/collision.ts`:989, `rayExit` | `rayExit` counts points outside a container as hits, not only points inside solids | not recorded (no classification posted) Later: FALSE_POSITIVE at `1ec0dc8` | None on record; no classification posted. Later, at `1ec0dc8`: `rayExit` is unchanged since `7ebce4a` and documents the last point inside any of the solids. Its only caller (`collision.ts`:1137) passes `opts.over`, and every caller that sets `over` passes solids (the neck and torso in `detail-hair.ts`:164, and the tests). A probe with the neck returns the last point inside it (0.226 m). A point outside a container would count only if a container were passed, which no caller does. No pinning test (probe only). | summary only | n/a |
| C-24 item 15 | `src/engines/character-detail/hair/representations.ts`:337, `buildClumps` | Level L1 pushes guide strands out of the colliders but L0 does not, so guides differ between levels | not recorded (no classification posted) Later: FALSE_POSITIVE at `1ec0dc8` | Related test: `tests/character-detail-hair.test.ts` "L1 clumps do not cut into the head or body where L0 does not". no classification posted. Later, at `1ec0dc8`: the premise holds (L0 resolves only the children, L1 resolves from strand 0, guides included; `representations.ts` is unchanged since `7ebce4a`), the effect does not. A probe on six styles finds no L0 guide point inside a collider; the L1 pass moves 5 of the 1440 guide points of `long`, by at most 0.035 mm, and none in the other five. The L1 pass is intended: it repairs resampled chords. Correction: the test's full title is "L1 clumps do not cut into the head or body where L0 does not (resampled chords dipped inside before the fix)"; it passes at HEAD. The count that the same pass reports is PR1-1. | summary only | n/a |
| C-24 item 16 | `src/engines/character/system/appearance.ts`:834, `appearanceLayers` | Changing equipment leaves the geometry fingerprint unchanged | not recorded (no classification posted) Later: STILL_OPEN at `1ec0dc8` Later: FIXED_LATER in `d9426ea` State: VERIFIED at `581eff1` (`tests/appearance-equipment.test.ts` "a part of another shape, size or socket is another geometry with the same look; another preset is the reverse" fails at `35add86`) | Related test: `tests/appearance-equipment.test.ts` "its look layer moves, its geometry layer not". no classification posted. Later, at `1ec0dc8`: reproduced at HEAD; fix pending. A probe test in a scratch copy of `1ec0dc8` (not committed) fails: three requests that differ only in an equipment part's size or socket get different `requestHash` and fingerprint values but the same `layer:geometry` and `layer:look`. The layers leave out an equipment part's shape, size and socket (`appearance.ts`:838-858), which the Blender build uses, although `docs/ARTIFACT_INDEX.md` says the layers tell a recolour from a refit. Staleness is still caught through `requestHash`; only that split is wrong. Which layer holds these is the owner's decision: `tests/appearance-equipment.test.ts` "puts the presets and both conversions in the request, only when there is equipment" asserts that adding equipment leaves the geometry layer unchanged. Correction: "its look layer moves, its geometry layer not" is a code comment in that test (line 51), not a test title. Later, at `d9426ea`: fixed in `d9426ea`, after the owner decided for the geometry layer (OD-14): it holds each part's id, shape, socket and size, and only when there is equipment, so an appearance without equipment keeps its layer hashes; appearance 0.5.1. Test `tests/appearance-equipment.test.ts` "a part of another shape, size or socket is another geometry with the same look; another preset is the reverse" (at `35add86` it fails with "expected '40df78467d06e9cd' not to be '40df78467d06e9cd'"). | summary only | n/a |
| C-24 item 17 | `src/engines/character/system/gltf-import.ts`:143, `uriKind` | Malformed escaped asset references make the glTF reader throw (the claim of H1-6) | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8`; DUPLICATE of H1-6 | fixed in `431be15` (see H1-6). Also raised at f4f8f9c, fdbcf98 and cbfff51. no classification posted. Later, at `1ec0dc8`: `431be15` (refined in `41f272e`) is an ancestor of HEAD and of none of `f4f8f9c`, `fdbcf98`, `7ebce4a` and `cbfff51`. The test `tests/gltf-import.test.ts` "refuses a malformed percent-escaped URI with a finding instead of throwing (review of PR #1)" passes at HEAD and, with `uriKind` put back to its body before `431be15`, fails: "URIError: URI malformed" is thrown. | summary only | n/a |
| PR1-1 | `src/engines/character-detail/hair/representations.ts`:343, `buildClumps` | L1 clumps report the L0 count of points moved by collision, leaving out the points the L1 pass moves | NEEDS_REPRODUCTION (as one of the findings of C-24 item 22, whose text was not known) Later: STILL_OPEN at `1ec0dc8` | Text from Graphify's review status for PR #1 at `7ebce4a` (an unfinished investigation, 7 bugs). Not reproduced; the file is unchanged since `7ebce4a`. Later, at `1ec0dc8`: reproduced at HEAD; fix pending (diagnostics only: the geometry is right). `buildClumps` drops the count its own collision pass returns (`representations.ts`:338) and returns the L0 `resolvedPoints` (line 343), which `detail-hair.ts`:268 writes into each level's stats. A probe test in a scratch copy of `1ec0dc8` (not committed) fails for all six styles, reported against moved: long 4600 against 563, bob 1070 against 120, braid 1797 against 262, short 168 against 4, afro 6 against 0, ponytail 1002 against 124. Fixed in `d6e14f3`: `buildClumps` returns the count of its own collision pass; positions, widths and tints are unchanged. Test "L1 resolvedPoints counts the points L1's own collision pass moved, not those of L0" in `tests/character-detail-hair.test.ts` (fails on `d5012b6`: "expected 4600 to be +0"). | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| PR1-2 | `src/pipeline/appearance.ts`:116 (Graphify's line; the claim concerns `dressBody`) | A changed asset file at the same request path can leave the cached outfit unchanged (the claim of PR3#5) | NEEDS_REPRODUCTION (as one of the findings of C-24 item 22, whose text was not known) Later: FIXED_LATER at `1ec0dc8`; DUPLICATE of PR3#5 | Text from Graphify's review status for PR #1 at `7ebce4a`, as for PR1-1. Raised again at 431be15 as PR3#5, fixed in `968d544` and completed in `75c8e04`. Later, at `1ec0dc8`: `968d544` and `75c8e04` are ancestors of HEAD and not of `7ebce4a`. HEAD's `reusableAppearance` (`appearance.ts`:159-171) also compares `assets.key`; with that check removed, `tests/appearance-cache.test.ts` "reuses a result only with the same request, version, Blender and asset key" and "builds again when the asset key changes, writes the key only after a successful build, and keeps no key after a failed one" fail. Both pass at HEAD. | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 5 of `9c524f5`

Reviewed SHA `9c524f5585d4e3a6d3aff2ad9c9f858cc544f96c`. Summary review 6319728681. Graphify reported 3 findings.

Coverage: status unfinished; scope unknown; changed 442; inspected 26; not inspected 416; non-source unknown; complete no; findings 3 (3 P2 bugs); re-checked unknown; not re-checked 7; re-raised none; source check run 151276521269.

Severity: C-24 item 11 P2, C-24 item 12 P2, C-24 item 13 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 11 | `src/pipeline/exchange.ts`:71, `nearestMap` | The nearest-vertex lookup stops at the first grid ring that has a candidate (the claim of PR3#4) | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8`; DUPLICATE of PR3#4 | fixed in `968d544` and `02f6e96` (see PR3#4). no classification posted. Later, at `1ec0dc8`: `968d544` and `02f6e96` are ancestors of HEAD and not of `9c524f5`. Tests `tests/exchange.test.ts` "finds the nearest source when a farther one lies in the first ring (review of PR #1)" and "finds the nearest source beyond the widest grid cube, or with nothing inside it (fifth automated review)" pass at HEAD. With both fixes reversed the first fails (source 0 returned, not the nearer source 1); with `02f6e96` alone reversed the second fails the same way. | summary only | n/a |
| C-24 item 12 | `src/engines/physics/garment/mesh.ts`:157, `MeshBvh.nearest` | A query at exactly the cut-off distance misses the nearest triangle | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8` | fixed in `ec8292f`; test `tests/physics-garment.test.ts` "finds a triangle exactly maxDistance away, the lower index of two such, and none beyond the limit". no classification posted. Later, at `1ec0dc8`: `ec8292f` is an ancestor of HEAD and not of `9c524f5`. The test passes at HEAD and, with the `mesh.ts` change of `ec8292f` reversed, fails: a triangle exactly at the cut-off gives null. | summary only | n/a |
| C-24 item 13 | `src/cli/cycles-temporal.ts`:67, `main` | Two benchmark runs at the same time share a run id and overwrite each other's output | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8` | fixed in `9601c02` (a run whose directory exists is refused); test `tests/cycles-temporal-run.test.ts` "creates the directory of a run and refuses a run id whose directory exists". Also raised at f4f8f9c. no classification posted. Later, at `1ec0dc8`: `9601c02` is an ancestor of HEAD and not of `9c524f5` or `f4f8f9c`. The test passes at HEAD (reversed, it fails only because `newRunDir` is missing), so a probe shows the defect: two starts 0.8 s apart get the same run id; the old recursive `mkdirSync` accepts the second run, which overwrites the first report, and HEAD's `newRunDir` refuses it. | summary only | n/a |

### Review 4 of `c256f24`

Reviewed SHA `c256f24f998dc28b347651f7c580ab5b6a5dc5d4`. Summary review 6319728681. Graphify reported 7 findings. Also raised in this review: C-24 item 1, and 2 of the 9 findings of C-24 item 22.

Coverage: status unfinished; scope unknown; changed 442; inspected 23; not inspected 419; non-source unknown; complete no; findings 7 (7 P2 bugs); re-checked unknown; not re-checked 8; re-raised C-24 item 1; source check run 151260302416, ledger prose (re-raised).

Severity: C-24 item 7 P2, C-24 item 8 P2, C-24 item 9 P2, C-24 item 10 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 7 | `src/engines/physics/garment/qc.ts`:68, `garmentQc` | Garment QC throws RangeError on a solve with very many contact diagnostics (the claim of PR3#3) | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8`; DUPLICATE of PR3#3 | fixed in `968d544` (see PR3#3). Also raised at cbfff51. no classification posted. Later, at `1ec0dc8`: `968d544` is an ancestor of HEAD and of neither `c256f24` nor `cbfff51`. Its test `tests/physics-garment.test.ts` "reports G03 for a solve with more diagnostics than a call takes arguments (review of PR #1)" passes at HEAD and fails with a RangeError (maximum call stack size exceeded) once the `qc.ts` change of `968d544` is reversed. | summary only | n/a |
| C-24 item 8 | `src/core/production-defaults.ts`:57 (symbol not recorded) | A broken look in a shot silently turns off the rig check for that shot | not recorded (no classification posted) Later: FALSE_POSITIVE at `1ec0dc8` | None on record; no classification posted. Later, at `1ec0dc8`: the skip is not silent. `src/core/production-defaults.ts` is unchanged since `c256f24`; its only caller, `fae new` (`src/cli/main.ts`:272-285), prints every default it skips with the reason and then runs `validateSpec`. A probe with a bad production `look.lighting`, and one with a bad shot `look.preset`, prints the skip (no lighting rig on S01) and then an ERROR that the look is not in the look library. No pinning test (probe only). | summary only | n/a |
| C-24 item 9 | `src/lib/media/image.ts`:68, `pixFmtInfo` | Pixel formats such as rgb565le are read as 65 bits per component | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8` | fixed in `969ffeb` (field comment in `c16967b`); test `tests/image-io.test.ts` "reads no depth from digits that count the bits of a pixel, or of each component". Also raised at 7ebce4a. no classification posted. Later, at `1ec0dc8`: `969ffeb` and the comment-only `c16967b` are ancestors of HEAD and not of `c256f24` or `7ebce4a`. The test passes at HEAD and, with both reversed, fails with "rgb565le: expected 65 to be 6". | summary only | n/a |
| C-24 item 10 | `src/engines/cycles/blender/acting.py`:222, `seated_legs` | A low seat with high feet makes the seated pose raise a math domain error | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8` | fixed in `b38f829`; test `tests/posture.test.ts` "reports a seat far below the floor point as too low, with finite angles (review of PR #1)". no classification posted. Later, at `1ec0dc8`: `b38f829` (`posture.ts` and `acting.py`) is an ancestor of HEAD and not of `c256f24`. The test named and `tests/posture.test.ts` "acting.seated_legs (Blender) gives the same angles and the same kind of problem, a seat far below the floor included" pass at HEAD; with `acting.py` put back, the second fails with the finding's "ValueError: math domain error". | summary only | n/a |

### Review 3 of `abc8714`

Reviewed SHA `abc871430cef1e4cd76b5d621cec17449619ed02`. Summary review 6319728681. Graphify reported 8 findings. Also raised in this review: 2 of the 9 findings of C-24 item 22.

Coverage: status unfinished; scope unknown; changed 442; inspected 22; not inspected 420; non-source unknown; complete no; findings 8 (7 P2, 1 P3 bugs); re-checked unknown; not re-checked 6; re-raised none; source check run 151244328800.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 1 | `src/engines/character/generation/blender/body_gen.py`:845, `deformation` (`tris_of`) | The C10 deformation check raises NameError on `tris_of`, so generation fails before the poses are measured | FALSE_POSITIVE; DUPLICATE of PR3#2 | `tris_of` is a module-level function resolved at call time; a probe runs `deformation` past that line. Also raised at f4f8f9c and c256f24 | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-24 item 2 | `src/engines/character-detail/hair/collision.ts`:440, `wallPoint` (`containerRadius`) | Points pushed past a hood opening throw ReferenceError because `containerRadius` is undefined | FALSE_POSITIVE; DUPLICATE of PR3#1 | `containerRadius` is a hoisted function declaration in the same module; the open-exit tests of abc8714 run `wallPoint` 32,688 times without a ReferenceError | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-24 item 3 | `src/engines/character/generation/blender/appearance_gen.py`:395, `apply_wear` | Garment wear shading may assign to the wrong Mix node socket and grey out the garment colour | FALSE_POSITIVE | Measured on Blender 4.5.17 and 5.0.1: input A of a Mix node in RGBA mode is the colour socket, and assigning the base colour to it works | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-24 item 4 | `src/engines/cycles/blender/identity_asset.py`:60, `reference_pose` | The palm-twist correction loop can end without converging and export a pose with turned palms, raising nothing | STILL_OPEN | fixed in `65d1f52` (raises if the twist is still above 0.001 rad after six passes); test `tests/identity-asset-reference-pose.test.ts` "raises when six passes leave the palms turned (a weak answer, an answer that overshoots)" | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-24 item 5 | `src/engines/render/runtime/pbr.ts`:69, `heightField` | The height field of the cells and scratches patterns goes below 0, though the normal-map input is documented as 0..1 | FALSE_POSITIVE (as a behaviour defect) | Heights do leave 0..1, but `normalFromHeight` reads only differences and colour and roughness are clamped. The doc comment was corrected in `36fd1e1` (comment only, no test) | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |
| C-24 item 6 | not recorded (`projectInPlace`) | Only a summary clause survives: make `projectInPlace` push points at a collider centre out | NEEDS_REPRODUCTION Later: STILL_OPEN at `1ec0dc8` | Centre points of a sphere, capsule and ellipsoid are pushed out; a point within 1e-12 m of a radial head surface centre stays (measured). Settles with the full text (Graphify review page, sign-in) or a later review that raises it. Later, at `1ec0dc8`: reproduced at HEAD; fix pending. A probe test in a scratch copy of `1ec0dc8` (not committed) fails: `projectInPlace` leaves a point at the exact centre of a radial head surface where it is (depth 0 at the centre, 73.0 mm 1 nm away), while the centres of a sphere, a capsule and an ellipsoid are pushed out. The radial branch, which returns early for a radius under 1e-12 (`collision.ts`:348), is unchanged since `abc8714`. Only the summary clause of `abc8714` survives, so the link to this branch is inferred: it is the only centre case left uncovered. Reach: a point within 1e-12 m of the centre. Fixed in `b16177e`: a point less than 1e-12 m from the centre of a radial solid is pushed out straight up, and `penetration` and `touches` read it as inside, as for a sphere, capsule or ellipsoid; results 1e-12 m or more from the centre are bit-identical (seeded comparison), so `COLLISION_VERSION` stays 1.5.1. Test "is pushed out straight up and counts as inside, as at the centre of a sphere, capsule or ellipsoid" in `tests/character-detail-hair-collision-edges.test.ts` (fails on `d5012b6`). | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 2 of `fdbcf98`

Reviewed SHA `fdbcf9867ebdd6c44564e5a3bdbe950fbed6cf2a`. Summary review 6319728681. Graphify reported 6 findings. Also raised in this review: C-24 item 17. C-24 item 22 holds the findings of reviews 2, 3 and 4 whose text is lost.

Coverage: status unfinished; scope unknown; changed 441; inspected 30; not inspected 411; non-source unknown; complete no; findings 6 (4 P2, 1 P3, 1 unranked bugs); re-checked 1; not re-checked 3; re-raised C-24 item 17; source check run 151177500099, ledger prose (re-raised).

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 22 | not recorded | Not recorded: 9 findings in no recoverable source (5 of fdbcf98; 2 each of abc8714 and c256f24). Comment 7839102056 counted 11: the 2 of 7ebce4a, found since in Graphify's review status, are PR1-1 and PR1-2 | NEEDS_REPRODUCTION | Check runs give counts only and the summary body was overwritten; Graphify's review status for abc8714 and c256f24 describes 5 findings each, all of them rows here. Settles with the finding lists on the Graphify review pages (sign-in) or a later review that raises them. Later, on 2026-12-18: still not recovered. Graphify's review status for PR #1 now gives only the head `431be15`, and its recall finds nothing; the session records hold the review status of `abc8714` and `c256f24` (5 findings each, all rows here) and none of `fdbcf98`; the check runs give counts only. | [comment 7839102056](https://github.com/franekhenclewski-eng/future-archive-engine/pull/7#issuecomment-7839102056) | n/a |

### Review 1 of `f4f8f9c`

Reviewed SHA `f4f8f9c1c920c5a86485f8e850d5f4ce3339dcc3`. Summary review 6319728681. Graphify reported 4 findings. Also raised in this review: C-24 item 1, C-24 item 13 (as a clause of the summary) and C-24 item 17.

Coverage: status unfinished; scope whole; changed 436; inspected 25; not inspected 411; non-source unknown; complete no; findings 4 (4 P2 bugs); re-checked unknown; not re-checked unknown; re-raised C-24 item 1, C-24 item 13, C-24 item 17; source check run 151065058319, scope from its footer (first review), ledger prose (re-raised).

Severity: C-24 item 21 P2.

| ID | Where | Finding (own words) | Classification | Evidence | Thread | Resolved |
|---|---|---|---|---|---|---|
| C-24 item 21 | `src/cli/foot-contact.ts` (file inferred; not recorded) | Only a summary clause survives: resolve the spec that `base` reads relative to the script, not the working directory | not recorded (no classification posted) Later: FIXED_LATER at `1ec0dc8` | fixed in `d0fa2be` (the tools read the testbed from the checkout); test `tests/architecture.test.ts` "tools read the repository's trees from the checkout, not through the working directory (review of PR #1)". no classification posted. Later, at `1ec0dc8`: the file is inferred from the summary clause: at `f4f8f9c`, `foot-contact.ts`:31 is the only tool in `src/cli` that reads a `base` spec through a path relative to the working directory. `d0fa2be` is an ancestor of HEAD and not of `f4f8f9c`. The test passes at HEAD and, with `d0fa2be` reversed, fails naming `src/cli/foot-contact.ts`:31. The finding's full text was not recovered. | summary only | n/a |

## Open

Every finding above with no recorded classification, a STILL_OPEN with no fix, NEEDS_REPRODUCTION or an unresolved
thread. No inline thread is unresolved. The findings of the declined updates of pull requests 11 to 14 (P11-1, P12-1,
P12-2, P13-1, P13-2, P14-1 and P14-2) have left this list: the updates are not taken, the pull requests are closed
without merging, and their threads have replies and are resolved (2026-12-22;
[PART6_DECISIONS.md](../engine-evaluation/PART6_DECISIONS.md#dependency-updates-of-pull-requests-11-to-14)).
P11-2 is fixed in `f13564f`, on `main` since the merge `b4047b0` of pull request 16; its thread has the reply and is
resolved, so it has left this list (2026-12-20). The seven threads of review 14, that of R15-1 of
review 15 and the four of review 16 of PR #7 have replies and are resolved (checked read-only on 2026-12-18), so R15-1
has left this list, and no finding of review 16 entered it. The rows of PR #6 and PR #7 classified later at `1ec0dc8` as
FIXED_LATER (with a fix in this history) or FALSE_POSITIVE have left this list, and so have PR7-2, PR1-1 and C-24 item
6, reproduced at HEAD and fixed in `4eb1048`, `d6e14f3` and `b16177e`, and R15-2, fixed in `2fbd3d9`.
R8-P1-production-447 is reproduced at HEAD with no fix in this history, and C-24 item 16 waits for the owner's decision;
R10 is fixed in `e591ed3`, with `2e5c6f9`, both ancestors of this history's head since `part6-integration` was merged
into the head branch of pull request 18, and its tests pass at `59f5ab3`, so it has left this list (2026-12-20);
C-23, PR7-5, PR7-6, PR7-7 and S11-8 are still without their text. No finding of pull request 18 entered this list:
P18-1 to P18-7, P18-9 to P18-12 and P18-17 are each fixed with a regression test, P18-13 is a corrected description
with a test that pins the kept behaviour, P18-8, P18-14, P18-15 and P18-16 are false positives (P18-14 with a test
that pins the correct behaviour), and the inline threads of P18-8, P18-9 and P18-14 have our replies and are resolved
(2026-12-20); P18-11 to P18-13 and P18-15 to P18-17 have no inline thread. No finding of pull request 19 entered this
list: P19-1 and P19-2 are false positives and P19-3 is fixed with regression tests (2026-12-22); none has a thread.
C14, a cleanup, is applied in `0bd03ce`, so it has left this list (2026-12-22). No finding of pull request 23 entered
this list: P23-1 is fixed with a regression test, P23-2 is a recorded decision (ADR-044), and P23-3 to P23-5 are false
positives. Nor did one of pull request 24: P24-1, P24-2, P24-8 to P24-12, P24-15, P24-19 and P24-21
are false positives, and P24-3 to P24-7, P24-13, P24-14, P24-16 to P24-18 and P24-20 are fixed with regression tests (2026-12-28).
Nor did one of pull request 25: P25-1, P25-4 and P25-5 are fixed, P25-2, P25-3, P25-6 and P25-7 are false positives (2026-12-27).
Nor did one of pull request 26: P26-2, P26-3, P26-7, P26-9, P26-10, P26-15, P26-16 and P26-18 are fixed with regression
tests, P26-17 is the same as P26-16, and P26-1, P26-4 to P26-6, P26-8, P26-11 to P26-14 and P26-19 are false positives (2026-12-28).

| ID | Pull request | Reviewed | Why it is open | What closes it |
|---|---|---|---|---|
| C-24 item 22 | 1 | `fdbcf98` | NEEDS_REPRODUCTION; the text of 9 findings is in no source reached (GitHub, Graphify's review status and recall, the session records; tried on 2026-12-18) | The finding text (Graphify review page, sign-in) or a later review that raises it |
| C-23 | 7 | `9a29626` | NEEDS_REPRODUCTION; the text of 3 findings is in no source reached (GitHub, Graphify's review status and recall, the session records; tried on 2026-12-18) | The finding text (Graphify review page, sign-in) or a later review that raises it |
| PR7-5 | 7 | `71e9801` | NEEDS_REPRODUCTION; the text of 6 findings is in no source reached (GitHub, Graphify's review status and recall, the session records; tried on 2026-12-18) | The finding text (Graphify review page, sign-in) or a later review that raises it |
| R8-P1-production-447 | 7 | `ded77a4` | STILL_OPEN: reproduced at HEAD; fix pending. Writers with different temporary directories, or two OS users, lose each other's record updates; sharing the record lock between OS users loosens `assertPrivateDir`, which is the owner's decision | The owner's decision, then a fix with a regression test that fails on `1ec0dc8` |
| PR7-6 | 7 | `ded77a4` | NEEDS_REPRODUCTION; the text of 3 findings is in no source reached (GitHub, Graphify's review status and recall, the session records; tried on 2026-12-18) | The finding text (Graphify review page, sign-in) or a later review that raises it |
| PR7-7 | 7 | `e3ae177` | NEEDS_REPRODUCTION; the text of 5 findings is in no source reached (GitHub, Graphify's review status and recall, the session records; tried on 2026-12-18) | The finding text (Graphify review page, sign-in) or a later review that raises it |
| S11-8 | 7 | `81dd6bd` | NEEDS_REPRODUCTION; the text of 1 finding is in no source reached (GitHub, Graphify's review status and recall, the session records; tried on 2026-12-18) | The finding text (Graphify review page, sign-in) or a later review that raises it |
