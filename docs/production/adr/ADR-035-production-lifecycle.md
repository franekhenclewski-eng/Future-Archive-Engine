# ADR-035. Production lifecycle, run state machine and completion evidence

**Status.** Accepted (draft). Stage III Part VI, work package 2 (group GA). Builds on the seams of
`docs/production/adr/ADR-044-pipeline-seams.md`.

## Problem

A production run wrote its status by plain assignment. Any status could follow any other, a run could be recorded
`succeeded` without a QC verdict, and nothing recorded why or when a status changed. Around that:

- There was no way to stop a run on purpose. SIGTERM recorded `interrupted`, the same as a crash, so the queue would
  pick the run up again, and a SIGTERM to a queue runner ended every job in it.
- A cancel request on another host, or in another PID namespace, could not reach the run at all.
- A run did not record the options it was started with, so resuming it with the defaults was a different run (another
  quality, other frames, another narration).
- `fae status` showed the history but not what the production was doing now, and no command was guarded by it: a retired
  or half-finished production was handled like any other.
- The queue could not cancel a job. A job whose project was busy (another live run holds its run lock) was failed and
  lost an attempt, and a job left `running` by a runner that `fae cancel` ended was queued again by the next
  `queue run`.

## Alternatives

1. **Keep assignments, add checks where bugs appear.** No new module. Every new writer (the catalogue, the scheduler,
   delivery) would add its own idea of which status may follow which.
2. **Store the production phase in `production.json`.** Simple to read. It goes stale as soon as a process dies, a lock
   is released or a catalogue version changes, and two writers would have to agree on it.
3. **One transition table per machine, applied by one function, and a derived phase.** Chosen.

## Decision

All of it is in `src/pipeline/lifecycle.ts` unless named otherwise.

