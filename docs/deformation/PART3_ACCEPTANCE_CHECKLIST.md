# Stage III Part III — acceptance checklist

Stage III Part III is work inside global stage 4.

Every acceptance criterion of the Part III brief (§18 A–L), one row each.

**Status values.**

- **PASS** — tested or measured, with the evidence named in the row.
- **PARTIAL** — part of the criterion is met with evidence and part is not; the row says which.
- **FAIL** — measured, and the criterion is not met.
- **NOT VERIFIED** — not tested. Never counted as a pass.
- **DEFERRED** — outside Part III; the row names what it waits for.

A PASS here is an engineering result for the opt-in deformation engine. It is not the owner's acceptance of Part III,
of internal Stage 2 (global stage 3), of C10 or of any gate, and it changes no production default.

**Evidence keys.**

- C10 — [C10_DIAGNOSIS.md](C10_DIAGNOSIS.md), data `docs/deformation/benchmarks/c10.json` and `c10-diagnosis.json`;
- SB — [SKINNING_BENCHMARK.md](SKINNING_BENCHMARK.md), data `skinning.json`;
- CO — [CORRECTIVES.md](CORRECTIVES.md); PS — [POSE_SPACE.md](POSE_SPACE.md), data `pose-space.json`,
  `pose-space-e2e-01.json`;
- MO — [MORPHOLOGY.md](MORPHOLOGY.md); TE — [TEMPORAL.md](TEMPORAL.md), data `temporal.json`,
  `temporal-jumps.json`, `temporal-pose-space.json`;
- P2 — [PART2_INTEGRATION.md](PART2_INTEGRATION.md), data `part2-gate.json` and `part2-identity.json`;
- PE — [PERFORMANCE.md](PERFORMANCE.md), data `performance.json`; CA — [CACHE.md](CACHE.md); OC —
  [OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md); FF — [FEATURE_FLAGS.md](FEATURE_FLAGS.md); AU — [AUDIT.md](AUDIT.md).

Data files are in `docs/deformation/benchmarks/`. `engine` = `tests/deformation-engine.test.ts` (synthetic, runs in
CI); `c10` = `tests/deformation-c10.test.ts` (real rig exports; SKIPPED where none exist, as in CI).

**Verdict.** Part III is **not complete** by §18. Counts over the 52 criteria:

- 46 PASS (some with a limitation named in the row);
- 5 PARTIAL (D4, E1, G3, H2, I5);
- 1 FAIL (H1).

The two remaining C5 failures are **not resolved** by Part III (I1 passes because their number did not rise, not
because they were fixed): e2e-03 `reach` collar 2.25 % unchanged, e2e-02 `sit` layer 2.07 % → 2.90 %, worse in
degree.

**Part IV follow-up.** The statuses in the tables below are the Part III record and are not rewritten. What Stage III
Part IV did about the criteria Part III left partial or failing is in "Part IV follow-up" at the end. Part III is still
not accepted: acceptance is the owner's.

## A. Diagnosis

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| A1 | Original C10 baseline reproduced | PASS | The stored 1.5.0 results of the three e2e bodies (18, 20, 18 of 24) are reproduced by Blender from the rig exports and by the mirror (C10 §1, AU §3). `c10` › 'the TypeScript C10 mirror reproduces Blender: folded faces and edge extremes exactly, intersections within one pair' |
| A2 | Failures individually investigated | PASS | All 16 failing checks of the three e2e bodies, one by one (C10 §2), with the contacts behind each by bone pair and kind (`diagnose`, `c10-diagnosis.json`) |
| A3 | Root causes documented | PASS | C10 §2 "The causes": excess skin–skin contact at arm/torso, hand/leg and thigh/pelvis, folds at the hip crease, crushed and over-stretched edges at the hip in `sit` and the shoulder; DQS reproduces Blender, so the causes are in the skinned geometry, not in the measure |
| A4 | Anatomical space constraints evaluated | PASS | New pairs by kind of contact before and after, per body and pose (C10 "Which contacts were removed"); `engine` › 'C10 diagnosis attributes new pairs to bones and kinds of contact and finds the extreme edges' |

