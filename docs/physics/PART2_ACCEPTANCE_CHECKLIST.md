# Stage III Part II — acceptance checklist

Stage III Part II is work inside global stage 4.

Every acceptance criterion of the Part II brief (§22 A–G), one row each, and the internal Stage 2 (global stage 3)
boundaries (§19).

> **Since engine 0.3.0 (Stage III Part VI).** This page is the record of Part II as it was accepted at commit `f9dfa6f`:
> its numbers, test names and versions are those of engine 0.2.0, and the JSON files it cites held them then. The files
> now hold the measurement of engine 0.3.0. What changed since: > > | row | Part II | now | evidence | > | --- | --- |
--- | --- | > | B3, collar cases | e2e-03 FAILS C5; e2e-02 has no test of its own | PASS | `regressions` › 'collar of
e2e-03 in `reach`: …', 'collar of e2e-02: …' | > | B4, accuracy of the measurement | NOT VERIFIED | PASS |
`tests/physics-garment-projection.test.ts` › 'counts the vertices a brute-force search over every triangle counts' | > |
B6, all generated characters | FAIL | PASS (measurement) | `regressions` › 'C5 gate checks failing: 27 as handed over,
none after the fit' | > | C2, C3, inner layer through outer | FAIL | PASS (`sit` 0.71 % of at most 2 %) | `regressions`
› 'inner layer through outer on e2e-02: …' | > | C4, self-collision | NOT VERIFIED; general self-collision DEFERRED |
folds that make C5 count a defect: PASS; general self-collision stays DEFERRED |
`tests/physics-garment-projection.test.ts` | > | C6, stability between frames | DEFERRED (Part IV) | a frame of a motion
is placed from the frame before it, so a held pose holds the cloth; no check fails in any frame of four measured motions
| GB `cases[g6-…]` to `cases[g9-…]`, `tests/physics-garment-pipeline.test.ts` › 'the frames of a motion' | > | D5,
equipment and garments | FAIL in benchmark g4 `sit` | PASS | GB `cases[g4-combined].qc.failed` is empty | > | F7, G4 |
resume of a jointed part and diagnostics NOT VERIFIED | PASS | `equipment`, `tests/physics-garment-diagnostics.test.ts`
|

**Status values.**

- **PASS** — tested or measured, with the evidence named in the row.
- **FAIL** — measured, and the criterion is not met.
- **NOT VERIFIED** — not tested. Never counted as a pass.
- **DEFERRED** — outside Part II; the row names what it waits for.

A row can carry two statuses when the criterion has two parts with different evidence; both are given.

**Evidence keys.**

- GR — [benchmarks/garment-regressions.json](benchmarks/garment-regressions.json);
- GB — [benchmarks/garment.json](benchmarks/garment.json);
- FT — [benchmarks/feet.json](benchmarks/feet.json);
- REG — [PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md) (row numbers and test keys T1–T13, R1–R3);
- REP — [PART2_IMPLEMENTATION_REPORT.md](PART2_IMPLEMENTATION_REPORT.md) (section numbers).

Test files are named in full the first time; `garment` = `tests/physics-garment.test.ts`, `pipeline` =
`tests/physics-garment-pipeline.test.ts`, `equipment` = `tests/physics-equipment.test.ts`, `feet` =
`tests/physics-feet.test.ts`, `regressions` = `tests/physics-garment-regressions.test.ts`.

**Verdict.** Part II is **not complete** by §22. Counts over the 47 criteria:

- 31 PASS;
- 7 PASS with a second part that is NOT VERIFIED or DEFERRED (C6, D2, D4, E6, F6, G3, G4);
- 2 with a PASS part and a FAIL part (B3, D5);
- 3 FAIL (B6, C2, C3);
- 4 NOT VERIFIED (A6, B4, C4, G7; the general self-collision part of C4 is DEFERRED).

