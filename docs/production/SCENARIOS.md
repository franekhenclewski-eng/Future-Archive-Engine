# Scenarios A–F: evidence runs on the testbeds

The final evidence runs of Stage III Part VI (global stage 4), package X19: six scenarios (A single-character cinematic
shot, B equipped character, C animated character, D character interaction, E multiple characters, F multi-shot
production) run end to end through the production runner on scratch copies of seven testbeds, in eight runs R0–R4.
Scenario H (a film retrieved and played by the person it is delivered to) is not part of A–F; it is described in
[SCENARIO_H.md](SCENARIO_H.md).

**How to read this document.**

- A *metric* is a number a tool computed; it is quoted as such and is not acceptance.
- *Agent inspection* means an image opened and described by the agent that ran the scenario. It is never the owner's
  visual acceptance. Every image a person must judge is registered as `needs-owner-review` (or `defect`) in
  [evidence/part6-visual-evidence.json](evidence/part6-visual-evidence.json).
- Verdicts are only PASS, PARTIAL, FAIL, NOT TESTED, SKIPPED or BLOCKED. QC's own statuses (pass, warn, fail) are
  quoted as QC statuses.
- Three.js numbers are **SwiftShader** numbers (ANGLE Vulkan SwiftShader in Chromium 158, no GPU). Cycles ran on the CPU
  with Blender 5.0.1.
- Narration: `testbed-production-film` is narrated by **Kokoro-82M, a synthetic neural voice** (voice af_heart; QC
  labels it "Synthetic (AI) voice"), never a recorded narrator. The other films were rendered with `--audio none` and
  are **silent**; their specs name Flite, which would be scratch narration, and it was not rendered.
- Scratch outputs are named relative to `$FAE_OUTPUT_DIR` (the run's output directory, git-ignored, gone with the
  container). Every number here can be reproduced with the command given beside it.

## 1. Scenarios at a glance

Minutes are wall-clock minutes of the run (queue waits excluded); load is the 1-minute load average at the start and
the end. The machine was shared with other agents' jobs throughout (1-minute load 0.3 to 10.5), so the times are
shared-machine numbers, not isolated benchmarks.

| Scenario | Runs (run id) | Commands (`npm run fae --` unless written out) | Minutes | Load start → end | Tier | Evidence (under `$FAE_OUTPUT_DIR/<testbed>/`) | Verdict | Inspection findings |
|---|---|---|---|---|---|---|---|---|
| A single-character cinematic shot | R0 preview `2026-12-20T17-59-19-054Z`, R0 high `2026-12-20T18-05-04-013Z`; R1 high `2026-12-20T17-28-23-802Z` (S04 close-up) | `produce testbed-temporal-reference --quality preview --audio none`; the same `--quality high --frames png`; `deliver testbed-temporal-reference --version=2 --json`; `deliver --verify <dir> --json` | 3.6 + 8.2 + 0.03 + 0.03 (R1 high 12.2) | 2.50 → 7.32; 9.15 → 8.98; 7.29 (deliver) | preview, high (review tiers) | `production.json` (two runs, succeeded, QC warn), `qc/report.json`, `runs/<runId>/preflight.json`, `catalogue.json` (v0001 preview, v0002 high, sha256), `delivery/v0002-…/` with `deliver --verify` exit 0, `qc/contact-sheet.jpg`, frames 0, 27, 53 of S01 and S02 at high | PARTIAL | S01 garment and body pass through each other at high (trouser above both boots, knee and elbow rings): `defect` (V003); S04 shallow focus works (V002). Retrieval by a user NOT TESTED (scenario H) |
| B equipped character | R1 (three tiers), R2 `2026-12-20T18-35-01-153Z`, R2v `2026-12-20T21-09-13-838Z` and `2026-12-20T21-12-55-176Z`, R4 tablet `lookdev-cycles 20261220-224507` | R1 and R2 below; R2v = R1 draft and R2 produce with `FAE_CHARACTER_DETAIL=validation`; `npx tsx src/cli/lookdev-cycles.ts testbed-tablet-grip preview S01:1 S03:1` | (in R1, R2) + 2.5 + 1.25 + 7.1 | 3.98 → 9.41; 6.50 → 7.28; 3.71 → 7.98 | high (Three.js); draft (Cycles); preview stills | `runs/<runId>/characters.json` (contracts, substitutions, detail plans), QC `character-contract`, `character-detail-plan`, `cycles-identity`, `cycles-contact`; G-B3 numbers (§7); `lookdev-cycles/20261220-224507/S0n/report.json` (grip metrics) | PARTIAL | every contract ready and every check passes; Cycles carries the tablet about 25° off vertical where Three.js and [TABLET_GRIP.md](../TABLET_GRIP.md) hang it upright (V005); the S04 free hand pinches empty air at the visor (V002); both `needs-owner-review` |
| C animated character | R1 high, R0 high, R2 | R1, R0, R2 below; `npx tsx src/cli/shot-qc.ts <id> --quality high`; `npx tsx src/cli/foot-contact.ts --json <file>`; `npx tsx src/cli/continuity.ts <id> --resolve` | (in R1, R0, R2) + 0.65 + 3.6 | 1.89 → 2.43 | high with kept frames; draft for Cycles | `qc/shots/high/*` (shot QC), kept-frame hashes and `flickerIndex`, `validateSequence` before each encode, `validateVideo` (13 checks), `qc/continuity.json` (camera), the foot-contact table | PARTIAL | walk, stop and track read as staged (V002, V004); the R0 walk shows the garment defect (V003); the foot-contact table is built from `testbed-material-parity` cases, not from these films; X10's probe report for the R2 shots was not run; H1 is carried from [CHARACTER_CARRYOVER.md](CHARACTER_CARRYOVER.md), not re-measured |
| D character interaction | R1 high (S03 press), R2 (S03 press, look, point), R4 motion, R4 seated `stills` | `npm run motion -- sheet reference --mode validation`; `stills testbed-seated-posture S01:1 --quality preview`; `validate testbed-seated-posture` | (in R1, R2) + 1.8 + 0.15 + 0.03 | 2.64 → 5.24; 3.86 → 4.11 | high; draft for Cycles; preview still | `preflight.json` (reach: at that run only in `fae validate`, since the close-out in `spec.valid` too), QC `cycles-contact` (S03 2 mm against 10 mm), `_motion/cup-reference/report.json`, the seated still | PARTIAL | Three.js fingertip at the keyboard edge f32–f40 (V002, no metric in Three.js); the Cycles press is hidden behind the foreground monitor (V004, `needs-owner-review`); hips on the seat (V005). The preflight has no row of its own for reach, seat or ground: since the close-out `spec.valid` names every warning of `fae validate`, reach and seat heights included. Production interactions are kinematic (§9.4) |
| E multiple characters | R1, R2, R2g `2026-12-20T22-36-41-522Z` (frames of `2026-12-20T21-38-00-519Z`) | `FAE_CYCLES=1 npm run fae -- produce testbed-generated-body --quality draft --audio none` | (in R1, R2) + 4.3 (failed) + 33.1 (QC fail) + 0.6 | 5.69 → 8.40; 2.23 → 4.87; 3.63 → 4.37 | high; draft | `qc/continuity.json` (one identity hash per cast member over all shots and both backends), `characters.json`, QC `cycles-identity`, `render-report.json` (ms per frame and peak memory, one against two characters) | PASS | each character present once with the right identity and no swap in every shot of R1, R2 and R2g (V001, V004, V005); two code defects found on the way and fixed with regression tests before the final run (§8) |
| F multi-shot production | R1 (draft `2026-12-20T17-10-52-608Z`, preview `2026-12-20T17-17-56-917Z`, high), R1b `2026-12-20T18-19-38-578Z`, R3 `lookref 20261220-225330` | R1 below; R1b = R1 draft with `FAE_OUTPUT_DIR` set to a second directory; `npx tsx src/cli/lookref.ts testbed-lighting-matrix preview S01 S02 S03 S04 --no-legacy --no-history` | 4.3 + 6.7 + 12.2; 4.7; 10.25 | 5.51 → 7.17; 4.94 → 7.37; 5.87 → 5.46; 2.88 → 9.27; 4.58 → 8.54 | draft, preview, high; preview stills | `npx tsx src/cli/production-plan.ts … --json` (plan key `2bc94cb32f9b5fef`), `qc/continuity.json`, three QC reports, `catalogue.json` (v0001–v0003, verified), R1 against R1b per-shot sha256 (§5), cut frames and the dissolve, R3 mattes and identity hashes | PARTIAL | positions hold across every cut, but the operator's action jumps from S02 to S03 and no check covers pose across a cut (V001, `needs-owner-review`); R1 and R1b byte-identical; R3: in Cycles the emergency key never reaches the figure because it sits above the ceiling (V006, `defect`) |