## B. Architecture

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| B1 | Modular Character Deformation Engine exists | PASS | `src/engines/deformation/` with manifest (0.1.0, contract 1.0.0), registered with `required: false` in `src/pipeline/engines.ts`. `engine` › 'is registered, opt-in and depends on no other engine', 'no production code reaches the deformation engine, and it reaches no other engine' |
| B2 | Contracts are documented | PASS | OC (output `fae.deformation.output/1`, rig export `fae.deformation.rig-export/1`, frame, vertex identity), `contracts.ts`, ADR-020, ADR-023 |
| B3 | Intermediate stages can be inspected | PASS | Skinning alone (`--correctives none`), any subset of correctives (`--correctives <id,…>`), per-corrective diagnostics in every result (moved vertices, displacement, guard rounds, pairs, stop reason), `diagnose` per pose, `jumps` per corrective alone. Positions between two correctives of one stack are not stored; they are obtained by running the shorter stack |
| B4 | Original source geometry is preserved | PASS | The engine reads rig exports and writes only under `output/_deformation/` (the CLI's `--write` puts a report in the file it names); `rig_tool.py` never saves a `.blend` and never writes a character's files (FF); stored `result.json` and the generator's C10 verdict are unchanged (C10 §4). With `--correctives none` the Part II gate reproduces every garment fingerprint and state hash (35 of 35, `part2-identity.json`) |
| B5 | Algorithm replacement does not require a complete pipeline rewrite | PASS | Correctives are entries of a registry (`CORRECTIVES` in `deform.ts`) with id, version and options; the stack is configuration. `pose-space` was added as a third corrective without changing the other two; skinning is a config field (`linear`, `dual-quaternion`, `hybrid`). `engine` › 'configs refuse unknown correctives, versions, options and option values of the wrong kind, and fingerprint what matters' |

## C. Skinning

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| C1 | Existing production mode is measured | PASS | Blender's preserve-volume DQS (the generator's mode) reproduced to float32 rounding (≤ 0.001 mm) and measured on C10, joint volume and time (SB). `c10` › 'dual quaternion skinning reproduces Blender within 0.01 mm in every pose'. Three.js's 4-influence LBS was measured in internal Stage 2 (SKINNING_STRATEGY_O5), not again here |
| C2 | DQS is evaluated objectively | PASS | SB: C10 checks, distance from Blender, joint volume per joint type, time; with and without correctives, three bodies |
| C3 | Hybrid alternatives are considered | PASS | `hybrid-0.5` and `hybrid-by-part` measured, with and without correctives (SB) |
| C4 | Recommendation is documented | PASS | ADR-016, SB "Recommendation and approval status": DQS as the engine's corrective base; LBS and hybrids not selected |
| C5 | No unapproved production-mode change occurs | PASS | No file of the character engine, renderers or productions changed (the diff touches only the new engine, its CLI, tests, docs, `package.json` script and the engine registry). DQS not enabled globally; Three.js keeps LBS by default; no approval was requested or given |

## D. Corrective deformation

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| D1 | PSD or an evidence-based equivalent is implemented | PASS | PSD: `pose-space` 1.0.0 (Gaussian RBF per region, versioned, out-of-range detection, activation diagnostics; experimental, opt-in) (PS). The default stack is the evidence-based equivalent: solver correctives chosen from the C10 diagnosis (CO, ADR-017) |
| D2 | Corrective shapes are independently testable | PASS | Each corrective has its own tests in `engine` ('tension relaxation leaves the rest pose and unstrained surfaces untouched', 'skin contact resolves a local penetration, never adds pairs and is deterministic', 'a trained model reproduces its training correction, …'); `--correctives <id>` and `jumps` run each alone on real bodies |
| D3 | Interpolation is stable | PASS (for the RBF) | The RBF interpolant is deterministic, reproduces its centres and fades far away (`engine` › 'RBF interpolates its centres, fades to zero far away and is deterministic'); on interpolated sequences the pose-space corrective changes by at most 3.34 mm per frame (TE). The default stack does not interpolate; its continuity is H1 |
| D4 | Anatomical regions are supported | PARTIAL | Body parts from bone names (`partOfBone`), per-part contact guards, pose-space regions (hips, each shoulder), C10 regions measured. Joint correction acts only at the hip and lower spine; no corrective region at shoulder, elbow, knee, wrist or fingers (CO "Anatomical joint correction") |
| D5 | Original difficult poses are covered | PASS | The six C10 poses (P0, stand, walk, sit, reach, overhead): Blender 24 of 24 on the three e2e bodies; mirror 382 of 384 on 16 bodies (C10 §3). `c10` › 'with the default correctives the sit pose passes C10 (mirror, production rule), deterministically' |

## E. Anatomical deformation

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| E1 | Major joint regions are tested | PARTIAL | Measured at seven joint types (shoulder, elbow, wrist, spine, hip, knee, ankle) on three bodies (SB "Joint volume"); corrected only at the hip and lower spine. No C10 pose bends the ankle |
| E2 | Volume loss is measured | PASS | SB: per-joint patch volume, LBS vs DQS vs DQS + correctives. The raised shoulder still loses 35–43 % under DQS and is not corrected; the heavy body's hip in `sit` goes −8.2 % → −11.2 % with the correctives. `engine` › 'joint patch volume is unchanged by a rigid motion of patch and joint, and drops when the patch collapses' |
| E3 | Anatomical space constraints are addressed where they cause C10 failures | PASS | `skin-contact`: arm/torso and hand/leg contacts to zero on the e2e bodies, thigh/pelvis below the reference; every C10 failure caused by contact fixed (C10 "Which contacts were removed") |
| E4 | Limitations are documented | PASS | ADR-022, CO "What the stack guarantees and what it does not", MO §6 |

