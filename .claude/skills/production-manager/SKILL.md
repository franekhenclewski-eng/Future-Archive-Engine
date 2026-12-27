---
name: production-manager
description: Run and manage Future Archive productions end to end — approvals, full or partial renders, the queue, resuming after an interrupted cloud session, run history and delivery. Use when asked to produce/re-render a film, check production status, or manage multiple films.
---

# Production manager

## Pipeline

`validate → script-approval → preflight → bodies → runtime → framing → render → audio → captions → compose → qc → register →
film-approval` (`STAGES` in `src/pipeline/run-context.ts`; the runner is `src/pipeline/runner.ts`, one module per stage
in `src/pipeline/stages/`). `preflight` runs the checks of `fae preflight` before the first frame; `register` makes the
film a catalogue version (below). Each stage logs to `output/<id>/logs/<runId>.jsonl`; stage status is in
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
The stage `bodies` is there only for a cast with a generated body: it makes and measures the bodies before anything is
drawn, then the spec and the preflight are checked again on the measured feet.
Each run writes `output/<id>/runs/<runId>/render-config.json` (`render-config@1.0.0`, `src/pipeline/render-config.ts`):
every setting the run was made with and where its value came from, and the downgrades (what the run used that is not
what was asked for: a tier below final, a Cycles shot drawn by Three.js, a cast member drawn procedurally although its
identity model was asked for, scratch narration, no sound, streamed frames, a master asked for and not made, an
upscale). The run's characters through the production contract are in
`runs/<runId>/characters.json` (stage render, `prepareCharacters`). When the spec asks for `master-prores@1.0.0`, the
editing master is `<film>.master.mov` beside the film, and `<id>-v<NNNN>-master.mov` in the version directory.

**Catalogue (versions).** The `register` stage makes every film, of every quality, a numbered version
(`src/pipeline/catalogue.ts`, docs/production/adr/ADR-040-output-catalogue.md): its files go to
`output/<id>/outputs/v<NNNN>-<quality>/` (the film and its master hard-linked; captions, preview, poster, the QC files,
`render-report.json`, `render-config.json`, `characters.json` and `manifest.json` copied; all read-only), and its entry to
`projects/<id>/catalogue.json` (committed). The protected ARCHIVE films use `output/<id>/catalogue.local.json` instead,
untracked; only their approved finals also go to `projects/<id>/catalogue.json`, when one is approved. Per quality other than final, the 5 newest versions keep their files (`DRAFT_HISTORY_KEEP`); an older one is
pruned unless it is pinned (approved, or delivered at least once). Finals are never pruned. `fae catalogue list|show`
reads it, `fae catalogue verify <id> [v<n>]` re-hashes a version (in the output directory it was registered in, when
that is a directory of the checkout; else in this run's). A cached re-run makes a new version, also of the same bytes:
versions are runs' results. New runs no longer write `output/<id>/history/`
(`src/pipeline/draft-history.ts` is legacy: `fae status` still lists what older runs left there). Like all of
`output/`, version files do not survive the container; `production.json` and a committed `catalogue.json` do.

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
  contract starts no Blender. A Blender render already running is stopped: SIGTERM, then SIGKILL 3 s later
  (`BLENDER_KILL_GRACE_MS` in `src/engines/cycles/blender.ts`); the frames it finished are kept for the next run, the
  frame it was drawing is not counted as failed, and the log says `cycles: Blender stopped by the abort`. After
  another shot's failure, the attempts already running finish (a Cycles shot that then starts Blender included).
- A full disk is never retried: the run ends `interrupted` (`diskFull` in `src/pipeline/runner.ts`). Free space
  (`fae clean`, below) and resume.
- Audio, captions and compose get 2 attempts (transient ffmpeg failures).
- Validation and approval failures are never retried.

## Common operations

```bash
npm run fae -- status <id>                              # approvals, cached shots, last 5 runs, a run in progress
npm run fae -- preflight <id> [--quality q] [--json]    # the checks a run makes before its first frame; renders nothing
npx tsx src/cli/production-plan.ts <id> [--quality q] [--shot S01,S02] [--json]   # per shot: every value and its source
npm run fae -- produce <id> --quality preview           # fast check of the whole film (540×960)
npm run fae -- produce <id> --workers 3                 # final; only changed shots re-render
npm run fae -- render <id> --shot S05,S06               # force-render specific shots, stop after render
npm run fae -- produce <id> --force                     # re-render everything
npm run fae -- produce <id> --stop-after validate       # dry run of the gates
npm run fae -- queue add <id> --quality final && npm run fae -- queue run
npm run fae -- framing <id> [--shot S08]                # framing preflight, no rendering (seconds)
npm run fae -- exposure <id> [--shot S07]               # 3 draft stills per shot judged like QC (~5 s/shot)
npm run fae -- states <id>                              # the four film states
npm run fae -- cancel <id> [--reason "…"]               # stop the run in progress; it ends cancelled
npm run fae -- resume <id>                              # a new run with the options of the latest unfinished one
npm run fae -- retire <id> [--undo]                     # produce/render/resume refuse the production until --undo
npm run fae -- frames <id> [--quality q]                # kept frames per shot: verified, missing, failed, stale
npm run fae -- clean <id> [frames] [shots] [versions] [outbox]   # free disk space; no category = dry run
npm run fae -- catalogue show <id> [v<n>]               # the versions, or one with its outputs and deliveries
npm run fae -- approve <id> film [--version=<n>]        # only on the user's instruction (default: newest final in review)
npm run fae -- deliver <id> [--version=<n>]             # package a catalogue version into delivery/v<NNNN>-…/
npm run fae -- deliver <id> --transport=outbox --target=claude-file   # and stage it (recorded `staged`)
npm run fae -- deliver --verify <dir>                   # re-hash a package and decode its media; exit 1 on a
                                                        # changed, missing or extra file, or a bad decode
npm run fae -- retitle <id> --title "T" [--rename]      # only on the user's decision
npm run verify -- --quick                               # inner loop: environment, typecheck, format, quick tests
```

Run final renders **in the background** (≈ 20–25 min for a 38 s film on 4 vCPU) and monitor the log tail; every 30
frames a shot's line gives `overall` (frames done of the run's total, the frames a resume keeps from an earlier run
included) and the ETA (from the frames this run rendered). When other heavy work shares the machine, start the render with
`npm run -s power -- run --priority critical --name film -- npm run fae -- produce <id> --quality final`, and the other
work with a lower priority (docs/DEVELOPMENT.md, "Power by priority"): the film gets what it can use, the rest what it leaves.