## 2. Set-up

- **Code.** The runs started at `e05a781` (the Part VI integration head merged into the package branch) and ended at
  `37c6aac`; R2v and the first R2g attempt ran at `990d8c8`, the second R2g attempt at `f903f9d`. The commits between
  them are the three code fixes these runs found: `990d8c8` (the run journal's frame progress, §6.1), `f903f9d` and
  `37c6aac` (§8). None of them changes a shot key of the thirteen committed specifications (key gate, §11), so the
  Three.js shots rendered at `e05a781` stay valid at the head. `f903f9d` changes the Cycles adapter source, which is
  in the Cycles cache key, so R2's Cycles shots render again on their next produce at the head (§11); R2g's shots,
  rendered at `f903f9d`, were reused at `37c6aac`.
- **Scratch copies.** `testbed-production-film`, `testbed-temporal-reference`, `testbed-hybrid-control`,
  `testbed-generated-body`, `testbed-tablet-grip`, `testbed-seated-posture` and `testbed-lighting-matrix` were copied
  byte for byte into a scratch projects directory under `output/_scratch/` (`FAE_PROJECTS_DIR`), with
  `FAE_OUTPUT_DIR` beside it and `FAE_OPERATOR=claude-agent`. No ARCHIVE project was rendered or copied; no spec copy
  was changed (no staging defect was found at the draft gate); `testbeds/*/production.json` and
  `docs/benchmarks/history.jsonl` were unchanged after every run (`git status` checked after each).
- **One heavy job at a time.** Every render ran alone in a shared heavy-job lane (a file lock), with the load and free
  disk logged before and after. `FAE_TTS_APPROVED` was never set; no paid service was used.
- **Machine.** 4 threads, "Intel(R) Xeon(R) Processor @ 2.10GHz", no GPU, Blender 5.0.1, Chromium 158 with SwiftShader,
  shared with other agents.

## 3. R1: `testbed-production-film`, draft, preview and high (scenarios A, B, C, D, E, F)

Commands: `preflight testbed-production-film --quality draft --json`; `produce testbed-production-film --quality draft`;
the same with `--quality preview`; the same with `--quality high --frames png`; then the five CLIs below.

| Tier | Run id | Minutes | Load | Catalogue | ms per frame S01 / S02 / S03 / S04 / S05 (SwiftShader) | Render s | Peak RSS MB | Film sha256 |
|---|---|---|---|---|---|---|---|---|
| draft 360×640 | `2026-12-20T17-10-52-608Z` | 4.3 | 5.51 → 7.17 | v0001 | 1224 / 1142 / 902 / 1188 / 608 | 137.45 | 2619 | `aba79b5a3504bf12a891599dafae60437259f329dfe044aa052f9d0c3a81801d` |
| preview 540×960 | `2026-12-20T17-17-56-917Z` | 6.7 | 4.94 → 7.37 | v0002 | 2767 / 2673 / 1855 / 3142 / 1121 | 294.03 | 3166 | `cee4f3f5a4c1296e843dd2d30231e868cb7f2ffffdc919b3a53b488ff6cc9684` |
| high 810×1440, frames kept | `2026-12-20T17-28-23-802Z` | 12.2 | 5.87 → 5.46 (about 9 at its highest) | v0003 | 4974 / 5045 / 4589 / 5784 / 3081 | 614.87 | 3955 | `3348801b4b5b69922e9785a6896a7eaeb295fae21af759d07f07c7b44f10cd8a` |

- **Preflight** (draft): 0 errors, 1 warning (`policy.script`: the script is not approved, so the run is labelled
  unapproved), 27 info. The validator gave no reach, seat or ground warning.
- **QC**: warn on all three tiers, 29 checks, 26 pass, 3 warn, 0 fail, with identical statuses on every tier. Warn:
  `av-measured` (no flash and impact event to measure), `story` (97/100, no end card on S05), `shot-qc` (anomalies
  for review, never blocking: high S02 f28–31 and S04 f13–16 popping, S05 f21 shimmer 2.49 against 2.15). Pass
  includes `narration` (Kokoro, synthetic), `intelligibility` (WER 0.0 % over two lines, Whisper base.en on the final
  mix), `loudness` (−14 LUFS), `exposure` (darkest shot mean 31.6 at high), `framing`, `character-contract` (two
  members ready, two procedural stand-in substitutions because `threejs.cinematicIdentities` is off) and `continuity`.
  `validateVideo`: "film validated review-h264@1.0.0, 13 checks".
- **Continuity** (`npx tsx src/cli/continuity.ts testbed-production-film --resolve`, 0.6 min): 12 changes, 0 for
  review, covering the three designed changes (S02→S03 look and light, lab-clean to low-key-mystery; S03→S04 tablet
  grip carry to read; S04→S05 place control-center to lab-interior). Identity 9 compared, 0 violations; state at all six
  cast cuts 0 m; **S02→S03 researcher 0 m and 0.0007°** (limit 5 cm); S03→S04 operator heading 25.8° for review (the
  operator is off screen in S04; known X12 F2); the set differs at three cuts (per-shot seeds, known X12 F1; one
  set for a scene since the close-out, CONTINUITY.md). Camera:
  0 findings.
- **Shot QC** (`npx tsx src/cli/shot-qc.ts testbed-production-film --quality high`, 0.65 min): S02 popping f28 8.84
  and f29 10.15 against 8 (a boot lifting across a floor tile, seen on the frames); S04 popping f13 26.53 and f14 14.37
  (the tablet rising through the region); S05 shimmer f21 2.49 against 2.15 (most likely the light cones and dust
  motes, not proven); S01 and S03 0. All anomalies, never blocking.
- **Production plan** (`npx tsx src/cli/production-plan.ts testbed-production-film --quality high --json`): plan key
  `2bc94cb32f9b5fef`; S04 48 editorial frames plus a 15-frame handle; the dissolve is `xfade` 0.5 s at 8.2 s, film
  frames 246–260 (middle 253); S04 camera static, close, 40 mm, depth of field on at f/2, focus on the researcher's
  head.
- **Foot contact** (`npx tsx src/cli/foot-contact.ts --json <file>`, 3.6 min): 84 rows, 28 cases × 3 models. The cases
  are built from `testbed-material-parity`, **not from this film**. Model 3: every case within the 10 mm drift limit;
  worst walk 9.1 mm. *Note (2026-12-22):* that limit is the tool's, not the owner's 5 mm, and this film was drawn with
  model 1; the row is no evidence that its feet hold ([FOOT_CONTACT.md](../FOOT_CONTACT.md)).
- **Character contract** (`npx tsx src/cli/character.ts contract testbed-production-film`): both members ready;
  procedural stand-ins drawn instead of the identity models.
- **Kept frames** (high, 315 PNGs): the runner validated each shot's frames before encoding and released them after;
  copies taken by a frame tap, re-encoded with the same encoder, are **byte-identical** to the run's shot files for
  all five shots. `flickerIndex` (metric only, no gate on Three.js), secondDifference S01 1.95, S02 16.48, S03 5.15,
  S04 14.75, S05 14.08; largest mean jump S04 3.02 at f13; no frame with transparency. The kept frames were deleted
  after their hashes were written.
- **Catalogue**: `catalogue verify testbed-production-film`: v0001–v0003, 13 of 13 files match each, final, poster
  and preview decoded.

Per-shot sha256 of R1 (`shots/<tier>/S0n.mp4`):

| Shot | draft | preview | high |
|---|---|---|---|
| S01 | `08c40f251a9415138e633057d2406bc032cdcbcc89d6292c786d3cbfbe153709` | `8eef29b53881d02ec0b1e1b36217e1eeb9cf2c410e4e766c48082a77e17ac874` | `5c9c136db4504030dd0edd9e0356378bf5e5a7dcc6a07a72d7cce7225d6d1d0b` |
| S02 | `27f484d94b955d2db1d1c765ab9f13dae272a06ba7754e8ebeef30b05851c04c` | `911cafecb8983306ed3a8a79003082b60f5c7fb113e83ab7958e44ab7a61bf93` | `7a75325e5625951666eee7f43498e4d06898ebd07dbc2f811dcaea56d7469af1` |
| S03 | `b84f5da5ce1dd6639af88d6196c311a2c9ed563ae6c6b071eb6cafa4b9e09e0a` | `089bd26207c7dd0e8e1d8f062db0e22d242cd93bb7cdc024843ce12795d1e3a7` | `00812c421f1b44eac54b12441ef0ee5a817d2e5956bbe87de02a5777b556137f` |
| S04 | `2bb7ee10ce2aba74190cc31be9fa40df46b955483e00d5d585e3929a83744610` | `0c6be5bc18e8089883a179b85ec4fe75f7cf014d48af744a69e8db8e3c9a54f2` | `5291fa8d5850c9e711ef51c4f4a8c2c372169833c00bfc28a630dff25e9411bf` |
| S05 | `7bd90b84b46cf71ba6c3808e8cff1270277244b6f9308b5936149c61af090265` | `f2608d47e3f28d931b56c4eced425ae1dd42cd3c2319fb541951acc8c006e890` | `51b3b55ffc2831676b478a096c0c437a73229e42f809ddfc15c36d922534d264` |

Agent inspection (sheets V001 and V002): see §10.

## 4. R0: `testbed-temporal-reference`, preview and high, then delivery (scenarios A, C)

- **Preview** (`produce testbed-temporal-reference --quality preview --audio none`): run `2026-12-20T17-59-19-054Z`,
  3.6 min, load 2.50 → 7.32, catalogue v0001. Film sha256
  `333d986a61ded17922bb876ec3c2242b824d5dae57098e3865691dab183f3f74`, byte-identical to the Q1 rehearsal's preview film
  of the earlier base, although the runtime bundle hash changed in between (§11). ms per frame S01 1545, S02 2998,
  S03 2092 (SwiftShader); peak RSS 2995 MB. QC warn, 28 checks, 17 pass, 11 warn (eight audio checks not applicable to
  a silent film, `downgrades`, `story` 91/100, `shot-qc` anomalies), 0 fail.
- **High** (`… --quality high --audio none --frames png`): run `2026-12-20T18-05-04-013Z`, 8.2 min, load 9.15 → 8.98,
  catalogue v0002. Film sha256 `5fbb1dfbcaa9a3e1512e551f30f1c2bdaa5fc7d94f754996ce7d756980c79c70` (1,502,264 bytes).
  ms per frame S01 4827, S02 7159, S03 5484; peak RSS 3970 MB; every shot 54 of 54 frames rendered, none discarded,
  one attempt; the render report's determinism lists are empty. QC: every check has the same status as at preview.
  Shot QC: S01 shimmer f52 1.9 against 1.82, popping f10 20.71 (a boot entering at the edge) and f48 12.04 (a heel);
  S02 popping at f21, f32, f36, f38, f42 (the helmet's rim-light glint under bloom, a documented limitation in
  [../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md)); S03 0. `flickerIndex` secondDifference S01 19.77, S02 3.75,
  S03 2.4. Kept frames 54/54/54; re-encoded byte-identical to the shot files.
- **Delivery by version** (`deliver testbed-temporal-reference --version=2 --json`): a new package
  `delivery/v0002-20261220T181447Z-27120b/`, 21 files, manifest sha256
  `30e0a9442772e9425d8d38d45a21b130b1c6fa390cc26117a8a7b3602694292c`; no transport given, so nothing is recorded as
  delivered. `deliver --verify <dir> --json`: **exit 0**, every file matches the manifest, 162 video frames decoded,
  sha256 match.
- **Open item found here:** the package's `qc-report.json` (three times) and `qc-report.md` (once) contain the absolute
  local path of the film (handover in §13).

## 5. R1b: R1's draft again in a fresh output directory (scenario F)

Command: R1's draft produce with `FAE_OUTPUT_DIR` pointed at a second, empty directory. Run
`2026-12-20T18-19-38-578Z`, 4.7 min, load 2.88 → 9.27; 315 frames rendered (none cached), 1301 ms per frame on
average (SwiftShader).

| Compared with R1 draft | Result |
|---|---|
| S01–S05 shot sha256 | equal for all five (the draft column of §3) |
| film sha256 | equal, `aba79b5a3504bf12a891599dafae60437259f329dfe044aa052f9d0c3a81801d` (6,815,060 bytes) |
| contact sheet | equal, `af2687aadf81f54c7e57bd3859c100011b658a337802a63e54f255921e48bbb3` |
| shot keys in `state.json` | equal |
| audio | every WAV equal (narration raw, fitted and final, four stems, the mix); `audio/cues.json` differs only by the absolute paths of the two narration WAVs |
| QC | every check id, status and detail equal (29 checks, warn) |

So the draft tier of this film renders byte for byte the same in a fresh output directory at the same commit. Because
both output directories share one projects directory, R1b registered v0004 and superseded R1's v0001; and
`catalogue verify` resolves every version against the *current* output directory rather than the version's recorded
output root, so each directory marks the other's versions "not present" (handover in §13).

## 6. R2: `testbed-hybrid-control`, the first whole Cycles film through the runner (scenarios B, C, D, E)

- **Preflight** (`FAE_CYCLES=1 npm run fae -- preflight testbed-hybrid-control --quality draft --json`, 0.05 min): not
  blocking; 0 errors, 1 warning (`policy.script`). The S03 reach warning (press target 0.79 m from the shoulder,
  reach about 0.74 m) was not in it: at that run only `fae validate` named it. Since the close-out `spec.valid` names it
  too; the preflight has no row of its own for reach, seat or ground.
- **Produce** (`FAE_CYCLES=1 npm run fae -- produce testbed-hybrid-control --quality draft --audio none`): run
  `2026-12-20T18-35-01-153Z`, **29.0 min**, load 3.38 → 8.80, succeeded, catalogue v0001. Film sha256
  `28a0198a5467ef44138ddd5fae2ea3d3b816e3e41c6570fa703e31952e3a6f10`, 8.000 s, silent. Render stage 1674 s,
  240 frames, 0 failed jobs, 0 retries. The scheduler ran S03 first (longest), S01 beside it on a Chromium slot, then
  S02 on the single Blender slot.

| Shot | Backend | Characters | Frames | ms per frame (wall, with build) | Peak RSS MB | Cycles s per frame | Build s |
|---|---|---|---|---|---|---|---|
| S01 | Three.js (SwiftShader) | 2 (procedural stand-ins) | 75 | 810 | 2141 | — | — |
| S02 | Cycles | 1 (researcher with tablet) | 75 | 8210 | 3124 | 6.93 | 91.4 |
| S03 | Cycles | 2 (operator, security) | 90 | 11538 | 3834 | 8.64 | 254.2 |

  On this shared machine Blender 5.0.1 drew 7.86 s per frame weighted over both Cycles shots, against the 4.71 s that
  `config/render-benchmarks.json` records for Blender 4.5.17: about 1.6–1.8× slower here (these figures are handed to
  the documentation package; a clean benchmark needs the machine alone). Two characters cost 1.25× the one-character
  shot per frame and 2.8× its scene build.
- **QC**: warn, 31 checks, 19 pass, 12 warn, 0 fail. Pass includes `cycles-identity` ("2 shot(s), identity hashes
  match"), `cycles-contact` (S03 fingertip error **2 mm** against the 10 mm limit) and `character-contract` (three
  ready; two stand-in substitutions in the Three.js shot). Warn: the eight audio checks of a silent film,
  `downgrades`, `story` 91/100, `cycles-adapter` (fog skipped: volumetrics are off in the draft profile), `shot-qc`.
- **Continuity** (`npx tsx src/cli/continuity.ts testbed-hybrid-control --resolve`, 0.5 min): pass; identities
  operator `80648a59827ca124`, security `510b5206c66c40c5`, researcher `7fa5cfbfb26981a9`, equal to the identities
  Cycles built; camera 0 findings (largest step between frames 6.1 mm and 0.0167°).

### 6.1 Interruption 1: cancel after 20 frames, then resume — PASS

`FAE_CYCLES=1 npm run fae -- render testbed-hybrid-control --shot S03 --quality draft --force` (S03's frames and shot
file moved aside first), `fae cancel` once 20 frames existed (run `2026-12-20T19-07-52-568Z`, exit 143 by design), then
`fae resume testbed-hybrid-control` (run `2026-12-20T19-18-56-119Z`, 16.2 min).

- After the cancel: no Blender left running, the run lock released, `production.json` status `cancelled`,
  `frames.json` 20 frames.
- The resume reused 20 frames and rendered 70 ("reused 20, toRender 70, discarded 0"); 10.36 s per frame, build
  225.4 s.
- **S03.mp4 sha256 `c66df1d04cb228bb80be9cf845cd71710f0ff6283ad4b908bba0b4000bd98d0d`, byte-identical to the
  produce's**; 90 of 90 decoded pictures equal. (The PNG files themselves differ, because Blender writes the render
  date and time into them; the pictures are compared, as the runner does.)
