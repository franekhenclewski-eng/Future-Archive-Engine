# ADR-043. Resources and retention: disk admission, resident memory, cleanup, render report

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 8. With the defaults (kept frames off on
every tier, Cycles off), a run admits, renders and writes the same files as before; what changes is a full disk (the run
ends `interrupted` instead of retrying, then `failed`), the temporary files of ended writers (removed at run start), two
new preflight checks, a new `fae clean` command and a new evidence file per run (`render-report.json`). The behaviour
changes are listed under "Behaviour changes".

*Amendment (2026-12-21, WP11):* kept frames are on at every tier since 2026-12-21 (`frames.persist` `png`, ADR-037,
amendment 2026-12-21), so every Three.js shot job is now admitted against the free disk at the frame bound plus
`reserveMB`, and a shot's frames are released once its encode is verified (`until-shot-verified`).

## Problem

Frame persistence (docs/production/adr/ADR-037-frame-persistence.md) keeps PNG frames on disk, and a final film keeps a
few GB of them. Before this change:

- **Nothing checked the disk while a run went on.** The preflight disk check (docs/production/adr/ADR-038-preflight.md)
  looks once, before the run. A run that kept frames could fill the disk half way; nothing stopped the next job.
- **A full disk was retried.** `ENOSPC`, or ffmpeg or Blender printing `No space left on device`, was an ordinary error:
  the shot render was tried again (3 attempts for Three.js, 2 for Cycles) and the stage retry ran the stage again, each
  attempt filling the disk again, and the run ended `failed`, although its inputs were fine.
- **Temporary files of dead writers stayed.** A killed run leaves `<shot>.<runId>.partial.mp4`, `.<name>.<tag>.fae-tmp`
  files, frame-writer temporaries and `outputs/v####-q.tmp-<runId>/` directories. Nothing removed them.
- **Nothing freed space safely.** Kept frames, stale shot intermediates, old unpinned versions and outbox staging could
  only be removed by hand, with no rule saying what a run, a review or a delivery still needs.
- **No measurement of a run.** Peak resident memory, disk use, CPU time, frames per second and encode throughput were
  not recorded; the job record had no `peakRssMB` (docs/production/adr/ADR-036-job-model.md, "Not recorded").
- **The preflight said nothing about kept frames.** Whether a resume reuses them, or discards them as stale, was only
  known once the shot render ran.

## Alternatives

- **Reserve the whole run's disk need at the start.** Rejected: the preflight already compares the run's need with the
  free space (with a warning for bounds and margins); a second up-front figure is no better, and a run that streams its
  frames writes almost nothing until compose. Per-job admission sees the space the jobs in flight still need.
- **Check the disk for every job.** Rejected for streaming Three.js jobs: they keep nothing, and a check with a bound of
  their intermediate would refuse runs that succeed today. A full disk while one writes is caught as `ENOSPC`.
- **Sweep temporary files older than the run lock.** Rejected (design review): `fae deliver`, `catalogue verify`,
  preview derivation and `fae clean` itself write under `output/<id>/` without the run lock; a live writer older than
  the run would lose its file. Temporary names carry their owner instead, and a file goes only once its owner ended.
- **`fae clean --frames`.** Not possible today: the argument parser reads `--frames` as an option with a value
  (`render --frames png`). The categories are words after the id; `--shots`, `--versions`, `--outbox` and `--frames=all`
  say the same.
- **Measure each child process's peak (VmHWM).** Rejected as the only figure: a browser's renderer processes come and
  go, and VmHWM of a process that ended is lost. The figure is the sum of VmRSS over the run's process tree, sampled
  every 2 s, with the Node process's own VmHWM alongside.

## Decision

### Disk admission (scheduler.ts, stages/render.ts, resources.ts)

- A render job that keeps its frames (Cycles, or Three.js with `--frames png` / `frames.persist`) carries
  `slots.diskBytes`: the frames it still has to render times the frame size (benchmark, else the PNG bound;
  `renderJobDiskBytes`). A streaming Three.js job carries none and is never checked.
