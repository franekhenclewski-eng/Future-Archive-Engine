# Character detail decision records

Stage III Part V (global stage 4). Numbering continues the deformation records
([../../deformation/adr/README.md](../../deformation/adr/README.md)). Each record states the problem, the
alternatives, the decision, the reasons, the evidence, the limitations and the consequences. "Accepted" is an
engineering decision for the opt-in character detail engine; it is not the owner's acceptance of any gate, and no
record changes production rendering, skinning or appearance.

| record | decision | status |
| --- | --- | --- |
| [ADR-029](ADR-029-engine-boundary-and-data-flow.md) | a separate opt-in engine with read-only inputs (motion-track bone frames, Blender head export); never corrected body positions | accepted (opt-in, disabled by default) |
| [ADR-030](ADR-030-visibility-detail-classes-and-lod.md) | visibility from coverage and bone-attached proxies, six detail classes with a render/simulation dependency graph, a whole-shot LOD schedule with a symmetric hold (contract 2.0.0) | accepted (opt-in) |
| [ADR-031](ADR-031-face-eye-oral-checks-and-rig-contracts.md) | face, eye and oral checks on head geometry exported per jaw/gaze state; rig contracts that report and never repair | accepted (opt-in) |
| [ADR-032](ADR-032-hair-system.md) | own hair system: scalp from the exported skin, rule-grown guides and children, five representations with an underlayer, solids-win colliders and equipment containers, approximate position-based dynamics on a checkpointed timeline | accepted (opt-in) |
| [ADR-033](ADR-033-cover-optics-and-iris-measurement.md) | effective transmission of covers from the material preset (two passes = one pass squared); iris colour measured on the texture | accepted (opt-in) |
