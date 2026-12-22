# ADR-044. Pipeline seams: stage modules, CLI command modules and atomic record writes

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 1. The change is behaviour-neutral
except for one fix in the render workers (see "Fix"). The batch 1 alignment note is at the end.

## Problem

Part VI adds a run lifecycle, frame persistence, a job scheduler, encode validation, a catalogue of output versions,
delivery transports and resource admission. Each of these needs a place to land that other packages do not own at the
same time:

- `src/pipeline/runner.ts` held every stage of a run in one function (validate to film approval), the shot workers, the
  Cycles/Three.js dispatch and the signal handler.
- `src/cli/main.ts` held every command in one `switch`.
- `production.json` was read, changed and written without a lock: a `fae approve` during a running `produce` could
  lose either update, and a crash during the write could leave a truncated record.
- `ffmpeg` and `ffprobe` were spawned by name from seven places, so a run could not name the encoder it used.
- A scratch copy of a project could only be produced by copying the whole repository.

Without seams, the later packages would edit the same lines in parallel and their merges would conflict.

## Alternatives

1. **Keep one runner and one CLI file; packages edit them in turn.** No refactor cost; every later package serialises
   on the same two files.
2. **A plugin system for stages** (registered stages, a dependency graph). Flexible; more machinery than one fixed
   order of twelve stages needs, and the order is part of the run's contract.
3. **Plain modules per stage and per command, a shared run context, and one locked writer for the records.** Chosen.

## Decision

- **Stage modules.** Each stage is a function of a shared `RunContext` (`src/pipeline/run-context.ts`) in
  `src/pipeline/stages/`: `prepare.ts` (validate, script approval, runtime, framing), `preflight.ts`, `render.ts`,
  `audio.ts` (audio, captions), `compose.ts`, `qc.ts` and `register.ts`. The single-shot render body (Cycles or
  Three.js, then `verifyShotFile`) is `renderOneShot` in `src/pipeline/shot-render.ts`. `runner.ts` keeps the order,
  the `stage()` wrapper, the run lock and `finish()`, and re-exports what existing callers import from it.
- **Stage order.** `STAGES` gains `preflight` (after script approval) and `register` (after QC). Preflight is a stub
  that records the stage `done` with the detail "no checks yet"; register is the code that already wrote the output
  record and the draft archive copy.
- **Run state.** `PipelineState`, `ShotState`, `loadState`, `saveState` (now atomic, same content) and `shotFile` live in
  `src/pipeline/state.ts`. `ShotState.frameSet` and `PipelineState.schema` are declared for frame persistence; nothing
  sets them yet.
- **Run journal.** `src/pipeline/journal.ts` writes per-run files under `output/<id>/runs/<runId>/`: atomic JSON files,
  a JSON-lines event log, and a progress file throttled to one write per 2 s. Nothing is written until something is
  recorded.
- **Catalogue types.** `src/pipeline/catalogue.ts` declares the catalogue file (`fae.catalogue/1`) and reads it; it has
  no writer yet. The file of a protected project (ARCHIVE 001–003) is local, under `output/<id>/catalogue.local.json`;
  any other project's is `projects/<id>/catalogue.json`.
- **Completion evidence.** `src/pipeline/evidence.ts` names the evidence a run needs (`qc` for now); the QC stage sets
  `evidence.qc` from its verdict.
- **CLI command modules.** A command is a module in `src/cli/commands/` that exports `command: CliCommand`
  (`src/cli/command.ts`): name, help section, usage line and `run(args)`. `main.ts` discovers them with `readdirSync` and
  a dynamic import (files starting with `_` are helpers), refuses a duplicate name, and builds the help text from the
  static entries plus each discovered usage line. `produce`, `render`, `deliver`, `approve`, `status` and `queue` moved
  there; the other commands stay in `main.ts` until a package needs them.
