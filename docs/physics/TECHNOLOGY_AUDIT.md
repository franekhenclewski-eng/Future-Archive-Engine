# Physics technology audit (Stage III Parts I–II)

Part I made this audit. Part II added no dependency and kept its verdicts; what Part II used and tried is in
[Part II: technology used and tried](#part-ii-technology-used-and-tried) at the end.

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
| Rapier 0.21 | Adopt | unchanged; still the only solver (Part VI: still the default; Jolt is an optional second solver) |
| Jolt 1.1.2 | Evaluate further; second adapter candidate | unchanged. Part II added no Jolt code. The adapter is planned for Part VI ([ROADMAP.md](ROADMAP.md)). **Part VI:** adopted as an isolated, optional, opt-in adapter ([JOLT_ADAPTER.md](JOLT_ADAPTER.md), [ADR-034](adr/ADR-034-jolt-adapter.md)). |
| MuJoCo 4.1 | Evaluate further (offline biomechanics) | unchanged; Part VI, if the owner wants it |
| Blender cloth | Evaluate further (garment authoring, offline cloth) | unchanged. Part II uses Blender for export only, not its cloth solver. |
| PyBullet, cannon-es, ammo.js, PhysX, Chaos, Havok | Reject or defer | unchanged; not re-tested |

**Limits of this section.** Part II measured no other engine. The dynamic cloth of Part I (Rapier mass-spring) is
unchanged and is not used by the garment fit. General cloth self-collision and a dynamic garment solve are DEFERRED
and no Part schedules them yet ([PART2_IMPLEMENTATION_REPORT.md](PART2_IMPLEMENTATION_REPORT.md#21-deferred-work)).
