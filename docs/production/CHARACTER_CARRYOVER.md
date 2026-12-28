# Character carryover register (Stage III Part VI, global stage 4; X10)

What the Part V carryover list (brief §3.4, the twelve items of "Part V unresolved issues and carryover defects", plus
H2 and H3) looks like at the Part VI head, measured again on real data, and whether a production can reach any of it.
One section per item: reproduced or not, the numbers at head, the command, the classification, whether a production
can reach it and through which flag, and the gate that would open it. C10 belongs to package X4 (its register is
BLENDER_VALIDATION.md in this folder, from X4's branch); this register only points at it.

Part V's own register is [character-detail/CARRYOVER.md](../character-detail/CARRYOVER.md); this one does not repeat its
history, only what was measured again.

## How it was measured

- **Code.** Every run below is on the X10 branch, which is `part6-xbase` at `204d120` plus tests, this register, one CLI
  (`src/cli/character-sequence.ts`) and one Blender probe under `tests/blender/` (the logs name `24e535a`; the probe's
  second run carried its own fix, committed after it; row 13's table is the third run, at `b7362b8`, with probe 1.1.0
  from the review of X10). No engine code, default, threshold or pinned digest changed, so the numbers hold at the X10
  head. Run on 2026-12-18.
- **Machine.** One shared container, 4 vCPU, other agents running. Every run longer than about a minute went through
  the shared heavy-lane lock (one heavy job at a time on the machine); the load average at start and end is given with
  every timing. Times are indicative only.
- **Inputs.** The e2e artefacts (`_deformation/<id>/rig`, `_physics/dressed`, `_detail/head`) exist only in the main
  checkout's `output/`. They were copied into the scratch output (`output/_scratch/x10/out`, untracked) with their
  modification times and sha256, and then regenerated with head's own CLIs into a second scratch output and compared
  (section "Inputs regenerated at head"). The dressed blends were read in place (read-only; the head and dressed exports
  and `detail views` open them, nothing saves them).
- **Scratch scripts.** The hair rest matrix (`x10-hair-rest.mts`, and `x10-hair-pop.mts` for the per-frame detail), the
  elMin exposure on the e2e exports (`x10-elmin-e2e.mts`), the hood steps (`x10-hood-steps.mts`), the hood render
  plan (`x10-hood-plan.mjs`) and the belt bevel check (`belt-bevel-demo.py`, Blender) were session scripts over the engines' public API, built the way the `detail` CLI and the
  tests build their inputs (not committed: they measure, they are not tests). What they found that must
  not regress is pinned in committed tests where the data is committed (the scalp fixture); measurements on the
  uncommitted e2e exports are recorded here.
- **Pre-registered rules** (the Part VI plan, package X10, written before the runs):
  - *elMin:* if no groom or dynamics point of the e2e sequences lies within one grid cell of `elMin`, record "not
    reached on the validated sequences", pin it, change nothing; otherwise record it open with the count and the
    largest displacement and propose the fix as a separate change.
  - *Probe:* PASS means (a) in order = (b) in a seeded random order = (c) in order after a scene reset, bit for bit, and
    no adjacent-frame vertex step above the largest bone step of that frame by more than the factor measured on a rigid
    part (the helmet); a failure is reported with frame and vertex, never smoothed.
  - *H1 default stack:* a FAIL stays FAIL; "addressed" means isolated and proven not routed into a production, not
    fixed.
  - *Hair at rest* (stated before the matrix ran, the round T bound of the committed tests): at rest means no guide
    point moves more than 0.01 mm in any frame from frame 1 on.
- **Classes** are those of CLAUDE.md "Graphify findings": `FIXED_LATER`, `STILL_OPEN`, `FALSE_POSITIVE`, `DUPLICATE`,
  `SUPERSEDED_BY_REFACTOR`, `NEEDS_REPRODUCTION`; "not reached" is said in words where the pre-registered rule asks
  for it.

## Summary

One line per item; the sections below carry the numbers, commands and timings. "Production reach" is whether a
production (the stages under `src/pipeline/stages/` and the two renderers) can run the code in question today.

| # | item | reproduced at head | class | production reach (flag) | gate |
| --- | --- | --- | --- | --- | --- |
| 1 | H1, default corrective stack | yes, bit for bit (4 probed steps FAIL; S4n1 PASS; full e2e-01 track identical); engine 0.7.0: PASS on the three tracks of its rule ([deformation/TEMPORAL.md](../deformation/TEMPORAL.md) §12) | fixed in deformation engine 0.7.0 (on the three tracks of its rule), isolated | none (`PRODUCTION_STAGES_USE_DEFORMATION`) | deformation |
| 1a | H2 / H3 | yes (same jumps and worst steps; temporal 12 of 12 repeatable, equal to the reference); engine 0.7.0: nothing is solved between frames of a track, so the micrometre jumps cannot occur there | H2 PARTIAL as Part V; H3 PASS | none (same flag) | deformation |
| 2 | C5 garment intersection | yes, bit for bit (90 of 91; e2e-02 `sit` 2.07 → 2.42 %) | fixed in the garment engine (fit 1.1.0): no check fails on the exported or the corrected body | none (`PRODUCTION_STAGES_USE_GARMENT_PHYSICS`) | garment |
| 3 | C10 Blender validation | not measured here (package X4) | see X4 | see X4 | see X4 |
| 4 | braid and afro not at rest | yes at the time (braid at 400 guides in the hood 77.4 / 968.3 / 30.6 µm a frame; afro in the e2e-01 hood 3.06 and 3.66 mm, in the helmet 4.02 mm); since hair dynamics 1.8.0 every case of the matrix moves 0 | `FIXED_LATER` (hair dynamics 1.8.0, `c00a1ce`, `f713b67`, `fd4d27c`, `96acf54`) | none (`PRODUCTION_STAGES_USE_CHARACTER_DETAIL`) | character detail (renderer integration, owner approval) |
| 5 | hood is a container | yes: a container, not a garment; its release step (52.7 / 36.2 mm in one frame) is gone since hair dynamics 1.8.0 (at most 0.6 / 4.1 mm a frame going down, 0.9 / 11.1 mm going up), and its hem stays on the body when the head turns; under a nod hair near that hem slides (at most 2.0 mm a frame under ±1°) | `STILL_OPEN`, by design | none (no production draws hair under a hood) | character detail + a hood garment |
| 6 | human visual acceptance | no person has accepted; the agent's own look found reasons not to | `STILL_OPEN` | none | owner |
| 7 | elMin jump | yes at the time (158.0 / 173.1 / 138.2 mm on the heads, 225.5 mm on the torso); 0 since; 1 568 249 point-frames near it, none moved by it | `FIXED_LATER` (collision 1.6.0, `d0cb265`) | none (`PRODUCTION_STAGES_USE_CHARACTER_DETAIL`) | character detail |
| 8 | glTF reader TypeError | no (15 malformed documents, 0 throws) | `FIXED_LATER` (`158c598`, `bb4c3a3`) | CLI asset check only | none |
| 9 | `hair-surfaces.test.ts:191` edge | yes (braid: 149 points in the strip decide the bound) | test fixed in `44312b6` | none | none |
| 10 | shared objects in `items[].covers` | no | `FIXED_LATER` (`158c598`) | none (`PRODUCTION_RENDERERS_DRAW_APPEARANCE`) | none |
| 11 | torso-collider groom | yes, exactly; pinned in `44312b6` | intended effect, not a defect | none | character detail |
| 12 | container boundary | understood; three mutations caught by 4 / 1 / 2 tests | no defect | none | character detail |
| 13 | what a Cycles shot draws of its characters, frame by frame (new) | measured on the testbed's S02 and S03 (probe 1.1.0: what a render draws, at the render's subdivision levels): every frame the same in order, in random order and after a rebuild; `Belt` changes its vertex count (864 ↔ 872, frames 21–25); the operator leans 23–27 cm in one frame and his hand jumps 12 cm in one frame; S02 sole and knee-guard steps and the S03 pouch over the rule; since 2026-12-22 (probe 2.0.0) one vertex count, no jump, and both shots PASS | S02 FAIL, S03 operator FAIL, security PASS then; now all PASS: `Belt`, the lean and the hand jump `FIXED_LATER` (`b990a8a`, `78f5a07`), sole and knee guard `FALSE_POSITIVE` of the rule (§13) | only with the Cycles backend on (`config/render.json` `backends.cycles.enabled`, off; `FAE_CYCLES=1`) | none (the backend flag) |


