---
name: quality-control
description: Run and interpret Future Archive QC on a produced film, inspect real frames, diagnose failures and decide whether a film may be marked ready. Use after every production run, before any claim that a film works, and when a QC check fails or warns.
---

# Quality control

Three separate states — never mix them up when reporting:

1. **Technical QC**: PASS / WARN / FAIL — the worst check result.
2. **Production readiness**: `blocked` when any check FAILs or a *blocking* WARN remains (scratch or placeholder
   narration, narration not verified by ASR, a close/reaction shot with no visible face, dead air in the mix, a
   shot-QC **hard failure** such as a blank or frozen frame). Otherwise `ready-for-review`. Shot-QC anomalies and
   artistic findings never block; they are listed for you to review (docs/SHOT_QC.md, decision D2).
   A shot may declare an intended effect in `shot.qc.intentional[]` (effect, reason, `checks`, optional `at` and
   `region`): matching findings become `intentional`, still listed and still for review. Hard failures are never
   reclassified. Declare only what the shot really intends — never to silence a real problem (decision D6).
3. **Approval**: only a human records it (`npm run fae -- approve <id> film`). It is refused when QC failed or
   the file changed since QC. Never approve a film or a script yourself, and never describe `ready-for-review`
   as accepted.

A film is never "ready" unless the latest run's QC is not `fail` **and** you looked at real frames.

## Run

QC runs as the `qc` stage of `produce`. Results: `output/<id>/qc/report.md` (+ `report.json`,
`contact-sheet.jpg` — one frame from the middle of each shot, `thumbnail.jpg`, `waveform.png`).

## The checks and what to do when they fail

| id | verifies | typical fix |
|---|---|---|
| `final-exists` | the composed MP4 exists (FAIL stops the remaining file checks) | re-run compose |
| `shots` | every shot intermediate exists with the expected frame count | re-render the shot (`render --shot Sxx`) |
| `format` | H.264 High, yuv420p, 1080×1920, 30 fps, BT.709, AAC 48 kHz stereo | profiles in `src/engines/render/profiles.ts` |
| `duration` | container duration = timeline ±1 frame, inside 30–45 s | spec durations |
| `decode` | full decode without errors; decoded frame count = timeline frames | corrupt intermediate → re-render |
| `av-container` | streams start at 0 and their durations agree (≤ 50 ms) | mixer length / compose `-shortest` |
| `blank-frames` | no black or uniform frames outside intentional flash/fade windows | over-dark preset, missing scene (runtime error), camera inside a wall |
| `loudness` | −14 ±1.5 LUFS, true peak ≤ −0.5 dBTP | see audio-designer |
| `av-structural` | cues inside their shots, narration lines do not overlap or run past the end | spec timing |
| `av-measured` | measured offset between flash onset and impact onset ≤ 3 frames | align keys |
| `safe-area` | every caption/graphic box inside x 72–930, y 200–1490; captions never overlap | wording, overlay text length |
| `logs` | no `error` records in the run log, including runtime errors from the render workers (browser console errors are logged per worker) | read `output/<id>/logs/<runId>.jsonl` |
| `narration` | which TTS provider produced the VO; WARN if not production grade | expected with Flite — report it |
| `narration-lines` | after ASR on each line's window of the mix: every line classified ok / unclear / missing / truncated / duplicated / misassigned; any structural verdict FAILs | a line cut by the next line or the shot end (`at`, duration), a cue sheet that assigns the take to the wrong line, a missing take file |
| `caption-sync` | each caption cue starts and ends within ±0.12 s of its narration line | caption timing in the composer / cue sheet; never move captions by hand in the MP4 |
| `exposure` | per shot, 3 samples outside flashes and fades: FAIL if effectively black (mean < 6 and p99 < 40); WARN dark / crushed / blown / flat / unreadable (low-key but subject does not read) / clipped (insert detail lost); `low-key` accepted only with a readable subject (thresholds `imageQc`, `lightingQc` in style.ts) | lighting preset, `lighting.exposure`, `lighting.intent` when the darkness is meant, a practical in frame; preview with `fae exposure` |
| `scene` | runtime diagnostics recorded at render time: no empty scene, every track drives a known control, no runtime errors | fix the control name in the spec or add it to catalog + runtime |
| `framing` | runtime projection of every character at 25/50/75 % against its framing intent (`characters[n].framing`: required — the default —, optional, offscreen): a close or reaction shot with no visible face, or a required character never in frame, is a **blocking** WARN; required but rarely visible, an offscreen character in view, a head always behind set dressing WARN. `fae framing <id>` runs the same check before rendering | camera target/position, character placement (`Stage` tables for drafts) |
| `story` | the story critique (causality, tension, ending, narration ↔ picture); errors FAIL | see story-architect |
| `audio-dead-air` | no stretch below −55 dBFS longer than 1 s, except the climax breath (**blocking**) | missing ambience bed, a cue cut too early |

