# Physics technology audit (Stage III Parts I, II and VI)

Stage III Parts I–II are work inside global stage 4.

Part I made this audit. Part II added no dependency and kept its verdicts; what Part II used and tried is in
[Part II: technology used and tried](#part-ii-technology-used-and-tried). Part VI re-evaluated Jolt and adopted it as
an optional second solver: [Part VI re-evaluation (Jolt Physics)](#part-vi-re-evaluation-jolt-physics), at the end.
The Part I and Part II sections are kept as they were written.

Every number in the Part I sections comes from a real install and a run in this repository's cloud container:
4 vCPU Intel Xeon at 2.30 GHz, 15 GB RAM, no GPU, Node v22.23.5, Python 3.13. Raw results:

- [audit/js-engines.json](audit/js-engines.json)
- [audit/python-engines.json](audit/python-engines.json)
- [audit/rapier-extended.json](audit/rapier-extended.json)
- [audit/blender-cloth.json](audit/blender-cloth.json)

The scripts are in `scripts/physics-audit/`:

- `scenes.mjs` — the shared scene definitions;
- `run-js.mjs` and `run-rapier-ext.mjs` — the Node engines;
- `run_py.py` — PyBullet and MuJoCo;
- `blender_cloth.py` — Blender cloth.

Packages were installed into a scratch directory, never into the repository, and loaded from there. Only the
adopted solver is a dependency of the repository ([../DEPENDENCIES.md](../DEPENDENCIES.md)).

## Method

The same scenes run in every engine, at the same step (1/240 s), in SI units, with Y up (Z up for PyBullet and
MuJoCo, mapped):

| scene | what it measures | reference |
| --- | --- | --- |
| freefall | sphere, 1 s fall from 10 m (g = 9.81) | analytic h = g t²/2 and the semi-implicit Euler result |
| incline | 0.2 m cube on a 30° plane, μ = 0.3, 1 s | s = g(sin θ − μ cos θ) t²/2 |
| bounce | sphere, e = 0.5, from 1 m | apex e² h |
| stack | 10 cubes of 0.2 m, 5 s | top drop and drift (stands if both < 1 cm) |
| pendulum | 1 m spherical joint, 10°, 10 s | large-amplitude series period 2π√(L/g)(1 + θ²/16 + 11θ⁴/3072) |
| ccd | sphere r = 5 cm at 100 and 1000 m/s against a 5 mm wall | tunnelled or not, discrete and with CCD |
| determinism | 60 cubes (seeded), 600 steps, twice, and snapshot → restore at step 300 | state hash, bit for bit |
| pile | 1000 cubes of 0.1 m into a 2 × 2 m box, 480 steps | ms per step, escaped bodies |

Extra scenes ran in the candidates that have the features:

- cloth hang and drape;
- FEM hanging bar against the analytic stretch;
- jointed chain in reduced vs maximal coordinates;
- cloth snapshot.

## Results

Errors are relative unless a unit is shown. Pile time is per 1/240 s step with 1000 boxes.

| engine | version | licence | freefall (m) | incline | bounce | stack | pendulum | CCD at 1000 m/s | repeat / restore | pile ms/step |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Rapier (deterministic-compat) | 0.21.0 | Apache-2.0 | −0.0051 | +1.2 % | −4.7 % | 21.6 mm drop (30 Hz contacts); 2.2 mm at 120 Hz | −1.0e-6 | no tunnelling, even discrete | exact / exact | 10.9 |
| Jolt (jolt-physics, WASM) | 1.1.2 | MIT | −0.0204 | +0.5 % | +5.7 % | 0.84 mm drop | −1.1e-5 | discrete tunnels; CCD stops | exact / exact | 8.9 |
| cannon-es | 0.20.0 | MIT | −0.0204 | +113 % | −27.8 % | 3.2 mm, drifts | +31 % | tunnels even with CCD | exact / no snapshot | 37.3 |
| PyBullet | 3.2.7 | zlib | −0.0204 | +10.6 % | +4.5 % | 1.3 mm | +3.8 % | discrete tunnels; CCD stops (maximal coordinates only) | exact / **not exact** | 14.6 |
| MuJoCo | 4.1.0 | Apache-2.0 | −0.0204 | +0.38 % | no restitution coefficient | 1.6 mm | −7.0e-6 | tunnels (no CCD) | exact / exact | 42.0 |

The freefall error of −0.0204 m is exactly the semi-implicit Euler error at this step. Rapier's −0.0051 m is
smaller because its integrator differs. Both are correct for their schemes: the benchmark compares each with the
scheme as well as with the analytic value.

Rapier, measured further ([audit/rapier-extended.json](audit/rapier-extended.json)):

- **Stack sinking.** It is set by the contact natural frequency, not by the iteration count:
  - 4 iterations: 21.6 mm; 8: 21.3 mm; 16: 19.3 mm; 32: 16.0 mm;
  - 60 Hz contacts: 6.8 mm; 120 Hz: 2.2 mm.
  - FAE's default is 120 Hz ([ADR-006](adr/ADR-006-time-and-determinism.md)).
- **FEM.** A hanging bar under its own weight stretches within 0.4–0.7 % of the analytic value, corotational and
  neo-Hookean, E = 0.1 and 1 MPa.
- **Joints.** A 10-link chain:
  - reduced coordinates (multibody): largest joint gap 1.2e-7 m;
  - maximal coordinates (impulse joints): 4.9 mm.
- **Cloth (625 particles).**
  - With the solver's default softness the hanging sheet stretches up to 47 %.
  - With 240 Hz springs and 4 extra iterations, 3 %.
  - ≈ 9 s per 4 simulated s.
  - Snapshot → restore is exact.
- **Two builds.** The plain `compat` build and the `deterministic-compat` build gave identical numbers in every scene
  here. The deterministic build also promises the same result across platforms, which this single-machine audit
  cannot verify. It is the one adopted.

Blender 5.0.1 cloth ([audit/blender-cloth.json](audit/blender-cloth.json)):

- **Hanging sheet.** Strain 2–16 %, about 2 s per 4 simulated s, and a repeat run gives the same hash.
- **Drape on a sphere.** Clearance 10.9 mm.

## Candidates not installed

| candidate | why not installed | verdict |
| --- | --- | --- |
| ammo.js (Bullet via emscripten) | npm package 0.0.10, unversioned upstream, no licence field in the package | Reject/defer |
| NVIDIA PhysX 5 | C++ SDK; no maintained Node or WASM build to call from this engine | Reject/defer (revisit for a native backend) |
| Unreal Chaos | part of Unreal Engine (UE EULA), not separable | Reject/defer |
| Havok | commercial licence | Reject (paid; would need owner approval) |
| Bullet C++ (direct) | same engine as PyBullet, measured there | covered by PyBullet |
| AGPL or non-commercial libraries (any) | excluded from the production chain by the brief | excluded |

## Verdicts

| candidate | verdict | role |
| --- | --- | --- |
| **Rapier deterministic-compat 0.21** | **Adopt** | Primary solver: rigid and articulated bodies, CCD, cloth, FEM, snapshots. The only candidate here with all of those from Node under a permissive licence. |
| Jolt 1.1.2 | Evaluate further | Best stack and pile results, and exact state recording. It has soft bodies (not tested here). Second adapter candidate behind the same `SolverAdapter` interface. |
| MuJoCo 4.1 | Evaluate further | Best incline and pendulum accuracy and exact state get/set. No restitution coefficient and no CCD, and thin capsule chains blew up with both integrators. Candidate for offline biomechanics (reduced-coordinate humans), in Python. |
| Blender cloth | Evaluate further | Garment authoring and offline cloth, next to the Blender character pipeline. Compared, not integrated. |
| PyBullet 3.2.7 | Reject/defer | Incline +10.6 %, pendulum +3.8 %, restore not bit-exact; maintenance has slowed. |
| cannon-es 0.20 | Reject | Incline +113 %, pendulum +31 %, tunnels with CCD, no snapshot; unmaintained since 2022. |
| ammo.js, PhysX, Chaos, Havok | Reject/defer | See the table above. |

The comparison matrix by domain is below. Every Rapier cell is measured in this audit or in the benchmark suite
([BENCHMARKS.md](BENCHMARKS.md)). The other engines' cells say "measured" only where a number is above.

| domain | Rapier | Jolt | MuJoCo | Blender | maintenance |
| --- | --- | --- | --- | --- | --- |
| rigid bodies | measured, adopted | measured | measured | not compared | Rapier, Jolt, MuJoCo, Blender active |
| articulated / reduced | measured (multibody, no motors in the JS binding) | not measured | measured (chain unstable) | — | |
| cloth | measured, adopted (mass-spring) | not measured | not measured | measured | |
| soft bodies / FEM | measured (corotational, neo-Hookean) | not measured | not measured | — | |
| biomechanics | proxies only (this part) | — | evaluate further | — | |
| determinism / restore | exact / exact | exact / exact | exact / exact | repeat exact | |
| licence | Apache-2.0 | MIT | Apache-2.0 | GPL (tool, not linked) | |

Decision record: [adr/ADR-002-rigid-technology.md](adr/ADR-002-rigid-technology.md).

## Part II: technology used and tried

**Dependencies.**

- **No new dependency.** `package.json` and `package-lock.json` are unchanged between `0e46a1e` and `f9dfa6f`
  (`git diff`). The adopted solver stays listed in [../DEPENDENCIES.md](../DEPENDENCIES.md).
- **No third-party asset or data file.** `f9dfa6f` adds code, tests, test fixtures made from FAE's own generated
  bodies, and measurement JSON in [benchmarks/](benchmarks/README.md).
- **No paid service, paid API, AGPL or non-commercial licence** in Part II.

**What Part II runs on.**

| technology | version and licence | Part II use | not used for |
| --- | --- | --- | --- |
| Rapier (`@dimforge/rapier3d-deterministic-compat`) | 0.21.0, Apache-2.0 (unchanged from Part I) | stays the solver. Equipment attachment dynamics and the foot anchors run on it through the Part I adapter. Part II adds time-windowed joints to that adapter. | the garment fit: `fit.ts` is FAE's own code and does not call Rapier |
| FAE garment fit (`src/engines/physics/garment/fit.ts`) | FAE's own code | per-pose garment contact: bounds, a strictly convex quadratic solved by projected Gauss–Seidel, coarse-face corrections ([ADR-010](adr/ADR-010-garment-fit.md)) | time integration: each pose is solved on its own |
| Blender | 5.0.1, GPL (a tool, not linked) | export of a dressed character in its poses (`src/engines/physics/blender/export_dressed.py`), read-only on the character; the `.blend` is not saved | render time; it is never linked or called by the garment fit |

The CLI finds Blender through the Cycles engine's lookup (`src/cli/physics.ts`). The physics engine does not import
the Cycles engine.

**Approaches tried for garment contact and not adopted.** These were measured in the session that built Part II.
They are not in a committed JSON file, and the code of the second approach is not in the repository. The record
of the decision is [ADR-010](adr/ADR-010-garment-fit.md).

| approach | case | session measurement | verdict |
| --- | --- | --- | --- |
| Rapier `SoftBodyDesc.trimesh` (Part I's solver): body as a fixed trimesh collider, two garments as trimesh soft bodies, self contacts on, particle radius 1.5 mm, gravity 0 | e2e-02 `sit`, 60 steps | 168 983 ms (2.8 s per step). Sportsuit poke 7 → 3 vertices (4.62 mm); worksuit poke 12 → 15 (9.65 mm); inner layer through outer 117 → 327 vertices (31.81 mm); shoes under the sportsuit 0 → 212; largest particle move 51.9 / 56.9 mm. No layer model, no anchoring to the skeleton. | rejected for garment contact |
| An own projective-dynamics relaxation solver (edge springs, hinge bending, fit spring, inertia, drag, friction, swept test, half-space contacts) | e2e-02 `stand`; full run | Body contact alone converged (residual 223 µm, strain 4.4 %). With self contact the upper-arm pokes went from 12 to 0–2, but strain was 66–112 %. No case with layers converged (residual 0.6–11 mm, strain 300–1000 %). Full run: `stand` did not converge; worksuit poke 12 → 13; `sit` layer 117 → 70. | abandoned; removed from the repository, not shipped |

One finding of the second approach was kept: the upper-arm C5 pokes are crossings of the arm's sheet and the trunk's
sheet, so the fit has a rule for another body part straight ahead (the gap bounds).

**Part I verdicts after Part II.**

| candidate | Part I verdict | after Part II |
| --- | --- | --- |
| Rapier 0.21 | Adopt | unchanged; still the only solver |
| Jolt 1.1.2 | Evaluate further; second adapter candidate | unchanged. Part II added no Jolt code. The adapter is planned for Part VI ([ROADMAP.md](ROADMAP.md)). |
| MuJoCo 4.1 | Evaluate further (offline biomechanics) | unchanged; Part VI, if the owner wants it |
| Blender cloth | Evaluate further (garment authoring, offline cloth) | unchanged. Part II uses Blender for export only, not its cloth solver. |
| PyBullet, cannon-es, ammo.js, PhysX, Chaos, Havok | Reject or defer | unchanged; not re-tested |

**Limits of this section.** Part II measured no other engine. The dynamic cloth of Part I (Rapier mass-spring) is
unchanged and is not used by the garment fit. General cloth self-collision and a dynamic garment solve are DEFERRED
and no Part schedules them yet ([PART2_IMPLEMENTATION_REPORT.md](PART2_IMPLEMENTATION_REPORT.md#21-deferred-work)).

## Part VI re-evaluation (Jolt Physics)

Part VI, Section 6 asked for a decision on Jolt. This section records what Part VI re-checked and measured:
- The decision is [ADR-034](adr/ADR-034-jolt-adoption.md).
- The adapter, its mapping, refusals and full results are in [JOLT_ADAPTER.md](JOLT_ADAPTER.md).

The Part I numbers above come from raw engines. They stay valid for the version they name, which is still the current
one.

**Conditions.**
- **Machine.** The same kind of cloud container: 4 vCPU Intel Xeon (2.10 GHz in this run), 15.7 GB RAM, Node
  v22.23.5.
- **Shared load.** The container was shared with other jobs: the load average rose from 2.2 to 6.3 during the
  controlled benchmarks. Absolute times are therefore indicative. The ratios between the engines, timed interleaved,
  are the useful figures.
- **Dates.** Version, licence and maintenance were re-checked on 2026-12-17. The benchmarks ran on 2026-12-20.

### Version, licence and build

| item | Part I (commit `0e46a1e`, 2026-12-08) | Part VI (re-checked 2026-12-17) |
| --- | --- | --- |
| npm version | `jolt-physics` 1.1.2, installed in a scratch directory | 1.1.2, still the latest. There is no newer version, it is not deprecated, and the registry reports no advisory. The registry's shasum equals the SHA-1 of the tarball measured here. |
| upstream engine | not recorded | Jolt Physics (C++) commit `1a14e5e`: v5.7.0 plus 18 commits. Upstream master is 28 commits ahead, with no new tag. |
| licence | MIT | MIT, read from the files: the package's `LICENSE` and `package.json`, the SPDX header of every shipped bundle, the C++ `LICENSE` at the pinned commit, and the SPDX headers of all 557 files of the engine source. The WebAssembly also contains the Emscripten runtime (MIT and University of Illinois/NCSA), musl (MIT) and libc++/libc++abi (Apache-2.0 WITH LLVM-exception). There is no GPL, AGPL, non-commercial or paid term. The package ships only the binding's licence file; the other components are listed in [DEPENDENCIES.md](../DEPENDENCIES.md). |
| build | the package's default entry (`wasm-compat`) | the same `wasm-compat` build: single-threaded, single precision, WebAssembly embedded (3.2 MB), a fixed 128 MB heap. The package is 46.8 MB unpacked, holding all seven builds. |
| cross-platform determinism | not checked | not compiled in. The npm build leaves Jolt's `CROSS_PLATFORM_DETERMINISTIC` option off: that is the CMake default, the publish scripts pass no flag, and the build provenance ties the binaries to those scripts. The option cannot be read at run time. |
| in the repository | not a dependency | under `optionalDependencies`, pinned exactly. It is loaded only when a caller selects Jolt. |

### Part I scenes against Part VI

The two Parts measured differently:
- **Part I** ran raw engines through `scripts/physics-audit/run-js.mjs`.
- **Part VI** ran both solvers through FAE's adapters and `simulate()`, with the same spec, timestep, iterations,
  materials and friction rule (`scripts/physics-audit/jolt-vs-rapier.ts`, record
  [benchmarks/jolt-vs-rapier.json](benchmarks/jolt-vs-rapier.json)).

The scenes are close but not identical. Compare each engine with its reference, not the two Parts number by number.

| Part I scene | Part I, Jolt (raw) | Part VI scene and measure | Part VI, Rapier | Part VI, Jolt |
| --- | --- | --- | --- | --- |
| freefall | −0.0204 m, the semi-implicit Euler error | S2 free fall, 1 s: error against the analytic value; against semi-implicit Euler | −5.1 mm; +15.3 mm | −20.4 mm; −0.01 mm |
| incline | +0.5 % | S2 incline: effective friction (0.475); sliding distance error | 0.466; 8.9 % | 0.470; 5.3 % |
| bounce (e = 0.5) | +5.7 % | S2 bounce (rubber, e = 0.7, from 1 m): first apex (0.49 m) | 0.481 m (−1.9 %) | 0.500 m (+2.1 %) |
| stack | 0.84 mm drop | S1 ten-cube stack, 10 s: top cube drop; largest drift | 2.24 mm; 0.17 mm | 1.06 mm; 0.51 mm |
| pendulum | −1.1e-5 | S6 pendulum, 10 s: period (2.0104 s); largest rod length error | 2.0104 s; 0.0004 mm | 2.0104 s; 0.0046 mm |
| ccd | discrete tunnels; CCD stops (100 and 1000 m/s) | S5 sphere and cube at 10–1000 m/s against a 5 mm wall | stops at every speed, with or without CCD (1000 m/s runs at the 400 m/s cap) | without CCD: passes through from 30 m/s. With CCD: stops at every speed, with 1.0 mm of overlap. |
| determinism | exact / exact | S9, 14 scenarios: repeat; resume from 1–3 snapshots; fresh process | bit-exact | bit-exact |
| pile (ms per step) | 8.9 (Rapier 10.9) | S7 1000 cubes into a box, 3 s: median ms per step | 6.47 | 25.9 |

**The pile.** Part I's pile result for Jolt (faster than Rapier) does not hold through FAE's adapter. There, Jolt is
4 × slower:
- A third to a half of that time is the adapter's JavaScript contact listener. It applies FAE's friction and
  restitution rule to every contact and records the manifolds.
- Without the listener, Jolt was still 1.3 to 2 times slower than Rapier in two probes. That configuration does not
  apply FAE's friction rule, so FAE cannot use it.

The two Parts' pile numbers are not comparable one to one:
- Part VI's times include building the world and FAE's sampling;
- the run is longer (3 s against 2 s);
- the container was shared.

**Measured in Part VI only.** The controlled benchmarks added these scenes. Full table in
[JOLT_ADAPTER.md](JOLT_ADAPTER.md#controlled-benchmarks-jolt-against-rapier-section-63):
- **Joints.**
  - On a ten-link maximal-coordinate chain at 4 iterations, Jolt opens 7.15 mm and P04 fails; Rapier opens 3.07 mm.
  - A door pushed to its 90° hinge limit rebounds on Jolt, to 60.9° by 5 s, and stays at 90° on Rapier.
- **Character against props, pickup and placement, impacts.**
  - Jolt is better on resting contact, carried-box jitter and table-edge penetration.
  - Rapier is better on character–crate overlap (0.35 mm against 1.36 mm) and on placement error.
- **Memory.**
  - A Jolt world uses about 19.4 MB of the fixed 128 MB heap, whatever the scene.
  - Loading the module adds about 385 MB of RSS (Rapier: 22 MB).
- **Recovery.** The Jolt adapter refuses 4 of 4 kinds of corrupt snapshot with an error. The Rapier adapter refuses 1
  of 4; the other three end in a `TypeError`. In every case the next fresh run was identical on both engines. Since
  the follow-up of P18-2 the Rapier adapter also refuses another world's snapshot (`does not belong to`): 2 of 4; a
  cut snapshot and flipped solver bytes still end in a `TypeError`. Each adapter also refuses the other solver's
  snapshot (`not a jolt snapshot`, `not a rapier snapshot`).
- **Integration.** At `63486f1`, the adapter was 1123 lines (931 of code) against Rapier's 556 (506). Jolt refuses 5
  of the 15 FAE scenarios (c2, e1, e2, f1, f2).

**Corrections to the Part I matrix**, Jolt column:

| domain | Part I | after Part VI |
| --- | --- | --- |
| rigid bodies | measured | measured through FAE's adapter; adopted as an optional second solver |
| articulated / reduced | not measured | not available: Jolt has maximal-coordinate constraints only. The adapter refuses reduced joints. |
| cloth | not measured | XPBD cloth, which is not FAE's cloth model. The adapter refuses it. |
| soft bodies / FEM | not measured | XPBD soft bodies, no FEM. The adapter refuses them. |
| determinism / restore | exact / exact | exact / exact on one machine and one build, including byte snapshots restored into a newly built world. Not compiled for cross-platform determinism. |
| licence | MIT | MIT, verified from the files (above) |

**A detail of the Part I script.** `scripts/physics-audit/run-js.mjs` (line 165) saves state with
`EStateRecoveryState_All`, a name the binding does not have. The binding's name is `EStateRecorderState_All`. The
script falls back to `0xff`, which selects every part of the state, so the Part I result is unaffected. The script is
the Part I record and is left as it is. The adapter uses the binding's name.

### Maintenance

- **The binding (`jolt-physics`).**
  - 59 npm versions since 2023-04: 1.0.0 (2025-12-28), 1.0.1, 1.1.0, 1.1.1, then 1.1.2 (2026-11-21).
  - Its releases follow the engine's.
  - One npm maintainer. The release carries a build-provenance attestation.
  - 29 commits in 12 months and 2 open issues.
- **The engine (C++).**
  - Two or three minor releases a year: v5.5.0 (2025-12-28), v5.6.0 (2026-07-11), v5.7.0 (2026-11-14).
  - 358 commits in 12 months from about 36 authors, most of them by the maintainer.
  - Its CI checks cross-platform determinism on every push.
  - One maintainer carries both the binding and most of the engine.
- **Fixes on upstream master that 1.1.2 does not have:**
  - a swing-twist or 6DOF swing far outside its limits could hang the update; the adapter never builds a swing limit,
    so it cannot reach this;
  - short capsules could sink;
  - contact points could land far away;
  - rotations of 1e-6 rad per step or less were dropped.
- **Open upstream issues that matter to FAE.**
  - 2128: solved contact impulses, which the adapter reports as 0.
  - 2291: trigonometry leaves its range for angles above about 3.1e7 rad, reproduced in the npm build. The adapter
    passes quaternion components, never accumulated angles.
- **Versions.** 1.1.2 is the minimum version: it carries the small-object inertia fix. The next npm release is the
  trigger to re-run the Jolt tests and both benchmark suites.

### Verdicts after Part VI

| candidate | Part I verdict | after Part VI |
| --- | --- | --- |
| Rapier 0.21 | Adopt | Unchanged: the default solver of every path. The comparison found limits of its default path. They are recorded; only the last is partly changed: speeds silently capped at 400 m/s, a CCD flag with no measured effect, P02 reading its engine-reported penetration, and `restore()` without snapshot validation ([ADR-034](adr/ADR-034-jolt-adoption.md), Consequences; since the follow-up of P18-2 it refuses another world's or another solver's snapshot, but not cut or corrupted solver bytes). |
| Jolt 1.1.2 | Evaluate further; second adapter candidate | **Adopted through an isolated adapter** (Section 6.4, outcome 1): an optional, opt-in second rigid-body solver, chosen by name. It is not a production solver; production use needs the conditions of [ADR-034](adr/ADR-034-jolt-adoption.md#changing-a-default) and the owner's approval. |
| MuJoCo 4.1, Blender cloth | Evaluate further | unchanged; not re-tested in Part VI |
| PyBullet, cannon-es, ammo.js, PhysX, Chaos, Havok | Reject or defer | unchanged; not re-tested in Part VI |