## 1. H1: temporal deformation instability of the default corrective stack

- **Part V state.** FAIL for the default stack (`tension-relax@2.0.0,skin-contact@2.0.0`) on the motion engine's
  reference tracks; the opt-in `tension-relax@3.0.0,skin-contact@4.1.0` (S4n1) passes H1 and is less effective (C10
  mirror 379 of 384); no committed stack passes H1 and is as effective as the default
  ([deformation/TEMPORAL.md](../deformation/TEMPORAL.md) §10.12).
- **Reproduced at head.** Yes, bit for bit at the four probed steps (same track hashes `a4e2f2baed7799ea0ebc4aac`,
  `7b1f54e3ec46a43ba0190e73`, `d951b13408bc6d229e4d0ca7`; every verdict field equal to
  `docs/deformation/benchmarks/motion-track-h1.json`):

  | step | default stack | S4n1 (opt-in) |
  | --- | --- | --- |
  | e2e-01 f409 | FAIL (share 0.7858, sub-step ratio 6.0334, gain 20.05, local 34.85; continuous) | PASS (share 0.1133, ratio 0.0679, gain 0.0669) |
  | e2e-01 f26 | FAIL (jump: bisect ends on a 2.8 µm step; gain 1.444, local 12.2) | PASS (share 0.0778, ratio 0.1903, gain 0.1662) |
  | e2e-02 f28 | FAIL (sub-step ratio 1.4258, gain 7.41, local 108.6; continuous) | PASS (share 0.1607, ratio 0.7024, gain 0.2792) |
  | e2e-03 f25 | FAIL (jump: 6.4 µm; gain 1.968, local 19.9) | PASS (share 0.0876, ratio 0.404, gain 0.3724) |

  The whole e2e-01 track with the default stack (446 frames, track `a4e2f2baed7799ea0ebc4aac`) equals the committed v2
  track (`motion-track-h1.json`, `stacks.v2`) in its summary, regions, output pairs frame by frame and worst steps:
  correction change per frame median 0.124 mm, p90 2.528, p99 8.362, max 12.954 mm (frame 27, vertex 4524; then f26
  10.816 mm, f409 9.272 mm, f419 9.06 mm); 110 / 56 / 18 steps above 1 / 2 / 5 mm; largest correction 17.25 mm; head
  region 0 mm on every frame; output contact pairs 130.01 per frame on average (3.33 outside the hands).
- **Command.** `npm run deformation -- h1 e2e-01-standard:409 e2e-01-standard:26 e2e-02-tall-heavy:28
  e2e-03-senior-petite:25 [--correctives tension-relax@3.0.0,skin-contact@4.1.0]`; `npm run deformation -- track
  e2e-01-standard --output-pairs --write <file>`. Timings: default H1 149 s (load 4.45 → 1.60), S4n1 178 s (load 2.26 →
  1.35); track 213 s, 417.5 ms a frame (load 1.39 → 1.86; Part V's 1178.5 ms a frame was at load 7–20).
- **Part VI close-out (engine 0.7.0).** H1 passes for the default on the three tracks of its rule. On a track the
  correction changes from frame to frame by at most 0.8 of the largest motion of the skin near the vertex and at most
  8 mm: 12.96, 25.85 and 17.48 mm become 8.00 mm, with no more contact pairs, depth or folds, by the rule committed
  before the runs ([deformation/TEMPORAL.md](../deformation/TEMPORAL.md) §12,
  [ADR-052](../deformation/adr/ADR-052-correction-within-a-budget-of-the-motion.md)). The numbers above are those of
  the stacks of their time. All of them, and the three tracks, are of the motion engine up to 0.3.0; engine 0.4.0
  makes other tracks, on which H1 is not measured yet.
- **Classification.** `STILL_OPEN` when X10 measured it (FAIL stays FAIL, pre-registered rule); `FIXED_LATER` in
  engine 0.7.0, on the three tracks of its rule. "Addressed" in the brief's sense only as *isolated*: the deformation
  engine is not loaded by any production (`PRODUCTION_STAGES_USE_DEFORMATION = false`; the import-boundary tests in
  § "Gates"), and row 13 measures what a Cycles shot draws instead (Blender armature skinning, no corrective): there H1
  does not apply because no corrective runs.
- **Production reach.** None.
- **Gate.** The deformation gate (§ "Gates"): a stack that passes H1 on the tracks *and* is as effective as the
  default, C10 72 of 72, then the owner's approval and a stage that consumes it (the default was changed in engines
  0.6.0 and 0.7.0 as engineering work of the close-out, on the owner's instruction of 2026-12-22 that no item stays
  open; H1, on the three tracks of its rule, and C10 hold on it).

## 1a. H2 (explained jumps) and H3 (determinism)

- **Part V state.** H2 PARTIAL (the worst steps of the three tracks explained by vertex, corrective and mechanism,
  including a 1.5–7.7 µm `tension-relax` 2.0.0 jump); H3 PASS on one machine.
