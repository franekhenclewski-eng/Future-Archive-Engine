# How-to recipes

Short, tested procedures. Each command is real; the expected output is described in words.

## Make a new film from a topic

```bash
npm run fae -- new archive-004-salt-flat --topic "A survey team finds a radio beacon buried in a salt flat" --archive 4
```

This writes `projects/archive-004-salt-flat/`:
- `project.json`, the spec;
- `concepts.md`, three scored concepts;
- `script.md`.

Force choices with `--structure <id>`, `--world <id>` and `--title "…"`. List the options with
`npm run fae -- structures`.

Then:
1. `npx tsx src/cli/lookdev-story.ts --project archive-004-salt-flat preview` → open
   `output/_lookdev/story/archive-004-salt-flat.jpg`. Every shot should be readable.
2. `npm run fae -- validate archive-004-salt-flat`: no errors. Read the `story:` warnings.
3. A person reads `script.md` and approves it: `npm run fae -- approve archive-004-salt-flat script`.
4. `npm run fae -- produce archive-004-salt-flat --quality preview`, then `produce` at final quality in the
   background.
5. Read `output/<id>/qc/report.md` and look at the contact sheet. A person watches the film and approves it with
   `approve <id> film` (see [Find, check and approve a version](#find-check-and-approve-a-version)).

## Next-generation film (ARCHIVE 004+) with the shared characters and the hybrid backend

The film is made exactly as above; these steps add the shared cinematic cast and, where the user decides it,
Cycles for chosen shots. Nothing changes for films that do not opt in.

1. **Cast from the library.** In `project.json` `cast`, use identities that have a `cinematic` build
   (`npm run fae -- characters list` marks them): `researcher-hb04`, `operator-ops11`, `security-sec02`. A new
   person is a new `CharacterDef` in `src/engines/character/characters.ts` with a `cinematic` block, then
   `npm run fae -- characters export` and `npm run check`. Never re-describe a character inside a shot.
2. **Stage with what both backends perform.** Standing acting the Blender library performs: `idle`, `look`,
   `look-around`, `point`, `press`, `reach`, `type`; one `walk` per shot; held prop `tablet`. Other clips are fine
   but keep their shot on Three.js. `npm run fae -- validate <id>` lists both kinds of problem: shots that ask for
   Cycles but cannot have it, and hands that cannot reach a `press`/`reach`/`type` target.
3. **Look-dev both renderers on the same frames** before committing to Cycles:
   `npx tsx src/cli/lookdev-cycles.ts <id> draft S03:0.5 S03:1.6` → `output/<id>/lookdev-cycles/*_pair.png`
   (Cycles left, Three.js right).
4. **Opt shots in** (`"render": { "backend": "cycles" }` on the shot) only after the user has decided which shots
   get the cinematic renderer: it is a creative and a cost decision.
5. **Estimate before rendering:** `npm run fae -- estimate <id> --quality <q> --cycles` (add `--device gpu` for the
   theoretical GPU figure). Every number says whether it was measured or derived.
6. **Render** with the backend switched on for the session: `FAE_CYCLES=1 npm run fae -- produce <id> --quality
   draft`. QC adds `render-backends`, `cycles-identity`, `cycles-contact` and `cycles-adapter`; a pass is technical
   only.
7. Approvals are unchanged: the user approves the script and the film.

Technical test scenes belong in `testbeds/` (see `testbeds/README.md`), never in a film's spec.

## Change one narration line

Edit `shots[n].narration[0].text` (and `spoken` if the words differ) in `project.json`, then run `validate`.
- The script approval becomes stale, so it needs re-approval.
- `produce` re-runs audio, captions, compose and QC.
- The render stage logs every shot as `cached, verified`; no 3D is re-rendered.

## Fix a dark or blown-out shot

1. Find it: QC `exposure` lists the shot with its mean luma, crushed and clipped shares, and (when a character is in
   frame) whether the subject reads. Before any render: `npm run fae -- exposure <id> [--shot S07]` (draft stills
   at the QC sample points, judged like QC; ~5 s per shot; stills in `output/<id>/lookdev/exposure/`).
2. Look at it: `npm run fae -- stills <id> S07:2.0`. Decide: is the darkness meant (a silhouette, an alarm, a
   blackout) and does the subject still read? Then declare `lighting.intent: "low-key"` — QC accepts it only while
   the subject reads. If it is not meant, it is underexposure: fix the light.
3. Fix it in one of two places:
   - **One film:** `shots[n].lighting.exposure` (±0.3 stops keeps continuity) or another lighting preset.
   - **A clipped document or screen (insert shot):** lower `lighting.exposure` for that shot or the prop's emissive
     level; QC `clipped` names the share of the page that is pure white.
   - **Every film from the composer:** in `src/engines/story/worlds.ts`, set the stage's `exposure` (by intent, or
     `intent@preset`) or `intentPresets`, then regenerate the draft.
4. Re-check with `stills` or `lookdev-story`. Thresholds are `imageQc` in `src/core/style.ts`. Change them only
   together with VISUAL_BIBLE.md, and never just to make a film pass.

## A close-up shows no face (framing QC)

The `framing` check names the shot. Move `camera.rig` closer to the character's `head` anchor or move the
character out from behind the set dressing. Re-render that shot only: `npm run fae -- render <id> --shot S06`.

## Use recorded narration

Put `projects/<id>/voice/take.wav` (one continuous read of the script) or `S01-0.wav`, `S02-0.wav`, … in place.
Set `voice.provider` to `file`.
- A take is split by silence, transcribed locally with Whisper and aligned to the script.
- A line that cannot be found fails the audio stage with the alignment report.
- Run `npm run fae -- models fetch` first if Whisper is not cached.

## Use the neural voice

`voice.provider: "kokoro"`, `voice.voice: "af_heart"` (or `af_bella`, `bf_emma`, …: `npm run fae -- voices`).
- The first use downloads the model (~326 MB).
- The QC `narration` check reports the synthetic voice; disclose it where a platform requires that.

## Refine narration with a local LLM (optional)

Run any OpenAI-compatible server on this machine (llama.cpp `llama-server`, Ollama, LM Studio) with a model whose
licence you accept, then:

```bash
FAE_LLM_URL=http://127.0.0.1:8080/v1 npm run fae -- refine <id>          # dry run: every proposal + reason
FAE_LLM_URL=http://127.0.0.1:8080/v1 npm run fae -- refine <id> --apply  # write accepted lines
```

Non-loopback URLs are refused. Hosted and paid APIs are not used.

## Resume after the cloud session ended

`output/` is gone and `projects/` is not. To resume:
1. Run `scripts/setup.sh`.
2. Run `npm run fae -- models fetch` if the film uses Kokoro.
3. Re-run the same `produce` command. It renders the film again from the spec; approvals still hold if the spec did
   not change.

Within one session, re-running the same command continues from the last good shot: shots whose content hash is
unchanged are verified and reused.

What `production.json` records for a run that did not finish:
- Ctrl-C (SIGINT) or SIGTERM: `interrupted`, written before the process exits.
- A process that died without a word (killed, or the container ended): `running` until the next run of the project
  records it `interrupted`. `npm run fae -- status <id>` already reports it so. A `running?` there is an entry from
  before runs recorded their process, which cannot be checked.
- An early stop on request (`--stop-after validate` or `render`, and `fae render`): `stopped`, not `succeeded`.

Every run's entry also has a `runner` field: the process that runs it, as the run lock records it (`pid`,
`thread`, `token`, `since`, and on Linux `pidNs` and `started`, the process start time). This is how a later run or
`fae status` tells a run that is still going from one whose process ended. `production.json` is committed and the
repository is public, so `runner.host` names no machine: it is `host-` followed by 16 hex digits, a salted SHA-256
of the host name (`recordedHost` in `src/pipeline/production.ts`). The salt is random and kept in
`output/.host-salt`, which is never committed: the record can be matched to this host from this container and to
nothing elsewhere. Without the salt (a new container), an earlier entry is judged by the run lock alone.