## A. Architecture

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| A1 | Existing Part I architecture is extended rather than duplicated | PASS | New code under `src/engines/physics/garment/`, public through `src/engines/physics/index.ts`. It reuses Part I's `canonicalJson`/`sha256` (fingerprints), `simulate()` and the Rapier adapter (equipment dynamics, foot anchors), `QC_THRESHOLDS` (garment QC) and the cloth material type. Part I's `JointSchema` is extended with `window`. `tests/architecture.test.ts` › 'has no runtime import cycles between files' (local run, REP §5). REP §6 |
| A2 | Body-to-garment collision has a stable public contract | PASS | `BodyCollisionSchema`, `BODY_REGIONS`, `RegionParamsSchema` in `src/engines/physics/garment/contracts.ts`, versioned `fae.physics.garment/1`. `garment` › 'names the anatomical regions the brief lists, each with parameters of its own', 'keeps penetration tolerance, margin, thickness, contact offset, render separation and clearance apart' |
| A3 | Garment layer relationships have a stable public contract | PASS | `LayerRelationSchema`, `LAYER_CLASSES`, `resolveLayers`. `garment` › 'orders garments by explicit relations and by class, never by where the meshes are', 'refuses to guess: two garments of one class with no relation, a cycle, an unknown garment' |
| A4 | Equipment attachment has a dedicated public contract | PASS | `EquipmentAttachmentSchema`, `ATTACHMENT_REGIONS` (`EQUIPMENT_VERSION` 1.0.0). `equipment` › 'fills every field the brief asks for with a stated default', 'covers the regions of the brief; hand-held is an interface without a grasp' |
| A5 | Foot anchoring has a reusable public contract | PASS | `FootContactSchema`, `FOOT_STATES`, `plantedIntervals`, `withFootAnchors` (`FOOT_CONTACT_VERSION` 1.0.0). `feet` › 'the contract has defaults for detection, anchor, release and ground'. `pullFraction` is RESERVED, not enforced |
| A6 | The interfaces remain compatible with future Part III–VI work | NOT VERIFIED | Compatibility can only be shown when Parts III–VI consume them. What exists: the body surface is updated in place per pose; the result is renderer-independent (`toRenderer`); hand-held regions and kinematic attachments are interfaces; the foot contract is meant for Part IV |

## B. Body and clothing contact

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| B1 | The original C5 cuff cases are reproducible and tested | PASS (reproduced and tested); the defect is **not fixed** | e2e-01 and e2e-01-field, seven poses: hand skin inside the cuff (`contactInside`, internal Stage 2 report-only) in every pose, 10 vertices 39.24 mm in `present` (e2e-01) before, 11 vertices 39.34 mm after. The internal Stage 2 count was 15 vertices; the count differs (REG). `regressions` › 'cuff contact on e2e-01 (hand skin inside the cuff, an internal Stage 2 report-only measure) is not claimed fixed'. The fit does not move skin |
| B2 | The original C5 hip case is reproducible and tested | PASS | e2e-03 `stand`: `contactInside` 149 vertices 8.68 mm as exported (internal Stage 2: 134; 149–168 up to 9.1 mm) → 1 vertex 3.28 mm (G12, experimental); C5 4.49 % → 1.12 % (pass). `regressions` › 'hip and sleeve pokes on e2e-03 (stand): failing as handed over, passing after'; R2 SKIPPED without exports. GR `e2e-03`/`stand` |
| B3 | The original C5 collar case is reproducible and tested | e2e-03 collar: PASS (reproduced and tested), the check still **FAILS** C5; e2e-02 collar: NOT VERIFIED as a dedicated case | e2e-03 `reach`: 2.81 % → 2.25 % against 2 %, `regressions` › 'remaining failure 1 (collar): e2e-03 reach 2.81 % → 2.25 % against 2 % — improved, still failing, G05 fails'. e2e-02: the `neck01` pokes are in GR (1–2 vertices per pose as exported, sportsuit 0 % after), covered only by the item-level check of T1; no test asserts the neck alone |
| B4 | Skin-to-clothing penetration is measured accurately | NOT VERIFIED | The internal Stage 2 definition is reimplemented unchanged (`src/engines/physics/garment/measure.ts`) and the limits are asserted unchanged. No test compares it with an independent reference. The counts are close to but not equal to the internal Stage 2 ones (e2e-02 `sit` layer 117 against 124 vertices, 36.80 against 36.8 mm) and the difference is not explained in the sources |
| B5 | Collision proxies no longer prevent the required garment clearance | PASS | Garment contact uses the posed skin surface, not Part I's capsules; contact offset 0.5 mm per region. G03 (cloth–body penetration ≤ 2 mm) passes in 35 of 35 poses (GR `qc`). `garment` › 'removes it: no covered skin through the cloth, no particle under its contact offset' |
| B6 | The solution works across the generated character set | **FAIL** | Five characters: failing C5 checks 27 → 2; e2e-01, e2e-01-field, e2e-01-helmet pass after; e2e-02 (`sit` layer, 2.07 %) and e2e-03 (`reach` collar, 2.25 %) still fail. `regressions` › 'C5 gate checks failing: 27 as handed over, 2 after the fit — and those two are recorded as failing' |
| B7 | No C5 threshold has been weakened | PASS | Every check in GR has limit 0.02; `regressions` › 'were measured with this engine version and the unchanged internal Stage 2 limits'; `garment` › 'uses the existing thresholds, unchanged' |

