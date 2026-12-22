# Deformation output contract and renderer interoperability (Stage III Part III)

Stage III Part III is work inside global stage 4.

This document has two parts.

- **Part 1** describes the contract as the code writes it today: the schema ids, the frame, the fields of a run's
  output, the files on disk and the rig export the engine reads.
- **Part 2** records the renderer-interoperability investigation asked for by brief §13. It is an investigation
  only. Nothing in Part 2 is implemented. No renderer reads the engine's output, and renderer integration belongs to
  Stage III Part VI ([../physics/ROADMAP.md](../physics/ROADMAP.md)).

The deformation engine is opt-in and disabled by default ([FEATURE_FLAGS.md](FEATURE_FLAGS.md)). No production stage
reads its output. Production skinning is unchanged: the Blender generator deforms with "preserve volume" (dual
quaternions), and Three.js skins linearly by default. C10, C5 and internal Stage 2 (global stage 3) are not accepted or
resolved by anything described here.

- Code: `src/engines/deformation/contracts.ts` (`DEFORMATION_FRAME`, `DeformationOutputSchema`,
  `CorrectiveDiagnostics`, `PoseDeformation`), `src/engines/deformation/run.ts` (`runDeformation`, `runFingerprint`),
  `src/engines/deformation/deform.ts` (`deformPose`), `src/engines/deformation/rig-export.ts` (`readRigExport`),
  `src/engines/deformation/blender/rig_tool.py` (`export` and `measure` modes), `src/cli/deformation.ts`.
- Test: `tests/deformation-engine.test.ts`, "a run stores its result by fingerprint, reads it back with its
  diagnostics, and ignores a stale or broken file".
- Decision record: [adr/ADR-020-output-contract-and-cache.md](adr/ADR-020-output-contract-and-cache.md). Fingerprints
  and reuse in detail: [CACHE.md](CACHE.md).

## Part 1. The contract as implemented

### Ids and versions

| id | value | where | role |
| --- | --- | --- | --- |
| `DEFORMATION_CONTRACT` | `fae.deformation/1` | `contracts.ts` | hashed into every configuration fingerprint (`configFingerprint`, `fingerprint.ts`) |
| `DEFORMATION_OUTPUT_SCHEMA` | `fae.deformation.output/1` | `contracts.ts` | the `schema` field of `deformation.json`; a stored file with another value is not reused |
| `RIG_EXPORT_SCHEMA` | `fae.deformation.rig-export/1` | `rig-export.ts`, `rig_tool.py` | the `schema` field of `rig.json` |
| measure schema | `fae.deformation.c10-measure/1` | `rig_tool.py` (`measure`) | the `schema` field of `c10-blender.json` |
| engine manifest | version 0.2.0, contract 1.1.0 (Part III: 0.1.0, 1.0.0) | `src/engines/deformation/manifest.ts` | `engine` field of the output: `deformation@0.2.0` |

`readRigExport()` refuses a `rig.json` that is not JSON, whose `schema` field is not `RIG_EXPORT_SCHEMA`, that lacks a
field the reader uses, or that names an array of another type or shape than its counts say or outside `rig.bin`; the
error names the file and every problem (`tests/deformation-rig-export.test.ts`).

### The frame: `DEFORMATION_FRAME`

The positions of the output, and the bind positions, rest matrices and posed bone matrices of the rig export, are in
one frame. `deformation.json` states it in its `frame` field, and `DeformationOutputSchema` accepts only these values:

| key | value | meaning |
| --- | --- | --- |
| `space` | `armature` | the generated rig's armature space, as Blender stores it |
| `units` | `m` | metres |
| `up` | `+Z` | Blender's up axis |
| `forward` | `-Y` | the character faces −Y |
| `handedness` | `right` | right-handed |
| `matrixLayout` | `row-major` | 4×4 matrices, 16 numbers per bone, row by row; the translation is at indices 3, 7 and 11 (`skinLinear`, `src/engines/deformation/skinning.ts`) |

- This is the same convention as the Part II garment result (`space: { units: 'm', up: '+Z', forward: '-Y' }`,
  [../physics/CACHE_AND_FINGERPRINTS.md](../physics/CACHE_AND_FINGERPRINTS.md)).
- The engine has no conversion to a renderer's frame. The header of `contracts.ts` places that conversion at a
  renderer adapter in Part VI. The garment engine has such a layer (`toRenderer()`,
  `src/engines/physics/garment/convert.ts`); the deformation engine has none.