- **Run options.** `RunOptions` gains `frames`, `frameRange`, `audio`, `resumeOf` and `signal`. `produce` parses
  `--frames png|none` and `--audio mix|none`; `render` also takes `--frames a-b` for exactly one shot. Options that the
  pipeline cannot honour yet are refused before any work, with a permanent error, by the validate stage: `--frames png`
  or a frame range ("--frames is not available yet") and `--audio none` ("--audio none is not available yet"). The
  guards are defined in the files of the stages that will honour the options (`assertFrameOptionsAvailable` in
  `shot-render.ts`, also called by the render stage and `renderOneShot`; `assertAudioOptionsAvailable` in
  `stages/audio.ts`, also called by the audio stage), so the packages that implement them relax the guard there. Both
  have since done so: `--frames png|none`, and a frame range for exactly one shot whose frames are kept, are honoured
  (ADR-037), and so is `--audio none` (ADR-039); the guards still refuse any other value.
- **Atomic writes.** `src/core/atomic-write.ts` writes a same-directory temporary file and renames it over the target,
  with an optional fsync of the file and its directory. The temporary name is `.<name>.<tag>.fae-tmp`, where the tag of a
  record write is `<pid>-<boot>-<random>`; `.gitignore` ignores `**/.*.fae-tmp`. A record write sweeps temporary files
  of the same record whose writer has ended (same boot and the pid is gone, or another boot and older than 10 minutes).
- **One record writer.** `updateRecords(id, (record, catalogue) => …)` (async) and `updateRecordsSync` (for the signal
  path) take one record lock per project, apply a **synchronous** mutator, write the catalogue first and then
  `production.json`, and write nothing when nothing changed. Serialisation is unchanged (`JSON.stringify(…, null, 2)` plus
  a newline), so a record that is not changed stays byte-identical. A mutator that returns a promise is refused, so the
  lock is never held across an `await`. `approve` and `addReview` go through it and are now async. Nested calls are not
  supported.
- **Where the record lock lives.** Beside the record, per user: the directory `.fae-record-lock-<uid>` in the
  production's own directory (its real path), git-ignored (`**/.fae-record-lock-*/`), empty between writes. Two
  processes of one user that write the same `production.json` meet on the same lock whatever their `FAE_OUTPUT_DIR`
  and whatever their temporary directory. The async writer waits up to 30 s, the synchronous one up to 2 s (bounded
  `Atomics.wait` polling), then fails naming the holder. The directory has a fixed name in a directory that others may
  be able to write (a shared checkout), so on POSIX it is used only when it is a real directory of this user that
  group and others cannot write; a link, another owner or a writable mode fails the write, naming the directory.
  Writers of different users therefore do not exclude each other, as before. The lock is never made in a production
  directory that does not exist.

  The lock was first kept in the system temporary directory
  (`<tmpdir>/fae-records-<uid>/<sha256(realpath(projectDir(id)))[:16]>`). `os.tmpdir()` follows `TMPDIR`, which differs
  between a terminal and a cron or launchd job, in a sandboxed shell, in a unit with a private `/tmp` and between
  containers that share a checkout: two such writers took different locks, and the one that had read the record first
  wrote the other's update away (internal review of the run lifecycle; `tests/records.test.ts`). The old place is no
  longer read. A lock file an older version left there blocks nothing and is not removed (the directory can be
  deleted). A writer of an older version that is still running takes its lock there, so it and a writer of this
  version do not exclude each other: let a run started before the update end before the record is written again.
- **Signal path.** `onInterruption` moved unchanged to `src/pipeline/run-signals.ts`, which imports no pipeline module,
  so a child process that loads it does not compile the pipeline. The runner's handler records the run's end through
  `recordRunEndSync`: under the record lock when it can take it within the bound, otherwise it writes
  `output/<id>/runs/<runId>/interrupted.json`, which `markInterruptedRuns` applies at the next run start. The journal
  carries the run's entry as it ended (`entry`), which the next load records whole: it said only `interrupted` or
  `cancelled`, so a run whose finish (stopped, succeeded, awaiting approval) was waiting for the record lock when the
  signal came was recorded interrupted (internal review of the run lifecycle, and automated review of pull request 7;
  `tests/run-lifecycle.test.ts`). `src/core/exit-hooks.ts` provides `registerSyncExitHook` and `runSyncExitHooks` for
  synchronous flushes before `process.exit`; nothing calls `runSyncExitHooks` yet.
