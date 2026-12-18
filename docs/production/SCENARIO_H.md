# Scenario H: a film retrieved and played by the person it is delivered to

Scenario H checks that a finished film reaches the person outside the process that rendered it, and that they can open
and play it. The transports and the records are described in `docs/production/adr/ADR-041-delivery-transports.md`;
versions, receipts and confirmations in `docs/production/adr/ADR-040-output-catalogue.md`.

## When it passes

Scenario H is **PASS** for a transport only when all of these hold:

1. a delivery of the version is `user-confirmed`: the person opened and played it, and said what they saw
   (`fae catalogue confirm`);
2. the sending side's checks passed: the package re-hashed against its manifest, and the media decoded in full
   (`fae deliver --verify`, `fae catalogue verify <id> v<n>`);
3. the version is a **final-tier** film encoded with the delivery preset. A draft is the rehearsal and is reported as
   "transport verified with a draft; final not yet retrieved", never as PASS.

Each transport is reported PASS, BLOCKED (with the reason) or NOT TESTED. A path printed on a cloud container is not a
delivery: the CLI prints `staged for <transport>; retrieval not verified`, never "available for download".

Every run here uses a **scratch copy** of a testbed, never an archive:

```bash
mkdir -p <scratch>/projects && cp -r testbeds/testbed-temporal-reference <scratch>/projects/
export FAE_PROJECTS_DIR=<scratch>/projects
export FAE_OUTPUT_DIR=$PWD/output/_scratch/scenario-h   # inside the working directory (the outbox rule), git-ignored
```

The options `--version`, `--transport` and `--target` of `fae deliver`, and `--delivery`, `--sent-sha256`,
`--evidence` and `--state` of `fae catalogue`, are written `--name=value`.

## T-claude-file (an agent session; executable today)

1. The scratch copy above.
2. A draft with scratch narration (labelled as such everywhere):
   ```bash
   npm run fae -- produce testbed-temporal-reference --quality draft --narration flite
   npm run fae -- catalogue verify testbed-temporal-reference v1
   ```
   The verify must show the film, the preview and the poster validated and every SHA-256 present.
3. Stage it:
   ```bash
   npm run fae -- deliver testbed-temporal-reference --version=1 --transport=outbox --target=claude-file
   ```
   It builds (or reuses) the package `delivery/v0001-<time>-<hex>/`, stages the preview, the poster, the film and
   `manifest.json` in `outbox/v0001-claude-file-<hex>/` with their SHA-256 and sizes, records the delivery as
   `staged`, and prints its id.
4. The agent sends the preview, then the poster, then the film, with its session file tool (SendUserFile), and records
   each tool result verbatim:
   ```bash
   npm run fae -- catalogue receipt testbed-temporal-reference v1 --delivery=<id> --sent-sha256=<the file's sha256> --evidence="<the tool's result>"
   ```
   That records `sent` (the send was observed, not the retrieval). A refusal of the film for its size:
   `--state=failed --evidence="<the error and the limit>"`; the preview still goes; the film is never split.
5. The person opens each card in the Claude app and plays the film. The agent asks for what cannot be guessed: the
   duration the player shows, and what the poster shows. If they download it to a computer, they also run
   `shasum -a 256 <file>` and give the hash.
6. ```bash
   npm run fae -- catalogue confirm testbed-temporal-reference v1 --delivery=<id> --by=<who> --note="<their words>" [--sha256=<their hash>]
   ```
   records `user-confirmed` (a hash that matches no file of the delivery records `failed`).

The final tier, on the same scratch copy:

- **F1. Narration.** On the scratch copy only, set `voice.provider` to `kokoro` (free, cached models), then
  `npm run fae -- validate testbed-temporal-reference`. This testbed has no narration lines, so its films have no voice
  at all (QC: "film has no narration"); F1 only matters for a spec with narration.
- **F2. Script approval as a test fixture.**
  `FAE_OPERATOR=claude-agent npm run fae -- approve testbed-temporal-reference script --note "technical test fixture on a scratch copy; not an owner approval"`.
  It is written only to the scratch `production.json`, never committed, and every report says it is a test fixture,
  never the owner's approval.
- **F3. The final run** in the background: `npm run fae -- produce testbed-temporal-reference --quality final`. It ends
  awaiting approval and registers the version in review.
- **F4. Delivery.** Steps 3–6 with the final version. Scenario H PASS is recorded only for this version.
- **F5. Size limit.** If the final film exceeds the file-card limit, step 4's refusal applies, and scenario H for this
  transport is **BLOCKED (size)** with the measured limit, not PASS.

## T-local (the person's Mac)

