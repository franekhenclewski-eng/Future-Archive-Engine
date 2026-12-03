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

Requirements: Node ≥ 20, ffmpeg/ffprobe (with libx264, libass, flite, rubberband filters), Chromium for
Playwright 1.63 (pre-installed in Claude Code cloud sessions; elsewhere `npx playwright install chromium`).
No GPU needed — WebGL runs in SwiftShader. See [TECH_STACK.md](TECH_STACK.md).

```bash
scripts/setup.sh                 # apt ffmpeg (if missing) + npm ci + checks
npm run check                    # typecheck + unit tests
npm run produce:archive-001      # full production of ARCHIVE 001 at final quality
```

The film lands in `output/archive-001-the-last-signal/final/archive-001-the-last-signal.mp4`, the QC report in
`output/archive-001-the-last-signal/qc/report.md` (with a contact sheet). `output/` is git-ignored — see
[docs/ASSET_STRATEGY.md](docs/ASSET_STRATEGY.md).

## ARCHIVE 001 — THE LAST SIGNAL

![contact sheet](docs/archive-001-contact-sheet.jpg)

*1987. A recovery team reaches an abandoned polar listening station whose receivers are still running, wired to a
machine whose serial plate says it was assembled in 2031.* 11 shots, 43.2 s, two sets, two characters.

Last verified production (4 vCPU cloud container, no GPU): all shots rendered at 1080×1920 in ~13 min with 3
workers (1.2–1.6 s/frame); QC **12 × PASS, 1 × WARN** (of 13 checks) — the narration is the Flite scratch voice. Two runs from the
same commit produce byte-identical MP4s (same SHA-256), and independently rendered shots are frame-identical.
Spec: `projects/archive-001-the-last-signal/project.json`; script: `script.md`; history: `production.json`.

## Commands

```bash
npm run fae -- new archive-002-my-idea --topic "A radio operator in 1974 hears a satellite that launches in 2039" --archive 2
npm run fae -- validate <id>          # story structure, references, timing, narration budget
npm run fae -- script <id>            # projects/<id>/script.md for review
npm run fae -- approve <id> script    # manual approval, bound to the spec hash
npm run fae -- produce <id> --quality preview   # 540×960 fast pass (≈4× faster)
npm run fae -- produce <id>                      # final quality; cached shots are reused
npm run fae -- render <id> --shot S05            # re-render one shot only
npm run fae -- stills <id> S07:1.5 S09:2.1       # look-dev frames
npm run fae -- status <id>                       # approvals, cached shots, run history
npm run fae -- approve <id> film                 # only possible after QC passed; binds the file hash
npm run fae -- queue add <id> && npm run fae -- queue run
```

`produce --yes` records the script approval for the current spec (use it only when you have reviewed the script).

## Repository layout

```
src/core        schema (single source of truth), timeline, math, style (machine-readable Visual Bible), logging, paths
src/story       generator (topic → concepts → draft spec), validator, script renderer, templates
src/3d          library/catalog (sets, anchors, controls, props), runtime (Three.js, runs in Chromium), host (Playwright driver)
src/animation   character library, locomotion (shared with audio), runtime rig & clips
src/audio       DSP, procedural SFX library, music, TTS adapters, narration fitting, mixer & loudness
src/editing     caption layout (ASS), font measurement, ffmpeg composition graph
src/rendering   ffmpeg helpers, quality & encoding profiles
src/quality     QC checks, report & previews
src/pipeline    production records/approvals, resumable runner, file queue
src/cli         CLI (fae), look-dev helper
projects/<id>   project.json (spec), script.md, concepts.md, production.json (approvals + history), voice/ (optional recorded VO)
assets/fonts    bundled OFL/Apache fonts (only binary assets in git)
tests           vitest unit tests
.claude/skills  Claude Code skills for each production role
```

## Status (honest)

| Area | State |
|---|---|
| Spec schema, validator, timeline, script output | **Working** |
| 3D engine: lab interior + station exterior sets, device & props, lighting presets, post grade | **Working** (stylized; two sets only) |
| Characters & animation | **Working, prototype quality** — procedural mannequin-style rigs, layered clips; no facial animation |
| Camera system (static/dolly/orbit/track/crane/POV, handheld) | **Working** |
| Audio: procedural SFX, original music cue, ducking, −14 LUFS mastering | **Working** |
| Narration | **Scratch voice only** — Flite (offline, free, robotic). Not production narration; the report says so. Recorded VO can be dropped into `projects/<id>/voice/` |
| Captions & graphics (libass, safe-area aware) | **Working** |
| Composition & delivery encode | **Working** |
| QC (format, duration, decode, black/uniform frames, loudness, A/V sync, safe areas, logs) | **Working** |
| Pipeline: cache, parallel render, retries, approvals, history, queue | **Working** |
| Story generator | **Prototype** — rule-based, one production template (station anomaly) |
| LLM story refinement, production TTS | **Not implemented** (needs approval for paid services) |

See [ROADMAP.md](ROADMAP.md) for what comes next and [ARCHITECTURE.md](ARCHITECTURE.md) for how it fits together.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — modules, data flow, determinism, caching
- [TECH_STACK.md](TECH_STACK.md) — technology choices and why
- [VISUAL_BIBLE.md](VISUAL_BIBLE.md) — the look of Future Archive
- [STORY_RULES.md](STORY_RULES.md) — how a Future Archive short is written
- [ROADMAP.md](ROADMAP.md)
- [CLAUDE.md](CLAUDE.md) — working rules for Claude Code sessions
- [docs/ASSET_STRATEGY.md](docs/ASSET_STRATEGY.md), [docs/AUDIO.md](docs/AUDIO.md), [docs/CAMERA.md](docs/CAMERA.md)
