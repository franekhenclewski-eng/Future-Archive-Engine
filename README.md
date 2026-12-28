# Future Archive Engine

A production system that turns a film idea into a publish-ready vertical short for the series **Future Archive**:
fictional documentaries about alternate realities, futures and impossible phenomena.

```
idea → analysis → concepts → script → shot list (JSON spec) → 3D scenes → characters & animation
     → camera & lighting → narration → music & SFX → captions & graphics → edit → render → QC → MP4
```

Everything after the spec is code: scenes, characters, camera moves, lighting, sound design, music, captions and
the edit are generated deterministically from `projects/<id>/project.json`. Re-running a production reproduces the
same film; editing one shot re-renders only that shot.

| Delivery | |
|---|---|
| Format | 1080×1920 (9:16), 30 fps, 30–45 s |
| Container | MP4 — H.264 High 4.2 yuv420p BT.709 (CRF 22 tune film, ≈10 Mb/s, bit-reproducible), AAC-LC 48 kHz stereo 256 kb/s, faststart |
| Loudness | −14 LUFS integrated, ≤ −1 dBTP |

## Quick start

Requirements: Node ≥ 22.12, ffmpeg/ffprobe (with libx264, libass, flite, rubberband filters), Chromium for
Playwright 1.63 (pre-installed in Claude Code cloud sessions; elsewhere `npx playwright install chromium`).
No GPU needed — WebGL runs in SwiftShader. See [docs/TECH_STACK.md](docs/TECH_STACK.md).

```bash
scripts/setup.sh                 # apt ffmpeg (if missing) + npm ci + checks
npm run check                    # typecheck + format check + all tests (vitest); before and after every change
npm run test:quick               # faster inner loop: skips the heaviest test files; never a gate
npm run -s verify -- --preflight # read-only: git and CI state of HEAD; Graphify is checked separately
npm run verify                   # stage end: local verdict (exit 0 pass, 1 fail, 2 incomplete) and CI state of HEAD
npm run -s load                  # how loaded this machine is, and whether a heavy job can start (Linux, Windows; macOS: not tested)
npm run -s power -- run --priority high -- <command>   # its turn and its share of this machine, by priority (docs/DEVELOPMENT.md)
npm run graphify -- status       # Graphify findings: open claims, accepted risks, the review recorded for HEAD
npm run fae -- engines           # engine versions, activation + compatibility check
npm run fae -- produce archive-001-the-last-signal --quality draft   # fast draft (no approval needed, labelled unapproved)
# final quality only after YOU have read projects/<id>/script.md and run: npm run fae -- approve <id> script
```

What each check covers, the test tiers and the steps of `npm run verify` are in [docs/TESTING.md](docs/TESTING.md).
The Graphify review of HEAD is checked separately and never counts as passed while it is pending. Every Graphify
finding and what became of it is in [docs/reviews/GRAPHIFY_LEDGER.md](docs/reviews/GRAPHIFY_LEDGER.md);
`npm run graphify -- check` checks it, and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), "Graphify", gives the
procedure. Every document is listed in [docs/README.md](docs/README.md).

The film lands in `output/archive-001-the-last-signal/final/archive-001-the-last-signal.mp4`, the QC report in
`output/archive-001-the-last-signal/qc/report.md` (with a contact sheet). `output/` is git-ignored — see
[docs/ASSET_STRATEGY.md](docs/ASSET_STRATEGY.md).

## The films

### ARCHIVE 001 — THE LAST SIGNAL

![contact sheet](docs/archive-001-contact-sheet.jpg)

*1987. A recovery team reaches an abandoned polar listening station whose receivers are still running, wired to a
machine whose serial plate says it was assembled in 2031.* 11 shots, 43.2 s, two sets, two characters.

The contact sheet above is the v0.1 production (4 vCPU cloud container, no GPU):
- all shots rendered at 1080×1920 in ~13 min with 3 workers (1.2–1.6 s/frame);
- QC: 12 × PASS, 1 × WARN of 13 checks (the warning: Flite scratch narration);
- two runs from the same commit produce byte-identical MP4s.

The spec has been updated since (characters v2, Kokoro narration), so a v0.2 re-render needs a fresh script
approval first. `production.json` records every run.

### ARCHIVE 002 — THE UNSENT REPLY

![look-dev](docs/lookdev-archive-002-the-unsent-reply.jpg)

*2038, Tamsin Deep Array. A dead channel starts transmitting: a reply to a message no one has sent, until the
console sends it.*
- Composed with story engine v2 (`unknown-signal` × `deep-array`): 10 shots, 38.4 s, three sets (array
  exterior, control centre, observatory), Kokoro narration.
