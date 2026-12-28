# Physics benchmark data

Committed measurement records of the physics engine. Each file is compact JSON written by a `--write` option of
`npm run physics` (`src/cli/physics.ts`), except jolt-vs-rapier.json, which the solver-comparison harness
`scripts/physics-audit/jolt-vs-rapier.ts` writes: no per-sample data, no geometry beyond what a test needs. They are
records, not a cache: the cache lives under `output/_physics/`, which is never committed and does not survive the
container ([CACHE_AND_FINGERPRINTS.md](../CACHE_AND_FINGERPRINTS.md)).

Every file has an `environment` block: Node version, platform, CPU count and solver package and version. In all six
files it reads Node v22.23.5, linux-x64, 4 CPUs; the five single-solver files name
`@dimforge/rapier3d-deterministic-compat` 0.21.0. jolt-vs-rapier.json names both packages (Rapier 0.21.0,
`jolt-physics` 1.1.2) under `integration.packages`, and records the load average and the commit it measured. The
three Part II files also record the engine version (`engine`: 0.3.0). results.json, garment.json,
garment-regressions.json and feet.json were measured again for it, beside other work on the same machine: their times
are not comparable with those of an idle machine.

| file | schema | part | what it holds | written by | read by a test |
| --- | --- | --- | --- | --- | --- |
| [results.json](results.json) | `fae.physics.benchmarks/1` | I | the 15 scenarios a1–f2 (groups A, B, C, E, F): analytic checks, P01–P15, ms per step | `npm run physics -- bench --write docs/physics/benchmarks/results.json` | no; the fast scenarios are re-simulated in `tests/physics-sim.test.ts` |
| [character.json](character.json) | `fae.physics.character-runs/1` | I | proxies, balance, passive and pose-holding ragdolls of four generated bodies | `npm run physics -- character <body dir>… --write docs/physics/benchmarks/character.json` | no |
| [garment-regressions.json](garment-regressions.json) | `fae.physics.garment-regressions/1` | II | five dressed characters × seven poses: fingerprints, state hashes, fit statistics, C5 checks and contact before and after, seating, garment QC (one line per pose) | `npm run physics -- garment <dressed.json>… --mode validation --repeat --no-cache --write docs/physics/benchmarks/garment-regressions.json` | yes: `tests/physics-garment-regressions.test.ts` |
| [garment.json](garment.json) | `fae.physics.garment-benchmarks/1` | II | the nine garment benchmark cases g1–g9: time, particles, contacts, sweeps, rounds, memory, cache, stability, QC; `stepM`, `popM` and `back` for the motions g6–g9 | `npm run physics -- garment-bench <dir> --write docs/physics/benchmarks/garment.json` | yes: `tests/physics-garment-regressions.test.ts` |
| [feet.json](feet.json) | `fae.physics.foot-anchoring/1` | II | four generated bodies, original and anchored (P02, P10, per-foot report, wall time); loaded-feet and step cases with F01–F03; a 1.2 m walk of the motion engine on three of the bodies with F01–F03 and the drift of a belt part | `npm run physics -- feet <body dir>… --write docs/physics/benchmarks/feet.json` | yes: `tests/physics-garment-regressions.test.ts` |
| [jolt-vs-rapier.json](jolt-vs-rapier.json) | `fae.physics.solver-comparison/1` | Stage III Part VI (global stage 4) | Jolt against Rapier on the same FAE world specs (nine scenario groups S1–S9): accuracy against analytic answers, stability, ms per step (median and minimum of 5), memory, determinism, snapshot recovery, integration size; results in [JOLT_ADAPTER.md](../JOLT_ADAPTER.md#controlled-benchmarks-jolt-against-rapier-section-63) | `npx tsx scripts/physics-audit/jolt-vs-rapier.ts --write docs/physics/benchmarks/jolt-vs-rapier.json` | no |

Commands and how to re-run them: [BENCHMARKS.md](../BENCHMARKS.md). Run modes of the `garment` command:
[FEATURE_FLAGS.md](../FEATURE_FLAGS.md).

## What the tests assert

**garment-regressions.json** (`tests/physics-garment-regressions.test.ts`, describe "committed garment regressions
(five generated characters, seven poses)"):

- the schema; `engine` equals the current manifest version; the thresholds are `clothPenetrationM` 0.002 and
  `c5Fraction` 0.02; every C5 check has the limit 0.02; the characters are e2e-01, e2e-01-field, e2e-01-helmet,
  e2e-02 and e2e-03 in this order, each with the poses bind, stand, walk, sit, reach, overhead, present;
- every pose converged and solved twice to the same state (G13);
- failing C5 gate checks: 27 as handed over, none after the fit;
- no check that passed as handed over fails after the fit;
- the collar cases (e2e-03 `reach`, 2.81 % → 0.56 % against 2 %; e2e-02, no neck vertex counted in any pose);
- e2e-02 inner layer through outer: over the limit in stand, sit and present as handed over, in no pose after (`sit`
  6.92 % → 0.71 %);
- e2e-03 `stand` (hip and sleeve pokes): failing as handed over, passing after;
- wrist device in `present` (e2e-01-field): 1 vertex 3.15 mm in the suit as handed over, clear after; belt radio
  clear in all seven poses and never lifted;
- no check is higher after the fit than as handed over;
- no open skin (visible, not covered at all three corners) crosses a garment in any pose: 1363 pairs as handed over, 0
  after (G12); where G08 is experimental, only the skin behind an opening rose;
- skin that is covered at all three corners, which no check judges: 946 pairs as handed over, 457 after.

**garment.json** (same file, describe "committed garment benchmarks (docs/physics/benchmarks/garment.json)"):

- `engine` equals the current manifest version; every pose of every case converged, settled, was repeatable and passes
  every check;
- the motions g6 to g9: no check fails in any frame, the pop of g6 is at most half of the 16.11 mm of Part II, and the
  largest step (`stepM`) of each stays under 8 mm and the count of particles that go there and back (`back`) under 24
  (guards of the record, not limits of a check).

**feet.json** (same file, describe "committed foot anchoring results (four generated bodies)"):

- the schema; `engine` equals the current manifest version; the thresholds equal `QC_THRESHOLDS.restingPenetration`
  and `QC_THRESHOLDS.footSlide`;
- P02 failed on e2e-01-standard, e2e-01-standard-field and e2e-02-tall-heavy and P10 on e2e-03-senior-petite as
  handed over; anchored, each body has 4 anchors and no failed P check.

**Re-runs on the real exports.** Three describes in the same test file solve e2e-01-field, e2e-03 and e2e-02 again and
compare with the committed state hashes and values, and hold two characters in a pose with noise. They need
`output/_physics/dressed/*.json` (Blender and the generated characters) and are SKIPPED when it is absent, as in CI. A
skipped test is not a pass.

**Fixtures.** `tests/physics-feet.test.ts` re-simulates the ragdolls of e2e-01-standard and e2e-03-senior-petite from
`tests/fixtures/physics/ragdoll-hold-e2e-01-standard.json` and
`tests/fixtures/physics/ragdoll-hold-e2e-03-senior-petite.json` (written by `npm run physics -- feet <body dir>
--dump-world <dir>`). They need no Blender, so these tests are not skipped when the dressed exports are absent.

`runBenchCase()`, which measures the cases of garment.json, is tested on synthetic data
(`tests/physics-garment-pipeline.test.ts`, describe "benchmark harness": "measures time, contacts, sweeps, memory, the
cache and repeatability of a case" and "a pose sequence reports how far the result jumps beyond its input between
frames").

**jolt-vs-rapier.json** is not read by a test. The Jolt adapter's own checks are in `tests/physics-jolt.test.ts`.

**results.json and character.json** are not read by a test. `tests/physics-sim.test.ts` re-simulates the fast
scenarios a1–a6, b1, b2, c1 and c3 and checks their analytic criteria and QC.

## When an engine version changes

The tests compare `engine` in garment-regressions.json and feet.json with `manifest.version`. A new engine version
therefore needs a new measurement of both files (with the dressed exports and the generated bodies), not an edit of
the version string.
