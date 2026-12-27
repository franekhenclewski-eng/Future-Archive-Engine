# Cross-stage acceptance record (brief §17.7)

Stage III Part VI (global stage 4), package X20: the evidence for the cross-stage criteria of brief §17.7 (A–E), across
internal Stage 1 (global stages 1 and 2), internal Stage 2 (global stage 3) and Stage III (global stage 4). One row per
bullet of A–E, the bullet quoted as the brief words it, each with the evidence it rests on (E1–E8 below), the command
that produces it, the head it was run on, the output and the verdict.

**State of this record: draft.** It was written at `7beda4a` (2026-12-20), before X14, X19 and WP11 finished. No row
has been run for this record yet: every head, output and verdict cell says "pending: final head", and the command beside
it is the one that fills it. The final package of Part VI runs them on the final head and replaces each cell; a cell is
never filled from an older head. Nothing in this draft is a result.

**Verdict words.** Only these six, as everywhere in Part VI: PASS, PARTIAL, FAIL, NOT TESTED, SKIPPED, BLOCKED. A row
whose evidence is a document check passes only on the test output, not on the document's existence. A pending or
missing Graphify review or CI run is reported as it is, never as passed.

**Scope of the runs.** No ARCHIVE run and no change to `projects/` or `config/`. Renders use a scratch copy of
`testbeds/testbed-temporal-reference` (`FAE_PROJECTS_DIR=<scratch>/projects`), an output directory of their own and
`--audio none` (a film without a soundtrack, never approvable: no narration is made, scratch or otherwise).
`FAE_OPERATOR=claude-agent`; the scratch records are never committed. The equivalence base is `part6-xbase` (`204d120`
at this draft), the base of the X packages; the record names the exact commit used.

## Evidence (E1–E8)

| Id | Evidence | Command | Head | Output | Verdict |
|---|---|---|---|---|---|
| E1 | every guard and package test green on the final head; CI `static-and-unit` and `unit-heavy` for that head | `npm run check` (full suite, read to the end); `gh run list --commit <head>` | pending: final head | pending: final head | pending: final head |
| E2 | functional equivalence, base against head, on a branch that holds the base plus X7, X8, X9 and X18 only: equal runtime bundle hash (history entry), equal sha256 of every shot intermediate, equal video `framemd5` of the film, equal QC verdict; the head's contact sheet opened and described | in each tree: `cp -r testbeds/testbed-temporal-reference <scratch>/projects/` then `FAE_PROJECTS_DIR=<scratch>/projects FAE_OUTPUT_DIR=<scratch>/out-<base or head> FAE_OPERATOR=claude-agent npm run fae -- produce testbed-temporal-reference --quality draft --audio none`; compare with `ffmpeg -i <film> -map 0:v -f framemd5 -` and `sha256sum` | pending: final head | pending: final head | pending: final head |
| E3 | key identity: `visualShotKey` of every shot of ARCHIVE 001–003 and of every testbed, for every quality tier, with a fixed runtime hash, at the base and at the head; specs read, nothing rendered or written | in each tree: `npx tsx <coordination>/x8-keygate.mts "$PWD" > <scratch>/keys-<base or head>.txt` (the key-gate script of X8, kept with the Part VI coordination outside the repository; it takes the absolute path of the checkout and prints one line per key), then `diff <scratch>/keys-base.txt <scratch>/keys-head.txt` (empty) | pending: final head | pending: final head | pending: final head |
| E4 | protected state: no X package changed `projects/` or `config/`; the five production flags are `false` | `git diff --stat <base>..<head> -- projects/ config/` (empty, or each line explained by a non-X package); `npx vitest run tests/engine-contracts.test.ts` | pending: final head | pending: final head | pending: final head |
| E5 | performance: wall time of `npm run check` and E2's render times, base against head, each with the load average beside it (a time taken above load 2 is repeated or reported with its load) | `cat /proc/loadavg; time npm run check; cat /proc/loadavg` on each tree; the render stage's time from each E2 run's `timing.json` | pending: final head | pending: final head | pending: final head |
| E6 | cross-stage compatibility: imports, the production closure and Python edges, engine surfaces, data formats, environment variables, the generated map; engine compatibility | `npx vitest run tests/architecture.test.ts tests/architecture-production.test.ts tests/engine-surface.test.ts tests/data-formats.test.ts tests/env-registry.test.ts tests/engine-contracts.test.ts tests/architecture-map.test.ts`; `npm run -s fae -- engines` | pending: final head | pending: final head | pending: final head |
| E7 | the documents exist, are linked and agree with their structure: the three reviews, the register, this record, the overview with its generated map, the decision records | `npx vitest run tests/docs.test.ts tests/architecture-reviews.test.ts tests/architecture-map.test.ts tests/stage-numbering.test.ts`; `npx tsx src/cli/architecture-map.ts --check` | pending: final head | pending: final head | pending: final head |
| E8 | Graphify and CI for the final head: the review that names the head SHA, its findings classified (CLAUDE.md, "Graphify findings") and recorded in `docs/reviews/GRAPHIFY_LEDGER.md`; the CI runs for that SHA | the pull request's latest Graphify review and the SHA it names; `gh run list --commit <head>` | pending: final head | pending: final head | pending: final head |

