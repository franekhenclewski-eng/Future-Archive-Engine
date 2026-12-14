# CLAUDE.md — working rules for this repository

Future Archive Engine renders vertical documentary shorts from a JSON spec. Read README.md for the commands and
docs/ARCHITECTURE.md for the module map before changing code.

## Session start (cloud)

```bash
scripts/setup.sh          # idempotent: ffmpeg, npm ci, chromium check, runtime build
npm run check             # tsc + vitest — must be green before and after your change
npm run fae -- status archive-001-the-last-signal
```

`output/` does not survive the container. Resuming = re-running the same command: the runner skips stages and
shots whose content hash is unchanged (within one container) and `production.json` keeps the history across
sessions.

## Hard rules

- **No secrets in git.** API keys go in environment variables / the environment's secret store only.
- **No paid services, paid APIs or paid installs** without the user's explicit approval. External TTS providers
  are stubs that refuse to run unless `FAE_TTS_APPROVED=1` — do not set it on your own.
- **Licences must be verifiable.** Only original procedural content, or assets with a licence file committed next
  to them (see `assets/fonts`). No downloaded models/textures/sounds without that.
- **Never claim scratch narration is real narration.** Flite output is labelled scratch; the QC narration check
  warns about it. Report it as such.
- **Never fake results.** Do not say a film rendered, a test passed or QC passed unless you ran it and read the
  output. Look at the contact sheet / frames before calling a visual change good.
- **No heavy binaries in git**: no MP4s, frame dumps, WAVs or large textures. A small JPEG contact sheet in
  `docs/` is fine. See docs/ASSET_STRATEGY.md.
- Do not delete files without understanding them; do not rewrite history.

## Owner's standing consent and direction

- **Pull requests:** you may create, approve and merge (integrate) pull requests without asking first, once the
  checks are green.
- **Direction:** at every stage, steer the work towards activating features in production for the long term.
  Plan each feature's path from validation-only to production (flags, defaults, QC gates), and activate it once its
  checks and QC pass. The hard rules above still apply.

## How to work

- The spec is the single source of truth. Creative changes go into `projects/<id>/project.json`, then
  `npm run fae -- validate <id>`. Anything the validator cannot catch belongs in the validator.
- Colours, typography, loudness, safe areas, lens ranges and pacing come from `src/core/style.ts`. Never
  hard-code them elsewhere; update docs/VISUAL_BIBLE.md in the same change.
- New anchors/controls/props must be added to `src/engines/render/library/catalog.ts` (shared contract) *and* implemented
  in the runtime, otherwise the validator and renderer disagree.
- Look-dev loop for visual work: `npx tsx src/cli/lookdev.ts <id> preview S05:1.8 S09:2.1` → open the PNGs in
  `output/<id>/lookdev/` → adjust → repeat. Use `final` quality only for the last check.
- Preview a whole film with `--quality preview` (~4× faster) before a final render.
- Re-render a single shot with `npm run fae -- render <id> --shot S05`.
- Rendering at final quality takes ~20–25 min per film on 4 vCPU (AO + DOF + reflections, ~3 s/frame): run it
  in the background and work on something else.

## Skills

`.claude/skills/` has one skill per production role (story-architect, 3d-scene-builder, cinematic-camera,
character-animation, audio-designer, shorts-editor, quality-control, production-manager). Use them; keep them
in sync with the code when you change an interface they describe.

## Conventions

- TypeScript strict, ESM, `.js` import suffixes. No new runtime dependency without a reason in docs/TECH_STACK.md.
- Tests in `tests/*.test.ts` (vitest). Every bug fix in pure code gets a test.
- Commit on the session branch; never commit `output/`, `dist/`, `node_modules/`, `.env`.
- All repository content in English.
