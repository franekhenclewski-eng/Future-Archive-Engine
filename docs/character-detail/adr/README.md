# Character detail decision records

Stage III Part V. Numbering continues the deformation records
([../../deformation/adr/README.md](../../deformation/adr/README.md)). Each record states the problem, the
alternatives, the decision, the reasons, the evidence, the limitations and the consequences. "Accepted" is an
engineering decision for the opt-in character detail engine; it is not the owner's acceptance of any gate, and no
record changes production rendering, skinning or appearance.

| record | decision | status |
| --- | --- | --- |
| [ADR-029](ADR-029-engine-boundary-and-data-flow.md) | a separate opt-in engine with read-only inputs (motion-track bone frames, Blender head export); never corrected body positions | accepted (opt-in, disabled by default) |
