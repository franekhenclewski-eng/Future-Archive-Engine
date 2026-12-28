# Physical QC P01–P15, garment QC G01–G13 and foot checks F01–F03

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
| P10 | foot sliding | planted foot slides ≤ 1 cm | the 10 mm the foot-contact tool had when Part I was written; the rendered feet are held to the owner's 5 mm (docs/FOOT_CONTACT.md) |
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

**C5 and C10 are not changed.** Their thresholds and definitions stay as internal Stage 2 (global stage 3) left them.
P02 and P13 are the physics-side counterparts that later parts will use for body–garment contact. They do not replace
C5.

## Stage III Part II: P01–P15 unchanged

Stage III Part II is work inside global stage 4.

Part II adds two sets of checks beside P01–P15: the garment QC G01–G13 and the foot checks F01–F03. It replaces none
of P01–P15 and changes none of their thresholds.

- **Thresholds.** `QC_THRESHOLDS` is unchanged. Test "uses the existing thresholds, unchanged"
  (`tests/physics-garment.test.ts`) asserts resting penetration 5 mm, transient penetration 20 mm, foot slide 10 mm,
  cloth strain 5 % and cloth penetration 2 mm. Test "are those of Part I" (`tests/physics-feet.test.ts`) does the
  same for the foot thresholds.
- **One measurement extended, for a new kind of joint.** Part II adds joints that exist for a time window only
  (`JointSchema.window`, used by the foot anchors; [FOOT_ANCHORING.md](FOOT_ANCHORING.md)). P04 (joint integrity) now
  measures such a joint only inside its window, against the anchor made when it begins (`jointMetrics()` in
  `src/engines/physics/qc.ts`). Measured against its authored anchor for the whole run, a step's anchor had read as
  300 mm of "separation" (reported by the implementing session; no committed JSON file holds that run). Joints
  without a window are measured as before; the 5 mm limit (`QC_THRESHOLDS.jointSeparation`) is unchanged. Test "a
  foot the animation lifts is let go, follows its track and is anchored again where it lands"
  (`tests/physics-feet.test.ts`) asserts P04 pass for the anchored step.
- **P10 is unchanged.** It compares every low, slow sample of a foot with the first one. That is right for a standing
  pose and reads a whole stride as sliding: in the step case P10 fails with 300 mm in the unanchored and in the
  anchored run ([benchmarks/feet.json](benchmarks/feet.json), `cases[foot-step].runs[].P10`). For a foot that
  steps, F02 takes the place of P10: the same drift under the same 10 mm limit, stance by stance. The gate of a step or
  a walk is P02 and F01–F03; P10 is recorded there and counts only for a standing body (`npm run physics -- feet`).

## Status values of the three sets

| set | code | statuses |
| --- | --- | --- |
| P01–P15 | `src/engines/physics/qc.ts` | pass, warn, fail, n/a |
| G01–G13 | `src/engines/physics/garment/qc.ts` | pass, fail, not-measured, not-applicable, experimental |
| F01–F03 | `src/engines/physics/foot-run.ts` (`footChecks()`) | pass, fail, not-applicable |

Meaning of the Part II statuses:

- **pass**: measured, within the threshold. Only pass is a pass.
- **fail**: measured, beyond the threshold.
- **not-measured**: the check exists, but this run has no data for it (for example G13 when every pose was solved
  once).
- **not-applicable**: nothing of that kind in the scene (for example G10 without equipment).
- **experimental**: measured, but there is no accepted threshold yet. Reported with its value, never counted as a
  pass.

A check that did not run is never a pass. A vitest test that is skipped (for example the re-runs on real exports in
`tests/physics-garment-regressions.test.ts` when `output/_physics/dressed/` is absent, as in CI) is not a pass either.

## Garment QC G01–G13

`garmentQc()` in `src/engines/physics/garment/qc.ts` judges one garment solve (one pose of one dressed character). It
is part of every garment result ([CACHE_AND_FINGERPRINTS.md](CACHE_AND_FINGERPRINTS.md)). Its thresholds are existing
ones, unchanged: internal Stage 2 C5 (2 mm, 2 % of the covered vertices per item per pose; `C5_FRACTION_LIMIT` 0.02) and
P13 (2 mm; `GARMENT_QC_THRESHOLDS.clothPenetrationM` = `QC_THRESHOLDS.clothPenetration`).