## Criteria (17.7 A–E)

| Row | Bullet | Evidence | Command | Head | Output | Verdict |
|---|---|---|---|---|---|---|
| A.1 | "Stage I has been independently reviewed." | E7: [STAGE_I_REVIEW.md](STAGE_I_REVIEW.md), one section per §17.1 bullet | `npx vitest run tests/architecture-reviews.test.ts` | pending: final head | pending: final head | pending: final head |
| A.2 | "Stage II has been independently reviewed." | E7: [STAGE_II_REVIEW.md](STAGE_II_REVIEW.md), one section per §17.1 bullet | `npx vitest run tests/architecture-reviews.test.ts` | pending: final head | pending: final head | pending: final head |
| A.3 | "Stage III has been independently reviewed." | E7: [STAGE_III_REVIEW.md](STAGE_III_REVIEW.md), one section per §17.1 bullet | `npx vitest run tests/architecture-reviews.test.ts` | pending: final head | pending: final head | pending: final head |
| A.4 | "Major architectural responsibilities and boundaries are documented." | E7, E6: [FAE_ARCHITECTURE.md](FAE_ARCHITECTURE.md), the three stage sections, "Dependencies between the stages" and "Critical integration boundaries", with the generated map | `npx vitest run tests/architecture-map.test.ts` | pending: final head | pending: final head | pending: final head |
| A.5 | "Significant weaknesses have been identified and classified." | E7, E1: [CROSS_STAGE_WEAKNESSES.md](CROSS_STAGE_WEAKNESSES.md) (status and class of every row, the fifteen classes mapped) | `npx vitest run tests/architecture-reviews.test.ts` | pending: final head | pending: final head | pending: final head |
| B.1 | "Dependencies between all three Stages are understood and documented." | E6: the map's `stageDependencies`; the production closure and the Python edge table | `npx tsx src/cli/architecture-map.ts --check`; `npx vitest run tests/architecture.test.ts tests/architecture-production.test.ts` | pending: final head | pending: final head | pending: final head |
| B.2 | "Important contracts and integration boundaries are identified." | E6: engine surfaces, the data-format registry, manifest ranges | `npx vitest run tests/engine-surface.test.ts tests/data-formats.test.ts tests/engine-contracts.test.ts`; `npm run -s fae -- engines` | pending: final head | pending: final head | pending: final head |
| B.3 | "Duplicated or fragmented functionality has been evaluated." | E7: the register's class "Duplicated functionality" and its rows | `npx vitest run tests/architecture-reviews.test.ts` | pending: final head | pending: final head | pending: final head |
| B.4 | "Shared infrastructure opportunities have been assessed." | E7: [FAE_ARCHITECTURE.md](FAE_ARCHITECTURE.md), "Shared infrastructure and services" | `npx vitest run tests/docs.test.ts tests/architecture-map.test.ts` | pending: final head | pending: final head | pending: final head |
| B.5 | "Critical integration risks have been addressed or documented." | E7: [FAE_ARCHITECTURE.md](FAE_ARCHITECTURE.md), "Known risks and unresolved dependencies" | `npx vitest run tests/docs.test.ts` | pending: final head | pending: final head | pending: final head |
| C.1 | "All justified, authorized substantial improvements have been implemented." | E1: each package's tests in the full suite; the merge commits in [README.md](README.md), "Evidence labels" | `npm run check` | pending: final head | pending: final head | pending: final head |
| C.2 | "Major changes have documented technical reasoning." | E7: the decision records ADR-034–049 and the register's decisions | `npx vitest run tests/docs.test.ts` | pending: final head | pending: final head | pending: final head |
| C.3 | "Affected interfaces and contracts have been updated." | E6: the surface fixture, the registries and the map are current | `npx vitest run tests/engine-surface.test.ts tests/data-formats.test.ts tests/env-registry.test.ts tests/architecture-map.test.ts` | pending: final head | pending: final head | pending: final head |
| C.4 | "Existing functionality has been preserved or migrated appropriately." | E2, E3 | E2 and E3 commands | pending: final head | pending: final head | pending: final head |
| C.5 | "Unresolved improvements have explicit explanations and next steps." | E7: the register's deferred items (DF1–DF10) and open findings (CF1–CF16), each with its reason or owner | `npx vitest run tests/architecture-reviews.test.ts` | pending: final head | pending: final head | pending: final head |
| D.1 | "Relevant unit, integration and regression tests pass." | E1 | E1 command | pending: final head | pending: final head | pending: final head |
| D.2 | "Cross-Stage compatibility has been validated where applicable." | E6 | E6 command | pending: final head | pending: final head | pending: final head |
| D.3 | "No unexplained regressions have been introduced." | E1, E2, E3 | E1, E2 and E3 commands | pending: final head | pending: final head | pending: final head |
| D.4 | "Performance changes have been measured where relevant." | E5 | E5 command | pending: final head | pending: final head | pending: final head |
| D.5 | "Determinism and reliability have not been compromised." | E2 (equal `framemd5` and shot sha256 base against head), E3 | E2 and E3 commands | pending: final head | pending: final head | pending: final head |
| D.6 | "Existing production and repository restrictions remain respected." | E4, E3, E8 | E4, E3 and E8 commands | pending: final head | pending: final head | pending: final head |
| E.1 | "An updated Stage I–III architecture overview exists." | E7: [FAE_ARCHITECTURE.md](FAE_ARCHITECTURE.md) with [architecture-map.json](architecture-map.json) | `npx tsx src/cli/architecture-map.ts --check`; `npx vitest run tests/architecture-map.test.ts` | pending: final head | pending: final head | pending: final head |
| E.2 | "Major architectural changes are documented." | E7: [FAE_ARCHITECTURE.md](FAE_ARCHITECTURE.md), "Architectural changes implemented"; the changelog entries of Part VI | `npx vitest run tests/docs.test.ts` | pending: final head | pending: final head | pending: final head |
| E.3 | "Remaining technical debt and risks are visible." | E7: the register; the overview's debt and risk sections | `npx vitest run tests/architecture-reviews.test.ts` | pending: final head | pending: final head | pending: final head |
| E.4 | "Future dependencies and recommended improvements are identified." | E7: [FAE_ARCHITECTURE.md](FAE_ARCHITECTURE.md), "Known risks and unresolved dependencies" and "Recommended future improvements" | `npx vitest run tests/docs.test.ts` | pending: final head | pending: final head | pending: final head |
| E.5 | "Final repository state and validation evidence are recorded." | this record with the head SHA in every row; E8 | E1–E8 commands | pending: final head | pending: final head | pending: final head |

## What this environment cannot do, and the substitute

| Limit | Substitute |
|---|---|
| no GPU and four shared CPUs: an equivalence render of a whole testbed at final quality takes hours | E2 at draft quality; the bundle hash and the shot keys (E2, E3) carry the proof to the other tiers, and the row says which tier was rendered |
| CI has no Blender | the Blender steps run locally (Blender 5.0.1, CPU); CI runs their pure parts; the row names the local-only step |
| a Graphify review needs a pushed pull request | E8 is filled from the review of the pull request that carries the final head; until then it is "missing", never "passed" |
| the stage reviews are partly judgement | every judgement is labelled as one; every number has its command |