## F. Muscle and soft tissue

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| F1 | A justified deformation approach is implemented | PASS | Practical soft tissue: `skin-contact` flattens skin where body surfaces press together, a geometric approximation; no muscle or tissue simulation (ADR-022 gives the reasons and the alternatives) |
| F2 | Its quality and performance are measured | PASS | Quality: C10 and region measures (C10), Part II gate (P2), joint volume (SB), renders (SB "Renders", an illustration). Performance: PE. Temporal quality: TE (H1 fails) |
| F3 | Physical simulation and visual approximation are clearly distinguished | PASS | CO "Practical soft tissue vs physical simulation": no material, mass, volume preservation, force or time; the physics engine is not called by any corrective |

## G. Morphology

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| G1 | More than one character configuration is validated | PASS | 16 bodies (MO §2–3): three in Blender's authoritative C10, all 16 in the mirror |
| G2 | Deformation remains stable across supported proportions | PASS (per pose) | One configuration for all 16 bodies: 326 → 382 of 384 checks, none that passed before fails, `guardViolations` 0 in all 96 poses (MO §3). Temporal behaviour on three bodies: see H |
| G3 | Unsupported configurations are detected | PARTIAL | Detected and reported: a pose-space model of another mesh or body shape, an unreadable model, poses outside the model's range, labels that are not bones, option kinds (MO §5). Not detected: a rig with other bone names; a body outside the measured ranges is not flagged (MO §4–5) |

## H. Temporal stability

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| H1 | Corrective transitions are stable | **FAIL** | The default stack is not continuous in the pose. Measured on interpolated sequences (three bodies, 12 sequences of 24 frames), the correction changes by up to 21.98 mm per frame; split into eighths of a frame, a single sub-step still changes a vertex's correction by 22.18 mm (`tension-relax`, e2e-02 `sit`, skin motion 0.57 mm), 18.13 mm (`tension-relax`, e2e-01 `sit`, 0.51 mm), 15.93 mm (`skin-contact`, e2e-01 `P0` hand, 2.36 mm) and 14.40 mm (`skin-contact`, e2e-03 `sit` calf, 2.55 mm) (TE §2–3, `temporal-jumps.json`). The engine therefore adds jumps of the size Part II reported (about 16 mm). DEFERRED fix: Part IV (TE §6) |
| H2 | No unexplained deformation jumps are introduced | PARTIAL | Jumps are introduced (H1). The worst frame step of 5 of the 12 sequences was probed, and each jump there is traced to the vertex, the corrective and the decision that changed: the relaxation's guard rounds (6 → 0 on e2e-02 `sit`, 0 → 6 on e2e-01 `sit`) and the contact solver's pairs, accepted steps and iterations (e2e-01 `P0`, e2e-03 `sit`, e2e-03 `walk`, e2e-02 `sit` fingers) (TE §3). The worst steps of the other 7 sequences were not probed |
| H3 | Repeated evaluations are deterministic within established tolerances | PASS (one machine) | Every sixth frame of all 12 default-stack and 4 pose-space sequences deformed twice: bit-identical, 80 pairs (`repeatable` true, TE §5); the engine holds no temporal state, so there is nothing to reset; `engine` and `c10` determinism tests; jump probe deterministic (`engine` › 'the jump probe splits a frame step into sub-steps, …'). Across machines: NOT VERIFIED |

## I. Part II compatibility

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| I1 | C5 remains at or below two failed checks | PASS | 89 of 91 with the corrected body; the same two checks fail (P2). Not resolved: e2e-03 `reach` collar 2.25 % unchanged; e2e-02 `sit` layer 2.07 % → 2.90 % (35 → 49 of 1,691 vertices), worse in degree, cause not traced (P2 "Failure 1") |
| I2 | G07 passes in every required pose | PASS | G07 fails in 0 of 35 poses (`part2-gate.json` summary `g07FailingPoses`) |
| I3 | Previously passing C5 cases remain passing | PASS | 0 checks broke (`summary.broke`) |
| I4 | Equipment attachment behavior is preserved | PASS | G10/G11 unchanged per id (pass 14, not applicable 21); `qcNoLongerPassing` empty (P2) |
| I5 | Foot anchoring behavior is preserved | PARTIAL | Its input is unchanged: the correction is 0.00 mm on both feet in every pose (`correctionByPartMm`, P2). The foot anchoring itself (`docs/physics/benchmarks/feet.json`) was not re-run |
| I6 | Part II determinism and cache semantics remain intact | PASS | `--correctives none`: 35 of 35 garment fingerprints and state hashes equal the registry; G13 (repeatable) fails in 0 poses; physics engine 0.2.0 and `garment-regressions.json` unchanged; the gate's garment results go only under `output/_deformation/part2/<corrected|identity>/` (never `output/_physics/garment/`) and its report to the `--write` file (ADR-021) |

## J. C10

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| J1 | Original cases are reproduced | PASS | as A1 |
| J2 | Historical failures are traced | PASS | as A2, A3 |
| J3 | Measurable improvement is demonstrated | PASS | Blender's own measure on the engine's positions: e2e-01 18 → 24, e2e-02 20 → 24, e2e-03 18 → 24; mirror 326 → 382 of 384 on 16 bodies, 0 broke (C10 §3). The generator's own C10 verdict is unchanged (no production path uses the positions) |
| J4 | Original thresholds are preserved | PASS | `c10Checks()` and `body_gen.deformation` unchanged (no diff in `src/engines/character/`); the references are uncorrected |
| J5 | All acceptance decisions are supported by evidence | PASS | Every C10 number comes from the `measure` command's output in `c10.json`; no C10 acceptance is claimed (internal Stage 2 and C10 are the owner's) |

