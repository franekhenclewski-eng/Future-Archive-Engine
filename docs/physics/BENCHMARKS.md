# Physics benchmarks A–F (Part I) and garment and foot benchmarks (Part II)

Part I and Part II are Stage III Parts I and II, work inside global stage 4.

```bash
npm run physics -- bench                                   # all scenarios; exit 1 if any fails
npm run physics -- bench a4-stack c1-pendulum              # some
npm run physics -- bench --write docs/physics/benchmarks/results.json
npm run physics -- character <body dir>… --write docs/physics/benchmarks/character.json
```

The scenarios are in `src/engines/physics/scenarios.ts`. Each has analytic or reference checks and the physical QC
([PHYSICAL_QC.md](PHYSICAL_QC.md)). Scenarios marked "determinism" also run a second time and once resumed from a
mid-run checkpoint (P07, P08).

Results of the committed run are in [benchmarks/results.json](benchmarks/results.json) and
[benchmarks/character.json](benchmarks/character.json):

- 4 vCPU Xeon 2.30 GHz;
- Node v22.23.5;
- Rapier deterministic-compat 0.21.0;
- step 1/240 s, 24 samples/s.

results.json was measured again for engine 0.3.0, beside other work on the machine (load average 15 on 4 CPUs): its
times are several times those of an idle machine. The column ms/step below and "Performance" keep the times of the
first run, on an idle machine. Every rigid scenario and e1, f1 and f2 end in the same state as then; e2 ends in another
one, because the contact state of a cloth is renewed every 10 steps ([ADR-006](adr/ADR-006-time-and-determinism.md)).

The fast ones run in CI: `tests/physics-sim.test.ts`.

## Results

**15 of 15 scenarios pass.**

| id | group | what | measured | expected / criterion | ms/step |
| --- | --- | --- | --- | --- | --- |
| a1-free-fall | A rigid | sphere from 10 m, 1 s | 5.0916 m, 9.8066 m/s | integrator 5.0762, analytic 5.0967 m; 9.80665 m/s | 0.61 |
| a2-incline-friction | A rigid | cube on 30°: μ 0.6 holds; pair μ 0.475 slides | holds (4.2 mm settle); effective μ 0.4659 | ≤ 5 mm; μ 0.475 ± 2 % | 0.07 |
| a3-restitution | A rigid | rubber sphere from 1 m | apex 0.479 m | 0.49 m ± 8 % (24 fps sampling) | 0.02 |
| a4-stack | A rigid | 10 concrete cubes, 5 s | top drop 2.2 mm, drift 0.16 mm | < 1 cm | 0.11 |
| a5-sliding-stop | A rigid | cube at 3 m/s on concrete | 0.7632 m | v²/(2μg) = 0.7648 m | 0.02 |
| a6-free-rotation | A rigid | box spinning, zero g | 5.0021 rad/s, energy drift 3.1 mJ | 5 rad/s, conserved | 0.01 |
| b1-ccd-thin-wall | B collision | steel sphere at 100 m/s, 5 mm wall | centre stops 36.9 mm before the wall; overlap 15.6 mm at impact | never crosses the wall plane | 0.09 |
| b2-layers-and-sensor | B collision | masked debris, prop, sensor | debris through the floor; prop rests at 49.9 mm; sensor entry 0.179 s | 50 mm; 0.175 s (± one 24 fps sample) | 0.02 |
| c1-pendulum | C articulated | 1 m, 10° | period 2.01039 s | 2.01040 s | 0.02 |
| c2-chain-reduced-vs-maximal | C articulated | two 10-link chains | joint gap 1.3e-7 m reduced, 1.5 mm maximal | ≤ 5 mm (P04) | 0.48 |
| c3-hinge-limit-motor | C articulated | door motor; door past its limit | 1.0472 rad; 1.5708 rad | 60°; limit 90° | 0.02 |
| e1-cloth-hang | E cloth | 1 m cotton, 25 × 25, pinned corners, 3 s | strain 4.68 % | ≤ 5 % (P12) | 6.27 |
| e2-cloth-drape | E cloth | cotton onto a 0.3 m sphere | clearance 8.3 mm, strain 2.67 % | no particle inside (P13), ≤ 5 % | 8.99 |
| f1-fem-hanging-bar | F deformable | soft rubber bar under own weight | −0.618 mm | −0.705 mm uniaxial (ν 0.48 shortens it) ± 15 % | 1.13 |
| f2-determinism-mixed | F deformable | 40 boxes, a flag, a hinge: run twice and resumed | same state hash in all three runs | P07, P08 | 1.01 |

