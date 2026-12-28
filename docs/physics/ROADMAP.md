# Stage III roadmap

Stage III (Parts I–VI) is work inside global stage 4.

**Reconciled with** [STAGE3_DEPENDENCIES.md](../character-system/STAGE3_DEPENDENCIES.md) (S3-1 to S3-9).

**Status of this plan.** Part I proposed this roadmap. The owner's Part II request allowed it to be accepted as the
working engineering plan, and it is used as such. That does not approve any later Part for implementation: each Part
starts only with the owner's approval.

**What a Part resolves.** A Part builds what an S3 item needs. An item stays open until its own regression tests
pass without a limit change ([STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md)).

## Progress

The authoritative status of every Part is the mapping table in
[GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md#mapping-global-stages-and-internal-work); acceptance is judged by each Part's
checklist. Rows IV–VI were updated on 2026-12-14 from those records. Row VI was updated again on 2026-12-20, for the
Jolt item, and later that day for the production-integration packages of Part VI.

| Part | scope | S3 items | status | commit |
| --- | --- | --- | --- | --- |
| I | physical foundation: solver adapter, cloth adapter, character proxies, physical QC | — (foundations) | done; resolves no S3 item | `0e46a1e` |
| II | garment–body contact, garment layers, equipment attachment, foot anchoring | S3-2, S3-3, S3-4 | implemented as an opt-in engine, disabled by default; **not complete** by the §22 criteria of the Part II brief ([checklist](PART2_ACCEPTANCE_CHECKLIST.md)); two C5 checks failed at its end, none since engine 0.3.0 of Part VI (below) | `f9dfa6f` |
| III | body deformation corrections and skinning | S3-1 | implemented as an opt-in deformation engine, disabled by default; **partial** against the Part III criteria ([checklist](../deformation/PART3_ACCEPTANCE_CHECKLIST.md)); C10 passes with the engine's positions on the three e2e bodies, the generator's own verdict is unchanged; the two C5 checks failed at its end and pass since physics engine 0.3.0 | this branch, after `eb566ea` |
| IV | animation integration and dynamic grasp | S3-5, S3-6 | implemented as validation-only engines (at the end of Part IV: motion 0.1.0, deformation 0.2.0), disabled in production; **not accepted**: H1 fails on animation (passes for the default deformation stack since its engine 0.7.0, on the three tracks of its rule); the reference scenario completed on one of three bodies at the end of Part IV and, since Part V rounds B1 and C2, completes on all three e2e bodies ([motion](../motion/README.md), [carryover register](../character-detail/CARRYOVER.md)) | release 0.15.0 (CHANGELOG) |
| V | facial interaction and hair dynamics | S3-7, S3-8 | implemented as the opt-in, validation-only `character-detail` engine, not used by production; **partial** against its acceptance criteria; open items in the [carryover register](../character-detail/CARRYOVER.md) | release 0.16.0 (CHANGELOG) |
| VI | production integration and a second solver | S3-9 | in progress: batch 1 (pipeline defects from the handover audit) and the production-integration packages of Part VI are in the CHANGELOG's Unreleased section or merged on the integration branch (the [GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md#mapping-global-stages-and-internal-work) row lists them); none of them makes physics a production stage. Of the items in the Part VI section below, only the Jolt adapter is delivered: opt-in, and not a production solver ([ADR-034](adr/ADR-034-jolt-adoption.md)). | — |

## Part I — Physical foundation (done)

- **Commit:** `0e46a1e`.
- **Built:** the Rapier solver adapter, the cloth adapter, character proxies and physical QC P01–P15.
- **Resolved:** none of S3-1 to S3-9. It found two QC failures of its own on the pose-holding ragdoll: P02 on three
  bodies and P10 on one ([CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md)).

## Part II — Body–garment contact and garment layers (implemented as opt-in; not complete by §22)

- **Commit:** `f9dfa6f`.
- **Mode:** opt-in, `disabled` by default. `production-opt-in` is refused while
  `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false ([FEATURE_FLAGS.md](FEATURE_FLAGS.md)).
- **Evidence:** [PART2_IMPLEMENTATION_REPORT.md](PART2_IMPLEMENTATION_REPORT.md),
  [PART2_REGRESSION_REPORT.md](PART2_REGRESSION_REPORT.md),
  [PART2_ACCEPTANCE_CHECKLIST.md](PART2_ACCEPTANCE_CHECKLIST.md).

**Planned work and what was built.**

| planned in Part I | built in Part II | measured result (source) |
| --- | --- | --- |
| Collision bodies from the generated skin (convex decomposition or a signed-distance proxy) | the posed skin itself as a triangle-mesh collision surface (BVH, angle-weighted pseudo-normals), 18 anatomical regions ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)) | see the next row |
| Pose-time contact correction, judged by the unchanged C5 | the quasi-static garment fit ([ADR-010](adr/ADR-010-garment-fit.md)) | failing C5 gate checks 27 as exported → 2 after the fit, 5 characters × 7 poses ([garment-regressions.json](benchmarks/garment-regressions.json)) |
| Layer resolve per pose (S3-3) | explicit layer relations and a layer planner ([MULTI_LAYER_CLOTHING.md](MULTI_LAYER_CLOTHING.md), [ADR-011](adr/ADR-011-layer-order.md)) | e2e-02 inner layer through outer: 3 failing checks → 1 (`sit` 6.92 % → 2.07 %, limit 2 %) |
| Attachment of rigid equipment (S3-4) | the equipment contract and seating ([EQUIPMENT_ATTACHMENT.md](EQUIPMENT_ATTACHMENT.md), [ADR-012](adr/ADR-012-equipment-attachment.md)) | wrist device in `present`: 1 vertex 3.15 mm → clear; belt radio clear in 7 poses |
| Planted-foot anchors for P02/P10 | windowed spherical ground joints ([FOOT_ANCHORING.md](FOOT_ANCHORING.md), [ADR-013](adr/ADR-013-foot-anchoring.md)) | with anchors no P check fails on the 4 bodies; P02 0.12–0.19 mm, P10 0.9–1.1 mm ([feet.json](benchmarks/feet.json)) |

**Gate.** The Part I plan set this gate: the C5 steps of the e2e runs and Addendum T cases 3–8, with no limit
change. The gate is **not met in full**:

- **e2e-03 `reach` collar:** 2.81 % → 2.25 % against 2 %, still FAIL (G05).
- **e2e-02 `sit` inner layer through outer:** 6.92 % → 2.07 % against 2 %, still FAIL (G06).
- **Addendum T case 3** (skin–skin contact in `sit` and `reach`) is counted inside C10 and stays with Part III.
- **Addendum T case 4** (cuff contact) is not fixed: the fit does not move skin.
- **Addendum T case 6** (e2e-02 collar) has no dedicated test: NOT VERIFIED.
- **No renderer** draws the fitted garments: S3-2, S3-3 and S3-4 are NOT VERIFIED in a render (Part VI).

Limits were not changed. C5 is still judged by the internal Stage 2 (global stage 3) definition (2 mm, 2 % of covered
vertices per item per pose). The case-by-case table is in the [Part II section of the handover
reconciliation](STAGE2_HANDOVER_RECONCILIATION.md#stage-iii-part-ii).

**Closed in Part VI (engine 0.3.0).** The rows above are the record of Part II. Since then, with unchanged limits:

- failing C5 gate checks after the fit: 0. The collar in `reach` is at 0.56 % and the `sit` layer at 0.71 %, limit
  2 % (fit 1.1.0, [ADR-010](adr/ADR-010-garment-fit.md));
- **Addendum T case 4** (cuff): the hand goes through the opening and crosses no cloth, in every pose of the five
  characters (G12);
- **Addendum T case 6** (e2e-02 collar) has its own test: no neck vertex is counted through either suit in any pose;
- a frame of a motion is placed from the frame before it: g6 pop 3.36 mm (16.11 mm in Part II), a held pose holds the
  cloth, also on a figure that travels, and no check fails in any frame of the four committed motions; on two layers
  that sit down a step of up to 6.78 mm in a frame stays (g9), and one of 7.10 mm where a fingertip goes through a loose
  hem (g7);
- between the exported poses a check can still fail in a pose that is fitted alone: with the joints turned 4 of 316
  poses of two characters (G12, a hand on its way through a loose hem; as frames of a motion they pass, there and back),
  and 3 of 465 blends in which the vertices move in a straight line, which shortens an arm to a fifth of its length;
- `pullFraction` and the other contract fields that nothing read are removed; a hand-held part is held by the grasp of
  the character and motion engines, and the physics engine gets no grasp of its own;
- a driven walk on a generated ragdoll: PASS (F01–F03, three bodies,
  [motion/README.md](../motion/README.md#the-walk-on-the-ragdoll)).

Still open: no renderer draws the fitted garments; Addendum T case 3 belongs to C10; a balancing walk or a run on a
ragdoll is NOT VERIFIED and not scheduled in any Part yet.

**Left for later Parts**, as Part II saw it. From section 21 of the [implementation
report](PART2_IMPLEMENTATION_REPORT.md#21-deferred-work):

| item | status | waits for |
| --- | --- | --- |
| Confined zones (e2e-02 `sit` layer); C10 | DEFERRED | Part III |
| Temporal coherence of the fit between frames (pose-sequence pop 16.11 mm, an experimental metric, [garment.json](benchmarks/garment.json) g6) | DEFERRED | Part IV |
| Release on a pulling force (`pullFraction`, reserved); dynamic grasp | DEFERRED | Part IV |
| Walking or running on a generated ragdoll | NOT VERIFIED | Part IV |
| Fitted garments in Three.js, Blender or Cycles; production use | DEFERRED | Part VI |
| e2e-03 `reach` collar (sideways motion in the fit) | FAIL | not scheduled in any Part yet |
| General cloth self-collision; a dynamic garment solve | DEFERRED | not scheduled in any Part yet |
| Determinism across machines | NOT VERIFIED | a second machine |

## Part III — Deformation correctives (S3-1) — implemented as opt-in; partial

The plan as Part I and Part II wrote it is kept below. What was built is a separate deformation engine
([deformation/README.md](../deformation/README.md)), disabled by default; production skinning is unchanged.

| planned | built | measured result (source) |
| --- | --- | --- |
| Pose-space corrective shapes or helper bones per joint region, judged by C10 unchanged | solver correctives `tension-relax` and `skin-contact` (default stack) and an experimental pose-space RBF corrective trained on them ([CORRECTIVES.md](../deformation/CORRECTIVES.md), [POSE_SPACE.md](../deformation/POSE_SPACE.md)) | C10 in Blender 18, 20, 18 → 24 of 24 on the three e2e bodies; mirror 326 → 382 of 384 on 16 bodies, none broken ([C10_DIAGNOSIS.md](../deformation/C10_DIAGNOSIS.md)) |
| Skinning mode chosen by the owner | DQS (Blender's preserve-volume) as the engine's corrective base; LBS and hybrids benchmarked, not selected; production unchanged, no owner decision taken ([ADR-016](../deformation/adr/ADR-016-skinning.md)) | [SKINNING_BENCHMARK.md](../deformation/SKINNING_BENCHMARK.md) |
| Addendum T case 3 (skin–skin contact in `sit` and `reach`) inside C10 | `skin-contact` | arm/torso and hand/leg contacts to zero on the e2e bodies, thigh/pelvis below the reference |
| Regression gate from Part II: failing C5 checks not above 2 | correction injected into the dressed exports, garment engine in validation mode ([PART2_INTEGRATION.md](../deformation/PART2_INTEGRATION.md)) | C5 89 of 91, the same two failures, none broken; e2e-02 `sit` layer 2.07 % → 2.90 % (worse in degree, cause not traced); e2e-03 `reach` collar 2.25 % unchanged |

Whether correctives change the e2e-02 `sit` layer failure: measured, they do not fix it (G04 confined particles
17 → 2, yet the layer check got worse).

**The plan as written before Part III started:**

- **Correctives.** Pose-space corrective shapes or helper bones per joint region, judged by C10 unchanged.
- **Skinning mode.** DQS stays opt-in (decision D3). Correctives are made for one skinning mode, chosen by the owner.
  Part II made no skinning decision.
- **Addendum T case 3** (skin–skin contact in `sit` and `reach`), inside C10.
- **Inputs from Part II.** The posed body surface and its regions are available as data. The e2e-02 `sit` layer
  failure is a body-side lack of room (reported by G04); whether correctives change it is NOT VERIFIED.
- **Regression gate from Part II.** Re-run the garment engine on the five characters in validation mode. Failing C5
  checks must not rise above the 2 recorded in [garment-regressions.json](benchmarks/garment-regressions.json).

## Part IV — Animation layer and dynamic grasp (S3-5, S3-6)

*Status:* implemented as validation-only engines (at the end of Part IV: motion 0.1.0, deformation 0.2.0), disabled in
production; not accepted ([motion/README.md](../motion/README.md), [deformation/README.md](../deformation/README.md)).
The plan below is kept as written.

- **Posture offsets** on clips.
- **Temporal metrics** (C14) on animated renders.
- **Arm IK** to grip frames with approach and release. The existing grasp solver stays the source of grip frames.
- **Physics blending** of animation: an active ragdoll driven by clip targets, built on the force-based motors of
  Part I.
- **From Part II:**
  - temporal coherence of the garment fit (done in Part VI: a frame of a motion is placed from the frame before it);
  - foot release on a pulling force (the reserved field `pullFraction` was removed in Part VI: nothing read it);
  - the hand-held attachment regions (decided in Part VI: the grasp of the character and motion engines holds them);
  - foot anchors on walking and running ragdolls (done in Part VI for a walk whose legs are driven; a balancing walk and a
    run: NOT VERIFIED).

## Part V — Face and hair (S3-7, S3-8)

*Status:* delivered as the opt-in, validation-only `character-detail` engine (face, eye and oral checks on exported
heads, a hair system with approximate dynamics, approximate secondary dynamics), not used by production; open items
in [character-detail/CARRYOVER.md](../character-detail/CARRYOVER.md). See
[character-detail/README.md](../character-detail/README.md). The plan below is kept as written.

- **Jaw and lip** weights or lip correctives.
- **Hair dynamics:** hair bones or a strand/cards simulation with head–neck–shoulder collision. Tablet F09/F10 and
  ponytail cases go here.

## Part VI — Production integration (S3-9) and second solver

*Status:* in progress.
- Batch 1 (2026-12-14) fixed pipeline defects found in the handover audit of Parts I–V
  ([CHANGELOG](../../CHANGELOG.md), Unreleased).
- The Jolt item is delivered (2026-12-20).
- The production-integration packages of Part VI (run lifecycle to delivery, engine activation, the architecture
  guards; the GLOBAL_ROADMAP row lists them) leave physics validation only: the garment mode defaults to `disabled`
  and `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false (`tests/engine-contracts.test.ts`).
- The other items below are not delivered yet.
- The dressed cast (S3-9) comes before global stage 5 and was started on 2026-12-27
  ([PRODUCTION_APPEARANCE.md](../character-system/PRODUCTION_APPEARANCE.md#what-is-not-built-yet)).

The plan below is kept as written. The Jolt item has its status added after it.

- **Dressed cast** in the production renderers, after S3-1 to S3-3 for bent poses.
- **Fitted garments in a renderer.** A renderer reads the Part II result through its conversion layer. Writing a
  posed correction back into a skinned Blender mesh needs the inverse of its skinning. Until this Part,
  `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` stays false.
- **Jolt adapter** behind `SolverAdapter`, compared scenario by scenario ([TECHNOLOGY_AUDIT.md](TECHNOLOGY_AUDIT.md)).
  **Delivered (2026-12-20).** The Section 6.4 decision is outcome 1: adopt through an isolated adapter.
  - The adapter is optional and opt-in, chosen by name. Rapier stays the default of every path. Jolt is not a
    production solver.
  - Jolt runs 10 of the 15 FAE scenarios and passes all 10. It refuses the other 5 (reduced joints, cloth, FEM).
  - The controlled benchmarks S1–S9 compare it with Rapier.
  - Promoting it needs the conditions of ADR-034 and the owner's approval.

  Sources: [ADR-034](adr/ADR-034-jolt-adoption.md), [JOLT_ADAPTER.md](JOLT_ADAPTER.md),
  [TECHNOLOGY_AUDIT.md](TECHNOLOGY_AUDIT.md#part-vi-re-evaluation-jolt-physics).
- **Offline biomechanics** evaluation with MuJoCo, if the owner wants muscle-level motion.

Every step stays opt-in until it is validated and approved. No production default changes without the owner.
