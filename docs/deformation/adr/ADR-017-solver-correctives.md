# ADR-017. Solver correctives first: tension relaxation and skin contact

**Status.** Accepted for the deformation engine (opt-in, experimental; no production stage uses it).

## Problem

C10 fails for two kinds of reason ([C10_DIAGNOSIS.md](../C10_DIAGNOSIS.md)): skinning concentrates a joint's motion
on a few edges (crushed or over-stretched edges and folded faces at the hip in `sit`, at the shoulder), and it moves
body parts rigidly through each other (upper arm into the ribcage, thigh into the belly, finger into finger). The
correction must be deterministic, procedural (no downloaded models or sculpted shapes), versioned, per region, with
diagnostics, and must not degrade anything C10 measures.

## Alternatives

1. **Sculpted or baked corrective shapes per pose** (classic pose-space deformation with artist shapes). No artist,
   no licensed shapes, and one set per body; a new body shape would need new shapes.
2. **Helper bones** in the rig. Changes the generator's rig and its stored characters, outside Part III's remit, and
   the C10 measure would then measure a different rig.
3. **Physical soft-tissue simulation** (FEM tissue, Part I ADR-004 point 3). Needs a tetrahedral body per character
   and pose; out of scope, and the brief keeps practical soft tissue separate from physical simulation.
4. **Geometric solvers run per pose on the skinned mesh**: a Laplacian tension relaxation for strain and a contact
   resolver for skin-on-skin penetration, each guarded against worsening the edge ratios of its own input (the guard
   of `tension-relax` is not a hard guarantee and reports `guardViolations`; [CORRECTIVES.md](../CORRECTIVES.md)).

## Decision

Alternative 4, as two versioned correctives applied in order (`DEFAULT_CORRECTIVES`, `src/engines/deformation/deform.ts`):

1. **`tension-relax` 1.0.0** (`correctives/tension-relax.ts`): inside a mask driven by edge strain (stretch and
   compression, smoothstep between ln 1.6 and ln 3, grown four rings) on the hip and lower-spine bones, each vertex is
   re-solved to the mean of its neighbours plus its rest umbrella Laplacian rotated by its own skinning rotation
   (Laplacian coordinates). A per-region guard keeps each region's worst compression and worst stretch (smallest and
   largest posed / bind edge ratio) no worse than skinning left them.
2. **`skin-contact` 1.0.0** (`correctives/contact.ts`): intersecting triangle pairs that did not intersect in the bind
   pose are pushed apart along each side's own inward normal, spread over neighbours, per connected cluster. A step is
   accepted only if the cluster's intersecting pairs decrease and it folds no face (per triangle against its skinning
   rotation, and per polygon against its dominant bone's rotation, which is the C10 test), crushes no edge below half
   its length, takes no edge's posed / bind ratio outside the range the input has in the body parts of its two ends
   (torso, an arm, a hand, a leg, ...; the stricter of the two ranges), and lets no compressed (below half its bind
   length) or stretched (above twice) edge get more than 5 % worse than the input. So no body part's smallest or
   largest edge ratio gets worse. An earlier version held only the whole mesh's range; a hand region's largest ratio
   then rose from about 1.83 to about 1.99 while the mesh's largest stayed in the torso, which the C10 regions
   exposed, so the range is held per body part.

The guards are constraints on each corrective's own input. The C10 reference body is never read by a corrective.

## Reasons

- Both are local, deterministic (Jacobi iterations; clusters in index order), procedural and exactly zero in the bind
  pose (tested).
- They work on any body the generator produces without per-body data.
- The guards make "do no harm" a property of the algorithm rather than of tuning on the benchmark bodies.

## Evidence

[C10_DIAGNOSIS.md](../C10_DIAGNOSIS.md), [MORPHOLOGY.md](../MORPHOLOGY.md) and `docs/deformation/benchmarks/c10.json`:
C10 checks before and after on the three e2e bodies, measured in Blender by the unchanged `body_gen.deformation`,
and on all 16 rig exports by the TypeScript mirror, with no check that passed before failing after.

## Limitations

- It is a visual approximation of soft tissue: no material, mass, volume preservation or dynamics.
- The relaxation's region list (hip, lower spine) and both correctives' thresholds were chosen on the e2e bodies
  and checked on 13 further bodies; they are not derived from anatomy.
- Contact resolution is a per-pose solve: it is not continuous in the pose by construction
  ([TEMPORAL.md](../TEMPORAL.md)).
- Contact is slow: `skin-contact` takes 2.1–7.3 s per pose and `tension-relax` 18–96 ms (with skinning) on the three
  e2e bodies, median of three on a 4-vCPU container with little other load; the means over the six C10 poses of all sixteen
  bodies (2.8–7.8 s per pose) were taken with other jobs running. Not real-time ([PERFORMANCE.md](../PERFORMANCE.md),
  [ADR-025](ADR-025-performance.md)).

## Consequences

Any change to an option or algorithm is a version bump of that corrective and is in every fingerprint.
[ADR-018](ADR-018-pose-space.md) uses these solvers as the teacher for a pose-space model.