**Group D (characters)** runs on generated bodies rather than in `scenarios.ts`, because it needs a body GLB from the
character engine ([CHARACTER_PHYSICS.md](CHARACTER_PHYSICS.md)):

- **Passive collapse.** All QC passes on e2e-01, e2e-01-field, e2e-02 and e2e-03.
- **Pose holding.** Experimental; it fails P02 (3 bodies) and P10 (1 body).

## What the runs found and changed

- **a2.** The first criterion compared the sliding distance (0.473 m) with the analytic 0.435 m at ± 5 % and failed.
  - Rapier's effective friction is 0.466 against 0.475 (−1.9 %).
  - The acceleration g(sin θ − μ cos θ) is a small difference, so that becomes +8.9 % in distance.
  - The criterion is now the recovered friction coefficient (± 2 %). The distance is still reported, with its error.
- **f2.** The strain of the flag read 1104 % at rest. A metric bug, not the simulation:
  - positions were in grid order, edges in solver order;
  - on a square grid that mismatch is only a transpose, so e1 and e2 hid it.
  - Fixed in the adapter, with a regression test.
- **c3.** The limited door turned 4.5 rad: limits on the joint descriptor are not applied by the binding. Fixed,
  with a regression test.
- **Cloth stiffness.** With springs capped at the step rate and soft shear, e1 stretched 15 %.
  - Measured: 480 Hz springs are stable at a 240 Hz step.
  - Cap raised to 2 × step rate, and shear floored at half the stretch frequency.
  - e1 is now 4.68 %. Both adjustments are reported as warnings in the result.
- **b1.** Sampling at 24 fps missed the impact. The scenario samples at 240 Hz and checks that the centre never
  crosses the wall plane.

## Performance

**Rigid.** Per step: 0.01–0.6 ms for the A–C scenarios. A 1000-box pile: 10.9 ms (audit).

**Cloth.** 6–9 ms per step at 625 particles: 1.5–2.3 s of wall time per simulated second.

**Character.** A 16-proxy ragdoll runs at 0.15–0.4 ms per step, 0.035–0.1 wall s per simulated s.

Everything is far inside the P15 budget (24 wall s per simulated s).

## Stage III Part II: garment benchmarks g1–g6

Committed results: [benchmarks/garment.json](benchmarks/garment.json) (schema `fae.physics.garment-benchmarks/1`,
engine 0.3.0). Recorded environment (`environment`): Node v22.23.5, linux-x64, 4 CPUs, Rapier
`@dimforge/rapier3d-deterministic-compat` 0.21.0. The CPU model is not recorded in the Part II files. Each number is
from one run on that machine. **Times:** this run shared the machine with other work (load average 15 on 4 CPUs), so its
wall times say little about the engine; the CPU times below do.

The cases are defined in `src/cli/physics.ts` (`garment-bench`) and measured by `runBenchCase()`
(`src/engines/physics/garment/bench.ts`). Every case runs in validation mode with repeat on (two solves per pose) in a
new empty directory, then a second time to measure the result cache.

| case | what | characters | garments | worn parts | poses | particles (mean) | contacts (mean) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| g1-one-garment | one character, one garment (and shoes) | e2e-01 | 2 | 0 | 7 | 2136 | 169 |
| g2-layers | one character, two garment layers | e2e-02 | 3 | 0 | 7 | 5560 | 466 |
| g3-equipment | one character, one garment, four worn parts | e2e-01-field | 2 | 4 | 7 | 2136 | 191 |
| g4-combined | two layers and a hip box on the outer layer | e2e-02 | 3 | 1 | 7 | 5560 | 486 |
| g5-characters | five characters | all five | 11 | 5 | 35 | 3158 (max 5560) | 315 |
| g6-sequence | 9 frames of a motion stand → walk → reach (large change per frame), blended | e2e-01 | 2 | 0 | 9 | 2136 | 165 |

