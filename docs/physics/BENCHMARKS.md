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

## Stage III Part II: garment benchmarks g1–g9

Committed results: [benchmarks/garment.json](benchmarks/garment.json) (schema `fae.physics.garment-benchmarks/1`, engine
0.3.0). Recorded environment (`environment`): Node v22.23.5, linux-x64, 4 CPUs, Rapier
`@dimforge/rapier3d-deterministic-compat` 0.21.0. The CPU model is not recorded in the Part II files. Each number is
from one run on that machine. **Times:** this run shared the machine with other work (load average 14 to 20 on 4 CPUs)
and had the lowest priority, so its wall times say nothing about the engine; the CPU times below do. The nine cases were
run one after the other in one process of the CLI, so a peak RSS holds the TypeScript loader and what the cases before
it left.

The cases are defined in `src/cli/physics.ts` (`garment-bench`) and measured by `runBenchCase()`
(`src/engines/physics/garment/bench.ts`). Every case runs in validation mode with repeat on (two solves per pose) in a
new empty directory, then a second time to measure the result cache. The file was measured again after the last change
of the fit (what a frame of a motion corrects); results.json was not, because nothing it measures changed. feet.json
was measured again with the walks of motion engine 0.4.0: every simulated state is the same.

| case | what | characters | garments | worn parts | poses | particles (mean) | contacts (mean) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| g1-one-garment | one character, one garment (and shoes) | e2e-01 | 2 | 0 | 7 | 2136 | 173 |
| g2-layers | one character, two garment layers | e2e-02 | 3 | 0 | 7 | 5560 | 488 |
| g3-equipment | one character, one garment, four worn parts | e2e-01-field | 2 | 4 | 7 | 2136 | 187 |
| g4-combined | two layers and a hip box on the outer layer | e2e-02 | 3 | 1 | 7 | 5560 | 507 |
| g5-characters | five characters | all five | 11 | 5 | 35 | 3158 (max 5560) | 321 |
| g6-sequence | 9 frames of a motion stand → walk → reach (large change per frame) | e2e-01 | 2 | 0 | 9 | 2136 | 169 |
| g7-sequence-loose | 17 frames of a motion stand → walk → reach, loose garment | e2e-03 | 2 | 0 | 17 | 2197 | 606 |
| g8-sequence-layers | 9 frames of a motion stand → sit, two layers | e2e-02 | 3 | 0 | 9 | 5560 | 549 |
| g9-sequence-second | the same motion in one second at 24 frames per second, 25 frames | e2e-02 | 3 | 0 | 25 | 5560 | 543 |

| case | ms per pose: mean / median / p95 | sweeps (mean / max) | correction rounds (mean / max) | peak RSS | QC failures |
| --- | --- | --- | --- | --- | --- |
| g1-one-garment | 1703 / 1646 / 2381 | 154 / 217 | 2.6 / 6 | 433 MB | 0 |
| g2-layers | 4658 / 4764 / 5708 | 842 / 981 | 14.4 / 24 | 459 MB | 0 |
| g3-equipment | 2114 / 1976 / 2516 | 154 / 217 | 2.6 / 6 | 465 MB | 0 |
| g4-combined | 4642 / 5200 / 5798 | 849 / 990 | 14.4 / 24 | 485 MB | 0 |
| g5-characters | 2830 / 2596 / 5475 | 324 / 981 | 6.2 / 24 | 504 MB | 0 |
| g6-sequence | 2155 / 2024 / 3484 | 149 / 170 | 2.1 / 3 | 496 MB | 0 |
| g7-sequence-loose | 4394 / 3823 / 11584 | 261 / 322 | 7.9 / 20 | 535 MB | 0 |
| g8-sequence-layers | 6116 / 5705 / 14462 | 952 / 1055 | 18.3 / 21 | 527 MB | 0 |
| g9-sequence-second | 6394 / 6288 / 8067 | 967 / 1162 | 19.2 / 33 | 553 MB | 0 |

CPU time per pose of one solve with its measurements and seating, both versions in turn in one process on the same
machine (session measurement, median of three runs over the seven poses, not in a committed file):

