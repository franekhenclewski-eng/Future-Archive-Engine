---
name: production-manager
description: Run and manage Future Archive productions end to end — approvals, full or partial renders, the queue, resuming after an interrupted cloud session, run history and delivery. Use when asked to produce/re-render a film, check production status, or manage multiple films.
---

# Production manager

## Pipeline

`validate → script-approval → runtime → render → audio → captions → compose → qc → film-approval`
(`src/pipeline/runner.ts`). Each stage logs to `output/<id>/logs/<runId>.jsonl`; stage status is in
`output/<id>/state.json`; the run history (status, timings, QC result, output hash) is appended to
`projects/<id>/production.json` (committed).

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

Run final renders **in the background** (≈ 10–12 min for 43 s on 4 vCPU) and monitor the log tail; ETA is
printed every 30 frames.

## Approvals

- Script approval is bound to the spec hash. `--yes` on `produce` records it — use only when the user asked for
  an autonomous run or has reviewed `script.md`. Any spec edit invalidates it.
- Film approval is bound to the MP4's sha256 and refused if QC failed. Only on the user's instruction.

## Resuming

Cloud containers are ephemeral: `output/` (renders, cache) is lost when the session ends, `projects/` is not.
In a new session: `scripts/setup.sh`, then re-run the same `produce` command. Within a session, an interrupted
run resumes from cached shots automatically. A shot failing 3 times stops the run with the error in the log;
fix and re-run.

## Workers

Default workers = CPU count − 1. Each worker is one Chromium (≈ 600 MB RAM at final quality). 3 workers on
4 vCPU scale nearly linearly; more than CPU count slows everything.

## Delivery checklist

1. QC status `pass` or `warn` with understood warnings (scratch narration is a warning — tell the user).
2. Contact sheet and key frames inspected (quality-control skill).
3. Film file + `.srt` side-car from `output/<id>/final/`; send to the user; do not commit MP4s.
4. Commit `projects/<id>/production.json` and `script.md` so the history survives the session.
