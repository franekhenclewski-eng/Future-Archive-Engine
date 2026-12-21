# ADR-036. Job model and in-process render scheduler

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 5. The render stage runs its shots as a
job graph on an in-process scheduler. With kept frames off (every quality tier today), it renders the same shots into
the same files under the same keys as before; the gate is a parity test on real renders (see "Evidence"). The behaviour
changes are listed under "Behaviour changes".

*Amendment (2026-12-21, WP11):* kept frames are on at every tier since 2026-12-21 (ADR-037, amendment 2026-12-21). The
shots and their keys are unchanged. Switching the tiers on does not change an intermediate given render 2.6.1, which
gives both Three.js encodes the same x264 arguments: the encode from kept frames gave the streamed intermediate's sha256
on one shot of each of ARCHIVE 001, 002 and 003 at every tier, measured on one machine (AVX-512, x264 164 r3108).
Render 2.6.1 itself changed the bytes of streamed Three.js intermediates on an AVX-512 CPU (and wherever x264's threaded
lookahead decided otherwise; ADR-037, "Decision, per backend"), so those are no longer the files "as before" above
describes. The stage now also writes each Three.js shot's frames (released once the shot verified) and its
`frames.json`, and admits every Three.js job against the disk (ADR-043).

## Problem

Before this change the render stage was a set of workers (`runShotWorkers`) taking shots from a queue, with a promise
chain that let one Cycles render run at a time. That left five problems:

- **No record of the work.** What a shot did (attempts, errors, why it did not run) was only in the log. Nothing said,
  while a run was going, which shots were done, running or waiting.
- **One shot was one opaque call.** Kept frames, encoding from kept frames and verification are separate steps with
  their own resources (a browser, Blender, ffmpeg). The worker loop could not express steps, dependencies or admission.
- **Shots queued on the Blender chain still ran after a permanent failure.** A worker claimed a shot first and joined
  the chain second. Once a shot failed for good, the shots already waiting on the chain still started.
- **Retries ignored the run.** The retry loop was inside the shot render. A retrying shot kept retrying after an abort
  or after another shot's permanent failure.
- **Memory was checked once.** The worker count was planned from the memory free at the start; a Cycles render (Blender
  peaks at 1.7–1.9 GB, `docs/PERFORMANCE.md`) was never checked against the memory left when it started.

## Alternatives

1. **Keep the workers and the promise chain, and patch the two failure cases in place.** The smallest change. Still no
   job records, no dependencies and no per-job admission, so each later step (kept frames, encode, disk checks) would
   add its own loop.
2. **An external job queue** (a database, a daemon, a queue service or a workflow engine). Durable and distributable.
   It needs a service the project does not run (one container, one process, no paid services), and a run's work is
   short-lived and re-planned from content keys at every resume anyway.
3. **An in-process job graph and scheduler.** Planning is a pure function of content keys; a scheduler runs the jobs
   on bounded slots in the run's own process; journal files record what happened. Chosen.

## Decision

- **Job records** (`src/pipeline/jobs.ts`). A `Job` has a deterministic id (`kind[:shot[:first-last]]`, the range
  inclusive in the id, `frames` half-open), its dependencies, the slots it needs (`chromium`, `blender`, `ffmpeg`, and
  optionally `memMB` and `diskBytes`), its retry rule, its content key, its state, attempts, progress and last error.
  A `JobGraph` is the jobs of one run and their order. Every state change goes through `transitionJob`, which refuses
  a change that is not in `JOB_TRANSITIONS`:

  | From | Event | To |
  |---|---|---|
  | pending | its dependencies are done | ready |
  | pending | satisfied at plan time (a verified cache) | done (`cached: true`) |
  | pending | a dependency failed, was stopped or is blocked | blocked |
  | ready | a slot is granted | running |
  | ready | refused at admission (no executor, the disk check) | failed |
  | running | finished | done |
  | running | an error with attempts left | retry-wait, then ready after the backoff |
  | running | a `PermanentError`, or the last attempt failed | failed |
  | pending, ready, running, retry-wait | the run is aborted | interrupted, or cancelled with a cancel request |
  | pending, ready, running, retry-wait, blocked | the run settles without them | cancelled |

  done, failed, cancelled and interrupted are final: no row leaves them.
