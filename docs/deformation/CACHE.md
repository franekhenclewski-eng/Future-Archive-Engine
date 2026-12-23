# Deformation cache and fingerprints (Stage III Part III)

Stage III Part III is work inside global stage 4.

Part III adds fingerprints for deformed poses and a store of deformation runs by fingerprint. The physics caches are
unchanged: Part I's world cache and Part II's garment results keep their own fingerprints
([../physics/CACHE_AND_FINGERPRINTS.md](../physics/CACHE_AND_FINGERPRINTS.md)). Decision record:
[adr/ADR-020-output-contract-and-cache.md](adr/ADR-020-output-contract-and-cache.md).

| what | fingerprint | stored at | code |
| --- | --- | --- | --- |
| one deformation run: one body, one configuration, a list of poses | run fingerprint, 16 hex characters | `output/_deformation/<character>/runs/<mode>-<fingerprint>/` | `src/engines/deformation/fingerprint.ts`, `src/engines/deformation/run.ts` |
| Part II garment solve, one pose of one dressed character (unchanged) | garment fingerprint | `output/_physics/garment/<character>/<pose>.<fingerprint>.json` | `src/engines/physics/garment/fingerprint.ts` |

**`output/` does not survive the container.** A new cloud container starts with no rig exports and no stored runs.
Nothing under `output/` is committed. `output/` is `paths.output` (`src/core/paths.ts`): the repository's `output/`
directory, or `FAE_OUTPUT_DIR` when it is set.

The `run` command reads and writes the store only in modes that run (`preview`, `validation`); in `disabled` it reads
and writes nothing. `runDeformation()` itself takes no mode: it writes whenever its caller gives it a directory
([FEATURE_FLAGS.md](FEATURE_FLAGS.md)).

## The deformation fingerprints

All are SHA-256 (`node:crypto`) in hex, cut to 24 characters, except the run fingerprint, which is cut to 16. Objects
are serialised with `stableJson` (`src/core/generation/artifact.ts`): object keys sorted at every level, keys whose
value is `undefined` left out, everything else written by `JSON.stringify`. Since Stage III Part VI (global stage 4)
that function is a one-line call to the lenient encoding of the one canonical hashing module, `src/core/canonical.ts`
([ADR-049](../production/adr/ADR-049-canonical-hashing.md)), which writes NaN and ±Infinity as `null`, as
`JSON.stringify` did; no stored fingerprint changed. Arrays of numbers are hashed by
`hashNumbers`: the values as a `Float64Array`, SHA-256 of its bytes, so any change of any value, down to the last bit,
changes the hash. Integer arrays are hashed the same way as an `Int32Array` (`hashInts`).

There are four levels. The pose fingerprint contains the first two; the run fingerprint contains the other three.

**Body identity** (`bodyIdentity`, computed once per body by `prepareBody()` in `deform.ts`). An object of five
hashes, not a single string:

| field | input | how |
| --- | --- | --- |
| `topology` | vertex count and face list | SHA-256 of `stableJson({ vertexCount, faces })` (`topologyHash`) |
| `bind` | bind positions | `hashNumbers` |
| `weights` | weight stride (influences per vertex), influence bone indices, weight values | SHA-256 of `<stride>:<hashInts(index)>:<hashNumbers(value)>` |
| `skeleton` | bone names, parent indices, rest matrices | SHA-256 of `stableJson({ bones, parents, rest: hashNumbers(rest) })` |
| `labels` | the dominant-bone label of every vertex (the correctives scope by it) | SHA-256 of `stableJson(labels)` |

These five are everything the engine reads of a body: `bodyFromExport()` (`run.ts`) passes the rig, weights, bind
positions and faces of the export's generated body and the export's labels, and nothing else.

**Configuration fingerprint** (`configFingerprint`). SHA-256 of `stableJson` of:

| input | value today | from |
| --- | --- | --- |
| `contract` | `fae.deformation/1` | `DEFORMATION_CONTRACT` (`contracts.ts`) |
| `engine` | `0.7.0` | `manifest.version` (`manifest.ts`) |
| `skinning.mode` | `linear`, `dual-quaternion` or `hybrid` | the configuration |
| `skinning.version` | `2.0.0` | `SKINNING_VERSION` (`fingerprint.ts`) |
| `skinning.hybridByPart`, `skinning.hybridDefault` | the hybrid weights | the configuration |
| `correctives` | per enabled corrective, in stack order: `id`, `version`, `options` | the configuration |
| `quality` | `preview` or `validation` (default `validation`) | the configuration |

