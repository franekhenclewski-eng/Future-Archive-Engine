# ADR-041. Delivery by catalogue version, delivery transports and retrieval verification

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 10. No film changes and no ARCHIVE output
changes: a delivery package is made beside the version directory, from its files (hard links), and a production without
catalogue versions keeps batch 1's package of its last film. What is new: `fae deliver` packages a **catalogue version**
into a new, never rewritten directory; three **transports** stage it (`local`, `outbox`, `github-artifact`); the
catalogue records each delivery as `staged`, and only a receipt (`sent`, `automated`) or a person's confirmation
(`user-confirmed`) moves it on; CI gets a manual `delivery` job and a home for the Chromium-gated tests.

## Problem

- Batch 1's `deliver` packaged the **last run's** film into `delivery/<quality>-<runId>/` and, delivered again, removed
  that folder and copied anew. Two deliveries of one film (two transports) rewrote the first package, so a recorded
  `manifestSha256` stopped matching the package it named.
- It took no lock: a run that composed over the film while the package was made was caught only by a hash check, and
  any other writer under `output/<id>/` could interleave.
- Since ADR-040 a film is a numbered, immutable **version**. A delivery has to name the version it delivers, not "the
  last film", and an approved version must stay deliverable after a later failed draft run.
- A film on a cloud container or a CI runner is not on the person's machine. Nothing said so: a printed path read like
  a delivery. There was no way to hand a film to the person from an agent session, and no record of what reached them.
- The public repository's draft-film job uploaded films as workflow artifacts anyone signed in can download
  (`docs/security/PUBLIC_REPOSITORY_SECURITY.md`, finding 11, owner action O5).
- CI has no Chromium for vitest, so every Chromium-gated test was skipped there, and its evidence came only from local
  runs.

## Alternatives

For the package of a version:

1. **Rewrite `delivery/<quality>-<runId>/` as batch 1 did.** Breaks every recorded manifest hash on a second delivery.
2. **Deliver the version directory itself.** It holds no spec, script, configuration, states or README, and a transport
   would have to stage files from a directory other writers' checks depend on.
3. **A new package directory per distinct content, from the version directory's files, never rewritten.** Chosen.

For where a film goes:

1. **One transport per environment, chosen automatically.** A cloud container would silently pick something; a CI run
   has no person to hand it to.
2. **Named transports with an availability check before anything is written.** Chosen.
3. **Paid storage, GitHub Releases or LFS for video.** Refused: paid services, or video in git.

## Decision

### The package of a version

`deliverVersion(id, {version, transport, target})` (`fae deliver <id> [--version=<n>] [--transport=<t>]
[--target=<x>]`):

1. The transport's availability is checked first; one that cannot deliver here is refused before anything is built or
   written (`TransportUnavailableError`). A target without a transport is refused.
2. Under the project's **run lock**, taken at once (a run in progress fails the command, naming the holder, as every
   writer under `output/<id>/` does, ADR-035; the id is checked to be a plain name before any directory is made for
   it): the production's phase must allow `deliver` (not in production, not
   retired), and the version must be in review or approved (`assertVersionCommandAllowed`), with its film present. A
   backfilled entry (no version directory) is refused.
3. The version directory must still be what was registered: `verifyDelivery` on it is clean (nothing missing, changed
   or extra) and its `manifest.json` has the registered SHA-256.
4. The package: `delivery/v<NNNN>-<UTC time>-<6 random hex>/`, a name that is new for every package. It holds the
   version's files as **hard links** (a copy verified by SHA-256 where the filesystem has none), the version's
   manifest as `version-manifest.json`, the spec and the configuration as they are now (`project.json`, `script.md`,
   `config-series.json`, `config-engines.json`), the run's `timing.json` when it is that run's, `audio-report.md`,
   `states.json`, `README.md` and `manifest.json` (schema `fae.delivery/1`). Every file is made read-only, and the
   directory is built under a temporary name and renamed into place; an existing target is never overwritten.