Beside these criteria, not one of them: uncovered skin inside a garment (`contactInside`, the report-only measure
behind G12) rises on three garments after the fit (for example e2e-02 worksuit 24 → 63 vertices over seven poses)
while it falls on e2e-03 (167 → 9; the hip case 149 → 1 of it). It is not a gate and is not counted above;
visibility NOT VERIFIED, cause not investigated ([PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md)).

## C. Multi-layer clothing

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| C1 | Inner and outer garments have explicit layer relationships | PASS | Order from an explicit relation, else the class, never mesh positions; GR `runs[].system.layerOrder`. `garment` › 'takes the order of the dressed character from its stated relations' |
| C2 | Inter-layer collision works | **FAIL** | Synthetic: `garment` › 'removes it: the jacket is raised over the shirt and the shirt over the skin' passes. e2e-02: over the limit in `stand`, `sit`, `present` as exported, in `sit` only after (2.07 % against 2 %). `regressions` › 'inner layer through outer on e2e-02: over the limit in stand, sit and present as handed over, in sit after' |
| C3 | The original 124-vertex / 36.8 mm layer-intersection case is addressed | **FAIL** | e2e-02 `sit`: 6.92 % (117 of 1691, 36.80 mm) → 2.07 % (35 of 1691, 35.04 mm), limit 2 %. Improved, still failing (G06). `regressions` › 'remaining failure 2 (inner layer through outer): e2e-02 sit 6.92 % → 2.07 % against 2 % — still failing, G06 fails'. Waits for room on the body side (Part III, as G04 states); that correctives resolve it is NOT VERIFIED |
| C4 | Self-collision works without excessive false contacts | NOT VERIFIED; general self-collision DEFERRED | Self-contact is handled only between sheets over two facing body parts (gap bounds, `facingFaces`); `garment` › 'where an arm leaves less room than the cloth needs, the cloth stays out of both and the zone is reported'. A fold over a fold of the same sheet is not simulated: DEFERRED to a dynamic garment solve that no Part schedules yet. False contacts between adjacent triangles: not tested |
| C5 | Layer ordering remains deterministic | PASS | Order from relations and classes only; `garment` › 'orders garments by explicit relations and by class, never by where the meshes are', 'refuses to guess: two garments of one class with no relation, a cycle, an unknown garment'; G13 in 35 of 35 poses (GR) |
| C6 | Cuffs, collars and overlapping garments remain stable | PASS per pose; between frames DEFERRED (Part IV) | Per pose: G02 converged and settled and G13 repeatable in 35 of 35 poses (GR); `garment` › 'a collar-like edge and a cuff-like edge: the open ends of both layers end up in order', 'keeps the hems stable: a border particle moves no further than the cloth beside it'. Between frames: no temporal coherence; g6 pop 16.11 mm (GB `cases[g6-sequence].popM`, experimental) |