Before a long run, `fae preflight` shows what the run would refuse or warn about: the spec and policy, engine
compatibility, ffmpeg, Chromium, the renderers and Blender, the characters (bodies, identities, the production contract
`characters.contract`, flags, detail), narration and ASR, fonts, a writable output, disk space, worker memory, the
kept frames (`resume.frames`: how many each shot would reuse; `resume.stale`: kept frames whose inputs changed, which
the render discards and `fae clean <id> frames` frees) and the protection of the ARCHIVE films
(`src/pipeline/preflight.ts`). The run's own `preflight` stage makes the same checks.

Verification of a change (not of a film): `npm run verify -- --quick` in the inner loop; `npm run verify` (13–15 min,
in the background) at the end of a stage. It reports three verdicts that are never merged: local, CI for HEAD, and
Graphify, which it never checks (`scripts/verify.mjs`, docs/TESTING.md). CI has no Blender, so the Blender tests skip
there. `npx tsx scripts/blender-validation.mjs` makes the artefacts they read and runs every gated file (`GATED_FILES`
in `scripts/lib/blender-validation.mjs`) and the C10 measures (docs/production/BLENDER_VALIDATION.md).

Characters in a run: the render stage prepares every cast member once through the character production contract
(`prepareCharacters`, `src/pipeline/character-production.ts`, ADR-045) and records it in `runs/<runId>/characters.json`;
preflight's `characters.*` checks read the same contract.
"the foot of … was measured on another build" means that the Blender sources of the characters changed: run
`npm run fae -- characters measure`, commit the file, run again. `FAE_CHARACTER_DETAIL=validation` makes QC compute a
character plan per cast member into that file (nothing reaches a renderer); preflight refuses it for the ARCHIVE films.
To rehearse a production run, use the scenario testbeds (`testbed-production-film`: five shots, two characters,
synthetic Kokoro narration; `testbed-lighting-matrix`: one staging under four light rigs), never an ARCHIVE film.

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
- Film approval is bound to the MP4's sha256 and to a catalogue version (`approve <id> film --version=<n>`; without
  it, the newest final in review). It is refused if QC failed, if the film is not final quality, or after "changes
  requested". Only on the user's instruction.
- Run results: a **final** run ends `awaiting-approval` (the film waits for the user). A **draft / preview** run
  ends `succeeded` with the `film-approval` stage `not-applicable`: a review copy is never awaiting approval.
  `failed` means a stage or QC failed. `stopped` means the run ended early on request (`--stop-after validate`
  or `render`, and `fae render`, which stops after the render stage) and made no film. `interrupted` means it
  ended without finishing: Ctrl-C (SIGINT) or SIGTERM (recorded, with `finishedAt`, before the process exits with
  130 or 143), or a process found gone later (see Resuming).

## Resuming

Cloud containers are ephemeral: `output/` (renders, cache) is lost when the session ends, `projects/` is not.
In a new session: `scripts/setup.sh`, then re-run the same `produce` command; it renders the film again from the
spec. Within a session, an interrupted run resumes from cached shots automatically, and `fae resume <id>` starts a new
run with the options of the latest interrupted, failed or cancelled one (never `--force`). A shot failing 3 times
stops the run with the error in the log; fix and re-run. `fae cancel <id>` ends a run `cancelled`: it is never resumed
on its own. Its journal says so too: `progress.json` (`status: cancelled`, no stage running), `jobs.json` and
`events.jsonl` (each unfinished render job `cancelled`), and the stage it stopped is `failed` in `production.json`.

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