| id | check | measured | pass | other statuses |
| --- | --- | --- | --- | --- |
| G01 | numerical validity | non-finite output coordinates | none | fail if any |
| G02 | solve converged and settled | per garment: relaxation converged; last coarse-face correction | relaxation at its tolerance and no correction above 0.1 mm left | fail otherwise |
| G03 | cloth–body penetration | deepest cloth particle inside the body after the fit, where the body leaves room: the particles of G04 are left out, and G04 prints how deep they are | ≤ 2 mm (P13) | fail above; not-applicable with no garment |
| G04 | cloth between body parts with no room | particles in confined zones or where two body parts overlap (the skin under the particle lies in another body part, or that part overlaps its own), and the deepest of them | none | experimental when any: no accepted limit, the cloth cannot make room the body does not leave (Part III) |
| G05 | skin through cloth (C5) | the internal Stage 2 `pokeThrough` checks after the fit | every item ≤ 2 % of its covered vertices beyond 2 mm | fail if any item is above; not-applicable when nothing is covered |
| G06 | inner layer through outer (C5) | the internal Stage 2 layer checks (`<inner>.under.<outer>`) after the fit | every pair ≤ 2 % | fail if any pair is above; not-applicable when nothing is covered |
| G07 | no C5 gate made worse | C5 checks that passed before the fit | all still pass | fail if one fails after |
| G08 | counts not increased | skin through cloth, skin inside (`contactInside`) and inner layer through outer (vertices), as in Part II, and skin and cloth crossing (`skinCrossing`, pairs), before and after | no count rises | experimental when one rises: no accepted limit below the C5 gates |
| G09 | edge strain against the skinned garment | p95 and largest strain of the solved cloth against its skinned shape | — | always experimental when cloth was solved; not-applicable otherwise. P12 (5 %) measures strain against rest length in a simulation, a different quantity |
| G10 | equipment penetration | deepest point of a seated part in cloth or skin | ≤ 2 mm (internal Stage 2 tolerance) | fail above; not-measured without seating; not-applicable without equipment |
| G11 | equipment lift within its limit | lift each part needs | ≤ the part's `allowedMotion.maxLiftM` | fail when a part needs more; not-measured / not-applicable as G10 |
| G12 | skin through a garment at its border and beyond | `skinCrossing`: pairs of a triangle of visible skin that the garment does not cover at all three corners and a triangle of the garment that cross, before and after | none after | fail when any is left. `contactInside` is printed beside it for information: a wrist inside a cuff opening is not penetration of the cloth. So are the pairs of skin that the garment covers at all three corners (`skinCrossing.covered`): that skin is under the garment and C5 judges it, but between its corners it can still cut the cloth |
| G13 | repeatable | state hashes of two solves of one input | identical | fail if different; not-measured when solved once |

**What changed in the definitions since Part II** (engine 0.3.0). No limit moved. G12 had no gate: it printed
`contactInside` and was experimental whenever that found anything. It now measures `skinCrossing` and passes or fails,
so it is stricter; `contactInside` stays in its text and in G08. G08 keeps its three counts and has the crossing pairs
as a fourth.

**What G03 leaves out.** G03 is judged where the body leaves room, as in Part II. The last step of the fit puts
particles under their own skin where that skin lies in another part of the body, marks them `body-overlap`, and so takes
them out of G03 into G04, which says how many there are and how deep the deepest is. In the 35 poses these are 14
particles of e2e-03 in `stand`, `sit`, `reach`, `overhead` and `present`, the deepest of each pose 2.88 to 6.01 mm deep.
Without the mark G03 would fail in those five poses: the side of the chest lies up to 4.30 mm inside the upper arm
there, and cloth over it, at any height, cuts the arm. The mark is given only where the skin under a particle lies
inside another body part; every other particle counts for G03 (deepest: 1.50 mm, limit 2 mm). Before that rule the step
marked 28 particles, and under 7 of them there was no other part.

**Frames of a motion.** A frame is placed from the frame before it and moves the cloth by a limited step
([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)), so skin that moves faster than that can come through it. A
particle that is too deep then is brought out in the same frame where a state that passes is found. Where none is, it
counts for G03, for G05 and for G12; it is never taken for cloth between two parts of the body. A particle
that the last step or the frames before have moved sideways is not over its own skin any more: its depth is then the one
under the nearest skin that faces the same way, where that is less than the depth under its own skin.