- Before such a job starts, the scheduler asks `disk(bytes, inFlight)`, where `inFlight` is what the running jobs still
  have to write (`diskBytes × (1 − done/(total − reused))`: a job's bytes are for the frames it renders, and its
  progress counts only those). `diskCheck` admits when `free ≥ bytes + inFlight + reserve`, with the
  reserve from `config/render.json` `frames.reserveMB` (2 048 MiB). A free space that cannot be read admits (the check
  says so).
- A refusal is a `DiskAdmissionError` (a `DiskFullError`, which is a `PermanentError`): no job starts after it, the jobs
  in flight finish (the `drain` policy), and the run ends `interrupted` with the reason
  `disk: need 2.19 GB (40 MB for this job, 2.15 GB reserve), free 1 MB` (decimal MB/GB, each part named).

### A full disk during a run (scheduler.ts, runner.ts)

- `isDiskFull` recognises `ENOSPC` (by code or message), `No space left on device` in a message (ffmpeg and Blender
  stderr end up in the error message), an `AggregateError` holding one, and a cause chain up to 8 deep.
- The scheduler turns such a job failure into a `DiskFullError`: it is never retried. The runner's stage wrapper turns
  a disk-full stage error into a permanent error, so the stage retry does not run either.
- The run ends `interrupted`, reason `disk full: <message>` (an admission refusal keeps its `disk: need …` reason). An
  interrupted run is resumable: `fae clean <id> frames` (or freeing space elsewhere), then `fae resume <id>`.

### Resident memory (scheduler.ts, resources.ts, runner.ts)

- Memory admission is ADR-036's (a job waits until its `memMB` fits). This package adds measurement: the scheduler
  samples `rss()` when a job starts, every `RSS_SAMPLE_MS` (2 s) while jobs run, and when a job settles. Each job
  records `peakRssMB`, the stage records its peak in `jobs.json`. A sampler that throws is not asked again in that run
  (its error is reported once).
- `treeRssMB` is the sum of VmRSS over the Node process and its descendants (`/proc`); null off Linux. It is an upper
  bound of what one job used: jobs running side by side share it.
- The runner samples the whole run every 2 s and at every stage boundary (`resourceSampler`): peak, peak per stage,
  the Node process's own VmHWM, and the free space at start, lowest and at the end.

### Kept frames in the plan and the preflight (stages/render.ts, preflight.ts)

- The planner inspects each shot's kept frames without hashing them (`keptFrameInspector`, sizes only) and compares the
  inputs the manifest recorded with the project now (`keptFrameSet`). `jobs.json` `frames` says, per shot, how many are
  kept, reusable and discarded, and why (`stale: fps 24 → 30`; a partial Three.js set on a tier that is not
  resume-capable). It is evidence: the shot render still decides by the frame key.
- The preflight adds two checks after `memory.worker`:
  - `resume.frames` (info): what the run reuses, renders, or leaves (a streaming run leaves kept frames as they are);
  - `resume.stale`: a warning for each stale set the run will discard, with the input that changed; an info for a
    stale set the run does not use. The remedy names `npm run fae -- clean <id> frames`.

### Temporary files (clean.ts, runner.ts)

At the start of every run, under the run lock, and at every `fae clean`, `sweepTemps` removes a temporary file only
when its owner has ended:

| Temporary | Owner | Ended when |
|---|---|---|
| `<shot>.<runId>.partial.mp4`, `outputs/v####-q.tmp-<runId>/`, frame-writer temporaries tagged with a run | the run | it is not the current run (the lock proves no other run is alive) |
| `.<name>.<pid>-<hex>.fae-tmp` (atomic writes) | the process | its pid is gone (the name has no boot: a pid that another process has taken since keeps the file) |
| `.<name>.<pid>-<bootId>-<hex>.fae-tmp` (record writes) | the process on that boot | its pid is gone on this boot; on another boot, once the file is 10 minutes old |
| `<shot>.mp4.partial.mp4`, `final/<id>[.q].partial.mp4` | a run (no tag) | always (only runs write them, and the lock holds) |
| `delivery/.v<NNNN>-….tmp-<pid>-<bootId>-<hex>/`, `outbox/v<NNNN>-….tmp-<pid>-<bootId>-<hex>/` (a delivery being staged) | the process on that boot | as a record write (the name carried only the pid before 2026-12-22: its pid is gone) |