## K. Performance

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| K1 | Benchmarks exist | PASS | `performance.json`, `skinning.json` (PE, SB) |
| K2 | Scaling behavior is documented | PASS | Mesh density (13,380 → about 53,500 vertices) and stack size, per pose (PE) |
| K3 | Performance trade-offs are measurable | PASS | Skinning in milliseconds, the solver stack in seconds per pose, pose-space evaluation in 4–21 ms (PE, PS) |
| K4 | The reference implementation remains testable in CI | PASS | `engine` runs on synthetic geometry in CI; `c10` is SKIPPED there for want of rig exports, as designed |

## L. Repository quality

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| L1 | Relevant tests pass | PASS | `npm run check` before the commit: `tsc` clean, prettier clean, vitest 93 files and 867 tests passed, none skipped (the `c10` tests ran on the local rig exports). The first run failed two architecture tests (the CLI imported engine internals, and the Part II test allowed only the physics CLI to call the garment engine); fixed by importing through the public entries and by naming the deformation CLI's single validation-mode call in that test (ADR-021) |
| L2 | Documentation is complete | PASS | [README.md](README.md) and the documents it lists; ADR-015 to ADR-025; engine page; roadmaps, known limitations and changelog updated |
| L3 | CI is verified | PASS | GitHub Actions run 48954452734 on `bb31add`: `static-and-unit` success (tsc, format check, vitest: 92 test files passed and 1 skipped, 858 tests passed and 9 skipped of 867; the skipped file is `c10`, its 3 tests SKIPPED for lack of rig exports; the other 6 skipped tests are existing ones in `physics-garment-regressions` (3), `voice`, `interaction` and `gltf-import` (1 each), which need local outputs or models), `integration-render` success, `draft-film` SKIPPED (it runs only on manual `workflow_dispatch`). The `c10` tests ran and passed on the local rig exports (L1) |
| L4 | No unauthorized changes occur | PASS | Checked on the final diff: no file under `src/engines/character/`, `src/engines/render/`, `src/engines/physics/`, `projects/`, `assets/` or `docs/physics/benchmarks/` changed; no production default, threshold or historical report changed. Tracked files changed outside the new engine: `package.json` (script), `src/pipeline/engines.ts` (registration), `tests/physics-garment-pipeline.test.ts` (L1), and living documents (changelog, architecture, roadmaps, known limitations, physics feature flags) |
| L5 | Work is committed and pushed to the authorized development branch | PASS | committed on `claude/modest-carson-vnzd41` and pushed to the same branch on origin; no merge, no force-push; the commit id is in the final report |

## Part IV follow-up

Stage III Part IV (engine 0.2.0). For each criterion Part III left PARTIAL or FAIL, and for H3's cross-machine part:
the Part III status (unchanged above), what Part IV did, and the status the Part IV evidence supports. This is an
engineering record for the validation-only engine, not an acceptance of Part III, C5, C10 or internal Stage 2.