5. **Reuse.** The package's content key is `hashOf('stable-strict', …)` (ADR-049) of the version's manifest hash, the
   spec's and the configuration's hashes, the timing file's, the four states and the limitations. An existing package
   of the version is reused only when its manifest carries the same schema, version and key, its file list is exactly
   the one these inputs make (every name, SHA-256 and size, computed before anything is looked at), **and**
   `verifyDelivery` passes on it unchanged. The key alone is a claim the package makes about itself: a package whose
   files and `manifest.json` were both rewritten keeps its key and passes the re-hash, but not the file list. Otherwise
   a new package is built beside it: a changed package is neither reused nor repaired. The package's own files are
   written as new files only (never through an existing name, which could be a hard link of a version file).
6. With a transport: the transport stages the package, and the catalogue records the delivery
   (`recordDelivery`, ADR-040) as `staged`, with the package directory, the package manifest's SHA-256, the staged
   files (relative paths and hashes), where they are, and a note naming anything blocked or refused.

The default version is the approved one (with a version directory), else the newest in review. Without a transport the
package is built and nothing is recorded as a delivery.

A production whose catalogue has no version directory (films made before the catalogue, or only backfilled entries)
keeps batch 1's package of its last film, unchanged except that it now takes the run lock too. A production with
versions, none of them in review or approved (all superseded or QC-failed), is refused: `deliver` is guarded by the
version's status (ADR-035), and batch 1's package of that film would bypass it.

`fae deliver --verify <dir>` re-hashes any package against its `manifest.json`. A version package's media (the film,
the preview, the poster, a master) are also validated with every stream decoded and their SHA-256 compared
(`retrievalCheck`, `verifyFile` of ADR-040); when the manifest names the film, that film must be among the files
checked. When the catalogue has a `local` delivery of exactly that package, still `staged` or `sent`, and `local` is a
transport here, a clean check is recorded as `automated` with what was checked, and only when the package's
`manifest.json` is the one the delivery recorded (its SHA-256). A `local` delivery of the package that recorded another
manifest means the package changed after it was delivered: the check fails (exit 1) and nothing is recorded.

### Transports

| Transport | Where | What it stages | Limit | Status |
|---|---|---|---|---|
| `local` | the person's machine | the package where it is (nothing copied) | none | **NOT TESTED** (no Mac attached). Refused on a cloud container (`CLAUDE_CODE_REMOTE` set) and on a CI runner (`GITHUB_ACTIONS=true`): a file there is not on the person's machine |
| `outbox` → `claude-file` | an agent session | `output/<id>/outbox/v<NNNN>-claude-file-<6 hex>/`: the preview, the poster, the film, `manifest.json` (hard links) | unknown, measured in scenario H; a refusal of the film is recorded `failed` with the limit and the film is never split | executable today, agent-mediated (`docs/production/SCENARIO_H.md`) |
| `outbox` → `claude-artifact` | an agent session | `output/<id>/outbox/v<NNNN>-claude-artifact-<6 hex>/`: the preview and the poster, and an `index.html` that labels the preview as a preview | 32 MiB a file (`publish_files`); never the film | **NOT TESTED** (candidate) |
| `github-artifact` | CI (the `delivery` job) | a private repository: the whole package; a public one: `manifest.json` and `qc-report.json` only | none a short film reaches | **BLOCKED (public repository)** for the film until the owner decides on public film artifacts |