Partial MP4s are looked for only in `shots/<q>/` and `final/`; published version directories and delivery packages are
never entered. Unknown names stay. The sweep never fails the run: it logs what it removed and warns about what it could
not.

*Amendment (2026-12-22, close-out DEL-7):* the row of a delivery being staged is new. `delivery/` was not swept at all,
and such a directory, with its copy of the film, stayed until it was removed by hand.

### `fae clean` (clean.ts, cli/commands/clean.ts)

`fae clean <id> [frames] [shots] [versions] [outbox] [--quality q] [--dry-run] [--yes] [--json]` takes the run lock at
once (a run in progress makes it fail, naming the run and `fae cancel`) and, as a run does, refuses an output directory
that belongs to another projects tree (`.origin`; a dry run checks it and binds none). Without a category it is a dry run of all of
them. Temporary files are always swept. The invariants, enforced in `planClean` and tested:

1. Kept frames are released only when the shot's intermediate is verified for them: `state.json` records the shot as
   encoded from exactly this frame set (its key), the file verifies (exists, frame count, size, SHA-256), and no input
   that can be checked differs. Otherwise they are the recovery point and stay. Releasing keeps the manifest and
   records why (`releaseFrames`), so a later run knows the set was released, not lost.
2. A pinned version (approved, or delivered at least once) is never removed.
3. Unpinned draft, preview and high versions keep the newest 5 per quality (`pruneVersionBytes`, as `register` does);
   finals are never pruned.
4. A stale frame set (a recorded input differs, the spec no longer has the shot, or the shot no longer asks for Cycles
   and the set is a Cycles one), and frame files no manifest records, are always removable. The backend compared is the
   one the shot asks for (`render.backend`, else `backends.default`), not the one that would draw it now: a session
   without Cycles makes no Cycles set stale, and the Three.js set of a Cycles shot (which its fallback may have made)
   stays. *(The backend: 2026-12-22, close-out RES-6; before, such a set was kept as a recovery point for good.)*
5. Each category prints the bytes it frees; `--dry-run` removes nothing.

`shots` removes intermediates of shots the spec no longer has, unrecorded files and files that fail verification.
`versions` also lists orphan version directories (no catalogue entry); they are removed only with `--yes`, never
adopted. A production without a catalogue has no orphans: every version directory stays, because a pinned version
cannot be told from an orphan without it. `outbox` removes the staging `v<NNNN>-<target>/` of a version the catalogue
does not have, and of a version whose latest outbox send to that target is confirmed as retrieved (`automated` or
`user-confirmed`); a staging whose send is not recorded yet (a send in progress) or not confirmed stays. A staging of
one send, `v<NNNN>-<target>-<6 hex>/` (`fae deliver --transport=outbox`, ADR-041), belongs to the send whose
`location.path` names it: it also goes once that send is confirmed.

*Amendment (2026-12-22, close-out DEL-7):* `fae deliver` takes the run lock (see Consequences), so while `clean` holds
it no send is in progress: a staging directory no send records was left by a delivery that stopped between staging and
the catalogue record. It is listed and removed with `--yes`, as an orphan version directory is: its files may have been
sent by hand, so it does not go unasked. Before, it stayed whatever was asked.

### Render report (journal.ts, runner.ts)