| # | Part III | Part IV evidence | status after Part IV |
| --- | --- | --- | --- |
| H1 | FAIL | Correctives rewritten without decisions (`tension-relax`, `skin-contact` 2.0.0, [ADR-026](adr/ADR-026-continuous-correctives.md)). Same 12 sequences: largest change per frame 21.98 → 9.95 mm, 99th percentile 18.14 → 3.68 mm, steps above 5 mm 94 → 1; on the three deep `bind→sit` contacts the largest correction is the same or larger (22.17 → 22.46, 24.74 → 25.29, 14.63 → 16.88 mm: strength not reduced; in the other 9 sequences it fell, where the maximum was at the fingers, which 2.0.0 no longer corrects, or a pop in `stand→walk`); worst steps continuous at 1/8 and, for the two worst, 1/64 of a frame (0.80 and 0.26 mm). Costs: C10 379 of 384 against 382 (mirror), 71 of 72 against 72 (Blender); finger-to-finger contacts no longer corrected; one fold on bench-05 `reach`; steep local ramps (TE §8). On the motion engine's reference track built on the e2e bodies (TE §8.9): up to 25.9 mm per frame (1.0.0: 66.7 mm), and at 1/16 and 1/256 of a frame still many times the skin's motion (inner thighs while walking; the forearm in `recover`, 8.69 mm within 1/16 of a frame); cause not established | **FAIL for animation** (improved on the 12 interpolated sequences; blocking) |
| H2 | PARTIAL | All 12 worst steps probed (8 sub-steps, each corrective alone) and the two worst at 64; each explained by vertex, bone and corrective (TE §8.3). On the motion track (TE §8.9) the worst steps are located (vertex, bone, stage, sub-step) but their cause is not established; 1.0.0's largest change per frame is 2.1–2.6 × 2.0.0's, so in aggregate they were not introduced by Part IV; frame by frame 2.0.0 changes more on 51 of 618 frames | PARTIAL: PASS on the 12 sequences; the jumps on animation are located, not explained |
| H3 | PASS (one machine); across machines NOT VERIFIED | Same machine: bit-identical (60 frame pairs, byte-identical re-run). Across machines: hashes of 2.0.0 output on two fixtures and of the motion reference track pinned in tests and run in CI on a GitHub Actions runner (TE §8.4) | PASS: bit-identical on one machine and, for the two fixtures and the motion reference track, on a GitHub Actions runner (CI run 48991888874, same Node version v22.23.5, x86-64). Real bodies, other Node versions and other architectures not tested |
| D4 | PARTIAL | `joint-volume` 1.0.0 (shoulder, elbow, wrist, fingers, knee, in that order), opt-in: halves the shoulder loss on 16 bodies but breaks 3 C10 checks in `overhead` (377 of 384), so it is not in the default stack ([ADR-027](adr/ADR-027-joint-volume-and-support.md), CO "Part IV correctives") | PARTIAL: implemented and measured, not default; enabling it is an owner decision |
| E1 | PARTIAL | Joint volume measured per joint, per pose, on all 16 bodies and four stacks (`joint-volume-part4.json`); the default stack still corrects only the hip and lower spine; the hip loses more with the default stack than with DQS (e2e-02 −8.2 → −11.2 %), because contact flattening and hip volume conflict | PARTIAL |
| G3 | PARTIAL | Rig hierarchy, bone names and the measured body range checked on every body; a corrective that cannot run is refused with its reason; extra bones and proportions outside the range are reported as NOT VERIFIED in the run output (`body`, contract 1.1.0) (MO §4–5, `tests/deformation-support.test.ts`) | PASS (detection and refusal); support for other rigs is not built |
| I5 | PARTIAL | Foot anchoring re-run on the four character exports of three bodies (e2e-01 standard and field, e2e-02, e2e-03) and the command's four synthetic cases (8 cases): 16 of 16 runs with the state hash and fingerprint of `docs/physics/benchmarks/feet.json` (`feet-part4.json`, P2 "Foot anchoring re-run") | PASS |
| I1 (C5) | PASS (number of failures not risen); the two failures unresolved | Gate with 2.0.0: C5 90 of 91. e2e-03 `reach` collar 0.0225 → 0.0169 (passes); e2e-02 `sit` layer 0.0207 (registry) → 0.0242 (fails; 1.0.0: 0.0290), localised to 14 added crossings over the thigh and belly; not fixable without lowering the correction or rebuilding Part II, both excluded (P2 "Part IV") | PASS as in Part III; e2e-02 `sit` still failing (pre-existing, worsened less than in Part III) |
| J3 (C10) | PASS | Mirror with 2.0.0: 379 of 384 (1.0.0: 382; DQS: 326). Blender's authoritative measure with 2.0.0: e2e-01 18 → 24, e2e-02 20 → 24, e2e-03 18 → **23** of 24 (Part III: 24, 24, 24): e2e-03 `P0` keeps 560 new pairs against 559, one finger pair that skinning creates and 2.0.0 leaves inside the hand; the mirror counts the reference as 560 and misses it (TE §8.5). 8 of the 10 `newIntersections` checks 2.0.0 fixes pass at exactly the reference. Historical records and the generator verdict unchanged | PARTIAL: improvement still measured (56 → 71 of 72 in Blender), but one authoritative check lost against Part III and the margins are zero |
| — (Part IV, animation) | — | Default stack run on every frame of the motion engine's reference track on three bodies (TE §8.9) | FAIL: not continuous on walking and `recover` |
| — (Part IV, scenario) | — | Reference cup scenario on the e2e-02 and e2e-03 rig exports: stops at `grasp-choice`, reported as failed (the hand 23.5–32.8 mm into the table in every variant the arm realises on e2e-02; cup 0.47 hand lengths across, outside 0.1–0.4) ([motion/README.md](../motion/README.md) "Limits") | FAIL on 2 of 3 bodies; PASS on e2e-01 |


## Part V follow-up

Stage III Part V (engine 0.3.0, contract 1.2.0) worked on H1 and H2 only, because the Part V brief made H1 a blocker for
the appearance work. The default stack is unchanged. Engineering record, not an acceptance.