- The image is a preview-quality look-dev sheet (one still per shot), not a render. The film needs a script
  approval before production.
- It replaces an earlier draft made with the v0.1 template, which is kept in git history.

### ARCHIVE 003 — test film (draft)

![look-dev](docs/lookdev-archive-003-the-third-signature.jpg)

*A routine night shift at a grid control centre; the morning crew finds the sign-in sheet with three names.*
- Structure `ordinary-disturbing` × world `grid-control`: blackout climax and the `quiet-hours` score.
- A test of a second structure/world pair.
- **Open decision (yours):** the id says "the third signature", the title says "Nothing Ever Happened Here". The
  validator warns until you choose: keep the id (`workingTitle`) or `fae retitle … --rename`.

## Commands

```bash
npm run fae -- new archive-004-my-idea --topic "A radio operator in 1974 hears a satellite that launches in 2039" --archive 4
npm run fae -- new <id> --topic "…" --structure unknown-signal --world deep-array --title "My Title"   # force choices
npm run fae -- new <id> --topic "…" --defaults=A,F   # pick new-production defaults (default: all of A–H, profile new-production@1.2.0; none: --defaults=none)
npm run fae -- structures             # the nine narrative structures and five story worlds
npx tsx src/cli/lookdev-story.ts --project <id> preview   # one still per shot → output/_lookdev/story/<id>.jpg
npm run fae -- models fetch           # download Kokoro TTS + Whisper ASR once (~620 MB, Apache-2.0)
npm run fae -- validate <id>          # story structure, references, timing, narration budget
npm run fae -- script <id>            # projects/<id>/script.md for review
npm run fae -- approve <id> script    # manual approval, bound to the spec hash
npm run fae -- preflight <id> [--quality q]      # the checks a run makes before its first frame; nothing renders
npm run fae -- produce <id> --quality preview   # 540×960 fast pass (≈4× faster)
npm run fae -- produce <id>                      # final quality; cached shots are reused
npm run fae -- produce <id> --frames none        # stream the Three.js frames instead of keeping them (kept by default); --audio none: no soundtrack, never approved
npm run fae -- render <id> --shot S05            # re-render one shot only
npm run fae -- render <id> --shot S05 --frames 40-52   # render those kept frames of one shot again
npm run fae -- stills <id> S07:1.5 S09:2.1       # look-dev frames
npm run fae -- status <id>                       # approvals, cached shots, run history; a run in progress: stage and heartbeat
npm run fae -- cancel <id> [--reason "…"]        # stop the run in progress: it ends cancelled
npm run fae -- resume <id>                       # resume the latest interrupted, failed or cancelled run with its options
npm run fae -- frames <id>                       # kept frames per shot: verified, missing, failed, stale (read-only)
npm run fae -- catalogue show <id> [v<n>]        # the registered versions of a film, or one with its outputs and history
npm run fae -- catalogue verify <id> [v<n>]      # re-hash and validate a version's files (hashes are never rewritten)
npm run fae -- catalogue [list] | check [<id>] | backfill <id> [--dry-run]   # all catalogues; consistency; record older films
npm run fae -- approve <id> film [--version=<n>] # only possible after QC passed; binds the file hash (default: newest final in review)
npm run fae -- queue add <id> && npm run fae -- queue run
npm run fae -- framing <id> [--shot S08]         # framing preflight: every character where its intent says, no render
npm run fae -- exposure <id> [--shot S07]        # 3 draft stills per shot judged like QC (lighting intent)
npm run fae -- states <id>                       # technical QC · readiness · creative review · final approval
npm run fae -- review <id> accept|changes        # your creative verdict on the last film
npm run fae -- deliver <id> [--version=<n>]      # package a version (default: the approved one, else the newest in review) into delivery/v<NNNN>-…
npm run fae -- deliver <id> --transport=outbox --target=claude-file   # also stage it (local; outbox: claude-file|claude-artifact; github-artifact in CI)
npm run fae -- deliver --verify <dir>            # re-hash a package and decode its media; exit 1 on any mismatch
npm run fae -- catalogue receipt <id> v<n> --delivery=<d> --sent-sha256=<sha>   # record that a delivery was sent
npm run fae -- catalogue confirm <id> v<n> --delivery=<d> --note "…"            # record that a person retrieved and played it
npm run fae -- clean <id> [frames] [shots] [versions] [outbox]   # free disk space; no category: show what each would free
npm run fae -- retire <id> [--undo]              # produce, render and resume refuse a retired production
npm run fae -- retitle <id> --title "T" [--rename]   # carry a new title through spec, end card (and id)
```

