# Cache and fingerprints (Stage III Part II)

Stage III Part II is work inside global stage 4.

Part II adds a fingerprint for garment solves and a store of garment results by fingerprint. Part I's world cache is
unchanged ([adr/ADR-009-caching.md](adr/ADR-009-caching.md)). Decision record:
[adr/ADR-014-garment-modes-and-cache.md](adr/ADR-014-garment-modes-and-cache.md).

| what | fingerprint | stored at | code |
| --- | --- | --- | --- |
| Part I world (rigid bodies, ragdolls, cloth, foot anchors) | input fingerprint of the world spec | `output/_physics/<world id>/<fingerprint>/` | `src/engines/physics/fingerprint.ts`, `src/engines/physics/cache.ts` |
| Part II garment solve, one pose of one dressed character | garment fingerprint | `output/_physics/garment/<character>/<pose>.<fingerprint>.json` | `src/engines/physics/garment/fingerprint.ts`, `src/engines/physics/garment/run.ts` |

**`output/` does not survive the container.** A new cloud container starts with no stored results: the first run
there solves every pose again. Nothing under `output/` is committed. The committed files in `docs/physics/benchmarks/`
are compact measurement records, not a cache ([benchmarks/README.md](benchmarks/README.md)).

## The garment fingerprint

Two levels, both SHA-256 of canonical JSON (sorted keys), cut to 24 hex characters. Arrays of numbers are hashed as
float64 bit patterns (`hashNumbers`), so any change of any coordinate shows.

**System fingerprint** (`systemFingerprint`, once per dressed character; it does not change from pose to pose):