- Found: `progress.json` showed 0 frames for the whole render (fixed in `990d8c8`, with a case in
  `tests/render-stage.test.ts` that fails on the old code); after the cancel the run journal
  (`progress.json`, `jobs.json`, `events.jsonl`) still says "running" although `production.json` says cancelled
  (handover).

### 6.2 Interruption 2: `kill -9` of the runner after 20 frames, then resume — PARTIAL

The same render (run `2026-12-20T19-37-41-948Z`), the runner killed with SIGKILL once 20 frames existed (exit 137), then
`fae resume testbed-hybrid-control` (run `2026-12-20T19-48-41-852Z`, 14.3 min).

- **Orphan:** the Blender process was re-parented to pid 1 and lived **7–10 s** after the runner died; it wrote one
  frame the runner never recorded (f0020) and then ended by itself.
- The killed run's lock was left with the dead pid; `fae status` reported it interrupted; the resume took the lock
  over, recorded the run as interrupted, **discarded the orphan's frame** ("reused 20, toRender 70, discarded 1") and
  rendered 70 (10.05 s per frame, build 135.5 s).
- **S03.mp4 byte-identical to the produce's again** (`c66df1d0…`); 90 of 90 pictures equal.
- PARTIAL because a Blender process outlived its runner (a pid guard is handed over, not built here); no wrong frame
  reached a film. The render report says `framesDiscarded 0` while the adapter logged `discarded 1` (handover).