- `rig_tool.py` reads bind and posed positions with body_gen's `world_verts`, which applies the body object's world
  matrix. It builds the rig and the body new in an empty scene and records the rig's world matrix as `rigWorld`.
  `readRigExport()` turns it into `rigWorldIdentity` (identity within 1e-12). Nothing in the engine, the CLI or the
  tests reads that flag. In the rig exports of the three e2e characters made in this container (e2e-01-standard,
  e2e-02-tall-heavy, e2e-03-senior-petite), `rigWorld` was the identity, so world space and armature space were the
  same there.
- A consumer that places the body in a scene applies its own rig's world matrix. The `body.blend` rig carries a
  ground offset in `location.z` (for example −0.00921 m on e2e-02, measured in the investigation); the rig export
  does not, because `rig_tool.py` rebuilds the rig instead of loading `body.blend`, and grounds the generated rig
  only after the poses and `rigWorld` are recorded (step 5 below).

### Vertex identity

`vertexIdentity.order` is the literal `blender-generator`. Vertex `i` of every position array is vertex `i` of the
body mesh that body_gen's `build_objects` creates: the vertices of the MakeHuman base used by the `body` faces, in
ascending base index (`body_gen.py:437-440`). For the MakeHuman base that is 13,380 vertices and 13,378 faces.

- The same order is used by `body.blend` and by the Part II dressed export. The investigation compared the dressed
  export's body positions with `body.blend`'s own deformation, vertex for vertex, within 5.0e-6 m in all seven poses
  of e2e-02.
- `topologyHash` is SHA-256 of the vertex count and the face list, cut to 24 hex characters (`topologyHash`,
  `fingerprint.ts`). `bindHash` is SHA-256 of the bind positions as float64 bit patterns, 24 hex characters
  (`hashNumbers`). A consumer can refuse positions whose body does not match both. No consumer does this yet.
- glTF does not keep this order (Part 2, "Seams and vertex splitting").

### `deformation.json`

One file per run. `runDeformation()` builds it with `outputOf()` and validates it with `DeformationOutputSchema`.

| field | value |
| --- | --- |
| `schema` | `fae.deformation.output/1` |
| `engine` | `<manifest id>@<manifest version>`, today `deformation@0.2.0` |
| `frame` | `DEFORMATION_FRAME` (above) |
| `vertexIdentity` | `vertexCount`, `topologyHash`, `bindHash`, `order: 'blender-generator'` |
| `skinning` | `mode` (`linear`, `dual-quaternion` or `hybrid`), `weightSet` (the literal `all`), `maxInfluences` (the weight stride: the most influences any vertex has) |
| `correctives` | the enabled correctives in stack order: `id`, `version` |
| `body` | optional, since contract 1.1.0: `measures` (height, shoulder and hip half-widths, upper arm, thigh, asymmetry, in m; `null` where the bones are missing), `outsideMeasuredRange` (the measures outside the range of the sixteen bodies the engine was measured on: the result there is NOT VERIFIED), `unknownBones` (rig bones that are not MakeHuman bones). A body whose correctives cannot run is refused before any file is written (`assertSupported`, [MORPHOLOGY.md](MORPHOLOGY.md) §5) |
| `fingerprint` | the run fingerprint: SHA-256 of the body identity, the configuration fingerprint and every pose's name and pose fingerprint, cut to 16 hex characters (`runFingerprint`) |
| `poses` | one entry per pose, in the order of the run (below) |
| `config` | the parsed configuration the run used. It is written into the file next to the schema fields; it is not part of `DeformationOutputSchema` |

Per pose:

| field | value |
| --- | --- |
| `pose` | the pose name |
| `positionsHash` | SHA-256 of the pose's final positions as float64 bit patterns, 24 hex characters |
| `maxCorrectionM` | the largest distance, over all vertices, between the final position and the skinned position, in m |
| `outOfRange` | the pose-space regions whose pose features lie farther than the region's range from every training pose, each as `<corrective id>:<region>(<distance> rad from the nearest training pose)`; empty when none ([POSE_SPACE.md](POSE_SPACE.md)) |
| `correctives` | the diagnostics of each enabled corrective, in stack order (below) |

Per corrective, per pose (`CorrectiveDiagnostics` in memory; `deformPose()` fills it):

| field | value |
| --- | --- |
| `id`, `version` | the corrective and its version |
| `movedVertices` | vertices whose position this corrective changed (distance greater than 0 between its input and its output) |
| `maxDisplacementM` | the largest such distance, m |
| `meanDisplacementM` | the mean distance over the moved vertices only; 0 when none moved |
| `ms` | the corrective's wall time, rounded to whole milliseconds in the file. It is in no hash and changes from run to run |
| `detail` | corrective-specific: `tension-relax` gives `activeVertices`, `guardRoundsUsed`, `guardViolations`; `skin-contact` gives `pairsBefore`, `pairsAfter`, `iterations`, `stop`, `byParts`, `clusterSteps`, `acceptedSteps`; `pose-space` gives `model`, `regions` ([CORRECTIVES.md](CORRECTIVES.md)) |