- **Lock owners and boots.** `DirLockOwner` gains `bootId` (Linux: a hash of `/proc/sys/kernel/random/boot_id`; elsewhere
  the boot time in seconds) and `role`. A lock owner on the same host with another kernel boot id has ended, even if a
  process with its pid exists now. A boot time never proves another boot: it is the wall clock minus the uptime, so a
  step of the clock (NTP, a manual change, a resumed virtual machine) made a live holder look like one of an earlier
  boot, and its lock was taken over, its run recorded interrupted and its record writer's temporary file removed
  (internal review of the run lifecycle, and automated review of pull request 7; `tests/dir-lock-boot.test.ts`).
  `bootsDiffer` never calls two boot times different, so such an owner is checked by its pid and start time like any
  other; where there is no start time to read, a lock whose pid a reboot gave to another process is waited for, and
  removed by hand as its message says. Owners without a `bootId` (written before this change) are judged as before.
- **Scratch projects.** `FAE_PROJECTS_DIR` points `projectDir` at a scratch tree of project folders, with no fallback to
  `projects/` or `testbeds/`. It is refused without `FAE_OUTPUT_DIR`. Both are read on every call. A run binds its output
  directory to the projects tree that first used it (`output/<id>/.origin`, the real path of the tree) and refuses
  another tree, before the run records anything, so a scratch copy and the tracked project never share `state.json` or
  shot files. `fae retitle` retitles the copy in the scratch tree.
- **ffmpeg binaries.** `ffmpegBin()` and `ffprobeBin()` (`FAE_FFMPEG`, `FAE_FFPROBE`, default the name on `PATH`) are used
  by every spawn site. `encoderInfo(bin)` reads the version line and `-buildconf` once per binary and returns the version,
  a sha256 prefix of the build configuration, and whether the build is GPL or nonfree. ffmpeg stays a separate executable;
  nothing links it.
- **Frame persistence settings.** `config/render.json` gains an explicit `frames` block (`persist` per run quality,
  `retain`, `reserveMB`). Every tier is `none`, which is today's behaviour (frames are piped into the encoder); a file
  without the block parses to the same defaults. Turning a tier on belongs to the frame-persistence work and its gates.
  *Amendment (2026-12-21, WP11):* every tier is `png` since the activation check passed at each (ADR-037, amendment
  2026-12-21); the schema defaults stay `none`, so a file without the block still parses to streaming.
- **Record types.** `HistoryEntry` and `ProductionRecord` gain the optional fields that later packages fill (transitions,
  evidence, resume links, cancellation, preflight, render configuration, downgrades, audio, options, output version and
  encoding, `retired`). `RunStatus` adds `cancelled`; nothing records it yet.

## Fix: render workers after a permanent shot failure

Before this change, when a shot failed for good, the other workers kept taking shots from the queue, and the render
stage settled as soon as the failing worker threw, while other renders were still running and writing files.

`runShotWorkers(ids, workers, renderOne, {signal, onWorkerEnd})` now stops every worker from taking a new shot after the
first failure (or an abort), waits for every render in progress to settle and for every worker's session to close, and
then throws: the one error, or an `AggregateError` naming every failed shot. `tests/render-workers.test.ts` covers it; its
failure-order test fails against the old loop (the stage settled while a shot was still in flight).