## 7. R2v: the same films with `FAE_CHARACTER_DETAIL=validation` (scenario B, cache reuse, gate G-B3)

- **Cache reuse.** `FAE_CHARACTER_DETAIL=validation npm run fae -- produce testbed-production-film --quality draft`
  (run `2026-12-20T21-09-13-838Z`, 2.5 min, load 3.98 → 9.41) and `FAE_CHARACTER_DETAIL=validation FAE_CYCLES=1 npm
  run fae -- produce testbed-hybrid-control --quality draft --audio none` (run `2026-12-20T21-12-55-176Z`, 1.25 min,
  load 6.50 → 7.28): **every shot reused from the cache** ("shot up to date (cached, verified)", 0 frames rendered),
  with the same sha256 as R1 draft (S01 `08c40f25…`, S02 `27f484d9…`, S03 `b84f5da5…`, S04 `2bb7ee10…`, S05
  `7bd90b84…`) and as R2 (S01 `35f925ce…`, S02 `35515cc1…`, S03 `c66df1d0…`); both films byte-identical
  (`aba79b5a…`, `28a0198a…`). The setting is in no shot key. QC warn with `character-detail-plan` pass (film: 30
  checks, 27 pass; hybrid: 32 checks, 20 pass), 0 fail. Each cached re-run registers a new catalogue version of
  byte-identical bytes (v0005; v0002).