- **Reproduced at head.** H2: the H1 runs above end their bisection on the same two `tension-relax` jumps (e2e-01 f26
  2.8 µm, e2e-03 f25 6.4 µm), inside Part V's range; the track's worst steps are the same frames, vertices and sizes as Part V's (f27 12.954 mm at vertex 4524, f26 10.816 mm, f409 9.272 mm, f419 9.06 mm), so Part V's explanations of them still apply. H3: `npm run deformation -- temporal
  e2e-01-standard e2e-02-tall-heavy e2e-03-senior-petite --frames 24 --seed 1` gives 12 of 12 sequences repeatable
  and equals `docs/deformation/benchmarks/temporal-part4.json` (the default stack's reference) in every number,
  step by step (0 differences; e2e-01 `bind→sit` worst correction change 2.871 mm a frame, e2e-03 `bind→sit` 9.950 mm,
  change/motion 0.442); 150 s, load 1.79 → 2.55. The H1 runs repeat the committed verdicts bit for bit, and every hair
  sequence of row 4 replays, reverses and jumps to random frames with 0 mismatching frames.
- **Classification.** H2 as Part V (explained, PARTIAL: only the measured worst steps); H3 PASS on this machine.
  Neither is a production claim: both describe the validation-only deformation and hair engines. Engine 0.7.0 keeps
  `tension-relax` 2.0.0; poses solved one by one still have these jumps (at most 7.7 µm), a track made with the default
  has none, because nothing is solved between its frames.
- **Production reach.** None (same flags as row 1).
- **Gate.** The deformation gate.

## 2. C5: garment intersection regression

- **Part V state.** FAIL, pre-existing: the Part II gate on the dressed exports keeps one failing check, e2e-02 `sit`
  inner layer through the outer one, 2.07 % before the correctives and 2.42 % with the default stack (threshold 2 %);
  garment engine not modified ([deformation/PART2_INTEGRATION.md](../deformation/PART2_INTEGRATION.md)).
- **Reproduced at head.** Yes, bit for bit. `npm run deformation -- part2` on the five dressed exports (e2e-01,
  e2e-01-field, e2e-01-helmet, e2e-02, e2e-03; 35 poses, 91 C5 checks):

  | stack | C5 | failing checks | G07 / G13 failing poses | QC checks no longer passing |
  | --- | --- | --- | --- | --- |
  | default (`tension-relax@2.0.0,skin-contact@2.0.0`) | 90 of 91 | e2e-02 `sit` `female_sportsuit01.under.male_worksuit01`: 2.07 % → **2.42 %** | 0 / 0 | 0 |
  | `--correctives none` | 89 of 91 | the same check at 2.07 %, and e2e-03 `reach` `female_casualsuit01` poke-through 2.25 % | 0 / 0 | 0 |

  The default run equals `docs/deformation/benchmarks/part2-gate-part4.json` (the default stack's reference) in every
  pose, check and QC verdict (0 differences); with no corrective every pose keeps the registry's fingerprint (35 of 35).
  Times 40 s (load 6.54 → 6.55) and 22 s (5.15 → 5.25). *Since skinning 2.0.0* the default stack is at 89 of 91: e2e-02
  `sit` 2.31 %, and e2e-03 `reach` fails at 2.25 %, as without correctives
  ([PART2_INTEGRATION.md](../deformation/PART2_INTEGRATION.md), "Skinning 2.0.0").
- **Since garment fit 1.1.0** (Stage III Part VI close-out, physics engine 0.3.0) no check fails: 0 of 91 on the
  exported body, and 0 of 91 on the body corrected with the default stack of deformation engine 0.7.0 (at most 1.38 %;
  e2e-02 `sit` 1.30 %, e2e-03 `reach` 0.56 %), with G07 and G13 passing in 35 of 35 poses. Record:
  `docs/deformation/benchmarks/part2-gate-part6-fit11.json`. The table above and the root cause below are the record
  of X10.
- **Root cause** (Part IV's, still true: the numbers are the same). The failing check is a layer-fit limit of the
  garment engine: the two-layer suit's fit leaves the inner layer crossing the outer one where the thigh folds against
  the trunk in `sit` (2.07 % with no corrective at all). `skin-contact` flattens the thigh and the belly where they meet
  (up to about 25 mm at the pelvis and the legs) and the suit, fitted per pose to the uncorrected skin, crosses over the
  moved skin: 2.07 → 2.42 %. The same corrective fixes the e2e-03 `reach` poke-through (2.25 → 1.69 %).
- **Not validated on animation.** The gate is per pose (7 poses per character); no garment check runs on an animated
  path. That part of the brief's request could not be measured with the tools committed then. Since physics engine
  0.3.0 the benchmarks g6 to g9 check every frame of four motions between reference poses
  ([physics/BENCHMARKS.md](../physics/BENCHMARKS.md)): no check fails.
- **Classification.** At X10 `STILL_OPEN` (pre-existing Part II failure, made worse by the default corrective); fixed in
  the garment engine since (fit 1.1.0, above).
- **Production reach.** None: no production dresses a generated body or runs the garment engine
  (`PRODUCTION_STAGES_USE_GARMENT_PHYSICS = false`, `src/engines/physics/garment/modes.ts`); productions draw the
  cinematic identity's costume (row 13).
- **Gate.** The garment gate (§ "Gates"): 91 of 91, reached with garment fit 1.1.0, with neither the corrective nor the
  threshold weakened. A consuming stage and the owner's approval are still needed.

## 3. C10: incomplete Blender validation

Package X4's item in the Part VI plan, not X10's. Its runs, numbers and classification are in X4's register
(BLENDER_VALIDATION.md in this folder, from X4's branch) and in `docs/deformation/benchmarks/c10.json`. Nothing about
C10 was measured or changed here.

## 4. Braid and afro do not reach their rest state

- **Part V state.** Round T's list of what does not settle with the hair dynamics 1.7.0 defaults: the braid in the
  body-aware hood (at 100 guides rolled or pitched; at 400 guides also level, 77 µm a frame, and pitched −10°,
  0.97 mm a frame), and on the CLI's e2e-01 hood on a still head the afro (3.658 mm a frame at frame 24) and the braid
  (0.031 mm). Whole sequences with reset and replay had not been checked for these cases.
- **Measured at head.** Braid and afro × {no item, helmet, hood} × {100, 400 guides}, 120 frames each, head still,
  on two sources: the e2e-01 head export as the `detail` CLI builds it (`hair-sequence`'s context: the helmet from the
  e2e-01-helmet export's shell, the body-aware hood from the head surface with its points, shoulders carried; the
  groom grown against what the dynamics collides with) and the committed scalp fixture as the tests build it (the
  fixture helmet, the hood from the cranium and scalp with the body; the groom grown against the neck), plus the
  fixture hood pitched −10°. Each case also ran three more times from a fresh `HairDynamics`: in order (replay), in
  reverse frame order, and 12 frames in a seeded random order, comparing every frame's positions digest with the first
  pass. The rule, stated before the matrix ran: at rest means no guide point moves more than 0.01 mm (10 µm) in any
  frame from frame 1.

  | case | pre-roll frames (converged; last step µm) | largest step from f1 / f10 / f60 (µm) | at frame | at rest | replay / reverse / random mismatches | s |
  | --- | --- | --- | --- | --- | --- | --- |
  | export-braid-none-100 | 19 (yes; 1) | 0.6 / 0 / 0 | 2 | yes | 0 / 0 / 0 | 3 |
  | export-braid-none-400 | 19 (yes; 1) | 0.6 / 0 / 0 | 2 | yes | 0 / 0 / 0 | 11 |
  | export-braid-helmet-100 | 19 (yes; 1) | 0.6 / 0 / 0 | 2 | yes | 0 / 0 / 0 | 3 |
  | export-braid-helmet-400 | 19 (yes; 1) | 0.6 / 0 / 0 | 2 | yes | 0 / 0 / 0 | 11 |
  | export-braid-hood-100 | 600 (no; 2) | 3.6 / 3.6 / 3.6 | 117 | yes (creeping, pre-roll not converged) | 0 / 0 / 0 | 42 |
  | export-braid-hood-400 | 600 (no; 1208.3) | 30.6 / 4.5 / 4.5 | 1 | **no** | 0 / 0 / 0 | 167 |
  | export-afro-none-100 | 7 (yes; 0.6) | 0.7 / 0 / 0 | 2 | yes | 0 / 0 / 0 | 3 |
  | export-afro-none-400 | 7 (yes; 0.6) | 0.7 / 0 / 0 | 2 | yes | 0 / 0 / 0 | 15 |
  | export-afro-helmet-100 | 600 (no; 15.4) | 4016.5 / 4016.5 / 4016.5 | 104 | **no** | 0 / 0 / 0 | 124 |
  | export-afro-helmet-400 | 600 (no; 94.1) | 2397.9 / 2397.9 / 2397.9 | 108 | **no** | 0 / 0 / 0 | 447 |
  | export-afro-hood-100 | 600 (no; 184.6) | 3062.2 / 3062.2 / 3062.2 | 65 | **no** | 0 / 0 / 0 | 512 |
  | fixture-braid-none-100 | 43 (yes; 0.9) | 0.6 / 0.1 / 0 | 1 | yes | 0 / 0 / 0 | 3 |
  | fixture-braid-none-400 | 43 (yes; 0.8) | 0.6 / 0.1 / 0 | 1 | yes | 0 / 0 / 0 | 11 |
  | fixture-braid-helmet-100 | 43 (yes; 0.9) | 0.6 / 0.1 / 0 | 1 | yes | 0 / 0 / 0 | 3 |
  | fixture-braid-helmet-400 | 43 (yes; 0.8) | 0.6 / 0.1 / 0 | 1 | yes | 0 / 0 / 0 | 12 |
  | fixture-braid-hood-100 | 43 (yes; 0.8) | 0.6 / 0.1 / 0 | 1 | yes | 0 / 0 / 0 | 7 |
  | fixture-braid-hood-400 | 600 (no; 188.2) | 77.4 / 0.4 / 0 | 2 | **no** | 0 / 0 / 0 | 58 |
  | fixture-braid-hood-100 pitch −10° | 45 (yes; 0.8) | 0.4 / 0.1 / 0 | 1 | yes | 0 / 0 / 0 | 8 |
  | fixture-braid-hood-400 pitch −10° | 600 (no; 962.9) | 968.3 / 966.1 / 966 | 4 | **no** | 0 / 0 / 0 | 72 |
  | fixture-afro-none-100 | 1 (yes; 0) | 0 / 0 / 0 | 8 | yes | 0 / 0 / 0 | 3 |
  | fixture-afro-none-400 | 1 (yes; 0) | 0 / 0 / 0 | 1 | yes | 0 / 0 / 0 | 15 |
  | fixture-afro-helmet-100 | 13 (yes; 0) | 0 / 0 / 0 | 1 | yes | 0 / 0 / 0 | 11 |
  | fixture-afro-helmet-400 | 12 (yes; 0.1) | 0 / 0 / 0 | 1 | yes | 0 / 0 / 0 | 46 |
  | fixture-afro-hood-100 | 8 (yes; 0.4) | 0 / 0 / 0 | 1 | yes | 0 / 0 / 0 | 45 |
  | fixture-afro-hood-400 | 15 (yes; 0.9) | 0 / 0 / 0 | 1 | yes | 0 / 0 / 0 | 169 |
  | fixture-afro-hood-100 pitch −10° | 10 (yes; 0.7) | 0 / 0 / 0 | 1 | yes | 0 / 0 / 0 | 41 |
  | fixture-afro-hood-400 pitch −10° | 15 (yes; 0) | 0 / 0 / 0 | 2 | yes | 0 / 0 / 0 | 162 |
  | export-afro-hood-400 | 600 (no; 141.2) | 3660 / 3660 / 2360 | 24 | **no** | not run (time) | 523 |

  (The 120-frame process was stopped at `export-afro-hood-400` after 27.7 minutes so the other heavy jobs could run;
  the remaining cases were queued again in pieces. The last one, `export-afro-hood-400`, ran without the three
  determinism passes, in the per-frame variant (`x10-hair-pop.mts`), which prints steps at 0.01 mm resolution and
  only frames over 0.1 mm: 523 s wall from 16:28 to 16:37 UTC (load 7.36 → 1.86), of which 95 s for the 120 frames.
  Its determinism is not measured: not finished in the time this package had for it.)
- **What does not rest.**
  - *Braid* in the hood at 400 guides, on both sources: fixture level 77.4 µm a frame at frame 2 (below 1 µm from
    frame 10), fixture pitched −10° 968.3 µm a frame for all 120 frames, e2e-01 export 30.6 µm at frame 1 and about
    4 µm a frame to the end. These are Part V's round T numbers (77 µm, 0.97 mm, 0.031 mm), reproduced. At 100 guides
    the braid rests everywhere, except that in the export hood it creeps 2–3.6 µm a frame for all 120 frames (inside
    the 10 µm rule; its pre-roll does not converge).
  - *Afro* on the e2e-01 export in the helmet and in the hood, at both densities. In the hood: Part V's case,
    reproduced (100 guides up to 3.06 mm a frame at frame 65; 400 guides up to 3.66 mm a frame at frame 24, the frame and size Part V measured, with 5946 of the 12 800
    guide points held by the hood, 28 of the 120 frames over 1 mm and the last step over 0.1 mm at frame 111). In the helmet, a case Part V did
    not list: 1383 of the 3200 guide points (100 guides) are held by the helmet, the steady drift is 7–20 µm a frame,
    and single frames jump: 4.02 mm at frame 104 (3 points over 1 mm, all strand tips, points 29–31 of 32, at about
    (91, 50, −35) mm in head space, the helmet's lower edge), 0.15–0.45 mm on frames 81–87 (tip of strand 93); at 400
    guides 0.95 and 1.98 mm at frames 1–2 and up to 2.40 mm at frame 108. The same afro under the fixture's helmet and
    hood rests (at most 0.1 µm), so the cause is in how the export's helmet shell and hood meet the afro, not in the
    afro groom alone. Not traced further here.
  - Everything else rests from frame 1 (at most 0.7 µm a frame).
- **Determinism.** Every case: 0 mismatching frames in replay (120), reverse (120) and random access (12), including
  the ones that do not rest: what moves, moves the same way every time.
- **Commands and time.** `npx tsx x10-hair-rest.mts 120 <out.jsonl> [case filter]` (session script over the
  character-detail engine's public API). Export cases 27.7 min wall for the first eleven (load 1.35 at start, 1.93
  at the stop); fixture braid 175 s (load 6.23 → 5.15); fixture afro 493 s (2.52 → 1.39); the per-frame diagnosis of
  `export-afro-helmet-100` 29 s (6.55 → 6.36).
- **Classification.** `FIXED_LATER` (was `STILL_OPEN` when measured): the braid at 400 guides in the hood and the afro
  in the e2e-01 export's helmet and hood did not rest. Resetting and replaying was not the problem (0 mismatches).
- **Fixed (close-out, hair dynamics 1.8.0).** Two causes, both of a strand pressed against a wall that the per-substep
  corrections keep moving. The afro strand of the helmet case crept 0.3 µm a frame down the wall (its point 31, 104
  frames) until it slipped out under the edge: the 4.02 mm step. The braid at 400 guides pitched −10° went round a
  cycle of 3 frames (points 10 to 16 of one strand). A strand none of whose points left a ball of 1 mm for 15 frames
  is now held (`rest: 'hold'`) while what drives it stays within a tolerance of what it came to rest under (`REST`:
  0.1 m/s² of apparent gravity in the head frame, 0.25 mm of the body around the head) and no item goes on or off; the
  settled start uses the same rule, and two seconds after what drives the hair last changed every strand is held. The
  matrix above, run again with the torso as a collider: 0 in all 28 cases from frame 1 (and in 8 of long hair on the
  three heads), every pre-roll at rest (1 to 121 frames; in three cases by the hold, not by the solve). A head that
  sways by 0.2 mm wakes nothing, and under a figure that breathes and looks about (0.6° and 0.5° of the head, 0.45°
  and 2 mm of the chest) no strand moves more than 2.3 mm a frame later than 2.1 s after a turn of the head (nine
  cases, three heads; locks jumped by up to 31 mm before `96acf54`). Under a nod of ±1° (a head that never stands
  still): on the body by at most 1.5 mm a frame and in the hood by at most 2.0 mm (with 1.7.0 40 and 111 mm); single
  strands of an afro in the helmet at most 0.7 mm (2.8 mm with 1.7.0). Regression tests: "a braid in the body-aware
  hood, head pitched −30° / −20° / rolled 30°", "a strand at rest wakes when the head turns and comes to rest again"
  and "a head that sways a little" (`tests/character-detail-dynamics.test.ts`), all failing on dynamics 1.7.0, and
  `tests/character-detail-hair-hood-rest.test.ts` (hair that never came to rest in the hood the commands build after a
  motion of the head) and `tests/character-detail-hair-trunk.test.ts` ("hair under a figure that is never quite
  still").
- **Production reach.** None: the hair engine is validation-only (`PRODUCTION_STAGES_USE_CHARACTER_DETAIL = false`),
  and no production renderer runs hair dynamics. The Three.js runtime parents a hair cap to the head (`buildHair`,
  `src/engines/character/runtime/body.ts`; not built under headgear that covers the hair) and the Cycles adapter has no
  hair code (its one secondary motion is the belt-pouch swing).
- **Gate.** The character-detail gate: the renderer integration and the owner's approval. It also asked for hair at
  rest under every item on the e2e exports; the matrix above and long hair meet that since hair dynamics 1.8.0.

## 5. The hood is a container, not a garment

- **Part V state.** The hood is `hoodContainerFromSurface`: the head surface plus a 30 mm clearance, its collar resting
  on the shoulders and the neck, a shape the hair is kept inside. It has no cloth, no mass, no thickness, no folds and
  does not react to the hair; "hood up" eases the container onto the guides over 15 frames. Round T: hood up on a still
  head, long guides at most 4.07 mm a frame over frames 10–24 and 0.06 mm over 25–39, the afro 29.10 / 3.51 mm.
- **Reproduced at head.** Yes. The CLI's hood scenario (`npm run detail -- hair-sequence e2e-01 --style long|afro
  --scenario hood`: still head, hood up at frame 10 and down at frame 40, 60 frames, default guides), every frame's
  largest guide step measured by a session script with the CLI's construction: long 4.075 mm (f10–24) / 0.062 mm
  (f25–39), afro 29.102 / 3.511 mm, Part V's numbers. The hood holds 830 of 9600 long guide points and 5946 of 12 800
  afro points. Not reported by Part V, and fixed at the close-out (hair dynamics 1.8.0): hood down was instantaneous,
  the strands restarted from the item's contained rest state and the largest guide step was 52.7 mm (long) and 36.2 mm
  (afro) in that frame. The wall now moves out over 15 frames from the hair as it is: at most 0.6 mm (long) and 4.1 mm
  (afro) a frame, less than going up (0.9 and 11.1 mm; also at 60 and 100 guides and in the helmet). Where another
  item goes on while the hair is let go, the hair moves 0.5 to 0.6 mm in the frame of the change. The hem of the hood
  stays on the body since. With 1.7.0, against the full container (not the eased one the hair follows), 3.5–3.9 % of
  the long strand points are outside the wall over frames 11–19 (up to 20.5 mm), none from frame 22; for the afro 45.6
  % (up to 37.5 mm) over frames 11–22, none from frame 25. Both CLI runs 14 s and 33 s, load 1.86 → 1.34.
- **What it looks like** ([character-hood-sequence.jpg](character-hood-sequence.jpg); `detail -- views` on the e2e-01
  dressed blend, back three-quarter, 320 px, 8 samples, the drawn hood being the container's own mesh in every frame,
  as rounds G, M and S drew it; 16 frames in 44 s, load 1.66 → 4.09). Ten of the 16 frames were opened at full size and
  all 16 on the sheet, by the agent that rendered them: the hood reads as a smooth, opaque white shell with a straight
  lower band, like a helmet, with no folds, seams or opening visible from behind. Long hair: two dark bunches hang
  below the shell onto the shoulders at frames 9–19; at frame 22 thin strands run through the shell's lower band; at
  frames 25 and 33 only short tufts show at the collar edge and two small dark marks sit on the shell at ear level.
  Afro: at frames 9–22 the curls lie over the whole back of the shell and a brown crown stands above it (the hair is
  outside the final wall until the eased container reaches it); between frames 22 and 25 it disappears inside; at
  frames 25 and 33 one tuft sticks out at the front top, at the face opening. Frame 9 is before the hood goes up, but
  the shell is drawn there too (the recipe draws the final container in every frame).
- **Classification.** `STILL_OPEN`, by design: the engine has no hood garment, and nothing here may be read as
  validated garment behaviour (the brief's instruction). A garment hood would need the garment engine (row 2) to have a
  hood pattern, fitted per pose and simulated, with the hair colliding against its inner surface.
- **Production reach.** None. The hair engine and its container are validation-only. In productions, the Three.js
  runtime has a `hood-up` headgear: a rigid, open sphere sector parented to the head that hides the hair
  (`coversHair: true`, `src/engines/character/runtime/outfits.ts`); no catalogue character wears it and a spec cannot
  choose headgear, and the Cycles adapter has no hood. So no production draws hair under a hood.
- **Gate.** The character-detail gate plus a hood garment in the garment gate.

## 6. Human visual acceptance

- **Part V state.** Incomplete: automated tests and code review do not replace a person looking at representative
  output. Animated hair was rendered only as four eight-frame hood-up sheets (rounds G, M, S).
- **At head.** X10 rendered the hood-up sequence again for long hair and the afro (row 5,
  [character-hood-sequence.jpg](character-hood-sequence.jpg), 2 × 8 frames) and the frames were opened and described by
  the agent that rendered them (row 5). That is an automated agent's inspection, not human acceptance; no person has
  accepted any animated character-detail render. What the agent saw is itself a reason not to accept: hair drawn
  outside the hood shell for most of the transition, and a shell that does not read as a hood.
  At the close-out frames of two more sequences of long hair were rendered with dynamics 1.7.0 and 1.8.0 (a head turn,
  5 frames from the front and 3 from the back; a hood up and down, 7 frames) and the pictures were opened by the agent
  that rendered them ([VISUAL_VALIDATION.md](../character-detail/VISUAL_VALIDATION.md#close-out-hair-dynamics-180));
  that is not human acceptance either.
- **Classification.** `STILL_OPEN`; it needs the owner (or a person the owner names) to look at the sheets and say
  yes or no.
- **Production reach.** None of the character-detail output is drawn by a production.
- **Gate.** Part of the character-detail gate.

## 7. elMin: the jump of `radialRadius` across a radial surface's lowest grid row

- **Part V state.** Below a radial surface's lowest grid row (`elMin`) the radius is 0, so where that row has data the
  radius jumps there: up to 158 mm on the e2e-01 head, 225.5 mm on the torso. Deliberately not changed with the
  boundary fix of round T.
- **Reproduced at head.** Yes. On the committed e2e-01 scalp fixture (`tests/character-detail-elmin.test.ts`, new):
  head 158.0 mm at azimuth 0° (data in 45 of the 72 columns of the lowest row, `elMin` −60°, grid 72 × 31), torso
  225.5 mm at −50° (72 of 72 columns, `elMin` −40°, grid 72 × 41); a point inside the lowest row is pushed out 31.6 mm
  (head) or 45.1 mm (torso) just above `elMin` and not at all just below. On the full head exports (scratch run): e2e-01
  158.0 mm (azimuth 0°, 45 columns), e2e-01-helmet the same, e2e-02 173.1 mm (5°, 43 columns), e2e-03 138.2 mm (0°, 47
  columns).
- **Exposure** (the pre-registered measure: a point is in the band when its elevation is within one grid row of
  `elMin`; it is moved by the jump only when it is also nearer the centre than the lowest row's radius at its azimuth).
  On the four head exports, five styles (long, braid, ponytail, bob, afro), the groom at rest (default guides) and the
  `head-turn`, `head-turn-rigid`, `jolt`, `hood` (60 frames) and, on the helmet export, `helmet-off` sequences at 100
  guides: 105 sequences, 10 272 000 point-frames, **1 568 249 in the band, 0 inside the lowest row, largest
  displacement 0 mm**. The afro never comes near the band (0 to 2 point-frames). Against the hood container's own
  surface while the hood is up (frames 10–39): 1 440 000 point-frames, 0 in the band. (The long-hair groom at rest,
  measured against the hood surface without the hood worn, has 1–3 points outside that surface's lowest row, up to
  176.4 mm: hair on the shoulders before the hood goes up, not a contained point.) On the fixture the committed test
  pins the same picture: the five grooms against the head (538–3566 points in the band, afro 0) and the torso (long
  hair 25), and a 50-frame head turn (40 037 point-frames), none inside. 96 s, load 6.36 → 5.47. The torso surface's
  own jump (225.5 mm) was reached only by a groom: the hair dynamics did not collide with the torso
  (`src/engines/character-detail/hair/dynamics.ts` has a torso solid since 1.8.0), so its exposure is the fixture's
  groom measure above (pinned), not measured on an e2e torso export.
- **Rule applied.** Points of the e2e sequences do lie within one grid cell of `elMin`, so by the pre-registered rule
  the item is recorded **open**, with the count (1 568 249 point-frames in the band) and the largest displacement
  (0 mm: none of them is inside the lowest row, so the jump moves none of them). The new test pinned the jump.
- **Fixed (close-out, collision 1.6.0, `d0cb265`).** Below its lowest grid row a radial solid's radius goes from the
  row's value to 0 straight down, so the largest step over 0.1° of elevation is under 1 mm on the head and the torso
  (158.0 and 225.5 mm before). A container's wall still ends at the row (`edge: 'cut'`). No groom changes: the seven
  styles on the five e2e heads and with the fixture torso are bit-identical. `tests/character-detail-elmin.test.ts`
  now asserts the continuity (its three new tests fail on collision 1.5.1).
- **Effect.** None on the 105 sequences above. The close-out found one still case that the jump kept moving: long hair
  on the fixture, head rolled −30°, shoulder radius 0.075, both `frictionDepth: 'push'` and `gravityInBody:
  'relative'` (opt-in) moved 4.07 mm a frame with collision 1.5.1 and rests (1.3 µm) with 1.6.0 on the same solver
  (`tests/character-detail-dynamics.test.ts`).
- **Classification.** `FIXED_LATER` (collision 1.6.0).
- **Production reach.** None (validation-only hair engine, `PRODUCTION_STAGES_USE_CHARACTER_DETAIL = false`).
- **Gate.** The character-detail gate.

## 8. glTF reader threw a TypeError when `uri` was not text

- **Part V state.** Pre-existing, outside the six Graphify findings of PR #1; reported open.
- **Reproduced at head.** No. A session script fed the reader (`readGltf`, `src/engines/character/system/gltf-import.ts`)
  15 malformed documents: `buffers[0].uri` = 42, `null`, `{}`, `[]`, `["x.bin"]`, `{toString: 1}`,
  `{toString: 1, valueOf: 1}`; `images[0].uri` = 7, `{}`, `{toString: 1, valueOf: 1}`; `buffers[0]`, `images[0]`,
  `bufferViews[0]`, a mesh primitive = `null`; an `extensionsUsed` entry that is an object. Every one returned
  `accepted: false` with a finding naming the field and its JSON type (for example `buffer 0: uri is number, not a
  string`); none threw.
- **Fix and regression test.** `158c598` (typed glTF reader) and `bb4c3a3` (lists, indices, lengths and counts of the
  wrong JSON type). `tests/gltf-import.test.ts` ('refuses a value of the wrong JSON type with a finding, neither coercing
  nor throwing', one case per field, and 'the character gltf command reports a malformed asset as findings, never a
  stack trace'). With the reader of `158c598^` put back (scratch copy of the tree), 43 of that file's 52 tests fail,
  with `TypeError: Cannot convert object to primitive value` and `Cannot read properties of null` among the errors; at
  head the file and `tests/appearance.test.ts` pass (74 passed, 1 skipped).
- **Classification.** `FIXED_LATER` (`158c598`, `bb4c3a3`).
- **Production reach.** The reader is used by `npm run character -- gltf` (an asset check); no production stage imports
  it.
- **Gate.** None needed.

## 9. `hair-surfaces.test.ts:191` measured with 'fade', the braid test with 'cut'

- **Part V state.** The afro front-hairline height in `tests/character-detail-hair-surfaces.test.ts` read
  `radialRadius` with the 'fade' default of collision 1.5.1, the braid nape test (`tests/character-detail-hair.test.ts`,
  'braid: the strands on their way to the nape tie lie on the head below the ear top') with 'cut'.
- **Reproduced at head.** Yes, and measured with both edges:

  | measure | 'cut' | 'fade' | points only in the fade strip |
  | --- | --- | --- | --- |
  | afro front hairline, median height above the head (bound < 45 mm) | n 35, 31.190 mm | n 35, 31.190 mm | 0 |
  | braid nape, median height above the head (bound < 8 mm) | n 2527, 6.998 mm | n 2676, 9.111 mm | 149 |

  The afro test agreed only because its strip is empty; on the braid the edge decides pass or fail.
- **Intended contract.** collision.ts (the `radialRadius` comment): 'cut' for callers that read the surface as a
  position on it (the groom, the containers); 'fade' only for a solid's push-out. A height above the head is a position
  on the surface, so 'cut' is the contract and the test was wrong, not the engine.
- **Change.** `44312b6`: the afro test now measures with 'cut' and also with 'fade', and asserts that the strip is empty
  and both medians are equal (so a future groom that puts afro points in the strip is seen). No engine code changed.
- **Classification.** `STILL_OPEN` at the Part VI start (a test inconsistency, not an engine defect), fixed in the test
  by `44312b6`.
- **Production reach.** None: a test of the validation-only hair engine.
- **Gate.** None.

## 10. Shared objects in `items[].covers` of `appearanceRequest`

- **Part V state.** Raised by an independent verifier: requests might share mutable objects.
- **Reproduced at head.** No. A session script built two requests from one spec and compared identities: no request
  shares `items[].covers`, `items[].material`, `sockets`, `poses`, `equipment[].size` or the skin surface values with
  another request, the spec or the catalogue; a mutation of one request after it was built changed no other request,
  and its stored `requestHash` still equals a recomputed hash.
- **Fix and regression test.** `158c598` ("isolated appearance requests"). `tests/appearance.test.ts`: 'each request
  has its own copy of everything it carries …' and 'the catalogue is deep-frozen …'. With `appearance.ts` of `158c598^`
  put back (scratch copy), both fail.
- **Classification.** `FIXED_LATER` (`158c598`).
- **Production reach.** `appearanceRequest` is called by the character CLI and the e2e character pipeline; no
  production stage dresses a body, and renderers do not draw a generated appearance
  (`PRODUCTION_RENDERERS_DRAW_APPEARANCE = false`, `src/engines/character/look-approval.ts`).
- **Gate.** None needed for this item.

## 11. Torso-collider groom

- **Part V state.** With the torso as a groom collider only long hair changed between groom 1.4.0 / collision 1.5.0
  and 1.4.1 / 1.5.1: 154 of 2880 points, up to 20.2 mm (120 guides); 353 of 9600, up to 26.9 mm (default guides);
  points inside the torso 0, before 5–10 up to 25.3 mm.
- **Reproduced at head.** Yes, exactly, on the committed e2e-01 scalp fixture with its torso (old versions from an
  extract of the 1.5.0 / 1.4.0 sources): 120 guides long 154 / 2880, largest 20.19 mm, strip points new 0 / old 5
  (deepest 25.3 mm); default guides long 353 / 9600, 26.90 mm, strip old 10; every other style 0 changes; without the
  torso, and on the field and helmet fixtures, 0 changes.
- **What the difference is.** Against the same groom without the torso (the measure a production would care about: what
  the torso does to the hair), at 120 guides long hair moves 2550 of 2880 points (up to 118.35 mm), the ponytail 1045
  (30.46 mm), the braid 904 (80.26 mm); short, bob, buzz and afro do not touch the torso. No point of any style stays
  inside the torso. These are the hair lying on the shoulders and back instead of passing through them, which is what
  the torso is for.
- **Change.** `44312b6`: a pinned test, 'torso as a groom collider (pinned at 120 guides) …', holds per style the
  moved count, the largest move, 0 inside and 0 in the torso's fade strip, and the long-hair digest
  (`tests/character-detail-hair-surfaces.test.ts`, `TORSO_GROOM_120`).
- **Classification.** Measurement reproduced; the remaining differences are the intended effect of the collider, not a
  defect. Not `STILL_OPEN`.
- **Production reach.** None: the hair engine is not loaded by any production
  (`PRODUCTION_STAGES_USE_CHARACTER_DETAIL = false`, `src/engines/character-detail/modes.ts`); see row 4 for the hair
  productions draw.
- **Gate.** The character-detail gate (§ "Gates" below).

## 12. Container boundary ('cut' walls)

- **Part V state.** Containers and the groom keep 'cut' so hood and helmet walls do not fade towards their centre; a
  solid's push-out fades. Part V reported 5 of 5 container-fade mutations caught.
- **At head.** Unchanged: `radialRadius` defaults to 'fade'; the container code (`collision.ts`, six calls) and the
  groom (`groom.ts`, four calls) pass 'cut'. Three mutations in a scratch copy of the tree, each run against
  `tests/character-detail-hair-collision-edges.test.ts`, `tests/character-detail-hair-surfaces.test.ts` and the
  groom and braid tests of `tests/character-detail-hair.test.ts`:

  | mutation | tests that fail |
  | --- | --- |
  | 'cut' ignored everywhere (`radialRadius` always fades) | 4: 'a container keeps the edge …', the pinned torso groom, 'collision 1.5.1 leaves the groom …' (digest), the braid nape (median 9.11 mm against the 8 mm bound) |
  | containers fade, groom keeps 'cut' | 1: 'a container keeps the edge …' |
  | groom fades, containers keep 'cut' | 2: the pinned torso groom, 'collision 1.5.1 leaves the groom …' |

- **Classification.** Understood and covered; no defect. The container-only mutation is caught by one test only.
- **Production reach.** None (validation-only hair engine).
- **Gate.** The character-detail gate.

## 13. What a Cycles shot draws of its characters, frame by frame

- **Question.** Items 1–12 are validation engines that no production reaches. What a production can draw of a
  character is the cinematic identity: in a Cycles shot the adapter's own build (`build_character` in
  `src/engines/cycles/blender/render_contract.py`: the costume skinned to the armature, rigid bone-parented helmet
  parts, the acting poses, the belt-pouch swing of `src/engines/cycles/blender/secondary.py`), in a Three.js shot the
  runtime's character. Nothing had measured the Cycles one over a whole shot: is a frame's mesh the same whatever order
  the frames are evaluated in (a resumed Cycles render starts again from a later frame), and does any vertex move further than the
  bones carry it?
- **Production reach.** Only with the Cycles backend switched on: it is off (`config/render.json`
  `backends.cycles.enabled` is `false`; `FAE_CYCLES=1` switches it on for one session, `src/pipeline/backends.ts`), a
  shot asks for it with `render.backend: "cycles"`, and no ARCHIVE spec does. The testbed
  (`testbeds/testbed-hybrid-control/project.json`) does for S02 and S03. The Three.js runtime's character was not
  measured here.
- **Tool.** `src/cli/character-sequence.ts` (new) writes the shot's scene contract as a Cycles render would (the
  Three.js runtime samples every frame), then runs `tests/blender/character_sequence_probe.py` in the production
  Blender (5.0.1). The probe builds the contract's characters as `render_contract.py` does, without the set and
  without rendering, and for every object a character draws in a render hashes the evaluated vertex positions at every
  frame: (a) in order, (b) in a seeded random order (seed 1), (c) in order after deleting and rebuilding the scene. It
  also records per frame the largest vertex step, the largest step of any bone head or tail, the root step and the
  rigid helmet parts' step. The verdict is the pre-registered rule; a changing evaluated vertex count fails it, naming
  the frame, the object, both counts and the object's modifiers (added after the first run, below). What is measured
  (probe 1.1.0, from the review of X10): the render-visible meshes, curves and text below the rig and the meshes its
  armature deforms, evaluated with the render's settings (the probe reads Blender's viewport evaluation and first
  copies the render settings onto it: the Subdivision Surfaces of the suit and gloves go from level 0 to 1 and of the
  boots from 1 to 2, as a render subdivides them). Probe 1.0.0, which the first two runs used, measured every mesh
  below the rig at the viewport levels: it included the MakeHuman body, which the costume hides from the render, and
  left out the curve and text parts (helmet ridge and light strip, hoses, the chest marking). Probe 2.0.0 (2026-12-22)
  also names what no bone carried and the swing of hinged parts; the rule's new clause is below ("Fixed on
  2026-12-22"). The table that follows is probe 1.1.0's.
- **Command and time.** On a scratch copy of the testbed:
  `FAE_PROJECTS_DIR=<scratch>/projects npx tsx src/cli/character-sequence.ts testbed-hybrid-control S02 S03 --out output/_scratch/part6-char/sequence`
  (draft quality). The first run (126 s, load 4.09 → 7.79) stopped in the probe on S02 with `ValueError: operands
  could not be broadcast together with shapes (872,3) (864,3)`: the probe assumed every object keeps its vertex count.
  With the probe recording such a change, the second run took 313 s (load 1.86 → 4.09): S02 contract 5.7 s, probe
  81.2 s (build 39.4, in order 1.4, random order 1.3, rebuild 37.5, after the reset 1.1); S03 contract 5.7 s, probe
  219.0 s (124.2, 3.7, 2.6, 85.0, 2.7). The table is the third run, probe 1.1.0, with a new scratch output (every
  character built fresh first, then from the scene-build cache after the reset): 528 s (load 3.43 → 4.23); S02
  contract 6.9 s, probe 170.5 s (build 83.7, in order 17.6, random order 17.0, rebuild 34.8, after the reset 16.8);
  S03 contract 6.1 s, probe 342.2 s (133.2, 41.9, 38.8, 86.0, 41.8). Against probe 1.0.0 every verdict, violation,
  vertex count change, factor and bone, root and helmet step is the same; the largest vertex steps differ by at most
  0.19 mm (the render-level vertices are averages of the viewport ones and move a little less).

  | shot, cast | frames | objects (vertices) | (a) = (b) = (c) | helmet factor | largest factor | largest vertex step (bone, root), mm | steps over the rule | vertex count changes | verdict |
  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
  | S02 researcher (walks, tablet) | 75 | 51 (321 558) | every frame | 1.133 | 1.220 | 173.0 at frame 74 (166.7, 36.0) | 4: frames 1 and 2 `SoleL` vertex 11 (17.075 against 13.995 mm, 1.220; 15.870 against 13.618 mm, 1.165), frame 24 `KneeGuardL` vertex 1149 (48.199 against 42.515 mm, 1.134), frame 64 vertex 1044 (55.458 against 48.194 mm, 1.151) | `Belt` 864 → 872 at frame 21, 872 → 864 at frame 25 (modifiers Armature, Solidify, Bevel) | **FAIL** |
  | S03 operator (press) | 90 | 45 (321 912) | every frame | 1.439 | 5.901 | 268.8 at frame 13 (230.6, 0) | 1: frame 12 `Pouch-1` vertex 53, 6.796 against 1.152 mm | none | **FAIL** |
  | S03 security (look, point) | 90 | 47 (326 278) | every frame | 1.594 | 1.594 | 242.8 at frame 40 (240.6, 0) | 0 | none | PASS |

- **Determinism: PASS.** For all three characters every frame is the same bit for bit in order, in random order and
  after a rebuild, in all three runs; in the third, each character was built fresh first and taken from the
  scene-build cache after the reset (in the second, S02 came from the cache both times, S03 was built once and then
  taken from the cache).
- **`Belt` changes its vertex count (new).** The belt is built by `band()` in `src/engines/cycles/blender/costume.py`:
  Solidify (8 mm), then Bevel (3 mm, 2 segments) whose limit method is left at Blender's default, ANGLE at 30°
  (checked in Blender 5.0.1), with the Armature modifier moved first. An angle-limited bevel bevels only the edges
  sharper than its limit, so when the walk bends the belt past it the bevel adds vertices: 8 more on frames 21–24. The
  mechanism reproduced on a 72-bin ring with the same stack (scratch script, Blender 5.0.1): 864 vertices smooth, 880,
  880, 888 and 904 with one column pushed out 4, 6, 8 and 12 mm. Each frame still renders its own evaluated mesh; what
  is lost on those frames is the vertex-for-vertex correspondence between frames (this probe's step, and Cycles motion
  blur, which a spec's look switches on with a camera shutter at `render_contract.py:497`; what that does to a render
  was not measured). Class `FIXED_LATER` (`b990a8a`: the rim is bevelled by edge weight, so the count no longer
  follows the bend; test `belt_topology` in `tests/blender/acting_selftest.py`). The key of every Cycles frame with a
  belt changed.
- **`SoleL` and `KneeGuardL` steps (S02).** Four frames are above the helmet's factor (1.133) by up to 1.220, on a
  sole vertex at the start of the walk and on two knee-guard vertices. A FAIL by the rule, reported as it is. Not
  traced: whether it is skinning or the rule's reference being a shorter lever (the helmet sits around the head's
  bones; a sole vertex lies beyond the last bone point of the foot, so a rigid rotation alone moves it further than
  any bone head or tail). Settled on 2026-12-22 by the step of the same vertices under their bone's rigid transform:
  they make it to within 2 %. The reference was the shorter lever, not the skinning. Class `FALSE_POSITIVE`; the rule
  has a clause for it (`e88a429`, `9bf3216`, `dd8246d`).
- **The operator leans 23–27 cm in one frame (S03, new).** The press starts at 0.4 s. From frame 12 to 13 the largest
  bone step jumps from 1.2 to 230.6 mm and the helmet moves 268.8 mm, with the root still. Eight more single-frame
  steps of 26–27 mm (the helmet 30–32 mm) come between frames whose steps are 1–4 mm, or 12–17 mm at frames 27 and 31
  (frames 25, 26, 28, 32, 33, 34, 79 and 86). The probe's rule does not catch this (the vertices follow their bones;
  the jump is in the pose). Cause, confirmed by the fix: `lean_to_reach` (`src/engines/cycles/blender/acting.py`,
  called at `render_contract.py:380`) bends the torso in whole 2° steps until the shoulder is in reach, at full
  strength from the first frame the arm action has any weight, while the reach lean just before it is scaled by that
  weight; the single 26–27 mm steps are of the size of one 2° step at the head. Class `FIXED_LATER` (`78f5a07`: the
  lean is found whole and comes in with the action's weight; test `press_low_key`).
- **The operator's right hand jumps 12 cm in one frame (S03, new, from the review of X10).** The arm swings to the key
  over frames 14–21 (bone steps 35–70 mm a frame, then 43 mm at frame 21), the largest bone step is 119.2 mm at frame
  22 (glove vertices 122.0 mm, the helmet 11.6 mm: the hand, not the lean) and 1.4 mm at frame 23: the hand arrives in
  one jump and stops. Cause, confirmed by the fix: `act` in `render_contract.py` puts the fingertip on the key with
  `acting.contact` only when the arm action's weight is above 0.99 (line 394), and the weight, `acting.window` with a
  0.35 s smoothstep from the press start at 0.4 s, is 0.945 at frame 21 and 0.993 at frame 22, the first frame above
  0.99; frame 22 is that frame. The probe's rule does not catch it (the vertices follow their bones). Class
  `FIXED_LATER` (`78f5a07`: the fingertip is solved at every weight of the action; tests `press_low_key` and
  `one_hand`).
- **`Pouch-1` (S03 operator).** The belt pouch is not carried by bones: `secondary.swing` keys its hinge from its
  measured acceleration, a central difference that reads the next frame (`P[i + 1]`), so the pouch starts to swing
  (6.796 mm) on frame 12, one frame before the body's jump at frame 13. A FAIL by the rule of probe 1.1.0; it followed
  from the jump above and went with its fix (`78f5a07`), and a swinging part has its own limit since (`e88a429`).
- **Fixed on 2026-12-22 (close-out, lane cycles).** The belt's rim is bevelled by its edge weight; the lean towards
  the key is found whole and comes in with the action; the fingertip is on its goal at every weight of the action; the
  pointing arm goes to its solved pose joint by joint; and the hand that starts an action keeps it. **The rule has a
  new clause** (probe 2.0.0): a vertex step over the helmet's factor passes when the vertex was carried, that is, when
  it moved no further (2 %) than the bones it belongs to give it by its weights. They are its own bone, the one with
  most of the vertex's weight if it is the nearest to the vertex at rest or joined to the nearest, else the nearest,
  and the parent and children of that bone: skin at a joint is shared between them. A weight on any other bone, small
  or large, does not excuse a step (`a_weight_on_a_wrong_bone_strays` and `skin_at_a_joint_is_carried` in
  `tests/blender/character_sequence_probe_selftest.py`); a wrong split between a bone and its neighbour is not seen.
  Where the nearest bone is not the one that rightly carries most (the skin of the thigh at the groin lies nearest to
  the lower spine), the rule is stricter than it has to be: a step there counts as not carried. A part that swings
  (the pouches) has the largest turn its spring allows in a frame as its own limit (`swingLimitDeg`, 4.19° at 30 fps).
  The helmet's factor and the other limits are unchanged; soles and knee guards would fail without the clause, as they
  did. "Before" is the base of the change (`516e8c8`, after the locomotion work), read with the same probe.

  | shot, cast | largest bone step, mm | largest vertex step, mm | largest step that no bone carried, as a share of the frame's largest bone step (allowed) | largest turn of a pouch in a frame | verdict |
  | --- | --- | --- | --- | --- | --- |
  | S02 researcher, before | 170.7 (frame 61, the swinging foot) | 179.7, the sole, carried | 1.047 (1.052) | 1.62° | PASS |
  | S02 researcher, now | 170.8 (frame 61) | 179.8, the sole, carried | 1.050 (1.052) | 1.62° | PASS |
  | S03 operator, before | 145.2 (frame 13), 117.1 (frame 24) | 169.4 | 1.017 (1.293) | 2.98° | PASS: the rule does not see a step in the pose |
  | S03 operator, now | 80.7 (frame 19) | 81.7 | 0.920 (1.301) | 0° | PASS |
  | S03 security, before | 1178.9 (frame 60), 234.2 (frame 40) | 1185.3 | 1.036 (1.496) | 0.56° | PASS: the same |
  | S03 security, now | 145.2 (frame 43) | 145.7 | 1.017 (1.497) | 0.56° | PASS |

  The probe's three passes (in order, in random order, after a rebuild) are the same bit for bit in both shots.
  `tests/blender/acting_selftest.py` (`tests/cycles-acting-blender.test.ts`) holds each fix by itself (seventeen checks,
  eleven at the time; each was seen to fail on the code before its fix). "Now" is 2026-12-24, on e7fab2d, before the walk
  got straight legs: the lean and the hand of an action are found once and come in by its weight, so the largest steps are
  those of an arm on its way. The operator's arm goes to the key in 12 frames and the security officer's comes up to
  point; the fastest frame of each is about 1.5 times the even share of its way, as the ease gives, and no step changes by
  more than 26 and 41 mm from one frame to the next.
- **Gate.** None exists for this path: the Cycles backend flag is the only switch. Before Cycles draws characters in
  a production: this probe passing on the shots of that production, and the largest bone step of its actions read in the
  report (a step in the pose itself is not a fault the rule sees).

## Inputs regenerated at head

The runs above read copies of the main checkout's artefacts (rig exports of 12 December, dressed exports of 8
December, head exports of 12 December). Each was regenerated with head's own CLI from the same characters and
appearances into a second scratch output and compared (all through the heavy lane):

| artefact | command | result |
| --- | --- | --- |
| `_detail/head/{e2e-01,e2e-01-field,e2e-01-helmet,e2e-02,e2e-03}.json` | `npm run detail -- head-export <appearance dir> …` (13 s) | identical in every field except the run's own (`exporter` 1.2.0 → 1.3.0, `source`, `seconds`) |
| `_physics/dressed/*.json` (the same five) | `npm run physics -- dressed <appearance dir> <out>` (13 s) | byte-identical |
| `_deformation/{e2e-01-standard,e2e-01-standard-field,e2e-02-tall-heavy,e2e-03-senior-petite}/rig` | `npm run deformation -- export <character dir> …` (41 s) | `rig.bin` byte-identical; `rig.json` identical except `seconds` (and the field body's copy, older, lacked the `schema` tag that head writes) |

So every number in this register holds for inputs made at head. `_motion` was not needed: the H1, track and temporal
commands build their motion in process (the motion engine's cup scenario) from the rig exports.

## Gates

What keeps each engine out of a production today, and what would have to be true to let it in. No gate was opened or
changed by X10.

| engine | flag (all `false`) | tests that hold the isolation | what would open it |
| --- | --- | --- | --- |
| deformation (correctives; H1, H2, H3, C5 corrected skin) | `PRODUCTION_STAGES_USE_DEFORMATION`, `src/engines/deformation/modes.ts` | `tests/deformation-engine.test.ts` ('is disabled by default and refuses production use', 'no production code reaches the deformation engine …'); `tests/character-detail-boundary.test.ts` ('uses no deforming function of the deformation engine (H1 safe boundary)') | H1 PASS on the real tracks for the default stack (reached with engine 0.7.0 on the three tracks of its rule), C10 at 72 of 72 in Blender on the three e2e bodies (reached), the C5 gate not worse than the uncorrected skin (reached: 91 of 91 with garment fit 1.1.0), a production stage that consumes it, and the owner's approval |
| garment physics (C5) | `PRODUCTION_STAGES_USE_GARMENT_PHYSICS`, `src/engines/physics/garment/modes.ts` | `tests/physics-garment-pipeline.test.ts` ('refuses production use …', 'no production code reaches the garment engine') | C5 at 91 of 91 on the dressed exports (reached with garment fit 1.1.0), a consuming stage, owner approval |
| character detail (hair, hood, elMin, torso groom, containers) | `PRODUCTION_STAGES_USE_CHARACTER_DETAIL`, `src/engines/character-detail/modes.ts` | `tests/character-detail-boundary.test.ts` ('is opt-in: optional, disabled by default, refused in protected productions and in production', 'is not reached from the render runtime or the Cycles engine') | the hair at rest on every style and item in complete sequences (row 4; reached for the braid, the afro and long hair on a still head with hair dynamics 1.8.0), a hood that is a garment (row 5), human visual acceptance of animated renders (row 6), a renderer integration, owner approval |
| generated appearance in renderers (`items[].covers`) | `PRODUCTION_RENDERERS_DRAW_APPEARANCE`, `src/engines/character/look-approval.ts` | `tests/look-approval.test.ts` ('an approved look is still refused while the production renderers do not draw it …') | the renderer integration and per-look approval (D7/D8) |

What a production draws of a character today is the cinematic identity of the Three.js runtime
(`src/engines/character/runtime/`), the default backend, or, with the Cycles backend switched on (off by default), the
one the Cycles adapter builds (`src/engines/cycles/blender/render_contract.py`: Blender armature skinning, the
costume, rigid bone-parented helmet parts, the belt-pouch swing); row 13 measures the Cycles one frame by frame.