- **Planning** (`planJobs`) is pure. It is given the spec, the timeline, the backend plan, the run options, each shot's
  render key, the recorded shot states, the result of verifying the cached candidates, and the kept-frame inspection
  (an injected function). It plans one `render-frames` job per shot to render:
  - A shot whose recorded key equals its current key and whose file verified is planned done (cached). A forced shot is
    never cached. The stage verifies the candidates (`cachedCandidates`) before planning, because verifying reads files.
  - Order: the longest shot first, ties in spec order (as before).
  - A Three.js job needs one `chromium` unit and gets 3 attempts; a Cycles job needs one `chromium` unit (the scene is
    built in the browser), the `blender` unit and 1 900 MB of memory, and gets 2 attempts. The backoff is 0.
  - A frame range (`render --shot S --frames a-b`) plans `render-frames:S:a-b` for that shot, forced: its frames are
    rendered again, so none of them counts as reused, whatever the shot's kept frames. The validate stage still refuses
    the option until frame persistence (ADR-037) is implemented.
  - The render stage passes no kept-frame inspection yet (every shot has no kept frames and renders whole, as before);
    frame persistence wires it.
- **The scheduler** (`runJobs` in `src/pipeline/scheduler.ts`) runs a graph with one executor per job kind. It refuses a
  graph it cannot run (a job listed twice or missing from the order, an unknown dependency, a dependency cycle, a job not
  pending). Admission, in graph order:
  - the job's dependencies are done;
  - a unit of every slot it names is free (`chromium`: the planned worker count; `blender`: 1; `ffmpeg`: 1);
  - its `memMB` fits: the memory free now, but never more than the memory free at the start minus what running jobs were
    promised, less a 1 024 MB reserve. A job that does not fit waits and is checked again when a job ends or every 2 s.
    When nothing else runs it starts anyway, and the log and the journal say so (one render worker always started);
  - the disk check passes, when one is given (`DiskAdmissionError`, a `PermanentError`). The render stage gives none yet;
    resource admission (ADR-043) wires it.
- **Retries.** A failed attempt goes to `retry-wait`, then back to `ready` after `backoffMs × attempt`. It then waits for
  a slot like any job, in its place in the graph order: ahead of the jobs after it. The slot it left is given at once, so
  with no backoff (render jobs have none) the next job in the order may take it first. A `PermanentError` or the last
  attempt fails the job.
- **After a job fails for good**, the run stops claiming work: no shot that has not started starts, and no attempt is
  retried (a job waiting for its retry, for its backoff or for a slot, or an attempt that fails afterwards, ends
  cancelled with the reason). The failure policy decides what happens to the jobs in flight:
  - `drain` (the render stage's policy): they finish. The remaining jobs of a shot already in flight may still start
    (with one job per shot today, there are none).
  - `fail-fast`: they are aborted through their signal and end cancelled.
- **Abort.** When the run's signal aborts, every job's signal aborts. Jobs in flight and jobs not started end
  `interrupted`, or `cancelled` when the run has a cancel request (`runs/<runId>/cancel.request`; asked once). An
  attempt that finishes anyway counts as done.
- **Settlement.** `runJobs` resolves only once no executor runs, with every job in a final state. The result names the
  failures in the order they happened, the abort and its reason, and the counts. A failure takes precedence over an
  abort in the result and in the stage's error. What the scheduler is given cannot break this: an event listener, a
  memory check or a cancel check that throws is recorded and treated as no answer (the memory is then not checked, the
  abort is not a cancel), and a disk check that throws refuses the job. A defect of the scheduler itself stops the
  graph: nothing more starts, the jobs in flight are stopped through their signal, and the error is thrown once they
  have ended.
- **Browser sessions** (`SessionPool`). One session per `chromium` slot, opened when a job on the slot first needs it and
  reused by the slot's next jobs (each shot reloads the page). A session is closed after a failed attempt (no attempt
  runs on a browser that failed), when its job is aborted (the render ends at its next frame), as soon as no job will
  need a `chromium` slot again, and at the end of the stage. An error closing a session is logged, never thrown.
- **The Blender slot.** The scheduler's `blender` slot (capacity 1) replaces the promise chain. A Cycles job holds it for
  its whole attempt, so the shot render is given a slot that runs its work at once.