- **The plan** (`characters.json` `.detail`, character-detail 0.3.0 in validation mode, not handed to a renderer):
  under the sealed suit and helmet the face, eyes, scalp and hair of every cast member are contained and enclosed,
  level off, no simulation; the one unmet need is the visible suit's cloth ("no cloth simulation"). For visible hair
  (a static plan of a character without headgear, drawn by Three.js) the unmet need is the hair simulation (Three.js
  draws a static mesh).
- **G-B3** (the plan against what the runtime reports; in-frame flags compared where |NDC| ≤ 0.9 or ≥ 1.1, projected
  height within ± 10 %):

| Film | Basis | Agree | Height ratio (worst) | Head offset |
|---|---|---|---|---|
| `testbed-production-film`, 9 plans | Three.js sampled runtime | 9 of 9 | 0.999999–1.000002 | 0 |
| `testbed-hybrid-control` S01, 2 plans | Three.js sampled runtime | 2 of 2 (S01 security: 3 flags ambiguous, not compared) | 1.000001 | 0 |
| `testbed-hybrid-control` S02 researcher | Cycles scene contract | yes | 0.99205 | 0.00838 |
| `testbed-hybrid-control` S03 operator | Cycles scene contract | yes | 1.043433 | 0.062952 |
| `testbed-hybrid-control` S03 security | Cycles scene contract | yes | 1.016998 | 0.045122 |

  The Three.js basis is fitted to the same framing samples it is checked against, so its height ratio (about 1.000)
  and head offset (0) agree by construction; only its chest and feet flags and the Cycles scene-contract basis are
  independent checks. The Cycles figures equal those X13 recorded.

## 8. R2g: `testbed-generated-body`, two generated bodies, three Cycles shots (scenario E)

Command: `FAE_CYCLES=1 npm run fae -- produce testbed-generated-body --quality draft --audio none`, three times.

1. Run `2026-12-20T21-15-34-709Z` (4.3 min, load 5.69 → 8.40): **failed**. Both bodies were generated (operator
   `df0cd86a9326875a` in 23.65 s, security `87785c9833a2f20c` in 21.76 s), then every Cycles shot stopped at frame 0
   with `TypeError: 'str' object cannot be interpreted as an integer`. Cause: in
   `src/engines/cycles/blender/render_contract.py` the loops that log the set export notes reused the name of the
   shot's frame count, so on a set with export notes (the lab interior) the frame loop received a string. Fixed in
   `f903f9d` with `tests/cycles-contract-scope.test.ts` (fails on the old adapter: "main(): 'n' is bound again").