| export | engine 0.2.0 | engine 0.3.0 |
| --- | --- | --- |
| e2e-01 (one garment) | 102 ms | 386 ms |
| e2e-01-field (four worn parts) | 538 ms | 704 ms |
| e2e-02 (two layers) | 339 ms | 1284 ms |
| e2e-03 (one garment) | 107 ms | 724 ms |

The difference is the last step of the fit, which measures the pose again in every round, and the crossing measurement
of G12. The machine did other work beside these runs too: read the ratios (1.3 to 6.8 times), not the milliseconds. A
frame of a motion costs one such solve and its own placing. While it still corrected every defect it counted: g6 528 ms
a frame against 417 ms for each frame alone; g7 1302 ms a frame against 738 ms for each frame alone; g8 1868 ms a frame
against 1364 ms for each frame alone; g9 1838 ms a frame against 1299 ms for each frame alone. Now it stops at the first
state in which no check fails and costs less: 1661 → 1168 ms a frame in g7, 3127 → 1809 ms in g8 and 2840 → 1736 ms in
g9, one run of each version on the busy machine.

- **What `ms` is.** Wall time per pose in the first run (`cases[].ms`). That run solves every pose twice (for G13),
  measures C5 before and after, seats the parts, runs the QC and writes the result. The fit's own time for one solve
  is `stats.ms` per pose in [benchmarks/garment-regressions.json](benchmarks/garment-regressions.json).
- **p95.** The sorted value at index round(0.95 × (n − 1)) (`stat()` in `bench.ts`). With 7 or 9 poses that is the
  largest value; with 17 it is the 16th, with 25 the 24th and for g5 (35 poses) the 33rd. The largest is in `ms.max`
  (17525 ms, a frame of g9 beside other work).
- **Stability.** Every pose of every case converged, settled, was repeatable (G13) and had no non-finite value
  (`cases[].stability`: 7/7, 7/7, 7/7, 7/7, 35/35, 9/9, 17/17, 9/9, 25/25).
- **Cache.** The first run had 0 hits in every case; the second reused every pose (hit rate 1) at 3–11.1 ms per pose
  (`cases[].cache.meanHitMs`; [CACHE_AND_FINGERPRINTS.md](CACHE_AND_FINGERPRINTS.md)).
- **QC failures** are those of the garment QC ([PHYSICAL_QC.md](PHYSICAL_QC.md)), listed in `cases[].qc.failed`: none in
  any case. With engine 0.2.0 there were four different ones: G06 in e2e-02 `sit`, G05 in e2e-03 `reach`, and G10 and
  G11 for the hip box of g4 in `sit`. The QC counts also hold experimental statuses, which are not passes.
- **Motions (g6–g9).** The poses are the frames of one motion (`GarmentFit.motion`), each placed from the frame before
  it. Three numbers say how the cloth moves between two consecutive frames, all experimental, with no threshold
  ([adr/ADR-010-garment-fit.md](adr/ADR-010-garment-fit.md)): `stepM` is the largest change of the way from the skinned
  position of a particle to its fitted one, in any direction; `popM`, the only one until now, is the largest move of a
  particle less that of its skinned position, a difference of two lengths; `back` is how often a particle goes there and
  back, two such steps in a row against each other and both over 2 mm. A step against or across the motion of the
  skin is not all in `popM`: before the last change g8 had 7.79 mm there and a step of 21.54 mm. No check fails in any
  frame of the four. With engine 0.2.0 open skin crossed the cloth in every frame of g6 to g9, and C5 checks failed 6
  times in g7, 2 in g8 and 3 in g9.

