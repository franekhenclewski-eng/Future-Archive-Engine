# ADR-008. Physical materials

**Status.** Accepted for the physics engine.

## Decision

- Physical presets (rigid, cloth, soft) live in `materials.ts`, separate from the visual shader presets, versioned
  by `PHYSICAL_MATERIALS_VERSION` (1.0.0).
- Every value has a `basis` field: typical engineering values inside published ranges, not FAE measurements.
- Pair rules: friction is the mean, restitution the larger value.
- All 34 visual presets map to a physical preset; `materialIssues()` refuses an unmapped one.
- Only the presets a world uses enter its fingerprint.

## Evidence

a2 (effective friction 0.4659 against the pair mean 0.475) and a3 (rubber bounce apex 0.479 m against 0.49 m)
check the pair rules. [MATERIALS.md](../MATERIALS.md) lists the presets.

## Consequences

A preset change bumps the version and invalidates only the cached results that use it.