Every run writes `runs/<runId>/render-report.json` (`fae.render-report/1`), built from the run's journal, before
register (so register can copy it into the version directory) and again when the run ends. It holds, per shot: backend,
fallback, cached, frames rendered, reused and discarded (for a shot rendered in the run, the frame files its backend
deleted when it prepared them; else the plan's count), kept or streamed, ms per frame, peak RSS, attempts, state and
error (at most 500 characters: its start and its end); per stage: seconds; the render stage: seconds, workers, what limited them, frames per second, peak RSS, jobs per
kind (count, done, failed, retries), memory waits; the encode: frames, bytes, seconds, MB/s; the preflight verdicts; the
downgrades; CPU seconds (Node and reaped children), peak RSS (run, per stage, Node VmHWM), samples; free disk at start,
lowest and end, and the peak used; determinism flags; and its own limitations. A report that cannot be written is a
warning: it is evidence, and the run goes on.

## Behaviour changes

1. A full disk (`ENOSPC`, `No space left on device`) is never retried, by the shot or the stage; the run ends
   `interrupted` (resumable), not `failed`.
2. A job that keeps frames waits for no space: if its frames, what the running jobs still write and the reserve do not
   fit, the run stops admitting jobs and ends `interrupted`, reason `disk: need …, free …`. Default runs keep no frames
   and are never checked.
3. Every run removes, at its start, the temporary files of writers that have ended.
4. `jobs.json` adds `frames` (the plan's view of kept frames), `disk.reserveMB` and `peakRssMB`; each job adds
   `peakRssMB`. A log line names kept frames the render discards.
5. The preflight has two more checks (`resume.frames`, `resume.stale`).
6. New command `fae clean`; new file `runs/<runId>/render-report.json`.

Unchanged: render keys, shot files, cache rules, the job order, worker count and memory admission, the run lock, and
every ARCHIVE output, verdict and default.

## Reasons

- Admission per job, against what the jobs in flight still write, is the earliest point at which a shortfall is known
  without guessing the whole run, and it stops before the disk is full rather than after.
- A full disk is a property of the machine, not of the inputs: retrying it repeats the damage, and `failed` would tell
  the operator to change the inputs. `interrupted` says "resume once there is space".
- Temporary names already carried their owner (a pid, a boot, a run); using that owner is the only rule that does not
  race a live writer that takes no run lock.
- Releasing frames only against a verified intermediate keeps the one invariant that matters: there is always either
  the frames or a verified shot file.

## Consequences

- A run with kept frames on a nearly full disk ends `interrupted` early instead of failing late.
- The `jobs.json` peak RSS of a job is shared with the jobs that ran beside it; the report says so.
- Free-space figures include every writer on the file system, not only the run.
- `fae clean` refuses while a run holds the lock. `fae deliver` takes no run lock: an outbox staging directory it is
  writing stays, because its send is not recorded yet (or not confirmed). Every writer under `output/<id>/` taking the
  run lock is still to do (see Differences from the plan).
  *Amendment (2026-12-20, WP11):* since WP10 (commit 91945a8, merged in e6789af) `fae deliver` takes the project's
  run lock at once and is refused while a run is in progress (`src/pipeline/deliver.ts`); `catalogue verify` and
  `catalogue backfill` (but not its `--dry-run`) take it too (`underRunLock` in `src/cli/commands/catalogue.ts`), and
  the preview and poster are derived in the `register` stage of a run, which holds the lock. The sentences above
  describe the code when this record was written; the staging rule that followed from them changed on 2026-12-22 (see
  "`fae clean`").
- Tests: `tests/scheduler.test.ts` (admission and sampling), `tests/render-stage.test.ts` (the stage's disk check, the
  kept-frame plan, the job and stage peaks), `tests/disk-full.test.ts` (ENOSPC in a fake executor, in a stage, in an
  atomic write, and from ffmpeg's message: never retried, run `interrupted`), `tests/clean.test.ts` (the five
  invariants, the run lock, the temp owners), `tests/render-report.test.ts` (the builder, the files a run writes, the
  samplers, the disk check's text), `tests/preflight.test.ts` (the `resume.*` checks).

## Evidence

- **A measured final-tier shot.** On a scratch copy of `testbed-temporal-reference` (FAE_PROJECTS_DIR and
  FAE_OUTPUT_DIR outside the repository; its narration provider set to `kokoro` so that a final run is allowed, with
  `--audio none`, so no voice was made), `render <id> --shot S01 --quality final` (54 frames at 1080×1920, 1 worker,
  4 vCPU, SwiftShader), each run read from its `render-report.json`:

  | Run | Render stage | ms/frame | Peak RSS (tree / Node) | Peak disk (output `du` / free-space drop) |
  |---|---|---|---|---|
  | `--frames png` | 185.4 s | 3 114 | 2 128 MB / 492 MB | 225 MB / 233 MB |
  | `--frames none` | 183.6 s | 3 348 | 2 080 MB / 239 MB | 17 MB / 104 MB |
  | `--frames png`, code before this package | 204 s (log) | 3 475 | not measured | not measured |

  - Overhead: keeping the frames cost 1.8 s of 184 s (1 %), less than the spread between runs of the same command
    (3 114 to 3 475 ms per frame); the sampling and the checks of this package are not measurable at this size. The
    kept frames were 206 348 293 bytes (3.8 MB a frame) with and without this package; they were released once the
    shot verified (frame persistence's `until-shot-verified`), leaving the manifest.
  - The disk admission asked 268 738 560 bytes for the job (the PNG bound, 1.30 times what was written) beside the
    2 048 MiB reserve; 12.1 GB were free, so it admitted it.
  - Peak RSS is the sum over the process tree (Node, Chromium and its children): an upper bound. Node's own peak is
    higher with kept frames (it writes the PNGs).
  - The free-space drop of the streaming run (104 MB) is larger than what it wrote (17 MB): other writers on the disk
    count, as the report says. The CPU time of children (23 s for both runs) counts only reaped processes: the report
    now lists that limitation.
- **Each fix fails on the code before it.** A probe with only the APIs the base commit has (the same fakes as
  `tests/disk-full.test.ts`) fails 5 of 5 on the base commit and passes 5 of 5 here: an ENOSPC job was attempted 3
  times (now 1); an ENOSPC atomic write and a tool's `No space left on device` in a stage with retries were attempted
  twice (now once); a disk admission refusal ended the run `failed` (now `interrupted`, with the check's text); the
  temporary files of ended writers were still there when the first stage ran (now removed, and a live writer's kept).
  The scheduler's sampler test (a sampler that throws is asked once) fails on this package's own earlier scheduler,
  which asked it again on every sample.
- **Tests** (all run with `VITEST_MAX_WORKERS=2`): `tests/clean.test.ts` 15, `tests/disk-full.test.ts` 9,
  `tests/render-report.test.ts` 13, the new cases in `tests/scheduler.test.ts` (6), `tests/render-stage.test.ts` (5)
  and `tests/preflight.test.ts` (8). The review added six of them, each failing on the code before its fix: in
  `tests/clean.test.ts`, a production without a catalogue, outbox staging matched to its own send, an id that is a
  path, and the output directory of another projects tree; in `tests/scheduler.test.ts`, a resumed job's bytes in
  flight; in `tests/render-report.test.ts`, the encode throughput of the report a version keeps.

## Differences from the plan

- **Reason text.** The plan's reason is `disk: <path>`. An admission refusal says `disk: need X (…), free Y`; a full
  disk keeps the existing `disk full: <message>` (its message names the path when the system gives one). Both end the
  run `interrupted`.
- **Every writer takes the run lock.** Not done here: `deliver`, `catalogue verify` and preview derivation belong to
  other packages. The sweep relies on the owner embedded in each temporary name instead, which spares a live writer
  without the lock (tested).
- **`--frames` as a flag.** The categories are words (see Alternatives); a hand-off asks the argument parser's owner to
  accept a bare `--frames` for `clean`.
- **Per-job VmHWM of child processes.** Replaced by the sum of VmRSS over the process tree (see Alternatives).
- **Transfer seconds** are not part of a run: the report lists them as a limitation; they belong to the delivery
  receipts.
- **Memory admission** was already ADR-036's; this package adds measurement only.
- **Streaming jobs** get no disk admission (the plan admitted every job): a bound of their intermediate would refuse
  runs that succeed today.
