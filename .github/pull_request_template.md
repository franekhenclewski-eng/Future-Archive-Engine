## Summary

<What changes and why, in two to five lines. Plain English. No personal names, e-mail addresses, home paths, session
links or at-sign mentions: the body becomes the merge commit's message, which is public history.>

## Scope

- Stage, Part and work package: <for example "Stage III Part VI (global stage 4), WP3", or "none">
- Group: <group name, or "none">

## Checks on the head SHA

Skipped is not passed: name every step or test that did not run, and why.

- Local: <`npm run verify` verdict (pass, fail or incomplete); or, at minimum, `npm run check` and
  `node scripts/deps-report.mjs --check` with their results>
- Skipped tests: <file and title with the reason, or "none">
- CI: run <run id>. static-and-unit: <result>; unit-heavy: <result>; integration-render: <result>; secret-scan: <result>; draft-film:
  <result, or "not dispatched">
- Graphify review for this SHA: <completed, findings triaged (each fixed with a regression test, or why it is not
  actionable) | pending | missing>. Never "passed" while it is pending or missing.
- Graphify ledger: <`npm run graphify -- check` result (exit 0 only counts with the git rules run); the review's
  Coverage line as recorded (complete, partial or unknown; a partial review is not a complete one); the findings'
  derived states from `npm run graphify -- status`; or "no review to record">

## Content rules

- [ ] Narration: scratch (Flite) output is labelled scratch, and nothing claims it is real narration.
- [ ] No heavy binaries (MP4, WAV, frame dumps, large textures), no secrets, no personal data.
- [ ] CHANGELOG.md and the engine changelogs updated where behaviour changed.
- [ ] Documentation deltas: <documents changed, and documents that still need a change; or "none">

## Owner actions

<Owner actions O1–O8 (docs/security/PUBLIC_REPOSITORY_SECURITY.md) that this pull request needs, changes or
completes; or "none">