One run per project at a time: a second run fails at once and names the run that holds `output/<id>/.run.lock`.

Within a container, two commands do this for you:
- `npm run fae -- resume <id>` starts a new run with the options the latest interrupted, failed or cancelled run was
  started with (never `--force`); every shot that is still valid is reused.
- `npm run fae -- cancel <id> [--reason "…"]` stops the run in progress. It ends `cancelled` and is never resumed on
  its own; `fae resume` may resume it. `--force` also sends SIGTERM once the request is 30 s old.

`npm run fae -- retire <id> [--note "…"]` makes `produce`, `render` and `resume` refuse a production until
`retire <id> --undo`; its records and files stay as they are.

## Check what a run cost

`npm run fae -- status <id>` prints:
- the last run's rendered vs reused shots, frames, ms per frame and workers;
- stage durations;
- the engine version.

`output/<id>/timing.json` has the per-shot breakdown.

## Try a change on a scratch copy of a testbed

A run writes the project's records (`production.json`, `catalogue.json`) next to its spec, and those of
`projects/` and `testbeds/` are tracked. To try something without touching a tracked record, run a copy in a scratch
tree with its own output directory:

```bash
mkdir -p /tmp/fae-scratch/projects
cp -r testbeds/testbed-temporal-reference /tmp/fae-scratch/projects/
export FAE_PROJECTS_DIR=/tmp/fae-scratch/projects FAE_OUTPUT_DIR=/tmp/fae-scratch/output
npm run fae -- produce testbed-temporal-reference --quality draft --narration flite
```