| case | ms per pose: mean / median / p95 | sweeps (mean / max) | correction rounds (mean / max) | peak RSS | QC failures |
| --- | --- | --- | --- | --- | --- |
| g1-one-garment | 4940 / 4943 / 7052 | 139 / 203 | 2 / 5 | 592 MB | 0 |
| g2-layers | 10314 / 10703 / 12079 | 854 / 1480 | 13.3 / 28 | 657 MB | 0 |
| g3-equipment | 8575 / 8286 / 10858 | 305 / 343 | 7.9 / 9 | 667 MB | 0 |
| g4-combined | 13181 / 14817 / 16095 | 873 / 1480 | 13.6 / 28 | 696 MB | 0 |
| g5-characters | 5311 / 5210 / 8078 | 346 / 1480 | 6.7 / 28 | 708 MB | 0 |
| g6-sequence | 6040 / 6020 / 7751 | 129 / 180 | 1.6 / 3 | 679 MB | 0 |

CPU time per pose of one solve with its measurements and seating, both versions in turn in one process on the same
machine (session measurement, median of three runs over the seven poses, not in a committed file):

| export | engine 0.2.0 | engine 0.3.0 |
| --- | --- | --- |
| e2e-01 (one garment) | 168 ms | 590 ms |
| e2e-01-field (four worn parts) | 923 ms | 1121 ms |
| e2e-02 (two layers) | 516 ms | 1406 ms |
| e2e-03 (one garment) | 189 ms | 686 ms |

The difference is the last step of the fit, which measures the pose again in every round, and the crossing measurement of
G12.

- **What `ms` is.** Wall time per pose in the first run (`cases[].ms`). That run solves every pose twice (for G13),
  measures C5 before and after, seats the parts, runs the QC and writes the result. The fit's own time for one solve
  is `stats.ms` per pose in [benchmarks/garment-regressions.json](benchmarks/garment-regressions.json).
- **p95.** The sorted value at index round(0.95 × (n − 1)) (`stat()` in `bench.ts`). With 7 or 9 poses that is the
  largest value; for g5 (35 poses) it is the 33rd, and the largest is 9044 ms (`ms.max`).
- **Stability.** Every pose of every case converged, settled, was repeatable (G13) and had no non-finite value
  (`cases[].stability`: 7/7, 7/7, 7/7, 7/7, 35/35, 9/9).
- **Cache.** The first run had 0 hits in every case; the second reused every pose (hit rate 1) at 16.9–165 ms per pose
  (`cases[].cache.meanHitMs`; [CACHE_AND_FINGERPRINTS.md](CACHE_AND_FINGERPRINTS.md)).
- **QC failures** are those of the garment QC ([PHYSICAL_QC.md](PHYSICAL_QC.md)), listed in `cases[].qc.failed`: none in
  any case. With engine 0.2.0 there were four different ones: G06 in e2e-02 `sit`, G05 in e2e-03 `reach`, and G10 and G11
  for the hip box of g4 in `sit`. The QC counts also hold experimental statuses, which are not passes.
- **Pose sequence (g6).** The nine poses are the frames of one motion (`GarmentFit.motion`), blended in time. `popM`
  0.00702 m: between consecutive frames a garment particle moved up to 7.02 mm more than its input did (16.11 mm with every
  frame solved alone). This is an experimental metric with no threshold ([adr/ADR-010-garment-fit.md](adr/ADR-010-garment-fit.md)).
- **Not measured separately.** Self-collision has no case of its own: it is part of the fit (gap bounds between sheets
  over two facing body parts, and the last step of the fit in folds). The JSON has a contact count (`contacts`) and no separate collision count.

## Stage III Part II: foot anchoring

Committed results: [benchmarks/feet.json](benchmarks/feet.json) (schema `fae.physics.foot-anchoring/1`, engine
0.3.0, same recorded environment as above; the simulated states are bit for bit those of 0.2.0). Each case is simulated as it is (`original`) and with ground anchors on
the planted feet (`anchored`). Thresholds are Part I's, unchanged (`thresholds`: resting penetration 0.005 m, foot
slide 0.01 m). Full tables and the step case: [FOOT_ANCHORING.md](FOOT_ANCHORING.md).