| motion, largest step (`popM`) in mm | frames | each frame alone | on its own, 4 variants | from the frame before, unlimited raise, 4 variants | now | now, 4 variants | there and back over 2 mm, before and now |
| --- | --- | --- | --- | --- | --- | --- | --- |
| g6: e2e-01 `stand` → `walk` → `reach` | 9 | 14.76 (13.08) | 3.57 (3.57) | 3.57 (3.57) | 3.45 (3.36) | 3.45 (3.37) | 0, 0 |
| g7: e2e-03 `stand` → `walk` → `reach` | 17 | 22.79 (22.68) | 10.93–10.98 (9.86) | 17.12–17.19 (11.75) | 7.10 (5.29) | 7.10 (5.31) | 24, 21 |
| g8: e2e-02 `stand` → `sit` | 9 | 58.62 (54.11) | 22.35–25.37 (19.92) | 21.54–22.05 (7.81) | 6.38 (3.90) | 6.35–6.38 (4.30) | 40, 8 |
| g9: e2e-02 `stand` → `sit`, one second at 24 frames per second | 25 | 54.71 (49.91) | 22.37–30.27 (28.50) | 13.74–14.47 (8.57) | 6.78 (3.87) | 6.76–6.78 (3.87) | 110, 9 |
| e2e-02 `sit` → `walk`, eased | 25 | | | 29.38 (24.30) | 5.25 (3.88) | | 11 |
| e2e-01-helmet `reach` → `present` → `walk` | 21 | | | 16.50 (14.26) | 4.08 (3.72) | | 0 |
| e2e-02 `sit` → `walk`, eased | 13 | | | 10.86 (10.82) | 7.69 (3.93) | | 9 |
| e2e-03 `sit` → `overhead`, eased | 17 | | | 8.00 (7.62) | 6.02 (5.37) | | 11 |
| e2e-02 `overhead` → `present`, eased | 13 | | | 13.71 (12.94) | 7.42 (5.91) | | 9 |
| e2e-02 `reach` → `sit`, eased | 13 | | | | 5.17 (4.13) | | 137, 31 |
| the same | 25 | | | | 4.51 (4.00) | | 174, 22 |

  With engine 0.2.0 `popM` was 16.11, 35.25, 51.15 and 49.79 mm in g6 to g9. The column "now" of g6 to g9 is in the
  committed file; the rest is a session measurement on the same exports. *On its own* and *unlimited raise* are earlier
  solves of engine 0.3.0: the first corrected each blended frame on its own, the second placed it from the frame before
  but raised without a limit what lay too low. *Variants*: the same motion as it is, with the last bit of every
  coordinate changed, and with noise of 1e-9 m and of 1e-5 m. One value is one draw of such a set.

  **There and back.** Until a review counted it, no number here told cloth that slides from cloth that flickers. In
  frames of a motion the last step corrected every defect it counted, also those the checks allow, and kept the best of
  its rounds: another round from frame to frame, and single particles went up to 4 mm there and back. It now corrects
  only what a failing check needs, so the share that C5 counts stays where the blend has it (below), and a place where a
  check fails moves only the cloth within 50 mm of it. What is left are frames in which a check does need it: over the
  finger in the hem of g7, and between the two layers.

  On e2e-02 the two layers have to let go of each other at the bent hip, two solutions about 50 mm apart. `capM` spreads
  that way over frames, it does not shorten it: a slide of 4 mm a frame can still be seen. More than that has three
  causes. The step is measured in the room, and where a limb turns, cloth that stands off its skin is carried round with
  it. A particle that is deeper in the skin than G03 allows comes out in the same frame, and it alone. And where a check
  still fails, the cloth near it takes the first of 5, 6, 7, 8 and 12 mm with which none does: one frame of g7 takes 7
  mm, for 18 of its 2197 particles, and none of g6, g8 and g9 more than 4 mm.

  Twelve more blends of two reference poses, 9 to 25 frames, on e2e-01-field, e2e-02 and e2e-03: steps of at most
  7.19 mm (e2e-02 `overhead` → `present` in 13 frames), and no check fails. Until the last change three frames failed, all of
  `overhead` → `present` in even steps, where the arm is a fifth of its length: one of 13 frames and two of 25
  ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)).

  **Where an arm goes through the cloth beside it.** A review found blends in which one particle of an armpit changed
  its place by 13 to 26 mm in a frame, with no failing check: the fit had framed it on the nearest of its own skin, the
  trunk in one frame and the arm in the next. A particle now keeps the limb it stands over
  ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)). Largest step in mm, as a motion:

  | motion | frames | nearest skin | now |
  | --- | --- | --- | --- |
  | e2e-03 `sit` → `reach`, eased | 13 | 26.35 | 5.65 (3.74) |
  | the same | 25 | 22.03 | 4.27 (3.94) |
  | e2e-03, a circle between `stand`, `reach` and `present` | 21 | 18.78 | 6.97 |
  | e2e-02 `present` → `sit`, even steps | 11 | | 5.01 (3.93) |
  | e2e-02, a circle between `sit`, `overhead` and `walk`, on a figure that travels and turns | 21 | | 4.64 |
  | e2e-03 `reach` → `walk`, even steps | 13 | | 4.73 (4.03) |
  | e2e-03 `overhead` → `walk`, eased | 13 | | 5.12 (4.82) |
  | e2e-02 `walk` → 0.7 `sit` + 0.3 `present` → `stand`, eased | 17 | | 8.80 (5.28) |
  | e2e-01 0.8 `sit` + 0.2 `reach` → 0.8 `sit` + 0.2 `present` → 0.6 `sit` + 0.4 `walk`, eased | 25 | | 18.38 (16.99) |

  No check fails in any of them; an empty cell was not measured. In the last two one particle lies in the body, in the
  crease of a hip that the mix of vertices crumples: how far it has to come out changes from one frame to the next, and
  it goes there at once. That of e2e-01 is the largest step known
  ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)). Until the last change `reach` → `walk` had a step of 12.41
  mm, `overhead` → `walk` 12.42 mm and `walk` → 0.7 `sit` + 0.3 `present` 10.98 mm.

  **With the joints turned.** All these motions mix the vertices of two poses in a straight line, which shortens an arm
  on its way ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)). The same poses joined by turning every joint, as
  a motion does, there and back (session measurement, no check fails):

  | motion | frames | largest step |
  | --- | --- | --- |
  | e2e-02 `stand` → `overhead`, even steps | 13 / 25 | 5.82 / 4.64 mm |
  | e2e-02 `stand` → `reach`, even steps | 25 | 4.18 mm |
  | e2e-02 `overhead` → `reach`, even steps | 25 | 3.94 mm |
  | e2e-03 `reach` → `walk`, even steps | 13 | 4.86 mm |
  | e2e-03 `stand` → `sit`, even steps | 13 / 25 | 4.08 / 4.12 mm |
  | e2e-03 `sit` → `stand`, even steps / eased / eased | 13 / 13 / 25 | 4.16 / 6.10 / 4.68 mm |
  | e2e-03 `sit` → `reach`, eased | 13 | 12.04 mm |
  | e2e-03 `reach` → `sit`, even steps | 13 / 25 | 5.06 / 5.06 mm |
  | e2e-03 `reach` → `sit`, eased | 13 / 17 / 25 | 12.06 / 6.09 / 6.01 mm |
  | e2e-03 `sit` → `overhead`, even steps | 13 | 12.21 mm |
  | e2e-03 `overhead` → `sit`, even steps | 11 / 13 | 7.08 / 5.06 mm |
  | e2e-03 `overhead` → `sit`, eased | 13 / 25 | 12.06 / 6.01 mm |

  `reach` → `walk` and `sit` → `reach` had the same largest step with the nearest skin: the arm does not come through
  the cloth of the trunk there. The steps of 12 mm are one frame each, in which the left hand leaves the thigh or comes
  to rest on it: its fingers are in the loose garment, a check fails with every smaller limit, and the cloth near them
  takes 12 mm. On the way back seven of these motions failed G12 in one frame before the solutions of the poses beside
  it were tried ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)).

  **No check fails, without a margin.** The share of the inner layer of e2e-02 through the outer one comes close to the
  limit of 2 % in frames of g8 and g9 (a share on e2e-01-helmet comes to 1.99 % in `reach` → `present` → `walk`): a
  frame that fails is corrected up to the first state that passes, not beyond it. And there it depends on the order in
  which the faces of the outer suit are listed (how C5 is measured:
  [BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)). As listed it is at most 1.95 % in g8 and 1.89 % in g9. In
  twelve orders of the same faces it lay between 1.71 and 2.54 % in the last frame of g8 and between 1.54 and 2.25 % in
  the last of g9 (session measurement, before the last step left alone what the checks allow). So "no check fails" says
  for these two motions that they pass the measurement as it is defined, not that they are clear of the limit.

