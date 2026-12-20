# Physics decision records

Stage III Parts I (ADR-001 to ADR-009), II (ADR-010 to ADR-014) and VI (ADR-034), inside global stage 4. Each record
states the decision, the measured evidence and what would change it. **Status** values: accepted (for this engine,
opt-in), proposed (needs the owner), superseded. "Accepted" is an engineering decision for the opt-in physics engine;
it is not the owner's acceptance of internal Stage 2 (global stage 3) or of any gate.

| record | decision | status |
| --- | --- | --- |
| [ADR-001](ADR-001-solver-abstraction.md) | FAE world spec and a solver adapter interface; no solver type outside the adapters | accepted |
| [ADR-002](ADR-002-rigid-technology.md) | Rapier deterministic-compat 0.21.0 as the first solver | accepted |
| [ADR-003](ADR-003-cloth.md) | mass-spring cloth in the solver adapter; Blender cloth for comparison only | accepted (sheets); garment contact on characters took another path in Part II: ADR-010 |
| [ADR-004](ADR-004-deformable-strategy.md) | body deformation: pose-space correctives first; DQS stays opt-in; FEM only for props | proposed |
| [ADR-005](ADR-005-character-representation.md) | characters as 16 mass proxies from the generated body; no change to the generator | accepted |
| [ADR-006](ADR-006-time-and-determinism.md) | fixed step, samples on the step grid, fingerprints and exact state hashes | accepted |
| [ADR-007](ADR-007-collision.md) | fixed collision layers, two-sided masks, sensors, opt-in CCD | accepted |
| [ADR-008](ADR-008-materials.md) | physical materials separate from visual presets, versioned, mapped | accepted |
| [ADR-009](ADR-009-caching.md) | results cached by input fingerprint under `output/_physics/` | accepted |
| [ADR-010](ADR-010-garment-fit.md) | garment contact as a quasi-static fit per pose on the skin surface (one height per particle, contacts as bounds); Rapier trimesh soft bodies and an own relaxation solver rejected | accepted (opt-in, disabled by default) |
| [ADR-011](ADR-011-layer-order.md) | layer order from stated relations, then layer classes, never from mesh positions; same class without a relation refused | accepted (opt-in, disabled by default) |
| [ADR-012](ADR-012-equipment-attachment.md) | one attachment contract for every worn part; seating per pose and jointed dynamics; who yields is stated | accepted (opt-in, disabled by default) |
| [ADR-013](ADR-013-foot-anchoring.md) | time-windowed spherical ground anchors on planted feet, released by the animation's track; P02 and P10 unchanged | accepted (opt-in) |
| [ADR-014](ADR-014-garment-modes-and-cache.md) | garment run modes (default disabled; production use refused until Part VI) and garment results stored by fingerprint | accepted (opt-in, disabled by default) |
| [ADR-034](ADR-034-jolt-adoption.md) | Jolt Physics adoption, Section 6.4 outcome 1: an isolated adapter chosen by name, an optional dependency, honest refusals; Rapier stays the default; the conditions and the owner's approval needed to change a default | accepted (opt-in; not a production solver) |
