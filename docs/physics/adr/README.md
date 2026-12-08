# Physics decision records

Stage III Part I. Each record states the decision, the measured evidence and what would change it. **Status**
values: accepted (for this engine, opt-in), proposed (needs the owner), superseded.

| record | decision | status |
| --- | --- | --- |
| [ADR-001](ADR-001-solver-abstraction.md) | FAE world spec and a solver adapter interface; no solver type outside the adapters | accepted |
| [ADR-002](ADR-002-rigid-technology.md) | Rapier deterministic-compat 0.21.0 as the first solver | accepted |
| [ADR-003](ADR-003-cloth.md) | mass-spring cloth in the solver adapter; Blender cloth for comparison only | accepted (sheets), garments planned |
| [ADR-004](ADR-004-deformable-strategy.md) | body deformation: pose-space correctives first; DQS stays opt-in; FEM only for props | proposed |
| [ADR-005](ADR-005-character-representation.md) | characters as 16 mass proxies from the generated body; no change to the generator | accepted |
| [ADR-006](ADR-006-time-and-determinism.md) | fixed step, samples on the step grid, fingerprints and exact state hashes | accepted |
| [ADR-007](ADR-007-collision.md) | fixed collision layers, two-sided masks, sensors, opt-in CCD | accepted |
| [ADR-008](ADR-008-materials.md) | physical materials separate from visual presets, versioned, mapped | accepted |
| [ADR-009](ADR-009-caching.md) | results cached by input fingerprint under `output/_physics/` | accepted |
