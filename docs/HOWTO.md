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
   `approve <id> film`.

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

## Check what a run cost

`npm run fae -- status <id>` prints:
- the last run's rendered vs reused shots, frames, ms per frame and workers;
- stage durations;
- the engine version.

`output/<id>/timing.json` has the per-shot breakdown.

## Retitle a film, or keep its id after a retitle

The project id (`archive-NNN-<slug>`) names the directory, the output and the history. When the title changes, the
validator warns that the id and the title disagree. This is your decision, not the tool's:

- **Keep the id** (recommended once a film has history): set `"workingTitle"` in `project.json` to the title the id
  was made from, or run `npm run fae -- retitle <id> --title "New Title"` (sets the title, concept title, end card
  and `workingTitle`).
- **Rename everything:** `npm run fae -- retitle <id> --title "New Title" --rename` also renames the id, moves
  `projects/<id>` and `output/<id>` and updates `production.json`. It refuses to overwrite an existing project.
  Commit the move with git. With `FAE_PROJECTS_DIR` set, the copy moves in that scratch tree instead, the command
  names it, and nothing in the repository's `projects/` needs committing. A `FAE_PROJECTS_DIR` that leads to the
  repository's `projects/` or `testbeds/` (through a link, for one) still gets the git step for that tree.

Either way the spec changes, so the script must be approved again by you. A retitle that changes nothing (the title,
end card and id are already right) says "nothing to change", writes no file and keeps the script approval.