The outbox must be inside the repository working directory (an agent's file tools send files from there): it is
refused when `FAE_OUTPUT_DIR` points outside it, comparing real paths, so a symbolic link does not take it outside. An
outbox directory is new for every delivery and never rewritten.

`github-artifact` reads the repository's visibility from `FAE_REPOSITORY_PRIVATE`, which the workflow sets from
`github.event.repository.private`; anything but `true` is public.

### What is printed and what is recorded

- A transport never claims a delivery. The CLI prints `staged for <transport>[/<target>]; retrieval not verified`,
  never "available for download".
- `fae catalogue receipt … --sent-sha256=<sha>` records `sent` (the sending side observed the send, ADR-040); with
  `--state=automated --manifest-verified --decode-ok` a program's retrieval check; `--state=failed` with the evidence.
- Only `fae catalogue confirm … --by=<who> --note="…"` records `user-confirmed`: the person opened and played it.
- Scenario H is PASS only with a `user-confirmed` delivery of a **final-tier** version whose sending-side checks passed.
  A draft is the rehearsal.

### CI

- `workflow_dispatch` gains a boolean input `delivery` (default false). It reaches `if:` conditions only.
- A `delivery` job (`if: github.event_name == 'workflow_dispatch' && inputs.delivery`, after `integration-render`):
  validates the id against `testbeds/<id>/project.json` (a testbed only, never an archive), produces a draft with
  scratch narration, delivers it with `--transport=github-artifact`, verifies the package (re-hash and full decode), and
  uploads:
  - the film package **only under `if: github.event.repository.private`**, exactly that condition, until the owner
    decides on public film artifacts; only a later change after that recorded decision may widen it;
  - otherwise only the package's `manifest.json` and `qc-report.json` (`if: ${{ !github.event.repository.private }}`);
  - the delivery record (the `--json` output: ids, hashes, relative paths; no film);
  - the QC report with `if: always()`; every artifact with `retention-days: 7`.
- `draft-film` does not run on a delivery dispatch (`&& !inputs.delivery`), and its QC report is also uploaded after a
  failure (`if: always()`, named by the run id, no input in it). Since 2026-12-22 that report is all it uploads: the
  film and the QC directory with its previews no longer leave the runner. `tests/ci-workflow.test.ts` (rule
  `publicUploads`) refuses, in every workflow, an upload of anything but reports, logs and stills named as files, unless
  it runs under exactly `if: github.event.repository.private`.
- Concurrency: `group: ci-${{ github.event_name }}-${{ github.ref }}`, `cancel-in-progress` only for a push that is not
  to `main`: a manual run and a run on `main` always finish.
- `integration-render` validates every `projects/*/project.json` and `testbeds/*/project.json` (the spec files, so a
  testbed without one is no production), and gives the Chromium-gated test files their CI home: after the runtime
  bundle is built it checks that Chromium and ffmpeg's flite filter are there, runs the files, and fails when the JSON
  report shows a skipped test. The Blender-gated file stays out (no Blender on the runner).
- `tests/ci-workflow.test.ts` checks all of this (additions only; no earlier assertion relaxed), with negative controls
  for a widened, alternative or extra film upload.

Retrieval of a CI delivery: `scripts/fetch-delivery-artifact.sh <run id> <new dir>` lists the run's artifacts, downloads
each, compares its SHA-256 with the API digest, unzips it into a new directory, and checks it (a film package:
`deliver --verify`, `catalogue verify-file`, the frame at 50 %; the manifest only: the QC report against the manifest,
BLOCKED (public repository)).

## Consequences and limits

- A delivered package never changes; deliveries of a version that change nothing share one package. Disk: a package is
  mostly hard links of the version directory (its own files are a few kilobytes).
- `local` cannot be exercised from a cloud session; its retrieval is NOT TESTED until a Mac runs it.
- The `claude-file` card size limit is unknown: scenario H's final film (2,259,547 B) and poster (1,299,976 B) were
  accepted, so the limit is above that; a larger film would measure it.
- `claude-artifact` is NOT TESTED: whether the publish tool takes binary video, and whether the viewer plays it.
- The CI delivery is recorded in the runner's catalogue, which ends with the runner; the uploaded delivery record and
  the fetch script's output are the evidence. A final-tier CI delivery would need the speech models on the runner: not
  assumed.
- An outbox directory is not removed when its send is confirmed; `fae clean <id> outbox` (ADR-043) removes it. It
  matches a directory `v<NNNN>-<target>-<6 hex>` to the send whose `location.path` names it, and removes it once that
  send, or the latest send of the version to the same target, is `automated` or `user-confirmed`; a directory no send
  records goes only with `--yes` (integration of group GC: `tests/clean.test.ts`, and the end-to-end outbox test in
  `tests/transports.test.ts`).
- A crash between staging and the catalogue record leaves an outbox directory, or a crash while a package is built
  leaves its `.v<NNNN>-….tmp-<tag>` directory, with no record. Neither is ever reused or delivered. Since 2026-12-22 the
  next run or `fae clean` removes the second once its writer has ended, and `fae clean <id> outbox --yes` the first
  (ADR-043); before, both stayed until removed by hand.
- Batch 1's package of the last film is still rewritten when delivered again (unchanged for productions without
  versions). Its QC-report comparison read the absolute film path the QC report recorded (the Q1 item) until
  2026-12-22: the report now names its film as records do, so a moved checkout delivers too. The version path does not
  depend on it, since the version directory holds its own QC report.
