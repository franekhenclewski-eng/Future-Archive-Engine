# Stage III Part II — implementation report

Stage III Part II is work inside global stage 4.

Garment–body contact engine: body–garment collision, multi-layer clothing, equipment attachment and foot anchoring,
built on the Part I physics engine (`src/engines/physics/`). The sections follow the 24 items of the final report
the Part II brief asks for (§23).

> **Since engine 0.3.0 (Stage III Part VI).** This page is the report of Part II as it was delivered (engine 0.2.0,
> commit `f9dfa6f`). Its numbers, versions, test names and open items are those of that commit. The two C5 checks it
> reports as failing, the cuff, the pop between frames, the benchmark g4 failure and the reserved contract fields
> (`pullFraction` and others) are closed since; the update is at the top of
> [PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md).

**Status in one line.** Implemented and opt-in, disabled by default. Two C5 checks still fail. Internal Stage 2
(global stage 3) is not accepted and not frozen.

**Evidence rules.** Every number below comes from a committed JSON file (key given), a test (file and name given) or
the implementing session's measurements (marked "session measurement, not in a committed file"). A skipped test is
not a pass. Untested items are NOT VERIFIED; items outside Part II are DEFERRED with what they wait for.

Abbreviations for the committed measurement files:

- GR — [benchmarks/garment-regressions.json](benchmarks/garment-regressions.json) (five characters × seven poses);
- GB — [benchmarks/garment.json](benchmarks/garment.json) (six benchmark cases);
- FT — [benchmarks/feet.json](benchmarks/feet.json) (four bodies and synthetic cases).

## 1. Executive summary

- **What Part II adds.** A per-pose garment fit on the posed skin of a generated character (`GarmentFit`), 18
  anatomical regions, explicit layer order, eight fabric presets, an equipment attachment contract with
  cloth–equipment priorities and jointed-part dynamics, a foot contact contract with time-windowed ground anchors,
  run modes (disabled by default), fingerprints and a result cache, garment QC G01–G13 and foot checks F01–F03 beside
  the unchanged P01–P15, and a renderer conversion layer.
- **C5.** On the five generated e2e characters in seven poses, failing C5 gate checks fall from **27 as exported to 2
  after the fit** (GR; `tests/physics-garment-regressions.test.ts` › 'C5 gate checks failing: 27 as handed over, 2
  after the fit — and those two are recorded as failing'). **Two still FAIL:** the e2e-03 `reach` collar (2.81 % →
  2.25 %, limit 2 %) and the e2e-02 `sit` inner layer through outer (6.92 % → 2.07 %, limit 2 %). C5 remains an
  internal Stage 2 technical failure.
- **Equipment.** The wrist device of e2e-01-field in `present` goes from 1 vertex 3.15 mm inside the suit to clear.
  The belt radio is clear in all seven poses before and after, and is never lifted.
- **Feet.** With anchors, no P check fails on the four generated bodies (P02 failed on three and P10 on one as handed
  over; FT).
- **A measure the fit made worse.** Uncovered skin inside a garment (`contactInside`, the internal Stage 2 report-only
  measure behind G12) falls from 275 to 193 vertices over the 35 poses only because it falls on e2e-03 (167 → 9; the hip
  case 149 → 1 of it). It rises on the three other garments that have any: the worksuit (e2e-02 24 → 63,
  e2e-01-helmet 16 → 41), the casual suit (e2e-01 33 → 37, e2e-01-field 33 → 40) and the e2e-02 sportsuit
  (2 → 3). Whether this is visible is NOT VERIFIED; the cause was not investigated
  ([regression report](PART2_REGRESSION_REPORT.md)).
