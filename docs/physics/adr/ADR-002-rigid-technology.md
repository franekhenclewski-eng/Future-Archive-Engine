# ADR-002. Rigid and articulated body technology

**Status.** Accepted for the physics engine (opt-in).

## Context

Candidates were installed and measured on the same scenes ([TECHNOLOGY_AUDIT.md](../TECHNOLOGY_AUDIT.md)): Rapier
(deterministic-compat and SIMD builds), Jolt 1.1.2 (WASM), cannon-es 0.20, PyBullet 3.2.7, MuJoCo 4.1, and
Blender 5.0.1 cloth for comparison. PhysX, Chaos, Havok and ammo.js were not installed (reasons in the audit).
AGPL and non-commercial libraries are excluded from the production chain.

## Decision

`@dimforge/rapier3d-deterministic-compat` **0.21.0**, pinned exactly, Apache-2.0, is the first solver.

- It is the only candidate with rigid bodies, CCD, impulse and multibody joints, cloth, FEM soft bodies and
  snapshots, callable from Node.
- The deterministic build gives cross-platform determinism; the measured repeat and restore are bit-exact (P07, P08).
- Defaults: 240 Hz step, 4 solver iterations, contact frequency 120 Hz (30 Hz let a 10-box stack sink 2.2 cm).

## Evidence

[BENCHMARKS.md](../BENCHMARKS.md): 15 of 15 scenarios pass, e.g. pendulum period 2.01039 s against 2.01040 s,
sliding stop 0.7632 m against 0.7648 m, effective friction 0.4659 against 0.475.

## Rejected or deferred

- **Jolt:** evaluate further as a second adapter (best stack results; motors and soft bodies not tested here).
- **MuJoCo:** evaluate further for offline biomechanics (no restitution coefficient, no CCD; thin chains unstable).
- **PyBullet, cannon-es:** rejected on accuracy and restore.
- **Havok:** paid; would need the owner's approval.

## Consequences

- The binding has no motors for multibody joints, so the pose-holding ragdoll uses impulse joints.
- A version bump of the package invalidates every cached result (fingerprint) and must re-run the benchmarks.