- A draft film made in CI cannot be watched: the runner is gone with its film, and only the report is kept. A film to
  look at is made in a session or on a person's machine.

## Evidence

- `tests/deliver-version.test.ts`: a package of v1 while v2 exists, its version files hard links, every file
  read-only, `verifyDelivery` clean; a second delivery of v1 leaves the first package's inodes, mtimes and
  `manifest.json` SHA-256 unchanged, and other inputs get a new package beside it; a changed package is neither reused
  nor repaired; refusals (run lock, superseded, missing, changed version directory, unavailable transport) write
  nothing; batch 1's `deliver` takes the run lock.
- `tests/transports.test.ts`: availability (`local` on a cloud container and in CI, the outbox outside the working
  directory and through a symbolic link, `github-artifact` outside CI), staging sizes and refusals (32 MiB), the public
  repository's two files, staged → sent → user-confirmed, `local` verify with a full decode and a changed copy failing,
  `deliver --verify` recording `automated` only where `local` is available, and the printed line.
- `tests/ci-workflow.test.ts`: the delivery job, the uploads and their conditions, concurrency, the validate loop and
  the Chromium list, each failing on the workflow before this change.
- The review of this package added, each failing on the code before its fix: an id such as `../x` makes no directory
  outside the output directory; a package whose files and manifest were both rewritten is not reused; `fae deliver <id>`
  of a production whose versions are all QC-failed is refused, never given batch 1's package; a manifest naming a film
  it does not list fails `retrievalCheck`; `deliver --verify` of a local package that changed after delivery fails and
  records nothing (`tests/deliver-version.test.ts`, `tests/transports.test.ts`); and
  `tests/fetch-delivery-artifact.test.ts` for the script: its refusals before any download, BLOCKED only for an artifact
  of exactly `manifest.json` and `qc-report.json`, FAILED for a film package without its film, and a real package
  VERIFIED.
- Scenario H procedures and their results: `docs/production/SCENARIO_H.md`.

## Differences from the plan

- The plan's `deliver(id, {version})` is a separate function, `deliverVersion`; `deliver(id)` stays batch 1's package of
  the last film for productions without versions. `fae deliver <id>` takes the version path whenever the catalogue has a
  version with a version directory (deliverable or not), or when `--version`, `--transport` or `--target` is given.
- The outbox directory is `outbox/v<NNNN>-<target>-<6 hex>/`, not `outbox/v<n>-claude-file/`: an outbox is never
  rewritten, so a second send of the same version to the same target gets its own directory (`fae clean` matches it to
  its send, above).
- The package directory is `v<NNNN>-<time>-<6 hex>`, not `v<NNNN>-<deliveryId>`: one package serves every delivery that
  reuses it, so it cannot be named after one of them. The delivery id is the catalogue's (`<transport>:<time>:<6 hex>`).
- Reuse needs the same content key as well as a clean `verifyDelivery`, so a package whose states or limitations are
  out of date is not handed on.
- `--version`, `--transport` and `--target` are written `--name=value`, like `fae catalogue`'s options (the argument
  parser does not know them; the space form is refused with the spelling to use).
- The Chromium-gated tests run in `integration-render` (which already installs Chromium), not in `static-and-unit`.
- Node 24 action majors are left to the Dependabot pull request; `needs: static-and-unit` on `integration-render` stays.
