# Visual QC: coverage, camera continuity, transparency and the evidence register

This document answers three questions about the pictures of a film:

1. For every kind of visual failure the Stage III Part VI (global stage 4) brief lists (§10.1 frame-level, §10.2
   temporal), what detects it, at what level, and when must a person look instead (section 1, 2)?
2. Where are the Part V carryover items checked (section 3)?
3. When a person (or an agent) looks at an image, how is that recorded so that someone else can check it later
   (section 6)?

Two checks were added for the two gaps the map showed: `cameraContinuity` (a camera that jumps inside a shot,
section 4) and `alphaStats` (unexpected transparency in kept frames, section 5). Both are **report-only**: they
measure and name frames, production QC does not call them, and no verdict of any film changes. Section 7 is their
path to production.

Shot QC and its limits are described in [../SHOT_QC.md](../SHOT_QC.md); the limits themselves live in
`src/core/style.ts` and [../VISUAL_BIBLE.md](../VISUAL_BIBLE.md).

## 1. The coverage map

`VISUAL_QC_COVERAGE` in `src/engines/qc/coverage.ts` has one entry per brief item, in the brief's order: 14 of §10.1
and 13 of §10.2. Each entry names its detectors, whether they decide the item (`automated`: yes, partial or no),
whether a person must look even when the detectors pass (`humanReview`), where that person looks (`inspection`) and,
when the detectors do not decide, why (`reason`). A finding a detector itself marks for a person (shot QC marks
shimmer, grain, colour shift, popping and others so) is looked at in any case.

A detector is named by its source and id:

| Source | What it is |
|---|---|
| `shot-qc` | a shot-QC detector (`src/engines/qc/shot-qc.ts`): the `check` of a finding |
| `qc` | a film QC check (`src/engines/qc/checks.ts`, `src/pipeline/backends.ts`, a render backend's own checks in `src/pipeline/render-backends/` (ADR-046; `backends.ts` still decides the backend of each shot), `src/pipeline/shot-qc.ts`, `src/pipeline/stages/qc.ts`) |
| `video` | a check of the encoded film (`VIDEO_CHECKS` in `src/engines/qc/video.ts`) |
| `preflight` | a preflight check (`PREFLIGHT_CHECKS` in `src/pipeline/preflight.ts`) |
| `frames` | a result of `validateSequence` on kept frames (`src/lib/media/frames.ts`) |
| `function` | an exported function, by file and name |
| `rule` | a spec validator rule, by file and the words of its message |
| `test` | a test file that checks the property on every `npm run check` (where its tools exist) |
| `tool` | a command-line tool a person or a run starts |
| `not-automated` | an item shot QC lists as not decidable from pixels (`NOT_AUTOMATED`) |

Levels say where the detector looks: `spec` (before rendering), `runtime` (the scene the renderer builds),
`frames` (rendered pixels), `film` (the encoded film) and `validation-engine` (validation data outside productions).

`tests/visual-qc-coverage.test.ts` keeps the map honest. It reads every detector id from the code (shot-QC ids from
the findings of `shot-qc.ts`, QC ids from the checks' source and the two character checks' constants, `VIDEO_CHECKS`,
`PREFLIGHT_CHECKS`, the keys `validateSequence` returns, the exports of each named file, the message of each validator
rule) and fails on a detector that does not exist; a negative control proves that eleven made-up detectors, at least
one per source, are all caught. It also requires a reason of some length wherever the detectors do not decide,
`humanReview` wherever the item is not fully automated, and that an item whose every detector is report-only is never
marked automated.

A star (\*) marks a report-only detector: it measures, gives no verdict, and production QC does not call it.

| § | Item | Detectors | Automated | Person looks even on a pass |
|---|---|---|---|---|
| 10.1 | Missing frames | `frames` missing, `qc` shots, `video` frames | yes | no |
| 10.1 | Corrupted frames | `frames` corrupt, `shot-qc` corrupt-frame, `qc` decode, `video` decode | yes | no |
| 10.1 | Incorrect resolution | `frames` stale, `qc` format, `video` resolution | yes | no |
| 10.1 | Unexpected color changes | `shot-qc` colour-shift, `qc` colour, `compareToReference` | partial | yes |
| 10.1 | Black or empty frames | `shot-qc` blank-frame and exposure-black, `qc` blank-frames and exposure | yes | no |
| 10.1 | Rendering artifacts | `shot-qc` fireflies, grain, shimmer, popping, missing-texture | partial | yes |
| 10.1 | Missing assets | rule "unknown prop asset", `preflight` characters.bodies and characters.identities, `qc` character-contract, scene and cycles-adapter, `shot-qc` missing-texture | partial | yes |
| 10.1 | Incorrect character appearance | `qc` character-contract, continuity, cycles-identity and framing | partial | yes |
| 10.1 | Material failures | `shot-qc` missing-texture, `not-automated` materials, `src/cli/reference-library.ts`\* | partial | yes |
| 10.1 | Lighting failures | `qc` exposure, `shot-qc` exposure-dark, exposure-crushed, exposure-blown, exposure-unreadable, clipping, exposure-jump | yes | no |
| 10.1 | Camera errors | rule "is outside the lens grammar", `qc` framing, `shot-qc` focus, `cameraContinuity`\* | partial | yes |
| 10.1 | Geometry intersections | `not-automated` intersections, `groundIssues`, `reachIssues`, `locomotionIssues`, `furnitureIssues`, `qc` foot-contact and cycles-contact, `src/cli/foot-contact.ts`\* | partial | yes |
| 10.1 | Unexpected transparency | `alphaStats`\* | partial | yes |
| 10.1 | Denoising artifacts | `shot-qc` shimmer and grain, `temporalAgainstReference`, `src/cli/cycles-temporal.ts`\* | yes | no |
| 10.2 | Flicker | `shot-qc` shimmer, `flickerIndex` | yes | no |
| 10.2 | Sudden lighting changes | `shot-qc` exposure-jump | yes | no |
| 10.2 | Character identity changes | `qc` continuity and cycles-identity | partial | yes |
| 10.2 | Geometry popping | `shot-qc` popping | partial | yes |
| 10.2 | LOD popping | `shot-qc` popping | partial | yes |
| 10.2 | Hair instability | `tests/character-detail-dynamics.test.ts`, `src/cli/detail-hair.ts`\* | partial | yes |
| 10.2 | Deformation instability | `src/cli/deformation.ts`\*, `tests/deformation-c10.test.ts` | partial | yes |
| 10.2 | Contact discontinuities | `qc` foot-contact and cycles-contact, `src/cli/foot-contact.ts`\*, `tests/foot-contact.test.ts` | partial | yes |
| 10.2 | Camera discontinuities | `cameraContinuity`\* | partial | yes |
| 10.2 | Missing or duplicated frames | `shot-qc` duplicated-frame, `frames` missing, `qc` shots, `video` frames | yes | no |
| 10.2 | Temporal color shifts | `shot-qc` colour-shift | yes | no |
| 10.2 | Simulation resets | `tests/frame-seek-determinism.test.ts`, `qc` frames-deterministic | partial | yes |
| 10.2 | Incorrect animation transitions | rules "has overlapping walk actions", "recoils while still walking" (`src/engines/story/validate.ts`), and of the locomotion plan "is over before the character stands" (a sit, `src/engines/character/gait/sitting.ts`) and "overlaps a walk" (a kneel or crouch, `src/engines/character/gait/acting.ts`), `shot-qc` popping | partial | yes |

The functions live in `src/pipeline/reference-library.ts` (`compareToReference`), `src/engines/story/ground.ts`
(`groundIssues`), `src/pipeline/staging.ts` (`reachIssues`), `src/engines/qc/temporal.ts`
(`temporalAgainstReference`, `flickerIndex`), `src/engines/qc/camera-continuity.ts` and `src/engines/qc/alpha.ts`.

## 2. Where a person looks

The `reason` of an entry says what its detectors cannot know; its `inspection` says where a person looks. In short:

- **Pixels cannot tell intent.** A colour that is the intended one, a specular glint against a firefly, fast motion
  against popping, a composition that works, a character who looks right: the detectors measure, and every such
  finding is marked for a person. They look at the shot-QC sheet (`src/cli/shot-qc.ts`) and the film contact sheet.
- **3D properties are not in pixels.** Penetration is not visible in a frame; only the contacts the system measures
  are checked (feet on the local ground, reach to a target, fingertip contact in Cycles, the foot-contact tool).
- **Validation engines are not productions.** Hair dynamics, deformation correctives and LOD switching run on
  validation data only; productions draw no simulated hair, use the renderer's own skinning and switch no level of
  detail inside a shot. Their sequence sheets and measurements are what a person looks at.
- **Gated tests.** Simulation resets are covered by a seek test that needs Chromium and is skipped where Chromium is
  missing (CI included); productions run no simulation and particles are a pure function of shot time.
- **Report-only checks.** Camera jumps and transparency are measured but not judged (sections 4, 5).

What was seen goes into the visual evidence register (section 6), with the kind that fits: character close-ups for
appearance and identity, renderer and reference comparisons for materials, sequence frames for transitions, contact
and deformation.

## 3. Part V carryover items

`CARRYOVER_COVERAGE` in the same file names the nine carryover items of the brief, each with its register, the key
it has there, its validation path and the code or data it is checked on. The registers are written in this folder by
the Part VI runs that validate them: `CHARACTER_CARRYOVER.md` (the character carryover run) and
`BLENDER_VALIDATION.md` (the Blender validation run, for C10, which needs Blender). The test checks that every
subject exists and, once a register exists, that it names its item's key.

| Item | Register | Key | Validation path |
|---|---|---|---|
| H1 temporal deformation instability | character | H1 | the H1 measure on real animation tracks, default and opt-in corrective stacks, and the production-path sequence probe |
| C5 garment intersections | character | C5 | the garment pipeline on the dressed e2e bodies, default and without correctives |
| C10 Blender-dependent behavior | Blender | C10 | the C10 measure in Blender on the 16 bodies, with artefacts made in the same run |
| Braid and afro settling | character | braid | hair sequences of braid and afro with no item, a helmet and a hood, replayed, reversed and in random access |
| Hood garment behavior | character | hood | the hood hair sequence on the e2e head export and its rendered views |
| elMin lower-row discontinuity | character | elMin | the jump across elMin on the committed scalp fixture, and whether a groom or dynamics point of the e2e sequences reaches it |
| Hair-surface measurement consistency | character | hair-surface | both edges of the hair surface measured against the stated contract |
| Torso-collider groom behavior | character | torso | a pinned torso-groom case at 120 guides on the body export |
| Request-level state isolation in `appearanceRequest` | character | appearanceRequest | two requests built in one process give the same result as each alone |

## 4. Camera continuity

`cameraContinuity(samples, { fps, handheld, shake, limits })` in `src/engines/qc/camera-continuity.ts` is pure. It
reads the camera of every frame of one shot (position, orientation quaternion, field of view: the scene contract's
camera sample, as `RuntimeSession.sample` gives it without rendering a frame) and returns findings, the largest and
median step of each quantity, and the floors it used. It refuses a sample, a frame rate, a handheld or shake value or
a limit that is not a finite number: a NaN or infinite floor is above no step, so the check would find nothing.

For position (metres), rotation (degrees: the angle of the rotation from one frame's orientation to the next) and
field of view (degrees), each step between consecutive frames is compared with:

- **a floor**: the `cameraQc` speed (`src/core/style.ts`) divided by the frame rate, plus the camera noise the shot
  asks for: `camera.handheld` for the whole shot, the `post.shake` control frame by frame. Floors: 1.5 m/s, 30 °/s
  and 3 °/s (5 cm, 1° and 0.1° at 30 fps); each unit of handheld adds 0.1 m/s and 5 °/s, each unit of shake 1.5 m/s
  and 50 °/s;
- **its reference times 4**: the reference is the larger of the shot's median step and the median of the 5 steps on
  either side (the step itself left out).

A step above both is a finding. Two consecutive such steps around a frame whose neighbours agree with each other are
one finding of kind `spike` at that frame (a one-frame pop); any other is a `jump` at the first frame after it.
Findings have the shape of shot-QC findings (`check: 'camera-continuity'`, `class: 'anomaly'`, `humanReview: true`)
with the quantity and the kind added. Every finding asks for a person: a `step` easing or a whip pan is a jump that
can be meant.

**Why a local reference.** With the shot's median alone, an ease-out dolly is a finding: `easeOutCubic` starts at
three times its mean speed and its first step is about four times the shot's median step. The local median follows
the move, so a fast but smooth move is not a finding while an isolated jump still is.

**Calibration.** Camera samples of the runtime (no frame rendered) of the testbed shots, as written and with
handheld 1 and a `post.shake` track up to 0.5 or 1 set on the spec in memory: the largest step without added noise is
0.25 m/s and 1.4 °/s; handheld 1
adds at most 0.03 m/s and 1.6 °/s; shake 1 at most 0.73 m/s and 24 °/s. No sample gave a finding; the largest step
was 0.81 of its floor (shake 1, rotation). Three of these shots are committed as
`tests/fixtures/camera/testbed-camera-samples.json` (with the commit and runtime bundle they were sampled at), and
`tests/camera-continuity.test.ts` checks that they give no finding and that a 0.5 m push of one frame in them does.

**Limits.** One shot at a time: a cut is not a jump, and continuity across shots is separate work. A move that
accelerates hard into something close is still a finding at its end: an ease-in expo dolly that stops at 35 m/s one
metre from what it looks at tilts 3.7 times more in its last frame than in the one before (no ARCHIVE camera uses
ease-in expo; their easings, linear, ease-in quad, ease-out cubic and the two ease-in-outs, give no finding). The samples are
the scene contract's camera, which both renderers draw; a renderer that drew a different camera would not be seen.

## 5. Transparency

`alphaStats(pngFiles)` in `src/engines/qc/alpha.ts` reads the alpha plane of each frame with ffmpeg
(`format=rgba,alphaextract`) and returns, per frame, the share of pixels with alpha below 255, the share with alpha 0
and the lowest alpha, plus the worst frame and the number of frames with any transparency. `alphaShare` is the pure
part, on one alpha plane.

Why it matters: kept Three.js frames (the default at every tier since 2026-12-21, `frames.persist` `png`) are RGBA, and
the encode to yuv420p drops their alpha while keeping each pixel's stored colour. A hole in the picture (a mesh that did
not draw, a clear colour with alpha 0, a material that writes alpha) is therefore not seen as a hole in the film; it
shows whatever colour the renderer stored there. An image without an alpha channel reads as opaque. Streamed frames are
encoded without alpha and are not measured. `tests/alpha-stats.test.ts` builds PNGs with ffmpeg (skipped where ffmpeg is
missing).

## 6. The visual evidence register

A register is a JSON file of schema `fae.visual-evidence/1` (`src/pipeline/visual-evidence.ts`):

```json
{
  "schema": "fae.visual-evidence/1",
  "title": "…",
  "entries": [
    {
      "id": "V001",
      "kind": "contact-sheet",
      "file": "docs/…/sheet.jpg",
      "sha256": "…",
      "configuration": { "project": "…", "shot": "S02", "frames": "0-59", "quality": "draft", "backend": "threejs", "look": "…", "runId": "…", "commit": "…" },
      "inspectedBy": "agent",
      "inspectedAt": "2026-…",
      "finding": "what was seen, in words",
      "verdict": "acceptable"
    }
  ],
  "absent": [{ "kind": "renderer-comparison", "reason": "why there is none" }]
}
```

Kinds: contact sheets (`contact-sheet`), shot previews (`shot-preview`), before-and-after comparisons
(`before-after`), renderer comparison images (`renderer-comparison`), character close-ups (`character-closeup`),
lighting comparisons (`lighting-comparison`) and representative sequence frames (`sequence-frames`). `inspectedBy` is
`agent` or `owner`; the verdict is `acceptable`, `defect` or `needs-owner-review`. Only `project` is required in the
configuration; record what applies.

An entry is a record that someone looked, not an acceptance. An entry by `agent` (the default of `add`) is an agent
inspection, and its `acceptable` is the agent's reading of the image: it is never the owner's visual acceptance and is
reported as "agent inspection". `owner` is recorded only for what the owner looked at themselves; an agent never
records an entry as `owner`.

`validateEvidence` reports, naming the entry:

- a file that is missing, or whose SHA-256 is not the recorded one (the entry is stale: the image changed after it
  was inspected);
- an empty finding, or one shorter than 20 characters: say what was seen;
- an id used twice, a schema error (with its field), an `absent` kind that also has entries;
- a kind with no entry and no reason in `absent`;
- in a committed register (inside the checkout and outside `output/`): a file under `output/` (git ignores it: commit
  a small JPEG under `docs/` and record that), a file git ignores (`*.mp4`, `assets/cache/` and the other patterns of
  `.gitignore`: committed, the register would name a file no other checkout has; not applied where git cannot answer),
  an absolute path, a path outside the repository, a local file (`$FAE_OUTPUT_DIR/…`, `~/…`) or any text that names a
  local directory. A run's own register under the output directory may name `$FAE_OUTPUT_DIR/…` files.

The command line:

```bash
# hash the image, append an entry (creates the register with --title); an entry without a finding is refused
npx tsx src/cli/visual-evidence.ts add <register.json> --kind contact-sheet --file <image> --project <id> \
  --finding "<what was seen>" --verdict acceptable [--by agent|owner] [--shot S02] [--frames 0-59] \
  [--quality draft] [--backend threejs] [--look <id@version>] [--run <runId>] [--commit <sha>] [--title "<title>"]

# every file present and unchanged, every kind covered, no local path; exit 1 on any problem
npx tsx src/cli/visual-evidence.ts check <register.json>
```

`--commit` defaults to the checkout's HEAD. When an image changes after it was inspected, its entry is stale: look
at the new image, `add` it (a problem the register already had does not refuse the new entry), then remove the stale
entry; git keeps the old one. Images in a committed register are small JPEGs under `docs/` (no frame
dumps, see [../ASSET_STRATEGY.md](../ASSET_STRATEGY.md)); the Part VI register is
`docs/production/evidence/<register>.json`. Look at the image before writing its finding.

## 7. Path to production

Neither check is part of production QC today: `src/engines/qc/checks.ts` and shot QC do not call them, no flag,
configuration or quality tier switches them, and no film's verdict depends on them. No command line calls them yet:
they are for the cross-shot continuity command line planned in Part VI and for testbed runs, where their numbers are
reported and what a person saw goes into the register.

Each enters production QC only when:

1. **it gives no finding on any ARCHIVE shot.** For `cameraContinuity` this is measured from camera samples alone
   (`RuntimeSession.sample`, no frame rendered); for `alphaStats`, from kept frames of the testbeds and of any run
   whose frames are kept, because ARCHIVE films are not rendered for it;
2. **the owner agrees**, because the QC verdicts of the ARCHIVE films are protected: a new check that could change
   one needs their consent, recorded with the decision;
3. **the change is made in one place**: QC calls the check, the QC engine's minor version is raised, and the check
   either passes or fails on an invariant; a finding that needs a person stays marked for a person.

Until then a finding of either check is a note for a person, never a reason to fail or pass a film.