- The corrective `options` are hashed as the configuration gives them, not merged with the corrective's defaults
  (fingerprint.ts:67). `deformationConfig()` checks them against the defaults but does not store the merged values
  (deform.ts:183). The CLI gives no options (`{}`), except `model` for the pose-space corrective. So a change of a
  corrective's default option values changes no fingerprint by itself; ADR-020 requires such a change to bump the
  corrective's version.
- A disabled corrective (`enabled: false`) is left out: it does not change the computation (`deformPose()` skips it).
- The hybrid weights are hashed in every skinning mode, although only `hybrid` reads them.
- `quality` is hashed, but no computation reads it in this build, and the CLI never sets it.

**Pose fingerprint** (`poseFingerprint`). SHA-256 of `stableJson({ body, config, pose })`: the body identity object,
the configuration fingerprint and `hashNumbers` of the posed bone matrices (16 numbers per bone). The pose name is not
in it.

**Run fingerprint** (`runFingerprint`, `run.ts`). SHA-256 of `stableJson({ body, config, poses })`: the body identity
object, the configuration fingerprint and, in run order, each pose's name and pose fingerprint as a pair. Cut to 16
hex characters. This is the `fingerprint` field of `deformation.json` and the second half of the run directory's
name. Pose names and pose order are inputs here.

**Not in any fingerprint, by design** (the header of `fingerprint.ts`): display labels, the character id, appearance
(garments, hair, colours), output paths and the run mode. None of them reaches the computation. The character id
and the mode appear only in the directory path and in the `source` label of `positions.json`.

**Pose-space models.** A config names a pose-space model only by its file name (the `model` option, the base name
with `--psd`). The run fingerprint therefore also hashes the content of every model an enabled `pose-space`
corrective names (`modelFingerprints()` in `src/engines/deformation/run.ts`: SHA-256 of the model's JSON as
`poseSpaceModelToJson()` writes it, whose numbers round-trip float64 exactly). A model retrained into the same file
gets a new fingerprint. A run without `pose-space` hashes exactly as before this was added, so no stored run of the
default stack changed fingerprint. Until this Part III fix the content was not hashed and `run --psd` reused a run
computed with an older model under the same name. Test: "a trained model reproduces its training correction, survives
a file round trip, and a model that cannot be evaluated is refused".

**Also not hashed:**

| not hashed | consequence |
| --- | --- |
| the rest of the rig export: the reference body, Blender's DQS and LBS positions, the C10 numbers, `rigWorld`, the geometry hashes | none for the store: the deformation does not read them |
| the corrective's default option values | covered only by the corrective's version (above) |
| the manifest's `contract` field (its value and history: "manifest `contract`" in the version table below) | changing it alone changes no fingerprint; the data contract `fae.deformation/1` is hashed instead |
| the source code | a code change that bumps none of the versions in the configuration fingerprint changes no fingerprint |
| per-corrective timings (`ms`) and diagnostics | none: they are outputs |

## What changes a fingerprint (tests)

All in `tests/deformation-engine.test.ts`:

| test | what it shows |
| --- | --- |
| "configs refuse unknown correctives, versions, options and option values of the wrong kind, and fingerprint what matters" | the default configuration built twice gives the same configuration fingerprint; `skinning: 'linear'` gives another; a stack of `skin-contact` alone with `margin: 1e-3` gives another; the default stack plus a disabled `skin-contact` with `margin: 1` gives the same as the default; the corrective `muscle`, version `9.9.9` and the option `strength` are refused |
| "body identity covers geometry, weights, skeleton and labels" | the same inputs (a copied bind array) give an equal identity; one changed label changes `labels`; one vertex's weights changed from 0.5/0.5 to 0.4/0.6 change `weights`; one bind coordinate moved by 1e-9 changes `bind` |
| "a run stores its result by fingerprint, reads it back with its diagnostics, and ignores a stale or broken file" | a configuration with no correctives, run into the same directory, is computed, not read |

No test changes the skeleton or the faces, and none checks `poseFingerprint`, `runFingerprint`, the engine version,
`SKINNING_VERSION` or `DEFORMATION_CONTRACT` directly.

## The stored run