## D. Equipment

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| D1 | A dedicated equipment attachment API exists | PASS | `EquipmentAttachmentSchema`, `seatPart`, `attachmentWorld`, `attachmentDynamics` (`src/engines/physics/garment/equipment.ts`); `equipment` › 'takes every attachment method per piece of equipment' |
| D2 | The wrist device no longer penetrates clothing in the original `present` case | PASS (physics measurement); in a render NOT VERIFIED (Part VI) | e2e-01-field `present`: 1 vertex 3.15 mm → none; G10 and G11 pass. `regressions` › 'wrist device in `present` (e2e-01-field): 1 vertex 3.15 mm in the suit as handed over, clear after'; R1 SKIPPED without exports |
| D3 | The belt radio remains free of unintended contact in all seven original poses | PASS | Clear in 7 of 7 before and after, `liftM` 0. `regressions` › 'belt radio (e2e-01-field): clear in all seven poses, before and after, and never lifted off its seat' |
| D4 | Equipment does not jitter, drift or detach unexpectedly | PASS on a synthetic moving frame; on an animated character NOT VERIFIED (Part IV). *Update (Part VI close-out):* PASS on a walking body: a 0.25 kg part on the belt stays within 0.003 mm (`feet` › 'a walk on the ragdoll') | 0.25 kg part, hip frame swinging, then 6 m/s reversals: drift ≤ 0.0017 mm walking (session measurement). `equipment` › 'fixed, spherical and revolute mounts hold: no drift, no detachment', 'a fixed mount comes to rest without jitter', 'holds under violent motion (6 m/s reversals) and does not tunnel off its anchor', 'a part that may not come off never does, whatever the force' |
| D5 | Equipment-to-garment interaction is validated | PASS on e2e-01-field and the synthetic cases; **FAIL** in benchmark g4 `sit` | e2e-01-field, four parts, 7 poses: G10 and G11 pass (GR). Synthetic: `equipment` › 'both: the cloth is pressed down and the part lifted by what remains', 'a covered part: the garment stated to pass over it is raised over it'. g4 (a part on the outer layer of e2e-02): `sit` G10 and G11 fail, the thigh folds into the hip box (GB `cases[g4-combined].qc.failed`) |

## E. Foot stability

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| E1 | P02 is reproduced and tested | PASS | FT original: P02 fails on e2e-01-standard, e2e-01-standard-field, e2e-02-tall-heavy (resting 5.16 mm). `feet` › 'P02: e2e-01-standard sinks past 5 mm as handed over, and stays above ground when anchored' (fixture); `regressions` › 'P02 failed on three bodies and P10 on one as handed over; with anchors no P check fails on any' |
| E2 | The approximately 5 mm penetration is addressed | PASS | Anchored: resting 0.12–0.19 mm on all four bodies (FT `runs[anchored].P02`) |
| E3 | P10 is reproduced and tested | PASS | FT original: e2e-03-senior-petite planted slide 12.5 mm (left foot 3.09 mm/s). `feet` › 'P10: e2e-03-senior-petite creeps past 10 mm as handed over, and holds when anchored' (fixture) |
| E4 | The original foot drift is addressed | PASS | Anchored: P10 1.1 mm on e2e-03; 0.9–1.1 mm on all four bodies (FT) |
| E5 | Planted-foot behaviour is stable | PASS (standing, 4 s, four bodies) | Anchored runs: `failed` empty on all four bodies (FT); `feet` › 'are windowed spherical joints made where the foot is, two per planted foot, with contact left on' |
| E6 | Walking and foot release are not broken | PASS on the synthetic step; walking on a generated ragdoll NOT VERIFIED (Part IV). *Update (Part VI close-out):* PASS for a driven 1.2 m walk on three generated ragdolls (F01–F03); the legs are driven, a balancing walk stays NOT VERIFIED | Step: F01, F02 (0.57 mm), F03 (0.14 mm), P02, P04 pass (FT `cases[foot-step]`); `feet` › 'a foot the animation lifts is let go, follows its track and is anchored again where it lands'. Part I P10 reads the stride as 300 mm with and without anchors (P10 compares every low, slow sample with the first; unchanged) |
| E7 | No threshold has been weakened | PASS | `feet` › 'are those of Part I'; FT `thresholds` asserted equal to `QC_THRESHOLDS` by `regressions` › 'were measured with this engine version and the Part I thresholds'. P04 now measures a windowed joint only inside its window (the threshold is unchanged) |