- With `FAE_PROJECTS_DIR` set, every spec and record is read and written in `$FAE_PROJECTS_DIR/<id>`, never in
  `projects/` or `testbeds/`. It is refused without `FAE_OUTPUT_DIR`.
- An output directory belongs to the projects tree that first used it (`output/<id>/.origin`). A run of the same id
  from another tree is refused and names both trees: give each tree its own `FAE_OUTPUT_DIR`.
- `--narration flite` is a scratch voice: the film is a test, never production narration.
- Unset both variables (or open a new shell) before working on the tracked projects again.

## See what a film will render

```bash
npx tsx src/cli/production-plan.ts <id> [--quality draft|preview|high|final] [--shot S01,S02] [--json]
```

It prints the scenes and sequences derived from the shot list and, per shot, every value the shot defines and where
it comes from (the spec, the look, a default). It reads only, so it works on every project, ARCHIVE 001–003
included. The quality defaults to `final`, as `produce` does. `--json` prints the whole plan. How scenes and shots
are derived: [production/SCENES_AND_SHOTS.md](production/SCENES_AND_SHOTS.md).

Before a run, `npm run fae -- preflight <id> [--quality q]` makes the checks the run makes before its first frame
(tools, renderers, characters, narration, disk, memory, output, protection) and renders nothing; exit 1 on an error.

## Find, check and approve a version

Every run that reaches `register` adds its film to the output catalogue as a new, read-only version directory,
`output/<id>/outputs/v<NNNN>-<quality>/`: the film (a hard link), its captions, preview and poster, the QC report and
its images, the render report and configuration, the film's validation and `manifest.json`
([production/adr/ADR-040-output-catalogue.md](production/adr/ADR-040-output-catalogue.md)). The catalogue itself is
`projects/<id>/catalogue.json`, or the untracked `output/<id>/catalogue.local.json` for ARCHIVE 001–003, whose approved
finals are written to `projects/<id>/catalogue.json` as well: commit it after an approval.

```bash
npm run fae -- catalogue show <id>              # the versions: quality, status, QC verdict, film size and hash
npm run fae -- catalogue show <id> v3           # one version: its outputs, hashes and history
npm run fae -- catalogue verify <id> v3         # re-hash and decode its files (--decode=strict is the default)
npm run fae -- approve <id> film --version=3    # a person approves version 3 after watching it
```

- `approve <id> film` without `--version` approves the newest final-quality version in review. A version must be in
  review (an approved one stays as it is), final quality, neither failed nor blocked by QC, not sent back by a creative
  review, with a passing validation of its film, and its film must be on disk with the registered SHA-256: a version
  whose directory is gone (a new container) cannot be approved.
- `catalogue verify` exits 1 on a changed, writable or invalid file. It never rewrites a hash.
- Write `--version=3` with `=`: `--version 3` is refused with that hint, as is every valued option of `catalogue` and
  `deliver`.

## Deliver a version and confirm it arrived

```bash
npm run fae -- deliver <id> [--version=<n>]     # build the package only
npm run fae -- deliver <id> --version=3 --transport=outbox --target=claude-file   # and stage it for a file card
```

- The package is a new directory `delivery/v<NNNN>-<time>-<6 hex>/` (never rewritten; a delivery that changes
  nothing reuses the matching package). Without `--version`: the approved version, else the newest in review.
- Transports ([production/adr/ADR-041-delivery-transports.md](production/adr/ADR-041-delivery-transports.md)):
  `local` (a folder on this machine; refused on a cloud container and in CI), `outbox` with `--target=claude-file`
  (the preview, the poster, the film and `manifest.json` for an agent session to send as file cards) or
  `--target=claude-artifact` (the preview and the poster only, never the film; NOT TESTED), and `github-artifact`
  (CI only).
- The command prints `staged for <transport>…; retrieval not verified` and the delivery id. Nothing says the film
  arrived until it is recorded:

```bash
npm run fae -- catalogue receipt <id> v3 --delivery=<delivery id> --sent-sha256=<sha of the sent film>   # sent
npm run fae -- catalogue confirm <id> v3 --delivery=<delivery id> --note "played it to the end on a phone"
```

`receipt` records what the sending side saw: `sent` by default (the SHA-256 must be one of the delivery's files),
`--state=automated` for a retrieval a program checked (refused unless `--manifest-verified` and `--decode-ok` are
recorded), or `--state=failed` with the reason (`--evidence=…` or `--note`). Only `confirm` records `user-confirmed`: a
person retrieved and played it (`--by <who>`, default the operator; `--sha256=<their copy's>` records whether the copy
matches). `catalogue verify-file <file> --manifest=<manifest.json>` (or `--sha256=<sha>`) checks a retrieved copy.
The end-to-end procedure and its evidence are [production/SCENARIO_H.md](production/SCENARIO_H.md).

**A CI delivery.** Run the workflow by hand with `delivery` set and a testbed id: it makes a draft with scratch
narration, packages and verifies it, and uploads it. Retrieve and check it with
`scripts/fetch-delivery-artifact.sh <run id> <new empty dir>` (needs `gh` signed in). On this public repository the
artifacts hold the delivery record, `manifest.json` and the QC report, no film: the film is BLOCKED (public repository)
until the owner decides on public film artifacts, and the script ends `result=BLOCKED`.

## Free disk space

```bash
npm run fae -- clean <id>                       # a dry run: what each category would free
npm run fae -- clean <id> frames shots          # kept frames once their shot verified, stale shot files
npm run fae -- clean <id> versions [--yes]      # unpinned versions beyond the newest 5 per tier other than final
npm run fae -- clean <id> outbox [--yes]        # outbox staging whose send was confirmed or checked
npm run fae -- frames <id> [--fast]             # what is kept per shot (read-only)
```

- `register` already prunes those versions after each run; `clean versions` does it on demand. Finals and pinned
  versions (approved, or delivered at least once) are never pruned. An orphan version directory needs `--yes`.
- `clean` takes the project's run lock, so it fails while a run is in progress, naming the run. The temporary files of
  writers that have ended are always removed.
- `outbox` removes a staging directory once its send, or the latest send of that version to the same target, is
  `automated` or `user-confirmed`: run it after `catalogue confirm`. A directory no send records (a delivery stopped
  half way) needs `--yes`.
- Write `frames` as a word (or `--frames=all`): a bare `--frames` is refused.
- Packages in `delivery/` stay until removed by hand; only what a delivery that ended was still building goes.

## Run the Blender validation

```bash
scripts/setup-blender.sh                                 # the pinned Blender builds (once per container)
npx tsx scripts/blender-validation.mjs --only V4         # one step and what it needs
npx tsx scripts/blender-validation.mjs                   # everything: about 36 min on 4 vCPU
```

It needs the MakeHuman assets (`scripts/fetch-makehuman.sh`) and runs one Blender process at a time, never a
production or anything on ARCHIVE 001–003. The report is `output/_blender-validation/<run>/report.json`; exit 0 when
every item passed, 1 when one failed, 2 when one did not run (a skip is never a pass). Run it with `tsx`, not
`node`. Items, options and the last result: [production/BLENDER_VALIDATION.md](production/BLENDER_VALIDATION.md).

## Retitle a film, or keep its id after a retitle

The project id (`archive-NNN-<slug>`) names the directory, the output and the history. When the title changes, the
validator warns that the id and the title disagree. This is your decision, not the tool's:

- **Keep the id** (recommended once a film has history): set `"workingTitle"` in `project.json` to the title the id
  was made from, or run `npm run fae -- retitle <id> --title "New Title"` (sets the title, concept title, end card
  and `workingTitle`).
- **Rename everything:** `npm run fae -- retitle <id> --title "New Title" --rename` also renames the id, moves
  `projects/<id>` and `output/<id>` and updates `production.json`. It refuses to overwrite an existing project, and
  moves nothing while a run of the production is in progress or once its catalogue has a version (the versions, their
  files and their deliveries name the old id: keep the id then).
  Commit the move with git. With `FAE_PROJECTS_DIR` set, the copy moves in that scratch tree instead, the command
  names it, and nothing in the repository's `projects/` needs committing. A `FAE_PROJECTS_DIR` that leads to the
  repository's `projects/` or `testbeds/` (through a link, for one) still gets the git step for that tree.

Either way the spec changes, so the script must be approved again by you. A retitle that changes nothing (the title,
end card and id are already right) says "nothing to change", writes no file and keeps the script approval.