2. Run `2026-12-20T21-38-00-519Z` at `f903f9d` (33.1 min, load 2.23 → 4.87): every frame rendered, then **QC fail** on
   `cycles-identity`: the check compared the identities Cycles built with the library characters' hashes, while a cast
   member with a generated body is drawn as a different definition with its own hash. The build was right, the check
   wrong (X17's open item F3). Fixed in `37c6aac` with a case in `tests/cycles.test.ts` ("backend QC checks"; fails on
   the old check).
3. Run `2026-12-20T22-36-41-522Z` at `37c6aac` (0.6 min, load 3.63 → 4.37): every shot reused from run 2, **succeeded**,
   QC warn, 30 checks, 19 pass (`cycles-identity` "3 shot(s), identity hashes match"; `continuity` one hash per cast
   member; `character-contract` three ready, no substitution), 11 warn (audio checks of a silent film, `downgrades`,
   `story` 82/100, `cycles-adapter`), 0 fail. Catalogue v0002 superseded the `qc-failed` v0001.

| Shot | Cast | ms per frame | Blender build s | Blender mean frame s | Shot sha256 |
|---|---|---|---|---|---|
| S01 | researcher, library body | 9298 | 21.3 | 8.89 | `221309261faf82b1e64236a8d901852a2e0b0f22a5b49ae05f028eb758ec9c70` |
| S02 | operator, generated athletic | 11525 | 48.9 | 10.65 | `f072db6a467c4648eb1b245e01f5f007a3bbb0a82f3093c83a480a9dac0cc342` |
| S03 | security, generated heavy | 11493 | 89.6 | 9.95 | `732181ab8dc819defbcd8c82fbd23308d07a6f20a8bbc000ea3bdefb7bafc111` |

Film `68daf3f13a106908a6d76ae89e287031f254bdfefa85855b23c931cdb3391c78` (6.000 s, silent). Rest-pose measurements of
the built rigs: researcher (library) 1.66 m, shoulder half-width 0.161 m, reach 0.627 m; operator generated 1.79 m,
0.227 m, 0.749 m against the library operator's 0.210 m and 0.736 m (+8 % shoulders, +1.8 % reach); security
generated 1.84 m, 0.222 m, 0.751 m against 0.216 m and 0.756 m. Drawn identity hashes: operator `13965862acf4c922`,
security `67bb19d60bad06e2`. In this run only the operator's body fails C10 against its reference (reported, not
refused). At the commit of this run a generated body's identity hash depended on the output directory; it no longer does
(W24 in [../architecture/CROSS_STAGE_WEAKNESSES.md](../architecture/CROSS_STAGE_WEAKNESSES.md)), so both hashes above
belong to this record only.

## 9. R4: motion reference, seated still, tablet grip (scenarios B, D)

1. **Motion reference** (`npm run motion -- sheet reference --mode validation`, 1.8 min, load 2.64 → 5.24): writes to
   `$FAE_OUTPUT_DIR/_motion/cup-reference/`. Track 446 frames, hash `c55e1ecc199944e7534d35c6`, equal to the value
   that [../motion/README.md](../motion/README.md) recorded then, for motion engine 0.3.0
   (deterministic); verdict ok, motion QC 0 findings. Foot slide
   1.8445 mm per frame (warn 2), foot drift 7.76 mm (warn 10), foot penetration 3.47 mm (warn 5), contact gap
   4.01 mm (tolerance 5), attachment deviation 0. **Validation only**: the motion engine is off in production. These are
   the values of motion engine 0.3.0, which this run had. Engine 0.4.0 changed the walk: the same scenario
   (`npm run motion -- scenario reference --mode validation`) has 467 frames, hash `62076826176b39bd38a0dad9`, verdict ok,
   0 findings, foot slide 0.0078 mm per frame, foot drift 0.042 mm, foot penetration 1.92 mm, contact gap 4.01 mm and
   attachment deviation 0; the Blender sheet was not rendered again.
2. **Seated still** (`stills testbed-seated-posture S01:1 --quality preview`, 0.15 min, 4261 ms, SwiftShader): the
   validator gives no seat warning for the committed staging; a probe copy with the sit target at 0.72 m was warned
   "sit target height 0.72 m, but the stool "stool" seat is at 0.65 m — use 0.65", so the check is live.
3. **Tablet grip** (`npx tsx src/cli/lookdev-cycles.ts testbed-tablet-grip preview S01:1 S03:1`, 7.1 min, load
   3.71 → 7.98): Cycles S01 85.43 s per frame (build 51.5 s), S03 70.17 s (build 45.6 s). The grip contract in Cycles
   (index 0, middle 5.0, ring 7.6, little 0.5 mm, flex 30°) equals the table in [../TABLET_GRIP.md](../TABLET_GRIP.md)
   for the legacy S01 and the explicit carry of S03; the legacy split (Three.js reads, Cycles carries) is the
   documented one. The carry's orientation differed between the
   renderers (§10, V005); fixed on 2026-12-22: the Cycles board hangs plumb.
4. **Production interactions are kinematic**: IK to a target and a grip contract (`tablet-grip:read@1.0.0`,
   `kinematic:press`, `kinematic:operate` in `characters.json`), a sit posture checked by the validator. Nothing here
   is a physical simulation; the motion engine and garment physics are validation-only and off in production.

## 10. R3: `testbed-lighting-matrix`, four rigs in both renderers (scenario F, lighting alone)

- `npx tsx src/cli/lookref.ts testbed-lighting-matrix preview S01 S02 S03 S04 --no-legacy --no-history`: run
  `20261220-225330`, 10.25 min, load 4.58 → 8.54, middle frame 20. Cycles frame times S01 88.06 s, S02 58.55 s,
  S03 100.61 s, S04 60.4 s; Three.js 22.7–39.3 s per still (SwiftShader).