| # | after Part IV | Part V evidence | status after Part V |
| --- | --- | --- | --- |
| H1 | FAIL for animation | Cause measured on the motion tracks: the default correction is continuous (bisected to 1e-8 of a frame), no pair switches at depth at the steepest points, and the gain of `skin-contact` 2.0.0 grows with its find–push iterations to 35 × the skin's motion. Experimental `skin-contact` 3.0.0 (volumetric, no iteration): continuous where bisected, gain ≤ 5.8, largest change per frame 17.36 / 10.37 / 9.31 mm against 25.85 / 17.48 / 12.95 mm, but it removes few intersections (track mean pairs 63.3 and 64.9 left against 2.0.0's 20.2 and 1.9) and passes C10 in the mirror 337 of 384 (2.0.0: 379), so it is not the default ([TEMPORAL.md](TEMPORAL.md) §9, [ADR-028](adr/ADR-028-volumetric-contact-and-safe-boundary.md)). Safe boundary for Part V: no corrective moves the head region (0 mm on every frame of the three tracks, unit test), and the `character-detail` engine reads no corrected positions (import test) | **FAIL for animation** (default stack unchanged); not blocking Part V |
| H2 | PARTIAL | The worst steps of the three tracks explained by vertex, corrective and mechanism (iteration gain; a 1.5–7.7 µm jump of `tension-relax` 2.0.0's edge-average divisor), with each corrective alone where it mattered (TE §9.1–9.2) | PASS for the measured worst steps; other frames not probed individually |
| H3 | PASS (one machine; fixtures and motion track on CI) | 3.0.0: no hidden state (forward and reverse evaluation bit-identical, fresh preparation identical; test) | unchanged |

## Round A follow-up

Engine 0.4.0, contract 1.3.0. A written H1 criterion applied to every stack, `skin-contact` 4.0.0 and `tension-relax`
3.0.0 as opt-in versions; the default stack is unchanged. Engineering record, not an acceptance
([TEMPORAL.md](TEMPORAL.md) §10, [ADR-028](adr/ADR-028-volumetric-contact-and-safe-boundary.md) amendment).

| # | after Part V | Round A evidence | status after Round A |
| --- | --- | --- | --- |
| H1 | FAIL for animation (default) | Criterion §10.1 (bisection continuous: shrinking, or below 1 µm; at 16 sub-steps share ≤ 0.25, path ≤ 2.5 × net, every sub-step's correction change ≤ its skin motion; relative gain ≤ 1; every frame step's change ≤ skin motion). Failing worst steps: default 7 of 8; `skin-contact` 3.0.0 3 of 7 (only `tension-relax` 2.0.0's µm jump); S4 (`tension-relax@3.0.0,skin-contact@4.0.0`) 1 of 7, e2e-01 frame 26, a hip-crease vertex, relative gain 1.60; S42 (S4 then `skin-contact@2.0.0`) 4 of 8, worst relative gain 40.5 at the groin; S42 with 4.0.0's clearance kept at crease skin (S42c0) 5 of 8 (the groin failure moves to other steps). Effectiveness: C10 mirror 379 / 337 / 380 / 380 / 380 (S42c0), Blender 71 / – / 71 / 71 of 72; track pairs below the default on all three tracks only for S42. The default stack's output is bit-identical to 5db5f42 (400 real-body poses compared, all DQS; Round F: 303 poses in each of linear, dual-quaternion and hybrid skinning, all identical; hash test) | **FAIL for every measured stack**; default unchanged |
| H2 | PASS for the measured worst steps | Every failing step named by vertex, partner and mechanism (§10.6) | PASS for the probed steps |
| H3 | PASS (one machine) | 4.0.0 and `tension-relax` 3.0.0: forward/reverse and fresh-preparation bit-identical (tests) | unchanged |
| Part V boundary | head never moved | 0 mm in the `head` region on every frame of every track for every stack; unit test over all `skin-contact` versions (*corrected in Round F:* that test could not fail, and 2.0.0 has no head rule; see below) | unchanged |

Round C (one bounded attempt, [TEMPORAL.md](TEMPORAL.md) §10.11, session scripts, nothing committed): with a smoothed
partner normal, two scratch stacks pass the H1 criterion at every probed step (7 of 7) and on every track, but fail
effectiveness (track pairs above 2.0.0's on all three; C10 mirror 378 and 379 with new `sit` folded-face failures).
The H1 row stays **FAIL for every committed stack**; default unchanged.

## Round F follow-up

Engine 0.4.0 (unchanged: the version is in every configuration fingerprint), contract 1.4.0. Round C's smoothed partner normal committed as the EXPERIMENTAL `skin-contact` 4.1.0
(opt-in by version, never the default), one bounded effectiveness attempt, and corrections from an independent
verification ([TEMPORAL.md](TEMPORAL.md) §10.12, [ADR-028](adr/ADR-028-volumetric-contact-and-safe-boundary.md) Round F
amendment). Engineering record, not an acceptance.

| # | after Round A / C | Round F evidence | status after Round F |
| --- | --- | --- | --- |
| H1 | FAIL for every committed stack | Default stack unchanged and bit-identical (§10.7). Experimental stacks that pass the criterion of §10.1 at every probed step (7 of 7) and on every track: `tension-relax@3.0.0,skin-contact@4.1.0` with `normalSweeps` 1 (the version's default) and with `normalSweeps` 2 (Round C's measurements; Round F reproduced three of the seven steps per stack, one per track, and the C10 mirror with the committed code and the real CLI, all equal; the tracks were not re-run). They are less effective than the default (track pairs 27.33 / 8 / 137.87 and 27.35 / 7.52 / 137.85 against 20.2 / 1.88 / 130.01; C10 mirror 379 and 378 with new `sit` folds). The effectiveness attempt found no stack that passes H1 and is at least as effective as 2.0.0; closest: 4.1.0 with `mobileClearance` 0.01 (6 of 7 steps; fails e2e-01 frame 27 and e2e-01's pairs) | **FAIL for every default stack**. PASS (H1 only) for the two experimental 4.1.0 stacks above, which are not candidates because they are less effective |
| H2 | PASS for the probed steps | The new failures are named by vertex and mechanism (groin torso vertex 12987 under a deeper push; forearm against upper arm at the elbow crease) | PASS for the probed steps |
| H3 | PASS (one machine) | 4.1.0: forward/reverse and fresh-preparation bit-identical, `normalSweeps` 0 equal to 4.0.0 bit for bit (tests, pinned hashes) | unchanged |
| Part V boundary | head never moved (test over all versions) | The Round A test could not fail (nothing reached its head triangle). New fixture: a forearm pressed into a head; `skin-contact` 3.0.0, 4.0.0 and 4.1.0, alone and (4.x) after `tension-relax` 3.0.0, move no head vertex, and the test fails when 3.0.0's or 4.x's head rule is removed. The default `skin-contact` 2.0.0 moves head vertices there (7.7 mm at 5 mm overlap) | head never moved by `tension-relax`, 3.0.0 and 4.x (tested); by 2.0.0 only where nothing presses into the head (every measured track frame). The boundary (`character-detail` reads no corrected positions) is unaffected |

## Round G follow-up

Engine 0.4.0 (unchanged), contract 1.4.0. The Part V safe-boundary sentence "no corrective moves the head" is replaced
by a precise one, and an opt-in `skin-contact` 2.1.0 pins the head ([TEMPORAL.md](TEMPORAL.md) §10.13,
[ADR-028](adr/ADR-028-volumetric-contact-and-safe-boundary.md) Round G amendment). Engineering record, not an
acceptance.

| # | after Round F | Round G evidence | status after Round G |
| --- | --- | --- | --- |
| Part V boundary | head never moved by `tension-relax`, 3.0.0 and 4.x; by 2.0.0 only where nothing presses into the head | What 2.0.0 does: no head rule; every vertex of both triangles of every new intersecting pair gets a need, spread 3 rings, and moves, whatever its body part. Measured: head fixture 7.73 / 12.59 / 21.26 mm at 5 / 10 / 20 mm overlap; C10 one of 96 poses (bench-05-muscular-female `reach`, 12 `neck01` vertices, 1.85 mm, base of the neck against the upper torso); tracks 0 mm. New: `skin-contact` 2.1.0 (EXPERIMENTAL, opt-in by version only) = 2.0.0 with head vertices pinned: head 0 mm on the fixture (0–20 mm, alone and after `tension-relax` 2.0.0) and on all 96 C10 poses; 2.0.0's bits on the thigh fixture, on the pressed-sheet fixture (recorded hash) and on 95 of 96 C10 poses (the one that differs is the pose above). The same head assertion fails for 2.0.0 and, by mutation, for 2.1.0 without its pin. Default configuration fingerprints unchanged (test) | The boundary holds for Part V: `character-detail` never consumes corrected positions (architecture test), so Part V output is unaffected by any stack. Head never moved by `tension-relax` and `skin-contact` 2.1.0, 3.0.0, 4.0.0, 4.1.0 (tested); the default 2.0.0 can move it (measured above). Making 2.1.0 the default is an **owner decision**, not made |

## Stage III Part VI (global stage 4) follow-up

Engine unchanged. Package X4 ran C10 in Blender 5.0.1, the authoritative measure, where only the mirror had measured
until then ([../production/BLENDER_VALIDATION.md](../production/BLENDER_VALIDATION.md)); the rows above are kept as
they were recorded. Engineering record, not an acceptance.

| # | before Part VI | Part VI evidence | status |
| --- | --- | --- | --- |
| G1 (morphology) | 16 bodies: three in Blender's authoritative C10, all 16 in the mirror | Blender's C10 on all 16 bodies with the default stack (Part IV, `tension-relax` and `skin-contact` 2.0.0): 326 → 378 of 384; Blender and the mirror agree on 15 of the 16 bodies (they differ at e2e-03 `P0`, the documented finger pair) | unchanged (PASS) |
| J3 (C10) | Blender: three e2e bodies, 71 of 72 with the default stack; the other stacks in the mirror only | the default stack's 71 of 72 on the e2e bodies reproduced; in Blender on the three e2e bodies: `skin-contact` 3.0.0 60 of 72, S4n1 71, S4n2 71, `skin-contact` 2.1.0 71. The rows are in `benchmarks/c10.json` (`blender`), written by `npx tsx scripts/blender-validation.mjs --write-c10` | unchanged (PARTIAL) |

**Engine 0.6.0** (contract 2.1.0, [ADR-051](adr/ADR-051-default-stack-and-opt-in-blend.md)) is a new default stack and an
opt-in blend of the corrections over time. Against the rows above:

| # | before engine 0.6.0 | evidence | status |
| --- | --- | --- | --- |
| H1 (transitions) | FAIL: the contact stage amplifies the motion of the skin, so the correction jumps from frame to frame on animation | the default is still solved per pose and fails 8 of 10 probed steps on whole motion tracks (TE §11.4). A blend of the corrections over time lowers the largest change per frame by about a third (12.96 → 8.88, 25.85 → 18.69 and 17.48 → 11.65 mm on e2e-01, e2e-02 and e2e-03) and passes the sub-frame part of the criterion, but none of the four candidates met the rule committed before the runs (TE §11.1, §11.2), so it was opt-in (`--temporal key-blend`; removed in 0.7.0) | **FAIL**, for the default and for the blend |
| H3 (determinism) | bit-identical on one machine; hashes of single correctives on fixtures repeated on CI | the whole default stack is pinned as well, for a pose and, blended, for a frame and a time between two frames (`tests/deformation-temporal.test.ts`, "determinism pin"), so CI repeats it on a second x86-64 machine. The same bits come out on Node.js 22 and 24, without AVX and FMA, and in V8's interpreter, for the pin and for four poses of real bodies (CA, "Equality across machines"). Another CPU architecture, and the real bodies on a second machine, are not covered | PASS (one machine; the pin on x86-64) |
| D4, E1 (joints) | the default corrects the hip and lower spine only | the default also corrects the shoulder and the thumb: the raised shoulder loses 13.7 to 24.5 % of its volume, not 27.9 to 42.6 % (16 bodies, CO "The default stack of engine 0.6.0"). Elbow, wrist, fingers and knee have no volume correction in the default, and the hip volume lost to contact (e2e-02 `sit` −11.2 %) is unchanged | PARTIAL |
| Part V boundary (head) | `skin-contact` 2.0.0 moved head vertices on 1 of 96 C10 poses, by 1.85 mm | no stage of the default moves a head vertex: 0 on all 96 C10 poses and on every frame of the three motion tracks | closed for the default; 1.0.0 and 2.0.0 stay selectable without a head rule |
| J3 (C10) | Blender: three e2e bodies 71 of 72; mirror 379 of 384 | Blender 72 of 72 on the e2e bodies and 381 of 384 on all sixteen (378 before; `benchmarks/c10-part6.json`); mirror 381 of 384 with the same verdicts; no check lost. The three that fail are on bench bodies and failed before: bench-02 `walk` smallest edge, bench-05 and bench-06 `reach` folds (CO "What still fails") | PASS for the e2e bodies |

**Engine 0.7.0** (contract 2.2.0, [ADR-052](adr/ADR-052-correction-within-a-budget-of-the-motion.md)): on a track the
correction changes only within a budget of the motion of the skin near each vertex, and the thumb stage works on
stretched skin only. Against the rows above:

| # | with engine 0.6.0 | evidence | status |
| --- | --- | --- | --- |
| H1 (transitions) | FAIL, for the default and for the blend | the default (`temporal: 'path-envelope'`) meets every clause of the rule committed before the runs (TE §11.1) on every frame of the three motion tracks: the largest change per frame falls from 12.96, 25.85 and 17.48 mm to 8.00 mm (e2e-01, e2e-02, e2e-03), pairs, depth and folds are not above the default of 0.5.0, the criterion of TE §10.1 holds at all 40 probed steps, the change stays below the motion of the skin on every step, and no vertex jumps while the skin near it stands still (TE §12.9; `benchmarks/motion-track-part6b.json`). Large steps are smaller, hardly fewer (TE §12.9). Contact between two frames is not solved (TE §12.6). On a fourth motion, outside the rule, one clause misses: the mean depth is 0.006 % above the yardstick (TE §12.10). `--temporal per-pose` fails as before | **PASS** for the default, on these three tracks |
| H2 (named transitions) | PASS for the probed steps; `tension-relax` 2.0.0 jumps by 1.5 to 7.7 µm | nothing is solved between two frames of a track, so the jump cannot occur there; poses solved one by one still have it | PASS on a track |
| H3 (determinism) | the default stack pinned for a pose and, blended, for a track | the envelope is pinned too, with the same bits on Node.js 22 and 24, without AVX and FMA, and in V8's interpreter, there and at the fastest step of e2e-03; any order, a cold start and a frame made alone give the same bits (`tests/deformation-track.test.ts`, `tests/path-envelope.test.ts`) | PASS (one machine; the pin on x86-64) |
| J3 (C10) | Blender 72 of 72 on the e2e bodies, 381 of 384 on all sixteen; mirror 381 | the same counts of checks and the same three failures, in Blender and in the mirror (`benchmarks/c10-part6b.json`, `benchmarks/joint-volume-part6b.json`); 81 of the 192 counts of folds and pairs equal their limit, 25 with 0.6.0 (CO "Engine 0.7.0") | PASS for the e2e bodies |
| I1 (C5 gate) | 89 of 91 | the same 91 values, one by one (P2 "Default stack of engine 0.7.0"; `benchmarks/part2-gate-part6b.json`) | unchanged; 91 of 91 with garment fit 1.1.0 |