1. On the Mac, `FAE_OUTPUT_DIR` and `FAE_PROJECTS_DIR` on a copy of the testbed, as above.
2. `npm run fae -- produce testbed-temporal-reference --quality draft --narration kokoro` (Homebrew's ffmpeg is usually
   built without flite; `fae preflight` reports it). Scenario H on the Mac also needs F1–F3 above.
3. `npm run fae -- deliver testbed-temporal-reference --transport=local`: the package where it is, recorded `staged`.
4. Automated, on the Mac:
   ```bash
   npm run fae -- deliver --verify <the package folder>
   npm run fae -- catalogue verify testbed-temporal-reference v1
   ```
   The first re-hashes the package and decodes its media in full, and records the `local` delivery as `automated`.
5. The person opens the folder in Finder and plays the film in QuickTime, then:
   `npm run fae -- catalogue confirm testbed-temporal-reference v1 --delivery=<id> --by=<who> --note="played in QuickTime, 5.4 s"`.

`local` refuses to run on a cloud container (`CLAUDE_CODE_REMOTE`) and on a CI runner. Status: **NOT TESTED** until a
Mac runs it.

## T-github-artifact (CI; the film BLOCKED on a public repository)

On a public repository the `delivery` job uploads only the package's `manifest.json` and `qc-report.json` (and the
delivery record); the film package is uploaded only when `github.event.repository.private` is true, or after the
owner's recorded decision on public film artifacts (owner action O5 of
`docs/security/PUBLIC_REPOSITORY_SECURITY.md`). Until then steps 1–4 show the job works and the artifacts' digests
match, and the transport is reported **BLOCKED (public repository)**, never PASS.

1. Trigger (the workflow must be on the default branch for a dispatch):
   ```bash
   gh workflow run ci.yml -f project=testbed-temporal-reference -f delivery=true
   gh run watch <run id>
   ```
2. to 4. `scripts/fetch-delivery-artifact.sh <run id> <new empty directory>`: it lists the run's artifacts (size,
   digest, expiry), downloads each, compares its SHA-256 with the API digest, unzips it into a new directory, and checks
   it. A film package: `fae deliver --verify`, `fae catalogue verify-file <film> --manifest=<manifest.json>` and the
   frame at 50 % extracted to look at (`result=VERIFIED`). An artifact of exactly `manifest.json` and `qc-report.json`:
   the QC report against the manifest (`result=BLOCKED`). Anything else without its film is `result=FAILED`, never
   BLOCKED. `--check-dir=<dir>` runs the check alone on a directory already unzipped.
5. The run's catalogue is the runner's: the script prints the receipt that delivery would get there, from the uploaded
   delivery record. Keep the output as the evidence.
6. The person, logged in to GitHub: Actions → the run → Artifacts → download → unzip → play, then
   `fae catalogue confirm …`. Only when the film was uploaded.

The CI job makes a draft with scratch narration (the runner has no speech models), so it proves the transport, not
scenario H. Artifacts are kept 7 days.

## T-claude-artifact (candidate)

`fae deliver <id> --transport=outbox --target=claude-artifact` stages the preview and the poster (each at most 32 MiB)
and an `index.html` that labels the preview as a preview, never the film. The agent publishes them with
`publish_files`; the person confirms playback. Status: **NOT TESTED** (whether the tool takes binary video, and whether
the viewer plays it). Not needed for scenario H.

## Results

As of 2026-12-18 (WP10). The ids are those of the scratch catalogue; the scratch copy is not kept.

| Transport | Tier | Steps run | Result |
|---|---|---|---|
| `outbox` → `claude-file` | draft (rehearsal) | 1–4: v1 (draft, flite) verified 12/12; staged as `outbox:2026-12-18T19:43:45.283Z:d95f32`; preview, poster and film sent, recorded `sent` with a SHA-256 match. 5–6 not done | rehearsal only; never PASS |
| `outbox` → `claude-file` | final | F1–F3, then F4 steps 1–4: v2 (final, `delivery-h264@1.0.0`, 1080×1920, 5.4 s, 2,259,547 B) verified 12/12, its package re-hashed and decoded in full (162 frames); staged as `outbox:2026-12-18T19:53:29.617Z:091635`; preview, poster and film sent, recorded `sent` with a SHA-256 match. F5: no size refusal. Steps 5–6 (the person plays it and confirms) not done | **not PASS yet**: sent, retrieval not confirmed |
| `local` | – | – | NOT TESTED (no Mac attached) |
| `github-artifact` | draft | not dispatched: the workflow must be on the default branch, and WP10 pushes nothing | NOT RUN; the film BLOCKED (public repository) |
| `outbox` → `claude-artifact` | – | – | NOT TESTED |

Scenario H becomes PASS for `claude-file` once the person confirms the final film (step 6 with
`--delivery=outbox:2026-12-18T19:53:29.617Z:091635`, on the same scratch catalogue; a new container needs F1–F4 again).
