# ADR-006. Time and determinism

**Status.** Accepted for the physics engine.

## Decision

- **Fixed step**, default 240 Hz, with optional substeps and a warm-up period before t = 0.
- **Samples on the step grid** at the film rate (24 Hz): 240 / 24 = 10 steps per frame, exact. A rate that does not
  divide the step rate is reported (`stepsPerFrame`). Kinematic paths are interpolated at step times (`samplePath`).
- **Input fingerprint**: SHA-256 of canonical JSON of the contract version, engine version, solver identity and
  settings, the spec and the material presets it uses.
- **State hash**: SHA-256 of the float-exact state (positions, rotations, velocities, particles).
- **Checkpoints**: solver snapshots at requested times; a run resumed from one must reach the same state hash (P08).

## Evidence

- f2 (40 boxes, a flag, a hinge): the same state hash in a run, a repeat and a resume from mid-run.
- `tests/physics-sim.test.ts` checks repeat and resume in CI.

## Consequences

- Determinism holds for the same solver build and inputs. The deterministic-compat build is chosen for
  cross-platform repeatability; cross-machine equality is assumed from the build, not measured on a second machine.
- Any input change, including a material preset, changes the fingerprint.