Cached shots are verified before reuse (frame count, size, checksum); a corrupted intermediate is re-rendered
automatically and logged as `cached shot is unusable`.

## Cross-renderer parity (cinematic identities)

`npx tsx src/cli/parity.ts testbed-material-parity preview` renders the same frame in Three.js and Cycles, raw
(no bloom or grade), and compares three pairs: **material** (same renderer, procedural vs shared-model suit),
**renderer** (shared model, Three.js vs Cycles) and **total**. Silhouettes come from frame minus a *shadow plate*
(the character casts shadows but is invisible to the camera, both backends), so the contact shadow is not counted
as body. **One authoritative pose:** the Three.js model's bone matrices at the frame are saved (`pose.json`) and
every Cycles pass draws exactly that pose (`FAE_POSE_FILE`, `cycles/blender/pose_source.py`), so renderer and
material pairs measure rendering only; a fourth pair **pose** (Cycles with Blender's own acting vs the shared pose)
reports how far the two animation systems differ — diagnostic, not a pass/fail criterion. `--own-pose` restores the
old behaviour. Limits are `PARITY_LIMITS` in `src/engines/qc/parity.ts` (recorded in every report). Never widen a
limit to make a run pass — find which pair fails and why (sheets and `report.json` under
`output/<id>/parity/<run>/`). A parity PASS is technical evidence, not creative approval.

**Silhouettes from mattes.** Each renderer also draws an object-ID matte: the character white, opaque set black
(occluders), see-through set surfaces not drawn. The IoU is measured on the mattes (`method: 'matte'`). The
plate-minus-frame mask is kept as a diagnosis: `segmentation` (the mask lost dark pixels, the mattes agree),
`geometry` (the mattes differ) or `shading` (luminance or colour). All Cycles passes of a shot run in one Blender
process (doc 09 §9.2.5).

**Lighting causes.** `--lighting` adds controlled experiments on the shared pose and the spec materials:
`shadows` (Cycles casts shadows only from lights with `castShadow`, as Three.js does), `direct` (no bounces),
`noemit` (emissive set surfaces do not light the character) and `neutral` (Khronos PBR Neutral view in both
renderers, no grade). The report adds a table of the luminance and colour ratios per experiment against the
baseline. These are diagnostics only: none of them changes production rendering (doc 09 §9.2.6).

## Brightness and colour between renderers (looks)

`npx tsx src/cli/lookref.ts <id> preview [--lights=S01,S03]` renders each shot in both renderers with and without
its look and reports per region (characters from the object-ID matte, the set, reflective objects, directly lit and
shadowed areas): luminance and exposure in stops, p05/p99, clipped fraction, saturation, mean colour (ΔE*ab between
renders) and neutral-grey cast (`src/engines/qc/color-metrics.ts`, docs/COLOR_MANAGEMENT.md). `--lights` adds per
light group renders (key, fill, rim, set, ambient) and their Cycles/Three.js ratio. Read the frames too: the numbers
say how much, the frames say why.

## Look at the film yourself

```bash
ffmpeg -v error -ss 30.5 -i output/<id>/final/<id>.mp4 -frames:v 1 /tmp/f.png    # any frame
```
Open the contact sheet and 3–5 frames around the hook, the twist insert and the climax with the Read tool.
Judge against docs/VISUAL_BIBLE.md: readable subject, no blown highlights, captions legible, nothing toy-like or
glitchy that is not intentional. Automated checks cannot see a character's arm through a desk — you can.

## Reporting

Quote the report's status per check, list WARNs with their reasons (e.g. scratch narration), state what you
looked at manually. Never write "passes QC" for a run you did not complete.