- **The render stage** (`src/pipeline/stages/render.ts`) verifies the cached candidates, plans, plans the worker count
  (`planWorkers`, unchanged), runs the graph with one executor (`render-frames` calls `renderOneShot` with the job's
  signal), and saves each shot's state as it finishes. Its log lines are unchanged. Its outside world (the backend plan,
  the session opener, the shot render, the file check, memory and CPUs) can be replaced for tests (`RenderStageDeps`).
  It fails with the failed shot's error (a `PermanentError` as thrown, otherwise `shot S failed after N attempts: …`),
  with an `AggregateError` naming every failed shot when several failed, or with the abort reason.
- **Evidence in the run journal** (`output/<id>/runs/<runId>/`, never read back to decide anything; a resume re-plans
  from content keys):
  - `jobs.json`: `{schema: 'fae.jobs/1', runId, stage: 'render', failurePolicy, slots, order, jobs}`, rewritten at every
    transition;
  - `events.jsonl`: one line per transition (`type: 'job'`, the job, from, to, event, attempt, the browser slot, the
    error of a failed attempt, the reason of a final state), one per memory decision (`type: 'memory'`), and one per
    cached job at plan time;
  - `progress.json`: the job counts, frames (total, reused, rendered, to do), each shot's state and progress, and an ETA
    measured on the frames rendered in this run. Written at every transition and at most every 2 s while frames come in.
    Fields another writer put there (the run's heartbeat) are kept.

  A journal write that fails is logged once; the render goes on. A signal (`fae cancel`'s SIGTERM, Ctrl-C) ends the
  process before the scheduler sees an abort: while its jobs run, the render stage holds a synchronous exit hook
  (`core/exit-hooks.ts`, run by the signal handler before it records the run) that records every job not yet ended as
  the abort would have (`cancelled` with a cancel request, else `interrupted`; a blocked job `cancelled`, the reason
  `the run was cancelled: interrupted by SIGTERM` and its `not started:` / `not retried:` forms) in all three files
  (since X19 O2; before, they kept the job `running` while `production.json` said `cancelled`).
- `runShotWorkers` stays, as a thin adapter over `runJobs` for a plain list of shots: its tests keep the contract of the
  render-worker fix (`docs/production/adr/ADR-044-pipeline-seams.md`). The render stage does not use it.

## Behaviour changes

1. After a shot fails for good, a Cycles shot waiting for the Blender slot does not start. Before, it had been claimed by
   a worker and queued on the promise chain, so it ran.
2. A shot whose attempt fails after another shot failed for good, or after an abort, is not retried; nor is a shot whose
   retry is still waiting (for its backoff or for a free worker) when that happens. Before, the retry loop inside the
   shot ignored both.
3. A retry waits for a free worker like any job. With fewer workers than shots, other shots may render between two
   attempts of a shot; before, the worker retried at once. A failed attempt still never reuses the browser it failed on.
4. A Cycles shot gets 2 attempts instead of 3. Cycles is opt-in (off by default), so no ARCHIVE film is affected.
5. A Cycles job waits until its memory fits beside the jobs already running.
6. Each run writes `jobs.json`, `events.jsonl` and `progress.json` in its journal.

Unchanged: render keys, shot files, the cache rule (a current key and a file that verifies), the longest-first order, the
worker count, the log lines and `ShotState`.

## Reasons

- Planning that is a pure function of content keys and an injected inspection is testable without a browser, and a
  resume never trusts an old record of jobs.
- One scheduler for every job that needs a browser, Blender or ffmpeg gives the later steps (kept frames, encode,
  verification) dependencies and admission without another loop.
- In-process, because the project runs in one container and one process; the durable state is the content-keyed files
  and `production.json`, not a queue.
- The run stops claiming work after a permanent failure because such a failure is usually systemic (the spec, the
  runtime, the toolchain), and its fix often changes the render keys of other shots too: shots rendered after it would
  often be rendered again. Nothing in flight is lost, and a resume renders what is not up to date.

## Consequences

- A run in which a shot fails for good early leaves fewer shots rendered than before; the resume renders the failed
  shot and the shots that did not start.
- A Cycles shot reads the job's signal before it builds its scene, before it starts Blender and after Blender ends
  (frame persistence, ADR-037), so an abort while the scene contract is built starts no Blender
  (`tests/cycles-stop.test.ts`). A Blender process already running is not stopped by an abort (`runBlender` takes no
  signal): the stage waits for it to finish, as it did before. A Three.js render stops at its next frame: the shot render
  reads the signal before every frame, and its browser is closed.
  *Amendment (2026-12-20, WP11):* since cycles 0.8.2 (Part VI X1: commit 43a027c, merged in a8f0e70) a running
  Blender is stopped by the abort: `runBlender` takes the job's signal, sends SIGTERM, then SIGKILL after 3 s
  (`src/engines/cycles/blender.ts`); the frames it finished are kept and the attempt ends with the abort
  (`tests/cycles-abort.test.ts`).
- The shot render receives a shallow copy of the run context with the job's signal; it must not assign run-context
  fields (it assigns none).
- `fail-fast` is available to callers of `runJobs`, but no run option selects it for the render stage yet.
- Tests: `tests/jobs.test.ts` (transitions, planning), `tests/scheduler.test.ts` (the scheduler with fake executors),
  `tests/render-stage.test.ts` (the stage with fakes: caching, order, concurrency, the Blender slot, retries, failures,
  abort, cancel, journal), `tests/render-stage-parity.test.ts` (real renders, needs Chromium and ffmpeg) and
  `tests/render-workers.test.ts` (the adapter, unchanged).

## Evidence

- Parity gate (`tests/render-stage-parity.test.ts`): on a two-shot copy of a testbed at draft, the stage with 1 worker,
  the stage with 3 workers (two run side by side, one per shot) and `renderOneShot` shot by shot on one session give the
  same sha256 for each shot file, the same render keys and the same `ShotState` fields. It needs Chromium and ffmpeg,
  and is skipped where either is missing (CI has no Chromium for vitest yet).
- The two failure cases fail against the code before this change. The previous render stage took no injected
  dependencies, so it was run with equivalent module mocks (the browser session, the backend plan and the shot render):
  it started the two Cycles shots queued behind a shot that failed for good, and retried a shot whose attempt failed
  after another shot's permanent failure.
- The review of this package added regression tests, each failing on the code before its fix:
  - a retry that waits for a slot is not started after another job failed for good, nor after an abort
    (`tests/scheduler.test.ts`, `tests/render-stage.test.ts`);
  - a frame range counts none of its frames as reused (`tests/jobs.test.ts`);
  - a defect while a job starts is thrown instead of leaving `runJobs` waiting for ever (`tests/scheduler.test.ts`);
  - the progress log counts each frame of a shot once, so its overall count and ETA neither pass the total (a Three.js
    retry renders its failed attempt's frames again) nor fall short of it (a Cycles retry keeps the frames its failed
    attempt recorded and reports only those it renders) (`tests/render-stage.test.ts`). The render stage before this
    change passed the total the same way, and an automated review reported it there.
- The same automated review reported that a browser session whose close failed replaced the failed attempt's error and
  skipped its retry. The session pool cannot do that: a session leaves the pool before it is closed, and a close error
  is reported, never thrown (`tests/render-stage.test.ts`, "keeps a failed attempt’s own error …").

## Differences from the plan

- **`drain`.** The plan let independent shots finish so that a resume redoes only the failed shot. Here only the shots in
  flight finish; shots that have not started do not start (the render-worker fix and the Blender case above require
  it). A resume redoes the failed shot and the shots that did not start.
- **`planJobs` inputs.** The plan's signature had no render keys and no verification results. Keys depend on the runtime
  hash and the identity models, which the stage computes, and verification reads files, so both are inputs and planning
  stays pure.
- **One job per shot.** The kinds `prepare-characters`, `prepare-shot`, `encode-shot` and `verify-shot` are declared but
  not planned: the encode is still inside the shot render (frames are piped into ffmpeg) until frame persistence splits
  it, and character preparation (generated bodies, identity models) stays a linear step before the graph.
- **`fail-fast`** is implemented and tested in the scheduler, but the render stage always runs `drain`: no run option
  selects the policy yet.
- **Retry backoff** is 0 for render jobs (the plan gave none). The `ffmpeg` slot has capacity 1 (the plan allowed 2); no
  ffmpeg job exists yet.
- **Memory.** The budget is capped by the memory free at the start minus what running jobs were promised, because a job
  does not take its memory at once. Three.js jobs carry no `memMB`: the worker count already accounts for them.
- **Not recorded:** `peakRssMB` (no per-job measurement yet).
- **`progress.json`** has the plan's fields; its job counts add `waiting`, `cancelled` and `interrupted`, each shot adds
  its `attempts`, and a cached shot shows only its state and `cached: true`.