| case | P02 original → anchored | P10 original → anchored | wall time original / anchored (engine 0.2.0, idle machine) |
| --- | --- | --- | --- |
| e2e-01-standard (4 s ragdoll) | fail 5.16 mm → pass 0.16 mm | pass 8.7 mm → pass 1 mm | 575 / 419 ms |
| e2e-01-standard-field | fail 5.16 mm → pass 0.16 mm | pass 8.7 mm → pass 1 mm | 379 / 400 ms |
| e2e-02-tall-heavy | fail 5.16 mm → pass 0.12 mm | pass 7.6 mm → pass 0.9 mm | 370 / 419 ms |
| e2e-03-senior-petite | pass 4.52 mm → pass 0.19 mm | fail 12.5 mm → pass 1.1 mm | 407 / 392 ms |
| loaded feet, 0.9 kg under 32 kg (2 s) | pass 2.23 mm → pass 0.04 mm | fail 10.9 mm → pass 0.5 mm | 20 / 20 ms |
| loaded feet, 8 kg under 32 kg (2 s) | pass 0 mm → pass 0 mm | pass 0.1 mm → pass 0.1 mm | 20 / 21 ms |
| foot-step (2.6 s) | pass 0.07 mm → pass 0.07 mm | fail 300 mm → fail 300 mm | 29 / 36 ms |
| foot-step-never-released | pass 0.07 mm → fail 49.02 mm | fail 300 mm → fail 10.6 mm | 24 / 45 ms |

- With anchors no P check fails on any of the four generated bodies (`runs[anchored].failed` is empty).
- Wall time is about the same with and without anchors: 392–419 ms anchored against 370–575 ms unanchored for the
  four bodies. The times now in the file were taken beside other work and are several times longer.
- P10 reads the step's whole stride as 300 mm of sliding in both runs; F01–F03 judge the step stance by stance and pass
  for the released step ([PHYSICAL_QC.md](PHYSICAL_QC.md)). The never-released step fails P02, P04, P10 and F01–F03.

## Re-running the Part II benchmarks

```bash
# once per character: export the dressed character in its reference poses (needs Blender; read-only on the character)
npm run physics -- dressed <appearance dir> output/_physics/dressed/<id>.json

# garment benchmarks g1–g6; the directory must hold e2e-01, e2e-01-field, e2e-01-helmet, e2e-02 and e2e-03 (.json)
npm run physics -- garment-bench output/_physics/dressed --write docs/physics/benchmarks/garment.json

# garment regressions: five characters, seven poses, solved twice per pose, no cache
npm run physics -- garment output/_physics/dressed/e2e-01.json output/_physics/dressed/e2e-01-field.json \
  output/_physics/dressed/e2e-01-helmet.json output/_physics/dressed/e2e-02.json output/_physics/dressed/e2e-03.json \
  --mode validation --repeat --no-cache --write docs/physics/benchmarks/garment-regressions.json

# foot anchoring on generated bodies, then the loaded-feet and step cases
npm run physics -- feet <body dir>… --write docs/physics/benchmarks/feet.json
```

- The commands and flags are those of `src/cli/physics.ts`; `npm run physics` runs it with `tsx` (`package.json`).
- `garment` runs nothing without `--mode` or `FAE_GARMENT_PHYSICS` ([FEATURE_FLAGS.md](FEATURE_FLAGS.md)).
  `garment-bench` always uses validation mode.
- The regression file lists the characters in the order given; `tests/physics-garment-regressions.test.ts` expects
  e2e-01, e2e-01-field, e2e-01-helmet, e2e-02, e2e-03.
- `garment` and `feet` exit with code 1 when a run still fails (a garment QC fail; an anchored generated body failing
  P02 or P10). A `garment` re-run that reproduces the committed regressions (no failing pose) exits 0.
- The dressed exports and the generated bodies live under `output/`, which does not survive the container. Without
  them the re-run tests in `tests/physics-garment-regressions.test.ts` are SKIPPED (as in CI), which is not a pass.
- What each file holds and which test reads it: [benchmarks/README.md](benchmarks/README.md).