- **Identical characters across the four rigs:** the object-ID character matte is byte-identical in all four shots
  (sha256 `a625c9b846b8b67d9d0141d5738570325f64a9d1d7b57626bd6786bde89239c9`); Cycles built the researcher as
  `7fa5cfbfb26981a9` in every shot. The reflective matte of S02 differs from the other three by 2 of 518,400 pixels,
  caused by the per-shot set seeds (known X12 F1). The four Cycles scene contracts differ in exactly six paths: the set
  hash, the lighting reference, the ambient probe and lights of the samples, the seed and the shot id. Everything
  else, characters, poses, camera and the rest of the look, is identical.
- **Continuity** (`npx tsx src/cli/continuity.ts testbed-lighting-matrix --resolve`, 0.3 min): pass, three changes, all
  `lighting.rig`; identity four compared, 0 violations; the researcher 0 m and 0° at all three cuts.
- **Region metrics** (Cycles over Three.js, with the look): figure luminance S01 0.82, S02 0.87, S03 0.87, **S04
  0.49**; S04 figure ΔE 16.49, red in Three.js (Lab a* +10.2) and neutral in Cycles (a* −1.41).
- **The emergency key alone** (`… preview S04 --no-legacy --no-history --lights=S04 --groups=key`, run
  `20261220-230812`, 1.4 min): Cycles over Three.js frame 0.52, figure 0.36, set 0.57; 0 red-dominant figure pixels
  in Cycles against 24,294 of 46,189 in Three.js. Cause: the emergency rig places its key spot at y 4.169 m, above the
  lab's 3.6 m ceiling. In Cycles the ceiling blocks it completely; in Three.js the ceiling mesh casts no shadow map, so
  the key reaches the room. The 0.36 left in Cycles is the light of the emissive ceiling panels, not the key. The same
  rig over a 3.2 m ceiling is a likely cause of the documented S05 emergency-key gap of the cinematic reference; that
  link is a hypothesis, not tested here.