| held pose, 13 frames | noise | on its own | now |
| --- | --- | --- | --- |
| e2e-02, three quarters from `stand` to `sit` | last bit / 1e-9 m / 1e-5 m | 7.77 / 6.75 / 7.39 mm | 0 / 0 / 0.10 mm |
| e2e-02 `sit` | last bit / 1e-9 m / 1e-5 m | 2.44 / 8.32 / 9.70 mm | 0 / 0 / 0.31 mm |
| e2e-03 `sit` | last bit / 1e-9 m / 1e-5 m | 0.52 / 0.50 / 1.81 mm | 0 / 0 / 0.49 mm |
| e2e-02 `present` | last bit / 1e-9 m / 1e-5 m | 14.81 / 15.08 / 17.29 mm | 0 / 0 / 0.05 mm |

| held pose, 13 frames, on a figure that moves on | motion measured in the room | from the particle itself |
| --- | --- | --- |
| e2e-02 `sit`, 58 mm a frame | 3.62 mm | 0 mm |
| e2e-02 `sit`, turned by 3.75° a frame | 4.96 mm | 0 mm |
| e2e-03 `sit`, 58 mm a frame | 1.41 mm | 0 mm |

  Largest step of a garment particle from one frame to the next, seen from the figure (session measurement). No check
  fails in any of these frames. `tests/physics-garment-regressions.test.ts` runs the first row of the upper table again,
  and the third with 1e-5 m of noise on a figure that is carried on.

