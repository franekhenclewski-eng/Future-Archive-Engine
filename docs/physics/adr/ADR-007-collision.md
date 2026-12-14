# ADR-007. Collision

**Status.** Accepted for the physics engine.

## Decision

- **Fixed layers:** default, environment, prop, character, equipment, cloth, debris, sensor (solvers carry at most
  16 groups).
- **Two-sided masks:** a collider names the layers it collides with (all by default); a pair collides only if both
  sides accept it.
- **Sensors** report entry and exit events and give no contact force.
- **CCD** is opt-in per body.
- **Contacts** are recorded per step with depth; P02 judges resting penetration, P13 cloth particles inside bodies.
- **Character proxies:** non-adjacent segments of one body do not collide, because an A-pose overlaps at the start.

## Evidence

- b1: a steel sphere at 100 m/s against a 5 mm wall never crosses the wall plane with CCD.
- b2: masked debris falls through the floor, a prop rests at 49.9 mm, a sensor reports entry at 0.179 s
  (0.175 s analytic, one 24 fps sample).

## Consequences

The layer list is a contract: adding a layer bumps `PHYSICS_CONTRACT`.