- Each corrective is measured against the output of the one before it. Its displacement is its own contribution;
  `maxCorrectionM` is the total over the stack.
- The positions are not in `deformation.json`. They are in `positions.bin`, and `positionsHash` lets a reader check
  each pose's slice.
- In memory, `runDeformation()` returns a `DeformationRun`: `fingerprint`, `dir`, `prepared`, `poses` (each a
  `PoseDeformation` with a `Float64Array` of 3 numbers per vertex), `output` (the validated JSON form) and `cached`.
  In memory the diagnostics are named `maxDisplacement` and `meanDisplacement`, and `ms` is not rounded on a computed
  run; a run read back from the cache carries the rounded `ms` of the file.

### Files on disk

The files below are written under `output/_deformation/`, which is not committed and does not survive the container.
No file is written into a character's own directory. The benchmark commands (`bench`, `temporal`, `perf`, `psd`,
`part2`) also write a report JSON, but only when given `--write <file>`, and then to that file.

| file | written by | content |
| --- | --- | --- |
| `<id>/rig/rig.json`, `<id>/rig/rig.bin` | `npm run deformation -- export <character dir>` (`rig_tool.py export`) | the rig export (below) |
| `<id>/rig/source.json` | the CLI after an export | absolute paths of the character directory, its `request.json` and `result.json` |
| `<id>/runs/<mode>-<fingerprint>/deformation.json` | `npm run deformation -- run` (`runDeformation`) | the output above |
| `<id>/runs/<mode>-<fingerprint>/positions.bin` | the same | the positions of every pose |
| `<id>/runs/<mode>-<fingerprint>/positions.json` | the same | the layout of `positions.bin` |
| `<id>/runs/<mode>-<fingerprint>/c10-blender.json` | `npm run deformation -- measure` (`rig_tool.py measure`) | `schema`, `request`, `blender`, `source`, `reference`, `generated`, `corrected`, `seconds` ([C10_DIAGNOSIS.md](C10_DIAGNOSIS.md)) |
| `<id>/latest-run.txt` | `run` | the absolute path of the last run directory; `measure` uses it when `--run` is not given |

`<id>` is the `id` of the character's `request.json`. The pose-space model and the Part II gate write files of their
own ([POSE_SPACE.md](POSE_SPACE.md), [PART2_INTEGRATION.md](PART2_INTEGRATION.md)).

**`positions.bin`.** The raw memory of one `Float64Array`: 8-byte floats in the machine's native byte order, which no
file records. Poses follow in the order of `positions.json` `poses`. Within a pose, each vertex has x, y, z in vertex
order. Coordinate `k` of vertex `v` in pose `p` is the float at index `(p · vertexCount + v) · 3 + k`. The file has
`poses × vertexCount × 24` bytes: 1,926,720 bytes for the six C10 poses of a 13,380-vertex body.

**`positions.json`.**

| field | value |
| --- | --- |
| `bin` | `positions.bin` |
| `dtype` | `float64` |
| `vertexCount` | vertices per pose |
| `poses` | pose names in file order |
| `source` | the caller's label; the CLI passes `<id> <mode>`; `null` when a caller passes none |

`rig_tool.py measure` reads these two files. It stops with an error if `vertexCount` differs from the body it
rebuilds or if a C10 pose is missing.

**The run mode** is in the directory name and in `positions.json` `source`. It is not in `deformation.json` and not in
the fingerprint. `config.quality` defaults to `validation`, and the CLI does not set it.

**Discrepancy.** The header comment of `src/cli/deformation.ts` names the run directory `runs/<fingerprint>/`; the
code writes `runs/<mode>-<fingerprint>/`.

**Reuse.** With caching on (the CLI default; `--no-cache` turns it off), a run directory is read back instead of
recomputed only if its `deformation.json` passes `DeformationOutputSchema`, its `fingerprint` equals the run
fingerprint, and every pose slice of `positions.bin` hashes to its `positionsHash`. Otherwise the run is computed
again and the files are overwritten. A `deformation.json` that is not valid JSON, or a missing `positions.bin` next to
a matching `deformation.json`, is not skipped: the read throws and the run stops (`run.ts:115`, `run.ts:118`). Details
and limits: [CACHE.md](CACHE.md).

**Readers.** Outside the tests, the run cache and `rig_tool.py measure` are the only readers of the run files. The
`part2` command reads rig exports but deforms in memory with `deformPose()` and does not read run files
([PART2_INTEGRATION.md](PART2_INTEGRATION.md)).