- **Fixed on 2026-12-22** ([LIGHTING.md](../LIGHTING.md#rigs-and-rooms)). S04 uses `emergency@1.1.0`, whose key stands
  2.74 m high. The key alone (run `20261222-131801`; before, the same day, `20261222-144553`): figure 0.36 → 0.89,
  red-dominant figure pixels in Cycles 61 → 34,720 of 46,189; with the look the figure is 0.49 → 0.76, ΔE 16.5 → 5.2.
  The hypothesis about S05 holds: with the same rig its key alone goes from 0.31 to 0.98 on the figure
  ([REFERENCE_SCENES.md](../REFERENCE_SCENES.md#rigs-inside-the-rooms-s04-s05-s08-s11), with the pictures).

## 11. Fingerprints at the closing head against [RENDERERS.md](RENDERERS.md) §10.2

| Fingerprint | Recorded in §10.2 | At `e05a781` | At `37c6aac` | Comment |
|---|---|---|---|---|
| runtime bundle | `0949dcaa9ee0637c` | `aea9bf3649d1a0ef` | `aea9bf3649d1a0ef` | different. Cause: the bundler, not the source. A Dependabot update (vite 8.4.1 → 8.4.4, rolldown 1.3.4 → 1.5.0) reached the integration branch with the merge of `main`. Four builds settle it: the measured commit's source with the old dependencies gives `0949dcaa…`, with the new ones `aea9bf36…`; the integration head's source gives the same two values |
| runtime source | `d6b466db651deabe` | `7576a1340de7f4dc` | `e9eae13bcfb8cd2a` | recorded, not compared (it includes Python bytecode caches, §10.2) |
| Cycles adapter source (`cyclesSourceHash`) | `a033cd3796728c8d` | `83ed5e8e6913d032` | `7890af2b41cff3ef` | different. At `e05a781` only a docstring of `src/engines/cycles/blender/builder.py` had changed (the syntax trees without docstrings are equal); `f903f9d` (§8) then changed `render_contract.py` |
| Cycles asset pins | `9121b649cfd1be7c` | `9121b649cfd1be7c` | `9121b649cfd1be7c` | equal |

By the rule of §10.2 the runtime bundle and the adapter source differ, so the measurements M1–M5 of RENDERERS.md have
to run again at this head; X19 did not run them. X20 ran them at a92e2de, which contains f903f9d (RENDERERS.md §10.1
and §10.2: suite run `20261221-035706`, exit code 0, every property with its earlier status, all ten parity gaps
*known*, the reference check 12 of 12 *matches*, no figure moved beyond the build noise); the *Value* column of §10.2
now holds the fingerprints above. Every cached Cycles shot renders again on its next produce (the adapter hash is in
the Cycles cache key). The shot keys of the thirteen committed specifications are unchanged: the
key gate (13 specifications, 608 shot keys, 416 lines) gives sha256
`bd4f9b11cbc3b35178a6b51f7e4b8eb44f15c9c03d1b72527efc2032d919c52d` at `e05a781`, `f903f9d` and `37c6aac`, and at
`a92e2de` (X20).

## 12. What the six sheets show (agent inspection)

Registered in [evidence/part6-visual-evidence.json](evidence/part6-visual-evidence.json) with the findings and verdicts
below; the register also holds the sheets of X10 (V007) and X14 (V008–V013), opened again for it, and the sheet of
the light rigs moved inside the rooms on 2026-12-22 (V014). X4 committed no sheet.

- **V001** [scenarios/r1-high-contact-cuts-dissolve.jpg](scenarios/r1-high-contact-cuts-dissolve.jpg) (contact sheet,
  R1 high): the five shots; the cuts S01→S02 and S03→S04 hold place, positions and costume; at S02→S03 the positions
  hold but the operator jumps from leaning at the console with both hands to standing upright with his arms at his
  sides. The dissolve S04→S05 fades evenly over film frames 246–260 with its caption. `needs-owner-review`.
- **V002** [scenarios/r1-high-walk-press-closeup.jpg](scenarios/r1-high-walk-press-closeup.jpg) (sequence frames, R1
  high): the S02 walk starts, strides and stops with the feet together, the tablet in the left hand beside the leg; the S03 fingertip rests on
  the keyboard's front edge f32–f40; the S04 close-up is sharp on the helmet with the background blurred, and the free
  hand pinches empty air at the visor's chin with one long extended digit. `needs-owner-review`.
- **V003** [scenarios/r0-high-s01-s02-f0-27-53.jpg](scenarios/r0-high-s01-s02-f0-27-53.jpg) (shot preview, R0 high):
  the walk and the rim-lit officer read as staged; the S01 crop shows jagged trouser patches above the boots and wisps
  at the knee and elbow rings: suit and body pass through each other. `defect`.
- **V004** [scenarios/r2-hybrid-cycles-press-walk.jpg](scenarios/r2-hybrid-cycles-press-walk.jpg) (sequence frames,
  R2 Cycles): security points, the operator leans to the console, each present once; the press itself is hidden by the
  foreground monitor in every frame. The S02 researcher walks toward the camera with the tablet glowing at the hand.
  `needs-owner-review`.
- **V005** [scenarios/r2g-r4-character-closeups.jpg](scenarios/r2g-r4-character-closeups.jpg) (character close-ups, R4
  and R2g): the Cycles carry tablet hangs about 25° from vertical, pinched at a corner, against vertical in both
  Three.js panels; hips on the stool; the three bodies of R2g visibly differ (generated athletic operator broad and
  V-shaped, generated heavy officer tallest and boxy). `defect`; fixed on 2026-12-22
  ([../TABLET_GRIP.md](../TABLET_GRIP.md), Part VI).
- **V006** [scenarios/r3-lighting-matrix-f20.jpg](scenarios/r3-lighting-matrix-f20.jpg) (lighting comparison, R3):
  laboratory, low-key and backlight-rim agree between the renderers; under the emergency rig the figure is red in
  Three.js and grey in Cycles, and the key alone lights nothing red in Cycles. `defect`; fixed on 2026-12-22 (§10,
  V014).

## 13. Limits that apply here (PLAN §4.3)

- **No GPU, 4 shared threads.** A final-tier Cycles film would take days; Cycles was run as a whole film at draft (R2,
  R2g) and as preview stills (R3, R4). Every time above is a shared-machine number.
- **Three.js runs on SwiftShader**, so every Three.js time is a SwiftShader time.
- **Pixels cannot decide** intersections, contact with a particular key, or wrong materials: the runtime's contact
  metric (Cycles only), the identity hashes and the agent's inspection stand in, and every image a person must judge is
  registered for owner review.
- **Human visual acceptance** is not given by anything here.
- **`output/` does not survive the container:** the films, frames and reports named relative to `$FAE_OUTPUT_DIR` are
  gone with it; their hashes are recorded above and every one is reproducible by its command. The kept PNG frames of
  R0 and R1 at high were deleted after their hashes were written.
- **A Graphify review** needs a pushed pull request; this package has none yet.

## 14. What scenarios A–F do not prove

- **Retrieval by a user.** No film here was delivered to a person, opened and played by them. That is scenario H
  ([SCENARIO_H.md](SCENARIO_H.md)), with a final-tier film; R0 is its rehearsal at preview and high.
- **A final-tier film** of any testbed, or any film of an ARCHIVE project.
- **Physical interaction.** Every interaction is kinematic; the cup scenario is validation-only.
- **Recorded narration.** The only narrated film uses Kokoro, a synthetic voice.
- **Cycles at the production profile** over a whole shot, or any GPU timing.
- **The owner's visual acceptance** of any image.
- **The H1 defect and the other upstream engine items** of [CHARACTER_CARRYOVER.md](CHARACTER_CARRYOVER.md): they were
  not re-measured here, and no production loads those engines.

## 15. Handovers

The first seven rows are X19's open items O1 to O7, in that order. The X19 follow-up fixes them, each with a regression
test that fails on the code before it (CHANGELOG, "X19 follow-up fixes"): O1 `dee8083`, O2 `be06736`, O3 `1d27630`,
O4 `cf16d83`, O5 `12cf7e3` (a cached re-run's new version of identical bytes is the catalogue's design, ADR-040), O6
`5f6d762`, O7 `9ad531d`. What O1 leaves open is in [KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md), "Blender
processes". The rows from V001 on are open, except the last one, which X20 closed (RENDERERS.md §10.2).

| Item | Owner | Reproduce |
|---|---|---|
| An orphaned Blender outlives a killed runner by 7–10 s and writes one unrecorded frame (the next resume discards it) | Cycles adapter: `src/engines/cycles/blender.ts` (`runBlender`) or a parent watch in `render_contract.py` | §6.2 |
| The run journal stays "running" after `fae cancel` | run lifecycle (`src/pipeline/run-signals.ts`, render journal) | §6.1 |
| The render report says `framesDiscarded 0` when the adapter discarded a frame; the progress line's `overall` leaves out reused frames | render stage | §6.2 |
| Absolute local film path in a delivery package's `qc-report.json` and `qc-report.md` | QC report and delivery (`src/pipeline/stages/qc.ts`, `src/engines/qc/report.ts`, `src/pipeline/deliver.ts`) | §4 |
| `catalogue verify` resolves versions against the current output directory, not their recorded output root; cached re-runs register versions of identical bytes | catalogue | §5, §7 |
| A failed Blender attempt's log line and failed-frame record keep the first 500 characters and lose the exception line | render stage (`src/pipeline/stages/render.ts`, `src/lib/media/frames.ts`) | §8 run 1 |
| "generating body … because: forced" for a body that did not exist yet | character pipeline (`src/pipeline/generated-bodies.ts`) | §8 run 1 |
| The operator's action jumps across the S02→S03 cut; no check compares pose or action across a cut | owner (staging) and continuity | V001 |
| The S04 free hand pinches empty air with one long digit | owner; character runtime | V002 |
| Suit and body pass through each other on the S01 walk at high | owner; character runtime | V003 |
| The Cycles press in `testbed-hybrid-control` S03 is hidden by the foreground monitor | owner (staging; the spec was kept so that X14's M1 still holds) | V004 |
| The Cycles carry hangs the tablet about 25° off vertical | Cycles adapter (fixed: the carry follows the contract, wrist and board, `244bc26` and `1318f61`) | V005, §9 |
| The emergency key sits above the ceiling; Cycles blocks it, Three.js does not (fixed: `emergency@1.1.0`) | look rigs and renderer parity (`src/core/look/lighting.ts`) | §10 |
| M1–M5 of RENDERERS.md must run again for the new bundle and adapter hashes (done: X20 ran them at a92e2de, suite run `20261221-035706`) | renderer record | §11 |
