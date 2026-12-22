# ADR-013. Foot anchoring

**Status.** Accepted for the physics engine (opt-in; no production stage calls the physics engine).

## Context

- Part I's pose-holding ragdoll (experimental) fails P02 on three generated bodies (feet about 5 mm into the ground at
  rest) and P10 on e2e-03-senior-petite (feet creep 2–3 mm/s). Part I's working hypothesis, the ankle motor pressing
  one edge of the foot box into the ground, was left unresolved ([CHARACTER_PHYSICS.md](../CHARACTER_PHYSICS.md)).
- The brief forbids freezing both feet and asks to tell planted, walking, running, lifting, sliding and passive feet
  apart, through a contract that Part IV can consume, without weakening P02 or P10.
- Measured in Part II: the solver's contact stiffness scales with the mass of the touching body. Two 0.9 kg box feet,
  each under 32 kg, sink (sole 2.47 mm and 2.74 mm under at the end) and fail P10 at 10.9 mm; 8 kg feet under the same
  load stay at 0.48 mm and pass P10 at 0.1 mm ([benchmarks/feet.json](../benchmarks/feet.json), cases
  `loaded-feet-0.9kg-under-32kg` and `loaded-feet-8kg-under-32kg`).

## Decision

- **A foot contact contract**, `FootContactSchema` (version `FOOT_CONTACT_VERSION` 1.0.0): detection (height 5 mm,
  speed 0.02 m/s, time 0.05 s, load 5 % of body weight), anchor (`heel-ball` or `centre`), release (lift speed
  0.05 m/s, slide friction 0.8), ground (a plane). Part II also reserved a `pullFraction` for a release on a pulling
  force; nothing read it, and Part VI (contract `fae.physics.garment/2`) removed it.
- **A classifier** (`classifyFeet`) gives each sample of the animation's foot track one of six states with a
  confidence; `plantedIntervals` takes the planted intervals.
- **Ground anchors** (`withFootAnchors`): for each planted interval, two spherical joints between the ground and the
  sole, at 15 % (heel) and 75 % (ball) of the foot length, made where the foot is when the interval begins, at ground
  height, and removed when it ends. Contact between foot and ground stays on, so P02 still measures the real overlap.
- **Time-windowed joints** in the Part I world contract (`JointSchema.window`): fixed and spherical joints in maximal
  coordinates, without a motor, created and removed by the Rapier adapter while stepping, kept in snapshots.
  `jointMetrics` (P04) measures such a joint only inside its window.
- **Checks beside P02 and P10**, with their thresholds: F01 (sole under the ground), F02 (drift within a stance), F03
  (a released foot follows the animation). P02, P04 and P10 and their thresholds are unchanged.

## Evidence

[FOOT_ANCHORING.md](../FOOT_ANCHORING.md) and [benchmarks/feet.json](../benchmarks/feet.json):

- e2e-01-standard: P02 fail 5.16 mm → pass 0.16 mm; P10 8.7 mm → 1 mm.
- e2e-01-standard-field (same body): the same values.
- e2e-02-tall-heavy: P02 fail 5.16 mm → pass 0.12 mm; P10 7.6 mm → 0.9 mm.
- e2e-03-senior-petite: P10 fail 12.5 mm (3.09 mm/s) → pass 1.1 mm; P02 4.52 mm → 0.19 mm.
- With anchors no P check fails on any of the four bodies; wall time stays about 0.4 s per 4 s run.
- Step case: the foot is released, follows its track (0.14 mm off) and ends 300.0 mm forward; F01–F03, P02 and P04
  pass; P10 fails at 300 mm, as it does on the unanchored run of the same step (see Consequences). The same step with
  no release fails F01–F03, P02 (49.02 mm), P04 and P10.
- `tests/physics-feet.test.ts` (21 tests): the defects reproduced and removed on committed ragdoll fixtures of
  e2e-01-standard and e2e-03-senior-petite, the classifier, release, determinism, and resume across a window boundary
  (checkpoints at steps 120 and 312 end in the same state hash).

## Consequences

- The light foot proxy and the solver's contact are unchanged: the anchors carry the load. The mechanism is not
  specific to feet; it is a property of carrying a load through a light body (header of
  `src/engines/physics/foot-contact.ts`).
- P10 reads a whole stride as sliding (300 mm on the step case) because it compares every low, slow sample with the
  first. It stays unchanged; F02 measures a stepping foot per stance.
- Anchors follow what the animation says the feet do. Nothing drives the ragdoll from an animation yet, so on the
  generated bodies only standing was measured; stepping is measured on a synthetic world only.
- The anchors enter the world fingerprint (another anchor layout is another result).
- Nothing here changes the render-side foot contact ([../../FOOT_CONTACT.md](../../FOOT_CONTACT.md)).

## Revisit when

- Animation and physics are integrated: release on a pulling force, feet driven by animation tracks on the ragdoll,
  walking and running on a generated body.
- The ground is not a plane (scene meshes).
- A solver or adapter change alters contact stiffness: re-run `npm run physics -- feet` and the loaded-feet cases.
