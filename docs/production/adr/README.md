# Production integration decision records

Stage III Part VI (global stage 4): the production run from spec to delivered film. Numbering continues the character
detail records ([../../character-detail/adr/README.md](../../character-detail/adr/README.md)); the register of every
number is in [../../README.md](../../README.md#adr-register). ADR-034 (the Jolt Physics adoption) is also a Part VI
record, but it belongs to the physics engine and lives with its records:
[../../physics/adr/ADR-034-jolt-adoption.md](../../physics/adr/ADR-034-jolt-adoption.md).

Each record states the problem, the alternatives, the decision and its consequences, and most add the reasons, the
evidence and how the result differs from the plan. Every record here has the
status **Accepted (draft)**: an engineering decision of the package that wrote it, drafted on the Part VI integration
branch. It is not the owner's acceptance of a stage or a gate. Of the three owner decisions of Part VI
([../README.md](../README.md#open-owner-decisions)), P6-O1 and P6-O3 stay open; P6-O2 was taken on 2026-12-22 by the
working session under the owner's instruction (ADR-040). A later change to a decision is recorded as a dated amendment
in the record; the original text is not rewritten.

| record | decision | package | status |
| --- | --- | --- | --- |
| [ADR-035](ADR-035-production-lifecycle.md) | production lifecycle, run state machine and completion evidence | WP2 | Accepted (draft) |
| [ADR-036](ADR-036-job-model.md) | job model and in-process render scheduler | WP5 | Accepted (draft) |
| [ADR-037](ADR-037-frame-persistence.md) | frame persistence, frame manifests v2, resume compatibility keys and the PNG intermediate | WP4 | Accepted (draft) |
| [ADR-038](ADR-038-preflight.md) | pre-render preflight and disk estimates | WP3 | Accepted (draft) |
| [ADR-039](ADR-039-encode-validate-audio.md) | encode presets, video validation, encoder provenance, licence position and the audio boundary | WP6 | Accepted (draft) |
| [ADR-040](ADR-040-output-catalogue.md) | output catalogue, immutable versions, record locking and output layout | WP7 | Accepted (draft) |
| [ADR-041](ADR-041-delivery-transports.md) | delivery by catalogue version, delivery transports and retrieval verification | WP10 | Accepted (draft) |
| [ADR-042](ADR-042-quality-downgrades-metadata.md) | quality modes, downgrades, the render-configuration snapshot and MP4 metadata | WP9 | Accepted (draft) |
| [ADR-043](ADR-043-resources-retention.md) | resources and retention: disk admission, resident memory, cleanup, render report | WP8 | Accepted (draft) |
| [ADR-044](ADR-044-pipeline-seams.md) | pipeline seams: stage modules, CLI command modules and atomic record writes | WP1 | Accepted (draft) |
| [ADR-045](ADR-045-character-production-contract.md) | character production contract and unified character preparation | X2 | Accepted (draft) |
| [ADR-046](ADR-046-render-backend-interface.md) | render-backend interface: one registry for the render stage, the job planner, the shot renderer and backend QC | X16 | Accepted (draft) |
| [ADR-047](ADR-047-derived-scenes-explicit-shots.md) | scenes are derived, shots are explicit: the production plan | X5 | Accepted (draft) |
| [ADR-048](ADR-048-engine-activation.md) | engine activation: one run-mode resolver, and every manifest says how its engine is switched | X7 | Accepted (draft) |
| [ADR-049](ADR-049-canonical-hashing.md) | one canonical hashing module in core | X8 | Accepted (draft) |
| [ADR-050](ADR-050-locomotion-plan.md) | locomotion 2.0.0: one contact-space plan for every renderer | P0 locomotion | Accepted (draft) |

The next free number is in the register ([../../README.md](../../README.md#adr-register)).