### The rig export: `fae.deformation.rig-export/1`

**How it is produced.** `npm run deformation -- export <character dir>` runs Blender in the background through
`runBlender` (`src/engines/cycles/blender.ts`):

```
blender -b --factory-startup --python-exit-code 1 --python rig_tool.py -- export <request.json> <result.json> <out-dir>
```

The CLI needs a Blender install (`findBlender`) and a character directory with `request.json` and `result.json`.
`rig_tool.py`:

1. rebuilds the body with body_gen's own functions: `shaped_base(request)`, `Skeleton`, the rest-shape weights when
   `REST_SMOOTHING` is set, and the rig skin from `smoothed_skin` with `SKIN_SMOOTHING`;
2. builds the unproportioned reference body (`Skeleton.deform` with no factors) and exports it, then the generated
   body (`Skeleton.deform` with the factors from `result.json`) and exports it, each with body_gen's `build_objects`;
3. per body, reads the rig and the skin, re-measures C10 with body_gen's `deformation`, and poses the rig in each of
   the six C10 poses. Every pose starts from `ia.pose.reset`. P0 is body_gen's `reference_pose`; the others are
   body_gen's pose functions (`C10_POSES`);
4. per pose, stores the posed bone matrices, Blender's deformed positions with "preserve volume" on (the modifier as
   built), and the positions with it switched off in memory (linear blending);
5. for the generated body only, poses P0, grounds the rig and computes body_gen's `geometry_hash`. This comes last
   because grounding moves the rig.

Nothing is saved to a `.blend`. The script prints `EXPORT_OK` with the geometry hash, the stored hash from
`result.json`, whether the re-measured C10 numbers equal `result.json` for both bodies, and the largest influence
count. The CLI prints that line and writes `source.json`. Neither the CLI nor `readRigExport()` refuses an export when
those comparisons differ.

`rig.json` is written last and under its name only when it is complete; an earlier one is removed first. An export that
stops therefore leaves no `rig.json`, and the CLI asks for the export again.

**`rig.json`, top level.**

| field | value |
| --- | --- |
| `schema` | `fae.deformation.rig-export/1` |
| `request` | the request id |
| `generatorVersion` | from `result.json` |
| `blender` | Blender's version string |
| `labels` | one bone name per vertex: the bone with the largest published MakeHuman weight (`sk.W`), `-` for an unweighted vertex. These are the labels C10 uses, not the dominant bones of the smoothed rig skin; the investigation found 126 of 13,380 vertices where the two differ |
| `geometryHashStored` | `geometryHash` from `result.json` |
| `seconds` | duration of the export |
| `bodies` | `reference` and `generated` (below) |

**`rig.json`, per body.**

| field | value |
| --- | --- |
| `vertices` | vertex count |
| `maxInfluences` | the most influences any vertex has |
| `bones`, `parents` | bone names in the armature's order; parent index, −1 for a root |
| `rigWorld` | the rig's world matrix as nested lists, recorded after the poses and before grounding |
| `restMatrices` | float64, `[bones, 4, 4]`: each bone's `matrix_local` (armature space) |
| `bind` | float64, `[vertices, 3]`: the positions in Blender's rest pose |
| `weightIndex` | int32, `[vertices, maxInfluences]`: bone index per slot, −1 for an unused slot |
| `weightValue` | float64, `[vertices, maxInfluences]`: the weights as stored in the vertex groups (weights of 0 and groups that are not bones are left out; not normalised) |
| `faces` | the polygons as vertex index lists (in the JSON, not in `rig.bin`) |
| `triangles` | the number of triangles of a fan triangulation of `faces` |
| `poses` | per C10 pose: `boneMatrices` (float64, `[bones, 4, 4]`, the posed armature-space bone matrices), `dqs` and `lbs` (float64, `[vertices, 3]`) |
| `c10` | body_gen's C10 measures of this body, re-measured in the export run |
| `geometryHash` | body_gen's geometry hash for the generated body; `null` for the reference |

**`rig.bin`.** Every array of both bodies, concatenated in the order they were added: the reference body first. Each
array entry in `rig.json` gives `name`, `dtype`, `shape` and a byte `offset`. Byte order is the writing machine's
native order. `readRigExport()` copies each array into its own buffer, after checking its type (`int32` for
`weightIndex`, `float64` for the rest), its shape and its byte range against `rig.bin`.

**What the rig export does not contain.** UVs, normals, tangents, the head proxies (eyes, brows, lashes, teeth,
tongue), garments, the suit and any equipment. `rig_tool.py` builds only the rig and the body.