Tests (`tests/physics-garment.test.ts`, describe "garment QC"):

- "uses the existing thresholds, unchanged";
- "never counts what it did not measure as a pass": a solve without seating and without a repeat reports G10, G11 and
  G13 as not-measured and G09 as experimental; the statuses add up to the 13 checks and pass is fewer than 13;
- "fails when the solve is switched off and the defect stays": G05 and G06 fail;
- "a repeated solve is checked, and a different second state fails" (G13).

**Measured on the generated characters.** [benchmarks/garment-regressions.json](benchmarks/garment-regressions.json),
`runs[].poses[].qc`: five characters, seven poses each, validation mode with `--repeat` (35 poses).

| check | pass | fail | experimental | not-applicable |
| --- | --- | --- | --- | --- |
| G01, G02, G03, G07, G13 | 35 each | 0 | 0 | 0 |
| G04 | 22 | 0 | 13 | 0 |
| G05, G06, G12 | 35 each | 0 | 0 | 0 |
| G08 | 17 | 0 | 18 (skin inside, `contactInside`, in every one; no poke, layer or crossing count rises) | 0 |
| G09 | 0 | 0 | 35 | 0 |
| G10, G11 | 14 each | 0 | 0 | 21 each |

- No check fails. As exported, 27 C5 checks fail, judged by the unchanged internal Stage 2 measurement
  ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md), [MULTI_LAYER_CLOTHING.md](MULTI_LAYER_CLOTHING.md)).
  C5 remains an internal Stage 2 technical failure of the skinned garments; not all internal Stage 2 quality gates pass.
- The experimental counts are reports, not passes: 13 poses hold cloth in a zone with no room for it (G04; on e2e-03 up
  to 2.94 mm under the skin in the armpits, in `present` 6.01 mm), in 18 more skin lies behind the openings and edges of
  a garment than as exported (G08), and edge strain has no accepted limit (G09).
- The cuff on e2e-01 passes G12: 10 vertices of the hand and forearm lie behind the opening in `present` as exported and
  11 after (`contact.before` / `contact.after`, `male_casualsuit02.contactInside`), and no triangle of open skin crosses
  the cloth (8 pairs as exported). Until engine 0.2.0 G12 only reported `contactInside`, as experimental.
- Tests that read these values: `tests/physics-garment-regressions.test.ts`, "every pose converged and solved twice to
  the same state (G13); nothing was skipped", "C5 gate checks failing: 27 as handed over, none after the fit" and "no
  open skin crosses a garment in any pose, the border of the cover included: hands go through the openings (G12)".

## Foot checks F01–F03

`footChecks()` in `src/engines/physics/foot-run.ts` judges the feet of a simulated world against what the animation
says they do. They stand beside P02 and P10 and use their thresholds (`QC_THRESHOLDS.restingPenetration` 5 mm,
`QC_THRESHOLDS.footSlide` 10 mm). Details: [FOOT_ANCHORING.md](FOOT_ANCHORING.md).

| id | check | measured | pass | other statuses |
| --- | --- | --- | --- | --- |
| F01 | sole under the ground | sole penetration at the end of the run, and the deepest | at the end ≤ 5 mm (the P02 limit) | fail above |
| F02 | drift within a stance | largest horizontal drift of a sole within a stance | ≤ 10 mm (the P10 limit) | fail above |
| F03 | released foot follows the animation | where the animation has a foot above the contact height: horizontal distance from its track, and its lowest height while the track is above 2 cm | ≤ 10 mm from the track and above the ground | fail otherwise; not-applicable when no foot leaves the ground |

- In the committed [benchmarks/feet.json](benchmarks/feet.json) F01–F03 are computed for the two step cases
  (`cases[].checksAnchored`) and for the three walks (`cases[<body>-walk].runs[].checks`, all pass): the released step
  passes all three (F02 0.57 mm; F03 0.14 mm from the track, lowest 20.12 mm while the track is above 2 cm); the
  never-released step fails all three (F01 31.45 mm at the end, F02 24.12 mm, F03 304.18 mm from the track). For the
  four standing bodies the file holds P02 and P10, not F01–F03.
- Tests (`tests/physics-feet.test.ts`, describe "release"): "a foot the animation lifts is let go, follows its track
  and is anchored again where it lands", "an anchor that is never released holds the foot back, and every check says
  so" and "F03 is not applicable, not passed, when no foot leaves the ground".