A shot already in flight still retried after the stop: the retry loop in `renderStage` never asked whether the render
stops, so an attempt that failed after another shot's failure, or after an abort, was tried again in a new browser
(automated review of pull request 7). An attempt that had not begun its work when the stop came did not ask either: one
whose browser was still opening rendered, and a Cycles render waiting for the Blender slot (a retry, or a shot's first
attempt) ran Blender once the slot freed. That worker loop and its retry loop are gone: the render stage runs each shot
as a job of the scheduler (`docs/production/adr/ADR-036-job-model.md`), and `runShotWorkers` is a thin adapter over it
whose `renderOne(id, worker)` takes no stop check. The scheduler decides what the fix has to decide. A job starts only
once it holds every slot it needs (a browser slot, and the Blender slot for a Cycles shot), so once the render stops,
no shot or retry that has not started opens a browser or runs anything in the Blender slot, and a failed attempt is
not tried again. Such a job ends `cancelled` (`not started: …`, `not retried: the run stops after … failed`), or
`interrupted` after an abort, with the reason in the run's `jobs.json`. Neither fails the shot: the stage fails with
the failure or the abort that stopped it.

What an attempt already running does depends on why the render stops. After an abort, its job's signal ends it: an
attempt whose browser opens after the abort renders nothing, a Three.js render stops at its next frame (the shot render
reads the signal before every frame, and the stage closes the browser), and a Cycles shot still building its scene
contract starts no Blender (`renderShotCycles` reads the signal before the scene build, before Blender starts and after
it ends). A Blender render already running is not interrupted (`runBlender` takes no signal): the stage waits for it,
and the attempt then ends with the abort. After another shot failed for good, the stage's failure policy is `drain`:
the attempts already running finish, including one whose browser is still opening and a Cycles shot that then starts
Blender, and one that fails is not tried again. `tests/render-retry.test.ts` covers this with fakes for the browser and
the shot render, and `tests/cycles-stop.test.ts` with the real shot render and Cycles render over a stand-in Blender.

*Amendment (2026-12-20, WP11):* since cycles 0.8.2 (Part VI X1: commit 43a027c, merged in a8f0e70) a Blender render
already running is stopped by the abort: `runBlender` takes the job's signal and sends Blender SIGTERM, then SIGKILL
after 3 s (`BLENDER_KILL_GRACE_MS` in `src/engines/cycles/blender.ts`). The frames it finished are kept, the frame it
was drawing is not recorded as failed, and the attempt ends with the abort (`src/engines/cycles/render-shot.ts`;
`tests/cycles-abort.test.ts`, and `tests/cycles-abort-blender.test.ts` with the real Blender). The paragraph above
describes the code when this record was written.

## Reasons

- Stage and command modules give each later package its own files, so parallel packages do not edit the same function.
- A synchronous mutator under a short lock is the simplest rule that the signal handler can also follow: an async lock
  cannot complete in a handler that calls `process.exit`.
- The lock follows the record (its real path), not the output directory and not the temporary directory, because both
  can differ between two processes that write the same record. The production's directory is the one place every
  writer of the record has in common.
- Explicit `none` settings and refusal guards keep every film's output unchanged until the gated packages turn features on.

## Consequences

- `production.json` gains `stages.preflight` (detail "no checks yet"), `stages.register` and `evidence.qc` in new history
  entries. Existing entries are not rewritten.
- `approve` and `addReview` are async; their callers await them.
- Every write of `production.json` holds the record lock. `fae retitle --rename` (`src/pipeline/identity.ts`) was the
  exception until 2026-12-22: it now writes and moves under the run lock and the record lock, and refuses a production
  that is running or whose catalogue has versions ([ADR-040](ADR-040-output-catalogue.md)).
- The bench metadata fingerprint of `config/render.json` changes because the file gained the `frames` block. It is a
  provenance value, not a cache key: no render cache is invalidated.
- An output directory already used with one projects tree is refused for another; the error names both and the remedy.
- `fae help` lists the same commands; the `produce` and `render` usage lines gain `--frames` and `--audio`, and the
  stage list gains `preflight` and `register`.

## Differences from the plan

- `ShotState.frameSet`, not `ShotState.frames`: `frames` is already the shot's frame count.
- No `outDir().records`: the record lock is beside the record (see above). The per-user part (`-<uid>`) is an
  addition, so two users on one machine do not share a lock directory.
- `src/cli/args.ts` gains `frames` and `audio` as value options; the plan did not list the file, but the parser rejects
  unknown value options otherwise.