```
output/_deformation/<character>/
  rig/rig.json, rig/rig.bin, rig/source.json        the rig export (npm run deformation -- export)
  runs/<mode>-<fingerprint>/deformation.json        the output, fae.deformation.output/1, with the config
  runs/<mode>-<fingerprint>/positions.bin           float64 positions, poses in order
  runs/<mode>-<fingerprint>/positions.json          the layout of positions.bin
  runs/<mode>-<fingerprint>/c10-blender.json        written later by measure
  latest-run.txt                                    the last run directory of `run`
  pose-space.json                                   the model the psd command trains
```

- `<character>` is the `id` of the character's `request.json`, taken by `export`. `<mode>` is `preview` or
  `validation`. `<fingerprint>` is the run fingerprint.
- The fields of each file: [OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md).
- The rig export is the input of a run, not a cached result, and it is not stored by fingerprint. It carries
  body_gen's geometry hash of each body (`geometryHash`) and the one in `result.json` (`geometryHashStored`); no
  fingerprint uses them. A run identifies the body by hashing what it reads from the export, not the character's
  files: a character regenerated after its export is not seen until `export` runs again.
- `latest-run.txt` holds the absolute path of the last run directory. `run` writes it after every character it runs,
  computed or reused, in either mode. `measure` and `diagnose` read it when `--run` is not given. The header of
  `src/cli/deformation.ts` describes that default as "the latest validation run"; the file holds the last run of
  either mode.
- The header of `src/cli/deformation.ts` names the run directory `runs/<fingerprint>/`; the code writes
  `runs/<mode>-<fingerprint>/`.
- The `part2` command writes garment results, not deformation runs, under
  `output/_deformation/part2/corrected/` or `output/_deformation/part2/identity/` (below). It passes `cache: false` to
  the garment engine, so it never reads them back.

## When a stored run is reused

`runDeformation()` (`run.ts`) reuses a directory only if all of these hold:

1. a directory is given and caching is on (the CLI turns it on unless `--no-cache` is given);
2. `deformation.json` exists in the directory;
3. it parses and passes `DeformationOutputSchema`: among others `schema` must be `fae.deformation.output/1` and the
   `frame` fields must be the fixed values;
4. its `fingerprint` equals the run fingerprint computed for this run (the directory name alone is not trusted);
5. each pose's slice of `positions.bin` hashes (`hashNumbers`) to that pose's `positionsHash`.

Otherwise every pose is computed again and `deformation.json`, `positions.bin` and `positions.json` are overwritten.
More rules:

- The CLI looks only in `runs/<mode>-<fingerprint>/` of the current run. A changed input gives a new fingerprint and
  so a new directory. The old directory stays on disk and `run` does not read it; nothing deletes it.
- A preview run and a validation run of the same input have the same fingerprint but different directories, so
  neither reuses the other's result.
- `--no-cache` computes every pose and still writes.
- A reused run returns the positions from `positions.bin` and the per-corrective diagnostics from `deformation.json`,
  with the stored `ms`. The CLI prints `cached` instead of `computed`.