- **Not done.** No renderer draws the fitted garments (NOT VERIFIED in a renderer, Part VI). C10 is unchanged
  (Part III). Production use is refused while `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false.
- **Boundaries.** Thresholds were not weakened. Internal Stage 2 is not accepted or frozen; C7, C11 and C15 are not
  accepted. Not all internal Stage 2 gates pass. Rapier 0.21.0 stays the solver. No new dependency.

## 2. Starting and final commit hashes

| commit | what |
| --- | --- |
| `0e46a1e` | starting point: Stage III Part I (physical foundation engine) |
| `f9dfa6f` | Part II code, tests and committed measurements, on top of `0e46a1e` |
| `d50f340`, `f70a97d`, `3d2193e`, `508fa07`, `709a192` | this documentation, the global resource registry and their verification corrections |
| the commit that adds this row | real-input checks for seven resources, final wording corrections (its own hash cannot be written into it) |

## 3. Branch and GitHub synchronization status

- Branch `claude/modest-carson-vnzd41`. Part II is committed on top of Part I. It is not merged into `main`; `main`
  is untouched.
- `f9dfa6f` is 133 commits ahead of `origin/main` and 0 behind (`git rev-list --left-right --count
  origin/main...f9dfa6f`; Part I's `0e46a1e` was 132 ahead). By the local remote-tracking ref
  `origin/claude/modest-carson-vnzd41`, `f9dfa6f` and the documentation commits after it are on the remote branch.
  These counts come from local refs; they were not re-fetched from GitHub.
- Webhooks remain unverified.

## 4. CI status

| commit | static-and-unit | integration-render | draft-film |
| --- | --- | --- | --- |
| `0e46a1e` (Part I) | success | success | **skipped** (not executed; a skipped job is not a pass) |

CI result for `f9dfa6f` (Part II code and tests):

| commit | static-and-unit | integration-render | draft-film |
| --- | --- | --- | --- |
| `f9dfa6f` (Part II) | success | success | **skipped** (not executed; a skipped job is not a pass) |

Read from GitHub (`gh api repos/…/commits/f9dfa6f…/check-runs`): static-and-unit ran 21:05:42–21:08:47Z and
integration-render 21:08:49–21:12:47Z on 2026-12-11, in workflow run 48875602885.

CI for the documentation commits after `f9dfa6f`, read from GitHub the same way. A cancelled job was stopped by a
later push and is not a pass:

| commit | static-and-unit | integration-render | draft-film |
| --- | --- | --- | --- |
| `d50f340` | cancelled | cancelled | cancelled |
| `f70a97d` | success | cancelled | cancelled |
| `3d2193e` | cancelled | cancelled | cancelled |
| `508fa07` | success | success | **skipped** |
| `709a192` | success | success | **skipped** |

Three tests in `tests/physics-garment-regressions.test.ts` re-run the engine on the real dressed exports. CI has no
exports (`output/_physics/dressed/*.json` needs Blender and the generated characters), so these three are skipped
there. A skipped test is not a pass.

## 5. Test count and test results

All counts are from local `npm run check` runs (typecheck, prettier, vitest) in the implementing session, not from CI.

| run | files | tests |
| --- | --- | --- |
| Part I baseline | 85 | 729 passed |
| Part II code and tests, before the collision-margin and swept-test change | 90 | 832 passed |
| final local run recorded in the `f9dfa6f` commit message ("Local run: 90 files, 833 tests") | 90 | 833 (the margin/swept change adds one test) |
| final local run after the documentation commits (adds `tests/resources.test.ts`, 7 tests, for the resource registry, and one regression test for `contactInside`), dressed exports present | 91 | 841 passed, none skipped |

New test files (729 + 104 = 833):

| file | tests | what it covers |
| --- | --- | --- |
| `tests/physics-garment.test.ts` | 29 | contracts, regions, body surface, body–cloth collision, layers, mesh binding, garment QC, renderer conversion (synthetic geometry) |
| `tests/physics-garment-pipeline.test.ts` | 16 | run modes, isolation from production code, fingerprints, result cache, benchmark harness, CLI |
| `tests/physics-equipment.test.ts` | 22 | attachment contract, part against cloth, jointed parts on a moving frame |
| `tests/physics-feet.test.ts` | 21 | foot states, anchors, the sinking mechanism, P02/P10 regressions on fixtures, release, determinism and resume |
| `tests/physics-garment-regressions.test.ts` | 16 | the committed measurements (13 always run); 3 re-run the engine on real exports and are SKIPPED without them |

The sources do not record whether the three export-dependent tests ran or were skipped in the `f9dfa6f` local run.
In the documentation check, in a container where `output/_physics/dressed/*.json` exists,
`npx vitest run tests/physics-garment-regressions.test.ts` ran all 16 tests of the file, the three re-runs included:
16 passed, none skipped. With the `contactInside` test added later the file has 17; a later run there: 17 passed,
none skipped.
Fixtures: `tests/fixtures/physics/ragdoll-hold-e2e-01-standard.json` and
`tests/fixtures/physics/ragdoll-hold-e2e-03-senior-petite.json`.

## 6. Architecture changes

- **New folder** `src/engines/physics/garment/` (21 modules) and the files `src/engines/physics/foot-contact.ts`,
  `src/engines/physics/foot-run.ts` and `src/engines/physics/blender/export_dressed.py`. Module map and data flow:
  [ARCHITECTURE.md](ARCHITECTURE.md).
- **Part I files extended, not replaced:**
  - `contracts.ts`: `JointSchema.window` (time-windowed fixed or spherical joints);
  - `adapters/rapier.ts`: windowed joints created and removed while stepping, kept in the snapshot;
  - `qc.ts`: `jointMetrics` measures a windowed joint only inside its window, against the anchor made at
    activation (P thresholds unchanged);
  - `index.ts` (Part II exports), `manifest.ts` (engine 0.1.0 → 0.2.0), `src/cli/physics.ts` (commands `dressed`,
    `garment`, `garment-bench`, `feet`).
- **Reuse of Part I.** The garment fingerprint uses Part I's `canonicalJson` and `sha256`; equipment dynamics and
  foot anchors run through Part I's `simulate()` and Rapier adapter; garment QC takes its penetration threshold from
  Part I's `QC_THRESHOLDS`; garment materials refer to the Part I cloth material type.
- **Boundaries.** Within the repository, the new modules import only the physics engine itself and `src/core/`
  (`style`, `delivery`, `paths`). The public entry is `src/engines/physics/index.ts`.
  `tests/architecture.test.ts` checks the import boundaries and 'has no runtime import cycles between files'.
- **Untouched.** `git diff 0e46a1e f9dfa6f` is empty for `src/engines/character`, `src/engines/render`,
  `src/engines/qc`, `src/pipeline`, `projects/` and `package.json`.

## 7. New public interfaces

All exported from `src/engines/physics/index.ts`. Contract `fae.physics.garment/1` (`GARMENT_CONTRACT`).

| interface | file | version / schema |
| --- | --- | --- |
| body collision contract: `BodyCollisionSchema`, `DEFAULT_BODY_COLLISION`, `BODY_REGIONS`, `RegionParamsSchema` | `src/engines/physics/garment/contracts.ts` | `fae.physics.garment/1` |
| garment and layer contracts: `GarmentSchema`, `LayerRelationSchema`, `LAYER_CLASSES`; planner `resolveLayers` | `contracts.ts`, `layers.ts` | `fae.physics.garment/1` |
| equipment attachment: `EquipmentAttachmentSchema`, `ATTACHMENT_REGIONS`, `HAND_HELD_REGIONS`; `seatPart`, `attachmentWorld`, `attachmentDynamics` | `contracts.ts`, `equipment.ts` | `EQUIPMENT_VERSION` 1.0.0 |
| foot contact: `FootContactSchema`, `FOOT_STATES`; `classifyFeet`, `plantedIntervals`, `withFootAnchors`, `footChecks` | `contracts.ts`, `src/engines/physics/foot-contact.ts`, `src/engines/physics/foot-run.ts` | `FOOT_CONTACT_VERSION` 1.0.0 |
| contact diagnostics: `ContactDiagnostic` | `contracts.ts` | — |
| the fit: `GarmentFit`, `DEFAULT_FIT_OPTIONS` | `fit.ts` | `GARMENT_FIT_VERSION` 1.0.0 |
| fabric presets: `GARMENT_MATERIALS`, `garmentMaterial` | `materials.ts` | `GARMENT_MATERIALS_VERSION` 1.0.0 |
| run modes: `GARMENT_MODES`, `resolveGarmentMode`, `GARMENT_MODE_ENV`, `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` | `contracts.ts`, `modes.ts` | — |
| dressed export reader: `readDressed`, `parseDressed` | `dressed.ts` | `fae.physics.dressed-poses/1` |
| runner and results: `runDressed`, `garmentDir` | `run.ts` | `GARMENT_RUN_VERSION` 1.0.0; `fae.physics.garment-result/1` |
| fingerprints: `garmentFingerprint`, `systemFingerprint` | `fingerprint.ts` | — |
| garment QC: `garmentQc`, `GARMENT_QC_THRESHOLDS` | `qc.ts` | — |
| renderer conversion: `toRenderer` | `convert.ts` | — |
| render/collision mesh binding: `bindMesh`, `applyBinding` | `render-binding.ts` | — |
| windowed joints: `JointSchema.window` | `src/engines/physics/contracts.ts` | Part I contract 1.0.0, extended |

What is not a stable interface:

- QC checks G04, G08, G09 and G12 have no accepted limit. G09 is `experimental` whenever cloth is solved; G04, G08
  and G12 are `experimental` when they find something and `pass` when they find nothing (`garment/qc.ts`).
- `syntheticDressed` (`synthetic.ts`) is a synthetic dressed character for tests.
- The contract field `pullFraction` (release on a pulling force) is RESERVED and not enforced.
- Kinematic and transform-driven attachments, and the hand-held regions, are interfaces without behaviour in Part II.

## 8. Body-to-garment collision implementation

Details: [BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md); decision: [ADR-010](adr/ADR-010-garment-fit.md).

- **Collision surface.** The posed skin itself, in a BVH, with signs from angle-weighted pseudo-normals, updated in
  place per pose (`body-surface.ts`). Part I's capsules are not used for garment contact.
- **The fit.** One unknown per garment particle: its height along its own skin frame's normal. Contacts are bounds:
  - lower: skin offset + half the garment thickness (+ render separation on visible skin);
  - upper: 0.4 (`gapShare`) of the gap to another body part straight ahead, minus half the thickness;
  - layers: the outer garment above the inner one; equipment above or below as stated.
- Between the bounds a strictly convex quadratic is minimized by projected Gauss–Seidel (unique minimum, independent
  of the sweep count). Coarse-face corrections only raise lower bounds or lower upper bounds, so the rounds end.
- **Confined zones** (no room between two body parts) are placed in order and reported by G04 (experimental), not
  hidden.
- **Distances kept apart** (`contracts.ts`): penetration tolerance 2 mm (C5, P13); collision margin `marginM` 0.03 m
  (how far ahead another body part is looked for, wired to the fit's `gapReach`); garment thickness (material);
  contact offset `skinOffsetM` 0.0005 m per region; render separation `renderSeparationM`; intentional clearance
  (wrists, ankles, neck; equipment `minClearanceM` 0.0005 m). `swept` (default true) ray-tests each particle's line
  of travel against the rest of the body.
- **18 regions:** head, neck, shoulders, chest, abdomen, back, pelvis, hips, upperArms, elbows, forearms, wrists,
  hands, thighs, knees, calves, ankles, feet. Each has a mask flag, skin offset, render separation, friction,
  `maxDepthM` 0.04 (deeper is body overlap, reported, not moved) and an intentional-contact flag.
- **Cost:** 0.2–1.4 s per pose on 4 vCPU (session measurement); GB means in section 15.
- **Rejected** (session measurements, not in a committed file): Rapier `SoftBodyDesc.trimesh` on e2e-02 `sit` (60
  steps in 168 983 ms; inner layer through outer 117 → 327 vertices) and an own projective-dynamics relaxation solver
  (did not converge with layers; removed, not shipped). Numbers: [ADR-010](adr/ADR-010-garment-fit.md).

## 9. Multi-layer clothing implementation

Details: [MULTI_LAYER_CLOTHING.md](MULTI_LAYER_CLOTHING.md); decision: [ADR-011](adr/ADR-011-layer-order.md).

- **Layer classes**, innermost first: base, underwear, t-shirt, shirt, trousers, sweater, jacket, coat,
  outer-protective, accessory.
- **Order** comes from an explicit relation, else from the class; never from mesh positions. Planner issues: cycle,
  unknown garment, same class without a relation (refused), class contradiction (the explicit relation is used and
  the contradiction reported).
- Every real character reports one class contradiction: the shoes (internal Stage 2 layer `outer`, class `jacket`) are
  stated under the suit by the fit report. It is cosmetic; the explicit relation is used (GR
  `runs[].system.layerIssues`).
- **In the fit** the outer garment is bounded above the inner one.
- **Result on e2e-02** (sportsuit under worksuit): the inner layer is over the limit in `stand`, `sit` and `present`
  as exported, and in `sit` only after the fit (test 'inner layer through outer on e2e-02: over the limit in stand,
  sit and present as handed over, in sit after'). `sit` still FAILS (2.07 %).
- **Self-collision.** General cloth self-collision (a fold over a fold of the same sheet) is not simulated: DEFERRED.
  Self-contact is handled where it occurs on these garments, between sheets over two facing body parts (gap bounds,
  `facingFaces`).

## 10. Equipment attachment implementation

Details: [EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md); decision:
[ADR-012](adr/ADR-012-equipment-attachment.md).

- **Contract fields:** characterId, equipmentId, region, localTransform, referenceFrame (bone, surface, garment,
  world), attachmentType, collisionBehavior (cloth-yields, part-yields, both (default), none), coveredBy,
  minClearanceM, stiffness, damping, allowedMotion (`maxLiftM` 0.01, axis, angle limits, swing limit), detachment
  (allowed false, `breakForceN`), simulationOwnership (animation or physics), massKg, validation
  (`penetrationToleranceM` 0.002, poses, `maxDriftM` 0.001).
- **Regions:** wrist.L/R, forearm.L/R, hip.L/R, belt, chest, back, shoulder.L/R, hand.L/R. Hand-held is a
  compatibility interface only; no dynamic grasp until Part IV.
- **Attachment types:** fixed, spherical, revolute, configurable (revolute with an axis, spherical without),
  kinematic and transform-driven. The last two are not simulated (`attachmentWorld` refuses them).
- **Synthetic results** (session measurement; tests in `tests/physics-equipment.test.ts`): a 5 × 8 × 2 cm box sunk
  6 mm into a shirt 4 mm over the skin (4 vertices, 4.11 mm before) is clear with `both` and `part-yields`; with
  `cloth-yields` 1 vertex at 2.47 mm is left and G10 fails (reported); with `none` it stays at 4.11 mm and G10 fails.
- **Dynamics** (0.25 kg part on a hip frame swinging 30 cm sideways twice a second, then 6 m/s reversals; session
  measurement): fixed, spherical and revolute mounts drift at most 0.0017 mm walking; peak force 73 N walking and
  760 N violent (fixed); no detachment where it is not allowed. Tests: 'fixed, spherical and revolute mounts hold: no
  drift, no detachment' and 'holds under violent motion (6 m/s reversals) and does not tunnel off its anchor'.
- **Real regressions:** wrist device and belt radio, section 12.

## 11. Foot anchoring implementation

Details: [FOOT_ANCHORING.md](FOOT_ANCHORING.md); decision: [ADR-013](adr/ADR-013-foot-anchoring.md).

- **Root cause.** Rapier's contact stiffness scales with the mass of the touching body. A light foot carrying a heavy
  body sinks and creeps. Isolated in FT: two 0.9 kg box feet under 32 kg each fail P10 (planted slide 10.9 mm,
  resting penetration 2.23 mm); 8 kg feet under the same load pass (0 mm, 0.1 mm) (`cases[loaded-feet-*]`).
- **Remedy.** For each planted interval, two spherical ground anchors (heel at 15 %, ball at 75 % of the sole) as
  time-windowed joints, made where the foot is at activation, at ground height, with contact left on. Only intervals
  the classifier calls planted are anchored; feet are not frozen.
- **Classifier states:** planted, walking, running, lifting, sliding, passive. Release: when the animation's track
  says the foot leaves the ground. Release on a pulling force (`pullFraction`) is RESERVED (Part IV).
- **Checks F01–F03** (`foot-run.ts`) measure per stance, with the P02/P10 thresholds.

## 12. C5 regression results

Full table with every check: [PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md). Tests are in
`tests/physics-garment-regressions.test.ts`. Threshold for every C5 row: 2 % of covered vertices per item per pose;
the definition is the internal Stage 2 one, unchanged.

| internal Stage 2 regression | original value | new value | threshold | test | status | evidence |
| --- | --- | --- | --- | --- | --- | --- |
| failing C5 checks, 5 characters × 7 poses | 27 (internal Stage 2: C5 passes on 2 of 5 runs) | 2 | 2 % | 'C5 gate checks failing: 27 as handed over, 2 after the fit — and those two are recorded as failing' | **FAIL** (2 remain) | GR `c5.before` / `c5.after` |
| upper-arm and shoulder pokes (internal Stage 2: 4–12 vertices, up to 21.0 mm) | e2e-02 `stand` worksuit 8.28 % (12 of 145, 20.95 mm) | 0.69 % (1 of 145, 11.30 mm) | 2 % | same test | pass | GR `e2e-02` / `stand` |
| cuff, e2e-01 and e2e-01-field (internal Stage 2: 15 vertices; C5 passes there) | e2e-01 `present` hand skin inside the cuff (`contactInside`): 10 vertices, 39.24 mm | 11 vertices, 39.34 mm | no gate (report-only); C5 0 % before and after | 'cuff contact on e2e-01 (hand skin inside the cuff, an internal Stage 2 report-only measure) is not claimed fixed' | **not fixed** (the fit does not move skin; G08, G12 experimental) | GR `e2e-01` / `present` |
| hip, e2e-03 `stand` (internal Stage 2: 134 vertices; 149–168 up to 9.1 mm) | `contactInside` 149 vertices, 8.68 mm; C5 4.49 % (8 of 178) FAIL | `contactInside` 1 vertex, 3.28 mm; C5 1.12 % (2 of 178) | 2 % | 'hip and sleeve pokes on e2e-03 (stand): failing as handed over, passing after' | pass (C5) | GR `e2e-03` / `stand` |
| collar, e2e-02 (internal Stage 2: poke at `neck01`) | sportsuit pokes FAIL in six poses, 1–2 vertices at `neck01` each | sportsuit 0 % in every pose | 2 % | C5 aggregate test (no `neck01`-only assertion) | pass | GR `e2e-02` |
| collar, e2e-03 `reach` | 2.81 % (5 of 178, 5.81 mm) | 2.25 % (4 of 178, 2.89 mm) | 2 % | 'remaining failure 1 (collar): e2e-03 reach 2.81 % → 2.25 % against 2 % — improved, still failing, G05 fails' | **FAIL** | GR `e2e-03` / `reach` |
| inner layer through outer, e2e-02 `sit` (internal Stage 2: 124 vertices, 36.8 mm) | 6.92 % (117 of 1691, 36.80 mm) | 2.07 % (35 of 1691, 35.04 mm) | 2 % | 'remaining failure 2 (inner layer through outer): e2e-02 sit 6.92 % → 2.07 % against 2 % — still failing, G06 fails' | **FAIL** | GR `e2e-02` / `sit` |
| wrist device, e2e-01-field `present` (internal Stage 2: 3.1 mm) | 1 vertex, 3.15 mm | none | ≤ 2 mm (G10) | 'wrist device in `present` (e2e-01-field): 1 vertex 3.15 mm in the suit as handed over, clear after' | pass | GR `e2e-01-field` / `present` `contact.equipmentBefore` / `equipmentAfter` |
| belt radio, 7 poses (internal Stage 2: clear after the socket fix) | clear in 7 | clear in 7, lift 0 | ≤ 2 mm | 'belt radio (e2e-01-field): clear in all seven poses, before and after, and never lifted off its seat' | pass | GR `e2e-01-field` `seats` |

- Two checks rose inside the limit (bind pose): e2e-02 layer 0 → 0.12 %, e2e-03 skin 0 → 0.56 %. No check that
  passed before fails after (G07 pass in 35 of 35 poses).
- Some internal Stage 2 counts are not reproduced exactly (117 against 124 vertices for the `sit` layer case; 10 against
  15 for the cuff). The reason is not recorded in this report's sources.
- `contactInside` (report-only, no gate) rises on three garments while it falls on e2e-03 (167 → 9, the hip case
  149 → 1 of it): 275 → 193 vertices over all poses; e2e-02 `male_worksuit01` 24 → 63, e2e-01-helmet
  `male_worksuit01` 16 → 41, `male_casualsuit02` 33 → 37 (e2e-01) and 33 → 40 (e2e-01-field), e2e-02
  `female_sportsuit01` 2 → 3. Test 'uncovered skin inside a garment (contactInside, report-only)
  falls on e2e-03 and rises on three garments'. Visibility NOT VERIFIED; cause not investigated
  ([PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md)).

## 13. C10 regression status

- C10 is unchanged and was not re-measured in Part II. It remains an internal Stage 2 technical failure: 18/24 poses on
  four runs, 20/24 on one (internal Stage 2 values).
- Part II does not deform the body, does not touch skinning, does not enable DQS and made no Part III skinning
  decision. `src/engines/character/` is untouched (`git diff 0e46a1e f9dfa6f -- src/engines/character` is empty).
- The fit moves garment particles only. Where the body leaves no room, the zone is reported (G04, experimental)
  instead of being hidden by the cloth. C10 waits for S3-1 (Part III).

## 14. P02 and P10 results

Source: FT `cases[<body>].runs[original | anchored]`. Thresholds unchanged: P02 resting ≤ 5 mm, P10 planted slide ≤
10 mm. Tests: `tests/physics-garment-regressions.test.ts` › 'P02 failed on three bodies and P10 on one as handed over;
with anchors no P check fails on any'; `tests/physics-feet.test.ts` › 'P02: e2e-01-standard sinks past 5 mm as handed
over, and stays above ground when anchored' and 'P10: e2e-03-senior-petite creeps past 10 mm as handed over, and holds
when anchored'.

| body | P02 original | P02 anchored | P10 original | P10 anchored | failed P checks original → anchored |
| --- | --- | --- | --- | --- | --- |
| e2e-01-standard | **fail** 5.16 mm (peak 7.48) | pass 0.16 mm (peak 3) | pass 8.7 mm | pass 1 mm | P02 → none |
| e2e-01-standard-field | **fail** 5.16 mm (peak 7.48) | pass 0.16 mm (peak 3) | pass 8.7 mm | pass 1 mm | P02 → none |
| e2e-02-tall-heavy | **fail** 5.16 mm (peak 7.01) | pass 0.12 mm (peak 2.97) | pass 7.6 mm | pass 0.9 mm | P02 → none |
| e2e-03-senior-petite | pass 4.52 mm (peak 7.85) | pass 0.19 mm (peak 3.13) | **fail** 12.5 mm | pass 1.1 mm | P10 → none |

- e2e-03's left foot drifted at 3.09 mm/s as handed over (`feet[].driftRateMS` 0.00309 m/s).
- **Release** (synthetic step, FT `cases[foot-step]`): F01 pass, F02 pass 0.57 mm, F03 pass (0.14 mm from the track),
  P02 and P04 pass. P10 reads the stride as 300 mm of sliding with and without anchors: P10 compares every low, slow
  sample with the first one and was left unchanged. Never released (`cases[foot-step-never-released]`): P02 fails
  49.02 mm, and P04, P10 and F01–F03 fail.

## 15. Performance benchmarks

Source: GB (4 vCPU, node v22.23.5). Times per pose; "sweeps" are the fit's solver iterations.

| case | what | particles (mean) | contacts (mean) | sweeps (mean) | mean / median / p95 ms | peak RSS | cache, second run | QC failures |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| g1-one-garment | e2e-01, one garment and shoes, 7 poses | 2136 | 171 | 186 | 240 / 214 / 321 | 323 MB | 7 of 7 hits, 2.4 ms | none |
| g2-layers | e2e-02, two layers, 7 poses | 5560 | 474 | 947 | 709 / 724 / 850 | 330 MB | 7 of 7, 4.4 ms | `sit` G06 |
| g3-equipment | e2e-01-field, four worn parts, 7 poses | 2136 | 185 | 186 | 1183 / 1163 / 1269 | 343 MB | 7 of 7, 2.7 ms | none |
| g4-combined | e2e-02, two layers and a part on the outer layer | 5560 | 492 | 950 | 1291 / 1278 / 1497 | 347 MB | 7 of 7, 4.5 ms | `sit` G10, G11 |
| g5-characters | five characters, 35 poses | 3158 | 320 | 379 | 627 / 709 / 1213 | 353 MB | 35 of 35, 3.4 ms | e2e-02 `sit` G06, e2e-03 `reach` G05 |
| g6-sequence | 9 frames blended stand → walk → reach | 2136 | 167 | 165 | 211 / 195 / 290 | 350 MB | 9 of 9, 2.5 ms | none |

- Stability (GB `stability`): every pose of every case converged, settled and was repeatable; no non-finite value.
- g6 `popM` 0.0161 m: the result moves up to 16.11 mm more between frames than its input (experimental metric, no
  threshold; no temporal coherence).
- Foot anchors cost about the same wall time as the run without them (FT `wallMs`: 370–575 ms original, 392–419 ms
  anchored, per 4 s run).
- Not measured separately: garment self-collision (general self-collision is not simulated).
- Part I's dynamic cloth (session measurement on scenario e1): more substeps or iterations cost up to 5.5× the time
  and gain little; a coarser 13 × 13 mesh is about 5× cheaper. Stiffness was not raised; P12 (5 %) is unchanged.
  Table: [MATERIAL_CALIBRATION.md](MATERIAL_CALIBRATION.md).

## 16. Determinism results

| what | result | evidence |
| --- | --- | --- |
| garment fit, real characters | each of the 35 poses solved twice to the same state hash (G13 pass) | GR `qc` G13; test 'every pose converged and solved twice to the same state (G13); nothing was skipped' |
| garment fit, synthetic | the same input twice gives the same positions bit for bit, in a new solver too | `tests/physics-garment.test.ts` › 'is repeatable: the same input twice gives the same positions bit for bit, in a new solver too' |
| equipment | deterministic seating and dynamics | `tests/physics-equipment.test.ts` › 'is deterministic and does not move a garment the part does not touch', 'is deterministic' |
| foot anchors, checkpoint and resume | two runs and runs resumed at steps 120 and 312 (either side of a window boundary) end in the same state hash | `tests/physics-feet.test.ts` › 'two runs agree bit for bit, and a run resumed on either side of a window boundary ends in the same state' |
| cache restoration | a stored result is reused only when schema, fingerprint and versions match | `tests/physics-garment-pipeline.test.ts` › 'stores a result per fingerprint and reuses it only when everything that names it matches' |
| re-run against the committed state hashes | SKIPPED without the dressed exports (CI); with the exports present, all three passed in the documentation check (section 5) | `tests/physics-garment-regressions.test.ts`, three `re-run on the export` tests |
| across machines | NOT VERIFIED: all runs on one machine | — |

The garment fit has no time state: it solves each pose on its own, so checkpoint/resume does not apply to it.

## 17. Cache and fingerprint changes

Details: [CACHE_AND_FINGERPRINTS.md](CACHE_AND_FINGERPRINTS.md); decision:
[ADR-014](adr/ADR-014-garment-modes-and-cache.md).

- **Results:** schema `fae.physics.garment-result/1` at `output/_physics/garment/<character>/<pose>.<fingerprint>.json`.
  A result is reused only if the schema, the fingerprint and the run, fit and equipment versions match. Damaged JSON
  or another fingerprint inside the file is never trusted.
- **In the fingerprint:** body surface and regions, collision parameters, each garment's mesh, kind, physical
  material values and maximum distance, layer relations and order, fit options, pose positions, rigid parts (mesh,
  pose, `under`, clearance), the fit and material-table versions.
- **Not in it:** names and descriptions, colours, textures, the character's name and appearance id, file paths, the
  run mode.
- **Physics engine** version 0.1.0 → 0.2.0. The engine version is part of every Part I input fingerprint
  (`src/engines/physics/fingerprint.ts`), so results cached by Part I are not reused.
- Tests (`tests/physics-garment-pipeline.test.ts`): 'are stable for unchanged inputs', 'change with every physical
  input', 'do not change with appearance: the character’s name, a material’s description, the run mode', 'change with
  a worn part, with where it is and with its attachment contract', 'a changed physical input is solved again; the old
  result stays and is not used', 'never trusts a stale or damaged file: another version, another fingerprint inside,
  broken JSON'. Foot anchors: `tests/physics-feet.test.ts` › 'the anchors are part of the fingerprint'.
- GB: the second run of every benchmark case reused every pose (hit rate 1), in a mean of 2.4–4.5 ms per pose
  (`cache.meanHitMs`).

## 18. Visual diagnostic evidence

![Before and after the fit, identical framing](part2-garment-contact-sheet.jpg)

[part2-garment-contact-sheet.jpg](part2-garment-contact-sheet.jpg): before and after the fit with identical framing,
front and back. Red markers: visible skin through cloth (more than 2 mm). Violet: inner layer through outer.

1. e2e-03 `stand`: C5 fails as exported and passes after; fewer markers.
2. e2e-03 `reach`: collar 2.81 % → 2.25 %, limit 2 %, still FAILS.
3. e2e-02 `sit`: inner layer through outer 6.92 % → 2.07 %, still FAILS.
4. e2e-01-field `present`: wrist device 3.15 mm in the sleeve → clear. The difference is below the picture's
   resolution; the numbers are in GR.

Generated, not committed (`output/`):

- `npm run physics -- garment … --images`: before/after panels with identical framing (rendered skin and all skin),
  contact markers and hip, waist and chest cross-section SVGs. In the implementing session e2e-03 `stand` and e2e-02
  `sit` were looked at: clearly fewer markers after.
- `npm run physics -- feet …`: `feet-height.svg` and `feet-drift.svg` per body (original against anchored, with the
  P02 and P10 limits) under `output/_physics/feet/<id>/`.

The pictures are physics diagnostics, not renders by a production renderer.

## 19. Dependency and licence audit

- **No new dependency.** `package.json` is unchanged between `0e46a1e` and `f9dfa6f`.
- **Solver:** Rapier `@dimforge/rapier3d-deterministic-compat` 0.21.0 (Apache-2.0) stays the solver. The garment fit
  is FAE's own code and does not call Rapier.
- **Blender 5.0.1** is used only to export dressed characters (`src/engines/physics/blender/export_dressed.py`,
  read-only on the character), never at render time and never linked.
- **No third-party asset** was added: `f9dfa6f` adds code, tests, fixtures generated from FAE's own bodies and
  measurement JSON.
- No paid service, paid API, AGPL or non-commercial licence. Details: [TECHNOLOGY_AUDIT.md](TECHNOLOGY_AUDIT.md).

## 20. Known limitations

- **Two C5 checks fail** (e2e-03 `reach` collar, e2e-02 `sit` layer).
- **No sideways motion.** A particle moves only along its own skin frame's normal (the collar case).
- **Quasi-static.** Each pose is solved independently: no time integration and no temporal coherence (g6 pop
  16.11 mm).
- **No room, no fix.** Confined zones are placed in order and reported (G04), not resolved.
- **Self-collision.** A fold over a fold of the same sheet is not simulated.
- **Skin is never moved.** Hand skin inside a cuff opening stays (e2e-01 cuff case).
- **More uncovered skin inside the cloth.** On three garments more uncovered skin lies inside the garment after the
  fit (`contactInside`, for example 24 → 63 on the e2e-02 worksuit). Read as raised sleeves and collars enclosing skin
  near their openings; that reading is not checked. Report-only, G12 experimental; visibility NOT VERIFIED, cause not
  investigated.
- **Fewer vertices, not always shallower.** In seven passing checks the deepest remaining vertex is deeper after the
  fit than before ([PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md)).
- **Unused material values.** Only thickness and bending act in the fit; the other preset values enter the
  fingerprint only. All eight presets are calibrated approximations, not measured by FAE.
- **Standing feet only on real bodies.** Stepping and release were measured on a synthetic box-foot world. The
  ground is a plane.
- **Equipment dynamics** were measured on a synthetic moving frame, not on an animated character.
- **No renderer** consumes the fitted geometry. Writing a posed correction back into a skinned Blender mesh needs the
  inverse of its skinning.
- **Poses.** Running, kneeling, bending forward and torso rotation are not among the exported poses: NOT VERIFIED.

## 21. Deferred work

| item | status | waits for |
| --- | --- | --- |
| Fitted garments in Three.js, Blender or Cycles renders; production use | DEFERRED (`production-opt-in` refused) | Part VI (production integration, S3-9) |
| Confined zones (e2e-02 `sit` layer) | DEFERRED | Part III (deformation correctives, S3-1), as G04 in `garment/qc.ts` states; that correctives resolve it is NOT VERIFIED |
| C10 | DEFERRED | Part III |
| Temporal coherence of the fit between frames | DEFERRED | Part IV (animation integration) |
| Release on a pulling force (`pullFraction`), dynamic grasp (hand-held regions) | DEFERRED | Part IV |
| Walking or running on a generated ragdoll | NOT VERIFIED | Part IV |
| Collar tangential motion (e2e-03 `reach`) | open: FAIL | a formulation with tangential motion; no Part schedules it yet |
| General cloth self-collision; dynamic garment simulation | DEFERRED | a dynamic garment solve; no Part schedules it yet |
| Hair dynamics, facial rig | DEFERRED | Part V |
| Determinism across machines | NOT VERIFIED | a second machine |

## 22. Updated S3-1 to S3-9 dependency status

Only S3-2, S3-3 and S3-4 change, and only where Part II has measured evidence. The others keep their Part I status;
Part II infrastructure for them is noted but does not change their status.

| item | Part I status | Part II status | evidence |
| --- | --- | --- | --- |
| S3-1 deformation correctives (C10) | open — not started | open — not started | C10 unchanged; Part III |
| S3-2 body–garment contact (C5 outside P0) | open — foundation only | **open — improved, not resolved.** Skin-through-cloth checks failing 24 → 1 in validation mode; e2e-03 `reach` collar still FAILS; not in a renderer | GR; [PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md) |
| S3-3 garment layer collision | open — foundation only | **open — improved, not resolved.** Inner-layer checks failing 3 → 1 on e2e-02; `sit` still FAILS (2.07 %) | GR `e2e-02` |
| S3-4 rigid equipment on skinned surfaces | open — foundation only | **technical fix measured, opt-in.** Wrist device 3.15 mm → clear in `present`; radio clear in 7 poses; not drawn in production (S3-9) | GR `e2e-01-field`; T7, T8 in the regression report |
| S3-5 animation layer, C14 | open — foundation only | open — foundation only (Part II adds the foot contact contract and windowed joints for Part IV) | — |
| S3-6 dynamic grasp | open — foundation only | open — foundation only (hand-held attachment regions are an interface only) | — |
| S3-7 facial rig | open — not started | open — not started | — |
| S3-8 hair dynamics | open — not started | open — not started | — |
| S3-9 dressed cast in production | open — not started | open — not started (a renderer-independent result and a conversion layer exist; production use is refused) | `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` false |

P02 and P10 (Part I physical QC, not S3 items): pass on all four bodies with anchors (section 14).

## 23. Updated Part II acceptance checklist

The full checklist, one row per criterion of §22 A–G with its evidence, and the internal Stage 2 boundaries of §19:
[PART2_ACCEPTANCE_CHECKLIST.md](PART2_ACCEPTANCE_CHECKLIST.md).

Part II is **not complete** by the brief's own rule: some criteria FAIL (C5 across the character set, inter-layer
collision in `sit`, the 124-vertex layer case) and others are NOT VERIFIED or DEFERRED. The checklist says which.

## 24. Recommended next step for Part III

**Part III is not started. It needs the owner's approval.**

Recommendation for the owner's decision:

1. **Scope.** Deformation correctives (S3-1): pose-space corrective shapes or helper bones per joint region, judged
   by C10 unchanged ([ROADMAP.md](ROADMAP.md)).
2. **Skinning mode first.** The correctives are made for one skinning mode, and the owner chooses it. DQS stays
   opt-in until then (decision D3). Part II made no skinning decision.
3. **Use Part II as a regression gate.** Re-run `npm run physics -- garment … --mode validation --repeat --no-cache`
   on the five characters after each corrective change. Failing C5 checks must not rise above the 2 of
   [garment-regressions.json](benchmarks/garment-regressions.json), and G07 must stay pass in every pose.
4. **Target the confined zones.** The e2e-02 `sit` layer failure is a body-side lack of room (G04). It is the Part II
   case most likely to move with correctives; whether it does is NOT VERIFIED.
5. **Out of Part III.** The e2e-03 `reach` collar needs tangential motion in the fit; temporal coherence belongs to
   Part IV; renderer consumption to Part VI.

**Internal Stage 2 boundaries.** C5 and C10 remain internal Stage 2 technical failures. Internal Stage 2 is not accepted
and not frozen. C7, C11 and C15 are reserved for the owner and not accepted. This report does not claim that all
internal Stage 2 gates pass. The physics engine and the garment engine are opt-in and disabled by default; no production
render, approved project or ARCHIVE 001–003 uses them. DQS is not enabled globally. Rapier 0.21.0 stays the solver.
