# ADR-005. Character representation for physics

**Status.** Accepted for the physics engine (opt-in). The character generator is unchanged.

## Context

Physics needs mass, centre of mass and collision volumes. The FAE generator is the production generator; its
gates (C5, C10) must not change.

## Decision

- Read the generated body (`body.glb`, `report.json`) and write nothing back.
- Mass = body mesh volume × 1030 kg/m³ (whole body with normal lung volume).
- 16 segment proxies with de Leva (1996) mass fractions, interpolated by the gender macro: capsules for limbs sized
  at 1060 kg/m³, boxes for the trunk from measured girths, a sphere head, foot boxes on the ground.
- Support polygon = convex hull of the foot corners; balance margin = signed distance of the COM projection (P09).
- Ragdolls: spherical joints at spine, neck, hips, shoulders, wrists; hinges with anatomical limits at knees,
  elbows, ankles.
  - Passive (implemented): joint damping 0.3 N·m·s/rad.
  - Pose holding (experimental): force-based PD motors, stiffness 30 × the gravity torque of the held load, critical
    damping, 32 iterations.

## Evidence

[CHARACTER_PHYSICS.md](../CHARACTER_PHYSICS.md): four e2e bodies, 38.9–106.3 kg, margins 65.5–79.8 mm; passive
collapse passes all QC; pose holding fails P02 on three bodies and P10 on one (recorded, no threshold changed).

## Consequences

Capsules are too coarse for 2 mm garment clearances: Part II needs collision bodies from the posed skin.
