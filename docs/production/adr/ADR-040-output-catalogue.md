# ADR-040. Output catalogue, immutable versions, record locking and output layout

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 7. No film changes: the register stage
adds files beside the film (a version directory, a preview, a poster, a catalogue), and the film in a version directory
is the working copy's own inode. What is new: every film that reaches the register stage becomes a numbered, immutable
**version** with a catalogue entry; a film is approved **by version**; a run is complete only once its film is
registered; and `fae catalogue` lists, shows, verifies and records deliveries of the versions.

## Problem

- A finished film existed only as the working copy `output/<id>/final/<id>[.<quality>].mp4`, which the next run of that
  quality replaces. The draft history (`archiveDraft`) kept copies of the last five drafts per quality and never a
  final, with no number, no status and no record outside `output/`, which does not survive the container.
- An approval was bound to the film of the **latest run**. After an approved final, one failed or interrupted draft run
  made that film impossible to approve again or deliver, although its bytes had not changed.
- Nothing recorded which outputs a production has, with what configuration, QC verdict, approval and deliveries, in a
  form that is committed and can be read in a later session.
- `HistoryEntry.output.file` is written relative to the working directory of the command that made it, so another
  directory (or another machine) could not find the film from the record.
- There was no review copy smaller than the film and no still of it.
- `production.json` had one writer discipline (the record lock of ADR-035); a second committed file per production
  needed the same one, without a second lock that could deadlock with the first.

## Alternatives

1. **Extend the draft history to finals.** Still copies of the film (twice the disk per version), still no identity,
   status or approval per copy, still nothing in git.
2. **A database for the catalogue** (SQLite). A new runtime dependency for a few kilobytes per version, not diffable in
   a pull request, and unlike every other record of the repository (JSON files).
3. **One committed JSON catalogue per production, and one immutable directory per version.** Chosen.

For the number of a version:

1. **Allocate at run start.** Every failed run would burn a number, and a version would exist before its film.
2. **Allocate in the register stage, under the record lock.** Chosen: a version is a film that was validated and that QC
   looked at.

For the film's bytes in a version:

1. **Copy.** A second copy of every film, for every version.
2. **Hard link, made read-only.** Chosen, with a verified copy where the filesystem has no hard links.

## Decision

### The catalogue file

`src/pipeline/catalogue.ts`. Schema `fae.catalogue/1`: `{ schema, project, nextVersion, entries[] }`.

| Production | File | In git |
|---|---|---|
| any production | `projects/<id>/catalogue.json` (through `projectDir`, so `FAE_PROJECTS_DIR` applies) | committed |
| a protected production (`PROTECTED_PRODUCTIONS`) | `output/<id>/catalogue.local.json`, the same schema | no |
| its approved finals | `projects/<id>/catalogue.json` as well (`approvedFinals`) | committed |

A run of a protected production therefore never adds a tracked file to its directory: its drafts, previews and finals in
review stay in the local file, and `fae catalogue` labels it `local`. When one of its finals is approved, that entry is
written to `projects/<id>/catalogue.json` too, in the same update (atomically, under the record lock, before the local
file), so the approved version's hash is in git and outlives the container. The committed file holds nothing but finals
that were approved, those a later approval superseded included, and changes only with them: an approval, or a delivery,
receipt or confirmation of one. `readCatalogue` reads both files, and either can be the older one (an earlier commit
checked out, a container that had less). A version both have is read with nothing lost that either records: the status,
its history and the approval come from the file with the longer history; every delivery of either is there, each as the
file that records its retrieval further has it (`failed` last; of two in one state, the later one), because a receipt or
a confirmation changes a delivery in place. The rest is the local file's. Decided on 2026-12-22 as P6-O2 recommended
([../../engine-evaluation/PART6_DECISIONS.md](../../engine-evaluation/PART6_DECISIONS.md)), together with its other two
answers: a preview and a poster are derived for those films and stay outside git, and the films never carry `fae_*` MP4
tags (the validator refuses the opt-in). No approval was made for this decision: no protected production has a committed
catalogue yet. A catalogue holds hashes and paths only, about 3–5 KB per version. Every stored path is relative to the output
directory with `/` separators (`storedPath`, `resolveStoredPath`, which refuses an absolute path, a backslash, a drive
letter or `..`: a committed file may come from anywhere), and nothing in an entry names a local directory.

An entry is one version:

- **Identity** (immutable): `id` (`<project>@v<version>`), `version`, `project`, `title`, `archiveNumber`, `runId`,
  `resumeOf`, `createdAt` (run start), `completedAt` (the film's validation), `outputRoot` (how the output directory was
  named, as records write it: shown, and the directory `fae catalogue verify` looks for the version's files in).
- **Configuration** (immutable): `quality`, `profile`, `renderConfig` (null until the render configuration package
  writes one), `downgrades`, `shots[]` (environment, backend, frames, render key, the intermediate's SHA-256),
  `specHash`, `scriptApproved`, `narration`, `audio`, `engine`, `encoder`, `blender`.
- **Outputs** (immutable but for `present`): `outputs[]` with kind, path, SHA-256, size and, for media, container,
  codec, profile, size, frame rate, duration, frame count, audio, colour tags and the summary of its validation;
  `missing[]` (a derived file that could not be made, with the reason); `manifestSha256`; `qc` (status, production
  readiness, the SHA-256 of the version's own QC report, the QC engine).
- **Mutable, each under its own rule**: `status`, `statusHistory` (append-only), `approval` (recorded once),
  `deliveries` (append-only; a delivery changes only its retrieval), `outputs[].present`, `retention`.

### Statuses

`VERSION_TRANSITIONS` is the whole table; `transitionVersion` refuses anything else (`IllegalVersionTransitionError`) and
appends `{ from, to, at, by, reason }` to `statusHistory`.

| From | To |
|---|---|
| (new) | `review`, `qc-failed` |
| `review` | `approved`, `superseded` |
| `approved` | `superseded` |
| `qc-failed` | `superseded` |
| `superseded` | (none) |

A film QC failed is registered too, as `qc-failed`: the evidence is kept and it can never be approved. A new version of
a quality supersedes the older versions of that quality that are in review (unless it failed QC itself) or `qc-failed`.
An approved version is superseded only by the approval of another. A version is **pinned** when it is approved or has
any delivery.

### Every write is checked

`updateCatalogue(id, mutate)` is `updateRecords` of `src/pipeline/production.ts`: the record lock, both files re-read,
one synchronous mutation, atomic writes, the catalogue first and the record second (a crash in between leaves a
catalogue entry the record does not name, which `fae catalogue verify` reports, never the reverse). There is one lock
and one API, never nested: a caller that already holds the record lock (`updateRecordsSync` in `fae approve`) wraps its
change in `checkedChange` instead of calling `updateCatalogue`.

Before anything is written the change is compared with what was on disk (`assertCatalogueChange`). A refused change
writes nothing:

- an immutable field that changed throws `CatalogueImmutableFieldError` naming the field
  (`entries[0].outputs[3].sha256`);
- entries are never removed, replaced or reordered, and `nextVersion` never goes down;
- a status changes only along the table, each change recorded in the history, whose last entry is the status;
- an approval is recorded once, and only with an `approved` transition;
- deliveries are append-only; a retrieval only moves forward (`not-tested`, `staged`, `sent`, `automated`,
  `user-confirmed`) or to `failed`, and nothing leaves `failed`;
- no invariant that held may be broken (`CatalogueInvariantError`).

A catalogue is read whole or not at all: an entry whose fields are not of their type (a list of outputs that is not a
list, a QC record without its production readiness, a delivery without its files, an entry of another production) makes
the read fail with the entry and the field named, and `fae catalogue check` reports it. An appended entry is checked the
same way before it is written.

### Registering a version

`registerVersion(input)` is called by the register stage (`src/pipeline/stages/register.ts`) once the film has passed its
validation (ADR-039) and QC has run. The record lock is never held while files are made:

1. **Under the lock** (milliseconds): the number is reserved and written at once. It is the highest of `nextVersion`,
   every entry's version plus one, every directory in `outputs/` plus one and every version `production.json` names plus
   one, so a number is never used twice, even after a directory, an entry or a whole catalogue was lost (the local
   catalogue of a protected production goes with `output/`; its record and its approved finals stay). A run registers once, and only a run id
   that is a plain name (letters, digits, `.`, `_`, `-`, no `..`): the id names the temporary directory.
2. **Without the lock**: the version is built in `outputs/v<NNNN>-<quality>.tmp-<runId>/`, every file made read-only,
   and the directory renamed to `outputs/v<NNNN>-<quality>/`. A directory of that name is never overwritten
   (`VersionExistsError`, a permanent error; the reserved number stays a gap).
3. **Under the lock**: the entry is appended with its first transition, and the versions it supersedes change status.
   Two runs of one quality can append in the other order than they reserved; the older version then ends as it would
   have in order: superseded when it failed QC, or when it is in review and the newer one was registered in review.

Afterwards the bytes of old versions are pruned (below). A crash between 1 and 3 leaves a gap in the numbering, and
perhaps a directory without an entry: an **orphan**, which `fae catalogue verify` reports and nothing adopts.

The version directory is flat, and its `manifest.json` (schema `fae.output/1`) has the format of a delivery package, so
`verifyDelivery` checks it unchanged:

| File | What |
|---|---|
| `<id>-v<NNNN>-<quality>.mp4` | the film: a hard link of the working copy |
| `<id>-v<NNNN>-<quality>.srt` | its captions (a copy), when there are any |
| `<id>-v<NNNN>-preview.mp4` | the preview, half the film's size (`preview-h264@1.0.0`) |
| `<id>-v<NNNN>-poster.png` | the poster, one full-size frame (`poster@1.0.0`) |
| `<id>-v<NNNN>-master.mov` | the editing master (`master-prores@1.0.0`), when the run made one (ADR-042): a hard link, like the film |
| `qc-report.json`, `qc-report.md` | the run's QC report as the version holds it: the film named by its file name here (`<id>-v<NNNN>-<quality>.mp4`), each preview by its file name, no local directory in any other text of the report (a check's detail or data, a key of its data included) or the Markdown, and another file named by the film's path with more after it (`<film>.partial`) left as it is (`writePackagedQcReport`, since X19 O4; before, copies with the film's absolute local path) |
| `contact-sheet.jpg`, `thumbnail.jpg`, `waveform.png` | copies of the run's QC previews, those present |
| `render-report.json`, `render-config.json`, `characters.json` | the records of the run's journal, when present, with no local directory in any text (the reason a shot fell back from Cycles names the Blenders tried, which can be in a home directory); `characters.json`: how the run's characters were prepared, ADR-045 |
| `validation.json` | the validations of the film, the preview, the poster and the master |
| `manifest.json` | the version, run, quality, spec hash, engine, encoder, downgrades, the four states, the limitations and every file with its SHA-256 and size |

**The film and its master are linked, everything else is copied.** The compose stage always writes a new file and renames
it over the working copy, so the version keeps its inode when a later run replaces the working copy (measured: see "Evidence").
A hard link shares its inode with every other link, so:

- every file of a version is made read-only (`chmod a-w`); the mode belongs to the inode, so it also protects the
  working copy and a delivery package that links the same film, while a rename over the working copy still works. The
  mode stops other users only: a process running as root (the cloud containers do) writes into a read-only file, so
  there the protection is the rename-replace rule below and the re-hash of `fae catalogue verify`;
- the rule for `output/<id>/final/` is **rename-replace only**: nothing may open a film there and write into it;
- `fae catalogue verify` fails a version file that became writable or whose bytes changed;
- where the link fails with `EXDEV`, `EPERM`, `ENOTSUP`, `EOPNOTSUPP` or `EMLINK` (another device, a filesystem without
  hard links, too many links) the film is copied, the copy's SHA-256 is compared with the film's, and the output records
  `linked: false`. Any other error is an error.

The register stage refuses a film whose SHA-256 is not the one the compose stage validated. That SHA-256 is read from
the run journal (`runs/<runId>/validation.json`); when the journal does not have it, the stage logs a warning that the
film was not compared, and registers it.

**The preview and the poster** (`src/pipeline/derive.ts`): `derivePreview` and `derivePoster` encode with the presets of
ADR-039 and validate the result at once (`validateVideo`, every stream decoded). The poster is the frame at 40 % of the
film; the register stage passes `delivery.poster.at` (seconds) when a spec carries it, a field the spec schema gains
with the quality-modes package (ADR-042). A derived file that cannot be made or fails its validation is removed,
recorded in `missing[]` with the reason and logged as a warning: the film is registered all the same.

### Pruning

`pruneVersionBytes` keeps, per quality other than final, the directories of the newest five versions
(`DRAFT_HISTORY_KEEP`). An older one that is not pinned is first marked `present: false` under the lock, then removed;
its entry stays. **Finals are never pruned**, and neither is a pinned version of any quality.

### Completion evidence

`REQUIRED_EVIDENCE` (`src/pipeline/evidence.ts`) is now `qc`, `video`, `registered`: a run that reaches its end without a
registered version ends `failed` with `evidence missing: registered` (ADR-035). The register stage records
`evidence.registered` (the version number), `output.version` and `output.path`, the film's path relative to the output
directory, which `fae approve` prefers to `output.file`.

The draft history is no longer written: the version directory is the copy. `listDrafts` still reads an existing
`output/<id>/history/`; `archiveDraft` is deprecated and has no caller.

### Approving a version

`fae approve <id> film [--version=<n>]` (`src/cli/commands/approve.ts`) approves a catalogue version: the one named, or
the newest final in review (with none in review, the approved version, which changes nothing). It needs:

- a production phase that allows approvals (ADR-035), under the project's run lock, taken without waiting: a run in
  progress refuses the command, naming the run;
- status `review` (an approved version reports its approval again and changes nothing);
- final quality; QC not failed; production readiness not blocked; no creative review that requested changes;
- for a film with characters that is not pinned to legacy locomotion: a verdict of QC 2.6.0 or later, the first with the
  `foot-contact` check ([FOOT_CONTACT.md](../../FOOT_CONTACT.md#production-qc-foot-contact));
- a passing validation of the film, and the film on disk with the registered SHA-256.

The version becomes `approved` with `{ by, at, hash, note }`, the version approved before it becomes `superseded`, and
`approvals.film` in `production.json` (still the single slot) is bound to the version's SHA-256, all in one record
update. Because the approval belongs to the version and not to the latest run, an approved version stays approved and
deliverable after any later run, failed or not. A production without catalogue versions is approved as before, by its
last film.

### Verifying

| Command | What it does | Exit 1 |
|---|---|---|
| `fae catalogue verify <id> [v<n>] [--decode=strict\|qc\|none]` | re-hashes every output (streaming), in the output directory the version was registered in (`outputRootOf`: its `outputRoot` when that is a directory of the checkout, also as the system resolves it, else this run's); checks that every file is read-only; validates the film, preview, master and poster against the recorded SHA-256; checks the directory against its manifest and the manifest against its recorded SHA-256; reports orphans and entries the record does not name; updates `present` | a changed, writable or invalid file, a missing film of the version named, a broken invariant |
| `fae catalogue verify-file <file> [--manifest=<manifest.json> \| --sha256=<sha>]` | checks a retrieved copy against the manifest it came with or a given SHA-256, and decodes every stream | a mismatch or a decode error |
| `fae catalogue check [<id>]` | the invariants of the catalogue files: every entry readable, versions and runs unique, `id` matching, `nextVersion` above every version, a known status that the history ends at, at most one approved | any problem |

A verification **never repairs by rewriting a hash**. A missing file (pruned, or made in another container) is reported
and `present` set to false; it is not a failure unless it is the film of the version asked for.
`tests/catalogue.test.ts` runs the invariants over every committed catalogue, so `npm run check` fails on a broken one.

**Two machines.** The catalogue is committed, so two machines can each register version 3 of one production, and git
merges two entries with the same number. Run ids stay unique; `fae catalogue check` reports the collision. Resolving it
is a manual step on the machine that has the bytes: give the later entry the next free number (`version`, `id`, the
directory name and the paths of its outputs) and raise `nextVersion`. The hashes are not touched. Nothing does this
automatically.

### Deliveries, receipts and confirmations

The catalogue keeps what the delivery package of ADR-041 will write:

- `recordDelivery` appends a delivery to a version in review or approved: id `<transport>:<time>:<6 hex>`, its files
  with their hashes, its location, retrieval `not-tested` (or `staged`).
- `fae catalogue receipt <id> v<n> --delivery=<id> --sent-sha256=<sha>` records what the sending side observed: `sent`
  (the hash must be one of the delivery's files), `automated` (a retrieval checked by a program) or `failed` (with the
  reason). `automated` counts as a verified retrieval (an approved version with one is `delivered`), so it needs the
  manifest check and the full decode recorded as passed (`--manifest-verified --decode-ok`); a check that failed is
  recorded as `failed`.
- `fae catalogue confirm <id> v<n> --delivery=<id> --note "…"` records that a person retrieved and played the film
  (`user-confirmed`), by whom and in their words; with `--sha256` of their copy, whether it matches. A copy that matches
  no file of the delivery is a failed retrieval.

Receipts and confirmations take the record lock only, so they work while a run is in progress.

### Films made before the catalogue

`fae catalogue backfill <id> [--dry-run]` makes entries for the films `production.json` recorded before the catalogue.
It is opt-in, never automatic, and refused for the protected productions. A backfilled entry has no version directory:
it names the recorded file, `present` as found on disk, and `unknown` for what the record did not keep. The final film
`approvals.film` names (the newest final run with that SHA-256 whose QC passed or warned) becomes the approved
version, also when later final runs follow it. Versions are numbered after every version the record names. A dry run
applies the same change to a copy and writes nothing.

### Locks

| Lock | Held by |
|---|---|
| the project's run lock (`output/<id>/.run.lock`) | a run; `fae approve`, `fae catalogue verify` and `fae catalogue backfill`, which refuse while a run holds it |
| the record lock (ADR-035) | every write of `production.json` and of the catalogue, for one synchronous mutation |

`registerVersion` takes no run lock: it is called inside a run, which holds it. `fae catalogue list`, `show`,
`verify-file` and `check` only read.

### Output layout

```
output/<id>/
  final/<id>[.<quality>].mp4 + .srt     the working copy (rename-replace only)
  qc/                                   the last run's QC files
  outputs/v0007-final/                  an immutable version (flat, read-only, verifiable by verifyDelivery)
  outputs/v0007-final.tmp-<runId>/      a version being built (an orphan after a crash)
  catalogue.local.json                  the catalogue of a protected production (its approved finals are committed too)
  history/<quality>/<runId>/            the draft history: read, no longer written
```

## Consequences and limits

- A run that reaches the register stage always makes a new version, also when its film has the same bytes as the one
  before (a deterministic encode): versions are runs' results, not distinct byte strings. X19 saw it (its R1b, a cached
  repeat of a draft in a second output directory on the same projects tree, registered v0004 with R1's bytes and
  superseded v0001); this is the design, not a defect: the new version records the run that made it.
- Two output directories on one projects tree (a scratch `FAE_OUTPUT_DIR` beside `output/`) share one catalogue.
  `fae catalogue verify` looks for each version's files in the directory it was registered in when its `outputRoot` is
  a directory inside the checkout, so neither output directory marks the other's versions not present (X19 O5; before,
  it looked in this run's output directory only and flipped their `present` flags). A root recorded as
  `$FAE_OUTPUT_DIR` names whichever directory the variable names now: such versions are still looked for in this run's.
  `fae approve` and `fae deliver` look for a version in the same place as `verify`; the package of a delivery is made
  in this run's output directory. The pruning and `fae clean` handle only the versions registered in this run's output
  directory: they neither count nor change those of another one, which prunes its own. (Before the fix of P19-3, in the
  Graphify ledger, these four resolved every version in this run's directory: `approve` and `deliver` refused a version
  that `verify` had just found, and the pruning marked another directory's drafts not present while their files stayed.)
- The extra disk of a version is the preview, the poster and the copied reports; the film costs nothing while the
  working copy or another version links it, and its full size afterwards. Finals accumulate until a person removes them.
- The version directories live in `output/`, which does not survive the container. The catalogue then lists versions
  whose files are not present; `fae catalogue verify` records that, and such a version cannot be approved.
- Options of `fae catalogue` and `--version` of `fae approve` are written `--name=value`. Written with a space they are
  refused with that hint, never read as another argument.
- `fae status` does not show versions (`fae catalogue show <id>` does). `fae deliver` does not build its package from
  a version yet: that is the delivery package's (ADR-041). Removing orphans (`fae clean --versions`) is the admission
  and cleanup package's (ADR-043).
- Publishing is a check that the target does not exist followed by one rename. A rename onto an **empty** directory
  that appeared between the two succeeds on POSIX; a non-empty one is refused. Only another process writing into
  `outputs/` by hand can create that case: version numbers are reserved under the lock.
- Windows is not supported: hard links and the locks rely on POSIX behaviour.
- `fae retitle --rename` refuses a production whose catalogue has a version, and moves nothing: entries are immutable,
  and their ids, their paths, the version directories and the deliveries made of them name the old id. Retitle it
  without `--rename`: the id stays and the title changes. (A directory not named after its spec's id, such as a copy, can
  still be moved to that id: its versions name it already.) A production without versions is renamed holding its run lock
  and its record lock. A run in progress refuses the rename, also one started with another `FAE_OUTPUT_DIR`: its lock is
  in that directory, so it is told by its `running` entry in `production.json` and its process (`runsInProgress`). A run
  on another machine that shares the project directory, or in another PID namespace, cannot be told that way and is not
  refused. A step that fails (a write, a move across file systems) is undone with those before it. A process killed in
  between undoes nothing, but the files are written before anything is moved, so running the command again finishes it,
  also between the last two steps, the moves of `output/<id>` and of `projects/<id>`: an output directory already under
  the new name counts as moved when its `state.json` names the old id, and is refused as another production's otherwise.
  The state of a renamed production is read under its new id (`loadState`). (Until 2026-12-22 the rename moved a
  production with versions too, and its catalogue was then refused on read.)
- The register stage compares the film with the validated one only through the run journal (above). Carrying the
  SHA-256 in the run context belongs to the compose stage's package.

## Evidence

- `tests/catalogue.test.ts`: the transition table; allocation under two processes; the publish that never
  overwrites; the link fallbacks; the crash gap and the orphan; immutable-field refusals that write nothing; pruning and
  pinning; verification of changed, writable and missing files; the protected productions' local catalogue, and their
  approved finals committed on approval and by nothing else (2026-12-22); the invariants of every committed catalogue; backfill; deliveries, receipts and confirmations; the commands. Added by
  the package's review, each failing on the code before its fix: a run id that is not a plain name refused before
  anything is made or removed; versions appended out of order ending as in order; numbering after every version the
  record names when the catalogue was lost; a backfilled approval kept on its version when a later final run follows;
  an entry of the wrong shape refused on read, by `fae catalogue check` and when appended; an automated receipt refused
  without the manifest check and the decode.
- `tests/derive.test.ts`: a preview of half the size with every frame and the audio, a silent preview, an
  invalid preview or poster removed with its reason, the poster's frame time.
- `tests/approve-version.test.ts`: approval by version, the superseded approval, every refusal with nothing
  written, an approved version after a failed draft run, a production without versions, the run lock.
- `tests/register-stage.test.ts`: the register stage on a film the compose stage made from test patterns: the output
  record (`version`, `path`), the evidence, the entry, a film that changed after its validation refused, a QC-failed
  film kept, a second run beside the first, the chain of resumed runs, the warning when the journal has no SHA-256 of
  the validated film.
- `tests/pipeline-run.test.ts` (needs Chromium and ffmpeg, skipped without them): a whole draft run of a scratch copy of
  `testbed-temporal-reference` ends `running → succeeded` with version 1 registered, the film, the preview (540×960)
  and the poster (1080×1920) validated, every file read-only, the film the working copy's inode, and
  `fae catalogue verify` with a strict decode passing.
- Measured on a scratch copy of the same testbed, two draft runs one after the other: version 1's film kept its inode,
  link count and modification time when the second run replaced the working copy; version 2 shares the new working
  copy's inode; version 1 became `superseded`; `fae catalogue verify` reported 11 of 11 files matching for both, and
  `fae catalogue check` every invariant holding.

## Differences from the plan

- **Options.** The plan writes the options of `fae catalogue` and `fae approve --version` with a space. The argument
  parser reads an unlisted option's next word as an argument, and its list of options that take a value belongs to
  another package, so these options are `--name=value` until they are added to that list.
- **The run lock** is taken by the commands, not inside `verifyVersion` and `backfill`: a library function called from a
  run would otherwise wait for its own lock.
- **`outputRoot`** is the output directory as records name it, not its real path: a committed file holds no home path.
  `verify` honours it only inside the checkout, by its name and as the system resolves it, so a link in the checkout
  to a directory outside it is not followed (a committed catalogue may come from anywhere: it never points a
  verification at a directory outside it).
- **`fae catalogue check`** is a subcommand of its own beside `verify`: it reads the files only and needs no output.
- **A derived file that fails** does not fail the registration (the plan does not say): the film is the product, and
  the entry records what is missing.
- **Approving an approved version again** is not an error: it reports the approval there is.
- **`fae catalogue confirm --by`** defaults to the operator name of the session (`FAE_OPERATOR`), as every other
  approval: a committed catalogue holds no personal name unless the person gives one.
- **A backfilled entry** names the recorded working copy; when a later run has replaced that file, verification reports
  it missing, not changed.
- **`renderConfig`**, the frames library's manifest hashes and the mandatory `render-report.json` and
  `render-config.json` are recorded when present; the packages that write them make them mandatory.
- **`derivePreview(film, out, facts)` and `derivePoster(film, out, facts, at)`** take the output file and what the film
  is (its size, frame rate, length and soundtrack), which their validation needs; the plan names only the film and the
  preset or the time.
- **A register-stage test without a renderer** (`tests/register-stage.test.ts`) was added to the plan's list: the whole
  run test needs Chromium and is skipped in CI, and the stage would otherwise have no test there.