| walk of the motion engine, 61 frames (e2e-02) | particle steps over 4.5 / 8 / 12 / 20 mm | frames with one over 8 mm | largest step | CPU per frame |
| --- | --- | --- | --- | --- |
| from the frame before, unlimited raise | 1843 / 236 / 25 / 9 | 23 | 38.66 mm | 2.3 s |
| from the frame before, nearest skin in the armpits | 181 / 28 / 14 / 6 | 14 | 38.65 mm | 3.0 s |
| every counted defect corrected | 170 / 17 / 2 / 1 | 5 | 20.44 mm | 1.7 s |
| now | 77 / 9 / 3 / 2 | 5 | 22.69 mm | 1.1 s |

  The first 61 frames of the cup track of the motion engine, in which the figure walks (session measurement; 5560
  particles, 60 steps each; the CPU times of the first two rows are from an earlier session). No export of Blender is
  needed for it: the export of e2e-02 was posed with its own weights by dual quaternions, which gives the exported poses
  back to 0.009 mm on the body and to at most 3.03 mm on the outer suit. Skin moves by up to 167 mm a frame here. No
  check fails in any frame of the four. What stays are single particles of the crotch: the thighs that pass each other
  take them into the body, and they have to come out in that frame; one and the same particle takes the largest step in
  the last two rows. Particles went there and back by more than 2 mm 449 times in the third row, 226 times now. 205 of
  the 226 fall in the 35 frames in which a C5 share is 1.2 % or more, 5 in the 23 frames in which it is under 1.1 %.

| whole cup track, now | frames | largest step | there and back over 2 mm (largest) | largest share of a C5 check, limit 2 % |
| --- | --- | --- | --- | --- |
| e2e-01 | 446 | 4.30 mm | 10 (3.83 mm) | 0 % |
| e2e-02 | 466 | 22.69 mm in the walk, 4.46 mm after it | 250 (13.31 mm) | 1.95 % |
| e2e-03 | 434 | 4.55 mm | 3 (4.01 mm) | 1.69 % |

  Session measurement, posed the same way; e2e-02 in three runs that overlap by ten frames. No check fails in any frame.
  The first run of e2e-02 failed G02 in frames 253 to 259: one height fit, that of frame 256, was a round from settled
  when its 48 rounds ran out ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)).
  The tracks are those of the motion engine up to 0.3.0; engine 0.4.0 walks differently, and the clothes are not
  measured on its tracks yet.