**Observed in this container.** The three exports listed above (generator 1.5.0, Blender 5.0.1) each have 13,380
vertices, 13,378 faces, 26,756 triangles, 163 bones and `maxInfluences` 9 for both bodies; `rigWorld` is the
identity; `geometryHash` equals `geometryHashStored`; `rig.bin` has 11,531,296 bytes; `seconds` is 12.4–12.8. A
fourth export in this container, `output/_deformation/e2e-01-standard-field/rig/`, has the same counts but no `schema`
field and no `source.json`; `readRigExport()` refuses it because of the missing `schema` (export the character again).
These files are not committed.

## Part 2. Renderer interoperability (investigation, not implemented)

Brief §13 asks for an investigation of coordinate conventions, bone transforms, vertex indexing, skin weights, morph
targets, normals and tangents, precision, geometry caching and import/export fidelity, and says not to implement
complete renderer integration or final dressed-character rendering, which belong to Part VI. This part records what the investigation found. **Nothing in it is implemented.** Unless a file
is named, a measurement comes from read-only inspection during this part: a GLB reader on files under `output/`, and
Blender 5.0.1 background runs that saved nothing. The Blender glTF exporter's defaults were read in the exporter
add-on shipped with Blender 5.0.1 (`io_scene_gltf2`), which is not part of this repository.

### How a generated body reaches the renderers today

| | Cycles | Three.js |
| --- | --- | --- |
| what is drawn | the Suit: a copy of the body, subdivided once and applied (`build_suit`, `costume.py:111-123`). The body itself is hidden (`costume.py:254-255`) | the identity asset `model.glb`, only with `threejs.cinematicIdentities` / `FAE_CINEMATIC_IDENTITIES=1` (`identity-models.ts:31-33`); otherwise the procedural character |
| source | `body.blend` (rig and body), appended by `generated_body` (`builder.py:194-219`), which refuses a body that is not skinned to the rig | `identity_asset.py` exports the dressed rig (`identity_asset.py:201-202`); the runtime loads it with `loadIdentityModel` (GLTFLoader; `skinned.ts:74-86`, `src/engines/render/runtime/main.ts`) |
| posing | the live Blender rig, posed per frame by the acting and locomotion code (`src/engines/cycles/blender/render_contract.py`) | each frame, the procedural rig's joint rotations are transferred to the GLB skeleton by world-space delta retargeting relative to P0 (`skinned.ts`, header) |
| skinning | Armature modifier with `use_deform_preserve_volume = True`, dual quaternions over all stored weights (`body_gen.py:483`, `costume.py:249`) | linear blending over 4 influences; `DEFAULT_SKINNING_MODE = 'linear'` (`dq-skinning.ts:23`) |

- `identity_asset.py` keeps only objects that render (`identity_asset.py:178`) and removes the rest (`:196-198`), so
  the hidden body is not in `model.glb`. The investigation inspected one generated identity GLB: no bare body mesh;
  skinned meshes Suit (42,859 glTF vertices), gloves, boots, belt and straps; one skin with 163 joints.
- **In productions with a generated body (`cast[].body`), both renderers draw the Suit, never the generated skin.**
  The deformation output is keyed to the body's 13,380 vertices. The Suit's vertices are not the body's (one applied
  subdivision). How a body correction would reach the Suit is neither designed nor tested.
- `body.glb`, written by `body_gen.py:1370-1371`, is not read by production rendering. In the source tree it is read
  by the Part I physics character slice (`src/engines/physics/character-run.ts`) and by the exchange test when no
  `body.blend` exists (`src/pipeline/exchange.ts`).
- Three.js can skin with dual quaternions over the same 4 influences (decision D3), off by default:
  `applySkinningMode(root, 'dual-quaternion')` patches the materials' skinning shader chunks
  (`dq-skinning.ts:212-244`). No production code calls it
  ([../character-system/SKINNING_STRATEGY_O5.md](../character-system/SKINNING_STRATEGY_O5.md)).
  `applySkinningMode(root, 'linear')` does not undo an earlier patch, and the patch changes the material object
  itself, so every mesh that shares the material changes with it.

### Influences and truncation

- **Blender.** All influences as stored: up to 9, with 1,859 of 13,380 vertices above 4
  ([../character-system/COMPATIBILITY_MATRIX.md](../character-system/COMPATIBILITY_MATRIX.md), line 22). The stored
  weights are not normalised (sums 0.954–1.063, investigation). Blender divides by the weight sum: an outside-Blender
  linear blend normalised the same way matched Blender's modifier within 4.7e-7 m in the investigation.
