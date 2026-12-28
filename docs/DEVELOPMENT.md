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
2. Run `npm run check` (typecheck + format check + all tests) before and after. At the end of a stage, run
   `npm run verify` in the background (tiers, steps and exit codes in [TESTING.md](TESTING.md)) and paste its
   printed summary into the merge-commit or pull request body. It gives the local verdict and the CI state of HEAD;
   the Graphify review of HEAD is checked separately. The three verdicts are reported side by side, never merged
   into one.
3. For visual or audio changes, run a look-dev still or a `--quality draft` production and **look at it**, or
   listen to it.
4. Bump the engine `version` in its `manifest.ts` and add a line to the engine changelog in
   `docs/engines/<id>.md`.
5. Review `git diff`. Check for secrets: no keys, tokens or `.env` files, and nothing from `output/` or `dist/`.
6. Commit with a descriptive message, then push the branch. No force-push. No history rewrites. How work moves
   between branches and reaches `main`: [Branches and worktrees](#branches-and-worktrees),
   [Integrating into main](#integrating-into-main) and [Releases](#releases).

## Load of the machine

`npm run -s load` reads how loaded the machine is and says whether a heavy job (a render, Blender, a full test run) can
start. It needs nothing installed, not even `npm ci`, and works in a cloud session (Linux) and on Windows; it is written for a Mac too, but
not tested on one ([what each system gives](#load-and-power-on-linux-macos-and-windows)).

```bash
npm run -s load                      # one reading: verdict, processor, memory, disk, the busiest programs
npm run -s load -- --watch 10        # a line every 10 seconds, until Ctrl+C
npm run -s load -- --wait 60 && npm run check   # start when there is room; exit 3 when there is none within 60 minutes
mkdir -p output && npm run -s load -- --watch 60 --json >> output/load.ndjson   # a log, one JSON object per line
```

| Verdict | When | What to do |
|---|---|---|
| `room` | nothing below holds | a heavy job can start |
| `busy` | processor 85 % in use, load from 1 per core, under 5 GB of memory free, memory pressure `warn`, disk over 95 % used with under 50 GB free, or processor, load or memory not measured | start no further heavy job |
| `overloaded` | load from 3 per core (on Windows a full processor and 2 waiting threads per core), under 1.5 GB of memory free, memory pressure `critical`, or under 2 GB of disk free | let running work finish first |

The limits are in one place, `LIMITS` in `scripts/lib/machine-load.mjs`. They are amounts, not shares: Blender takes 2 to
4 GB on every machine, so an 8 GB Mac seldom has `room`. Free memory is what programs can still get: on Linux
`MemAvailable`, or what the memory limit of the container leaves when that is less (a cloud session has such a limit, and
a program that passes it is killed while the machine itself still has memory); on macOS all but what Activity Monitor
calls "Memory Used", since macOS keeps almost no empty pages; on Windows the free and the standby pages. A value the system
does not give is printed as "not measured". A line of `--wait` ends with the reasons: a full disk does not go away by waiting. When
nobody reads such a line for 5 s (a paused terminal, a full pipe) it is lost, and `--wait` keeps to its time and its exit code.

The tool only reads: it stops, starts and sends nothing. It prints the names of program files, never paths, arguments,
accounts or the titles that programs give themselves. It does not measure the graphics processor or the temperature:
macOS has no documented command that gives them without administrator rights.

## Power by priority

`npm run -s power` hands the machine out to tasks by their priority: the most important one gets what it can use, the
others what it leaves. It measures with the load monitor above, so it does not know the graphics processor either. It needs
nothing installed and no administrator rights. The text is about Linux;
[the table below](#load-and-power-on-linux-macos-and-windows) says what macOS and Windows do otherwise.

```bash
npm run -s power -- run --priority critical --name film -- npm run fae -- produce <id> --quality final
npm run -s power -- run --priority normal --memory 4 --wait 60 -- npm run check   # its turn, or exit 3 after 60 minutes
npm run -s power -- run --priority low --pausable -- ffmpeg -nostdin -i in.mov -crf 12 out.mp4   # may be held while others need the machine
npm run -s power -- status                   # who gets what, who waits, and why (--json for scripts)
npm run -s power -- set film normal          # another priority, for a task that waits or runs
npm run -s power -- manage --rules <file>    # the same shares for programs that something else started (Linux)
```

`run` waits until it is the command's turn, starts it, looks at it every 2 seconds and ends with its exit code; the output
is the command's own. While it waits it says why, on stderr. A message that nobody reads for 5 seconds (a full pipe, a terminal
paused with Ctrl+S) is lost, so that Ctrl+C and `--wait` work there too; `status` says it as well. What it does with a task:

| | |
|---|---|
| Share | nice 0, 7, 13 or 19 from `critical` to `low`: each step has about four times the share of the next, and an idle machine belongs to whoever wants it. On Linux with autogroup it sets the value of the session, because `nice` has no effect between two sessions there. A command that a program of a rule of `manage` starts gets the share of its own priority all the same |
| Turn | more important tasks start first. A command starts when the load monitor finds room, without what less important tasks take of the processor and without the memory that others asked for (`--memory`, in GB) and have not used yet. 1.5 GB of memory have to stay free beside what `--memory` asks for: `--memory 4` starts with 5.5 GB free. A task that asks for more than there is keeps every less important one waiting until its own `--wait` ends, so that these do not take what it waits for. With 1.5 to 5 GB free, equals that did not say their size run one after the other, so a computer with 8 GB gets through all of them; what waits names the one in the way, and `--memory` helps. A less important one, a server for example, keeps a more important one waiting for its first 5 seconds only. A `critical` one waits for memory and disk only, and a few seconds for another `critical` one that has just started |
| Hold | when a more important task misses a quarter of the processor it wants for 10 seconds, or memory runs out, the least important `--pausable` task is stopped (SIGSTOP), one every 10 seconds. It goes on when there is room again, after 5 minutes at the latest, and then runs for 30 seconds at least. Whoever started a program stands still before that program does, and goes on after it, so a shell with job control in the command does not see its jobs stopped; only a program that counts the SIGCHLD of the system does. What does not stand still within 10 seconds goes on and is tried again after 30. A program needs the processor to stop, so it has the full share for that moment, unless only nice values count (below). Not held is what the command stopped itself (it stays stopped), a group of processes with one that belongs to another account (`sudo`), and `script` with all that runs in it: it reads from a descriptor (signalfd) that its command was stopped and then stops itself, perhaps long after the hold, when nobody lets it go any more. Any other program that reads in this way is not held either. `status` says so when that is a part of the command or all of it, and then it is the next task's turn to be held. So it is after a signal that `run` passed on and the command survived (SIGUSR1, or SIGHUP to read its settings again): a command that was asked for something is not held any more |
| Memory | what is less important is what Linux ends first when memory has run out (`oom_score_adj`). The tool itself never ends a program |
| Workers | `FAE_POWER_WORKERS`, and `VITEST_MAX_WORKERS` unless you set it: all, three quarters, half or a quarter of the cores that the command may use, and 1 GB of memory for each. They are counted once, at the start: a command that runs keeps its number when the machine changes, while cores, memory limit and disk are read again at every look |

- **`--pausable` is a promise** of two things. The command has no time limit of its own: its clock goes on while it stands
  still, so a test run then reports tests that took too long, `timeout` ends its program and a connection breaks, though
  nothing is wrong. An encode or a compression has none; the renders and tests of this engine have some. And nobody waits for
  the command while it stands still: do not give it to one that has a lock. If the lock is taken outside, the order is
  `power run ... -- flock <file> <command>`, so that a command that waits for its turn has no lock yet. While a more important
  task waits for a lock that a less important one has, that one gets its share (Linux).
- **A held command never stays behind.** When its `run` ends, even by SIGKILL, it goes on. Ctrl+C and SIGTERM reach it.
- **A small share takes longer.** Beside a more important task that wants the whole machine a `low` one gets a few per cent of it.
  A command with short time limits, a test run for example, can miss them there too: give it `normal`, or its turn later.
- **Each task needs a log of its own.** Where several commands write into one pipe (`(a & b & wait) | tee log`), a Node program that
  prints there, `npm run` included, makes a full pipe refuse output instead of waiting, for all of them: one loses lines or ends with
  an error. `node scripts/power.mjs` does not do so, `npm run` in front of it does. Files (`a > a.log & b > b.log`) are safe.
- **The command has no terminal to ask on** (Linux and macOS): it is in a session of its own, so what asks on `/dev/tty`, as `ssh`,
  `sudo` and `git` do for a password, fails. Start such a command without `power run`.
- **There is no service.** Each `run` writes the state of its task to `fae-power-<uid>` (Windows: `fae-power`) in the
  temporary folder of the system and reads the others there: names, numbers and process ids, never a command line or a
  path. Commands with another `TMPDIR` (Windows: `TEMP`) do not see each other. The name is that of the program's file
  unless you give `--name`.
- **A task is only compared with tasks.** What runs without this tool keeps its full share, and is never touched.
- **A program that detaches itself is lost sight of** (Linux and macOS): when the command starts one in a session of its own and
  the program that started it ends at once (`setsid -f`, a daemon), the next look does not find it. It is neither held nor
  counted. On Linux with autogroup it has the full share, elsewhere it keeps the one that it took over, and always its place in
  the order of memory. A browser that the command started and still waits for is found.
- **`npm run` works in this repository's folder.** Elsewhere, `node <repository>/scripts/power.mjs run ...` does the same.
- **Where only nice values count** (Linux without autogroup, or with a processor share for each control group, as on many
  machines with systemd and in some containers), an ordinary account can take a share but not give it back. `set` to a higher
  priority then changes the turn and the holds, not the share, and `manage` takes nothing from the programs of its rules: they
  only count for the turn of others and in the order of memory. A command that is more important than one of these rules then
  keeps its full share too, or it would have less than they do. `status` says all of it, `manage` when it begins.
- **On macOS (not tested on a Mac) the share is the background state** (`taskpolicy`), because a nice value never comes back down there without
  administrator rights, and this state does. It is coarse: the program also gets less of the disk and the network, and the
  small cores on Apple silicon. So a less important task goes there only while a more important one misses the processor, the
  least important first, and comes back when that ends, when `set` gives it the higher priority, or, at the next `power`
  command, when its `run` was killed. That can miss a program that detached itself from the command:
  `taskpolicy -B -p <pid>` takes it out by hand. A program that was in the background before `power` first saw it stays there.
  One that somebody else puts there later comes out with the rest of its task: nothing on a Mac tells it from a program whose
  priority has sunk by itself, and to leave that one behind would be worse.
- **The kind of account does not matter**: an administrator's account on a Mac runs programs with ordinary rights too. `sudo`
  is neither needed nor advised, since the command and every file it writes would belong to root; `status` says when it runs so.

`manage` reads a JSON list of rules, kept outside git because it names folders of the machine. A folder means everything
that works in it, a `*` at the end everything whose folder begins so; the first rule that fits counts. It only sets shares:
it holds nothing, because the programs never agreed to it. A program that goes to work elsewhere gets the full share back, and
all of them do when it ends (nice 0, also one that had less before), or at the next `power` command when it was killed. What one
of them starts elsewhere gives back only what it took over at its start; a value that it was given otherwise stays. If the
program that started it is gone by the next look, nobody knows of it, and it keeps what it took over. `power status --rules <file>`
shows what it would find, and changes nothing.

```json
[
  { "name": "film", "priority": "critical", "folders": ["/work/repo"] },
  { "name": "lanes", "priority": "low", "folders": ["/work/lane-*"] }
]
```

## Load and power on Linux, macOS and Windows

**macOS is not tested.** What the macOS column says comes from Apple's documents and source and from tests that imitate a Mac;
neither command has run on a real one, because GitHub had no free runner. Linux and Windows have run for real.

Both commands need only Node on all three. The rest of the engine (`scripts/setup.sh`, Blender, Chromium) is not made for
Windows by this.

| | Linux | macOS (not tested) | Windows |
|---|---|---|---|
| Processor, free memory, disk, busiest programs | yes | yes | yes; one question to PowerShell for each reading |
| What waits | load | load | `queue`: the threads that wait for a core at that moment |
| Memory pressure | yes | yes | no: no documented value |
| Share | nice 0, 7, 13, 19, or that of the session | the full one, or the background while a more important task misses the processor | priority class: normal, below normal (`high` and `normal`) or idle. A higher class always goes first |
| What a task gets and misses | yes | yes: what it misses from the threads that are ready while the processor is full. A look every 2 to 7.5 seconds, by what `ps` costs | what it gets: after 10 seconds, then every one to two minutes, since the list of processes takes PowerShell about a second. Not what it misses |
| Hold (`--pausable`) | yes | yes | no: what Windows has for it is meant for debuggers. `status` says so; the class alone lets the more important task go first |
| Turn, `--memory`, workers, `set`, exit code | yes | yes | yes |
| Order when memory runs out | yes | no: no documented setting | no: no documented setting |
| `manage`, `status --rules` | yes | no: it reads the folders of programs from `/proc` | no: Windows does not tell the folder of a program |
| Ctrl+C | reaches the command | reaches the command | reaches the command. Ending `run` in the Task Manager also ends the command's first process, but not all that it started |
| Tried on a real machine | cloud session, Ubuntu 24.04, 4 cores | **no: not tested on a Mac**. `.github/workflows/load-macos.yml` would do it, by hand only | GitHub's runner, Windows Server 2025, 4 cores (`.github/workflows/load-windows.yml`, 2026-12-27) |

On Windows npm, npx and many other tools are batch files. `run` starts them through `cmd.exe` and hands over every argument
as it is, but refuses one with a double quote, a `%` or a line break (exit 126): nothing protects these there.

## Branches and worktrees

- **`main`** changes only through a merged pull request. Never push to it directly; never use an administrator or
  ruleset bypass.
- **The session branch** (`claude/<name>`) is assigned by the session tooling. It is the only branch a cloud session
  pushes, and it is reused for pull request after pull request.
- **Package branches** live in worktrees under `.claude/worktrees/` (git-ignored): one worktree per work package,
  local only, never pushed. Their names need no standard because they never reach the remote.
- Merged branches are deleted on GitHub automatically. Stale remote branches are the owner's to delete (O7 in
  [PUBLIC_REPOSITORY_SECURITY.md](security/PUBLIC_REPOSITORY_SECURITY.md)).

**Integrating a package into the session branch**

- One merge per package: `git merge --no-ff -m "WPn: <title>" -m "<body>"`. The body is the package's record: the
  files it owns, documentation deltas, acceptance evidence, the checks run with their results, and the Graphify
  state. Documentation deltas are collected later with `git log --merges --format=%B <group-base>..HEAD`.
- A single-commit fix may be cherry-picked instead, without `-x` (the source SHA never reaches the remote).
- Never merge the session branch back into a package branch: start the next package from the session head. Never
  leave a merge subject such as `Merge commit '<sha>'`.
- Before integrating, the package's own checks are green in its worktree. After integrating, `npm run check` (or
  `npm run verify`) is green on the session head before you push.

**Worktree hygiene**

- Remove a package's worktree right after its integration merge: `git worktree remove <path>`, then
  `git branch -d <branch>`. Use `git branch -D` only after `git cherry` or `git range-diff` shows that the content is
  in the session branch. Run `git worktree prune` at the end of a group.
- Never touch a locked worktree: a workflow is running in it.
- `npm run verify -- --preflight` lists the worktrees and the local branches already merged into `origin/main`.

**Clean-up after a stage**

When the last pull request of a stage (or of a Part of one) is merged, remove what the stage needed only for a while
(CLAUDE.md, "Clean-up after every finished stage"):

1. List the candidates: tracked files the stage added for one-off use (scripts, probes, fixtures, test projects,
   notes, plans), flags and fallbacks that the stage's activations made obsolete, exports and modules with no caller
   left (search with `git grep` and Graphify's callers), and local worktrees, package branches and caches.
2. Show that each one is dead: no reference in code, tests, docs, CI, `config/` or `package.json` scripts, and no
   documented command or kept record that needs it. Then remove it.
3. Keep what is in doubt, and list it in the stage report with the reason. Never remove the CHANGELOG, ADRs,
   `docs/reviews/`, licence files, production records, remote branches or pull requests, or the libraries, models
   and caches that films need (`node_modules`, `assets/cache`, the Blender install).
4. Removals of tracked files go in one clean-up pull request: `npm run check` and
   `node scripts/deps-report.mjs --check` pass without them, and its body names every removal with its evidence.
   Local worktrees, package branches and caches are removed directly (see "Worktree hygiene" above). The stage report
   lists both.

**Exception: disk more than 95 % full.** Read the use with `df --output=pcent /` in the preflight and after every merged
pull request. Above 95 %, the clean-up does not wait for the end of the stage: run steps 1 to 4 right after the next
pull request is merged, and remove everything that is not needed, including scratch renders and intermediate output that
no evidence or film needs. Step 3 still holds, and a worktree, branch or file that work in progress uses stays until that
work is merged. Read the use again afterwards and give both figures in the report.

## Integrating into main

**One open pull request per branch.** GitHub allows one open pull request per head branch, and a cloud session can
push only its session branch. While a pull request from the session branch is open, every push to that branch joins
it: the head SHA moves, CI runs again and Graphify reviews the new head. So:

- Keep one pull request open at a time. Keep the next group's work in its package worktree, or unpushed, until the
  open pull request is merged. If it has to be pushed earlier, say in the pull request that it joins it, and wait for
  the new CI run and review before merging.
- While pull requests are disabled (owner action O1), nothing reaches `main`. The first pull request after they are
  re-enabled carries everything the session branch holds beyond `main`; one pull request per group is possible only
  after that.

**Steps**

1. Open a pull request from the session branch to `main`. Its body follows the template
   ([pull_request_template.md](../.github/pull_request_template.md)).
2. Merge only when all three hold:
   - **Local:** the `npm run verify` verdict is pass. At minimum, `npm run check` and
     `node scripts/deps-report.mjs --check` pass, and the steps that did not run are named.
   - **CI on the head SHA:** `static-and-unit`, `unit-heavy`, `integration-render` and `secret-scan` succeeded.
     `draft-film` runs only when dispatched; skipped is not a pass, and it is not required.
   - **Graphify:** the review for the head SHA has completed and its findings are triaged (actionable defects fixed,
     each with a regression test). If it is pending or missing, the pull request and the report say so; it is never
     reported as passed.
3. Record the three verdicts (local, CI with the run id, Graphify) and the list of skipped tests in the pull request
   body, and copy them into the merge commit. `output/verify/` does not survive the container, so the pull request
   and the merge commit are the lasting record. When no pull request is possible, the integration merge commit's
   body carries the same.
4. Merge with a merge commit only (no squash, no rebase: docs and `.git-blame-ignore-revs` cite commits from the
   branch history): `gh pr merge <n> --merge --subject "<pull request title> (#<n>)" --body-file <summary>`. Do not
   pass `--delete-branch`: it deletes the local session branch too.
5. Afterwards, on the session branch: `git fetch --prune`, then `git merge --ff-only origin/main`. Fast-forward
   works when the branch has no commits beyond the merged head (the merge commit's second parent is that head). If
   the branch gained commits since, use a plain `git merge origin/main` instead; never rebase or reset. Then
   `git push -u origin <session-branch>` (GitHub deleted the branch on merge; without `-u` it shows as `[gone]`)
   and re-index Graphify.
6. Dependabot pull requests: merge only after `npm run check` and `node scripts/deps-report.mjs --check` pass. On
   such a branch run the gate before `npm ci`, which runs the lock's install scripts, and with plain node, never
   through `npm run`, which applies the branch's `.npmrc` to it ([DEPENDENCIES.md](DEPENDENCIES.md)). Pull requests
   from forks or from any other account: never without the owner's explicit approval in the conversation (CLAUDE.md,
   "Public repository safeguards").

No force-push and no history rewrite, ever.

## Releases

The pull request that closes a stage part renames the CHANGELOG's "Unreleased" heading to the next version and sets
`package.json` and `package-lock.json` to the same version. "(unreleased)" after a version heading means "not
tagged". The owner creates the tag and release `v<version>` on the merge commit: the session cannot push tags and
CI keeps a read-only token, so there is no tagging workflow.

## Changing an engine's public interface

- **Compatible addition:** bump `contract` MINOR.
- **Breaking change:** bump `contract` MAJOR. Then update every dependant's `dependsOn` range and code in the same
  change. `npm run fae -- engines` and the architecture test catch anything left behind.
- **Adapter alternative:** keep the old export as a thin adapter over the new one for one release and mark it
  `@deprecated`. This lets dependants move one at a time.

## Registries a change keeps in step

A change that adds one of the things below updates the matching registry or file in the same commit. Each rule but
the first is held by a test that compares the source tree with what is committed; the failing test names the file
and, where it can, the entry to write.

- **A new content or cache key:** hash it with `hashOf('stable-strict', v)` from `src/core/canonical.ts`
  ([ADR-049](production/adr/ADR-049-canonical-hashing.md)). The other encodings exist for the keys already recorded
  with them.
- **An engine's public exports:** an added name needs a minor `contract` bump in the engine's `manifest.ts`, a
  removed name a major one. Then update `tests/fixtures/engine-surface.json` with the entry that
  `tests/engine-surface.test.ts` prints.
- **A data format** (an id `fae.<area>[.<name>]/<n>` named in code or a comment under `src/`): a row in
  `docs/architecture/data-formats.json` with its owner, constant, writers and readers (`tests/data-formats.test.ts`).
- **A `FAE_*` environment variable:** one a user sets goes into `ENV_VARS` in `src/core/config.ts`, `.env.example`
  and [CONFIGURATION.md](CONFIGURATION.md); one FAE sets for a child process goes into `SET_BY_FAE` in
  `tests/env-registry.test.ts`, with the file that sets it.
- **A module in `src/pipeline`:** classify it as `run`, `command` or `harness` in the roles table of
  `tests/architecture-production.test.ts` (`FOLDER_ROLES`, `RUN`, `COMMAND`, `HARNESS`). An unclassified module
  fails.
- **A new folder under `src/`:** give it a unit and its stage in `UNITS` in `src/cli/architecture-map.ts`.
- **Imports between units, a manifest, an engine's activation or `data-formats.json`:** regenerate the architecture
  map with `npx tsx src/cli/architecture-map.ts --write`. It writes `docs/architecture/architecture-map.json` and the
  diagram in [architecture/FAE_ARCHITECTURE.md](architecture/FAE_ARCHITECTURE.md); `tests/architecture-map.test.ts`
  fails while either copy is out of date.

## Upgrading, replacing, disabling or rolling back one engine

| Action | How |
|---|---|
| Upgrade | Change the engine's code only, bump `version`, run its tests and a draft. |
| Replace | Write the new implementation behind the same `index.ts` exports, with the same contract version. Keep the old one in git history. The cache keys pick up the change: renders through the bundle hash, narration through `NARRATION_VERSION`. |
| Disable | By the switch the engine's manifest names in `activation` ([ADR-048](production/adr/ADR-048-engine-activation.md); `npm run fae -- engines` prints each engine's switch and its state now). `always` (story, render, character, audio, editing, qc; `required: true`): cannot be switched off. `engines-config` (`models` only): add it to `config/engines.json` → `disabled`; then no model is downloaded (as with `FAE_OFFLINE=1`), cached models are still used, and TTS and ASR that need an uncached model report why. `render-config` (`cycles`): `config/render.json` `backends.cycles.enabled`, or `FAE_CYCLES=1` for a session. `run-mode` (physics for garment physics, deformation, motion, character-detail): off unless a mode is asked for, with the command's `--mode` or the engine's variable (`FAE_GARMENT_PHYSICS`, `FAE_DEFORMATION`, `FAE_MOTION`, `FAE_CHARACTER_DETAIL`); unset means `disabled`. `resolveRunMode` (`src/core/run-mode.ts`) refuses every mode but `disabled` for ARCHIVE 001–003, and `production-opt-in` from the environment, without a project's opt-in, or while no production stage consumes the engine (`production: false` for all four). The compatibility check refuses any other id in `disabled`: a required engine, an unknown id, or an engine with another switch, for which the message names that switch. |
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

Graphify reviews exist only for pull requests. While pull requests are disabled (owner action O1), a commit has
no review: report it as missing, never as passed.

### Graphify findings: the ledger and `npm run graphify`

Every Graphify finding is a row of [reviews/GRAPHIFY_LEDGER.md](reviews/GRAPHIFY_LEDGER.md), the only record of
them. `npm run graphify` (`scripts/graphify.mjs`, on the parser `scripts/lib/graphify-ledger.mjs`, which
`tests/graphify-ledger.test.ts` tests) derives from it each finding's lifecycle state (DETECTED, TRIAGED, IN_PROGRESS,
FIXED, VERIFIED, REOPENED, ACCEPTED_RISK, FALSE_POSITIVE), the claims (a finding together with its repeats, counted
once), each review's coverage and the "Metrics" block. It stores nothing of its own, and only its `coverage` command
reads GitHub (`gh api` GET requests, locally; never in tests or CI). The ledger's rules 6 to 10 give the notes it reads.

- **Before work** (with the preflight, and before you change a file): `npm run graphify -- status` lists the open
  claims with their severity, the accepted risks, the fixes not yet verified, the latest review recorded for each pull
  request with its coverage, and whether a review of HEAD is recorded ("no review of `<sha>` recorded" when not).
  `npm run graphify -- match --file <path>` lists the open and fixed claims that name a file, so that a change does
  not reopen a fixed defect unseen.
- **After a Graphify review:**
  1. `npm run graphify -- next-id <pr>` numbers the findings (`P<pr>-<n>`, in the order of Graphify's list).
  2. Record the review section with its `Coverage:` line (`npm run graphify -- coverage <sha> --pr <n>` prints it from
     the check run) and its `Severity:` line.
  3. For each finding, `npm run graphify -- match --file <path> --symbol <name> --claim "<words>" --pr <n>` lists the
     earlier findings it may repeat; then reproduce it at the reviewed SHA (rules 3 and 4) and classify it, linked as
     `DUPLICATE of`, `RECURRING of` (a defect that holds again after its fix reached the reviewed commit) or
     `SIMILAR to` (a look-alike with another cause), or with no link.
  4. While a fix is under way, append `State: IN_PROGRESS at <commit> (pull request <n>)`.
  5. Once fixed ("fixed in" the commit, as before), commit, then `npm run graphify -- verify <id>` runs the finding's
     regression test in a temporary worktree of a commit without the fix (with HEAD's copy of the test) and at HEAD,
     and prints the `State: VERIFIED` note to append only when vitest reports that the test failed there and passed at
     HEAD. It refuses a working tree with an uncommitted change to a tracked file, since the run at HEAD reads the
     working tree, and a failure that never reached the code (a missing export at the old commit) is inconclusive.
     Read the failure it prints: whether the fix removes the cause is your judgment, written in Evidence. Without such
     a run the finding stays FIXED: a statement that it was fixed never makes it VERIFIED. `check` reads a note's form
     and commits, not the run; `npm run graphify -- verify <id> --recheck` runs the noted tests again.
  6. When the owner declines a fix, append `State: ACCEPTED_RISK at <commit> (<link to the owner's decision>)`.
  7. `npm run graphify -- report --write` writes "Metrics" again, then `npm run graphify -- check` must report no
     problem (exit 0; exit 3 means the git rules could not run, so the check is not complete), then `npm run check`.
- A review that is missing, pending, unfinished or partial is reported as such, never as passed or complete: its
  Coverage line says what it inspected, and no review covers more than the changed files of its pull request.
  `npm run verify` names what the ledger records for HEAD in P3 and in its Graphify verdict, which stays "not checked
  by this script".