- **Run transitions.** `RUN_TRANSITIONS`: a new run starts `running` (it holds the project's run lock), a running run
  ends `stopped`, `succeeded`, `awaiting-approval`, `failed`, `interrupted` or `cancelled`, and every end status is
  terminal. `transitionRun(entry, to, reason, {evidence, required, at})` is the only way a status changes in the runner:
  an illegal change throws `IllegalTransitionError` and changes nothing, and every applied change is appended to
  `HistoryEntry.transitions` as `{from, to, at, reason}`. `startRunEntry` records the first transition (from no entry to
  `running`); `noteReconciled` records the transition of a run that `markInterruptedRuns` ended.
- **Completion evidence.** A completion (`succeeded`, `awaiting-approval`) needs every item of `REQUIRED_EVIDENCE`
  (`src/pipeline/evidence.ts`; `qc` today, which the QC stage sets from its verdict). A missing item, or a QC verdict of
  `fail`, turns the completion into `failed` with the reason `evidence missing: qc` (or `evidence failed: qc (fail)`).
  `assertCompletionEvidence` throws `EvidenceMissingError` for callers that want to refuse instead. The video validation
  and the catalogue registration are checked the same way once their packages add them to the list.
- **Who writes which end.** The runner's end of the run (`settle`, which replaced `finish`): `stopped` for a
  `--stop-after` or `--shot` run, `succeeded` or `awaiting-approval` with evidence, `failed` for an error or a QC failure,
  `cancelled` when the run has a cancel request (whatever else ended it), `interrupted` when its abort signal fired
  without one or when the disk is full (ENOSPC: not the run's fault, so it can be resumed). The signal handler:
  `cancelled` with a cancel request, else `interrupted`. The reconciler: `interrupted` for a run whose process ended.
- **Production phase.** `productionPhase(record, spec, lockOwner, catalogue)` derives the phase, never stored. The first
  rule that matches wins:
  1. `retired`;
  2. `in-production` (the run lock's owner has not ended, by `dirLockOwnerEnded`);
  3. the latest run's `interrupted`, `failed` or `cancelled` (a latest run still recorded `running` with no live owner
     reads `interrupted`);
  4. `delivered` (an approved version with a delivery whose retrieval was verified, automated or confirmed by a person);
  5. `completed` (the film approval binds the sha256 of a catalogue version's film);
  6. `review` (the newest catalogue version is in review);
  7. `ready` (the script is approved for the current spec and the spec validates);
  8. `draft`.

  Before the catalogue has versions, rule 5 also accepts the sha256 of a film a run recorded, and rule 6 a latest run
  `awaiting-approval`, so productions made before the catalogue keep their phase. The spec is validated only when rule 7
  is reached.
- **Command guards.** `PHASE_COMMANDS` and `assertCommandAllowed(phase, command, id)`: `produce` and `render` in every
  phase except `retired` (in `in-production` the run lock fails at once, naming the holder); `resume` in `interrupted`,
  `failed` and `cancelled`; `cancel` in `in-production`; `approve script`, `approve film` and `deliver` in every phase
  except `retired` and `in-production`; `retire` in every phase except `in-production`. A refusal names the remedy
  (`fae retire <id> --undo`, wait or cancel). `approve film --version n` and `deliver --version n` are also guarded by
  the version's own status (`assertVersionCommandAllowed`: `review` or `approved`, and for `deliver` its film present),
  not by the phase alone: an approved film must stay deliverable after a later experimental draft run failed.
- **Retire.** `fae retire <id> [--note] [--undo]` sets or removes `production.json` `retired` under the record lock,
  while it holds the project's run lock, so no run can start meanwhile. `runPipeline` refuses a retired production
  before it takes the lock, and again inside the record update that starts the run.
- **Recorded options and resume.** A run records `HistoryEntry.options` (quality, shots, stop-after stage, narration,
  frames or frame range, audio, workers), never `force`. `fae resume <id>` replays them (`resumePlan`,
  `replayRunOptions`) as a new run with `resumeOf`; the resumed run gets `resumedBy` as an annotation, its status stays.
  A run that names a `resumeOf` that does not exist, or that is not `interrupted`, `failed` or `cancelled`, is refused
  before it records anything. A run from before recorded options is replayed with its quality only, and `fae resume`
  says so.
- **Cancellation.** `fae cancel <id> [--reason] [--force]` finds the run in progress by the run lock's token (the
  `running` entry whose `runner.token` is the lock owner's) and writes `output/<id>/runs/<runId>/cancel.request`
  `{by, at, reason}` atomically; a request already there is kept, with its time. The run looks for the file about every
  second (`CANCEL_POLL_MS`, one timer for the whole run, not per executor), and also before every stage and every
  attempt of a stage: once found, it aborts the run's `AbortController`, whose signal every stage and executor receives,
  and the run ends `cancelled` with `cancel: {by, at, reason}`. An aborted run never starts another attempt of a stage.
  SIGTERM is sent only to a process that can be reached (same host and PID namespace) and only to a `cli` owner (a
  `fae produce`, `render` or `resume`); a `queue` owner is never signalled, because it runs other jobs in the same
  process, unless `--force` is given and the request has been ignored for 30 s (`FORCE_AFTER_MS`). A run on another
  host stops at its next check. `fae cancel` also cancels the queue job of the run.
- **Signal path.** `onInterruption` (`src/pipeline/run-signals.ts`) first runs the synchronous exit hooks
  (`runSyncExitHooks`, through which a frame writer flushes its manifest), then records the run synchronously
  (`recordRunEndSync`, under the record lock or through the run-end journal) as `cancelled` when the run's cancel request
  exists (`interruptionEnd`), else `interrupted`, then exits (130 or 143).
- **Heartbeat.** The run merges `{runId, pid, host, heartbeatAt, status, stage, stages}` into
  `output/<id>/runs/<runId>/progress.json` at every stage start and end and at most every 2 s, keeping the keys other
  writers add (jobs, frames, estimate). It is display only: it compares the clocks of possibly different hosts, so no
  decision reads it. `fae status` shows the phase and, for a run in progress, its run, stage and heartbeat age, and
  names `fae resume` for an unfinished production.
- **Queue.** `QUEUE_TRANSITIONS`: `queued` to `running` or `cancelled`; `running` to `done`, `failed`, `queued` or
  `cancelled`; `failed` to `queued` while attempts remain; `done` and `cancelled` are terminal. A job records the run of
  its attempt (`runId`) and who cancelled it (`cancel`). `queue cancel <jobId>` cancels a queued job at once and a running
  one through its run's cancel request; `completeJob` never queues a cancelled job again. `claimNext` recovers the jobs of
  a dead runner by their run: a cancelled run makes the job `cancelled`, anything else `queued`. `queue run` runs each job
  with the lock role `queue`; a job whose project another live run holds is put back without counting the attempt and
  is not taken again in the same pass; a job whose last attempt ended `interrupted` or `failed` is resumed (`resumeOf`).

## Reasons

- One table and one function make every status change checkable and leave a trail; the tests enumerate every cell.
- A derived phase cannot go stale: a dead process, a released lock or a new catalogue version changes it at once.
- Checking the completion evidence at the transition, not in each stage, means a stage that is skipped, faked or
  reordered can never produce a `succeeded` run without its verdict.
- A request file reaches a run on any host that shares the output directory, and polling it centrally means an executor
  needs only to check one signal at its frame boundaries; it never reads pipeline paths.
- Signalling only a `cli` owner keeps a cancel of one queue job from ending the whole queue.

## Consequences

- New history entries carry `transitions`, `options` and, when cancelled, `cancel`; a resumed entry gains `resumedBy`.
  Existing entries are not rewritten, except that a run the reconciler ends gains its transition.
- A run that reaches its end without a QC verdict now ends `failed` instead of `succeeded`. No real run is affected: the
  QC stage always sets the verdict.
- A run ended by a full disk is `interrupted`, not `failed`.
- `produce`, `render` and `resume` refuse a retired production.
- The queue runner no longer burns attempts on a busy project, and never re-runs a cancelled job.
- `fae help` lists `cancel`, `resume`, `retire` and `queue cancel`; `fae status` prints a `phase:` line first.

## Differences from the plan

- `finish()` became `settle()`, which changes the entry in memory; the runner writes the entry once at the end, as before.
- `RunResult` (the stages' contract in `run-context.ts`) is not changed: `runner.ts` exports a wider `RunResult` that
  adds `cancelled` and `interrupted`, and a `RunControl` with the lock role, an `onStart(runId)` callback (the queue links
  its job to the run) and the poll interval.
- Rules 5 and 6 of the phase have the history fallbacks described above, for productions made before the catalogue.
- A frame range is recorded in `options.frames` as `a-b` (the record type has one `frames` field) and replayed as a range.
- The cancel helpers (`requestCancel`, `cancelSignalDecision`, `writeCancelRequest`, `runOfLock`) live in
  `lifecycle.ts`; the CLI composes them with the queue's `cancelJobByRun`, so `lifecycle.ts` does not import the queue.
- A full disk ends a run `interrupted` in the runner (the transition table names it); the disk budget that prevents it
  is a later package's.
- Two existing tests changed because their subject changed: `tests/pipeline-seams.test.ts` now allows
  `run-signals.ts` to import the core exit hooks (and checks that those import node built-ins only), and
  `tests/cli-commands.test.ts` lists the new command files and their help lines.

## Left to other packages

- The executors' per-frame check of the run's signal (the streaming Three.js render, the frame renderer, the Cycles line
  loop) and stopping Chromium, ffmpeg and Blender on abort belong to the frame-persistence and scheduler packages. The
  retry loop of a single shot (`stages/render.ts`) should stop retrying once the run's signal has aborted; the runner
  already refuses a new attempt of a stage.
- `approve film --version` and `deliver --version` call `assertCommandAllowed` and `assertVersionCommandAllowed` once the
  catalogue and delivery packages give them a version to check.
- The exit code of `fae produce` and `fae render` for a cancelled run (the shared command helper is not this package's).