A Three.js shot keeps its frames by default (`config/render.json` `frames.persist` is `png` at every tier since
2026-12-21, ADR-037): they are written to `output/<id>/frames/<quality>/<shot>/` with `frames.json`, the shot is encoded
from them, and they are deleted once its intermediate verifies (`frames.retain: until-shot-verified`; the manifest
stays). At every tier (`FRAME_RESUME_CAPABLE`) an interrupted shot resumes from its last recorded frame, after the
overlap canary renders that frame again and finds it equal; a mismatch discards the set and logs
`seek-nondeterministic`. `--frames none` streams the frames into the encoder for one run (no frames on disk, nothing to
resume from); the run records it as the `frames-none` downgrade. The kept-frame mode does not change the intermediate:
the encode from files and the streamed encode give the same bytes, by construction (both use the same x264 arguments
since render 2.6.1) and as measured on one machine (one shot of each ARCHIVE film per tier, ADR-037).

A Cycles shot also resumes inside the shot. Its frame folder keeps `frames.json`, which holds the render key
(contract, set, Blender sources, Blender version) and a SHA-256 per finished frame. A re-run keeps the frames whose
key and hash still match and that are complete PNGs, and Blender renders only the missing ones. A changed input
discards every frame (`src/engines/cycles/resume.ts`; the log line `cycles resume` gives the `reused`, `toRender` and `discarded` counts, and the report gives `resumedFrames`). A frame file without a record (an orphaned Blender's, after a kill of the runner) is deleted too, and the run's `render-report.json` counts every deleted frame file in `framesDiscarded`.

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
What each backend is for, what must match between them and what they cost on this machine (Blender 5.0.1):
docs/production/RENDERERS.md §2 and §5.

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

## Disk space

`fae clean <id> [frames] [shots] [versions] [outbox] [--quality q] [--dry-run] [--yes] [--json]`
(`src/pipeline/clean.ts`, docs/production/adr/ADR-043-resources-retention.md) takes the run lock, so it fails while a
run of the project is in progress. Without a category it only shows what each would free. `frames`: kept frames once
their shot's intermediate verifies for them, and stale frame sets; `shots`: stale shot intermediates; `versions`: the
bytes of old unpinned versions (5 kept per tier; an orphan version directory only with `--yes`); `outbox`: outbox
staging of a version once its own send, or the latest send of that version to the same target, is `automated` or
`user-confirmed` (one that no send records only with `--yes`). Temporary files of writers that have ended, and the
stagings of deliveries that have, are always removed.

Kept Three.js frames need room while a shot renders: up to about 420 MB for a 102-frame final shot (218 to 420 MB on
ARCHIVE 001 to 003). Each Three.js render job is admitted against the free space of the output disk at the bound
(width × height × 2.4 bytes a frame, about 508 MB for such a shot) plus `frames.reserveMB` (2048); a job that does not
fit ends the run `interrupted` (disk), resumable once space is freed. With several workers each shot in flight holds
its own set. On a nearly full disk free space first (`fae clean`), or stream with `--frames none` for that run.

## Delivery checklist

1. QC status `pass` or `warn` with understood warnings, and production readiness `ready-for-review`. A blocked
   film (for example scratch narration) can be shown to the user as a draft only.
2. Contact sheet and key frames inspected (quality-control skill).
3. `fae deliver <id> [--version=<n>]` packages a catalogue version (default: the approved one, else the newest in
   review) into a new `delivery/v<NNNN>-…` directory; a production without catalogue versions gets the older package
   of its last film. `--transport=local|outbox|github-artifact` (outbox with `--target=claude-file|claude-artifact`)
   also stages it. `--version`, `--transport` and `--target` take their value after `=`. Send the file to the user;
   do not commit MP4s.
4. A staged delivery is recorded `staged` and prints `staged for <transport>[/<target>]; retrieval not verified`: never
   report it as received. It moves on only by a receipt from the sending side
   (`fae catalogue receipt <id> v<n> --delivery=<d> --sent-sha256=<sha> [--state=sent|automated|failed]`) or by the
   person's own confirmation that they played it
   (`fae catalogue confirm <id> v<n> --delivery=<d> --note "…" [--sha256=<their copy's>]`, recorded under
   `FAE_OPERATOR` unless `--by` is given). `sent` is not retrieved. Retrieval states: `not-tested` < `staged` < `sent`
   < `automated` < `user-confirmed`; `failed` is apart (ADR-041).
5. Commit `projects/<id>/production.json`, `catalogue.json` and `script.md` so the history survives the session
   (a protected ARCHIVE film has a `catalogue.json` only once one of its finals is approved).