| input | from |
| --- | --- |
| garment contract `fae.physics.garment/2` | `GARMENT_CONTRACT` |
| fit version `1.1.0` | `GARMENT_FIT_VERSION` (`fit.ts`) |
| garment material table version `1.1.0` | `GARMENT_MATERIALS_VERSION` (`materials.ts`) |
| body: triangles, bind positions, region and side per vertex, visible-skin mask | the dressed export |
| body collision spec: margin, swept test, region defaults and per-region overrides | `BodyCollisionSchema` |
| per garment: id, simulation kind, physical material values, triangles, bind positions, largest distance, pinned particles, what it covers in the bind pose | the dressed export and the material preset |
| layer relations (inner, outer, collide, gap, priority, regions) and the resolved layer order | `layers.ts` |
| fit options (defaults merged with the caller's) | `DEFAULT_FIT_OPTIONS` |

The physical material values are density, stretch, shear, bending, damping, thickness and friction
(`physicalMaterial()`).

**Pose fingerprint** (`garmentFingerprint`, one per pose):

| input | from |
| --- | --- |
| the system fingerprint | above |
| posed body positions and posed (skinned) garment positions | the dressed export, this pose |
| every worn part: id, triangles, posed positions, the garments under it, its clearance | `fitCollider()`; `run.ts` adds the parts that do not press on cloth too |
| every part's attachment contract and seat normal | `run.ts` hashes them with the system fingerprint |

**A frame of a motion** (`sequence: true`, [BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)) is placed from the
frame before it towards a blend of the fits around it, so it depends on every earlier frame of the motion and on up to
three later ones. Its fingerprint names them all: the hash of the pose fingerprints and the weights of its blend, and of
the fingerprint of the frame before it. A frame solved alone and the same frame as part of a motion have different
fingerprints. A change of a frame gives another fingerprint to that frame, to the three before it at most and to every
later one: a longer motion keeps the results of its earlier frames, a changed one is solved again from there on. Test:
`tests/physics-garment-pipeline.test.ts`, describe "frames of a motion".

**Not in the fingerprint**, because none of them changes a position: names and descriptions of materials, colours,
textures, the character's name, appearance id or appearance version, file paths and the run mode.

## What changes a fingerprint (tests)

| test | file | what it shows |
| --- | --- | --- |
| "are stable for unchanged inputs" | `tests/physics-garment-pipeline.test.ts` | the same input, rebuilt from scratch, gives the same 24-character fingerprint |
| "change with every physical input" | `tests/physics-garment-pipeline.test.ts` | ten changes give ten fingerprints, all different from each other and from the base: pose, body shape, garment mesh, material, skin offset, region override, fit option, largest distance, layer relation, one layer less |
| "the collision margin and the swept test of the body contract are inputs of the solve" | `tests/physics-garment.test.ts` | the default, `swept: false`, `marginM` 0.005 m and `marginM` 0.06 m give 4 distinct fingerprints |
| "change with a worn part, with where it is and with its attachment contract" | `tests/physics-garment-pipeline.test.ts` | adding a part, sinking it 4 mm instead of 6 mm, `collisionBehavior: part-yields`, `coveredBy: [jacket]` each give another fingerprint |
| "the attachment is part of the fingerprint: another behaviour is another result" | `tests/physics-equipment.test.ts` | another `collisionBehavior` for the same part gives another fingerprint |
| "do not change with appearance: the character’s name, a material’s description, the run mode" | `tests/physics-garment-pipeline.test.ts` | a renamed character with another appearance version, and a preview run against a validation run, give the same fingerprint and the same state hash; the renamed run keeps its own name |

The margin/swept test also shows that the fingerprint is cautious. In that synthetic case `swept: false` removes every
gap bound, a 5 mm margin finds only the nearest of the arm and limits fewer particles than the default 30 mm, and a 60 mm
margin gives the same count as the default. The fingerprint changes all the same: a value that can change a result is an
input, whether or not it changes this one.

## The result: `fae.physics.garment-result/1`

One JSON file per pose (`GarmentResult` in `run.ts`):

| field | meaning |
| --- | --- |
| `schema` | `fae.physics.garment-result/1` (`GARMENT_RESULT_SCHEMA`) |
| `versions` | `{ run, fit, equipment }`: `GARMENT_RUN_VERSION`, `GARMENT_FIT_VERSION`, `EQUIPMENT_VERSION` |
| `fingerprint` | the pose fingerprint above |
| `stateHash` | hash of every output position (garments and seated parts) |
| `character`, `pose`, `mode` | the dressed export's appearance id, the pose, the mode of the run that returned it |
| `space` | `{ units: 'm', up: '+Z', forward: '-Y' }`: the rig's space, renderer-independent |
| `garments` | per garment: vertex count, whether it was solved, positions |
| `equipment` | per worn part: lift, positions |
| `stats` | the fit's statistics (particles, contacts, sweeps, convergence, time) |
| `contact`, `c5` | internal Stage 2 (global stage 3) measurements before and after the fit; the C5 checks before and after |
| `seats` | per part: seating result without positions |
| `qc` | garment QC G01–G13 ([PHYSICAL_QC.md](PHYSICAL_QC.md)) |
| `diagnostics` | per contact: location, region, depth before and after, normal, garment, unresolved reason |

The path is `output/_physics/garment/<character>/<pose>.<fingerprint>.json`, where `<character>` is the export's
appearance id (for example `e2e-02-de77c96eab3e0e46` in
[benchmarks/garment-regressions.json](benchmarks/garment-regressions.json)). The name is in the path but not in the
fingerprint: a renamed character gets a directory of its own with the same fingerprints, so its first run finds no
stored file there and solves again.

A renderer takes a result through the conversion layer `toRenderer()` (`src/engines/physics/garment/convert.ts`):
`three` gets +Y up and `Float32Array`s; `blender` and `cycles` get the rig's space as it is. No renderer consumes it
yet: DEFERRED to Part VI, NOT VERIFIED in a renderer.

## When a stored result is reused

`readStored()` in `run.ts` reuses a file only if all of these hold:

1. the file exists and parses as JSON;
2. its `schema` is `fae.physics.garment-result/1`;
3. its `fingerprint` equals the fingerprint computed for this pose (the file name alone is not trusted);
4. its `versions.run`, `versions.fit` and `versions.equipment` equal the current constants (below).

Otherwise the file is ignored, the pose is solved again and the file is overwritten. More rules:

- Reuse happens only in modes that write (`preview`, `validation`). `disabled` reads nothing
  ([FEATURE_FLAGS.md](FEATURE_FLAGS.md)).
- `--no-cache` (CLI) or `cache: false` (API) solve every pose; the result is still written. `FAE_PHYSICS_CACHE=off`
  has the same effect only when the caller leaves `cache` unset (`runDressed()` in `run.ts`). The `garment` command
  always sets it (on, or off with `--no-cache`) and the benchmark harness sets it on, so for them the environment
  variable changes nothing.
- A reused result takes the mode of the run that reads it.
- A changed input gets a new fingerprint and a new file. The old file stays on disk and is not used.

Tests (`tests/physics-garment-pipeline.test.ts`, describe "result cache"):

- "stores a result per fingerprint and reuses it only when everything that names it matches": a second run reuses both
  poses with the same state hashes and positions; a third run that adds a pose solves only that pose (incremental).
- "a changed physical input is solved again; the old result stays and is not used" (shirt material changed to
  leather).
- "never trusts a stale or damaged file: another version, another fingerprint inside, broken JSON": another fit
  version, another fingerprint inside the file and another schema are each solved again, to the same state hash as
  the first solve; broken JSON is solved again too (the test checks that it is not reused).

## Versions

| constant | value | file | role |
| --- | --- | --- | --- |
| engine manifest `version` | 0.1.0 → 0.2.0 (Part II) → 0.3.0 (Part VI, contract 2.0.0) | `src/engines/physics/manifest.ts` | in every Part I input fingerprint |
| `GARMENT_CONTRACT` | `fae.physics.garment/2` | `garment/contracts.ts` | in the system fingerprint |
| `GARMENT_RESULT_SCHEMA` | `fae.physics.garment-result/1` | `garment/contracts.ts` | checked on reuse |
| `GARMENT_FIT_VERSION` | 1.1.0 | `garment/fit.ts` | in the system fingerprint; checked on reuse |
| `GARMENT_MATERIALS_VERSION` | 1.1.0 | `garment/materials.ts` | in the system fingerprint |
| `GARMENT_RUN_VERSION` | 1.1.0 | `garment/run.ts` | checked on reuse |
| `EQUIPMENT_VERSION` | 1.1.0 | `garment/equipment.ts` | checked on reuse |
| `FOOT_CONTACT_VERSION` | 1.0.0 | `foot-contact.ts` | in no fingerprint: the anchors it makes are joints of the world spec, which is |
| `DRESSED_SCHEMA` | `fae.physics.dressed-poses/1` | `garment/dressed.ts` | checked when an export is read |

The Part I input fingerprint contains the engine version (`inputFingerprint()` in
`src/engines/physics/fingerprint.ts`). Every step of it (0.1.0 → 0.2.0 → 0.3.0) therefore gives every Part I world a new
fingerprint: a world stored by an older engine is simulated again. The garment fingerprint does not contain the engine version;
it contains the fit and material versions instead.

## Foot anchors and the Part I cache

Foot anchors are windowed joints in a Part I world spec ([FOOT_ANCHORING.md](FOOT_ANCHORING.md)), so they enter the
Part I input fingerprint with the rest of the spec. Test "the anchors are part of the fingerprint"
(`tests/physics-feet.test.ts`): no anchors, heel–ball anchors and centre anchors give three fingerprints.

## Measured reuse

[benchmarks/garment.json](benchmarks/garment.json), `cases[].cache`. The harness (`runBenchCase()`,
`src/engines/physics/garment/bench.ts`) runs each case in a new empty directory, then a second time with the same
inputs:

| case | poses | first run hits | second run hits | hit rate | mean time of a hit |
| --- | --- | --- | --- | --- | --- |
| g1-one-garment | 7 | 0 | 7 | 100 % | 19.3 ms |
| g2-layers | 7 | 0 | 7 | 100 % | 13.7 ms |
| g3-equipment | 7 | 0 | 7 | 100 % | 18.5 ms |
| g4-combined | 7 | 0 | 7 | 100 % | 16.9 ms |
| g5-characters | 35 | 0 | 35 | 100 % | 20.9 ms |
| g6-sequence | 9 | 0 | 9 | 100 % | 45.2 ms |
| g7-sequence-loose | 17 | 0 | 17 | 100 % | 48.4 ms |
| g8-sequence-layers | 9 | 0 | 9 | 100 % | 48.8 ms |
| g9-sequence-second | 25 | 0 | 25 | 100 % | 46.5 ms |

In the first run of the same cases a pose took 4797–18552 ms on average (`cases[].ms.mean`; that run solves every pose
twice for G13: [BENCHMARKS.md](BENCHMARKS.md)). These are single runs in one container (4 CPUs, `environment.cpus`) that
did other work at the same time: the hit rate is a property of the engine, the times are not.

## Character identity

The garment engine does not change a character. It reads the dressed export (`fae.physics.dressed-poses/1`, written by
`npm run physics -- dressed`), and the character generator, its appearance fingerprints and its cache are untouched
(`src/engines/character/` was not changed in Part II). The test "do not change with appearance …" checks that a run
keeps the character's name and does not modify its input.

## Determinism and its limits

- The same input gives the same positions bit for bit, in the same solver object and in a new one (test "is
  repeatable: the same input twice gives the same positions bit for bit, in a new solver too",
  `tests/physics-garment.test.ts`). This is what makes reuse by fingerprint safe.
- Every pose of the committed regression run was solved twice to the same state hash: G13 pass in 35 of 35
  ([benchmarks/garment-regressions.json](benchmarks/garment-regressions.json), `runs[].poses[].qc`).
- Equality across machines: NOT VERIFIED. All results were produced in one container type (Node v22.23.5,
  linux-x64, 4 CPUs).