- **glTF export.** No FAE export call sets `export_influence_nb` or `export_all_influences`. The exporter defaults
  are 4 and `False` (`io_scene_gltf2/__init__.py:895-906`). The exporter skips weights of 0.0001 or less, sorts each
  vertex's weights in descending order (`primitive_extract.py:1539-1562`), zeroes the weights past the fourth,
  renormalises, and writes the weights as floats (`primitive_attributes.py:102-168`). The inspected GLBs have one
  `JOINTS_0` / `WEIGHTS_0` set.
- **Three.js.** GLTFLoader normalises the skin weights again (`normalizeSkinWeights()`, `GLTFLoader.js:4009`, three
  0.187.0). The standard shader blends 4 bone matrices.
- **Effect.** Three.js against Blender's dual-quaternion pose over all weights, p99 / max in mm, on the three e2e
  characters ([SKINNING_STRATEGY_O5.md](../character-system/SKINNING_STRATEGY_O5.md), "Measurement"):

  | character | Three.js linear (default) | Three.js dual quaternion (D3, opt-in) |
  | --- | --- | --- |
  | e2e-01 | 5.11 / 13.5 | 1.11 / 13.5 |
  | e2e-02 | 6.45 / 17.4 | 1.31 / 16.7 |
  | e2e-03 | 3.93 / 10.8 | 1.01 / 10.8 |

  The maximum barely changes with dual quaternions (unchanged on e2e-01 and e2e-03, 17.4 → 16.7 mm on e2e-02): that
  document attributes it to the truncation to 4 influences at the shoulder and hip. These figures are recorded in that document only; no committed JSON holds them.
- **Sign alignment.** Three.js aligns each dual quaternion's sign to the first influence, which is the largest weight
  after the exporter's sort (`blendDualQuaternions`, `dq-skinning.ts:51`). The engine aligns to the running sum, as
  its header says Blender's `add_weighted_dq_dq` does (`src/engines/deformation/skinning.ts`; Blender's C source is
  not in the repository). In the C10 poses of e2e-01, e2e-02 and e2e-03 no sign flip occurred, so the two rules gave
  the same result there.
- **Contract.** `skinning.weightSet` is the literal `all` and `maxInfluences` is the stride of the stored weights.
  Contract 1 cannot describe a truncated, renormalised weight set.

### Seams and vertex splitting

- glTF splits vertices at UV seams and reorders them: the generated body has 13,380 Blender vertices and 14,517 glTF
  vertices (COMPATIBILITY_MATRIX.md, line 64; investigation).
- FAE has no index map between the two. The exchange test rebuilds the correspondence by nearest rest position on a
  1 cm grid (`nearestMap` in `src/pipeline/exchange.ts`, lines 56-88, used at line 118).
- The rig export carries no UVs, so the engine cannot know where glTF will split a vertex. The output has no map from
  glTF vertices to source vertices.

### Normals and tangents

- glTF export writes `NORMAL` (default on, `__init__.py:419-423`). Tangents are off by default (`:485-489`) and no FAE
  export call turns them on. The inspected GLBs have no `TANGENT` attribute.
