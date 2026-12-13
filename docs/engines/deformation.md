# Deformation engine (Stage III Parts III–V, opt-in)

**Purpose.** FAE's own character deformation layer for generated bodies: Blender-compatible linear and dual
quaternion skinning on CPU, a hybrid of the two, a TypeScript mirror of the C10 deformation measures, a versioned
corrective stack (tension relaxation, skin contact, and experimental pose-space correctives interpolated by RBF) with
per-corrective diagnostics, out-of-range detection, deformation fingerprints, a result store and the deformation
output contract. Part IV removed the yes-or-no decisions from the default correctives (`tension-relax` 2.0.0,
`skin-contact` 2.0.0; on the motion engine's tracks the correction is still not continuous, H1 FAIL for animation,
[TEMPORAL.md §8.9](../deformation/TEMPORAL.md)), added an opt-in joint-volume corrective and checks that refuse a body the engine was not measured on. Part V measured
the cause (the default `skin-contact` is continuous, but its iterated pair search amplifies the skin's motion up to 35×),
added an experimental volumetric `skin-contact` 3.0.0 without iteration (not the default: C10 337 of 384) and pure
temporal probes, and set the boundary that keeps every corrective out of the head region the `character-detail`
engine works on ([TEMPORAL.md §9](../deformation/TEMPORAL.md), [ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md)). Full
documentation: [docs/deformation/README.md](../deformation/README.md).

**Status.** Opt-in. No production stage calls it; it is registered in `src/pipeline/engines.ts` with
`required: false`. Its run modes default to `disabled`; `production-opt-in` is refused on every path while
`PRODUCTION_STAGES_USE_DEFORMATION` is false (renderer integration is Part VI). No production render, approved
project, ARCHIVE 001–003 or character-generation workflow uses it, and production skinning is unchanged (Blender
generator: preserve-volume DQS; Three.js: LBS by default). C10 remains a Stage 2 technical failure: the generator's
own output is unchanged and still fails it; the engine's corrected positions are new data measured against it
([C10_DIAGNOSIS.md](../deformation/C10_DIAGNOSIS.md)).

## Public interface (`src/engines/deformation/index.ts`)

| Export | Meaning |
|---|---|
| `manifest` | id `deformation`, version, contract |
| `resolveDeformationMode`, `DEFORMATION_MODES`, `PRODUCTION_STAGES_USE_DEFORMATION` | run modes (`modes.ts`) |
| `DeformationConfigSchema`, `CorrectiveSpecSchema`, `DeformationOutputSchema`, `DEFORMATION_FRAME` and types | the contract (`contracts.ts`) |
| `skin`, `skinLinear`, `skinDualQuaternion`, `skinHybrid`, `boneDualQuaternions`, `deformMatrices`, `vertexRotations` | skinning (`skinning.ts`) |
| `readRigExport`, `RIG_EXPORT_SCHEMA` | rig exports written by `blender/rig_tool.py export` |
| `c10Topology`, `measureC10Pose`, `regionOf`, `C10_REGIONS` | the C10 mirror (`c10-mirror.ts`) |
| `diagnoseC10Pose`, `contactKind`, `CONTACT_KINDS` | where a pose's C10 measures come from: new pairs by bone pair and kind of contact, folds by bone, extreme edges |
| `meshTopology`, `partOfBone`, `selfIntersectingPairs`, `trianglesIntersect` | mesh topology, body parts, exact triangle intersection |
| `localBases`, `poseFromBases`, `restBases`, `basisRotation`, `quatLog`, `quatExp`, `setBasisRotation` | forward kinematics in Blender's convention (`fk.ts`) |
| `fitRbf`, `evalRbf`, `rbfActivations`, `nearestCenterDistance`, `cholesky` | Gaussian RBF (`rbf.ts`) |
| `tensionRelax2`, `DEFAULT_TENSION_RELAX2`, `neighbourhoodLimits` | corrective `tension-relax` 2.0.0 (default): fixed neighbourhood limits and a mask-weighted projection, no guard rounds |
| `resolveContacts2`, `DEFAULT_CONTACT2`, `trianglePenetrationDepth` | corrective `skin-contact` 2.0.0 (default): one guard, Gauss-Seidel projection, post-guard; hands ignored |
| `resolveContacts3`, `prepareContact3`, `DEFAULT_CONTACT3`, `CONTACT3_SEGMENTS`, `CONTACT3_VERSION` and types | corrective `skin-contact` 3.0.0, experimental, selected by version only: volumetric segment profiles, a fixed two passes, no find–push iteration |
| `correctiveSpecFromArg` | `id` or `id@version` from a command line to a corrective spec; unknown ids and versions refused |
| `correctionAt`, `deformTrack`, `bisectStep`, `subStepPath`, `correctionGain`, `vertexDistance`, `maxVertexDelta`, `regionCorrection`, `partMask`, `summariseSteps`, `TEMPORAL_PROBE_VERSION` | temporal probes (`temporal-probe.ts`): pure functions of the poses they are given, no state |
| `tensionRelax`, `DEFAULT_TENSION_RELAX`, `resolveContacts`, `DEFAULT_CONTACT` | the 1.0.0 correctives, kept selectable by version for comparison ([TEMPORAL.md](../deformation/TEMPORAL.md)) |
| `jointVolume`, `DEFAULT_JOINT_VOLUME`, `JOINT_REGIONS`, `volumeAbout`, `jointPatchData`, `vertexNormals` | corrective `joint-volume` 1.0.0, opt-in: restores the volume lost about a joint centre (shoulder, elbow, wrist, fingers, knee) |
| `bodySupport`, `unsupportedReason`, `bodyMeasures`, `hierarchyProblems`, `MEASURED_BODY_RANGE`, `assertSupported` | support checks (`support.ts`): rig identity, hierarchy and the measured body range; an unsupported body is refused, never silently corrected |
| `trainPoseSpace`, `evaluatePoseSpace`, `poseFeatures` | corrective `pose-space` 1.0.0 (experimental) |
| `poseSpaceModelToJson`, `poseSpaceModelFromJson` | the model file: plain arrays out, a checked model back (wrong schema, version, shape or a plain `JSON.stringify` file is refused) |
| `prepareBody`, `deformationConfig`, `deformPose`, `skinPose`, `faceRotations`, `CORRECTIVES`, `DEFAULT_CORRECTIVES` | a deformation of one pose with its diagnostics (`deform.ts`) |
| `bodyFromExport`, `runDeformation`, `runFingerprint`, `modelFingerprints` | a run over poses with its result store (`run.ts`); the run fingerprint includes the content hash of each pose-space model in use |
| `bodyIdentity`, `configFingerprint`, `poseFingerprint`, `SKINNING_VERSION` | fingerprints (`fingerprint.ts`) |

Experiments (`experiments.ts`, exported from `index.ts` so that the CLI reaches them through the public entry; used by
the CLI only): `benchSkinning`, `temporalSequence`, `interpolatePose`, `seededRandom`, `psdExperiment`,
`trainingGrid`, `perfScaling`, `subdivideBody`, `jumpProbe`, `jointBench`, `jointBenchStacks`.

## Dependencies

`core` only; no other engine. No npm dependency. Blender (5.0.1) is used only by the CLI commands `export` and
`measure` (`src/engines/deformation/blender/rig_tool.py`), which read a generated character's `request.json` and
`result.json` and never write a character's files. The CLI command `part2` imports the physics engine's
`readDressed` and `runDressed` to run the Part II regression gate; the engine itself does not.

## Configuration

- `FAE_DEFORMATION`: `disabled` (default), `preview` or `validation`. A `--mode` flag wins. Production use cannot be
  set from the environment ([FEATURE_FLAGS.md](../deformation/FEATURE_FLAGS.md)).
- Config (`DeformationConfigSchema`): `skinning` (`dual-quaternion` default, `linear`, `hybrid`), `hybridDefault` and
  `hybridByPart`, `correctives` (id, version, enabled, options; default `tension-relax` then `skin-contact`),
  `quality`. Unknown correctives, versions and options are refused, and so is an option value of another kind than
  the corrective's default (a string for a number, a non-finite number); ranges are not checked.
- Results: `output/_deformation/<character>/runs/<mode>-<fingerprint>/` (`deformation.json`, `positions.bin`,
  `positions.json`), `latest-run.txt`; rig exports in `output/_deformation/<character>/rig/`
  ([CACHE.md](../deformation/CACHE.md)).
- Commands: `npm run deformation -- export | run | measure | bench | temporal | jumps | perf | psd | part2 | diagnose |
  joints` (`src/cli/deformation.ts`). `--correctives` accepts any registered corrective id, so `joint-volume` can be
  added to a run.

## Tests

- `tests/deformation-engine.test.ts` (23): modes and isolation (no production code reaches the engine), LBS/DQS on
  a two-bone rig, weight normalisation, vertex rotations, quaternion conversions, joint-patch volume, subdivision for
  the density benchmark, reproducible random temporal sequences, the jump probe (sub-steps, each corrective alone,
  refusals), forward kinematics, RBF, triangle intersection, the
  C10 diagnosis (pairs by bone and kind of contact, extreme edges), tension relaxation at rest and on a strained
  sheet, skin contact on a local press (pairs decrease, deterministic, ignored parts), the stretch, edge-range and
  polygon-fold guards, config refusals (unknown ids, versions, options, option values of the wrong kind) and
  fingerprints, body identity, the result store (read back with its diagnostics, stale or broken files ignored),
  plain skinning without correctives and zero correction in the bind pose, and the pose-space model (reproduces its
  training correction, survives a file round trip bit-equal, bad files refused, model content in the fingerprint);
  synthetic geometry, no output needed.
- `tests/deformation-temporal.test.ts` (4): the default stack ids, versions and options; on a pressed-sheet fixture
  the largest per-step change of `skin-contact` 2.0.0 falls as the sampling gets finer while 1.0.0 keeps a jump, and
  the same for `tension-relax` on a hinge fixture; v2 correctives are bit-for-bit repeatable.
- `tests/deformation-contact3.test.ts` and `tests/deformation-contact4.test.ts` (shared thigh fixture
  `tests/deformation-thigh-fixture.ts`): the experimental `skin-contact` 3.0.0 and 4.0.0 and `tension-relax` 3.0.0 —
  registration (not in the default stack), continuity under halving steps, bounded gain, no hidden state, the head
  never moved; `tension-relax` 2.0.0's output pinned to the bits before the `tensionRelaxCore` refactor; the H1
  criterion helpers.
- `tests/deformation-joint-volume.test.ts` (7): registration (not in the default stack), patches and refusals, no
  change at bind pose or under rigid motion, collapse restored toward the target, `loss` leaves gains alone, no
  jump at the deadband, the per-vertex offset bound.
- `tests/deformation-support.test.ts` (7): renamed, missing and extra bones, an invalid hierarchy, proportions
  outside the measured range, and a run refused rather than reported as corrected.
- `tests/deformation-broadphase.test.ts`: the grid broad phase of `selfIntersectingPairs` returns exactly the
  brute-force pairs, with and without a vertex filter.
- `tests/deformation-c10.test.ts` (3): on a real rig export, DQS within 0.01 mm of Blender, the C10 mirror against
  Blender's measures, and the corrected `sit` pose passing C10 with the production rule. SKIPPED where no rig export
  exists in `output/_deformation/` (CI).

## Changelog

- 0.4.0 — Stage III Round A (contract 1.3.0, additive): experimental correctives `skin-contact` 4.0.0 (depth behind
  the partner segment's skinned surface, three fixed passes) and `tension-relax` 3.0.0 (continuous projection count),
  by version only; `DEFAULT_CORRECTIVES` unchanged and its output bit-identical (`tension-relax2.ts` now shares
  `tensionRelaxCore`). Temporal probes 1.1.0: the written H1 criterion (`H1_CRITERION`, `h1StepVerdict`, `h1Step`),
  pairs counted on the corrected output (`track --output-pairs`), CLI `h1`. No measured stack passes H1
  ([TEMPORAL.md §10](../deformation/TEMPORAL.md), [ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md)
  amendment).
- 0.3.0 — Stage III Part V (contract 1.2.0, additive): corrective `skin-contact` 3.0.0 (experimental, by version only;
  `DEFAULT_CORRECTIVES` unchanged), the temporal probes (`temporal-probe.ts`) and the CLI commands `track`, `bisect`,
  `substep`, `gain` with `--correctives id@version` and `--options <json>`; `correctiveSpecFromArg`. Root cause of H1 on
  animation measured; the default stack is still FAIL there ([TEMPORAL.md §9](../deformation/TEMPORAL.md),
  [ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md)).
- 0.2.0 — Stage III Part IV (contract 1.1.0): `tension-relax` 2.0.0 and `skin-contact` 2.0.0 become the default
  stack, with no discrete decision left that can switch between neighbouring poses (H1;
  [TEMPORAL.md §8](../deformation/TEMPORAL.md)); the 1.0.0 versions remain selectable. Opt-in corrective
  `joint-volume` 1.0.0 and the `joints` benchmark command. Support checks (rig identity, hierarchy, measured body
  range): an unsupported body is refused with its reason, and a run output gains the optional `body` field (contract
  1.1.0, additive). The broad phase of `selfIntersectingPairs` uses numeric grid keys and a home-cell rule instead of
  a pair set: about 5.5× faster with identical output (`skin-contact` 0.5–0.7 s per pose instead of 3–4 s).
- 0.1.0 — first version (Stage III Part III, contract 1.0.0): skinning (LBS, DQS with Blender's scale path,
  hybrid), rig export and Blender measure tool, C10 mirror, correctives `tension-relax` 1.0.0, `skin-contact` 1.0.0
  and `pose-space` 1.0.0 (experimental), run modes (default disabled), fingerprints and result store, output
  contract `fae.deformation.output/1`, CLI `npm run deformation`, benchmarks in `docs/deformation/benchmarks/`.
  Fixed before the first commit: the pose-space model file lost its Float64Arrays in `JSON.stringify` (a loaded
  model corrected nothing); the run fingerprint did not include the model content (a retrained model under the same
  file name could hit a stale run); option values were not checked for kind.

## Versioning and rollback

- Engine version and contract live in `src/engines/deformation/manifest.ts`; each corrective has its own version, and
  `SKINNING_VERSION` versions the skinning. All are in every fingerprint, so a change invalidates stored runs.
- Roll back this engine alone: `git checkout <commit> -- src/engines/deformation src/cli/deformation.ts` and remove
  the manifest from `src/pipeline/engines.ts`, then `npm run check`.
