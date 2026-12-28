# Deformation decision records

Stage III (global stage 4): Part III (ADR-015 to ADR-025), Part IV (ADR-026, ADR-027), Part V (ADR-028) and Part VI
(ADR-051, ADR-052; the numbers between belong to other engines and to production). Numbering continues the physics records
([../../physics/adr/README.md](../../physics/adr/README.md)). Each record states the problem, the alternatives, the
decision, the reasons, the evidence, the limitations and the consequences. "Accepted" is an engineering decision for the
opt-in deformation engine; it is not the owner's acceptance of internal Stage 2 (global stage 3), C10 or any gate, and
no record changes production skinning.

| record | decision | status |
| --- | --- | --- |
| [ADR-015](ADR-015-deformation-engine.md) | a separate opt-in deformation engine that reads rig exports and writes corrected positions as new data | accepted (opt-in, disabled by default) |
| [ADR-016](ADR-016-skinning.md) | dual quaternion skinning (Blender's) as the corrective base; LBS and hybrids benchmarked, not selected; no production change | accepted (engine only) |
| [ADR-017](ADR-017-solver-correctives.md) | tension relaxation and skin contact solvers, each guarded against worsening the edge ratios of its own input | accepted (opt-in, experimental) |
| [ADR-018](ADR-018-pose-space.md) | pose-space correctives (Gaussian RBF) trained on the solvers, opt-in | experimental, not selected |
| [ADR-019](ADR-019-c10-methodology.md) | C10 stays Blender's measure, unchanged; a TypeScript mirror for iteration only | accepted |
| [ADR-020](ADR-020-output-contract-and-cache.md) | output contract, fingerprints and result store; no cross-machine determinism claim | accepted (opt-in) |
| [ADR-021](ADR-021-part2-gating.md) | Part II regression gate by injecting the correction into dressed exports | accepted (measurement only) |
| [ADR-022](ADR-022-anatomy-and-soft-tissue.md) | anatomical space constraints and joint correction on the skin; no muscle or soft-tissue simulation | accepted (opt-in, experimental) |
| [ADR-023](ADR-023-geometry-interchange.md) | rig export in, absolute posed positions with a declared frame out; no renderer format yet | accepted (contract 1.0.0; renderer integration deferred to Part VI) |
| [ADR-024](ADR-024-morphology.md) | one configuration for every body; the per-body pose-space model refused on another body | accepted (sixteen bodies measured) |
| [ADR-025](ADR-025-performance.md) | CPU reference implementation, solver cost per pose measured; no real-time claim | accepted (reference only) |
| [ADR-026](ADR-026-continuous-correctives.md) | continuous correctives (`tension-relax`, `skin-contact` 2.0.0) instead of a temporal filter, warm start or lower strength | accepted (validation default stack; engine disabled by default) |
| [ADR-027](ADR-027-joint-volume-and-support.md) | `joint-volume` opt-in, not default (C10 regressions in `overhead`); bodies and rigs the correctives cannot run on are refused | accepted (opt-in) |
| [ADR-028](ADR-028-volumetric-contact-and-safe-boundary.md) | H1's cause measured; volumetric `skin-contact` 3.0.0 kept experimental (continuous, but corrects far less); Part V reads no corrected positions. Amendment (Round A): a written H1 criterion, surface `skin-contact` 4.0.0 and `tension-relax` 3.0.0, opt-in; no measured stack passes H1. Round F: experimental `skin-contact` 4.1.0. Round G: the default `skin-contact` 2.0.0 can move head vertices (1.85 mm on one of 96 C10 poses); opt-in 2.1.0 pins the head; making it the default is an owner decision | accepted (experimental correctives; boundary tested; H1 FAIL) |
| [ADR-051](ADR-051-default-stack-and-opt-in-blend.md) | a default stack for hip, shoulder, thumb and contacts that never moves the head; a blend of the corrections over time stays opt-in, because it missed its rule (H1 stays FAIL) | accepted (engine only, disabled by default); amended by ADR-052 |
| [ADR-052](ADR-052-correction-within-a-budget-of-the-motion.md) | on a track the correction changes only within a budget of the skin's own motion (path envelope, 0.8 and 8 mm); the thumb stage works on stretched skin only; H1 passes on the three tracks | accepted (engine only, disabled by default) |

The brief's list (§17) maps to these records: skinning and DQS evaluation (ADR-016), corrective architecture (ADR-015,
ADR-017), PSD (ADR-018), anatomical deformation and muscle/soft tissue (ADR-022), morphology (ADR-024), geometry
interchange (ADR-023), cache identity (ADR-020), performance (ADR-025). ADR-019 (C10 method) and ADR-021 (Part II
gate) record how the results were measured.
