# Development standards

Rules that keep the engine maintainable across short cloud sessions and several contributors (people and
Claude Code). The architecture and boundaries are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Every engine or module has

| Requirement | Where |
|---|---|
| Purpose and documented interface (inputs and outputs) | `docs/engines/<id>.md` and `index.ts` doc comments |
| Implementation and contract version (SemVer) and dependencies | `manifest.ts` (`dependsOn` lists contract ranges) |
| Error handling | Throw `Error` with the cause and the fix (e.g. the command to run). The pipeline uses `PermanentError` for errors that a retry cannot fix. Never swallow an error to make a run pass. |
| Logging | The `Logger` passed in (`src/core/logger.ts`): structured data, no `console.log` in engine code. Everything lands in `output/<id>/logs/<runId>.jsonl`. |
| Configuration separate from code | style tokens → `src/core/style.ts`; series defaults → `config/series.json`; machine settings → `FAE_*` env ([CONFIGURATION.md](CONFIGURATION.md)) |
| Tests | `tests/*.test.ts`. Every bug fix in pure code gets a regression test. |
| Maintenance docs and changelog | `docs/engines/<id>.md` (engine changelog) and `CHANGELOG.md` (release notes) |
| Compatibility | `npm run fae -- engines` must say `compatibility: OK` |

## Code conventions

- TypeScript strict, ESM, `.js` import suffixes. Unused locals and parameters are compile errors; prefix an
  intentionally unused parameter with `_`.
- Formatting: Prettier (`npm run format`). CI runs `format:check`.
- No new runtime dependency without a reason in [TECH_STACK.md](TECH_STACK.md) and a licence check
  ([DEPENDENCIES.md](DEPENDENCIES.md)).
- Do not hard-code colours, typography, loudness, safe areas, lens ranges or pacing. They come from
  `src/core/style.ts`; update [VISUAL_BIBLE.md](VISUAL_BIBLE.md) in the same change.
- A new anchor, control or prop goes into `src/engines/render/library/catalog.ts` **and** the runtime.
- All repository content is in English.

## Workflow for a change

1. Work on a branch: the session branch or a dedicated branch for a larger change. Never commit or push directly to
   `main`; it changes only through a merged pull request. Who may merge which pull request is set out in CLAUDE.md
   ("Owner's standing consent" and "Public repository safeguards").
2. Run `npm run check` (typecheck + format + tests) before and after.
3. For visual or audio changes, run a look-dev still or a `--quality draft` production and **look at it**, or
   listen to it.
4. Bump the engine `version` in its `manifest.ts` and add a line to the engine changelog in
   `docs/engines/<id>.md`.
5. Review `git diff`. Check for secrets: no keys, tokens or `.env` files, and nothing from `output/` or `dist/`.
6. Commit with a descriptive message, then push the branch. No force-push. No history rewrites.

## Changing an engine's public interface

- **Compatible addition:** bump `contract` MINOR.
- **Breaking change:** bump `contract` MAJOR. Then update every dependant's `dependsOn` range and code in the same
  change. `npm run fae -- engines` and the architecture test catch anything left behind.
- **Adapter alternative:** keep the old export as a thin adapter over the new one for one release and mark it
  `@deprecated`. This lets dependants move one at a time.

## Upgrading, replacing, disabling or rolling back one engine

| Action | How |
|---|---|
| Upgrade | Change the engine's code only, bump `version`, run its tests and a draft. |
| Replace | Write the new implementation behind the same `index.ts` exports, with the same contract version. Keep the old one in git history. The cache keys pick up the change: renders through the bundle hash, narration through `NARRATION_VERSION`. |
| Disable | Optional engines only (`required: false`): add the id to `config/engines.json` → `disabled`. `models` disabled = no downloads; TTS and ASR that need an uncached model report why. |
| Roll back | `git checkout <good-commit> -- src/engines/<id> docs/engines/<id>.md`, then `npm run check` and `npm run fae -- engines`. If the contract no longer matches its dependants, the registry says which, and you roll those back too or keep an adapter. |

Narration providers are the main replaceable part. Each is a `TtsProvider` (`src/engines/audio/tts/types.ts`)
selected by `voice.provider` in the spec.

## Migrations

If a migration cannot be done safely, keep the original implementation and record the problem in
[KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md), the living list for every engine. Do not leave a half-migrated module.

## Graphify

The Graphify code graph indexes the repository's **default branch** only. It is a navigation aid: read the code
before you change it. After a merge to `main`, refresh it from the Graphify workspace (re-index the repository).
`tests/architecture.test.ts` computes the import graph from the working tree on every test run, so boundary checks
never depend on a stale index.
