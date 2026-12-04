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
`output/<id>/timing.json` has the per-shot breakdown of the last run.

What re-renders:
- The render cache key covers only what changes pixels (`visualShotKey` in `src/pipeline/cache.ts`).
- Editing narration, captions, overlays, sound, beats, descriptions or story metadata re-runs audio, captions,
  compose and QC, and **no 3D**.
- A transition re-renders its outgoing shot only when the handle length changes.
- Cached files are verified before reuse (frame count, size, sha256). Corrupt or truncated files are re-rendered.

Retries:
- A shot gets 3 attempts with a fresh browser.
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
```

Run final renders **in the background** (≈ 20–25 min for a 38 s film on 4 vCPU) and monitor the log tail; ETA is
printed every 30 frames.

## Approvals

- Script approval is bound to the spec hash, and any spec edit invalidates it.
  - It is a **human** gate. Record it (`approve <id> script` or `--yes`) only when the user has explicitly
    approved this script in the conversation. Never do it on your own initiative to get a render going.
  - Until then, use the look-dev tools: they need no approval.
    - `npx tsx src/cli/lookdev-story.ts --project <id> draft` — one still per shot;
    - `npm run fae -- stills <id> S05:1.8`.
- Film approval is bound to the MP4's sha256 and refused if QC failed. Only on the user's instruction.

## Resuming

Cloud containers are ephemeral: `output/` (renders, cache) is lost when the session ends, `projects/` is not.
In a new session: `scripts/setup.sh`, then re-run the same `produce` command. Within a session, an interrupted
run resumes from cached shots automatically. A shot failing 3 times stops the run with the error in the log;
fix and re-run.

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