- Three existing source-structure tests assumed that every entry of `src/cli` is a file or that the operator helper is
  defined in `main.ts`; they now walk `src/cli` recursively (so a command module is checked too) and look for the helper
  in `src/cli/command.ts` (`tests/deformation-engine.test.ts`, `tests/physics-garment-pipeline.test.ts`,
  `tests/operator.test.ts`). Their assertions are otherwise unchanged.
- The runner's signal handler already writes through the synchronous record writer and the run-end journal; the
  cancellation decision and `runSyncExitHooks` are left to the lifecycle package. `HistoryEntry.options` is declared but
  not recorded yet. `dir-lock.ts` accepts a `role`; the queue command does not pass `queue` yet.

## Batch 1 alignment note (work package 0)

Checked at the base of this change (batch 1 is in its history; the base commit's CI run succeeded).

**Names as shipped by batch 1:**

- `HistoryEntry.status`: `running`, `succeeded`, `failed`, `awaiting-approval`, `stopped`, `interrupted` (this change adds
  `cancelled`).
- Reconcile function: `markInterruptedRuns(record, holder, at?)` in `src/pipeline/production.ts`. It marks a `running`
  entry `interrupted` when `dirLockOwnerEnded(entry.runner, holder)` says its process ended; an entry without `runner`
  cannot be checked and is left alone.
- Run lock: `output/<id>/.run.lock`, taken by `withDirLock(base, …)` in `runPipeline`. It fails fast: the wait callback
  throws a message naming the holder (pid, host, since) as soon as a live holder is seen; it waits up to 60 s only for a
  lock it cannot read. The callback hears of the first live holder read after a lock it could not read at first (one
  being written, or released and taken again); it once heard only the first look, so such a run waited the 60 s and
  then advised removing a live run's lock (internal review of the run lifecycle; `tests/dir-lock.test.ts`).
- SIGINT/SIGTERM handler: `onInterruption(interrupted)` in `src/pipeline/runner.ts` at the base; this change moves it to
  `src/pipeline/run-signals.ts` unchanged and re-exports it from the runner.
- Delivery check: `verifyDelivery(dir): { dir, files, problems }` and `deliver(projectId)` in
  `src/pipeline/deliver.ts`; the CLI form is `fae deliver --verify <dir>`.
- Queue lock: `withDirLock(<output dir>, …, { pollMs: 20, maxWaitMs: 60_000 })` around read, change and write of
  `queue.json`; job ids are `job-<time in base 36>-<8 hex>`.
- `backends.default` in `config/render.json` (default `threejs`): the backend of a shot without `render.backend`, used by
  the validator, the estimate, the backend plan and shot QC.
- Lock helpers: `dirLockHolder`, `dirLockOwnerEnded`, `staleDirLock`, `breakStaleDirLock`; `HistoryEntry.runner` is a
  `DirLockOwner` whose host is the salted host hash (`recordedHost()`, salt in `output/.host-salt`).

**Already shipped by batch 1 (no package redoes it):** `stopped` for a `stopAfter` or `--shot` run and `interrupted` for
an ended owner; the data-driven QC format title; the estimate's "0 MB" fix; the resume paragraph and the QC count in the
architecture document; unique queue ids with a locked `queue.json`; `backends.default`; `dirLockHolder` and
`dirLockOwnerEnded`.

**Register check.** The ADR register in the documentation map reserves ADR-034 for the Jolt Physics evaluation (physics
ADRs) and ADR-035 to ADR-044 for Part VI with the titles of the plan's ADR list; the next free number is ADR-045. No
mismatch.

**Struck from later packages** (already done by batch 1):

- Lifecycle package: recording `stopped` and `interrupted` themselves, and the test that queue ids are unique (its
  remaining items build on them).
- Preflight package: removing the estimate's "0 MB" (it adds only the basis and the bounds).
- Encode package: the data-driven QC format title.
- Documentation package: the architecture document's resume paragraph and QC count.
