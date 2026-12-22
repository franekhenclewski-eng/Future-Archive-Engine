# ADR-035. Production lifecycle, run state machine and completion evidence

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 2 (group GA). Builds on the seams of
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
  `running`); `noteReconciled` records the transition of a run that `markInterruptedRuns` ended and, for a run its
  journal ended `cancelled`, who cancelled it (`cancel`, from the run's request file: the journal does not carry it).
- **Completion evidence.** A completion (`succeeded`, `awaiting-approval`) needs every item of `REQUIRED_EVIDENCE`
  (`src/pipeline/evidence.ts`; `qc` today, which the QC stage sets from its verdict). A missing item, or a QC verdict of
  `fail`, turns the completion into `failed` with the reason `evidence missing: qc` (or `evidence failed: qc (fail)`).
  `assertCompletionEvidence` throws `EvidenceMissingError` for callers that want to refuse instead. The video validation
  and the catalogue registration are checked the same way once their packages add them to the list.
- **Who writes which end.** The runner's end of the run (`settle`, which replaced `finish`): `stopped` for a
  `--stop-after` or `--shot` run, `succeeded` or `awaiting-approval` with evidence, `failed` for an error or a QC failure,
  `cancelled` when the run has a cancel request (whatever else ended it), `interrupted` when its abort signal fired
  without one or when the disk is full (ENOSPC: not the run's fault, so it can be resumed). The signal handler:
  `cancelled` with a cancel request, else `interrupted`. The reconciler: `interrupted` for a run whose process ended, or
  the end the run's journal records (`interrupted.json`, which the signal handler writes when it cannot write
  `production.json`): the run's entry whole, so a run whose finish was waiting for the record lock when the signal came
  keeps the end its finish set (stopped, succeeded, awaiting approval with its film, failed), else the status it names.
- **A finished run keeps its end.** The checks for a cancel request come before every stage and every attempt of a
  stage, never after the last stage a run makes: a run that has done all it was asked (stopped after the requested
  stage, or with its film registered) ends as it finished, and a request that arrives after that changes nothing. A
  cancel there would lose the record of a registered film and invite a resume that makes it again.
- **Production phase.** `productionPhase(record, spec, lockOwner, catalogue)` derives the phase, never stored. The first
  rule that matches wins:
  1. `retired`;
  2. `in-production` (the run lock's owner has not ended, by `dirLockOwnerEnded`; a run lock that is there but cannot
     be read counts as one: a run may be in progress, and the next run waits for that lock);
  3. the latest run's `interrupted`, `failed` or `cancelled` (a latest run still recorded `running` with no live owner
     reads `interrupted`; one of this boot of this machine and this PID namespace whose process still runs, a run of
     another output directory whose run lock is not this one, reads `in-production`);
  4. `delivered` (an approved version with a delivery whose retrieval was verified, automated or confirmed by a person);
  5. `completed` (the film approval binds the sha256 of a catalogue version's film);
  6. `review` (the newest catalogue version is in review);
  7. `ready` (the script is approved for the current spec and the spec validates);
  8. `draft`.

  Before the catalogue has versions, rule 5 also accepts the sha256 of a film a run recorded, and rule 6 the latest film
  a run recorded, when that run finished with it (`succeeded` or `awaiting-approval`) and QC did not fail it (registering
  such a film makes a catalogue version in review), so productions made before the catalogue keep their phase. A later
  run without a film (a `--stop-after` or `render --shot` run) does not hide it. The spec is validated only when rule 7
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
  says so. `production.json` is committed, so a hand edit or a merge can change a recorded option: one of the wrong type
  (a shot list that is not a list of ids, a worker count that is not a whole number of at least 1, a narration that is
  not a name) is refused, never replayed as it is. A worker count that was not a number (`--workers abc`) let the run
  plan its workers itself; it is not recorded (an older record's `null` is replayed the same way).
- **Options a run cannot honour are refused before anything is recorded.** The runner stops after `validate`,
  `preflight` and `render` only (`STOP_STAGES`); any other `--stop-after` stage is refused (it would run on to the end:
  at final quality, to a registered film that awaits approval), and so is a recorded one on `fae resume`. Shots the spec
  does not have (`--shot`, or a resume of a run whose shot has since been removed from the spec) are refused too: none of
  them would be rendered, and the run would still end `stopped`, as if they had been.
- **Cancellation.** `fae cancel <id> [--reason] [--force]` finds the run in progress by the run lock's token (the
  `running` entry whose `runner.token` is the lock owner's) and writes `output/<id>/runs/<runId>/cancel.request`
  `{by, at, reason}` whole, and only where there is none (written aside, then linked into place): a request already
  there is kept, with its time, also one that another `fae cancel` writes at the same moment. The run looks for the file
  about every second (`CANCEL_POLL_MS`, one timer for the whole run, not per executor), and also before every stage and
  every attempt of a stage: once found, it aborts the run's `AbortController`, whose signal every stage and executor
  receives, and the run ends `cancelled` with `cancel: {by, at, reason}`. An aborted run never starts another attempt of
  a stage.
  SIGTERM is sent only to a process that can be reached (same host and PID namespace) and only to a `cli` owner (a
  `fae produce`, `render` or `resume`); a `queue` owner is never signalled, because it runs other jobs in the same
  process, unless `--force` is given and the request has been ignored for 30 s (`FORCE_AFTER_MS`). A run on another
  host stops at its next check. `fae cancel` also cancels the queue job of the run.
  While the run lock is there but cannot be read (`dirLockHolder` gives `null`), which run holds it cannot be told:
  `fae cancel` refuses (`CommandNotAllowedError`, phase `in-production`), writes no request and signals no process;
  `fae resume` is refused as for any run in progress; `fae status` prints `run: (not known)` with the lock's path.
- **Signal path.** `onInterruption` (`src/pipeline/run-signals.ts`) first runs the synchronous exit hooks
  (`runSyncExitHooks(reason)`, through which a frame writer flushes its manifest and the render stage records how its
  jobs ended in `jobs.json`, `events.jsonl` and `progress.json`: ADR-036), then records the run synchronously
  (`recordRunEndSync`, under the record lock or through the run-end journal) as `cancelled` when the run's cancel request
  exists (`interruptionEnd`), else `interrupted`, with the stage in flight `failed` (detail: the reason) as an abort
  that reaches the stage records it, and writes the heartbeat once more (`status` the run's end, `stage: null`), then
  exits (130 or 143). Before X19 O2 the journal and the stage kept saying `running` after `fae cancel`. The runner installs it before it reports its
  start (`onStart`, where the queue links its job to the run), so a signal at any moment after the run is recorded is
  recorded too. Once the handler has recorded the end, the runner changes it no more.
- **Heartbeat.** The run merges `{runId, pid, host, heartbeatAt, status, stage, stages}` into
  `output/<id>/runs/<runId>/progress.json` at every stage start and end and at most every 2 s, keeping the keys other
  writers add (jobs, frames, estimate). It is display only: it compares the clocks of possibly different hosts, so no
  decision reads it. `fae status` shows the phase and, for a run in progress, its run, stage and heartbeat age, and
  names `fae resume` when the latest run ended `interrupted`, `failed` or `cancelled` (not for a latest run still
  recorded `running` from before runs kept their process: the phase reads `interrupted`, but it cannot be resumed).
- **Queue.** `QUEUE_TRANSITIONS`: `queued` to `running` or `cancelled`; `running` to `done`, `failed`, `queued` or
  `cancelled`; `failed` to `queued` while attempts remain; `done` and `cancelled` are terminal. A job records the run of
  its attempt (`runId`) and who cancelled it (`cancel`). `queue cancel <jobId>` cancels a queued job at once and a running
  one through its run's cancel request. The request is written only for the run in progress (the run lock's run), and
  only when it is the job's run: a job claimed again keeps the run id of its previous attempt (an ended run) until its
  new run starts, and that run gets the request as it starts (`onStart`) and stops before its first stage. While the
  project's run lock cannot be read, `queue cancel` cancels the job and says that no run was asked to stop.
  `completeJob` never queues a cancelled job again. A runner is dead when it has certainly ended as a lock holder has
  (`staleDirLock`: the job records its runner as a lock records its owner): `process.kill(pid, 0)` alone kept a job
  `running` for ever once its runner's pid belonged to another process (a reboot, a wrap-around; internal review of the
  run lifecycle, `tests/queue.test.ts`). A job claimed by an older version, or by a runner of another host, is still
  judged by its pid alone. A runner of this host in another PID namespace (a restarted container) cannot be checked: its
  job stays `running`, since a live one must never be run twice, and `queue run` names it and says how to settle it
  (`fae queue cancel`, then add the production again). `claimNext` recovers the jobs of a dead runner by their run: a run
  that finished (`succeeded`, `awaiting-approval` or `stopped`, the ends `completeJob` records as `done`; the runner died
  before it recorded the job) makes the job `done`, never run again (a second run would make the film again: at final
  quality, another film awaiting approval); a cancelled run, or a run that did not finish and has a cancel request
  (`production.json` can still say `running`: the runner was killed, or its signal handler could write the end only to
  the run's journal), makes the job `cancelled`; anything else `queued`. A job made `done` or `cancelled` this way
  finishes when its run ended. `queue run` runs each job with the lock role `queue`; a job whose project another live run
  holds is put back without counting the attempt and is not taken again in the same pass; a job whose last attempt ended
  `interrupted` or `failed`, or whose runner died while it ran (its run still recorded `running`, which the new run's
  start records `interrupted` first), is resumed (`resumeOf`); a job refused for a reason another attempt cannot change
  (a retired production, a run that cannot be resumed) fails without another attempt.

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
- A cancel request that arrives after a run's last stage leaves the run's end as it was (`stopped`, `succeeded`,
  `awaiting-approval` or `failed`): `fae cancel` says so.
- `produce`, `render` and `resume` refuse a retired production.
- `produce --stop-after` refuses a stage other than `validate`, `preflight` and `render` (it used to run the whole
  pipeline), and `render --shot` refuses a shot the spec does not have or an empty shot id (it used to render nothing,
  or skip the empty id, and end `stopped`). Nothing is recorded for a refused run.
- The queue runner no longer burns attempts on a busy project, never re-runs a cancelled job, and never re-runs a job
  whose run finished before its runner died.
- `fae help` lists `cancel`, `resume`, `retire` and `queue cancel`; `fae status` prints a `phase:` line first.

## Differences from the plan

- `finish()` became `settle()`, which changes the entry in memory; the runner writes the entry once at the end, as before.
- `RunResult` (the stages' contract in `run-context.ts`) is not changed: `runner.ts` exports a wider `RunResult` that
  adds `cancelled` and `interrupted`, and a `RunControl` with the lock role, an `onStart(runId)` callback (the queue links
  its job to the run) and the poll interval.
- Rules 5 and 6 of the phase have the history fallbacks described above, for productions made before the catalogue.
- `claimNext` also cancels the job of a dead runner whose unfinished run has a cancel request; the plan named only a run
  recorded `cancelled`, which misses a runner killed outright and a signal handler that reached only the run's journal.
  It also completes (`done`) the job of a dead runner whose run had finished; the plan queued it again, which runs the
  whole production a second time.
- The runner refuses a stop stage it cannot stop after and shots the spec does not have, and `replayRunOptions` refuses
  recorded options of the wrong type; the plan did not name these checks, and without them such a run is silently a
  different run.
- `queue run` does not retry a job whose refusal another attempt cannot change (`CommandNotAllowedError`,
  `PermanentError`); the plan's retry rule covers failures that can.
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
- The exit code of `fae produce` and `fae render` (`src/cli/commands/produce.ts` and `render.ts`, not this package's
  files): they exit 1 only for `failed`, so a run that ends `cancelled` (a request noticed by the poll, for example from
  another host) or `interrupted` (a full disk, which ended `failed` and exited 1 before this package) exits 0. They
  should exit 1 for `failed`, `interrupted` and `cancelled`, as `fae resume` does. A run ended by a signal exits 130 or
  143 from the signal handler already.