A run goes through the stages validate → script-approval → preflight → bodies (only with a generated body in the
cast) → runtime → framing → render → audio → captions → compose → qc → register → film-approval. `register` adds the film to the output catalogue as a new
read-only version (`output/<id>/outputs/v<NNNN>-<quality>/`;
[ADR-040](docs/production/adr/ADR-040-output-catalogue.md)); `approve <id> film`, `deliver` and `clean` work on
those versions. Recipes for delivering, confirming and cleaning up are in [docs/HOWTO.md](docs/HOWTO.md).

Production tools outside `fae` (read-only or validation-only; each file's header has its options):

```bash
npx tsx src/cli/production-plan.ts <id> [--quality q] [--shot S01,S02] [--json]   # derived scenes, sequences and every shot value with its source; reads only
npx tsx src/cli/continuity.ts <id> [--json] [--resolve]   # continuity across shots from the spec; --resolve loads each shot in Chromium, writes qc/continuity.json
npx tsx src/cli/visual-evidence.ts check <register.json>   # visual evidence register: files, hashes, findings (add: hash a file, append one entry)
npx tsx src/cli/renderer-compare.ts [--quick | --full] [--no-history] [--reuse=<run dir>] [--dry-run]   # renderer comparison suite (exit 0, 1 or 2)
npx tsx src/cli/bench-render.ts [final|preview|high|draft] [--project <id>] [--shots S01,S02] [--variants base,ao,…]   # cost of each Three.js effect
npx tsx src/cli/parity.ts [project] [quality] [S01:1 …] [--lighting] [--no-history]   # Three.js and Cycles parity of the shared identities
npx tsx src/cli/character-sequence.ts <project> <shot>… [--quality q]   # what a Cycles shot draws of its characters, frame by frame; refuses ARCHIVE 001–003
npx tsx scripts/blender-validation.mjs [--only <item|step>,…] [--reuse]   # Blender-dependent validation; report in output/_blender-validation/<run>/
```

Character system (internal Stage 2, global stage 3; not used by any film yet):

```bash
scripts/setup-blender.sh              # pinned Blender installs from config/blender.json, SHA-256 verified (idempotent)
npx tsx src/cli/character.ts describe "a tall, slim man with long arms" --id=my-character --seed=1 --out=my-character.json
npx tsx src/cli/character.ts generate config/characters/benchmark/bench-03-average-intermediate.json --repeat
```

Resources prepared for later roadmap stages (not used by any film; see
[docs/resources/RESOURCE_REGISTRY.md](docs/resources/RESOURCE_REGISTRY.md)):

```bash
scripts/fetch-resources.sh --list     # the pinned downloads of config/resources.json, sizes and licences
scripts/fetch-resources.sh            # download them into assets/cache/resources/ (git-ignored), SHA-256 verified
```

`produce --yes` records the script approval for the current spec. Approvals are a human decision: use it only
when you have reviewed the script yourself.

Editing narration, captions, overlays or sound re-runs audio and composition only; 3D shots are reused from the
cache (checked by frame count, size and checksum). `status <id>` shows the cache, the last runs, timings and the
engine version.

## Repository layout

```
src/core        schema (single source of truth), timeline, math, style (machine-readable Visual Bible), logging, paths
src/engines/story       engine v2 (structures × worlds → composer → critique → scored concepts), validator, script renderer,
                local-LLM refinement adapter, legacy template generator
src/engines/render          library/catalog (sets, anchors, controls, props), runtime (Three.js, runs in Chromium), host (Playwright driver)
src/engines/character   character library, locomotion (shared with audio), runtime rig & clips
src/engines/audio       DSP, procedural SFX library, music, TTS adapters, narration fitting, mixer & loudness
src/engines/editing     caption layout (ASS), font measurement, ffmpeg composition graph
src/lib/media   ffmpeg helpers, quality & encoding profiles
src/engines/qc     QC checks (technical, image, framing, story, audio), pure analysis, report & previews
src/pipeline    production records/approvals, resumable runner, render cache & resource control, file queue
src/cli         CLI (fae), look-dev helper
projects/<id>   project.json (spec), script.md, concepts.md, production.json (approvals + history), voice/ (optional recorded VO)
testbeds/<id>   technical test scenes (same spec format, not films): e.g. the hybrid-backend scene
assets/fonts    bundled SIL OFL-1.1 fonts with their licences (the only binary assets in git besides small JPEG
                sheets in docs/, see docs/ASSET_STRATEGY.md)
docs            documentation; the map is docs/README.md
poc             Blender look-dev labs and the Blender-side tests, not production code (poc/README.md)
tests           vitest unit tests
.claude/skills  Claude Code skills for each production role
```

## Status (honest)

| Area | State |
|---|---|
| Spec schema, validator, timeline, script output | **Working** |
| 3D engine | **Working.** 8 sets on a modular kit; environment reflections at every tier, depth of field from preview up, GTAO at the high and final tiers; stylised look |
| Characters and animation | **Working, stylised.** Procedural anatomy, articulated hands, outfits, helmets and visors, IK acting, restrained expressions. Faces still read as mannequins up close, so frontal face close-ups are avoided by rule (reactions are shot as a lost profile) |
| Character generation (internal Stage 2) | **In development, not in films.** Bodies generated from a spec in Blender 5.0.1, deterministic, measured and judged on the built geometry (proportions C1, mesh integrity C4, deformation in poses C10), with fitted eyes, brows, lashes and teeth. A production can draw one under its costume (`cast[].body`); only a testbed does. Most bodies deform slightly worse than the base asset in poses (C10 fails, reported); no skin shading, hair or own clothing; appearance not yet reviewed |
| Camera system (static, dolly, orbit, track, crane, POV; handheld; thin-lens DOF) | **Working** |
| Audio | **Working.** 39 procedural sounds, per-set acoustics, 4 original music cues, ducking, −14 LUFS mastering |
| Narration | **Working.** Kokoro-82M local neural TTS (production tier, synthetic voice); recorded VO with automatic take alignment (Whisper); Flite only as a scratch voice, which blocks production readiness |
| Captions and graphics (libass, safe-area aware) | **Working** |
| Composition and delivery encode | **Working**, bit-reproducible |
| QC | **Working.** Shot-QC hard failures block readiness; declared intentional effects are listed for review. Counted from the code at this head (no run report with every one of them yet): 30 checks on a Three.js film in a run, 29 when speech recognition did not complete (24 or 23 film checks, among them `faststart`, `colour`, `metadata` and `downgrades`; the runner's `render-backends`, `foot-contact`, `shot-qc` and `shot-logs`; the character checks `character-contract` and `continuity`), one more with `FAE_CHARACTER_DETAIL=validation` (`character-detail-plan`), and 2–3 more when Cycles drew a shot. Among them: narration line structure (missing/truncated/duplicated/misassigned), caption sync, framing against intent, exposure against lighting intent. Two detectors are report-only and give no verdict until their activation gate is met: `cameraContinuity` (camera jumps, measured by `continuity.ts --resolve`) and `alphaStats` (the transparent share of kept RGBA frames). Technical PASS/WARN/FAIL, production readiness, creative review and final approval are four separate states; approvals are human |
| Pipeline | **Working.** Visual-only cache keys, verified cache, retries, memory-aware workers, timing and engine version per run, one run per project at a time (run lock), interrupted and stopped runs recorded, queue with locked updates. Preflight before the first frame (`fae preflight`: tools, renderers, characters, narration, disk, memory, output, protection). Every film registered as a read-only catalogue version; delivery packages with transports, receipts and confirmations; cancel, resume and retire; disk admission and `fae clean` |
| Story engine | **Working, rule-based.** 9 structures × 5 worlds, critique and scoring. LLM refinement only through a local model, and none is installed |

See [docs/GLOBAL_ROADMAP.md](docs/GLOBAL_ROADMAP.md) for the plan and the status of each stage,
[docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) for the open items and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it fits together.

## Documentation

- [docs/README.md](docs/README.md) — the documentation map: every document by purpose, the engine documents, the ADR
  register, decision series and naming conventions
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — modules, data flow, determinism, caching
- [docs/TECH_STACK.md](docs/TECH_STACK.md) — technology choices and why
- [docs/VISUAL_BIBLE.md](docs/VISUAL_BIBLE.md) — the look of Future Archive
- [docs/STORY_RULES.md](docs/STORY_RULES.md) — how a Future Archive short is written
- [docs/ROADMAP.md](docs/ROADMAP.md) — release history (v0.1–v0.3) and the release-level backlog
- [CLAUDE.md](CLAUDE.md) — working rules for Claude Code sessions
- [docs/RENDERING.md](docs/RENDERING.md) — render pipeline, quality profiles, measured cost, GPU limits
- [docs/AUDIO.md](docs/AUDIO.md) — sounds, acoustics, music cues, narration providers and models
- [docs/CAMERA.md](docs/CAMERA.md), [docs/ASSET_STRATEGY.md](docs/ASSET_STRATEGY.md)
- [docs/HOWTO.md](docs/HOWTO.md) — step-by-step recipes (new film, change a line, fix a dark shot, recorded VO,
  local LLM, retitle, scratch copy, versions and approval, delivery and confirmation, clean-up, the production plan,
  Blender validation)
- [docs/PERFORMANCE.md](docs/PERFORMANCE.md) — where the time goes, measured
- [docs/QUALITY_PROFILES.md](docs/QUALITY_PROFILES.md) — the four versioned quality tiers (draft, preview, high, final) per renderer
- [docs/TEMPORAL_QUALITY.md](docs/TEMPORAL_QUALITY.md) — Cycles sampling/denoising on moving sequences
- [docs/SHOT_QC.md](docs/SHOT_QC.md) — per-shot frame and sequence QC, four finding classes, human review
- [docs/HYBRID_ARCHITECTURE.md](docs/HYBRID_ARCHITECTURE.md) — Three.js primary, Cycles per shot: contracts, adapters, caches, OpenUSD evaluation
- [docs/ACCEPTANCE_GATE.md](docs/ACCEPTANCE_GATE.md) — the visual quality acceptance gate A–J: evidence and status
  ([internal Stage 1 review](docs/engine-evaluation/STAGE1_REVIEW.md); internal Stage 1 accepted 2026-12-06, which
  is not an acceptance of global stage 1 or 2, the stages its work belongs to; decisions D1–D6 in
  [STAGE1_DECISIONS.md](docs/engine-evaluation/STAGE1_DECISIONS.md))
- [docs/character-system/README.md](docs/character-system/README.md) — internal Stage 2 universal human character
  system: specs, proportions, building blocks, identity and versioning, props and holds, character gate; Part II:
  bodies generated in Blender from a spec, measured and judged (C1, C4), six benchmark bodies; internal Stage 2
  closure status: [STAGE2_ACCEPTANCE_CHECKLIST.md](docs/character-system/STAGE2_ACCEPTANCE_CHECKLIST.md)
- [docs/BLENDER_ENVIRONMENT.md](docs/BLENDER_ENVIRONMENT.md) — pinned Blender versions, roles, 4.5 → 5.0 compatibility
- [docs/REFERENCE_LIBRARY.md](docs/REFERENCE_LIBRARY.md) — the master reference scenes: coverage, versions, traceable changes, regression check
- [docs/RENDER_BASELINE.md](docs/RENDER_BASELINE.md) — reference scene suite: both backends, settings, timings, memory
  (history in `docs/benchmarks/history.jsonl`)
- [docs/FOOT_CONTACT.md](docs/FOOT_CONTACT.md) — locomotion 2.0.0, foot-contact limits and metrics, the QC check, how the walk slid before
- [docs/GLOBAL_ROADMAP.md](docs/GLOBAL_ROADMAP.md) — the nine global stages, their status and the mapping to the
  internal stages; resources audited for them: [docs/resources/RESOURCE_REGISTRY.md](docs/resources/RESOURCE_REGISTRY.md)
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), [docs/TESTING.md](docs/TESTING.md), [docs/CONFIGURATION.md](docs/CONFIGURATION.md), [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md), [CHANGELOG.md](CHANGELOG.md)
- [docs/security/PUBLIC_REPOSITORY_SECURITY.md](docs/security/PUBLIC_REPOSITORY_SECURITY.md) — public-repository audit:
  safeguards in place, remaining risks, owner actions; [SECURITY.md](SECURITY.md) — how to report a vulnerability;
  [CONTRIBUTING.md](CONTRIBUTING.md) — what is open to outside contributions today (pull requests: collaborators only)

## Licence and ownership

This repository does not include a licence file, and no licence has been chosen yet; that choice is the owner's (the
options are listed in [docs/security/PUBLIC_REPOSITORY_SECURITY.md](docs/security/PUBLIC_REPOSITORY_SECURITY.md)).
The repository is public, and GitHub's Terms of Service let other GitHub users view and fork public repositories on
GitHub.

Third-party material committed here (the caption fonts, and numbers taken from published recordings of people walking
and running) keeps its own licence: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Material fetched at setup or
first use (npm packages, speech models, MakeHuman assets, the resources pinned in `config/resources.json`) is not
committed; each source, licence and hash is recorded where it is fetched, as listed in that file.
