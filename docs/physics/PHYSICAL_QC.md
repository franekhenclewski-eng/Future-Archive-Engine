# Physical QC P01–P15

`src/engines/physics/qc.ts`. These checks judge a simulation result. They are separate from the character gates
C1–C15, which are unchanged and are not replaced by anything here.

Each check reports:

- a status: pass, warn, fail or n/a;
- the measured value;
- the threshold;
- why it matters.

A check is n/a when the scene has nothing for it, for example no cloth.

| id | check | threshold | why this value |
| --- | --- | --- | --- |
| P01 | numerical validity | every state value finite | NaN or infinity means the solver failed |
| P02 | contact penetration | resting overlap at the end ≤ 5 mm (fail); transient peak > 20 mm warns | 5 mm ≈ 2 px on a full-body 1080 × 1920 shot of a 1.75 m figure; impacts overlap briefly by design |
| P03 | energy conservation (undriven rigid scenes) | gain ≤ 1 % of the initial total + 0.01 J | an undriven scene that gains energy is unstable; n/a with motors, kinematic bodies or deformables |
| P04 | joint integrity | separation at a joint ≤ 5 mm | a gap above ~5 mm reads as a detached limb |
| P05 | containment | every dynamic body within 1000 m of the origin | a body that far away tunnelled or exploded |
| P06 | rest stability | bodies expected at rest move < 1 cm/s in the last 0.5 s | 1 cm/s is 0.4 mm per frame at 24 fps |
| P07 | determinism (repeat run) | identical state hash | caches and reviews need the same result every time |
| P08 | checkpoint and resume | identical state hash to the uninterrupted run | a resumed long simulation must equal the uninterrupted one |
| P09 | character balance | COM projection inside the support polygon | a standing pose with the COM outside the feet falls |
| P10 | foot sliding | planted foot slides ≤ 1 cm | same limit as the existing foot-contact regression (`DRIFT_LIMIT`, docs/FOOT_CONTACT.md) |
| P11 | joint limits | ≤ 2° beyond a hinge limit | soft limits overshoot slightly under impact; more reads as a broken joint |
| P12 | cloth stretch | structural strain ≤ 5 % after the first 0.5 s | woven cotton stretches < 3 % under its own weight; 5 % reads as rubber |
| P13 | cloth–collider clearance | no particle more than 2 mm inside a named collider | cloth inside a body or prop is the C5 failure class |
| P14 | scene plausibility | jointed mass ratio ≤ 100, rates and masses plausible | iterative solvers lose accuracy above ~100:1 (PhysX, Jolt and Rapier guidance) |
| P15 | performance budget | ≤ 24 wall s per simulated s | offline budget: 4 min of simulation for a 10 s shot |

**Thresholds.** They are constants in `QC_THRESHOLDS`, with the reasons above in comments. They are new in this
part and were not tuned to make a scenario pass. Where a scenario failed, the cause was found and fixed in code, or
the failure is reported:

- the a2 criterion;
- the f2 strain metric bug;
- the pose-holding P02 and P10 results in [CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md).

**C5 and C10 are not changed.** Their thresholds and definitions stay as Stage 2 left them. P02 and P13 are the
physics-side counterparts that later parts will use for body–garment contact. They do not replace C5.
