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
- **Cloth and other deformables resume on a grid** (Stage III Part VI, global stage 4). Rapier 0.21.0 keeps state of
  the contacts of cloth and soft bodies in its narrow phase that a snapshot leaves out, so a run resumed while a cloth
  lay on a body ended in another state. In a world with cloth or soft bodies the Rapier adapter therefore replaces the
  narrow phase by that of the world's own snapshot every 10 steps (`RENEW_STEPS`, the warm-up counted), in every run,
  resumed or not, and saves only on that grid; at 240 Hz that is every film frame. A snapshot asked for between two grid
  steps is refused with a message that names the step. Rigid worlds are left alone: they resume from any step.

## Evidence

- f2 (40 boxes, a flag, a hinge): the same state hash in a run, a repeat and a resume from mid-run.
- `tests/physics-sim.test.ts` checks repeat and resume in CI; for a cloth in contact "a cloth in contact,
  resumed from a checkpoint, ends in the state and with the events of the uninterrupted run" and "refuses to save a
  world with cloth off the grid on which a resumed run is exact, and a rigid one nowhere".

## Consequences

- Determinism holds for the same solver build and inputs. The deterministic-compat build is chosen for
  cross-platform repeatability; cross-machine equality is assumed from the build, not measured on a second machine.
- Any input change, including a material preset, changes the fingerprint.
