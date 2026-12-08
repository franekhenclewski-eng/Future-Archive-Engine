# Physics technology audit (Stage III Part I)

Every number here comes from a real install and a run in this repository's cloud container: 4 vCPU Intel Xeon at
2.30 GHz, 15 GB RAM, no GPU, Node v22.23.5, Python 3.13. Raw results:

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
