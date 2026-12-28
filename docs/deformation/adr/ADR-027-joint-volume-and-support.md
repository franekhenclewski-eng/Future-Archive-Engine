# ADR-027. Joint volume opt-in; refuse a body the correctives cannot run on

**Status.** Accepted for the deformation engine (validation only; disabled by default).
Stage III Part IV (global stage 4). **Amended in Part VI:** `joint-volume` 1.1.0 at the shoulder, gain 0.4, is part of
the default stack since engine 0.6.0 ([ADR-051](ADR-051-default-stack-and-opt-in-blend.md)); the measurement below is
of 1.0.0 without a relaxed shoulder in front of it. The support checks are unchanged. This record leaves enabling it in
a default stack to the owner; the amendment is engineering work of the stage's close-out on which the owner was not asked
on its own, and production use remains the owner's decision.

## Problem

Two Part III criteria were partial. D4/E1: joint correction acted only at the hip and lower spine, while DQS loses
28–43 % of the shoulder patch volume and the knee, elbow, wrist and fingers were not corrected. G3: a rig with other
bone names made `tension-relax` do nothing and `skin-contact` put unknown bones into the torso, both without an error,
and a body outside the measured proportions was not flagged. The brief's order for joint work is shoulder, elbow,
wrist, fingers, knee, without regressions; and "never silently report success when a required correction has not run".

## Alternatives

For joints:

1. Extend `tension-relax`'s bone list to every joint. Its strain mask does not respond to volume loss without strain
   (a rotated, shrunken shoulder patch), and it would change the default stack's C10 results everywhere.
2. Pose-space shapes per joint. One model per body, trained on a teacher that does not exist for volume.
3. **A volume corrective per joint**: restore part of the patch volume lost about the joint centre, along the normals,
   weighted by skin weight, continuous in the pose.

For support:

1. Document the limits only (Part III).
2. **Check every body when it is prepared**: hierarchy, bone names against the MakeHuman skeleton, proportions against
   the sixteen measured bodies; refuse a corrective that cannot run as designed, report proportions outside the
   measured range as NOT VERIFIED.

## Decision

- **`joint-volume` 1.0.0** (`correctives/joint-volume.ts`), alternative 3, registered and selectable, **not in the
  default stack**: in the 16-body benchmark it halves the shoulder loss (−28…−43 % → −14…−22 % at gain 0.6) and fixes
  one C10 check but breaks three in the `overhead` pose (377 of 384 against 379), and at gain 0.9 breaks ten more
  ([CORRECTIVES.md](../CORRECTIVES.md), `docs/deformation/benchmarks/joint-volume-part4.json`). It restores losses
  only (`direction: 'loss'`): removing elbow gains compressed skin that C10 then failed.
- **Support checks** (`support.ts`), alternative 2: an invalid hierarchy throws when the body is prepared; a corrective
  whose bones dominate no vertex, or `skin-contact` on vertices labelled with non-MakeHuman bones, is refused before
  any pose with the reason; extra bones and proportions outside the measured range are reported in the run output
  (`body`, contract 1.1.0) and do not stop the run ([MORPHOLOGY.md](../MORPHOLOGY.md) §4–5).

## Reasons

- A regression in C10 is not acceptable in the default stack; an opt-in corrective lets the shoulder improvement be
  measured and chosen per use.
- Refusing is the only way not to report success for a correction that did nothing.

## Evidence

`tests/deformation-joint-volume.test.ts` (no change at bind or under rigid motion, collapse restored, continuity at
the deadband, offset bound), `tests/deformation-support.test.ts` (renamed, missing and extra bones, invalid
hierarchies, unusual proportions), the joint benchmark above.

## Limitations

- D4/E1 stay partial: the default stack still corrects only the hip and lower spine; the hip loses more volume with
  the default stack than with DQS (e2e-02 −8.2 → −11.2 %), because `skin-contact` flattens the thigh against the belly,
  and restoring it would push the skin back into contact.
- The measured range is sixteen bodies of one generator, one mesh and one rig; supporting another rig would need a
  joint mapping into MakeHuman names, which the deformation engine does not apply.

## Consequences

Enabling `joint-volume` in a default stack, or in production, is an owner decision. A body that was silently
uncorrected in Part III is now refused, which can stop a run that used to finish.