- Three.js does not recompute normals from skinned positions. Linear skinning transforms the bind normal with the
  blended matrix (three's `skinnormal_vertex` chunk). FAE's dual-quaternion path rotates it by the blended rotation
  (`DQ_SKINNORMAL`, `dq-skinning.ts:184`). A corrected position without a corrected normal would therefore shade with
  the uncorrected normal in Three.js.
- With a normal map and no tangents, three builds the tangent frame from screen-space derivatives (`getTangentFrame`
  in its `normal_fragment_begin` chunk).
- Part II has no tangents either (investigation). The deformation output and the rig export carry neither normals nor
  tangents.
- How shading normals would follow a correction in Cycles was not investigated.

### Morph targets and `export_apply`

- Generated bodies carry no shape keys. The generator adds the weighted MakeHuman shape targets to the base mesh
  itself before building the Blender object (`shaped_base`; `body_gen.py` header, step 1). In the source tree, only
  the exchange test calls `shape_key_add` (`exchange_test.py:289-290`). The investigation found no shape keys in
  `body.blend` and 0 morph targets in the inspected GLBs.
- Three.js applies morph targets before skinning: in its standard vertex shader `morphnormal_vertex` comes before
  `skinnormal_vertex` and `morphtarget_vertex` before `skinning_vertex`. The exchange test verified a morph target
  animated by a clip in Three.js; Blender's glTF importer does not bind shape-key animation
  (COMPATIBILITY_MATRIX.md, lines 68 and 107).
- The exporter writes shape keys and their normals by default (`export_morph`, `export_morph_normal`,
  `__init__.py:908-918`). Every glTF export call in the source tree sets `export_apply=True`, among them the identity
  asset (`identity_asset.py:201`), the body generator (`body_gen.py:1370`) and the appearance generator
  (`appearance_gen.py:1363`). The one exception is the exchange test, which exports with `export_apply=False` and
  `export_morph=True` (`exchange_test.py:229`). The option's own description warns that applying modifiers "prevents
  exporting shape keys" (`__init__.py:648-652`). With skins on, the exporter switches the Armature modifiers off for
  the export and takes the mesh with the other modifiers evaluated (`nodes.py:301-328`).
- A Blender 5.0.1 test on a cube with a shape key and an armature: with `export_apply=True` the shape key was kept when
  the only other modifier was the Armature or a SUBSURF at viewport level 0, and dropped (0 targets) with a SUBSURF at
  viewport level 1. Only SUBSURF was tested.
- The Suit keeps two DISPLACE modifiers (`inflate`, and `folds` when `FAE_CHAR_ITER` is 2 or more, the default) and
  other costume parts keep DISPLACE, SOLIDIFY and BEVEL modifiers (`costume.py`). Whether `export_apply` drops shape keys on those meshes was not tested. If it does,
  correctives shipped as morph targets on them would be lost under the current export settings. This is an inference.

### Coordinate conventions and bone frames

The repository uses several conventions, and some of its own statements disagree:

| where | convention |
| --- | --- |
| `src/engines/physics/units.ts` (header) | +Y up, metres; "nothing inside FAE stores Z-up data" |
| Part II garment result (`src/engines/physics/garment/run.ts`, `space`) | rig space, +Z up, facing −Y |
| this engine (`DEFORMATION_FRAME`) | armature space, +Z up, facing −Y, row-major |
| character sockets (`src/engines/character/system/representation.ts`, header) | +Y up, +Z forward, +X the character's left |
| Three.js pose snapshot (`skinned.ts:284`) | column-major, Y-up |
| glTF and the scene contract | Y-up to Z-up as (x, y, z) → (x, −z, y) (`pose_source.py:16`, `render_contract.py` header, `toZUp` in `units.ts`) |

- The statement in `units.ts` is contradicted by the garment result and by this engine, which both store +Z up data.
- glTF bone frames differ from Blender bone frames by a constant rotation per bone, `K_b`, which
  `src/engines/cycles/blender/pose_source.py` measures in P0 (header, lines 15-19). The code assumes glTF bones point
  along +Y (`skinned.ts:273`).
- GLTFLoader changes bone names: `wrist.L` loads as `wristL`. `boneKey` (`skinned.ts:103`) and `sanitize`
  (`pose_source.py:42`) map them back. The rig export keeps Blender's names, with dots.
- Positions differ by space too: C10 measures in world space (`world_verts`), the Part II dressed export is
  rig-local and leaves out the rig's `location.z`, and the engine is in armature space.

### Reference pose of the GLBs

| file | joints exported in | evidence |
| --- | --- | --- |
| identity asset `model.glb` | P0 as `identity_asset.reference_pose` sets it (arms straight down), then grounded | `identity_asset.py:172-173`; `export_rest_position_armature=False` (`:202`). Investigation: left upper arm, forearm and wrist all at x = 0.227 m |
| `body.glb` | the rest (bind) pose | `body_gen.py:1370-1371` leaves `export_rest_position_armature` at its default, `True` (`__init__.py:871-878`). Investigation: joint world matrix × inverse bind matrix is the identity within 0.07°; wrist x 0.471 m against shoulder 0.182 m on a generator-1.3.0 `body.glb` |

- The docstring at `body_gen.py:27` says "body.glb (skinned, P0, …)". The export call and the measured file say rest
  pose.
- The engine's output holds absolute posed positions, not deltas. Its bind pose is Blender's rest pose
  (`ia.pose.reset`). The pose it calls P0 is body_gen's `reference_pose`: arms straight down, then each upper arm
  turned out by 6° (generator 1.5.0, `body_gen.py:59-73`). The identity GLB's P0 is the straight-down pose without
  the 6°. The two P0s are not the same pose.

### Precision

- The generator computes in numpy float64. The Blender mesh stores float32, and body_gen checks the bind-pose mesh
  against the numpy skin with an absolute tolerance of 1e-6 (`body_gen.py:1349-1353`).
- The engine computes in float64, writes float64 and hashes float64 bit patterns with no rounding.
- glTF stores positions and weights as float32. The garment conversion layer emits `Float32Array`s
  (`convert.ts`).
- Other rounding in use: body_gen's geometry hash rounds to 1e-5 m (`geometry_hash`, `body_gen.py:918`); the dressed export rounds
  positions to 0.01 mm (`export_dressed.py:16-17` docstring, `:82-83` code); the exchange tolerance for positions is
  0.01 mm (`EXCHANGE_TOLERANCE`, `src/engines/character/system/exchange.ts`).
- A hash of float64 bit patterns does not survive a float32 delivery. A renderer-side fingerprint rule has not been
  designed.

### What a renderer-consumable output would need (Part VI), and what contract 1 has

| need | contract 1 has | contract 1 lacks |
| --- | --- | --- |
| **Vertex identity map.** Corrections keyed to the generator's Blender vertex order, with an explicit map from renderer vertices to source vertices | `vertexIdentity`: vertex count, topology hash, bind hash, order `blender-generator` | any map to glTF vertices (seam splits, reordering) or to the Suit's subdivided vertices; UVs. A custom glTF attribute holding source vertex ids is one option; it was not tested |
| **Pre-modifier base mesh.** Corrections on the mesh before any non-Armature modifier, not on evaluated or render geometry | the body as `build_objects` builds it, whose only modifier is the Armature | the Suit (applied subdivision, DISPLACE modifiers, a render-level SUBSURF in Cycles only), costume parts, head proxies |
| **One declared frame** | `DEFORMATION_FRAME` in every `deformation.json`: space, units, up, forward, handedness, matrix layout | a renderer adapter (no `toRenderer` equivalent); a check of `rigWorldIdentity` |
| **Bind-space deltas per skinning mode.** Three.js applies morph targets before skinning and Blender applies shape keys before the Armature modifier, so a renderer-side corrective would be a bind-space delta, valid only for the skinning it was solved for | `skinning.mode`, `weightSet` (`all`), `maxInfluences` | any delta: the output holds absolute posed positions. No inverse skinning. No variant for Three.js's 4-influence linear (or opt-in dual-quaternion) skinning; `weightSet` cannot say "top 4, renormalised". The `part2` command forms posed-space deltas (corrected − skinned) in memory for its gate only. The pose-space corrective stores its corrections internally in a bind-space frame (the inverse of each vertex's skinning rotation, rotation only); they are not part of the output |
| **Reference pose.** Whether deltas are relative to the rest pose or to P0 | the rest pose is the bind of the rig export; pose names | a declared reference for deltas; the posed bone matrices (they are in the rig export and enter the fingerprint, but are not in the output) |
| **Bones.** Canonical Blender names plus the sanitised alias, and per-bone rest matrices | nothing in the output; names, parents and row-major rest matrices in the rig export | sanitised aliases; the glTF/Blender bone-frame rotations `K_b` |
| **Normals** (and tangents, which are not part of any current FAE contract) | nothing | corrected normals or normal deltas (glTF morph normals); tangents |
| **Precision.** Compute in float64, deliver float32, hash rounded values | float64 compute and storage; hashes of float64 bits | float32 delivery; a rounding quantum for hashing at a renderer boundary; the byte order of `positions.bin` and `rig.bin` |
| **Fingerprint inputs** | body identity (topology, bind positions, weights with their stride, skeleton names, parents and rest matrices, vertex labels); configuration (contract id, engine version, skinning mode and `SKINNING_VERSION`, hybrid settings, each enabled corrective's id, version and options, quality); every pose's name and bone matrices; the content of every pose-space model an enabled `pose-space` corrective names ([CACHE.md](CACHE.md)) | the frame is not hashed as such; it is a constant of contract `fae.deformation/1`, whose id is hashed. Nothing ties the identity asset's name (`<character>-gen-<request8>-<identityHash>-<sourceHash>`, [../character-system/GENERATED_BODIES_IN_PRODUCTION.md](../character-system/GENERATED_BODIES_IN_PRODUCTION.md)) to a deformation version, so a renderer cache would not see a corrective change |
| **An export path that keeps correctives** | nothing | morph targets survive `export_apply=True` only without other geometry-changing modifiers at viewport level (tested with SUBSURF only); another export path is not designed |

## Not verified and deferred

- **Renderer consumption: DEFERRED to Part VI.** No renderer reads `fae.deformation.output/1`. NOT VERIFIED in a
  renderer.
- **Correction of the Suit and costume meshes: not designed.** The output covers the body's 13,380 vertices only.
- **Source-vertex ids in glTF: NOT VERIFIED.**
- **Shape keys under `export_apply` with DISPLACE, SOLIDIFY or BEVEL: NOT VERIFIED.** Only SUBSURF was tested, on a
  cube.
- **Cycles shading normals after a correction: not investigated.**
- **Cross-machine determinism: NOT VERIFIED.** Equal outputs across machines have not been tested
  ([adr/ADR-020-output-contract-and-cache.md](adr/ADR-020-output-contract-and-cache.md)).
