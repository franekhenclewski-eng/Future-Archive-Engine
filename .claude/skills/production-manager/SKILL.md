---
name: production-manager
description: Run and manage Future Archive productions end to end — approvals, full or partial renders, the queue, resuming after an interrupted cloud session, run history and delivery. Use when asked to produce/re-render a film, check production status, or manage multiple films.
---

# Production manager

## Pipeline

`validate → script-approval → runtime → framing → render → audio → captions → compose → qc → film-approval`
(`src/pipeline/runner.ts`). Each stage logs to `output/<id>/logs/<runId>.jsonl`; stage status is in
`output/<id>/state.json`; the run history (status, timings, QC result, output hash) is appended to
`projects/<id>/production.json` (committed). Each history entry records the engine version (package version, git
commit, runtime bundle hash, Node) and where the time went (rendered vs reused shots, frames, ms/frame, workers).
It also records the process that runs it (`runner`: pid, PID namespace, start time and lock token). The repository
is public, so `runner.host` names no machine: it is `host-` and 16 hex digits of a salted SHA-256 of the host name
(the salt is `output/.host-salt`, never committed; `recordedHost` in `src/pipeline/production.ts`).
Its error text and file paths name no local directory either: the checkout is written `.`, an
output directory outside it `$FAE_OUTPUT_DIR`, the home directory `~`, as HOME and as the user database name it
(`withoutLocalPaths`, `recordedPath` in `src/core/paths.ts`); `state.json` and the logs keep the full paths for
debugging.
`output/<id>/timing.json` has the per-shot breakdown of the last run.
Draft and preview runs are also archived to `output/<id>/history/<quality>/<runId>/` (film, captions, QC report,
contact sheet, manifest with the film's sha256), newest 5 per quality (`src/pipeline/draft-history.ts`); `fae status`
lists them. Finals are not archived there (approval binds to the delivered file). Like all of `output/`, the
history does not survive the container; `production.json` does.

What re-renders:
- The render cache key covers only what changes pixels (`visualShotKey` in `src/pipeline/cache.ts`).
- Editing narration, captions, overlays, sound, beats, descriptions or story metadata re-runs audio, captions,
  compose and QC, and **no 3D**.
- A transition re-renders its outgoing shot only when the handle length changes.
- Cached files are verified before reuse (frame count, size, sha256). Corrupt or truncated files are re-rendered.

Retries:
- A Three.js shot gets 3 attempts and a Cycles shot 2; a retry never runs on a browser that failed. Once another shot
  has failed for good or the run was aborted, no shot or retry that has not started starts (no browser opens for it,
  nothing runs in the Blender slot), a failed attempt is not tried again, and the stage fails with that failure or the
  abort reason. After an abort, a Three.js render stops at its next frame and a Cycles shot still building its scene
  contract starts no Blender; a Blender render already running is not interrupted, and the stage waits for it. After
  another shot's failure, the attempts already running finish (a Cycles shot that then starts Blender included).
- Audio, captions and compose get 2 attempts (transient ffmpeg failures).
- Validation and approval failures are never retried.

## Common operations

```bash
npm run fae -- status <id>                              # approvals, cached shots, last 5 runs
npm run fae -- produce <id> --quality preview           # fast check of the whole film (540×960)
npm run fae -- produce <id> --workers 3                 # final; only changed shots re-render
npm run fae -- render <id> --shot S05,S06               # force-render specific shots, stop after render
npm run fae -- produce <id> --force                     # re-render everything
npm run fae -- produce <id> --stop-after validate       # dry run of the gates
npm run fae -- queue add <id> --quality final && npm run fae -- queue run
npm run fae -- framing <id> [--shot S08]                # framing preflight, no rendering (seconds)
npm run fae -- exposure <id> [--shot S07]               # 3 draft stills per shot judged like QC (~5 s/shot)
npm run fae -- states <id>                              # the four film states
npm run fae -- deliver <id>                             # package the last film (see docs/ASSET_STRATEGY.md)
npm run fae -- deliver --verify <dir>                   # re-hash a package against its manifest.json; exit 1 on a
                                                        # changed, missing or extra file
npm run fae -- retitle <id> --title "T" [--rename]      # only on the user's decision
```

Run final renders **in the background** (≈ 20–25 min for a 38 s film on 4 vCPU) and monitor the log tail; ETA is
printed every 30 frames.

## Approvals and film states

Run policy (`src/pipeline/policy.ts`):
- **final** quality needs an approved script and a production narration provider (`config/series.json`
  `finalProviders`: kokoro, file). Without both it is refused.
- **draft / preview** may run with an unapproved script to test corrections. The run is recorded as
  UNAPPROVED and is blocked from production readiness. `--narration flite` is an explicit, recorded override
  for drafts. Scratch narration is never narration-ready.

Approvals:
- Script approval is bound to the spec hash, and any spec edit invalidates it (`states` shows `stale`).
  - It is a **human** gate. Record it (`approve <id> script`) only when the user has explicitly approved this
    script in the conversation. Never do it on your own initiative to get a render going, never with `--yes`
    on the user's behalf.
  - Until then use drafts and look-dev: `fae exposure`, `fae framing`, `fae stills`,
    `npx tsx src/cli/lookdev-story.ts --project <id> draft`.
- Four separate states (`fae states <id>`):
  1. technical QC (PASS / WARN / FAIL);
  2. production readiness;
  3. creative review (`fae review <id> accept|changes` — the user's verdict);
  4. final approval.
  A technical PASS is never an approval.
- Film approval is bound to the MP4's sha256. It is refused if QC failed, if the film is not final quality, or
  after "changes requested". Only on the user's instruction.
- Run results: a **final** run ends `awaiting-approval` (the film waits for the user). A **draft / preview** run
  ends `succeeded` with the `film-approval` stage `not-applicable`: a review copy is never awaiting approval.
  `failed` means a stage or QC failed. `stopped` means the run ended early on request (`--stop-after validate`
  or `render`, and `fae render`, which stops after the render stage) and made no film. `interrupted` means it
  ended without finishing: Ctrl-C (SIGINT) or SIGTERM (recorded, with `finishedAt`, before the process exits with
  130 or 143), or a process found gone later (see Resuming).

## Resuming

Cloud containers are ephemeral: `output/` (renders, cache) is lost when the session ends, `projects/` is not.
In a new session: `scripts/setup.sh`, then re-run the same `produce` command; it renders the film again from the
spec. Within a session, an interrupted run resumes from cached shots automatically. A shot failing 3 times stops
the run with the error in the log; fix and re-run.

One run per project at a time. A run holds the run lock `output/<id>/.run.lock` (`src/pipeline/dir-lock.ts`) for
its whole length. A second run of the same project fails at once with "another run of this project is in progress",
naming the holder's pid, host and start time, and records no history entry. Wait for that run to end. Remove the
lock by hand only if that run has certainly ended: a lock left by a process that has ended on this host is taken
over by the next run on its own.

A run killed without a word (SIGKILL, the container gone) stays `running` in `production.json` until it is
reconciled:
- the next run of the project records it `interrupted`, with an `error` saying its process ended (no `finishedAt`:
  when it ended is not known);
- `npm run fae -- status <id>` already shows it as `interrupted` but writes nothing.

The runner does not handle SIGHUP (a closed terminal). Outside a Three.js render it ends the process without a word,
as above; during one, Playwright only closes the browser and the process goes on (the shot is retried with a new
browser). Run a long production detached from any terminal that may close.

A `running` entry counts as ended (`markInterruptedRuns` in `src/pipeline/production.ts`) when:
- it ran on this host and in this PID namespace, and its pid is gone or now belongs to a process started at another
  time. A run is known as this host's by the host id of this output directory's salt, or, on Linux, by this
  machine's kernel boot id and PID namespace: a run started with another `FAE_OUTPUT_DIR` (its own salt, its own run
  lock) is checked by its pid too, so it is never marked while it runs;
- it ran anywhere else (another host; or this one before a restart, with `output/` and its host salt removed since;
  or with another output directory on a machine that has no kernel boot id), and it no longer holds the project's
  run lock. A run lock that is there but cannot be read (another user's, a read that fails, of
  another format, damaged) may still be that run's: such an entry stays `running` as long as the next run would wait
  for that lock. An empty or cut-short lock unchanged for 30 s counts as no lock: the next run takes it over (a run
  records its entry only once its lock is written whole).

A live run is never marked. An entry from before runs recorded their process has no `runner`, cannot be checked,
and `fae status` shows it as `running?`.

A Cycles shot also resumes inside the shot. Its frame folder keeps `frames.json`, which holds the render key
(contract, set, Blender sources, Blender version) and a SHA-256 per finished frame. A re-run keeps the frames whose
key and hash still match and that are complete PNGs, and Blender renders only the missing ones. A changed input
discards every frame (`src/engines/cycles/resume.ts`; the log line `cycles resume` gives the `reused`, `toRender` and `discarded` counts, and the report gives `resumedFrames`).

## Render backends

Three.js draws every shot by default. A shot asks for a backend with `render.backend`; a shot without one takes
`backends.default` from `config/render.json` (committed: `"threejs"`, so such a shot asks for Three.js).
`render.backend` always wins over the default. A shot that asks for Cycles, by either route, is drawn by
Blender/Cycles only when the backend is switched on (`config/render.json` `backends.cycles.enabled`, or
`FAE_CYCLES=1` for one session), the shot has no blockers and Blender is installed; otherwise it falls back to
Three.js and the run log and `output/<id>/state.json` say why. `fae validate` and `fae estimate` follow the same
default (`src/pipeline/backends.ts`); shot QC judges each shot by the backend that drew it, from its record in
`state.json` (a shot with no record: the same default; `src/pipeline/shot-qc.ts`). Profiles follow the run quality
(draft → draft, preview → review, high → high, final → production). Before a Cycles run:
`npm run fae -- hardware` (Blender, devices) and `npm run fae -- estimate <id> --quality <q> --cycles` (time and
disk, measured vs theoretical). Cycles renders one shot at a time and costs seconds per frame even at draft on
CPU. Never switch an ARCHIVE film to Cycles without the user's decision; testbeds in `testbeds/` are for that.

## Workers

Default workers = CPU count − 1, capped by available memory (cgroup-aware): `WORKER_MEMORY_MB` in
`src/engines/render/profiles.ts`.

| Quality | Memory per worker |
|---|---|
| final | 1450 MB (Chromium measured at ~1160 MB peak, plus the x264 encoder) |
| preview | 1100 MB |
| draft | 900 MB |

A 1 GB reserve is kept. The log says when memory, not CPU, limited the worker count. `--workers N` can lower the
count, but never above the memory cap. 3 workers on 4 vCPU scale nearly linearly; more than the CPU count slows
everything.

## Delivery checklist

1. QC status `pass` or `warn` with understood warnings, and production readiness `ready-for-review`. A blocked
   film (for example scratch narration) can be shown to the user as a draft only.
2. Contact sheet and key frames inspected (quality-control skill).
3. Film file + `.srt` side-car from `output/<id>/final/`; send to the user; do not commit MP4s.
4. Commit `projects/<id>/production.json` and `script.md` so the history survives the session.