## F. Integration

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| F1 | Physics remains opt-in | PASS | Mode `disabled` unless asked for. `pipeline` › 'is disabled unless a mode is asked for', 'a disabled run reads, solves and writes nothing', 'does nothing by default and says so; refuses an unknown mode'; manifest `required: false` |
| F2 | Default production behaviour remains unchanged | PASS | `pipeline` › 'no production code reaches the garment engine', 'refuses production use: from the environment, without the project’s opt-in, for protected productions, and while no stage consumes it'. `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false. `git diff 0e46a1e f9dfa6f -- src/pipeline projects` is empty |
| F3 | Character identity and existing contracts remain intact | PASS | No character code or contract changed: `git diff 0e46a1e f9dfa6f -- src/engines/character` is empty. The garment engine writes only under `output/_physics/`; the Blender export is read-only on the character (the `.blend` is not saved). Garment fingerprints ignore the character's name and appearance id (`pipeline` › 'do not change with appearance: the character’s name, a material’s description, the run mode') |
| F4 | Cache fingerprints account for physical simulation inputs | PASS | `pipeline` › 'change with every physical input', 'change with a worn part, with where it is and with its attachment contract'; `equipment` › 'the attachment is part of the fingerprint: another behaviour is another result'; `feet` › 'the anchors are part of the fingerprint' |
| F5 | Incremental invalidation works | PASS | One result per character, pose and fingerprint. `pipeline` › 'a changed physical input is solved again; the old result stays and is not used', 'never trusts a stale or damaged file: another version, another fingerprint inside, broken JSON'; second benchmark run reused every pose (GB `cache.hitRate` 1) |
| F6 | Three.js and Blender integration boundaries remain renderer-independent | PASS (the boundary); consumption by a renderer DEFERRED (Part VI) | Result in the rig's space (m, +Z up); conversion only in `src/engines/physics/garment/convert.ts` (three: +Y up; blender/cycles: as is). `garment` › 'keeps the result renderer-independent and converts in one place'. No renderer consumes it yet |
| F7 | Existing grasp and animation systems have not been replaced | PASS | Hand-held regions are an interface only, no grasp (`equipment` › 'covers the regions of the brief; hand-held is an interface without a grasp'). `f9dfa6f` changes only the physics engine, its CLI, tests and benchmark JSON; `git diff 0e46a1e f9dfa6f -- src/engines/character src/engines/render src/pipeline` is empty |

## G. Quality and reproducibility

| # | criterion | status | evidence |
| --- | --- | --- | --- |
| G1 | All new tests pass | PASS (local run); CI: REP §4 | 104 new tests in 5 files at `f9dfa6f` (105 with the `contactInside` regression test added later); local `npm run check`: 832 passed before the margin/swept change, 90 files, 833 tests at `f9dfa6f`; after the documentation commits 91 files, 841 tests, none skipped (REP §5). Three export-dependent tests are SKIPPED without the exports, for example in CI; a skipped test is not a pass |
| G2 | Existing tests pass | PASS (local run); CI: REP §4 | The 729 Part I tests are inside the local count (729 + 104 = 833) |
| G3 | Determinism is validated | PASS on one machine; across machines NOT VERIFIED | G13 in 35 of 35 poses (GR); `garment` › 'is repeatable: the same input twice gives the same positions bit for bit, in a new solver too'; `equipment` › 'is deterministic'. REP §16 |
| G4 | Checkpoint/resume is validated | PASS (foot anchors); jointed equipment parts NOT VERIFIED | `feet` › 'two runs agree bit for bit, and a run resumed on either side of a window boundary ends in the same state' (steps 120 and 312). The garment fit has no time state; checkpoint/resume of a jointed equipment part: NOT VERIFIED |
| G5 | Performance is measured | PASS | GB (six cases: mean, median, p95, peak RSS, contacts, sweeps, cache hits, stability); FT `wallMs`. Garment self-collision is not measured separately (not simulated). REP §15 |
| G6 | CI is reported accurately | PASS | Read from GitHub check runs. `0e46a1e`: static-and-unit success, integration-render success, draft-film **skipped**. `f9dfa6f`: static-and-unit success, integration-render success, draft-film **skipped** (run 48875602885; REP §4). A skipped job is not a pass. The CI results of the documentation commits after `f9dfa6f` are in the session's final report, not here |
| G7 | Documentation reflects actual implementation | NOT VERIFIED | No test checks content against code. `tests/docs.test.ts` checks only that links and repository paths resolve |
| G8 | No prohibited licence or paid dependency was introduced | PASS | `package.json` unchanged between `0e46a1e` and `f9dfa6f`; no new dependency; Rapier 0.21.0 (Apache-2.0) stays; Blender 5.0.1 only for export, not linked ([TECHNOLOGY_AUDIT.md](TECHNOLOGY_AUDIT.md)) |
| G9 | No ARCHIVE 001–003 or `projects/` content was modified | PASS | `git diff 0e46a1e f9dfa6f -- projects` is empty; protected productions are refused by `resolveGarmentMode` (`pipeline` › 'refuses production use: …') |

## Internal Stage 2 acceptance boundaries (§19)

| boundary | status after Part II | evidence |
| --- | --- | --- |
| C1 and C4 were previously passing | unchanged; not re-measured in Part II. No character code changed | `git diff 0e46a1e f9dfa6f -- src/engines/character` is empty |
| C5 remains a technical failure | **yes**: 2 of 91 checks still fail (e2e-03 `reach` collar, e2e-02 `sit` layer). Definition and limits unchanged | REG |
| C10 remains a technical failure | **yes**: unchanged, not re-measured (18/24 poses on four runs, 20/24 on one, internal Stage 2) | REG § C10 |
| C7, C11 and C15 are reserved for the owner | **yes**: not reviewed or accepted in Part II | — |
| Internal Stage 2 has not been accepted | **not accepted** | — |
| Internal Stage 2 has not been frozen | **not frozen** | — |
| Claim that all internal Stage 2 quality gates pass | **not claimed**: they do not all pass | — |
| S3-2, S3-3, S3-4 technical status (allowed to update with measured evidence) | S3-2 and S3-3: open — improved, not resolved. S3-4: technical fix measured, opt-in, not drawn in production | REP §22 |
| P02 and P10 technical status (allowed to update with measured evidence) | pass on all four bodies with anchors (opt-in); without anchors the Part I failures remain | FT |
| Unrelated dependencies | S3-1, S3-5 to S3-9 unchanged | REP §22 |
| Physics opt-in, disabled by default; no production render, approved project or ARCHIVE 001–003 uses it | **yes** | F1, F2, G9 |
| DQS not enabled globally; no Part III skinning decision | **yes** | REP §13 |
| Rapier 0.21.0 stays the solver | **yes** | G8 |
