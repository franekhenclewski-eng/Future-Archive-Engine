# Stage III roadmap (proposed after Part I)

**Reconciled with** [STAGE3_DEPENDENCIES.md](../character-system/STAGE3_DEPENDENCIES.md) (S3-1 to S3-9).

**What Part I does and does not resolve.** Part I builds the physical foundation those items need. It resolves
none of them: each stays open until its own regression tests pass without a limit change
([STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md)).

**Proposal only.** The order below is a proposal for the owner. Nothing in it is approved.

## Part II — Body–garment contact and garment layers (S3-2, S3-3, S3-4)

**Builds on:**
- the cloth adapter;
- the character proxies;
- P02/P13.

**Work:**
- **Collision bodies.** Build a per-pose collision body from the generated skin. Capsules are too coarse for a
  2 mm clearance, so this needs a convex decomposition or a signed-distance proxy of the skinned mesh.
- **Pose-time contact correction.** Push garment vertices outside the posed body, with a clearance, then judge the
  result by the existing C5 measurement, unchanged.
- **Layer resolve per pose.** Inner garments are pushed inside outer ones (S3-3).
- **Skinned or offset attachment** of rigid equipment (S3-4, the 3.1 mm wrist device).
- **Planted-foot anchors** for the pose-holding ragdoll: this fixes the P02/P10 failures recorded in
  [CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md).

**Gate:** the C5 steps of the e2e runs and Addendum T cases 3–8, with no limit change.

## Part III — Deformation correctives (S3-1)

- **Correctives.** Pose-space corrective shapes or helper bones per joint region, judged by C10 unchanged.
- **Skinning mode.** DQS stays opt-in (decision D3). Correctives are made for one skinning mode, chosen by the owner.

## Part IV — Animation layer and dynamic grasp (S3-5, S3-6)

- **Posture offsets** on clips.
- **Temporal metrics** (C14) on animated renders.
- **Arm IK** to grip frames with approach and release. The existing grasp solver stays the source of grip frames.
- **Physics blending** of animation: an active ragdoll driven by clip targets, built on the force-based motors of
  Part I.

## Part V — Face and hair (S3-7, S3-8)

- **Jaw and lip** weights or lip correctives.
- **Hair dynamics:** hair bones or a strand/cards simulation with head–neck–shoulder collision. Tablet F09/F10 and
  ponytail cases go here.

## Part VI — Production integration (S3-9) and second solver

- **Dressed cast** in the production renderers, after S3-1 to S3-3 for bent poses.
- **Jolt adapter** behind `SolverAdapter`, compared scenario by scenario ([TECHNOLOGY_AUDIT.md](TECHNOLOGY_AUDIT.md)).
- **Offline biomechanics** evaluation with MuJoCo, if the owner wants muscle-level motion.

Every step stays opt-in until it is validated and approved. No production default changes without the owner.