- The body is prepared even on reuse: `prepareBody()` (topology, the triangle pairs that intersect in the bind pose,
  each face's dominant bone, the body identity) runs before the lookup, because the run fingerprint needs the body
  identity (run.ts:108-109).
- Rewriting a run directory does not remove other files in it: a `c10-blender.json` written by `measure` stays.
- **Not ignored, but an error:** a `deformation.json` that is not valid JSON makes `JSON.parse` throw (run.ts:115),
  and a missing `positions.bin` next to a matching `deformation.json` makes the read throw (run.ts:118). The run stops
  with an error instead of computing again.

Test "a run stores its result by fingerprint, reads it back with its diagnostics, and ignores a stale or broken file"
(`tests/deformation-engine.test.ts`):

- the first run (one pose, a stack of two correctives) is computed; the stored `deformation.json` lists
  `tension-relax@2.0.0` and `skin-contact@2.0.0` for that pose, and the skin-contact diagnostics include `pairsBefore`;
- a second run with the same inputs is reused, with the same positions and the same skin-contact diagnostics;
- another configuration in the same directory is computed (another fingerprint);
- a `deformation.json` with `schema: "old"` is ignored and the run is computed again.

The test does not cover broken JSON, a missing `positions.bin` or a `positions.bin` that fails its hash.

## Versions

| constant | value | file | role |
| --- | --- | --- | --- |
| manifest `version` | 0.7.0 (0.1.0 in Part III, 0.2.0 in Part IV, 0.3.0 at the first Part V commit, 0.4.0 from Part V round A, 0.5.0 with skinning 2.0.0, 0.6.0 with the default stack of ADR-051 and 0.7.0 with the path envelope and the thumb option of ADR-052 in Part VI) | `src/engines/deformation/manifest.ts` | in every configuration fingerprint; also the `engine` field of `deformation.json` (`deformation@0.7.0`) |
| manifest `contract` | 2.2.0 (1.1.0 adds the optional `body` field; 1.2.0 skin-contact 3.0.0 and the temporal probes; 1.3.0 the H1 criterion, skin-contact 4.0.0 and tension-relax 3.0.0; 1.4.0 skin-contact 2.1.0 and 4.1.0; 2.0.0 other fields in the exported type `BoneDualQuaternions`; 2.1.0 `config.temporal`, `trackDeformer`, the contact depth measure, `joint-volume` 1.1.0; 2.2.0 the mode `path-envelope`, `PATH_ENVELOPE`, the type `TrackKey`) | `src/engines/deformation/manifest.ts` | in no fingerprint |
| `DEFORMATION_CONTRACT` | `fae.deformation/1` | `contracts.ts` | in every configuration fingerprint |
| `DEFORMATION_OUTPUT_SCHEMA` | `fae.deformation.output/1` | `contracts.ts` | checked on reuse |
| `SKINNING_VERSION` | 2.0.0 (1.0.0 until Part VI; [ADR-016](adr/ADR-016-skinning.md), amendment) | `fingerprint.ts` | in every configuration fingerprint |
| `TENSION_RELAX2_VERSION` | 2.0.0 (default) | `correctives/tension-relax2.ts` | in the configuration fingerprint when the corrective is enabled |
| `CONTACT2_VERSION` | 2.0.0 (the default until engine 0.5.0) | `correctives/contact2.ts` | the same |
| `CONTACT21_VERSION` | 2.1.0 (default: 2.0.0 with head vertices pinned) | `correctives/contact2.ts` | the same |
| `CONTACT3_VERSION` | 3.0.0 (experimental, opt-in) | `correctives/contact3.ts` | the same |
| `CONTACT4_VERSION`, `CONTACT41_VERSION` | 4.0.0, 4.1.0 (experimental, opt-in) | `correctives/contact4.ts` | the same |
| `TENSION_RELAX3_VERSION` | 3.0.0 (experimental, opt-in) | `correctives/tension-relax3.ts` | the same |
| `TENSION_RELAX_VERSION` | 1.0.0 (selectable) | `correctives/tension-relax.ts` | the same |
| `CONTACT_VERSION` | 1.0.0 (selectable) | `correctives/contact.ts` | the same |
| `JOINT_VOLUME11_VERSION`, `JOINT_VOLUME_VERSION` | 1.1.0 (default, at the shoulder), 1.0.0 (opt-in) | `correctives/joint-volume.ts` | the same |
| `TEMPORAL_BLEND_VERSION` | 3.0.0 (1.0.0: `key-blend` alone; 2.0.0: `path-envelope` with one budget for the whole body; 3.0.0: a budget for each vertex, `key-blend` removed) | `temporal-blend.ts` | in the fingerprint of a frame of a track (`fingerprintAt`) with `path-envelope`: with `PATH_ENVELOPE` and one digest of every pose of the track, because which frames shape a frame depends on the solves. A changed pose anywhere in the shot therefore gives every frame of it a new fingerprint |
| `POSE_SPACE_VERSION` | 1.0.0 | `correctives/pose-space.ts` | the same |
| `TEMPORAL_PROBE_VERSION` | 1.2.0 (1.1.0 adds the H1 criterion, 1.2.0 the track's mode in time and the contact depth of the output) | `temporal-probe.ts` | in no fingerprint (pure probes over computed tracks) |
| `RIG_EXPORT_SCHEMA` | `fae.deformation.rig-export/1` | `rig-export.ts` | in no fingerprint |
| `POSE_SPACE_SCHEMA` | `fae.deformation.pose-space/1` | `correctives/pose-space.ts` | in no fingerprint |

- Bumping the engine version, `DEFORMATION_CONTRACT` or `SKINNING_VERSION` gives every run a new fingerprint: every
  stored run is computed again, into a new directory.
- Bumping a corrective's version gives a new fingerprint to every run that enables it. A configuration that names
  the old version is then refused (`resolvedOptions()` in `deform.ts`: "is not available"); the CLI always takes the
  current versions from `DEFAULT_CORRECTIVES`, and for `--psd` from `POSE_SPACE_VERSION`.
- Moving or renaming a run directory does not make it valid for another fingerprint: the fingerprint inside
  `deformation.json` must match.

## Relation to the physics garment fingerprints

- **The garment fingerprints are unchanged.** The deformation engine adds no input to them, and the physics engine
  does not reference the deformation engine (isolation test, [FEATURE_FLAGS.md](FEATURE_FLAGS.md)). The system and
  pose fingerprints are as described in
  [../physics/CACHE_AND_FINGERPRINTS.md](../physics/CACHE_AND_FINGERPRINTS.md).
- **A corrected body is a different body surface.** The garment pose fingerprint hashes the posed body positions of
  the dressed export. A body whose posed positions carry a correction therefore gets other garment pose fingerprints,
  and other results, through the existing mechanism. The garment system fingerprint hashes the bind positions; the
  `part2` command leaves the bind pose unchanged (it corrects stand, walk, sit, reach, overhead and present only), so
  the system fingerprint stays the same.
- **Zero correction reproduces them.** `part2` adds the engine's correction (deformed − skinned) to each exported
  coordinate. Where the correction is exactly zero the exported coordinate is kept as it is; elsewhere the sum is
  rounded to 10⁻⁵ m. With `--correctives none` the stack is empty, the correction is zero everywhere, the dressed
  positions are unchanged, and every garment fingerprint and state hash must equal the committed registry
  (`docs/physics/benchmarks/garment-regressions.json`). The command counts the poses where both are equal. Method and
  reasons: [adr/ADR-021-part2-gating.md](adr/ADR-021-part2-gating.md); results:
  [PART2_INTEGRATION.md](PART2_INTEGRATION.md).
- `part2` runs the garment engine with `cache: false` and `repeat: true`, in `validation` mode, with its root under
  `output/_deformation/part2/`, so its results land in `output/_deformation/part2/<corrected|identity>/_physics/garment/`
  and never in `output/_physics/garment/`. It reads the registry and never writes it; its report goes only to the file
  named by `--write`.

## Character identity

The deformation engine does not change a character. `export` reads the character's `request.json` and `result.json`
and rebuilds the body in Blender in memory; `rig_tool.py` saves no `.blend` (its header). Everything is written
under `output/_deformation/`. The body identity hashes the exported geometry, weights, skeleton and labels; it does
not use the character's appearance fingerprint or request hash.

## Determinism and its limits

- Reuse by fingerprint assumes that the same inputs give the same positions. Repeatability within one process is
  checked by: "skin contact resolves a local penetration, never adds pairs and is deterministic" (the same input twice
  gives equal positions), "RBF interpolates its centres, fades to zero far away and is deterministic" (equal weights)
  and "randomized temporal sequences are reproducible from their seed" (the same seed gives the same `seededRandom`
  draws; it deforms nothing), all in `tests/deformation-engine.test.ts`.
  In `tests/deformation-c10.test.ts`, "with the default correctives the sit pose passes C10 (mirror, production
  rule), deterministically" deforms the sit pose of a real rig export twice and requires equal positions; it is a
  mirror check of one pose, not an acceptance of C10, and it is skipped where no rig export exists (as in CI).
- The `temporal` command deforms every sixth frame a second time and reports whether the two position hashes are
  equal (`repeatable`, `temporalSequence()` in `experiments.ts`; [TEMPORAL.md](TEMPORAL.md)).
- A reused run is checked against `positionsHash`, so a damaged `positions.bin` of the right size is computed again,
  not returned.
- `positions.bin` and the bytes `hashNumbers` hashes are in the machine's native byte order, which no file records.
- Equality across machines: the default stack's bits are pinned on a small body (`tests/deformation-temporal.test.ts`,
  "determinism pin"), which CI repeats on a second x86-64 machine with the same major Node.js version. On this machine
  the three values of the pin and four poses of real bodies (e2e-03 `P0` and `overhead`, e2e-02 `sit` and `reach`)
  have the same bits on Node.js 22.23.5 and 24.22.3 (V8 12.4 and 13.6), with the AVX, FMA and BMI instructions of the
  CPU switched off, and with V8's interpreter alone (a session script). With engine 0.7.0 the same holds for the
  envelope: the pin's frame and time between two frames, and frames 24, 25, 25.5 and 26 of a track of frames 22 to 27
  of e2e-03. Another CPU architecture, and the real bodies on a second machine: NOT VERIFIED.