- **Not measured separately.** Self-collision has no case of its own: it is part of the fit (gap bounds between sheets
  over two facing body parts, and the last step of the fit in folds). The JSON has a contact count (`contacts`) and no
  separate collision count.

## Stage III Part II: foot anchoring

Committed results: [benchmarks/feet.json](benchmarks/feet.json) (schema `fae.physics.foot-anchoring/1`, engine 0.3.0,
same recorded environment as above; the simulated states are bit for bit those of 0.2.0). Each case is simulated as it
is (`original`) and with ground anchors on the planted feet (`anchored`). Thresholds are Part I's, unchanged
(`thresholds`: resting penetration 0.005 m, foot slide 0.01 m). Full tables and the step case:
[FOOT_ANCHORING.md](FOOT_ANCHORING.md).

| case | P02 original → anchored | P10 original → anchored | wall time original / anchored (engine 0.2.0, idle machine) |
| --- | --- | --- | --- |
| e2e-01-standard (4 s ragdoll) | fail 5.16 mm → pass 0.16 mm | pass 8.7 mm → pass 1 mm | 575 / 419 ms |
| e2e-01-standard-field | fail 5.16 mm → pass 0.16 mm | pass 8.7 mm → pass 1 mm | 379 / 400 ms |
| e2e-02-tall-heavy | fail 5.16 mm → pass 0.12 mm | pass 7.6 mm → pass 0.9 mm | 370 / 419 ms |
| e2e-03-senior-petite | pass 4.52 mm → pass 0.19 mm | fail 12.5 mm → pass 1.1 mm | 407 / 392 ms |
| e2e-01-standard-walk (1.2 m, 3 steps) | pass 0.07 mm → pass 0.02 mm | fail 1200 mm → fail 1200 mm | 1127 / 837 ms (beside other work) |
| e2e-02-tall-heavy-walk (1.2 m, 3 steps) | pass 0.09 mm → pass 0.11 mm | fail 1200 mm → fail 1200 mm | 1005 / 956 ms (beside other work) |
| e2e-03-senior-petite-walk (1.2 m, 4 steps) | pass 0.02 mm → pass 0.02 mm | fail 1200 mm → fail 1200 mm | 856 / 1306 ms (beside other work) |
| loaded feet, 0.9 kg under 32 kg (2 s) | pass 2.23 mm → pass 0.04 mm | fail 10.9 mm → pass 0.5 mm | 20 / 20 ms |
| loaded feet, 8 kg under 32 kg (2 s) | pass 0 mm → pass 0 mm | pass 0.1 mm → pass 0.1 mm | 20 / 21 ms |
| foot-step (2.6 s) | pass 0.07 mm → pass 0.07 mm | fail 300 mm → fail 300 mm | 29 / 36 ms |
| foot-step-never-released | pass 0.07 mm → fail 49.02 mm | fail 300 mm → fail 10.6 mm | 24 / 45 ms |

- With anchors no P check fails on any of the four generated bodies (`runs[anchored].failed` is empty).
- Wall time is about the same with and without anchors: 392–419 ms anchored against 370–575 ms unanchored for the
  four bodies. The times now in the file were taken beside other work and are several times longer.
- P10 reads the step's whole stride as 300 mm of sliding in both runs; F01–F03 judge the step stance by stance and pass
  for the released step ([PHYSICAL_QC.md](PHYSICAL_QC.md)). The never-released step fails P02, P04, P10 and F01–F03.
- P10 reads the walks' stride the same way (1200 mm); F01–F03 pass for all three in both runs. The walks were timed while
  other jobs shared the CPU; the times of the other rows are of an idle machine.

## Re-running the Part II benchmarks

```bash
# once per character: export the dressed character in its reference poses (needs Blender; read-only on the character)
npm run physics -- dressed <appearance dir> output/_physics/dressed/<id>.json

# garment benchmarks g1–g9; the directory must hold e2e-01, e2e-01-field, e2e-01-helmet, e2e-02 and e2e-03 (.json)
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
